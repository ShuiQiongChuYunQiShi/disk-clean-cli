'use strict';
/* disk-clean GUI frontend: boot. Must be loaded last: every view module is
   registered by the time this runs. */
(function () {
  var DC = window.DC;

  DC.applyI18n();
  DC.home.loadDrives();

  // 补能力矩阵 §3 第 2 项：`/api/report` 端点一直存在，但前端从不调用它——
  // 于是打开界面看不到上一次扫描的结果，只有刚扫完那一次才显示。
  // 而报告是全局单例、每次扫描覆盖，"上次扫出什么"恰恰是最常见的使用场景。
  // 没有报告是正常状态（首次使用），所以静默忽略失败，不弹提示打扰用户。
  DC.api('/api/report').then(function (j) {
    if (j && j.report) DC.home.renderReport(j.report, j.provenance, { execSummary: j.execSummary });
  }).catch(function (e) {
    // 404 = 还没有报告（首次使用，正常）；R4：无报告也展示清理中心（回收站清理不需要报告）
    if (e && e.status === 404) { if (DC.home.renderNoReport) DC.home.renderNoReport(); return; }
    DC.toast(DC.t('home.reportLoadFailed', { msg: e && e.message ? e.message : e }), 'err');
  });
})();
