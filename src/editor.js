import {
  createElement,
  Plus,
  Upload,
  UserRound,
  RectangleVertical,
  Maximize,
  Minimize,
  SkipBack,
  Play,
  Pause,
  SkipForward,
  Volume2,
  VolumeX,
  Film,
  ChevronDown,
  Undo2,
  Redo2,
  Scissors,
  PanelsTopBottom,
  Type,
  AudioLines,
  RotateCcw,
  Move,
  ZoomOut,
  ZoomIn,
  X,
  Trash2,
  FolderOpen,
  Link2,
  Download,
  Share2,
  Check,
  AudioWaveform,
  ArrowLeft,
  Grid3x3,
  Captions,
  History,
  Copy,
  Bookmark,
  Paintbrush,
  FlipHorizontal2,
  RotateCw,
} from 'lucide';
import {
  Conversion,
  Input,
  Output,
  ALL_FORMATS,
  BlobSource,
  Mp4OutputFormat,
  BufferTarget,
  AudioBufferSink,
  CanvasSink,
  canEncodeAudio,
} from 'mediabunny';
import { registerAacEncoder } from '@mediabunny/aac-encoder';
const icons = {
  Plus,
  Upload,
  UserRound,
  RectangleVertical,
  Maximize,
  Minimize,
  SkipBack,
  Play,
  Pause,
  SkipForward,
  Volume2,
  VolumeX,
  Film,
  ChevronDown,
  Undo2,
  Redo2,
  Scissors,
  PanelsTopBottom,
  Type,
  AudioLines,
  RotateCcw,
  Move,
  ZoomOut,
  ZoomIn,
  X,
  Trash2,
  FolderOpen,
  Link2,
  Download,
  Share2,
  Check,
  AudioWaveform,
  ArrowLeft,
  Grid3x3,
  Captions,
  History,
  Copy,
  Bookmark,
  Paintbrush,
  FlipHorizontal2,
  RotateCw,
  RotateCcw,
};
const $ = (id) => document.getElementById(id),
  all = (q) => [...document.querySelectorAll(q)],
  icon = (n) => createElement(icons[n]),
  renderIcons = () => all('i').forEach((i) => i.replaceWith(icon(i.textContent))),
  click = (id, fn) => ($(id).onclick = fn),
  txt = (id, t) => ($(id).textContent = t),
  clamp = (v, a, b) => Math.max(a, Math.min(b, v)),
  pad = (n) => String(n).padStart(2, '0'),
  round = (t) => Math.round(t * 100) / 100,
  css = (k) =>
    getComputedStyle(document.body)
      .getPropertyValue('--' + k)
      .trim();
renderIcons();
const palette = ['accent', 'game', 'ink', 'wave', 'yellow', 'cut'].map(css),
  frame = $('frame'),
  orig = $('origin'),
  ctx = frame.getContext('2d', { alpha: false }),
  oc = orig.getContext('2d'),
  modal = $('modal'),
  mobile = matchMedia('(max-width:820px)');
let v,
  source,
  url,
  W,
  H,
  D = 0,
  s,
  initial,
  panel = 'layout',
  layer = 0,
  hist = [],
  future = [],
  lastSnapshot = '',
  notice,
  sourceId = 0,
  job = 0,
  busy = false,
  abort,
  stopExport,
  filmImages = [],
  waveData = [],
  momentData = [],
  scan = '',
  // Ф14: id активного проекта (в реестре sc-projects) и признак демо
  projectId = null,
  isDemo = false,
  thumbCanvas = null;
const titleFonts = Promise.all(['Клип', 'Clip'].map((text) => document.fonts.load('72px Title', text)));
function time(t, fine = false) {
  let u = Math.max(0, Math.round(t * 100));
  return pad(Math.floor(u / 6000)) + ':' + pad(Math.floor(u / 100) % 60) + (fine ? '.' + pad(u % 100) : '');
}
function parse(a) {
  let p = a.trim().replace(',', '.');
  if (!/^(?:\d+:)?\d+(?:\.\d+)?$/.test(p)) return NaN;
  return round(p.split(':').reduce((n, a) => n * 60 + +a, 0));
}
function toast(m) {
  txt('toast', m);
  $('toast').hidden = false;
  clearTimeout(notice);
  notice = setTimeout(() => ($('toast').hidden = true), 3200);
}
function dialog(title, html) {
  if (v) v.pause();
  txt('title', title);
  $('body').innerHTML = html;
  modal.scrollTop = 0;
  renderIcons();
  if (!modal.open) modal.showModal();
}
function err(m) {
  if ($('error')) txt('error', m);
  else toast(m);
}
function close() {
  if (busy) {
    stopExport?.();
    return;
  }
  abort?.abort();
  abort = null;
  modal.close();
}
click('close', close);
modal.oncancel = (e) => {
  e.preventDefault();
  close();
};
modal.onclick = (e) => {
  if (e.target === modal) {
    const r = modal.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
  }
};
const eq = () => JSON.stringify(s);
function remember() {
  if (!s) return;
  let a = eq();
  if (hist.at(-1) !== a) {
    hist.push(a);
    if (hist.length > 60) hist.shift();
  }
  future = [];
  buttons();
  store?.remember?.(snapshot());
}
function buttons() {
  $('undo').disabled = !hist.length;
  $('redo').disabled = !future.length;
  $('export').disabled = !s;
}
function restore(stack, to) {
  if (!stack.length) return;
  let x = stack.pop();
  while (x === eq() && stack.length) x = stack.pop();
  if (x !== eq()) {
    to.push(eq());
    s = JSON.parse(x);
    seek(clamp(v.currentTime, s.a, s.b));
    sync();
  }
  buttons();
}
click('undo', () => restore(hist, future));
click('redo', () => restore(future, hist));
buttons();
function crop(i) {
  let l = s.layers[i],
    r = 720 / (i ? 1280 - s.split : s.split),
    w = Math.min(W, H * r) / l.z,
    h = w / r;
  return [clamp(l.x * W - w / 2, 0, W - w), clamp(l.y * H - h / 2, 0, H - h), w, h];
}
function center(i, x, y) {
  let [, , w, h] = crop(i);
  s.layers[i].x = clamp(x, w / 2 / W, 1 - w / 2 / W);
  s.layers[i].y = clamp(y, h / 2 / H, 1 - h / 2 / H);
}
// ПРАВКА ЗАМОРОЗКИ (режим «Одно видео»): константы blur-фона.
// Сильное размытие + лёгкое затемнение, чтобы фон читался как «продолжение»
// кадра, а не конкурировал с ним; в UI этого режима не выносятся.
const SOLO_BLUR = 24,
  SOLO_DIM = 0.85;
// soloBlur снижается вдвое на текущий экспорт, если эвристика скорости
// видит неуспевание (Q1) — см. soloPerf(); сброс — soloExportBegin().
let soloBlur = SOLO_BLUR,
  soloFrames = [],
  soloDegraded = false;
