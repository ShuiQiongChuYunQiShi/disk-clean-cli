'use strict';
// lib/similar-images.js - near-duplicate image detection with perceptual hashes.
//
// Why a dependency: comparing images by content needs decoded pixels, and Node
// has no built-in JPEG/PNG decoder. We use pure-JS decoders (jpeg-js, pngjs) so
// the SEA build stays native-free; this is the only runtime dependency in the
// project (the CI assertion now allows exactly this whitelist).
//
// Method: decode -> average luminance on a 9x8 grid -> dHash (64 bits, the
// comparison of adjacent pixels, robust to scaling and re-encoding). Candidates
// are found with an 8-segment index: two hashes at distance <= 7 must share at
// least one segment, so the index never misses a pair under the default
// threshold of 5; the exact Hamming distance is then computed for candidates.

const fs = require('fs');
const path = require('path');
const guard = require('./guard.js');
const drivesLib = require('./drives.js');

const IMAGE_EXT = ['.jpg', '.jpeg', '.png'];
const DEFAULTS = { threshold: 5, minBytes: 4096, maxFiles: 20000 };

function isImage(file) {
  return IMAGE_EXT.indexOf(path.extname(String(file || '')).toLowerCase()) >= 0;
}

function decode(buf) {
  if (!buf || buf.length < 12) return null;
  // PNG signature
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const { PNG } = require('pngjs');
    const png = PNG.sync.read(buf);
    return { width: png.width, height: png.height, data: png.data, channels: 4 };
  }
  // JPEG SOI
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const jpeg = require('jpeg-js');
    const img = jpeg.decode(buf, { useTArray: true });
    return { width: img.width, height: img.height, data: img.data, channels: 4 };
  }
  return null;
}

// Average luminance on a 9x8 grid (9 columns so dHash has 8 comparisons).
function grayGrid(img) {
  const W = 9, H = 8;
  const sums = new Array(W * H).fill(0);
  const counts = new Array(W * H).fill(0);
  const { width, height, data, channels } = img;
  for (let y = 0; y < height; y++) {
    const gy = Math.min(H - 1, Math.floor(y * H / height));
    for (let x = 0; x < width; x++) {
      const gx = Math.min(W - 1, Math.floor(x * W / width));
      const i = (y * width + x) * channels;
      const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const k = gy * W + gx;
      sums[k] += l;
      counts[k]++;
    }
  }
  return sums.map(function (s, i) { return counts[i] ? s / counts[i] : 0; });
}

// dHash as two unsigned 32-bit halves.
function dHash(gray) {
  let hi = 0, lo = 0, bit = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const on = gray[y * 9 + x] > gray[y * 9 + x + 1] ? 1 : 0;
      if (bit < 32) hi = ((hi << 1) | on) >>> 0;
      else lo = ((lo << 1) | on) >>> 0;
      bit++;
    }
  }
  return [hi, lo];
}

