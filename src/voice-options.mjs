// 話者IDは変更せず、一意の表示名には余分なファイル名やハッシュを付けない。
const names = new Intl.Collator('ja', {numeric:true, sensitivity:'base'});
export const compareVoiceNames = (a,b) => names.compare(a,b);
export function sortCatalogEntries(entries) {
  return [...entries].sort((a,b) => compareVoiceNames(a.name,b.name) || a.id.localeCompare(b.id));
}
export function voiceOptions(models) {
  const rows = [
    {id:'mio', name:'mio'},
    {id:'yamato', name:'yamato'},
    ...models.flatMap(model => model.voices.filter(voice => !voice.hidden).map(voice => ({
      id:voice.id, name:voice.displayName, fileName:model.fileName, modelID:model.id,
      originalCatalogName: voice.originalName === model.catalog?.voiceID &&
        voice.displayName === (model.catalog?.name ?? model.fileName) && Boolean(model.catalog),
    }))).sort((a,b) => Number(a.originalCatalogName)-Number(b.originalCatalogName) || compareVoiceNames(a.name,b.name) || a.id.localeCompare(b.id)),
  ];
  const counts = new Map();
  for (const row of rows) counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
  const used = new Set(rows.filter(row => !row.modelID || counts.get(row.name) === 1).map(row => row.name));
  return rows.map(row => {
    let label = row.name;
    if (row.modelID && counts.get(row.name) > 1) {
      const modelLabel = row.fileName && row.fileName !== row.name ? ' — ' + row.fileName : '';
      label = row.name + modelLabel + ' [' + row.modelID.slice(0,8) + ']';
      if (used.has(label)) {
        label = row.name + modelLabel + ' [' + row.modelID.slice(0,8) + ':' + row.id.split(':').at(-1) + ']';
        if (used.has(label)) label += ' (' + row.id + ')';
      }
      used.add(label);
    }
    return {id:row.id,label};
  });
}
