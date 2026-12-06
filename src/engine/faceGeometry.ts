/**
 * 写真の顔検出（faceDetection.ts）で使う、ブラウザに依存しない計算。
 *
 * 顔検出モデル（BlazeFace 短距離版）は 128×128 に縮めた画像を見るため、
 * 集合写真のように顔が小さいと見逃す。画像を重なりのある正方形のタイルに分け、
 * 大きさを変えながら何度も調べてから、同じ顔の結果を一つにまとめる。
 */

export interface FaceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FacePoint {
  x: number;
  y: number;
}

/** 画像を調べる範囲。level 0 は画像全体、数字が大きいほど細かいタイル。 */
export interface FaceTile extends FaceRect {
  level: number;
}

/** 検出1件（画像座標）。keypoints は右目・左目・鼻・口・右耳・左耳の順（本人から見た左右）。 */
export interface RawFaceDetection {
  box: FaceRect;
  score: number;
  keypoints: FacePoint[];
  level: number;
  /** 見つけたタイルの短辺（画像のピクセル）。 */
  tileSize: number;
}

/** まとめた後の顔。support は同じ顔を見つけたタイルの数。 */
export interface MergedFace extends RawFaceDetection {
  support: number;
}

/** 顔を覆う楕円。rect は回転前の外接矩形、rotation は時計回りの角度（度）。 */
export interface FaceEllipse {
  rect: FaceRect;
  rotation: number;
  score: number;
}

export interface FaceTilePlanOptions {
  /** これより小さいタイルは作らない（画像のピクセル）。 */
  minTileSize?: number;
  /** タイル数の上限。超える細かさの段は調べない。 */
  maxTiles?: number;
  /** 隣のタイルとの重なり（タイルの一辺に対する割合）。境目の顔もどれかのタイルに収める。 */
  overlap?: number;
}

/**
 * 画像全体と、段階的に小さくした正方形タイルの一覧を作る。
 * タイルは重なりを持たせて敷き詰め、端のタイルは画像の端にそろえる。
 */
export function planFaceTiles(width: number, height: number, options: FaceTilePlanOptions = {}): FaceTile[] {
  const minTileSize = options.minTileSize ?? 140;
  const maxTiles = options.maxTiles ?? 400;
  const overlap = Math.min(0.75, Math.max(0.1, options.overlap ?? 0.4));
  if (!(width > 0 && height > 0)) return [];

  const tiles: FaceTile[] = [{ x: 0, y: 0, width, height, level: 0 }];
  let size = Math.min(width, height);
  // 正方形の画像なら全体と同じなので、一段小さいところから始める
  if (Math.max(width, height) / size < 1.2) size *= 0.5;

  for (let level = 1; size >= minTileSize; level++) {
    const stride = size * (1 - overlap);
    const nx = width <= size ? 1 : Math.ceil((width - size) / stride) + 1;
    const ny = height <= size ? 1 : Math.ceil((height - size) / stride) + 1;
    if (tiles.length + nx * ny > maxTiles) break;
    const tileW = Math.min(size, width);
    const tileH = Math.min(size, height);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        tiles.push({
          x: nx === 1 ? 0 : Math.round((i * (width - tileW)) / (nx - 1)),
          y: ny === 1 ? 0 : Math.round((j * (height - tileH)) / (ny - 1)),
          width: Math.round(tileW),
          height: Math.round(tileH),
          level
        });
      }
    }
    size *= 0.5;
  }
  return tiles;
}

/**
 * タイルの切れ目にかかった顔か。画像の端ではない辺に触れている顔は、
 * 隣のタイルに顔全体が写っているはずなので、ここでは使わない。
 */
export function isCutByTileEdge(box: FaceRect, tile: FaceRect, imageWidth: number, imageHeight: number): boolean {
  const margin = Math.max(2, Math.min(tile.width, tile.height) * 0.02);
  const left = box.x - tile.x < margin && tile.x > 0;
  const top = box.y - tile.y < margin && tile.y > 0;
  const right = tile.x + tile.width - (box.x + box.width) < margin && tile.x + tile.width < imageWidth;
  const bottom = tile.y + tile.height - (box.y + box.height) < margin && tile.y + tile.height < imageHeight;
  return left || top || right || bottom;
}

