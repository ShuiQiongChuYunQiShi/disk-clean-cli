'use strict';
// lib/mcp/server.js — Minimal MCP (Model Context Protocol) server core.
// Transport: stdio, JSON-RPC 2.0, newline-delimited (per MCP stdio transport spec).
// Zero dependencies. Nothing but protocol messages may be written to stdout — logs go to stderr.
//
// Supported: initialize, notifications/initialized (ignored), ping,
//            tools/list, tools/call.
const readline = require('readline');
const crypto = require('crypto');

const PROTOCOL_VERSION = '2024-11-05';

const ERR = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
};

function createServer(options) {
  const opts = options || {};
  const tools = Array.isArray(opts.tools) ? opts.tools : [];
  const byName = new Map(tools.map(function (t) { return [t.name, t]; }));
  const serverInfo = opts.serverInfo || { name: 'disk-clean', version: '0.0.0' };
  const protocolVersion = opts.protocolVersion || PROTOCOL_VERSION;
  const input = opts.input || process.stdin;
  const output = opts.output || process.stdout;
  const log = opts.log || function (line) { process.stderr.write('[mcp] ' + line + '\n'); };

  let initialized = false;
  // 工具调用串行队列：多个工具共享全局 reportFile / 审计与状态文件（且 disk_scan 等会
  // 覆盖最近报告），串行可避免并发调用互相覆盖；引擎本身自 V14 起已按 run 实例化，
  // 不再依赖队列隔离模块级状态。只读长任务另由子进程 / disk_job 承担。
  let queue = Promise.resolve();
  const logLines = [];
  // 每连接一个会话：两阶段确认 token 挂在这里，不同连接之间互不相认。
  const session = { id: crypto.randomUUID(), tokens: new Map() };
  // 活动 tools/call：id -> { controller, cancelled }（notifications/cancelled 按 requestId 找它）
  const activeCalls = new Map();
  const lastProgressAt = new Map();

  function send(msg) {
    output.write(JSON.stringify(msg) + '\n');
  }
  function reply(id, result) {
    send({ jsonrpc: '2.0', id: id, result: result });
  }
  function replyError(id, code, message, data) {
    const err = { code: code, message: message };
    if (data !== undefined) err.data = data;
    send({ jsonrpc: '2.0', id: id, error: err });
  }
  // 进度通知按 token 节流（同一 token 100ms 内最多一条），避免进度变成协议噪音。
  function sendProgress(progressToken, value, total, message) {
    if (progressToken === undefined || progressToken === null) return;
    const now = Date.now();
    const key = String(progressToken);
    if (lastProgressAt.has(key) && now - lastProgressAt.get(key) < 100) return;
    lastProgressAt.set(key, now);
    const params = { progressToken: progressToken, progress: value };
    if (total !== undefined && total !== null) params.total = total;
    if (message) params.message = String(message);
    send({ jsonrpc: '2.0', method: 'notifications/progress', params: params });
  }

  function listTools() {
    return tools.map(function (t) {
      const out = {
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema || { type: 'object', properties: {}, required: [] },
      };
      // MCP 注解（提示客户端该工具是否只读/破坏性），客户端可据此决定是否弹确认
      if (t.annotations) out.annotations = t.annotations;
      return out;
    });
  }

  async function callTool(params, extra) {
    const name = params && params.name;
    if (!name || typeof name !== 'string') throw { code: ERR.INVALID_PARAMS, message: 'tools/call requires "name"' };
    const tool = byName.get(name);
    if (!tool) throw { code: ERR.INVALID_PARAMS, message: 'unknown tool: ' + name };
    const args = (params && params.arguments) || {};
    if (typeof tool.handler !== 'function') throw { code: ERR.INTERNAL, message: 'tool has no handler: ' + name };
    const x = extra || {};
    const ctx = {
      session: session,
      signal: x.signal || null,
      // 只有客户端给了 progressToken 才提供 progress（否则调用方不应产生通知）
      progress: x.progressToken !== undefined && x.progressToken !== null
        ? function (value, total, message) { sendProgress(x.progressToken, value, total, message); }
        : null,
    };
    let value;
    try {
      value = await tool.handler(args, ctx);
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      return { content: [{ type: 'text', text: 'TOOL_ERROR: ' + msg }], isError: true };
    }
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    const res = { content: [{ type: 'text', text: text }] };
    if (value && typeof value === 'object' && value.ok === false) res.isError = true;
    return res;
  }

  async function handle(msg) {
    const isNotification = msg.id === undefined || msg.id === null;
    const method = msg.method;

    if (method === 'notifications/initialized') return; // notification: no reply
    if (method === 'notifications/cancelled') {
      // 取消必须绕过队列立即生效：requestId 对应的调用若有可取消子任务（只读）会被终止；
      // mutating 任务只记录意图、不会中途硬杀。按 MCP 规范，被取消的请求不再回复。
      const rid = msg.params && msg.params.requestId;
      const key = rid === undefined || rid === null ? null : String(rid);
      const entry = key === null ? null : activeCalls.get(key);
      if (entry) {
        entry.cancelled = true;
        try { entry.controller.abort(); } catch (e) { /* ignore */ }
      }
      return;
    }
    if (method === 'initialize') {
      initialized = true;
      reply(msg.id, {
        protocolVersion: protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: serverInfo,
      });
      return;
    }
    if (method === 'ping') { reply(msg.id, {}); return; }
    if (method === 'tools/list') { reply(msg.id, { tools: listTools() }); return; }
    if (method === 'tools/call') {
      const p = msg.params || {};
      const id = msg.id;
      const progressToken = p._meta ? p._meta.progressToken : undefined;
      const controller = new AbortController();
      const entry = { controller: controller, cancelled: false };
      activeCalls.set(String(id), entry);
      queue = queue.then(function () {
        // v0.41.0：排队期间被取消的调用在轮到时直接跳过——旧实现只在回复前判 cancelled，
        // 破坏性调用（如 disk_clean confirm）即使已被取消仍会真实执行。
        if (entry.cancelled) { activeCalls.delete(String(id)); return; }
        return callTool(p, { progressToken: progressToken, signal: controller.signal }).then(function (result) {
          if (entry.cancelled) return;   // 已取消：规范要求不再回复
          reply(id, result);
        }).catch(function (e) {
          if (entry.cancelled) return;
          if (e && typeof e.code === 'number') replyError(id, e.code, e.message);
          else replyError(id, ERR.INTERNAL, e && e.message ? e.message : String(e));
        }).then(function () { activeCalls.delete(String(id)); });
      });
      return;
    }
    if (method === 'resources/list') { reply(msg.id, { resources: [] }); return; }
    if (method === 'prompts/list') { reply(msg.id, { prompts: [] }); return; }
    if (isNotification) return;
    replyError(msg.id, ERR.METHOD_NOT_FOUND, 'method not found: ' + String(method));
  }

  function handleLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (e) {
      replyError(null, ERR.PARSE, 'parse error: ' + (e && e.message ? e.message : String(e)));
      return;
    }
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
      replyError(msg && msg.id !== undefined ? msg.id : null, ERR.INVALID_REQUEST, 'invalid JSON-RPC 2.0 request');
      return;
    }
    Promise.resolve()
      .then(function () { return handle(msg); })
      .catch(function (e) {
        if (msg.id !== undefined && msg.id !== null) replyError(msg.id, ERR.INTERNAL, e && e.message ? e.message : String(e));
      });
  }

  function start() {
    // 编码（v0.7.0 v7-10，已排查、未复现，故不改）：
    // 有评审怀疑"未显式 setEncoding('utf8') 会让 GBK 管道下的中文乱码"。
    // 实测（UTF-8 客户端，符合 MCP 规范）：tools/list 返回的中文描述无 U+FFFD，
    // 且含中文的 disk_config 参数能原样往返 —— readline 对无编码的流默认按 UTF-8 解码，
    // 故这里无需再显式 setEncoding。若将来真出现 GBK 客户端乱码，那是客户端违反
    // MCP 的 UTF-8 约定（协议规定 stdio 为 UTF-8），应在客户端侧修，不要在这里做二次解码。
    const rl = readline.createInterface({ input: input, crlfDelay: Infinity });
    rl.on('line', handleLine);
    rl.on('close', function () {
      log('input closed, exiting');
      // 客户端可能在写完最后一个请求后立刻关闭 stdin。直接结束进程会抢在已入队的
      // tools/call 之前：响应丢失，甚至把正在执行的清理/整理打断在半途。
      // 先等队列跑完（错误已在各自链路内回复）再退出。
      queue.catch(function () { /* handled by callTool */ }).then(function () {
        // 用 exitCode 让 stdout 自然 flush 后再退出（直接强制退出在管道下可能截断最后一条响应）
        process.exitCode = 0;
      });
    });
    return rl;
  }

  return {
    start: start,
    handleLine: handleLine,   // exposed for tests
    listTools: listTools,
    callTool: callTool,
    session: session,         // exposed for tests: token scope is per connection
    get initialized() { return initialized; },
  };
}

module.exports = { createServer, PROTOCOL_VERSION, ERR };
