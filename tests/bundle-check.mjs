// Chequeo de bundles de www/ (alto A2 + decisión 20 de Pablo, 1.0.57).
//
// UNA sola implementación, compartida por app y web: el workflow único
// de publicación corre `node tests/run.mjs` en el job de la APK y en el
// de Pages antes de publicar, y la suite usa este módulo. Ya no hay
// greps de bundles en el YAML ni una regla distinta en cada sitio.
//
// Regla: grafo de ALCANZABILIDAD desde www/index.html, no «citado por
// alguien». Todo archivo de www/ (JS, CSS, imágenes, iconos, subcarpetas)
// tiene que ser alcanzable siguiendo referencias desde index.html; todo
// lo citado con ruta local tiene que existir; la versión y el endpoint
// de producción tienen que estar en el bundle PRINCIPAL (el <script
// type="module"> de index.html), no en cualquier JS (un bundle viejo con
// la cadena de versión no tapa la ausencia en el actual).
//
// Excepción CSS de vista lazy (la que tumbó publicaciones antes de los
// builds verdes #59/#51 de la 1.0.56): Bun emite el CSS de una vista
// junto a su JS sin que el nombre del CSS aparezca en ningún texto. Se
// admite como máximo UN CSS sin referenciar por cada JS de vista
// alcanzable con el mismo prefijo (Planner-<hash>.css junto a
// Planner-<hash>.js alcanzable). Si hay dos CSS con ese prefijo, sobra
// al menos uno y falla. Limitación conocida: un único CSS viejo cuyo
// prefijo coincide con una vista actual y sin CSS nuevo al lado es
// indistinguible de uno legítimo sin un manifiesto del build; el resto
// de restos (parejas de chunks que se citan entre sí, imágenes viejas,
// CSS de otra vista) sí se caza por alcanzabilidad.
//
// Subcarpeta assets/pdfjs/: build-client.mjs copia ahí los assets de
// pdf.js y el código los pide construyendo la ruta («assets/pdfjs/» +
// nombre), así que los nombres sueltos no aparecen en el texto. Si un
// archivo alcanzable cita el prefijo «assets/pdfjs/», esa carpeta entera
// cuenta como alcanzable. Es la única excepción por carpeta.
//
// localhost: solo se marca como endpoint local si aparece como URL
// (http://localhost, //127.0.0.1:..., localhost:1234). La palabra
// «localhost» en un texto de ayuda legítimo no tumba la publicación.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";

const TEXT_EXT = /\.(html|js|css)$/i;
// Extensiones que, citadas con ruta local (./, ../, assets/), deben existir.
const CITED_EXT =
  /\.(js|css|png|jpg|jpeg|gif|svg|webp|ico|woff2?|ttf|otf|json|wasm|map)$/i;

function listFiles(dir, prefix = "") {
  const out = [];
  for (const name of readdirSync(join(dir, prefix)).sort()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(join(dir, rel)).isDirectory()) out.push(...listFiles(dir, rel));
    else out.push(rel);
  }
  return out;
}

