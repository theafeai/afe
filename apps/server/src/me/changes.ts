/**
 * "My changes" (AFE-103): the signed-in person's recent pull requests and
 * commits and where each has got to. Reference: docs/api.md "My changes".
 *
 * Which changes are the person's (matched by numeric GitHub id, ADR 0020):
 * the Activity feed's "only mine" rule (AFE-104), so the two never disagree:
 * GitHub events whose actor or triggering user is the person, and pull request
 * events of pull requests they authored. Each event is attributed to the pull
 * request or commit it is about. With `reviewed=false`, changes the person
 * only reviewed (deployment review decisions) are left out.
 * A commit is folded into its pull request when the pull request names it
 * (head or merge commit) or the run says it belongs to one.
 *
 * Everything is read through the request's access rules: the event query,
 * the pull request details, the correlation snapshot (built only from events
 * the reader can see) and containment (the reader's own GitHub account).
 * Titles are display text only (sanitised at ingestion and again here).
 */
import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import {
  GITHUB_OPERATIONS,
  permitsGitHubAction,
  repositoryKey,
  type CanonicalEvent,
  type EventAccessRule,
  type ToolPolicy,
} from "@afe/core";
import {
  applyContainment,
  buildJourney,
  containmentCandidates,
  type Journey,
} from "@afe/core/correlation";
import { reportedEnvironmentNames } from "@afe/core/mapping";
import { isPreviewName } from "@afe/core/setup";
import { displayTitle } from "@afe/connector-github";
import {
  getLatestSeq,
  listEventsByIds,
  listMyChangeEvents,
  listPullRequestEvents,
  type CorrelationEventRecord,
} from "@afe/db";
import type { ServerContext } from "../context.ts";
import type { ContainmentHook } from "../containment/user.ts";
import type { MappingService } from "../mapping/service.ts";
import type { Snapshot } from "../correlation/service.ts";
import { asMappable, UNMAPPED } from "../correlation/views.ts";
import { isSettled, reachOf, type EnvironmentRef, type Reach, type ReachFacts } from "./reach.ts";

export const DEFAULT_CHANGES_LIMIT = 25;
export const MAX_CHANGES_LIMIT = 100;
/** Changes whose reach is computed per request at most (state=open filters after it). */
const MAX_SCANNED = 200;
/** Containment comparisons per request and per change (GitHub calls, cached). */
const MAX_CONTAINMENT_PER_REQUEST = 20;
const MAX_CONTAINMENT_PER_CHANGE = 3;
const CONTAINMENT_TIMEOUT_MS = 3000;
const CONTAINMENT_BUDGET_MS = 8000;
/** Commits of one change whose journeys are walked (merge commit and newest heads). */
const MAX_COMMITS_PER_CHANGE = 4;
const JOURNEY_STEPS = 300;

export class BadChangesRequest extends Error {}

export interface ChangesQuery {
  state: "open" | "all";
  repository?: string;
  reviewed: boolean;
  limit: number;
  cursor?: string;
}

export interface Me {
  tenantId: string;
  /** Afe user holding the GitHub link (managed user or admin storage account). */
  userId: string;
  /** Numeric GitHub id. */
  subject: string;
  policy: ToolPolicy;
  githubLinked: boolean;
}

interface PullRequestInfo {
  key: string;
  number: number;
  repository: string;
  title: string | null;
  author: { login: string | null; id: number | null } | null;
  openedAt: string | null;
  mergedAt: string | null;
  closedUnmerged: boolean;
  open: boolean;
  draft: boolean;
  url: string | null;
  headShas: string[];
  mergeSha: string | null;
}

interface Change {
  key: string;
  kind: "pr" | "commit";
  repoKey: string;
  repository: string;
  number: number | null;
  /** Newest first: merge commit, then heads (PRs); the commit (commits). */
  commits: string[];
  title: string | null;
  author: { login: string | null; id: number | null } | null;
  openedAt: string | null;
  mergedAt: string | null;
  url: string | null;
  closedUnmerged: boolean;
  openPullRequest: boolean;
  /** Pull requests: open, draft, merged or closed; commits: null. */
  state: "open" | "draft" | "merged" | "closed" | null;
  /** Every event of the person's on this change is a deployment review decision. */
  onlyReviewed: boolean;
  sortAt: string;
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const REPO = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;

function numericId(v: unknown): number | null {
  const n = typeof v === "string" && /^[1-9][0-9]{0,15}$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) ? n : null;
}

