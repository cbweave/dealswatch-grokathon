import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useSession } from "../session";
import { SignInPrompt } from "./Watchlists";
import { AgentAccess } from "../components/AgentAccess";

export function AuthPage({ mode }: { mode: "signin" | "signup" }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { setUser, refresh } = useSession();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api(mode === "signup" ? "/auth/signup" : "/auth/login", { body: { email, password, name } });
      setUser(r.user);
      await refresh();
      nav(next && next.startsWith("/") ? next : "/watchlists");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="card auth stack" onSubmit={submit}>
      <h1>{mode === "signup" ? "Create your account" : "Sign in"}</h1>
      {mode === "signup" && (
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
        </label>
      )}
      <label className="field">
        <span>Email</span>
        <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
      </label>
      <label className="field">
        <span>Password</span>
        <input className="input" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "signup" ? "new-password" : "current-password"} />
      </label>
      {error && <p className="error">{error}</p>}
      <button className="btn primary" disabled={busy}>{mode === "signup" ? "Create account" : "Sign in"}</button>
      <p className="faint">
        {mode === "signup" ? (
          <>Already have an account? <Link to={`/signin${next ? `?next=${encodeURIComponent(next)}` : ""}`}>Sign in</Link></>
        ) : (
          <>New to DealWatch? <Link to={`/signup${next ? `?next=${encodeURIComponent(next)}` : ""}`}>Create an account</Link></>
        )}
      </p>
    </form>
  );
}

export function Account() {
  const { user, loading, setUser } = useSession();
  const [saved, setSaved] = useState(false);
  const nav = useNavigate();
  if (!loading && !user) return <SignInPrompt />;
  if (!user) return null;
  async function save(patch: Record<string, unknown>) {
    const r = await api("/me/prefs", { method: "PUT", body: patch });
    setUser(r.user);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }
  return (
    <div className="stack" style={{ maxWidth: 720 }}>
      <h1>Account</h1>
      <div className="card">
        <div className="faint">Signed in as</div>
        <strong>{user.name}</strong> <span className="muted">{user.email}</span>
      </div>
      <div className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>Notifications</h2>
          {saved && <span className="pill good">Saved</span>}
        </div>
        <label className="toggle">
          <input type="checkbox" checked={user.prefs.inApp} onChange={(e) => save({ inApp: e.target.checked })} />
          Send me alerts
        </label>
        <label className="toggle">
          <input type="checkbox" checked={user.prefs.predictions} onChange={(e) => save({ predictions: e.target.checked })} />
          Alerts based on predicted sales
        </label>
        <label className="field" style={{ marginTop: 8 }}>
          <span>Smallest price drop worth an alert (when no target is set)</span>
          <select className="input" value={String(user.prefs.minDropPct)} onChange={(e) => save({ minDropPct: Number(e.target.value) })}>
            {[0.05, 0.1, 0.15, 0.2, 0.3].map((v) => (
              <option key={v} value={v}>{Math.round(v * 100)}%</option>
            ))}
          </select>
        </label>
        <label className="field" style={{ marginTop: 8 }}>
          <span>Maximum alerts per day</span>
          <select className="input" value={String(user.prefs.dailyCap)} onChange={(e) => save({ dailyCap: Number(e.target.value) })}>
            {[3, 5, 10, 20].map((v) => (
              <option key={v} value={v}>{v}</option>
            ))}
          </select>
        </label>
      </div>
      <AgentAccess />
      <button
        className="btn"
        onClick={async () => {
          await api("/auth/logout", { body: {} });
          setUser(null);
          nav("/");
        }}
      >
        Sign out
      </button>
    </div>
  );
}
