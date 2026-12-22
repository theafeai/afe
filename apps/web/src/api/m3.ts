/**
 * The M3 reads (AFE-103 My changes, AFE-104 Activity), typed from the shared M3 API
 * contract. Every list uses the keyset cursor and `snapshotSeq`; every read applies
 * the per-user access filter of ADR 0020 on the server.
 */
import { request } from "./client.ts";
import type { LegendConnection } from "../components.tsx";
import type { ConnectionWithHealth, Page } from "./types.ts";

/** The display tool the API derives per event (AFE-105). */
export type DisplayTool = "github" | "github_actions" | "argocd" | "vercel" | "terraform" | "afe";

/**
 * The web's tool key for a display tool: the `.t-<tool>` class, the logo and the
 * legend use `ghactions` for GitHub Actions (ADR 0021 decision 1).
 */
export function webTool(tool: string | null | undefined): string {
  if (!tool) return "afe";
  return tool === "github_actions" ? "ghactions" : tool;
}

/**
 * The tool an event or placement is shown as: the server's display tool (AFE-105), so a
 * GitHub deployment run by a workflow is GitHub Actions, else the source itself.
 */
export function shownTool(e: { tool?: string | null; source: string }): string {
  return webTool(e.tool ?? e.source);
}

/** The API's display tool for a web tool key (the reverse of `webTool`). */
export function apiTool(tool: string): string {
  return tool === "ghactions" ? "github_actions" : tool;
}

// --- GET /api/me -------------------------------------------------------------------

export type MeHintCode =
  | "github_not_linked"
  | "missing_pull_requests_permission"
  | "missing_contents_permission"
  | "named_user_required";

export interface MeHint {
  code: MeHintCode | (string & {});
  message: string;
}

/** A connected tool the caller may see, and whether Afe observes it now (AFE-103). */
export interface ObservedTool {
  tool: Exclude<DisplayTool, "afe"> | (string & {});
  state: "observing" | "not_observing";
}

export interface Me {
  principal: { id: string; name: string | null; admin: boolean };
  github: { linked: boolean; login: string | null; id: number | null };
  tools: { tool: string; linked: boolean }[];
  hints: MeHint[];
  /** Filtered to what the caller may see; null when the server did not say (unknown). */
  observedTools: ObservedTool[] | null;
}

/**
 * The legend's view of the connections. A GitHub connection also brings GitHub
 * Actions, which is its own tool on screen (ADR 0021 decision 1, AFE-105), with the
 * same connection status.
 */
export function legendConnections(
  connections: readonly ConnectionWithHealth[] | null | undefined,
): LegendConnection[] {
  const out: LegendConnection[] = [];
  for (const c of connections ?? []) {
    out.push({ source: c.source, status: c.status });
    if (c.source === "github") out.push({ source: "ghactions", status: c.status });
  }
  return out;
}

// --- GET /api/me/changes ---------------------------------------------------------------

export type LatestState =
  "building" | "built" | "deploying" | "deployed" | "waiting" | "failed" | "not_started";

export type ChecksState = "none" | "running" | "passed" | "failed";

export type EnvironmentReach =
  "reached" | "deploying" | "waiting" | "failed" | "not_yet" | "not_deployed_here";

export interface WaitingOn {
  kind: "person" | "team" | "tool" | "unknown";
  name: string;
}

/** Pull requests: `open`, `draft`, `merged` or `closed` (closed without merging). Commits: null. */
export type ChangeState = "open" | "draft" | "merged" | "closed";

export interface ChangeRef {
  kind: "pr" | "commit";
  /** Null for commits. */
  state: ChangeState | null;
  repository: string;
  number: number | null;
  /** Newest commit of the change (a PR's merge commit, else its head); null if none seen. */
  sha: string | null;
  title: string | null;
  author: { login: string | null; id: number | null } | null;
  openedAt: string | null;
  mergedAt: string | null;
  url: string | null;
}

