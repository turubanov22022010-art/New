#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
clipper.py - Android/Termux edition.
Режет длинное видео на вертикальные клипы ~60 сек: обрезка только краёв до 3:4,
размытый фон, субтитры, реклама с вырезанным зелёным фоном в середине (основное
видео в это время стоит стоп-кадром).

Android (Termux):
    python clipper.py ~/storage/shared/Download/video.mp4

Всё локально. Ничего не выкладывается без отдельной команды.
"""

import argparse, json, os, re, shutil, subprocess, sys, tempfile
from pathlib import Path

IS_ANDROID = ("ANDROID_ROOT" in os.environ) or Path("/system/build.prop").exists()

def android_dirs():
    shared = Path.home() / "storage" / "shared"
    if shared.exists():
        return {"out_dir": str(shared / "Clipper" / "out"),
                "ad_file": str(shared / "Clipper" / "ad" / "ad.mp4")}
    return {"out_dir": "out", "ad_file": "ad/ad.mp4"}

CONFIG_DEFAULT = {
    "ad_file": "ad/ad.mp4",
    "clip_seconds": 60,
    "snap_window": 3.0,
    "out_dir": "out",
    "crop_ratio": [3, 4],
    "blur_strength": 40,
    "whisper_model": "base",
    "whisper_lang": "ru",
    "whisper_backend": "auto",
    "whisper_cpp_bin": "whisper-cli",
    "whisper_cpp_model": "models/ggml-base.bin",
    "sub_fontsize": 54,
    "chroma_color": "0x00FF00",
    "chroma_similarity": 0.18,
    "chroma_blend": 0.08,
    "ad_scale": 0.92,
    "min_tail": 15,
    "preset": "veryfast",
    "threads": 0,
    "scale_height": 0,
}

W, H = 1080, 1920

def run(cmd, **kw):
    p = subprocess.run([str(c) for c in cmd], capture_output=True, text=True, **kw)
    if p.returncode != 0:
        tail = (p.stderr or "")[-1500:]
        raise SystemExit("\nОШИБКА на команде:\n  " + " ".join(map(str, cmd)) + "\n\n" + tail + "\n")
    return p.stdout

def have(b):
    return shutil.which(b) is not None

def probe(path):
    out = run(["ffprobe", "-v", "error", "-select_streams", "v:0",
               "-show_entries", "stream=width,height,duration",
               "-show_entries", "format=duration", "-of", "json", str(path)])
    return json.loads(out)

def duration_of(path):
    d = probe(path)
    for s in d.get("streams", []):
        if s.get("duration"):
            return float(s["duration"])
    return float(d["format"]["duration"])

def dims_of(path):
    s = probe(path)["streams"][0]
    return int(s["width"]), int(s["height"])

def has_audio(path):
    out = run(["ffprobe", "-v", "error", "-select_streams", "a",
               "-show_entries", "stream=index", "-of", "csv=p=0", str(path)])
    return bool(out.strip())

def ask(q, default="y"):
    try:
        a = input(q + " [" + default + "]: ").strip().lower()
    except EOFError:
        a = ""
    return (a or default).startswith(("y", "д", "1"))

def load_config(path):
    cfg = dict(CONFIG_DEFAULT)
    if IS_ANDROID:
        cfg.update(android_dirs())
    if Path(path).exists():
        cfg.update(json.loads(Path(path).read_text(encoding="utf-8")))
    else:
        Path(path).write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        print("Создан файл настроек " + path + ", поправь его при желании.")
    return cfg

def enc_args(cfg):
    a = ["-c:v", "libx264", "-preset", cfg.get("preset", "veryfast"),
         "-crf", "21", "-pix_fmt", "yuv420p", "-r", "30"]
    if cfg.get("threads"):
        a += ["-threads", str(cfg["threads"])]
    return a

def fetch_source(src, workdir):
    if not re.match(r"^https?://", src):
        p = Path(src).expanduser()
        if not p.exists():
            raise SystemExit("Файл не найден: " + str(p))
        return p
    if not have("yt-dlp"):
        raise SystemExit("Для ссылок нужен yt-dlp: pip install yt-dlp")
    print("Скачиваю по ссылке. Качай только СВОИ ролики: чужие дают страйки.")
    out = Path(workdir) / "source.mp4"
    run(["yt-dlp", "-f", "bv*+ba/b", "--merge-output-format", "mp4", "-o", str(out), src])
    if not out.exists():
        raise SystemExit("Скачать не удалось. Пришли файл вручную.")
    return out

def _segs_from_whisper_json(data):
    return [{"start": float(s["start"]), "end": float(s["end"]), "text": s["text"].strip()}
            for s in data.get("segments", []) if s.get("text", "").strip()]

def _parse_srt(text):
    segs = []
    def t2s(t):
        t = t.replace(",", ".")
        h, m, s = t.split(":")
        return int(h) * 3600 + int(m) * 60 + float(s)
    for block in re.split(r"\n\s*\n", text.strip()):
        lines = [l for l in block.splitlines() if l.strip()]
        if len(lines) < 2:
            continue
        tl = next((l for l in lines if "-->" in l), None)
        if not tl:
            continue
        a, b = [x.strip() for x in tl.split("-->")]
        body = " ".join(lines[lines.index(tl) + 1:]).strip()
        if body:
            segs.append({"start": t2s(a), "end": t2s(b), "text": body})
    return segs

def transcribe(src, cfg, workdir):
    backend = cfg.get("whisper_backend", "auto")
    cpp_bin = cfg.get("whisper_cpp_bin", "whisper-cli")
    cpp_alt = "main" if cpp_bin != "main" else "whisper-cli"
    use_cpp = have(cpp_bin) or have(cpp_alt)
    if backend == "auto":
        backend = "cpp" if (IS_ANDROID and use_cpp) else ("py" if have("whisper") else ("cpp" if use_cpp else "none"))
    if backend == "cpp":
        binary = cpp_bin if have(cpp_bin) else cpp_alt
        model = Path(cfg["whisper_cpp_model"]).expanduser()
        if not have(binary) or not model.exists():
            print("whisper.cpp или его модель не найдены, субтитров не будет.")
            return []
        wav = Path(workdir) / "audio.wav"
        print("Готовлю звук для whisper.cpp...")
        run(["ffmpeg", "-y", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000",
             "-c:a", "pcm_s16le", str(wav)])
        print("Расшифровываю речь (whisper.cpp)...")
        base = Path(workdir) / "stt"
        cmd = [binary, "-m", str(model), "-f", str(wav), "-l", cfg["whisper_lang"],
               "-osrt", "-of", str(base)]
        if cfg.get("threads"):
            cmd += ["-t", str(cfg["threads"])]
        run(cmd)
        srt = Path(str(base) + ".srt")
        if not srt.exists():
            return []
        return _parse_srt(srt.read_text(encoding="utf-8", errors="ignore"))
    if backend == "py":
        if not have("whisper"):
            print("Whisper не найден, субтитров не будет.")
            return []
        print("Расшифровываю речь (openai-whisper, модель " + cfg["whisper_model"] + ")...")
        run(["whisper", str(src), "--model", cfg["whisper_model"],
             "--language", cfg["whisper_lang"], "--task", "transcribe",
             "--output_format", "json", "--output_dir", str(workdir), "--fp16", "False"])
        j = next(Path(workdir).glob("*.json"), None)
        if not j:
            return []
        return _segs_from_whisper_json(json.loads(j.read_text(encoding="utf-8")))
    print("Распознавание речи не настроено, субтитров не будет.")
    return []

def snap_points(total, step, segments, window):
    raw = [i * step for i in range(1, int(total // step) + 1)]
    if not segments:
        pts = [0.0] + raw + [total]
    else:
        gaps = []
        for a, b in zip(segments, segments[1:]):
            if b["start"] - a["end"] > 0.15:
                gaps.append((a["end"] + b["start"]) / 2)
        pts = [0.0]
        for r in raw:
            near = [g for g in gaps if abs(g - r) <= window]
            pts.append(min(near, key=lambda g: abs(g - r)) if near else r)
        pts.append(total)
    return sorted(set(round(p, 3) for p in pts if 0 <= p <= total))

def srt_time(t):
    h = int(t // 3600); m = int(t % 3600 // 60); s = t % 60
    return ("%02d:%02d:%06.3f" % (h, m, s)).replace(".", ",")

def write_srt(segments, t0, t1, path, ad_at=None, ad_len=0.0):
    lines, n = [], 0
    for s in segments:
        a, b = s["start"], s["end"]
        if b <= t0 or a >= t1:
            continue
        a = max(a, t0) - t0
        b = min(b, t1) - t0
        if ad_at is not None:
            if a >= ad_at:
                a += ad_len; b += ad_len
            elif b > ad_at:
                b = ad_at
        if b - a < 0.2:
            continue
        n += 1
        lines.append("%d\n%s --> %s\n%s\n" % (n, srt_time(a), srt_time(b), s["text"]))
    Path(path).write_text("\n".join(lines), encoding="utf-8")
    return n > 0

def vertical_filter(cfg, src_w, src_h, sub_path=None):
    cw, ch = cfg["crop_ratio"]
    tw = min(src_w, int(src_h * cw / ch))
    tw -= tw % 2
    x = (src_w - tw) // 2
    crop = "crop=%d:%d:%d:0" % (tw, src_h, x)
    bg = ("[0:v]" + crop + ",scale=%d:%d:force_original_aspect_ratio=increase," % (W, H) +
          "crop=%d:%d,boxblur=%d:1,setsar=1[bg]" % (W, H, cfg["blur_strength"]))
    fg = ("[0:v]" + crop + ",scale=%d:-2:force_original_aspect_ratio=decrease,setsar=1[fg]" % W)
    chain = [bg, fg, "[bg][fg]overlay=(W-w)/2:(H-h)/2[v]"]
    last = "[v]"
    if sub_path:
        esc = str(sub_path).replace("\\", "/").replace(":", r"\:").replace("'", r"\'")
        style = ("FontSize=%d,Bold=1,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,"
                 "Outline=4,Shadow=1,Alignment=2,MarginV=140" % cfg["sub_fontsize"])
        chain.append("[v]subtitles='" + esc + "':force_style='" + style + "'[vout]")
        last = "[vout]"
    return ";".join(chain), last

def build_ad(cfg, workdir):
    ad = Path(cfg["ad_file"]).expanduser()
    if not ad.exists():
        raise SystemExit("\nНет рекламного ролика: " + str(ad) +
                         "\nПоложи его туда или поправь ad_file в clipper.config.json\n")
    ad_len = duration_of(ad)
    out = Path(workdir) / "ad_ready.mov"
    target_w = int(W * cfg["ad_scale"])
    base = "chromakey=%s:%s:%s" % (cfg["chroma_color"], cfg["chroma_similarity"], cfg["chroma_blend"])
    tail = ",scale=%d:-2:force_original_aspect_ratio=decrease,format=yuva420p" % target_w
    try:
        run(["ffmpeg", "-y", "-i", str(ad), "-vf", base + ",despill" + tail,
             "-c:v", "qtrle", "-an", str(out)])
    except SystemExit:
        run(["ffmpeg", "-y", "-i", str(ad), "-vf", base + tail,
             "-c:v", "qtrle", "-an", str(out)])
    ad_audio = None
    if has_audio(ad):
        ad_audio = Path(workdir) / "ad_audio.m4a"
        run(["ffmpeg", "-y", "-i", str(ad), "-vn", "-c:a", "aac", str(ad_audio)])
    ad_frame = Path(workdir) / "ad_frame.jpg"
    run(["ffmpeg", "-y", "-ss", str(ad_len / 2), "-i", str(ad), "-frames:v", "1", str(ad_frame)])
    return out, ad_audio, ad_len, ad_frame

def render_clip(src, t0, t1, idx, total_clips, cfg, segs, ad, workdir):
    ad_video, ad_audio, ad_len, _ = ad
    dur = t1 - t0
    half = dur / 2
    out_dir = Path(cfg["out_dir"]).expanduser(); out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / ("clip_%02d.mp4" % idx)
    tmp = Path(workdir) / ("work_%02d" % idx); tmp.mkdir(exist_ok=True)
    E = enc_args(cfg)

    a_p, b_p, fr = tmp / "a.mp4", tmp / "b.mp4", tmp / "freeze.mp4"
    for path, ss, tt in ((a_p, t0, half), (b_p, t0 + half, dur - half)):
        run(["ffmpeg", "-y", "-ss", str(ss), "-t", str(tt), "-i", str(src)] + E +
            ["-c:a", "aac", "-ar", "48000", "-ac", "2", str(path)])

    still = tmp / "still.jpg"
    run(["ffmpeg", "-y", "-ss", str(t0 + half), "-i", str(src), "-frames:v", "1", str(still)])
    run(["ffmpeg", "-y", "-loop", "1", "-t", str(ad_len), "-i", str(still),
         "-f", "lavfi", "-t", str(ad_len), "-i", "anullsrc=r=48000:cl=stereo"] + E +
        ["-c:a", "aac", "-shortest", str(fr)])

    fr_ad = tmp / "freeze_ad.mp4"
    cmd = ["ffmpeg", "-y", "-i", str(fr), "-i", str(ad_video)]
    if ad_audio:
        cmd += ["-i", str(ad_audio)]
    cmd += ["-filter_complex", "[0:v][1:v]overlay=(W-w)/2:(H-h)/2:shortest=1[v]", "-map", "[v]",
            "-map", "2:a" if ad_audio else "0:a"] + E + \
           ["-c:a", "aac", "-ar", "48000", "-ac", "2", str(fr_ad)]
    run(cmd)

    joined = tmp / "joined.mp4"
    lst = tmp / "list.txt"
    lst.write_text("\n".join("file '" + str(p.resolve()) + "'" for p in (a_p, fr_ad, b_p)),
                   encoding="utf-8")
    run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(lst)] + E +
        ["-c:a", "aac", "-ar", "48000", "-ac", "2", str(joined)])

    srt = tmp / "subs.srt"
    use_subs = bool(segs) and write_srt(segs, t0, t1, srt, ad_at=half, ad_len=ad_len)
    sw, sh = dims_of(joined)
    fc, last = vertical_filter(cfg, sw, sh, srt if use_subs else None)
    run(["ffmpeg", "-y", "-i", str(joined), "-filter_complex", fc,
         "-map", last, "-map", "0:a?"] + E +
        ["-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(out)])

    first = ""
    for s in segs:
        if s["end"] > t0:
            first = s["text"]; break
    desc = (first[:90].strip() or ("Клип %d" % idx)) + "\n\n#shorts #fyp"
    (out_dir / ("clip_%02d.txt" % idx)).write_text(desc, encoding="utf-8")
    shutil.rmtree(tmp, ignore_errors=True)
    print("  готов: " + out.name + "  (клип %d из %d)" % (idx, total_clips))
    return out

def log_clip(cfg, path, src_name):
    logf = Path(cfg["out_dir"]).expanduser() / "journal.csv"
    seen = set()
    if logf.exists():
        for line in logf.read_text(encoding="utf-8").splitlines()[1:]:
            if line.strip():
                seen.add(line.split(";")[0])
    if path.name in seen:
        return
    new = not logf.exists()
    with logf.open("a", encoding="utf-8") as f:
        if new:
            f.write("clip;source;size_bytes;uploaded_tiktok;uploaded_youtube\n")
        f.write("%s;%s;%d;no;no\n" % (path.name, src_name, path.stat().st_size))

def main():
    ap = argparse.ArgumentParser(description="Нарезка видео на вертикальные клипы")
    ap.add_argument("source", help="файл или ссылка на своё видео")
    ap.add_argument("--config", default="clipper.config.json")
    ap.add_argument("--no-subs", action="store_true")
    ap.add_argument("--only", type=int, default=0)
    args = ap.parse_args()

    for b in ("ffmpeg", "ffprobe"):
        if not have(b):
            raise SystemExit("Нет " + b + ". В Termux: pkg install ffmpeg")

    cfg = load_config(args.config)
    if IS_ANDROID:
        print("Android: вижу Termux. Клипы лягут в " + cfg["out_dir"])
    workdir = Path(tempfile.mkdtemp(prefix="clipper_"))
    try:
        src = fetch_source(args.source, workdir)
        total = duration_of(src)
        print("Видео: %s, длительность %.1f мин" % (src.name, total / 60))

        segs = [] if args.no_subs else transcribe(src, cfg, workdir)
        if not segs and not args.no_subs:
            if not ask("Речь не распознана. Резать без субтитров?"):
                raise SystemExit("Остановился по твоей команде.")

        ad = build_ad(cfg, workdir)
        print("Реклама: %.1f сек, зелёный фон вырезан" % ad[2])

        pts = snap_points(total, cfg["clip_seconds"], segs, cfg["snap_window"])
        pairs = list(zip(pts, pts[1:]))
        if pairs and (pairs[-1][1] - pairs[-1][0]) < cfg["min_tail"]:
            if not ask("Последний кусок %.0f сек. Делать короткий клип?" % (pairs[-1][1] - pairs[-1][0])):
                pairs = pairs[:-1]

        print("Будет %d клипов. Режу по одному, это бережёт телефон.\n" % len(pairs))
        for i, (a, b) in enumerate(pairs, 1):
            if args.only and i != args.only:
                continue
            out = render_clip(src, a, b, i, len(pairs), cfg, segs, ad, workdir)
            log_clip(cfg, out, src.name)

        shutil.copy(ad[3], Path(cfg["out_dir"]).expanduser() / "ad_frame.jpg")
        print("\nГотово. Клипы и описания в папке " + cfg["out_dir"])
        print("Ничего никуда не загружено: это делает tiktok_upload.py или ты сам.")
    finally:
        shutil.rmtree(workdir, ignore_errors=True)

if __name__ == "__main__":
    main()
