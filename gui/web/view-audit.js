'use strict';
/* disk-clean GUI frontend: ADVANCED → audit log. */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast;
  DC.views = DC.views || {};

  function renderAudit() {
    var box = $('tab-audit');
    box.innerHTML = '<div class="notice">读取审计日志…</div>';
    api('/api/audit').then(function (j) {
      box.innerHTML = '';
      var entries = j.entries || [];
      if (entries.length === 0) { box.appendChild(el('div', 'notice', '（暂无审计记录）')); return; }
      var tbl = el('table');
      tbl.innerHTML = '<tr><th>时间</th><th>类型</th><th>动作</th><th>结果</th><th>路径</th></tr>';
      entries.slice().reverse().slice(0, 100).forEach(function (e) {
        var tr = el('tr');
        var t = (e.ts || '').replace('T', ' ').slice(0, 19);
        var result = e.result === 'ok' ? '<span style="color:var(--ok)">ok</span>' : '<span style="color:var(--danger)">' + esc(e.result || '') + '</span>';
        tr.innerHTML = '<td>' + esc(t) + '</td><td>' + esc(e.type || '') + '</td><td>' + esc(e.action || '') + '</td><td>' + result + '</td><td>' + esc((e.paths || []).slice(0, 3).join('<br>')) + (e.freedBytes ? ' <span class="muted">+ ' + fmtBytes(e.freedBytes) + '</span>' : '') + '</td>';
        tbl.appendChild(tr);
      });
      box.appendChild(tbl);
    }).catch(function (e) { box.innerHTML = ''; toast(e.message, 'err'); });
  }

  DC.views.audit = renderAudit;
})();
