// lib/win.js — Windows 平台能力探测（单一事实源）
//
// 为什么单独成文件而不塞进 guard.js：guard 是**安全闸门**（受保护路径 / 云同步 / 扫描根归属），
// 它的每个函数都直接决定"能不能动这个文件"。进程权限探测是另一类事——它只回答
// "现在这个进程能做什么"，不参与任何删除/移动的判定。混在一起会让 guard 的语义变模糊。
//
// 为什么需要它（v0.7.3）：`isAdmin()` 此前在三个地方各写一份：
//   · lib/serve.js  —— 模块级 adminCache（正确）
//   · bin/disk-clean.js:804 —— doctor 里内联 spawnSync（无缓存）
//   · 即将新增的 MFT 预扫 —— 又要再写一份
// 三份实现里只要有一份判错，就会出现"GUI 说需要管理员、CLI 说不需要"这类矛盾提示。
'use strict';

const { spawnSync } = require('child_process');

// 进程权限在生命周期内不会变化 —— 缓存必须是模块级，且一旦探测就永远复用。
// 每次请求都 spawn 一次 `net session` 在 Windows 上约 20-40ms，GUI 连点刷新时会成可感卡顿。
let adminCache = null;

function isAdmin() {
  if (adminCache === null) {
    if (process.platform !== 'win32') {
      // 非 Windows 上 `net session` 不存在。返回 false 而不是抛错——
      // 调用方（MFT / SMART / 配额）本来就只支持 Windows，会各自拒绝。
      adminCache = false;
    } else {
      try {
        adminCache = spawnSync('net', ['session'], { windowsHide: true }).status === 0;
      } catch (e) { adminCache = false; }
    }
  }
  return adminCache;
}

// 仅供测试：清空缓存，让下一次 isAdmin() 重新探测。
// 生产代码不应调用——权限在进程生命周期内不会变。
function _resetAdminCache() { adminCache = null; }

module.exports = { isAdmin, _resetAdminCache };
