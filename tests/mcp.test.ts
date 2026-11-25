import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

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

async function connectServer(env: Record<string, string>) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: { ...process.env, FANTASY_ENABLE_WRITES: "false", ...env },
  });
  const mcpClient = new Client({ name: "test", version: "1.0.0" }, { capabilities: {} });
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
