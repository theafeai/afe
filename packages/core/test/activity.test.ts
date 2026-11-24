import { describe, expect, it } from "vitest";
import {
  activityIdOf,
  activityKindOf,
  displayToolOf,
  eventMatchesFilter,
  isMyChange,
  normaliseEventFilter,
  parseEventFilterParams,
  type CanonicalEvent,
  type JsonObject,
} from "../src/index.ts";

function ev(o: Partial<CanonicalEvent> & Pick<CanonicalEvent, "action">): CanonicalEvent {
  return {
    schemaVersion: 1,
    id: "00000000-0000-4000-8000-000000000001",
    tenantId: "default",
    seq: 1,
    source: "github",
    sourceEventId: "x",
    connectionId: null,
    actor: { type: "user", id: "42", login: "sam" },
    target: { type: "repository", id: "acme/api", repository: "acme/api" },
    trigger: { type: "push" },
    outcome: "succeeded",
    occurredAt: "2026-11-24T10:00:00.000Z",
    observedAt: "2026-11-24T10:00:00.000Z",
    recordedAt: "2026-11-24T10:00:00.000Z",
    observation: { method: "webhook" },
    correlation: {},
    data: {},
    rawPayload: null,
    ...o,
  };
}

const deployment = (deploymentData: JsonObject, extra: JsonObject = {}) =>
  ev({ action: "deployment.created", data: { deployment: deploymentData, run: null, ...extra } });

describe("displayToolOf (AFE-105)", () => {
  it("gives GitHub Actions workflow runs, jobs, dispatches and reviews", () => {
    for (const action of [
      "workflow_run.requested",
      "workflow_run.completed",
      "workflow_job.completed",
      "repository_dispatch.received",
      "deployment.review_requested",
      "deployment.review_approved",
      "deployment.review_rejected",
      "deployment.protection_rule_requested",
    ])
      expect(displayToolOf(ev({ action })), action).toBe("github_actions");
  });

  it("keeps pushes, pull requests, releases and packages in GitHub", () => {
    for (const action of [
      "ref.pushed",
      "ref.created",
      "pull_request.merged",
      "release.published",
      "artifact.published",
    ])
      expect(displayToolOf(ev({ action })), action).toBe("github");
  });

  it("decides GitHub deployments by who created them", () => {
    // Created by a workflow run (linked run, the Actions app or its bot).
    expect(displayToolOf(deployment({}, { run: { id: 7 } }))).toBe("github_actions");
    expect(displayToolOf(deployment({ performedViaGithubApp: "github-actions" }))).toBe(
      "github_actions",
    );
    expect(displayToolOf(deployment({ creator: { login: "github-actions[bot]" } }))).toBe(
      "github_actions",
    );
    // Created by another connected tool's GitHub App: shown as that tool.
    expect(displayToolOf(deployment({ performedViaGithubApp: "vercel" }))).toBe("vercel");
    expect(displayToolOf(deployment({ creator: { login: "Vercel[bot]" } }))).toBe("vercel");
    expect(displayToolOf(deployment({ performedViaGithubApp: "terraform-cloud" }))).toBe(
      "terraform",
    );
    // The mirror wins even when a run is linked.
    expect(displayToolOf(deployment({ performedViaGithubApp: "vercel" }, { run: { id: 1 } }))).toBe(
      "vercel",
    );
    // A status written by the tool's app.
    expect(
      displayToolOf(
        ev({
          action: "deployment.status_updated",
          data: { deployment: {}, status: { performedViaGithubApp: "vercel" }, run: null },
        }),
      ),
    ).toBe("vercel");
    // A person, an unknown app or no data at all: GitHub.
    expect(displayToolOf(deployment({ creator: { login: "sam" } }))).toBe("github");
    expect(displayToolOf(deployment({ performedViaGithubApp: "some-other-app" }))).toBe("github");
    expect(displayToolOf(ev({ action: "deployment.created" }))).toBe("github");
  });

  it("shows other sources as themselves", () => {
    expect(displayToolOf(ev({ source: "argocd", action: "argocd.sync.succeeded" }))).toBe("argocd");
    expect(displayToolOf(ev({ source: "vercel", action: "deployment.created" }))).toBe("vercel");
    expect(displayToolOf(ev({ source: "terraform", action: "terraform.apply.completed" }))).toBe(
      "terraform",
    );
    expect(displayToolOf(ev({ source: "afe", action: "drift.finding.opened" }))).toBe("afe");
  });

  it("filters by tool (tool=, case-insensitive)", () => {
    const f = parseEventFilterParams({ tool: "GitHub_Actions" });
    expect(f).toEqual({ tools: ["github_actions"] });
    expect(eventMatchesFilter(ev({ action: "workflow_run.completed" }), f)).toBe(true);
    expect(eventMatchesFilter(ev({ action: "ref.pushed" }), f)).toBe(false);
    expect(
      eventMatchesFilter(
        deployment({ performedViaGithubApp: "vercel" }),
        normaliseEventFilter({ tools: "vercel" }),
      ),
    ).toBe(true);
  });
});

