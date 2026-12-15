// Build de la versión estática del cliente de Home Stuff para la APK.
//
// Empaqueta el cliente React del artefacto `home-stuff` (sin tocar su
// código en disco) apuntando al servidor ya desplegado en Render, y deja el
// resultado en `www/` (webDir de Capacitor).
//
// Diferencias con el build del artefacto (SDK `buildClient`):
//  - NO publica nada en Muse ni toca `app.db` ni el servidor del artefacto.
//  - El endpoint de acciones es el servidor de Render, no `./actions`
//    relativo: se inyecta envolviendo `createActionClient` del SDK con un
//    plugin de Bun (el `api.ts` original no se modifica).
//  - El campo de unirse a un grupo se pre-rellena si la página se abre con
//    un enlace `join?code=...` (transformación en memoria de Users.tsx;
//    el archivo original no se modifica).
//
// Uso:  bun ./build-client.mjs   (desde cualquier cwd; las rutas se
// resuelven a partir de este archivo, no de rutas absolutas de la VM:
// se puede sobrescribir el artefacto con HOME_STUFF_SPACE_DIR).

import { cp, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Carpeta de este proyecto (home-stuff-apk) y del artefacto
// (ts-spaces/home-stuff): por defecto, hermanas dentro de workspace/.
// En otra máquina basta con poner el artefacto al lado o pasar
// HOME_STUFF_SPACE_DIR con su ruta.
const APK_DIR = dirname(fileURLToPath(import.meta.url));
const SPACE_DIR =
  process.env.HOME_STUFF_SPACE_DIR?.trim() ||
  join(APK_DIR, "..", "ts-spaces", "home-stuff");
const SDK_DIR = join(SPACE_DIR, "node_modules/@hatch/space-sdk/dist");
const OUTDIR = join(APK_DIR, "www");
// Temporal único por proceso (M5, 1.0.57): dos builds a la vez ya no
// comparten www.tmp/ ni se pisan; cada uno construye en el suyo y el
// intercambio final es renombrar (ver el final del script).
const TMPDIR = join(APK_DIR, `www.tmp-${process.pid}-${Date.now()}`);
const OLDDIR = join(APK_DIR, `www.old-${process.pid}-${Date.now()}`);
// Endpoint del servidor al que apunta el cliente. Por defecto, el
// Render de producción; se puede cambiar con la variable de entorno
// RENDER_ENDPOINT (p. ej. para probar contra un servidor local sin
// tocar el código).
const RENDER_ENDPOINT =
  process.env.RENDER_ENDPOINT?.trim() ||
  "https://home-stuff-server.onrender.com/actions";

// Versión instalada que se incrusta en el bundle (sin la "v") y que el
// actualizador (updater.ts) usa como parte de su referencia efectiva:
// la mayor entre la baseline guardada y esta versión instalada. Así,
// quien instala a mano una APK vieja sí ve el aviso de actualización.
//
// Origen, en este orden:
//   1. Variable de entorno BUILD_VERSION (p. ej. "v1.0.25" o "1.0.25").
//      AL PUBLICAR, DEBE SER IGUAL A LA VERSIÓN DE package.json: el
//      workflow Build APK usa esa versión como tag de la Release
//      (v<package.json>), y si el bundle llevara otra, el actualizador
//      avisaría siempre de una actualización (o nunca). Proceso exacto
//      en README.md ("Cómo se publica una versión nueva").
//   2. Si no hay BUILD_VERSION, el campo "version" de package.json de
//      este proyecto (home-stuff-apk).
//   3. Si tampoco hay versión válida, cadena vacía: el actualizador
//      trata la versión instalada como desconocida y decide solo con
//      la baseline (comportamiento anterior, sin falso aviso).
const BUILD_VERSION = process.env.BUILD_VERSION?.trim().replace(/^[vV]/, "");
// Versión válida: N.N.N sin ceros a la izquierda (1.08.0 rompería la
// aritmética de versionCode en el workflow, bajo 7 del code review
// 1.0.58). Una BUILD_VERSION inválida o distinta de package.json
// FALLA el build (bajo 8 del code review 1.0.59: antes solo avisaba
// y lo cazaba después el chequeo de bundles, si acaso). Para una
// prueba local deliberada: HS_ALLOW_VERSION_MISMATCH=1.
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const PACKAGE_VERSION = await readFile(
  join(APK_DIR, "package.json"),
  "utf8",
)
  .then((t) => {
    const parsed = JSON.parse(t);
    const v = parsed && typeof parsed.version === "string" ? parsed.version : "";
    return v.trim();
  })
  .catch(() => "");
const CURRENT_APP_VERSION =
  BUILD_VERSION && VERSION_RE.test(BUILD_VERSION)
    ? BUILD_VERSION
    : VERSION_RE.test(PACKAGE_VERSION)
      ? PACKAGE_VERSION
      : "";
// Puertas del build (M5 + bajo 8 del code review 1.0.59): publicar
// con la versión o el endpoint que no tocan debe fallar aquí, en el
// momento, no descubrirse en el workflow o en el móvil. Solo una
// prueba local deliberada puede saltárselas, con el permiso
// explícito en el entorno (y queda el aviso bien visible).
const PRODUCCION_ENDPOINT = "https://home-stuff-server.onrender.com/actions";
const ALLOW_VERSION_MISMATCH = process.env.HS_ALLOW_VERSION_MISMATCH === "1";
const ALLOW_NONPROD_ENDPOINT = process.env.HS_ALLOW_NONPROD_ENDPOINT === "1";
if (BUILD_VERSION && !VERSION_RE.test(BUILD_VERSION)) {
  const msg = `BUILD_VERSION="${BUILD_VERSION}" no es una versión válida (N.N.N sin ceros a la izquierda)`;
  if (!ALLOW_VERSION_MISMATCH) throw new Error(`${msg}. Build detenido; corrige BUILD_VERSION o, solo para una prueba local, HS_ALLOW_VERSION_MISMATCH=1.`);
  console.warn(`\n*** AVISO (permitido por HS_ALLOW_VERSION_MISMATCH=1): ${msg}; se usa la de package.json (${PACKAGE_VERSION || "ninguna"}). Este www/ no se debe publicar. ***\n`);
} else if (BUILD_VERSION && PACKAGE_VERSION && BUILD_VERSION !== PACKAGE_VERSION) {
  const msg = `BUILD_VERSION=${BUILD_VERSION} NO coincide con package.json (${PACKAGE_VERSION})`;
  if (!ALLOW_VERSION_MISMATCH) throw new Error(`${msg}. Al publicar deben ser iguales o el actualizador avisará siempre. Build detenido; sube la versión en package.json antes de reconstruir www/, o, solo para una prueba local, HS_ALLOW_VERSION_MISMATCH=1.`);
  console.warn(`\n*** AVISO (permitido por HS_ALLOW_VERSION_MISMATCH=1): ${msg}. Este www/ no se debe publicar. ***\n`);
}
if (!CURRENT_APP_VERSION) {
  throw new Error("Sin versión válida que incrustar (ni BUILD_VERSION ni package.json): build detenido.");
}
if (RENDER_ENDPOINT !== PRODUCCION_ENDPOINT) {
  const msg = `el endpoint NO es el de producción (${RENDER_ENDPOINT})`;
  if (!ALLOW_NONPROD_ENDPOINT) throw new Error(`${msg}. Build detenido; para probar contra un servidor local, HS_ALLOW_NONPROD_ENDPOINT=1.`);
  console.warn(`\n*** AVISO (permitido por HS_ALLOW_NONPROD_ENDPOINT=1): ${msg}. Este www/ no se debe publicar tal cual. ***\n`);
}

const tailwindPlugin = (
  await import(join(SPACE_DIR, "node_modules/bun-plugin-tailwind/index.js"))
).default;

// Plugin del SDK para `actionFields` sin `with { type: "macro" }`
// (copiado de @hatch/space-sdk/build: carga el macro y exporta su resultado).
const sdkModule = (file) => JSON.stringify(join(SDK_DIR, file));
const plainFieldsImport = {
  name: "hatch-plain-fields-import",
  setup(build) {
    build.onResolve({ filter: /^@hatch\/space-sdk\/fields$/ }, ({ path }) => ({
      path,
      namespace: "hatch-plain-fields-import",
    }));
    build.onLoad(
      { filter: /.*/, namespace: "hatch-plain-fields-import" },
      () => ({
        contents: `import { actionFieldsOrNull } from ${sdkModule("fields-plain-import.js")} with { type: "macro" };\nimport { actionFields as reader } from ${sdkModule("fields.js")};\nexport * from ${sdkModule("fields.js")};\nexport const actionFields = () => actionFieldsOrNull() ?? reader();`,
        loader: "js",
      }),
    );
  },
};

// Envuelve el cliente de acciones del SDK para que el endpoint por defecto
// sea el servidor de Render en vez de `./actions` relativo a la página.
const sdkClientShim = {
  name: "apk-sdk-client-shim",
  setup(build) {
    build.onResolve({ filter: /^@hatch\/space-sdk\/client$/ }, () => ({
      path: "apk-sdk-client",
      namespace: "apk-sdk-client",
    }));
    build.onLoad({ filter: /.*/, namespace: "apk-sdk-client" }, () => ({
      contents:
        `export * from ${sdkModule("client.js")};\n` +
        `import { createActionClient as __origCreateActionClient } from ${sdkModule("client.js")};\n` +
        `export function createActionClient(options = {}) {\n` +
        `  return __origCreateActionClient({ endpoint: ${JSON.stringify(RENDER_ENDPOINT)}, ...options });\n` +
        `}\n`,
      loader: "js",
    }));
  },
};

// Pre-rellena el campo de unirse a un grupo si la URL trae `join?code=...`
// o `?code=...` (por ejemplo, al abrir un enlace de invitación).
const usersJoinTransform = {
  name: "apk-users-join-transform",
  setup(build) {
    build.onLoad(
      { filter: /views\/Users\.tsx$/, namespace: "file" },
      async (args) => {
        const text = await readFile(args.path, "utf8");
        const needle = 'const [joinCode, setJoinCode] = useState("");';
        if (!text.includes(needle)) {
          throw new Error(
            `apk-users-join-transform: no se encontró el inicializador de joinCode en ${args.path}`,
          );
        }
        const replacement =
          `const [joinCode, setJoinCode] = useState(() => {\n` +
          `    try {\n` +
          `      const href = window.location.href;\n` +
          `      const m = href.match(/join\\?code=([A-Za-z0-9_-]+)/);\n` +
          `      if (m) return m[1];\n` +
          `      const q = new URLSearchParams(window.location.search).get("code");\n` +
          `      if (q) return q;\n` +
          `      return localStorage.getItem("home-stuff-pending-join-code") ?? "";\n` +
          `    } catch { return ""; }\n` +
          `  });`;
        return { contents: text.replace(needle, replacement), loader: "tsx" };
      },
    );
  },
};

// Actualizador dentro de la app (updater.ts): se importa al arrancar
// desde main.tsx y consulta la última Release de GitHub. El módulo es
// virtual (no existe en el artefacto) y la versión instalada se incrusta
// aquí, sin tocar el código del artefacto en disco.
const apkUpdater = {
  name: "apk-updater",
  setup(build) {
    build.onResolve({ filter: /^apk-updater$/ }, () => ({
      path: "apk-updater",
      namespace: "apk-updater",
    }));
    build.onLoad({ filter: /.*/, namespace: "apk-updater" }, async () => {
      const text = await readFile(
        join(APK_DIR, "updater.ts"),
        "utf8",
      );
      return {
        contents: text.split("__CURRENT_APP_VERSION__").join(CURRENT_APP_VERSION),
        loader: "ts",
      };
    });
    build.onLoad(
      { filter: /src\/main\.tsx$/, namespace: "file" },
      async (args) => {
        const text = await readFile(args.path, "utf8");
        if (text.includes("apk-updater")) return { contents: text, loader: "tsx" };
        return {
          contents: `import "apk-updater";\n${text}`,
          loader: "tsx",
        };
      },
    );
  },
};

const platformVersion = await readFile(join(SPACE_DIR, "space.json"), "utf8")
  .then((t) => JSON.parse(t).platformVersion)
  .catch(() => 0);

// Build atómico (1.0.56, reforzado en M5): se construye en un temporal
// único por proceso y solo se sustituye www/ si todo sale bien; un
// fallo no deja la web a medias ni borra el www/ anterior.

const result = await Bun.build({
  entrypoints: [join(SPACE_DIR, "client/index.html")],
  outdir: TMPDIR,
  minify: true,
  // splitting: el import dinámico de pdf.js (solo al abrir un PDF en
  // el importador) sale como chunk aparte y no pesa en la carga inicial.
  splitting: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __HATCH_SPACE_PLATFORM_VERSION__: JSON.stringify(
      typeof platformVersion === "number" ? platformVersion : 0,
    ),
  },
  naming: {
    asset: "assets/[name]-[hash].[ext]",
    chunk: "assets/[name]-[hash].[ext]",
    entry: "[name].[ext]",
  },
  plugins: [plainFieldsImport, tailwindPlugin, sdkClientShim, usersJoinTransform, apkUpdater],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error("buildClient() falló; ver los errores anteriores");
}

// Como en el build del SDK: Bun emite los assets importados en `assets/`
// pero escribe su URL como `./<nombre>`; re-prefijar a `./assets/<nombre>`.
const assetFiles = result.outputs
  .filter((o) => o.kind === "asset")
  .map((o) => basename(o.path));
let needsPdfjsAssets = false;
for (const output of result.outputs) {
  if (!/\.(js|css|html)$/.test(output.path)) continue;
  let text = await output.text();
  needsPdfjsAssets ||= text.includes("assets/pdfjs/");
  let changed = false;
  for (const name of assetFiles) {
    const bare = `./${name}`;
    if (text.includes(bare)) {
      text = text.split(bare).join(`./assets/${name}`);
      changed = true;
    }
  }
  if (changed) await Bun.write(output.path, text);
}
// Compatibilidad con WebViews viejos (v1.0.33, bug pantalla negra):
// Bun no baja el nivel del JavaScript: emite sintaxis moderna
// (asignación lógica `||=`, campos privados `#x`, `?.`, `??`) y el
// bundle solo se parsea a partir de ES2022. Un Android System WebView
// anterior a Chrome 85 no puede ni parsearlo: la app no monta y la
// pantalla se queda en negro (el body es un div vacío). Se baja cada
// .js a ES2019 (Chrome 71+, 2019) con esbuild, sin reempaquetar: los
// import dinámicos, las rutas de los chunks y las URLs de los assets
// no cambian (esbuild.transform solo reescribe la sintaxis).
const esbuild = await import("esbuild");
for (const output of result.outputs) {
  if (!/\.js$/.test(output.path)) continue;
  const text = await output.text();
  const down = await esbuild.transform(text, {
    loader: "js",
    target: "es2019",
    minify: true,
  });
  await Bun.write(output.path, down.code);
  console.log(
    `  downlevel ES2019: ${basename(output.path)} (${text.length} -> ${down.code.length} bytes)`,
  );
}
if (needsPdfjsAssets) {
  await cp(join(SDK_DIR, "pdfjs-assets"), join(TMPDIR, "assets", "pdfjs"), {
    recursive: true,
  });
}

// Favicon: la casa del logo oficial (fondo blanco, se ve bien en claro y
// en oscuro). El index.html del artefacto usa un icono vacío porque en
// Muse el /favicon.ico queda fuera de las rutas; aquí, en la web/APK,
// sí podemos servirlo como archivo propio.
await cp(
  join(APK_DIR, "favicon-512.png"),
  join(TMPDIR, "favicon.png"),
);
// Icono de pantalla de inicio de iOS: iOS no usa el favicon ni el
// manifest; usa <link rel="apple-touch-icon">. 180×180, fondo blanco
// opaco (iOS pone negro donde hay transparencia) y sin esquinas
// redondeadas (las pone el propio iOS).
await cp(
  join(APK_DIR, "apple-touch-icon.png"),
  join(TMPDIR, "apple-touch-icon.png"),
);
const indexPath = join(TMPDIR, "index.html");
const indexHtml = await readFile(indexPath, "utf8");
// M5: comprobar que el reemplazo del favicon ocurrió; si el
// index.html del artefacto cambia esa línea, fallar en voz alta en
// vez de publicar sin favicon en silencio.
const FAVICON_NEEDLE = '<link rel="icon" href="data:," />';
if (!indexHtml.includes(FAVICON_NEEDLE)) {
  await rm(TMPDIR, { force: true, recursive: true });
  throw new Error(
    `build-client: no se encontró ${FAVICON_NEEDLE} en el index.html construido; ` +
      "el favicon no se ha podido poner. Revisa el index.html del artefacto.",
  );
}
await Bun.write(
  indexPath,
  indexHtml.replace(
    FAVICON_NEEDLE,
    '<link rel="icon" href="./favicon.png" />\n    <link rel="apple-touch-icon" href="./apple-touch-icon.png" />',
  ),
);

// Intercambio sin ventana sin www/ (M5): renombrar www -> www.old-<pid>
// y el temporal -> www, y solo entonces borrar el viejo. Antes era
// rm(www) y luego rename: si el proceso moría entre ambos, no quedaba
// www/. Si el segundo renombrado falla, se restaura el anterior.
let movedOld = false;
try {
  await rename(OUTDIR, OLDDIR).then(
    () => { movedOld = true; },
    (e) => { if (e.code !== "ENOENT") throw e; },
  );
  await rename(TMPDIR, OUTDIR);
} catch (e) {
  if (movedOld) await rename(OLDDIR, OUTDIR).catch(() => {});
  await rm(TMPDIR, { force: true, recursive: true }).catch(() => {});
  throw e;
}
if (movedOld) await rm(OLDDIR, { force: true, recursive: true });
console.log(`OK: bundle en ${OUTDIR} (versión ${CURRENT_APP_VERSION}, endpoint ${RENDER_ENDPOINT})`);
for (const o of result.outputs) console.log(`  ${o.path} (${o.size} bytes)`);
