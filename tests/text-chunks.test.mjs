import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitText } from '../src/text-chunks.mjs';

test('文ごとの先頭位置を元の文字列の UTF-16 位置で返す', () => {
  const text = '一文目です。二文目です。最後です。';
  assert.deepEqual([...splitText(text)], [
    { text: '一文目です。', index: 0 },
    { text: '二文目です。', index: 6 },
    { text: '最後です。', index: 12 },
  ]);
});

test('長い一文を分割しても、句読点・サロゲートペアと元の位置を保つ', () => {
  const text = `${'甲'.repeat(90)}、${'乙'.repeat(119)}𠮷はい。`;
  const chunks = [...splitText(text)];
  assert.equal(chunks.map(chunk => chunk.text).join(''), text);
  assert.equal(chunks[0].text.at(-1), '、');
  for (const { text: part, index } of chunks) {
    assert.ok(part.length <= 120);
    assert.equal(part, text.slice(index, index + part.length));
    assert.equal(part.isWellFormed(), true);
  }
});
