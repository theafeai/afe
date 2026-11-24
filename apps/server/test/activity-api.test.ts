import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import {
  observationGapClosed,
  observationGapOpened,
  type CanonicalEvent,
  type CanonicalEventInputLike,
  type EventAccessRule,
  type JsonObject,
} from "@afe/core";
import { EnvKeyProvider } from "@afe/core/security";
import { driftFindingOpened, driftFindingResolved } from "@afe/core/drift";
import { createLocalUser, ingestEvent, insertDriftFinding, type DriftFindingWrite } from "@afe/db";
import { createTestPool, seedLegacyToolPolicy } from "@afe/db/testing";
import * as toolAccess from "../src/auth/tool-accounts.ts";
import type { ToolAccount } from "../src/auth/tool-accounts.ts";
import { buildAfe, loadConfig, type AfeApp } from "../src/index.ts";
import { createMappingModule } from "../src/mapping/index.ts";
import { eventsApiModule } from "../src/api/events.ts";
import { activityApiModule, type ActivityItem } from "../src/api/activity.ts";
import { createCorrelationModule } from "../src/correlation/index.ts";

const ADMIN = "a".repeat(40);
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const C1 = "11111111-1111-4111-8111-111111111111";
const C2 = "22222222-2222-4222-8222-222222222222";
const at = (min: number) => new Date(Date.UTC(2026, 10, 24, 10, min));

let n = 0;
function gh(action: string, o: Partial<CanonicalEventInputLike> & { data?: JsonObject } = {}) {
  n += 1;
  return {
    source: "github",
    sourceEventId: `t:${n}`,
    connectionId: C1,
    action,
    actor: { type: "user", id: "555", login: "someone" },
    target: { type: "repository", id: "acme/payments", repository: "acme/payments" },
    trigger: { type: "push" },
    outcome: "succeeded",
    occurredAt: at(n),
    observedAt: at(n),
    observation: { method: "webhook" },
    correlation: { repositories: ["github.com/acme/payments"] },
    ...o,
  } as CanonicalEventInputLike;
}

const deployTarget = {
  type: "deployment",
  id: "acme/payments/deployments/11",
  repository: "acme/payments",
  environment: "prod-us",
} as const;
const deployCorr = {
  commitShas: [SHA_A],
  repositories: ["github.com/acme/payments"],
  environments: ["prod-us"],
  deploymentIds: ["github:11"],
};
const runTarget = {
  type: "workflow_run",
  id: "acme/payments/actions/runs/9",
  repository: "acme/payments",
  url: "https://github.com/acme/payments/actions/runs/9",
} as const;

let pool: pg.Pool, afe: AfeApp;
let alice: Awaited<ReturnType<typeof createLocalUser>>;
const stored = new Map<string, CanonicalEvent>();
const sourceRules = new Map<string, EventAccessRule[]>();
const findingIds = { visible: "" };

async function put(name: string, input: CanonicalEventInputLike, tenant = "default") {
  const r = await ingestEvent(pool, tenant, input);
  stored.set(name, r.event!);
  return r.event!;
}

const headers = (token: string) => ({ authorization: `Bearer ${token}` });
const get = (url: string, token = ADMIN) => afe.app.inject({ url, headers: headers(token) });
const post = (url: string, payload: unknown) =>
  afe.app.inject({
    method: "POST",
    url,
    headers: { ...headers(ADMIN), "content-type": "application/json" },
    payload: JSON.stringify(payload),
  });
const items = async (url: string, token = ADMIN): Promise<ActivityItem[]> => {
  const res = await get(url, token);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().items;
};

async function grant(resources: string[]) {
  await seedLegacyToolPolicy(pool, "default", alice.user.id, "github", {
    mode: "source",
    custom: [],
  });
  sourceRules.set(
    alice.user.id,
    resources.map((resource) => ({ source: "github", resource })),
  );
  vi.spyOn(toolAccess, "toolAccounts").mockImplementation(async (_ctx, _tid, uid) =>
    sourceRules.has(uid)
      ? [
          {
            tool: "github",
            account_name: uid,
            credential_id: `cred:${uid}`,
            context: {},
          } as ToolAccount,
        ]
      : [],
  );
  vi.spyOn(toolAccess, "sourceAccess").mockImplementation(
    async (_ctx, _tid, account) => sourceRules.get(account.account_name) ?? [],
  );
}

