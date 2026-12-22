import { REVISION } from './lexibit-data.mjs';

// 設定とデータを同じトランザクションに保存する。別端末の同期設定には入れない。
function access(mode, operate) {
  return new Promise((resolve,reject) => {
    const open=indexedDB.open('chibi-lexibit',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('assets');
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      const tx=db.transaction('assets',mode);
      const result=operate(tx.objectStore('assets'));
      tx.oncomplete=()=>{db.close();resolve(result?.result);};
      tx.onabort=()=>{db.close();reject(tx.error ?? Error('Storage transaction failed'));};
    };
  });
}
const defaults=()=>({revision:REVISION,installed:false,enabled:false});
export async function getLexibitState() {
  const state=await access('readonly',store=>store.get('state'));
  return state?.revision===REVISION ? state : defaults();
}
export function getLexibitPack() {
  return access('readonly',store=>store.get('pack'));
}
export function saveLexibitPack(pack) {
  return access('readwrite',store=>{
    store.put(pack,'pack');
    store.put({revision:REVISION,installed:true,enabled:true},'state');
  });
}
export function setLexibitEnabled(enabled) {
  return access('readwrite',store=>{
    const request=store.get('state');
    request.onsuccess=()=>{
      const state=request.result;
      if (state?.revision!==REVISION || !state.installed) return;
      store.put({...state,enabled:Boolean(enabled)},'state');
    };
  });
}
export function removeLexibitPack() {
  return access('readwrite',store=>{
    store.delete('pack');
    store.delete('state');
  });
}
