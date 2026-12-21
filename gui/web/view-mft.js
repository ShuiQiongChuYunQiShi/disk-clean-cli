'use strict';
/* disk-clean GUI frontend: ADVANCED → MFT fast scan. */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast;
  var S = DC.state;
  DC.views = DC.views || {};

  function renderMft() {
    var box = $('tab-mft');
    box.innerHTML = '';
    var row = el('div', 'row gap');
    var driveSel = el('select', 'input');
    var goBtn = el('button', 'btn primary', 'MFT 快速扫描');
    row.appendChild(driveSel); row.appendChild(goBtn);
    box.appendChild(row);
    var fillDrives = function (list) {
      driveSel.innerHTML = '';
      (list.length ? list : ['C:']).forEach(function (d) {
        var drive = typeof d === 'string' ? d : d.drive;
        var o = el('option', null, drive);
        o.value = drive;
        driveSel.appendChild(o);
      });
    };
    if (S.lastDrives.length) fillDrives(S.lastDrives);
    else api('/api/drives').then(function (j) { S.lastDrives = j.drives || []; fillDrives(S.lastDrives); }).catch(function () { fillDrives(['C:']); });

    goBtn.onclick = function () {
      if (goBtn.disabled) return;
      goBtn.disabled = true;
      var loading = el('div', 'notice', 'MFT 直读扫描中（需管理员，约 8 倍速，秒级）…');
      box.appendChild(loading);
      api('/api/mftscan', { drive: driveSel.value }).then(function (j) {
        goBtn.disabled = false;
        box.innerHTML = '';
        box.appendChild(row);
        var s = j.summary || {};
        box.appendChild(el('div', 'stat-card', '<div class="stat-num">' + fmtBytes(s.totalBytes) + '</div><div class="stat-label">' + esc(driveSel.value) + ' 总大小 · ' + (s.totalFiles || 0) + ' 文件</div>'));
        var tbl = el('table');
        tbl.innerHTML = '<tr><th>分类</th><th>大小</th><th>文件数</th></tr>';
        (j.category || []).slice(0, 12).forEach(function (c) {
          var tr = el('tr');
          tr.innerHTML = '<td>' + esc(c.label) + '</td><td>' + fmtBytes(c.bytes) + '</td><td>' + (c.count || 0) + '</td>';
          tbl.appendChild(tr);
        });
        box.appendChild(tbl);
        var top = el('table');
        top.innerHTML = '<tr><th>最大目录</th><th>大小</th><th>文件</th></tr>';
        (j.topDirs || []).slice(0, 15).forEach(function (d2) {
          var tr = el('tr');
          tr.innerHTML = '<td>' + esc(d2.path) + '</td><td>' + fmtBytes(d2.bytes) + '</td><td>' + (d2.files || 0) + '</td>';
          top.appendChild(tr);
        });
        box.appendChild(top);
      }).catch(function (e) {
        goBtn.disabled = false;
        if (loading && loading.parentNode) loading.remove();
        box.appendChild(el('div', 'notice', 'MFT 扫描失败：' + esc(e.message)));
        toast(e.message, 'err');
      });
    };
  }

  DC.views.mft = renderMft;
})();
