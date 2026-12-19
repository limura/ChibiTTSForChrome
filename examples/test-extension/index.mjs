import { importModel } from './src/import-model.mjs';
import { deleteModel, listModels, updateVoice } from './src/model-store.mjs';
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
    type: 'text', value: voice.displayName, maxlength: '128', 'aria-label': '表示名',
  });
  const rename = element('button', '名前を保存', { type: 'button' });
  rename.addEventListener('click', () => changeModel(
    () => updateVoice(model.id, index, { displayName: name.value }), '表示名を保存しました。',
  ));
  const visibility = element('button', voice.hidden ? '表示する' : '非表示にする', { type: 'button' });
  visibility.addEventListener('click', () => changeModel(
    () => updateVoice(model.id, index, { hidden: !voice.hidden }),
    voice.hidden ? '話者を再表示しました。' : '話者を非表示にしました。',
  ));
  const preview = element('button', '試聴', { type: 'button' });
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
  voices.replaceChildren(new Option('話者を選択してください', ''), new Option('mio', 'mio'), new Option('yamato', 'yamato'));
  list.replaceChildren();
  for (const model of models) {
    const card = element('article', undefined, { 'data-model-id': model.id });
    const label = `${model.fileName} [${model.id.slice(0, 8)}]`;
    const remove = element('button', 'モデルを削除', { type: 'button' });
    remove.addEventListener('click', () => {
      if (!confirm(`「${label}」を削除しますか？`)) return;
      changeModel(async () => {
        await deleteModel(model.id);
        await send('unload', { modelId: model.id });
      }, 'モデルを削除しました。');
    });
    const size = (model.byteSize / 1024 / 1024).toFixed(2);
    card.append(element('h3', label), element('p', `${model.quantization}・${size} MiB・${model.voices.length} 話者`), remove);
    model.voices.forEach((voice, index) => {
      card.append(voiceControls(model, voice, index));
      if (voice.hidden) return;
      const option = new Option(`${voice.displayName} — ${label}`, voice.id);
      option.dataset.modelId = model.id;
      option.dataset.index = index;
      voices.add(option);
    });
    list.append(card);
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
