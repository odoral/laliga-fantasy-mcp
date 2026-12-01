import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";

const serverPath = fileURLToPath(new URL("../dist/index.js", import.meta.url));

function makeJwt(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString("base64url");
  return `${header}.${payload}.firma`;
}

async function startFakeUpstream(response: unknown) {
  const requests: string[] = [];
  const upstream = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(response));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as AddressInfo).port;
  return {
    requests,
    baseUrl: `http://127.0.0.1:${port}/api`,
    close: () => new Promise<void>((resolve) => upstream.close(() => resolve())),
  };
}

async function startRoutingUpstream(
  responder: (method: string, pathname: string) => unknown,
) {
  const requests: string[] = [];
  const upstream = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    requests.push(`${req.method} ${url.pathname}`);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(responder(req.method ?? "GET", url.pathname)));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as AddressInfo).port;
  return {
    requests,
    baseUrl: `http://127.0.0.1:${port}/api`,
    close: () => new Promise<void>((resolve) => upstream.close(() => resolve())),
  };
}

async function connectServer(
  env: Record<string, string>,
  versionNegotiation?: { mode: "auto" | { pin: string } },
) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: { ...process.env, FANTASY_ENABLE_WRITES: "false", ...env },
  });
  const mcpClient = new Client(
    { name: "test", version: "1.0.0" },
    { capabilities: {}, ...(versionNegotiation ? { versionNegotiation } : {}) },
  );
  await mcpClient.connect(transport);
  return mcpClient;
}

test("el servidor habla MCP por stdio y expone las herramientas de lectura", async () => {
  const upstream = await startFakeUpstream({ week: 12 });
  const mcpClient = await connectServer({
    FANTASY_API_BASE: upstream.baseUrl,
    FANTASY_ACCESS_TOKEN: makeJwt(Math.floor(Date.now() / 1000) + 3600),
  });

  try {
    const { tools } = await mcpClient.listTools();
    const names = tools.map((tool) => tool.name);
    assert.ok(names.includes("fantasy_leagues"));
    assert.ok(names.includes("fantasy_login_start"));
    assert.ok(!names.includes("fantasy_sell_player"), "las escrituras deben estar desactivadas");
    assert.ok(!names.includes("fantasy_withdraw_market_player"), "las escrituras deben estar desactivadas");

    const auth = await mcpClient.callTool({ name: "fantasy_auth_status", arguments: {} });
    const authText = (auth.content[0] as { text: string }).text;
    assert.equal(JSON.parse(authText).source, "env");

    const week = await mcpClient.callTool({
      name: "fantasy_current_week",
      arguments: {},
    });
    assert.deepEqual(JSON.parse((week.content[0] as { text: string }).text), { week: 12 });
    assert.equal(upstream.requests[0], "GET /api/v1/competition/1/week/current?x-lang=es");
  } finally {
    await mcpClient.close();
    await upstream.close();
  }
});

test("el servidor negocia el protocolo 2026-07-28 por stdio", async () => {
  const upstream = await startFakeUpstream({ week: 12 });
  const mcpClient = await connectServer(
    {
      FANTASY_API_BASE: upstream.baseUrl,
      FANTASY_ACCESS_TOKEN: makeJwt(Math.floor(Date.now() / 1000) + 3600),
    },
    { mode: { pin: "2026-07-28" } },
  );

  try {
    assert.equal(mcpClient.getProtocolEra(), "modern");

    const { tools } = await mcpClient.listTools();
    assert.ok(tools.some((tool) => tool.name === "fantasy_current_week"));

    const week = await mcpClient.callTool({ name: "fantasy_current_week", arguments: {} });
    assert.deepEqual(JSON.parse((week.content[0] as { text: string }).text), { week: 12 });
  } finally {
    await mcpClient.close();
    await upstream.close();
  }
});

test("fantasy_sell_player no publica por debajo del valor de mercado", async () => {
  let sellCalls = 0;
  const upstream = await startRoutingUpstream((method, pathname) => {
    if (method === "GET" && pathname.endsWith("/leagues/017640159/teams")) {
      return [
        {
          players: [
            { playerTeamId: "20", playerMaster: { marketValue: 1500 } },
          ],
        },
      ];
    }
    if (method === "POST" && pathname.endsWith("/market/sell")) {
      sellCalls += 1;
      return { ok: true };
    }
    return {};
  });
  const mcpClient = await connectServer({
    FANTASY_API_BASE: upstream.baseUrl,
    FANTASY_ACCESS_TOKEN: makeJwt(Math.floor(Date.now() / 1000) + 3600),
    FANTASY_ENABLE_WRITES: "true",
  });

  try {
    const cheap = await mcpClient.callTool({
      name: "fantasy_sell_player",
      arguments: {
        leagueId: "017640159",
        playerTeamId: "20",
        salePrice: 1499,
        confirm: "CONFIRMAR",
      },
    });
    assert.equal(cheap.isError, true);
    assert.match((cheap.content[0] as { text: string }).text, /valor de mercado/);
    assert.equal(sellCalls, 0, "no se debe enviar la venta si el precio es inválido");

    const valid = await mcpClient.callTool({
      name: "fantasy_sell_player",
      arguments: {
        leagueId: "017640159",
        playerTeamId: "20",
        salePrice: 1800,
        confirm: "CONFIRMAR",
      },
    });
    assert.equal(valid.isError, undefined);
    assert.equal(sellCalls, 1);

    const unknown = await mcpClient.callTool({
      name: "fantasy_sell_player",
      arguments: {
        leagueId: "017640159",
        playerTeamId: "999",
        salePrice: 1800,
        confirm: "CONFIRMAR",
      },
    });
    assert.equal(unknown.isError, true);
    assert.match((unknown.content[0] as { text: string }).text, /No se pudo consultar/);
    assert.equal(sellCalls, 1);
  } finally {
    await mcpClient.close();
    await upstream.close();
  }
});

