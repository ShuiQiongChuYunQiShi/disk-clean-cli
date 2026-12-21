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
      ? t('home.selectedN').replace('{n}', String(S.selectedDrives.length))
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
        var alert = total > 0 && pct >= 90 ? '<span class="drive-alert" title="剩余空间不足 10%">!</span>' : '';
        card.innerHTML = '<div class="drive-head"><span class="drive-letter">' + esc(d.drive) + '</span>' + alert + '</div>' +
          '<div class="drive-bar"><div class="drive-bar-fill' + (pct >= 90 ? ' warn' : '') + '" style="width:' + Math.min(100, pct) + '%"></div></div>' +
          '<div class="drive-size">已用 ' + fmtBytes(used) + '<br>共 ' + fmtBytes(total) + '</div>' +
          '<div class="drive-free">可用 ' + fmtBytes(d.avail) + '</div>';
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
    }).catch(function (e) { toast(e.message, 'err'); });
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
        ? esc(dr) + ' <span class="muted">已用 ' + fmtBytes(info.used) + ' / ' + fmtBytes(info.total) + '（可用 ' + fmtBytes(info.avail) + '）</span>'
        : esc(dr);
    }).join('<br>');
    var sumTotal = 0, sumAvail = 0;
    S.selectedDrives.forEach(function (dr) {
      var info = driveInfo(dr);
      if (info) { sumTotal += info.total; sumAvail += info.avail; }
    });
    var extra = exclude.length ? '<p class="muted">排除路径：' + esc(exclude.join('; ')) + '</p>' : '';
    var mftOn = true;
    try { var mt = $('mftToggle'); if (mt) mftOn = !!mt.checked; } catch (e) { /* default on */ }
    if (!mftOn) extra += '<p class="muted">MFT 概览已关闭（纯目录遍历）</p>';
    confirmModal(t('confirm.scanTitle'),
      '<p>将扫描以下磁盘：</p><p class="mono-list">' + rows + '</p>' +
      '<p class="muted">合计 ' + fmtBytes(sumTotal) + '，可用 ' + fmtBytes(sumAvail) + '。' + t('confirm.scanHint') + '</p>' + extra,
      t('home.scanBtn'), function () { startScan(S.selectedDrives.slice(), exclude, mftOn); }, false);
  });
  $('cancelScanBtn').addEventListener('click', function () {
    if (!S.currentJobId) return;
    api('/api/scan/cancel', { job: S.currentJobId }).then(function () {
      toast(t('scan.cancelReq'), '');
    }).catch(function (e) { toast(e.message, 'err'); });
  });

  function startScan(roots, exclude, mft) {
    var hadReport = !$('homeReport').classList.contains('hidden');
    S.scanning = true;
    S.lastScanRoots = roots.slice();
    S.currentJobId = null;
    $('scanBtn').disabled = true;
    $('scanBtn').textContent = t('scan.scanning');
    $('scanProgress').classList.remove('hidden');
    $('cancelScanBtn').classList.remove('hidden');
    $('homeReport').classList.add('hidden');
    setProgress(0, '…');
    api('/api/scan', { roots: roots, exclude: exclude, mft: mft !== false, lang: S.lang === 'en' ? 'en' : 'zh' }).then(function (j) {
      S.currentJobId = j.jobId;
      return pollScan(j.jobId);
    }).catch(function (e) {
      toast('扫描失败：' + e.message, 'err');
      S.scanning = false;
      $('scanBtn').disabled = false;
      $('scanBtn').textContent = t('home.scanBtn');
      $('cancelScanBtn').classList.add('hidden');
      setProgress(0, '✗ 扫描失败：' + e.message);
      // 失败时恢复上一次报告，不要把用户手里的结果一起弄丢
      if (hadReport) $('homeReport').classList.remove('hidden');
    });
  }

  function setProgress(pct, text) {
    $('scanFill').style.width = Math.max(0, Math.min(100, pct)) + '%';
    $('scanProgressText').textContent = text || '';
  }

  function pollScan(jobId) {
    return api('/api/scan/status?job=' + encodeURIComponent(jobId)).then(function (j) {
      if (!j.done) {
        var p = j.progress || {};
        if (p.phase === 'mft') {
          // MFT 概览阶段：这些字节/文件数是 MFT 汇总，不是 walk 进度，不能拿它算速率。
          setProgress(3, t('scan.mftPhase') + '（' + (p.files || 0) + ' | ' + fmtBytes(p.bytes || 0) + '）');
        } else {
          var total = p.totalBytes || 0;
          var pct = total > 0 ? Math.min(90, ((p.bytes || 0) / total) * 90) : (p.files ? 20 : 2);
          setProgress(pct, '文件 ' + (p.files || 0) + ' | 目录 ' + (p.dirs || 0) + ' | ' + fmtBytes(p.bytes || 0) + (p.currentPath ? ' | ' + p.currentPath : ''));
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
      if (j.report && j.report.summary && j.report.summary.status === 'cancelled') toast(t('msg.scanCancelled'), '');
      renderReport(j.report, j.provenance);
    });
  }

  function renderReport(rep, prov) {
    $('homeReport').classList.remove('hidden');
    var s = rep.summary || {};
    var rangeTxt = (s.roots || []).join('、') || '—';
    var odNote = (s.dupScan && s.dupScan.cloudSyncSkipped) ? '<div class="notice" style="margin:6px 0">☁️ OneDrive 云端文件 ' + s.dupScan.cloudSyncSkipped + ' 个未参与查重与清理（避免触发云端下载与删除）</div>' : '';
    $('scanRange').innerHTML = '<span class="muted">扫描范围：</span>' + esc(rangeTxt) +
      (s.status === 'cancelled' ? ' <span class="badge-warn">' + esc(t('msg.cancelledBadge')) + '</span>' : '') + odNote;
    // T2：报告出处。界面此前只显示范围、不显示生成时间——用户截个图给别人看时，
    // 对方无法判断这份报告是什么时候扫的。时间格式由 lib/report.js 统一算好，
    // 前端只负责渲染，避免三处各自格式化。
    if (prov && prov.generatedLocal) {
      $('scanRange').innerHTML += '<div class="muted" style="margin-top:4px">' +
        esc(t('home.generatedAt') + '：' + prov.generatedLocal + '（' + prov.ageText + '）') +
        (prov.stale ? ' <span class="badge-warn">' + esc(t('home.reportStale')) + '</span>' : '') + '</div>';
    }
    var histBtn = document.createElement('button');
    histBtn.className = 'btn small';
    histBtn.id = 'reportHistoryBtn';
    histBtn.style.marginTop = '6px';
    histBtn.textContent = '历史报告';
    histBtn.onclick = openReportHistory;
    $('scanRange').appendChild(histBtn);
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
      card.innerHTML = '<div class="card-title">文件年龄分布（按修改年份）</div>';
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

    switchReportTab('overview');
    DC.homeReport.renderCleanCenter(rep);
    DC.homeReport.renderDupesPane(rep);
    DC.homeReport.renderOrganizePane(rep);
  }

  // 报告历史（关闭能力矩阵 §1 报告历史 GUI 无界面可达的缺口）
  function openReportHistory() {
    api('/api/reports').then(function (j) {
      var items = j.items || [];
      if (!items.length) {
        confirmModal('报告历史', '<p class="muted">还没有历史报告（每次扫描会自动归档）</p>', '关闭', null, false);
        return;
      }
      var html = '<div class="item-list">' + items.map(function (it) {
        return '<div class="item-line"><span class="item-path">' +
          esc((it.generatedLocal || '未知时间') + ' · ' + fmtBytes(it.bytes)) +
          '</span><button class="btn small hist-open" data-name="' + esc(it.name) + '">查看</button></div>';
      }).join('') + '</div>';
      confirmModal('报告历史（新→旧）', html, '关闭', null, false);
      $('modalBody').querySelectorAll('.hist-open').forEach(function (b) {
        b.addEventListener('click', function () {
          var name = b.getAttribute('data-name');
          api('/api/reports?file=' + encodeURIComponent(name)).then(function (r) {
            $('modalWrap').classList.add('hidden');
            renderReport(r.report, r.provenance);
            toast('已载入历史报告：' + name, 'ok');
          }).catch(function (e) { toast(e.message, 'err'); });
        });
      });
    }).catch(function (e) { toast(e.message, 'err'); });
  }

  /* ---------- 报告区 Tab 导航（替代长滚动） ---------- */
  function switchReportTab(name) {
    document.querySelectorAll('#reportTabs .rep-tab').forEach(function (b) {
      var on = b.getAttribute('data-rtab') === name;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    ['overview', 'clean', 'dupes', 'organize'].forEach(function (n) {
      var pane = $('rtab-' + n);
      if (pane) pane.classList.toggle('hidden', n !== name);
    });
  }
  (function wireReportTabs() {
    document.querySelectorAll('#reportTabs .rep-tab').forEach(function (b) {
      b.addEventListener('click', function () { switchReportTab(b.getAttribute('data-rtab')); });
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
      default: return type;
    }
  }

  function findSugg(rep, type) {
    return (rep.suggestions || []).find(function (s) { return s.type === type; }) || null;
  }

  DC.home = {
    loadDrives: loadDrives,
    renderReport: renderReport,
    switchReportTab: switchReportTab,
    findSugg: findSugg,
    suggestionBadge: suggestionBadge,
    openReportHistory: openReportHistory
  };
})();
