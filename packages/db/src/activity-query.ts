/**
 * Activity feed queries (AFE-104): the events page with kind presets, "my
 * change" and the activity access rule, the other transitions of the
 * activities on a page (rollup across page boundaries) and the pull requests a
 * deployment's commits were merged by. Every function is tenant-scoped (R5).
 */
import {
  ACTIVITY_KIND_ACTIONS,
  ACTIVITY_KIND_ORDER,
  activityIdOf,
  activitySubjectOf,
  canonicalJson,
  isGitHubUserId,
  MY_CHANGE_PULL_REQUEST_ACTIONS,
  type ActivityKind,
  type CanonicalEvent,
  type EventAccessRule,
  type EventFilter,
} from "@afe/core";
import { driftAccessSql } from "./drift.ts";
import { EVENT_COLUMNS, rowToEvent, type EventRow, type Queryable } from "./event-store.ts";
import {
  eventAccessSql,
  eventFilterSql,
  queryEventPage,
  type EventPageResult,
} from "./event-query.ts";

/** Most related transitions read for one page (rollup counts stop there). */
export const MAX_RELATED_EVENTS = 5000;

/** SQL predicate selecting the given kinds (alias `e`). */
export function activityKindSql(kinds: readonly ActivityKind[], params: unknown[]): string {
  const matches = (kind: Exclude<ActivityKind, "actions">) =>
    eventFilterSql({ actions: [...ACTIVITY_KIND_ACTIONS[kind]] }, params)[0]!;
  const parts = kinds.map((kind) =>
    kind === "actions"
      ? `NOT (${ACTIVITY_KIND_ORDER.map(matches).join(" OR ")})`
      : // Kinds are checked in order, so a kind excludes the ones before it.
        [
          matches(kind),
          ...ACTIVITY_KIND_ORDER.slice(0, ACTIVITY_KIND_ORDER.indexOf(kind)).map(
            (k) => `NOT ${matches(k)}`,
          ),
        ].join(" AND "),
  );
  return parts.length ? `(${parts.map((p) => `(${p})`).join(" OR ")})` : "TRUE";
}

/**
 * SQL form of `isMyChange` (`@afe/core`): the ids of the person's events, as a
 * UNION with one branch per index so each branch uses its own: the actor id
 * (`events_tenant_actor_id_idx`, 0002), the pull request author and the
 * triggering user (the partial indexes of 0043, whose predicates are written
 * out so the planner matches them). Every branch requires `source = 'github'`.
 * Tenant in `$1`; `where` adds conditions on alias `m` to every branch (snapshot,
 * retention, repository, access). The id must be a numeric GitHub id
 * (`isGitHubUserId`) and is passed as a parameter.
 *
 * This is the one definition of "my change" in SQL: the Activity feed's
 * `me=true` (`myChangeSql`) and `/api/me/changes` (`listMyChangeEvents`) both
 * use it, so "only mine" and My changes never disagree.
 */
export function myChangeIdsSql(
  githubId: string,
  params: unknown[],
  where: (alias: string) => string[] = () => [],
): string {
  if (!isGitHubUserId(githubId)) throw new Error("not a GitHub user id");
  params.push(githubId);
  const id = `$${params.length}`;
  const prActions = MY_CHANGE_PULL_REQUEST_ACTIONS.map((x) => `'${x}'`).join(", ");
  const arms = [
    `m.actor ->> 'id' = ${id}`,
    `m.action IN (${prActions}) AND m.data -> 'author' ->> 'id' = ${id}`,
    `m.actor ? 'triggeredBy' AND m.actor -> 'triggeredBy' ->> 'id' = ${id}`,
  ];
  const common = ["m.tenant_id = $1", "m.source = 'github'", ...where("m")].join(" AND ");
  return arms.map((arm) => `SELECT m.id FROM events m WHERE ${common} AND ${arm}`).join(" UNION ");
}

/** "My change" as a predicate on alias `e`; null or a non-numeric id selects nothing. */
export function myChangeSql(githubId: string | null, params: unknown[]): string {
  if (!isGitHubUserId(githubId)) return "FALSE";
  return `e.id IN (${myChangeIdsSql(githubId, params)})`;
}

/**
 * Access rule of the feed (alias `e`, tenant in `$1`). Tool events use the
 * event access rules. Afe's own drift and gap events are not tool events:
 * - a drift event is visible when its finding is (`driftAccessSql`: every
 *   evidence event of the finding must be visible);
 * - a gap event is visible when the person can see at least one event that
 *   connection observed from that source.
 */
export function activityAccessSql(
  access: readonly EventAccessRule[] | undefined,
  params: unknown[],
): string {
  if (access === undefined) return "TRUE";
  if (access.length === 0) return "FALSE";
  const tool = eventAccessSql(access, params, "e");
  const drift = `EXISTS (SELECT 1 FROM drift_findings f
      WHERE f.tenant_id = $1 AND f.id::text = e.data #>> '{finding,id}'
        AND ${driftAccessSql(access, params)})`;
  const gap = `EXISTS (SELECT 1 FROM events g
      WHERE g.tenant_id = $1 AND g.connection_id = e.connection_id
        AND g.source = e.data #>> '{gap,source}' AND g.source <> 'afe'
        AND ${eventAccessSql(access, params, "g")})`;
  return `(CASE
    WHEN e.source = 'afe' AND e.action LIKE 'drift.finding.%' THEN ${drift}
    WHEN e.source = 'afe' AND e.action LIKE 'observation\\_gap.%' ESCAPE '\\' THEN ${gap}
    ELSE ${tool} END)`;
}

