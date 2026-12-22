// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App.tsx";
import { setFetch } from "../api/client.ts";
import type { ActivityItem, Me } from "../api/m3.ts";
import { filterActivity, m3Activity, m3Connections, m3Me } from "../fixtures/m3.ts";

const NOW = new Date();
let requests: string[] = [];
let items: ActivityItem[];
/** Set: a managed person, whose connections list is empty. */
let managedMe: Partial<Me> | null = null;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const apiCalls = () =>
  requests
    .filter((r) => r.startsWith("/api/activity"))
    .map((r) => new URL(r, "http://afe.test").searchParams);

beforeEach(() => {
  requests = [];
  managedMe = null;
  items = m3Activity(NOW);
  setFetch(async (url) => {
    requests.push(url);
    const u = new URL(url, "http://afe.test");
    if (u.pathname === "/api/session")
      return json(200, {
        principal: {
          id: "u-maya",
          tenantId: "default",
          roles: managedMe ? [] : ["admin"],
          managedUser: managedMe !== null,
          kind: "session",
          name: "Maya Kerr",
        },
      });
    if (u.pathname === "/api/connections")
      return json(200, { connections: managedMe ? [] : m3Connections(NOW) });
    if (u.pathname === "/api/me" && managedMe) return json(200, managedMe);
    if (u.pathname === "/api/activity") {
      const all = filterActivity(items, u.searchParams);
      // Two pages: the first six, then the rest.
      if (u.searchParams.get("cursor") === "p2")
        return json(200, { items: all.slice(6), nextCursor: null, snapshotSeq: 9 });
      return json(200, {
        items: all.slice(0, 6),
        nextCursor: all.length > 6 ? "p2" : null,
        snapshotSeq: 9,
      });
    }
    return json(404, { error: "not_found" });
  });
  window.history.replaceState(null, "", "/activity");
});

afterEach(() => cleanup());

const rowOf = async (title: string) => (await screen.findByText(title)).closest("li")!;

