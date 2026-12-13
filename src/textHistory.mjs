// История правок текста: отдельный стек поверх remember() — снимки только
// текстовых данных (caps/words) перед правкой. Осознанное разделение сущностей
// с общим undo (#undo): история не пишет ничего в автосохранение (в пределах
// сессии), запись при возврате не удаляется. Чистый модуль без DOM.

const LIMIT = 30;

// Формат времён как в editor.js time() — «мм:сс.сс»; дублирование осознанное:
// модуль не должен тянуть редактор ради формата строки
const pad = (n) => String(n).padStart(2, '0');
const time = (t, fine = false) => {
  let u = Math.max(0, Math.round(t * 100));
  return pad(Math.floor(u / 6000)) + ':' + pad(Math.floor(u / 100) % 60) + (fine ? '.' + pad(u % 100) : '');
};

// Текстовые данные состояния — единственное, что снимает и возвращает история
export const textData = (s) => ({ caps: structuredClone(s.caps), words: structuredClone(s.words) });

/** Снимки различаются? (сравнение по содержимому caps/words) */
export const textChanged = (before, after) =>
  before.caps.length !== (after?.caps?.length ?? -1) ||
  before.words.length !== (after?.words?.length ?? -1) ||
  before.caps.some((c, i) => JSON.stringify(c) !== JSON.stringify(after.caps[i])) ||
  before.words.some((w, i) => JSON.stringify(w) !== JSON.stringify(after.words[i]));

/** Разница снимков в человекочитаемом виде — формат истории «X: что → на что». */
export function describeChange(before, after) {
  // Разница длин важнее поэлементного сравнения: удаление слова не должно
  // описываться как «правка текста» из-за сдвига индексов
  if (before.caps.length !== (after?.caps?.length ?? 0)) return `Титры: ${before.caps.length} → ${after?.caps?.length ?? 0}`;
  if (before.words.length !== (after?.words?.length ?? 0)) return `Слова: ${before.words.length} → ${after?.words?.length ?? 0}`;
  let count = Math.min(before.caps.length, after?.caps?.length ?? 0);
  for (let i = 0; i < count; i++) {
    let b = before.caps[i],
      a = after.caps[i];
    if (b.text !== a.text) return `Титр ${i + 1}: текст «${b.text.trim() || '…'}» → «${a.text.trim() || '…'}»`;
    if (b.a !== a.a) return `Титр ${i + 1}: начало ${time(b.a, true)} → ${time(a.a, true)}`;
    if (b.b !== a.b) return `Титр ${i + 1}: конец ${time(b.b, true)} → ${time(a.b, true)}`;
  }
  count = Math.min(before.words.length, after?.words?.length ?? 0);
  for (let i = 0; i < count; i++) {
    let b = before.words[i],
      a = after.words[i];
    if (b.text !== a.text) return `Слово ${i + 1}: «${b.text || '…'}» → «${a.text || '…'}»`;
    if (b.a !== a.a) return `Слово ${i + 1}: начало ${time(b.a, true)} → ${time(a.a, true)}`;
    if (b.b !== a.b) return `Слово ${i + 1}: конец ${time(b.b, true)} → ${time(a.b, true)}`;
  }
  return 'Текст изменён';
}

/**
 * @param {object} [opts]
 * @param {() => number} [opts.now] источник времени
 * @param {number} [opts.limit] максимум записей
 */
export function createTextHistory({ now = () => Date.now(), limit = LIMIT } = {}) {
  let records = [];

  /**
   * Хук в точках remember() текстовых правок: вызывается ДО изменения,
   * snapshot — снимок {caps, words} текущего состояния (textData(s)).
   * Однотипные правки подряд (набор текста по буквам) — одна запись.
   * Возвращает true, если снимок отличался и запись создана.
   */
  function onBeforeChange(label, snapshot) {
    let last = records[0];
    if (last && last.label === label) {
      last.time = now();
      return false;
    }
    records.unshift({ label, time: now(), before: snapshot });
    if (records.length > limit) records.pop();
    return true;
  }

  /** Записи, новые сверху; в каждой {label, time, before}. */
  function list() {
    return records;
  }

  /** Новый видео — история пуста. */
  function clear() {
    records = [];
  }

  return { onBeforeChange, list, clear };
}
