import assert from "node:assert/strict";
import { after, before, test } from "node:test";

function makeJwt(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString("base64url");
  return `${header}.${payload}.firma`;
}

process.env.FANTASY_ACCESS_TOKEN = makeJwt(Math.floor(Date.now() / 1000) + 3600);

const { FantasyClient, FantasyApiError, idPart, pagePart, weekPart } = await import(
  "../src/client.ts"
);

interface Captured {
  url: string;
  init: RequestInit;
}

const captured: Captured[] = [];
const originalFetch = globalThis.fetch;

before(() => {
  globalThis.fetch = async (input, init) => {
    captured.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
});

after(() => {
  globalThis.fetch = originalFetch;
});

test("las rutas usan el prefijo de competición y añaden x-lang", async () => {
  captured.length = 0;
  const client = new FantasyClient();
  await client.standing(42, 7);

  assert.equal(captured.length, 1);
  const url = new URL(captured[0]!.url);
  assert.equal(url.pathname, "/api/v1/competition/1/leagues/42/standing/7");
  assert.equal(url.searchParams.get("x-lang"), "es");
  assert.match(String(captured[0]!.init.headers && (captured[0]!.init.headers as Record<string, string>).Authorization), /^Bearer /);
});

test("calendar envía weekNumber como parámetro", async () => {
  captured.length = 0;
  await new FantasyClient().calendar(3);
  const url = new URL(captured[0]!.url);
  assert.equal(url.pathname, "/api/v1/competition/1/calendar");
  assert.equal(url.searchParams.get("weekNumber"), "3");
});

test("las escrituras envían el body esperado", async () => {
  captured.length = 0;
  await new FantasyClient().sellPlayer(10, 20, 1500);
  assert.equal(captured[0]!.init.method, "POST");
  assert.deepEqual(JSON.parse(String(captured[0]!.init.body)), {
    playerId: "20",
    salePrice: 1500,
  });
});

test("withdrawMarketPlayer usa DELETE sobre la entrada de mercado", async () => {
  captured.length = 0;
  await new FantasyClient().withdrawMarketPlayer("017668671", "65370141");
  assert.equal(captured.length, 1);
  assert.equal(captured[0]!.init.method, "DELETE");
  const url = new URL(captured[0]!.url);
  assert.equal(
    url.pathname,
    "/api/v1/competition/1/league/017668671/market/65370141/delete",
  );
  assert.equal(captured[0]!.init.body, undefined);
});

test("makeBid usa la ruta de puja y envía money", async () => {
  captured.length = 0;
  await new FantasyClient().makeBid("017640159", "725151598", 2300000);
  assert.equal(captured.length, 1);
  assert.equal(captured[0]!.init.method, "POST");
  const url = new URL(captured[0]!.url);
  assert.equal(
    url.pathname,
    "/api/v1/competition/1/league/017640159/market/725151598/bid",
  );
  assert.deepEqual(JSON.parse(String(captured[0]!.init.body)), { money: 2300000 });
});

test("modifyBid usa PUT y envía money", async () => {
  captured.length = 0;
  await new FantasyClient().modifyBid("017640159", "725151598", "62670499", 2250000);
  assert.equal(captured.length, 1);
  assert.equal(captured[0]!.init.method, "PUT");
  const url = new URL(captured[0]!.url);
  assert.equal(
    url.pathname,
    "/api/v1/competition/1/league/017640159/market/725151598/bid/62670499",
  );
  assert.deepEqual(JSON.parse(String(captured[0]!.init.body)), { money: 2250000 });
});

test("con token de entorno un 401 no intenta refrescar", async () => {
  const client = new FantasyClient();
  let attempts = 0;
  globalThis.fetch = async () => {
    attempts += 1;
    if (attempts === 1) {
      return new Response("no autorizado", { status: 401 });
    }
    return new Response("{}", { status: 200 });
  };
  await assert.rejects(
    () => client.me(),
    /El token de FANTASY_ACCESS_TOKEN ha caducado/,
  );
  assert.equal(attempts, 1, "con token de entorno no se debe intentar refrescar");
  globalThis.fetch = async (input, init) => {
    captured.push({ url: String(input), init: init ?? {} });
    return new Response("{}", { status: 200 });
  };
});

test("errores HTTP se convierten en FantasyApiError con el status", async () => {
  globalThis.fetch = async () => new Response("no encontrado", { status: 404 });
  await assert.rejects(
    () => new FantasyClient().currentWeek(),
    (error: unknown) =>
      error instanceof FantasyApiError &&
      error.status === 404 &&
      error.message.includes("404"),
  );
  globalThis.fetch = async (input, init) => {
    captured.push({ url: String(input), init: init ?? {} });
    return new Response("{}", { status: 200 });
  };
});

test("los IDs se validan antes de interpolarlos en la ruta", () => {
  assert.equal(idPart(15, "leagueId"), "15");
  assert.equal(idPart("017640159", "leagueId"), "017640159");
  assert.throws(() => idPart("1/../2", "leagueId"), /numérico/);
  assert.throws(() => weekPart(0), /entero positivo/);
  assert.equal(pagePart(0), 0);
  assert.throws(() => pagePart(-1), />= 0/);
});
