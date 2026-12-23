import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recoverUtterances, hasSpeakableText } from '../src/speech-recovery.mjs';
import { splitText } from '../src/text-chunks.mjs';

test('正常な文は分割せず一度だけ読み変換する', () => {
  const calls = [];
  const result = recoverUtterances('普通の文章。', (text, depth) => {
    calls.push([text, depth]); return [text];
  });
  assert.deepEqual(result, ['普通の文章。']);
  assert.deepEqual(calls, [['普通の文章。', 0]]);
});

test('失敗した側だけを分割し、成功した部分を順番通り残す', () => {
  const input = 'RDIMMでは14.4GT/s以上を狙う。';
  const calls = [];
  const result = recoverUtterances(input, (text, depth) => {
    calls.push({text,depth}); return depth === 0 ? [] : [text];
  });
  assert.equal(result.join(''), input);
  assert.equal(calls.length, 3);
  assert.ok(result.every(part=>part.isWellFormed()));
});

test('全て失敗しても読み変換は最初の1回と追加6回まで', () => {
  let calls=0;
  const text = '読めない単語を '.repeat(30);
  assert.deepEqual(recoverUtterances(text, () => {calls++;return [];}), []);
  assert.equal(calls,7);
});

test('発音する内容のない記号は読み変換しない', () => {
  const text = 'ー　…… _ 。 ― － ｰ '.repeat(100);
  assert.equal(hasSpeakableText(text), false);
  assert.deepEqual(recoverUtterances(text, ()=>assert.fail('読み変換しない')),[]);
  assert.deepEqual([...splitText(text,120,{skipUnpronounceable:true})],[]);
  const original=text+'ここから読みます。';
  const chunks=[...splitText(original,120,{skipUnpronounceable:true})];
  assert.ok(chunks.length > 0);
  assert.ok(chunks.every(c=>hasSpeakableText(c.text)));
  for (const c of chunks) assert.equal(original.slice(c.index,c.index+c.text.length),c.text);
});

test('読み変換以外の例外は握り潰さず、再試行しない', () => {
  let calls=0;
  assert.throws(()=>recoverUtterances('こんにちは。',()=>{calls++;throw Error('WASM failed');}), /WASM failed/);
  assert.equal(calls,1);
});


test('英数字と単位の途中で分けない', () => {
  const text='RDIMMでは14.4GT/s以上を狙うことになっている。';
  const pieces=recoverUtterances(text,(part,depth)=>depth===0?[]:[part]);
  assert.equal(pieces.join(''),text);
  assert.ok(pieces.some(part=>part.includes('14.4GT/s')));
});

test('読み変換できない枝だけ諦め、成功した枝は残す', () => {
  const result=recoverUtterances('失敗失敗失敗。成功成功成功。',part=>part.includes('失敗')?[]:[part]);
  assert.ok(result.join('').includes('成功'));
  assert.ok(!result.join('').includes('失敗'));
});
