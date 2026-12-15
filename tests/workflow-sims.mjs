// Simulaciones del workflow de publicación con los scripts EXACTOS
// del YAML (medio 4 del code review 1.0.59: antes vivían en la
// carpeta de verificación del constructor, fuera del repo y de CI,
// y la suite solo comprobaba subcadenas; ahora corren en la suite,
// también en CI, porque el workflow está en este repo).
//
// Extrae cada `run:` de .github/workflows/build-apk.yml y lo ejecuta
// en bash con un `gh` de mentira (aplica el --jq real con jq sobre
// JSON enlatado y registra los DELETE) y `sleep` sin espera. Solo se
// sustituyen los placeholders de versión por 1.2.3, como haría
// GitHub. Sin red, sin publicar nada. Necesita bash y jq (están en
// el runner de GitHub y en local).
//
// Casos que importan (decisiones 12/13/16/17/18 y decisión 12 de la
// 1.0.60): solo main; versión sin ceros a la izquierda; ya publicada
// no se sustituye (push verde con aviso, manual falla); incompleta
// del mismo commit se reintenta y la de otro commit no se toca;
// borrador de Release detectado por el listado (sin tag bloquea,
// mismo commit se retira al reintentar, otro commit bloquea);
// verificación tras crear la Release con tamaño EXACTO de la APK
// construida; resúmenes de reintento; versionCode; estructura
// check->build->pages->release, commit exacto y piezas fijadas.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = "1.2.3";

/** Extrae los pasos con run: del workflow, por (job, nombre). */
function extractSteps(wfText) {
  const steps = new Map();
  let job = null;
  let name = null;
  const lines = wfText.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const jobMatch = line.match(/^ {2}([a-z]+):\s*$/);
    if (jobMatch) job = jobMatch[1];
    const nameMatch = line.match(/^\s+- name: (.+)$/);
    if (nameMatch) name = nameMatch[1].trim();
    const runBlock = line.match(/^(\s+)run: \|\s*$/);
    if (runBlock && job && name) {
      const indent = runBlock[1].length;
      const body = [];
      let bodyIndent = null;
      for (i++; i < lines.length; i++) {
        const l = lines[i];
        if (l.trim() === "") {
          body.push("");
          continue;
        }
        const lIndent = l.match(/^\s*/)[0].length;
        if (lIndent <= indent) {
          i--;
          break;
        }
        if (bodyIndent === null) bodyIndent = lIndent;
        body.push(l.slice(bodyIndent));
      }
      steps.set(
        `${job}\n${name}`,
        body
          .join("\n")
          .replaceAll("${{ steps.version.outputs.version }}", VERSION)
          .replaceAll("${{ needs.check.outputs.version }}", VERSION),
      );
      continue;
    }
    const runInline = line.match(/^\s+run: (.+)$/);
    if (runInline && job && name) {
      steps.set(`${job}\n${name}`, runInline[1]);
    }
  }
  return steps;
}

const GH_STUB = `#!/bin/bash
echo "gh $*" >> "$GH_LOG"
if [[ "$*" == *"-X DELETE"* ]]; then echo '{}'; exit 0; fi
expr="\${@: -1}"
endpoint=""
for a in "$@"; do case "$a" in repos/*) endpoint="$a" ;; esac; done
if [[ "$endpoint" == *"/git/ref/tags/"* ]]; then
  if [ "$SIM_TAG" = "none" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
  echo "{\\"object\\":{\\"sha\\":\\"$SIM_TAG_SHA\\",\\"type\\":\\"commit\\"}}" | jq -r "$expr"; exit 0
fi
if [[ "$endpoint" == *"/releases?per_page="* ]]; then
  jq -r "$expr" "$SIM_RELEASES_JSON"; exit 0
fi
if [[ "$endpoint" == *"/releases/tags/"* ]]; then
  if [ "$SIM_RELEASE" = "none" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
  jq -r "$expr" "$SIM_RELEASE_JSON"; exit 0
fi
echo "gh stub: llamada no prevista: $*" >&2; exit 9
`;

