import { get, run } from "./db.ts";
import { addDays, hashToken, newToken, nowIso } from "./util.ts";

export type SessionKind = "customer" | "employee";

export function createSession(kind: SessionKind, subject: string, days = 30): string {
  const token = newToken();
  run(
    "INSERT INTO sessions (token_hash, kind, subject, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
    hashToken(token),
    kind,
    subject,
    nowIso(),
    addDays(nowIso(), days),
  );
  return token;
}

export function sessionSubject(kind: SessionKind, token: string | undefined | null): string | null {
  if (!token) return null;
  const r = get<{ subject: string; expires_at: string }>(
    "SELECT subject, expires_at FROM sessions WHERE token_hash = ? AND kind = ?",
    hashToken(token),
    kind,
  );
  if (!r || r.expires_at < nowIso()) return null;
  return r.subject;
}

export function deleteSession(token: string | undefined | null): void {
  if (token) run("DELETE FROM sessions WHERE token_hash = ?", hashToken(token));
}
