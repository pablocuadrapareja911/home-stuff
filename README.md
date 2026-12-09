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
Actions, que instala Node 20, Java 17 y el Android SDK, añade la plataforma
Android con Capacitor y construye una APK debug (`assembleDebug`, sin firmar).

La APK se puede descargar de dos formas:

1. **Releases**: cada compilación crea una Release `v1.0.<nº de ejecución>`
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
