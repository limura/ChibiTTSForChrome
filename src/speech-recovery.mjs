// 長音符だけ（全角・半角）や句読点だけの区間は読み変換しない。
export function hasSpeakableText(text) {
  return /[\p{L}\p{N}]/u.test(text.replace(/[ーｰ]/g, ''));
}

let words, graphemes;
const MAX_SPLIT_DEPTH = 2;

function splitPosition(text) {
  const middle = text.length / 2;
  const asciiToken = /[A-Za-z0-9._/+-]/;
  const nearest = (segmenter, preserveAscii=false) => {
    let best = 0;
    for (const {index} of segmenter.segment(text)) {
      // 小数・英字・単位をひとかたまりにする（例: 14.4GT/s）。
      if (preserveAscii && index > 0 && asciiToken.test(text[index-1]) && asciiToken.test(text[index])) continue;
      if (index > 0 && (!best || Math.abs(index-middle) < Math.abs(best-middle))) best = index;
    }
    return best;
  };
  // 単語境界を優先し、独立した単語が長い場合でも書記素の途中では分割しない。
  return nearest(words ??= new Intl.Segmenter('ja',{granularity:'word'}),true)
    || nearest(graphemes ??= new Intl.Segmenter('ja',{granularity:'grapheme'}));
}

export function recoverUtterances(text, read, depth = 0) {
  if (!hasSpeakableText(text)) return [];
  const utterances = read(text, depth);
  if (utterances.length || depth >= MAX_SPLIT_DEPTH) return utterances;
  const at = splitPosition(text);
  if (!at) return [];
  // 成功した側をさらに分割しない。最大で7回（初回＋追加6回）の読み変換。
  return [
    ...recoverUtterances(text.slice(0, at), read, depth+1),
    ...recoverUtterances(text.slice(at), read, depth+1),
  ];
}