function authorOf(v: unknown): Change["author"] {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const a = v as Record<string, unknown>;
  const login = typeof a.login === "string" ? a.login.slice(0, 100) : null;
  const id = numericId(a.id);
  return login || id ? { login, id } : null;
}

function safeUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 500) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

/** "owner/name" (lower case) of a GitHub repository key, or null. */
function repositoryName(repoKey: string): string | null {
  if (!repoKey.startsWith("github.com/")) return null;
  const name = repoKey.slice("github.com/".length);
  return REPO.test(name) ? name : null;
}

function repoKeyOf(e: CanonicalEvent): string | null {
  const t = e.target.repository;
  if (t) {
    try {
      return repositoryKey(t);
    } catch {
      /* fall through */
    }
  }
  return e.correlation.repositories?.[0] ?? null;
}

/** The commit a push, run or deployment is about. */
function commitOf(e: CanonicalEvent): string | null {
  const head = e.data?.headCommit;
  if (typeof head === "string" && SHA.test(head)) return head;
  const sha = e.correlation.commitShas?.[0];
  return sha && SHA.test(sha) ? sha : null;
}

function prInfo(key: string, events: CanonicalEvent[]): PullRequestInfo {
  const hash = key.lastIndexOf("#");
  const repoKey = key.slice(0, hash);
  const info: PullRequestInfo = {
    key,
    number: Number(key.slice(hash + 1)),
    repository: repositoryName(repoKey) ?? repoKey,
    title: null,
    author: null,
    openedAt: null,
    mergedAt: null,
    closedUnmerged: false,
    open: false,
    draft: false,
    url: null,
    headShas: [],
    mergeSha: null,
  };
  // Oldest first: later events overwrite.
  for (const e of events) {
    const d = e.data ?? {};
    if (e.target.repository && REPO.test(e.target.repository.toLowerCase()))
      info.repository = e.target.repository;
    info.title = displayTitle(d.title) ?? info.title;
    info.author ??= authorOf(d.author);
    info.url = safeUrl(e.target.url) ?? info.url;
    if (typeof d.draft === "boolean") info.draft = d.draft;
    if (typeof d.headSha === "string" && SHA.test(d.headSha) && !info.headShas.includes(d.headSha))
      info.headShas.unshift(d.headSha);
    switch (e.action) {
      case "pull_request.opened":
        info.openedAt ??= e.occurredAt;
        info.open = true;
        info.closedUnmerged = false;
        break;
      case "pull_request.reopened":
      case "pull_request.synchronized":
        info.open = true;
        info.closedUnmerged = false;
        break;
      case "pull_request.closed":
        info.open = false;
        info.closedUnmerged = true;
        break;
      case "pull_request.merged":
        info.open = false;
        info.closedUnmerged = false;
        info.mergedAt = e.occurredAt;
        if (typeof d.mergeCommitSha === "string" && SHA.test(d.mergeCommitSha))
          info.mergeSha = d.mergeCommitSha;
        break;
    }
  }
  info.openedAt ??= events[0]?.occurredAt ?? null;
  return info;
}

const REVIEW_DECISIONS = new Set(["deployment.review_approved", "deployment.review_rejected"]);

