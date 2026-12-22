import { lexibitEnabled } from '../lexibit-enabled.mjs';
import { load } from '../runtime/js/tts.mjs';
import { load as loadReader } from '../runtime/js/yomi.mjs';
import { inspectGguf } from './gguf.mjs';
import { getModelFile } from './model-store.mjs';

const base = new URL('../models', import.meta.url).href;
let speaker;
let reader;
let activeModelId;

async function activate(modelId, buffer) {
  const preferred = lexibitEnabled && !buffer
    ? await (await import('./lexibit-reader.mjs')).activeLexibitReader() : undefined;
  const selected = preferred ?? (reader ??= await loadReader('chibi-yomi', { base, cache: false }));
  if (speaker && activeModelId === modelId && !buffer) {
    speaker.reader = selected;
    return speaker;
  }
  const model = buffer ?? (modelId ? await getModelFile(modelId) : 'chibi-tts');
  if (!model) throw new Error('指定のモデルは削除されています。');
  speaker?.synthesizer.free();
  speaker = undefined;
  speaker = await load(model, { base, cache: false, reader:selected });
  activeModelId = modelId;
  return speaker;
}

self.onmessage = async ({ data: { id, text, voice, modelId, buffer } }) => {
  try {
    if (buffer) {
      const header = inspectGguf(buffer);
      const model = await activate(undefined, buffer);
      if (model.sampleRate !== header.sampleRate ||
          JSON.stringify(model.voices) !== JSON.stringify(header.voices)) {
        throw new Error('モデル内の話者情報を確認できませんでした。');
      }
      const { audio } = model.speak('こんにちは。', { voice: voice ?? 0 });
      if (!audio.length || audio.some(sample => !Number.isFinite(sample))) {
        throw new Error('モデルから有効な音声を生成できませんでした。');
      }
      self.postMessage({ ...header, voices: model.voices });
      return;
    }
    await activate(modelId);
    const started = performance.now();
    const { audio, sampleRate } = speaker.speak(text, { voice, speed: 1 });
    self.postMessage({ id, audio, sampleRate, synthesisMs: performance.now() - started }, [audio.buffer]);
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
