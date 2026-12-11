/* 本探し by Urushihara - lib.js
 * 画面に依存しない処理（API呼び出し・応答の解析・公開範囲の振り分け・JSON書き出し/読み込み）。
 * ブラウザでも Node（テスト）でも動く。外部ライブラリなし。有料API・スクレイピングは使わない。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HonLib = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var APP_ID = 'hon-sagashi';
  var VERSION = '1.0.8';
  var FORMAT_VERSION = 1; // Mac版「国会図書館」が読むJSONの形式番号

  // 国立国会図書館サーチ OpenSearch（公式・無料・APIキー不要）
  var API_URL = 'https://ndlsearch.ndl.go.jp/api/opensearch';
  var MEDIATYPE = 'digital';   // 資料形態＝デジタル（デジタルコレクション）
  var PAGE_SIZE = 20;          // 1回に取得する件数
  var MAX_IDX = 500;           // 仕様上、501件目以降は取得できない
  var MIN_INTERVAL_MS = 3000;  // 相手サーバーに負荷をかけないための、リクエスト間隔（最低3秒）
  var RETRY_429_WAIT_MS = 60000, RETRY_429_MAX = 2;   // HTTP 429：行列を止めて60秒間は何も投げず、自動で再開。最大2回待つ
  var RETRY_NET_WAIT_MS = 5000;                        // 通信失敗：5秒待って1回だけ再試行

  // 公開範囲。仕様書 附録3「コレクションコード・Access Rights一覧」のコードで絞り込んで振り分ける
  //   ARinternet = インターネット公開
  //   ARsoshin   = 国立国会図書館/図書館送信参加館・個人送信限定
  //   ARkannai   = 国立国会図書館内公開
  //   ARrekion   = 歴史的音源配信参加館内公開
  var RANGES = [
    { id: 'personal',     dpid: 'ARsoshin',          availability: 'personal' },
    { id: 'internet',     dpid: 'ARinternet',        availability: 'internet' },
    { id: 'library_only', dpid: 'ARkannai ARrekion', availability: 'library_only' }
  ];

  var AVAILABILITY = {
    internet:     { label: 'インターネット公開' },
    personal:     { label: '個人送信' },
    library_only: { label: '館内限定' },
    none:         { label: 'デジタル化なし' },
    unknown:      { label: '不明' }
  };
  // 結果の見せ方：3グループ（混ぜて一覧にしない）
  var GROUPS = [
    { id: 'home',    label: '自宅で見れる',       members: ['internet', 'personal'] },
    { id: 'library', label: '国会図書館内のみ',   members: ['library_only'] },
    { id: 'none',    label: 'デジタル化なし',     members: ['none', 'unknown'] }
  ];
  function groupOf(av) {
    for (var i = 0; i < GROUPS.length; i++) if (GROUPS[i].members.indexOf(av) !== -1) return GROUPS[i].id;
    return 'none';
  }
  var AVAILABILITY_ORDER = ['personal', 'internet', 'unknown', 'library_only', 'none'];

  function isAvailability(v) {
    return Object.prototype.hasOwnProperty.call(AVAILABILITY, v);
  }

  // ---------------------------------------------------------------- エラー
  function ApiError(message, details) {
    var e = new Error(message);
    e.name = 'ApiError';
    e.details = details || '';
    return e;
  }

  /** 画面に出す全文（コピーしてそのままClaudeに渡せる形）。 */
  function describeError(err) {
    var lines = ['【エラー】' + (err && err.name ? err.name : 'Error') + ': ' + (err && err.message ? err.message : String(err))];
    if (err && err.details) lines.push(String(err.details));
    if (err && err.stack && !(err.name === 'ApiError')) lines.push(String(err.stack));
    return lines.join('\n');
  }

  // ---------------------------------------------------------------- URL
  function buildUrl(p) {
    var q = [];
    function add(k, v) { if (v !== undefined && v !== null && String(v) !== '') q.push(k + '=' + encodeURIComponent(String(v))); }
    add('title', p.title);
    add('creator', p.creator);
    add('any', p.any);
    add('dpid', p.dpid);                 // 複数値は半角スペース区切り（OR）
    add('mediatype', p.mediatype === undefined ? MEDIATYPE : p.mediatype);
    add('cnt', p.cnt === undefined ? PAGE_SIZE : p.cnt);
    add('idx', p.idx === undefined ? 1 : p.idx);
    return API_URL + '?' + q.join('&');
  }

  // ---------------------------------------------------------------- 応答の解析
  function clean(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

  function childrenByName(el, name) {
    var out = [];
    var list = el.getElementsByTagName(name);
    for (var i = 0; i < list.length; i++) out.push(list[i]);
    return out;
  }
  function firstText(el, name) {
    var l = childrenByName(el, name);
    return l.length ? clean(l[0].textContent) : '';
  }
  function allTexts(el, name) {
    return childrenByName(el, name).map(function (n) { return clean(n.textContent); }).filter(Boolean);
  }

  function toHttps(u) { return String(u || '').replace(/^http:\/\//i, 'https://'); }

  /** 応答の中から、デジタルコレクションの資料ページ（dl.ndl.go.jp/pid/数字）を探す。 */
  function extractPidUrl(texts) {
    var re = /dl\.ndl\.go\.jp\/(?:info:ndljp\/)?pid\/(\d+)/i;
    for (var i = 0; i < texts.length; i++) {
      var m = re.exec(texts[i] || '');
      if (m) return 'https://dl.ndl.go.jp/pid/' + m[1];
    }
    return '';
  }

  function parseItem(el) {
    var link = toHttps(firstText(el, 'link'));
    var guid = toHttps(firstText(el, 'guid'));
    var seeAlso = childrenByName(el, 'rdfs:seeAlso').map(function (n) { return toHttps(n.getAttribute('rdf:resource') || ''); });
    var desc = firstText(el, 'description');
    var title = firstText(el, 'dc:title') || firstText(el, 'title');
    var volume = firstText(el, 'dcndl:volume');
    if (volume && title.indexOf(volume) === -1) title += ' ' + volume;
    var creators = allTexts(el, 'dc:creator');
    var seen = {};
    creators = creators.filter(function (c) { if (seen[c]) return false; seen[c] = 1; return true; });
    var creator = creators.length ? (creators.slice(0, 3).join('、') + (creators.length > 3 ? ' ほか' : '')) : firstText(el, 'author');
    var issued = firstText(el, 'dcterms:issued') || firstText(el, 'dc:date');
    var ym = /(\d{4})/.exec(issued);
    var pid = extractPidUrl([link, guid].concat(seeAlso, [desc]));
    var ndlUrl = pid || link || guid;
    return {
      key: ndlUrl || (title + '|' + creator),
      title: title || '(タイトルなし)',
      creator: creator,
      publisher: firstText(el, 'dc:publisher'),
      year: ym ? ym[1] : '',
      ndl_url: ndlUrl,
      hasPid: !!pid
    };
  }

  /** OpenSearch（RSS 2.0 拡張）のXML文字列を解析する。DOMParserCtor はブラウザなら DOMParser。 */
  function parseOpenSearch(xmlText, DOMParserCtor) {
    var doc = new DOMParserCtor().parseFromString(xmlText, 'text/xml');
    var root = doc && doc.documentElement;
    if (!root || doc.getElementsByTagName('parsererror').length || String(root.nodeName).toLowerCase() !== 'rss') {
      throw ApiError('応答がRSS（XML）として読めませんでした', '応答の先頭: ' + clean(xmlText).slice(0, 300));
    }
    var totalText = firstText(doc, 'openSearch:totalResults');
    var items = childrenByName(doc, 'item').map(parseItem);
    var total = parseInt(totalText, 10);
    if (isNaN(total)) total = items.length;
    return { total: total, items: items };
  }

  // ---------------------------------------------------------------- 検索（公開範囲ごとに検索して振り分ける）
  function createSearcher(opts) {
    var fetchFn = opts.fetch;
    var Parser = opts.DOMParser;
    var sleep = opts.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var now = opts.now || Date.now;
    var last = 0;
    var queue = Promise.resolve();            // APIへのリクエストは同時に1つだけ（直列）
    var onStatus = opts.onStatus || function () {};
    var cache = {};                           // 同じ検索条件の結果は、アプリを開いている間は使い回す
    // ストップ：押されたら、通信中・待ち時間中を問わず、すぐ止める
    var stopGen = 0, stopP, stopRej, ctl = null;
    function StopError() { var e = new Error('検索を止めました'); e.name = 'StopError'; return e; }
    function newStopP() { stopP = new Promise(function (_, r) { stopRej = r; }); stopP.catch(function () {}); }
    newStopP();
    function check(gen) { if (gen !== stopGen) throw StopError(); }
    async function csleep(ms, gen) {          // 止められる待ち時間
      check(gen);
      await Promise.race([sleep(ms), stopP]);
      check(gen);
    }
    function stop() {
      stopGen++;
      if (ctl) { try { ctl.abort(); } catch (e) { /* 無視 */ } ctl = null; }
      stopRej(StopError());
      newStopP();
    }

    async function spaced(gen) {              // 前のリクエストから最低 MIN_INTERVAL_MS 空ける（再試行にも適用）
      var wait = last + MIN_INTERVAL_MS - now();
      if (wait > 0) await csleep(wait, gen);
    }

    async function request(params) {
      var url = buildUrl(params);
      var n429 = 0, netRetried = false;
      var gen = stopGen;
      for (;;) {
        await spaced(gen);
        var res = null, netErr = null;
        ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        try { res = await Promise.race([fetchFn(url, ctl ? ctl.signal : undefined), stopP]); } catch (e) { netErr = e; }
        ctl = null;
        check(gen);
        if (netErr) {
          last = now();
          if (!netRetried) {
            netRetried = true;
            onStatus('通信に失敗しました。5秒後に自動で再試行します');
            await csleep(RETRY_NET_WAIT_MS, gen);
            continue;
          }
          throw ApiError('通信に失敗しました（電波・ネットワーク、またはブラウザの制限（CORS）の可能性があります）',
            '要求先: ' + url + '\n元のエラー: ' + (netErr && netErr.name ? netErr.name + ': ' : '') + (netErr && netErr.message ? netErr.message : netErr));
        }
        var body = await Promise.race([res.text(), stopP]);
        last = now();
        check(gen);
        if (res.status === 429) {
          if (n429 < RETRY_429_MAX) {
            n429++;
            // 完全停止：この間は何も投げない（待ち行列は直列なので、他のリクエストも止まる）。残り秒数を表示する
            for (var left = Math.ceil(RETRY_429_WAIT_MS / 1000); left > 0; left--) {
              onStatus('サーバーが混雑しています。あと' + left + '秒で自動で再開します');
              await csleep(1000, gen);
            }
            last = now();
            continue;
          }
          throw ApiError('サーバーが混雑しています（HTTP 429）。時間をおいてからもう一度検索してください',
            '60秒待つ再開を' + RETRY_429_MAX + '回行いましたが、制限が解けませんでした。\n要求先: ' + url + '\n応答の先頭: ' + clean(body).slice(0, 300));
        }
        if (!res.ok) {
          throw ApiError('サーバーがエラーを返しました（HTTP ' + res.status + '）',
            '要求先: ' + url + '\n応答の先頭: ' + clean(body).slice(0, 300));
        }
        onStatus('');
        try {
          return parseOpenSearch(body, Parser);
        } catch (e) {
          if (e && e.name === 'ApiError') e.details = '要求先: ' + url + '\n' + e.details;
          throw e;
        }
      }
    }

    function get(params) {                    // 順番待ち。失敗しても後続は止めない
      var p = queue.then(function () { return request(params); });
      queue = p.catch(function () {});
      return p;
    }

    function newRange(r) {
      return { id: r.id, dpid: r.dpid, availability: r.availability, next: 1, total: null, done: false };
    }

    function newState(query) {
      return {
        query: { title: clean(query.title), creator: clean(query.creator), any: clean(query.any) },
        ranges: RANGES.map(newRange),
        items: [],
        seen: {},
        total: 0,
        fallback: false,
        started: false
      };
    }

    async function pass(state) {
      for (var i = 0; i < state.ranges.length; i++) {
        var r = state.ranges[i];
        if (r.done) continue;
        var page = await get({ title: state.query.title, creator: state.query.creator, any: state.query.any, dpid: r.dpid, idx: r.next, cnt: PAGE_SIZE });
        r.total = page.total;
        for (var k = 0; k < page.items.length; k++) {
          var it = page.items[k];
          if (state.seen[it.key]) continue;
          state.seen[it.key] = 1;
          it.availability = r.availability;
          state.items.push(it); // 途中でエラーになっても、ここまでの結果は残る
        }
        r.next += page.items.length || PAGE_SIZE;
        if (page.items.length === 0 || r.next > r.total || r.next > MAX_IDX) r.done = true;
      }
      state.total = state.ranges.reduce(function (s, r) { return s + (r.total || 0); }, 0);
    }

    async function loadMore(state) {
      await pass(state);
      if (!state.started) {
        state.started = true;
        // どの公開範囲でも0件なら、絞り込みなしで検索し直す（公開範囲は「不明」として出す）
        if (!state.fallback && state.total === 0) {
          state.fallback = true;
          state.ranges = [newRange({ id: 'unfiltered', dpid: '', availability: 'unknown' })];
          await pass(state);
        }
      }
      return state;
    }

    function hasMore(state) {
      return state.ranges.some(function (r) { return !r.done; });
    }

    function hasMoreIn(state, groupId) {
      return state.ranges.some(function (r) { return !r.done && groupOf(r.availability) === groupId; });
    }
    /** グループごとの該当件数（APIが返した総数。まだ調べていない範囲は読み込み済みの件数） */
    function groupCounts(state) {
      var c = { home: 0, library: 0, none: 0 };
      state.ranges.forEach(function (r) { c[groupOf(r.availability)] += (r.total || 0); });
      return c;
    }

    return {
      hasMoreIn: hasMoreIn,
      groupCounts: groupCounts,
      start: function (query) {
        var st = newState(query);
        var key = JSON.stringify([st.query.title, st.query.creator, st.query.any]);
        if (!cache[key]) cache[key] = st;
        return cache[key];
      },
      clearCache: function () { cache = {}; },
      stop: stop,
      loadMore: loadMore,
      hasMore: hasMore,
      get: get
    };
  }

  // ---------------------------------------------------------------- チェックリスト・JSON
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  /** 例: 2026-12-10T14:00:00+09:00（端末の時刻・時差で作る） */
  function isoLocal(date) {
    var d = date || new Date();
    var off = -d.getTimezoneOffset();
    var sign = off >= 0 ? '+' : '-';
    var a = Math.abs(off);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + sign + pad(Math.floor(a / 60)) + ':' + pad(a % 60);
  }

  function makeBook(item, now) {
    return {
      title: item.title,
      creator: item.creator || '',
      publisher: item.publisher || '',
      year: item.year || '',
      ndl_url: item.ndl_url || '',
      availability: isAvailability(item.availability) ? item.availability : 'unknown',
      checked: true,
      added_at: isoLocal(now)
    };
  }

  function bookKey(b) {
    // 同じ本かどうかはURLで判定。URLが無いときだけ 書名＋著者＋出版年 が全部一致した場合に同じ本とする
    return b.ndl_url ? 'u:' + b.ndl_url : 't:' + [b.title, b.creator, b.year].join('|');
  }

  /** Mac版「国会図書館」が読むJSON（形式は本探しの指示書で確定）。キーの順序も固定。 */
  function buildExport(books, now) {
    return {
      app: APP_ID,
      version: FORMAT_VERSION,
      exported_at: isoLocal(now),
      books: books.map(function (b) {
        return {
          title: b.title,
          creator: b.creator || '',
          publisher: b.publisher || '',
          year: b.year || '',
          ndl_url: b.ndl_url || '',
          availability: isAvailability(b.availability) ? b.availability : 'unknown',
          checked: b.checked !== false,
          added_at: b.added_at || isoLocal(now)
        };
      })
    };
  }

  /** 書き出したJSONを読み込む（機種変更・バックアップ用）。形式が違う時は、理由が分かるエラーにする。 */
  function parseImport(text) {
    var data;
    try { data = JSON.parse(text); }
    catch (e) { throw ApiError('JSONとして読めませんでした', String(e && e.message ? e.message : e)); }
    if (!data || data.app !== APP_ID) throw ApiError('本探しのJSONではありません', 'app が "' + APP_ID + '" ではありません');
    if (!Array.isArray(data.books)) throw ApiError('books がありません', '');
    var books = [];
    data.books.forEach(function (b) {
      if (!b || !b.title) return;
      books.push({
        title: String(b.title),
        creator: String(b.creator || ''),
        publisher: String(b.publisher || ''),
        year: String(b.year || ''),
        ndl_url: String(b.ndl_url || ''),
        availability: isAvailability(b.availability) ? b.availability : 'unknown',
        checked: b.checked !== false,
        added_at: String(b.added_at || isoLocal())
      });
    });
    return books;
  }

  /** 既にある本はそのまま、無い本だけ追加する。 */
  function mergeBooks(existing, incoming) {
    var have = {};
    existing.forEach(function (b) { have[bookKey(b)] = 1; });
    var added = 0;
    var out = existing.slice();
    incoming.forEach(function (b) {
      var k = bookKey(b);
      if (have[k]) return;
      have[k] = 1;
      out.push(b);
      added++;
    });
    return { books: out, added: added, skipped: incoming.length - added };
  }

  return {
    APP_ID: APP_ID, VERSION: VERSION, FORMAT_VERSION: FORMAT_VERSION,
    API_URL: API_URL, MEDIATYPE: MEDIATYPE, PAGE_SIZE: PAGE_SIZE, MAX_IDX: MAX_IDX, MIN_INTERVAL_MS: MIN_INTERVAL_MS,
    RETRY_429_WAIT_MS: RETRY_429_WAIT_MS, RETRY_429_MAX: RETRY_429_MAX, RETRY_NET_WAIT_MS: RETRY_NET_WAIT_MS, RANGES: RANGES, GROUPS: GROUPS, groupOf: groupOf, AVAILABILITY: AVAILABILITY, AVAILABILITY_ORDER: AVAILABILITY_ORDER,
    isAvailability: isAvailability, ApiError: ApiError, describeError: describeError,
    buildUrl: buildUrl, parseOpenSearch: parseOpenSearch, extractPidUrl: extractPidUrl,
    createSearcher: createSearcher,
    isoLocal: isoLocal, makeBook: makeBook, bookKey: bookKey,
    buildExport: buildExport, parseImport: parseImport, mergeBooks: mergeBooks
  };
}));
