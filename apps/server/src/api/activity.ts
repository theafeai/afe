/**
 * Activity feed (AFE-104): one newest-first feed of everything Afe observed,
 * replacing the separate Events and Deployments views. Reference: docs/api.md
 * "Activity".
 *
 * - Kind presets (`kind=`), the display tool (`tool=`, AFE-105) and "only mine"
 *   (`me=true`) on top of every `/api/events` filter.
 * - Rollup: transitions of one activity (a run, a deployment, an approval, a
 *   PR, a sync, a drift finding, a gap) collapse into one item at its latest
 *   state on the page. Transitions on later pages are counted in
 *   `earlierUpdates`; an activity that already appeared on an earlier page of
 *   the same traversal is not repeated.
 * - Every read applies the person's access rules (ADR 0020).
 */
import {
  activityIdOf,
  activityKindOf,
  displayToolOf,
  isActivityKind,
  parseEventFilterParams,
  ACTIVITY_KINDS,
  type ActivityKind,
  type CanonicalEvent,
  type JsonObject,
} from "@afe/core";
import { reportedEnvironmentNames } from "@afe/core/mapping";
import {
  carriedKey,
  changesCarriedWith,
  mergedPullRequestsForCommits,
  queryActivity,
  relatedActivityEvents,
} from "@afe/db";
import { requestEventAccess } from "../auth/permissions.ts";
import { requestTenant } from "../auth/index.ts";
import { myGitHubId } from "../me/identity.ts";
import type { ConnectorModule, ServerContext } from "../context.ts";
import type { PlacementView } from "../mapping/service.ts";
import { BadRequest, pageParams, sendError, single } from "./events.ts";

const EXTRA_PARAMS = ["order", "limit", "cursor", "kind", "me"] as const;
/** Most changes listed per deployment item. */
const MAX_CHANGES = 20;

export interface ActivityItem {
  id: string;
  activityId: string;
  kind: ActivityKind;
  tool: string;
  action: string;
  title: string;
  outcome: string;
  occurredAt: string;
  firstAt: string;
  transitions: number;
  earlierUpdates: number;
  actor: { id: string | null; name: string | null; kind: string };
  placement: { service: string | null; environment: string | null; productionLike: boolean } | null;
  changes: {
    repository: string | null;
    sha: string;
    number: number | null;
    title: string | null;
  }[];
  drift: { severity: "warn" | "bad"; summary: string } | null;
  /** `connection` is the connection id; `connectionName` its display name, when known. */
  gap: {
    connection: string;
    connectionName: string | null;
    since: string;
    until: string | null;
  } | null;
  url: string | null;
}

function kindsParam(q: Record<string, unknown>): ActivityKind[] {
  const raw = q.kind;
  if (raw === undefined) return [];
  const values = (Array.isArray(raw) ? raw : [raw])
    .flatMap((v) => String(v).split(","))
    .map((v) => v.trim())
    .filter(Boolean);
  for (const v of values) {
    if (!isActivityKind(v)) {
      throw new BadRequest(`kind must be one of ${ACTIVITY_KINDS.join(", ")}`);
    }
  }
  return [...new Set(values as ActivityKind[])].sort();
}

function meParam(q: Record<string, unknown>): boolean {
  const v = single(q, "me");
  if (v === undefined || v === "false") return false;
  if (v === "true") return true;
  throw new BadRequest("me must be true or false");
}

function obj(v: unknown): JsonObject | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : null;
}
function text(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}
function httpsUrl(v: unknown): string | null {
  const s = text(v);
  if (!s) return null;
  try {
    return new URL(s).protocol === "https:" ? s : null;
  } catch {
    return null;
  }
}

/** `github.com/acme/api` → `acme/api`; other hosts keep the host. */
function displayRepository(key: string): string {
  return key.startsWith("github.com/") ? key.slice("github.com/".length) : key;
}

const POSITION = (e: CanonicalEvent) => [Date.parse(e.occurredAt), e.seq] as const;
function newer(a: CanonicalEvent, b: CanonicalEvent): boolean {
  const [ao, as] = POSITION(a),
    [bo, bs] = POSITION(b);
  return ao > bo || (ao === bo && as > bs);
}

type Placement = ActivityItem["placement"];

