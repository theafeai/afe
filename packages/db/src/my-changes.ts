/**
 * "My changes" reads (AFE-103): the GitHub events that make a change one
 * person's, matched by their numeric GitHub id (never the login, ADR 0020),
 * plus the pull request and detail events needed to describe those changes.
 *
 * Every function is tenant-scoped (rules R5) and applies the caller's access
 * rules as an AND constraint (`eventAccessSql`): `undefined` is an
 * unrestricted principal, `[]` denies everything.
 */
import type { CanonicalEvent, EventAccessRule } from "@afe/core";
import { canonicalJson } from "@afe/core";
import { eventAccessSql } from "./event-query.ts";
import { EVENT_COLUMNS, rowToEvent, type EventRow, type Queryable } from "./event-store.ts";

export const MY_PULL_REQUEST_ACTIONS = [
  "pull_request.opened",
  "pull_request.reopened",
  "pull_request.synchronized",
  "pull_request.closed",
  "pull_request.merged",
] as const;

/** SQL list of fixed action names (constants of this module only). */
function inList(actions: readonly string[]): string {
  for (const a of actions) if (!/^[a-z_]+\.[a-z_]+$/.test(a)) throw new Error("invalid action");
  return actions.map((a) => `'${a}'`).join(", ");
}

export interface MyChangeEventsOptions {
  /** Numeric GitHub user id (`user_external_identities.subject`). */
  subject: string;
  access?: readonly EventAccessRule[];
  /** Retention cutoff: only events with occurredAt >= this. */
  occurredFrom?: Date | null;
  /** Pin to a snapshot: only events with seq <= throughSeq. */
  throughSeq: number;
  /** Lower-case "owner/name": only this repository. */
  repository?: string;
  /** Most events returned, newest first. Default 2000, at most 5000. */
  limit?: number;
}

/**
 * Newest-first GitHub events that are the person's: the same rule as the
 * Activity feed's "only mine" (AFE-104, `isMyChange` / `myChangeSql`), so the
 * two never disagree. An event is the person's when its actor or triggering
 * user (`actor.triggeredBy`) is their numeric GitHub id, or it is a pull
 * request event of a pull request they authored (`data.author.id`).
 * To deduplicate with the Activity query at merge (one shared rule).
 */
export async function listMyChangeEvents(
  db: Queryable,
  tenantId: string,
  options: MyChangeEventsOptions,
): Promise<CanonicalEvent[]> {
  if (!/^[1-9][0-9]{0,19}$/.test(options.subject)) return [];
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 2000), 1), 5000);
  const params: unknown[] = [tenantId, options.subject, options.throughSeq];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const common = [
    "e.tenant_id = $1",
    "e.source = 'github'",
    "e.seq <= $3",
    eventAccessSql(options.access, params),
  ];
  if (options.occurredFrom)
    common.push(`e.occurred_at >= ${p(options.occurredFrom.toISOString())}::timestamptz`);
  if (options.repository)
    common.push(`lower(e.target ->> 'repository') = ${p(options.repository.toLowerCase())}`);
  const where = common.join(" AND ");
  // One branch per index: actor id (0002), PR author and triggering actor
  // (partial indexes of 0043, whose predicates are inlined so the planner can
  // match them). Every pull request action the GitHub connector records is listed.
  const { rows } = await db.query<EventRow>(
    `WITH mine AS (
       SELECT e.id FROM events e WHERE ${where} AND e.actor ->> 'id' = $2
       UNION
       SELECT e.id FROM events e
        WHERE ${where} AND e.action IN (${inList(MY_PULL_REQUEST_ACTIONS)})
          AND e.data -> 'author' ->> 'id' = $2
       UNION
       SELECT e.id FROM events e
        WHERE ${where} AND e.actor ? 'triggeredBy' AND e.actor -> 'triggeredBy' ->> 'id' = $2
     )
     SELECT ${EVENT_COLUMNS} FROM events e JOIN mine m ON m.id = e.id
      WHERE e.tenant_id = $1
      ORDER BY e.occurred_at DESC, e.seq DESC
      LIMIT ${p(limit)}`,
    params,
  );
  return rows.map(rowToEvent);
}

export interface PullRequestEventsOptions {
  /** Pull request keys as in `correlation.pullRequests` (at most 500). */
  keys: readonly string[];
  access?: readonly EventAccessRule[];
  occurredFrom?: Date | null;
  throughSeq: number;
}

/** Pull request events (opened, synchronized, merged ...) of the given pull requests, oldest first. */
export async function listPullRequestEvents(
  db: Queryable,
  tenantId: string,
  options: PullRequestEventsOptions,
): Promise<CanonicalEvent[]> {
  const keys = [...new Set(options.keys)].slice(0, 500);
  if (keys.length === 0) return [];
  const out: CanonicalEvent[] = [];
  for (let i = 0; i < keys.length; i += 50) {
    const chunk = keys.slice(i, i + 50);
    const params: unknown[] = [tenantId, options.throughSeq, [...MY_PULL_REQUEST_ACTIONS]];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const where = [
      "e.tenant_id = $1",
      "e.source = 'github'",
      "e.seq <= $2",
      "e.action = ANY($3::text[])",
      `(${chunk.map((k) => `e.correlation @> ${p(canonicalJson({ pullRequests: [k] }))}::jsonb`).join(" OR ")})`,
      eventAccessSql(options.access, params),
    ];
    if (options.occurredFrom)
      where.push(`e.occurred_at >= ${p(options.occurredFrom.toISOString())}::timestamptz`);
    const { rows } = await db.query<EventRow>(
      `SELECT ${EVENT_COLUMNS} FROM events e WHERE ${where.join(" AND ")}
        ORDER BY e.occurred_at, e.seq LIMIT 5000`,
      params,
    );
    out.push(...rows.map(rowToEvent));
  }
  return out;
}

/** Full events by id (at most 1000), filtered by access. Missing or hidden ids are left out. */
export async function listEventsByIds(
  db: Queryable,
  tenantId: string,
  ids: readonly string[],
  access?: readonly EventAccessRule[],
): Promise<CanonicalEvent[]> {
  const unique = [...new Set(ids)]
    .filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    .slice(0, 1000);
  if (unique.length === 0) return [];
  const params: unknown[] = [tenantId, unique];
  const { rows } = await db.query<EventRow>(
    `SELECT ${EVENT_COLUMNS} FROM events e
      WHERE e.tenant_id = $1 AND e.id = ANY($2::uuid[]) AND ${eventAccessSql(access, params)}`,
    params,
  );
  return rows.map(rowToEvent);
}
