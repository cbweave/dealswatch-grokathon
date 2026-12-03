import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export function repoRoot(): string {
  if (process.env.DEALWATCH_ROOT) return process.env.DEALWATCH_ROOT;
  let dir = process.cwd();
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, "packages", "core", "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

export function loadEnv(): void {
  const file = path.join(repoRoot(), ".env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] == null || process.env[key] === "") process.env[key] = value;
  }
}

export type ExecutorMode = "webhook" | "inprocess";

export function executorMode(): ExecutorMode {
  const explicit = process.env.GROK_BOT_MODE;
  if (explicit === "webhook" || explicit === "inprocess") return explicit;
  if (process.env.GROK_BOT_ONBOARDING_WEBHOOK_URL && process.env.GROK_BOT_MARKET_WEBHOOK_URL) return "webhook";
  return "inprocess";
}

export function opsToken(): string {
  return process.env.OPS_TOKEN || "dev-ops-token";
}

export function publicOpsBaseUrl(): string {
  return (process.env.PUBLIC_OPS_BASE_URL || "http://127.0.0.1:4002/ops").replace(/\/$/, "");
}

export function databasePath(): string {
  if (process.env.DATABASE_PATH) return process.env.DATABASE_PATH;
  return path.join(repoRoot(), "data", "dealwatch.sqlite");
}

