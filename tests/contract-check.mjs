// Alarma de contrato cliente↔servidor (alto A1 + decisión 19, 1.0.57).
//
// Los tipos/límites del cliente salían de la copia del servidor del
// artefacto (ts-spaces/home-stuff/server), que ya no se mantiene y ya
// divergía del servidor real. Esta alarma mira SIEMPRE al servidor de
// verdad (home-stuff-server-supabase/src/actions.ts, solo lectura) y a
// lo que el cliente llama de verdad (api.<acción> en client/src):
//
//  - toda acción llamada por el cliente existe en el servidor real;
//  - el cliente no importa tipos/límites de la copia muerta del
//    artefacto («../../server/src/actions»);
//  - claves sensibles presentes en el servidor real y, cuando el
//    cliente las usa, también en el cliente: household nullable en
//    getState, shortfall, twoFactorCode en deleteAccount, contraseña
//    nueva mínimo 10, truncated en getState y la acción
//    deleteCatalogProduct.
//
// Solo lectura de ambas fuentes; sin red. En CI (GitHub) este repo va
// solo, sin el cliente ni el servidor al lado: run.mjs avisa y salta
// esta parte allí; en local (antes de publicar) corre de verdad. Con
// HS_REQUIRE_SOURCES=1 la ausencia de fuentes es fallo, no aviso.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export function contractSources() {
  const clientSrc =
    process.env.HOME_STUFF_CLIENT_SRC?.trim() ||
    join(ROOT, "..", "ts-spaces", "home-stuff", "client", "src");
  const serverActions =
    process.env.HOME_STUFF_SERVER_ACTIONS?.trim() ||
    join(ROOT, "..", "home-stuff-server-supabase", "src", "actions.ts");
  return {
    clientSrc,
    serverActions,
    present: existsSync(clientSrc) && existsSync(serverActions),
  };
}

function readTree(dir, exts) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...readTree(path, exts));
    else if (exts.some((e) => name.endsWith(e))) {
      out.push({ path, text: readFileSync(path, "utf8") });
    }
  }
  return out;
}

/** Bloques por acción del servidor real: nombre -> texto de su defineAction. */
function serverActionBlocks(serverText) {
  const start = serverText.indexOf("export const Actions = {");
  const body = start >= 0 ? serverText.slice(start) : serverText;
  const heads = [...body.matchAll(/^ {2}([A-Za-z][A-Za-z0-9]*): defineAction\(\{/gm)];
  const blocks = new Map();
  heads.forEach((m, i) => {
    const from = m.index;
    const to = i + 1 < heads.length ? heads[i + 1].index : body.length;
    blocks.set(m[1], body.slice(from, to));
  });
  return blocks;
}

export function checkContract() {
  const { clientSrc, serverActions, present } = contractSources();
  if (!present) return { skipped: true, errors: [], notes: [] };

  const errors = [];
  const notes = [];
  const serverText = readFileSync(serverActions, "utf8");
  const blocks = serverActionBlocks(serverText);
  const clientFiles = readTree(clientSrc, [".ts", ".tsx"]);
  const clientText = clientFiles.map((f) => f.text).join("\n");

  if (blocks.size === 0) {
    errors.push(`no se han encontrado acciones en el servidor real (${serverActions})`);
    return { skipped: false, errors, notes };
  }
  notes.push(`servidor real: ${blocks.size} acciones`);

  // 1) Acciones llamadas por el cliente (api.<nombre>) ⊆ servidor real.
  const called = new Set();
  for (const m of clientText.matchAll(/\bapi\.([A-Za-z][A-Za-z0-9]*)\(/g)) {
    called.add(m[1]);
  }
  for (const m of clientText.matchAll(/\bapi\[["']([A-Za-z][A-Za-z0-9]*)["']\]/g)) {
    called.add(m[1]);
  }
  notes.push(`cliente llama ${called.size} acciones`);
  for (const name of [...called].sort()) {
    if (!blocks.has(name)) {
      errors.push(
        `el cliente llama api.${name} pero esa acción NO existe en el servidor real (home-stuff-server-supabase/src/actions.ts)`,
      );
    }
  }

  // 2) Nada de tipos/límites desde la copia muerta del artefacto.
  for (const f of clientFiles) {
    if (/from\s+["'][^"']*server\/src\/actions["']/.test(f.text)) {
      errors.push(
        `${f.path.replace(clientSrc, "client/src")} importa de la copia muerta del servidor del artefacto (server/src/actions); los planos deben salir del servidor real`,
      );
    }
  }

  // 3) Claves sensibles en el servidor real (y uso en el cliente).
  const getState = blocks.get("getState") ?? "";
  if (!/household:\s*[A-Za-z0-9_.]+\.nullable\(\)/.test(getState)) {
    errors.push("getState del servidor real ya no declara household nullable; el cliente espera cuenta sin grupo (household: null)");
  }
  if (!/household\s*==\s*null|household\s*===\s*null/.test(clientText)) {
    errors.push("el cliente no comprueba household == null; una cuenta sin grupo rompería la puerta «Crear o unirme»");
  }
  if (!/\btruncated\s*:/.test(getState)) {
    errors.push("getState del servidor real no devuelve truncated (aviso si se pasan los topes internos, decisión 18)");
  }
  if (!/\bshortfall\s*:/.test(serverText)) {
    errors.push("el servidor real no devuelve shortfall (lo que faltó por descontar)");
  }
  if (!/shortfall/.test(clientText)) {
    errors.push("el cliente no lee shortfall; lo que faltó por descontar no se enseñaría");
  }
  const deleteAccount = blocks.get("deleteAccount") ?? "";
  if (!deleteAccount) {
    errors.push("el servidor real no tiene la acción deleteAccount");
  } else if (!/\btwoFactorCode\s*:/.test(deleteAccount)) {
    errors.push("deleteAccount del servidor real no pide twoFactorCode; borrar cuenta con 2FA debe exigir el código");
  }
  // Contraseña nueva mínimo 10: el campo compartido del servidor.
  const pw = serverText.match(/newPasswordField\s*=\s*z\s*\.string\(\)\s*\.min\((\d+)/);
  if (!pw || Number(pw[1]) < 10) {
    errors.push("la contraseña nueva del servidor real no exige mínimo 10 caracteres (newPasswordField)");
  }
  if (/minLength=\{8\}|mínimo 8|al menos 8 caracteres/i.test(clientText)) {
    errors.push("el cliente sigue diciendo/limitando la contraseña a 8 caracteres; el servidor pide 10");
  }
  if (!blocks.has("deleteCatalogProduct")) {
    errors.push("el servidor real no tiene la acción deleteCatalogProduct (borrar fichas del catálogo, decisión 16)");
  }

  return { skipped: false, errors, notes };
}
