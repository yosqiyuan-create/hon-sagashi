/* 本探し by Urushihara - app.js（画面） */
(function () {
  'use strict';
  var L = window.HonLib;
  var STORE_KEY = 'honSagashi.books.v1';
  var SHELL = ['./', 'index.html', 'style.css', 'lib.js', 'app.js', 'manifest.webmanifest'];

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------------------------------------------------------------- エラー表示（全文＋コピー）
  function showError(err) {
    $('errorText').textContent = L.describeError(err);
    $('errorPanel').hidden = false;
  }
  function hideError() { $('errorPanel').hidden = true; }
  window.addEventListener('error', function (e) { showError(e.error || new Error(e.message)); });
  window.addEventListener('unhandledrejection', function (e) { showError(e.reason || new Error('unhandledrejection')); });

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* 下の方法を試す */ }
    var ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }

  // ---------------------------------------------------------------- チェックリスト（端末内 localStorage）
  var books = [];
  function loadBooks() {
    try {
      var t = localStorage.getItem(STORE_KEY);
      if (!t) return [];
      var d = JSON.parse(t);
      return Array.isArray(d) ? d : [];
    } catch (e) { showError(e); return []; }
  }
  function saveBooks() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(books)); } catch (e) { showError(e); }
    updateCount();
  }
  function updateCount() { $('count').textContent = String(books.length); }
  function findBook(item) {
    var k = L.bookKey(item);
    for (var i = 0; i < books.length; i++) if (L.bookKey(books[i]) === k) return i;
    return -1;
  }

  // ---------------------------------------------------------------- 検索
  var searcher = L.createSearcher({
    fetch: function (u, signal) { return signal ? fetch(u, { signal: signal }) : fetch(u); }, DOMParser: window.DOMParser,
    onStatus: function (m) { if (loading) setStatus(m || '検索中…'); }   // 混雑・再試行の状態を画面に出す
  });
  var current = null;
  var token = 0;
  var failed = false;
  var loading = false;
  var activeGroup = 'home';
  var firstLoad = false;

  function setStatus(t) { $('status').textContent = t; }

  function metaLine(b) {
    return [b.creator, b.publisher, b.year].filter(Boolean).join(' ・ ');
  }
  function badge(av) {
    var a = L.AVAILABILITY[av] || L.AVAILABILITY.unknown;
    return '<span class="badge ' + esc(av) + '">' + esc(a.label) + (av === 'personal' ? '※' : '') + '</span>';
  }
  function checkBtn(item, index) {
    var on = findBook(item) !== -1;
    return '<button type="button" class="btn small checkbtn' + (on ? ' on' : '') + '" data-index="' + index + '" aria-pressed="' + on + '">' +
      (on ? '✔ チェック済み' : '☆ チェック') + '</button>';
  }

  function renderResults() {
    var ul = $('results');
    ul.innerHTML = '';
    $('note').hidden = true;
    $('btnMore').hidden = true;
    $('groupTabs').hidden = true;
    $('endMsg').hidden = true;
    if (!current) return;
    var all = current.items;
    var counts = searcher.groupCounts(current);
    // タブ（グループ）。件数つき
    var tabs = '';
    L.GROUPS.forEach(function (g) {
      tabs += '<button type="button" role="tab" class="gtab' + (g.id === activeGroup ? ' active' : '') + '" data-group="' + g.id +
        '" aria-selected="' + (g.id === activeGroup) + '">' + esc(g.label) + '<b>' + counts[g.id] + '</b></button>';
    });
    $('groupTabs').innerHTML = tabs;
    $('groupTabs').hidden = !(all.length || counts.home || counts.library || counts.none);
    var items = [];
    all.forEach(function (it, i) { if (L.groupOf(it.availability) === activeGroup) items.push([it, i]); });
    var html = '';
    items.forEach(function (p) {
      var it = p[0];
      var on = findBook(it) !== -1;
      html += '<li class="card item' + (it.availability === 'library_only' ? ' dim' : '') + (on ? ' checked' : '') + '">' +
        badge(it.availability) +
        '<h3>' + esc(it.title) + '</h3>' +
        '<div class="meta">' + esc(metaLine(it)) + '</div>' +
        '<div class="foot">' +
        (it.ndl_url ? '<a href="' + esc(it.ndl_url) + '" target="_blank" rel="noopener">資料ページを開く</a>' : '<span></span>') +
        checkBtn(it, p[1]) + '</div></li>';
    });
    ul.innerHTML = html;
    var total = counts.home + counts.library + counts.none;
    if (loading) setStatus('検索中…');
    else if (failed) setStatus(all.length ? '一部の結果のみ表示しています（エラーの内容は上に表示）' : '');
    else if (stopped) setStatus(all.length ? '検索を止めました（' + all.length + '件を読み込み済み）' : '検索を止めました');
    else if (!all.length) setStatus('検索結果無し');
    else setStatus('全' + total + '件中 ' + all.length + '件を読み込み済み');
    var notes = [];
    if (current.fallback && all.length) notes.push('公開範囲で絞り込めなかったため、公開範囲は「不明」です。資料ページで確認してください。');
    if (items.some(function (p) { return p[0].availability === 'personal'; })) notes.push('※「個人送信」には図書館送信のみの資料も含まれます。資料ページで個人送信の可否を確認してください。');
    if (notes.length) { $('note').textContent = notes.join(' '); $('note').hidden = false; }
    var more = searcher.hasMoreIn(current, activeGroup);
    $('btnMore').hidden = loading || !all.length || !more;
    if (!loading && !failed && !stopped && all.length && !more) {
      // 押せるのに何も出ない状態にしない：行き止まりを明示する
      $('endMsg').textContent = items.length ? 'これ以上、検索結果はありません' : '検索結果無し';
      $('endMsg').hidden = false;
    }
  }

  var stopped = false;
  function setBusy(b) {
    loading = b;
    $('btnStop').hidden = !b;
    $('btnSearch').disabled = b;
    $('btnMore').disabled = b;
  }

  async function runSearch(more) {
    var my = ++token;
    failed = false;
    stopped = false;
    setBusy(true);
    renderResults();
    try {
      await searcher.loadMore(current);
    } catch (err) {
      if (my === token) {
        if (err && err.name === 'StopError') stopped = true;   // 自分で止めた：正常終了（エラーは出さない）
        else { failed = true; showError(err); }
      }
    } finally {
      if (my === token) {
        setBusy(false);
        if (firstLoad) { // 最初の検索では、結果のあるグループを開く
          firstLoad = false;
          var c = searcher.groupCounts(current);
          var has = {}; current.items.forEach(function (it) { has[L.groupOf(it.availability)] = 1; });
          if (!has.home) { var g = ['library', 'none'].filter(function (x) { return has[x]; })[0]; if (g) activeGroup = g; }
        }
        renderResults();
      }
    }
  }

  function doSearch() {
    var title = $('inTitle').value, creator = $('inCreator').value, any = $('inAny').value;
    if (!title.trim() && !creator.trim() && !any.trim()) { setStatus('書名・著者名・キーワードのどれかを入力してください'); return; }
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    hideError();
    current = searcher.start({ title: title, creator: creator, any: any });
    activeGroup = 'home';
    if (current.started) { renderResults(); return; }   // 同じ条件の検索は取り直さず、保持した結果を出す
    firstLoad = true;
    runSearch(false);
  }
  $('btnSearch').addEventListener('click', doSearch);
  $('btnStop').addEventListener('click', function () { if (loading) searcher.stop(); });
  // Enterキーで検索。ただし変換中（IMEの確定のEnter）では検索しない
  ['inTitle', 'inCreator', 'inAny'].forEach(function (id) {
    $(id).addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      doSearch();
    });
  });
  $('groupTabs').addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('button.gtab') : null;
    if (!b) return;
    activeGroup = b.getAttribute('data-group');
    renderResults();
  });
  $('btnMore').addEventListener('click', function () { if (current && !loading) runSearch(true); });

  $('results').addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('button.checkbtn') : null;
    if (!btn || !current) return;
    var item = current.items[parseInt(btn.getAttribute('data-index'), 10)];
    if (!item) return;
    var idx = findBook(item);
    if (idx === -1) books.push(L.makeBook(item));
    else books.splice(idx, 1);
    saveBooks();
    var on = idx === -1;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
    btn.textContent = on ? '✔ チェック済み' : '☆ チェック';
    var li = btn.closest('li');
    if (li) li.classList.toggle('checked', on);
    updateCount();
  });

  // ---------------------------------------------------------------- チェック一覧
  function renderList() {
    var box = $('checkList');
    box.innerHTML = '';
    $('listStatus').textContent = books.length ? (books.length + '冊') : 'チェックした本はありません';
    var html = '';
    L.GROUPS.forEach(function (g) {
      var group = [];
      L.AVAILABILITY_ORDER.forEach(function (av) {
        if (g.members.indexOf(av) === -1) return;
        books.forEach(function (b, i) { if (b.availability === av) group.push([b, i]); });
      });
      html += '<section class="group"><h2>' + esc(g.label) + '（' + group.length + '）</h2><ul class="list">';
      group.forEach(function (p) {
        var b = p[0], av = b.availability;
        html += '<li class="card item' + (av === 'library_only' ? ' dim' : '') + '">' + badge(av) +
          '<h3>' + esc(b.title) + '</h3><div class="meta">' + esc(metaLine(b)) + '</div>' +
          '<div class="foot">' +
          (b.ndl_url ? '<a href="' + esc(b.ndl_url) + '" target="_blank" rel="noopener">資料ページを開く</a>' : '<span></span>') +
          '<button type="button" class="btn small delbtn" data-index="' + p[1] + '">削除</button></div></li>';
      });
      html += '</ul></section>';
    });
    box.innerHTML = html;
  }

  $('checkList').addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('button.delbtn') : null;
    if (!btn) return;
    var i = parseInt(btn.getAttribute('data-index'), 10);
    var b = books[i];
    if (!b) return;
    if (!window.confirm('「' + b.title + '」をチェック一覧から外しますか？')) return;
    books.splice(i, 1);
    saveBooks();
    renderList();
    if (current) renderResults(); // 検索結果側の表示も更新
  });

  function stamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  async function doExport() {
    if (!books.length) { $('listStatus').textContent = '書き出す本がありません'; return; }
    var text = JSON.stringify(L.buildExport(books), null, 2);
    var name = 'hon-sagashi-' + stamp() + '.json';
    var file = new File([text], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] }); // 「ファイルに保存」などを選べる
        $('listStatus').textContent = books.length + '冊を書き出しました（' + name + '）';
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') { $('listStatus').textContent = '書き出しを中止しました'; return; }
        /* 共有できない時は、ダウンロードにする */
      }
    }
    var a = document.createElement('a');
    var url = URL.createObjectURL(file);
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    $('listStatus').textContent = books.length + '冊を書き出しました（' + name + '）';
  }
  $('btnExport').addEventListener('click', function () { doExport().catch(showError); });

  function readFile(file) {
    if (file.text) return file.text();
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result)); };
      r.onerror = function () { reject(r.error); };
      r.readAsText(file);
    });
  }
  $('btnImport').addEventListener('click', function () { $('fileImport').click(); });
  $('fileImport').addEventListener('change', function () {
    var f = this.files && this.files[0];
    var input = this;
    if (!f) return;
    readFile(f).then(function (text) {
      var m = L.mergeBooks(books, L.parseImport(text));
      books = m.books;
      saveBooks();
      renderList();
      if (current) renderResults();
      $('listStatus').textContent = m.added + '冊を追加しました（すでにある' + m.skipped + '冊はそのまま）';
    }).catch(showError).then(function () { input.value = ''; });
  });

  // ---------------------------------------------------------------- 画面切り替え・更新
  function show(which) {
    var list = which === 'list';
    $('viewSearch').hidden = list;
    $('viewList').hidden = !list;
    $('tabSearch').classList.toggle('active', !list);
    $('tabList').classList.toggle('active', list);
    if (list) { $('tabList').setAttribute('aria-current', 'page'); $('tabSearch').removeAttribute('aria-current'); renderList(); }
    else { $('tabSearch').setAttribute('aria-current', 'page'); $('tabList').removeAttribute('aria-current'); if (current) renderResults(); }
    window.scrollTo(0, 0);
  }
  $('tabSearch').addEventListener('click', function () { show('search'); });
  $('tabList').addEventListener('click', function () { show('list'); });

  async function doUpdate() {
    var b = $('btnUpdate');
    b.disabled = true; b.textContent = '更新中…';
    try {
      if ('serviceWorker' in navigator) {
        var regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(function (r) { return r.unregister(); }));
      }
      if (window.caches) {
        var ks = await caches.keys();
        await Promise.all(ks.map(function (k) { return caches.delete(k); }));
      }
      searcher.clearCache(); // 更新のときだけ、保持した検索結果を捨てる
      await Promise.all(SHELL.map(function (u) { return fetch(u, { cache: 'reload' }).catch(function () {}); }));
    } catch (e) { showError(e); }
    location.reload();
  }
  $('btnUpdate').addEventListener('click', function () { doUpdate(); });

  $('btnErrCopy').addEventListener('click', async function () {
    var b = this;
    var ok = await copyText($('errorText').textContent);
    b.textContent = ok ? '✓ コピーしました' : 'コピーできません（長押しで選択）';
    setTimeout(function () { b.textContent = 'コピー'; }, 1800);
  });
  $('btnErrClose').addEventListener('click', hideError);

  // ---------------------------------------------------------------- 起動
  document.title = '本探し by Urushihara v' + L.VERSION;
  $('appTitle').textContent = document.title;
  books = loadBooks();
  updateCount();
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(function () { /* 登録できなくても本体は動く */ });
  }
})();
