/**
 * Realistic M3 fixtures (AFE-103, AFE-104), shaped exactly like the shared M3 API
 * contract. Used by the page tests and by a local mock server for viewing the
 * screens before the APIs land. One org, Acme, with its own environments in its own
 * order (dev, staging, prod-us, prod-eu; the two prod ones production-like) and four
 * tools. Times are relative to `now` so the screens read as live.
 */
import type { ConnectionWithHealth } from "../api/types.ts";
import type { ActivityItem, EnvironmentStop, Me, MyChange } from "../api/m3.ts";

const ENVS = [
  { id: "dev", name: "dev", productionLike: false },
  { id: "staging", name: "staging", productionLike: false },
  { id: "prod-us", name: "prod-us", productionLike: true },
  { id: "prod-eu", name: "prod-eu", productionLike: true },
] as const;

type StopPatch = Partial<Omit<EnvironmentStop, "id" | "name" | "productionLike">>;

function envs(...patches: StopPatch[]): EnvironmentStop[] {
  return ENVS.map((e, i) => ({
    ...e,
    state: "not_yet",
    at: null,
    tool: null,
    current: false,
    ...patches[i],
  }));
}

export function m3Me(patch: Partial<Me> = {}): Me {
  return {
    principal: { id: "u-maya", name: "Maya Kerr", admin: true },
    github: { linked: true, login: "maya-k", id: 5521 },
    tools: [
      { tool: "github", linked: true },
      { tool: "argocd", linked: true },
      { tool: "vercel", linked: false },
    ],
    hints: [],
    ...patch,
  };
}

export function m3Changes(now: Date = new Date()): MyChange[] {
  const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
  const maya = { login: "maya-k", id: 5521 };
  return [
    {
      change: {
        kind: "pr",
        repository: "acme/payments",
        number: 2298,
        sha: "e4b20c9a51f0d7c3b2a18e6f9d0c4b7a3e2f1d0c",
        title: "Idempotency key on refunds",
        author: maya,
        openedAt: ago(12),
        mergedAt: null,
        url: "https://github.com/acme/payments/pull/2298",
      },
      reach: {
        latest: { state: "failed", since: ago(9) },
        checks: { state: "failed", at: ago(9), tool: "github_actions" },
        environments: envs(),
      },
      actions: [{ id: "github.rerun_failed", label: "Re-run failed jobs", allowed: true }],
    },
    {
      change: {
        kind: "pr",
        repository: "acme/payments",
        number: 4211,
        sha: "7f3c9a1e0b6d4c2a9f8e7d6c5b4a3928170f6e5d",
        title: "Retry card authorisation once on 502",
        author: maya,
        openedAt: ago(300),
        mergedAt: ago(140),
        url: "https://github.com/acme/payments/pull/4211",
      },
      reach: {
        latest: {
          state: "waiting",
          environment: "prod-us",
          on: { kind: "team", name: "acme/release-managers" },
          since: ago(64),
        },
        checks: { state: "passed", at: ago(132), tool: "github_actions" },
        environments: envs(
          { state: "reached", at: ago(120), tool: "argocd" },
          { state: "reached", at: ago(66), tool: "argocd", current: true },
          { state: "waiting" },
          { state: "not_yet" },
        ),
      },
      actions: [
        {
          id: "github.review_deployment",
          label: "Approve",
          allowed: false,
          reason: "GitHub doesn't list you as a reviewer for prod-us",
        },
      ],
    },
    {
      change: {
        kind: "pr",
        repository: "acme/shop",
        number: 2291,
        sha: "a1f9c2e88d0b4c6a2e1f3d5b7c9a0e2f4d6b8a0c",
        title: "Checkout: retry card authorisation once on 502 from the gateway",
        author: maya,
        openedAt: ago(200),
        mergedAt: ago(46),
        url: "https://github.com/acme/shop/pull/2291",
      },
      reach: {
        latest: { state: "deploying", environment: "prod-eu", since: ago(1) },
        checks: { state: "passed", at: ago(40), tool: "github_actions" },
        environments: envs(
          { state: "reached", at: ago(36), tool: "argocd" },
          { state: "reached", at: ago(30), tool: "argocd" },
          { state: "reached", at: ago(16), tool: "argocd", current: true },
          { state: "deploying", tool: "argocd" },
        ),
      },
      actions: [{ id: "argocd.sync", label: "Sync again", allowed: true }],
    },
    {
      change: {
        kind: "pr",
        repository: "acme/search",
        number: 2300,
        sha: "77d1f0a4c3b2e1d0f9e8d7c6b5a4f3e2d1c0b9a8",
        title: "Search: tune bm25 field weights",
        author: maya,
        openedAt: ago(6),
        mergedAt: null,
        url: "https://github.com/acme/search/pull/2300",
      },
      reach: {
        latest: { state: "building", since: ago(4) },
        checks: { state: "running", at: ago(4), tool: "github_actions" },
        environments: envs(),
      },
      actions: [{ id: "github.cancel", label: "Cancel run", allowed: true }],
    },
    {
      change: {
        kind: "commit",
        repository: "acme/infra",
        number: null,
        sha: "c0ffee1234abcd5678ef90127a6b5c4d3e2f1a0b",
        title: "Raise the queue worker memory limit to 1 GiB",
        author: maya,
        openedAt: null,
        mergedAt: ago(190),
        url: "https://github.com/acme/infra/commit/c0ffee1234abcd5678ef90127a6b5c4d3e2f1a0b",
      },
      reach: {
        latest: { state: "deployed", environment: "prod-eu", since: ago(150) },
        checks: { state: "none" },
        environments: envs(
          { state: "not_deployed_here" },
          { state: "reached", at: ago(180), tool: "terraform", current: true },
          { state: "reached", at: ago(160), tool: "terraform", current: true },
          { state: "reached", at: ago(150), tool: "terraform", current: true },
        ),
      },
      actions: [],
    },
    {
      change: {
        kind: "pr",
        repository: "acme/web",
        number: 1877,
        sha: "9b8a7c6d5e4f30211a2b3c4d5e6f708192a3b4c5",
        title: "Pricing page: annual toggle remembers the last choice",
        author: maya,
        openedAt: ago(2900),
        mergedAt: ago(2600),
        url: "https://github.com/acme/web/pull/1877",
      },
      reach: {
        latest: { state: "deployed", environment: "prod-eu", since: ago(2500) },
        checks: { state: "passed", at: ago(2590), tool: "github_actions" },
        environments: envs(
          { state: "reached", at: ago(2585), tool: "vercel" },
          { state: "reached", at: ago(2560), tool: "vercel" },
          { state: "reached", at: ago(2520), tool: "vercel" },
          { state: "reached", at: ago(2500), tool: "vercel" },
        ),
      },
      actions: [],
    },
  ];
}

