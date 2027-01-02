// test/engine-smoke.js - minimal smoke test for lib/engine.js (CI portable)
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）
const path = require('path');
const fs = require('fs');
const os = require('os');

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-smoke-'));
  try {
    // Build test tree: user zone with duplicate files + junk temp dir
    const docs = path.join(root, 'Users', 'Test', 'Documents');
    fs.mkdirSync(docs, { recursive: true });
    const buf = Buffer.alloc(1024 * 1024, 'x'); // 1MB
    fs.writeFileSync(path.join(docs, 'a.docx'), buf);
    fs.writeFileSync(path.join(docs, 'b.docx'), buf);
    const tmp = path.join(root, 'Users', 'Test', 'AppData', 'Local', 'Temp');
    fs.mkdirSync(tmp, { recursive: true });
    fs.writeFileSync(path.join(tmp, 'junk.tmp'), 'junk');
    // 未知扩展名：位于 AppData 语境（Users/Test/AppData/Local）时会被目录语境归为「应用数据」
    // 而不是「其他」。显式放在树内 AppData 目录下，不依赖 os.tmpdir() 的路径形状：
    // wharf test 会把 TMP/TEMP 重定向到 ~/.wharf/projects/<id>/tmp（不含 AppData），
    // 只有本地 Windows 的 TEMP 才恰好是 AppData\Local\Temp（旧写法靠这个巧合通过）。
    // 这正说明两级分类按设计工作；「未分类 Top」的 其他 路径与 count/share 由
    // test/category-coverage.js 在仓库路径下端到端断言。
    fs.writeFileSync(path.join(root, 'Users', 'Test', 'AppData', 'Local', 'mystery.zzzq'), Buffer.alloc(2048, 'y'));

    const engine = require(path.join(__dirname, '..', 'lib', 'engine.js'));
    const res = await engine.run(['--roots', root, '--suggest', '--report', path.join(root, 'r.json')]);
    const out = res && res.data;
    if (!out || !out.summary) throw new Error('no summary');
    if (out.summary.totalFiles !== 4) throw new Error('totalFiles expected 4, got ' + out.summary.totalFiles);
    const dups = (out.suggestions || []).find(s => s.type === 'duplicates');
    if (!dups || !dups.groups.length) throw new Error('duplicates not found');
    if (dups.groups[0].scope !== 'user') throw new Error('dup scope expected user');
    const appCat = (out.category || []).find(c => c.label === '应用数据');
    if (!appCat || appCat.bytes < 2048) throw new Error('unknown ext under %TEMP% should be absorbed by 应用数据 dir context, got ' + JSON.stringify(out.category));
    console.log('smoke OK: totalFiles=4 dupGroups=1 scope=user unknownExt->dirContext');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exit(1); });
