// Alarma de contrato cliente↔servidor (alto A1 + decisión 19, 1.0.57;
// alto 5 + decisión 15, 1.0.58: comparar DE VERDAD con el servidor).
//
// Antes (1.0.57) la alarma solo miraba una lista fija de claves: mutar
// un límite en una copia del servidor (nameField max(200) -> max(50))
// pasaba en verde. Ahora, además de lo de antes, compara los «planos»
// generados con el servidor real de tres maneras que se refuerzan:
//
//  1. Digest: el sha256[:12] del encabezado de client/src/contract.ts
//     tiene que ser el del actions.ts del servidor real. Cualquier
//     cambio en el servidor (límite, tipo, acción que entra o sale —
//     p. ej. quitar las acciones de IA) cambia el digest y la alarma
//     falla hasta regenerar el contrato.
//  2. Regeneración en temporal: se copian los generadores del cliente
//     (scripts/generate-contract.py y generate-fields.ts) a un
//     temporal, se regeneran contract.ts (desde el servidor real) y
//     fields.ts (desde ese contract regenerado) SIN tocar el cliente,
//     y se comparan con los commiteados (solo se ignora la fecha del
//     encabezado). Si difieren, falla: hay que regenerar de verdad.
//  3. Conjuntos de acciones iguales: servidor real = contract.ts =
//     fields.ts, y toda acción llamada por el cliente (api.<acción>)
//     existe en el servidor real.
//
// Y el marcador sin sustituir (medio 3 del code review 1.0.57): si
// CONTRACT_VERSION sigue en contract.ts, no puede llevar «{digest}» ni
// otro marcador, su sufijo tiene que ser el digest real y su prefijo la
// versión de package.json. Si la constante se borra a propósito, la
// alarma lo anota y no falla por eso.
//
// Cómo regenerar cuando la alarma falle (en este orden):
//   1. Subir la versión en home-stuff-apk/package.json (+ lockfile).
//   2. python3 client/scripts/generate-contract.py \
//        [ruta/actions.ts del servidor real]   (desde el artefacto)
//   3. bun run client/scripts/generate-fields.ts
//   4. HS_REQUIRE_SOURCES=1 node tests/run.mjs   (en home-stuff-apk)
//
// Solo lectura de ambas fuentes; sin red. La regeneración escribe solo
// en un temporal que se borra al terminar. En CI (GitHub) este repo va
// solo, sin el cliente ni el servidor al lado: run.mjs avisa (también
// en el resumen del job) y salta esta parte allí; en local, antes de
// publicar, corre de verdad. Con HS_REQUIRE_SOURCES=1 la ausencia de
// fuentes es fallo, no aviso.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REGEN_HOW =
  "regenera los planos: sube la versión en package.json si toca, " +
  "luego `python3 client/scripts/generate-contract.py` y " +
  "`bun run client/scripts/generate-fields.ts` (desde el artefacto), " +
  "y repite la suite";

