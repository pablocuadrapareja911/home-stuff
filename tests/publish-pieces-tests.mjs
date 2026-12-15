// Red permanente de pruebas para las piezas nuevas de publicación
// (decisión 7 de Pablo, 1.0.61; medio 4 del code review 1.0.60).
//
// Antes, estas piezas solo se habían comprobado una vez a mano:
//   - la huella del código del servidor y la puerta /health
//     (decisión 6: cazar la modificación olvidada de un archivo
//     existente, no solo el archivo que falta);
//   - que build-client.mjs falle ante BUILD_VERSION distinta o
//     endpoint no productivo SIN tocar www/;
//   - que el actualizador no cuente el día si la conexión falla
//     (decisión 11) y sí lo cuente si GitHub respondió mal (403,
//     bajo 6 del code review 1.0.60);
//   - la CLI de check-health.mjs contra un servidor local de
//     mentira (versión/huella viejas → código de salida 1).
// La estructura del workflow del servidor se prueba con fixtures en
// run.mjs (sección 3d), junto al resto del chequeo de publicación.
//
// Todo con fixtures temporales y fetch/DOM de mentira: sin red, sin
// producción, corre también en CI (solo Node, sin node_modules).

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import vm from "node:vm";
import {
  compareHealth,
  healthWarnings,
  parseHealthArgs,
  runHealthGate,
} from "../scripts/check-health.mjs";
import { computeServerFingerprint } from "./server-publish-check.mjs";