function soloExportBegin() {
  soloBlur = SOLO_BLUR;
  soloFrames = [];
  soloDegraded = false;
}
// Эвристика неуспевания: среднее время draw-кадра за первые 2 с экспорта
// превышает бюджет 30 к/с — blur вдвое до конца экспорта, одноразовый toast
function soloPerf(t, ms) {
  if (soloDegraded || t > 2) return;
  soloFrames.push(ms);
  if (t < 2) return;
  const avg = soloFrames.reduce((a, b) => a + b, 0) / soloFrames.length;
  if (avg * 30 > 1000) {
    soloDegraded = true;
    soloBlur = SOLO_BLUR / 2;
    toast('Размытие уменьшено для скорости');
  }
}
// Геометрия центрального видео в solo: по ширине 720 при z=1, пропорции
// сохранены; y из s.soloY с клампами — края не оголяются.
// Масштаб — отдельное s.soloZ, а не s.layers[layer].z: в solo слоя нет,
// и рендер не должен зависеть от того, какой слой был активен в duo
function soloLayout() {
  let z = s.soloZ ?? 1,
    w = 720 * z,
    h = (w * H) / W;
  return {
    x: (720 - w) / 2,
    y: clamp(s.soloY * (1280 - h), Math.min(0, 1280 - h), Math.max(0, 1280 - h)),
    w,
    h,
  };
}
function compose(c, src, t) {
  if (s.mode === 'solo') {
    // ПРАВКА ЗАМОРОЗКИ (режим «Одно видео»): единственная правка compose().
    // Двухоблачный путь ниже не тронут — попиксельный регресс обязателен.
    // Трансформации flip/rot — только duo: в solo слоёв нет (зафиксировано тестом).
    const p = soloLayout(),
      k = Math.max(720 / W, 1280 / H),
      paint = src === v ? c.drawImage.bind(c, src) : src.draw.bind(src, c);
    paint((720 - W * k) / 2, (1280 - H * k) / 2, W * k, H * k); // cover-фон
    c.filter = 'blur(' + soloBlur + 'px) brightness(' + SOLO_DIM + ')';
    paint((720 - W * k) / 2, (1280 - H * k) / 2, W * k, H * k);
    c.filter = 'none';
    paint(p.x, p.y, p.w, p.h); // центральное видео
  } else {
    for (let i = 0; i < 2; i++) {
      let p = [...crop(i), 0, i ? s.split : 0, 720, i ? 1280 - s.split : s.split];
      let l = s.layers[i];
      // Ф7 (правка замороженной зоны — явная пометка): трансформация вокруг прежних
      // аргументов. Пивоты — центры целевых прямоугольников, как у crop()/center().
      if (l.flip || l.rot) {
        c.save();
        c.translate(360, i ? (s.split + 1280) / 2 : s.split / 2);
        if (l.rot) c.rotate((l.rot * Math.PI) / 180);
        if (l.flip) c.scale(-1, 1);
        c.translate(-360, -(i ? (s.split + 1280) / 2 : s.split / 2));
      }
      if (src === v) c.drawImage(src, ...p);
      else src.draw(c, ...p);
      if (l.flip || l.rot) c.restore();
    }
  }
  let cap = s.caps.findLast((a) => a.text.trim() && t >= a.a - 0.00001 && t < a.b);
  const w = s.words[activeIndex(s.words, t)];
  // В solo стыка двух областей нет — якорь титров по центру кадра (Q4):
  // drawTitle() не трогается, виртуальный s.split = 640
  const anchor = (s.mode === 'solo' ? 640 : s.split) + s.offset * 12.8;
  const manual = cap ? drawTitle(c, cap, anchor) : null;
  if (w?.text.trim()) {
    let y = anchor;
    if (manual) {
      const diff = manual.half + s.size * 0.75;
      y = manual.y + diff + s.size * 0.6 <= 1280 ? manual.y + diff : manual.y - diff;
    }
    drawTitle(c, w, y);
  }
}
function drawTitle(c, cap, anchor) {
  let lines = cap.text
    .trim()
    .split('\n')
    .slice(0, 3)
    .map((l) => l.trim().toUpperCase());
  // Ф10 (правка замороженной зоны — явная пометка): собственные стиль/размер/
  // отступ титра; отсутствие полей = глобальные значения. compose() не тронут,
  // offset входит через anchor — поправка на собственный отступ титра.
  const st = cap.style ?? s.style,
    base = cap.size ?? s.size;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.font = base + 'px Title, Studio, sans-serif';
  let sz = Math.min(base, (base * 656) / Math.max(1, ...lines.map((l) => c.measureText(l).width)));
  c.font = sz + 'px Title, Studio, sans-serif';
  c.lineWidth = sz * 0.16;
  c.strokeStyle = '#09080d';
  c.fillStyle = st === 'yellow' ? palette[4] : '#fff';
  let y = clamp(
    anchor + ((cap.offset ?? s.offset) - s.offset) * 12.8,
    sz * lines.length * 0.56,
    1280 - sz * lines.length * 0.56,
  );
  lines.forEach((l, i) => {
    let h = y + (i - (lines.length - 1) / 2) * sz * 1.04;
    c.strokeText(l, 360, h + sz * 0.055);
    c.strokeText(l, 360, h);
    c.fillText(l, 360, h);
  });
  return { y, half: sz * lines.length * 0.56 };
}
function origin() {
  if (!s || panel !== 'layout' || !orig.clientWidth || v.readyState < 2) return;
  let k = orig.width / W,
    m = orig.width / orig.clientWidth;
  oc.drawImage(v, 0, 0, orig.width, orig.height);
  oc.fillStyle = palette[5];
  oc.fillRect(0, 0, orig.width, orig.height);
  for (let i of [1 - layer, layer]) {
    let q = crop(i),
      [x, y, w, h] = q.map((n) => n * k);
    oc.drawImage(v, ...q, x, y, w, h);
    oc.strokeStyle = palette[i];
    oc.lineWidth = m * (i === layer ? 2.5 : 1.6);
    oc.strokeRect(x + m, y + m, w - 2 * m, h - 2 * m);
    let a = Math.min(21 * m, w, h);
    oc.fillStyle = palette[i];
    oc.beginPath();
    oc.roundRect(x, y, a, a, 3 * m);
    oc.fill();
    oc.fillStyle = palette[2];
    oc.font = `bold ${a * 0.68}px Studio`;
    oc.textBaseline = 'middle';
    oc.textAlign = 'center';
    oc.fillText(i + 1, x + a / 2, y + a * 0.54);
  }
}
function draw() {
  if (!s || v.readyState < 2) return;
  compose(ctx, v, v.currentTime);
  origin();
  clock();
  markPlaying();
}
let atEdit = null;
function clock() {
  // Пока открыт ввод времени — не перетираем поле машинным обновлением
  if (!atEdit) txt('at', time(v.currentTime));
  $('cursor').style.left = (100 * v.currentTime) / D + '%';
}
function seek(t) {
  if (!s) return;
  v.pause();
  v.currentTime = clamp(t, 0, D);
  clock();
}
function tick() {
  if (v.paused) return;
  if (v.currentTime >= s.b) {
    v.pause();
    seek(Math.max(s.a, s.b - 0.001));
    return;
  }
  draw();
  requestAnimationFrame(tick);
}
function play() {
  if (!s) return;
  if (!v.paused) {
    v.pause();
    return;
  }
  if (v.currentTime < s.a || v.currentTime >= s.b - 0.015) v.currentTime = s.a;
  v.play().catch(() => toast('Не удалось воспроизвести видео'));
}
click('play', play);
click('review', () => {
  seek(s.a);
  play();
});
click('prev', () => s && seek(v.currentTime - 0.1));
click('next', () => s && seek(v.currentTime + 0.1));
// Тап по часам превращает их в поле ввода времени: «1:23.45» + Enter → seek()
function atEditEnd(apply) {
  if (!atEdit) return;
  let input = atEdit;
  atEdit = null;
  let t = parse(input.value);
  input.remove();
  $('at').hidden = false;
  if (apply && Number.isFinite(t)) seek(t);
  else {
    if (apply) toast('Введите время, например 00:03.25');
    draw();
  }
}
function atEditStart() {
  if (!s || atEdit) return;
  v.pause();
  atEdit = document.createElement('input');
  atEdit.id = 'atIn';
  atEdit.value = time(v.currentTime, true);
  $('at').hidden = true;
  $('at').after(atEdit);
  atEdit.focus();
  atEdit.select();
  atEdit.onkeydown = (e) => {
    if (e.key === 'Enter') atEditEnd(true);
    else if (e.key === 'Escape') atEditEnd(false);
  };
  atEdit.onblur = () => atEditEnd(false);
}
$('at').title = 'Нажмите, чтобы ввести время';
$('at').onclick = atEditStart;
click('sound', () => {
  if (v) {
    v.muted = !v.muted;
    $('sound').replaceChildren(icon(v.muted ? 'VolumeX' : 'Volume2'));
    toast(v.muted ? 'Предпросмотр без звука. В файле звук останется.' : 'Звук включён');
  }
});
click('full', () => {
  $('full').replaceChildren(icon(document.body.classList.toggle('big') ? 'Minimize' : 'Maximize'));
});
// Приблизительные границы интерфейса TikTok (доля от кадра 9:16): шапка сверху, панель действий справа, описание снизу
const TIKTOK_ZONES = { top: 0.16, bottom: 0.26, right: 0.19 },
  GRID_KEY = 'sc-grid',
  // Ф6: значение 'formats' добавлено аддитивно — старые off/thirds/tiktok читаются как раньше
  GRID_MODES = ['off', 'thirds', 'tiktok', 'formats'];
let gridMode = 'off';
try {
  if (GRID_MODES.includes(localStorage.getItem(GRID_KEY))) gridMode = localStorage.getItem(GRID_KEY);
} catch {}
const gridOverlay = $('gridOverlay');
function gridPiece(cls, style, html) {
  let d = document.createElement('div');
  d.className = cls;
  d.style.cssText = style;
  if (html) d.innerHTML = html;
  return d;
}
function buildGrid() {
  gridOverlay.replaceChildren();
  gridOverlay.hidden = gridMode === 'off';
  if (gridOverlay.hidden) return;
  if (gridMode === 'thirds') {
    for (let p of [33.333, 66.667]) {
      gridOverlay.append(
        gridPiece('gline', `left:${p}%;top:0;width:1px;height:100%`),
        gridPiece('gline', `left:0;top:${p}%;width:100%;height:1px`),
      );
    }
    gridOverlay.append(gridPiece('gcenter', 'left:50%;top:50%;width:24px;height:24px;transform:translate(-50%,-50%)'));
  } else {
    if (gridMode === 'formats') {
      // Ф6: «Границы форматов» — какая часть кадра 9:16 останется видимой
      // при публикации в разных форматах. Направляющие, не кроп: compose()
      // и геометрия экспорта не меняются. Заливка вне зоны + подпись.
      const H0 = 1280,
        zone = (h) => `${(100 * (H0 - h)) / 2 / H0}%`;
      for (let [label, h] of [['9:16', H0], ['1:1', 720], ['16:9', Math.round((720 * 9) / 16)]]) {
        gridOverlay.append(
          gridPiece(
            'gshade',
            `left:0;right:0;top:0;height:${zone(h)};background:rgba(9,8,13,0.28);border-bottom:1px solid rgba(255,255,255,0.65)`,
          ),
          gridPiece(
            'gshade',
            `left:0;right:0;bottom:0;height:${zone(h)};background:rgba(9,8,13,0.28);border-top:1px solid rgba(255,255,255,0.65)`,
          ),
          gridPiece('glabel', `top:calc(${zone(h)} + 6px)`, label),
        );
      }
    }
    // Штриховки безопасности TikTok — поверх «Зоны TikTok» и «Границ форматов»
    let { top, bottom, right } = TIKTOK_ZONES;
    gridOverlay.append(
      gridPiece('gshade', `left:0;top:0;width:100%;height:${top * 100}%`),
      gridPiece('gshade', `left:0;top:${(1 - bottom) * 100}%;width:100%;height:${bottom * 100}%`),
      gridPiece(
        'gshade',
        `left:${(1 - right) * 100}%;top:${top * 100}%;width:${right * 100}%;height:${(1 - top - bottom) * 100}%`,
      ),
    );
  }
}
// Ф6: меню режимов вместо циклической кнопки — крупные тач-цели, подпись
// «направляющие, не кроп», значение живёт в sc-grid как раньше.
const GRID_LABELS = { off: 'Выкл', thirds: 'Трети', tiktok: 'Зона TikTok', formats: 'Границы форматов' };
click('gridMode', () => {
  if ($('gridMenu')) return gridMenuClose();
  let menu = document.createElement('div');
  menu.id = 'gridMenu';
  for (let m of GRID_MODES)
    menu.append(
      gridPiece(
        'gitem' + (m === gridMode ? ' active' : ''),
        '',
        `${GRID_LABELS[m]}${m === 'formats' ? '<span class="gmuted">направляющие, не кроп</span>' : ''}`,
      ),
    );
  menu.querySelectorAll('.gitem').forEach((el, i) => {
    el.onclick = (e) => {
      e.stopPropagation();
      gridMode = GRID_MODES[i];
      try {
        localStorage.setItem(GRID_KEY, gridMode);
      } catch {}
      buildGrid();
      gridMenuClose();
    };
  });
  document.querySelector('.stage').append(menu);
});
function gridMenuClose() {
  $('gridMenu')?.remove();
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#gridMenu,#gridMode')) gridMenuClose();
});
buildGrid();
// Покадровый шаг: частоту кадров определяем через mediabunny, fallback 30.
let fps = 30,
  pendingFrames = 0,
  stepQueued = false;
