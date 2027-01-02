// lib/rules.js — 规则单源（桌面引擎与插件引擎共用）
// 本文件是唯一来源；修改规则只需改这里（v0.16 起 JUNK_RULES 使用位置锚定，见下方 helper）。
'use strict';

const DAYS = 24 * 3600 * 1000;

// 默认阈值（可在 run() 时被配置文件覆盖）
const DEFAULTS = {
  STALE_MS: 730 * DAYS,                 // 陈旧阈值：修改时间超过 730 天
  STALE_LARGE_MIN: 500 * 1024 * 1024,   // 陈旧大文件阈值：≥ 500MB
  DUP_MIN_SIZE: 1 << 20,                // 重复候选最小字节：1MB
  LOOSE_MS: 30 * DAYS,                  // 散落判定：目录修改时间 > 30 天
  LOOSE_MIN: 100 * 1024 * 1024,         // 散落判定：目录大小 ≥ 100MB
  OLD_MS: 365 * DAYS,                   // 老旧文件阈值：修改时间超过 365 天
  OLD_MIN: 50 * 1024 * 1024,            // 老旧文件阈值：≥ 50MB
};

const DUP_FULL_LIMIT = 32 * 1024 * 1024;  // 全哈希确认上限
const DUP_HEAD = 64 * 1024;               // head 哈希长度（阶段 1）
const DUP_TAIL = 64 * 1024;               // tail 哈希长度（阶段 2，仅 head 命中后读取）
const WIDE_MAX_FILES = 20000;
const WIDE_MAX_BYTES = 1024 * 1024 * 1024; // 扩展候选单文件上限 1GB
const LOOSE_MAX = 100;                     // 报告 organizeCandidates 上限
const MAX_DEPTH = 64;
const CONCURRENCY = 64;

