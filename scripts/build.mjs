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
// 実行コードだけをビルド時に固定する。CC BY-SAの辞書・重みは設定画面から取得する。
const hasLexibit = Boolean(extension);
await writeFile(join(output, 'lexibit-enabled.mjs'), 'export const lexibitEnabled = ' + hasLexibit + ';\n');
if (hasLexibit) {
  const lexibit = join(output, 'lexibit');
  await mkdir(lexibit, {recursive:true});
  const source = 'https://huggingface.co/sizumita/lexibit-yomi';
  const revision = 'ac6cfde9934783454336e2fcd4140cc0d0b019bf';
  const vendor = [
  [
    "LICENSE",
    "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
  ],
  [
    "NOTICE.txt",
    "a11ccb2f0d598e4166121964e7eee32058f0657668c7644facc0166676eaf586"
  ],
  [
    "lexibit-runtime/lexibit.mjs",
    "65a1eb514ba03f1db1b14e09f8dfaf82d52bf7c0785617fdfe78f6258677a2aa"
  ],
  [
    "lexibit-runtime/bridge.mjs",
    "fdfe74143c2256a7f882392e6d695a803620e91bae6cd3db952b802aa39cbad3"
  ],
  [
    "lexibit-runtime/lexibit.wasm",
    "70bb3bb8e526f3fb2e4c643b13543754a0c5e1f62a1eefa33c50b41290b457a7"
  ]
];
  for (const [file,sha256] of vendor) {
    const cache = join(root, '.model-cache', sha256);
    const valid = bytes => bytes && bytes.length <= 1_000_000 &&
      createHash('sha256').update(bytes).digest('hex') === sha256;
    let bytes = await readFile(cache).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!valid(bytes)) {
      const response = await fetch(source + '/resolve/' + revision + '/' + file,
        {signal:AbortSignal.timeout(30_000)});
      if (!response.ok) throw new Error('LexiBit HTTP ' + response.status);
      bytes = Buffer.from(await response.arrayBuffer());
      if (!valid(bytes)) throw new Error('Invalid LexiBit code or license hash: ' + file);
      await writeFile(cache, bytes);
    }
    await writeFile(join(lexibit, file.split('/').at(-1)), bytes);
  }
  await writeFile(join(lexibit, 'ATTRIBUTION.txt'), [
    'LexiBit-Yomi Fast — sizumita', source + '/tree/' + revision,
    'ランタイム・変換コード: Apache License 2.0 (LICENSE)',
    '別途取得する圧縮辞書・モデル重み: CC BY-SA 4.0 (原版・変更なし)',
    'https://creativecommons.org/licenses/by-sa/4.0/',
    '第三者データの表示とライセンス: NOTICE.txt',
    '',
  ].join('\n'));
}
const endpoint = process.env.CHIBI_CATALOG_TEST_URL || 'https://limura.github.io/NovelSpeaker-VoiceCatalog/catalog.json';
const development = Boolean(process.env.CHIBI_CATALOG_TEST_URL);
const {catalogEndpoint} = await import('../src/catalog.mjs');
catalogEndpoint(endpoint,development);
await writeFile(join(output,'catalog-config.mjs'), 'export const endpoint = '+JSON.stringify(endpoint)+';\nexport const development = '+development+';\n');
console.log(output);
