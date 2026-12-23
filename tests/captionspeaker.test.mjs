import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

process.env.PLAYWRIGHT_BROWSERS_PATH ??= fileURLToPath(new URL('../node_modules/.cache/playwright', import.meta.url));
const { chromium } = await import('playwright');
const root = process.env.CAPTIONSPEAKER_SOURCE;

async function until(read, description, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await read();
    if (result) return result;
    await delay(45);
  }
  throw new Error(description);
}

test('CaptionSpeaker の実ブラウザーで順番再生・割り込み・従来のシーク条件を検証する', {
  skip: root ? false : 'CAPTIONSPEAKER_SOURCE を指定してください。',
  timeout: 100_000,
}, async t => {
  const extension = resolve(root, 'CaptionSpeaker');
  const cache = fileURLToPath(new URL('../node_modules/.cache', import.meta.url));
  await mkdir(cache, { recursive: true });
  const directory = await realpath(cache);
  const profile = await mkdtemp(join(directory, 'caption-profile-'));
  let context;
  t.after(async () => {
    await context?.close();
    const target = await realpath(profile);
    if (dirname(target) === directory && basename(target).startsWith('caption-profile-')) {
      await rm(target, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: process.env.CHIBI_HEADED !== '1',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const origin = `chrome-extension://${new URL(worker.url()).host}`;
  const settings = await context.newPage();
  await settings.goto(`${origin}/options.html`);
  await settings.waitForFunction(() => Boolean(window.chibiOptions));
  await settings.evaluate(async () => {
    await chrome.storage.sync.set({ isEnabled: false });
    window.captionMessages = [];
    chrome.runtime.onMessage.addListener(message => {
      if ((message.type === 'CaptionChibiRequest' && message.target !== 'captionOffscreen') ||
          message.type === 'CaptionChibiState') {
        window.captionMessages.push({
          type: message.type, id: message.id, action: message.action, text: message.text,
          state: message.state, error: message.error, time: Date.now(),
        });
      }
    });
  });
  const messages = () => settings.evaluate(() => window.captionMessages);
  const request = async text => (await messages()).find(message => message.action === 'speak' && message.text === text);
  const started = async job => (await messages()).find(message => message.id === job.id && message.state === 'playing');
  const finished = async job => (await messages()).find(message => message.id === job.id && message.state === 'finished');

  assert.equal(await settings.locator('#speechEngine').inputValue(), 'webSpeech');
  assert.equal(await settings.locator('#browserSpeakerFields').isVisible(), true);
  await settings.locator('#speechEngine').selectOption('chibi');
  assert.equal(await settings.locator('#browserPitchFields').isVisible(), false);
  await settings.locator('#chibiVoice').selectOption('mio');
  await settings.locator('#rate').evaluate(input => { input.value = '1.5'; });
  await settings.locator('#volume').evaluate(input => { input.value = '0.6'; });
  await settings.locator('#testText').fill('試聴の日本語です。');
  await settings.locator('#voiceSelectorTest').click();
  const preview = action => settings.evaluate(action =>
    chrome.runtime.sendMessage({ type: 'CaptionChibiPreview', action }), action);
  const sample = await until(async () => {
    const state = await preview('status');
    if (state?.error) throw new Error(state.error);
    return state?.state === 'playing' && state.pcmPeak > 0 && state;
  }, '設定画面の音声信号がありません。');
  assert.equal(sample.playbackRate, 1.5);
  assert.equal(sample.preservesPitch, true);
  await preview('stop');
  await settings.locator('#save').click();
  await until(() => settings.evaluate(async () =>
    (await chrome.storage.sync.get('speechEngine')).speechEngine === 'chibi'), 'エンジンが保存されませんでした。');

  const oldText = '最初の字幕を読み上げています。'.repeat(3);
  const secondLine = '二つ目の字幕です。';
  const thirdLine = '三つ目の字幕です。';
  const beforeSeekText = 'シークを検証する前の長い字幕です。'.repeat(4);
  const directSeekText = '直接シークしたときに待機する字幕です。';
  const seekText = 'シーク先の字幕です。'.repeat(3);
  const interruptText = '割り込み後の字幕です。'.repeat(3);
  const secondText = '別の動画の字幕です。'.repeat(3);
  const first = [[1, oldText], [2, secondLine], [3, thirdLine], [4, beforeSeekText],
    [10, directSeekText], [31, seekText], [32, interruptText]];
  const brokenReading = 'RDIMMでは14.4GT/s以上を狙うことになっている。';
  const symbols = 'ー　ー　ー';
  const following = '次の字幕を読み上げます。';
  const second = [[1, secondText], [2, brokenReading], [3, symbols], [4, following]];
  const fixtureUrls = [];
  await context.route('https://www.youtube.com/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/timedtext') {
      fixtureUrls.push(url.href);
      const entries = url.searchParams.get('v') === 'second' ? second : first;
      await route.fulfill({ json: { events: entries.map(([time, text]) => ({
        tStartMs: time * 1000, dDurationMs: 1000, segs: [{ utf8: text }],
      })) } });
      return;
    }
    await route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
      <div id="movie_player" class="html5-video-player playing-mode">
        <video class="html5-main-video video-stream"></video>
        <button class="ytp-subtitles-button" aria-pressed="true">字幕</button>
      </div>
      <script nonce="fixture">var ytInitialPlayerResponse = {"videoDetails":{"videoId":"first","lengthSeconds":"90"}}</script>
      <script>
        window.setVideoTime = value => { document.querySelector('video').dataset.testTime = value; };
        const button = document.querySelector('button');
        button.onclick = () => {
          const id = new URL(location.href).searchParams.get('v');
          button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
          fetch('/api/timedtext?v=' + id + '&lang=en');
        };
      </script>` });
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const worlds = new Set();
  cdp.on('Runtime.executionContextCreated', ({ context }) => {
    if (context.auxData?.type === 'isolated') worlds.add(context.id);
  });
  cdp.on('Runtime.executionContextsCleared', () => worlds.clear());
  cdp.on('Runtime.executionContextDestroyed', ({ executionContextId }) => worlds.delete(executionContextId));
  await cdp.send('Runtime.enable');
  await page.goto('https://www.youtube.com/watch?v=first');
  const world = await until(async () => {
    for (const contextId of worlds) {
      const { result } = await cdp.send('Runtime.evaluate', {
        contextId, expression: "typeof CheckVideoCurrentTime === 'function'", returnByValue: true,
      });
      if (result.value) return contextId;
    }
  }, 'CaptionSpeaker のコンテンツスクリプトが読み込まれませんでした。');
  await cdp.send('Runtime.evaluate', {
    contextId: world,
    expression: `Object.defineProperties(document.querySelector('video'), {
      duration: { get: () => 90 },
      currentTime: { get() { return Number(this.dataset.testTime ?? 0); } },
      paused: { get: () => false }
    })`,
  });
  const forwardFixtureUrl = async id => {
    const url = await until(() => fixtureUrls.find(value => new URL(value).searchParams.get('v') === id),
      '字幕トラックの fixture が取得されませんでした。');
    // Playwright の route.fulfill は通常のネットワーク完了を発生させない。
    // webRequest リスナーと同じ通知をサービスワーカーから対象タブへ中継する。
    await worker.evaluate(async ({ pageUrl, url }) => {
      const [tab] = await chrome.tabs.query({ url: pageUrl });
      await chrome.tabs.sendMessage(tab.id, { type: 'url_accessed', url });
    }, { pageUrl: page.url(), url });
  };
  const setEnabled = value => settings.evaluate(isEnabled => chrome.storage.sync.set({ isEnabled }), value);
  const time = value => page.evaluate(value => window.setVideoTime(value), value);
  await page.locator('button').click();
  await page.locator('button').click();
  await forwardFixtureUrl('first');
  await time(1);
  await setEnabled(true);
  const old = await until(() => request(oldText), '最初の字幕が取得されませんでした。');
  await until(() => started(old), '最初の字幕が再生されませんでした。');
  const queued = [old];
  for (const [sec, text] of [[2, secondLine], [3, thirdLine]]) {
    await time(sec);
    queued.push(await until(() => request(text), `字幕 ${sec} がキューへ入りませんでした。`, 3000));
  }
  const lastStart = await until(() => started(queued[2]), '待機中の三つ目の字幕が読み上げられませんでした。');
  assert.deepEqual((await messages()).filter(event => event.state === 'playing').map(event => event.id), queued.map(job => job.id));
  assert.ok(lastStart.time - queued[2].time > 1200, '以前の期限を越える待機を作れませんでした。');
  t.diagnostic(`オフ: 3件を到着順に再生。3件目の待機 ${lastStart.time - queued[2].time} ms`);

  await time(4);
  const beforeSeek = await until(() => request(beforeSeekText), 'シーク前字幕が見つかりません。');
  await until(() => started(beforeSeek), 'シーク前字幕が再生されません。');
  await page.evaluate(() => {
    window.setVideoTime(10);
    document.querySelector('video').dispatchEvent(new Event('seeking'));
  });
  const direct = await until(() => request(directSeekText), '直接シーク先の字幕が待機しません。');
  assert.equal(await finished(beforeSeek), undefined, '従来は停止しない直接シークで発話を停止しました。');
  assert.equal(await started(direct), undefined);
  const setPlayerMode = (mode, at) => page.evaluate(({ mode, at }) => {
    if (at !== undefined) window.setVideoTime(at);
    document.querySelector('#movie_player').className = `html5-video-player ${mode}-mode`;
  }, { mode, at });
  const sawState = async (job, state) => (await messages()).find(event => event.id === job.id && event.state === state);
  await setPlayerMode('paused');
  await until(() => sawState(beforeSeek, 'paused'), 'プレーヤーの一時停止が反映されません。');
  await page.evaluate(() => {
    window.setVideoTime(30);
    document.querySelector('video').dispatchEvent(new Event('seeking'));
  });
  await setPlayerMode('playing');
  await until(() => finished(beforeSeek), '一時停止後に大きく移動しても旧字幕が止まりませんでした。');
  await until(() => finished(direct), 'シークで待機中の旧字幕が解消されませんでした。');
  assert.equal(await started(direct), undefined);
  await time(31);
  const atSeek = await until(() => request(seekText), 'シーク先字幕が見つかりません。');
  await until(() => started(atSeek), 'シーク先字幕を再生できませんでした。');

  await setPlayerMode('paused');
  await until(() => sawState(atSeek, 'paused'), '同じ位置で再開する前に一時停止しません。');
  await setPlayerMode('playing', 31.5);
  await until(async () => (await messages()).filter(event => event.id === atSeek.id && event.state === 'playing').length === 2,
    '位置差が1秒以下でも元の字幕を再開しませんでした。');
  await settings.evaluate(() => chrome.storage.sync.set({ isStopIfNewSpeech: 1 }));
  await time(32);
  const interrupted = await until(() => request(interruptText), 'オンの割り込み字幕が見つかりません。');
  await until(() => finished(atSeek), 'オンでも旧字幕を中断しませんでした。');
  await until(() => started(interrupted), 'オンの割り込み字幕を再生できません。');

  await page.evaluate(() => {
    history.pushState({}, '', '/watch?v=second');
    window.setVideoTime(1);
    document.body.appendChild(document.createElement('main'));
    document.querySelector('button').click();
    document.querySelector('button').click();
  });
  await forwardFixtureUrl('second');
  await until(() => finished(interrupted), '動画切り替えで旧字幕が止まりませんでした。');
  const switched = await until(() => request(secondText), '新しい動画の字幕を取得できませんでした。');
  await until(() => started(switched), '新しい動画の字幕を再生できませんでした。');
  await settings.evaluate(() => chrome.storage.sync.set({ isStopIfNewSpeech: 0 }));
  await time(2);
  const recovered = await until(() => request(brokenReading), '読み変換失敗の字幕が取得されませんでした。');
  await until(() => started(recovered), 'RDIMM字幕の回復再生が始まりませんでした。');
  await until(() => finished(recovered), 'RDIMM字幕が終了しませんでした。');
  await time(3);
  const skipped = await until(() => request(symbols), '記号字幕が取得されませんでした。');
  await until(() => finished(skipped), '記号字幕がスキップされませんでした。');
  assert.equal(await started(skipped),undefined);
  await time(4);
  const next = await until(() => request(following), '後続字幕が取得されませんでした。');
  await until(() => started(next), '後続字幕の再生が始まりませんでした。');
  await setEnabled(false);
  await until(() => finished(next), '無効化で字幕を停止できませんでした。');
  const afterStop = (await messages()).filter(e => e.state === 'playing').length;
  await delay(600);
  assert.equal((await messages()).filter(e => e.state === 'playing').length, afterStop);
  assert.ok(!(await messages()).some(e => e.state === 'error'));

  await settings.bringToFront();
  await settings.locator('#speechEngine').selectOption('webSpeech');
  await settings.locator('#save').click();
  await until(() => settings.evaluate(async () =>
    (await chrome.storage.sync.get('speechEngine')).speechEngine === 'webSpeech'), 'ブラウザー音声へ戻せませんでした。');
  assert.equal(await settings.locator('#browserSpeakerFields').isVisible(), true);
  const native = await settings.evaluate(() => {
    const synthesis = speechSynthesis;
    const speak = synthesis.speak.bind(synthesis);
    synthesis.speak = utterance => {
      window.nativePreview = { text: utterance.text, state: 'requested' };
      utterance.addEventListener('start', () => { window.nativePreview.state = 'started'; });
      utterance.addEventListener('error', event => { window.nativePreview.error = event.error; });
      speak(utterance);
    };
    return synthesis.getVoices().length;
  });
  await settings.locator('#voiceSelectorTest').click();
  await until(async () => {
    const result = await settings.evaluate(() => window.nativePreview);
    if (native && result?.error) throw new Error(result.error);
    return native ? result?.state === 'started' : result?.state === 'requested';
  }, '従来のブラウザー音声の試聴が呼ばれませんでした。');
  t.diagnostic(`ブラウザー音声: ${native ? '発話開始を確認' : '合成呼び出しを確認、OS 音声なし'}`);
  await settings.evaluate(() => speechSynthesis.cancel());
});
