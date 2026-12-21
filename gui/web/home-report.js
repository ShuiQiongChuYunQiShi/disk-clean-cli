'use strict';
/* disk-clean GUI frontend: HOME report panes — clean center, duplicates,
   organize suggestions, and the shared clean-by-type flow. */
(function () {
  var DC = window.DC;
  var $ = DC.$, el = DC.el, esc = DC.esc, fmtBytes = DC.fmtBytes;
  var api = DC.api, toast = DC.toast, confirmModal = DC.confirmModal, t = DC.t;
  var S = DC.state;

  function findSugg(rep, type) { return DC.home.findSugg(rep, type); }

  /* ---------- Tab：清理中心 ---------- */
  function renderCleanCenter(rep) {
    var box = $('rtab-clean');
    box.innerHTML = '';
    box.appendChild(el('div', 'notice', t('rep.cleanHint')));

    var defs = [
      { type: 'junk-temp', badge: 'sugg.junk-temp', title: t('sugg.junk-temp') },
      { type: 'empty-dirs', badge: 'sugg.empty-dirs', title: t('sugg.empty-dirs') },
      { type: 'stale-large', badge: 'sugg.stale-large', title: t('sugg.stale-large') }
    ];
    defs.forEach(function (def) {
      var s = findSugg(rep, def.type);
      var card = el('div', 'card clean-card');
      var head = el('div', 'row gap');
      head.innerHTML = '<span class="sugg-badge">' + esc(t(def.badge)) + '</span>' +
        (s && s.estBytes ? '<span class="est-bytes">≈' + fmtBytes(s.estBytes) + '</span>' : '');
      var btn = el('button', 'btn small primary', t('rep.cleanBtn'));
      btn.disabled = !s;
      btn.onclick = function () {
        btn.disabled = true; btn.textContent = t('rep.cleaning');
        cleanByType(def.type, def.title);
        setTimeout(function () { btn.disabled = false; btn.textContent = t('rep.cleanBtn'); }, 1500);
      };
      head.appendChild(btn);
      card.appendChild(head);
      if (s) {
        var paths = [];
        if (def.type === 'junk-temp' && Array.isArray(s.paths)) paths = s.paths;
        else if (def.type === 'empty-dirs') paths = (rep.emptyDirSample || []).slice(0, 200);
        else if (def.type === 'stale-large') paths = (s.items || []).map(function (it) { return it.path; });
        if (paths.length) {
          var list = el('div', 'item-list collist');
          paths.slice(0, 8).forEach(function (p) { list.appendChild(el('div', 'item-line', '<span class="item-path">' + esc(p) + '</span>')); });
          if (paths.length > 8) list.appendChild(el('div', 'muted', '… 共 ' + paths.length + ' 项'));
          card.appendChild(list);
        }
        if (s.note) card.appendChild(el('div', 'muted', esc(s.note)));
      } else {
        card.appendChild(el('div', 'muted', t('msg.noReport')));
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
    rbBtn.disabled = !rb;
    rbBtn.onclick = function () { cleanByType('recycle-bin', t('sugg.recycle-bin')); };
    rbHead.appendChild(rbBtn);
    rbCard.appendChild(rbHead);
    rbCard.appendChild(el('div', 'muted', '⚠ 清空后不可恢复，执行前会二次确认。'));
    box.appendChild(rbCard);

    // 一键全清（仅低风险）：合并预览 junk-temp + empty-dirs → 单次确认 → 顺序执行
    var bulkCard = el('div', 'card');
    bulkCard.appendChild(el('div', 'card-title', '一键全清（仅低风险）'));
    bulkCard.appendChild(el('div', 'muted', '自动清理「临时/缓存 + 空目录」两类（低风险）。中/高风险项需逐项确认，已分别在上方卡片列出。'));
    var bulkBtn = el('button', 'btn primary', '一键全清（低风险）');
    bulkBtn.onclick = function(){ bulkLowRiskClean(); };
    bulkCard.appendChild(bulkBtn);
    box.appendChild(bulkCard);

    // 回收站恢复（仅本工具清理项）
    var rbRestoreCard = el('div', 'card');
    rbRestoreCard.appendChild(el('div', 'card-title', '回收站恢复（仅本工具清理项）'));
    var rbListBtn = el('button', 'btn small', '查看可恢复项');
    var rbRestoreBox = el('div', 'recycle-restore-box');
    rbRestoreCard.appendChild(rbListBtn);
    rbRestoreCard.appendChild(rbRestoreBox);
    box.appendChild(rbRestoreCard);
    rbListBtn.onclick = function(){
      rbRestoreBox.innerHTML = '<div class="notice">读取回收站…</div>';
      api('/api/recycle/list').then(function(j){
        var items = j.items || [];
        rbRestoreBox.innerHTML = '';
        if (!items.length) { rbRestoreBox.appendChild(el('div','notice','暂无本工具清理的可恢复项（或回收站已清空）')); return; }
        var info = el('div','muted','共 ' + items.length + ' 项（总计 ' + j.total + ' 项，匹配本工具 ' + j.matched + ' 项），勾选后恢复');
        rbRestoreBox.appendChild(info);
        var list = el('div','item-list collist');
        var checks = [];
        items.slice(0,100).forEach(function(it){
          var line = el('div','item-line');
          var cb = el('input',''); cb.type='checkbox'; cb.checked=false; cb.value=it.key;
          checks.push(cb);
          line.appendChild(cb);
          line.appendChild(document.createTextNode(' ' + it.originalPath + ' (' + fmtBytes(it.size) + ' · ' + (it.deletedAt||'').slice(0,10) + ')'));
          list.appendChild(line);
        });
        rbRestoreBox.appendChild(list);
        var doBtn = el('button','btn small primary','恢复所选');
        doBtn.onclick = function(){
          var keys = checks.filter(function(c){return c.checked;}).map(function(c){return c.value;});
          if (!keys.length) { toast('请先勾选要恢复的项'); return; }
          confirmModal('确认恢复', '<p>将恢复 ' + keys.length + ' 项到原路径（同名自动改名）。</p>', t('common.confirm'), function(){
            api('/api/recycle/restore', {keys: keys, dryRun: false}).then(function(r){
              toast('✔ 已恢复 ' + (r.restored||0) + ' 项','ok');
              rbRestoreBox.innerHTML='';
            }).catch(function(e){ toast(e.message,'err'); });
          });
        };
        rbRestoreBox.appendChild(doBtn);
      }).catch(function(e){ rbRestoreBox.innerHTML='<div class="notice" style="color:var(--danger)">读取失败：'+esc(e.message)+'</div>'; });
    };
  }

  function bulkLowRiskClean(){
    var types = ['junk-temp','empty-dirs'];
    var labels = [t('sugg.junk-temp'), t('sugg.empty-dirs')];
    var previews = [];
    var idx = 0;
    function nextPreview(){
      if (idx >= types.length) {
        var note = previews.map(function(p,i){ return esc(labels[i]) + '：' + esc(p.note||'') + (p.estBytes?' ≈'+fmtBytes(p.estBytes):''); }).join('<br>');
        confirmModal('一键全清（低风险）— 确认执行', '<p>'+note+'</p><p class="muted">将按顺序执行两类清理（移入回收站，可恢复）。全部写入审计日志。</p><label style="display:flex;align-items:center;gap:6px;margin-top:8px"><input type="checkbox" id="rpBulk" checked> 创建系统还原点</label>', t('common.run'), function(){
          var doRp=false; try{var c=document.getElementById('rpBulk'); if(c) doRp=c.checked;}catch(e){}
          var seq=0, failed=0;
          function nextExec(){
            if(seq>=types.length){
              if (failed) toast('⚠ 低风险清理未全部完成：' + failed + ' 类失败，请查看错误提示', 'err');
              else { toast('✔ 低风险清理完成', 'ok'); toast(t('msg.staleStats'),''); }
              return;
            }
            var body={type: types[seq], paths: [], dryRun: false};
            if(doRp && seq===0) body.restorePoint=true;
            api('/api/clean', body).then(function(j){
              if (j.partial) { failed++; toast('⚠ ' + labels[seq] + ' 部分完成：' + (j.note||''), 'err'); }
              else if (j.restorePointWarning) { toast('⚠ 还原点：' + j.restorePointWarning, 'err'); }
              seq++; nextExec();
            }).catch(function(e){ failed++; toast('✗ '+labels[seq]+': '+e.message,'err'); seq++; nextExec(); });
          }
          nextExec();
        });
        return;
      }
      api('/api/clean', {type: types[idx], paths: [], dryRun: true}).then(function(j){ previews.push(j); idx++; nextPreview(); }).catch(function(e){ previews.push({note: '预览失败：' + e.message, estBytes:0}); idx++; nextPreview(); });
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
      ? t('rep.dupCoverage') + (cov.userZoneSeen ? '用户区目录' : '无用户区（数据盘）') + ' + 扫描根浅层扩展（' + (cov.wideCandidates || 0) + ' 候选）'
      : '';
    info.innerHTML = esc(covTxt) + ' <a href="#" id="dupGoDeep" style="color:var(--accent,#4d9fff)">' + esc(t('rep.dupGoDeep')) + '</a>';
    box.appendChild(info);
    box.querySelector('#dupGoDeep').addEventListener('click', function (e) { e.preventDefault(); DC.switchView('dedup'); });

    if (!groups.length) { box.appendChild(el('div', 'notice', t('rep.dupNone'))); return; }

    var save = groups.reduce(function (a, g) { return a + (g.removable || []).reduce(function (x, p) { return x + (g.size || 0); }, 0); }, 0);
    var head = el('div', 'row gap');
    head.appendChild(el('div', 'card-title', t('sugg.duplicates') + ' — ' + groups.length + ' 组 · 可释放 ≈' + fmtBytes(save)));
    var allBtn = el('button', 'btn small danger', t('rep.dupCleanAll'));
    allBtn.onclick = function () { cleanByType('duplicates', t('sugg.duplicates')); };
    head.appendChild(allBtn);
    box.appendChild(head);

    var tbl = el('table');
    tbl.innerHTML = '<tr><th>' + esc(t('rep.keep')) + '</th><th>' + esc(t('rep.removeCopies')) + '</th><th></th></tr>';
    groups.slice(0, 50).forEach(function (g) {
      var tr = el('tr');
      tr.innerHTML = '<td class="mono-list" style="max-width:340px;overflow:hidden;text-overflow:ellipsis">' + esc(g.keep || '') + '</td>' +
        '<td>' + (g.removable || []).length + ' × ' + fmtBytes(g.size) + (g.scope === 'wide' ? ' <span class="muted">(浅层)</span>' : '') + '</td>' +
        '<td class="muted">' + esc((g.removable || []).slice(0, 2).join('　')) + ((g.removable || []).length > 2 ? ' …' : '') + '</td>';
      tbl.appendChild(tr);
    });
    box.appendChild(tbl);

    // Deep dedup inline (advanced logic inside report tab)
    var deepWrap = el('div', 'card');
    deepWrap.appendChild(el('div', 'card-title', '深度全盘查重（全盘哈希，排除系统/程序目录）'));
    var deepBtn = el('button', 'btn primary', '开始深度查重（可能需数分钟）');
    var deepInfo = el('div', 'muted', esc('范围：' + ((rep.summary && rep.summary.roots) || []).join('、')));
    deepWrap.appendChild(deepInfo);
    deepWrap.appendChild(deepBtn);
    var deepRes = el('div', '');
    deepWrap.appendChild(deepRes);
    box.appendChild(deepWrap);

    deepBtn.onclick = function(){
      deepBtn.disabled = true; deepBtn.textContent = '深度查重中…';
      deepRes.innerHTML = '<div class="notice">全盘哈希扫描中（head/tail 两阶段，可能需数分钟）…</div>';
      var roots = (rep.summary && rep.summary.roots) || S.lastScanRoots;
      api('/api/dedup', { roots: roots }).then(function(j){
        deepBtn.disabled = false; deepBtn.textContent = '开始深度查重（可能需数分钟）';
        if (!j.groups || !j.groups.length) { deepRes.innerHTML = '<div class="notice">未发现重复文件</div>'; return; }
        var save2 = j.groups.reduce(function(a,g){ return a + (g.size||0)*Math.max(0,((g.files||[]).length-1)); },0);
        deepRes.innerHTML = '<div class="muted">发现 ' + j.groups.length + ' 组 · 可节省 ≈' + fmtBytes(save2) + '</div>';
        var tbl2 = el('table');
        tbl2.innerHTML = '<tr><th>大小</th><th>文件数</th><th>文件（前3）</th><th></th></tr>';
        j.groups.slice(0,30).forEach(function(g){
          var tr = el('tr');
          var hardBtn2 = el('button', 'btn small good', '硬链接');
          hardBtn2.onclick = function(){
            confirmModal('硬链接合并', '<p>保留每组 1 个原件，其余转为硬链接（同卷内），可回滚。范围：' + esc((roots||[]).join('、')) + '</p>', t('common.run'), function(){
              hardBtn2.disabled = true;
              api('/api/dedup', { roots: roots, hardlink: true, groups: [g], dryRun: false }).then(function(r){
                hardBtn2.disabled = false;
                if (r.dryRun) { toast('仅预览：将合并 ' + r.hardlinked + ' 个（未执行）', ''); return; }
                toast('✔ 合并 ' + (r.hardlinked||0) + ' 个' + (r.failed ? '，失败 ' + r.failed + ' 个' : '') + (r.refused ? '，拒绝 ' + r.refused + ' 个' : ''), (r.failed || r.refused) ? 'err' : 'ok');
              }).catch(function(e){ hardBtn2.disabled = false; toast('✗ ' + e.message,'err'); });
            });
          };
          tr.innerHTML = '<td>' + fmtBytes(g.size) + '</td><td>' + (g.files||[]).length + '</td><td>' + (g.files||[]).slice(0,3).map(function (f) { return esc(f && f.path != null ? f.path : f); }).join('<br>') + '</td>';
          var td = el('td', ''); td.appendChild(hardBtn2); tr.appendChild(td);
          tbl2.appendChild(tr);
        });
        deepRes.appendChild(tbl2);
      }).catch(function(e){ deepBtn.disabled = false; deepBtn.textContent = '开始深度查重'; deepRes.innerHTML = '<div class="notice" style="color:var(--danger)">失败：' + esc(e.message) + '</div>'; });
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
    card.appendChild(el('div', 'card-title', t('sugg.organize-folders') + ' — ' + (oc.length || looseItems.length) + ' 项'));
    var items = oc.length ? oc.map(function (c) { return { path: c.path, bytes: c.bytes, extra: c.cat }; })
      : looseItems.filter(function (it) { return it.kind !== 'program'; }).map(function (it) { return { path: it.path, bytes: it.bytes, extra: it.cat }; });
    addItemList(card, items.slice(0, 30));
    box.appendChild(card);
  }

  function binBytes(rep) {
    var j = (rep.junk || []).find(function (x) { return x.label === '回收站'; });
    return j ? j.bytes : 0;
  }

  function suggestionCard(type, label) {
    var root = el('div', 'card sugg-card');
    var title = el('div', 'sugg-title');
    title.innerHTML = '<span class="sugg-badge">' + esc(DC.home.suggestionBadge(type)) + '</span><span>' + esc(label) + '</span>';
    var action = el('button', 'btn small sugg-action', t('sugg.view'));
    title.appendChild(action);
    var body = el('div', 'sugg-body');
    root.appendChild(title);
    root.appendChild(body);
    return { root: root, body: body, action: action };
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
  function buildItemListHtml(items) {
    return '<div class="item-list mono-list">' + items.map(function (it) {
      return '<div class="item-line"><span class="item-path">' + esc(it.path) + '</span><span class="item-bytes">' + fmtBytes(it.bytes) + '</span></div>';
    }).join('') + '</div>';
  }

  /* clean with two-step confirm (preview → execute) */
  function cleanByType(type, label) {
    var isRecycle = type === 'recycle-bin';
    var payload = { type: type, paths: [], dryRun: true };
    var previewHint = isRecycle
      ? '将永久清空回收站（不可恢复）——点击预览查看真实条目数与大小。'
      : '预览将执行（移入回收站，可恢复）。点击确认生成预览。';
    confirmModal('清理 ' + (label || type) + ' — 预览', previewHint, t('common.preview'), function () {
      api('/api/clean', payload).then(function (j) {
        var note = j.note || (j.result && j.result.note) || '';
        var body2, okLabel;
        if (isRecycle) {
          body2 = '<p>' + esc(note) + '</p><p class="muted" style="color:var(--danger)">此操作永久删除回收站全部内容，不可恢复。</p>' +
            '<label style="display:flex;align-items:center;gap:6px;margin-top:8px"><input type="checkbox" id="rbConfirm"> 我确认永久删除回收站全部内容，且知悉不可恢复</label>';
          okLabel = '永久删除';
        } else {
          body2 = '<p>' + esc((j.note || '') + (j.estBytes != null ? '（dry-run，' + fmtBytes(j.estBytes) + '）' : '（dry-run）')) +
            '</p><p class="muted">再次确认后才会真正执行。全部操作写入审计日志。</p>' +
            '<label style="display:flex;align-items:center;gap:6px;margin-top:8px"><input type="checkbox" id="rpCheck" checked> 创建系统还原点（推荐，清理前自动创建）</label>';
          okLabel = t('common.run');
        }
        confirmModal('确认执行 ' + (label || type), body2, okLabel, function () {
          var doRp = false;
          try { var c = document.getElementById('rpCheck'); if (c) doRp = c.checked; } catch(e) {}
          if (isRecycle) {
            var rc = null; try { rc = document.getElementById('rbConfirm'); } catch(e) {}
            if (!rc || !rc.checked) { toast('请先勾选确认永久删除', 'err'); return; }
          }
          var body2payload = { type: type, paths: [], dryRun: false };
          if (doRp && !isRecycle) body2payload.restorePoint = true;
          api('/api/clean', body2payload).then(function (r) {
            if (r.result && r.result.partial) toast('⚠ 部分完成：' + (r.note || ''), 'err');
            else toast('✔ ' + (r.note || '清理完成'), 'ok');
            if (r.restorePointWarning) toast('⚠ 还原点：' + r.restorePointWarning, 'err');
            toast(t('msg.staleStats'), '');
          }).catch(function (e) { toast('✗ ' + e.message, 'err'); });
        }, isRecycle);
      }).catch(function (e) { toast(e.message, 'err'); });
    }, false);
  }

  DC.homeReport = {
    renderCleanCenter: renderCleanCenter,
    renderDupesPane: renderDupesPane,
    renderOrganizePane: renderOrganizePane
  };
})();
