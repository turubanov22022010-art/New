import { AudioBufferSink } from 'mediabunny';
export const RATE = 16000;
const CHUNK = 8000;
class SpeechIssue extends Error {}
export const speechMessage = (e) =>
  e instanceof SpeechIssue
    ? e.message
    : 'Не удалось прочитать аудио. Проверьте дорожку или выберите другой MP4 с AAC.';
const loadFailure =
  'Не удалось загрузить русскую модель. Проверьте интернет, свободное место и разрешение на хранение данных, затем повторите.';
const workFailure = 'Распознавание прервано браузером. Освободите память или сократите фрагмент и повторите.';

// The worker replies exactly once per chunk (partial or result), then once on flush.
function waitFor(signal, task, reason, timeout = 45000) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const fail = () => finish(reject, new SpeechIssue(reason));
    const cancel = () => finish(reject, signal.reason);
    const timer = setTimeout(fail, timeout);
    function finish(fn, value) {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      fn(value);
    }
    signal.addEventListener('abort', cancel, { once: true });
    try {
      task((value) => finish(resolve, value), fail);
    } catch {
      fail();
    }
  });
}
async function loadEngine(signal) {
  if (window.Vosk) return;
  await waitFor(
    signal,
    (done, fail) => {
      const script = document.createElement('script');
      script.src = 'vosk-008.js';
      script.onload = () => (window.Vosk ? done() : fail());
      script.onerror = fail;
      document.head.append(script);
    },
    loadFailure,
    120000,
  );
}
function listen(model, signal) {
  let receive,
    failed = false,
    failNow;
  function fail() {
    failed = true;
    failNow?.();
  }
  model.worker.addEventListener('error', fail);
  model.on('error', fail);
  const rec = new model.KaldiRecognizer(RATE);
  rec.setWords(true);
  rec.on('error', fail);
  rec.on('result', (event) => receive(event.result));
  rec.on('partialresult', () => receive(null));
  return (chunk) =>
    waitFor(
      signal,
      (done, stop) => {
        if (failed) return stop();
        receive = done;
        failNow = stop;
        if (chunk) rec.acceptWaveformFloat(chunk, RATE);
        else rec.retrieveFinalResult();
      },
      workFailure,
    );
}
const centis = (t) => Math.round(t * 100) / 100;
export function timedWords(items, a, b) {
  const words = [];
  for (const i of items) {
    if (!Number.isFinite(i.start) || !Number.isFinite(i.end) || typeof i.word !== 'string') continue;
    const start = Math.max(a, centis(a + i.start)),
      end = Math.min(b, centis(a + i.end));
    if (i.word.trim() && end > start) words.push({ text: i.word.trim(), a: start, b: end });
  }
  return words;
}
export function activeIndex(words, t) {
  let lo = 0,
    hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].a <= t + 0.000001) lo = mid + 1;
    else hi = mid;
  }
  return lo && t < words[lo - 1].b ? lo - 1 : -1;
}
// Map each packet to the source time axis, not the sum of rounded packet lengths.
function mono(buffer) {
  const mix = new Float32Array(buffer.length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < mix.length; i++) mix[i] += data[i] / buffer.numberOfChannels;
  }
  return mix;
}
function sample(data, at, step) {
  const from = Math.max(0, Math.floor(at)),
    to = Math.min(data.length, Math.max(from + 1, Math.floor(at + step)));
  let sum = 0;
  for (let i = from; i < to; i++) sum += data[i];
  return to > from ? sum / (to - from) : 0;
}
export async function* pcm(packets, a, b, signal) {
  const length = Math.round((b - a) * RATE);
  let cursor = 0,
    block = new Float32Array(CHUNK),
    seen = false;
  for await (const { buffer, timestamp } of packets) {
    signal.throwIfAborted();
    const offset = (timestamp - a) * RATE,
      step = buffer.sampleRate / RATE;
    const end = Math.min(length, Math.ceil(offset + buffer.length / step - 1e-6));
    if (end <= cursor || offset >= length) continue;
    const mix = mono(buffer);
    seen = true;
    while (cursor < end) {
      if (cursor >= offset - 1e-6) block[cursor % CHUNK] = sample(mix, (cursor - offset) * step, step);
      cursor++;
      if (cursor % CHUNK === 0) {
        yield block;
        block = new Float32Array(CHUNK);
      }
    }
  }
  if (!seen) throw new SpeechIssue('В этом фрагменте нет аудиоданных. Выберите другой отрезок.');
  if (cursor % CHUNK) yield block.slice(0, cursor % CHUNK);
}
async function decode(model, audio, a, b, signal, report) {
  const packets = new AudioBufferSink(audio).buffers(a, b);
  const send = listen(model, signal),
    words = [];
  let count = 0;
  function append(result) {
    if (!result?.text) return;
    if (!Array.isArray(result.result)) throw new SpeechIssue('Нет меток слов. Повторите распознавание.');
    words.push(...timedWords(result.result, a, b));
  }
  report('Распознаём речь…', 0);
  for await (const block of pcm(packets, a, b, signal)) {
    append(await send(block));
    count += block.length;
    const part = Math.min(0.99, count / RATE / (b - a));
    report(
      `Распознаём речь · ${Math.floor(part * 100)} %`,
      part,
      words
        .slice(-5)
        .map((w) => w.text)
        .join(' '),
    );
  }
  append(await send(new Float32Array(4000)));
  append(await send(null));
  return words;
}
async function audioTrack(input) {
  const track = await input.getPrimaryAudioTrack();
  if (!track) throw new SpeechIssue('В видео нет звуковой дорожки. Выберите видео с речью.');
  if (!(await track.canDecode()))
    throw new SpeechIssue('Браузер не читает эту дорожку. Попробуйте MP4 с AAC в Chrome.');
  return track;
}
export async function* audioBlocks(input, a, b, signal) {
  try {
    const track = await audioTrack(input);
    yield* pcm(new AudioBufferSink(track).buffers(a, b), a, b, signal);
  } finally {
    input.dispose();
  }
}
export async function transcribe(input, a, b, signal, report) {
  let model;
  try {
    const track = await audioTrack(input);
    report('Подготавливаем русскую модель…');
    await loadEngine(signal);
    signal.throwIfAborted();
    await waitFor(
      signal,
      (done, fail) => {
        model = new window.Vosk.Model(new URL('ru-022.tar.gz', location.href).href, -2);
        model.on('load', (m) => (m.result ? done() : fail()));
        model.on('error', fail);
        model.worker.addEventListener('error', fail);
      },
      loadFailure,
      180000,
    );
    return await decode(model, track, a, b, signal, report);
  } finally {
    model?.worker.terminate();
    input.dispose();
  }
}
