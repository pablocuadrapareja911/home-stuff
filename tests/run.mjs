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
//     el job de la APK y en el de Pages antes de publicar.
//  3. Simulaciones del chequeo de bundles con fixtures temporales
//     generadas aquí (pareja de chunks viejos que se citan, imagen
//     vieja, CSS lazy legítimo, asset citado inexistente, bundle viejo
//     tapando la versión, localhost legítimo vs endpoint local).
//  4. Alarma de contrato cliente↔servidor real (tests/contract-check.mjs).
//  5. Lógica real del cliente (tests/logic-tests.mjs).
//
// 4 y 5 necesitan el cliente y el servidor al lado (workspace local).
// En CI este repo va solo: se avisa en voz alta y se saltan; el chequeo
// de www/ (2 y 3) corre siempre, también en CI. Con
// HS_REQUIRE_SOURCES=1 la ausencia de fuentes es fallo (úsalo en local
// antes de publicar para que nada se salte en silencio).

import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkWww } from "./bundle-check.mjs";
import { checkContract, contractSources } from "./contract-check.mjs";
import { runLogicTests } from "./logic-tests.mjs";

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
ok("versión válida en package.json", /^\d+\.\d+\.\d+$/.test(pkg.version), pkg.version);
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

// --- 4 y 5. Contrato y lógica (fuentes al lado; en CI se avisa y se salta) ---
const sources = contractSources();
if (!sources.present) {
  const msg =
    "sin cliente/servidor al lado (CI): se saltan alarma de contrato y lógica del cliente; " +
    "el chequeo de www/ sí ha corrido. En local deben correr (HS_REQUIRE_SOURCES=1 para exigirlo)";
  if (process.env.HS_REQUIRE_SOURCES === "1") ok(msg, false);
  else aviso(msg);
} else {
  const contract = checkContract();
  for (const n of contract.notes) console.log(`  · contrato: ${n}`);
  ok("alarma de contrato cliente↔servidor real", contract.errors.length === 0, contract.errors.join(" | "));
  for (const e of contract.errors) console.log(`  · ${e}`);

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
