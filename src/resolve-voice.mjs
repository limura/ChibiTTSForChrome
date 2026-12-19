import { getModel } from './model-store.mjs';

export async function resolveVoice(voiceId) {
  if (voiceId === 'mio' || voiceId === 'yamato') return { voice: voiceId };
  const match = /^([0-9a-f]{64}):(\d+)$/.exec(voiceId ?? '');
  if (match) {
    const [, modelId, index] = match;
    const model = await getModel(modelId);
    const voice = model?.voices[Number(index)];
    if (voice && !voice.hidden) return { modelId, voice: Number(index) };
  }
  throw new Error(chrome.i18n.getMessage('ChibiVoiceMissing'));
}