export function m3Activity(now: Date = new Date()): ActivityItem[] {
  const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
  const base = {
    transitions: 1,
    earlierUpdates: 0,
    changes: [],
    drift: null,
    gap: null,
    placement: null,
    actor: null,
    url: null,
  };
  const argo = { id: "a-argo", name: "argocd", kind: "tool" };
  const maya = { id: "u-maya", name: "maya-k", kind: "user" };
  const dan = { id: "u-dan", name: "dan-o", kind: "user" };
  return [
    {
      ...base,
      id: "evt_101",
      activityId: "act_dep_shop_eu",
      kind: "deployments",
      tool: "argocd",
      action: "argocd.sync.running",
      title: "shop syncing to prod-eu",
      outcome: "in_progress",
      occurredAt: ago(1),
      firstAt: ago(3),
      transitions: 3,
      actor: argo,
      placement: { service: "shop", environment: "prod-eu", productionLike: true },
      changes: [
        {
          repository: "acme/shop",
          sha: "a1f9c2e",
          number: 2291,
          title: "Checkout: retry card authorisation once on 502 from the gateway",
        },
        { repository: "acme/shop", sha: "5d4c3b2", number: 2288, title: "Basket badge spacing" },
      ],
    },
    {
      ...base,
      id: "evt_100",
      activityId: "act_run_payments_2298",
      kind: "runs",
      tool: "github_actions",
      action: "github.workflow_run.completed",
      title: "ci / integration failed on #2298",
      outcome: "failed",
      occurredAt: ago(9),
      firstAt: ago(12),
      transitions: 2,
      actor: maya,
      changes: [
        {
          repository: "acme/payments",
          sha: "e4b20c9",
          number: 2298,
          title: "Idempotency key on refunds",
        },
      ],
    },
    {
      ...base,
      id: "evt_099",
      activityId: "act_dep_shop_us",
      kind: "deployments",
      tool: "argocd",
      action: "argocd.sync.succeeded",
      title: "shop synced to prod-us",
      outcome: "succeeded",
      occurredAt: ago(16),
      firstAt: ago(20),
      transitions: 2,
      earlierUpdates: 1,
      actor: argo,
      placement: { service: "shop", environment: "prod-us", productionLike: true },
      changes: [
        {
          repository: "acme/shop",
          sha: "a1f9c2e",
          number: 2291,
          title: "Checkout: retry card authorisation once on 502 from the gateway",
        },
        { repository: "acme/shop", sha: "5d4c3b2", number: 2288, title: "Basket badge spacing" },
        { repository: "acme/shop", sha: "11aa22b", number: 2285, title: "Bump the payments SDK" },
      ],
    },
    {
      ...base,
      id: "evt_098",
      activityId: "act_drift_billing",
      kind: "drift",
      tool: "argocd",
      action: "drift.detected",
      title: "billing in prod-eu is out of sync with Git",
      outcome: "none",
      occurredAt: ago(28),
      firstAt: ago(28),
      placement: { service: "billing", environment: "prod-eu", productionLike: true },
      drift: {
        severity: "warn",
        summary: "2 resources differ from Git: Deployment billing-worker (replicas), ConfigMap",
      },
      url: "/drift/f-billing-1",
    },
    {
      ...base,
      id: "evt_097",
      activityId: "act_appr_payments",
      kind: "approvals",
      tool: "github_actions",
      action: "github.deployment_review.requested",
      title: "Approval requested to deploy payments to prod-us",
      outcome: "pending",
      occurredAt: ago(64),
      firstAt: ago(64),
      actor: maya,
      placement: { service: "payments", environment: "prod-us", productionLike: true },
      changes: [
        {
          repository: "acme/payments",
          sha: "7f3c9a1",
          number: 4211,
          title: "Retry card authorisation once on 502",
        },
      ],
    },
    {
      ...base,
      id: "evt_096",
      activityId: "act_gap_argo_eu",
      kind: "gaps",
      tool: "afe",
      action: "observation_gap.opened",
      title: "Afe can't observe Argo CD “argocd-eu.acme.dev”",
      outcome: "none",
      occurredAt: ago(83),
      firstAt: ago(83),
      gap: { connection: "argocd-eu.acme.dev", since: ago(83), until: null },
    },
    {
      ...base,
      id: "evt_095",
      activityId: "act_push_infra",
      kind: "changes",
      tool: "github",
      action: "github.push",
      title: "Pushed 1 commit to acme/infra main",
      outcome: "succeeded",
      occurredAt: ago(190),
      firstAt: ago(190),
      actor: maya,
      changes: [
        {
          repository: "acme/infra",
          sha: "c0ffee1",
          title: "Raise the queue worker memory limit to 1 GiB",
        },
      ],
    },
    {
      ...base,
      id: "evt_094",
      activityId: "act_tf_infra",
      kind: "deployments",
      tool: "terraform",
      action: "terraform.apply.failed",
      title: "infra apply to staging failed",
      outcome: "failed",
      occurredAt: ago(240),
      firstAt: ago(250),
      transitions: 2,
      actor: dan,
      placement: { service: "infra", environment: "staging", productionLike: false },
      changes: [
        { repository: "acme/infra", sha: "0badf00", title: "Move the cache to its own subnet" },
      ],
    },
    {
      ...base,
      id: "evt_093",
      activityId: "act_afe_rerun",
      kind: "actions",
      tool: "afe",
      action: "afe.operation.accepted",
      title: "Re-run failed jobs on acme/search #2296, run as dan-o",
      outcome: "succeeded",
      occurredAt: ago(300),
      firstAt: ago(300),
      actor: dan,
    },
    {
      ...base,
      id: "evt_092",
      activityId: "act_vercel_web",
      kind: "deployments",
      tool: "vercel",
      action: "vercel.deployment.ready",
      title: "web deployed to prod-eu",
      outcome: "succeeded",
      occurredAt: ago(1500),
      firstAt: ago(1504),
      transitions: 4,
      actor: dan,
      placement: { service: "web", environment: "prod-eu", productionLike: true },
      changes: [
        {
          repository: "acme/web",
          sha: "9b8a7c6",
          number: 1877,
          title: "Pricing page: annual toggle remembers the last choice",
        },
      ],
    },
  ];
}