// 扩展名 → 类别
// 注意：`.ts` 是真正的歧义扩展名（MPEG 传输流媒体 vs TypeScript 源码）。
// 一个对象字面量里出现两次同名 key 会静默由后者覆盖（esbuild 会给出 duplicate-object-key 警告），
// 所以这里只声明一次并明确取「代码」：桌面/开发机上前者罕见，后者在任何 JS 工程里到处都是。
// 若将来需要区分，只能靠目录上下文（DIR_CAT_RULES 已把开发工程归为「开发工程」）。
const EXT_CAT = {
  mp4:'媒体',mkv:'媒体',mov:'媒体',avi:'媒体',wmv:'媒体',flv:'媒体',webm:'媒体',m4v:'媒体',m2ts:'媒体',
  mp3:'媒体',flac:'媒体',wav:'媒体',aac:'媒体',ogg:'媒体',m4a:'媒体',wma:'媒体',opus:'媒体',mid:'媒体',
  jpg:'图片',jpeg:'图片',png:'图片',gif:'图片',webp:'图片',bmp:'图片',svg:'图片',ico:'图片',tif:'图片',tiff:'图片',raw:'图片',heic:'图片',psd:'图片',ai:'图片',avif:'图片',
  doc:'文档',docx:'文档',xls:'文档',xlsx:'文档',ppt:'文档',pptx:'文档',pdf:'文档',txt:'文档',md:'文档',rtf:'文档',csv:'文档',epub:'文档',pages:'文档',numbers:'文档',key:'文档',
  zip:'压缩包',rar:'压缩包','7z':'压缩包',tar:'压缩包',gz:'压缩包',bz2:'压缩包',xz:'压缩包',iso:'压缩包',cab:'压缩包',zst:'压缩包',
  exe:'安装包',msi:'安装包',msix:'安装包',appx:'安装包',dmg:'安装包',
  js:'代码',mjs:'代码',cjs:'代码',ts:'代码',mts:'代码',
  jsx:'代码',tsx:'代码',py:'代码',java:'代码',c:'代码',h:'代码',cpp:'代码',cc:'代码',hpp:'代码',cs:'代码',go:'代码',rs:'代码',rb:'代码',php:'代码',swift:'代码',kt:'代码',scala:'代码',sh:'代码',bat:'代码',ps1:'代码',sql:'代码',html:'代码',css:'代码',vue:'代码',json:'代码',xml:'代码',yaml:'代码',yml:'代码',toml:'代码',ini:'代码',cfg:'代码',
  log:'日志',tmp:'临时',temp:'临时',bak:'备份',
  dll:'系统',sys:'系统',drv:'系统',mui:'系统',cat:'系统',ocx:'系统',
  db:'数据库',sqlite:'数据库',sqlite3:'数据库',mdf:'数据库',ldf:'数据库',accdb:'数据库',mdb:'数据库',
  vhd:'虚拟磁盘',vhdx:'虚拟磁盘',vmdk:'虚拟磁盘',vdi:'虚拟磁盘',
  node_modules:'依赖包',jar:'依赖包',whl:'依赖包',gem:'依赖包',nupkg:'依赖包',
  // ---- T6：按真实占用补规则（数据来源：真实 D 盘扫描，见 docs/PRODUCT-REVIEW.md §1.5）----
  // 补之前，真实盘扩展名 Top30 里有 15 个无分类、合计约 402 GB 落进"其他"，
  // 最大分类因此是「其他 76.6%」——而"文件分类"是这个工具的头部卖点，
  // 在最需要它的场景（游戏/模型占满盘）恰恰不产生任何信息。
  pak:'游戏资产',pack:'游戏资产',ucas:'游戏资产',utoc:'游戏资产',vpk:'游戏资产',pck:'游戏资产',bsa:'游戏资产',ba2:'游戏资产',wad:'游戏资产',bundle:'游戏资产',
  safetensors:'AI 模型',ckpt:'AI 模型',gguf:'AI 模型',ggml:'AI 模型',onnx:'AI 模型',pt:'AI 模型',pth:'AI 模型',tflite:'AI 模型',mlmodel:'AI 模型',
  lib:'开发产物',obj:'开发产物',pdb:'开发产物',ilk:'开发产物',exp:'开发产物',class:'开发产物',hprof:'开发产物',pyc:'开发产物',pyd:'开发产物',o:'开发产物',a:'开发产物',so:'开发产物',dylib:'开发产物',
  apk:'移动安装包',ipa:'移动安装包',aab:'移动安装包',dex:'移动安装包',
  // ---- 2026-12-22：按真实报告未分类 Top 补安全扩展名（不抢系统目录语境）----
  // 刻意不加：wim（恢复镜像常在系统目录）、字体 ttf/otf/woff*（Windows\Fonts 应保留
  // 「系统目录」语境）、asar（Electron 应用目录语境更有用）、bin/dat/enc/dsv/pgf
  // （语义歧义，由 DIR_CAT_RULES 的目录语境判定；test/category-coverage 已 pin）。
  tcl:'代码',pyi:'代码',pyx:'代码',
  mka:'媒体',m4b:'媒体',ogv:'媒体',
  chm:'文档',
  ndf:'数据库',ibd:'数据库',
  qcow2:'虚拟磁盘',vmem:'虚拟磁盘',vmsn:'虚拟磁盘',vmsd:'虚拟磁盘',
  // ---- R6（2026-12-26）：报告分析脚本驱动补安全扩展名 ----
  // 方法：node scripts/analyze-report.js <报告.json> 统计「其他」占比与未分类 Top；
  // 这里只补**扩展名本身语义明确**的类型。歧义扩展名（bin/dat/pgf/enc/dsv/ttf/otf/
  // woff*/wim/asar）刻意不补，仍由目录语境判定或留在「其他」（test/rules-calibration 已 pin）。
  lua:'代码',dart:'代码',pl:'代码',r:'代码',asm:'代码',cmake:'代码',proto:'代码',
  graphql:'代码',gql:'代码',sol:'代码',zig:'代码',vb:'代码',pas:'代码',hs:'代码',clj:'代码',
  ex:'代码',exs:'代码',erl:'代码',fs:'代码',fsx:'代码',
  tex:'文档',rst:'文档',srt:'文档',vtt:'文档',ass:'文档',ssa:'文档',odt:'文档',ods:'文档',odp:'文档',
  xlsm:'文档',docm:'文档',pptm:'文档',xlsb:'文档',mobi:'文档',azw3:'文档',fb2:'文档',djvu:'文档',xps:'文档',
  org:'文档',adoc:'文档',
  heif:'图片',jxl:'图片',jfif:'图片',apng:'图片',cr2:'图片',cr3:'图片',nef:'图片',arw:'图片',
  dng:'图片',orf:'图片',rw2:'图片',raf:'图片',xcf:'图片',kra:'图片',tga:'图片',exr:'图片',hdr:'图片',
  psb:'图片',eps:'图片',
  mpg:'媒体',mpeg:'媒体','3gp':'媒体','3g2':'媒体',aif:'媒体',aiff:'媒体',alac:'媒体',ape:'媒体',
  midi:'媒体',m2v:'媒体',vob:'媒体',rm:'媒体',rmvb:'媒体',asf:'媒体',amr:'媒体',dts:'媒体',ac3:'媒体',
  tgz:'压缩包',tbz2:'压缩包',txz:'压缩包',lz4:'压缩包',lz:'压缩包',lzh:'压缩包',arj:'压缩包',
  z:'压缩包',cpio:'压缩包',zipx:'压缩包',
  msixbundle:'安装包',appxbundle:'安装包',deb:'安装包',rpm:'安装包',pkg:'安装包',
  cpl:'系统',msc:'系统',scr:'系统',tlb:'系统',olb:'系统',ax:'系统',acm:'系统',efi:'系统',
  db3:'数据库',dbf:'数据库',mdbx:'数据库',sqlitedb:'数据库',myd:'数据库',myi:'数据库',
  avhdx:'虚拟磁盘',hdd:'虚拟磁盘',qcow:'虚拟磁盘',vfd:'虚拟磁盘',
  egg:'依赖包',
  pyo:'开发产物',wasm:'开发产物',gcda:'开发产物',gcno:'开发产物',gcov:'开发产物',
  rlib:'开发产物',rmeta:'开发产物',tsbuildinfo:'开发产物',
  unity3d:'游戏资产',unitypackage:'游戏资产',
  xapk:'移动安装包',apks:'移动安装包',apkm:'移动安装包',
  'regtrans-ms':'系统'
};

