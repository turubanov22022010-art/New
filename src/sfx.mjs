// Звуковая обратная связь: короткие синтезированные сигналы через WebAudio,
// без аудиофайлов. Хранилище и фабрика AudioContext вводятся снаружи:
// в браузере это localStorage и () => new AudioContext(), в тестах — стабы.
// Контекст создаётся лениво при первом play() — внутри пользовательского
// жеста, как требует автоплей-политика браузеров (включая iOS).

const KEY = 'sc-sfx';

/**
 * @param {object} opts
 * @param {Storage} opts.storage localStorage-совместимое хранилище
 * @param {() => AudioContext} opts.audio фабрика AudioContext
 */
export function createSfx({ storage, audio }) {
  let ctx = null;

  // Флаг — «вкл» по умолчанию; отсутствующее и повреждённое значение трактуем как «вкл»
  function isOn() {
    try {
      return storage.getItem(KEY) !== 'off';
    } catch {
      return true;
    }
  }

  function tone(freq, dur, at) {
    let osc = ctx.createOscillator(),
      gain = ctx.createGain();
    osc.frequency.value = freq;
    osc.connect(gain).connect(ctx.destination);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.22, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.start(at);
    osc.stop(at + dur + 0.02);
  }

  /**
   * @param {'mark'|'dup'|'apply'|'export'} kind вид сигнала: щелчки на
   *   закладку/дубликат/применение фрагмента, аккорд на успех экспорта
   */
  function play(kind) {
    if (!isOn()) return;
    try {
      ctx ||= audio();
      if (ctx.state === 'suspended') ctx.resume();
      let t = ctx.currentTime + 0.001;
      if (kind === 'export') {
        // Двухнотный аккорд успеха
        tone(523.25, 0.35, t);
        tone(783.99, 0.35, t);
      } else {
        tone(kind === 'mark' ? 880 : kind === 'dup' ? 660 : 740, 0.09, t);
      }
    } catch {
      // Сбой звука не должен мешать действию: контекст пересоздадим на следующем жесте
      ctx = null;
    }
  }

  return { play, isOn };
}
