/**
 * Whose changes are "mine" (AFE-103, AFE-104): the requesting person's linked
 * GitHub identity. One resolver for `/api/me`, `/api/me/changes` and the
 * Activity feed's `me=true`, so they never disagree about who "me" is.
 */
import type { FastifyRequest } from "fastify";
import { isGitHubUserId } from "@afe/core";
import { getExternalIdentityForUser, type ExternalIdentity } from "@afe/db";
import { githubUserId } from "../actions/github-identity.ts";
import { requestTenant } from "../auth/index.ts";
import { toolAccounts } from "../auth/tool-accounts.ts";
import type { ServerContext } from "../context.ts";

/**
 * The GitHub identity of an Afe user while their GitHub account is linked, or
 * null (no identity, the account was unlinked, or the subject is not a numeric
 * GitHub id). Matching uses `subject` only (ADR 0020).
 */
export async function linkedGitHubIdentity(
  ctx: ServerContext,
  tenantId: string,
  userId: string,
): Promise<ExternalIdentity | null> {
  const [identity, accounts] = await Promise.all([
    getExternalIdentityForUser(ctx.pool, tenantId, userId, "github"),
    toolAccounts(ctx, tenantId, userId),
  ]);
  if (!identity || !isGitHubUserId(identity.subject)) return null;
  return accounts.some((a) => a.tool === "github") ? identity : null;
}

/** Numeric GitHub id of the requesting person, or null (see `linkedGitHubIdentity`). */
export async function myGitHubId(ctx: ServerContext, req: FastifyRequest): Promise<string | null> {
  const userId = await githubUserId(ctx, req);
  if (!userId) return null;
  return (await linkedGitHubIdentity(ctx, requestTenant(req), userId))?.subject ?? null;
}