/** Groups the person's events into changes (PRs absorb their commits). */
export function groupChanges(
  mine: readonly CanonicalEvent[],
  prEvents: readonly CanonicalEvent[],
): Change[] {
  const prs = new Map<string, CanonicalEvent[]>();
  for (const e of prEvents) {
    const key = e.correlation.pullRequests?.[0];
    if (!key) continue;
    const list = prs.get(key);
    if (list) list.push(e);
    else prs.set(key, [e]);
  }
  const infos = new Map<string, PullRequestInfo>();
  const prOfCommit = new Map<string, string>();
  for (const [key, events] of prs) {
    const info = prInfo(key, events);
    infos.set(key, info);
    const repoKey = key.slice(0, key.lastIndexOf("#"));
    for (const sha of [...info.headShas, ...(info.mergeSha ? [info.mergeSha] : [])])
      prOfCommit.set(`${repoKey}@${sha}`, key);
  }

  const changes = new Map<string, Change>();
  const touch = (c: Change, at: string) => {
    if (at > c.sortAt) c.sortAt = at;
  };
  for (const e of mine) {
    const repoKey = repoKeyOf(e);
    if (!repoKey || !repositoryName(repoKey)) continue;
    if (e.action === "ref.deleted") continue;
    const sha = e.action.startsWith("pull_request.") ? null : commitOf(e);
    let prKey: string | undefined = e.action.startsWith("pull_request.")
      ? e.correlation.pullRequests?.[0]
      : undefined;
    if (!prKey && sha) prKey = prOfCommit.get(`${repoKey}@${sha}`);
    if (!prKey && sha && !e.action.startsWith("ref."))
      prKey = e.correlation.pullRequests?.find((k) => k.startsWith(`${repoKey}#`));
    if (prKey && /#\d+$/.test(prKey)) {
      const info = infos.get(prKey) ?? prInfo(prKey, []);
      infos.set(prKey, info);
      let c = changes.get(prKey);
      if (!c) {
        c = {
          key: prKey,
          kind: "pr",
          repoKey,
          repository: info.repository,
          number: info.number,
          commits: [],
          title: info.title,
          author: info.author,
          openedAt: info.openedAt,
          mergedAt: info.mergedAt,
          url: info.url,
          closedUnmerged: info.closedUnmerged,
          openPullRequest: info.open,
          state: info.mergedAt
            ? "merged"
            : info.closedUnmerged
              ? "closed"
              : info.open
                ? info.draft
                  ? "draft"
                  : "open"
                : null,
          onlyReviewed: true,
          sortAt: e.occurredAt,
        };
        for (const s of [...(info.mergeSha ? [info.mergeSha] : []), ...info.headShas])
          if (!c.commits.includes(s)) c.commits.push(s);
        changes.set(prKey, c);
      }
      if (sha && !c.commits.includes(sha)) c.commits.push(sha);
      if (!REVIEW_DECISIONS.has(e.action)) c.onlyReviewed = false;
      if (!c.author && e.action.startsWith("pull_request.")) c.author = authorOf(e.data?.author);
      touch(c, e.occurredAt);
      continue;
    }
    if (!sha) continue;
    const key = `${repoKey}@${sha}`;
    let c = changes.get(key);
    if (!c) {
      const name = repositoryName(repoKey)!;
      c = {
        key,
        kind: "commit",
        repoKey,
        repository:
          e.target.repository && REPO.test(e.target.repository.toLowerCase())
            ? e.target.repository
            : name,
        number: null,
        commits: [sha],
        title: null,
        author: null,
        openedAt: e.occurredAt,
        mergedAt: null,
        url: `https://github.com/${name}/commit/${sha}`,
        closedUnmerged: false,
        openPullRequest: false,
        state: null,
        onlyReviewed: true,
        sortAt: e.occurredAt,
      };
      changes.set(key, c);
    }
    if (!REVIEW_DECISIONS.has(e.action)) c.onlyReviewed = false;
    // Oldest of my events: when the commit appeared.
    if (c.openedAt === null || e.occurredAt < c.openedAt) c.openedAt = e.occurredAt;
    c.title ??= displayTitle(e.data?.subject);
    if (!c.author && (e.action.startsWith("ref.") || e.action.startsWith("workflow_run."))) {
      const a = e.actor.triggeredBy ?? e.actor;
      const id = numericId(a.id);
      c.author = a.login || id ? { login: a.login ?? null, id } : null;
    }
    touch(c, e.occurredAt);
  }
  for (const c of changes.values()) c.commits = c.commits.slice(0, MAX_COMMITS_PER_CHANGE);
  return [...changes.values()];
}