async function detectFps(id, src) {
  let input;
  try {
    input = read(src);
    let track = await input.getPrimaryVideoTrack();
    if (id !== sourceId || !track) return;
    let m = await track.computeFrameRateMetrics();
    if (id !== sourceId || !m?.bestGuessFrameRate) return;
    fps = clamp(Math.round(m.bestGuessFrameRate), 1, 240);
  } catch {
  } finally {
    input?.dispose();
  }
}
function queueFrames(n) {
  if (!s) return;
  v.pause();
  // Дедупликация seek: нажатия между кадрами копятся и дают один seek через rAF
  pendingFrames += n;
  if (stepQueued) return;
  stepQueued = true;
  requestAnimationFrame(() => {
    stepQueued = false;
    let n = pendingFrames;
    pendingFrames = 0;
    seek(v.currentTime + n / fps);
  });
}
document.onkeydown = (e) => {
  if (modal.open || e.target.matches('input,button,textarea')) return;
  if (e.key === 'Escape' && document.body.classList.contains('big')) $('full').click();
  if (e.code === 'Space') {
    e.preventDefault();
    play();
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    queueFrames((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1));
  }
  // Закладка на текущей позиции — по e.code, чтобы работать в любой раскладке
  if (e.code === 'KeyB') addMark();
};
function slider(id, val, out) {
  let a = $(id);
  a.value = val;
  a.style.setProperty('--value', (100 * (val - a.min)) / (a.max - a.min) + '%');
  txt(id + 'Value', out);
}
function values() {
  if (!s) return;
  let z = s.mode === 'solo' ? s.soloZ : s.layers[layer].z;
  slider('zoom', z, z.toFixed(2).replace('.', ',') + '×');
  slider('ratio', s.ratio, s.ratio + ' / ' + (100 - s.ratio));
  slider('size', s.size, s.size + ' px');
  slider('offset', s.offset, s.offset + ' %');
  all('[data-layer]').forEach((a) => a.classList.toggle('active', +a.dataset.layer === layer));
  all('[data-style]').forEach((a) => a.classList.toggle('active', a.dataset.style === s.style));
  // Ф7: состояние зеркала/поворота активного слоя и подсказка про пустые углы
  let fl = s.layers[layer];
  $('flip').classList.toggle('active', !!fl.flip);
  txt('rotValue', fl.rot ? fl.rot + '°' : '');
  $('rotHint').hidden = !(fl.rot % 180);
  draw();
}
for (let id of ['zoom', 'ratio', 'size', 'offset']) {
  let el = $(id);
  el.onpointerdown = remember;
  el.onkeydown = remember;
  el.oninput = () => {
    if (!s) return;
    if (id === 'zoom') {
      if (s.mode === 'solo') s.soloZ = +el.value;
      else s.layers[layer].z = +el.value;
    } else s[id] = +el.value;
    s.split = Math.round(12.8 * s.ratio);
    values();
  };
}
all('[data-style]').forEach(
  (a) =>
    (a.onclick = () => {
      if (s) {
        remember();
        s.style = a.dataset.style;
        values();
      }
    }),
);
all('[data-layer]').forEach(
  (a) =>
    (a.onclick = () => {
      layer = +a.dataset.layer;
      values();
    }),
);
// Ф7: зеркало/поворот активного слоя; remember() на действии, поворот по модулю 360
click('flip', () => {
  if (!s) return;
  remember();
  s.layers[layer].flip = !s.layers[layer].flip;
  values();
});
for (let [id, d] of [['rotLeft', -90], ['rotRight', 90]]) {
  $(id).onclick = () => {
    if (!s) return;
    remember();
    s.layers[layer].rot = (((s.layers[layer].rot || 0) + d) % 360 + 360) % 360;
    values();
  };
}
function openPanel(n, edit = true) {
  if (edit && !s) return;
  panel = n;
  document.body.classList.toggle('edit', edit);
  all('[data-panel]').forEach((a) => {
    let ok = a.dataset.panel === panel;
    a.classList.toggle('active', ok && (edit || !mobile.matches));
  });
  // Секции переключаем по id: у «Обрезки» нет своей кнопки (она открывается по #length).
  for (let p of ['layout', 'cut', 'text', 'peaks']) $(p).hidden = p !== panel;
  txt('heading', { layout: 'Компоновка', cut: 'Обрезка', text: 'Титры', peaks: 'Моменты' }[panel]);
  syncTabs();
  $('reset').hidden = panel === 'peaks';
  frame.classList.toggle('grab', panel === 'text');
  document.querySelector('.tools').scrollTop = 0;
  draw();
}
all('[data-panel]').forEach((a) => (a.onclick = () => openPanel(a.dataset.panel)));
function syncTabs() {
  const editing = document.body.classList.contains('edit') || !mobile.matches;
  const active = editing ? panel : '';
  all('#tabs [data-panel]').forEach((a) => a.classList.toggle('active', a.dataset.panel === active));
}
$('exportBack').onclick = () => $('exportScreen').close();
click('done', () => openPanel(panel, false));
click('length', () => openPanel('cut'));
openPanel('layout', false);
click('reset', () => {
  if (!s) return;
  remember();
  let base = structuredClone(initial);
  for (let k of {
    // В solo #reset возвращает масштаб и позицию кадра, не трогая режим
    layout: s.mode === 'solo' ? ['layers', 'split', 'ratio', 'soloY', 'soloZ'] : ['layers', 'split', 'ratio'],
    text: ['style', 'offset', 'size', 'caps'],
    cut: ['a', 'b'],
  }[panel])
    s[k] = base[k];
  if (panel === 'cut') seek(s.a);
  sync();
});
function drag(el, onDown) {
  el.onpointerdown = (e) => {
    if (!s || !e.isPrimary) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    let r = el.getBoundingClientRect(),
      xy = (p) => [(p.clientX - r.left) / r.width, (p.clientY - r.top) / r.height],
      run = onDown(...xy(e), e);
    el.onpointermove = (p) => {
      if (p.pointerId === e.pointerId) run?.(...xy(p), p);
    };
    el.onlostpointercapture = () => {
      el.onpointermove = null;
    };
  };
}
drag(orig, (x, y) => {
  remember();
  let [a, b, w, h] = crop(layer),
    dx = (a + w / 2) / W - x,
    dy = (b + h / 2) / H - y;
  if (Math.abs(dx) > w / 2 / W || Math.abs(dy) > h / 2 / H) dx = dy = 0;
  let go = (x, y) => {
    center(layer, x + dx, y + dy);
    draw();
  };
  go(x, y);
  return go;
});
// Коробка активного титра на превью — та же геометрия, что в drawTitle() (якорь:
// drawTitle). Осознанное дублирование: compose()/drawTitle() заморожены; если
// формула там изменится, повторить её здесь — sz через measureText, half = sz*lines*0.56.
function titleBox() {
  let cap = s.caps.findLast((a) => a.text.trim() && v.currentTime >= a.a - 0.00001 && v.currentTime < a.b);
  if (!cap) return null;
  let lines = cap.text
      .trim()
      .split('\n')
      .slice(0, 3)
      .map((l) => l.trim().toUpperCase())
      .filter(Boolean),
    sz;
  if (!lines.length) return null;
  // Ф10: та же подстановка собственных стиль/размер/отступ, что в drawTitle()
  // (якорь: drawTitle) — иначе коробка перетаскивания разойдётся с отрисовкой
  const base = cap.size ?? s.size;
  ctx.save();
  ctx.font = base + 'px Title, Studio, sans-serif';
  sz = Math.min(base, (base * 656) / Math.max(1, ...lines.map((l) => ctx.measureText(l).width)));
  ctx.restore();
  let half = sz * lines.length * 0.56,
    // Слияние: solo-якорь 640 + пер-титровый offset Ф10 + cap в возврате
    // (его требует драг титров titleDrag — потеря cap ломает titleDrag)
    y = clamp((s.mode === 'solo' ? 640 : s.split) + (cap.offset ?? s.offset) * 12.8, half, 1280 - half);
  return { top: y - half, bottom: y + half, cap };
}
// Драг титра пальцем: вертикаль меняет s.offset синхронно со слайдером #offset,
// горизонталь не вводится (drawTitle центрует по x=360). remember() на старте
// движения — undo покрывает перемещение; тап без движения остаётся play().
function titleDrag(x, y, cap) {
  let moved = false,
    // Ф10: у титра с собственным offset двигаем именно его, у обычного — глобальный
    own = cap?.offset != null,
    start = own ? cap.offset : s.offset;
  frame.onpointerup = () => {
    if (!moved) play();
  };
  return (xx, yy) => {
    if (!moved) {
      // Порог 0.015 — тот же, что у drag кадрирования
      if (Math.abs(yy - y) < 0.015) return;
      moved = true;
      remember();
    }
    let next = clamp(Math.round(start + (yy - y) * 100), -18, 18);
    if (own) cap.offset = next;
    else s.offset = next;
    values();
  };
}
// В solo палец двигает единственный кадр по вертикали: s.soloY — доля
// свободного места; клампы в soloLayout() не дают оголить края
function soloDrag(x, y) {
  let start = s.soloY,
    moved = false;
  frame.onpointerup = () => {
    if (!moved) play();
  };
  return (xx, yy) => {
    if (!moved) {
      if (Math.abs(yy - y) < 0.015) return;
      moved = true;
      remember();
    }
    s.soloY = clamp(start + (yy - y), 0, 1);
    draw();
  };
}
drag(frame, (x, y, e) => {
  // В панели «Текст» палец в коробке титра двигает титр, иначе — кадрирование
  if (panel === 'text') {
    let box = titleBox();
    if (box && y * 1280 >= box.top && y * 1280 <= box.bottom) return titleDrag(x, y, box.cap);
  }
  if (s.mode === 'solo') return soloDrag(x, y);
  let i = +(y > s.split / 1280),
    [a, b, w, h] = crop(i),
    moved = false;
  frame.onpointerup = () => {
    if (!moved) play();
  };
  return (xx, yy) => {
    if (!moved) {
      if (Math.hypot(xx - x, yy - y) < 0.015) return;
      moved = true;
      layer = i;
      remember();
      values();
    }
    center(i, (a + w / 2 - (xx - x) * w) / W, (b + h / 2 - ((yy - y) * 1280 * w) / 720) / H);
    draw();
  };
});
// Дубликат фрагмента: снимки полной обрезки — полные состояния обрезки,
// никакой связи с закладками (это точки на шкале)
function fragments() {
  let box = $('fragments');
  box.replaceChildren();
  if (!s) return;
  s.fragments.forEach((f) => {
    let chip = document.createElement('button');
    // Активный (совпадающий с текущими a/b) чип подсвечен
    chip.className = f.a === s.a && f.b === s.b ? 'frag active' : 'frag';
    chip.textContent = round(f.b - f.a).toFixed(2).replace('.', ',') + ' с';
    chip.title = time(f.a, true) + ' — ' + time(f.b, true);
    chip.onclick = () => applyFragment(f);
    box.append(chip);
  });
}
function applyFragment(f) {
  // Клампы как в bound(): у фрагмента всегда есть минимальная длина
  let l = Math.min(0.1, D);
  remember();
  s.a = clamp(round(f.a), 0, D - l);
  s.b = clamp(round(f.b), s.a + l, D);
  timeline();
  fragments();
  seek(s.a);
  sfx.play('apply');
  toast('Фрагмент применён');
}
click('dup', () => {
  if (!s) return;
  remember();
  sfx.play('dup');
  s.fragments.push({
    a: s.a,
    b: s.b,
    layers: structuredClone(s.layers),
    split: s.split,
    ratio: s.ratio,
  });
  // Максимум 4 снимка — старейший вытесняется, чтобы не раздувать снимок автосохранения
  s.fragments = s.fragments.slice(-4);
  fragments();
  toast('Фрагмент сохранён');
});
// Закладки на таймлайне: точки на шкале, с дубликатами фрагментов не связаны
function marks() {
  let box = $('marks');
  box.replaceChildren();
  if (!s) return;
  [...s.marks].sort((a, b) => a - b).forEach((t) => {
    let m = document.createElement('button');
    m.className = 'mark';
    m.style.left = (100 * t) / D + '%';
    m.title = time(t, true);
    m.setAttribute('aria-label', 'Закладка ' + time(t, true));
    // Маркер перехватывает pointerdown до drag(#strip) — по образцу ручек #left/#right
    m.onpointerdown = (e) => {
      e.stopPropagation();
      let removed = false,
        timer = setTimeout(() => {
          removed = true;
          remember();
          s.marks.splice(s.marks.indexOf(t), 1);
          marks();
          toast('Закладка удалена');
        }, 600);
      m.onpointerup = () => {
        clearTimeout(timer);
        if (!removed) seek(t);
      };
      m.onpointercancel = () => clearTimeout(timer);
    };
    box.append(m);
  });
}
function addMark() {
  if (!s) return;
  remember();
  sfx.play('mark');
  s.marks.push(clamp(round(v.currentTime), 0, D));
  marks();
  toast('Закладка добавлена');
}
click('mark', addMark);
// Нарезка на равные отрезки: живой расчёт до запуска — N клипов и честный остаток
function slicePreview() {
  if (!s) return;
  let L = parse($('sliceLen').value),
    cuts = Number.isFinite(L) ? slice(D, L) : [];
  $('exportSlices').disabled = !cuts.length;
  txt('sliceBtn', `Экспортировать ${cuts.length} клипов`);
  txt(
    'sliceCalc',
    !Number.isFinite(L) || L <= 0
      ? 'Введите длину отрезка в секундах'
      : cuts.length
        ? `${cuts.length} клипов · остаток ${round(D - cuts.length * L).toString().replace('.', ',')} с будет отброшен`
        : 'Видео короче отрезка',
  );
}
$('sliceLen').oninput = slicePreview;
click('exportSlices', () => {
  if (!s || busy) return;
  let cuts = slice(D, parse($('sliceLen').value));
  if (!cuts.length) return;
  remember();
  s.slices = cuts;
  exportSeries();
});
function timeline() {
  if (!s) return;
  let a = s.a / D,
    b = s.b / D;
  $('range').style.left = a * 100 + '%';
  $('range').style.right = 100 - b * 100 + '%';
  $('film').style.filter = 'none';
  let bg = `linear-gradient(to right,${palette[5]} ${a * 100}%,transparent ${a * 100}% ${b * 100}%,${palette[5]} ${b * 100}%)`;
  $('range').parentNode.style.setProperty('--mask', bg);
  $('length').lastElementChild.textContent =
    round(s.b - s.a)
      .toFixed(2)
      .replace('.', ',') + ' с';
  txt('duration', 'Длительность клипа: ' + time(s.b - s.a, true));
  for (let k of ['a', 'b']) $(k).value = time(s[k], true);
  peakButtons();
  clock();
}
function bound(k, n) {
  if (!Number.isFinite(n)) {
    toast('Введите время, например 00:03.25');
    timeline();
    return;
  }
  let l = Math.min(0.1, D);
  s[k] = k === 'a' ? clamp(round(n), 0, s.b - l) : clamp(round(n), s.a + l, D);
  seek(k === 'b' ? s.b - 0.001 : s.a);
  timeline();
}
// Ф8: прижатие обрезки к пику громкости — чистая функция от готового momentData:
// для a — ближайший пик строго меньше s.a, для b — строго больше s.b.
// Граница уже на пике (ближе 0,01 с) — нажатие ничего не изменит, возвращаем null.
function peakFor(k) {
  if (!s || !momentData.length) return null;
  if (momentData.some((t) => Math.abs(t - s[k]) <= 0.01)) return null;
  let best = null;
  for (let t of momentData) {
    if ((t > s[k]) !== (k === 'b')) continue;
    if (best === null || Math.abs(t - s[k]) < Math.abs(best - s[k])) best = t;
  }
  return best;
}
function peakButtons() {
  for (let k of ['a', 'b']) {
    let b = $('peak' + k.toUpperCase());
    if (!b) continue;
    let t = peakFor(k),
      onPeak = s && momentData.some((u) => Math.abs(u - s[k]) <= 0.01);
    b.disabled = !s || t === null;
    b.title = t !== null
      ? 'Пик ' + time(t, true)
      : !s || !momentData.length
        ? 'Пики появятся после анализа звука'
        : onPeak
          ? 'Граница уже на пике'
          : k === 'a'
            ? 'Пика слева нет'
            : 'Пика справа нет';
  }
}
for (let k of ['a', 'b']) {
  let box = document.createElement('div');
  box.innerHTML = `<label for="${k}">${k === 'a' ? 'Начало' : 'Конец'}<button class="tiny">По курсору</button><button class="tiny peak" id="peak${k.toUpperCase()}"><i>AudioWaveform</i>К пику</button></label><div class="row"><button class="step">−0,1</button><input id="${k}" inputmode="decimal"><button class="step">+0,1</button></div>`;
  $('bounds').append(box);
  box.querySelector('.peak').onclick = () => {
    let t = peakFor(k);
    if (t === null) return;
    remember();
    bound(k, t);
    sfx.play('apply');
  };
  box.querySelector('.tiny').onclick = (e) => {
    e.preventDefault();
    remember();
    bound(k, v.currentTime);
  };
  box.querySelectorAll('.step').forEach(
    (b, i) =>
      (b.onclick = () => {
        remember();
        bound(k, s[k] + (i ? 0.1 : -0.1));
      }),
  );
  $(k).onchange = () => {
    remember();
    bound(k, parse($(k).value));
  };
  $(k).onkeydown = (e) => {
    if (e.key === 'Enter') $(k).blur();
  };
}
// Ф8: кнопки «К пику» созданы после стартового renderIcons() — рендерим их иконки
renderIcons();
drag($('strip'), (x, y, e) => {
  let k = e.target.id === 'left' ? 'a' : e.target.id === 'right' ? 'b' : null;
  if (k) {
    remember();
    return (t) => bound(k, t * D);
  }
  if (e.target.closest('.mark')) return;
  // Ф2: одиночный тап/скраб как раньше, но первый seek отложен до закрытия
  // окна двойного тапа; движение гасит таймер — скраб не откатывается.
  tapOrLoupe(x);
  let went = false;
  return (mx) => {
    if (!went) {
      went = true;
      clearTimeout(tapTimer);
      tapTimer = null;
      lastTap = null;
    }
    seek(mx * D);
  };
});
// Ф2: двойной тап по #strip (до 300 мс, 24 px) открывает лупу над таймлайном.
// Лупа — только навигация: a/b не трогает, remember() не вызывает.
let tapTimer = null,
  lastTap = null;
