'use strict';
/* disk-clean GUI frontend: ADVANCED → audit log. */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast, t = DC.t;
  DC.views = DC.views || {};

  function renderAudit() {
    var box = $('tab-audit');
    box.innerHTML = '';
    var loading = el('div', 'notice', t('audit.loading'));
    loading.setAttribute('role', 'status');
    box.appendChild(loading);
    api('/api/audit').then(function (j) {
      box.innerHTML = '';
      var entries = j.entries || [];
      if (entries.length === 0) { box.appendChild(el('div', 'notice', t('audit.empty'))); return; }
      if (entries.length > 100) box.appendChild(el('div', 'notice', t('audit.truncated', { shown: 100, total: entries.length })));
      var tbl = el('table');
      tbl.innerHTML = '<tr><th>' + esc(t('audit.colTime')) + '</th><th>' + esc(t('audit.colType')) + '</th><th>' + esc(t('audit.colAction')) +
        '</th><th>' + esc(t('audit.colResult')) + '</th><th>' + esc(t('audit.colPaths')) + '</th></tr>';
      entries.slice().reverse().slice(0, 100).forEach(function (e) {
        var tr = el('tr');
        var ts = (e.ts || '').replace('T', ' ').slice(0, 19);
        var result = e.result === 'ok' ? '<span style="color:var(--ok)">ok</span>' : '<span style="color:var(--danger)">' + esc(e.result || '') + '</span>';
        tr.innerHTML = '<td>' + esc(ts) + '</td><td>' + esc(e.type || '') + '</td><td>' + esc(e.action || '') + '</td><td>' + result + '</td><td>' + esc((e.paths || []).slice(0, 3).join('<br>')) + (e.freedBytes ? ' <span class="muted">+ ' + fmtBytes(e.freedBytes) + '</span>' : '') + '</td>';
        tbl.appendChild(tr);
      });
      box.appendChild(tbl);
    }).catch(function (e) {
      box.innerHTML = '';
      var errBox = el('div', 'notice');
      errBox.setAttribute('role', 'alert');
      errBox.textContent = t('audit.loadFailed', { msg: e.message });
      var retry = el('button', 'btn small', t('common.retry'));
      retry.onclick = renderAudit;
      box.appendChild(errBox);
      box.appendChild(retry);
      toast(e.message, 'err');
    });
  }

  DC.views.audit = renderAudit;
})();
