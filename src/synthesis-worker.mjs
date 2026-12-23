import { lexibitEnabled } from '../lexibit-enabled.mjs';
import { load, limitPeak } from '../runtime/js/tts.mjs';
import { finished, sentences } from '../runtime/js/frontend.js';
import { recoverUtterances } from './speech-recovery.mjs';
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

function speakWithRecovery(speaker, text, voice) {
  const chunks=[];
  // 通常の文分割・音素変換は upstream Speaker.speak と同じ。
  for (const sentence of sentences(finished(text))) {
    const utterances = recoverUtterances(sentence, (part, depth) =>
      speaker.utterances(depth ? finished(part) : part));
    for (const utterance of utterances) chunks.push(speaker.synthesize(utterance,{voice,speed:1}));
  }
  if (!chunks.length) return {audio:new Float32Array(0),sampleRate:speaker.sampleRate,skipped:true};
  const audio=new Float32Array(chunks.reduce((n,chunk)=>n+chunk.length,0));
  let offset=0;
  for (const chunk of chunks) {audio.set(chunk,offset);offset+=chunk.length;}
  limitPeak(audio);
  return {audio,sampleRate:speaker.sampleRate};
}

self.onmessage = async ({ data: { id, text, voice, modelId, buffer, recover } }) => {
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
    const { audio, sampleRate, skipped } = recover
      ? speakWithRecovery(speaker,text,voice) : speaker.speak(text, { voice, speed: 1 });
    self.postMessage({ id, audio, sampleRate, skipped, synthesisMs: performance.now() - started }, [audio.buffer]);
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
