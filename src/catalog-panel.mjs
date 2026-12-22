import { catalogEndpoint, loadCatalog, loadLicense, previewCatalog, importCatalog } from './catalog.mjs';
import { endpoint, development } from '../catalog-config.mjs';
import { listModels } from './model-store.mjs';
import { sortCatalogEntries } from './voice-options.mjs';

export function mountCatalogPanel({onImported}) {
  const base=catalogEndpoint(endpoint,development);
  const $=id=>document.getElementById(id);
  const status=$('catalog-status'), entries=$('catalog-entries'), audio=$('catalog-preview');
  const license=$('catalog-license'), importButton=$('catalog-import'), cancel=$('catalog-cancel');
  let records=[], selected, licenseText, controller, previewURL;
  function clearPreview() {
    audio.pause(); audio.removeAttribute('src'); audio.hidden=true;
    if(previewURL) URL.revokeObjectURL(previewURL); previewURL=undefined;
  }
  function clearSelection() {
    clearPreview(); selected=undefined; licenseText=undefined;
    $('catalog-description').textContent=''; license.hidden=true;
    $('catalog-license-text').textContent=''; $('catalog-license-text').hidden=true; importButton.disabled=true;
    $('catalog-listen').disabled=true; $('catalog-terms').textContent='';
  }
  function choose() {
    clearSelection();
    selected=records.find(e=>e.id===entries.value);
    if(!selected) return;
    const e=selected;
    $('catalog-description').textContent=[e.description,...Object.values(e.attributes).filter(Boolean)].filter(Boolean).join(' / ');
    $('catalog-terms').textContent=e.terms;
    $('catalog-listen').disabled=false;
    license.hidden=false;
  }
  async function operation(work) {
    if(controller) return;
    controller=new AbortController();
    const signal=controller.signal;
    const timer=setTimeout(()=>controller?.abort(new Error('取得がタイムアウトしました。')),90000);
    cancel.hidden=false; $('catalog-load').disabled=true; entries.disabled=true; $('catalog-listen').disabled=true;
    $('catalog-show-license').disabled=true; importButton.disabled=true;
    try { await work(signal); }
    catch(e){ status.textContent=signal.aborted?'取得を中止しました。':e.message; }
    finally{
      clearTimeout(timer); controller=undefined; cancel.hidden=true; $('catalog-load').disabled=false; entries.disabled=records.length===0;
      $('catalog-listen').disabled=!selected; $('catalog-show-license').disabled=!selected; importButton.disabled=!licenseText;
    }
  }
  async function populate() {
    const models=await listModels();
    const installed=new Set(models.map(m=>m.id));
    const previous=entries.value;
    entries.replaceChildren(new Option(records.length?'話者を選択してください':'取得できる話者がありません',''));
    for(const e of records) entries.add(new Option(e.name+(installed.has(e.model.sha256)?'（取得済み）':''),e.id));
    entries.value=previous; if(entries.selectedIndex<0) entries.value='';
  }
  $('catalog-load').addEventListener('click',()=>operation(async signal=>{
    status.textContent='カタログを取得しています…'; clearSelection();
    records=sortCatalogEntries(await loadCatalog(base,{signal}));
    await populate(); entries.value=''; status.textContent=records.length+'声';
  }));
  entries.addEventListener('change',choose);
  $('catalog-listen').addEventListener('click',()=>operation(async signal=>{
    clearPreview(); status.textContent='試聴音声を取得しています…';
    const bytes=await previewCatalog(base,selected,{signal});
    previewURL=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'})); audio.src=previewURL; audio.hidden=false;
    status.textContent='試聴できます。';
    // Safari may require a second direct gesture; native controls remain visible.
    audio.play().catch(()=>{});
  }));
  $('catalog-show-license').addEventListener('click',()=>operation(async signal=>{
    status.textContent='ライセンスと出典を確認しています…';
    licenseText=await loadLicense(base,selected,{signal});
    $('catalog-license-text').textContent=licenseText+'\n\n'+JSON.stringify(selected.provenance,null,2);
    $('catalog-license-text').hidden=false;
    status.textContent='利用案内とライセンスを確認して取得してください。';
  }));
  importButton.addEventListener('click',()=>operation(async signal=>{
    status.textContent='モデルを取得・検証しています…';
    clearPreview();
    await importCatalog(base,selected,licenseText,{signal});
    await onImported();
    await populate();
    status.textContent='話者を取り込みました。発話設定から選択できます。';
  }));
  cancel.addEventListener('click',()=>controller?.abort());
  window.addEventListener('pagehide',()=>{controller?.abort();clearPreview();});
  clearSelection();
}