function placementOf(view: PlacementView | null | undefined): Placement {
  if (!view || (!view.service && !view.environment)) return null;
  return {
    service: view.service?.name ?? null,
    environment: view.environment?.name ?? null,
    productionLike: view.environment?.productionLike ?? false,
  };
}

function deployPhrase(e: CanonicalEvent): [string, string] {
  const a = e.action;
  if (a.startsWith("argocd.sync.")) {
    const phase = a.slice("argocd.sync.".length);
    return phase === "started"
      ? ["syncing", "to"]
      : phase === "succeeded"
        ? ["synced", "to"]
        : phase === "failed"
          ? ["failed to sync", "to"]
          : ["sync stopped", "in"];
  }
  if (a.startsWith("terraform.")) {
    const [, op, phase] = a.split(".");
    const verb = op === "destroy" ? ["destroying", "destroyed"] : ["applying", "applied"];
    if (phase === "started") return [verb[0]!, "to"];
    return e.outcome === "succeeded"
      ? [verb[1]!, "to"]
      : [`failed ${op === "destroy" ? "to destroy" : "to apply"}`, "to"];
  }
  if (a === "deployment.promoted") return ["promoted", "to"];
  if (a === "deployment.rolled_back") return ["rolled back", "in"];
  if (a === "deployment.cancelled") return ["deployment cancelled", "for"];
  switch (e.outcome) {
    case "succeeded":
      return ["deployed", "to"];
    case "failed":
      return ["failed to deploy", "to"];
    case "in_progress":
    case "pending":
      return ["deploying", "to"];
    case "cancelled":
      return ["deployment cancelled", "for"];
    case "none":
      return ["deployment inactive", "in"];
    default:
      return ["deployment", "to"];
  }
}

