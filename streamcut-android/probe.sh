#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
android() { timeout 45 adb -s emulator-5554 "$@"; }
stop=$((SECONDS+720))
while [[ $(android shell getprop sys.boot_completed | tr -d '\r') != 1 ]]; do
  if (( SECONDS >= stop )); then echo 'Android emulator boot timeout'; exit 2; fi
  sleep 15
done
echo 'Emulator booted'
android shell getprop ro.build.version.release
timeout 150 adb -s emulator-5554 install -r StreamCut-1.0.0.apk
android shell pm path app.yohohoj.streamcut
android shell input keyevent KEYCODE_WAKEUP
android shell wm dismiss-keyguard
android shell am start -n app.yohohoj.streamcut/.EditorActivity
sleep 40
android shell pidof app.yohohoj.streamcut
android shell dumpsys activity activities | grep -E 'topResumedActivity|app.yohohoj.streamcut' | head -16
android exec-out screencap -p > check/android.png
echo 'done'
