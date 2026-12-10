#!/data/data/com.termux/files/usr/bin/bash
# zalit - заливка готовых клипов в черновики TikTok
set -u
RED=$'\033[31m'; GRN=$'\033[32m'; YEL=$'\033[33m'; OFF=$'\033[0m'
APP_DIR="$HOME/clipper"
OUT="$HOME/storage/shared/Clipper/out"
TCFG="$APP_DIR/tiktok.config.json"

if [ ! -f "$TCFG" ] || ! grep -q '"refresh_token": *"[^"]' "$TCFG" 2>/dev/null; then
  echo "${YEL}TikTok ещё не подключён.${OFF}"
  echo "Подключение одноразовое, делается на сайте TikTok и занимает минут 15."
  echo "Пошагово написано в файле instrukciya-android.txt, ЧАСТЬ 9."
  echo
  echo "Пока не подключён, клипы можно залить руками из галереи:"
  echo "   Внутренняя память / Clipper / out"
  exit 1
fi
python "$APP_DIR/tiktok_upload.py" --all --out-dir "$OUT"
