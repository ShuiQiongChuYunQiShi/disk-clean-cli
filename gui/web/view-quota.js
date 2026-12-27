'use strict';
/* disk-clean GUI frontend: ADVANCED → quota (per-user usage via MFT). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast, t = DC.t;
  var S = DC.state;
  DC.views = DC.views || {};

  function renderQuota() {
    var box = $('tab-quota');
    box.innerHTML = '';
    var row = el('div', 'row gap');
    var driveSel = el('select', 'input');
    driveSel.setAttribute('aria-label', t('quota.driveLabel'));
    var goBtn = el('button', 'btn primary', t('quota.runBtn'));
    // 增量缓存默认开启：这个勾选项让用户主动要求“忽略缓存、全量重扫”。
    var refreshWrap = el('label', 'row gap');
    var refreshBox = el('input');
    refreshBox.type = 'checkbox';
    refreshBox.id = 'quotaRefresh';
    refreshWrap.appendChild(refreshBox);
    refreshWrap.appendChild(el('span', 'muted', t('quota.ignoreCache')));
    row.appendChild(driveSel); row.appendChild(goBtn); row.appendChild(refreshWrap);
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
      var loading = el('div', 'notice', t('quota.loading', { drive: drive }));
      loading.setAttribute('role', 'status');
      out.appendChild(loading);
      api('/api/quota', { drive: drive, refresh: !!refreshBox.checked }).then(function (j) {
        goBtn.disabled = false;
        out.innerHTML = '';
        var total = j.users.reduce(function (s, u) { return s + u.bytes; }, 0) + (j.systemBytes || 0);
        out.appendChild(el('div', 'muted', esc(t('quota.summary', {
          drive: j.drive || drive, total: fmtBytes(total), system: fmtBytes(j.systemBytes), records: j.mftRecords || 0,
        }))));
        if (Array.isArray(j.warnings) && j.warnings.length) {
          var qWarn = el('div', 'notice');
          qWarn.setAttribute('role', 'status');
          qWarn.textContent = t('quota.warnings', { n: j.warnings.length }) + j.warnings.join('；');
          out.appendChild(qWarn);
        }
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
        var errBox = el('div', 'notice');
        errBox.setAttribute('role', 'alert');
        errBox.style.color = 'var(--danger)';
        errBox.textContent = t('quota.loadFailed', { msg: e.message }) + ' ';
        var retry = el('button', 'btn small', t('common.retry'));
        retry.onclick = function () { analyze(); };
        errBox.appendChild(retry);
        out.appendChild(errBox);
        toast(e.message, 'err');
      });
    }
    goBtn.onclick = analyze;
    // 进入页面只准备盘符，不自动分析（MFT 配额分析要管理员且耗时）；用户点“分析”再跑。
    if (S.lastDrives.length) { fillDrives(S.lastDrives); }
    else api('/api/drives').then(function (j) {
      S.lastDrives = j.drives || [];
      fillDrives(S.lastDrives);
    }).catch(function (e) {
      fillDrives([]);
      out.innerHTML = '';
      var errBox = el('div', 'notice');
      errBox.setAttribute('role', 'alert');
      errBox.style.color = 'var(--danger)';
      errBox.textContent = t('quota.drivesFailed', { msg: e.message }) + ' ';
      var retry = el('button', 'btn small', t('common.retry'));
      retry.onclick = function () { renderQuota(); };
      errBox.appendChild(retry);
      out.appendChild(errBox);
      toast(e.message, 'err');
    });
  }

  DC.views.quota = renderQuota;
})();
