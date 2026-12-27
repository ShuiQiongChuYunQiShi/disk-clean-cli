'use strict';
/* disk-clean GUI frontend: ADVANCED → MFT fast scan. */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast, t = DC.t;
  var S = DC.state;
  DC.views = DC.views || {};

  function renderMft() {
    var box = $('tab-mft');
    box.innerHTML = '';
    var row = el('div', 'row gap');
    var driveSel = el('select', 'input');
    driveSel.setAttribute('aria-label', t('mft.driveLabel'));
    var goBtn = el('button', 'btn primary', t('mft.runBtn'));
    // 增量缓存默认开启：勾选后强制全量重读 $MFT（--refresh 的 GUI 等价物）。
    var refreshWrap = el('label', 'row gap');
    var refreshBox = el('input');
    refreshBox.type = 'checkbox';
    refreshBox.id = 'mftRefresh';
    refreshWrap.appendChild(refreshBox);
    refreshWrap.appendChild(el('span', 'muted', t('mft.ignoreCache')));
    row.appendChild(driveSel); row.appendChild(goBtn); row.appendChild(refreshWrap);
    box.appendChild(row);
    var fillDrives = function (list) {
      driveSel.innerHTML = '';
      (list.length ? list : ['C:']).forEach(function (d) {
        var drive = typeof d === 'string' ? d : d.drive;
        var o = el('option', null, esc(drive));
        o.value = drive;
        driveSel.appendChild(o);
      });
    };
    if (S.lastDrives.length) fillDrives(S.lastDrives);
    else api('/api/drives').then(function (j) { S.lastDrives = j.drives || []; fillDrives(S.lastDrives); }).catch(function () { fillDrives(['C:']); });

    goBtn.onclick = function () {
      if (goBtn.disabled) return;
      goBtn.disabled = true;
      var loading = el('div', 'notice', t('mft.scanning'));
      loading.setAttribute('role', 'status');
      box.appendChild(loading);
      api('/api/mftscan', { drive: driveSel.value, refresh: !!refreshBox.checked }).then(function (j) {
        goBtn.disabled = false;
        box.innerHTML = '';
        box.appendChild(row);
        if (Array.isArray(j.warnings) && j.warnings.length) {
          var mftWarn = el('div', 'notice');
          mftWarn.setAttribute('role', 'status');
          mftWarn.textContent = t('mft.warnings', { n: j.warnings.length }) + j.warnings.join('；');
          box.appendChild(mftWarn);
        }
        var s = j.summary || {};
        // 缓存模式可见：命中/增量/全量 + 上次快照时间，让“为什么这么快”可感知。
        if (j.cache) {
          var modeLabel = j.cache.mode === 'hit' ? t('mft.cacheHit')
            : j.cache.mode === 'incremental' ? t('mft.cacheIncremental') : t('mft.cacheFull');
          box.appendChild(el('div', 'muted', t('mft.cacheLine', {
            mode: modeLabel, dirty: j.cache.dirtyRecords || 0, at: j.cache.snapshotAt || '—',
          })));
        }
        box.appendChild(el('div', 'stat-card', '<div class="stat-num">' + fmtBytes(s.totalBytes) + '</div><div class="stat-label">' +
          esc(t('mft.totalLabel', { drive: driveSel.value, files: s.totalFiles || 0 })) + '</div>'));
        var tbl = el('table');
        tbl.innerHTML = '<tr><th>' + esc(t('mft.colCategory')) + '</th><th>' + esc(t('mft.colSize')) + '</th><th>' + esc(t('mft.colFiles')) + '</th></tr>';
        (j.category || []).slice(0, 12).forEach(function (c) {
          var tr = el('tr');
          tr.innerHTML = '<td>' + esc(c.label) + '</td><td>' + fmtBytes(c.bytes) + '</td><td>' + (c.count || 0) + '</td>';
          tbl.appendChild(tr);
        });
        box.appendChild(tbl);
        var top = el('table');
        top.innerHTML = '<tr><th>' + esc(t('mft.colTopDir')) + '</th><th>' + esc(t('mft.colSize')) + '</th><th>' + esc(t('mft.colFilesShort')) + '</th></tr>';
        (j.topDirs || []).slice(0, 15).forEach(function (d2) {
          var tr = el('tr');
          tr.innerHTML = '<td>' + esc(d2.path) + '</td><td>' + fmtBytes(d2.bytes) + '</td><td>' + (d2.files || 0) + '</td>';
          top.appendChild(tr);
        });
        box.appendChild(top);
      }).catch(function (e) {
        goBtn.disabled = false;
        if (loading && loading.parentNode) loading.remove();
        var errBox = el('div', 'notice');
        errBox.setAttribute('role', 'alert');
        errBox.style.color = 'var(--danger)';
        errBox.textContent = t('mft.failed', { msg: e.message }) + ' ';
        var retry = el('button', 'btn small', t('common.retry'));
        retry.onclick = function () { goBtn.click(); };
        errBox.appendChild(retry);
        box.appendChild(errBox);
        toast(e.message, 'err');
      });
    };
  }

  DC.views.mft = renderMft;
})();
