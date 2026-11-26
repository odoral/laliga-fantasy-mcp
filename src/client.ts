import { errorMessage, getBearer } from "./auth.js";
import { loggedFetch } from "./debug-log.js";
import {
  API_BASE,
  COMPETITION_ID,
  LANG,
  REQUEST_TIMEOUT_MS,
  USER_AGENT,
} from "./config.js";

export class FantasyApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly path: string,
  ) {
    super(message);
    this.name = "FantasyApiError";
  }
}

export type QueryParams = Record<string, string | number | undefined>;

/** Valida los identificadores antes de interpolarlos en una ruta. */
export function idPart(value: string | number, name: string): string {
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`${name} debe ser un identificador numérico (recibido: ${text}).`);
  }
  return text;
}

export function weekPart(value: string | number): number {
  const week = Number(value);
  if (!Number.isInteger(week) || week < 1) {
    throw new Error(`week debe ser un entero positivo (recibido: ${value}).`);
  }
  return week;
}

export function pagePart(value: string | number): number {
  const page = Number(value);
  if (!Number.isInteger(page) || page < 0) {
    throw new Error(`page debe ser un entero >= 0 (recibido: ${value}).`);
  }
  return page;
}

function buildUrl(path: string, query: QueryParams): string {
  const url = new URL(`${API_BASE}${path}`);
  url.searchParams.set("x-lang", LANG);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryAfterMs(response: Response): number {
  const header = response.headers.get("retry-after");
  const seconds = header ? Number(header) : Number.NaN;
  if (Number.isFinite(seconds)) return Math.min(Math.max(seconds * 1000, 200), 5_000);
  return 500;
}

export class FantasyClient {
  private cmp(tail: string): string {
    return `/v1/competition/${COMPETITION_ID}${tail}`;
  }

  private async send(
    method: string,
    path: string,
    token: string | undefined,
    body: unknown,
    query: QueryParams,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "x-lang": LANG,
      "User-Agent": USER_AGENT,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let response: Response;
    try {
      response = await loggedFetch(buildUrl(path, query), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new FantasyApiError(
        `No se pudo conectar con la API de LALIGA Fantasy: ${errorMessage(error)}`,
        null,
        path,
      );
    }

    if (response.status === 429) {
      await delay(retryAfterMs(response));
      try {
        response = await loggedFetch(buildUrl(path, query), {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        throw new FantasyApiError(
          `No se pudo conectar con la API de LALIGA Fantasy: ${errorMessage(error)}`,
          null,
          path,
        );
      }
    }
    return response;
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    query: QueryParams = {},
    optionalAuth = false,
  ): Promise<unknown> {
    let token: string | undefined;
    try {
      token = await getBearer();
    } catch (error) {
      // Algunas lecturas (calendario, jugadores, jornada) son públicas.
      if (!optionalAuth) throw error;
    }
    let response = await this.send(method, path, token, body, query);

    // Solo repetimos lecturas: repetir una mutación podría duplicar el efecto.
    if (response.status === 401 && method === "GET" && token) {
      token = await getBearer(true);
      response = await this.send(method, path, token, body, query);
    }

    const raw = await response.text();
    if (!response.ok) {
      throw new FantasyApiError(
        `${method} ${path} -> ${response.status}: ${raw.slice(0, 400)}`,
        response.status,
        path,
      );
    }
    if (!raw || response.status === 204) return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new FantasyApiError(
        `${method} ${path} -> respuesta no JSON: ${raw.slice(0, 200)}`,
        response.status,
        path,
      );
    }
  }

  // --- lecturas ---
  me() {
    return this.request("GET", "/v4/user/me");
  }

  leagues() {
    return this.request("GET", this.cmp("/leagues"));
  }

  teamsMaster() {
    return this.request("GET", "/v3/teams-master", undefined, {}, true);
  }

  leagueTeams(leagueId: string | number) {
    return this.request("GET", this.cmp(`/leagues/${idPart(leagueId, "leagueId")}/teams`));
  }

  standing(leagueId: string | number, week?: number) {
    const base = this.cmp(`/leagues/${idPart(leagueId, "leagueId")}/standing`);
    return this.request("GET", week === undefined ? base : `${base}/${weekPart(week)}`);
  }

  activity(leagueId: string | number, page: number) {
    return this.request(
      "GET",
      this.cmp(`/leagues/${idPart(leagueId, "leagueId")}/activity/${pagePart(page)}`),
    );
  }

  team(leagueId: string | number, teamId: string | number) {
    return this.request(
      "GET",
      this.cmp(
        `/leagues/${idPart(leagueId, "leagueId")}/teams/${idPart(teamId, "teamId")}`,
      ),
    );
  }

  teamMoney(teamId: string | number) {
    return this.request("GET", this.cmp(`/teams/${idPart(teamId, "teamId")}/money`));
  }

  lineup(teamId: string | number, week?: number) {
    const base = this.cmp(`/teams/${idPart(teamId, "teamId")}/lineup`);
    return this.request("GET", week === undefined ? base : `${base}/week/${weekPart(week)}`);
  }

  market(leagueId: string | number) {
    return this.request("GET", this.cmp(`/league/${idPart(leagueId, "leagueId")}/market`));
  }

  marketHistory(leagueId: string | number) {
    return this.request(
      "GET",
      this.cmp(`/league/${idPart(leagueId, "leagueId")}/market/history`),
    );
  }

  makeBid(leagueId: string | number, marketId: string | number, money: number) {
    return this.request(
      "POST",
      this.cmp(`/league/${idPart(leagueId, "leagueId")}/market/${idPart(marketId, "marketId")}/bid`),
      { money },
    );
  }

  modifyBid(
    leagueId: string | number,
    marketId: string | number,
    bidId: string | number,
    money: number,
  ) {
    return this.request(
      "PUT",
      this.cmp(
        `/league/${idPart(leagueId, "leagueId")}/market/${idPart(marketId, "marketId")}/bid/${idPart(bidId, "bidId")}`,
      ),
      { money },
    );
  }

  playerOffer(leagueId: string | number, playerTeamId: string | number) {
    return this.request(
      "GET",
      this.cmp(
        `/league/${idPart(leagueId, "leagueId")}/playerTeam/${idPart(playerTeamId, "playerTeamId")}/offer`,
      ),
    );
  }

  players() {
    return this.request("GET", this.cmp("/players"), undefined, {}, true);
  }

  playerMarketValue(playerId: string | number) {
    return this.request(
      "GET",
      this.cmp(`/player/${idPart(playerId, "playerId")}/market-value`),
      undefined,
      {},
      true,
    );
  }

  playerInLeague(playerId: string | number, leagueId: string | number) {
    return this.request(
      "GET",
      this.cmp(
        `/player/${idPart(playerId, "playerId")}/league/${idPart(leagueId, "leagueId")}`,
      ),
    );
  }

  currentWeek() {
    return this.request("GET", this.cmp("/week/current"), undefined, {}, true);
  }

  calendar(week: number) {
    return this.request(
      "GET",
      this.cmp("/calendar"),
      undefined,
      { weekNumber: weekPart(week) },
      true,
    );
  }

  weekStats(week: number) {
    return this.request(
      "GET",
      `/stats/v1/competition/${COMPETITION_ID}/stats/week/${weekPart(week)}`,
      undefined,
      {},
      true,
    );
  }

  shieldStatus(leagueId: string | number, playerTeamId: string | number) {
    return this.request(
      "GET",
      this.cmp(
        `/league/${idPart(leagueId, "leagueId")}/player-team/${idPart(playerTeamId, "playerTeamId")}/check-shield`,
      ),
    );
  }

  // --- escrituras (desactivadas por defecto en el registro de herramientas) ---
  sellPlayer(leagueId: string | number, playerTeamId: string | number, salePrice: number) {
    // La API espera el id de la ficha de la plantilla en el campo `playerId`.
    return this.request(
      "POST",
      this.cmp(`/league/${idPart(leagueId, "leagueId")}/market/sell`),
      { playerId: idPart(playerTeamId, "playerTeamId"), salePrice },
    );
  }

  withdrawMarketPlayer(leagueId: string | number, marketId: string | number) {
    return this.request(
      "DELETE",
      this.cmp(`/league/${idPart(leagueId, "leagueId")}/market/${idPart(marketId, "marketId")}/delete`),
    );
  }

  payClause(leagueId: string | number, playerId: string | number, amount: number) {
    return this.request(
      "POST",
      this.cmp(`/league/${idPart(leagueId, "leagueId")}/buyout/${idPart(playerId, "playerId")}/pay`),
      { buyoutClauseToPay: amount },
    );
  }

  increaseClause(leagueId: string | number, playerId: string | number, amount: number) {
    return this.request(
      "POST",
      this.cmp(
        `/league/${idPart(leagueId, "leagueId")}/buyout/${idPart(playerId, "playerId")}/increase`,
      ),
      { buyoutClause: amount },
    );
  }

  acceptOffer(
    leagueId: string | number,
    marketId: string | number,
    offerId: string | number,
    money: number,
  ) {
    return this.request(
      "POST",
      this.cmp(
        `/league/${idPart(leagueId, "leagueId")}/market/${idPart(marketId, "marketId")}/offer/${idPart(offerId, "offerId")}/accept`,
      ),
      { offerMoney: money },
    );
  }

  rejectOffer(
    leagueId: string | number,
    marketId: string | number,
    offerId: string | number,
  ) {
    return this.request(
      "POST",
      this.cmp(
        `/league/${idPart(leagueId, "leagueId")}/market/${idPart(marketId, "marketId")}/offer/${idPart(offerId, "offerId")}/reject`,
      ),
    );
  }

  setLineup(teamId: string | number, lineup: Record<string, unknown>) {
    return this.request(
      "PUT",
      this.cmp(`/teams/${idPart(teamId, "teamId")}/lineup`),
      lineup,
    );
  }
}