/** Referencias locales citadas en un texto (html/js/css). */
function citedPaths(text) {
  const refs = new Set();
  // href="..." / src="..." y cadenas entre comillas con ruta local.
  // Ojo: «"./qcms_bg.js":{...}» en el chunk de pdf.js es la clave del
  // objeto de imports de wasm-bindgen, no un archivo que se cargue:
  // una ruta citada como clave de objeto (seguida de «:») no es cita.
  const re = /["'`](\.{1,2}\/[^"'`\s]+|assets\/[^"'`\s]+)["'`](?!\s*:)/g;
  for (const m of text.matchAll(re)) refs.add(m[1]);
  // url(...) de CSS, con o sin comillas.
  for (const m of text.matchAll(/url\(\s*["']?([^"')\s]+)["']?\s*\)/g)) {
    if (/^(\.{1,2}\/|assets\/)/.test(m[1])) refs.add(m[1]);
  }
  return [...refs]
    .map((r) => r.split(/[?#]/)[0])
    .filter((r) => CITED_EXT.test(r));
}

/**
 * Comprueba un www/. Devuelve { errors, mainBundle, reachable, files }.
 * `version` es la versión esperada (package.json) y `endpointHost` el
 * host de producción que debe llevar el bundle principal.
 */
export function checkWww(wwwDir, { version, endpointHost }) {
  const errors = [];
  if (!existsSync(join(wwwDir, "index.html"))) {
    return { errors: [`no existe ${wwwDir}/index.html`], mainBundle: null, reachable: new Set(), files: [] };
  }
  const files = listFiles(wwwDir);
  const fileSet = new Set(files);
  const textOf = new Map();
  for (const f of files) {
    if (TEXT_EXT.test(f)) textOf.set(f, readFileSync(join(wwwDir, f), "utf8"));
  }

  // Grafo desde index.html.
  const reachable = new Set(["index.html"]);
  const queue = ["index.html"];
  const missing = new Set();
  let pdfjsPrefixCited = false;
  while (queue.length > 0) {
    const current = queue.shift();
    const text = textOf.get(current);
    if (text == null) continue;
    if (text.includes("assets/pdfjs/")) pdfjsPrefixCited = true;
    for (const ref of citedPaths(text)) {
      // Una cita puede ser relativa a la carpeta del archivo que cita
      // («./Planner-x.js» dentro de assets/) o a la raíz de www/
      // («./assets/logo-x.jpg» dentro del bundle principal, que vive en
      // assets/ pero cita como si estuviera en la raíz: así lo emite
      // Bun). Vale cualquiera de las dos si el archivo existe.
      const fromDir = posix.normalize(posix.join(posix.dirname(current), ref));
      const fromRoot = posix.normalize(ref.replace(/^\.\//, ""));
      const target = fileSet.has(fromDir) ? fromDir : fileSet.has(fromRoot) ? fromRoot : null;
      if (target == null) {
        missing.add(`${ref} (citado por ${current})`);
      } else if (!reachable.has(target)) {
        reachable.add(target);
        queue.push(target);
      }
    }
  }
  for (const m of [...missing].sort()) {
    errors.push(`asset citado que no existe en www/: ${m}`);
  }
  if (pdfjsPrefixCited) {
    for (const f of files) if (f.startsWith("assets/pdfjs/")) reachable.add(f);
  }

  // Excepción CSS de vista lazy: un CSS sin referenciar por vista
  // alcanzable con su prefijo. Dos con el mismo prefijo = sobra uno.
  const reachableViewPrefixes = new Set(
    [...reachable]
      .filter((f) => f.startsWith("assets/") && f.endsWith(".js") && !posix.basename(f).startsWith("index-"))
      .map((f) => posix.basename(f).split("-")[0]),
  );
  const lazyCssByPrefix = new Map();
  for (const f of files) {
    if (reachable.has(f) || !f.endsWith(".css")) continue;
    const base = posix.basename(f);
    const prefix = base.split("-")[0];
    if (f.startsWith("assets/") && !base.startsWith("index-") && reachableViewPrefixes.has(prefix)) {
      const list = lazyCssByPrefix.get(prefix) ?? [];
      list.push(f);
      lazyCssByPrefix.set(prefix, list);
    }
  }
  for (const [prefix, list] of lazyCssByPrefix) {
    if (list.length === 1) {
      reachable.add(list[0]);
    } else {
      errors.push(
        `sobran CSS de la vista ${prefix} en www/ (${list.join(", ")}): ` +
          `solo puede haber uno sin referenciar junto a su JS; borra los de builds anteriores`,
      );
    }
  }

  for (const f of files) {
    if (!reachable.has(f)) {
      errors.push(`archivo no alcanzable desde index.html (resto de un build anterior): www/${f}`);
    }
  }

  // Bundle principal: el <script type="module" src="..."> de index.html.
  const indexHtml = textOf.get("index.html") ?? "";
  const mainMatch =
    indexHtml.match(/<script[^>]*type="module"[^>]*src="([^"]+)"/) ??
    indexHtml.match(/<script[^>]*src="([^"]+\.js)"/);
  const mainBundle = mainMatch
    ? posix.normalize(mainMatch[1].replace(/^\.\//, ""))
    : null;
  if (!mainBundle || !fileSet.has(mainBundle)) {
    errors.push("index.html no cita un bundle principal <script type=\"module\"> que exista en www/");
  } else {
    const mainText = textOf.get(mainBundle) ?? "";
    if (!mainText.includes(`"${version}"`)) {
      const allFound = [...new Set(mainText.match(/"(\d+\.\d+\.\d+)"/g) ?? [])];
      const prefix = version.split(".").slice(0, 2).join(".");
      const found = allFound.filter((v) => v.startsWith(`"${prefix}.`));
      if (found.length === 0 && allFound.length > 0) found.push(allFound[0]);
      errors.push(
        `el bundle principal www/${mainBundle} no lleva la versión "${version}" de package.json` +
          (found.length ? ` (lleva ${found.join(", ")})` : "") +
          `. Reconstruye www/ con BUILD_VERSION=v${version} bun ./build-client.mjs antes de publicar`,
      );
    }
    if (!mainText.includes(endpointHost)) {
      errors.push(
        `el bundle principal www/${mainBundle} no lleva el endpoint de producción ${endpointHost}; no se publica`,
      );
    }
  }

  // Endpoint local como URL en cualquier archivo alcanzable.
  const localUrl = /(?:https?:)?\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\b|\blocalhost:\d+\b/;
  for (const f of [...reachable].sort()) {
    const text = textOf.get(f);
    if (text != null && localUrl.test(text)) {
      errors.push(`www/${f} lleva un endpoint local (localhost/127.0.0.1 como URL); no se publica`);
    }
  }

  return { errors, mainBundle, reachable, files };
}
