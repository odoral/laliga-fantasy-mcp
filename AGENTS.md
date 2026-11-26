# AGENTS.md

## Verify

- `npm ci` also builds via `prepare`; `dist/` is gitignored output — never edit or commit it.
- `npm run typecheck` covers `src/` only (`tests/` is excluded from `tsconfig.json`, so test files are transpile-only).
- `npm test` = `npm run build && tsx --test tests/*.test.ts`: always rebuild after editing `src/`. Single file: `npm run build && npx tsx --test tests/mcp.test.ts`.
- `tests/mcp.test.ts` spawns `dist/index.js`, not `src/index.ts`; stale `dist/` gives misleading results.
- `npm pack --dry-run` is the tarball check CI runs. There is no lint/format script.

## Wiring and runtime

- `src/index.ts` → `registerTools()` in `src/tools.ts` → `src/client.ts` → `src/config.ts` / `src/auth.ts`.
- `src/config.ts` reads all env vars at module import; tests set env before dynamic `import()` of these modules.
- This is a stdio MCP server: stdout/stderr are the protocol. Never `console.log`. HTTP tracing goes through `loggedFetch` to a redacted JSONL file at `DEBUG_LOG_PATH`, only when `DEBUG_ENABLED=true`.
- API calls send `x-lang=es` and the `FANTASY_COMPETITION_ID` prefix; one retry on 429, bearer refresh on 401 for GETs only. Mutations are never retried.
- Tool results are JSON text; errors become `isError: true` with the message only, never tokens.

## Domain gotchas

- League IDs may have leading zeros (`"017640159"`): keep them as strings; numeric conversion changes the ID and the API returns 404.
- Write tools are registered only with `FANTASY_ENABLE_WRITES=true` and each call requires `confirm: "CONFIRMAR"`.
- `sellPlayer` sends `playerTeamId` in the API field `playerId`; sale price must be >= market value. Bids must be >= `max(salePrice, marketValue)`, checked in `src/tools.ts` before any mutation.
- `marketId` is an entry from `fantasy_market`; `bidId` is `bid.id` from that response.
- README, tool descriptions, errors, and test names are Spanish; keep new user-facing strings in Spanish.

## Tests and releases

- Tests need no credentials: a local HTTP fake upstream plus a real MCP client over stdio. Do not point them at the live API.
- CI (Node 20) runs `npm ci`, `npm test`, `npm pack --dry-run` on every push and PR.
- Release by pushing a `vX.Y.Z` tag only. `publish.yml` writes the version into `package.json`, `package-lock.json`, and `server.json`, then force-moves the tag; do not hand-edit versions or run `mcp-publisher` locally.