export function contractSources(overrides = {}) {
  const clientSrc =
    overrides.clientSrc ||
    process.env.HOME_STUFF_CLIENT_SRC?.trim() ||
    join(ROOT, "..", "ts-spaces", "home-stuff", "client", "src");
  const serverActions =
    overrides.serverActions ||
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

/** Acciones declaradas en el contract.ts generado (BaseActions). */
function contractActionNames(contractText) {
  const start = contractText.indexOf("const BaseActions = {");
  if (start < 0) return null;
  const body = contractText.slice(start);
  return new Set(
    [...body.matchAll(/^ {2}([A-Za-z][A-Za-z0-9]*): \{ request:/gm)].map((m) => m[1]),
  );
}

/** Acciones declaradas en fields.ts (claves del JSON de FIELDS). */
function fieldsActionNames(fieldsText) {
  const m = fieldsText.match(/export const FIELDS = (\{[\s\S]*\}) as unknown as/);
  if (!m) return null;
  try {
    return new Set(Object.keys(JSON.parse(m[1])));
  } catch {
    return null;
  }
}

function diffSets(label, a, b, errors) {
  const onlyA = [...a].filter((x) => !b.has(x)).sort();
  const onlyB = [...b].filter((x) => !a.has(x)).sort();
  if (onlyA.length || onlyB.length) {
    errors.push(
      `${label}: las acciones no coinciden` +
        (onlyA.length ? `; solo en el primero: ${onlyA.join(", ")}` : "") +
        (onlyB.length ? `; solo en el segundo: ${onlyB.join(", ")}` : "") +
        ` — ${REGEN_HOW}`,
    );
  }
}

/** Primera línea distinta entre dos textos (para decir dónde difieren). */
function firstDiffLine(a, b) {
  const la = a.split("\n");
  const lb = b.split("\n");
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] !== lb[i]) {
      const clip = (s) => (s == null ? "(sin línea)" : s.trim().slice(0, 120));
      return `línea ${i + 1}: commiteado «${clip(la[i])}» / regenerado «${clip(lb[i])}»`;
    }
  }
  return "sin diferencia de líneas (¿salto final?)";
}

/**
 * Al comparar la regeneración se ignoran la fecha del encabezado, el
 * digest del encabezado, la versión del encabezado («para X.Y.Z») y
 * el valor de CONTRACT_VERSION: esos ya
 * se comprueban aparte con su propio error, y así la primera línea
 * distinta que se enseña es la del esquema que cambió de verdad.
 */
function normalizeGenerated(text) {
  return text
    .replace(/generado \d{4}-\d{2}-\d{2}/g, "generado <fecha>")
    .replace(/sha256\[:12\]=[0-9a-f]{12}/g, "sha256[:12]=<digest>")
    .replace(/para \d+\.\d+\.\d+/g, "para <versión>")
    .replace(/CONTRACT_VERSION = "[^"]*"/g, 'CONTRACT_VERSION = "<versión-digest>"');
}

/**
 * Regenera contract.ts y fields.ts en un temporal desde el servidor
 * real y los compara con los del cliente. No toca el cliente: los
 * generadores se copian a la estructura temporal que ellos esperan
 * (client/scripts -> client/src) y escriben ahí dentro.
 */
