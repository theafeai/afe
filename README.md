# Afe

> **This repository is archived.** Development stopped here in December 2026, and it gets
> no further updates or security fixes. The code stays available under
> [Apache-2.0](LICENSE). Afe continues at [theafe.ai](https://theafe.ai).

**Live deployment visibility across GitHub, ArgoCD and Vercel.**

Afe watches every way a deployment can happen in your delivery tools, and who
caused it, and shows it in one timeline. It answers "who deployed what, to where,
and when?" for the recent past, and tells you when it could not see a source.

- **Read-only observation** of connected tools, with [opt-in GitHub delivery operations](docs/github-actions.md).
- **Complete:** webhooks for speed, plus reconciliation polling so missed events
  are found and flagged; outages are recorded as observation gaps, not silence.
- **Recent, not forever:** events are kept for a retention window
  (`AFE_EVENT_RETENTION_DAYS`, default 30 days, at most 60) and then deleted.
  Afe is not an audit log or a compliance record
  ([ADR 0008](docs/decisions/0008-open-source-scope-without-audit-log.md)).
- **Self-hostable:** one container plus PostgreSQL.

> Status: early development. See the [architecture decision](docs/decisions/0002-architecture-and-stack.md).

## Repository layout

| Path                   | Contents                                              |
| ---------------------- | ----------------------------------------------------- |
| `apps/server`          | API, webhook receivers, background workers, `afe` CLI |
| `apps/web`             | Web UI                                                |
| `packages/core`        | Canonical event model and extension-point interfaces  |
| `packages/db`          | PostgreSQL migrations and data access                 |
| `packages/connector-*` | GitHub, ArgoCD, Vercel and Terraform connectors       |
| `docs/`                | Decisions, security model, self-hosting guides        |

## Self-hosting

`docker compose up` with the published image: see the
[self-hosting quickstart](docs/self-hosting/quickstart.md).

Open source inherits permissions from linked source tools; Afe-managed custom
permissions are planned for Afe Cloud only. For admin-created users, per-tool
access and personal tool account linking,
see [user management](docs/user-management.md).

## Run locally from source

With Docker running and Python 3 installed (macOS/Linux or Windows with WSL2):

```sh
sh examples/start-local-afe.sh
sh examples/start-local-afe.sh password
```

Open <http://localhost:8080> and paste the saved password. Run the first command
again after changing code: it rebuilds and waits for readiness while preserving
your password, encryption key, database and connections. No Node installation
is needed. See the [local workflow guide](docs/self-hosting/local-development.md)
for choosing a password, stopping, logs and troubleshooting.

## Development

Try the [minimal integration examples](examples/README.md) for GitHub Actions,
ArgoCD, Vercel and Terraform. They share a tiny app and include local setup,
expected Afe observations, and cleanup.

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache-2.0](LICENSE). Contributions are accepted under the [DCO](DCO).
