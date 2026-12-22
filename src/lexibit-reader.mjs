import { REVISION, FILES } from './lexibit-data.mjs';
import { getLexibitPack, getLexibitState } from './lexibit-store.mjs';

export async function buildLexibitReader(pack) {
  if (pack?.revision!==REVISION || pack.dictionary?.byteLength!==FILES[0].bytes ||
      pack.model?.byteLength!==FILES[1].bytes) throw new Error('Missing LexiBit data');
  const [{createYomi},{lexibitToLayer1},{layer1}]=await Promise.all([
    import('../lexibit/lexibit.mjs'),import('../lexibit/bridge.mjs'),import('../runtime/js/tts.mjs'),
  ]);
  const yomi=await createYomi({
    wasm:new URL('../lexibit/lexibit.wasm',import.meta.url).href,
    dictionary:pack.dictionary,model:pack.model,
  });
  return {read_layer1:sentence=>lexibitToLayer1(yomi.read(sentence),sentence,layer1)};
}

export async function probeLexibitPack(pack) {
  const reader=await buildLexibitReader(pack);
  const {symbols,pitch}=reader.read_layer1('ケーキの1/4を食べた。');
  if (symbols.length<3 || symbols.length!==pitch.length ||
      symbols[0]!=='<bos>' || symbols.at(-1)!=='<eos>') throw new Error('Invalid LexiBit output');
}

let lexibit;
export async function activeLexibitReader() {
  try {
    if (!(await getLexibitState()).enabled) {
      lexibit=undefined;
      return undefined;
    }
    lexibit ??= getLexibitPack().then(buildLexibitReader);
    return await lexibit;
  } catch {
    // データを消したり読み込めなくなった場合、読み上げ自体は止めない。
    lexibit=undefined;
    return undefined;
  }
}
