import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { loggedFetch } from "./debug-log.js";
import {
  AUTHORIZE_ENDPOINT,
  CLIENT_ID,
  CONFIRM_PHRASE,
  PENDING_LOGIN_PATH,
  REDIRECT_URI,
  SCOPE,
  SIGNIN_POLICY,
  TOKEN_ENDPOINT,
  TOKEN_PATH,
  TOKEN_TIMEOUT_MS,
  WRITES_ENABLED,
} from "./config.js";

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

export interface Tokens {
  access_token?: string;
  id_token?: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: number;
  [key: string]: unknown;
}

export interface PendingLogin {
  code_verifier: string;
  state: string;
}

export interface AuthStatus {
  configured: boolean;
  source: "env" | "file" | "none";
  expiresAt: string | null;
  expiringSoon: boolean;
  canRefresh: boolean;
  writesEnabled: boolean;
}

const TOKEN_EXPIRY_MARGIN_MS = 120_000;
let refreshInFlight: Promise<Tokens> | null = null;

function b64url(data: Buffer): string {
  return data.toString("base64url");
}

function makePkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(64));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

/** Devuelve el `exp` de un JWT sin verificar la firma (solo para saber cuándo refrescar). */
export function jwtExpiry(token: string): number | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const exp = Number(decoded?.exp);
    return Number.isFinite(exp) ? exp * 1000 : null;
  } catch {
    return null;
  }
}

function assertReadableToken(token: string | undefined): string {
  if (!token) {
    throw new AuthError("No hay token de sesión. Ejecuta fantasy_login_start.");
  }
  return token;
}

