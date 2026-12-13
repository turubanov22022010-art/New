const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root='https://appassets.androidplatform.net';
const policy=fs.readFileSync('src/EditorActivity.java','utf8').match(/POLICY = "([^"]+)"/)[1];
const formats={'.js':'text/javascript','.css':'text/css','.html':'text/html','.woff2':'font/woff2','.gz':'application/gzip','.mp4':'video/mp4','.svg':'image/svg+xml'};
async function intercept(route){
  const url=new URL(route.request().url());
  if(url.origin!==root) throw Error('Unexpected request: '+url.origin);
  const filePath='check/assets/'+path.basename(url.pathname);
  const headers=url.pathname==='/index.html'?{'Content-Security-Policy':policy}:{};
  return route.fulfill({path:filePath,headers,contentType:formats[path.extname(filePath)]});
}
function connectPort(){
  const ports=new MessageChannel();
  const parts=[];
  let total=0,count=0;
  ports.port1.onmessage=async({data})=>{
    const head=data.match(/^(?:mp4|share):([1-9][0-9]*)(?::(.+))?$/);
    if(head){
      total=Number(head[1]);
      window.channelInfo={kind:head[0].split(':')[0],name:head[2]||''};
    }
    else {
      const bytes=Uint8Array.from(atob(data),u=>u.charCodeAt(0));
      parts.push(bytes);count+=bytes.length;
      if(count===total){
        const blob=new Blob(parts);
        const reader=new FileReader();
        reader.onload=()=>{
          const info={total,chunks:parts.length,base64:reader.result.split(',')[1],kind:window.channelInfo?.kind,name:window.channelInfo?.name||''};
          if(window.channelInfo?.kind==='share'){window.shareResult=info;ports.port1.postMessage('shared')}
          else{window.fileResult=info;ports.port1.postMessage('saved')}
        };
        reader.readAsDataURL(blob);
        return;
      }
    }
    ports.port1.postMessage(String(count));
  };
  window.postMessage('streamcut-v1',location.origin,[ports.port2]);
}
async function run(){
  const browser=await chromium.launch({channel:'chromium',args:['--no-sandbox']});
  const context=await browser.newContext({isMobile:true,hasTouch:true,viewport:{width:384,height:800},recordVideo:{dir:'check',size:{width:384,height:800}}});
  const page=await context.newPage();
  const tap=q=>page.tap(q);
  page.on('console',msg=>{if(msg.type()==='error')console.log(msg.text().slice(0,200))});
  page.on('pageerror',console.error);
  try {
    await context.route('**/*',intercept);
    await page.goto(root+'/index.html');
    await page.evaluate(connectPort);
    await page.waitForSelector('#export:enabled');
    console.log('Editor ready',await page.innerText('#filename'));
    await page.screenshot({path:'check/before.png'});
    await tap('#import');
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),tap('#pick')]);
    await picker.setFiles('../speech.mp4');
    await page.waitForSelector('dialog',{state:'hidden'});
    // Импорт завершается асинхронно — ждём фактического имени, а не закрытия диалога
    await page.waitForFunction(()=>document.querySelector('#filename').textContent.trim()==='speech.mp4',null,{timeout:60000});
    await tap('#length'); // панель «Моменты» → редактор фрагмента с полями #a/#b
    await page.fill('#a','2.25');await page.locator('#a').blur();
    await page.fill('#b','10.25');await page.locator('#b').blur();
    await tap('#done');
    await tap('[data-panel=text]');
    await tap('#speech');await tap('#startSpeech');
    await page.waitForFunction(()=>!document.querySelector('dialog').open||document.querySelector('#speechError'),null,{timeout:100000});
    // Фикстура — синтетическая речь espeak-ng. Конвейер локального распознавания
    // (загрузка модели, декодирование аудио, честное сообщение о пустом
    // результате) проверяется им: либо слова попали в чипы, либо приложение
    // показало честное «Слова не распознаны» (#speechError). Точную транскрипцию
    // даёт только ручная проверка с настоящей записью.
    const words=await page.locator('#wordChips button').allTextContents();
    if(words.length) console.log('Vosk:',JSON.stringify(words));
    else {
      await page.waitForSelector('#speechError',{state:'visible',timeout:10000});
      console.log('Vosk (синтетическая фикстура):',await page.innerText('#speechError'));
      await tap('#close');
    }
    await page.waitForSelector('dialog',{state:'hidden'});
    await tap('#done');await tap('#export');await tap('#makeMp4');
    await page.waitForSelector('#make:enabled',{timeout:100000}); // inspect(): дорожки проверены
    await tap('#make');
    await page.waitForSelector('#download',{timeout:100000});
    await tap('#download');
    await page.waitForFunction(()=>window.fileResult);
    const {total,chunks,base64,kind,name}=await page.evaluate(()=>window.fileResult);
    const data=Buffer.from(base64,'base64');
    assert.equal(data.length,total);assert.equal(data.toString('ascii',4,8),'ftyp');
    assert.equal(kind,'mp4');
    // Шаг 6: имя скачивания уходит в мост и становится именем файла в MediaStore
    // (одиночный экспорт — StreamCut-<ts>.mp4; серия несёт свои part-имена)
    assert.match(name,/^StreamCut-\d+\.mp4$/);
    fs.writeFileSync('check/test-export.mp4',data);
    console.log('MP4 channel byte count',total,'chunks',chunks,'name',name,await page.innerText('#manual'));
    // Шаг 8: share-канал — тот же перенос, на яве выпуск через ACTION_SEND
    await tap('#share');
    await page.waitForFunction(()=>window.shareResult);
    const shared=await page.evaluate(()=>window.shareResult);
    assert.equal(shared.total,total);assert.equal(shared.kind,'share');
    assert.equal(shared.base64,base64,'share передаёт тот же клип байт в байт');
    console.log('Share channel OK,',shared.chunks,'chunks',await page.innerText('#manual'));
    await page.screenshot({path:'check/after.png'});
  } catch(error){console.error(error);console.log((await page.innerText('body')).slice(-600));await page.screenshot({path:'check/fail.png'});process.exitCode=1}
  finally{await context.close();await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
