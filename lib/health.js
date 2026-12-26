// lib/health.js — SMART / SSD 健康检查（Get-PhysicalDisk + Get-StorageReliabilityCounter + Get-Partition 卷映射）
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const statefile = require('./statefile.js');

const PS = [
  '$ErrorActionPreference = "SilentlyContinue"',
  '$disks = Get-PhysicalDisk | ForEach-Object {',
  '  $rel = Get-StorageReliabilityCounter -PhysicalDisk $_ -ErrorAction SilentlyContinue',
  '  $vols = @();',
  '  try { $vols = Get-Partition -DiskNumber $_.DeviceId -ErrorAction SilentlyContinue | Get-Volume -ErrorAction SilentlyContinue | ForEach-Object { [PSCustomObject]@{ Letter = [string]$_.DriveLetter; Fs = [string]$_.FileSystem; Size = $_.Size; Free = $_.SizeRemaining; Health = $_.HealthStatus.ToString() } } } catch { }',
  '  [PSCustomObject]@{',
  '    Name = $_.FriendlyName',
  '    Media = $_.MediaType.ToString()',
  '    Bus = $_.BusType.ToString()',
  '    Health = $_.HealthStatus.ToString()',
  '    Op = $_.OperationalStatus.ToString()',
  '    Size = $_.Size',
  '    Serial = $_.SerialNumber',
  '    Firmware = $_.FirmwareVersion',
  '    Temp = $(if ($rel) { $rel.Temperature } else { $null })',
  '    Wear = $(if ($rel) { $rel.Wear } else { $null })',
  '    POH = $(if ($rel) { $rel.PowerOnHours } else { $null })',
  '    PowerCycle = $(if ($rel) { $rel.PowerCycleCount } else { $null })',
  '    StartStop = $(if ($rel) { $rel.StartStopCycleCount } else { $null })',
  '    LoadUnload = $(if ($rel) { $rel.LoadUnloadCycleCount } else { $null })',
  '    ReadErrCorr = $(if ($rel) { $rel.ReadErrorsCorrected } else { $null })',
  '    ReadErrUncorr = $(if ($rel) { $rel.ReadErrorsUncorrected } else { $null })',
  '    WriteErrCorr = $(if ($rel) { $rel.WriteErrorsCorrected } else { $null })',
  '    WriteErrUncorr = $(if ($rel) { $rel.WriteErrorsUncorrected } else { $null })',
  '    Volumes = $vols',
  '  }',
  '}',
  'if (-not $disks) { $disks = @() }',
  '$disks | ConvertTo-Json -Compress -Depth 4 | Out-File -Encoding UTF8 $args[0]'
].join('\n');

function healthFile() { return path.join(os.homedir(), '.disk-clean', 'health.json'); }
function historyFile() { return path.join(os.homedir(), '.disk-clean', 'health-history.json'); }
// 历史写入节流：同盘两次记录间隔 ≥60s（防止频繁打开健康页产生噪声趋势点）
var HISTORY_MIN_INTERVAL_MS = 60 * 1000;
function appendHistory(disks) {
  try {
    const r = statefile.mutateJsonSync(historyFile(), function (cur) {
      var hist = (cur && typeof cur === 'object' && !Array.isArray(cur)) ? cur : {};
      var now = Date.now();
      var nowIso = new Date().toISOString();
      var changed = false;
      disks.forEach(function(d){
        var key = d.serial || d.name;
        if (!key) return;
        if (!hist[key]) hist[key] = [];
        var arr = hist[key];
        // 节流：最后一条记录不足 60s 则跳过本次写入
        if (arr.length > 0) {
          var last = Date.parse(arr[arr.length - 1].ts);
          if (!isNaN(last) && now - last < HISTORY_MIN_INTERVAL_MS) return;
        }
        arr.push({ ts: nowIso, temp: d.temp, wear: d.wear, poh: d.poh, readErrUncorr: d.readErrUncorr, writeErrUncorr: d.writeErrUncorr, readErrCorr: d.readErrCorr, writeErrCorr: d.writeErrCorr });
        if (arr.length > 100) hist[key] = arr.slice(-100);
        changed = true;
      });
      if (!changed) return { skip: true, result: hist };
      return { value: hist, result: hist };
    });
    if (!r.ok) return null;
    return r.value || r.result || {};
  } catch (e) { return null; }
}
function readHistory() {
  try {
    var raw = fs.readFileSync(historyFile(), 'utf8');
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
    return JSON.parse(raw) || {};
  } catch (e) { return {}; }
}

function readJson(p) {
  try {
    let raw = fs.readFileSync(p, 'utf8');
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
    return JSON.parse(raw);
  } catch (e) { return null; }
}

// 健康分级
function grade(d) {
  const issues = [];
  const h = (d.Health || '').toLowerCase();
  if (h === 'unhealthy') issues.push('设备状态 Unhealthy');
  else if (h === 'warning') issues.push('设备状态 Warning');
  if (typeof d.Wear === 'number' && d.Wear > 80) issues.push('SSD 寿命已用 ' + d.Wear + '%');
  if (typeof d.Temp === 'number' && d.Temp > 55) issues.push('温度 ' + d.Temp + '°C');
  if ((typeof d.ReadErrUncorr === 'number' && d.ReadErrUncorr > 0) || (typeof d.WriteErrUncorr === 'number' && d.WriteErrUncorr > 0)) issues.push('存在不可纠正读写错误');
  if (typeof d.ReadErrCorr === 'number' && d.ReadErrCorr > 1000) issues.push('读纠错次数偏高（' + d.ReadErrCorr + '）');
  if (issues.length === 0) return { level: '健康', code: 'healthy', issues: [] };
  if (h === 'unhealthy' || (typeof d.Wear === 'number' && d.Wear > 90)) return { level: '危险', code: 'danger', issues: issues };
  if (h === 'warning' || (typeof d.Wear === 'number' && d.Wear > 80)) return { level: '警告', code: 'warning', issues: issues };
  return { level: '注意', code: 'notice', issues: issues };
}

