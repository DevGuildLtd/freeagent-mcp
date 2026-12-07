import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const configDir =
  process.env.FREEAGENT_CONFIG_DIR ?? join(homedir(), ".config", "freeagent-mcp");

const sandbox = process.env.FREEAGENT_SANDBOX === "1";
export const apiBase = sandbox
  ? "https://api.sandbox.freeagent.com/v2"
  : "https://api.freeagent.com/v2";

const appSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  redirectUri: z.string().url(),
});
export type AppConfig = z.infer<typeof appSchema>;

const tokenSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresAt: z.number(),
  approvedAt: z.number().optional(),
});
export type Tokens = z.infer<typeof tokenSchema>;

export type TokenStore = "memory" | "file" | "keychain";

export function parseTokenStore(value: string | undefined, platform: NodeJS.Platform): TokenStore {
  if (value === "memory" || value === "file" || value === "keychain") return value;
  if (value) throw new Error(`FREEAGENT_TOKEN_STORE must be memory, file or keychain, not "${value}"`);
  return platform === "darwin" ? "keychain" : "memory";
}

export const tokenStore = parseTokenStore(process.env.FREEAGENT_TOKEN_STORE, process.platform);

const sessionHours = Number(process.env.FREEAGENT_SESSION_HOURS ?? 0);

/** True when the approval is older than FREEAGENT_SESSION_HOURS (0 or unset: never). */
export function sessionExpired(tokens: Tokens, hours: number, now: number): boolean {
  if (!(hours > 0) || tokens.approvedAt === undefined) return false;
  return now - tokens.approvedAt > hours * 3_600_000;
}

const tokenFile = join(configDir, sandbox ? "tokens.sandbox.json" : "tokens.json");
const keychainService = "freeagent-mcp";
const keychainAccount = sandbox ? "tokens.sandbox" : "tokens";

export async function loadApp(): Promise<AppConfig> {
  const id = process.env.FREEAGENT_CLIENT_ID;
  const secret = process.env.FREEAGENT_CLIENT_SECRET;
  if (id && secret) {
    return {
      clientId: id,
      clientSecret: secret,
      redirectUri: process.env.FREEAGENT_REDIRECT_URI ?? "http://localhost:8765/callback",
    };
  }
  const raw = await readFile(join(configDir, "app.json"), "utf8");
  return appSchema.parse(JSON.parse(raw));
}

export async function loadTokens(store: TokenStore = tokenStore): Promise<Tokens | null> {
  let raw: string | null;
  try {
    raw = store === "file" ? await readFile(tokenFile, "utf8") : store === "keychain" ? await keychainRead() : null;
  } catch {
    return null;
  }
  if (!raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = tokenSchema.safeParse(json);
  if (!parsed.success || sessionExpired(parsed.data, sessionHours, Date.now())) return null;
  return parsed.data;
}

export async function saveTokens(tokens: Tokens, store: TokenStore = tokenStore): Promise<void> {
  if (store === "memory") return;
  const json = JSON.stringify(tokens);
  if (store === "keychain") return keychainWrite(json);
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await writeFile(tokenFile, json, { mode: 0o600 });
  await chmod(tokenFile, 0o600);
}

function keychainRead(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "security",
      ["find-generic-password", "-s", keychainService, "-a", keychainAccount, "-w"],
      (err, stdout) => resolve(err ? null : Buffer.from(stdout.trim(), "base64").toString("utf8")),
    );
  });
}

// The secret goes through stdin (`security -i`), so it never shows in the process list.
function keychainWrite(json: string): Promise<void> {
  const value = Buffer.from(json, "utf8").toString("base64");
  return new Promise((resolve, reject) => {
    const child = spawn("security", ["-i"], { stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 && !stderr.trim() ? resolve() : reject(new Error(`Keychain write failed: ${stderr.trim() || code}`)),
    );
    child.stdin.end(
      `add-generic-password -U -s ${keychainService} -a ${keychainAccount} -l "FreeAgent MCP tokens" -w "${value}"\n`,
    );
  });
}
