'use strict';
/* disk-clean GUI frontend: ADVANCED → health (SMART / SSD), uses UIKit when present. */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast, t = DC.t;
  DC.views = DC.views || {};

  var GRADE_RANK = { '健康': 0, '注意': 1, '警告': 2, '危险': 3 };
  function gaugeHtml(label, value, max, text, color) {
    // Delegates to UIKit for reuse; fallback to local impl
    if (typeof UIKit !== 'undefined' && UIKit.gaugeHtml) return UIKit.gaugeHtml(label, value, max, text, color);
    var ratio = max > 0 ? Math.min(1, (value || 0) / max) : 0;
    return '<div class="gauge"><div class="gauge-l"><span>' + esc(label) + '</span><span>' + esc(text) + '</span></div>' +
      '<div class="gauge-b"><div style="width:' + Math.max(2, Math.round(ratio * 100)) + '%;background:' + (color || 'var(--accent,#4d9fff)') + '"></div></div></div>';
  }
  function renderHealth(force) {
    var box = $('tab-health');
    box.innerHTML = '<div class="notice">读取磁盘健康数据…</div>';
    api('/api/health-check' + (force ? '?force=1' : '')).then(function (j) {
      box.innerHTML = '';
      // Back to report
      var nav = el('div', 'row gap');
      var backBtn = el('button', 'btn small', '← ' + t('rep.tabOverview'));
      backBtn.onclick = function(){ DC.switchView('home'); DC.home.switchReportTab('overview'); };
      nav.appendChild(backBtn);
      var refreshBtn = el('button', 'btn small', t('rep.refresh'));
      refreshBtn.onclick = function () { renderHealth(true); };
      nav.appendChild(refreshBtn);
      box.appendChild(nav);
      var disks = j.disks || [];
      if (!disks.length) { box.appendChild(el('div', 'notice', '（无磁盘健康数据）')); return; }
      // Use UIKit for banner if available
      if (typeof UIKit !== 'undefined' && UIKit.healthBanner) {
        box.appendChild(UIKit.healthBanner(disks, t));
      } else {
        var worst = null;
        disks.forEach(function (d) { if (!worst || (GRADE_RANK[d.grade] || 0) > (GRADE_RANK[worst.grade] || 0)) worst = d; });
        var cnt = { ok: disks.filter(function (d) { return d.grade === '健康'; }).length, warn: disks.filter(function (d) { return d.grade === '注意' || d.grade === '警告'; }).length, danger: disks.filter(function (d) { return d.grade === '危险'; }).length };
        var banner = el('div', 'card health-banner');
        banner.innerHTML = '<span class="health-grade ' + (worst.grade === '健康' ? 'grade-ok' : worst.grade === '注意' ? 'grade-note' : worst.grade === '警告' ? 'grade-warn' : 'grade-danger') + '">' + esc(worst.grade) + '</span>' +
          '<b>' + esc(t('rep.healthOverall')) + '：' + esc(worst.grade) + '</b>' +
          (worst.issues && worst.issues.length ? '<span class="muted"> — ' + esc(worst.issues[0]) + '</span>' : '') +
          '<span class="chip">✅ ' + cnt.ok + '</span>' +
          (cnt.warn ? '<span class="chip" style="color:var(--warn,#f4b740)">⚠ ' + cnt.warn + '</span>' : '') +
          (cnt.danger ? '<span class="chip" style="color:var(--danger,#ef5350)">⛔ ' + cnt.danger + '</span>' : '');
        box.appendChild(banner);
      }

      var trend = j.trend || {};
      disks.forEach(function (d) {
        var card;
        var tr = trend[d.serial || d.name] || null;
        if (typeof UIKit !== 'undefined' && UIKit.healthCard) {
          card = UIKit.healthCard(d, t, tr);
        } else {
        var gradeClass = d.grade === '健康' ? 'grade-ok' : d.grade === '注意' ? 'grade-note' : d.grade === '警告' ? 'grade-warn' : 'grade-danger';
        var chips = [d.media, d.bus, d.size ? fmtBytes(d.size) : null, d.firmware ? '固件 ' + d.firmware : null].filter(Boolean)
          .map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('');
        var gauges =
          gaugeHtml(t('health.temp'), d.temp, 80, d.temp != null ? d.temp + ' °C' : '—', d.temp > 55 ? '#ef5350' : d.temp > 45 ? '#f4b740' : '#3ddc84') +
          gaugeHtml(t('health.wear'), d.wear, 100, d.wear != null ? d.wear + ' %' : '—', d.wear > 80 ? '#ef5350' : d.wear > 60 ? '#f4b740' : '#3ddc84') +
          gaugeHtml(t('health.poh'), d.poh, 60000, d.poh != null ? Number(d.poh).toLocaleString() + ' h' : '—') +
          gaugeHtml(t('health.powerCycle'), d.powerCycle, 50000, d.powerCycle != null ? Number(d.powerCycle).toLocaleString() : '—') +
          gaugeHtml(t('health.startStop'), d.startStop, 100000, d.startStop != null ? Number(d.startStop).toLocaleString() : '—') +
          gaugeHtml(t('health.loadUnload'), d.loadUnload, 600000, d.loadUnload != null ? Number(d.loadUnload).toLocaleString() : '—');
        var errLine = '读纠错 ' + fmtNum(d.readErrCorr) + ' · 读不可纠 ' + fmtNum(d.readErrUncorr) +
          ' · 写纠错 ' + fmtNum(d.writeErrCorr) + ' · 写不可纠 ' + fmtNum(d.writeErrUncorr) +
          (d.serial ? ' · S/N ' + esc(String(d.serial).slice(0, 10)) : '');
        var volHtml = '';
        if (d.volumes && d.volumes.length) {
          volHtml = '<div class="muted" style="margin-top:6px">' + esc(t('rep.volTitle')) + '</div><table>';
          d.volumes.forEach(function (v) {
            var usedPct = v.size && v.free != null && v.size > 0 ? Math.round(100 * (v.size - v.free) / v.size) : null;
            volHtml += '<tr><td>' + esc(v.letter ? v.letter + ':' : '(无盘符)') + '</td><td>' + esc(v.fs || '—') + '</td><td>' +
              (v.size ? fmtBytes(v.size) : '—') + '</td><td>' + (usedPct != null ? usedPct + '% 已用 · 余 ' + fmtBytes(v.free) : '—') + '</td></tr>';
          });
          volHtml += '</table>';
        }
        card = el('div', 'health-card');
        card.innerHTML = '<div class="health-grade ' + gradeClass + '">' + esc(d.grade || '?') + '</div>' +
          '<div class="grow"><div><b>' + esc(d.name) + '</b> ' + chips + '</div>' +
          (d.op && d.op !== 'OK' ? '<div class="issue">运行状态异常：' + esc(d.op) + '</div>' : '') +
          (d.issues && d.issues.length ? '<div class="issue">⚠ ' + d.issues.map(esc).join('；') + '</div>' : '') +
          '<div class="gauges">' + gauges + '</div>' +
          '<div class="muted">' + errLine + '</div>' + volHtml + '</div>';
        }
        box.appendChild(card);
      });
    }).catch(function (e) {
      box.innerHTML = '';
      box.appendChild(el('div', 'notice', '健康检查失败：' + esc(e.message) + '（需要管理员权限）'));
      var rb = el('button', 'btn small', t('common.retry'));
      rb.onclick = function () { renderHealth(true); };
      box.appendChild(rb);
      toast(e.message, 'err');
    });
  }
  function fmtNum(n) { return typeof n === 'number' ? Number(n).toLocaleString() : '—'; }

  DC.views.health = renderHealth;
})();
