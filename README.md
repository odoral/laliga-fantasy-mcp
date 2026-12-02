# LaLiga Fantasy MCP

Servidor [MCP](https://modelcontextprotocol.io/) sobre **stdio** para consultar (y, opcionalmente, operar) una liga de LaLiga Fantasy usando los mismos endpoints que la app oficial (`com.lfp.laligafantasy`).

> **Aviso:** la API es privada y no está documentada públicamente. Puede cambiar sin previo aviso. Proyecto no oficial, no afiliado con LaLiga. Úsalo bajo tu responsabilidad y respeta las condiciones de uso del juego.

## Requisitos

- Node.js >= 20
- Un cliente MCP con soporte para servidores stdio

No hace falta clonar el repo ni compilar: el paquete se publica en npm y `npx` lo descarga y lo ejecuta. Para instalarlo de forma persistente: `npm install -g laliga-fantasy-mcp`.

## Configurar el cliente MCP

El servidor se lanza por stdio, sin puertos:

```json
{
  "mcpServers": {
    "laliga-fantasy": {
      "command": "npx",
      "args": ["-y", "laliga-fantasy-mcp"]
    }
  }
}
```

Con Claude Code, por ejemplo:

```bash
claude mcp add laliga-fantasy -- npx -y laliga-fantasy-mcp
```

Para fijar una versión concreta (recomendado si quieres resultados reproducibles), usa `npx -y laliga-fantasy-mcp@0.1.0`. Las variables de entorno de la tabla siguiente se pueden pasar en un bloque `"env"` junto a `"args"`.

## Desarrollo local

```bash
git clone <url-del-repo> fantasy-mcp
cd fantasy-mcp
npm install
npm run dev   # usa tsx, sin compilar
npm pack --dry-run  # comprueba qué se publica
```

`npm install` ejecuta `prepare`, que compila `dist/`; `npm publish` ejecuta antes `prepublishOnly` (tests + build).

## Sesión

La mayoría de las herramientas necesitan iniciar sesión con la cuenta de LaLiga:

1. `fantasy_login_start` devuelve una URL de Azure B2C (OAuth2 + PKCE).
2. Ábrela en el navegador e inicia sesión.
3. En DevTools → Network (con *Preserve log* activado), copia la URL de la petición cancelada `authredirect://com.lfp.laligafantasy?code=...` (o solo el parámetro `code`).
4. `fantasy_login_complete` con esa URL canjea el código por tokens.

El código es de un solo uso y caduca en minutos; la URL de autorización debe ser la última que generaste. El access token dura ~24 h y se refresca automáticamente con el refresh token (~90 días). Los tokens se guardan con permisos `0600` en `FANTASY_TOKENS_PATH` (por defecto `$HOME/.laliga-fantasy-mcp/tokens.json`) y **nunca** se devuelven en las herramientas: `fantasy_auth_status` solo informa de si hay sesión y cuándo caduca.

Si ya tienes un token, puedes usar `FANTASY_ACCESS_TOKEN` en lugar del flujo interactivo (en ese caso no hay refresh automático).

### Lecturas públicas

Estas herramientas funcionan **sin sesión**: `fantasy_current_week`, `fantasy_calendar`, `fantasy_week_stats`, `fantasy_teams_master`, `fantasy_players` y `fantasy_player_market_value`. El resto requiere login.

## Herramientas

Sesión: `fantasy_auth_status`, `fantasy_login_start`, `fantasy_login_complete`, `fantasy_logout`.

Cuenta y liga: `fantasy_me`, `fantasy_leagues`, `fantasy_teams_master`, `fantasy_league_teams`.

Jornada: `fantasy_current_week`, `fantasy_calendar`, `fantasy_week_stats`.

Equipo: `fantasy_team`, `fantasy_team_money`, `fantasy_lineup`, `fantasy_shield_status`.

Clasificación y actividad: `fantasy_standings`, `fantasy_league_activity`.

Mercado: `fantasy_market`, `fantasy_market_history`, `fantasy_player_offers`.

Jugadores: `fantasy_players`, `fantasy_player_market_value`, `fantasy_player_in_league`.

`fantasy_leagues` devuelve los `leagueId` y `teamId` necesarios para las demás herramientas. **Los ID de liga pueden llevar ceros a la izquierda** (p. ej. `"017640159"`): pásalos como string exactamente como los devuelve `fantasy_leagues`, porque la API distingue ese valor de `17640159` y responde `404` si se pierden los ceros. `fantasy_players` puede devolver varias centenas de KB.

### Escrituras (desactivadas por defecto)

Define `FANTASY_ENABLE_WRITES=true` para que aparezcan. Todas exigen además `confirm: "CONFIRMAR"`:

- `fantasy_sell_player` (`playerTeamId` = id de la ficha en tu plantilla, no el id del jugador maestro; `salePrice` debe ser al menos el valor de mercado del jugador, se valida antes de publicar)
- `fantasy_make_bid` (`marketId` = id de la entrada devuelta por `fantasy_market`; el importe debe ser al menos `max(salePrice, marketValue)`, se valida antes de pujar)
- `fantasy_modify_bid` (`bidId` = `bid.id` de `fantasy_market`; cambia el importe de tu puja pendiente, con el mismo mínimo)
- `fantasy_pay_buyout_clause`
- `fantasy_increase_buyout_clause`
- `fantasy_accept_offer`
- `fantasy_reject_offer`
- `fantasy_set_lineup` (avanzado: hay que pasar el payload exacto esperado por la API)

Las operaciones de cláusula y venta son reales e irreversibles. Comprueba siempre el importe y el jugador antes de confirmar. La API solo responde a la competición 1 (Primera División) salvo que se configure otro `FANTASY_COMPETITION_ID`.

## Variables de entorno

| Variable | Valor por defecto | Uso |
| --- | --- | --- |
| `FANTASY_API_BASE` | `https://fantasy-api.llt-services.com/api` | Host de la API (útil para tests) |
| `FANTASY_COMPETITION_ID` | `1` | Competición (1 = Primera División) |
| `FANTASY_TOKENS_PATH` | `$HOME/.laliga-fantasy-mcp/tokens.json` | Archivo de tokens |
| `FANTASY_ACCESS_TOKEN` | — | Bearer ya obtenido; desactiva el login OAuth |
| `FANTASY_ENABLE_WRITES` | `false` | Habilita las herramientas de escritura |
| `DEBUG_ENABLED` | `false` | Escribe un log con todas las peticiones y respuestas HTTP |
| `DEBUG_LOG_PATH` | `$HOME/.laliga-fantasy-mcp/api.log` | Ruta del log de depuración (admite `$HOME`, `${HOME}` y `~`) |

### Log de depuración

Define `DEBUG_ENABLED=true` para crear un fichero **JSON Lines**: una línea por petición HTTP (incluidas las de OAuth y los reintentos) y otra por respuesta. Con el valor por defecto (`false`) no se crea ningún fichero y no hay sobrecarga.

Cada línea incluye marca de tiempo, un `id` para emparejar petición y respuesta, método, URL, cabeceras, cuerpo, estado, duración y, si falla la conexión, el error. Los secretos (`Authorization`, tokens, códigos OAuth, claves de API y cookies) se sustituyen por `[REDACTED]`; aun así, el fichero se crea con permisos `0600` y conviene no compartirlo.

Ejemplo para ver el intercambio de una llamada:

```bash
# Tras activar DEBUG_ENABLED=true en la configuración del cliente MCP:
jq -c 'select(.id == 1)' ~/.laliga-fantasy-mcp/api.log
```

En `FANTASY_TOKENS_PATH` y `DEBUG_LOG_PATH` puedes usar `$HOME`, `${HOME}` o `~` como prefijo: el servidor lo expande con la variable de entorno `HOME` (y usa el directorio home del sistema si no está definida). En la configuración JSON, `${HOME}` requiere que el cliente expanda variables de entorno; si el tuyo no lo hace, pon la ruta absoluta.

## Desarrollo

```bash
npm run typecheck   # tipos
npm test            # compila y ejecuta tests unitarios + MCP por stdio
npm run build       # genera dist/
```

Los tests usan un servidor HTTP local y un cliente MCP real; no necesitan credenciales ni acceso a la API de LaLiga.

## Publicar una nueva versión

```bash
git tag v1.2.3
git push --tags
```

El workflow `publish.yml` toma la versión del tag (`v1.2.3` → `1.2.3`) y actualiza `package.json`, `package-lock.json` y `server.json` antes de publicar, así que no hace falta editar esos archivos a mano. Al terminar, crea una release de GitHub para el tag con el changelog de los commits desde el tag de versión anterior. Para publicar en local, `npm publish` sigue ejecutando `prepublishOnly` y `prepare`.

El tarball contiene solo `dist/`, `README.md`, `LICENSE` y `package.json` (`npm pack --dry-run` para verificarlo).

### Registro oficial de MCP

`package.json` declara `mcpName: io.github.odoral/laliga-fantasy-mcp` y `server.json` describe el paquete npm con transporte `stdio`. El namespace exige autenticarse con ese usuario de GitHub. Tras publicar en npm:

```bash
mcp-publisher validate server.json
mcp-publisher login github       # en CI: github --token "$MCP_GITHUB_TOKEN"
mcp-publisher publish
```

### CI

- `.github/workflows/ci.yml`: `npm ci`, tests y verificación del tarball en cada push/PR.
- `.github/workflows/publish.yml`: al pushear un tag `v*`, toma la versión del tag y la aplica a `package.json`, `package-lock.json` y `server.json`, publica en npm y en el registro de MCP, y crea una release de GitHub con el changelog desde el tag anterior. Requiere los secretos `NPM_TOKEN` y `MCP_GITHUB_TOKEN` (PAT de GitHub con `read:org`); la autenticación OIDC de GitHub Actions no está disponible en Gitea Actions.

## Detalles técnicos

- SDK oficial `@modelcontextprotocol/server` v2 sobre stdio (`serveStdio`, compatible con clientes 2025 y con el protocolo 2026-07-28), validación con Zod. `@modelcontextprotocol/client` v2 se usa solo en tests.
- Cliente HTTP con timeouts, `x-lang=es`, reintento ante `429` y refresh del bearer en `401` para lecturas. Las mutaciones no se reintentan para evitar duplicarlas.
- Las rutas se construyen internamente y los IDs se validan como numéricos antes de interpolarlos; el cliente no acepta rutas arbitrarias del modelo.
- Los errores de la API se devuelven al modelo como `isError: true` con el mensaje (sin tokens).
- El log de depuración envuelve `fetch`, así que cubre reintentos y peticiones OAuth, y nunca escribe en stdout/stderr (reservados para MCP).

Contratos de endpoints y OAuth contrastados con [la-liga-fantasy-analyzer](https://github.com/sergioalmela/la-liga-fantasy-analyzer) (`docs/api-2026-27.md`) y [fantasybot](https://github.com/jonortega20/fantasybot).