test("las pujas rechazan importes por debajo de max(salePrice, marketValue)", async () => {
  let bidCalls = 0;
  let modifyCalls = 0;
  const upstream = await startRoutingUpstream((method, pathname) => {
    if (method === "GET" && pathname.endsWith("/league/017640159/market")) {
      return [
        { id: "555", salePrice: 2_000_000, playerMaster: { marketValue: 2_300_000 } },
        { id: "556", salePrice: 3_000_000, playerMaster: { marketValue: 2_500_000 } },
      ];
    }
    if (method === "POST" && pathname.endsWith("/market/555/bid")) {
      bidCalls += 1;
      return { ok: true };
    }
    if (method === "PUT" && pathname.endsWith("/market/555/bid/777")) {
      modifyCalls += 1;
      return { ok: true };
    }
    return {};
  });
  const mcpClient = await connectServer({
    FANTASY_API_BASE: upstream.baseUrl,
    FANTASY_ACCESS_TOKEN: makeJwt(Math.floor(Date.now() / 1000) + 3600),
    FANTASY_ENABLE_WRITES: "true",
  });

  try {
    const low = await mcpClient.callTool({
      name: "fantasy_make_bid",
      arguments: {
        leagueId: "017640159", marketId: "555", money: 2_000_000, confirm: "CONFIRMAR",
      },
    });
    assert.equal(low.isError, true);
    assert.match((low.content[0] as { text: string }).text, /inferior al mínimo 2300000/);
    assert.equal(bidCalls, 0);

    const aboveMarketValue = await mcpClient.callTool({
      name: "fantasy_make_bid",
      arguments: {
        leagueId: "017640159", marketId: "555", money: 2_300_000, confirm: "CONFIRMAR",
      },
    });
    assert.equal(aboveMarketValue.isError, undefined);
    assert.equal(bidCalls, 1);

    const belowSalePrice = await mcpClient.callTool({
      name: "fantasy_make_bid",
      arguments: {
        leagueId: "017640159", marketId: "556", money: 2_800_000, confirm: "CONFIRMAR",
      },
    });
    assert.equal(belowSalePrice.isError, true);
    assert.match((belowSalePrice.content[0] as { text: string }).text, /inferior al mínimo 3000000/);
    assert.equal(bidCalls, 1);

    const lowModify = await mcpClient.callTool({
      name: "fantasy_modify_bid",
      arguments: {
        leagueId: "017640159", marketId: "555", bidId: "777", money: 2_100_000, confirm: "CONFIRMAR",
      },
    });
    assert.equal(lowModify.isError, true);
    assert.equal(modifyCalls, 0);

    const okModify = await mcpClient.callTool({
      name: "fantasy_modify_bid",
      arguments: {
        leagueId: "017640159", marketId: "555", bidId: "777", money: 2_400_000, confirm: "CONFIRMAR",
      },
    });
    assert.equal(okModify.isError, undefined);
    assert.equal(modifyCalls, 1);

    const unknownMarket = await mcpClient.callTool({
      name: "fantasy_make_bid",
      arguments: {
        leagueId: "017640159", marketId: "999", money: 5_000_000, confirm: "CONFIRMAR",
      },
    });
    assert.equal(unknownMarket.isError, true);
    assert.match((unknownMarket.content[0] as { text: string }).text, /No se encontró la entrada de mercado/);
    assert.equal(bidCalls, 1);
  } finally {
    await mcpClient.close();
    await upstream.close();
  }
});

test("las lecturas públicas funcionan sin sesión y las privadas avisan", async () => {
  const upstream = await startFakeUpstream({ week: 12 });
  const mcpClient = await connectServer({
    FANTASY_API_BASE: upstream.baseUrl,
    FANTASY_TOKENS_PATH: "/tmp/opencode/fantasy-mcp-test-no-token.json",
    FANTASY_ACCESS_TOKEN: "",
  });

  try {
    const week = await mcpClient.callTool({ name: "fantasy_current_week", arguments: {} });
    assert.equal(week.isError, undefined);

    const leagues = await mcpClient.callTool({ name: "fantasy_leagues", arguments: {} });
    assert.equal(leagues.isError, true);
    assert.match((leagues.content[0] as { text: string }).text, /No hay sesión guardada/);
  } finally {
    await mcpClient.close();
    await upstream.close();
  }
});
