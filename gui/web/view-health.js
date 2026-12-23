'use strict';
/* disk-clean GUI frontend: ADVANCED → health (SMART / SSD), uses UIKit when present. */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc;
  var api = DC.api, toast = DC.toast, t = DC.t;
  DC.views = DC.views || {};

  function renderHealth(force) {
    var box = $('tab-health');
    box.innerHTML = '';
    var loading = el('div', 'notice', t('health.loading'));
    loading.setAttribute('role', 'status');
    box.appendChild(loading);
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
      if (!disks.length) { box.appendChild(el('div', 'notice', t('health.noData'))); return; }
      if (typeof UIKit !== 'undefined' && UIKit.healthBanner) {
        box.appendChild(UIKit.healthBanner(disks, t));
      }
      var trend = j.trend || {};
      disks.forEach(function (d) {
        var card;
        var tr = trend[d.serial || d.name] || null;
        if (typeof UIKit !== 'undefined' && UIKit.healthCard) {
          card = UIKit.healthCard(d, t, tr);
        } else {
          var code = d.gradeCode && /^(healthy|notice|warning|danger)$/.test(d.gradeCode) ? d.gradeCode : 'notice';
          var label = code === 'healthy' ? t('health.grade.healthy') : code === 'notice' ? t('health.grade.notice') : code === 'warning' ? t('health.grade.warning') : t('health.grade.danger');
          card = el('div', 'health-card');
          card.innerHTML = '<div class="health-grade">' + esc(label) + '</div>' +
            '<div class="grow"><div><b>' + esc(d.name) + '</b></div></div>';
        }
        box.appendChild(card);
      });
    }).catch(function (e) {
      box.innerHTML = '';
      var errBox = el('div', 'notice');
      errBox.setAttribute('role', 'alert');
      errBox.style.color = 'var(--danger)';
      errBox.textContent = t('health.checkFailed', { msg: e.message });
      var rb = el('button', 'btn small', t('common.retry'));
      rb.onclick = function () { renderHealth(true); };
      box.appendChild(errBox);
      box.appendChild(rb);
      toast(e.message, 'err');
    });
  }

  // 进入健康页时不再自动跑 SMART 检查（PowerShell 可能耗时数十秒）。
  // 先给说明与按钮，用户需要时再取；缓存过期也由用户决定是否刷新。
  function renderHealthIdle() {
    var box = $('tab-health');
    box.innerHTML = '';
    box.appendChild(el('div', 'notice', t('health.intro')));
    var checkBtn = el('button', 'btn primary', t('health.checkBtn'));
    checkBtn.onclick = function () { renderHealth(false); };
    box.appendChild(checkBtn);
  }

  DC.views.health = renderHealthIdle;
})();