function checkRegeneration({ clientSrc, serverActions, appVersion, nodeModulesDir }, errors, notes) {
  const scriptsDir = join(clientSrc, "..", "scripts");
  const contractGen = join(scriptsDir, "generate-contract.py");
  const fieldsGen = join(scriptsDir, "generate-fields.ts");
  const committedContract = join(clientSrc, "contract.ts");
  const committedFields = join(clientSrc, "fields.ts");
  for (const [path, label] of [
    [contractGen, "client/scripts/generate-contract.py"],
    [fieldsGen, "client/scripts/generate-fields.ts"],
    [committedContract, "client/src/contract.ts"],
    [committedFields, "client/src/fields.ts"],
  ]) {
    if (!existsSync(path)) {
      errors.push(`no existe ${label}; sin él la alarma no puede comparar los planos con el servidor`);
      return;
    }
  }

  const tmp = mkdtempSync(join(tmpdir(), "hs-contract-"));
  try {
    const tmpClient = join(tmp, "client");
    mkdirSync(join(tmpClient, "scripts"), { recursive: true });
    mkdirSync(join(tmpClient, "src"), { recursive: true });
    copyFileSync(contractGen, join(tmpClient, "scripts", "generate-contract.py"));
    copyFileSync(fieldsGen, join(tmpClient, "scripts", "generate-fields.ts"));
    // Por si el generador toma la versión de un package.json cercano:
    // el de este repo, en las rutas plausibles del temporal.
    const pkg = join(ROOT, "package.json");
    if (existsSync(pkg)) {
      copyFileSync(pkg, join(tmp, "package.json"));
      copyFileSync(pkg, join(tmpClient, "package.json"));
    }
    const env = {
      ...process.env,
      BUILD_VERSION: appVersion,
      CONTRACT_VERSION: appVersion,
      HS_APP_VERSION: appVersion,
    };

    // 1) contract.ts desde el servidor real.
    try {
      execFileSync(
        "python3",
        [join(tmpClient, "scripts", "generate-contract.py"), serverActions, appVersion],
        { cwd: tmp, env, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (e) {
      errors.push(
        `regenerar contract.ts desde el servidor real ha fallado (${String(e.stderr || e.message).trim().slice(-300)}); ` +
          `revisa el generador y el servidor antes de publicar`,
      );
      return;
    }
    const regeneratedContractPath = join(tmpClient, "src", "contract.ts");
    if (!existsSync(regeneratedContractPath)) {
      errors.push("el generador de contrato no ha escrito client/src/contract.ts en el temporal; la alarma no puede comparar");
      return;
    }
    const committed = readFileSync(committedContract, "utf8");
    const regenerated = readFileSync(regeneratedContractPath, "utf8");
    if (normalizeGenerated(committed) !== normalizeGenerated(regenerated)) {
      errors.push(
        `contract.ts NO coincide con regenerarlo desde el servidor real ` +
          `(${firstDiffLine(normalizeGenerated(committed), normalizeGenerated(regenerated))}); ${REGEN_HOW}`,
      );
    } else {
      notes.push("contract.ts = regenerado desde el servidor real");
    }

    // 2) fields.ts desde el contract REGENERADO (no desde el commiteado:
    // así un fields viejo también se caza aunque el contract esté bien).
    const candidates = [
      nodeModulesDir,
      join(clientSrc, "..", "..", "node_modules"),
      join(clientSrc, "..", "node_modules"),
      join(ROOT, "node_modules"),
    ].filter(Boolean);
    const withZod = candidates.find((d) => existsSync(join(d, "zod")));
    if (!withZod) {
      errors.push(
        "no encuentro node_modules con zod para regenerar fields.ts en el temporal; " +
          "la alarma no puede comparar fields.ts con el servidor (instala las dependencias del artefacto)",
      );
      return;
    }
    symlinkSync(withZod, join(tmp, "node_modules"), "dir");
    symlinkSync(withZod, join(tmpClient, "node_modules"), "dir");
    try {
      execFileSync("bun", ["run", join(tmpClient, "scripts", "generate-fields.ts")], {
        cwd: tmp,
        env,
        encoding: "utf8",
        timeout: 60_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      errors.push(
        `regenerar fields.ts ha fallado (${String(e.stderr || e.message).trim().slice(-300)}); ` +
          `revisa el generador antes de publicar`,
      );
      return;
    }
    const regeneratedFieldsPath = join(tmpClient, "src", "fields.ts");
    if (!existsSync(regeneratedFieldsPath)) {
      errors.push("el generador de fields no ha escrito client/src/fields.ts en el temporal; la alarma no puede comparar");
      return;
    }
    const committedF = readFileSync(committedFields, "utf8");
    const regeneratedF = readFileSync(regeneratedFieldsPath, "utf8");
    if (normalizeGenerated(committedF) !== normalizeGenerated(regeneratedF)) {
      errors.push(
        `fields.ts NO coincide con regenerarlo desde el contrato del servidor real ` +
          `(${firstDiffLine(normalizeGenerated(committedF), normalizeGenerated(regeneratedF))}); ${REGEN_HOW}`,
      );
    } else {
      notes.push("fields.ts = regenerado desde el contrato del servidor real");
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function checkContract(overrides = {}) {
  const { clientSrc, serverActions, present } = contractSources(overrides);
  if (!present) return { skipped: true, errors: [], notes: [] };

  const errors = [];
  const notes = [];
  const serverText = readFileSync(serverActions, "utf8");
  const blocks = serverActionBlocks(serverText);
  const clientFiles = readTree(clientSrc, [".ts", ".tsx"]);
  const clientText = clientFiles.map((f) => f.text).join("\n");
  const appVersion =
    overrides.appVersion ||
    JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;

  if (blocks.size === 0) {
    errors.push(`no se han encontrado acciones en el servidor real (${serverActions})`);
    return { skipped: false, errors, notes };
  }
  notes.push(`servidor real: ${blocks.size} acciones`);

  // 1) Acciones llamadas por el cliente (api.<nombre>) ⊆ servidor real.
  //    Si el servidor quita una acción (p. ej. las de IA, decisión 11)
  //    y el cliente la sigue llamando, esto falla con su nombre.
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

  // 3) Comparación de verdad con el servidor (alto 5, decisión 15):
  //    digest del encabezado, marcador CONTRACT_VERSION, conjuntos de
  //    acciones y regeneración en temporal comparada.
  const digest = createHash("sha256").update(serverText).digest("hex").slice(0, 12);
  notes.push(`digest del servidor real: ${digest}`);
  const contractPath = join(clientSrc, "contract.ts");
  const fieldsPath = join(clientSrc, "fields.ts");
  const contractText = existsSync(contractPath) ? readFileSync(contractPath, "utf8") : "";
  const fieldsText = existsSync(fieldsPath) ? readFileSync(fieldsPath, "utf8") : "";
  if (!contractText) {
    errors.push("no existe client/src/contract.ts; los planos del cliente no salen del servidor real");
  } else {
    const headerDigest = contractText.slice(0, 2000).match(/sha256\[:12\]=([0-9a-f]{12})/)?.[1];
    if (!headerDigest) {
      errors.push(
        `contract.ts no lleva el digest del servidor en el encabezado (sha256[:12]=…); ${REGEN_HOW}`,
      );
    } else if (headerDigest !== digest) {
      errors.push(
        `el contrato es de otro servidor: contract.ts dice sha256[:12]=${headerDigest} ` +
          `y el servidor real es ${digest}; ${REGEN_HOW}`,
      );
    }
    const cv = contractText.match(/CONTRACT_VERSION\s*=\s*"([^"]*)"/)?.[1];
    if (cv == null) {
      notes.push("sin CONTRACT_VERSION en contract.ts (constante borrada a propósito)");
    } else if (/[{}]/.test(cv)) {
      errors.push(
        `CONTRACT_VERSION lleva el marcador sin sustituir («${cv}»); el generador debe interpolar ` +
          `el digest real («${appVersion}-${digest}») o borrar la constante`,
      );
    } else if (cv !== `${appVersion}-${digest}`) {
      errors.push(
        `CONTRACT_VERSION es «${cv}» y debería ser «${appVersion}-${digest}» ` +
          `(versión de package.json + digest del servidor real); ${REGEN_HOW}`,
      );
    }
    const contractNames = contractActionNames(contractText);
    if (!contractNames || contractNames.size === 0) {
      errors.push("no se han encontrado acciones en contract.ts (BaseActions); la alarma no puede comparar");
    } else {
      notes.push(`contract.ts: ${contractNames.size} acciones`);
      diffSets("servidor real contra contract.ts", new Set(blocks.keys()), contractNames, errors);
      if (fieldsText) {
        const fieldsNames = fieldsActionNames(fieldsText);
        if (!fieldsNames || fieldsNames.size === 0) {
          errors.push("no se han podido leer las acciones de fields.ts (FIELDS); la alarma no puede comparar");
        } else {
          notes.push(`fields.ts: ${fieldsNames.size} acciones`);
          diffSets("contract.ts contra fields.ts", contractNames, fieldsNames, errors);
        }
      }
    }
    if (overrides.regenerate !== false) {
      checkRegeneration(
        { clientSrc, serverActions, appVersion, nodeModulesDir: overrides.nodeModulesDir },
        errors,
        notes,
      );
    }
  }

  // 4) Claves sensibles en el servidor real (y uso en el cliente).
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