async function postToken(params: Record<string, string>): Promise<Tokens> {
  let response: Response;
  try {
    response = await loggedFetch(
      `${TOKEN_ENDPOINT}?p=${encodeURIComponent(SIGNIN_POLICY)}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: new URLSearchParams(params),
        signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
      },
    );
  } catch (error) {
    throw new AuthError(
      `No se pudo contactar con el proveedor de identidad: ${errorMessage(error)}`,
    );
  }

  const raw = await response.text();
  if (!response.ok) {
    const detail = raw.slice(0, 500);
    if (
      /invalid_grant|AADB2C90090/i.test(detail) &&
      params.grant_type === "authorization_code"
    ) {
      throw new AuthError(
        "El código de login fue rechazado: es de un solo uso y caduca en minutos. " +
          "Vuelve a ejecutar fantasy_login_start y pega el redirect enseguida.",
      );
    }
    if (/invalid_grant|AADB2C90090/i.test(detail)) {
      throw new AuthError(
        "La sesión de LALIGA ha caducado. Vuelve a hacer login con fantasy_login_start.",
      );
    }
    throw new AuthError(`Error ${response.status} al obtener el token: ${detail}`);
  }

  try {
    return JSON.parse(raw) as Tokens;
  } catch {
    throw new AuthError("El proveedor de identidad devolvió una respuesta JSON inválida.");
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function writePrivateFile(file: string, contents: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, contents, { mode: 0o600 });
  await chmod(file, 0o600);
}

export async function loadTokens(): Promise<Tokens> {
  const envToken = process.env.FANTASY_ACCESS_TOKEN?.trim();
  if (envToken) return { access_token: envToken };
  try {
    return JSON.parse(await readFile(TOKEN_PATH, "utf8")) as Tokens;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new AuthError(
        `No hay sesión guardada en ${TOKEN_PATH}. Ejecuta fantasy_login_start.`,
      );
    }
    throw new AuthError(`No se pudo leer la sesión: ${errorMessage(error)}`);
  }
}

export async function saveTokens(tokens: Tokens): Promise<void> {
  const tmp = `${TOKEN_PATH}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writePrivateFile(tmp, JSON.stringify(tokens, null, 2));
  await rename(tmp, TOKEN_PATH);
  await chmod(TOKEN_PATH, 0o600);
}

export function tokenExpiry(tokens: Tokens): number | null {
  if (typeof tokens.expires_at === "number") return tokens.expires_at;
  const bearer = tokens.access_token ?? tokens.id_token;
  return bearer ? jwtExpiry(bearer) : null;
}

function isExpiring(expiry: number | null): boolean {
  return expiry === null || Date.now() > expiry - TOKEN_EXPIRY_MARGIN_MS;
}

export async function refreshTokens(tokens: Tokens): Promise<Tokens> {
  if (!tokens.refresh_token) {
    throw new AuthError("No hay refresh_token. Ejecuta fantasy_login_start de nuevo.");
  }
  const next = await postToken({
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
    client_id: CLIENT_ID,
    scope: SCOPE,
  });
  const merged: Tokens = { ...tokens, ...next };
  if (!merged.refresh_token) merged.refresh_token = tokens.refresh_token;
  merged.expires_at =
    Date.now() + (Number(next.expires_in) > 0 ? Number(next.expires_in) : 86_400) * 1000;
  await saveTokens(merged);
  return merged;
}

/**
 * Devuelve un bearer válido. Refresca automáticamente cuando está a punto de
 * caducar o cuando la API responde 401 (forceRefresh).
 */
export async function getBearer(forceRefresh = false): Promise<string> {
  const tokens = await loadTokens();
  const token = assertReadableToken(tokens.access_token ?? tokens.id_token);

  if (process.env.FANTASY_ACCESS_TOKEN?.trim()) {
    if (forceRefresh || isExpiring(tokenExpiry(tokens))) {
      throw new AuthError(
        "El token de FANTASY_ACCESS_TOKEN ha caducado. Actualízalo o usa el login OAuth.",
      );
    }
    return token;
  }

  if (!forceRefresh && !isExpiring(tokenExpiry(tokens))) return token;

  if (!refreshInFlight) {
    refreshInFlight = refreshTokens(tokens).finally(() => {
      refreshInFlight = null;
    });
  }
  const refreshed = await refreshInFlight;
  return assertReadableToken(refreshed.access_token ?? refreshed.id_token);
}

export function buildAuthorizeUrl(challenge: string, state: string): string {
  const params = new URLSearchParams({
    p: SIGNIN_POLICY,
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    nonce: state,
  });
  return `${AUTHORIZE_ENDPOINT}?${params.toString()}`;
}

export async function startLogin(): Promise<string> {
  const { verifier, challenge } = makePkce();
  const state = randomBytes(16).toString("base64url");
  await writePrivateFile(
    PENDING_LOGIN_PATH,
    JSON.stringify({ code_verifier: verifier, state } satisfies PendingLogin),
  );
  return buildAuthorizeUrl(challenge, state);
}

/** Acepta la URL `authredirect://...?code=...` o el código suelto. */
export function extractCode(input: string): { code: string; state?: string } {
  const pasted = input.trim().replace(/^["']|["']$/g, "");
  if (!pasted) throw new AuthError("No se recibió ningún código de login.");

  if (pasted.includes("code=")) {
    const query = pasted.includes("?") ? pasted.slice(pasted.indexOf("?") + 1) : pasted;
    const params = new URLSearchParams(query.split("#")[0]);
    const code = params.get("code");
    if (!code) throw new AuthError("La URL no contiene el parámetro 'code'.");
    return { code, state: params.get("state") ?? undefined };
  }

  if (!/^[A-Za-z0-9._~-]+$/.test(pasted)) {
    throw new AuthError("No se reconoce el código. Pega la URL complete de redirección.");
  }
  return { code: pasted };
}

export async function completeLogin(input: string): Promise<void> {
  let pending: PendingLogin;
  try {
    pending = JSON.parse(await readFile(PENDING_LOGIN_PATH, "utf8")) as PendingLogin;
  } catch {
    throw new AuthError("No hay un login pendiente. Ejecuta fantasy_login_start primero.");
  }
  const { code, state } = extractCode(input);
  if (state && state !== pending.state) {
    throw new AuthError(
      "El 'state' de la redirección no coincide con el login iniciado. " +
        "Vuelve a ejecutar fantasy_login_start.",
    );
  }
  const tokens = await postToken({
    grant_type: "authorization_code",
    client_id: CLIENT_ID,
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: pending.code_verifier,
    scope: SCOPE,
  });
  tokens.expires_at =
    Date.now() + (Number(tokens.expires_in) > 0 ? Number(tokens.expires_in) : 86_400) * 1000;
  await saveTokens(tokens);
  await unlink(PENDING_LOGIN_PATH).catch(() => undefined);
}

export async function getAuthStatus(): Promise<AuthStatus> {
  const hasEnvToken = Boolean(process.env.FANTASY_ACCESS_TOKEN?.trim());
  if (hasEnvToken) {
    const expiry = jwtExpiry(process.env.FANTASY_ACCESS_TOKEN!.trim());
    return {
      configured: true,
      source: "env",
      expiresAt: expiry ? new Date(expiry).toISOString() : null,
      expiringSoon: isExpiring(expiry),
      canRefresh: false,
      writesEnabled: WRITES_ENABLED,
    };
  }
  try {
    const tokens = await loadTokens();
    const expiry = tokenExpiry(tokens);
    return {
      configured: true,
      source: "file",
      expiresAt: expiry ? new Date(expiry).toISOString() : null,
      expiringSoon: isExpiring(expiry),
      canRefresh: Boolean(tokens.refresh_token),
      writesEnabled: WRITES_ENABLED,
    };
  } catch {
    return {
      configured: false,
      source: "none",
      expiresAt: null,
      expiringSoon: true,
      canRefresh: false,
      writesEnabled: WRITES_ENABLED,
    };
  }
}

export async function logout(): Promise<string> {
  if (process.env.FANTASY_ACCESS_TOKEN?.trim()) {
    return "La sesión viene de FANTASY_ACCESS_TOKEN: elimina esa variable de entorno.";
  }
  await Promise.all([
    unlink(TOKEN_PATH).catch(() => undefined),
    unlink(PENDING_LOGIN_PATH).catch(() => undefined),
  ]);
  return `Sesión local eliminada (${TOKEN_PATH}).`;
}

export function requiresConfirmation(phrase: string): void {
  if (phrase !== CONFIRM_PHRASE) {
    throw new Error(
      `Operación no confirmada. Envía confirm: "${CONFIRM_PHRASE}" para ejecutarla.`,
    );
  }
}
