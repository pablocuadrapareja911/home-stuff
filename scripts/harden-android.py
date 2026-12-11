#!/usr/bin/env python3
"""Parche S-5 para el proyecto Android generado por `cap add android`
(se genera desde cero en cada build, así que el arreglo vive en el
workflow, no en archivos versionados):

- AndroidManifest.xml: android:allowBackup="false" (antes "true":
  Android restauraba datos viejos tras reinstalar, sospecha
  principal de la pantalla negra) y NUNCA android:debuggable.
- build.gradle: el build type debug pone debuggable=true por
  defecto y ese valor INYECTADO por AGP gana al manifiesto y es el
  que acaba en la APK. Se apaga aquí con un bloque debug
  (`debuggable false`): es la vía correcta y sin lint.

Por qué debuggable NO va en el manifiesto: el lint de Android
(HardcodedDebugMode) considera un error FATAL escribir
android:debuggable en el manifiesto ("Avoid hardcoding the debug
mode; leaving it out allows debug and release builds to
automatically assign one") y la tarea :app:lintVitalDebug aborta
la compilación antes de producir la APK — eso tumbó el Build APK
nº 36 de la v1.0.36. Si el manifiesto trajera ya un
android:debuggable (alguna plantilla futura), se elimina: dejarlo
fuera es lo que pide el lint y el build type decide el valor final.

Idempotente: se puede correr dos veces sin duplicar nada.
Uso: python3 harden-android.py [dir-android]"""
import re
import sys
from pathlib import Path

android_dir = Path(sys.argv[1] if len(sys.argv) > 1 else "android")

manifest = android_dir / "app/src/main/AndroidManifest.xml"
text = manifest.read_text()
# allowBackup: cambiar el true por false; si no está el atributo,
# añadirlo a <application>.
if 'android:allowBackup="true"' in text:
    text = text.replace('android:allowBackup="true"', 'android:allowBackup="false"')
elif "android:allowBackup=" not in text:
    text = text.replace("<application", '<application android:allowBackup="false"', 1)
# debuggable: NO escribirlo en el manifiesto. El lint de Android
# (HardcodedDebugMode) lo prohíbe y aborta el build; el valor final
# lo decide el build type en build.gradle (ver abajo). Si el
# manifiesto trajera uno (plantilla futura), quitarlo.
text = re.sub(r'\s+android:debuggable="[^"]*"', "", text)
manifest.write_text(text)

gradle = android_dir / "app/build.gradle"
g = gradle.read_text()
if "debuggable false" not in g:
    g2, n = re.subn(
        r"buildTypes\s*\{",
        "buildTypes {\n        debug {\n            debuggable false\n        }",
        g,
        count=1,
    )
    if n != 1:
        print("ERROR: no se encontró el bloque buildTypes en app/build.gradle", file=sys.stderr)
        sys.exit(1)
    gradle.write_text(g2)

# Verificación: fallar si algo no quedó como debe.
m = manifest.read_text()
assert 'android:allowBackup="false"' in m, "allowBackup no quedó en false"
assert "android:debuggable=" not in m, "el manifiesto no debe llevar android:debuggable (lo prohíbe el lint)"
assert "debuggable false" in gradle.read_text(), "debuggable false no quedó en build.gradle"
print("OK: allowBackup=false en el manifiesto, debuggable=false vía build.gradle (sin android:debuggable en el manifiesto)")
