import { VercelOperationsPage } from "./pages/VercelOperations.tsx";
import { ArgoCdOperationsPage } from "./pages/ArgoCdOperations.tsx";
import { TerraformOperationsPage } from "./pages/TerraformOperations.tsx";
import { GitHubOperationsPage } from "./pages/GitHubOperations.tsx";
import { AccessContext, useAccess, type ProfileInfo } from "./access.tsx";
import { AccountEmailPage } from "./pages/AccountEmail.tsx";
import { UsersPage } from "./pages/Users.tsx";
import { SettingsPage } from "./pages/Settings.tsx";
import { ProfilePage } from "./pages/Profile.tsx";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Activity } from "./pages/Activity.tsx";
import { MyChanges } from "./pages/MyChanges.tsx";
import { api, ApiError, onUnauthorized, request } from "./api/client.ts";
import type { SessionInfo } from "./api/types.ts";
import { Empty, ErrorBox } from "./components.tsx";
import { BrandMark, ToolMark, icons } from "./icons.tsx";
import {
  ConnectArgoCD,
  ConnectGitHub,
  ConnectVercel,
  VercelProjectsPage,
} from "./pages/Connect.tsx";
import { ConnectionDetail, Connections } from "./pages/Connections.tsx";
import { ConnectTerraform } from "./pages/ConnectTerraform.tsx";
import { EnvironmentMatrix } from "./pages/EnvironmentMatrix.tsx";
import { DriftFindingPage } from "./pages/Drift.tsx";
import { EventDetailPage } from "./pages/EventDetail.tsx";
import { JourneyPage } from "./pages/Journey.tsx";
import { LoginPage } from "./pages/Login.tsx";
import { MappingPage } from "./pages/Mapping.tsx";
import { Timeline } from "./pages/Timeline.tsx";
import { Link, matchPath, Router, useLocation, useNavigate } from "./router.tsx";
import { ToastProvider } from "./toast.tsx";
import { useTheme, type ThemeChoice } from "./theme.ts";

/**
 * Client routes. The server serves index.html for every path under these
 * roots (CLIENT_ROUTE_ROOTS in apps/server/src/web.ts), and redirects there
 * after install flows: GitHub → /connections/<id>?connected=github or
 * /connections/github?status|error=…; Vercel → /connections/vercel/<id>/projects.
 */
export function Routes() {
  const { pathname, search } = useLocation();
  const { admin } = useAccess();
  if (pathname === "/vercel") return <VercelOperationsPage />;
  if (pathname === "/argocd") return <ArgoCdOperationsPage />;
  if (pathname === "/terraform") return <TerraformOperationsPage />;
  if (pathname === "/github") return <GitHubOperationsPage />;
  if (pathname === "/users") return <UsersPage />;
  if (pathname === "/profile") return <ProfilePage />;
  if (pathname === "/account/settings") return <SettingsPage />;
  if (!admin && /^\/connections\/(github|vercel|argocd|terraform)(\/|$)/.test(pathname))
    return <div className="page">This view is unavailable for this account.</div>;

  let m: Record<string, string> | null;
  if (pathname === "/" || pathname === "") return <MyChanges />;
  if (matchPath("/activity", pathname)) return <Activity />;
  if (matchPath("/environments", pathname)) return <EnvironmentMatrix />;
  // Events and Deployments are one Activity feed now, and Drift is a filter of it
  // (AFE-104). Old links keep working: they land on Activity with the matching
  // preset and their own filters. A journey highlight (`/events?journey=…`, linked
  // from journeys and event details) still opens the event log.
  if (matchPath("/events", pathname))
    return new URLSearchParams(search).has("journey") ? (
      <Timeline />
    ) : (
      <Redirect to={activityHref(search)} />
    );
  if ((m = matchPath("/events/:id", pathname))) return <EventDetailPage key={m.id} id={m.id!} />;
  if (matchPath("/deployments", pathname))
    return <Redirect to={activityHref(search, "deployments")} />;
  if (matchPath("/journeys", pathname)) return <JourneyPage />;
  if (matchPath("/drift", pathname)) return <Redirect to={activityHref(search, "drift")} />;
  if ((m = matchPath("/drift/:id", pathname))) return <DriftFindingPage key={m.id} id={m.id!} />;
  if (matchPath("/connections", pathname)) return <Connections />;
  if (matchPath("/settings/mapping", pathname)) return <MappingPage />;
  if (matchPath("/connections/github", pathname)) return <ConnectGitHub />;
  if (matchPath("/connections/argocd", pathname)) return <ConnectArgoCD />;
  if (matchPath("/connections/vercel", pathname)) return <ConnectVercel />;
  if (matchPath("/connections/terraform", pathname)) return <ConnectTerraform />;
  if ((m = matchPath("/connections/vercel/:id/projects", pathname)))
    return <VercelProjectsPage key={m.id} id={m.id!} />;
  if ((m = matchPath("/connections/:id", pathname)))
    return <ConnectionDetail key={m.id} id={m.id!} />;
  return (
    <div className="page">
      <Empty heading="h1" title="Page not found" icon={icons.search}>
        <p>
          This address is not a page in Afe. Your changes are on <Link to="/">My changes</Link>, and
          everything your tools did is in <Link to="/activity">Activity</Link>.
        </p>
      </Empty>
    </div>
  );
}

