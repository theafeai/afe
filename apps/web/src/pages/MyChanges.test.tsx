// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App.tsx";
import { setFetch } from "../api/client.ts";
import type { Me, MyChange } from "../api/m3.ts";
import { m3Changes, m3Connections, m3Me, m3WideChanges } from "../fixtures/m3.ts";
import { changeGroup, headline } from "./MyChanges.tsx";

const NOW = new Date("2026-11-24T16:00:00Z");
let requests: string[] = [];
let me: Me;
let changes: MyChange[];
let failChanges = false;
let managed = false;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  requests = [];
  me = m3Me();
  changes = m3Changes(NOW);
  failChanges = false;
  managed = false;
  setFetch(async (url) => {
    requests.push(url);
    const u = new URL(url, "http://afe.test");
    if (u.pathname === "/api/session")
      return json(200, {
        principal: {
          id: "u-maya",
          tenantId: "default",
          roles: managed ? [] : ["admin"],
          managedUser: managed,
          kind: "session",
          name: "Maya Kerr",
        },
      });
    if (u.pathname === "/api/me") return json(200, me);
    if (u.pathname === "/api/connections")
      return json(200, { connections: managed ? [] : m3Connections(NOW) });
    if (u.pathname === "/api/me/changes") {
      if (failChanges) return json(503, { message: "GitHub did not answer" });
      return json(200, { items: changes, nextCursor: null, snapshotSeq: 12 });
    }
    return json(404, { error: "not_found" });
  });
  window.history.replaceState(null, "", "/");
});

afterEach(() => cleanup());

const row = async (title: string) =>
  (await screen.findByRole("heading", { name: title, level: 2 })).closest("article")!;

