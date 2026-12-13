import test from 'node:test';
import assert from 'node:assert/strict';
import { createSfx } from '../src/sfx.mjs';

function stubStorage(values = {}) {
  const map = new Map(Object.entries(values));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

// Стаб фабрики AudioContext: считает созданные осцилляторы и контексты
function stubAudio(log = { contexts: [], oscillators: [] }) {
  return {
    log,
    calls: 0,
    create() {
      this.calls++;
      log.contexts.push(this);
      return {
        destination: {},
        state: 'running',
        currentTime: 1.5,
        resume() {},
        createOscillator() {
          const node = {
            frequency: { value: 0 },
            connect() {
              return node;
            },
            start() {},
            stop() {},
          };
          log.oscillators.push(node);
          return node;
        },
        createGain() {
          const node = {
            gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
            connect(dest) {
              return node;
            },
          };
          return node;
        },
      };
    },
  };
}

test('sfx: по умолчанию включён, play создаёт узлы и контекст лениво', () => {
  const audio = stubAudio();
  const sfx = createSfx({ storage: stubStorage(), audio: () => audio.create() });
  assert.equal(sfx.isOn(), true);
  assert.equal(audio.log.contexts.length, 0); // контекст ещё не создан до жеста
  sfx.play('mark');
  assert.equal(audio.log.contexts.length, 1);
  assert.equal(audio.log.oscillators.length, 1);
  sfx.play('apply');
  assert.equal(audio.log.contexts.length, 1); // контекст переиспользуется
  assert.equal(audio.log.oscillators.length, 2);
});

test('sfx: выключенный тумблер — узлы и контекст не создаются', () => {
  const audio = stubAudio();
  const sfx = createSfx(
    { storage: stubStorage({ 'sc-sfx': 'off' }), audio: () => audio.create() },
  );
  assert.equal(sfx.isOn(), false);
  sfx.play('mark');
  sfx.play('export');
  assert.equal(audio.log.contexts.length, 0);
  assert.equal(audio.log.oscillators.length, 0);
});

test('sfx: повреждённое значение трактуется как «вкл»', () => {
  const audio = stubAudio();
  const sfx = createSfx(
    { storage: stubStorage({ 'sc-sfx': 'да' }), audio: () => audio.create() },
  );
  assert.equal(sfx.isOn(), true);
  sfx.play('dup');
  assert.equal(audio.log.oscillators.length, 1);
});

test('sfx: успех экспорта — двухнотный аккорд', () => {
  const audio = stubAudio();
  const sfx = createSfx({ storage: stubStorage(), audio: () => audio.create() });
  sfx.play('export');
  assert.equal(audio.log.oscillators.length, 2);
  assert.notEqual(audio.log.oscillators[0].frequency.value, audio.log.oscillators[1].frequency.value);
});

test('sfx: сбой фабрики контекста не выбрасывает исключение', () => {
  let broken = 0;
  const sfx = createSfx({
    storage: stubStorage(),
    audio: () => {
      broken++;
      throw new Error('no audio hardware');
    },
  });
  assert.doesNotThrow(() => sfx.play('mark'));
  assert.equal(broken, 1); // второй вызов снова пробует создать контекст
  assert.equal(sfx.isOn(), true);
});
