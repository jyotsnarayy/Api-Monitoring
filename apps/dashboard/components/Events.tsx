"use client";
import type { User, RawEvent, Paginated, ApiResponse } from "../lib/types";


import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { request, formValues, dateTime, milliseconds, number } from "../lib/api";
import { Alert, Empty, Loading, Modal, Pagination, Panel } from "./ui";

export default function Events({ user, projectId, filters }: { user: User; projectId: string; filters: Record<string, string> }) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const params = new URLSearchParams({ ...filters, projectId, ...search, page: String(page), limit: "20" });
  const events = useQuery({ queryKey: ["events", user.id, params.toString()], queryFn: ({ signal }) => request<Paginated<RawEvent>>(`/analytics/events?${params}`, { signal }) });
  const detail = useQuery({ queryKey: ["event", user.id, projectId, selected], queryFn: ({ signal }) => request<ApiResponse<RawEvent>>(`/analytics/events/${selected}?projectId=${projectId}`, { signal }), enabled: Boolean(selected) });
  return <><Panel title="Raw events" subtitle="Search individual requests within the selected time range."><form className="event-search" onSubmit={event => {
    event.preventDefault(); setPage(1); setSearch(Object.fromEntries(Object.entries(formValues(event.currentTarget)).filter(([, value]) => value)));
  }}><label>Endpoint<input name="endpoint" maxLength={500} placeholder="/orders/:id" /></label><label>Method<select name="method"><option value="">All methods</option>{["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"].map(method => <option key={method}>{method}</option>)}</select></label><label>Status<input name="statusCode" type="number" min={100} max={599} placeholder="500" /></label><label>Trace ID<input name="traceId" maxLength={128} placeholder="trace_123" /></label><button className="button primary">Search</button></form>
    {events.isPending ? <Loading /> : events.error ? <Alert error={events.error} /> : <><div className="table-scroll"><table><thead><tr><th>Time</th><th>Method / endpoint</th><th>Status</th><th>Latency</th><th>Service</th></tr></thead><tbody>{events.data.data.map(event => <tr key={event.eventId}><td>{dateTime(event.timestamp)}</td><td><button className="event-link" onClick={() => setSelected(event.eventId)}><span className="method">{event.method}</span><code>{event.endpoint}</code></button></td><td><span className={`badge ${event.statusCode >= 400 ? "bad" : "good"}`}>{event.statusCode}</span></td><td>{milliseconds(event.latencyMs)}</td><td>{event.serviceName}</td></tr>)}</tbody></table></div>{!events.data.data.length && <Empty title="No matching events">Try another time range or search filter.</Empty>}<div className="table-note">{number(events.data.pagination.total)} matching events</div><Pagination page={page} pages={events.data.pagination.totalPages} onPage={setPage} pending={events.isFetching} /></>}
  </Panel>{selected && <Modal title="Event details" onClose={() => setSelected(null)}>{detail.isPending ? <Loading /> : detail.error ? <Alert error={detail.error} /> : <pre className="code-block event-json">{JSON.stringify(detail.data.data, null, 2)}</pre>}</Modal>}</>;
}
