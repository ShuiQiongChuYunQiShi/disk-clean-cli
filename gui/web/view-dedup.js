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
    nav.appendChild(el('span', 'muted', '高级去重 / 主页重复文件 Tab 互通'));
    box.appendChild(nav);
    var row = el('div', 'row gap');
    var scanBtn = el('button', 'btn', '扫描重复文件');
    var hardBtn = el('button', 'btn warn', '硬链接合并（--yes）');
    var rbBtn = el('button', 'btn', t('common.rollback'));
    row.appendChild(scanBtn); row.appendChild(hardBtn); row.appendChild(rbBtn);
    box.appendChild(row);
    var resultBox = el('div', '');
    box.appendChild(resultBox);

    scanBtn.onclick = function () {
      scanBtn.disabled = true;
      resultBox.innerHTML = '';
      resultBox.appendChild(el('div', 'notice', '全盘哈希扫描（排除系统/程序目录，可能耗时）…'));
      // 复用最近一次主页扫描的范围；未扫过则交给服务端明确报错提示
      var roots = S.lastScanRoots.length ? S.lastScanRoots.slice() : undefined;
      api('/api/dedup', { roots: roots, hardlink: false }).then(function (j) {
        scanBtn.disabled = false;
        dedupGroups = j.groups || [];
        resultBox.innerHTML = '';
        if (dedupGroups.length === 0) { resultBox.appendChild(el('div', 'notice', '（未发现重复文件）')); return; }
        if (j.skippedRoots && j.skippedRoots.length) {
          resultBox.appendChild(el('div', 'notice', '已跳过受保护/不可用扫描根：' + esc(j.skippedRoots.join('、'))));
        }
        var save = dedupGroups.reduce(function (a, g) { return a + (g.size || 0) * Math.max(0, (g.files || []).length - 1); }, 0);
        resultBox.appendChild(el('div', 'stat-card', '<div class="stat-num">' + fmtBytes(save) + '</div><div class="stat-label">可释放</div>'));
        if (dedupGroups.length > 50) resultBox.appendChild(el('div', 'notice', '共 ' + dedupGroups.length + ' 组，仅显示前 50 组'));
        var tbl = el('table');
        tbl.innerHTML = '<tr><th>大小</th><th>文件数</th><th>文件（前3）</th></tr>';
        dedupGroups.slice(0, 50).forEach(function (g) {
          var tr = el('tr');
          tr.innerHTML = '<td>' + fmtBytes(g.size) + '</td><td>' + (g.files || []).length + '</td><td>' +
            (g.files || []).slice(0, 3).map(function (f) { return esc(f && f.path != null ? f.path : f); }).join('<br>') +
            ((g.files || []).length > 3 ? '<br><span class="muted">… 共 ' + (g.files || []).length + '</span>' : '') + '</td>';
          tbl.appendChild(tr);
        });
        resultBox.appendChild(tbl);
      }).catch(function (e) {
        scanBtn.disabled = false;
        resultBox.innerHTML = '';
        resultBox.appendChild(el('div', 'notice', '扫描失败：' + esc(e.message)));
        toast(e.message, 'err');
      });
    };

    hardBtn.onclick = function () {
      if (!dedupGroups) { toast('先运行扫描', 'err'); return; }
      var saveBytes = dedupGroups.reduce(function (a, g) { return a + (g.size || 0) * Math.max(0, (g.files || []).length - 1); }, 0);
      var rangeTxt = S.lastScanRoots.length ? S.lastScanRoots.join('、') : '最近一次报告扫描范围';
      confirmModal('硬链接合并（真实执行，非预览）', '<p>范围：<b>' + esc(rangeTxt) + '</b></p>' +
        '<p>保留每组 1 个原件，其余转为硬链接（同卷内），可回滚。释放约 ' + fmtBytes(saveBytes) + '。</p>' +
        '<p class="muted">范围为最近一次主页扫描的磁盘；如需限定范围请先回主页选择后再扫描。</p>', t('common.run'), function () {
        hardBtn.disabled = true;
        api('/api/dedup', { roots: S.lastScanRoots.slice(), hardlink: true, dryRun: false }).then(function (j) {
          hardBtn.disabled = false;
          if (j.dryRun) { toast('仅预览：将合并 ' + j.hardlinked + ' 个（未执行）', ''); return; }
          toast('✔ 合并 ' + (j.hardlinked || 0) + ' 个' + (j.failed ? '，失败 ' + j.failed + ' 个' : '') + (j.refused ? '，拒绝 ' + j.refused + ' 个' : ''), (j.failed || j.refused) ? 'err' : 'ok');
        }).catch(function (e) { hardBtn.disabled = false; toast('✗ ' + e.message, 'err'); });
      });
    };

    rbBtn.onclick = function () {
      confirmModal('回滚硬链接', '<p>将已合并的硬链接恢复为独立副本。</p>', t('common.rollback'), function () {
        rbBtn.disabled = true;
        api('/api/dedup', { rollback: true }).then(function (j) {
          rbBtn.disabled = false;
          toast('✔ 已还原 ' + (j.restored || 0) + ' 个' + (j.failed ? '，失败 ' + j.failed + ' 个' : ''), j.failed ? 'err' : 'ok');
        }).catch(function (e) { rbBtn.disabled = false; toast('✗ ' + e.message, 'err'); });
      });
    };
  }

  DC.views.dedup = renderDedup;
})();
