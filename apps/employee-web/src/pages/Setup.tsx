import { useState } from "react";
import { Link } from "react-router-dom";
import { ago, api } from "../api";
import { EVENT_LABEL, usePoll } from "../common";

function Copy({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="copy-field">
      {label && <span className="label">{label}</span>}
      <span>{text}</span>
      <button
        className="btn small"
        onClick={async () => {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }}
      >
        {done ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function Step({ n, done, title, children }: { n: number; done: boolean; title: string; children: React.ReactNode }) {
  return (
    <li>
      <span className={`n${done ? " done" : ""}`}>{done ? "✓" : n}</span>
      <div style={{ minWidth: 0 }}>
        <h3>{title}</h3>
        {children}
      </div>
    </li>
  );
}

export function Setup() {
  const { data, reload } = usePoll<any>("/settings", 10000);
  const [open, setOpen] = useState<string | null>(null);
  const [check, setCheck] = useState<any | null>(null);
  const [checking, setChecking] = useState(false);
  const [test, setTest] = useState<{ event_id: string } | null>(null);
  const [testInput, setTestInput] = useState("Keychron Q1 HE");
  const [error, setError] = useState<string | null>(null);
  if (!data) return <div className="empty">Loading…</div>;
  const connected = data.mode === "webhook";
  const reachable = check?.health === "ok" && check?.tools === "ok";

  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Grok Bot connection</h1>
          <p>
            DealWatch sends business events to two Grok Bot routines by webhook, and Grok Bot does the work with DealWatch's tools over MCP. Full guide:{" "}
            <span className="mono">docs/GROK_BOT_SETUP.md</span>
          </p>
        </div>
      </div>

      <div className={`banner${connected ? "" : " warn"}`}>
        <span className={`dot ${connected ? "good" : "warn"}`} />
        <div>
          <strong>{connected ? "Grok Bot is the operator" : "The stand-in is operating DealWatch"}</strong>
          <p>
            {connected
              ? data.grok_bot?.last_seen
                ? `Last Grok Bot tool call ${ago(data.grok_bot.last_seen)}; ${data.grok_bot.ops_24h ?? 0} in the last 24 hours.`
                : "Waiting for Grok Bot's first tool call. Send a test workflow below."
              : "Workflows run in-process with the same playbooks and tools, using keyword rules instead of Grok Bot's judgment. Complete the steps below and set GROK_BOT_MODE=webhook to hand over."}
          </p>
        </div>
      </div>

      <section className="panel">
        <ol className="checklist">
          <Step n={1} done={data.is_public && reachable} title="Give the ops API a public URL">
            <p className="muted">Grok Bot runs in the cloud and can't reach localhost. Start a tunnel to port 4002, then put its URL in <span className="mono">.env</span> and restart.</p>
            <Copy text="cloudflared tunnel --url http://localhost:4002" />
            <Copy label="PUBLIC_OPS_BASE_URL" text={data.public_url} />
            {data.default_secrets.length > 0 && (
              <p className="faint" style={{ marginTop: 8 }}>
                Still on development defaults: <span className="mono">{data.default_secrets.join(", ")}</span>. Replace them (for example <span className="mono">openssl rand -hex 32</span>) before using a public URL; the default token is refused on one.
              </p>
            )}
            <div className="row" style={{ marginTop: 12 }}>
              <button
                className="btn small"
                disabled={checking}
                onClick={async () => {
                  setChecking(true);
                  try {
                    setCheck(await api("/setup/check", { body: {} }));
                  } finally {
                    setChecking(false);
                  }
                }}
              >
                {checking ? "Checking…" : "Check from outside"}
              </button>
              {check && (
                <span className="faint">
                  {!check.public && "The URL points at this machine. "}
                  Health: <span className={check.health === "ok" ? "good-text" : "bad-text"}>{check.health}</span> · Tools with token:{" "}
                  <span className={check.tools === "ok" ? "good-text" : "bad-text"}>{check.tools === "ok" ? `${check.tool_count} tools` : check.tools}</span>
                </span>
              )}
            </div>
          </Step>
          <Step n={2} done={Boolean(data.grok_bot?.last_seen)} title="Add the DealWatch connector in Grok Bot">
            <p className="muted">Connect apps → Add a custom connector (Remote HTTPS). Then allow its tools automatically, since routine runs are unattended.</p>
            <Copy label="Server URL" text={data.mcp_url} />
            <Copy label="Header" text="Authorization: Bearer <OPS_TOKEN>" />
            <p className="faint" style={{ marginTop: 8 }}>Check it by asking Grok Bot “List the DealWatch tools”. It should list {data.tools.length}, starting with get_event.</p>
          </Step>
          {(["onboarding", "market"] as const).map((w, i) => (
            <Step key={w} n={3 + i} done={data.routines[w].configured} title={`Create routine: ${data.routine_instructions[w].name}`}>
              <p className="muted">
                Trigger: Webhook. Paste these instructions, save, then copy the routine's “POST to” URL and key into{" "}
                <span className="mono">GROK_BOT_{w.toUpperCase()}_WEBHOOK_URL</span> and <span className="mono">_KEY</span>.
              </p>
              <button className="link-btn" onClick={() => setOpen(open === w ? null : w)}>{open === w ? "Hide" : "Show"} instructions</button>
              {open === w && (
                <>
                  <pre className="code">{data.routine_instructions[w].text}</pre>
                  <button className="btn small" style={{ marginTop: 8 }} onClick={() => navigator.clipboard.writeText(data.routine_instructions[w].text)}>
                    Copy instructions
                  </button>
                </>
              )}
            </Step>
          ))}
          <Step n={5} done={connected} title="Switch DealWatch to Grok Bot">
            <p className="muted">Set this in <span className="mono">.env</span> and restart <span className="mono">npm run dev</span>.</p>
            <Copy text="GROK_BOT_MODE=webhook" />
          </Step>
          <Step n={6} done={Boolean(test) && connected} title="Send a test workflow">
            <p className="muted">Starts a real onboarding workflow: a guest product search, handled by {connected ? "Grok Bot" : "the stand-in (Grok Bot isn't connected yet)"}. Watch it in Workflows.</p>
            <div className="row" style={{ marginTop: 8 }}>
              <input className="input" style={{ maxWidth: 280 }} value={testInput} onChange={(e) => setTestInput(e.target.value)} aria-label="Test search" />
              <button
                className="btn primary small"
                onClick={async () => {
                  setError(null);
                  try {
                    setTest(await api("/setup/test-run", { body: { input: testInput } }));
                    reload();
                  } catch (err) {
                    setError((err as Error).message);
                  }
                }}
              >
                Send
              </button>
              {test && <Link to={`/workflows/${test.event_id}`}>Open the workflow</Link>}
              {error && <span className="error">{error}</span>}
            </div>
          </Step>
        </ol>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Tools Grok Bot can use</h2>
          <span className="faint">{data.tools.length} tools · every call is logged in Live activity</span>
        </div>
        <div className="table-scroll">
          <table className="table">
            <tbody>
              {data.tools.map((t: any) => (
                <tr key={t.name}>
                  <td className="mono" style={{ whiteSpace: "nowrap", verticalAlign: "top" }}>{t.name}</td>
                  <td className="muted">{t.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Playbooks</h2>
          <span className="faint">Returned by get_event for each event type, so routine instructions stay short.</span>
        </div>
        {Object.entries(data.playbooks).map(([type, text]) => (
          <details key={type} style={{ padding: "10px 0", borderTop: "1px solid var(--border)" }}>
            <summary>
              <strong>{EVENT_LABEL[type] ?? type}</strong> <span className="faint mono">{type}</span>
            </summary>
            <pre className="code">{text as string}</pre>
          </details>
        ))}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Other agents</h2>
          <span className="faint">Each agent gets its own key, so Live activity shows who did what.</span>
        </div>
        <div className="stack">
          <div>
            <h3 style={{ margin: "0 0 4px", fontSize: 15 }}>Staff agents</h3>
            <p className="muted" style={{ margin: 0 }}>
              Give another agent (another Grok Bot, a script, an assistant) its own key in <span className="mono">.env</span>, then connect it to the same MCP URL
              with that key. Its calls are recorded as <span className="actor agent">Agent · name</span>. Add <span className="mono">:read</span> for a key that can look
              things up but not change anything.
            </p>
            <Copy text="OPS_AGENT_KEYS=analyst=<random 24+ characters>:read,helper=<random 24+ characters>" />
            {data.agent_keys.length > 0 ? (
              <table className="table" style={{ marginTop: 8 }}>
                <thead><tr><th>Agent</th><th>Access</th><th>Last call</th></tr></thead>
                <tbody>
                  {data.agent_keys.map((k: any) => (
                    <tr key={k.name}>
                      <td className="mono">agent:{k.name}</td>
                      <td>{k.read_only ? "Read only" : "Full"}</td>
                      <td className="faint">{k.last_seen ? ago(k.last_seen) : "Never"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="faint" style={{ margin: "8px 0 0" }}>No staff agent keys configured.</p>
            )}
            {data.agent_key_problems?.length > 0 && <p className="error">Skipped: {data.agent_key_problems.join("; ")}</p>}
          </div>
          <div>
            <h3 style={{ margin: "0 0 4px", fontSize: 15 }}>Customers' agents</h3>
            <p className="muted" style={{ margin: 0 }}>
              Customers connect their own agents from <strong>Account → AI agents</strong> on the customer site. Those personal keys reach a separate MCP server
              on the customer API with customer tools only (search, forecasts, tracking, watchlists, alerts), limited to that customer's account. Watchlists they
              create still run as Workflow 1.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
