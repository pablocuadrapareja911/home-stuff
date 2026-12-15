// Actualizador dentro de la app (APK completa de Home Stuff).
//
// Al arrancar, consulta la última Release de GitHub y, si hay una versión
// más nueva que la referencia efectiva, muestra un aviso dentro de la app
// con un botón para descargar la APK nueva e instalarla encima.
//
// La referencia efectiva es LA MAYOR entre:
//   - la baseline guardada en localStorage (BASELINE_KEY), la última
//     versión que esta instalación ha visto, y
//   - la versión instalada, incrustada en tiempo de build
//     (CURRENT_APP_VERSION, ver build-client.mjs: variable de entorno
//     BUILD_VERSION o package.json; el workflow Build APK usa como tag
//     la versión del package.json commiteado, y el www/ commiteado
//     debe reconstruirse con BUILD_VERSION igual a esa versión, para
//     que tag e instalada coincidan y el actualizador no avise de más).
// Así, quien instala a mano una APK vieja (por ejemplo la 1.0.5) y abre
// la app cuando la última es la 1.0.24 SÍ ve el aviso, aunque nunca
// haya guardado baseline: antes, sin baseline, se guardaba el tag
// latest como baseline y no se avisaba nunca (falso "al día").
//   - Si latest <= referencia efectiva: no se avisa.
//   - Al arrancar, si la versión instalada es mayor que la baseline,
//     la baseline se actualiza a la instalada (la app ya tiene esa
//     versión, no hace falta avisar de ella).
//   - Al pulsar "Actualizar ahora" NO se guarda la baseline: aún no se
//     sabe si la nueva versión se instaló; la baseline se pondrá al día
//     sola al arrancar la app ya actualizada.
// - El aviso nunca bloquea la app: si no hay conexión o GitHub no
//   responde, la app sigue normal y sin aviso.
// - "Ahora no" lo cierra y no vuelve a avisar de esa misma versión en
//   esa sesión (sessionStorage).
// - Cuando el aviso aparece, suena la melodía de actualización
//   (523→659→784 Hz), salvo que los sonidos estén apagados en Usuarios
//   > Aplicación (localStorage "home-stuff-sound"). La comprobación
//   automática al arrancar nunca suena por sí sola: solo suena si hay
//   una versión nueva que avisar.
// - "Actualizar ahora" NUNCA usa window.open(url, "_system"): "_system"
//   no es un destino estándar en la web y el navegador lo trataba como
//   una ventana con nombre, abriendo la descarga dentro de un visor
//   que se quedaba en blanco sin descargar nada. En su lugar:
//     * iPhone/iPad (iOS): la APK no se puede instalar. La web ya está
//       publicada con la versión nueva, así que el botón recarga la
//       página (location.reload()) y el aviso lo dice claro.
//     * Android y web en ordenador: si la app corre dentro del WebView
//       de Capacitor (la APK), se usa el plugin oficial
//       @capacitor/browser (window.Capacitor.Plugins.Browser.open),
//       que abre la descarga en Chrome, cuyo gestor de descargas sí
//       entrega el archivo para instalarlo. El plugin solo existe en
//       la APK: está en `dependencies` de package.json para que
//       `cap sync` lo registre en el proyecto Android. Si no hay
//       plugin (web normal, iPhone, pruebas), se navega a la URL de
//       descarga (window.location.href), que es lo que hace que el
//       gestor de descargas del navegador descargue la APK. Si el
//       plugin falla, también se cae a la navegación.
//   En ambos casos el aviso se cierra al pulsar el botón.
// - Solo fetch y DOM, más el plugin opcional de Capacitor. No toca el
//   servidor de Render ni la sesión de la app.

const CURRENT_APP_VERSION: string = "__CURRENT_APP_VERSION__";
// Versión instalada, solo si parece un número de versión. Si el build
// no incrustó ninguna (cadena vacía o sin sustituir), se trata como
// desconocida y la referencia efectiva es solo la baseline.
const INSTALLED_VERSION: string = /^\d+(\.\d+)*$/.test(
  CURRENT_APP_VERSION.trim(),
)
  ? CURRENT_APP_VERSION.trim()
  : "";
