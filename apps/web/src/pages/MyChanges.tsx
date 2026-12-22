/**
 * My changes (AFE-103), the home screen: the person's own pull requests and commits
 * and how far each has got in the org's own environments, in the org's order
 * (ADR 0019). It picks up where GitHub's pull request inbox stops, at merge. Afe
 * reads it with the person's own GitHub login (ADR 0020), so it shows only what
 * GitHub lets them see; `hints[]` from `/api/me` say what is missing and why.
 */
import { useMemo, type ReactNode } from "react";
import { useAccess } from "../access.tsx";
import { api, toolLinkState } from "../api/client.ts";
import {
  m3Api,
  webTool,
  type ChangeRef,
  type EnvironmentStop,
  type Me,
  type MeHint,
  type MyChange,
  type WaitingOn,
} from "../api/m3.ts";
import { journeyHref } from "../api/environments.ts";
import {
  Empty,
  ErrorBox,
  LiveIndicator,
  Loading,
  StatusMark,
  ToolLegend,
  toolLabel,
  useAsync,
  useDocumentTitle,
  type StatusTone,
} from "../components.tsx";
import { formatDateTime, formatRelative } from "../format.ts";
import { ToolMark, icons } from "../icons.tsx";
import { Link, useSearchParams } from "../router.tsx";
import { usePaged } from "../usePaged.ts";
import { EnvironmentChip } from "./environments-ui.tsx";
import { ToolPageError } from "./tool-link.tsx";
import { ActionControl, legendSources, legendTools, shortTime, useLiveRefresh } from "./m3-ui.tsx";
import "./MyChanges.css";

// --- Grouping -----------------------------------------------------------------------

/** `closed`: a pull request closed without merging; it is settled and goes nowhere. */
export type ChangeGroup = "you" | "flight" | "shipped" | "closed";
export type ChangeFilter = "all" | "open" | ChangeGroup;

export const CHANGE_FILTERS: { id: ChangeFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "open", label: "Open" },
  { id: "you", label: "Needs you" },
  { id: "flight", label: "In flight" },
  { id: "shipped", label: "Shipped" },
];

/** Open or draft: not merged and not closed. */
const isOpenPr = (c: ChangeRef) =>
  c.kind === "pr" && (c.state ? c.state === "open" || c.state === "draft" : !c.mergedAt);
const isClosedPr = (c: ChangeRef) => c.kind === "pr" && c.state === "closed";

function waitsOnMe(on: WaitingOn | null | undefined, login: string | null): boolean {
  return Boolean(
    on && login && on.kind === "person" && on.name.toLowerCase() === login.toLowerCase(),
  );
}

/**
 * Where a change stands for its author, the first that applies: closed without
 * merging; needs you (it failed, in checks or a deployment, or waits on you by name);
 * shipped, which the server decides (`reach.shipped`); otherwise in flight.
 */
export function changeGroup(item: MyChange, login: string | null): ChangeGroup {
  const { latest, checks, environments } = item.reach;
  if (isClosedPr(item.change)) return "closed";
  if (
    latest.state === "failed" ||
    checks.state === "failed" ||
    environments.some((e) => e.state === "failed") ||
    (latest.state === "waiting" && waitsOnMe(latest.on, login))
  )
    return "you";
  return item.reach.shipped ? "shipped" : "flight";
}

function matches(item: MyChange, filter: ChangeFilter, login: string | null): boolean {
  if (filter === "all") return true;
  if (filter === "open") return isOpenPr(item.change);
  return changeGroup(item, login) === filter;
}

const GROUP_ORDER: Record<ChangeGroup, number> = { you: 0, flight: 1, shipped: 2, closed: 3 };

// --- Words ---------------------------------------------------------------------------

function whoLabel(on: WaitingOn | null | undefined, login: string | null): string {
  if (!on) return "someone";
  if (waitsOnMe(on, login)) return "you";
  if (on.kind === "person") return `@${on.name}`;
  if (on.kind === "tool") return toolLabel(webTool(on.name));
  if (on.kind === "unknown") return on.name || "someone Afe can't name";
  return on.name;
}