const EXT_JUNK = { dmp:'崩溃转储', mdmp:'崩溃转储', tmp:'临时文件', temp:'临时文件' };

// ---- T6：分类判定函数与规则表放在同一个文件 ----
// 放这里而不是 engine-core，是为了让 test/category-coverage.js 能**直接**对规则表做回归，
// 而不是在测试里重写一份判定逻辑（那样测的就不是实现本身了）。

// 目录语境分类。未命中返回 null 而不是 '其他'：调用方必须能区分
// "语境给了答案"与"语境也没答案"，否则没办法用语境去补扩展名的盲区。
function dirCat(segs) {
  for (const r of DIR_CAT_RULES) for (const s of r.segs) if (segs.indexOf(s) >= 0) return r.cat;
  return null;
}

// 文件分类 = 扩展名优先，扩展名不足时用目录语境补判，两者都没有才算「其他」。
//
// 为什么要两级：`.pak` 一看就知道是游戏资产，但 `.bin` / `.dat` / `.pack` 这类扩展名
// 本身不携带用途信息——同一台机器上它们可能是模型权重、固件或游戏数据。
// 旧实现只看扩展名，于是真实盘 588 GB 里有 450 GB（76.6%）落进"其他"，
// 榜首成了"未分类"，这个功能对最需要它的场景（游戏/模型占满盘）不产生任何信息。
//
// 无扩展名单独成一类而不是并入"其他"：它本身就是有信息量的事实
// （真实盘上 31.87 GB，排在所有扩展名的第 4 位）。
function catOf(ext, segs) {
  const key = String(ext || '').toLowerCase();
  const byExt = EXT_CAT[key];
  if (byExt) return byExt;
  if (!key) return '无扩展名';
  return dirCat(segs || []) || '其他';
}

