/**
 * Display tool of an event, for My changes (AFE-103).
 */
import type { JsonObject } from "@afe/core";

export type DisplayTool = "github" | "github_actions" | "argocd" | "vercel" | "terraform" | "afe";

interface ToolInput {
  source: string;
  action: string;
  data?: JsonObject | null;
}

// replaced by displayToolOf (AFE-105) at merge
export function displayTool(e: ToolInput): DisplayTool {
  switch (e.source) {
    case "argocd":
    case "vercel":
    case "terraform":
    case "afe":
      return e.source;
  }
  if (e.action.startsWith("workflow_run.") || e.action.startsWith("workflow_job.")) {
    return "github_actions";
  }
  if (
    e.action.startsWith("deployment.review_") ||
    e.action === "deployment.protection_rule_requested"
  ) {
    return "github_actions";
  }
  if (e.action.startsWith("deployment.") && e.data && typeof e.data.run === "object" && e.data.run)
    return "github_actions";
  return "github";
}