// --- Cursor ------------------------------------------------------------------

interface Cursor {
  at: string;
  key: string;
  seq: number;
}

function fingerprint(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 22);
}

function encodeCursor(c: Cursor, fp: string): string {
  return Buffer.from(JSON.stringify({ v: 1, a: c.at, k: c.key, s: c.seq, f: fp })).toString(
    "base64url",
  );
}

function decodeCursor(raw: string, fp: string): Cursor {
  try {
    if (raw.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw new Error();
    const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Record<string, unknown>;
    if (
      c.v !== 1 ||
      typeof c.a !== "string" ||
      typeof c.k !== "string" ||
      c.k.length > 300 ||
      typeof c.s !== "number" ||
      !Number.isSafeInteger(c.s) ||
      c.s < 0 ||
      c.f !== fp
    )
      throw new Error();
    return { at: c.a, key: c.k, seq: c.s };
  } catch {
    throw new BadChangesRequest("invalid or mismatched cursor");
  }
}

// --- Environments --------------------------------------------------------------

interface EnvironmentIndex {
  /** Mapped environments seen in the reader's view, in the organisation's order. */
  ordered: EnvironmentRef[];
  /** Every configured or inferred environment, in the organisation's order. */
  configured: EnvironmentRef[];
  /** Ids of short-lived preview environments among them. */
  previews: Set<string>;
  /** Unmapped environments seen in the reader's view, by id. */
  unmapped: Map<string, EnvironmentRef>;
  /** Environment id of each target key (mapped id, or `_unmapped:<tool name>`). */
  ofState: Map<string, EnvironmentRef>;
  /** Repository key → environment ids it is placed in. */
  ofRepository: Map<string, Set<string>>;
  byName: Map<string, EnvironmentRef>;
}

const unmappedRef = (toolName: string): EnvironmentRef => ({
  id: `${UNMAPPED}:${toolName.toLowerCase()}`,
  name: toolName,
  productionLike: false,
});

async function environmentIndex(
  ctx: ServerContext,
  tenantId: string,
  snap: Snapshot,
): Promise<EnvironmentIndex> {
  const m = ctx.mapping as Partial<MappingService> | undefined;
  const loaded = m?.load ? await m.load(tenantId) : null;
  const configured = loaded
    ? [...loaded.config.environments]
        .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1))
        .map((e) => ({
          id: e.id,
          name: e.name,
          productionLike: e.productionLike ?? e.kind === "production",
        }))
    : [];
  const previews = new Set(
    (loaded?.config.environments ?? []).filter((e) => e.kind === "preview").map((e) => e.id),
  );
  for (const e of loaded?.setup.environments ?? []) {
    // A name only says "preview" for an environment the organisation has not described itself.
    const shortLived = e.productionLike.inferred?.evidence.some(
      (x) => x.rule === "productionLike.short_lived",
    );
    if (
      e.family ||
      (e.origin === "inferred" &&
        !e.productionLike.value &&
        (shortLived || isPreviewName(e.name.value)))
    )
      previews.add(e.id);
  }
  const states = snap.graph.environments;
  const records = states.map((s) => snap.events.get(s.current.eventId)!).filter(Boolean);
  const placements = ctx.mapping
    ? await ctx.mapping.placements(tenantId, records.map(asMappable))
    : new Map();
  const byId = new Map(configured.map((e) => [e.id, e]));
  const ofState = new Map<string, EnvironmentRef>();
  const seen = new Set<string>();
  const unmapped = new Map<string, EnvironmentRef>();
  const ofRepository = new Map<string, Set<string>>();
  for (const s of states) {
    const mapped = placements.get(s.current.eventId)?.environment?.id;
    let ref = mapped ? byId.get(mapped) : undefined;
    if (!ref) {
      // `s.environment` is lower-cased for matching; show the tool's own spelling.
      const current = snap.events.get(s.current.eventId);
      const spelled = current && reportedEnvironmentNames(current)[0]?.name;
      const own = unmappedRef(spelled?.toLowerCase() === s.environment ? spelled : s.environment);
      ref = unmapped.get(own.id) ?? own;
      unmapped.set(ref.id, ref);
    }
    ofState.set(s.key, ref);
    seen.add(ref.id);
    for (const p of s.history) {
      const ev = snap.events.get(p.eventId);
      const repos = new Set([
        ...(ev?.correlation.repositories ?? []),
        ...p.commits.map((c) => c.repository),
      ]);
      for (const r of repos) {
        if (!r) continue;
        const set = ofRepository.get(r) ?? new Set<string>();
        set.add(ref.id);
        ofRepository.set(r, set);
      }
    }
  }
  const ordered = configured.filter((e) => seen.has(e.id));
  // Names that differ only in case are different environments: never guess between them.
  const byName = new Map<string, EnvironmentRef[]>();
  for (const e of configured) {
    const key = e.name.toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), e]);
  }
  return {
    ordered,
    configured,
    previews,
    unmapped,
    ofState,
    ofRepository,
    byName: new Map([...byName].flatMap(([k, list]) => (list.length === 1 ? [[k, list[0]!]] : []))),
  };
}

