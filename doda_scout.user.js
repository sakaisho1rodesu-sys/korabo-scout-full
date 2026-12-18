// ==UserScript==
// @name         doda スカウト文章自動生成 v12.0
// @namespace    http://tampermonkey.net/
// @version      12.1
// @description  dodaダイレクトのスカウト文章（件名・スカウト理由・本文）をスプレッドシート＋GAS＋Geminiで自動生成し、送信フォームへ自動挿入する。変更履歴はファイル末尾を参照。
// @match        *://*.doda.jp/*
// @exclude      *://auth-connect.doda.jp/*
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/sakaisho1rodesu-sys/korabo-scout-full/main/doda_scout.user.js
// @downloadURL  https://raw.githubusercontent.com/sakaisho1rodesu-sys/korabo-scout-full/main/doda_scout.user.js
// ==/UserScript==
(function () {
  'use strict';

  // v10.0: 画面表示用のバージョン。@version と揃えてここだけ更新すれば全表示に反映される。
  const SCRIPT_VERSION = '12.1';

  // v10.3 クライアント選択プルダウンの視認性改善。
  // 会社ごとに optgroup でまとめ、選択肢の文字を大きくする。
  (function injectSgSelectStyle() {
    try {
      const st = document.createElement('style');
      st.textContent = [
        '#sg-client-select, #sg-chk-client { font-size:15px !important; line-height:1.7 !important; height:auto !important; }',
        '#sg-client-select option, #sg-chk-client option { font-size:15px; line-height:2; padding:7px 8px; color:#111; font-weight:normal; }',
        '#sg-client-select optgroup, #sg-chk-client optgroup { font-size:13px; color:#666; font-weight:bold; }'
      ].join('\n');
      (document.head || document.documentElement).appendChild(st);
    } catch (e) {}
  })();

  // v11.3 送信前チェックカードのクライアント選択を、パネルと同じ「会社ボタン→職種ボタン」にする。
  // 裏の <select> は残して値を保持する（proceedAfterCheck は従来どおりその値を読む）。
  function attachClientChips_(sel) {
    if (!sel || !sel.parentNode) return;
    const box = document.createElement('div');
    sel.parentNode.insertBefore(box, sel);
    sel.style.display = 'none';
    let pendingCo = '', showAll = false;
    const chip = (on, hint, small) =>
      (small ? 'display:inline-block;margin:0 5px 6px 0;padding:6px 12px;border-radius:6px;font-size:13px;'
             : 'display:inline-block;margin:0 6px 6px 0;padding:7px 14px;border-radius:7px;font-size:15px;') +
      'cursor:pointer;line-height:1.3;' +
      (on ? 'background:#005bac;color:#fff;border:2px solid #005bac;font-weight:bold;'
          : 'background:#fff;color:#005bac;border:2px ' + (hint ? 'dashed' : 'solid') + ' #005bac;');
    function groups() {
      return Array.from(sel.children).filter(c => c.tagName === 'OPTGROUP').map(g => ({
        company: g.label, items: Array.from(g.children).map(o => ({ key: o.value, job: o.textContent }))
      }));
    }
    function render() {
      const gs = groups();
      if (!gs.length) { box.innerHTML = '<div style="font-size:12px;color:#888;">クライアントがありません</div>'; return; }
      const cur = sel.value;
      let co = '';
      gs.forEach(g => { if (g.items.some(i => i.key === cur)) co = g.company; });
      if (!co) co = pendingCo;
      if (!co && gs.length === 1) co = gs[0].company;
      const list = (!co || showAll) ? gs : gs.filter(g => g.company === co);
      let h = '<div>';
      list.forEach(g => {
        const on = g.company === co;
        h += '<span data-co="' + escHtmlSg(g.company) + '" style="' + chip(on, false, false) + '">' + (on ? '✓ ' : '') + escHtmlSg(g.company) + '</span>';
      });
      if (co && !showAll && gs.length > 1) h += '<span data-all="1" style="font-size:12px;color:#005bac;text-decoration:underline;cursor:pointer;">会社を変更</span>';
      h += '</div>';
      if (co) {
        const g = gs.find(x => x.company === co);
        h += '<div style="margin-top:4px;">';
        (g ? g.items : []).forEach(it => {
          const on = it.key === cur;
          h += '<span data-key="' + escHtmlSg(it.key) + '" style="' + chip(on, false, true) + '">' + (on ? '✓ ' : '') + escHtmlSg(it.job) + '</span>';
        });
        h += '</div>';
      } else {
        h += '<div style="font-size:12px;color:#888;">会社を選ぶと職種が表示されます</div>';
      }
      box.innerHTML = h;
    }
    box.addEventListener('click', (e) => {
      const t = e.target.closest('[data-co],[data-key],[data-all]');
      if (!t) return;
      if (t.hasAttribute('data-all')) { showAll = true; pendingCo = ''; render(); return; }
      if (t.hasAttribute('data-co')) {
        const c = t.getAttribute('data-co');
        const g = groups().find(x => x.company === c);
        if (g && !g.items.some(i => i.key === sel.value)) sel.value = '';
        pendingCo = c; showAll = false; render(); return;
      }
      sel.value = t.getAttribute('data-key');
      pendingCo = ''; showAll = false; render();
    });
    render();
  }

  function escHtmlSg(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  }

  // clients: { key: {label: '会社名／職種'} } を会社ごとの optgroup に整形して返す
  function buildClientOptions(clients, selectedKey, placeholderText) {
    const groups = new Map();
    Object.entries(clients || {}).forEach(([key, c]) => {
      const label = String((c && c.label) || key);
      const i = label.indexOf('／');
      const company = i > 0 ? label.slice(0, i) : label;
      const job = i > 0 ? label.slice(i + 1) : label;
      if (!groups.has(company)) groups.set(company, []);
      groups.get(company).push({ key, job });
    });
    let html = placeholderText
      ? '<option value="" style="font-size:15px;">' + escHtmlSg(placeholderText) + '</option>'
      : '';
    groups.forEach((items, company) => {
      html += '<optgroup label="' + escHtmlSg(company) + '">';
      items.forEach(it => {
        const sel = (selectedKey && it.key === selectedKey) ? ' selected' : '';
        html += '<option value="' + escHtmlSg(it.key) + '"' + sel + '>' + escHtmlSg(it.job) + '</option>';
      });
      html += '</optgroup>';
    });
    return html;
  }

  // v10.2: ✉ボタン（または初回の確認カード）から手動でパネルを開いたかどうか。
  // trueの間は、自動モードのパネル自動開閉（dodaのポップアップとの重なり回避）を行わない。
  let panelUserOpened = false;
  const INSERTION_MARKER = '{{INSERTION}}';
  const AREA_MARKER      = '{{AREA}}'; // v8.2 本文テンプレート内のエリア差し替え位置

  // エリアルール（v8.2）。スプレッドシートの「エリアルール」シートから取得
  // 形式：{ company: 会社名（空欄=全社共通）, match: 判定キーワード（/区切り・*は既定値）, text: 差し替え文言 }
  let AREA_RULES = [];

  // v8.3 GAS（原稿の勤務地）から返ってきたエリア判定結果。生成のたびに更新される
  let LAST_GAS_AREA      = '';
  let LAST_GAS_AREA_NOTE = '';

  // 置換ルール（v6.17）。GASから返ってきたテキストの後処理（dropContribution）にのみ使用
  let REPLACE_RULES = [];

  const GAS_URL_DEFAULT = '';
  // v9.9: 再デプロイでURLが変わってもコードを書き換えずに済むよう、
  // パネルから設定したURL（GM保存）を優先して使う。未設定なら上の既定値。
  const GAS_URL_KEY = 'doda_gas_url';
  function getGasUrl() {
    let u = '';
    try { u = (GM_getValue(GAS_URL_KEY, '') || '').trim(); } catch (e) {}
    if (/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(u)) return u;
    // GitHub配信のためURLはコードに書かない。端末ごとに初回だけ入力して保存する
    // v12.0: ログイン画面では聞かない。キャンセルした場合はこのタブでは再表示しない
    if (/^auth-connect\./.test(location.hostname)) return GAS_URL_DEFAULT;
    try { if (sessionStorage.getItem('doda_gas_url_skip') === '1') return GAS_URL_DEFAULT; } catch (e) {}
    const input = (prompt('GASウェブアプリのURLを貼り付けてください（末尾が /exec のもの）\nこの端末で初回だけ必要です') || '').trim();
    if (/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(input)) {
      try { GM_setValue(GAS_URL_KEY, input); } catch (e) {}
      return input;
    }
    try { sessionStorage.setItem('doda_gas_url_skip', '1'); } catch (e) {}
    return GAS_URL_DEFAULT;
  }
  const CACHE_KEY = 'doda_templates_cache_v10'; // v10: 行ごとのエリア列（J列）対応・構造変更で再取得強制
  const CACHE_TTL = 60 * 60 * 1000;

  let CLIENTS = {};
  let sessionChecked = false; // ページロードごとにリセット（再ログイン後も自動的にfalseに戻る）
  let deliveryMode = '';      // 起動時に選択した配信モード（'immediate' / 'schedule'）v6.18
  let templatesReady = false; // GAS/内蔵テンプレートの読込完了フラグ（キー取り違え防止）
  // v8.8: 内蔵のCLIENTS_FALLBACKで動作しているかどうか。
  // FALLBACKのキー（jias_somu_exp等）は現行GASのclientKey仕様（シート名_行番号）と
  // 互換性がなく、そのまま生成するとGAS側で「シート「jias」が見つかりません」になる。
  // このフラグが立っている間は生成そのものを止める。
  let USING_FALLBACK = false;
  // v8.9: ✉ボタンがテンプレート読込を待つ回数（400ms×20回＝約8秒で打ち切る）
  let panelWaitTicks = 0;
  // v9.5: 外国籍可能性の判定を今回だけ無視して生成するフラグ（「判定を無視して生成」ボタンで立つ）。
  // GAS v11へ ignoreForeign:true として送られ、1回の生成が終わると自動でfalseに戻る。
  let FORCE_IGNORE_FOREIGN = false;
  // v9.1: 直近のスプレッドシート取得失敗の理由（原因切り分け用にパネルへ表示する）
  let LAST_LOAD_ERROR = '';

  // ============================================================
  // GASデータ → CLIENTSオブジェクト変換
  // v6.41: プロンプト構築・API呼び出しはすべてGAS側（handleGenerate_）に集約したため、
  // ここではUI表示（ドロップダウンのラベル）と本文組み立て（composeBody）に
  // 必要な最小限のフィールドのみ保持する。
  // ============================================================
  function buildClients(data) {
    const clients = {};
    Object.entries(data).forEach(([companyName, rows]) => {
      rows.forEach((row, i) => {
        const key = companyName + '_' + i;
        clients[key] = {
          label:        companyName + '／' + (row.jobType || ''),
          subject:      row.subject || '',
          bodyTemplate: row.bodyTemplate || '',
          area:         (row.area || '').trim() // v8.4 J列「エリア」。{{AREA}}の差し替えを行単位で確定させる
        };
      });
    });
    return clients;
  }

  // テンプレートをGASから取得（キャッシュ優先）
  // v8.8: timeoutを10秒→25秒へ延長し、失敗時は3秒後に1回だけ自動リトライする。
  // GASのdoGetはスプレッドシート全シートを読むため、コールドスタート時に10秒を超えることがあり、
  // そのたびに旧キーのCLIENTS_FALLBACKへ落ちてGAS側でシート名エラーになっていた。
  function loadTemplates() {
    return new Promise((resolve) => {
      try {
        const cached = GM_getValue(CACHE_KEY, null);
        if (cached) {
          const { data, ts } = JSON.parse(cached);
          if (Date.now() - ts < CACHE_TTL) {
            REPLACE_RULES = (data && data.replaceRules) || [];
            AREA_RULES    = (data && data.areaRules) || [];
            CLIENTS = buildClients((data && data.clients) || data);
            USING_FALLBACK = false;
            setFallbackNotice(false);
            resolve('cache');
            return;
          }
        }
      } catch(e) {}

      // v9.1: 取得方式を2段構えにする。
      // ① anonymous:true（Cookieを送らない）… 通常はこれで取得できる
      // ② anonymous指定なし（Cookieを送る）… GAS側のアクセス権が「Googleアカウントを持つ全員」等の
      //    場合、①はログイン画面のHTMLが返りJSON.parseに失敗する。その救済。
      var lastReason = '';
      function attempt(step) {
        var opt = {
          method: 'GET',
          url: getGasUrl() + '?t=' + Date.now(),
          timeout: 20000,
          onload: function(res) {
            var body = (res && res.responseText) || '';
            try {
              const data = JSON.parse(body);
              REPLACE_RULES = (data && data.replaceRules) || [];
              AREA_RULES    = (data && data.areaRules) || [];
              CLIENTS = buildClients((data && data.clients) || data);
              GM_setValue(CACHE_KEY, JSON.stringify({ data, ts: Date.now() }));
              USING_FALLBACK = false;
              setFallbackNotice(false);
              resolve('fetch');
            } catch(e) {
              var head = body.replace(/\s+/g, ' ').slice(0, 80);
              lastReason = 'HTTP ' + (res && res.status) + ' / JSONではない応答（' +
                           (/<html/i.test(body) ? 'HTML（ログイン要求やエラー画面の可能性）' : head) + '）';
              fail(step);
            }
          },
          onerror:   function(e) { lastReason = '通信エラー（status: ' + (e && e.status) + '）'; fail(step); },
          ontimeout: function()  { lastReason = 'タイムアウト（20秒）'; fail(step); }
        };
        if (step === 0) opt.anonymous = true; // ①のみCookieを送らない
        GM_xmlhttpRequest(opt);
      }

      function fail(step) {
        if (step < 2) {
          setStatus('⏳ スプレッドシート取得に失敗（' + lastReason + '）→ 方式を変えて再取得します...', 'orange');
          setTimeout(() => attempt(step + 1), 1500);
          return;
        }
        CLIENTS = CLIENTS_FALLBACK;
        USING_FALLBACK = true;
        LAST_LOAD_ERROR = lastReason;
        setFallbackNotice(true);
        resolve('error');
      }

      attempt(0); // ①anonymous → ②Cookieあり → ③Cookieありでもう1回
    });
  }

  // v8.8: 内蔵データで動作中かどうかを返す（生成前ガード用）
  function isUsingFallback() {
    return USING_FALLBACK === true;
  }

  // v8.8: フォールバック中である旨をパネル上に常時表示する
  function setFallbackNotice(on) {
    try {
      const status = document.getElementById('sg-status');
      let el = document.getElementById('sg-fallback-notice');
      if (!on) { if (el) el.remove(); return; }
      if (!status || !status.parentNode) return; // パネル未生成時は何もしない
      if (!el) {
        el = document.createElement('div');
        el.id = 'sg-fallback-notice';
        el.style.cssText = 'margin:6px 0;padding:8px;border:2px solid #d93025;border-radius:6px;background:#fdecea;color:#d93025;font-size:12px;line-height:1.5;font-weight:bold;';
        status.parentNode.insertBefore(el, status);
      }
      el.textContent = '⚠ スプレッドシートを取得できていません（内蔵データで表示中）。この状態では文章を生成できません。「🔄 キャッシュクリア」を押して再取得してください。'
        + (LAST_LOAD_ERROR ? '\n原因：' + LAST_LOAD_ERROR : '');
      el.style.whiteSpace = 'pre-wrap';
    } catch(e) {}
  }

  // ============================================================
  // v8.1: 契約企業の判定は「URLの企業ID（encWscdid）」で行う
  // 旧方式（ページ内テキストから社名を検索）は、自分のパネル内のドロップダウン文字列を
  // 拾ってしまう自己参照バグと、画面に社名が一切表示されない契約企業（ジアス等）で
  // 永久に検出できない欠陥があったため廃止した。
  // encWscdid は契約企業ごとに固有のため、これに会社名を学習させて紐付ける。
  // ============================================================
  const WSCDID_MAP_KEY = 'doda_wscdid_company_map';

  // URLから契約企業ID（encWscdid / encWSCDID）を取得。二重エンコード（%253d）も正規化する
  function getScoutCompanyId() {
    try {
      const m = location.search.match(/encWscdid=([^&]+)/i);
      if (!m) return '';
      let v = m[1];
      // %253d → %3d → = のように二重エンコードを解く
      for (let i = 0; i < 2 && /%25/i.test(v); i++) v = decodeURIComponent(v);
      try { v = decodeURIComponent(v); } catch(e) {}
      return v;
    } catch(e) { return ''; }
  }

  function getWscdidMap() {
    try { return JSON.parse(GM_getValue(WSCDID_MAP_KEY, '{}')) || {}; } catch(e) { return {}; }
  }

  function saveWscdidMap(map) {
    try { GM_setValue(WSCDID_MAP_KEY, JSON.stringify(map)); } catch(e) {}
  }

  // 現在のページの企業IDに紐づく会社名（未学習なら空文字）
  function getMappedCompany() {
    const id = getScoutCompanyId();
    if (!id) return '';
    return getWscdidMap()[id] || '';
  }

  // 現在選択中のクライアントの会社名を、このページの企業IDに学習させる
  function learnCompanyForCurrentId() {
    const id = getScoutCompanyId();
    if (!id) return;
    const c = getClient();
    const company = c ? (((c.label || '').split('／')[0]) || '').trim() : '';
    if (!company) return;
    const map = getWscdidMap();
    if (map[id] === company) return;
    map[id] = company;
    saveWscdidMap(map);
  }

  function getVisibleClients() {
    const active = Object.keys(CLIENTS).length > 0 ? CLIENTS : CLIENTS_FALLBACK;
    const company = getMappedCompany(); // v8.1 企業IDから会社名を引く
    if (!company) return active;         // 未学習は全クライアント表示
    const filtered = {};
    Object.entries(active).forEach(([key, c]) => {
      if (((c.label || '').split('／')[0] || '').trim() === company) filtered[key] = c;
    });
    return Object.keys(filtered).length ? filtered : active;
  }

  // v8.1 生成直前ガード：この画面の企業IDに紐づく会社と、選択中クライアントの会社を照合する。
  // 学習済みで不一致なら自動切替。未学習で未選択なら生成を中止させる。
  function enforceCompanyMatch() {
    const active = Object.keys(CLIENTS).length > 0 ? CLIENTS : CLIENTS_FALLBACK;
    const sel = document.getElementById('sg-client-select');
    const company = getMappedCompany();

    if (!company) {
      // 未学習の画面：ユーザーがクライアントを選んでいれば、その会社をこのIDに学習して続行
      if (sel && sel.value && active[sel.value]) {
        learnCompanyForCurrentId();
        return { ok: true, learned: true, label: active[sel.value].label };
      }
      return { unselected: true }; // 未選択 → 呼び出し側で中止
    }

    const cur = sel && sel.value ? active[sel.value] : null;
    const curCompany = cur ? (((cur.label || '').split('／')[0]) || '').trim() : '';
    if (curCompany === company) return { ok: true };

    const keys = Object.keys(active).filter(k => ((((active[k].label || '').split('／')[0]) || '').trim() === company));
    if (!keys.length) return { ok: true, noTemplate: true, company };
    let nextKey = keys[0];
    try {
      const lastForCompany = GM_getValue('doda_last_client_' + company, '');
      if (lastForCompany && keys.includes(lastForCompany)) nextKey = lastForCompany;
    } catch(e) {}
    refreshClientDropdown();
    if (sel) {
      if (![...sel.options].some(o => o.value === nextKey)) {
        const opt = document.createElement('option');
        opt.value = nextKey; opt.textContent = active[nextKey].label;
        sel.appendChild(opt);
      }
      sel.value = nextKey;
    }
    try { GM_setValue('doda_last_client', nextKey); } catch(e) {}
    return { ok: true, switched: true, company, label: active[nextKey].label };
  }

  // ============================================================
  // v8.7 社名整合ガード（誤クライアント生成・誤送信の防止）
  // 画面に表示されている契約企業の社名と、選択中クライアントの会社が食い違う場合は
  // 生成・挿入を行わない。企業ID（encWscdid）の学習は過去のユーザー操作に依存するため、
  // 学習が誤っていると最後まで気づけない。画面の実テキストを最終確認に使う。
  // 走査範囲は「会員No」より前（ヘッダー・スカウトテンプレート一覧・入力欄）に限定し、
  // 候補者レジュメ内に出てくる社名を誤検出しないようにしている。
  // ============================================================
  function getKnownCompanyNames() {
    const active = Object.keys(CLIENTS).length > 0 ? CLIENTS : CLIENTS_FALLBACK;
    const names = new Set();
    Object.values(active).forEach(c => {
      const n = (((c.label || '').split('／')[0]) || '').trim();
      if (n) names.add(n);
    });
    return [...names];
  }

  function companyOfClient(c) {
    return c ? (((c.label || '').split('／')[0]) || '').trim() : '';
  }

  // 画面から「候補者レジュメ以外」のテキストを集める（自分のパネル・ポップアップは除外）
  function collectCompanyContextText() {
    let t = '';
    try {
      const clone = document.body.cloneNode(true);
      clone.querySelectorAll('script, style, noscript, svg, [id^="sg-"]').forEach(n => n.remove());
      t = (clone.textContent || '').replace(/\s+/g, ' ');
      const m = t.match(/会員(?:No|ＮＯ|ｎｏ)?[\.．]?\s*\d/) || t.match(/会員(?:No|ＮＯ)/);
      if (m && m.index > 0) t = t.slice(0, m.index); // レジュメ本体より前だけを見る
      else t = t.slice(0, 6000);
    } catch(e) { t = ''; }
    // 入力欄の値は textContent に出ないため明示的に足す（dodaテンプレの件名・本文）
    try {
      const f = getFields();
      if (f.subject && f.subject.value) t += ' ' + f.subject.value;
      if (f.body && f.body.value)       t += ' ' + f.body.value;
    } catch(e) {}
    return t;
  }

  function detectContextCompanies() {
    const text = collectCompanyContextText();
    if (!text) return [];
    return getKnownCompanyNames().filter(n => n && text.includes(n));
  }

  // 生成・挿入の直前チェック。{ok:true} なら続行、{block:true} なら中止。
  function checkCompanyConsistency() {
    const client = getClient();
    const expected = companyOfClient(client);
    const found = detectContextCompanies();
    if (!expected) return { ok: true, unknown: true };
    if (!found.length) return { ok: true, unknown: true };      // 社名が画面に出ない契約企業（ジアス等）
    if (found.includes(expected)) return { ok: true, matched: expected };
    return { block: true, expected, found, label: client ? client.label : '' };
  }

  // 不一致時の共通処理：企業IDの学習を画面の社名で上書きし、ドロップダウンを絞り直したうえで中止メッセージを出す
  function blockByCompanyMismatch(chk, prefix) {
    try {
      const id = getScoutCompanyId();
      if (id && chk.found.length === 1) {
        const map = getWscdidMap();
        if (map[id] !== chk.found[0]) { map[id] = chk.found[0]; saveWscdidMap(map); }
        refreshClientDropdown();
      }
    } catch(e) {}
    setStatus('🚫 ' + (prefix || '生成を中止しました') + '：この画面の契約企業は「' + chk.found.join('・') +
              '」ですが、選択中のテンプレートは「' + (chk.label || chk.expected) +
              '」です。社名と文章が一致していないため実行しませんでした。上のクライアント選択を画面の会社に合わせて選び直してから、もう一度実行してください。', 'red');
  }

  function refreshClientDropdown() {
    const sel = document.getElementById('sg-client-select');
    if (!sel) return;
    // v9.2: 企業IDが未学習でも、画面に表示されている契約企業名が1社に特定できるなら
    // その社名をこのIDに学習しておく。未選択のまま別会社のテンプレが既定になるのを防ぐ。
    try {
      if (!getMappedCompany()) {
        const id = getScoutCompanyId();
        const found = detectContextCompanies();
        if (id && found.length === 1) {
          const map = getWscdidMap();
          map[id] = found[0];
          saveWscdidMap(map);
        }
      }
    } catch(e) {}
    const visible = getVisibleClients();
    const company = getMappedCompany();
    // v8.1 未学習の画面では先頭に未選択項目を置き、選ぶまで生成できないようにする
    const placeholder = company ? '' : '-- クライアントを選択してください --';
    sel.innerHTML = buildClientOptions(visible, '', placeholder);
    sel.disabled = false;
    if (company) {
      try {
        const last = GM_getValue('doda_last_client', '');
        if (last && visible[last]) {
          sel.value = last;
        } else {
          const lastC = GM_getValue('doda_last_client_' + company, '');
          if (lastC && visible[lastC]) sel.value = lastC;
        }
      } catch(e) {}
    } else {
      sel.value = ''; // 未学習：必ず手動で選ばせる（誤クライアント生成の防止）
    }
  }

  // ============================================================
  // フォールバック（GAS取得失敗時）
  // v4: 句読点ゼロ廃止・書き出しパターン多様化・文字数上限150に緩和
  // ============================================================
  const CLIENTS_FALLBACK = {

    // ── 服部株式会社 ──────────────────────────────────────────
    hattori: {
      label: '服部株式会社',
      subject: '【特別選考】企画営業（推しのグッズ・販促物）◆あなただけ28万円スタート◆創業154年／賞与4ヶ月分実績／残業月10時間以下',
      jobDescription: '',
      bodyTemplate: `＃創業154年・業界トップクラスシェアのメーカー
＃賞与年2回＋決算賞与（昨年度実績4ヶ月分）
＃残業は月平均5‐10時間
＃推し活グッズ・大手外食チェーンの販促物を手がける
＃転勤ナシ・名古屋本社勤務
はじめまして。服部株式会社の採用担当浅田と申します。
転職活動のご状況はいかがでしょうか。
あなたのプロフィールを拝見し、ぜひ一度お話ししたいと思いご連絡いたしました。

当社の募集は、のぼり・横断幕・推し活グッズなどの企画営業です。
単に商品を売るのではなく、お客様のニーズをヒアリングし、アイデアを形にする仕事。
自社でデザイン・製造まで手がけるメーカーだからこそ、あなたの提案が直接商品になるやりがいがあります。

☆あなたのご経験が当社で活かせるポイント☆
{{INSERTION}}

＼＼募集求人について／／
◎しっかり稼げます！
月給28万円スタート
賞与は年2回＋決算賞与で、昨年度の実績は平均4ヶ月分。
なのに、残業は月平均5時間と少なめです！

◎アニメ・スポーツ・大手ブランドの仕事に携われます！
手がける商材は、街のお店を彩るのぼりや横断幕から、
推し活グッズ、プロスポーツチームのグッズまで多岐にわたります。
あなたがキャッチしたニーズが、次の新商品になることも。
「自分のアイデアが世に出る」実感を味わえる仕事です。

◎安心して長く働けます！
創業154年・業界トップクラスシェア・8期連続増収。
入社後は工場研修＋OJTで丁寧にサポートするので、
未経験の方も安心してスタートできます。

いかがでしょうか。
求人票だけではお伝えしきれないこともございますので、
ぜひ一度直接お話しさせてください。
応募前のご質問も大歓迎です。お気軽にご連絡ください。
※ご連絡いただいた方から順に対応いたします。お早めにどうぞ。
あなたからのご応募を、心よりお待ちしています。
■□■□■□■□■□■□■□■
服部株式会社
採用担当：浅田
TEL：052-221-1331
Mail：asada@hattoribana.co.jp
■□■□■□■□■□■□■□■`,
      reasonPrompt: (resume) => `以下のレジュメを分析し、この候補者に向けたスカウト理由を110文字以上150文字以内（改行なし・1段落）で作成してください。「*」「**」禁止・断定的表現禁止・解説文禁止・箇条書き禁止。文末は必ず「スカウトを送りました。」で終わること。出力は必ず最後まで完成させること。

【経験の選び方：最重要ルール】
直近の職歴ではなく、当社の「企画提案営業」に最も近い経験を全職歴から探すこと。
優先順位：①顧客への提案・交渉・新規開拓の営業経験 ②ヒアリングや課題解決を伴う対人業務 ③その他の経験
直近が人事・事務・エンジニアなどでも、過去に営業・販売・接客経験があればそちらを優先すること。

【書き出しパターン（毎回ランダムに1つ選ぶ）】
A: ◎◎（職種・経験）のご経験に魅力を感じ、ぜひ一度お話ししたいと思いご連絡いたしました。
B: ◎◎（実績や強み）をお持ちのプロフィールを拝見し、当社でその力を発揮していただけると感じてご連絡しました。
C: ◎◎（職種・経験年数）のご経歴を拝見し、当社の企画提案営業にぜひ活かしていただきたいと思いご連絡しました。
D: ◎◎（経験・スキル）を積まれてきたあなたに、ぜひ当社をご提案したいと思いご連絡いたしました。

【内容構成】書き出しの後、当社商材（「国民的アイドルの公式グッズ」「大手飲食チェーンの販促物」「プロスポーツチームのノベルティ」から1〜2つ）と候補者スキルの接点を示して1段落にまとめること。

【レジュメ】
${resume}`,
      insertionPrompt: (resume) => `以下のレジュメを読み、採用担当者として候補者本人に直接語りかける文体で2文（計80〜110文字）を書いてください。

【文体ルール（最重要）】
・採用担当者が候補者に直接話す文体にすること（「あなたの〜は当社でも力になります」「〜のご経験を、当社の〜で発揮していただけます」など）
・「〜に貢献できるでしょう」「〜に繋がると考えます」「〜と思います」「〜かもしれません」など、外から評論・推測する表現は絶対禁止

【内容ルール】
・レジュメの具体的な職場名・業務内容・実績を根拠にすること
・「すぐ活かせる」「活かせる点です」「活躍していただける」「確信」「即戦力」「貴社」禁止
・1文目と2文目で同じ文型を繰り返さないこと
・「**」「・」などの記号禁止。挿入文のみ出力。解説不要。文末「。」

【レジュメ】
${resume}`,
      subjectPrompt: (resume) =>
`以下のレジュメを参考に、この候補者に特化したスカウト件名を1行で作成してください。
・元の件名をベースに、冒頭の【】内だけを差し替える
・【】の中は10〜20文字：候補者の最も印象的な営業・提案経験が伝わる訴求文
・例：「3年の法人営業経験に惹かれました」「提案営業スキルが活かせます！」「ルート営業の経験をここで活かせます」
・全体で60〜75文字以内。件名テキストのみ出力（解説文・改行・「**」禁止）

【元の件名テンプレート】
【特別選考】企画営業（推しのグッズ・販促物）◆あなただけ28万円スタート◆創業154年／賞与4ヶ月分実績／残業月10時間以下

【レジュメ】
${resume}`,
    },

    // ── ジアス／総務職（経験者）──────────────────────────────
    jias_somu_exp: {
      label: 'ジアス／総務（経験者）',
      subject: '【面接確約】総務｜その総務経験、ここで活かせます★創業35年の安定企業★転勤なし★幹部候補として早期登用のチャンスあり',
      jobDescription: '',
      bodyTemplate: `はじめまして。株式会社ジアス代表取締役の渡邉廣重と申します。
あなた様のご経歴を拝見し、ぜひ一度お話をさせていただきたいと思いご連絡しました。
今回の募集は広く公開しておらず、弊社からご連絡させていただいた方だけにお伝えしている特別な機会です。

☆当社で活かせるポイント☆
{{INSERTION}}

当社で働く主な魅力をご覧ください。
＃転勤なし（勤務地は岐阜県瑞穂市の本社のみ）
＃賞与年2回／昨年度実績2-3ヶ月分
＃入社早期に主任・課長代理への登用実績あり
＃試用期間中も給与・待遇の変動なし
＃マイカー通勤可・駐車場完備
【あなたの経験が、ここで活きます】
「給与計算を少し触ったことがある」「庶務や備品管理を担当していた」そんな経験で十分です。
ジアスグループでは、そのご経験がしっかりとしたキャリアの土台になります。
愛知・岐阜を中心に創業35年、大手製造業を中心とした企業の人材を支え続けてきた当社。
総務部門は総勢11名の少数精鋭組織で、人事労務・庶務・オフィス管理とバックオフィス全般を経験できるため、これまでの経験を一気に広げられる環境が整っています。
入社後は習熟度に合わせて業務範囲を広げていくため、いきなり全部をお任せすることはありません。
困ったことはすぐ相談できる風通しの良い職場ですので、安心してスタートできます。
頑張りはポジションで返します。主任・課長代理への早期登用実績もあり、将来的には新しい課の立ち上げを担う幹部候補としての採用です。
文章や求人票だけではお伝えしきれないこともたくさんあります。まずはご応募いただければ、メッセージでも直接お会いした際でも、なんでもお答えします。
あなたからのご連絡を、心よりお待ちしています。
~☆~~☆~~☆~~☆~~☆~~☆~~☆~~☆~~☆~
株式会社ジアス　代表取締役　渡邉廣重
TEL：058-326-8555
mail：hiroshige-w@the-earth.co.jp
~☆~~☆~~☆~~☆~~☆~~☆~~☆~~☆~~☆~`,
      reasonPrompt: (resume) => `以下のレジュメを分析し、この候補者に向けたスカウト理由を1段落（改行なし）で作成してください。「*」「**」禁止・断定的表現禁止・解説文禁止・箇条書き禁止。

【重要：文字数ルール】
・文末は必ず「スカウトを送りました。」で終わること（この11文字も含めて合計110〜150文字以内）
・「スカウトを送りました。」の直前は必ず「〜と思い、」「〜と感じ、」「〜と考え、」のいずれかにすること（例：「ぜひ一度お話ししたいと思い、スカウトを送りました。」「当社でご経験を発揮いただけると感じ、スカウトを送りました。」）
・「〜ており、スカウトを送りました。」「〜があり、スカウトを送りました。」「〜力があり、スカウトを送りました。」など、状況説明・列挙で繋げることは絶対禁止
・「（名詞）、スカウトを送りました。」「（名詞）をスカウトを送りました。」の形は絶対禁止
・出力は必ず最後まで完成させること

【書き出しパターン（毎回ランダムに1つ選ぶ）】
A: ◎◎（総務・人事・労務・経理など具体的な業務名）のご経験をお持ちのあなたに、ぜひ当社でそのご経験を活かしていただきたいと思いご連絡しました。
B: ◎◎（業務名と実績・年数など）のご経歴を拝見し、当社の総務部門に向いていると感じてご連絡しました。
C: ◎◎（具体的なバックオフィス経験）を積まれてきたあなたのプロフィールを拝見し、ぜひ一度お話ししたいと思いご連絡いたしました。

【内容構成】書き出しの後、当社の魅力（創業35年・転勤なし・幹部候補採用・少数精鋭から1〜2点）と候補者の強みをつなげて1段落にまとめること。

【レジュメ】
${resume}`,
      insertionPrompt: (resume) => `以下のレジュメを読み、採用担当者として候補者本人に直接語りかける文体で2文（計80〜110文字）を書いてください。

【文体ルール（最重要）】
・採用担当者が候補者に直接話す文体にすること（「あなたの〜は当社の総務部門でも力になります」「〜で培った〜を、当社で発揮していただけます」など）
・「〜に貢献できるでしょう」「〜に繋がると考えます」「〜と思います」など、外から評論・推測する表現は絶対禁止

【内容ルール】
・総務・人事・労務・経理などバックオフィス経験を優先して取り上げること
・レジュメの具体的な職場名・業務内容・実績を根拠にすること
・「すぐ活かせる」「活かせる点です」「活躍していただける」「確信」「即戦力」禁止
・1文目と2文目で同じ文型を繰り返さないこと
・「**」「・」などの記号禁止。挿入文のみ出力。解説不要。文末「。」

【レジュメ】
${resume}`,
      subjectPrompt: (resume) =>
`以下のレジュメを参考に、この候補者に特化したスカウト件名を1行で作成してください。
・元の件名をベースに、冒頭の【】内だけを差し替える
・【】の中は10〜20文字：候補者の総務・人事・労務・経理などの具体的な経験が伝わる訴求文
・例：「給与計算の経験が活かせます！」「5年の総務経験に惹かれました」「人事労務スキルをここで活かせます」
・全体で60〜75文字以内。件名テキストのみ出力（解説文・改行・「**」禁止）

【元の件名テンプレート】
【面接確約】総務｜その総務経験、ここで活かせます★創業35年の安定企業★転勤なし★幹部候補として早期登用のチャンスあり

【レジュメ】
${resume}`,
    },

    // ── ジアス／総務職（未経験者）────────────────────────────
    jias_somu_noexp: {
      label: 'ジアス／総務（未経験者）',
      subject: '【面接確約】総務｜未経験歓迎｜創業35年｜ベテランのOJTで着実に成長できる環境☆｜年収賞与年2‐3回',
      jobDescription: '',
      bodyTemplate: `はじめまして。株式会社ジアス代表取締役の渡邉廣重と申します。
あなた様のご経歴を拝見し、ぜひ一度お話をさせていただきたいと思いご連絡しました。

今回の募集は広く公開しておらず、弊社からご連絡させていただいた方だけにお伝えしている特別な機会です。
少しでもご興味をお持ちいただけると大変嬉しいです。

【ジアスグループについて】
愛知・岐阜を中心に創業35年、地域の「はたらく」を支え続けてきた総合人材サービス会社です。
大手製造業を中心に安定した取引基盤を持ち、日本人・外国人問わず幅広い人材の就労を支援しています。

【あなたが当社で活躍できるポイント】
{{INSERTION}}

【当社で働く魅力】
☆未経験でも安心の研修体制
入社後は勤続数十年のベテラン社員があなたの習熟度に合わせてOJTで指導。
給与計算・社会保険手続きといった人事労務から、備品管理・文書対応などの庶務、オフィス管理まで、バックオフィス全般を着実に習得できます。いきなり全部はお任せしませんのでご安心ください。

☆転勤なし・勤務地は岐阜県瑞穂市の本社のみ
本社勤務のため転勤はありません。
マイカー通勤・駐車場完備で通いやすい環境です。

☆頑張りはポジションで返します
入社早期に主任・課長代理への登用実績あり。将来的には新しい課の立ち上げを任されるチャンスも。
「どこへ行っても通用する総務のプロ」を目指せる環境です。

文章や求人票だけではお伝えしきれないこともたくさんあります。
まずはご応募いただければ、メッセージでも直接お会いした際でも、なんでもお答えします。
あなたからのご連絡を、心よりお待ちしています。
~☆~~☆~~☆~~☆~~☆~~☆~~☆~~☆~~☆~
株式会社ジアス　代表取締役　渡邉廣重
TEL：058-326-8555
mail：hiroshige-w@the-earth.co.jp
~☆~~☆~~☆~~☆~~☆~~☆~~☆~~☆~~☆~`,
      reasonPrompt: (resume) => `以下のレジュメを分析し、この候補者に向けたスカウト理由を1段落（改行なし）で作成してください。「**」禁止・断定的表現禁止・解説文禁止。「未経験」という言葉は使わないこと。

【重要：文字数ルール】
・文末は必ず「スカウトを送りました。」で終わること（この11文字も含めて合計110〜150文字以内）
・「スカウトを送りました。」の直前は必ず「〜と思い、」「〜と感じ、」「〜と考え、」のいずれかにすること（例：「ぜひ一度お話ししたいと思い、スカウトを送りました。」「当社でご経験を発揮いただけると感じ、スカウトを送りました。」）
・「〜ており、スカウトを送りました。」「〜があり、スカウトを送りました。」「〜力があり、スカウトを送りました。」など、状況説明・列挙で繋げることは絶対禁止
・「（名詞）、スカウトを送りました。」「（名詞）をスカウトを送りました。」の形は絶対禁止
・出力は必ず最後まで完成させること

【書き出しパターン（毎回ランダムに1つ選ぶ）】
A: ◎◎（ポータブルスキルを具体的に。例：書類対応・電話応対・マルチタスクなど）の経験で培った◎◎（几帳面さ・調整力・対応力など）を活かせる職場です。
B: ◎◎（職種・業務内容）で磨かれた◎◎（強み）を、ぜひ当社の総務部門でも発揮していただきたいと思いご連絡しました。
C: ◎◎（具体的な経験・実績）のあなたのプロフィールを拝見し、ぜひ一度お話ししたいと思いご連絡いたしました。

【内容構成】書き出しの後、①総務の知識はベテランOJTで習得できる旨、②候補者の具体的な強みが当社で活きる点を自然につなげて1段落にまとめること。

【レジュメ】
${resume}`,
      insertionPrompt: (resume) => `以下のレジュメを読み、採用担当者として候補者本人に直接語りかける文体で2文（計80〜110文字）を書いてください。「未経験」は使わないこと。

【文体ルール（最重要）】
・採用担当者が候補者に直接話す文体にすること（「あなたの〜は当社の総務部門でも力を発揮していただけます」「〜で身についた〜を、当社で活かしていただける場があります」など）
・「〜に貢献できるでしょう」「〜に繋がると考えます」「〜できると思います」など、外から評論・推測する表現は絶対禁止

【内容ルール】
・レジュメの具体的な職場名・業務内容・スキルを根拠にすること
・「すぐ活かせる」「活かせる点です」「活躍していただける」「確信」「即戦力」「未経験」禁止
・1文目と2文目で同じ文型を繰り返さないこと
・「**」「・」などの記号禁止。挿入文のみ出力。解説不要。文末「。」

【レジュメ】
${resume}`,
      subjectPrompt: (resume) =>
`以下のレジュメを参考に、この候補者に特化したスカウト件名を1行で作成してください。
・元の件名をベースに、冒頭の【】内だけを差し替える
・【】の中は10〜20文字：候補者の経験から「総務の仕事で活かせる強み」が伝わる訴求文。「未経験」という言葉は使わない
・例：「接客スキルが総務で活かせます！」「丁寧な事務対応力に惹かれました」「マルチタスク力をここで活かせます」
・全体で60〜75文字以内。件名テキストのみ出力（解説文・改行・「**」禁止）

【元の件名テンプレート】
【面接確約】総務｜未経験歓迎｜創業35年｜ベテランのOJTで着実に成長できる環境☆｜年収賞与年2‐3回

【レジュメ】
${resume}`,
    },

    // ── ジアス／人材コーディネーター（経験者）────────────────
    jias_coord_exp: {
      label: 'ジアス／コーディネーター（経験者）',
      subject: '【非公開求人／面接確約】あなただけ27万円スタート人材コーディネーター★転勤なし★設立35年の業界老舗安定企業★ノルマなしで協力し合う環境★定期的な勉強会で営業スキルが磨ける',
      jobDescription: '',
      bodyTemplate: `ジアスグループ代表の渡邉と申します。
あなた様のご経歴を拝見し、ぜひ一度お話をさせていただきたいと思いご連絡しました。
今回の募集は広く公開しておらず、弊社が選考にお呼びしたい方だけにご連絡しておりますので、ご興味をもっていただけると大変嬉しいです！

☆外国スタッフへの連絡も基本的に日本語でのコミュニケーション、言葉が通じない場合は各国の通訳コーディネーターがサポートいたしますのでご安心ください。
＼＼経験が活かせるポイント／／
{{INSERTION}}

【当社が提供できる転職のメリット】
☆社内研修に力を入れています。
入社研修はもちろんのこと、ZOOMを使っての営業スキル研修、2ヵ月に1回の全体勉強会と多くの研修をしていますので、業界未経験者の方でも業界の知識や営業スキルを身につけることができます。

☆転勤はナシ
当社は営業エリアを絞って展開しています。
望まない転居を伴う転勤はありません。

☆ノルマはナシ
営業所での達成目標はありますが、個人のノルマはありません。
また、営業所の達成率に応じてインセンティブも支給しています！

☆成果が出しやすい！
当社は派遣サービスだけではなく、特定技能人材サービスも提供しています。
紹介できるスタッフも日本人だけでないため、成果を上げやすい環境です！

☆賞与とは別に目標達成インセンティブあり
達成した営業所には達成率に応じてインセンティブを支給
10ー30万円程度基本給に加えてもらっている社員もいるくらいです☆

文章や求人票のみではお伝えしきれないこともございますので、ぜひ直接お話しさせてください。
気になることがございましたら、まずはご応募ください。
メッセージでのやり取りや、直接お会いした際になんでもお答えします！
あなたからのご応募・ご連絡を、心よりお待ちしています。
※ご連絡いただいた方から対応させていただきますのでお早めにご連絡いただけると助かります。
◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇
株式会社ジアス　代表取締役　渡邉廣重
TEL：058-326-8555
mail：hiroshige-w@the-earth.co.jp
◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇`,
      reasonPrompt: (resume) => `以下のレジュメを分析し、この候補者に向けたスカウト理由を1段落（改行なし）で作成してください。「*」「**」禁止・断定的表現禁止・解説文禁止・箇条書き禁止。

【重要：文字数ルール】
・文末は必ず「スカウトを送りました。」で終わること（この11文字も含めて合計110〜150文字以内）
・「スカウトを送りました。」の直前は必ず「〜と思い、」「〜と感じ、」「〜と考え、」のいずれかにすること（例：「ぜひ一度お話ししたいと思い、スカウトを送りました。」「当社でご経験を発揮いただけると感じ、スカウトを送りました。」）
・「〜ており、スカウトを送りました。」「〜があり、スカウトを送りました。」「〜力があり、スカウトを送りました。」など、状況説明・列挙で繋げることは絶対禁止
・「（名詞）、スカウトを送りました。」「（名詞）をスカウトを送りました。」の形は絶対禁止
・出力は必ず最後まで完成させること

【書き出しパターン（毎回ランダムに1つ選ぶ）】
A: ◎◎（人材業界・営業・コーディネーター・採用担当など具体的な経験）のご経験をお持ちのあなたに、ぜひ当社でそのご経験を活かしていただきたいと思いご連絡しました。
B: ◎◎（経験・業界・職種）のご経歴を拝見し、当社のコーディネーター職に向いていると感じてご連絡しました。
C: ◎◎（実績・スキル）を積まれてきたあなたのプロフィールが印象的で、ぜひ一度お話ししたいと思いご連絡いたしました。
D: ◎◎（具体的な業務経験・実績）に魅力を感じ、当社でぜひ力を発揮していただきたいと思いご連絡しました。

【内容構成】書き出しの後、当社の環境（転勤なし・ノルマなし・2ヶ月に1回の勉強会から1〜2点）と候補者スキルの接点を示して1段落にまとめること。

【レジュメ】
${resume}`,
      insertionPrompt: (resume) => `以下のレジュメを読み、採用担当者として候補者本人に直接語りかける文体で2文（計80〜110文字）を書いてください。

【文体ルール（最重要）】
・採用担当者が候補者に直接話す文体にすること（「あなたの〜は当社のコーディネーター業務でも力になります」「〜で積んだ〜を、当社でも発揮していただけます」など）
・「〜に貢献できるでしょう」「〜に繋がると考えます」「〜と思います」「〜できるでしょう」など、外から評論・推測する表現は絶対禁止

【内容ルール】
・営業・接客・人材管理・採用・折衝など、コーディネーター業務に関係する経験を優先すること（建設・技術・製造系の経験は無理に繋げないこと）
・レジュメの具体的な職場名・業務内容・実績を根拠にすること
・「すぐ活かせる」「活かせる点です」「活躍していただける」「確信」「即戦力」「貴社」禁止
・1文目と2文目で同じ文型を繰り返さないこと
・「**」「・」などの記号禁止。挿入文のみ出力。解説不要。文末「。」

【レジュメ】
${resume}`,
      subjectPrompt: (resume) =>
`以下のレジュメを参考に、この候補者に特化したスカウト件名を1行で作成してください。
・元の件名をベースに、冒頭の【】内だけを差し替える
・【】の中は10〜20文字：候補者の人材・営業・コーディネーター経験の具体的な訴求文
・例：「人材派遣3年の経験に惹かれました」「営業経験がコーディネーターで活かせます」「採用担当経験をここで活かせます」
・全体で60〜75文字以内。件名テキストのみ出力（解説文・改行・「**」禁止）

【元の件名テンプレート】
【非公開求人／面接確約】あなただけ27万円スタート人材コーディネーター★転勤なし★設立35年の業界老舗安定企業★ノルマなしで協力し合う環境★定期的な勉強会で営業スキルが磨ける

【レジュメ】
${resume}`,
    },

    // ── ジアス／人材コーディネーター（未経験者）──────────────
    jias_coord_noexp: {
      label: 'ジアス／コーディネーター（未経験者）',
      subject: '【非公開求人／面接確約】人材コーディネーター★転勤なし★設立35年目の老舗安定企業★ノルマなし★メンバー同士で協力し合う文化★定期的な勉強会で未経験者でも安心',
      jobDescription: '',
      bodyTemplate: `ジアスグループ代表の渡邉と申します。
あなた様のご経歴を拝見し、ぜひ一度お話をさせていただきたいと思いご連絡しました。
今回の募集は広く公開しておらず、弊社が選考にお呼びしたい方だけにご連絡しておりますので、ご興味をもっていただけると大変嬉しいです！
{{INSERTION}}

【ジアスについて】
当社は東海エリアで35年間、人材サービスを中心に展開。
現在は、外国人特定技能サービスを積極的に展開。介護、外食、建設といった多岐にわたる分野で、多くの企業様にご利用いただいております。

☆外国スタッフへの連絡も基本的に日本語でのコミュニケーション、言葉が通じない場合は各国の通訳コーディネーターがサポートいたしますのでご安心ください。

【当社が提供できる転職のメリット】
☆社内研修に力を入れています。
入社研修はもちろんのこと、ZOOMを使っての営業スキル研修、2ヵ月に1回の全体勉強会と多くの研修をしていますので、未経験者の方でも業界の知識や営業スキルを身につけることができます。

☆転勤はナシ
当社は営業エリアを絞って展開しています。
望まない転居を伴う転勤はありません。

☆ノルマはナシ
営業所での達成目標はありますが、個人のノルマはありません。
また、営業所の達成率に応じてインセンティブも支給しています！

☆成果が出しやすい！
当社は派遣サービスだけではなく、特定技能人材サービスも提供しています。
紹介できるスタッフも日本人だけでないため、成果を上げやすい環境です！

☆賞与とは別に目標達成インセンティブあり
達成した営業所には達成率に応じてインセンティブを支給
10ー30万円程度基本給に加えてもらっている社員もいるくらいです☆

文章や求人票のみではお伝えしきれないこともございますので、ぜひ直接お話しさせてください。
気になることがございましたら、まずはご応募ください。
メッセージでのやり取りや、直接お会いした際になんでもお答えします！
あなたからのご応募・ご連絡を、心よりお待ちしています。
※ご連絡いただいた方から対応させていただきますのでお早めにご連絡いただけると助かります。
◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇
株式会社ジアス　代表取締役　渡邉廣重
TEL：058-326-8555
mail：hiroshige-w@the-earth.co.jp
◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇◆◇`,
      reasonPrompt: (resume) => `以下のレジュメを分析し、この候補者に向けたスカウト理由を1段落（改行なし）で作成してください。「**」禁止・断定的表現禁止・解説文禁止。「未経験」という言葉は使わないこと。

【重要：文字数ルール】
・文末は必ず「スカウトを送りました。」で終わること（この11文字も含めて合計110〜150文字以内）
・「スカウトを送りました。」の直前は必ず「〜と思い、」「〜と感じ、」「〜と考え、」のいずれかにすること（例：「ぜひ一度お話ししたいと思い、スカウトを送りました。」「当社でご経験を発揮いただけると感じ、スカウトを送りました。」）
・「〜ており、スカウトを送りました。」「〜があり、スカウトを送りました。」「〜力があり、スカウトを送りました。」など、状況説明・列挙で繋げることは絶対禁止
・「（名詞）、スカウトを送りました。」「（名詞）をスカウトを送りました。」の形は絶対禁止
・出力は必ず最後まで完成させること

【書き出しパターン（毎回ランダムに1つ選ぶ）】
A: ◎◎（コーディネーター業務に活きるスキルを具体的に。例：人と接する仕事・傾聴・調整業務）の経験で培った◎◎（コミュニケーション力・傾聴力・調整力など）を活かせる職場です。
B: ◎◎（職種・業務内容）で磨かれた◎◎（強み）が、当社のコーディネーター職に向いていると感じてご連絡しました。
C: ◎◎（具体的な経験・実績・人柄）のあなたのプロフィールを拝見し、ぜひ一度お話ししたいと思いご連絡いたしました。

【内容構成】書き出しの後、①業界・職種の知識は不問・入社研修と定期勉強会が充実している点、②候補者の具体的な強みが当社で活きる点を自然につなげて1段落にまとめること。

【レジュメ】
${resume}`,
      insertionPrompt: (resume) => `以下のレジュメを読み、採用担当者として候補者本人に直接語りかける文体で1文（45〜65文字）を書いてください。「未経験」は使わないこと。

【文体ルール（最重要）】
・採用担当者が候補者に直接話す文体にすること（「あなたの〜を、当社のコーディネーターとしての場で発揮いただける」「〜で身についた〜は、当社でも力になります」など）
・「〜に向いていると感じます」「〜に繋がると考えます」「〜できるでしょう」など、外から評論する表現は絶対禁止

【内容ルール】
・レジュメの具体的な経験・強み・スキルを根拠にすること
・「活躍していただける」「確信」「即戦力」「活かせる点です」「未経験」禁止
・「**」「・」などの記号禁止。挿入文のみ出力。解説不要。文末「。」

【レジュメ】
${resume}`,
      subjectPrompt: (resume) =>
`以下のレジュメを参考に、この候補者に特化したスカウト件名を1行で作成してください。
・元の件名をベースに、冒頭の【】内だけを差し替える
・【】の中は10〜20文字：候補者のスキル・経験から「コーディネーターで活かせる強み」が伝わる訴求文。「未経験」は使わない
・例：「傾聴力・調整力に惹かれました」「接客スキルがコーディネーターで活きます」「人と関わる仕事の経験が活かせます」
・全体で60〜75文字以内。件名テキストのみ出力（解説文・改行・「**」禁止）

【元の件名テンプレート】
【非公開求人／面接確約】人材コーディネーター★転勤なし★設立35年目の老舗安定企業★ノルマなし★メンバー同士で協力し合う文化★定期的な勉強会で未経験者でも安心

【レジュメ】
${resume}`,
    },

    // ── 松原興業／施工スタッフ（経験者）──────────────────────
    matsubara_exp: {
      label: '松原興業／施工（経験者）',
      subject: '【<@直近の勤務先会社名>のご経験を拝見しました！／ぜひ一度お会いしませんか？】◆面接確約／前職給与保証／年間休日127日／月給30万円以上！',
      jobDescription: '',
      bodyTemplate: `＃年収400万円以上（1年目）
＃月給28万円スタート
＃残業は月10時間以下
＃住宅手当あり
＃年間休日127日（土日祝休）
＃資格取得費用は全額会社負担
＃重機・クレーン操作が中心のスキルが身につく仕事
はじめまして。
株式会社松原興業 採用担当の林 俊彦と申します。
転職活動のご状況はいかがでしょうか。
<@直近の勤務先会社名>のご経歴を拝見し、ぜひ一度お話をさせていただきたいと思いご連絡しました。
このスカウトは、弊社が「ぜひお会いしたい」と判断した方だけにお送りしています。
転職活動中かどうかに関わらず、少しでも気になっていただけたら嬉しいです。

-- 松原興業ってどんな会社？ ---
愛知・岐阜・三重を中心に、河川・橋・道路などの公共土木工事における仮設工事を手がける会社です。
大手ゼネコンの一次請けとして50年以上の実績があり、業績への影響はほぼありませんでした。
直近5年の定着率は95%以上。
在籍社員の半数以上が勤続10年を超えているのが、この会社の居心地の良さを物語っています。

＼ あなたの経験が、ここで活きます ／
{{INSERTION}}

＼＼働き方のポイント／／
年収：1年目から400万円以上が目安
月給：28万円スタート（経験・能力考慮で加給あり）
残業：月10時間以下（直行直帰OK）
休日：年間127日、土日祝休み、有給取得しやすい環境
手当：住宅手当・家族手当・皆勤手当など充実
資格：アーク溶接・玉掛け・移動式クレーンなど20種類以上を全額会社負担で取得可能
仕事は「体力だけ」の現場仕事ではありません。
クレーンやパイラーなど大型機械を操作するスキルが身につく、技術職としての一面もあります。

--- まずは話すだけでも ---
求人票や文章だけではお伝えしきれないことも多くあります。
応募前のご質問も歓迎していますので、気軽にご連絡ください。
※ご連絡いただいた方から対応させていただきますのでお早めにご連絡いただけると助かります。
あなたからのご応募を、心よりお待ちしています。
■□■□■□■□■□■□■□■
株式会社松原興業
採用担当　：林
Tel:052-651-9388
■□■□■□■□■□■□■□■`,
      reasonPrompt: (resume) => `以下のレジュメを分析し、この候補者に向けたスカウト理由を110文字以上150文字以内（改行なし・1段落）で作成してください。「*」「**」禁止・断定的表現禁止・解説文禁止・箇条書き禁止。文末は必ず「スカウトを送りました。」で終わること。出力は必ず最後まで完成させること。

【書き出しの必須ルール（最重要）】
書き出しは下記A-1/A-2/B-1/B-2のいずれかの文型をそのまま使い、◎◎部分だけをレジュメの内容で埋めること。文型を言い換えたり、「〜を担当していました。」のように候補者本人が自分の経歴を語るような自己紹介文で書き出さないこと。主語は必ず「あなた」（またはそれに相当する「あなたの経験」等）にすること。
・在籍期間が短い場合（1年未満など）は、「直近◯カ月間」のように月数を数字で強調して書き出さないこと。期間の長さには触れず、業務内容から書き始めること。
・肩書き・役職名（サービスエンジニア等）は、レジュメに実際に書かれている表記のみ使用すること。レジュメにない肩書きを推測で補わないこと。

【経験の判定】レジュメ全体を読み、以下のどちらかで作成すること。
■パターンA（施工・土木・建設・重機・クレーン・とび・電気工事など直接の現場施工経験がある場合）
書き出しパターン（ランダムに1つ選ぶ）：
A-1: ◎◎（工事種別・担当工程・資格・実績年数など具体的な施工経験）のご経験をお持ちのあなたに、ぜひ当社でそのご経験を活かしていただきたいと思いご連絡しました。
A-2: ◎◎（施工経験・資格）のご経歴を拝見し、当社の仮設工事業務でその力を発揮していただけると感じてご連絡しました。
その後：年間休日127日・残業月10時間以下・資格取得全額負担と候補者スキルの接点を示して締めること。

■パターンB（塗装・工場ライン・物流・ドライバーなど施工に近い現場系経験の場合）
書き出しパターン（ランダムに1つ選ぶ）：
B-1: ◎◎（具体的な現場系経験）でご経験を積まれたあなたに、ぜひ当社でその経験を活かしていただきたいと感じご連絡しました。
B-2: ◎◎（具体的な経験・スキル）のあなたのプロフィールを拝見し、当社の現場でもその力を発揮していただけると思いご連絡しました。
その後：建設知識は不問・資格取得費用は全額会社負担・年間休日127日と候補者の強みをつなげて締めること。

【重要】経験年数が短くても「浅い」「短い」とは書かないこと。

【レジュメ】
${resume}`,
      insertionPrompt: (resume) => `以下のレジュメを分析し、次のテンプレートの（　）部分をレジュメの具体的な情報で埋めて2文を作成してください。

1文目：「（職場名）で（勤務年数）担当してきた（具体的な施工経験・資格・実績）は、当社の（仮設工事・重機操作・クレーン作業の具体的な場面）においてそのまま力になります。」
2文目：「また、（別の職場または別資格・業務）での（具体業務・役割）も、当社の（別の場面）で直接通じる強みです。」

【絶対禁止フレーズ】「すぐ活かせるポイントです」「活かせる点です」「活躍していただける」「確信」「即戦力」「貴社」
【書式禁止】「*」「**」「・」などの箇条書き記号・マークダウン禁止。文は通常の文体で続けること。
挿入文のみ出力。解説不要。文末「。」
【レジュメ】
${resume}`,
      subjectPrompt: (resume) =>
`以下のレジュメを参考に、この候補者に特化したスカウト件名を1行で作成してください。
・元の件名をベースに、冒頭の【】内だけを差し替える
・【】の中は10〜20文字：候補者の施工・現場経験の具体的な訴求文
・例：「とび職5年の経験に惹かれました」「重機経験が仮設工事で活かせます！」「クレーン資格保有に注目しました」
・全体で60〜75文字以内。件名テキストのみ出力（解説文・改行・「**」禁止）

【元の件名テンプレート】
【<@直近の勤務先会社名>のご経験を拝見しました！／ぜひ一度お会いしませんか？】◆面接確約／前職給与保証／年間休日127日／月給30万円以上！

【レジュメ】
${resume}`,
    },

    // ── 松原興業／施工スタッフ（未経験者）────────────────────
    matsubara_noexp: {
      label: '松原興業／施工（未経験者）',
      subject: '【<@直近の勤務先会社名>のご経験を拝見しました！／ぜひ一度お会いしませんか？】◆面接確約／前職給与保証／年間休日127日／月給30万円以上！',
      jobDescription: '',
      bodyTemplate: `☆今すぐ転職を考えていなくても大丈夫です
★年収400万円以上（1年目）
★月給28万円スタート
★残業は月10時間以下
★住宅手当あり
★年間休日127日（土日祝休）
★資格取得費用は全額会社負担
★「体力仕事」だけじゃない、重機・クレーン操作が身につく技術職
はじめまして。株式会社松原興業 採用担当の林 俊彦と申します。
<@直近の勤務先会社名>でのご経験を拝見し、ぜひ一度お話しさせていただきたいとご連絡しました。
建設・土木のご経験がなくても構いません。
このスカウトは、弊社が「ぜひお会いしたい」と判断した方だけにお送りしています。
今回の募集は広く公開しておらず、弊社が選考にお呼びしたい方だけにご連絡しておりますので、ご興味をもっていただけると大変嬉しいです！
{{INSERTION}}

-- 松原興業ってどんな会社？ ---
愛知・岐阜・三重を中心に、河川・橋・道路などの公共土木工事における仮設工事を手がける会社です。
大手ゼネコンの一次請けとして50年以上の実績があり、業績への影響はほぼありませんでした。
直近5年の定着率は95%以上。
＼ あなたの経験が、ここで活きます ／
飲食・ホテル・介護・運送・現場系——どんな職種であっても、
体を動かしてきた経験、チームで動いてきた経験、気を配りながら仕事をしてきた経験は、そのまま当社で活きます。
入社後はまず資格取得からスタート。
アーク溶接・玉掛け・クレーンなど、費用は全額会社負担です。
1年で9個、ゆくゆくは20個以上の資格が取得できます。
先輩社員のほとんどが、まったくの異業種・未経験からのスタートです。
＼＼働き方のポイント／／
年収：1年目から400万円以上が目安
月給：28万円スタート
残業：月10時間以下（直行直帰OK）
休日：年間127日、土日祝休み、有給取得しやすい環境
手当：住宅手当・家族手当・皆勤手当など充実
資格：20種類以上を全額会社負担で取得可能
「肉体労働だけ」ではなく、クレーンやパイラーといった大型重機を操作する技術職の一面があります。
覚えることが増えるほど、担当できる現場が増え、収入にも反映されます。
--- まずは話すだけでも ---
求人票や文章だけではお伝えしきれないことも多くあります。
応募前のご質問も歓迎していますので、気軽にご連絡ください。
※ご連絡いただいた方から対応させていただきますのでお早めにご連絡いただけると助かります。
あなたからのご応募を、心よりお待ちしています。
■□■□■□■□■□■□■□■
株式会社松原興業
採用担当　：林
Tel:052-651-9388
■□■□■□■□■□■□■□■`,
      reasonPrompt: (resume) => `以下のレジュメを分析し、この候補者に向けたスカウト理由を110文字以上150文字以内（改行なし・1段落）で作成してください。「*」「**」禁止・断定的表現禁止・「未経験」禁止・箇条書き禁止。文末は必ず「スカウトを送りました。」で終わること。出力は必ず最後まで完成させること。

【書き出しの必須ルール（最重要）】
書き出しは下記A-1/A-2/B-1/B-2のいずれかの文型をそのまま使い、◎◎部分だけをレジュメの内容で埋めること。文型を言い換えたり、「〜を担当していました。」のように候補者本人が自分の経歴を語るような自己紹介文で書き出さないこと。主語は必ず「あなた」（またはそれに相当する「あなたの経験」等）にすること。
・在籍期間が短い場合（1年未満など）は、「直近◯カ月間」のように月数を数字で強調して書き出さないこと。期間の長さには触れず、業務内容から書き始めること。
・肩書き・役職名は、レジュメに実際に書かれている表記のみ使用すること。レジュメにない肩書きを推測で補わないこと。

【経験の判定】レジュメを読み、以下のどちらかで作成すること。
■パターンA（塗装・工場ライン・物流・土木補助・警備など体を動かす現場系経験がある場合）
書き出しパターン（ランダムに1つ選ぶ）：
A-1: ◎◎（具体的な現場系経験）のご経験から身についた◎◎（体力・段取り力・安全意識など）を当社でも活かしていただけると感じご連絡しました。
A-2: ◎◎（経験・スキル）のあなたのプロフィールを拝見し、当社の現場でもその力を発揮していただけると思いご連絡しました。
その後：建設の知識は一切不問・資格取得費用は全額会社負担と候補者の強みをつなげて締めること。

■パターンB（現場系以外の経験の場合）
書き出しパターン（ランダムに1つ選ぶ）：
B-1: ◎◎（飲食・接客・介護など具体的な仕事）で培った◎◎（体力・気配り・チームワークなど）を活かせる職場です。
B-2: ◎◎（具体的な職種・経験）のあなたに、ぜひ当社で新しいキャリアに挑戦していただきたいと思いご連絡しました。
その後：建設の知識は一切不問・資格取得費用は全額会社負担と手に職をつけながら年収400万円以上を目指せる点を示して締めること。

【重要】「未経験」「経験なし」は絶対に使わないこと。

【レジュメ】
${resume}`,
      insertionPrompt: (resume) => `以下のレジュメを分析し、次のテンプレートの（　）部分をレジュメの具体的な情報で埋めて2文を作成してください。「未経験」「建設未経験」禁止。

1文目：「（職場名）で（勤務年数）培ってきた（具体的経験・体力・チームワーク・丁寧な作業等）は、当社の（施工現場の具体的な場面）においてそのまま力になります。」
2文目：「また、（別の職場または別業務）での（具体業務・役割）も、当社の（別の場面）で直接通じる強みです。」

【絶対禁止フレーズ】「すぐ活かせるポイントです」「活かせる点です」「活躍していただける」「確信」「即戦力」「未経験」
【書式禁止】「*」「**」「・」などの箇条書き記号・マークダウン禁止。文は通常の文体で続けること。
挿入文のみ出力。解説不要。文末「。」
【レジュメ】
${resume}`,
      subjectPrompt: (resume) =>
`以下のレジュメを参考に、この候補者に特化したスカウト件名を1行で作成してください。
・元の件名をベースに、冒頭の【】内だけを差し替える
・【】の中は10〜20文字：候補者のスキル・強みから「松原興業の現場で活きる力」が伝わる訴求文。「未経験」は使わない
・例：「体力・段取り力に惹かれました」「物流経験が現場作業で活かせます！」「チームワーク力をここで活かせます」
・全体で60〜75文字以内。件名テキストのみ出力（解説文・改行・「**」禁止）

【元の件名テンプレート】
【<@直近の勤務先会社名>のご経験を拝見しました！／ぜひ一度お会いしませんか？】◆面接確約／前職給与保証／年間休日127日／月給30万円以上！

【レジュメ】
${resume}`,
    },

  }; // ← CLIENTS_FALLBACK ここまで

  function getClient() {
    const active = Object.keys(CLIENTS).length > 0 ? CLIENTS : CLIENTS_FALLBACK;
    const sel = document.getElementById('sg-client-select');
    let key = sel ? sel.value : '';
    // v8.1 未選択時のフォールバックは、この画面の企業IDに紐づく会社の範囲内に限定する
    if (!key || !active[key]) {
      const company = getMappedCompany();
      try {
        const last = GM_getValue('doda_last_client', '');
        if (last && active[last]) {
          const lastCompany = (((active[last].label || '').split('／')[0]) || '').trim();
          if (!company || lastCompany === company) key = last;
        }
      } catch(e) {}
      if ((!key || !active[key]) && company) {
        key = Object.keys(active).find(k => ((((active[k].label || '').split('／')[0]) || '').trim() === company)) || '';
      }
      // v9.2: 企業IDが未学習でドロップダウンも未選択の場合、先頭のクライアント（＝別会社）を
      // 掴んでしまい、v8.7の社名整合ガードが必ず「社名不一致」で生成を止めていた。
      // 画面に表示されている社名が1社に特定できるなら、その会社のテンプレートを既定にする。
      if (!key || !active[key]) {
        try {
          const found = detectContextCompanies();
          if (found.length === 1) {
            key = Object.keys(active).find(k => ((((active[k].label || '').split('／')[0]) || '').trim() === found[0])) || '';
          }
        } catch(e) {}
      }
    }
    if (!key || !active[key]) key = Object.keys(active)[0];
    return active[key];
  }

  // ============================================================
  // 出力サニタイズ（「貢献します」系を自然表現へ置換）
  // ============================================================
  function dropContribution(text) {
    if (!text) return text;
    let t = text;
    // 文末系：〜に/へ貢献する(でしょう/ます/です/ました/ません) を自然な採用担当口調へ
    t = t.replace(/[にへ]\s*貢献(?:する|し|でき|いたし)?(?:ます|でしょう|でしょ|です|ました|ません)/g, 'で力になります');
    t = t.replace(/貢献(?:する|し|でき|いたし)?(?:ます|でしょう|でしょ|です|ました|ません)/g, '力になります');
    // 連用・接続系：〜に貢献し、／〜に貢献して／〜に貢献できる
    t = t.replace(/[にへ]\s*貢献し(て|、)/g, 'で力になり$1');
    t = t.replace(/[にへ]\s*貢献できる/g, 'で力になる');
    // 推測の他人行儀な締め（活かせる/発揮できる + でしょう）を断定口調へ
    t = t.replace(/活かせるでしょう/g, '活かせます');
    t = t.replace(/発揮できるでしょう/g, '発揮していただけます');
    t = t.replace(/役立つでしょう/g, '役立ちます');
    t = t.replace(/つながるでしょう/g, 'つながります');
    t = t.replace(/活きるでしょう/g, '活きます');
    // 「〜していただけるでしょう」など取りこぼし対策（v6.16）
    t = t.replace(/ていただけるでしょう/g, 'ていただけます');
    t = t.replace(/けるでしょう/g, 'けます');   // いける・築ける・動ける等
    t = t.replace(/せるでしょう/g, 'せます');   // 活かせる・任せる等
    t = t.replace(/えるでしょう/g, 'えます');   // 行える・支える等
    t = t.replace(/れるでしょう/g, 'れます');   // なれる・任せられる等
    t = t.replace(/として期待し(?:て(?:い|おり)ます|ます)/g, 'として発揮していただけます');
    t = t.replace(/期待し(?:て(?:い|おり)ます|ます)/g, '発揮していただけます');
    // 最後の保険：残った「でしょう」は「です」に（名詞・形容詞止め想定）
    t = t.replace(/でしょう。/g, 'です。');
    t = t.replace(/でしょう/g, 'です');
    // 「重ねる」系（禁止語）を「活かす」系へ置換（v6.23）
    t = t.replace(/重ねていただけます/g, '活かしていただけます');
    t = t.replace(/重ねていただける/g, '活かしていただける');
    t = t.replace(/重ねており/g, '活かしており');
    t = t.replace(/重ねてきた/g, '活かしてきた');
    t = t.replace(/重ねます/g, '活かします');
    t = t.replace(/重ねて/g, '活かして');
    t = t.replace(/重ねた/g, '活かした');
    t = t.replace(/重ねる/g, '活かす');
    t = t.replace(/重ね/g, '活かし');
    // 「活躍」（禁止語）の取りこぼし対策（v6.23）
    t = t.replace(/で活躍できます/g, 'を活かせます');
    t = t.replace(/でご活躍いただけます/g, 'で力を発揮していただけます');
    t = t.replace(/ご活躍いただけます/g, 'その力を発揮していただけます');
    t = t.replace(/活躍していただける/g, '力を発揮していただける');
    t = t.replace(/活躍/g, '力を発揮');
    // v7.8: 口語・相づち口調の除去（共通ルール：「〜されたのですね」「〜のですね」等の確認・相づち口調は禁止）。
    // Geminiが共通ルールを守らず「〜のですね」を出すことがあるための事後保険。過去形の相づちは丁寧過去へ、
    // それ以外は末尾の確認の「ね」を落として敬体を保つ。
    t = t.replace(/た(のですね|のですよね|んですね|んですよね)/g, 'ました'); // 例)されてきたのですね→されてきました
    t = t.replace(/ているのですね/g, 'ています');                              // 現在進行の相づち
    t = t.replace(/ですね(。|、|」|』|$)/g, 'です$1');                          // 残りの「〜ですね」→「〜です」
    t = t.replace(/ますね(。|、|」|』|$)/g, 'ます$1');                          // 「〜ますね」→「〜ます」
    // スプレッドシート「置換ルール」シートの動的置換を適用（v6.17）
    if (Array.isArray(REPLACE_RULES)) {
      REPLACE_RULES.forEach(rule => {
        if (!rule || !rule.find) return;
        const to = (rule.to != null) ? rule.to : '';
        try {
          let re;
          const m = /^\/(.*)\/([a-z]*)$/.exec(rule.find);  // /pattern/flags 形式なら正規表現
          if (m) {
            const flags = m[2].indexOf('g') >= 0 ? m[2] : (m[2] + 'g');
            re = new RegExp(m[1], flags);
          } else {
            re = new RegExp(rule.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'); // リテラル全置換
          }
          t = t.replace(re, to);
        } catch (e) { /* 不正な正規表現は無視 */ }
      });
    }
    // 取り残しの保険（残った「貢献」は除去。「活躍」は共通ルールで禁止語のため使わない）
    t = t.replace(/貢献/g, '力になる');
    return t;
  }

  // ============================================================
  // ユーティリティ
  // ============================================================
  // 硬すぎる/難解な言い回しを平易な敬体へ置換（理由・本文の両方で使用）v6.19
  function softenStiff(t) {
    return (t || '')
      .replace(/拝察いたします/gu, '感じます')
      .replace(/拝察します/gu, '感じます')
      .replace(/と存じます/gu, 'と思います');
  }

  // v6.20: 人材コーディネーター用の固定の締め文（モデルが手癖の締めに戻るのを強制置換）
  // v6.38: D列プロンプトが「3文目は必ず次の文をそのまま使う」として指定している文言に
  // 合わせて更新。旧文言（21文字）はD列の現行プロンプトが指定する文言（約50文字）より
  // 大幅に短く、常にこの固定文で締められることでスカウト理由の合計文字数が
  // 120〜150文字の指定を満たせず110文字前後で頭打ちになる不具合の原因になっていた。
  const COORD_CLOSER_LEAD = 'これまでのご経験を当社の人材コーディネーターでどう活かせるか、一度詳しくお話しできればと考え、';
  // v6.32: 服部用の固定の締めリード。Geminiが2文目を「当社の」で始める指示を守らず、
  // 汎用的な「ぜひ一度お話ししたいと思い」に戻ってしまう不具合が繰り返し発生したため、
  // プロンプト側の指示だけに頼らず、ここで機械的に強制する。
  const HATTORI_DEFAULT_LEAD = '当社の企画提案営業で、あなたのご経験をどのように活かせるか、一度詳しくお話しできればと考え、';

  // v6.38: 安全な位置（読点／ます・です等の活用語尾の直後）まで戻って文字列を切る共通ヘルパー。
  // 読点での切断は「〜は、。」のような壊れた文になり得るため（v6.30で一度問題化した事故と同型）、
  // 文の途中に差し込む用途（tryBuildの2文目以降の切り詰め）ではVERB_SAFE_MARKERSのみを使い、
  // 最終手段として必ず何か返す必要がある場面（1文目の切り詰め）だけFULL_SAFE_MARKERS＋強制カットを使う。
  const FULL_SAFE_MARKERS = ['、', 'ます', 'です', 'ました', 'ません', 'でした'];
  const VERB_SAFE_MARKERS = ['ます', 'です', 'ました', 'ません', 'でした'];
  function safeCutAt(text, room, opts) {
    opts = opts || {};
    const markers = opts.markers || FULL_SAFE_MARKERS;
    if (!text || text.length <= room) return text;
    if (room <= 0) return opts.forceCut ? '' : null;
    let bestEnd = -1;
    for (const m of markers) {
      let searchFrom = room;
      while (true) {
        const idx = text.lastIndexOf(m, searchFrom - 1);
        if (idx < 0) break;
        const endPos = idx + m.length;
        if (endPos <= room) { if (endPos > bestEnd) bestEnd = endPos; break; }
        searchFrom = idx; // roomをはみ出す位置だった場合はさらに前を探す
      }
    }
    // v9.4: しきい値0.6は厳しすぎ、安全な切断点があっても採用されずに強制カット
    // （単語の途中で切れる「〜商。」「〜と感じま。」）へ落ちる原因になっていた。
    if (bestEnd > room * 0.4) return text.slice(0, bestEnd);
    return opts.forceCut ? cleanTail_(text.slice(0, room)) : null;
  }

  // v9.4: 強制カットした文末に残る助詞・活用途中・読点を落とし、言葉として成立する位置で止める
  function cleanTail_(t) {
    let x = (t || '').replace(/[、,\s]+$/, '');
    const DANGLING = /(?:と(?:感|思|考)[じえ]?ま?|してい|ており|であ|につ|における|とし)$/;
    for (let i = 0; i < 3 && DANGLING.test(x); i++) x = x.replace(DANGLING, '');
    x = x.replace(/[はがをにでとやのへも、]+$/, '');
    return x;
  }

  function trimReason(text, clientLabel) {
    // v6.28: doda実画面のスカウト理由欄自体がmaxLength=150のため、
    // 175文字まで許してもsetReactValueのslice(0, maxLength)で結局150文字目で
    // 強制的に切られる。実際の欄の上限に合わせてMAXは150固定。
    const MAX = 150;
    const SUFFIX = 'スカウトを送りました。';
    const DEFAULT_LEAD = 'ぜひ一度お話ししたいと思い、';
    // クライアントラベルに「コーディネーター」を含む場合は締めを固定文へ強制
    const isCoord = /コーディネーター/.test(clientLabel || '');
    // v6.32: 服部は2文目が「当社の」から始まっていることを必須とする
    const isHattori = /服部/.test(clientLabel || '');
    const fallbackLead = isHattori ? HATTORI_DEFAULT_LEAD : DEFAULT_LEAD;
    text = softenStiff((text || '').trim());

    const extractLead = (t) => {
      const m = t.match(/([^。]*)スカウトを送りました。?\s*$/);
      return m && m[1] ? m[1].trim() : '';
    };
    // 服部は「当社の」で始まっていないリードは無条件で不正扱いにする
    const isValidLead = (l) => {
      if (!l) return false;
      if (isHattori) return l.startsWith('当社の');
      return true;
    };

    // 文（。）の数を数える。4文テンプレート型の出力かどうかの判定に使う。
    const sentenceCount = (text.match(/。/g) || []).length;
    // すでに正しく終わっていて150字以内、かつ（服部の場合は）リードが規定の型を
    // 満たしていればそのまま採用。
    // v7.3: 人材コーディネーターも、D列の4文テンプレート型プロンプト（3文以上で
    // 「スカウトを送りました。」で終わる）で生成された正常な出力は、固定クローザー
    // （COORD_CLOSER_LEAD）で2文へ潰さずそのまま活かす。従来はコーディネーターだと
    // 常に1文目＋固定クローザーの2文へ collapse され、4文プロンプトの2〜4文目が
    // 捨てられて合計110〜123字で頭打ちになっていた（120字を超えない不具合の原因）。
    // 短い／文末が崩れた出力は従来通り下の固定クローザー処理でフォールバックする。
    if (text.endsWith(SUFFIX) && text.length <= MAX && isValidLead(extractLead(text))
        && (!isCoord || sentenceCount >= 3)) {
      return text;
    }

    // クローズ文のリードを決定。コーディネーターは固定リードを強制、それ以外は本文から抽出
    let lead;
    if (isCoord) {
      lead = COORD_CLOSER_LEAD;
    } else {
      lead = extractLead(text);
      // v6.26: 「伺いたいこと」を具体的に書かせる新プロンプト（服部など）では
      // リード文が30文字を超えるのが正常なケースが多く、旧しきい値30だと
      // AIがせっかく作った具体的な理由が毎回DEFAULT_LEADの汎用文に潰されてしまっていた。
      // v6.29: ただし長すぎるリード（60文字超）を許すと、詳しい1文目と組み合わせた時に
      // 150文字をわずかに超えてしまうケースがある（良い例のリードは39文字程度）。
      // v6.32: 服部は「当社の」から始まっていないリードも不正とみなし、固定の型に差し替える。
      if (!isValidLead(lead) || lead.length > 60) lead = fallbackLead;
    }

    // クローズ文を取り除いた本文を、文（。）単位に分解
    const bodyText = text.replace(/[^。]*スカウトを送りました。?\s*$/, '').trim();
    const sents = bodyText.split('。').map(x => x.trim()).filter(Boolean);
    const first = sents[0] || '';

    // v6.29: 全面改修。文字数超過時、いきなり1文目を文字数で強制カットするのではなく、
    // (1)指定リードのまま文単位で収める→(2)ダメなら短い定型リードに差し替えて再挑戦
    // →(3)それでも1文目自体がMAXに収まらない場合のみ、安全な切断点（読点／ます・です等
    // 活用語尾の直後）まで戻って切る、という優先順位にする。1文目（本体の内容）を
    // 壊さないことを最優先し、「伺いたいこと」の具体性は最後に犠牲にする。
    // v9.7: 取り込めた文の数（used）も返す。締めのリードが長いと本文の2文目が
    // まるごと落ちて「経験＋待遇」だけの薄い文章になっていたため、
    // 短いリードで組んだ場合と比べて「本文をより多く残せるほう」を採用する。
    function tryBuild(leadCandidate) {
      const closer = leadCandidate + SUFFIX;
      let out = '';
      let used = 0;
      for (const sline of sents) {
        const cand = out + sline + '。';
        if ((cand + closer).length <= MAX) { out = cand; used++; continue; }
        // v6.38: そのまま追加すると収まらない場合、丸ごと諦める前に、動詞・丁寧語の
        // 活用語尾（ます/です等）の直後という安全な位置でだけ切って、入る分の内容を残す。
        // 読点での切断は「〜は、。」のような壊れた文になり得るため許可しない
        // （見つからなければ何もせず、このセンテンスは今まで通り丸ごと諦める＝安全側）。
        const room = MAX - out.length - closer.length - 1;
        if (room >= 10) {
          const cut = safeCutAt(sline, room, { markers: VERB_SAFE_MARKERS });
          if (cut) { out = out + cut + '。'; used++; }
        }
        break;
      }
      if (out) return { text: out + closer, used: used };
      if (first && (first + '。' + closer).length <= MAX) return { text: first + '。' + closer, used: 1 };
      return null;
    }

    // v9.7: 候補を3通り作り、本文（AIが書いた1文目・2文目）をより多く残せるものを選ぶ。
    // 従来は最初に成立した候補（長い締めのリード付き）をそのまま返していたため、
    // 「当社は〜」の2文目が丸ごと落ちて120文字を下回る出力が頻発していた。
    // 取り込めた文数が同じ場合は、元の締め（AIが書いたリード）を優先する。
    const candidates = [tryBuild(lead)];
    if (lead !== fallbackLead) candidates.push(tryBuild(fallbackLead));
    if (fallbackLead !== DEFAULT_LEAD && lead !== DEFAULT_LEAD) candidates.push(tryBuild(DEFAULT_LEAD));
    let best = null;
    for (const c of candidates) {
      if (!c) continue;
      if (!best) { best = c; continue; }
      if (c.used > best.used) best = c;                                   // 本文を多く残せるほうを優先
      else if (c.used === best.used && c.text.length > best.text.length) best = c; // 同数なら情報量が多いほう
    }
    if (best) return best.text;

    // 最終手段：定型リードでも1文目が長すぎる場合のみ、安全な位置で切り詰める
    // （ここは必ず何か返す必要があるため、読点も含む全マーカー＋強制カットを許可）
    const closer = DEFAULT_LEAD + SUFFIX; // v9.4 最短のリードにして1文目から削る量を最小にする
    const room = MAX - closer.length - 1;
    let cutFirst = safeCutAt(first, room, { markers: VERB_SAFE_MARKERS }); // ①活用語尾で切る
    if (!cutFirst) cutFirst = safeCutAt(first, room, { markers: FULL_SAFE_MARKERS }); // ②読点まで許容
    if (!cutFirst) cutFirst = safeCutAt(first, room, { forceCut: true }); // ③最後は強制（末尾を整形）
    return cleanTail_(cutFirst) + '。' + closer;
  }

  // ============================================================
  // GAS経由の一括生成（v6.40追加）
  // レジュメとクライアントIDだけをGASへ送り、Gemini呼び出し・トークンログ記録は
  // GAS側で完結させる。Gemini APIキーはGAS側のPropertiesServiceにのみ保存される。
  // ============================================================
  // UTF-8文字列（日本語のレジュメ含む）を安全にBase64化する（v6.43追加）
  // 通信経路でレジュメ内の改行がエスケープされずに届き、GAS側のJSON.parseが
  // 「Unterminated string in JSON」で失敗する事象への対策。生文字列で送るのをやめ、
  // Base64化することで改行・引用符などの特殊文字が経路上で一切崩れないようにする。
  function utf8ToBase64_(str) {
    return btoa(unescape(encodeURIComponent(str || '')));
  }

  // v9.0: 生成中の経過秒数表示（GASの応答待ちが長いときにフリーズと区別するため）
  let GEN_TICKER_ID = null;
  function startGenTicker_() {
    stopGenTicker_();
    let sec = 0;
    GEN_TICKER_ID = setInterval(() => {
      sec++;
      setStatus('⏳ 生成中…（' + sec + '秒／最大120秒）', '#005bac');
    }, 1000);
  }
  function stopGenTicker_() {
    if (GEN_TICKER_ID) { clearInterval(GEN_TICKER_ID); GEN_TICKER_ID = null; }
  }

  // v9.5: 外国籍の可能性でスキップされた時に、「📍 配信予約の欄へ移動」ボタンを
  // 「判定を無視して生成」ボタンに差し替える。押すと今回だけ判定をスキップして生成し、
  // ボタンは元に戻る。最終判断は人が行う運用のため、確認ダイアログを1回挟む。
  function setForeignOverrideUI(on, note) {
    const goto = document.getElementById('sg-goto-radio');
    let btn = document.getElementById('sg-force-generate');
    if (!on) {
      if (btn) btn.remove();
      if (goto) goto.style.display = '';
      return;
    }
    if (!goto || !goto.parentNode) return;
    goto.style.display = 'none';
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'sg-force-generate';
      btn.type = 'button';
      btn.style.cssText = 'width:100%;margin-top:10px;padding:9px;background:#fdecea;color:#d93025;border:2px solid #d93025;border-radius:5px;cursor:pointer;font-size:12px;font-weight:bold;line-height:1.5;';
      goto.parentNode.insertBefore(btn, goto);
      btn.addEventListener('click', () => {
        showConfirmModal({
          title: '判定を無視して生成しますか？',
          body: 'レジュメの記載から外国籍の可能性があると判定されています。<br>日本語でのやり取りや在留資格に問題がないことをご自身で確認したうえで、生成する場合のみ進めてください。',
          confirmText: 'このまま生成する',
          cancelText: 'やめておく',
          onConfirm: () => {
            FORCE_IGNORE_FOREIGN = true;
            setForeignOverrideUI(false);
            setStatus('⏳ 判定を無視して生成します…', '#d93025');
            document.getElementById('sg-generate')?.click();
          }
        });
      });
    }
    btn.textContent = '🚫→✅ 判定を無視して生成する' + (note ? '（判定根拠：' + note + '）' : '');
  }

  function generateAllViaGAS_(clientKey, resume) {
    return new Promise((resolve, reject) => {
      // v8.8: スプレッドシート未取得（内蔵CLIENTS_FALLBACK）の状態では、
      // clientKeyが旧形式（jias_somu_exp等）のためGAS側で必ずシート名エラーになる。
      // 旧キーを送らずにここで中止する。
      if (isUsingFallback()) {
        setFallbackNotice(true);
        reject(new Error('スプレッドシートを取得できていないため生成を中止しました。「🔄 キャッシュクリア」で再取得してください。'));
        return;
      }
      // v9.6: 重大バグ修正。v9.5はstopGenTicker_内でフラグを落としていたが、
      // startGenTicker_の冒頭でstopGenTicker_が呼ばれるため、リクエストを組み立てる前に
      // FORCE_IGNORE_FOREIGNがfalseへ戻り、ignoreForeignが常にfalseで送信されていた。
      // （「判定を無視して生成」を押しても再びスキップされるループの原因）
      const ignoreForeign = (FORCE_IGNORE_FOREIGN === true);
      FORCE_IGNORE_FOREIGN = false; // 1回きり。ここで確定させてから通信する
      startGenTicker_(); // v9.0: 生成中の経過秒数を表示
      // v9.9: GM_xmlhttpRequestのtimeoutが働かず経過秒数だけが増え続ける事象への保険。
      // 125秒で通信を打ち切り、必ずエラーとして返す。
      let watchdog = null;
      let finished = false;
      const finish = (fn, arg) => {
        if (finished) return;
        finished = true;
        if (watchdog) { clearTimeout(watchdog); watchdog = null; }
        stopGenTicker_();
        fn(arg);
      };
      const req = GM_xmlhttpRequest({
        method: 'POST',
        url: getGasUrl(),
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify({ clientKey, resumeTextB64: utf8ToBase64_(resume), ignoreForeign: ignoreForeign }), // v6.43: Base64化／v9.5: 判定スキップ指定
        timeout: 120000, // v9.0: GAS側の再生成込みで30秒を超えるため延長
        onload: function(res) {
          try {
            const json = JSON.parse(res.responseText);
            // v7.10: GAS v3が外国籍の可能性ありと判定した場合はstatus:"skipped"が返る
            if (json.status === 'skipped') {
              const err = new Error(json.message || '判定根拠の記載なし');
              err.skipped = true;
              finish(reject, err); return;
            }
            if (json.status !== 'ok') { finish(reject, new Error('GAS: ' + (json.message || '不明なエラー'))); return; }
            const data = json.data || {}; // v6.42: GASは{status, data:{subject,reason,insertion}}のネスト形式で返す
            if (!data.reason || !data.insertion) { finish(reject, new Error('GASからの応答が不完全です')); return; }
            // v8.3: GAS v7が原稿の勤務地から判定したエリアを保持（{{AREA}}の差し替えに使う）
            LAST_GAS_AREA      = (data.area || '').toString().trim();
            LAST_GAS_AREA_NOTE = (data.areaNote || '').toString().trim();
            finish(resolve, data); // { subject, reason, insertion, area, areaNote }
          } catch(e) {
            // v9.8: GASがJSONではなくHTMLを返した場合の原因切り分け。
            // ログイン要求・承認要求・GAS側のエラーページ・実行時間超過のいずれかで起きる。
            const body = (res && res.responseText) || '';
            if (/^\s*<(!DOCTYPE|html)/i.test(body)) {
              const t = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
              const head = body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
              finish(reject, new Error('GASがJSONではなくHTMLを返しました（ログイン要求・承認要求・GAS側エラーの可能性）。'
                + 'デプロイの「アクセスできるユーザー：全員」と、コード更新後の再デプロイをご確認ください。'
                + '［' + (t || head) + '］'));
              return;
            }
            finish(reject, new Error('GASレスポンス解析エラー: ' + e.message));
          }
        },
        onerror:   function(e) { finish(reject, new Error('GAS通信エラー (status: ' + e.status + ')')); },
        ontimeout: function()  { finish(reject, new Error('GASタイムアウト（120秒を超えました。時間をおいてもう一度お試しください）')); }
      });
      watchdog = setTimeout(() => {
        try { if (req && typeof req.abort === 'function') req.abort(); } catch(e) {}
        finish(reject, new Error('GASからの応答が125秒たっても返りませんでした。時間をおいてもう一度お試しください'));
      }, 125000);
    });
  }

  // callGeminiが行っていた後処理（バッククォート・アスタリスク除去、貢献語の置換、置換ルール適用）を
  // GASから返ってきたテキストにも同様に適用する
  function sanitizeGasField_(text) {
    return dropContribution((text || '').trim().replace(/`/g, '').replace(/\*+/g, ''));
  }

  function trimIncomplete(text) {
    const lines = text.trim().split('\n');
    const original = [...lines];
    // 「。」「」」「！」「？」などの文末記号で終わる行まで残す
    while (lines.length > 0 && !/[。！？」』）))]$/.test(lines[lines.length - 1].trim())) { lines.pop(); }
    // 全行削除されてしまった場合は元のテキストをそのまま返す（空欄防止）
    return lines.length > 0 ? lines.join('\n') : original.join('\n');
  }

  // v6.19: 挿入文の安全装置。スカウト理由用の締め文混入や語尾崩れを除去
  function cleanInsertion(text) {
    let t = (text || '').trim().replace(/\n{2,}/g, '\n');
    // 装飾見出し行（☆…☆ / ★…★ / ＼…／ / ⇒☆…☆ 等）を除去。本文テンプレ側に既に見出しがあるため二重防止
    t = t.split('\n')
         .filter(l => !/[☆★]/.test(l) && !/[＼\\].*[／\/]/.test(l))
         .join('\n').trim();
    // 「スカウトを送りました。」は理由側専用。挿入文に混入したら直前の接続句ごと除去
    t = t.replace(/\s*(?:ぜひ[^。]*?)?(?:と思い、|と感じ、|と考え、)?スカウトを送りました。?\s*$/u, '').trim();
    // よくある語尾崩れの補正（辞書形＋です は常に誤りのため全箇所を補正）
    t = t.replace(/てくるです/gu, 'てきます')
         .replace(/ていくです/gu, 'ていきます')
         .replace(/がるです/gu, 'がります')   // 繋がる/広がる/上がる等
         .replace(/わるです/gu, 'わります')   // 関わる/変わる等
         .replace(/になるです/gu, 'になります')
         .replace(/するです/gu, 'します')
         .replace(/できるです/gu, 'できます')
         .replace(/あるです/gu, 'あります')
         .replace(/となることです/gu, 'となります')   // 「強みとなることです」等
         .replace(/つながることです/gu, 'つながります')
         .replace(/繋がることです/gu, '繋がります')
         .replace(/になりて/gu, 'になって')           // 「力になりて」→「力になって」
         .replace(/なりていただけ/gu, 'なっていただけ');
    t = softenStiff(t); // 「拝察いたします」等の硬い表現を平易化
    t = trimIncomplete(t);
    t = addConnective(t); // 2文目が接続詞で始まっていなければ「また、」を補う
    return t;
  }

  // 2文目以降が接続詞で始まっていなければ「また、」を補い、並列感を解消（本文挿入用）v6.19
  function addConnective(t) {
    const CONN = '(?:また|さらに|加えて|そして|加え|一方|特に|中でも|ただ|なお)';
    return (t || '').replace(/。([ \t　]*\n?[ \t　]*)(?=\S)/gu, (full, gap, offset, str) => {
      const after = str.slice(offset + full.length);
      if (new RegExp('^' + CONN).test(after)) return full; // 既に接続詞ならそのまま
      return '。' + gap + 'また、';
    });
  }

  // ============================================================
  // v8.2 エリア差し替え
  // 本文テンプレートに {{AREA}} が含まれる場合、レジュメの居住地から
  // 「エリアルール」シートの該当行を選び、その文言へ機械的に置き換える。
  // AIは一切介さないため、生成のたびに文言が揺れることはない。
  // ============================================================
  const PREF_LIST = [
    '北海道','青森県','岩手県','宮城県','秋田県','山形県','福島県','茨城県','栃木県','群馬県',
    '埼玉県','千葉県','東京都','神奈川県','新潟県','富山県','石川県','福井県','山梨県','長野県',
    '岐阜県','静岡県','愛知県','三重県','滋賀県','京都府','大阪府','兵庫県','奈良県','和歌山県',
    '鳥取県','島根県','岡山県','広島県','山口県','徳島県','香川県','愛媛県','高知県','福岡県',
    '佐賀県','長崎県','熊本県','大分県','宮崎県','鹿児島県','沖縄県'
  ];

  // レジュメから居住地の手がかり（都道府県と、その周辺テキスト）を取り出す
  function getResumeAreaInfo(resumeText) {
    const t = (resumeText || '').replace(/[ \t\u3000]+/g, ' ');
    // 「一番先に出てくる都道府県」を採用する。
    // リスト順で先に見つけたものを返すと、居住地の直後に職歴の勤務地が続く場合に
    // 職歴側の県（例：居住地=愛知県／職歴=東京都）を拾ってしまうため、出現位置で判定する。
    const findPref = (str) => {
      if (!str) return '';
      let best = '', bestPos = -1;
      for (const p of PREF_LIST) {
        let pos = str.indexOf(p);
        if (pos < 0) {
          const short = p.replace(/[都道府県]$/, '');
          if (short.length >= 2) pos = str.indexOf(short);
        }
        if (pos >= 0 && (bestPos < 0 || pos < bestPos)) { bestPos = pos; best = p; }
      }
      return best;
    };

    // まず「現住所」「居住地」などの近傍40文字を優先的に見る（職歴内の地名の誤検出を避けるため）
    let snippet = '';
    const m = t.match(/(?:現住所|居住地|お住まい|住所|最寄(?:り)?駅|勤務地希望|希望勤務地)[^\n]{0,40}/);
    if (m) snippet = m[0];

    let pref = findPref(snippet);
    let source = pref ? '居住地欄' : '';
    if (!pref) {
      pref = findPref(t);
      source = pref ? 'レジュメ全体' : '';
    }
    return { pref: pref, snippet: snippet, source: source };
  }

  // 既定値行（どのキーワードにも一致しなかった場合に使う行）かどうかを判定する。
  // 仕様上は半角アスタリスク1文字だが、シートへの記入をAIに任せるとエスケープされて
  // 「\*」と入るケースがあるため、表記ゆれを許容する（v8.5）
  function isDefaultMatch_(match) {
    const m = (match || '').trim().replace(/^\\+/, '');
    return m === '*' || m === '＊' || m === 'すべて' || m === '全て' || m === '既定' || m === 'デフォルト';
  }

  // 会社名とレジュメから、{{AREA}} に入れる文言を決める
  // v8.4 優先順位：
  //   ⓪ その行のJ列「エリア」（明示指定。岐阜行・愛知行のように行を分けている場合はこれで確定）
  //   ① エリアルールシートの一致行（手動の例外上書き）
  //   ② GASが【原稿】の勤務地から判定したエリア
  //   ③ エリアルールの既定値（* 行）
  //   ④ 何も無ければ空文字
  function resolveArea(companyName, resumeText, rowArea) {
    const info  = getResumeAreaInfo(resumeText);

    // ⓪ J列で明示指定されていれば無条件でそれを使う（推測を挟まない）
    if (rowArea) {
      return { text: rowArea, pref: info.pref, source: info.source, via: 'row', found: true };
    }

    const hay   = (info.snippet || '') + ' ' + (info.pref || '');
    const rules = (AREA_RULES || []).filter(r => !r.company || r.company === companyName);

    // ① 手動の上書きルール
    for (const r of rules) {
      if (isDefaultMatch_(r.match)) continue;
      const keys = r.match.split(/[\/、,\s]+/).map(k => k.replace(/^\\+/, '')).filter(Boolean);
      if (keys.some(k => hay.indexOf(k) >= 0)) {
        return { text: r.text, pref: info.pref, source: info.source, via: 'rule', found: true };
      }
    }

    // ② 原稿の勤務地からGASが判定したエリア
    if (LAST_GAS_AREA) {
      return { text: LAST_GAS_AREA, pref: info.pref, source: info.source, via: 'genko', found: true };
    }

    // ③ 既定値
    const def = rules.find(r => isDefaultMatch_(r.match));
    if (def) {
      return { text: def.text, pref: info.pref, source: info.source, via: 'default', found: true };
    }

    return { text: '', pref: info.pref, source: info.source, via: 'none', found: false };
  }

  function setAreaNote(msg, color) {
    const el = document.getElementById('sg-area-note');
    if (!el) return;
    el.textContent = msg || '';
    el.style.color = color || '#0b7a3b';
    el.style.display = msg ? 'block' : 'none';
  }

  function composeBody(insertionText) {
    const cleaned  = cleanInsertion(insertionText);
    const client   = getClient();
    let body = (client.bodyTemplate || '').replace(INSERTION_MARKER, cleaned);

    if (body.indexOf(AREA_MARKER) >= 0) {
      const companyName = (client.label || '').split('／')[0];
      const resumeText  = (document.getElementById('sg-resume')?.value || '');
      const area = resolveArea(companyName, resumeText, client.area);

      if (area.found) {
        body = body.split(AREA_MARKER).join(area.text);
        const pref = area.pref ? area.pref + '（' + (area.source || '-') + '）' : '居住地を検出できず';
        if (area.via === 'row') {
          setAreaNote('📍エリア：「' + area.text + '」（シートJ列の指定）', '#0b7a3b');
        } else if (area.via === 'rule') {
          setAreaNote('📍エリア判定：' + pref + ' → 「' + area.text + '」（エリアルールシートの上書き）', '#0b7a3b');
        } else if (area.via === 'genko') {
          setAreaNote('📍エリア判定：' + pref + ' → 「' + area.text + '」（原稿の勤務地から判定'
            + (LAST_GAS_AREA_NOTE ? '：' + LAST_GAS_AREA_NOTE : '') + '）', '#0b7a3b');
        } else {
          setAreaNote('📍エリア判定：原稿の勤務地を読み取れなかったため既定値「' + area.text + '」を使用しました（' + pref + '）。原稿の勤務地欄をご確認ください', '#b26a00');
        }
      } else {
        // 判定材料が何も無い場合はマーカーが本文に残らないよう空文字にし、警告を出す
        body = body.split(AREA_MARKER).join('');
        setAreaNote('⚠ エリアを判定できませんでした。原稿（F列）の勤務地欄か「エリアルール」シートの既定値（*行）をご確認ください（{{AREA}}は空欄で出力しました）', '#c00');
      }
    } else {
      setAreaNote('');
    }

    return body;
  }

  // ============================================================
  // 件名の固定部分（【】の前後にある条件文言）をAIに任せず、
  // 元の件名テンプレート（client.subject）から機械的に抜き出して結合する（v6.25）
  // これまでAIが「【】の外は変えない」という指示を守りきれず、
  // 固定条件部分（／あなただけ25万円スタート！等）を省略してしまう不具合が
  // 何度も発生していたため、AIには【】の中身だけを作らせ、それ以外は常にコードで復元する。
  // v6.36: クライアントによって【】がテンプレートの先頭（服部・ジアス等）にも
  // 末尾（松原興業）にも来るため、【】の前後どちらに固定文言があっても
  // 対応できるよう汎用化した。
  // ============================================================
  // v10.4: 件名テンプレートに【】が2つ以上あるケースへの対応。
  // これまでは「最初の【】＝AIが書き換える枠」と決め打ちしていたため、
  // 松原興業の重機オペレーター（未経験者）のように先頭が固定条件
  // （【月給28万円スタート】…【<@直近の勤務先会社名>のご経験を活かしませんか？】）だと
  // 固定したい条件のほうが生成文で上書きされていた。
  // 判定の優先順位は次のとおり。
  //  ① テンプレートに {{AI}}（または【{{AI}}】）があれば、そこをAI枠にする（最優先・明示指定）
  //  ② {{AI}} が無く【】が複数あるときは、dodaの差し込みタグ <@…> を含む【】をAI枠にする
  //  ③ それ以外は従来どおり最初の【】をAI枠にする
  function splitSubjectTemplate(baseSubject) {
    if (!baseSubject) return { before: '', after: '' };
    const cut = (idx, len) => ({
      before: baseSubject.slice(0, idx),
      after:  baseSubject.slice(idx + len)
    });
    // ① 明示マーカー
    const mk = baseSubject.match(/【\s*\{\{\s*AI\s*\}\}\s*】|\{\{\s*AI\s*\}\}/);
    if (mk) return cut(baseSubject.indexOf(mk[0]), mk[0].length);
    // ②③ 【】の抽出
    const brackets = [];
    const re = /【[\s\S]*?】/g;
    let m;
    while ((m = re.exec(baseSubject)) !== null) brackets.push({ text: m[0], index: m.index });
    if (!brackets.length) return { before: '', after: baseSubject };
    let target = brackets[0];
    if (brackets.length > 1) {
      const tagged = brackets.filter(b => /<@[\s\S]*?>/.test(b.text));
      if (tagged.length) target = tagged[tagged.length - 1];
    }
    return cut(target.index, target.text.length);
  }

  // 件名の全体上限（doda件名欄・運用ルールに合わせて100文字厳守）。調整する場合はここだけ変える。
  const MAX_SUBJECT_LEN = 100;

  // AIが【】内に、固定部分(before/after)で既に付く条件文言（◆創業154年／賞与…／テレアポなし等）を
  // 重ねて入れてしまうと、コード結合後に条件が二重化して件名が長くなる（服部135文字の主因）。
  // before+afterを区切り文字で条件チャンクに割り、inner内に同じチャンクがあれば取り除いて二重化を防ぐ。
  function dedupeSubjectInner(inner, before, after) {
    if (!inner) return inner;
    const fixed = (before || '') + (after || '');
    if (!fixed) return inner;
    const chunks = fixed
      .split(/[◆／｜･・\/|]/)
      .map(s => s.trim())
      .filter(s => s.length >= 4)
      .sort((a, b) => b.length - a.length); // 長いチャンクから消す
    let out = inner;
    for (const c of chunks) {
      if (out.includes(c)) out = out.split(c).join('');
    }
    // 除去で残った区切り記号・空白の連続や前後の余りを整理
    out = out
      .replace(/[◆／｜]{2,}/g, '／')
      .replace(/^[◆／｜、・\s]+|[◆／｜、・\s]+$/g, '')
      .trim();
    return out || inner; // 全部消えてしまったら元に戻す（安全側）
  }

  // 結合後の全体を必ずMAX_SUBJECT_LEN以内に収める。固定条件部分(before/after)は運用上残す必要があるため、
  // 超過分は【】内(inner)からのみ削る。可能なら区切り(◆／｜、・)の直後で切って崩れを防ぐ。
  function trimInnerToFit(inner, before, after) {
    const fixedLen = (before || '').length + (after || '').length + 2; // 2 = 【】
    const maxInner = Math.max(0, MAX_SUBJECT_LEN - fixedLen);
    if (inner.length <= maxInner) return inner;
    let s = inner.slice(0, maxInner);
    // (1) 条件区切り(◆／｜、・。！？)があればその直後で切るのが最もきれい
    const m = s.match(/^([\s\S]*[◆／｜、・。！？])[^◆／｜、・。！？]*$/);
    if (m && m[1].length >= Math.floor(maxInner * 0.5)) {
      return m[1].replace(/[◆／｜、・。！？\s]+$/, '').trim();
    }
    // (2) v7.6: 区切りの無い純日本語文は、単語の途中（「〜こられたご」等）で切れて崩れるため、
    //     活用語尾・名詞の切れ目まで後退して切る（末尾が言葉として成立する位置で止める）。
    const enders = ['ました', 'ます', 'です', 'こと', '実績', '経験', '姿勢', '点', '力', 'た', 'て'];
    let cut = -1;
    for (const e of enders) {
      const idx = s.lastIndexOf(e);
      if (idx >= 0) cut = Math.max(cut, idx + e.length);
    }
    if (cut >= Math.floor(maxInner * 0.4)) s = s.slice(0, cut);
    return s.replace(/[◆／｜、・。！？\s]+$/, '').trim();
  }

  function buildSubjectFromAi(rawSubject, baseSubject) {
    const { before, after } = splitSubjectTemplate(baseSubject);
    // AI出力から【】の中身だけを抜き出す（前後に余計な文字があっても中身だけ拾う）
    const bm = (rawSubject || '').match(/【([\s\S]*?)】/);
    let inner = bm ? bm[1] : (rawSubject || '');
    inner = inner.trim().replace(/^["「『]|["」』]$/g, '').replace(/\*\*/g, '').split('\n')[0].trim();
    // v7.4: 固定条件部分との二重化を除去 → 全体100文字以内に強制
    inner = dedupeSubjectInner(inner, before, after);
    // 切り詰め前（二重化除去のみ済み）の結合長。これが100を超えていたら「超過→自動修正」とみなす（v7.5通知用）
    const assembledRaw = before + '【' + inner + '】' + after;
    inner = trimInnerToFit(inner, before, after);
    let subject = before + '【' + inner + '】' + after;
    // 念のための最終保険（before/after自体が既に長い等の想定外ケースでも100文字で必ず止める）
    if (subject.length > MAX_SUBJECT_LEN) subject = subject.slice(0, MAX_SUBJECT_LEN);
    // v7.5: 100文字超過で自動修正した場合はサイドバーに通知、そうでなければ通知を消す（全経路共通）
    showSubjectTrimNotice(assembledRaw.length, subject.length);
    return subject;
  }

  // v7.5: 件名が100文字を超えて自動修正されたことをサイドバー①件名欄の下に知らせる。
  // 要素(sg-subject-notice)が存在する時だけ動作。超過していなければ通知を隠す。
  function showSubjectTrimNotice(rawLen, finalLen) {
    try {
      const el = document.getElementById('sg-subject-notice');
      if (!el) return;
      if (rawLen > MAX_SUBJECT_LEN) {
        el.textContent = '件名が文字数超過（' + rawLen + '文字）していたため、'
          + MAX_SUBJECT_LEN + '文字以内（' + finalLen + '文字）にシステムが自動修正しました。';
        el.style.display = '';
      } else {
        el.textContent = '';
        el.style.display = 'none';
      }
    } catch (_) {}
  }


  function setReactValue(el, value) {
    if (!el) return false;
    const maxLen = el.maxLength > 0 ? el.maxLength : 9999;
    const safe   = value.slice(0, maxLen);

    try {
      el.focus(); el.select();
      const ok = document.execCommand('insertText', false, safe);
      if (ok && el.value === safe) { el.blur(); return true; }
    } catch(e) {}

    try {
      el.focus();
      if (el._valueTracker) el._valueTracker.setValue('');
      const proto  = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, safe); else el.value = safe;
      el.dispatchEvent(new InputEvent('input',  { bubbles: true, cancelable: true }));
      el.dispatchEvent(new InputEvent('change', { bubbles: true, cancelable: true }));
      el.blur();
      return true;
    } catch(e) {}

    return false;
  }

  function copyText(text) {
    try { GM_setClipboard(text, 'text'); return; } catch(_) {}
    try { navigator.clipboard.writeText(text); } catch(_) {}
  }

  function findFieldByLabel(keywords) {
    const panel = document.getElementById('sg-full-panel');
    const labels = Array.from(document.querySelectorAll(
      'label, th, dt, legend, span[class*="label"], div[class*="label"], div[class*="title"]'
    ));
    for (const label of labels) {
      if (panel && panel.contains(label)) continue;
      if (!keywords.some(kw => label.textContent.trim().includes(kw))) continue;
      const forId = label.getAttribute('for');
      if (forId) { const el = document.getElementById(forId); if (el && el.tagName === 'TEXTAREA') return el; }
      const container = label.closest('tr, dl, div, section, li, fieldset') || label.parentElement;
      if (container) {
        const ta = Array.from(container.querySelectorAll('textarea'))
          .find(el => !panel || !panel.contains(el));
        if (ta) return ta;
      }
      let next = label.nextElementSibling;
      while (next) {
        if (next.tagName === 'TEXTAREA' && (!panel || !panel.contains(next))) return next;
        const ta = next.querySelector('textarea');
        if (ta && (!panel || !panel.contains(ta))) return ta;
        next = next.nextElementSibling;
      }
    }
    return null;
  }

  function getFields() {
    const panel = document.getElementById('sg-full-panel');
    const textareas = Array.from(document.querySelectorAll('textarea'))
      .filter(el => !panel || !panel.contains(el));
    const inputs = Array.from(document.querySelectorAll('input'))
      .filter(el => !panel || !panel.contains(el));

    const reasonEl =
      document.getElementById('detailResumeScoutReasonText') ||
      document.querySelector('[name="detailResumeScoutReasonText"]') ||
      findFieldByLabel(['スカウト理由', '理由', 'スカウトの理由']) ||
      textareas.find(el => el.maxLength >= 140 && el.maxLength <= 160) ||
      [...textareas].sort((a, b) =>
        (a.maxLength > 0 ? a.maxLength : 99999) - (b.maxLength > 0 ? b.maxLength : 99999)
      )[0];

    const subjectEl =
      document.getElementById('scoutMailTitle') ||
      document.getElementById('detailResumeScoutSubjectText') ||
      document.querySelector('[name="detailResumeScoutSubjectText"]') ||
      findFieldByLabel(['件名']) ||
      inputs.find(el => el.maxLength >= 50 && el.maxLength <= 200);

    const bodyEl = textareas
      .filter(el => el !== reasonEl)
      .sort((a, b) => {
        const scoreA = (a.rows || 0) * 1000 + (a.maxLength > 0 ? a.maxLength : 9999);
        const scoreB = (b.rows || 0) * 1000 + (b.maxLength > 0 ? b.maxLength : 9999);
        return scoreB - scoreA;
      })[0];

    return { reason: reasonEl, subject: subjectEl, body: bodyEl };
  }

  // v9.3: 件名欄の高さを内容に合わせて自動調整する（スクロールしないと全文が見えない問題の解消）
  function autoGrowSubject() {
    const el = document.getElementById('sg-subject-out');
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.max(56, el.scrollHeight + 2) + 'px';
  }

  function setStatus(msg, color) {
    const el = document.getElementById('sg-status');
    if (el) { el.textContent = msg; el.style.color = color || '#555'; }
  }

  // ============================================================
  // ページからレジュメテキストを取得（共通関数）
  // ============================================================
  // v10.5: 画面に差し込まれるツール類のパネル（自分のもの・スカウト絞り込み等）をまとめて指す。
  const TOOL_PANEL_SELECTOR = [
    'script','style','noscript','svg',
    '#sg-full-panel','#sg-panel',
    '[id^="sg-"]','[id^="_doda"]','[id^="_sf"]','[id^="_scout"]','[id^="tm-"]',
    '[class^="sg-"]','[class*=" sg-"]','[class^="_doda"]','[class*=" _doda"]'
  ].join(', ');

  // v10.5: レジュメ本体の開始位置（会員No＋番号）。番号が続かない「会員No」は
  // 一覧の見出しやツールの説明文なので、開始点として採用しない。
  const RESUME_ID_RE = /会員\s*(?:No|ＮＯ|Ｎｏ|ｎｏ)?\s*[\.．]?\s*\d{5,}/;

  // v10.5: レジュメではなく、画面上のツールの説明文を掴んでいることを示す語。
  const TOOL_TEXT_MARKERS = [
    'このページで絞り込み', 'スカウト絞り込み', 'パネルを閉じ', '行をクリックすると',
    '押すたびに', 'チェックを一度すべて外して', 'オレンジの「要確認」'
  ];

  function fetchResumeFromPage() {
    const MAX_RESUME = 8000; // v6.19: 2500→8000（自己PRまで取り切るため）
    const panel = document.getElementById('sg-full-panel');

    // 取得テキストから先頭のグローバルナビ等を除去し、レジュメ本体を切り出す
    function cleanResume(raw) {
      let t = (raw || '').replace(/\s+/g, ' ').trim();
      // レジュメ本体の開始マーカーより前（ヘッダー/ナビ/スカウトメール一覧）を捨てる
      // v7.9: ScoutSendCreateページはレジュメ本体の前にスカウトメールのテンプレート一覧
      // （「更新日作成者プレビュー…施工スタッフ…喫茶店事業 店舗スタッフ…自動作成表示」）を描画する。
      // 「更新日」を開始マーカーにするとこの一覧を掴んでしまい、一覧内の職種名を候補者の経歴と誤認する。
      // そこで「会員No＋番号」を最優先の開始点にして一覧を確実に切り落とす（1500字上限に依存しない）。
      // v10.5: 「会員No」だけの一致で切り出すと、別ツールのパネルの説明文
      //（「会員No／居住地／年齢…」のような凡例）を候補者情報と取り違える。
      // 会員番号の数字が続く箇所だけを開始点として認め、無ければ「職務経歴」に頼る。
      const idMatch = t.match(RESUME_ID_RE);
      if (idMatch && idMatch.index > 0) {
        t = t.slice(idMatch.index);
      } else {
        const i = t.indexOf('職務経歴');
        if (i > 0) t = t.slice(i);
      }
      // 末尾のフッター/レコメンド等を捨てる（あれば）
      const endMarkers = ['貴社求人に対する行動', 'あなたへのおすすめ', 'この求職者に似た'];
      for (const m of endMarkers) {
        const j = t.indexOf(m);
        if (j > 1000) { t = t.slice(0, j); break; }
      }
      return t.slice(0, MAX_RESUME);
    }

    // v7.7: 要素のテキストを取り出す際に <script>/<style>/<noscript>/<svg> と自パネルを除外する。
    // textContentはこれらの中身（GTM/webpack/karte等のJS・CSS）も含むため、除外しないとコードが
    // 「レジュメ」として混入し、生成が汎用化する原因になる。
    function cleanTextOf(el) {
      if (!el) return '';
      const clone = el.cloneNode(true);
      // v10.5: 自分のパネルに加えて、同じ画面で動く別ツール（スカウト絞り込み等）が
    // 差し込むパネルも除外する。これらの説明文に「会員No」が含まれるため、
    // 除外しないとレジュメの代わりにツールの説明文を掴んでしまう。
    clone.querySelectorAll(TOOL_PANEL_SELECTOR).forEach(n => n.remove());
      return clone.textContent || '';
    }

    // v7.7: 取得テキストがレジュメ本体らしいかを判定する。
    // コード断片や「レジュメを読み込み中…」プレースホルダを弾き、汎用生成（＝経歴未読込）を防ぐ。
    function isLikelyResume(t) {
      if (!t || t.replace(/\s+/g, '').length < 150) return false;
      if (t.includes('レジュメを読み込み中')) return false; // まだ読み込みが完了していない
      const codeHits = (t.match(/function\(|var |=>|webpack|gtm\.|;\)|\{|\}/g) || []).length;
      if (codeHits >= 8) return false; // コード特有の記号が多すぎる＝レジュメではない
      // v10.5: 画面上の別ツールの説明文を弾く（「会員No」の語だけで通していたのが誤取得の原因）
      if (TOOL_TEXT_MARKERS.some(m => t.includes(m))) return false;
      // v10.5: 会員番号か職務経歴のどちらかが実体として入っていることを必須にする
      if (!RESUME_ID_RE.test(t) && !t.includes('職務経歴')) return false;
      const markers = ['職務経歴', '経験した業務', '職種', '学歴', '在籍', '勤務先', '資格', '自己PR', '担当', '業務内容'];
      return markers.some(m => t.includes(m)) || RESUME_ID_RE.test(t);
    }

    // dodaのScoutSendCreate/レジュメ系セレクター（広め）
    const selectors = [
      '[class*="resumeArea"]', '[class*="resume-area"]',
      '[class*="candidateDetail"]', '[class*="candidate-detail"]',
      '[class*="scoutTarget"]', '[class*="scout-target"]',
      '[class*="workerInfo"]', '[class*="worker-info"]',
      '[class*="resume"]', '[class*="profile"]', '[class*="career"]',
      '[id*="resume"]', '[id*="profile"]',
      'article', 'main', '.content', '#content'
    ];
    let text = '';

    // v10.5: まず「会員No＋番号」と「職務経歴」の両方を含む最小の要素を探す。
    // 画面構造が変わってもレジュメ本体を直接掴めるようにし、
    // セレクタ頼みで別ツールのパネルを拾う事故を防ぐ。
    try {
      let best = null;
      const all = document.body ? document.body.querySelectorAll('div, section, article, main, form, table') : [];
      for (const el of all) {
        if (panel && panel.contains(el)) continue;
        if (el.closest && el.closest(TOOL_PANEL_SELECTOR)) continue;
        const t = el.textContent || '';
        if (t.length < 200 || t.length > 200000) continue;
        if (!RESUME_ID_RE.test(t) || !t.includes('職務経歴')) continue;
        if (!best || t.length < (best.textContent || '').length) best = el;
      }
      if (best) {
        const t = cleanTextOf(best).trim();
        if (t.length > 150 && isLikelyResume(t)) text = cleanResume(t);
      }
    } catch(e) {}

    for (const sel of selectors) {
      if (text) break;
      try {
        const el = document.querySelector(sel);
        if (!el || (panel && panel.contains(el))) continue;
        const t = cleanTextOf(el).trim();
        if (t.length > 150 && isLikelyResume(t)) {
          text = cleanResume(t);
          break;
        }
      } catch(e) {}
    }
    // 最終手段：bodyから（script/style/パネルを除外）。ただしレジュメと判定できた場合のみ採用する。
    if (!text) {
      const candidate = cleanResume(cleanTextOf(document.body));
      if (isLikelyResume(candidate)) text = candidate;
    }
    // v7.7: レジュメと判定できなければ '' を返す。呼び出し側が「取得できませんでした」と警告し、
    // コード断片など汎用生成の原因になるゴミを送らないようにする。
    return text;
  }


  // ============================================================
  // doda送信時間ラジオボタンを自動設定
  // ============================================================
  function setSendTimeOnForm(isImmediate) {
    const panelEl = document.getElementById('sg-full-panel');
    const allRadios = Array.from(document.querySelectorAll('input[type="radio"]'))
      .filter(r => !panelEl?.contains(r));

    for (const radio of allRadios) {
      const labelEl = document.querySelector(`label[for="${radio.id}"]`) || radio.closest('label');
      const text = (labelEl?.textContent || radio.value || '').trim();
      const isImmR = text.includes('即時') || text.includes('今すぐ') || text.includes('すぐに') || radio.value === '0' || radio.value.toLowerCase().includes('immedi');
      const isSchR = text.includes('予約') || text.includes('日時') || text.includes('指定') || text.includes('スケジュール') || radio.value === '1' || radio.value.toLowerCase().includes('schedul');
      if ((isImmediate && isImmR) || (!isImmediate && isSchR)) {
        if (radio.checked) return true; // 既に選択済みなら成功扱い（ユーザー操作を上書きしない）
        // React対応：nativeのcheckedセッターでstate変更 → changeイベント発火
        try {
          const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
          if (nativeSetter) nativeSetter.call(radio, true);
          radio.dispatchEvent(new MouseEvent('click',  { bubbles: true, cancelable: true }));
          radio.dispatchEvent(new Event('change', { bubbles: true }));
          radio.dispatchEvent(new Event('input',  { bubbles: true }));
        } catch(e) {}
        // ラベルクリックも追加で実行（Reactがラベル経由クリックを処理する場合）
        if (labelEl) { try { labelEl.click(); } catch(e) {} }
        return true;
      }
    }
    return false;
  }

  // ============================================================
  // 配信予約ラジオをDOM監視で確実に選択（doda側ポップアップは後から描画されるため）
  // ============================================================
  function watchSendTime(isImmediate, hour, date) {
    let done = false;
    const tryset = () => {
      const ok = setSendTimeOnForm(isImmediate);
      if (ok && !isImmediate && (hour || date)) setScheduledTimeOnForm(hour, date);
      return ok;
    };
    if (tryset() && isImmediate) return; // 即時は成功で終了。予約は日時欄が後から出るため監視継続
    const obs = new MutationObserver(() => {
      const ok = tryset();
      if (ok && isImmediate && !done) { done = true; obs.disconnect(); clearTimeout(killer); }
    });
    obs.observe(document.body, { childList: true, subtree: true });
    const killer = setTimeout(() => obs.disconnect(), 90000); // 最大90秒監視
  }

  // 予約送信の日付・時刻をdodaフォームに反映
  function setScheduledTimeOnForm(hourStr, dateStr) {
    const panelEl = document.getElementById('sg-full-panel');
    const allInputs  = Array.from(document.querySelectorAll('input')).filter(el => !panelEl?.contains(el));
    const allSelects = Array.from(document.querySelectorAll('select')).filter(el => !panelEl?.contains(el));

    // ── 日付フィールドを設定 ──
    if (dateStr) {
      // input[type="date"] を優先
      const dateInput = allInputs.find(el => el.type === 'date');
      if (dateInput) {
        setReactValue(dateInput, dateStr);
      } else {
        // テキスト型の日付入力（YYYY/MM/DD や YYYY-MM-DD 形式）
        const textDate = allInputs.find(el =>
          el.type === 'text' && (el.placeholder || '').match(/年|月|日|date|yyyy/i)
        );
        if (textDate) setReactValue(textDate, dateStr.replace(/-/g, '/'));
      }
    }

    // ── 時刻スロットを設定 ──
    for (const sel of allSelects) {
      const opts = Array.from(sel.options);
      if (!opts.some(o => (o.text + o.value).match(/:\d\d|[時〜]/))) continue;
      for (const opt of opts) {
        if ((opt.text + opt.value).includes(hourStr)) {
          sel.value = opt.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }
      }
    }
    return false;
  }

  // ============================================================
  // 対象要素を一時的に点滅枠で強調（押す場所・選ぶ場所を見つけやすく）v6.18
  // ============================================================
  function blinkOutline(target) {
    const prevOutline = target.style.outline;
    const prevShadow  = target.style.boxShadow;
    let count = 0;
    const blink = setInterval(() => {
      const on = count % 2 === 0;
      target.style.outline   = on ? '3px solid #e07000' : '3px solid transparent';
      target.style.boxShadow = on ? '0 0 12px 3px rgba(224,112,0,0.7)' : 'none';
      count++;
      if (count >= 8) {
        clearInterval(blink);
        target.style.outline   = prevOutline;
        target.style.boxShadow = prevShadow;
      }
    }, 350);
  }

  // ============================================================
  // doda側「配信予約（即時／予約・日時）」のラジオ欄まで自動スクロール v6.18
  // ============================================================
  function scrollToDeliveryRadio() {
    const panelEl = document.getElementById('sg-full-panel');
    const groupSel = 'fieldset, dl, dd, .form-group, tr, li, section, div';

    // 方法1：本物の input[type=radio] で探す
    const radios = Array.from(document.querySelectorAll('input[type="radio"]'))
      .filter(r => !panelEl?.contains(r) && r.name !== 'sg-chk-mode'); // スクリプト自身のラジオは除外
    for (const r of radios) {
      const labelEl = document.querySelector(`label[for="${r.id}"]`) || r.closest('label');
      const text = (labelEl?.textContent || r.value || '').trim();
      if (/即時|今すぐ|すぐに|予約|日時|指定|スケジュール/.test(text)) {
        const target = r.closest(groupSel) || labelEl || r;
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        blinkOutline(target);
        return true;
      }
    }

    // 方法2：dodaのラジオが独自UIで input を拾えない場合 → 文言をテキスト検索
    // 「送信日時」「即時送信」「予約送信」「送信情報設定」を含む最小要素を探す
    const labelKeywords = ['送信日時', '配信日時', '配信予約', '送信予約', '送信予定', '配信タイミング', '配信設定', '送信設定', '即時送信', '予約送信', '送信情報設定'];
    const all = Array.from(document.querySelectorAll('body *')).filter(el => !panelEl?.contains(el));
    for (const kw of labelKeywords) {
      const hit = all.find(el => {
        // 直接の子テキストノードにキーワードを含む（=見出し/ラベル要素そのもの）
        const own = Array.from(el.childNodes)
          .filter(n => n.nodeType === 3)
          .map(n => n.textContent).join('').replace(/\s+/g, '');
        const visible = el.offsetParent !== null || el.getClientRects().length > 0;
        return visible && own.includes(kw);
      });
      if (hit) {
        const target = hit.closest('fieldset, dl, .form-group, tr, li, section') || hit;
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        blinkOutline(target);
        return true;
      }
    }
    return false;
  }

  // ============================================================
  // 実際の送信ボタン手前まで自動スクロール（クリックはしない）v6.18
  // ============================================================
  function scrollToSendButton() {
    const panelEl = document.getElementById('sg-full-panel');
    const toggleEl = document.getElementById('sg-panel');
    const candidates = Array.from(document.querySelectorAll('button, input[type="submit"], a[role="button"]'))
      .filter(el => !panelEl?.contains(el) && el !== toggleEl);
    // 具体的な文言から優先的に探す（誤検出防止のため具体語を先に）
    const keywords = ['スカウトを送信', 'スカウトメールを送信', 'メッセージを送信', '送信する', '送信内容を確認', '確認画面へ', '配信する', '送信', '配信'];
    let target = null;
    for (const kw of keywords) {
      const hit = candidates.find(el => {
        const t = (el.textContent || el.value || '').replace(/\s+/g, '');
        const visible = el.offsetParent !== null || el.getClientRects().length > 0;
        return visible && t.includes(kw);
      });
      if (hit) { target = hit; break; }
    }
    if (!target) return false;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    blinkOutline(target);
    return true;
  }

  // ============================================================
  // 配信予約欄へ移動（出現待ちリトライ付き）v6.18
  // 別ステップで欄が後から描画されるケースに対応。最大 timeoutMs まで監視。
  // ============================================================
  function gotoDeliveryRadio(timeoutMs) {
    if (scrollToDeliveryRadio()) return;
    const start = Date.now();
    setStatus('📍 配信予約の欄を探しています…', '#e07000');
    const timer = setInterval(() => {
      if (scrollToDeliveryRadio()) {
        clearInterval(timer);
        setStatus('📍 配信予約の欄へ移動しました（設定はご自身で）', 'green');
      } else if (Date.now() - start > (timeoutMs || 12000)) {
        clearInterval(timer);
        // 最後の手段として送信ボタン付近へ
        if (scrollToSendButton()) setStatus('送信ボタン付近まで移動しました（配信予約欄が見つかりませんでした）', 'orange');
        else setStatus('⚠ 配信予約の欄が見つかりませんでした。送信日時の画面で再度お試しください。', 'orange');
      }
    }, 500);
  }


  // ============================================================
  // v10.6 配信日時の確認ポップアップ＋該当欄までの自動スクロール
  // 一斉送信モードでは送信時の設定時間が画面外にあって見えず、誤った時間で
  // 送られてしまうことがあったため、生成・挿入が終わった時点で
  //  (1) 配信設定（即時／予約・日付・時刻）をdodaの画面から読み取って右上のカードに表示し、
  //  (2) 同時に該当欄までスクロールして点滅させる。
  // 読み取れない場合も「必ず目視で確認」と明示する（黙って終わらせない）。
  // ============================================================
  function readSendSchedule_() {
    const panelEl = document.getElementById('sg-full-panel');
    const noteEl  = document.getElementById('sg-sendtime-note');
    const outside = (el) => !(panelEl && panelEl.contains(el)) && !(noteEl && noteEl.contains(el));
    const parts = [];
    let mode = '';
    // ラジオ（選択中のもの）
    Array.from(document.querySelectorAll('input[type="radio"]')).filter(outside).forEach(r => {
      if (!r.checked || r.name === 'sg-chk-mode') return;
      const lab = (document.querySelector('label[for="' + r.id + '"]') || r.closest('label'));
      const t = ((lab && lab.textContent) || r.value || '').replace(/\s+/g, ' ').trim();
      if (/即時|今すぐ|すぐに/.test(t)) { mode = 'immediate'; parts.push(t); }
      else if (/予約|日時|指定|スケジュール/.test(t)) { mode = 'schedule'; parts.push(t); }
    });
    // 日付・時刻の入力
    Array.from(document.querySelectorAll('input')).filter(outside).forEach(el => {
      const v = (el.value || '').trim();
      if (!v) return;
      if (el.type === 'date' || el.type === 'datetime-local' || el.type === 'time' ||
          (el.type === 'text' && /^\d{4}[\/\-.年]\d{1,2}[\/\-.月]\d{1,2}/.test(v))) parts.push(v.replace('T', ' '));
    });
    // 日時らしい選択肢（年・月・日・時・分のプルダウン）
    Array.from(document.querySelectorAll('select')).filter(outside).forEach(sel => {
      const opt = sel.options[sel.selectedIndex];
      if (!opt) return;
      const all = Array.from(sel.options).map(o => o.text).join('|');
      if (/:\d\d|時|分|月|日|年/.test(all) && /\d/.test(opt.text)) parts.push(opt.text.trim());
    });
    const uniq = parts.filter((x, i) => parts.indexOf(x) === i);
    return { mode: mode, text: uniq.join('　') };
  }

  function showSendTimeNote_(found) {
    const old = document.getElementById('sg-sendtime-note');
    if (old) old.remove();
    const info = readSendSchedule_();
    const chosen = deliveryMode; // 起動時チェックで選んだ配信タイミング（自動モードでは空のことあり）
    let tone = '#005bac', head = '📅 配信日時の確認', msg = '';
    if (info.text) {
      msg = '現在の設定：<b style="font-size:15px;">' + info.text.replace(/</g, '&lt;') + '</b>';
      if (info.mode === 'immediate') { tone = '#c00'; msg += '<br><span style="color:#c00;">即時配信になっています。意図した設定か確認してください。</span>'; }
    } else {
      tone = '#e07000';
      msg = '配信日時の設定を画面から読み取れませんでした。<br>送信前に、配信日時の欄を<b>必ず目視で確認</b>してください。';
    }
    if (chosen && info.mode && chosen !== info.mode) {
      tone = '#c00';
      msg += '<br><span style="color:#c00;">⚠ 起動時の選択（' + (chosen === 'immediate' ? '即時' : '予約') + '）と画面の設定が食い違っています。</span>';
    }
    if (!found) msg += '<br><span style="color:#888;font-size:11px;">※配信日時の欄までの自動移動はできませんでした。</span>';
    const box = document.createElement('div');
    box.id = 'sg-sendtime-note';
    box.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;width:300px;background:#fff;'
      + 'border:3px solid ' + tone + ';border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.4);'
      + 'font-family:"Hiragino Sans","Meiryo",sans-serif;font-size:12px;color:#333;line-height:1.7;overflow:hidden;';
    box.innerHTML =
      '<div style="background:' + tone + ';color:#fff;padding:8px 12px;font-weight:bold;font-size:13px;">' + head + '</div>'
      + '<div style="padding:12px;">' + msg + '</div>'
      + '<div style="display:flex;gap:8px;padding:0 12px 12px;">'
      + '<button id="sg-sendtime-go" style="flex:1;padding:8px;background:#eee;border:none;border-radius:6px;cursor:pointer;font-size:12px;">📍 その欄へ移動</button>'
      + '<button id="sg-sendtime-ok" style="flex:1;padding:8px;background:' + tone + ';color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">確認した</button>'
      + '</div>';
    document.body.appendChild(box);
    document.getElementById('sg-sendtime-ok').addEventListener('click', () => box.remove());
    document.getElementById('sg-sendtime-go').addEventListener('click', () => gotoDeliveryRadio(12000));
  }

  // v10.7 右上のカードはやめ、配信日時の欄までスクロールして、該当の日付・時刻だけを枠で目立たせる。
  function highlightSendTime_() {
    const panelEl = document.getElementById('sg-full-panel');
    const outside = (el) => !(panelEl && panelEl.contains(el));
    const vis = (el) => el.offsetParent !== null || el.getClientRects().length > 0;
    const targets = [];
    document.querySelectorAll('input').forEach(el => {
      if (!outside(el) || !vis(el)) return;
      const v = (el.value || '').trim();
      if (el.type === 'date' || el.type === 'datetime-local' || el.type === 'time' ||
          (el.type === 'text' && /^\d{4}[\/\-.年]\d{1,2}[\/\-.月]\d{1,2}/.test(v))) targets.push(el);
    });
    document.querySelectorAll('select').forEach(sel => {
      if (!outside(sel) || !vis(sel)) return;
      const all = Array.from(sel.options).map(o => o.text).join('|');
      if (/:\d\d|時|分|月|日|年/.test(all)) targets.push(sel);
    });
    if (!targets.length) {
      // 日時欄がなければ、選択中の即時/予約ラジオ（のラベル）を枠で示す
      document.querySelectorAll('input[type="radio"]').forEach(r => {
        if (!outside(r) || !r.checked || r.name === 'sg-chk-mode') return;
        const lab = document.querySelector('label[for="' + r.id + '"]') || r.closest('label');
        const t = ((lab && lab.textContent) || '').trim();
        if (lab && /即時|今すぐ|すぐに|予約|日時|指定|スケジュール/.test(t)) targets.push(lab);
      });
    }
    if (!targets.length) return false;
    targets.forEach(el => {
      el.style.outline = '4px solid #e07000';
      el.style.outlineOffset = '2px';
      el.style.boxShadow = '0 0 14px 4px rgba(224,112,0,.65)';
      el.style.backgroundColor = '#fff4d6';
    });
    targets[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
    return true;
  }

  let SG_SENDTIME_ANNOUNCED = 0;
  function announceSendTime_() {
    if (Date.now() - SG_SENDTIME_ANNOUNCED < 4000) return;
    SG_SENDTIME_ANNOUNCED = Date.now();
    const start = Date.now();
    let first = true;
    const tick = () => {
      if (highlightSendTime_()) { setStatus('📅 配信日時を枠で示しました。時間を確認してから送信してください', 'green'); return; }
      if (Date.now() - start > 12000) {
        if (scrollToDeliveryRadio()) setStatus('📍 配信設定の欄へ移動しました。日時を確認してください', 'orange');
        else setStatus('⚠ 配信日時の欄が見つかりませんでした。送信前に必ず目視で確認してください', 'orange');
        return;
      }
      if (first) { first = false; setStatus('📍 配信日時の欄を探しています…', '#e07000'); }
      setTimeout(tick, 500);
    };
    tick();
  }

  // ============================================================
  // v8.6 ドラッグ移動（パネル・ポップアップ共通）
  // ============================================================
  let SG_LAST_DRAG_END = 0; // ドラッグ直後のクリックでモーダルが閉じるのを防ぐ

  // overlayEl を渡すと、カードを一度でも動かした時点で背景の暗幕を解除し
  // 裏のレジュメを読みながら操作できるようにする
  function makeDraggable(el, handle, storeKey, overlayEl) {
    if (!el || !handle) return;
    handle.style.cursor = 'move';
    handle.style.userSelect = 'none';
    handle.title = 'ドラッグで移動' + (storeKey ? '／ダブルクリックで位置リセット' : '');

    let startX = 0, startY = 0, baseX = 0, baseY = 0, dragging = false;

    const onMove = (e) => {
      if (!dragging) return;
      const w = el.offsetWidth, h = el.offsetHeight;
      let nx = baseX + (e.clientX - startX);
      let ny = baseY + (e.clientY - startY);
      // 画面外に完全に出ないよう制限
      nx = Math.max(60 - w, Math.min(nx, window.innerWidth - 60));
      ny = Math.max(0, Math.min(ny, window.innerHeight - 40));
      el.style.left = nx + 'px';
      el.style.top = ny + 'px';
      e.preventDefault();
    };

    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      SG_LAST_DRAG_END = Date.now();
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
      document.body.style.userSelect = '';
      if (storeKey) savePanelBox(el, storeKey);
    };

    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (['button', 'select', 'input', 'textarea', 'a', 'option'].indexOf(tag) >= 0) return;

      const r = el.getBoundingClientRect();
      // オーバーレイ内のカードでも動かせるよう fixed 化してから座標を固定する
      el.style.position = 'fixed';
      el.style.margin = '0';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      el.style.width = r.width + 'px';
      el.style.maxWidth = 'none';
      el.style.left = r.left + 'px';
      el.style.top = r.top + 'px';

      if (overlayEl) {
        overlayEl.style.background = 'transparent';
        overlayEl.style.pointerEvents = 'none';
        el.style.pointerEvents = 'auto';
      }

      startX = e.clientX; startY = e.clientY;
      baseX = r.left; baseY = r.top;
      dragging = true;
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('mouseup', onUp, true);
      e.preventDefault();
    });

    if (storeKey) {
      handle.addEventListener('dblclick', () => {
        el.style.left = '12px';
        el.style.top = '60px';
        el.style.width = '400px';
        el.style.height = '';
        try { GM_setValue(storeKey, ''); } catch (e) {}
      });
    }
  }

  function savePanelBox(el, storeKey) {
    try {
      GM_setValue(storeKey, JSON.stringify({
        left: parseInt(el.style.left, 10) || 0,
        top: parseInt(el.style.top, 10) || 0,
        width: el.offsetWidth,
        height: el.style.height || '',
      }));
    } catch (e) {}
  }

  function restorePanelBox(el, storeKey) {
    try {
      const raw = GM_getValue(storeKey, '');
      if (!raw) return;
      const box = JSON.parse(raw);
      if (!box) return;
      const w = box.width || el.offsetWidth || 400;
      let left = Math.max(60 - w, Math.min(box.left, window.innerWidth - 60));
      let top = Math.max(0, Math.min(box.top, window.innerHeight - 40));
      el.style.left = left + 'px';
      el.style.top = top + 'px';
      if (box.width) el.style.width = box.width + 'px';
      if (box.height) el.style.height = box.height;
    } catch (e) {}
  }

  // ============================================================
  // 確認モーダル（画面中央に表示）
  // ============================================================
  function showConfirmModal({ title, body, confirmText, cancelText, onConfirm, onCancel }) {
    const overlay = document.createElement('div');
    overlay.style.cssText = `
      position:fixed; top:0; left:0; width:100%; height:100%;
      background:rgba(0,0,0,0.55); z-index:2147483648;
      display:flex; align-items:center; justify-content:center;
    `;
    const card = document.createElement('div');
    card.style.cssText = `
      background:#fff; border-radius:14px; padding:28px 24px; max-width:340px; width:90%;
      box-shadow:0 8px 32px rgba(0,0,0,0.35);
      font-family:"Hiragino Sans","Meiryo",sans-serif;
      text-align:center; box-sizing:border-box;
    `;
    card.innerHTML = `
      <div id="sg-modal-title" style="font-size:15px;font-weight:bold;margin-bottom:14px;color:#222;">${title}</div>
      <div style="font-size:13px;color:#444;margin-bottom:22px;line-height:1.8;">${body}</div>
      <div style="display:flex;gap:10px;">
        <button id="sg-modal-cancel" style="flex:1;padding:11px;background:#eee;border:none;border-radius:7px;cursor:pointer;font-size:13px;color:#333;">${cancelText || 'キャンセル'}</button>
        <button id="sg-modal-confirm" style="flex:2;padding:11px;background:#005bac;color:#fff;border:none;border-radius:7px;cursor:pointer;font-size:13px;font-weight:bold;">${confirmText || 'OK'}</button>
      </div>
    `;
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    const close = (cb) => { overlay.remove(); if (cb) cb(); };
    card.querySelector('#sg-modal-confirm').addEventListener('click', () => close(onConfirm));
    card.querySelector('#sg-modal-cancel').addEventListener('click', () => close(onCancel));
    overlay.addEventListener('click', (e) => {
      if (Date.now() - SG_LAST_DRAG_END < 300) return; // v8.6 ドラッグ直後の誤クローズ防止
      if (e.target === overlay) close(onCancel);
    });
    makeDraggable(card, card.querySelector('#sg-modal-title'), null, overlay); // v8.6
  }

  // ============================================================
  // UI作成
  // ============================================================
  function createPanel() {
    if (document.getElementById('sg-panel')) return;
    if (!document.body) return;

    const toggleBtn = document.createElement('button');
    toggleBtn.id = 'sg-panel';
    toggleBtn.title = 'スカウト文章生成パネル v' + SCRIPT_VERSION;
    toggleBtn.style.cssText = `
      position:fixed; top:12px; left:12px; z-index:2147483647;
      width:40px; height:40px;
      background:#005bac; color:#fff; border:none; border-radius:50%;
      cursor:pointer; font-size:18px;
      display:flex; align-items:center; justify-content:center;
      box-shadow:0 2px 8px rgba(0,0,0,.5);
    `;
    toggleBtn.textContent = '✉';
    document.body.appendChild(toggleBtn);
    // v12.1: パネルを開いている間は左上の✉を隠す（パネル見出しと重なるため）。閉じると戻る
    setInterval(() => { const pp = document.getElementById('sg-full-panel'); toggleBtn.style.visibility = (pp && pp.style.display !== 'none') ? 'hidden' : 'visible'; }, 300);

    const panel = document.createElement('div');
    panel.id = 'sg-full-panel';
    panel.style.cssText = `
      position:fixed; top:8px; left:12px; width:400px;
      background:#fff; border:2px solid #005bac; border-radius:10px;
      padding:14px; z-index:2147483646; display:none;
      box-shadow:0 6px 24px rgba(0,0,0,.25);
      font-family:"Hiragino Sans","Meiryo",sans-serif;
      font-size:13px; line-height:1.5; max-height:calc(100vh - 16px); overflow:auto;
      resize:both; min-width:320px; min-height:180px;
    `;

    panel.innerHTML = `
      <div id="sg-drag-handle" style="position:sticky;top:-14px;z-index:3;display:flex;justify-content:space-between;align-items:center;margin:-14px -14px 10px;padding:9px 12px;background:#eaf2fb;border-bottom:1px solid #cfe0f2;border-radius:8px 8px 0 0;">
        <strong style="color:#005bac;">✉ スカウト文章生成 v${SCRIPT_VERSION}</strong>
        <button id="sg-close" style="background:none;border:none;cursor:pointer;font-size:18px;color:#666;line-height:1;">✕</button>
      </div>

      <!-- クライアント選択 -->
      <div style="margin-bottom:10px;">
        <label style="font-weight:bold;display:block;margin-bottom:4px;font-size:13px;">クライアント</label>
        <select id="sg-client-select" style="width:100%;box-sizing:border-box;padding:9px 10px;border:2px solid #005bac;border-radius:5px;font-size:15px;font-weight:bold;color:#005bac;background:#f0f5ff;cursor:pointer;">
          <option value="">📥 読み込み中...</option>
        </select>
      </div>

      <!-- レジュメ入力 -->
      <div style="margin-bottom:8px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
          <label style="font-weight:bold;font-size:12px;">レジュメ <span style="color:red;">*必須</span></label>
          <button id="sg-fetch" style="padding:2px 8px;background:#eee;border:1px solid #bbb;border-radius:3px;cursor:pointer;font-size:11px;">ページから取得</button>
        </div>
        <textarea id="sg-resume" rows="2" placeholder="候補者のレジュメをここに貼り付けてください"
          style="width:100%;box-sizing:border-box;padding:6px;border:1px solid #e07000;border-radius:4px;resize:vertical;font-size:11px;height:52px;"></textarea>
        <p style="font-size:10px;color:#e07000;margin:2px 0 0;">※ 内容が薄いと生成文章も汎用的になります</p>
      </div>

      <button id="sg-generate" style="width:100%;padding:9px;background:#005bac;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:13px;font-weight:bold;margin-bottom:4px;">
        ✨ スカウト理由 ＆ 本文を生成
      </button>
      <div style="display:flex;gap:4px;margin-bottom:4px;">
        <button id="sg-clear-cache" style="flex:1;padding:4px;background:#e8f4ff;color:#005bac;border:1px solid #005bac;border-radius:4px;cursor:pointer;font-size:10px;font-weight:bold;">🔄 シート最新データに更新</button>
        <button id="sg-set-gas-url" style="flex:1;padding:4px;background:#f5f5f5;color:#555;border:1px solid #bbb;border-radius:4px;cursor:pointer;font-size:10px;">⚙ GASのURL設定</button>
      </div>
      <div id="sg-status" style="font-size:11px;min-height:16px;margin-bottom:8px;color:#555;"></div>
      <div id="sg-area-note" style="display:none;font-size:11px;line-height:1.5;margin:-4px 0 8px;padding:5px 7px;background:#f2fbf5;border-left:3px solid #0b7a3b;border-radius:3px;color:#0b7a3b;"></div>

      <!-- ① 件名 -->
      <div id="sg-subject-area" style="display:none;margin-bottom:6px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
          <label style="font-weight:bold;color:#e07000;font-size:12px;">① 件名（レジュメ最適化）</label>
          <span id="sg-subject-len" style="font-size:11px;color:#888;"></span>
        </div>
        <textarea id="sg-subject-out" rows="2"
          style="width:100%;box-sizing:border-box;padding:6px;border:1px solid #e07000;border-radius:4px;background:#fff8f0;font-size:11px;resize:vertical;overflow:hidden;min-height:40px;"></textarea>
        <div id="sg-subject-notice" style="display:none;margin-top:4px;padding:5px 7px;background:#fff3cd;border:1px solid #ffe08a;border-radius:4px;color:#8a6d00;font-size:11px;line-height:1.4;"></div>
        <div style="display:flex;gap:5px;margin-top:5px;">
          <button id="sg-insert-subject" style="flex:1;padding:6px;background:#e07000;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:11px;font-weight:bold;">📋 件名に挿入</button>
          <button id="sg-regen-subject" style="flex:none;padding:6px 10px;background:#fff;color:#e07000;border:1px solid #e07000;border-radius:4px;cursor:pointer;font-size:11px;">🔄 再生成</button>
        </div>

      </div>

      <!-- ② スカウト理由 -->
      <div id="sg-reason-area" style="display:none;margin-bottom:6px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
          <label style="font-weight:bold;color:#005bac;font-size:12px;">② スカウト理由（120〜150文字）</label>
          <span id="sg-reason-len" style="font-size:11px;color:#888;"></span>
        </div>
        <textarea id="sg-reason-out" rows="3"
          style="width:100%;box-sizing:border-box;padding:6px;border:1px solid #005bac;border-radius:4px;background:#f0f5ff;font-size:11px;resize:vertical;"></textarea>
        <div style="display:flex;gap:5px;margin-top:5px;">
          <button id="sg-insert-reason" style="flex:1;padding:6px;background:#005bac;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:11px;font-weight:bold;">📋 フィールドに挿入</button>
          <button id="sg-regen-reason" style="flex:none;padding:6px 10px;background:#fff;color:#005bac;border:1px solid #005bac;border-radius:4px;cursor:pointer;font-size:11px;">🔄 再生成</button>
        </div>

      </div>

      <!-- ③ 本文挿入（活かせるポイント） -->
      <div id="sg-body-area" style="display:none;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
          <label style="font-weight:bold;color:#28a745;font-size:12px;">③ 本文挿入（活かせるポイント）</label>
          <span id="sg-body-len" style="font-size:11px;color:#888;"></span>
        </div>
        <textarea id="sg-body-insertion" rows="3"
          style="width:100%;box-sizing:border-box;padding:6px;border:1px solid #28a745;border-radius:4px;background:#f8fff8;font-size:11px;resize:vertical;"></textarea>
        <p style="font-size:10px;color:#555;margin:2px 0 4px;">↑「☆あなたのご経験〜☆」の直後に挿入されます</p>
        <div style="display:flex;gap:5px;">
          <button id="sg-insert-body" style="flex:1;padding:6px;background:#28a745;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:11px;font-weight:bold;">📋 本文を全文挿入</button>
          <button id="sg-regen-body" style="flex:none;padding:6px 10px;background:#fff;color:#28a745;border:1px solid #28a745;border-radius:4px;cursor:pointer;font-size:11px;">🔄 再生成</button>
        </div>

      </div>

      <!-- 配信予約の欄へ移動（いつでも押せる）v6.18 -->
      <button id="sg-goto-radio" style="width:100%;margin-top:6px;padding:6px;background:#fff3e0;color:#e07000;border:2px solid #e07000;border-radius:5px;cursor:pointer;font-size:12px;font-weight:bold;">
        📍 配信予約（即時／予約）の欄へ移動
      </button>
    `;
    document.body.appendChild(panel);

    // v8.6 ドラッグ移動＋サイズ変更（位置・サイズは保存して次回も復元）
    makeDraggable(panel, panel.querySelector('#sg-drag-handle'), 'doda_panel_box');
    restorePanelBox(panel, 'doda_panel_box');
    if (window.ResizeObserver) {
      let rzTimer = null;
      new ResizeObserver(() => {
        if (panel.style.display === 'none') return;
        clearTimeout(rzTimer);
        rzTimer = setTimeout(() => savePanelBox(panel, 'doda_panel_box'), 400);
      }).observe(panel);
    }

    // ── イベント ──────────────────────────────────────────────
    toggleBtn.addEventListener('click', () => {
      panelUserOpened = true; // v10.2 以降は自動で閉じない
      // 初回のみ：クライアント選択 ＋ 送信時間を画面中央でまとめて確認
      if (!sessionChecked) {
        // v8.9: templatesReadyを待つ自動再クリックに上限（約8秒）を設ける。
        // 上限を過ぎたら読み込み中でもパネルを開く（生成側はUSING_FALLBACKガードで守られる）。
        if (!templatesReady && panelWaitTicks < 20) {
          panelWaitTicks++;
          setStatus('📥 スプレッドシート読み込み中…（' + Math.round(panelWaitTicks * 0.4) + '秒）パネルは自動で開きます', '#888');
          setTimeout(() => toggleBtn.click(), 400);
          return;
        }
        panelWaitTicks = 0;
        const activeClients = getVisibleClients(); // v7.11 画面の社名で絞り込み
        const lastClient = (() => { try { return GM_getValue('doda_last_client', ''); } catch(e) { return ''; } })();
        const options = buildClientOptions(activeClients, lastClient, '');

        const ov = document.createElement('div');
        ov.style.cssText = `
          position:fixed; top:0; left:0; width:100%; height:100%;
          background:rgba(0,0,0,0.55); z-index:2147483648;
          display:flex; align-items:center; justify-content:center;
        `;
        const card = document.createElement('div');
        card.style.cssText = `
          background:#fff; border-radius:14px; padding:26px 22px; max-width:430px; width:94%;
          box-shadow:0 8px 32px rgba(0,0,0,.35);
          font-family:"Hiragino Sans","Meiryo",sans-serif; box-sizing:border-box;
        `;
        card.innerHTML = `
          <div id="sg-chk-title" style="font-size:15px;font-weight:bold;text-align:center;margin:-26px -22px 18px;padding:12px;background:#eaf2fb;border-bottom:1px solid #cfe0f2;border-radius:14px 14px 0 0;color:#222;">📋 スカウト送信前チェック</div>

          <div style="margin-bottom:14px;">
            <label style="font-size:12px;font-weight:bold;color:#555;display:block;margin-bottom:5px;">クライアント</label>
            <select id="sg-chk-client" style="width:100%;padding:11px 10px;border:2px solid #005bac;border-radius:6px;font-size:15px;box-sizing:border-box;color:#005bac;font-weight:bold;">
              ${options}
            </select>
          </div>

          <div style="margin-bottom:14px;">
            <label style="font-size:12px;font-weight:bold;color:#555;display:block;margin-bottom:6px;">配信タイミング（必須）</label>
            <label style="display:flex;align-items:center;gap:8px;padding:9px 10px;border:2px solid #ddd;border-radius:6px;margin-bottom:6px;cursor:pointer;font-size:12px;" id="sg-chk-mode-imm-row">
              <input type="radio" name="sg-chk-mode" value="immediate" style="width:16px;height:16px;cursor:pointer;">
              <span>即時配信（今すぐ送る）</span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;padding:9px 10px;border:2px solid #ddd;border-radius:6px;cursor:pointer;font-size:12px;" id="sg-chk-mode-sch-row">
              <input type="radio" name="sg-chk-mode" value="schedule" style="width:16px;height:16px;cursor:pointer;">
              <span>予約配信（日時を指定して送る）</span>
            </label>
            <p style="font-size:10px;color:#a05000;margin:7px 0 0;line-height:1.6;">
              ※ 実際の配信予約の設定は doda の送信画面で行います。ここでの選択は送信前の確認用です。
            </p>
          </div>

          <button id="sg-chk-ok" disabled style="width:100%;padding:12px;background:#9bb8d4;color:#fff;border:none;border-radius:7px;cursor:not-allowed;font-size:14px;font-weight:bold;">配信タイミングを選択してください</button>
        `;
        ov.appendChild(card);
        document.body.appendChild(ov);
        attachClientChips_(card.querySelector('#sg-chk-client')); // v11.3 社名→職種のボタン選択
        makeDraggable(card, card.querySelector('#sg-chk-title'), null, ov); // v8.6

        // 配信タイミングを選ぶまでOKを無効化（読み飛ばし防止）v6.18
        const okBtn = card.querySelector('#sg-chk-ok');
        const immRow = card.querySelector('#sg-chk-mode-imm-row');
        const schRow = card.querySelector('#sg-chk-mode-sch-row');
        card.querySelectorAll('input[name="sg-chk-mode"]').forEach(r => {
          r.addEventListener('change', () => {
            immRow.style.borderColor = immRow.querySelector('input').checked ? '#005bac' : '#ddd';
            schRow.style.borderColor = schRow.querySelector('input').checked ? '#005bac' : '#ddd';
            immRow.style.background   = immRow.querySelector('input').checked ? '#f0f5ff' : '#fff';
            schRow.style.background   = schRow.querySelector('input').checked ? '#f0f5ff' : '#fff';
            okBtn.disabled = false;
            okBtn.style.background = '#005bac';
            okBtn.style.cursor = 'pointer';
            okBtn.textContent = 'OK・スタート';
          });
        });

        card.querySelector('#sg-chk-ok').addEventListener('click', () => {
          if (okBtn.disabled) return;
          const modeEl = card.querySelector('input[name="sg-chk-mode"]:checked');
          deliveryMode = modeEl ? modeEl.value : '';

          // 夜間ガード：即時配信かつ夜間（21時〜翌8時）は追加確認 v6.18
          const hr = new Date().getHours();
          const isNight = (hr >= 21 || hr < 8);
          if (deliveryMode === 'immediate' && isNight) {
            showConfirmModal({
              title: '⚠ 夜間の即時配信',
              body: `現在 ${hr}時台です。<br>このまま<strong>即時配信</strong>で進めますか？<br><span style="color:#c00;">夜間の即時送信は避けたい場合は「予約に切替」を選んでください。</span>`,
              confirmText: 'このまま即時で進む',
              cancelText: '予約に切替',
              onConfirm: () => proceedAfterCheck(card, ov, panel),
              onCancel: () => {
                const schRadio = card.querySelector('input[name="sg-chk-mode"][value="schedule"]');
                if (schRadio) { schRadio.checked = true; schRadio.dispatchEvent(new Event('change', { bubbles: true })); }
                deliveryMode = 'schedule';
              }
            });
            return;
          }
          proceedAfterCheck(card, ov, panel);
        });

        // OK後の共通処理（クライアント反映・レジュメ取得・自動生成）v6.18
        function proceedAfterCheck(card, ov, panel) {
          const selKey   = card.querySelector('#sg-chk-client').value;
          // パネルのドロップダウンに反映（オプションを最新化してから、存在するキーのみ設定）
          const pSel = document.getElementById('sg-client-select');
          refreshClientDropdown();
          if (pSel && selKey && [...pSel.options].some(o => o.value === selKey)) {
            pSel.value = selKey;
            try { GM_setValue('doda_last_client', selKey); } catch(e) {}
            learnCompanyForCurrentId(); // v8.1 このページの企業IDに会社名を学習
            refreshClientDropdown();
            if ([...pSel.options].some(o => o.value === selKey)) pSel.value = selKey;
          }
          ov.remove();
          sessionChecked = true;
          panel.style.display = '';

          // 配信予約はdodaの送信画面で直接設定（スクリプトは介入しない）

          // ★ レジュメ自動取得（ScoutSendCreateページ上から直接）
          // v11.2 取得は1回きりではなく、表示されるまで最大約60秒待つ（読み込み前に諦めない）
          let rTries = 0;
          const rTimer = setInterval(() => {
            rTries++;
            const resumeText = fetchResumeFromPage();
            const resumeEl = document.getElementById('sg-resume');
            if (resumeText && resumeText.length >= 50) {
              clearInterval(rTimer);
              if (resumeEl) resumeEl.value = resumeText;
              setStatus('📄 レジュメ取得完了・生成を開始します...', '#005bac');
              setTimeout(() => { document.getElementById('sg-generate')?.click(); }, 500);
            } else if (rTries >= 75) {
              clearInterval(rTimer);
              setStatus('⚠ レジュメを取得できませんでした。手動で貼り付けてください。', 'orange');
            } else if (rTries === 3) {
              setStatus('⏸ レジュメの表示待ち…（職種・送信種類を選ぶと自動で続きます）', '#005bac');
            }
          }, 800);
        }

        ov.addEventListener('click', (e) => {
          if (e.target === ov) { ov.remove(); sessionChecked = true; panel.style.display = ''; }
        });
        return;
      }
      panel.style.display = panel.style.display === 'none' ? '' : 'none';
    });
    document.getElementById('sg-close').addEventListener('click', () => {
      panel.style.display = 'none';
    });

    document.getElementById('sg-client-select').addEventListener('change', () => {
      const sel = document.getElementById('sg-client-select');
      if (!sel.value) { setStatus('クライアントを選択してください', '#e07000'); return; }
      try { GM_setValue('doda_last_client', sel.value); } catch(e) {}
      try {
        const comp = (((getClient().label || '').split('／')[0]) || '').trim();
        if (comp) GM_setValue('doda_last_client_' + comp, sel.value); // v7.13 会社別に記憶
      } catch(e) {}
      learnCompanyForCurrentId(); // v8.1 このページの企業IDに会社名を学習
      refreshClientDropdown();    // 学習後は同じ会社のテンプレのみに絞る
      document.getElementById('sg-reason-area').style.display   = 'none';
      document.getElementById('sg-subject-area').style.display  = 'none';
      document.getElementById('sg-body-area').style.display     = 'none';
      // レジュメがあればクライアント切替で自動的に再生成
      const resume = document.getElementById('sg-resume')?.value?.trim();
      if (resume && resume.length >= 50) {
        setStatus('🔄 ' + getClient().label + ' に切替 → 再生成します...', '#005bac');
        setTimeout(() => { document.getElementById('sg-generate')?.click(); }, 300);
      } else {
        setStatus('クライアントを変更しました：' + getClient().label, '#005bac');
      }
    });

    // v9.9: 再デプロイでURLが変わった場合に、コードを書き換えずここから更新できる
    document.getElementById('sg-set-gas-url').addEventListener('click', () => {
      const cur = getGasUrl();
      const input = prompt('GASウェブアプリのURLを貼り付けてください（末尾が /exec のもの）\n\n現在の設定：\n' + cur, cur);
      if (input === null) return;
      const url = input.trim();
      if (!url) {
        try { GM_setValue(GAS_URL_KEY, ''); } catch(e) {}
        setStatus('GAS URLの設定を初期値に戻しました', '#555');
        return;
      }
      if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(url)) {
        setStatus('⚠ URLの形式が違います。https://script.google.com/macros/s/.../exec の形で貼り付けてください', 'red');
        return;
      }
      try { GM_setValue(GAS_URL_KEY, url); } catch(e) {}
      try { GM_setValue(CACHE_KEY, null); } catch(e) {}
      setStatus('✅ GAS URLを保存しました。「🔄 キャッシュクリア」を押して再取得してください', 'green');
    });

    document.getElementById('sg-clear-cache').addEventListener('click', async () => {
      const btn = document.getElementById('sg-clear-cache');
      btn.disabled = true; btn.textContent = '⏳ 最新データを取得中...';
      try { GM_setValue(CACHE_KEY, null); } catch(e) {}
      CLIENTS = {};
      const result = await loadTemplates();
      if (result === 'error') {
        setStatus('⚠ GAS取得失敗 → 内蔵データで動作中（この状態では生成できません）', 'red');
        CLIENTS = CLIENTS_FALLBACK;
        USING_FALLBACK = true;   // v8.8
        setFallbackNotice(true); // v8.8
      } else {
        setStatus('✅ スプレッドシートを更新しました', 'green');
        // v6.34: キャッシュクリア成功時にsessionCheckedをリセットしないと、
        // 「スカウト送信前チェック」ポップアップは初回に一度作った選択肢のまま
        // 二度と作り直されず、キャッシュを更新してもここだけ古い職種名が残り続けていた。
        sessionChecked = false;
      }
      refreshClientDropdown();
      btn.disabled = false; btn.textContent = '🔄 スプレッドシート最新データに更新（キャッシュクリア）';
      // レジュメがあれば自動で再生成
      const resume = document.getElementById('sg-resume')?.value?.trim();
      if (resume && resume.length >= 50) {
        setStatus('🔄 データ更新完了 → 再生成します...', '#005bac');
        setTimeout(() => { document.getElementById('sg-generate')?.click(); }, 600);
      } else {
        setTimeout(() => setStatus('', ''), 3000);
      }
    });

    document.getElementById('sg-fetch').addEventListener('click', () => {
      const text = fetchResumeFromPage();
      document.getElementById('sg-resume').value = text;
      if (!text) {
        setStatus('レジュメを取得できませんでした。候補者の職務経歴が画面に表示された状態でもう一度押してください', 'red');
      } else {
        setStatus(`取得しました（${text.length}文字）— 不要な部分は削除してください`, '#555');
      }
    });

    // 文字数カウント
    const reasonOut = document.getElementById('sg-reason-out');
    const reasonLen = document.getElementById('sg-reason-len');
    reasonOut.addEventListener('input', () => { reasonLen.textContent = reasonOut.value.length + '文字'; });

    const subjectOut = document.getElementById('sg-subject-out');
    const subjectLen = document.getElementById('sg-subject-len');
    subjectOut.addEventListener('input', () => { subjectLen.textContent = subjectOut.value.length + '文字'; autoGrowSubject(); });

    const bodyIns = document.getElementById('sg-body-insertion');
    const bodyLen = document.getElementById('sg-body-len');
    bodyIns.addEventListener('input', () => { bodyLen.textContent = bodyIns.value.length + '文字'; });

    // ── 生成ボタン ────────────────────────────────────────────
    document.getElementById('sg-generate').addEventListener('click', async () => {
      // v7.2 レジュメが未取得なら、その場でページから自動取得してから生成する
      let resume = document.getElementById('sg-resume').value.trim();
      if (resume.length < 50) {
        // v11.2 レジュメが読み込み中の場合に備え、最大約8秒、取得をやり直す
        for (let i = 0; i < 10; i++) {
          const fetched = fetchResumeFromPage();
          if (fetched && fetched.length >= 50) {
            resume = fetched;
            document.getElementById('sg-resume').value = fetched;
            break;
          }
          if (i === 0) setStatus('⏸ レジュメの読み込みを待っています…', '#005bac');
          await new Promise(r => setTimeout(r, 800));
        }
      }
      if (!resume || resume.length < 50) {
        alert('レジュメを取得できませんでした。\n送信種類を選び、候補者の職歴が画面に表示された状態で押すか、手動で貼り付けてから生成してください。');
        return;
      }
      const guard = enforceCompanyMatch(); // v8.1 企業IDと選択クライアントの会社を照合
      if (guard.unselected) {
        setStatus('🚫 この画面の契約企業はまだ登録されていません。上のクライアント選択から正しいクライアントを選んでください（次回以降このページでは自動で絞り込まれます）', 'red');
        return;
      }
      const chk = checkCompanyConsistency(); // v8.7 画面の社名と選択クライアントの照合
      if (chk.block) { blockByCompanyMismatch(chk, '生成を中止しました'); return; }
      const client = getClient();
      const clientKey = document.getElementById('sg-client-select').value;
      const btn = document.getElementById('sg-generate');
      btn.disabled = true; btn.textContent = '⏳ 生成中...';
      document.getElementById('sg-reason-area').style.display  = 'none';
      document.getElementById('sg-subject-area').style.display = 'none';
      document.getElementById('sg-body-area').style.display    = 'none';

      try {
        // v6.40: 3回の個別呼び出しをやめ、GAS経由でGeminiに1回だけ問い合わせて一括生成する
        setStatus((guard.switched ? '⚠ この画面の契約企業（' + guard.company + '）に合わせて ' + guard.label + ' へ自動切替 → ' : '') + '⏳ 生成中...（件名・スカウト理由・本文をGAS経由で一括生成）', guard.switched ? '#e07000' : '#005bac');
        const result = await generateAllViaGAS_(clientKey, resume);

        const reason = trimReason(sanitizeGasField_(result.reason), client.label);
        reasonOut.value = reason;
        reasonLen.textContent = reason.length + '文字';
        document.getElementById('sg-reason-area').style.display = '';

        const insertion = cleanInsertion(sanitizeGasField_(result.insertion));
        bodyIns.value = insertion;
        bodyLen.textContent = insertion.length + '文字';
        document.getElementById('sg-body-area').style.display = '';

        if (result.subject) {
          const subj = buildSubjectFromAi(sanitizeGasField_(result.subject), client.subject);
          subjectOut.value = subj;
          subjectLen.textContent = subj.length + '文字';
          document.getElementById('sg-subject-area').style.display = '';
          autoGrowSubject(); // v9.3
        }

        setForeignOverrideUI(false); // v9.5: 生成できたので通常のボタン表示に戻す
        // v7.2 生成後、dodaの入力欄が表示されるのを待ってから3項目を自動挿入
        insertAllWhenReady();
      } catch(e) {
        if (e.skipped) { setStatus('🚫 生成スキップ（外国籍の可能性）：' + e.message, '#e07000'); setForeignOverrideUI(true, e.message); } else { setStatus('❌ ' + e.message, 'red'); }
      } finally {
        btn.disabled = false; btn.textContent = '✨ スカウト理由 ＆ 本文を生成';
      }
    });

    // ── ① スカウト理由 操作 ──────────────────────────────────
    document.getElementById('sg-insert-reason').addEventListener('click', () => {
      // スカウト理由のみを挿入（件名は「件名に挿入」ボタンで独立して操作する）
      const chkI = checkCompanyConsistency(); // v8.7
      if (chkI.block) { blockByCompanyMismatch(chkI, '挿入を中止しました'); return; }
      const text = trimReason(reasonOut.value.trim(), getClient().label);
      if (!text) return;
      const { reason } = getFields();
      if (reason) { setReactValue(reason, text); setStatus('② スカウト理由を挿入しました（' + text.length + '文字）', 'green'); }
      else        { copyText(text); setStatus('⚠ スカウト理由フィールド未検出 → クリップボードにコピー', 'orange'); }
    });


    document.getElementById('sg-regen-reason').addEventListener('click', async () => {
      const resume = document.getElementById('sg-resume').value.trim();
      if (!resume || resume.length < 50) { alert('レジュメを入力してください。'); return; }
      const chkR = checkCompanyConsistency(); // v8.7
      if (chkR.block) { blockByCompanyMismatch(chkR, '再生成を中止しました'); return; }
      const client = getClient();
      const clientKey = document.getElementById('sg-client-select').value;
      const btn = document.getElementById('sg-regen-reason');
      btn.disabled = true; btn.textContent = '⏳ 生成中...';
      try {
        setStatus('② スカウト理由を再生成中...', '#005bac');
        const result = await generateAllViaGAS_(clientKey, resume);
        const reason = trimReason(sanitizeGasField_(result.reason), client.label);
        reasonOut.value = reason;
        reasonLen.textContent = reason.length + '文字';
        setStatus('✅ スカウト理由を再生成しました', 'green');
      } catch(e) {
        if (e.skipped) { setStatus('🚫 生成スキップ（外国籍の可能性）：' + e.message, '#e07000'); setForeignOverrideUI(true, e.message); } else { setStatus('❌ ' + e.message, 'red'); }
      } finally {
        btn.disabled = false; btn.textContent = '🔄 再生成';
      }
    });

    // ── ③ 件名 操作 ──────────────────────────────────────────
    document.getElementById('sg-insert-subject').addEventListener('click', () => {
      const chkI = checkCompanyConsistency(); // v8.7
      if (chkI.block) { blockByCompanyMismatch(chkI, '挿入を中止しました'); return; }
      const text = subjectOut.value.trim();
      if (!text) return;
      const { subject: subjectFieldEl } = getFields();
      if (subjectFieldEl) { setReactValue(subjectFieldEl, text); setStatus('① 件名を挿入しました', 'green'); }
      else                { copyText(text); setStatus('⚠ 件名フィールド未検出 → コピー済', 'orange'); }
    });


    document.getElementById('sg-regen-subject').addEventListener('click', async () => {
      const resume = document.getElementById('sg-resume').value.trim();
      const client = getClient();
      const clientKey = document.getElementById('sg-client-select').value;
      if (!resume || resume.length < 50) { alert('レジュメを入力してください。'); return; }
      const chkS = checkCompanyConsistency(); // v8.7
      if (chkS.block) { blockByCompanyMismatch(chkS, '再生成を中止しました'); return; }
      const btn = document.getElementById('sg-regen-subject');
      btn.disabled = true; btn.textContent = '⏳ 生成中...';
      try {
        setStatus('① 件名を再生成中...', '#e07000');
        const result = await generateAllViaGAS_(clientKey, resume);
        const subj = result.subject ? buildSubjectFromAi(sanitizeGasField_(result.subject), client.subject) : '';
        subjectOut.value = subj;
        subjectLen.textContent = subj.length + '文字';
        autoGrowSubject(); // v9.3
        setStatus('✅ 件名を再生成しました', 'green');
      } catch(e) {
        if (e.skipped) { setStatus('🚫 生成スキップ（外国籍の可能性）：' + e.message, '#e07000'); setForeignOverrideUI(true, e.message); } else { setStatus('❌ ' + e.message, 'red'); }
      } finally {
        btn.disabled = false; btn.textContent = '🔄 再生成';
      }
    });

    // ── ② 本文挿入文 操作 ────────────────────────────────────
    document.getElementById('sg-insert-body').addEventListener('click', () => {
      const chkI = checkCompanyConsistency(); // v8.7
      if (chkI.block) { blockByCompanyMismatch(chkI, '挿入を中止しました'); return; }
      const insertion = bodyIns.value.trim();
      if (!insertion) { alert('本文挿入文が空です'); return; }
      // v8.7 件名を他社のまま残して本文だけ入れ替える事故を防ぐ
      const fSub = getFields().subject;
      if (fSub) {
        const curSub = fSub.value || '';
        const mineC = companyOfClient(getClient());
        const foreignC = getKnownCompanyNames().filter(n => n && n !== mineC && curSub.includes(n));
        if (foreignC.length) {
          setStatus('🚫 本文の挿入を中止しました：件名欄に「' + foreignC.join('・') + '」の社名が入っています。先に③件名を挿入して社名を揃えてから実行してください。', 'red');
          return;
        }
      }
      const fullBody = composeBody(insertion);
      const { body } = getFields();
      if (body) { setReactValue(body, fullBody); setStatus('③ 本文を全文挿入しました', 'green'); }
      else       { copyText(fullBody); setStatus('⚠ 本文フィールド未検出 → クリップボードにコピー済', 'orange'); }
      // v6.18 本文挿入後、配信予約欄へ移動（欄が後から出る場合は出現を待つ）
      setTimeout(announceSendTime_, 400); // v10.6 カード表示つきに変更
    });

    // 📍 配信予約の欄へ移動ボタン（いつでも押せる）v6.18
    document.getElementById('sg-goto-radio').addEventListener('click', () => gotoDeliveryRadio(12000));


    document.getElementById('sg-regen-body').addEventListener('click', async () => {
      const resume = document.getElementById('sg-resume').value.trim();
      if (!resume || resume.length < 50) { alert('レジュメを入力してください。'); return; }
      const chkB = checkCompanyConsistency(); // v8.7
      if (chkB.block) { blockByCompanyMismatch(chkB, '再生成を中止しました'); return; }
      const clientKey = document.getElementById('sg-client-select').value;
      const btn = document.getElementById('sg-regen-body');
      btn.disabled = true; btn.textContent = '⏳ 生成中...';
      try {
        setStatus('③ 本文挿入文を再生成中...', '#28a745');
        const result = await generateAllViaGAS_(clientKey, resume);
        const insertion = cleanInsertion(sanitizeGasField_(result.insertion));
        bodyIns.value = insertion;
        bodyLen.textContent = insertion.length + '文字';
        setStatus('✅ 本文挿入文を再生成しました', 'green');
      } catch(e) {
        if (e.skipped) { setStatus('🚫 生成スキップ（外国籍の可能性）：' + e.message, '#e07000'); setForeignOverrideUI(true, e.message); } else { setStatus('❌ ' + e.message, 'red'); }
      } finally {
        btn.disabled = false; btn.textContent = '🔄 再生成';
      }
    });
  }

  // ============================================================
  // v6.44 複数タブ自動生成モード（道A：個別送信ページを並べて各レジュメで自動生成）
  // ============================================================
  const AUTO_BATCH_KEY = 'doda_auto_batch';
  const GEN_SLOT_KEY   = 'doda_gen_slot';
  const GEN_GAP_MS     = 4500; // タブ間の生成開始間隔（同時アクセスによる503回避）

  function isAutoBatchOn() { try { return GM_getValue(AUTO_BATCH_KEY, false); } catch(e) { return false; } }

  // 複数タブが同時にGeminiを叩かないよう、開始時刻をずらして予約する
  function reserveGenSlot() {
    const now = Date.now();
    let base = 0;
    try { base = parseInt(GM_getValue(GEN_SLOT_KEY, '0'), 10) || 0; } catch(e) {}
    if (base < now || base > now + 120000) base = now; // 過去・古すぎる予約はリセット
    const delay = base - now;
    try { GM_setValue(GEN_SLOT_KEY, String(base + GEN_GAP_MS)); } catch(e) {}
    return Math.max(0, delay);
  }

  // v10.8 クライアント選択を「会社ボタン→職種ボタン」に変更。
  // 既存の <select id="sg-client-select"> は裏に残して値の保持・change処理をそのまま使う（ボタンは見た目だけ）。
  // 選択は既存の GM_setValue('doda_last_client') に保存されるため、開き直しても選択済みで復元される。
  (function clientButtonsUI() {
    let pendingCompany = '';
    let showAllCo = false;
    let lastSig = '';
    function readGroups(sel) {
      const groups = [];
      Array.from(sel.children).forEach(ch => {
        if (ch.tagName === 'OPTGROUP') {
          groups.push({ company: ch.label, items: Array.from(ch.children).map(o => ({ key: o.value, job: o.textContent })) });
        }
      });
      return groups;
    }
    function chipStyle(on, hint, small) {
      return (small ? 'display:inline-block;margin:0 4px 4px 0;padding:3px 8px;border-radius:5px;font-size:11px;cursor:pointer;line-height:1.3;' : 'display:inline-block;margin:0 5px 4px 0;padding:5px 11px;border-radius:6px;font-size:14px;cursor:pointer;line-height:1.3;') +
        (on ? 'background:#005bac;color:#fff;border:2px solid #005bac;font-weight:bold;'
            : 'background:#fff;color:#005bac;border:2px ' + (hint ? 'dashed' : 'solid') + ' #005bac;');
    }
    function render() {
      const sel = document.getElementById('sg-client-select');
      if (!sel || !sel.parentNode) return;
      let box = document.getElementById('sg-client-btns');
      if (!box) {
        box = document.createElement('div');
        box.id = 'sg-client-btns';
        sel.parentNode.insertBefore(box, sel);
        sel.style.display = 'none';
        box.addEventListener('click', (e) => {
          const t = e.target.closest('[data-co],[data-key],[data-all]');
          if (!t) return;
          const s = document.getElementById('sg-client-select');
          if (!s) return;
          if (t.hasAttribute('data-all')) { showAllCo = true; pendingCompany = ''; lastSig = ''; render(); return; }
          if (t.hasAttribute('data-co')) {
            const c = t.getAttribute('data-co');
            const grp = readGroups(s).find(g => g.company === c);
            if (grp && !grp.items.some(i => i.key === s.value)) s.value = '';
            pendingCompany = c; showAllCo = false; lastSig = ''; render(); return;
          }
          const key = t.getAttribute('data-key');
          s.value = key;
          s.dispatchEvent(new Event('change', { bubbles: true }));
          pendingCompany = ''; showAllCo = false; lastSig = ''; render();
        });
      }
      const groups = readGroups(sel);
      const curKey = sel.value;
      let curCo = '';
      groups.forEach(g => { if (g.items.some(i => i.key === curKey)) curCo = g.company; });
      let lastKey = '';
      try { lastKey = GM_getValue('doda_last_client', '') || ''; } catch (e) {}
      const sig = [curKey, pendingCompany, showAllCo, lastKey, groups.map(g => g.company + ':' + g.items.map(i => i.key).join(',')).join(';')].join('|');
      if (sig === lastSig) return;
      lastSig = sig;
      if (!groups.length) { box.innerHTML = '<div style="font-size:12px;color:#888;margin-bottom:6px;">読み込み中...</div>'; return; }
      let co = curCo || pendingCompany;
      if (!co && groups.length === 1) co = groups[0].company;
      let lastCo = '';
      groups.forEach(g => { if (g.items.some(i => i.key === lastKey)) lastCo = g.company; });
      const cos = (!co || showAllCo) ? groups : groups.filter(g => g.company === co);
      let h = '<div>';
      cos.forEach(g => {
        const on = g.company === co;
        h += '<span data-co="' + escHtmlSg(g.company) + '" style="' + chipStyle(on, !curKey && g.company === lastCo, false) + '">' + (on ? '✓ ' : '') + escHtmlSg(g.company) + '</span>';
      });
      if (co && !showAllCo && groups.length > 1) h += '<span data-all="1" style="display:inline-block;margin:0 0 4px 2px;padding:5px 4px;font-size:11px;color:#005bac;text-decoration:underline;cursor:pointer;">会社を変更</span>';
      h += '</div>';
      if (co) {
        const g = groups.find(x => x.company === co);
        h += '<div style="margin-top:2px;">';
        (g ? g.items : []).forEach(it => {
          const on = it.key === curKey;
          h += '<span data-key="' + escHtmlSg(it.key) + '" style="' + chipStyle(on, !curKey && it.key === lastKey, true) + '">' + (on ? '✓' : '') + escHtmlSg(it.job) + '</span>';
        });
        h += '</div>';
      } else {
        h += '<div style="font-size:11px;color:#888;margin-bottom:4px;">会社を選ぶと職種が表示されます</div>';
      }
      box.innerHTML = h;
    }
    setInterval(render, 400);
  })();

  // v11.0 レジュメ欄は普段は小さく表示し、パネル下の生成結果まで1画面で見えるようにする。
  // 欄をクリック（フォーカス）すると大きく広がり、外をクリックすると元の小さいサイズに戻る。右下のつまみで自由にサイズ変更も可能。
  (function resumeBoxCompact() {
    const COMPACT = '52px', OPEN = '260px';
    const timer = setInterval(() => {
      const el = document.getElementById('sg-resume');
      if (!el) return;
      clearInterval(timer);
      el.addEventListener('focus', () => { el.style.height = OPEN; });
      el.addEventListener('blur',  () => { el.style.height = COMPACT; });
    }, 400);
  })();

  // パネル上部に自動モードのON/OFFチェックを差し込む（大きなHTMLは触らずDOMで追加）
  function injectAutoToggle() {
    if (document.getElementById('sg-auto-batch')) return;
    const anchor = document.getElementById('sg-client-select');
    if (!anchor || !anchor.parentNode) return;
    const row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;margin:0 0 10px;padding:8px;background:#fff3e0;border:1px solid #e07000;border-radius:6px;font-size:11px;color:#a05000;cursor:pointer;font-weight:bold;';
    const on = isAutoBatchOn();
    row.innerHTML = '<input type="checkbox" id="sg-auto-batch"' + (on ? ' checked' : '') + ' style="width:15px;height:15px;cursor:pointer;flex:none;"><span>🔁 複数タブ自動生成モード（開いた各ページで自動生成＋挿入）</span>';
    anchor.parentNode.insertBefore(row, anchor);
    document.getElementById('sg-auto-batch').addEventListener('change', (e) => {
      try { GM_setValue(AUTO_BATCH_KEY, e.target.checked); } catch(err) {}
      setStatus(e.target.checked ? '🔁 自動生成モードON：次に開く送信ページから自動生成します' : '自動生成モードOFF', '#005bac');
    });
  }

  // 1ページ分の自動生成＋dodaフォームへ自動挿入
  async function generateForBatch(autoInsert) {
    const resume = (document.getElementById('sg-resume')?.value || '').trim();
    if (resume.length < 50) { setStatus('⚠ 自動モード：レジュメ不足でスキップ', 'orange'); return; }
    const guard = enforceCompanyMatch(); // v8.1 企業IDと選択クライアントの会社を照合
    if (guard.unselected) {
      setStatus('🚫 自動モード：この画面の契約企業が未登録のため生成を中止しました。クライアントを選んで一度手動で生成すると、次回から自動で絞り込まれます', 'red');
      return;
    }
    const chk = checkCompanyConsistency(); // v8.7 画面の社名と選択クライアントの照合
    if (chk.block) { blockByCompanyMismatch(chk, '自動モード：生成を中止しました'); return; }
    const clientKey = document.getElementById('sg-client-select').value;
    const client = getClient();
    setStatus((guard.switched ? '⚠ この画面の契約企業（' + guard.company + '）に合わせて自動切替 → ' : '') + '⏳ 自動生成中...（' + client.label + '）', guard.switched ? '#e07000' : '#005bac');
    try {
      const result = await generateAllViaGAS_(clientKey, resume);

      const reason = trimReason(sanitizeGasField_(result.reason), client.label);
      const reasonOut = document.getElementById('sg-reason-out');
      reasonOut.value = reason;
      document.getElementById('sg-reason-len').textContent = reason.length + '文字';
      document.getElementById('sg-reason-area').style.display = '';

      const insertion = cleanInsertion(sanitizeGasField_(result.insertion));
      const bodyIns = document.getElementById('sg-body-insertion');
      bodyIns.value = insertion;
      document.getElementById('sg-body-len').textContent = insertion.length + '文字';
      document.getElementById('sg-body-area').style.display = '';

      let subj = '';
      if (result.subject) {
        subj = buildSubjectFromAi(sanitizeGasField_(result.subject), client.subject);
        const subjectOut = document.getElementById('sg-subject-out');
        subjectOut.value = subj;
        document.getElementById('sg-subject-len').textContent = subj.length + '文字';
        document.getElementById('sg-subject-area').style.display = '';
        autoGrowSubject(); // v9.3
      }

      if (autoInsert) {
        // v7.2 入力欄が出るまで待ってから挿入（送信種類の選択中でも取りこぼさない）
        insertAllWhenReady();
      } else {
        setStatus('✅ 自動生成完了（' + client.label + '）', 'green');
      }
    } catch(e) {
      if (e.skipped) { setStatus('🚫 自動生成スキップ（外国籍の可能性）：' + e.message, '#e07000'); setForeignOverrideUI(true, e.message); } else { setStatus('❌ 自動生成失敗: ' + e.message + '（🔄で再生成できます）', 'red'); }
    }
  }

  // ------------------------------------------------------------
  // v10.1 送信フォームの準備完了待ち
  // dodaの仕様変更で、スカウトボタンを押すと先に職種・送信種類の選択ポップアップが出る
  // ようになった。選択している最中に生成が始まるとポップアップが重なって見づらく、
  // 選択を迷っている間に生成が走ってしまうため、入力欄（本文欄）が実際に表示されてから
  // ＝職種・送信種類の選択が終わってから生成を開始する。
  // ------------------------------------------------------------
  const FORM_WAIT_MAX_MS = 600000; // 選択に時間がかかっても待てるよう最大10分

  function isSendFormReady() {
    const f = getFields();
    const body = f && f.body;
    if (!body) return false;
    if (body.offsetParent === null) return false; // まだ画面に出ていない
    const rect = body.getBoundingClientRect();
    if (rect.width < 50 || rect.height < 20) return false; // 描画途中
    return true;
  }

  function waitForSendFormReady(onReady) {
    const started = Date.now();
    let stable = 0;
    let notified = false;
    const timer = setInterval(() => {
      if (isSendFormReady()) {
        stable++;
        if (stable >= 2) { // 2回連続で確認できたら確定（描画途中での誤検知を防ぐ）
          clearInterval(timer);
          setStatus('✅ 職種・送信種類の選択を確認しました。まもなく生成を開始します', '#005bac');
          setTimeout(onReady, 1200); // 選択直後の再描画が落ち着くまで少し待つ
        }
        return;
      }
      stable = 0;
      if (!notified) {
        notified = true;
        setStatus('⏸ 職種・送信種類の選択待ち…（選択が終わると自動で生成を開始します）', '#005bac');
      }
      if (Date.now() - started > FORM_WAIT_MAX_MS) {
        clearInterval(timer);
        setStatus('⚠ 自動モード：入力欄が表示されないため生成を見送りました。選択後に「生成」を押してください', 'orange');
      }
    }, 600);
  }

  // v10.2 自動モード中は「入力欄が出ていない＝dodaのポップアップ操作中」とみなし、
  // パネルを閉じたままにする（ポップアップの上に生成パネルが重なるのを防ぐ）。
  // ✉ボタンから手動で開いた場合（panelUserOpened）は一切干渉しない。
  let panelAutoHideTimer = null;
  function startPanelAutoHide() {
    if (panelAutoHideTimer) return;
    panelAutoHideTimer = setInterval(() => {
      if (panelUserOpened) { clearInterval(panelAutoHideTimer); panelAutoHideTimer = null; return; }
      const p = document.getElementById('sg-full-panel');
      if (!p) return;
      if (!isSendFormReady() && p.style.display !== 'none') p.style.display = 'none';
    }, 700);
  }

  // 送信ページ読み込み時：自動モードならレジュメ出現を待って順番に生成
  let autoRunTimer = null;
  let autoDoneHref = '';
  function autoBatchRun() {
    if (!isAutoBatchOn()) return;
    // v11.2 同じURLでの二重実行と、検出の重複起動は防ぐ。
    if (!/ScoutSendCreate/i.test(location.href)) return; // v11.4 応募者一覧など送信ページ以外では動かさない
    if (autoRunTimer || autoDoneHref === location.href) return;
    let tries = 0;
    const timer = autoRunTimer = setInterval(() => {
      tries++;
      const resumeText = fetchResumeFromPage();
      if (resumeText && resumeText.length >= 50) {
        clearInterval(timer); autoRunTimer = null; autoDoneHref = location.href;
        const resumeEl = document.getElementById('sg-resume');
        if (resumeEl) resumeEl.value = resumeText;
        // v8.1 未学習の画面では前回選択を復元しない（別会社での自動生成を防ぐ）
        const mapped = getMappedCompany();
        const pSel = document.getElementById('sg-client-select');
        if (mapped) {
          const last = (() => { try { return GM_getValue('doda_last_client', ''); } catch(e) { return ''; } })();
          if (pSel && last && [...pSel.options].some(o => o.value === last)) pSel.value = last;
        }
        sessionChecked = true;
        const p = document.getElementById('sg-full-panel');
        // v10.2 ここではパネルを開かない。開くとdodaの職種選択ポップアップの上に重なるため、
        //       入力欄が出てから（＝職種・送信種類の選択が終わってから）開く。
        if (!mapped && (!pSel || !pSel.value)) {
          if (p) p.style.display = ''; // この警告だけは見えないと困るのでパネルを開く
          panelUserOpened = true;
          setStatus('🚫 自動モード：この画面の契約企業が未登録です。クライアントを選んで一度手動で生成すると、次回から自動で絞り込まれます', 'red');
          return;
        }
        startPanelAutoHide(); // v10.2 ポップアップ表示中はパネルを閉じたままにする
        // v10.1 職種・送信種類の選択が終わって入力欄が出てから生成を始める
        waitForSendFormReady(() => {
          if (p) p.style.display = ''; // v10.2 入力欄が出たタイミングで初めてパネルを開く
          const delay = reserveGenSlot();
          setStatus('🔁 自動モード：約' + Math.round(delay / 1000) + '秒後に生成します（' + getClient().label + '）', '#005bac');
          setTimeout(() => generateForBatch(true), delay);
        });
      } else if (tries >= 750) { // v11.2 約16秒→約10分。原稿の選択に時間がかかっても待つ
        clearInterval(timer); autoRunTimer = null;
        setStatus('🔁 自動モードON：レジュメ未検出。手動で貼付→生成してください', 'orange');
      } else if (tries === 25) {
        setStatus('⏸ 自動モード：レジュメの表示待ち…（原稿を選ぶと自動で生成します）', '#005bac');
      }
    }, 800);
  }

  // v11.2 画面が書き換わるだけでURLが変わる／別の候補者に移った場合も再度待ち受ける
  let lastHrefSg = location.href;
  setInterval(() => {
    if (location.href !== lastHrefSg) {
      lastHrefSg = location.href;
      if (autoRunTimer) { clearInterval(autoRunTimer); autoRunTimer = null; }
      autoDoneHref = '';
      if (isAutoBatchOn()) setTimeout(autoBatchRun, 600);
    }
    if (isAutoBatchOn() && !autoRunTimer && autoDoneHref !== location.href) autoBatchRun();
  }, 2000);

  // v7.1 生成済みの3項目（件名・スカウト理由・本文）をまとめてdodaフォームへ挿入
  function insertAllFields() {
    // v8.7 挿入直前の最終ガード：画面の社名と選択クライアントが食い違う場合は一切挿入しない
    const chkIns = checkCompanyConsistency();
    if (chkIns.block) { blockByCompanyMismatch(chkIns, '挿入を中止しました'); return; }
    const f = getFields();
    const client = getClient();
    const subj      = (document.getElementById('sg-subject-out')?.value || '').trim();
    const reason    = trimReason((document.getElementById('sg-reason-out')?.value || '').trim(), client.label);
    const insertion = (document.getElementById('sg-body-insertion')?.value || '').trim();
    // v8.7 件名欄が見つからない状態で本文だけ入れると、件名＝他社／本文＝自社の食い違いが残るため中止する
    if (subj && !f.subject) {
      setStatus('🚫 挿入を中止しました：件名欄が見つかりません。このまま本文だけを入れると、件名だけがdodaのテンプレート（他社の可能性）のまま残ります。送信種類を選び直して件名欄が表示された状態で、もう一度実行してください。', 'red');
      return;
    }
    // v8.7 件名を上書きしない場合に限り、既存の件名に他社名が残っていないかを確認する
    if (!subj && f.subject) {
      const cur = f.subject.value || '';
      const mine = companyOfClient(client);
      const foreign = getKnownCompanyNames().filter(n => n && n !== mine && cur.includes(n));
      if (foreign.length) {
        setStatus('🚫 挿入を中止しました：dodaの件名欄に「' + foreign.join('・') + '」の社名が入っています。選択中のテンプレート（' + client.label + '）と一致しないため実行しませんでした。', 'red');
        return;
      }
    }
    const done = [];
    if (subj && f.subject)      { setReactValue(f.subject, subj);                 done.push('件名'); }
    if (reason && f.reason)     { setReactValue(f.reason, reason);                done.push('スカウト理由'); }
    if (insertion && f.body)    { setReactValue(f.body, composeBody(insertion));  done.push('本文'); }
    if (done.length) setStatus('✅ 一括挿入：' + done.join('・') + ' を反映しました', 'green');
    else             setStatus('⚠ 挿入対象がありません（先に生成してください）', 'orange');
    if (done.length) setTimeout(announceSendTime_, 600); // v10.6 配信日時の確認カード＋該当欄へスクロール
  }

  // v7.2 dodaの入力欄（本文欄）が表示されるまで待ってから3項目を一括挿入する。
  // 送信種類の選択が終わって欄が描画された直後に自動で挿入される。
  function insertAllWhenReady(triesLeft) {
    triesLeft = (triesLeft == null) ? 40 : triesLeft; // 40回 × 400ms ＝ 最大約16秒待つ
    const f = getFields();
    if (f && f.body) { insertAllFields(); return; } // 本文欄が出たら挿入
    if (triesLeft <= 0) {
      setStatus('⚠ 入力欄がまだ表示されていません。送信種類を選んで欄が出たら、もう一度「生成」を押してください', 'orange');
      return;
    }
    setStatus('⏳ 入力欄の表示待ち…（送信種類の選択が終わると自動で挿入します）', '#005bac');
    setTimeout(() => insertAllWhenReady(triesLeft - 1), 400);
  }

  // v7.1 生成ボタンの下に「3項目を一括挿入」ボタンをDOMで追加（v7.2で不使用）
  function injectInsertAllBtn() {
    if (document.getElementById('sg-insert-all')) return;
    const gen = document.getElementById('sg-generate');
    if (!gen || !gen.parentNode) return;
    const btn = document.createElement('button');
    btn.id = 'sg-insert-all';
    btn.type = 'button';
    btn.textContent = '📋 3項目を一括挿入（件名＋理由＋本文）';
    btn.style.cssText = 'width:100%;margin-top:6px;padding:9px;background:#005bac;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:12px;font-weight:bold;';
    gen.parentNode.insertBefore(btn, gen.nextSibling);
    btn.addEventListener('click', insertAllFields);
  }

  // ============================================================
  // 起動
  // ============================================================
  async function init() {
    CLIENTS = CLIENTS_FALLBACK;
    USING_FALLBACK = true; // v8.8: loadTemplates成功時にfalseへ戻る
    createPanel();
    refreshClientDropdown();
    injectAutoToggle();

    setStatus('📥 スプレッドシート読み込み中...', '#888');
    const result = await loadTemplates();
    templatesReady = true; // ここで CLIENTS は確定（以降キーが入れ替わらない）
    if (result === 'error') {
      setStatus('⚠ スプレッドシート取得失敗 → 内蔵データで動作中（この状態では生成できません）', 'red');
      setFallbackNotice(true); // v8.8
    } else {
      refreshClientDropdown();
      setStatus(result === 'cache' ? '✅ 読み込み完了（キャッシュ）' : '✅ スプレッドシートから読み込み完了', 'green');
      setTimeout(() => setStatus('', ''), 3000);
    }
    injectAutoToggle();
    autoBatchRun(); // v6.44 自動モードがONなら送信ページで自動生成
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  setInterval(() => {
    if (!document.getElementById('sg-panel') && document.body) createPanel();
    injectAutoToggle();   // v6.44 パネル再生成時もトグルを保持
  }, 2000);

})();

/* ===== 変更履歴（直近3件。過去分はファイル名のバージョンで管理） =====
 * v11.4 応募者一覧ですでにパネルが出てしまう不具合の修正。v11.2でURL限定を外したため、
 *      一覧ページ上のレジュメ文面に反応して自動生成の流れが動いていた。ScoutSendCreate
 *      ページのみで動く仕様に戻した（レジュメ待ちの延長・取得のやり直しは維持）。
 * v11.3 ✉ボタンの「送信前チェック」カードのクライアント選択を、プルダウンから
 *      パネルと同じ「会社ボタン→職種ボタン」に変更。v11.2で入れた「自動モードONなら
 *      カードを出さない」動作は取り消し、カードは従来どおり表示する。
 * v11.2 自動生成が始まらない／✉ボタンで旧フローになりレジュメ未読込になる不具合の修正。
 *      (1) 自動モードがレジュメを探す時間を約16秒→約10分に延長し、ScoutSendCreateのURL限定をやめた
 *          （レジュメが画面に出た時点で動く。URL変化も監視して再待ち受け）。
 *      (2) 自動モードONのとき✉ボタンは確認カードを出さず、パネルを開いて自動生成の流れに乗せる。
 *      (3) 確認カードOK後・生成ボタンのレジュメ取得を1回きりから待ち直し方式（最大60秒／8秒）に変更。
 * v11.1 パネルを縮めてスクロール無しで③まで見えるようにした。再生成ボタンを挿入ボタンの横へ、更新/GAS設定ボタンを1行化、各欄の行数と余白を縮小、パネルの最大高さを画面いっぱいに。
 * v11.0 レジュメ欄を小さく表示（52px）。クリックで260pxに拡大し、外をクリックで元に戻る。手動のサイズ変更も可。
 * v10.9 会社・職種ボタンを小型化し、「会社」「職種」の見出しを削除。職種ボタンは11pxで詰めて表示し、パネルが1画面に収まるようにした（社名のみ従来サイズ）。
 * v10.8 クライアント選択を「会社ボタン→職種ボタン」に変更。選択した会社だけが残り、職種はその会社の分のみ表示。
 *       選択は既存の記憶（doda_last_client）に保存され、開き直しても選択状態で復元される。裏のselectは残して既存処理は変更なし。
 * v10.7 v10.6の右上カードを廃止。挿入後に配信日時の欄までスクロールし、該当の日付・時刻だけを
 *      橙の枠＋薄い黄色の背景で目立たせるだけのシンプルな表示に変更。
 * v10.6 一斉送信モードで、送信時の設定時間（配信日時）が画面外で見えず、誤った時間で
 *      送られてしまう問題への対策。生成した件名・理由・本文をdodaへ挿入した直後に、(1)画面の
 *      配信設定（即時／予約・日付・時刻）を読み取って右上のカードに表示し、(2)該当欄まで
 *      自動スクロールして点滅させるようにした。読み取れない場合も「必ず目視で確認」と表示する。
 *      起動時に選んだ配信タイミングと画面の設定が食い違う場合は赤字で警告。欄の検出語も
 *      「配信日時・配信予約・送信予定」などへ拡張した。
 * v10.4 件名テンプレートに【】が2つ以上ある場合、AIが書き換える枠の選び方を見直した。
 *       松原興業の重機オペレーター（未経験者）で先頭の【月給28万円スタート】が生成文に
 *       置き換わっていたため、{{AI}}マーカー指定を最優先とし、マーカーが無い場合は
 *       差し込みタグ<@…>を含む【】をAI枠と判定するようにした（従来動作は【】が1つの
 *       クライアントではそのまま）。
 * v10.3 クライアント選択プルダウンが小さく選びにくかったため、文字サイズを12px→15pxに拡大し
 *       行間・余白を広げた。あわせて選択肢を会社ごとの optgroup でグループ化し、選択肢の表示は
 *       職種名のみ（会社名は見出し）にして探しやすくした。送信前チェックカードも同じ体裁に統一し、
 *       カード幅を360px→430pxに拡大。
 * v10.2 自動モードで、dodaの職種選択ポップアップの上に生成パネルが重なって出る問題の修正。
 *      v10.1では生成の開始だけを遅らせていたが、パネル自体はレジュメ検出の時点で開いて
 *      いたため重なりが残っていた。パネルを開くのを「本文入力欄が表示されてから」に変更し、
 *      さらに startPanelAutoHide で、入力欄が出ていない間（＝ポップアップ操作中）は
 *      パネルを閉じたままにする監視を追加した。✉ボタンで手動で開いた場合
 *      （panelUserOpened）は自動開閉に一切干渉しない。契約企業が未登録の警告時のみ、
 *      メッセージが見えるように従来どおりパネルを開く。
 * v10.1 dodaの仕様変更（スカウトボタン→職種・送信種類の選択ポップアップが先に出る）への
 *      対応。自動生成モードで、ページを開いた直後に生成が走ってポップアップと生成表示が
 *      重なる／選択を迷っている間に生成が始まる状態だったため、本文入力欄が実際に表示
 *      されるまで生成の開始を保留する waitForSendFormReady を追加した。判定は本文欄の
 *      存在＋表示サイズを2回連続で確認する方式で、確認後1.2秒おいてから生成を開始する。
 *      待機中は「⏸ 職種・送信種類の選択待ち…」を表示。最大10分待ち、それでも入力欄が
 *      出ない場合は生成を見送って手動生成を促す。手動の「生成」ボタンは従来どおり即時実行。
 * v10.0 表示の修正（採番ルールによりv9.9→v10.0）。(1) パネルのラベル「② スカウト理由
 *      （110〜150文字）」を実際の運用値に合わせて「120〜150文字」へ修正。(2) ヘッダーに
 *      v8.6、ボタンのツールチップにv7.3と古いバージョンが固定表記されていたため、
 *      SCRIPT_VERSION定数を追加して全ての画面表示が自動で最新版を指すようにした。
 *      (3) ステータス文の丸数字が画面の並び（①件名 ②スカウト理由 ③本文挿入）と
 *      食い違っていたため揃えた。
 * v9.9 (1) 再デプロイでGASのURLが変わってもコードを書き換えずに済むよう、パネルの
 *      「⚙ GAS URL」ボタンからURLを設定・保存できるようにした（未設定時は従来の既定値）。
 *      「ページが見つかりません」というHTMLが返る事象への対応。
 *      (2) GM_xmlhttpRequestのtimeoutが働かず「⏳ 生成中…（155秒／最大120秒）」のまま
 *      止まらない事象への保険として、125秒で通信を打ち切るウォッチドッグを追加。
 * v9.8 「GASレスポンス解析エラー: Unexpected token '<'」の原因切り分けを追加。GASがJSONでは
 *      なくHTML（ログイン要求・承認要求・GAS側のエラーページ・実行時間超過）を返した場合に、
 *      そのページのタイトルを添えた具体的なメッセージを表示するようにした。
 * v9.7 スカウト理由が3文中2文になり120文字を下回る事象への対策。trimReasonは締めの
 *      リードを先に確定してから本文の文を順に詰めるため、リードが長い（=AIの3文目が
 *      待遇の話で長い）と本文の2文目「当社は〜」が丸ごと落ち、経験＋待遇だけの薄い
 *      文章になっていた。長いリード／固定リード／短い定型リードの3通りで組み立て、
 *      本文をより多く残せる候補を採用する方式へ変更（tryBuildが取り込み文数を返す）。
 * v9.6 重大バグ修正。v9.5の「判定を無視して生成」を押しても再びスキップされ、ボタンが
 *      出続けるループになっていた。stopGenTicker_でFORCE_IGNORE_FOREIGNを落としていたが、
 *      startGenTicker_が冒頭でstopGenTicker_を呼ぶため、リクエスト組み立て前にフラグが
 *      falseへ戻り ignoreForeign:false が送られていた。通信直前でフラグを取り込む方式へ変更。
 * v9.5 外国籍の可能性で生成がスキップされた場合に、「📍 配信予約の欄へ移動」ボタンを
 *      「🚫→✅ 判定を無視して生成する（判定根拠：〜）」ボタンへ差し替える機能を追加。
 *      押すと確認ダイアログを1回挟み、今回の生成だけ ignoreForeign:true をGASへ送って
 *      国籍確認をスキップする（GAS v11以降が必要）。生成後はフラグもボタンも自動で戻る。
 * v9.4 重大バグ修正。服部のスカウト理由が「〜商。」「〜と感じま。」のように1文目が
 *      単語の途中で切れる事象。trimReasonで服部の固定リード（46文字）が長く、AIのリードが
 *      規定外だと1段目・2段目とも同じ長いリードで再構成するため、1文目が90文字前後を
 *      超えると必ず強制カットへ落ちていた。短い定型リードでの3段目を追加し、safeCutAtの
 *      しきい値を0.6→0.4に緩和、強制カット時は末尾を整えるcleanTail_を追加。
 * v9.3 件名欄が2行分の高さしかなく、100文字前後の件名がスクロールしないと
 *      全文を確認できなかったため、初期3行＋内容に合わせた自動高さ調整に変更。
 * v9.2 重大バグ修正。企業IDが未学習かつドロップダウン未選択の状態では、getClientが
 *      全クライアントの先頭（服部）を返すため、v8.7の社名整合ガードが「画面はジアス／
 *      テンプレは服部」と判定して生成を必ず中止していた。画面に出ている社名が1社に
 *      特定できる場合は、その会社を企業IDに学習してドロップダウンを絞り、既定の
 *      クライアントもその会社のものにするよう修正。
 * v9.1 @descriptionを1行に短縮してファイルを扱いやすくした。スプレッドシート取得を
 *      「①Cookieなし → ②Cookieあり → ③Cookieあり再試行」の3段階に変更し、失敗時は
 *      その理由（HTTPステータス／HTML応答／タイムアウト）をパネルの警告に表示する。
 *      キャッシュ回避のためURLにタイムスタンプを付与。
 * v12.0 ログイン画面（auth-connect.doda.jp）でGAS URLの入力ダイアログが出ないよう除外。キャンセル後は同じタブで再表示しない。
 * v9.0 生成POSTのtimeoutを30秒→120秒へ延長。生成中は経過秒数を表示。
 * v8.9 ✉ボタンのテンプレート読込待ちに約8秒の上限を設定（無反応に見える問題の解消）。
 * v8.8 スプレッドシート未取得（内蔵データ）の状態では生成を中止するガードを追加
 *      （旧キー jias_somu_exp をGASへ送ってシート名エラーになる事故の防止）。
 * ================================================================= */
