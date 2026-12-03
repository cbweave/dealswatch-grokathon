import { useState } from "react";
import { api } from "../api";
import { useSession } from "../session";

/** What to do as soon as the account exists (see runFollowUp in customer-api). */
export type FollowUp =
  | { request: { input: string; kind: "intent" } }
  | { watch: { product_id: string; target_price_cents: number | null } };

export type FollowUpResult = { request_id?: string; watchlist_id?: string; watch_id?: string; follow_up_error?: string };

/**
 * A guest's request is kept while they create an account (or sign in) right where they are.
 * The request starts as soon as they're in, so nothing has to be typed or clicked again.
 */
export function InlineAccount({ then, title, note, cta, onDone }: { then: FollowUp; title: string; note: string; cta: string; onDone: (r: FollowUpResult) => void }) {
  const [mode, setMode] = useState<"signup" | "signin">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { setUser, refresh } = useSession();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api(mode === "signup" ? "/auth/signup" : "/auth/login", { body: { email, password, then } });
      setUser(r.user);
      await refresh();
      onDone(r);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form className="inline-account" onSubmit={submit}>
      <div>
        <h3>{mode === "signup" ? title : "Sign in to continue"}</h3>
        <p className="muted">{note}</p>
      </div>
      <div className="inline-account-fields">
        <label className="field">
          <span>Email</span>
          <input className="input" type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            className="input"
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            placeholder={mode === "signup" ? "8 characters or more" : undefined}
          />
        </label>
        <button className="btn primary" disabled={busy}>
          {busy ? "Starting…" : mode === "signup" ? cta : "Sign in and continue"}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      <p className="faint">
        {mode === "signup" ? (
          <>
            Already have an account?{" "}
            <button type="button" className="link-btn" onClick={() => { setMode("signin"); setError(null); }}>
              Sign in instead
            </button>
          </>
        ) : (
          <>
            New to DealWatch?{" "}
            <button type="button" className="link-btn" onClick={() => { setMode("signup"); setError(null); }}>
              Create a free account
            </button>
          </>
        )}
      </p>
    </form>
  );
}
