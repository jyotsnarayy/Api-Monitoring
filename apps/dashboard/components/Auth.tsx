"use client";
import type { FormEvent } from "react";
import type { Session, ApiResponse, AlertMessage } from "../lib/types";


import { useState } from "react";
import { request, formValues, toError } from "../lib/api";
import { Alert, Icon } from "./ui";

export default function Auth({ onSession, notice }: { onSession: (session: Session) => void; notice: AlertMessage }) {
  const [register, setRegister] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = formValues(event.currentTarget);
    setPending(true); setError(null);
    try { onSession((await request<ApiResponse<Session>>(register ? "/auth/register" : "/auth/login", { method: "POST", body })).data); }
    catch (error) { setError(toError(error)); }
    finally { setPending(false); }
  }
  return <main className="auth-page"><div className="auth-intro"><a className="brand" href="/"><span className="brand-mark"><Icon name="pulse" size={25} /></span>API Monitor</a><div><span className="eyebrow">YOUR API, IN FOCUS</span><h1>Know what’s <br />happening. <br /><em>Before it matters.</em></h1><p>Traffic, latency, and errors in one place.<br />Built around your projects.</p></div><span className="intro-footer">API MONITORING WORKSPACE</span></div><div className="auth-form-wrap"><div className="auth-form"><span className="eyebrow">GET CONNECTED</span><h2>{register ? "Create your workspace" : "Welcome back"}</h2><p>{register ? "Create an organization and its first admin account." : "Sign in to your monitoring workspace."}</p><Alert error={error || notice} /><form onSubmit={submit}>
    {register && <><label>Username<input name="username" required minLength={3} maxLength={100} autoComplete="username" placeholder="your.name" /></label><label>Organization name<input name="organizationName" required minLength={2} maxLength={100} autoComplete="organization" placeholder="Your organization" /></label><label>Organization slug<input name="organizationSlug" required pattern="[a-z0-9-]+" maxLength={100} placeholder="your-organization" /><small>Lowercase letters, numbers, and hyphens.</small></label></>}
    <label>Email<input name="email" type="email" autoComplete="email" required placeholder="you@company.com" /></label><label>Password<input name="password" type="password" autoComplete={register ? "new-password" : "current-password"} required minLength={register ? 8 : undefined} />{register && <small>Use 8+ characters with uppercase, lowercase, a number, and a symbol.</small>}</label><button className="button primary full" disabled={pending}>{pending ? "Please wait…" : register ? "Create workspace" : "Sign in"}<span aria-hidden="true">→</span></button>
  </form><div className="auth-switch">{register ? "Already have a workspace?" : "New to API Monitor?"} <button onClick={() => { setRegister(!register); setError(null); }} disabled={pending}>{register ? "Sign in" : "Create a workspace"}</button></div></div></div></main>;
}
