import { importModel } from './src/import-model.mjs';
import { deleteModel, listModels, updateVoice } from './src/model-store.mjs';
import { mountCatalogPanel } from './src/catalog-panel.mjs';
import { voiceOptions, compareVoiceNames } from './src/voice-options.mjs';
import { send } from './transport.mjs';

const status = document.querySelector('#status');
const modelStatus = document.querySelector('#model-status');
const fileInput = document.querySelector('#model-file');
const list = document.querySelector('#models');
const voices = document.querySelector('#voice');
const states = {
  idle: '待機中',
  synthesizing: '音声を合成中',
  playing: '再生中',
  ended: '再生完了',
  stopped: '停止しました',
};
const selectionKey = 'chibi-selected-voice';
let managedRender = 0;
let revision = 0;
let timer;

async function updatePlayback(type, request, fields) {
  try {
    const response = await send(type, fields);
    if (request !== revision) return;
    status.textContent = response.error ?? states[response.state];
    if (response.state === 'synthesizing' || response.state === 'playing') {
      timer = setTimeout(() => updatePlayback('status', request), 100);
    }
  } catch (error) {
    if (request === revision) status.textContent = error.message;
  }
}

function playback(type, fields) {
  clearTimeout(timer);
  return updatePlayback(type, ++revision, fields);
}

function element(tag, text, attributes = {}) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

async function changeModel(operation, message) {
  try {
    await operation();
    await renderModels();
    modelStatus.textContent = message;
  } catch (error) {
    modelStatus.textContent = error.message;
  }
}

function voiceControls(model, voice, index) {
  const group = element('fieldset', undefined, { 'data-voice-id': voice.id });
  const name = element('input', undefined, {
    type: 'text', value: voice.displayName, maxlength: '128', 'aria-label': '表示名', 'data-control': 'name',
  });
  const rename = element('button', '名前を保存', { type: 'button', 'data-control': 'rename' });
  rename.addEventListener('click', () => changeModel(
    () => updateVoice(model.id, index, { displayName: name.value }), '表示名を保存しました。',
  ));
  const visibility = element('button', voice.hidden ? '表示する' : '非表示にする', { type: 'button', 'data-control': 'visibility' });
  visibility.addEventListener('click', () => changeModel(
    () => updateVoice(model.id, index, { hidden: !voice.hidden }),
    voice.hidden ? '話者を再表示しました。' : '話者を非表示にしました。',
  ));
  const preview = element('button', '試聴', { type: 'button', 'data-control': 'preview' });
  preview.addEventListener('click', () => playback('speak', {
    modelId: model.id, voice: index, text: document.querySelector('#text').value,
  }));
  const controls = element('div', undefined, { class: 'controls' });
  controls.append(rename, visibility, preview);
  group.append(
    element('legend', `${voice.displayName}${voice.hidden ? '（非表示）' : ''}`),
    name,
    element('div', `元の話者名：${voice.originalName}`, { class: 'hint' }),
    controls,
  );
  return group;
}

