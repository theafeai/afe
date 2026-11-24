/**
 * AFE-103 (My changes) and AFE-99 (containment for managed users).
 *
 * Four organisations' processes on one tenant (automatic deploys,
 * approval-gated production, batches, fan-out), a hidden repository, a
 * second tenant and containment through the user's own GitHub token.
 * GitHub is a local fake (`fetch` stub); no real API is called.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import type { CanonicalEventInputLike, EventAccessRule } from "@afe/core";
import { EnvKeyProvider } from "@afe/core/security";
import {
  createLocalUser,
  ensureGitHubAdminIdentity,
  ingestEvent,
  listEventsByIds,
  storeCredential,
} from "@afe/db";
import { createTestPool, seedLegacyToolPolicy } from "@afe/db/testing";
import * as toolAccess from "../src/auth/tool-accounts.ts";
import { buildAfe, loadConfig, type AfeApp } from "../src/index.ts";
import { createMappingModule } from "../src/mapping/index.ts";
import { createCorrelationModule } from "../src/correlation/index.ts";
import { createContainmentModule } from "../src/containment/index.ts";
import { createMeModule } from "../src/me/index.ts";
import { eventsApiModule } from "../src/api/events.ts";
import { activityApiModule } from "../src/api/activity.ts";

const ADMIN = "m".repeat(40);
const ME = "501";
const OTHER = "900";
const keys = new EnvKeyProvider({ keys: { k1: randomBytes(32) } });
const USER_TOKEN = "ghu_AFE99_USER_TOKEN_FAKE";

const sha = (c: string) => c.repeat(40);
const D = sha("5"),
  R = sha("6");
const H1 = sha("a"),
  M1 = sha("b"),
  C2 = sha("c"),
  X = sha("d"),
  Y = sha("e"),
  F = sha("f"),
  K = sha("1"),
  L = sha("2"),
  S = sha("3"),
  API = sha("4");

let n = 0;
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const me = { type: "user" as const, id: ME, login: "sam" };
const other = { type: "user" as const, id: OTHER, login: "lee" };

function base(minutesAgo: number) {
  n++;
  return {
    source: "github",
    sourceEventId: `afe103:${n}`,
    occurredAt: at(minutesAgo),
    observedAt: at(minutesAgo),
    observation: { method: "webhook" as const },
  };
}

function pr(o: {
  repo?: string;
  number: number;
  action: "pull_request.opened" | "pull_request.merged" | "pull_request.closed";
  head: string;
  merge?: string;
  title: string;
  minutesAgo: number;
  actor?: typeof me;
  draft?: boolean;
}): CanonicalEventInputLike {
  const repo = o.repo ?? "acme/web";
  return {
    ...base(o.minutesAgo),
    action: o.action,
    actor: o.actor ?? me,
    target: {
      type: "other",
      id: `${repo}#${o.number}`,
      name: `${repo}#${o.number}`,
      url: `https://github.com/${repo}/pull/${o.number}`,
      repository: repo,
      ref: "refs/heads/main",
    },
    trigger: { type: "pull_request" },
    outcome: "none",
    correlation: {
      commitShas: o.merge ? [o.merge, o.head] : [o.head],
      repositories: [`github.com/${repo}`],
      pullRequests: [`github.com/${repo}#${o.number}`],
    },
    data: {
      number: o.number,
      headSha: o.head,
      merged: o.action === "pull_request.merged",
      mergeCommitSha: o.merge ?? null,
      draft: o.draft ?? false,
      author: me,
      title: o.title,
    },
  };
}

function push(o: {
  repo?: string;
  shas: string[];
  minutesAgo: number;
  actor?: typeof me;
  subject?: string;
}): CanonicalEventInputLike {
  const repo = o.repo ?? "acme/web";
  return {
    ...base(o.minutesAgo),
    action: "ref.pushed",
    actor: o.actor ?? me,
    target: {
      type: "ref",
      id: `${repo}:refs/heads/main`,
      name: "main",
      repository: repo,
      ref: "refs/heads/main",
    },
    trigger: { type: "push" },
    outcome: "none",
    correlation: {
      commitShas: o.shas,
      refs: ["refs/heads/main"],
      repositories: [`github.com/${repo}`],
    },
    data: { headCommit: o.shas[0]!, subject: o.subject ?? null },
  };
}

function run(o: {
  repo?: string;
  commit: string;
  minutesAgo: number;
  actor?: typeof me;
  outcome?: "succeeded" | "failed";
  runId: number;
}): CanonicalEventInputLike {
  const repo = o.repo ?? "acme/web";
  return {
    ...base(o.minutesAgo),
    action: "workflow_run.completed",
    actor: o.actor ?? me,
    target: {
      type: "workflow_run",
      id: `${repo}/actions/runs/${o.runId}`,
      name: "CI",
      repository: repo,
      ref: "main",
    },
    trigger: { type: "push" },
    outcome: o.outcome ?? "succeeded",
    correlation: {
      commitShas: [o.commit],
      repositories: [`github.com/${repo}`],
      runIds: [`github:${o.runId}`],
    },
    data: { run: { id: o.runId }, conclusion: o.outcome === "failed" ? "failure" : "success" },
  };
}

function deploy(o: {
  repo?: string;
  commit: string;
  env: string;
  minutesAgo: number;
  actor?: typeof me;
}): CanonicalEventInputLike {
  const repo = o.repo ?? "acme/web";
  return {
    ...base(o.minutesAgo),
    action: "deployment.status_updated",
    actor: o.actor ?? other,
    target: {
      type: "environment",
      id: `${repo}:${o.env}`,
      environment: o.env,
      repository: repo,
    },
    trigger: { type: "push" },
    outcome: "succeeded",
    correlation: {
      commitShas: [o.commit],
      repositories: [`github.com/${repo}`],
      environments: [o.env],
      deploymentIds: [`github:${n}`],
    },
  };
}

function reviewRequested(o: {
  commit: string;
  env: string;
  runId: number;
  minutesAgo: number;
  reviewer: string;
}): CanonicalEventInputLike {
  return {
    ...base(o.minutesAgo),
    action: "deployment.review_requested",
    actor: me,
    target: {
      type: "workflow_run",
      id: `acme/web/actions/runs/${o.runId}`,
      repository: "acme/web",
      environment: o.env,
    },
    trigger: { type: "manual" },
    outcome: "none",
    correlation: {
      commitShas: [o.commit],
      repositories: ["github.com/acme/web"],
      runIds: [`github:${o.runId}`],
      environments: [o.env],
    },
    data: {
      run: { id: o.runId },
      environments: [o.env],
      reviewers: [{ type: "User", login: o.reviewer }],
    },
  };
}

let pool: pg.Pool;
let afe: AfeApp;
let alice: Awaited<ReturnType<typeof createLocalUser>>;
const rules = new Map<string, EventAccessRule[]>();
let fetchCalls: { url: string; auth: string | null }[];
/** Compare answers by "base...head"; everything else is diverged. */
let compareAnswers: Record<string, string>;