const REPO = "pablocuadrapareja911/home-stuff";
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const DISMISSED_KEY = "home-stuff-update-dismissed";
const BASELINE_KEY = "home-stuff-update-baseline";
// Decisión 15 (1.0.59): la comprobación automática, una vez al día
// como mucho. La manual («Buscar actualizaciones») siempre pregunta.
const LAST_CHECK_KEY = "home-stuff-update-last-check";
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

function lastCheckAt(): number {
  try {
    const n = Number(localStorage.getItem(LAST_CHECK_KEY));
    // B8 (1.0.60): una fecha futura (reloj adelantado al comprobar
    // y luego corregido) cuenta como caducada, no bloquea un día+.
    if (!Number.isFinite(n) || n <= 0 || n > Date.now()) return 0;
    return n;
  } catch {
    return 0;
  }
}

function markChecked(): void {
  try {
    localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
  } catch {
    // Sin almacenamiento: se volverá a preguntar al arrancar.
  }
}

function getBaseline(): string {
  try {
    const stored = localStorage.getItem(BASELINE_KEY);
    if (!stored) return "";
    // Solo vale si parece un tag de versión (p. ej. "v1.0.8"); si no,
    // se trata como si no hubiera baseline y se vuelve a guardar.
    return /^v?\d+(\.\d+)*$/i.test(stored.trim()) ? stored.trim() : "";
  } catch {
    return "";
  }
}

function setBaseline(tag: string): void {
  try {
    localStorage.setItem(BASELINE_KEY, tag);
  } catch {
    // Sin almacenamiento: la próxima vez se volverá a guardar.
  }
}

/** Referencia efectiva: la mayor entre baseline guardada y versión
    instalada. "" si no se conoce ninguna de las dos. */
function getEffectiveReference(): string {
  const baseline = getBaseline();
  if (!INSTALLED_VERSION) return baseline;
  if (!baseline) return INSTALLED_VERSION;
  return compareVersions(baseline, INSTALLED_VERSION) >= 0
    ? baseline
    : INSTALLED_VERSION;
}

/** Al arrancar: si la versión instalada es mayor que la baseline, la
    baseline se pone al día (la app ya tiene esa versión). Nunca baja
    la baseline: una APK vieja instalada a mano no debe borrar que ya
    se vio una versión más nueva. */
function syncBaselineWithInstalled(): void {
  if (!INSTALLED_VERSION) return;
  const baseline = getBaseline();
  if (!baseline || compareVersions(INSTALLED_VERSION, baseline) > 0) {
    setBaseline(`v${INSTALLED_VERSION}`);
  }
}

/** Consulta la última Release de GitHub y devuelve su tag ("v1.0.24")
    o "" si no hay conexión, GitHub no responde o el tag no es válido.
    `responded` distingue «GitHub respondió pero mal» (403 por límite
    de peticiones, 404, tag raro) de «no hubo respuesta» (sin
    conexión, timeout): lo primero cuenta como comprobación del día
    y lo segundo no (bajo 6 del code review 1.0.60: un 403 sostenido
    se realimentaba reintentando en cada arranque; la decisión 11
    pedía reintentar solo si falló la conexión). */
async function fetchLatest(): Promise<{ tag: string; responded: boolean }> {
  const outcome = await fetchLatestReleaseOutcome();
  return {
    tag: outcome.release ? outcome.release.tag : "",
    responded: outcome.responded,
  };
}

/** Nombre exacto del archivo que debe traer la Release. */
const APK_ASSET_NAME = "app-debug.apk";
/** Tamaño máximo sensato para la APK (la actual pesa ~8 MB): un asset
    mucho mayor no es nuestra APK. */
const MAX_APK_BYTES = 100 * 1024 * 1024;

interface ReleaseAsset {
  name: string;
  size: number;
  url: string;
}

interface LatestRelease {
  tag: string;
  /** El asset app-debug.apk de la Release, o null si no lo trae. */
  asset: ReleaseAsset | null;
}