function envName(item: MyChange, id: string | null | undefined): string {
  if (!id) return "";
  return item.reach.environments.find((e) => e.id === id || e.name === id)?.name ?? id;
}

/** The one-line headline: where the change is, what it waits on and since when. */
export function headline(
  item: MyChange,
  login: string | null,
  now: Date = new Date(),
): { tone: StatusTone | "info"; text: string } {
  const { latest, checks, environments } = item.reach;
  const since = (iso: string | null | undefined) => (iso ? ` since ${shortTime(iso, now)}` : "");
  if (isClosedPr(item.change))
    return { tone: "info", text: "Closed without merging in GitHub. Nothing to follow." };
  if (isOpenPr(item.change)) {
    if (item.change.state === "draft")
      return {
        tone: checks.state === "failed" ? "bad" : checks.state === "running" ? "live" : "info",
        text:
          checks.state === "failed"
            ? "Draft, checks failing. Fix it in GitHub; Afe follows it from merge."
            : "Draft in GitHub. Afe follows it from merge.",
      };
    if (checks.state === "failed")
      return {
        tone: "bad",
        text: "Checks failing before merge. Fix it in GitHub; Afe follows it from merge.",
      };
    if (checks.state === "running") return { tone: "live", text: "Checks running before merge" };
    return {
      tone: "info",
      text:
        checks.state === "passed"
          ? "Checks passed. Waiting for review and merge in GitHub."
          : "Open in GitHub. Afe follows it from merge.",
    };
  }
  const env = envName(item, latest.environment);
  const live = [...environments].reverse().find((e) => e.state === "reached" && e.current);
  const liveText = live && live.name !== env ? `Live in ${live.name}${since(live.at)} · ` : "";
  switch (latest.state) {
    case "deployed":
      return {
        tone: "ok",
        text: `Live in ${env || "every environment it goes to"}${since(latest.since)}`,
      };
    case "deploying":
      return {
        tone: "live",
        text: `${liveText}${liveText ? "deploying" : "Deploying"} to ${env || "the next environment"} now`,
      };
    case "waiting": {
      const who = whoLabel(latest.on, login);
      const text = latest.on
        ? `Waiting on ${who}${env ? ` to reach ${env}` : ""}${since(latest.since)}`
        : `Waiting${env ? ` before ${env}` : ""}${since(latest.since)}. Afe can't tell on whom.`;
      return {
        tone: "wait",
        text: liveText ? `${liveText}${text.charAt(0).toLowerCase()}${text.slice(1)}` : text,
      };
    }
    case "failed":
      return { tone: "bad", text: `Failed${env ? ` in ${env}` : ""}${since(latest.since)}` };
    case "building":
      return { tone: "live", text: "Building" };
    case "built":
      return { tone: "ok", text: "Built. Not deployed anywhere yet." };
    default:
      return { tone: "idle", text: "Not deployed anywhere yet" };
  }
}

// --- The track ------------------------------------------------------------------------

type StopKind = "done" | "fail" | "run" | "wait" | "todo" | "na";

interface Stop {
  key: string;
  kind: StopKind;
  tool: string | null;
  label: ReactNode;
  word: string;
  note: string;
}

const ENV_KIND: Record<EnvironmentStop["state"], StopKind> = {
  reached: "done",
  deploying: "run",
  waiting: "wait",
  failed: "fail",
  not_yet: "todo",
  not_deployed_here: "na",
};