// --- Reach ---------------------------------------------------------------------

interface Budget {
  left: number;
  deadline: number;
}

async function journeysOf(
  snap: Snapshot,
  change: Change,
  hook: ContainmentHook | undefined,
  tenantId: string,
  budget: Budget,
): Promise<Journey[]> {
  const out = new Map<string, Journey>();
  const walk = (sha: string) => {
    if (out.has(sha)) return out.get(sha);
    const j = buildJourney(snap.graph, change.repoKey, sha, { maxSteps: JOURNEY_STEPS });
    if (j) out.set(sha, j);
    return j;
  };
  for (const sha of change.commits) walk(sha);
  // The commits that carried this one on: its merge commit, the head of its push (batches).
  for (const j of [...out.values()])
    for (const c of j.continuesAs.filter((x) => x.relation !== "later_commit").slice(0, 3))
      walk(c.commitSha);
  // Containment: is the change inside what is live where it has not been seen?
  const primary = out.get(change.commits[0]!) ?? [...out.values()][0];
  if (hook && primary && budget.left > 0 && Date.now() < budget.deadline) {
    const reached = new Set(
      [...out.values()].flatMap((j) => j.environments.map((e) => e.environmentKey)),
    );
    const candidates = containmentCandidates(snap.graph, primary)
      .filter((c) => !reached.has(snap.graph.placements.get(c.placementEventId)!.state.key))
      .slice(0, Math.min(MAX_CONTAINMENT_PER_CHANGE, budget.left));
    budget.left -= candidates.length;
    const results = await Promise.all(
      candidates.map(async (c) => {
        try {
          const v = await hook.isContained(
            tenantId,
            change.repoKey,
            primary.commitSha,
            c.liveCommitSha,
            {
              timeoutMs: Math.max(
                0,
                Math.min(CONTAINMENT_TIMEOUT_MS, budget.deadline - Date.now()),
              ),
            },
          );
          return { ...c, contained: v.contained, reason: v.reason };
        } catch {
          return { ...c, contained: "unknown" as const, reason: "the comparison failed" };
        }
      }),
    );
    if (results.length) out.set(primary.commitSha, applyContainment(snap.graph, primary, results));
  }
  return [...out.values()];
}

const WAIT_ACTIONS = new Set([
  "deployment.review_requested",
  "deployment.protection_rule_requested",
  "deployment.review_approved",
  "deployment.review_rejected",
]);

