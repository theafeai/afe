# Event query API

HTTP API for asking Afe what happened recently across your delivery tools
(AFE-14). Code: `apps/server/src/api/events.ts` (routes),
`packages/db/src/event-query.ts` (SQL), `packages/core/src/event-filter.ts`
(filter semantics).

Afe keeps events for a retention window (`AFE_EVENT_RETENTION_DAYS`, default
30 days, at most 60; [ADR 0008](decisions/0008-open-source-scope-without-audit-log.md)).
Older events are not returned because they are deleted. There is no export or
audit-verification endpoint.

## Authentication

Every `/api/*` route requires authentication ([ADR 0006](decisions/0006-api-authentication.md));
webhooks (`/webhooks/*`, signature-verified), `/healthz` and the static UI are
public. The tenant is always the authenticated principal's (OSS: `default`),
never a request parameter.

- **API clients:** `Authorization: Bearer <token>` with `AFE_ADMIN_TOKEN`
  (full access) or `AFE_VIEWER_TOKEN` (read-only).

  ```sh
  curl -H "Authorization: Bearer $AFE_ADMIN_TOKEN" http://127.0.0.1:8080/api/events
  ```

- **Web UI:** `POST /api/session` with `{"token": "..."}` sets an HttpOnly
  session cookie (`afe_session`, `Path=/api`, `SameSite=Lax`, `Secure` with an
  https `AFE_PUBLIC_URL`, default lifetime 12 h) and a readable `afe_csrf`
  cookie. Mutating requests made with the session cookie must send
  `X-Afe-CSRF: <afe_csrf value>`. `GET /api/session` returns the principal,
  `DELETE /api/session` logs out.
- Mutating requests with an `Origin` header must come from Afe's own origin.

