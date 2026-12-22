import { acquirePack, SOURCE, REVISION } from './lexibit-data.mjs';
import { getLexibitState, saveLexibitPack, setLexibitEnabled, removeLexibitPack } from './lexibit-store.mjs';
import { probeLexibitPack } from './lexibit-reader.mjs';

const labels = {
  ja:['読み方とアクセント','既定：chibi-yomi','LexiBit-Yomiを使う','LexiBit-Yomiを取得して使う（約1.85 MB）','LexiBitのデータを削除','出典・ライセンス','辞書とモデルはCC BY-SA 4.0です。','取得・検証中…','設定を変更できませんでした。もう一度お試しください。','LexiBit-Yomiに切り替えると、声はそのままで、漢字や数字の読み方・アクセントが変わります。'],
  en:['Reading and accent','Default: chibi-yomi','Use LexiBit-Yomi','Download and use LexiBit-Yomi (about 1.85 MB)','Remove LexiBit data','Source and license','The dictionary and model are CC BY-SA 4.0.','Downloading and verifying…','Could not change settings. Please try again.','Switching to LexiBit-Yomi changes how kanji and numbers are read and accented, without changing the voice.'],
  zh_CN:['读音和重音','默认：chibi-yomi','使用 LexiBit-Yomi','下载并使用 LexiBit-Yomi（约 1.85 MB）','删除 LexiBit 数据','出处和许可','词典和模型采用 CC BY-SA 4.0。','正在下载和验证…','无法更改设置，请重试。','切换到 LexiBit-Yomi 后，声音不变，但汉字和数字的读音及重音会改变。'],
  zh_TW:['讀音和重音','預設：chibi-yomi','使用 LexiBit-Yomi','下載並使用 LexiBit-Yomi（約 1.85 MB）','刪除 LexiBit 資料','出處和授權','字典和模型採用 CC BY-SA 4.0。','正在下載和驗證…','無法更改設定，請重試。','切換到 LexiBit-Yomi 後，聲音不變，但漢字和數字的讀音及重音會改變。'],
};

export async function mountLexibitOptions() {
  const voiceFields=document.querySelector('#chibiVoiceFields');
  if (!voiceFields) return;
  const lang=chrome.i18n.getUILanguage?.() ?? 'en';
  const [title,standard,use,install,remove,credit,notice,loading,failed,description]=
    labels[lang.replace('-','_')] ?? labels[lang.split('-')[0]] ?? labels.en;
  const section=document.createElement('fieldset');
  section.id='lexibitSettings';
  const heading=document.createElement('legend');
  heading.textContent=title;
  const toggle=document.createElement('input');
  toggle.id='lexibitEnabled';
  toggle.type='checkbox';
  const label=document.createElement('label');
  label.append(toggle,' ',use);
  const introduction=document.createElement('p');
  introduction.textContent=description;
  const details=document.createElement('p');
  const link=document.createElement('a');
  link.href=new URL('../lexibit/ATTRIBUTION.txt',import.meta.url).href;
  link.target='_blank';
  link.rel='noopener';
  link.textContent=credit;
  details.append(notice,' ',link);
  const source=document.createElement('a');
  source.href=`${SOURCE}/tree/${REVISION}`;
  source.target='_blank';
  source.rel='noopener';
  source.textContent='Hugging Face';
  details.append(' · ',source);
  const download=document.createElement('button');
  download.type='button';
  download.id='lexibitDownload';
  download.textContent=install;
  const erase=document.createElement('button');
  erase.type='button';
  erase.id='lexibitRemove';
  erase.textContent=remove;
  const current=document.createElement('span');
  const status=document.createElement('span');
  status.setAttribute('role','status');
  section.append(heading,current,' ',label,introduction,details,download,erase,' ',status);
  voiceFields.append(section);

  async function refresh() {
    const state=await getLexibitState();
    toggle.checked=state.enabled;
    label.hidden=!state.installed;
    download.hidden=state.installed;
    erase.hidden=!state.installed;
    current.textContent=state.enabled?'LexiBit-Yomi Fast':standard;
  }
  async function change(operation, pending='') {
    toggle.disabled=download.disabled=erase.disabled=true;
    status.textContent=pending;
    try {
      await operation();
      status.textContent='';
    } catch {
      status.textContent=failed;
    } finally {
      try {
        await refresh();
        toggle.disabled=download.disabled=erase.disabled=false;
      } catch {
        status.textContent=failed;
      }
    }
  }
  download.addEventListener('click',()=>change(()=>acquirePack({probe:probeLexibitPack,save:saveLexibitPack}),loading));
  toggle.addEventListener('change',()=>change(()=>setLexibitEnabled(toggle.checked)));
  erase.addEventListener('click',()=>change(removeLexibitPack));
  await change(async()=>{});
}