/**
 * The server-side filters of `GET /api/activity` as the mock applies them: kind
 * (repeatable), tool (repeatable), me, environment, outcome and actor.
 */
export function filterActivity(
  items: ActivityItem[],
  params: URLSearchParams,
  me = "maya-k",
): ActivityItem[] {
  const kinds = params.getAll("kind");
  const tools = params.getAll("tool");
  const env = params.get("environment");
  const outcome = params.get("outcome");
  const actor = params.get("actor")?.toLowerCase();
  return items.filter(
    (i) =>
      (kinds.length === 0 || kinds.includes(i.kind)) &&
      (tools.length === 0 || tools.includes(i.tool)) &&
      (!env || i.placement?.environment === env) &&
      (!outcome || i.outcome === outcome) &&
      (!actor || (i.actor?.name.toLowerCase().includes(actor) ?? false)) &&
      (params.get("me") !== "true" || i.actor?.name === me),
  );
}

/** Connections for the legend: GitHub (which also shows GitHub Actions), Argo CD, Vercel, Terraform. */
export function m3Connections(now: Date = new Date()): ConnectionWithHealth[] {
  const conn = (id: string, source: string, name: string): ConnectionWithHealth => ({
    id,
    source,
    externalId: name,
    name,
    status: "active",
    statusReason: null,
    createdAt: new Date(now.getTime() - 30 * 86_400_000).toISOString(),
    health: {
      state: "healthy",
      lastSuccessAt: now.toISOString(),
      lastAttemptAt: now.toISOString(),
      lastFailureAt: null,
      lastErrorReason: null,
      lastError: null,
      consecutiveFailures: 0,
      nextAttemptAt: null,
      openGap: null,
      lastBackfill: null,
    },
    alert: null,
  });
  return [
    conn("c-gh", "github", "acme (GitHub App)"),
    conn("c-argo", "argocd", "argocd.acme.dev"),
    conn("c-vercel", "vercel", "acme"),
    conn("c-tf", "terraform", "infra"),
  ];
}
