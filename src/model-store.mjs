let database;

function openDatabase() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('chibi-tts-models', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('models', { keyPath: 'id' });
      request.result.createObjectStore('files');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => {
    database = undefined;
    throw error;
  });
  return database;
}

function resultOf(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function read(store, key) {
  const db = await openDatabase();
  const records = db.transaction(store).objectStore(store);
  return resultOf(key === undefined ? records.getAll() : records.get(key));
}

async function write(stores, operation) {
  const db = await openDatabase();
  const tx = db.transaction(stores, 'readwrite');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error('モデルの保存を中断しました。'));
  });
  try {
    await Promise.all([operation(tx), done]);
  } catch (error) {
    try { tx.abort(); } catch { /* すでに完了または中断したトランザクション */ }
    throw error;
  }
}

export const listModels = () => read('models');
export const getModel = id => read('models', id);
export const getModelFile = id => read('files', id);

export async function addModel(model, buffer) {
  await write(['models', 'files'], tx => {
    tx.objectStore('models').add(model);
    tx.objectStore('files').add(buffer, model.id);
  });
}

export async function updateVoice(modelId, index, update) {
  await write(['models'], async tx => {
    const store = tx.objectStore('models');
    const model = await resultOf(store.get(modelId));
    const voice = model?.voices[index];
    if (!voice) throw new Error('話者が見つかりません。');
    if (update.displayName !== undefined) {
      const name = update.displayName.trim();
      if (!name || name.length > 128) throw new Error('表示名は1〜128文字で指定してください。');
      voice.displayName = name;
    }
    if (update.hidden !== undefined) voice.hidden = update.hidden;
    store.put(model);
  });
}

export async function deleteModel(id) {
  await write(['models', 'files'], tx => {
    tx.objectStore('models').delete(id);
    tx.objectStore('files').delete(id);
  });
}

export async function updateModel(id, mutate) {
  let model;
  await write(['models'], async tx => {
    const store=tx.objectStore('models');
    model=await resultOf(store.get(id));
    if(!model) throw new Error('モデルが見つかりません。');
    mutate(model);
    store.put(model);
  });
  return model;
}
