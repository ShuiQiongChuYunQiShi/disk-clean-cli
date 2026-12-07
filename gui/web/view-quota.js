'use strict';
/* disk-clean GUI frontend: ADVANCED → quota (per-user usage via MFT). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast;
  var S = DC.state;
  DC.views = DC.views || {};

  function renderQuota() {
    var box = $('tab-quota');
    box.innerHTML = '<div class="notice">读取配额数据（MFT 直读，需管理员）…</div>';
    var drive = S.selectedDrives.length ? S.selectedDrives[0] : (S.lastDrives.length ? S.lastDrives[0].drive : 'C:');
    api('/api/quota', { drive: drive }).then(function (j) {
      box.innerHTML = '';
      var total = j.users.reduce(function (s, u) { return s + u.bytes; }, 0) + (j.systemBytes || 0);
      box.appendChild(el('div', 'muted', '卷总量 ' + fmtBytes(total) + ' · 系统/其他 ' + fmtBytes(j.systemBytes) + ' · MFT 记录 ' + (j.mftRecords || 0)));
      (j.users || []).forEach(function (u) {
        var card = el('div', 'card');
        var pct = total > 0 ? ((u.bytes / total) * 100).toFixed(1) : '0.0';
        card.innerHTML = '<div class="card-title">' + esc(u.name) + ' <span class="muted">' + fmtBytes(u.bytes) + ' (' + pct + '%)</span></div>';
        var tbl = el('table');
        (u.subdirs || []).forEach(function (sd) {
          var tr = el('tr');
          tr.innerHTML = '<td>' + esc(sd.name) + '</td><td class="bar-cell"><div class="bar"><div style="width:' + Math.min(100, total > 0 ? (sd.bytes / total) * 100 : 0) + '%"></div></div></td><td>' + fmtBytes(sd.bytes) + '</td>';
          tbl.appendChild(tr);
        });
        card.appendChild(tbl);
        box.appendChild(card);
      });
    }).catch(function (e) { box.innerHTML = ''; toast(e.message, 'err'); });
  }

  DC.views.quota = renderQuota;
})();
