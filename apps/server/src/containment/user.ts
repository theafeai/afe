/**
 * Containment in a person's own view (AFE-99). An unrestricted principal
 * (administrator, hosted) uses the tenant's GitHub App installation, as
 * before. A locally managed user gets containment only through their own
 * linked GitHub account (ADR 0020): never the installation, whose access is
 * wider than theirs and would reveal commits they cannot see.
 *
 * A check runs only for a repository the user's own access rules list
 * (`repository:<owner>/<name>`). Without a linked account in Source mode, no
 * check runs at all.
 */
import type { FastifyRequest } from "fastify";
import type { EventAccessRule } from "@afe/core";
import { getCredential, getUserToolPolicy } from "@afe/db";
import type { ServerContext } from "../context.ts";
import { toolAccounts } from "../auth/tool-accounts.ts";
import { containmentService } from "./index.ts";
import { githubRepositoryName } from "./service.ts";

/** The containment check a view uses (same shape as the journey hook). */
export interface ContainmentHook {
  isContained(
    tenantId: string,
    repository: string,
    commit: string,
    liveCommit: string,
    options?: { timeoutMs?: number },
  ): Promise<{ contained: boolean | "unknown"; reason: string }>;
}

/** Whether `access` lists the GitHub repository ("owner/name", any accepted form). */
export function canReadRepository(access: readonly EventAccessRule[], repository: string): boolean {
  const name = githubRepositoryName(repository);
  if (!name) return false;
  return access.some((r) => r.source === "github" && r.resource === `repository:${name}`);
}

/**
 * The containment hook for this request, or undefined when no check may run.
 * `access` is the request's `requestEventAccess` result; `fallback` the
 * installation-backed hook for unrestricted principals.
 */
export async function requestContainmentHook(
  ctx: ServerContext,
  req: FastifyRequest,
  access: readonly EventAccessRule[] | undefined,
  fallback: ContainmentHook | undefined,
): Promise<ContainmentHook | undefined> {
  if (access === undefined) return fallback;
  const userId = req.principal?.localUserId;
  const service = containmentService(ctx);
  if (!userId || !service || access.length === 0) return undefined;
  const tenantId = req.tenantId!;
  const policy = await getUserToolPolicy(ctx.pool, tenantId, userId, "github");
  if (policy.mode !== "source") return undefined;
  const account = (await toolAccounts(ctx, tenantId, userId)).find((a) => a.tool === "github");
  if (!account) return undefined;
  const stored = await getCredential(ctx.pool, ctx.keys, tenantId, account.credential_id).catch(
    () => null,
  );
  if (!stored) return undefined;
  const credential = { token: stored.secret, bucket: `containment:${tenantId}:${userId}` };
  return {
    async isContained(tid, repository, commit, liveCommit, options) {
      if (tid !== tenantId) throw new Error("tenant mismatch");
      if (!canReadRepository(access, repository)) {
        return {
          contained: "unknown",
          reason: "not checked: your GitHub account does not list this repository",
        };
      }
      return service.isContainedAs(tenantId, repository, commit, liveCommit, credential, options);
    },
  };
}
