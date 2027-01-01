'use strict';
// lib/guard.js — 路径安全闸门（单一事实源）
// 之前 \windows\ 类保护名单在 clean.js / organize.js / serve.js 各写一份（评审 P1-3），
// 现全部 require 本模块。新增受保护段只需改这里。
//
// 语义说明：PROTECTED_SEGMENTS 中的路径对"清理/移动/整理"一律拒绝。
// 注意 Windows.old 同时被 JUNK_RULES 报告为"占用空间"——这是有意的：
// 报告只告诉用户它占了多少，不提供自动清理通道（应由系统磁盘清理处理）。

const BS = '\\';
const nodePath = require('path');

// 词法归一化：统一分隔符并解析 `.` / `..`。
// 为什么必须做：Windows 同时接受 `/` 与 `\`，而旧实现只匹配 `\windows\`。
// 实测 `C:/Windows/System32/x` 与 `C:\Temp\..\Users\me\x` 都能绕过旧闸门（前者
// 在扫描根为盘根时通过，后者在扫描根为 C:\Temp 时通过）——路径的"拼写"不是安全边界。
function normalizeLexical(p) {
  let raw = String(p || '').replace(/\//g, BS);
  if (!raw) return '';
  // 裸盘符 "D:" 是 drive-relative（随 cwd 变化），安全判定必须当作 D:\ 根目录。
  if (/^[a-zA-Z]:$/.test(raw)) raw += BS;
  try { return nodePath.resolve(raw); } catch (e) { return raw; }
}

// 受保护段命中列表（供 isProtectedPath 与 disk_safety_check 共用同一份匹配逻辑，
// 避免后者再手抄一份 16 段名单）。
function protectedHits(lowerPath) {
  const lp = normalizeLexical(lowerPath).toLowerCase();
  if (!lp) return [];
  const withLead = lp.charAt(0) === BS ? lp : BS + lp;
  const hits = [];
  for (const seg of PROTECTED_SEGMENTS) {
    const bare = seg.slice(0, -1);
    if (withLead.indexOf(seg) >= 0 || withLead === bare || withLead.endsWith(bare)) {
      hits.push(bare.slice(1));
    }
  }
  return hits;
}

// 受保护段（小写，带前后分隔符，用于 indexOf 子串匹配）
// 这些是"规则"；路径的归一化由 normalizeLexical / checkDestructivePath 负责，不改变规则本身。
const PROTECTED_SEGMENTS = [
  '\\windows\\',
  '\\windows.old\\',
  '\\program files\\',
  '\\program files (x86)\\',
  '\\programdata\\',
  '\\winsxs\\',
  '\\system volume information\\',
  '\\$recycle.bin\\',
  '\\$windows.~bt\\',
  '\\$windows.~ws\\',
  '\\recovery\\',
  '\\perflogs\\',
  '\\msocache\\',
  '\\config.msi\\',
  '\\boot\\',
  '\\efi\\'
];

// 云同步段：哈希会触发占位文件静默下载，删除会同步影响云端 —— 破坏性操作整体排除
const CLOUD_SYNC_SEG = 'onedrive';

// 临时/缓存段（精确段名匹配，不做前缀匹配 —— 评审 P1-2：
// 旧的 `s.indexOf('temp') === 0` 会把 `temporary-report` 误判为临时目录）
const TEMP_SEGMENTS = ['temp', 'tmp', 'cache', 'caches', 'prefetch', 'thumbcache', 'iconcache'];

// 段边界匹配：把路径切成段（不含盘符）
function segmentsOf(lowerPath) {
  return String(lowerPath || '')
    .replace(/^[a-z]:[\\/]/, '')
    .replace(/^[a-z]:/, '')
    .split(/[\\/]+/)
    .filter(Boolean);
}

// 路径是否落在受保护区（含盘符的形式也会命中 './windows/' 前补的 BS）
function isProtectedPath(lowerPath) {
  const lp = normalizeLexical(lowerPath).toLowerCase();
  if (!lp) return true; // 空路径视为不安全
  return protectedHits(lp).length > 0;
}

function isCloudSyncPath(p) {
  // 自己归一化，别依赖调用方传小写：similar-images 传的是原始大小写路径，
  // 曾经因此让 OneDrive 文件根绕过云同步检查。
  // A 整改：除精确段 OneDrive 外，识别「OneDrive - <组织名>」等云同步目录变体。
  const segs = segmentsOf(String(normalizeLexical(p)).toLowerCase());
  return segs.some(function (s) { return s === CLOUD_SYNC_SEG || /^onedrive\s*-\s*/.test(s); });
}

// 精确段匹配：仅当某一整段等于 temp/tmp/cache/... 时才算临时路径
// （内部统一小写并解析 . / ..：`C:\Temp\..\Users\x` 不是临时路径）
function hasTempSegment(lowerPath) {
  const segs = String(normalizeLexical(lowerPath)).toLowerCase().split(/[\\/]+/);
  for (const s of segs) {
    if (TEMP_SEGMENTS.indexOf(s) >= 0) return true;
  }
  return false;
}

// 根目录归属判定（补分隔符边界 —— 评审 P1-2：
// 旧的 `lp.indexOf(root) === 0` 会让 C:\UsersX\ 命中 C:\Users\）
function inRoots(lowerPath, roots) {
  const lp = normalizeLexical(lowerPath).toLowerCase();
  if (!Array.isArray(roots) || roots.length === 0) return false;
  for (const r of roots) {
    let root = normalizeLexical(r).toLowerCase().replace(/[\\/]+$/, '');
    if (!root) continue;
    if (lp === root) return true;
    if (lp.indexOf(root + BS) === 0) return true;
    if (lp.indexOf(root + '/') === 0) return true;
  }
  return false;
}

// 统一的破坏性路径校验：返回 { ok, error }
// 两层检查：① 词法归一（分隔符、. / ..）；② 对真实路径做 canonical 归一
// （8.3 短名、junction/符号链接目标），后者复用 canonKey（含"最深存在祖先"回退）。
// 目的：路径的拼写与别名不改变安全结论。
function checkDestructivePath(path, opts) {
  const o = opts || {};
  const raw = String(path || '');
  const lp = normalizeLexical(raw).toLowerCase();
  if (!lp) return { ok: false, error: '空路径' };
  if (isProtectedPath(lp)) return { ok: false, error: '拒绝操作受保护的系统路径：' + path };
  if (isCloudSyncPath(lp)) return { ok: false, error: '拒绝操作 OneDrive 云同步文件（删除会同步影响云端）：' + path };
  const canon = canonKey(raw);
  if (canon && canon !== lp) {
    if (isProtectedPath(canon)) return { ok: false, error: '拒绝操作受保护的系统路径（真实路径）：' + path };
    if (isCloudSyncPath(canon)) return { ok: false, error: '拒绝操作 OneDrive 云同步文件（真实路径）：' + path };
  }
  if (Array.isArray(o.roots) && o.roots.length > 0) {
    if (!inRoots(lp, o.roots)) return { ok: false, error: '路径不在扫描范围内：' + path };
    // 真实路径也不得逃出扫描根（例如根内 junction 指向根外）
    const canonRoots = o.roots.map(function (r) { return canonKey(r); });
    if (canon && !inRoots(canon, canonRoots)) return { ok: false, error: '路径不在扫描范围内：' + path };
  }
  return { ok: true };
}

// 跨来源路径归一化（评审 A7）：审计日志记的是调用方原样给的路径，
// 回收站 $I 记录是系统写的规范路径，两者拼写经常不同 —— 8.3 短名
// （ADMINI~1 vs Administrator）、junction/符号链接目标、映射盘、尾分隔符、大小写、`.`/`..`。
// 纯小写字符串比较在任一情况下都会失配，后果是"刚清理完却查不到可恢复项"
// （实测：短名路径清理后 toolMatched=0，安全功能静默失效）。
//
// 关键点：被清理的目录已经不在磁盘上了，直接对它 realpath 必然失败，两边会各留各的拼写
// 而继续失配。所以要**向上找到最深的仍存在的祖先**做 realpath，再把缺失的尾段拼回去。
// 之所以放在 guard.js 而不是各调用方：MCP（tools.js）与 GUI 服务层（serve.js）都要用，
// 各写一份正是 A7 的成因。（test/mcp-protocol.js 继续从 tools.js 导入以保持兼容。）
function canonKey(p) {
  const fs = require('fs');
  const path = require('path');
  const raw = String(p || '');
  // R7（v0.30.0）：UNC 路径不做 realpath —— 网络共享的 realpath 可能阻塞或触发网络访问，
  // 离线/合成环境无法解析；词法 resolve 已保留 \\server\share 前缀。
  if (/^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(raw)) {
    return path.resolve(raw).replace(/[\\/]+$/, '').toLowerCase();
  }
  const abs = path.resolve(raw);
  const tail = [];              // 从叶子往根累积
  let cur = abs;
  let resolved = abs;
  for (let i = 0; i < 64; i++) {
    try {
      const real = fs.realpathSync.native(cur);
      resolved = tail.length ? path.join.apply(path, [real].concat(tail.reverse())) : real;
      break;
    } catch (e) {
      const parent = path.dirname(cur);
      if (parent === cur) break;  // 已到根，放弃归一，用 resolve 结果
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
  return resolved.replace(/[\\/]+$/, '').toLowerCase();
}

// 跨模块统一路径键（R9，v0.31.0）：词法归一 + 小写 + 去尾分隔符。
// 旧实现 clean.keyOfPath / engine-core.keyOf / safety.normKey 各写一份，语义相同。
function normKey(p) {
  return normalizeLexical(p).toLowerCase().replace(/[\\/]+$/, '');
}

// 兼容旧调用：SYS_PREFIX 语义等价于 PROTECTED_SEGMENTS
const SYS_PREFIX = PROTECTED_SEGMENTS;

// 整理目标（<盘>:\整理区\<分类>\...）校验 —— 评审 A4。
// 旧实现只做 `^[a-z]:\\整理区\\` 前缀正则，于是 `C:\整理区\..\boot\x` 通过检查，
// 而 Windows 会把它解析为 `C:\boot\x`：管理员会话下文件真的会落进受保护目录。
// 这里做三件事：拒绝 . / .. 段、归一化、要求归一化后的直接父目录就是 <盘>:\整理区\[分类] 之内。
const ORGANIZE_ZONE = '整理区';

function checkOrganizeDest(dst) {
  const raw = String(dst || '');
  if (!raw) return { ok: false, error: '目标路径为空' };
  // 1) 显式拒绝遍历段（在归一化之前判断，避免 normalize 把 `..` 悄悄吃掉）
  const segs = raw.split(/[\\/]+/);
  for (const s of segs) {
    if (s === '..' || s === '.') return { ok: false, error: '目标路径不允许包含 . 或 .. 段' };
  }
  // 2) 归一化后必须仍是 <盘>:\整理区\ 开头
  const norm = require('path').resolve(raw);
  const m = /^([a-zA-Z]):\\/.exec(norm);
  if (!m) return { ok: false, error: '目标路径不是绝对盘符路径' };
  const rest = norm.slice(3);
  const parts = rest.split('\\').filter(Boolean);
  if (!parts.length || parts[0] !== ORGANIZE_ZONE) {
    return { ok: false, error: '目标必须在盘符根下的 ' + ORGANIZE_ZONE + ' 目录内' };
  }
  // 3) 必须落在这个盘的 整理区 之下（不是整个系统树里的某个同名目录）
  if (parts.length < 2) return { ok: false, error: '目标必须在 ' + ORGANIZE_ZONE + ' 的分类子目录内' };
  if (isProtectedPath(norm.toLowerCase())) {
    return { ok: false, error: '目标归一化后落在受保护路径内' };
  }
  // 真实路径同样不得落在受保护/云同步目录（整理区内的 junction 也能改写落点）
  const real = canonKey(norm);
  if (isProtectedPath(real)) {
    return { ok: false, error: '目标真实路径落在受保护路径内' };
  }
  if (isCloudSyncPath(real)) {
    return { ok: false, error: '目标真实路径位于 OneDrive 云同步目录' };
  }
  return { ok: true };
}

module.exports = {
  PROTECTED_SEGMENTS,
  SYS_PREFIX,
  CLOUD_SYNC_SEG,
  TEMP_SEGMENTS,
  ORGANIZE_ZONE,
  segmentsOf,
  normalizeLexical,
  protectedHits,
  isProtectedPath,
  isCloudSyncPath,
  hasTempSegment,
  inRoots,
  checkDestructivePath,
  checkOrganizeDest,
  canonKey,
  normKey,
};
