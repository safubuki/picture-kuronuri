const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  fileName: filename
}).outputText, filename);

const {
  isPointInBox,
  boxBounds,
  computeHandleLayout,
  hitTestHandle,
  resizeBoxRect,
  rotateBoxFromDrag,
  cursorForHandle,
  fromBoxLocal,
  normalizeDegrees
} = require("../src/engine/boxTransform.ts");
const { findBoxAtPosition } = require("../src/engine/canvasRenderer.ts");
const { StateManager } = require("../src/state/appState.ts");

const near = (actual, expected, message, eps = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= eps, `${message}: ${actual} != ${expected}`);
const nearRect = (actual, expected, message, eps = 1e-6) => {
  for (const key of ["x", "y", "width", "height"]) near(actual[key], expected[key], `${message} (${key})`, eps);
};

// ---- 当たり判定：楕円は楕円の内側だけ、回転も考慮する ----
{
  const rect = { x: 100, y: 100, width: 200, height: 100 };
  assert.equal(isPointInBox({ rect }, 105, 105), true, "四角は角の近くも内側");
  assert.equal(isPointInBox({ rect, shape: "ellipse" }, 105, 105), false, "楕円は外接矩形の角を含まない");
  assert.equal(isPointInBox({ rect, shape: "ellipse" }, 200, 150), true, "楕円の中心");
  assert.equal(isPointInBox({ rect, shape: "ellipse" }, 299, 150), true, "楕円の右端");
  // 90°回すと、横長の楕円が縦長になる
  assert.equal(isPointInBox({ rect, shape: "ellipse", rotation: 90 }, 290, 150), false, "回した楕円の右端は内側でなくなる");
  assert.equal(isPointInBox({ rect, shape: "ellipse", rotation: 90 }, 200, 240), true, "回した楕円は縦に伸びる");

  const boxes = [
    { id: "under", rect: { x: 0, y: 0, width: 200, height: 200 }, enabled: true },
    { id: "face", rect: { x: 100, y: 100, width: 100, height: 100 }, shape: "ellipse", enabled: true }
  ];
  assert.equal(findBoxAtPosition(boxes, 150, 150)?.id, "face", "上の楕円を優先");
  assert.equal(findBoxAtPosition(boxes, 103, 103)?.id, "under", "楕円の外（外接矩形の角）は下の黒塗り");
}

// ---- 外接矩形：回転した四角は角まで、楕円は輪郭まで ----
{
  const rect = { x: 0, y: 0, width: 100, height: 100 };
  nearRect(boxBounds({ rect }), rect, "回転なしはそのまま");
  const diag = 100 * Math.SQRT2;
  nearRect(boxBounds({ rect, rotation: 45 }), { x: 50 - diag / 2, y: 50 - diag / 2, width: diag, height: diag }, "45°の四角", 1e-6);
  nearRect(boxBounds({ rect, rotation: 45, shape: "ellipse" }), rect, "円は回しても同じ大きさ", 1e-6);
}

// ---- つまみの大きさ変更：反対側は動かない ----
{
  const box = { rect: { x: 100, y: 100, width: 200, height: 100 } };
  nearRect(resizeBoxRect(box, "se", 30, 20, { minSize: 4 }), { x: 100, y: 100, width: 230, height: 120 }, "右下を引くと左上は固定");
  nearRect(resizeBoxRect(box, "nw", -10, -20, { minSize: 4 }), { x: 90, y: 80, width: 210, height: 120 }, "左上を引くと右下は固定");
  nearRect(resizeBoxRect(box, "e", 50, 999, { minSize: 4 }), { x: 100, y: 100, width: 250, height: 100 }, "右辺は横だけ（縦の動きは無視）");
  nearRect(resizeBoxRect(box, "n", 999, -30, { minSize: 4 }), { x: 100, y: 70, width: 200, height: 130 }, "上辺は縦だけ");
  // 反対側を越えたら裏返して伸ばす
  nearRect(resizeBoxRect(box, "e", -250, 0, { minSize: 4 }), { x: 50, y: 100, width: 50, height: 100 }, "左辺を越えると裏返る");
  // 下限
  nearRect(resizeBoxRect(box, "e", -199, 0, { minSize: 8 }), { x: 100, y: 100, width: 8, height: 100 }, "幅は下限より小さくならない");
  // 縦横比を保つ（Shift）
  const kept = resizeBoxRect(box, "se", 100, 0, { minSize: 4, keepAspect: true });
  near(kept.width / kept.height, 2, "縦横比を保つ");
  near(kept.x, 100, "縦横比を保っても左上は固定");
  near(kept.y, 100, "縦横比を保っても左上は固定 (y)");
}

