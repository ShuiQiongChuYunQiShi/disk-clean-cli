// test/_fake-system-preload.js — 仅测试用的系统动作替身（通过 NODE_OPTIONS=--require 预加载到子进程）
// 作用：
//   1) 拦截 child_process.spawnSync 的 powershell 调用：
//      · Clear-RecycleBin → 返回按场景配置的结果，并记录调用；
//      · 移入回收站脚本 → 解析脚本里的路径清单 JSON 文件，记录 paths、按场景返回逐项 ITEM/OK；
//   2) 拦截 require('./recyclebin.js')：按场景提供模拟回收站列表序列（每次 list() 取下一项）。
// 绝不执行真实 PowerShell / 清空真实回收站 / 真实删除用户数据。日志写入 DSK_FAKE_LOG（JSONL）。
'use strict';
const fs = require('fs');
const Module = require('module');
const cp = require('child_process');

const logFile = process.env.DSK_FAKE_LOG || '';
let scenario = {};
try {
  if (process.env.DSK_FAKE_SCENARIO) scenario = JSON.parse(fs.readFileSync(process.env.DSK_FAKE_SCENARIO, 'utf8')) || {};
} catch (e) { scenario = {}; }

// 可选：模拟磁盘可用空间前后采样（避免子进程读取真实卷）
if (Array.isArray(scenario.statfsSeq)) {
  let sfIdx = 0;
  fs.statfsSync = function () {
    const seq = scenario.statfsSeq;
    const v = seq[Math.min(sfIdx, seq.length - 1)];
    sfIdx++;
    if (v === 'throw') throw new Error('模拟 statfs 失败');
    return { bsize: 4096, frsize: 4096, blocks: 100000, bfree: v, bavail: v };
  };
}

function append(rec) {
  if (!logFile) return;
  try { fs.appendFileSync(logFile, JSON.stringify(rec) + '\n', 'utf8'); } catch (e) { /* ignore */ }
}

let listCalls = 0;
function recycleList() {  const seq = Array.isArray(scenario.recycleLists) ? scenario.recycleLists : [];
  const idx = listCalls < seq.length ? listCalls : (seq.length - 1);
  listCalls++;
  append({ op: 'recycleList', index: idx });
  const item = seq[idx];
  if (item === 'throw') throw new Error('模拟回收站枚举失败');
  return Array.isArray(item) ? item.map(function (x) { return Object.assign({}, x); }) : [];
}

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (/(?:^|[\\/])recyclebin\.js$/i.test(String(request || ''))) {
    return {
      list: recycleList,
      restore: function (keys) {
        append({ op: 'recycleRestore', keys: keys });
        if (scenario.restoreFail) return (keys || []).map(function (k) { return { key: k, ok: false, error: '模拟恢复失败' }; });
        return (keys || []).map(function (k) {
          const to = (scenario.restoreMap && scenario.restoreMap[k]) || ('C:\\restored-' + String(k).replace(/[^A-Za-z0-9._-]/g, '_'));
          return { key: k, ok: true, restoredTo: to };
        });
      },
    };
  }
  return origLoad.apply(this, arguments);
};

const origSpawnSync = cp.spawnSync;
cp.spawnSync = function (cmd, args, opts) {
  const isPS = String(cmd || '').toLowerCase().indexOf('powershell') >= 0 && Array.isArray(args);
  if (!isPS) return origSpawnSync.apply(this, arguments);
  let script = '';
  try {
    const encIdx = args.indexOf('-EncodedCommand');
    if (encIdx >= 0) script = Buffer.from(String(args[encIdx + 1] || ''), 'base64').toString('utf16le');
    else script = args.join(' ');
  } catch (e) { script = ''; }
  append({ op: 'powershell', script: script.slice(0, 600) });
  if (/Clear-RecycleBin/.test(script)) {
    append({ op: 'clearRecycleBin' });
    const r = scenario.clearResult || { ok: true, out: 'OK\n', err: '' };
    return { status: r.ok ? 0 : 1, stdout: r.out || '', stderr: r.err || '' };
  }
  const mm = /ReadAllText\('([^']+)'/.exec(script);
  if (mm) {
    const pathsFile = mm[1].replace(/''/g, "'");
    let list = [];
    try { list = JSON.parse(fs.readFileSync(pathsFile, 'utf8')); } catch (e) { list = []; }
    append({ op: 'cleanPaths', paths: list });
    if (scenario.processFail) {
      append({ op: 'cleanProcessFail' });
      return { status: 1, stdout: '', stderr: '模拟 PowerShell 执行失败' };
    }
    const failIdx = Array.isArray(scenario.failIndexes) ? scenario.failIndexes : (typeof scenario.failIndex === 'number' ? [scenario.failIndex] : []);
    let out = '';
    let okCount = 0;
    for (let i = 0; i < list.length; i++) {
      if (failIdx.indexOf(i) >= 0) {
        out += 'ITEM ' + i + ' FAIL 模拟文件被占用\n';
        continue;
      }
      if (scenario.removePaths) {
        try { fs.rmSync(list[i], { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
      out += 'ITEM ' + i + ' OK\n';
      okCount++;
    }
    out += 'OK ' + okCount + '\n';
    return { status: 0, stdout: out, stderr: '' };
  }
  // 其它 PowerShell（例如扫描回拨时间）按原样执行；测试里尽量不触发
  return origSpawnSync.apply(this, arguments);
};
