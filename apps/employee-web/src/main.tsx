import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, NavLink, Route, Routes, useNavigate } from "react-router-dom";
import "./styles.css";
import { api } from "./api";
import { usePoll } from "./common";
import { Overview } from "./pages/Overview";
import { Activity } from "./pages/Activity";
import { Workflows, WorkflowDetail } from "./pages/Workflows";
import { Catalog, ProductDetail } from "./pages/Catalog";
import { WatchlistsPage, ForecastsPage, NotificationsPage, CustomersPage, RequestsPage } from "./pages/Lists";
import { Setup } from "./pages/Setup";

function Login({ onDone }: { onDone: (email: string) => void }) {
  const [email, setEmail] = useState("supervisor@dealwatch.local");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="panel auth stack"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          const r = await api("/auth/login", { body: { email, password } });
          onDone(r.email);
        } catch (err) {
          setError((err as Error).message);
        }
      }}
    >
      <div className="row" style={{ gap: 10 }}>
        <Mark />
        <div>
          <h1 style={{ fontSize: 20, margin: 0 }}>DealWatch Ops</h1>
          <div className="faint">Supervisor console</div>
        </div>
      </div>
      <p className="muted" style={{ margin: 0 }}>Grok Bot runs DealWatch's operations. This console shows what it's doing and lets you step in.</p>
      <label className="field">
        <span>Email</span>
        <input className="input" value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="field">
        <span>Password</span>
        <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
      </label>
      {error && <p className="error">{error}</p>}
      <button className="btn primary" style={{ width: "100%" }}>Sign in</button>
    </form>
  );
}

function Mark() {
  return (
    <span className="logo-mark">
      <svg width="17" height="17" viewBox="0 0 16 16" aria-hidden>
        <path d="M2 4.5l4 4 2.5-2.5L14 11.5" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="14" cy="11.5" r="1.4" fill="currentColor" />
      </svg>
    </span>
  );
}

function OperatorChip() {
  const { data } = usePoll<any>("/settings", 30000);
  if (!data) return null;
  const live = data.mode === "webhook";
  return (
    <NavLink to="/setup" className="operator-chip" style={{ textDecoration: "none" }}>
      <span className={`dot ${live ? "good" : "warn"}`} />
      {live ? "Grok Bot connected" : "Stand-in operator"}
    </NavLink>
  );
}

function Shell({ email, onLogout }: { email: string; onLogout: () => void }) {
  const nav = useNavigate();
  return (
    <div className="shell">
      <aside className="side">
        <a className="brand" href="/">
          <Mark />
          <span>
            DealWatch Ops
            <small>Supervisor console</small>
          </span>
        </a>
        <nav>
          <NavLink to="/" end>Overview</NavLink>
          <NavLink to="/activity">Live activity</NavLink>
          <NavLink to="/workflows">Workflows</NavLink>
          <NavLink to="/requests">Customer requests</NavLink>
          <div className="group">Business</div>
          <NavLink to="/catalog">Catalog</NavLink>
          <NavLink to="/watchlists">Watchlists</NavLink>
          <NavLink to="/forecasts">Forecasts</NavLink>
          <NavLink to="/notifications">Notifications</NavLink>
          <NavLink to="/customers">Customers</NavLink>
          <div className="group">Grok Bot</div>
          <NavLink to="/setup">Connection & playbooks</NavLink>
        </nav>
        <div className="side-foot">
          <OperatorChip />
          <div>{email}</div>
          <button
            className="link-btn quiet"
            style={{ fontSize: 12.5 }}
            onClick={async () => {
              await api("/auth/logout", { body: {} });
              onLogout();
              nav("/");
            }}
          >
            Sign out
          </button>
        </div>
      </aside>
      <main className="content">
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/activity" element={<Activity />} />
          <Route path="/workflows" element={<Workflows />} />
          <Route path="/workflows/:id" element={<WorkflowDetail />} />
          <Route path="/requests" element={<RequestsPage />} />
          <Route path="/catalog" element={<Catalog />} />
          <Route path="/catalog/:id" element={<ProductDetail />} />
          <Route path="/watchlists" element={<WatchlistsPage />} />
          <Route path="/forecasts" element={<ForecastsPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/customers" element={<CustomersPage />} />
          <Route path="/setup" element={<Setup />} />
          <Route path="*" element={<div className="empty">Page not found.</div>} />
        </Routes>
      </main>
    </div>
  );
}

function App() {
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    api("/auth/me")
      .then((r) => setEmail(r.email))
      .catch(() => setEmail(null));
  }, []);
  if (email === undefined) return null;
  if (!email) return <Login onDone={setEmail} />;
  return <Shell email={email} onLogout={() => setEmail(null)} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
