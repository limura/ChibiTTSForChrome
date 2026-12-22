import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseCatalog,catalogEndpoint,verifiedAsset,previewCatalog,loadCatalog} from '../src/catalog.mjs';

const source=process.env.CHIBI_CATALOG_FIXTURE;
const data=source ? JSON.parse(await readFile(join(source,'catalog.json'),'utf8')) : undefined;
const base=catalogEndpoint('http://127.0.0.1/catalog.json',true);
const fixtureFetch=async url=>new Response(await readFile(join(source,new URL(url).pathname)),{status:200});
test('real catalog; reject unsupported and tampered entries',{skip:!source},async()=>{
 const entries=parseCatalog(data); assert.ok(entries.length>=3);
 const e=entries[0]; const bytes=await previewCatalog(base,e,{fetcher:fixtureFetch}); assert.equal(bytes.byteLength,e.preview.bytes);
 const bad=structuredClone(data);
 bad.voices[0].engines['chibi-tts'].model.url='../evil.gguf';
 assert.equal(parseCatalog(bad).length,entries.length-1);
 bad.voices[1].engines['chibi-tts'].model.voiceID='mio';assert.equal(parseCatalog(bad).length,entries.length-2);
 bad.voices[2].engines['chibi-tts'].minimumRuntime='99.0.0';bad.voices[2].engines['chibi-tts'].model.minimumRuntime='99.0.0';assert.equal(parseCatalog(bad).length,entries.length-3);
 assert.throws(()=>catalogEndpoint('https://example.com/catalog.json'));
 assert.throws(()=>catalogEndpoint('http://8.8.8.8/catalog.json',true));
 await assert.rejects(verifiedAsset(base,e.model,{fetcher:async()=>new Response(new Uint8Array(e.model.bytes))}),/SHA-256/);
 await assert.rejects(verifiedAsset(base,e.model,{fetcher:async()=>new Response(new Uint8Array(e.model.bytes+1))}));
});
const extensionRoot=process.env.CATALOG_EXTENSION_ROOT;
test('actual Chrome extension catalog import, verification, idempotence and recovery',{
 skip:!extensionRoot||!source,timeout:120000
},async()=>{
 process.env.PLAYWRIGHT_BROWSERS_PATH??=fileURLToPath(new URL('../node_modules/.cache/playwright',import.meta.url));
 const {chromium}=await import('playwright');
 const profile=await mkdtemp(join(fileURLToPath(new URL('../node_modules/.cache',import.meta.url)),'catalog-profile-'));
 let context;
 try{
  context=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,args:[`--disable-extensions-except=${extensionRoot}`,`--load-extension=${extensionRoot}`]});
  const sw=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const origin='chrome-extension://'+new URL(sw.url()).host;
  const page=await context.newPage(); await page.goto(origin+'/chibi/index.html');
  const target=parseCatalog(data)[0];
  const resolve=()=>page.evaluate(async id=>{const {resolveVoice}=await import('./src/resolve-voice.mjs');return resolveVoice(id)},target.model.sha256+':2');
  await assert.rejects(resolve());
  assert.equal(await page.locator('#catalog-entries').isDisabled(),true);
  assert.equal(await page.locator('#catalog-website').getAttribute('href'),'https://limura.github.io/NovelSpeaker-VoiceCatalog/?engine=chibi-tts');
  assert.equal(await page.locator('#catalog-website').getAttribute('target'),'_blank');
  assert.match(await page.locator('#catalog-website').getAttribute('rel'),/noopener/);
  assert.equal(await page.locator('#catalog-website').textContent(),'音声カタログをWebページで聴き比べる(別タブ)');
  const managerURL=page.url();
  const [catalogTab]=await Promise.all([context.waitForEvent('page'),page.locator('#catalog-website').click()]);
  await catalogTab.waitForURL('https://limura.github.io/NovelSpeaker-VoiceCatalog/?engine=chibi-tts');
  assert.equal(page.url(),managerURL);await catalogTab.close();


  assert.equal(await page.locator('#catalog-entries option').textContent(),'カタログを取得する必要があります');

  await page.locator('#catalog-load').click();
  await page.waitForFunction(expected=>document.querySelectorAll('#catalog-entries option').length===expected,parseCatalog(data).length+1);
  const names=await page.locator('#catalog-entries option').evaluateAll(nodes=>nodes.slice(1).map(o=>o.textContent));
  assert.deepEqual(names,[...names].sort(new Intl.Collator('ja',{numeric:true,sensitivity:'base'}).compare));

  await page.locator('#catalog-entries').selectOption(target.id);
  await page.locator('#catalog-listen').click();
  await page.waitForFunction(()=>!document.querySelector('#catalog-preview').hidden);
  await page.locator('#catalog-preview').evaluate(a=>a.pause());
  await page.locator('#catalog-show-license').click();
  await page.waitForFunction(()=>!document.querySelector('#catalog-import').disabled);
  assert.match(await page.locator('#catalog-license-text').textContent(),/Apache License/);
  await page.locator('#catalog-import').click();
  await page.waitForFunction(()=>document.querySelector('#catalog-status').textContent.includes('取り込みました'),{},{timeout:90000});
  const models=()=>page.evaluate(async()=>{const {listModels}=await import('./src/model-store.mjs');return listModels()});
  let m=await models();assert.equal(m.length,1);assert.equal(m[0].voices.filter(v=>!v.hidden).length,1);assert.equal(m[0].voices.find(v=>!v.hidden).displayName,target.name);
  const voice=m[0].voices.find(v=>!v.hidden);assert.equal(voice.originalName,target.model.voiceID);
  // The actual extension options page must load the imported speaker label module
  // from the final unpacked distribution, not the source checkout.
  const options=await context.newPage();await options.goto(origin+'/options.html');
  await options.waitForFunction(id=>Array.from(document.querySelectorAll('#chibiVoice option')).some(o=>o.value===id),voice.id);
  assert.equal(await options.locator('#chibiVoice option').evaluateAll((nodes,id)=>nodes.find(o=>o.value===id).textContent,voice.id),target.name);
  assert.equal(await options.evaluate(()=>{
    const sample=document.querySelector('#testText').parentElement;
    const test=document.querySelector('#voiceSelectorTest').parentElement;
    const next=document.querySelector('#isScrollEnabled,#isStopIfNewSpeech').closest('div');
    return sample.nextElementSibling===test &&
      test.nextElementSibling?.tagName==='HR' &&
      test.nextElementSibling.nextElementSibling===next;
  }),true);

  await options.close();

  const resolved=await page.evaluate(async id=>{const {resolveVoice}=await import('./src/resolve-voice.mjs');return resolveVoice(id)},voice.id);
  assert.equal(resolved.modelId,target.model.sha256);
  await page.locator('#voice').selectOption(voice.id);await page.locator('#speak').click();
  await page.waitForFunction(()=>['再生中','再生完了'].includes(document.querySelector('#status').textContent),{},{timeout:30000});
  await page.locator('#stop').click();
  await page.locator('#catalog-import').click();
  await page.waitForFunction(()=>document.querySelector('#catalog-status').textContent.includes('取り込みました'),{},{timeout:90000});
  assert.equal((await models()).length,1);
  await page.reload();await page.waitForFunction(()=>document.querySelector('#voice').options.length===4);
  // An explicit manual import of the same bytes exposes the original speakers.
  await page.locator('#model-file').setInputFiles(join(source,target.model.url));
  await page.waitForFunction(()=>document.querySelector('#model-status').textContent.includes('取り込みました'));
  m=await models();assert.equal(m.length,1);assert.equal(m[0].voices.filter(v=>!v.hidden).length,m[0].voices.length);
 }finally{await context?.close();await rm(profile,{recursive:true,force:true});}
});

test('catalog endpoint validation and oversized asset rejection',async()=>{
 assert.equal(catalogEndpoint().protocol,'https:');
 assert.throws(()=>catalogEndpoint('https://example.com/catalog.json'));
 assert.throws(()=>catalogEndpoint('http://8.8.8.8/catalog.json',true));
 assert.throws(()=>catalogEndpoint('http://127.0.0.1/catalog.json?redirect=1',true));
 await assert.rejects(verifiedAsset(catalogEndpoint('http://127.0.0.1/prefix/catalog.json',true),{url:'../escape',bytes:2,sha256:'0'.repeat(64)},{fetcher:async()=>{throw new Error('unexpected fetch')}}));
 await assert.rejects(verifiedAsset(base,{url:'model.gguf',bytes:2,sha256:'0'.repeat(64)},{fetcher:async()=>new Response(new Uint8Array(3))}));
 assert.deepEqual(parseCatalog({schemaVersion:1,publicationStatus:'published',voices:[]}),[]);
 assert.throws(()=>parseCatalog({schemaVersion:2,publicationStatus:'published',voices:[]}));
});
