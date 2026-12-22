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
    observedTools: [
      { tool: "github", state: "observing" },
      { tool: "github_actions", state: "observing" },
      { tool: "argocd", state: "observing" },
      { tool: "vercel", state: "observing" },
      { tool: "terraform", state: "observing" },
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
        state: "open",
        sha: "e4b20c9a51f0d7c3b2a18e6f9d0c4b7a3e2f1d0c",
        title: "Idempotency key on refunds",
        author: maya,
        openedAt: ago(12),
        mergedAt: null,
        url: "https://github.com/acme/payments/pull/2298",
      },
      reach: {
        shipped: false,
        latest: { state: "failed", since: ago(9) },
        checks: { state: "failed", at: ago(9), tool: "github_actions" },
        environments: envs(),
      },
      actions: [
        {
          id: "github.rerun_failed",
          label: "Re-run failed jobs",
          allowed: true,
          target: { kind: "run", eventId: "evt_100", connectionId: "c-gh" },
        },
      ],
    },
    {
      change: {
        kind: "pr",
        repository: "acme/payments",
        number: 4211,
        state: "merged",
        sha: "7f3c9a1e0b6d4c2a9f8e7d6c5b4a3928170f6e5d",
        title: "Retry card authorisation once on 502",
        author: maya,
        openedAt: ago(300),
        mergedAt: ago(140),
        url: "https://github.com/acme/payments/pull/4211",
      },
      reach: {
        shipped: false,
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
          label: "Review pending deployments",
          allowed: false,
          reason: "GitHub doesn't list you as a reviewer for prod-us.",
          target: { kind: "run", eventId: "evt_097", connectionId: "c-gh" },
        },
      ],
    },
    {
      change: {
        kind: "pr",
        repository: "acme/shop",
        number: 2291,
        state: "merged",
        sha: "a1f9c2e88d0b4c6a2e1f3d5b7c9a0e2f4d6b8a0c",
        title: "Checkout: retry card authorisation once on 502 from the gateway",
        author: maya,
        openedAt: ago(200),
        mergedAt: ago(46),
        url: "https://github.com/acme/shop/pull/2291",
      },
      reach: {
        shipped: false,
        latest: { state: "deploying", environment: "prod-eu", since: ago(1) },
        checks: { state: "passed", at: ago(40), tool: "github_actions" },
        environments: envs(
          { state: "reached", at: ago(36), tool: "argocd" },
          { state: "reached", at: ago(30), tool: "argocd" },
          { state: "reached", at: ago(16), tool: "argocd", current: true },
          { state: "deploying", tool: "argocd" },
        ),
      },
      actions: [],
    },
    {
      change: {
        kind: "pr",
        repository: "acme/search",
        number: 2300,
        state: "draft",
        sha: "77d1f0a4c3b2e1d0f9e8d7c6b5a4f3e2d1c0b9a8",
        title: "Search: tune bm25 field weights",
        author: maya,
        openedAt: ago(6),
        mergedAt: null,
        url: "https://github.com/acme/search/pull/2300",
      },
      reach: {
        shipped: false,
        latest: { state: "building", since: ago(4) },
        checks: { state: "running", at: ago(4), tool: "github_actions" },
        environments: envs(),
      },
      actions: [],
    },
    {
      change: {
        kind: "commit",
        state: null,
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
        shipped: true,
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
        state: "merged",
        sha: "9b8a7c6d5e4f30211a2b3c4d5e6f708192a3b4c5",
        title: "Pricing page: annual toggle remembers the last choice",
        author: maya,
        openedAt: ago(2900),
        mergedAt: ago(2600),
        url: "https://github.com/acme/web/pull/1877",
      },
      reach: {
        shipped: true,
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
    {
      change: {
        kind: "pr",
        state: "closed",
        repository: "acme/search",
        number: 2279,
        sha: "3e5d7c9b1a2f4e6d8c0b2a4f6e8d0c2b4a6f8e0d",
        title: "Search: try a second analyser for names",
        author: maya,
        openedAt: ago(4300),
        mergedAt: null,
        url: "https://github.com/acme/search/pull/2279",
      },
      reach: {
        shipped: false,
        latest: { state: "not_started" },
        checks: { state: "passed", at: ago(4250), tool: "github_actions" },
        environments: envs(),
      },
      actions: [],
    },
  ];
}

