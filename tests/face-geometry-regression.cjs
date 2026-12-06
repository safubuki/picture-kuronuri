const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  fileName: filename
}).outputText, filename);

const {
  planFaceTiles,
  isCutByTileEdge,
  isSameFace,
  mergeFaceDetections,
  faceRollDegrees,
  faceSize,
  faceToEllipse
} = require("../src/engine/faceGeometry.ts");

const near = (actual, expected, message, eps = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= eps, `${message}: ${actual} != ${expected}`);

// ---- タイル：画像全体＋重なりのある正方形。端のタイルは画像の端にそろえる ----
{
  const tiles = planFaceTiles(1920, 1280);
  assert.deepEqual(tiles[0], { x: 0, y: 0, width: 1920, height: 1280, level: 0 }, "最初は画像全体");
  assert.ok(tiles.length <= 400, "タイル数は上限以内");
  for (const tile of tiles) {
    assert.ok(tile.x >= 0 && tile.y >= 0 && tile.x + tile.width <= 1920 && tile.y + tile.height <= 1280, "タイルは画像の中");
  }
  const levels = [...new Set(tiles.map((t) => t.level))];
  assert.ok(levels.length >= 4, `段数 ${levels.length}（小さな顔のために細かい段まで調べる）`);
  for (const level of levels.slice(1)) {
    const row = tiles.filter((t) => t.level === level);
    assert.equal(Math.max(...row.map((t) => t.x + t.width)), 1920, `段 ${level} の右端は画像の右端`);
    assert.equal(Math.max(...row.map((t) => t.y + t.height)), 1280, `段 ${level} の下端は画像の下端`);
    assert.ok(row.every((t) => t.width === t.height), `段 ${level} は正方形`);
  }
  // 小さな顔（タイルの4割）が必ずどれか1枚に収まる重なり
  const finest = tiles.filter((t) => t.level === levels[levels.length - 1]);
  const size = finest[0].width;
  const face = size * 0.4;
  for (let fx = 0; fx + face <= 1920; fx += size / 7) {
    for (let fy = 0; fy + face <= 1280; fy += size / 7) {
      assert.ok(finest.some((t) => fx >= t.x && fy >= t.y && fx + face <= t.x + t.width && fy + face <= t.y + t.height),
        `顔 (${fx.toFixed(0)}, ${fy.toFixed(0)}) がどのタイルにも収まらない`);
    }
  }
  assert.deepEqual(planFaceTiles(0, 100), [], "大きさのない画像は調べない");
  assert.equal(planFaceTiles(100, 100).length, 1, "小さな画像は全体だけ");
  assert.ok(planFaceTiles(4000, 3000).length <= 400, "大きな写真でもタイル数は上限以内");
}

// ---- タイルの切れ目にかかった顔は使わない（隣のタイルに全体が写る） ----
{
  const tile = { x: 100, y: 100, width: 200, height: 200 };
  assert.equal(isCutByTileEdge({ x: 101, y: 150, width: 40, height: 40 }, tile, 1000, 1000), true, "左の切れ目にかかる");
  assert.equal(isCutByTileEdge({ x: 150, y: 150, width: 40, height: 40 }, tile, 1000, 1000), false, "タイルの中ほど");
  const corner = { x: 0, y: 0, width: 200, height: 200 };
  assert.equal(isCutByTileEdge({ x: 0, y: 0, width: 40, height: 40 }, corner, 1000, 1000), false, "画像の端にかかる顔は使う");
}

// ---- 同じ顔の統合と、弱い候補の除外 ----
{
  const det = (x, y, size, score, tileSize = 600) => ({ box: { x, y, width: size, height: size }, score, keypoints: [], level: 1, tileSize });
  assert.equal(isSameFace({ x: 0, y: 0, width: 100, height: 100 }, { x: 10, y: 10, width: 100, height: 100 }), true, "ほぼ同じ位置");
  assert.equal(isSameFace({ x: 0, y: 0, width: 100, height: 100 }, { x: 30, y: 30, width: 30, height: 30 }), true, "顔の中の小さな検出は包含でまとめる");
  assert.equal(isSameFace({ x: 0, y: 0, width: 100, height: 100 }, { x: 90, y: 0, width: 100, height: 100 }), false, "隣の顔");

  const merged = mergeFaceDetections([
    det(0, 0, 100, 0.95),
    det(5, 5, 96, 0.7),
    det(300, 0, 100, 0.6),
    det(305, 2, 98, 0.58),
    det(600, 0, 100, 0.6)
  ]);
  assert.equal(merged.length, 2, "確かな顔と、2か所で見つかった顔だけ残す");
  assert.equal(merged[0].support, 2, "同じ顔の検出数");
  assert.equal(merged[0].score, 0.95, "確からしさの高い検出を代表にする");
  assert.ok(!merged.some((m) => m.box.x === 600), "1か所だけの弱い候補は捨てる");

  const small = mergeFaceDetections([det(0, 0, 30, 0.75, 160), det(1, 1, 30, 0.74, 160), det(100, 0, 30, 0.9, 160)]);
  assert.equal(small.length, 1, "細かいタイルの弱い候補（服の柄など）は捨てる");
  assert.equal(small[0].box.x, 100, "細かいタイルでも確かな顔は残す");
}

