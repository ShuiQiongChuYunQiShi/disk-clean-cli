// lib/limiter.js — 全局异步 IO 信号量（评审 P2-6）
//
// 把"同时最多 N 个在途异步操作"收进一个共享闸门：engine-core 的目录遍历与
// dedup 的目录遍历都需要它。旧实现的 pool() 在每一层目录各开一组 worker，
// 递归树深 d 时在途 IO 理论上按 d 相乘；改用工作队列 + 本信号量后，只有真正
// 的异步 IO 调用占名额，嵌套递归不会放大并发，也不会因父任务持名额等待子任务而死锁
//（调用方约定：持有名额的 fn 内不得再等待其它名额）。
'use strict';

function create(limit) {
  const max = Math.max(1, Math.floor(Number(limit) || 1));
  let active = 0;
  const queue = [];
  function pump() {
    while (active < max && queue.length) {
      const job = queue.shift();
      active++;
      Promise.resolve().then(job.fn).then(function (v) {
        active--;
        pump();
        job.resolve(v);
      }, function (e) {
        active--;
        pump();
        job.reject(e);
      });
    }
  }
  return function runLimited(fn) {
    return new Promise(function (resolve, reject) {
      queue.push({ fn: fn, resolve: resolve, reject: reject });
      pump();
    });
  };
}

module.exports = { create: create };
