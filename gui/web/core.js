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
      return r.json().catch(function () { return { ok: false, error: t('err.badResponse') }; }).then(function (j) {
        if (!r.ok || !j || j.ok === false) {
          var err = new Error((j && j.error) || ('HTTP ' + r.status));
          err.status = r.status;
          err.payload = j || null;
          throw err;
        }
        return j;
      });
    });
  }

  function announce(msg) {
    var l = $('liveStatus');
    if (!l) return;
    l.textContent = '';
    setTimeout(function () { l.textContent = String(msg || ''); }, 20);
  }

  function toast(msg, type) {
    var t = el('div', 'toast ' + (type || ''), esc(msg));
    t.setAttribute('role', type === 'err' ? 'alert' : 'status');
    t.setAttribute('aria-live', type === 'err' ? 'assertive' : 'polite');
    document.body.appendChild(t);
    announce(msg);
    setTimeout(function () { t.remove(); }, 3200);
  }

  function mkInput(ph, val) {
    var i = el('input', 'input');
    i.placeholder = ph;
    if (val) i.value = val;
    return i;
  }

  /* ---------- modal confirm（含 inert 背景 / 焦点管理 / Esc 关闭 / 焦点恢复） ---------- */
  var modalCb = null;
  var modalLastFocus = null;
  var modalOpen = false;

  function setModalBackground(inertOn) {
    var app = $('app');
    if (app) {
      if (inertOn) { app.setAttribute('inert', ''); app.setAttribute('aria-hidden', 'true'); }
      else { app.removeAttribute('inert'); app.removeAttribute('aria-hidden'); }
    }
    try { document.body.style.overflow = inertOn ? 'hidden' : ''; } catch (e) { /* ignore */ }
  }
  function modalFocusables(wrap) {
    return Array.prototype.slice.call(wrap.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'))
      .filter(function (n) { return !n.disabled && n.getAttribute('aria-hidden') !== 'true' && n.offsetParent !== null; });
  }
  function hideModal() {
    var wrap = $('modalWrap');
    wrap.classList.add('hidden');
    modalCb = null;
    modalOpen = false;
    setModalBackground(false);
  }
  function restoreFocus(target) {
    if (target && target.isConnected !== false && typeof target.focus === 'function') {
      try { target.focus(); } catch (e) { /* ignore */ }
    }
  }
  function closeModal() {
    var target = modalLastFocus;
    modalLastFocus = null;
    hideModal();
    restoreFocus(target);
  }
  function confirmModal(title, bodyHtml, okLabel, cb, danger, opts) {
    if (!modalOpen) modalLastFocus = document.activeElement;
    var ok = $('modalOk');
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = bodyHtml;
    ok.textContent = okLabel || t('common.confirm');
    ok.className = 'btn ' + (danger === false ? 'primary' : 'danger');
    ok.disabled = false;
    $('modalWrap').classList.remove('hidden');
    modalOpen = true;
    setModalBackground(true);
    modalCb = cb;
    // 破坏性/不可逆操作默认焦点放「取消」，避免回车直接执行；普通模态框聚焦确认。
    var focusTarget = (danger !== false) ? $('modalCancel') : ok;
    if (opts && opts.initialFocus) {
      var custom = null;
      try { custom = $('modalBody').querySelector(opts.initialFocus); } catch (e) { custom = null; }
      if (custom && !custom.disabled) focusTarget = custom;
    }
    try { focusTarget.focus(); } catch (e) { /* ignore */ }
  }
  $('modalCancel').addEventListener('click', closeModal);
  $('modalOk').addEventListener('click', function () {
    if ($('modalOk').disabled) return;
    // 先关弹窗再回调；回调可能同步打开下一个模态框（如预览→执行确认）。
    var cb = modalCb;
    var prevFocus = modalLastFocus;
    hideModal();
    if (cb) cb();
    if (!modalOpen) {
      modalLastFocus = null;
      restoreFocus(prevFocus);
    }
  });
  document.addEventListener('keydown', function (e) {
    var wrap = $('modalWrap');
    if (!wrap || !modalOpen) return;
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
    if (e.key === 'Tab') {
      var focusables = modalFocusables(wrap);
      if (!focusables.length) { e.preventDefault(); return; }
      var first = focusables[0], last = focusables[focusables.length - 1];
      if (!wrap.contains(document.activeElement)) { e.preventDefault(); first.focus(); return; }
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  document.addEventListener('focusin', function (e) {
    if (!modalOpen) return;
    var wrap = $('modalWrap');
    if (wrap && !wrap.contains(e.target)) {
      var f = modalFocusables(wrap);
      if (f.length) { try { f[0].focus(); } catch (e2) { /* ignore */ } }
    }
  });

  /* ---------- i18n (zh default, en switch; stored in localStorage) ---------- */
  var I18N = {
    zh: {
      'nav.home': '主页', 'nav.advanced': '高级',
      'nav.organize': '整理', 'nav.health': '健康', 'nav.dedup': '去重', 'nav.similar': '相似图片', 'nav.oddities': '问题文件', 'nav.quota': '配额',
      'nav.mft': 'MFT 快扫', 'nav.schedule': '计划任务', 'nav.config': '配置', 'nav.audit': '审计',
      'nav.label': '主导航',
      'foot.admin': '需要管理员权限',
      'lang.switch': '切换语言', 'lang.zhName': '中文',
      'home.title': '磁盘清理与分析',
      'home.sub': '扫描磁盘，获取智能建议，一键安全清理缓存与大文件。',
      'home.taskScan': '盘快满了：扫描并清理', 'home.taskDupes': '重复文件太多', 'home.taskOrganize': '目录太乱：整理',
      'home.taskScanDesc': '选择磁盘后扫描（只读），查看空间分布、类别与可释放量。',
      'home.taskDupesDesc': '检测重复文件与相似图片，支持硬链接合并与回滚。',
      'home.taskOrganizeDesc': '把散落目录整理进「整理区」，自动修复快捷方式并可回滚。',
      'home.onboardTitle': '三步安全上手',
      'home.onboardStep1': '1. 选择磁盘并点击「开始扫描」——扫描只读，不会修改任何文件。',
      'home.onboardStep2': '2. 在概览、清理中心、重复文件与整理建议中查看可执行摘要与建议（默认只预览）。',
      'home.onboardStep3': '3. 执行前列出实际路径；清理移入回收站可恢复，整理与硬链接可回滚。',
      'home.onboardDismiss': '知道了，开始使用', 'home.onboardDone': '可以开始扫描了',
      'home.drives': '选择要扫描的磁盘', 'home.exclude': '排除路径（分号分隔，可选）',
      'home.quick': '快扫（只查常见缓存）',
      'home.quickNote': '快扫只枚举常见缓存目录（各浏览器配置/临时目录/开发缓存等），不覆盖全盘。',
      'home.quickSingleRoot': '快扫需要恰好选择一个磁盘（当前多选）',
      'home.scanBtn': '开始扫描', 'home.statTotal': '总大小', 'home.statFiles': '文件',
      'home.generatedAt': '生成时间', 'home.generatedAtLine': '生成时间：{time}（{age}）',
      'home.reportStale': '报告已过期，建议重新扫描',
      'home.statDirs': '目录', 'home.statEmpty': '空目录', 'home.statDur': '耗时',
      'home.categories': '类别分布',
      'home.mftPrepass': 'MFT 概览（单盘符根默认尝试，可关）',
      'home.oddities': '顺带检查问题文件（慢）',
      'od.fromReport': '以下来自最近一次扫描报告（只读）；可手动重新检测。',
      'confirm.scanTitle': '确认扫描范围', 'confirm.scanHint': '扫描只读，不删除任何文件。',
      'home.scanConfirmRows': '将扫描以下磁盘：', 'home.scanConfirmRow': '{drive} 已用 {used} / {total}（可用 {avail}）',
      'home.scanConfirmTotal': '合计 {total}，可用 {avail}。',
      'home.excludeNote': '排除路径：{paths}', 'home.mftOffNote': 'MFT 概览已关闭（纯目录遍历）',
      'home.driveUsedLine': '已用 {bytes}', 'home.driveTotalLine': '共 {bytes}', 'home.driveFreeLine': '可用 {bytes}',
      'home.driveLowSpace': '剩余空间不足 10%',
      'home.scanRangeLabel': '扫描范围：', 'home.oneDriveSkipped': '☁️ OneDrive 云端文件 {n} 个未参与查重与清理（避免触发云端下载与删除）',
      'home.historyBtn': '历史报告', 'home.historyTitle': '报告历史',
      'home.historyEmpty': '还没有历史报告（每次扫描会自动归档）',
      'home.historyTitleNewOld': '报告历史（新→旧）', 'home.historyUnknownTime': '未知时间',
      'home.historyLoaded': '已载入历史报告：{name}', 'home.reportLoadFailed': '读取最近报告失败：{msg}',
      'home.historicalBanner': '历史报告（只读）：{name}。清理/整理/硬链接作用于当前报告，因此已禁用。',
      'home.ageDist': '文件年龄分布（按修改年份）',
      'home.scanFailed': '扫描失败：{msg}', 'home.progressLine': '文件 {files} | 目录 {dirs} | {bytes}',
      'home.mftProgressLine': '{phase}（{files} | {bytes}）',
      'drive.selectAll': '全选', 'drive.clear': '清空',
      'scan.cancel': '取消扫描', 'scan.cancelReq': '已请求取消扫描…',
      'scan.mftPhase': 'MFT 概览已就绪，正在遍历补全…',
      'msg.scanCancelled': '扫描已取消（显示部分结果）', 'msg.cancelledBadge': '已取消',
      'msg.staleStats': '（统计为清理前快照，可再次扫描刷新）',
      'common.cancel': '取消', 'common.confirm': '确认', 'common.run': '执行', 'common.close': '关闭', 'common.ok': '确定',
      'common.preview': '预览', 'common.rollback': '回滚', 'common.refresh': '刷新',
      'common.delete': '删除', 'common.add': '添加', 'common.set': '设置', 'common.reset': '重置',
      'sugg.organize-folders': '目录整理建议', 'sugg.stale-large': '长期未用大文件',
      'sugg.duplicates': '重复文件', 'sugg.recycle-bin': '回收站', 'sugg.empty-dirs': '空文件夹',
      'sugg.junk-temp': '临时/缓存垃圾', 'sugg.old-files': '老旧文件', 'sugg.unused-programs': '久未使用的程序（只读）', 'sugg.manual-cleanup': '手动处理清单（只读）',
      'rep.ageAll': '全部', 'rep.age24h': '24 小时前', 'rep.age1d': '1 天前', 'rep.age7d': '7 天前', 'rep.age30d': '30 天前', 'rep.age1y': '1 年前',
      'rep.ageHint': '只清理早于所选年龄的项',
      'sugg.clean': '清理', 'sugg.organize': '查看计划', 'sugg.view': '查看',
      'scan.scanning': '扫描中…', 'scan.finish': '扫描完成',
      'msg.noDrives': '请至少选择一个磁盘', 'msg.noReport': '尚无报告，请先扫描',
      'rep.noCandidates': '没有可清理的候选（可能都被安全闸门过滤，或本次扫描未发现该类型）',
      'rep.tabOverview': '概览', 'rep.tabClean': '清理中心', 'rep.tabDupes': '重复文件', 'rep.tabOrganize': '整理建议',
      'rep.tabsLabel': '报告视图',
      'rep.cleanHint': '点击「一键清理」会先预览再执行（移入回收站，可恢复），全部写入审计日志。统计为扫描时快照。',
      'rep.noReportCleanHint': '尚无扫描报告：先扫描获取清理建议；清空回收站不需要报告。',
      'rep.historicalDisabled': '当前是历史报告视图（只读）：清理/整理/硬链接已禁用。请重新扫描或载入最近报告后再操作。',
      'rep.execSummary': '可执行摘要', 'rep.execColItem': '项目', 'rep.execColSize': '估算大小', 'rep.execColRisk': '风险', 'rep.execColAction': '建议动作',
      'rep.execSizeNote': '「估算大小」是建议级估算，不是实际可释放量：清理项移入回收站（可恢复），整理是移动不是删除，清空回收站不可逆，人工确认项仅只读提示。',
      'risk.low': '低', 'risk.medium': '中', 'risk.high-irreversible': '高（不可逆）', 'risk.unknown': '未知',
      'rep.unusedTitle': '久未使用的程序（只读，共 {n} 个候选）', 'rep.unusedColName': '程序', 'rep.unusedColVersion': '版本',
      'rep.unusedColInstalled': '安装日期', 'rep.unusedColSize': '大小', 'rep.unusedColLastRun': '上次运行', 'rep.unusedColEvidence': '依据',
      'rep.manualTitle': '手动处理清单（只读，共 {n} 类）', 'rep.manualColItem': '项目', 'rep.manualColSize': '大小', 'rep.manualColPath': '路径示例', 'rep.manualColHint': '建议',
      'rep.evPrefetch': 'Prefetch', 'rep.evUserAssist': 'UserAssist', 'rep.evPrefetchUnavailable': '无 Prefetch 数据', 'rep.evNoEvidence': '无记录（不等于未使用）',
      'rep.unusedDaysAgo': '（{n} 天前）',
      'home.ageBuckets': '文件年龄分布（按修改时间）',
      'rep.bucketLt30d': '30 天内', 'rep.bucket30_90d': '30–90 天', 'rep.bucket90_365d': '90–365 天', 'rep.bucket365_730d': '365–730 天', 'rep.bucketGt730d': '730 天以上',
      'rep.action.clean': '清理（移入回收站）', 'rep.action.empty-recycle-bin': '清空回收站（不可逆）',
      'rep.action.organize': '整理（可回滚）', 'rep.action.review': '人工确认',
      'rep.freedCompare': '（预计 {est} / 实际 {real}）',
      'rep.cleanBtn': '一键清理', 'rep.cleaning': '清理中…',
      'rep.dupNone': '本次扫描未发现重复文件。可到「高级 → 去重」做全盘深度查重。',
      'rep.dupCoverage': '查重覆盖：', 'rep.dupGoDeep': '去深度查重 →',
      'rep.dupCoverageUser': '用户区目录', 'rep.dupCoverageNoUser': '无用户区（数据盘）',
      'rep.dupCoverageWide': ' + 扫描根浅层扩展（{n} 候选）',
      'rep.dupCleanAll': '全部移入回收站', 'rep.keep': '保留', 'rep.delN': '删除 {n} 个副本', 'rep.removeCopies': '可删除副本',
      'rep.orgGo': '去整理页生成计划 →', 'rep.orgNone': '未发现可整理的散落目录/文件',
      'rep.healthOverall': '系统存储健康', 'rep.volTitle': '承载的卷', 'rep.refresh': '刷新',
      'rep.moreItems': '… 共 {n} 项',
      'rep.recycleWarning': '⚠ 清空后不可恢复，执行前会二次确认。',
      'rep.bulkTitle': '一键全清（仅低风险）',
      'rep.bulkDesc': '自动清理「临时/缓存 + 空目录」两类（低风险）。中/高风险项需逐项确认，已分别在上方卡片列出。',
      'rep.bulkBtn': '一键全清（低风险）',
      'rep.bulkConfirmTitle': '一键全清（低风险）— 确认执行',
      'rep.bulkConfirmBody': '将按顺序执行两类清理（移入回收站，可恢复）。全部写入审计日志。',
      'rep.previewLine': '{label}：{note}', 'rep.bulkPreviewIntro': '将按顺序执行两类清理（移入回收站，可恢复）。全部写入审计日志。',
      'rep.restorePointCheck': '创建系统还原点',
      'rep.bulkFailed': '⚠ 低风险清理未全部完成：{n} 类失败，请查看错误提示',
      'rep.bulkDone': '低风险清理完成',
      'rep.bulkPartial': '⚠ {label} 部分完成：{note}',
      'rep.restorePointWarn': '⚠ 还原点：{msg}',
      'rep.typeFailed': '✗ {label}: {msg}',
      'rep.previewFailed': '预览失败：{msg}',
      'rep.noPreviewPaths': '未取得可执行候选路径（已停止写入）',
      'rep.partialMeasure': '⚠ 部分路径大小无法完整测量，原路径逻辑大小可能不完整',
      'rep.pendingItems': '；待核：{list}{more}',
      'rep.pendingMore': ' 等 {n} 项',
      'rep.spaceUnknown': '；卷可用空间变化未知',
      'rep.measureIncomplete': '；原路径大小测量不完整',
      'rep.quickScopeNote': '定向快速扫描：输入根 {input}，枚举垃圾根 {roots} 个（{profiles} 个用户 profile）；不覆盖全盘其余文件。',
      'rep.quickFilteredNote': '；因保留/排除规则过滤 {n} 个根',
      'rep.quickBrowserTruncatedNote': '；⚠ 浏览器 profile 枚举有 {n} 处达到上限，列表可能不完整',
      'rep.quickTruncatedNote': '；⚠ 结果已截断',
      'rep.scopeWideTag': '(浅层)',
      'rep.dupeSummaryTitle': '{label} — {n} 组 · 可释放 ≈{bytes}',
      'rep.deepTitle': '深度全盘查重（全盘哈希，排除系统/程序目录）',
      'rep.deepBtn': '开始深度查重（可能需数分钟）',
      'rep.deepScope': '范围：{roots}',
      'rep.deepRunning': '深度查重中…',
      'rep.deepScanning': '全盘哈希扫描中（head/tail 两阶段，可能需数分钟）…',
      'rep.deepDone': '未发现重复文件',
      'rep.deepFound': '发现 {n} 组 · 可节省 ≈{bytes}',
      'rep.colSize': '大小', 'rep.colFiles': '文件数', 'rep.colFilesTop3': '文件（前3）', 'rep.colPath': '路径', 'rep.colType': '类型',
      'rep.hardlink': '硬链接',
      'rep.hardlinkModalTitle': '硬链接合并',
      'rep.hardlinkModalBody': '保留每组 1 个原件，其余转为硬链接（同卷内），可回滚。范围：{roots}',
      'rep.previewOnly': '仅预览：将合并 {n} 个（未执行）',
      'rep.merged': '合并 {n} 个', 'rep.failedN': '，失败 {n} 个', 'rep.refusedN': '，拒绝 {n} 个',
      'rep.deepFailed': '失败：{msg}',
      'rep.recycleRestoreTitle': '回收站恢复（仅本工具清理项）',
      'rep.viewRestorable': '查看可恢复项',
      'rep.recycleReading': '读取回收站…',
      'rep.restoreNone': '暂无本工具清理的可恢复项（或回收站已清空）',
      'rep.restoreInfo': '共 {n} 项（总计 {total} 项，匹配本工具 {matched} 项），勾选后恢复',
      'rep.restoreSelect': '恢复所选', 'rep.restorePick': '请先勾选要恢复的项',
      'rep.restoreConfirmTitle': '确认恢复', 'rep.restoreConfirmBody': '将恢复 {n} 项到原路径（同名自动改名）。',
      'rep.restored': '已恢复 {n} 项', 'rep.readFailed': '读取失败：{msg}',
      'rep.recyclePermanentWarn': '将永久清空回收站（不可恢复）——点击预览查看真实条目数与大小。',
      'rep.cleanPreviewHint': '预览将执行（移入回收站，可恢复）。点击确认生成预览。',
      'rep.cleanPreviewTitle': '清理 {label} — 预览',
      'rep.recycleIrreversible': '此操作永久删除回收站全部内容，不可恢复。',
      'rep.rbConfirm': '我确认永久删除回收站全部内容，且知悉不可恢复',
      'rep.rbDeleteBtn': '永久删除',
      'rep.dryRunNote': '{note}（dry-run，{bytes}）', 'rep.dryRunNoteNoBytes': '{note}（dry-run）',
      'rep.cleanConfirmAgain': '再次确认后才会真正执行。全部操作写入审计日志。',
      'rep.cleanConfirmTitle': '确认执行 {label}', 'rep.rbMustCheck': '请先勾选确认永久删除',
      'rep.partialDone': '⚠ 部分完成：{note}', 'rep.cleanDefaultNote': '清理完成',
      'rep.truncatedNote': '共 {total} 项：本批 {batch} 项，剩余 {remaining} 项未包含在本批。',
      'rep.continueTitle': '继续清理 — 剩余 {remaining} 项',
      'rep.continueBody': '本批已执行完成。还有 {remaining} 项未处理，是否继续预览下一批？（移入回收站，可恢复）',
      'rep.continueBtn': '继续清理',
      'rep.moreFiles': '… 共 {n}', 'rep.colFilesN': '文件数',
      'health.temp': '温度', 'health.wear': 'SSD 寿命已用', 'health.poh': '通电时间', 'health.powerCycle': '通电次数',
      'health.startStop': '启停次数', 'health.loadUnload': '磁头加载次数',
      'health.fw': '固件 {v}', 'health.readCorr': '读纠错', 'health.readUncorr': '读不可纠',
      'health.writeCorr': '写纠错', 'health.writeUncorr': '写不可纠',
      'health.loading': '读取磁盘健康数据…',
      'health.intro': '磁盘健康检查需要读取 SMART/SSD 数据（可能耗时数十秒，结果缓存 30 秒）。点击按钮开始。',
      'health.checkBtn': '检查磁盘健康',
      'health.noData': '无磁盘数据', 'health.statusLabel': '运行状态：{status}', 'health.noLetter': '（无盘符）',
      'health.checkFailed': '健康检查失败：{msg}（需要管理员权限）',
      'health.usedFree': '{pct}% 已用 · 余 {free}', 'health.trendTitle': '趋势（最近 {n} 次）：',
      'health.trendTemp': '温度', 'health.trendWear': '寿命', 'health.trendErr': '错误',
      'health.grade.healthy': '健康', 'health.grade.notice': '注意', 'health.grade.warning': '警告', 'health.grade.danger': '危险',
      'audit.loading': '读取审计日志…', 'audit.empty': '（暂无审计记录）',
      'audit.emptyHint': '清理、整理、硬链接与回收站恢复后，这里会记录每一步操作。',
      'audit.refresh': '刷新',
      'audit.truncated': '共 {total} 条，仅显示最近 {shown} 条（CLI `audit` 可看全部）',
      'audit.colTime': '时间', 'audit.colType': '类型', 'audit.colAction': '动作', 'audit.colResult': '结果', 'audit.colPaths': '路径',
      'audit.loadFailed': '读取审计日志失败：{msg}',
      'config.loading': '读取配置…', 'config.file': '配置文件：{file}',
      'config.keyPh': '键路径（如 thresholds.looseMinBytes）', 'config.valuePh': '值',
      'config.setBtn': '设置', 'config.resetBtn': '重置为默认', 'config.keyRequired': '请输入键路径',
      'config.saved': '已设置', 'config.resetTitle': '重置配置', 'config.resetBody': '将配置恢复为默认值。',
      'config.resetShort': '重置', 'config.resetDone': '已重置', 'config.loadFailed': '读取配置失败：{msg}',
      'dedup.backLabel': '高级去重 / 主页重复文件 Tab 互通',
      'dedup.scanBtn': '扫描重复文件', 'dedup.hardBtn': '硬链接合并',
      'dedup.scanning': '全盘哈希扫描（排除系统/程序目录，可能耗时）…',
      'dedup.none': '（未发现重复文件）', 'dedup.skippedRoots': '已跳过受保护/不可用扫描根：{roots}',
      'dedup.saveable': '可释放', 'dedup.groupsTruncated': '共 {n} 组，仅显示前 50 组',
      'dedup.crossVolume': '跨卷（仅报告，不能硬链接）',
      'dedup.crossVolumeNote': '另有跨卷重复 {n} 组（{bytes}）：硬链接只能同卷，仅报告；可先移到同一磁盘再合并。',
      'dedup.movePlan': '移到 {drive} 后可合并 {n} 组 / 约 {bytes}（需移动 {moves} 个副本）',
      'dedup.colSize': '大小', 'dedup.colFiles': '文件数', 'dedup.colFilesTop3': '文件（前3）',
      'dedup.scanFailed': '扫描失败：{msg}', 'dedup.needScan': '先运行扫描',
      'dedup.recentReportRange': '最近一次报告扫描范围',
      'dedup.hardConfirmTitle': '硬链接合并（真实执行，非预览）',
      'dedup.hardConfirmBody': '范围：{range}',
      'dedup.hardConfirmBody2': '保留每组 1 个原件，其余转为硬链接（同卷内），可回滚。释放约 {bytes}。',
      'dedup.hardConfirmHint': '范围为最近一次主页扫描的磁盘；如需限定范围请先回主页选择后再扫描。',
      'dedup.rollbackConfirmTitle': '回滚硬链接', 'dedup.rollbackConfirmBody': '将已合并的硬链接恢复为独立副本。',
      'dedup.rollbackDone': '已还原 {n} 个', 'dedup.hardDone': '合并 {n} 个',
      'mft.runBtn': 'MFT 快速扫描', 'mft.scanning': 'MFT 直读扫描中（需管理员，约 8 倍速，秒级）…',
      'mft.ignoreCache': '忽略缓存（全量重扫）',
      'mft.cacheLine': '缓存：{mode}，脏记录 {dirty} 条，快照时间 {at}',
      'mft.cacheHit': '命中（无变更）', 'mft.cacheIncremental': '增量', 'mft.cacheFull': '全量',
      'mft.totalLabel': '{drive} 总大小 · {files} 文件',
      'mft.colCategory': '分类', 'mft.colSize': '大小', 'mft.colFiles': '文件数',
      'mft.colTopDir': '最大目录', 'mft.colFilesShort': '文件', 'mft.failed': 'MFT 扫描失败：{msg}',
      'mft.driveLabel': '选择盘符', 'mft.warnings': '扫描告警（{n}）：',
      'org.backLabel': '整理建议 / 主页整理 Tab 互通',
      'org.includeProgramBtn': '包含程序目录',
      'org.includeProgramTitle': '包含程序目录（高风险）',
      'org.includeProgramBody': '将把程序/游戏目录也加入整理计划。移动程序目录会重写快捷方式，可能影响已安装程序。',
      'org.includeProgramHint': '生成计划后仍可逐项勾选并先预览再执行。',
      'org.includeProgramConfirm': '生成计划',
      'org.planHint': '运行 plan 生成整理计划（只读预览）。',
      'org.noPlan': '（无整理计划）',
      'org.colPath': '路径', 'org.colCategory': '分类', 'org.colSize': '大小',
      'org.selectRequired': '请至少勾选一项', 'org.previewTitle': '预览整理',
      'org.applyConfirmTitle': '确认执行整理（移动目录，可回滚）',
      'org.applyConfirmBody': '{n} 项将被移动。程序目录移动后快捷方式会被重写。',
      'org.failedCount': '（失败 {n} 项）', 'org.applyPartial': '⚠ {note}{failed}', 'org.applyDone': '✔ {note}{failed}',
      'org.rollbackConfirmTitle': '回滚上一批整理', 'org.rollbackConfirmBody': '将恢复最近一次整理（含快捷方式还原）。',
      'org.selectItem': '选择 {path}',
      'org.planFailed': '生成整理计划失败：{msg}',
      'quota.runBtn': '分析配额',
      'quota.ignoreCache': '忽略缓存（全量重扫）',
      'quota.loading': '读取配额数据（{drive}，MFT 直读，需管理员）…',
      'quota.summary': '卷 {drive} · 总量 {total} · 系统/其他 {system} · MFT 记录 {records}',
      'quota.loadFailed': '读取失败：{msg}', 'quota.drivesFailed': '读取盘符失败：{msg}',
      'quota.driveLabel': '选择盘符', 'quota.warnings': '读取告警（{n}）：',
      'sched.loading': '加载计划任务…', 'sched.addTitle': '新增定时扫描',
      'sched.notice': '定时任务只做扫描+报告，不清理任何文件；新增/删除会注册/删除 Windows 计划任务（系统变更）。',
      'sched.namePh': '任务名', 'sched.daily': '每日', 'sched.weekly': '每周', 'sched.once': '一次',
      'sched.timePh': '时间 HH:MM', 'sched.rootsPh': '扫描根（; 分隔）', 'sched.addBtn': '添加',
      'sched.added': '已添加', 'sched.empty': '（暂无定时任务）',
      'sched.colName': '名称', 'sched.colWhen': '频率', 'sched.colTime': '时间', 'sched.colStatus': '状态',
      'sched.colNext': '下次运行', 'sched.colRoots': '扫描根', 'sched.colActions': '操作',
      'sched.run': '运行', 'sched.running': '扫描中…', 'sched.runDone': '定时扫描完成',
      'sched.delete': '删除', 'sched.deleteTitle': '删除定时任务',
      'sched.deleteBody': '将删除计划任务 {name} 及其系统注册。', 'sched.deleted': '已删除',
      'sched.unknown': '未知', 'sched.loadFailed': '加载计划任务失败：{msg}',
      'sched.nameLabel': '任务名', 'sched.whenLabel': '频率', 'sched.dayLabel': '星期',
      'sched.timeLabel': '时间', 'sched.rootsLabel': '扫描根',
      'sched.mon': '周一', 'sched.tue': '周二', 'sched.wed': '周三', 'sched.thu': '周四',
      'sched.fri': '周五', 'sched.sat': '周六', 'sched.sun': '周日',
      'sched.statusReady': '就绪', 'sched.statusRunning': '运行中', 'sched.statusDisabled': '已禁用',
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
      'similar.failed': '检测失败：{msg}',
      'od.readOnly': '只读检测：不会删除或移动任何文件。',
      'od.rootsLabel': '扫描范围（留空使用最近一次扫描范围；分号分隔多个目录）',
      'od.rootsPh': '例如 D:\\Downloads;C:\\Users\\me\\Desktop',
      'od.minAge': '空文件最小年龄（天）',
      'od.minAgeShort': '最小年龄(天)',
      'od.run': '检测问题文件', 'od.running': '检测中…（逐个检查文件可读性与链接）',
      'od.failed': '检测失败：{msg}',
      'od.emptyFiles': '空文件', 'od.unreadable': '不可读文件', 'od.brokenLinks': '失效链接',
      'od.scannedLine': '已检查 {files} 个文件 / {dirs} 个目录 / {links} 个链接',
      'od.rootsUsed': '扫描范围：{roots}',
      'od.truncated': '结果达到上限被截断（可在 CLI / MCP 调大 max-items / max-files）',
      'od.none': '（无）',
      'od.note': '空文件常是有意义的占位（.gitkeep/.lock 已默认排除），不可读可能只是权限不足；删除前请人工确认。',
      'home.selectedN': '已选 {n} 个', 'home.noneSelected': '未选择任何磁盘',
      'common.loading': '加载中…', 'common.retry': '重试',
      'err.loadingFailed': '加载失败：', 'err.badResponse': '响应无效',
    },
    en: {
      'nav.home': 'Home', 'nav.advanced': 'Advanced',
      'nav.organize': 'Organize', 'nav.health': 'Health', 'nav.dedup': 'Dedup', 'nav.similar': 'Similar Images', 'nav.oddities': 'Odd Files', 'nav.quota': 'Quota',
      'nav.mft': 'MFT Scan', 'nav.schedule': 'Schedule', 'nav.config': 'Config', 'nav.audit': 'Audit',
      'nav.label': 'Main navigation',
      'foot.admin': 'Requires admin',
      'lang.switch': 'Switch language', 'lang.zhName': '中文',
      'home.title': 'Disk Cleanup & Analysis',
      'home.sub': 'Scan your disks, get smart suggestions, clean caches and large files with one click.',
      'home.taskScan': 'Disk filling up: scan & clean', 'home.taskDupes': 'Too many duplicates', 'home.taskOrganize': 'Messy folders: organize',
      'home.taskScanDesc': 'Pick drives and scan (read-only) to see space usage, categories and freeable bytes.',
      'home.taskDupesDesc': 'Find duplicate files and similar images; hardlink merge with rollback.',
      'home.taskOrganizeDesc': 'Move loose folders into the Organize zone with automatic shortcut fixing and rollback.',
      'home.onboardTitle': 'Three safe steps',
      'home.onboardStep1': '1. Select drives and click Start Scan — scanning is read-only and changes nothing.',
      'home.onboardStep2': '2. Review actionable summaries and suggestions in Overview, Clean Center, Duplicates and Organize (preview by default).',
      'home.onboardStep3': '3. Real paths are listed before execution; cleanup goes to the Recycle Bin (recoverable) and organize/hardlink can be rolled back.',
      'home.onboardDismiss': 'Got it, get started', 'home.onboardDone': 'Ready to scan',
      'home.drives': 'Select drives to scan', 'home.exclude': 'Exclude paths (; separated, optional)',
      'home.quick': 'Quick scan (common caches only)',
      'home.quickNote': 'Quick scan only enumerates common cache roots (browser profiles/temp/dev caches); it does not cover the whole disk.',
      'home.quickSingleRoot': 'Quick scan requires exactly one selected drive (multiple selected)',
      'home.scanBtn': 'Start Scan', 'home.statTotal': 'Total', 'home.statFiles': 'Files',
      'home.generatedAt': 'Generated', 'home.generatedAtLine': 'Generated: {time} ({age})',
      'home.reportStale': 'Report is stale, rescan recommended',
      'home.statDirs': 'Dirs', 'home.statEmpty': 'Empty Dirs', 'home.statDur': 'Duration',
      'home.categories': 'Categories',
      'home.mftPrepass': 'MFT overview (auto on single drive root; can disable)',
      'home.oddities': 'Also check odd files (slower)',
      'od.fromReport': 'From the latest scan report (read-only); you can re-run the check manually.',
      'confirm.scanTitle': 'Confirm scan scope', 'confirm.scanHint': 'Scan is read-only; no files will be deleted.',
      'home.scanConfirmRows': 'The following drives will be scanned:',
      'home.scanConfirmRow': '{drive} used {used} / {total} (free {avail})',
      'home.scanConfirmTotal': 'Total {total}, free {avail}.',
      'home.excludeNote': 'Excluded: {paths}', 'home.mftOffNote': 'MFT overview disabled (directory walk only)',
      'home.driveUsedLine': 'Used {bytes}', 'home.driveTotalLine': 'of {bytes}', 'home.driveFreeLine': 'Free {bytes}',
      'home.driveLowSpace': 'Less than 10% free',
      'home.scanRangeLabel': 'Scan roots: ',
      'home.oneDriveSkipped': '☁️ {n} OneDrive cloud files skipped in dedup/cleanup (to avoid cloud download/deletion)',
      'home.historyBtn': 'Report history', 'home.historyTitle': 'Report history',
      'home.historyEmpty': 'No report history yet (each scan is archived automatically)',
      'home.historyTitleNewOld': 'Report history (newest first)', 'home.historyUnknownTime': 'Unknown time',
      'home.historyLoaded': 'Loaded archived report: {name}', 'home.reportLoadFailed': 'Failed to load latest report: {msg}',
      'home.historicalBanner': 'Archived report (read-only): {name}. Cleanup/organize/hardlink act on the current report, so they are disabled.',
      'home.ageDist': 'File age distribution (by modified year)',
      'home.scanFailed': 'Scan failed: {msg}', 'home.progressLine': 'Files {files} | Dirs {dirs} | {bytes}',
      'home.mftProgressLine': '{phase} ({files} | {bytes})',
      'drive.selectAll': 'Select all', 'drive.clear': 'Clear',
      'scan.cancel': 'Cancel scan', 'scan.cancelReq': 'Cancel requested…',
      'scan.mftPhase': 'MFT overview ready; traversing…',
      'msg.scanCancelled': 'Scan cancelled (partial results shown)', 'msg.cancelledBadge': 'cancelled',
      'msg.staleStats': '(Stats are a pre-cleanup snapshot; re-scan to refresh)',
      'common.cancel': 'Cancel', 'common.confirm': 'Confirm', 'common.run': 'Run', 'common.close': 'Close', 'common.ok': 'OK',
      'common.preview': 'Preview', 'common.rollback': 'Rollback', 'common.refresh': 'Refresh',
      'common.delete': 'Delete', 'common.add': 'Add', 'common.set': 'Set', 'common.reset': 'Reset',
      'sugg.organize-folders': 'Organize folders', 'sugg.stale-large': 'Stale large files',
      'sugg.duplicates': 'Duplicates', 'sugg.recycle-bin': 'Recycle bin', 'sugg.empty-dirs': 'Empty dirs',
      'sugg.junk-temp': 'Temp/cache junk', 'sugg.old-files': 'Old files', 'sugg.unused-programs': 'Unused programs (read-only)', 'sugg.manual-cleanup': 'Manual cleanup (read-only)',
      'rep.ageAll': 'all', 'rep.age24h': 'older than 24h', 'rep.age1d': 'older than 1d', 'rep.age7d': 'older than 7d', 'rep.age30d': 'older than 30d', 'rep.age1y': 'older than 1y',
      'rep.ageHint': 'Only clean items older than the selected age',
      'sugg.clean': 'Clean', 'sugg.organize': 'Plan', 'sugg.view': 'View',
      'scan.scanning': 'Scanning…', 'scan.finish': 'Scan finished',
      'msg.noDrives': 'Select at least one drive', 'msg.noReport': 'No report yet — scan first',
      'rep.noCandidates': 'Nothing to clean for this type (filtered by the safety gate, or none found in this scan)',
      'rep.tabOverview': 'Overview', 'rep.tabClean': 'Clean Center', 'rep.tabDupes': 'Duplicates', 'rep.tabOrganize': 'Organize',
      'rep.tabsLabel': 'Report views',
      'rep.cleanHint': 'One-click clean previews first, then moves to Recycle Bin (recoverable). All actions are audited. Stats are a pre-cleanup snapshot.',
      'rep.noReportCleanHint': 'No scan report yet: scan first for cleanup suggestions; emptying the Recycle Bin does not require a report.',
      'rep.historicalDisabled': 'Viewing an archived report (read-only): cleanup/organize/hardlink are disabled. Rescan or load the latest report first.',
      'rep.execSummary': 'Actionable summary', 'rep.execColItem': 'Item', 'rep.execColSize': 'Est. size', 'rep.execColRisk': 'Risk', 'rep.execColAction': 'Action',
      'rep.execSizeNote': '"Est. size" is a suggestion-level estimate, not actual freed space: clean moves items to the recycle bin (recoverable), organize only moves, emptying the recycle bin is irreversible, and review items are read-only hints.',
      'risk.low': 'low', 'risk.medium': 'medium', 'risk.high-irreversible': 'high (irreversible)', 'risk.unknown': 'unknown',
      'rep.unusedTitle': 'Unused programs (read-only; {n} candidates)', 'rep.unusedColName': 'Program', 'rep.unusedColVersion': 'Version',
      'rep.unusedColInstalled': 'Installed', 'rep.unusedColSize': 'Size', 'rep.unusedColLastRun': 'Last run', 'rep.unusedColEvidence': 'Evidence',
      'rep.manualTitle': 'Manual cleanup (read-only; {n} categories)', 'rep.manualColItem': 'Item', 'rep.manualColSize': 'Size', 'rep.manualColPath': 'Example path', 'rep.manualColHint': 'Hint',
      'rep.evPrefetch': 'Prefetch', 'rep.evUserAssist': 'UserAssist', 'rep.evPrefetchUnavailable': 'no Prefetch data', 'rep.evNoEvidence': 'no record (not proof of disuse)',
      'rep.unusedDaysAgo': ' ({n}d ago)',
      'home.ageBuckets': 'File age distribution (by modified time)',
      'rep.bucketLt30d': '< 30 days', 'rep.bucket30_90d': '30–90 days', 'rep.bucket90_365d': '90–365 days', 'rep.bucket365_730d': '365–730 days', 'rep.bucketGt730d': '> 730 days',
      'rep.action.clean': 'clean (to recycle bin)', 'rep.action.empty-recycle-bin': 'empty recycle bin (irreversible)',
      'rep.action.organize': 'organize (rollbackable)', 'rep.action.review': 'review manually',
      'rep.freedCompare': ' (estimated {est} / actual {real})',
      'rep.cleanBtn': 'Clean', 'rep.cleaning': 'Cleaning…',
      'rep.dupNone': 'No duplicates found in this scan. Use Advanced → Dedup for a full deep scan.',
      'rep.dupCoverage': 'Dedup coverage: ', 'rep.dupGoDeep': 'Deep dedup →',
      'rep.dupCoverageUser': 'user folders', 'rep.dupCoverageNoUser': 'no user folders (data drive)',
      'rep.dupCoverageWide': ' + shallow wide scan ({n} candidates)',
      'rep.dupCleanAll': 'Move all to Recycle Bin', 'rep.keep': 'Keep', 'rep.delN': 'Delete {n} copies', 'rep.removeCopies': 'Removable copies',
      'rep.orgGo': 'Go to Organize →', 'rep.orgNone': 'No loose folders/files to organize',
      'rep.healthOverall': 'Storage health', 'rep.volTitle': 'Volumes', 'rep.refresh': 'Refresh',
      'rep.moreItems': '… {n} items total',
      'rep.recycleWarning': '⚠ Irreversible after emptying; a second confirmation is required.',
      'rep.bulkTitle': 'Clean all low-risk items',
      'rep.bulkDesc': 'Automatically cleans temp/cache + empty dirs (low risk). Medium/high-risk items need individual confirmation above.',
      'rep.bulkBtn': 'Clean all low-risk',
      'rep.bulkConfirmTitle': 'Clean all low-risk — confirm',
      'rep.bulkConfirmBody': 'Runs both cleanup types in order (moves to Recycle Bin, recoverable). All actions are audited.',
      'rep.previewLine': '{label}: {note}', 'rep.bulkPreviewIntro': 'Runs both cleanup types in order (moves to Recycle Bin, recoverable). All actions are audited.',
      'rep.restorePointCheck': 'Create a system restore point',
      'rep.bulkFailed': '⚠ Low-risk cleanup incomplete: {n} type(s) failed; see errors',
      'rep.bulkDone': 'Low-risk cleanup finished',
      'rep.bulkPartial': '⚠ {label} partially completed: {note}',
      'rep.restorePointWarn': '⚠ Restore point: {msg}',
      'rep.typeFailed': '✗ {label}: {msg}',
      'rep.previewFailed': 'Preview failed: {msg}',
      'rep.noPreviewPaths': 'no executable candidate paths (writes stopped)',
      'rep.partialMeasure': '⚠ size could not be fully measured; original-path logical size may be incomplete',
      'rep.pendingItems': '; pending: {list}{more}',
      'rep.pendingMore': ' and {n} more',
      'rep.spaceUnknown': '; volume free-space change unknown',
      'rep.measureIncomplete': '; original-path size measurement incomplete',
      'rep.quickScopeNote': 'Quick scan: input root {input}, {roots} junk root(s) enumerated ({profiles} user profiles); the rest of the drive is not covered.',
      'rep.quickFilteredNote': '; {n} root(s) filtered by retention rules',
      'rep.quickBrowserTruncatedNote': '; ⚠ browser profile enumeration hit the cap in {n} location(s); the list may be incomplete',
      'rep.quickTruncatedNote': '; ⚠ results truncated',
      'rep.scopeWideTag': '(shallow)',
      'rep.dupeSummaryTitle': '{label} — {n} groups · ≈{bytes} freeable',
      'rep.deepTitle': 'Deep dedup (full-disk hash, excludes system/program dirs)',
      'rep.deepBtn': 'Start deep dedup (may take minutes)',
      'rep.deepScope': 'Scope: {roots}',
      'rep.deepRunning': 'Deep dedup running…',
      'rep.deepScanning': 'Full-disk hashing (head/tail two-phase, may take minutes)…',
      'rep.deepDone': 'No duplicate files found',
      'rep.deepFound': 'Found {n} groups · ≈{bytes} saveable',
      'rep.colSize': 'Size', 'rep.colFiles': 'Files', 'rep.colFilesTop3': 'Files (first 3)', 'rep.colPath': 'Path', 'rep.colType': 'Type',
      'rep.hardlink': 'Hardlink',
      'rep.hardlinkModalTitle': 'Hardlink merge',
      'rep.hardlinkModalBody': 'Keeps one original per group and turns the rest into hardlinks (same volume), rollback supported. Scope: {roots}',
      'rep.previewOnly': 'Preview only: would merge {n} (not executed)',
      'rep.merged': 'Merged {n}', 'rep.failedN': ', {n} failed', 'rep.refusedN': ', {n} refused',
      'rep.deepFailed': 'Failed: {msg}',
      'rep.recycleRestoreTitle': 'Recycle bin restore (this tool only)',
      'rep.viewRestorable': 'View restorable items',
      'rep.recycleReading': 'Reading Recycle Bin…',
      'rep.restoreNone': 'No restorable items from this tool (or Recycle Bin is empty)',
      'rep.restoreInfo': '{n} items ({total} total, {matched} matched this tool); select to restore',
      'rep.restoreSelect': 'Restore selected', 'rep.restorePick': 'Select items to restore first',
      'rep.restoreConfirmTitle': 'Confirm restore', 'rep.restoreConfirmBody': 'Restore {n} items to their original paths (renamed on conflict).',
      'rep.restored': 'Restored {n} items', 'rep.readFailed': 'Failed to read: {msg}',
      'rep.recyclePermanentWarn': 'Permanently empties the Recycle Bin (irreversible) — preview shows item count and size.',
      'rep.cleanPreviewHint': 'Preview the operation (moves to Recycle Bin, recoverable). Confirm to generate the preview.',
      'rep.cleanPreviewTitle': 'Clean {label} — preview',
      'rep.recycleIrreversible': 'This permanently deletes all Recycle Bin contents; cannot be undone.',
      'rep.rbConfirm': 'I confirm permanent deletion of all Recycle Bin contents and understand it cannot be undone',
      'rep.rbDeleteBtn': 'Delete permanently',
      'rep.dryRunNote': '{note} (dry-run, {bytes})', 'rep.dryRunNoteNoBytes': '{note} (dry-run)',
      'rep.cleanConfirmAgain': 'It only executes after this second confirmation. All actions are audited.',
      'rep.cleanConfirmTitle': 'Confirm cleanup: {label}', 'rep.rbMustCheck': 'Please tick the permanent-deletion confirmation',
      'rep.partialDone': '⚠ Partially completed: {note}', 'rep.cleanDefaultNote': 'Cleanup finished',
      'rep.truncatedNote': '{total} total: {batch} in this batch, {remaining} remaining.',
      'rep.continueTitle': 'Continue cleaning — {remaining} remaining',
      'rep.continueBody': 'This batch has finished. {remaining} item(s) remain. Preview the next batch? (moves to Recycle Bin, recoverable)',
      'rep.continueBtn': 'Continue cleaning',
      'rep.moreFiles': '… {n} total', 'rep.colFilesN': 'Files',
      'health.temp': 'Temperature', 'health.wear': 'SSD wear used', 'health.poh': 'Power-on hours', 'health.powerCycle': 'Power cycles',
      'health.startStop': 'Start/stop cycles', 'health.loadUnload': 'Head load cycles',
      'health.fw': 'FW {v}', 'health.readCorr': 'Read corr', 'health.readUncorr': 'Read uncorr',
      'health.writeCorr': 'Write corr', 'health.writeUncorr': 'Write uncorr',
      'health.loading': 'Loading disk health data…',
      'health.intro': 'Disk health reads SMART/SSD data (can take tens of seconds; results are cached for 30s). Click the button to start.',
      'health.checkBtn': 'Check disk health',
      'health.noData': 'No disk data', 'health.statusLabel': 'Status: {status}', 'health.noLetter': '(no letter)',
      'health.checkFailed': 'Health check failed: {msg} (admin privileges required)',
      'health.usedFree': '{pct}% used · {free} free', 'health.trendTitle': 'Trend (last {n}):',
      'health.trendTemp': 'Temp', 'health.trendWear': 'Wear', 'health.trendErr': 'Err',
      'health.grade.healthy': 'Healthy', 'health.grade.notice': 'Notice', 'health.grade.warning': 'Warning', 'health.grade.danger': 'Danger',
      'audit.loading': 'Loading audit log…', 'audit.empty': '(No audit entries)',
      'audit.emptyHint': 'Cleanup, organize, hardlink and recycle-restore actions will be recorded here.',
      'audit.refresh': 'Refresh',
      'audit.truncated': '{total} entries; showing the latest {shown} (the CLI `audit` shows all)',
      'audit.colTime': 'Time', 'audit.colType': 'Type', 'audit.colAction': 'Action', 'audit.colResult': 'Result', 'audit.colPaths': 'Paths',
      'audit.loadFailed': 'Failed to load audit log: {msg}',
      'config.loading': 'Loading config…', 'config.file': 'Config file: {file}',
      'config.keyPh': 'Key path (e.g. thresholds.looseMinBytes)', 'config.valuePh': 'Value',
      'config.setBtn': 'Set', 'config.resetBtn': 'Reset to defaults', 'config.keyRequired': 'Enter a key path',
      'config.saved': 'Saved', 'config.resetTitle': 'Reset config', 'config.resetBody': 'Restore the config to defaults.',
      'config.resetShort': 'Reset', 'config.resetDone': 'Reset done', 'config.loadFailed': 'Failed to load config: {msg}',
      'dedup.backLabel': 'Advanced dedup / linked to Home duplicates tab',
      'dedup.scanBtn': 'Scan duplicates', 'dedup.hardBtn': 'Hardlink merge',
      'dedup.scanning': 'Full-disk hash scan (excludes system/program dirs; may take a while)…',
      'dedup.none': '(No duplicates found)', 'dedup.skippedRoots': 'Skipped protected/unavailable roots: {roots}',
      'dedup.saveable': 'Freeable', 'dedup.groupsTruncated': '{n} groups; showing first 50 only',
      'dedup.crossVolume': 'cross-volume (report only, no hardlink)',
      'dedup.crossVolumeNote': 'Plus {n} cross-volume groups ({bytes}): hardlinks are same-volume only, so they are reported, not merged; move them to one drive first.',
      'dedup.movePlan': 'Move to {drive}: {n} groups mergeable / ~{bytes} ({moves} copies to move)',
      'dedup.colSize': 'Size', 'dedup.colFiles': 'Files', 'dedup.colFilesTop3': 'Files (first 3)',
      'dedup.scanFailed': 'Scan failed: {msg}', 'dedup.needScan': 'Run a scan first',
      'dedup.recentReportRange': 'last report scope',
      'dedup.hardConfirmTitle': 'Hardlink merge (real execution, not preview)',
      'dedup.hardConfirmBody': 'Scope: {range}',
      'dedup.hardConfirmBody2': 'Keeps one original per group and turns the rest into hardlinks (same volume), rollback supported. Frees about {bytes}.',
      'dedup.hardConfirmHint': 'Scope is the last home scan drives; to narrow it, go back home, select drives and scan again.',
      'dedup.rollbackConfirmTitle': 'Rollback hardlinks', 'dedup.rollbackConfirmBody': 'Restores merged hardlinks to independent copies.',
      'dedup.rollbackDone': 'Restored {n}', 'dedup.hardDone': 'Merged {n}',
      'mft.runBtn': 'MFT fast scan', 'mft.scanning': 'MFT direct scan running (admin required, ~8x faster, seconds)…',
      'mft.ignoreCache': 'Ignore cache (full rescan)',
      'mft.cacheLine': 'Cache: {mode}, {dirty} dirty records, snapshot {at}',
      'mft.cacheHit': 'hit (no changes)', 'mft.cacheIncremental': 'incremental', 'mft.cacheFull': 'full',
      'mft.totalLabel': '{drive} total · {files} files',
      'mft.colCategory': 'Category', 'mft.colSize': 'Size', 'mft.colFiles': 'Files',
      'mft.colTopDir': 'Largest dirs', 'mft.colFilesShort': 'Files', 'mft.failed': 'MFT scan failed: {msg}',
      'mft.driveLabel': 'Select drive', 'mft.warnings': 'Scan warnings ({n}): ',
      'org.backLabel': 'Organize suggestions / linked to Home organize tab',
      'org.includeProgramBtn': 'Include program folders',
      'org.includeProgramTitle': 'Include program folders (high risk)',
      'org.includeProgramBody': 'Program/game folders will be added to the organize plan. Moving them rewrites shortcuts and may affect installed programs.',
      'org.includeProgramHint': 'After generating the plan you can still tick items and preview before executing.',
      'org.includeProgramConfirm': 'Generate plan',
      'org.planHint': 'Run plan to generate an organize plan (read-only preview).',
      'org.noPlan': '(No organize plan)',
      'org.colPath': 'Path', 'org.colCategory': 'Category', 'org.colSize': 'Size',
      'org.selectRequired': 'Select at least one item', 'org.previewTitle': 'Organize preview',
      'org.applyConfirmTitle': 'Confirm organize (move folders, rollback supported)',
      'org.applyConfirmBody': '{n} items will be moved. Program folder moves rewrite shortcuts.',
      'org.failedCount': ' ({n} failed)', 'org.applyPartial': '⚠ {note}{failed}', 'org.applyDone': '✔ {note}{failed}',
      'org.rollbackConfirmTitle': 'Rollback last organize batch', 'org.rollbackConfirmBody': 'Restores the last organize batch (including shortcuts).',
      'org.selectItem': 'Select {path}',
      'org.planFailed': 'Failed to generate organize plan: {msg}',
      'quota.runBtn': 'Analyze quota',
      'quota.ignoreCache': 'Ignore cache (full rescan)',
      'quota.loading': 'Reading quota data ({drive}; MFT direct, admin required)…',
      'quota.summary': 'Volume {drive} · Total {total} · System/other {system} · MFT records {records}',
      'quota.loadFailed': 'Failed to read: {msg}', 'quota.drivesFailed': 'Failed to load drives: {msg}',
      'quota.driveLabel': 'Select drive', 'quota.warnings': 'Read warnings ({n}): ',
      'sched.loading': 'Loading scheduled tasks…', 'sched.addTitle': 'Add scheduled scan',
      'sched.notice': 'Scheduled tasks scan and report only — they never clean files; Add/Delete registers or removes a Windows scheduled task (system change).',
      'sched.namePh': 'Task name', 'sched.daily': 'Daily', 'sched.weekly': 'Weekly', 'sched.once': 'Once',
      'sched.timePh': 'Time HH:MM', 'sched.rootsPh': 'Scan roots (; separated)', 'sched.addBtn': 'Add',
      'sched.added': 'Added', 'sched.empty': '(No scheduled tasks)',
      'sched.colName': 'Name', 'sched.colWhen': 'Frequency', 'sched.colTime': 'Time', 'sched.colStatus': 'Status',
      'sched.colNext': 'Next run', 'sched.colRoots': 'Roots', 'sched.colActions': 'Actions',
      'sched.run': 'Run', 'sched.running': 'Scanning…', 'sched.runDone': 'Scheduled scan finished',
      'sched.delete': 'Delete', 'sched.deleteTitle': 'Delete scheduled task',
      'sched.deleteBody': 'Deletes scheduled task {name} and its system registration.', 'sched.deleted': 'Deleted',
      'sched.unknown': 'Unknown', 'sched.loadFailed': 'Failed to load scheduled tasks: {msg}',
      'sched.nameLabel': 'Task name', 'sched.whenLabel': 'Frequency', 'sched.dayLabel': 'Day',
      'sched.timeLabel': 'Time', 'sched.rootsLabel': 'Scan roots',
      'sched.mon': 'Mon', 'sched.tue': 'Tue', 'sched.wed': 'Wed', 'sched.thu': 'Thu',
      'sched.fri': 'Fri', 'sched.sat': 'Sat', 'sched.sun': 'Sun',
      'sched.statusReady': 'Ready', 'sched.statusRunning': 'Running', 'sched.statusDisabled': 'Disabled',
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
      'similar.failed': 'Detection failed: {msg}',
      'od.readOnly': 'Read-only check: no files are deleted or moved.',
      'od.rootsLabel': 'Scan roots (blank = last scan roots; separate with ;)',
      'od.rootsPh': 'e.g. D:\\Downloads;C:\\Users\\me\\Desktop',
      'od.minAge': 'Minimum empty-file age (days)',
      'od.minAgeShort': 'Min age (days)',
      'od.run': 'Find odd files', 'od.running': 'Checking… (testing readability and links)',
      'od.failed': 'Check failed: {msg}',
      'od.emptyFiles': 'Empty files', 'od.unreadable': 'Unreadable files', 'od.brokenLinks': 'Broken links',
      'od.scannedLine': 'Checked {files} files / {dirs} dirs / {links} links',
      'od.rootsUsed': 'Scan roots: {roots}',
      'od.truncated': 'Results capped; raise max-items / max-files in CLI / MCP to see more',
      'od.none': '(none)',
      'od.note': 'Empty files are often meaningful placeholders (.gitkeep/.lock excluded by default); unreadable may just be permissions. Review before deleting.',
      'home.selectedN': '{n} selected', 'home.noneSelected': 'No drive selected',
      'common.loading': 'Loading…', 'common.retry': 'Retry',
      'err.loadingFailed': 'Failed to load: ', 'err.badResponse': 'Bad response',
    }
  };
  function t(key, vars) {
    var d = I18N[S.lang] || I18N.zh;
    var s = d[key];
    if (s === undefined) s = key;
    if (vars) {
      s = s.replace(/\{(\w+)\}/g, function (m, k) {
        return Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m;
      });
    }
    return s;
  }
  function applyI18n() {
    document.querySelectorAll('[data-i18n]').forEach(function (node) { node.textContent = t(node.getAttribute('data-i18n')); });
    document.querySelectorAll('[data-i18n-ph]').forEach(function (node) { node.placeholder = t(node.getAttribute('data-i18n-ph')); });
    document.querySelectorAll('[data-i18n-title]').forEach(function (node) { node.title = t(node.getAttribute('data-i18n-title')); });
    document.querySelectorAll('[data-i18n-aria-label]').forEach(function (node) { node.setAttribute('aria-label', t(node.getAttribute('data-i18n-aria-label'))); });
    var lb = $('langBtn');
    if (lb) {
      lb.textContent = S.lang === 'zh' ? 'EN' : t('lang.zhName');
      lb.title = t('lang.switch');
      lb.setAttribute('aria-label', t('lang.switch'));
    }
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
    document.querySelectorAll('.nav-item').forEach(function (b) {
      var on = b.getAttribute('data-view') === name;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + name); });
    refreshCurrentView();
  }
  document.querySelectorAll('.nav-item').forEach(function (b) {
    b.addEventListener('click', function () { switchView(b.getAttribute('data-view')); });
  });
  function refreshCurrentView() {
    var v = S.currentView;
    if (v === 'home') {
      DC.home.loadDrives();
      if (DC.home.reloadReport) DC.home.reloadReport();
    }
    else if (v === 'organize') DC.views.organize();
    else if (v === 'health') DC.views.health();
    else if (v === 'dedup') DC.views.dedup();
    else if (v === 'similar') DC.views.similar();
    else if (v === 'oddities') DC.views.oddities();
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
  DC.announce = announce;
  DC.mkInput = mkInput;
  DC.confirmModal = confirmModal;
  DC.closeModal = closeModal;
  DC.t = t;
  DC.applyI18n = applyI18n;
  DC.switchView = switchView;
  DC.refreshCurrentView = refreshCurrentView;
})();
