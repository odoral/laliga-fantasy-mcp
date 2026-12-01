import type { McpServer, CallToolResult, ToolAnnotations } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  completeLogin,
  errorMessage,
  getAuthStatus,
  logout,
  requiresConfirmation,
  startLogin,
} from "./auth.js";
import { FantasyClient } from "./client.js";
import { CONFIRM_PHRASE, WRITES_ENABLED } from "./config.js";

const client = new FantasyClient();

const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: true,
};

const WRITE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
};

const LOCAL_ONLY: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};

// Algunos ID de liga llevan ceros a la izquierda ("017640159"): hay que
// conservarlos como string, porque la API los distingue del número "17640159".
const id = z
  .union([z.string().regex(/^\d+$/, "ID numérico"), z.number().int().positive()])
  .describe("ID numérico; usa string si lleva ceros a la izquierda");
const week = z.coerce.number().int().positive().describe("Número de jornada (1-based)");
const confirm = z
  .string()
  .describe(`Escribe exactamente "${CONFIRM_PHRASE}" para autorizar la operación`);

function result(value: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}

async function handle(action: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return result(await action());
  } catch (error) {
    return {
      content: [{ type: "text", text: errorMessage(error) }],
      isError: true,
    };
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const record = asRecord(value);
  return record ? Object.values(record) : [];
}

/**
 * La API rechaza ventas por debajo del valor de mercado con un 400 genérico.
 * Lo comprobamos antes de publicar para dar un error útil y no hacer la mutación.
 */
async function validateSalePrice(
  leagueId: string | number,
  playerTeamId: string | number,
  salePrice: number,
): Promise<void> {
  const teams = await client.leagueTeams(leagueId);
  const slots = asArray(teams).flatMap((team) => asArray(asRecord(team)?.players));
  const slot = slots.find(
    (candidate) =>
      String(asRecord(candidate)?.playerTeamId) === String(playerTeamId),
  );
  const marketValue = Number(asRecord(asRecord(slot)?.playerMaster)?.marketValue);

  if (!Number.isFinite(marketValue) || marketValue <= 0) {
    throw new Error(
      `No se pudo consultar el valor de mercado de la ficha ${playerTeamId}; no se publicará en venta.`,
    );
  }
  if (salePrice < marketValue) {
    throw new Error(
      `Precio de venta ${salePrice} inferior al valor de mercado ${marketValue}. El mínimo permitido es ${marketValue}.`,
    );
  }
}

/** El mínimo de puja es max(salePrice, marketValue) de la entrada de mercado. */
async function validateBidAmount(
  leagueId: string | number,
  marketId: string | number,
  money: number,
): Promise<void> {
  const market = await client.market(leagueId);
  const entry = asArray(market).find(
    (candidate) => String(asRecord(candidate)?.id) === String(marketId),
  );
  if (!entry) {
    throw new Error(
      `No se encontró la entrada de mercado ${marketId}; no se enviará la puja.`,
    );
  }

  const record = asRecord(entry)!;
  const salePrice = Number(record.salePrice ?? 0);
  const marketValue = Number(asRecord(record.playerMaster)?.marketValue ?? 0);
  const minimum = Math.max(salePrice, marketValue);

  if (!Number.isFinite(minimum) || minimum <= 0) {
    throw new Error(
      `No se pudo determinar el importe mínimo de la puja para ${marketId}; no se enviará la puja.`,
    );
  }
  if (money < minimum) {
    throw new Error(
      `Importe de puja ${money} inferior al mínimo ${minimum} (máximo entre precio de venta ${salePrice} y valor de mercado ${marketValue}).`,
    );
  }
}