describe("My changes (AFE-103)", () => {
  it("is home: the first nav item, with the live indicator and the legend", async () => {
    render(<App />);
    expect(await screen.findByRole("heading", { name: "My changes", level: 1 })).toBeTruthy();
    expect(screen.getByRole("link", { name: "My changes" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(await screen.findByText("Live")).toBeTruthy();
    const legend = await screen.findByRole("region", { name: "Legend" });
    expect(within(legend).getByText("GitHub Actions")).toBeTruthy();
    expect(within(legend).getByText("rail = tool that did the step")).toBeTruthy();
    expect(screen.getByText(/Signed in with GitHub as/).textContent).toContain("@maya-k");
    expect(requests).toContain("/api/me/changes?state=all&limit=25");
  });

  it("shows each change's track: Checks, then the org's environments in its order", async () => {
    render(<App />);
    const r = await row("Retry card authorisation once on 502");
    const track = within(r).getByRole("list", { name: "Where #4211 has reached, in your order" });
    const stops = within(track).getAllByRole("listitem");
    expect(stops.map((s) => s.textContent)).toEqual([
      expect.stringMatching(/^Checks/),
      expect.stringMatching(/^dev/),
      expect.stringMatching(/^staging/),
      expect.stringMatching(
        /^prod-us \(production-like\)waiting: waiting on acme\/release-managers$/,
      ),
      expect.stringMatching(/^prod-eu \(production-like\)not yet: not yet$/),
    ]);
    // Rails are drawn in the colour of the tool that did the step, fading at a hand-off.
    expect(stops[0]!.className).toContain("t-ghactions");
    expect(stops[0]!.className).toContain("next-argocd");
    expect(stops[0]!.className).toContain("r-done");
    expect(stops[2]!.className).not.toContain("r-done");
    // Production-like environments use the shield chip; others the outline chip.
    expect(within(stops[3]!).getByText("prod-us").className).toContain("pl");
    expect(within(stops[1]!).getByText("dev").className).not.toContain("pl");
    expect(
      within(r).getByText(
        /^Live in staging since .* · waiting on acme\/release-managers to reach prod-us since/,
      ),
    ).toBeTruthy();
  });

  it("shows actions with whether you may take them, before the click", async () => {
    render(<App />);
    const blocked = await row("Retry card authorisation once on 502");
    const approve = within(blocked).getByRole("button", { name: "Review pending deployments" });
    expect(approve.getAttribute("aria-disabled")).toBe("true");
    expect(approve.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(approve.getAttribute("aria-describedby")!)!.textContent).toBe(
      "GitHub doesn't list you as a reviewer for prod-us.",
    );
    // The target is carried through for the confirm flow (M4).
    const control = approve.closest(".action-off")!;
    expect(control.getAttribute("data-action")).toBe("github.review_deployment");
    expect(control.getAttribute("data-target-kind")).toBe("run");
    expect(control.getAttribute("data-target-event")).toBe("evt_097");
    expect(control.getAttribute("data-target-connection")).toBe("c-gh");
    const allowed = within(await row("Idempotency key on refunds")).getByRole("button", {
      name: "Re-run failed jobs",
    });
    expect(allowed.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(allowed.getAttribute("aria-describedby")!)!.textContent).toBe(
      "Coming in M4",
    );
    expect(
      within(blocked)
        .getByRole("link", { name: /Open in GitHub/ })
        .getAttribute("href"),
    ).toBe("https://github.com/acme/payments/pull/4211");
    expect(within(blocked).getByRole("link", { name: "Journey" }).getAttribute("href")).toMatch(
      /^\/journeys\?repository=github\.com%2Facme%2Fpayments&commit=7f3c9a1/,
    );
  });

  it("shows a draft as a draft and a closed pull request as settled, with no journey", async () => {
    render(<App />);
    const draft = await row("Search: tune bm25 field weights");
    expect(within(draft).getByText("PR · draft")).toBeTruthy();
    expect(within(draft).getByText("Draft in GitHub. Afe follows it from merge.")).toBeTruthy();
    expect(within(draft).queryByRole("link", { name: "Journey" })).toBeNull();
    const closed = await row("Search: try a second analyser for names");
    expect(within(closed).getByText("PR · closed")).toBeTruthy();
    expect(
      within(closed).getByText("Closed without merging in GitHub. Nothing to follow."),
    ).toBeTruthy();
    expect(within(closed).queryByRole("link", { name: "Journey" })).toBeNull();
    // Closed is settled: never "Needs you" or "Open", and listed last.
    const list = within(screen.getByRole("list", { name: "Your changes" })).getAllByRole("article");
    expect(list.at(-1)!.textContent).toContain("Search: try a second analyser for names");
  });

  it("puts what needs you first, with the screen's one attention glow", async () => {
    render(<App />);
    const list = await screen.findByRole("list", { name: "Your changes" });
    const articles = within(list).getAllByRole("article");
    expect(articles[0]!.textContent).toContain("Idempotency key on refunds");
    expect(articles[0]!.className).toContain("attn");
    expect(articles.filter((a) => a.className.includes("attn"))).toHaveLength(1);
  });

  it("filters to open, needs you, in flight and shipped, in the URL", async () => {
    render(<App />);
    const seg = await screen.findByRole("group", { name: "Show" });
    await within(seg).findByRole("button", { name: /In flight\s*3/ });
    expect(within(seg).getByRole("button", { name: /Needs you\s*1/ })).toBeTruthy();
    expect(within(seg).getByRole("button", { name: /Shipped\s*2/ })).toBeTruthy();
    expect(within(seg).getByRole("button", { name: /Open\s*2/ })).toBeTruthy();

    fireEvent.click(within(seg).getByRole("button", { name: /Shipped/ }));
    expect(window.location.search).toBe("?show=shipped");
    const list = screen.getByRole("list", { name: "Your changes" });
    expect(
      within(list)
        .getAllByRole("article")
        .map((a) => a.getAttribute("aria-labelledby")),
    ).toHaveLength(2);
    expect(within(list).queryByText("Idempotency key on refunds")).toBeNull();

    fireEvent.click(within(seg).getByRole("button", { name: /Open/ }));
    expect(
      within(screen.getByRole("list", { name: "Your changes" })).getAllByRole("article"),
    ).toHaveLength(2);
  });

  it("shows a managed person the legend of the tools they may see (bug 1)", async () => {
    managed = true;
    me = m3Me({
      observedTools: [
        { tool: "github", state: "observing" },
        { tool: "github_actions", state: "observing" },
        { tool: "argocd", state: "not_observing" },
      ],
    });
    render(<App />);
    const legend = await screen.findByRole("region", { name: "Legend" });
    expect(within(legend).getByText(/2 tools connected/)).toBeTruthy();
    expect(within(legend).getByText("GitHub Actions")).toBeTruthy();
    expect(within(legend).getByText("ArgoCD").textContent).toContain("not observing");
    expect(within(legend).queryByText("Vercel")).toBeNull();
  });

  it("treats missing observedTools as unknown: no legend, and the page still works", async () => {
    managed = true;
    const { observedTools: _, ...old } = m3Me();
    me = old as Me;
    render(<App />);
    expect(await row("Idempotency key on refunds")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Legend" })).toBeNull();
  });

  it("keeps ten environments whole and told apart, in order (bug 3)", async () => {
    changes = m3WideChanges(NOW);
    render(<App />);
    const r = await row("Retry card authorisation once on 502");
    const stops = within(within(r).getByRole("list")).getAllByRole("listitem");
    expect(stops).toHaveLength(11);
    const names = stops.slice(1).map((s) => s.querySelector(".env-chip")!.textContent);
    expect(names).toEqual([
      "Previews",
      "dev",
      "integration",
      "qa-sandbox",
      "billing-staging",
      "staging",
      "Load test",
      "Production – web (production-like)",
      "Production – apac (production-like)",
      "Production – emea (production-like)",
    ]);
    // Every card moves its track to the full width together.
    for (const a of within(screen.getByRole("list", { name: "Your changes" })).getAllByRole(
      "article",
    ))
      expect(a.className).toContain("mine-chg-stack");
  });

  it("never cuts a name or breaks a word: the track wraps instead (bug 3)", () => {
    const css = readFileSync(join(import.meta.dirname, "MyChanges.css"), "utf8");
    const track = css.match(/\n\.mine-track \{([^}]*)\}/)![1]!;
    expect(track).toMatch(/flex-wrap:\s*wrap/);
    expect(css).not.toMatch(
      /overflow-wrap:\s*anywhere|word-break|text-overflow|overflow:\s*hidden/,
    );
  });

  it("asks for the pull requests you reviewed", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Reviewed by me/ }));
    await waitFor(() =>
      expect(requests).toContain("/api/me/changes?state=all&reviewed=true&limit=25"),
    );
    expect(window.location.search).toBe("?reviewed=true");
  });

  it("asks to link GitHub when it is not linked, and loads no changes", async () => {
    me = m3Me({
      github: { linked: false, login: null, id: null },
      hints: [{ code: "github_not_linked", message: "Link GitHub" }],
    });
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Link your GitHub account" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Link GitHub in Profile" }).getAttribute("href")).toBe(
      "/profile",
    );
    expect(requests.some((r) => r.startsWith("/api/me/changes"))).toBe(false);
  });

  it("asks a shared credential to sign in as a named user", async () => {
    me = m3Me({ hints: [{ code: "named_user_required", message: "Named user required" }] });
    render(<App />);
    expect(
      await screen.findByRole("heading", { name: "Sign in as a named user to see your changes" }),
    ).toBeTruthy();
  });

  it("explains a missing GitHub permission from hints", async () => {
    me = m3Me({
      hints: [
        {
          code: "missing_pull_requests_permission",
          message: "The Afe GitHub App cannot read pull requests in acme/payments.",
        },
      ],
    });
    render(<App />);
    const note = await screen.findByRole("note");
    expect(note.textContent).toContain("Some changes may be missing.");
    expect(note.textContent).toContain("cannot read pull requests in acme/payments");
    expect(note.textContent).toContain("read access to pull requests");
    expect(await row("Idempotency key on refunds")).toBeTruthy();
  });

  it("shows an error with retry, and an empty state", async () => {
    failChanges = true;
    render(<App />);
    expect(await screen.findByText("GitHub did not answer")).toBeTruthy();
    failChanges = false;
    changes = [];
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "No changes yet" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "See everyone's activity" }).getAttribute("href")).toBe(
      "/activity",
    );
  });
});

