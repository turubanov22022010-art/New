#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
clipper.py - Android/Termux edition. БЫСТРАЯ версия (один проход ffmpeg).

Режет длинное видео на вертикальные клипы ~60 сек: обрезка только краёв до 3:4,
размытый фон, субтитры, реклама с вырезанным зелёным фоном в середине (основное
видео в это время стоит стоп-кадром).

Android (Termux):
    python clipper.py ~/storage/shared/Download/video.mp4

Ключи скорости:
    --fast        ultrafast + 720x1280, самый быстрый режим
    --size 1280   высота кадра 1280 вместо 1920
    --no-subs     без распознавания речи
    --jobs 2      сколько клипов рендерить одновременно

Всё локально. Ничего не выкладывается без отдельной команды.
"""

import argparse, json, os, re, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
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
    "blur_strength": 10,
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
    "crf": 23,
    "threads": 0,
    "out_height": 1920,
    "jobs": 1,
}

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

AUTO_YES = ("--yes" in sys.argv) or (os.environ.get("CLIPPER_AUTO") == "1")

def ask(q, default="y"):
    if AUTO_YES:
        print(q + " -> да (автоматически)")
        return default.startswith(("y", "д", "1"))
    try:
        a = input(q + " [" + default + "]: ").strip().lower()
    except (EOFError, KeyboardInterrupt):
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
         "-crf", str(cfg.get("crf", 23)), "-pix_fmt", "yuv420p", "-r", "30"]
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

def prepare_ad(cfg, workdir):
    """Реклама готовится ОДИН раз на всё видео, а не на каждый клип."""
    ad = Path(cfg["ad_file"]).expanduser()
    if not ad.exists():
        raise SystemExit("\nНет рекламного ролика: " + str(ad) +
                         "\nПоложи его туда или поправь ad_file в clipper.config.json\n")
    ad_len = duration_of(ad)
    ad_frame = Path(workdir) / "ad_frame.jpg"
    run(["ffmpeg", "-y", "-ss", str(ad_len / 2), "-i", str(ad), "-frames:v", "1", str(ad_frame)])
    return ad, ad_len, ad_frame, has_audio(ad)

def render_clip(src, t0, t1, idx, total_clips, cfg, segs, ad, workdir, src_dims, src_has_audio):
    """ОДИН проход ffmpeg: нарезка + стоп-кадр + реклама + вертикаль + субтитры."""
    ad_path, ad_len, _, ad_has_audio = ad
    dur = round(t1 - t0, 3)
    half = round(dur / 2, 3)
    H = int(cfg.get("out_height", 1920))
    W = int(H * 9 / 16) // 2 * 2
    sw, sh = src_dims
    cw, ch = cfg["crop_ratio"]
    tw = min(sw, int(sh * cw / ch)); tw -= tw % 2
    x = (sw - tw) // 2
    out_dir = Path(cfg["out_dir"]).expanduser(); out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / ("clip_%02d.mp4" % idx)
    tmp = Path(workdir) / ("work_%02d" % idx); tmp.mkdir(exist_ok=True)
    E = enc_args(cfg)

    srt = tmp / "subs.srt"
    use_subs = bool(segs) and write_srt(segs, t0, t1, srt, ad_at=half, ad_len=ad_len)

    crop = "crop=%d:%d:%d:0" % (tw, sh, x)
    frames = max(1, int(round(ad_len * 30)))
    bw = max(2, W // 4 // 2 * 2); bh = max(2, H // 4 // 2 * 2)
    adw = int(W * cfg["ad_scale"]) // 2 * 2

    parts = [
        "[0:v]" + crop + ",split=3[ca][cb][cf]",
        "[ca]trim=0:%s,setpts=PTS-STARTPTS[va]" % half,
        "[cb]trim=%s:%s,setpts=PTS-STARTPTS[vb]" % (half, dur),
        "[cf]trim=%s:%s,setpts=PTS-STARTPTS,loop=loop=%d:size=1:start=0,setpts=N/30/TB[vfz]"
            % (half, round(half + 0.034, 3), frames - 1),
        "[va][vfz][vb]concat=n=3:v=1:a=0[mv]",
        "[mv]split=2[bgsrc][fgsrc]",
        # фон размывается на маленьком кадре, потом растягивается: это главный выигрыш по скорости
        "[bgsrc]scale=%d:%d:force_original_aspect_ratio=increase,crop=%d:%d,boxblur=%d:1,scale=%d:%d,setsar=1[bg]"
            % (bw, bh, bw, bh, cfg["blur_strength"], W, H),
        "[fgsrc]scale=%d:-2:force_original_aspect_ratio=decrease,setsar=1[fg]" % W,
        "[bg][fg]overlay=(W-w)/2:(H-h)/2[base]",
        "[1:v]chromakey=%s:%s:%s,scale=%d:-2:force_original_aspect_ratio=decrease,setpts=PTS-STARTPTS+%s/TB[adv]"
            % (cfg["chroma_color"], cfg["chroma_similarity"], cfg["chroma_blend"], adw, half),
        "[base][adv]overlay=(W-w)/2:(H-h)/2:enable='between(t,%s,%s)'[vmix]"
            % (half, round(half + ad_len, 3)),
    ]
    last = "[vmix]"
    if use_subs:
        esc = str(srt).replace("\\", "/").replace(":", r"\:").replace("'", r"\'")
        style = ("FontSize=%d,Bold=1,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,"
                 "Outline=4,Shadow=1,Alignment=2,MarginV=140" % cfg["sub_fontsize"])
        parts.append("[vmix]subtitles='" + esc + "':force_style='" + style + "'[vout]")
        last = "[vout]"

    amaps = []
    if src_has_audio:
        parts.append("[0:a]atrim=0:%s,asetpts=PTS-STARTPTS[aa]" % half)
        parts.append("[0:a]atrim=%s:%s,asetpts=PTS-STARTPTS[ab]" % (half, dur))
        if ad_has_audio:
            parts.append("[1:a]asetpts=PTS-STARTPTS[ada]")
        else:
            parts.append("anullsrc=r=48000:cl=stereo,atrim=0:%s,asetpts=PTS-STARTPTS[ada]" % round(ad_len, 3))
        parts.append("[aa][ada][ab]concat=n=3:v=0:a=1[aout]")
        amaps = ["-map", "[aout]", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2"]

    cmd = ["ffmpeg", "-y", "-ss", str(t0), "-t", str(dur), "-i", str(src),
           "-i", str(ad_path), "-filter_complex", ";".join(parts),
           "-map", last] + amaps + E + ["-movflags", "+faststart", str(out)]
    run(cmd)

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
    ap.add_argument("--fast", action="store_true", help="ultrafast + 720x1280, самый быстрый режим")
    ap.add_argument("--size", type=int, default=0, help="высота кадра: 1920 или 1280")
    ap.add_argument("--jobs", type=int, default=0, help="сколько клипов рендерить сразу")
    ap.add_argument("--yes", action="store_true", help="не задавать вопросов, отвечать да")
    args = ap.parse_args()

    for b in ("ffmpeg", "ffprobe"):
        if not have(b):
            raise SystemExit("Нет " + b + ". В Termux: pkg install ffmpeg")

    cfg = load_config(args.config)
    if args.fast:
        cfg["preset"] = "ultrafast"; cfg["crf"] = 24; cfg["out_height"] = 1280
    if args.size:
        cfg["out_height"] = args.size
    if args.jobs:
        cfg["jobs"] = args.jobs
    if IS_ANDROID:
        print("Android: вижу Termux. Клипы лягут в " + cfg["out_dir"])
    workdir = Path(tempfile.mkdtemp(prefix="clipper_"))
    try:
        src = fetch_source(args.source, workdir)
        total = duration_of(src)
        src_dims = dims_of(src)
        src_audio = has_audio(src)
        print("Видео: %s, длительность %.1f мин" % (src.name, total / 60))

        segs = [] if args.no_subs else transcribe(src, cfg, workdir)
        if not segs and not args.no_subs:
            if not ask("Речь не распознана. Резать без субтитров?"):
                raise SystemExit("Остановился по твоей команде.")

        ad = prepare_ad(cfg, workdir)
        print("Реклама: %.1f сек" % ad[1])

        pts = snap_points(total, cfg["clip_seconds"], segs, cfg["snap_window"])
        pairs = list(zip(pts, pts[1:]))
        if pairs and (pairs[-1][1] - pairs[-1][0]) < cfg["min_tail"]:
            if not ask("Последний кусок %.0f сек. Делать короткий клип?" % (pairs[-1][1] - pairs[-1][0])):
                pairs = pairs[:-1]

        todo = [(i, a, b) for i, (a, b) in enumerate(pairs, 1)
                if not (args.only and i != args.only)]
        jobs = max(1, int(cfg.get("jobs", 1)))
        print("Будет %d клипов, кадр %dp, одновременно %d.\n" % (len(pairs), cfg["out_height"], jobs))

        def work(t):
            i, a, b = t
            return render_clip(src, a, b, i, len(pairs), cfg, segs, ad, workdir, src_dims, src_audio)

        if jobs > 1:
            with ThreadPoolExecutor(max_workers=jobs) as ex:
                for o in ex.map(work, todo):
                    log_clip(cfg, o, src.name)
        else:
            for t in todo:
                log_clip(cfg, work(t), src.name)

        shutil.copy(ad[2], Path(cfg["out_dir"]).expanduser() / "ad_frame.jpg")
        print("\nГотово. Клипы и описания в папке " + cfg["out_dir"])
        print("Ничего никуда не загружено: это делает tiktok_upload.py или ты сам.")
    finally:
        shutil.rmtree(workdir, ignore_errors=True)

if __name__ == "__main__":
    main()
