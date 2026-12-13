// Only the local main document receives the transferred Android channel.
(() => {
  'use strict';
  let port, file, active = false;
  const chunkSize = 192 * 1024;
  const origin = location.origin;
  addEventListener('message', event => {
    if (event.data !== 'streamcut-v1' || event.ports.length !== 1 || port) return;
    port = event.ports[0];
    port.onmessage = receive;
    // Шаг 8: редактор спрашивает наличие моста, чтобы не прятать «Поделиться»
    window.__scBridge = true;
  });

  // Имя клипа для MediaStore:mp4:<size>:<имя>. Сторожится и на яве — здесь
  // только чтобы не звать мост с заведомо мусором.
  const safeName = (name) =>
    /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,78}\.mp4$/u.test(name || '') ? name : '';

  function status(message) {
    const label = document.getElementById('manual');
    if (label) label.textContent = message;
  }

  function finish(message) {
    status(message);
    file = null;
    active = false;
  }

  async function sendChunk(offset) {
    const bytes = file.slice(offset, offset + chunkSize);
    const reader = new FileReader();
    reader.onerror = () => port.postMessage('abort');
    reader.onload = () => port.postMessage(reader.result.split(',')[1]);
    reader.readAsDataURL(bytes);
  }

  function receive({data}) {
    if (!active) return;
    if (data === 'saved') return finish('MP4 сохранён в папку «Загрузки».');
    if (data === 'shared')
      return finish('MP4 передан в приложение. Публикация — за вами.');
    if (data === 'failed') return finish('Не удалось записать MP4. Проверьте свободное место и повторите.');
    const offset = Number(data);
    status(`${shareMode ? 'Передача' : 'Сохранение'} MP4 · ${Math.floor(offset * 100 / file.size)} %`);
    sendChunk(offset).catch(() => port.postMessage('abort'));
  }

  let shareMode = false;
  async function transfer(url, kind, name) {
    active = true;
    shareMode = kind === 'share';
    status(shareMode ? 'Передача MP4…' : 'Сохранение MP4…');
    try {
      const response = await fetch(url);
      file = await response.blob();
      if (!response.ok || file.type !== 'video/mp4' || !file.size) throw Error('Invalid clip');
      const safe = safeName(name);
      port.postMessage(`${shareMode ? 'share' : 'mp4'}:${file.size}${safe ? ':' + safe : ''}`);
    } catch (error) {
      console.error(error);
      finish('Не удалось открыть MP4 для сохранения. Повторите экспорт.');
    }
  }

  // a#download — клик по ссылке в «Клип готов»; a[data-autosave] — программные
  // клики серии (isTrusted false — тот же мост, но с именем файла серии)
  document.addEventListener('click', event => {
    const link = event.target.closest('a#download, a[data-autosave]');
    if (!link) return;
    const programmatic = !event.isTrusted && link.dataset.autosave === '1';
    if (event.isTrusted || programmatic) event.preventDefault();
    else return;
    if (active || !link.href.startsWith(`blob:${origin}/`)) return;
    if (!port) return status('Сохранение недоступно. Обновите Android System WebView и перезапустите приложение.');
    transfer(link.href, 'mp4', link.download);
  }, true);

  // Шаг 8 «Готово к TikTok»: в оболочке navigator.share нет — файл уходит в
  // нативную часть (share:<size>[:<имя>]) и открывается системный ACTION_SEND.
  // Публикацию подтверждает пользователь, ничего не отправляется само.
  document.addEventListener('click', event => {
    const button = event.target.closest('button#share');
    if (!button || navigator.share || !port) return;
    event.preventDefault();
    if (active || !button.dataset.src?.startsWith(`blob:${origin}/`)) return;
    transfer(button.dataset.src, 'share');
  }, true);
})();
