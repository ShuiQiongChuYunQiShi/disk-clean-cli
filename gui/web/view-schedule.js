'use strict';
/* disk-clean GUI frontend: ADVANCED → schedule (Windows scheduled scans). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc;
  var api = DC.api, toast = DC.toast, confirmModal = DC.confirmModal, mkInput = DC.mkInput;
  DC.views = DC.views || {};

  function renderSchedule() {
    var box = $('tab-schedule');
    box.innerHTML = '<div class="notice">加载计划任务…</div>';
    api('/api/schedule', { action: 'list' }).then(function (j) {
      box.innerHTML = '';
      var addCard = el('div', 'card');
      addCard.innerHTML = '<div class="card-title">新增定时扫描</div>';
      var row = el('div', 'row gap wrap');
      var nameInput = mkInput('任务名', 'my-scan');
      var whenSel = el('select', 'input');
      [['daily', '每日'], ['weekly', '每周'], ['once', '一次']].forEach(function (o) { var opt = el('option', null, o[1]); opt.value = o[0]; whenSel.appendChild(opt); });
      var daySel = el('select', 'input');
      ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].forEach(function (d) { var opt = el('option', null, d); opt.value = d; daySel.appendChild(opt); });
      daySel.style.display = 'none';
      whenSel.addEventListener('change', function () { daySel.style.display = whenSel.value === 'weekly' ? '' : 'none'; });
      var timeInput = mkInput('时间 HH:MM', '03:00');
      var rootsInput = mkInput('扫描根（; 分隔）', 'C:\\;D:\\');
      var addBtn = el('button', 'btn primary', '添加');
      [nameInput, whenSel, daySel, timeInput, rootsInput, addBtn].forEach(function (n) { row.appendChild(n); });
      addCard.appendChild(row);
      addBtn.onclick = function () {
        api('/api/schedule', { action: 'add', name: nameInput.value.trim(), when: whenSel.value, day: whenSel.value === 'weekly' ? daySel.value : '', time: timeInput.value, roots: rootsInput.value.split(';').map(function (s) { return s.trim(); }).filter(Boolean) }).then(function (r) {
          toast('✔ ' + (r.note || '已添加'), 'ok');
          renderSchedule();
        }).catch(function (e) { toast(e.message, 'err'); });
      };
      box.appendChild(addCard);

      if ((j.items || []).length === 0) { box.appendChild(el('div', 'notice', '（暂无定时任务）')); return; }
      var tbl = el('table');
      tbl.innerHTML = '<tr><th>名称</th><th>频率</th><th>时间</th><th>状态</th><th>下次运行</th><th>扫描根</th><th>操作</th></tr>';
      j.items.forEach(function (it) {
        var tr = el('tr');
        var runB = el('button', 'btn small', '运行');
        var rmB = el('button', 'btn small danger', '删除');
        var td = el('td');
        td.appendChild(runB); td.appendChild(rmB);
        runB.onclick = function () {
          runB.disabled = true; runB.textContent = '扫描中…';
          api('/api/schedule', { action: 'run', name: it.name }).then(function () {
            runB.disabled = false; runB.textContent = '运行';
            toast('✔ 定时扫描完成', 'ok');
          }).catch(function (e) { runB.disabled = false; runB.textContent = '运行'; toast(e.message, 'err'); });
        };
        rmB.onclick = function () {
          confirmModal('删除定时任务', '<p>将删除计划任务 <b>' + esc(it.name) + '</b> 及其系统注册。</p>', '删除', function () {
            api('/api/schedule', { action: 'remove', name: it.name }).then(function () { toast('✔ 已删除', 'ok'); renderSchedule(); }).catch(function (e) { toast(e.message, 'err'); });
          });
        };
        tr.innerHTML = '<td>' + esc(it.name) + '</td><td>' + esc(it.when + (it.day ? ' ' + it.day : '')) + '</td><td>' + esc(it.time) + '</td>' +
          '<td>' + esc(it.status || '未知') + '</td><td>' + esc(it.nextRun || '—') + '</td>' +
          '<td>' + esc((it.roots || []).join(', ')) + '</td>';
        tr.appendChild(td);
        tbl.appendChild(tr);
      });
      box.appendChild(tbl);
    }).catch(function (e) { box.innerHTML = ''; toast(e.message, 'err'); });
  }

  DC.views.schedule = renderSchedule;
})();
