/**
 * Activity feed (AFE-104): kind presets, the activity an event belongs to
 * (for rollup) and the "my change" rule. Pure: no I/O. The SQL forms live in
 * `@afe/db` (`activity-query.ts`) and are built from these constants.
 */
import { sha256Hex } from "./digest.ts";
import type { CanonicalEvent, JsonObject } from "./event.ts";
import { DEPLOYMENT_VIEW_ACTIONS, eventMatchesFilter } from "./event-filter.ts";

export const ACTIVITY_KINDS = [
  "changes",
  "runs",
  "deployments",
  "approvals",
  "drift",
  "gaps",
  "actions",
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/**
 * Actions (exact, or prefixes written `"x.*"`) of each kind, checked in this
 * order. `actions` is everything else: configuration and connection changes,
 * Argo CD application changes, deleted deployment records and any action not
 * listed here, so every event stays reachable from the feed.
 */
export const ACTIVITY_KIND_ACTIONS: Readonly<
  Record<Exclude<ActivityKind, "actions">, readonly string[]>
> = {
  changes: ["pull_request.*", "ref.*", "release.*"],
  runs: [
    "artifact.*",
    "repository_dispatch.*",
    "terraform.plan.*",
    "workflow_job.*",
    "workflow_run.*",
  ],
  approvals: [
    "deployment.protection_rule_requested",
    "deployment.review_approved",
    "deployment.review_rejected",
    "deployment.review_requested",
  ],
  deployments: [...DEPLOYMENT_VIEW_ACTIONS, "terraform.apply.*", "terraform.destroy.*"],
  drift: ["drift.finding.*"],
  gaps: ["observation_gap.*"],
};

export const ACTIVITY_KIND_ORDER = [
  "changes",
  "runs",
  "approvals",
  "deployments",
  "drift",
  "gaps",
] as const satisfies readonly Exclude<ActivityKind, "actions">[];

export function isActivityKind(v: string): v is ActivityKind {
  return (ACTIVITY_KINDS as readonly string[]).includes(v);
}

type KindInput = Pick<CanonicalEvent, "action"> & Partial<CanonicalEvent>;

/** The preset bucket an event is listed under. */
export function activityKindOf(event: KindInput): ActivityKind {
  for (const kind of ACTIVITY_KIND_ORDER) {
    if (
      eventMatchesFilter(event as CanonicalEvent, { actions: [...ACTIVITY_KIND_ACTIONS[kind]] })
    ) {
      return kind;
    }
  }
  return "actions";
}

function obj(v: unknown): JsonObject | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : null;
}

export type ActivityKeyInput = Pick<
  CanonicalEvent,
  "id" | "source" | "sourceEventId" | "action" | "target" | "correlation" | "data"
>;

/**
 * The source object whose transitions form one activity, or null when the
 * event stands alone (pushes, configuration changes, ...):
 * - `run`: a workflow run (all attempts) with its jobs, keyed by the run target;
 * - `deployment`: one GitHub or Vercel deployment and its statuses;
 * - `approval`: one review request and its decision (run + environments), or one
 *   protection-rule request;
 * - `pr`: one pull request (opened, synchronized, merged, closed);
 * - `sync`: one Argo CD sync operation (started, finished);
 * - `terraform`: one Terraform operation of a run (started, completed);
 * - `drift`: one drift finding (opened, resolved); `gap`: one observation gap.
 */
