import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

function makeJwt(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString("base64url");
  return `${header}.${payload}.firma`;
}

const dir = await mkdtemp(path.join(os.tmpdir(), "fantasy-mcp-debug-"));
const logPath = path.join(dir, "api.log");
process.env.DEBUG_ENABLED = "true";
process.env.DEBUG_LOG_PATH = logPath;
process.env.FANTASY_TOKENS_PATH = path.join(dir, "tokens.json");
process.env.FANTASY_ACCESS_TOKEN = makeJwt(Math.floor(Date.now() / 1000) + 3600);

const { loggedFetch } = await import("../src/debug-log.ts");
const { FantasyClient } = await import("../src/client.ts");
const { refreshTokens } = await import("../src/auth.ts");

interface LogLine {
  id: number;
  direction: "request" | "response";
  method: string;
  url: string;
  status: number | null;
  headers: Record<string, string>;
  body: unknown;
  error?: string;
  durationMs?: number;
}

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function lines(): Promise<LogLine[]> {
  const raw = await readFile(logPath, "utf8");
  return raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as LogLine);
}

after(async () => {
  globalThis.fetch = originalFetch;
  await rm(dir, { recursive: true, force: true });
});

test("escribe una línea por petición y otra por respuesta, sin secretos", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ ok: true, access_token: "token-secreto" }), {
      status: 201,
      headers: {
        "content-type": "application/json",
        "set-cookie": "sid=secreto",
      },
    });

  await loggedFetch("https://example.test/api?token=abc123", {
    method: "POST",
    headers: { Authorization: "Bearer super-secreto", "X-Api-Key": "clave" },
    body: JSON.stringify({ accessToken: "abc123", money: 100 }),
  });

  const entries = await lines();
  assert.equal(entries.length, 2);
  const [request, response] = entries;
  assert.equal(request!.direction, "request");
  assert.equal(request!.method, "POST");
  assert.equal(request!.url, "https://example.test/api?token=REDACTED");
  assert.equal(request!.headers["authorization"], "[REDACTED]");
  assert.equal(request!.headers["x-api-key"], "[REDACTED]");
  assert.deepEqual(request!.body, { accessToken: "[REDACTED]", money: 100 });

  assert.equal(response!.id, request!.id);
  assert.equal(response!.direction, "response");
  assert.equal(response!.status, 201);
  assert.equal(response!.headers["set-cookie"], "[REDACTED]");
  assert.deepEqual(response!.body, { ok: true, access_token: "[REDACTED]" });
  assert.equal(typeof response!.durationMs, "number");

  // El log puede contener datos sensibles redactados: solo lo lee el usuario.
  assert.equal((await stat(logPath)).mode & 0o777, 0o600);
});

test("registra los errores de red como línea de respuesta", async () => {
  const previous = (await lines()).length;
  globalThis.fetch = async () => {
    throw new Error("sin red");
  };

  await assert.rejects(() => loggedFetch("https://example.test/falla"), /sin red/);

  const entries = await lines();
  assert.equal(entries.length, previous + 2);
  const last = entries.at(-1)!;
  assert.equal(last.direction, "response");
  assert.equal(last.status, null);
  assert.equal(last.error, "sin red");
});

test("el cliente de la API registra cada petición y respuesta", async () => {
  globalThis.fetch = async () => jsonResponse({ week: 7 });
  const previous = (await lines()).length;

  await new FantasyClient().currentWeek();

  const entries = (await lines()).slice(previous);
  assert.equal(entries.length, 2);
  assert.match(entries[0]!.url, /\/week\/current\?x-lang=es$/);
  assert.equal(entries[0]!.headers["authorization"], "[REDACTED]");
  assert.equal(entries[1]!.status, 200);
  assert.deepEqual(entries[1]!.body, { week: 7 });
});

test("el intercambio OAuth también se registra con los tokens redactados", async () => {
  globalThis.fetch = async () =>
    jsonResponse({ access_token: "nuevo", refresh_token: "nuevo-refresh", expires_in: 3600 });
  const previous = (await lines()).length;

  await refreshTokens({ refresh_token: "refresh-secreto" });

  const entries = (await lines()).slice(previous);
  assert.equal(entries.length, 2);
  assert.match(entries[0]!.url, /oauth2\/v2\.0\/token/);
  assert.deepEqual(entries[0]!.body, {
    grant_type: "refresh_token",
    refresh_token: "[REDACTED]",
    client_id: "af88bcff-1157-40a0-b579-030728aacf0b",
    scope: "openid offline_access",
  });
  assert.deepEqual(entries[1]!.body, {
    access_token: "[REDACTED]",
    refresh_token: "[REDACTED]",
    expires_in: 3600,
  });
});