function overlapArea(a: FaceRect, b: FaceRect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** 同じ顔とみなす重なりか。大きさの違う段で見つけた結果もまとめられるよう、包含も見る。 */
export function isSameFace(a: FaceRect, b: FaceRect): boolean {
  const inter = overlapArea(a, b);
  if (inter <= 0) return false;
  const areaA = a.width * a.height;
  const areaB = b.width * b.height;
  const iou = inter / (areaA + areaB - inter);
  const containment = inter / Math.min(areaA, areaB);
  // 大きさが極端に違うもの（顔の中の目元だけ、など）は包含でもまとめる
  return iou >= 0.3 || containment >= 0.6;
}

export interface MergeFaceOptions {
  /** 1か所でしか見つからなくても採用する確からしさ。 */
  strongScore?: number;
  /** 複数のタイルで見つかったときに採用する確からしさ。 */
  supportedScore?: number;
  /** これより小さいタイル（画像のピクセル）の結果は、smallTileScore 以上だけを使う。 */
  smallTileSize?: number;
  smallTileScore?: number;
}

/**
 * 同じ顔の検出を一つにまとめる。確からしさの高い順に代表を決め、重なるものを吸収する。
 * 誤検出を減らすため、一度しか見つからない弱い候補は捨てる。
 * 原寸に近い細かいタイルでは服の柄や靴下を顔と見間違えやすいので、確かなものだけを使う。
 */
export function mergeFaceDetections(detections: RawFaceDetection[], options: MergeFaceOptions = {}): MergedFace[] {
  const strongScore = options.strongScore ?? 0.8;
  const supportedScore = options.supportedScore ?? 0.55;
  const smallTileSize = options.smallTileSize ?? 200;
  const smallTileScore = options.smallTileScore ?? 0.8;
  const sorted = detections
    .filter((d) => d.tileSize >= smallTileSize || d.score >= smallTileScore)
    .sort((a, b) => b.score - a.score);
  const clusters: MergedFace[] = [];
  for (const det of sorted) {
    const cluster = clusters.find((c) => isSameFace(c.box, det.box));
    if (cluster) {
      cluster.support++;
      continue;
    }
    clusters.push({ ...det, keypoints: det.keypoints.map((p) => ({ ...p })), support: 1 });
  }
  return clusters.filter((c) => c.score >= strongScore || (c.support >= 2 && c.score >= supportedScore));
}

/** 目の並びから顔の傾き（度、時計回りが正）。目が取れなければ 0。 */
export function faceRollDegrees(keypoints: FacePoint[]): number {
  const rightEye = keypoints[0];
  const leftEye = keypoints[1];
  if (!rightEye || !leftEye) return 0;
  const dx = leftEye.x - rightEye.x;
  const dy = leftEye.y - rightEye.y;
  if (Math.hypot(dx, dy) < 1e-6) return 0;
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

/** この角度より小さい傾きは、まっすぐの楕円にする（見た目を整え、つまみを扱いやすくする）。 */
const MIN_ROLL_DEGREES = 4;

/**
 * 顔の大きさ（BlazeFace の枠の一辺に相当）。傾いた顔では枠が小さめに出るため、
 * 回転に左右されない「目の中央から口まで」の長さからも見積もり、大きいほうを使う。
 * 目鼻の位置がずれた横顔などで極端に大きくならないよう、枠の 1.35 倍までにする。
 */
export function faceSize(face: Pick<RawFaceDetection, "box" | "keypoints">): number {
  const boxSize = Math.sqrt(face.box.width * face.box.height);
  const [rightEye, leftEye, , mouth] = face.keypoints;
  if (!rightEye || !leftEye || !mouth) return boxSize;
  const eyeMouth = Math.hypot(mouth.x - (rightEye.x + leftEye.x) / 2, mouth.y - (rightEye.y + leftEye.y) / 2);
  return Math.max(boxSize, Math.min(eyeMouth / EYE_MOUTH_RATIO, boxSize * 1.35));
}

/** 正面の顔で「目の中央から口まで」が枠の一辺に占める割合（実写の集合写真で測った値）。 */
const EYE_MOUTH_RATIO = 0.44;

/**
 * 楕円の中心。目と口が取れていれば、眉からくちびるの下までの中ほど（目の中央から口へ 45%）にする。
 * 目鼻がずれた横顔などで枠から大きく外れるときは、枠の中心を少し上へずらした位置を使う。
 */
function featureCenter(face: Pick<RawFaceDetection, "box" | "keypoints">, size: number, rad: number): FacePoint {
  const { box } = face;
  const lift = size * FACE_ELLIPSE_LIFT;
  const fallback = {
    x: box.x + box.width / 2 + Math.sin(rad) * lift,
    y: box.y + box.height / 2 - Math.cos(rad) * lift
  };
  const [rightEye, leftEye, , mouth] = face.keypoints;
  if (!rightEye || !leftEye || !mouth) return fallback;
  const eyeX = (rightEye.x + leftEye.x) / 2;
  const eyeY = (rightEye.y + leftEye.y) / 2;
  const center = {
    x: eyeX + (mouth.x - eyeX) * FEATURE_CENTER_RATIO,
    y: eyeY + (mouth.y - eyeY) * FEATURE_CENTER_RATIO
  };
  return Math.hypot(center.x - fallback.x, center.y - fallback.y) <= size * 0.25 ? center : fallback;
}

/**
 * 検出した顔から、目・眉・鼻・口だけを覆う楕円を作る。
 * 生成AIに渡す写真で本人と分からない程度に隠しつつ、顔の輪郭（頬・あご・髪の生え際）は残す。
 * BlazeFace の枠は眉からあごの少し下・頬から頬までなので、枠より一回り小さくする。
 */
export function faceToEllipse(face: Pick<RawFaceDetection, "box" | "score" | "keypoints">): FaceEllipse {
  let roll = faceRollDegrees(face.keypoints);
  if (Math.abs(roll) > 60) roll = 0; // 目の取り違えなど、ありえない傾きは使わない
  if (Math.abs(roll) < MIN_ROLL_DEGREES) roll = 0;
  const rad = (roll * Math.PI) / 180;
  const size = faceSize(face);
  // 目と目の間が広い顔（枠が小さめに出た顔など）でも、目尻がはみ出さない幅にする
  const [rightEye, leftEye] = face.keypoints;
  const eyeDistance = rightEye && leftEye ? Math.hypot(leftEye.x - rightEye.x, leftEye.y - rightEye.y) : 0;
  const width = Math.max(size * FACE_ELLIPSE_WIDTH, Math.min(eyeDistance * EYE_SPAN_RATIO, size * 1.1));
  const height = size * FACE_ELLIPSE_HEIGHT;
  const { x: cx, y: cy } = featureCenter(face, size, rad);
  return {
    rect: { x: cx - width / 2, y: cy - height / 2, width, height },
    rotation: roll,
    score: face.score
  };
}

/**
 * 楕円の幅・高さ（顔の枠の一辺に対する倍率）。目尻と眉の外側まで覆い、頬とあごの線は残す大きさ。
 * FACE_ELLIPSE_LIFT は目と口が取れないときに、枠の中心から上へずらす量。
 */
export const FACE_ELLIPSE_WIDTH = 0.8;
export const FACE_ELLIPSE_HEIGHT = 0.92;
export const FACE_ELLIPSE_LIFT = 0.04;
/** 楕円の幅の下限（左右の目の間隔に対する倍率）。目尻の外側まで覆う。 */
const EYE_SPAN_RATIO = 1.8;
/** 目の中央から口へ、この割合だけ進んだ点を楕円の中心にする。 */
const FEATURE_CENTER_RATIO = 0.45;
