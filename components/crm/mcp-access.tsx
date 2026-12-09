"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { ArrowLeft, Check, Copy, KeyRound, LoaderCircle, ShieldCheck, Trash2 } from "lucide-react";
import { getJson, secureJson } from "../../lib/client/api";

type McpToken = {
  id: string;
  name: string;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
};

type IssuedToken = { id: string; name: string; token: string; expiresAt: string };
const codexConfig = `[mcp_servers.panigale_crm]
url = "https://crm.panigale.tech/api/mcp"
bearer_token_env_var = "PANIGALE_CRM_MCP_TOKEN"`;

function date(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? value : parsed.toLocaleString();
}

export function McpAccess() {
  const [tokens, setTokens] = useState<McpToken[]>([]);
  const [name, setName] = useState("Codex");
  const [issued, setIssued] = useState<IssuedToken | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const result = await getJson<{ tokens: McpToken[] }>("/api/mcp/tokens");
    setTokens(result.tokens);
  }, []);

  useEffect(() => {
    void refresh().catch(reason => setError(reason instanceof Error ? reason.message : "Unable to load MCP keys."));
  }, [refresh]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await secureJson<IssuedToken>("/api/mcp/tokens", "POST", { name });
      setIssued(result);
      setName("Codex");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to create an MCP key.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(token: McpToken) {
    if (!window.confirm(`Revoke “${token.name}”? Codex connections using this key will stop working.`)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await secureJson(`/api/mcp/tokens/${encodeURIComponent(token.id)}`, "DELETE");
      if (issued?.id === token.id) setIssued(null);
      await refresh();
      setNotice("MCP key revoked.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to revoke this MCP key.");
    } finally {
      setBusy(false);
    }
  }

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`${label} copied.`);
    } catch {
      setError("Clipboard access was denied. Select and copy the value manually.");
    }
  }

  return <main className="crm-main" style={{ minHeight: "100vh", padding: "32px clamp(18px, 5vw, 64px)" }}>
    <a className="crm-secondary" href="/crm" style={{ display: "inline-flex", marginBottom: 24, textDecoration: "none" }}><ArrowLeft size={15}/>Back to CRM</a>
    <section className="crm-card" style={{ maxWidth: 900, margin: "0 auto", padding: "clamp(20px, 4vw, 36px)" }}>
      <div className="crm-card-head">
        <div>
          <span className="crm-eyebrow">CODEX CONNECTION</span>
          <h1 style={{ margin: "8px 0" }}>Panigale CRM MCP</h1>
          <p>Manage your personal bearer keys for Codex. Every key inherits your existing CRM workspace, unit, financial, and role permissions.</p>
        </div>
        <span className="crm-empty-icon"><KeyRound size={23}/></span>
      </div>

      <div className="crm-empty" style={{ margin: "20px 0", minHeight: 0, padding: 18, textAlign: "left" }}>
        <ShieldCheck size={18}/><span>Keys are shown once, stored only as hashes, expire after 90 days, and can be revoked here. Never email or commit a key. Each teammate must sign in and create their own.</span>
      </div>

      {error && <p role="alert" className="crm-error">{error}</p>}
      {notice && <p role="status" className="crm-success">{notice}</p>}

      <form onSubmit={create} style={{ display: "flex", gap: 10, flexWrap: "wrap", margin: "22px 0" }}>
        <input aria-label="Key name" value={name} onChange={event => setName(event.target.value)} minLength={2} maxLength={100} required placeholder="Key name, e.g. Work laptop Codex"/>
        <button className="crm-primary" type="submit" disabled={busy || name.trim().length < 2}>{busy ? <LoaderCircle size={16}/> : <KeyRound size={16}/>}Create one-time key</button>
      </form>

      {issued && <section className="crm-card" style={{ padding: 18, border: "1px solid #e6b84a", margin: "18px 0" }}>
        <h2 style={{ marginTop: 0 }}>Copy this key now</h2>
        <p>It cannot be viewed again. Store it in your local secret manager as <code>PANIGALE_CRM_MCP_TOKEN</code>. Expires {date(issued.expiresAt)}.</p>
        <code style={{ display: "block", overflowWrap: "anywhere", padding: 12, background: "var(--crm-surface, #f5f7fb)" }}>{issued.token}</code>
        <button className="crm-secondary" style={{ marginTop: 10 }} onClick={() => void copy(issued.token, "Bearer key")}><Copy size={15}/>Copy key</button>
        <div style={{ marginTop: 18 }}>
          <p>Codex configuration (the secret is supplied separately through the environment variable above):</p>
          <pre style={{ overflowX: "auto", padding: 14, borderRadius: 8, background: "var(--crm-surface, #f5f7fb)" }}><code>{codexConfig}</code></pre>
          <button className="crm-secondary" onClick={() => void copy(codexConfig, "Codex configuration")}><Copy size={15}/>Copy configuration</button>
        </div>
      </section>}

      <h2>Active keys ({tokens.length})</h2>
      {!tokens.length ? <p>No active MCP keys. Create one for this Codex installation.</p> : <div style={{ display: "grid", gap: 10 }}>
        {tokens.map(token => <article key={token.id} className="crm-card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, padding: 16 }}>
          <div>
            <strong>{token.name}</strong>
            <p style={{ margin: "5px 0", fontSize: 13 }}>Created {date(token.created_at)} · Expires {date(token.expires_at)}</p>
            <small>{token.last_used_at ? `Last used ${date(token.last_used_at)}` : "Not used yet"}</small>
          </div>
          <button className="crm-secondary" disabled={busy} onClick={() => void revoke(token)}><Trash2 size={15}/>Revoke</button>
        </article>)}
      </div>}

      <p style={{ marginTop: 24, fontSize: 13 }}><Check size={14} style={{ verticalAlign: "middle" }}/> MCP tools cover CRM record reads and edits, pipeline, team access, project membership, and business units. CRM role checks and audit events continue to apply.</p>
    </section>
  </main>;
}
