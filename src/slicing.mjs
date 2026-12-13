// Нарезка исходника на равные отрезки для серии клипов.
// Чистая функция без побочных эффектов — покрыта tests/slicing.test.mjs.

/**
 * Равные отрезки: N = floor(D / L), остаток D - N·L отбрасывается.
 * Границы округлены до сотых — без float-хвостов вида 180.00000000001.
 * @param {number} D длительность исходника, с
 * @param {number} L длина отрезка, с
 * @returns {Array<{a: number, b: number}>} N отрезков; пустой массив, если D < L или ввод невалиден
 */
export function slice(D, L) {
  if (!(L > 0) || !(D >= L)) return [];
  const n = Math.floor(D / L);
  return Array.from({ length: n }, (_, i) => ({
    a: Math.round(i * L * 100) / 100,
    b: Math.round((i + 1) * L * 100) / 100,
  }));
}
