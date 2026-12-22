/**
 * Activity (AFE-104): one feed of everything the connected tools did, newest first.
 * It replaces the Events and Deployments pages and carries drift and observation
 * gaps inline. Rows are rolled up per activity ("N updates"), deployments list the
 * changes they carried, and the feed pages with the keyset cursor. Filters live in
 * the URL with the API's own parameter names, so a filtered feed can be shared.
 */
import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useAccess } from "../access.tsx";
import { api } from "../api/client.ts";
import { environmentsApi } from "../api/environments.ts";
import { apiTool, m3Api, webTool, type ActivityItem, type ActivityKind } from "../api/m3.ts";
import {
  Empty,
  ErrorBox,
  GapBanners,
  LiveIndicator,
  Loading,
  OutcomeBadge,
  StatusMark,
  StatusWord,
  ToolBadge,
  ToolLegend,
  toolLabel,
  useAsync,
  useDocumentTitle,
} from "../components.tsx";
import { RANGE_PRESETS } from "../filters.ts";
import { dayKey, formatDateTime, formatDay, formatRelative, humanize } from "../format.ts";
import { ToolMark, icons } from "../icons.tsx";
import { Link, useSearchParams } from "../router.tsx";
import { usePaged } from "../usePaged.ts";
import { EnvironmentChip } from "./environments-ui.tsx";
import { legendSources, legendTools, shortTime, useLiveRefresh } from "./m3-ui.tsx";
import "./Activity.css";

/** The kind presets: one choice, or all. `/deployments` and `/drift` land on theirs. */
export const KIND_PRESETS: { id: ActivityKind | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "deployments", label: "Deployments" },
  { id: "runs", label: "Runs" },
  { id: "approvals", label: "Approvals" },
  { id: "changes", label: "Pushes and PRs" },
  { id: "drift", label: "Drift" },
  { id: "gaps", label: "Gaps" },
  { id: "actions", label: "Other" },
];

const KIND_WORD: Record<ActivityKind, string> = {
  deployments: "Deployment",
  runs: "Run",
  approvals: "Approval",
  changes: "Code",
  drift: "Drift",
  gaps: "Gap",
  actions: "Other",
};

const OUTCOME_CHOICES = ["succeeded", "failed", "in_progress", "pending", "cancelled"];

/** URL → API parameters: the same names, with a relative `range` resolved to `from`. */
export function activityApiParams(
  search: URLSearchParams,
  now: Date = new Date(),
): URLSearchParams {
  const p = new URLSearchParams(search);
  const range = RANGE_PRESETS.find((r) => r.id === p.get("range"));
  p.delete("range");
  if (range && !p.has("from")) p.set("from", new Date(now.getTime() - range.ms).toISOString());
  return p;
}

// --- Rows -------------------------------------------------------------------------------

