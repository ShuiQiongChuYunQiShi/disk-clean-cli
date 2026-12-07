'use strict';
/* disk-clean GUI frontend: ADVANCED → config (view / set / reset). */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast, confirmModal = DC.confirmModal, mkInput = DC.mkInput;
  DC.views = DC.views || {};

  function renderConfig() {
    var box = $('tab-config');
    box.innerHTML = '<div class="notice">读取配置…</div>';
    api('/api/config').then(function (j) {
      box.innerHTML = '';
      box.appendChild(el('div', 'muted', '配置文件: ' + esc(j.file)));
      box.appendChild(el('pre', 'json', esc(JSON.stringify(j.config, null, 2))));
      var row = el('div', 'row gap');
      var keyInput = mkInput('键路径（如 thresholds.looseMinBytes）');
      var valInput = mkInput('值');
      var setBtn = el('button', 'btn', '设置');
      var resetBtn = el('button', 'btn danger', '重置为默认');
      row.appendChild(keyInput); row.appendChild(valInput); row.appendChild(setBtn); row.appendChild(resetBtn);
      setBtn.onclick = function () {
        if (!keyInput.value) { toast('请输入键路径', 'err'); return; }
        api('/api/config', { action: 'set', key: keyInput.value.trim(), value: valInput.value }).then(function () { toast('✔ 已设置', 'ok'); renderConfig(); }).catch(function (e) { toast(e.message, 'err'); });
      };
      resetBtn.onclick = function () {
        confirmModal('重置配置', '<p>将配置恢复为默认值。</p>', '重置', function () {
          api('/api/config', { action: 'reset' }).then(function () { toast('✔ 已重置', 'ok'); renderConfig(); }).catch(function (e) { toast(e.message, 'err'); });
        });
      };
      box.appendChild(row);
    }).catch(function (e) { box.innerHTML = ''; toast(e.message, 'err'); });
  }

  DC.views.config = renderConfig;
})();
