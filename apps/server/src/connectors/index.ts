import { vercelActionsModule } from "../actions/vercel.ts";
import { argocdActionsModule } from "../actions/argocd.ts";
import { terraformActionsModule } from "../actions/terraform.ts";
import { githubActionsModule } from "../actions/github.ts";
import type { ConnectorModule } from "../context.ts";
import { eventsApiModule } from "../api/events.ts";
import { activityApiModule } from "../api/activity.ts";
import { containmentModule } from "../containment/index.ts";
import { correlationModule } from "../correlation/index.ts";
import { meModule } from "../me/index.ts";
import { driftModule } from "../drift/index.ts";
import { healthModule } from "../health/index.ts";
import { mappingModule } from "../mapping/index.ts";
import { retentionModule } from "../retention.ts";
import { argocdModule } from "./argocd.ts";
import { argocdAgentModule } from "./argocd-agent.ts";
import { githubModule } from "./github.ts";
import { vercelModule } from "./vercel.ts";
import { terraformModule } from "./terraform.ts";

/**
 * Server modules enabled by default. Each connector or shared feature
 * (connection health, query API) adds its module here.
 */
export const defaultModules: ConnectorModule[] = [
  githubModule,
  githubActionsModule,
  argocdModule,
  argocdActionsModule,
  // In-cluster ArgoCD agent ingest (AFE-28).
  argocdAgentModule,
  vercelModule,
  vercelActionsModule,
  terraformModule,
  terraformActionsModule,
  // Connection health (AFE-13): collects every module's `health` hooks.
  healthModule,
  // Event query API (AFE-14).
  eventsApiModule,
  // Activity feed (AFE-104).
  activityApiModule,
  // Environment and service mapping (AFE-19).
  mappingModule,
  // Retention purge of expired events (ADR 0008).
  retentionModule,
  // Commit containment: is commit X in what is live (AFE-22).
  containmentModule,
  // Correlation: environment state, placement history, journeys, event links (AFE-20).
  correlationModule,
  // My changes and who am I (AFE-103); after correlation, whose service it reads.
  meModule,
  // Drift and untracked deploy findings, with alerts (AFE-26).
  driftModule,
];
