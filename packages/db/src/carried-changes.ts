/**
 * What else a deployment carried (AFE-104): the other commits of the push its
 * commit was the head of (a batch), folded into the pull requests that brought
 * them. The same rule as My changes (`included_in` journeys, AFE-103), so
 * Activity lists a batch the way My changes marks it reached.
 *
 * Tenant-scoped (R5). Every read applies the caller's access rules, and a push
 * or pull request only counts for the repository the deployment names, so a
 * commit shared with a repository the caller cannot read reveals nothing.
 */
import { canonicalJson, type EventAccessRule } from "@afe/core";
import { eventAccessSql } from "./event-query.ts";
import type { Queryable } from "./event-store.ts";

/** Keys looked up per query (each is one indexed containment test). */
const CHUNK = 50;

export interface CarriedCommit {
  /** `host/owner/name`, lower case (`repositoryKey`). */
  repository: string;
  /** Full, lower-case SHA. */
  sha: string;
}

export interface CarriedChange {
  sha: string;
  /** The merged pull request that brought it, when Afe saw the merge. */
  pullRequest: { repository: string; number: number } | null;
}

export const carriedKey = (c: CarriedCommit) => `${c.repository}@${c.sha}`;

interface PushRow {
  head: string | null;
  shas: string[] | null;
  refs: string[] | null;
  repositories: string[] | null;
}

/** Visible pushes whose correlation contains any of `keys`. */
async function pushes(
  db: Queryable,
  tenantId: string,
  keys: readonly string[],
  access: readonly EventAccessRule[] | undefined,
): Promise<PushRow[]> {
  const unique = [...new Set(keys)];
  const out: PushRow[] = [];
  for (let i = 0; i < unique.length; i += CHUNK) {
    const params: unknown[] = [tenantId];
    const any = unique
      .slice(i, i + CHUNK)
      .map((k) => `e.correlation @> $${params.push(k)}::jsonb`)
      .join(" OR ");
    const { rows } = await db.query<PushRow>(
      `SELECT e.data ->> 'headCommit' AS head, e.correlation -> 'commitShas' AS shas,
              e.correlation -> 'refs' AS refs, e.correlation -> 'repositories' AS repositories
         FROM events e
        WHERE e.tenant_id = $1 AND e.source = 'github'
          AND e.action IN ('ref.pushed', 'ref.created') AND (${any})
          AND ${eventAccessSql(access, params)}`,
      params,
    );
    out.push(...rows);
  }
  return out;
}

/**
 * For each deployed commit, the other visible changes that reached the
 * repository in the same push: pull requests first (highest number first), then
 * commits no merged pull request explains. The deployed commit itself, and the
 * branch commits of its own pull request, are not repeated. Keyed by
 * `carriedKey`; commits that carried nothing else are absent.
 */
export async function changesCarriedWith(
  db: Queryable,
  tenantId: string,
  deployed: readonly CarriedCommit[],
  access?: readonly EventAccessRule[],
): Promise<Map<string, CarriedChange[]>> {
  const out = new Map<string, CarriedChange[]>();
  const wanted = new Map(deployed.map((c) => [carriedKey(c), c]));
  if (wanted.size === 0 || access?.length === 0) return out;

  const others = new Map<string, Set<string>>();
  const batchKeys = [...wanted.values()].map((c) =>
    canonicalJson({ commitShas: [c.sha], repositories: [c.repository] }),
  );
  for (const p of await pushes(db, tenantId, batchKeys, access)) {
    if (!p.head) continue;
    for (const repository of p.repositories ?? []) {
      const key = carriedKey({ repository, sha: p.head });
      if (!wanted.has(key)) continue;
      const set = others.get(key) ?? new Set<string>();
      for (const sha of p.shas ?? []) if (sha !== p.head) set.add(sha);
      if (set.size > 0) others.set(key, set);
    }
  }
  if (others.size === 0) return out;

  // Merged pull requests by merge commit and by head commit.
  const shas = new Set<string>();
  for (const [key, set] of others) for (const s of [wanted.get(key)!.sha, ...set]) shas.add(s);
  const params: unknown[] = [tenantId, [...shas]];
  const { rows } = await db.query<{
    repository: string;
    number: string;
    merge: string | null;
    head: string | null;
    head_ref: string | null;
  }>(
    `SELECT e.target ->> 'repository' AS repository, e.data ->> 'number' AS number,
            e.data ->> 'mergeCommitSha' AS merge, e.data ->> 'headSha' AS head,
            e.data ->> 'headRef' AS head_ref
       FROM events e
      WHERE e.tenant_id = $1 AND e.source = 'github' AND e.action = 'pull_request.merged'
        AND e.target ->> 'repository' IS NOT NULL
        AND (e.data ->> 'mergeCommitSha' = ANY($2::text[]) OR e.data ->> 'headSha' = ANY($2::text[]))
        AND ${eventAccessSql(access, params)}
      ORDER BY e.occurred_at DESC, e.seq DESC`,
    params,
  );
  type PullRequest = { repository: string; number: number; key: string; merge: string | null };
  const byCommit = new Map<string, PullRequest>();
  const byBranch = new Map<string, PullRequest[]>();
  const branchKeys: string[] = [];
  for (const r of rows) {
    const number = Number(r.number);
    if (!Number.isSafeInteger(number)) continue;
    const key = `github.com/${r.repository.toLowerCase()}`;
    const pr = { repository: r.repository, number, key, merge: r.merge };
    // A merge commit identifies its pull request; a head commit may be shared.
    if (r.merge) byCommit.set(carriedKey({ repository: key, sha: r.merge }), pr);
    if (r.head) {
      const k = carriedKey({ repository: key, sha: r.head });
      if (!byCommit.has(k)) byCommit.set(k, pr);
    }
    // A merge that kept the branch's commits: its earlier commits are on the
    // branch's own pushes.
    if (r.head && r.head_ref && shas.has(r.head)) {
      const ref = `refs/heads/${r.head_ref}`;
      const k = `${key}|${ref}`;
      byBranch.set(k, [...(byBranch.get(k) ?? []), pr]);
      branchKeys.push(canonicalJson({ refs: [ref], repositories: [key] }));
    }
  }
  if (branchKeys.length > 0) {
    for (const p of await pushes(db, tenantId, branchKeys, access))
      for (const repository of p.repositories ?? [])
        for (const ref of p.refs ?? [])
          for (const pr of byBranch.get(`${repository}|${ref}`)?.slice(0, 1) ?? [])
            for (const sha of p.shas ?? []) {
              const k = carriedKey({ repository, sha });
              if (!byCommit.has(k)) byCommit.set(k, pr);
            }
  }

  for (const [key, set] of others) {
    const { repository } = wanted.get(key)!;
    const own = byCommit.get(key);
    const pullRequests = new Map<number, CarriedChange>();
    const commits: CarriedChange[] = [];
    for (const sha of [...set].sort()) {
      const pr = byCommit.get(carriedKey({ repository, sha }));
      if (!pr) commits.push({ sha, pullRequest: null });
      else if (pr.number !== own?.number) {
        const seen = pullRequests.get(pr.number);
        if (!seen || sha === pr.merge)
          pullRequests.set(pr.number, {
            sha,
            pullRequest: { repository: pr.repository, number: pr.number },
          });
      }
    }
    const list = [
      ...[...pullRequests.values()].sort((a, b) => b.pullRequest!.number - a.pullRequest!.number),
      ...commits,
    ];
    if (list.length > 0) out.set(key, list);
  }
  return out;
}