// 返回 { ok, disks: [{name, media, bus, health, op, size, serial, firmware, temp, wear, poh,
//   powerCycle, startStop, loadUnload, readErrCorr, readErrUncorr, writeErrCorr, writeErrUncorr,
//   volumes:[{letter,fs,size,free,health}], grade, issues}], error }
// 清理上次崩溃残留的 health-run-*.ps1 / .json（仅在超过 1 小时后删除，避免误删并发中的任务）。
function sweepStaleHealthTemp(dir) {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(dir)) {
      if (!/^health-run-[^.]+\.(ps1|json)$/.test(name)) continue;
      const p = path.join(dir, name);
      try {
        const st = fs.statSync(p);
        if (now - st.mtimeMs > 60 * 60 * 1000) fs.unlinkSync(p);
      } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
}

function check(opts) {
  const o = opts || {};
  const outFile = healthFile();
  const dir = path.dirname(outFile);
  // 每次运行使用唯一的脚本/输出文件：旧实现共用 health.ps1 / health.json，
  // 两个进程并发检查时会互相删除/覆盖/读到对方的半成品。
  const runId = process.pid + '-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
  const psFile = path.join(dir, 'health-run-' + runId + '.ps1');
  const runOut = path.join(dir, 'health-run-' + runId + '.json');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
  sweepStaleHealthTemp(dir);
  try { fs.writeFileSync(psFile, PS, 'utf8'); } catch (e) {
    return { ok: false, error: '无法写入临时脚本: ' + (e && e.message ? e.message : String(e)) };
  }
  let run = null;
  let raw = null;
  let rawText = null;
  const runner = typeof o.runner === 'function' ? o.runner : function (ps, out) {
    return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps, out], {
      stdio: ['ignore', 'ignore', 'ignore'], timeout: 60000, windowsHide: true
    });
  };
  try {
    try {
      run = runner(psFile, runOut);
    } catch (e) {
      return { ok: false, error: '健康检查命令启动失败: ' + (e && e.message ? e.message : String(e)) };
    }
    if (run && run.error) {
      return { ok: false, error: '健康检查命令失败: ' + (run.error.code || run.error.message || String(run.error)) };
    }
    try {
      rawText = fs.readFileSync(runOut, 'utf8');
      if (rawText.charCodeAt(0) === 0xFEFF) rawText = rawText.slice(1);
      raw = JSON.parse(rawText);
    } catch (e) { raw = null; }
  } finally {
    try { fs.unlinkSync(psFile); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(runOut); } catch (e) { /* ignore */ }
  }
  if (!raw) return { ok: false, error: '无法读取磁盘健康数据（需要管理员权限或系统无 Get-PhysicalDisk 支持）' };
  // 原子发布最近一次结果：GUI/CLI 读 health.json 时不会看到半截内容；
  // 并发检查以最后完成的为准，但每个调用方都用自己 runOut 的内容解析。
  try {
    statefile.atomicWriteFileSync(outFile, rawText);
  } catch (e) { /* 发布失败不影响本次返回 */ }
  const arr = Array.isArray(raw) ? raw : [raw];
  const num = function(v) { return typeof v === 'number' ? v : null };
  const disks = arr.filter(function(d) { return d && d.Name; }).map(function(d) {
    const g = grade(d);
    const vols = Array.isArray(d.Volumes) ? d.Volumes.map(function(v) {
      const size = v && typeof v.Size === 'number' ? v.Size : null;
      const free = v && typeof v.Free === 'number' ? v.Free : null;
      return {
        letter: v ? String(v.Letter || '') : '', fs: v ? String(v.Fs || '') : '',
        size: size, free: free, health: v ? String(v.Health || '') : ''
      };
    }).filter(function(v) { return v.letter || v.size; }) : [];
    return {
      name: d.Name, media: d.Media || '未知', bus: d.Bus || '未知', health: d.Health || '未知', op: d.Op || '未知',
      size: d.Size ? Number(d.Size) : null, serial: d.Serial || '', firmware: d.Firmware || '',
      temp: num(d.Temp), wear: num(d.Wear), poh: num(d.POH),
      powerCycle: num(d.PowerCycle), startStop: num(d.StartStop), loadUnload: num(d.LoadUnload),
      readErrCorr: num(d.ReadErrCorr), readErrUncorr: num(d.ReadErrUncorr),
      writeErrCorr: num(d.WriteErrCorr), writeErrUncorr: num(d.WriteErrUncorr),
      volumes: vols,
      grade: g.level, gradeCode: g.code, issues: g.issues
    };
  });
  if (disks.length === 0) return { ok: false, error: '未发现物理磁盘' };
  var hist = appendHistory(disks);
  // Attach trend per disk (last 20 points for sparklines)
  var trend = {};
  try {
    var fullHist = hist || readHistory();
    disks.forEach(function(d){
      var key = d.serial || d.name;
      if (fullHist[key]) trend[key] = fullHist[key].slice(-20);
    });
  } catch (e) {}
  return { ok: true, disks: disks, file: outFile, trend: trend };
}

module.exports = { check, grade, healthFile, appendHistory };
