const offscreenUrl = chrome.runtime.getURL('offscreen.html');
let creating;

async function ensureOffscreen() {
  if (creating) return creating;
  creating = (async () => {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl],
    });
    if (!contexts.length) {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['AUDIO_PLAYBACK', 'WORKERS'],
        justification: 'ローカルの音声合成を Worker で行い、生成した音声を再生します。',
      });
    }
  })().finally(() => { creating = undefined; });
  return creating;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.target !== 'background') return;
  ensureOffscreen()
    .then(() => chrome.runtime.sendMessage({ ...message, target: 'offscreen' }))
    .then(respond, error => respond({ error: error.message }));
  return true;
});