function finding(id: string, evidence: string[], title: string): DriftFindingWrite {
  const now = at(40);
  return {
    id,
    type: "manual_override",
    severity: "high",
    status: "resolved",
    targetKey: `github:${title}`,
    targetSource: "github",
    targetLabel: title,
    toolEnvironment: "prod-us",
    serviceId: "payments",
    serviceName: "Payments",
    environmentId: "prod",
    environmentName: "prod-us",
    title,
    explanation: title,
    openingEventId: evidence[0]!,
    latestEventId: evidence[0]!,
    resolvedByEventId: null,
    firstSeenAt: now,
    lastSeenAt: now,
    resolvedAt: now,
    evidence: evidence.map((eventId) => ({
      eventId,
      role: "placement",
      at: now.toISOString(),
      summary: title,
    })),
    evidenceOmitted: 0,
    details: {},
    fingerprint: title,
    detectedAt: now,
    updatedAt: now,
    openedRecordedAt: now,
    resolvedRecordedAt: now,
    alert: false,
    openedNotifiedAt: null,
    resolvedNotifiedAt: null,
  } as DriftFindingWrite;
}

function findingEventData(id: string, title: string) {
  return {
    id,
    type: "manual_override",
    severity: "high" as const,
    title,
    explanation: title,
    targetKey: `github:${title}`,
    targetLabel: title,
    targetSource: "github",
    toolEnvironment: "prod-us",
    service: "payments",
    environment: "prod",
    firstSeenAt: at(41).toISOString(),
    resolvedAt: at(42).toISOString(),
    openingEventId: randomUUID(),
    resolvedByEventId: null,
    evidenceEventIds: [],
  };
}