export function runWorkflowSims() {
  const results = [];
  const check = (name, cond, detail = "") =>
    results.push({ name, ok: Boolean(cond), detail: cond ? "" : detail });

  const wfPath = join(ROOT, ".github", "workflows", "build-apk.yml");
  if (!existsSync(wfPath)) {
    check("workflow de publicación existe", false, wfPath);
    return { results };
  }
  const wfText = readFileSync(wfPath, "utf8");
  const steps = extractSteps(wfText);

  function runStep(job, name, envExtra = {}, files = {}) {
    const script = steps.get(`${job}\n${name}`);
    if (!script) {
      return {
        status: 99,
        stdout: "",
        stderr: `paso no encontrado: ${job}/${name}`,
        summary: "",
        output: "",
        log: "",
      };
    }
    const td = mkdtempSync(join(tmpdir(), "hs-wf-sim-"));
    try {
      const bindir = join(td, "bin");
      const work = join(td, "work");
      mkdirSync(bindir);
      mkdirSync(work);
      writeFileSync(join(bindir, "gh"), GH_STUB);
      chmodSync(join(bindir, "gh"), 0o755);
      writeFileSync(join(bindir, "sleep"), "#!/bin/bash\nexit 0\n");
      chmodSync(join(bindir, "sleep"), 0o755);
      for (const [rel, content] of Object.entries(files)) {
        const f = join(work, rel);
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, content);
      }
      const releasesJson = join(td, "releases.json");
      const releaseJson = join(td, "release.json");
      const { _releases, _release, ...rest } = envExtra;
      writeFileSync(releasesJson, JSON.stringify(_releases ?? []));
      writeFileSync(releaseJson, JSON.stringify(_release ?? {}));
      const summary = join(td, "summary");
      const output = join(td, "output");
      const log = join(td, "gh.log");
      const env = {
        ...process.env,
        PATH: `${bindir}:${process.env.PATH}`,
        GITHUB_REPOSITORY: "pablo/home-stuff",
        GITHUB_SHA: "commit-actual",
        GITHUB_EVENT_NAME: "push",
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_OUTPUT: output,
        GH_LOG: log,
        GH_TOKEN: "x",
        SIM_TAG: "none",
        SIM_TAG_SHA: "commit-actual",
        SIM_RELEASE: "none",
        SIM_RELEASES_JSON: releasesJson,
        SIM_RELEASE_JSON: releaseJson,
        ...rest,
      };
      const proc = spawnSync("bash", ["-e", "-c", script], {
        cwd: work,
        env,
        encoding: "utf8",
        timeout: 30_000,
      });
      const status = proc.status ?? 1;
      const stdout = proc.stdout ?? "";
      const stderr = proc.stderr ?? "";
      const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
      return {
        status,
        stdout,
        stderr,
        summary: read(summary),
        output: read(output),
        log: read(log),
      };
    } finally {
      rmSync(td, { recursive: true, force: true });
    }
  }

  const rel = ({ id = 42, draft = false, state = "uploaded", size = 12345, assets = true } = {}) => ({
    id,
    draft,
    tag_name: `v${VERSION}`,
    assets: assets ? [{ name: "app-debug.apk", state, size }] : [],
  });
  const CHECK_GUARD = ["check", "Guard - no sustituir una versión ya publicada"];
  const REL_GUARD = ["release", "Guard - el tag sigue libre o incompleto de este commit"];
  const VERIFY = ["release", "Verificar que la APK subió entera"];

  // --- solo desde main ---
  let r = runStep("check", "Guard - publicar solo desde main", { GH_REF: "refs/heads/main" });
  check("solo main: main pasa", r.status === 0, r.stdout + r.stderr);
  r = runStep("check", "Guard - publicar solo desde main", { GH_REF: "refs/heads/otra" });
  check(
    "solo main: otra rama falla sin publicar",
    r.status !== 0 && r.stdout.includes("Solo se publica desde main"),
    r.stdout,
  );

  // --- versión ---
  r = runStep("check", "Read version from package.json", {}, {
    "package.json": `{"version":"${VERSION}"}`,
  });
  check("versión válida pasa", r.status === 0 && r.output.includes(`version=${VERSION}`), r.stderr);
  r = runStep("check", "Read version from package.json", {}, {
    "package.json": '{"version":"1.08.0"}',
  });
  check("versión 1.08.0 (cero a la izquierda) falla", r.status !== 0);

  // --- guarda check ---
  r = runStep(...CHECK_GUARD);
  check(
    "check: sin tag ni Release, se publica",
    r.status === 0 &&
      r.output.includes("already_published=false") &&
      r.output.includes("resume_incomplete=false"),
    r.stdout + r.stderr,
  );
  r = runStep(...CHECK_GUARD, { SIM_TAG: "si", _releases: [rel()] });
  check(
    "check: APK entera en push = ya publicada, verde con aviso, no se toca",
    r.status === 0 && r.output.includes("already_published=true") && !r.log.includes("DELETE"),
    r.stdout + r.log,
  );
  r = runStep(...CHECK_GUARD, {
    SIM_TAG: "si",
    _releases: [rel()],
    GITHUB_EVENT_NAME: "workflow_dispatch",
  });
  check("check: APK entera en manual = falla en voz alta", r.status !== 0);

  for (const [label, kw] of [
    ["asset a medias (state=starter)", { state: "starter" }],
    ["asset tamaño 0", { size: 0 }],
    ["sin asset", { assets: false }],
  ]) {
    r = runStep(...CHECK_GUARD, { SIM_TAG: "si", _releases: [rel(kw)] });
    check(
      `check: incompleta mismo commit (${label}) = reintento sin subir número`,
      r.status === 0 && r.output.includes("resume_incomplete=true"),
      r.stdout + r.stderr + r.output,
    );
    r = runStep(...CHECK_GUARD, {
      SIM_TAG: "si",
      SIM_TAG_SHA: "commit-viejo",
      _releases: [rel(kw)],
    });
    check(
      `check: incompleta otro commit (${label}) = falla, no toca nada`,
      r.status !== 0 && !r.log.includes("DELETE") && r.stdout.includes("Re-run failed jobs"),
      r.stdout + r.log,
    );
  }

  // --- borradores (decisión 12, 1.0.60): el listado los ve ---
  r = runStep(...CHECK_GUARD, { _releases: [rel({ draft: true })] });
  check(
    "check: borrador sin tag bloquea en voz alta, sin tocar nada",
    r.status !== 0 && r.stdout.includes("borrador") && !r.log.includes("DELETE"),
    r.stdout + r.stderr,
  );
  r = runStep(...CHECK_GUARD, { SIM_TAG: "si", _releases: [rel({ draft: true })] });
  check(
    "check: borrador con tag de este commit = incompleta reintentable",
    r.status === 0 && r.output.includes("resume_incomplete=true"),
    r.stdout + r.stderr + r.output,
  );
  r = runStep(...CHECK_GUARD, {
    SIM_TAG: "si",
    SIM_TAG_SHA: "commit-viejo",
    _releases: [rel({ draft: true })],
  });
  check(
    "check: borrador de otro commit bloquea, sin tocar nada",
    r.status !== 0 && !r.log.includes("DELETE"),
    r.stdout + r.log,
  );

  // --- guarda release ---
  r = runStep(...REL_GUARD);
  check("release: tag libre pasa sin borrar", r.status === 0 && !r.log.includes("DELETE"), r.stdout + r.stderr);
  r = runStep(...REL_GUARD, { SIM_TAG: "si", _releases: [rel()] });
  check(
    "release: APK entera = no se sustituye, sin borrar",
    r.status !== 0 && !r.log.includes("DELETE"),
    r.stdout + r.log,
  );
  for (const [label, kw, deletes] of [
    ["a medias", { state: "starter" }, 2],
    ["tamaño 0", { size: 0 }, 2],
    ["sin asset", { assets: false }, 2],
    ["borrador", { draft: true }, 2],
  ]) {
    r = runStep(...REL_GUARD, { SIM_TAG: "si", _releases: [rel(kw)] });
    check(
      `release: incompleta mismo commit (${label}) retira Release/borrador y tag`,
      r.status === 0 && (r.log.match(/DELETE/g) ?? []).length === deletes,
      r.stdout + r.stderr + r.log,
    );
    r = runStep(...REL_GUARD, {
      SIM_TAG: "si",
      SIM_TAG_SHA: "commit-viejo",
      _releases: [rel(kw)],
    });
    check(
      `release: incompleta otro commit (${label}) falla sin tocar`,
      r.status !== 0 && !r.log.includes("DELETE"),
      r.stdout + r.log,
    );
  }
  r = runStep(...REL_GUARD, { _releases: [rel({ draft: true })] });
  check(
    "release: borrador sin tag bloquea, sin borrarlo solo",
    r.status !== 0 && r.stderr.includes("borrador") && !r.log.includes("DELETE"),
    r.stdout + r.stderr + r.log,
  );
  r = runStep(...REL_GUARD, {
    SIM_TAG: "si",
    _releases: [rel({ id: 41, state: "starter" }), rel({ id: 42, draft: true })],
  });
  check(
    "release: incompleta + borrador mismo commit retira los tres (2 Releases y tag)",
    r.status === 0 && (r.log.match(/DELETE/g) ?? []).length === 3,
    r.stdout + r.stderr + r.log,
  );

  // --- verificación tras crear la Release: tamaño EXACTO ---
  const apk = Buffer.alloc(12345, 7);
  r = runStep(...VERIFY, { SIM_RELEASE: "si", _release: rel() }, { "app-debug.apk": apk });
  check(
    "verificar: APK entera con tamaño exacto pasa",
    r.status === 0 && r.stdout.includes("tamaño exacto"),
    r.stdout + r.stderr,
  );
  for (const [label, kw] of [
    ["tamaño 0", { size: 0 }],
    ["tamaño distinto (truncada/equivocada)", { size: 12344 }],
    ["tamaño mayor que la construida", { size: 99999 }],
    ["a medias", { state: "starter" }],
    ["borrador", { draft: true }],
  ]) {
    r = runStep(...VERIFY, { SIM_RELEASE: "si", _release: rel(kw) }, { "app-debug.apk": apk });
    check(`verificar: ${label} no se da por publicada`, r.status !== 0, r.stdout);
  }
  r = runStep(...VERIFY, { SIM_RELEASE: "si", _release: rel() });
  check("verificar: sin APK construida en el job falla", r.status !== 0, r.stdout);

  // --- resúmenes de fallo (decisión 12, 1.0.59) ---
  r = runStep("release", "Si la Release falla, cómo reintentar");
  check(
    "resumen Release: Re-run en la misma ejecución y no relanzar si main avanzó",
    r.summary.includes("Re-run failed jobs en ESTA misma ejecución") &&
      r.summary.includes("si ya hubo cambios (main avanzó"),
    r.summary,
  );
  r = runStep("pages", "Si la web falla, cómo reintentar");
  check(
    "resumen Pages: Re-run en la misma ejecución, sin subir número",
    r.summary.includes("Re-run failed jobs en ESTA misma ejecución") &&
      r.summary.includes("No subas el número"),
    r.summary,
  );

  // --- versionCode ---
  r = runStep("build", "Set versionCode and versionName from package.json", {}, {
    "android/app/build.gradle": 'versionCode 1\nversionName "1.0"\n',
  });
  check(
    `versionCode ${VERSION} -> 10203 y versionName verificados`,
    r.status === 0 &&
      r.stdout.includes("versionCode 10203") &&
      r.stdout.includes(`versionName "${VERSION}"`),
    r.stdout + r.stderr,
  );

  // --- estructura: juntas o ninguna, commit exacto, pins, borradores ---
  check(
    "estructura: pages necesita build y release necesita pages",
    /pages:\s*\n\s*needs: \[check, build\]/.test(wfText) &&
      /release:\s*\n\s*needs: \[check, pages\]/.test(wfText),
  );
  check(
    "estructura: Release al commit exacto (target_commitish=github.sha)",
    wfText.includes("target_commitish: ${{ github.sha }}"),
  );
  const uses = [...wfText.matchAll(/^\s*-?\s*uses:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  check(
    `estructura: ${uses.length} uses fijados por versión exacta`,
    uses.length > 0 && uses.every((u) => /@v\d+\.\d+\.\d+$/.test(u)),
    uses.join(", "),
  );
  check(
    "estructura: borradores por listado de Releases y tamaño exacto al verificar",
    (wfText.match(/releases\?per_page=100/g) ?? []).length >= 2 &&
      wfText.includes('APK_SIZE" -eq "$EXPECTED_SIZE"'),
  );

  return { results };
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { results } = runWorkflowSims();
  let fails = 0;
  for (const r of results) {
    console.log(`${r.ok ? "OK" : "FALLO"} ${r.name}${r.ok ? "" : ` — ${r.detail}`}`);
    if (!r.ok) fails++;
  }
  console.log(`\n${fails ? `${fails} FALLOS` : "TODO OK"} (${results.length} simulaciones)`);
  process.exit(fails ? 1 : 0);
}