describe("activity kinds and rollup keys (AFE-104)", () => {
  it("puts every action in exactly one preset", () => {
    const cases: [string, string, string][] = [
      ["github", "ref.pushed", "changes"],
      ["github", "pull_request.opened", "changes"],
      ["github", "workflow_run.completed", "runs"],
      ["github", "workflow_job.completed", "runs"],
      ["github", "artifact.published", "runs"],
      ["terraform", "terraform.plan.completed", "runs"],
      ["github", "deployment.status_updated", "deployments"],
      ["argocd", "argocd.sync.succeeded", "deployments"],
      ["terraform", "terraform.apply.completed", "deployments"],
      ["github", "deployment.review_requested", "approvals"],
      ["afe", "drift.finding.opened", "drift"],
      ["afe", "observation_gap.opened", "gaps"],
      ["afe", "config.mapping.changed", "actions"],
      ["argocd", "argocd.application.updated", "actions"],
      ["github", "deployment.deleted", "actions"],
      ["custom", "custom.thing.happened", "actions"],
    ];
    for (const [source, action, kind] of cases)
      expect(activityKindOf(ev({ source, action })), action).toBe(kind);
  });

  it("groups the transitions of one object into one activity", () => {
    const run = "acme/api/actions/runs/9";
    const runEvent = (action: string) =>
      ev({
        action,
        target: { type: "workflow_run", id: run },
        correlation: { runIds: ["github:9"] },
      });
    const job = ev({
      action: "workflow_job.completed",
      target: { type: "workflow_run", id: `${run}/jobs/3` },
      correlation: { runIds: ["github:9"] },
    });
    const ids = new Set(
      [runEvent("workflow_run.requested"), runEvent("workflow_run.completed"), job].map(
        activityIdOf,
      ),
    );
    expect(ids.size).toBe(1);
    expect([...ids][0]).toMatch(/^act_[0-9a-f]{24}$/);

    // Argo CD: one sync operation, not every sync of the application.
    const sync = (key: string, action: string) =>
      ev({
        source: "argocd",
        action,
        sourceEventId: key,
        target: { type: "application", id: "a" },
      });
    expect(activityIdOf(sync("sync:u:t1:started", "argocd.sync.started"))).toBe(
      activityIdOf(sync("sync:u:t1:finished", "argocd.sync.succeeded")),
    );
    expect(activityIdOf(sync("sync:u:t1:finished", "argocd.sync.succeeded"))).not.toBe(
      activityIdOf(sync("sync:u:t2:finished", "argocd.sync.succeeded")),
    );

    // Pushes stand alone, even to the same branch.
    const push = (id: string) =>
      ev({ id, action: "ref.pushed", target: { type: "ref", id: "acme/api:refs/heads/main" } });
    expect(activityIdOf(push("00000000-0000-4000-8000-00000000000a"))).not.toBe(
      activityIdOf(push("00000000-0000-4000-8000-00000000000b")),
    );

    // Drift findings and gaps by their own ids.
    const drift = (action: string) =>
      ev({ source: "afe", action, data: { finding: { id: "f1" } } });
    expect(activityIdOf(drift("drift.finding.opened"))).toBe(
      activityIdOf(drift("drift.finding.resolved")),
    );
  });

  it("matches my changes by numeric GitHub id only", () => {
    expect(isMyChange(ev({ action: "ref.pushed" }), "42")).toBe(true);
    expect(
      isMyChange(ev({ action: "ref.pushed", actor: { type: "user", login: "sam" } }), "42"),
    ).toBe(false);
    expect(
      isMyChange(
        ev({
          action: "workflow_run.completed",
          actor: { type: "user", id: "1", triggeredBy: { type: "user", id: "42" } },
        }),
        "42",
      ),
    ).toBe(true);
    expect(
      isMyChange(
        ev({
          action: "pull_request.merged",
          actor: { type: "user", id: "7" },
          data: { author: { id: "42" } },
        }),
        "42",
      ),
    ).toBe(true);
    expect(isMyChange(ev({ source: "vercel", action: "deployment.created" }), "42")).toBe(false);
  });
});