describe("change state", () => {
  const [prFailing, waiting, deploying, building, commit, shipped] = m3Changes(NOW);
  it("groups changes for their author", () => {
    expect(changeGroup(prFailing!, "maya-k")).toBe("you");
    expect(changeGroup(waiting!, "maya-k")).toBe("flight");
    expect(changeGroup(deploying!, "maya-k")).toBe("flight");
    expect(changeGroup(building!, "maya-k")).toBe("flight");
    expect(changeGroup(commit!, "maya-k")).toBe("shipped");
    expect(changeGroup(shipped!, "maya-k")).toBe("shipped");
    const onMe = {
      ...waiting!,
      reach: {
        ...waiting!.reach,
        latest: { ...waiting!.reach.latest, on: { kind: "person" as const, name: "Maya-K" } },
      },
    };
    expect(changeGroup(onMe, "maya-k")).toBe("you");
  });

  it("takes shipped from the server, after closed and needs you (bug 2)", () => {
    const as = (c: MyChange, shipped: boolean): MyChange => ({
      ...c,
      reach: { ...c.reach, shipped },
    });
    // Live in every production, although Previews and others never got it.
    const wide = m3WideChanges(NOW)[1]!;
    expect(changeGroup(wide, "maya-k")).toBe("shipped");
    // The client has no rule of its own: the same reach, not shipped, is in flight.
    expect(changeGroup(as(wide, false), "maya-k")).toBe("flight");
    expect(changeGroup(as(prFailing!, true), "maya-k")).toBe("you");
    expect(changeGroup(as(m3Changes(NOW).at(-1)!, true), "maya-k")).toBe("closed");
    const waitsOnMe = as(waiting!, true);
    waitsOnMe.reach.latest = {
      state: "waiting",
      environment: "prod-us",
      on: { kind: "person", name: "maya-k" },
    };
    expect(changeGroup(waitsOnMe, "maya-k")).toBe("you");
  });

  it("writes one honest headline", () => {
    expect(headline(prFailing!, "maya-k", NOW).text).toMatch(/^Checks failing before merge/);
    expect(headline(deploying!, "maya-k", NOW).text).toMatch(
      /^Live in prod-us since .* · deploying to prod-eu now$/,
    );
    // A sentence starts with a capital; the environment keeps its own name (QA F7).
    const first = {
      ...deploying!,
      reach: {
        ...deploying!.reach,
        latest: { state: "deploying" as const, environment: "staging-eu" },
        environments: [],
      },
    };
    expect(headline(first, "maya-k", NOW).text).toBe("Deploying to staging-eu now");
    const unknown = {
      ...waiting!,
      reach: { ...waiting!.reach, latest: { state: "waiting" as const, environment: "prod-us" } },
    };
    expect(headline(unknown, "maya-k", NOW).text).toMatch(/Afe can't tell on whom\.$/);
    expect(headline(commit!, "maya-k", NOW)).toMatchObject({ tone: "ok" });
  });
});