const headers = (token: string) => ({ authorization: `Bearer ${token}` });
const get = (url: string, token: string) => afe.app.inject({ url, headers: headers(token) });
const post = (url: string, payload: unknown) =>
  afe.app.inject({
    method: "POST",
    url,
    headers: { ...headers(ADMIN), "content-type": "application/json" },
    payload: JSON.stringify(payload),
  });

/** Links a GitHub account (fake token) and identity to an Afe user, in Source mode. */
async function link(tenantId: string, userId: string, subject: string, login: string) {
  await seedLegacyToolPolicy(pool, tenantId, userId, "github", { mode: "source", custom: [] });
  const cred = await storeCredential(pool, keys, tenantId, {
    kind: "user_github_token",
    secret: USER_TOKEN,
  });
  await pool.query(
    `INSERT INTO user_tool_accounts (tenant_id,user_id,tool,account_name,credential_id,context)
     VALUES ($1,$2,'github',$3,$4,'{}')`,
    [tenantId, userId, login, cred.id],
  );
  await pool.query(
    `INSERT INTO user_external_identities (tenant_id,user_id,provider,subject,login)
     VALUES ($1,$2,'github',$3,$4)`,
    [tenantId, userId, subject, login],
  );
}

function grant(userId: string, repos: string[]) {
  rules.set(
    userId,
    repos.map((r) => ({ source: "github", resource: `repository:${r}` })),
  );
}

