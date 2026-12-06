/**
 * 端末内に保存されたOCR言語データ・顔検出データの状態確認・削除。
 *
 * tesseract.js は初回のOCR時に言語データを取得し、idb-keyval の既定ストア
 * （IndexedDB "keyval-store" / "keyval"）へ `./<言語>.traineddata` として保存する。
 * ここではそのストアを直接読み、設定画面に実際の保存状態と容量を表示する。
 * 顔検出データ（faceDetection.ts）は Cache Storage の FACE_DATA_CACHE に保存される。
 */

/** 顔検出データ（WASM・モデル）を保存する Cache Storage の名前。 */
export const FACE_DATA_CACHE = "kuronuri-face-detector-v1";

const OCR_DB_NAME = "keyval-store";
const OCR_STORE_NAME = "keyval";
const TRAINEDDATA_SUFFIX = ".traineddata";
/** ocr.ts の既定言語（jpn+eng）。両方そろって初めて「保存済み」とする。 */
export const OCR_REQUIRED_LANGUAGES = ["jpn", "eng"] as const;

export interface OcrLanguageCacheStats {
  isCached: boolean;
  sizeBytes: number;
  languages: string[];
}

export interface FaceDataCacheStats {
  isCached: boolean;
  sizeBytes: number;
  files: number;
}

export interface CacheStorageStats {
  totalBytes: number;
  itemsCount: number;
  models: { ocr: OcrLanguageCacheStats; face: FaceDataCacheStats };
}

function emptyFaceStats(): FaceDataCacheStats {
  return { isCached: false, sizeBytes: 0, files: 0 };
}

function emptyStats(): CacheStorageStats {
  return { totalBytes: 0, itemsCount: 0, models: { ocr: { isCached: false, sizeBytes: 0, languages: [] }, face: emptyFaceStats() } };
}

function byteLengthOf(value: unknown): number {
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (typeof Blob !== "undefined" && value instanceof Blob) return value.size;
  if (typeof value === "string") return value.length;
  return 0;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * idb-keyval と同じ手順でストアを開く。DBが未作成のときに空のDBだけを作ると、
 * 後から tesseract.js がストアを作れず保存に失敗するため、ストアも同時に作成する。
 */
function openOcrStore(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(OCR_DB_NAME);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(OCR_STORE_NAME)) {
        request.result.createObjectStore(OCR_STORE_NAME);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OCR_STORE_NAME)) {
        db.close();
        resolve(null);
        return;
      }
      resolve(db);
    };
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

function languageOf(key: IDBValidKey): string | null {
  if (typeof key !== "string" || !key.endsWith(TRAINEDDATA_SUFFIX)) return null;
  const name = key.slice(key.lastIndexOf("/") + 1, -TRAINEDDATA_SUFFIX.length);
  return name || null;
}

/** Cache Storage に保存した顔検出データの容量。WASM とモデルの2つがそろえば保存済み。 */
async function getFaceDataStats(): Promise<FaceDataCacheStats> {
  if (typeof caches === "undefined") return emptyFaceStats();
  try {
    if (!(await caches.has(FACE_DATA_CACHE))) return emptyFaceStats();
    const cache = await caches.open(FACE_DATA_CACHE);
    const requests = await cache.keys();
    let sizeBytes = 0;
    for (const request of requests) {
      const response = await cache.match(request);
      if (!response) continue;
      const length = Number(response.headers.get("content-length"));
      sizeBytes += length > 0 ? length : (await response.blob()).size;
    }
    return { isCached: requests.length >= 2, sizeBytes, files: requests.length };
  } catch (e) {
    console.warn("[ModelCacheManager] Failed to read face detection data:", e);
    return emptyFaceStats();
  }
}

export class ModelCacheManager {
  /** 保存済みのOCR言語データ・顔検出データの合計容量と内訳を取得する。 */
  static async getCacheStorageStats(): Promise<CacheStorageStats> {
    const ocrStats = await ModelCacheManager.getOcrStats();
    const face = await getFaceDataStats();
    return {
      totalBytes: ocrStats.totalBytes + face.sizeBytes,
      itemsCount: ocrStats.itemsCount + face.files,
      models: { ocr: ocrStats.models.ocr, face }
    };
  }

  /** 保存済みの顔検出データを削除する。次に顔の自動検出を使うときに再取得される。 */
  static async clearFaceData(): Promise<boolean> {
    if (typeof caches === "undefined") return true;
    try {
      await caches.delete(FACE_DATA_CACHE);
      return true;
    } catch (e) {
      console.warn("[ModelCacheManager] Failed to delete face detection data:", e);
      return false;
    }
  }

  private static async getOcrStats(): Promise<CacheStorageStats> {
    const db = await openOcrStore();
    if (!db) return emptyStats();
    try {
      const store = db.transaction(OCR_STORE_NAME, "readonly").objectStore(OCR_STORE_NAME);
      const keys = await requestToPromise(store.getAllKeys());
      const languages: string[] = [];
      let sizeBytes = 0;
      for (const key of keys) {
        const language = languageOf(key);
        if (!language) continue;
        sizeBytes += byteLengthOf(await requestToPromise(store.get(key)));
        languages.push(language);
      }
      const isCached = OCR_REQUIRED_LANGUAGES.every((language) => languages.includes(language));
      return {
        totalBytes: sizeBytes,
        itemsCount: languages.length,
        models: { ocr: { isCached, sizeBytes, languages }, face: emptyFaceStats() }
      };
    } catch (e) {
      console.warn("[ModelCacheManager] Failed to read OCR language data:", e);
      return emptyStats();
    } finally {
      db.close();
    }
  }

  /** 保存済みのOCR言語データを削除する。次回のOCR開始時に再取得される。 */
  static async clearAll(): Promise<boolean> {
    const db = await openOcrStore();
    if (!db) return false;
    try {
      const transaction = db.transaction(OCR_STORE_NAME, "readwrite");
      const store = transaction.objectStore(OCR_STORE_NAME);
      const keys = await requestToPromise(store.getAllKeys());
      for (const key of keys) {
        if (languageOf(key)) store.delete(key);
      }
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
      return true;
    } catch (e) {
      console.warn("[ModelCacheManager] Failed to delete OCR language data:", e);
      return false;
    } finally {
      db.close();
    }
  }
}
