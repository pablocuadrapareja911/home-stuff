#!/usr/bin/env node
// Puerta /health antes de publicar la app (decisión 9 de Pablo,
// 1.0.60: servidor primero, por escrito y mecánico; decisión 6 de
// la 1.0.61: huella corta del código del servidor).
//
// Tras desplegar el servidor y ANTES de publicar app+web, esto exige
// que https://home-stuff-server.onrender.com/health responda con la
// versión, el número de acciones Y la huella del código EXACTOS del
// servidor que se acaba de publicar. Los valores esperados no se
// escriben a mano: salen de la copia local del servidor
// (package.json, las acciones de src/actions.ts y la huella de todo
// lo que entra en la imagen: src/, drizzle/, vendor/, package.json,
// bun.lock, tsconfig.json y, desde la decisión 5 de la 1.0.62,
// también Dockerfile y render.yaml, que el Dockerfile copia dentro
// de la imagen justo para que entren en la huella). Si lo esperado
// sale de la copia local, antes se corre además el chequeo de árbol
// completo sobre esa copia (workflow no apagable, plan: free,
// Dockerfile con sus líneas clave): publicar la app con el árbol
// del servidor mal, aunque /health cuadrara, tampoco vale.
//
// La huella caza el olvido que la versión y las acciones no cazan
// (medio 2 del code review 1.0.60; medio 3 del de la 1.0.61):
// olvidar subir la MODIFICACIÓN de un archivo que ya existía
// (p. ej. src/thumbnails.ts, el Dockerfile o render.yaml) con
// package.json sí actualizado. El árbol subido compila, /health
// diría la versión y las acciones nuevas, pero la huella del
// servidor desplegado no cuadraría con la de la copia local y esta
// puerta no dejaría publicar la app. Lo que sigue fuera de la
// imagen (.github/, scripts/) no puede ir en la huella: lo cubren
// el chequeo de árbol completo, el diff completo y check
// obligatorio en la protección de rama (decisión 3 de la 1.0.62).
//
// Uso (desde home-stuff-apk, tras el despliegue del servidor):
//   node scripts/check-health.mjs
//   node scripts/check-health.mjs --server-dir ~/workspace/home-stuff-server-deploy
//   node scripts/check-health.mjs --url https://…/health \
//     --version 1.0.48 --actions 60 --fingerprint 0123456789ab
// (--version, --actions y --fingerprint van juntos o ninguno: antes
// --version sin --actions dejaba lo esperado en NaN y fallaba con un
// mensaje confuso, bajo 9 del code review 1.0.60.)
//
// Reintenta mientras Render despierta/despliega (por defecto 30
// intentos cada 10 s ≈ 5 min; --attempts y --delay-ms para cambiar).
// Sale con código 1 si no cuadra: entonces NO se publica la app.
// Si /health dice que el email no está configurado, que las fotos
// no van a Supabase Storage o que no hay generador de miniaturas
// (imageEncoder distinto de "bun"/"sharp": bajo 5 del code review
// 1.0.61, decisión 4 de la 1.0.62), avisa en voz alta pero no
// bloquea por sí solo: perder esa configuración en el despliegue se
// vería al usarlo; el aviso es para mirarlo antes de publicar. Con
// el generador, el procedimiento escrito manda no publicar la app
// hasta resolverlo o aceptarlo en voz alta (ver README, «Servidor
// primero»): el aviso de esta puerta es el recordatorio mecánico,
// ya no depende de acordarse de leer el log de Render.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// La receta de la huella vive en el chequeo compartido de
// publicación del servidor (byte a byte en los tres sitios): una
// sola implementación JS, para que la puerta y el CI del servidor
// no calculen huellas distintas. La copia TS del servidor
// (la que expone /health como codeFingerprint) la compara la
// suite de la app contra esta, sobre el árbol real y fixtures.
import {
  checkServerPublish,
  computeServerFingerprint,
} from "../tests/server-publish-check.mjs";

export { computeServerFingerprint };

const DEFAULT_URL = "https://home-stuff-server.onrender.com/health";
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const FINGERPRINT_RE = /^[0-9a-f]{12}$/;