type Item = {
  change: {
    kind: string;
    state: string | null;
    repository: string;
    number: number | null;
    sha: string;
    title: string | null;
  };
  reach: {
    latest: { state: string; environment?: string; on?: { kind: string; name: string } };
    checks: { state: string };
    environments: {
      id: string;
      name: string;
      state: string;
      current: boolean;
      productionLike: boolean;
    }[];
  };
  actions: { id: string; allowed: boolean; reason?: string; target: Record<string, unknown> }[];
};
const bySha = (items: Item[], s: string) => items.find((i) => i.change.sha === s);
const envState = (item: Item | undefined, id: string) =>
  item?.reach.environments.find((e) => e.id === id)?.state;

beforeEach(async () => {
  rules.clear();
  fetchCalls = [];
  compareAnswers = { [`${K}...${L}`]: "ahead" };
  pool = await createTestPool();
  vi.spyOn(toolAccess, "sourceAccess").mockImplementation(async (_ctx, _tid, account) => {
    const r = await pool.query<{ user_id: string }>(
      "SELECT user_id FROM user_tool_accounts WHERE credential_id=$1",
      [account.credential_id],
    );
    return rules.get(r.rows[0]!.user_id) ?? [];
  });
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get("authorization");
    fetchCalls.push({ url, auth });
    const pair = /\/compare\/([0-9a-f]+\.\.\.[0-9a-f]+)/.exec(url)?.[1];
    if (pair)
      return new Response(
        JSON.stringify({
          status: compareAnswers[pair] ?? "diverged",
          ahead_by: 1,
          behind_by: 0,
          total_commits: 1,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
  });
  afe = await buildAfe({
    pool,
    logLevel: "silent",
    config: loadConfig({ DATABASE_URL: "unused", AFE_ADMIN_TOKEN: ADMIN }),
    keys,
    connectors: [
      createMappingModule(),
      createContainmentModule({ persistCache: false }),
      createCorrelationModule({ minRecomputeMs: 0 }),
      createMeModule(),
      eventsApiModule,
      activityApiModule,
    ],
  });
  // The organisation's own environments, in its own order (none called dev/staging/prod).
  for (const [id, name, kind, order] of [
    ["qa", "QA", "other", 10],
    ["live", "Live", "production", 20],
    ["eu-live", "EU live", "production", 30],
    ["sandbox", "Sandbox", "other", 40],
    ["vault", "Vault", "other", 50],
  ] as const) {
    expect((await post("/api/mapping/environments", { id, name, kind, order })).statusCode).toBe(
      201,
    );
    expect(
      (
        await post("/api/mapping/rules", {
          kind: "environment",
          field: "github.environment",
          match: "exact",
          pattern: id,
          targetId: id,
        })
      ).statusCode,
    ).toBe(201);
  }

  const events: CanonicalEventInputLike[] = [
    // Automatic deploys: my PR, merged by someone else, deployed to QA then Live.
    pr({
      number: 1,
      action: "pull_request.opened",
      head: H1,
      title: "Retry card authorisation",
      minutesAgo: 300,
    }),
    pr({
      number: 1,
      action: "pull_request.merged",
      head: H1,
      merge: M1,
      title: "Retry card authorisation",
      minutesAgo: 280,
      actor: other,
    }),
    run({ commit: M1, minutesAgo: 275, actor: other, runId: 11 }),
    deploy({ commit: M1, env: "qa", minutesAgo: 270 }),
    deploy({ commit: M1, env: "live", minutesAgo: 265 }),
    // Approval-gated: my push, built, on QA, waiting for a reviewer before Live.
    push({ shas: [C2], minutesAgo: 200, subject: "Add CSV export" }),
    run({ commit: C2, minutesAgo: 195, runId: 22 }),
    deploy({ commit: C2, env: "qa", minutesAgo: 190 }),
    reviewRequested({
      commit: C2,
      env: "live",
      runId: 22,
      minutesAgo: 189,
      reviewer: "release-lead",
    }),
    // Batch: my commit X ran CI, then shipped inside someone else's push headed by Y.
    run({ commit: X, minutesAgo: 150, runId: 33 }),
    push({ shas: [Y, X], minutesAgo: 140, actor: other }),
    deploy({ commit: Y, env: "qa", minutesAgo: 135 }),
    // Fan-out: one run of my commit F deployed to three environments.
    run({ commit: F, minutesAgo: 120, runId: 44 }),
    deploy({ commit: F, env: "qa", minutesAgo: 115 }),
    deploy({ commit: F, env: "live", minutesAgo: 114 }),
    deploy({ commit: F, env: "eu-live", minutesAgo: 113 }),
    // Another repository deploys to Sandbox (acme/web never does).
    run({ repo: "acme/api", commit: API, minutesAgo: 110, runId: 55, actor: other }),
    deploy({ repo: "acme/api", commit: API, env: "sandbox", minutesAgo: 105 }),
    // Containment: my commit K on QA; later someone else's L went live, no link between them.
    run({ commit: K, minutesAgo: 100, runId: 66, outcome: "failed" }),
    deploy({ commit: K, env: "qa", minutesAgo: 95 }),
    push({ shas: [L], minutesAgo: 90, actor: other }),
    deploy({ commit: L, env: "live", minutesAgo: 85 }),
    // A draft PR of mine, and someone else's commit whose deployment I only approved.
    pr({
      number: 2,
      action: "pull_request.opened",
      head: D,
      title: "Draft idea",
      minutesAgo: 70,
      draft: true,
    }),
    push({ shas: [R], minutesAgo: 65, actor: other }),
    {
      ...base(60),
      action: "deployment.review_approved",
      actor: me,
      target: {
        type: "workflow_run",
        id: "acme/web/actions/runs/77",
        repository: "acme/web",
        environment: "live",
      },
      trigger: { type: "manual" },
      outcome: "none",
      correlation: {
        commitShas: [R],
        repositories: ["github.com/acme/web"],
        runIds: ["github:77"],
        environments: ["live"],
      },
      data: { run: { id: 77 }, environments: ["live"], state: "approved" },
    },
    // A repository alice cannot read.
    pr({
      repo: "acme/secret",
      number: 9,
      action: "pull_request.opened",
      head: S,
      title: "Secret project",
      minutesAgo: 80,
    }),
    deploy({ repo: "acme/secret", commit: S, env: "vault", minutesAgo: 75 }),
  ];
  for (const e of events) {
    const r = await ingestEvent(pool, "default", e);
    expect(r.event, JSON.stringify(e.correlation)).toBeTruthy();
  }
  alice = await createLocalUser(pool, "default", "alice");
  await link("default", alice.user.id, ME, "sam");
  grant(alice.user.id, ["acme/web", "acme/api"]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await afe.app.close();
  await pool.end();
});

describe("GET /api/me/changes", () => {
  it("reduces each organisation process to a reach summary in the organisation's order", async () => {
    const res = await get("/api/me/changes?state=all", alice.token);
    expect(res.statusCode, res.body).toBe(200);
    const items = res.json().items as Item[];

    // Environment list: the org's own, in its order; not ones only hidden repos use.
    const pr1 = bySha(items, M1)!;
    expect(pr1.reach.environments.map((e) => e.id)).toEqual(["qa", "live", "eu-live", "sandbox"]);
    expect(pr1.change).toMatchObject({
      kind: "pr",
      state: "merged",
      number: 1,
      repository: "acme/web",
      title: "Retry card authorisation",
    });
    // Automatic deploys.
    expect(envState(pr1, "qa")).toBe("reached");
    expect(envState(pr1, "live")).toBe("reached");
    expect(envState(pr1, "sandbox")).toBe("not_deployed_here");
    expect(pr1.reach.checks.state).toBe("passed");
    expect(pr1.reach.latest).toMatchObject({ state: "deployed", environment: "Live" });
    expect(pr1.reach.environments.find((e) => e.id === "live")!.productionLike).toBe(true);
    // The head commit H1 is folded into the PR, not listed on its own.
    expect(
      items.filter((i) => i.change.repository === "acme/web" && i.change.number === 1),
    ).toHaveLength(1);

    // Approval-gated production.
    const c2 = bySha(items, C2)!;
    expect(c2.change).toMatchObject({ kind: "commit", state: null, title: "Add CSV export" });
    expect(bySha(items, D)!.change).toMatchObject({ kind: "pr", state: "draft", number: 2 });
    expect(envState(c2, "qa")).toBe("reached");
    expect(envState(c2, "live")).toBe("waiting");
    expect(envState(c2, "eu-live")).toBe("not_yet");
    expect(c2.reach.latest).toMatchObject({
      state: "waiting",
      environment: "Live",
      on: { kind: "person", name: "release-lead" },
    });
    expect(c2.actions).toContainEqual(
      expect.objectContaining({
        id: "github.review_deployment",
        allowed: false,
        reason: "GitHub doesn't list you as a reviewer for Live.",
      }),
    );

    // Batch: X reached QA inside Y's push.
    const x = bySha(items, X)!;
    expect(envState(x, "qa")).toBe("reached");

    // Fan-out.
    const f = bySha(items, F)!;
    expect(["qa", "live", "eu-live"].map((id) => envState(f, id))).toEqual([
      "reached",
      "reached",
      "reached",
    ]);

    // Failed checks offer the catalog's re-run.
    const k = bySha(items, K)!;
    expect(k.reach.checks.state).toBe("failed");
    expect(k.actions).toContainEqual(
      expect.objectContaining({
        id: "github.rerun_failed",
        allowed: true,
        target: expect.objectContaining({ kind: "run", eventId: expect.any(String) }),
      }),
    );
    expect(Object.keys(k.actions[0]!.target).sort()).toEqual(["connectionId", "eventId", "kind"]);
    // Exactly the fields the web client reads (apps/web/src/api/m3.ts ChangeRef).
    expect(Object.keys(pr1.change).sort()).toEqual(
      [
        "kind",
        "state",
        "repository",
        "number",
        "sha",
        "title",
        "author",
        "openedAt",
        "mergedAt",
        "url",
      ].sort(),
    );
    expect(typeof res.json().snapshotSeq).toBe("number");

    // Only reviewed: left out unless reviewed=true (the rule itself matches it, as in Activity).
    expect(bySha(items, R)).toBeUndefined();
    const reviewed = (await get("/api/me/changes?state=all&reviewed=true", alice.token)).json()
      .items as Item[];
    expect(bySha(reviewed, R)).toBeTruthy();
  });

  it("state=open leaves out changes that reached everywhere their repository deploys", async () => {
    const all = (await get("/api/me/changes?state=all", alice.token)).json().items as Item[];
    const open = (await get("/api/me/changes", alice.token)).json().items as Item[];
    expect(bySha(all, F)).toBeTruthy();
    expect(bySha(open, F)).toBeUndefined();
    expect(bySha(open, C2)).toBeTruthy();
  });

  it("a user who cannot read a repository never sees its changes, titles or environments", async () => {
    const res = await get("/api/me/changes?state=all", alice.token);
    expect(res.body).not.toContain("Secret project");
    expect(res.body).not.toContain("acme/secret");
    expect(res.body).not.toContain("vault");
    expect(res.body).not.toContain("Vault");
    // Asking for it directly returns nothing either.
    const direct = await get("/api/me/changes?state=all&repository=acme/secret", alice.token);
    expect(direct.json().items).toEqual([]);
    // No access at all: nothing.
    grant(alice.user.id, []);
    await afe.context.access?.invalidate(pool, "default", alice.user.id);
    const none = await get("/api/me/changes?state=all", alice.token);
    expect(none.json().items).toEqual([]);
    expect(none.body).not.toContain("Retry card");
  });

  it("an administrator with a linked GitHub account sees every repository", async () => {
    const session = await get("/api/session", ADMIN);
    const uid = await ensureGitHubAdminIdentity(pool, "default", session.json().principal.id);
    // One GitHub account links to one Afe user per tenant: move it to the administrator.
    await pool.query("DELETE FROM user_external_identities WHERE user_id=$1", [alice.user.id]);
    await link("default", uid, ME, "sam");
    const res = await get("/api/me/changes?state=all", ADMIN);
    expect(res.statusCode, res.body).toBe(200);
    const items = res.json().items as Item[];
    const secret = bySha(items, S)!;
    expect(secret.change.title).toBe("Secret project");
    expect(envState(secret, "vault")).toBe("reached");
  });

  it("is tenant-scoped: the same GitHub id in another tenant sees nothing of this one", async () => {
    await pool.query(
      "INSERT INTO tenants (id, name) VALUES ('other', 'Other') ON CONFLICT DO NOTHING",
    );
    const bob = await createLocalUser(pool, "other", "bob");
    await link("other", bob.user.id, ME, "sam");
    grant(bob.user.id, ["acme/web", "acme/api", "acme/secret"]);
    const res = await get("/api/me/changes?state=all", bob.token);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().items).toEqual([]);
    expect(res.body).not.toContain("Retry card");
  });

  it("matches by numeric id, not login, and pages with a stable cursor", async () => {
    const first = await get("/api/me/changes?state=all&limit=2", alice.token);
    const page1 = first.json();
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();
    const second = await get(
      `/api/me/changes?state=all&limit=2&cursor=${page1.nextCursor}`,
      alice.token,
    );
    expect(second.statusCode, second.body).toBe(200);
    const shas = [...page1.items, ...second.json().items].map((i: Item) => i.change.sha);
    expect(new Set(shas).size).toBe(shas.length);
    // A cursor from another query is rejected.
    expect(
      (await get(`/api/me/changes?state=open&limit=2&cursor=${page1.nextCursor}`, alice.token))
        .statusCode,
    ).toBe(400);
    expect((await get("/api/me/changes?bogus=1", alice.token)).statusCode).toBe(400);
  });
});

describe("one rule for My changes and Activity's only mine", () => {
  /** Every item of `/api/activity?me=true`, all pages, as the stored events. */
  async function feedEvents(token: string) {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await get(
        `/api/activity?me=true&limit=200${cursor ? `&cursor=${cursor}` : ""}`,
        token,
      );
      expect(res.statusCode, res.body).toBe(200);
      ids.push(...(res.json().items as { id: string }[]).map((i) => i.id));
      cursor = res.json().nextCursor;
    } while (cursor);
    return listEventsByIds(pool, "default", ids);
  }

  it("every change on My changes has its events in Only mine, and only mine are there", async () => {
    const changes = (
      await get("/api/me/changes?state=all&reviewed=true&limit=100", alice.token)
    ).json().items as Item[];
    expect(changes.length).toBeGreaterThan(3);
    const events = await feedEvents(alice.token);
    // Only mine: actor, triggering user or PR author is the linked numeric id.
    for (const e of events) {
      const author = (e.data.author as { id?: string } | undefined)?.id;
      expect(
        e.source === "github" &&
          (e.actor.id === ME ||
            e.actor.triggeredBy?.id === ME ||
            (e.action.startsWith("pull_request.") && author === ME)),
        e.action,
      ).toBe(true);
    }
    // And each change of mine is backed by at least one of those events.
    for (const c of changes) {
      const key = `github.com/${c.change.repository}#${c.change.number}`;
      const backed = events.some(
        (e) =>
          (c.change.kind === "pr" && e.correlation.pullRequests?.includes(key)) ||
          e.correlation.commitShas?.includes(c.change.sha),
      );
      expect(backed, `${c.change.kind} ${c.change.number ?? c.change.sha}`).toBe(true);
    }
  });

  it("an unlinked GitHub account is nobody's on both: an identity alone is not enough", async () => {
    await pool.query("DELETE FROM user_tool_accounts WHERE user_id=$1", [alice.user.id]);
    expect((await get("/api/me/changes?state=all", alice.token)).json().items).toEqual([]);
    expect((await get("/api/activity?me=true", alice.token)).json().items).toEqual([]);
    expect((await get("/api/me", alice.token)).json().github.linked).toBe(false);
  });
});

