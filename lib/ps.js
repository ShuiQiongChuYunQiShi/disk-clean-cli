// lib/ps.js — PowerShell 子进程执行封装（R9，v0.31.0）
//
// 背景：PowerShell 调用散落在 9 个文件 11 处，各自拼 -NoProfile/-NonInteractive/-EncodedCommand、
// 编码前缀、超时与 maxBuffer。真机曾因 programs 未加 UTF-8 前缀、engine-core 与 clean 口径不同
// 导致本地化异常消息乱码或超时漂移。这里统一：
//   · 默认 -NoProfile -NonInteractive -EncodedCommand，脚本前加 UTF-8 输出编码前缀
//     （PowerShell 5.1 默认按控制台代码页输出，中文系统 GBK 会被 Node 按 UTF-8 解成乱码）；
//   · 统一 timeout/maxBuffer 默认值与错误归一；
//   · runScript（spawnSync，返回 {ok,status,out,err}）、execScriptSync（execFileSync，返回 stdout 字符串，失败抛错）、
//     runFile（-File 调用，返回 {ok,status,out,err,stdout,stderr}，兼容 spawnSync 结果字段）。
'use strict';
const { spawnSync, execFileSync } = require('child_process');

const UTF8_PREFIX = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ';

function encode(script, opts) {
  const o = opts || {};
  const full = (o.utf8 === false ? '' : UTF8_PREFIX) + String(script || '');
  return Buffer.from(full, 'utf16le').toString('base64');
}

function runScript(script, opts) {
  const o = opts || {};
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(script, o)], {
      encoding: 'utf8',
      timeout: o.timeoutMs === undefined ? 120000 : o.timeoutMs,
      maxBuffer: o.maxBuffer || (1 << 20),
      windowsHide: true,
      stdio: o.stdio,
      cwd: o.cwd,
      env: o.env,
    });
    const out = r.stdout === undefined || r.stdout === null ? '' : String(r.stdout);
    const err = r.stderr === undefined || r.stderr === null ? '' : String(r.stderr);
    if (r.error) {
      const em = r.error.code || r.error.message || String(r.error);
      const e2 = err ? (em + ' | ' + err) : em;
      return { ok: false, status: r.status === null ? null : r.status, out: out, err: e2 };
    }
    return { ok: r.status === 0, status: r.status, out: out, err: err };
  } catch (e) {
    return { ok: false, status: null, out: '', err: e && e.message ? e.message : String(e) };
  }
}

function execScriptSync(script, opts) {
  const o = opts || {};
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(script, o)], {
    encoding: 'utf8',
    maxBuffer: o.maxBuffer || (16 << 20),
    windowsHide: true,
    timeout: o.timeoutMs === undefined ? 120000 : o.timeoutMs,
  }) || '';
}

function runFile(file, args, opts) {
  const o = opts || {};
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file].concat(args || []), {
      encoding: 'utf8',
      timeout: o.timeoutMs === undefined ? 60000 : o.timeoutMs,
      maxBuffer: o.maxBuffer || (4 << 20),
      windowsHide: true,
      stdio: o.stdio,
    });
    const out = r.stdout === undefined || r.stdout === null ? '' : String(r.stdout);
    const err = r.stderr === undefined || r.stderr === null ? '' : String(r.stderr);
    const res = { ok: r.status === 0, status: r.status, out: out, err: err, stdout: out, stderr: err };
    if (r.error) { res.ok = false; res.error = r.error; res.err = err || (r.error.message || String(r.error)); res.stderr = res.err; }
    return res;
  } catch (e) {
    return { ok: false, status: null, out: '', err: e && e.message ? e.message : String(e), stdout: '', stderr: e && e.message ? e.message : String(e), error: e };
  }
}

module.exports = { UTF8_PREFIX, encode, runScript, execScriptSync, runFile };
