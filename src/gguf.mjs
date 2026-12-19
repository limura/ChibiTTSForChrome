export const maxModelBytes = 32 * 1024 * 1024;

export function inspectGguf(buffer) {
  if (buffer.byteLength < 24 || buffer.byteLength > maxModelBytes) {
    throw new Error('GGUF のファイルサイズが対象範囲外です（上限 32 MiB）。');
  }
  const view = new DataView(buffer);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let offset = 0;
  const take = size => {
    if (size > view.byteLength - offset) throw new Error('GGUF ファイルが途中で切れています。');
    const start = offset;
    offset += size;
    return start;
  };
  const uint = () => view.getUint32(take(4), true);
  const bounded = limit => {
    const value = view.getBigUint64(take(8), true);
    if (value > BigInt(limit)) throw new Error('GGUF ヘッダーの値が上限を超えています。');
    return Number(value);
  };
  const string = () => {
    const length = bounded(65536);
    return decoder.decode(new Uint8Array(buffer, take(length), length));
  };
  const scalarSizes = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8];
  function readValue(type, inArray = false) {
    if (type === 4) return uint();
    if (type === 8) return string();
    if (type === 9 && !inArray) {
      const elementType = uint();
      const count = bounded(8192);
      return Array.from({ length: count }, () => readValue(elementType, true));
    }
    const size = scalarSizes[type];
    if (!size) throw new Error('GGUF のメタデータ型に対応していません。');
    take(size);
  }

  if (uint() !== 0x46554747 || uint() !== 3) throw new Error('GGUF v3 ファイルを選択してください。');
  const tensorCount = bounded(1024);
  const metadataCount = bounded(256);
  const metadata = new Map();
  for (let i = 0; i < metadataCount; i++) {
    const key = string();
    if (metadata.has(key)) throw new Error('GGUF のメタデータキーが重複しています。');
    metadata.set(key, readValue(uint()));
  }
  if (metadata.get('general.architecture') !== 'chibi-tts' ||
      metadata.get('chibi.layout') !== 2 ||
      metadata.get('chibi-tts.input.layout') !== 'ja-l1-1') {
    throw new Error('chibi-tts レイアウト2に対応する GGUF を選択してください。');
  }
  const alignment = metadata.get('general.alignment') ?? 32;
  const voices = metadata.get('chibi-tts.voices');
  const sampleRate = metadata.get('chibi-tts.sample_rate');
  if (![16, 32, 64, 128].includes(alignment) || sampleRate !== 24000 ||
      !Array.isArray(voices) || !voices.length || voices.length > 128 ||
      voices.some(voice => typeof voice !== 'string' || !voice.trim() || voice.length > 128)) {
    throw new Error('chibi-tts の話者情報またはモデル設定が無効です。');
  }

  const types = new Set();
  const tensors = new Map();
  const blockSizes = new Map([[0, [1, 4]], [3, [32, 20]], [8, [32, 34]]]);
  for (let i = 0; i < tensorCount; i++) {
    const name = string();
    const count = uint();
    if (!name || tensors.has(name) || count < 1 || count > 4) {
      throw new Error('GGUF のテンソル情報が無効です。');
    }
    const dims = Array.from({ length: count }, () => bounded(maxModelBytes));
    const type = uint();
    const start = bounded(maxModelBytes);
    const block = blockSizes.get(type);
    if (!block) throw new Error('Int4（Q4_1）と Int8（Q8_0）のモデルに対応しています。');
    const [elementsPerBlock, bytesPerBlock] = block;
    const size = dims.reduce((length, dimension) => length * dimension, bytesPerBlock) / elementsPerBlock;
    if (start % alignment || dims[0] % elementsPerBlock || !size || size > maxModelBytes) {
      throw new Error('GGUF のテンソルサイズまたは配置が無効です。');
    }
    tensors.set(name, { start, end: start + size });
    types.add(type);
  }
  const dataStart = Math.ceil(offset / alignment) * alignment;
  let end = 0;
  for (const tensor of [...tensors.values()].sort((a, b) => a.start - b.start)) {
    if (tensor.start < end || dataStart + tensor.end > view.byteLength) {
      throw new Error('GGUF のテンソルが重複しているか、ファイルが途中で切れています。');
    }
    end = tensor.end;
  }
  if (types.has(3) === types.has(8)) {
    throw new Error('Int4 または Int8 の量子化モデルを選択してください。');
  }
  return { voices, sampleRate, quantization: types.has(3) ? 'Int4' : 'Int8' };
}
