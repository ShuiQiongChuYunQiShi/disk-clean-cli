// lib/move.js — 整理移动执行（R9 v0.37.0：从 lib/engine-core.js 的 --organize 分支拆出）
//
// 纯移动原语 + 批次执行 + 回滚映射写入；行为与原 engine-core main() 内嵌实现完全一致：
//   · 同盘 rename；失败时禁止 fallback 合并（dst 已存在直接抛错），否则目录 fs.cp+rm / 文件 copyFile(EXCL)+unlink；
//   · 跨盘目录 fs.cp+rm / 文件 copyFile(EXCL)+unlink；
//   · 瞬时锁（Defender/索引服务）等待重试，窗口 2s/4s/6s（4 次尝试）；
//   · 安全闸门走 lib/guard.js checkDestructivePath（单源，不在这里另写名单）；
//   · 映射写入用调用方传入的 writeFileAtomic（engine-core 的原子写单源）。
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const guard = require('./guard.js');

async function existsP(p) { try { await fsp.access(p); return true; } catch (e) { return false; } }

// 确保目标父目录存在：已存在（含盘根）时跳过 mkdir——对盘根 recursive mkdir 会抛 EPERM
async function ensureParent(dst) {
  const parent = path.dirname(dst);
  try {
    const s = await fsp.stat(parent);
    if (s.isDirectory()) return;
  } catch (e) { /* 不存在则创建 */ }
  await fsp.mkdir(parent, { recursive: true });
}

async function movePath(src, dst, st) {
  const sameRoot = path.parse(src).root.toLowerCase() === path.parse(dst).root.toLowerCase();
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      if (sameRoot) {
        try {
          await fsp.rename(src, dst);
        } catch (e1) {
          if (await existsP(dst)) throw e1; // dst 已存在禁止 fallback（避免复制合并）
          if (st.isDirectory()) {
            await fsp.cp(src, dst, { recursive: true });
            await fsp.rm(src, { recursive: true });
          } else {
            await fsp.copyFile(src, dst, fs.constants.COPYFILE_EXCL);
            await fsp.unlink(src);
          }
        }
      } else if (st.isDirectory()) {
        // 跨盘目录：递归 copy + 删除源（Node ≥16.7 的 fs.cp）
        await fsp.cp(src, dst, { recursive: true });
        await fsp.rm(src, { recursive: true });
      } else {
        await fsp.copyFile(src, dst, fs.constants.COPYFILE_EXCL);
        await fsp.unlink(src);
      }
      return;
    } catch (e) {
      if (attempt >= 4) throw e;
      // 瞬时锁（Defender/索引服务扫描）等待后重试——窗口逐步加大，避免反复触发扫描
      await new Promise(function (r) { setTimeout(r, 2000 * attempt); });
    }
  }
}

// 执行整理批次：plan [{src,dst}] → {exitCode:0, data:{...}}（与原 --organize 分支返回值一致）
async function runOrganizeMove(plan, mapFile, opts) {
  const writeFileAtomic = opts && opts.writeFileAtomic;
  if (typeof writeFileAtomic !== 'function') throw new Error('runOrganizeMove: writeFileAtomic required');
  const moved = [], failed = [], duplicated = [];
  for (const item of plan) {
    const src = item && item.src, dst = item && item.dst;
    if (!src || !dst || src === dst) { failed.push({ src: src, dst: dst, reason: '无效路径' }); continue; }
    const gateSrc = guard.checkDestructivePath(src);
    const gateDst = guard.checkDestructivePath(dst);
    if (!gateSrc.ok || !gateDst.ok) {
      const bad = !gateSrc.ok ? gateSrc.error : gateDst.error;
      failed.push({ src: src, dst: dst, reason: /云同步/.test(bad) ? '涉及 OneDrive 云同步目录' : '涉及系统目录' });
      continue;
    }
    try {
      await fsp.access(src);
      if (await existsP(dst)) { failed.push({ src: src, dst: dst, reason: '目标已存在' }); continue; }
      await ensureParent(dst);
      const st = await fsp.stat(src);
      await movePath(src, dst, st);
      moved.push({ src: src, dst: dst });
    } catch (e) {
      // v0.7.0（v7-7）：跨盘移动是"先 copy 再 unlink 源"。若 copy 成功而 unlink/rm 失败，
      // 会**留下两份副本**——而重试又被 COPYFILE_EXCL 卡成 EEXIST，最终用户只看到
      // `fail: EEXIST`，既不知道副本已经在目标盘上，也不知道源还在。
      // 这里显式识别该状态并说清楚：两份都在，请人工确认后删其一。
      let reason = (e && e.code) || (e && e.message) || String(e);
      try {
        if (await existsP(dst)) {
          let bothIntact = false;
          try {
            const sst = await fsp.stat(src);        // 源仍在？（unlink 失败的话它还在）
            const dst2 = await fsp.stat(dst);
            bothIntact = sst.isDirectory() ? dst2.isDirectory() : dst2.size === sst.size;
          } catch (e2) { bothIntact = false; }
          if (bothIntact) {
            reason = '已复制但源未删除（两份副本并存）：源 ' + src + ' / 目标 ' + dst +
              ' —— 请确认后删除其一（本工具未自行删除，以免误删）';
            duplicated.push({ src: src, dst: dst });
          }
        }
      } catch (e2) { /* 探测失败就退回原始原因 */ }
      failed.push({ src: src, dst: dst, reason: reason });
    }
  }
  let map = [];
  try { map = JSON.parse(fs.readFileSync(mapFile, 'utf8')); if (!Array.isArray(map)) map = []; } catch (e) { map = []; }
  // 仅当确有移动时才追加回滚记录（空批次不写，避免污染最后一批）
  // 评审 B3：改为原子写。旧实现直接 writeFileSync，进程在写入中途被杀就会留下
  // 半截 JSON —— 回滚读取时 JSON.parse 失败被 catch 成空数组，于是"静默变成没有记录"，
  // 已经移动过的文件永远回不来。现写临时文件再 rename（同目录 rename 在 NTFS 上原子替换）。
  let mapWriteError = null;
  if (moved.length > 0) {
    map.push({ ts: new Date().toISOString(), items: moved });
    try { writeFileAtomic(mapFile, JSON.stringify(map, null, 2)); } catch (e) {
      // D 整改：映射写入失败不能静默吞掉（否则已移动项无法回滚却仍宣称可回滚）。
      mapWriteError = (e && e.message) ? e.message : String(e);
    }
  }
  return { exitCode: 0, data: { ok: true, movedCount: moved.length, failedCount: failed.length, moved: moved.slice(0, 200), failed: failed.slice(0, 50), duplicatedCount: duplicated.length, duplicated: duplicated.slice(0, 50), mapFile: mapFile, mapWriteError: mapWriteError || undefined } };
}

module.exports = { existsP, ensureParent, movePath, runOrganizeMove };
