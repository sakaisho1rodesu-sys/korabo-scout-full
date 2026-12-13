// ==UserScript==
// @name         Airwork → Google Sheets 自動転記 v7.4
// @namespace    https://korabo.jp/airwork
// @version      7.4
// @description  広告詳細ページ・応募者一覧：開くと自動保存（ボタンでも保存可）／広告一覧ページ：全広告を順に開いて一括保存（社名タブに広告ごとの日別レポートを作成）
// @author       Korabo
// @updateURL    https://raw.githubusercontent.com/sakaisho1rodesu-sys/korabo-scout-full/main/airwork_to_sheets.user.js
// @downloadURL  https://raw.githubusercontent.com/sakaisho1rodesu-sys/korabo-scout-full/main/airwork_to_sheets.user.js
// @match        https://recruitment-management.airwork.jp/*
// @match        https://recruit.airwork.jp/*
// @match        https://ats.rct.airwork.net/*
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @connect      cdn.arwrk.net
// ==/UserScript==

(function () {
  'use strict';

  // 接続先（GAS の URL とシートの URL）は公開リポジトリに載せない。パネルから入力して、この端末に保存する
  var GAS_KEY = 'airwork_cfg_gas';
  var SHEET_KEY = 'airwork_cfg_sheet';
  var ADMIN_KEY = 'airwork_cfg_admin';
  function getCfg(k) { try { return GM_getValue(k, '') || ''; } catch (e) { return ''; } }
  function gasUrl() { return getCfg(GAS_KEY); }
  function sheetUrl() { return getCfg(SHEET_KEY); }
  function askCfg(k, label, re) {
    var v = window.prompt(label, getCfg(k));
    if (v === null) return false;
    v = v.trim();
    if (!re.test(v)) { window.alert('URL の形が違います。もう一度入力してください'); return false; }
    try { GM_setValue(k, v); } catch (e) {}
    return true;
  }
  function askGas() { return askCfg(GAS_KEY, 'GAS ウェブアプリの URL（/exec で終わるもの）', /^https:\/\/script\.google\.com\/macros\/s\/[^\s]+\/exec$/); }
  function askAdmin() { return askCfg(ADMIN_KEY, '管理ページ（全企業の効果一覧）の URL（view=admin が入ったもの）', /^https:\/\/script\.google\.com\/\S*view=admin\S*$/); }
  function askSheet() { return askCfg(SHEET_KEY, 'スプレッドシートの URL', /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[^\s]+$/); }
  var MIN_KEY = 'airwork_panel_min';
  var AUTO_KEY = 'airwork_auto_on';
  var AUTO_AT = 'airwork_auto_at_';
  var AUTO_MIN_MS = 10 * 60 * 1000; // 同じ広告を自動保存する最短の間隔
  // 社名は、ページ右上の会社名から自動で判定する（「株式会社」などは外す）。
  // 判定できないページだけ、ここに書いた社名がページ内にあれば使う（通常は空のままでよい）。
  var CLIENT_MAPPING = {};
  var PANEL_ID = 'airwork-gs-panel';
  var Q_KEY = 'airwork_bulk_queue';
  var DATE_RE = /^\d{4}\/\d{2}\/\d{2}$/;
  var AD_RE = /\[広告番号[：:]\s*(\d+)\]/;

  var busy = false;
  var lastResult = null; // { adNo, ok, text }

  /* ---------- 読み取り ---------- */

  function toNum(s) {
    var m = String(s == null ? '' : s).replace(/[,¥\s]/g, '').match(/-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : 0;
  }

  function todayLocal() {
    var d = new Date();
    return d.getFullYear() + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + '/' + ('0' + d.getDate()).slice(-2);
  }

  function nowHM() {
    var d = new Date();
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }

  // 「株式会社〇〇」「〇〇株式会社」→「〇〇」
  function normCompany(raw) {
    var n = String(raw || '').replace(/[\s\u3000▼▲▽△▾▴⌄∨]+/g, '')
      .replace(/株式会社|有限会社|合同会社|合資会社|一般社団法人|（株）|\(株\)|㈱/g, '');
    return n;
  }

  // ページ右上のアカウントメニューの手前に出ている会社名を読む
  function extractCompanyName() {
    var raw = '';
    try {
      var cn = document.querySelector('[class*="companyName"]');
      if (cn) raw = cn.textContent;
    } catch (e) {}
    var m = raw ? null : document.body.innerText.match(/(?:^|\n)[ \t]*([^\n]{2,40}?)[ \t]*\n[ \t]*アカウントメニューを開く/);
    if (m) raw = m[1];
    if (!raw) {
      try {
        var el = document.querySelector('[aria-label*="アカウントメニュー"]');
        var box = el && el.parentElement ? el.parentElement.innerText : '';
        var ls = String(box).split('\n').map(function (x) { return x.trim(); }).filter(function (x) { return x && !/アカウントメニュー/.test(x); });
        raw = ls[0] || '';
      } catch (e) {}
    }
    var name = normCompany(raw);
    if (name && name.length >= 2 && name.length <= 30 && !/AirWork|採用管理|ホーム/.test(name)) return name;
    var t = document.body.innerText;
    var keys = Object.keys(CLIENT_MAPPING);
    for (var i = 0; i < keys.length; i++) {
      if (t.indexOf(keys[i]) !== -1) return CLIENT_MAPPING[keys[i]];
    }
    return null;
  }

  function extractNumber(pattern) {
    var m = document.body.innerText.match(new RegExp('(?:' + pattern + ')[:\\s]*([\\d,]+)', 'i'));
    return m ? parseInt(m[1].replace(/,/g, ''), 10) : 0;
  }

  function extractCampaignName() {
    var m = document.body.innerText.match(/\[広告番号[：:]\s*\d+\][^\n]*/);
    return m ? m[0].trim() : '';
  }

  // 詳細ページ：広告番号がちょうど1種類で、配信期間がある（一覧ページは複数の広告番号が並ぶ）
  function isAdDetailPage(text) {
    var all = text.match(/\[広告番号[：:]\s*\d+\]/g) || [];
    var uniq = {};
    all.forEach(function (s) { uniq[s] = 1; });
    return Object.keys(uniq).length === 1 && /配信期間/.test(text);
  }

  function extractMeta(text) {
    var meta = { start_date: '', end_date: '', status: '', delivery_mode: '', goal: '', budget_used: 0, budget_limit: 0 };
    var p = text.match(/配信期間[：:\s]*(\d{4}\/\d{2}\/\d{2})\s*(?:[〜~～]\s*(\d{4}\/\d{2}\/\d{2})?)?/);
    if (p) {
      meta.start_date = p[1] || '';
      meta.end_date = p[2] || '';
      var after = text.slice(p.index + p[0].length, p.index + p[0].length + 40);
      var s = after.match(/^\s*(配信中|終了|停止中|一時停止|配信予定|審査中|掲載中|予約中)/);
      if (s) meta.status = s[1];
    }
    var mode = text.match(/配信方式[：:\s]*([^\s\n]+)/);
    if (mode) meta.delivery_mode = mode[1];
    var goal = text.match(/広告目標[：:\s]*([^\s\n]+)/);
    if (goal) meta.goal = goal[1];
    var b = text.match(/予算状況\s*¥\s*([\d,]+)\s*\/\s*¥\s*([\d,]+)/);
    if (b) { meta.budget_used = toNum(b[1]); meta.budget_limit = toNum(b[2]); }
    return meta;
  }

  // 日別推移テーブル（13列：配信日〜利用済予算）。合計行は total に入れる
  function extractDaily() {
    var rows = [], total = null, seen = {};
    function add(cells) {
      cells = cells.slice(0, 13);
      if (cells.length < 13) return;
      if (/^合計/.test(cells[0])) { total = cells; return; }
      if (DATE_RE.test(cells[0].trim()) && !seen[cells[0]]) {
        seen[cells[0]] = 1;
        rows.push(cells.map(function (c) { return String(c).replace(/\s+/g, ' ').trim(); }));
      }
    }
    var trs = document.querySelectorAll('tr');
    for (var i = 0; i < trs.length; i++) {
      var cells = Array.prototype.map.call(trs[i].querySelectorAll('th,td'), function (c) { return c.innerText.replace(/\s+/g, ' ').trim(); });
      if (cells.length >= 13) add(cells);
    }
    if (!rows.length) {
      var lines = document.body.innerText.split('\n');
      for (var j = 0; j < lines.length; j++) {
        var parts = lines[j].split('\t').map(function (c) { return c.trim(); });
        if (parts.length >= 13) add(parts);
      }
    }
    var m = document.body.innerText.match(/(?:^|\n)\s*([\d,]+)\s*件中/);
    return { rows: rows, total: total, expected: m ? toNum(m[1]) : 0 };
  }

  // 一覧ページ：広告番号が1つだけ含まれる行のリンクを集める
  function collectAds() {
    var found = {};
    var as = document.querySelectorAll('a[href]');
    for (var i = 0; i < as.length; i++) {
      var a = as[i];
      var href = a.href || '';
      if (!/^https?:/.test(href) || href.indexOf('#') === href.length - 1) continue;
      var text = a.innerText || '';
      var m = text.match(AD_RE);
      var direct = !!m;
      if (!m) {
        var holder = a.closest('tr,li,[role="row"],article');
        if (!holder) continue;
        var ht = holder.innerText || '';
        var all = ht.match(/\[広告番号[：:]\s*\d+\]/g) || [];
        var uniq = {};
        all.forEach(function (s) { uniq[s] = 1; });
        if (Object.keys(uniq).length !== 1) continue;
        m = ht.match(AD_RE);
      }
      if (!m) continue;
      var no = m[1];
      var score = direct ? 3 : (href.indexOf(no) !== -1 ? 2 : 1);
      if (!found[no] || score > found[no].score) found[no] = { adNo: no, url: href, score: score };
    }
    // 詳細画面へのリンク（/advertising/detail/広告番号）から拾う。表の作りに左右されない
    var dl = document.querySelectorAll('a[href*="/advertising/detail/"]');
    for (var d = 0; d < dl.length; d++) {
      var mm = (dl[d].href || '').match(/\/advertising\/detail\/(\d+)/);
      if (mm && !found[mm[1]]) found[mm[1]] = { adNo: mm[1], url: dl[d].href, score: 3 };
    }
    // リンクが無い作りのとき：数字だけの広告番号のセルと「詳細確認」が同じ行にあれば、詳細画面のURLを組み立てる
    if (!Object.keys(found).length && /\/advertising\/?$/.test(location.pathname)) {
      var all2 = document.querySelectorAll('td,th,div,span');
      for (var q2 = 0; q2 < all2.length; q2++) {
        var e2 = all2[q2];
        if (e2.children.length) continue;
        var t2 = (e2.textContent || '').replace(/\s+/g, '');
        if (!/^\d{6,8}$/.test(t2) || found[t2]) continue;
        var up = e2, ok2 = false;
        for (var u = 0; u < 5 && up; u++) { up = up.parentElement; if (up && /詳細確認/.test(up.innerText || '') && (up.innerText.match(/\b\d{6,8}\b/g) || []).length === 1) { ok2 = true; break; } }
        if (ok2) found[t2] = { adNo: t2, url: location.origin + '/advertising/detail/' + t2, score: 1 };
      }
    }
    // 表の1列目に広告番号（数字だけ）が出ている一覧：行の中の「詳細確認」などのリンクを使う
    var trs = document.querySelectorAll('tbody tr');
    for (var j = 0; j < trs.length; j++) {
      var c0 = trs[j].querySelector('td');
      var no2 = c0 ? c0.innerText.replace(/\s+/g, '') : '';
      if (!/^\d{5,9}$/.test(no2) || found[no2]) continue;
      var ls = trs[j].querySelectorAll('a[href]'), pick = null;
      for (var k = 0; k < ls.length; k++) {
        if (!/^https?:/.test(ls[k].href || '')) continue;
        if (/詳細/.test(ls[k].innerText) || ls[k].href.indexOf(no2) !== -1) { pick = ls[k]; break; }
        if (!pick) pick = ls[k];
      }
      if (pick) found[no2] = { adNo: no2, url: pick.href, score: 2 };
    }
    return Object.keys(found).map(function (k) { return { adNo: found[k].adNo, url: found[k].url }; });
  }

  // 応募者一覧（/entries）。氏名はシートのメモ（セルのノート）用に読み取る
  function isEntriesPage() {
    return /^\/entries\/?$/.test(location.pathname) && !!document.querySelector('tbody tr[data-la-apply]');
  }

  function extractEntries() {
    var rows = [];
    var trs = document.querySelectorAll('tbody tr[data-la-apply]');
    Array.prototype.forEach.call(trs, function (tr) {
      var q = function (sel) { var e = tr.querySelector(sel); return e ? e.innerText.replace(/\s+/g, ' ').trim() : ''; };
      var sel = tr.querySelector('select');
      var st = sel && sel.selectedOptions && sel.selectedOptions[0] ? sel.selectedOptions[0].textContent.trim() : '';
      var emp = (tr.innerText.match(/正社員|契約社員|パート|アルバイト|派遣|業務委託|インターン/) || [''])[0];
      rows.push({
        id: tr.getAttribute('data-la-apply') || '',
        at: q('[class*="dateTime"]'),
        name: q('[class*="applicationName"]'),
        age_sex: q('[class*="applicationInfo"]'),
        emp: emp,
        job: q('[class*="jobTitle"]'),
        status: st
      });
    });
    var m = document.body.innerText.match(/([\d,]+)件中/);
    return { rows: rows, total: m ? toNum(m[1]) : rows.length };
  }

  // 求人一覧ページ（/job_offers）の求人番号
  function isJobListPage() { return /^\/job_offers\/?$/.test(location.pathname); }
  function extractJobList() {
    var rows = [], seen = {};
    Array.prototype.forEach.call(document.querySelectorAll('tbody tr'), function (tr) {
      var m = tr.innerText.match(/\[(\d{6,})\]\s*([^\n]*)/);
      if (!m || seen[m[1]]) return;
      seen[m[1]] = 1;
      rows.push({ jobId: m[1], title: m[2].trim(), status: (tr.innerText.match(/掲載中|未掲載|掲載終了|掲載停止/) || [''])[0] });
    });
    return rows;
  }

  function readPage0() {
    var text = document.body.innerText;
    var name = extractCampaignName();
    var am = name.match(/広告番号[：:]\s*(\d+)/);
    var isAd = !!am && isAdDetailPage(text);
    var isEn = !isAd && isEntriesPage();
    var isJobs = !isAd && !isEn && isJobListPage();
    return {
      isJobs: isJobs,
      jobs: isJobs ? extractJobList() : [],
      isEntries: isEn,
      entries: isEn ? extractEntries() : null,
      isAd: isAd,
      adNo: am ? am[1] : '',
      name: name,
      company: extractCompanyName(),
      meta: extractMeta(text),
      daily: extractDaily(),
      ads: isAd ? [] : collectAds()
    };
  }

  function buildData(info) {
    var t = info.daily.total, meta = info.meta;
    return {
      company_name: info.company,
      campaign_name: info.name,
      display_count: t ? toNum(t[1]) : extractNumber('表示数'),
      click_count: t ? toNum(t[3]) : extractNumber('クリック数'),
      application_start_count: t ? toNum(t[5]) : extractNumber('応募開始'),
      application_count: t ? toNum(t[7]) : extractNumber('応募数'),
      budget: meta.budget_used || (t ? toNum(t[12]) : 0),
      date: todayLocal(),
      start_date: meta.start_date,
      end_date: meta.end_date,
      status: meta.status,
      delivery_mode: meta.delivery_mode,
      goal: meta.goal,
      budget_limit: meta.budget_limit,
      action: 'save',
      daily_rows: info.daily.rows,
      daily_total: info.daily.total,
      daily_expected: info.daily.expected
    };
  }

  /* ---------- GAS へ送信 ---------- */

  function postToGas(data) {
    return new Promise(function (resolve, reject) {
      if (!gasUrl()) { reject(new Error('GAS の URL が未設定です（パネルの「GAS URLを変更」）')); return; }
      GM_xmlhttpRequest({
        method: 'POST',
        url: gasUrl(),
        anonymous: true,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        data: JSON.stringify(data),
        timeout: 90000,
        onload: function (r) { resolve(r); },
        onerror: function () { reject(new Error('通信に失敗しました（GAS の URL を確認してください）')); },
        ontimeout: function () { reject(new Error('GAS の応答がありません（90秒）')); }
      });
    });
  }

  async function callGas(data) {
    var r = await postToGas(data);
    var res = null;
    try { res = JSON.parse(r.responseText); } catch (e) {}
    if (!res && /accounts\.google|ServiceLogin|ログイン|Sign in/i.test(String(r.responseText))) {
      throw new Error('GAS がログインを求めています。デプロイの「アクセスできるユーザー」を「全員」にして、新バージョンで更新してください');
    }
    if (!res) throw new Error('GAS が想定外の応答を返しました（HTTP ' + r.status + '）：' + String(r.responseText).replace(/\s+/g, ' ').slice(0, 60));
    if (res.status !== 'success') throw new Error('GAS エラー：' + res.message);
    return res;
  }



  /* ---------- 会社の業種・職種（会社ごとに1回だけ選ぶ） ---------- */
  var INDUSTRIES = ["農業、林業", "漁業", "鉱業、採石業、砂利採取業", "建設業", "製造業", "電気・ガス・熱供給・水道業", "情報通信業", "運輸業、郵便業", "卸売業、小売業", "金融業、保険業", "不動産業、物品賃貸業", "学術研究、専門・技術サービス業", "宿泊業、飲食サービス業", "生活関連サービス業、娯楽業", "教育、学習支援業", "医療、福祉", "複合サービス事業", "サービス業（他に分類されないもの）", "公務（他に分類されるものを除く）", "分類不能の産業"];
  var JOBS = [{"l": "営業系", "m": ["法人営業", "個人営業", "ルート営業、代理店営業", "インサイドセールス、カウンターセールス、カスタマーサクセス", "IT・技術・システム営業", "メディカル営業（MR、医療機器営業）", "海外営業", "営業マネージャー・営業管理", "テレマーケティング、コールセンター運営", "人材コーディネーター、キャリアコンサルタント、人材系営業", "その他営業系"]}, {"l": "企画・事務・マーケティング・管理系", "m": ["経営幹部、経営企画、事業企画", "広告宣伝、PR、広報・IR", "営業企画、販促企画、商品企画", "Webマーケティング、リサーチ、分析", "経理、財務、会計、内部監査", "人事・労務、総務", "法務、特許・知財", "一般事務、営業事務、秘書、受付", "通訳、翻訳", "貿易、物流、購買、資材", "カスタマーサポート・ユーザーサポート", "その他企画・事務・管理系"]}, {"l": "販売・サービス系（ファッション、フード、小売）", "m": ["マーチャンダイザー、バイヤー、ディストリビューター", "スーパーバイザー、店舗開発（ファッション、流通・小売）", "スーパーバイザー、店舗開発（飲食・フード、アミューズメント）", "店長・店長候補（ファッション、流通・小売）", "店長・店長候補（飲食・フード、アミューズメント）", "販売・接客スタッフ、売り場担当", "ホールスタッフ、サービススタッフ", "調理師、シェフ、パティシエ、調理補助", "その他販売・サービス系"]}, {"l": "専門サービス系（医療、福祉、教育、その他）", "m": ["薬剤師・管理薬剤師、登録販売者", "医師、看護師、技師・技工士、カウンセラー", "医療事務、医療秘書", "福祉・介護施設運営", "福祉・介護スタッフ、栄養士", "教室長・スクール運営", "教員、講師、インストラクター", "ブライダル、葬祭系", "旅行系", "ホテル、旅館、宿泊施設系", "理美容・エステ・リラクゼーション系", "その他専門サービス系"]}, {"l": "専門職系（コンサルタント、金融、不動産）", "m": ["金融関連営業", "金融系専門職", "不動産関連営業", "不動産系専門職", "コンサルタント、リサーチャー、士業", "その他専門職系"]}, {"l": "クリエイティブ系", "m": ["Web系", "ゲーム系", "テレビ、映像、音響、芸能、イベント系", "広告、グラフィック系", "アパレル・ファッション系", "インテリア・空間・プロダクトデザイン系", "出版、印刷系", "その他クリエイティブ系"]}, {"l": "エンジニア系（IT・Web・ゲーム・通信）", "m": ["システム開発（Web・アプリ・オープン系）", "システム開発（汎用機系）", "システム開発（制御・組み込み系）", "システムコンサルタント、プリセールス", "インフラエンジニア（設計・構築）", "インフラエンジニア（運用・保守）", "通信インフラ設計・構築", "パッケージソフト・ミドルウェア開発", "社内SE", "テクニカルサポート、ヘルプデスク、品質管理", "研究開発・R&D", "その他エンジニア系（IT・Web・ゲーム・通信）"]}, {"l": "技術系（電気、電子、機械）", "m": ["回路・半導体・光学・システム設計", "制御設計", "機械・機構設計、金型設計、CAD・CAM", "生産・プロセス技術", "品質保証、品質管理、生産・製造管理", "セールスエンジニア、FAE", "サービスエンジニア", "評価・検査", "研究開発、特許", "生産・製造スタッフ", "その他、技術系（電気、電子、機械）"]}, {"l": "技術系（建築、土木）", "m": ["プランニング、測量、設計、積算", "施工管理、設備保守管理、環境保全", "研究開発、品質管理、特許", "その他技術系（建築、土木）"]}, {"l": "技術系（医薬、化学、素材、食品）", "m": ["化学、素材系", "食品、化粧品系", "医薬品、医療機器、バイオ系", "その他技術系（医薬、化学、素材、食品）"]}, {"l": "施設・設備管理、技能工、運輸・物流系", "m": ["施設・設備管理、警備、清掃系", "技能工・作業員（整備・製造・土木・電気・工事）", "運輸サービス、配送、倉庫系", "その他施設・設備管理、技能工、運輸・物流系"]}, {"l": "公務員、団体職員、その他", "m": ["公務員", "団体・NPO・学校法人職員"]}];
  function profKey(c) { return 'airwork_prof_' + c; }
  function loadProf(c) { try { var s = GM_getValue(profKey(c), ''); return s ? JSON.parse(s) : null; } catch (e) { return null; } }
  function saveProfLocal(c, p) { try { GM_setValue(profKey(c), JSON.stringify(p)); } catch (e) {} }
  function openProfileDialog(company, cur) {
    return new Promise(function (resolve) {
      var ov = el('div', 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483647;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;');
      var bx = el('div', 'background:#fff;color:#202124;border-radius:10px;padding:14px;width:min(320px,88vw);font:13px/1.5 -apple-system,"Hiragino Sans",sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.35);');
      bx.appendChild(el('div', 'font-weight:700;margin-bottom:2px;', '業種と職種を選んでください'));
      bx.appendChild(el('div', 'font-size:11px;color:#5f6368;margin-bottom:8px;', company + '（会社ごとに1回）'));
      var SEL = 'width:100%;margin:0 0 8px;padding:6px;font-size:13px;border:1px solid #dadce0;border-radius:6px;background:#fff;';
      var mk = function (ph) { var s = el('select', SEL); s.appendChild(new Option(ph, '')); return s; };
      var sI = mk('業種を選択'), sL = mk('職種（大分類）を選択'), sM = mk('職種（中分類）を選択');
      INDUSTRIES.forEach(function (x) { sI.appendChild(new Option(x, x)); });
      JOBS.forEach(function (j) { sL.appendChild(new Option(j.l, j.l)); });
      var fillM = function (l, keep) {
        sM.innerHTML = ''; sM.appendChild(new Option('職種（中分類）を選択', ''));
        JOBS.forEach(function (j) { if (j.l === l) j.m.forEach(function (x) { sM.appendChild(new Option(x, x)); }); });
        if (keep) sM.value = keep;
      };
      sL.onchange = function () { fillM(sL.value, ''); chk(); };
      if (cur) { sI.value = cur.industry || ''; sL.value = cur.jobL || ''; fillM(sL.value, cur.jobM || ''); }
      var row = el('div', 'display:flex;gap:8px;justify-content:flex-end;margin-top:4px;');
      var later = el('button', 'padding:6px 12px;border:1px solid #dadce0;background:#fff;color:#5f6368;border-radius:6px;font-size:13px;cursor:pointer;', 'あとで');
      var ok = el('button', 'padding:6px 14px;border:0;background:#1a73e8;color:#fff;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer;', '保存');
      var chk = function () { var v = sI.value && sL.value && sM.value; ok.disabled = !v; ok.style.opacity = v ? '1' : '.45'; };
      sI.onchange = chk; sM.onchange = chk; chk();
      var done = function (v) { ov.remove(); resolve(v); };
      later.onclick = function () { done(null); };
      ok.onclick = function () { done({ industry: sI.value, jobL: sL.value, jobM: sM.value }); };
      row.appendChild(later); row.appendChild(ok);
      bx.appendChild(sI); bx.appendChild(sL); bx.appendChild(sM); bx.appendChild(row);
      ov.appendChild(bx); document.body.appendChild(ov);
    });
  }
  async function saveProfile(company, p) {
    await callGas({ action: 'profile', company_name: company, industry: p.industry, jobL: p.jobL, jobM: p.jobM });
    saveProfLocal(company, p);
  }
  // 保存の前に、その会社の業種・職種が未登録のときだけ選んでもらう（「あとで」は7日間聞かない）
  async function ensureProfile(company) {
    try {
      if (!company || loadProf(company)) return;
      var sk = 'airwork_profsnooze_' + company;
      if (Number(GM_getValue(sk, 0)) > Date.now()) return;
      var r = await callGas({ action: 'profile_get', company_name: company });
      if (r.profile && r.profile.industry) { saveProfLocal(company, r.profile); return; }
      var p = await openProfileDialog(company, null);
      if (p) await saveProfile(company, p);
      else GM_setValue(sk, Date.now() + 7 * 86400000);
    } catch (e) { console.warn('[Airwork GS] 業種・職種', e); }
  }

  /* ---------- 広告に結びつく求人の原稿（プレビュー）を読み取って保存 ---------- */

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function gmBlob(url) {
    return new Promise(function (ok, ng) {
      GM_xmlhttpRequest({ method: 'GET', url: url, responseType: 'blob', anonymous: true,
        onload: function (r) { r.status < 300 ? ok(r.response) : ng(new Error('HTTP ' + r.status)); }, onerror: ng });
    });
  }
  async function toDataUrl(src) {
    var blob = new URL(src).origin === location.origin ? await (await fetch(src, { credentials: 'include' })).blob() : await gmBlob(src);
    var bmp = await createImageBitmap(blob);
    var w = Math.min(900, bmp.width), h = Math.round(bmp.height * w / bmp.width);
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(bmp, 0, 0, w, h);
    return { u: c.toDataURL('image/jpeg', 0.85), w: w, h: h };
  }
  function tabBtn(label) {
    return Array.prototype.slice.call(document.querySelectorAll('button')).filter(function (b) { return b.innerText.trim() === label; })[0];
  }
  // 広告の「求人」タブに出ている求人番号（例：[13589535] 施工アシスタント）
  async function jobIdsOfAd() {
    lastJobs = [];
    var b = tabBtn('求人');
    if (!b) return [];
    b.click();
    var ids = [];
    for (var i = 0; i < 12 && !ids.length; i++) {
      await sleep(500);
      var m = document.body.innerText.match(/\[(\d{6,})\]/g) || [];
      m.forEach(function (x) { var n = x.replace(/\D/g, ''); if (ids.indexOf(n) < 0) ids.push(n); });
    }
    // 拠点（求人）ごとの数字を読んでおく（保存のあとで GAS に送る）
    lastJobs = [];
    try {
      Array.prototype.forEach.call(document.querySelectorAll('table tr'), function (tr) {
        var c = tr.children, m = c[0] && c[0].innerText.match(/\[(\d{6,})\]/);
        if (!m || c.length < 13) return;
        var ln = c[0].innerText.split('\n').map(function (x) { return x.trim(); }).filter(Boolean);
        var n = function (i) { return Number(String(c[i].innerText).replace(/[^\d.]/g, '')) || 0; };
        lastJobs.push({ jobId: m[1], name: (ln[2] || ln[0] || '').replace(/\s+/g, ' '), disp: n(1), clk: n(3), start: n(5), app: n(7), bud: n(12) });
      });
    } catch (e) { lastJobs = []; }
    var back = tabBtn('日別推移');
    if (back) back.click();
    return ids;
  }
  var lastJobs = [];
  async function awPreview(jobId) {
    var ifr = document.createElement('iframe');
    ifr.style.cssText = 'position:fixed;left:-12000px;top:0;width:1100px;height:800px;border:0';
    ifr.src = '/api/templates/job_offers/' + jobId + '/edit_preview';
    var loaded = new Promise(function (r) { ifr.onload = r; });
    document.body.appendChild(ifr);
    await Promise.race([loaded, sleep(20000)]);
    var d = null;
    for (var i = 0; i < 10; i++) {
      try { d = ifr.contentDocument; } catch (e) { d = null; }
      if (d && d.querySelector('h1')) break;
      await sleep(500);
    }
    if (!d || !d.querySelector('h1')) { ifr.remove(); return null; }
    var txt = function (e) { return (e ? e.innerText : '').replace(/ /g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); };
    var list = function (e) {
      return e && e.children.length > 1 && Array.prototype.every.call(e.children, function (c) { return !c.children.length || c.children.length < 3; })
        ? Array.prototype.map.call(e.children, txt).filter(Boolean).join('、') : txt(e);
    };
    var dt = Array.prototype.slice.call(d.querySelectorAll('dt')).filter(function (x) { return x.innerText.trim() === '会社名'; })[0];
    var data = { title: txt(d.querySelector('h1')), company: dt && dt.nextElementSibling ? dt.nextElementSibling.innerText.trim() : '', tags: [], photos: [], sections: [] };
    var cur = null;
    Array.prototype.forEach.call(d.querySelectorAll('h2.theme-color, h3.title, dt, .tag-group'), function (h) {
      if (h.tagName === 'H2') { cur = { title: txt(h), items: [] }; data.sections.push(cur); return; }
      if (h.classList.contains('tag-group')) {
        var prev = h.previousElementSibling;
        if (cur && prev && prev.querySelector && prev.querySelector('h2.theme-color')) {
          var tl = Array.prototype.map.call(h.children, txt).filter(Boolean);
          if (tl.length) cur.items.push({ label: 'ポイント', body: tl.join('、'), tags: tl });
        }
        return;
      }
      var label = txt(h), v = h.nextElementSibling;
      if (!v) return;
      if (label === '特徴' && v.classList.contains('tag-group')) { data.tags = Array.prototype.map.call(v.children, txt).filter(Boolean); return; }
      var body = h.tagName === 'DT' ? txt(v) : list(v);
      if (!body) return;
      if (label === '会社名' || /株式会社こらぼ/.test(body)) return;
      if (!cur) { cur = { title: '', items: [] }; data.sections.push(cur); }
      cur.items.push({ label: label, body: body });
    });
    data.sections = data.sections.filter(function (x) { return x.items.length; });
    var seen = {}, srcs = [];
    Array.prototype.forEach.call(d.querySelectorAll('.hooper-slide img'), function (i) {
      var u = i.src.split('?')[0];
      if (/cdn\.arwrk\.net\/images/.test(u) && !seen[u]) { seen[u] = 1; srcs.push(u); }
    });
    ifr.remove();
    for (var k = 0; k < srcs.length && k < 8; k++) {
      try { data.photos.push(await toDataUrl(srcs[k])); } catch (e) { console.warn('[Airwork GS] 写真', e); }
    }
    return data;
  }
  function hashOf(s) { var h = 5381, i; for (i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(16); }
  async function saveManuscript(info) {
    var ids = await jobIdsOfAd();
    if (!ids.length) return '原稿：この広告に結びつく求人を見つけられませんでした';
    var multi = ids.length > 1, nameOf = {}, cnt = { saved: 0, same: 0, linked: 0, ng: 0 }, lastRes = null;
    lastJobs.forEach(function (j) { nameOf[j.jobId] = j.name; });
    for (var i = 0; i < ids.length && i < 8; i++) {
      try {
        var jobId = ids[i];
        var kbx = await awPreview(jobId);
        if (!kbx || !kbx.sections.length) { cnt.ng++; continue; }
        var pdfCo = /こらぼ/.test(kbx.company || '') ? info.company : (kbx.company || info.company);
        kbx.company = '';
        var job = kbx.title.split(/[／/]/)[0].replace(/^【[^】]*】/, '').trim();
        var shortName = multi ? String(nameOf[jobId] || '').split(/\s+/).pop() : '';
        var res = await callGas({
          action: 'manuscript', company_name: info.company, adNo: info.adNo, jobId: jobId,
          ended: !!(info.meta && info.meta.status === '終了'),
          hash: hashOf(JSON.stringify({ t: kbx.title, s: kbx.sections.map(function (sc) { return { title: sc.title, items: sc.items.map(function (it) { return { label: it.label, body: it.body }; }) }; }), g: kbx.tags })),   // tags 項目は印に含めない（従来の保存と同じ印のまま）
          pdf_company: pdfCo,
          job_title: (shortName ? shortName + '_' : '') + job, kbx: kbx
        });
        cnt[res.manuscript] = (cnt[res.manuscript] || 0) + 1; lastRes = res;
      } catch (e) { console.warn('[Airwork GS] 原稿', e); cnt.ng++; }
    }
    if (!multi) {
      if (!lastRes) return cnt.ng ? '原稿：プレビューを読み取れませんでした' : '原稿：保存しました';
      return { saved: '原稿PDFを保存しました（ver' + lastRes.ver + '）', same: '原稿：前回から変更なし（ver' + lastRes.ver + '）', linked: '原稿：同じ求人の保存済みPDFにひもづけました（ver' + lastRes.ver + '）' }[lastRes.manuscript] || '原稿：保存しました';
    }
    return '原稿：' + ids.length + '拠点（新規 ' + cnt.saved + '／変更なし ' + cnt.same + '／既存に紐づけ ' + cnt.linked + (cnt.ng ? '／失敗 ' + cnt.ng : '') + '）';
  }

  async function doSave(info, skipReport) {
    try {
      if (!info.company) throw new Error('クライアント名を判定できませんでした');
      var data = buildData(info);
      if (skipReport) data.skip_report = true;
      var res = await callGas(data);
      var text = '広告の日別データ：' + res.campaign_action + '（' + res.daily_count + '日分）';
      if (info.daily.expected && info.daily.expected !== info.daily.rows.length) {
        text += '\n注意：表は' + info.daily.expected + '件ですが' + info.daily.rows.length + '件のみ取得しました';
      }
      rememberGid(info.company, res.gid);
      if (info.isAd && info.adNo) {
        try { text += '\n' + await saveManuscript(info); }
        catch (me) { console.warn('[Airwork GS] 原稿', me); text += '\n原稿：保存できませんでした（' + me.message + '）'; }
        try {
          if (lastJobs.length > 1) {
            await callGas({ action: 'jobs', company_name: info.company, adNo: info.adNo, jobs: lastJobs });
            text += '\n拠点別：' + lastJobs.length + '拠点を保存しました';
          }
        } catch (je) { console.warn('[Airwork GS] 拠点', je); text += '\n拠点別：保存できませんでした'; }
      }
      console.log('[Airwork GS] result', res, data);
      return { ok: true, text: text, count: res.daily_count, action: res.campaign_action };
    } catch (e) {
      console.error('[Airwork GS]', e);
      return { ok: false, text: e.message };
    }
  }

  /* ---------- 1広告の保存（ボタン） ---------- */

  async function saveOne() { return saveCore(readPage(), false); }

  async function saveCore(info, auto) {
    if (busy) return;
    busy = true;
    lastResult = null;
    render(info);
    await ensureProfile(info.company);
    var r = await doSave(info, false);
    lastResult = {
      adNo: info.adNo,
      ok: r.ok,
      count: r.count || 0,
      action: r.action || '',
      auto: !!auto,
      time: nowHM(),
      text: r.ok ? r.text : '保存できませんでした\n' + r.text
    };
    busy = false;
    render(readPage());
  }

  var jobProg = '';
  async function saveJobList(info) {
    if (busy) return;
    busy = true; lastResult = null; jobProg = '';
    var cnt = { saved: 0, same: 0, linked: 0, ng: 0 }, list = info.jobs.slice(), co = info.company;
    render(info);
    for (var i = 0; i < list.length; i++) {
      jobProg = (i + 1) + ' / ' + list.length; render(readPage());
      try {
        var j = list[i], kbx = await awPreview(j.jobId);
        if (!kbx || !kbx.sections.length) { cnt.ng++; continue; }
        var pdfCo = /こらぼ/.test(kbx.company || '') ? co : (kbx.company || co);
        kbx.company = '';
        var job = kbx.title.split(/[／/]/)[0].replace(/^【[^】]*】/, '').trim();
        var r = await callGas({
          action: 'manuscript', company_name: co, adNo: 'job', jobId: j.jobId, ended: false,
          hash: hashOf(JSON.stringify({ t: kbx.title, s: kbx.sections.map(function (sc) { return { title: sc.title, items: sc.items.map(function (it) { return { label: it.label, body: it.body }; }) }; }), g: kbx.tags })),
          pdf_company: pdfCo, job_title: job, kbx: kbx
        });
        cnt[r.manuscript] = (cnt[r.manuscript] || 0) + 1;
      } catch (e) { console.warn('[Airwork GS] 求人原稿', e); cnt.ng++; }
    }
    lastResult = { adNo: 'jobs', ok: !cnt.ng, time: nowHM(),
      text: '求人原稿 ' + list.length + '件（新規 ' + cnt.saved + '／変更なし ' + cnt.same + '／既存に紐づけ ' + cnt.linked + (cnt.ng ? '／失敗 ' + cnt.ng : '') + '）' + nowHM() };
    busy = false; jobProg = '';
    render(readPage());
  }

  async function saveEntries(info, auto) {
    if (busy) return;
    busy = true;
    lastResult = null;
    render(info);
    var r;
    try {
      if (!info.company) throw new Error('クライアント名を判定できませんでした');
      var res = await callGas({ action: 'entries', company_name: info.company, entries: info.entries.rows, total: info.entries.total });
      rememberGid(info.company, res.gid);
      r = { ok: true, count: res.entries_count, added: res.added };
    } catch (e) {
      console.error('[Airwork GS]', e);
      r = { ok: false, text: e.message };
    }
    lastResult = {
      adNo: 'entries', ok: r.ok, count: r.count || 0, added: r.added || 0, auto: !!auto, time: nowHM(),
      text: r.ok ? '' : '保存できませんでした\n' + r.text
    };
    busy = false;
    render(readPage());
  }

  /* ---------- 一括保存（一覧ページ → 各広告を順に開く） ---------- */

  function loadQ() {
    try {
      var s = GM_getValue(Q_KEY, '');
      return s ? JSON.parse(s) : null;
    } catch (e) { return null; }
  }
  function saveQ(q) { try { GM_setValue(Q_KEY, JSON.stringify(q)); } catch (e) {} }
  function clearQ() { try { GM_deleteValue(Q_KEY); } catch (e) {} }
  function go(url) { location.href = url; }

  function startBulk() {
    var info = readPage();
    if (!info.ads.length) return;
    var q = {
      running: true, done: false, cancelled: false,
      items: info.ads, idx: 0, results: [], listUrl: location.href,
      company: info.company || '', stepStart: Date.now(), seenAt: 0, lastCount: -1, stable: 0
    };
    saveQ(q);
    render(readPage());
    go(q.items[0].url);
  }

  function cancelBulk() {
    var q = loadQ();
    if (!q) return;
    q.running = false; q.done = true; q.cancelled = true;
    saveQ(q);
    render(readPage());
  }

  function closeSummary() {
    clearQ();
    render(readPage());
  }

  async function finishBulk(q) {
    if (q.company) {
      try { await callGas({ action: 'rebuild', company_name: q.company }); }
      catch (e) { q.rebuildError = e.message; }
    }
    q.running = false; q.done = true;
    saveQ(q);
    busy = false;
    go(q.listUrl);
  }

  async function nextBulk(q, ok, msg) {
    var cur = q.items[q.idx];
    q.results.push({ adNo: cur.adNo, ok: ok, msg: msg });
    q.idx++;
    q.stepStart = Date.now(); q.seenAt = 0; q.lastCount = -1; q.stable = 0;
    if (q.idx >= q.items.length) { await finishBulk(q); return; }
    saveQ(q);
    busy = false;
    setTimeout(function () { go(q.items[q.idx].url); }, 1200);
  }

  async function bulkTick() {
    var q = loadQ();
    if (!q || !q.running || busy) return;
    var cur = q.items[q.idx];
    if (!cur) { busy = true; await finishBulk(q); return; }
    var info = readPage();
    var elapsed = Date.now() - q.stepStart;
    if (!info.isAd || info.adNo !== cur.adNo) {
      if (elapsed > 45000) {
        busy = true;
        await nextBulk(q, false, info.isAd ? '別の広告ページが開きました' : '広告詳細ページを開けませんでした');
      }
      return;
    }
    if (!q.company && info.company) q.company = info.company;
    if (!q.seenAt) q.seenAt = Date.now();
    var cnt = info.daily.rows.length;
    if (cnt === q.lastCount) q.stable++; else { q.stable = 0; q.lastCount = cnt; }
    saveQ(q);
    var waited = Date.now() - q.seenAt;
    var ready = cnt > 0 && q.stable >= 2 && (!info.daily.expected || cnt >= info.daily.expected);
    if (!ready && waited < 15000) return;
    busy = true;
    var r = await doSave(info, true);
    await nextBulk(q, r.ok, r.text);
  }

  /* ---------- 自動保存（広告詳細ページを開いたとき） ---------- */

  function autoOn() { try { return GM_getValue(AUTO_KEY, '1') !== '0'; } catch (e) { return true; } }
  function setAuto(v) { try { GM_setValue(AUTO_KEY, v ? '1' : '0'); } catch (e) {} }
  var auto = { adNo: '', seenAt: 0, lastCount: -1, stable: 0, done: false };

  async function autoTick() {
    if (busy || !autoOn() || !gasUrl()) return;
    var q = loadQ();
    if (q && q.running) return;
    var info = readPage();
    if ((!info.isAd && !info.isEntries) || !info.company) return;
    var key = info.isEntries ? 'entries' : info.adNo;
    if (auto.adNo !== key) auto = { adNo: key, seenAt: Date.now(), lastCount: -1, stable: 0, done: false };
    if (auto.done) return;
    var last = 0;
    try { last = Number(GM_getValue(AUTO_AT + key, 0)) || 0; } catch (e) {}
    if (Date.now() - last < AUTO_MIN_MS) { auto.done = true; return; }
    var cnt = info.isEntries ? info.entries.rows.length : info.daily.rows.length;
    if (cnt === auto.lastCount) auto.stable++; else { auto.stable = 0; auto.lastCount = cnt; }
    var waited = Date.now() - auto.seenAt;
    var ready = cnt > 0 && auto.stable >= 2 && (info.isEntries || !info.daily.expected || cnt >= info.daily.expected);
    if (!ready && waited < 15000) return;
    auto.done = true;
    if (!cnt) return; // 表が画面にないときは保存しない
    try { GM_setValue(AUTO_AT + key, String(Date.now())); } catch (e) {}
    if (info.isEntries) await saveEntries(info, true); else await saveCore(info, true);
  }

  /* ---------- パネル ---------- */

  function el(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text != null) e.textContent = text;
    return e;
  }

  var BTN_CSS = 'display:block;width:100%;padding:7px 6px;font-size:12px;font-weight:700;background:#1a73e8;color:#fff;border:0;border-radius:5px;cursor:pointer;';
  var DONE_CSS = 'background:#1e8e3e;';
  var SUB_CSS = 'display:block;width:100%;margin-top:5px;padding:4px;font-size:11px;font-weight:600;background:#fff;color:#5f6368;border:1px solid #dadce0;border-radius:5px;cursor:pointer;';

  function isMin() { try { return GM_getValue(MIN_KEY, '') === '1'; } catch (e) { return false; } }
  function setMin(v) { try { GM_setValue(MIN_KEY, v ? '1' : ''); } catch (e) {} }
  // 保存した社名タブを開く（タブの gid は GAS が返す。覚えていないときは SHEET_URL）
  function rememberGid(company, gid) {
    try { if (company && gid !== undefined && gid !== null) GM_setValue('airwork_gid_' + company, String(gid)); } catch (e) {}
  }
  // 完了後は管理ページ（全企業の効果一覧）を開く
  function openSheet() {
    if (!getCfg(ADMIN_KEY) && !askAdmin()) return;
    window.open(getCfg(ADMIN_KEY), '_blank');
  }
  function openSheetRaw() {
    if (!sheetUrl() && !askSheet()) return;
    var SHEET_URL = sheetUrl(), url = SHEET_URL, company = extractCompanyName();
    try {
      var g = company ? GM_getValue('airwork_gid_' + company, '') : '';
      if (g) url = SHEET_URL.replace(/#.*$/, '') + '#gid=' + g;
    } catch (e) {}
    window.open(url, '_blank');
  }

  function buildPanel() {
    var p = el('div', 'position:fixed;left:14px;bottom:14px;width:200px;z-index:2147483647;background:#fff;color:#202124;border:2px solid #1a73e8;border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.3);padding:8px;font:11px/1.45 -apple-system,"Hiragino Sans",sans-serif;');
    p.id = PANEL_ID;
    var head = el('div', 'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;');
    head.appendChild(el('div', 'font-weight:700;font-size:11px;color:#1a73e8;', 'Airwork → シート'));
    var tg = el('button', 'border:1px solid #dadce0;background:#fff;color:#5f6368;border-radius:4px;width:22px;height:20px;font-size:12px;line-height:1;cursor:pointer;padding:0;', '–');
    tg.id = PANEL_ID + '-tg';
    tg.title = '縮小／元に戻す';
    tg.onclick = function () { setMin(!isMin()); render(readPage()); };
    var gear = el('button', 'border:1px solid #dadce0;background:#fff;color:#5f6368;border-radius:4px;width:22px;height:20px;font-size:12px;line-height:1;cursor:pointer;padding:0;margin-left:auto;', '⚙');
    gear.title = '設定（自動保存・URL・再保存）';
    var tools = el('div', 'display:flex;gap:4px;'); tools.appendChild(gear); tools.appendChild(tg);
    head.appendChild(tools);
    var body = el('div', ''); body.id = PANEL_ID + '-body';
    var info = el('div', 'white-space:pre-line;font-size:11px;margin-bottom:6px;'); info.id = PANEL_ID + '-info';
    var btn = el('button', BTN_CSS, ''); btn.id = PANEL_ID + '-btn';
    var res = el('div', 'white-space:pre-line;font-size:11px;margin-top:6px;font-weight:600;'); res.id = PANEL_ID + '-res';
    var sub = el('button', SUB_CSS, ''); sub.id = PANEL_ID + '-sub';
    var autoRow = el('label', 'display:flex;align-items:center;gap:5px;margin-top:6px;font-size:11px;color:#5f6368;cursor:pointer;');
    var cb = document.createElement('input'); cb.type = 'checkbox'; cb.id = PANEL_ID + '-auto'; cb.checked = autoOn();
    cb.onchange = function () { setAuto(cb.checked); if (cb.checked) auto.done = false; };
    autoRow.appendChild(cb); autoRow.appendChild(document.createTextNode('開いたら自動保存'));
    var cfgRow = el('div', 'display:flex;gap:6px;margin-top:6px;');
    var CFG_CSS = 'flex:1;padding:2px 0;font-size:10px;background:none;border:0;color:#5f6368;text-decoration:underline;cursor:pointer;';
    var b1 = el('button', CFG_CSS, 'GAS URLを変更'); b1.onclick = function () { if (askGas()) render(readPage()); };
    var b2 = el('button', CFG_CSS, 'シートURLを変更'); b2.onclick = function () { askSheet(); };
    var b5 = el('button', CFG_CSS, '管理ページURLを変更'); b5.onclick = function () { askAdmin(); };
    var b3 = el('button', CFG_CSS, '業種・職種を変更');
    b3.onclick = async function () {
      var co = readPage().company;
      if (!co) { alert('社名が判定できる画面（広告の詳細など）で操作してください'); return; }
      var p = await openProfileDialog(co, loadProf(co));
      if (p) { try { await saveProfile(co, p); } catch (e) { alert('保存できませんでした：' + e.message); } }
    };
    cfgRow.style.flexWrap = 'wrap';
    cfgRow.appendChild(b1); cfgRow.appendChild(b2); cfgRow.appendChild(b3); cfgRow.appendChild(b5);
    var re = el('button', SUB_CSS, ''); re.id = PANEL_ID + '-re';
    var set = el('div', 'display:none;margin-top:6px;border-top:1px solid #e8eaed;padding-top:4px;'); set.id = PANEL_ID + '-set';
    set.appendChild(re); set.appendChild(autoRow); set.appendChild(cfgRow);
    gear.onclick = function () { set.style.display = set.style.display === 'none' ? 'block' : 'none'; };
    body.appendChild(info); body.appendChild(btn); body.appendChild(res); body.appendChild(sub); body.appendChild(set);
    p.appendChild(head); p.appendChild(body);
    document.body.appendChild(p);
    return p;
  }

  function setBtn(btn, label, handler, disabled, css) {
    btn.style.cssText = (btn.id.slice(-4) === '-sub' ? SUB_CSS : BTN_CSS) + (css || '');
    btn.textContent = label;
    btn.onclick = handler;
    btn.disabled = !!disabled;
    btn.style.opacity = disabled ? '.55' : '1';
    btn.style.display = label ? 'block' : 'none';
  }

  function summaryText(q) {
    var ok = q.results.filter(function (r) { return r.ok; }).length;
    var ng = q.results.filter(function (r) { return !r.ok; });
    var dups = q.results.filter(function (r) { return r.ok && /データ：更新/.test(r.msg); }).length;
    var t = (q.cancelled ? '中止しました' : '一括保存が終わりました') + '\n成功 ' + ok + '件 ／ 失敗 ' + ng.length + '件（全' + q.items.length + '件）\n新規 ' + (ok - dups) + '件 ／ 上書き ' + dups + '件' + (dups ? '（保存済み）' : '');
    ng.slice(0, 3).forEach(function (r) { t += '\n・' + r.adNo + '：' + r.msg.split('\n')[0]; });
    if (ng.length > 3) t += '\n…ほか' + (ng.length - 3) + '件';
    if (q.rebuildError) t += '\n社名タブの更新に失敗：' + q.rebuildError;
    return t;
  }

  var lostAt = 0;
  function render0(info) {
    var q = loadQ();
    var panel = document.getElementById(PANEL_ID);
    var showQueue = q && q.running;   // 一括保存の実行中だけ、どのページでもパネルを出す（終わったあとは関係するページだけ）
    var pathAd = /\/advertising\/detail\/\d+/.test(location.pathname);   // 広告の詳細ページ（読み込み中でも出したままにする）
    if (!info.isAd && !info.isEntries && !info.isJobs && !info.ads.length && !showQueue && !pathAd) {
      // 画面の書き換えの途中で一瞬読み取れなくなっても、すぐには消さない（点滅の防止）
      if (panel) {
        if (!lostAt) lostAt = Date.now();
        if (Date.now() - lostAt < 4000) { setTimeout(function () { schedule(); }, 1200); return; }
        panel.remove();
      }
      return;
    }
    lostAt = 0;
    if (!panel) panel = buildPanel();
    var infoEl = document.getElementById(PANEL_ID + '-info');
    var btn = document.getElementById(PANEL_ID + '-btn');
    var res = document.getElementById(PANEL_ID + '-res');
    var sub = document.getElementById(PANEL_ID + '-sub');
    var body = document.getElementById(PANEL_ID + '-body');
    var tg = document.getElementById(PANEL_ID + '-tg');
    var mini = isMin();
    body.style.display = mini ? 'none' : 'block';
    tg.textContent = mini ? '＋' : '–';
    panel.style.width = mini ? 'auto' : '200px';
    res.style.color = '#202124';
    res.textContent = '';
    infoEl.style.color = '#202124';
    infoEl.style.fontWeight = '400';
    setBtn(sub, '', null, false);
    var reB = document.getElementById(PANEL_ID + '-re');
    setBtn(reB, '', null, false);

    // GAS の URL が未設定
    if (!gasUrl()) {
      infoEl.textContent = '最初に GAS の URL を入力してください（初回のみ）';
      setBtn(btn, 'GAS URLを入力', function () { if (askGas()) render(readPage()); }, false);
      return;
    }

    // 広告の詳細ページを読み込み中
    if (pathAd && !info.isAd && !info.isEntries && !info.ads.length && !(q && q.running)) {
      infoEl.textContent = '読み込み中…';
      setBtn(btn, '読み込み中…', null, true);
      return;
    }
    // 一括保存の実行中
    if (q && q.running) {
      var cur = q.items[q.idx];
      infoEl.textContent = '一括保存中 ' + Math.min(q.idx + 1, q.items.length) + ' / ' + q.items.length + '\n広告番号：' + (cur ? cur.adNo : '-') + '\nタブは閉じないでください';
      setBtn(btn, '保存中…', null, true);
      setBtn(sub, '中止する', cancelBulk, false);
      return;
    }
    // 一括保存の結果
    if (q && q.done && !info.isAd && !info.isEntries && !info.isJobs) {   // 一括保存の結果は一覧ページだけに出す（広告ページでは再保存できるように）
      infoEl.textContent = summaryText(q);
      var okAny = q.results.some(function (r) { return r.ok; });
      if (okAny) setBtn(btn, '完了　管理ページを開く', openSheet, false, DONE_CSS); else setBtn(btn, '', null, false);
      setBtn(sub, '閉じる', closeSummary, false);
      return;
    }
    // 求人一覧ページ：一覧の求人原稿を保存
    if (info.isJobs) {
      var doneJ = lastResult && lastResult.adNo === 'jobs';
      infoEl.textContent = busy && jobProg ? '原稿を保存中 ' + jobProg + '\nタブは閉じないでください'
        : ['社名：' + (info.company || '判定できません（右上の会社名が見える画面で）'), '求人 ' + info.jobs.length + '件（このページ）'].join('\n');
      setBtn(btn, busy ? '保存中…' : '求人原稿を保存', function () { saveJobList(readPage()); }, busy || !info.company || !info.jobs.length);
      if (doneJ) { res.textContent = lastResult.text; res.style.color = lastResult.ok ? '#1e8e3e' : '#d93025'; }
      return;
    }
    // 応募者一覧ページ
    if (info.isEntries) {
      var en = info.entries;
      var doneE = lastResult && lastResult.adNo === 'entries' && lastResult.ok;
      if (doneE) {
        infoEl.textContent = '応募者 ' + lastResult.count + '件を保存（' + lastResult.time + '）';
        infoEl.style.color = '#1e8e3e';
        infoEl.style.fontWeight = '600';
        setBtn(btn, '完了　管理ページを開く', openSheet, false, DONE_CSS);
        setBtn(reB, '再保存', function () { saveEntries(readPage(), false); }, busy, SUB_CSS);
        return;
      }
      infoEl.textContent = [
        '社名：' + (info.company || '判定できません（右上の会社名が見える画面で）'),
        '応募者 ' + en.rows.length + '件' + (en.total > en.rows.length ? '（全' + en.total + '件中。次のページも保存）' : '')
      ].join('\n');
      setBtn(btn, busy ? '保存中…' : '応募者をシートに保存', function () { saveEntries(readPage(), false); }, busy || !info.company);
      if (lastResult && lastResult.adNo === 'entries') {
        res.textContent = lastResult.text;
        res.style.color = '#d93025';
      }
      return;
    }
    // 広告詳細ページ
    if (info.isAd) {
      var d = info.daily, m = info.meta;
      var done = lastResult && lastResult.adNo === info.adNo && lastResult.ok;
      if (done) {
        // 保存完了：表示を最小限にして、ボタンはシートを開く
        var dup = lastResult.action === '更新';
        var line = lastResult.auto
          ? (dup ? '自動で最新に更新しました' : '自動で新規に保存しました')
          : (dup ? '⚠ 保存済みのため上書きしました' : '新規に保存しました');
        infoEl.textContent = '広告 ' + info.adNo + '：' + lastResult.count + '日分を' + (dup ? '更新' : '保存') + '（' + lastResult.time + '）';
        infoEl.style.color = (dup && !lastResult.auto) ? '#b06000' : '#1e8e3e';
        infoEl.style.fontWeight = '600';
        setBtn(btn, '完了　管理ページを開く', openSheet, false, DONE_CSS);
        res.textContent = String(lastResult.text || '').split('\n').filter(function (x) { return /^原稿|^拠点/.test(x); }).join('\n');
        setBtn(reB, '再保存', saveOne, busy, SUB_CSS);
        return;
      }
      var period = m.start_date ? m.start_date + '〜' + m.end_date + (m.status ? '（' + m.status + '）' : '') : '取得できず';
      infoEl.textContent = [
        '社名：' + (info.company || '判定できません（右上の会社名が見える画面で）'),
        '広告 ' + info.adNo + '　' + (d.rows.length ? '日別 ' + d.rows.length + '日分' : '日別なし')
      ].join('\n');
      setBtn(btn, busy ? '保存中…' : 'シートに保存', saveOne, busy || !info.company);
      if (lastResult && lastResult.adNo === info.adNo) {
        res.textContent = lastResult.text;
        res.style.color = '#d93025';
      }
      return;
    }
    // 広告一覧ページ
    var nos = info.ads.slice(0, 4).map(function (a) { return a.adNo; }).join('、') + (info.ads.length > 4 ? ' …' : '');
    infoEl.textContent = '広告一覧：' + info.ads.length + '件（' + nos + '）';
    setBtn(btn, '全' + info.ads.length + '件をまとめて保存', startBulk, false);
  }

  /* 診断表示は廃止（5.8）。以前の版で出した左下の黄色い表示が残っていれば消す */
  function dbg() {
    try { var d = document.getElementById('airwork-gs-dbg'); if (d) d.remove(); } catch (e) {}
  }
  var EMPTY = { isJobs: false, jobs: [], isEntries: false, entries: null, isAd: false, adNo: '', name: '', company: null, meta: { start_date: '', end_date: '', status: '' }, daily: { rows: [], total: null, expected: 0 }, ads: [] };
  // 有料広告のページでは、画面の書き換え中に一瞬読めなくなっても直前の表示を保つ（ボタンの点滅防止）
  var good = { path: '', info: null };
  function readPage() {
    var i = readPage1();
    var adPath = /^\/advertising/.test(location.pathname);
    var ok = i.isAd || i.isEntries || i.isJobs || i.ads.length;
    if (ok) { good = { path: location.pathname, info: i }; return i; }
    if (adPath && good.info && good.path === location.pathname) return good.info;
    return i;
  }
  function readPage1() {
    try { return readPage0(); } catch (e) { dbg('v7.4 読み取りエラー：' + (e && e.message), true); console.error('[Airwork GS]', e); return EMPTY; }
  }
  function render(info) {
    try {
      render0(info);
      dbg();
    } catch (e) { dbg('v7.4 表示エラー：' + (e && e.message), true); console.error('[Airwork GS]', e); }
  }

  var timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(function () { timer = null; if (!busy) render(readPage()); }, 300);
  }

  render(readPage());
  new MutationObserver(function (muts) {
    for (var i = 0; i < muts.length; i++) {
      var t = muts[i].target;
      var node = t.nodeType === 1 ? t : t.parentElement;
      if (!(node && node.closest && node.closest('#' + PANEL_ID))) { schedule(); return; }
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  setInterval(function () { if (!busy) render(readPage()); }, 2000);
  setInterval(bulkTick, 1000);
  setInterval(autoTick, 1000);

  console.log('[Airwork → Google Sheets] v7.4 loaded');
})();
