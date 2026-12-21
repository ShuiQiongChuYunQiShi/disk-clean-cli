'use strict';
/* disk-clean GUI frontend: ADVANCED → organize (plan / apply / rollback). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast, confirmModal = DC.confirmModal, t = DC.t;
  DC.views = DC.views || {};

  var lastPlan = null;
  function renderOrganize() {
    var box = $('tab-organize');
    box.innerHTML = '';
    var nav = el('div', 'row gap');
    var backBtn = el('button', 'btn small', '← ' + t('rep.tabOverview'));
    backBtn.onclick = function(){ DC.switchView('home'); DC.home.switchReportTab('organize'); };
    nav.appendChild(backBtn);
    nav.appendChild(el('span', 'muted', '整理建议 / 主页整理 Tab 互通'));
    box.appendChild(nav);
    var row = el('div', 'row gap');
    var planBtn = el('button', 'btn', t('sugg.organize'));
    var incProg = el('button', 'btn', '包含程序目录');
    row.appendChild(planBtn); row.appendChild(incProg);
    box.appendChild(row);

    planBtn.onclick = function () { runOrganizePlan(false); };
    incProg.onclick = function () {
      confirmModal('包含程序目录（高风险）', '<p>将把程序/游戏目录也加入整理计划。移动程序目录会重写快捷方式，可能影响已安装程序。</p><p class="muted">生成计划后仍可逐项勾选并先预览再执行。</p>', '生成计划', function () { runOrganizePlan(true); });
    };

    if (lastPlan) renderPlanTable(box, lastPlan);
    else box.appendChild(el('div', 'notice', '运行 plan 生成整理计划（只读预览）。'));
  }

  function runOrganizePlan(includeProgram) {
    api('/api/organize', { cmd: 'plan', includeProgram: includeProgram }).then(function (j) {
      lastPlan = j.items || [];
      toast((j.note || '') + ' — ' + lastPlan.length + ' 项', 'ok');
      renderPlanTable($('tab-organize'), lastPlan, j.note);
    }).catch(function (e) { toast(e.message, 'err'); });
  }

  function renderPlanTable(box, items, note) {
    var old = box.querySelector('.plan-table');
    if (old) old.remove();
    var wrap = el('div', 'plan-table');
    if (note) wrap.appendChild(el('p', 'muted', esc(note)));
    if (items.length === 0) { wrap.appendChild(el('div', 'notice', '（无整理计划）')); box.appendChild(wrap); return; }
    var tbl = el('table');
    tbl.innerHTML = '<tr><th></th><th>路径</th><th>分类</th><th>大小</th></tr>';
    items.forEach(function (it, i) {
      var tr = el('tr');
      tr.innerHTML = '<td><input type="checkbox" class="plan-check" checked></td>' +
        '<td>' + esc(it.src) + ' <span class="muted">→</span> ' + esc(it.dst) + '</td>' +
        '<td>' + esc(it.kind || 'file') + (it.warn ? ' <span class="muted" style="color:var(--warn)">⚠</span>' : '') + '</td>' +
        '<td>' + fmtBytes(it.bytes) + '</td>';
      tbl.appendChild(tr);
    });
    wrap.appendChild(tbl);
    var btnRow = el('div', 'row right gap');
    var previewBtn = el('button', 'btn', t('common.preview'));
    var applyBtn = el('button', 'btn danger', t('common.run'));
    var rbBtn = el('button', 'btn', t('common.rollback'));
    btnRow.appendChild(previewBtn); btnRow.appendChild(applyBtn); btnRow.appendChild(rbBtn);
    wrap.appendChild(btnRow);

    previewBtn.onclick = function () {
      var sel = selectedPlanItems();
      if (sel.length === 0) { toast('请至少勾选一项', 'err'); return; }
      api('/api/organize', { cmd: 'apply', items: sel, dryRun: true }).then(function (j) {
        confirmModal('预览整理', '<p>' + esc(j.note || '') + '</p>', 'OK', null, false);
      }).catch(function (e) { toast(e.message, 'err'); });
    };
    applyBtn.onclick = function () {
      var sel = selectedPlanItems();
      if (sel.length === 0) { toast('请至少勾选一项', 'err'); return; }
      confirmModal('确认执行整理（移动目录，可回滚）', '<p class="mono">' + sel.length + ' 项将被移动。程序目录移动后快捷方式会被重写。</p>', t('common.run'), function () {
        api('/api/organize', { cmd: 'apply', items: sel, dryRun: false }).then(function (j) {
          if (j.partial) toast('⚠ ' + (j.note || '') + (j.failed && j.failed.length ? '（失败 ' + j.failed.length + ' 项）' : ''), 'err');
          else toast('✔ ' + (j.note || '') + (j.failed && j.failed.length ? '（失败 ' + j.failed.length + ' 项）' : ''), 'ok');
          if (j.restorePointWarning) toast('⚠ 还原点：' + j.restorePointWarning, 'err');
        }).catch(function (e) { toast('✗ ' + e.message, 'err'); });
      });
    };
    rbBtn.onclick = function () {
      confirmModal('回滚上一批整理', '<p>将恢复最近一次整理（含快捷方式还原）。</p>', t('common.rollback'), function () {
        api('/api/organize', { cmd: 'rollback', dryRun: false }).then(function (j) {
          if (j.partial) toast('⚠ ' + (j.note || ''), 'err');
          else toast('✔ ' + (j.note || ''), 'ok');
        }).catch(function (e) { toast('✗ ' + e.message, 'err'); });
      });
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