/** Consulta la última Release de GitHub con sus archivos adjuntos.
    Devuelve null si no hay conexión, GitHub no responde o la respuesta
    no es válida. */
async function fetchLatestRelease(): Promise<LatestRelease | null> {
  return (await fetchLatestReleaseOutcome()).release;
}

async function fetchLatestReleaseOutcome(): Promise<{
  release: LatestRelease | null;
  responded: boolean;
}> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 10_000);
  let responded = false;
  try {
    const res = await fetch(LATEST_URL, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    responded = true;
    // GitHub respondió, aunque sea con error: cuenta como
    // comprobación del día (bajo 6, 1.0.60), sin aviso.
    if (!res.ok) return { release: null, responded: true };
    const data = (await res.json()) as {
      tag_name?: unknown;
      assets?: unknown;
    };
    const tag = typeof data.tag_name === "string" ? data.tag_name : "";
    if (!/^v?\d+(\.\d+)*$/i.test(tag.trim())) {
      return { release: null, responded: true };
    }
    let asset: ReleaseAsset | null = null;
    if (Array.isArray(data.assets)) {
      for (const a of data.assets) {
        const item = a as {
          name?: unknown;
          size?: unknown;
          browser_download_url?: unknown;
        };
        if (
          typeof item.name === "string" &&
          item.name === APK_ASSET_NAME &&
          typeof item.size === "number" &&
          typeof item.browser_download_url === "string"
        ) {
          asset = {
            name: item.name,
            size: item.size,
            url: item.browser_download_url,
          };
          break;
        }
      }
    }
    return { release: { tag: tag.trim(), asset }, responded: true };
  } catch {
    // Sin conexión o timeout: no hubo respuesta; no cuenta el día y
    // se reintenta al siguiente arranque (decisión 11, 1.0.60). Si
    // la respuesta llegó pero el cuerpo no era JSON válido,
    // `responded` ya es true y sí cuenta el día.
    return { release: null, responded };
  } finally {
    window.clearTimeout(timeout);
  }
}

// VERIFICACIÓN ANTES DE DESCARGAR (arreglo de seguridad):
//
// Antes, la app descargaba la APK de una URL construida a mano
// (`github.com/<repo>/releases/download/<tag>/app-debug.apk`) sin
// comprobar nada: si la Release no traía ese archivo, si el nombre
// era otro o si la URL llevaba a otro sitio, se descargaba igual.
// Ahora, justo antes de abrir la descarga, se vuelve a consultar la
// API de GitHub y se comprueba:
//   1. Que la Release pedida trae un asset con el nombre EXACTO
//      "app-debug.apk" (nada de "casi igual" ni otro archivo).
//   2. Que su tamaño es mayor que 0 y no absurdo (<= 100 MB).
//   3. Que su URL de descarga es https y su host es github.com o
//      release-assets.githubusercontent.com (los dos únicos hosts
//      desde los que GitHub sirve las descargas de Releases).
// Si algo no coincide, NO se descarga nada y se avisa al usuario.
//
// LÍMITE DE ESTA VERIFICACIÓN: la APK es una build debug SIN FIRMAR
// (assembleDebug), así que no hay firma ni hash publicado que
// comprobar contra el archivo descargado: GitHub no publica el SHA-256
// del asset en esta respuesta. La verificación completa del hash
// requeriría una build release firmada con keystore y publicar su
// SHA-256 (por ejemplo en el cuerpo de la Release) para compararlo
// tras la descarga. Eso queda pendiente y NO se hace aquí: esta
// comprobación evita descargar un archivo equivocado o de otro origen,
// pero no garantiza que el contenido sea exactamente el construido en
// CI. Solo descarga la APK desde la Release oficial del repositorio
// pablocuadrapareja911/home-stuff.
function isTrustedDownloadUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" &&
      (u.hostname === "github.com" ||
        u.hostname === "release-assets.githubusercontent.com")
    );
  } catch {
    return false;
  }
}