async function reachFor(
  ctx: ServerContext,
  tenantId: string,
  access: readonly EventAccessRule[] | undefined,
  snap: Snapshot,
  envs: EnvironmentIndex,
  change: Change,
  journeys: Journey[],
): Promise<{ reach: Reach; facts: ReachFacts; previews: ReadonlySet<string> }> {
  const stepIds = new Set(journeys.flatMap((j) => j.steps.map((s) => s.eventId)));
  const placementIds = new Set(
    journeys.flatMap((j) => j.environments.map((e) => e.placementEventId)),
  );
  const steps = [...stepIds]
    .map((id) => snap.events.get(id))
    .filter(Boolean) as CorrelationEventRecord[];
  const deploys = steps.filter(
    (e) =>
      !snap.graph.placements.has(e.id) &&
      (e.action.startsWith("deployment.") || e.action.startsWith("argocd.sync.")) &&
      !WAIT_ACTIONS.has(e.action),
  );
  const waits = steps.filter((e) => WAIT_ACTIONS.has(e.action));
  const details = new Map(
    (
      await listEventsByIds(
        ctx.pool,
        tenantId,
        [...waits.map((e) => e.id), ...placementIds, ...deploys.map((e) => e.id)],
        access,
      )
    ).map((e) => [e.id, e]),
  );
  // Resolve non-placement deployments, and each environment name an approval names.
  const synthetic: CanonicalEvent[] = [];
  const nameIds: { eventId: string; name: string; id: string }[] = [];
  for (const e of waits) {
    let i = 0;
    for (const { name } of reportedEnvironmentNames(details.get(e.id) ?? e)) {
      const id = `${e.id}#${i++}`;
      nameIds.push({ eventId: e.id, name, id });
      synthetic.push(
        asMappable({
          ...e,
          id,
          target: { ...e.target, environment: name },
          correlation: { ...e.correlation, environments: [name] },
        }),
      );
    }
  }
  const resolved = ctx.mapping
    ? await ctx.mapping.placements(tenantId, [...deploys.map(asMappable), ...synthetic])
    : new Map();
  const visible = new Map(envs.ordered.map((e) => [e.id, e]));
  const configured = new Map(envs.configured.map((e) => [e.id, e]));
  const refOf = (mappedId: string | undefined, raw: string | null | undefined) => {
    // The reader sees this event, so also the environment it is placed in, even
    // when nothing has been deployed there yet (a first approval wait).
    if (mappedId && configured.has(mappedId)) return configured.get(mappedId)!;
    if (!raw) return null;
    const named = envs.byName.get(raw.toLowerCase());
    if (named && visible.has(named.id)) return named;
    const own = unmappedRef(raw);
    return envs.unmapped.get(own.id) ?? own;
  };
  const eventEnv = new Map<string, EnvironmentRef>();
  for (const e of deploys) {
    const ref = refOf(
      resolved.get(e.id)?.environment?.id,
      e.target.environment ?? e.correlation.environments?.[0],
    );
    if (ref) eventEnv.set(e.id, ref);
  }
  const waitEnvs = new Map<string, EnvironmentRef[]>();
  for (const n of nameIds) {
    const ref = refOf(resolved.get(n.id)?.environment?.id, n.name);
    if (!ref) continue;
    const list = waitEnvs.get(n.eventId) ?? [];
    if (!list.some((r) => r.id === ref.id)) list.push(ref);
    waitEnvs.set(n.eventId, list);
  }

  // The change's environments: the organisation's visible ones in its order,
  // then unmapped targets this change or its repository touched.
  const repoEnvs = new Set(envs.ofRepository.get(change.repoKey) ?? []);
  const list: EnvironmentRef[] = [...envs.ordered];
  const add = (ref: EnvironmentRef | undefined | null) => {
    if (ref && !list.some((e) => e.id === ref.id)) list.push(ref);
  };
  for (const id of placementIds) {
    const st = snap.graph.placements.get(id)?.state;
    if (st) add(envs.ofState.get(st.key));
  }
  for (const ref of eventEnv.values()) add(ref);
  for (const refs of waitEnvs.values()) for (const r of refs) add(r);
  for (const ref of envs.ofState.values())
    if (ref.id.startsWith(`${UNMAPPED}:`) && repoEnvs.has(ref.id)) add(ref);

  const rank = new Map(envs.configured.map((e, i) => [e.id, i]));
  list.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || 0);
  const previews = new Set([
    ...envs.previews,
    ...list.filter((e) => !rank.has(e.id) && isPreviewName(e.name)).map((e) => e.id),
  ]);
  const result = reachOf({
    graph: snap.graph,
    commits: change.commits,
    journeys,
    environments: list,
    previews,
    repositoryEnvironments: repoEnvs,
    environmentOf: (eventId) => {
      const st = snap.graph.placements.get(eventId)?.state;
      if (st) return envs.ofState.get(st.key)?.id ?? null;
      return eventEnv.get(eventId)?.id ?? null;
    },
    environmentsOfWait: (eventId) => (waitEnvs.get(eventId) ?? []).map((r) => r.id),
    details,
  });
  if (change.closedUnmerged) result.reach.shipped = false;
  return { ...result, previews };
}