// ---- 回転した黒塗りの大きさ変更：向きに沿って伸び、反対の辺は画像上で動かない ----
{
  const box = { rect: { x: 100, y: 100, width: 200, height: 100 }, rotation: 30 };
  const westBefore = fromBoxLocal(box, { x: -100, y: 0 });
  // 黒塗りの向き（30°）に沿って 40 動かす
  const rad = (30 * Math.PI) / 180;
  const rect = resizeBoxRect(box, "e", Math.cos(rad) * 40, Math.sin(rad) * 40, { minSize: 4 });
  near(rect.width, 240, "向きに沿って伸びる");
  near(rect.height, 100, "高さはそのまま");
  const westAfter = fromBoxLocal({ rect, rotation: 30 }, { x: -rect.width / 2, y: 0 });
  near(westAfter.x, westBefore.x, "左辺の中央は動かない (x)", 1e-6);
  near(westAfter.y, westBefore.y, "左辺の中央は動かない (y)", 1e-6);
  // 向きと直角の動きでは横幅は変わらない
  const perpendicular = resizeBoxRect(box, "e", -Math.sin(rad) * 40, Math.cos(rad) * 40, { minSize: 4 });
  near(perpendicular.width, 200, "直角の動きでは幅は変わらない", 1e-6);
}

// ---- つまみの配置：小さな黒塗りでは離す・画像の外に出さない・回転つまみは上（無理なら下） ----
{
  const thin = { rect: { x: 100, y: 100, width: 200, height: 10 } };
  const layout = computeHandleLayout(thin, { minHalf: 14, rotateOffset: 30 });
  const pos = Object.fromEntries(layout.map((h) => [h.kind, h]));
  near(pos.n.y, 105 - 14, "細い線では上のつまみを外側へ離す");
  near(pos.s.y, 105 + 14, "細い線では下のつまみを外側へ離す");
  near(pos.e.x, 300, "左右のつまみは端のまま");
  near(pos.rotate.y, 105 - 14 - 30, "回転つまみは上のつまみのさらに上");

  const atTop = { rect: { x: 100, y: 5, width: 100, height: 80 } };
  const bounded = computeHandleLayout(atTop, { minHalf: 10, rotateOffset: 30, bounds: { width: 400, height: 300 }, inset: 8 });
  const b = Object.fromEntries(bounded.map((h) => [h.kind, h]));
  assert.ok(b.n.y >= 8, "画像の上端からはみ出すつまみは内側へ寄せる");
  assert.ok(b.rotate.y > 85, "上に置けない回転つまみは下に置く");
  assert.ok(bounded.every((h) => h.x >= 8 && h.y >= 8 && h.x <= 392 && h.y <= 292), "すべてのつまみが画像の中");

  assert.equal(hitTestHandle(layout, 301, 106, 6), "e", "近いつまみを掴む");
  assert.equal(hitTestHandle(layout, 200, 105, 6), null, "つまみから離れた場所は掴まない");
}

// ---- 回転つまみ：中心まわりの角度。直角の近くは吸い付く・Shift で刻む ----
{
  const box = { rect: { x: 0, y: 0, width: 100, height: 100 } };
  const start = { x: 50, y: -30 };
  near(rotateBoxFromDrag(box, 0, start, { x: 130, y: 50 }), 90, "上から右へ回すと 90°");
  near(rotateBoxFromDrag(box, 10, start, { x: 50, y: -30 }), 10, "動かさなければ元の角度");
  near(rotateBoxFromDrag(box, 0, start, { x: 52, y: -30 }), 0, "0° の近くは 0° に吸い付く");
  const free = rotateBoxFromDrag(box, 0, start, { x: 80, y: -20 });
  assert.ok(free > 20 && free < 40, `自由な角度 ${free}`);
  near(rotateBoxFromDrag(box, 0, start, { x: 80, y: -20 }, { step: 15 }) % 15, 0, "Shift で 15° 刻み");
  near(normalizeDegrees(270), -90, "角度は -180〜180 にそろえる");
  near(normalizeDegrees(-190), 170, "角度は -180〜180 にそろえる (負)");
}

// ---- カーソルは黒塗りの向きに合わせる ----
{
  assert.equal(cursorForHandle("e"), "ew-resize");
  assert.equal(cursorForHandle("e", 90), "ns-resize", "90°回した右辺は上下に動く");
  assert.equal(cursorForHandle("se"), "nwse-resize");
  assert.equal(cursorForHandle("ne"), "nesw-resize");
  assert.equal(cursorForHandle("rotate"), "grab");
}

// ---- 状態：顔の楕円をまとめて足す。戻す1回で全部消える ----
{
  const app = new StateManager();
  app.setSourceImage({ width: 400, height: 300 });
  const face = (id) => ({ id, type: "face", label: "顔", reason: "test", rect: { x: 10, y: 10, width: 40, height: 50 }, shape: "ellipse", enabled: true, isManual: true });
  app.addBoxes([face("a"), face("b")], "b");
  assert.equal(app.getState().boxes.length, 2);
  assert.deepEqual(app.getState().selectedBoxIds, ["b"], "指定した黒塗りを選ぶ");
  assert.equal(app.getState().historyIndex, 1, "まとめて足しても戻す1段");
  app.addBoxes([]);
  assert.equal(app.getState().historyIndex, 1, "空なら何もしない");
  app.undo();
  assert.equal(app.getState().boxes.length, 0, "戻すで全部消える");
  assert.deepEqual(app.getState().selectedBoxIds, [], "消えた黒塗りの選択は外れる");
}

console.log("box transform regression ok");
