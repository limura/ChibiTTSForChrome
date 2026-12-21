import test from 'node:test';
import assert from 'node:assert/strict';
import { mountChibiOptions } from '../src/options-panel.mjs';

test('offscreen がなくても呼び出し側の再生経路があれば設定を表示する', async () => {
  const field = () => ({hidden:true, value:'', addEventListener(){}, querySelector(){return {};}});
  const form=field(), engine=field(), voices=field(), fields=field(), notice=field();
  globalThis.chrome = { runtime:{}, i18n:{getMessage:key=>key} };
  globalThis.document = {
    querySelector: key=>({'#chibiSettings':form,'#speechEngine':engine,'#chibiVoice':voices,'#chibiVoiceFields':fields,'#chibiNotice':notice})[key],
    querySelectorAll:()=>[],
  };
  const storage={get:async()=>({speechEngine:'chibi',chibiVoice:'mio'})};
  mountChibiOptions({storage,send:async()=>({}),supportsPlayback:true});
  await Promise.resolve();
  assert.equal(form.hidden,false);
  assert.equal(engine.value,'chibi');
});
