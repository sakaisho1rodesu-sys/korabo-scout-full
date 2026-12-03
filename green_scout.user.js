// ==UserScript==
// @name         Green スカウト文章自動生成 v2.8
// @namespace    http://tampermonkey.net/
// @version      2.8
// @description  Green（green-japan.com）のターゲットリスト／求職者検索／アプローチ管理のスカウト画面で、候補者情報を読み取り、既存のスプレッドシート＋GAS＋Geminiでスカウト本文を生成して入力欄へ挿入する。dodaスカウト生成スクリプトとバックエンド（GAS・テンプレートシート）を共用する。
// @match        *://*.green-japan.com/*
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/sakaisho1rodesu-sys/korabo-scout-full/main/green_scout.user.js
// @downloadURL  https://raw.githubusercontent.com/sakaisho1rodesu-sys/korabo-scout-full/main/green_scout.user.js
// ==/UserScript==
(function () {
  'use strict';

  const SCRIPT_VERSION = '2.8';

  // ============================================================
  // 設定
  // ============================================================
  // dodaスカウト生成と同じGASウェブアプリ・同じテンプレートスプレッドシートを使う。
  // 再デプロイでURLが変わった場合はパネルの「⚙ GAS URL」から設定できる（GM保存が優先）。
  const GAS_URL_DEFAULT = '';
  const GAS_URL_KEY  = 'green_gas_url';
  const CACHE_KEY    = 'green_templates_cache_v1';
  const CACHE_TTL    = 60 * 60 * 1000; // 1時間
  const LAST_CLIENT_KEY = 'green_last_client';
  const AUTO_INSERT_KEY = 'green_auto_insert'; // v1.6 生成後に自動で挿入するか
  const AUTO_OPEN_KEY   = 'green_auto_open';   // v1.7 候補者を開いたらパネルも開くか
  const SYNC_FORM_KEY   = 'green_sync_scoutform'; // v2.0 求人・テンプレートも職種に合わせるか
  const POS_KEY         = 'green_panel_pos';   // v1.8 パネルの表示位置（画面ごとに保存）
  const MIN_KEY         = 'green_panel_min';   // v1.8 最小化しているか

  // v1.2 このスクリプトで扱う会社を限定する。テンプレートシートのタブ名に
  // 下のいずれかが含まれるものだけをパネルに出す（他社の文面を誤って送らないため）。
  const COMPANY_HINTS = ['i Smart', 'iSmart', 'iSTC', 'ISTC', 'istc', 'アイスマート', 'スマートテクノロジーズ'];

  // v1.2 職種名を短いボタンラベルに置き換える。上から順に判定し、最初に一致したものを使う。
  const JOB_LABELS = [
    { match: ['カスタマーサクセス', 'CS'],            label: 'CS' },
    { match: ['営業', 'セールス'],                     label: '営業' },
    { match: ['エンジニア', 'IoT', 'IOT', '開発'],     label: 'エンジニア' }
  ];
  // v2.0 パネルの職種ボタンと、Green側「スカウトする求人」「使用するテンプレート」の対応表。
  // 求人名／テンプレート名にこの語が含まれていれば、その職種のものとみなす。
  // 求人名やテンプレート名をGreen側で変えた場合は、ここの語を見直す。
  const JOB_OFFER_MATCH = {
    'CS':         ['カスタマーサクセス', 'CS組織', 'カスタマーサポート'],
    '営業':       ['ソリューション営業', '営業', 'セールス'],
    'エンジニア': ['IOTエンジニア', 'IoTエンジニア', 'エンジニア']
  };
  const TEMPLATE_MATCH = {
    'CS':         ['（CS）', '(CS)', 'カスタマーサクセス'],
    '営業':       ['営業', 'セールス'],
    'エンジニア': ['エンジニア']
  };
  const JOB_PLACEHOLDER = 'スカウトする求人を選んでください';
  const TPL_PLACEHOLDER = '使用するテンプレートを選んでください';

  // v2.4 Green側で選ばれている求人名・テンプレート名から職種ラベルを逆引きする。
  // どの職種にも当てはまらない場合は空文字を返す。
  function labelFromJobName(name) {
    const t = (name || '');
    if (!t) return '';
    for (const label in JOB_OFFER_MATCH) {
      if (JOB_OFFER_MATCH[label].some(k => t.indexOf(k) >= 0)) return label;
    }
    return '';
  }
  function labelFromTemplateName(name) {
    const t = (name || '');
    if (!t) return '';
    for (const label in TEMPLATE_MATCH) {
      if (TEMPLATE_MATCH[label].some(k => t.indexOf(k) >= 0)) return label;
    }
    return '';
  }

  function shortLabel(jobType) {
    const t = jobType || '';
    for (const r of JOB_LABELS) if (r.match.some(m => t.includes(m))) return r.label;
    return t.slice(0, 8) || '職種';
  }

  const INSERTION_MARKER = '{{INSERTION}}'; // GASのinsertion（経験接続）
  const OPENING_MARKER   = '{{OPENING}}';   // GASのreason（冒頭：目に留まった理由）
  const AREA_MARKER      = '{{AREA}}';
  const MAX_RESUME       = 8000;
  const MAX_WISH         = 1200; // v2.3 スカウト希望条件として送る最大文字数

  let CLIENTS = {};
  let templatesReady = false;
  let usingFallback  = true; // テンプレート未取得の間はtrue（この状態では生成しない）
  let lastResumeHash = '';

  function getGasUrl() {
    let u = '';
    try { u = (GM_getValue(GAS_URL_KEY, '') || '').trim(); } catch (e) {}
    if (/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(u)) return u;
    // GitHub配信のためURLはコードに書かない。端末ごとに初回だけ入力して保存する
    const input = (prompt('GASウェブアプリのURLを貼り付けてください（末尾が /exec のもの）\nこの端末で初回だけ必要です') || '').trim();
    if (/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(input)) {
      try { GM_setValue(GAS_URL_KEY, input); } catch (e) {}
      return input;
    }
    return GAS_URL_DEFAULT;
  }

  // ============================================================
  // テンプレート取得（dodaスクリプトと同じJSON形式）
  //   { clients: { 会社名: [ {jobType, subject, bodyTemplate, area}, ... ] }, ... }
  // ============================================================
  function buildClients(data) {
    const clients = {};
    Object.entries(data || {}).forEach(([companyName, rows]) => {
      if (!Array.isArray(rows)) return;
      rows.forEach((row, i) => {
        clients[companyName + '_' + i] = {
          company:      companyName,
          label:        companyName + '／' + (row.jobType || ''),
          subject:      row.subject || '',
          bodyTemplate: row.bodyTemplate || '',
          area:         (row.area || '').trim()
        };
      });
    });
    return clients;
  }

  function loadTemplates() {
    return new Promise((resolve) => {
      try {
        const cached = GM_getValue(CACHE_KEY, null);
        if (cached) {
          const { data, ts } = JSON.parse(cached);
          if (Date.now() - ts < CACHE_TTL) {
            CLIENTS = buildClients((data && data.clients) || data);
            usingFallback = false;
            resolve('cache');
            return;
          }
        }
      } catch (e) {}

      let lastReason = '';
      function attempt(step) {
        const opt = {
          method: 'GET',
          url: getGasUrl() + '?t=' + Date.now(),
          timeout: 20000,
          onload: function (res) {
            const body = (res && res.responseText) || '';
            try {
              const data = JSON.parse(body);
              CLIENTS = buildClients((data && data.clients) || data);
              GM_setValue(CACHE_KEY, JSON.stringify({ data, ts: Date.now() }));
              usingFallback = false;
              resolve('fetch');
            } catch (e) {
              lastReason = 'HTTP ' + (res && res.status) + ' / JSONではない応答（' +
                (/<html/i.test(body) ? 'ログイン要求やエラー画面の可能性' : body.replace(/\s+/g, ' ').slice(0, 60)) + '）';
              fail(step);
            }
          },
          onerror:   function (e) { lastReason = '通信エラー（status: ' + (e && e.status) + '）'; fail(step); },
          ontimeout: function ()  { lastReason = 'タイムアウト（20秒）'; fail(step); }
        };
        if (step === 0) opt.anonymous = true; // Cookieを送らない方式を先に試す
        GM_xmlhttpRequest(opt);
      }
      function fail(step) {
        if (step < 2) {
          setStatus('⏳ テンプレート取得に失敗（' + lastReason + '）→ 方式を変えて再取得します…', 'orange');
          setTimeout(() => attempt(step + 1), 1500);
          return;
        }
        usingFallback = true;
        resolve('error:' + lastReason);
      }
      attempt(0);
    });
  }

  // ============================================================
  // 生成（GASへPOST。dodaと同じリクエスト／レスポンス形式）
  // ============================================================
  function utf8ToBase64_(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin);
  }

  let genTicker = null;
  function startGenTicker_() {
    stopGenTicker_();
    const t0 = Date.now();
    genTicker = setInterval(() => {
      setStatus('⏳ 生成中…（' + Math.round((Date.now() - t0) / 1000) + '秒／最大120秒）', '#005bac');
    }, 1000);
  }
  function stopGenTicker_() {
    if (genTicker) { clearInterval(genTicker); genTicker = null; }
  }

  function generateViaGAS_(clientKey, resume) {
    return new Promise((resolve, reject) => {
      if (usingFallback) {
        reject(new Error('テンプレートを取得できていないため生成を中止しました。「🔄 再取得」を押してください。'));
        return;
      }
      startGenTicker_();
      let watchdog = null, finished = false;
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
        data: JSON.stringify({
          clientKey,
          resumeTextB64: utf8ToBase64_(resume),
          wishTextB64: LAST_WISH ? utf8ToBase64_(LAST_WISH) : '', // v2.3 スカウト希望条件
          ignoreForeign: FORCE_IGNORE_FOREIGN === true
        }),
        timeout: 120000,
        onload: function (res) {
          try {
            const json = JSON.parse(res.responseText);
            if (json.status === 'skipped') {
              const err = new Error(json.message || '判定根拠の記載なし');
              err.skipped = true;
              finish(reject, err); return;
            }
            if (json.status !== 'ok') { finish(reject, new Error('GAS: ' + (json.message || '不明なエラー'))); return; }
            const data = json.data || {};
            if (!data.insertion || !data.reason) { finish(reject, new Error('GASからの応答が不完全です（冒頭文または挿入文が空）')); return; }
            finish(resolve, data);
          } catch (e) {
            const body = (res && res.responseText) || '';
            if (/^\s*<(!DOCTYPE|html)/i.test(body)) {
              finish(reject, new Error('GASがJSONではなくHTMLを返しました（ログイン要求・承認要求・GAS側エラーの可能性）。デプロイの「アクセスできるユーザー：全員」と再デプロイをご確認ください。'));
              return;
            }
            finish(reject, new Error('GASレスポンス解析エラー: ' + e.message));
          }
        },
        onerror:   function (e) { finish(reject, new Error('GAS通信エラー (status: ' + e.status + ')')); },
        ontimeout: function ()  { finish(reject, new Error('GASタイムアウト（120秒）')); }
      });
      watchdog = setTimeout(() => {
        try { if (req && typeof req.abort === 'function') req.abort(); } catch (e) {}
        finish(reject, new Error('GASからの応答が125秒たっても返りませんでした'));
      }, 125000);
    });
  }

  let FORCE_IGNORE_FOREIGN = false;
  let LAST_AREA = '';
  let LAST_WISH = ''; // v2.3 いま画面に出ている候補者のスカウト希望条件
  let GENERATED_LABEL = '';  // v2.4 いまパネルに出ている本文を、どの職種で作ったか
  let SEND_CONFIRM_KEY = ''; // v2.4 送信前の確認を済ませた候補者＋求人の組み合わせ
  let dupRemoved = false; // v1.5 冒頭文の重複を取り除いたかどうか

  // ============================================================
  // 生成テキストの後処理
  // ============================================================
  function cleanInsertion(text) {
    let t = (text || '').trim().replace(/`/g, '').replace(/\*+/g, '');
    t = t.replace(/^[「『]/, '').replace(/[」』]$/, '');
    return t.trim();
  }

  // v1.4 生成文の先頭が、テンプレートのマーカー直前の文言と重なっている場合に取り除く。
  // （プロンプトに前置き文を書いた影響で「予定していた打ち合わせが〜」を復唱することがあるため）
  function stripDupPrefix(text, before) {
    let t = (text || '').trim();
    const b = (before || '').replace(/\s+$/, '');
    if (!t || !b) return t;
    const tail = b.slice(-80);
    for (let len = Math.min(tail.length, t.length); len >= 10; len--) {
      if (t.slice(0, len) === tail.slice(-len)) {
        dupRemoved = true;
        return t.slice(len).replace(/^[、。,.\s]+/, '');
      }
    }
    return t;
  }

  function composeBody(insertionText, openingText, gasArea) {
    const client = getClient();
    if (!client) return '';
    const tpl = client.bodyTemplate || '';
    const beforeOpening = tpl.split(OPENING_MARKER)[0] || '';
    let body = tpl
      .split(INSERTION_MARKER).join(cleanInsertion(insertionText))
      .split(OPENING_MARKER).join(stripDupPrefix(cleanInsertion(openingText), beforeOpening));
    if (body.indexOf(AREA_MARKER) >= 0) {
      const area = client.area || (gasArea || '');
      body = body.split(AREA_MARKER).join(area);
      if (!area) setStatus('⚠ {{AREA}}を差し替える値が無かったため空欄で出力しました', '#b26a00');
    }
    return body;
  }

  // ============================================================
  // Greenの画面から候補者情報を取得
  // ============================================================
  function getDrawerEl() {
    if (isManage()) { const md = manageDrawer(); if (md) return md; } // v2.6
    // v1.3 ターゲットリスト（新UI）と求職者検索（旧MDL UI）の両方に対応する。
    // 画面に表示中で、いちばん本文量の多い要素をレジュメ本体とみなす。
    const sels = [
      '[class*="CuratedUserResume-module"][class*="content"]',
      '[class*="CuratedUserResume-module"]',
      '.mdl-resume__scroll',
      '.mdl-resume'
    ];
    for (const sel of sels) {
      const els = Array.from(document.querySelectorAll(sel))
        .filter(e => e.getClientRects().length && (e.innerText || '').length > 200);
      if (els.length) return els.sort((a, b) => (b.innerText || '').length - (a.innerText || '').length)[0];
    }
    // フォールバック：本文入力欄から上へたどり、職務経歴を含む最小の祖先を探す
    const ta = getBodyField();
    if (ta) {
      let p = ta.parentElement;
      for (let i = 0; i < 10 && p; i++) {
        const t = p.innerText || '';
        if (t.includes('職務経歴') || t.includes('採用企業に伝えたいこと')) return p;
        p = p.parentElement;
      }
    }
    return null;
  }

  function fetchResumeFromPage() {
    const drawer = getDrawerEl();
    if (!drawer) return '';
    let t = (drawer.innerText || '').replace(/ /g, ' ');

    // 候補者情報の開始位置
    const startMarkers = ['採用企業に伝えたいこと', '個人情報', '職務経歴・自己PR', '職務経歴'];
    let start = -1;
    for (const m of startMarkers) {
      const i = t.indexOf(m);
      if (i >= 0 && (start === -1 || i < start)) start = i;
    }
    if (start > 0) t = t.slice(start);

    // 末尾のUI文言を落とす
    const endMarkers = ['直近半年間で', '返信率の高いユーザー', '以下よりスカウト求人ページ',
                        'アプローチ状況', 'スカウトを送る', 'スカウトする求人を選んでください',
                        'スカウト求人', 'テンプレート'];
    let end = -1;
    for (const m of endMarkers) {
      const i = t.indexOf(m);
      if (i > 200 && (end === -1 || i < end)) end = i;
    }
    if (end > 0) t = t.slice(0, end);
    if (isManage()) { // v2.6 ドロワー右側の「気になる」通知や操作ボタンの文言が混ざらないようにする
      const m1 = t.search(/\n\d{4}年\d{1,2}月\d{1,2}日\n[^\n]*が届きました/);
      if (m1 > 200) t = t.slice(0, m1);
      const m2 = t.indexOf('\n会いたい\nスカウト\n非表示にする');
      if (m2 > 200) t = t.slice(0, m2);
    }

    t = t.split('\n').map(s => s.trim()).filter(Boolean).join('\n');
    if (t.length > MAX_RESUME) t = t.slice(0, MAX_RESUME);
    return t;
  }

  // v2.3 レジュメパネルの「スカウト希望条件」だけを切り出す。
  // 本文用のレジュメとは別項目でGASへ送り、希望条件が件名や理由文へ混ざらないようにする。
  function fetchWishFromPage() {
    const drawer = getDrawerEl();
    if (!drawer) return '';
    let t = (drawer.innerText || '').replace(/ /g, ' ');
    const i = t.search(/スカウト希望条件|希望条件/);
    if (i < 0) return '';
    t = t.slice(i);
    // 希望条件のあとに続くUI文言・別セクションは落とす
    const endMarkers = ['職務経歴', '自己PR', '経験企業', '最終学歴', '経験業界', '経験職種',
                        'アプローチ状況', 'スカウトを送る', 'スカウトする求人', 'テンプレート',
                        '直近半年間で', '返信率の高いユーザー', '以下よりスカウト求人ページ'];
    let end = -1;
    for (const m of endMarkers) {
      const j = t.indexOf(m);
      if (j > 10 && (end === -1 || j < end)) end = j;
    }
    if (end > 0) t = t.slice(0, end);
    t = t.split('\n').map(x => x.trim()).filter(Boolean).join('\n');
    if (t.length > MAX_WISH) t = t.slice(0, MAX_WISH);
    return t;
  }

  // ============================================================
  // Greenの入力欄
  // ============================================================
  // v1.5 「画面に実際に見えているか」を判定する。Greenの求職者検索は、スカウト入力欄を
  // 閉じた状態でもDOM上に持っているため、offsetParentだけでは開いているか判断できない。
  function isVisible(el) {
    if (!el || !el.getClientRects().length) return false; // v2.6 position:fixed の要素は offsetParent が null になる
    const r = el.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return false;
    const st = window.getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || parseFloat(st.opacity || '1') < 0.1) return false;
    return true;
  }

  function getBodyField() {
    // v2.6 アプローチ管理：ドロワー内の「メッセージを入力」だけ。種別が「会いたい」のときは対象外。
    if (isManage()) return isManageScoutMode() ? manageTextarea() : null;
    const panel = document.getElementById('gsg-panel');
    const list = Array.from(document.querySelectorAll('textarea'))
      .filter(el => (!panel || !panel.contains(el)) && isVisible(el));
    // v1.3 ターゲットリストは placeholder「スカウトメッセージを入力」、
    //      求職者検索は placeholder「本文」。求職者検索の画面には候補者ごとの
    //      「コメント」欄が大量に並ぶため、必ず除外する。
    const byPlaceholder = list.filter(el => {
      const ph = el.placeholder || '';
      return ph.includes('スカウトメッセージ') || ph === '本文';
    });
    if (byPlaceholder.length) return byPlaceholder[0];
    return list
      .filter(el => !(el.placeholder || '').includes('コメント'))
      .sort((a, b) => (b.offsetHeight * b.offsetWidth) - (a.offsetHeight * a.offsetWidth))[0] || null;
  }

  // v1.5 「スカウトを送る」ボタンを押して入力欄を開く
  function openScoutForm() {
    if (isManage()) { // v2.6 ドロワー内の「スカウト」ボタン
      const d = manageDrawer();
      const mb = d && Array.from(d.querySelectorAll('button.MuiButton-root'))
        .filter(x => isShown(x) && /スカウト/.test(x.textContent || '') && !/済/.test(x.textContent || ''))[0];
      if (mb) { mb.click(); return true; }
      return false;
    }
    const btns = Array.from(document.querySelectorAll('button, a'))
      .filter(e => isVisible(e) && /スカウトを送る|スカウトする|スカウト送信/.test(e.innerText || ''));
    if (btns.length) { btns[0].click(); return true; }
    return false;
  }

  // v1.5 本文入力欄を表示させ、そこまでスクロールする。
  // 欄が閉じている場合は「スカウトを送る」を押してから、開くのを待って移動する。
  function focusScoutForm(tries, onReady) {
    const n = tries || 0;
    const el = getBodyField();
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.style.outline = '2px solid #00a381';
      setTimeout(() => { el.style.outline = ''; }, 1500);
      if (onReady) onReady(el);
      return;
    }
    if (n === 0) {
      if (!openScoutForm()) {
        setStatus('⚠ スカウトの入力欄が見つかりません。「スカウトを送る」を押してから挿入してください', '#b26a00');
        return;
      }
    }
    if (n < 10) setTimeout(() => focusScoutForm(n + 1, onReady), 500);
  }

  // v1.6 生成後に自動で挿入するかどうか（既定はON）
  function isAutoInsertOn() {
    try { return GM_getValue(AUTO_INSERT_KEY, true) !== false; } catch (e) { return true; }
  }

  // v1.7 候補者の詳細が開いたら、パネルも自動で開くかどうか（既定はON）
  function isAutoOpenOn() {
    try { return GM_getValue(AUTO_OPEN_KEY, true) !== false; } catch (e) { return true; }
  }

  // v2.0 職種に合わせて「スカウトする求人」「使用するテンプレート」も切り替えるか（既定はON）
  function isSyncFormOn() {
    try { return GM_getValue(SYNC_FORM_KEY, true) !== false; } catch (e) { return true; }
  }

  let panelClosedByUser = false; // v1.7 ×で閉じた直後に開き直さないための記憶
  let lastSeenHead = '';         // v1.7 いま画面に出ている候補者の判別用

  // v1.8 画面ごとに既定の置き場所を変える。
  // 求職者検索は左に検索条件とレジュメが広がるため右下、ターゲットリストは右にドロワーが出るため左下。
  function isSearchScreen() {
    return /\/client\/search\//.test(location.pathname);
  }
  function screenKey() {
    return isManage() ? 'manage' : (isSearchScreen() ? 'search' : 'curated');
  }
  function loadPos() {
    try {
      const all = JSON.parse(GM_getValue(POS_KEY, '{}') || '{}');
      const p = all[screenKey()];
      // v2.1 下端基準に変えたため、top で保存された古い値は使わず既定位置に戻す
      return (p && typeof p.bottom === 'number') ? p : null;
    } catch (e) { return null; }
  }
  function savePos(left, bottom) {
    try {
      const all = JSON.parse(GM_getValue(POS_KEY, '{}') || '{}');
      all[screenKey()] = { left: Math.round(left), bottom: Math.round(bottom) };
      GM_setValue(POS_KEY, JSON.stringify(all));
    } catch (e) {}
  }

  // v2.1 パネルは「下端」を基準に置く。畳むと下へ縮み、広げると上へ伸びる。
  // 広げたときに上や横が画面からはみ出さないよう、必ず画面内に収め直す。
  function clampPanel(el) {
    if (!el || el.style.display === 'none') return;
    const r = el.getBoundingClientRect();
    if (!r.height) return;
    let bottom = window.innerHeight - r.bottom;
    const maxBottom = window.innerHeight - r.height - 8; // これ以上上げると上が見切れる
    if (bottom > maxBottom) bottom = maxBottom;
    if (bottom < 8) bottom = 8;
    let left = r.left;
    const maxLeft = window.innerWidth - r.width - 8;
    if (left > maxLeft) left = maxLeft;
    if (left < 8) left = 8;
    el.style.top = 'auto';
    el.style.right = 'auto';
    el.style.bottom = bottom + 'px';
    el.style.left = left + 'px';
  }

  function applyDefaultPos(el) {
    const pos = loadPos();
    el.style.top = 'auto';
    if (pos) {
      el.style.right = 'auto';
      el.style.left = pos.left + 'px';
      el.style.bottom = pos.bottom + 'px';
    } else {
      el.style.bottom = '16px';
      if (isSearchScreen()) { el.style.right = '16px'; el.style.left = 'auto'; }
      else { el.style.left = '16px'; el.style.right = 'auto'; }
    }
    clampPanel(el);
  }

  // v1.8 ヘッダーだけ残して畳む
  function isMinimized() {
    try { return GM_getValue(MIN_KEY, false) === true; } catch (e) { return false; }
  }
  function applyMinimized(on) {
    const p = document.getElementById('gsg-panel');
    if (!p) return;
    Array.prototype.slice.call(p.children).forEach(function (c) {
      if (c.id === 'gsg-head') return;
      c.style.display = on ? 'none' : '';
    });
    p.style.width = on ? '260px' : '420px';
    const b = document.getElementById('gsg-min');
    if (b) {
      b.textContent = on ? '□' : '―';
      b.title = on ? '広げて生成する' : '畳む';
    }
    try { GM_setValue(MIN_KEY, on); } catch (e) {}
    clampPanel(p); // v2.1 下端を固定したまま高さを変える
  }

  function openPanel() {
    const p = document.getElementById('gsg-panel');
    const b = document.getElementById('gsg-open');
    if (!p) return;
    p.style.display = '';
    if (b) b.style.display = 'none';
    applyDefaultPos(p);
  }

  // v2.2 前の候補者の生成結果を消す。送信・キャンセルの後と、開き直したときに使う。
  function clearOutput() {
    const w = document.getElementById('gsg-out-wrap');
    if (w) w.style.display = 'none';
    ['gsg-opening', 'gsg-insertion', 'gsg-body', 'gsg-wish'].forEach(function (id) {
      const e = document.getElementById(id);
      if (e) e.value = '';
    });
    const ww = document.getElementById('gsg-wish-wrap');
    if (ww) ww.style.display = 'none';
    const wn = document.getElementById('gsg-wish-ng');
    if (wn) wn.style.display = 'none';
    LAST_WISH = '';
    GENERATED_LABEL = '';
    SEND_CONFIRM_KEY = '';
    lastResumeHash = '';
    FORCE_IGNORE_FOREIGN = false;
    GENERATED_FOR = null; // v2.6
    paintTarget();
  }

  // v2.1 畳んだ状態や✉ボタンから、1クリックで「広げる→候補者情報を取得→本文を生成」まで進める。
  // v2.2 前の生成結果は残さず、開いた時点でいつも作り直す。
  function expandAndGenerate() {
    const p = document.getElementById('gsg-panel');
    if (!p) return;
    panelClosedByUser = false;
    openPanel();
    if (isMinimized()) applyMinimized(false);
    const t = autoFetchResume();
    clearOutput();
    if (!t || t.length < 50) {
      setStatus('⚠ 候補者情報を取得できませんでした。候補者の詳細を開いた状態でもう一度お試しください', 'orange');
      return;
    }
    setTimeout(() => runGenerate(), 200);
  }

  // v2.4 送信前の確認。Green側で選ばれている求人・テンプレートと、いま入っている本文の職種が
  // 食い違っていたら送信を止める。食い違いが無い場合も、候補者ごとに一度だけ内容を表示して
  // 「もう一度押す」を求める（職種ボタンの押し忘れによる誤送信を止めるため）。
  function preSendCheck() {
    const jb = getJobButton();
    const tb = getTemplateButton();
    const jobName = jb ? btnText(jb) : '';
    const tplName = tb ? btnText(tb) : '';

    // v2.6 本文が前の候補者向けのまま送られるのを止める
    if (isManage()) {
      const bf = getBodyField();
      const ck = candKey();
      if (bf && INSERTED && ck && INSERTED.key !== ck && (bf.value || '').trim() === (INSERTED.body || '').trim()) {
        return { block: true, msg: '🚫 送信を止めました\n入力欄の本文は前の候補者（' + INSERTED.label + '）向けです。\nいま開いているのは ' + candLabelNow() + ' です。\n本文を作り直してから送信してください。' };
      }
    }

    if (isJobPh(jobName)) {
      return { block: true, msg: '🚫 送信を止めました\n「スカウトする求人」が選ばれていません。' };
    }
    const greenLabel = labelFromJobName(jobName);
    const tplLabel   = labelFromTemplateName(tplName);

    if (tplName && !isTplPh(tplName) && greenLabel && tplLabel && greenLabel !== tplLabel) {
      return { block: true, msg: '🚫 送信を止めました\n求人は「' + greenLabel + '」、テンプレートは「' + tplLabel
        + '」で職種が食い違っています。\n選び直してから送信してください。' };
    }
    if (GENERATED_LABEL && greenLabel && GENERATED_LABEL !== greenLabel) {
      return { block: true, msg: '🚫 送信を止めました\n本文は「' + GENERATED_LABEL + '」向けに作られていますが、'
        + '選ばれている求人は「' + greenLabel + '」です。\nパネルで職種を選び直し、本文を作り直してください。' };
    }
    return {
      ok: true,
      info: '候補者：' + candLabelNow()
        + '\n求人：' + jobName
        + '\nテンプレート：' + (tplName || '（未選択）')
        + '\n本文の職種：' + (GENERATED_LABEL || '（このスクリプトでは生成していません）')
    };
  }

  // v2.2 Greenの「送信」「キャンセル」を押したら、前の候補者の生成結果を消しておく。
  // 次に開いたときに古い本文が残らないようにするため。
  function watchScoutSend() {
    document.addEventListener('click', function (e) {
      const t = e.target;
      let b = t && t.closest && t.closest('.mdl-scoutform__actions button');
      if (!b && isManage() && t && t.closest) { // v2.6 ドロワー内の「送信」
        const mb = t.closest('.MuiDrawer-paper button');
        if (mb && /送信/.test(mb.textContent || '') && getBodyField()) b = mb;
      }
      if (!b) return;
      const label = (b.textContent || '').trim();
      if (label.indexOf('キャンセル') >= 0) {
        SEND_CONFIRM_KEY = '';
        hideGuard();
        setTimeout(function () { clearOutput(); setStatus('', ''); }, 300);
        return;
      }
      if (label.indexOf('送信') < 0) return;

      // v2.4 ここから送信ガード
      const chk = preSendCheck();
      if (chk.block) {
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        SEND_CONFIRM_KEY = '';
        showGuard(chk.msg, '#c0392b');
        setStatus(chk.msg, 'red');
        return;
      }
      const jb2 = getJobButton();
      const key = (lastSeenHead || '') + '|' + (jb2 ? btnText(jb2) : '');
      if (SEND_CONFIRM_KEY !== key) {
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        SEND_CONFIRM_KEY = key;
        showGuard('⚠ 送信内容の確認\n' + chk.info + '\n\nこの内容でよければ、もう一度「送信」を押してください。', '#b26a00');
        return;
      }
      SEND_CONFIRM_KEY = '';
      hideGuard();
      INSERTED = null; // v2.6 送信したので、挿入の記録も消す
      setTimeout(function () { clearOutput(); setStatus('', ''); }, 300);
    }, true);
  }

  // ============================================================
  // v2.6 アプローチ管理（/client/managements/users）への対応
  // ------------------------------------------------------------
  // ・この画面のスカウト欄は、右側に固定表示される MUI のドロワー内にある。
  //   本文欄は placeholder「メッセージを入力」、求人・テンプレートは MUI の Select。
  //   一覧表の各行にも「コメント」欄（placeholder なし）があるため、本文欄は必ず
  //   ドロワー内の「メッセージを入力」だけを対象にする。
  // ・種別が「会いたい」のときは何もしない（種別が「スカウト」のときだけ動く）。
  // ・いま入っている本文が「どの候補者向けか」を、入力欄の下に常に表示する。
  // ============================================================
  const AUTO_GEN_KEY = 'green_auto_gen'; // v2.6 入力欄が開いたら自動で生成するか

  let INSERTED = null;        // 入力欄へ挿入した本文 { key, label, body, at }
  let GENERATED_FOR = null;   // 最後に生成した候補者 { key, label, at }
  let GENERATING = false;
  let PENDING_REGEN = false;
  let lastAutoGenKey = '';

  function isAutoGenOn() {
    try { return GM_getValue(AUTO_GEN_KEY, true) !== false; } catch (e) { return true; }
  }

  function isManage() { return /\/client\/managements\//.test(location.pathname); }

  // 固定表示（position:fixed）の要素は offsetParent が null になるため、client rects で見る
  function isShown(el) {
    if (!el || !el.getClientRects().length) return false;
    const st = window.getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none';
  }

  function manageDrawer() {
    const ps = Array.from(document.querySelectorAll('.MuiDrawer-paper'))
      .filter(e => isShown(e) && (e.innerText || '').length > 200);
    return ps[0] || null;
  }
  function manageSelects() {
    const d = manageDrawer();
    if (!d) return [];
    return Array.from(d.querySelectorAll('.MuiSelect-select')).filter(isShown);
  }
  function isManageScoutMode() {
    const d = manageDrawer();
    if (!d) return false;
    if (Array.from(d.querySelectorAll('input')).some(i => i.value === 'SCOUT')) return true;
    const s = manageSelects()[0];
    return !!s && (s.textContent || '').trim() === 'スカウト';
  }
  function manageTextarea() {
    const d = manageDrawer();
    if (!d) return null;
    return Array.from(d.querySelectorAll('textarea'))
      .filter(t => isShown(t) && /メッセージを入力/.test(t.placeholder || ''))[0] || null;
  }
  // スカウトのとき、Select は「種別・テンプレート・求人」の順に並ぶ
  function manageTemplateSelect() {
    if (!isManageScoutMode()) return null;
    const s = manageSelects();
    return s.length >= 3 ? s[1] : null;
  }
  function manageJobSelect() {
    if (!isManageScoutMode()) return null;
    const s = manageSelects();
    return s.length >= 3 ? s[2] : null;
  }

  function isJobPh(t) { return !t || t === JOB_PLACEHOLDER || t === '求人を選択してください'; }
  function isTplPh(t) { return !t || t === TPL_PLACEHOLDER || t === 'テンプレートを選択してください'; }

  // MUI の Select を開いて、語に一致する項目を選ぶ。戻り値は pickJobOffer と同じ。
  async function managePick(kind, label, force) {
    const sel = kind === 'job' ? manageJobSelect() : manageTemplateSelect();
    if (!sel) return 'nobutton';
    const kws = (kind === 'job' ? JOB_OFFER_MATCH : TEMPLATE_MATCH)[label];
    if (!kws) return 'nokeyword';
    const cur = btnText(sel);
    if (kws.some(k => cur.indexOf(k) >= 0)) return 'already';
    const isPh = kind === 'job' ? isJobPh : isTplPh;
    if (!force && cur && !isPh(cur)) return 'keep';

    sel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    let lb = null;
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 100));
      lb = document.querySelector('[role="listbox"]');
      if (lb && lb.querySelectorAll('li').length) break;
      lb = null;
    }
    if (!lb) return 'nomenu';
    const hit = Array.from(lb.querySelectorAll('li')).find(li =>
      li.getAttribute('data-value') && kws.some(k => (li.textContent || '').indexOf(k) >= 0));
    if (!hit) {
      lb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
      return 'nomatch';
    }
    hit.click();
    await new Promise(r => setTimeout(r, 500));
    return 'ok';
  }

  // ---- 候補者の識別 ----
  function hashStr(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }
  // 画面上部の「27歳 ＊＊＊＊ 東京都在住 A01703982」から、ID・年齢・都道府県を読む
  function candInfo() {
    const d = isManage() ? manageDrawer() : getDrawerEl();
    if (!d) return { id: '', label: '' };
    const t = (d.innerText || '').slice(0, 800).replace(/\s+/g, ' ');
    const id = (t.match(/A\d{6,}/) || [''])[0];
    if (!id) return { id: '', label: '' };
    const age = (t.match(/(\d{2})歳/) || [])[1] || '';
    const pref = (t.match(/([^\s＊*]{2,4}[都道府県])在住/) || [])[1] || '';
    return { id, label: id + (age ? '（' + age + '歳' + (pref ? '・' + pref : '') + '）' : '') };
  }
  function candKey() {
    const ci = candInfo();
    if (ci.id) return ci.id;
    return lastSeenHead ? 'h' + hashStr(lastSeenHead) : '';
  }
  function candLabelNow() {
    const ci = candInfo();
    if (ci.label) return ci.label;
    return candKey() ? '候補者（ID不明）' : '（取得できていません）';
  }
  function fmtTime(d) {
    const p = n => (n < 10 ? '0' : '') + n;
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }

  // ---- 入力欄を空にする（前の候補者向けの文面が残ったときだけ使う）----
  function clearField(el) {
    try {
      el.focus();
      el.select();
      if (document.execCommand('delete') && !el.value) return true;
    } catch (e) {}
    try {
      if (el._valueTracker) el._valueTracker.setValue('x');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(el, '');
      el.dispatchEvent(new InputEvent('input', { bubbles: true }));
      return !el.value;
    } catch (e) {}
    return false;
  }

  // 挿入した本文を記録する（Green側で改行などが整えられることがあるので、実際の値を覚える）
  function markInserted(el, body) {
    const key = candKey();
    const label = candLabelNow();
    setTimeout(() => {
      INSERTED = { key: key, label: label, body: el.value || body, at: new Date() };
      paintProvenance();
      paintTarget();
    }, 80);
  }

  // ---- 「この本文は誰向けか」の表示 ----
  function paintProvenance() {
    const el = getBodyField();
    let b = document.getElementById('gsg-prov');
    if (!el) { if (b) b.style.display = 'none'; return; }
    if (!b) {
      b = document.createElement('div');
      b.id = 'gsg-prov';
      b.style.cssText = 'position:fixed;z-index:2147483100;padding:5px 10px;border-radius:6px;'
        + 'font-size:12px;font-weight:bold;line-height:1.4;color:#fff;pointer-events:none;'
        + 'box-shadow:0 2px 8px rgba(0,0,0,.2)';
      document.body.appendChild(b);
    }
    const cur = candKey();
    const curLabel = candLabelNow();
    let v = el.value || '';

    // 前の候補者向けに挿入した文面が、そのまま残っていたら空にする
    if (INSERTED && cur && INSERTED.key !== cur && v && v === INSERTED.body) {
      if (clearField(el)) {
        showGuard('ℹ 前の候補者（' + INSERTED.label + '）向けの文面が残っていたため、入力欄を空にしました。', '#2f6fa8');
        INSERTED = null;
        v = el.value || '';
      }
    }

    let msg, color;
    if (!v.trim()) {
      msg = '📝 入力欄は空です｜いま開いている候補者：' + curLabel;
      color = '#5d6a76';
    } else if (INSERTED && v === INSERTED.body) {
      if (!cur || INSERTED.key === cur) {
        msg = '✅ ' + INSERTED.label + ' 向けに挿入済み（' + fmtTime(INSERTED.at) + '）';
        color = '#00a381';
      } else {
        msg = '⚠ この文面は前の候補者（' + INSERTED.label + '）向けです｜いまは ' + curLabel;
        color = '#c0392b';
      }
    } else if (INSERTED && INSERTED.key === cur) {
      msg = '✏ ' + INSERTED.label + ' 向けに挿入したあと、内容が編集されています';
      color = '#b26a00';
    } else if (INSERTED && INSERTED.key !== cur) {
      msg = '⚠ 前の候補者（' + INSERTED.label + '）向けの文面を編集したものが残っている可能性があります';
      color = '#c0392b';
    } else {
      msg = '📝 このスクリプトで挿入した文面ではありません（テンプレート／手入力）｜' + curLabel;
      color = '#5d6a76';
    }
    const r = el.getBoundingClientRect();
    b.textContent = msg;
    b.style.background = color;
    b.style.display = '';
    b.style.maxWidth = Math.max(220, r.width - 130) + 'px';
    b.style.left = Math.round(r.left + 6) + 'px';
    b.style.top = Math.round(Math.min(window.innerHeight - 44, r.bottom + 6)) + 'px';
  }

  // パネル上部の「対象候補者」表示
  function paintTarget() {
    const el = document.getElementById('gsg-target');
    if (!el) return;
    const cur = candKey();
    if (!cur) {
      el.textContent = '👤 候補者：画面から取得できていません';
      el.style.background = '#f3f5f7';
      el.style.color = '#555';
      return;
    }
    let t = '👤 いま開いている候補者：' + candLabelNow();
    let bg = '#eef7f4', fg = '#0b6b55';
    if (GENERATED_FOR) {
      if (GENERATED_FOR.key === cur) {
        t += '\n📝 生成済み：この候補者向け（' + fmtTime(GENERATED_FOR.at) + '）';
      } else {
        t += '\n⚠ 生成済みの本文は前の候補者（' + GENERATED_FOR.label + '）向けです';
        bg = '#fdecea'; fg = '#a12a1f';
      }
    } else {
      t += '\n📝 まだ生成していません';
    }
    el.textContent = t;
    el.style.background = bg;
    el.style.color = fg;
  }

  // React（MUI）管理の入力欄への値設定
  function setReactValue(el, value) {
    if (!el) return false;
    try {
      el.focus();
      el.select();
      if (document.execCommand('insertText', false, value)) {
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
    } catch (e) {}
    try {
      if (el._valueTracker) el._valueTracker.setValue('');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(el, value);
      el.dispatchEvent(new InputEvent('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch (e) {}
    return false;
  }

  function copyText(t) {
    try { GM_setClipboard(t); return true; } catch (e) { return false; }
  }

  // ============================================================
  // パネルUI
  // ============================================================
  function setStatus(msg, color) {
    const el = document.getElementById('gsg-status');
    if (el) { el.textContent = msg; el.style.color = color || '#555'; }
    try { updateOpenUi(msg, color); } catch (e) {}
  }

  // v2.7 パネルが隠れている・畳んである間も、生成の進み具合が分かるようにする。
  // ✉ボタンの見た目（⏳ 生成中／✅ 完了／⚠ 失敗）と、画面の端の小さな表示で知らせる。
  // パネルが開いていてステータス欄が見えているときは、従来どおりステータス欄だけを使う。
  let OPENUI_T = null;
  function updateOpenUi(msg, color) {
    const b = document.getElementById('gsg-open');
    if (!b) return;
    const st = document.getElementById('gsg-status');
    const p  = document.getElementById('gsg-panel');
    const statusVisible = !!(p && p.style.display !== 'none' && st && st.offsetParent !== null);
    let t = document.getElementById('gsg-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'gsg-toast';
      t.style.cssText = 'position:fixed;bottom:68px;max-width:280px;padding:8px 12px;border-radius:8px;font-size:13px;'
        + 'font-weight:bold;color:#fff;box-shadow:0 4px 12px rgba(0,0,0,.25);z-index:2147483000;display:none;'
        + 'white-space:pre-wrap;line-height:1.4;pointer-events:none';
      document.body.appendChild(t);
    }
    clearTimeout(OPENUI_T);
    const text = String(msg || '').trim();
    const busy = /^⏳/.test(text);
    const bad  = color === 'red' || /^(⚠|🚫)/.test(text);
    const ok   = color === 'green' && /^(✅|\[)/.test(text) || /^［.*✅/.test(text);
    // ✉ボタン
    if (!text) { b.textContent = '✉'; b.style.background = '#00a381'; }
    else if (busy) { b.textContent = '⏳'; b.style.background = '#005bac'; }
    else if (bad)  { b.textContent = '⚠'; b.style.background = '#c0392b'; }
    else if (ok)   { b.textContent = '✅'; b.style.background = '#2e7d32'; }
    if (ok || bad) OPENUI_T = setTimeout(() => { b.textContent = '✉'; b.style.background = '#00a381'; t.style.display = 'none'; }, bad ? 12000 : 8000);
    // 画面端の表示（ステータス欄が見えているときは出さない）
    if (!text || statusVisible) { t.style.display = 'none'; return; }
    const rightSide = b.style.right && b.style.right !== 'auto';
    t.style.right = rightSide ? '16px' : 'auto';
    t.style.left  = rightSide ? 'auto' : '16px';
    t.style.background = bad ? '#c0392b' : (ok ? '#2e7d32' : (color === '#b26a00' || color === 'orange' ? '#b26a00' : '#005bac'));
    t.textContent = text.length > 90 ? text.slice(0, 90) + '…' : text;
    t.style.display = '';
  }

  let SELECTED_KEY = '';

  function getClient() {
    if (!SELECTED_KEY) return null;
    return CLIENTS[SELECTED_KEY] || null;
  }

  // 対象会社（iSTC）の行だけを返す
  function visibleKeys() {
    return Object.keys(CLIENTS).filter(k =>
      COMPANY_HINTS.some(h => (CLIENTS[k].company || '').includes(h)));
  }

  function selectClient(key) {
    SELECTED_KEY = key;
    try { GM_setValue(LAST_CLIENT_KEY, key); } catch (e) {}
    paintClientButtons();
    // 選んだ職種が変わったら、前の職種の本文が残らないようにプレビューを作り直す
    const ins = document.getElementById('gsg-insertion');
    const op  = document.getElementById('gsg-opening');
    if (ins && op && (ins.value || op.value)) {
      document.getElementById('gsg-body').value = composeBody(ins.value, op.value, LAST_AREA);
    }
    const c = getClient();
    if (c) setStatus('▶ ' + c.label, '#005bac');
    // v2.0 職種を選んだら、Green側の「スカウトする求人」「テンプレート」も同じ職種に合わせる
    syncScoutForm(true);
  }

  // v2.4 Green側の求人に合わせてパネルの職種を切り替える。
  // selectClient と違い、Green側のプルダウンには書き戻さない（堂々巡りを避けるため）。
  function setClientByLabel(label) {
    if (!label) return false;
    const keys = visibleKeys();
    for (const k of keys) {
      const jt = (CLIENTS[k].label || '').split('／')[1] || '';
      if (shortLabel(jt) === label) {
        if (SELECTED_KEY === k) return false;
        SELECTED_KEY = k;
        try { GM_setValue(LAST_CLIENT_KEY, k); } catch (e) {}
        paintClientButtons();
        return true;
      }
    }
    return false;
  }

  function paintClientButtons() {
    document.querySelectorAll('#gsg-clients button').forEach(b => {
      const on = b.dataset.key === SELECTED_KEY;
      b.style.background   = on ? '#00a381' : '#fff';
      b.style.color        = on ? '#fff' : '#333';
      b.style.borderColor  = on ? '#00a381' : '#c8d0d8';
      b.style.fontWeight   = on ? 'bold' : 'normal';
      b.textContent        = (on ? '✓ ' : '') + (b.dataset.short || b.textContent).replace(/^✓ /, '');
    });
    paintJobLabel(); // v2.5 いまの職種をバッジと✉ボタンに出す
  }

  // v2.5 いま選んでいる職種を、パネルのバッジと畳んだときの✉ボタンに表示する。
  // 職種ボタンを押し忘れていても、何の職種で作ろうとしているかが常に見える状態にする。
  function currentLabel() {
    const c = getClient();
    if (!c) return '';
    return shortLabel((c.label || '').split('／')[1] || '');
  }
  function labelColor(label) {
    if (label === '営業') return '#00a381';
    if (label === 'エンジニア') return '#2f6fa8';
    if (label === 'CS') return '#b26a00';
    return '#5d6a76';
  }
  function paintJobLabel() {
    const label = currentLabel();
    const badge = document.getElementById('gsg-badge');
    if (badge) {
      badge.textContent = label || '職種未選択';
      badge.style.background = label ? labelColor(label) : '#e8eef3';
      badge.style.color = label ? '#fff' : '#666';
    }
    const btn = document.getElementById('gsg-open');
    if (btn) {
      btn.textContent = label ? label.slice(0, 4) : '✉';
      btn.style.background = label ? labelColor(label) : '#00a381';
      btn.style.fontSize = label ? '12px' : '18px';
      btn.title = (label ? '職種：' + label + '／' : '') + 'クリックで生成まで進みます';
    }
  }

  function refreshClientButtons() {
    const wrap = document.getElementById('gsg-clients');
    if (!wrap) return;
    const keys = visibleKeys();
    wrap.innerHTML = '';
    if (!keys.length) {
      wrap.innerHTML = '<span style="color:#c00">対象クライアントの行が見つかりません（テンプレート未取得の可能性）</span>';
      SELECTED_KEY = '';
      return;
    }
    keys.forEach(k => {
      const b = document.createElement('button');
      b.dataset.key = k;
      b.dataset.short = shortLabel((CLIENTS[k].label || '').split('／')[1] || '');
      b.textContent = b.dataset.short;
      b.title = CLIENTS[k].label;
      b.style.cssText = 'flex:1;padding:10px 4px;border:1px solid #c8d0d8;border-radius:6px;cursor:pointer;font-size:15px';
      b.onclick = () => selectClient(k);
      wrap.appendChild(b);
    });
    if (!keys.includes(SELECTED_KEY)) {
      let pick = '';
      try {
        const last = GM_getValue(LAST_CLIENT_KEY, '');
        if (last && keys.includes(last)) pick = last;
      } catch (e) {}
      SELECTED_KEY = pick || keys[0];
    }
    paintClientButtons();
  }

  function createPanel() {
    if (document.getElementById('gsg-panel')) return;
    const p = document.createElement('div');
    p.id = 'gsg-panel';
    p.style.cssText = [
      'position:fixed', 'width:420px', 'max-height:82vh', 'overflow:auto',
      'background:#fff', 'border:1px solid #d0d7de', 'border-radius:10px', 'box-shadow:0 6px 24px rgba(0,0,0,.18)',
      'z-index:2147483000', 'font-size:13px', 'color:#222', 'display:none', 'padding:12px'
    ].join(';');
    p.innerHTML = [
      '<div id="gsg-head" style="display:flex;align-items:center;justify-content:space-between;cursor:move;margin-bottom:8px">',
      '  <b style="font-size:13px">✉ Green スカウト文章生成 v' + SCRIPT_VERSION
        + ' <span id="gsg-badge" style="display:inline-block;margin-left:6px;padding:2px 10px;border-radius:12px;'
        + 'background:#e8eef3;color:#333;font-size:13px;font-weight:bold;vertical-align:middle">職種未選択</span></b>',
      '  <span><button id="gsg-min" style="margin-right:6px" title="畳む／広げる">―</button>',
      '  <button id="gsg-reload" style="margin-right:6px">🔄 再取得</button>',
      '  <button id="gsg-close">×</button></span>',
      '</div>',
      '<div id="gsg-clients" style="display:flex;gap:6px;margin-bottom:8px"></div>',
      '<div id="gsg-target" style="margin-bottom:8px;padding:6px 8px;border-radius:6px;background:#f3f5f7;color:#555;font-size:12px;font-weight:bold;white-space:pre-wrap">👤 候補者：画面から取得できていません</div>',
      '<div style="display:flex;gap:6px;margin-bottom:6px">',
      '  <button id="gsg-fetch" style="flex:1">📄 画面から候補者情報を取得</button>',
      '</div>',
      '<textarea id="gsg-resume" placeholder="候補者情報（自動取得されます）" style="width:100%;height:90px;box-sizing:border-box"></textarea>',
      '<div style="display:flex;gap:6px;margin:6px 0">',
      '  <button id="gsg-gen" style="flex:1;padding:6px;font-weight:bold">✨ 本文を生成</button>',
      '</div>',
      '<label style="display:block;margin-bottom:2px;font-size:12px;color:#555">',
      '  <input type="checkbox" id="gsg-autoopen" style="vertical-align:middle"> スカウト入力欄が開いたらパネルも自動で開く',
      '</label>',
      '<label style="display:block;margin-bottom:2px;font-size:12px;color:#555">',
      '  <input type="checkbox" id="gsg-autogen" style="vertical-align:middle"> アプローチ管理：スカウト入力欄が開いたら自動で生成する',
      '</label>',
      '<label style="display:block;margin-bottom:6px;font-size:12px;color:#555">',
      '  <input type="checkbox" id="gsg-autoins" style="vertical-align:middle"> 生成できたら自動でスカウト本文欄へ挿入する',
      '</label>',
      '<label style="display:block;margin-bottom:6px;font-size:12px;color:#555">',
      '  <input type="checkbox" id="gsg-syncform" style="vertical-align:middle"> 職種に合わせて「スカウトする求人」「テンプレート」も切り替える',
      '</label>',
      '<div id="gsg-status" style="min-height:18px;margin-bottom:6px;white-space:pre-wrap"></div>',
      '<div id="gsg-out-wrap" style="display:none">',
      '  <div style="margin:4px 0 2px">冒頭：目に留まった理由 <span id="gsg-len-op" style="color:#888"></span></div>',
      '  <textarea id="gsg-opening" style="width:100%;height:60px;box-sizing:border-box"></textarea>',
      '  <div style="margin:6px 0 2px">経験接続：ご経験を活かせるポイント <span id="gsg-len" style="color:#888"></span></div>',
      '  <textarea id="gsg-insertion" style="width:100%;height:90px;box-sizing:border-box"></textarea>',
      '  <div style="margin:6px 0 2px">本文（全文プレビュー）</div>',
      '  <textarea id="gsg-body" style="width:100%;height:140px;box-sizing:border-box"></textarea>',
      '  <div style="display:flex;gap:6px;margin-top:6px">',
      '    <button id="gsg-insert" style="flex:2;padding:6px;font-weight:bold">📋 本文を入力欄へ挿入</button>',
      '    <button id="gsg-copy" style="flex:1">コピー</button>',
      '    <button id="gsg-regen" style="flex:1">🔄 再生成</button>',
      '  </div>',
      '</div>',
      '<div id="gsg-wish-wrap" style="display:none;margin-top:8px;border-top:1px solid #e3e8ec;padding-top:8px">',
      '  <div style="margin:0 0 2px">希望条件への回答 <span id="gsg-wish-len" style="color:#888"></span></div>',
      '  <textarea id="gsg-wish" style="width:100%;height:80px;box-sizing:border-box"></textarea>',
      '  <div style="display:flex;gap:6px;margin-top:6px">',
      '    <button id="gsg-wish-copy" style="flex:1">希望条件の回答をコピー</button>',
      '  </div>',
      '</div>',
      '<div id="gsg-wish-ng" style="display:none;margin-top:8px;color:#b26a00;white-space:pre-wrap"></div>'
    ].join('');
    document.body.appendChild(p);
    applyDefaultPos(p);

    const btn = document.createElement('button');
    btn.id = 'gsg-open';
    btn.textContent = '✉';
    btn.title = 'Green スカウト文章生成 v' + SCRIPT_VERSION;
    btn.style.cssText = [
      'position:fixed', 'width:44px', 'height:44px', 'border-radius:22px',
      'background:#00a381', 'color:#fff', 'border:none', 'font-size:18px', 'cursor:pointer',
      'box-shadow:0 4px 12px rgba(0,0,0,.25)', 'z-index:2147483000'
    ].join(';');
    document.body.appendChild(btn);
    btn.style.display = 'none'; // v1.9 スカウト入力欄が開くまで出さない
    btn.style.bottom = '16px';
    btn.style.top = 'auto';
    if (isSearchScreen()) { btn.style.right = '16px'; btn.style.left = 'auto'; }
    else { btn.style.left = '16px'; btn.style.right = 'auto'; }

    btn.title = 'クリックで生成まで進みます';
    btn.onclick = () => { expandAndGenerate(); };
    document.getElementById('gsg-close').onclick = () => {
      panelClosedByUser = true; // v1.7 手で閉じたら、同じ候補者では開き直さない
      p.style.display = 'none';
      btn.style.display = '';
    };
    document.getElementById('gsg-fetch').onclick  = () => autoFetchResume(true);
    document.getElementById('gsg-gen').onclick    = () => runGenerate();
    document.getElementById('gsg-regen').onclick  = () => runGenerate();
    document.getElementById('gsg-insert').onclick = () => insertBody();
    document.getElementById('gsg-wish-copy').onclick = () => {
      copyText(document.getElementById('gsg-wish').value || '');
      setStatus('📋 希望条件への回答をコピーしました', 'green');
    };
    document.getElementById('gsg-copy').onclick   = () => {
      copyText(document.getElementById('gsg-body').value || '');
      setStatus('📋 本文をコピーしました', 'green');
    };
    document.getElementById('gsg-reload').onclick = async () => {
      try { GM_setValue(CACHE_KEY, null); } catch (e) {}
      setStatus('📥 テンプレート再取得中…', '#888');
      const r = await loadTemplates();
      refreshClientButtons();
      if (r.startsWith('error')) {
        setStatus('⚠ 取得失敗：' + r.slice(6), 'red');
        return;
      }
      // v1.4 再取得のあと、そのまま候補者情報の取得と本文生成まで進める
      setStatus('✅ 再取得しました。続けて生成します…', 'green');
      autoFetchResume();
      setTimeout(() => runGenerate(), 300);
    };
    const rebuild = () => {
      const ins = document.getElementById('gsg-insertion').value;
      const op  = document.getElementById('gsg-opening').value;
      document.getElementById('gsg-len').textContent    = ins.length + '文字';
      document.getElementById('gsg-len-op').textContent = op.length + '文字';
      document.getElementById('gsg-body').value = composeBody(ins, op, LAST_AREA);
    };
    document.getElementById('gsg-insertion').addEventListener('input', rebuild);
    document.getElementById('gsg-opening').addEventListener('input', rebuild);

    const auto = document.getElementById('gsg-autoins');
    auto.checked = isAutoInsertOn();
    auto.onchange = () => { try { GM_setValue(AUTO_INSERT_KEY, auto.checked); } catch (e) {} };

    document.getElementById('gsg-min').onclick = () => {
      // v2.1 畳んだ状態から押したときは、広げると同時に生成まで進める
      if (isMinimized()) expandAndGenerate();
      else applyMinimized(true);
    };
    applyMinimized(isMinimized());

    const autoGen = document.getElementById('gsg-autogen');
    autoGen.checked = isAutoGenOn();
    autoGen.onchange = () => { try { GM_setValue(AUTO_GEN_KEY, autoGen.checked); } catch (e) {} };

    const autoOpen = document.getElementById('gsg-autoopen');
    autoOpen.checked = isAutoOpenOn();
    autoOpen.onchange = () => { try { GM_setValue(AUTO_OPEN_KEY, autoOpen.checked); } catch (e) {} };

    const syncForm = document.getElementById('gsg-syncform');
    syncForm.checked = isSyncFormOn();
    syncForm.onchange = () => {
      try { GM_setValue(SYNC_FORM_KEY, syncForm.checked); } catch (e) {}
      if (syncForm.checked) syncScoutForm(true);
    };

    makeDraggable(p, document.getElementById('gsg-head'));
  }

  function makeDraggable(el, handle) {
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      dragging = true;
      const r = el.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      el.style.left = (ox + e.clientX - sx) + 'px';
      el.style.top  = (oy + e.clientY - sy) + 'px';
      el.style.right = 'auto'; el.style.bottom = 'auto';
    });
    document.addEventListener('mouseup', () => {
      if (dragging) {
        clampPanel(el); // v2.1 画面外へ置けないようにする
        const r = el.getBoundingClientRect();
        savePos(r.left, window.innerHeight - r.bottom); // v2.1 下端基準で覚えておく
      }
      dragging = false;
    });
  }

  // v2.4 画面の中央上に出す警告。パネルを畳んでいても必ず目に入るようにする。
  function showGuard(msg, color) {
    let g = document.getElementById('gsg-guard');
    if (!g) {
      g = document.createElement('div');
      g.id = 'gsg-guard';
      g.style.cssText = [
        'position:fixed', 'top:16px', 'left:50%', 'transform:translateX(-50%)',
        'max-width:560px', 'padding:14px 18px', 'border-radius:10px',
        'box-shadow:0 6px 24px rgba(0,0,0,.25)', 'z-index:2147483600',
        'font-size:14px', 'line-height:1.7', 'white-space:pre-wrap', 'color:#fff'
      ].join(';');
      document.body.appendChild(g);
    }
    g.style.background = color || '#c0392b';
    g.textContent = msg;
    g.style.display = '';
    clearTimeout(g._t);
    g._t = setTimeout(() => { g.style.display = 'none'; }, 15000);
  }
  function hideGuard() {
    const g = document.getElementById('gsg-guard');
    if (g) g.style.display = 'none';
  }

  // v2.3 希望条件への回答を出す。GASが不可と判定した場合は文章を出さず、理由だけを出す。
  function renderWish(data) {
    const wrap = document.getElementById('gsg-wish-wrap');
    const ng   = document.getElementById('gsg-wish-ng');
    if (!wrap || !ng) return;
    const reply = ((data && data.wishReply) || '').trim();
    if (data && data.wishOk === true && reply) {
      document.getElementById('gsg-wish').value = reply;
      document.getElementById('gsg-wish-len').textContent = reply.length + '文字';
      wrap.style.display = '';
      ng.style.display = 'none';
      return;
    }
    wrap.style.display = 'none';
    if (!LAST_WISH) { ng.style.display = 'none'; return; }
    const note = ((data && data.wishNote) || '').trim();
    ng.textContent = '🚫 希望条件への回答は作成しませんでした'
      + (note ? '：' + note : '')
      + '\n（求人原稿の記載だけでは答えられない条件です。この欄は手動でご記入ください）';
    ng.style.display = '';
  }

  // ============================================================
  // 動作
  // ============================================================
  function autoFetchResume(manual) {
    const t = fetchResumeFromPage();
    const el = document.getElementById('gsg-resume');
    if (!el) return '';
    if (t && t.length >= 50) {
      el.value = t;
      if (manual) setStatus('✅ 候補者情報を取得しました（' + t.length + '文字）', 'green');
      return t;
    }
    if (manual) setStatus('⚠ 候補者情報を取得できませんでした。候補者の詳細（右側）を開いた状態でもう一度お試しください', 'orange');
    return '';
  }

  // v2.6 生成の二重起動を防ぐ。生成中に候補者が切り替わった場合は、終わってから作り直す。
  async function runGenerate() {
    if (GENERATING) { PENDING_REGEN = true; return; }
    GENERATING = true;
    try { await runGenerateInner(); }
    finally {
      GENERATING = false;
      if (PENDING_REGEN) {
        PENDING_REGEN = false;
        setTimeout(() => { autoFetchResume(); runGenerate(); }, 200);
      }
    }
  }

  async function runGenerateInner() {
    const client = getClient();
    if (!client) { setStatus('⚠ クライアントを選んでください', 'red'); return; }
    if (!templatesReady) { setStatus('⏳ テンプレート読み込み中です', 'orange'); return; }

    let resume = (document.getElementById('gsg-resume').value || '').trim();
    if (resume.length < 50) resume = autoFetchResume(true);
    if (!resume || resume.length < 50) { setStatus('⚠ 候補者情報が取得できていません', 'red'); return; }

    // v2.4 Green側で「スカウトする求人」が選ばれていれば、そちらを正として職種を合わせる。
    // 職種ボタンの押し忘れで、別職種のテンプレートで生成してしまうのを防ぐ。
    const jbNow = getJobButton();
    const greenLabelNow = jbNow ? labelFromJobName(btnText(jbNow)) : '';
    if (greenLabelNow && setClientByLabel(greenLabelNow)) {
      setStatus('ℹ Greenで選ばれている求人に合わせて、職種を「' + greenLabelNow + '」にしました', '#005bac');
      showGuard('ℹ 職種を「' + greenLabelNow + '」に合わせました（Greenで選ばれている求人に合わせています）', '#2f6fa8');
    }
    LAST_WISH = fetchWishFromPage(); // v2.3 希望条件も一緒に送る
    const genKey = candKey(); // v2.6 生成を始めた時点の候補者
    const genLabel = candLabelNow();
    setStatus('⏳ 生成中…（' + genLabel + '）', '#005bac');
    try {
      dupRemoved = false;
      const data = await generateViaGAS_(SELECTED_KEY, resume);
      if (genKey && candKey() !== genKey) { // v2.6 生成中に別の候補者へ切り替わった
        setStatus('ℹ 生成中に候補者が切り替わったため、' + genLabel + ' 向けの結果は破棄しました', '#005bac');
        PENDING_REGEN = true;
        return;
      }
      const ins = cleanInsertion(data.insertion);
      const op  = cleanInsertion(data.reason);
      LAST_AREA = data.area || '';
      document.getElementById('gsg-out-wrap').style.display = '';
      document.getElementById('gsg-opening').value = op;
      document.getElementById('gsg-insertion').value = ins;
      document.getElementById('gsg-len-op').textContent = op.length + '文字';
      document.getElementById('gsg-len').textContent    = ins.length + '文字';
      document.getElementById('gsg-body').value = composeBody(ins, op, LAST_AREA);
      renderWish(data); // v2.3 希望条件への回答
      GENERATED_LABEL = shortLabel(((getClient() || {}).label || '').split('／')[1] || ''); // v2.4
      lastResumeHash = resume.slice(0, 200);
      GENERATED_FOR = { key: genKey, label: genLabel, at: new Date() }; // v2.6
      paintTarget();
      // v1.5 重複はすでに自動で取り除いているので、警告ではなく実施済みの通知にする
      const notes = [];
      if (dupRemoved) notes.push('冒頭の重複を自動で取り除きました');
      if (/あなた|貴殿/.test(ins + op)) notes.push('⚠「あなた」等の二人称が含まれています。手直しをおすすめします');
      setStatus('［' + (currentLabel() || '職種未選択') + '］' + (notes.length
        ? '✅ 生成しました（' + notes.join(' ／ ') + '）'
        : '✅ 生成しました。内容を確認して挿入してください'),
        /あなた|貴殿/.test(ins + op) ? '#b26a00' : 'green');
      // v1.6 入力欄まで移動し、自動挿入がONなら続けて挿入する
      focusScoutForm(0, () => {
        if (isAutoInsertOn()) setTimeout(() => insertBody(true), 400);
      });
    } catch (e) {
      if (e.skipped) {
        setStatus('🚫 GASが生成を見送りました：' + e.message + '\n（判定を無視して生成する場合は、もう一度「✨ 本文を生成」を押してください）', '#b26a00');
        FORCE_IGNORE_FOREIGN = true;
        return;
      }
      setStatus('⚠ ' + e.message, 'red');
    }
  }

  // ============================================================
  // v2.0 Green側「スカウトする求人」「使用するテンプレート」の連動
  // ------------------------------------------------------------
  // ・求人の選択肢（div.custom-menu-item）はボタンを押したときに作られ、選び終わると消える。
  //   そのため「開く→項目が出るまで待つ→クリック」の順で操作する。
  //   各項目は data-job-offer-name に求人名を持つので、それで職種を判定する。
  // ・テンプレートは button#js-select-templateXXXX ＋ .mdl-menu__container の li。
  //   liは最初からDOMにあるが、閉じたままではクリックが効かないので必ず先にボタンを押す。
  // ・一括スカウト用の非表示フォーム（id末尾 -multiple-scout）を掴まないよう、
  //   必ず「画面に見えている」ものだけを対象にする。
  // ・テンプレートを当てるとGreenが本文欄を上書きするため、生成済みの本文があれば入れ直す。
  // ============================================================
  let formSyncBusy = false;

  function visibleScoutForm() {
    return Array.from(document.querySelectorAll('.mdl-scoutform')).filter(isVisible)[0] || null;
  }

  function btnText(btn) {
    return (btn.textContent || '').replace(/arrow_drop_down/g, '').trim();
  }

  function getJobButton() {
    if (isManage()) return manageJobSelect(); // v2.6
    const f = visibleScoutForm();
    const b = f && f.querySelector('button.custom-select-button');
    if (b && isVisible(b)) return b;
    return Array.from(document.querySelectorAll('button.custom-select-button')).filter(isVisible)[0] || null;
  }

  function getTemplateButton() {
    if (isManage()) return manageTemplateSelect(); // v2.6
    const f = visibleScoutForm();
    const b = f && f.querySelector('button[id^="js-select-template"]');
    if (b && isVisible(b)) return b;
    return Array.from(document.querySelectorAll('button[id^="js-select-template"]')).filter(isVisible)[0] || null;
  }

  // 戻り値: ok / already / keep / nobutton / nomenu / nomatch / nokeyword
  async function pickJobOffer(label, force) {
    if (isManage()) return managePick('job', label, force); // v2.6
    const btn = getJobButton();
    if (!btn) return 'nobutton';
    const kws = JOB_OFFER_MATCH[label];
    if (!kws) return 'nokeyword';
    const cur = btnText(btn);
    if (kws.some(k => cur.indexOf(k) >= 0)) return 'already';
    if (!force && cur && !isJobPh(cur)) return 'keep';

    const wrap = btn.parentElement;
    btn.click();
    let items = [];
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 100));
      items = Array.from(wrap.querySelectorAll('.custom-menu-item'))
        .filter(d => d.dataset && d.dataset.jobOfferName);
      if (items.length) break;
    }
    if (!items.length) return 'nomenu';
    const hit = items.find(d => kws.some(k => d.dataset.jobOfferName.indexOf(k) >= 0));
    if (!hit) { btn.click(); return 'nomatch'; } // 見つからなければ開いたまま残さない
    hit.click();
    return 'ok';
  }

  async function pickTemplate(label, force) {
    if (isManage()) return managePick('template', label, force); // v2.6
    const btn = getTemplateButton();
    if (!btn) return 'nobutton';
    const kws = TEMPLATE_MATCH[label];
    if (!kws) return 'nokeyword';
    const cur = btnText(btn);
    if (kws.some(k => cur.indexOf(k) >= 0)) return 'already';
    if (!force && cur && !isTplPh(cur)) return 'keep';

    const cont = btn.parentElement.querySelector('.mdl-menu__container')
              || (btn.closest('.mdl-scoutform') || document).querySelector('.mdl-menu__container');
    if (!cont) return 'nomenu';
    btn.click();
    let items = [];
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 100));
      items = Array.from(cont.querySelectorAll('li'));
      if (items.length) break;
    }
    if (!items.length) return 'nomenu';
    const hit = items.find(li => kws.some(k => (li.textContent || '').indexOf(k) >= 0));
    if (!hit) { btn.click(); return 'nomatch'; }
    hit.click();
    await new Promise(r => setTimeout(r, 400));
    return 'ok';
  }

  function syncScoutForm(force) {
    if (!isSyncFormOn() || formSyncBusy) return;
    const c = getClient();
    if (!c) return;
    const label = shortLabel((c.label || '').split('／')[1] || '');
    formSyncBusy = true;
    (async () => {
      const rj = await pickJobOffer(label, force);
      const rt = await pickTemplate(label, force);
      // テンプレートを当てるとGreenが本文欄を上書きするため、生成済みの本文を入れ直す
      if (rt === 'ok') {
        const bodyEl = document.getElementById('gsg-body');
        if (bodyEl && (bodyEl.value || '').trim()) {
          await new Promise(r => setTimeout(r, 300));
          insertBody(true);
          return;
        }
      }
      const done = [];
      if (rj === 'ok') done.push('求人');
      if (rt === 'ok') done.push('テンプレート');
      if (done.length) {
        setStatus('✅ ' + done.join('と') + 'を「' + label + '」に切り替えました', 'green');
      } else if (rj === 'nomatch' || rt === 'nomatch') {
        setStatus('⚠ 「' + label + '」に対応する'
          + (rj === 'nomatch' ? '求人' : 'テンプレート')
          + 'が見当たりませんでした。手動で選んでください', '#b26a00');
      }
    })().catch(() => {}).then(() => { formSyncBusy = false; });
  }

  // 未選択のままスカウト欄が開いたら、選んでいる職種に合わせる
  function watchScoutForm() {
    setInterval(() => {
      if (!isSyncFormOn() || formSyncBusy) return;
      const jb = getJobButton();
      const tb = getTemplateButton();
      if (!jb && !tb) return;
      const needJob = jb && isJobPh(btnText(jb));
      const needTpl = tb && isTplPh(btnText(tb));
      if (!needJob && !needTpl) {
        // v2.4 求人が選ばれているときは、そちらを正としてパネルの職種を合わせる。
        const gl = jb ? labelFromJobName(btnText(jb)) : '';
        if (gl && setClientByLabel(gl)) {
          setStatus('ℹ 選ばれている求人に合わせて、職種を「' + gl + '」にしました', '#005bac');
          showGuard('ℹ 職種を「' + gl + '」に合わせました（Greenで選ばれている求人に合わせています）', '#2f6fa8');
          if (GENERATED_LABEL && GENERATED_LABEL !== gl) {
            clearOutput();
            showGuard('⚠ 求人が「' + gl + '」に変わったため、作成済みの本文を消しました。\n「✨ 本文を生成」で作り直してください。', '#b26a00');
          }
        }
        return;
      }
      syncScoutForm(false);
    }, 1200);
  }

  function insertBody(isAuto) {
    const body = (document.getElementById('gsg-body').value || '').trim();
    if (!body) { setStatus('⚠ 挿入する本文がありません', 'red'); return; }
    const leftover = [INSERTION_MARKER, OPENING_MARKER, AREA_MARKER].filter(m => body.indexOf(m) >= 0);
    if (leftover.length) {
      setStatus('🚫 本文に ' + leftover.join(' / ') + ' が残っています。挿入を中止しました', 'red');
      return;
    }
    const el = getBodyField();
    if (!el) { setStatus('⚠ Greenの入力欄が見つかりません。スカウト画面を開いた状態でお試しください', 'red'); return; }
    if (setReactValue(el, body)) {
      markInserted(el, body); // v2.6 誰向けに挿入したかを記録する
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.style.outline = '2px solid #00a381';
      setTimeout(() => { el.style.outline = ''; }, 1500);
      setStatus('［' + (currentLabel() || '職種未選択') + '］'
        + (isAuto ? '✅ 生成して入力欄へ挿入しました' : '✅ 入力欄へ挿入しました')
        + '。送信前に必ず内容をご確認ください', 'green');
    } else {
      copyText(body);
      setStatus('⚠ 自動挿入できなかったため、本文をクリップボードにコピーしました。貼り付けてください', '#b26a00');
    }
  }

  // v1.9 スカウトの入力欄が画面に出ているときだけ動く。
  // 求職者検索でリストを見ているあいだは、✉ボタンもパネルも出さない。
  // 「スカウトを送る」を押して入力欄が開いた時点で初めて出る。
  function watchCandidateChange() {
    setInterval(() => {
      const p = document.getElementById('gsg-panel');
      const b = document.getElementById('gsg-open');
      if (!p) return;

      const formOpen = !!getBodyField();
      if (!formOpen) {
        if (p.style.display !== 'none') p.style.display = 'none';
        if (b) b.style.display = 'none';
        lastSeenHead = '';
        lastAutoGenKey = ''; // v2.6 入力欄を閉じたら、次に開いたときにまた自動生成する
        panelClosedByUser = false;
        return;
      }

      // 入力欄が出ている間は、最低限✉ボタンは置いておく
      if (b && p.style.display === 'none') b.style.display = '';

      const t = fetchResumeFromPage();
      if (!t || t.length < 50) return;

      // v2.6 アプローチ管理：スカウト入力欄が開いたら、候補者ごとに一度だけ自動で生成する
      if (isManage() && isAutoGenOn() && templatesReady) {
        const gk = candKey();
        if (gk && lastAutoGenKey !== gk) {
          lastAutoGenKey = gk;
          setTimeout(() => { autoFetchResume(); runGenerate(); }, 300);
        }
      }

      const head = t.slice(0, 200);
      if (head === lastSeenHead) return;

      const isSwitch = lastSeenHead !== '';
      lastSeenHead = head;
      if (isSwitch) panelClosedByUser = false;

      const el = document.getElementById('gsg-resume');
      if (el) el.value = t;

      if (lastResumeHash && lastResumeHash !== head) {
        document.getElementById('gsg-out-wrap').style.display = 'none';
        document.getElementById('gsg-opening').value = '';
        document.getElementById('gsg-insertion').value = '';
        document.getElementById('gsg-body').value = '';
        const w1 = document.getElementById('gsg-wish-wrap');
        if (w1) w1.style.display = 'none';
        const w2 = document.getElementById('gsg-wish-ng');
        if (w2) w2.style.display = 'none';
        document.getElementById('gsg-wish').value = '';
        LAST_WISH = '';
        GENERATED_LABEL = '';
        SEND_CONFIRM_KEY = '';
        lastResumeHash = '';
        GENERATED_FOR = null; // v2.6
        setStatus('🔄 候補者が切り替わりました（' + candLabelNow() + '）。前の生成結果をクリアしました', '#005bac');
      }

      if (isAutoOpenOn() && !panelClosedByUser && p.style.display === 'none') openPanel();
    }, 1500);
  }

  async function init() {
    createPanel();
    refreshClientButtons();
    paintJobLabel();
    setStatus('📥 テンプレート読み込み中…', '#888');
    const r = await loadTemplates();
    templatesReady = true;
    refreshClientButtons();
    if (r.startsWith('error')) {
      setStatus('⚠ テンプレート取得失敗（' + r.slice(6) + '）。この状態では生成できません', 'red');
    } else {
      setStatus(r === 'cache' ? '✅ 読み込み完了（キャッシュ）' : '✅ スプレッドシートから読み込み完了', 'green');
      setTimeout(() => setStatus('', ''), 3000);
    }
    watchCandidateChange();
    watchScoutForm();
    watchScoutSend();
    setInterval(paintProvenance, 600); // v2.6 本文が誰向けかの表示
    setInterval(paintTarget, 800);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  setInterval(() => {
    if (!document.getElementById('gsg-panel') && document.body) { createPanel(); refreshClientButtons(); }
  }, 2000);

  // v2.1 ウィンドウの大きさが変わっても画面内に収めておく
  window.addEventListener('resize', () => { clampPanel(document.getElementById('gsg-panel')); });

})();

/* ===== 変更履歴 =====
 * v2.7 パネルを隠している・畳んでいる間も、✉ボタンの見た目（⏳生成中／✅完了／⚠失敗）と画面端の小さな表示で、
 *      生成が動いているかどうかが分かるようにした（生成の経過秒数も表示）。
 * v2.6 アプローチ管理（/client/managements/users）のスカウト欄に対応し、挿入元の候補者を見て分かるようにした。
 *      (1) この画面は右側の固定ドロワーにスカウト欄がある別UIのため、従来の判定では本文欄・求人・テンプレートを
 *      掴めなかった。本文欄はドロワー内の「メッセージを入力」、求人とテンプレートは MUI の Select として操作する。
 *      一覧表の各行にあるコメント欄を本文欄と取り違えないようにした。種別が「会いたい」のときは何もしない。
 *      固定表示の要素を「見えていない」と誤判定していた isVisible を直した。
 *      (2) 入力欄の下に「どの候補者向けの本文か」を常に表示（緑＝この候補者向けに挿入済み／赤＝前の候補者向け／
 *      橙＝挿入後に編集済み／灰＝空・手入力）。パネル上部にも、いま開いている候補者のID・年齢・都道府県と、
 *      生成済みの本文がその候補者向けかどうかを表示する。
 *      (3) 候補者が切り替わったとき、前の候補者向けに挿入した文面がそのまま残っていれば入力欄を空にする。
 *      前の候補者向けの本文が残ったまま「送信」を押した場合は、送信を止める。
 *      (4) スカウト入力欄が開いたら、候補者ごとに一度だけ自動で生成して挿入する（パネルのチェックで切替）。
 *      生成中に別の候補者へ切り替わった場合は、その結果を破棄して作り直す。生成の二重起動も防ぐ。
 * v2.5 いまどの職種で作ろうとしているかを、見て分かるようにした。
 *      (1) パネルの見出しに職種バッジを常時表示（営業＝緑／エンジニア＝青／CS＝橙）。
 *      (2) 畳んだときの丸ボタンにも職種名を出し、同じ色にした。
 *      (3) 職種ボタンを大きくし、選択中は先頭に✓を付けた。
 *      (4) Greenの求人に合わせて職種が自動で切り替わったときは、画面中央上にも通知を出す。
 *      (5) 生成・挿入時のメッセージの先頭に［営業］のように職種を出す。
 *      (6) 使わない「⚙ GAS URL」ボタンを削除（URLの設定値そのものは従来どおり保持）。
 * v2.4 職種ボタンの押し忘れによる誤送信対策。
 *      (1) Green側で「スカウトする求人」が選ばれている場合は、そちらを正としてパネルの職種を
 *      自動で合わせる（生成の直前と、1.2秒ごとの監視の両方）。求人が未選択のときだけ、従来どおり
 *      パネルの職種でGreen側を埋める。求人が変わって本文の職種と食い違った場合は、作成済みの
 *      本文を消して作り直しを促す。
 *      (2) Greenの「送信」を押したときに、求人・テンプレート・本文の職種を突き合わせる。
 *      食い違っていたら送信を止めて画面中央上に警告を出す。食い違いが無い場合も、候補者ごとに
 *      一度だけ送信内容（求人名・テンプレート名・本文の職種）を表示し、もう一度押すことを求める。
 *      キャンセルを押すと確認状態は解除される。
 * v2.3 レジュメパネルの「スカウト希望条件」（年収・仕事内容・備考）を切り出してGASへ送り、
 *      求人原稿と突き合わせた回答文をパネルに出すようにした（スカウト生成GAS_v15 と対で動く）。
 *      希望年収が求人原稿の上限を超える、希望職種が募集職種に無い、原稿に記載のない条件が
 *      含まれる場合は不可とし、文章を作らずに理由だけを表示する（手動で回答する運用）。
 *      Greenの回答欄の作りが未確認のため、自動挿入はせずコピーボタンのみとしている。
 * v2.2 (1) ✉ボタン／畳んだ状態の「□」を押して開いたときは、前の生成結果を消してから
 *      いつも作り直すようにした（v2.1では生成済みが残っていると作り直さなかった）。
 *      (2) Greenの「送信」「キャンセル」を押した時点で、前の候補者の生成結果を消すようにした。
 *      送信後に古い本文が残って次の候補者に混ざるのを防ぐため。
 * v2.1 (1) パネルの位置を「下端」基準に変えた。畳むと下へ縮み、広げると上へ伸びる。
 *      これまでは上端基準だったため、畳むと上へ寄り、下に置いてから広げると下が見切れて
 *      毎回ドラッグし直す必要があった。位置の記憶も下端基準（left/bottom）に変更したので、
 *      これまで保存されていた位置は一度だけ既定位置に戻る。
 *      あわせて、広げたときやウィンドウを変えたときに上下左右が画面外へ出ないよう収め直す。
 *      (2) 畳んだ状態の「□」ボタン、および✉ボタンを押すと、広げると同時に候補者情報の取得と
 *      本文生成まで自動で進むようにした。生成済みの本文が残っている場合は広げるだけにして、
 *      作り直しは従来どおり「🔄 再生成」で行う。
 * v2.0 パネルの職種ボタン（エンジニア／営業／CS）を押すと、Green側の「スカウトする求人」と
 *      「使用するテンプレート」も同じ職種のものへ自動で切り替わるようにした。
 *      スカウト入力欄が開いていて、どちらかが未選択（「〜を選んでください」のまま）なら、
 *      選んでいる職種に合わせて自動で選ぶ（1.2秒ごとに確認）。すでに手で選んでいる場合は
 *      上書きしない。職種ボタンを押し直したときだけ上書きする。
 *      テンプレートを当てるとGreenが本文欄を上書きするため、生成済みの本文があれば入れ直す。
 *      一括スカウト用の非表示フォーム（id末尾 -multiple-scout）は対象外にしている。
 *      判定は求人名・テンプレート名の語で行うため、名称を変えた場合は JOB_OFFER_MATCH と
 *      TEMPLATE_MATCH の語を見直す。パネルのチェックボックスでON/OFF（既定ON・設定保存）。
 *      ※ v1.8で一度入れた求人プルダウン連動が、その後の v1.8／v1.9（配置・表示条件の変更）で
 *        引き継がれず消えていたため、テンプレート連動と合わせてここで入れ直した。
 * v1.9 出るタイミングを見直した。人材のリストアップ中は使わない機能のため、
 *      「スカウトの入力欄が画面に出ているか」を条件に変更。入力欄が無い間は
 *      ✉ボタンもパネルも一切表示しない。求職者検索で「スカウトを送る」を押して
 *      入力欄が開いた時点で初めて出る。ターゲットリストは入力欄が常に出ているため
 *      従来どおり候補者を開いた時点で出る。
 * v1.8 求職者検索の画面で、パネルが左下のレジュメと重なって読みにくかったため配置を見直した。
 *      (1) 画面ごとに既定の置き場所を変える。求職者検索は右下、ターゲットリストは左下。
 *      (2) ドラッグして動かした位置を画面ごとに記憶し、次回もそこに出す。
 *      (3) ヘッダーの「―」でヘッダーだけに畳めるようにした（状態は保存される）。
 * v1.7 候補者の詳細が開いたら、パネルも自動で開くようにした。✉ボタンを押さないと生成
 *      ボタンが出ないため、パネルが閉じたままで「生成できない」と見える状態を無くす狙い。
 *      ×で閉じた場合は、同じ候補者を見ているあいだは開き直さない。別の候補者に切り替えると
 *      また開く。パネルのチェックボックスでON/OFFを切り替えられる（既定はON、設定は保存）。
 *      あわせて、候補者の切り替え監視をパネルが閉じている間も動くようにした。
 * v1.6 生成が終わったら、スカウト本文欄へ自動で挿入するようにした。入力欄が閉じている
 *      画面では「スカウトを送る」を押し、欄が開くのを待ってから挿入する。パネルの
 *      チェックボックスでON/OFFを切り替えられる（既定はON、設定は保存される）。
 *      送信ボタンは押さないため、最終確認と送信は従来どおり手動で行う。
 * v1.5 (1) 生成後に本文入力欄へ移動しない問題の修正。Greenの求職者検索は、スカウト入力欄を
 *      閉じた状態でもDOM上に持っているため、要素の有無だけでは開いているか判断できなかった。
 *      大きさ・visibility・opacityまで見て「実際に見えているか」を判定し、閉じている場合は
 *      「スカウトを送る」を押してから、開くのを待って移動するようにした。
 *      (2) 冒頭の重複は自動で取り除いているため、警告ではなく実施済みの通知に変更した。
 * v1.4 (1)「🔄 再取得」を押すと、テンプレート取得のあと候補者情報の取得と本文生成まで
 *      自動で進むようにした。(2) 生成が終わったら本文入力欄まで自動でスクロールし、
 *      欄が出ていない画面では「スカウトを送る」を押して開くようにした。
 *      (3) 冒頭文の先頭がテンプレートの直前の文言と重複していた場合に自動で取り除く
 *      処理を追加（「予定していた打ち合わせが〜」の復唱対策）。
 *      (4) 生成結果に「あなた」「貴殿」が含まれる場合と冒頭文が重複していた場合に、
 *      ステータス欄で警告を出すようにした。
 * v1.3 求職者検索の画面（/client/search/）に対応。ターゲットリストとはUIが別物で、
 *      本文入力欄の placeholder が「本文」、レジュメが .mdl-resume 系のため、
 *      レジュメ本体と本文欄の検出をどちらの画面でも効くように拡張した。
 *      求職者検索の画面には候補者ごとの「コメント」欄が大量に並ぶため、
 *      本文欄の候補から必ず除外している。あわせて、レジュメの末尾に混ざる
 *      「アプローチ状況」「スカウトを送る」などの操作用テキストを除去するようにした。
 * v1.2 (1) ✉ボタンとパネルの位置を右下から左下へ変更。Greenのレジュメ表示・スカウト本文欄と
 *      重なっていたため。(2) クライアント選択をプルダウンから職種ボタン（CS／営業／エンジニア）
 *      に変更し、i Smart Technologies の行だけを表示するようにした。他社の文面を誤って
 *      選ぶ余地をなくすため。(3) 職種を切り替えたときに本文プレビューを作り直すようにした。
 * v1.1 本文テンプレートの {{OPENING}}（冒頭：目に留まった理由）に対応。GASが返す reason を
 *      ここへ差し込む。パネルに冒頭文の編集欄を追加し、冒頭・経験接続のどちらを直しても
 *      本文プレビューが作り直されるようにした。挿入前のガードを {{INSERTION}} だけでなく
 *      {{OPENING}} と {{AREA}} も見るように拡張。
 * v1.0 新規作成。dodaスカウト生成（doda_scout_v10_2）と同じGASウェブアプリ・同じテンプレート
 *      スプレッドシートを使い、Greenのターゲットリスト／スカウト画面で本文を生成・挿入する。
 *      Greenには件名欄・スカウト理由欄・配信時刻の指定が無いため、GASが返す3項目のうち
 *      insertion（☆ポイント☆挿入文）だけを使い、C列の本文テンプレートへ差し込む方式にしている。
 *      候補者情報は履歴書PDFを経由せず、画面右側のドロワーのテキストから取得する。
 */
