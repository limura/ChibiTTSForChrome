import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

process.env.PLAYWRIGHT_BROWSERS_PATH ??= fileURLToPath(new URL('../node_modules/.cache/playwright', import.meta.url));
const { chromium } = await import('playwright');
const root = process.env.TABSPEECH_SOURCE;

async function until(check, description, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(50);
  }
  throw new Error(description);
}

test('TabSpeech の設定でエンジンを切り替え、長文の進行・中断・再開・停止を確認する', {
  skip: root ? false : 'TABSPEECH_SOURCE に TabSpeech のリポジトリを指定してください。',
  timeout: 100_000,
}, async t => {
  const extension = resolve(root, 'TabSpeech');
  const cache = fileURLToPath(new URL('../node_modules/.cache', import.meta.url));
  await mkdir(cache, { recursive: true });
  const directory = await realpath(cache);
  const profile = await mkdtemp(join(directory, 'tabspeech-profile-'));
  let context;
  t.after(async () => {
    await context?.close();
    const target = await realpath(profile);
    if (dirname(target) === directory && basename(target).startsWith('tabspeech-profile-')) {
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
  await settings.locator('#speechEngine').waitFor();
  await settings.waitForFunction(() => Boolean(window.tabSpeechChibi));
  await settings.evaluate(() => {
    window.speechMessages = [];
    chrome.runtime.onMessage.addListener(message => {
      if (['OnBoundary', 'EndSpeech', 'ChibiSpeechError', 'StartSpeech'].includes(message.type)) {
        window.speechMessages.push({
          type: message.type, index: message.charIndex, engine: message.engine ?? message.voiceSetting?.speechEngine,
          error: message.error,
        });
      }
    });
  });
  const messages = () => settings.evaluate(() => window.speechMessages);
  const offsets = async () => (await messages()).filter(event => event.type === 'OnBoundary').map(event => event.index);
  const popup = await context.newPage();
  await popup.goto(`${origin}/popup.html`);
  const content = await context.newPage();
  const fixtureUrl = 'http://127.0.0.1:65432/tabspeech-test';
  const repeated = '最初の文章を読み上げます。次の文章も続けて読み進めます。'.repeat(18);
  await context.route(fixtureUrl, route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<!doctype html><html lang="ja"><main><p>${repeated}</p></main></html>`,
  }));
  await content.goto(fixtureUrl);
  await content.locator('p').waitFor();
  const clickPopup = async id => {
    await content.bringToFront();
    await popup.evaluate(id => document.getElementById(id).click(), id);
  };
  const offscreenOpen = () => settings.evaluate(async () => Boolean(
    (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length,
  ));
  assert.equal(await settings.locator('#speechEngine').inputValue(), 'webSpeech');
  assert.equal(await settings.locator('#browserSpeakerFields').isVisible(), true);
  assert.equal(await settings.locator('#browserPitchFields').isVisible(), true);
  assert.equal(await settings.locator('#chibiVoiceFields').isVisible(), false);
  const [shortcuts] = await Promise.all([
    context.waitForEvent('page'),
    settings.locator('#configureShortcuts').click(),
  ]);
  await shortcuts.waitForURL('chrome://extensions/shortcuts');
  assert.equal(settings.url(), `${origin}/options.html`);
  await shortcuts.close();
  await settings.locator('#speechEngine').selectOption('chibi');
  await settings.locator('#lexibitDownload').waitFor({timeout:3000});
  assert.match(await settings.locator('#lexibitDownload').textContent(),/LexiBit-Yomi/);
  assert.equal(await settings.locator('#browserSpeakerFields').isVisible(), false);
  assert.equal(await settings.locator('#browserPitchFields').isVisible(), false);
  assert.equal(await settings.locator('#chibiVoiceFields').isVisible(), true);
  assert.equal(await settings.locator('#rate').isVisible(), true);
  assert.equal(await settings.locator('#volume').isVisible(), true);
  await settings.locator('#chibiVoice').selectOption('yamato');
  await settings.locator('#testText').fill('こんにちは。今日はいい天気ですね。');
  const preview = action => settings.evaluate(action => chrome.runtime.sendMessage({ type: 'ChibiPreview', action }), action);
  const durations = [];
  for (const rate of [0.75, 1.5]) {
    await settings.locator('#rate').evaluate((input, value) => { input.value = value; }, String(rate));
    await settings.locator('#voiceSelectorTest').click();
    const samples = await until(async () => {
      const status = await preview('status');
      if (status?.error) throw new Error(status.error);
      return status?.state === 'playing' && status.pcmPeak > 0.001 && status;
    }, '設定画面の試聴から音声信号を取得できませんでした。');
    assert.equal(samples.sampleRate, 24_000);
    assert.equal(samples.preservesPitch, true);
    assert.equal(samples.playbackRate, rate);
    assert.equal(samples.duration, samples.pcmDuration / rate);
    durations.push(samples.pcmDuration);
    t.diagnostic(`再生速度 ${rate}: PCM ${samples.pcmDuration.toFixed(3)} 秒、再生 ${samples.duration.toFixed(3)} 秒`);
    await preview('stop');
  }
  assert.equal(durations[0], durations[1]);
  if (process.env.TABSPEECH_TEST_LEXIBIT_DOWNLOAD === '1') {
    await settings.locator('#testText').fill('ケーキの1/4を食べた。');
    const previewLength = async () => {
      await settings.locator('#voiceSelectorTest').click();
      const pcm = await until(async () => {
        const status = await preview('status');
        if (status?.error) throw new Error(status.error);
        return status?.state === 'playing' && status.pcmDuration;
      }, '分数の試聴音声を生成できませんでした。');
      await preview('stop');
      return pcm;
    };
    const chibiPcm = await previewLength();
    let downloads = 0;
    settings.on('request', request => {
      if (request.url().startsWith('https://huggingface.co/sizumita/lexibit-yomi/resolve/')) downloads++;
    });
    assert.equal(downloads, 0);
    await settings.locator('#lexibitDownload').click();
    await settings.locator('#lexibitEnabled').waitFor({timeout:45000});
    assert.equal(downloads, 2);
    assert.equal(await settings.locator('#lexibitEnabled').isChecked(), true);
    const lexibitPcm = await previewLength();
    assert.ok(lexibitPcm < chibiPcm);
    await context.setOffline(true);
    await settings.locator('#lexibitEnabled').uncheck();
    await until(() => settings.locator('#lexibitEnabled').isEnabled(), '切り替えを保存できませんでした。');
    assert.equal(await previewLength(), chibiPcm);
    await settings.locator('#lexibitEnabled').check();
    await until(() => settings.locator('#lexibitEnabled').isEnabled(), '切り替えを保存できませんでした。');
    assert.equal(await previewLength(), lexibitPcm);
    await context.setOffline(false);
    await settings.locator('#lexibitRemove').click();
    await settings.locator('#lexibitDownload').waitFor();
  }

  const manager = await context.newPage();
  await manager.goto(`${origin}/chibi/index.html`);
  await manager.locator('#voice').selectOption('yamato');
  await manager.locator('#text').fill('こんにちは。今日はいい天気ですね。');
  await manager.getByRole('button', { name: '読み上げ' }).click();
  const original = await until(async () => {
    const status = await preview('status');
    if (status?.error) throw new Error(status.error);
    return status?.state === 'playing' && status.pcmPeak > 0.001 && status;
  }, 'モデル管理の試聴から音声信号を取得できませんでした。');
  assert.equal(original.playbackRate, 1);
  assert.equal(original.preservesPitch, true);
  assert.equal(original.pcmDuration, durations[0]);
  await preview('stop');
  await manager.close();
  await settings.locator('#chibiVoice').selectOption('mio');
  await settings.locator('#rate').evaluate(input => { input.value = '1.5'; });
  await settings.locator('#volume').evaluate(input => { input.value = '0.6'; });
  await settings.locator('#save').click();
  await until(() => settings.evaluate(async () =>
    (await chrome.storage.local.get('speechEngine')).speechEngine === 'chibi'), 'chibi-tts を保存できませんでした。');

  await clickPopup('SpeechButton');
  await until(async () => {
    const all = await messages();
    const failure = all.find(event => event.type === 'ChibiSpeechError');
    if (failure) throw new Error(failure.error);
    return all.some(event => event.type === 'OnBoundary');
  }, 'chibi-tts の初回進行通知が届きませんでした。');

  const firstSentenceLength = '最初の文章を読み上げます。'.length;
  const firstProgress = await until(async () => (await offsets()).find(index => index > 0 && index < firstSentenceLength),
    '最初の文の途中でハイライト位置が進みませんでした。');
  await until(() => content.evaluate(index => {
    const selection = getSelection();
    return selection.anchorNode?.parentElement?.matches('p') && selection.anchorOffset >= index;
  }, firstProgress), '本文中のハイライトに推定位置が反映されませんでした。');

  await clickPopup('PauseButton');
  await delay(250);
  const paused = await offsets();
  await delay(6500);
  assert.deepEqual(await offsets(), paused, '中断中に読み上げ位置が進みました。');
  await clickPopup('ResumeButton');
  await until(async () => (await offsets()).some(index => index > paused.at(-1)), '再開後に読み上げ位置が進みませんでした。');
  assert.ok(await content.evaluate(() => getSelection().toString().length > 0), '本文のハイライトがありません。');
  await clickPopup('StopButton');
  await until(async () => !await offscreenOpen(), '停止後に Offscreen Document が残りました。');
  const stopped = await offsets();
  await delay(500);
  assert.deepEqual(await offsets(), stopped);
  t.diagnostic(`chibi-tts の本文位置: ${stopped.join(', ')}`);

  await content.locator('p').evaluate(paragraph => {
    paragraph.textContent = '次の段落です。よく晴れて気持ちのよい朝です。'.repeat(7);
  });
  await settings.evaluate(() => chrome.storage.local.set({ rate: '3' }));
  await settings.evaluate(() => { window.speechMessages = []; });
  await clickPopup('SpeechButton');
  await until(async () => (await messages()).some(event => event.type === 'EndSpeech' && event.engine === 'chibi'),
    '複数区間の読み上げが自然終了しませんでした。');
  assert.ok((await offsets()).some(index => index > 0));

  // chibi-yomi が文頭のアを落とす実例。失敗した文と記号列を挟んでも後続文へ進む。
  const troublesome = 'RDIMMでは14.4GT/s以上を狙うことになっている。';
  const marks = 'ー ……。 '.repeat(40);
  const following = '続きも読み上げます。';
  const rescueText = troublesome + marks + following;
  await content.locator('p').evaluate((paragraph, text) => {
    paragraph.textContent = text;
    getSelection().removeAllRanges();
  }, rescueText);
  await settings.evaluate(() => { window.speechMessages = []; });
  await clickPopup('SpeechButton');
  await until(async () => {
    const all = await messages();
    const failure = all.find(event => event.type === 'ChibiSpeechError');
    if (failure) throw new Error(failure.error);
    return all.some(event => event.type === 'EndSpeech' && event.engine === 'chibi');
  }, '失敗する文の次まで読み上げが続きませんでした。',30000);
  const recoveredOffsets = await offsets();
  assert.ok(recoveredOffsets.some(index => index < troublesome.length));
  assert.ok(recoveredOffsets.some(index => index >= troublesome.length + marks.length));
  t.diagnostic('RDIMMを含む文と記号列の後の文まで到達: '+recoveredOffsets.at(-1));

  await settings.bringToFront();
  await settings.locator('#speechEngine').selectOption('webSpeech');
  await settings.locator('#rate').evaluate(input => { input.value = '1.5'; });
  await settings.locator('#save').click();
  await until(() => settings.evaluate(async () =>
    (await chrome.storage.local.get('speechEngine')).speechEngine === 'webSpeech'), 'ブラウザー音声の設定を保存できませんでした。');
  await settings.reload();
  await settings.waitForFunction(() => Boolean(window.tabSpeechChibi));
  assert.equal(await settings.locator('#speechEngine').inputValue(), 'webSpeech');
  assert.equal(await settings.locator('#browserSpeakerFields').isVisible(), true);
  assert.equal(await settings.locator('#browserPitchFields').isVisible(), true);
  assert.equal(await settings.locator('#chibiVoiceFields').isVisible(), false);

  await settings.evaluate(() => {
    window.speechMessages = [];
    chrome.runtime.onMessage.addListener(message => {
      if (message.type === 'StartSpeech' && message.target === 'offscreen') {
        window.speechMessages.push({ type: message.type, voiceSetting: message.voiceSetting });
      }
      if (message.type === 'OnBoundary' || message.type === 'EndSpeech') window.speechMessages.push({ type: message.type });
    });
  });
  await clickPopup('SpeechButton');
  const native = await until(async () => (await messages()).find(event => event.type === 'StartSpeech'),
    'ブラウザー音声の経路に発話が届きませんでした。');
  assert.equal(native.voiceSetting.speechEngine, undefined);
  assert.equal(native.voiceSetting.rate, '1.5');
  const nativeVoices = await settings.evaluate(() => window.speechSynthesis.getVoices().map(voice => voice.lang));
  t.diagnostic(`ブラウザー音声一覧: ${nativeVoices.join(', ') || '空'}`);
  if (nativeVoices.length) {
    await until(async () => (await messages()).some(event => event.type === 'OnBoundary' || event.type === 'EndSpeech'),
      'ブラウザー音声の発話通知が届きませんでした。');
  }
  await clickPopup('StopButton');
  await until(async () => !await offscreenOpen(), 'ブラウザー音声の停止後に Offscreen Document が残りました。');
});
