/**
 * Display tool (AFE-105, ADR 0021 decision 1): the tool an event is shown as.
 *
 * Stored events keep their `source` (the connector that observed them). The
 * display tool is derived from each event at read time, with no migration and
 * no change to stored events. GitHub Actions is its own tool inside GitHub:
 *
 * - `github_actions`: workflow runs and jobs, `repository_dispatch` (it only
 *   starts workflows), deployment reviews and protection-rule requests (they
 *   live in Actions' environment model), and GitHub deployments created by a
 *   workflow (a linked run, the `github-actions` app or `github-actions[bot]`).
 * - A GitHub deployment created by another connected tool's GitHub App (for
 *   example Vercel's) is shown as that tool.
 * - `github`: everything else from GitHub (pushes, refs, pull requests,
 *   releases, packages, deployments made by a person or another app).
 * - Other sources are shown as themselves (`argocd`, `vercel`, `terraform`,
 *   `afe`, or a custom connector's source).
 *
 * `@afe/db` builds the SQL form of this function (`displayToolSql`) from the
 * same constants; tests check both against each other.
 */
import type { CanonicalEvent, JsonObject } from "./event.ts";

export const DISPLAY_TOOLS = [
  "github",
  "github_actions",
  "argocd",
  "vercel",
  "terraform",
  "afe",
] as const;
export type KnownDisplayTool = (typeof DISPLAY_TOOLS)[number];
/** A known display tool, or a custom connector's source. */
export type DisplayTool = KnownDisplayTool | (string & {});

/** GitHub action prefixes that belong to GitHub Actions. */
export const GITHUB_ACTIONS_ACTION_PREFIXES = [
  "workflow_run.",
  "workflow_job.",
  "repository_dispatch.",
] as const;

/** GitHub deployment actions that belong to GitHub Actions' environment model. */
export const GITHUB_ACTIONS_DEPLOYMENT_ACTIONS = [
  "deployment.protection_rule_requested",
  "deployment.review_approved",
  "deployment.review_rejected",
  "deployment.review_requested",
] as const;

/** The GitHub App slug of GitHub Actions (`GITHUB_TOKEN`). */
export const GITHUB_ACTIONS_APP = "github-actions";

/**
 * GitHub Apps of other tools that create GitHub deployments mirroring their
 * own. A deployment created by one of them is shown as that tool. Keyed by app
 * slug; the bot login is `<slug>[bot]`. Kept small and in code on purpose.
 */
export const DEPLOYMENT_MIRROR_APPS: Readonly<Record<string, KnownDisplayTool>> = {
  vercel: "vercel",
  "terraform-cloud": "terraform",
};

/** The parts of an event the display tool depends on. */
export type DisplayToolInput = Pick<CanonicalEvent, "source" | "action"> & {
  data?: JsonObject | null;
};

function obj(v: unknown): JsonObject | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v.toLowerCase() : null;
}

/** App slug of the GitHub App that created a GitHub deployment (or its status), if known. */
export function deploymentCreatorApp(data: JsonObject | null | undefined): string | null {
  const deployment = obj(data?.deployment);
  const status = obj(data?.status);
  const viaApp = str(deployment?.performedViaGithubApp) ?? str(status?.performedViaGithubApp);
  if (viaApp) return viaApp;
  const login = str(obj(deployment?.creator)?.login);
  return login?.endsWith("[bot]") ? login.slice(0, -"[bot]".length) : null;
}

export function displayToolOf(event: DisplayToolInput): DisplayTool {
  if (event.source !== "github") return event.source;
  const action = event.action;
  if (GITHUB_ACTIONS_ACTION_PREFIXES.some((p) => action.startsWith(p))) return "github_actions";
  if ((GITHUB_ACTIONS_DEPLOYMENT_ACTIONS as readonly string[]).includes(action)) {
    return "github_actions";
  }
  if (action.startsWith("deployment.")) {
    const app = deploymentCreatorApp(event.data);
    const mirror = app ? DEPLOYMENT_MIRROR_APPS[app] : undefined;
    if (mirror) return mirror;
    if (obj(event.data?.run) || app === GITHUB_ACTIONS_APP) return "github_actions";
  }
  return "github";
}
