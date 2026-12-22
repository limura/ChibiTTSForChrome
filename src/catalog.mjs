import { inspectGguf } from './gguf.mjs';
import { importCatalogModel } from './import-model.mjs';

export const catalogURL = 'https://limura.github.io/NovelSpeaker-VoiceCatalog/catalog.json';
const cap = 16 * 1024 * 1024;
const hashRE = /^[0-9a-f]{64}$/;
const uuidRE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const valid = (condition, message = 'カタログのデータが無効です。') => { if (!condition) throw new Error(message); };
function string(value, max = 4096) {
  valid(typeof value === 'string' && value.length > 0 && value.length <= max);
  return value;
}
function version(value) {
  valid(typeof value === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value));
  return value.split('.').reduce((n, x) => n * 1000 + Number(x), 0);
}
function asset(value, id, type, suffix) {
  valid(value && Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= cap && hashRE.test(value.sha256));
  valid(value.url === 'assets/' + id + '/chibi-' + type + '-' + value.sha256.slice(0,16) + suffix);
  return {...value};
}
export function parseCatalog(data, runtimeVersion = '0.2.0') {
  valid(data?.schemaVersion === 1 && data.publicationStatus === 'published' && Array.isArray(data.voices) && data.voices.length <= 2000);
  const ids = new Set();
  return data.voices.flatMap(v => {
    const e = v?.engines?.['chibi-tts'];
    if (!e || v.terms?.status !== 'approved' || e.rightsStatus !== 'approved') return [];
    try {
      valid(uuidRE.test(v.id) && !ids.has(v.id));
      const model = asset(e.model, v.id, 'model', '.gguf');
      valid(model.format === 'chibi-tts-gguf/1' && /^[A-Za-z0-9_-]{1,64}$/.test(model.voiceID) && !['yamato','mio'].includes(model.voiceID));
      if (version(model.minimumRuntime) > version(runtimeVersion)) return [];
      const preview = asset(e.previewAudio, v.id, 'preview', '.wav');
      valid(e.license?.id === 'Apache-2.0' && e.license.url === 'licenses/chibi-tts/LICENSE.txt' && e.license.notice === 'licenses/chibi-tts/NOTICE.txt');
      const p = e.provenance;
      valid(p && p.quantization === 'Int4' && /^[0-9a-f]{40}$/.test(p.baseRevision)
        && hashRE.test(p.sourceVoiceSHA256) && p.sourceVoiceSHA256 === v.engines['irodori-tts']?.sha256
        && hashRE.test(p.checkpointSHA256) && p.candidateTrainingSentences === 700
        && Number.isSafeInteger(p.acceptedTrainingSentences) && p.acceptedTrainingSentences >= 500 && p.acceptedTrainingSentences <= 700
        && p.additionalSteps === 1000
        && p.baseModel === 'https://huggingface.co/simulacra-inc/chibi-tts'
        && p.teacherModel === 'https://huggingface.co/Aratako/Irodori-TTS-v4.1-Small'
        && p.teacherReferenceModel === 'https://huggingface.co/Aratako/Irodori-TTS-v4.1-Small-MF');
      const name = string(v.name,128);
      const description = typeof v.description === 'string' ? v.description.slice(0,4096) : '';
      const attributes = Object.fromEntries(Object.entries(v.attributes ?? {}).filter(([k,s]) => typeof s === 'string' && s.length <= 4096 && ['voice_role','voice_features','age_impression','gender_impression'].includes(k)));
      const terms = string(v.terms.text);
      ids.add(v.id);
      return [{id:v.id,name,description,attributes,terms,model,preview,license:{...e.license},provenance:{...p}}];
    } catch { return []; } // unsupported or malformed entries should not prevent valid ones.
  });
}
export function catalogEndpoint(url = catalogURL, development = false) {
  const u = new URL(url);
  if (!development) valid(u.href === catalogURL);
  else {
    const ip = u.hostname.split('.').map(Number);
    const local = u.hostname === 'localhost' || ip.length === 4 && ip.every(x=>Number.isInteger(x)&&x>=0&&x<=255) &&
      (ip[0] === 127 || ip[0] === 10 || ip[0] === 192 && ip[1] === 168 || ip[0] === 172 && ip[1]>=16 && ip[1]<=31);
    valid(local && ['http:','https:'].includes(u.protocol) && u.pathname.endsWith('/catalog.json') && !u.username && !u.password && !u.search && !u.hash);
  }
  return u;
}
export async function fetchBytes(base, path, maximum, {signal, fetcher = fetch} = {}) {
  const u = new URL(path,base);
  valid(u.origin === base.origin && u.pathname.startsWith(new URL('.',base).pathname));
  const response = await fetcher(u.href,{redirect:'error',credentials:'omit',cache:'no-store',signal});
  valid(response.ok && !response.redirected && (!response.url || response.url === u.href), 'ダウンロードできませんでした。');
  const length = response.headers.get('content-length');
  if (length !== null) valid(/^\d+$/.test(length) && Number(length)<=maximum);
  const reader = response.body?.getReader();
  valid(reader, 'ダウンロード内容がありません。');
  const chunks=[]; let total=0;
  try {
    while(true) {
      const {value,done}=await reader.read(); if(done) break;
      total+=value.byteLength; valid(total<=maximum); chunks.push(value);
    }
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
  const bytes = new Uint8Array(total); let offset=0;
  for(const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.byteLength; }
  return bytes.buffer;
}
export async function verifiedAsset(base, asset, options) {
  const bytes=await fetchBytes(base,asset.url,asset.bytes,options);
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
  valid(bytes.byteLength===asset.bytes && sha===asset.sha256,'取得したファイルのサイズまたはSHA-256が一致しません。');
  return bytes;
}
const decode=bytes=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
export async function loadCatalog(base,options) {
  return parseCatalog(JSON.parse(decode(await fetchBytes(base, base.href, 4*1024*1024,options))));
}
export async function loadLicense(base,entry,options) {
  const parts=await Promise.all([entry.license.url,entry.license.notice].map(path=>fetchBytes(base,path,128*1024,options).then(decode)));
  valid(parts[0].includes('Apache License') && parts[0].includes('Version 2.0') && parts[1].trim().length>0,'ライセンスを確認できませんでした。');
  return parts.join('\n\n');
}
export async function previewCatalog(base,entry,options) {
  const bytes=await verifiedAsset(base,entry.preview,options);
  const view=new DataView(bytes);
  valid(bytes.byteLength>=44 && view.getUint32(0,false)===0x52494646 && view.getUint32(8,false)===0x57415645 && view.getUint32(4,true)+8===bytes.byteLength);
  let pos=12,fmt=false,data=false;
  while(pos+8<=bytes.byteLength){
    const tag=view.getUint32(pos,false), size=view.getUint32(pos+4,true); pos+=8;
    valid(pos+size<=bytes.byteLength);
    if(tag===0x666d7420){valid(size>=16 && view.getUint16(pos,true)===1 && view.getUint16(pos+2,true)===1 && view.getUint32(pos+4,true)===24000 && view.getUint16(pos+14,true)===16);fmt=true;}
    if(tag===0x64617461){valid(size>0 && size%2===0);data=true;}
    pos+=size+(size%2);
  }
  valid(fmt && data && pos===bytes.byteLength);
  return bytes;
}
export async function importCatalog(base,entry,licenseText,options) {
  valid(typeof licenseText==='string' && licenseText.length>0);
  const bytes=await verifiedAsset(base,entry.model,options);
  const info=inspectGguf(bytes);
  valid(info.quantization===entry.provenance.quantization && info.voices.filter(v=>v===entry.model.voiceID).length===1);
  if(options?.signal?.aborted) throw options.signal.reason;
  return importCatalogModel(bytes,entry,licenseText,options?.signal);
}
