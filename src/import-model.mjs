import { maxModelBytes } from './gguf.mjs';
import { addModel, getModel, updateModel } from './model-store.mjs';

async function inspect(buffer, voice) {
  const worker = new Worker(new URL('./synthesis-worker.mjs', import.meta.url), { type: 'module' });
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('モデルの検証がタイムアウトしました。')), 30_000);
      worker.onmessage = ({ data }) => {
        if (data.error) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror = event => reject(new Error(event.message));
      worker.postMessage({ buffer, voice });
    });
  } finally {
    clearTimeout(timer);
    worker.terminate();
  }
}

export async function importModel(file) {
  if (file.size < 24 || file.size > maxModelBytes) {
    throw new Error('GGUF のファイルサイズが対象範囲外です（上限 32 MiB）。');
  }
  const buffer = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buffer);
  const id = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const duplicate = () => new Error('同じ内容のモデルは取り込み済みです。');
  const existing = await getModel(id);
  if (existing) {
    if (!existing.catalogOnly) throw duplicate();
    // An explicit manual import may expose every original speaker again.
    return await updateModel(id, model => {
      model.catalogOnly = false;
      for (const voice of model.voices) {
        if (voice.catalogExcluded) { voice.hidden = false; delete voice.catalogExcluded; }
      }
    });
  }
  const { voices, quantization, sampleRate } = await inspect(buffer);
  const model = {
    id,
    fileName: file.name,
    byteSize: file.size,
    quantization,
    sampleRate,
    voices: voices.map((name, index) => ({
      id: `${id}:${index}`,
      originalName: name,
      displayName: name,
      hidden: false,
    })),
  };
  try {
    await addModel(model, buffer);
  } catch (error) {
    if (error.name === 'ConstraintError') throw duplicate();
    if (error.name === 'QuotaExceededError') throw new Error('モデルを保存する空き容量がありません。');
    throw error;
  }
  return model;
}

export async function importCatalogModel(buffer, entry, licenseText, signal) {
  const id = entry.model.sha256;
  const check = () => { if (signal?.aborted) throw signal.reason; };
  check();
  const existing = await getModel(id);
  const metadata = {catalogID:entry.id, name:entry.name, voiceID:entry.model.voiceID, license:entry.license, licenseText, terms:entry.terms, provenance:entry.provenance};
  const merge = async () => updateModel(id, model => {
    check();
    const index = model.voices.findIndex(v=>v.originalName===entry.model.voiceID);
    if (index < 0) throw new Error('カタログで指定された話者がありません。');
    model.catalog = metadata;
    const voice = model.voices[index];
    if (voice.catalogExcluded) { voice.hidden=false; delete voice.catalogExcluded; }
  });
  if (existing) return merge();
  const { voices, quantization, sampleRate } = await inspect(buffer,entry.model.voiceID);
  check();
  const index = voices.indexOf(entry.model.voiceID);
  if(index<0) throw new Error('カタログで指定された話者がありません。');
  const model = {
    id, fileName:entry.name, byteSize:buffer.byteLength, quantization,sampleRate,catalogOnly:true,catalog:metadata,
    voices:voices.map((name,i)=>({id:id+':'+i,originalName:name,displayName:i===index?entry.name:name,hidden:i!==index,catalogExcluded:i!==index}))
  };
  try { await addModel(model,buffer); }
  catch(error) { if(error.name==='ConstraintError') return merge(); throw error; }
  return model;
}
