"use client";
import type { Session, ApiResponse, Project, Paginated, Metric, NumericMetric, AnalyticsData, ChartSeries, View } from "../lib/types";


import { useEffect, useMemo, useState } from "react";
import { QueryClient, QueryClientProvider, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { request, toError, number, milliseconds, dateTime } from "../lib/api";
import { Alerts, DeadLetters } from "./Operations";
import Auth from "./Auth";
import Events from "./Events";
import Settings, { ProjectForm } from "./Settings";
import { Alert, Chart, Empty, Icon, Loading, Panel, Stat } from "./ui";

const views: View[] = ["overview", "traffic", "latency", "errors", "endpoints", "events", "alerts", "deadletters", "settings"];
const titles = { overview: "Project overview", traffic: "Request traffic", latency: "Latency", errors: "Errors", endpoints: "Endpoints", events: "Raw events", alerts: "Alert rules & incidents", deadletters: "Dead letters", settings: "Project settings" };
const descriptions = {
  alerts: "Detect sustained changes in API errors, latency, and volume.", deadletters: "Inspect and recover failed telemetry events.",
  overview: "A clear picture of your API’s activity and performance.", traffic: "Understand request volume across your application.",
  latency: "Track response times and the requests at the tail.", errors: "Find failing endpoints and their HTTP status codes.",
  endpoints: "Compare the routes your application depends on.", events: "Inspect the individual requests behind your metrics.", settings: "Manage your project and its telemetry access.",
};
const trafficSeries: ChartSeries[] = [{ key: "requestCount", label: "Requests", color: "#087f70" }];
const latencySeries: ChartSeries[] = [{ key: "averageLatencyMs", label: "Average", color: "#087f70" }, { key: "p95Ms", label: "P95", color: "#b27a25" }, { key: "p99Ms", label: "P99", color: "#6f66ac" }];

function EndpointTable({ rows = [], compact = false }: { rows?: Metric[]; compact?: boolean }) {
  const [sort, setSort] = useState<NumericMetric>("requestCount");
  if (!rows.length) return <Empty title="No endpoint metrics yet" />;
  const sorted = [...rows].sort((a, b) => b[sort] - a[sort]);
  return <><div className="table-scroll"><table><thead><tr><th>Endpoint</th>{[["requestCount", "Requests"], ["averageLatencyMs", "Avg latency"], ["p95Ms", "P95"], ["errorRate", "Error rate"]].map(([key, label]) => <th key={key}><button className={`sort-button ${sort === key ? "active" : ""}`} onClick={() => setSort(key as NumericMetric)}>{label}{sort === key && " ↓"}</button></th>)}</tr></thead><tbody>{(compact ? sorted.slice(0, 5) : sorted).map(row => <tr key={`${row.method}:${row.endpoint}`}><td><span className="method">{row.method}</span><code>{row.endpoint}</code></td><td>{number(row.requestCount)}</td><td>{milliseconds(row.averageLatencyMs)}</td><td>{milliseconds(row.p95Ms)}</td><td><span className={`badge ${row.errorRate > 0 ? "bad" : "good"}`}>{number(row.errorRate)}%</span></td></tr>)}</tbody></table></div></>;
}

function Application() {
  const client = useQueryClient();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<View>("overview");
  const [selectedId, setSelectedId] = useState("");
  const [range, setRange] = useState("24");
  const [environment, setEnvironment] = useState("");
  const [create, setCreate] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const user = session?.user;

  useEffect(() => {
    let mounted = true;
    request<ApiResponse<Session>>("/auth/me").then(result => { if (mounted) setSession(result.data); }).catch(error => {
      if (!mounted) return;
      setSession(null); if (error.status !== 401) setNotice(toError(error).message);
    });
    const expired = () => { setSession(null); setSelectedId(""); setNotice("Your session expired. Please sign in again."); client.clear(); };
    window.addEventListener("session-expired", expired);
    return () => { mounted = false; window.removeEventListener("session-expired", expired); };
  }, [client]);

  const projects = useInfiniteQuery({
    queryKey: ["projects", user?.id], enabled: Boolean(user), initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => request<Paginated<Project>>(`/projects?page=${pageParam}&limit=100`, { signal }),
    getNextPageParam: last => last.pagination.page < last.pagination.totalPages ? last.pagination.page + 1 : undefined,
  });
  const allProjects = useMemo(() => projects.data?.pages.flatMap(page => page.data) || [], [projects.data]);
  const project = allProjects.find(project => project.id === selectedId) || (!selectedId ? allProjects[0] : null);
  const projectId = project?.id;
  const canView = Boolean(user?.permissions?.canViewAnalytics);
  const filters = useMemo(() => {
    const to = new Date(), from = new Date(to.getTime() - Number(range) * 3600000);
    return { from: from.toISOString(), to: to.toISOString(), ...(environment ? { environment } : {}) };
  }, [range, environment, refresh, projectId, view]);

  function analytics<K extends keyof AnalyticsData>(kind: K, enabled: boolean) {
    return {
      queryKey: [kind, user?.id, projectId, range, environment], enabled: Boolean(projectId && canView && enabled),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const to = new Date(), from = new Date(to.getTime() - Number(range) * 3600000);
        const query = new URLSearchParams({ projectId: projectId!, from: from.toISOString(), to: to.toISOString(), ...(environment ? { environment } : {}) });
        return request<ApiResponse<AnalyticsData[K]>>(`/analytics/${kind}?${query}`, { signal });
      }, refetchInterval: 15000,
    };
  }
  const overview = useQuery(analytics("overview", ["overview", "traffic", "latency", "errors"].includes(view)));
  const metrics = useQuery(analytics("metrics", ["overview", "traffic", "latency"].includes(view)));
  const endpoints = useQuery(analytics("endpoints", ["overview", "endpoints"].includes(view)));
  const errors = useQuery(analytics("errors", view === "errors"));
  const stats = overview.data?.data.overview;
  const updating = [overview, metrics, endpoints, errors, projects].some(query => query.isFetching);
  const relevantQueries = view === "endpoints" ? [endpoints] : view === "errors" ? [overview, errors] : view === "latency" || view === "traffic" ? [overview, metrics] : [overview, metrics, endpoints];
  const currentError = relevantQueries.find(query => query.error)?.error;

  if (session === undefined) return <main className="boot"><span className="brand-mark"><Icon name="pulse" size={26} /></span><Loading /></main>;
  if (!session || !user) return <Auth notice={notice} onSession={value => { client.clear(); setSession(value); setSelectedId(""); setNotice(null); setView("overview"); }} />;

  async function logout() {
    setLoggingOut(true);
    try { await request("/auth/logout", { method: "POST" }); client.clear(); setSession(null); setSelectedId(""); setNotice(null); }
    catch (error) { setNotice(toError(error).message); }
    finally { setLoggingOut(false); }
  }
  function refreshData() { setRefresh(value => value + 1); client.invalidateQueries(); }

  return <div className="shell"><aside className="sidebar"><a href="/" className="brand"><span className="brand-mark"><Icon name="pulse" size={25} /></span>API Monitor</a><div className="workspace"><span className="workspace-avatar">{(session.organization?.name || "W").slice(0, 1)}</span><div><strong>{session.organization?.name || "Workspace"}</strong><small>{user.role === "client_admin" ? "Admin workspace" : "Viewer workspace"}</small></div></div><span className="nav-label">WORKSPACE</span><nav aria-label="Dashboard">{views.map(tab => <button key={tab} className={`nav-item ${view === tab ? "selected" : ""}`} aria-current={view === tab ? "page" : undefined} onClick={() => { setView(tab); if (tab !== "events" && Number(range) > 168) setRange("24"); setNotice(null); }}><Icon name={tab} />{tab === "events" ? "Raw events" : tab === "deadletters" ? "Dead letters" : tab[0].toUpperCase() + tab.slice(1)}{view === tab && <span className="nav-dot" />}</button>)}</nav><div className="sidebar-bottom"><div className="sidebar-note"><span className="status-dot" />Metrics refresh every 15s</div><div className="account"><span className="user-avatar">{user.username.slice(0, 2).toUpperCase()}</span><div><strong>{user.username}</strong><small>{user.email}</small></div><button className="icon-button" onClick={logout} disabled={loggingOut} aria-label="Sign out"><Icon name="logout" /></button></div></div></aside>
  <main className="main"><header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <strong>{project?.name || "Projects"}</strong></div><div className="topbar-right"><span className="badge neutral">{user.role === "client_admin" ? "Admin" : "Viewer"}</span><span className="topbar-avatar">{user.username.slice(0, 1).toUpperCase()}</span></div></header><div className="content"><div className="page-heading"><div><span className="eyebrow">{project?.slug || "YOUR WORKSPACE"}</span><h1>{titles[view]}</h1><p>{descriptions[view]}</p></div>{user.role === "client_admin" && <button className="button secondary" onClick={() => setCreate(true)}><Icon name="plus" size={17} />New project</button>}</div><Alert error={notice} />
    <div className="toolbar"><label className="project-select">Project<select aria-label="Select project" value={projectId || ""} onChange={event => setSelectedId(event.target.value)} disabled={!allProjects.length}><option value="" disabled>Select a project</option>{allProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>{projects.hasNextPage && <button className="text-button" onClick={() => projects.fetchNextPage()} disabled={projects.isFetchingNextPage}>Load more projects</button>}<div className="toolbar-spacer" />{!["settings", "alerts", "deadletters"].includes(view) && <><label className="filter-label">Environment<select aria-label="Environment" value={environment} onChange={event => setEnvironment(event.target.value)}><option value="">All environments</option>{["production", "staging", "development", "testing"].map(value => <option key={value}>{value}</option>)}</select></label><label className="filter-label">Time range<select aria-label="Time range" value={range} onChange={event => setRange(event.target.value)}><option value="1">Last hour</option><option value="24">Last 24 hours</option><option value="168">Last 7 days</option>{view === "events" && <option value="720">Last 30 days</option>}</select></label></>}<button className="icon-button refresh" onClick={refreshData} disabled={updating} aria-label="Refresh data"><Icon name="refresh" /></button></div>
    {projects.isPending ? <Loading /> : projects.error ? <Alert error={projects.error} /> : !project ? <Panel title="Start monitoring"><Empty title="Create your first project">Group your application’s telemetry, then generate an API key to connect it.</Empty>{user.role === "client_admin" && <div className="empty-action"><button className="button primary" onClick={() => setCreate(true)}><Icon name="plus" />Create project</button></div>}</Panel> : view === "settings" ? <Settings key={projectId} project={project} user={user} /> : view === "deadletters" ? <DeadLetters key={projectId} user={user} projectId={projectId!} /> : !canView ? <Panel title="Analytics access"><Empty title="Analytics permission required">Ask your organization admin to enable analytics access for your account.</Empty></Panel> : view === "alerts" ? <Alerts key={projectId} user={user} projectId={projectId!} /> : view === "events" ? <Events key={`${projectId}:${range}:${environment}`} user={user} projectId={projectId!} filters={filters} /> : <div className="stack"><Alert error={currentError} />
      {["overview", "traffic", "latency", "errors"].includes(view) && (overview.isPending ? <Loading /> : stats && <div className="stats-grid">{view === "latency" ? <><Stat label="AVERAGE LATENCY" value={milliseconds(stats.averageLatencyMs)} note="Weighted mean response time" /><Stat label="P50 LATENCY" value={milliseconds(stats.p50Ms)} note="Median response time" /><Stat label="P95 LATENCY" value={milliseconds(stats.p95Ms)} note="95th percentile · approximate" /><Stat label="P99 LATENCY" value={milliseconds(stats.p99Ms)} note="99th percentile · approximate" /></> : view === "errors" ? <><Stat label="ERROR REQUESTS" value={number(stats.errorCount)} note="HTTP status 400 and above" tone="error-stat" /><Stat label="ERROR RATE" value={`${number(stats.errorRate)}%`} note="Share of total requests" /><Stat label="SUCCESSFUL REQUESTS" value={number(stats.successCount)} note="HTTP status below 400" /><Stat label="TOTAL REQUESTS" value={number(stats.requestCount)} note="Across the selected time range" /></> : <><Stat label="TOTAL REQUESTS" value={number(stats.requestCount)} note={stats.sampled ? `${number(stats.retainedCount)} retained · estimated total` : "Across the selected time range"} /><Stat label="SUCCESS RATE" value={`${number(stats.successRate)}%`} note={`${number(stats.errorCount)} error requests`} /><Stat label="AVG LATENCY" value={milliseconds(stats.averageLatencyMs)} note="Weighted mean response time" /><Stat label="P95 LATENCY" value={milliseconds(stats.p95Ms)} note="95th percentile · approximate" /></>}</div>)}
      {["overview", "traffic", "latency"].includes(view) && <Panel title={view === "latency" ? "Response latency" : "Request volume"} subtitle={view === "latency" ? "Average and approximate tail latency, in milliseconds." : "Request counts, aggregated into one-minute buckets."} action={<span className="chart-unit">{view === "latency" ? "MILLISECONDS" : "REQUESTS / MINUTE"}</span>}>{metrics.isPending ? <Loading /> : metrics.error ? <Alert error={metrics.error} /> : <Chart rows={metrics.data?.data.metrics} series={view === "latency" ? latencySeries : trafficSeries} label={view === "latency" ? "Response latency over time" : "Request volume over time"} />}</Panel>}
      {["overview", "endpoints"].includes(view) && <Panel title={view === "overview" ? "Active endpoints" : "Endpoint performance"} subtitle="Top 100 endpoints by request volume. Click a column to sort." action={view === "overview" ? <button className="text-button" onClick={() => setView("endpoints")}>View all endpoints →</button> : <span className="badge neutral">{endpoints.data?.data.endpoints.length || 0} endpoints</span>}>{endpoints.isPending ? <Loading /> : endpoints.error ? <Alert error={endpoints.error} /> : <EndpointTable rows={endpoints.data?.data.endpoints} compact={view === "overview"} />}</Panel>}
      {view === "errors" && <Panel title="Error breakdown" subtitle="Top 100 endpoint and HTTP status groups.">{errors.isPending ? <Loading /> : errors.error ? <Alert error={errors.error} /> : !errors.data.data.errors.length ? <Empty title="No errors in this time range">No HTTP 4xx or 5xx requests were recorded for these filters.</Empty> : <div className="table-scroll"><table><thead><tr><th>Endpoint</th><th>Status</th><th>Error requests</th></tr></thead><tbody>{errors.data.data.errors.map(row => <tr key={`${row.method}:${row.endpoint}:${row.statusCode}`}><td><span className="method">{row.method}</span><code>{row.endpoint}</code></td><td><span className="badge bad">{row.statusCode}</span></td><td>{number(row.errorCount)}</td></tr>)}</tbody></table></div>}</Panel>}
      {stats?.updatedAt && <p className="data-note">Last aggregated {dateTime(stats.updatedAt)} · Percentiles use approximately 5% latency buckets.</p>}
    </div>}
    <footer className="page-footer"><span>API Monitor</span><span>Organization-scoped telemetry</span></footer>
  </div></main>{create && <ProjectForm onClose={() => setCreate(false)} onCreated={async project => { await client.invalidateQueries({ queryKey: ["projects", user.id] }); setSelectedId(project.id); setCreate(false); setView("settings"); }} />}</div>;
}

export default function Dashboard() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10000, gcTime: 60000 } } }));
  return <QueryClientProvider client={client}><Application /></QueryClientProvider>;
}