export interface EnvironmentStop {
  id: string;
  name: string;
  productionLike: boolean;
  state: EnvironmentReach;
  at: string | null;
  tool: DisplayTool | null;
  current: boolean;
}

export interface Reach {
  /**
   * The change reached every production-like environment it is expected in. The server
   * decides (previews never hold it back); the client does not work it out again.
   */
  shipped: boolean;
  latest: {
    state: LatestState;
    environment?: string | null;
    on?: WaitingOn | null;
    since?: string | null;
  };
  checks: { state: ChecksState; at?: string | null; tool?: DisplayTool | null };
  environments: EnvironmentStop[];
}

/** Catalog ids of the operations My changes offers (M3). */
export type ChangeActionId = "github.rerun_failed" | "github.review_deployment" | (string & {});

/** What an action applies to, for the existing prepare/confirm endpoints (M3 emits `run`). */
export interface ChangeActionTarget {
  kind: "run" | "deployment" | "application";
  eventId: string;
  connectionId: string | null;
}

/** An operation from the catalog, with whether this person may run it (a prediction). */
export interface ChangeAction {
  id: ChangeActionId;
  label: string;
  allowed: boolean;
  reason?: string | null;
  target: ChangeActionTarget;
}

export interface MyChange {
  change: ChangeRef;
  reach: Reach;
  actions: ChangeAction[];
}

export type ChangesPage = Page<MyChange>;

// --- GET /api/activity -------------------------------------------------------------------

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

export interface ActivityItem {
  id: string;
  activityId: string;
  kind: ActivityKind;
  /** A known display tool, or a custom connector's source. */
  tool: DisplayTool | (string & {});
  action: string;
  title: string;
  outcome: string;
  occurredAt: string;
  firstAt: string;
  transitions: number;
  earlierUpdates: number;
  actor: { id: string | null; name: string | null; kind: string } | null;
  placement: {
    service: string | null;
    environment: string | null;
    productionLike: boolean;
  } | null;
  changes: {
    repository: string | null;
    sha: string;
    number: number | null;
    title: string | null;
  }[];
  drift: { severity: "warn" | "bad"; summary: string } | null;
  /** `connection` is the connection id; `connectionName` its display name when known. */
  gap: {
    connection: string;
    connectionName: string | null;
    since: string;
    until: string | null;
  } | null;
  url: string | null;
}

export type ActivityPage = Page<ActivityItem>;

function withQuery(path: string, params: URLSearchParams): string {
  const q = params.toString();
  return q ? `${path}?${q}` : path;
}

/** Reads `/api/me` defensively: missing lists become empty, a missing GitHub block
 * unlinked, and missing `observedTools` unknown (null). */
export function normalizeMe(raw: Partial<Me> | null | undefined): Me {
  const r = raw ?? {};
  return {
    principal: r.principal ?? { id: "", name: null, admin: false },
    github: r.github ?? { linked: false, login: null, id: null },
    tools: Array.isArray(r.tools) ? r.tools : [],
    hints: Array.isArray(r.hints) ? r.hints : [],
    observedTools: Array.isArray(r.observedTools)
      ? r.observedTools.filter((t) => typeof t?.tool === "string")
      : null,
  };
}

export const m3Api = {
  me: (signal?: AbortSignal) =>
    request<Partial<Me>>("GET", "/api/me", undefined, signal).then(normalizeMe),
  changes: (params: URLSearchParams, signal?: AbortSignal) =>
    request<ChangesPage>("GET", withQuery("/api/me/changes", params), undefined, signal),
  activity: (params: URLSearchParams, signal?: AbortSignal) =>
    request<ActivityPage>("GET", withQuery("/api/activity", params), undefined, signal),
};

/** `observedTools` as the legend reads connections; null when the server does not send it. */
export function observedLegend(
  observed: readonly ObservedTool[] | null | undefined,
): { source: string; status: "active" | "not_observing" }[] | null {
  if (!observed) return null;
  return observed.map((t) => ({
    source: webTool(t.tool),
    status: t.state === "observing" ? "active" : "not_observing",
  }));
}
