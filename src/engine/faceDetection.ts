/**
 * 写真に写った人の顔を、端末内で検出する（MediaPipe の BlazeFace 短距離版）。
 *
 * 画像は外部へ送らない。検出用のプログラム（WASM）とモデルはこのアプリと同じ場所から
 * 初回だけ読み込み、ブラウザの Cache Storage に保存して次回からはオフラインでも使う。
 * 小さな顔も拾えるよう、画像をタイルに分けて調べる（faceGeometry.ts）。
 */
import type { FaceDetector } from "@mediapipe/tasks-vision";
import wasmLoaderUrl from "@mediapipe/tasks-vision/vision_wasm_internal.js?url";
import wasmBinaryUrl from "@mediapipe/tasks-vision/vision_wasm_internal.wasm?url";
import {
  type FaceEllipse,
  type FaceTile,
  type FaceTilePlanOptions,
  type MergeFaceOptions,
  type MergedFace,
  type RawFaceDetection,
  faceToEllipse,
  isCutByTileEdge,
  mergeFaceDetections,
  planFaceTiles
} from "./faceGeometry";
import { FACE_DATA_CACHE } from "./modelCache";

const MODEL_URL = `${import.meta.env.BASE_URL}models/blaze_face_short_range.tflite`;

/** タイルを縮めて渡す大きさ（長辺のピクセル）。モデルは 128×128 で見るので、これで十分。 */
const TILE_PIXELS = 256;
const FULL_IMAGE_PIXELS = 640;

export type FaceDetectionProgress = (status: string, progress: number) => void;

function absoluteUrl(url: string): string {
  return new URL(url, location.href).href;
}

/** 今のアプリが使う検出データの URL。古い版の保存分を消すときの基準にする。 */
export function faceDataUrls(): string[] {
  return [absoluteUrl(wasmBinaryUrl), absoluteUrl(MODEL_URL)];
}

/** 応答を読み切る。大きさが分かれば読み込みの進み具合を知らせる。 */
async function readWithProgress(response: Response, onChunk?: (loaded: number, total: number) => void): Promise<Uint8Array> {
  const total = Number(response.headers.get("content-length")) || 0;
  if (!response.body || !onChunk) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onChunk(loaded, total);
  }
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** 保存済みならそれを使い、なければ取得して保存する。保存できない環境でも取得はする。 */
async function loadFaceData(url: string, onChunk?: (loaded: number, total: number) => void): Promise<Uint8Array> {
  const key = absoluteUrl(url);
  let cache: Cache | null = null;
  try {
    cache = typeof caches !== "undefined" ? await caches.open(FACE_DATA_CACHE) : null;
    const hit = await cache?.match(key);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  } catch (e) {
    console.warn("[faceDetection] Cache Storage is unavailable:", e);
    cache = null;
  }
  const response = await fetch(key);
  if (!response.ok) throw new Error(`顔検出データを取得できませんでした (HTTP ${response.status})`);
  const bytes = await readWithProgress(response, onChunk);
  if (cache) {
    try {
      await cache.put(key, new Response(bytes.slice().buffer, {
        headers: {
          "content-type": response.headers.get("content-type") || "application/octet-stream",
          "content-length": String(bytes.byteLength)
        }
      }));
    } catch (e) {
      console.warn("[faceDetection] Failed to store face data:", e);
    }
  }
  return bytes;
}

/** アプリの更新で URL が変わった古い検出データを消す。 */
async function pruneOldFaceData(): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    const keep = new Set(faceDataUrls());
    const cache = await caches.open(FACE_DATA_CACHE);
    for (const request of await cache.keys()) {
      if (!keep.has(request.url)) await cache.delete(request);
    }
  } catch {
    // 掃除できなくても検出には影響しない
  }
}

let detectorPromise: Promise<FaceDetector> | null = null;