export function activitySubjectOf(e: ActivityKeyInput): ActivitySubject | null {
  const a = e.action;
  if (e.source === "afe") {
    if (a.startsWith("drift.finding.")) {
      const id = obj(e.data.finding)?.id;
      return typeof id === "string" ? { family: "drift", value: id } : null;
    }
    if (a.startsWith("observation_gap.")) {
      const id = obj(e.data.gap)?.gapId;
      return typeof id === "string" ? { family: "gap", value: id } : null;
    }
    return null;
  }
  if (e.source === "github") {
    if (a.startsWith("workflow_run.")) {
      return { family: "run", value: e.target.id, runId: e.correlation.runIds?.[0] };
    }
    if (a.startsWith("workflow_job.")) {
      const run = e.target.id.replace(/\/jobs\/\d+$/, "");
      return { family: "run", value: run, runId: e.correlation.runIds?.[0] };
    }
    if (a.startsWith("deployment.review_")) {
      const envs = [...(e.correlation.environments ?? [])].sort().join(",");
      return { family: "approval", value: `${e.target.id}|${envs}`, targetId: e.target.id };
    }
    if (a === "deployment.protection_rule_requested") {
      return { family: "approval", value: `${e.target.id}|protection`, targetId: e.target.id };
    }
    if (a.startsWith("pull_request.")) return { family: "pr", value: e.target.id };
  }
  if ((e.source === "github" || e.source === "vercel") && a.startsWith("deployment.")) {
    return { family: "deployment", value: e.target.id };
  }
  if (e.source === "argocd" && a.startsWith("argocd.sync.")) {
    const op = e.sourceEventId.replace(/:(started|finished)$/, "");
    return op === e.sourceEventId ? null : { family: "sync", value: op };
  }
  if (e.source === "terraform" && a.startsWith("terraform.")) {
    const op = a.split(".")[1];
    return op
      ? { family: "terraform", value: `${e.target.id}|${op}`, targetId: e.target.id }
      : null;
  }
  return null;
}

export interface ActivitySubject {
  family: "run" | "deployment" | "approval" | "pr" | "sync" | "terraform" | "drift" | "gap";
  /** Identifies the object within its family and source. */
  value: string;
  /** Run correlation key (`github:<id>`), for finding a run's jobs. */
  runId?: string;
  /** Target id the events share, when `value` adds more to it. */
  targetId?: string;
}

/** Opaque, stable id of the activity an event belongs to (`act_…`). */
export function activityIdOf(e: ActivityKeyInput): string {
  const s = activitySubjectOf(e);
  const key = s ? `${e.source}|${s.family}|${s.value}` : `event|${e.id}`;
  return `act_${sha256Hex(key).slice(0, 24)}`;
}

/**
 * Pull request actions whose events carry the author (`data.author`). These are
 * every pull request action the GitHub connector records; the partial index of
 * migration 0043 (`events_tenant_pr_author_idx`) uses the same list.
 */
export const MY_CHANGE_PULL_REQUEST_ACTIONS = [
  "pull_request.opened",
  "pull_request.reopened",
  "pull_request.synchronized",
  "pull_request.closed",
  "pull_request.merged",
] as const;

/** A numeric GitHub user id, as stored in `user_external_identities.subject`. */
export function isGitHubUserId(id: string | null | undefined): id is string {
  return typeof id === "string" && /^[1-9][0-9]{0,19}$/.test(id);
}

/**
 * "My change": the one rule behind the Activity feed's "only mine"
 * (`me=true`) and `/api/me/changes`. A GitHub event is the person's when its
 * actor or triggering user (`actor.triggeredBy`) is their numeric GitHub id, or
 * it is an event of a pull request they authored (`data.author.id`). Matching
 * uses the numeric id only; logins can be renamed. Anything that is not a
 * numeric id selects nothing.
 *
 * `@afe/db` `myChangeIdsSql` is the SQL form, one UNION branch per index; tests check both against each other and both endpoints against
 * each other.
 */
export function isMyChange(
  e: Pick<CanonicalEvent, "source" | "action" | "actor" | "data">,
  githubId: string | null,
): boolean {
  if (!isGitHubUserId(githubId) || e.source !== "github") return false;
  if (e.actor.id === githubId || e.actor.triggeredBy?.id === githubId) return true;
  return (
    (MY_CHANGE_PULL_REQUEST_ACTIONS as readonly string[]).includes(e.action) &&
    obj(e.data.author)?.id === githubId
  );
}
