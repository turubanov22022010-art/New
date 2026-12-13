#!/bin/bash
# Готовит окружение смоука streamcut-android/test.cjs:
#   check/assets/ — файлы веб-приложения (index.html с внедрённым save.js,
#                   как это делает build.sh), модель Vosk и её архив;
#   ../speech.mp4 — фикстура с русской речью (настоящая запись; синтетическая
#                   речь espeak-ng распознаётся честным «Слова не распознаны»).
# Запускать из каталога streamcut-android/. Веб-приложение ищется в ../streamcut,
# затем в корне репозитория (../), иначе задайте SC_WEB=каталог.
set -euo pipefail
cd "$(dirname "$0")"
web=${SC_WEB:-}
if [ -z "$web" ]; then
  if [ -d ../streamcut ]; then web=../streamcut; elif [ -f ../index.html ]; then web=..; else
    echo "Не найдено веб-приложение: ../streamcut или ../index.html (или задайте SC_WEB=каталог)" >&2; exit 1
  fi
fi
mkdir -p check/assets
cp "$web"/{demo.mp4,editor-ru.js,editor.css,gateway.css,mark.svg,theme.js,vosk-008.js,ru-022.tar.gz} check/assets/
cp "$web"/*.woff2 "$web"/*.css check/assets/
python3 - "$web/index.html" check/assets/index.html <<'PY'
from pathlib import Path
import sys
src = Path(sys.argv[1]).read_text()
marker = '<!-- Android bridge -->'
assert src.count(marker) == 1, 'marker not found in index.html'
Path(sys.argv[2]).write_text(src.replace(marker, '<script src="save.js" defer></script>'))
PY
cp save.js check/assets/
echo 'Готово. Положите ../speech.mp4 и запустите: NODE_PATH=<web>/node_modules node test.cjs'