/**
 * Where an old Events, Deployments or Drift link lands: Activity with that kind
 * preset, keeping the link's own filters (Activity accepts every Events filter).
 */
export function activityHref(search: string, kind?: "deployments" | "drift"): string {
  const params = new URLSearchParams(search);
  if (kind) {
    params.delete("kind");
    params.set("kind", kind);
  }
  // The drift list's own filters are not Activity filters.
  if (kind === "drift") for (const k of ["severity", "status", "type"]) params.delete(k);
  const q = params.toString();
  return `/activity${q ? `?${q}` : ""}`;
}

/** Replaces the current history entry, so Back skips the old address. */
function Redirect({ to }: { to: string }) {
  const navigate = useNavigate();
  useEffect(() => navigate(to, { replace: true }), [navigate, to]);
  return null;
}

const NAV = [
  { to: "/", label: "My changes", icon: icons.pullRequest, group: "work" },
  { to: "/activity", label: "Activity", icon: icons.events, group: "work" },
  { to: "/environments", label: "Environments", icon: icons.environments, group: "work" },
  {
    to: "/github",
    label: "GitHub Actions",
    icon: icons.actions,
    group: "tools",
    tool: "ghactions",
  },
  { to: "/argocd", label: "ArgoCD", icon: icons.connections, group: "tools", tool: "argocd" },
  {
    to: "/vercel",
    label: "Vercel deployments",
    icon: icons.deployments,
    group: "tools",
    tool: "vercel",
  },
  {
    to: "/terraform",
    label: "Terraform",
    icon: icons.actions,
    group: "tools",
    tool: "terraform",
  },
  { to: "/connections", label: "Connections", icon: icons.connections, group: "setup" },
  { to: "/settings/mapping", label: "Mapping", icon: icons.mapping, group: "setup" },
] as const;

const NAV_GROUPS = [
  { id: "work", label: "Work" },
  { id: "tools", label: "Tools" },
  { id: "setup", label: "Setup" },
] as const;

function NavLink({
  to,
  label,
  icon,
  tool,
}: {
  to: string;
  label: string;
  icon: ReactNode;
  tool?: string;
}) {
  const { pathname } = useLocation();
  const active = pathname === to || pathname.startsWith(`${to}/`);
  return (
    <li>
      <Link to={to} aria-current={active ? "page" : undefined}>
        {icon}
        {label}
        {tool && <ToolMark source={tool} tile />}
      </Link>
    </li>
  );
}

const THEMES: { value: ThemeChoice; label: string; icon: ReactNode }[] = [
  { value: "system", label: "System", icon: icons.system },
  { value: "light", label: "Light", icon: icons.sun },
  { value: "dark", label: "Dark", icon: icons.moon },
];

/** System / Light / Dark, remembered in this browser (theme.ts). */
function ThemeSwitch() {
  const [theme, setTheme] = useTheme();
  return (
    <div className="theme-switch" role="group" aria-label="Theme">
      {THEMES.map((t) => (
        <button
          key={t.value}
          type="button"
          aria-pressed={theme === t.value}
          onClick={() => setTheme(t.value)}
          title={`${t.label} theme`}
        >
          {t.icon}
          {t.label}
        </button>
      ))}
    </div>
  );
}

