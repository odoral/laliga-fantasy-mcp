import { appendFile, chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import { DEBUG_ENABLED, DEBUG_LOG_PATH } from "./config.js";

const REDACTED = "[REDACTED]";

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Claves cuyo valor nunca se escribe en el log (p. ej. tokens o cookies). */
const SECRET_KEYS = new Set(
  [
    "access_token",
    "accessToken",
    "refresh_token",
    "refreshToken",
    "id_token",
    "idToken",
    "token",
    "bearer",
    "authorization",
    "code",
    "code_verifier",
    "codeVerifier",
    "client_secret",
    "clientSecret",
    "secret",
    "password",
    "cookie",
    "set_cookie",
    "set-cookie",
    "api_key",
    "apiKey",
    "x_api_key",
    "x-api-key",
    "x-auth-token",
  ].map(normalizeKey),
);

function isSecret(key: string): boolean {
  return SECRET_KEYS.has(normalizeKey(key));
}

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = isSecret(key) ? REDACTED : redact(item);
    }
    return out;
  }
  return value;
}

type HeaderPair = [string, string];

function headerPairs(headers: unknown): HeaderPair[] {
  if (!headers) return [];
  if (headers instanceof Headers) return [...headers];
  if (Array.isArray(headers)) {
    return headers.filter(
      (entry): entry is HeaderPair =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string",
    );
  }
  if (typeof headers === "object") {
    return Object.entries(headers as Record<string, unknown>).flatMap(
      ([key, value]) => (typeof value === "string" ? [[key, value] as HeaderPair] : []),
    );
  }
  return [];
}

function headersForLog(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of headerPairs(headers)) {
    out[key.toLowerCase()] = isSecret(key) ? REDACTED : value;
  }
  return out;
}

function parseJsonOrForm(raw: string): unknown {
  try {
    return redact(JSON.parse(raw) as unknown);
  } catch {
    return redact(Object.fromEntries(new URLSearchParams(raw)));
  }
}

function parseJsonOrText(raw: string): unknown {
  if (!raw) return null;
  try {
    return redact(JSON.parse(raw) as unknown);
  } catch {
    return raw;
  }
}

function bodyForLog(body: unknown): unknown {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") return parseJsonOrForm(body);
  if (body instanceof URLSearchParams) return redact(Object.fromEntries(body));
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const out: Record<string, unknown> = {};
    for (const [key, value] of body) {
      out[key] = typeof value === "string" ? value : `[archivo: ${value.name}]`;
    }
    return redact(out);
  }
  if (body instanceof Blob) return `[Blob: ${body.size} bytes]`;
  if (body instanceof ArrayBuffer) return `[binario: ${body.byteLength} bytes]`;
  if (ArrayBuffer.isView(body)) return `[binario: ${body.byteLength} bytes]`;
  return "[cuerpo no serializable]";
}

/** Redacta secretos que puedan viajar como parámetros de la URL. */
function redactUrl(input: string): string {
  try {
    const url = new URL(input);
    let changed = false;
    for (const key of [...url.searchParams.keys()]) {
      if (isSecret(key)) {
        url.searchParams.set(key, "REDACTED");
        changed = true;
      }
    }
    return changed ? url.toString() : input;
  } catch {
    return input;
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let writeQueue: Promise<void> = Promise.resolve();
let nextId = 0;

/** Serializa las líneas y nunca propaga un fallo del log a la petición. */
async function writeLine(entry: Record<string, unknown>): Promise<void> {
  if (!DEBUG_ENABLED) return;
  const line = `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`;
  writeQueue = writeQueue
    .then(async () => {
      await mkdir(path.dirname(DEBUG_LOG_PATH), { recursive: true, mode: 0o700 });
      await appendFile(DEBUG_LOG_PATH, line, { encoding: "utf8", mode: 0o600 });
      await chmod(DEBUG_LOG_PATH, 0o600);
    })
    .catch(() => undefined);
  await writeQueue;
}

/**
 * Envolvemos `fetch` para registrar una línea por petición y otra por respuesta
 * en JSON Lines. Con DEBUG_ENABLED=false no hay ni fichero ni sobrecarga.
 */
export async function loggedFetch(
  input: string | URL,
  init?: RequestInit,
): Promise<Response> {
  if (!DEBUG_ENABLED) return fetch(input, init);

  const url = redactUrl(String(input));
  const method = init?.method ?? "GET";
  const id = ++nextId;
  await writeLine({
    id,
    direction: "request",
    method,
    url,
    headers: headersForLog(init?.headers),
    body: bodyForLog(init?.body),
  });

  const startedAt = Date.now();
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (error) {
    await writeLine({
      id,
      direction: "response",
      method,
      url,
      status: null,
      durationMs: Date.now() - startedAt,
      error: describeError(error),
    });
    throw error;
  }

  // Clonamos para no consumir el cuerpo que luego lee el cliente.
  let body: unknown = "[cuerpo no disponible]";
  try {
    body = parseJsonOrText(await response.clone().text());
  } catch {
    // Algunas respuestas (p. ej. 204) no tienen cuerpo clonable.
  }
  await writeLine({
    id,
    direction: "response",
    method,
    url,
    status: response.status,
    statusText: response.statusText,
    durationMs: Date.now() - startedAt,
    headers: headersForLog(response.headers),
    body,
  });
  return response;
}