function stops(item: MyChange, login: string | null, now: Date): Stop[] {
  const { checks, latest } = item.reach;
  const checksKind: StopKind =
    checks.state === "passed"
      ? "done"
      : checks.state === "failed"
        ? "fail"
        : checks.state === "running"
          ? "run"
          : "na";
  const checksTool = checks.tool ? webTool(checks.tool) : null;
  const first: Stop = {
    key: "checks",
    kind: checksKind,
    tool: checksTool,
    label: (
      <span className="mine-stop-l">
        {checksTool && <ToolMark source={checksTool} tile />}
        Checks
      </span>
    ),
    word: { done: "passed", fail: "failed", run: "running", na: "no checks" }[
      checksKind as "done" | "fail" | "run" | "na"
    ],
    note:
      checks.state === "passed"
        ? `passed ${shortTime(checks.at, now)}`.trim()
        : checks.state === "failed"
          ? "failed"
          : checks.state === "running"
            ? "running"
            : "no checks",
  };
  return [
    first,
    ...item.reach.environments.map((e): Stop => {
      const kind = ENV_KIND[e.state];
      const at = shortTime(e.at, now);
      const waitingHere =
        latest.state === "waiting" && envName(item, latest.environment) === e.name;
      const note =
        kind === "done"
          ? e.current
            ? `live${at ? ` · ${at}` : ""}`
            : at || "reached"
          : kind === "run"
            ? "deploying"
            : kind === "wait"
              ? waitingHere && latest.on
                ? `waiting on ${whoLabel(latest.on, login)}`
                : "waiting"
              : kind === "fail"
                ? `failed${at ? ` · ${at}` : ""}`
                : kind === "na"
                  ? "not deployed here"
                  : "not yet";
      return {
        key: e.id,
        kind,
        tool: e.tool ? webTool(e.tool) : null,
        label: <EnvironmentChip name={e.name} productionLike={e.productionLike} />,
        word:
          kind === "done"
            ? e.current
              ? "reached, live"
              : "reached"
            : {
                run: "deploying",
                wait: "waiting",
                fail: "failed",
                todo: "not yet",
                na: "not deployed here",
              }[kind],
        note,
      };
    }),
  ];
}

const STOP_TONE: Record<StopKind, StatusTone> = {
  done: "ok",
  fail: "bad",
  run: "live",
  wait: "wait",
  todo: "idle",
  na: "idle",
};

function StopNode({ kind }: { kind: StopKind }) {
  return (
    <span className={`mine-sn mine-sn-${kind} s-${STOP_TONE[kind]}`} aria-hidden="true">
      {kind === "done" ? (
        <StatusMark tone="ok" />
      ) : kind === "fail" ? (
        <StatusMark tone="bad" />
      ) : kind === "run" ? (
        <StatusMark tone="live" />
      ) : kind === "wait" ? (
        icons.clock
      ) : null}
    </span>
  );
}

/**
 * Where a change has reached: Checks, then each environment in the org's order. The
 * rail into a stop is drawn in the brand colour of the tool that did that step and
 * fades from the previous tool's colour at a hand-off (ADR 0021 decisions 4 and 5).
 */
