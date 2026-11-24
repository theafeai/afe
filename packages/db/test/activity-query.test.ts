import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import {
  ACTIVITY_KINDS,
  activityKindOf,
  DISPLAY_TOOLS,
  displayToolOf,
  isMyChange,
  observationGapOpened,
  type CanonicalEvent,
  type CanonicalEventInputLike,
  type JsonObject,
} from "@afe/core";
import { createTestPool } from "../src/testing.ts";
import { ingestEvent, queryActivity, queryEvents, relatedActivityEvents } from "../src/index.ts";

let n = 0;
function ev(
  source: string,
  action: string,
  o: Partial<CanonicalEventInputLike> & { data?: JsonObject } = {},
): CanonicalEventInputLike {
  n += 1;
  return {
    source,
    sourceEventId: `t:${n}`,
    action,
    actor: { type: "user", id: String(100 + (n % 3)), login: `u${n % 3}` },
    target: { type: "repository", id: "acme/api", repository: "acme/api" },
    trigger: { type: "push" },
    outcome: "succeeded",
    occurredAt: new Date(Date.UTC(2026, 10, 24, 10, n)),
    observedAt: new Date(Date.UTC(2026, 10, 24, 10, n)),
    observation: { method: "webhook" },
    correlation: {},
    ...o,
  };
}

const inputs: CanonicalEventInputLike[] = [
  ev("github", "ref.pushed"),
  ev("github", "pull_request.merged", { data: { number: 4, author: { id: "101" } } }),
  ev("github", "workflow_run.completed"),
  ev("github", "workflow_job.completed"),
  ev("github", "repository_dispatch.received"),
  ev("github", "deployment.review_requested"),
  ev("github", "deployment.created", { data: { deployment: { performedViaGithubApp: "vercel" } } }),
  ev("github", "deployment.created", {
    data: { deployment: { creator: { login: "Vercel[bot]" } }, run: null },
  }),
  ev("github", "deployment.status_updated", {
    data: { deployment: {}, status: { performedViaGithubApp: "terraform-cloud" } },
  }),
  ev("github", "deployment.created", { data: { deployment: {}, run: { id: 5 } } }),
  ev("github", "deployment.created", {
    data: { deployment: { performedViaGithubApp: "github-actions" } },
  }),
  ev("github", "deployment.created", { data: { deployment: { creator: { login: "sam" } } } }),
  ev("github", "deployment.deleted"),
  ev("github", "artifact.published"),
  ev("argocd", "argocd.sync.succeeded"),
  ev("argocd", "argocd.application.updated"),
  ev("vercel", "deployment.promoted"),
  ev("terraform", "terraform.plan.completed"),
  ev("terraform", "terraform.apply.completed"),
  ev("afe", "drift.finding.opened", { data: { finding: { id: "f" } } }),
  observationGapOpened({
    gapId: "g",
    connectionId: "c1",
    source: "github",
    startedAt: new Date(Date.UTC(2026, 10, 24, 9)),
    reason: "webhook_delivery_failed",
  }),
  ev("afe", "config.mapping.changed"),
  ev("github", "workflow_run.completed", {
    actor: { type: "user", id: "7", triggeredBy: { type: "user", id: "101" } },
  }),
];

describe("activity queries (AFE-104, AFE-105)", () => {
  let pool: pg.Pool;
  let stored: CanonicalEvent[];

  beforeAll(async () => {
    pool = await createTestPool();
    await pool.query("INSERT INTO tenants (id, name) VALUES ('other', 'Other')");
    stored = [];
    for (const input of inputs) stored.push((await ingestEvent(pool, "default", input)).event!);
    await ingestEvent(pool, "other", ev("github", "workflow_run.completed"));
  });
  afterAll(async () => {
    await pool.end();
  });

  const ids = (events: CanonicalEvent[]) => events.map((e) => e.id).sort();

  it("the SQL tool filter selects exactly what displayToolOf says", async () => {
    for (const tool of DISPLAY_TOOLS) {
      const page = await queryEvents(pool, "default", { filter: { tools: [tool] }, limit: 1000 });
      expect(ids(page.events), tool).toEqual(ids(stored.filter((e) => displayToolOf(e) === tool)));
    }
    const vercel = await queryEvents(pool, "default", { filter: { tools: ["vercel"] } });
    expect(vercel.events).toHaveLength(3);
  });

  it("the SQL kind presets select exactly what activityKindOf says", async () => {
    for (const kind of ACTIVITY_KINDS) {
      const r = await queryActivity(pool, "default", { kinds: [kind], limit: 1000 });
      expect(ids(r.page.events), kind).toEqual(
        ids(stored.filter((e) => activityKindOf(e) === kind)),
      );
    }
    const all = await queryActivity(pool, "default", { kinds: [...ACTIVITY_KINDS], limit: 1000 });
    expect(all.page.events).toHaveLength(stored.length);
  });

  it("me selects exactly what isMyChange says, and nothing without an id", async () => {
    const r = await queryActivity(pool, "default", { me: { githubId: "101" }, limit: 1000 });
    expect(ids(r.page.events)).toEqual(ids(stored.filter((e) => isMyChange(e, "101"))));
    expect(r.page.events.length).toBeGreaterThan(2);
    const none = await queryActivity(pool, "default", { me: { githubId: null } });
    expect(none.page.events).toEqual([]);
  });

  it("denies everything for an empty rule list and never reads another tenant", async () => {
    expect((await queryActivity(pool, "default", { access: [] })).page.events).toEqual([]);
    const other = await queryActivity(pool, "other", {});
    expect(other.page.events).toHaveLength(1);
    expect(other.page.events[0]!.tenantId).toBe("other");
    // Related transitions are looked up in the caller's tenant only: tenant "other"
    // has a run with the same target as "default"'s runs.
    const run = stored.filter((e) => e.action === "workflow_run.completed");
    const related = await relatedActivityEvents(pool, "default", run.slice(0, 1), {
      snapshotSeq: 1_000_000,
    });
    expect(related.length).toBeGreaterThan(0);
    expect(related.every((e) => e.tenantId === "default")).toBe(true);
    const fromOther = await relatedActivityEvents(pool, "other", run.slice(0, 1), {
      snapshotSeq: 1_000_000,
    });
    expect(fromOther.every((e) => e.tenantId === "other")).toBe(true);
  });

  it("binds cursors to kinds and me", async () => {
    const r = await queryActivity(pool, "default", { kinds: ["runs"], limit: 1 });
    expect(r.page.nextCursor).not.toBeNull();
    await expect(
      queryActivity(pool, "default", { kinds: ["changes"], cursor: r.page.nextCursor }),
    ).rejects.toThrow(/different query/);
  });
});
