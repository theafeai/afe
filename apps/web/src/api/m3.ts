/**
 * The M3 reads (AFE-103 My changes, AFE-104 Activity), typed from the shared M3 API
 * contract. Every list uses the keyset cursor and `snapshotSeq`; every read applies
 * the per-user access filter of ADR 0020 on the server.
 */
import { request } from "./client.ts";
import type { Page } from "./types.ts";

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

export interface Me {
  principal: { id: string; name: string | null; admin: boolean };
  github: { linked: boolean; login: string | null; id: number | null };
  tools: { tool: string; linked: boolean }[];
  hints: MeHint[];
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

export interface ChangeRef {
  kind: "pr" | "commit";
  repository: string;
  number?: number | null;
  sha: string;
  title: string | null;
  author: { login: string; id: number } | null;
  openedAt?: string | null;
  mergedAt?: string | null;
  url: string;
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
  latest: {
    state: LatestState;
    environment?: string | null;
    on?: WaitingOn | null;
    since?: string | null;
  };
  checks: { state: ChecksState; at?: string | null; tool?: DisplayTool | null };
  environments: EnvironmentStop[];
}

/** An operation from the existing catalog, with whether this person may run it. */
export interface ChangeAction {
  id: string;
  label: string;
  allowed: boolean;
  reason?: string | null;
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
  tool: DisplayTool;
  action: string;
  title: string;
  outcome: string;
  occurredAt: string;
  firstAt: string;
  transitions: number;
  earlierUpdates: number;
  actor: { id: string; name: string; kind: string } | null;
  placement: { service: string; environment: string; productionLike: boolean } | null;
  changes: { repository: string; sha: string; number?: number | null; title?: string | null }[];
  drift: { severity: "warn" | "bad"; summary: string } | null;
  gap: { connection: string; since: string; until: string | null } | null;
  url: string | null;
}

export type ActivityPage = Page<ActivityItem>;

function withQuery(path: string, params: URLSearchParams): string {
  const q = params.toString();
  return q ? `${path}?${q}` : path;
}

/** Reads `/api/me` defensively: missing lists become empty, a missing GitHub block unlinked. */
export function normalizeMe(raw: Partial<Me> | null | undefined): Me {
  const r = raw ?? {};
  return {
    principal: r.principal ?? { id: "", name: null, admin: false },
    github: r.github ?? { linked: false, login: null, id: null },
    tools: Array.isArray(r.tools) ? r.tools : [],
    hints: Array.isArray(r.hints) ? r.hints : [],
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
