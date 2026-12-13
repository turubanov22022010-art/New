import { activeIndex, timedWords, pcm } from '../src/speech.mjs';
import assert from 'node:assert/strict';
const words = timedWords(
  [
    { word: 'мы', start: 0.3, end: 0.6 },
    { word: 'все', start: 0.6, end: 1 },
    { word: 'дома', start: 2, end: 3 },
  ],
  2.25,
  5,
);
assert.deepEqual(
  words.map((w) => [w.a, w.b]),
  [
    [2.55, 2.85],
    [2.85, 3.25],
    [4.25, 5],
  ],
);
assert.deepEqual(
  [0, 2.55, 2.85, 3.25, 3.9, 4.5, 5].map((n) => activeIndex(words, n)),
  [-1, 0, 1, -1, -1, 2, -1],
);
const packet = (timestamp, f) => ({
  timestamp,
  buffer: {
    sampleRate: 48000,
    numberOfChannels: 2,
    length: 48000,
    getChannelData: (i) => new Float32Array(48000).fill(i ? 0 : f),
  },
});
const chunks = [];
for await (const c of pcm([packet(2, 1), packet(4, 0.5)], 2.25, 4.75, new AbortController().signal))
  chunks.push(...c);
assert.equal(chunks.length, 40000);
assert.equal(chunks[0], 0.5);
assert.equal(chunks[11999], 0.5);
assert.equal(chunks[12000], 0);
assert.equal(chunks[27999], 0);
assert.equal(chunks[28000], 0.25);
assert.equal(chunks.at(-1), 0.25);
console.log('OK: source offset, clipping, boundaries, gaps, stereo 48kHz');
