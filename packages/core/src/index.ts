export const DEFAULT_TENANT_ID = "default";

export * from "./security/index.ts";
// Canonical event model and ingestion contract (AFE-4, ADR 0003).
export * from "./actions.ts";
export * from "./canonical-json.ts";
export * from "./digest.ts";
export * from "./event.ts";
export * from "./ingestion.ts";
export * from "./observation-gap.ts";
export * from "./connection.ts";
export * from "./alerts.ts";
// Event retention (ADR 0008).
export * from "./retention.ts";
// Event query filter and tenant resolution (AFE-14).
export * from "./event-filter.ts";
// Display tool and Activity feed (AFE-105, AFE-104).
export * from "./display-tool.ts";
export * from "./activity.ts";
export * from "./tenant.ts";
// Authentication extension point (AFE-27, ADR 0006).
export * from "./auth.ts";

export * from "./tool-permissions.ts";
export {
  GITHUB_RUN_ACTIONS,
  type GitHubRunAction,
  type GitHubRunControls,
  type GitHubActionState,
  type GitHubActionReceipt,
} from "./github-actions.ts";
export * from "./github-operations.ts";
export * from "./vercel-operations.ts";
export * from "./argocd-operations.ts";
export * from "./terraform-actions.ts";
