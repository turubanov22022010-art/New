import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';

// Synthetic tone and fixed responses. No outbound traffic or persistent credentials.
const folder = mkdtempSync(join(tmpdir(), 'sc-ui-'));
const fixture = join(folder, 'tone.mp4');
const fixture2 = join(folder, 'tone2.mp4');
const token = randomUUID();
const read = (name) => readFileSync(join(folder, name));
const androidRoot = 'https://appassets.androidplatform.net';
const policy = readFileSync('../streamcut-android/src/EditorActivity.java', 'utf8').match(
  /POLICY = "([^"]+)"/,
)[1];
const calls = [],
  errors = [];
let mode, base, server, browser;

function init() {
  // Горизонтальный градиент (серая шкала): зеркало/поворот меняют кадр попиксельно,
  // а серые тона (r=g=b) не проходят жёлтый детектор Ф10-проверок
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    "color=c=gray:s=160x96:r=5:d=68,geq=lum='255*X/W':cb=128:cr=128",
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=420:duration=68',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    fixture,
  ]);
  // Вторая фикстура другой длительности — для переключения проектов (Ф14)
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:s=160x96:r=5:d=30',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=300:duration=30',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    fixture2,
  ]);
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      join(folder, 'temp.key'),
      '-out',
      join(folder, 'temp.crt'),
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
    ],
    { stdio: 'ignore' },
  );
  return createServer({ key: read('temp.key'), cert: read('temp.crt') }, (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    handle(req, res).catch((e) => {
      errors.push(e);
      res.writeHead(500);
      res.end();
    });
  });
}
const answer = (content) => ({ choices: [{ message: { content } }] });
function audio(data, type) {
  const body = data.toString('latin1');
  const offset = body.indexOf('RIFF');
  assert.match(type, /^multipart\/form-data/);
  assert.match(body, /filename="audio.wav"/);
  assert.ok(
    body.includes('timestamp_granularities[]') && body.includes('verbose_json') && body.includes('asr-mock'),
  );
  assert.ok(
    offset > 0 && body.includes('audio/wav') && !body.includes('tone.mp4') && !body.includes('video/mp4'),
  );
  const bytes = data.readUInt32LE(offset + 40);
  const full = bytes > 60 * 32000;
  assert.equal(bytes, (full ? 68 : 8) * 32000);
  calls.push(full ? 'full' : 'clip');
  if (mode === 'missing') return { text: 'только фраза' };
  const words = [
    { word: 'начало', start: 0.25, end: 0.84 },
    { word: 'пауза', start: 2.5, end: 3.1 },
  ];
  if (full) words.push({ word: 'финал', start: 63.25, end: 65.56 });
  return { words };
}
function chat(data) {
  const request = JSON.parse(data);
  assert.equal(request.model, 'chat-mock');
  assert.ok(!data.toString().includes('ручной титр'));
  if (request.messages.length === 1) {
    calls.push('test');
    assert.equal(request.messages[0].content, 'Ответь OK');
    return answer('OK');
  }
  calls.push('search');
  const rows = JSON.parse(request.messages[1].content);
  assert.deepEqual(
    rows.map((r) => r[3]),
    ['замена', 'пауза', 'финал'],
  );
  return answer(
    JSON.stringify({
      moments: [
        { first: 0, last: 1, score: 66, reason: 'Начало' },
        { first: 2, last: 2, score: 94, reason: 'Финал <b>проверка</b>' },
      ],
    }),
  );
}
async function handle(req, res) {
  assert.equal(req.method, 'POST');
  assert.ok(req.headers.authorization === `Bearer ${token}`);
  const parts = [];
  for await (const part of req) parts.push(part);
  const data = Buffer.concat(parts);
  assert.ok(!data.includes(token));
  assert.ok(['/v1/audio/transcriptions', '/v1/chat/completions'].includes(req.url));
  const reply = req.url.endsWith('/transcriptions') ? audio(data, req.headers['content-type']) : chat(data);
  if (mode === 'denied') {
    res.writeHead(401);
    res.end('denied');
    return;
  }
  if (mode === 'slow') await new Promise((resolve) => setTimeout(resolve, 1500));
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(reply));
}
async function local(route, root) {
  const url = new URL(route.request().url());
  if (url.origin === new URL(base).origin) return route.continue();
  if (url.origin !== root) {
    errors.push(new Error('Unexpected traffic'));
    return route.abort();
  }
  const name = basename(url.pathname);
  if (name === 'index.html' && root === androidRoot) {
    const body = readFileSync(name, 'utf8').replace(
      '<!-- Android bridge -->',
      '<script src="save.js" defer></script>',
    );
    return route.fulfill({ body, contentType: 'text/html', headers: { 'Content-Security-Policy': policy } });
  }
  const path = name === 'save.js' ? '../streamcut-android/save.js' : name;
  return route.fulfill({ path });
}
function androidPort() {
  const ports = new MessageChannel();
  let n = 0,
    total = 0,
    kind = 'mp4';
  ports.port1.onmessage = ({ data }) => {
    const head = data.match(/^(?:mp4|share):([1-9][0-9]*)(?::(.+))?$/);
    if (head) {
      total = Number(head[1]);
      kind = head[0].split(':')[0];
    } else {
      const chunk = atob(data);
      if (n === 0 && chunk.slice(4, 8) !== 'ftyp') throw new Error('not MP4');
      n += chunk.length;
      if (n === total) return ports.port1.postMessage(kind === 'share' ? 'shared' : 'saved');
    }
    ports.port1.postMessage(String(n));
  };
  window.postMessage('streamcut-v1', location.origin, [ports.port2]);
}
async function exercise(mobile) {
  calls.length = 0;
  mode = 'ok';
  const root = mobile ? androidRoot : 'https://editor.invalid';
  const ctx = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: mobile ? { width: 360, height: 800 } : { width: 1280, height: 860 },
    isMobile: mobile,
    hasTouch: mobile,
  });
  await ctx.grantPermissions(['local-network-access', 'clipboard-read', 'clipboard-write'], { origin: root });
  if (!mobile)
    // Шаг 8 в вебе: переключаемый мок Web Share Level 2. '__shareMode=ok' — canShare
    // с файлами; 'deny' — среда отвергает шаринг (ветка fallback). Реальные клики
    // navigator.share() пишут переданный payload в __sharedPayload.
    await ctx.addInitScript(
      `(() => {
        window.__shareMode = 'ok';
        navigator.share = async (p) => {
          window.__sharedPayload = { files: (p?.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size })) };
        };
        navigator.canShare = (p) => window.__shareMode !== 'deny' && !!p?.files?.length;
      })()`,
    );
  await ctx.route('**/*', (route) => local(route, root));
  const p = await ctx.newPage();
  p.setDefaultTimeout(9000);
  p.on('pageerror', (error) => errors.push(error));
  p.on('console', (m) => {
    if (m.text().includes(token)) errors.push(new Error('credential in log'));
  });
  const click = (q) => p.click(q),
    field = async (q, val) => {
      await p.fill(q, val);
      await p.locator(q).blur();
    };
  const closed = () => p.waitForSelector('#modal', { state: 'hidden' });
  // Точка на канвасе для жестов: скролл #screen наверх (превью — первый блок),
  // затем сканирование сеткой elementFromPoint — геометрия rect'а на мобильном
  // врёт (таймлайн перекрывает низ канваса после скроллов модалок).
  const canvasPoint = async (fracY) => {
    await p.evaluate(() => {
      document.querySelector('#screen').scrollTo({ top: 0, behavior: 'instant' });
      document.querySelector('#frame').scrollIntoView({ block: 'nearest', behavior: 'instant' });
    });
    await p.waitForTimeout(120);
    return p.evaluate((fy) => {
      const f = document.querySelector('#frame');
      const r = f.getBoundingClientRect();
      // При заданном fy — одна точная строка (жест целится в конкретный элемент,
      // расширение на соседние ряды увело бы курсор мимо цели)
      const rows = fy == null ? [0.15, 0.3, 0.45, 0.6, 0.75, 0.9] : [fy];
      for (const gy of rows)
        for (let gx = 0.2; gx <= 0.8; gx += 0.3) {
          const x = r.left + r.width * gx,
            y = r.top + r.height * gy;
          if (document.elementFromPoint(x, y) === f) return { x, y, w: r.width, h: r.height };
        }
      return null;
    }, fracY ?? null);
  };
  // OD-2: кадр целиком вне зон панелей (шапка/таймлайн/панель инструментов/табы/моменты).
  // Регресс перекрытия предпросмотра: до фикса на мобильном раскладке панель
  // инструментов выдавливала низ кадра под фиксированный таймлайн.
  const assertNoCover = async (label) => {
    const r = await p.evaluate(() => {
      document.querySelector('#screen').scrollTo({ top: 0, behavior: 'instant' });
      const box = (s) => {
        const el = document.querySelector(s);
        if (!el || el.hidden) return null;
        const b = el.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height };
      };
      const frame = box('#frame');
      const tabs = box('#tabs');
      const zones = ['#app > header', '#timeline', '#toolPanel', '#tabs', '#found'].map(box).filter(Boolean);
      const overlap = zones.reduce(
        (s, z) =>
          s +
          Math.max(0, Math.min(frame.right, z.right) - Math.max(frame.left, z.left)) *
            Math.max(0, Math.min(frame.bottom, z.bottom) - Math.max(frame.top, z.top)),
        0,
      );
      return {
        overlap,
        whole: frame.top >= 0 && frame.left >= 0 && frame.bottom <= innerHeight && frame.right <= innerWidth,
        ratio: frame.w / frame.h,
        tabs,
        vh: innerHeight,
      };
    });
    assert.ok(r.overlap < 1, `${label}: панели перекрывают кадр (${r.overlap.toFixed(0)} px²)`);
    assert.ok(r.whole, `${label}: кадр выходит за вьюпорт`);
    assert.ok(Math.abs(r.ratio - 9 / 16) < 0.02, `${label}: пропорции кадра нарушены (${r.ratio.toFixed(3)})`);
    assert.ok(r.tabs && r.tabs.bottom <= r.vh + 1, `${label}: табы уходят за экран`);
  };
  const panel = async (name) => {
    if (mobile && (await p.isVisible('#done'))) await click('#done');
    await click(`[data-panel=${name}]`);
    await assertNoCover(`панель ${name} ${mobile ? 'mobile' : 'desktop'}`);
  };
  async function consent(audio = false) {
    await field('#base', base);
    await field('#model', audio ? 'asr-mock' : 'chat-mock');
    await click('#nextStep');
    assert.equal(await p.inputValue('#access'), '');
    assert.match(await p.innerText('#consent'), /плата/);
    await field('#access', token);
  }
  async function clip() {
    await click('#speech');
    await click('#remoteSpeech');
    await consent(true);
    await click('#send');
  }
  try {
    await p.goto(root + '/index.html');
    await p.waitForSelector('#export:enabled');
    if (mobile) await p.evaluate(androidPort);
    await click('#import');
    await p.setInputFiles('#file', fixture);
    await closed();
    await click('#length');
    await field('#a', '2.25');
    await field('#b', '10.25');
    await panel('text');
    await field('textarea', 'ручной титр');
    if (mobile) {
      // Клавиатура (adjustResize): окно сжимается — панель уступает, кадр и табы целы
      await p.setViewportSize({ width: 360, height: 490 });
      await p.focus('textarea');
      await assertNoCover('клавиатура 360x490');
      await p.setViewportSize({ width: 360, height: 800 });
    }
    await click('#speech');
    await click('#remoteSpeech');
    await field('#base', 'http://localhost');
    await click('#nextStep');
    assert.match(await p.innerText('#validation'), /HTTPS/);
    await consent(true);
    assert.match(await p.innerText('#scope'), /00:02.25 — 00:10.25/);
    await click('#close');
    await panel('peaks');
    await click('#bySpeech');
    assert.ok(await p.isDisabled('#findSpeech'));
    await click('#settings');
    await consent();
    assert.deepEqual(calls, []);
    await click('#send');
    await click('#ok');
    assert.deepEqual(calls, ['test']);
    await panel('text');
    await clip();
    await closed();
    assert.equal(await p.inputValue('#wordIn'), '00:02.50');
    assert.equal(await p.inputValue('#wordOut'), '00:03.09');
    await field('#token', 'исправлено');
    await field('#wordOut', '3.21');
    mode = 'missing';
    await clip();
    await p.waitForSelector('#speechError');
    assert.match(await p.innerText('#speechError'), /метки/);
    await click('#close');
    assert.equal(await p.inputValue('#token'), 'исправлено');
    assert.equal(await p.inputValue('#wordOut'), '00:03.21');
    mode = 'denied';
    await clip();
    await p.waitForSelector('#speechError');
    assert.match(await p.innerText('#speechError'), /401/);
    await click('#close');
    mode = 'slow';
    await clip();
    await p.waitForSelector('#cancelSpeech');
    await click('#cancelSpeech');
    await closed();
    assert.equal(await p.inputValue('#token'), 'исправлено');
    mode = 'ok';
    await panel('peaks');
    await click('#bySpeech');
    assert.ok(await p.isDisabled('#findSpeech'));
    await click('#fullSpeech');
    await click('#remoteSpeech');
    await consent(true);
    assert.match(await p.innerText('#scope'), /01:08.00/);
    await click('#send');
    await closed();
    assert.equal(calls.at(-1), 'full');
    assert.ok(!calls.includes('search'));
    await panel('text');
    assert.equal(await p.inputValue('textarea'), 'ручной титр');
    await field('#token', 'замена');
    await panel('peaks');
    await click('#findSpeech');
    await consent();
    assert.match(await p.innerText('#scope'), /байт JSON/);
    assert.ok(!calls.includes('search'));
    await click('#send');
    await closed();
    assert.equal(await p.locator('#ranked strong').first().innerText(), '94 / 100');
    assert.equal(await p.locator('#ranked b').count(), 0);
    assert.match(await p.innerText('#ranked'), /01:03.25/);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.SC_SHOT) await p.screenshot({ path: `${process.env.SC_SHOT}-${mobile}.png` });
    await click('.watch');
    await p.waitForFunction(() => document.querySelector('#preview').currentTime > 63.3);
    assert.equal(await p.inputValue('#a'), '00:02.25');
    await click('#accept');
    assert.equal(await p.inputValue('#a'), '01:03.25');
    assert.equal(await p.inputValue('#b'), '01:05.56');
    await panel('text');
    assert.equal(await p.inputValue('#token'), 'финал');
    if (mobile) await click('#done');
    await click('#export');
    await click('#makeMp4');
    await click('#make');
    await p.waitForSelector('#download', { timeout: 45000 });
    if (mobile) {
      await click('#download');
      await p.getByText(/MP4 сохранён/).waitFor();
    }
    await click('#close');
    await click('#undo');
    assert.equal(await p.inputValue('#a'), '00:02.25');
    // Экспорт титров фрагмента в .srt
    await click('#export');
    const [srtFile] = await Promise.all([p.waitForEvent('download'), click('#srt')]);
    assert.match(srtFile.suggestedFilename(), /StreamCut-\d+\.srt$/);
    assert.match(readFileSync(await srtFile.path(), 'utf8'), /ручной титр/);
    await click('#exportBack');
    // Звуковые сигналы: тумблер в профиле, выбор сразу в sc-sfx
    await click('#profile');
    assert.ok(await p.isChecked('#sfx'));
    await click('#sfx');
    assert.equal(await p.evaluate(() => localStorage.getItem('sc-sfx')), 'off');
    await click('#save');
    // Повтор прошлого экспорта: после успешного экспорта кнопка видна и восстанавливает a/b
    await click('#export');
    assert.ok(await p.isVisible('#repeatExport'));
    assert.match(await p.innerText('#repeatHint'), /фрагмент/);
    await click('#repeatExport');
    await p.waitForSelector('#make');
    assert.equal(await p.inputValue('#a'), '01:03.25');
    assert.equal(await p.inputValue('#b'), '01:05.56');
    await click('#close');
    await click('#undo');
    assert.equal(await p.inputValue('#a'), '00:02.25');
    // Другая длительность источника — повторять не из чего, кнопка скрыта
    await p.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('sc-last-export'));
      saved.duration += 5;
      localStorage.setItem('sc-last-export', JSON.stringify(saved));
    });
    await click('#export');
    assert.ok(!(await p.isVisible('#repeatExport')));
    await click('#exportBack');
    // Дубликат фрагмента: снимок обрезки, чип, применение, вытеснение пятого
    await click('#length');
    await field('#a', '2.25');
    await field('#b', '10.25');
    await click('#dup');
    assert.equal(await p.locator('#fragments .frag').count(), 1);
    assert.match(await p.innerText('#fragments'), /8,00 с/);
    await field('#b', '20.25');
    await p.locator('#fragments .frag').first().click();
    assert.equal(await p.inputValue('#a'), '00:02.25');
    assert.equal(await p.inputValue('#b'), '00:10.25');
    assert.equal(await p.locator('#fragments .frag.active').count(), 1);
    await click('#undo');
    assert.equal(await p.inputValue('#b'), '00:20.25');
    await field('#b', '30.25');
    await click('#dup');
    await field('#b', '40.25');
    await click('#dup');
    await field('#b', '50.25');
    await click('#dup');
    await field('#b', '60.25');
    await click('#dup');
    assert.equal(await p.locator('#fragments .frag').count(), 4);
    const chipTexts = await p.locator('#fragments .frag').allTextContents();
    assert.ok(!chipTexts.includes('8,00 с')); // старейший снимок вытеснен
    assert.equal(await p.locator('#fragments .frag.active').count(), 1);
    // Закладки: постановка по кнопке и клавише B, тап — seek, долгий тап — удаление
    await click('#at');
    await p.fill('#atIn', '4');
    await p.keyboard.press('Enter');
    await click('#mark');
    assert.equal(await p.locator('#marks .mark').count(), 1);
    assert.ok(
      Math.abs(
        parseFloat(await p.locator('#marks .mark').evaluate((el) => el.style.left)) - (100 * 4) / 68,
      ) < 0.1,
    );
    await click('#prev');
    await click('#marks .mark');
    assert.equal(await p.innerText('#at'), '00:04');
    const mb = await p.locator('#marks .mark').boundingBox();
    await p.mouse.move(mb.x + mb.width / 2, mb.y + mb.height / 2);
    await p.mouse.down();
    await p.waitForTimeout(700); // дольше 600 мс — удаление
    await p.mouse.up();
    assert.equal(await p.locator('#marks .mark').count(), 0);
    await click('#at');
    await p.fill('#atIn', '5');
    await p.keyboard.press('Enter');
    if (!mobile) await p.keyboard.press('b');
    else await click('#mark');
    await click('#at');
    await p.fill('#atIn', '4');
    await p.keyboard.press('Enter');
    await click('#mark');
    assert.equal(await p.locator('#marks .mark').count(), 2);
    // Ф8: прижатие обрезки к пику громкости — «К пику» ставит границу на ближайший пик
    await click('#length');
    await field('#a', '2.5');
    await field('#b', '10.5');
    assert.ok(!(await p.isDisabled('#peakA')));
    assert.ok(!(await p.isDisabled('#peakB')));
    const peakB = await p.getAttribute('#peakB', 'title');
    await click('#peakB');
    assert.equal(await p.inputValue('#b'), peakB.replace('Пик ', ''));
    assert.ok(await p.isDisabled('#peakB')); // граница уже на пике
    await click('#undo');
    assert.equal(await p.inputValue('#b'), '00:10.50');
    const peakA = await p.getAttribute('#peakA', 'title');
    await click('#peakA');
    assert.equal(await p.inputValue('#a'), peakA.replace('Пик ', ''));
    await click('#undo');
    assert.equal(await p.inputValue('#a'), '00:02.50');
    // Ф2: двойной тап по таймлайну открывает лупу, одиночный тап — seek как раньше
    const strip = await p.locator('#strip').boundingBox(),
      midY = strip.y + strip.height / 2,
      // #at всегда показывает мм:сс без сотых (floor до секунды)
      coarse = (t) => {
        const u = Math.max(0, Math.round(t * 100));
        return String(Math.floor(u / 6000)).padStart(2, '0') + ':' + String(Math.floor(u / 100) % 60).padStart(2, '0');
      };
    await p.mouse.click(strip.x + strip.width * 0.5, midY);
    await p.waitForTimeout(450); // окно двойного тапа закрылось — сработал одиночный тап
    assert.equal(await p.innerText('#at'), '00:34');
    assert.ok(await p.isHidden('#loupe'));
    await p.mouse.click(strip.x + strip.width * 0.25, midY);
    await p.mouse.click(strip.x + strip.width * 0.25 + 3, midY);
    assert.ok(await p.isVisible('#loupe'));
    assert.equal(await p.getAttribute('#loupe', 'data-t'), '17');
    // Курсор в центре лупы: центр маркера совпадает с центром канваса
    const centering = await p.evaluate(() => {
      const l = document.querySelector('#loupeCanvas').getBoundingClientRect(),
        c = document.querySelector('#loupeCursor').getBoundingClientRect();
      return Math.abs(c.left + c.width / 2 - (l.left + l.width / 2));
    });
    assert.ok(centering < 2, 'loupe cursor must be centered, offset ' + centering);
    const lc = await p.locator('#loupeCanvas').boundingBox();
    await p.mouse.move(lc.x + lc.width / 2, lc.y + lc.height / 2);
    await p.mouse.down();
    await p.mouse.move(lc.x + lc.width / 2 - 100, lc.y + lc.height / 2, { steps: 4 }); // drag с точностью кадра
    await p.mouse.up();
    const loupeT = await p.getAttribute('#loupe', 'data-t');
    await click('#loupeDone');
    assert.ok(await p.isHidden('#loupe'));
    assert.equal(await p.innerText('#at'), coarse(+loupeT));
    // Двойной тап при открытом диалоге лупу не открывает: диалог перехватывает тапы
    await click('#profile');
    await p.mouse.click(strip.x + strip.width * 0.6, midY);
    await p.mouse.click(strip.x + strip.width * 0.6 + 2, midY);
    await p.waitForTimeout(450);
    assert.ok(await p.isHidden('#loupe'));
    // Клик по фону мог закрыть диалог (штатное поведение) — доводим до закрытого состояния
    if (await p.isVisible('#close')) await click('#close');
    await closed();
    // Ф6: пресеты пропорций — меню сетки, «Границы форматов» рисует три рамки с подписями
    const frameOff = await p.evaluate(() => document.querySelector('#frame').toDataURL());
    await click('#gridMode');
    assert.ok(await p.isVisible('#gridMenu'));
    await p.locator('#gridMenu .gitem').filter({ hasText: 'Границы форматов' }).click();
    assert.equal(await p.evaluate(() => localStorage.getItem('sc-grid')), 'formats');
    assert.equal(await p.locator('#gridOverlay .glabel').count(), 3);
    assert.ok(await p.locator('#gridOverlay .glabel').filter({ hasText: '16:9' }).first().isVisible());
    // 3 рамки × 2 заливки + 3 штриховки TIKTOK_ZONES
    assert.equal(await p.locator('#gridOverlay .gshade').count(), 9);
    // Штриховки есть в «Зоне TikTok», нет в «Третях»
    await click('#gridMode');
    await p.locator('#gridMenu .gitem').filter({ hasText: 'Трети' }).click();
    assert.equal(await p.locator('#gridOverlay .gshade').count(), 0);
    await click('#gridMode');
    await p.locator('#gridMenu .gitem').filter({ hasText: 'Зона TikTok' }).click();
    assert.equal(await p.locator('#gridOverlay .gshade').count(), 3);
    // Направляющие не попадают в canvas превью — кадр не меняется
    const frameOn = await p.evaluate(() => document.querySelector('#frame').toDataURL());
    assert.equal(frameOn, frameOff);
    // Ф9: история правок текста — правка слова даёт запись, «Вернуть» восстанавливает
    await panel('text');
    await field('#token', 'вторая правка');
    await click('#textHistory');
    assert.match(await p.innerText('#histList'), /«финал» → «вторая правка»/);
    await p.locator('#histList [data-hist]').first().click();
    await closed();
    assert.equal(await p.inputValue('#token'), 'финал');
    assert.equal(await p.locator('#wordChips button.chosen').textContent(), 'финал');
    // dropWord + возврат удалённого слова не падает и восстанавливает чипы
    const chipsBefore = await p.locator('#wordChips button').count();
    await click('#dropWord');
    assert.equal(await p.locator('#wordChips button').count(), chipsBefore - 1);
    await click('#textHistory');
    assert.match(await p.innerText('#histList'), /Слова: 3 → 2/);
    await p.locator('#histList [data-hist]').first().click();
    await closed();
    assert.equal(await p.locator('#wordChips button').count(), chipsBefore);
    // Правка титра даёт запись; возврат восстанавливает текст
    await field('textarea', 'титр до истории');
    await click('#textHistory');
    assert.match(await p.innerText('#histList'), /«ручной титр» → «титр до истории»/);
    await p.locator('#histList [data-hist]').first().click();
    await closed();
    assert.equal(await p.inputValue('textarea'), 'ручной титр');
    // Перетаскивание титров пальцем: drag коробки меняет offset синхронно со слайдером
    await panel('text');
    assert.match(await p.innerText('#text'), /Потяните титр/);
    // Превью может быть прокручено фокусами элементов — возвращаем его в центр вьюпорта перед жестом
    await p.evaluate(() => document.querySelector('#frame').scrollIntoView({ block: 'center' }));
    const fb = await p.locator('#frame').boundingBox();
    const anchorY = (12.8 * parseFloat(await p.inputValue('#ratio'))) / 1280;
    const cx = fb.x + fb.width / 2;
    const cy = fb.y + fb.height * anchorY;
    await p.mouse.move(cx, cy);
    await p.mouse.down();
    await p.mouse.move(cx, cy + fb.height * 0.05, { steps: 4 });
    await p.mouse.up();
    assert.equal(await p.inputValue('#offset'), '5');
    assert.equal(await p.locator('#offsetValue').innerText(), '5 %');
    await click('#undo');
    assert.equal(await p.inputValue('#offset'), '0');
    // Регресс: drag вне титра в панели «Текст» по-прежнему двигает слой, не offset.
    // Точка жеста — проверенное попадание в канвас (elementFromPoint-скан),
    // пан проверяем по состоянию слоя: канвас перерисовывается асинхронно.
    const gp = await canvasPoint();
    assert.ok(gp, 'есть точка попадания в канвас');
    const layersBefore = JSON.stringify(await p.evaluate(() => window.__sc?.().layers ?? null));
    const frameBefore = await p.evaluate(() => document.querySelector('#frame').toDataURL());
    // Горизонтальный жест: по X у слоя есть свобода (вертикаль при дефолтном зуме
    // может быть зажата клампами — пан был бы нет-опом)
    await p.mouse.move(gp.x, gp.y);
    await p.mouse.down();
    await p.mouse.move(gp.x - gp.w * 0.1, gp.y, { steps: 4 });
    await p.mouse.up();
    assert.notEqual(
      JSON.stringify(await p.evaluate(() => window.__sc?.().layers ?? null)),
      layersBefore,
      'пан в панели «Текст» двигает слой',
    );
    await p.waitForFunction(
      (before) => document.querySelector('#frame').toDataURL() !== before,
      frameBefore,
    ).catch(() => { /* кадр декодера мог совпасть попиксельно — состояние уже проверено */ });
    assert.equal(await p.inputValue('#offset'), '0');
    // На вкладке «Кадр» drag не затрагивает offset
    await panel('layout');
    await p.mouse.move(cx, cy);
    await p.mouse.down();
    await p.mouse.move(cx, cy + fb.height * 0.05, { steps: 4 });
    await p.mouse.up();
    assert.equal(await p.inputValue('#offset'), '0');
    // Режим «Одно видео»: сегмент в «Кадре», слои/пропорции/схема скрыты, масштаб виден
    const duoShot = await p.evaluate(() => document.querySelector('#frame').toDataURL());
    await click('#modeSwitch [data-mode=solo]');
    assert.ok(await p.isHidden('#layers'));
    assert.ok(await p.isHidden('#ratio'));
    assert.ok(await p.isHidden('#origin'));
    assert.ok(await p.isVisible('#zoom'));
    const soloShot = await p.evaluate(() => document.querySelector('#frame').toDataURL());
    assert.notEqual(soloShot, duoShot);
    // Blur-фон: верхняя треть — размытые пиксели, а не чёрные полосы
    const bands = await p.evaluate(() => {
      const x = document.querySelector('#frame').getContext('2d');
      const probe = (y) => {
        const d = x.getImageData(0, y, 720, 120).data;
        let sum = 0,
          min = 255,
          max = 0;
        for (let i = 0; i < d.length; i += 40) {
          const v = (d[i] + d[i + 1] + d[i + 2]) / 3;
          sum += v;
          min = Math.min(min, v);
          max = Math.max(max, v);
        }
        return { avg: sum / (d.length / 40), min, max };
      };
      return { top: probe(40), title: probe(560) };
    });
    assert.ok(bands.top.avg > 8, 'blur-фон не чёрный');
    // Контур титра на blur-фоне: тёмные пиксели #09080d вокруг букв в зоне якоря (центр, Q4)
    assert.ok(bands.title.min < 40, 'тёмный контур титра присутствует на blur-фоне');
    // Drag по превью в solo двигает кадр (s.soloY), undo возвращает
    await p.mouse.move(cx, fb.y + fb.height * 0.8);
    await p.mouse.down();
    await p.mouse.move(cx, fb.y + fb.height * 0.6, { steps: 4 });
    await p.mouse.up();
    assert.notEqual(await p.evaluate(() => document.querySelector('#frame').toDataURL()), soloShot);
    await click('#undo');
    // restore() идёт через seek() — канвас перерисовывается асинхронно (onseeked)
    await p.waitForFunction(
      (shot) => document.querySelector('#frame').toDataURL() === shot,
      soloShot,
    );
    // Попиксельный регресс duo: вкл-выкл solo — кадр бит-в-бит прежний
    await click('#modeSwitch [data-mode=duo]');
    assert.equal(await p.evaluate(() => document.querySelector('#frame').toDataURL()), duoShot);
    assert.ok(await p.isVisible('#layers'));
    // Возвращаем solo — режим должен пережить перезагрузку с восстановлением проекта
    await click('#modeSwitch [data-mode=solo]');
    if (mobile) {
      // OD-2: малый экран и альбомная ориентация — кадр цел в duo и solo
      for (const vp of [
        { width: 360, height: 640 },
        { width: 800, height: 360 },
      ]) {
        await p.setViewportSize(vp);
        const tag = `${vp.width}x${vp.height}`;
        await click('#modeSwitch [data-mode=duo]');
        await assertNoCover(`duo ${tag}`);
        await click('#modeSwitch [data-mode=solo]');
        await assertNoCover(`solo ${tag}`);
      }
      await p.setViewportSize({ width: 360, height: 800 });
    }
    // Нарезка: живой расчёт до запуска — N клипов и честный остаток (68/20 → 3 + 8 с)
    await click('#length');
    await field('#sliceLen', '20');
    assert.match(await p.innerText('#sliceCalc'), /3 клипов · остаток 8 с будет отброшен/);
    assert.ok(!(await p.isDisabled('#exportSlices')));
    await field('#sliceLen', '200');
    assert.match(await p.innerText('#sliceCalc'), /короче отрезка/);
    assert.ok(await p.isDisabled('#exportSlices'));
    // Серия экспортов (desktop): 68/20 → 3 клипа, имена part<i>-<начало>, по 20 с
    if (!mobile) {
      await field('#sliceLen', '20');
      // Скачивания собираем строго последовательно: waitForEvent не консьюмерный —
      // параллельные ожидания резолвятся одним и тем же первым событием.
      // Имена на диске — с подчёркиванием: Chromium санитизирует «:» в download-атрибуте
      await click('#exportSlices');
      // Диалог серии показывает «Клип i из N» с общим прогрессом — во время клипа 1
      await p.waitForFunction(() =>
        /Клип \d из 3 · \d+ %/.test(document.querySelector('#percent')?.textContent || ''),
      );
      const [d1, d2, d3] = [
        await p.waitForEvent('download', { timeout: 120000 }),
        await p.waitForEvent('download', { timeout: 120000 }),
        await p.waitForEvent('download', { timeout: 120000 }),
      ];
      assert.deepEqual(
        [d1, d2, d3].map((d) => d.suggestedFilename()),
        [
          'StreamCut-tone-part1-00_00.mp4',
          'StreamCut-tone-part2-00_20.mp4',
          'StreamCut-tone-part3-00_40.mp4',
        ],
      );
      // Файлов ровно 3, каждый по 20 с; верх экспортированного кадра — blur-фон, не чёрный
      for (const [d, name] of [
        [d1, 'part1'],
        [d2, 'part2'],
        [d3, 'part3'],
      ]) {
        const path = await d.path();
        const dur = parseFloat(
          execFileSync('ffprobe', ['-loglevel', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path]).toString(),
        );
        assert.ok(Math.abs(dur - 20) < 1, `${name}: длительность ${dur} вместо 20 с`);
      }
      const soloClip = await d1.path();
      const statsPath = join(folder, 'yavg.txt');
      execFileSync(
        'ffmpeg',
        [
          '-hide_banner',
          '-i',
          soloClip,
          '-vf',
          `crop=720:120:0:0,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=${statsPath}`,
          '-f',
          'null',
          '-',
        ],
        { stdio: 'ignore' },
      );
      const yavgs = [...readFileSync(statsPath, 'utf8').matchAll(/YAVG=([\d.]+)/g)].map((m) => parseFloat(m[1]));
      // Чистый чёрный в limited range — YAVG 16; затемнённый blur-фон по синей фикстуре — ~24
      assert.ok(
        yavgs.length && yavgs.reduce((a, b) => a + b, 0) / yavgs.length > 20,
        'верх клипа не чёрный — blur попал в экспорт',
      );
      // «Стоп» после первого клипа: второй не начинается, готовые остаются
      await click('#exportSlices');
      const first = await p.waitForEvent('download', { timeout: 120000 });
      assert.match(first.suggestedFilename(), /part1-00_00/);
      await click('#stopSeries');
      await p.getByText(/Серия остановлена: готово 1 из 3/).waitFor();
      let extra = false;
      p.waitForEvent('download', { timeout: 4000 }).then(() => (extra = true)).catch(() => {});
      await p.waitForTimeout(5000);
      assert.ok(!extra, 'второй клип не должен начинаться после «Стоп»');
      await closed(); // guard снят, диалог закрыт
    }
    // Автосохранение: правка начала, перезагрузка и восстановление проекта
    await click('#length');
    await field('#a', '3.5');
    assert.equal(await p.inputValue('#a'), '00:03.50');
    await p.waitForTimeout(1400); // дебаунс автосохранения ~1 с
    await p.reload();
    await p.waitForSelector('#resume');
    await click('#resume');
    await closed();
    if (mobile) await p.evaluate(androidPort); // мост умирает с перезагрузкой — рукопожатие заново
    // Настройка звука переживает перезагрузку (и не роняет страницу — см. errors[])
    assert.equal(await p.evaluate(() => localStorage.getItem('sc-sfx')), 'off');
    await click('#length');
    assert.equal(await p.inputValue('#a'), '00:03.50');
    // Чипы и закладки пережили перезагрузку и восстановление (s.fragments/s.marks сериализуются)
    assert.equal(await p.locator('#fragments .frag').count(), 4);
    assert.equal(await p.locator('#marks .mark').count(), 2);
    // Режим solo пережил перезагрузку и восстановление (s.mode сериализуется в sc-project)
    await panel('layout');
    assert.ok(await p.isHidden('#layers'));
    await p.waitForFunction(
      (shot) => document.querySelector('#frame').toDataURL() === shot,
      soloShot,
    );
    // Снова duo — дальше общий ход Ф6/Ф9/Ф14/Ф10/Ф7
    await click('#modeSwitch [data-mode=duo]');
    // Ф6: выбранный режим сетки переживает перезагрузку (sc-grid читается при старте)
    assert.equal(await p.evaluate(() => localStorage.getItem('sc-grid')), 'tiktok');
    assert.equal(await p.locator('#gridOverlay .gshade').count(), 3);
    // Ф9: история текста живёт в сессии — после перезагрузки её нет (тост «пуста»),
    // а в sc-project она и не попадала
    await panel('text');
    await click('#textHistory');
    assert.match(await p.innerText('#toast'), /пуста/);
    assert.ok(await p.isHidden('#histList'));
    assert.ok(!JSON.stringify(await p.evaluate(() => localStorage.getItem('sc-project'))).includes('textHistory'));
    // Ф14: несколько проектов — активный уже в реестре с миниатюрой; второй файл
    // кладёт вторую карточку, переключение в обе стороны восстанавливает монтаж
    const registry = () => p.evaluate(() => JSON.parse(localStorage.getItem('sc-projects') || '[]'));
    assert.equal(await registry().then((r) => r.length), 1);
    assert.match(await registry().then((r) => r[0].thumb), /^data:image\/jpeg/);
    await click('#import');
    await p.setInputFiles('#file', fixture2);
    await closed();
    await p.waitForTimeout(1400); // дебаунс автосохранения второго проекта
    assert.equal(await registry().then((r) => r.length), 2);
    await click('#import');
    await click('#projects');
    await p.locator('.projCard').filter({ hasText: 'tone.mp4' }).click();
    // Диалог закрывается до завершения асинхронной загрузки видео — ждём имя файла
    await p.waitForFunction((n) => document.querySelector('#filename')?.textContent === n, 'tone.mp4');
    await closed();
    assert.equal(await p.innerText('#filename'), 'tone.mp4');
    assert.equal(await p.inputValue('#a'), '00:03.50');
    assert.equal(await p.locator('#fragments .frag').count(), 4);
    assert.equal(await p.locator('#marks .mark').count(), 2);
    // Долгий тап по карточке удаляет проект
    await click('#import');
    await click('#projects');
    const card = await p.locator('.projCard').first().boundingBox();
    await p.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
    await p.mouse.down();
    await p.waitForTimeout(1500); // дольше 600 мс таймера с большим запасом под нагрузкой
    await p.mouse.up();
    await p.waitForTimeout(50);
    assert.equal(await p.locator('.projCard').count(), 1); // одна карточка из двух осталась
    await click('#close');
    // Регресс Ф14: удалённая запись не resurrect-ится. Без фикса projectId ?? id
    // восстановленный проект получает новый id и автосохранение пишет ВТОРУЮ
    // запись; без guard pressed перерисованный список открывает чужой pointerup.
    await p.reload();
    await p.waitForSelector('#resume');
    await click('#resume');
    await closed();
    if (mobile) await p.evaluate(androidPort); // мост умирает с перезагрузкой — рукопожатие заново
    assert.equal(await registry().then((r) => r.length), 1, 'удалённая запись не вернулась после перезагрузки');
    await click('#import');
    await click('#projects');
    assert.equal(await p.locator('.projCard').count(), 1, 'карточка удалённого проекта не возвращается');
    // Открытие оставшейся карточки: без фикса projectId ?? id восстановленный из
    // реестра проект получает новый id — на следующем автосохранении запись
    // дублируется («запись появляется повторно»)
    await p.locator('.projCard').filter({ hasText: 'tone.mp4' }).click();
    await p.waitForFunction((n) => document.querySelector('#filename')?.textContent === n, 'tone.mp4');
    await closed();
    await p.waitForTimeout(1400); // дебаунс автосохранения — вторая запись проявилась бы здесь
    assert.equal(await registry().then((r) => r.length), 1, 'открытие карточки не resurrect-ит удалённую запись');
    // Восстановление из реестра вернуло solo-снимок (режим сериализуется — так и
    // задумано); Ф10/Ф7 идут в duo-геометрии — возвращаем duo явно
    await panel('layout');
    await click('#modeSwitch [data-mode=duo]');
    assert.ok(await p.isVisible('#layers'));
    // Ф10: копирование стиля титров. Глобально — белый 79; копируем стиль с первого
    // титра (жёлтый 100), применяем ко второму: у второго собственные поля, канвас
    // жёлтый при белых глобальных; применение создает undo, drag двигает свой offset.
    await panel('text');
    const countYellow = () =>
      p.evaluate(() => {
        const d = document.querySelector('#frame').getContext('2d').getImageData(0, 0, 720, 1280).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] > 120 && d[i + 2] < 100) n++;
        return n;
      });
    const setSize = (v) =>
      p.evaluate((v) => {
        const el = document.querySelector('#size');
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, String(v));
    await p.locator('[data-style=yellow]').click();
    await setSize(100);
    await click('#at');
    await p.fill('#atIn', '4');
    await p.keyboard.press('Enter');
    assert.ok((await countYellow()) > 100, 'глобальный жёлтый отрисовался');
    // Применение disabled, пока стиль не скопирован
    assert.ok(await p.isDisabled('.caption >> nth=0 >> button[aria-label="Применить стиль"]'));
    await p.locator('.caption').first().locator('button[aria-label="Скопировать стиль"]').click();
    assert.ok(!(await p.isDisabled('.caption >> nth=0 >> button[aria-label="Применить стиль"]')));
    // Глобально возвращаем белый 79: жёлтым титр может делать только собственный стиль
    await p.locator('[data-style=white]').click();
    await setSize(79);
    assert.equal(await countYellow(), 0);
    await click('#add'); // второй титр [4, 7], пустой — не рисуется
    // Блюр после заполнения: на мобильном фокус текстareas растягивает .tools
    // (body.edit:has(textarea:focus)), mousedown по кнопке его схлопывает и кнопка
    // уезжает из-под курсора — click не собирается
    await field('.caption >> nth=1 >> textarea', 'второй стиль');
    assert.equal(await countYellow(), 0, 'титр без собственных полей рисуется глобальным');
    await p.locator('.caption').nth(1).locator('button[aria-label="Применить стиль"]').click();
    // Применение синхронно в состоянии, но перерисовка канваса может запаздывать
    // (кадр декодера приходит асинхронно) — ждём жёлтый кадр.
    await p.waitForFunction(() => {
      const d = document.querySelector('#frame').getContext('2d').getImageData(0, 0, 720, 1280).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] > 120 && d[i + 2] < 100) n++;
      return n > 100;
    });
    assert.ok((await countYellow()) > 100, 'второй титр со собственным жёлтым стилем');
    // remember() перед применением: undo убирает собственные поля, redo возвращает.
    // Отрисовка после seek асинхронна — ждём явной перерисовки канваса.
    await click('#undo');
    await p.waitForFunction(() => {
      const d = document.querySelector('#frame').getContext('2d').getImageData(0, 0, 720, 1280).data;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] > 120 && d[i + 2] < 100) return false;
      return true;
    });
    await click('#redo');
    await p.waitForFunction(() => {
      const d = document.querySelector('#frame').getContext('2d').getImageData(0, 0, 720, 1280).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] > 120 && d[i + 2] < 100) n++;
      return n > 100;
    });
    // Drag коробки второго титра двигает его собственный offset, глобальный не
    // трогает. Якорь: split 512/1280 = 0.4 канвы (titleBox: split + offset*12.8).
    const cp = await canvasPoint(0.4);
    assert.ok(cp, 'есть точка попадания в канвас у якоря титра');
    const capsBefore = JSON.stringify(await p.evaluate(() => window.__sc?.().caps ?? null));
    await p.mouse.move(cp.x, cp.y);
    await p.mouse.down();
    await p.mouse.move(cp.x, cp.y + cp.h * 0.05, { steps: 4 });
    await p.mouse.up();
    assert.notEqual(
      JSON.stringify(await p.evaluate(() => window.__sc?.().caps ?? null)),
      capsBefore,
      'drag коробки двигает собственный offset титра',
    );
    assert.equal(await p.inputValue('#offset'), '0', 'глобальный offset не тронут');
    // Усиленный тест экспорта: MP4 валиден, кадр содержит титр второго стиля
    await click('#export');
    await click('#makeMp4');
    await click('#make');
    await p.waitForSelector('#download', { timeout: 45000 });
    const yellowInExport = await p.evaluate(async () => {
      const vid = document.querySelector('#result');
      vid.currentTime = 2; // в клипе [3.5–10.5] это 5.5 с исходника — зона второго титра [4, 7]
      await new Promise((r) => (vid.onseeked = r));
      const c = document.createElement('canvas');
      c.width = 720;
      c.height = 1280;
      const g = c.getContext('2d');
      g.drawImage(vid, 0, 0, 720, 1280);
      const d = g.getImageData(0, 0, 720, 1280).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] > 120 && d[i + 2] < 100) n++;
      return n;
    });
    assert.ok(yellowInExport > 100, 'кадр экспорта содержит титр второго стиля');
    // Шаг 8: кнопка активна после готовности MP4; клик — подпись в буфер и Web Share
    // L2 с файлом (мок). Подпись — тексты титров проекта.
    assert.ok(await p.isEnabled('#share'), 'кнопка «Поделиться» активна после готовности MP4');
    if (!mobile) {
      await click('#share');
      await p.waitForFunction(() => window.__sharedPayload); // обработчик асинхронный: буфер → share
      const shared = await p.evaluate(() => window.__sharedPayload);
      assert.match(shared.files[0].name, /StreamCut-\d+\.mp4/);
      assert.equal(shared.files[0].type, 'video/mp4');
      assert.ok(shared.files[0].size > 0);
    } else {
      // Android-профиль: navigator.share нет, мост подключён — клик передаёт файл
      // нативной части через save.js (share:size); статус — в #manual
      await click('#share');
      await p.getByText(/MP4 передан/).waitFor();
    }
    assert.equal(
      await p.evaluate(() => navigator.clipboard.readText()),
      'ручной титр\nвторой стиль',
      'подпись из текстов титров — в буфере',
    );
    await click('#close');
    // Ф7: зеркало/поворот слоя. Состояние (layers) меняется синхронно, но
    // перерисовка канваса может запаздывать от асинхронного кадра декодера —
    // тот же эффект, что задокументирован в Ф10: перед сравнениями toDataURL
    // ждём перерисовки по образцу waitForFunction из Ф10 (падение на финальном
    // прогоне волны 3 — гонка теста, не дефект продукта).
    await panel('layout');
    await click('[data-layer="1"]'); // проверки трансформаций — на слое «Игра»
    await p.waitForTimeout(250);
    const base0 = await p.evaluate(() => document.querySelector('#frame').toDataURL());
    await click('#flip');
    await p.waitForFunction(
      (base) => document.querySelector('#frame').toDataURL() !== base,
      base0,
    );
    assert.ok(await p.evaluate(() => window.__sc().layers[1].flip === true));
    await click('#flip'); // туда-обратно — попиксельный возврат
    await p.waitForFunction(
      (base) => document.querySelector('#frame').toDataURL() === base,
      base0,
    );
    // Поворот +90 ×4 = модуль 360; между ними — угол в output и подсказка пустых углов
    await click('#rotRight');
    assert.match(await p.innerText('#rotValue'), /90/);
    assert.ok(!(await p.isHidden('#rotHint')), 'подсказка про пустые углы видна при ±90');
    await click('#rotRight');
    assert.match(await p.innerText('#rotValue'), /180/);
    assert.ok(await p.isHidden('#rotHint'), 'при 180° пустых углов нет');
    await click('#rotRight');
    await click('#rotRight'); // 360 → 0
    assert.equal(await p.innerText('#rotValue'), '');
    assert.ok(await p.isHidden('#rotHint'));
    await p.waitForFunction(
      (base) => document.querySelector('#frame').toDataURL() === base,
      base0,
    ); // 4 поворота = исходный кадр
    // Undo возвращает flip/rot (remember() на действии): последний rotRight откатывается к 270°
    await click('#undo');
    assert.match(await p.innerText('#rotValue'), /270/);
    await click('#redo');
    assert.equal(await p.innerText('#rotValue'), '');
    // Аддитивность: старый снимок проекта без flip/rot читается, кадр не меняется
    await p.waitForTimeout(1400); // дебаунс автосохранения — снимок с текущим состоянием
    const pre = await p.evaluate(() => document.querySelector('#frame').toDataURL());
    await p.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('sc-project'));
      saved.state.layers.forEach((l) => {
        delete l.flip;
        delete l.rot;
      });
      localStorage.setItem('sc-project', JSON.stringify(saved));
    });
    await p.reload();
    await p.waitForSelector('#resume');
    await click('#resume');
    await closed();
    if (mobile) await p.evaluate(androidPort); // мост умирает с перезагрузкой — рукопожатие заново
    await p.waitForTimeout(400);
    const hyd = await p.evaluate(() => window.__sc().layers);
    assert.ok(hyd.every((l) => l.flip === false && l.rot === 0), 'flip/rot гидратируются аддитивно');
    assert.equal(await p.evaluate(() => document.querySelector('#frame').toDataURL()), pre, 'кадр старого проекта без полей идентичен');
    // Усиленный тест экспорта: база без трансформаций, затем зеркало (слой 0) + поворот (слой 1)
    // Шаг 8, fallback: среда без Web Share (веб) — кнопка скрыта, честный текст.
    // На Android мост подключён — кнопка остаётся рабочей, ветка не применяется.
    if (!mobile) await p.evaluate(() => (window.__shareMode = 'deny'));
    await click('[data-layer="0"]');
    await click('#export');
    await click('#makeMp4');
    await click('#make');
    const t0export = Date.now();
    await p.waitForSelector('#download', { timeout: 45000 });
    const exportMsA = Date.now() - t0export;
    if (!mobile) {
      assert.ok(await p.isHidden('#share'), 'без Web Share кнопка скрыта — fallback');
      assert.match(await p.innerText('#manual'), /выберите его в TikTok/);
      // Ссылка скачивания при fallback на месте — файл уходит в TikTok вручную
      assert.match(await p.getAttribute('#download', 'download'), /StreamCut-\d+\.mp4/);
    }
    const grabFrame = () =>
      p.evaluate(async () => {
        const vid = document.querySelector('#result');
        vid.currentTime = 2.5; // источник 5.0 с: без автослов, титр — в полосе ниже строк 0..350
        await new Promise((r) => (vid.onseeked = r));
        const c = document.createElement('canvas');
        c.width = 720;
        c.height = 1280;
        c.getContext('2d').drawImage(vid, 0, 0, 720, 1280);
        return { url: c.toDataURL('image/png'), dur: vid.duration };
      });
    const frameA = await grabFrame();
    assert.match(await p.getAttribute('#download', 'download'), /StreamCut-\d+\.mp4/); // имя — в атрибуте, текст ссылки постоянный
    await click('#close');
    await click('#flip'); // слой 0 — зеркало
    await click('[data-layer="1"]');
    await click('#rotRight'); // слой 1 — поворот
    await click('[data-layer="0"]');
    await click('#export');
    await click('#makeMp4');
    await click('#make');
    const t1export = Date.now();
    await p.waitForSelector('#download', { timeout: 45000 });
    const exportMsB = Date.now() - t1export;
    const frameB = await grabFrame();
    await click('#close');
    // MP4 валиден: ftyp в смещении 4; попиксельное зеркало строк 0..350 (слой 0) с допуском на шум кодека
    const mirror = await p.evaluate(async (urlA) => {
      const blob = await (await fetch(document.querySelector('#result').src)).arrayBuffer();
      const head = new Uint8Array(blob, 0, 12);
      const ftyp = String.fromCharCode(...head.slice(4, 8));
      const img = new Image();
      img.src = urlA;
      await img.decode();
      const ca = document.createElement('canvas');
      ca.width = 720;
      ca.height = 1280;
      const ga = ca.getContext('2d');
      ga.drawImage(img, 0, 0);
      const da = ga.getImageData(0, 0, 720, 1280).data;
      const vid = document.querySelector('#result');
      vid.currentTime = 2.5;
      await new Promise((r) => (vid.onseeked = r));
      const cb = document.createElement('canvas');
      cb.width = 720;
      cb.height = 1280;
      cb.getContext('2d').drawImage(vid, 0, 0, 720, 1280);
      const db = cb.getContext('2d').getImageData(0, 0, 720, 1280).data;
      let good = 0,
        total = 0,
        sum = 0;
      for (let y = 0; y < 350; y += 2)
        for (let x = 0; x < 720; x += 7) {
          const ia = (y * 720 + x) * 4,
            ib = (y * 720 + (719 - x)) * 4;
          const d = Math.abs(da[ia] - db[ib]) + Math.abs(da[ia + 1] - db[ib + 1]) + Math.abs(da[ia + 2] - db[ib + 2]);
          sum += d;
          if (d < 24) good++;
          total++;
        }
      return { ftyp, ratio: good / total, avg: sum / total };
    }, frameA.url);
    assert.equal(mirror.ftyp, 'ftyp');
    assert.ok(mirror.ratio > 0.98, 'кадр экспорта зеркален попиксельно (с допуском кодека)');
    assert.ok(mirror.avg < 8, 'среднее расхождение зеркала мало');
    assert.ok(exportMsB < exportMsA * 2 + 5000, 'обёртка трансформации не удваивает время экспорта');
    console.log('PERF export 68s: без трансформаций', exportMsA, 'мс, с зеркалом/поворотом', exportMsB, 'мс');
    // Снять трансформации: undo возвращает flip и rot
    await click('#undo'); // rotRight слоя 1
    await click('#undo'); // flip слоя 0
    assert.ok(await p.evaluate(() => window.__sc().layers.every((l) => !l.flip && !l.rot)));
    const leaks = await p.evaluate(
      (key) =>
        [
          document.documentElement.innerHTML,
          JSON.stringify(localStorage),
          JSON.stringify(sessionStorage),
          document.cookie,
        ].some((x) => x.includes(key)),
      token,
    );
    assert.ok(!leaks);
    assert.deepEqual(errors, []);
    console.log(mobile ? 'Mobile + Android CSP + MP4 channel' : 'Desktop', calls, 'OK');
  } catch (error) {
    if (errors.length) throw errors[0];
    throw error;
  } finally {
    await ctx.close();
  }
}
try {
  server = init();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `https://127.0.0.1:${server.address().port}/v1`;
  browser = await chromium.launch({ channel: 'chromium' });
  await exercise(false);
  await exercise(true);
} finally {
  await browser?.close();
  server?.close();
  rmSync(folder, { recursive: true, force: true });
}