export function ChangeTrack({
  item,
  login,
  now = new Date(),
}: {
  item: MyChange;
  login: string | null;
  now?: Date;
}) {
  const list = stops(item, login, now);
  const name =
    item.change.kind === "pr"
      ? `#${item.change.number}`
      : (item.change.sha?.slice(0, 7) ?? "this commit");
  return (
    <ol className="mine-track" aria-label={`Where ${name} has reached, in your order`}>
      {list.map((s, i) => {
        const next = list[i + 1];
        let rail = "";
        let from = s.tool;
        let to: string | null = null;
        if (
          next &&
          next.tool &&
          (next.kind === "done" || next.kind === "run" || next.kind === "fail")
        ) {
          rail = next.kind === "run" ? " r-live" : " r-done";
          from = s.tool ?? next.tool;
          to = next.tool;
        }
        const cls = `mine-stop mine-stop-${s.kind}${from ? ` t-${from}` : ""}${to ? ` next-${to}` : ""}${rail}`;
        return (
          <li key={s.key} className={cls} {...(s.tool ? { "data-tool": s.tool } : {})}>
            <StopNode kind={s.kind} />
            {s.label}
            <span className={`mine-stop-s mine-stop-s-${s.kind}`}>
              <span className="sr-only">{s.word}: </span>
              {s.note}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

// --- A change ---------------------------------------------------------------------------

function kindWord(c: ChangeRef): { icon: ReactNode; text: string } {
  if (c.kind === "commit") return { icon: icons.commit, text: "Commit" };
  if (c.state === "merged" || (!c.state && c.mergedAt))
    return { icon: icons.merged, text: "PR · merged" };
  if (c.state === "closed") return { icon: icons.pullRequest, text: "PR · closed" };
  if (c.state === "draft") return { icon: icons.pullRequest, text: "PR · draft" };
  return { icon: icons.pullRequest, text: "PR · open" };
}

function repoKey(repository: string) {
  return repository.includes(".") && repository.split("/").length > 2
    ? repository
    : `github.com/${repository}`;
}

/**
 * More environments, or longer names, than the track's column holds in one line: the
 * track then takes the card's full width and wraps, so every name stays whole.
 */
export const isLongTrack = ({ reach: { environments } }: MyChange) =>
  environments.length > 4 || environments.some((e) => e.name.length > 12);

export function ChangeRow({
  item,
  login,
  attention,
  stacked = isLongTrack(item),
  now = new Date(),
}: {
  item: MyChange;
  login: string | null;
  attention: boolean;
  /** The track under the change instead of beside it; the same for the whole list. */
  stacked?: boolean;
  now?: Date;
}) {
  const c = item.change;
  const id = `chg-${c.repository}-${c.number ?? c.sha}`.replace(/[^\w-]/g, "-");
  const kind = kindWord(c);
  const head = headline(item, login, now);
  const when = c.mergedAt ?? c.openedAt ?? null;
  const journey =
    !isOpenPr(c) && !isClosedPr(c) && c.sha ? journeyHref(repoKey(c.repository), c.sha) : null;
  const title =
    c.title ??
    (c.kind === "pr" ? `Pull request #${c.number}` : `Commit ${c.sha?.slice(0, 7) ?? ""}`.trim());
  return (
    <li>
      <article
        className={`mine-chg glass-2${stacked ? " mine-chg-stack" : ""}${attention ? " attn" : ""}`}
        aria-labelledby={id}
      >
        <div className="mine-chg-main">
          <div className="mine-chg-id">
            <ToolMark source="github" tile />
            {c.kind === "pr" && <code>#{c.number}</code>}
            <span className="mine-kind">
              {kind.icon}
              {kind.text}
            </span>
            {when && (
              <time dateTime={when} title={formatDateTime(when)}>
                · {formatRelative(when, now)}
              </time>
            )}
          </div>
          <h2 className="mine-chg-title" id={id}>
            {journey ? (
              <Link to={journey}>{title}</Link>
            ) : c.url ? (
              <a href={c.url}>{title}</a>
            ) : (
              title
            )}
          </h2>
          <div className="mine-chg-meta">
            <code>{c.repository}</code>
            {c.sha && <code title={c.sha}>{c.sha.slice(0, 7)}</code>}
            {c.author?.login && login && c.author.login.toLowerCase() !== login.toLowerCase() && (
              <span>by @{c.author.login}</span>
            )}
          </div>
        </div>
        <div className="mine-where">
          <p className={`mine-head mine-head-${head.tone} s-${head.tone}`}>
            {head.tone === "info" ? (
              icons.branch
            ) : head.tone === "wait" ? (
              <span className="mine-head-clock">{icons.clock}</span>
            ) : (
              <StatusMark tone={head.tone} />
            )}
            <span>{head.text}</span>
          </p>
          <ChangeTrack item={item} login={login} now={now} />
        </div>
        <div className="mine-acts">
          {item.actions.map((a) => (
            <ActionControl key={`${a.id}:${a.target.eventId}`} action={a} />
          ))}
          {journey && (
            <Link className="btn btn-sm" to={journey}>
              {icons.arrowRight}
              Journey
            </Link>
          )}
          {c.url && (
            <a className="btn btn-sm" href={c.url} target="_blank" rel="noreferrer">
              {icons.external}
              Open in GitHub
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          )}
        </div>
      </article>
    </li>
  );
}

// --- States from /api/me ------------------------------------------------------------------

function LinkGitHub({ me }: { me: Me }) {
  const named = me.hints.some((h) => h.code === "named_user_required");
  return (
    <Empty
      heading="h2"
      icon={icons.profile}
      title={named ? "Sign in as a named user to see your changes" : "Link your GitHub account"}
    >
      <p>
        {named
          ? "My changes follows your own pull requests and commits with your own GitHub login. This session uses a shared Afe credential, which cannot hold one. Sign in as a named Afe user, then link GitHub in Profile."
          : "My changes follows your own pull requests and commits with your own GitHub login, so you see only what GitHub already shows you. Link GitHub in Profile to start."}
      </p>
      <Link className="btn" to="/profile">
        {named ? "Open Profile" : "Link GitHub in Profile"}
      </Link>
    </Empty>
  );
}

const HINT_NEXT: Record<string, string> = {
  missing_pull_requests_permission:
    "Ask an owner of your GitHub organisation to grant the Afe app read access to pull requests.",
  missing_contents_permission:
    "Ask an owner of your GitHub organisation to grant the Afe app read access to contents.",
};

function Hints({ hints }: { hints: MeHint[] }) {
  const shown = hints.filter(
    (h) => h.code !== "github_not_linked" && h.code !== "named_user_required",
  );
  if (shown.length === 0) return null;
  return (
    <div className="mine-hints">
      {shown.map((h) => (
        <div key={h.code} className="callout mine-hint" role="note">
          {icons.info}
          <p>
            <strong>Some changes may be missing.</strong> {h.message}
            {HINT_NEXT[h.code] && <> {HINT_NEXT[h.code]}</>}
          </p>
        </div>
      ))}
    </div>
  );
}

// --- The page -------------------------------------------------------------------------------

export function MyChanges() {
  useDocumentTitle("My changes");
  const { managed } = useAccess();
  const [params, setParams] = useSearchParams();
  const filter = (CHANGE_FILTERS.find((f) => f.id === params.get("show"))?.id ??
    "all") as ChangeFilter;
  const reviewed = params.get("reviewed") === "true";
  const me = useAsync((s) => m3Api.me(s), []);
  const connections = useAsync((s) => api.connections(s), []);
  const linked =
    Boolean(me.data?.github.linked) &&
    !me.data?.hints.some((h) => h.code === "named_user_required");
  const login = me.data?.github.login ?? null;
  const key = `${linked}|${reviewed}`;
  const page = usePaged(
    key,
    () => {
      const p = new URLSearchParams({ state: "all" });
      if (reviewed) p.set("reviewed", "true");
      return p;
    },
    (p, s) =>
      linked
        ? m3Api.changes(p, s)
        : Promise.resolve({ items: [], nextCursor: null, snapshotSeq: 0 }),
    25,
  );
  const extraPages = page.items.length > 25;
  useLiveRefresh(page.reload, linked && !extraPages && !page.loading);

  const legend = legendTools(connections.data?.connections, me.data?.observedTools, managed);
  const sources = legendSources(legend);
  const counts = useMemo(() => {
    const n: Record<ChangeFilter, number> = {
      all: 0,
      open: 0,
      you: 0,
      flight: 0,
      shipped: 0,
      closed: 0,
    };
    for (const item of page.items) {
      n.all++;
      if (isOpenPr(item.change)) n.open++;
      n[changeGroup(item, login)]++;
    }
    return n;
  }, [page.items, login]);
  const list = useMemo(
    () =>
      page.items
        .map((item, i) => ({ item, i, g: changeGroup(item, login) }))
        .filter(({ item }) => matches(item, filter, login))
        .sort((a, b) => GROUP_ORDER[a.g] - GROUP_ORDER[b.g] || a.i - b.i),
    [page.items, filter, login],
  );
  const stacked = page.items.some(isLongTrack);
  const attentionIndex = list.findIndex((x) => x.g === "you");

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  let body: ReactNode;
  if (me.loading && !me.data) body = <Loading label="Loading your changes…" />;
  else if (me.error && !me.data)
    body = <ErrorBox error={me.error} onRetry={me.reload} title="Could not load your account" />;
  else if (me.data && !linked) body = <LinkGitHub me={me.data} />;
  else if (page.loading && page.items.length === 0)
    body = <Loading label="Loading your changes…" />;
  else if (page.error && page.items.length === 0)
    body = toolLinkState(page.error) ? (
      <ToolPageError error={page.error} shows="your pull requests and commits" />
    ) : (
      <ErrorBox error={page.error} onRetry={page.reload} title="Could not load your changes" />
    );
  else if (page.items.length === 0)
    body = reviewed ? (
      <Empty heading="h2" title="Nothing you reviewed yet" icon={icons.pullRequest}>
        <p>Pull requests you review appear here, with how far each has got.</p>
        <button type="button" className="btn" onClick={() => set({ reviewed: null })}>
          Show my own changes
        </button>
      </Empty>
    ) : (
      <Empty heading="h2" title="No changes yet" icon={icons.pullRequest}>
        <p>
          Your pull requests and commits appear here from the moment you open them, and follow each
          through your environments after merge. Nothing you authored is in the repositories Afe can
          see with your GitHub login yet.
        </p>
        <Link className="btn" to="/activity">
          See everyone&apos;s activity
        </Link>
      </Empty>
    );
  else
    body = (
      <>
        {list.length === 0 ? (
          <Empty
            heading="h2"
            title={`Nothing ${CHANGE_FILTERS.find((f) => f.id === filter)!.label.toLowerCase()} right now`}
          >
            <p>
              {page.hasMore
                ? "Filters apply to the changes loaded so far. Load more, or show all."
                : "Nothing matches this filter."}
            </p>
            <button type="button" className="btn" onClick={() => set({ show: null })}>
              Show all changes
            </button>
          </Empty>
        ) : (
          <ol className="mine-list glass-set" aria-label="Your changes">
            {list.map(({ item }, i) => (
              <ChangeRow
                key={`${item.change.repository}#${item.change.number ?? item.change.sha}`}
                item={item}
                login={login}
                attention={i === attentionIndex}
                stacked={stacked}
              />
            ))}
          </ol>
        )}
        {page.error && (
          <ErrorBox
            error={page.error}
            onRetry={page.reload}
            title="Could not update your changes"
          />
        )}
        {page.hasMore ? (
          <button
            type="button"
            className="btn btn-wide mine-more"
            onClick={page.loadMore}
            disabled={page.loading || page.loadingMore}
          >
            {page.loadingMore ? "Loading…" : "Load more"}
          </button>
        ) : (
          <p className="end muted small">
            That is all of your changes in the retention window ({page.items.length}).
          </p>
        )}
      </>
    );

  return (
    <div className="page mine-page">
      <header className="page-header">
        <div>
          <h1>My changes</h1>
          <p className="lede">
            Your pull requests and commits, and how far each has got in your environments, in your
            order. Picks up where GitHub&apos;s pull request inbox stops: at merge.
          </p>
        </div>
        <div className="toolbar">{linked && <LiveIndicator />}</div>
      </header>
      {sources.length > 0 && (
        <ToolLegend
          sources={sources}
          connections={legend}
          keys={
            <>
              <span>
                <span className="s-ok">
                  <StatusMark tone="ok" />
                </span>
                <StatusMark tone="warn" />
                status = solid shape + word
              </span>
              <span>
                <i className="mine-key-rail t-ghactions next-argocd" aria-hidden="true" />
                rail = tool that did the step
              </span>
            </>
          }
        />
      )}
      {me.data && linked && (
        <>
          <p className="mine-asme">
            {icons.person}
            <span>
              Signed in with GitHub as <strong>@{login}</strong>. You see and can do here exactly
              what GitHub lets you do.
            </span>
          </p>
          <Hints hints={me.data.hints} />
          <div className="mine-bar">
            <div className="seg" role="group" aria-label="Show">
              {CHANGE_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={filter === f.id}
                  onClick={() => set({ show: f.id === "all" ? null : f.id })}
                >
                  {f.label}
                  {page.items.length > 0 && <span className="seg-n">{counts[f.id]}</span>}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="me-toggle"
              aria-pressed={reviewed}
              onClick={() => set({ reviewed: reviewed ? null : "true" })}
            >
              <span className="avatar" aria-hidden="true">
                {(me.data.principal.name ?? login ?? "?").slice(0, 1).toUpperCase()}
              </span>
              Reviewed by me
            </button>
            <span className="mine-note small muted">
              Needs you first, then in flight, then shipped.
            </span>
          </div>
        </>
      )}
      {body}
    </div>
  );
}
