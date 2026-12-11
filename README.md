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

- `www/index.html` — la app web completa (un solo archivo, sin servidor).
- `capacitor.config.ts` — configuración de Capacitor (`com.homestuff.app`).
- `.github/workflows/build-apk.yml` — compilación automática de la APK.

## Cómo se construye la APK

Cada push a la rama `main` dispara el workflow **Build APK** en GitHub
Actions, que instala Node 22, Java 21 y el Android SDK, añade la plataforma
Android con Capacitor y construye una APK debug (`assembleDebug`, firmada
con el keystore estable desde la v1.0.33, para que las actualizaciones se
instalen encima sin desinstalar).

La app web (`www/`) se construye en local con `bun ./build-client.mjs`
desde el artefacto. Ese script incrusta la **versión instalada** que usa
el actualizador dentro de la app para decidir si hay una versión nueva.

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
la Release sale del `package.json` commiteado. Para publicar, en este
orden exacto:

1. **Subir la versión en `package.json`** (p. ej. de `1.0.25` a `1.0.26`).
2. **Reconstruir `www/` con esa versión** (desde el artefacto):
   ```sh
   cd ~/workspace/ts-spaces/home-stuff
   BUILD_VERSION=v1.0.26 bun ~/workspace/home-stuff-apk/build-client.mjs
   ```
   `BUILD_VERSION` tiene que ser igual a la versión de `package.json`.
   Si no se pasa, el script usa `package.json` como respaldo, pero
   conviene pasarla explícita para que no haya dudas.
3. **Comprobar que el bundle lleva la versión nueva**:
   ```sh
   grep -r -F '"1.0.26"' ~/workspace/home-stuff-apk/www/assets/*.js
   ```
4. **Hacer commit de `package.json` y de `www/` juntos y push a `main`**.
   El workflow hace el resto: lee la versión de `package.json`, comprueba
   que el bundle la lleva incrustada (si no, falla ANTES de crear la
   Release), construye la APK y crea la Release `v1.0.26` con el archivo
   `app-debug.apk`. La web (GitHub Pages) se publica desde el mismo
   `www/`, así que app y web van al unísono.
5. **Si el workflow falla en la comprobación de versión**, es que el
   `www/` commiteado no se reconstruyó con la versión nueva: repetir
   los pasos 2-4.

Dos pushes seguidos no crean dos Releases: el workflow tiene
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
