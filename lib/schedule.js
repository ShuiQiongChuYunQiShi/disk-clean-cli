// lib/schedule.js — 定时任务（Windows Task Scheduler / schtasks）
// 安全默认：schedule run 只做 scan + 报告归档，绝不执行破坏性操作（clean 需显式配置）。
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const statefile = require('./statefile.js');

function schedDir() { return path.join(os.homedir(), '.disk-clean', 'schedule'); }
// T3：报告历史目录的唯一来源是 lib/audit.js。此前这里自己算了一遍同样的路径，
// 而"同一个目录两处定义"正是不一致反复发生的来源。保留本函数只为兼容既有调用方。
function reportsDir() { return require('./audit.js').reportsDir() }
function taskFile(name) { return path.join(schedDir(), name + '.json'); }

function readJson(p) {
  try {
    let raw = fs.readFileSync(p, 'utf8');
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
    return JSON.parse(raw);
  } catch (e) { return null; }
}
function writeJson(p, v) {
  const r = statefile.atomicWriteJson(p, v);
  return !!r.ok;
}

function validName(name) {
  return /^[A-Za-z0-9_-]{1,64}$/.test(name || '');
}
function validTime(t) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '');
}
function validDay(d) {
  return ['MON','TUE','WED','THU','FRI','SAT','SUN'].indexOf((d || '').toUpperCase()) >= 0;
}

// schtasks 输出按系统代码页（中文系统为 GBK）；先严格 UTF-8，失败回退 GBK
function decodeOut(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch (e) {
    try { return new TextDecoder('gbk').decode(buf); } catch (e2) { return buf.toString('latin1'); }
  }
}

function schtasks(args) {
  try {
    const r = spawnSync('schtasks.exe', args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, windowsHide: true });
    return { ok: r.status === 0, out: decodeOut(r.stdout || Buffer.alloc(0)), err: decodeOut(r.stderr || Buffer.alloc(0)) };
  } catch (e) {
    return { ok: false, out: '', err: e && e.message ? e.message : String(e) };
  }
}

// 标准 CSV 行解析（处理引号包裹），schtasks /fo csv 输出用
function parseCsvLine(line) {
  const out = [];
  let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += ch;
    } else {
      if (ch === '"') inQ = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
  }
  out.push(cur);
  return out;
}

// 任务触发命令：`cmd /c ""<exe>" "<entry>" schedule run <name>"`（整体引号包裹，符合 cmd /c 剥离规则）
function taskCommand(name, isSea) {
  const exe = process.execPath;
  const entry = isSea ? process.execPath : path.join(__dirname, '..', 'bin', 'disk-clean.js');
  const args = isSea ? ['schedule', 'run', name] : [entry, 'schedule', 'run', name];
  const inner = '"' + exe + '" ' + args.map(function(a) { return '"' + a + '"' }).join(' ');
  return 'cmd /c "' + inner + '"';
}

// ---------- add ----------
// opts: { name, when: once|daily|weekly, day, time, roots:[], config, clean }
function add(opts, isSea) {
  const name = opts && opts.name;
  if (!validName(name)) return { ok: false, error: '任务名仅允许字母/数字/-/_（1-64 字符）' };
  if (!validTime(opts.time)) return { ok: false, error: '时间格式错误（HH:MM，如 03:00）' };
  const when = opts.when || 'daily';
  if (['once', 'daily', 'weekly'].indexOf(when) < 0) return { ok: false, error: 'when 仅支持 once|daily|weekly' };
  if (when === 'weekly' && !validDay(opts.day)) return { ok: false, error: 'weekly 需要 --day MON..SUN' };
  if (!Array.isArray(opts.roots) || opts.roots.length === 0) return { ok: false, error: '缺少 --roots 扫描根' };
  if (opts.clean) return { ok: false, error: '定时任务不支持破坏性操作（clean 被禁用）——安全默认只做扫描+报告' };

  const cfg = {
    name: name, when: when, day: (opts.day || '').toUpperCase(), time: opts.time,
    roots: opts.roots, config: opts.config || null, clean: false,
    // 定时扫描可选附带只读“问题文件”体检（结果写进归档报告）。
    oddities: opts.oddities === true,
    createdAt: new Date().toISOString()
  };
  // 同名任务的「写配置 + 注册/回滚」必须互斥：并发 add/remove 会互相删掉对方刚写的配置。
  try {
    return statefile.withLockSync(taskFile(name), function () {
      if (!writeJson(taskFile(name), cfg)) return { ok: false, error: '无法写入任务配置' };
      const sc = [];
      const taskName = 'disk-clean-' + name;
      const tr = taskCommand(name, isSea);
      if (when === 'once') sc.push('/sc', 'ONCE', '/st', cfg.time);
      else if (when === 'daily') sc.push('/sc', 'DAILY', '/st', cfg.time);
      else sc.push('/sc', 'WEEKLY', '/d', cfg.day, '/st', cfg.time);
      const args = ['/create', '/tn', taskName, '/tr', tr, '/f'].concat(sc);
      const r = schtasks(args);
      if (!r.ok) {
        // 注册失败时回滚已写的配置，避免留下"未注册"的孤儿配置
        try { fs.unlinkSync(taskFile(name)); } catch (e) { /* ignore */ }
        return { ok: false, error: 'schtasks 注册失败: ' + (r.err || r.out || '未知错误').trim().slice(0, 300) };
      }
      return { ok: true, taskName: taskName, cfg: cfg, note: '已注册定时任务 ' + taskName + '（' + when + (when === 'weekly' ? ' ' + cfg.day : '') + ' ' + cfg.time + '），运行命令: disk-clean schedule run ' + name };
    }, { timeoutMs: 10000, staleMs: 120000, purpose: 'schedule-add' });
  } catch (e) {
    return { ok: false, error: '任务配置锁获取失败：' + (e && e.message ? e.message : String(e)) };
  }
}

