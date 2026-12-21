'use strict';
/* ui-kit.js - Shared DOM builders for desktop GUI (home report tabs + advanced tabs) */
(function(global){
  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
    });
  }
  function fmtBytes(n) {
    if (n === null || n === undefined || n < 0) return '-';
    var u = ['B','KB','MB','GB','TB'];
    var v = n, k = 0;
    while (v >= 1024 && k < u.length - 1) { v /= 1024; k++; }
    return v.toFixed(v >= 100 ? 0 : 1) + ' ' + u[k];
  }
  function gaugeHtml(label, value, max, text, color) {
    var ratio = max > 0 ? Math.min(1, (value || 0) / max) : 0;
    return '<div class="gauge"><div class="gauge-l"><span>' + esc(label) + '</span><span>' + esc(text) + '</span></div>' +
      '<div class="gauge-b"><div style="width:' + Math.max(2, Math.round(ratio * 100)) + '%;background:' + (color || 'var(--accent2,#4d9fff)') + '"></div></div></div>';
  }
  function fmtNum(n) { return typeof n === 'number' ? Number(n).toLocaleString() : '-'; }

  // 稳定等级码优先（lib/health.js 的 gradeCode）；旧数据无 gradeCode 时按 ASCII 兼容值推断。
  function gradeCode(d) {
    if (d && d.gradeCode && /^(healthy|notice|warning|danger)$/.test(d.gradeCode)) return d.gradeCode;
    var g = String(d && d.grade || '').toLowerCase();
    if (g === 'healthy') return 'healthy';
    if (g === 'notice') return 'notice';
    if (g === 'warning') return 'warning';
    if (g === 'danger' || g === 'unhealthy') return 'danger';
    return 'notice';
  }
  function gradeClass(code) {
    return code === 'healthy' ? 'grade-ok' : code === 'notice' ? 'grade-note' : code === 'warning' ? 'grade-warn' : 'grade-danger';
  }
  function gradeLabel(code, tr) {
    if (code === 'healthy') return tr('health.grade.healthy');
    if (code === 'notice') return tr('health.grade.notice');
    if (code === 'warning') return tr('health.grade.warning');
    return tr('health.grade.danger');
  }
  var GRADE_RANK = { healthy: 0, notice: 1, warning: 2, danger: 3 };

  // Card with title + badge + body + optional action button
  function card(title, badgeText, bodyHtml, actionLabel, actionClass) {
    var root = el('div', 'card');
    var head = el('div', 'row gap');
    head.innerHTML = '<span class="card-title">' + esc(title) + '</span>' + (badgeText ? '<span class="sugg-badge">' + esc(badgeText) + '</span>' : '');
    if (actionLabel) {
      var btn = el('button', 'btn small ' + (actionClass || 'primary'), esc(actionLabel));
      head.appendChild(btn);
      root._actionBtn = btn;
    }
    root.appendChild(head);
    if (bodyHtml) {
      var body = el('div', 'card-body');
      body.innerHTML = bodyHtml;
      root.appendChild(body);
      root._body = body;
    }
    return root;
  }

  // Item list (collapsible)
  function itemList(paths, limit) {
    limit = limit || 8;
    var wrap = el('div', 'item-list collist');
    paths.slice(0, limit).forEach(function(p){
      wrap.appendChild(el('div', 'item-line', '<span class="item-path">' + esc(p) + '</span>'));
    });
    if (paths.length > limit) wrap.appendChild(el('div', 'muted', '... ' + paths.length));
    return wrap;
  }

  // Health card for a single disk (d may have trend array passed as 3rd arg)
  function healthCard(d, t, trendArr) {
    var tr = t || function(k){ return k; };
    var code = gradeCode(d);
    var chips = [d.media, d.bus, d.size ? fmtBytes(d.size) : null, d.firmware ? tr('health.fw', { v: d.firmware }) : null].filter(Boolean)
      .map(function(c){ return '<span class="chip">' + esc(c) + '</span>'; }).join('');
    var gauges =
      gaugeHtml(tr('health.temp'), d.temp, 80, d.temp != null ? d.temp + ' C' : '-', d.temp > 55 ? '#ef5350' : d.temp > 45 ? '#f4b740' : '#3ddc84') +
      gaugeHtml(tr('health.wear'), d.wear, 100, d.wear != null ? d.wear + ' %' : '-', d.wear > 80 ? '#ef5350' : d.wear > 60 ? '#f4b740' : '#3ddc84') +
      gaugeHtml(tr('health.poh'), d.poh, 60000, d.poh != null ? Number(d.poh).toLocaleString() + ' h' : '-') +
      gaugeHtml(tr('health.powerCycle'), d.powerCycle, 50000, d.powerCycle != null ? Number(d.powerCycle).toLocaleString() : '-') +
      gaugeHtml(tr('health.startStop'), d.startStop, 100000, d.startStop != null ? Number(d.startStop).toLocaleString() : '-') +
      gaugeHtml(tr('health.loadUnload'), d.loadUnload, 600000, d.loadUnload != null ? Number(d.loadUnload).toLocaleString() : '-');
    var errLine = esc(tr('health.readCorr')) + ' ' + fmtNum(d.readErrCorr) + ' / ' + esc(tr('health.readUncorr')) + ' ' + fmtNum(d.readErrUncorr) +
      '  ' + esc(tr('health.writeCorr')) + ' ' + fmtNum(d.writeErrCorr) + ' / ' + esc(tr('health.writeUncorr')) + ' ' + fmtNum(d.writeErrUncorr) +
      (d.serial ? '  S/N ' + esc(String(d.serial).slice(0,10)) : '');
    var volHtml = '';
    if (d.volumes && d.volumes.length) {
      volHtml = '<div class="muted" style="margin-top:6px">' + esc(tr('rep.volTitle')) + '</div><table>';
      d.volumes.forEach(function(v){
        var pct = v.size && v.free != null && v.size > 0 ? Math.round(100 * (v.size - v.free) / v.size) : null;
        volHtml += '<tr><td>' + esc(v.letter ? v.letter + ':' : tr('health.noLetter')) + '</td><td>' + esc(v.fs || '-') + '</td><td>' + (v.size ? fmtBytes(v.size) : '-') + '</td><td>' + (pct != null ? esc(tr('health.usedFree', { pct: pct, free: fmtBytes(v.free) })) : '-') + '</td></tr>';
      });
      volHtml += '</table>';
    }
    var trendHtml = '';
    if (trendArr && trendArr.length >= 2) {
      var temps = trendArr.map(function(x){ return x.temp; });
      var wears = trendArr.map(function(x){ return x.wear; });
      var errs = trendArr.map(function(x){ return (x.readErrUncorr||0)+(x.writeErrUncorr||0); });
      trendHtml = '<div class="muted" style="margin-top:8px">' + esc(tr('health.trendTitle', { n: trendArr.length })) + ' ' +
        esc(tr('health.trendTemp')) + ' ' + sparkline(temps, '#ef5350') + ' ' +
        esc(tr('health.trendWear')) + ' ' + sparkline(wears, '#f4b740') + ' ' +
        esc(tr('health.trendErr')) + ' ' + sparkline(errs, '#ab7bff') + '</div>';
    }
    var cardEl = el('div', 'health-card');
    cardEl.innerHTML = '<div class="health-grade ' + gradeClass(code) + '">' + esc(gradeLabel(code, tr)) + '</div>' +
      '<div class="grow"><div><b>' + esc(d.name) + '</b> ' + chips + '</div>' +
      (d.op && d.op !== 'OK' ? '<div class="issue">' + esc(tr('health.statusLabel', { status: d.op })) + '</div>' : '') +
      (d.issues && d.issues.length ? '<div class="issue">! ' + d.issues.map(esc).join('; ') + '</div>' : '') +
      '<div class="gauges">' + gauges + '</div>' +
      trendHtml +
      '<div class="muted">' + errLine + '</div>' + volHtml + '</div>';
    return cardEl;
  }

  function sparkline(values, color) {
    if (!values || values.length < 2) return '<span class="muted" style="font-size:11px">-</span>';
    var w = 80, h = 24, pad = 2;
    var nums = values.filter(function(v){ return typeof v === 'number'; });
    if (nums.length < 2) return '<span class="muted" style="font-size:11px">-</span>';
    var min = Math.min.apply(null, nums), max = Math.max.apply(null, nums);
    if (min === max) { min -= 1; max += 1; }
    var pts = values.map(function(v, i){
      if (typeof v !== 'number') return null;
      var x = pad + (i / (values.length - 1)) * (w - pad*2);
      var y = h - pad - ((v - min) / (max - min)) * (h - pad*2);
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).filter(Boolean).join(' ');
    return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" style="vertical-align:middle"><polyline fill="none" stroke="' + (color||'#4d9fff') + '" stroke-width="1.5" points="' + pts + '"/></svg>';
  }

  // Overall health banner
  function healthBanner(disks, t) {
    var tr = t || function(k){ return k; };
    if (!disks || !disks.length) return el('div', 'notice', tr('health.noData'));
    var worst = null;
    disks.forEach(function(d){ if (!worst || (GRADE_RANK[gradeCode(d)] || 0) > (GRADE_RANK[gradeCode(worst)] || 0)) worst = d; });
    var cnt = {
      ok: disks.filter(function(d){ return gradeCode(d) === 'healthy'; }).length,
      warn: disks.filter(function(d){ var c = gradeCode(d); return c === 'notice' || c === 'warning'; }).length,
      danger: disks.filter(function(d){ return gradeCode(d) === 'danger'; }).length
    };
    var worstCode = gradeCode(worst);
    var banner = el('div', 'card health-banner');
    banner.innerHTML = '<span class="health-grade ' + gradeClass(worstCode) + '">' + esc(gradeLabel(worstCode, tr)) + '</span>' +
      '<b>' + esc(tr('rep.healthOverall')) + ': ' + esc(gradeLabel(worstCode, tr)) + '</b>' +
      (worst.issues && worst.issues.length ? '<span class="muted"> - ' + esc(worst.issues[0]) + '</span>' : '') +
      '<span class="chip">OK ' + cnt.ok + '</span>' +
      (cnt.warn ? '<span class="chip" style="color:var(--warn)">! ' + cnt.warn + '</span>' : '') +
      (cnt.danger ? '<span class="chip" style="color:var(--danger)">!! ' + cnt.danger + '</span>' : '');
    return banner;
  }

  global.UIKit = {
    el: el,
    esc: esc,
    fmtBytes: fmtBytes,
    fmtNum: fmtNum,
    gaugeHtml: gaugeHtml,
    sparkline: sparkline,
    card: card,
    itemList: itemList,
    gradeCode: gradeCode,
    healthCard: healthCard,
    healthBanner: healthBanner
  };
})(window);
