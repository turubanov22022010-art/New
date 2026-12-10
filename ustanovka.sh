#!/data/data/com.termux/files/usr/bin/bash
# ustanovka.sh - ставит всё сам. Запускать один раз.
# Повторный запуск безопасен: уже сделанное пропускается.
set -u
RED=$'\033[31m'; GRN=$'\033[32m'; YEL=$'\033[33m'; OFF=$'\033[0m'
step(){ echo; echo "${YEL}==> $*${OFF}"; }
ok(){   echo "${GRN}  готово: $*${OFF}"; }
die(){  echo; echo "${RED}СТОП: $*${OFF}"; echo; exit 1; }

HOME_DIR="$HOME"
APP_DIR="$HOME_DIR/clipper"
WCPP="$HOME_DIR/whisper.cpp"
SHARED="$HOME_DIR/storage/shared"
MEDIA="$SHARED/Clipper"

echo "Установка клиппера. Ничего вводить не нужно, кроме одного разрешения."
echo "Займёт 10-25 минут, телефон не выключай."

step "1/8 Проверяю, что это Termux"
command -v pkg >/dev/null 2>&1 || die "это не Termux. Поставь Termux из F-Droid (версия из Play Store сломана)."
ok "Termux на месте"

step "2/8 Обновляю список пакетов"
yes | pkg update -y >/dev/null 2>&1
yes | pkg upgrade -y >/dev/null 2>&1
ok "список обновлён"

step "3/8 Ставлю программы (ffmpeg, python, git, cmake)"
yes | pkg install -y ffmpeg python git cmake clang make wget >/dev/null 2>&1
for b in ffmpeg ffprobe python git cmake; do
  command -v "$b" >/dev/null 2>&1 || die "не поставился $b. Проверь интернет и запусти установку снова."
done
ok "ffmpeg, python, git, cmake"

step "4/8 Открываю доступ к памяти телефона"
if [ ! -d "$SHARED" ]; then
  echo "  Сейчас Android спросит разрешение на доступ к файлам. Нажми РАЗРЕШИТЬ."
  termux-setup-storage >/dev/null 2>&1
  for i in $(seq 1 30); do [ -d "$SHARED" ] && break; sleep 1; done
fi
[ -d "$SHARED" ] || die "нет доступа к памяти. Запусти: termux-setup-storage и нажми Разрешить, потом запусти установку снова."
mkdir -p "$MEDIA/ad" "$MEDIA/out" "$MEDIA/vhod"
ok "папки созданы: Clipper/vhod, Clipper/ad, Clipper/out"

step "5/8 Качаю скрипты"
mkdir -p "$APP_DIR"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only >/dev/null 2>&1 && ok "скрипты обновлены" || echo "  обновить не вышло, оставляю что есть"
else
  git clone --depth 1 https://github.com/turubanov22022010-art/New "$APP_DIR" >/dev/null 2>&1 \
    || die "не скачались скрипты. Проверь интернет."
  ok "скрипты скачаны"
fi
[ -f "$APP_DIR/clipper.py" ] || die "в папке нет clipper.py"

step "6/8 Ставлю yt-dlp (для ссылок на свои видео)"
pip install --quiet --upgrade yt-dlp >/dev/null 2>&1 && ok "yt-dlp" || echo "  yt-dlp не встал: ссылки не будут работать, файлы будут"

step "7/8 Собираю распознавание речи (whisper.cpp). Это самый долгий шаг."
MODEL="$WCPP/models/ggml-base.bin"
BIN=""
if [ -d "$WCPP/.git" ]; then git -C "$WCPP" pull --ff-only >/dev/null 2>&1; else
  git clone --depth 1 https://github.com/ggml-org/whisper.cpp "$WCPP" >/dev/null 2>&1 \
    || git clone --depth 1 https://github.com/ggerganov/whisper.cpp "$WCPP" >/dev/null 2>&1 \
    || echo "  whisper.cpp не скачался"
fi
if [ -d "$WCPP" ]; then
  echo "  собираю, 5-20 минут..."
  ( cd "$WCPP" && cmake -B build -DCMAKE_BUILD_TYPE=Release >/dev/null 2>&1 \
    && cmake --build build -j"$(nproc 2>/dev/null || echo 4)" >/dev/null 2>&1 )
  for c in "$WCPP/build/bin/whisper-cli" "$WCPP/build/bin/main" "$WCPP/main"; do
    [ -x "$c" ] && BIN="$c" && break
  done
  if [ -n "$BIN" ]; then
    ok "собрано"
    if [ ! -s "$MODEL" ]; then
      echo "  качаю языковую модель, 142 МБ..."
      mkdir -p "$WCPP/models"
      wget -q -O "$MODEL" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin \
        || { bash "$WCPP/models/download-ggml-model.sh" base >/dev/null 2>&1; }
    fi
    [ -s "$MODEL" ] && ok "модель на месте" || { echo "  ${RED}модель не скачалась${OFF}"; BIN=""; }
  else
    echo "  ${RED}собрать не удалось${OFF}"
  fi
fi

step "8/8 Пишу файл настроек"
CFG="$APP_DIR/clipper.config.json"
if [ -f "$CFG" ]; then
  ok "настройки уже есть, не трогаю"
else
python - "$CFG" "$MEDIA" "$BIN" "$MODEL" <<'PY'
import json, sys, os
cfg_path, media, binp, model = sys.argv[1:5]
cfg = {
  "ad_file": os.path.join(media, "ad", "ad.mp4"),
  "out_dir": os.path.join(media, "out"),
  "clip_seconds": 60, "snap_window": 3.0, "crop_ratio": [3, 4],
  "blur_strength": 10, "whisper_lang": "ru",
  "whisper_backend": "cpp" if binp else "none",
  "whisper_cpp_bin": binp or "whisper-cli",
  "whisper_cpp_model": model,
  "sub_fontsize": 54, "chroma_color": "0x00FF00",
  "chroma_similarity": 0.18, "chroma_blend": 0.08,
  "ad_scale": 0.92, "min_tail": 15,
  "preset": "veryfast", "crf": 23, "threads": 0,
  "out_height": 1920, "jobs": 1,
}
open(cfg_path, "w", encoding="utf-8").write(json.dumps(cfg, ensure_ascii=False, indent=2))
print("  настройки записаны")
PY
fi

# ярлыки: команды klip и zalit из любого места
mkdir -p "${PREFIX:-/usr}/bin"
for pair in "klip.sh:klip" "zalit.sh:zalit"; do
  f="${pair%%:*}"; n="${pair##*:}"
  if [ -f "$APP_DIR/$f" ]; then
    cp "$APP_DIR/$f" "${PREFIX:-/usr}/bin/$n" 2>/dev/null && chmod +x "${PREFIX:-/usr}/bin/$n" && ok "команда $n готова"
  fi
done
chmod +x "$APP_DIR"/*.sh 2>/dev/null

echo
echo "${GRN}=========================================${OFF}"
echo "${GRN} ВСЁ УСТАНОВЛЕНО${OFF}"
echo "${GRN}=========================================${OFF}"
[ -z "$BIN" ] && echo "${YEL}Субтитров не будет: распознавание речи не собралось. Клипы делаться будут.${OFF}"
echo
echo "Осталось одно, это сделать можно только руками:"
echo "  положи свою рекламу в файловом менеджере телефона:"
echo "     Внутренняя память / Clipper / ad / ad.mp4"
echo
echo "Дальше каждый раз: кидаешь видео в Clipper/vhod и пишешь одно слово:"
echo
echo "     klip"
echo
