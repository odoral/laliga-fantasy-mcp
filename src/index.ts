#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerTools } from "./tools.js";

const server = new McpServer(
  { name: "laliga-fantasy-mcp", version: "0.1.0" },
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

await server.connect(new StdioServerTransport());

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void server.close().finally(() => process.exit(0));
  });
}
