'use strict';
/* disk-clean GUI frontend core: shared state, helpers, i18n, navigation.
   Zero-dependency classic script; every module attaches to window.DC.
   Talks to the engine --serve HTTP layer via the Bearer token injected by the
   C# shell (window.__DSK_TOKEN__), which is the only production path. */
(function () {
  var DC = window.DC = window.DC || {};

  var BASE = window.__DSK_URL__ || ('http://127.0.0.1:' + (window.location.port || '8080'));
  /* The query-string fallback exists only for headless browser testing
     (msedge --headless=new ...?token=...). The server rejects query tokens
     unless it was started with DSK_ALLOW_QUERY_TOKEN=1, so this cannot
     silently become a production channel. */
  var TOKEN = window.__DSK_TOKEN__ || new URLSearchParams(window.location.search).get('token') || '';

  /* ---------- shared state (one copy for every module) ---------- */
  DC.state = {
    selectedDrives: [],     // drives checked on the home view
    scanning: false,
    lastDrives: [],         // /api/drives cache (confirm modal / totals / dynamic drive letters)
    currentJobId: null,     // current scan job (used by cancel)
    lastScanRoots: [],      // roots of the last scan (dedup reuses the same range)
    currentView: 'home',
    lang: localStorage.getItem('dc_lang') || 'zh'
  };
  var S = DC.state;

  /* ---------- tiny helpers ---------- */
  var $ = function (id) { return document.getElementById(id); };
  var el = function (tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };

  function fmtBytes(n) {
    if (n === null || n === undefined || n < 0) return '-';
    var u = ['B', 'KB', 'MB', 'GB', 'TB'];
    var v = n, k = 0;
    while (v >= 1024 && k < u.length - 1) { v /= 1024; k++; }
    return v.toFixed(v >= 100 ? 0 : 1) + ' ' + u[k];
  }
  function fmtDur(ms) {
    if (!ms) return '-';
    return (ms / 1000).toFixed(1) + 's';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function api(path, body) {
    var opts = { method: body === undefined ? 'GET' : 'POST', headers: {} };
    if (TOKEN) opts.headers['Authorization'] = 'Bearer ' + TOKEN;
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(BASE + path, opts).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: 'bad response' }; }).then(function (j) {
        if (!r.ok || !j || j.ok === false) {
          var err = new Error((j && j.error) || ('HTTP ' + r.status));
          err.status = r.status;
          throw err;
        }
        return j;
      });
    });
  }

  function toast(msg, type) {
    var t = el('div', 'toast ' + (type || ''), esc(msg));
    t.setAttribute('role', type === 'err' ? 'alert' : 'status');
    t.setAttribute('aria-live', type === 'err' ? 'assertive' : 'polite');
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3200);
  }

  function mkInput(ph, val) {
    var i = el('input', 'input');
    i.placeholder = ph;
    if (val) i.value = val;
    return i;
  }

  /* ---------- modal confirm（含焦点管理 / Esc 关闭 / 焦点恢复） ---------- */
  var modalCb = null;
  var modalLastFocus = null;
  function closeModal() {
    var wrap = $('modalWrap');
    wrap.classList.add('hidden');
    modalCb = null;
    if (modalLastFocus && modalLastFocus.focus) { try { modalLastFocus.focus(); } catch (e) { /* ignore */ } }
    modalLastFocus = null;
  }
  function confirmModal(title, bodyHtml, okLabel, cb, danger) {
    modalLastFocus = document.activeElement;
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = bodyHtml;
    $('modalOk').textContent = okLabel || '确认';
    $('modalOk').className = 'btn ' + (danger === false ? 'primary' : 'danger');
    $('modalWrap').classList.remove('hidden');
    modalCb = cb;
    try { $('modalOk').focus(); } catch (e) { /* ignore */ }
  }
  $('modalCancel').addEventListener('click', closeModal);
  $('modalOk').addEventListener('click', function () {
    // 先关弹窗再回调；回调会读取弹窗内 input（如确认勾选）
    var cb = modalCb;
    $('modalWrap').classList.add('hidden');
    modalCb = null;
    if (cb) cb();
    if (modalLastFocus && modalLastFocus.focus) { try { modalLastFocus.focus(); } catch (e) { /* ignore */ } }
    modalLastFocus = null;
  });
  document.addEventListener('keydown', function (e) {
    var wrap = $('modalWrap');
    if (!wrap || wrap.classList.contains('hidden')) return;
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
    if (e.key === 'Tab') {
      var focusables = wrap.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])');
      if (!focusables.length) return;
      var first = focusables[0], last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  /* ---------- i18n (zh default, en switch; stored in localStorage) ---------- */
  var I18N = {
    zh: {
      'nav.home': '主页', 'nav.advanced': '高级',
      'nav.organize': '整理', 'nav.health': '健康', 'nav.dedup': '去重', 'nav.similar': '相似图片', 'nav.quota': '配额',
      'nav.mft': 'MFT 快扫', 'nav.schedule': '计划任务', 'nav.config': '配置', 'nav.audit': '审计',
      'foot.admin': '需要管理员权限',
      'home.title': '磁盘清理与分析',
      'home.sub': '扫描磁盘，获取智能建议，一键安全清理缓存与大文件。',
      'home.drives': '选择要扫描的磁盘', 'home.exclude': '排除路径（分号分隔，可选）',
      'home.scanBtn': '开始扫描', 'home.statTotal': '总大小', 'home.statFiles': '文件',
      'home.generatedAt': '生成时间', 'home.reportStale': '报告已过期，建议重新扫描',
      'home.statDirs': '目录', 'home.statEmpty': '空目录', 'home.statDur': '耗时',
      'home.categories': '类别分布',
      'home.mftPrepass': 'MFT 概览（单盘符根默认尝试，可关）',
      'confirm.scanTitle': '确认扫描范围', 'confirm.scanHint': '扫描只读，不删除任何文件。',
      'drive.selectAll': '全选', 'drive.clear': '清空',
      'scan.cancel': '取消扫描', 'scan.cancelReq': '已请求取消扫描…',
      'scan.mftPhase': 'MFT 概览已就绪，正在遍历补全…',
      'msg.scanCancelled': '扫描已取消（显示部分结果）', 'msg.cancelledBadge': '已取消',
      'msg.staleStats': '（统计为清理前快照，可再次扫描刷新）',
      'common.cancel': '取消', 'common.confirm': '确认', 'common.run': '执行',
      'common.preview': '预览', 'common.rollback': '回滚', 'common.refresh': '刷新',
      'sugg.organize-folders': '目录整理建议', 'sugg.stale-large': '长期未用大文件',
      'sugg.duplicates': '重复文件', 'sugg.recycle-bin': '回收站', 'sugg.empty-dirs': '空文件夹',
      'sugg.junk-temp': '临时/缓存垃圾',
      'sugg.clean': '清理', 'sugg.organize': '查看计划', 'sugg.view': '查看',
      'scan.scanning': '扫描中…', 'scan.finish': '扫描完成',
      'msg.noDrives': '请至少选择一个磁盘', 'msg.noReport': '尚无报告，请先扫描',
      'rep.tabOverview': '概览', 'rep.tabClean': '清理中心', 'rep.tabDupes': '重复文件', 'rep.tabOrganize': '整理建议',
      'rep.cleanHint': '点击「一键清理」会先预览再执行（移入回收站，可恢复），全部写入审计日志。统计为扫描时快照。',
      'rep.cleanBtn': '一键清理', 'rep.cleaning': '清理中…',
      'rep.dupNone': '本次扫描未发现重复文件。可到「高级 → 去重」做全盘深度查重。',
      'rep.dupCoverage': '查重覆盖：', 'rep.dupGoDeep': '去深度查重 →',
      'rep.dupCleanAll': '全部移入回收站', 'rep.keep': '保留', 'rep.delN': '删除 {n} 个副本', 'rep.removeCopies': '可删除副本',
      'rep.orgGo': '去整理页生成计划 →', 'rep.orgNone': '未发现可整理的散落目录/文件',
      'rep.healthOverall': '系统存储健康', 'rep.volTitle': '承载的卷', 'rep.refresh': '刷新',
      'health.temp': '温度', 'health.wear': 'SSD 寿命已用', 'health.poh': '通电时间', 'health.powerCycle': '通电次数',
      'health.startStop': '启停次数', 'health.loadUnload': '磁头加载次数',
      'similar.readOnly': '只读检测：不会删除或移动任何文件。相似 ≠ 完全相同，删除前请人工确认。',
      'similar.rootsLabel': '扫描范围（留空使用最近一次扫描范围；分号分隔多个目录）',
      'similar.rootsPh': '例如 D:\\Pictures;C:\\Users\\me\\Pictures',
      'similar.threshold': '相似阈值（0–7，越小越严格）',
      'similar.run': '检测相似图片', 'similar.running': '检测中…（读取并解码图片，可能较慢）',
      'similar.scanned': '已扫描图片', 'similar.groups': '相似组', 'similar.redundant': '冗余文件',
      'similar.thresholdUsed': '实际阈值', 'similar.elapsed': '耗时',
      'similar.empty': '未发现相似图片',
      'similar.truncated': '达到文件数量上限，结果不完整',
      'similar.groupsTruncated': '仅显示前 {n} 组',
      'similar.skipped': '跳过：',
      'similar.rootsUsed': '扫描范围：',
      'home.selectedN': '已选 {n} 个', 'home.noneSelected': '未选择任何磁盘',
      'common.loading': '加载中…', 'common.retry': '重试',
      'err.loadingFailed': '加载失败：',
    },
    en: {
      'nav.home': 'Home', 'nav.advanced': 'Advanced',
      'nav.organize': 'Organize', 'nav.health': 'Health', 'nav.dedup': 'Dedup', 'nav.similar': 'Similar Images', 'nav.quota': 'Quota',
      'nav.mft': 'MFT Scan', 'nav.schedule': 'Schedule', 'nav.config': 'Config', 'nav.audit': 'Audit',
      'foot.admin': 'Requires admin',
      'home.title': 'Disk Cleanup & Analysis',
      'home.sub': 'Scan your disks, get smart suggestions, clean caches and large files with one click.',
      'home.drives': 'Select drives to scan', 'home.exclude': 'Exclude paths (; separated, optional)',
      'home.scanBtn': 'Start Scan', 'home.statTotal': 'Total', 'home.statFiles': 'Files',
      'home.generatedAt': 'Generated', 'home.reportStale': 'Report is stale, rescan recommended',
      'home.statDirs': 'Dirs', 'home.statEmpty': 'Empty Dirs', 'home.statDur': 'Duration',
      'home.categories': 'Categories',
      'home.mftPrepass': 'MFT overview (auto on single drive root; can disable)',
      'confirm.scanTitle': 'Confirm scan scope', 'confirm.scanHint': 'Scan is read-only; no files will be deleted.',
      'drive.selectAll': 'Select all', 'drive.clear': 'Clear',
      'scan.cancel': 'Cancel scan', 'scan.cancelReq': 'Cancel requested…',
      'scan.mftPhase': 'MFT overview ready; traversing…',
      'msg.scanCancelled': 'Scan cancelled (partial results shown)', 'msg.cancelledBadge': 'cancelled',
      'msg.staleStats': '(Stats are a pre-cleanup snapshot; re-scan to refresh)',
      'common.cancel': 'Cancel', 'common.confirm': 'Confirm', 'common.run': 'Run',
      'common.preview': 'Preview', 'common.rollback': 'Rollback', 'common.refresh': 'Refresh',
      'sugg.organize-folders': 'Organize folders', 'sugg.stale-large': 'Stale large files',
      'sugg.duplicates': 'Duplicates', 'sugg.recycle-bin': 'Recycle bin', 'sugg.empty-dirs': 'Empty dirs',
      'sugg.junk-temp': 'Temp/cache junk',
      'sugg.clean': 'Clean', 'sugg.organize': 'Plan', 'sugg.view': 'View',
      'scan.scanning': 'Scanning…', 'scan.finish': 'Scan finished',
      'msg.noDrives': 'Select at least one drive', 'msg.noReport': 'No report yet — scan first',
      'rep.tabOverview': 'Overview', 'rep.tabClean': 'Clean Center', 'rep.tabDupes': 'Duplicates', 'rep.tabOrganize': 'Organize',
      'rep.cleanHint': 'One-click clean previews first, then moves to Recycle Bin (recoverable). All actions are audited. Stats are a pre-cleanup snapshot.',
      'rep.cleanBtn': 'Clean', 'rep.cleaning': 'Cleaning…',
      'rep.dupNone': 'No duplicates found in this scan. Use Advanced → Dedup for a full deep scan.',
      'rep.dupCoverage': 'Dedup coverage: ', 'rep.dupGoDeep': 'Deep dedup →',
      'rep.dupCleanAll': 'Move all to Recycle Bin', 'rep.keep': 'Keep', 'rep.delN': 'Delete {n} copies', 'rep.removeCopies': 'Removable copies',
      'rep.orgGo': 'Go to Organize →', 'rep.orgNone': 'No loose folders/files to organize',
      'rep.healthOverall': 'Storage health', 'rep.volTitle': 'Volumes', 'rep.refresh': 'Refresh',
      'health.temp': 'Temperature', 'health.wear': 'SSD wear used', 'health.poh': 'Power-on hours', 'health.powerCycle': 'Power cycles',
      'health.startStop': 'Start/stop cycles', 'health.loadUnload': 'Head load cycles',
      'similar.readOnly': 'Read-only check: no files are deleted or moved. Similar is not identical — review before deleting.',
      'similar.rootsLabel': 'Scan roots (blank = last scan roots; separate with ;)',
      'similar.rootsPh': 'e.g. D:\\Pictures;C:\\Users\\me\\Pictures',
      'similar.threshold': 'Similarity threshold (0–7, lower = stricter)',
      'similar.run': 'Find similar images', 'similar.running': 'Scanning… (decoding images, may be slow)',
      'similar.scanned': 'Images scanned', 'similar.groups': 'Groups', 'similar.redundant': 'Redundant files',
      'similar.thresholdUsed': 'Threshold', 'similar.elapsed': 'Elapsed',
      'similar.empty': 'No similar images found',
      'similar.truncated': 'File cap reached; results are incomplete',
      'similar.groupsTruncated': 'Showing first {n} groups only',
      'similar.skipped': 'Skipped: ',
      'similar.rootsUsed': 'Scan roots: ',
      'home.selectedN': '{n} selected', 'home.noneSelected': 'No drive selected',
      'common.loading': 'Loading…', 'common.retry': 'Retry',
      'err.loadingFailed': 'Failed to load: ',
    }
  };
  function t(key) { var d = I18N[S.lang] || I18N.zh; return d[key] || key; }
  function applyI18n() {
    document.querySelectorAll('[data-i18n]').forEach(function (node) { node.textContent = t(node.getAttribute('data-i18n')); });
    document.querySelectorAll('[data-i18n-ph]').forEach(function (node) { node.placeholder = t(node.getAttribute('data-i18n-ph')); });
    $('langBtn').textContent = S.lang === 'zh' ? 'EN' : '中文';
    document.documentElement.lang = S.lang;
  }
  $('langBtn').addEventListener('click', function () {
    S.lang = S.lang === 'zh' ? 'en' : 'zh';
    localStorage.setItem('dc_lang', S.lang);
    applyI18n();
    refreshCurrentView();
  });

  /* ---------- navigation ---------- */
  function switchView(name) {
    S.currentView = name;
    document.querySelectorAll('.nav-item').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-view') === name); });
    document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + name); });
    refreshCurrentView();
  }
  document.querySelectorAll('.nav-item').forEach(function (b) {
    b.addEventListener('click', function () { switchView(b.getAttribute('data-view')); });
  });
  function refreshCurrentView() {
    var v = S.currentView;
    if (v === 'home') DC.home.loadDrives();
    else if (v === 'organize') DC.views.organize();
    else if (v === 'health') DC.views.health();
    else if (v === 'dedup') DC.views.dedup();
    else if (v === 'similar') DC.views.similar();
    else if (v === 'quota') DC.views.quota();
    else if (v === 'mft') DC.views.mft();
    else if (v === 'schedule') DC.views.schedule();
    else if (v === 'config') DC.views.config();
    else if (v === 'audit') DC.views.audit();
  }

  DC.$ = $;
  DC.el = el;
  DC.esc = esc;
  DC.fmtBytes = fmtBytes;
  DC.fmtDur = fmtDur;
  DC.api = api;
  DC.toast = toast;
  DC.mkInput = mkInput;
  DC.confirmModal = confirmModal;
  DC.t = t;
  DC.applyI18n = applyI18n;
  DC.switchView = switchView;
  DC.refreshCurrentView = refreshCurrentView;
})();
