import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

process.env.PLAYWRIGHT_BROWSERS_PATH ??= fileURLToPath(new URL('../node_modules/.cache/playwright', import.meta.url));
const { chromium } = await import('playwright');
const extension = fileURLToPath(new URL('../dist/extension', import.meta.url));

async function waitFor(read, when, timeout = 15_000) {
  const end = Date.now() + timeout;
  let result;
  do {
    result = await read();
    if (result?.error) throw new Error(result.error);
    if (when(result)) return result;
    await delay(35);
  } while (Date.now() < end);
  throw new Error(`期待した状態に達しませんでした: ${JSON.stringify(result)}`);
}

async function openExtension(t) {
  const profileRoot = fileURLToPath(new URL('../node_modules/.cache', import.meta.url));
  await mkdir(profileRoot, { recursive: true });
  const resolvedRoot = await realpath(profileRoot);
  const profile = await mkdtemp(join(resolvedRoot, 'chibi-profile-'));
  let context;
  t.after(async () => {
    await context?.close();
    const target = await realpath(profile);
    if (dirname(target) === resolvedRoot && basename(target).startsWith('chibi-profile-')) {
      await rm(target, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  async function launch() {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: process.env.CHIBI_HEADED !== '1',
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
    await context.setOffline(true);
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/index.html`);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    const read = () => page.evaluate(() => chrome.runtime.sendMessage({ target: 'background', type: 'status' }));
    return { page, read };
  }
  return {
    ...await launch(),
    restart: async () => {
      await context.close();
      return launch();
    },
  };
}

test('MV3 オフラインで標準音声を再生し、合成中と再生中に停止する', async t => {
  const { page, read } = await openExtension(t);
  const started = performance.now();

  await page.getByRole('button', { name: '読み上げ' }).click();
  const mio = await waitFor(read, value => value.state === 'playing' && value.pcmPeak > 0.001);
  assert.equal(mio.sampleRate, 24_000);
  assert.ok(mio.duration > 0);
  t.diagnostic(`mio: ${JSON.stringify({ ...mio, firstPlayingMs: Math.round(performance.now() - started) })}`);
  await waitFor(read, value => value.state === 'ended');

  await page.locator('#voice').selectOption('yamato');
  await page.locator('#text').fill('こんにちは。今日はいい天気ですね。'.repeat(35));
  await page.getByRole('button', { name: '読み上げ' }).click();
  await waitFor(read, value => value.state === 'synthesizing');
  await page.getByRole('button', { name: '停止' }).click();
  const cancelled = await waitFor(read, value => value.state === 'stopped');
  assert.equal(cancelled.previousState, 'synthesizing');
  await delay(500);
  assert.equal((await read()).state, 'stopped');

  await page.locator('#text').fill('こんにちは。今日はいい天気ですね。'.repeat(4));
  await page.getByRole('button', { name: '読み上げ' }).click();
  const yamato = await waitFor(read, value => value.state === 'playing' && value.pcmPeak > 0.001);
  t.diagnostic(`yamato: ${JSON.stringify(yamato)}`);
  await page.getByRole('button', { name: '停止' }).click();
  const stopped = await waitFor(read, value => value.state === 'stopped');
  assert.equal(stopped.previousState, 'playing');
  await delay(500);
  assert.equal((await read()).state, 'stopped');
  assert.equal((await read()).pcmPeak, undefined);
});

test('3倍速の再生で PCM に音量を適用する', async t => {
  const { page, read } = await openExtension(t);
  const text = 'こんにちは。今日はいい天気ですね。';
  const peaks = [];
  for (const volume of [1, 0.5, 0]) {
    await page.evaluate(({ text, volume }) => chrome.runtime.sendMessage({
      target: 'background', type: 'speak', text, voice: 'mio', rate: 3, volume,
    }), { text, volume });
    const playing = await waitFor(read, value => value.state === 'playing');
    assert.equal(playing.playbackRate, 3);
    assert.equal(playing.preservesPitch, true);
    peaks.push(playing.pcmPeak);
    await waitFor(read, value => value.state === 'ended');
  }
  assert.ok(peaks[0] > 0.001);
  assert.ok(Math.abs(peaks[1] - peaks[0] * 0.5) < 0.00001);
  assert.equal(peaks[2], 0);
});

const modelRoot = process.env.CHIBI_TEST_MODELS;
test('Int4／Int8 の4モデル、12話者、再読み込み後の保存', {
  skip: modelRoot ? false : 'CHIBI_TEST_MODELS に追加モデル配布フォルダーを指定してください。',
  timeout: 120_000,
}, async t => {
  const { page, read, restart } = await openExtension(t);
  const fileInput = page.locator('#model-file');
  const feedback = () => page.locator('#model-status').textContent();
  const selector = page.locator('#voice');
  const modelPaths = [];
  for (const name of ['oneesan', 'sasayaki']) {
    for (const quantization of ['int4', 'int8']) {
      const file = `chibi-tts-${name}-${quantization}.gguf`;
      const path = join(modelRoot, name, 'gguf', file);
      await fileInput.setInputFiles(path);
      await waitFor(() => fileInput.isEnabled(), enabled => enabled);
      assert.equal(await feedback(), 'モデルを取り込みました。', file);
      const model = page.locator('article').filter({ has: page.getByRole('heading', { name: new RegExp(file) }) });
      await model.locator('.model-toggle > summary').click();
      await waitFor(()=>model.locator('legend').count(), n=>n===3);
      assert.deepEqual(await model.locator('legend').allTextContents(), ['yamato', 'mio', name]);
      assert.match(await model.innerText(), new RegExp(quantization, 'i'));
      modelPaths.push({ file, path, model });
    }
  }
  await waitFor(() => selector.locator('option').count(), count => count === 15);
  const ids = await selector.locator('option[data-model-id]').evaluateAll(options => options.map(option => option.value));
  assert.equal(new Set(ids).size, 12);
  assert.equal(ids.length, 12);

  const [first] = modelPaths;
  const original = await readFile(first.path);
  await fileInput.setInputFiles({ name: 'duplicate.gguf', mimeType: 'application/octet-stream', buffer: original });
  await waitFor(feedback, text => text.includes('取り込み済み'));
  await fileInput.setInputFiles({
    name: 'truncated.gguf', mimeType: 'application/octet-stream', buffer: original.subarray(0, 160_000),
  });
  await waitFor(feedback, text => text.includes('途中で切れています'));
  assert.equal(await page.locator('article').count(), 4);

  for (const { file, model } of modelPaths) {
    for (const voice of await model.locator('fieldset').all()) {
      await voice.getByRole('button', { name: '試聴' }).click();
      const playing = await waitFor(read, value => value.state === 'playing' && value.pcmPeak > 0.001);
      assert.equal(playing.sampleRate, 24_000);
      assert.ok(playing.duration > 0);
      t.diagnostic(`${file} / ${await voice.locator('legend').textContent()}: ${playing.duration.toFixed(2)} 秒 / ${Math.round(playing.synthesisMs)} ms`);
      await page.getByRole('button', { name: '停止', exact: true }).click();
      await waitFor(read, value => value.state === 'stopped');
    }
  }

  const voice = first.model.locator('fieldset').first();
  const voiceId = await voice.getAttribute('data-voice-id');
  await selector.selectOption(voiceId);
  await voice.getByRole('textbox', { name: '表示名' }).fill('oneesan の yamato');
  await voice.getByRole('button', { name: '名前を保存' }).click();
  await waitFor(feedback, text => text === '表示名を保存しました。');
  await page.reload();
  await waitFor(() => selector.inputValue(), value => value === voiceId);
  await first.model.locator('.model-toggle > summary').click();
  assert.equal(await voice.locator('legend').textContent(), 'oneesan の yamato');

  await voice.getByRole('button', { name: '非表示にする' }).click();
  await waitFor(feedback, text => text === '話者を非表示にしました。');
  await page.reload();
  await first.model.locator('.model-toggle > summary').click();
  await voice.getByRole('button', { name: '表示する' }).waitFor();
  assert.equal(await selector.locator('option').count(), 14);
  assert.equal(await selector.inputValue(), '');
  await voice.getByRole('button', { name: '試聴' }).click();
  await waitFor(read, value => value.state === 'playing' && value.pcmPeak > 0.001);
  await voice.getByRole('button', { name: '表示する' }).click();
  await waitFor(feedback, text => text === '話者を再表示しました。');
  await page.reload();
  await waitFor(() => selector.locator('option').count(), count => count === 15);
  assert.equal(await selector.inputValue(), voiceId);
  await page.getByRole('button', { name: '読み上げ' }).click();
  await waitFor(read, value => value.state === 'playing' && value.pcmPeak > 0.001);

  await first.model.locator('.model-toggle > summary').click();
  page.once('dialog', dialog => dialog.accept());
  await first.model.getByRole('button', { name: 'モデルを削除' }).click();
  await waitFor(feedback, text => text === 'モデルを削除しました。');
  await waitFor(read, value => value.state === 'stopped');
  await page.reload();
  await waitFor(() => selector.locator('option').count(), count => count === 12);
  assert.equal(await page.locator('article').count(), 3);
  assert.equal(await selector.inputValue(), '');
  const reopened = await restart();
  await waitFor(() => reopened.page.locator('#voice option').count(), count => count === 12);
  assert.equal(await reopened.page.locator('article').count(), 3);
  assert.equal(await reopened.page.locator('#voice').inputValue(), '');
  assert.equal(await reopened.page.evaluate(async () => {
    const { getModelFile } = await import(chrome.runtime.getURL('src/model-store.mjs'));
    return getModelFile(localStorage.getItem('chibi-selected-voice').split(':')[0]);
  }), undefined);
  const restored = reopened.page.locator('article').filter({ hasText: 'chibi-tts-sasayaki-int8.gguf' });
  await restored.locator('.model-toggle > summary').click();
  await restored.locator('fieldset').filter({ has: reopened.page.getByText('sasayaki', { exact: true }) })
    .getByRole('button', { name: '試聴' }).click();
  await waitFor(reopened.read, value => value.state === 'playing' && value.pcmPeak > 0.001);
});

test('59モデルの折りたたみ一覧・改名後に開閉と選択を保持する', async t => {
  const {page} = await openExtension(t);
  await page.evaluate(async () => {
    const { addModel } = await import(chrome.runtime.getURL('src/model-store.mjs'));
    for (let i=0;i<59;i++) {
      const id=i.toString(16).padStart(64,'0'), name='カタログの声'+String(i+1);
      await addModel({id,fileName:name,byteSize:10000,quantization:'int4',catalogOnly:true,
        catalog:{voiceID:'voice',name,terms:'利用案内',licenseText:'ライセンス',provenance:{}},
        voices:[{id:id+':0',originalName:'voice',displayName:name,hidden:false}]}, new ArrayBuffer(1));
    }
  });
  await page.reload();
  await waitFor(()=>page.locator('#models article').count(), n=>n===59);
  assert.equal(await page.locator('#models .model-toggle[open]').count(),0);
  assert.equal(await page.locator('#models fieldset').count(),0);
  assert.equal(await page.evaluate(()=>document.querySelector('#catalog-heading').compareDocumentPosition(document.querySelector('#model-heading'))&Node.DOCUMENT_POSITION_FOLLOWING),4);
  const row=page.locator('#models article').last();
  const id=await row.getAttribute('data-model-id');
  const specific=page.locator(`#models article[data-model-id="${id}"]`);
  await page.locator('#voice').selectOption(id+':0');
  await specific.locator('summary').first().click();
  await specific.getByRole('textbox',{name:'表示名'}).fill('私の声');
  await specific.getByRole('button',{name:'名前を保存'}).click();
  await waitFor(()=>page.locator('#model-status').textContent(), text=>text==='表示名を保存しました。');
  assert.equal(await page.locator('#models article').first().getAttribute('data-model-id'),id);
  assert.equal(await specific.locator('.model-toggle').getAttribute('open'),'');
  assert.equal(await page.locator('#voice').inputValue(),id+':0');
  assert.equal(await specific.getByRole('textbox',{name:'表示名'}).inputValue(),'私の声');
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.control),'rename');
  assert.equal(await page.locator('#models fieldset').count(),1);
});