async function createDetector(onProgress?: FaceDetectionProgress): Promise<FaceDetector> {
  onProgress?.("顔検出の準備をしています", 0.02);
  const vision = await import("@mediapipe/tasks-vision");
  void pruneOldFaceData();
  const report = (loaded: number, total: number) => {
    const mb = (loaded / (1024 * 1024)).toFixed(1);
    const status = total > 0
      ? `顔検出データを読み込んでいます（初回のみ）\n${mb} / ${(total / (1024 * 1024)).toFixed(1)} MB`
      : `顔検出データを読み込んでいます（初回のみ）\n${mb} MB`;
    onProgress?.(status, total > 0 ? 0.03 + 0.5 * (loaded / total) : 0.2);
  };
  const [wasmBytes, modelBytes] = await Promise.all([loadFaceData(wasmBinaryUrl, report), loadFaceData(MODEL_URL)]);
  onProgress?.("顔検出を起動しています", 0.55);
  const wasmBlobUrl = URL.createObjectURL(new Blob([wasmBytes.slice().buffer], { type: "application/wasm" }));
  try {
    return await vision.FaceDetector.createFromOptions(
      { wasmLoaderPath: wasmLoaderUrl, wasmBinaryPath: wasmBlobUrl },
      {
        baseOptions: { modelAssetBuffer: modelBytes, delegate: "CPU" },
        runningMode: "IMAGE",
        // 弱い候補も一度受け取り、複数のタイルで見つかったかを確かめてから採用する
        minDetectionConfidence: 0.4,
        minSuppressionThreshold: 0.3
      }
    );
  } finally {
    URL.revokeObjectURL(wasmBlobUrl);
  }
}

function getDetector(onProgress?: FaceDetectionProgress): Promise<FaceDetector> {
  if (!detectorPromise) {
    detectorPromise = createDetector(onProgress);
    // 失敗したら次の操作でもう一度試せるようにする（オフラインだった場合など）
    detectorPromise.catch(() => {
      detectorPromise = null;
    });
  }
  return detectorPromise;
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface FaceDetectionDetail {
  faces: FaceEllipse[];
  merged: MergedFace[];
  raw: RawFaceDetection[];
  tiles: FaceTile[];
  elapsedMs: number;
}

/** 顔を検出し、途中の結果（タイル・統合前の候補）も返す。 */
export async function detectFacesDetailed(
  image: HTMLImageElement | HTMLCanvasElement,
  onProgress?: FaceDetectionProgress,
  options: { tiles?: FaceTilePlanOptions; merge?: MergeFaceOptions } = {}
): Promise<FaceDetectionDetail> {
  const detector = await getDetector(onProgress);
  const width = image instanceof HTMLImageElement ? image.naturalWidth || image.width : image.width;
  const height = image instanceof HTMLImageElement ? image.naturalHeight || image.height : image.height;
  const tiles = planFaceTiles(width, height, options.tiles);
  const raw: RawFaceDetection[] = [];
  const started = performance.now();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx || !(width > 0 && height > 0)) return { faces: [], merged: [], raw, tiles, elapsedMs: 0 };

  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    const target = tile.level === 0 ? FULL_IMAGE_PIXELS : TILE_PIXELS;
    const scale = Math.min(tile.level === 0 ? 1 : 4, target / Math.max(tile.width, tile.height));
    const cw = Math.max(1, Math.round(tile.width * scale));
    const ch = Math.max(1, Math.round(tile.height * scale));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(image, tile.x, tile.y, tile.width, tile.height, 0, 0, cw, ch);
    const sx = tile.width / cw;
    const sy = tile.height / ch;
    for (const detection of detector.detect(canvas).detections) {
      const bb = detection.boundingBox;
      if (!bb || !(bb.width > 0 && bb.height > 0)) continue;
      const box = {
        x: tile.x + bb.originX * sx,
        y: tile.y + bb.originY * sy,
        width: bb.width * sx,
        height: bb.height * sy
      };
      if (tile.level > 0 && isCutByTileEdge(box, tile, width, height)) continue;
      raw.push({
        box,
        score: detection.categories[0]?.score ?? 0,
        keypoints: detection.keypoints.map((k) => ({ x: tile.x + k.x * tile.width, y: tile.y + k.y * tile.height })),
        level: tile.level,
        tileSize: Math.min(tile.width, tile.height)
      });
    }
    if (i % 6 === 5) {
      onProgress?.(`顔を探しています\n${i + 1} / ${tiles.length}`, 0.6 + 0.38 * ((i + 1) / tiles.length));
      await yieldToBrowser();
    }
  }

  const merged = mergeFaceDetections(raw, options.merge);
  return { faces: merged.map(faceToEllipse), merged, raw, tiles, elapsedMs: performance.now() - started };
}

/** 顔を覆う楕円の一覧を返す。 */
export async function detectFaces(
  image: HTMLImageElement | HTMLCanvasElement,
  onProgress?: FaceDetectionProgress
): Promise<FaceEllipse[]> {
  return (await detectFacesDetailed(image, onProgress)).faces;
}