// ---------- run ----------
// 由任务触发：读配置 → scan → 报告（归档由引擎统一做，见 lib/report.js 的 archive）
async function run(name, engineRun) {
  if (!validName(name)) return { ok: false, error: '任务名非法' };
  const cfg = readJson(taskFile(name));
  if (!cfg) return { ok: false, error: '任务配置不存在: ' + name };
  // 必须显式 --report：引擎只在给定 reportFile 时写 JSON/MD 并归档（engine-core.js:1286）。
  // 旧实现只传 --roots/--suggest，导致定时扫描“完成”却没有报告文件（沙箱真实验证 #10 发现）。
  const argv = ['--roots-json', JSON.stringify(cfg.roots), '--suggest', '--report', require('./audit.js').reportFile()];
  if (cfg.config) argv.push('--config', cfg.config);
  if (cfg.oddities === true) argv.push('--oddities');
  try {
    const res = await engineRun(argv);
    if (!res || res.exitCode !== 0) {
      return { ok: false, error: (res && res.error) || '扫描失败', exitCode: res && res.exitCode };
    }
    const d = res.data || {};
    // T3：这里不再自己指定报告路径写进 reports/。那样做会与引擎的统一归档产生
    // 两份同一时刻的报告（一份明文、一份 gz），历史列表里就会出现重复条目。
    // 现在定时扫描走默认报告路径，归档交给引擎；归档位置如实回传。
    return {
      ok: true,
      reportFile: d.reportFile || null,
      mdFile: d.mdFile || null,
      archiveFile: d.archiveFile || null,
      summary: d.summary,
    };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

// ---------- list ----------
function list() {
  const out = [];
  try {
    const files = fs.readdirSync(schedDir());
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const cfg = readJson(path.join(schedDir(), f));
      if (cfg) out.push(cfg);
    }
  } catch (e) { /* 无配置目录 */ }
  // 查询 schtasks 状态
  const r = schtasks(['/query', '/fo', 'csv', '/nh']);
  const registered = {};
  if (r.ok) {
    for (const line of r.out.split('\n')) {
      const f = parseCsvLine(line);
      if (f.length >= 3 && f[0]) {
        const tn = f[0].trim().replace(/^\\+/, '');
        if (tn.indexOf('disk-clean-') === 0) {
          registered[tn] = { status: (f[2] || '').trim(), next: (f[1] || '').trim() };
        }
      }
    }
  }
  return out.map(function(cfg) {
    const t = registered['disk-clean-' + cfg.name];
    return { name: cfg.name, when: cfg.when, day: cfg.day, time: cfg.time, roots: cfg.roots, status: t ? t.status : '未注册', nextRun: t ? t.next : null };
  });
}

// schtasks 本地化消息里“任务/文件不存在”的明确证据（权限拒绝/服务不可用不算）。
// v0.41.0：旧实现在 /delete 失败且 /query 非 0 时直接删本地配置并报成功——
// 权限不足或查询失败也会走到这条分支，导致系统任务仍在但配置被删。
function looksLikeTaskMissing(text) {
  const s = String(text || '').toLowerCase();
  return /cannot find (the file|the specified)|does not exist|not found|找不到|不存在|未找到/.test(s);
}

// ---------- remove ----------
// runner 可注入（默认 schtasks），便于隔离测试删除逻辑而不调用真实系统任务计划。
function remove(name, isSea, runner) {
  if (!validName(name)) return { ok: false, error: '任务名非法' };
  const runTask = typeof runner === 'function' ? runner : schtasks;
  const taskName = 'disk-clean-' + name;
  try {
    return statefile.withLockSync(taskFile(name), function () {
      const r = runTask(['/delete', '/tn', taskName, '/f']);
      if (!r.ok) {
        // 区分"任务已不存在"与"删除失败（权限/被占用/查询失败）"：只有拿到明确的
        // “任务不存在”证据才清理本地配置；否则保留配置并报错（不能仅凭 /query 非 0 删配置）。
        const detail = String((r.err || '') + ' ' + (r.out || '')).trim();
        const q = runTask(['/query', '/tn', taskName]);
        if (q.ok) {
          return { ok: false, error: '删除计划任务失败（任务仍存在，配置已保留）: ' + (r.err || r.out || '').trim().slice(0, 200) };
        }
        const qDetail = String((q.err || '') + ' ' + (q.out || '')).trim();
        if (looksLikeTaskMissing(detail) || looksLikeTaskMissing(qDetail)) {
          try { fs.unlinkSync(taskFile(name)); } catch (e) { /* 忽略 */ }
          return { ok: true, taskName: taskName, note: '任务已不存在，已清理本地配置' };
        }
        return { ok: false, error: '删除计划任务失败且无法确认任务状态（配置已保留）: ' + (detail || qDetail).slice(0, 200) };
      }
      try { fs.unlinkSync(taskFile(name)); } catch (e) { /* 忽略 */ }
      return { ok: true, taskName: taskName, note: '已删除任务 ' + taskName + ' 及配置' };
    }, { timeoutMs: 10000, staleMs: 120000, purpose: 'schedule-remove' });
  } catch (e) {
    return { ok: false, error: '任务配置锁获取失败：' + (e && e.message ? e.message : String(e)) };
  }
}

module.exports = { add, run, list, remove, validName, schedDir, reportsDir, taskFile };
