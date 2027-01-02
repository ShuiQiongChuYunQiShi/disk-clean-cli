'use strict';
/* disk-clean GUI frontend: HOME report panes — clean center, duplicates,
   organize suggestions, and the shared clean-by-type flow. */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast, confirmModal = DC.confirmModal, t = DC.t;
  var S = DC.state;

  function findSugg(rep, type) { return DC.home.findSugg(rep, type); }

  // C 整改：部分成功/失败的提示必须带上待核对象与空间是否可知，而不是只报笼统错误。
  function fmtCleanError(e) {
    var msg = (e && e.message) ? e.message : String(e);
    var pl = e && e.payload;
    if (pl && Array.isArray(pl.failedPaths) && pl.failedPaths.length) {
      msg += t('rep.pendingItems', {
        list: pl.failedPaths.slice(0, 3).join('；'),
        more: pl.failedPaths.length > 3 ? t('rep.pendingMore', { n: pl.failedPaths.length }) : '',
      });
    }
    if (pl && pl.space && pl.space.status === 'unknown' && !/unknown/i.test(msg)) msg += t('rep.spaceUnknown');
    if (pl && pl.freedBytesPartial && !/incomplete/i.test(msg)) msg += t('rep.measureIncomplete');
    return msg;
  }

  // 历史报告是只读视图：破坏性操作会作用于当前 report.json，而不是界面上的归档。
  function isHistorical() { return !!(DC.home && DC.home.isHistorical && DC.home.isHistorical()); }

  // 确认弹窗里的路径清单（v0.18：单类型清理 / 一键全清 / 硬链接共用，最多 n 条 + 更多提示）
  function pathListHtml(paths, max) {
    var n = max || 15;
    if (!Array.isArray(paths) || !paths.length) return '';
    return '<ul class="item-list" style="max-height:160px;overflow:auto">' +
      paths.slice(0, n).map(function (p) { return '<li class="item-path">' + esc(p) + '</li>'; }).join('') +
      (paths.length > n ? '<li class="muted">' + esc(t('rep.moreItems', { n: paths.length - n })) + '</li>' : '') +
      '</ul>';
  }

  /* ---------- Tab：清理中心 ---------- */
  function renderCleanCenter(rep) {
    var box = $('rtab-clean');
    box.innerHTML = '';
    var hist = isHistorical();
    if (hist) box.appendChild(el('div', 'notice', t('rep.historicalDisabled')));
    if (!rep) box.appendChild(el('div', 'notice', t('rep.noReportCleanHint')));
    if (rep && rep.quick && rep.quickScope) {
      var qs = rep.quickScope;
      var qmsg = t('rep.quickScopeNote', { input: qs.inputRoot || '—', roots: qs.rootsFound || 0, profiles: qs.profiles || 0 });
      if (qs.rootsFiltered) qmsg += t('rep.quickFilteredNote', { n: qs.rootsFiltered });
      if (qs.browserProfilesTruncated) qmsg += t('rep.quickBrowserTruncatedNote', { n: qs.browserProfilesTruncated });
      if (qs.truncated) qmsg += t('rep.quickTruncatedNote');
      var qn = el('div', 'notice'); qn.id = 'quickScopeNotice'; qn.textContent = qmsg;
      box.appendChild(qn);
    }
    box.appendChild(el('div', 'notice', t('rep.cleanHint')));

    var defs = [
      { type: 'junk-temp', badge: 'sugg.junk-temp', title: t('sugg.junk-temp') },
      { type: 'empty-dirs', badge: 'sugg.empty-dirs', title: t('sugg.empty-dirs') },
      { type: 'stale-large', badge: 'sugg.stale-large', title: t('sugg.stale-large') },
      { type: 'old-files', badge: 'sugg.old-files', title: t('sugg.old-files') }
    ];
    defs.forEach(function (def) {
      var s = findSugg(rep, def.type);
      var card = el('div', 'card clean-card');
      var head = el('div', 'row gap');
      head.innerHTML = '<span class="sugg-badge">' + esc(t(def.badge)) + '</span>' +
        (s && s.estBytes ? '<span class="est-bytes">≈' + fmtBytes(s.estBytes) + '</span>' : '');
      var ageSel = null;
      if (def.type === 'junk-temp' || def.type === 'stale-large' || def.type === 'old-files') {
        ageSel = el('select', 'age-select');
        ageSel.title = t('rep.ageHint');
        ageSel.dataset.ageSelect = def.type;
        [['', t('rep.ageAll')], ['24h', t('rep.age24h')], ['1d', t('rep.age1d')], ['7d', t('rep.age7d')], ['30d', t('rep.age30d')], ['1y', t('rep.age1y')]].forEach(function (opt) {
          var op = document.createElement('option');
          op.value = opt[0]; op.textContent = opt[1];
          ageSel.appendChild(op);
        });
        head.appendChild(ageSel);
      }
      var btn = el('button', 'btn small primary', t('rep.cleanBtn'));
      btn.dataset.cleanType = def.type;
      btn.dataset.action = 'clean';
      btn.disabled = !s || hist;
      btn.onclick = function () {
        if (btn.disabled) return;
        btn.disabled = true; btn.textContent = t('rep.cleaning');
        cleanByType(def.type, def.title, (ageSel && ageSel.value) ? { olderThan: ageSel.value } : null);
        // 预览模态框已打开（背景 inert），按钮立即复位即可；不再用固定 1500ms 定时器制造竞态。
        btn.disabled = false; btn.textContent = t('rep.cleanBtn');
      };
      head.appendChild(btn);
      card.appendChild(head);
      if (s) {
        var paths = [];
        if (def.type === 'junk-temp' && Array.isArray(s.paths)) paths = s.paths;
        else if (def.type === 'empty-dirs') paths = (rep.emptyDirSample || []).slice(0, 200);
        else if (def.type === 'stale-large' || def.type === 'old-files') paths = (s.items || []).map(function (it) { return it.path; });
        if (paths.length) {
          var list = el('div', 'item-list collist');
          paths.slice(0, 8).forEach(function (p) { list.appendChild(el('div', 'item-line', '<span class="item-path">' + esc(p) + '</span>')); });
          if (paths.length > 8) list.appendChild(el('div', 'muted', esc(t('rep.moreItems', { n: paths.length }))));
          card.appendChild(list);
        }
        if (s.note) card.appendChild(el('div', 'muted', esc(s.note)));
      } else {
        card.appendChild(el('div', 'muted', rep ? t('rep.noCandidates') : t('msg.noReport')));
      }
      box.appendChild(card);
    });

    // 回收站（不可逆，单独卡）
    var rb = findSugg(rep, 'recycle-bin');
    var rbCard = el('div', 'card clean-card danger-card');
    var rbHead = el('div', 'row gap');
    rbHead.innerHTML = '<span class="sugg-badge">' + esc(t('sugg.recycle-bin')) + '</span>' +
      (rb && rb.estBytes ? '<span style="color:var(--danger,#ef5350);font-weight:600">' + fmtBytes(rb.estBytes) + '</span>' : '');
    var rbBtn = el('button', 'btn small danger', t('sugg.clean'));
    rbBtn.dataset.cleanType = 'recycle-bin';
    rbBtn.dataset.action = 'clean';
    // R4：清空回收站不需要扫描报告 —— 无报告/无建议时按钮也保持可用（先预览后确认）。
    rbBtn.disabled = hist;
    rbBtn.onclick = function () { cleanByType('recycle-bin', t('sugg.recycle-bin')); };
    rbHead.appendChild(rbBtn);
    rbCard.appendChild(rbHead);
    rbCard.appendChild(el('div', 'muted', t('rep.recycleWarning')));
    box.appendChild(rbCard);

    // 一键全清（仅低风险）：合并预览 junk-temp + empty-dirs → 单次确认 → 顺序执行
    var bulkCard = el('div', 'card');
    bulkCard.appendChild(el('div', 'card-title', t('rep.bulkTitle')));
    bulkCard.appendChild(el('div', 'muted', t('rep.bulkDesc')));
    var bulkBtn = el('button', 'btn primary', t('rep.bulkBtn'));
    bulkBtn.dataset.action = 'bulk-clean';
    bulkBtn.disabled = hist || !rep;
    bulkBtn.onclick = function(){ bulkLowRiskClean(); };
    bulkCard.appendChild(bulkBtn);
    box.appendChild(bulkCard);

    // 回收站恢复（仅本工具清理项）
    var rbRestoreCard = el('div', 'card');
    rbRestoreCard.appendChild(el('div', 'card-title', t('rep.recycleRestoreTitle')));
    var rbListBtn = el('button', 'btn small', t('rep.viewRestorable'));
    rbListBtn.dataset.action = 'recycle-list';
    var rbRestoreBox = el('div', 'recycle-restore-box');
    rbRestoreCard.appendChild(rbListBtn);
    rbRestoreCard.appendChild(rbRestoreBox);
    box.appendChild(rbRestoreCard);
    rbListBtn.onclick = function(){
      rbRestoreBox.innerHTML = '';
      var reading = el('div', 'notice', t('rep.recycleReading'));
      reading.setAttribute('role', 'status');
      rbRestoreBox.appendChild(reading);
      api('/api/recycle/list').then(function(j){
        var items = j.items || [];
        rbRestoreBox.innerHTML = '';
        if (!items.length) { rbRestoreBox.appendChild(el('div','notice',t('rep.restoreNone'))); return; }
        var info = el('div','muted', t('rep.restoreInfo', { n: items.length, total: j.total, matched: j.matched }));
        rbRestoreBox.appendChild(info);
        var list = el('div','item-list collist');
        var checks = [];
        items.slice(0,100).forEach(function(it){
          var line = el('div','item-line');
          var cb = el('input',''); cb.type='checkbox'; cb.checked=false; cb.value=it.key;
          cb.setAttribute('aria-label', it.originalPath);
          checks.push(cb);
          line.appendChild(cb);
          line.appendChild(document.createTextNode(' ' + it.originalPath + ' (' + fmtBytes(it.size) + ' · ' + (it.deletedAt||'').slice(0,10) + ')'));
          list.appendChild(line);
        });
        rbRestoreBox.appendChild(list);
        var doBtn = el('button','btn small primary', t('rep.restoreSelect'));
        doBtn.dataset.action = 'recycle-restore';
        doBtn.onclick = function(){
          var keys = checks.filter(function(c){return c.checked;}).map(function(c){return c.value;});
          if (!keys.length) { toast(t('rep.restorePick'), 'err'); return; }
          // R1（v0.40.0）：恢复先 dry-run 预览拿一次性 planId，确认后带 planId 执行。
          doBtn.disabled = true;
          api('/api/recycle/restore', { keys: keys, dryRun: true }).then(function(pv){
            doBtn.disabled = false;
            confirmModal(t('rep.restoreConfirmTitle'), '<p>' + esc(t('rep.restoreConfirmBody', { n: keys.length })) + '</p>', t('common.confirm'), function(){
              doBtn.disabled = true;
              api('/api/recycle/restore', { keys: keys, dryRun: false, planId: pv.planId }).then(function(r){
                toast('✔ ' + t('rep.restored', { n: r.restored || 0 }),'ok');
                rbRestoreBox.innerHTML='';
              }).catch(function(e){ doBtn.disabled = false; toast(e.message,'err'); });
            });
          }).catch(function(e){ doBtn.disabled = false; toast(e.message,'err'); });
        };
        rbRestoreBox.appendChild(doBtn);
      }).catch(function(e){
        rbRestoreBox.innerHTML='';
        var errBox = el('div', 'notice');
        errBox.style.color = 'var(--danger)';
        errBox.setAttribute('role', 'alert');
        errBox.textContent = t('rep.readFailed', { msg: e.message });
        rbRestoreBox.appendChild(errBox);
      });
    };
  }

  function bulkLowRiskClean(){
    var types = ['junk-temp','empty-dirs'];
    var labels = [t('sugg.junk-temp'), t('sugg.empty-dirs')];
    var previews = [];
    var idx = 0;
    var failedPreview = false;
    function nextPreview(){
      if (failedPreview) return; // 任一预览失败即停止整批写入，不进入确认/执行
      if (idx >= types.length) {
        var note = previews.map(function(p,i){
          return '<div><div>' + esc(t('rep.previewLine', { label: labels[i], note: p.note || '' })) + (p.estBytes ? ' ≈' + fmtBytes(p.estBytes) : '') + '</div>' +
            pathListHtml(p.paths, 10) + '</div>';
        }).join('');
        confirmModal(t('rep.bulkConfirmTitle'),
          '<div>' + note + '</div><p class="muted">' + esc(t('rep.bulkConfirmBody')) + '</p>' +
          '<label style="display:flex;align-items:center;gap:6px;margin-top:8px"><input type="checkbox" id="rpBulk" checked> ' + esc(t('rep.restorePointCheck')) + '</label>',
          t('common.run'), function(){
          var doRp=false; try{var c=document.getElementById('rpBulk'); if(c) doRp=c.checked;}catch(e){}
          var seq=0, failed=0;
          function nextExec(){
            if(seq>=types.length){
              if (failed) toast(t('rep.bulkFailed', { n: failed }), 'err');
              else { toast('✔ ' + t('rep.bulkDone'), 'ok'); toast(t('msg.staleStats'),''); }
              return;
            }
            // B 整改：执行只能携带预览得到的非空 paths 与 planId；空数组不再让服务端从报告重选。
            var pv = previews[seq] || {};
            if (!Array.isArray(pv.paths) || pv.paths.length === 0) {
              failed++; toast(t('rep.typeFailed', { label: labels[seq], msg: t('rep.noPreviewPaths') }), 'err');
              seq++; nextExec(); return;
            }
            var body={type: types[seq], paths: pv.paths, dryRun: false};
            if (pv.planId) body.planId = pv.planId;
            if(doRp && seq===0) body.restorePoint=true;
            api('/api/clean', body).then(function(j){
              if (j.partial) { failed++; toast(t('rep.bulkPartial', { label: labels[seq], note: j.note || '' }), 'err'); }
              else if (j.restorePointWarning) { toast(t('rep.restorePointWarn', { msg: j.restorePointWarning }), 'err'); }
              seq++; nextExec();
            }).catch(function(e){ failed++; toast(t('rep.typeFailed', { label: labels[seq], msg: fmtCleanError(e) }),'err'); seq++; nextExec(); });
          }
          nextExec();
        });
        return;
      }
      api('/api/clean', {type: types[idx], paths: [], dryRun: true}).then(function(j){
        var pvPaths = Array.isArray(j.paths) ? j.paths : (j.result && Array.isArray(j.result.paths) ? j.result.paths : []);
        previews.push({ note: j.note || '', estBytes: j.estBytes || 0, paths: pvPaths, planId: j.planId || null });
        if (!pvPaths.length) {
          failedPreview = true;
          toast(t('rep.previewFailed', { msg: t('rep.noPreviewPaths') }), 'err');
          return;
        }
        idx++; nextPreview();
      }).catch(function(e){ failedPreview = true; toast(t('rep.previewFailed', { msg: e.message }), 'err'); });
    }
    nextPreview();
  }

  /* ---------- Tab：重复文件 ---------- */
  function renderDupesPane(rep) {
    var box = $('rtab-dupes');
    box.innerHTML = '';
    var dup = findSugg(rep, 'duplicates');
    var groups = dup ? (dup.groups || []) : [];
    var cov = rep.summary && rep.summary.dupScan ? rep.summary.dupScan : null;

    var info = el('div', 'notice');
    var covTxt = cov
      ? t('rep.dupCoverage') + (cov.userZoneSeen ? t('rep.dupCoverageUser') : t('rep.dupCoverageNoUser')) + t('rep.dupCoverageWide', { n: cov.wideCandidates || 0 })
      : '';
    info.innerHTML = esc(covTxt) + ' <a href="#" id="dupGoDeep" style="color:var(--accent,#4d9fff)">' + esc(t('rep.dupGoDeep')) + '</a>';
    box.appendChild(info);
    box.querySelector('#dupGoDeep').addEventListener('click', function (e) { e.preventDefault(); DC.switchView('dedup'); });

    if (!groups.length) { box.appendChild(el('div', 'notice', t('rep.dupNone'))); return; }

    var save = groups.reduce(function (a, g) { return a + (g.removable || []).reduce(function (x, p) { return x + (g.size || 0); }, 0); }, 0);
    var head = el('div', 'row gap');
    head.appendChild(el('div', 'card-title', t('rep.dupeSummaryTitle', { label: t('sugg.duplicates'), n: groups.length, bytes: fmtBytes(save) })));
    var allBtn = el('button', 'btn small danger', t('rep.dupCleanAll'));
    allBtn.disabled = isHistorical();
    allBtn.onclick = function () { cleanByType('duplicates', t('sugg.duplicates')); };
    head.appendChild(allBtn);
    box.appendChild(head);

    var tbl = el('table');
    tbl.innerHTML = '<tr><th>' + esc(t('rep.keep')) + '</th><th>' + esc(t('rep.removeCopies')) + '</th><th></th></tr>';
    groups.slice(0, 50).forEach(function (g) {
      var tr = el('tr');
      tr.innerHTML = '<td class="mono-list" style="max-width:340px;overflow:hidden;text-overflow:ellipsis">' + esc(g.keep || '') + '</td>' +
        '<td>' + (g.removable || []).length + ' × ' + fmtBytes(g.size) + (g.scope === 'wide' ? ' <span class="muted">' + esc(t('rep.scopeWideTag')) + '</span>' : '') + '</td>' +
        '<td class="muted">' + esc((g.removable || []).slice(0, 2).join('　')) + ((g.removable || []).length > 2 ? ' …' : '') + '</td>';
      tbl.appendChild(tr);
    });
    box.appendChild(tbl);

    // Deep dedup inline (advanced logic inside report tab)
    var deepWrap = el('div', 'card');
    deepWrap.appendChild(el('div', 'card-title', t('rep.deepTitle')));
    var deepBtn = el('button', 'btn primary', t('rep.deepBtn'));
    deepBtn.dataset.action = 'deep-dedup';
    var deepInfo = el('div', 'muted', esc(t('rep.deepScope', { roots: ((rep.summary && rep.summary.roots) || []).join('、') })));
    deepWrap.appendChild(deepInfo);
    deepWrap.appendChild(deepBtn);
    var deepRes = el('div', '');
    deepWrap.appendChild(deepRes);
    box.appendChild(deepWrap);

    deepBtn.onclick = function(){
      deepBtn.disabled = true; deepBtn.textContent = t('rep.deepRunning');
      deepRes.innerHTML = '';
      deepRes.appendChild(el('div', 'notice', t('rep.deepScanning')));
      var roots = (rep.summary && rep.summary.roots) || S.lastScanRoots;
      api('/api/dedup', { roots: roots }).then(function(j){
        deepBtn.disabled = false; deepBtn.textContent = t('rep.deepBtn');
        deepRes.innerHTML = '';
        if (!j.groups || !j.groups.length) { deepRes.appendChild(el('div', 'notice', t('rep.deepDone'))); return; }
        var save2 = j.groups.reduce(function(a,g){ return a + (g.size||0)*Math.max(0,((g.files||[]).length-1)); },0);
        deepRes.appendChild(el('div', 'muted', t('rep.deepFound', { n: j.groups.length, bytes: fmtBytes(save2) })));
        var tbl2 = el('table');
        tbl2.innerHTML = '<tr><th>' + esc(t('rep.colSize')) + '</th><th>' + esc(t('rep.colFiles')) + '</th><th>' + esc(t('rep.colFilesTop3')) + '</th><th></th></tr>';
        j.groups.slice(0,30).forEach(function(g){
          var tr = el('tr');
          var hardBtn2 = el('button', 'btn small good', t('rep.hardlink'));
          hardBtn2.dataset.action = 'hardlink-one';
          hardBtn2.disabled = isHistorical();
          hardBtn2.onclick = function(){
            var gPaths = (g.files || []).map(function (f) { return (f && typeof f === 'object') ? f.path : f; }).filter(Boolean);
            // R1（v0.40.0）：逐组硬链接先 dry-run 预览拿一次性 planId，确认后带 planId 执行。
            hardBtn2.disabled = true;
            api('/api/dedup', { roots: roots, hardlink: true, groups: [g], dryRun: true }).then(function(pv){
              hardBtn2.disabled = false;
              confirmModal(t('rep.hardlinkModalTitle'), '<p>' + esc(t('rep.hardlinkModalBody', { roots: (roots||[]).join('、') })) + '</p>' + pathListHtml(gPaths, 10), t('common.run'), function(){
                hardBtn2.disabled = true;
                api('/api/dedup', { roots: roots, hardlink: true, groups: [g], dryRun: false, planId: pv.planId }).then(function(r){
                  hardBtn2.disabled = false;
                  if (r.dryRun) { toast(t('rep.previewOnly', { n: r.hardlinked }), ''); return; }
                  var msg = '✔ ' + t('rep.merged', { n: r.hardlinked || 0 }) + (r.failed ? t('rep.failedN', { n: r.failed }) : '') + (r.refused ? t('rep.refusedN', { n: r.refused }) : '');
                  toast(msg, (r.failed || r.refused) ? 'err' : 'ok');
                }).catch(function(e){ hardBtn2.disabled = false; toast('✗ ' + e.message,'err'); });
              });
            }).catch(function(e){ hardBtn2.disabled = false; toast('✗ ' + e.message,'err'); });
          };
          tr.innerHTML = '<td>' + fmtBytes(g.size) + (g.crossVolume ? ' <span class="muted">' + esc(t('dedup.crossVolume')) + '</span>' : '') + '</td><td>' + (g.files||[]).length + '</td><td>' + (g.files||[]).slice(0,3).map(function (f) { return esc(f && f.path != null ? f.path : f); }).join('<br>') + '</td>';
          var td = el('td', ''); td.appendChild(hardBtn2); tr.appendChild(td);
          tbl2.appendChild(tr);
        });
        deepRes.appendChild(tbl2);
      }).catch(function(e){
        deepBtn.disabled = false; deepBtn.textContent = t('rep.deepBtn');
        deepRes.innerHTML = '';
        var errBox = el('div', 'notice');
        errBox.style.color = 'var(--danger)';
        errBox.setAttribute('role', 'alert');
        errBox.textContent = t('rep.deepFailed', { msg: e.message });
        deepRes.appendChild(errBox);
      });
    };
  }

  /* ---------- Tab：整理建议 ---------- */
  function renderOrganizePane(rep) {
    var box = $('rtab-organize');
    box.innerHTML = '';
    var oc = rep.organizeCandidates || [];
    var looseItems = [];
    for (const s of (rep.suggestions || [])) {
      if (s.type === 'organize-folders') for (const it of (s.items || [])) looseItems.push(it);
    }
    if (!oc.length && !looseItems.length) {
      box.appendChild(el('div', 'notice', t('rep.orgNone')));
      return;
    }
    var goBtn = el('button', 'btn primary', t('rep.orgGo'));
    goBtn.onclick = function () { DC.switchView('organize'); };
    box.appendChild(goBtn);

    var card = el('div', 'card');
    card.appendChild(el('div', 'card-title', t('sugg.organize-folders') + ' — ' + (oc.length || looseItems.length)));
    var items = oc.length ? oc.map(function (c) { return { path: c.path, bytes: c.bytes, extra: c.cat }; })
      : looseItems.filter(function (it) { return it.kind !== 'program'; }).map(function (it) { return { path: it.path, bytes: it.bytes, extra: it.cat }; });
    addItemList(card, items.slice(0, 30));
    box.appendChild(card);
  }

  function addItemList(body, items) {
    var list = el('div', 'item-list');
    items.forEach(function (it) {
      var line = el('div', 'item-line');
      line.innerHTML = '<span class="item-path">' + esc(it.path) + (it.extra ? ' <span class="muted">(' + esc(it.extra) + ')</span>' : '') + '</span>' +
        '<span class="item-bytes">' + fmtBytes(it.bytes) + '</span>';
      list.appendChild(line);
    });
    body.appendChild(list);
  }

  /* clean with two-step confirm (preview → execute) */
  function cleanByType(type, label, opts) {
    if (isHistorical()) { toast(t('rep.historicalDisabled'), 'err'); return; }
    var isRecycle = type === 'recycle-bin';
    var olderThan = opts && opts.olderThan;
    var cursor = opts && opts.cursor;
    var payload = { type: type, paths: [], dryRun: true };
    if (olderThan) payload.olderThan = olderThan;
    if (cursor) payload.cursor = cursor;
    var previewHint = isRecycle
      ? t('rep.recyclePermanentWarn')
      : t('rep.cleanPreviewHint');
    confirmModal(t('rep.cleanPreviewTitle', { label: label || type }), previewHint, t('common.preview'), function () {
      api('/api/clean', payload).then(function (j) {
        var note = j.note || (j.result && j.result.note) || '';
        var previewPaths = Array.isArray(j.paths) ? j.paths
          : (j.result && Array.isArray(j.result.paths) ? j.result.paths : []);
        // v0.19：候选超过单批 500 项时后端返回 nextCursor/remaining/truncated；执行完本批后
        // 提供「继续清理」入口（用 nextCursor 重新预览下一批）。
        var previewNextCursor = j.nextCursor || null;
        var previewRemaining = (typeof j.remaining === 'number') ? j.remaining : 0;
        var previewTotal = (typeof j.totalCount === 'number') ? j.totalCount : previewPaths.length;
        var previewPlanId = j.planId || null;
        if (!isRecycle && previewPaths.length === 0) {
          toast(t('rep.previewFailed', { msg: t('rep.noPreviewPaths') }), 'err');
          return;
        }
        // 预览与执行必须针对同一份计划：把预览返回的路径原样带回执行，
        // 而不是让服务端在两次请求之间各自重新提取（用户可能在此期间换了报告）。
        var pathList = pathListHtml(previewPaths, 15);
        var body2, okLabel;
        if (isRecycle) {
          body2 = '<p>' + esc(note) + '</p><p class="muted" style="color:var(--danger)">' + esc(t('rep.recycleIrreversible')) + '</p>' +
            '<label style="display:flex;align-items:center;gap:6px;margin-top:8px"><input type="checkbox" id="rbConfirm"> ' + esc(t('rep.rbConfirm')) + '</label>';
          okLabel = t('rep.rbDeleteBtn');
        } else {
          body2 = '<p>' + esc(j.estBytes != null
            ? t('rep.dryRunNote', { note: j.note || '', bytes: fmtBytes(j.estBytes) })
            : t('rep.dryRunNoteNoBytes', { note: j.note || '' })) +
            '</p>' + pathList +
            ((j.truncated || previewNextCursor)
              ? '<p class="muted">' + esc(t('rep.truncatedNote', { total: previewTotal, batch: previewPaths.length, remaining: previewRemaining })) + '</p>'
              : '') +
            '<p class="muted">' + esc(t('rep.cleanConfirmAgain')) + '</p>' +
            '<label style="display:flex;align-items:center;gap:6px;margin-top:8px"><input type="checkbox" id="rpCheck" checked> ' + esc(t('rep.restorePointCheck')) + '</label>';
          okLabel = t('common.run');
        }
        confirmModal(t('rep.cleanConfirmTitle', { label: label || type }), body2, okLabel, function () {
          var doRp = false;
          try { var c = document.getElementById('rpCheck'); if (c) doRp = c.checked; } catch(e) {}
          if (isRecycle) {
            var rc = null; try { rc = document.getElementById('rbConfirm'); } catch(e) {}
            if (!rc || !rc.checked) { toast(t('rep.rbMustCheck'), 'err'); return; }
          }
          var body2payload = { type: type, paths: isRecycle ? [] : previewPaths, dryRun: false };
          if (previewPlanId) body2payload.planId = previewPlanId;
          if (olderThan) body2payload.olderThan = olderThan;
          if (cursor) body2payload.cursor = cursor;
          if (doRp && !isRecycle) body2payload.restorePoint = true;
          api('/api/clean', body2payload).then(function (r) {
            // 预计 vs 实际：estBytes 是预估；logicalRemovedBytes/freedBytes 是原路径逻辑量；
            // 卷可用空间净变化单独看 space（未知时不推算）。
            var logical = (r.logicalRemovedBytes != null) ? r.logicalRemovedBytes : r.freedBytes;
            var cmp = (r.estBytes != null && logical != null)
              ? t('rep.freedCompare', { est: fmtBytes(r.estBytes), real: fmtBytes(logical) }) : '';
            if (r.partial || (r.failedPaths && r.failedPaths.length)) {
              toast(t('rep.partialDone', { note: r.note || '' }) + cmp, 'err');
            } else toast('✔ ' + (r.note || t('rep.cleanDefaultNote')) + cmp, 'ok');
            if (r.freedBytesPartial) toast(t('rep.partialMeasure'), 'err');
            if (r.restorePointWarning) toast(t('rep.restorePointWarn', { msg: r.restorePointWarning }), 'err');
            toast(t('msg.staleStats'), '');
            if (!isRecycle && previewNextCursor) {
              confirmModal(t('rep.continueTitle', { remaining: previewRemaining }),
                '<p>' + esc(t('rep.continueBody', { remaining: previewRemaining })) + '</p>',
                t('rep.continueBtn'), function () {
                  var nextOpts = { cursor: previewNextCursor };
                  if (olderThan) nextOpts.olderThan = olderThan;
                  cleanByType(type, label, nextOpts);
                }, false);
            }
          }).catch(function (e) { toast('✗ ' + fmtCleanError(e), 'err'); });
        }, isRecycle);
        if (isRecycle) {
          // 不可逆确认：未勾选前禁用确认按钮（点击无效果），勾选后才允许提交。
          var rbCk = document.getElementById('rbConfirm');
          var okBtn = $('modalOk');
          if (rbCk && okBtn) {
            okBtn.disabled = !rbCk.checked;
            rbCk.addEventListener('change', function () { okBtn.disabled = !rbCk.checked; });
          }
        }
      }).catch(function (e) { toast(e.message, 'err'); });
    }, false);
  }

  DC.homeReport = {
    renderCleanCenter: renderCleanCenter,
    renderDupesPane: renderDupesPane,
    renderOrganizePane: renderOrganizePane
  };
})();