/** Lo esperado, derivado de la copia local del servidor. */
export function expectedFromServerDir(serverDir) {
  const pkg = JSON.parse(readFileSync(join(serverDir, "package.json"), "utf8"));
  const actionsText = readFileSync(join(serverDir, "src", "actions.ts"), "utf8");
  const actions = [...actionsText.matchAll(/^ {2}[A-Za-z][A-Za-z0-9]*: defineAction\(\{/gm)]
    .length;
  const { fingerprint } = computeServerFingerprint(serverDir);
  return { version: pkg.version, actions, codeFingerprint: fingerprint };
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
  // Decisión 6 (1.0.61): huella exacta. Sin huella no pasa: un
  // servidor anterior a la huella (o con la modificación de
  // server.ts olvidada en la subida) no puede demostrar que es el
  // código que se quería desplegar.
  if (typeof health.codeFingerprint !== "string" || !health.codeFingerprint) {
    errors.push(
      "/health no trae huella del código (codeFingerprint): el servidor " +
        "desplegado es anterior a la decisión 6 de la 1.0.61 o se " +
        "olvidó subir la modificación de src/server.ts",
    );
  } else if (health.codeFingerprint !== expected.codeFingerprint) {
    errors.push(
      `/health codeFingerprint=${health.codeFingerprint} y la copia local del ` +
        `servidor da ${expected.codeFingerprint}: el código desplegado NO es ` +
        `exactamente el que se quería subir (¿modificación de un archivo ` +
        `existente olvidada en la subida, o el despliegue aún no ha terminado?)`,
    );
  }
  return errors;
}

/** Avisos que no bloquean: configuración que se perdería en silencio. */
export function healthWarnings(health) {
  const warnings = [];
  if (!health || typeof health !== "object") return warnings;
  if (health.email !== true) {
    warnings.push(
      "/health email no está configurado: la recuperación de contraseña " +
        "no enviaría correos (revisar RESEND_API_KEY en Render)",
    );
  }
  if (health.storage !== "supabase") {
    warnings.push(
      `/health storage=${health.storage}, se esperaba "supabase": las fotos ` +
        "no irían a Supabase Storage (revisar la configuración en Render)",
    );
  }
  // Bajo 5 del code review 1.0.61 (decisión 4 de la 1.0.62): el
  // generador de miniaturas se veía en /health y en el log, pero la
  // puerta no lo miraba y daba «se puede publicar» con
  // imageEncoder: null. Aviso en voz alta, sin bloquear por sí
  // solo, como email/storage; el procedimiento manda no publicar
  // la app hasta resolverlo o aceptarlo en voz alta.
  if (health.imageEncoder !== "bun" && health.imageEncoder !== "sharp") {
    warnings.push(
      `/health imageEncoder=${health.imageEncoder ?? "ausente"}, se esperaba ` +
        `"bun" o "sharp": el servidor desplegado NO tiene generador de ` +
        "miniaturas (las listas seguirían con la foto grande y los formatos " +
        "raros se rechazarían). Mirar el log de arranque de Render " +
        "(«generador disponible» / «SIN generador») y no publicar la app " +
        "hasta resolverlo o aceptarlo en voz alta",
    );
  }
  return warnings;
}

/**
 * Argumentos de la CLI, validados. Devuelve { options } o { error }.
 * --version/--actions/--fingerprint: los tres o ninguno, con formato.
 */
export function parseHealthArgs(args) {
  const known = new Set([
    "--server-dir",
    "--url",
    "--version",
    "--actions",
    "--fingerprint",
    "--attempts",
    "--delay-ms",
  ]);
  const values = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!known.has(flag)) return { error: `argumento no conocido: ${flag}` };
    if (i + 1 >= args.length || args[i + 1].startsWith("--")) {
      return { error: `${flag} necesita un valor` };
    }
    values[flag] = args[++i];
  }
  const manual = ["--version", "--actions", "--fingerprint"].filter(
    (f) => values[f] !== undefined,
  );
  let expected = null;
  if (manual.length > 0) {
    if (manual.length !== 3) {
      return {
        error:
          "--version, --actions y --fingerprint van juntos o ninguno " +
          `(faltan: ${["--version", "--actions", "--fingerprint"].filter((f) => values[f] === undefined).join(", ")}); ` +
          "sin los tres, lo esperado saldría de la copia local",
      };
    }
    if (!VERSION_RE.test(values["--version"])) {
      return { error: `--version no es una versión válida: ${values["--version"]}` };
    }
    if (!/^[1-9]\d*$/.test(values["--actions"])) {
      return { error: `--actions debe ser un entero positivo: ${values["--actions"]}` };
    }
    if (!FINGERPRINT_RE.test(values["--fingerprint"])) {
      return {
        error: `--fingerprint debe ser la huella corta de 12 hex: ${values["--fingerprint"]}`,
      };
    }
    expected = {
      version: values["--version"],
      actions: Number(values["--actions"]),
      codeFingerprint: values["--fingerprint"],
    };
  }
  const attempts = values["--attempts"] === undefined ? 30 : Number(values["--attempts"]);
  if (!Number.isInteger(attempts) || attempts < 1) {
    return { error: `--attempts debe ser un entero positivo: ${values["--attempts"]}` };
  }
  const delayMs = values["--delay-ms"] === undefined ? 10_000 : Number(values["--delay-ms"]);
  if (!Number.isInteger(delayMs) || delayMs < 0) {
    return { error: `--delay-ms debe ser un entero >= 0: ${values["--delay-ms"]}` };
  }
  return {
    options: {
      serverDir: values["--server-dir"] ?? null,
      url: values["--url"] ?? DEFAULT_URL,
      expected,
      attempts,
      delayMs,
    },
  };
}