// --- Actions -------------------------------------------------------------------

const connectionOf = (e: object): string | null => {
  const id = (e as { connectionId?: unknown }).connectionId;
  return typeof id === "string" ? id : null;
};

const LABELS = new Map<string, string>(GITHUB_OPERATIONS.map((o) => [o[0], o[1]]));

export interface ChangeAction {
  id: string;
  label: string;
  allowed: boolean;
  reason?: string;
  /**
   * What the action applies to, for the existing prepare/confirm endpoints:
   * the workflow run event (`kind: "run"`; approving a pending deployment is
   * an operation on its run) and the GitHub connection that observed it.
   */
  target: {
    kind: "run" | "deployment" | "application";
    eventId: string;
    connectionId: string | null;
  };
}

/**
 * Catalog operations the person could run on this change. `allowed` is a
 * prediction from the person's link and Afe policy (and, for approvals, the
 * reviewers GitHub listed); the action endpoints always re-check live with
 * GitHub (ADR 0014). No GitHub call is made here.
 */
function actionsOf(
  me: Me | null,
  login: string | null,
  change: Change,
  reach: Reach,
  facts: ReachFacts,
  envName: (id: string) => string,
): ChangeAction[] {
  const repo = repositoryName(change.repoKey)!;
  const gate = (action: "github.rerun_failed" | "github.review_deployment") =>
    !me?.githubLinked
      ? "Link your GitHub account in Profile to act on your changes."
      : me.policy.mode !== "source"
        ? "GitHub access is disabled for your account."
        : !permitsGitHubAction(me.policy, repo, action)
          ? "Afe policy restricts this action. Ask an administrator to review your GitHub tool permissions."
          : null;
  const out: ChangeAction[] = [];
  const failedRun = facts.failedRuns.at(-1);
  if (reach.checks.state === "failed" && failedRun) {
    const reason = gate("github.rerun_failed");
    out.push({
      id: "github.rerun_failed",
      label: LABELS.get("github.rerun_failed")!,
      allowed: reason === null,
      ...(reason ? { reason } : {}),
      target: { kind: "run", eventId: failedRun.id, connectionId: connectionOf(failedRun) },
    });
  }
  for (const w of facts.openWaits) {
    if (w.event.action !== "deployment.review_requested") continue;
    const env = envName(w.environmentIds[0]!);
    let reason = gate("github.review_deployment");
    if (
      !reason &&
      w.on.kind === "person" &&
      login &&
      w.on.name.toLowerCase() !== login.toLowerCase()
    )
      reason = `GitHub doesn't list you as a reviewer for ${env}.`;
    if (out.some((a) => a.id === "github.review_deployment" && a.target.eventId === w.event.id))
      continue;
    out.push({
      id: "github.review_deployment",
      label: LABELS.get("github.review_deployment")!,
      allowed: reason === null,
      ...(reason ? { reason } : {}),
      target: { kind: "run", eventId: w.event.id, connectionId: connectionOf(w.event) },
    });
  }
  return out;
}

// --- Entry point ---------------------------------------------------------------

export interface ChangesDeps {
  ctx: ServerContext;
  snapshot: (access: readonly EventAccessRule[] | undefined) => Promise<Snapshot>;
  hook: ContainmentHook | undefined;
}

