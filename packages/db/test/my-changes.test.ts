import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { isMyChange, type CanonicalEventInputLike } from "@afe/core";
import {
  ingestEvent,
  listEventsByIds,
  listMyChangeEvents,
  listPullRequestEvents,
  myChangeSql,
  queryActivity,
  queryEvents,
} from "../src/index.ts";
import { createTestPool } from "../src/testing.ts";

const SHA = "a".repeat(40);
let n = 0;
function event(o: Partial<CanonicalEventInputLike> & { action: string }): CanonicalEventInputLike {
  n++;
  return {
    source: "github",
    sourceEventId: `my:${n}`,
    actor: { type: "user", id: "501", login: "sam" },
    target: { type: "other", id: `acme/web#${n}`, repository: "acme/web" },
    trigger: { type: "push" },
    outcome: "none",
    occurredAt: new Date(Date.now() - n * 60_000).toISOString(),
    observedAt: new Date().toISOString(),
    observation: { method: "webhook" },
    correlation: { commitShas: [SHA], repositories: ["github.com/acme/web"] },
    ...o,
  };
}

describe("my changes reads (AFE-103)", () => {
  let pool: pg.Pool;
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    pool = await createTestPool();
    await pool.query(
      "INSERT INTO tenants (id, name) VALUES ('other', 'Other') ON CONFLICT DO NOTHING",
    );
    const add = async (tenant: string, key: string, e: CanonicalEventInputLike) => {
      const r = await ingestEvent(pool, tenant, e);
      ids[key] = r.event!.id;
    };
    await add("default", "push", event({ action: "ref.pushed" }));
    await add(
      "default",
      "pr",
      event({
        action: "pull_request.opened",
        actor: { type: "user", id: "900", login: "lee" },
        correlation: {
          commitShas: [SHA],
          repositories: ["github.com/acme/web"],
          pullRequests: ["github.com/acme/web#7"],
        },
        data: { author: { type: "user", id: "501", login: "sam" }, title: "Mine" },
      }),
    );
    await add(
      "default",
      "rerun",
      event({
        action: "workflow_run.completed",
        actor: { type: "user", id: "900", triggeredBy: { type: "user", id: "501" } },
      }),
    );
    // Same rule as Activity "only mine": any GitHub event whose actor is me.
    await add(
      "default",
      "merged",
      event({
        action: "pull_request.merged",
        data: { author: { type: "user", id: "900", login: "lee" } },
      }),
    );
    await add(
      "default",
      "someone",
      event({ action: "ref.pushed", actor: { type: "user", id: "900", login: "sam" } }),
    );
    await add("default", "vercel", event({ source: "vercel", action: "deployment.created" }));
    await add(
      "default",
      "hidden",
      event({ action: "ref.pushed", target: { type: "ref", id: "x", repository: "acme/secret" } }),
    );
    await add("other", "otherTenant", event({ action: "ref.pushed" }));
    // Edge cases both forms must agree on: an author field outside pull request
    // events is not authorship; a GitHub Actions run triggered by someone else.
    await add(
      "default",
      "authorNotPr",
      event({
        action: "release.published",
        actor: { type: "user", id: "900", login: "lee" },
        data: { author: { type: "user", id: "501", login: "sam" } },
      }),
    );
    await add(
      "default",
      "triggeredOther",
      event({
        action: "workflow_run.completed",
        actor: { type: "user", id: "501", triggeredBy: { type: "user", id: "900" } },
      }),
    );
    await add(
      "default",
      "prClosedByOther",
      event({
        action: "pull_request.closed",
        actor: { type: "user", id: "900", login: "lee" },
        data: { author: { type: "user", id: "501", login: "sam" } },
      }),
    );
  });
  afterAll(async () => {
    await pool.end();
  });

  it("matches the numeric GitHub id as author, actor and triggering actor, GitHub only", async () => {
    const got = await listMyChangeEvents(pool, "default", { subject: "501", throughSeq: 1000 });
    expect(new Set(got.map((e) => e.id))).toEqual(
      new Set([
        ids.push,
        ids.pr,
        ids.rerun,
        ids.merged,
        ids.hidden,
        ids.triggeredOther,
        ids.prClosedByOther,
      ]),
    );
    // Same login, other id: not mine. Vercel ids are another namespace.
    expect(got.map((e) => e.id)).not.toContain(ids.someone);
    expect(got.map((e) => e.id)).not.toContain(ids.vercel);
    expect(await listMyChangeEvents(pool, "default", { subject: "sam", throughSeq: 1000 })).toEqual(
      [],
    );
  });

  it("is tenant-scoped and applies access rules", async () => {
    const other = await listMyChangeEvents(pool, "other", { subject: "501", throughSeq: 1000 });
    expect(other.map((e) => e.id)).toEqual([ids.otherTenant]);
    const scoped = await listMyChangeEvents(pool, "default", {
      subject: "501",
      throughSeq: 1000,
      access: [{ source: "github", resource: "repository:acme/web" }],
    });
    expect(scoped.map((e) => e.id)).not.toContain(ids.hidden);
    expect(
      await listMyChangeEvents(pool, "default", { subject: "501", throughSeq: 1000, access: [] }),
    ).toEqual([]);
    expect(await listEventsByIds(pool, "other", [ids.push!])).toEqual([]);
    expect(await listEventsByIds(pool, "default", [ids.hidden!], [])).toEqual([]);
    expect(
      await listPullRequestEvents(pool, "other", {
        keys: ["github.com/acme/web#7"],
        throughSeq: 1000,
      }),
    ).toEqual([]);
    const prs = await listPullRequestEvents(pool, "default", {
      keys: ["github.com/acme/web#7"],
      throughSeq: 1000,
    });
    expect(prs.map((e) => e.id)).toEqual([ids.pr]);
  });

  it("is one rule: My changes, Activity's only mine and isMyChange select the same events", async () => {
    for (const subject of ["501", "900", "sam", "0"]) {
      const mine = await listMyChangeEvents(pool, "default", { subject, throughSeq: 1000 });
      const feed: string[] = [];
      let cursor: string | null = null;
      do {
        const r = await queryActivity(pool, "default", {
          me: { githubId: subject },
          limit: 500,
          cursor,
        });
        feed.push(...r.page.events.map((e) => e.id));
        cursor = r.page.nextCursor;
      } while (cursor);
      const all = (await queryEvents(pool, "default", { limit: 500 })).events;
      const pure = all.filter((e) => isMyChange(e, subject)).map((e) => e.id);
      expect(new Set(feed), subject).toEqual(new Set(mine.map((e) => e.id)));
      expect(new Set(pure), subject).toEqual(new Set(feed));
    }
    const got = new Set(
      (await listMyChangeEvents(pool, "default", { subject: "501", throughSeq: 1000 })).map(
        (e) => e.id,
      ),
    );
    expect(got.has(ids.prClosedByOther!)).toBe(true);
    expect(got.has(ids.triggeredOther!)).toBe(true);
    expect(got.has(ids.authorNotPr!)).toBe(false);
  });

  it("keeps each arm on an index the planner can use (0002, 0043)", async () => {
    const params: unknown[] = ["default"];
    const where = myChangeSql("501", params);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Enough synthetic events (rolled back below) for the planner to prefer the
      // indexes over a scan, as on a real tenant: many people, pushes, runs and PRs.
      await client.query(
        `INSERT INTO events (id, tenant_id, seq, schema_version, source, source_event_id,
           action, actor, target, trigger, outcome, occurred_at, observed_at, recorded_at,
           observation, correlation, data)
         SELECT gen_random_uuid(), 'default', 100000 + g, 1, 'github', 'bulk:' || g,
           (ARRAY['ref.pushed', 'workflow_run.completed', 'pull_request.opened'])[1 + g % 3],
           CASE WHEN g % 7 = 0
             THEN jsonb_build_object('type', 'user', 'id', (g % 3000)::text,
                    'triggeredBy', jsonb_build_object('type', 'user', 'id', (g % 2999)::text))
             ELSE jsonb_build_object('type', 'user', 'id', (g % 3000)::text) END,
           '{"type":"other","id":"x"}', '{"type":"push"}', 'none',
           now() - g * interval '1 minute', now(), now(), '{"method":"webhook"}', '{}',
           jsonb_build_object('author', jsonb_build_object('id', (g % 3001)::text))
         FROM generate_series(1, 30000) g`,
      );
      await client.query("ANALYZE events");
      const { rows } = await client.query<{ "QUERY PLAN": string }>(
        `EXPLAIN SELECT e.id FROM events e WHERE e.tenant_id = $1 AND ${where}`,
        params,
      );
      const plan = rows.map((r) => r["QUERY PLAN"]).join("\n");
      expect(plan).toContain("events_tenant_actor_id_idx");
      expect(plan).toContain("events_tenant_pr_author_idx");
      expect(plan).toContain("events_tenant_triggered_by_idx");
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });
});
