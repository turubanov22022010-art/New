#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
sdk=${ANDROID_HOME:?Set ANDROID_HOME to Android SDK}
tools=$sdk/build-tools/35.0.0
android=$sdk/platforms/android-35/android.jar
: "${SC_KEYSTORE:?Set SC_KEYSTORE to your own signing keystore path}"
: "${SC_ALIAS:?Set SC_ALIAS to your key alias}"
# Веб-приложение: ../streamcut, корень репозитория (..) или SC_WEB=каталог.
web=${SC_WEB:-}
if [ -z "$web" ]; then
  if [ -d ../streamcut ]; then web=../streamcut; elif [ -f ../index.html ]; then web=..; else
    echo "Не найдено веб-приложение: ../streamcut или ../index.html (или задайте SC_WEB=каталог)" >&2; exit 1
  fi
fi
npm --prefix "$web" run build
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{classes,dex,assets}
cp -r "$web"/{demo.mp4,editor-ru.js,editor.css,gateway.css,mark.svg,inter-{latin,cyrillic}-wght-normal.woff2,montserrat-{latin,cyrillic}-900-italic.woff2,ru-022.tar.gz,speech-license.txt,speech.css,styles.css,theme.js,vosk-008.js,licenses} save.js "$work/assets/"
python3 - "$work/assets/index.html" "$web/index.html" <<'PY'
from pathlib import Path
import sys
src=Path(sys.argv[2]).read_text()
marker='<!-- Android bridge -->'
assert src.count(marker)==1
Path(sys.argv[1]).write_text(src.replace(marker,'<script src="save.js" defer></script>'))
PY
node --check save.js
javac --release 11 -Xlint:all -Werror -cp "$android" -d "$work/classes" src/*.java
"$tools/d8" --release --min-api 29 --lib "$android" --output "$work/dex" "$work"/classes/app/yohohoj/streamcut/*.class
"$tools/aapt2" compile --dir res -o "$work/res.zip"
"$tools/aapt2" link -I "$android" --manifest AndroidManifest.xml -A "$work/assets" -0 gz -0 mp4 -o "$work/base.apk" "$work/res.zip"
python3 - "$work" <<'PY'
from zipfile import ZipFile,ZIP_DEFLATED
from pathlib import Path
import sys
root=Path(sys.argv[1])
with ZipFile(root/'base.apk','a',compression=ZIP_DEFLATED) as apk:
    apk.write(root/'dex/classes.dex','classes.dex')
PY
"$tools/zipalign" -f 4 "$work/base.apk" "$work/aligned.apk"
"$tools/apksigner" sign --ks "$SC_KEYSTORE" --ks-key-alias "$SC_ALIAS" --ks-pass "pass:${SC_STORE_PASS:?Set SC_STORE_PASS}" --key-pass "pass:${SC_KEY_PASS:-$SC_STORE_PASS}" --v2-signing-enabled true --v3-signing-enabled true --v4-signing-enabled false --out StreamCut-1.2.0.apk "$work/aligned.apk"
"$tools/apksigner" verify StreamCut-1.2.0.apk
