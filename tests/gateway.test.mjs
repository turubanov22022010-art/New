import test from 'node:test';
import assert from 'node:assert/strict';
import { RATE, activeIndex } from '../src/speech.mjs';
import {
  gatewayBase,
  GatewayIssue,
  QuotaIssue,
  audioVolume,
  decodeWords,
  planSearch,
  parseMoments,
  rankMoments,
  search,
  transcribeRemote,
  probe,
} from '../src/gateway.mjs';
import { randomUUID } from 'node:crypto';

const config = () => ({
  base: 'https://mock.invalid/v1',
  key: randomUUID(),
  signal: new AbortController().signal,
});
const reply = (moments) => ({ choices: [{ message: { content: JSON.stringify({ moments }) } }] });
const moment = { first: 0, last: 1, reason: 'Развязка', score: 87 };
const word = { word: 'тест', start: 0.25, end: 0.71 };
const words = Array.from({ length: 800 }, (_, i) => ({ text: `слово${i}`, a: 5 * i, b: 5 * i + 0.9 }));

test('HTTPS and no credential-bearing URL', () => {
  assert.equal(gatewayBase('https://EXAMPLE.invalid/v1/'), 'https://example.invalid/v1');
  for (const bad of [
    '',
    'http://host',
    'https://x:y@host',
    'https://host?a',
    'https://host#abc',
    'file:///x',
    'https://x\\y',
  ])
    assert.throws(() => gatewayBase(bad), GatewayIssue);
});

test('timings are source-relative, gaps stay blank; missing, overlapping or impossible marks fail', () => {
  const items = decodeWords({ words: [word, { word: 'ещё', start: 1.9, end: 2 }] }, 2.25, 2);
  assert.deepEqual(
    items.map((w) => [w.a, w.b]),
    [
      [2.5, 2.96],
      [4.15, 4.25],
    ],
  );
  assert.deepEqual(
    [2, 2.5, 2.96, 3.5, 4.2, 4.25].map((t) => activeIndex(items, t)),
    [-1, 0, -1, -1, 1, -1],
  );
  assert.deepEqual(decodeWords({ words: [], text: '' }, 0, 1), []);
  for (const invalid of [
    { text: 'без меток' },
    { text: 'слово', words: [] },
    { words: [word, word] },
    ...['0', NaN, -1, 1, 3, null].map((start) => ({ words: [{ ...word, start }] })),
    { words: [{ ...word, end: 2 }] },
  ])
    assert.throws(() => decodeWords(invalid, 0, 1), GatewayIssue);
});

test('multipart contains only mono PCM WAV, sample-exact chunk boundaries and offsets', async (t) => {
  const cfg = config();
  let calls = 0,
    bytes = 0;
  t.mock.method(globalThis, 'fetch', async (url, { headers, body, redirect, credentials, cache }) => {
    calls++;
    assert.equal(url, cfg.base + '/audio/transcriptions');
    assert.ok(headers.Authorization === `Bearer ${cfg.key}`);
    assert.deepEqual([redirect, credentials, cache], ['error', 'omit', 'no-store']);
    assert.deepEqual(
      [...body.keys()],
      ['model', 'language', 'response_format', 'timestamp_granularities[]', 'file'],
    );
    assert.deepEqual([...body.values()].slice(0, 4), ['custom', 'ru', 'verbose_json', 'word']);
    const file = body.get('file');
    assert.equal(file.name, 'audio.wav');
    const wav = Buffer.from(await file.arrayBuffer());
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), RATE);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    assert.equal(wav.length, (calls === 1 ? 300 : 1) * RATE * 2 + 44);
    bytes += wav.length;
    return Response.json({ words: [word] });
  });
  const blocks = [new Float32Array(45), new Float32Array(301 * RATE - 45)];
  const items = await transcribeRemote(cfg, blocks, 10, 311, 'custom', () => {});
  assert.deepEqual(
    items.map((w) => w.a),
    [10.25, 310.25],
  );
  assert.deepEqual(audioVolume(301), { count: calls, bytes });
});

test('full transcript crosses 30 and 60 minutes, no lost words; ranked across overlapping requests', async (t) => {
  const batches = planSearch(words, 'chat');
  const seen = new Set();
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.ok(url.endsWith('/chat/completions'));
    const rows = JSON.parse(JSON.parse(body).messages[1].content);
    rows.forEach((row) => seen.add(row[3]));
    const last = rows.at(-1)[0];
    return Response.json(reply([{ ...moment, first: last - 1, last, score: last === 799 ? 99 : 50 }]));
  });
  const ranked = await search(config(), batches, () => {});
  assert.equal(seen.size, words.length);
  assert.equal(ranked[0].b, words.at(-1).b);
  assert.ok(batches[0].group.some((row) => row === batches[1].group[0]));
  assert.deepEqual(
    rankMoments([
      { a: 0, b: 5, score: 30 },
      { a: 1, b: 6, score: 90 },
    ]).map((m) => m.score),
    [90],
  );
});

test('reject invented bounds, invalid ratings, truncated or unstructured replies', () => {
  const group = planSearch(words, 'chat')[0].group;
  for (const change of [
    { first: 9 },
    { last: 800 },
    { last: 30 },
    { score: 101 },
    { score: '9' },
    { reason: '' },
  ])
    assert.throws(() => parseMoments(reply([{ ...moment, ...change }]), group), GatewayIssue);
  assert.throws(() => parseMoments({ choices: [{ message: { content: 'bad' } }] }, group), GatewayIssue);
  assert.deepEqual(parseMoments(reply([]), group), []);
});

test('no automatic paid replays or leaked provider errors; 429 Retry-After', async (t) => {
  const cfg = config();
  let count = 0,
    status = 401;
  t.mock.method(globalThis, 'fetch', async () => {
    count++;
    return new Response(cfg.key, { status, headers: { 'retry-after': '45' } });
  });
  for (status of [401, 403, 404, 429, 500, 200]) {
    await assert.rejects(
      probe(cfg, 'chat'),
      (e) =>
        e instanceof GatewayIssue &&
        !e.message.includes(cfg.key) &&
        (status !== 429 || (e instanceof QuotaIssue && e.delay === 45)),
    );
  }
  assert.equal(count, 6);
});

test('cancellation prevents sending remaining windows', async (t) => {
  const controller = new AbortController();
  let count = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    count++;
    controller.abort();
    return Response.json(reply([]));
  });
  await assert.rejects(
    search({ ...config(), signal: controller.signal }, planSearch(words, 'chat'), () => {}),
    { name: 'AbortError' },
  );
  assert.equal(count, 1);
});