function popcount(v) {
  v = v - ((v >> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >> 2) & 0x33333333);
  return (((v + (v >> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function hamming(a, b) {
  return popcount((a[0] ^ b[0]) >>> 0) + popcount((a[1] ^ b[1]) >>> 0);
}

function hashBuffer(buf) {
  const img = decode(buf);
  if (!img || !img.width || !img.height) return null;
  return { hash: dHash(grayGrid(img)), width: img.width, height: img.height };
}

function hashFile(file) {
  try { return hashBuffer(fs.readFileSync(file)); } catch (e) { return null; }
}

function segment(hash, s) {
  if (s < 4) return (hash[0] >>> (8 * (3 - s))) & 0xff;
  return (hash[1] >>> (8 * (7 - s))) & 0xff;
}

// items: [{ path, hash, width, height }]. Returns groups of >=2, largest first.
function findSimilar(items, threshold) {
  const th = Number.isInteger(threshold) ? threshold : DEFAULTS.threshold;
  const buckets = new Map();
  items.forEach(function (it, i) {
    for (let s = 0; s < 8; s++) {
      const k = s + ':' + segment(it.hash, s);
      let arr = buckets.get(k);
      if (!arr) buckets.set(k, arr = []);
      arr.push(i);
    }
  });
  const parent = items.map(function (_, i) { return i; });
  function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
  function union(a, b) { a = find(a); b = find(b); if (a !== b) parent[b] = a; }

  items.forEach(function (it, i) {
    const seen = new Set();
    for (let s = 0; s < 8; s++) {
      const arr = buckets.get(s + ':' + segment(it.hash, s)) || [];
      for (const j of arr) {
        if (j <= i || seen.has(j)) continue;
        seen.add(j);
        if (hamming(it.hash, items[j].hash) <= th) union(i, j);
      }
    }
  });

  const groups = new Map();
  items.forEach(function (it, i) {
    const r = find(i);
    let g = groups.get(r);
    if (!g) groups.set(r, g = []);
    g.push(it);
  });
  return [...groups.values()]
    .filter(function (g) { return g.length > 1; })
    .map(function (g) {
      return {
        count: g.length,
        totalBytes: g.reduce(function (a, x) { return a + (Number.isFinite(x.bytes) ? x.bytes : 0); }, 0),
        files: g.map(function (x) {
          var f = { path: x.path, width: x.width, height: x.height };
          if (Number.isFinite(x.bytes)) f.bytes = x.bytes;
          return f;
        }),
      };
    })
    .sort(function (a, b) { return b.count - a.count; });
}

// scan(roots, opts) -> { ok, scanned, groups, skipped, truncated, elapsedMs }
// Read-only: it opens image files for reading and never writes.
function scan(roots, opts) {
  opts = opts || {};
  // 8 段索引的鸽巢保证只在 Hamming 距离 <= 7 时成立。阈值更大时必须 clamp，
  // 否则两个相似哈希可能每段都不同、不进同一候选桶（假阴性且没有任何提示）。
  let threshold = Number.isInteger(opts.threshold) ? opts.threshold : DEFAULTS.threshold;
  threshold = Math.max(0, Math.min(7, threshold));
  const minBytes = opts.minBytes === undefined ? DEFAULTS.minBytes : Math.max(0, Number(opts.minBytes) || 0);
  const maxFiles = Number(opts.maxFiles) > 0 ? Number(opts.maxFiles) : DEFAULTS.maxFiles;
  const t0 = Date.now();
  const rootList = (Array.isArray(roots) ? roots : [roots]).filter(Boolean).map(function (r) {
    return drivesLib.normalizeRoot(r);
  });
  if (!rootList.length) return { ok: false, error: '缺少扫描根目录' };

  const items = [];
  const skipped = { protectedPath: 0, cloudSync: 0, unreadable: 0, undecodable: 0, tooSmall: 0, notImage: 0 };
  let truncated = false;

  // 统一的图片候选准入：目录遍历与“根就是文件”两条路径必须走同一套检查。
  // 此前文件根只查受保护路径，绕过了云同步/最小字节/数量上限（OneDrive 文件根
  // 会被解码，可能触发云端占位文件下载）。
  function acceptImageFile(full, st) {
    if (truncated) return;
    if (items.length >= maxFiles) { truncated = true; return; }
    if (guard.isProtectedPath(full)) { skipped.protectedPath++; return; }
    if (guard.isCloudSyncPath(full)) { skipped.cloudSync++; return; }
    if (st.size < minBytes) { skipped.tooSmall++; return; }
    const h = hashFile(full);
    if (!h) { skipped.undecodable++; return; }
    items.push({ path: full, hash: h.hash, width: h.width, height: h.height, bytes: st.size });
  }

  function visit(dir) {
    if (truncated) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { skipped.unreadable++; return; }
    for (const e of ents) {
      if (truncated) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        if (guard.isProtectedPath(full)) { skipped.protectedPath++; continue; }
        visit(full);
        continue;
      }
      if (!e.isFile() || !isImage(e.name)) { skipped.notImage++; continue; }
      let st;
      try { st = fs.statSync(full); } catch (err) { skipped.unreadable++; continue; }
      acceptImageFile(full, st);
    }
  }
  for (const r of rootList) {
    if (truncated) break;
    let st;
    try { st = fs.statSync(r); } catch (e) { return { ok: false, error: '扫描根不可访问：' + r }; }
    if (st.isDirectory()) visit(r);
    else if (isImage(r)) acceptImageFile(r, st);
  }

  const groups = findSimilar(items, threshold);
  return {
    ok: true,
    scanned: items.length,
    groups: groups,
    groupCount: groups.length,
    redundantFiles: groups.reduce(function (a, g) { return a + g.count - 1; }, 0),
    skipped: skipped,
    truncated: truncated,
    threshold: threshold,
    elapsedMs: Date.now() - t0,
  };
}

module.exports = { scan, hashFile, hashBuffer, findSimilar, hamming, isImage, DEFAULTS };
