#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tiktok_auth.py - разовое получение refresh_token для TikTok.
Запускается ОДИН раз. Токен падает в tiktok.config.json на твоём устройстве.
Никуда не отправляется.

    python tiktok_auth.py
"""
import json, secrets, webbrowser
from pathlib import Path
from urllib import request, parse, error

CFG = Path("tiktok.config.json")
API = "https://open.tiktokapis.com"
AUTH = "https://www.tiktok.com/v2/auth/authorize/"
SCOPES = "user.info.basic,video.upload"

def main():
    cfg = json.loads(CFG.read_text(encoding="utf-8")) if CFG.exists() else {}
    ck = cfg.get("client_key") or input("client_key из TikTok for Developers: ").strip()
    cs = cfg.get("client_secret") or input("client_secret: ").strip()
    redirect = cfg.get("redirect_uri") or input(
        "redirect_uri (ровно как в настройках приложения, например http://localhost:3455/callback/): ").strip()

    state = secrets.token_hex(8)
    url = AUTH + "?" + parse.urlencode({
        "client_key": ck, "scope": SCOPES, "response_type": "code",
        "redirect_uri": redirect, "state": state})
    print("\n1) Открой эту ссылку и разреши доступ своему аккаунту TikTok:\n\n" + url + "\n")
    try:
        webbrowser.open(url)
    except Exception:
        pass
    print("2) Тебя перекинет на redirect_uri. Страница может не открыться, это нормально.")
    print("   Скопируй из адресной строки значение code=...")
    code = input("\nВставь code: ").strip()
    code = parse.unquote(code.split("code=")[-1].split("&")[0])

    body = parse.urlencode({
        "client_key": ck, "client_secret": cs, "code": code,
        "grant_type": "authorization_code", "redirect_uri": redirect}).encode()
    req = request.Request(API + "/v2/oauth/token/", data=body, method="POST",
                          headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with request.urlopen(req, timeout=60) as r:
            res = json.loads(r.read().decode())
    except error.HTTPError as e:
        raise SystemExit("TikTok отказал: " + e.read().decode(errors="ignore")[:600])

    if "refresh_token" not in res:
        raise SystemExit("Не пришёл refresh_token: " + json.dumps(res, ensure_ascii=False)[:600])

    cfg.update({"client_key": ck, "client_secret": cs, "redirect_uri": redirect,
                "refresh_token": res["refresh_token"]})
    CFG.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\nГотово. Токен сохранён в " + str(CFG) + " на этом устройстве.")
    print("Никому его не показывай и не вставляй в переписку.")
    print("Теперь можно: python tiktok_upload.py --all")

if __name__ == "__main__":
    main()
