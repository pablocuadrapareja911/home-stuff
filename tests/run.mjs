// Suite fija de Home Stuff (decisión 14 de Pablo, 1.0.56): comprobaciones
// baratas que se repiten en cada versión antes de publicar. La suite del
// servidor vive en home-stuff-server-supabase/scripts/test-local.mjs.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let fail = 0;
const ok = (name, cond) => { console.log(`${cond ? "OK" : "FALLO"} ${name}`); if (!cond) fail++; };
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
ok("versión válida", /^\d+\.\d+\.\d+$/.test(pkg.version));
ok("package-lock.json existe", existsSync(join(ROOT, "package-lock.json")));
const assets = readdirSync(join(ROOT, "www/assets"));
const js = assets.filter(f => f.endsWith(".js"));
const all = js.map(f => readFileSync(join(ROOT, "www/assets", f), "utf8")).join("\n")
  + readFileSync(join(ROOT, "www/index.html"), "utf8");
ok(`bundle lleva la versión ${pkg.version}`, all.includes(`"${pkg.version}"`));
ok("endpoint de producción", all.includes("home-stuff-server.onrender.com"));
ok("sin endpoint local", !/localhost|127\.0\.0\.1/.test(all));
for (const f of assets.filter(f => /\.(js|css)$/.test(f))) {
  const refs = all.split(f).length - 1;
  // El CSS de una vista lazy lo emite Bun junto a su JS aunque el
  // nombre no aparezca en el texto: vale si existe el JS de la vista.
  const viewCss = f.endsWith(".css") && !f.startsWith("index-")
    && assets.some(a => a.startsWith(f.split("-")[0] + "-") && a.endsWith(".js"));
  ok(`asset referenciado ${f}`, refs >= 1 || viewCss);
}
const wf = readFileSync(join(ROOT, ".github/workflows/build-apk.yml"), "utf8");
ok("workflow: permisos lectura por defecto", wf.includes("permissions:\n  contents: read"));
ok("workflow: npm ci", wf.includes("npm ci"));
ok("workflow: checkout sin credenciales", wf.includes("persist-credentials: false"));
console.log(fail ? `\n${fail} fallos` : "\nTodo en verde");
process.exit(fail ? 1 : 0);
