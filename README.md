# Home Stuff

Home Stuff es la aplicación para gestionar una casa compartida: inventario de
alimentos y productos del hogar, lista de la compra compartida, recetario,
planificador semanal de comidas y perfiles nutricionales individuales.

Todo está conectado: comprar suma al inventario, el inventario determina qué
recetas se pueden preparar, y las comidas planificadas se descuentan solas
del inventario al pasar el día (se puede marcar «no se hizo» también el
mismo día para que no se descuente, y en días anteriores para que se sume
de vuelta; preparar una comida a mano también descuenta). Cuando un producto baja al 20 % (configurable por
producto) aparece en «A punto de acabarse». Las sugerencias de reposición son
orientativas: nunca hay compras automáticas.

La interfaz está en español, inglés y noruego (desde la 1.0.66): el
selector está en la pantalla de acceso y en Perfil > Aplicación > Idioma,
y la elección se guarda en cada dispositivo. Los datos del usuario
(productos, recetas, nombres y mensajes) no se traducen.

## Este repositorio

Este es el repositorio de publicación de Home Stuff: contiene la app web
construida (`www/`, la misma para la web y para la APK) empaquetada con
[Capacitor](https://capacitorjs.com/) para Android, el workflow que la
publica y la suite fija de comprobación. El código del cliente y el del
servidor viven fuera de este repositorio y se construyen en local; aquí
solo entra el `www/` ya construido.

- `www/` — la app web construida (`index.html` + `assets/`), la misma
  para la web y para la APK.
- `capacitor.config.ts` — configuración de Capacitor (`com.homestuff.app`).
- `.github/workflows/build-apk.yml` — publicación automática única:
  APK y web al unísono (ver abajo). No hay otro workflow de publicación.
- `tests/run.mjs` — suite fija (`npm test`): chequeo de bundles de
  `www/` por alcanzabilidad desde `index.html`, simulaciones del
  workflow con sus scripts exactos, chequeo mecánico de publicación
  del servidor (copias idénticas, imports cerrados, journal),
  alarma de contrato cliente↔servidor real y lógica del cliente.
  El workflow la corre en el job `check` (puerta de todo lo demás)
  y otra vez en `pages` antes de publicar la web; también comprueba
  que las piezas de GitHub van fijadas por versión exacta.
- `build-client.mjs` — construye `www/` desde el cliente (en local).
  Falla si `BUILD_VERSION` no coincide con `package.json` o si el
  endpoint no es el de producción (solo una prueba local deliberada
  puede saltárselo con `HS_ALLOW_VERSION_MISMATCH=1` /
  `HS_ALLOW_NONPROD_ENDPOINT=1`, y ese `www/` no se publica).
- `scripts/check-health.mjs` — puerta `/health` tras desplegar el
  servidor y antes de publicar la app (ver «Servidor primero»):
  exige versión, número de acciones y huella del código
  (`codeFingerprint`, decisión 6 de la 1.0.61) exactos.
- `tests/publish-pieces-tests.mjs` — red permanente de las piezas
  de publicación (decisión 7 de la 1.0.61): huella, puerta
  `/health`, `build-client.mjs` y actualizador ejecutados con
  fixtures y fetch/DOM de mentira, también en CI.
- `playwright-core` está en devDependencies para los arneses de QA
  desechables de cada versión; ni la suite ni el build lo usan.

## Cómo se construye la APK

Cada push a la rama `main` que toque lo publicado (`www/`,
`package.json`, el workflow, `scripts/`, `tests/`, recursos…) dispara el
workflow **Publicar Home Stuff (APK + web)** en GitHub Actions; un push
solo de documentación no reconstruye nada. Publicar solo se puede desde
`main`: el lanzamiento manual del workflow desde otra rama falla en el
primer paso. Las acciones de GitHub van fijadas por versión exacta
(p. ej. `actions/checkout@v4.4.0`, no `@v4`): un cambio suyo no entra
sin tocar el workflow a propósito; al actualizar una, verificar que
el tag exacto existe y no saltar de versión mayor sin revisar sus
cambios. El workflow instala Node 22, Java 21 y el Android SDK,
añade la plataforma Android con Capacitor y construye la APK
(`assembleDebug`, firmada con el keystore estable desde la v1.0.33,
para que las actualizaciones se instalen encima sin desinstalar; es
una APK de tipo debug firmada, no una publicación de Google Play).

La app web (`www/`) se construye en local con `bun ./build-client.mjs`
desde el artefacto del cliente (el artefacto declara
`packageManager: bun@1.3.10` en su `package.json`; usa esa versión de
Bun o una compatible). Ese script incrusta la **versión instalada** que
usa el actualizador dentro de la app para decidir si hay una versión
nueva, construye en un temporal único por proceso y solo sustituye
`www/` si todo sale bien, avisando en voz alta si `BUILD_VERSION` no
coincide con `package.json` o si el endpoint no es el de producción.

### Manifiesto Android (S-5)

La APK se construye con `android:allowBackup="false"` y
`android:debuggable="false"`. Con `allowBackup="true"` (el valor por
defecto de Capacitor), Android restauraba datos guardados viejos tras
reinstalar, que es la sospecha principal de la pantalla negra en el
Android de Rocío; con `debuggable="true"`, cualquiera podía depurar la
app instalada. Como `android/` se genera desde cero en cada build, el
arreglo vive en el repo y no en archivos versionados:

- `scripts/harden-android.py` — pone `allowBackup="false"` en el
  manifiesto generado y añade `debuggable false` al build type debug
  de `build.gradle` (ese valor lo inyecta Gradle en el manifiesto
  fusionado, y es el que acaba en la APK). OJO: `android:debuggable`
  NO se escribe nunca en el manifiesto: el lint de Android
  (HardcodedDebugMode) lo considera un error fatal y aborta el build
  (eso tumbó el Build APK nº 36 de la v1.0.36); si el manifiesto
  trajera uno, el script lo elimina.
- `scripts/check-apk-manifest.py` — tras construir la APK, parsea su
  `AndroidManifest.xml` binario y falla el build si `allowBackup` no
  es `false` o si `debuggable` es `true` (ausente también vale:
  ausente significa no depurable).

El keystore estable (firma) vive solo como secreto de GitHub
(`ANDROID_KEYSTORE_B64` y `ANDROID_KEYSTORE_PASSWORD`), nunca en el
repo; hay una copia de seguridad fuera del repo que no debe perderse,
porque sin ella ninguna versión futura podrá actualizarse encima.

## Los «planos» cliente↔servidor (contrato)

Los tipos y límites del cliente (`contract.ts` y `fields.ts`) se
generan desde el servidor real, no se editan a mano. La alarma de la
suite (`tests/contract-check.mjs`) lo comprueba de verdad: compara el
digest del servidor con el del encabezado del contrato, regenera
ambos archivos en un temporal desde el servidor y los compara con los
del cliente, y exige que servidor, contrato y fields declaren las
mismas acciones. Si el servidor cambia (un límite, una acción que
entra o sale), la alarma falla hasta regenerar.

Para regenerar, en este orden exacto:

1. Subir la versión en `package.json` y `package-lock.json` si toca
   (la versión del contrato sale de ahí: `CONTRACT_VERSION` tiene que
   quedar `<versión>-<digest del servidor>`; hasta regenerar, la
   alarma fallará a propósito diciendo eso, y también fallará el
   chequeo de `www/` si el bundle aún lleva la versión anterior).
2. Desde el artefacto del cliente:
   ```sh
   python3 client/scripts/generate-contract.py
   bun run client/scripts/generate-fields.ts
   ```
   El primer script busca el servidor real en su ruta habitual; se le
   puede pasar otra ruta de `actions.ts` como argumento.
3. Repetir la suite en local (abajo) hasta que salga en verde.

En CI la alarma y la lógica del cliente no corren (este repo va solo,
sin el cliente ni el servidor al lado): la suite lo avisa en el log y
en el resumen del job, y en CI «en verde» significa solo el chequeo de
`www/` y sus simulaciones. Antes de publicar, la suite completa corre
en local con `HS_REQUIRE_SOURCES=1`.

## Cómo se publica una versión nueva (app y web al unísono)

La web y la APK salen SIEMPRE del mismo `www/` commiteado, y el tag de
la Release sale del `package.json` commiteado. Hay UN solo workflow
(`.github/workflows/build-apk.yml`) con jobs dependientes
`check -> build (APK) -> pages (web) -> release (APK)`: si el chequeo o
la APK fallan, no sale ni web ni Release. La web va antes que la
Release a propósito: si Pages falla, aún no hay tag y se puede
reintentar tal cual; la Release cierra la publicación y apunta al
commit exacto construido (`target_commitish`), para que el número de
versión siempre identifique esa APK y esa web.

**Una versión ya publicada no se sustituye nunca**: si ya hay una
Release no borrador de `v<package.json>` con su APK **subida entera**
(asset `app-debug.apk` con estado `uploaded` y tamaño mayor que 0),
el workflow no publica nada (ni APK ni web). En un push termina en
verde con un aviso bien visible; si se lanza a mano, falla en voz
alta para que nadie crea que ha publicado cuando no ha salido nada.
Para publicar hay que subir el número de versión. Tras crear la
Release, el workflow vuelve a comprobar que la APK subió entera con
el **tamaño exacto** de la APK construida en esa ejecución antes de
dar la publicación por buena (decisión 12, 1.0.60). Los borradores
de Release se detectan listando las Releases (el endpoint por tag
responde 404 para un borrador): un borrador con el tag de la versión
y el tag apuntando al commit que se publica cuenta como incompleta
reintentable y se retira al reintentar; un borrador sin tag o de
otro commit bloquea la publicación en voz alta hasta borrarlo a
mano, para que no quede huérfano ni se publique encima.

**Si la web sale y la Release falla** (o la APK queda a medias), se
reintenta en cuanto se vea el fallo, sin subir el número, con
*Re-run failed jobs* **en esa misma ejecución**. La guarda reconoce
la publicación incompleta de ese mismo commit (tag sin APK entera),
la completa y crea la Release sobre el mismo commit; la web ya
publicada es de ese commit, así que app y web quedan alineadas. **No
lanzar el workflow de nuevo desde `main` si ya hubo cambios** (`main`
avanzó desde la ejecución fallida): el lanzamiento nuevo sería de
otro commit, la guarda no tocará lo incompleto y tocará subir el
número o retirar a mano tag/Release. Relanzar solo vale si `main`
sigue exactamente en el mismo commit. Lo mismo si falla Pages:
reintentar en la misma ejecución, aún no hay tag. El resumen del job
que falla lo dice con estas palabras.

### Servidor primero, app después (obligatorio)

Si la versión toca el servidor, el servidor se publica **antes** que
la app, siempre, y de forma mecánica (decisiones 8 y 9 de Pablo,
1.0.60; el fallo que lo motivó: al publicar el servidor 1.0.46 la
lista de archivos del PR se hizo a mano, faltó el nuevo
`src/thumbnails.ts` y el servidor no arrancó hasta un segundo PR):

1. **Carpetas enteras desde el diff completo, nunca una lista a
   mano.** Las dos copias locales del servidor
   (`home-stuff-server-supabase` y `home-stuff-server-deploy`) deben
   quedar idénticas; la suite lo exige (`HS_REQUIRE_SOURCES=1 node
   tests/run.mjs`: copias idénticas, todo import relativo de `src/`
   resuelve, cada migración del journal tiene su `.sql` y al revés,
   fuentes `COPY` del `Dockerfile` presentes). El PR al repo del
   servidor sale del diff completo de la copia de despliegue:
   `src/`, `drizzle/`, `vendor/`, `scripts/`, `.github/` y los
   archivos de la raíz (`package.json`, `bun.lock`, `Dockerfile`,
   `render.yaml`, `tsconfig.json`, …), incluidas las bajas. La lista
   exacta de archivos a subir se genera de ese diff, no se escribe
   de memoria.
2. **Comprobación automática en el repo del servidor antes de
   fusionar.** El workflow `.github/workflows/check-server.yml` de
   ese repo corre en cada PR: el mismo chequeo de árbol completo
   (imports, journal, `COPY` de cada raíz de la huella, archivos de
   publicación que no se pueden olvidar —`render.yaml` con su
   `plan: free` y sin valores en claves secretas, el propio
   workflow— y la estructura real del workflow: disparadores
   pelados sin `branches:`/`types:` que los restrinjan, sin filtro
   de rutas, sin `if:` que apague pasos, sin `continue-on-error`
   ni `|| true`, permisos de solo lectura y cada paso como `run:`
   de verdad, no como texto en un `echo`: decisión 5 de la 1.0.62),
   `bun install --frozen-lockfile`, `bun x tsc --noEmit`, `bun build
   src/server.ts` (resuelve todos los imports: sin `thumbnails.ts`
   falla ahí, no en Render) y `docker build` con el `Dockerfile`
   que despliega Render. PR en rojo no se fusiona. No empujar
   directo a `main` sin PR: Render podría desplegar antes de que el
   chequeo termine.
   **Activación del chequeo obligatorio (decisión 3 de la 1.0.62;
   quedó pendiente en la 1.0.61 porque el código de GitHub
   caducó), en este orden exacto al publicar el servidor:**
   a. Abrir el PR del servidor y ver el chequeo `check` en verde
      ENTERO antes de fusionar (install y `docker build` en
      GitHub incluidos; si sale rojo por lockfile, imagen
      `oven/bun:1` o un límite de Docker Hub, distinguirlo del
      rojo bueno —un archivo que falta— antes de tocar nada).
   b. Con ese verde ya visto, activar en GitHub la protección de
      la rama `main` del repo del servidor (Settings → Branches):
      exigir PR para fusionar, marcar el chequeo `check` como
      obligatorio (required status check; aparece en la lista
      después de que el PR lo haya corrido una vez) y prohibir el
      push directo a `main`. Hace falta un código nuevo de GitHub
      si lo pide; no dejarlo a medias.
   c. Comprobar que la protección muerde: un PR de prueba en rojo
      (o el mismo PR con un fallo metido a propósito en una rama
      de prueba) NO se debe poder fusionar. Si se puede, la
      protección no está activada de verdad: no seguir.
   d. Fusionar el PR bueno y seguir con el paso 3. A partir de
      aquí, un workflow que no corre tampoco deja fusionar (sin
      correr no hay verde que exigir), que es lo que cierra el
      apagado silencioso de la decisión 5.
   Hasta completar a–c, la red sigue siendo voluntaria: publicar
   solo por PR con el chequeo en verde entero, como hasta ahora.
3. **Fusionar y esperar el despliegue de Render. Comprobar el
   generador de miniaturas (decisión 4 de la 1.0.62), en este
   orden:** a. log de arranque de Render: debe decir «miniaturas
   de fotos viejas: generador disponible (Bun.Image)» (o el
   equivalente con la alternativa gratuita); b. campo
   `imageEncoder` de `/health`: `"bun"` o `"sharp"` (la puerta del
   paso 4 avisa en voz alta si no, pero el log se mira igual la
   primera vez). Si dice «SIN generador» o `imageEncoder` viene
   nulo/ausente, no publicar la app hasta resolverlo con otra
   forma gratuita o aceptarlo en voz alta sabiendo que las listas
   seguirán con la foto grande y los formatos raros se
   rechazarán.
4. **Puerta `/health` con versión, acciones y huella exactas.**
   Antes de publicar la app:
   ```sh
   cd ~/workspace/home-stuff-apk
   node scripts/check-health.mjs
   ```
   Lo esperado (versión de `package.json` del servidor, número de
   acciones de su `src/actions.ts` y huella `codeFingerprint` de
   todo lo que entra en la imagen: `src/`, `drizzle/`, `vendor/`,
   `package.json`, `bun.lock`, `tsconfig.json`, `Dockerfile` y
   `render.yaml` —estos dos se copian dentro de la imagen justo
   para entrar en la huella, decisión 5 de la 1.0.62—) sale de la
   copia local, no se escribe a mano; antes de comparar, la puerta
   corre además el chequeo de árbol completo sobre esa copia
   (workflow no apagable, `plan: free`, líneas clave del
   `Dockerfile`), y reintenta mientras Render
   despierta/despliega. Si no sale en verde, **no se publica la
   app**: un `package.json` olvidado dejaría `/health` con la
   versión vieja, y olvidar la *modificación* de un archivo que ya
   existía (p. ej. `src/thumbnails.ts`, el `Dockerfile` o
   `render.yaml`) dejaría la huella distinta aunque la versión y
   las acciones cuadraran (decisiones 6 y 5). Lo que sigue fuera
   de la imagen (`.github/`, `scripts/`) no va en la huella: lo
   cubren el chequeo de árbol, el diff completo y el chequeo
   obligatorio del paso 2. La puerta también avisa en voz alta
   (sin bloquear por sí solo) si `imageEncoder` no es `"bun"` ni
   `"sharp"`, si el email no está configurado o si las fotos no
   van a Supabase Storage.
5. Solo entonces, publicar app+web (pasos siguientes).

Para publicar la app, en este orden exacto:

1. **Subir la versión en `package.json` y `package-lock.json`** a la
   versión nueva (en adelante, `<versión>`), sin ceros a la izquierda
   (nada de `1.08.0`: rompería el cálculo de `versionCode`).
2. **Regenerar los planos si el servidor cambió** (sección anterior)
   y dejar el cliente compilando contra ellos.
3. **Reconstruir `www/` con esa versión** (desde el artefacto):
   ```sh
   cd ~/workspace/ts-spaces/home-stuff
   BUILD_VERSION=<versión> bun ~/workspace/home-stuff-apk/build-client.mjs
   ```
   `BUILD_VERSION` tiene que ser igual a la versión de `package.json`:
   si no, el build falla y no toca `www/`.
4. **Correr la suite fija en local** (con el cliente y el servidor al
   lado, para que también corran la alarma de contrato y la lógica):
   ```sh
   cd ~/workspace/home-stuff-apk
   HS_REQUIRE_SOURCES=1 node tests/run.mjs
   ```
   Debe salir todo en verde: `www/` alcanzable desde `index.html` sin
   restos, versión y endpoint en el bundle principal, contrato y
   lógica. Si el bundle no lleva la versión nueva, es que `www/` no se
   reconstruyó: repetir el paso 3.
5. **Hacer commit y push a `main` de todo junto**: `www/`,
   `package.json`, `package-lock.json` y, si cambiaron,
   `.github/workflows/build-apk.yml`, `tests/`, `build-client.mjs`,
   `scripts/`, `capacitor.config.ts`, `resources/` y `updater.ts`.
   La lista exacta sale del diff completo, no de memoria (igual que
   en el servidor). Ojo con `updater.ts` (bajo 9 del code review
   1.0.61: faltaba en la lista del constructor de esa versión y no
   constaba si entró al final): comprobar en el diff que entra si
   cambió, y tras el push, que el `updater.ts` del repo coincide
   con el local (sha256); si el repo tuviera el viejo, la red de
   CI probaría el actualizador viejo en verde mientras `www/`
   lleva el nuevo incrustado. Subirlo en el mismo push, no
   republicar solo por eso.
   El workflow hace el resto: comprueba que la versión no está ya
   publicada, corre la suite, construye la APK, publica la web
   (GitHub Pages) desde el mismo `www/` y crea la Release con
   `app-debug.apk` sobre ese commit exacto.
6. **Si el workflow avisa de que la versión ya está publicada**, no se
   ha publicado nada: sube el número de versión (paso 1) y repite.

Dos pushes seguidos no crean dos publicaciones a la vez: el workflow
tiene `concurrency: build-apk` y el segundo espera en cola. Ojo: solo
queda un run pendiente por grupo, así que un tercer push cancela el
segundo en cola y esa versión intermedia puede no publicarse nunca
(la web saltaría de versión, sin romperse nada).

La APK se puede descargar de dos formas:

1. **Releases**: cada versión publicada crea una Release
   `v<versión de package.json>` con el archivo `app-debug.apk` adjunto.
2. **Actions**: en la pestaña *Actions* del repositorio, en la ejecución
   correspondiente, en el artefacto `home-stuff-debug-apk`.

## Instalar la APK en Android

1. Descarga `app-debug.apk` en el teléfono.
2. Ábrelo y permite «Instalar apps desconocidas» si el teléfono lo pide.
3. Es una APK de tipo debug firmada con el keystore estable del
   proyecto: se instala encima de la anterior sin desinstalar, y no es
   una publicación de Google Play.

## Versión web

La misma app funciona como web pública en GitHub Pages, con cuenta y
guardado de datos igual que la APK (salen del mismo `www/` y hablan
con el mismo servidor), y como app instalable desde el navegador
(«Añadir a pantalla de inicio», en iPhone desde Safari).
