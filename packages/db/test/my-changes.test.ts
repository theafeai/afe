import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import type { CanonicalEventInputLike } from "@afe/core";
import {
  ingestEvent,
  listEventsByIds,
  listMyChangeEvents,
  listPullRequestEvents,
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
  });
  afterAll(async () => {
    await pool.end();
  });

  it("matches the numeric GitHub id as author, actor and triggering actor, GitHub only", async () => {
    const got = await listMyChangeEvents(pool, "default", { subject: "501", throughSeq: 1000 });
    expect(new Set(got.map((e) => e.id))).toEqual(
      new Set([ids.push, ids.pr, ids.rerun, ids.merged, ids.hidden]),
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
});
