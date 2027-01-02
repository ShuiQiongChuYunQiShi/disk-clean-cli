'use strict';
/* disk-clean GUI frontend: ADVANCED → schedule (Windows scheduled scans). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc;
  var api = DC.api, toast = DC.toast, confirmModal = DC.confirmModal, mkInput = DC.mkInput, t = DC.t;
  DC.views = DC.views || {};

  function renderSchedule() {
    var box = $('tab-schedule');
    box.innerHTML = '';
    var loading = el('div', 'notice', t('sched.loading'));
    loading.setAttribute('role', 'status');
    box.appendChild(loading);
    api('/api/schedule', { action: 'list' }).then(function (j) {
      box.innerHTML = '';
      var infoBox = el('div', 'notice', t('sched.notice'));
      infoBox.id = 'schedNotice';
      box.appendChild(infoBox);
      var errBox = el('div', 'notice hidden');
      errBox.setAttribute('role', 'alert');
      errBox.style.color = 'var(--danger)';
      function showErr(msg) { errBox.textContent = msg; errBox.classList.remove('hidden'); }
      var addCard = el('div', 'card');
      addCard.innerHTML = '<div class="card-title">' + esc(t('sched.addTitle')) + '</div>';
      var row = el('div', 'row gap wrap');
      var nameInput = mkInput(t('sched.namePh'), 'my-scan');
      nameInput.setAttribute('aria-label', t('sched.nameLabel'));
      var whenSel = el('select', 'input');
      whenSel.setAttribute('aria-label', t('sched.whenLabel'));
      [['daily', t('sched.daily')], ['weekly', t('sched.weekly')], ['once', t('sched.once')]].forEach(function (o) {
        var opt = el('option', null, esc(o[1])); opt.value = o[0]; whenSel.appendChild(opt);
      });
      var daySel = el('select', 'input');
      daySel.setAttribute('aria-label', t('sched.dayLabel'));
      var DAY_KEYS = { MON: 'sched.mon', TUE: 'sched.tue', WED: 'sched.wed', THU: 'sched.thu', FRI: 'sched.fri', SAT: 'sched.sat', SUN: 'sched.sun' };
      function dayLabel(d) { var k = DAY_KEYS[String(d || '').toUpperCase()]; return k ? t(k) : String(d || ''); }
      function whenLabel(w) {
        if (w === 'daily') return t('sched.daily');
        if (w === 'weekly') return t('sched.weekly');
        if (w === 'once') return t('sched.once');
        return String(w || '');
      }
      function statusLabel(s) {
        var k = s === 'Ready' ? 'sched.statusReady' : s === 'Running' ? 'sched.statusRunning' : s === 'Disabled' ? 'sched.statusDisabled' : '';
        return k ? t(k) : (s || t('sched.unknown'));
      }
      ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].forEach(function (d) { var opt = el('option', null, esc(dayLabel(d))); opt.value = d; daySel.appendChild(opt); });
      daySel.style.display = 'none';
      whenSel.addEventListener('change', function () { daySel.style.display = whenSel.value === 'weekly' ? '' : 'none'; });
      var timeInput = mkInput(t('sched.timePh'), '03:00');
      timeInput.setAttribute('aria-label', t('sched.timeLabel'));
      var rootsInput = mkInput(t('sched.rootsPh'), 'C:\\;D:\\');
      rootsInput.setAttribute('aria-label', t('sched.rootsLabel'));
      var addBtn = el('button', 'btn primary', t('sched.addBtn'));
      [nameInput, whenSel, daySel, timeInput, rootsInput, addBtn].forEach(function (n) { row.appendChild(n); });
      addCard.appendChild(row);
      addBtn.onclick = function () {
        if (addBtn.disabled) return;
        addBtn.disabled = true;
        errBox.classList.add('hidden');
        api('/api/schedule', { action: 'add', name: nameInput.value.trim(), when: whenSel.value, day: whenSel.value === 'weekly' ? daySel.value : '', time: timeInput.value, roots: rootsInput.value.split(';').map(function (s) { return s.trim(); }).filter(Boolean) }).then(function (r) {
          toast('✔ ' + (r.note || t('sched.added')), 'ok');
          renderSchedule();
        }).catch(function (e) { addBtn.disabled = false; showErr(e.message); toast(e.message, 'err'); });
      };
      box.appendChild(addCard);
      box.appendChild(errBox);

      if ((j.items || []).length === 0) { box.appendChild(el('div', 'notice', t('sched.empty'))); return; }
      var tbl = el('table');
      tbl.innerHTML = '<tr><th>' + esc(t('sched.colName')) + '</th><th>' + esc(t('sched.colWhen')) + '</th><th>' + esc(t('sched.colTime')) +
        '</th><th>' + esc(t('sched.colStatus')) + '</th><th>' + esc(t('sched.colNext')) + '</th><th>' + esc(t('sched.colRoots')) +
        '</th><th>' + esc(t('sched.colActions')) + '</th></tr>';
      j.items.forEach(function (it) {
        var tr = el('tr');
        var runB = el('button', 'btn small', t('sched.run'));
        var rmB = el('button', 'btn small danger', t('sched.delete'));
        var td = el('td');
        td.appendChild(runB); td.appendChild(rmB);
        runB.onclick = function () {
          if (runB.disabled) return;
          runB.disabled = true; runB.textContent = t('sched.running');
          errBox.classList.add('hidden');
          api('/api/schedule', { action: 'run', name: it.name }).then(function () {
            runB.disabled = false; runB.textContent = t('sched.run');
            toast('✔ ' + t('sched.runDone'), 'ok');
          }).catch(function (e) { runB.disabled = false; runB.textContent = t('sched.run'); showErr(e.message); toast(e.message, 'err'); });
        };
        rmB.onclick = function () {
          confirmModal(t('sched.deleteTitle'), '<p>' + esc(t('sched.deleteBody', { name: it.name })) + '</p>', t('common.delete'), function () {
            rmB.disabled = true;
            errBox.classList.add('hidden');
            api('/api/schedule', { action: 'remove', name: it.name }).then(function () {
              toast('✔ ' + t('sched.deleted'), 'ok');
              renderSchedule();
            }).catch(function (e) { rmB.disabled = false; showErr(e.message); toast(e.message, 'err'); });
          });
        };
        tr.innerHTML = '<td>' + esc(it.name) + '</td><td>' + esc(whenLabel(it.when) + (it.day ? ' ' + dayLabel(it.day) : '')) + '</td><td>' + esc(it.time) + '</td>' +
          '<td>' + esc(statusLabel(it.status)) + '</td><td>' + esc(it.nextRun || '—') + '</td>' +
          '<td>' + esc((it.roots || []).join(', ')) + '</td>';
        tr.appendChild(td);
        tbl.appendChild(tr);
      });
      box.appendChild(tbl);
    }).catch(function (e) {
      box.innerHTML = '';
      var errBox = el('div', 'notice');
      errBox.setAttribute('role', 'alert');
      errBox.style.color = 'var(--danger)';
      errBox.textContent = t('sched.loadFailed', { msg: e.message });
      var retry = el('button', 'btn small', t('common.retry'));
      retry.onclick = renderSchedule;
      box.appendChild(errBox);
      box.appendChild(retry);
      toast(e.message, 'err');
    });
  }

  DC.views.schedule = renderSchedule;
})();
