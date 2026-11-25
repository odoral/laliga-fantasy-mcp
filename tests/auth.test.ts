import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildAuthorizeUrl,
  extractCode,
  jwtExpiry,
  requiresConfirmation,
} from "../src/auth.ts";

test("extractCode acepta la URL de redirección de la app", () => {
  const result = extractCode(
    'authredirect://com.lfp.laligafantasy?code=abc%2Bdef&state=xyz"',
  );
  assert.equal(result.code, "abc+def");
  assert.equal(result.state, "xyz");
});

test("extractCode acepta un código suelto y rechaza texto inválido", () => {
  assert.deepEqual(extractCode("  AbC123.xYz-9  "), { code: "AbC123.xYz-9" });
  assert.throws(() => extractCode("esto no es un código"), /No se reconoce/);
  assert.throws(() => extractCode(""), /No se recibió/);
});

test("la URL de autorización usa PKCE S256 y el redirect de la app", () => {
  const url = new URL(buildAuthorizeUrl("challenge", "estado"));
  assert.equal(url.searchParams.get("code_challenge"), "challenge");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("redirect_uri"), "authredirect://com.lfp.laligafantasy");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("state"), "estado");
});

test("jwtExpiry lee exp sin verificar la firma", () => {
  const payload = Buffer.from(JSON.stringify({ exp: 2_000_000_000 })).toString("base64url");
  assert.equal(jwtExpiry(`header.${payload}.firma`), 2_000_000_000_000);
  assert.equal(jwtExpiry("token.raro"), null);
});

test("las mutaciones exigen la frase de confirmación", () => {
  assert.doesNotThrow(() => requiresConfirmation("CONFIRMAR"));
  assert.throws(() => requiresConfirmation("confirmar"), /No confirmada|no confirmada/);
});
