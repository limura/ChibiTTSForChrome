import { maxModelBytes } from './gguf.mjs';
import { addModel, getModel } from './model-store.mjs';

async function inspect(buffer) {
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
      worker.postMessage({ buffer });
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
  if (await getModel(id)) throw duplicate();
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
