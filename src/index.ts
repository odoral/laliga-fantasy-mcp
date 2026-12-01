#!/usr/bin/env node
import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { registerTools } from "./tools.js";

const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };

function createServer(): McpServer {
  const server = new McpServer(
    { name: "laliga-fantasy-mcp", version },
    {
      instructions:
        "Servidor MCP de LALIGA Fantasy. Usa fantasy_auth_status para comprobar la sesión; " +
        "fantasy_login_start y fantasy_login_complete si hace falta iniciar sesión. " +
        "fantasy_leagues devuelve los IDs de liga y equipo necesarios para el resto de herramientas. " +
        "Las herramientas de escritura solo existen si se activa FANTASY_ENABLE_WRITES=true y requieren confirm: CONFIRMAR. " +
        "API no oficial: puede cambiar sin aviso.",
      capabilities: { tools: {} },
    },
  );

  registerTools(server);
  return server;
}

const handle = serveStdio(createServer);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void handle.close().finally(() => process.exit(0));
  });
}
