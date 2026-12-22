/**
 * Reach summary of one change (AFE-103): where a PR or commit has got to,
 * reduced from its journeys (ADR 0019, docs/api.md "My changes").
 *
 * The vocabulary of states is fixed; which environments exist and in what
 * order is the organisation's own (its mapping and inferred setup). Nothing
 * here assumes a stage order, an approval step, one commit per deployment or
 * automatic production: an environment is `reached` when a placement of the
 * change (or of a commit that carried it, or a live commit that contains it)
 * is seen there, `waiting` when the tool records a pending approval, and
 * `not_deployed_here` when the repository never deploys there.
 *
 * Pure: every input is resolved by the caller (`changes.ts`).
 */
import { displayToolOf, type CanonicalEvent, type DisplayTool } from "@afe/core";
import type { CorrelationEvent, CorrelationGraph, Journey } from "@afe/core/correlation";

export type LatestState =
  "building" | "built" | "deploying" | "deployed" | "waiting" | "failed" | "not_started";
export type ChecksState = "none" | "running" | "passed" | "failed";
export type EnvironmentReachState =
  "reached" | "deploying" | "waiting" | "failed" | "not_yet" | "not_deployed_here";

export interface WaitingOn {
  kind: "person" | "team" | "tool" | "unknown";
  name: string;
}

export interface EnvironmentRef {
  id: string;
  name: string;
  productionLike: boolean;
}

export interface EnvironmentReach extends EnvironmentRef {
  state: EnvironmentReachState;
  at: string | null;
  tool: DisplayTool | null;
  current: boolean;
}

export interface Reach {
  latest: {
    state: LatestState;
    environment?: string;
    on?: WaitingOn;
    since?: string;
  };
  checks: { state: ChecksState; at: string | null; tool: DisplayTool | null };
  environments: EnvironmentReach[];
  /** Arrived everywhere it is meant to end up (`shippedOf`). */
  shipped: boolean;
}

/** Internal facts the caller turns into `actions[]`. */
export interface ReachFacts {
  /** Latest attempt event of each failed run of the change's own commits. */
  failedRuns: CorrelationEvent[];
  /** Open approval requests: the request event and its environment ids. */
  openWaits: { event: CorrelationEvent; environmentIds: string[]; on: WaitingOn }[];
}

export interface ReachInput {
  graph: CorrelationGraph;
  /** The change's own commits (head commits, merge commit). */
  commits: readonly string[];
  /** Journeys of those commits and of the commits that carried them on. */
  journeys: readonly Journey[];
  /** The organisation's environments visible to the reader, in the organisation's order. */
  environments: readonly EnvironmentRef[];
  /** Ids of short-lived preview environments: never where a change is meant to end up. */
  previews: ReadonlySet<string>;
  /** Environment ids the change's repository deploys to (in the reader's view). */
  repositoryEnvironments: ReadonlySet<string>;
  /** Environment id of a placement or deployment event, or null. */
  environmentOf: (eventId: string) => string | null;
  /** Environment ids an approval or protection event names. */
  environmentsOfWait: (eventId: string) => string[];
  /** Full events for approvals and placements (reviewers, `data.run`). */
  details: ReadonlyMap<string, CanonicalEvent>;
}

const RUN = /^workflow_run\./;
const DEPLOY_PROGRESS = new Set(["deployment.created", "deployment.status_updated"]);
const WAIT_REQUEST = new Set([
  "deployment.review_requested",
  "deployment.protection_rule_requested",
]);
const WAIT_DECISION = new Set(["deployment.review_approved", "deployment.review_rejected"]);

const later = (a: string | null, b: string | null) =>
  a === null ? b : b === null || a >= b ? a : b;

function waitingOn(detail: CanonicalEvent | undefined, e: CorrelationEvent): WaitingOn {
  if (e.action === "deployment.protection_rule_requested")
    return { kind: "tool", name: "deployment protection rule" };
  const reviewers = detail?.data?.reviewers;
  if (Array.isArray(reviewers)) {
    for (const r of reviewers) {
      if (!r || typeof r !== "object" || Array.isArray(r)) continue;
      const login = (r as Record<string, unknown>).login;
      const type = (r as Record<string, unknown>).type;
      if (typeof login !== "string" || !login) continue;
      return {
        kind: type === "Team" ? "team" : type === "User" ? "person" : "unknown",
        name: login,
      };
    }
  }
  return { kind: "unknown", name: "a reviewer" };
}

