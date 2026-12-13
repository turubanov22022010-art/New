// Автосохранение проекта: состояние — в localStorage (ключ sc-project),
// видеоблоб — в IndexedDB (база streamcut, хранилище sources).
// Хранилища вводятся снаружи: в браузере это localStorage/indexedDB,
// в тестах — стабы.

const KEY = 'sc-project',
  REG_KEY = 'sc-projects',
  DB_NAME = 'streamcut',
  DB_STORE = 'sources',
  SOURCE_KEY = 'current',
  VERSION = 2,
  MAX_BLOB = 300e6,
  MAX_PROJECTS = 6,
  DEBOUNCE_MS = 1000;

function openDb(idb) {
  return new Promise((ok, fail) => {
    let req = idb.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) req.result.createObjectStore(DB_STORE);
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
}

function idbRun(db, mode, run) {
  return new Promise((ok, fail) => {
    let tx = db.transaction(DB_STORE, mode),
      req = run(tx.objectStore(DB_STORE));
    tx.oncomplete = () => ok(req?.result ?? null);
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error);
  });
}

/**
 * @param {object} opts
 * @param {Storage} opts.storage localStorage-совместимое хранилище
 * @param {IDBFactory} [opts.idb] indexedDB-совместимая фабрика; без неё блоб не сохраняется
 * @param {(m: string) => void} [opts.toast] сообщение об ошибке квоты
 * @param {number} [opts.maxBlob] предельный размер видеоблоба
 * @param {number} [opts.debounce] задержка записи состояния, мс
 */