async function renderModels() {
  const request = ++managedRender;
  const models = await listModels();
  if (request !== managedRender) return;
  const selected = localStorage.getItem(selectionKey) ?? 'mio';
  voices.replaceChildren(new Option('話者を選択してください', ''), ...voiceOptions(models).map(({id,label}) => {
    const option = new Option(label,id);
    const [modelId,index] = id.split(':');
    if (index !== undefined) { option.dataset.modelId=modelId; option.dataset.index=index; }
    return option;
  }));
  const openIDs = new Set([...list.querySelectorAll('.model-toggle[open]')].map(details => details.parentElement.dataset.modelId));
  const active = document.activeElement;
  const focusedModel = active?.closest('[data-model-id]')?.dataset.modelId;
  const focusedVoice = active?.closest('[data-voice-id]')?.dataset.voiceId;
  const focusedControl = active?.dataset.control;
  const rowInfo = model => {
    const included = model.voices.filter(v => !v.catalogExcluded);
    const originalCatalogName = included.length === 1 && Boolean(model.catalog) &&
      included[0].originalName === model.catalog.voiceID &&
      included[0].displayName === (model.catalog.name ?? model.fileName);
    return {model, included, originalCatalogName, title: included.length === 1 ? included[0].displayName : model.fileName};
  };
  const rows = models.map(rowInfo).sort((a,b) =>
    Number(a.originalCatalogName) - Number(b.originalCatalogName) ||
    compareVoiceNames(a.title,b.title) || a.model.id.localeCompare(b.model.id));
  list.replaceChildren();
  const duplicateNames = new Map();
  for (const row of rows) duplicateNames.set(row.title, (duplicateNames.get(row.title) ?? 0) + 1);
  for (const {model,included,title} of rows) {
    const card = element('article', undefined, { 'data-model-id': model.id });
    const toggle = element('details', undefined, { class: 'model-toggle' });
    const label = `${title}${duplicateNames.get(title) > 1 ? ' [' + model.id.slice(0,8) + ']' : ''}`;
    const summary = element('summary');
    const size = (model.byteSize / 1024 / 1024).toFixed(2);
    const hiddenCount = included.filter(v => v.hidden).length;
    summary.append(element('h3',label),element('span',`${model.quantization}・${size} MiB・${included.length} 話者${hiddenCount ? '（非表示 '+hiddenCount+'）' : ''}`,{class:'hint'}));
    toggle.append(summary);card.append(toggle);
    // Construct edit controls on demand; the collapsed list only contains summaries.
    let body;
    function showControls() {
      if (body) return;
      body = element('div',undefined,{class:'model-details'});
      if (model.fileName !== title) body.append(element('p',model.fileName,{class:'hint'}));
      const remove = element('button', 'モデルを削除', { type: 'button', 'data-control': 'delete' });
      remove.addEventListener('click', () => {
        if (!confirm(`「${label}」を削除しますか？`)) return;
        changeModel(async () => {
          await deleteModel(model.id);
          await send('unload', { modelId: model.id });
        }, 'モデルを削除しました。');
      });
      body.append(remove);
      if (model.catalog) {
        const details = element('details');
        details.append(element('summary','ライセンス・出典'),element('pre', model.catalog.terms+'\n'+model.catalog.licenseText+'\n'+JSON.stringify(model.catalog.provenance,null,2)));
        body.append(details);
      }
      model.voices.forEach((voice,index) => {
        if (!voice.catalogExcluded) body.append(voiceControls(model,voice,index));
      });
      toggle.append(body);
    }
    toggle.addEventListener('toggle', () => { if (toggle.open) showControls(); });
    if (openIDs.has(model.id)) { toggle.open=true; showControls(); }
    list.append(card);
    if (model.id === focusedModel && focusedControl) {
      const editing = focusedVoice ? [...card.querySelectorAll('[data-voice-id]')].find(v => v.dataset.voiceId === focusedVoice) : card;
      const target = editing?.querySelector(`[data-control="${focusedControl}"]`);
      if (target) {
        target.focus({preventScroll:true});
        target.scrollIntoView({block:'nearest',inline:'nearest'});
      }
    }
  }
  voices.value = selected;
  if (voices.selectedIndex === -1) voices.value = '';
}

voices.addEventListener('change', () => localStorage.setItem(selectionKey, voices.value));
document.querySelector('#speak').addEventListener('click', () => {
  const option = voices.selectedOptions[0];
  if (!option?.value) {
    status.textContent = '利用できる話者を選択してください。';
    return;
  }
  playback('speak', {
    text: document.querySelector('#text').value,
    modelId: option.dataset.modelId,
    voice: option.dataset.modelId ? Number(option.dataset.index) : option.value,
  });
});
document.querySelector('#stop').addEventListener('click', () => playback('stop'));
fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  if (!file) return;
  fileInput.disabled = true;
  modelStatus.textContent = 'モデルを検証中';
  try {
    await changeModel(() => importModel(file), 'モデルを取り込みました。');
  } finally {
    fileInput.value = '';
    fileInput.disabled = false;
  }
});

renderModels().catch(error => { modelStatus.textContent = error.message; });

// iPad Safariの拡張ページでは target=_blank が同じタブに遷移することがある。
const catalogWebsite = document.querySelector('#catalog-website');
catalogWebsite.addEventListener('click', async event => {
  const api = globalThis.browser ?? globalThis.chrome;
  if (typeof api?.tabs?.create !== 'function') return; // 通常のWebページではリンクの既定動作
  event.preventDefault();
  try {
    await api.tabs.create({url:catalogWebsite.href,active:true});
  } catch {
    document.querySelector('#catalog-status').textContent = '別タブを開けませんでした。リンクを長押しして開いてください。';
  }
});

mountCatalogPanel({onImported:renderModels});
