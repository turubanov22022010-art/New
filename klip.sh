#!/data/data/com.termux/files/usr/bin/bash
# klip - одна команда на каждый день.
# Сам находит видео, сам проверяет, сам режет.
set -u
RED=$'\033[31m'; GRN=$'\033[32m'; YEL=$'\033[33m'; OFF=$'\033[0m'
die(){ echo; echo "${RED}СТОП: $*${OFF}"; echo; exit 1; }

APP_DIR="$HOME/clipper"
MEDIA="$HOME/storage/shared/Clipper"
VHOD="$MEDIA/vhod"
OUT="$MEDIA/out"
CFG="$APP_DIR/clipper.config.json"

[ -f "$APP_DIR/clipper.py" ] || die "клиппер не установлен. Запусти установку: bash ~/clipper/ustanovka.sh"
[ -f "$CFG" ] || die "нет файла настроек. Запусти установку заново: bash ~/clipper/ustanovka.sh"
mkdir -p "$VHOD" "$OUT" "$MEDIA/ad"

AD=$(python -c "import json,sys;print(json.load(open(sys.argv[1]))['ad_file'])" "$CFG" 2>/dev/null)
if [ ! -s "$AD" ]; then
  echo "${RED}Нет рекламного ролика.${OFF}"
  echo "Положи свой ролик сюда (через файловый менеджер телефона):"
  echo "   Внутренняя память / Clipper / ad / ad.mp4"
  exit 1
fi

# свободное место
FREE=$(df -m "$MEDIA" 2>/dev/null | awk 'NR==2{print $4}')
[ -n "${FREE:-}" ] && [ "$FREE" -lt 1500 ] && echo "${YEL}Внимание: на телефоне меньше 1.5 ГБ свободно, рендер может упасть.${OFF}"

SRC="${1:-}"
if [ -z "$SRC" ]; then
  # самое новое видео в папке vhod
  SRC=$(ls -1t "$VHOD"/*.mp4 "$VHOD"/*.MP4 "$VHOD"/*.mov "$VHOD"/*.MOV "$VHOD"/*.mkv "$VHOD"/*.webm 2>/dev/null | head -n1)
  if [ -z "$SRC" ]; then
    # вдруг кинул в Загрузки
    SRC=$(ls -1t "$HOME/storage/shared/Download"/*.mp4 "$HOME/storage/shared/Download"/*.MP4 2>/dev/null | head -n1)
    [ -n "$SRC" ] && echo "${YEL}В папке vhod пусто, беру самое свежее видео из Загрузок.${OFF}"
  fi
fi
if [ -z "$SRC" ]; then
  echo "${RED}Не нашёл видео.${OFF}"
  echo "Положи видео сюда:  Внутренняя память / Clipper / vhod"
  echo "и напиши снова:  klip"
  echo "Или сразу ссылкой на СВОЁ видео:  klip https://youtu.be/xxxx"
  exit 1
fi

case "$SRC" in
  http*) echo "${GRN}Беру по ссылке:${OFF} $SRC" ;;
  *) echo "${GRN}Беру видео:${OFF} $(basename "$SRC")"
     D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$SRC" 2>/dev/null | cut -d. -f1)
     [ -n "${D:-}" ] && echo "Длина: $((D/60)) мин $((D%60)) сек, примерно $(( D/60 + 1 )) клипов, рендер ~$(( (D/60+1)*4 )) мин." ;;
esac

MODE="--fast"
case "${2:-}" in
  kachestvo|hd|--hd) MODE="" ;;
esac
[ "${1:-}" = "kachestvo" ] && { MODE=""; }

echo
CLIPPER_AUTO=1 python "$APP_DIR/clipper.py" "$SRC" --config "$CFG" --yes $MODE
RC=$?
echo
if [ $RC -ne 0 ]; then
  echo "${RED}Рендер остановился. Текст ошибки выше.${OFF}"
  echo "Чаще всего: кончилось место на телефоне, или битый файл видео."
  exit $RC
fi

N=$(ls -1 "$OUT"/*.mp4 2>/dev/null | wc -l)
echo "${GRN}=========================================${OFF}"
echo "${GRN} ГОТОВО. Клипов в папке: $N${OFF}"
echo "${GRN}=========================================${OFF}"
echo "Лежат здесь (видно из галереи):"
echo "   Внутренняя память / Clipper / out"
echo
echo "Залить в черновики TikTok:   zalit"