function itemHref(item: ActivityItem): { internal: boolean; href: string } {
  if (item.url && /^https?:\/\//.test(item.url)) return { internal: false, href: item.url };
  if (item.url && item.url.startsWith("/")) return { internal: true, href: item.url };
  return { internal: true, href: `/events/${encodeURIComponent(item.id)}` };
}

function Carried({ changes }: { changes: ActivityItem["changes"] }) {
  if (changes.length === 0) return null;
  return (
    <span className="act-carried">
      <span className="muted">
        {changes.length > 1 ? `carried ${changes.length} changes:` : "carried"}
      </span>{" "}
      {changes.map((c, i) => (
        <span key={`${c.repository ?? ""}@${c.sha}`} title={c.title ?? c.sha}>
          {i > 0 && ", "}
          <code>
            {c.number
              ? `${c.repository?.split("/").pop() ?? ""}#${c.number}`
              : `${c.repository ? `${c.repository.split("/").pop()}@` : ""}${c.sha.slice(0, 7)}`}
          </code>
        </span>
      ))}
    </span>
  );
}

/** The connection of a gap by its name; the API's `connection` is an id, never shown. */
function gapConnection(gap: NonNullable<ActivityItem["gap"]>): string {
  return gap.connectionName ? `“${gap.connectionName}”` : "this connection";
}

export function ActivityRow({ item }: { item: ActivityItem }) {
  const tool = webTool(item.tool);
  const href = itemHref(item);
  const running = item.outcome === "in_progress";
  const cls = `act-row t-${tool}${item.drift ? " act-drift" : ""}${item.gap ? " act-gap" : ""}${running ? " act-running" : ""}`;
  const updates =
    item.transitions > 1 || item.earlierUpdates > 0 ? (
      <span
        className="badge act-updates"
        title={`First seen ${formatDateTime(item.firstAt)}${item.earlierUpdates ? `; ${item.earlierUpdates} earlier updates are older than this page` : ""}`}
      >
        {item.transitions + item.earlierUpdates} updates
      </span>
    ) : null;
  const content = (
    <>
      <time className="act-time" dateTime={item.occurredAt} title={formatDateTime(item.occurredAt)}>
        {shortTime(item.occurredAt)}
      </time>
      <span className="act-node" aria-hidden="true">
        {item.gap ? statusTriangle : <ToolMark source={tool} />}
      </span>
      <span className="act-main">
        <span className="act-title">
          <span className="act-kind">{KIND_WORD[item.kind] ?? humanize(item.kind)}</span>
          <strong>{item.title}</strong>
          {item.placement && (item.placement.service || item.placement.environment) && (
            <span className="act-where">
              {item.placement.service && <span className="act-svc">{item.placement.service}</span>}
              {item.placement.service && item.placement.environment && icons.arrowRight}
              {item.placement.environment && (
                <EnvironmentChip
                  name={item.placement.environment}
                  productionLike={item.placement.productionLike}
                />
              )}
            </span>
          )}
          {item.drift ? (
            <StatusWord tone={item.drift.severity} className="severity">
              {item.drift.severity === "bad" ? "drift, high" : "drift"}
            </StatusWord>
          ) : item.gap ? (
            <span className="badge gap-badge">{item.gap.until ? "gap closed" : "gap open"}</span>
          ) : (
            <OutcomeBadge outcome={item.outcome} />
          )}
          {updates}
        </span>
        <span className="act-meta">
          {item.actor?.name && (
            <span>
              <span className="muted">by</span> {item.actor.name}
            </span>
          )}
          <Carried changes={item.changes} />
          <code className="act-action">{item.action}</code>
        </span>
        {item.drift && <span className="act-note">{item.drift.summary}</span>}
        {item.gap && (
          <span className="act-note">
            {item.gap.until
              ? `Afe could not observe ${gapConnection(item.gap)} from ${formatDateTime(item.gap.since)} to ${formatDateTime(item.gap.until)}; a backfill re-reads that period.`
              : `Events from ${gapConnection(item.gap)} since ${formatDateTime(item.gap.since)} (${formatRelative(item.gap.since)}) may be missing.`}
          </span>
        )}
      </span>
      <span className="act-badges">
        <ToolBadge source={tool} />
      </span>
    </>
  );
  return (
    <li className={cls} data-tool={tool}>
      {href.internal ? (
        <Link to={href.href} className="act-link">
          {content}
        </Link>
      ) : (
        <a href={href.href} className="act-link" target="_blank" rel="noreferrer">
          {content}
        </a>
      )}
    </li>
  );
}

const statusTriangle = <StatusMark tone="warn" />;

function Feed({ items }: { items: ActivityItem[] }) {
  const groups: { key: string; label: string; items: ActivityItem[] }[] = [];
  for (const it of items) {
    const key = dayKey(it.occurredAt);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      g = { key, label: formatDay(it.occurredAt), items: [] };
      groups.push(g);
    }
    g.items.push(it);
  }
  return (
    <div className="act-feed glass-set">
      {groups.map((g) => (
        <section key={g.key} className="day" aria-label={g.label}>
          <h2 className="day-heading">{g.label}</h2>
          <ol className="act-list glass-2">
            {g.items.map((it) => (
              <ActivityRow key={it.activityId || it.id} item={it} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

// --- Filters ----------------------------------------------------------------------------------

function ActivityFilters({
  params,
  set,
  tools,
  environments,
  initial,
  shown,
  more,
}: {
  params: URLSearchParams;
  set: (patch: Record<string, string | string[] | null>) => void;
  tools: string[];
  environments: string[];
  initial: string;
  shown: number;
  more: boolean;
}) {
  const id = useId();
  const kinds = params.getAll("kind");
  const preset = kinds.length === 0 ? "all" : kinds.length === 1 ? kinds[0] : null;
  const chosen = params.getAll("tool").map(webTool);
  const me = params.get("me") === "true";
  const [actor, setActor] = useState(params.get("actor") ?? "");
  useEffect(() => setActor(params.get("actor") ?? ""), [params]);
  const env = params.get("environment") ?? "";
  const outcome = params.get("outcome") ?? "";

  const toggleTool = (t: string) => {
    const on = chosen.length === 0 ? [...tools] : [...chosen];
    const next = on.includes(t) ? on.filter((x) => x !== t) : [...on, t];
    set({
      tool: next.length === 0 || tools.every((x) => next.includes(x)) ? null : next.map(apiTool),
    });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    set({ actor: actor.trim() || null });
  };
  return (
    <form className="filters act-filters" aria-label="Filters" onSubmit={submit}>
      <div className="act-ftype">
        <div className="seg" role="group" aria-label="Kind">
          {KIND_PRESETS.map((k) => (
            <button
              key={k.id}
              type="button"
              aria-pressed={preset === k.id}
              onClick={() => set({ kind: k.id === "all" ? null : [k.id] })}
            >
              {k.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="me-toggle"
          aria-pressed={me}
          onClick={() => set({ me: me ? null : "true" })}
        >
          <span className="avatar" aria-hidden="true">
            {initial}
          </span>
          Only mine
        </button>
      </div>
      {tools.length > 0 && (
        <div className="act-tools" role="group" aria-labelledby={`${id}-tool`}>
          <span className="act-flabel" id={`${id}-tool`}>
            Tool
          </span>
          {tools.map((t) => (
            <button
              key={t}
              type="button"
              className={`act-tchip t-${t}`}
              data-tool={t}
              aria-pressed={chosen.length === 0 || chosen.includes(t)}
              onClick={() => toggleTool(t)}
            >
              <ToolMark source={t} tile />
              {toolLabel(t)}
            </button>
          ))}
        </div>
      )}
      <div className="act-frow">
        <div className="field">
          <label htmlFor={`${id}-env`}>Environment</label>
          <select
            id={`${id}-env`}
            value={env}
            onChange={(e) => set({ environment: e.target.value || null })}
          >
            <option value="">Any</option>
            {[...new Set([...environments, ...(env ? [env] : [])])].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-out`}>Outcome</label>
          <select
            id={`${id}-out`}
            value={outcome}
            onChange={(e) => set({ outcome: e.target.value || null })}
          >
            <option value="">Any</option>
            {[...new Set([...OUTCOME_CHOICES, ...(outcome ? [outcome] : [])])].map((o) => (
              <option key={o} value={o}>
                {humanize(o)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-actor`}>Actor</label>
          <input
            id={`${id}-actor`}
            value={actor}
            placeholder="login, e.g. dan-o"
            autoComplete="off"
            onChange={(e) => setActor(e.target.value)}
            onBlur={() => {
              if (actor.trim() !== (params.get("actor") ?? ""))
                set({ actor: actor.trim() || null });
            }}
          />
        </div>
        <span className="act-count" aria-live="polite">
          {shown} shown{more ? ", more to load" : ""}
        </span>
      </div>
    </form>
  );
}

// --- The page -----------------------------------------------------------------------------------

const FILTER_KEYS = ["kind", "tool", "me", "environment", "outcome", "actor"];

export function Activity() {
  useDocumentTitle("Activity");
  const { managed, session, visibleTool } = useAccess();
  const [params, setParams] = useSearchParams();
  const key = params.toString();
  const connections = useAsync((s) => api.connections(s), []);
  // Only a managed person needs `/api/me` here: their connections list is empty.
  const me = useAsync((s) => (managed ? m3Api.me(s) : Promise.resolve(null)), [managed]);
  const envState = useAsync((s) => environmentsApi.state(s), []);
  const page = usePaged(
    key,
    () => activityApiParams(new URLSearchParams(key)),
    (p, s) => m3Api.activity(p, s),
  );
  const extraPages = page.items.length > 50;
  useLiveRefresh(page.reload, !extraPages && !page.loading);

  const legend = legendTools(connections.data?.connections, me.data?.observedTools, managed);
  const sources = legendSources(legend);
  // `observedTools` is already what a managed person may see (ADR 0020). Without it,
  // keep to the tools their own logins reach; GitHub Actions comes with GitHub.
  const mayShow = (t: string) =>
    Boolean(me.data?.observedTools) || visibleTool(t === "ghactions" ? "github" : t);
  const tools =
    sources.length > 0 ? [...sources.filter((t) => t !== "afe" && mayShow(t)), "afe"] : [];
  const environments = useMemo(() => {
    const cols = envState.data?.environments ?? [];
    const named = cols
      .filter((e) => !e.unmapped)
      .sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9))
      .map((e) => e.name);
    if (named.length > 0) return named;
    return [
      ...new Set(
        page.items.flatMap((i) => (i.placement?.environment ? [i.placement.environment] : [])),
      ),
    ];
  }, [envState.data, page.items]);
  const filtered = FILTER_KEYS.some((k) => params.has(k));

  const set = (patch: Record<string, string | string[] | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      next.delete(k);
      if (Array.isArray(v)) for (const x of v) next.append(k, x);
      else if (v !== null) next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  const clear = () => {
    const next = new URLSearchParams(params);
    for (const k of FILTER_KEYS) next.delete(k);
    setParams(next, { replace: true });
  };

  let body: ReactNode;
  if (page.loading && page.items.length === 0) body = <Loading label="Loading activity…" />;
  else if (page.error && page.items.length === 0)
    body = <ErrorBox error={page.error} onRetry={page.reload} title="Could not load activity" />;
  else if (page.items.length === 0)
    body = filtered ? (
      <Empty heading="h2" title="No activity matches these filters">
        <p>Widen the filters or clear them to see everything your tools did.</p>
        <button type="button" className="btn" onClick={clear}>
          Clear filters
        </button>
      </Empty>
    ) : managed ? (
      <Empty heading="h2" title="No activity you can see yet" icon={icons.events}>
        <p>
          Afe shows what your own tool logins can see. Link your accounts in{" "}
          <Link to="/profile">Profile</Link>, or ask your administrator for access.
        </p>
      </Empty>
    ) : connections.data && connections.data.connections.length === 0 ? (
      <Empty heading="h2" title="Nothing recorded yet" icon={icons.events}>
        <p>
          Afe records activity once a tool is connected.{" "}
          <Link to="/connections">Connect GitHub, Argo CD, Vercel or Terraform</Link> to start.
        </p>
      </Empty>
    ) : (
      <Empty heading="h2" title="No activity recorded yet" icon={icons.events}>
        <p>
          Your connections have not delivered anything so far. Check their{" "}
          <Link to="/connections">health</Link>; deployments, runs and pushes appear here as they
          happen.
        </p>
      </Empty>
    );
  else
    body = (
      <>
        <Feed items={page.items} />
        {page.error && (
          <ErrorBox error={page.error} onRetry={page.reload} title="Could not update activity" />
        )}
        {page.hasMore ? (
          <button
            type="button"
            className="btn btn-wide act-more"
            onClick={page.loadMore}
            disabled={page.loading || page.loadingMore}
          >
            {page.loadingMore ? "Loading…" : "Load more"}
          </button>
        ) : (
          <p className="end muted small">
            End of the feed for these filters ({page.items.length}). Older events are deleted after
            the retention window.
          </p>
        )}
      </>
    );

  const name = session?.principal.name ?? "Me";
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Activity</h1>
          <p className="lede">
            Everything your connected tools did, newest first: deployments, runs, approvals and
            pushes, with drift and observation gaps inline. Events older than the retention window
            are deleted.
          </p>
        </div>
        <div className="toolbar">
          <LiveIndicator />
        </div>
      </header>
      {sources.length > 0 && (
        <ToolLegend
          sources={sources}
          connections={legend}
          keys={
            <>
              <span>
                <i className="key-gap" aria-hidden="true" />
                observation gap
              </span>
              <span>
                <i className="act-key-drift" aria-hidden="true" />
                drift
              </span>
              <span>
                <span className="s-ok">
                  <StatusMark tone="ok" />
                </span>
                <StatusMark tone="warn" />
                status = solid shape + word
              </span>
            </>
          }
        />
      )}
      {connections.data && <GapBanners connections={connections.data.connections} />}
      {connections.error && (
        <div className="callout callout-gap" role="status">
          Could not load connection health ({connections.error.message}), so open observation gaps
          cannot be shown. Data may be missing.
        </div>
      )}
      <ActivityFilters
        params={params}
        set={set}
        tools={tools}
        environments={environments}
        initial={name.slice(0, 1).toUpperCase()}
        shown={page.items.length}
        more={page.hasMore}
      />
      {page.loading && page.items.length > 0 && !page.loadingMore && (
        <span className="sr-only" role="status">
          Refreshing activity
        </span>
      )}
      {body}
    </div>
  );
}