export function registerTools(server: McpServer): void {
  // ---------- sesión ----------
  server.registerTool(
    "fantasy_auth_status",
    {
      description:
        "Consultar si hay sesión de LALIGA Fantasy configurada, cuándo caduca y si las escrituras están activadas. No muestra tokens.",
      annotations: READ_ONLY,
    },
    () => handle(() => getAuthStatus()),
  );

  server.registerTool(
    "fantasy_login_start",
    {
      description:
        "Iniciar login OAuth (PKCE) con la cuenta de LALIGA. Devuelve una URL para abrir en el navegador. Tras iniciar sesión, abre DevTools > Network (Preserva el registro), copia la URL 'authredirect://com.lfp.laligafantasy?code=...' de la petición cancelada y pásala a fantasy_login_complete.",
      annotations: LOCAL_ONLY,
    },
    async () => {
      const url = await startLogin();
      return result({
        url,
        pasos: [
          "1. Abre la URL en el navegador e inicia sesión con tu cuenta de LALIGA.",
          "2. En DevTools > Network (Preserva el registro) busca la petición cancelada a authredirect://com.lfp.laligafantasy y copia su URL completa (o solo el parámetro code).",
          "3. Pega esa URL en fantasy_login_complete. El código es de un solo uso y caduca en minutos.",
        ],
      });
    },
  );

  server.registerTool(
    "fantasy_login_complete",
    {
      description: "Canjear el código de redirección del login por tokens de sesión.",
      inputSchema: z.object({
        redirectUrlOrCode: z.string().describe("URL authredirect://... o código suelto"),
      }),
      annotations: LOCAL_ONLY,
    },
    async ({ redirectUrlOrCode }) =>
      handle(async () => {
        await completeLogin(redirectUrlOrCode);
        return { ok: true, mensaje: "Sesión guardada. Ya puedes usar el resto de herramientas." };
      }),
  );

  server.registerTool(
    "fantasy_logout",
    {
      description: "Borrar la sesión guardada localmente.",
      annotations: LOCAL_ONLY,
    },
    () => handle(() => logout()),
  );

  // ---------- lecturas ----------
  server.registerTool(
    "fantasy_me",
    { description: "Datos del mánager autenticado (/v4/user/me).", annotations: READ_ONLY },
    () => handle(() => client.me()),
  );

  server.registerTool(
    "fantasy_leagues",
    {
      description: "Ligas del usuario, con el ID de liga y el ID de su equipo en cada una.",
      annotations: READ_ONLY,
    },
    () => handle(() => client.leagues()),
  );

  server.registerTool(
    "fantasy_teams_master",
    {
      description: "Catálogo de equipos reales de la competición (para resolver teamId). Lectura pública.",
      annotations: READ_ONLY,
    },
    () => handle(() => client.teamsMaster()),
  );

  server.registerTool(
    "fantasy_league_teams",
    {
      description: "Equipos (mánagers) que participan en una liga fantasy.",
      inputSchema: z.object({ leagueId: id }),
      annotations: READ_ONLY,
    },
    ({ leagueId }) => handle(() => client.leagueTeams(leagueId)),
  );

  server.registerTool(
    "fantasy_standings",
    {
      description:
        "Clasificación de la liga. Sin week devuelve la general; con week, la de esa jornada.",
      inputSchema: z.object({ leagueId: id, week: week.optional() }),
      annotations: READ_ONLY,
    },
    ({ leagueId, week: weekNumber }) => handle(() => client.standing(leagueId, weekNumber)),
  );

  server.registerTool(
    "fantasy_league_activity",
    {
      description: "Actividad reciente de la liga (página empezando en 0).",
      inputSchema: z.object({ leagueId: id, page: z.coerce.number().int().min(0).default(0) }),
      annotations: READ_ONLY,
    },
    ({ leagueId, page }) => handle(() => client.activity(leagueId, page)),
  );

  server.registerTool(
    "fantasy_team",
    {
      description: "Plantilla de un equipo fantasy de una liga (incluye cláusulas y valor).",
      inputSchema: z.object({ leagueId: id, teamId: id }),
      annotations: READ_ONLY,
    },
    ({ leagueId, teamId }) => handle(() => client.team(leagueId, teamId)),
  );

  server.registerTool(
    "fantasy_team_money",
    {
      description: "Presupuesto, saldo y dinero disponible de un equipo.",
      inputSchema: z.object({ teamId: id }),
      annotations: READ_ONLY,
    },
    ({ teamId }) => handle(() => client.teamMoney(teamId)),
  );

  server.registerTool(
    "fantasy_lineup",
    {
      description: "Alineación actual de un equipo o la de una jornada concreta.",
      inputSchema: z.object({ teamId: id, week: week.optional() }),
      annotations: READ_ONLY,
    },
    ({ teamId, week: weekNumber }) => handle(() => client.lineup(teamId, weekNumber)),
  );

  server.registerTool(
    "fantasy_market",
    {
      description: "Mercado de fichajes de la liga (jugadores en venta, pujas y ofertas).",
      inputSchema: z.object({ leagueId: id }),
      annotations: READ_ONLY,
    },
    ({ leagueId }) => handle(() => client.market(leagueId)),
  );

  server.registerTool(
    "fantasy_market_history",
    {
      description: "Historial de operaciones de mercado de la liga.",
      inputSchema: z.object({ leagueId: id }),
      annotations: READ_ONLY,
    },
    ({ leagueId }) => handle(() => client.marketHistory(leagueId)),
  );

  server.registerTool(
    "fantasy_player_offers",
    {
      description: "Ofertas recibidas por una ficha de la plantilla (playerTeamId).",
      inputSchema: z.object({ leagueId: id, playerTeamId: id }),
      annotations: READ_ONLY,
    },
    ({ leagueId, playerTeamId }) => handle(() => client.playerOffer(leagueId, playerTeamId)),
  );

  server.registerTool(
    "fantasy_players",
    {
      description:
        "Maestro de todos los jugadores de la competición, con valor y puntos de temporadas pasadas. Lectura pública; puede ser una respuesta grande.",
      annotations: READ_ONLY,
    },
    () => handle(() => client.players()),
  );

  server.registerTool(
    "fantasy_player_market_value",
    {
      description: "Historial oficial del valor de mercado de un jugador. Lectura pública.",
      inputSchema: z.object({ playerId: id }),
      annotations: READ_ONLY,
    },
    ({ playerId }) => handle(() => client.playerMarketValue(playerId)),
  );

  server.registerTool(
    "fantasy_player_in_league",
    {
      description: "Ficha y puntuación de un jugador en una liga concreta.",
      inputSchema: z.object({ playerId: id, leagueId: id }),
      annotations: READ_ONLY,
    },
    ({ playerId, leagueId }) => handle(() => client.playerInLeague(playerId, leagueId)),
  );

  server.registerTool(
    "fantasy_current_week",
    {
      description: "Jornada actual de la competición. Lectura pública, no requiere sesión.",
      annotations: READ_ONLY,
    },
    () => handle(() => client.currentWeek()),
  );

  server.registerTool(
    "fantasy_calendar",
    {
      description: "Calendario y resultados de una jornada. Lectura pública.",
      inputSchema: z.object({ week }),
      annotations: READ_ONLY,
    },
    ({ week: weekNumber }) => handle(() => client.calendar(weekNumber)),
  );

  server.registerTool(
    "fantasy_week_stats",
    {
      description: "Estadísticas de los jugadores en una jornada. Lectura pública; puede devolver 404 antes de que empiece la jornada.",
      inputSchema: z.object({ week }),
      annotations: READ_ONLY,
    },
    ({ week: weekNumber }) => handle(() => client.weekStats(weekNumber)),
  );

  server.registerTool(
    "fantasy_shield_status",
    {
      description: "Comprobar si una ficha propia está blindada frente a cláusula.",
      inputSchema: z.object({ leagueId: id, playerTeamId: id }),
      annotations: READ_ONLY,
    },
    ({ leagueId, playerTeamId }) => handle(() => client.shieldStatus(leagueId, playerTeamId)),
  );

  // ---------- escrituras: solo si FANTASY_ENABLE_WRITES=true ----------
  if (WRITES_ENABLED) {
    server.registerTool(
      "fantasy_sell_player",
      {
        description:
          "Poner en venta una ficha propia. playerTeamId es el id de la ficha en tu plantilla (lo devuelve fantasy_team), no el id del jugador maestro. salePrice debe ser al menos el valor de mercado del jugador.",
        inputSchema: z.object({
          leagueId: id,
          playerTeamId: id.describe("ID de la ficha en tu plantilla (playerTeamId)"),
          salePrice: z.coerce.number().int().positive(),
          confirm,
        }),
        annotations: WRITE,
      },
      ({ leagueId, playerTeamId, salePrice, confirm: phrase }) =>
        handle(async () => {
          requiresConfirmation(phrase);
          await validateSalePrice(leagueId, playerTeamId, salePrice);
          return client.sellPlayer(leagueId, playerTeamId, salePrice);
        }),
    );

    server.registerTool(
      "fantasy_withdraw_market_player",
      {
        description:
          "Retirar del mercado una ficha propia que tengas en venta. marketId es el id de la entrada devuelta por fantasy_market (discr=marketPlayerTeam).",
        inputSchema: z.object({
          leagueId: id,
          marketId: id.describe("ID de la entrada de mercado (marketId)"),
          confirm,
        }),
        annotations: WRITE,
      },
      ({ leagueId, marketId, confirm: phrase }) =>
        handle(async () => {
          requiresConfirmation(phrase);
          return client.withdrawMarketPlayer(leagueId, marketId);
        }),
    );

    server.registerTool(
      "fantasy_pay_buyout_clause",
      {
        description: "Pagar la cláusula de rescisión de un jugador de otro equipo. Operación irreversible.",
        inputSchema: z.object({ leagueId: id, playerId: id, amount: z.coerce.number().int().positive(), confirm }),
        annotations: WRITE,
      },
      ({ leagueId, playerId, amount, confirm: phrase }) =>
        handle(async () => {
          requiresConfirmation(phrase);
          return client.payClause(leagueId, playerId, amount);
        }),
    );

    server.registerTool(
      "fantasy_increase_buyout_clause",
      {
        description: "Subir la cláusula de rescisión de una ficha propia.",
        inputSchema: z.object({ leagueId: id, playerId: id, amount: z.coerce.number().int().positive(), confirm }),
        annotations: WRITE,
      },
      ({ leagueId, playerId, amount, confirm: phrase }) =>
        handle(async () => {
          requiresConfirmation(phrase);
          return client.increaseClause(leagueId, playerId, amount);
        }),
    );

    server.registerTool(
      "fantasy_accept_offer",
      {
        description: "Aceptar una oferta de mercado. El importe debe coincidir con el visible.",
        inputSchema: z.object({
          leagueId: id,
          marketId: id,
          offerId: id,
          money: z.coerce.number().int().positive(),
          confirm,
        }),
        annotations: WRITE,
      },
      ({ leagueId, marketId, offerId, money, confirm: phrase }) =>
        handle(async () => {
          requiresConfirmation(phrase);
          return client.acceptOffer(leagueId, marketId, offerId, money);
        }),
    );

    server.registerTool(
      "fantasy_reject_offer",
      {
        description: "Rechazar una oferta de mercado.",
        inputSchema: z.object({ leagueId: id, marketId: id, offerId: id, confirm }),
        annotations: WRITE,
      },
      ({ leagueId, marketId, offerId, confirm: phrase }) =>
        handle(async () => {
          requiresConfirmation(phrase);
          return client.rejectOffer(leagueId, marketId, offerId);
        }),
    );

    server.registerTool(
      "fantasy_make_bid",
      {
        description:
          "Pujar por un jugador del mercado (libre o en venta por otro mánager). marketId es el id de la entrada devuelta por fantasy_market. El importe debe ser al menos max(salePrice, marketValue).",
        inputSchema: z.object({
          leagueId: id,
          marketId: id.describe("ID de la entrada de mercado (marketId)"),
          money: z.coerce.number().int().positive(),
          confirm,
        }),
        annotations: WRITE,
      },
      ({ leagueId, marketId, money, confirm: phrase }) =>
        handle(async () => {
          requiresConfirmation(phrase);
          await validateBidAmount(leagueId, marketId, money);
          return client.makeBid(leagueId, marketId, money);
        }),
    );

    server.registerTool(
      "fantasy_modify_bid",
      {
        description:
          "Modificar el importe de una puja propia pendiente. bidId es el id devuelto en el campo bid de fantasy_market. El importe debe ser al menos max(salePrice, marketValue) de la entrada.",
        inputSchema: z.object({
          leagueId: id,
          marketId: id,
          bidId: id.describe("ID de tu puja pendiente (bid.id)"),
          money: z.coerce.number().int().positive(),
          confirm,
        }),
        annotations: WRITE,
      },
      ({ leagueId, marketId, bidId, money, confirm: phrase }) =>
        handle(async () => {
          requiresConfirmation(phrase);
          await validateBidAmount(leagueId, marketId, money);
          return client.modifyBid(leagueId, marketId, bidId, money);
        }),
    );

    server.registerTool(
      "fantasy_set_lineup",
      {
        description:
          "Reemplazar la alineación de un equipo. AVANZADO: debes pasar el payload exacto que espera la API (11 jugadores y formación válida).",
        inputSchema: z.object({
          teamId: id,
          lineup: z.record(z.string(), z.unknown()).describe("Payload crudo de la alineación"),
          confirm,
        }),
        annotations: WRITE,
      },
      ({ teamId, lineup, confirm: phrase }) =>
        handle(async () => {
          requiresConfirmation(phrase);
          return client.setLineup(teamId, lineup);
        }),
    );
  }
}
