import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acquirePack, readExact } from '../src/lexibit-data.mjs';

const file = {path:'test', bytes:3, sha256:'039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81'};

test('固定サイズとSHA-256を検証し、超過と途中で切れた取得を拒否する', async () => {
  assert.deepEqual(new Uint8Array(await readExact(new Response(Uint8Array.of(1,2,3)), file)), Uint8Array.of(1,2,3));
  await assert.rejects(readExact(new Response(Uint8Array.of(1,2,3,4)), file), /size/);
  await assert.rejects(readExact(new Response(Uint8Array.of(1,2)), file), /size/);
  await assert.rejects(readExact(new Response(Uint8Array.of(1,2,4)), file), /SHA-256/);
});

test('取得の失敗時は切り替えず、一式の検証に成功した場合にだけ一度保存する', async () => {
  const writes=[];
  const good = () => new Response(Uint8Array.of(1,2,3));
  const deps={ files:[file,file], save:async data=>writes.push(data), probe:async()=>{} };
  await assert.rejects(acquirePack({...deps, fetchFile:async()=>new Response(null,{status:404})}), /404/);
  await assert.rejects(acquirePack({...deps, fetchFile:async()=>good(), probe: async()=>{throw Error('bad runtime');}}), /bad runtime/);
  assert.equal(writes.length,0);
  await acquirePack({...deps, fetchFile:async()=>good()});
  assert.equal(writes.length,1);
  assert.equal(writes[0].dictionary.byteLength,3);
  assert.equal(writes[0].model.byteLength,3);
});