export async function myChanges(
  deps: ChangesDeps,
  req: FastifyRequest,
  me: Me | null,
  login: string | null,
  access: readonly EventAccessRule[] | undefined,
  q: ChangesQuery,
) {
  const { ctx } = deps;
  const tenantId = req.tenantId!;
  const fp = fingerprint([
    tenantId,
    me?.subject ?? null,
    access === undefined ? null : createHash("sha256").update(JSON.stringify(access)).digest("hex"),
    q.state,
    q.repository ?? null,
    q.reviewed,
    q.limit,
  ]);
  const cursor = q.cursor ? decodeCursor(q.cursor, fp) : null;
  const snapshotSeq = cursor ? cursor.seq : await getLatestSeq(ctx.pool, tenantId);
  if (!me) return { items: [], nextCursor: null, snapshotSeq };

  const cutoff = await ctx.retention.cutoff(tenantId, new Date());
  const repository = q.repository;
  const mine = await listMyChangeEvents(ctx.pool, tenantId, {
    subject: me.subject,
    access,
    occurredFrom: cutoff,
    throughSeq: snapshotSeq,
    ...(repository ? { repository } : {}),
  });
  const prKeys = new Set<string>();
  for (const e of mine) for (const k of e.correlation.pullRequests ?? []) prKeys.add(k);
  const prEvents = await listPullRequestEvents(ctx.pool, tenantId, {
    keys: [...prKeys],
    access,
    occurredFrom: cutoff,
    throughSeq: snapshotSeq,
  });
  let changes = groupChanges(mine, prEvents);
  if (!q.reviewed) changes = changes.filter((c) => !c.onlyReviewed);
  if (repository) changes = changes.filter((c) => repositoryName(c.repoKey) === repository);

  const snap = await deps.snapshot(access);
  // Latest activity of each change in the pinned snapshot (stable across pages).
  for (const c of changes) {
    for (const sha of c.commits)
      for (const id of snap.graph.commitIndex.get(sha) ?? []) {
        const e = snap.events.get(id);
        if (
          e &&
          e.seq <= snapshotSeq &&
          e.occurredAt > c.sortAt &&
          e.correlation.repositories?.includes(c.repoKey)
        )
          c.sortAt = e.occurredAt;
      }
  }
  changes.sort((a, b) =>
    a.sortAt < b.sortAt ? 1 : a.sortAt > b.sortAt ? -1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
  );
  const start = cursor
    ? changes.findIndex(
        (c) => c.sortAt < cursor.at || (c.sortAt === cursor.at && c.key > cursor.key),
      )
    : 0;
  const rest = start < 0 ? [] : changes.slice(start);

  const envs = await environmentIndex(ctx, tenantId, snap);
  const names = new Map<string, string>();
  const budget: Budget = {
    left: MAX_CONTAINMENT_PER_REQUEST,
    deadline: Date.now() + CONTAINMENT_BUDGET_MS,
  };
  const items: unknown[] = [];
  let last: Change | null = null;
  let scanned = 0;
  for (const change of rest) {
    if (items.length >= q.limit || scanned >= MAX_SCANNED) break;
    scanned++;
    last = change;
    const journeys = await journeysOf(snap, change, deps.hook, tenantId, budget);
    const { reach, facts, previews } = await reachFor(
      ctx,
      tenantId,
      access,
      snap,
      envs,
      change,
      journeys,
    );
    for (const e of reach.environments) names.set(e.id, e.name);
    if (
      q.state === "open" &&
      isSettled(reach, previews, change.closedUnmerged, change.openPullRequest)
    )
      continue;
    items.push({
      change: {
        kind: change.kind,
        repository: change.repository,
        number: change.number,
        state: change.state,
        sha: change.commits[0] ?? null,
        title: change.title,
        author: change.author,
        openedAt: change.openedAt,
        mergedAt: change.mergedAt,
        url: change.url,
      },
      reach,
      actions: actionsOf(me, login, change, reach, facts, (id) => names.get(id) ?? id),
    });
  }
  const more = last !== null && rest.indexOf(last) < rest.length - 1;
  return {
    items,
    nextCursor:
      more && last ? encodeCursor({ at: last.sortAt, key: last.key, seq: snapshotSeq }, fp) : null,
    snapshotSeq,
  };
}
