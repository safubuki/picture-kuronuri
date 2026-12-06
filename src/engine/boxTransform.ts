/**
 * 黒塗りを画面上のつまみで自由に変形するための計算（ブラウザに依存しない）。
 *
 * 黒塗りは「回転前の矩形 rect」と「中心まわりの回転 rotation（度、時計回り）」で表す。
 * つまみの位置やドラッグ量は、その黒塗りの向きにそろえた座標（ローカル座標）で考え、
 * 反対側の辺や角を動かさずに大きさだけを変える。
 */

export type BoxShape = "rect" | "ellipse";
export type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type BoxHandle = ResizeHandle | "rotate";

export interface BoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BoxPoint {
  x: number;
  y: number;
}

/** 変形に必要な黒塗りの形。RedactBox はそのまま渡せる。 */
export interface TransformableBox {
  rect: BoxRect;
  rotation?: number;
  shape?: BoxShape;
}

/** つまみの向き（ローカル座標で、-1 が左・上、1 が右・下）。 */
export const RESIZE_HANDLE_DIRECTIONS: Record<ResizeHandle, readonly [number, number]> = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0]
};

const RESIZE_HANDLES = Object.keys(RESIZE_HANDLE_DIRECTIONS) as ResizeHandle[];

function rotate(x: number, y: number, degrees: number): BoxPoint {
  if (!degrees) return { x, y };
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

export function boxCenter(rect: BoxRect): BoxPoint {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** 画像座標の点を、黒塗りの中心を原点・向きをそろえた座標に直す。 */
export function toBoxLocal(box: TransformableBox, point: BoxPoint): BoxPoint {
  const c = boxCenter(box.rect);
  return rotate(point.x - c.x, point.y - c.y, -(box.rotation ?? 0));
}

/** ローカル座標の点を画像座標に戻す。 */
export function fromBoxLocal(box: TransformableBox, local: BoxPoint): BoxPoint {
  const c = boxCenter(box.rect);
  const p = rotate(local.x, local.y, box.rotation ?? 0);
  return { x: c.x + p.x, y: c.y + p.y };
}

/** 点が黒塗りの中か（楕円は楕円の内側だけ）。tolerance だけ外側まで含める。 */
export function isPointInBox(box: TransformableBox, x: number, y: number, tolerance = 0): boolean {
  const local = toBoxLocal(box, { x, y });
  const a = box.rect.width / 2 + tolerance;
  const b = box.rect.height / 2 + tolerance;
  if (a <= 0 || b <= 0) return false;
  if (box.shape === "ellipse") return (local.x / a) ** 2 + (local.y / b) ** 2 <= 1;
  return Math.abs(local.x) <= a && Math.abs(local.y) <= b;
}

/** 回転した黒塗りがはみ出さずに収まる、軸に沿った外接矩形。 */
export function boxBounds(box: TransformableBox): BoxRect {
  const { width: w, height: h } = box.rect;
  const rad = ((box.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  // 楕円は回転しても四隅が出っ張らないので、外接矩形が小さくなる
  const bw = box.shape === "ellipse" ? Math.sqrt((w * cos) ** 2 + (h * sin) ** 2) : w * cos + h * sin;
  const bh = box.shape === "ellipse" ? Math.sqrt((w * sin) ** 2 + (h * cos) ** 2) : w * sin + h * cos;
  const c = boxCenter(box.rect);
  return { x: c.x - bw / 2, y: c.y - bh / 2, width: bw, height: bh };
}

export interface HandleLayoutOptions {
  /**
   * つまみを置く最小の半径（画像座標）。細い線のような小さな黒塗りでは、
   * つまみ同士が重ならないよう外側へ離して置く。
   */
  minHalf: number;
  /** 回転つまみの、上辺からの距離（画像座標）。0 以下なら回転つまみを出さない。 */
  rotateOffset: number;
  /** 画像の大きさ。はみ出すつまみは内側へ寄せ、いつでも掴めるようにする。 */
  bounds?: { width: number; height: number };
  /** 画像の端から空ける余白（画像座標）。 */
  inset?: number;
}

export interface HandlePosition {
  kind: BoxHandle;
  x: number;
  y: number;
}

function clampInto(point: BoxPoint, bounds: HandleLayoutOptions["bounds"], inset: number): BoxPoint {
  if (!bounds) return point;
  const pad = Math.min(inset, bounds.width / 2, bounds.height / 2);
  return {
    x: Math.max(pad, Math.min(bounds.width - pad, point.x)),
    y: Math.max(pad, Math.min(bounds.height - pad, point.y))
  };
}

function isInside(point: BoxPoint, bounds: HandleLayoutOptions["bounds"], inset: number): boolean {
  if (!bounds) return true;
  return point.x >= inset && point.y >= inset && point.x <= bounds.width - inset && point.y <= bounds.height - inset;
}

/** 四隅・四辺の中央・回転のつまみの位置（画像座標）。 */
export function computeHandleLayout(box: TransformableBox, options: HandleLayoutOptions): HandlePosition[] {
  const inset = options.inset ?? 0;
  const hw = Math.max(box.rect.width / 2, options.minHalf);
  const hh = Math.max(box.rect.height / 2, options.minHalf);
  const handles: HandlePosition[] = RESIZE_HANDLES.map((kind) => {
    const [dx, dy] = RESIZE_HANDLE_DIRECTIONS[kind];
    return { kind, ...clampInto(fromBoxLocal(box, { x: dx * hw, y: dy * hh }), options.bounds, inset) };
  });
  if (options.rotateOffset > 0) {
    // 上辺の外に置く。画像の外に出てしまうときは下辺の外に置く。
    let point = fromBoxLocal(box, { x: 0, y: -hh - options.rotateOffset });
    if (!isInside(point, options.bounds, inset)) {
      const below = fromBoxLocal(box, { x: 0, y: hh + options.rotateOffset });
      if (isInside(below, options.bounds, inset)) point = below;
    }
    handles.push({ kind: "rotate", ...clampInto(point, options.bounds, inset) });
  }
  return handles;
}

/** 点にいちばん近いつまみ（radius 以内）。 */
export function hitTestHandle(handles: HandlePosition[], x: number, y: number, radius: number): BoxHandle | null {
  let best: BoxHandle | null = null;
  let bestDist = radius;
  for (const handle of handles) {
    const dist = Math.hypot(handle.x - x, handle.y - y);
    if (dist <= bestDist) {
      best = handle.kind;
      bestDist = dist;
    }
  }
  return best;
}

export interface ResizeOptions {
  /** 幅・高さの下限（画像座標）。 */
  minSize: number;
  /** 角のつまみで、縦横比を保つ（Shift を押しながら）。 */
  keepAspect?: boolean;
}

/**
 * つまみを (dx, dy)（画像座標）だけ動かしたときの新しい矩形。回転はそのまま。
 * 反対側の辺・角は動かない。つまみが反対側を越えたら、そのまま裏返して伸ばす。
 */
export function resizeBoxRect(
  box: TransformableBox,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  options: ResizeOptions
): BoxRect {
  const { width: w, height: h } = box.rect;
  const rotation = box.rotation ?? 0;
  const d = rotate(dx, dy, -rotation);
  const [hx, hy] = RESIZE_HANDLE_DIRECTIONS[handle];
  const minSize = Math.max(1, options.minSize);

  // 動かない側（反対の辺・角）から、つまみまでの長さ
  const anchorX = (-hx * w) / 2;
  const anchorY = (-hy * h) / 2;
  let vx = hx * w + d.x;
  let vy = hy * h + d.y;
  if (options.keepAspect && hx !== 0 && hy !== 0 && w > 0 && h > 0) {
    const scale = Math.max(Math.abs(vx) / w, Math.abs(vy) / h, minSize / Math.min(w, h));
    vx = (Math.sign(vx) || hx) * w * scale;
    vy = (Math.sign(vy) || hy) * h * scale;
  }
  if (Math.abs(vx) < minSize) vx = (Math.sign(vx) || hx || 1) * minSize;
  if (Math.abs(vy) < minSize) vy = (Math.sign(vy) || hy || 1) * minSize;

  const [x0, x1] = hx === 0 ? [-w / 2, w / 2] : [Math.min(anchorX, anchorX + vx), Math.max(anchorX, anchorX + vx)];
  const [y0, y1] = hy === 0 ? [-h / 2, h / 2] : [Math.min(anchorY, anchorY + vy), Math.max(anchorY, anchorY + vy)];
  const width = Math.max(hx === 0 ? w : minSize, x1 - x0);
  const height = Math.max(hy === 0 ? h : minSize, y1 - y0);
  const center = fromBoxLocal(box, { x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
  return { x: center.x - width / 2, y: center.y - height / 2, width, height };
}

/** 角度を -180 より大きく 180 以下にそろえる。 */
export function normalizeDegrees(degrees: number): number {
  let d = degrees % 360;
  if (d <= -180) d += 360;
  if (d > 180) d -= 360;
  return d;
}

export interface RotateOptions {
  /** 指定すると、この刻み（度）に合わせる（Shift を押しながら）。 */
  step?: number;
  /** 0°・90°など直角のこの角度以内に来たら、ぴったり合わせる。 */
  snapTolerance?: number;
}

/** 回転つまみを start から current まで動かしたときの新しい角度。 */
export function rotateBoxFromDrag(
  box: TransformableBox,
  startRotation: number,
  start: BoxPoint,
  current: BoxPoint,
  options: RotateOptions = {}
): number {
  const c = boxCenter(box.rect);
  const a0 = Math.atan2(start.y - c.y, start.x - c.x);
  const a1 = Math.atan2(current.y - c.y, current.x - c.x);
  let degrees = normalizeDegrees(startRotation + ((a1 - a0) * 180) / Math.PI);
  if (options.step && options.step > 0) {
    degrees = Math.round(degrees / options.step) * options.step;
  } else {
    const right = Math.round(degrees / 90) * 90;
    if (Math.abs(degrees - right) <= (options.snapTolerance ?? 3)) degrees = right;
  }
  return normalizeDegrees(degrees);
}

/** つまみに合わせたマウスカーソル。黒塗りが回転していれば、その向きに合わせる。 */
export function cursorForHandle(handle: BoxHandle, rotation = 0): string {
  if (handle === "rotate") return "grab";
  const [dx, dy] = RESIZE_HANDLE_DIRECTIONS[handle];
  const angle = (((Math.atan2(dy, dx) * 180) / Math.PI + rotation) % 180 + 180) % 180;
  if (angle < 22.5 || angle >= 157.5) return "ew-resize";
  if (angle < 67.5) return "nwse-resize";
  if (angle < 112.5) return "ns-resize";
  return "nesw-resize";
}
