const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

require.extensions['.ts'] = (loaded, filename) => {
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    fileName: filename
  });
  loaded._compile(compiled.outputText, filename);
};

const { ModelCacheManager } = require('../src/engine/modelCache.ts');

// tesseract.js（idb-keyval）が使う IndexedDB の最小限の代替。
// 成功イベントは実ブラウザと同様に非同期タスクで通知する。
function createFakeIndexedDb() {
  const databases = new Map();
  const later = (fn) => setTimeout(fn, 0);

  function makeRequest(tx, run) {
    const request = { result: undefined, error: null, onsuccess: null, onerror: null };
    if (tx) tx.pending++;
    later(() => {
      request.result = run();
      request.onsuccess?.();
      if (tx) tx.finish();
    });
    return request;
  }

  function makeDb(name) {
    const stores = databases.get(name);
    return {
      objectStoreNames: { contains: (store) => stores.has(store) },
      createObjectStore: (store) => { stores.set(store, new Map()); },
      close() {},
      transaction(storeName) {
        const tx = {
          pending: 0,
          oncomplete: null,
          onerror: null,
          onabort: null,
          finish() {
            this.pending--;
            later(() => { if (this.pending === 0) this.oncomplete?.(); });
          },
          objectStore() {
            const data = stores.get(storeName);
            return {
              getAllKeys: () => makeRequest(tx, () => [...data.keys()]),
              get: (key) => makeRequest(tx, () => data.get(key)),
              delete: (key) => makeRequest(tx, () => { data.delete(key); })
            };
          }
        };
        return tx;
      }
    };
  }

  return {
    databases,
    open(name) {
      const request = { result: undefined, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      later(() => {
        const isNew = !databases.has(name);
        if (isNew) databases.set(name, new Map());
        request.result = makeDb(name);
        if (isNew) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    }
  };
}

function seed(fakeDb, entries) {
  fakeDb.databases.set('keyval-store', new Map([['keyval', new Map(entries)]]));
}

let passed = 0;
async function test(name, fn) {
  try {
    global.indexedDB = createFakeIndexedDb();
    await fn(global.indexedDB);
    passed++;
    process.stdout.write('.');
  } catch (error) {
    process.exitCode = 1;
    console.error(`\nFAIL: ${name}`);
    console.error(error);
  }
}

(async () => {
  await test('未取得なら0件を返し、tesseract.js が保存できるようにストアを作成する', async (fakeDb) => {
    const stats = await ModelCacheManager.getCacheStorageStats();
    assert.equal(stats.totalBytes, 0);
    assert.equal(stats.itemsCount, 0);
    assert.equal(stats.models.ocr.isCached, false);
    assert.deepEqual(stats.models.ocr.languages, []);
    assert.equal(fakeDb.databases.get('keyval-store').has('keyval'), true);
  });

  await test('日本語・英語の両方があれば保存済みとし、容量を合算する', async (fakeDb) => {
    seed(fakeDb, [
      ['./jpn.traineddata', new Uint8Array(3_000)],
      ['./eng.traineddata', new Uint8Array(5_000)],
      ['unrelated-key', new Uint8Array(9_999)]
    ]);
    const stats = await ModelCacheManager.getCacheStorageStats();
    assert.equal(stats.models.ocr.isCached, true);
    assert.equal(stats.models.ocr.sizeBytes, 8_000);
    assert.equal(stats.totalBytes, 8_000);
    assert.equal(stats.itemsCount, 2);
    assert.deepEqual([...stats.models.ocr.languages].sort(), ['eng', 'jpn']);
  });

  await test('片方の言語しかなければ保存済みにしない', async (fakeDb) => {
    seed(fakeDb, [['./jpn.traineddata', new Uint8Array(3_000)]]);
    const stats = await ModelCacheManager.getCacheStorageStats();
    assert.equal(stats.models.ocr.isCached, false);
    assert.deepEqual(stats.models.ocr.languages, ['jpn']);
    assert.equal(stats.models.ocr.sizeBytes, 3_000);
  });

  await test('削除はOCR言語データだけを消し、他のキーは残す', async (fakeDb) => {
    seed(fakeDb, [
      ['./jpn.traineddata', new Uint8Array(3_000)],
      ['./eng.traineddata', new Uint8Array(5_000)],
      ['unrelated-key', 'keep']
    ]);
    assert.equal(await ModelCacheManager.clearAll(), true);
    const store = fakeDb.databases.get('keyval-store').get('keyval');
    assert.deepEqual([...store.keys()], ['unrelated-key']);
    const stats = await ModelCacheManager.getCacheStorageStats();
    assert.equal(stats.models.ocr.isCached, false);
    assert.equal(stats.totalBytes, 0);
  });

  await test('IndexedDB が使えない環境では空の結果と削除失敗を返す', async () => {
    delete global.indexedDB;
    const stats = await ModelCacheManager.getCacheStorageStats();
    assert.equal(stats.models.ocr.isCached, false);
    assert.equal(await ModelCacheManager.clearAll(), false);
  });

  await test('顔検出データ（Cache Storage）の容量をOCRと合算し、削除できる', async (fakeDb) => {
    seed(fakeDb, [
      ['./jpn.traineddata', new Uint8Array(3_000)],
      ['./eng.traineddata', new Uint8Array(5_000)]
    ]);
    // Cache Storage の最小限の代替（content-length 付きの応答を保存）
    const stores = new Map();
    global.caches = {
      has: async (name) => stores.has(name),
      open: async (name) => {
        if (!stores.has(name)) stores.set(name, new Map());
        const store = stores.get(name);
        return {
          keys: async () => [...store.keys()].map((url) => ({ url })),
          match: async (request) => store.get(request.url ?? request)
        };
      },
      delete: async (name) => stores.delete(name)
    };
    try {
      let stats = await ModelCacheManager.getCacheStorageStats();
      assert.equal(stats.models.face.isCached, false, '未取得');
      assert.equal(stats.totalBytes, 8_000);

      const response = (size) => new Response(new Uint8Array(size), { headers: { 'content-length': String(size) } });
      stores.set('kuronuri-face-detector-v1', new Map([
        ['https://example.test/assets/vision_wasm_internal.wasm', response(12_000)],
        ['https://example.test/models/blaze_face_short_range.tflite', response(2_000)]
      ]));
      stats = await ModelCacheManager.getCacheStorageStats();
      assert.equal(stats.models.face.isCached, true, 'WASM とモデルがそろえば保存済み');
      assert.equal(stats.models.face.sizeBytes, 14_000);
      assert.equal(stats.totalBytes, 22_000, 'OCRと合算する');
      assert.equal(stats.models.ocr.sizeBytes, 8_000, 'OCRの容量は別に出す');

      assert.equal(await ModelCacheManager.clearFaceData(), true);
      stats = await ModelCacheManager.getCacheStorageStats();
      assert.equal(stats.models.face.isCached, false, '削除後は未取得');
      assert.equal(stats.models.ocr.isCached, true, '顔検出データの削除はOCRに影響しない');
    } finally {
      delete global.caches;
    }
  });

  if (!process.exitCode) process.stdout.write(`\n${passed} OCR language / face data cache checks passed.\n`);
})();
