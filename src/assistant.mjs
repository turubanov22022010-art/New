import { transcribe, audioBlocks, speechMessage } from './speech.mjs';
import {
  gatewayBase,
  GatewayIssue,
  QuotaIssue,
  probe,
  audioVolume,
  transcribeRemote,
  planSearch,
  search,
} from './gateway.mjs';

const $ = (id) => document.getElementById(id);
const on = (id, fn) => ($(id).onclick = fn);
const text = (id, value) => ($(id).textContent = value);
const number = (n) => n.toLocaleString('ru-RU');
const labels = {
  test: 'Проверка связи',
  search: 'Поиск по речи',
  audio: 'Распознавание RU',
  local: 'Vosk · На устройстве',
};

export function installAssistant({ dialog, close, time, current, read, begin, finish, applyWords, choose }) {
  const options = { base: '', chat: '', audio: 'whisper-1' };
  const range = ({ a, b }) => `${time(a, true)} — ${time(b, true)}`;
  const modal = $('modal');
  let active;
  function cancel() {
    active?.abort();
    if ($('access')) $('access').value = '';
    $('preview')?.pause();
  }
  addEventListener('pagehide', cancel);
  modal.addEventListener('close', () => {
    if (modal.open) return;
    cancel();
    if ($('consent') || $('preview')) $('body').replaceChildren();
  });

  function method(speech) {
    $('volume').hidden = speech;
    $('meaning').hidden = !speech;
    for (const [id, selected] of [
      ['bySpeech', speech],
      ['byVolume', !speech],
    ]) {
      $(id).classList.toggle('active', selected);
      $(id).setAttribute('aria-pressed', String(selected));
    }
  }
  on('byVolume', () => method(false));
  on('bySpeech', () => method(true));
  on('settings', () => setup({ kind: 'test' }));
  on('findSpeech', () => setup({ kind: 'search' }));
  on('fullSpeech', () => promptSpeech(true));
  on('speech', () => promptSpeech(false));

  function refresh() {
    const { state, duration } = current();
    const ready = state.fullTranscript && state.words.some((w) => w.text.trim());
    $('findSpeech').disabled = !ready;
    $('ranked').replaceChildren();
    text(
      'coverage',
      ready
        ? `Весь стрим · ${time(duration)} · слов: ${number(state.words.length)}. Для поиска шлюзу нужен только текст с метками времени.`
        : `Распознайте всю запись (${time(duration)}), даже если выбран короткий клип. Это можно сделать локально, без отправки звука.`,
    );
  }

  function promptSpeech(full) {
    const { state, duration } = current();
    const selection = full ? { a: 0, b: duration } : { a: state.a, b: state.b };
    const replace = state.words.length ? 'Заменит все автосубтитры и их правки. ' : '';
    dialog(
      full ? 'Весь стрим' : 'Автосубтитры',
      `
      <div class="row speechRange"><i>AudioWaveform</i>${range(selection)}</div>
      <p>${replace}Ручные титры сохранятся. Слова и время можно править во вкладке «Текст».</p>
      <button id="startSpeech" class="wide primary">Распознать на устройстве</button>
      <p class="muted">Vosk · Русский · При первом запуске требуется около 52 МБ ресурсов. Ничего не отправляется.</p>
      <div class="divider"></div><button id="remoteSpeech" class="wide soft">Модель через шлюз</button>
      <p class="muted">Для моделей с метками слов. Настройка и согласие на отправку аудио — на следующих шагах.</p>`,
    );
    on('startSpeech', () => run({ kind: 'local', ...selection, full }));
    on('remoteSpeech', () => setup({ kind: 'audio', ...selection, full }));
  }

  function setup(job) {
    const audio = job.kind === 'audio';
    const field = audio ? 'audio' : 'chat';
    dialog(
      'OpenAI-совместимый шлюз',
      `
      <p>${labels[job.kind]} · Используйте только доверенный сервис с CORS.</p>
      <label for="base">Базовый адрес HTTPS</label>
      <input id="base" type="url" autocomplete="off" spellcheck="false" placeholder="https://…/v1" maxlength="512">
      <p class="muted">Добавим ${audio ? '/audio/transcriptions' : '/chat/completions'}. Не вписывайте ключ в адрес.</p>
      <label for="model">${audio ? 'Модель речи · русский' : 'Чат-модель'}</label>
      <input id="model" autocomplete="off" spellcheck="false" maxlength="150" placeholder="ID модели у вашего провайдера">
      <p class="muted">${audio ? 'Нужны verbose_json и words со временем каждого слова.' : 'Для поиска нужен ответ JSON. Проверка связи проверяет только чат.'}</p>
      <p role="alert" class="error" id="validation"></p>
      <button class="primary wide" id="nextStep">Далее · без отправки</button>
      ${job.kind === 'search' ? '<button id="checkFirst" class="soft wide">Проверить подключение</button>' : ''}`,
    );
    $('base').value = options.base;
    $('model').value = options[field];
    function next(action) {
      try {
        options.base = gatewayBase($('base').value.trim());
      } catch (error) {
        text('validation', error.message);
        $('base').focus();
        return;
      }
      const model = $('model').value.trim();
      if (!model || /\s/.test(model)) {
        text('validation', 'Введите ID модели без пробелов.');
        $('model').focus();
        return;
      }
      options[field] = model;
      consent({ ...action, model, base: options.base });
    }
    on('nextStep', () => next(job));
    if ($('checkFirst')) on('checkFirst', () => next({ kind: 'test' }));
  }

  function describeTransfer(job) {
    if (job.kind === 'audio') {
      const { count, bytes } = audioVolume(job.b - job.a);
      return `${job.full ? 'Весь стрим' : 'Фрагмент'} ${range(job)}. Звук WAV, моно 16 кГц, до ${number(bytes)} байт, запросов: до ${count}. Без видео и титров.`;
    }
    if (job.kind === 'test') return 'Один запрос с текстом «Ответь OK». Без материалов стрима.';
    const bytes = job.batches.reduce((n, b) => n + new TextEncoder().encode(b.body).length, 0);
    return `Вся распознанная речь (${number(job.words)} слов) с правками и временем + инструкция модели. ${number(bytes)} байт JSON, запросов: ${job.batches.length}. Без звука, видео и ручных титров.`;
  }

  function consent(job) {
    if (job.kind === 'search') {
      const words = current().state.words.filter((w) => w.text.trim());
      job = { ...job, batches: planSearch(words, job.model), words: words.length };
    }
    dialog(
      labels[job.kind],
      `
      <div id="consent"><p id="destination" dir="ltr"></p><p id="scope"></p>
      <p>Шлюз получит ключ и указанные данные. Возможна плата за каждый запрос по тарифу провайдера. Отмена не отзывает уже отправленное.</p>
      <label for="access">Ключ на одну операцию</label>
      <input id="access" type="password" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="2048">
      <p class="muted">StreamCut не сохраняет ключ. Не соглашайтесь на сохранение в браузере.</p>
      <p id="validation" class="error" role="alert"></p>
      <button id="send" class="wide primary"></button><button id="back" class="wide soft">Изменить настройки</button></div>`,
    );
    text('destination', `${job.base} · ${job.model}`);
    text('scope', describeTransfer(job));
    text(
      'send',
      `Разрешаю отправить ${job.kind === 'audio' ? 'аудио' : job.kind === 'test' ? 'тест' : 'текст'}`,
    );
    on('back', () => {
      cancel();
      setup(job);
    });
    on('send', () => {
      const key = $('access').value.trim();
      if (!/^[!-~]+$/.test(key)) {
        text('validation', 'Введите ключ без пробелов.');
        $('access').focus();
        return;
      }
      $('access').value = '';
      run(job, key);
    });
    modal.scrollTop = 0;
  }

  function progress(label, part, snippet = '') {
    text('progressLabel', label);
    text('snippet', snippet);
    if (part !== undefined) $('asrProgress').value = part;
  }
  async function perform(job, config) {
    const { kind, a, b, model } = job;
    if (kind === 'test') return probe(config, model);
    if (kind === 'search') return search(config, job.batches, progress);
    const input = read(current().source);
    if (kind === 'local') return transcribe(input, a, b, config.signal, progress);
    return transcribeRemote(config, audioBlocks(input, a, b, config.signal), a, b, model, progress);
  }
  function complete(job, result) {
    if (job.kind === 'test') {
      dialog(
        'Чат отвечает',
        '<p>Получен ответ модели. Метки слов и качество поиска этим тестом не проверяются.</p><button class="primary wide" id="ok">Готово</button>',
      );
      on('ok', close);
      return;
    }
    if (job.kind === 'search') {
      modal.close();
      showRanked(result);
      return;
    }
    if (!result.length)
      throw new GatewayIssue(
        'Слова не распознаны. Проверьте, что на дорожке есть русская речь. Титры не изменены.',
      );
    applyWords(result, job);
    modal.close();
    if (job.full) $('findSpeech').focus({ preventScroll: true });
  }
  function failure(job, error) {
    dialog(
      labels[job.kind],
      '<p class="error" role="alert" id="speechError"></p><button class="wide soft" id="retrySpeech"></button>',
    );
    const message = error instanceof GatewayIssue ? error.message : speechMessage(error);
    text('speechError', message);
    const local = job.kind === 'local';
    text('retrySpeech', local ? 'К распознаванию' : 'К настройкам');
    on('retrySpeech', () => (local ? promptSpeech(job.full) : setup(job)));
    if (error instanceof QuotaIssue) {
      const target = $('speechError');
      const until = Date.now() + 1000 * error.delay;
      function countdown() {
        if (!target.isConnected || !modal.open) return;
        const seconds = Math.ceil((until - Date.now()) / 1000);
        $('retrySpeech').disabled = seconds > 0;
        target.textContent = message + (seconds > 0 ? ` Повторите через ${seconds} с.` : ' Можно повторить.');
        if (seconds > 0) setTimeout(countdown, 1000);
      }
      countdown();
    }
  }
  async function run(job, key) {
    const id = current().id;
    const controller = new AbortController();
    active = controller;
    begin(cancel);
    dialog(
      labels[job.kind],
      `<p id="progressLabel" role="status">Подготовка…</p>
      <progress id="asrProgress" max="1"></progress><p id="snippet"></p>
      <p class="muted">Не закрывайте редактор до завершения.</p>
      <button id="cancelSpeech" class="soft wide">Отменить</button>`,
    );
    on('cancelSpeech', close);
    try {
      const result = await perform(job, { base: job.base, key, signal: controller.signal });
      if (!controller.signal.aborted && id === current().id) complete(job, result);
    } catch (error) {
      if (!controller.signal.aborted) failure(job, error);
    } finally {
      active = undefined;
      finish();
      if (controller.signal.aborted) close();
    }
  }

  function preview(item) {
    dialog(
      'Предпросмотр исходника',
      `<video id="preview" playsinline></video>
      <p id="previewRange"></p><button class="wide soft" id="again">Пауза</button>
      <button class="wide primary" id="accept">Выбрать для обрезки</button>`,
    );
    text('previewRange', range(item));
    const player = $('preview');
    player.src = current().url;
    function tick() {
      if (player.paused) return;
      if (!modal.open || !player.isConnected || player.currentTime >= item.b) player.pause();
      else requestAnimationFrame(tick);
    }
    function play() {
      if (player.currentTime < item.a || player.currentTime >= item.b - 0.015) player.currentTime = item.a;
      player.play().catch(() => {
        if (player.isConnected) text('again', 'Воспроизвести');
      });
    }
    player.onplay = () => {
      if (player.isConnected) {
        text('again', 'Пауза');
        tick();
      }
    };
    player.onpause = () => {
      if (player.isConnected) text('again', 'Смотреть');
    };
    player.onerror = () => {
      if (player.isConnected) text('previewRange', 'Не удаётся открыть видео. Проверьте исходник.');
    };
    on('again', () => (player.paused ? play() : player.pause()));
    on('accept', () => {
      player.pause();
      close();
      choose(item);
    });
    play();
  }
  function card(item) {
    const el = document.createElement('article');
    el.innerHTML = `<div class="row"><strong></strong><span class="push"></span></div><p></p>
      <div class="row"><button class="watch soft">Смотреть</button><button class="use primary">Выбрать</button></div>`;
    el.querySelector('strong').textContent = `${item.score} / 100`;
    el.querySelector('span').textContent = range(item);
    el.querySelector('p').textContent = item.reason;
    el.querySelector('.watch').onclick = () => preview(item);
    el.querySelector('.use').onclick = () => choose(item);
    return el;
  }
  function showRanked(items) {
    const root = $('ranked');
    const note = document.createElement('p');
    note.textContent = items.length
      ? `По оценке модели · ${items.length}`
      : 'Модель не выделила моментов. Попробуйте другую модель или поиск по громкости.';
    root.replaceChildren(note, ...items.map(card));
    const panel = root.closest('.tools');
    const heading = panel.querySelector('.heading');
    panel.scrollTop += note.getBoundingClientRect().top - heading.getBoundingClientRect().bottom - 8;
  }
  return { refresh, reset: () => method(false) };
}
