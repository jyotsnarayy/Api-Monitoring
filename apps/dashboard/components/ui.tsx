"use client";
import type { ReactNode } from "react";
import type { AlertMessage, Metric, ChartSeries } from "../lib/types";


import { useEffect, useRef } from "react";
import { number, dateTime } from "../lib/api";

const paths = {
  alerts: "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4", deadletters: "M3 5h18v15H3zM3 10h6l3 4 3-4h6",
  pulse: "M3 12h4l3-8 4 16 3-8h4", overview: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  traffic: "M4 20V10m8 10V4m8 16v-7", latency: "M12 8v5l3 2M8 3h8M12 3v2M20 13a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  errors: "M12 9v4m0 4v.1M10 4 2 19h20L14 4z", endpoints: "M8 4 2 12l6 8m8-16 6 8-6 8m-3-17-2 18",
  events: "M4 5h16M4 12h16M4 19h16M7 2v20", settings: "M5 4v16m7-16v16m7-16v16M2 8h6m1 8h6m1-6h6",
  plus: "M12 5v14M5 12h14", refresh: "M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 4M5 14a8 8 0 0 0 13 4",
  logout: "M9 3H4v18h5m5-14 5 5-5 5m-5-5h12", close: "m6 6 12 12M6 18 18 6", key: "M14 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12M10 14l-8 8m3-3 2 2m0-4 2 2",
};
export function Icon({ name, size = 19 }: { name: keyof typeof paths; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] || paths.pulse} /></svg>;
}
export function Alert({ error }: { error?: AlertMessage }) { return error ? <div className="alert" role="alert">{error instanceof Error ? error.message : error}</div> : null; }
export function Empty({ title = "No events yet", children }: { title?: string; children?: ReactNode }) {
  return <div className="empty"><span className="empty-icon"><Icon name="pulse" size={25} /></span><h3>{title}</h3><p>{children || "Send telemetry to this project to see its activity here."}</p></div>;
}
export function Loading() { return <div className="loading" role="status"><span className="spinner" /> Loading project data…</div>; }
export function Stat({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: string }) { return <div className={`stat ${tone || ""}`}><span>{label}</span><strong>{value}</strong><small>{note}</small></div>; }
export function Panel({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: ReactNode; children?: ReactNode }) {
  return <section className="panel"><div className="panel-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>{children}</section>;
}
export function Pagination({ page, pages, onPage, pending }: { page: number; pages: number; onPage: (page: number) => void; pending?: boolean }) {
  return <div className="pagination"><span>Page {page} of {Math.max(1, pages)}</span><div><button className="button secondary small" disabled={pending || page <= 1} onClick={() => onPage(page - 1)}>Previous</button><button className="button secondary small" disabled={pending || page >= pages || page >= 1000} onClick={() => onPage(page + 1)}>Next</button></div></div>;
}
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const target = dialog.current?.querySelector<HTMLElement>("input, textarea, select") || dialog.current;
    target?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus(); };
  }, []);
  return <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={dialog} onKeyDown={event => {
    if (event.key === "Escape") onClose();
    if (event.key === "Tab") {
      const elements = event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input, select, textarea, a[href]");
      const first = elements[0], last = elements[elements.length - 1];
      if (!elements.length) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  }}><div className="modal-heading"><h2>{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={onClose}><Icon name="close" /></button></div>{children}</section></div>;
}
export function Chart({ rows = [], series, label }: { rows?: Metric[]; series: ChartSeries[]; label: string }) {
  if (!rows.length) return <Empty />;
  const width = 900, height = 220, left = 48, right = 18, top = 15, bottom = 35;
  const start = new Date(rows[0].bucketStart!).getTime();
  const end = new Date(rows[rows.length - 1].bucketStart!).getTime();
  const max = Math.max(1, ...rows.flatMap(row => series.map(line => Number(row[line.key]) || 0)));
  const x = (row: Metric) => left + ((new Date(row.bucketStart!).getTime() - start) / (end - start || 60000)) * (width - left - right);
  const y = (value: number) => height - bottom - (value / max) * (height - top - bottom);
  return <div className="chart-wrap"><div className="legend">{series.map(line => <span key={line.key}><i style={{ background: line.color }} />{line.label}</span>)}</div><svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
    {[0, .5, 1].map(part => <g key={part}><line x1={left} x2={width - right} y1={y(max * part)} y2={y(max * part)} stroke="#e6ebed" strokeDasharray="3 5" /><text x={left - 10} y={y(max * part) + 4} textAnchor="end">{number(max * part)}</text></g>)}
    {series.map(line => <g key={line.key}><path d={rows.map((row, i) => `${i ? "L" : "M"}${x(row)},${y(row[line.key] || 0)}`).join(" ")} stroke={line.color} strokeWidth="2.5" fill="none" vectorEffect="non-scaling-stroke" />{rows.length === 1 && <circle cx={x(rows[0])} cy={y(rows[0][line.key] || 0)} r="4" fill={line.color} />}</g>)}
    {[0, .5, 1].map(part => <text key={part} x={left + part * (width - left - right)} y={height - 8} textAnchor={part === 0 ? "start" : part === 1 ? "end" : "middle"}>{new Date(start + part * (end - start)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</text>)}
  </svg><p className="chart-caption">One-minute buckets · {dateTime(rows[0].bucketStart)} — {dateTime(rows.at(-1)!.bucketStart)}</p></div>;
}
