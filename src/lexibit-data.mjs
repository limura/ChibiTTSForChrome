export const SOURCE = 'https://huggingface.co/sizumita/lexibit-yomi';
export const REVISION = 'ac6cfde9934783454336e2fcd4140cc0d0b019bf';
export const FILES = Object.freeze([
  Object.freeze({path:'dictionary.lyx', bytes:1312432, sha256:'e2585d3f82adc190627e35d946983d45d01fcb7e72a89c46bc8a3da6a0672043'}),
  Object.freeze({path:'lexibit-runtime/lexibit-yomi-fast.lbq', bytes:542058, sha256:'f573bc8ac87589be1e7324349c72a5eb4956d47ec85dff288a0f923152106e51'}),
]);

// 宣言されたサイズに達しても、余分なデータがないことを確認する。
export async function readExact(response, file) {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (!response.body) throw new Error('Missing response body');
  const bytes = new Uint8Array(file.bytes);
  const stream = response.body.getReader();
  let position = 0;
  try {
    for (;;) {
      const {done,value} = await stream.read();
      if (done) break;
      if (value.length > bytes.length - position) throw new Error('Invalid download size');
      bytes.set(value, position);
      position += value.length;
    }
  } catch (error) {
    await stream.cancel().catch(() => {});
    throw error;
  } finally {
    stream.releaseLock();
  }
  if (position !== file.bytes) throw new Error('Invalid download size');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, n => n.toString(16).padStart(2,'0')).join('') !== file.sha256) {
    throw new Error('Invalid SHA-256');
  }
  return bytes.buffer;
}

async function fetchFixed(file, signal) {
  const response = await fetch(`${SOURCE}/resolve/${REVISION}/${file.path}`,
    {mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',signal});
  if (new URL(response.url).protocol !== 'https:') throw new Error('Invalid response origin');
  return response;
}

export async function acquirePack({files=FILES, fetchFile=fetchFixed, probe,save}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const [dictionary,model] = await Promise.all(files.map(async file =>
      readExact(await fetchFile(file,controller.signal),file)));
    const pack={revision:REVISION,dictionary,model};
    await probe(pack);
    await save(pack);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