/**
 * La puerta entera, con fetch inyectable para la red de pruebas
 * (decisión 7): reintenta hasta que cuadre o se acaben los intentos.
 */
export async function runHealthGate({
  url,
  expected,
  attempts = 30,
  delayMs = 10_000,
  fetchImpl = fetch,
  log = console.log,
}) {
  let lastErrors = ["sin respuesta todavía"];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
      const health = await res.json().catch(() => null);
      lastErrors = compareHealth(health, expected);
      if (res.ok && lastErrors.length === 0) {
        return { ok: true, health, warnings: healthWarnings(health), errors: [] };
      }
      if (!res.ok) lastErrors.unshift(`/health responde HTTP ${res.status}`);
    } catch (e) {
      lastErrors = [`sin respuesta de /health (${e.message})`];
    }
    log(`  intento ${attempt}/${attempts}: ${lastErrors.join("; ")}`);
    if (attempt < attempts && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return { ok: false, health: null, warnings: [], errors: lastErrors };
}

async function main() {
  const parsed = parseHealthArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(`Uso: node scripts/check-health.mjs [--server-dir DIR] [--url URL] ` +
      `[--version V --actions N --fingerprint H] [--attempts N] [--delay-ms MS]`);
    console.error(`FALLO puerta /health: ${parsed.error}. NO publicar la app.`);
    process.exit(1);
  }
  const { url, attempts, delayMs } = parsed.options;
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const serverDir = resolve(
    parsed.options.serverDir ?? join(root, "..", "home-stuff-server-deploy"),
  );
  let expected = parsed.options.expected;
  if (!expected) {
    if (!existsSync(join(serverDir, "package.json"))) {
      console.error(
        `No encuentro la copia del servidor en ${serverDir}; ` +
          `pasa --server-dir o --version/--actions/--fingerprint exactos.`,
      );
      process.exit(1);
    }
    // Decisión 5 de la 1.0.62: la puerta también exige el árbol
    // local entero (workflow no apagable en silencio, render.yaml
    // con plan: free, Dockerfile con sus líneas clave y su COPY de
    // cada raíz de la huella). Es el mismo chequeo que corre en el
    // CI del servidor; repetirlo aquí hace que publicar la app no
    // dependa de que la protección de rama ya esté activada.
    const tree = checkServerPublish({ root: serverDir });
    if (tree.errors.length) {
      console.error(
        `\nFALLO chequeo de árbol del servidor (${serverDir}): NO publicar la app.`,
      );
      for (const e of tree.errors) console.error(`  · ${e}`);
      process.exit(1);
    }
    expected = expectedFromServerDir(serverDir);
  }
  console.log(
    `Puerta /health: espero versión ${expected.version}, ${expected.actions} ` +
      `acciones y huella ${expected.codeFingerprint} en ${url} (hasta ${attempts} intentos)`,
  );
  const result = await runHealthGate({ url, expected, attempts, delayMs });
  if (!result.ok) {
    console.error(
      "\nFALLO puerta /health: el servidor desplegado no es el esperado. " +
        "NO publicar la app hasta que esto salga en verde.",
    );
    for (const e of result.errors) console.error(`  · ${e}`);
    process.exit(1);
  }
  for (const w of result.warnings) console.warn(`AVISO (no bloquea): ${w}`);
  console.log(
    `OK /health: versión ${result.health.version}, ${result.health.actions} acciones, ` +
      `huella ${result.health.codeFingerprint}, db ${result.health.db}, ` +
      `generador de miniaturas ${result.health.imageEncoder ?? "SIN generador"}. ` +
      `Se puede publicar la app.`,
  );
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
