#!/usr/bin/env python3
"""Parche S-5 para el proyecto Android generado por `cap add android`
(se genera desde cero en cada build, así que el arreglo vive en el
workflow, no en archivos versionados):

- AndroidManifest.xml: android:allowBackup="false" (antes "true":
  Android restauraba datos viejos tras reinstalar, sospecha
  principal de la pantalla negra) y android:debuggable="false".
- build.gradle: el build type debug pone debuggable=true por
  defecto y ese valor INYECTADO por AGP gana al manifiesto, así que
  además hay que apagarlo aquí con un bloque debug.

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
# debuggable: el manifiesto solo no basta (lo inyecta el build type),
# pero se deja también en false por si AGP lo respeta.
if "android:debuggable=" not in text:
    text = text.replace("<application", '<application android:debuggable="false"', 1)
elif 'android:debuggable="true"' in text:
    text = text.replace('android:debuggable="true"', 'android:debuggable="false"')
manifest.write_text(text)

gradle = android_dir / "app/build.gradle"
g = gradle.read_text()
if "debuggable false" not in g:
    g = g.replace(
        "buildTypes {",
        "buildTypes {\n        debug {\n            debuggable false\n        }",
        1,
    )
    gradle.write_text(g)

# Verificación: fallar si algo no quedó como debe.
m = manifest.read_text()
assert 'android:allowBackup="false"' in m, "allowBackup no quedó en false"
assert 'android:debuggable="false"' in m, "debuggable no quedó en false en el manifiesto"
assert "debuggable false" in gradle.read_text(), "debuggable false no quedó en build.gradle"
print("OK: allowBackup=false y debuggable=false")