beforeAll(async () => {
  pool = await createTestPool();
  await pool.query("INSERT INTO tenants (id, name) VALUES ('other', 'Other')");
  afe = await buildAfe({
    pool,
    logLevel: "silent",
    config: loadConfig({ DATABASE_URL: "unused", AFE_ADMIN_TOKEN: ADMIN }),
    keys: new EnvKeyProvider({ keys: { k1: randomBytes(32) } }),
    connectors: [
      createMappingModule(),
      createCorrelationModule({ now: () => at(60), minRecomputeMs: 0 }),
      eventsApiModule,
      activityApiModule,
    ],
  });
  expect(
    (await post("/api/mapping/services", { id: "payments", name: "Payments" })).statusCode,
  ).toBe(201);
  expect(
    (await post("/api/mapping/environments", { id: "prod", name: "prod-us", kind: "production" }))
      .statusCode,
  ).toBe(201);
  for (const rule of [
    {
      kind: "service",
      field: "github.repository",
      match: "exact",
      pattern: "acme/payments",
      targetId: "payments",
    },
    {
      kind: "environment",
      field: "github.environment",
      match: "exact",
      pattern: "prod-us",
      targetId: "prod",
    },
  ])
    expect((await post("/api/mapping/rules", rule)).statusCode).toBe(201);
  alice = await createLocalUser(pool, "default", "alice");

  // Oldest first. A merged PR by 101, its CI run, a deployment with three
  // transitions, a Vercel-created GitHub deployment, a push to a repository
  // alice cannot see, a drift finding (opened, resolved) and a gap.
  await put(
    "vercelDeploy",
    gh("deployment.created", {
      target: { ...deployTarget, id: "acme/payments/deployments/12" },
      correlation: { ...deployCorr, commitShas: [SHA_B], deploymentIds: ["github:12"] },
      actor: { type: "bot", id: "8", login: "vercel[bot]" },
      data: { deployment: { performedViaGithubApp: "vercel" }, run: null },
    }),
  );
  await put(
    "pr",
    gh("pull_request.merged", {
      target: { type: "repository", id: "acme/payments#4211", repository: "acme/payments" },
      actor: { type: "user", id: "555", login: "merger" },
      data: { number: 4211, mergeCommitSha: SHA_A, author: { id: "101", login: "alice-gh" } },
      correlation: { commitShas: [SHA_A], repositories: ["github.com/acme/payments"] },
    }),
  );
  for (const [name, action] of [
    ["runRequested", "workflow_run.requested"],
    ["runCompleted", "workflow_run.completed"],
  ] as const)
    await put(
      name,
      gh(action, {
        target: runTarget,
        actor: { type: "user", id: "101", login: "alice-gh" },
        correlation: { commitShas: [SHA_A], runIds: ["github:9"] },
        data: { run: { id: 9, name: "ci", url: runTarget.url } },
      }),
    );
  await put(
    "deployCreated",
    gh("deployment.created", {
      target: deployTarget,
      correlation: deployCorr,
      outcome: "pending",
      data: { deployment: {}, run: { id: 9 } },
    }),
  );
  await put(
    "deployRunning",
    gh("deployment.status_updated", {
      target: deployTarget,
      correlation: deployCorr,
      outcome: "in_progress",
      data: { deployment: {}, run: { id: 9 } },
    }),
  );
  await put(
    "deployDone",
    gh("deployment.status_updated", {
      target: deployTarget,
      correlation: deployCorr,
      outcome: "succeeded",
      data: { deployment: {}, run: { id: 9 } },
    }),
  );
  await put(
    "secretPush",
    gh("ref.pushed", {
      target: {
        type: "ref",
        id: "acme/secret:refs/heads/main",
        repository: "acme/secret",
        ref: "refs/heads/main",
      },
      actor: { type: "user", id: "101", login: "alice-gh" },
      correlation: { repositories: ["github.com/acme/secret"] },
    }),
  );

  const visibleId = randomUUID(),
    hiddenId = randomUUID();
  findingIds.visible = visibleId;
  await insertDriftFinding(
    pool,
    "default",
    finding(visibleId, [stored.get("deployDone")!.id], "visible drift"),
  );
  await insertDriftFinding(
    pool,
    "default",
    finding(hiddenId, [stored.get("secretPush")!.id], "hidden drift"),
  );
  const visible = findingEventData(visibleId, "visible drift");
  await put("driftOpened", { ...driftFindingOpened(visible), occurredAt: at(41) });
  await put("driftResolved", { ...driftFindingResolved(visible), occurredAt: at(42) });
  await put("hiddenDrift", {
    ...driftFindingOpened(findingEventData(hiddenId, "hidden drift")),
    occurredAt: at(43),
  });

  const gap = {
    gapId: "gap-1",
    connectionId: C1,
    source: "github",
    reason: "webhook_delivery_failed" as const,
    connectionName: "acme (GitHub App)",
  };
  await put("gapOpened", observationGapOpened({ ...gap, startedAt: at(44) }));
  await put("gapClosed", observationGapClosed({ ...gap, startedAt: at(44), endedAt: at(45) }));
  await put(
    "hiddenGap",
    observationGapOpened({ ...gap, gapId: "gap-2", connectionId: C2, startedAt: at(46) }),
  );

  await put(
    "otherTenant",
    gh("workflow_run.completed", { target: runTarget, occurredAt: at(50) }),
    "other",
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  sourceRules.clear();
});
afterAll(async () => {
  await afe.app.close();
  await pool.end();
});

describe("GET /api/activity (AFE-104)", () => {
  it("collapses an activity's transitions and lists what a deployment carried", async () => {
    const deploys = await items("/api/activity?kind=deployments");
    const d = deploys.find((i) => i.id === stored.get("deployDone")!.id)!;
    expect(d).toMatchObject({
      kind: "deployments",
      tool: "github_actions",
      outcome: "succeeded",
      transitions: 3,
      earlierUpdates: 0,
      firstAt: stored.get("deployCreated")!.occurredAt,
      title: "Payments deployed to prod-us",
      placement: { service: "Payments", environment: "prod-us", productionLike: true },
      changes: [{ repository: "acme/payments", sha: SHA_A, number: 4211, title: null }],
      drift: null,
      gap: null,
    });
    expect(d.activityId).toMatch(/^act_/);
    // Exactly the fields the web client reads (apps/web/src/api/m3.ts ActivityItem).
    expect(Object.keys(d).sort()).toEqual(
      [
        "id",
        "activityId",
        "kind",
        "tool",
        "action",
        "title",
        "outcome",
        "occurredAt",
        "firstAt",
        "transitions",
        "earlierUpdates",
        "actor",
        "placement",
        "changes",
        "drift",
        "gap",
        "url",
      ].sort(),
    );
    expect(typeof (await get("/api/activity?limit=1")).json().snapshotSeq).toBe("number");
    // A GitHub deployment created by Vercel's app is shown as Vercel.
    const v = deploys.find((i) => i.id === stored.get("vercelDeploy")!.id)!;
    expect(v).toMatchObject({
      tool: "vercel",
      transitions: 1,
      changes: [{ sha: SHA_B, number: null }],
    });
    expect(deploys.map((i) => i.kind)).toEqual(["deployments", "deployments"]);

    const runs = await items("/api/activity?kind=runs");
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      tool: "github_actions",
      transitions: 2,
      title: "ci · acme/payments",
      url: runTarget.url,
      actor: { id: "101", name: "alice-gh", kind: "user" },
    });
  });

  it("rolls up across a page boundary without repeating an activity", async () => {
    const first = await get("/api/activity?kind=deployments&limit=2");
    const page1 = first.json();
    expect(page1.items).toHaveLength(1);
    expect(page1.items[0]).toMatchObject({
      id: stored.get("deployDone")!.id,
      transitions: 2,
      earlierUpdates: 1,
      firstAt: stored.get("deployCreated")!.occurredAt,
    });
    expect(page1.nextCursor).toBeTruthy();
    const page2 = (
      await get(`/api/activity?kind=deployments&limit=2&cursor=${page1.nextCursor}`)
    ).json();
    // deployCreated belongs to the activity already shown; only the Vercel deployment is new.
    expect(page2.items.map((i: ActivityItem) => i.id)).toEqual([stored.get("vercelDeploy")!.id]);
    expect(page2.snapshotSeq).toBe(page1.snapshotSeq);
    // A cursor only continues its own query.
    expect(
      (await get(`/api/activity?kind=runs&limit=2&cursor=${page1.nextCursor}`)).statusCode,
    ).toBe(400);
  });

  it("shows drift and gaps inline", async () => {
    const all = await items("/api/activity?kind=drift&kind=gaps");
    const drift = all.find((i) => i.kind === "drift" && i.title === "visible drift")!;
    expect(drift).toMatchObject({
      tool: "afe",
      transitions: 2,
      action: "drift.finding.resolved",
      drift: { severity: "bad", summary: "visible drift" },
      url: `/drift/${findingIds.visible}`,
      placement: { service: "Payments", environment: "prod-us", productionLike: true },
      gap: null,
    });
    const gap = all.find((i) => i.kind === "gaps" && i.transitions === 2)!;
    expect(gap.gap).toEqual({
      connection: C1,
      connectionName: "acme (GitHub App)",
      since: at(44).toISOString(),
      until: at(45).toISOString(),
    });
    expect(gap.title).toBe("github not fully observed: acme (GitHub App)");
    // Every kind together is the whole feed.
    const everything = await items("/api/activity?limit=500");
    expect(new Set(everything.map((i) => i.kind))).toEqual(
      // `actions`: the mapping changes this test made (config.mapping.changed).
      new Set(["deployments", "runs", "changes", "drift", "gaps", "actions"]),
    );
  });

  it("filters by tool, environment, outcome and actor", async () => {
    const vercel = await items("/api/activity?tool=vercel");
    expect(vercel.map((i) => i.id)).toEqual([stored.get("vercelDeploy")!.id]);
    const actions = await items("/api/activity?tool=github_actions&outcome=succeeded");
    expect(actions.map((i) => i.tool)).toEqual(["github_actions", "github_actions"]);
    expect(await items("/api/activity?environment=nowhere")).toEqual([]);
    const byActor = await items("/api/activity?actor=alice-gh&kind=changes");
    expect(byActor.map((i) => i.id)).toEqual([stored.get("secretPush")!.id]);
  });

  it("rejects unknown kinds, oldest-first order and bad me values", async () => {
    for (const q of ["kind=bogus", "order=asc", "me=yes", "nonsense=1", "limit=0"])
      expect((await get(`/api/activity?${q}`)).statusCode, q).toBe(400);
  });

  it("never shows another tenant's items", async () => {
    const all = await items("/api/activity?limit=500");
    expect(all.some((i) => i.id === stored.get("otherTenant")!.id)).toBe(false);
    expect(all.length).toBeGreaterThan(0);
  });

  it("applies the person's access: other repositories, their drift and gaps stay hidden", async () => {
    await grant(["repository:acme/payments"]);
    const all = await items("/api/activity?limit=500", alice.token);
    const ids = new Set(all.map((i) => i.id));
    expect(ids.has(stored.get("secretPush")!.id)).toBe(false);
    expect(ids.has(stored.get("deployDone")!.id)).toBe(true);
    expect(all.find((i) => i.kind === "drift")?.title).toBe("visible drift");
    expect(all.some((i) => i.title === "hidden drift")).toBe(false);
    expect(all.filter((i) => i.kind === "gaps").map((i) => i.gap?.connection)).toEqual([C1]);
    // Hidden events are not counted in rollups either.
    expect(JSON.stringify(all)).not.toContain("acme/secret");

    // No access at all: nothing, including drift and gaps.
    sourceRules.set(alice.user.id, []);
    expect(await items("/api/activity", alice.token)).toEqual([]);
  });

  it("me=true matches the person's numeric GitHub id, within their access", async () => {
    await grant(["repository:acme/payments"]);
    // Not linked yet: nothing is "mine".
    expect(await items("/api/activity?me=true", alice.token)).toEqual([]);
    await pool.query(
      `INSERT INTO user_external_identities (tenant_id, user_id, provider, subject, login)
       VALUES ('default', $1, 'github', '101', 'alice-gh')`,
      [alice.user.id],
    );
    const mine = await items("/api/activity?me=true", alice.token);
    // The run she started and the PR she authored (merged by someone else);
    // her push to acme/secret is outside her access.
    expect(mine.map((i) => i.id).sort()).toEqual(
      [stored.get("runCompleted")!.id, stored.get("pr")!.id].sort(),
    );
    // The admin principal has no GitHub identity of its own here.
    expect(await items("/api/activity?me=true")).toEqual([]);
  });
});

