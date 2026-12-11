#!/usr/bin/env python3
"""Comprueba el AndroidManifest.xml binario (AXML) de una APK y
enseña los atributos del elemento <application> (allowBackup,
debuggable, ...). Sin dependencias: solo la librería estándar.

Uso: python3 check-apk-manifest.py ruta/a/app-debug.apk
Sale con código 0 solo si android:allowBackup es "false" y
android:debuggable es "false" o no está (S-5); si no, sale con
código 1 para que el build falle. Debuggable ausente también es
correcto: Android solo considera depurable la app si el atributo
está presente y es "true". AGP inyecta el valor desde el build type
(`debug { debuggable false }` en build.gradle), pero si alguna
versión de AGP omite el atributo cuando es false, ausente no debe
tumbar el build. En cambio allowBackup ausente significa true por
defecto, así que ese sí se exige explícito en "false".
"""
import struct
import sys
import zipfile

TYPE_STRING = 0x03
TYPE_INT_BOOLEAN = 0x12


def read_strings(data, off):
    _type, _header_size, size = struct.unpack_from("<HHI", data, off)
    string_count, _style_count, _flags, strings_start, _styles_start = struct.unpack_from(
        "<IIIII", data, off + 8
    )
    is_utf8 = bool(_flags & 0x100)
    offsets = struct.unpack_from(f"<{string_count}I", data, off + 28)
    strings = []
    base = off + strings_start
    for o in offsets:
        p = base + o
        if is_utf8:
            ln = data[p]
            p += 1
            if ln & 0x80:
                ln = ((ln & 0x7F) << 8) | data[p]
                p += 1
            ln2 = data[p]
            p += 1
            if ln2 & 0x80:
                p += 1
            s = data[p : p + ln2].decode("utf-8", "replace")
        else:
            ln = struct.unpack_from("<H", data, p)[0]
            p += 2
            if ln & 0x8000:
                ln = ((ln & 0x7FFF) << 16) | struct.unpack_from("<H", data, p)[0]
                p += 2
            s = data[p : p + ln * 2].decode("utf-16-le", "replace")
        strings.append(s)
    return strings, off + size


def parse_axml(data):
    _magic, _file_size = struct.unpack_from("<HI", data, 0)
    strings, off = read_strings(data, 8)
    while off < len(data):
        ctype, _hsize, csize = struct.unpack_from("<HHI", data, off)
        if ctype == 0x0180:  # mapa de recursos
            off += csize
            continue
        break
    result = {}
    while off < len(data):
        ctype, _hsize, csize = struct.unpack_from("<HHI", data, off)
        if ctype == 0x0102:  # start element
            (ns, name, _attr_start, _attr_size, attr_count, _id_idx,
             _class_idx, _style_idx) = struct.unpack_from(
                "<IIHHHHHH", data, off + 16
            )
            attrs = {}
            aoff = off + 36
            for _ in range(attr_count):
                ans, aname, _raw = struct.unpack_from("<III", data, aoff)
                _size, _res0, atype, avalue = struct.unpack_from(
                    "<HBBI", data, aoff + 12
                )
                key = strings[aname] if aname < len(strings) else f"#{aname}"
                if atype == TYPE_STRING:
                    val = strings[avalue] if avalue < len(strings) else f"#{avalue}"
                elif atype == TYPE_INT_BOOLEAN:
                    val = "true" if avalue else "false"
                elif atype == 0x10:  # int dec
                    val = str(avalue if avalue < 0x80000000 else avalue - 0x100000000)
                elif atype == 0x01:  # reference
                    val = f"@{avalue:#x}"
                else:
                    val = f"<tipo {atype:#x}={avalue}>"
                attrs[key] = val
                aoff += 20
            el = strings[name] if name < len(strings) else f"#{name}"
            result.setdefault(el, []).append(attrs)
        off += csize
    return result


def main():
    path = sys.argv[1]
    if path.endswith(".apk"):
        with zipfile.ZipFile(path) as z:
            data = z.read("AndroidManifest.xml")
    else:
        data = open(path, "rb").read()
    parsed = parse_axml(data)
    app = (parsed.get("application") or [{}])[0]
    # Los nombres vienen sin el prefijo android: (el namespace va aparte).
    allow_backup = app.get("allowBackup", "(no está)")
    debuggable = app.get("debuggable", "(no está)")
    print(f"android:allowBackup = {allow_backup}")
    print(f"android:debuggable = {debuggable}")
    # allowBackup ausente significa true por defecto: se exige
    # explícito en "false". Debuggable ausente significa no
    # depurable (Android solo depura si el atributo es "true").
    if allow_backup != "false":
        print(
            "ERROR: la APK no lleva android:allowBackup=false "
            "(S-5). Revisa scripts/harden-android.py.",
            file=sys.stderr,
        )
        sys.exit(1)
    if debuggable not in ("false", "(no está)"):
        print(
            "ERROR: la APK lleva android:debuggable=true "
            "(S-5). Revisa scripts/harden-android.py.",
            file=sys.stderr,
        )
        sys.exit(1)
    if debuggable == "(no está)":
        print("Nota: android:debuggable no aparece en el manifiesto de la APK (ausente = no depurable).")


if __name__ == "__main__":
    main()
