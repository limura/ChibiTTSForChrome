export function* splitText(text, maxLength = 120) {
  const segmenter = new Intl.Segmenter('ja', { granularity: 'sentence' });
  for (const { segment, index } of segmenter.segment(text)) {
    let start = 0;
    while (segment.length - start > maxLength) {
      const window = segment.slice(start, start + maxLength);
      const separator = Math.max(window.lastIndexOf('、'), window.lastIndexOf('，'), window.lastIndexOf(' '));
      let length = separator >= maxLength / 2 ? separator + 1 : maxLength;
      const last = window.charCodeAt(length - 1);
      if (last >= 0xd800 && last <= 0xdbff) length--;
      const part = segment.slice(start, start + length);
      if (part.trim()) yield { text: part, index: index + start };
      start += length;
    }
    const rest = segment.slice(start);
    if (rest.trim()) yield { text: rest, index: index + start };
  }
}