const DIR_CAT_RULES = [
  // ---- T6：把「用途」放在「位置」之前判断 ----
  // 真实盘上 177.96 GB 位于 WeGameApps、43.39 GB 位于微信备份目录、41.87 GB 是
  // ComfyUI/HF 缓存里的模型权重，全都因为没有目录规则而落进"其他"。
  // 这几条同时被 engine-core 的 catOf() 复用：当**扩展名本身不足以判断用途**时
  // （如 .bin / .dat / .pack，既可能是模型也可能是固件或游戏数据），按目录语境补判。
  // 顺序很重要：用途比位置更具体，所以放在最前——`D:\Backup\Documents\ComfyUI\models\x.safetensors`
  // 应该算「AI 模型」而不是「备份」，因为它占的是模型的那 41.87 GB。
  { segs:['models','hf_cache','checkpoints','diffusion_models','loras','embeddings','huggingface'], cat:'AI 模型' },
  { segs:['wegameapps','steamapps','rail_apps','epic games','riot games'], cat:'游戏' },
  { segs:['backup','backups','xwechat_files'], cat:'备份' },
  { segs:['windows'], cat:'系统目录' },
  { segs:['windows.old'], cat:'旧系统' },
  { segs:['program files','program files (x86)'], cat:'程序目录' },
  { segs:['programdata'], cat:'应用数据' },
  { segs:['appdata'], cat:'应用数据' },
  { segs:['users'], cat:'用户数据' },
  { segs:['documents','downloads','desktop','pictures','videos','music','onedrive'], cat:'用户数据' },
  { segs:['node_modules','.git','dist','build','target','__pycache__','venv','.venv','.gradle','.idea','.vscode'], cat:'开发工程' },
  { segs:['temp','tmp','cache','caches'], cat:'临时/缓存' },
  { segs:['$recycle.bin'], cat:'回收站' }
];