export interface ActivityQueryOptions {
  filter?: EventFilter;
  /** Kind presets (none = every kind). */
  kinds?: readonly ActivityKind[];
  /** `me=true`: the person's numeric GitHub id, or null when they have none. */
  me?: { githubId: string | null };
  /** Undefined: unrestricted principal; []: deny all. */
  access?: readonly EventAccessRule[];
  limit?: number;
  cursor?: string | null;
}

function activityWhere(o: ActivityQueryOptions) {
  return (params: unknown[]) => [
    ...(o.kinds?.length ? [activityKindSql(o.kinds, params)] : []),
    ...(o.me ? [myChangeSql(o.me.githubId, params)] : []),
  ];
}

/** One page of the feed, newest first, with the same cursor as `queryEvents`. */
export async function queryActivity(
  db: Queryable,
  tenantId: string,
  o: ActivityQueryOptions = {},
): Promise<EventPageResult> {
  return queryEventPage(db, tenantId, {
    filter: o.filter,
    order: "desc",
    limit: o.limit,
    cursor: o.cursor,
    access: o.access,
    extraWhere: activityWhere(o),
    accessSql: (params) => activityAccessSql(o.access, params),
    fingerprintExtra: {
      view: "activity",
      kinds: [...(o.kinds ?? [])].sort().join(","),
      me: o.me ? (o.me.githubId ?? "-") : "",
    },
  });
}

/**
 * Other visible transitions of the activities of `events` (same filter, kinds,
 * "me" and access; at most `snapshotSeq`), excluding `events` themselves.
 * Capped at MAX_RELATED_EVENTS, oldest dropped first.
 */
export async function relatedActivityEvents(
  db: Queryable,
  tenantId: string,
  events: readonly CanonicalEvent[],
  o: ActivityQueryOptions & { snapshotSeq: number },
): Promise<CanonicalEvent[]> {
  const params: unknown[] = [tenantId];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const seen = new Set<string>();
  const subjects: string[] = [];
  const wanted = new Set<string>();
  for (const e of events) {
    const s = activitySubjectOf(e);
    if (!s) continue;
    wanted.add(activityIdOf(e));
    const key = `${e.source}|${s.family}|${s.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    switch (s.family) {
      case "drift":
      case "gap": {
        const path = s.family === "drift" ? "{finding,id}" : "{gap,gapId}";
        subjects.push(`(e.source = 'afe' AND e.data #>> '${path}' = ${p(s.value)})`);
        break;
      }
      case "sync":
        subjects.push(
          `(e.source = 'argocd' AND e.source_event_id = ANY(${p([`${s.value}:started`, `${s.value}:finished`])}::text[]))`,
        );
        break;
      default: {
        const byTarget = `(e.source = ${p(e.source)} AND e.target ->> 'type' = ${p(e.target.type)}
          AND e.target ->> 'id' = ${p(s.targetId ?? s.value)})`;
        subjects.push(
          s.family === "run" && s.runId
            ? `(${byTarget} OR (e.source = 'github' AND e.action LIKE 'workflow\\_job.%' ESCAPE '\\'
                AND e.correlation @> ${p(canonicalJson({ runIds: [s.runId] }))}::jsonb))`
            : byTarget,
        );
      }
    }
  }
  if (subjects.length === 0) return [];
  const where = [
    "e.tenant_id = $1",
    `e.seq <= ${p(o.snapshotSeq)}`,
    `NOT (e.id = ANY(${p(events.map((e) => e.id))}::uuid[]))`,
    `(${subjects.join(" OR ")})`,
    ...eventFilterSql(o.filter ?? {}, params),
    ...activityWhere(o)(params),
    activityAccessSql(o.access, params),
  ];
  const { rows } = await db.query<EventRow>(
    `SELECT ${EVENT_COLUMNS} FROM events e WHERE ${where.join(" AND ")}
      ORDER BY e.occurred_at DESC, e.seq DESC LIMIT ${p(MAX_RELATED_EVENTS)}`,
    params,
  );
  return rows.map(rowToEvent).filter((e) => wanted.has(activityIdOf(e)));
}

export interface MergedPullRequest {
  /** `owner/name` as GitHub reports it. */
  repository: string;
  number: number;
}

/**
 * Visible `pull_request.merged` events whose merge commit is one of `shas`
 * (full, lower-case), keyed by that SHA. At most 200 SHAs are looked up.
 */
export async function mergedPullRequestsForCommits(
  db: Queryable,
  tenantId: string,
  shas: readonly string[],
  access?: readonly EventAccessRule[],
): Promise<Map<string, MergedPullRequest>> {
  const out = new Map<string, MergedPullRequest>();
  const list = [...new Set(shas)].filter((s) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(s));
  if (list.length === 0) return out;
  const params: unknown[] = [tenantId, list.slice(0, 200)];
  const allowed = eventAccessSql(access, params);
  const { rows } = await db.query<{ sha: string; repository: string | null; number: string }>(
    `SELECT e.data ->> 'mergeCommitSha' AS sha, e.target ->> 'repository' AS repository,
            e.data ->> 'number' AS number
       FROM events e
      WHERE e.tenant_id = $1 AND e.source = 'github' AND e.action = 'pull_request.merged'
        AND e.data ->> 'mergeCommitSha' = ANY($2::text[]) AND ${allowed}
      ORDER BY e.occurred_at DESC`,
    params,
  );
  for (const r of rows) {
    const n = Number(r.number);
    if (!out.has(r.sha) && r.repository && Number.isSafeInteger(n)) {
      out.set(r.sha, { repository: r.repository, number: n });
    }
  }
  return out;
}
