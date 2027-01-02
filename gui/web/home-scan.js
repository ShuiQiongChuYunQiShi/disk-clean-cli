'use strict';
/* disk-clean GUI frontend: HOME view — drives, scan, progress, report header
   and the report sub-tabs. Shared state lives in DC.state (core.js). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes, fmtDur = DC.fmtDur;
  var api = DC.api, toast = DC.toast, confirmModal = DC.confirmModal, t = DC.t;
  var S = DC.state;

  var SELECT_KEY = 'dc_selected_drives';
  function saveSelection() { try { localStorage.setItem(SELECT_KEY, JSON.stringify(S.selectedDrives)); } catch (e) {} }
  var lastReportData = null;
  var currentRepTab = 'overview';
  // 非空表示当前展示的是历史归档报告（只读），破坏性操作应以它为界禁行。
  var historicalReportName = null;

  function driveInfo(drive) {
    for (var i = 0; i < S.lastDrives.length; i++) if (S.lastDrives[i].drive === drive) return S.lastDrives[i];
    return null;
  }
  function syncDriveCards() {
    document.querySelectorAll('.drive-card').forEach(function (card) {
      var on = S.selectedDrives.indexOf(card.dataset.drive) >= 0;
      card.classList.toggle('selected', on);
      card.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    var c = $('selCount');
    if (c) c.textContent = S.selectedDrives.length
      ? t('home.selectedN', { n: S.selectedDrives.length })
      : t('home.noneSelected');
  }
  function loadDrives() {
    if (S.currentView !== 'home') return;
    api('/api/drives').then(function (j) {
      S.lastDrives = j.drives || [];
      var grid = $('driveGrid');
      grid.innerHTML = '';
      // 首次启动（无记忆）默认只选 D:（用户指定）；否则沿用上次选择并过滤已失效盘符
      var saved = null;
      try { saved = JSON.parse(localStorage.getItem(SELECT_KEY) || 'null'); } catch (e) { saved = null; }
      if (!saved) {
        S.selectedDrives = S.lastDrives.some(function (d) { return d.drive === 'D:'; }) ? ['D:'] : (S.lastDrives.length ? [S.lastDrives[0].drive] : []);
      } else {
        var exist = {};
        S.lastDrives.forEach(function (d) { exist[d.drive] = true; });
        S.selectedDrives = saved.filter(function (d) { return exist[d]; });
      }
      saveSelection();
      S.lastDrives.forEach(function (d) {
        var card = el('div', 'drive-card');
        card.dataset.drive = d.drive;
        if (S.selectedDrives.indexOf(d.drive) >= 0) card.classList.add('selected');
        var used = d.used || 0, total = d.total || 0;
        var pct = total > 0 ? Math.round((used / total) * 100) : 0;
        var alert = total > 0 && pct >= 90 ? '<span class="drive-alert" title="' + esc(t('home.driveLowSpace')) + '">!</span>' : '';
        card.innerHTML = '<div class="drive-head"><span class="drive-letter">' + esc(d.drive) + '</span>' + alert + '</div>' +
          '<div class="drive-bar"><div class="drive-bar-fill' + (pct >= 90 ? ' warn' : '') + '" style="width:' + Math.min(100, pct) + '%"></div></div>' +
          '<div class="drive-size">' + esc(t('home.driveUsedLine', { bytes: fmtBytes(used) })) + '<br>' + esc(t('home.driveTotalLine', { bytes: fmtBytes(total) })) + '</div>' +
          '<div class="drive-free">' + esc(t('home.driveFreeLine', { bytes: fmtBytes(d.avail) })) + '</div>';
        card.tabIndex = 0;
        card.setAttribute('role', 'checkbox');
        card.setAttribute('aria-checked', S.selectedDrives.indexOf(d.drive) >= 0 ? 'true' : 'false');
        card.setAttribute('aria-label', d.drive + ' ' + fmtBytes(used) + ' / ' + fmtBytes(total));
        function toggleDrive() {
          var idx = S.selectedDrives.indexOf(d.drive);
          if (idx >= 0) S.selectedDrives.splice(idx, 1);
          else S.selectedDrives.push(d.drive);
          saveSelection();
          syncDriveCards();
        }
        card.addEventListener('click', toggleDrive);
        card.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggleDrive(); }
        });
        grid.appendChild(card);
      });
      syncDriveCards();
    }).catch(function (e) {
      var grid = $('driveGrid');
      grid.innerHTML = '';
      var box = el('div', 'notice');
      box.setAttribute('role', 'alert');
      box.textContent = t('err.loadingFailed') + e.message + ' ';
      var retry = el('button', 'btn small', t('common.retry'));
      retry.onclick = loadDrives;
      box.appendChild(retry);
      grid.appendChild(box);
      toast(t('err.loadingFailed') + e.message, 'err');
    });
  }
  $('selAllBtn').addEventListener('click', function () {
    S.selectedDrives = S.lastDrives.map(function (d) { return d.drive; });
    saveSelection();
    syncDriveCards();
  });
  $('selNoneBtn').addEventListener('click', function () {
    S.selectedDrives = [];
    saveSelection();
    syncDriveCards();
  });

  $('scanBtn').addEventListener('click', function () {
    if (S.scanning) return;
    if (S.selectedDrives.length === 0) { toast(t('msg.noDrives'), 'err'); return; }
    var exclude = $('excludeInput').value.split(';').map(function (s) { return s.trim(); }).filter(Boolean);
    // 扫描前确认：明确列出将扫描的磁盘与合计容量（防止"以为扫 A 实际扫 B"）
    var rows = S.selectedDrives.map(function (dr) {
      var info = driveInfo(dr);
      return info
        ? esc(t('home.scanConfirmRow', { drive: dr, used: fmtBytes(info.used), total: fmtBytes(info.total), avail: fmtBytes(info.avail) }))
        : esc(dr);
    }).join('<br>');
    var sumTotal = 0, sumAvail = 0;
    S.selectedDrives.forEach(function (dr) {
      var info = driveInfo(dr);
      if (info) { sumTotal += info.total; sumAvail += info.avail; }
    });
    var extra = exclude.length ? '<p class="muted">' + esc(t('home.excludeNote', { paths: exclude.join('; ') })) + '</p>' : '';
    var mftOn = true;
    try { var mt = $('mftToggle'); if (mt) mftOn = !!mt.checked; } catch (e) { /* default on */ }
    if (!mftOn) extra += '<p class="muted">' + esc(t('home.mftOffNote')) + '</p>';
    // R4：快扫只支持单根（与引擎 --quick 一致）；多选盘时在发请求前拦截并提示。
    var quickOn = false;
    try { var qt = $('quickToggle'); if (qt) quickOn = !!qt.checked; } catch (e) { quickOn = false; }
    if (quickOn && S.selectedDrives.length !== 1) { toast(t('home.quickSingleRoot'), 'err'); return; }
    if (quickOn) extra += '<p class="muted">' + esc(t('home.quickNote')) + '</p>';
    confirmModal(t('confirm.scanTitle'),
      '<p>' + esc(t('home.scanConfirmRows')) + '</p><p class="mono-list">' + rows + '</p>' +
      '<p class="muted">' + esc(t('home.scanConfirmTotal', { total: fmtBytes(sumTotal), avail: fmtBytes(sumAvail) })) + t('confirm.scanHint') + '</p>' + extra,
      t('home.scanBtn'), function () { startScan(S.selectedDrives.slice(), exclude, mftOn, quickOn); }, false);
  });
  // 初始/取消扫描时清空阶段公告
  $('cancelScanBtn').addEventListener('click', function () {
    if (!S.currentJobId) return;
    announceScan('cancelling', t('scan.cancelReq'));
    api('/api/scan/cancel', { job: S.currentJobId }).then(function () {
      toast(t('scan.cancelReq'), '');
    }).catch(function (e) { toast(e.message, 'err'); });
  });

  function startScan(roots, exclude, mft, quick) {
    var hadReport = !$('homeReport').classList.contains('hidden');
    S.scanning = true;
    S.lastScanRoots = roots.slice();
    S.currentJobId = null;
    $('scanBtn').disabled = true;
    $('scanBtn').textContent = t('scan.scanning');
    $('scanProgress').classList.remove('hidden');
    $('cancelScanBtn').classList.remove('hidden');
    $('homeReport').classList.add('hidden');
    lastRate = null;
    setProgress(0, '…');
    announceScan('start', t('scan.scanning'));
    var scanBody = { roots: roots, exclude: exclude, mft: mft !== false, oddities: !!($('odditiesToggle') && $('odditiesToggle').checked), lang: S.lang === 'en' ? 'en' : 'zh' };
    if (quick === true) scanBody.quick = true;
    api('/api/scan', scanBody).then(function (j) {
      S.currentJobId = j.jobId;
      return pollScan(j.jobId);
    }).catch(function (e) {
      announceScan('failed', t('home.scanFailed', { msg: e.message }));
      toast(t('home.scanFailed', { msg: e.message }), 'err');
      S.scanning = false;
      $('scanBtn').disabled = false;
      $('scanBtn').textContent = t('home.scanBtn');
      $('cancelScanBtn').classList.add('hidden');
      setProgress(0, '✗ ' + t('home.scanFailed', { msg: e.message }));
      // 失败时恢复上一次报告，不要把用户手里的结果一起弄丢
      if (hadReport) $('homeReport').classList.remove('hidden');
    });
  }

  function setProgress(pct, text) {
    var fill = $('scanFill');
    // pct === null：总量未知，用不确定动画（不编造百分比）。
    if (pct === null || pct === undefined) {
      fill.classList.add('indeterminate');
      fill.style.width = '';
    } else {
      fill.classList.remove('indeterminate');
      fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
    }
    $('scanProgressText').textContent = text || '';
  }
  // 吞吐速率：进度文件只有累计量，没有总量。速率用两次轮询的差值算，比百分比诚实。
  var lastRate = null;
  function rateSuffix(bytes) {
    var now = Date.now();
    var out = '';
    if (lastRate && now > lastRate.t && bytes >= lastRate.bytes) {
      var bps = (bytes - lastRate.bytes) / ((now - lastRate.t) / 1000);
      if (bps > 0) out = ' · ' + fmtBytes(bps) + '/s';
    }
    lastRate = { t: now, bytes: bytes };
    return out;
  }
  var lastAnnouncedPhase = '';
  function announceScan(phase, text) {
    // 只在阶段变化时更新读屏 live region，避免进度文本每 900ms 刷屏。
    if (lastAnnouncedPhase === phase) return;
    lastAnnouncedPhase = phase;
    var node = $('scanPhaseStatus');
    if (node) node.textContent = text || '';
  }

  function pollScan(jobId) {
    return api('/api/scan/status?job=' + encodeURIComponent(jobId)).then(function (j) {
      if (!j.done) {
        var p = j.progress || {};
        if (p.phase === 'mft') {
          // MFT 概览阶段：这些字节/文件数是 MFT 汇总，不是 walk 进度，不能拿它算速率。
          announceScan('mft', t('scan.mftPhase'));
          setProgress(null, t('home.mftProgressLine', { phase: t('scan.mftPhase'), files: p.files || 0, bytes: fmtBytes(p.bytes || 0) }));
        } else {
          announceScan('walk', t('scan.scanning'));
          // 扫描前总量未知：进度文件从不写 totalBytes，所以不画百分比（旧代码回落 20% 是编造）。
          // 显示已处理量 + 速率，足以区分“在动”与“卡住”；真实总量在结束时给出。
          setProgress(null, t('home.progressLine', { files: p.files || 0, dirs: p.dirs || 0, bytes: fmtBytes(p.bytes || 0) }) +
            rateSuffix(p.bytes || 0) + (p.currentPath ? ' | ' + p.currentPath : ''));
        }
        return new Promise(function (resolve) {
          setTimeout(function () { resolve(pollScan(jobId)); }, 900);
        });
      }
      if (j.error) throw new Error(j.error);
      S.scanning = false;
      $('scanBtn').disabled = false;
      $('scanBtn').textContent = t('home.scanBtn');
      $('cancelScanBtn').classList.add('hidden');
      S.currentJobId = null;
      setProgress(100, t('scan.finish'));
      if (!j.report) {
        // 取消/终止但没拿到属于本次的部分报告（例如兜底 kill 或报告校验失败）：
        // 绝不把上一次的报告当成这次结果渲染；恢复此前展示的报告区域。
        announceScan('cancelled', t('msg.scanCancelled'));
        toast(t('msg.scanCancelled'), '');
        setProgress(0, t('msg.scanCancelled'));
        if (lastReportData) $('homeReport').classList.remove('hidden');
        return;
      }
      var cancelledScan = !!(j.report && j.report.summary && j.report.summary.status === 'cancelled');
      announceScan(cancelledScan ? 'cancelled' : 'finish', cancelledScan ? t('msg.scanCancelled') : t('scan.finish'));
      if (cancelledScan) toast(t('msg.scanCancelled'), '');
      renderReport(j.report, j.provenance, { execSummary: j.execSummary });
    });
  }

  function renderReport(rep, prov, opts) {
    opts = opts || {};
    // 载入历史报告时进入“只读历史模式”：界面展示的是归档，而清理/整理/硬链接
    // 仍会作用于当前 report.json。不标出来，用户看到的路径与真正执行的对象可能不同。
    historicalReportName = opts.historicalName || null;
    lastReportData = { rep: rep, prov: prov, opts: opts };
    $('homeReport').classList.remove('hidden');
    var tabsEl = $('reportTabs'); if (tabsEl) tabsEl.classList.remove('hidden');
    var s = rep.summary || {};
    var rangeTxt = (s.roots || []).join('、') || '—';
    var odNote = (s.dupScan && s.dupScan.cloudSyncSkipped) ? '<div class="notice" style="margin:6px 0">' + esc(t('home.oneDriveSkipped', { n: s.dupScan.cloudSyncSkipped })) + '</div>' : '';
    $('scanRange').innerHTML = '<span class="muted">' + esc(t('home.scanRangeLabel')) + '</span>' + esc(rangeTxt) +
      (s.status === 'cancelled' ? ' <span class="badge-warn">' + esc(t('msg.cancelledBadge')) + '</span>' : '') + odNote;
    // T2：报告出处。界面此前只显示范围、不显示生成时间——用户截个图给别人看时，
    // 对方无法判断这份报告是什么时候扫的。时间格式由 lib/report.js 统一算好，
    // 前端只负责渲染，避免三处各自格式化。
    if (prov && prov.generatedLocal) {
      $('scanRange').innerHTML += '<div class="muted" style="margin-top:4px">' +
        esc(t('home.generatedAtLine', { time: prov.generatedLocal, age: prov.ageText })) +
        (prov.stale ? ' <span class="badge-warn">' + esc(t('home.reportStale')) + '</span>' : '') + '</div>';
    }
    var histBtn = document.createElement('button');
    histBtn.className = 'btn small';
    histBtn.id = 'reportHistoryBtn';
    histBtn.style.marginTop = '6px';
    histBtn.textContent = t('home.historyBtn');
    histBtn.onclick = openReportHistory;
    $('scanRange').appendChild(histBtn);
    if (historicalReportName) {
      var hb = el('div', 'notice');
      hb.setAttribute('role', 'status');
      hb.style.marginTop = '6px';
      hb.textContent = t('home.historicalBanner', { name: historicalReportName });
      $('scanRange').appendChild(hb);
    }
    $('statTotal').textContent = fmtBytes(s.totalBytes);
    $('statFiles').textContent = s.totalFiles || 0;
    $('statDirs').textContent = s.totalDirs || 0;
    $('statEmpty').textContent = s.emptyDirs || 0;
    $('statDur').textContent = fmtDur(rep.elapsedMs);

    // category chart
    var chart = $('categoryChart');
    chart.innerHTML = '';
    var max = 1;
    (rep.category || []).slice(0, 12).forEach(function (c) { if ((c.bytes || 0) > max) max = c.bytes; });
    var palette = ['#3ddc84', '#4d9fff', '#f4b740', '#ef5350', '#ab7bff', '#4dd0e1', '#ff8a65', '#9ccc65', '#f06292', '#7986cb', '#aed581', '#4db6ac'];
    (rep.category || []).slice(0, 12).forEach(function (c, i) {
      var row = el('div', 'chart-row');
      row.innerHTML = '<div class="chart-label">' + esc(c.label || '?') + '</div>' +
        '<div class="chart-track"><div class="chart-fill" style="width:' + (Math.round(((c.bytes || 0) / max) * 100)) + '%;background:' + palette[i % palette.length] + '"></div></div>' +
        '<div class="chart-val">' + fmtBytes(c.bytes) + '</div>';
      chart.appendChild(row);
    });

    // Age distribution (timeBuckets) - show file age by modified year
    (function(){
      var old = $('ageDistCard');
      if (old) old.remove();
      var tb = rep.timeBuckets;
      if (!tb || (!tb.modified && !tb.created)) return;
      var years = Object.keys(tb.modified || {}).map(Number).sort(function(a,b){ return a-b; });
      if (!years.length) return;
      var maxB = 1; years.forEach(function(y){ if (tb.modified[y] > maxB) maxB = tb.modified[y]; });
      var card = el('div', 'card');
      card.id = 'ageDistCard';
      card.innerHTML = '<div class="card-title">' + esc(t('home.ageDist')) + '</div>';
      years.slice(-12).forEach(function(y){
        var v = tb.modified[y] || 0;
        var pct = Math.round((v / maxB) * 100);
        var row = el('div', 'chart-row');
        row.innerHTML = '<div class="chart-label">' + y + '</div>' +
          '<div class="chart-track"><div class="chart-fill" style="width:' + pct + '%;background:#ab7bff"></div></div>' +
          '<div class="chart-val">' + fmtBytes(v) + '</div>';
        card.appendChild(row);
      });
      $('rtab-overview').appendChild(card);
    })();

    // 可执行摘要：服务端用 lib/report.js 统一派生（与 CLI/Markdown/HTML 同一函数）。
    // P1-2：/api/report、/api/scan/status 与历史归档响应都带 execSummary；前端只展示、不重算。
    (function renderExecSummary() {
      var old = $('execSummaryCard');
      if (old) old.remove();
      var list = opts.execSummary || [];
      if (!list.length) return;
      var card = el('div', 'card');
      card.id = 'execSummaryCard';
      card.appendChild(el('div', 'card-title', t('rep.execSummary')));
      var ACTION_KEY = {
        'clean': 'rep.action.clean', 'empty-recycle-bin': 'rep.action.empty-recycle-bin',
        'organize': 'rep.action.organize', 'review': 'rep.action.review',
      };
      var tbl = el('table');
      tbl.innerHTML = '<tr><th>' + esc(t('rep.execColItem')) + '</th><th>' + esc(t('rep.execColSize')) + '</th><th>' + esc(t('rep.execColRisk')) + '</th><th>' + esc(t('rep.execColAction')) + '</th></tr>';
      list.forEach(function (x) {
        var tr = el('tr');
        var rk = x.risk ? 'risk.' + x.risk : '';
        var rv = rk ? t(rk) : '';
        var riskText = rv && rv !== rk ? rv : (x.risk || '—');
        tr.innerHTML = '<td>' + esc(x.title) + '</td><td>' + (x.estBytes != null ? fmtBytes(x.estBytes) : '—') + '</td><td>' +
          esc(riskText) + '</td><td>' +
          esc(t(ACTION_KEY[x.action] || 'rep.action.review')) + '</td>';
        tbl.appendChild(tr);
      });
      card.appendChild(tbl);
      card.appendChild(el('div', 'muted', esc(t('rep.execSizeNote'))));
      $('rtab-overview').appendChild(card);
    })();

    // v0.18：只读的久未使用程序卡片（unused-programs；只列不删，无清理按钮）
    (function renderUnusedPrograms() {
      var old = $('unusedProgramsCard');
      if (old) old.remove();
      var up = (rep.suggestions || []).find(function (s) { return s.type === 'unused-programs'; });
      if (!up || !Array.isArray(up.items) || !up.items.length) return;
      var card = el('div', 'card');
      card.id = 'unusedProgramsCard';
      card.appendChild(el('div', 'card-title', t('rep.unusedTitle', { n: up.items.length })));
      function evLabel(ev) {
        if (ev === 'prefetch') return t('rep.evPrefetch');
        if (ev === 'userassist') return t('rep.evUserAssist');
        if (ev === 'prefetch-unavailable') return t('rep.evPrefetchUnavailable');
        return t('rep.evNoEvidence');
      }
      var tbl = el('table');
      tbl.innerHTML = '<tr><th>' + esc(t('rep.unusedColName')) + '</th><th>' + esc(t('rep.unusedColVersion')) + '</th><th>' + esc(t('rep.unusedColInstalled')) + '</th><th>' + esc(t('rep.unusedColSize')) + '</th><th>' + esc(t('rep.unusedColLastRun')) + '</th><th>' + esc(t('rep.unusedColEvidence')) + '</th></tr>';
      up.items.slice(0, 20).forEach(function (it) {
        var tr = el('tr');
        var run = it.lastRun ? (it.lastRun + (it.lastRunDays != null ? t('rep.unusedDaysAgo', { n: it.lastRunDays }) : '')) : '—';
        tr.innerHTML = '<td>' + esc(it.name || '') + '</td><td>' + esc(it.version || '—') + '</td><td>' + esc(it.installDate || '—') + '</td><td>' +
          (it.sizeBytes != null ? fmtBytes(it.sizeBytes) : '—') + '</td><td>' + esc(run) + '</td><td>' + esc(evLabel(it.evidence)) + '</td>';
        tbl.appendChild(tr);
      });
      card.appendChild(tbl);
      if (up.note) card.appendChild(el('div', 'muted', esc(up.note)));
      $('rtab-overview').appendChild(card);
    })();

    // v0.20：只读「手动处理清单」卡片（manual-cleanup：AI 模型缓存 / WSL·Docker vhdx /
    // ProgramData 更新包；只列类别/大小/示例路径/建议，不提供任何清理按钮）
    (function renderManualCleanup() {
      var old = $('manualCleanupCard');
      if (old) old.remove();
      var mc = (rep.suggestions || []).find(function (s) { return s.type === 'manual-cleanup'; });
      if (!mc || !Array.isArray(mc.items) || !mc.items.length) return;
      var card = el('div', 'card');
      card.id = 'manualCleanupCard';
      card.appendChild(el('div', 'card-title', t('rep.manualTitle', { n: mc.items.length })));
      var tbl = el('table');
      tbl.innerHTML = '<tr><th>' + esc(t('rep.manualColItem')) + '</th><th>' + esc(t('rep.manualColSize')) + '</th><th>' + esc(t('rep.manualColPath')) + '</th><th>' + esc(t('rep.manualColHint')) + '</th></tr>';
      mc.items.slice(0, 20).forEach(function (it) {
        var ex = (Array.isArray(it.paths) && it.paths.length) ? (it.paths[0] + (it.pathCount > 1 ? ' …' : '')) : '—';
        var tr = el('tr');
        tr.innerHTML = '<td>' + esc(it.label || '') + '</td><td>' + (it.bytes != null ? fmtBytes(it.bytes) : '—') + '</td><td class="mono-list">' + esc(ex) + '</td><td>' + esc(it.hint || '') + '</td>';
        tbl.appendChild(tr);
      });
      card.appendChild(tbl);
      if (mc.note) card.appendChild(el('div', 'muted', esc(mc.note)));
      $('rtab-overview').appendChild(card);
    })();

    // v0.18：文件年龄分布（ageBuckets 5 桶，按 mtime）；与旧年份图并列展示
    (function renderAgeBuckets() {
      var old = $('ageBucketCard');
      if (old) old.remove();
      var ab = Array.isArray(rep.ageBuckets) ? rep.ageBuckets.filter(function (b) { return b && b.bytes > 0; }) : [];
      if (!ab.length) return;
      var maxB = 1; ab.forEach(function (b) { if (b.bytes > maxB) maxB = b.bytes; });
      var LABEL = {
        '<30d': 'rep.bucketLt30d', '30-90d': 'rep.bucket30_90d', '90-365d': 'rep.bucket90_365d',
        '365-730d': 'rep.bucket365_730d', '>730d': 'rep.bucketGt730d',
      };
      var card = el('div', 'card');
      card.id = 'ageBucketCard';
      card.innerHTML = '<div class="card-title">' + esc(t('home.ageBuckets')) + '</div>';
      ab.forEach(function (b) {
        var row = el('div', 'chart-row');
        var pct = Math.round((b.bytes / maxB) * 100);
        row.innerHTML = '<div class="chart-label">' + esc(t(LABEL[b.bucket] || b.bucket)) + '</div>' +
          '<div class="chart-track"><div class="chart-fill" style="width:' + pct + '%;background:#4dd0e1"></div></div>' +
          '<div class="chart-val">' + fmtBytes(b.bytes) + '</div>';
        card.appendChild(row);
      });
      $('rtab-overview').appendChild(card);
    })();

    switchReportTab(currentRepTab);
    DC.homeReport.renderCleanCenter(rep);
    DC.homeReport.renderDupesPane(rep);
    DC.homeReport.renderOrganizePane(rep);
  }

  // 语言切换后按当前语言重绘已显示的报告（不重新扫描；没有已加载报告时再取最近报告）
  function reloadReport() {
    if (lastReportData) {
      // 复用原始 opts（含历史模式标记），否则切换语言会把只读视图悄悄变回可执行。
      renderReport(lastReportData.rep, lastReportData.prov, lastReportData.opts);
      return;
    }
    api('/api/report').then(function (j) {
      if (j && j.report) renderReport(j.report, j.provenance, { execSummary: j.execSummary });
    }).catch(function (e) {
      if (e && e.status === 404) { renderNoReport(); return; }
      toast(t('home.reportLoadFailed', { msg: e && e.message ? e.message : e }), 'err');
    });
  }

  // R4（v0.26.0）：无报告时的清理中心入口 —— 清空回收站不需要扫描报告；
  // 其他清理类型仍提示先扫描（卡片文案 msg.noReport）。隐藏报告 tab，只展示清理中心。
  function renderNoReport() {
    lastReportData = null;
    historicalReportName = null;
    $('homeReport').classList.remove('hidden');
    var range = $('scanRange');
    if (range) range.innerHTML = '<span class="muted">' + esc(t('msg.noReport')) + '</span>';
    var tabs = $('reportTabs');
    if (tabs) tabs.classList.add('hidden');
    currentRepTab = 'clean';
    ['overview', 'clean', 'dupes', 'organize'].forEach(function (n) {
      var pane = $('rtab-' + n);
      if (pane) pane.classList.toggle('hidden', n !== 'clean');
    });
    if (DC.homeReport && DC.homeReport.renderCleanCenter) DC.homeReport.renderCleanCenter(null);
  }

  // 报告历史（关闭能力矩阵 §1 报告历史 GUI 无界面可达的缺口）
  function openReportHistory() {
    api('/api/reports').then(function (j) {
      var items = j.items || [];
      if (!items.length) {
        confirmModal(t('home.historyTitle'), '<p class="muted">' + esc(t('home.historyEmpty')) + '</p>', t('common.close'), null, false);
        return;
      }
      var html = '<div class="item-list">' + items.map(function (it) {
        return '<div class="item-line"><span class="item-path">' +
          esc((it.generatedLocal || t('home.historyUnknownTime')) + ' · ' + fmtBytes(it.bytes)) +
          '</span><button class="btn small hist-open" data-name="' + esc(it.name) + '">' + esc(t('sugg.view')) + '</button></div>';
      }).join('') + '</div>';
      confirmModal(t('home.historyTitleNewOld'), html, t('common.close'), null, false);
      $('modalBody').querySelectorAll('.hist-open').forEach(function (b) {
        b.addEventListener('click', function () {
          var name = b.getAttribute('data-name');
          api('/api/reports?file=' + encodeURIComponent(name)).then(function (r) {
            DC.closeModal();
            renderReport(r.report, r.provenance, { historicalName: name, execSummary: r.execSummary });
            var nb = $('reportHistoryBtn');
            if (nb) { try { nb.focus(); } catch (e) { /* ignore */ } }
            toast(t('home.historyLoaded', { name: name }), 'ok');
          }).catch(function (e) { toast(e.message, 'err'); });
        });
      });
    }).catch(function (e) { toast(e.message, 'err'); });
  }

  /* ---------- 报告区 Tab 导航（替代长滚动；含 tabpanel 关联与方向键） ---------- */
  function switchReportTab(name) {
    currentRepTab = name;
    document.querySelectorAll('#reportTabs .rep-tab').forEach(function (b) {
      var on = b.getAttribute('data-rtab') === name;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    ['overview', 'clean', 'dupes', 'organize'].forEach(function (n) {
      var pane = $('rtab-' + n);
      if (pane) pane.classList.toggle('hidden', n !== name);
    });
  }
  (function wireReportTabs() {
    var tabs = Array.prototype.slice.call(document.querySelectorAll('#reportTabs .rep-tab'));
    tabs.forEach(function (b, i) {
      b.addEventListener('click', function () { switchReportTab(b.getAttribute('data-rtab')); });
      b.addEventListener('keydown', function (ev) {
        if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End') return;
        ev.preventDefault();
        var next = i;
        if (ev.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
        else if (ev.key === 'ArrowRight') next = (i + 1) % tabs.length;
        else if (ev.key === 'Home') next = 0;
        else if (ev.key === 'End') next = tabs.length - 1;
        var target = tabs[next];
        switchReportTab(target.getAttribute('data-rtab'));
        target.focus();
      });
    });
  })();

  function suggestionBadge(type) {
    switch (type) {
      case 'organize-folders': return t('sugg.organize-folders');
      case 'stale-large': return t('sugg.stale-large');
      case 'duplicates': return t('sugg.duplicates');
      case 'recycle-bin': return t('sugg.recycle-bin');
      case 'empty-dirs': return t('sugg.empty-dirs');
      case 'junk-temp': return t('sugg.junk-temp');
      case 'old-files': return t('sugg.old-files');
      case 'unused-programs': return t('sugg.unused-programs');
      case 'manual-cleanup': return t('sugg.manual-cleanup');
      default: return type;
    }
  }

  function findSugg(rep, type) {
    return ((rep && rep.suggestions) || []).find(function (s) { return s.type === type; }) || null;
  }

  // 首次引导（R4 / M2）：首次打开显示三步安全上手，关闭后写入 localStorage 不再打扰。
  (function wireOnboarding() {
    var card = $('onboardingCard');
    var btn = $('onboardDismiss');
    if (!card) return;
    var seen = false;
    try { seen = localStorage.getItem('dc_onboarded') === '1'; } catch (e) { seen = false; }
    if (!seen) card.classList.remove('hidden');
    if (btn) btn.addEventListener('click', function () {
      try { localStorage.setItem('dc_onboarded', '1'); } catch (e) { /* ignore */ }
      card.classList.add('hidden');
      toast(t('home.onboardDone'), '');
      var sb = $('scanBtn');
      if (sb) { try { sb.focus(); } catch (e) { /* ignore */ } }
    });
  })();

  // 首页“按症状入口”（R4 / M2）：三条主任务卡片，点击后直达对应操作/页面；
  // 内层文本带 data-i18n 属性，切换语言时由 DC.applyI18n 更新，不会残留旧语言。
  (function renderHomeTasks() {
    var box = $('homeTasks');
    if (!box) return;
    var tasks = [
      { key: 'home.taskScan', desc: 'home.taskScanDesc', action: function () {
        try { $('driveGrid').scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ }
        var b = $('scanBtn'); if (b) b.focus();
      } },
      { key: 'home.taskDupes', desc: 'home.taskDupesDesc', action: function () {
        DC.switchView('dedup');
        try { var b = document.querySelector('[data-action="dedup-scan"]'); if (b) b.focus(); } catch (e) { /* ignore */ }
      } },
      { key: 'home.taskOrganize', desc: 'home.taskOrganizeDesc', action: function () {
        DC.switchView('organize');
        try { var b = document.querySelector('[data-org-action="plan"]'); if (b) b.focus(); } catch (e) { /* ignore */ }
      } },
    ];
    tasks.forEach(function (tdef) {
      var b = el('button', 'task-card');
      b.type = 'button';
      b.dataset.task = tdef.key;
      b.innerHTML = '<span class="task-card-title" data-i18n="' + esc(tdef.key) + '">' + esc(t(tdef.key)) + '</span>' +
        '<span class="task-card-desc" data-i18n="' + esc(tdef.desc) + '">' + esc(t(tdef.desc)) + '</span>';
      b.onclick = tdef.action;
      box.appendChild(b);
    });
  })();

  DC.home = {
    loadDrives: loadDrives,
    renderReport: renderReport,
    reloadReport: reloadReport,
    switchReportTab: switchReportTab,
    findSugg: findSugg,
    suggestionBadge: suggestionBadge,
    openReportHistory: openReportHistory,
    renderNoReport: renderNoReport,
    isHistorical: function () { return !!historicalReportName; }
  };
})();
