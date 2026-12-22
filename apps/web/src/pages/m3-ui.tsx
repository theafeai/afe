/**
 * Building blocks shared by My changes (AFE-103) and Activity (AFE-104): the
 * legend's tools, the live refresh, short times and actions shown with whether the
 * person may take them.
 */
import { useEffect, useId, useRef, type ReactNode } from "react";
import type { ConnectionWithHealth } from "../api/types.ts";
import { webTool, type ChangeAction, type ObservedTool } from "../api/m3.ts";
import type { LegendConnection } from "../components.tsx";
import { icons } from "../icons.tsx";

/**
 * The legend's view of the connections. A GitHub connection also brings GitHub
 * Actions, which is its own tool on screen (ADR 0021 decision 1, AFE-105), with the
 * same connection status.
 */
export function legendConnections(
  connections: readonly ConnectionWithHealth[] | null | undefined,
): LegendConnection[] {
  const out: LegendConnection[] = [];
  for (const c of connections ?? []) {
    out.push({ source: c.source, status: c.status });
    if (c.source === "github") out.push({ source: "ghactions", status: c.status });
  }
  return out;
}

/**
 * The legend's view of the tools for one person. The connections list is for
 * administrators and arrives empty for a managed user, who gets the tools `/api/me`
 * says they may see (AFE-103). Without that field the tools are unknown, and the
 * legend falls back to whatever the connections say.
 */
export function legendTools(
  connections: readonly ConnectionWithHealth[] | null | undefined,
  observed: readonly ObservedTool[] | null | undefined,
  managed: boolean,
): LegendConnection[] {
  if (!managed || !observed) return legendConnections(connections);
  return observed.map((t) => ({
    source: webTool(t.tool),
    status: t.state === "observing" ? "active" : "not_observing",
  }));
}

/** The tools on screen for a set of connections, in a stable order, without repeats. */
export function legendSources(connections: readonly LegendConnection[]): string[] {
  const order = ["github", "ghactions", "argocd", "vercel", "terraform", "afe"];
  const set = new Set(connections.map((c) => c.source));
  return [...order.filter((t) => set.has(t)), ...[...set].filter((t) => !order.includes(t))];
}

/**
 * Calls `refresh` every `ms` while the page is visible and `enabled`, so a screen
 * that shows the LiveIndicator stays current without a manual reload.
 */
export function useLiveRefresh(refresh: () => void, enabled: boolean, ms = 30_000) {
  const ref = useRef(refresh);
  ref.current = refresh;
  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => {
      if (document.visibilityState !== "hidden") ref.current();
    }, ms);
    return () => window.clearInterval(id);
  }, [enabled, ms]);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "16:44" today, "Mon 16:44" this week, otherwise "24 Nov". */
export function shortTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  if (now.getTime() - d.getTime() < 6 * 86_400_000)
    return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${hm}`;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

const ACTION_ICON: Record<string, ReactNode> = {
  rerun: icons.rerun,
  sync: icons.rerun,
};

function actionIcon(id: string) {
  const key = Object.keys(ACTION_ICON).find((k) => id.includes(k));
  return key ? ACTION_ICON[key] : null;
}

/**
 * An operation from the catalog (`actions[]`), shown with whether the person may take
 * it, before any click. M3 shows these and carries each one's target (the run, and the
 * connection that observed it) for the prepare/confirm flow M4 wires; until then an
 * allowed action says it is coming in M4. A disallowed one says why, with a lock.
 */
export function ActionControl({ action }: { action: ChangeAction }) {
  const id = useId();
  const reason = action.allowed ? "Coming in M4" : (action.reason ?? "Not allowed for you");
  return (
    <span
      className="action-off"
      data-action={action.id}
      data-target-kind={action.target.kind}
      data-target-event={action.target.eventId}
      {...(action.target.connectionId
        ? { "data-target-connection": action.target.connectionId }
        : {})}
    >
      <button
        type="button"
        className="btn btn-sm"
        aria-disabled="true"
        aria-describedby={id}
        title={reason}
        onClick={(e) => e.preventDefault()}
      >
        {actionIcon(action.id)}
        {action.label}
      </button>
      <span className="why-not" id={id}>
        {action.allowed ? icons.clock : icons.lock}
        {reason}
      </span>
    </span>
  );
}
