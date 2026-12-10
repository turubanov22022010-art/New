#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tiktok_upload.py - заливает готовый клип в ЧЕРНОВИКИ TikTok (inbox).
Публикации не происходит: клип падает в раздел "Входящие" в приложении TikTok,
ты открываешь, смотришь, дописываешь и публикуешь сам.

Нужен файл tiktok.config.json рядом (client_key, client_secret, refresh_token).
Ключи лежат ТОЛЬКО в нём, в чат их не отправляй. Добавь его в .gitignore.

Запуск:
    python tiktok_upload.py out/clip_01.mp4
    python tiktok_upload.py --all

Android (Termux): укажи папку явно:
    python tiktok_upload.py --all --out-dir ~/storage/shared/Clipper/out
"""

import argparse, json, math, os, sys, time
from pathlib import Path
from urllib import request, parse, error

CFG_PATH = "tiktok.config.json"
API = "https://open.tiktokapis.com"
MB = 1024 * 1024
CHUNK = 20 * MB          # кусок: TikTok требует 5-64 МБ
MIN_CHUNK = 5 * MB       # меньше 5 МБ -> только одним куском целиком
MAX_CHUNK = 64 * MB
MAX_LAST = 128 * MB      # последний кусок может быть больше, до 128 МБ

def die(msg):
    raise SystemExit("\n" + msg + "\n")

def load_cfg():
    p = Path(CFG_PATH)
    if not p.exists():
        tmpl = {"client_key": "", "client_secret": "", "refresh_token": "",
                "_note": "Получи refresh_token один раз через tiktok_auth.py"}
        p.write_text(json.dumps(tmpl, ensure_ascii=False, indent=2), encoding="utf-8")
        die("Создал " + CFG_PATH + ". Заполни client_key, client_secret и refresh_token, "
            "потом запусти снова. Как их получить: см. README, раздел TikTok.")
    cfg = json.loads(p.read_text(encoding="utf-8"))
    for k in ("client_key", "client_secret", "refresh_token"):
        if not cfg.get(k):
            die("В " + CFG_PATH + " не заполнено поле " + k)
    return cfg

def save_cfg(cfg):
    Path(CFG_PATH).write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")

def post_form(url, data):
    body = parse.urlencode(data).encode()
    req = request.Request(url, data=body, method="POST",
                          headers={"Content-Type": "application/x-www-form-urlencoded"})
    with request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode())

def post_json(url, token, payload):
    body = json.dumps(payload).encode()
    req = request.Request(url, data=body, method="POST", headers={
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json; charset=UTF-8"})
    try:
        with request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode())
    except error.HTTPError as e:
        detail = e.read().decode(errors="ignore")
        die("TikTok отказал (код %s).\nОтвет: %s\n\nПовторять по кругу не буду. "
            "Чаще всего это: приложение не прошло проверку, или аккаунт не "
            "привязан, или истёк доступ." % (e.code, detail[:600]))

def refresh_token(cfg):
    r = post_form(API + "/v2/oauth/token/", {
        "client_key": cfg["client_key"],
        "client_secret": cfg["client_secret"],
        "grant_type": "refresh_token",
        "refresh_token": cfg["refresh_token"]})
    if "access_token" not in r:
        die("Не удалось обновить доступ: " + json.dumps(r, ensure_ascii=False)[:500])
    if r.get("refresh_token"):
        cfg["refresh_token"] = r["refresh_token"]
        save_cfg(cfg)
    return r["access_token"]

def plan_chunks(size):
    """Правила TikTok: кусок 5-64 МБ; total_chunk_count = size // chunk_size,
    округление ВНИЗ; последний кусок может быть больше, до 128 МБ;
    файл до 64 МБ шлём целиком одним куском; максимум 1000 кусков."""
    if size <= MAX_CHUNK:
        return size, 1                      # один кусок = весь файл
    chunk = CHUNK
    n = size // chunk
    if n > 1000:                            # очень большой файл: увеличиваем кусок
        chunk = min(MAX_CHUNK, -(-size // 1000))
        if chunk < MIN_CHUNK:
            chunk = MIN_CHUNK
        n = max(1, min(size // chunk, 1000))
    # остаток добавляется к последнему куску; следим, чтобы он влез в 128 МБ
    while n > 1 and (size - (n - 1) * chunk) > MAX_LAST:
        n += 1
        if n > 1000:
            n = 1000
            break
    return chunk, max(1, n)

def upload_one(path, cfg, token, journal):
    path = Path(path)
    caption_path = path.with_suffix(".txt")
    caption = caption_path.read_text(encoding="utf-8").strip() if caption_path.exists() else ""
    if caption:
        print("\\nОписание для этого черновика (сохранено рядом в .txt):\\n" + caption + "\\n")
        print("TikTok Upload API не прикрепляет подпись к видео-черновику. Вставь этот текст в редакторе TikTok.")
    if not path.exists():
        die("Нет файла: " + str(path))
    if journal.get(path.name) == "yes":
        print("  пропускаю " + path.name + ": уже залит (см. журнал)")
        return False
    size = path.stat().st_size
    chunk, count = plan_chunks(size)
    print("Заливаю " + path.name + " (%.1f МБ, кусков: %d)" % (size / 1048576, count))

    init = post_json(API + "/v2/post/publish/inbox/video/init/", token, {
        "source_info": {"source": "FILE_UPLOAD", "video_size": size,
                        "chunk_size": chunk, "total_chunk_count": count}})
    data = init.get("data") or {}
    url, pub = data.get("upload_url"), data.get("publish_id")
    if not url:
        die("TikTok не дал ссылку на загрузку: " + json.dumps(init, ensure_ascii=False)[:600])

    with path.open("rb") as f:
        for i in range(count):
            first = i * chunk
            last = size - 1 if i == count - 1 else first + chunk - 1
            f.seek(first)
            blob = f.read(last - first + 1)
            req = request.Request(url, data=blob, method="PUT", headers={
                "Content-Type": "video/mp4",
                "Content-Length": str(len(blob)),
                "Content-Range": "bytes %d-%d/%d" % (first, last, size)})
            try:
                with request.urlopen(req, timeout=600) as r:
                    r.read()
            except error.HTTPError as e:
                die("Кусок %d из %d не ушёл (код %s): %s" %
                    (i + 1, count, e.code, e.read().decode(errors='ignore')[:400]))
            print("    кусок %d/%d отправлен" % (i + 1, count))

    print("  ушло в черновики TikTok. publish_id: " + str(pub))
    print("  открой приложение TikTok -> Входящие, там лежит черновик.")
    return True

def read_journal(p):
    out = {}
    if p.exists():
        for line in p.read_text(encoding="utf-8").splitlines()[1:]:
            c = line.split(";")
            if len(c) >= 4:
                out[c[0]] = c[3]
    return out

def mark_journal(p, name):
    if not p.exists():
        return
    lines = p.read_text(encoding="utf-8").splitlines()
    for i, line in enumerate(lines[1:], 1):
        c = line.split(";")
        if c and c[0] == name and len(c) >= 5:
            c[3] = "yes"
            lines[i] = ";".join(c)
    p.write_text("\n".join(lines) + "\n", encoding="utf-8")

def main():
    ap = argparse.ArgumentParser(description="Загрузка клипов в черновики TikTok")
    ap.add_argument("files", nargs="*")
    ap.add_argument("--all", action="store_true", help="все клипы из out/, кроме уже залитых")
    ap.add_argument("--out-dir", default="out")
    args = ap.parse_args()

    jpath = Path(args.out_dir) / "journal.csv"
    journal = read_journal(jpath)
    files = [Path(f) for f in args.files]
    if args.all:
        files = sorted(Path(args.out_dir).glob("clip_*.mp4"))
    if not files:
        die("Нечего заливать. Укажи файл или --all")

    cfg = load_cfg()
    token = refresh_token(cfg)
    done = 0
    for f in files:
        if upload_one(f, cfg, token, journal):
            mark_journal(jpath, f.name)
            done += 1
            time.sleep(11)   # лимит TikTok: 6 запросов в минуту
    print("\\nГотово. Залито черновиков: %d. Публикуешь руками в приложении." % done)