| Endpoint                                                                                      | Role   | Purpose                                                                                                                                                        |
| --------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/session`, `DELETE /api/session`                                                    | public | Log in with a token / log out                                                                                                                                  |
| `GET /api/session`                                                                            | viewer | Who am I                                                                                                                                                       |
| `GET /api/login/github/available`, `POST /api/login/github`, `GET /api/login/github/callback` | public | Sign in with GitHub (off by default; [user management](user-management.md#sign-in-with-github)); start and callback: 20 per client address per 15 minutes each |
| `GET`/`PUT /api/admin/github-sign-in`                                                         | admin  | Sign in with GitHub settings; per administrator 60 reads and 20 writes a minute, then 429 `rate_limited`                                                       |
| `GET` events, deployments, connections, health                                                | viewer | Read                                                                                                                                                           |
| Create/test/disconnect connections, Vercel project selection (incl. listing)                  | admin  | Change connections                                                                                                                                             |
| GitHub install, setup callback, App manifest flow; Vercel install and OAuth callback          | admin  | Install flows                                                                                                                                                  |

Errors: `401 {"error":"unauthorized"}` without valid credentials (a browser
navigation is redirected to `/login?next=...` instead), `403
{"error":"forbidden"}` for a missing role or a cross-origin request, `403
{"error":"csrf_failed"}` for a missing/wrong CSRF token. Another tenant's
resources answer `404`.

Tool actions (`/api/actions/{vercel,terraform,github,argocd}/*`) run with the
person's own linked tool account ([ADR 0020](decisions/0020-access-through-own-tool-login.md)). When none is linked yet they answer
`403 {"error":"forbidden","reason":"tool_not_linked","tool":"vercel","message":...}`;
a shared credential (the administrator password or viewer token), which cannot
hold a personal account, gets `"reason":"named_user_required"`. The UI shows
both as a "link your account" state. Every other `403` (Source access disabled,
source RBAC, token scopes) has no `reason` and is a real permission error.

## Endpoints

| Method and path                                       | Purpose                                                                                        |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET /api/events`                                     | Filtered, paginated event list, each with provenance                                           |
| `GET /api/events/:id`                                 | One event: full canonical event, provenance, raw payload                                       |
| `GET /api/events/:id/raw`                             | The raw source payload bytes (download, for debugging)                                         |
| `GET /api/deployments`                                | "Who deployed what to where, and when" view across tools                                       |
| `GET /api/activity`                                   | One feed of everything, rolled up per activity, drift and gaps inline (see [below](#activity)) |
| `/api/mapping/...`                                    | Environment and service mapping (see [below](#environment-and-service-mapping))                |
| `GET /api/containment`                                | Is commit X included in what is live, per environment (see [below](#commit-containment))       |
| `GET /api/environments/state`                         | What is live where: service × environment matrix (see [below](#environments-and-journeys))     |
| `GET /api/environments/:service/:environment/history` | Placements of one matrix cell over time, with their causes                                     |
| `GET /api/journeys`                                   | Where a commit went: change → CI → artifact → config → deploy → runtime                        |
| `GET /api/events/:id/links`                           | Events related to one event, with typed evidence and confidence                                |
| `/api/drift/...`                                      | Drift and untracked deploy findings, settings (see [below](#drift-findings))                   |
| `/api/setup`                                          | Inferred setup and admin overrides (see [below](#setup-inferred-environments-and-overrides))   |
| `GET /api/me`, `GET /api/me/changes`                  | Who am I to Afe; my changes and where each has got to (see [below](#my-changes))               |

Errors: `400 {"error":"bad_request","message":...}` for invalid parameters
(including unknown parameters: a typo never silently widens a query),
`404 {"error":"not_found"}`.

## Filters

Shared by `/api/events`, `/api/deployments` and `/api/activity`. List
parameters can be repeated or comma-separated (`source=github,vercel`, at most
50 values). Values of one parameter are OR-ed; different parameters are
AND-ed.

| Parameter                                                         | Matches                                                                                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `source`                                                          | `source` (`github`, `vercel`, `argocd`, `afe`, ...)                                                                      |
| `tool`                                                            | the [display tool](#display-tool) (`github`, `github_actions`, `argocd`, `vercel`, `terraform`, `afe`), case-insensitive |
| `action`                                                          | exact action, or a prefix written `deployment.*`, `argocd.sync.*`                                                        |
| `actor`                                                           | id, or login (case-insensitive), of the actor **or** its `onBehalfOf` **or** `triggeredBy`                               |
| `actorId`, `actorLogin`                                           | the primary actor only (`actorLogin` case-insensitive)                                                                   |
| `actorType`                                                       | `user`, `bot`, `token`, `system`, `unknown`                                                                              |
| `targetType`, `targetId`, `targetName`                            | `target.type` / `.id` / `.name`                                                                                          |
| `environment`                                                     | `target.environment` or `correlation.environments`, case-insensitive                                                     |
| `repository`                                                      | `target.repository` (case-insensitive) or `correlation.repositories`; `acme/api`, URLs and `host/owner/name` all work    |
| `project`, `application`, `cluster`, `namespace`                  | the target field                                                                                                         |
| `ref`                                                             | `target.ref` or `correlation.refs`; `main` also matches `refs/heads/main` and `refs/tags/main`                           |
| `trigger` (`triggerType`)                                         | `trigger.type` (`push`, `manual`, `auto_sync`, `promotion`, ...)                                                         |
| `outcome`                                                         | `succeeded`, `failed`, `pending`, ...                                                                                    |
| `method` (`observationMethod`)                                    | provenance: `webhook`, `poll`, `reconciliation`, `backfill`, `stream`, `internal`                                        |
| `connectionId`, `sourceEventId`                                   | exact                                                                                                                    |
| `commitSha` (`commit`)                                            | full SHA exactly, or 7–39 hex characters as a prefix                                                                     |
| `imageRef`, `imageDigest`, `deploymentId`, `runId`, `pullRequest` | correlation keys (see [event model](event-model.md#correlation-keys))                                                    |
| `from` (`occurredFrom`), `to` (`occurredTo`)                      | `occurredAt` in `[from, to)`; ISO 8601 with offset                                                                       |
| `recordedFrom`, `recordedTo`                                      | `recordedAt` in `[from, to)`                                                                                             |
| `seqFrom`, `seqTo`                                                | per-tenant storage order (`seq`), inclusive                                                                              |

The pure function `eventMatchesFilter` in `@afe/core` is the reference
definition; the SQL selects exactly the same events (tested).

## Pagination

`GET /api/events` and `/api/deployments` take `order=desc|asc` (by
`occurredAt`, ties by `seq`; default `desc`), `limit` (1–500, default 100) and
`cursor`. Responses:

```json
{ "items": [...], "nextCursor": "eyJ2IjoxLC...", "snapshotSeq": 1234 }
```

Pass `nextCursor` back unchanged with the **same filters and order** to get
the next page; `null` means the end. The cursor is opaque (base64url JSON of
the last `(occurredAt, seq)`, the snapshot seq and a fingerprint of the
query); a cursor from a different query, or a malformed one, is rejected with 400. Changing a cursor cannot widen access: tenant and filters always come
from the request.

Stability: the first page pins the traversal to the tenant's latest `seq` at
that moment (`snapshotSeq`). Later pages only show events with
`seq <= snapshotSeq`, so events stored while you page — including late
arrivals with an older `occurredAt` found by reconciliation — never shift,
duplicate or skip rows. Start a new traversal (no cursor) to see them. Events
the retention purge deletes while you page simply do not appear on later
pages.

## Items and provenance

Each list item is `{ "event": <canonical event>, "tool": "<display tool>", "provenance": {...} }`.
The `event` is exactly the stored canonical event (see
[event-model.md](event-model.md)); `tool` is derived from it when it is read
(see [Display tool](#display-tool)).

```json
"provenance": {
  "source": "github",
  "sourceEventId": "deployment:1234567:status:987",
  "method": "reconciliation",
  "discoveredByReconciliation": true,
  "deliveryId": null,
  "jobId": "…",
  "connectionId": "conn_gh_1",
  "observedAt": "2026-10-01T10:00:05.000Z",
  "recordedAt": "2026-10-01T10:00:05.120Z"
}
```

## `GET /api/events/:id`

```json
{
  "event": { ... },
  "tool": "github_actions",
  "provenance": { ... },
  "rawPayload": {
    "id": "…", "sha256": "…", "contentType": "application/json", "sizeBytes": 2048,
    "receivedAt": "…", "url": "/api/events/<id>/raw"
  }
}
```

`rawPayload` is null for events Afe produced itself (observation gaps,
alerts).

## `GET /api/events/:id/raw`

Returns the raw payload bytes exactly as stored. Connectors strip secrets and
everything listed in [data-inventory.md](security/data-inventory.md) before
storing, so nothing secret is held here. The payload is a debugging aid and
is deleted together with its event. The response is always a download that a browser
will not render: `Content-Type` is the stored type only for
`application/json` / `text/plain` (otherwise `application/octet-stream`),
with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`
and a sandboxing CSP. Headers `X-Afe-Raw-Sha256` and
`X-Afe-Original-Content-Type` carry the stored digest and type.

## `GET /api/deployments`

The same filters and pagination, restricted (unless `action` is given) to the
deployment family across tools: `deployment.created`, `.status_updated`,
`.promoted`, `.rolled_back`, `.cancelled` and `argocd.sync.*`. Each item:

```json
{
  "eventId": "…", "seq": 17, "when": "2026-10-01T10:03:00.000Z",
  "source": "vercel", "tool": "vercel", "action": "deployment.promoted", "outcome": "succeeded",
  "who":  { "type": "user", "id": "u_9", "login": "alice", "name": null, "onBehalfOf": null, "triggeredBy": null },
  "what": { "commitShas": ["…"], "refs": ["refs/heads/main"], "imageRefs": [], "imageDigests": [], "deploymentIds": ["vercel:dpl_1"] },
  "where": { "environment": "production", "targetType": "project", "targetId": "prj_1", "project": "web", "application": null, "cluster": null, ... },
  "how": { "type": "promotion" },
  "provenance": { "method": "reconciliation", ... },
  "placement": {
    "service": { "id": "web", "name": "Web" },
    "environment": { "id": "production", "name": "Production", "kind": "production", "order": 10 },
    "confidence": "configured", "matchedRuleIds": ["…", "…"], "unmapped": []
  }
}
```

`placement` (AFE-19) is resolved with the tenant's current
[environment and service mapping](environment-mapping.md) when the page is
read; it is not part of the event and changes when the mapping changes. A
dimension no rule assigns is `null` and listed in `unmapped`; `confidence` is
`configured`, `default` (a built-in rule decided), `partial` or `unmapped`.

### Examples: who deployed what to where, and when

```sh
# Everything that reached production last week, oldest first (within the retention window)
curl "$AFE/api/deployments?environment=production&from=2026-10-19T00:00:00Z&to=2026-10-26T00:00:00Z&order=asc"

# Successful deployments by alice (as actor, on-behalf-of or triggering user)
curl "$AFE/api/deployments?actor=alice&outcome=succeeded"

# Where did commit 4f2c9b8 go?
curl "$AFE/api/deployments?commitSha=4f2c9b8"

# ArgoCD syncs of the payments application that were not automated
curl "$AFE/api/deployments?source=argocd&application=payments&trigger=manual,api,cli"

# Deployments Afe only learned about through reconciliation (missed webhooks)
curl "$AFE/api/events?action=deployment.*&method=reconciliation"
```

## Display tool

GitHub Actions is its own tool inside GitHub (ADR 0021 decision 1). Every event
the API returns carries `tool`, derived from the event when it is read (stored
events never change; `displayToolOf` in `@afe/core` is the reference, and the
SQL behind `tool=` selects exactly the same events):

| Events                                                                                                   | `tool`           |
| -------------------------------------------------------------------------------------------------------- | ---------------- |
| GitHub `workflow_run.*`, `workflow_job.*`, `repository_dispatch.*`                                       | `github_actions` |
| GitHub `deployment.review_*`, `deployment.protection_rule_requested`                                     | `github_actions` |
| GitHub deployments created by a workflow (linked run, the `github-actions` app or `github-actions[bot]`) | `github_actions` |
| GitHub deployments created by another tool's GitHub App (`vercel`, `terraform-cloud`)                    | that tool        |
| Everything else from GitHub (pushes, refs, pull requests, releases, packages, other deployments)         | `github`         |
| Other sources                                                                                            | the source       |

Journeys, environment history and event links carry `tool` on each event
summary and placement as well.

## Activity

`GET /api/activity` is one newest-first feed of everything Afe observed, in
place of the separate events and deployments views (AFE-104). It accepts every
[filter](#filters) (including `tool=`), `limit` (1–500, default 100) and
`cursor`, plus:

| Parameter | Meaning                                                                                                                                                                          |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`    | Repeatable presets: `changes`, `runs`, `deployments`, `approvals`, `drift`, `gaps`, `actions`. Absent: every kind.                                                               |
| `me=true` | Only "my changes": GitHub events whose actor or triggering user is your linked numeric GitHub id, or pull requests you authored. Nothing when your GitHub account is not linked. |

Kinds (by action; each event has exactly one):

| Kind          | Actions                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| `changes`     | `ref.*`, `pull_request.*`, `release.*`                                                                        |
| `runs`        | `workflow_run.*`, `workflow_job.*`, `repository_dispatch.*`, `artifact.*`, `terraform.plan.*`                 |
| `approvals`   | `deployment.review_requested`, `.review_approved`, `.review_rejected`, `deployment.protection_rule_requested` |
| `deployments` | the [deployments](#get-apideployments) actions, `terraform.apply.*`, `terraform.destroy.*`                    |
| `drift`       | `drift.finding.*`                                                                                             |
| `gaps`        | `observation_gap.*`                                                                                           |
| `actions`     | everything else (configuration and connection changes, Argo CD application changes, deleted deployments, …)   |

The feed is always newest first: `order=asc` is rejected.

```json
{
  "items": [
    {
      "id": "<event id>",
      "activityId": "act_3f1c…",
      "kind": "deployments",
      "tool": "github_actions",
      "action": "deployment.status_updated",
      "title": "Payments deployed to prod-us",
      "outcome": "succeeded",
      "occurredAt": "…",
      "firstAt": "…",
      "transitions": 3,
      "earlierUpdates": 0,
      "actor": { "id": "123456", "name": "samt", "kind": "user" },
      "placement": { "service": "Payments", "environment": "prod-us", "productionLike": true },
      "changes": [{ "repository": "acme/payments", "sha": "7f3c…", "number": 4211, "title": null }],
      "drift": null,
      "gap": null,
      "url": "https://…"
    }
  ],
  "nextCursor": "…",
  "snapshotSeq": 1234
}
```

- **Rollup.** An activity is one source object: a workflow run (all attempts,
  with its jobs), a GitHub or Vercel deployment and its statuses, a review
  request and its decision, a pull request, an Argo CD sync operation, a
  Terraform operation, a drift finding or an observation gap. Its transitions on
  one page collapse into one item at the newest of them; `transitions` counts
  them, `firstAt` is the earliest transition known (this page and later ones),
  `earlierUpdates` counts its transitions on later pages. An activity already
  shown on an earlier page of the same traversal is not repeated, so a page can
  hold fewer than `limit` items while `nextCursor` is not null. Pushes and other
  events that are not part of a larger object are their own activity. Rollup
  only ever counts events you can see that match the same filters.
- **`title`** is plain text built from names the tools report. Render it as
  text, never as markup. Environments appear under their display name (configured
  or inferred), else as the tool spelled them; filtering by environment ignores case.
- **`placement`**: service and environment names from the
  [mapping](environment-mapping.md), with `productionLike`; drift findings use
  the finding's placement; `null` when nothing is mapped (and for gaps).
- **`changes`** (deployments only, up to 20): what the deployment carried. First
  the commits the tool reported, each with the pull request whose merge commit it
  is when Afe saw that merge. Then the rest of the batch: the other changes of the
  push that commit was the head of, pull requests first, then commits no merged
  pull request explains. Branch commits of a listed pull request are folded into it
  when Afe saw the branch's pushes. Only pushes and pull requests you can see, in
  the deployment's own repository, are used. Commits of earlier pushes that were
  not deployed on their own are not listed. `title` is `null`: pull request titles and commit
  subjects are not stored.
- **`drift`**: `{ severity: "warn" | "bad", summary }` for drift items
  (`high` and `critical` findings are `bad`), otherwise `null`.
- **`gap`**: `{ connection, connectionName, since, until }` for observation
  gaps (`connection` is the connection id, `connectionName` its display name or
  `null` when unknown, `until` is `null` while the gap is open), otherwise
  `null`.
- **`url`**: the tool's own `https` link for the item, when known; for a drift
  item, the path of Afe's finding page (`/drift/<finding id>`).

**Access.** A managed user sees tool events through their own tool access
(ADR 0020). Drift items are shown only when every evidence event of the finding
is visible to them (as `GET /api/drift/findings`); gap items only when they can
see at least one event that connection observed from that tool.

## Commit containment

`GET /api/containment?repository=<owner/name>&commit=<sha>` (viewer, AFE-22):
for every environment where the GitHub repository is live (latest successful
deployment, promotion, rollback or ArgoCD sync within the retention window),
is `commit` included in the live commit? Details, permissions and limits:
[containment.md](containment.md).

- `repository`: `owner/name`, `github.com/owner/name` or a GitHub URL.
- `commit`: 7 to 64 hex characters (a full SHA is best).

```json
{
  "repository": "acme/web",
  "commit": "4f2c9b8…",
  "checkedAt": "2026-10-27T10:00:00.000Z",
  "partial": false,
  "notes": ["placements since 2026-09-27T10:00:00.000Z (retention window) were considered"],
  "environments": [
    {
      "environment": "Production",
      "environmentId": "production",
      "source": "github",
      "liveCommit": "9d1e…",
      "liveSince": "2026-10-26T09:12:00.000Z",
      "contained": true,
      "reasonCode": "ancestor",
      "reason": "the live commit is 3 commit(s) ahead and includes this commit",
      "evidence": ["<event id>", "<event id>"],
      "comparison": { "status": "ahead", "aheadBy": 3, "behindBy": 0, "mergeBaseSha": "4f2c…" },
      "cached": false
    }
  ]
}
```

- `contained`: `true`, `false` or `"unknown"`; `reasonCode`/`reason` say why
  (e.g. `missing_permission`, `commit_not_found`, `rate_limited` with
  `retryAfter`, `timeout`, `not_checked_limit`).
- `environment` is the mapped environment name ([mapping](environment-mapping.md)),
  else the tool's own name; `environmentId` is null when unmapped.
- `evidence`: ids of the placement events (newest first) behind `liveCommit`
  and `liveSince`.
- `partial: true` when the request did not check everything (time budget,
  environment limit, rate limit) or not all placements were read; `notes`
  explain.
- `404 {"error":"not_found"}` when the tenant has neither recent placements
  of the repository nor a GitHub connection covering it (also for another
  tenant's repository). `400` for invalid parameters.

## My changes

The signed-in person's own pull requests and commits, and where each has got to
(AFE-103, viewer access, managed users allowed). Every read goes through the
caller's access rules (ADR 0020): a change, its title and its environments appear
only for repositories the caller can read. Responses are `no-store`.

### `GET /api/me`

```json
{
  "principal": { "id": "…", "name": "Sam Torres", "admin": false },
  "github": { "linked": true, "login": "samt", "id": 123456 },
  "tools": [{ "tool": "github", "linked": true }],
  "observedTools": [
    { "tool": "github", "state": "observing" },
    { "tool": "github_actions", "state": "observing" }
  ],
  "hints": [{ "code": "missing_pull_requests_permission", "message": "…" }]
}
```

- `github.id` is the numeric GitHub user id from the linked identity; changes are
  matched by it, never by login. `linked` is false until GitHub is linked in Profile.
- `tools`: the caller's tools in Source mode (administrators: GitHub only).
- `observedTools`: the tools for the colour legend and tool chips, as
  [display tools](#display-tool). `state` is `observing` while any of the tool's
  connections is active, otherwise `not_observing` (suspended, revoked, pending or
  disconnected). Administrators and viewers get every tool with a connection (a
  GitHub connection brings both `github` and `github_actions`). Managed users get
  only the tools of events they can see in the retention window, with the state of
  the connections those events came through, so a tool, repository or connection
  outside their access is never revealed. Connection names, ids and counts are never
  returned.
- `hints[].code`: `named_user_required` (no named Afe user, for example a viewer
  token), `github_not_linked`, `missing_pull_requests_permission` and
  `missing_contents_permission` (an active GitHub App installation lacks
  `pull_requests: read` or `contents: read`, so pull requests or pushes are not seen).

### `GET /api/me/changes`

Query: `state` (`open`, default, or `all`), `repository` (`owner/name`),
`reviewed` (`true` also lists changes the caller only reviewed, that is approved
or rejected a deployment of; pull request reviews are not observed yet), `limit` (1 to 100, default
25), `cursor`. Unknown parameters answer `400`.

What counts as the caller's, by numeric GitHub id (never the login): the same rule
as the Activity feed's "only mine": a GitHub event whose actor or triggering user
(`actor.triggeredBy`) is the caller, or a pull request event of a pull request they
authored (`data.author.id`). Each such event is attributed to the pull request or
commit it is about (pushes, runs and deployments they started, pull requests they
opened or merged). A commit is folded into its pull request when the pull request
names it (head or merge commit) or a run says it belongs to one. Without a linked
GitHub account the list is empty (an identity whose account was unlinked does not
count). Both endpoints use one definition of the rule (`isMyChange` in
`@afe/core`, `myChangeIdsSql` in `@afe/db`) and one resolver of who the caller
is, so My changes and "only mine" never disagree.

```json
{
  "items": [
    {
      "change": {
        "kind": "pr",
        "state": "merged",
        "repository": "acme/payments",
        "number": 4211,
        "sha": "7f3c9a1…",
        "title": "Retry card authorisation once on 502",
        "author": { "login": "samt", "id": 123456 },
        "openedAt": "2026-11-24T09:12:00.000Z",
        "mergedAt": "2026-11-24T10:01:00.000Z",
        "url": "https://github.com/acme/payments/pull/4211"
      },
      "reach": {
        "latest": {
          "state": "waiting",
          "environment": "Production",
          "on": { "kind": "team", "name": "release-managers" },
          "since": "2026-11-24T10:20:00.000Z"
        },
        "checks": { "state": "passed", "at": "…", "tool": "github_actions" },
        "environments": [
          {
            "id": "staging",
            "name": "Staging",
            "productionLike": false,
            "state": "reached",
            "at": "…",
            "tool": "github_actions",
            "current": true
          },
          {
            "id": "production",
            "name": "Production",
            "productionLike": true,
            "state": "waiting",
            "at": "…",
            "tool": "github_actions",
            "current": false
          }
        ],
        "shipped": false
      },
      "actions": [
        {
          "id": "github.review_deployment",
          "label": "Review pending deployments",
          "allowed": false,
          "reason": "GitHub doesn't list you as a reviewer for Production.",
          "target": { "kind": "run", "eventId": "…", "connectionId": "…" }
        }
      ]
    }
  ],
  "nextCursor": null,
  "snapshotSeq": 81234
}
```

- `change.kind`: `pr` or `commit`. `change.state` (pull requests): `open`, `draft`,
  `merged` or `closed`, from the stored pull request events (`draft` only for events
  stored since AFE-103); `null` for commits or when not observed. `sha` is the merge commit of a merged pull
  request, else its newest head; `title` is the PR title or the commit's subject
  line (first line, at most 200 characters, control, bidi and zero-width characters
  removed), or `null` when not observed. Render it as plain text.
- `reach.environments[]`: the organisation's own environments that appear in the
  caller's view, in the organisation's order (mapping and inferred setup, ADR 0019),
  then unmapped tool environments of this repository. `state`: `reached` (a
  placement of this change, of a commit that carried it on (merge commit, the head
  of a batch), or a live commit that contains it, see
  [containment](containment.md#managed-users-afe-99)), `deploying`, `waiting` (an
  approval the tool records), `failed`, `not_yet` (the repository deploys there,
  this change has not) or `not_deployed_here` (the repository does not deploy
  there). `current`: still live there.
  `name` is the configured or inferred name, else the tool's own spelling.
- `reach.shipped`: `reached` in every production-like environment the change is
  expected in. An environment is expected unless it is `not_deployed_here` or a
  short-lived preview. When no production-like environment is expected, every
  expected one must be `reached`; when none is expected, `false`. Always `false` for
  a closed, unmerged pull request.
- `reach.latest.state`: `waiting` when an approval is open, otherwise the newest of
  `deployed`, `deploying`, `failed`, `building`, `built`; `not_started` when nothing
  is seen. `on.kind`: `person`, `team`, `tool` or `unknown`.
- `reach.checks.state`: workflow runs of the change's own commits, latest attempt of
  each: `running`, `failed`, `passed` or `none`.
- `actions[]`: catalog operations (`github.rerun_failed`,
  `github.review_deployment`). `target: {kind, eventId, connectionId}` is what the
  existing prepare/confirm endpoints take: `kind` is `run` for both (reviewing a
  pending deployment is an operation on its workflow run), `eventId` the run's
  event, `connectionId` the GitHub connection that observed it. `allowed` is a prediction from the
  caller's link, Afe policy and the reviewers GitHub listed; the action endpoints
  check live with GitHub.
- `state=open` leaves out closed, unmerged pull requests, and changes with no checks
  running or failing that have shipped (`reach.shipped`) or whose repository deploys
  nowhere but previews. An open pull request is always listed.
- Ordering: newest activity first. `cursor` continues the same query (same
  parameters and access) pinned to `snapshotSeq`; a cursor from another query
  answers `400`. At most 200 changes are evaluated per request; `nextCursor`
  continues from there.
- Containment comparisons: at most 3 per change and 20 per request, 3 s each,
  cached.

## Environments and journeys

Correlation (AFE-20, viewer access, tenant of the caller). How it works, the
confidence model and the measurements: [correlation.md](correlation.md).
Every response has `window`: `{from, to, events, asOfSeq, stale, truncated,
computedAt}`: the retention window the answer is computed from, the newest
event `seq` it reflects, and whether newer events are not reflected yet
(recompute is throttled for busy tenants). Unknown query parameters answer
`400`. Confidence is one of `certain`, `strong`, `probable`, `weak`, always
shown with its evidence (`via`, `evidence[]`, `notes`).

### `GET /api/environments/state`

The environment matrix. Query: `service`, `environment` (an id, or
`_unmapped`), `source` (`github`, `argocd`, `vercel`), `targets` (targets per
cell, 1–100, default 20).

```json
{
  "asOf": "2026-10-27T10:00:00.000Z",
  "window": { "from": "2026-09-27T10:00:00.000Z", "asOfSeq": 4182, "stale": false, "...": "..." },
  "services": [
    { "id": "shop-api", "name": "Shop API", "unmapped": false },
    { "id": "_unmapped", "name": "Unmapped", "unmapped": true }
  ],
  "environments": [
    {
      "id": "production",
      "name": "Production",
      "kind": "production",
      "order": 10,
      "productionLike": true,
      "unmapped": false
    }
  ],
  "cells": [
    {
      "service": "shop-api",
      "environment": "staging",
      "unmapped": false,
      "status": "attributed",
      "confidence": "probable",
      "since": "2026-10-21T14:05:40.000Z",
      "contentSince": "2026-10-21T14:05:40.000Z",
      "consistent": true,
      "gap": { "flagged": false, "evidenceInGap": false, "possiblyStale": false },
      "live": {
        "targetKey": "argocd:argocd/shop-api-staging",
        "label": "shop-api-staging",
        "eventId": "…",
        "at": "2026-10-21T14:05:40.000Z",
        "source": "argocd",
        "action": "argocd.sync.succeeded",
        "kind": "deploy",
        "how": "auto_sync",
        "actor": null,
        "deploymentIds": ["argocd:argocd/shop-api-staging:12"],
        "deploymentUrls": [],
        "configRevision": { "repository": "github.com/acme/shop-deploy", "commitSha": "…" },
        "images": [
          {
            "ref": "ghcr.io/acme/shop-api:4f2c9b8",
            "builds": [
              {
                "eventId": "…",
                "commitSha": "…",
                "repository": "github.com/acme/shop",
                "confidence": "probable"
              }
            ]
          }
        ],
        "commits": [
          {
            "repository": "github.com/acme/shop",
            "commitSha": "…",
            "confidence": "probable",
            "via": "ghcr.io/acme/shop-api:4f2c9b8 built by … (tag match)"
          }
        ],
        "attribution": { "status": "attributed", "confidence": "probable" },
        "notes": [],
        "evidenceEventIds": ["…"],
        "gaps": []
      },
      "targets": [
        {
          "key": "argocd:argocd/shop-api-staging",
          "source": "argocd",
          "label": "shop-api-staging",
          "toolEnvironment": "staging",
          "mapping": {
            "confidence": "default",
            "matchedRuleIds": ["…", "builtin:…"]
          },
          "current": { "...": "placement as in live" },
          "since": "…",
          "contentSince": "…",
          "history": {
            "placements": 2,
            "byKind": { "deploy": 2 },
            "previous": { "eventId": "…", "at": "…", "kind": "deploy", "commits": ["…"] }
          }
        }
      ],
      "targetsOmitted": 0,
      "historyUrl": "/api/environments/shop-api/staging/history"
    }
  ]
}
```

- Rows/columns are the tenant's services and environments (all of them, in
  mapping order) plus `_unmapped` when a target is not mapped. Only cells
  with placements are listed.
- `status`: `attributed`, `ambiguous` (several candidate commits, mutable
  tag), `guess` (no Git metadata, weak time-proximity guess), `unknown`
  (nothing traces to a commit, e.g. a manually overridden image).
- `kind`: `deploy`, `promotion`, `rollback`, `redeploy`, `manual`.
- `gaps[]` per placement: `{gapId, source, connectionId, startedAt, endedAt,
reason, relation, eventId}`, `relation` `evidence_in_gap` or
  `after_placement` (possibly stale).

### `GET /api/environments/:service/:environment/history`

Placements of one cell (all its targets), newest first. `:service` and
`:environment` are mapping ids or `_unmapped`; unknown ids answer `404`.
Query: `limit` (1–200, default 50), `cursor` (from `nextCursor`; bound to the
cell), `target` (one target key).

```json
{
  "service": { "id": "web", "name": "Web", "unmapped": false },
  "environment": {
    "id": "production",
    "name": "Production",
    "kind": "production",
    "order": 10,
    "unmapped": false
  },
  "targets": [
    {
      "key": "vercel:web:production",
      "source": "vercel",
      "label": "web",
      "toolEnvironment": "production",
      "currentEventId": "…",
      "placements": 7
    }
  ],
  "total": 8,
  "items": [
    {
      "target": { "key": "vercel:web:production", "source": "vercel", "label": "web" },
      "current": false,
      "change": "new_content",
      "previousEventId": "…",
      "placement": { "kind": "rollback", "...": "as in the matrix" },
      "event": {
        "id": "…",
        "source": "vercel",
        "action": "deployment.rolled_back",
        "at": "…",
        "outcome": "succeeded",
        "actor": "alice",
        "trigger": "rollback",
        "target": { "type": "project", "id": "prj_…", "label": "web" },
        "url": "/api/events/…"
      },
      "causes": [
        {
          "event": { "...": "…" },
          "stage": "deploy",
          "confidence": "certain",
          "evidence": [{ "kind": "same_deployment", "key": "deployment:vercel:dpl_…" }]
        }
      ]
    }
  ],
  "nextCursor": "…"
}
```

`change`: `first`, `new_content` or `same_content` (a restart/redeploy of the
same commits and images). `causes`: up to 8 linked earlier events that are
changes, config edits, artifacts or the same deployment (e.g. the PR that
bumped the GitOps repository, the deployment a rollback made live again).

### `GET /api/journeys?repository=&commit=`

The journey of one commit. `repository`: `owner/name`, `host/owner/name` or a
URL; `commit`: 7–64 hex characters (a prefix must be unique within the
repository in the window, else `400` with `candidates`). Optional:
`include=containment`, `maxSteps` (1–2000, default 300). `404` when no event
in the window carries the commit in that repository.

```json
{
  "window": { "...": "…" },
  "journey": {
    "id": "github.com/acme/shop@…",
    "repository": "github.com/acme/shop",
    "commitSha": "…",
    "ref": "refs/heads/main",
    "startedAt": "…",
    "root": { "id": "…", "action": "ref.pushed", "...": "…" },
    "stages": [
      { "stage": "change", "steps": ["<event id>"] },
      { "stage": "ci", "steps": ["…"] }
    ],
    "steps": [
      {
        "eventId": "…",
        "stage": "artifact",
        "confidence": "certain",
        "reachedFrom": "…",
        "via": [{ "kind": "same_run", "confidence": "certain", "key": "run:github:…" }],
        "event": { "...": "…" }
      }
    ],
    "edges": [
      {
        "from": "…",
        "to": "…",
        "confidence": "probable",
        "evidence": [
          {
            "kind": "same_image_tag",
            "confidence": "probable",
            "key": "image:ghcr.io/acme/shop-api:4f2c9b8"
          }
        ]
      }
    ],
    "environments": [
      {
        "environmentKey": "argocd:argocd/shop-api-production",
        "placementEventId": "…",
        "at": "…",
        "confidence": "strong",
        "current": false,
        "via": "attribution",
        "target": {
          "key": "argocd:argocd/shop-api-production",
          "source": "argocd",
          "label": "shop-api-production"
        },
        "service": "shop-api",
        "environment": "production",
        "event": { "...": "…" }
      }
    ],
    "excluded": [
      {
        "eventId": "…",
        "reason": "deployed images do not trace to this commit (e.g. image overridden outside Git)",
        "event": { "...": "…" }
      }
    ],
    "continuesAs": [
      {
        "journeyId": "github.com/acme/web@…",
        "repository": "github.com/acme/web",
        "commitSha": "…",
        "relation": "merged_as",
        "eventId": "…"
      }
    ],
    "conflicts": [],
    "gaps": [],
    "truncated": false,
    "containment": null
  }
}
```

- `stages` are in flow order (`change`, `ci`, `artifact`, `config`,
  `deploy`, `runtime`, `other`), only those with steps.
- `environments[].via`: `attribution`, `config_revision` (the GitOps revision
  synced), `reached` (unattributed placement reached through links) or
  `containment`.
- `continuesAs[].relation`: `merged_as`, `included_in` (pushed together, the
  other commit is the head), `later_commit`.
- `include=containment`: checks (at most 5) whether the commit is included in
  the live commit of current placements of the same repository
  ([commit containment](#commit-containment)); `containment` then lists
  `{placementEventId, liveCommitSha, contained, reason, environmentKey}` and
  included ones appear in `environments` with `via: "containment"`. Without
  it `containment` is `null` and no GitHub call is made. For a locally managed
  user the comparison uses their own linked GitHub account and runs only for a
  repository their access lists; without a linked account it is `[]`
  ([containment.md](containment.md#managed-users-afe-99)).

### `GET /api/events/:id/links`

Events linked to one event, strongest first. Query: `limit` (1–200,
default 50).

```json
{
  "eventId": "…",
  "inWindow": true,
  "window": { "...": "…" },
  "total": 12,
  "links": [
    {
      "direction": "earlier",
      "confidence": "certain",
      "evidence": [
        { "kind": "same_deployment", "confidence": "certain", "key": "deployment:vercel:dpl_…" }
      ],
      "event": { "...": "…" }
    }
  ],
  "conflicts": [],
  "placement": null
}
```

`direction`: whether the other event is `earlier` or `later`. Hot keys (more
than 24 events share a commit, digest, tag, …) are linked as a chain plus
the first event, so an event in such a bucket lists its neighbours, not every
member (see [correlation.md](correlation.md#linking-core)). `placement` is
set when the event put something live (as in the matrix, plus its `target`
and whether it is `current`). `404` for unknown ids and other tenants'
events; `inWindow: false` for events without correlation keys.

## Drift findings

Drift and untracked deploy detection (AFE-26): placements whose content does
not trace to Git. How findings are derived, resolved, alerted and retained:
[drift.md](drift.md). Reads are viewer access, `PUT /api/drift/settings` is
admin; everything is scoped to the caller's tenant (another tenant's finding
id answers `404`). Reads first bring the findings up to date with the
correlation window (cheap when nothing changed). Unknown query parameters
answer `400`.

### `GET /api/drift/findings`

Most recently seen first. Filters (all optional): `status` (`open`,
`resolved`, `all`; default `all`), `type` and `severity` (comma-separated),
`service` and `environment` (mapping ids or `_unmapped`), `target` (a
correlation target key, e.g. `argocd:argocd/shop-api-production`), `limit`
(1–200, default 50), `cursor` (from `nextCursor`).

```json
{
  "evaluatedAt": "2026-10-27T10:00:00.000Z",
  "counts": { "open": 3, "resolved": 1 },
  "findings": [
    {
      "id": "…",
      "type": "manual_override",
      "severity": "high",
      "status": "open",
      "title": "Manual image override on shop-api-production",
      "explanation": "The ArgoCD Application's image/parameter overrides were changed outside Git (via cli by alice), pointing at ghcr.io/acme/shop-api:hotfix-1022. 1 sync ran the overridden content.",
      "target": {
        "key": "argocd:argocd/shop-api-production",
        "source": "argocd",
        "label": "shop-api-production",
        "toolEnvironment": "production"
      },
      "service": { "id": "shop-api", "name": "Shop API" },
      "environment": { "id": "production", "name": "Production" },
      "firstSeenAt": "…",
      "lastSeenAt": "…",
      "resolvedAt": null,
      "openingEventId": "…",
      "resolvedByEventId": null,
      "evidenceCount": 2,
      "url": "/api/drift/findings/…"
    }
  ],
  "nextCursor": null
}
```

`counts` are per status with the other filters applied. `type`:
`manual_override`, `untracked_deploy`, `unknown_image`,
`ambiguous_attribution`, `out_of_band_change` (open set: extra detectors may
add types). `severity`: `info`, `low`, `medium`, `high`, `critical`.
`service`/`environment` are `null` when unmapped.

### `GET /api/drift/findings/:id`

`{ "finding": { ... } }`: the summary fields plus

- `evidence[]`: `{eventId, role, at, summary, available, url}`. `role`:
  `override`, `placement`, `build`, `conflict`, `git_deploy`, `related`,
  `resolution`. `available: false` and `url: null` when the event was purged
  by retention (the summary is kept). `evidenceOmitted`: entries not listed.
- `eventsPurged`: how many referenced events are no longer stored.
- `latestEventId`, `details` (type-specific: images, override fields,
  commits, the Git deploy compared with…), `journeys[]`
  (`{repository, commitSha, url}` → `GET /api/journeys`).
- `alert`: `{enabled, typeAlertsNow, openedNotifiedAt, resolvedNotifiedAt}`.
- `detectedAt`, `updatedAt`.

### `GET /api/drift/summary`

Open findings for an environment matrix badge:

```json
{
  "evaluatedAt": "…",
  "open": 3,
  "cells": [
    {
      "service": "shop-api",
      "environment": "production",
      "open": 1,
      "maxSeverity": "high",
      "byType": { "manual_override": 1 }
    }
  ],
  "targets": [
    {
      "targetKey": "argocd:argocd/shop-api-production",
      "open": 1,
      "maxSeverity": "high",
      "byType": { "manual_override": 1 }
    }
  ]
}
```

`cells` use the same ids as `GET /api/environments/state` (`_unmapped` for
unmapped); `targets` match its `targets[].key`.

### `GET /api/drift/settings`, `PUT /api/drift/settings`

```json
{
  "types": [
    "manual_override",
    "untracked_deploy",
    "unknown_image",
    "ambiguous_attribution",
    "out_of_band_change"
  ],
  "severityLevels": ["info", "low", "medium", "high", "critical"],
  "defaults": { "manual_override": "high", "...": "…" },
  "alertTypes": ["manual_override", "untracked_deploy"],
  "alertTypesSource": "environment",
  "severityOverrides": {},
  "severities": { "manual_override": "high", "...": "…" },
  "updatedAt": null
}
```

`PUT` (admin) takes `{"alertTypes": [...] | null, "severities": {type: severity}}`
(both optional; `alertTypes: null` returns to `AFE_DRIFT_ALERTS`;
`severities` replaces the overrides). Invalid types or severities answer
`400`. Alerting applies to findings that open after the change; severities
apply at the next evaluation (the next read).

## Setup: inferred environments and overrides

Model and rules: [environment-mapping.md](environment-mapping.md#inferred-setup)
([ADR 0019](decisions/0019-inferred-environments-and-process.md): Afe infers, the
admin adjusts; inference never overwrites the admin).

### `GET /api/setup` (viewer)

```json
{
  "revision": 4,
  "computedAt": "2026-11-23T10:20:00.000Z",
  "environments": [
    {
      "id": "production",
      "origin": "inferred",
      "family": false,
      "kind": "production",
      "included": { "value": true, "origin": "none", "inferred": null },
      "name": { "value": "production", "origin": "inferred", "confidence": "certain",
                "reason": "GitHub reports this name", "evidence": [...], "inferred": {...} },
      "order": { "value": 20, "origin": "inferred", "confidence": "strong", ... },
      "productionLike": { "value": true, "origin": "inferred", "confidence": "certain", ... },
      "gating": { "value": "on_demand", "origin": "admin", "via": "override",
                  "setBy": { "id": "token:…", "name": "Priya" }, "setAt": "…",
                  "inferred": { "value": "approval", "confidence": "certain", "reason": "…", "evidence": [...] } },
      "batching": { "value": "each_change", ... },
      "cadence": { "value": { "medianSeconds": 7200, "p90Seconds": 9000, "deployments": 12 }, ... },
      "sources": [{ "field": "github.environment", "match": "exact", "pattern": "production" }],
      "firstInferredAt": "…"
    }
  ],
  "noticed": [
    { "id": "disagreement:production:gating", "kind": "disagreement", "environment": "production",
      "field": "gating", "current": {...}, "inferred": {...}, "actions": ["keep", "use_inferred"] }
  ],
  "fields": ["name", "order", "productionLike", "gating", "batching", "included"],
  "gatingValues": ["automatic", "approval", "on_demand", "per_change"],
  "batchingValues": ["each_change", "batches"]
}
```

Every field is `{value, origin, via?, confidence?, reason?, evidence?, setBy?,
setAt?, inferred}`: `origin` `inferred` (with confidence, reason and
evidence), `admin` (`via` `override` with who and when, or `mapping` for the
admin's environment row) or `none`. `inferred` is Afe's own guess, also when
an admin value wins ("Use Afe's guess"). Environments are in effective order;
ones the admin excluded are listed with `included.value: false`. `kind` is
legacy; read `productionLike`. Mapping environments (`GET /api/mapping`,
placements) carry `productionLike` too. An admin's first read of a tenant
never inferred queues a run; viewers' reads have no side effect (the
scheduled run covers them).

Locally managed users get a read-only view reduced to what they can see:

```json
{
  "readOnly": true, "revision": 0, "computedAt": "…",
  "environments": [
    { "id": "production", "origin": "inferred", "family": false, "kind": "production",
      "included": { "value": true, "origin": "none", "inferred": null },
      "name": { "value": "production", "origin": "inferred", "confidence": "certain", "inferred": null },
      "order": {...}, "productionLike": {...}, "gating": {...}, "batching": {...} }
  ],
  "noticed": [], "fields": [],
  "gatingValues": [...], "batchingValues": [...]
}
```

- Only included environments their own events are placed in (the most
  recent 1,000 permitted deployment events, as for `GET /api/mapping`).
- Per field only `value`, `origin`, `via` and `confidence`. No `reason`,
  `evidence`, `inferred` guess, `firstInferredAt`, `cadence` or `sources`:
  inference reads every repository in the tenant, so those carry counts,
  names and timing from repositories the user may not read.
- No `setBy`/`setAt` unless the caller is an admin (managed users are viewers,
  so never today); no `noticed`.
- `PATCH /api/setup` and `POST /api/setup/infer` stay `403` for them.

### `PATCH /api/setup` (admin)

```json
{
  "changes": [
    { "environment": "production", "field": "gating", "value": "approval" },
    { "environment": "staging", "field": "name", "clear": true },
    { "environment": "production", "field": "productionLike", "keep": true },
    { "environment": "previews", "field": "included", "value": false }
  ]
}
```

Each change gives exactly one of `value` (set an override; checked per
field), `clear` (remove it: back to Afe's guess) or `keep` (keep the current
value against Afe's current guess, which silences that disagreement until
the guess changes). 1 to 100 changes, one per environment and field, applied
atomically as one audited mapping change (`config.mapping.changed`, entity
`setup`). Answers the new setup (as `GET`) plus `revision`. Errors: `400`
(invalid value or field, `included` on an admin environment, `keep` without
a guess), `404` (unknown environment, including another tenant's).

### `POST /api/setup/infer` (admin)

Queues an inference run for the tenant now. `202 {"queued": true}`. Runs
start only from this call, an admin's first `GET /api/setup`, or the
scheduled job.

## Account email (optional SMTP)

All account-email responses use `Cache-Control: no-store`. Sender settings and
credentials are operator configuration; the API never returns SMTP passwords.

| Method | Path                         | Access | Behavior                                                                                                           |
| ------ | ---------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/account/email`         | public | Whether local email recovery is enabled.                                                                           |
| POST   | `/api/account/reset`         | public | `{email}`; always 202 for a syntactically accepted request regardless of account existence; rate limited.          |
| POST   | `/api/account/redeem`        | public | `{token}`; verifies an expiring single-use email link and returns a new credential once; invalid links return 400. |
| GET    | `/api/admin/email`           | admin  | Sender address and latest 20 delivery states/attempt counts.                                                       |
| POST   | `/api/admin/email/test`      | admin  | `{email}`; queue a test email, 202.                                                                                |
| POST   | `/api/admin/users/invite`    | admin  | `{username,email}`; create a user and queue an invitation, 201; no access credential in this response.             |
| POST   | `/api/admin/users/:id/email` | admin  | `{purpose:"invitation"                                                                                             | "reset"}`; invalidate older links and queue a new one, 202.    |
| PATCH  | `/api/admin/users/:id`       | admin  | In addition to the existing `{disabled}`, accepts `{email:string                                                   | null}`; changing email invalidates sessions and pending links. |

Public mutation routes enforce the same Origin check as session login. The link
contains a random 256-bit secret checked against a tenant-bound digest and is
consumed atomically with credential rotation. Public reset requests cannot
select a tenant; built-in local recovery is disabled for custom auth/tenant
providers. GET never consumes a link. SMTP-disabled installations retain manual
provisioning and return 503 for email actions. See [email setup](self-hosting/email.md).

## GitHub workflow progress and completed logs

Both routes require viewer access and current per-user permission to read the
event's primary GitHub repository/connection. Tenant comes from authentication.
The event must include an exact workflow run and attempt; Afe never guesses a
workflow from a SHA. Responses are `no-store`.

- `GET /api/events/:id/github-run`: `{run:{id,attempt,name,status,conclusion,url},
jobs:[{id,name,status,conclusion,startedAt,completedAt,steps:[{number,name,status,
conclusion,startedAt,completedAt}]}],partial,checkedAt,nextPollMs}`. `nextPollMs`
  is 5000 while active, null after completion. At most 500 jobs are returned;
  `partial` reports incomplete results. Metadata is cached for five seconds
  after current authorization checks.
- `GET /api/events/:id/github-run/jobs/:jobId/log`: `{jobId,attempt,text}`.
  Available after the exact workflow attempt completes; a job from another
  run/attempt is rejected. Both successful and failed workflows are supported.
  Log text is fetched from GitHub on demand with a 2 MiB limit and is not stored.
  Signed upstream URLs and credentials are never returned.

Errors include 404 for unauthorized/missing events, unmatched jobs or missing
source resources/logs; 409 for inactive connections or `logs_pending`; 403 for
missing GitHub permission; 429 for rate limits/concurrency; 413 for
`logs_too_large`; and 502 for upstream/download failures. A GitHub rate-limit
response includes `retryAfterMs` and `Retry-After`. Logs may be temporarily
unavailable after completion or permanently unavailable after expiry/deletion.
No custom runner, workflow changes or CLI subprocess is involved.

## Personal ArgoCD OIDC

- `GET /api/connections/argocd/:id/oidc` (admin): non-secret OIDC configuration,
  whether a client secret is configured, and the callback URI.
- `PUT /api/connections/argocd/:id/oidc` (admin): `{issuer,clientId,authMethod,
scopes,clientSecret?,caPem?}`. `authMethod` is `none`, `client_secret_basic` or
  `client_secret_post`. Allowed scopes: `openid` (required), `profile`, `email`,
  `groups`. Omitted secret keeps an existing secret for the same issuer/client;
  changing either requires an explicit secret. Discovery/configuration failures
  return 400. Saving changes the configuration revision and requires relinking.
- `DELETE /api/connections/argocd/:id/oidc` (admin): disables browser SSO and
  destroys its client secret. Existing SSO source grants are invalidated.
- `POST /api/profile/tools/argocd/login` (viewer, managed user browser session,
  CSRF): `{connectionId}` returns an authorization URL. Requires source or
  combined ArgoCD policy and an active configured connection.
- `GET /api/profile/tools/argocd/callback` (same authenticated viewer session):
  consumes the bound OAuth state, exchanges code with PKCE, validates the signed
  ID token and checks ArgoCD identity/application reads before saving the account.
  Success redirects to `/profile?linked=argocd`; replay/mismatch returns 400,
  source-policy denial 403, and provider/token/ArgoCD rejection 502.

The profile's ArgoCD tool entry includes `oidcConnections: [{id,name}]` only for
source-enabled users. The existing personal-token and unlink endpoints remain.
The operator must provision a compatible OIDC client; see
[ArgoCD SSO setup](self-hosting/argocd-sso.md).

## Opt-in GitHub delivery operations

See [GitHub operations API and setup](github-actions.md) for repository discovery,
resource views, strict preparation/confirmation schemas, request history/recovery
and scoped artifact/archived-log downloads under `/api/actions/github/`.
The original event run-controls endpoint remains compatible.

## Vercel delivery operations (AFE-58)

The `/api/actions/vercel` routes share scope, capabilities, strict prepared intent,
confirmation and receipts between UI and managed-user bearer-token agents. See
[Vercel operations](vercel-actions.md#agent-api) for endpoints, parameter schemas,
permission requirements and uncertain-outcome recovery. Collection credentials
remain read-only and cannot enable actions.

## Opt-in ArgoCD application operations

See [ArgoCD operations API and setup](argocd-actions.md) for application discovery,
source-scoped capabilities, strict prepare/execute schemas, explicit per-link consent,
minimized resource diffs and operational receipt history/recovery under
`/api/actions/argocd/`. Personal managed-user authentication is required; the
bootstrap observer token grants no application mutation authority.

## Terraform delivery operations

Named users with a verified personal Terraform account and Source policy use
`/api/actions/terraform/*` for shared UI/agent discovery, preparation, confirmed
execution and request recovery. See [Terraform API and capability matrix](terraform-actions.md#agent-and-ui-api)
for strict schemas, current-source authorization, state validation, duplicate
suppression, rate limits and uncertain outcomes. CLI reporter secrets grant no
operation authority.
