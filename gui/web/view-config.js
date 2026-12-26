'use strict';
/* disk-clean GUI frontend: ADVANCED → config (view / set / reset). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc;
  var api = DC.api, toast = DC.toast, confirmModal = DC.confirmModal, mkInput = DC.mkInput, t = DC.t;
  DC.views = DC.views || {};

  function renderConfig() {
    var box = $('tab-config');
    box.innerHTML = '';
    var loading = el('div', 'notice', t('config.loading'));
    loading.setAttribute('role', 'status');
    box.appendChild(loading);
    api('/api/config').then(function (j) {
      box.innerHTML = '';
      if (j.warning) {
        var warnBox = el('div', 'notice');
        warnBox.setAttribute('role', 'alert');
        warnBox.style.color = 'var(--warn)';
        warnBox.textContent = j.warning;
        box.appendChild(warnBox);
      }
      box.appendChild(el('div', 'muted', esc(t('config.file', { file: j.file }))));
      box.appendChild(el('pre', 'json', esc(JSON.stringify(j.config, null, 2))));
      var errBox = el('div', 'notice hidden');
      errBox.setAttribute('role', 'alert');
      errBox.style.color = 'var(--danger)';
      function showErr(msg) { errBox.textContent = msg; errBox.classList.remove('hidden'); }
      var row = el('div', 'row gap');
      var keyInput = mkInput(t('config.keyPh'));
      keyInput.setAttribute('aria-label', t('config.keyPh'));
      var valInput = mkInput(t('config.valuePh'));
      valInput.setAttribute('aria-label', t('config.valuePh'));
      var setBtn = el('button', 'btn', t('config.setBtn'));
      var resetBtn = el('button', 'btn danger', t('config.resetBtn'));
      row.appendChild(keyInput); row.appendChild(valInput); row.appendChild(setBtn); row.appendChild(resetBtn);
      setBtn.onclick = function () {
        if (!keyInput.value) { showErr(t('config.keyRequired')); toast(t('config.keyRequired'), 'err'); return; }
        setBtn.disabled = true;
        errBox.classList.add('hidden');
        api('/api/config', { action: 'set', key: keyInput.value.trim(), value: valInput.value }).then(function () {
          toast('✔ ' + t('config.saved'), 'ok');
          renderConfig();
        }).catch(function (e) { setBtn.disabled = false; showErr(e.message); toast(e.message, 'err'); });
      };
      resetBtn.onclick = function () {
        confirmModal(t('config.resetTitle'), '<p>' + esc(t('config.resetBody')) + '</p>', t('config.resetShort'), function () {
          resetBtn.disabled = true;
          errBox.classList.add('hidden');
          api('/api/config', { action: 'reset' }).then(function () {
            toast('✔ ' + t('config.resetDone'), 'ok');
            renderConfig();
          }).catch(function (e) { resetBtn.disabled = false; showErr(e.message); toast(e.message, 'err'); });
        });
      };
      box.appendChild(row);
      box.appendChild(errBox);
    }).catch(function (e) {
      box.innerHTML = '';
      var errBox = el('div', 'notice');
      errBox.setAttribute('role', 'alert');
      errBox.style.color = 'var(--danger)';
      errBox.textContent = t('config.loadFailed', { msg: e.message });
      var retry = el('button', 'btn small', t('common.retry'));
      retry.onclick = renderConfig;
      box.appendChild(errBox);
      box.appendChild(retry);
      toast(e.message, 'err');
    });
  }

  DC.views.config = renderConfig;
})();
