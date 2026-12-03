import { useEffect, useState } from "react";
import { ago, api } from "../api";

type Key = { id: string; name: string; scope: "read" | "write"; prefix: string; created_at: string; last_used_at: string | null };
type Data = { items: Key[]; mcp_url: string; rest_url: string; max: number };

const SCOPE_LABEL = { read: "Read only", write: "Read and act" };

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn small"
      onClick={async () => {
        await navigator.clipboard.writeText(text).catch(() => undefined);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied" : "Copy"}
    </button>
  );
}

/** Personal keys that let the customer's own AI agent use DealWatch for them (customer MCP). */
export function AgentAccess() {
  const [data, setData] = useState<Data | null>(null);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"read" | "write">("write");
  const [created, setCreated] = useState<(Key & { key: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api<Data>("/agent-keys").then(setData).catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setCreated(await api("/agent-keys", { body: { name, scope } }));
      setName("");
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const header = created ? `Authorization: Bearer ${created.key}` : "";
  return (
    <section className="card">
      <h2 style={{ margin: 0 }}>AI agents</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Let your own MCP-compatible AI agent search, check prices, track products and build watchlists for you. A key only works
        for your account, can't change your sign-in details, and can be revoked any time.
      </p>

      {created && (
        <div className="notice key-created">
          <strong>Key created: {created.name}</strong>
          <p>Copy it now; DealWatch only stores a fingerprint and can't show it again.</p>
          <div className="copy-row">
            <code>{created.key}</code>
            <CopyButton text={created.key} />
          </div>
          <p className="kicker" style={{ marginTop: 14 }}>Connect it</p>
          <table className="table connect-table">
            <tbody>
              <tr><td>MCP server URL</td><td><code>{data?.mcp_url}</code></td><td><CopyButton text={data?.mcp_url ?? ""} /></td></tr>
              <tr><td>Header</td><td><code>Authorization: Bearer dwk_…</code></td><td><CopyButton text={header} /></td></tr>
            </tbody>
          </table>
          <details style={{ marginTop: 8 }}>
            <summary>Setup examples</summary>
            <p className="faint" style={{ margin: "8px 0 0" }}>Grok Bot: Connect apps → Add a custom connector (Remote HTTPS), with the URL and header above.</p>
            <p className="faint" style={{ margin: "8px 0 0" }}>Other MCP clients: choose Streamable HTTP and enter the server URL and authorization header above.</p>
            <p className="faint" style={{ margin: "8px 0 0" }}>Without MCP: <code>GET {data?.rest_url}</code> lists tools; <code>POST {data?.rest_url}/&lt;tool&gt;</code> calls one, with the same header.</p>
          </details>
          <button type="button" className="link-btn" style={{ marginTop: 10 }} onClick={() => setCreated(null)}>Done</button>
        </div>
      )}

      {data && data.items.length > 0 && (
        <table className="table" style={{ marginTop: 8 }}>
          <thead>
            <tr><th>Key</th><th>Access</th><th>Last used</th><th /></tr>
          </thead>
          <tbody>
            {data.items.map((k) => (
              <tr key={k.id}>
                <td>
                  {k.name}
                  <div className="faint mono">{k.prefix}… · created {ago(k.created_at)}</div>
                </td>
                <td>{SCOPE_LABEL[k.scope]}</td>
                <td className="faint">{k.last_used_at ? ago(k.last_used_at) : "Never"}</td>
                <td className="num">
                  <button
                    className="btn small ghost"
                    onClick={async () => {
                      if (!window.confirm(`Revoke "${k.name}"? Agents using it stop working immediately.`)) return;
                      await api(`/agent-keys/${k.id}`, { method: "DELETE" });
                      if (created?.id === k.id) setCreated(null);
                      load();
                    }}
                  >
                    Revoke
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {data && data.items.length < data.max && (
        <form className="key-form" onSubmit={create}>
          <label className="field">
            <span>Name</span>
            <input className="input" required maxLength={40} placeholder="My Grok Bot" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>Access</span>
            <select className="input" value={scope} onChange={(e) => setScope(e.target.value as "read" | "write")}>
              <option value="write">Read and act: track, build watchlists</option>
              <option value="read">Read only: search, prices, forecasts, alerts</option>
            </select>
          </label>
          <button className="btn primary" disabled={busy}>{busy ? "Creating…" : "Create key"}</button>
        </form>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
