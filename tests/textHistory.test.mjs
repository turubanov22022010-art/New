import test from 'node:test';
import assert from 'node:assert/strict';
import { createTextHistory, textData, textChanged, describeChange } from '../src/textHistory.mjs';

// Ф9: чистый стек истории правок текста — без DOM, часы — стаб

test('textHistory: однотипные правки подряд — одна запись, разные типы — отдельные', () => {
  let t = 1000;
  const h = createTextHistory({ now: () => t });
  const snap = { caps: [{ text: 'a', a: 1, b: 2 }], words: [] };
  h.onBeforeChange('Титр 1: текст', structuredClone(snap));
  t = 1100;
  h.onBeforeChange('Титр 1: текст', structuredClone(snap));
  t = 1200;
  h.onBeforeChange('Титр 1: время', structuredClone(snap));
  assert.equal(h.list().length, 2, 'слитие только однотипных');
  assert.equal(h.list()[0].label, 'Титр 1: время');
  assert.equal(h.list()[0].time, 1200);
});

test('textHistory: лимит 30 записей, новые сверху', () => {
  let t = 0;
  const h = createTextHistory({ now: () => ++t, limit: 30 });
  for (let i = 0; i < 35; i++) h.onBeforeChange('Правка ' + i, { caps: [], words: [] });
  assert.equal(h.list().length, 30);
  assert.equal(h.list()[0].label, 'Правка 34');
  assert.equal(h.list().at(-1).label, 'Правка 5');
});

test('textHistory: clear опустошает список', () => {
  const h = createTextHistory();
  h.onBeforeChange('X', { caps: [], words: [] });
  h.clear();
  assert.deepEqual(h.list(), []);
});

test('textHistory: textChanged различает содержимое', () => {
  const a = { caps: [{ text: 'a', a: 1, b: 2 }], words: [] };
  assert.ok(!textChanged(a, structuredClone(a)));
  const b = structuredClone(a);
  b.caps[0].text = 'b';
  assert.ok(textChanged(a, b));
  assert.ok(textChanged(a, { caps: [], words: [] }));
});

test('textHistory: describeChange описывает текст, время и разницу длин', () => {
  const before = { caps: [{ text: 'пауза', a: 2.5, b: 3.1 }], words: [{ text: 'пауза', a: 2.5, b: 3.1 }] };
  const text = structuredClone(before);
  text.caps[0].text = 'паузу';
  assert.equal(describeChange(before, text), 'Титр 1: текст «пауза» → «паузу»');
  const time = structuredClone(before);
  time.words[0].b = 3.21;
  assert.equal(describeChange(before, time), 'Слово 1: конец 00:03.10 → 00:03.21');
  const removed = { caps: before.caps, words: [] };
  assert.equal(describeChange(before, removed), 'Слова: 1 → 0');
  assert.equal(describeChange(before, structuredClone(before)), 'Текст изменён');
});
