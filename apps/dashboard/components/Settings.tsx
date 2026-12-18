"use client";
import type { ApiResponse, ApiKey, IssuedKey, Project, User, Paginated, FormValues } from "../lib/types";


import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { request, dateTime, formValues } from "../lib/api";
import { Alert, Empty, Icon, Loading, Modal, Pagination, Panel } from "./ui";

export function ProjectForm({ onClose, onCreated }: { onClose: () => void; onCreated: (project: Project) => void | Promise<void> }) {
  const mutation = useMutation({ mutationFn: (body: FormValues) => request<ApiResponse<Project>>("/projects", { method: "POST", body }), onSuccess: result => onCreated(result.data) });
  return <Modal title="Create project" onClose={onClose}><p className="muted">A project groups telemetry and API keys for one application.</p><Alert error={mutation.error} /><form onSubmit={event => { event.preventDefault(); mutation.mutate(formValues(event.currentTarget)); }}><label>Project name<input name="name" required minLength={2} maxLength={100} placeholder="Orders API" /></label><label>Project slug<input name="slug" required pattern="[a-z0-9-]+" maxLength={100} placeholder="orders-api" /></label><label>Description<textarea name="description" maxLength={500} rows={3} placeholder="Optional description" /></label><div className="form-actions"><button type="button" className="button secondary" onClick={onClose} disabled={mutation.isPending}>Cancel</button><button className="button primary" disabled={mutation.isPending}>{mutation.isPending ? "Creating…" : "Create project"}</button></div></form></Modal>;
}

export default function Settings({ project, user }: { project: Project; user: User }) {
  const client = useQueryClient();
  const canManage = user.role === "client_admin" && user.permissions?.canCreateApiKeys;
  const [page, setPage] = useState(1);
  const [create, setCreate] = useState(false);
  const [secret, setSecret] = useState<IssuedKey | null>(null);
  const [revoke, setRevoke] = useState<ApiKey | null>(null);
  const [copied, setCopied] = useState(false);
  const keys = useQuery({ queryKey: ["keys", user.id, project.id, page], queryFn: ({ signal }) => request<Paginated<ApiKey>>(`/projects/${project.id}/api-keys?page=${page}`, { signal }), enabled: canManage, refetchInterval: false });
  const issue = useMutation({ mutationFn: (body: FormValues) => request<ApiResponse<IssuedKey>>(`/projects/${project.id}/api-keys`, { method: "POST", body }), onSuccess: result => {
    setSecret(result.data); setCreate(false); client.invalidateQueries({ queryKey: ["keys"] });
  } });
  const revokeKey = useMutation({ mutationFn: (key: ApiKey) => request(`/projects/${project.id}/api-keys/${key.keyId}`, { method: "DELETE" }), onSuccess: () => { setRevoke(null); client.invalidateQueries({ queryKey: ["keys"] }); } });
  return <div className="stack"><Panel title="Project details" subtitle="Organization-owned application"><dl className="details"><div><dt>Name</dt><dd>{project.name}</dd></div><div><dt>Slug</dt><dd><code>{project.slug}</code></dd></div><div><dt>Project ID</dt><dd><code>{project.id}</code></dd></div><div><dt>Description</dt><dd>{project.description || "No description"}</dd></div></dl></Panel>
    <Panel title="API keys" subtitle="Keys belong to this project. Full secrets are shown only at creation." action={canManage && <button className="button primary small" onClick={() => { issue.reset(); setCreate(true); }}><Icon name="plus" size={16} />Generate key</button>}>
      {!canManage ? <Empty title="Admin access required">An organization admin with key-management permission can manage API keys.</Empty> : keys.isPending ? <Loading /> : keys.error ? <Alert error={keys.error} /> : !keys.data.data.length ? <Empty title="No API keys yet">Generate a key to start sending telemetry for this project.</Empty> : <><div className="table-scroll"><table><thead><tr><th>Name / public prefix</th><th>Environment</th><th>Status</th><th>Expires</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{keys.data.data.map(key => {
        const expired = new Date(key.expiresAt) <= new Date();
        return <tr key={key.keyId}><td><strong>{key.name}</strong><small className="mono muted block">{key.keyPrefix}</small></td><td><span className="badge">{key.environment}</span></td><td><span className={`badge ${key.isActive && !expired ? "good" : "neutral"}`}>{!key.isActive ? "Revoked" : expired ? "Expired" : "Active"}</span></td><td>{dateTime(key.expiresAt)}</td><td>{key.isActive && !expired && <button className="text-button danger" onClick={() => { revokeKey.reset(); setRevoke(key); }}>Revoke</button>}</td></tr>;
      })}</tbody></table></div><Pagination page={page} pages={keys.data.pagination.totalPages} onPage={setPage} pending={keys.isFetching} /></>}
    </Panel>
    <Panel title="Connect your application" subtitle="Send request telemetry using your project's API key."><pre className="code-block">{`POST /v1/events\nX-API-Key: <your-api-key>\nContent-Type: application/json\n\n{\n  "method": "GET",\n  "path": "/orders/:id",\n  "statusCode": 200,\n  "durationMs": 42\n}`}</pre></Panel>
    {create && <Modal title="Generate API key" onClose={() => setCreate(false)}><Alert error={issue.error} /><form onSubmit={event => {
      event.preventDefault(); const body = formValues(event.currentTarget);
      if (body.expiresAt) body.expiresAt = new Date(body.expiresAt).toISOString(); else delete body.expiresAt;
      issue.mutate(body);
    }}><label>Key name<input name="name" required maxLength={100} placeholder="Production collector" /></label><label>Environment<select name="environment"><option>production</option><option>staging</option><option>development</option><option>testing</option></select></label><label>Expires at (optional)<input name="expiresAt" type="datetime-local" /><small>Defaults to one year.</small></label><div className="form-actions"><button type="button" className="button secondary" onClick={() => setCreate(false)} disabled={issue.isPending}>Cancel</button><button className="button primary" disabled={issue.isPending}>{issue.isPending ? "Generating…" : "Generate key"}</button></div></form></Modal>}
    {secret && <Modal title="Save your API key" onClose={() => { setSecret(null); setCopied(false); }}><p className="notice">This full secret is shown only once. Save it securely before closing.</p><label>API key<textarea readOnly rows={4} value={secret.apiKey} className="mono" aria-label="Generated API key" onFocus={event => event.target.select()} /></label><div className="form-actions"><button className="button secondary" onClick={async () => { try { await navigator.clipboard.writeText(secret.apiKey); setCopied(true); } catch { setCopied(false); } }}>{copied ? "Copied" : "Copy key"}</button><button className="button primary" onClick={() => { setSecret(null); setCopied(false); }}>I saved my key</button></div></Modal>}
    {revoke && <Modal title="Revoke API key" onClose={() => setRevoke(null)}><p>Revoke <strong>{revoke.name}</strong>? Applications using this key will stop being able to send telemetry.</p><Alert error={revokeKey.error} /><div className="form-actions"><button className="button secondary" onClick={() => setRevoke(null)} disabled={revokeKey.isPending}>Cancel</button><button className="button destructive" onClick={() => revokeKey.mutate(revoke)} disabled={revokeKey.isPending}>{revokeKey.isPending ? "Revoking…" : "Revoke key"}</button></div></Modal>}
  </div>;
}