/** Comprueba el asset de la Release antes de descargar. Devuelve la
    URL verificada o un motivo legible si no se puede confiar en él. */
function verifyApkAsset(
  release: LatestRelease | null,
  expectedTag: string,
): { ok: true; url: string } | { ok: false; reason: string } {
  if (!release) {
    return {
      ok: false,
      reason: "No se pudo comprobar la actualización con GitHub.",
    };
  }
  if (release.tag !== expectedTag) {
    return {
      ok: false,
      reason: "La versión de GitHub ya no coincide con la avisada.",
    };
  }
  if (!release.asset) {
    return {
      ok: false,
      reason: `La versión ${expectedTag} no trae el archivo ${APK_ASSET_NAME}.`,
    };
  }
  if (release.asset.name !== APK_ASSET_NAME) {
    return {
      ok: false,
      reason: `El archivo de la versión ${expectedTag} no es ${APK_ASSET_NAME}.`,
    };
  }
  if (release.asset.size <= 0 || release.asset.size > MAX_APK_BYTES) {
    return {
      ok: false,
      reason: `El archivo ${APK_ASSET_NAME} tiene un tamaño imposible (${release.asset.size} bytes).`,
    };
  }
  if (!isTrustedDownloadUrl(release.asset.url)) {
    return {
      ok: false,
      reason: "La descarga no viene del sitio oficial de GitHub.",
    };
  }
  return { ok: true, url: release.asset.url };
}

// Melodía de actualización nueva (523→659→784 Hz, < 1 s, suave).
// Suena solo cuando aparece el aviso de versión nueva, nunca en la
// comprobación automática al arrancar si no hay nada que avisar.
// Respeta el interruptor "Sonidos" de la app (localStorage
// "home-stuff-sound", activado por defecto): apagado, silencio total.
function playUpdateSound(): void {
  try {
    if (localStorage.getItem("home-stuff-sound") === "false") return;
    const AC =
      window.AudioContext ??
      (
        window as unknown as {
          webkitAudioContext?: typeof AudioContext;
        }
      ).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    void ctx.resume();
    let t = ctx.currentTime + 0.02;
    for (const freq of [523, 659, 784]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.19);
      t += 0.12;
    }
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 800);
  } catch {
    // Sonido opcional: un fallo aquí nunca puede romper la app.
  }
}

function parseVersion(tag: string): number[] {
  return tag
    .trim()
    .replace(/^[vV]/, "")
    .split(".")
    .map((p) => {
      const n = parseInt(p.replace(/[^0-9].*$/, ""), 10);
      return Number.isFinite(n) ? n : 0;
    });
}

// -1 si a < b, 0 si iguales, 1 si a > b.
function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function downloadUrl(tag: string): string {
  return `https://github.com/${REPO}/releases/download/${tag}/app-debug.apk`;
}

// Abre la descarga de la APK, pero SOLO tras verificar el asset en la
// API de GitHub (ver verifyApkAsset): nombre exacto, tamaño sensato y
// URL de github.com o release-assets.githubusercontent.com. Si la
// verificación falla, NO se descarga nada y se avisa al usuario.
// Devuelve true si se abrió la descarga y false si no se pudo verificar.
// - En la APK (WebView de Capacitor en Android): plugin oficial
//   @capacitor/browser, que abre la URL en Chrome. El WebView solo
//   no siempre entrega la descarga a su gestor, y por eso antes la
//   pantalla se quedaba en blanco en release-assets.githubusercontent.
// - En la web normal (sin plugin): navegar a la URL, que es lo que
//   hace que el navegador descargue el archivo.
// - Si el plugin existe pero falla al abrir, también se cae a la
//   navegación, para no dejar al usuario sin forma de descargar.
async function openApkDownload(tag: string): Promise<boolean> {
  const verified = verifyApkAsset(await fetchLatestRelease(), tag);
  if (!verified.ok) {
    showDownloadErrorToast(verified.reason);
    return false;
  }
  const url = verified.url;
  const browser = (
    window as unknown as {
      Capacitor?: {
        Plugins?: {
          Browser?: { open?: (options: { url: string }) => Promise<unknown> };
        };
      };
    }
  ).Capacitor?.Plugins?.Browser;
  if (browser && typeof browser.open === "function") {
    try {
      await browser.open({ url });
      return true;
    } catch {
      // El plugin falló: se intenta la navegación normal.
    }
  }
  window.location.href = url;
  return true;
}

