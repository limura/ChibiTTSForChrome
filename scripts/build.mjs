import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import catalog from '../node_modules/chibi-runtime/js/catalog.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const [mode, extensionPath] = process.argv.slice(2);
const products = { '--tabspeech': 'TabSpeech', '--captionspeaker': 'CaptionSpeaker' };
if (mode && (!products[mode] || !extensionPath)) {
  throw new Error('使用法: node scripts/build.mjs [--tabspeech | --captionspeaker <拡張ルート>]');
}
const extension = mode ? resolve(extensionPath) : undefined;
if (extension) {
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  if (manifest.name !== products[mode]) throw new Error(`${products[mode]} の拡張ルートを指定してください。`);
}
const output = extension ? join(extension, 'chibi') : join(root, 'dist', 'extension');
const runtime = join(root, 'node_modules', 'chibi-runtime');
const { version: runtimeVersion } = JSON.parse(await readFile(join(runtime, 'package.json'), 'utf8'));

function matches(bytes, file) {
  return bytes.length === file.size &&
    createHash('sha256').update(bytes).digest('hex') === file.sha256;
}

async function prepareModel(model, file) {
  const cache = join(root, '.model-cache', file.sha256);
  let bytes = await readFile(cache).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!bytes || !matches(bytes, file)) {
    const url = `https://huggingface.co/${model.repository}/resolve/${model.revision}/${file.file}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (!matches(bytes, file)) throw new Error(`モデルの検証に失敗しました: ${url}`);
    await writeFile(cache, bytes);
  }
  const target = join(output, 'models', model.name, file.file);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
}

await mkdir(join(root, '.model-cache'), { recursive: true });
for (const [name, types] of [['chibi-tts', ['int4']], ['chibi-yomi', ['int4', 'words']]]) {
  const model = catalog.models.find(entry => entry.name === name);
  for (const type of types) {
    await prepareModel(model, model.files.find(file => file.type === type));
  }
}

const example = join(root, 'examples', 'test-extension');
if (extension) {
  for (const file of ['index.html', 'index.mjs', 'style.css']) {
    await cp(join(example, file), join(output, file));
  }
  await cp(join(extension, 'chibiManagementTransport.mjs'), join(output, 'transport.mjs'));
} else {
  await cp(example, output, { recursive: true });
}
await cp(join(root, 'src'), join(output, 'src'), { recursive: true });
await cp(join(root, 'LICENSE.txt'), join(output, 'LICENSE.txt'));
await mkdir(join(output, 'runtime'), { recursive: true });
await cp(join(runtime, 'LICENSE'), join(output, 'runtime', 'LICENSE'));
const notices = [
  'ChibiTTSForChrome — MIT (LICENSE.txt)',
  `chibi-runtime ${runtimeVersion} — Apache-2.0 (runtime/LICENSE)`,
  'https://github.com/simulacra-inc/chibi-runtime',
  'The runtime acknowledges GGUF (ggml), wasm-bindgen and serde_json.',
  '',
  'Bundled standard models and dictionary — Apache-2.0 (runtime/LICENSE)',
  ...catalog.models.filter(model => ['chibi-tts', 'chibi-yomi'].includes(model.name)).map(model =>
    `https://huggingface.co/${model.repository}/blob/${model.revision}/README.md`),
  'The chibi-tts model card credits Aratako’s Irodori-TTS and Muhammed Nazeem’s tiny-voca.',
  'The chibi-yomi model card credits Haqumei for readings and accents.',
  '',
];
await writeFile(join(output, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n'));
await cp(join(runtime, 'js'), join(output, 'runtime', 'js'), { recursive: true });
for (const crate of ['tts', 'yomi']) {
  await cp(join(runtime, 'dist', crate, 'web'), join(output, 'runtime', 'dist', crate, 'web'), {
    recursive: true,
  });
}
console.log(output);
