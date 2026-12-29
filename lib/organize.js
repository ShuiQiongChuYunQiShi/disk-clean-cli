// lib/organize.js — 目录整理（plan/apply/rollback）与快捷方式修复
// 复用引擎 run() 执行移动；安全红线与 DSH 版 host.static5 一致。
'use strict';
const path = require('path');
const crypto = require('crypto');
const { run } = require('./engine.js');
const { mapFile, fixFile, restoreFile, appendAudit, readJson, writeJson } = require('./audit.js');
const statefile = require('./statefile.js');
const guard = require('./guard.js');
const { fmtBytes } = require('./format.js');

const ORG_CAT = { '媒体':'媒体', '图片':'图片', '文档':'文档', '安装包':'安装包', '压缩包':'压缩包', '虚拟磁盘':'虚拟磁盘', '数据库':'数据库', '备份':'备份' };

// 临时文件名必须每次唯一：serve 进程内多个请求可能并发调用 apply/rollback/fixShortcuts，
// 旧实现只用 process.pid，两个请求会写同一个计划文件并互相 unlink。
function tmpPath(prefix) {
  return path.join(require('os').tmpdir(), prefix + '-' + process.pid + '-' +
    Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex') + '.json');
}

// 路径分隔符常量。v0.7.0（f4e7ef3）把它从本文件删了，但下面 plan() 的两处 dst 拼接还在用，
// 于是 `organize plan` 只要走到非空计划分支就抛 ReferenceError —— 该功能自 v0.7.0 起一直不可用。
// 测试没发现是因为 A11 用的是空计划报告（plan() 提前 return），而 organize-safety 只测引擎层。
const BS = '\\';

function low(s) { return String(s || '').toLowerCase() }
// fmtBytes 单源在 lib/format.js（从该模块导入，保持 organize.fmtBytes 导出兼容）
// 评审 A5：此处曾自写一份带边界 bug 的前缀匹配（lp.indexOf(low(r)) === 0），
// guard.js 早已修好同类问题（C:\Users 会命中 C:\UsersOther\）。统一走 guard。
function inScanRoots(lp, roots) {
  return guard.inRoots(lp, roots);
}
// 评审 A3：此处曾自留一份 7 段 SYS_PREFIX（缺 windows.old/boot/efi/recovery 等 9 段），
// 且无 guard 的尾部匹配 → 同一个 C:\Users\me\windows 在 clean 侧被拒、在此放行。
// 现统一 require('./guard.js')，与 clean/dedup/serve 完全一致。
function isSafeZone(lp) {
  return !guard.isProtectedPath(lp);
}

// ---------- plan ----------
// 从扫描报告（reportFile JSON）生成整理计划。
// includeProgram=true 时追加 program 类候选（kind='program', fixShortcuts=true, 风险标注）。
async function plan(opts) {
  const reportFile = (opts && opts.reportFile) || require('./audit.js').reportFile();
  const rep = readJson(reportFile);
  if (!rep) return { ok: false, error: '未找到扫描报告：' + reportFile + '（请先运行 scan）' };
  const includeProgram = !!(opts && opts.includeProgram);
  const plan = [];
  const seenDst = {};
  let dirCount = 0;
  const cands = (rep && Array.isArray(rep.organizeCandidates)) ? rep.organizeCandidates : [];
  for (const c of cands) {
    // OneDrive / 受保护路径绝不能进入整理候选：移动云同步目录会被云端视为删除，
    // 与 guard 对 clean/dedup/similar 的承诺不一致（此前只过滤受保护段，漏了云同步）。
    if (!guard.checkDestructivePath(c.path).ok) continue;
    const m = low(c.path || '').match(/^([a-z]):/);
    const driveLetter = m ? m[1].toUpperCase() : 'C';
    const name = (c.path || '').split(/[\\/]+/).filter(Boolean).pop() || '未命名';
    const cat = ORG_CAT[c.cat] ? c.cat : '其他';
    const dst = driveLetter + ':' + BS + '整理区' + BS + cat + BS + name;
    if (seenDst[low(dst)]) continue;
    seenDst[low(dst)] = 1;
    plan.push({ src: c.path, dst: dst, bytes: c.bytes || 0, cat: cat, kind: 'dir' });
    dirCount++;
  }
  let programCount = 0;
  if (includeProgram && rep && Array.isArray(rep.suggestions)) {
    for (const s of rep.suggestions) {
      if (s.type !== 'organize-folders') continue;
      for (const it of (s.items || [])) {
        if (it.kind !== 'program') continue;
        if (!guard.checkDestructivePath(it.path).ok) continue;
        const m = low(it.path || '').match(/^([a-z]):/);
        const driveLetter = m ? m[1].toUpperCase() : 'C';
        const name = (it.path || '').split(/[\\/]+/).filter(Boolean).pop() || '未命名';
        const dst = driveLetter + ':' + BS + '整理区' + BS + '其他' + BS + name;
        if (seenDst[low(dst)]) continue;
        seenDst[low(dst)] = 1;
        plan.push({ src: it.path, dst: dst, bytes: it.bytes || 0, cat: '其他', kind: 'program', fixShortcuts: true, warn: it.warn || '移动将导致快捷方式失效；移动后将自动重写桌面/开始菜单/任务栏快捷方式' });
        programCount++;
      }
    }
  }
  if (plan.length === 0) return { ok: true, items: [], totalBytes: 0, note: '未发现可整理的散落目录/文件' };
  const totalBytes = plan.reduce(function(a, p) { return a + (p.bytes || 0) }, 0);
  const fileCount = 0; // 候选只来自目录/程序目录；保留字段兼容既有调用方
  let note = '整理目标：<盘>:\\整理区\\<分类>\\（不删除，移动可回滚）；含 ' + dirCount + ' 个目录';
  if (programCount > 0) note += '、' + programCount + ' 个程序目录（⚠ 移动将自动重写快捷方式 fixShortcuts，谨慎选择）';
  return { ok: true, items: plan.slice(0, 200), totalBytes: totalBytes, dirCount: dirCount, fileCount: fileCount, programCount: programCount, note: note };
}

// ---------- apply ----------
// items: [{src,dst,bytes,cat,kind,fixShortcuts,warn}]；roots: 扫描根（安全校验）。
// dryRun=true 只校验不执行。program 目录必须 fixShortcuts=true，否则拒绝。
async function apply(items, opts) {
  const roots = (opts && Array.isArray(opts.roots)) ? opts.roots : [];
  const dryRun = !!(opts && opts.dryRun);
  if (!Array.isArray(items) || items.length === 0) return { ok: false, error: '缺少整理计划' };
  if (items.length > 200) return { ok: false, error: '单次整理项过多（>200）' };
  let fixCount = 0;
  for (const it of items) {
    const lp = low(it.src || '');
    if (!inScanRoots(lp, roots)) return { ok: false, error: '源路径不在扫描范围内：' + (it.src || '') };
    // 统一闸门（受保护段 + OneDrive 云同步 + 真实路径归一化）；旧实现只查 isProtectedPath，
    // OneDrive 目录会被"整理"移走，触发云端删除。
    const gate = guard.checkDestructivePath(it.src, { roots: roots });
    if (!gate.ok) return { ok: false, error: gate.error };
    // 评审 A4：目标此前只做前缀正则，`C:\整理区\..\boot\x` 能通过，
    // 而 OS 会把它解析成 `C:\boot\x` —— 管理员会话下真的会把文件移进受保护目录。
    // 现在：先归一化、拒绝任何 . / .. 段、再要求归一化后的父目录就是 <盘>:\整理区。
    const dstRes = guard.checkOrganizeDest(it.dst);
    if (!dstRes.ok) return { ok: false, error: dstRes.error + '：' + (it.dst || '') };
    if (it.kind === 'program' && !it.fixShortcuts) return { ok: false, error: '程序目录 ' + (it.src || '') + ' 必须启用 fixShortcuts（自动重写快捷方式）才能移动' };
    if (it.fixShortcuts) fixCount++;
  }
  const total = items.reduce(function(a, it) { return a + (it.bytes || 0) }, 0);
  if (dryRun) {
    return { ok: true, dryRun: true, planned: items.length, totalBytes: total, fixCount: fixCount, note: '（dry-run 预览）将移动 ' + items.length + ' 项，约 ' + fmtBytes(total) + (fixCount > 0 ? '，其中 ' + fixCount + ' 个程序目录将重写快捷方式' : '') };
  }
  const planForEngine = items.map(function(it) { return { src: it.src, dst: it.dst } });
  const planTmp = tmpPath('dsk-organize-plan');
  writeJson(planTmp, planForEngine);
  const mapF = mapFile();
  // 整个 apply（引擎移动 + 快捷方式重写 + 审计）必须持同一把 organize-map 锁：
  // 旧实现释放 map 锁后才调 fixShortcuts，两步之间另一个进程可以插入自己的批次/快捷方式
  // 修复，导致回滚记录与快捷方式归属错位（评审 P2-5）。fixShortcuts 内部再次加锁会命中
  // 同进程异步重入（statefile.withLock 可重入）；异步锁带心跳，长整理不会被当成过期锁接管。
  try {
    return await statefile.withLock(mapF, async function () {
      let r;
      const runEngine = (opts && typeof opts._run === 'function') ? opts._run : run;
      try {
        r = await runEngine(['--organize', '--plan', planTmp, '--map', mapF]);
      } catch (e) {
        const err = '整理执行失败：' + (e && e.message ? e.message : String(e));
        appendAudit({ ts: new Date().toISOString(), type: 'organize', action: 'apply', paths: items.map(function(it) { return it.src }), executed: 0, result: 'error', detail: err });
        return { ok: false, error: err };
      }
      if (!r || r.exitCode !== 0) {
        const err = (r && r.error) || '整理执行失败';
        appendAudit({ ts: new Date().toISOString(), type: 'organize', action: 'apply', paths: items.map(function(it) { return it.src }), executed: 0, result: 'error', detail: err });
        return { ok: false, error: err };
      }
      const rdata = r.data || {};
      const failedCount = rdata.failedCount || 0;
      let mapWarning = rdata.mapWriteError ? ('回滚映射写入失败：' + rdata.mapWriteError) : null;
      let shortcutFixed = 0, shortcutError = null;
      if (fixCount > 0) {
        const movedSrc = {};
        for (const mv of (rdata.moved || [])) movedSrc[low(mv.src)] = mv.dst;
        const fixPairs = [];
        for (const it of items) {
          if (!it.fixShortcuts) continue;
          const dst = movedSrc[low(it.src)];
          if (dst) fixPairs.push({ src: it.src, dst: dst });
        }
        if (fixPairs.length > 0) {
          const fr = await fixShortcuts(fixPairs);
          if (fr.ok) {
            shortcutFixed = (fr.fixed || []).length;
            if (fr.mapWarning) mapWarning = (mapWarning ? mapWarning + '；' : '') + fr.mapWarning;
          } else shortcutError = fr.error || '快捷方式修复失败';
        }
      }
      const partial = failedCount > 0 || !!rdata.duplicatedCount || !!mapWarning;
      appendAudit({ ts: new Date().toISOString(), type: 'organize', action: 'apply', paths: items.map(function(it) { return it.src }), freedBytes: 0, executed: rdata.movedCount || 0, result: (partial || shortcutError ? 'partial' : 'ok'), detail: JSON.stringify({ failed: rdata.failed || [], duplicated: rdata.duplicated || [], shortcutFixed: shortcutFixed, shortcutError: shortcutError, mapWarning: mapWarning }).slice(0, 500) });
      // 0 项成功且存在失败：不能返回 ok:true（CLI/MCP/GUI 会据此宣称“整理完成”）
      if ((rdata.movedCount || 0) === 0 && failedCount > 0) {
        const first = (rdata.failed || [])[0];
        return {
          ok: false,
          error: '整理失败（0/' + items.length + '）：' + ((first && first.reason) || '全部移动失败'),
          movedCount: 0, failedCount: failedCount, failed: rdata.failed || [],
          duplicatedCount: rdata.duplicatedCount || 0, duplicated: rdata.duplicated || [],
          shortcutFixed: shortcutFixed, shortcutError: shortcutError, mapWarning: mapWarning || undefined
        };
      }
      return { ok: true, partial: partial || !!shortcutError, movedCount: rdata.movedCount, failedCount: failedCount, failed: rdata.failed, duplicatedCount: rdata.duplicatedCount || 0, duplicated: rdata.duplicated, shortcutFixed: shortcutFixed, shortcutError: shortcutError, mapWarning: mapWarning || undefined, note: '已整理 ' + rdata.movedCount + '/' + items.length + ' 项' + (shortcutFixed > 0 ? '，自动重写快捷方式 ' + shortcutFixed + ' 个' : '') + (shortcutError ? '，快捷方式修复失败：' + shortcutError : '') + (rdata.duplicatedCount ? '，另有 ' + rdata.duplicatedCount + ' 项出现双份副本（见 duplicated）' : '') + (mapWarning ? '（⚠ ' + mapWarning + '；无法保证完整回滚）' : '，可回滚') };
    }, { timeoutMs: 30000, staleMs: 10 * 60 * 1000, heartbeatMs: 5000, purpose: 'organize-apply' });
  } catch (e) {
    const err = '整理锁获取失败：' + (e && e.message ? e.message : String(e));
    appendAudit({ ts: new Date().toISOString(), type: 'organize', action: 'apply', paths: items.map(function(it) { return it.src }), executed: 0, result: 'error', detail: err });
    return { ok: false, error: err };
  } finally {
    try { require('fs').unlinkSync(planTmp); } catch (e) { /* ignore */ }
  }
}

// ---------- rollback ----------
// 回滚最后一批整理：先恢复快捷方式，再反向移动。
// 批次摘要：token 必须绑定"这一批的真实内容"，只绑定条数时，dry-run 之后
// 换成另一个同样条数的批次，旧 token 依然匹配（审批对象 ≠ 执行对象）。
function batchDigest(entry) {
  return crypto.createHash('sha256')
    .update(JSON.stringify({ ts: entry.ts || null, items: entry.items || [], shortcuts: entry.shortcuts || [] }))
    .digest('hex').slice(0, 16);
}
async function rollback(opts) {
  // 整个回滚（读 map → 恢复快捷方式 → 反向移动 → 更新 map）持同一把 organize-map 锁：
  // 旧实现读 map 与移动都在锁外，只有最后一次 update 加锁，并发 apply/rollback 会让
  // 批次记录与快捷方式互相错位（评审 P2-5）。异步锁带心跳，dry-run 也持锁保证快照一致。
  const mapF = mapFile();
  try {
    return await statefile.withLock(mapF, function () { return rollbackInner(opts); },
      { timeoutMs: 30000, staleMs: 10 * 60 * 1000, heartbeatMs: 5000, purpose: 'organize-rollback' });
  } catch (e) {
    return { ok: false, error: '整理记录锁获取失败：' + (e && e.message ? e.message : String(e)) };
  }
}

async function rollbackInner(opts) {
  const dryRun = !!(opts && opts.dryRun);
  const mapF = mapFile();
  const map = readJson(mapF);
  if (!map || !Array.isArray(map) || map.length === 0) return { ok: false, error: '没有可回滚的整理记录' };
  const last = map[map.length - 1];
  const items = (last.items || []).map(function(m) { return { src: m.dst, dst: m.src } });
  const shortcuts = (last.shortcuts && Array.isArray(last.shortcuts)) ? last.shortcuts : [];
  if (items.length === 0 && shortcuts.length === 0) return { ok: false, error: '最后一批整理记录为空' };
  // 回滚同样要过统一闸门：地图被改写时不能把文件移回受保护/云同步目录。
  for (const it of items) {
    const g = guard.checkDestructivePath(it.dst);
    if (!g.ok) return { ok: false, error: '回滚目标被安全闸门拒绝：' + g.error };
  }
  const batch = batchDigest(last);
  if (dryRun) {
    return { ok: true, dryRun: true, batch: batch, items: items.length, shortcuts: shortcuts.length, note: '（dry-run 预览）将回滚 ' + items.length + ' 项' + (shortcuts.length > 0 ? '，恢复 ' + shortcuts.length + ' 个快捷方式' : '') };
  }
  // 执行前再核对一次：预览之后最后一批若被改写（哪怕条数相同），也绝不按旧预览执行。
  if (opts && opts.expectBatch && opts.expectBatch !== batch) {
    return { ok: false, error: '最后一批整理记录已变化（batch ' + batch + ' ≠ 预览时的 ' + opts.expectBatch + '），请重新预览并确认' };
  }
  let restoredShortcuts = 0;
  let failedShortcuts = [];
  if (shortcuts.length > 0) {
    const restoreTmp = tmpPath('dsk-restore');
    writeJson(restoreTmp, shortcuts);
    const sr = await run(['--restore-shortcuts', restoreTmp]);
    try { require('fs').unlinkSync(restoreTmp); } catch (e) { /* ignore */ }
    if (!sr || sr.exitCode !== 0 || !sr.data || sr.data.ok === false) {
      const err = (sr && (sr.error || (sr.data && sr.data.error))) || '快捷方式还原失败';
      appendAudit({ ts: new Date().toISOString(), type: 'organize', action: 'rollback', paths: items.map(function(it) { return it.dst }), executed: 0, result: 'error', detail: err });
      return { ok: false, error: '快捷方式还原失败，已中止回滚：' + err };
    }
    restoredShortcuts = sr.data.restored || 0;
    // D 整改：必须核对期望数，部分/全部快捷方式恢复失败不能当成功（更不能清掉映射待办）。
    if (Array.isArray(sr.data.failed)) {
      failedShortcuts = sr.data.failed;
    } else if (restoredShortcuts < shortcuts.length) {
      failedShortcuts = shortcuts.slice();
    }
    // 保守兜底：逐项结果与计数不一致时，把所有非 OK 索引都视为失败保留
    if (Array.isArray(sr.data.items) && sr.data.items.length) {
      const okIdx = new Set(sr.data.items.filter(function (x) { return x && x.ok; }).map(function (x) { return x.index; }));
      failedShortcuts = shortcuts.filter(function (_, i) { return !okIdx.has(i); });
    }
    if (restoredShortcuts !== shortcuts.length - failedShortcuts.length) {
      // 两者对不上时以“保留所有无法确认成功的”为安全口径
      restoredShortcuts = Math.max(0, shortcuts.length - failedShortcuts.length);
    }
  }
  // 移动写到独立的临时 map：引擎的 --organize 会把“已移动”追加成新批次；若直接写
  // 真实 map，回滚一次后最后一批变成反向批次，下一次回滚就会把它再正向移回去（撤销/重做循环）。
  let rdata = { movedCount: 0, failedCount: 0, failed: [], moved: [] };
  if (items.length > 0) {
    const mapTmp = tmpPath('dsk-rollback-map');
    writeJson(mapTmp, []);
    const planTmp = tmpPath('dsk-organize-plan');
    writeJson(planTmp, items);
    const r = await run(['--organize', '--plan', planTmp, '--map', mapTmp]);
    try { require('fs').unlinkSync(planTmp); } catch (e) { /* ignore */ }
    try { require('fs').unlinkSync(mapTmp); } catch (e) { /* ignore */ }
    if (!r || r.exitCode !== 0) {
      const err = (r && r.error) || '回滚执行失败';
      appendAudit({ ts: new Date().toISOString(), type: 'organize', action: 'rollback', paths: items.map(function(it) { return it.dst }), executed: 0, result: 'error', detail: err });
      return { ok: false, error: err };
    }
    rdata = r.data || {};
  }
  // 更新真实 map：全部成功则弹出原批次；部分失败则把原批次收敛为剩余失败项，
  // 保留失败项与 shortcuts 供下次重试（已成功项不再出现在待回滚批次里）。
  // 锁内完成「重读 → 核对 batchDigest → 写入/删除」：旧实现读后写无锁，且空结果时
  // 裸 unlink 可能删掉并发进程刚追加的批次。
  let mapWarning = null;
  const upd = statefile.mutateJsonSync(mapF, function (nowMap) {
    if (!Array.isArray(nowMap) || nowMap.length === 0) return { skip: true, result: { changed: false } };
    const lastNow = nowMap[nowMap.length - 1];
    if (batchDigest(lastNow) !== batch) return { skip: true, result: { changed: false, conflict: true } };
    const failedKeys = new Set((rdata.failed || []).map(function (f) { return low(f.src); }));
    const failedShortcutKeys = new Set(failedShortcuts.map(function (s) { return low(s && s.lnk); }));
    const nextMap = nowMap.slice();
    if (failedKeys.size === 0 && failedShortcutKeys.size === 0) {
      nextMap.pop();
    } else {
      const lastCopy = Object.assign({}, lastNow, {
        items: failedKeys.size ? (lastNow.items || []).filter(function (it) { return failedKeys.has(low(it.dst)); }) : [],
        shortcuts: failedShortcutKeys.size ? (lastNow.shortcuts || []).filter(function (sc) { return failedShortcutKeys.has(low(sc && sc.lnk)); }) : [],
      });
      if (lastCopy.items.length === 0 && lastCopy.shortcuts.length === 0) nextMap.pop();
      else nextMap[nextMap.length - 1] = lastCopy;
    }
    if (nextMap.length === 0) return { value: statefile.DELETE, result: { changed: true } };
    return { value: nextMap, result: { changed: true } };
  }, { timeoutMs: 30000 });
  if (!upd.ok) mapWarning = '回滚记录更新失败：' + upd.error;
  else if (upd.result && upd.result.conflict) mapWarning = '回滚期间整理记录发生变化，未更新批次记录';
  const failedList = rdata.failed || [];
  const partialOut = failedList.length > 0 || failedShortcuts.length > 0;
  appendAudit({ ts: new Date().toISOString(), type: 'organize', action: 'rollback', paths: items.map(function(it) { return it.dst }), freedBytes: 0, executed: rdata.movedCount || 0, result: (partialOut ? 'partial' : 'ok'), detail: JSON.stringify({ failed: failedList, restoredShortcuts: restoredShortcuts, shortcutsExpected: shortcuts.length, failedShortcuts: failedShortcuts.map(function(s) { return s && s.lnk; }) }).slice(0, 500) });
  const out = { ok: true, partial: partialOut, movedCount: rdata.movedCount, failedCount: rdata.failedCount, failed: rdata.failed, restoredShortcuts: restoredShortcuts, shortcutsExpected: shortcuts.length, failedShortcuts: failedShortcuts, note: '已回滚 ' + (rdata.movedCount || 0) + '/' + items.length + ' 项' + (shortcuts.length > 0 ? '，恢复快捷方式 ' + restoredShortcuts + '/' + shortcuts.length + ' 个' : '') + (failedList.length ? '（' + failedList.length + ' 项失败，已保留记录可重试）' : '') + (failedShortcuts.length ? '（' + failedShortcuts.length + ' 个快捷方式恢复失败，已保留在待办中可重试）' : '') };
  if (mapWarning) out.mapWarning = mapWarning;
  return out;
}

// ---------- 快捷方式修复（独立命令） ----------
// pairs: [{src,dst}] —— 把指向 src 前缀的 .lnk 重写到 dst。
async function fixShortcuts(pairs) {
  const fixTmp = tmpPath('dsk-fix');
  writeJson(fixTmp, pairs);
  const mapF = mapFile();
  let r;
  try {
    // 与 apply 共用 organize-map.json 锁：快捷方式修复也会向 map 追加/改写记录。
    r = await statefile.withLock(mapF, function () {
      return run(['--fix-shortcuts', fixTmp, '--map', mapF]);
    }, { timeoutMs: 30000, staleMs: 10 * 60 * 1000, heartbeatMs: 5000, purpose: 'organize-fix-shortcuts' });
  } catch (e) {
    try { require('fs').unlinkSync(fixTmp); } catch (e2) { /* ignore */ }
    return { ok: false, error: '整理记录锁获取失败：' + (e && e.message ? e.message : String(e)) };
  }
  try { require('fs').unlinkSync(fixTmp); } catch (e) { /* ignore */ }
  if (!r || r.exitCode !== 0) {
    return { ok: false, error: (r && r.error) || '快捷方式修复失败' };
  }
  const d = r.data || {};
  if (d.mapWriteError) {
    const mw = '快捷方式回滚映射写入失败：' + d.mapWriteError;
    appendAudit({ ts: new Date().toISOString(), type: 'shortcuts', action: 'fix', paths: (d.fixed || []).map(function(f) { return f.lnk }).slice(0, 50), executed: (d.fixed || []).length, result: 'partial', detail: mw });
    return { ok: true, partial: true, scanned: d.scanned || 0, fixed: d.fixed || [], mapWarning: mw };
  }
  appendAudit({ ts: new Date().toISOString(), type: 'shortcuts', action: 'fix', paths: (d.fixed || []).map(function(f) { return f.lnk }).slice(0, 50), executed: (d.fixed || []).length, result: 'ok' });
  return { ok: true, scanned: d.scanned || 0, fixed: d.fixed || [] };
}

module.exports = { plan, apply, rollback, fixShortcuts, low, fmtBytes };