function tapOrLoupe(x) {
  if (lastTap && performance.now() - lastTap.at <= 300 && Math.abs(lastTap.x - x) < 24 / $('strip').clientWidth) {
    clearTimeout(tapTimer);
    let x0 = lastTap.x;
    tapTimer = lastTap = null;
    openLoupe(x0);
    return;
  }
  lastTap = { at: performance.now(), x };
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => {
    tapTimer = null;
    seek(x * D);
  }, 300);
}
function openLoupe(x) {
  if (!s || modal.open || $('exportScreen').open) return;
  v.pause();
  let box = $('loupe'),
    c = $('loupeCanvas');
  c.width = 1440;
  c.height = 120;
  box.hidden = false;
  box.dataset.t = clamp(Math.round(x * D * fps) / fps, 0, D);
  loupeDraw();
}
function loupeDraw() {
  let box = $('loupe'),
    c = $('loupeCanvas');
  if (box.hidden) return;
  let t = +box.dataset.t,
    f = c.getContext('2d'),
    span = Math.min(6, D),
    n = filmImages.length;
  f.fillStyle = css('surface-secondary') || '#1c1c22';
  f.fillRect(0, 0, c.width, 74);
  // Кадры: window ±span/2 вокруг t; filmImages покрывают [0, D] равномерно,
  // без них (D > 900) рисуем само видео
  for (let i = 0; i < 6; i++) {
    let tt = t + span * ((i + 0.5) / 6 - 0.5);
    if (tt < 0 || tt > D) continue;
    let img = n ? filmImages[clamp(Math.floor((tt / D) * n), 0, n - 1)] || v : v,
      kw = img.videoWidth ? img.videoWidth / W : img.width / W,
      kh = img.videoHeight ? img.videoHeight / H : img.height / H,
      q = initialCrop[0];
    f.drawImage(img, q[0] * kw, q[1] * kh, q[2] * kw, q[3] * kh, (i * c.width) / 6, 0, c.width / 6, 74);
  }
  // Волна тем же окном: 360 бинов RMS на весь исходник
  f.fillStyle = palette[3];
  let m = waveData.reduce((a, b) => Math.max(a, b || 0), 0.00001);
  for (let X = 0; X < c.width; X += 4) {
    let bin = clamp(Math.round((((t + span * (X / c.width - 0.5)) / D) * 360) | 0), 0, 359),
      h = Math.max(1, ((waveData[bin] || 0) / m) * 36);
    f.fillRect(X, 100 - h / 2, 2.6, h);
  }
  f.fillStyle = 'rgba(255,255,255,0.12)';
  f.fillRect(0, 74, c.width, 2);
}
function closeLoupe(apply) {
  if ($('loupe').hidden) return;
  let t = +$('loupe').dataset.t;
  $('loupe').hidden = true;
  lastTap = null;
  if (apply && Number.isFinite(t)) seek(t);
}
click('loupeDone', () => closeLoupe(true));
// Тап вне лупы закрывает её с применением
document.addEventListener(
  'pointerdown',
  (e) => {
    if (!$('loupe').hidden && !e.target.closest('#loupe')) closeLoupe(true);
  },
  true,
);
// Drag внутри лупы двигает позицию с точностью до кадра (1/fps)
drag($('loupeCanvas'), (x) => {
  let t0 = +$('loupe').dataset.t,
    span = Math.min(6, D);
  return (mx) => {
    $('loupe').dataset.t = clamp(Math.round((t0 + (mx - x) * span) * fps), 0, Math.round(D * fps)) / fps;
    loupeDraw();
  };
});
// Ф10: буфер стиля титров — переменная модуля, живёт до перезагрузки страницы
let copiedStyle = null;
// Тестовый шов: UI-тесты читают живое состояние редактора (localStorage пишется
// с задержкой и не содержит промежуточных состояний)
window.__sc = () => ({
  t: v.currentTime,
  split: s.split,
  offset: s.offset,
  layers: JSON.parse(JSON.stringify(s.layers)),
  caps: JSON.parse(JSON.stringify(s.caps)),
  copied: copiedStyle ? { ...copiedStyle } : null,
  box: titleBox(),
});
function captions() {
  $('captions').replaceChildren();
  s.caps.forEach((c, i) => {
    let box = document.createElement('div');
    box.className = 'caption';
    box.innerHTML = `<textarea aria-label="Титр ${i + 1}" placeholder="Ваш текст" rows="2" maxlength="100"></textarea><div class="row"><input aria-label="Титр ${i + 1}: начало" inputmode="decimal">–<input aria-label="Титр ${i + 1}: конец" inputmode="decimal"><button aria-label="К титру"><i>Play</i></button><button aria-label="Скопировать стиль" title="Скопировать стиль, размер и отступ титра"><i>Copy</i></button><button aria-label="Применить стиль" title="Применить скопированный стиль"><i>Paintbrush</i></button><button aria-label="Удалить титр"><i>Trash2</i></button></div>`;
    $('captions').append(box);
    let ta = box.querySelector('textarea');
    ta.value = c.text;
    ta.onfocus = () => {
      remember();
      textHook(`Титр ${i + 1}`); // Ф9: снимок текста до начала правки этого титра
      if (v.currentTime < c.a || v.currentTime >= c.b) seek(c.a);
    };
    ta.oninput = () => {
      ta.value = ta.value.split('\n').slice(0, 3).join('\n');
      c.text = ta.value;
      draw();
    };
    box.querySelectorAll('input').forEach((a, j) => {
      let k = j ? 'b' : 'a';
      a.value = time(c[k], true);
      a.onchange = () => {
        let t = parse(a.value);
        if (!Number.isFinite(t) || t < 0 || t > D + 0.005 || (j ? t <= c.a : t >= c.b))
          toast('Проверьте начало и конец титра');
        else {
          remember();
          c[k] = Math.min(t, D);
          seek(c.a);
        }
        a.value = time(c[k], true);
      };
    });
    let [go, copyBtn, applyBtn, del] = box.querySelectorAll('button');
    go.onclick = () => seek(c.a);
    // Ф10: буфер стиля — переменная модуля, живёт в сессии; применение создаёт
    // собственные поля титра; disabled без копии
    copyBtn.onclick = () => {
      copiedStyle = { style: c.style ?? s.style, size: c.size ?? s.size, offset: c.offset ?? s.offset };
      toast('Стиль титра скопирован');
      captions();
    };
    applyBtn.disabled = !copiedStyle;
    applyBtn.onclick = () => {
      if (!copiedStyle) return;
      remember();
      Object.assign(c, structuredClone(copiedStyle));
      captions();
      draw();
    };
    del.onclick = () => {
      remember();
      s.caps.splice(i, 1);
      captions();
      draw();
    };
  });
  renderIcons();
}
click('add', () => {
  remember();
  let a = v.currentTime >= s.b - 0.03 ? s.a : clamp(round(v.currentTime), s.a, s.b);
  s.caps.push({ a, b: Math.min(s.b, a + 3), text: '' });
  seek(a);
  captions();
  all('textarea').at(-1).focus();
});
// Сегмент режима в панели «Кадр»: слои/пропорции/схема исходника существуют
// только в duo — в solo прячем (не disable), масштаб остаётся общим
function syncMode() {
  if (!s) return;
  const solo = s.mode === 'solo';
  for (let id of ['layers', 'originBox', 'ratioBox']) $(id).hidden = solo;
  // Вертикальный исходник в solo бессмысленен — честная подсказка (R4)
  $('soloHint').hidden = !solo || H / W <= 1;
  all('#modeSwitch [data-mode]').forEach((b) =>
    b.classList.toggle('active', (b.dataset.mode === 'solo') === solo),
  );
}
all('#modeSwitch [data-mode]').forEach(
  (b) =>
    (b.onclick = () => {
      if (!s || b.dataset.mode === s.mode) return;
      // Режим — часть монтажа: через remember(), undo возвращает прежний
      // режим; layers/split/ratio в s не трогаются — возврат в duo точен
      remember();
      s.mode = b.dataset.mode;
      syncMode();
      draw();
    }),
);
function sync() {
  values();
  syncMode();
  timeline();
  captions();
  fragments();
  marks();
  renderWords();
  buttons();
}
const read = (blob) => new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
function filmstrip() {
  if (!s) return;
  let f = $('film'),
    c = f.getContext('2d'),
    n = mobile.matches ? 7 : 14;
  f.width = 96 * n;
  f.height = 74;
  for (let i = 0; i < n; i++) {
    let img = filmImages[Math.floor((i * 14) / n)] || v;
    for (let j = 0; j < 2; j++) {
      let [x, y, w, h] = initialCrop[j],
        kw = img.videoWidth ? 1 : img.width / W,
        kh = img.videoHeight ? 1 : img.height / H;
      let r = Math.min(w / 48, h / 74);
      c.drawImage(
        img,
        (x + (w - r * 48) / 2) * kw,
        (y + (h - r * 74) / 2) * kh,
        r * 48 * kw,
        r * 74 * kh,
        96 * i + 48 * j,
        0,
        48,
        74,
      );
    }
  }
}
let initialCrop;
function ruler() {
  if (!s) return;
  let n = mobile.matches ? 4 : 8;
  $('ticks').innerHTML = Array.from(
    { length: n + 1 },
    (_, i) => `<span style="left:${(i / n) * 100}%">${time((D * i) / n, D < 6)}</span>`,
  ).join('');
  filmstrip();
}
mobile.onchange = () => {
  ruler();
  openPanel(panel, false);
};
async function thumbs(id, src) {
  let input;
  try {
    input = read(src);
    let track = await input.getPrimaryVideoTrack();
    if (!track || D > 900) return;
    let sink = new CanvasSink(track, {
        width: Math.round(400 * Math.min(1, W / H)),
        height: Math.round(400 * Math.min(1, H / W)),
        fit: 'fill',
      }),
      i = 0;
    for await (let item of sink.canvasesAtTimestamps(
      Array.from({ length: 14 }, (_, i) => ((i + 0.3) * D) / 14),
    )) {
      if (id !== sourceId) return;
      if (item) filmImages[i] = item.canvas;
      i++;
      filmstrip();
    }
  } catch {
  } finally {
    input?.dispose();
  }
}
function wave() {
  let c = $('wave').getContext('2d');
  c.clearRect(0, 0, 1440, 50);
  let m = waveData.reduce((a, b) => Math.max(a, b || 0), 0.00001);
  c.fillStyle = palette[3];
  for (let x = 0; x < 360; x++) {
    let h = Math.max(1, ((waveData[x] || 0) / m) * 42);
    c.fillRect(x * 4, 25 - h / 2, 2.6, h);
  }
}
function moments() {
  let root = $('moments');
  root.replaceChildren();
  if (scan) {
    root.textContent = scan;
    return;
  }
  for (let t of momentData) {
    let a = clamp(round(t - 5), 0, Math.max(D - 10, 0)),
      b = Math.min(a + 10, D);
    let el = document.createElement('button');
    el.className = 'wide soft';
    el.innerHTML = `<i>AudioWaveform</i> ${time(a, true)} – ${time(b, true)} <span class="push muted">Пик ${time(t)}</span>`;
    el.onclick = () => {
      remember();
      s.a = a;
      s.b = b;
      timeline();
      seek(a);
      openPanel('cut');
      toast('Фрагмент выбран');
    };
    root.append(el);
  }
  renderIcons();
  // Ф8: анализ звука завершён — пересчитываем состояние кнопок «К пику»
  peakButtons();
}
async function analyze(id, src) {
  let input;
  try {
    input = read(src);
    let audio = await input.getPrimaryAudioTrack();
    if (id !== sourceId) return;
    if (!audio) {
      scan = 'В исходнике нет звуковой дорожки.';
      return;
    }
    let sink = new AudioBufferSink(audio),
      bins = [],
      limit = Math.min(D, 1800),
      last = 0;
    for await (let { buffer, timestamp: t } of sink.buffers(0, limit)) {
      if (id !== sourceId) return;
      let value = 0;
      for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        let a = buffer.getChannelData(ch);
        for (let i = 0; i < a.length; i += 4) value += a[i] * a[i];
      }
      let rms = Math.sqrt((value * 4) / buffer.length / buffer.numberOfChannels),
        b = Math.max(0, Math.floor(t * 4)),
        x = clamp(Math.floor((t * 360) / D), 0, 359);
      bins[b] = Math.max(bins[b] || 0, rms);
      waveData[x] = Math.max(waveData[x] || 0, rms);
      if (performance.now() - last > 400) {
        last = performance.now();
        scan = 'Анализ звука: ' + Math.floor((100 * t) / limit) + ' %';
        moments();
        wave();
        await new Promise((r) => setTimeout(r, 1));
      }
    }
    if (id !== sourceId) return;
    wave();
    let sorted = bins
      .map((val, i) => [val, i * 0.25])
      .filter(Boolean)
      .sort((a, b) => b[0] - a[0]);
    for (let [value, t] of sorted) {
      let p = clamp(t - 5, 0, Math.max(0, D - 10));
      if (
        value > 0.001 &&
        momentData.every((u) => Math.abs(clamp(u - 5, 0, Math.max(0, D - 10)) - p) >= Math.min(7, D / 3))
      )
        momentData.push(t);
      if (momentData.length === 5) break;
    }
    scan = momentData.length ? '' : 'Заметных всплесков не найдено.';
  } catch {
    if (id === sourceId) scan = 'Для этой дорожки анализ звука недоступен.';
  } finally {
    input?.dispose();
    if (id === sourceId) {
      moments();
      if (D > 1800)
        $('moments').insertAdjacentHTML('beforeend', '<p>Анализ ограничен первыми 30 минутами.</p>');
    }
  }
}
let pendingRestore = null;
async function load(src, name, demo = false, ticket = ++job) {
  let next = document.createElement('video'),
    path = URL.createObjectURL(src);
  next.playsInline = true;
  next.preload = 'auto';
  try {
    await Promise.race([
      new Promise((ok, fail) => {
        next.onloadeddata = ok;
        next.onerror = fail;
        next.src = path;
        next.load();
      }),
      new Promise((_, fail) => setTimeout(fail, 30000)),
    ]);
    if (!next.videoWidth || !Number.isFinite(next.duration) || next.duration <= 0.05) throw Error();
    if (ticket !== job) {
      URL.revokeObjectURL(path);
      return;
    }
  } catch (e) {
    URL.revokeObjectURL(path);
    throw e;
  }
  if (v) {
    v.pause();
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(url);
  }
  v = next;
  source = src;
  url = path;
  D = v.duration;
  W = v.videoWidth;
  H = v.videoHeight;
  let id = ++sourceId;
  layer = 0;
  assistant.reset();
  wordIndex = 0;
  let ratio = demo ? 45 : W / H < 0.7 ? 43 : 40,
    split = Math.round(12.8 * ratio);
  s = {
    ratio,
    split,
    layers: demo
      ? [
          { x: 0.25, y: 0.5, z: 1.18 },
          { x: 0.75, y: 0.5, z: 1.01 },
        ]
      : W < H
        ? [
            { x: 0.5, y: ratio / 200, z: 1 },
            { x: 0.5, y: 0.5 + ratio / 200, z: 1 },
          ]
        : [
            { x: 0.22, y: 0.24, z: 2.1 },
            { x: 0.54, y: 0.5, z: 1 },
          ],
    size: 79,
    style: 'white',
    offset: 0,
    words: [],
    fullTranscript: false,
    caps: [{ text: demo ? 'ВОТ ЭТО ЗАНОС!' : '', a: 0, b: D }],
    a: 0,
    b: Math.min(60, D),
  };
  // Сохранённый после перезагрузки монтаж применяем только при совпадении длительности и размеров
  let restored = null;
  if (
    pendingRestore &&
    pendingRestore.duration === D &&
    pendingRestore.width === W &&
    pendingRestore.height === H
  ) {
    restored = pendingRestore;
    pendingRestore = null;
    s = restored.state;
  }
  initial = structuredClone(s);
  // Новые поля волны 2 — аддитивные: старые снимки проектов читаются без них
  s.fragments ||= [];
  s.marks ||= [];
  // Ф7 + «Одно видео» — аддитивные поля одной схемы version 2 (старые снимки
  // читаются без них); initial гидратируется тоже — #reset возвращает канонические
  // значения. Отсутствие mode = duo (все старые проекты — duo).
  for (let st of [s, initial]) {
    st.layers.forEach((l) => {
      l.flip ||= false;
      l.rot ||= 0;
    });
    st.mode ||= 'duo';
    st.soloY ||= 0.5;
    st.soloZ ||= 1;
    st.slices ||= [];
  }
  // Ф14: у демо нет карточки в реестре; восстановленный проект продолжает свой id.
  // Реестровые записи хранят поле id, снимок sc-project — projectId: принимаем оба.
  isDemo = demo;
  if (restored?.projectId ?? restored?.id) projectId = restored.projectId ?? restored.id;
  else if (demo) projectId = null;
  else projectId = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  initialCrop = [crop(0), crop(1)];
  // Undo-история не сохраняется — осознанное упрощение: после восстановления начинаем с чистой
  hist = [];
  future = [];
  filmImages = [];
  // Ф9: новое видео — история правок текста пуста
  textHistory.clear();
  momentData = [];
  waveData = [];
  scan = 'Анализ звука…';
  orig.width = Math.round(800 * Math.min(1, W / H));
  orig.height = Math.round(800 * Math.min(1, H / W));
  orig.style.aspectRatio = `${W}/${H}`;
  v.onseeked = draw;
  v.onplay = () => {
    $('play').replaceChildren(icon('Pause'));
    $('play').ariaLabel = 'Пауза';
    tick();
  };
  v.onpause = () => {
    $('play').replaceChildren(icon('Play'));
    $('play').ariaLabel = 'Смотреть';
    draw();
  };
  v.onended = draw;
  v.onerror = () => {
    if (v === next) toast('Ошибка декодирования исходного видео');
  };
  $('sound').replaceChildren(icon('Volume2'));
  $('loader').hidden = true;
  txt('filename', name);
  txt('total', time(D));
  openPanel('layout', false);
  sync();
  ruler();
  wave();
  moments();
  if (!demo) {
    close();
    toast('Видео открыто на устройстве');
  }
  // Ф14: проект попадает в автосохранение и реестр сразу после открытия —
  // не дожидаясь первой правки (демо в реестр не пишется — gates в write())
  store.remember(snapshot());
  titleFonts.then(draw);
  detectFps(id, src);
  if (restored) seek(clamp(restored.cursor, 0, D));
  analyze(id, src);
  thumbs(id, src);
}
async function demo() {
  let ticket = ++job;
  try {
    let r = await fetch('demo.mp4');
    if (!r.ok) throw Error();
    await load(await r.blob(), 'Деморолик', true, ticket);
  } catch {
    if (!s) txt('loader', 'Выберите видео через «Импорт»');
  }
}
const problem = '<p class="error" id="error" role="alert"></p>';
function importer() {
  dialog(
    'Импорт видео',
    `<p>Выберите своё видео или запись, которую разрешено монтировать. Обработка идёт в браузере, без загрузки на наш сервер.</p><button id="pick" class="primary wide"><i>FolderOpen</i>Выбрать файл</button>${store.listProjects().length ? '<button class="wide soft" id="projects"><i>Film</i>Мои проекты</button>' : ''}<div class="divider"></div><label for="direct">Прямая ссылка на видео</label><input type="url" id="direct" placeholder="https://…/stream.mp4"><p class="muted">Нужен HTTPS-файл с разрешённым доступом из браузера (CORS), до 500 МБ. Страницы Twitch и YouTube не подойдут.</p><button class="wide soft" id="fromUrl"><i>Link2</i>Открыть по ссылке</button>${problem}${s ? '<p class="muted">Импорт заменит текущий монтаж.</p>' : ''}`,
  );
  click('pick', () => $('file').click());
  if (store.listProjects().length) click('projects', openProjects);
  click('fromUrl', async () => {
    let link;
    try {
      link = new URL($('direct').value);
      if (
        link.protocol !== 'https:' ||
        link.username ||
        link.password ||
        /(^|\.)(youtube\.com|youtu\.be|twitch\.tv)$/.test(link.hostname)
      )
        throw Error();
    } catch {
      return err('Нужна прямая HTTPS-ссылка на видеофайл.');
    }
    let ac = (abort = new AbortController());
    $('fromUrl').disabled = $('pick').disabled = true;
    txt('fromUrl', 'Загрузка…');
    try {
      let r = await fetch(link, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: ac.signal });
      if (!r.ok || !r.body || r.headers.get('Content-Type')?.startsWith('text/')) throw Error();
      let reader = r.body.getReader(),
        chunks = [],
        size = 0;
      for (;;) {
        let { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 500e6) {
          reader.cancel();
          throw RangeError();
        }
        chunks.push(value);
        txt('fromUrl', `Загрузка: ${(size / 1e6).toFixed(1)} МБ`);
      }
      let blob = new Blob(chunks, { type: r.headers.get('Content-Type')?.split(';')[0] || 'video/mp4' });
      if (!ac.signal.aborted) await load(blob, 'Видео по ссылке');
    } catch (e) {
      if (ac.signal.aborted) return;
      err(
        e instanceof RangeError
          ? 'Файл больше 500 МБ. Выберите его с устройства.'
          : 'Ссылка недоступна, формат не поддерживается или сервер запрещает CORS. Выберите файл с устройства.',
      );
      txt('fromUrl', 'Открыть по ссылке');
      $('fromUrl').disabled = $('pick').disabled = false;
    }
  });
}
click('import', importer);
click('change', importer);
$('file').onchange = async (e) => {
  let f = e.target.files[0];
  if (!f) return;
  e.target.value = '';
  try {
    await load(f, f.name);
  } catch {
    err('Не получилось открыть видео. Попробуйте MP4 с H.264 и AAC.');
  }
};
function profile() {
  try {
    return JSON.parse(localStorage.getItem('sc-profile')) || {};
  } catch {
    return {};
  }
}
function avatar() {
  let name = profile().nick;
  if (name) txt('profile', name[0].toUpperCase());
  else $('profile').replaceChildren(icon('UserRound'));
}
avatar();
click('profile', () => {
  dialog(
    'Профиль стримера',
    `<p>Ссылки на каналы хранятся только в этом браузере. Без входа в аккаунты и скачивания трансляций.</p><label for="nick">Имя стримера</label><input id="nick" maxlength="45" placeholder="Ник"><label for="tw">Twitch</label><input type="url" id="tw" placeholder="https://twitch.tv/…"><label for="yt">YouTube</label><input type="url" id="yt" placeholder="https://youtube.com/@…"><label class="check"><input type="checkbox" id="sfx">Звуковые сигналы</label>${problem}<button class="wide primary" id="save">Сохранить</button>`,
  );
  let p = profile();
  for (let k of ['nick', 'tw', 'yt']) {
    $(k).value = p[k] || '';
    if (k !== 'nick' && p[k]?.startsWith('https://')) {
      let a = document.createElement('a');
      a.className = 'link';
      a.rel = 'noopener noreferrer';
      a.target = '_blank';
      a.href = p[k];
      a.textContent = 'Открыть канал ↗';
      $(k).after(a);
    }
  }
  $('sfx').checked = sfx.isOn();
  // Выбор сохраняется сразу, как и sc-grid — независимо от кнопки «Сохранить»
  $('sfx').onchange = () => {
    try {
      localStorage.setItem('sc-sfx', $('sfx').checked ? 'on' : 'off');
    } catch {}
  };
  click('save', () => {
    let o = { nick: $('nick').value.trim() };
    for (let key of ['tw', 'yt']) {
      let val = $(key).value.trim();
      if (!val) continue;
      let site = key === 'tw' ? 'twitch.tv' : 'youtube.com';
      try {
        let u = new URL(val);
        if (
          u.protocol !== 'https:' ||
          !['', 'www.', 'm.'].some((a) => u.hostname === a + site) ||
          u.username ||
          u.password ||
          u.pathname.length < 2
        )
          throw Error();
        o[key] = u.href;
      } catch {
        return err('Проверьте ссылку на канал ' + site);
      }
    }
    try {
      localStorage.setItem('sc-profile', JSON.stringify(o));
      avatar();
      close();
      toast('Профиль сохранён');
    } catch {
      err('Браузер запретил локальное сохранение');
    }
  });
});
let resultUrl,
  seriesState = null;