/** A plain-text headline. Built from tool-reported names: render it as text, never markup. */
function titleOf(
  e: CanonicalEvent,
  kind: ActivityKind,
  placement: Placement,
  approvalEnvironments: readonly string[],
): string {
  const t = e.target;
  const repo = t.repository;
  const env = placement?.environment ?? t.environment ?? null;
  const at = (s: string) => (repo ? `${s} · ${repo}` : s);
  const d = e.data;
  switch (kind) {
    case "deployments": {
      const subject = placement?.service ?? t.application ?? t.project ?? repo ?? t.name ?? t.id;
      const [verb, prep] = deployPhrase(e);
      return env ? `${subject} ${verb} ${prep} ${env}` : `${subject} ${verb}`;
    }
    case "runs": {
      const name = text(obj(d.run)?.name) ?? text(obj(d.job)?.name) ?? t.name ?? t.id;
      return at(name);
    }
    case "changes": {
      if (e.action.startsWith("ref.")) {
        const ref = (t.ref ?? t.name ?? t.id).replace(/^refs\/(heads|tags)\//, "");
        const verb =
          e.action === "ref.created"
            ? "created"
            : e.action === "ref.deleted"
              ? "deleted"
              : "push to";
        return at(verb === "push to" ? `push to ${ref}` : `${ref} ${verb}`);
      }
      if (e.action.startsWith("pull_request.")) {
        const n = typeof d.number === "number" ? ` #${d.number}` : "";
        const verb = e.action.slice("pull_request.".length);
        return at(`pull request${n} ${verb}`);
      }
      return at(`release ${t.name ?? t.id}`);
    }
    case "approvals": {
      const envs = approvalEnvironments.join(", ") || env || "an environment";
      const verb =
        e.action === "deployment.review_approved"
          ? "approved"
          : e.action === "deployment.review_rejected"
            ? "rejected"
            : e.action === "deployment.protection_rule_requested"
              ? "protection rule check"
              : "approval requested";
      return at(`${verb} for ${envs}`);
    }
    case "drift":
      return text(obj(d.finding)?.title) ?? "drift finding";
    case "gaps": {
      const g = obj(d.gap);
      const source = text(g?.source) ?? "a tool";
      return `${source} not fully observed: ${t.name ?? t.id}`;
    }
    default:
      return `${e.action} · ${t.name ?? t.application ?? t.project ?? repo ?? t.id}`;
  }
}

function driftOf(e: CanonicalEvent): ActivityItem["drift"] {
  const f = obj(e.data.finding);
  if (!f) return null;
  const severity = text(f.severity);
  return {
    severity: severity === "high" || severity === "critical" ? "bad" : "warn",
    summary: text(f.title) ?? "drift finding",
  };
}

function gapOf(e: CanonicalEvent): ActivityItem["gap"] {
  const g = obj(e.data.gap);
  if (!g) return null;
  return {
    connection: text(g.connectionId) ?? e.connectionId ?? e.target.id,
    connectionName: text(e.target.name),
    since: text(g.startedAt) ?? e.occurredAt,
    until: text(g.endedAt),
  };
}

function urlOf(e: CanonicalEvent, kind: ActivityKind): string | null {
  // A drift item opens Afe's own finding page (a path, not a tool link).
  if (kind === "drift") {
    const id = text(obj(e.data.finding)?.id);
    return id && /^[0-9a-f-]{36}$/i.test(id) ? `/drift/${id}` : null;
  }
  return httpsUrl(e.target.url) ?? httpsUrl(obj(e.data.run)?.url) ?? null;
}

export function createActivityApiModule(): ConnectorModule {
  return {
    source: "activity",
    routes(app, ctx: ServerContext) {
      app.get("/api/activity", async (req, reply) => {
        try {
          const tenantId = requestTenant(req);
          const q = (req.query ?? {}) as Record<string, unknown>;
          const page = pageParams(q);
          if (page.order !== "desc") throw new BadRequest("the activity feed is newest first");
          const kinds = kindsParam(q);
          const mine = meParam(q);
          const filter = parseEventFilterParams(q, EXTRA_PARAMS);
          const access = await requestEventAccess(ctx.pool, req, ctx);
          const options = {
            filter,
            kinds,
            access,
            ...(mine ? { me: { githubId: await myGitHubId(ctx, req) } } : {}),
          };
          const result = await queryActivity(ctx.pool, tenantId, {
            ...options,
            limit: page.limit,
            cursor: page.cursor,
          });
          const events = result.page.events;
          const related = await relatedActivityEvents(ctx.pool, tenantId, events, {
            ...options,
            snapshotSeq: result.page.snapshotSeq,
          });

          // Rollup: one item per activity, at its newest transition on the page.
          const first = events[0];
          const last = events.at(-1);
          const groups = new Map<string, CanonicalEvent[]>();
          for (const e of events) {
            const id = activityIdOf(e);
            groups.set(id, [...(groups.get(id) ?? []), e]);
          }
          const beyond = new Map<string, CanonicalEvent[]>();
          const shownEarlier = new Set<string>();
          for (const e of related) {
            const id = activityIdOf(e);
            if (first && newer(e, first)) shownEarlier.add(id);
            else if (last && newer(last, e)) beyond.set(id, [...(beyond.get(id) ?? []), e]);
          }
          const latest = [...groups.entries()]
            .filter(([id]) => !shownEarlier.has(id))
            .map(([id, list]) => ({ id, event: list[0]!, list }));

          const placements = ctx.mapping
            ? await ctx.mapping.placements(
                tenantId,
                latest.map((l) => l.event),
              )
            : null;
          const config = ctx.mapping ? (await ctx.mapping.load(tenantId)).config : null;
          const driftPlacement = (e: CanonicalEvent): Placement => {
            const f = obj(e.data.finding);
            const s = config?.services.find((x) => x.id === f?.service);
            const env = config?.environments.find((x) => x.id === f?.environment);
            if (!s && !env) return null;
            return {
              service: s?.name ?? null,
              environment: env?.name ?? null,
              productionLike: env ? (env.productionLike ?? env.kind === "production") : false,
            };
          };

          const kindOf = new Map(latest.map((l) => [l.id, activityKindOf(l.event)]));
          const deployShas = latest
            .filter((l) => kindOf.get(l.id) === "deployments")
            .flatMap((l) => (l.event.correlation.commitShas ?? []).slice(0, MAX_CHANGES));
          const merged = await mergedPullRequestsForCommits(ctx.pool, tenantId, deployShas, access);

          const carried = await changesCarriedWith(
            ctx.pool,
            tenantId,
            latest
              .filter((l) => kindOf.get(l.id) === "deployments")
              .flatMap((l) =>
                (l.event.correlation.commitShas ?? []).slice(0, MAX_CHANGES).flatMap((sha) =>
                  (l.event.correlation.repositories ?? []).map((repository) => ({
                    repository,
                    sha,
                  })),
                ),
              ),
            access,
          );

          // Approvals name one or more environments: each by its display name,
          // else as the tool spelled it.
          const approvalNames = latest
            .filter((l) => kindOf.get(l.id) === "approvals")
            .flatMap(({ event: e }) =>
              reportedEnvironmentNames(e).map(({ name }, i) => ({
                eventId: e.id,
                name,
                event: {
                  ...e,
                  id: `${e.id}#${i}`,
                  target: { ...e.target, environment: name },
                  correlation: { ...e.correlation, environments: [name] },
                } as CanonicalEvent,
              })),
            );
          const approvalPlacements = ctx.mapping
            ? await ctx.mapping.placements(
                tenantId,
                approvalNames.map((a) => a.event),
              )
            : null;
          const approvalEnvironments = new Map<string, string[]>();
          for (const a of approvalNames) {
            const name = approvalPlacements?.get(a.event.id)?.environment?.name ?? a.name;
            const names = approvalEnvironments.get(a.eventId) ?? [];
            if (!names.includes(name)) names.push(name);
            approvalEnvironments.set(a.eventId, names);
          }

          const changesOf = (e: CanonicalEvent): ActivityItem["changes"] => {
            const repos = e.correlation.repositories ?? [];
            const repo =
              e.target.repository ?? (repos.length === 1 ? displayRepository(repos[0]!) : null);
            const prs = (e.correlation.pullRequests ?? []).flatMap((key) => {
              const m = /^(.+)#(\d+)$/.exec(key);
              return m ? [{ repository: displayRepository(m[1]!), number: Number(m[2]) }] : [];
            });
            const shas = (e.correlation.commitShas ?? []).slice(0, MAX_CHANGES);
            const own = shas.map((sha) => {
              const pr = merged.get(sha) ?? (shas.length === 1 && prs.length === 1 ? prs[0] : null);
              return {
                repository: pr?.repository ?? repo,
                sha,
                number: pr?.number ?? null,
                // PR titles and commit subjects are not stored yet (see docs/api.md).
                title: null,
              };
            });
            // The rest of a batch: other visible changes of the same push.
            const seen = new Set(own.flatMap((c) => [c.sha, `${c.repository}#${c.number}`]));
            const batch: ActivityItem["changes"] = [];
            for (const sha of shas)
              for (const repository of repos)
                for (const c of carried.get(carriedKey({ repository, sha })) ?? []) {
                  const pr = c.pullRequest;
                  const id = pr ? `${pr.repository}#${pr.number}` : c.sha;
                  if (seen.has(id) || seen.has(c.sha)) continue;
                  seen.add(id).add(c.sha);
                  batch.push({
                    repository: pr?.repository ?? repo,
                    sha: c.sha,
                    number: pr?.number ?? null,
                    title: null,
                  });
                }
            return [...own, ...batch].slice(0, MAX_CHANGES);
          };

          const items: ActivityItem[] = latest.map(({ id, event: e, list }) => {
            const kind = kindOf.get(id)!;
            const placement =
              kind === "drift"
                ? driftPlacement(e)
                : kind === "gaps"
                  ? null
                  : placementOf(placements?.get(e.id));
            const older = beyond.get(id) ?? [];
            const firstAt = [...list, ...older].reduce(
              (min, x) => (Date.parse(x.occurredAt) < Date.parse(min) ? x.occurredAt : min),
              e.occurredAt,
            );
            return {
              id: e.id,
              activityId: id,
              kind,
              tool: displayToolOf(e),
              action: e.action,
              title: titleOf(e, kind, placement, approvalEnvironments.get(e.id) ?? []),
              outcome: e.outcome,
              occurredAt: e.occurredAt,
              firstAt,
              transitions: list.length,
              earlierUpdates: older.length,
              actor: {
                id: e.actor.id ?? null,
                name: e.actor.login ?? e.actor.name ?? e.actor.id ?? null,
                kind: e.actor.type,
              },
              placement,
              changes: kind === "deployments" ? changesOf(e) : [],
              drift: kind === "drift" ? driftOf(e) : null,
              gap: kind === "gaps" ? gapOf(e) : null,
              url: urlOf(e, kind),
            };
          });
          return {
            items,
            nextCursor: result.page.nextCursor,
            snapshotSeq: result.page.snapshotSeq,
          };
        } catch (err) {
          return sendError(reply, err);
        }
      });
    },
  };
}

export const activityApiModule: ConnectorModule = createActivityApiModule();