describe("containment for managed users (AFE-99)", () => {
  it("checks with the user's own GitHub token and marks the change live", async () => {
    const res = await get("/api/me/changes?state=all", alice.token);
    const k = bySha(res.json().items as Item[], K)!;
    const live = k.reach.environments.find((e) => e.id === "live")!;
    expect(live).toMatchObject({ state: "reached", current: true });
    const compares = fetchCalls.filter((c) => c.url.includes("/compare/"));
    expect(compares.length).toBeGreaterThan(0);
    expect(compares.every((c) => c.auth?.includes(USER_TOKEN))).toBe(true);
    expect(compares.some((c) => c.url.includes(`/repos/acme/web/compare/${K}...${L}`))).toBe(true);
  });

  it("journeys run containment for managed users through their own account", async () => {
    const res = await get(
      `/api/journeys?repository=acme/web&commit=${K}&include=containment`,
      alice.token,
    );
    expect(res.statusCode, res.body).toBe(200);
    const containment = res.json().journey.containment as { contained: unknown }[];
    expect(containment.length).toBeGreaterThan(0);
    expect(containment.every((c) => c.contained === true)).toBe(true);
    expect(
      fetchCalls.every((c) => !c.url.includes("/compare/") || c.auth?.includes(USER_TOKEN)),
    ).toBe(true);
  });

  it("never compares a repository the user's access does not list, nor without a linked account", async () => {
    // Access lists only acme/api: the acme/web journey is not visible at all.
    grant(alice.user.id, ["acme/api"]);
    await afe.context.access?.invalidate(pool, "default", alice.user.id);
    await get("/api/me/changes?state=all", alice.token);
    expect(fetchCalls.filter((c) => c.url.includes("/compare/"))).toEqual([]);
    // Unlinked: no check runs.
    grant(alice.user.id, ["acme/web"]);
    await pool.query("DELETE FROM user_tool_accounts WHERE user_id=$1", [alice.user.id]);
    await afe.context.access?.invalidate(pool, "default", alice.user.id);
    const j = await get(
      `/api/journeys?repository=acme/web&commit=${K}&include=containment`,
      alice.token,
    );
    expect(fetchCalls.filter((c) => c.url.includes("/compare/"))).toEqual([]);
    expect([404, 200]).toContain(j.statusCode);
  });

  it("a not-contained answer leaves the environment not reached", async () => {
    compareAnswers = {};
    const res = await get("/api/me/changes?state=all", alice.token);
    const k = bySha(res.json().items as Item[], K)!;
    expect(envState(k, "live")).toBe("not_yet");
  });
});

describe("GET /api/me", () => {
  it("returns the identity, linked tools and hints", async () => {
    const res = await get("/api/me", alice.token);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      principal: { admin: false },
      github: { linked: true, login: "sam", id: 501 },
      tools: [{ tool: "github", linked: true }],
      hints: [],
    });
    const bob = await createLocalUser(pool, "default", "bob");
    const unlinked = (await get("/api/me", bob.token)).json();
    expect(unlinked.github).toEqual({ linked: false, login: null, id: null });
    expect(unlinked.hints.map((h: { code: string }) => h.code)).toEqual(["github_not_linked"]);
    expect((await get("/api/me/changes", bob.token)).json().items).toEqual([]);
  });
});