function Nav({
  session,
  profile,
  onLogout,
}: {
  session: SessionInfo | null;
  profile: ProfileInfo | null;
  onLogout: () => void;
}) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);
  const admin = session?.principal.roles.includes("admin") ?? false;
  const name = session?.principal.name ?? (admin ? "Administrator" : "Viewer");
  return (
    <header className={open ? "sidebar open" : "sidebar"}>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="sidebar-top">
        <Link to="/" className="brand" aria-label="Afe home">
          <BrandMark />
        </Link>
        <button
          type="button"
          className="btn btn-ghost btn-icon nav-toggle"
          aria-expanded={open}
          aria-controls="main-nav"
          aria-label="Menu"
          onClick={() => setOpen((o) => !o)}
        >
          {icons.menu}
        </button>
      </div>
      <nav aria-label="Main" id="main-nav">
        {NAV_GROUPS.map((g) => {
          const groupItems = NAV.filter(
            (n) =>
              n.group === g.id &&
              (n.to !== "/argocd" ||
                !session?.principal.managedUser ||
                profile?.tools.some((t) => t.tool === "argocd")),
          );
          if (groupItems.length === 0) return null;
          return (
            <div className="nav-group" key={g.id}>
              <p className="nav-heading" id={`nav-${g.id}`}>
                {g.label}
              </p>
              <ul aria-labelledby={`nav-${g.id}`}>
                {groupItems.map((n) => (
                  <NavLink key={n.to} {...n} />
                ))}
              </ul>
            </div>
          );
        })}
        <div className="nav-group">
          <p className="nav-heading" id="nav-account">
            Account
          </p>
          <ul aria-labelledby="nav-account">
            <NavLink to="/profile" label="Profile" icon={icons.profile} />
            {admin && <NavLink to="/users" label="Users" icon={icons.users} />}
            {admin && <NavLink to="/account/settings" label="Settings" icon={icons.settings} />}
          </ul>
        </div>
      </nav>
      {session && (
        <div className="session">
          <ThemeSwitch />
          <div className="session-row">
            <span className="avatar" aria-hidden="true">
              {name.slice(0, 1).toUpperCase()}
            </span>
            <span className="session-who">
              <span className="session-name">{name}</span>
              <span className="session-role">
                {admin ? "Admin" : session.principal.managedUser ? "Member" : "Viewer (read-only)"}
              </span>
            </span>
            {session.principal.kind === "session" && (
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={onLogout}
                aria-label="Sign out"
                title="Sign out"
              >
                {icons.signOut}
              </button>
            )}
          </div>
        </div>
      )}
    </header>
  );
}

/**
 * Session state (ADR 0006): the app asks `GET /api/session` once; when it, or
 * any later API call, answers 401 the login screen is shown. Until then the
 * app renders normally (no flash of the login screen for a signed-in user).
 */
type AuthState =
  { status: "unknown" } | { status: "anonymous" } | { status: "signed-in"; session: SessionInfo };

function Shell() {
  const [sessionError, setSessionError] = useState<Error | null>(null);
  const [profile, setProfile] = useState<ProfileInfo | null>(null);
  const [auth, setAuth] = useState<AuthState>({ status: "unknown" });
  const { pathname } = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    const off = onUnauthorized(() => setAuth({ status: "anonymous" }));
    const ctrl = new AbortController();
    api
      .session(ctrl.signal)
      .then((session) => {
        // Ignore unexpected bodies (e.g. a proxy page); 401s are handled below.
        if (Array.isArray(session?.principal?.roles)) setAuth({ status: "signed-in", session });
        else setSessionError(new Error("The server sent an invalid session response."));
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 401) setAuth({ status: "anonymous" });
        else if (!(err instanceof DOMException && err.name === "AbortError"))
          setSessionError(err instanceof Error ? err : new Error("Could not load session."));
      });
    return () => {
      off();
      ctrl.abort();
    };
  }, []);

  useEffect(() => {
    setProfile(null);
    if (auth.status !== "signed-in" || !auth.session.principal.managedUser) return;
    const ctrl = new AbortController();
    void request<ProfileInfo>("GET", "/api/profile", undefined, ctrl.signal)
      .then(setProfile)
      .catch(() => {});
    return () => ctrl.abort();
  }, [auth]);

  // Signed in already: the login URL just continues to the app.
  useEffect(() => {
    if (auth.status === "signed-in" && pathname === "/login") {
      navigate("/", { replace: true });
    }
  }, [auth.status, pathname, navigate]);

  const logout = useCallback(() => {
    void api
      .logout()
      .catch(() => {})
      .finally(() => setAuth({ status: "anonymous" }));
  }, []);

  if (pathname === "/account/accept" || pathname === "/account/reset")
    return (
      <main id="main" tabIndex={-1}>
        <AccountEmailPage key={pathname} redeem={pathname === "/account/accept"} />
      </main>
    );

  if (auth.status === "anonymous" || (auth.status === "unknown" && pathname === "/login")) {
    return (
      <main id="main" tabIndex={-1}>
        <LoginPage onLogin={(session) => setAuth({ status: "signed-in", session })} />
      </main>
    );
  }
  return (
    <div className="app">
      <Nav
        session={auth.status === "signed-in" ? auth.session : null}
        profile={profile}
        onLogout={logout}
      />
      <main id="main" tabIndex={-1}>
        {auth.status === "unknown" ? (
          sessionError ? (
            <div className="shell-state">
              <ErrorBox
                error={sessionError}
                onRetry={() => window.location.reload()}
                title="Could not load your session"
              />
            </div>
          ) : (
            <p className="state shell-state">Loading session…</p>
          )
        ) : (
          <AccessContext.Provider value={{ session: auth.session, profile }}>
            <Routes />
          </AccessContext.Provider>
        )}
      </main>
    </div>
  );
}

export function App() {
  return (
    <Router>
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </Router>
  );
}