/** Key of one approval request: run attempt (or deployment) plus environment. */
function waitKey(e: CorrelationEvent, env: string): string {
  const run = e.correlation.runIds?.[0] ?? "";
  const dep = e.correlation.deploymentIds?.[0] ?? "";
  return `${run}|${dep}|${env}`;
}

export function reachOf(input: ReachInput): { reach: Reach; facts: ReachFacts } {
  const { graph } = input;
  const own = new Set(input.commits);
  const stepIds = new Set<string>();
  for (const j of input.journeys) for (const s of j.steps) stepIds.add(s.eventId);
  const steps = [...stepIds]
    .map((id) => graph.events.get(id))
    .filter((e): e is CorrelationEvent => Boolean(e))
    .sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : 0));

  // --- Checks: workflow runs of the change's own commits, latest event per run.
  const runs = new Map<string, CorrelationEvent>();
  for (const e of steps) {
    if (!RUN.test(e.action)) continue;
    if (!(e.correlation.commitShas ?? []).some((s) => own.has(s))) continue;
    const id = e.correlation.runIds?.[0] ?? e.id;
    runs.set(id, e); // ascending time: the last one wins
  }
  let checksAt: string | null = null;
  let running = false,
    failed = false,
    passed = false;
  const failedRuns: CorrelationEvent[] = [];
  for (const e of runs.values()) {
    checksAt = later(checksAt, e.occurredAt);
    if (e.action !== "workflow_run.completed") running = true;
    else if (e.outcome === "failed") {
      failed = true;
      failedRuns.push(e);
    } else if (e.outcome === "succeeded" || e.outcome === "skipped") passed = true;
  }
  const checksState: ChecksState = running
    ? "running"
    : failed
      ? "failed"
      : passed
        ? "passed"
        : "none";
  const checks = {
    state: checksState,
    at: checksAt,
    tool: runs.size > 0 ? ("github_actions" as DisplayTool) : null,
  };

  // --- Placements of the change (journeys, continuations, containment).
  const reached = new Map<string, { at: string; current: boolean; tool: DisplayTool }>();
  for (const j of input.journeys) {
    for (const env of j.environments) {
      const id = input.environmentOf(env.placementEventId);
      if (!id) continue;
      const e = graph.events.get(env.placementEventId);
      const detail = input.details.get(env.placementEventId);
      const tool = displayToolOf(detail ?? e ?? { source: "github", action: "deployment.created" });
      const prev = reached.get(id);
      if (!prev) reached.set(id, { at: env.at, current: env.current, tool });
      else {
        prev.current ||= env.current;
        if (env.at < prev.at) prev.at = env.at;
        if (env.current) prev.tool = tool;
      }
    }
  }

  // --- Deployments in progress, failures and approvals per environment.
  const activity = new Map<
    string,
    { state: EnvironmentReachState; at: string; tool: DisplayTool }
  >();
  const waits = new Map<
    string,
    { event: CorrelationEvent; env: string; on: WaitingOn; open: boolean }
  >();
  for (const e of steps) {
    if (WAIT_REQUEST.has(e.action)) {
      for (const env of input.environmentsOfWait(e.id)) {
        waits.set(waitKey(e, env), {
          event: e,
          env,
          on: waitingOn(input.details.get(e.id), e),
          open: true,
        });
        activity.set(env, { state: "waiting", at: e.occurredAt, tool: "github_actions" });
      }
      continue;
    }
    if (WAIT_DECISION.has(e.action)) {
      for (const env of input.environmentsOfWait(e.id)) {
        const w = waits.get(waitKey(e, env));
        if (w) w.open = false;
        activity.set(
          env,
          e.action === "deployment.review_rejected"
            ? { state: "failed", at: e.occurredAt, tool: "github_actions" }
            : { state: "deploying", at: e.occurredAt, tool: "github_actions" },
        );
      }
      continue;
    }
    const isDeploy =
      DEPLOY_PROGRESS.has(e.action) ||
      e.action.startsWith("argocd.sync.") ||
      e.action === "deployment.promoted" ||
      e.action === "deployment.rolled_back";
    if (!isDeploy) continue;
    const env = input.environmentOf(e.id);
    if (!env) continue;
    const tool = displayToolOf(input.details.get(e.id) ?? e);
    // A protection rule is answered by the deployment moving on.
    for (const w of waits.values())
      if (
        w.env === env &&
        w.event.action === "deployment.protection_rule_requested" &&
        w.event.correlation.deploymentIds?.some((d) => e.correlation.deploymentIds?.includes(d)) &&
        e.action !== "deployment.created"
      )
        w.open = false;
    if (e.outcome === "failed" || e.outcome === "cancelled")
      activity.set(env, { state: "failed", at: e.occurredAt, tool });
    else if (
      e.outcome === "pending" ||
      e.outcome === "in_progress" ||
      e.action === "deployment.created"
    )
      activity.set(env, { state: "deploying", at: e.occurredAt, tool });
    else if (activity.get(env)?.state !== "waiting") activity.delete(env);
  }
  const openWaits = [...waits.values()].filter((w) => w.open);

  const environments: EnvironmentReach[] = input.environments.map((ref) => {
    const r = reached.get(ref.id);
    if (r) return { ...ref, state: "reached", at: r.at, tool: r.tool, current: r.current };
    const wait = openWaits.find((w) => w.env === ref.id);
    if (wait)
      return {
        ...ref,
        state: "waiting",
        at: wait.event.occurredAt,
        tool: "github_actions",
        current: false,
      };
    const a = activity.get(ref.id);
    if (a && a.state !== "waiting")
      return { ...ref, state: a.state, at: a.at, tool: a.tool, current: false };
    return {
      ...ref,
      state: input.repositoryEnvironments.has(ref.id) ? "not_yet" : "not_deployed_here",
      at: null,
      tool: null,
      current: false,
    };
  });

  // --- Latest: an open approval first (someone has to act), else the newest fact.
  let latest: Reach["latest"] = { state: "not_started" };
  const firstWait = environments.find((e) => e.state === "waiting");
  if (firstWait) {
    const w = openWaits.find((x) => x.env === firstWait.id)!;
    latest = { state: "waiting", environment: firstWait.name, on: w.on, since: w.event.occurredAt };
  } else {
    const candidates: { state: LatestState; at: string; environment?: string; rank: number }[] = [];
    for (const e of environments) {
      if (!e.at) continue;
      if (e.state === "reached")
        candidates.push({
          state: "deployed",
          at: e.at,
          environment: e.name,
          rank: e.current ? 1 : 0,
        });
      else if (e.state === "deploying")
        candidates.push({ state: "deploying", at: e.at, environment: e.name, rank: 2 });
      else if (e.state === "failed")
        candidates.push({ state: "failed", at: e.at, environment: e.name, rank: 1 });
    }
    if (checks.at) {
      if (checks.state === "running")
        candidates.push({ state: "building", at: checks.at, rank: 2 });
      else if (checks.state === "failed")
        candidates.push({ state: "failed", at: checks.at, rank: 1 });
      else if (checks.state === "passed")
        candidates.push({ state: "built", at: checks.at, rank: 0 });
    }
    candidates.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.rank - a.rank));
    const top = candidates[0];
    if (top)
      latest = {
        state: top.state,
        ...(top.environment ? { environment: top.environment } : {}),
        since: top.at,
      };
  }
  return {
    reach: { latest, checks, environments, shipped: shippedOf(environments, input.previews) },
    facts: {
      failedRuns,
      openWaits: openWaits.map((w) => ({ event: w.event, environmentIds: [w.env], on: w.on })),
    },
  };
}