export function createProjectStore({ storage, idb, toast, maxBlob = MAX_BLOB, debounce = DEBOUNCE_MS }) {
  let timer = null,
    pending = null,
    disabled = false,
    // Ф14: блоб проекта пишется в source:<id> один раз — видео не меняется между правками
    writtenBlobs = new Set();

  function readMeta() {
    try {
      let data = JSON.parse(storage.getItem(KEY));
      return data?.version === VERSION ? data : null;
    } catch {
      return null;
    }
  }

  // Ф14: реестр сохранённых проектов (sc-projects) — до 6 записей,
  // самая старая вытесняется. Демо в реестр не пишется (проверяет вызывающий).
  function registry() {
    try {
      let list = JSON.parse(storage.getItem(REG_KEY));
      return Array.isArray(list) ? list.filter((p) => p && p.id) : [];
    } catch {
      return [];
    }
  }

  function saveRegistry(list) {
    try {
      storage.setItem(REG_KEY, JSON.stringify(list));
    } catch {
      return false;
    }
    return true;
  }

  const blobSupported = (blob) => blob && blob.size <= maxBlob && idb && typeof Blob === 'function';

  async function write() {
    timer = null;
    if (disabled || !pending) return;
    let data = pending;
    pending = null;
    // Ф14: карточка активного проекта в реестре — демо и страница без проекта не пишутся.
    // Запись несёт те же поля, что snapshot(), плюс thumb и id (Blueprint: «записи
    // реестра содержат те же поля, что snapshot(), плюс thumb и id») — иначе при
    // переключении неоткуда восстановить монтаж. Точка входа load() проставляет id.
    let entry = data.projectId && !data.demo
      ? {
          id: data.projectId,
          name: data.name,
          savedAt: data.savedAt,
          duration: data.duration,
          width: data.width,
          height: data.height,
          cursor: data.cursor,
          state: data.state,
          thumb: data.thumb,
        }
      : null;
    try {
      storage.setItem(
        KEY,
        JSON.stringify({ version: VERSION, ...data, blob: undefined, demo: undefined, thumb: undefined }),
      );
    } catch {
      // Квота исчерпана: предупреждаем один раз и полностью отключаем автосохранение
      disabled = true;
      toast?.('Не хватает места для автосохранения — оно отключено. Экспортируйте клип вручную.');
      return;
    }
    if (entry) await putProject(entry, data.blob, toast);
    // Блоб текущего проекта пишем только при поддержке Blob в IndexedDB; сбой не мешает сохранению состояния
    if (!blobSupported(data.blob)) return;
    try {
      await idbRun(await openDb(idb), 'readwrite', (st) => st.put(data.blob, SOURCE_KEY));
      if (entry && !writtenBlobs.has(entry.id)) {
        await idbRun(await openDb(idb), 'readwrite', (st) => st.put(data.blob, sourceKey(entry.id)));
        writtenBlobs.add(entry.id);
      }
    } catch {}
  }

  function remember(data) {
    if (disabled) return;
    pending = data;
    clearTimeout(timer);
    timer = setTimeout(write, debounce);
  }

  // Немедленная запись (pagehide, сворачивание вкладки); аргумент — свежий снимок
  function flush(data) {
    if (data) pending = data;
    if (timer === null && !pending) return;
    clearTimeout(timer);
    timer = null;
    return write();
  }

  async function forget() {
    clearTimeout(timer);
    timer = null;
    pending = null;
    try {
      storage.removeItem(KEY);
    } catch {}
    if (!idb) return;
    try {
      await idbRun(await openDb(idb), 'readwrite', (st) => st.delete(SOURCE_KEY));
    } catch {}
  }

  /** Сохранённый проект: { meta, blob } или null. */
  async function load() {
    let meta = readMeta();
    if (!meta) return null;
    let blob = null;
    if (idb && typeof Blob === 'function') {
      try {
        blob = (await idbRun(await openDb(idb), 'readonly', (st) => st.get(SOURCE_KEY))) || null;
      } catch {}
    }
    return { meta, blob };
  }

  // ——— Ф14: несколько проектов ——

  /** Список карточек реестра (без блобов). */
  function listProjects() {
    return registry();
  }

  function sourceKey(id) {
    return 'source:' + id;
  }

  async function removeBlob(id) {
    if (!idb) return;
    try {
      await idbRun(await openDb(idb), 'readwrite', (st) => st.delete(sourceKey(id)));
    } catch {}
  }

  /**
   * Сохранить проект в реестр: карточка в sc-projects, блоб — в IndexedDB под
   * source:<id> ('current' остаётся у активного проекта для совместимости).
   * Реестр держит не больше 6 записей; при отказе записи (квота) старейший
   * вытесняется по факту отказа, вместе со своим блобом.
   * @returns {Promise<'saved'|'failed'>}
   */
  async function putProject(entry, blob, note) {
    let list = [entry, ...registry().filter((p) => p.id !== entry.id)].slice(0, MAX_PROJECTS),
      saved = saveRegistry(list);
    // Квота: вытесняем старейших по факту отказа записи, вместе с их блобами
    while (!saved && list.length > 1) {
      let old = list.pop();
      await removeBlob(old.id);
      note?.('Место для проектов закончилось — старейший удалён');
      saved = saveRegistry(list);
    }
    if (!saved) return 'failed';
    if (!blobSupported(blob)) return 'saved';
    try {
      await idbRun(await openDb(idb), 'readwrite', (st) => st.put(blob, sourceKey(entry.id)));
    } catch {
      note?.('Не удалось сохранить видео проекта — монтаж восстановится после переоткрытия');
    }
    return 'saved';
  }

  /** Проект из реестра: { meta, blob } или null (записи и блоба может не быть). */
  async function getProject(id) {
    let entry = registry().find((p) => p.id === id);
    if (!entry) return null;
    let blob = null;
    if (idb && typeof Blob === 'function') {
      try {
        blob = (await idbRun(await openDb(idb), 'readonly', (st) => st.get(sourceKey(id)))) || null;
      } catch {}
    }
    return { meta: entry, blob };
  }

  async function dropProject(id) {
    saveRegistry(registry().filter((p) => p.id !== id));
    if (!idb) return;
    try {
      await idbRun(await openDb(idb), 'readwrite', (st) => st.delete(sourceKey(id)));
    } catch {}
  }

  return {
    remember,
    flush,
    forget,
    load,
    listProjects,
    putProject,
    getProject,
    dropProject,
    get disabled() {
      return disabled;
    },
  };
}
