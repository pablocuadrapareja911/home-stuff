# Home Stuff

Home Stuff es la aplicación para gestionar una casa compartida: inventario de
alimentos y productos del hogar, lista de la compra compartida, recetario,
planificador semanal de comidas y perfiles nutricionales individuales.

Todo está conectado: comprar suma al inventario, preparar una receta lo
descuenta (solo con confirmación), y el inventario determina qué recetas se
pueden preparar. Cuando un producto baja al 20 % (configurable) aparece en
«A punto de acabarse».

## Este repositorio

Este es el único repositorio de Home Stuff. Contiene la app web (`www/`)
empaquetada con [Capacitor](https://capacitorjs.com/) para Android.

- `www/` — la app web construida (`index.html` + `assets/`), la misma
  para la web y para la APK.
- `capacitor.config.ts` — configuración de Capacitor (`com.homestuff.app`).
- `.github/workflows/build-apk.yml` — publicación automática única:
  APK y web al unísono (ver abajo). No hay otro workflow de publicación.
- `tests/run.mjs` — suite fija (`npm test`): chequeo de bundles de
  `www/` por alcanzabilidad desde `index.html`, alarma de contrato
  cliente↔servidor real y lógica del cliente. El workflow la corre
  antes de publicar la APK y antes de publicar la web.

## Cómo se construye la APK

Cada push a la rama `main` que toque lo publicado (`www/`,
`package.json`, el workflow, `scripts/`, `tests/`, recursos…) dispara el
workflow **Publicar Home Stuff (APK + web)** en GitHub Actions; un push
solo de documentación no reconstruye nada. El workflow instala Node 22,
Java 21 y el Android SDK, añade la plataforma Android con Capacitor y
construye una APK debug (`assembleDebug`, firmada con el keystore
estable desde la v1.0.33, para que las actualizaciones se instalen
encima sin desinstalar).

La app web (`www/`) se construye en local con `bun ./build-client.mjs`
desde el artefacto (el artefacto declara `packageManager: bun@1.3.10`
en su `package.json`; usa esa versión de Bun o una compatible). Ese
script incrusta la **versión instalada** que usa el actualizador
dentro de la app para decidir si hay una versión nueva, construye en un
temporal único por proceso y solo sustituye `www/` si todo sale bien,
avisando en voz alta si `BUILD_VERSION` no coincide con `package.json`
o si el endpoint no es el de producción.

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

## Cómo se publica una versión nueva (app y web al unísono)

La web y la APK salen SIEMPRE del mismo `www/` commiteado, y el tag de
la Release sale del `package.json` commiteado. Hay UN solo workflow
(`.github/workflows/build-apk.yml`) con jobs dependientes
`check -> build (APK) -> pages (web) -> release (APK)`: si el chequeo o
la APK fallan, no sale ni web ni Release; la web va antes que la
Release para poder reintentar si Pages falla (aún no hay tag), y la
Release cierra la publicación. Ambos jobs de publicación corren
`node tests/run.mjs` antes de publicar.

**Una versión ya publicada no se sustituye nunca**: si el tag
`v<package.json>` ya existe, el workflow no publica nada (ni APK ni
web) y termina en verde con un aviso bien visible. Para publicar hay
que subir el número de versión.

Para publicar, en este orden exacto:

1. **Subir la versión en `package.json` y `package-lock.json`**
   (p. ej. de `1.0.56` a `1.0.57`).
2. **Reconstruir `www/` con esa versión** (desde el artefacto):
   ```sh
   cd ~/workspace/ts-spaces/home-stuff
   BUILD_VERSION=v1.0.57 bun ~/workspace/home-stuff-apk/build-client.mjs
   ```
   `BUILD_VERSION` tiene que ser igual a la versión de `package.json`
   (el script avisa en voz alta si no).
3. **Correr la suite fija en local** (con el cliente y el servidor al
   lado, para que también corran la alarma de contrato y la lógica):
   ```sh
   cd ~/workspace/home-stuff-apk
   HS_REQUIRE_SOURCES=1 node tests/run.mjs
   ```
   Debe salir todo en verde: `www/` alcanzable desde `index.html` sin
   restos, versión y endpoint en el bundle principal, contrato y
   lógica. Si el bundle no lleva la versión nueva, es que `www/` no se
   reconstruyó: repetir el paso 2.
4. **Hacer commit y push a `main` de todo junto**: `www/`,
   `package.json`, `package-lock.json` y, si cambiaron,
   `.github/workflows/build-apk.yml`, `tests/`, `build-client.mjs`,
   `scripts/`, `capacitor.config.ts`, `resources/` y `updater.ts`.
   El workflow hace el resto: comprueba que el tag de esa versión no
   existe, corre la suite, construye la APK, publica la web (GitHub
   Pages) desde el mismo `www/` y crea la Release `v1.0.57` con
   `app-debug.apk`.
5. **Si el workflow avisa de que la versión ya está publicada**, no se
   ha publicado nada: sube el número de versión (paso 1) y repite.

Dos pushes seguidos no crean dos publicaciones: el workflow tiene
`concurrency: build-apk` y el segundo espera a que termine el primero.

La APK se puede descargar de dos formas:

1. **Releases**: cada compilación crea una Release `v<versión de package.json>`
   con el archivo `app-debug.apk` adjunto.
2. **Actions**: en la pestaña *Actions* del repositorio, en la ejecución
   correspondiente, en el artefacto `home-stuff-debug-apk`.

## Instalar la APK en Android

1. Descarga `app-debug.apk` en el teléfono.
2. Ábrelo y permite «Instalar apps desconocidas» si el teléfono lo pide.
3. Es una APK debug sin firmar: sirve para probar la app, no es una
   publicación de Google Play.

## Versión web

La misma app también funciona como web pública (sin guardado de datos) y
como app instalable desde el navegador («Añadir a pantalla de inicio»).