// Быстрый повтор прошлого экспорта: снимок параметров пишется в отдельный ключ,
// путь экспорта MP4 при повторе не меняется
const LAST_KEY = 'sc-last-export';
function lastExport() {
  try {
    let d = JSON.parse(localStorage.getItem(LAST_KEY));
    return d?.state ? d : null;
  } catch {
    return null;
  }
}
function openExport() {
  txt('exportSummary', `MP4 · 720 × 1280 · 9:16 · ${time(s.b - s.a, true)}`);
  let saved = lastExport(),
    ok = !!saved && Math.abs(saved.duration - D) <= 0.05 && saved.width === W && saved.height === H;
  $('repeatExport').hidden = !ok;
  $('repeatHint').hidden = !ok;
  if (ok)
    txt(
      'repeatHint',
      `фрагмент ${time(saved.state.a, true)} — ${time(saved.state.b, true)}, ${new Date(saved.savedAt).toLocaleString()}`,
    );
  $('exportScreen').showModal();
}
click('repeatExport', () => {
  let saved = lastExport();
  if (!saved) return;
  remember();
  s = structuredClone(saved.state);
  seek(clamp(v.currentTime, s.a, s.b));
  sync();
  $('exportScreen').close();
  // Повтор идёт ровно тем же потоком, что и обычный экспорт
  $('makeMp4').click();
});
click('export', () => {
  if (!s) return;
  openExport();
});
click('makeMp4', () => {
  // Параметры пишем до кодирования: «последним» считается и неуспешный набор — так задумано
  try {
    localStorage.setItem(
      LAST_KEY,
      JSON.stringify({
        duration: D,
        width: W,
        height: H,
        state: structuredClone(s),
        savedAt: Date.now(),
        name: $('filename').textContent,
      }),
    );
  } catch {}
  $('exportScreen').close();
  dialog(
    'Экспорт клипа',
    `<p>MP4 · 720 × 1280 · 9:16 · ${time(s.b - s.a, true)}</p><p id="audioInfo">Проверяем дорожки…</p><p>Оставьте вкладку открытой. Видео будет обработано на устройстве.</p>${problem}<button class="primary wide" id="make" disabled><i>Upload</i>Создать MP4</button>`,
  );
  inspect();
});
// Имя файла серии: StreamCut-<имя>-part<i>-<начало>.mp4; одиночный — StreamCut-<ts>.mp4
const cleanName = (name) =>
  name
    .replace(/\.[^.]+$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '') || 'clip';