/** The environments a change is expected in: its repository deploys there and they are not previews. */
function expectedIn(
  environments: readonly EnvironmentReach[],
  previews: ReadonlySet<string>,
): EnvironmentReach[] {
  return environments.filter((e) => e.state !== "not_deployed_here" && !previews.has(e.id));
}

/**
 * Shipped: reached in every production-like environment the change is
 * expected in; when there is none, in every environment it is expected in. A
 * change expected nowhere has not shipped. Previews never count.
 */
function shippedOf(
  environments: readonly EnvironmentReach[],
  previews: ReadonlySet<string>,
): boolean {
  const expected = expectedIn(environments, previews);
  const production = expected.filter((e) => e.productionLike);
  const required = production.length > 0 ? production : expected;
  return required.length > 0 && required.every((e) => e.state === "reached");
}

/**
 * A change is settled (left out of `state=open`) when it is a closed,
 * unmerged pull request, or when its checks are not running or failing and it
 * has shipped, or its repository deploys nowhere (previews aside), so there is
 * nothing left to wait for. An open pull request is never settled.
 */
export function isSettled(
  reach: Reach,
  previews: ReadonlySet<string>,
  closedUnmerged: boolean,
  openPullRequest: boolean,
): boolean {
  if (closedUnmerged) return true;
  if (openPullRequest) return false;
  if (reach.checks.state === "running" || reach.checks.state === "failed") return false;
  return reach.shipped || expectedIn(reach.environments, previews).length === 0;
}