describe("Activity (AFE-104)", () => {
  it("is one feed with the legend, live indicator and the tool's colour on each row", async () => {
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Activity", level: 1 })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Activity" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(screen.getByText("Live")).toBeTruthy();
    const legend = await screen.findByRole("region", { name: "Legend" });
    for (const t of ["GitHub", "GitHub Actions", "ArgoCD", "Vercel", "Terraform"])
      expect(within(legend).getByText(t)).toBeTruthy();
    expect(within(legend).getByText("drift")).toBeTruthy();
    const run = await rowOf("ci / integration · acme/payments");
    // GitHub Actions is its own tool in its own blue (AFE-105).
    expect(run.className).toContain("t-ghactions");
    expect(run.getAttribute("data-tool")).toBe("ghactions");
    expect(within(run).getByText("failed")).toBeTruthy();
  });

  it("rolls updates up, lists what a deployment carried, and places it", async () => {
    render(<App />);
    const dep = await rowOf("shop synced to prod-us");
    expect(within(dep).getByText("3 updates")).toBeTruthy();
    expect(within(dep).getByText("carried 3 changes:")).toBeTruthy();
    expect(within(dep).getByText("shop#2291")).toBeTruthy();
    expect(within(dep).getByText("prod-us").className).toContain("pl");
    const running = await rowOf("shop syncing to prod-eu");
    expect(running.className).toContain("act-running");
  });

  it("shows drift and observation gaps inline", async () => {
    render(<App />);
    const drift = await rowOf("billing in prod-eu is out of sync with Git");
    expect(drift.className).toContain("act-drift");
    expect(within(drift).getByText(/2 resources differ from Git/)).toBeTruthy();
    // The server links a drift item to Afe's own finding page.
    expect(within(drift).getByRole("link").getAttribute("href")).toBe(
      "/drift/3f6c1a52-0000-4000-8000-00000000b111",
    );
    const gap = await rowOf("argocd not fully observed: argocd-eu.acme.dev");
    expect(gap.className).toContain("act-gap");
    expect(within(gap).getByText("gap open")).toBeTruthy();
    // The connection by its name, never its id.
    expect(within(gap).getByText(/Events from “argocd-eu\.acme\.dev” since/)).toBeTruthy();
    expect(gap.textContent).not.toContain("3f6c1a52-0000-4000-8000-00000000a0e0");
  });

  it("filters by kind preset, in the URL and the API", async () => {
    render(<App />);
    const kinds = await screen.findByRole("group", { name: "Kind" });
    fireEvent.click(within(kinds).getByRole("button", { name: "Deployments" }));
    expect(window.location.search).toBe("?kind=deployments");
    await waitFor(() => expect(apiCalls().at(-1)!.getAll("kind")).toEqual(["deployments"]));
    expect(
      within(kinds).getByRole("button", { name: "Deployments" }).getAttribute("aria-pressed"),
    ).toBe("true");
    await screen.findByText("infra failed to apply to staging");
    expect(screen.queryByText("ci / integration · acme/payments")).toBeNull();
  });

  it("toggles tools off from all, sending the API's tool names", async () => {
    render(<App />);
    const tools = await screen.findByRole("group", { name: "Tool" });
    const argo = await within(tools).findByRole("button", { name: "ArgoCD" });
    expect(argo.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(argo);
    await waitFor(() => expect(apiCalls().at(-1)!.getAll("tool")).not.toHaveLength(0));
    const sent = apiCalls().at(-1)!.getAll("tool");
    expect(sent).toContain("github_actions");
    expect(sent).not.toContain("argocd");
    expect(within(tools).getByRole("button", { name: "ArgoCD" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    // Turning it back on means all tools again: no tool filter.
    fireEvent.click(within(tools).getByRole("button", { name: "ArgoCD" }));
    expect(new URLSearchParams(window.location.search).has("tool")).toBe(false);
  });

  it("gives a managed person the legend and chips of the tools they may see (bug 1)", async () => {
    managedMe = m3Me({
      observedTools: [
        { tool: "github", state: "observing" },
        { tool: "github_actions", state: "observing" },
        { tool: "argocd", state: "not_observing" },
      ],
    });
    render(<App />);
    const tools = await screen.findByRole("group", { name: "Tool" });
    expect(
      within(tools)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["GitHub", "GitHub Actions", "ArgoCD", "Afe"]);
    const legend = screen.getByRole("region", { name: "Legend" });
    expect(within(legend).getByText(/2 tools connected/)).toBeTruthy();
    fireEvent.click(within(tools).getByRole("button", { name: "ArgoCD" }));
    await waitFor(() =>
      expect(apiCalls().at(-1)!.getAll("tool")).toEqual(["github", "github_actions", "afe"]),
    );
  });

  it("shows the feed without chips when observedTools is missing", async () => {
    const { observedTools: _, ...old } = m3Me();
    managedMe = old;
    render(<App />);
    expect(await rowOf("shop syncing to prod-eu")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Tool" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Legend" })).toBeNull();
  });

  it("has Only mine, environment, outcome and actor filters", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Only mine/ }));
    await waitFor(() => expect(apiCalls().at(-1)!.get("me")).toBe("true"));
    fireEvent.change(screen.getByLabelText("Outcome"), { target: { value: "failed" } });
    await waitFor(() => expect(apiCalls().at(-1)!.get("outcome")).toBe("failed"));
    const actor = screen.getByLabelText("Actor");
    fireEvent.change(actor, { target: { value: "dan-o" } });
    fireEvent.submit(actor.closest("form")!);
    await waitFor(() => expect(apiCalls().at(-1)!.get("actor")).toBe("dan-o"));
    expect(
      await screen.findByRole("heading", { name: "No activity matches these filters" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(window.location.search).toBe("");
  });

  it("pages with the cursor", async () => {
    render(<App />);
    await rowOf("shop syncing to prod-eu");
    expect(screen.queryByText("web deployed to prod-eu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("web deployed to prod-eu")).toBeTruthy();
    expect(apiCalls().at(-1)!.get("cursor")).toBe("p2");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("shows an error with retry", async () => {
    let fail = true;
    setFetch(async (url) => {
      const u = new URL(url, "http://afe.test");
      if (u.pathname === "/api/session")
        return json(200, {
          principal: { id: "p", tenantId: "default", roles: ["admin"], kind: "session" },
        });
      if (u.pathname === "/api/connections") return json(200, { connections: [] });
      if (u.pathname === "/api/activity")
        return fail
          ? json(500, { message: "Activity is unavailable" })
          : json(200, { items: [], nextCursor: null, snapshotSeq: 1 });
      return json(404, { error: "not_found" });
    });
    render(<App />);
    expect(await screen.findByText("Activity is unavailable")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Nothing recorded yet" })).toBeTruthy();
  });
});

describe("navigation and old addresses (AFE-103, AFE-104)", () => {
  it("has My changes, Activity and Environments; no Events, Deployments or Drift", async () => {
    render(<App />);
    const nav = await screen.findByRole("navigation", { name: "Main" });
    for (const name of ["My changes", "Activity", "Environments"])
      expect(within(nav).getByRole("link", { name })).toBeTruthy();
    for (const name of ["Events", "Deployments", "Drift"])
      expect(within(nav).queryByRole("link", { name })).toBeNull();
    expect(within(nav).getByRole("link", { name: "Environments" }).getAttribute("href")).toBe(
      "/environments",
    );
  });

  it("sends /deployments to Activity's deployments preset, keeping its filters", async () => {
    window.history.replaceState(null, "", "/deployments?environment=prod-us");
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe("/activity"));
    const q = new URLSearchParams(window.location.search);
    expect(q.getAll("kind")).toEqual(["deployments"]);
    expect(q.get("environment")).toBe("prod-us");
    await waitFor(() => expect(apiCalls().at(-1)!.get("kind")).toBe("deployments"));
  });

  it("sends /events to Activity and resolves a relative range for the API", async () => {
    window.history.replaceState(null, "", "/events?range=7d");
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe("/activity"));
    expect(window.location.search).toBe("?range=7d");
    await waitFor(() => expect(apiCalls().length).toBeGreaterThan(0));
    const call = apiCalls().at(-1)!;
    expect(call.has("range")).toBe(false);
    expect(Date.parse(call.get("from")!)).toBeLessThan(Date.now() - 6 * 86_400_000);
  });

  it("shows a page-not-found with the way home", async () => {
    window.history.replaceState(null, "", "/nowhere");
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Page not found", level: 1 })).toBeTruthy();
    const main = screen.getByRole("main");
    expect(within(main).getByRole("link", { name: "My changes" }).getAttribute("href")).toBe("/");
    expect(within(main).getByRole("link", { name: "Activity" }).getAttribute("href")).toBe(
      "/activity",
    );
  });
});
