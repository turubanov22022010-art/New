import test from 'node:test';
import assert from 'node:assert/strict';
import { slice } from '../src/slicing.mjs';

test('slicing: 185/60 → 3 отрезка, остаток 5 с отброшен', () => {
  assert.deepEqual(slice(185, 60), [
    { a: 0, b: 60 },
    { a: 60, b: 120 },
    { a: 120, b: 180 },
  ]);
});

test('slicing: деление нацело 120/60 → 2 отрезка без остатка', () => {
  assert.deepEqual(slice(120, 60), [
    { a: 0, b: 60 },
    { a: 60, b: 120 },
  ]);
});

test('slicing: видео короче отрезка — пустой массив', () => {
  assert.deepEqual(slice(59.9, 60), []);
  assert.deepEqual(slice(0, 60), []);
});

test('slicing: мусорный ввод — пустой массив', () => {
  assert.deepEqual(slice(185, 0), []);
  assert.deepEqual(slice(185, -3), []);
  assert.deepEqual(slice(NaN, 60), []);
  assert.deepEqual(slice(185, NaN), []);
  assert.deepEqual(slice(undefined, 60), []);
});

test('slicing: границы округлены до сотых, без float-хвостов', () => {
  assert.deepEqual(slice(180.0000000001, 60), [
    { a: 0, b: 60 },
    { a: 60, b: 120 },
    { a: 120, b: 180 },
  ]);
  const cuts = slice(185, 7.7);
  assert.equal(cuts.length, 24);
  assert.equal(cuts[23].b, 184.8);
  assert.ok(cuts.every((c) => Math.abs(c.b - c.a - 7.7) < 0.001));
});
