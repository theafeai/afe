/**
 * "Me" API (AFE-103): `GET /api/me` (who am I to Afe, which tools are
 * linked, what is missing) and `GET /api/me/changes` (my changes and where
 * each has got to). Read-only, viewer access; managed users are allowed
 * explicitly (auth/index.ts) and see only what their own tool accounts can.
 * Reference: docs/api.md "My changes".
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { DISPLAY_TOOLS, displayToolOf, hasRole, type DisplayTool } from "@afe/core";
import { hasPermission, type GitHubConnectionConfig } from "@afe/connector-github";
import { getUserToolPolicy, listConnections } from "@afe/db";
import { canLinkAdminGitHub, githubUserId } from "../actions/github-identity.ts";
import { requestTenant } from "../auth/index.ts";
import { requestEventAccess } from "../auth/permissions.ts";
import { toolAccounts } from "../auth/tool-accounts.ts";
import { USER_TOOLS } from "../auth/user-routes.ts";
import type { ConnectorModule, ServerContext } from "../context.ts";
import { containmentService } from "../containment/index.ts";
import { linkedGitHubIdentity } from "./identity.ts";
import { requestContainmentHook } from "../containment/user.ts";
import { correlationService } from "../correlation/index.ts";
import { githubRepositoryName } from "../containment/service.ts";
import {
  BadChangesRequest,
  DEFAULT_CHANGES_LIMIT,
  MAX_CHANGES_LIMIT,
  myChanges,
  type ChangesQuery,
  type Me,
} from "./changes.ts";

export const ME_ROUTE = "/api/me";
export const MY_CHANGES_ROUTE = "/api/me/changes";

export type MeHintCode =
  | "github_not_linked"
  | "missing_pull_requests_permission"
  | "missing_contents_permission"
  | "named_user_required";

const HINTS: Record<MeHintCode, string> = {
  named_user_required:
    "Sign in as a named Afe user (or link your GitHub account as an administrator) to see your own changes.",
  github_not_linked: "Link your GitHub account in Profile so Afe can find your changes.",
  missing_pull_requests_permission:
    "The GitHub App has not been granted pull requests: read, so pull requests are not shown. An administrator can grant it in the App's settings.",
  missing_contents_permission:
    "The GitHub App has not been granted contents: read, so pushes are not seen: commits appear only once a workflow runs on them.",
};

interface Resolved {
  /** Afe user holding the GitHub link, or null (no named identity). */
  userId: string | null;
  named: boolean;
  me: Me | null;
  login: string | null;
}

async function resolveMe(ctx: ServerContext, req: FastifyRequest): Promise<Resolved> {
  const tenantId = requestTenant(req);
  const named = Boolean(
    req.principal?.localUserId || ctx.githubUserId || canLinkAdminGitHub(ctx, req),
  );
  const userId = await githubUserId(ctx, req);
  if (!userId) return { userId: null, named, me: null, login: null };
  const [identity, policy] = await Promise.all([
    linkedGitHubIdentity(ctx, tenantId, userId),
    getUserToolPolicy(ctx.pool, tenantId, userId, "github"),
  ]);
  if (!identity) return { userId, named: true, me: null, login: null };
  return {
    userId,
    named: true,
    login: identity.login,
    me: { tenantId, userId, subject: identity.subject, policy, githubLinked: true },
  };
}

export interface ObservedTool {
  tool: DisplayTool;
  state: "observing" | "not_observing";
}

/**
 * The tools behind what the caller sees (the web's colour legend and tool
 * chips), and whether Afe observes them now: true while any of the tool's
 * connections is active. Unrestricted principals: every tool with a
 * connection. Managed users: only the tools of events they can see, with the
 * state of the connections those events came through, so another repository's
 * tool or connection never shows, not even as a state.
 */
async function observedTools(ctx: ServerContext, req: FastifyRequest): Promise<ObservedTool[]> {
  const tenantId = requestTenant(req);
  const access = await requestEventAccess(ctx.pool, req, ctx);
  if (access?.length === 0) return [];
  const connections = await listConnections(ctx.pool, tenantId);
  const observing = new Map<DisplayTool, boolean>();
  const note = (tool: DisplayTool, active: boolean) =>
    observing.set(tool, active || observing.get(tool) === true);
  if (access === undefined) {
    for (const c of connections) {
      note(c.source, c.status === "active");
      // A GitHub connection also brings GitHub Actions, its own tool on screen (AFE-105).
      if (c.source === "github") note("github_actions", c.status === "active");
    }
  } else {
    const active = new Set(connections.filter((c) => c.status === "active").map((c) => c.id));
    const snap = await correlationService(ctx)?.snapshot(tenantId, access);
    for (const e of snap?.events.values() ?? [])
      if (e.source !== "afe")
        note(displayToolOf(e), e.connectionId !== null && active.has(e.connectionId));
  }
  const rank = (t: DisplayTool) => {
    const i = (DISPLAY_TOOLS as readonly string[]).indexOf(t);
    return i < 0 ? DISPLAY_TOOLS.length : i;
  };
  return [...observing]
    .sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : 1))
    .map(([tool, on]) => ({ tool, state: on ? "observing" : "not_observing" }));
}