// ---- 傾き・大きさ・楕円 ----
{
  const upright = [{ x: 40, y: 50 }, { x: 80, y: 50 }, { x: 60, y: 70 }, { x: 60, y: 94 }];
  near(faceRollDegrees(upright), 0, "目が水平なら傾きなし");
  near(faceRollDegrees([{ x: 0, y: 0 }, { x: 10, y: 10 }]), 45, "右下がりの目は時計回り");
  near(faceRollDegrees([]), 0, "目がなければ 0");

  const box = { x: 10, y: 20, width: 100, height: 100 };
  near(faceSize({ box, keypoints: [] }), 100, "目鼻がなければ枠の大きさ");
  near(faceSize({ box, keypoints: upright }), 100, "正面の顔は枠の大きさ（目と口の距離 44 ≒ 枠の44%）", 0.5);
  const longFace = [{ x: 40, y: 40 }, { x: 80, y: 40 }, { x: 60, y: 70 }, { x: 60, y: 100 }];
  assert.ok(faceSize({ box, keypoints: longFace }) > 100, "目と口が離れていれば（傾いた顔など）枠より大きく見積もる");
  near(faceSize({ box, keypoints: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 900 }] }), 135, "目鼻がずれても枠の 1.35 倍まで");

  // 点が回転した楕円の内側か
  const inside = (e, px, py) => {
    const cx = e.rect.x + e.rect.width / 2;
    const cy = e.rect.y + e.rect.height / 2;
    const rad = (-e.rotation * Math.PI) / 180;
    const lx = (px - cx) * Math.cos(rad) - (py - cy) * Math.sin(rad);
    const ly = (px - cx) * Math.sin(rad) + (py - cy) * Math.cos(rad);
    return (lx / (e.rect.width / 2)) ** 2 + (ly / (e.rect.height / 2)) ** 2 <= 1;
  };

  // 目・鼻・口は隠し、顔の輪郭（頬・あご・額の両端）は残す
  const e = faceToEllipse({ box, score: 0.9, keypoints: upright });
  assert.equal(e.rotation, 0, "まっすぐの顔は回さない");
  assert.ok(e.rect.width < box.width && e.rect.height < box.height, "楕円は枠より小さい（輪郭を残す）");
  assert.ok(e.rect.height > e.rect.width, "顔の楕円は縦長");
  // 目尻は瞳から目の間隔（40）の 0.2 倍ほど外側。余裕を見て 0.3 倍の位置まで覆うことを確かめる
  assert.ok(inside(e, 40 - 12, 50) && inside(e, 80 + 12, 50), "左右の目尻を覆う");
  assert.ok(inside(e, 60, 70) && inside(e, 60, 94) && inside(e, 60, 100), "鼻・口・下くちびるを覆う");
  assert.ok(inside(e, 60, 37), "眉を覆う");
  assert.ok(!inside(e, box.x, box.y) && !inside(e, box.x + box.width, box.y), "枠の上の角（額の両端）は残す");
  assert.ok(!inside(e, 60, box.y + box.height - 2), "あごは残す");
  assert.ok(!inside(e, box.x + 3, 94) && !inside(e, box.x + box.width - 3, 94), "口の高さの頬の輪郭は残す");

  // 傾いた顔：目の傾きに合わせて回し、回した楕円で目鼻口を覆う
  const tiltedPoints = [{ x: 40, y: 40 }, { x: 80, y: 60 }, { x: 55, y: 70 }, { x: 50, y: 92 }];
  const tilted = faceToEllipse({ box, score: 0.9, keypoints: tiltedPoints });
  near(tilted.rotation, (Math.atan2(20, 40) * 180) / Math.PI, "傾いた顔は目の傾きに合わせて回す");
  assert.ok(tiltedPoints.every((p) => inside(tilted, p.x, p.y)), "傾いた顔の目・鼻・口を覆う");
  const chin = { x: 50 + (50 - 60) * 0.75, y: 92 + (92 - 50) * 0.75 };
  assert.ok(!inside(tilted, chin.x, chin.y), "傾いた顔でも、あごは残す");
  const slight = faceToEllipse({ box, score: 0.9, keypoints: [{ x: 40, y: 50 }, { x: 80, y: 51 }, { x: 60, y: 70 }, { x: 60, y: 94 }] });
  assert.equal(slight.rotation, 0, "わずかな傾きは回さない");

  // 目の間が広い顔は、目尻まで覆う幅にする（顔の大きさの 1.1 倍まで）
  const wide = faceToEllipse({ box, score: 0.9, keypoints: [{ x: 25, y: 50 }, { x: 95, y: 50 }, { x: 60, y: 70 }, { x: 60, y: 94 }] });
  assert.ok(wide.rect.width > e.rect.width && wide.rect.width <= 110 + 1e-9, `目の間が広い顔の幅 ${wide.rect.width}`);

  // 目と口が取れないときは、枠の中心から少し上を中心にする
  const plain = faceToEllipse({ box, score: 0.9, keypoints: [] });
  near(plain.rect.x + plain.rect.width / 2, 60, "目鼻がないときの中心 (x)");
  near(plain.rect.y + plain.rect.height / 2, 66, "目鼻がないときは枠の中心から 4% 上");
  // 目と口が枠から大きく外れていれば（誤った点）、枠を基準にする
  const odd = faceToEllipse({ box, score: 0.9, keypoints: [{ x: 300, y: 300 }, { x: 340, y: 300 }, { x: 320, y: 320 }, { x: 320, y: 344 }] });
  near(odd.rect.y + odd.rect.height / 2, 66, "外れた点は使わない");
}

console.log("face geometry regression ok");
