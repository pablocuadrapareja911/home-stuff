#!/usr/bin/env node
// Puerta /health antes de publicar la app (decisión 9 de Pablo,
// 1.0.60: servidor primero, por escrito y mecánico).
//
// Tras desplegar el servidor y ANTES de publicar app+web, esto exige
// que https://home-stuff-server.onrender.com/health responda con la
// versión y el número de acciones EXACTOS del servidor que se acaba
// de publicar. Los valores esperados no se escriben a mano: salen de
// la copia local del servidor (package.json y las acciones de
// src/actions.ts), para que un package.json olvidado en la subida
// (la versión vieja en /health) o una acción que falta se vean aquí
// y no en el móvil de Pablo o Rocío.
//
// Uso (desde home-stuff-apk, tras el despliegue del servidor):
//   node scripts/check-health.mjs
//   node scripts/check-health.mjs --server-dir ~/workspace/home-stuff-server-deploy
//   node scripts/check-health.mjs --url https://…/health --version 1.0.47 --actions 60
//
// Reintenta mientras Render despierta/despliega (por defecto 18
// intentos cada 10 s ≈ 3 min; --attempts y --delay-ms para cambiar).
// Sale con código 1 si no cuadra: entonces NO se publica la app.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_URL = "https://home-stuff-server.onrender.com/health";

/** Lo esperado, derivado de la copia local del servidor. */
export function expectedFromServerDir(serverDir) {
  const pkg = JSON.parse(readFileSync(join(serverDir, "package.json"), "utf8"));
  const actionsText = readFileSync(join(serverDir, "src", "actions.ts"), "utf8");
  const actions = [...actionsText.matchAll(/^ {2}[A-Za-z][A-Za-z0-9]*: defineAction\(\{/gm)]
    .length;
  return { version: pkg.version, actions };
}

/** Compara la respuesta de /health con lo esperado. Devuelve fallos. */
export function compareHealth(health, expected) {
  const errors = [];
  if (!health || typeof health !== "object") {
    return ["la respuesta de /health no es un objeto JSON"];
  }
  if (health.ok !== true) errors.push(`/health ok=${health.ok}, se esperaba true`);
  if (health.db !== "postgres") {
    errors.push(`/health db=${health.db}, se esperaba "postgres"`);
  }
  if (health.version !== expected.version) {
    errors.push(
      `/health version=${health.version} y el servidor publicado es ` +
        `${expected.version} (¿package.json olvidado en la subida, o el ` +
        `despliegue aún no ha terminado?)`,
    );
  }
  if (health.actions !== expected.actions) {
    errors.push(
      `/health actions=${health.actions} y el servidor publicado declara ` +
        `${expected.actions} acciones`,
    );
  }
  return errors;
}

async function main() {
  const args = process.argv.slice(2);
  const argValue = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const serverDir = resolve(
    argValue("--server-dir") ?? join(root, "..", "home-stuff-server-deploy"),
  );
  let expected;
  if (argValue("--version") || argValue("--actions")) {
    expected = {
      version: argValue("--version"),
      actions: Number(argValue("--actions")),
    };
  } else {
    if (!existsSync(join(serverDir, "package.json"))) {
      console.error(
        `No encuentro la copia del servidor en ${serverDir}; ` +
          `pasa --server-dir o --version/--actions exactos.`,
      );
      process.exit(1);
    }
    expected = expectedFromServerDir(serverDir);
  }
  const url = argValue("--url") ?? DEFAULT_URL;
  const attempts = Number(argValue("--attempts") ?? 18);
  const delayMs = Number(argValue("--delay-ms") ?? 10_000);
  console.log(
    `Puerta /health: espero versión ${expected.version} y ${expected.actions} ` +
      `acciones en ${url} (hasta ${attempts} intentos)`,
  );
  let lastErrors = ["sin respuesta todavía"];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      const health = await res.json().catch(() => null);
      lastErrors = compareHealth(health, expected);
      if (res.ok && lastErrors.length === 0) {
        console.log(
          `OK /health: versión ${health.version}, ${health.actions} acciones, ` +
            `db ${health.db}. Se puede publicar la app.`,
        );
        return;
      }
      if (!res.ok) lastErrors.unshift(`/health responde HTTP ${res.status}`);
    } catch (e) {
      lastErrors = [`sin respuesta de /health (${e.message})`];
    }
    console.log(`  intento ${attempt}/${attempts}: ${lastErrors.join("; ")}`);
    if (attempt < attempts) await new Promise((r) => setTimeout(r, delayMs));
  }
  console.error(
    "\nFALLO puerta /health: el servidor desplegado no es el esperado. " +
      "NO publicar la app hasta que esto salga en verde.",
  );
  for (const e of lastErrors) console.error(`  · ${e}`);
  process.exit(1);
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
