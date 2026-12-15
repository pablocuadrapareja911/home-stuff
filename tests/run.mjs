// Suite fija de Home Stuff (decisiones 19, 20 y 23 de Pablo, 1.0.57).
// Se repite en cada versión antes de publicar: `node tests/run.mjs`
// (o `npm test`). Sin red ni producción.
//
// Qué comprueba, en orden:
//  1. package.json/package-lock.json coherentes y versión válida.
//  2. www/ real: grafo de alcanzabilidad desde index.html (todos los
//     archivos, imágenes incluidas), lo citado existe, versión y
//     endpoint en el bundle principal (tests/bundle-check.mjs). Es LA
//     implementación compartida app/web: el workflow único la corre en
//     el job check (puerta de todo) y otra vez en pages antes de
//     publicar la web.
//  3. Simulaciones del chequeo de bundles con fixtures temporales
//     generadas aquí (pareja de chunks viejos que se citan, imagen
//     vieja, CSS lazy legítimo, asset citado inexistente, bundle viejo
//     tapando la versión, localhost legítimo vs endpoint local,
//     endpoint solo /health, resto en assets/pdfjs/, CSS de otra vista
//     con el mismo primer segmento, citado absoluto/concatenado).
//  3c. Simulaciones del workflow de publicación con sus scripts
//     exactos (tests/workflow-sims.mjs): guardas, borradores de
//     Release, tamaño exacto de la APK y reintentos — medio 4 y
//     decisión 12 de la 1.0.60. Corre también en CI.
//  3d. Chequeo mecánico de publicación del servidor
//     (tests/server-publish-check.mjs) con fixtures: un archivo
//     importado que falta (caso thumbnails.ts), una migración sin
//     su .sql, copias distintas, el workflow del servidor apagado
//     conservando las subcadenas (echo/if: false, pull_request
//     restringido) y Dockerfile/render.yaml con las claves
//     cambiadas (plan de pago incluido) deben hacerlo fallar
//     (decisión 5 de la 1.0.62). Corre también en CI; el árbol real
//     se comprueba en 4.
//  4. Alarma de contrato cliente↔servidor real (tests/contract-check.mjs):
//     digest, regeneración en temporal comparada y conjuntos de
//     acciones; con simulaciones de mutación en copias (límite cambiado
//     en el servidor, acción renombrada, fields.ts tocado) que deben
//     hacerla fallar — alto 5 / decisión 15 de la 1.0.58. Y el árbol
//     real del servidor: copias idénticas, imports cerrados, journal
//     (alto de proceso / decisiones 8 y 9 de la 1.0.60).
//  5. Lógica real del cliente (tests/logic-tests.mjs).
//
// 4 y 5 necesitan el cliente y el servidor al lado (workspace local).
// En CI este repo va solo: se avisa en voz alta, también en el resumen
// del job (GITHUB_STEP_SUMMARY), y se saltan solo 4 y 5; el chequeo
// de www/ (2 y 3), las simulaciones de workflow y servidor (3b-3d) y
// la red de piezas de publicación (3e) corren siempre, también en CI
// (suite recortada que Pablo decidió dejar así, decisión 8 de la
// 1.0.62). Con HS_REQUIRE_SOURCES=1 la ausencia de fuentes es fallo
// (úsalo en local antes de publicar para que nada se salte en
// silencio).

import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkWww } from "./bundle-check.mjs";
import { checkContract, contractSources } from "./contract-check.mjs";
import { runLogicTests } from "./logic-tests.mjs";
import {
  checkServerPublish,
  computeServerFingerprint,
} from "./server-publish-check.mjs";
import { runPublishPiecesTests } from "./publish-pieces-tests.mjs";
import { runWorkflowSims } from "./workflow-sims.mjs";
import { compareHealth } from "../scripts/check-health.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENDPOINT_HOST = "home-stuff-server.onrender.com";
let fail = 0;
let skipped = 0;
const ok = (name, cond, detail = "") => {
  console.log(`${cond ? "OK" : "FALLO"} ${name}${cond || !detail ? "" : ` — ${detail}`}`);
  if (!cond) fail++;
};
const aviso = (msg) => { console.log(`AVISO ${msg}`); skipped++; };

// --- 1. Versión y lockfile ---
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
// Sin ceros a la izquierda: 1.08.0 rompería la aritmética de
// versionCode en bash (octal) en el job build (bajo 7, 1.0.58).
ok(
  "versión válida en package.json (sin ceros a la izquierda)",
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(pkg.version),
  pkg.version,
);
const lockPath = join(ROOT, "package-lock.json");
ok("package-lock.json existe", existsSync(lockPath));
if (existsSync(lockPath)) {
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  ok(
    `package-lock.json coherente con package.json (${pkg.version})`,
    lock.version === pkg.version && lock.packages?.[""]?.version === pkg.version,
    `lock=${lock.version}/${lock.packages?.[""]?.version}`,
  );
}

// --- 2. www/ real ---
const www = checkWww(join(ROOT, "www"), { version: pkg.version, endpointHost: ENDPOINT_HOST });
ok(
  `www/ alcanzable desde index.html, sin restos ni citados ausentes (${www.files.length} archivos, principal ${www.mainBundle ?? "?"})`,
  www.errors.length === 0,
  www.errors.join(" | "),
);
for (const e of www.errors) console.log(`  · ${e}`);

