import { Playback } from './src/playback.mjs';

const playback = new Playback();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.target !== 'offscreen') return;
  playback.handle(message).then(respond, error => respond({ error: error.message }));
  return true;
});