function downloadFile(file) {
  let href = URL.createObjectURL(file),
    a = document.createElement('a');
  a.href = href;
  a.download = file.name;
  // Android-мост (save.js) сохраняет и программные клики серии — data-autosave
  a.dataset.autosave = '1';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}
async function detectAudio() {
  let input;
  try {
    input = read(source);
    let a = await input.getPrimaryAudioTrack();
    return !!(a && (await a.canDecode()));
  } finally {
    input?.dispose();
  }
}
// Серия экспортов поверх encode(): строго последовательно, по одному клипу
// в памяти; File сразу скачивается — блобы не копятся (R2). Зона одиночного
// экспорта (имя StreamCut-<ts>.mp4, диалог «Клип готов») не тронута: все
// правки encode() — за гейтом if (seriesState).
async function exportSeries() {
  let cuts = s.slices,
    n = cuts.length,
    origA = s.a,
    origB = s.b,
    paused = false,
    stopped = false,
    done = 0,
    resume,
    audio = await detectAudio();
  const seriesDialog = () => {
    dialog(
      'Экспорт серии',
      `<p id="percent"></p><progress id="progress" max="1" value="0"></progress><p>Не закрывайте вкладку до завершения серии. Клипы скачиваются по одному.</p><div class="row"><button id="pauseSeries" class="soft wide">Пауза</button><button id="stopSeries" class="wide soft">Стоп</button></div>`,
    );
    click('pauseSeries', () => {
      // Текущий клип дорабатывает; следующий не начинается
      paused = true;
      $('pauseSeries').disabled = true;
    });
    click('stopSeries', () => {
      stopped = true;
      resume?.();
    });
  };
  const stopSeries = () => {
    stopped = true;
    resume?.();
  };
  seriesState = {
    n,
    i: 0,
    file: null,
    filename: (i) => `StreamCut-${cleanName($('filename').textContent)}-part${i + 1}-${time(cuts[i].a)}.mp4`,
    progress: (p) => {
      $('progress').value = (seriesState.i + p) / n;
      txt('percent', `Клип ${seriesState.i + 1} из ${n} · ${Math.floor(((seriesState.i + p) / n) * 100)} %`);
    },
  };
  busy = true;
  setExportGuard(true);
  stopExport = stopSeries;
  seriesDialog();
  for (let i = 0; i < n; i++) {
    if (stopped) break;
    seriesState.i = i;
    seriesState.file = null;
    // Подмена границ отрезка — как в applyFragment, без снимков
    s.a = cuts[i].a;
    s.b = cuts[i].b;
    timeline();
    await encode(audio);
    // encode() в конце сбрасывает busy/guard/stopExport — серия восстанавливает сразу
    busy = true;
    setExportGuard(true);
    stopExport = stopSeries;
    // «Стоп» — текущий клип дорабатывает, но не скачивается: готово — только уже скачанное;
    // отменённый/неудавшийся клип также останавливает серию
    if (stopped || !seriesState.file) break;
    downloadFile(seriesState.file);
    done = i + 1;
    if (paused) {
      dialog(
        'Серия на паузе',
        `<p>Готово ${done} из ${n}.</p><div class="row"><button id="resumeSeries" class="primary wide"><i>Play</i>Продолжить</button><button id="stopSeries2" class="wide soft">Стоп</button></div>`,
      );
      click('resumeSeries', () => resume?.());
      click('stopSeries2', () => {
        stopped = true;
        resume?.();
      });
      await new Promise((r) => (resume = r));
      if (stopped) break;
      seriesDialog();
    }
  }
  s.a = origA;
  s.b = origB;
  timeline();
  seriesState = null;
  busy = false;
  setExportGuard(false);
  stopExport = null;
  modal.close();
  if (done) sfx.play('export'); // один аккорд на серию, не N на клипы
  toast(
    done === n
      ? `Серия готова: ${done} из ${n}`
      : `Серия остановлена: готово ${done} из ${n}`,
  );
}
// Шаг 8: кнопка в экране экспорта готовит публикацию — подпись в буфер сразу,
// файл передаёт #share в диалоге «Клип готов» (MP4-гейт, Web Share L2 / мост).
// Никакой автопубликации: финальное нажатие всегда за пользователем.
click('tiktok', async () => {
  const text = s.caps.map((c) => c.text.trim()).filter(Boolean).join('\n');
  if (text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Подпись скопирована в буфер. Экспортируйте MP4 и нажмите «Поделиться».');
    } catch {
      toast('Не удалось скопировать подпись. Экспортируйте MP4 и нажмите «Поделиться».');
    }
  } else toast('Подписи нет — экспортируйте MP4 и нажмите «Поделиться».');
});
// Экспорт титров текущего фрагмента в .srt
click('srt', () => {
  let data = buildSrt(s.caps, s.a, s.b);
  if (!data) return toast('В выбранном фрагменте нет титров');
  let file = new File([data], `StreamCut-${Date.now()}.srt`, { type: 'application/x-subrip' }),
    href = URL.createObjectURL(file),
    a = document.createElement('a');
  a.href = href;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
});
async function inspect() {
  let input;
  try {
    if (!window.VideoEncoder || !window.VideoDecoder)
      return err('Нужен браузер с WebCodecs. Откройте ссылку напрямую в актуальном Chrome.');
    input = read(source);
    let a = await input.getPrimaryAudioTrack(),
      vid = await input.getPrimaryVideoTrack();
    if (!$('make')) return;
    txt(
      'audioInfo',
      a ? 'Звук исходника будет сохранён в AAC.' : 'В исходнике нет звука. Клип будет без аудиодорожки.',
    );
    if (!vid || !(await vid.canDecode()) || (a && !(await a.canDecode()))) throw Error();
    if ($('make')) {
      $('make').disabled = false;
      click('make', () => encode(!!a));
    }
  } catch {
    err('Не удалось прочитать дорожки. Попробуйте MP4 с видео H.264 и звуком AAC.');
  } finally {
    input?.dispose();
  }
}
const exportGuard = (e) => {
  // Многочасовой экспорт нельзя восстановить — не даём закрыть вкладку молча
  e.preventDefault();
  e.returnValue = '';
};
function setExportGuard(on) {
  window.removeEventListener('beforeunload', exportGuard);
  if (on) window.addEventListener('beforeunload', exportGuard);
}
async function encode(hasAudio) {
  busy = true;
  setExportGuard(true);
  let cancelled = false,
    conv,
    input;
  stopExport = () => {
    cancelled = true;
    if (conv?.state === 'executing') conv.cancel().catch(() => {});
    txt('title', 'Отмена…');
  };
  // В серии диалог серии уже открыт — свои #percent/#progress; в duo — прежний путь
  if (seriesState) seriesState.progress(0);
  else {
    dialog(
      'Создание MP4',
      '<p id="percent">Подготовка…</p><progress id="progress" max="1" value="0"></progress><p>Не закрывайте вкладку до завершения экспорта.</p><button id="cancel" class="wide soft">Отменить</button>',
    );
    click('cancel', close);
  }
  try {
    await titleFonts;
    // Сброс замера скорости solo-рисования на каждый экспорт (в duo — no-op)
    soloExportBegin();
    if (hasAudio && !(await canEncodeAudio('aac'))) registerAacEncoder();
    input = read(source);
    let output = new Output({
        target: new BufferTarget(),
        format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      }),
      can = document.createElement('canvas');
    can.width = 720;
    can.height = 1280;
    let c = can.getContext('2d', { alpha: false });
    conv = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      tags: {},
      trim: { start: s.a, end: s.b },
      video: {
        codec: 'avc',
        bitrate: 4500000,
        processedWidth: 720,
        processedHeight: 1280,
        allowTransformationMetadata: false,
        process(sample) {
          // В solo замеряем время рисования кадра для автодеградации blur (Q1);
          // в duo — тот же вызов compose, без замера
          if (s.mode === 'solo') {
            const t0 = performance.now();
            compose(c, sample, s.a + sample.timestamp);
            soloPerf(sample.timestamp, performance.now() - t0);
            return can;
          }
          compose(c, sample, s.a + sample.timestamp);
          return can;
        },
      },
      audio: { codec: 'aac', bitrate: 128000, forceTranscode: true },
    });
    if (cancelled) return;
    if (!conv.isValid || conv.utilizedTracks.length < (hasAudio ? 2 : 1)) throw Error('codec');
    conv.onProgress = (p) => {
      if (Number.isFinite(p)) {
        if (seriesState) seriesState.progress(p);
        else {
          $('progress').value = p;
          txt('percent', Math.min(99, Math.floor(p * 100)) + ' %');
        }
      }
    };
    await conv.execute();
    if (cancelled) return;
    let file = new File(
      [output.target.buffer],
      seriesState ? seriesState.filename(seriesState.i) : `StreamCut-${Date.now()}.mp4`,
      { type: 'video/mp4' },
    );
    if (!file.size) throw Error();
    // В серии File отдаётся циклу exportSeries (скачивание и sfx — там)
    if (seriesState) {
      seriesState.file = file;
      return;
    }
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = URL.createObjectURL(file);
    dialog(
      'Клип готов',
      `<video id="result" controls playsinline></video><p class="center">MP4 · 720 × 1280 · ${(file.size / 1e6).toFixed(1)} МБ${hasAudio ? ' · AAC' : ' · Без звука'}</p><a class="download wide" id="download" download="${file.name}"><i>Download</i>Скачать MP4</a><button id="share" class="wide soft" disabled><i>Share2</i>Поделиться</button><p class="muted" id="manual"></p>${problem}`,
    );
    $('result').src = $('download').href = resultUrl;
    sfx.play('export');
    let payload = { files: [file] };
    // Шаг 8 «Готово к TikTok»: подпись клипа — из текстов титров проекта; отказ
    // буфера не блокирует шаринг и не всплывает как сбой экспорта. Кнопка активна
    // только при готовом MP4 (диалог рисуется после resultUrl, до этого disabled).
    const caption = () => s.caps.map((c) => c.text.trim()).filter(Boolean).join('\n');
    $('share').dataset.src = resultUrl; // Android-мост (save.js) передаёт файл через share:size
    if (navigator.share && navigator.canShare?.(payload)) {
      // Web Share Level 2: системный диалог, отправку подтверждает пользователь
      $('share').disabled = false;
      click('share', async () => {
        try {
          const text = caption();
          if (text) await navigator.clipboard.writeText(text);
        } catch {}
        try {
          await navigator.share(payload);
        } catch (e) {
          if (e.name !== 'AbortError') err('Не удалось передать файл. Скачайте MP4 и откройте его в TikTok.');
        }
      });
    } else if (window.__scBridge) {
      // Android-оболочка: navigator.share недоступен, но мост подключён — клик
      // перехватывает save.js и передаёт файл нативной части (share:size + ACTION_SEND)
      $('share').disabled = false;
      click('share', async () => {
        try {
          const text = caption();
          if (text) await navigator.clipboard.writeText(text);
        } catch {}
      });
    } else {
      $('share').hidden = true;
      txt('manual', 'Здесь нет системной передачи файлов. Скачайте MP4 и выберите его в TikTok.');
    }
  } catch (e) {
    if (seriesState) {
      // Ошибка клипа останавливает серию (честный toast в exportSeries)
      seriesState.error = true;
      if (!cancelled) console.error(e);
    } else if (!cancelled) {
      console.error(e);
      dialog(
        'Ошибка экспорта',
        '<p>Браузер не смог закодировать MP4. Откройте ссылку в Chrome с поддержкой H.264, сократите фрагмент или освободите память.</p>',
      );
    }
  } finally {
    busy = false;
    setExportGuard(false);
    stopExport = null;
    input?.dispose();
    // В серии модальное окно серии не закрываем — его закрывает exportSeries
    if (cancelled && !seriesState) close();
  }
}
modal.addEventListener('close', () => {
  if ($('result')) $('result').pause();
});
import { activeIndex } from './speech.mjs';
import { buildSrt } from './srt.mjs';
import { slice } from './slicing.mjs';
import { installAssistant } from './assistant.mjs';
import { createProjectStore } from './projectStore.mjs';
import { createSfx } from './sfx.mjs';
import { createTextHistory, textData, textChanged, describeChange } from './textHistory.mjs';
let wordIndex = 0,
  lastPlaying = -1,
  wordPage = -1;
