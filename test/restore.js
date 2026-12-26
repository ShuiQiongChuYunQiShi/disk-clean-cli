// test/restore.js — 系统还原点入口（可注入执行器，不触碰真实还原点）
//
// restore.create/status 的核心逻辑是“如何解读 PowerShell 结果、失败是否降级”；
// 真实创建还原点需要管理员与系统保护，不适合自动测试。这里注入 runner 覆盖：
// 成功、非零退出、exit 0 但没有 OK 标记、执行器抛异常、status 解析，以及脚本落在隔离 HOME。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const restore = require('../lib/restore.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

let n = 0;

// 1. 成功：runner 收到脚本路径与描述，返回 OK
{
  let got = null;
  let existedInRunner = false;
  let scriptText = '';
  const r = restore.create('unit test label', {
    runner: function (ps, desc) {
      got = { ps: ps, desc: desc };
      existedInRunner = fs.existsSync(ps);
      scriptText = existedInRunner ? fs.readFileSync(ps, 'utf8') : '';
      return { status: 0, stdout: 'OK', stderr: '' };
    },
  });
  assert(r.ok === true && /unit test label/.test(r.message), '成功时应返回 ok 且带描述：' + JSON.stringify(r));
  assert(got && got.desc === 'unit test label', 'runner 应收到描述参数');
  assert(got && got.ps.toLowerCase().indexOf(String(process.env.DSK_TEST_HOME).toLowerCase()) === 0,
    '还原点脚本必须写在隔离 HOME 内：' + (got && got.ps));
  assert(existedInRunner && /Checkpoint-Computer/.test(scriptText), 'runner 执行期间脚本应存在且包含还原点命令');
  assert(!fs.existsSync(got.ps), '脚本执行后必须被清理（旧实现固定写 restore.ps1 且不删除）：' + got.ps);
  n++;
}

// 2. 非零退出：降级为 ok:false 并带 stderr 提示
{
  const r = restore.create('x', { runner: function () { return { status: 1, stdout: '', stderr: 'Access denied' }; } });
  assert(r.ok === false && /Access denied/.test(r.message) && /系统保护|管理员/.test(r.message),
    '失败时应给出原因与提示：' + JSON.stringify(r));
  n++;
}

// 3. exit 0 但没有 OK 标记：不能当成成功（假成功更糟）
{
  const r = restore.create('x', { runner: function () { return { status: 0, stdout: 'something else', stderr: '' }; } });
  assert(r.ok === false && /something else/.test(r.message), 'exit 0 无 OK 标记不得算成功：' + JSON.stringify(r));
  n++;
}

// 4. 执行器抛异常：不向调用方抛出
{
  const r = restore.create('x', { runner: function () { throw new Error('boom'); } });
  assert(r.ok === false && /boom/.test(r.message), '执行器异常应被捕获并返回 ok:false：' + JSON.stringify(r));
  n++;
}

// 5. status：解析数量；失败时 enabled=false 且 points=null
{
  const ok = restore.status({ runner: function () { return { status: 0, stdout: '3\n1\n' }; } });
  assert(ok.ok === true && ok.enabled === true && ok.points === 3, 'status 应解析还原点数量：' + JSON.stringify(ok));
  const bad = restore.status({ runner: function () { return { status: 1, stdout: '' }; } });
  assert(bad.ok === true && bad.enabled === false && bad.points === null, 'status 失败应如实返回 enabled=false：' + JSON.stringify(bad));
  n++;
}

console.log('PASS restore.js（' + n + ' 组断言：成功/失败/无 OK 标记/执行器异常/status 解析与隔离 HOME）');
