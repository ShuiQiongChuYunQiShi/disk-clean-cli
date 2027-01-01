'use strict';
/* disk-clean GUI frontend: ADVANCED → organize (plan / apply / rollback). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast, confirmModal = DC.confirmModal, t = DC.t;
  DC.views = DC.views || {};

  var lastPlan = null;
  function showOrgError(msg) {
    var box = $('tab-organize');
    if (!box) return;
    var e = box.querySelector('.org-error');
    if (!e) {
      e = el('div', 'notice org-error');
      e.setAttribute('role', 'alert');
      e.style.color = 'var(--danger)';
      box.insertBefore(e, box.children[2] || null);
    }
    e.textContent = msg;
    e.classList.remove('hidden');
  }
  function clearOrgError() {
    var box = $('tab-organize');
    var e = box && box.querySelector('.org-error');
    if (e) { e.textContent = ''; e.classList.add('hidden'); }
  }
  function renderOrganize() {
    var box = $('tab-organize');
    box.innerHTML = '';
    var nav = el('div', 'row gap');
    var backBtn = el('button', 'btn small', '← ' + t('rep.tabOverview'));
    backBtn.onclick = function(){ DC.switchView('home'); DC.home.switchReportTab('organize'); };
    nav.appendChild(backBtn);
    nav.appendChild(el('span', 'muted', t('org.backLabel')));
    box.appendChild(nav);
    var row = el('div', 'row gap');
    var planBtn = el('button', 'btn', t('sugg.organize'));
    planBtn.setAttribute('data-org-action', 'plan');
    var incProg = el('button', 'btn', t('org.includeProgramBtn'));
    incProg.setAttribute('data-org-action', 'program');
    row.appendChild(planBtn); row.appendChild(incProg);
    box.appendChild(row);
    var errBox = el('div', 'notice org-error hidden');
    errBox.setAttribute('role', 'alert');
    errBox.style.color = 'var(--danger)';
    box.appendChild(errBox);

    planBtn.onclick = function () { runOrganizePlan(false); };
    incProg.onclick = function () {
      confirmModal(t('org.includeProgramTitle'),
        '<p>' + esc(t('org.includeProgramBody')) + '</p><p class="muted">' + esc(t('org.includeProgramHint')) + '</p>',
        t('org.includeProgramConfirm'), function () { runOrganizePlan(true); });
    };

    if (lastPlan) renderPlanTable(box, lastPlan);
    else box.appendChild(el('div', 'notice', t('org.planHint')));
  }

  function runOrganizePlan(includeProgram) {
    var box = $('tab-organize');
    var btns = box.querySelectorAll('[data-org-action]');
    btns.forEach(function (b) { b.disabled = true; });
    clearOrgError();
    api('/api/organize', { cmd: 'plan', includeProgram: includeProgram }).then(function (j) {
      btns.forEach(function (b) { b.disabled = false; });
      lastPlan = j.items || [];
      toast((j.note || '') + ' — ' + lastPlan.length, 'ok');
      renderPlanTable(box, lastPlan, j.note);
    }).catch(function (e) {
      btns.forEach(function (b) { b.disabled = false; });
      showOrgError(t('org.planFailed', { msg: e.message }));
      toast(e.message, 'err');
    });
  }

  function renderPlanTable(box, items, note) {
    var old = box.querySelector('.plan-table');
    if (old) old.remove();
    var wrap = el('div', 'plan-table');
    if (note) wrap.appendChild(el('p', 'muted', esc(note)));
    if (items.length === 0) { wrap.appendChild(el('div', 'notice', t('org.noPlan'))); box.appendChild(wrap); return; }
    var tbl = el('table');
    tbl.innerHTML = '<tr><th></th><th>' + esc(t('org.colPath')) + '</th><th>' + esc(t('org.colCategory')) + '</th><th>' + esc(t('org.colSize')) + '</th></tr>';
    items.forEach(function (it, i) {
      var tr = el('tr');
      tr.innerHTML = '<td><input type="checkbox" class="plan-check" checked></td>' +
        '<td>' + esc(it.src) + ' <span class="muted">→</span> ' + esc(it.dst) + '</td>' +
        '<td>' + esc(it.kind || 'file') + (it.warn ? ' <span class="muted" style="color:var(--warn)">⚠</span>' : '') + '</td>' +
        '<td>' + fmtBytes(it.bytes) + '</td>';
      var ck = tr.querySelector('.plan-check');
      if (ck) ck.setAttribute('aria-label', t('org.selectItem', { path: it.src || '' }));
      tbl.appendChild(tr);
    });
    wrap.appendChild(tbl);
    var btnRow = el('div', 'row right gap');
    var previewBtn = el('button', 'btn', t('common.preview'));
    previewBtn.dataset.orgAction = 'preview';
    var applyBtn = el('button', 'btn danger', t('common.run'));
    applyBtn.dataset.orgAction = 'apply';
    var rbBtn = el('button', 'btn', t('common.rollback'));
    rbBtn.dataset.orgAction = 'rollback';
    btnRow.appendChild(previewBtn); btnRow.appendChild(applyBtn); btnRow.appendChild(rbBtn);
    wrap.appendChild(btnRow);
    function setBusy(b) { previewBtn.disabled = b; applyBtn.disabled = b; rbBtn.disabled = b; }

    previewBtn.onclick = function () {
      var sel = selectedPlanItems();
      if (sel.length === 0) { toast(t('org.selectRequired'), 'err'); return; }
      setBusy(true);
      clearOrgError();
      api('/api/organize', { cmd: 'apply', items: sel, dryRun: true }).then(function (j) {
        setBusy(false);
        confirmModal(t('org.previewTitle'), '<p>' + esc(j.note || '') + '</p>', t('common.ok'), null, false);
      }).catch(function (e) { setBusy(false); showOrgError(e.message); toast(e.message, 'err'); });
    };
    applyBtn.onclick = function () {
      var sel = selectedPlanItems();
      if (sel.length === 0) { toast(t('org.selectRequired'), 'err'); return; }
      setBusy(true);
      clearOrgError();
      // R1：执行前先做 dry-run 预览（服务端登记计划并签发一次性 planId），确认后带 planId 执行。
      api('/api/organize', { cmd: 'apply', items: sel, dryRun: true }).then(function (pv) {
        setBusy(false);
        confirmModal(t('org.applyConfirmTitle'), '<p>' + esc(pv.note || '') + '</p><p class="mono">' + esc(t('org.applyConfirmBody', { n: sel.length })) + '</p>', t('common.run'), function () {
          setBusy(true);
          clearOrgError();
          api('/api/organize', { cmd: 'apply', items: sel, dryRun: false, planId: pv.planId }).then(function (j) {
            setBusy(false);
            var failed = j.failed && j.failed.length ? t('org.failedCount', { n: j.failed.length }) : '';
            if (j.partial) toast(t('org.applyPartial', { note: j.note || '', failed: failed }), 'err');
            else toast(t('org.applyDone', { note: j.note || '', failed: failed }), 'ok');
            if (j.restorePointWarning) toast(t('rep.restorePointWarn', { msg: j.restorePointWarning }), 'err');
          }).catch(function (e) { setBusy(false); showOrgError(e.message); toast('✗ ' + e.message, 'err'); });
        });
      }).catch(function (e) { setBusy(false); showOrgError(e.message); toast(e.message, 'err'); });
    };
    rbBtn.onclick = function () {
      setBusy(true);
      clearOrgError();
      // R1：回滚先预览（拿到 batch 绑定的 planId），确认后带 planId 执行。
      api('/api/organize', { cmd: 'rollback', dryRun: true }).then(function (pv) {
        setBusy(false);
        confirmModal(t('org.rollbackConfirmTitle'), '<p>' + esc(pv.note || '') + '</p><p>' + esc(t('org.rollbackConfirmBody')) + '</p>', t('common.rollback'), function () {
          setBusy(true);
          clearOrgError();
          api('/api/organize', { cmd: 'rollback', dryRun: false, planId: pv.planId }).then(function (j) {
            setBusy(false);
            if (j.partial) toast(t('org.applyPartial', { note: j.note || '', failed: '' }), 'err');
            else toast('✔ ' + (j.note || ''), 'ok');
          }).catch(function (e) { setBusy(false); showOrgError(e.message); toast('✗ ' + e.message, 'err'); });
        });
      }).catch(function (e) { setBusy(false); showOrgError(e.message); toast(e.message, 'err'); });
    };
    box.appendChild(wrap);
  }
  function selectedPlanItems() {
    if (!lastPlan) return [];
    // 没有勾选就返回空数组：旧实现在 0 勾选时回退为整份计划，
    // 用户取消全选后点"执行"反而移动全部项目。
    var table = document.querySelector('.plan-table');
    if (!table) return [];
    var rows = table.querySelectorAll('tr');
    var idx = [];
    for (var i = 1; i < rows.length; i++) {
      var ck = rows[i].querySelector('.plan-check');
      if (ck && ck.checked) idx.push(i - 1);
    }
    return idx.map(function (i) { return lastPlan[i]; }).filter(Boolean);
  }

  DC.views.organize = renderOrganize;
})();