// Ф9: история правок текста — отдельный стек поверх remember(), в сессии
const textHistory = createTextHistory();
// Снимок текста перед правкой — берётся в точках правок один раз на сессию правки
function textHook(label) {
  textHistory.onBeforeChange(label, textData(s));
}
const assistant = installAssistant({
  dialog,
  close,
  time,
  read,
  current: () => ({ id: sourceId, state: s, duration: D, source, url }),
  begin: (cancel) => {
    busy = true;
    stopExport = cancel;
  },
  finish: () => {
    busy = false;
    stopExport = null;
  },
  applyWords(words, { a, b, full }) {
    remember();
    s.words = words;
    s.fullTranscript = a === 0 && b === D;
    wordIndex = 0;
    renderWords();
    if (!full) seekWord();
    else draw();
    document.querySelector('.tools').scrollTop = 0;
  },
  choose({ a, b }) {
    remember();
    s.a = a;
    s.b = b;
    timeline();
    seek(a);
    openPanel('cut');
    selectWord(Math.max(0, activeIndex(s.words, a)), false);
  },
});
const PAGE_SIZE = 200;
function chipAt(index) {
  return $('wordChips').children[index - wordPage * PAGE_SIZE];
}
function showWordPage(index) {
  const page = Math.floor(index / PAGE_SIZE);
  if (page === wordPage) return;
  wordPage = page;
  lastPlaying = -1;
  const offset = page * PAGE_SIZE;
  $('wordChips').replaceChildren(
    ...s.words.slice(offset, offset + PAGE_SIZE).map((w, i) => wordButton(w, i + offset)),
  );
}
function seekWord() {
  const w = s.words[wordIndex];
  if (w) seek((w.a + w.b) / 2);
}
function selectWord(index, jump = true) {
  const w = s.words[index];
  if (!w) return;
  const chips = $('wordChips');
  chipAt(wordIndex)?.classList.remove('chosen');
  wordIndex = index;
  showWordPage(index);
  const chip = chipAt(index);
  chip.classList.add('chosen');
  chips.scrollTop = chip.offsetTop - (chips.clientHeight - chip.offsetHeight) / 2;
  $('token').value = w.text;
  $('wordIn').value = time(w.a, true);
  $('wordOut').value = time(w.b, true);
  $('priorWord').disabled = index === 0;
  $('nextWord').disabled = index === s.words.length - 1;
  txt('tokenIndex', `${index + 1} / ${s.words.length}`);
  txt('wordError', '');
  if (jump) seekWord();
}
function markPlaying() {
  if (panel !== 'text' || !s.words.length) return;
  const index = activeIndex(s.words, v.currentTime);
  if (index === lastPlaying) return;
  chipAt(lastPlaying)?.classList.remove('speaking');
  chipAt(index)?.classList.add('speaking');
  lastPlaying = index;
}
function wordButton(w, index) {
  const chip = document.createElement('button');
  chip.textContent = w.text;
  chip.title = time(w.a, true) + ' — ' + time(w.b, true);
  chip.onclick = () => selectWord(index);
  return chip;
}
function renderWords() {
  const count = s.words.length;
  lastPlaying = -1;
  $('wordBox').hidden = !count;
  $('speechHint').hidden = !!count;
  txt('speechLabel', count ? 'Распознать заново' : 'Автосубтитры');
  wordPage = -1;
  $('wordChips').replaceChildren();
  assistant.refresh();
  if (count) {
    selectWord(Math.min(wordIndex, count - 1), false);
    markPlaying();
  }
}
function updateWordTime(field, key) {
  const t = parse(field.value),
    w = s.words[wordIndex];
  const left = s.words[wordIndex - 1]?.b ?? 0,
    right = s.words[wordIndex + 1]?.a ?? D;
  const inBounds = key === 'a' ? t >= left && t < w.b : t > w.a && t <= right + 0.00001;
  if (!Number.isFinite(t) || !inBounds) {
    txt(
      'wordError',
      `Начало должно быть раньше конца, без пересечения с соседями. Доступно: ${time(left, true)} — ${time(right, true)}.`,
    );
    field.value = time(w[key], true);
    return;
  }
  remember();
  textHook(`Слово ${wordIndex + 1}: время`); // Ф9: снимок текста до правки времени слова
  w[key] = t;
  selectWord(wordIndex);
  assistant.refresh();
  chipAt(wordIndex).title = time(w.a, true) + ' — ' + time(w.b, true);
}
for (const [field, key] of [
  ['wordIn', 'a'],
  ['wordOut', 'b'],
]) {
  $(field).onchange = (e) => updateWordTime(e.target, key);
  $(field).onkeydown = (e) => {
    if (e.key === 'Enter') e.target.blur();
  };
}
$('token').onfocus = () => {
  remember();
  textHook(`Слово ${wordIndex + 1}: текст`); // Ф9: снимок текста до начала правки слова
  seekWord();
};
$('token').oninput = (e) => {
  const w = s.words[wordIndex];
  w.text = e.target.value;
  assistant.refresh();
  chipAt(wordIndex).textContent = w.text.trim() || '…';
  draw();
};
$('token').onkeydown = (e) => {
  if (e.key === 'Enter') e.target.blur();
};
click('priorWord', () => selectWord(wordIndex - 1));
click('nextWord', () => selectWord(wordIndex + 1));
click('dropWord', () => {
  remember();
  textHook(`Слово ${wordIndex + 1}`); // Ф9: снимок текста перед удалением слова
  s.words.splice(wordIndex, 1);
  renderWords();
  draw();
});
click('clearWords', () => {
  dialog(
    'Удалить автосубтитры?',
    '<p>Ручные титры останутся.</p><button class="soft wide" id="confirmClear">Удалить все слова</button>',
  );
  click('confirmClear', () => {
    remember();
    textHook('Все слова'); // Ф9: снимок текста перед удалением всех слов
    s.words = [];
    renderWords();
    draw();
    close();
  });
});
// Ф9: диалог истории — список до 30 записей, «Вернуть» применяет снимок текста.
// Описание записи — дифф самой правки (снимок записи против состояния предыдущей
// записи или текущего). Возврат не удаляет запись и не пишется в историю повторно.
function openTextHistory() {
  let recs = textHistory.list();
  if (!recs.length) return toast('История правок текста пуста');
  let cur = textData(s);
  let rows = recs
    .map((r, i) => {
      let after = i ? recs[i - 1].before : cur,
        d = textChanged(r.before, after) ? describeChange(r.before, after) : r.label;
      return `<div class="row histRow"><span>${d}<br><span class="muted">${new Date(r.time).toLocaleTimeString()}</span></span><button class="tiny" data-hist="${i}">Вернуть</button></div>`;
    })
    .join('');
  dialog('История правок текста', `<div id="histList">${rows}</div>`);
  all('[data-hist]').forEach((b) =>
    (b.onclick = () => {
      let r = textHistory.list()[+b.dataset.hist];
      if (!r) return;
      remember();
      // Возврат удалённого слова тоже безопасен: снимок применяется целиком
      s.caps = structuredClone(r.before.caps);
      s.words = structuredClone(r.before.words);
      sync();
      close();
      toast('Правка возвращена');
    }),
  );
}
click('textHistory', openTextHistory);
click('listenWord', () => {
  seek(clamp(s.words[wordIndex].a - 0.12, s.a, s.b));
  play();
});