describe("display tool on existing endpoints (AFE-105)", () => {
  it("adds tool to events, event detail and deployments, and filters by it", async () => {
    const events = (await get("/api/events?limit=500")).json().items as {
      event: { id: string };
      tool: string;
    }[];
    const toolOf = (name: string) => events.find((i) => i.event.id === stored.get(name)!.id)?.tool;
    expect(toolOf("runCompleted")).toBe("github_actions");
    expect(toolOf("pr")).toBe("github");
    expect(toolOf("vercelDeploy")).toBe("vercel");
    expect(toolOf("driftOpened")).toBe("afe");
    const detail = (await get(`/api/events/${stored.get("deployDone")!.id}`)).json();
    expect(detail.tool).toBe("github_actions");
    const filtered = (await get("/api/events?tool=github_actions&limit=500")).json().items as {
      tool: string;
    }[];
    expect(filtered.length).toBe(5);
    expect(filtered.every((i) => i.tool === "github_actions")).toBe(true);
    const deployments = (await get("/api/deployments")).json().items as {
      eventId: string;
      tool: string;
    }[];
    expect(deployments.find((d) => d.eventId === stored.get("vercelDeploy")!.id)?.tool).toBe(
      "vercel",
    );
    expect(deployments.find((d) => d.eventId === stored.get("deployDone")!.id)?.tool).toBe(
      "github_actions",
    );
  });

  it("adds tool to journey steps", async () => {
    const res = await get(`/api/journeys?repository=acme/payments&commit=${SHA_A}`);
    expect(res.statusCode, res.body).toBe(200);
    const steps = res.json().journey.steps as { event: { id: string; tool: string } }[];
    const toolOf = (name: string) =>
      steps.find((s) => s.event.id === stored.get(name)!.id)?.event.tool;
    expect(toolOf("runCompleted")).toBe("github_actions");
    expect(toolOf("deployDone")).toBe("github_actions");
    expect(toolOf("pr")).toBe("github");
  });
});
