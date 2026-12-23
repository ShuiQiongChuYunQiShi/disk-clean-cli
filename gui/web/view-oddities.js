'use strict';
/* disk-clean GUI frontend: ADVANCED → odd files (read-only empty/unreadable/broken links). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, t = DC.t;
  var S = DC.state;
  DC.views = DC.views || {};

  function stat(label, num) {
    return '<div class="stat-card"><div class="stat-num">' + (num || 0) + '</div><div class="stat-label">' + esc(label) + '</div></div>';
  }

  function renderResult(out, j) {
    out.innerHTML = '';
    var stats = el('div', 'row gap wrap');
    stats.innerHTML = stat(t('od.emptyFiles'), j.counts && j.counts.emptyFiles) +
      stat(t('od.unreadable'), j.counts && j.counts.unreadable) +
      stat(t('od.brokenLinks'), j.counts && j.counts.brokenLinks);
    out.appendChild(stats);
    out.appendChild(el('div', 'muted', esc(t('od.scannedLine', { files: j.scanned.files, dirs: j.scanned.dirs, links: j.scanned.links }))));
    if (j.roots && j.roots.length) out.appendChild(el('div', 'muted', esc(t('od.rootsUsed', { roots: j.roots.join('、') }))));
    if (j.truncated) out.appendChild(el('div', 'notice', esc(t('od.truncated'))));
    var sections = [
      [t('od.emptyFiles'), j.emptyFiles, function (x) { return esc(x.path) + ' <span class="muted">0 B · ' + esc((x.mtime || '').slice(0, 10)) + '</span>'; }],
      [t('od.unreadable'), j.unreadable, function (x) { return esc(x.path) + ' <span class="muted">' + esc(x.code || '') + ' · ' + fmtBytes(x.size) + '</span>'; }],
      [t('od.brokenLinks'), j.brokenLinks, function (x) { return esc(x.path) + (x.target ? ' <span class="muted">→ ' + esc(x.target) + '</span>' : ''); }],
    ];
    sections.forEach(function (sec) {
      var card = el('div', 'card');
      card.appendChild(el('div', 'card-title', esc(sec[0]) + ' (' + sec[1].length + ')'));
      if (!sec[1].length) { card.appendChild(el('div', 'muted', t('od.none'))); }
      else {
        var ul = el('div', 'item-list mono-list');
        sec[1].forEach(function (x) { ul.appendChild(el('div', 'item-line', sec[2](x))); });
        card.appendChild(ul);
      }
      out.appendChild(card);
    });
    out.appendChild(el('div', 'muted', esc(t('od.note'))));
  }

  function render() {
    var box = $('tab-oddities');
    if (!box) return;
    box.innerHTML = '';
    box.appendChild(el('div', 'notice', esc(t('od.readOnly'))));
    var row = el('div', 'row gap wrap');
    var rootsIn = el('input', 'input grow');
    rootsIn.id = 'odditiesRoots';
    rootsIn.placeholder = t('od.rootsPh');
    rootsIn.setAttribute('aria-label', t('od.rootsLabel'));
    rootsIn.value = (S.lastScanRoots || []).join(';');
    var ageIn = el('input', 'input');
    ageIn.id = 'odditiesMinAge';
    ageIn.type = 'number';
    ageIn.min = '0';
    ageIn.step = '1';
    ageIn.style.maxWidth = '110px';
    ageIn.value = '0';
    ageIn.setAttribute('aria-label', t('od.minAge'));
    var btn = el('button', 'btn primary', t('od.run'));
    btn.dataset.action = 'oddities-run';
    row.appendChild(rootsIn);
    row.appendChild(el('label', 'muted', esc(t('od.minAgeShort'))));
    row.appendChild(ageIn);
    row.appendChild(btn);
    box.appendChild(row);
    var out = el('div');
    out.id = 'odditiesOut';
    box.appendChild(out);

    // 最近报告若带 oddities 摘要（扫描时勾选“顺带检查问题文件”），直接展示。
    // 没有摘要时保持空白，由用户手动运行；不从报告之外重推导。
    api('/api/report').then(function (j) {
      var od = j && j.report && j.report.oddities;
      if (!od || !od.counts) return;
      out.appendChild(el('div', 'muted', esc(t('od.fromReport'))));
      renderResult(out, od);
    }).catch(function () { /* 无报告：保持空白 */ });

    btn.onclick = function () {
      if (btn.disabled) return;
      var roots = rootsIn.value.split(';').map(function (s) { return s.trim(); }).filter(Boolean);
      var minAge = parseInt(ageIn.value, 10);
      if (!Number.isFinite(minAge) || minAge < 0) minAge = 0;
      btn.disabled = true;
      out.innerHTML = '';
      var loading = el('div', 'notice', t('od.running'));
      loading.setAttribute('role', 'status');
      out.appendChild(loading);
      api('/api/oddities', { roots: roots, minAgeDays: minAge }).then(function (j) {
        btn.disabled = false;
        renderResult(out, j);
      }).catch(function (e) {
        btn.disabled = false;
        out.innerHTML = '';
        var err = el('div', 'notice');
        err.setAttribute('role', 'alert');
        err.style.color = 'var(--danger)';
        err.textContent = t('od.failed', { msg: e.message });
        out.appendChild(err);
      });
    };
  }

  DC.views.oddities = render;
})();
