import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = await mkdtemp(path.join(os.tmpdir(), "fantasy-mcp-no-debug-"));
const logPath = path.join(dir, "api.log");
process.env.DEBUG_ENABLED = "false";
process.env.DEBUG_LOG_PATH = logPath;

const { loggedFetch } = await import("../src/debug-log.ts");
const originalFetch = globalThis.fetch;

after(async () => {
  globalThis.fetch = originalFetch;
  await rm(dir, { recursive: true, force: true });
});

test("con DEBUG_ENABLED=false no se crea el fichero de log", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 200 });

  const response = await loggedFetch("https://example.test/api");

  assert.equal(response.status, 200);
  await assert.rejects(
    () => stat(logPath),
    (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT",
  );
});
