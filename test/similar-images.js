// test/similar-images.js - perceptual hashing: same image at another size matches,
// a different image does not, and the directory scan groups them correctly.
//
// The fixtures are generated in-process (pngjs encode, jpeg-js encode), so the test
// needs no binary files in the repo and exercises both decoders.
'use strict';
require('./_isolate.js');   // T1: state-dir isolation (required of every suite)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { PNG } = require('pngjs');
const jpeg = require('jpeg-js');
const similar = require('../lib/similar-images.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

// cell: checkerboard cell size; invert flips every pixel (a maximally different dHash).
function makeRaw(size, cell, invert) {
  const data = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const on = ((Math.floor(x / cell) + Math.floor(y / cell)) % 2) === 0;
      const v = (invert ? !on : on) ? 240 : 15;
      const i = (y * size + x) * 4;
      data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
    }
  }
  return { width: size, height: size, data: data };
}
function makePng(size, cell, invert) {
  const raw = makeRaw(size, cell, invert);
  const png = new PNG({ width: size, height: size });
  raw.data.copy(png.data);
  return PNG.sync.write(png);
}

const a = similar.hashBuffer(makePng(64, 8, false));
const b = similar.hashBuffer(makePng(128, 16, false));   // same picture, 2x
const c = similar.hashBuffer(makePng(64, 8, true));      // inverted picture
assert(a && b && c, 'PNG 解码应成功');
assert(similar.hamming(a.hash, b.hash) <= 5,
  '同一张图缩放后应相似，实际距离 ' + similar.hamming(a.hash, b.hash));
assert(similar.hamming(a.hash, c.hash) > 5,
  '反相图不应相似，实际距离 ' + similar.hamming(a.hash, c.hash));

// JPEG path (jpeg-js): re-encoding the same picture must stay close.
const jpegBuf = jpeg.encode(makeRaw(64, 8, false), 90).data;
const j = similar.hashBuffer(jpegBuf);
assert(j, 'JPEG 解码应成功');
assert(similar.hamming(a.hash, j.hash) <= 5,
  'JPEG 重编码后应相似，实际距离 ' + similar.hamming(a.hash, j.hash));

// findSimilar groups A+B and leaves C alone.
const grouped = similar.findSimilar([
  { path: 'a.png', hash: a.hash }, { path: 'b.png', hash: b.hash }, { path: 'c.png', hash: c.hash },
], 5);
assert(grouped.length === 1, '应只有一组相似图，实际 ' + grouped.length);
assert(grouped[0].count === 2, '相似组应含 2 个文件，实际 ' + grouped[0].count);
// bytes 是加法字段：有新字段时原样保留并汇总；旧调用没传 bytes 时不能报错。
const groupedBytes = similar.findSimilar([
  { path: 'x.png', hash: a.hash, bytes: 120 }, { path: 'y.png', hash: b.hash, bytes: 480 },
], 5);
assert(groupedBytes.length === 1 && groupedBytes[0].files[0].bytes === 120 &&
  groupedBytes[0].totalBytes === 600,
  'findSimilar 应保留每文件 bytes 并汇总 totalBytes，实际 ' + JSON.stringify(groupedBytes[0]));

// The segment index is only a prefilter: two hashes that share a segment but are
// 8 bits apart must NOT be grouped at threshold 5.
const farButIndexed = similar.findSimilar([{ path: 'x', hash: [0, 0] }, { path: 'y', hash: [0xff, 0] }], 5);
assert(farButIndexed.length === 0, '索引候选仍必须过距离阈值，实际被合并了');

// End-to-end scan of a real temp directory.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-similar-'));
try {
  fs.writeFileSync(path.join(dir, 'a.png'), makePng(64, 8, false));
  fs.writeFileSync(path.join(dir, 'b.png'), makePng(128, 16, false));
  fs.writeFileSync(path.join(dir, 'c.png'), makePng(64, 8, true));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not an image');
  const r = similar.scan([dir], { minBytes: 0 });
  assert(r.ok, 'scan 应成功');
  assert(r.scanned === 3, '应扫描 3 张图，实际 ' + r.scanned);
  assert(r.groupCount === 1 && r.groups[0].count === 2, 'scan 应给出一组 2 张相似图，实际 ' + JSON.stringify(r.groups));
  const names = r.groups[0].files.map((f) => path.basename(f.path)).sort();
  assert(names.join(',') === 'a.png,b.png', '相似组应是 a.png+b.png，实际 ' + names.join(','));
  // 8 段索引的鸽巢保证只在距离 <= 7 时成立：更大的阈值必须被 clamp。
  const clamped = similar.scan([dir], { minBytes: 0, threshold: 99 });
  assert(clamped.threshold === 7, '阈值必须 clamp 到 7，实际 ' + clamped.threshold);
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}

// A file root must obey the same checks as a directory walk: cloud sync,
// minBytes and maxFiles. The root-file branch used to skip all three.
const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-similar-root-'));
try {
  const oneDriveFile = path.join(rootDir, 'OneDrive', 'cloud.png');
  fs.mkdirSync(path.dirname(oneDriveFile), { recursive: true });
  fs.writeFileSync(oneDriveFile, makePng(64, 8, false));
  const cloud = similar.scan([oneDriveFile], { minBytes: 0 });
  assert(cloud.ok && cloud.scanned === 0 && cloud.skipped.cloudSync === 1,
    '云同步文件根必须被跳过，实际 ' + JSON.stringify({ scanned: cloud.scanned, skipped: cloud.skipped }));

  const smallFile = path.join(rootDir, 'small.png');
  fs.writeFileSync(smallFile, makePng(64, 8, false));
  const tooSmall = similar.scan([smallFile], { minBytes: 1e9 });
  assert(tooSmall.scanned === 0 && tooSmall.skipped.tooSmall === 1,
    '小于 minBytes 的文件根必须被跳过，实际 ' + JSON.stringify({ scanned: tooSmall.scanned, skipped: tooSmall.skipped }));

  const f1 = path.join(rootDir, 'one.png');
  const f2 = path.join(rootDir, 'two.png');
  fs.writeFileSync(f1, makePng(64, 8, false));
  fs.writeFileSync(f2, makePng(64, 8, true));
  const capped = similar.scan([f1, f2], { minBytes: 0, maxFiles: 1 });
  assert(capped.scanned === 1 && capped.truncated === true,
    '文件根也必须遵守 maxFiles，实际 ' + JSON.stringify({ scanned: capped.scanned, truncated: capped.truncated }));
} finally {
  try { fs.rmSync(rootDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}

console.log('PASS similar-images.js（PNG/JPEG 解码、缩放相似、反相不相似、分组与端到端扫描、文件根准入）');
