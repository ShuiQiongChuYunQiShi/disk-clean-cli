'use strict';
// CLI 参数解析（单一实现，便于单测与复用）。
//
// 旧实现把所有 `--xxx` 都当成"带值选项"：如果下一个参数不是以 `--` 开头就吞掉它。
// 于是 `scan --yes C:\ D:\` 会把 C:\ 存进 values.yes（只扫 D 盘且绕过确认），
// `clean --dry-run junk-temp` 会把类型吞掉，`dedup --dry-run rollback` 会误跑整盘查重。
// 现在显式区分布尔开关与带值选项：布尔开关永不消费下一个参数。
const BOOL_FLAGS = new Set([
  'yes', 'y', 'dry-run', 'dryRun', 'history', 'html',
  'include-program', 'includeProgram', 'restore-point', 'hardlink', 'continue', 'quick',
  'json', 'help', 'h', 'version', 'v', 'refresh', 'oddities'
]);

function parseOpts(argv) {
  const o = { _: [], flags: {}, values: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { o._.push.apply(o._, argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        o.values[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const name = a.slice(2);
      // `--no-*` 与已知布尔开关都是开关，不能把后面的盘符/子命令当成它的值
      if (/^no-[a-z0-9-]+$/i.test(name) || BOOL_FLAGS.has(name)) {
        o.flags[name] = true;
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--') && next !== '-' && /^[A-Za-z]:[\\/]/.test(next)) {
        o.values[name] = next; i++; continue;
      }
      if (next !== undefined && !next.startsWith('--')) { o.values[name] = next; i++; continue; }
      o.flags[name] = true;
    } else if (a.startsWith('-') && a.length === 2) {
      o.flags[a.slice(1)] = true;
    } else {
      o._.push(a);
    }
  }
  return o;
}

function hasFlag(o, names) {
  if (!o || !o.flags) return false;
  for (const n of names) if (o.flags[n]) return true;
  return false;
}
function hasYes(o) { return hasFlag(o, ['yes', 'y']); }
function hasDryRun(o) { return hasFlag(o, ['dry-run', 'dryRun']); }

module.exports = { parseOpts, hasFlag, hasYes, hasDryRun, BOOL_FLAGS };
