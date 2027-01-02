'use strict';
/* disk-clean GUI frontend: ADVANCED → dedup (scan / hardlink / rollback). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast, confirmModal = DC.confirmModal, t = DC.t;
  var S = DC.state;
  DC.views = DC.views || {};

  var dedupGroups = null;
  function renderDedup() {
    var box = $('tab-dedup');
    box.innerHTML = '';
    var nav = el('div', 'row gap');
    var backBtn = el('button', 'btn small', '← ' + t('rep.tabOverview'));
    backBtn.onclick = function(){ DC.switchView('home'); DC.home.switchReportTab('dupes'); };
    nav.appendChild(backBtn);
    nav.appendChild(el('span', 'muted', t('dedup.backLabel')));
    box.appendChild(nav);
    var row = el('div', 'row gap');
    var scanBtn = el('button', 'btn', t('dedup.scanBtn'));
    scanBtn.dataset.action = 'dedup-scan';
    var hardBtn = el('button', 'btn warn', t('dedup.hardBtn'));
    hardBtn.dataset.action = 'dedup-hardlink';
    var rbBtn = el('button', 'btn', t('common.rollback'));
    rbBtn.dataset.action = 'dedup-rollback';
    row.appendChild(scanBtn); row.appendChild(hardBtn); row.appendChild(rbBtn);
    box.appendChild(row);
    var actionBox = el('div', '');
    box.appendChild(actionBox);
    var resultBox = el('div', '');
    box.appendChild(resultBox);
    function showActionError(msg) {
      actionBox.innerHTML = '';
      var errBox = el('div', 'notice');
      errBox.setAttribute('role', 'alert');
      errBox.style.color = 'var(--danger)';
      errBox.textContent = msg;
      actionBox.appendChild(errBox);
    }

    scanBtn.onclick = function () {
      scanBtn.disabled = true;
      actionBox.innerHTML = '';
      resultBox.innerHTML = '';
      var scanning = el('div', 'notice', t('dedup.scanning'));
      scanning.setAttribute('role', 'status');
      resultBox.appendChild(scanning);
      // 复用最近一次主页扫描的范围；未扫过则交给服务端明确报错提示
      var roots = S.lastScanRoots.length ? S.lastScanRoots.slice() : undefined;
      api('/api/dedup', { roots: roots, hardlink: false }).then(function (j) {
        scanBtn.disabled = false;
        dedupGroups = j.groups || [];
        resultBox.innerHTML = '';
        if (dedupGroups.length === 0) { resultBox.appendChild(el('div', 'notice', t('dedup.none'))); return; }
        if (j.skippedRoots && j.skippedRoots.length) {
          resultBox.appendChild(el('div', 'notice', t('dedup.skippedRoots', { roots: j.skippedRoots.join('、') })));
        }
        // 硬链接只能同卷：可合并量取同卷合计；跨卷组只报告，不能计入“可释放”。
        var save = (typeof j.sameVolumeSaveBytes === 'number')
          ? j.sameVolumeSaveBytes
          : dedupGroups.reduce(function (a, g) {
              if (g.crossVolume) return a;
              return a + (g.size || 0) * Math.max(0, (g.files || []).length - 1);
            }, 0);
        resultBox.appendChild(el('div', 'stat-card', '<div class="stat-num">' + fmtBytes(save) + '</div><div class="stat-label">' + esc(t('dedup.saveable')) + '</div>'));
        if (j.crossVolumeBytes) {
          resultBox.appendChild(el('div', 'notice', esc(t('dedup.crossVolumeNote', { bytes: fmtBytes(j.crossVolumeBytes), n: j.crossVolumeGroups || 0 }))));
        }
        (j.crossVolumePlan || []).forEach(function (x) {
          resultBox.appendChild(el('div', 'muted', esc(t('dedup.movePlan', { drive: x.target, n: x.groups, bytes: fmtBytes(x.mergeableBytes), moves: x.moves }))));
        });
        if (dedupGroups.length > 50) resultBox.appendChild(el('div', 'notice', esc(t('dedup.groupsTruncated', { n: dedupGroups.length }))));
        var tbl = el('table');
        tbl.innerHTML = '<tr><th>' + esc(t('dedup.colSize')) + '</th><th>' + esc(t('dedup.colFiles')) + '</th><th>' + esc(t('dedup.colFilesTop3')) + '</th></tr>';
        dedupGroups.slice(0, 50).forEach(function (g) {
          var tr = el('tr');
          tr.innerHTML = '<td>' + fmtBytes(g.size) + (g.crossVolume ? ' <span class="muted">' + esc(t('dedup.crossVolume')) + '</span>' : '') + '</td><td>' + (g.files || []).length + '</td><td>' +
            (g.files || []).slice(0, 3).map(function (f) { return esc(f && f.path != null ? f.path : f); }).join('<br>') +
            ((g.files || []).length > 3 ? '<br><span class="muted">' + esc(t('rep.moreFiles', { n: (g.files || []).length })) + '</span>' : '') + '</td>';
          tbl.appendChild(tr);
        });
        resultBox.appendChild(tbl);
      }).catch(function (e) {
        scanBtn.disabled = false;
        resultBox.innerHTML = '';
        var errBox = el('div', 'notice');
        errBox.setAttribute('role', 'alert');
        errBox.style.color = 'var(--danger)';
        errBox.textContent = t('dedup.scanFailed', { msg: e.message });
        resultBox.appendChild(errBox);
        toast(e.message, 'err');
      });
    };

    hardBtn.onclick = function () {
      if (!dedupGroups) { toast(t('dedup.needScan'), 'err'); return; }
      // 只对同卷组预估（跨卷不能硬链接）。
      var saveBytes = dedupGroups.reduce(function (a, g) {
        if (g.crossVolume) return a;
        return a + (g.size || 0) * Math.max(0, (g.files || []).length - 1);
      }, 0);
      var rangeTxt = S.lastScanRoots.length ? S.lastScanRoots.join('、') : t('dedup.recentReportRange');
      // v0.18：硬链接确认列实际路径（前 10 条 + 总数），与「执行前看清单」的引导一致
      var hPaths = [];
      (dedupGroups || []).forEach(function (g) {
        (g.files || []).forEach(function (f) { if (f && f.path) hPaths.push(f.path); });
      });
      var hList = hPaths.length
        ? '<ul class="item-list" style="max-height:160px;overflow:auto">' +
          hPaths.slice(0, 10).map(function (p) { return '<li class="item-path">' + esc(p) + '</li>'; }).join('') +
          (hPaths.length > 10 ? '<li class="muted">' + esc(t('rep.moreItems', { n: hPaths.length - 10 })) + '</li>' : '') +
          '</ul>'
        : '';
      // R1（v0.40.0）：硬链接先 dry-run 预览拿一次性 planId，确认后带 planId 执行。
      hardBtn.disabled = true;
      api('/api/dedup', { roots: S.lastScanRoots.slice(), hardlink: true, dryRun: true }).then(function (pv) {
        hardBtn.disabled = false;
        confirmModal(t('dedup.hardConfirmTitle'),
          '<p>' + esc(t('dedup.hardConfirmBody', { range: rangeTxt })) + '</p>' +
          '<p>' + esc(t('dedup.hardConfirmBody2', { bytes: fmtBytes(saveBytes) })) + '</p>' + hList +
          '<p class="muted">' + esc(t('dedup.hardConfirmHint')) + '</p>', t('common.run'), function () {
          hardBtn.disabled = true;
          actionBox.innerHTML = '';
          api('/api/dedup', { roots: S.lastScanRoots.slice(), hardlink: true, dryRun: false, planId: pv.planId }).then(function (j) {
            hardBtn.disabled = false;
            if (j.dryRun) { toast(t('rep.previewOnly', { n: j.hardlinked }), ''); return; }
            var msg = '✔ ' + t('dedup.hardDone', { n: j.hardlinked || 0 }) + (j.failed ? t('rep.failedN', { n: j.failed }) : '') + (j.refused ? t('rep.refusedN', { n: j.refused }) : '');
            toast(msg, (j.failed || j.refused) ? 'err' : 'ok');
          }).catch(function (e) { hardBtn.disabled = false; showActionError(e.message); toast('✗ ' + e.message, 'err'); });
        });
      }).catch(function (e) { hardBtn.disabled = false; showActionError(e.message); toast('✗ ' + e.message, 'err'); });
    };

    rbBtn.onclick = function () {
      rbBtn.disabled = true;
      actionBox.innerHTML = '';
      // R1：回滚先 dry-run 预览（服务端签发一次性 planId），确认后带 planId 执行。
      api('/api/dedup', { rollback: true, dryRun: true }).then(function (pv) {
        rbBtn.disabled = false;
        var body = '<p>' + esc(pv.note || '') + '</p><p>' + esc(t('dedup.rollbackConfirmBody')) + '</p>';
        confirmModal(t('dedup.rollbackConfirmTitle'), body, t('common.rollback'), function () {
          rbBtn.disabled = true;
          actionBox.innerHTML = '';
          api('/api/dedup', { rollback: true, dryRun: false, planId: pv.planId }).then(function (j) {
            rbBtn.disabled = false;
            var msg = '✔ ' + t('dedup.rollbackDone', { n: j.restored || 0 }) + (j.failed ? t('rep.failedN', { n: j.failed }) : '');
            toast(msg, j.failed ? 'err' : 'ok');
          }).catch(function (e) { rbBtn.disabled = false; showActionError(e.message); toast('✗ ' + e.message, 'err'); });
        });
      }).catch(function (e) { rbBtn.disabled = false; showActionError(e.message); toast('✗ ' + e.message, 'err'); });
    };
  }

  DC.views.dedup = renderDedup;
})();