const execFileAsync = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function runPublishPiecesTests() {
  const results = [];
  const t = async (name, fn) => {
    try {
      const detail = await fn();
      results.push({ name, ok: detail === true, detail: detail === true ? "" : String(detail) });
    } catch (e) {
      results.push({ name, ok: false, detail: `excepción: ${e.message}` });
    }
  };
  const eq = (a, b) =>
    JSON.stringify(a) === JSON.stringify(b) || `${JSON.stringify(a)} !== ${JSON.stringify(b)}`;

  // --- Huella del código del servidor (decisión 6) ---
  const serverTree = (mutate) => {
    const dir = mkdtempSync(join(tmpdir(), "hs-fingerprint-"));
    const files = {
      "package.json": JSON.stringify({ name: "fixture", version: "1.0.48" }),
      "bun.lock": "lockfile de mentira\n",
      "tsconfig.json": "{}\n",
      "src/server.ts": "console.log('servidor');\n",
      "src/thumbnails.ts": "export const x = 1;\n",
      "drizzle/0001_init.sql": "select 1;\n",
      "drizzle/meta/_journal.json": JSON.stringify({ entries: [{ idx: 0, tag: "0001_init" }] }),
      "vendor/space-sdk/index.ts": "export const sdk = 1;\n",
      "Dockerfile": "FROM oven/bun:1\nCOPY Dockerfile render.yaml ./\n",
      "render.yaml": "services:\n  - type: web\n    name: home-stuff-server\n    plan: free\n",
    };
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(join(dir, dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), content);
    }
    if (mutate) mutate(dir);
    return dir;
  };
  const fingerprintOf = (mutate) => {
    const dir = serverTree(mutate);
    try {
      return computeServerFingerprint(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const base = fingerprintOf(null);
  await t("huella: 12 hex y cubre toda la imagen (src, drizzle, vendor, package.json, bun.lock, tsconfig, Dockerfile, render.yaml)", () =>
    /^[0-9a-f]{12}$/.test(base.fingerprint) &&
    eq(base.files, [
      "Dockerfile",
      "bun.lock",
      "drizzle/0001_init.sql",
      "drizzle/meta/_journal.json",
      "package.json",
      "render.yaml",
      "src/server.ts",
      "src/thumbnails.ts",
      "tsconfig.json",
      "vendor/space-sdk/index.ts",
    ]));
  await t("huella: olvidar la MODIFICACIÓN de un archivo existente la cambia (caso decisión 6)", () =>
    fingerprintOf((dir) =>
      writeFileSync(join(dir, "src", "thumbnails.ts"), "export const x = 2; // cambio olvidado\n"),
    ).fingerprint !== base.fingerprint || "la huella no cambió al modificar thumbnails.ts");
  await t("huella: modificar vendor/, bun.lock o una migración también la cambia", () =>
    fingerprintOf((dir) =>
      writeFileSync(join(dir, "vendor", "space-sdk", "index.ts"), "export const sdk = 2;\n"),
    ).fingerprint !== base.fingerprint &&
    fingerprintOf((dir) => writeFileSync(join(dir, "bun.lock"), "otro lockfile\n"))
      .fingerprint !== base.fingerprint &&
    fingerprintOf((dir) =>
      writeFileSync(join(dir, "drizzle", "0001_init.sql"), "select 2;\n"),
    ).fingerprint !== base.fingerprint);
  await t("huella: añadir, quitar o renombrar un archivo de la imagen la cambia", () =>
    fingerprintOf((dir) => writeFileSync(join(dir, "src", "nuevo.ts"), "export {};\n"))
      .fingerprint !== base.fingerprint &&
    fingerprintOf((dir) => rmSync(join(dir, "src", "thumbnails.ts"))).fingerprint !==
      base.fingerprint &&
    fingerprintOf((dir) => {
      writeFileSync(join(dir, "src", "miniaturas.ts"), readFileSync(join(dir, "src", "thumbnails.ts")));
      rmSync(join(dir, "src", "thumbnails.ts"));
    }).fingerprint !== base.fingerprint);
  await t("huella: Dockerfile y render.yaml SÍ entran (decisión 5, medio 3: olvidar su modificación la cambia)", () =>
    fingerprintOf((dir) =>
      writeFileSync(join(dir, "render.yaml"), "services:\n  - type: web\n    name: home-stuff-server\n    plan: starter\n"),
    ).fingerprint !== base.fingerprint &&
    fingerprintOf((dir) =>
      writeFileSync(join(dir, "Dockerfile"), "FROM oven/bun:1.0.0\nCOPY Dockerfile render.yaml ./\n"),
    ).fingerprint !== base.fingerprint);
  await t("huella: src/data/, vendor/node_modules/ y src/.env entran (bajo 4: exclusiones solo en la raíz)", () =>
    fingerprintOf((dir) => {
      mkdirSync(join(dir, "src", "data"), { recursive: true });
      writeFileSync(join(dir, "src", "data", "extra.ts"), "export const e = 1;\n");
    }).fingerprint !== base.fingerprint &&
    fingerprintOf((dir) => {
      mkdirSync(join(dir, "vendor", "node_modules", "x"), { recursive: true });
      writeFileSync(join(dir, "vendor", "node_modules", "x", "index.js"), "x\n");
    }).fingerprint !== base.fingerprint &&
    fingerprintOf((dir) => writeFileSync(join(dir, "src", ".env"), "X=1\n"))
      .fingerprint !== base.fingerprint);
  await t("huella: raíz ausente no explota y da una huella distinta (marcador MISSING)", () =>
    fingerprintOf((dir) => rmSync(join(dir, "vendor"), { recursive: true })).fingerprint !==
    base.fingerprint);

  // --- Puerta /health: comparación y avisos ---
  const expected = { version: "1.0.48", actions: 60, codeFingerprint: "0123456789ab" };
  const goodHealth = {
    ok: true, db: "postgres", version: "1.0.48", actions: 60,
    codeFingerprint: "0123456789ab", email: true, storage: "supabase",
    imageEncoder: "bun",
  };
  await t("puerta /health: versión, acciones y huella exactas pasan", () =>
    compareHealth(goodHealth, expected).length === 0);
  await t("puerta /health: huella distinta (modificación olvidada) falla nombrándola", () => {
    const errors = compareHealth({ ...goodHealth, codeFingerprint: "ffffffffffff" }, expected);
    return errors.length === 1 && errors[0].includes("codeFingerprint") && errors[0].includes("olvidada");
  });
  await t("puerta /health: sin huella (servidor anterior a la decisión 6) falla", () => {
    const { codeFingerprint, ...sinHuella } = goodHealth;
    const errors = compareHealth(sinHuella, expected);
    return errors.length === 1 && errors[0].includes("no trae huella");
  });
  await t("puerta /health: versión y acciones viejas siguen fallando", () =>
    compareHealth({ ...goodHealth, version: "1.0.47", actions: 59 }, expected).length === 2);
  await t("puerta /health: email/storage mal avisan pero no bloquean (bajo 9)", () =>
    compareHealth({ ...goodHealth, email: false, storage: "local" }, expected).length === 0 &&
    healthWarnings({ ...goodHealth, email: false, storage: "local" }).length === 2 &&
    healthWarnings(goodHealth).length === 0);
  await t("puerta /health: sin generador de miniaturas avisa en voz alta y no bloquea (bajo 5, decisión 4)", () => {
    const sinGenerador = { ...goodHealth, imageEncoder: null };
    const warnings = healthWarnings(sinGenerador);
    return (
      compareHealth(sinGenerador, expected).length === 0 &&
      warnings.length === 1 &&
      warnings[0].includes("imageEncoder") &&
      warnings[0].includes("no publicar la app") &&
      healthWarnings({ ...goodHealth, imageEncoder: "sharp" }).length === 0 &&
      healthWarnings({ ...goodHealth, imageEncoder: undefined }).length === 1
    );
  });

  // --- Puerta /health: argumentos (bajo 9: nada de NaN confuso) ---
  await t("puerta /health: --version sin --actions/--fingerprint es error claro, no NaN", () => {
    const r = parseHealthArgs(["--version", "1.0.48"]);
    return Boolean(r.error) && r.error.includes("van juntos o ninguno");
  });
  await t("puerta /health: --version/--actions/--fingerprint juntos y válidos pasan", () => {
    const r = parseHealthArgs(["--version", "1.0.48", "--actions", "60", "--fingerprint", "0123456789ab"]);
    return !r.error && eq(r.options.expected, expected);
  });
  await t("puerta /health: huella con formato malo, attempts 0 y flag desconocido fallan", () =>
    Boolean(parseHealthArgs(["--version", "1.0.48", "--actions", "60", "--fingerprint", "xyz"]).error) &&
    Boolean(parseHealthArgs(["--attempts", "0"]).error) &&
    Boolean(parseHealthArgs(["--inventado", "1"]).error));

  // --- Puerta /health: reintentos con fetch de mentira ---
  const fakeRes = (health, ok = true, status = 200) => ({
    ok, status, json: async () => health,
  });
  await t("puerta /health: reintenta mientras despliega y pasa cuando cuadra", async () => {
    let calls = 0;
    const r = await runHealthGate({
      url: "http://mentira/health", expected, attempts: 5, delayMs: 0,
      log: () => {},
      fetchImpl: async () => (++calls < 3 ? fakeRes({ ...goodHealth, version: "1.0.47" }) : fakeRes(goodHealth)),
    });
    return r.ok && calls === 3;
  });
  await t("puerta /health: huella que nunca cuadra agota los intentos y no deja publicar", async () => {
    const r = await runHealthGate({
      url: "http://mentira/health", expected, attempts: 3, delayMs: 0,
      log: () => {},
      fetchImpl: async () => fakeRes({ ...goodHealth, codeFingerprint: "ffffffffffff" }),
    });
    return !r.ok && r.errors.join(" ").includes("codeFingerprint");
  });
  await t("puerta /health: sin respuesta al principio (Render despertando) y luego bien", async () => {
    let calls = 0;
    const r = await runHealthGate({
      url: "http://mentira/health", expected, attempts: 5, delayMs: 0,
      log: () => {},
      fetchImpl: async () => {
        if (++calls === 1) throw new Error("ECONNREFUSED de mentira");
        return fakeRes(goodHealth);
      },
    });
    return r.ok;
  });

  // --- CLI de check-health contra un servidor local de mentira ---
  await t("CLI check-health: /health exacto sale 0 y versión vieja sale 1", async () => {
    let health = goodHealth;
    const server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(health));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
      const url = `http://127.0.0.1:${server.address().port}/health`;
      const cli = (extra) =>
        execFileAsync(
          process.execPath,
          [join(ROOT, "scripts", "check-health.mjs"), "--url", url,
           "--version", "1.0.48", "--actions", "60", "--fingerprint", "0123456789ab",
           "--attempts", "2", "--delay-ms", "0", ...extra],
          { timeout: 30_000 },
        ).then(
          ({ stdout }) => ({ code: 0, out: stdout }),
          (e) => ({ code: e.code, out: `${e.stdout ?? ""}${e.stderr ?? ""}` }),
        );
      const bien = await cli([]);
      health = { ...goodHealth, version: "1.0.47" };
      const vieja = await cli([]);
      health = { ...goodHealth, codeFingerprint: "ffffffffffff" };
      const huellaMala = await cli([]);
      return (
        bien.code === 0 && bien.out.includes("Se puede publicar la app") &&
        vieja.code === 1 && vieja.out.includes("NO publicar la app") &&
        huellaMala.code === 1 && huellaMala.out.includes("codeFingerprint")
      ) || `bien=${bien.code} vieja=${vieja.code} huella=${huellaMala.code}`;
    } finally {
      server.close();
    }
  });

  // --- CLI de check-health con --server-dir: la puerta exige el
  // árbol local entero (decisión 5 de la 1.0.62), no solo /health.
  await t("CLI check-health --server-dir: plan de pago en render.yaml frena aunque /health cuadre; árbol sano pasa", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hs-health-tree-"));
    const files = {
      "package.json": JSON.stringify({ name: "fixture", version: "1.0.48" }),
      "bun.lock": "lockfile de mentira\n",
      "tsconfig.json": "{}\n",
      ".dockerignore": "node_modules\ndata\n.env\n.git\n",
      "Dockerfile":
        "FROM oven/bun:1\nCOPY package.json bun.lock ./\nCOPY vendor ./vendor\n" +
        "RUN bun install --production --frozen-lockfile\nCOPY src ./src\n" +
        "COPY drizzle ./drizzle\nCOPY tsconfig.json ./\n" +
        "COPY Dockerfile render.yaml ./\nCMD [\"bun\", \"run\", \"src/server.ts\"]\n",
      "render.yaml":
        "services:\n  - type: web\n    name: home-stuff-server\n" +
        "    runtime: docker\n    dockerfilePath: ./Dockerfile\n" +
        "    plan: free\n    healthCheckPath: /health\n",
      "scripts/check-server-publish.mjs": "// chequeo de mentira\n",
      ".github/workflows/check-server.yml": [
        "name: Comprobar servidor",
        "on:",
        "  pull_request:",
        "  push:",
        "    branches: [main]",
        "  workflow_dispatch:",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  check:",
        "    runs-on: ubuntu-latest",
        "    permissions:",
        "      contents: read",
        "    steps:",
        "      - uses: actions/checkout@v4.4.0",
        "        with:",
        "          persist-credentials: false",
        "      - run: bun scripts/check-server-publish.mjs",
        "      - run: bun install --frozen-lockfile",
        "      - run: bun x tsc --noEmit",
        "      - run: bun build src/server.ts --target=bun",
        "      - run: docker build -t home-stuff-server-check .",
        "",
      ].join("\n"),
      "vendor/space-sdk/package.json": "{}",
      "src/server.ts": "console.log('servidor');\n",
      "src/actions.ts": "export const actions = {\n  getState: defineAction({}),\n};\n",
      "drizzle/0001_init.sql": "select 1;\n",
      "drizzle/meta/_journal.json": JSON.stringify({
        entries: [{ idx: 0, tag: "0001_init" }],
      }),
    };
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(join(dir, dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), content);
    }
    const health = {
      ok: true, db: "postgres", version: "1.0.48", actions: 1,
      codeFingerprint: computeServerFingerprint(dir).fingerprint,
      email: true, storage: "supabase", imageEncoder: "bun",
    };
    const server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(health));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
      const url = `http://127.0.0.1:${server.address().port}/health`;
      const cli = () =>
        execFileAsync(
          process.execPath,
          [join(ROOT, "scripts", "check-health.mjs"), "--url", url,
           "--server-dir", dir, "--attempts", "1", "--delay-ms", "0"],
          { timeout: 30_000 },
        ).then(
          ({ stdout }) => ({ code: 0, out: stdout }),
          (e) => ({ code: e.code, out: `${e.stdout ?? ""}${e.stderr ?? ""}` }),
        );
      const sano = await cli();
      // Plan de pago: la huella local cambiaría con render.yaml,
      // pero la puerta debe frenar por el árbol antes de comparar.
      writeFileSync(
        join(dir, "render.yaml"),
        files["render.yaml"].replace("plan: free", "plan: starter"),
      );
      const dePago = await cli();
      return (
        sano.code === 0 && sano.out.includes("Se puede publicar la app") &&
        sano.out.includes("generador de miniaturas bun") &&
        dePago.code === 1 && dePago.out.includes("plan: starter") &&
        dePago.out.includes("NO publicar la app")
      ) || `sano=${sano.code} dePago=${dePago.code} out=${dePago.out.slice(0, 300)}`;
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- build-client: puertas sin tocar www/ ---
  const wwwIndex = join(ROOT, "www", "index.html");
  const wwwHash = () =>
    existsSync(wwwIndex)
      ? createHash("sha256").update(readFileSync(wwwIndex)).digest("hex")
      : "sin www";
  const tmpDirs = () =>
    readdirSync(ROOT).filter((n) => n.startsWith("www.tmp-") || n.startsWith("www.old-")).sort();
  const buildClient = (env) => {
    const clean = { ...process.env, ...env };
    delete clean.HS_ALLOW_VERSION_MISMATCH;
    delete clean.HS_ALLOW_NONPROD_ENDPOINT;
    return execFileAsync(process.execPath, [join(ROOT, "build-client.mjs")], {
      cwd: ROOT, env: clean, timeout: 30_000,
    }).then(
      ({ stdout, stderr }) => ({ code: 0, out: stdout + stderr }),
      (e) => ({ code: e.code, out: `${e.stdout ?? ""}${e.stderr ?? ""}` }),
    );
  };
  await t("build-client: BUILD_VERSION distinta de package.json falla sin tocar www/", async () => {
    const before = wwwHash();
    const tmpsBefore = tmpDirs();
    const r = await buildClient({ BUILD_VERSION: "9.9.9" });
    return (
      r.code !== 0 && r.out.includes("NO coincide con package.json") &&
      wwwHash() === before && eq(tmpDirs(), tmpsBefore)
    ) || `code=${r.code} out=${r.out.slice(0, 200)}`;
  });
  await t("build-client: BUILD_VERSION inválida (1.08.0) y endpoint local fallan sin tocar www/", async () => {
    const before = wwwHash();
    const invalida = await buildClient({ BUILD_VERSION: "1.08.0" });
    const local = await buildClient({ RENDER_ENDPOINT: "http://localhost:3000/actions" });
    return (
      invalida.code !== 0 && invalida.out.includes("no es una versión válida") &&
      local.code !== 0 && local.out.includes("NO es el de producción") &&
      wwwHash() === before
    ) || `inválida=${invalida.code} local=${local.code}`;
  });

  // --- Actualizador con fetch/DOM de mentira (decisiones 11 y bajo 6) ---
  const loadUpdater = async (fetchImpl, stored = {}) => {
    const text = readFileSync(join(ROOT, "updater.ts"), "utf8")
      .split("__CURRENT_APP_VERSION__").join("1.0.60");
    let js = null;
    try {
      const mod = await import("node:module");
      if (typeof mod.stripTypeScriptTypes === "function") {
        js = mod.stripTypeScriptTypes(text);
      }
    } catch { /* se prueba esbuild abajo */ }
    if (!js) {
      const esbuildPath = join(ROOT, "node_modules", "esbuild", "lib", "main.js");
      if (!existsSync(esbuildPath)) {
        throw new Error("sin stripTypeScriptTypes ni esbuild para probar updater.ts");
      }
      const esbuild = await import(pathToFileURL(esbuildPath).href);
      js = (await esbuild.transform(text, { loader: "ts" })).code;
    }
    js = js.replace(/^export (async function|function)/gm, "$1");
    const store = new Map(Object.entries(stored));
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    };
    const banners = [];
    const element = () => ({
      style: {}, textContent: "", type: "",
      setAttribute() {}, appendChild() {}, addEventListener() {}, remove() {},
    });
    const context = {
      console, URL, AbortController,
      fetch: fetchImpl,
      localStorage: storage,
      sessionStorage: { getItem: () => null, setItem: () => {} },
      navigator: { userAgent: "node-test", platform: "node", maxTouchPoints: 0 },
      document: {
        readyState: "complete",
        createElement: element,
        querySelector: () => null,
        body: { appendChild: (el) => banners.push(el) },
        addEventListener: () => {},
      },
    };
    context.window = {
      setTimeout: () => 0, clearTimeout: () => {},
      location: { href: "", reload: () => {} },
    };
    vm.createContext(context);
    vm.runInContext(js, context, { filename: "updater.ts" });
    return { updater: context.window.__homeStuffUpdater, store, banners };
  };
  const releaseRes = (tag) => ({
    ok: true, status: 200,
    json: async () => ({
      tag_name: tag,
      assets: [{
        name: "app-debug.apk", size: 8_000_000,
        browser_download_url: `https://github.com/pablocuadrapareja911/home-stuff/releases/download/${tag}/app-debug.apk`,
      }],
    }),
  });
  const LAST_CHECK = "home-stuff-update-last-check";

  await t("actualizador: si la conexión falla NO cuenta el día (decisión 11)", async () => {
    const { updater, store } = await loadUpdater(async () => { throw new Error("sin conexión"); });
    await updater.checkForUpdate();
    const manual = await updater.checkForUpdateManual();
    return !store.has(LAST_CHECK) && manual.status === "error";
  });
  await t("actualizador: si GitHub responde 403 SÍ cuenta el día (bajo 6, no realimentar el límite)", async () => {
    const { updater, store } = await loadUpdater(async () => ({
      ok: false, status: 403, json: async () => ({}),
    }));
    await updater.checkForUpdate();
    return store.has(LAST_CHECK);
  });
  await t("actualizador: al día marca el día y no enseña aviso", async () => {
    const { updater, store, banners } = await loadUpdater(async () => releaseRes("v1.0.60"));
    await updater.checkForUpdate();
    return store.has(LAST_CHECK) && banners.length === 0;
  });
  await t("actualizador: versión nueva marca el día y enseña el aviso", async () => {
    const { updater, store, banners } = await loadUpdater(async () => releaseRes("v1.0.61"));
    await updater.checkForUpdate();
    return store.has(LAST_CHECK) && banners.length === 1;
  });
  await t("actualizador: última comprobación en el futuro cuenta como caducada y pregunta", async () => {
    let calls = 0;
    const { updater, store } = await loadUpdater(
      async () => { calls++; return releaseRes("v1.0.60"); },
      { [LAST_CHECK]: String(Date.now() + 7 * 24 * 3600 * 1000) },
    );
    await updater.checkForUpdate();
    return calls === 1 && Number(store.get(LAST_CHECK)) <= Date.now();
  });
  await t("actualizador: comprobado hoy no vuelve a preguntar", async () => {
    let calls = 0;
    const { updater } = await loadUpdater(
      async () => { calls++; return releaseRes("v1.0.61"); },
      { [LAST_CHECK]: String(Date.now()) },
    );
    await updater.checkForUpdate();
    return calls === 0;
  });

  return results;
}