// ——— Автосохранение и восстановление ———
const store = createProjectStore({ storage: localStorage, idb: globalThis.indexedDB, toast });
// Звук: фабрика AudioContext вызывается лениво — первый play() всегда из пользовательского жеста
const sfx = createSfx({ storage: localStorage, audio: () => new AudioContext() });
// Ф14: миниатюра проекта — кадр курсора из #frame, 96×54 JPEG (dataURL)
function makeThumb() {
  try {
    let can = document.createElement('canvas');
    can.width = 96;
    can.height = 54;
    can.getContext('2d').drawImage(frame, 0, 0, 96, 54);
    return can.toDataURL('image/jpeg', 0.5);
  } catch {
    return '';
  }
}
const snapshot = () => ({
  state: structuredClone(s),
  name: $('filename').textContent,
  duration: D,
  width: W,
  height: H,
  cursor: v.currentTime,
  savedAt: Date.now(),
  blob: source,
  // Ф14: поля реестра — id активного проекта, признак демо, миниатюра кадра курсора
  projectId,
  demo: isDemo,
  thumb: makeThumb(),
});
addEventListener('pagehide', () => s && store.flush(snapshot()));
document.addEventListener('visibilitychange', () => {
  if (s && document.hidden) store.flush(snapshot());
});
// Ф14: карточка проекта в диалогах — тап открывает проект, долгий тап 600 мс
// удаляет (образец — удаление закладок), список перерисовывается на месте
function projectCards(box, onOpen) {
  box.replaceChildren();
  for (let entry of store.listProjects()) {
    let card = document.createElement('button');
    card.className = 'projCard';
    card.innerHTML = `${entry.thumb ? '<img alt="" width="96" height="54">' : '<i>Film</i>'}<span></span>`;
    if (entry.thumb) card.querySelector('img').src = entry.thumb;
    card.querySelector('span').textContent = `${entry.name} · ${time(entry.duration, true)} · ${new Date(entry.savedAt).toLocaleString()}`;
    let timer,
      removed = false,
      pressed = false;
    card.onpointerdown = (e) => {
      e.stopPropagation();
      pressed = true;
      removed = false;
      timer = setTimeout(() => {
        removed = true;
        store.dropProject(entry.id);
        toast('Проект удалён');
        projectCards(box, onOpen); // перерисовка — старая карточка исчезает под пальцем
      }, 600);
    };
    card.onpointerup = () => {
      clearTimeout(timer);
      // pointerup без нашего pointerdown (жест начался на другой карточке или
      // список перерисовался после удаления) — не наш жест: не открываем
      if (!pressed) return;
      pressed = false;
      if (!removed) onOpen(entry);
    };
    card.onpointercancel = () => {
      clearTimeout(timer);
      pressed = false;
    };
    box.append(card);
  }
}
// Ф14: переключение — текущий проект сначала попадает в реестр (flush),
// затем открывается выбранный; без блоба — путь pendingRestore
async function pickProject(entry) {
  if (!entry) return;
  if (s && !isDemo && source) await store.flush(snapshot());
  let saved = await store.getProject(entry.id);
  if (!saved) return toast('Проект не найден');
  close();
  if (!saved.blob) {
    pendingRestore = saved.meta;
    toast('Откройте то же видео — монтаж применится автоматически');
    return;
  }
  try {
    pendingRestore = saved.meta;
    await load(saved.blob, saved.meta.name);
  } catch {
    pendingRestore = saved.meta;
    err('Сохранённое видео не открылось. Выберите его заново — монтаж применится автоматически.');
  }
}
// Ф14: диалог «Мои проекты» из импорта
function openProjects() {
  if (!store.listProjects().length) return;
  dialog('Мои проекты', '<div id="projList"></div>');
  projectCards($('projList'), pickProject);
  renderIcons();
}
async function boot() {
  let saved = await store.load(),
    // Активный проект уже предложен кнопкой «Восстановить» — в списке не дублируем
    others = store.listProjects().filter((p) => p.id !== saved?.meta?.projectId);
  if (!saved?.meta?.state && !others.length) return;
  let active = !!saved?.meta?.state;
  dialog(
    'Восстановить проект?',
    `${active ? `<p>Восстановить проект „${saved.meta.name}“ от ${new Date(saved.meta.savedAt).toLocaleString()}?</p><button id="resume" class="primary wide"><i>History</i>Восстановить</button><button id="fresh" class="soft wide">Начать заново</button>` : ''}${others.length ? `<div class="divider"></div><p class="muted">Сохранённые проекты</p><div id="projList"></div>` : ''}`,
  );
  if (active)
    click('resume', async () => {
      if (!saved.blob) {
        // Блоб не сохранился — применяем монтаж после ручного переоткрытия того же видео
        pendingRestore = saved.meta;
        close();
        toast('Откройте то же видео — монтаж применится автоматически');
        return;
      }
      try {
        pendingRestore = saved.meta;
        await load(saved.blob, saved.meta.name);
      } catch {
        pendingRestore = saved.meta;
        err('Сохранённое видео не открылось. Выберите его заново — монтаж применится автоматически.');
      }
    });
  if (active)
    click('fresh', () => {
      // «Начать заново» стирает и предложенный проект: карточку реестра и блоб
      if (saved.meta?.projectId) store.dropProject(saved.meta.projectId);
      store.forget();
      close();
    });
  if (others.length) projectCards($('projList'), pickProject);
  // Иконки карточек (Film) созданы после стартового renderIcons()
  renderIcons();
}

demo();
boot();