// iPhone/iPad: la APK no sirve en iOS. Se detecta por el user agent y,
// para iPadOS (que se hace pasar por Mac), por pantalla táctil.
function isIOS(): boolean {
  return (
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

// Mensaje corto que aparece tras pulsar "Actualizar ahora" en
// Android/web, mientras se descarga la APK. Se quita solo.
function showDownloadToast(): void {
  const toast = document.createElement("div");
  toast.setAttribute("data-apk-update-toast", "");
  toast.setAttribute("role", "status");
  toast.textContent =
    "Descargando la actualización. Cuando termine, toca el archivo para instalarla.";
  toast.style.cssText = [
    "position: fixed",
    "left: 12px",
    "right: 12px",
    "bottom: calc(84px + env(safe-area-inset-bottom, 0px))",
    "z-index: 9999",
    "background: #1e1b4b",
    "color: #ffffff",
    "border-radius: 12px",
    "box-shadow: 0 8px 30px rgba(0,0,0,0.35)",
    "padding: 14px 16px",
    "font-family: system-ui, -apple-system, 'Segoe UI', sans-serif",
    "font-size: 15px",
    "font-weight: 700",
    "text-align: center",
  ].join(";");
  document.body.appendChild(toast);
  window.setTimeout(() => toast.remove(), 8000);
}

// Aviso cuando la descarga NO se abrió porque la verificación del asset
// falló (nombre, tamaño u origen no coinciden): no se descarga nada.
function showDownloadErrorToast(reason: string): void {
  const toast = document.createElement("div");
  toast.setAttribute("data-apk-update-error", "");
  toast.setAttribute("role", "alert");
  toast.textContent =
    `No se pudo descargar la actualización de forma segura: ${reason} Inténtalo más tarde o descarga la APK desde la página oficial de GitHub.`;
  toast.style.cssText = [
    "position: fixed",
    "left: 12px",
    "right: 12px",
    "bottom: calc(84px + env(safe-area-inset-bottom, 0px))",
    "z-index: 9999",
    "background: #7f1d1d",
    "color: #ffffff",
    "border-radius: 12px",
    "box-shadow: 0 8px 30px rgba(0,0,0,0.35)",
    "padding: 14px 16px",
    "font-family: system-ui, -apple-system, 'Segoe UI', sans-serif",
    "font-size: 15px",
    "font-weight: 700",
    "text-align: center",
  ].join(";");
  document.body.appendChild(toast);
  window.setTimeout(() => toast.remove(), 10000);
}

function showUpdateBanner(tag: string, latestTag: string): void {
  if (document.querySelector("[data-apk-update-banner]")) return;

  // Aviso de actualización con el degradado del banner de instalación
  // de la versión antigua (índigo → azul → rosa), texto blanco y botón
  // blanco con texto índigo, como su install-card.
  const banner = document.createElement("div");
  banner.setAttribute("data-apk-update-banner", tag);
  banner.setAttribute("role", "dialog");
  banner.setAttribute("aria-label", "Actualización disponible");
  banner.style.cssText = [
    "position: fixed",
    "left: 12px",
    "right: 12px",
    "bottom: calc(84px + env(safe-area-inset-bottom, 0px))",
    "z-index: 9999",
    "background: linear-gradient(120deg,#6366f1,#0284c7 55%,#db2777)",
    "color: #ffffff",
    "border: none",
    "border-radius: 16px",
    "box-shadow: 0 8px 30px rgba(0,0,0,0.35)",
    "padding: 16px",
    "font-family: system-ui, -apple-system, 'Segoe UI', sans-serif",
    "text-align: center",
  ].join(";");

  const title = document.createElement("div");
  title.textContent = "¡Hay una versión nueva de Home Stuff!";
  title.style.cssText =
    "font-size: 18px; font-weight: 800; margin-bottom: 6px;";
  banner.appendChild(title);

  const ios = isIOS();
  const text = document.createElement("div");
  text.textContent = ios
    ? `Ya está disponible la versión ${tag}. En iPhone no se instala la APK: la web se actualiza sola. Recarga la página para ver la versión nueva.`
    : `Ya está disponible la versión ${tag}. Actualiza para tener lo último.`;
  text.style.cssText = "font-size: 15px; line-height: 1.4; margin-bottom: 14px;";
  banner.appendChild(text);

  const updateBtn = document.createElement("button");
  updateBtn.setAttribute("data-apk-update-now", "");
  updateBtn.type = "button";
  updateBtn.textContent = ios ? "Recargar para actualizar" : "Actualizar ahora";
  updateBtn.style.cssText = [
    "display: block",
    "width: 100%",
    "padding: 14px",
    "margin-bottom: 8px",
    "font-size: 17px",
    "font-weight: 800",
    "color: #3730a3",
    "background: #ffffff",
    "border: none",
    "border-radius: 12px",
    "cursor: pointer",
  ].join(";");
  updateBtn.addEventListener("click", () => {
    // A propósito NO se guarda la baseline aquí: aún no se sabe si
    // la versión nueva se instalará de verdad. La baseline se pondrá
    // al día sola al arrancar la app ya actualizada.
    // El aviso se cierra siempre al pulsar el botón.
    banner.remove();
    if (isIOS()) {
      // iOS: la APK no se puede instalar. La web ya está publicada
      // con la versión nueva: recargar basta para verla.
      window.location.reload();
      return;
    }
    // Android y web en ordenador: abrir la descarga con el plugin de
    // Capacitor si existe (en la APK abre Chrome) y, si no, navegar
    // a la URL para que el navegador descargue la APK. La descarga
    // solo se abre si el asset se verifica en GitHub (nombre exacto,
    // tamaño y origen); si no, se avisa y no se descarga nada.
    // (No usar window.open con "_system": no es un destino estándar
    // y abría la descarga en un visor en blanco, sin descargar nada.)
    void openApkDownload(latestTag).then((opened) => {
      if (opened) showDownloadToast();
    });
  });
  banner.appendChild(updateBtn);

  const laterBtn = document.createElement("button");
  laterBtn.setAttribute("data-apk-update-later", "");
  laterBtn.type = "button";
  laterBtn.textContent = "Ahora no";
  laterBtn.style.cssText = [
    "display: block",
    "width: 100%",
    "padding: 12px",
    "font-size: 16px",
    "font-weight: 700",
    "color: #ffffff",
    "background: rgba(255,255,255,.22)",
    "border: none",
    "border-radius: 12px",
    "cursor: pointer",
  ].join(";");
  laterBtn.addEventListener("click", () => {
    try {
      sessionStorage.setItem(DISMISSED_KEY, latestTag);
    } catch {
      // Sin almacenamiento: simplemente se cierra.
    }
    banner.remove();
  });
  banner.appendChild(laterBtn);

  document.body.appendChild(banner);
  playUpdateSound();
}

export async function checkForUpdate(): Promise<void> {
  // Decisión 15: si ya se preguntó hace menos de un día, no se
  // vuelve a preguntar en cada arranque.
  if (Date.now() - lastCheckAt() < CHECK_INTERVAL_MS) return;
  // La baseline se pone al día con la versión instalada antes de
  // comparar: una app recién instalada no avisa de su propia versión.
  syncBaselineWithInstalled();
  const { tag, responded } = await fetchLatest();
  // Decisión 11 (1.0.60): si la pregunta falla por conexión NO
  // cuenta como comprobación del día: se reintenta al siguiente
  // arranque en vez de esperar un día. Si GitHub respondió pero
  // mal (403/404/tag raro), sí cuenta (bajo 6, 1.0.60): reintentar
  // en cada arranque realimenta un límite de peticiones.
  if (!tag) {
    if (responded) markChecked();
    return;
  }
  markChecked();
  const reference = getEffectiveReference();
  if (!reference) {
    // Ni baseline ni versión instalada conocida: primera vez que esta
    // instalación ve GitHub; se guarda el tag y NO se avisa.
    setBaseline(tag);
    return;
  }
  // La decisión la toma la referencia efectiva (máx. de baseline y
  // versión instalada), no la versión incrustada sola.
  if (compareVersions(tag, reference) <= 0) return; // Misma o más vieja: nada.
  try {
    if (sessionStorage.getItem(DISMISSED_KEY) === tag) return; // Ya dijo "Ahora no".
  } catch {
    // Sin almacenamiento: se muestra igual.
  }
  showUpdateBanner(tag.replace(/^[vV]/, ""), tag);
}

// Comprobación MANUAL desde "Ajustes > Aplicación > Buscar
// actualizaciones": igual que la automática, pero con resultado
// explícito para el usuario y SIN respetar el "Ahora no" de esta
// sesión (si el usuario toca el botón, siempre hay que decirle el
// resultado, aunque antes haya descartado ese aviso).
// Devuelve:
//   - { status: "update", tag } si hay una versión más nueva: además
//     muestra el aviso de siempre ("Actualizar ahora" / "Ahora no").
//   - { status: "up-to-date", tag } si ya está en la última versión.
//   - { status: "error" } si no hay conexión o GitHub no responde.
export type ManualUpdateResult =
  | { status: "update"; tag: string }
  | { status: "up-to-date"; tag: string }
  | { status: "error" };

export async function checkForUpdateManual(): Promise<ManualUpdateResult> {
  syncBaselineWithInstalled();
  // Manual: siempre pregunta; cuenta como la del día si GitHub
  // respondió, aunque sea mal (decisión 11 + bajo 6, 1.0.60: sin
  // conexión no cuenta y la automática reintenta luego).
  const { tag, responded } = await fetchLatest();
  if (!tag) {
    if (responded) markChecked();
    return { status: "error" };
  }
  markChecked();
  const reference = getEffectiveReference();
  if (!reference) {
    // Primera comprobación en esta instalación y sin versión instalada
    // conocida: se guarda el tag actual como referencia y se considera
    // al día (es la versión que se acaba de instalar desde GitHub).
    setBaseline(tag);
    return { status: "up-to-date", tag };
  }
  if (compareVersions(tag, reference) <= 0) {
    return { status: "up-to-date", tag };
  }
  // Hay una versión más nueva: se muestra el aviso de siempre.
  // A propósito NO se consulta DISMISSED_KEY: el usuario lo pidió.
  showUpdateBanner(tag.replace(/^[vV]/, ""), tag);
  return { status: "update", tag };
}

// Se ejecuta solo al arrancar la app, sin bloquear el render: la
// comprobación es asíncrona y cualquier fallo se ignora en silencio.
export function startApkUpdater(): void {
  const run = () => {
    void checkForUpdate();
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run, { once: true });
  } else {
    // Dar un respiro al primer pintado antes de la comprobación.
    window.setTimeout(run, 1500);
  }
}

// Para pruebas y para el botón "Buscar actualizaciones" de Ajustes:
// expone la comprobación automática, la manual, la versión instalada
// (incrustada en el build) y la referencia efectiva (máx. de baseline
// y versión instalada) que decide si hay actualización.
(window as unknown as { __homeStuffUpdater?: unknown }).__homeStuffUpdater = {
  checkForUpdate,
  checkForUpdateManual,
  currentVersion: CURRENT_APP_VERSION,
  installedVersion: INSTALLED_VERSION,
  getBaseline,
  setBaseline,
  getEffectiveReference,
  isIOS,
  downloadUrl,
  openApkDownload,
  fetchLatestRelease,
  verifyApkAsset,
  isTrustedDownloadUrl,
  apkAssetName: APK_ASSET_NAME,
  lastCheckAt,
  checkIntervalMs: CHECK_INTERVAL_MS,
};

startApkUpdater();