// --- 3. Simulaciones del chequeo (fixtures temporales, no archivos del repo) ---
function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), "hs-www-"));
  mkdirSync(join(dir, "assets"));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}
const BASE = {
  "index.html":
    '<link rel="icon" href="./favicon.png"><link rel="stylesheet" href="./assets/index-aaa.css">' +
    '<script type="module" src="./assets/index-aaa.js"></script>',
  "favicon.png": "x",
  "assets/index-aaa.js": `"1.0.57" "https://${ENDPOINT_HOST}/actions" "./Planner-bbb.js" "./assets/logo-ccc.jpg"`,
  "assets/index-aaa.css": "body{}",
  "assets/Planner-bbb.js": "planner",
  "assets/logo-ccc.jpg": "x",
};
const sim = (name, files, shouldPass, mustMention = "") => {
  const dir = fixture(files);
  try {
    const r = checkWww(dir, { version: "1.0.57", endpointHost: ENDPOINT_HOST });
    const pass = r.errors.length === 0;
    ok(
      `simulación: ${name}`,
      pass === shouldPass && (!mustMention || r.errors.join(" ").includes(mustMention)),
      r.errors.join(" | ") || "sin errores",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
sim("www sano pasa", BASE, true);
sim("pareja de chunks viejos que se citan entre sí falla",
  { ...BASE, "assets/viejo1-111.js": '"./viejo2-222.js"', "assets/viejo2-222.js": '"./viejo1-111.js"' },
  false, "viejo1-111.js");
sim("imagen vieja sin referenciar falla",
  { ...BASE, "assets/logo-viejo999.jpg": "x" }, false, "logo-viejo999.jpg");
sim("CSS lazy legítimo junto a su JS de vista pasa",
  { ...BASE, "assets/Planner-bbb.css": ".p{}" }, true);
sim("dos CSS de la misma vista (uno viejo) falla",
  { ...BASE, "assets/Planner-bbb.css": ".p{}", "assets/Planner-zzz.css": ".p{}" },
  false, "Planner");
sim("CSS de una vista que ya no existe falla",
  { ...BASE, "assets/Borrada-zzz.css": ".p{}" }, false, "Borrada-zzz.css");
sim("asset citado que no existe falla",
  { ...BASE, "assets/index-aaa.js": `${BASE["assets/index-aaa.js"]} "./Fantasma-999.js"` },
  false, "Fantasma-999.js");
sim("bundle viejo con la versión no tapa al principal sin ella",
  { ...BASE,
    "assets/index-aaa.js": `"https://${ENDPOINT_HOST}/actions" "./Planner-bbb.js" "./assets/logo-ccc.jpg"`,
    "assets/viejo-111.js": '"1.0.57" "./index-aaa.js"' },
  false, "bundle principal");
sim("endpoint solo en un chunk viejo no vale",
  { ...BASE,
    "assets/index-aaa.js": '"1.0.57" "./Planner-bbb.js" "./assets/logo-ccc.jpg"',
    "assets/viejo-111.js": `"https://${ENDPOINT_HOST}/actions"` },
  false, "endpoint de producción");
sim("«localhost» en texto de ayuda legítimo pasa",
  { ...BASE, "assets/Planner-bbb.js": '"ayuda: escribe localhost en tu navegador"' }, true);
sim("endpoint local como URL falla",
  { ...BASE, "assets/Planner-bbb.js": '"http://localhost:3000/actions"' }, false, "endpoint local");
sim("clave de objeto wasm («./qcms_bg.js»:) no es un asset citado",
  { ...BASE, "assets/Planner-bbb.js": '{"./qcms_bg.js":{__proto__:null}}' }, true);
sim("archivo suelto en la raíz de www/ falla",
  { ...BASE, "viejo.txt": "x" }, false, "viejo.txt");
sim("endpoint solo /health en el principal falla (host no basta)",
  { ...BASE,
    "assets/index-aaa.js": `"1.0.57" "https://${ENDPOINT_HOST}/health" "./Planner-bbb.js" "./assets/logo-ccc.jpg"` },
  false, "endpoint de producción");
const PDFJS = {
  ...BASE,
  "assets/index-aaa.js": `${BASE["assets/index-aaa.js"]} "assets/pdfjs/"`,
  "assets/pdfjs/5.4.624/cmaps/Adobe-GB1.bcmap": "x",
  "assets/pdfjs/5.4.624/wasm/qcms_bg.wasm": "x",
  "assets/pdfjs/5.4.624/standard_fonts/LiberationSans-Regular.ttf": "x",
};
sim("assets/pdfjs/ con la forma del build pasa", PDFJS, true);
sim("resto viejo dentro de assets/pdfjs/ falla",
  { ...PDFJS, "assets/pdfjs/viejo-999.js": "x" }, false, "pdfjs");
sim("dos versiones de pdf.js en assets/pdfjs/ falla",
  { ...PDFJS, "assets/pdfjs/4.0.0/cmaps/Adobe-GB1.bcmap": "x" }, false, "pdf.js");
sim("prefijo pdfjs citado pero carpeta ausente falla",
  { ...BASE, "assets/index-aaa.js": `${BASE["assets/index-aaa.js"]} "assets/pdfjs/"` },
  false, "pdfjs");
sim("CSS de otra vista con el mismo primer segmento falla",
  { ...BASE,
    "assets/index-aaa.js": `${BASE["assets/index-aaa.js"]} "./Mi-Vista-bbb.js"`,
    "assets/Mi-Vista-bbb.js": "vista",
    "assets/Mi-Otra-viejo.css": ".p{}" },
  false, "Mi-Otra-viejo.css");
sim("CSS lazy de vista con guion en el nombre pasa",
  { ...BASE,
    "assets/index-aaa.js": `${BASE["assets/index-aaa.js"]} "./Mi-Vista-bbb.js"`,
    "assets/Mi-Vista-bbb.js": "vista",
    "assets/Mi-Vista-bbb.css": ".p{}" },
  true);
sim("asset citado con ruta absoluta que no existe falla",
  { ...BASE, "assets/index-aaa.js": `${BASE["assets/index-aaa.js"]} "/assets/Fantasma-999.js"` },
  false, "Fantasma-999.js");
sim("asset citado concatenando dos cadenas que no existe falla",
  { ...BASE, "assets/index-aaa.js": `${BASE["assets/index-aaa.js"]} "./Fantasma-"+"999.js"` },
  false, "Fantasma-999.js");
sim("asset citado concatenando tres cadenas que no existe falla (bajo 1, 1.0.58)",
  { ...BASE, "assets/index-aaa.js": `${BASE["assets/index-aaa.js"]} "./Fantasma-"+"999"+".js"` },
  false, "Fantasma-999.js");
sim("asset citado concatenando tres cadenas que existe pasa",
  { ...BASE, "assets/index-aaa.js": `${BASE["assets/index-aaa.js"]} "./Planner-"+"bbb"+".js"` },
  true);

// --- 3b. Workflow de publicación: guardas mecánicas (1.0.59) ---
// Decisiones 12/13/16 de Pablo: piezas de GitHub por versión exacta,
// Release al commit exacto, solo desde main, APK entera para dar la
// versión por publicada y aviso de reintento en la misma ejecución.
// Esto corre también en CI (el workflow está en este repo).
{
  const wfPath = join(ROOT, ".github", "workflows", "build-apk.yml");
  ok("workflow de publicación existe", existsSync(wfPath));
  if (existsSync(wfPath)) {
    const wf = readFileSync(wfPath, "utf8");
    const uses = [...wf.matchAll(/^\s*-?\s*uses:\s*(\S+)\s*$/gm)].map((m) => m[1]);
    ok(
      `piezas de GitHub fijadas por versión exacta (${uses.length} uses, decisión 16)`,
      uses.length > 0 && uses.every((u) => /@v\d+\.\d+\.\d+$/.test(u)),
      uses.filter((u) => !/@v\d+\.\d+\.\d+$/.test(u)).join(", "),
    );
    ok(
      "Release al commit exacto y publicación solo desde main",
      wf.includes("target_commitish: ${{ github.sha }}") &&
        wf.includes('"$GH_REF" != "refs/heads/main"'),
    );
    ok(
      "app y web juntas: pages necesita build y release necesita pages",
      /pages:\s*\n\s*needs: \[check, build\]/.test(wf) &&
        /release:\s*\n\s*needs: \[check, pages\]/.test(wf),
    );
    ok(
      "«publicada» exige APK entera y borradores detectados por listado (decisión 12, 1.0.60)",
      (wf.match(/APK_STATE" = "uploaded"/g) ?? []).length >= 3 &&
        (wf.match(/releases\?per_page=100/g) ?? []).length >= 2 &&
        wf.includes('APK_SIZE" -eq "$EXPECTED_SIZE"'),
    );
    ok(
      "aviso de reintento: Re-run failed jobs en la misma ejecución, no relanzar si main avanzó (decisión 12)",
      wf.includes("Re-run failed jobs en ESTA misma ejecución") &&
        wf.includes("si ya hubo cambios (main avanzó"),
    );
  }
}

// --- 3c. Simulaciones del workflow con sus scripts exactos ---
// Medio 4 del code review 1.0.59: la lógica de las guardas se ejecuta
// de verdad (gh de mentira + jq real), no solo se buscan subcadenas.
// Corre también en CI: el workflow está en este repo.
{
  const sims = runWorkflowSims();
  for (const r of sims.results) ok(`workflow: ${r.name}`, r.ok, r.detail);
}

// --- 3d. Publicación del servidor: fixtures del chequeo mecánico ---
// Alto de proceso de la 1.0.59 / decisión 8 de la 1.0.60: que un
// archivo importado que falta (thumbnails.ts), una migración sin su
// .sql o unas copias distintas hagan fallar el chequeo. Con fixtures
// temporales, así que corre también en CI; el árbol real, en la
// sección 4 con las fuentes al lado.
{
  const serverFixture = (mutate) => {
    const dir = mkdtempSync(join(tmpdir(), "hs-server-fixture-"));
    const files = {
      "package.json": JSON.stringify({
        name: "fixture",
        version: "1.0.0",
        dependencies: { "@hatch/space-sdk": "file:./vendor/space-sdk" },
      }),
      "Dockerfile":
        "FROM oven/bun:1\nCOPY package.json bun.lock ./\nCOPY vendor ./vendor\n" +
        "RUN bun install --production --frozen-lockfile\nCOPY src ./src\n" +
        "COPY drizzle ./drizzle\nCOPY tsconfig.json ./\n" +
        "COPY Dockerfile render.yaml ./\nCMD [\"bun\", \"run\", \"src/server.ts\"]\n",
      "bun.lock": "lockfile de mentira\n",
      "tsconfig.json": "{}\n",
      ".dockerignore": "node_modules\ndata\n.env\n.git\n",
      "render.yaml":
        "services:\n  - type: web\n    name: home-stuff-server\n    runtime: docker\n" +
        "    dockerfilePath: ./Dockerfile\n    plan: free\n    healthCheckPath: /health\n" +
        "    envVars:\n      - key: DATABASE_URL\n        sync: false\n",
      "scripts/check-server-publish.mjs": "// chequeo de mentira\n",
      ".github/workflows/check-server.yml": [
        "name: Comprobar servidor",
        "on:",
        "  pull_request:",
        "  push:",
        "    branches: [main]",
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
      "src/server.ts": 'import { x } from "./thumbnails";\nconsole.log(x);\n',
      "src/thumbnails.ts": "export const x = 1;\n",
      "drizzle/0001_init.sql": "select 1;\n",
      "drizzle/meta/_journal.json": JSON.stringify({
        entries: [{ idx: 0, tag: "0001_init" }],
      }),
    };
    for (const [rel, content] of Object.entries(files)) {
      mkdirSync(join(dir, dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), content);
    }
    if (mutate) mutate(dir);
    return dir;
  };
  const serverSim = (name, mutate, shouldPass, mustMention = "") => {
    const dir = serverFixture(mutate);
    try {
      const r = checkServerPublish({ root: dir });
      const pass = r.errors.length === 0;
      ok(
        `simulación servidor: ${name}`,
        pass === shouldPass && (!mustMention || r.errors.join(" ").includes(mustMention)),
        r.errors.join(" | ") || "sin errores",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  serverSim("árbol completo pasa", null, true);
  serverSim(
    "falta el archivo importado (caso thumbnails.ts) falla",
    (dir) => rmSync(join(dir, "src", "thumbnails.ts")),
    false,
    "thumbnails",
  );
  serverSim(
    "migración en el journal sin su .sql falla",
    (dir) => rmSync(join(dir, "drizzle", "0001_init.sql")),
    false,
    "0001_init.sql",
  );
  serverSim(
    ".sql fuera del journal falla",
    (dir) => writeFileSync(join(dir, "drizzle", "0002_huerfana.sql"), "select 2;\n"),
    false,
    "0002_huerfana",
  );
  serverSim(
    "fuente COPY del Dockerfile ausente falla",
    (dir) => rmSync(join(dir, "bun.lock")),
    false,
    "bun.lock",
  );
  // Medio 2 (1.0.60): sin render.yaml o sin .github/ el chequeo
  // pasaba; ahora los archivos de publicación no se pueden olvidar.
  serverSim(
    "sin render.yaml falla (medio 2)",
    (dir) => rmSync(join(dir, "render.yaml")),
    false,
    "render.yaml",
  );
  serverSim(
    "sin el workflow del servidor falla (medio 2: ni correría CI)",
    (dir) => rmSync(join(dir, ".github"), { recursive: true }),
    false,
    "check-server.yml",
  );
  serverSim(
    "render.yaml sin healthCheckPath falla",
    (dir) =>
      writeFileSync(
        join(dir, "render.yaml"),
        "services:\n  - type: web\n    name: home-stuff-server\n    runtime: docker\n    dockerfilePath: ./Dockerfile\n    plan: free\n",
      ),
    false,
    "healthCheckPath",
  );
  serverSim(
    "bun.lock vacío falla en local, no solo en CI (bajo 4)",
    (dir) => writeFileSync(join(dir, "bun.lock"), ""),
    false,
    "bun.lock",
  );
  serverSim(
    "require() de un archivo que falta falla (bajo 4)",
    (dir) =>
      writeFileSync(
        join(dir, "src", "server.ts"),
        'const x = require("./fantasma");\nconsole.log(x);\n',
      ),
    false,
    "fantasma",
  );
  serverSim(
    "import() con plantilla fija de un archivo que falta falla (bajo 4)",
    (dir) =>
      writeFileSync(
        join(dir, "src", "server.ts"),
        "const x = await import(`./fantasma`);\nconsole.log(x);\n",
      ),
    false,
    "fantasma",
  );
  serverSim(
    "COPY --from=<etapa> no es fuente del árbol y pasa (bajo 4)",
    (dir) =>
      writeFileSync(
        join(dir, "Dockerfile"),
        "FROM oven/bun:1 AS base\nFROM oven/bun:1\n" +
          "COPY package.json bun.lock ./\nCOPY vendor ./vendor\n" +
          "RUN bun install --production --frozen-lockfile\n" +
          "COPY src ./src\nCOPY drizzle ./drizzle\nCOPY tsconfig.json ./\n" +
          "COPY Dockerfile render.yaml ./\n" +
          "COPY --from=base /app/node_modules ./node_modules\n" +
          "CMD [\"bun\", \"run\", \"src/server.ts\"]\n",
      ),
    true,
  );
  // Medio 4 (1.0.60) / decisión 7 (1.0.61): la estructura del
  // workflow del servidor, no solo sus subcadenas.
  const mutateWorkflow = (fn) => (dir) => {
    const wfPath = join(dir, ".github", "workflows", "check-server.yml");
    writeFileSync(wfPath, fn(readFileSync(wfPath, "utf8")));
  };
  serverSim(
    "workflow con filtro de rutas falla (medio 4)",
    mutateWorkflow((wf) => wf.replace("  pull_request:\n", "  pull_request:\n    paths: [\"src/**\"]\n")),
    false,
    "filtro de rutas",
  );
  serverSim(
    "workflow sin disparador pull_request falla (medio 4)",
    mutateWorkflow((wf) => wf.replace("  pull_request:\n", "")),
    false,
    "pull_request",
  );
  serverSim(
    "workflow con continue-on-error falla (medio 4)",
    mutateWorkflow((wf) => wf.replace("    runs-on: ubuntu-latest\n", "    runs-on: ubuntu-latest\n    continue-on-error: true\n")),
    false,
    "continue-on-error",
  );
  serverSim(
    "workflow con permisos de escritura falla (medio 4)",
    mutateWorkflow((wf) => wf.replace("permissions:\n  contents: read\n", "permissions:\n  contents: write\n")),
    false,
    "permisos de escritura",
  );
  serverSim(
    "workflow sin docker build falla (medio 4)",
    mutateWorkflow((wf) => wf.replace("      - run: docker build -t home-stuff-server-check .\n", "")),
    false,
    "docker build",
  );
  serverSim(
    "workflow con pieza sin fijar por versión exacta falla",
    mutateWorkflow((wf) => wf.replace("actions/checkout@v4.4.0", "actions/checkout@v4")),
    false,
    "versión exacta",
  );
  // Medio 2 (1.0.61) / decisión 5 (1.0.62): apagar el workflow
  // conservando las subcadenas ya no pasa. Sondas del code review:
  // pasos echo con if: false y pull_request restringido.
  serverSim(
    "workflow con pasos echo e if: false falla (medio 2)",
    mutateWorkflow((wf) =>
      wf
        .replace("run: docker build", "if: false\n        run: echo docker build")
        .replace("run: bun x tsc --noEmit", "run: echo bun x tsc --noEmit"),
    ),
    false,
    "if: false",
  );
  serverSim(
    "workflow con el paso solo como texto en un echo falla (medio 2)",
    mutateWorkflow((wf) =>
      wf.replace("run: bun x tsc --noEmit", "run: echo bun x tsc --noEmit"),
    ),
    false,
    "solo aparece como texto",
  );
  serverSim(
    "workflow con pull_request restringido por branches/types falla (medio 2)",
    mutateWorkflow((wf) =>
      wf.replace(
        "  pull_request:\n",
        "  pull_request:\n    branches: [rama-que-no-existe]\n    types: [closed]\n",
      ),
    ),
    false,
    "pull_request restringido",
  );
  serverSim(
    "workflow con push también por tags falla (medio 2)",
    mutateWorkflow((wf) =>
      wf.replace("    branches: [main]\n", "    branches: [main]\n    tags: [v*]\n"),
    ),
    false,
    "push solo a main",
  );
  serverSim(
    "workflow con «|| true» tapando un rojo falla (medio 2)",
    mutateWorkflow((wf) =>
      wf.replace("run: bun x tsc --noEmit", "run: bun x tsc --noEmit || true"),
    ),
    false,
    "|| true",
  );
  serverSim(
    "workflow sin job «check» falla (es el chequeo obligatorio, decisión 3)",
    mutateWorkflow((wf) => wf.replace("  check:\n", "  comprobar:\n")),
    false,
    "job «check»",
  );
  // Medio 3 (1.0.61) / decisión 5 (1.0.62): Dockerfile y
  // render.yaml, claves que importan y huella.
  const mutateFile = (rel, fn) => (dir) => {
    const path = join(dir, rel);
    writeFileSync(path, fn(readFileSync(path, "utf8")));
  };
  serverSim(
    "Dockerfile con FROM oven/bun:1.0.0 falla (medio 3)",
    mutateFile("Dockerfile", (t) => t.replace("FROM oven/bun:1\n", "FROM oven/bun:1.0.0\n")),
    false,
    "oven/bun:1",
  );
  serverSim(
    "Dockerfile con install sin --frozen-lockfile falla (medio 3)",
    mutateFile("Dockerfile", (t) => t.replace(" --frozen-lockfile", "")),
    false,
    "frozen-lockfile",
  );
  serverSim(
    "Dockerfile con CMD a otro archivo falla (medio 3)",
    mutateFile("Dockerfile", (t) => t.replace("src/server.ts", "src/otro.ts")),
    false,
    "CMD",
  );
  serverSim(
    "Dockerfile sin COPY de render.yaml falla (decisión 5: huella sin imagen)",
    mutateFile("Dockerfile", (t) => t.replace("COPY Dockerfile render.yaml ./\n", "COPY Dockerfile ./\n")),
    false,
    "COPY de render.yaml",
  );
  serverSim(
    "Dockerfile con COPY del contexto entero falla (decisión 5)",
    mutateFile("Dockerfile", (t) => t + "COPY . .\n"),
    false,
    "contexto entero",
  );
  serverSim(
    "render.yaml con plan de pago falla (medio 3: todo gratis)",
    mutateFile("render.yaml", (t) => t.replace("plan: free", "plan: starter")),
    false,
    "plan: free",
  );
  serverSim(
    "render.yaml sin plan falla (medio 3)",
    mutateFile("render.yaml", (t) => t.replace("    plan: free\n", "")),
    false,
    "plan: free",
  );
  serverSim(
    "render.yaml con otro nombre de servicio falla (medio 3)",
    mutateFile("render.yaml", (t) => t.replace("name: home-stuff-server", "name: otro-servicio")),
    false,
    "home-stuff-server",
  );
  serverSim(
    "render.yaml con valor escrito en clave sync: false falla (medio 3)",
    mutateFile("render.yaml", (t) =>
      t.replace("        sync: false\n", "        sync: false\n        value: escrito-en-el-repo\n"),
    ),
    false,
    "DATABASE_URL",
  );
  // Copias distintas: la de despliegue sin un archivo de la otra.
  {
    const a = serverFixture(null);
    const b = serverFixture((dir) => rmSync(join(dir, "src", "thumbnails.ts")));
    try {
      const r = checkServerPublish({ root: a, compareDir: b });
      ok(
        "simulación servidor: copias distintas fallan",
        r.errors.join(" ").includes("copias del servidor distintas"),
        r.errors.join(" | ") || "sin errores",
      );
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  }
  // Bajo 4 (1.0.61): las exclusiones de la comparación (y de la
  // huella) solo valen en la raíz, como el .dockerignore. Lo de la
  // raíz puede diferir entre copias; un src/data/ que falta en una
  // copia es una diferencia de verdad (entraría en la imagen).
  {
    const a = serverFixture(null);
    const b = serverFixture((dir) => {
      mkdirSync(join(dir, "data"), { recursive: true });
      writeFileSync(join(dir, "data", "local.txt"), "solo en esta copia\n");
      mkdirSync(join(dir, "node_modules"), { recursive: true });
      writeFileSync(join(dir, "node_modules", "x.js"), "x\n");
      writeFileSync(join(dir, ".env"), "LOCAL=1\n");
    });
    try {
      const r = checkServerPublish({ root: a, compareDir: b });
      ok(
        "simulación servidor: copias que solo difieren en data/, node_modules/ y .env de la raíz pasan (bajo 4)",
        r.errors.length === 0,
        r.errors.join(" | ") || "sin errores",
      );
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  }
  {
    const a = serverFixture((dir) => {
      mkdirSync(join(dir, "src", "data"), { recursive: true });
      writeFileSync(join(dir, "src", "data", "extra.ts"), "export const e = 1;\n");
    });
    const b = serverFixture(null);
    try {
      const r = checkServerPublish({ root: a, compareDir: b });
      ok(
        "simulación servidor: src/data/ en una sola copia falla (bajo 4: entraría en la imagen)",
        r.errors.join(" ").includes("src/data/extra.ts"),
        r.errors.join(" | ") || "sin errores",
      );
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  }
  // Puerta /health (decisión 9 + huella de la decisión 6, 1.0.61):
  // versión, acciones y huella exactas. El detalle (reintentos, CLI,
  // huella que cambia al modificar un archivo existente) está en
  // tests/publish-pieces-tests.mjs (sección 3e).
  ok(
    "puerta /health: versión, acciones y huella exactas pasan",
    compareHealth(
      { ok: true, db: "postgres", version: "1.0.47", actions: 60, codeFingerprint: "0123456789ab" },
      { version: "1.0.47", actions: 60, codeFingerprint: "0123456789ab" },
    ).length === 0,
  );
  ok(
    "puerta /health: versión vieja, acciones distintas o huella distinta fallan",
    compareHealth(
      { ok: true, db: "postgres", version: "1.0.46", actions: 59, codeFingerprint: "ffffffffffff" },
      { version: "1.0.47", actions: 60, codeFingerprint: "0123456789ab" },
    ).length === 3,
  );
}

// --- 3e. Red permanente de las piezas nuevas de publicación ---
// Decisión 7 de la 1.0.61 (medio 4 del code review 1.0.60): huella,
// puerta /health, build-client y actualizador ejecutados de verdad
// con fixtures/fetch de mentira. Corre también en CI.
{
  const pieces = await runPublishPiecesTests();
  for (const r of pieces) ok(`publicación: ${r.name}`, r.ok, r.detail);
}

// --- 4 y 5. Contrato y lógica (fuentes al lado; en CI se avisa y se salta) ---
const sources = contractSources();
if (!sources.present) {
  const msg =
    "sin cliente/servidor al lado (CI): se saltan alarma de contrato y lógica del cliente; " +
    "sí han corrido el chequeo de www/, las simulaciones de workflow y servidor y la red " +
    "de piezas de publicación. En local deben correr también contrato y lógica " +
    "(HS_REQUIRE_SOURCES=1 para exigirlo)";
  if (process.env.HS_REQUIRE_SOURCES === "1") ok(msg, false);
  else {
    aviso(msg);
    // Medio 1 de la 1.0.57: que el salto se vea en el resumen del job
    // de CI, no solo en el log («suite en verde» en CI es solo www/).
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        "### Suite recortada en CI\n" +
          "Sin cliente/servidor al lado: la alarma de contrato y la lógica del cliente " +
          "NO han corrido aquí. Sí han corrido el chequeo de `www/`, las simulaciones " +
          "de bundles, workflow y servidor y la red de piezas de publicación. " +
          "Antes de publicar, en local: `HS_REQUIRE_SOURCES=1 node tests/run.mjs`.\n",
      );
    }
  }
} else {
  // Árbol real del servidor (alto de proceso, decisiones 8 y 9):
  // copias supabase/despliegue idénticas, imports cerrados, journal
  // y Dockerfile completos, y el chequeo/workflow del repo del
  // servidor idénticos a los de aquí (una sola implementación).
  const deployDir =
    process.env.HOME_STUFF_SERVER_DEPLOY_DIR?.trim() ||
    join(ROOT, "..", "home-stuff-server-deploy");
  const supabaseDir =
    process.env.HOME_STUFF_SERVER_SUPABASE_DIR?.trim() ||
    join(ROOT, "..", "home-stuff-server-supabase");
  const serverCheck = checkServerPublish({
    root: deployDir,
    compareDir: supabaseDir,
  });
  for (const n of serverCheck.notes) console.log(`  · servidor: ${n}`);
  ok(
    "servidor publicable: copias idénticas, imports cerrados, journal completo",
    serverCheck.errors.length === 0,
    serverCheck.errors.join(" | "),
  );
  for (const e of serverCheck.errors) console.log(`  · ${e}`);
  const localCheck = readFileSync(join(ROOT, "tests", "server-publish-check.mjs"), "utf8");
  for (const [label, dir] of [
    ["despliegue", deployDir],
    ["supabase", supabaseDir],
  ]) {
    const scriptPath = join(dir, "scripts", "check-server-publish.mjs");
    ok(
      `chequeo del servidor (${label}) idéntico al de la suite`,
      existsSync(scriptPath) && readFileSync(scriptPath, "utf8") === localCheck,
      scriptPath,
    );
    const wfPath = join(dir, ".github", "workflows", "check-server.yml");
    const wfText = existsSync(wfPath) ? readFileSync(wfPath, "utf8") : "";
    const uses = [...wfText.matchAll(/^\s*-?\s*uses:\s*(\S+)\s*$/gm)].map((m) => m[1]);
    ok(
      `workflow de comprobación del servidor (${label}): existe, piezas exactas, tsc+build+docker`,
      wfText.includes("bun x tsc --noEmit") &&
        wfText.includes("bun build src/server.ts") &&
        wfText.includes("docker build") &&
        wfText.includes("check-server-publish.mjs") &&
        uses.length > 0 &&
        uses.every((u) => /@v\d+\.\d+\.\d+$/.test(u)),
      wfPath,
    );
  }

  // Huella del servidor (decisión 6, 1.0.61; decisión 5, 1.0.62:
  // también Dockerfile y render.yaml, copiados dentro de la imagen,
  // y exclusiones solo en la raíz): la implementación TS que expone
  // /health (src/code-fingerprint.ts, campo codeFingerprint) tiene
  // que dar EXACTAMENTE la misma huella que la JS de la puerta sobre
  // el árbol real, con el conjunto entero de la imagen. Si falta el
  // módulo o calcula un conjunto reducido, esto sale rojo a
  // propósito: publicar la app con una puerta que nunca cuadraría
  // (o que no caza vendor/bun.lock/Dockerfile/render.yaml) no vale.
  // Integración 1.0.62: el frente servidor añade las dos raíces y
  // las exclusiones de raíz a code-fingerprint.ts y el
  // «COPY Dockerfile render.yaml ./» al Dockerfile (ambas copias);
  // hasta entonces este caso y la identidad del chequeo salen rojos
  // a propósito, nombrando lo que falta.
  {
    const fpModulePath = join(deployDir, "src", "code-fingerprint.ts");
    const serverTsPath = join(deployDir, "src", "server.ts");
    const serverTs = existsSync(serverTsPath) ? readFileSync(serverTsPath, "utf8") : "";
    if (!existsSync(fpModulePath)) {
      ok(
        "huella del servidor: src/code-fingerprint.ts existe y /health expone codeFingerprint",
        false,
        "falta src/code-fingerprint.ts en la copia de despliegue (decisión 6, parte servidor)",
      );
    } else {
      try {
        const mod = await import("node:module");
        if (typeof mod.stripTypeScriptTypes !== "function") {
          throw new Error("sin stripTypeScriptTypes para importar el módulo TS de la huella");
        }
        const js = mod.stripTypeScriptTypes(readFileSync(fpModulePath, "utf8"));
        const tmpDir = mkdtempSync(join(tmpdir(), "hs-fingerprint-ts-"));
        let fpModule;
        try {
          const tmpModule = join(tmpDir, "code-fingerprint.mjs");
          writeFileSync(tmpModule, js);
          fpModule = await import(pathToFileURL(tmpModule).href);
        } finally {
          rmSync(tmpDir, { recursive: true, force: true });
        }
        const tsFingerprint = fpModule.computeServerFingerprint(deployDir).fingerprint;
        const jsFingerprint = computeServerFingerprint(deployDir).fingerprint;
        ok(
          `huella del servidor: TS y JS coinciden sobre el árbol real (${jsFingerprint}) y /health expone codeFingerprint`,
          tsFingerprint === jsFingerprint && serverTs.includes("codeFingerprint"),
          `TS=${tsFingerprint} JS=${jsFingerprint} server.ts con codeFingerprint=${serverTs.includes("codeFingerprint")}`,
        );
      } catch (e) {
        ok("huella del servidor: módulo TS importable y coincidente con la JS", false, e.message);
      }
    }
  }

  const contract = checkContract();
  for (const n of contract.notes) console.log(`  · contrato: ${n}`);
  ok("alarma de contrato cliente↔servidor real", contract.errors.length === 0, contract.errors.join(" | "));
  for (const e of contract.errors) console.log(`  · ${e}`);

  // Simulaciones de mutación de la alarma (alto 5, decisión 15): en
  // copias temporales, nunca sobre las fuentes reales. Mutar un límite
  // o una acción en la copia del servidor, o tocar fields.ts, tiene
  // que hacer fallar la alarma; sin mutar, no debe dar errores de
  // digest/regeneración (el marcador CONTRACT_VERSION, si sigue, es
  // error aparte y ya lo dice la alarma real de arriba).
  const contractSim = (name, mutate, mustMention) => {
    const dir = mkdtempSync(join(tmpdir(), "hs-contract-sim-"));
    try {
      const clientDir = join(dir, "client");
      cpSync(sources.clientSrc, join(clientDir, "src"), { recursive: true });
      cpSync(join(sources.clientSrc, "..", "scripts"), join(clientDir, "scripts"), {
        recursive: true,
      });
      const serverCopy = join(dir, "actions.ts");
      writeFileSync(serverCopy, readFileSync(sources.serverActions, "utf8"));
      const ctx = { dir, clientSrc: join(clientDir, "src"), serverCopy };
      const ready = mutate(ctx);
      if (ready === false) {
        ok(`simulación contrato: ${name}`, false, "no se ha podido preparar la mutación");
        return;
      }
      const r = checkContract({
        clientSrc: ctx.clientSrc,
        serverActions: serverCopy,
        nodeModulesDir: join(sources.clientSrc, "..", "..", "node_modules"),
      });
      if (mustMention) {
        ok(
          `simulación contrato: ${name}`,
          r.errors.join(" ").includes(mustMention),
          r.errors.join(" | ") || "sin errores",
        );
      } else {
        const rest = r.errors.filter((e) => !e.startsWith("CONTRACT_VERSION"));
        ok(`simulación contrato: ${name}`, rest.length === 0, rest.join(" | "));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  contractSim("copia sin mutar no da errores de digest/regeneración", () => true, "");
  contractSim(
    "límite mutado en la copia del servidor hace fallar la alarma",
    ({ serverCopy }) => {
      const text = readFileSync(serverCopy, "utf8");
      const mutated = text.replace(
        /(const nameField = [^;]*\.max\()(\d+)(\))/,
        (m, a, n, b) => `${a}${Number(n) === 50 ? 51 : 50}${b}`,
      );
      if (mutated === text) return false;
      writeFileSync(serverCopy, mutated);
      return true;
    },
    "NO coincide con regenerarlo",
  );
  contractSim(
    "acción renombrada en la copia del servidor hace fallar la alarma",
    ({ serverCopy }) => {
      const text = readFileSync(serverCopy, "utf8");
      const mutated = text.replace("\n  getState: defineAction", "\n  getStateRenombrada: defineAction");
      if (mutated === text) return false;
      writeFileSync(serverCopy, mutated);
      return true;
    },
    "getState",
  );
  contractSim(
    "fields.ts tocado a mano hace fallar la alarma",
    ({ clientSrc }) => {
      const fieldsPath = join(clientSrc, "fields.ts");
      const text = readFileSync(fieldsPath, "utf8");
      const mutated = text.replace(/"maxLength": (\d+)/, (m, n) => `"maxLength": ${Number(n) + 1}`);
      if (mutated === text) return false;
      writeFileSync(fieldsPath, mutated);
      return true;
    },
    "fields.ts NO coincide",
  );

  try {
    const logic = await runLogicTests();
    for (const r of logic.results) ok(`lógica: ${r.name}`, r.ok, r.detail);
  } catch (e) {
    ok("lógica del cliente importable en Node sin DOM", false, e.message);
  }
}

console.log(
  fail
    ? `\n${fail} fallos${skipped ? ` (${skipped} avisos de salto)` : ""}`
    : `\nTodo en verde${skipped ? ` (${skipped} avisos de salto)` : ""}`,
);
process.exit(fail ? 1 : 0);
