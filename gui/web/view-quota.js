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
    box.innerHTML = '';
    var row = el('div', 'row gap');
    var driveSel = el('select', 'input');
    var goBtn = el('button', 'btn primary', '分析配额');
    row.appendChild(driveSel); row.appendChild(goBtn);
    box.appendChild(row);
    var out = el('div', '');
    box.appendChild(out);
    function fillDrives(list) {
      driveSel.innerHTML = '';
      (list.length ? list : [{ drive: 'C:' }]).forEach(function (d) {
        var drive = typeof d === 'string' ? d : d.drive;
        var o = el('option', null, esc(drive));
        o.value = drive;
        driveSel.appendChild(o);
      });
      var want = S.selectedDrives.length ? S.selectedDrives[0] : (S.lastDrives.length ? S.lastDrives[0].drive : 'C:');
      if (Array.from(driveSel.options).some(function (o) { return o.value === want; })) driveSel.value = want;
    }
    function analyze() {
      var drive = driveSel.value || 'C:';
      goBtn.disabled = true;
      out.innerHTML = '';
      out.appendChild(el('div', 'notice', '读取配额数据（' + esc(drive) + '，MFT 直读，需管理员）…'));
      api('/api/quota', { drive: drive }).then(function (j) {
        goBtn.disabled = false;
        out.innerHTML = '';
        var total = j.users.reduce(function (s, u) { return s + u.bytes; }, 0) + (j.systemBytes || 0);
        out.appendChild(el('div', 'muted', esc('卷 ' + (j.drive || drive) + ' · 总量 ' + fmtBytes(total) + ' · 系统/其他 ' + fmtBytes(j.systemBytes) + ' · MFT 记录 ' + (j.mftRecords || 0))));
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
          out.appendChild(card);
        });
      }).catch(function (e) {
        goBtn.disabled = false;
        out.innerHTML = '';
        out.appendChild(el('div', 'notice', '读取失败：' + esc(e.message)));
        toast(e.message, 'err');
      });
    }
    goBtn.onclick = analyze;
    if (S.lastDrives.length) fillDrives(S.lastDrives);
    else api('/api/drives').then(function (j) { S.lastDrives = j.drives || []; fillDrives(S.lastDrives); analyze(); }).catch(function (e) { fillDrives([]); toast(e.message, 'err'); });
    if (S.lastDrives.length) analyze();
  }

  DC.views.quota = renderQuota;
})();
