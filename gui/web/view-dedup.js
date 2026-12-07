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

    scanBtn.onclick = function () {
      box.appendChild(el('div', 'notice', '全盘哈希扫描（排除系统/程序目录，可能耗时）…'));
      // 复用最近一次主页扫描的范围；未扫过则交给服务端明确报错提示
      var roots = S.lastScanRoots.length ? S.lastScanRoots.slice() : undefined;
      api('/api/dedup', { roots: roots, hardlink: false }).then(function (j) {
        dedupGroups = j.groups || [];
        box.innerHTML = '';
        box.appendChild(row);
        if (dedupGroups.length === 0) { box.appendChild(el('div', 'notice', '（未发现重复文件）')); return; }
        var save = dedupGroups.reduce(function (a, g) { return a + (g.size || 0) * Math.max(0, (g.files || []).length - 1); }, 0);
        box.appendChild(el('div', 'stat-card', '<div class="stat-num">' + fmtBytes(save) + '</div><div class="stat-label">可释放</div>'));
        var tbl = el('table');
        tbl.innerHTML = '<tr><th>大小</th><th>文件数</th><th>文件（前3）</th></tr>';
        dedupGroups.slice(0, 50).forEach(function (g) {
          var tr = el('tr');
          tr.innerHTML = '<td>' + fmtBytes(g.size) + '</td><td>' + (g.files || []).length + '</td><td>' +
            (g.files || []).slice(0, 3).map(esc).join('<br>') +
            ((g.files || []).length > 3 ? '<br><span class="muted">… 共 ' + (g.files || []).length + '</span>' : '') + '</td>';
          tbl.appendChild(tr);
        });
        box.appendChild(tbl);
      }).catch(function (e) { toast(e.message, 'err'); });
    };

    hardBtn.onclick = function () {
      if (!dedupGroups) { toast('先运行扫描', 'err'); return; }
      var saveBytes = dedupGroups.reduce(function (a, g) { return a + (g.size || 0) * Math.max(0, (g.files || []).length - 1); }, 0);
      var rangeTxt = S.lastScanRoots.length ? S.lastScanRoots.join('、') : '（未知，请先回主页扫描）';
      confirmModal('硬链接合并（真实执行，非预览）', '<p>范围：<b>' + esc(rangeTxt) + '</b></p>' +
        '<p>保留每组 1 个原件，其余转为硬链接（同卷内），可回滚。释放约 ' + fmtBytes(saveBytes) + '。</p>' +
        '<p class="muted">范围为最近一次主页扫描的磁盘；如需限定范围请先回主页选择后再扫描。</p>', t('common.run'), function () {
        api('/api/dedup', { roots: S.lastScanRoots.slice(), hardlink: true, dryRun: false }).then(function (j) {
          toast('✔ 合并 ' + j.hardlinked + ' 个，失败 ' + (j.failed || 0) + (j.dryRun ? '（预览）' : ''), 'ok');
        }).catch(function (e) { toast('✗ ' + e.message, 'err'); });
      });
    };

    rbBtn.onclick = function () {
      confirmModal('回滚硬链接', '<p>将已合并的硬链接恢复为独立副本。</p>', t('common.rollback'), function () {
        api('/api/dedup', { rollback: true }).then(function (j) {
          toast('✔ 已还原 ' + (j.restored || 0) + ' 个', 'ok');
        }).catch(function (e) { toast('✗ ' + e.message, 'err'); });
      });
    };
  }

  DC.views.dedup = renderDedup;
})();