// ---------- 位置锚（P1-4）：段名必须出现在标准位置，不能全路径散查 ----------
// segs 是去掉盘符后的完整路径段数组（小写；engine-core splitSegs 保留扫描根以上的祖先段），
// 例：C:\Users\X\AppData\Local\Temp\a → ['users','x','appdata','local','temp','a']。
// 只按段名全局匹配会把 D:\projects\d3dscache、D:\backup\appdata\npm-cache 等用户目录误判为缓存；
// 这里用「连续段链 + 有序」匹配，宁缺勿误（正反例见 test/app-cache-rules.js）。
function chainAt(segs, start, chain) {
  if (!Array.isArray(segs) || start < 0 || start + chain.length > segs.length) return false;
  for (let j = 0; j < chain.length; j++) if (segs[start + j] !== chain[j]) return false;
  return true;
}
function startsWithChain(segs, chain) { return chainAt(segs, 0, chain); }
function hasSeg(segs, name) { return Array.isArray(segs) && segs.indexOf(name) >= 0; }
// 用户 AppData 链：users,<用户名>,appdata,(local|roaming|locallow)，返回 appdata 基目录的下标，没有返回 -1。
// A 整改：完整用户目录备份（如 backup/Users/K/AppData/Local/D3DSCache）不得被当作真实用户缓存。
// 用户链出现在盘根之后（下标 0）是标准位置；出现在备份/复制/归档目录之下时拒绝匹配。
const BACKUP_TREE_NAMES = ['backup', 'backups', 'bak', 'copy', 'archive', 'archives', 'old', '备份', '归档', '副本'];
function isBackupSeg(s) { return BACKUP_TREE_NAMES.indexOf(String(s || '').toLowerCase()) >= 0; }
function inBackupTree(segs, before) {
  if (!Array.isArray(segs) || before <= 0) return false;
  for (let i = 0; i < before; i++) if (isBackupSeg(segs[i])) return true;
  return false;
}
// 路径是否位于备份/复制/归档目录树内（A 整改：完整用户目录备份等保守否决，宁漏不误伤）
// 只按目录段（整段精确匹配）判定，文件名 copy.bin / old.bin 不算备份树。
// R11 已知取舍（不改行为）：备份树内的可清理缓存同样被保守否决（宁可漏清也不误伤）；
// 规则只认整段目录名（backup/backups/bak/copy/archive/archives/old/备份/归档/副本），
// 不按子串/文件名命中，因此 `my-backup-notes` 这类目录不会被误判，而真备份树会被整树保留。
function isBackupTreePath(p, isFile) {
  const segs = String(p || '').replace(/\//g, '\\').replace(/^[a-zA-Z]:[\\/]?/, '').split(/[\\/]+/).filter(Boolean).map(function (s) { return s.toLowerCase(); });
  const n = (isFile === true && segs.length > 0) ? segs.length - 1 : segs.length;
  return inBackupTree(segs, n);
}
function appDataPos(segs) {
  if (!Array.isArray(segs)) return -1;
  for (let i = 0; i + 3 < segs.length; i++) {
    if (segs[i] !== 'users' || segs[i + 2] !== 'appdata') continue;
    if (inBackupTree(segs, i)) continue;
    const base = segs[i + 3];
    if (base === 'local' || base === 'roaming' || base === 'locallow') return i + 3;
  }
  return -1;
}
// AppData 链成立，且链之后的段里含全部 tokens（精确段）。不传 tokens 只校验链本身。
function inAppData(segs, tokens) {
  const at = appDataPos(segs);
  if (at < 0) return false;
  for (const t of (tokens || [])) if (segs.indexOf(t, at + 1) < 0) return false;
  return true;
}
// AppData 链之后紧跟 sub（连续）：users,<u>,appdata,<base>,<sub...>
function inAppDataSub(segs, sub) {
  if (!Array.isArray(segs) || !sub || !sub.length) return false;
  for (let i = 0; i + 3 < segs.length; i++) {
    if (segs[i] !== 'users' || segs[i + 2] !== 'appdata') continue;
    if (inBackupTree(segs, i)) continue;
    const base = segs[i + 3];
    if (base !== 'local' && base !== 'roaming' && base !== 'locallow') continue;
    if (chainAt(segs, i + 4, sub)) return true;
  }
  return false;
}
// 用户主目录链：users,<用户名>,<sub...> 连续（如 users,x,.cache,torch,hub）。
// 与 appDataPos 同法扫描任意位置——扫描根若在用户目录内部，segs 前缀还有祖先段。
// A 整改：备份树下的 users 链同样否决。
function inUserHomeSub(segs, sub) {
  if (!Array.isArray(segs) || !sub || !sub.length) return false;
  for (let i = 0; i + 1 < segs.length; i++) {
    if (segs[i] !== 'users' || !segs[i + 1]) continue;
    if (inBackupTree(segs, i)) continue;
    if (chainAt(segs, i + 2, sub)) return true;
  }
  return false;
}
function isBrowserCache(segs) {
  if (!inAppData(segs)) return false;
  const vendor = hasSeg(segs, 'chrome') || hasSeg(segs, 'msedge') || hasSeg(segs, 'microsoft edge') ||
    hasSeg(segs, 'firefox') || hasSeg(segs, 'chromium') || (hasSeg(segs, 'microsoft') && hasSeg(segs, 'edge'));
  if (!vendor) return false;
  return hasSeg(segs, 'cache') || hasSeg(segs, 'cacheddata') || hasSeg(segs, 'code cache') || hasSeg(segs, 'gpucache');
}

const JUNK_RULES = [
  { label:'回收站', match:s => startsWithChain(s, ['$recycle.bin']) },
  { label:'用户临时目录', match:s => inAppDataSub(s, ['temp']) },
  { label:'Windows 临时', match:s => startsWithChain(s, ['windows', 'temp']) },
  { label:'Windows 预读取', match:s => startsWithChain(s, ['windows', 'prefetch']) },
  { label:'Windows 更新缓存', match:s => startsWithChain(s, ['windows', 'softwaredistribution', 'download']) },
  { label:'浏览器缓存', match:s => isBrowserCache(s) },
  { label:'缩略图缓存', match:s => inAppData(s) && hasSeg(s, 'explorer') && (hasSeg(s, 'thumbcache') || hasSeg(s, 'thumbnails') || hasSeg(s, 'iconcache')) },
  { label:'Windows.old', match:s => startsWithChain(s, ['windows.old']) },
  // ---- v0.13：已知可重建的应用缓存（AppData；ProgramData 受 guard 保护，不在此列）----
  // 全部锚定在用户 AppData 链之下 + 精确段名，宁缺勿误：正例/反例测试见 test/app-cache-rules.js。
  { label:'Chrome 本地模型', match:s => inAppData(s) && hasSeg(s, 'chrome') && hasSeg(s, 'optguideondevicemodel') },
  { label:'DirectX 着色器缓存', match:s => inAppData(s) && hasSeg(s, 'd3dscache') },
  { label:'NVIDIA 着色器缓存', match:s => inAppData(s) && hasSeg(s, 'nvidia') && hasSeg(s, 'dxcache') },
  { label:'uv 缓存', match:s => inAppData(s, ['uv', 'cache']) },
  { label:'npm 缓存', match:s => inAppData(s, ['npm-cache']) },
  // ---- v0.20：开发工具缓存（锚定：用户 AppData 链 / 用户主目录 .cache 链；只收可重建缓存）----
  // 默认路径依据：Playwright 官方文档 %USERPROFILE%\AppData\Local\ms-playwright；
  // pip 官方文档 %LocalAppData%\pip\Cache；PyTorch torch.hub 默认 ~/.cache/torch/hub。
  { label:'Playwright 浏览器缓存', match:s => inAppDataSub(s, ['ms-playwright']) },
  { label:'pip 缓存', match:s => inAppDataSub(s, ['pip', 'cache']) },
  { label:'PyTorch 缓存', match:s => inUserHomeSub(s, ['.cache', 'torch', 'hub']) }
];

// 进入 junk-temp 建议（可一键清理）的垃圾 label 白名单（v0.13 起从 engine-core 挪到规则单源，
// 避免新增 JUNK_RULES 时忘记同步导致规则只统计不可清理）。
const JUNK_TEMP_LABELS = ['用户临时目录', 'Windows 临时', 'Windows 预读取', 'Windows 更新缓存', '浏览器缓存', '缩略图缓存',
  'Chrome 本地模型', 'DirectX 着色器缓存', 'NVIDIA 着色器缓存', 'uv 缓存', 'npm 缓存',
  'Playwright 浏览器缓存', 'pip 缓存', 'PyTorch 缓存'];

// ---- v0.20：只读清单（永不进入 JUNK_RULES / JUNK_TEMP_LABELS / 任何 clean 类型）----
// 这些路径要么是用户自己下载的模型（删了要重下数 GB）、要么是虚拟磁盘（删了丢数据）、
// 要么在受保护的 ProgramData（guard 拒绝清理）。只报告大小与处理建议，不提供自动清理。
// AI 模型默认路径依据官方文档核定为：Ollama %USERPROFILE%\.ollama\models（docs.ollama.com/faq）、
// HuggingFace ~/.cache/huggingface/hub（HF 文档默认 CACHE_DIR）、LM Studio ~/.lmstudio/models（lmstudio.ai）。
const READONLY_RULES = [
  { label:'Ollama 模型', kind:'ai-model', match:s => inUserHomeSub(s, ['.ollama', 'models']),
    hint:'模型文件：用 ollama rm <模型> 管理，不自动清理' },
  { label:'HuggingFace 模型缓存', kind:'ai-model', match:s => inUserHomeSub(s, ['.cache', 'huggingface', 'hub']),
    hint:'模型缓存：用 hf cache rm / prune 管理，不自动清理' },
  { label:'LM Studio 模型', kind:'ai-model', match:s => inUserHomeSub(s, ['.lmstudio', 'models']),
    hint:'模型文件：在 LM Studio 内删除不需要的模型，不自动清理' },
  { label:'WSL/Docker 虚拟磁盘', kind:'vhd', fileLevel:true,
    match:(s, ext) => ext === 'vhdx' && ((inAppDataSub(s, ['packages']) && hasSeg(s, 'localstate')) || (inAppDataSub(s, ['docker']) && hasSeg(s, 'wsl'))),
    hint:'不要删除（会丢数据）；关闭后压缩：wsl --manage <发行版> --set-sparse true，或 Optimize-VHD -Mode Full / diskpart compact vdisk' },
  { label:'NVIDIA 更新缓存', kind:'programdata',
    match:s => startsWithChain(s, ['programdata', 'nvidia corporation', 'nvidia app', 'updateframework', 'ota-artifacts']),
    hint:'ProgramData 受保护目录（驱动更新包缓存）；确认无更新任务后可人工清理或关闭自动下载' },
  { label:'Logitech G HUB 资源缓存', kind:'programdata',
    match:s => startsWithChain(s, ['programdata', 'lghub', 'depots']),
    hint:'ProgramData 受保护目录（G HUB 设备资源/更新包）；退出 G HUB 后可人工清理' },
  { label:'安装器包缓存', kind:'programdata',
    match:s => startsWithChain(s, ['programdata', 'package cache']),
    hint:'ProgramData 受保护目录（Visual Studio/VC++ 等安装器缓存）；卸载/修复可能需要，勿直接删' }
];

// 只读清单根目录（与 junkRootFor 同语义：目录型取最浅命中前缀；文件型返回 fileLevel）。
function readonlyFor(segs, ext) {
  if (!Array.isArray(segs) || segs.length === 0) return null;
  for (const r of READONLY_RULES) {
    if (!r.match(segs, ext)) continue;
    if (r.fileLevel) return { label: r.label, kind: r.kind, hint: r.hint, fileLevel: true };
    for (let k = 1; k <= segs.length; k++) {
      if (r.match(segs.slice(0, k), ext)) return { label: r.label, kind: r.kind, hint: r.hint, prefixLen: k };
    }
    return { label: r.label, kind: r.kind, hint: r.hint, prefixLen: segs.length };
  }
  return null;
}

// 垃圾「根目录」：给一个目录的段数组，返回命中规则的最浅前缀（label + 前缀段）。
// 例：AppData\Local\Temp\sop-xxx → 用户临时目录 → 前缀到 AppData\Local\Temp。
// v0.12 起 junk-temp 的候选记录根目录而不是采样命中的深层子目录——否则 estBytes 说 40 GB，
// 清理清单却只覆盖 300 个采样目录。
function junkRootFor(segs) {
  if (!Array.isArray(segs) || segs.length === 0) return null;
  for (const r of JUNK_RULES) {
    if (!r.match(segs)) continue;
    for (let k = 1; k <= segs.length; k++) {
      if (r.match(segs.slice(0, k))) return { label: r.label, segs: segs.slice(0, k) };
    }
    return { label: r.label, segs: segs.slice() };
  }
  return null;
}

const AUTO_SKIP = ['system volume information'];

const USER_ZONE_SEGS = ['downloads', 'documents', 'desktop', 'pictures', 'videos', 'music', 'onedrive'];

// OneDrive 云端同步段：哈希会触发占位文件静默下载、删除会同步影响云端 —— 破坏性操作整体排除
const CLOUD_SYNC_SEG = 'onedrive';

const APP_ZONE_SEGS = [
  'steamapps', 'wegameapps', 'rail_apps', 'epic games', 'gog games', 'gog galaxy',
  'battle.net', 'origin games', 'xboxgames', 'ubisoft game launcher', 'blizzard', 'ubisoft'
];

const DRIVE_ROOT_SKIP = [
  'windows', 'program files', 'program files (x86)', 'programdata', 'users',
  '$recycle.bin', 'system volume information', 'recovery', 'perflogs',
  'intel', 'msocache', 'config.msi', 'onekey', 'oneclick', 'dsh', '.dsh',
  '整理区', 'temp', 'tmp'
];

const PROG_NAME_HINTS = [
  'steam', 'wegame', 'epic', 'gog', 'battle.net', 'origin', 'xbox', 'ubisoft', 'blizzard', 'razer', 'logitech',
  'qq', 'wechat', 'weixin', '微信', 'tim', '钉钉', 'dingtalk', 'alipay', '支付宝', 'wps', 'office', 'vs code', 'vscode',
  'visual studio', 'jetbrains', 'idea', 'pycharm', 'goland', 'webstorm', 'android', 'sdk', 'ndk', 'nodejs', 'node',
  'python', 'anaconda', 'miniconda', 'rust', 'cargo', 'golang', 'unity', 'unreal', 'ue4', 'ue5', 'blender', 'photoshop', 'adobe',
  'autocad', 'cad', 'chrome', 'firefox', 'edge', '360', 'tencent', 'baidu', 'alibaba', 'netease', 'youdao', 'obs', 'bandizip',
  'winrar', '7-zip', '7zip', 'vmware', 'virtualbox', 'docker', 'wsl', 'git', 'svn', 'maven', 'gradle', 'npm', 'yarn', 'pnpm',
  'mysql', 'postgresql', 'oracle', 'mongodb', 'redis', 'nginx', 'tomcat', 'java', 'jdk', 'jre', 'dotnet', 'vcredist', 'directx',
  'vulkan', 'cuda', 'nvidia', 'amd', 'driver', '驱动', '游戏', 'games', 'game', 'lol', '英雄联盟', 'dota', 'csgo', 'cs2', 'valorant',
  'genshin', '原神', 'mihoyo', 'miyoho', 'star rail', '崩坏', 'apex', 'pubg', '绝地求生', 'minecraft', '我的世界'
];

const PROG_DIR_HINTS = ['steamapps', 'wegameapps', 'rail_apps', 'bin', 'exe', 'release', 'debug'];

const PROG_EXT = { exe: 1, dll: 1, msi: 1, msix: 1, appx: 1, sys: 1, bat: 1, cmd: 1 };

const ORG_CAT_MAP = { '媒体': '媒体', '图片': '图片', '文档': '文档', '安装包': '安装包', '压缩包': '压缩包', '虚拟磁盘': '虚拟磁盘', '数据库': '数据库', '备份': '备份' };

// 只读清单路径判定（统一执行前校验用）：路径本身或其任一祖先命中 READONLY_RULES 即只读。
// isFile 明确给出时按文件判（vhdx 等 fileLevel 规则只在完整文件名上匹配）；未给时保守两者都查。
// R11 已知窄缝（不改行为）：isFile === false（空目录候选收集）只查祖先、不查目录自身，
// 因此只读清单根目录本身（如空的 `.ollama\models`）若恰好为空会进入 empty-dirs 样本——
// 空目录没有数据、删除不丢模型/镜像，属「不额外扩大只读否决」的保守取舍；其内部文件与
// 子目录仍被祖先规则拒绝。
function readonlyInfoForPath(p, isFile) {
  const raw = String(p || '').replace(/\//g, '\\').replace(/[\\/]+$/, '');
  const segs = raw.replace(/^[a-zA-Z]:[\\/]?/, '').split(/[\\/]+/).filter(Boolean).map(function (s) { return s.toLowerCase(); });
  if (!segs.length) return null;
  const last = segs[segs.length - 1];
  const dot = last.lastIndexOf('.');
  const ext = (dot > 0 && dot < last.length - 1) ? last.slice(dot + 1) : '';
  if (isFile !== false) {
    const hit = readonlyFor(segs, isFile === true ? ext : (ext || ''));
    if (hit) return hit;
  }
  if (isFile === undefined) {
    const dirHit = readonlyFor(segs, '');
    if (dirHit && !dirHit.fileLevel) return dirHit;
  }
  // 祖先目录命中目录型只读规则（如 .ollama/models 下的任意文件）
  for (let k = segs.length - 1; k >= 1; k--) {
    const hit = readonlyFor(segs.slice(0, k), '');
    if (hit && !hit.fileLevel) return hit;
  }
  return null;
}

module.exports = {
  DAYS, DEFAULTS,
  DUP_FULL_LIMIT, DUP_HEAD, DUP_TAIL, WIDE_MAX_FILES, WIDE_MAX_BYTES, LOOSE_MAX, MAX_DEPTH, CONCURRENCY,
  EXT_CAT, EXT_JUNK, DIR_CAT_RULES, JUNK_RULES, JUNK_TEMP_LABELS, READONLY_RULES, AUTO_SKIP, CLOUD_SYNC_SEG,
  dirCat, catOf, junkRootFor, readonlyFor, readonlyInfoForPath, inUserHomeSub, inBackupTree, isBackupTreePath,
  USER_ZONE_SEGS, APP_ZONE_SEGS, DRIVE_ROOT_SKIP,
  PROG_NAME_HINTS, PROG_DIR_HINTS, PROG_EXT, ORG_CAT_MAP,
};
