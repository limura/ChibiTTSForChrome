import { listModels } from './model-store.mjs';

export function mountChibiOptions({ storage, send, supportsPlayback = Boolean(chrome.offscreen && chrome.runtime.getContexts) }) {
  const form = document.querySelector('#chibiSettings');
  const engine = document.querySelector('#speechEngine');
  const voices = document.querySelector('#chibiVoice');
  const fields = document.querySelector('#chibiVoiceFields');
  const browserFields = document.querySelectorAll('#browserSpeakerFields, #browserPitchFields, #browserRateWarning');
  const notice = document.querySelector('#chibiNotice');
  const message = key => chrome.i18n.getMessage(key);
  let chosenVoice;
  let previewRequest = 0;

  function refreshFields() {
    const isChibi = engine.value === 'chibi';
    fields.hidden = !isChibi;
    for (const field of browserFields) field.hidden = isChibi;
  }

  async function refreshVoices() {
    const models = await listModels();
    voices.replaceChildren(
      new Option(message('ChibiVoiceMissing'), ''),
      new Option('mio', 'mio'),
      new Option('yamato', 'yamato'),
    );
    for (const model of models) {
      for (const voice of model.voices) {
        if (voice.hidden) continue;
        voices.add(new Option(`${voice.displayName} — ${model.fileName} [${model.id.slice(0, 8)}]`, voice.id));
      }
    }
    voices.value = chosenVoice;
    if (voices.selectedIndex < 0) voices.value = '';
  }

  async function preview() {
    const request = ++previewRequest;
    try {
      const selected = voices.value;
      if (!selected) throw new Error(message('ChibiVoiceMissing'));
      const [voiceOrModel, index] = selected.split(':');
      const text = document.querySelector('#testText').value.trim() || message('ChibiSample');
      const options = index === undefined
        ? { voice: voiceOrModel }
        : { modelId: voiceOrModel, voice: Number(index) };
      const settings = {
        text,
        ...options,
        rate: document.querySelector('#rate').value,
        volume: document.querySelector('#volume').value,
      };
      notice.textContent = message('ChibiPreviewPlaying');
      let status = await send('speak', settings);
      while (request === previewRequest && ['synthesizing', 'playing'].includes(status?.state)) {
        await new Promise(resolve => setTimeout(resolve, 100));
        status = await send('status');
      }
      if (request !== previewRequest) return;
      if (status?.error) throw new Error(status.error);
      notice.textContent = '';
    } catch (error) {
      if (request === previewRequest) notice.textContent = error.message;
    }
  }

  async function init() {
    if (!supportsPlayback) return;
    const settings = await storage.get(['speechEngine', 'chibiVoice']);
    engine.value = settings.speechEngine === 'chibi' ? 'chibi' : 'webSpeech';
    chosenVoice = settings.chibiVoice ?? 'mio';
    refreshFields();
    form.hidden = false;
    try {
      await refreshVoices();
    } catch {
      engine.querySelector('[value="chibi"]').disabled = true;
      if (engine.value === 'chibi') engine.value = 'webSpeech';
      refreshFields();
      notice.textContent = message('ChibiAssetsMissing');
      return;
    }
    engine.addEventListener('change', () => {
      refreshFields();
      previewRequest++;
      notice.textContent = '';
      send('stop').catch(() => {});
    });
    voices.addEventListener('change', () => { chosenVoice = voices.value; });
    window.addEventListener('focus', () => refreshVoices().catch(error => { notice.textContent = error.message; }));
    window.chibiOptions = {
      preview() {
        if (engine.value !== 'chibi') return false;
        window.speechSynthesis.cancel();
        preview();
        return true;
      },
      settings() {
        if (engine.value === 'chibi' && !voices.value) {
          notice.textContent = message('ChibiVoiceMissing');
          return false;
        }
        return { speechEngine: engine.value, chibiVoice: chosenVoice };
      },
    };
  }

  init().catch(error => { notice.textContent = error.message; });
}
