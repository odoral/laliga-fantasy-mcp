import os from "node:os";
import path from "node:path";

const DEFAULT_API_BASE = "https://fantasy-api.llt-services.com/api";

export const API_BASE = (
  process.env.FANTASY_API_BASE ?? DEFAULT_API_BASE
).replace(/\/+$/, "");

export const COMPETITION_ID = process.env.FANTASY_COMPETITION_ID ?? "1";
if (!/^\d+$/.test(COMPETITION_ID)) {
  throw new Error("FANTASY_COMPETITION_ID debe ser un número (p. ej. 1)");
}

export const LANG = "es";
export const USER_AGENT =
  "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

export const REQUEST_TIMEOUT_MS = 20_000;
export const TOKEN_TIMEOUT_MS = 30_000;

// OAuth2 de la app (Azure B2C). La app usa el mismo client_id y la misma política.
export const OAUTH_BASE =
  "https://login.laliga.es/laligadspprob2c.onmicrosoft.com/oauth2/v2.0";
export const AUTHORIZE_ENDPOINT = `${OAUTH_BASE}/authorize`;
export const TOKEN_ENDPOINT = `${OAUTH_BASE}/token`;
export const SIGNIN_POLICY = "B2C_1A_5ULAIP_PARAMETRIZED_SIGNIN";
export const CLIENT_ID = "af88bcff-1157-40a0-b579-030728aacf0b";
export const REDIRECT_URI = "authredirect://com.lfp.laligafantasy";
export const SCOPE = "openid offline_access";

/** Resuelve una ruta, expandiendo $HOME, ${HOME} o ~. */
function resolveHomePath(value: string | undefined, fallback: string): string {
  const raw = value ?? fallback;
  const match = raw.match(/^(\$\{HOME\}|\$HOME|~)(?:[/\\](.*))?$/);
  if (match) {
    const home = process.env.HOME || os.homedir();
    const rest = match[2];
    return rest ? path.join(home, rest) : home;
  }
  return path.resolve(raw);
}

export const TOKEN_PATH = resolveHomePath(
  process.env.FANTASY_TOKENS_PATH,
  path.join(os.homedir(), ".laliga-fantasy-mcp", "tokens.json"),
);

/** El log de depuración se escribe solo cuando se activa explícitamente. */
export const DEBUG_ENABLED = process.env.DEBUG_ENABLED === "true";
export const DEBUG_LOG_PATH = resolveHomePath(
  process.env.DEBUG_LOG_PATH || undefined,
  path.join(path.dirname(TOKEN_PATH), "api.log"),
);
export const PENDING_LOGIN_PATH = path.join(
  path.dirname(TOKEN_PATH),
  ".pkce.json",
);

/** Las mutaciones están desactivadas salvo que se activen explícitamente. */
export const WRITES_ENABLED = process.env.FANTASY_ENABLE_WRITES === "true";

export const CONFIRM_PHRASE = "CONFIRMAR";
