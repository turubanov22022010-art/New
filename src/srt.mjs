// Сборка субтитров SRT: чистый модуль без DOM и зависимостей.

// ЧЧ:ММ:СС,ммм от нуля; вход в секундах.
function stamp(t) {
  let ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000);
  ms %= 3600000;
  const m = Math.floor(ms / 60000);
  ms %= 60000;
  const s = Math.floor(ms / 1000);
  const tail = String(ms % 1000).padStart(3, '0');
  return (
    String(h).padStart(2, '0') +
    ':' +
    String(m).padStart(2, '0') +
    ':' +
    String(s).padStart(2, '0') +
    ',' +
    tail
  );
}

/**
 * Титры, попадающие в фрагмент [a, b] исходника, в формате SRT.
 * Время пересчитывается относительно начала клипа; строки разделены CRLF.
 * @param {Array<{a: number, b: number, text: string}>} caps
 * @param {number} a начало клипа в исходнике
 * @param {number} b конец клипа в исходнике
 * @returns {string} содержимое файла .srt (пустая строка, если титров нет)
 */
export function buildSrt(caps, a, b) {
  const rows = caps
    .filter((c) => c.text.trim() && c.b > a && c.a < b)
    .sort((x, y) => x.a - y.a)
    .map((c) => {
      const start = Math.max(c.a, a) - a,
        end = Math.min(c.b, b) - a;
      const text = c.text
        .trim()
        .split('\n')
        .slice(0, 3)
        .map((l) => l.trim())
        .join('\r\n');
      return `${stamp(start)} --> ${stamp(end)}\r\n${text}\r\n`;
    });
  return rows.map((row, i) => `${i + 1}\r\n${row}`).join('\r\n');
}