/**
 * An org with ten environments and long names (AFE-103 bug 3), two of them alike until
 * their last word. `Previews` only ever receives pull requests with a preview, so the
 * second change is shipped without having reached it (bug 2).
 */
const WIDE_ENVS = [
  { id: "previews", name: "Previews", productionLike: false },
  { id: "dev", name: "dev", productionLike: false },
  { id: "integration", name: "integration", productionLike: false },
  { id: "qa-sandbox", name: "qa-sandbox", productionLike: false },
  { id: "billing-staging", name: "billing-staging", productionLike: false },
  { id: "staging", name: "staging", productionLike: false },
  { id: "load-test", name: "Load test", productionLike: false },
  { id: "production-web", name: "Production – web", productionLike: true },
  { id: "production-apac", name: "Production – apac", productionLike: true },
  { id: "production-emea", name: "Production – emea", productionLike: true },
] as const;

export function m3WideChanges(now: Date = new Date()): MyChange[] {
  const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
  const wide = (patches: Record<string, StopPatch>): EnvironmentStop[] =>
    WIDE_ENVS.map((e) => ({
      ...e,
      state: "not_yet",
      at: null,
      tool: null,
      current: false,
      ...patches[e.id],
    }));
  const reached = (min: number, tool: EnvironmentStop["tool"], current = false): StopPatch => ({
    state: "reached",
    at: ago(min),
    tool,
    current,
  });
  const na: StopPatch = { state: "not_deployed_here" };
  const [, waiting, , , , shipped] = m3Changes(now);
  return [
    {
      ...waiting!,
      reach: {
        ...waiting!.reach,
        latest: { ...waiting!.reach.latest, environment: "production-web" },
        environments: wide({
          previews: reached(290, "vercel"),
          dev: reached(120, "argocd"),
          integration: reached(110, "argocd"),
          "qa-sandbox": na,
          "billing-staging": na,
          staging: reached(66, "argocd", true),
          "load-test": reached(65, "argocd", true),
          "production-web": { state: "waiting" },
        }),
      },
      actions: waiting!.actions.map((a) => ({
        ...a,
        reason: "GitHub doesn't list you as a reviewer for Production – web.",
      })),
    },
    {
      ...shipped!,
      reach: {
        ...shipped!.reach,
        latest: { ...shipped!.reach.latest, environment: "production-emea" },
        environments: wide({
          previews: na,
          dev: reached(2585, "vercel"),
          integration: na,
          "qa-sandbox": na,
          "billing-staging": na,
          staging: reached(2560, "vercel", true),
          "load-test": na,
          "production-web": reached(2520, "vercel", true),
          "production-apac": reached(2510, "vercel", true),
          "production-emea": reached(2500, "vercel", true),
        }),
      },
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
    url: null,
  };
  // As the server sends them: Afe's own events have the system actor; tools have
  // their own; people are their login. Titles are the server's, for each kind.
  const afe = { id: "afe", name: "afe", kind: "system" };
  const argo = { id: "argocd", name: "argocd", kind: "system" };
  const maya = { id: "5521", name: "maya-k", kind: "user" };
  const dan = { id: "7310", name: "dan-o", kind: "user" };
  return [
    {
      ...base,
      id: "evt_101",
      activityId: "act_dep_shop_eu",
      kind: "deployments",
      tool: "argocd",
      action: "argocd.sync.started",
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
          sha: "a1f9c2e88d0b4c6a2e1f3d5b7c9a0e2f4d6b8a0c",
          number: 2291,
          title: null,
        },
        {
          repository: "acme/shop",
          sha: "5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c",
          number: 2288,
          title: null,
        },
      ],
      url: "https://argocd.acme.dev/applications/shop-prod-eu",
    },
    {
      ...base,
      id: "evt_100",
      activityId: "act_run_payments_2298",
      kind: "runs",
      tool: "github_actions",
      action: "workflow_run.completed",
      title: "ci / integration · acme/payments",
      outcome: "failed",
      occurredAt: ago(9),
      firstAt: ago(12),
      transitions: 2,
      actor: maya,
      url: "https://github.com/acme/payments/actions/runs/9120001",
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
          sha: "a1f9c2e88d0b4c6a2e1f3d5b7c9a0e2f4d6b8a0c",
          number: 2291,
          title: null,
        },
        {
          repository: "acme/shop",
          sha: "5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c",
          number: 2288,
          title: null,
        },
        // Afe did not see this one's merge: no number.
        {
          repository: "acme/shop",
          sha: "11aa22bb33cc44dd55ee66ff77008899aabbccdd",
          number: null,
          title: null,
        },
      ],
    },
    {
      ...base,
      id: "evt_098",
      activityId: "act_drift_billing",
      kind: "drift",
      tool: "afe",
      action: "drift.finding.opened",
      title: "billing in prod-eu is out of sync with Git",
      outcome: "none",
      occurredAt: ago(28),
      firstAt: ago(28),
      actor: afe,
      placement: { service: "billing", environment: "prod-eu", productionLike: true },
      drift: {
        severity: "warn",
        summary: "2 resources differ from Git: Deployment billing-worker (replicas), ConfigMap",
      },
      url: "/drift/3f6c1a52-0000-4000-8000-00000000b111",
    },
    {
      ...base,
      id: "evt_097",
      activityId: "act_appr_payments",
      kind: "approvals",
      tool: "github_actions",
      action: "deployment.review_requested",
      title: "approval requested for prod-us · acme/payments",
      outcome: "pending",
      occurredAt: ago(64),
      firstAt: ago(64),
      actor: maya,
      placement: { service: "payments", environment: "prod-us", productionLike: true },
    },
    {
      ...base,
      id: "evt_096",
      activityId: "act_gap_argo_eu",
      kind: "gaps",
      tool: "afe",
      action: "observation_gap.opened",
      title: "argocd not fully observed: argocd-eu.acme.dev",
      outcome: "none",
      occurredAt: ago(83),
      firstAt: ago(83),
      actor: afe,
      gap: {
        connection: "3f6c1a52-0000-4000-8000-00000000a0e0",
        connectionName: "argocd-eu.acme.dev",
        since: ago(83),
        until: null,
      },
    },
    {
      ...base,
      id: "evt_095",
      activityId: "act_push_infra",
      kind: "changes",
      tool: "github",
      action: "ref.pushed",
      title: "push to main · acme/infra",
      outcome: "none",
      occurredAt: ago(190),
      firstAt: ago(190),
      actor: maya,
    },
    {
      ...base,
      id: "evt_094",
      activityId: "act_tf_infra",
      kind: "deployments",
      tool: "terraform",
      action: "terraform.apply.completed",
      title: "infra failed to apply to staging",
      outcome: "failed",
      occurredAt: ago(240),
      firstAt: ago(250),
      transitions: 2,
      actor: dan,
      placement: { service: "infra", environment: "staging", productionLike: false },
      changes: [
        {
          repository: "acme/infra",
          sha: "0badf00d1234567890abcdef1234567890abcdef",
          number: null,
          title: null,
        },
      ],
    },
    {
      ...base,
      id: "evt_093",
      activityId: "act_config_mapping",
      kind: "actions",
      tool: "afe",
      action: "config.mapping.changed",
      title: "config.mapping.changed · mapping",
      outcome: "none",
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
      action: "deployment.status_updated",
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
          sha: "9b8a7c6d5e4f30211a2b3c4d5e6f708192a3b4c5",
          number: 1877,
          title: null,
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
      (!actor || (i.actor?.name?.toLowerCase().includes(actor) ?? false)) &&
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
