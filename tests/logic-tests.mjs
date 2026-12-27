// Suite fija de lógica del cliente (decisión 23 de Pablo, 1.0.57).
//
// Importa la lógica REAL del cliente (client/src/lib.ts y
// client/src/lib/recipeImport.ts) empaquetándola con esbuild (ya es
// devDependency de este repo) y sustituyendo solo «./api» por un stub
// vacío: lib.ts lo importa por los tipos y no lo usa en la lógica pura.
// Sin DOM, sin red, sin producción. Si un módulo futuro del cliente no
// se puede importar así en Node, esbuild fallará aquí con el motivo y
// habrá que cubrir lo que sí se pueda (documentarlo en el informe).
//
// En CI este repo va sin el cliente al lado: run.mjs avisa y salta esta
// parte allí; en local corre antes de publicar. Los casos son los que
// cazan las regresiones que Pablo reporta: nombres sin duplicar, salsa
// yogur propia, alternativas, cantidades sumadas por comensal, unidades
// y puentes, importador y orden de Inventario.

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { contractSources } from "./contract-check.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

async function loadClientLogic(clientSrc) {
  const esbuildPath = join(ROOT, "node_modules", "esbuild", "lib", "main.js");
  if (!existsSync(esbuildPath)) {
    throw new Error("falta esbuild en node_modules (npm ci) para importar la lógica del cliente");
  }
  const esbuild = await import(pathToFileURL(esbuildPath).href);
  const tmp = mkdtempSync(join(tmpdir(), "hs-logic-"));
  try {
    const stub = join(tmp, "api-stub.mjs");
    writeFileSync(stub, "export const api = {};\n");
    const sdkStub = join(tmp, "sdk-stub.mjs");
    writeFileSync(sdkStub, "export const spaceQueryClient = { getQueryCache: () => ({ getAll: () => [] }), setQueryData: () => {} };\n");
    await esbuild.build({
      entryPoints: [join(clientSrc, "lib.ts"), join(clientSrc, "lib", "recipeImport.ts"), join(clientSrc, "lib", "deletedState.ts")],
      bundle: true,
      format: "esm",
      platform: "node",
      outdir: tmp,
      logLevel: "silent",
      plugins: [
        {
          name: "hs-api-stub",
          setup(build) {
            build.onResolve({ filter: /^\.\/api$/ }, () => ({ path: stub }));
            build.onResolve({ filter: /^@hatch\/space-sdk\/client$/ }, () => ({ path: sdkStub }));
          },
        },
      ],
    });
    const lib = await import(pathToFileURL(join(tmp, "lib.js")).href);
    const importer = await import(pathToFileURL(join(tmp, "lib", "recipeImport.js")).href);
    const deleted = await import(pathToFileURL(join(tmp, "lib", "deletedState.js")).href);
    return { lib, importer, deleted };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const product = (over = {}) => ({
  id: 1, name: "Producto", brand: null, unit: "g", packageUnit: "g",
  packageQuantity: 1000, currentQuantity: 1000, lowThreshold: 20,
  lowStockMode: "percent", lowStockAmount: null, typicalDurationDays: null,
  createdAt: "2026-01-01T00:00:00Z", ...over,
});
const member = (id, name) => ({ id, name });
const ingredient = (over = {}) => ({
  id: 1, name: "Ingrediente", baseQuantity: 100, unit: "g",
  productId: null, alternatives: [], selectedAlternative: 0, ...over,
});
const state = (over = {}) => ({
  members: [member(1, "Pablo"), member(2, "Rocío")],
  products: [], portions: [], shoppingItems: [], ...over,
});
const recipe = (ingredients) => ({ id: 1, name: "Receta", ingredients });

export async function runLogicTests() {
  const { clientSrc, present } = contractSources();
  if (!present) return { skipped: true, results: [] };
  const { lib, importer, deleted } = await loadClientLogic(clientSrc);
  const results = [];
  const t = (name, fn) => {
    try {
      const detail = fn();
      results.push({ name, ok: detail === true, detail: detail === true ? "" : String(detail) });
    } catch (e) {
      results.push({ name, ok: false, detail: `excepción: ${e.message}` });
    }
  };
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b) || `${JSON.stringify(a)} !== ${JSON.stringify(b)}`;

  // --- Nombres sin duplicar (regla general de Pablo) ---
  t("nombres: «ke fi r» = «Kefir» (espacios internos)", () =>
    eq(lib.normalizeIngredientName("ke fi r"), lib.normalizeIngredientName("Kefir")));
  t("nombres: acentos y mayúsculas («JAMÓN» = «jamon»)", () =>
    eq(lib.normalizeIngredientName("JAMÓN"), lib.normalizeIngredientName("jamon")));
  t("nombres: paréntesis de cantidad no distingue («Ñoquis (200 gr de ñoquis)» = «Ñoquis»)", () =>
    eq(lib.normalizeIngredientName("Ñoquis (200 gr de ñoquis)"), lib.normalizeIngredientName("Ñoquis")));
  t("nombres: nota que distingue sí distingue («Yogur (griego, light)» ≠ «Yogur»)", () =>
    lib.normalizeIngredientName("Yogur (griego, light)") !== lib.normalizeIngredientName("Yogur") || "se fusionaron");
  t("nombres: salsa yogur es propia, no yogur griego light", () =>
    (lib.normalizeIngredientName("salsa yogurt:") === "salsayogur" &&
      lib.normalizeIngredientName("Salsa yogur") !== lib.normalizeIngredientName("Yogur griego light")) || "salsa yogur fusionada");
  t("nombres: avena registrada se vincula sola (único producto)", () => {
    const avena = product({ id: 7, name: "Avena de sabor" });
    return eq(lib.uniqueProductByIngredientName(state({ products: [avena] }), "avena  de sabor")?.id, 7);
  });
  t("nombres 1.0.63: pescado con ejemplos vincula a «Pescado blanco» (caso Pablo)", () => {
    const pescado = product({ id: 21, name: "Pescado blanco", currentQuantity: 950 });
    return eq(lib.uniqueProductByIngredientName(state({ products: [pescado] }), "Pescado blanco (merluza,bacalao,Rosada,rape,tilapia…)")?.id, 21);
  });
  t("nombres 1.0.63: nota que distingue no vincula al base", () =>
    eq(lib.uniqueProductByIngredientName(state({ products: [product({ id: 22, name: "Pescado blanco" })] }), "Pescado blanco (congelado)"), null));
  t("nombres 1.0.63: «ke fi r» vincula a Kefir, no a yogur", () => {
    const st = state({ products: [product({ id: 23, name: "Kefir" }), product({ id: 24, name: "Yogur griego light" })] });
    return eq(lib.uniqueProductByIngredientName(st, "ke fi r")?.id, 23);
  });
  t("nombres: dos productos con el mismo nombre no se adivinan", () =>
    eq(lib.uniqueProductByIngredientName(
      state({ products: [product({ id: 1, name: "Leche" }), product({ id: 2, name: "Leche" })] }), "Leche"), null));
  t("compra: «Ke fi r» y «Kefir» una sola entrada, cantidades sumadas", () => {
    const s = state({ shoppingItems: [
      { id: 1, productId: null, freeName: "Ke fi r", quantity: 500, unit: "g", note: null, origin: null, isNewProduct: false, createdAt: "2026-01-01" },
      { id: 2, productId: null, freeName: "Kefir", quantity: 1, unit: "kg", note: null, origin: null, isNewProduct: false, createdAt: "2026-01-02" },
    ]});
    const groups = lib.groupShoppingItems(s);
    return groups.length === 1 && groups[0].parts[0].quantity === 1500
      ? true : JSON.stringify(groups.map((g) => [g.name, g.parts]));
  });
  t("compra: fila libre de avena registrada entra vinculada, no «pendiente»", () => {
    const avena = product({ id: 7, name: "Avena de sabor" });
    const s = state({ products: [avena], shoppingItems: [
      { id: 1, productId: null, freeName: "Avena de sabor", quantity: 40, unit: "g", note: null, origin: null, isNewProduct: false, createdAt: "2026-01-01" },
    ]});
    const groups = lib.groupShoppingItems(s);
    return eq(groups[0]?.product?.id, 7);
  });
  t("compra mixta: 250 ml + 2 unidades quedan como dos partes, ninguna se pierde", () =>
    eq(lib.sumQuantityParts([{ quantity: 250, unit: "ml" }, { quantity: 2, unit: "unidades" }]),
       [{ quantity: 250, unit: "ml" }, { quantity: 2, unit: "unidades" }]));
  t("compra: 1 kg + 500 g = 1,5 kg en la primera unidad", () =>
    eq(lib.sumQuantityParts([{ quantity: 1, unit: "kg" }, { quantity: 500, unit: "g" }]),
       [{ quantity: 1.5, unit: "kg" }]));

  // --- recipeNeeds: suma por comensal, 0, alternativas ---
  t("recipeNeeds: suma cantidades personales, no multiplica (80 + 120 = 200)", () => {
    const arroz = product({ id: 1, name: "Arroz", currentQuantity: 1000 });
    const s = state({ products: [arroz], portions: [
      { recipeIngredientId: 1, memberId: 1, quantity: 80 },
      { recipeIngredientId: 1, memberId: 2, quantity: 120 },
    ]});
    const needs = lib.recipeNeeds(s, recipe([ingredient({ name: "Arroz", productId: 1 })]), [1, 2]);
    return eq(needs[0].needed, 200);
  });
  t("recipeNeeds: sin comensales enseña la base para 1, nunca 0", () => {
    const needs = lib.recipeNeeds(state(), recipe([ingredient({ name: "Arroz", baseQuantity: 90 })]), []);
    return eq(needs[0].needed, 90);
  });
  t("recipeNeeds: todos ponen 0 = nadie come, no se pide comprar", () => {
    const s = state({ portions: [
      { recipeIngredientId: 1, memberId: 1, quantity: 0 },
      { recipeIngredientId: 1, memberId: 2, quantity: 0 },
    ]});
    const needs = lib.recipeNeeds(s, recipe([ingredient({ name: "Arroz" })]), [1, 2]);
    return needs[0].needed === 0 && needs[0].nobodyEats === true && needs[0].status === "ok"
      ? true : JSON.stringify(needs[0]);
  });
  t("recipeNeeds: alternativa elegida manda (ñoquis, no la patata vinculada)", () => {
    const patata = product({ id: 1, name: "Patata", currentQuantity: 5000 });
    const noquis = product({ id: 2, name: "Ñoquis", currentQuantity: 100 });
    const ing = ingredient({ name: "Patata", productId: 1, selectedAlternative: 1, alternatives: [
      { name: "Patata", quantity: 200, unit: "g" },
      { name: "Ñoquis", quantity: 150, unit: "g" },
    ]});
    const needs = lib.recipeNeeds(state({ products: [patata, noquis] }), recipe([ing]), [1]);
    return needs[0].product?.id === 2 && needs[0].needed === 150
      ? true : `producto=${needs[0].product?.name} needed=${needs[0].needed}`;
  });
  t("recipeNeeds: «Yogur o Salsa yogur» eligiendo salsa usa salsa yogur, no yogur (alto 1)", () => {
    const yogur = product({ id: 1, name: "Yogur", currentQuantity: 5000 });
    const salsa = product({ id: 2, name: "Salsa yogur", currentQuantity: 60 });
    const ing = ingredient({ name: "Yogur", productId: 1, selectedAlternative: 1, alternatives: [
      { name: "Yogur", quantity: 100, unit: "g" },
      { name: "Salsa yogur", quantity: 50, unit: "g" },
    ]});
    const needs = lib.recipeNeeds(state({ products: [yogur, salsa] }), recipe([ing]), [1]);
    return needs[0].product?.id === 2
      ? true : `usó ${needs[0].product?.name ?? "ninguno"} en vez de Salsa yogur`;
  });
  t("recipeNeeds: «Patata o Patata dulce» eligiendo la dulce usa la dulce (alto 1)", () => {
    const patata = product({ id: 1, name: "Patata", currentQuantity: 5000 });
    const dulce = product({ id: 2, name: "Patata dulce", currentQuantity: 300 });
    const ing = ingredient({ name: "Patata", productId: 1, selectedAlternative: 1, alternatives: [
      { name: "Patata", quantity: 200, unit: "g" },
      { name: "Patata dulce", quantity: 180, unit: "g" },
    ]});
    const needs = lib.recipeNeeds(state({ products: [patata, dulce] }), recipe([ing]), [1]);
    return needs[0].product?.id === 2
      ? true : `usó ${needs[0].product?.name ?? "ninguno"} en vez de Patata dulce`;
  });
  t("recipeNeeds: mismo producto dos veces compara la suma (100+100 contra 150)", () => {
    const yogur = product({ id: 1, name: "Yogur", currentQuantity: 150 });
    const ings = [
      ingredient({ id: 1, name: "Yogur", productId: 1, baseQuantity: 100 }),
      ingredient({ id: 2, name: "Yogur", productId: 1, baseQuantity: 100 }),
    ];
    const needs = lib.recipeNeeds(state({ products: [yogur] }), recipe(ings), [1]);
    const missing = needs.reduce((s, n) => s + n.missingQty, 0);
    return needs.every((n) => n.status === "partial") && Math.abs(missing - 50) < 1e-9
      ? true : JSON.stringify(needs.map((n) => [n.status, n.missingQty]));
  });
  t("recipeNeeds: unidad incomparable se enseña, no desaparece", () => {
    const huevos = product({ id: 1, name: "Huevos", unit: "unidades", packageUnit: "unidades", packageQuantity: 12, currentQuantity: 6 });
    const needs = lib.recipeNeeds(state({ products: [huevos] }),
      recipe([ingredient({ name: "Huevos", productId: 1, baseQuantity: 100, unit: "g" })]), [1]);
    return eq(needs[0].status, "incomparable");
  });
  t("recipeNeeds: sin registrar queda visible como unregistered con su cantidad", () => {
    const needs = lib.recipeNeeds(state(), recipe([ingredient({ name: "Salsa yogur", baseQuantity: 50 })]), [1]);
    return needs[0].status === "unregistered" && needs[0].needed === 50
      ? true : JSON.stringify(needs[0]);
  });

  // --- Unidades y puentes ---
  t("unidades: 1 kg = 1000 g, 500 g = 0,5 kg", () =>
    lib.convertQty(1, "kg", "g") === 1000 && lib.convertQty(500, "g", "kg") === 0.5 || "conversión peso mal");
  t("unidades: 25 cl = 250 ml, 2 l = 2000 ml", () =>
    lib.convertQty(25, "cl", "ml") === 250 && lib.convertQty(2, "l", "ml") === 2000 || "conversión volumen mal");
  t("unidades: 2 dl = 200 ml (el importador produce dl)", () =>
    eq(lib.convertQty(2, "dl", "ml"), 200));
  t("unidades: g contra unidades no convierte (null, no inventa)", () =>
    eq(lib.convertQty(100, "g", "unidades"), null));
  t("puente pavo: 45 g = 0,5 unidades y 3 unidades = 270 g (envase 90 g)", () => {
    const pavo = product({ name: "Pavo", unit: "unidades", packageUnit: "g", packageQuantity: 90, currentQuantity: 3 });
    return lib.convertForProduct(45, "g", "unidades", pavo) === 0.5 &&
      lib.convertForProduct(3, "unidades", "g", pavo) === 270 || "puente mal";
  });
  t("porcentaje real con más de un envase: 1500 g de envase 1000 = 150 %", () =>
    eq(lib.stockPct(product({ currentQuantity: 1500, packageQuantity: 1000 })), 150));
  t("porcentaje con puente: 3 unidades de 90 g con envase 90 g = 300 %", () =>
    eq(lib.stockPct(product({ unit: "unidades", packageUnit: "g", packageQuantity: 90, currentQuantity: 3 })), 300));

  // --- Importador ---
  const diet = (lines) => importer.extractRecipes(`COMIDA 1\nOPCIÓN 1\n${lines}\n`)[0]?.ingredients ?? [];
  t("importador: «200g de arroz» pegado = 200 g de Arroz", () => {
    const [i] = diet("- 200g de arroz");
    return i?.quantity === 200 && i?.unit === "g" && i?.name === "Arroz" ? true : JSON.stringify(i);
  });
  t("importador: «2 dl de leche» se normaliza a 200 ml (M-07)", () => {
    const [i] = diet("- 2 dl de leche");
    return i?.quantity === 200 && i?.unit === "ml" ? true : JSON.stringify(i);
  });
  t("importador: nota entre paréntesis que distingue se conserva en el nombre", () => {
    const [i] = diet("- 100 gr de yogur (griego, light)");
    return eq(i?.name, "Yogur (griego, light)");
  });
  t("importador: salsa yogur entra como ingrediente propio", () => {
    const ings = diet("- 100 gr de yogur griego light\n- 50 gr de salsa yogur");
    return eq(ings.map((i) => i.name), ["Yogur griego light", "Salsa yogur"]);
  });
  t("importador: alternativas «patata o ñoquis» se separan con sus cantidades", () => {
    const [i] = diet("- 200 gr de patata o 150 gr de ñoquis");
    return eq(i?.alternatives?.map((a) => [a.name, a.quantity]), [["Patata", 200], ["Ñoquis", 150]]);
  });
  t("importador: «10 huevos» sin unidad se marca unitAssumed, no se inventa en silencio", () => {
    const [i] = diet("- 10 huevos");
    return i?.quantity === 10 && i?.unitAssumed === true ? true : JSON.stringify(i);
  });

  // --- Orden de Inventario con unidades ---
  t("orden cantidad: 2 l (2000 ml) antes que 900 ml y que 1 kg (1000 g)", () => {
    const list = [
      product({ id: 1, name: "Leche", unit: "ml", packageUnit: "ml", currentQuantity: 900 }),
      product({ id: 2, name: "Agua", unit: "l", packageUnit: "l", currentQuantity: 2 }),
      product({ id: 3, name: "Arroz", unit: "kg", packageUnit: "kg", currentQuantity: 1 }),
    ];
    return eq(lib.sortProducts(list, "quantity").map((p) => p.name), ["Agua", "Arroz", "Leche"]);
  });
  t("orden cantidad: puente pavo 3×90 g = 270 g, recuento sin puente detrás", () => {
    const list = [
      product({ id: 1, name: "Huevos", unit: "unidades", packageUnit: "unidades", packageQuantity: 12, currentQuantity: 30 }),
      product({ id: 2, name: "Pavo", unit: "unidades", packageUnit: "g", packageQuantity: 90, currentQuantity: 3 }),
      product({ id: 3, name: "Queso", unit: "g", currentQuantity: 100 }),
    ];
    return eq(lib.sortProducts(list, "quantity").map((p) => p.name), ["Pavo", "Queso", "Huevos"]);
  });
  t("orden cerca de acabarse: agotado primero, luego menor % real", () => {
    const list = [
      product({ id: 1, name: "Mitad", currentQuantity: 500 }),
      product({ id: 2, name: "Agotado", currentQuantity: 0 }),
      product({ id: 3, name: "Poco", currentQuantity: 100 }),
    ];
    return eq(lib.sortProducts(list, "low").map((p) => p.name), ["Agotado", "Poco", "Mitad"]);
  });
  t("orden alfabético y recientes no tocan el array original", () => {
    const list = [
      product({ id: 1, name: "Zumo", createdAt: "2026-01-02T00:00:00Z" }),
      product({ id: 2, name: "Arroz", createdAt: "2026-01-03T00:00:00Z" }),
    ];
    const alpha = lib.sortProducts(list, "alpha").map((p) => p.name);
    const recent = lib.sortProducts(list, "recent").map((p) => p.name);
    return eq(alpha, ["Arroz", "Zumo"]) === true && eq(recent, ["Arroz", "Zumo"]) === true &&
      list[0].name === "Zumo" ? true : `${alpha} / ${recent}`;
  });

  // --- 1.0.59: decisión 3 (puntuación), decisión 11, B3 ---
  t("nombres: «Yogur-griego» = «Yogur griego» y «AOVE.» = «AOVE» (decisión 3)", () =>
    lib.normalizeIngredientName("Yogur-griego") === lib.normalizeIngredientName("Yogur griego") &&
    lib.normalizeIngredientName("AOVE.") === lib.normalizeIngredientName("AOVE") || "puntuación separa");
  t("nombres: la nota entre paréntesis sigue separando tras quitar puntuación", () =>
    lib.normalizeIngredientName("Yogur (griego, light)") === lib.normalizeIngredientName("Yogur (griego light)") &&
    lib.normalizeIngredientName("Yogur (griego, light)") !== lib.normalizeIngredientName("Yogur griego light") &&
    lib.normalizeIngredientName("Yogur (griego, light)") !== lib.normalizeIngredientName("Yogur") || "nota fusionada");
  t("recipeNeeds: 0 en patata sigue 0 con override a ñoquis (solo cuenta Rocío)", () => {
    const ing = ingredient({ name: "Patata", selectedAlternative: 0, alternatives: [
      { name: "Patata", quantity: 210, unit: "g" }, { name: "Ñoquis", quantity: 125, unit: "g" }] });
    const s = state({ portions: [
      { recipeIngredientId: 1, memberId: 1, quantity: 0, alternativeIndex: 0 },
      { recipeIngredientId: 1, memberId: 2, quantity: 125, alternativeIndex: 1 }] });
    const needs = lib.recipeNeeds(s, recipe([ing]), [1, 2], { alternativeOverrides: new Map([[1, 1]]) });
    return eq(needs[0].needed, 125);
  });
  t("recipeNeeds: sin cantidad repetido no desaparece (noquantity + ok)", () => {
    const yogur = product({ id: 1, name: "Yogur", unit: "ml", packageUnit: "ml", currentQuantity: 500 });
    const ings = [ingredient({ id: 1, name: "Yogur", productId: 1, baseQuantity: 0, unit: "ml" }),
      ingredient({ id: 2, name: "Yogur", productId: 1, baseQuantity: 100, unit: "ml" })];
    const needs = lib.recipeNeeds(state({ products: [yogur] }), recipe(ings), [1]);
    return eq(needs.map((n) => n.status), ["noquantity", "ok"]);
  });
  t("recipeNeeds: comida sin comensales no cuenta a nadie (emptyMeansNobody)", () => {
    const needs = lib.recipeNeeds(state(), recipe([ingredient({ name: "Arroz", baseQuantity: 90 })]), [], { emptyMeansNobody: true });
    return needs[0].needed === 0 && needs[0].noParticipants === true ? true : JSON.stringify(needs[0]);
  });
  t("nombres parecidos: «leche» se parece a «Leche entera», no a sí misma", () =>
    lib.namesLookAlike("leche", "Leche entera") && !lib.namesLookAlike("Leche", "Leche") || "parecido mal");
  t("votos: quien ya salió no cuenta ni como proponente (B1)", () => {
    const p = { proposedBy: 99, voterIds: [99], noVoterIds: [] };
    return eq(lib.effectiveVoterIds(p, [1, 2]), []);
  });
  t("porción con unidad: 300 g en opción kg = 0,3 (nunca 300 kg)", () => {
    const ing = ingredient({ name: "Patata", baseQuantity: 0.21, unit: "kg" });
    const s = state({ portions: [{ recipeIngredientId: 1, memberId: 1, quantity: 300, alternativeIndex: 0, unit: "g" }] });
    const needs = lib.recipeNeeds(s, recipe([ing]), [1]);
    return eq(needs[0].needed, 0.3);
  });
  t("porción no convertible: usa la base y avisa (decisión 11)", () => {
    const ing = ingredient({ name: "Patata", baseQuantity: 2, unit: "unidades" });
    const s = state({ portions: [{ recipeIngredientId: 1, memberId: 1, quantity: 300, alternativeIndex: 0, unit: "g" }] });
    const needs = lib.recipeNeeds(s, recipe([ing]), [1]);
    return needs[0].needed === 2 && needs[0].portionUnitWarnings?.includes("Pablo")
      ? true : JSON.stringify(needs[0]);
  });
  // --- 1.0.60: decisión 1 (decimal/%), M3 (puente en porción) ---
  t("nombres: «Leche 3,5%» ≠ «Leche 35» y «3,5» = «3.5» (decisión 1)", () =>
    (lib.normalizeIngredientName("Leche 3,5%") !== lib.normalizeIngredientName("Leche 35") &&
      lib.normalizeIngredientName("Leche 3,5%") === lib.normalizeIngredientName("Leche 3.5%")) || "decimal fusionado");
  t("nombres: «Queso 0%» ≠ «Queso 0» (decisión 1)", () =>
    lib.normalizeIngredientName("Queso 0%") !== lib.normalizeIngredientName("Queso 0") || "% fusionado");
  t("nombres: salsa yogur sigue separada del yogur griego light", () =>
    lib.normalizeIngredientName("Salsa yogur") !== lib.normalizeIngredientName("Yogur griego light") || "salsa fusionada");
  t("porción puente envase: 2 unidades de pavo (90 g) = 180 g, sin aviso (M3)", () => {
    const pavo = product({ id: 11, name: "Pavo", unit: "unidades", packageUnit: "g", packageQuantity: 90, currentQuantity: 3 });
    const ing = ingredient({ id: 6, name: "Pavo", baseQuantity: 90, unit: "g", productId: 11 });
    const s = state({ products: [pavo], portions: [{ recipeIngredientId: 6, memberId: 1, quantity: 2, alternativeIndex: 0, unit: "unidades" }] });
    const needs = lib.recipeNeeds(s, recipe([ing]), [1]);
    return needs[0].needed === 180 && !(needs[0].portionUnitWarnings?.length)
      ? true : JSON.stringify(needs[0]);
  });
  t("catálogo recortado no es catálogo lleno (B8)", () => {
    const s = state({ myProducts: [{ id: 1 }], truncated: { catalog: true } });
    return lib.catalogIsFull(s) === false && lib.catalogIsTruncated(s) === true || "catálogo mal";
  });
  t("importador clásico: «Tomate Cocer todo» no se pega al ingrediente (M7)", () => {
    const found = importer.extractRecipes("Pasta de prueba\nIngredientes\n- 200 g de pasta\nTomate Cocer todo\n");
    const names = found[0]?.ingredients.map((i) => i.name) ?? [];
    return names.includes("Pasta") && !names.some((n) => /Cocer/.test(n))
      ? true : JSON.stringify(found);
  });

  // --- 1.0.64: borrado confirmado sale de la pantalla al momento ---
  // (Pablo: «eliminar receta no se elimina» cuando el refresco
  // completo tardaba o fallaba; misma regla en todos los borrados.)
  const fullState = () => state({
    products: [product({ id: 1, name: "Leche" }), product({ id: 2, name: "Patata" })],
    ratings: [{ id: 1, productId: 1, memberId: 1 }],
    movements: [{ id: 1, productId: 1 }, { id: 2, productId: 2 }],
    purchases: [{ id: 1, productId: 1, name: "Leche" }],
    shoppingItems: [
      { id: 1, productId: 1, freeName: null, quantity: 1, unit: "l" },
      { id: 2, productId: 2, freeName: null, quantity: 500, unit: "g" },
    ],
    recipes: [
      { id: 1, name: "Pollo con patata", ingredients: [ingredient({ id: 11, name: "Patata", productId: 2 }), ingredient({ id: 12, name: "Leche", productId: 1 })] },
      { id: 2, name: "Pollo con patata", ingredients: [] },
    ],
    portions: [
      { recipeId: 1, recipeIngredientId: 11, memberId: 1, quantity: 210 },
      { recipeId: 1, recipeIngredientId: 12, memberId: 1, quantity: 100 },
    ],
    mealPlans: [
      { id: 1, recipeId: 1, dishName: "Pollo con patata", repeatGroupId: "serie-1" },
      { id: 2, recipeId: 2, dishName: "Pollo con patata", repeatGroupId: "serie-1" },
      { id: 3, recipeId: null, dishName: "Libre", repeatGroupId: null },
    ],
    proposals: [{ id: 1, recipeId: 1, dishName: "Pollo con patata" }],
    categories: [{ id: 1, name: "Despensa" }, { id: 2, name: "Nevera" }],
    myProducts: [{ id: 1, name: "Leche" }, { id: 2, name: "Patata" }],
  });
  t("borrado 1.0.64: receta sale al momento, duplicada se queda, comidas sin receta", () => {
    const s = deleted.stateWithoutDeleted(fullState(), { kind: "recipe", id: 1 });
    return (s.recipes.length === 1 && s.recipes[0].id === 2 && s.portions.length === 0 &&
      s.mealPlans[0].recipeId === null && s.mealPlans[0].dishName === "Pollo con patata" &&
      s.proposals[0].recipeId === null) || JSON.stringify(s.recipes);
  });
  t("borrado 1.0.64: producto sale, compra queda por registrar, ingrediente sin vínculo", () => {
    const s = deleted.stateWithoutDeleted(fullState(), { kind: "product", id: 1, name: "Leche" });
    return (s.products.length === 1 && s.ratings.length === 0 && s.movements.length === 1 &&
      s.purchases[0].productId === null &&
      s.shoppingItems[0].productId === null && s.shoppingItems[0].freeName === "Leche" && s.shoppingItems[0].isNewProduct === true &&
      s.recipes[0].ingredients[1].productId === null) || JSON.stringify(s.shoppingItems);
  });
  t("borrado 1.0.64: comida, serie, propuesta y fila de compra salen al momento", () => {
    let s = deleted.stateWithoutDeleted(fullState(), { kind: "mealPlan", id: 1 });
    if (s.mealPlans.length !== 2) return "comida no salió";
    s = deleted.stateWithoutDeleted(fullState(), { kind: "mealSeries", repeatGroupId: "serie-1" });
    if (s.mealPlans.length !== 1 || s.mealPlans[0].id !== 3) return "serie no salió";
    s = deleted.stateWithoutDeleted(fullState(), { kind: "proposal", id: 1 });
    if (s.proposals.length !== 0) return "propuesta no salió";
    s = deleted.stateWithoutDeleted(fullState(), { kind: "shoppingItems", ids: [1, 2] });
    if (s.shoppingItems.length !== 0) return "compra no salió";
    return true;
  });
  t("borrado 1.0.64: ingrediente quitado al editar sale con su cantidad personal", () => {
    const s = deleted.stateWithoutDeleted(fullState(), { kind: "recipeIngredients", recipeId: 1, keepIngredientIds: [11] });
    return (s.recipes[0].ingredients.length === 1 && s.recipes[0].ingredients[0].id === 11 &&
      s.portions.length === 1 && s.portions[0].recipeIngredientId === 11) || JSON.stringify(s.recipes[0].ingredients);
  });
  t("borrado 1.0.64: categoría y ficha guardada salen al momento", () => {
    let s = deleted.stateWithoutDeleted(fullState(), { kind: "category", id: 1 });
    if (s.categories.length !== 1 || s.categories[0].id !== 2) return "categoría no salió";
    s = deleted.stateWithoutDeleted(fullState(), { kind: "catalogProduct", id: 1 });
    return (s.myProducts.length === 1 && s.myProducts[0].id === 2) || "ficha no salió";
  });

  t("no se hizo 1.0.65: preparada marcada no se hizo ya no cuenta como descontada", () => {
    const base = { preparedAt: null, autoDeductedAt: null, notMadeAt: null };
    return (
      lib.mealWasDeducted({ ...base, preparedAt: "2026-12-27T10:00:00Z" }) === true &&
      lib.mealWasDeducted({ ...base, preparedAt: "2026-12-27T10:00:00Z", notMadeAt: "2026-12-27T11:00:00Z" }) === false &&
      lib.mealWasDeducted({ ...base, autoDeductedAt: "2026-12-27T10:00:00Z" }) === true &&
      lib.mealWasDeducted({ ...base, autoDeductedAt: "2026-12-27T10:00:00Z", notMadeAt: "2026-12-27T11:00:00Z" }) === false &&
      lib.mealWasDeducted({ ...base, notMadeAt: "2026-12-27T11:00:00Z" }) === false &&
      lib.mealWasDeducted(base) === false
    ) || "mealWasDeducted no distingue la marca de hoy";
  });

  return { skipped: false, results };
}
