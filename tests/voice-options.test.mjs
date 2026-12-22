import test from 'node:test';
import assert from 'node:assert/strict';
import { voiceOptions, sortCatalogEntries } from '../src/voice-options.mjs';

const model=(id,fileName,voices)=>({id,fileName,voices:voices.map((v,i)=>({id:id+':'+i,displayName:v.name??v,hidden:v.hidden??false}))});
test('一意な話者名は名前だけで表示し、非表示の話者は除外する',()=>{
 const m=model('1234567890','女性 妖艶なお姉さん 1',['女性 妖艶なお姉さん 1',{name:'mio',hidden:true},'別の声']);
 assert.deepEqual(voiceOptions([m]),[
  {id:'mio',label:'mio'},{id:'yamato',label:'yamato'},
  {id:'1234567890:0',label:'女性 妖艶なお姉さん 1'},{id:'1234567890:2',label:'別の声'}
 ]);
});
test('同名の話者のみ補足し、モデル・標準話者・同一モデル内の重複を識別する',()=>{
 const a=model('1234567890','同じ声',['同じ声','同じ声','mio']);
 const b=model('abcdef9876','別ファイル.gguf',['同じ声']);
 const rows=voiceOptions([a,b]);
 assert.equal(rows[0].label,'mio');
 assert.equal(rows[1].label,'yamato');
 assert.equal(new Set(rows.map(v=>v.label)).size,rows.length);
 assert.ok(rows.find(v=>v.id==='1234567890:0').label.startsWith('同じ声 [12345678'));
 assert.match(rows.find(v=>v.id==='1234567890:2').label,/mio.*12345678/);
 assert.match(rows.find(v=>v.id==='abcdef9876:0').label,/同じ声.*別ファイル\.gguf.*abcdef98/);
});

test('名前順: 標準、手動/改名済み、カタログ名のままの声（数字は自然順）',()=>{
 const fromCatalog=(id, name, displayName=name)=>({
  id,fileName:name,catalogOnly:true,catalog:{voiceID:'speaker',name},
  voices:[{id:id+':0',originalName:'speaker',displayName,hidden:false}],
 });
 const unrenamed2=fromCatalog('22222222','女性 子供2');
 const unrenamed10=fromCatalog('11111111','女性 子供10');
 const renamed=fromCatalog('33333333','男性 ナレーター','あい');
 const imported=model('44444444','test.gguf',['さくら','かえで']);
 const existing=fromCatalog('55555555','女性 子供1');delete existing.catalog.name;
 assert.deepEqual(voiceOptions([unrenamed10,imported,unrenamed2,renamed,existing]).map(v=>v.label),
  ['mio','yamato','あい','かえで','さくら','女性 子供1','女性 子供2','女性 子供10']);
});

test('取得カタログは名前で自然順にソートする',()=>{
 const entries=[{id:'c',name:'男性 子供10'},{id:'b',name:'男性 子供2'},{id:'a',name:'女性 高齢1'}];
 assert.deepEqual(sortCatalogEntries(entries).map(v=>v.id),['a','b','c']);
 assert.equal(entries[0].id,'c');
});
