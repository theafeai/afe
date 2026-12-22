# Data inventory

- Status: Binding (AFE-5). New stored fields must be added here in the same PR
  (rule R8 in [`rules.md`](rules.md)).

Afe answers "who deployed what, to where, and when" for the recent past. It
stores what is needed to answer that, deliberately nothing more, and only for
a limited time (see "Retention and deletion").

## Optional GitHub action restrictions (AFE-77)

`user_tool_permissions.denied_grants` stores administrator-selected repository
identifiers and supported GitHub action names, scoped by tenant/user/tool. It
contains no credentials or source content and remains until the policy is changed
or the user is deleted. Existing custom grants and modes remain stored for administrator review, but
custom and combined policies are blocked in open source (ADR 0015).

## Transient GitHub workflow reads (AFE-52)

The workflow progress viewer holds sanitized run/job/step names, status, timing
and identifiers in a bounded five-second server memory cache (at most 200
snapshots). Completed job log text is proxied on demand in memory, at most 2 MiB
per request, and rendered as inert text. Log output and signed storage URLs are
never persisted or written to server logs; log text is not cached across
requests. API responses are `no-store`, and each request checks current tenant
and per-user resource access. GitHub remains the source of log retention and
secret masking. See [GitHub connector](../connectors/github.md#workflow-progress-and-job-logs-afe-52).

## What Afe stores

| Data                                     | Examples                                                                                                                                                                                                                                       | Table(s)                                              | Sensitivity                          |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------ |
| Tenants                                  | id, name                                                                                                                                                                                                                                       | `tenants`                                             | Low                                  |
| Canonical deployment events              | source, event type, time, target environment/app/project, commit SHA, ref, status, actor                                                                                                                                                       | `events`                                              | Confidential (business)              |
| Actor identity as reported by the source | GitHub login and numeric id, Vercel user id/username, ArgoCD username/SSO subject                                                                                                                                                              | `events`                                              | Personal data                        |
| Change titles (AFE-103)                  | PR title and the first line of a commit message (push head commit, workflow run head commit), at most 200 characters, control, bidi and zero-width characters removed; never commit bodies or trailers; whether a PR is a draft (`data.draft`) | `events` (`data.title`, `data.subject`, `data.draft`) | Confidential                         |
| Raw source payloads (debugging)          | webhook bodies and API responses for deployment-related resources                                                                                                                                                                              | `raw_payloads`                                        | Confidential; may hold personal data |
| Connection configuration                 | tool kind, ArgoCD server URL, GitHub installation id, Vercel team id, custom CA certificate; ArgoCD version, account name and read-only check result                                                                                           | connection tables (connectors)                        | Confidential                         |
| Encrypted credentials                    | ciphertext, wrapped data key, nonce, key id, kind, timestamps                                                                                                                                                                                  | `credentials`                                         | Secret (encrypted)                   |
| Webhook delivery ids                     | source, delivery id, received time, tenant id                                                                                                                                                                                                  | `webhook_deliveries`                                  | Low                                  |
| ArgoCD capture state (AFE-10)            | per app: uid, name, sync/health status, last operation start/phase, history ids, spec hashes, spec summary (repo, path, revision, destination, sync policy, image overrides), images; per connection: baseline time, resourceVersion           | `argocd_capture_cursors`, `argocd_application_states` | Confidential                         |
| ArgoCD agent state (AFE-28)              | per agent: last heartbeat and its counters, run id, last batch sequence, dropped count, waiting-for-snapshot state; staged batches (Application objects as the agent sent them, deleted once processed)                                        | `argocd_agents`, `argocd_agent_batches`               | Confidential                         |
| Operational state                        | polling cursors, connection health, observation gaps, job queue rows                                                                                                                                                                           | connector / pg-boss tables                            | Low                                  |
| Connection health and alerts (AFE-13)    | health state, timestamps, sanitised last error (no credentials), alert messages, outbox                                                                                                                                                        | `connection_health`, `alerts`, `health_outbox`        | Low                                  |
| Drift findings (AFE-26)                  | finding type, severity, target, mapped service/environment, explanation and evidence summaries (may name actors and images), alert delivery state; per-tenant drift settings                                                                   | `drift_findings`, `drift_settings`                    | Confidential; may hold personal data |
| Environment and service mapping (AFE-19) | admin-defined services, environments, rules and built-in switches; audit outbox                                                                                                                                                                | `mapping_*`                                           | Confidential                         |
| Inferred setup (ADR 0019)                | per environment and field: inferred value (name, order, production-like, gating, batching, cadence, environment names/patterns), confidence, reason, evidence (tool and environment names, counts, rule names only)                            | `inferred_setup`                                      | Confidential (business)              |
| Setup overrides (ADR 0019)               | per environment and field: the admin's value, `set_by` (recorded actor id, see below), `set_by_name` (display name), `set_at`, the inferred value kept against                                                                                 | `setup_overrides`                                     | Confidential; names a person         |
| Logs (stdout, not the DB)                | request method/path/status, delivery ids, error kinds                                                                                                                                                                                          | –                                                     | Low (redacted)                       |

Locally managed users see inferred setup and overrides only for environments
their own events reach, without reasons, evidence, cadence, raw tool values,
`set_by`/`set_by_name` or `set_at` (`GET /api/setup`, docs/api.md).

Raw payloads are stored as received, after removing the fields listed in "What
Afe deliberately does not store" when a source includes them; connectors list
the paths they strip and test it.

- GitHub (AFE-7): every non-null `email` member and `pull_request.body` are
  removed from webhook bodies; commit messages, deployment review comments and
  the caller-supplied `deployment.payload` / `repository_dispatch.client_payload`
  are kept in the raw payload only (never in `events.data`). Events hold commit
  SHAs mentioned in commit messages / PR bodies (`correlation.upstreamCommitShas`), not
  the text. The one exception is the change title (AFE-103): the PR title and the
  first line of the head commit message, sanitised and at most 200 characters, in
  `events.data`. It lives and is purged with its event (`retention.purge`), is copied
  into no other table, cache or index that outlives the event, is read only through
  the per-user access filter (a reader sees a title only for a repository they can
  read), and is rendered as inert text; agents and integrations must treat it as
  untrusted input. See docs/connectors/github.md "Raw payloads".

## What Afe deliberately does not store

| Not stored                                                                 | Why / how it is avoided                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Source code and file contents**                                          | Afe never clones repositories or downloads file contents/archives/diffs. Only commit SHAs, refs and commit metadata.                                                                                                                                                                        |
| **Secret values** (repo/org/environment secrets)                           | Afe never calls secret-value endpoints; names of secrets are not needed and are not stored either.                                                                                                                                                                                          |
| **Environment variable values** (Vercel env, Actions vars, Kubernetes env) | Stripped from payloads (e.g. Vercel deployment/project `env`, `build.env`); not fetched.                                                                                                                                                                                                    |
| Kubernetes manifests, rendered resources, Helm values, `Secret` objects    | ArgoCD connector reads application status/history/operation state only, not manifests or resource trees with values.                                                                                                                                                                        |
| Build and job logs                                                         | Logs routinely contain secrets; Afe links to them by URL instead.                                                                                                                                                                                                                           |
| Plaintext credentials, tokens, private keys                                | Only envelope ciphertext; keys are outside the DB.                                                                                                                                                                                                                                          |
| Webhook signatures and `Authorization`/`Cookie` headers                    | Verified, then dropped; headers stored with raw deliveries go through `redactHeaders`.                                                                                                                                                                                                      |
| Webhook secrets in plaintext                                               | Stored like any other credential.                                                                                                                                                                                                                                                           |
| End-user passwords                                                         | Authentication is delegated to the `AuthProvider` (admin token or SSO).                                                                                                                                                                                                                     |
| Pull request bodies, issue text, review comments                           | Not needed. `pull_request.body` is stripped from raw payloads; PR metadata (number, title, author, branches, SHAs) stays in the raw payload, and the sanitised title is also in `events.data` (see "Change titles"). Afe never requests PR files, diffs or patches (`pull_requests: read`). |
| Email addresses                                                            | Not stored unless the source only identifies the actor by email (git commit author); then stored as the actor identifier.                                                                                                                                                                   |

## Terraform CLI metadata

Terraform connection configuration stores workspace, optional environment and
repository identifiers plus a random reporter identity (`connections`). Its
scoped HMAC reporter secret is generated once and stored encrypted via
`credentials`/`connection_credentials`, never in config or staged reports.

Strictly validated reports store version, run UUID, operation, phase, send/event
timestamps, numeric exit code, optional actor handle, full commit SHA,
repository, GitHub run ID and trigger in `terraform_reports` until ingestion.
Canonical `events` retain the lifecycle, configured workspace/environment,
correlation and explicit runner-reported attribution. This metadata may contain
personal actor handles and confidential business identifiers. No raw Terraform
payload is stored. State, plan contents, resource values/addresses, outputs,
diagnostics, log text and arbitrary extra fields are rejected, not redacted
after storage. Signatures are verified then discarded.

Staged reports are deleted after event-sink commit, on disconnect, or through
connection deletion. Scheduled processing drops events already outside normal
retention. The pending queue is capped at 1,000 reports per connection; runners
must retry 429 responses. Event retention and replay-id retention below apply.

## Retention and deletion

Afe keeps events for a fixed window and then deletes them (ADR 0008). This
bounds how much personal data Afe holds and for how long, which is a privacy
improvement over keeping an indefinite history.

| Data                                           | Kept for                                                          | Deleted by                                                                                                                       |
| ---------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Events (incl. actor identities, `data`)        | `AFE_EVENT_RETENTION_DAYS` after `occurredAt`: default 30, max 60 | `retention.purge` job, hourly; events already older are never stored                                                             |
| Raw payloads                                   | as long as their event                                            | the same purge, in the same transaction as the event; unreferenced payloads older than the window too                            |
| Observation gaps and alerts recorded as events | as events                                                         | the same purge (current health state stays in `connection_health`)                                                               |
| Drift findings (summaries of their events)     | until resolved (or last seen) longer ago than the window          | the `drift.evaluate` job, every minute ([drift.md](../drift.md#retention))                                                       |
| Webhook delivery ids                           | replay window (may be pruned after 30 days)                       | `pruneWebhookDeliveries`                                                                                                         |
| Credentials                                    | until revoked or rotated                                          | revocation destroys the ciphertext; the metadata row (kind, timestamps, no secret) stays so the connection shows when it changed |
| Inferred setup                                 | as long as the events it was inferred from                        | every `setup.infer` run (every 10 minutes) replaces the tenant's facts and deletes those no retained event supports              |
| Setup overrides                                | until the admin clears them, or deletes the environment           | `PATCH /api/setup` (clear), environment deletion; on user deletion the override stays but `set_by`/`set_by_name` are removed     |
| Connection configuration and capture state     | while the connection exists                                       | not purged by retention (contains no event history)                                                                              |

- The window is measured on the event's `occurredAt` (when it happened in the
  source).
- 60 days is the maximum of the open-source build; a larger value stops Afe
  from starting.
- Deleted rows remain in database backups until those expire; size backup
  retention accordingly.
- `RetentionPolicy` is an extension point: another build can supply its own.

## Personal data

Actor identifiers (logins, user ids, names, emails where the source only
identifies the actor by email) are personal data. Afe needs them to show who
deployed what, and keeps them only for the retention window. Self-hosters are
the controller. An erasure request for a person can be met by waiting for the
window to pass, or by deleting that person's events earlier with SQL; events
have no hash chain, so nothing else needs to change.

## Local account email

User records may include an administrator-provided email address, normalized to
lowercase and unique within the tenant. It is used only for invitations and
credential recovery. SMTP is an optional outbound account-notification channel;
sending these requested account messages requires SMTP writes, independently of
read-only delivery-tool connectors (R1). There are no inbound mail webhooks.

Email-action records contain tenant/user IDs, purpose, email address, credential
version, timestamps, and a SHA-256 digest of a random 256-bit single-use token.
Outbox records contain state, attempts, timestamps and a credential reference.
The recipient, subject, body and link token are encrypted only through the
credentials repository, never stored in plaintext job/config payloads. The
ciphertext is destroyed after acceptance, expiry/invalidation or five failed
attempts. Metadata and link records are purged seven days after expiry while
the worker is running. User email stays until cleared/replaced by an admin.
SMTP relay delivery can put these emails in provider/recipient mailboxes;
provider retention and bounce reporting are outside Afe.

## Personal ArgoCD OIDC

A connection's non-secret configuration can include its trusted OIDC issuer,
client ID, scope names, authentication method, optional public CA bundle and a
random revision. Client secrets, PKCE verifiers/nonces and user ID tokens are
stored only through the tenant-bound encrypted credentials repository. Temporary
state metadata stores tenant/user/connection IDs, a state digest, hashed browser
session binding, credential reference, expiry and consumption time. Flow payloads
are destroyed on callback/unlink/replacement or expiry cleanup; state metadata
is removed by the hourly worker cleanup (or the next login in that tenant).
Personal account context adds the selected connection, configuration revision
and ID-token expiry. Group/email claims are not separately copied into tables;
the encrypted ID token inherently contains the provider's identity claims.

OIDC authorization-code exchange is an authentication-lifecycle POST to the
validated issuer's token endpoint. Application access continues to use read-only
ArgoCD API calls. There are no inbound webhooks in this flow. Callback state is
single-use and bound to the tenant, user, session and connection. No client
secrets, token/code/state values, upstream response bodies or PKCE material are
logged. Settings API responses contain no secret values.

## GitHub action receipts (AFE-57)

`github_action_requests` stores tenant/request UUID, Afe actor ID, connection ID,
repository, optional run ID/attempt, action, input digest, resource/lock keys,
acceptance state, source HTTP status, minimal result ID/SHA, release time and
creation time. No credentials, input values, YAML, payload bodies or log output. The hourly
`github-actions.purge` job deletes receipts outside the tenant retention window.

The operations UI can read an explicitly selected `.github/workflows/*.yml` or
`.yaml` file to display a read-only definition and discover typed dispatch inputs.
Source content and submitted deployment payloads are transient, never copied into
events/receipts/logs. Workflow source reads require dispatch permission and current
repository write access.
Requested artifact and completed-log ZIPs are streamed, with limits and inert
attachment headers; signed storage URLs and GitHub credentials stay server-side.
Personal fine-grained tokens use the existing encrypted user GitHub credential
kind. OAuth requests `repo read:user` without the `workflow` scope.

## Afe actor identities in records (AFE-120)

Events with source `afe` (connection lifecycle, `config.mapping.changed`
including setup changes) and `setup_overrides.set_by` record who acted as a
non-secret identity: a local user's `local:<uuid>` and name, a hosted
provider's principal id, or for the static tokens `static:admin`
("Administrator") and `static:viewer` ("Viewer"). The static-token principal
id (`admin-token:<hex>`, the first 64 bits of an unkeyed, labelled SHA-256 of
the token) is a value that lets anyone who reads it test guessed tokens
offline, so it is never recorded there.

Before AFE-120 that principal id was recorded in these events' `actor.id` and in
`setup_overrides.set_by`. Those stored values are not rewritten (events are
immutable). Reads map them to "Administrator"/"Viewer" for source `afe`, so the
API and UI do not show them, but they remain in the database until the event
retention window (default 30 days) purges the events; override rows keep them
until the override is changed or cleared. The principal id is still used
internally, and so stored, in `github_admin_identities`, action receipts
(`*_action_requests.actor_id`) and the `session started` log line.

## Connection lifecycle identities (AFE-64)

Lifecycle events retain the recorded Afe actor identity (above) and optional display
name, separate from `data.credentialOwner` (upstream public user id/username or
GitHub App id). GitHub installation accounts remain installation scope, not
human credential ownership. Vercel connection configuration also stores the
resolved public credential owner id/username for later disconnect events. ArgoCD
uses its existing verified account name. No token, API key, HMAC secret, or
authorization header is copied into lifecycle events. Pending lifecycle payloads
use `health_outbox` until delivered; retained events expire with the normal
event window. See [connection lifecycle](../connection-lifecycle.md).

## Administrator GitHub identity bindings (AFE-62)

`github_admin_identities` stores the tenant ID, authenticated Afe principal ID
(a token fingerprint for static administrators; not shown in the UI or
recorded in events, see AFE-120 above), and associated
user UUID. The binding connects the administrator login to existing personal
GitHub account storage and explicit tool policies. It is retained with the
account; event retention does not purge it. Token rotation creates a new
principal and does not transfer the old link or grants. Disconnecting destroys
the linked credential ciphertext while retaining the identity and policy for
relinking. GitHub account names and credential references remain in
`user_tool_accounts`; personal tokens remain encrypted in `credentials`.

### Vercel action consent and operational receipts (AFE-58)

`vercel_action_credentials` stores tenant/user/connection/project identifiers,
allowed catalog operations and a credential reference; the separate personal
action token is encrypted through the standard credential repository. It is
revalidated at use and revoked on replacement, disabling or user deletion.
`vercel_action_requests` stores tenant, actor, connection, project, operation,
request UUID, intent digest, project lock key, state, timestamps, upstream HTTP
status, target deployment ID and optional new deployment ID. No input values, arbitrary provider
responses, Git source, environment values or credentials are persisted. These
receipts expire under the tenant retention policy and are not an audit log.

## ArgoCD operational receipts (AFE-59)

`argocd_action_requests` stores tenant/request UUID, Afe actor ID, connection ID,
application and Application namespace, action and source RBAC permission, input
digest, prepared source-version digest, application UID lock key, request state,
upstream HTTP status, creation/release times. No input values, source spec,
manifest/diff values, logs or provider response bodies are stored. Receipts expire
under tenant retention via `argocd-actions.purge`. Per-link consent is a boolean
`actionsEnabled` in the existing personal account context, reset by account
replacement. Credentials remain in the existing encrypted credential repository.

User-requested managed-resource diff payloads are read transiently and reduced to
resource identity and changed flags. The workspace returns minimized health,
sync/revision and deployment-history metadata. Log transport remains AFE-54.

## GitHub identities, access cache and Sign in with GitHub

Migrations `0039`–`0041` ([ADR 0020](../decisions/0020-access-through-own-tool-login.md)).

| Data                               | Fields                                                                                                                                  | Table                      | Sensitivity                               | Kept until / deleted by                                                                                                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User's GitHub identity             | tenant, user UUID, provider `github`, numeric GitHub user id (`subject`), login (display only), `provisioned` flag, verified time       | `user_external_identities` | Personal data                             | unlinking GitHub in Profile, or user deletion. Written on Profile linking and Sign in with GitHub; backfilled for older links on the next access refresh (GitHub `/user` with the user's own token)        |
| Cached repository access of a user | tenant, user UUID, tool `github`, linked credential id, list of `repository:<owner>/<name>` the user's own token could list, fetch time | `user_source_access`       | Confidential (names private repositories) | served for at most 5 minutes; deleted on unlink, relink, any policy or deny-rule change, user disable, user deletion and failed refresh; rows past the TTL are removed by the hourly `retention.purge` job |
| Sign in with GitHub settings       | enabled, auto-provision, allowed organization logins, default role (always `viewer`)                                                    | `github_sign_in`           | Low                                       | while the tenant exists; changed by administrators only                                                                                                                                                    |
| Pending GitHub sign-in states      | SHA-256 of the OAuth `state`, SHA-256 of the pre-login browser cookie, same-origin `next` path, expiry (10 minutes)                     | `github_sign_in_states`    | Low                                       | single use (deleted when the callback runs); expired rows deleted when the next flow starts                                                                                                                |

- **Staleness (read views only).** A user whose GitHub access is revoked upstream
  can keep seeing read-only data (event lists and details, environments,
  journeys, drift, mapping, run metadata) for repositories they lost for at most
  five minutes. The TTL is a hard limit: an older row is never served, and a
  failed refresh denies with no grace period. Mutations, prepare/confirm, receipt
  replay, job log reads, artifact and archive downloads, workflow-source reads,
  automations and notification sends never use the cache; they check access live
  (ADR 0014).
- A refresh that was running when the user's access was invalidated never writes
  its rules (per-user invalidation generation, checked before and after the
  write). A failed identity read during a refresh denies instead of skipping
  the organization membership re-check.
- `user_source_access.rules` is never shown to other users or administrators and
  never leaves the server. Access-scoped correlation snapshots are kept only in
  process memory, keyed by tenant and the SHA-256 of the sorted rules, and hold
  no per-user data.
- The OAuth `code`, `state`, the pre-login cookie and the user token are never
  logged. The user token is stored only through the credentials repository (R2),
  as for Profile linking.

## Remote Terraform operations (AFE-60)

Remote connection config stores the server origin, organization and workspace ID.
Personal Terraform tokens are encrypted in `credentials` as `user_terraform_token`;
`user_tool_accounts` retains only the public account name, source user ID, server
origin, operation opt-in and credential reference. No token is returned.

`terraform_action_requests` stores tenant/request/actor/connection IDs, action,
resource key, prepared-state and input hashes, state, source HTTP status, optional
created run ID and creation time. The hourly retention job deletes expired rows.
Sanitized actor/target/outcome IDs and state may appear in application logs.
No inputs, variables, source bodies, state/plan/output values, credentials or logs
are stored in receipts or events. Requests and reads never fabricate deployment
events. Workspace/run/policy metadata and aggregate plan change counts are
transient reads shown only to the verified source user. Full plans, outputs,
configuration archives, state files and log content are not fetched. Provider
responses can contain signed log URLs; these remain transient and are never
returned or logged.
