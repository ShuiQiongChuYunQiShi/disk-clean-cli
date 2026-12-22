'use strict';
/* disk-clean GUI frontend: ADVANCED → similar images (read-only perceptual hash). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes, fmtDur = DC.fmtDur;
  var api = DC.api, toast = DC.toast, t = DC.t;
  var S = DC.state;
  DC.views = DC.views || {};

  var lastResult = null;
  var lastParams = null;

  function statCard(num, label) {
    return '<div class="stat-card"><div class="stat-num">' + esc(num) + '</div><div class="stat-label">' + esc(label) + '</div></div>';
  }

  function renderResult(out, j) {
    out.innerHTML = '';
    var stats = el('div', 'row gap wrap');
    stats.innerHTML =
      statCard(j.scanned || 0, t('similar.scanned')) +
      statCard(j.groupCount || 0, t('similar.groups')) +
      statCard(j.redundantFiles || 0, t('similar.redundant')) +
      statCard(j.threshold, t('similar.thresholdUsed')) +
      statCard(fmtDur(j.elapsedMs), t('similar.elapsed'));
    out.appendChild(stats);
    if (j.roots && j.roots.length) out.appendChild(el('div', 'muted', esc(t('similar.rootsUsed') + j.roots.join('、'))));
    if (j.truncated) out.appendChild(el('div', 'notice', esc(t('similar.truncated'))));
    if (j.groupsTruncated) {
      out.appendChild(el('div', 'notice', esc(t('similar.groupsTruncated', { n: (j.groups || []).length }))));
    }
    var sk = j.skipped || {};
    var skipParts = Object.keys(sk).filter(function (k) { return k !== 'notImage' && sk[k] > 0; })
      .map(function (k) { return k + ': ' + sk[k]; });
    if (skipParts.length) out.appendChild(el('div', 'muted', esc(t('similar.skipped') + skipParts.join(' · '))));
    if (!j.groups || j.groups.length === 0) {
      out.appendChild(el('div', 'notice', esc(t('similar.empty'))));
      return;
    }
    j.groups.forEach(function (g) {
      var card = el('div', 'card');
      var title = (g.count || (g.files || []).length) + ' ' + t('similar.groups') +
        (g.totalBytes ? ' · ' + fmtBytes(g.totalBytes) : '');
      card.appendChild(el('div', 'card-title', esc(title)));
      var list = el('div', 'item-list mono-list');
      (g.files || []).forEach(function (f) {
        var meta = (f.width && f.height ? f.width + '×' + f.height + ' · ' : '') +
          (f.bytes !== undefined ? fmtBytes(f.bytes) : '');
        list.appendChild(el('div', 'item-line',
          '<span class="item-path">' + esc(f.path) + '</span>' +
          '<span class="item-bytes">' + esc(meta) + '</span>'));
      });
      card.appendChild(list);
      out.appendChild(card);
    });
  }

  function render() {
    var box = $('tab-similar');
    if (!box) return;
    box.innerHTML = '';
    box.appendChild(el('div', 'notice', esc(t('similar.readOnly'))));

    var row = el('div', 'row gap wrap');
    var rootsIn = el('input', 'input grow');
    rootsIn.dataset.role = 'similar-roots';
    rootsIn.placeholder = t('similar.rootsPh');
    rootsIn.setAttribute('aria-label', t('similar.rootsLabel'));
    rootsIn.value = lastParams ? (lastParams.rootsText || '') : (S.lastScanRoots || []).join(';');
    var thLabel = el('label', 'muted', esc(t('similar.threshold')));
    var thIn = el('input', 'input');
    thIn.dataset.role = 'similar-threshold';
    thIn.type = 'number';
    thIn.min = '0';
    thIn.max = '7';
    thIn.step = '1';
    thIn.style.maxWidth = '110px';
    thIn.value = String(lastParams ? lastParams.threshold : 5);
    thIn.setAttribute('aria-label', t('similar.threshold'));
    var btn = el('button', 'btn primary', esc(t('similar.run')));
    btn.dataset.action = 'similar-run';
    row.appendChild(rootsIn);
    row.appendChild(thLabel);
    row.appendChild(thIn);
    row.appendChild(btn);
    box.appendChild(row);

    var out = el('div');
    box.appendChild(out);
    if (lastResult) renderResult(out, lastResult);

    btn.onclick = function () {
      if (btn.disabled) return;
      var roots = rootsIn.value.split(';').map(function (s) { return s.trim(); }).filter(Boolean);
      var th = parseInt(thIn.value, 10);
      if (!Number.isFinite(th)) th = 5;
      th = Math.max(0, Math.min(7, th));
      thIn.value = String(th);
      btn.disabled = true;
      out.innerHTML = '';
      var running = el('div', 'notice', esc(t('similar.running')));
      running.setAttribute('role', 'status');
      out.appendChild(running);
      api('/api/similar', { roots: roots, threshold: th }).then(function (j) {
        lastResult = j;
        lastParams = { rootsText: roots.join(';'), threshold: th };
        btn.disabled = false;
        renderResult(out, j);
      }).catch(function (e) {
        btn.disabled = false;
        out.innerHTML = '';
        var errBox = el('div', 'notice');
        errBox.setAttribute('role', 'alert');
        errBox.style.color = 'var(--danger)';
        errBox.textContent = t('similar.failed', { msg: e.message });
        out.appendChild(errBox);
        toast(e.message, 'err');
      });
    };
  }

  DC.views.similar = render;
})();
