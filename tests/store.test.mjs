import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectStore } from '../src/projectStore.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// localStorage-совместимый стаб; лимит имитирует ошибку квоты
function fakeStorage(limit = Infinity) {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      if (v.length > limit) throw new Error('QuotaExceededError');
      map.set(k, v);
    },
    removeItem: (k) => map.delete(k),
  };
}

const data = (over = {}) => ({
  state: { a: 2, b: 10, caps: [] },
  name: 'stream.mp4',
  duration: 68,
  width: 1920,
  height: 1080,
  cursor: 3.5,
  savedAt: 1234,
  ...over,
});

test('store: запись по дебаунсу, чтение с совпадающей версией, blob не попадает в localStorage', async () => {
  const storage = fakeStorage();
  const store = createProjectStore({ storage, debounce: 30 });
  store.remember(data({ blob: new Blob(['video']) }));
  assert.equal(storage.getItem('sc-project'), null, 'до дебаунса записи нет');
  await sleep(80);
  const saved = JSON.parse(storage.getItem('sc-project'));
  assert.equal(saved.version, 2);
  assert.equal(saved.name, 'stream.mp4');
  assert.equal(saved.cursor, 3.5);
  assert.equal(saved.blob, undefined, 'блоб не сериализуется в localStorage');
  const loaded = await store.load();
  assert.equal(loaded.meta.state.a, 2);
  assert.equal(loaded.blob, null, 'без idb блоб недоступен');
});

test('store: flush пишет немедленно и поверх дебаунса', async () => {
  const storage = fakeStorage();
  const store = createProjectStore({ storage, debounce: 60000 });
  store.remember(data({ cursor: 1 }));
  store.flush(data({ cursor: 2 }));
  assert.equal(JSON.parse(storage.getItem('sc-project')).cursor, 2);
  const again = createProjectStore({ storage, debounce: 60000 });
  assert.equal((await again.load()).meta.cursor, 2);
});

test('store: устаревшая или битая версия игнорируется', async () => {
  const storage = fakeStorage();
  storage.setItem('sc-project', '{oops');
  storage.setItem('other', 'не читаем');
  let store = createProjectStore({ storage, debounce: 10 });
  assert.equal(await store.load(), null);
  storage.setItem('sc-project', JSON.stringify({ version: 1, name: 'старый' }));
  assert.equal(await store.load(), null);
});

test('store: ошибка квоты — один toast, автосохранение отключается', async () => {
  const storage = fakeStorage(40);
  let toasts = [];
  const store = createProjectStore({ storage, debounce: 20, toast: (m) => toasts.push(m) });
  store.remember(data({ name: 'очень длинное имя проекта' }));
  store.flush();
  await sleep(40);
  assert.equal(toasts.length, 1, 'тост ровно один');
  store.remember(data({ cursor: 9 }));
  store.flush();
  await sleep(40);
  assert.equal(toasts.length, 1, 'повторных тостов нет');
  assert.equal(storage.getItem('sc-project'), null, 'после сбоя запись не выполнялась');
});

test('store: блоб больше лимита не пишется, forget стирает всё', async (t) => {
  const storage = fakeStorage();
  const store = createProjectStore({ storage, idb: null, maxBlob: 100, debounce: 20 });
  store.remember(data({ blob: new Blob(['x'.repeat(200)]) }));
  store.flush();
  await sleep(40);
  assert.match(storage.getItem('sc-project'), /stream/);
  await store.forget();
  assert.equal(storage.getItem('sc-project'), null);
});

// Ф14: реестр нескольких проектов
const entry = (over = {}) => ({
  id: 'p1',
  name: 'stream.mp4',
  savedAt: 1234,
  duration: 68,
  width: 1920,
  height: 1080,
  thumb: 'data:image/jpeg;base64,xx',
  ...over,
});

test('store: реестр — до 6 записей, старейший вытесняется, блобы под source:<id>', async () => {
  const storage = fakeStorage();
  const store = createProjectStore({ storage, idb: null, debounce: 20 });
  for (let i = 1; i <= 7; i++) {
    const r = await store.putProject(entry({ id: 'p' + i, savedAt: i }), null);
    assert.equal(r, 'saved');
  }
  const list = store.listProjects();
  assert.equal(list.length, 6, 'кап 6 записей');
  assert.equal(list[0].id, 'p7', 'новейший первым');
  assert.ok(!list.some((p) => p.id === 'p1'), 'старейший вытеснен');
  await store.dropProject('p7');
  assert.equal(store.listProjects().length, 5);
});

test('store: реестр — при отказе квоты старейший вытесняется по факту отказа', async () => {
  let toasts = [];
  const note = (m) => toasts.push(m);
  // Лимит подобран так: 4 записи влезают (~457 символа), 5 — нет (~571)
  const storage = fakeStorage(500);
  const store = createProjectStore({ storage, idb: null, debounce: 20 });
  for (let i = 1; i <= 4; i++) await store.putProject(entry({ id: 'p' + i, savedAt: i, name: 'n' + i }), null, note);
  assert.equal(store.listProjects().length, 4);
  const r = await store.putProject(entry({ id: 'p5', name: 'пять-пять-пять-пять' }), null, note);
  assert.equal(r, 'saved');
  assert.ok(!store.listProjects().some((p) => p.id === 'p1'), 'старейший вытеснен после отказа записи');
  assert.ok(toasts.some((m) => /Место для проектов/.test(m)), 'тост о вытеснении');
});

test('store: реестр — getProject отдаёт блоб под source:<id>, отсутствие — null', async () => {
  const storage = fakeStorage();
  const map = new Map();
  // Минимальный стаб IndexedDB: idbRun ждёт tx.oncomplete — вызываем его через queueMicrotask;
  // каждый запрос возвращает объект с .result, как настоящий IDBRequest
  const realIdb = {
    open(name, ver) {
      const req = {};
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({}),
        transaction() {
          const r = { result: undefined };
          const tx = {
            objectStore: () => ({
              put: (v, k) => (map.set(k, v), r),
              get: (k) => ((r.result = map.get(k) ?? null), r),
              delete: (k) => (map.delete(k), r),
            }),
          };
          queueMicrotask(() => tx.oncomplete?.());
          return tx;
        },
      };
      queueMicrotask(() => {
        req.result = db;
        req.onsuccess?.();
      });
      return req;
    },
  };
  const store = createProjectStore({ storage, idb: realIdb, debounce: 20 });
  await store.putProject(entry({ id: 'px' }), new Blob(['video']), null);
  const got = await store.getProject('px');
  assert.equal(got.meta.id, 'px');
  assert.ok(got.blob instanceof Blob, 'блоб читается из source:<id>');
  assert.equal(await store.getProject('nope'), null);
});