function single(q: Record<string, unknown>, key: string): string | undefined {
  const v = q[key];
  if (v === undefined) return undefined;
  if (Array.isArray(v)) throw new BadChangesRequest(`${key} may only be given once`);
  return String(v);
}

export function parseChangesQuery(raw: unknown): ChangesQuery {
  const q = (raw ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(q))
    if (!["cursor", "state", "repository", "reviewed", "limit"].includes(k))
      throw new BadChangesRequest(`unknown parameter ${JSON.stringify(k.slice(0, 64))}`);
  const state = single(q, "state") ?? "open";
  if (state !== "open" && state !== "all") throw new BadChangesRequest("state must be open or all");
  const reviewedRaw = single(q, "reviewed") ?? "false";
  if (reviewedRaw !== "true" && reviewedRaw !== "false")
    throw new BadChangesRequest("reviewed must be true or false");
  const limitRaw = single(q, "limit");
  const limit = limitRaw === undefined ? DEFAULT_CHANGES_LIMIT : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CHANGES_LIMIT)
    throw new BadChangesRequest(`limit must be an integer from 1 to ${MAX_CHANGES_LIMIT}`);
  const repoRaw = single(q, "repository");
  let repository: string | undefined;
  if (repoRaw !== undefined) {
    const name = githubRepositoryName(repoRaw);
    if (!name) throw new BadChangesRequest("repository must be a GitHub owner/name");
    repository = name;
  }
  const cursor = single(q, "cursor");
  return {
    state,
    reviewed: reviewedRaw === "true",
    limit,
    ...(repository ? { repository } : {}),
    ...(cursor ? { cursor } : {}),
  };
}

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof BadChangesRequest)
    return reply.code(400).send({ error: "bad_request", message: err.message });
  throw err;
}

export function createMeModule(): ConnectorModule {
  return {
    source: "me",
    routes(app, ctx) {
      app.get(ME_ROUTE, { config: { access: "viewer" } }, async (req, reply) => {
        reply.header("cache-control", "no-store");
        const tenantId = requestTenant(req);
        const p = req.principal!;
        const resolved = await resolveMe(ctx, req);
        const tools: { tool: string; linked: boolean }[] = [];
        if (resolved.userId) {
          const accounts = await toolAccounts(ctx, tenantId, resolved.userId);
          for (const tool of USER_TOOLS) {
            // Administrators link GitHub only (ADR 0012).
            if (!p.localUserId && tool !== "github") continue;
            const policy = await getUserToolPolicy(ctx.pool, tenantId, resolved.userId, tool);
            if (policy.mode !== "source") continue;
            tools.push({ tool, linked: accounts.some((a) => a.tool === tool) });
          }
        }
        const hints: MeHintCode[] = [];
        if (!resolved.named) hints.push("named_user_required");
        else if (!resolved.me) hints.push("github_not_linked");
        const connections = await listConnections(ctx.pool, tenantId, {
          source: "github",
          statuses: ["active"],
        });
        const perms = connections.map(
          (c) => (c.config as unknown as Partial<GitHubConnectionConfig>).permissions,
        );
        if (perms.some((x) => !hasPermission(x, "pull_requests")))
          hints.push("missing_pull_requests_permission");
        if (perms.some((x) => !hasPermission(x, "contents")))
          hints.push("missing_contents_permission");
        const id = resolved.me ? Number(resolved.me.subject) : null;
        return {
          principal: {
            id: p.id,
            name: p.name ?? null,
            admin: hasRole(p, "admin"),
          },
          github: {
            linked: Boolean(resolved.me),
            login: resolved.login,
            id: id !== null && Number.isSafeInteger(id) ? id : null,
          },
          tools,
          observedTools: await observedTools(ctx, req),
          hints: hints.map((code) => ({ code, message: HINTS[code] })),
        };
      });

      app.get(MY_CHANGES_ROUTE, { config: { access: "viewer" } }, async (req, reply) => {
        reply.header("cache-control", "no-store");
        try {
          requestTenant(req);
          const q = parseChangesQuery(req.query);
          const correlation = correlationService(ctx);
          if (!correlation) throw new Error("correlation module is not registered");
          const access = await requestEventAccess(ctx.pool, req, ctx);
          const resolved = await resolveMe(ctx, req);
          const hook = resolved.me
            ? await requestContainmentHook(ctx, req, access, containmentService(ctx))
            : undefined;
          return await myChanges(
            {
              ctx,
              snapshot: (a) => correlation.snapshot(req.tenantId!, a),
              hook,
            },
            req,
            resolved.me,
            resolved.login,
            access,
            q,
          );
        } catch (err) {
          return sendError(reply, err);
        }
      });
    },
  };
}

export const meModule: ConnectorModule = createMeModule();
