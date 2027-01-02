(() => {
  'use strict';

  const CFG = window.APP_CONFIG || {};
  const DEMO = new URLSearchParams(location.search).has('demo');
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets/';
  const PAGE_SIZE = 150;
  const STALE_MS = 5 * 60 * 1000;

  const $ = (id) => document.getElementById(id);
  const state = {
    tab: 'home',
    data: null,          // { accounts, categories, txns, netWorthStart }
    loadedAt: 0,
    loading: false,
    search: '',
    account: '',
    month: '',           // 'YYYY-MM' on the Transactions screen; '' means all months
    sort: 'date',
    limit: PAGE_SIZE,
    editing: null,
    budgetCat: null,     // category open on the Budget screen, if any
    countUp: false,      // animate the big figures on the next render
    chartFull: false,    // full spending chart open on the Budget screen
    chartOpen: null,     // category expanded in the full chart
    review: null,        // review queue state while it's open
    fullHistory: false,  // true once older-than-13-months history has been loaded
    filtersOpen: false,
    showHealthy: false,
    chartRange: 'month',
    chartScope: 'all',
    goalEditing: null,
    show: '',            // Transactions view: '' all, 'uncat', 'asked'
    picking: false,
    pendingAsk: false,
    splitting: null,
    back: {},            // per tab: the pages to return to, newest last (see leaveFor)
    manualEditing: null, // manual account open in the value form     // transaction open in the split form   // Ask toggle in the open transaction panel, not saved until ✓
    budgetMonth: '',     // 'YYYY-MM' picked on the Budget screen; '' means this month
    connBank: null,      // bank open on the Connections screen, if any
    deleting: false,
    fixing: false,
    ruleBusy: null,
    insView: 'forecast', // Insights: which of its five screens is open
    insMonth: '',        // month picked on Compare and Trends; '' means this month
    insSpan: 'now',      // Trends shows: 'month' (insMonth), a year, or '' for the last 12 months; 'now' = this year
    insPeriod: 'month',  // Compare shows a 'month' or a 'year'
    insWorth: '',        // Net worth shows a year, or '' for the last 24 months
    insAgainst: 'last',  // Compare against: 'last', 'year', 'avg' or 'budget'
    insBy: 'cat',        // Compare by 'cat' or 'merchant'
    insTarget: { cat: '' }, // Trends: { cat, merchant, acct }; an empty cat means all spending
    insPick: '',         // month tapped in a chart
    insPlan: 'month',    // Budget by month on Year shows figures for a 'month', the year to date ('ytd') or the whole 'year'
    insYear: '',         // year picked on Compare and Year; '' means this year
    insOpen: {},         // long lists shown in full: { compare, vendors, txns, bills }
    insPaid: false,      // paid bills listed
    budgetView: 'month', // Budget shows one 'month' or the whole 'year' of budgets
    budgetYear: '',      // year picked in the year view; '' means this year
    budgetEditing: null, // { cat, year } open in the budget form
    insWorthView: '',    // Net worth shows '' (overview), 'grow' (investments) or 'debts'
    insPocket: {},       // accounts opened on Investments and Debts
    insEvents: false,    // Trips: the year's event plan is open
    insTrip: 0,          // Trips: the open trip's row on the Trips tab, or 0 for the list
    eventEditing: null,  // event open in the event form
    tripEditing: null,   // trip open in the trip form
    billsOnly: '',       // Bills: '' shows every regular charge, 'subs' only subscriptions
    whatIfPick: '',      // category shown in the What if picker
    whatIf: {},          // category -> monthly amount being tried out, never saved
  };

  // ---------- Formatting helpers ----------

  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const money0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const fmt = (n) => money.format(n).replace('-', '−');
  const fmt0 = (n) => money0.format(Math.round(n) || 0).replace('-', '−');

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function localKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // Google Sheets dates arrive as serial numbers (days since 1899-12-30).
  function toDateKey(v) {
    if (typeof v === 'number' && isFinite(v)) {
      return new Date((Math.floor(v) - 25569) * 86400000).toISOString().slice(0, 10);
    }
    if (typeof v === 'string' && v.trim()) {
      const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
      if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
      const d = new Date(v);
      if (!isNaN(d)) return localKey(d);
    }
    return '';
  }

  function dayLabel(key) {
    const today = new Date();
    const yest = new Date(today); yest.setDate(today.getDate() - 1);
    if (key === localKey(today)) return 'Today';
    if (key === localKey(yest)) return 'Yesterday';
    const [y, m, d] = key.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    const opts = { weekday: 'short', month: 'short', day: 'numeric' };
    if (y !== today.getFullYear()) opts.year = 'numeric';
    return date.toLocaleDateString('en-US', opts);
  }

  function ago(ms) {
    const mins = Math.round((Date.now() - ms) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    return `${Math.round(mins / 60)} hr ago`;
  }

  const truthy = (v) => v === true || /^(true|yes|hide|hidden|x)$/i.test(String(v ?? '').trim());
  const colLetter = (i) => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

  // ---------- Auth (Google OAuth, redirect flow) ----------
  // The access token lives only in this browser session and expires after about an hour.

  const TOKEN_KEY = 'pf_token';
  const STATE_KEY = 'pf_oauth_state';
  const RETURNING_KEY = 'pf_returning';
  const HINT_KEY = 'pf_login_hint';   // which Google account was used, so silent sign-in never has to ask
  const AUTHUSER_KEY = 'pf_authuser'; // Google's own index for that account on this phone (fallback hint)
  const LAST_SILENT_KEY = 'pf_last_silent'; // what the last automatic sign-in attempt came back with

  const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');

  function getToken() {
    try {
      const t = JSON.parse(sessionStorage.getItem(TOKEN_KEY));
      if (t && t.exp > Date.now() + 60000) return t.value;
    } catch (_) { /* ignore */ }
    return null;
  }

  function clearToken() {
    try { sessionStorage.removeItem(TOKEN_KEY); } catch (_) { /* ignore */ }
  }

  // The sign-in redirect reloads the page, so remember which screen and filters were open.
  const UI_KEY = 'pf_ui';
  function saveUi() {
    try {
      sessionStorage.setItem(UI_KEY, JSON.stringify({
        tab: state.tab, budgetMonth: state.budgetMonth, budgetView: state.budgetView, budgetYear: state.budgetYear, month: state.month, account: state.account, sort: state.sort,
        insView: state.insView, insTrip: state.insTrip, insMonth: state.insMonth, insSpan: state.insSpan, insYear: state.insYear, insPeriod: state.insPeriod, insWorthView: state.insWorthView, insTarget: state.insTarget,
        budgetCat: state.budgetCat, chartFull: state.chartFull, connBank: state.connBank, show: state.show, back: state.back,
      }));
    } catch (_) { /* ignore */ }
  }
  function restoreUi() {
    try {
      const ui = JSON.parse(sessionStorage.getItem(UI_KEY) || 'null');
      sessionStorage.removeItem(UI_KEY);
      if (ui && TITLES[ui.tab]) Object.assign(state, ui);
    } catch (_) { /* ignore */ }
    $('tx-sort').value = state.sort;
  }

  function startSignIn(silent) {
    // With no connection the redirect would leave the app for a Google page that can't load.
    if (navigator.onLine === false) {
      if (state.data) showBanner("You're offline. These numbers may be out of date.", 'Reconnect', () => startSignIn(silent));
      else showSignIn("You're offline. Connect to the internet, then sign in.");
      return;
    }
    saveUi();
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(STATE_KEY, nonce);
    const params = new URLSearchParams({
      client_id: CFG.clientId,
      redirect_uri: redirectUri(),
      response_type: 'token id_token',   // the id_token carries the account's email, used as next time's hint
      scope: 'openid email ' + SCOPE,
      nonce,
      include_granted_scopes: 'true',
      state: nonce,
    });
    if (silent) params.set('prompt', 'none');
    const hint = localStorage.getItem(HINT_KEY), au = localStorage.getItem(AUTHUSER_KEY);
    if (hint) params.set('login_hint', hint);
    if (au) params.set('authuser', au);
    localStorage.setItem(LAST_SILENT_KEY, silent ? 'tried' : '');
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + params);
  }

  // Returns { ok: true } after a successful sign-in redirect, { error } on failure, or null if not a redirect.
  function handleRedirect() {
    const hash = location.hash.slice(1);
    if (!/(^|&)(access_token|error)=/.test(hash)) return null;
    history.replaceState(null, '', location.pathname + location.search);
    const p = new URLSearchParams(hash);
    const expected = localStorage.getItem(STATE_KEY);
    localStorage.removeItem(STATE_KEY);
    if (!expected || p.get('state') !== expected) return { error: "Sign-in couldn't be verified. Try again." };
    const err = p.get('error');
    if (localStorage.getItem(LAST_SILENT_KEY) === 'tried') localStorage.setItem(LAST_SILENT_KEY, err || 'ok');
    if (err) {
      if (['interaction_required', 'login_required', 'consent_required'].includes(err)) return { error: null, needsTap: true };
      localStorage.removeItem(HINT_KEY);   // a real failure: next time let Google show its account list
      return { error: err === 'access_denied' ? 'Sign-in was cancelled.' : 'Sign-in failed. Try again.' };
    }
    if (!(p.get('scope') || '').includes(SCOPE)) {
      return { error: 'The app needs permission to use your Google Sheets. Sign in again and allow access.' };
    }
    sessionStorage.setItem(TOKEN_KEY, JSON.stringify({
      value: p.get('access_token'),
      exp: Date.now() + Number(p.get('expires_in') || 3600) * 1000,
    }));
    localStorage.setItem(RETURNING_KEY, '1');
    if (p.get('authuser') !== null) localStorage.setItem(AUTHUSER_KEY, p.get('authuser'));
    // Remember the account straight from the sign-in response (email or ID), so the
    // automatic sign-in never has to ask which account next time.
    const who = accountFromIdToken(p.get('id_token'));
    if (who) localStorage.setItem(HINT_KEY, who);
    else rememberAccount(p.get('access_token'));
    return { ok: true };
  }

  function accountFromIdToken(jwt) {
    try {
      const body = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      return body.email || body.sub || null;
    } catch (_) { return null; }
  }

  // Asks Google which account this token belongs to (its ID only, no email or name) and keeps
  // that so later sign-ins can skip the "choose an account" screen.
  async function rememberAccount(token) {
    try {
      const res = await fetch('https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=' + encodeURIComponent(token), { cache: 'no-store' });
      if (!res.ok) return;
      const info = await res.json();
      if (info.sub) localStorage.setItem(HINT_KEY, info.sub);
    } catch (_) { /* not essential */ }
  }

  class AuthError extends Error {}
  class NeedSheetError extends Error {}

  // The sheet's ID isn't in the public code: each phone is given the sheet's link once.
  const SHEET_KEY = 'pf_sheet_id';
  const CUTOFF_KEY = 'pf_cutoff_row';   // where the last 13 months end on the Transactions tab (just a row number)
  const sheetId = () => { try { return localStorage.getItem(SHEET_KEY) || CFG.spreadsheetId || ''; } catch (_) { return CFG.spreadsheetId || ''; } };
  function parseSheetId(text) {
    const m = /\/d\/([A-Za-z0-9_-]{20,})/.exec(text) || /^\s*([A-Za-z0-9_-]{25,})\s*$/.exec(text);
    return m ? m[1] : '';
  }

  // ---------- Google Sheets data source ----------

  async function api(path, opts = {}, tries = 0) {
    const token = getToken();
    if (!token) throw new AuthError('Signed out');
    if (!sheetId()) throw new NeedSheetError('No sheet');
    let res;
    try {
      res = await fetch(SHEETS_API + encodeURIComponent(sheetId()) + path, {
        ...opts,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        cache: 'no-store',
      });
    } catch (_) {
      throw new Error(navigator.onLine === false ? 'You’re offline. Pull down to try again when you’re connected.'
        : 'Couldn’t reach Google. Pull down to try again.');
    }
    // Google sometimes answers "busy" (429, its quota resets each minute) or has a hiccup (5xx).
    // Reads are safe to retry: after 2, 5 and 12 seconds.
    if ((res.status === 429 || res.status >= 500) && tries < 3 && (opts.method || 'GET') === 'GET') {
      await new Promise((r) => setTimeout(r, [2000, 5000, 12000][tries]));
      return api(path, opts, tries + 1);
    }
    if (res.status === 429) throw new Error('Google Sheets is busy right now. Wait a minute and try again.');
    if (res.status === 401) { clearToken(); throw new AuthError('Signed out'); }
    if (res.status === 403 || res.status === 404) {
      throw new Error("This Google account doesn't have access to the finances sheet.");
    }
    if (!res.ok) throw new Error(`Google Sheets returned an error (${res.status}). Try again.`);
    return res.json();
  }

  async function batchGet(ranges, render = 'UNFORMATTED_VALUE') {
    const out = [];
    for (let i = 0; i < ranges.length; i += 50) {   // keeps each request URL short
      const q = ranges.slice(i, i + 50).map((r) => 'ranges=' + encodeURIComponent(r)).join('&');
      const json = await api(`/values:batchGet?${q}&valueRenderOption=${render}&dateTimeRenderOption=SERIAL_NUMBER`);
      out.push(...json.valueRanges.map((v) => v.values || []));
    }
    return out;
  }

  const TX_REQUIRED = ['Date', 'Description', 'Amount', 'Category', 'Account'];
  // Tiller's two bank data services write the same card differently: Yodlee "xxxx1234", Plaid "1234".
  // Both become "xxxx1234", so an account moved from one to the other keeps its whole history.
  const maskNumber = (v) => { const n = String(v ?? '').trim(); return /^\d{4}$/.test(n) ? `xxxx${n}` : n; };

  const TX_OPTIONAL = ['Transaction ID', 'Full Description', 'Date Added', 'Note', 'Reviewed', 'Account #', 'Ask'];
  const GOALS_TAB = 'Goals';
  const GOAL_HEADERS = ['Goal', 'Target', 'Target Date', 'Account #', 'Account'];
  const TRIPS_TAB = 'Trips';
  const EVENTS_TAB = /^\d{4} Events$/;   // the yearly plan of events and what they need; read only
  const TRIP_HEADERS = ['Trip', 'First Day', 'Last Day', 'Added (Transaction IDs)', 'Left Out (Transaction IDs)'];
  // Kept by the app next to each trip, so old trips can still be read once their transactions aren't loaded.
  const TRIP_SAVED = ['Total', 'Days', 'Per Day', 'Paid From Savings', 'Transactions', 'By Category', 'Transaction List', 'Saved On'];
  const CARRY_SETTING = 'Carry-over categories';
  const CARRY_NOTE = 'Categories whose unused budget rolls into the next month, separated by semicolons. Turned on and off in the app (Budget, tap a category).';
  const splitList = (v) => String(v ?? '').split(';').map((x) => x.trim()).filter(Boolean);
  // The app loads the last 13 months (this month plus the 12 before it) unless older history is asked for.
  // Insights compares whole years, so it reaches back to last January, but never past January 2026 for that.
  const historyStart = () => {
    const d = new Date();
    const months13 = localKey(new Date(d.getFullYear() - 1, d.getMonth(), 1));
    const lastJan = `${d.getFullYear() - 1}-01-01`, floor = `${window.Insights.START}-01`;
    const forYears = lastJan > floor ? lastJan : floor;
    return months13 < forYears ? months13 : forYears;
  };
  const LOG_TAB = 'Removed Duplicates';
  const ALERTS_TAB = 'Alerts';
  const RULES_TAB = 'Suggested Rules';
  const SETTINGS_TAB = 'Automation Settings';

  // Duplicate transactions are rows sharing a Transaction ID. A group is "safe" to clean up
  // only when every copy has the same date, amount, account, description and full description,
  // and the copies don't carry two different categories or notes. Anything else goes to "review"
  // and is never deleted by the app. The kept copy is the categorized one (then one with a note), then the one Tiller
  // added first, then the lower one in the sheet (Tiller adds new rows at the top).
  function findDuplicates(txns) {
    const byId = new Map();
    for (const t of txns) {
      if (!t.id) continue;
      if (!byId.has(t.id)) byId.set(t.id, []);
      byId.get(t.id).push(t);
    }
    const same = (a, b) => a.date === b.date && a.amount === b.amount && a.account === b.account &&
      a.desc === b.desc && a.fullDesc === b.fullDesc;
    const safe = [];
    const review = [];
    for (const [id, copies] of byId) {
      if (copies.length < 2) continue;
      const cats = new Set(copies.map((t) => t.category).filter(Boolean));
      const notes = new Set(copies.map((t) => t.note || '').filter(Boolean));
      const keep = copies.slice().sort((a, b) =>
        (b.category ? 1 : 0) - (a.category ? 1 : 0) ||
        (b.note ? 1 : 0) - (a.note ? 1 : 0) ||
        (a.added ?? Infinity) - (b.added ?? Infinity) ||
        b.row - a.row)[0];
      // The kept copy must hold the note, or deleting the others would lose it.
      const identical = cats.size <= 1 && notes.size <= 1 && (!notes.size || !!keep.note) && copies.every((t) => same(t, copies[0]));
      (identical ? safe : review).push({ id, keep, remove: copies.filter((t) => t !== keep), copies });
    }
    return { safe, review };
  }

  // The monthly budget columns on the Categories tab ("Jan 2026", …), found by heading.
  function budgetColumns(headings) {
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const out = [];
    headings.forEach((h, i) => {
      const m = /^([A-Za-z]{3})\w*\s+(\d{4})$/.exec(String(h).trim());
      const mi = m ? MONTHS.indexOf(m[1][0].toUpperCase() + m[1].slice(1, 3).toLowerCase()) : -1;
      if (mi >= 0) out.push({ key: `${m[2]}-${String(mi + 1).padStart(2, '0')}`, i });
    });
    return out;
  }

  const sheetSource = {
    txCols: null,

    async load(opts = {}) {
      // Which tabs exist (the automation tabs are optional).
      const meta = await api('?fields=sheets.properties(sheetId,title,gridProperties.columnCount)');
      this.sheetIds = Object.fromEntries(meta.sheets.map((x) => [x.properties.title, x.properties.sheetId]));
      const txGrid = (meta.sheets.find((x) => x.properties.title === 'Transactions') || {}).properties;
      const has = (t) => t in this.sheetIds;

      const [txH, acH, catH, bhH] = (await batchGet([
        'Transactions!1:1', 'Accounts!1:1', 'Categories!1:1', "'Balance History'!1:1",
      ], 'FORMATTED_VALUE')).map((v) => v[0] || []);

      // Ask column: added at the far right the first time (Tiller ignores extra columns).
      const missing = ['Ask'].filter((n) => !txH.includes(n));
      if (missing.length && txGrid) {
        try {
          // Use the first column right of the headings, unless something is already in it;
          // then add a brand-new column at the far right instead.
          const cols = txGrid.gridProperties.columnCount;
          let at = txH.length;
          if (at < cols) {
            const [below] = await batchGet([`Transactions!${colLetter(at)}2:${colLetter(at)}`]);
            if (below.some((r) => String(r[0] ?? '').trim() !== '')) at = cols;
          }
          const extra = at + missing.length - cols;
          if (extra > 0) {
            await api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: [
              { appendDimension: { sheetId: txGrid.sheetId, dimension: 'COLUMNS', length: extra } }] }) });
          }
          await api(`/values/${encodeURIComponent(`Transactions!${colLetter(at)}1`)}?valueInputOption=RAW`, {
            method: 'PUT', body: JSON.stringify({ values: [missing] }),
          });
          while (txH.length < at) txH.push('');
          txH.push(...missing);
        } catch (e) {
          if (e instanceof AuthError) throw e;
          // View-only access or a busy moment: carry on without the Ask column this time.
        }
      }

      // Transactions: find the columns we need by their headings.
      const tx = {};
      for (const name of [...TX_REQUIRED, ...TX_OPTIONAL]) {
        const i = txH.indexOf(name);
        if (i < 0 && TX_REQUIRED.includes(name)) throw new Error(`Couldn't find the "${name}" column on the Transactions tab.`);
        tx[name] = i < 0 ? null : colLetter(i);
      }
      this.txCols = tx;
      this.txHeaders = txH;

      // Find the last row that belongs to the last 13 months, so older rows aren't downloaded.
      // (If the sheet isn't sorted by date, this simply loads everything.)
      const cutoff = opts.full ? null : historyStart();
      let lastRow = null, hasOlder = false;
      if (cutoff) ({ lastRow, hasOlder } = await this.findCutoffRow(tx.Date, cutoff));
      const txRanges = this.txRanges(lastRow);

      // Categories: name, group, type, hidden flag, plus every monthly budget column ("Jan 2025", "Feb 2025", …).
      const now = new Date();
      const catNeed = ['Category', 'Group', 'Type', 'Hide From Reports'];
      const catIdx = catNeed.map((n) => catH.indexOf(n));
      if (catIdx[0] < 0) throw new Error("Couldn't find the Category column on the Categories tab.");
      const budgetCols = budgetColumns(catH);
      const catRanges = [...catIdx.filter((i) => i >= 0), ...budgetCols.map((b) => b.i)]
        .map((i) => `Categories!${colLetter(i)}2:${colLetter(i)}`);

      const acRange = `Accounts!A2:${colLetter(Math.max(acH.length - 1, 0))}`;

      const bhNeed = ['Date', 'Account ID', 'Balance'];
      const bhIdx = bhNeed.map((n) => bhH.indexOf(n));
      const bhRanges = bhIdx.every((i) => i >= 0) ? bhIdx.map((i) => `'Balance History'!${colLetter(i)}2:${colLetter(i)}`) : [];

      const eventsTab = Object.keys(this.sheetIds).filter((t) => EVENTS_TAB.test(t)).sort().pop();
      const extraRanges = [
        has(ALERTS_TAB) ? `'${ALERTS_TAB}'!A2:E41` : null,
        has(RULES_TAB) ? `'${RULES_TAB}'!A2:E` : null,
        has(SETTINGS_TAB) ? `'${SETTINGS_TAB}'!A2:B120` : null,
        has(GOALS_TAB) ? `'${GOALS_TAB}'!A2:E` : null,
        has(TRIPS_TAB) ? `'${TRIPS_TAB}'!A1:M` : null,
        eventsTab ? `'${eventsTab}'!A1:W120` : null,
      ];
      const all = await batchGet([...txRanges, ...catRanges, acRange, ...bhRanges, ...extraRanges.filter(Boolean)]);
      let x = all.length - extraRanges.filter(Boolean).length;
      const alertRows = extraRanges[0] ? all[x++] : [];
      const ruleRows = extraRanges[1] ? all[x++] : [];
      const settingRows = extraRanges[2] ? all[x++] : [];
      const goalRows = extraRanges[3] ? all[x++] : [];
      const tripRows = extraRanges[4] ? all[x++] : [];
      const events = extraRanges[5] ? window.Insights.parseEvents(all[x++], eventsTab.slice(0, 4), toDateKey) : null;
      const setting = (name) => String((settingRows.find((r) => String(r[0] ?? '').trim() === name) || [])[1] ?? '');
      // Optional: which categories are fixed bills (left out of the "Everyday" chart and of pace checks).
      const fixedCats = setting('Fixed bill categories').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);
      const ignore = setting('Ignore accounts for connection alerts').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean);
      // Savings targets, and the rates and contributions behind the Net worth projections.
      const savings = window.Insights.parseTargets(setting('Monthly summary: savings targets'));
      const carry = window.Insights.parseCarry(setting(CARRY_SETTING));
      const typed = parseFloat(setting('Investment growth rate (%)'));
      const rate = typed > 0 && typed < 0.3 ? typed * 100 : typed;   // Sheets stores a typed "7%" as 0.07
      const growth = { rate: isFinite(rate) ? rate : 7, invest: window.Insights.parsePlans(setting('Investment contributions')), loans: window.Insights.parsePlans(setting('Loan payments')) };
      // Optional header photos: "Photo: Accounts" etc. on the Automation Settings tab (direct https image links).
      const photos = {};
      for (const k of ['Accounts', 'Budget', 'Insights', 'Transactions', 'Connections']) {
        const u = setting('Photo: ' + k).trim();
        if (/^https:\/\/[^\s"'()<>]+$/i.test(u)) photos[k.toLowerCase()] = u;
      }
      // Optional link on Insights > Trips to a Google Sheet kept elsewhere. It lives in the sheet because this repo is public.
      const linked = setting('Trips: Google Sheet link').trim();
      const tripsLink = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[^\s"'()<>]+$/i.test(linked) ? linked : '';
      const txns = this.parseTransactions(all.slice(0, txRanges.length)).filter((t) => !cutoff || t.date >= cutoff);
      let k = txRanges.length;
      const catColsData = catIdx.map((i) => (i >= 0 ? all[k++].map((r) => r[0]) : []));
      const budgetData = budgetCols.map((b) => ({ key: b.key, vals: all[k++].map((r) => r[0]) }));
      const acRows = all[k++];
      const bhCols = bhRanges.length ? [all[k++], all[k++], all[k++]].map((rows) => rows.map((r) => r[0])) : null;

      // Categories
      const [cName, cGroup, cType, cHide] = catColsData;
      const categories = [];
      for (let i = 0; i < cName.length; i++) {
        // Keep the exact name, trailing spaces included: Tiller matches category names exactly,
        // so "Electricity " and "Electricity" are different categories to it.
        const name = String(cName[i] ?? '');
        if (!name.trim()) continue;
        categories.push({
          name,
          group: String(cGroup[i] ?? '').trim() || 'Other',
          type: String(cType[i] ?? '').trim(),
          hidden: truthy(cHide[i]),
          budgets: Object.fromEntries(budgetData.map((b) => [b.key, Math.abs(Number(b.vals[i]) || 0)])),
        });
      }

      // Accounts. Tiller's Accounts tab holds two separate lists side by side:
      // your settings on the left (A–D) and Tiller's account data on the right,
      // in a different row order. The right-hand list already reflects your
      // Class, Group and Hide choices, so only that list is read.
      const R = (n) => acH.lastIndexOf(n);
      const accounts = [];
      for (const r of acRows) {
        const name = String(r[R('Account')] ?? '').trim();
        if (!name) continue;
        const type = String(r[R('Type')] ?? '').toLowerCase();
        const cls = String(r[R('Class')] ?? '');
        const liability = /liab/i.test(cls) || (!cls && /credit|loan|mortgage/.test(type));
        const raw = Number(r[R('Last Balance')]) || 0;
        accounts.push({
          id: String(r[R('Account Id')] ?? ''),
          name,
          number: maskNumber(r[R('Account #')]),
          institution: String(r[R('Institution')] ?? '').trim(),
          type,
          liability,
          group: String(r[R('Group')] ?? '').trim() || defaultGroup(type, liability),
          hidden: truthy(r[R('Hide')]),
          balance: liability ? -Math.abs(raw) : raw,
          updated: toDateKey(r[R('Last Update')]),
        });
      }

      // Net worth at the start of this month, from Balance History.
      let netWorthStart = null;
      if (bhCols) {
        const monthStart = localKey(new Date(now.getFullYear(), now.getMonth(), 1));
        const latest = {};
        const [bDate, bId, bBal] = bhCols;
        for (let i = 0; i < bDate.length; i++) {
          const d = toDateKey(bDate[i]);
          const id = String(bId[i] ?? '');
          if (!d || !id || d >= monthStart) continue;
          if (!latest[id] || latest[id].d < d) latest[id] = { d, v: Number(bBal[i]) || 0 };
        }
        // Accounts with no balance before this month (for example one reconnected to a new
        // Tiller connection mid-month) count as unchanged, not as new money.
        let sum = 0, found = 0;
        for (const a of accounts) {
          if (a.hidden) continue;
          if (!latest[a.id]) { sum += a.balance; continue; }
          sum += a.liability ? -Math.abs(latest[a.id].v) : latest[a.id].v;
          found++;
        }
        if (found) netWorthStart = sum;
      }

      // How often each account usually updates, so To do can flag a daily bank the day it stops.
      if (bhCols) {
        const rh = updateRhythm(bhCols[0].map((d, i) => ({ d: toDateKey(d), id: String(bhCols[1][i] ?? '') })), localKey(now));
        for (const a of accounts) Object.assign(a, rh[a.id] || {});
      }

      // Each account's balance about 90 days ago, to judge whether savings goals are on pace.
      const balAgo = {};
      if (bhCols) {
        const cutoff90 = localKey(new Date(Date.now() - 90 * 86400000));
        const best = {};
        const [bDate, bId, bBal] = bhCols;
        for (let i = 0; i < bDate.length; i++) {
          const d = toDateKey(bDate[i]);
          const id = String(bId[i] ?? '');
          if (!d || !id || d > cutoff90) continue;
          if (!best[id] || best[id].d < d) best[id] = { d, v: Number(bBal[i]) || 0 };
        }
        for (const [id, b] of Object.entries(best)) balAgo[id] = b;
      }

      // Month-end net worth for Insights, from the same Balance History columns.
      const netHistory = bhCols ? window.Insights.netWorth(accounts,
        bhCols[0].map((d, i) => ({ d: toDateKey(d), id: String(bhCols[1][i] ?? ''), v: Number(bhCols[2][i]) || 0 })), localKey(now)) : [];

      // Savings goals from the Goals tab.
      const goals = goalRows.map((r, i) => ({
        row: i + 2, name: String(r[0] ?? '').trim(), target: Math.abs(Number(r[1]) || 0),
        date: typeof r[2] === 'number' ? toDateKey(r[2]).slice(0, 7) : String(r[2] ?? '').trim().slice(0, 7),
        number: maskNumber(r[3]),
      })).filter((g) => g.name && g.target);

      // Trips: a name, its dates, and single transactions added or left out by hand.
      const savedCols = String((tripRows[0] || [])[5] ?? '') === TRIP_SAVED[0];
      const trips = tripRows.slice(1).map((r, i) => ({ row: i + 2, saved: savedCols ? r.slice(5, 13) : [], name: String(r[0] ?? '').trim(), start: toDateKey(r[1]), end: toDateKey(r[2]), added: splitList(r[3]), out: splitList(r[4]) }))
        .filter((t) => t.name && t.start && t.end && t.start <= t.end);

      // Alerts written by the sheet's automation script (newest first).
      const alerts = alertRows.filter((r) => typeof r[0] === 'number').map((r) => ({
        when: r[0], type: String(r[1] ?? ''), title: String(r[2] ?? ''), message: String(r[3] ?? ''), key: String(r[4] ?? ''),
      }));
      // AutoCat rule suggestions still waiting for a decision.
      const rules = ruleRows.map((r, i) => ({
        row: i + 2, status: String(r[0] ?? '').trim(), category: String(r[1] ?? ''), keyword: String(r[2] ?? '').trim(),
        count: Number(r[3]) || 0, uncategorized: Number(r[4]) || 0,
      })).filter((r) => !r.status && r.keyword && r.category);

      return { accounts, categories, txns, netWorthStart, netHistory, alerts, rules, ignore, photos, fixedCats, savings, growth, carry, trips, events, tripsLink, hasNote: !!tx.Note, hasReviewed: !!tx.Reviewed,
        historyFrom: cutoff, hasOlder, goals, balAgo, hasAsk: !!tx.Ask };
    },

    txRanges(lastRow) {
      const c = this.txCols;
      return [...TX_REQUIRED, ...TX_OPTIONAL].filter((n) => c[n]).map((n) => `Transactions!${c[n]}2:${c[n]}${lastRow || ''}`);
    },

    parseTransactions(cols) {
      const c = this.txCols;
      const data = {};
      let k = 0;
      for (const n of [...TX_REQUIRED, ...TX_OPTIONAL]) if (c[n]) data[n] = cols[k++].map((r) => r[0]);
      const txns = [];
      const len = Math.max(...Object.values(data).map((a) => a.length));
      const str = (n, i) => (data[n] ? String(data[n][i] ?? '') : '');
      for (let i = 0; i < len; i++) {
        const date = toDateKey(data.Date[i]);
        const amount = Number(data.Amount[i]);
        if (!date || !isFinite(amount)) continue;
        txns.push({
          row: i + 2,
          id: str('Transaction ID', i),
          date,
          desc: str('Description', i),
          fullDesc: str('Full Description', i),
          amount,
          category: str('Category', i),
          account: str('Account', i),
          number: maskNumber(str('Account #', i)),
          added: data['Date Added'] && typeof data['Date Added'][i] === 'number' ? data['Date Added'][i] : null,
          note: str('Note', i),
          reviewed: str('Reviewed', i).trim() !== '',
          ask: str('Ask', i).trim() !== '',
        });
      }
      return txns;
    },

    // Deletes duplicate copies for the given Transaction IDs, carefully:
    //  1. Re-reads the sheet and re-runs the duplicate check, so only copies that are
    //     still exact duplicates right now are touched, and one copy is always kept.
    //  2. Saves a full copy of every row it will delete to the "Removed Duplicates" tab.
    //  3. Re-checks the IDs in those exact rows immediately before deleting them.
    //  4. Deletes bottom-up, then confirms every ID still has its kept copy.
    async deleteDuplicates(ids) {
      const c = this.txCols;
      if (!c['Transaction ID']) throw new Error("Your Transactions tab has no Transaction ID column, so duplicates can't be checked.");
      const wanted = new Set(ids);

      const fresh = this.parseTransactions(await batchGet(this.txRanges()));
      // At most 200 rows per tap keeps each request small; tap again for more.
      const targets = findDuplicates(fresh).safe.filter((g) => wanted.has(g.id)).flatMap((g) => g.remove).slice(0, 200);
      if (!targets.length) throw new Error('Those duplicates are already gone or have changed. Nothing was deleted.');

      const meta = await api('?fields=sheets.properties(sheetId,title)');
      const txSheet = meta.sheets.find((s) => s.properties.title === 'Transactions');
      if (!txSheet) throw new Error("Couldn't find the Transactions tab. Nothing was deleted.");

      // Back up the full rows first. RAW keeps every value as plain text.
      const lastCol = colLetter(this.txHeaders.length - 1);
      const idIdx = this.txHeaders.indexOf('Transaction ID');
      const rows = await batchGet(targets.map((t) => `Transactions!A${t.row}:${lastCol}${t.row}`), 'FORMATTED_VALUE');
      rows.forEach((r, i) => {
        if (String(r[0]?.[idIdx] ?? '') !== targets[i].id) throw new Error('The sheet changed while checking. Nothing was deleted. Refresh and try again.');
      });
      if (!meta.sheets.some((s) => s.properties.title === LOG_TAB)) {
        await api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: LOG_TAB } } }] }) });
        await api(`/values/${encodeURIComponent(`'${LOG_TAB}'!A1`)}?valueInputOption=RAW`, {
          method: 'PUT', body: JSON.stringify({ values: [['Removed on', ...this.txHeaders]] }),
        });
      }
      const stamp = new Date().toLocaleString('en-US');
      await api(`/values/${encodeURIComponent(`'${LOG_TAB}'!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
        method: 'POST', body: JSON.stringify({ values: rows.map((r) => [stamp, ...(r[0] || [])]) }),
      });

      // Last check right before deleting: snapshot every Transaction ID; each target row must
      // still hold the expected ID.
      const idCol = c['Transaction ID'];
      const [snap] = await batchGet([`Transactions!${idCol}2:${idCol}`]);
      const snapIds = snap.map((r) => String(r[0] ?? ''));
      targets.forEach((t) => {
        if (snapIds[t.row - 2] !== t.id) throw new Error('The sheet changed while checking. Nothing was deleted. Refresh and try again.');
      });

      const requests = targets.map((t) => t.row).sort((a, b) => b - a).map((row) => ({
        deleteDimension: { range: { sheetId: txSheet.properties.sheetId, dimension: 'ROWS', startIndex: row - 1, endIndex: row } },
      }));
      await api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests }) });

      // Confirm exactly the target rows went: the ID column must equal the snapshot minus them.
      const [after] = await batchGet([`Transactions!${idCol}2:${idCol}`]);
      const present = new Set(after.map((r) => String(r[0] ?? '')));
      const missing = [...new Set(targets.map((t) => t.id))].filter((id) => !present.has(id));
      if (missing.length) {
        throw new Error(`Deleted, but ${missing.length} transaction${missing.length === 1 ? ' is' : 's are'} now missing entirely. Copies are saved in the ${LOG_TAB} tab of your sheet.`);
      }
      const gone = new Set(targets.map((t) => t.row - 2));
      const expected = snapIds.filter((_, i) => !gone.has(i));
      const afterIds = after.map((r) => String(r[0] ?? ''));
      while (expected.length && !expected[expected.length - 1]) expected.pop();
      while (afterIds.length && !afterIds[afterIds.length - 1]) afterIds.pop();
      if (expected.length !== afterIds.length || expected.some((id, i) => id !== afterIds[i])) {
        const lost = [...new Set(expected)].filter((id) => id && !present.has(id));
        if (lost.length) {
          throw new Error(`The sheet changed while deleting, and ${lost.length} other transaction${lost.length === 1 ? '' : 's'} may have been removed. Check Tiller or your Drive backup. IDs: ${lost.slice(0, 5).join(', ')}`);
        }
      }
      return targets.length;
    },

    // The last row dated on or after the cutoff. The whole Date column (30,000+ cells) is read
    // at most once a week; in between, only a window around the remembered row is read, and
    // it is trusted only if the boundary sits clearly inside it (recent rows above, 200+ older
    // rows below). Anything unexpected falls back to the full read.
    async findCutoffRow(col, cutoff) {
      const scan = (rows, first) => {
        let last = null, hasOlder = false, olderAfter = 0;
        rows.forEach((r, i) => {
          const k = toDateKey(r[0]);
          if (!k) return;
          if (k >= cutoff) { last = first + i; olderAfter = 0; } else { hasOlder = true; olderAfter++; }
        });
        return { last, hasOlder, olderAfter };
      };
      let saved = null;
      try { saved = JSON.parse(store.get(CUTOFF_KEY) || 'null'); } catch (_) { /* ignore */ }
      if (saved && saved.sheet === sheetId() && Date.now() - saved.at < 7 * 86400000) {
        const from = Math.max(2, saved.row - 500), to = saved.row + 2500;
        let rows = null;
        try { [rows] = await batchGet([`Transactions!${col}${from}:${col}${to}`]); } catch (e) { if (e instanceof AuthError) throw e; }
        const w = rows ? scan(rows, from) : { last: null, olderAfter: 0 };
        const topKey = rows && rows.length ? toDateKey(rows[0][0]) : '';
        if (w.last && w.olderAfter >= 200 && (from === 2 || topKey >= cutoff)) {
          store.set(CUTOFF_KEY, JSON.stringify({ ...saved, row: w.last }));
          return { lastRow: w.last, hasOlder: true };
        }
      }
      const [dates] = await batchGet([`Transactions!${col}2:${col}`]);
      const f = scan(dates, 2);
      const lastRow = f.last || 1;
      store.set(CUTOFF_KEY, JSON.stringify({ sheet: sheetId(), row: lastRow, at: Date.now() }));
      return { lastRow, hasOlder: f.hasOlder };
    },

    // Approves an AutoCat suggestion: adds the rule to the bottom of the AutoCat tab,
    // marks the suggestion approved, then categorizes existing uncategorized matches.
    async approveRule(rule, txns) {
      await this.checkRuleRow(rule);
      const [head] = await batchGet(['AutoCat!1:1'], 'FORMATTED_VALUE');
      const h = (head[0] || []).map(String);
      const ci = h.indexOf('Category'), di = h.indexOf('Description Contains');
      if (ci < 0 || di < 0 || !('AutoCat' in this.sheetIds)) throw new Error("Couldn't find the AutoCat tab's Category and Description Contains columns.");
      const cells = h.map((_, i) => ({ userEnteredValue: { stringValue: i === ci ? rule.category : i === di ? rule.keyword : '' } }));
      await api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: [{
        appendCells: { sheetId: this.sheetIds.AutoCat, rows: [{ values: cells }], fields: 'userEnteredValue' },
      }] }) });
      await this.setRuleStatus(rule, 'Approved');
      const kw = rule.keyword.toLowerCase();
      const items = txns.filter((t) => !t.category && t.id && t.desc.toLowerCase().includes(kw))
        .map((t) => ({ id: t.id, row: t.row, from: '', to: rule.category }));
      return items.length ? this.fixCategories(items) : 0;
    },

    async dismissRule(rule) {
      await this.checkRuleRow(rule);
      await this.setRuleStatus(rule, 'Dismissed');
    },

    // The suggestion must still be in the same row and still waiting.
    async checkRuleRow(rule) {
      const [r] = await batchGet([`'${RULES_TAB}'!A${rule.row}:C${rule.row}`], 'FORMATTED_VALUE');
      const v = r[0] || [];
      if (String(v[2] ?? '').trim() !== rule.keyword || String(v[0] ?? '').trim()) {
        throw new Error('That suggestion changed. Tap ↻ and try again.');
      }
    },

    async setRuleStatus(rule, status) {
      await api(`/values/${encodeURIComponent(`'${RULES_TAB}'!A${rule.row}`)}?valueInputOption=RAW`, {
        method: 'PUT', body: JSON.stringify({ values: [[status]] }),
      });
    },

    // Rewrites category names to their exact spelling. Each row is re-checked first:
    // it must still hold the same Transaction ID and the same old category.
    async fixCategories(items) {
      return this.setFieldBatch('Category', items);
    },

    // Writes one column for many transactions. Each row is re-checked first: it must still
    // hold the same Transaction ID and the expected old value ({ id, row, from, to }).
    async setFieldBatch(field, items) {
      const c = this.txCols;
      if (!c['Transaction ID'] || !c[field] || !items.length) return 0;
      const [ids, vals] = await batchGet([`Transactions!${c['Transaction ID']}2:${c['Transaction ID']}`, `Transactions!${c[field]}2:${c[field]}`]);
      const rowOf = new Map();
      ids.forEach((r, i) => { const id = String(r[0] ?? ''); if (id && !rowOf.has(id)) rowOf.set(id, i + 2); });
      const data = [];
      for (const it of items) {
        let row = it.row;
        if (String(ids[row - 2]?.[0] ?? '') !== it.id) row = rowOf.get(it.id);
        if (!row || String(vals[row - 2]?.[0] ?? '') !== it.from) continue;
        data.push({ range: `Transactions!${c[field]}${row}`, values: [[it.to]] });
      }
      if (!data.length) return 0;
      await api('/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data }) });
      return data.length;
    },

    // Adds, changes or removes a savings goal on the Goals tab (created the first time).
    async saveGoal(goal) {
      if (!(GOALS_TAB in this.sheetIds)) {
        await api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: GOALS_TAB } } }] }) });
        await api(`/values/${encodeURIComponent(`${GOALS_TAB}!A1`)}?valueInputOption=RAW`, {
          method: 'PUT', body: JSON.stringify({ values: [GOAL_HEADERS] }),
        });
        const meta = await api('?fields=sheets.properties(sheetId,title)');
        this.sheetIds = Object.fromEntries(meta.sheets.map((x) => [x.properties.title, x.properties.sheetId]));
      }
      const values = goal.deleted ? ['', '', '', '', ''] : [goal.name, goal.target, goal.date, goal.number, goal.accountName];
      if (goal.row) {
        const [cur] = await batchGet([`${GOALS_TAB}!A${goal.row}`], 'FORMATTED_VALUE');
        if (String(cur[0]?.[0] ?? '').trim() !== goal.original) throw new Error('That goal changed on the sheet. Tap ↻ and try again.');
        await api(`/values/${encodeURIComponent(`${GOALS_TAB}!A${goal.row}:E${goal.row}`)}?valueInputOption=RAW`, {
          method: 'PUT', body: JSON.stringify({ values: [values] }),
        });
      } else {
        await api(`/values/${encodeURIComponent(`${GOALS_TAB}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
          method: 'POST', body: JSON.stringify({ values: [values] }),
        });
      }
    },

    // Changes one event's name, dates, due month and cost on the "<year> Events" tab, and nothing else.
    // A new name goes on every cost of that event. Returns the plan as the sheet works it out afterwards;
    // when the row isn't what it should be, the error carries the plan the sheet holds now.
    async saveEvent(was, now) {
      const tab = Object.keys(this.sheetIds).filter((t) => EVENTS_TAB.test(t)).sort().pop(), year = tab.slice(0, 4);
      const read = async () => window.Insights.parseEvents((await batchGet([`'${tab}'!A1:W120`]))[0], year, toDateKey);
      const plan = await read(), same = (i) => i && ['event', 'item', 'when', 'pay', 'cost'].every((k) => i[k] === was[k]);
      if (!plan || !same(plan.items.find((i) => i.row === was.row))) throw Object.assign(new Error('That event changed on the sheet. Tap ↻ and try again.'), { plan });
      const data = [], put = (row, key, v) => data.push({ range: `'${tab}'!${colLetter(plan.cols[key])}${row}`, values: [[v]] });
      if (now.event !== was.event) plan.items.filter((i) => i.event === was.event).forEach((i) => put(i.row, 'event', now.event));
      if (now.when !== was.when && plan.cols.when >= 0) put(was.row, 'when', now.when);
      if (now.pay !== was.pay) put(was.row, 'pay', now.pay ? Date.UTC(+now.pay.slice(0, 4), +now.pay.slice(5, 7) - 1, 1) / 86400000 + 25569 : '');
      if (now.cost !== was.cost) put(was.row, 'cost', now.cost == null ? '' : now.cost);
      if (data.length) await api('/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data }) });
      const after = await read(), got = after && after.items.find((i) => i.row === was.row);
      if (!got || ['event', 'when', 'pay', 'cost'].some((k) => got[k] !== now[k])) throw Object.assign(new Error("The sheet doesn't show that change. Tap ↻ and check it."), { plan: after });
      return after;
    },

    // Adds, renames, re-dates or removes a trip on the Trips tab (created the first time).
    // Only A:C is written for a trip that exists, so its added and left-out lists are never lost.
    async saveTrip(trip) {
      if (!(TRIPS_TAB in this.sheetIds)) {
        await api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: TRIPS_TAB } } }] }) });
        await api(`/values/${encodeURIComponent(`${TRIPS_TAB}!A1`)}?valueInputOption=RAW`, { method: 'PUT', body: JSON.stringify({ values: [TRIP_HEADERS] }) });
        const meta = await api('?fields=sheets.properties(sheetId,title)');
        this.sheetIds = Object.fromEntries(meta.sheets.map((x) => [x.properties.title, x.properties.sheetId]));
      }
      if (trip.row) {
        await this.tripRow(trip.row, trip.original);
        const mine = trip.deleted && String((await batchGet([`${TRIPS_TAB}!F1`]))[0][0]?.[0] ?? '') === TRIP_SAVED[0];   // clear its saved totals too
        const [range, values] = trip.deleted ? [`A${trip.row}:${mine ? 'M' : 'E'}${trip.row}`, Array(mine ? 13 : 5).fill('')] : [`A${trip.row}:C${trip.row}`, [trip.name, trip.start, trip.end]];
        await api(`/values/${encodeURIComponent(`${TRIPS_TAB}!${range}`)}?valueInputOption=RAW`, { method: 'PUT', body: JSON.stringify({ values: [values] }) });
      } else {
        await api(`/values/${encodeURIComponent(`${TRIPS_TAB}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
          method: 'POST', body: JSON.stringify({ values: [[trip.name, trip.start, trip.end, '', '']] }),
        });
      }
    },
    // Writes each trip's totals and charges to F:M of its own row. A row that no longer holds the
    // trip the totals were worked out for is skipped. Stops if something else is in those columns.
    async saveTripTotals(list) {
      if (!(TRIPS_TAB in this.sheetIds)) return [];
      const [rows] = await batchGet([`${TRIPS_TAB}!A1:M`]);
      const head = TRIP_SAVED.map((h, i) => String((rows[0] || [])[5 + i] ?? '').trim());
      const ours = head.every((h, i) => h === TRIP_SAVED[i]);
      if (!ours && (head.some(Boolean) || rows.slice(1).some((r) => r.slice(5, 13).some((v) => v !== '' && v != null)))) return [];
      const done = list.filter(({ trip: t }) => {
        const r = rows[t.row - 1] || [];
        return String(r[0] ?? '').trim() === t.name && toDateKey(r[1]) === t.start && toDateKey(r[2]) === t.end
          && splitList(r[3]).join() === t.added.join() && splitList(r[4]).join() === t.out.join();
      });
      if (!done.length) return [];
      const data = done.map(({ trip: t, values }) => ({ range: `${TRIPS_TAB}!F${t.row}:M${t.row}`, values: [values] }));
      if (!ours) data.unshift({ range: `${TRIPS_TAB}!F1:M1`, values: [TRIP_SAVED] });
      await api('/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data }) });
      return done;
    },
    // The trip's row as it is now; refuses if another phone changed which trip is there.
    async tripRow(row, name) {
      const [cur] = await batchGet([`${TRIPS_TAB}!A${row}:E${row}`]);
      const r = cur[0] || [];
      if (String(r[0] ?? '').trim() !== name) throw new Error('That trip changed on the sheet. Tap ↻ and try again.');
      return { added: splitList(r[3]), out: splitList(r[4]) };
    },
    // Counts one transaction in a trip, or leaves it out. Starts from the lists on the sheet, so a
    // change made on the other phone is kept. Returns the new lists.
    async setTripItem(trip, id, counted) {
      const cur = await this.tripRow(trip.row, trip.name);
      const added = cur.added.filter((x) => x !== id), out = cur.out.filter((x) => x !== id);
      (counted ? added : out).push(id);
      await api(`/values/${encodeURIComponent(`${TRIPS_TAB}!D${trip.row}:E${trip.row}`)}?valueInputOption=RAW`, {
        method: 'PUT', body: JSON.stringify({ values: [[added.join('; '), out.join('; ')]] }),
      });
      return { added, out };
    },

    // Turns carry-over on or off for one category. The list is read again first, so a change made
    // on the other phone is kept, and read back after. Returns the list as the app uses it.
    async saveCarry(name, on) {
      if (!(SETTINGS_TAB in this.sheetIds)) throw new Error('The Automation Settings tab is missing from the sheet.');
      if (name.includes(';')) throw new Error("A category with a semicolon in its name can't carry over.");
      const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
      const read = async () => {
        const [rows] = await batchGet([`'${SETTINGS_TAB}'!A1:B120`]);
        const i = rows.findIndex((r) => String(r[0] ?? '').trim() === CARRY_SETTING);
        return { row: i + 1, list: i < 0 ? [] : splitList(rows[i][1]) };
      };
      const cur = await read();
      const list = cur.list.filter((n) => !same(n, name));
      if (on) list.push(name.trim());
      const url = (a) => `/values/${encodeURIComponent(`'${SETTINGS_TAB}'!${a}`)}`;
      if (cur.row) await api(`${url(`B${cur.row}`)}?valueInputOption=RAW`, { method: 'PUT', body: JSON.stringify({ values: [[list.join('; ')]] }) });
      else await api(`${url('A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: JSON.stringify({ values: [[CARRY_SETTING, list.join('; '), CARRY_NOTE]] }) });
      const after = await read();
      if (after.list.some((n) => same(n, name)) !== on) throw new Error("The change didn't reach the sheet. Tap ↻ and try again.");
      return window.Insights.parseCarry(after.list.join(';'));
    },

    // Writes the new category into the sheet. Tiller can insert rows, so we
    // confirm the row still holds this transaction before writing.
    // Finds the transaction's current row: Tiller inserts rows, so the row it was
    // loaded from may have moved. Checks the Transaction ID (or description + amount).
    async locate(t) {
      const c = this.txCols;
      const byId = t.id && c['Transaction ID'];
      const [cur, curAmt] = await batchGet([`Transactions!${byId ? c['Transaction ID'] : c.Description}${t.row}`, `Transactions!${c.Amount}${t.row}`]);
      const v = cur[0]?.[0];
      if (byId ? String(v ?? '') === t.id : String(v ?? '') === t.desc && Number(curAmt[0]?.[0]) === t.amount) return t.row;
      if (!byId) throw new Error('This transaction moved in the sheet. Refresh and try again.');
      const [ids] = await batchGet([`Transactions!${c['Transaction ID']}2:${c['Transaction ID']}`]);
      const i = ids.findIndex((r) => String(r[0] ?? '') === t.id);
      if (i < 0) throw new Error("Couldn't find this transaction in the sheet. Refresh and try again.");
      return i + 2;
    },

    // Records a new value for a manual account the way Tiller's Manual Accounts tool does: a new
    // row at the top of Balance History, copied from the account's latest row, with today's date
    // and time, a fresh Balance ID and the new balance. The Accounts tab picks it up by formula.
    async updateManualBalance(a, value) {
      const BH = 'Balance History';
      if (!(BH in this.sheetIds)) throw new Error("Couldn't find the Balance History tab.");
      const [head] = await batchGet([`'${BH}'!1:1`], 'FORMATTED_VALUE');
      const h = (head[0] || []).map((x) => String(x).trim());
      const at = (n) => h.indexOf(n);
      for (const n of ['Date', 'Account ID', 'Balance']) if (at(n) < 0) throw new Error(`Balance History has no "${n}" column.`);
      const lastCol = colLetter(h.length - 1);
      const [ids, dates] = await batchGet([`'${BH}'!${colLetter(at('Account ID'))}2:${colLetter(at('Account ID'))}`,
        `'${BH}'!${colLetter(at('Date'))}2:${colLetter(at('Date'))}`]);
      let prevRow = 0, prevDate = -Infinity;
      ids.forEach((r, i) => {
        if (String(r[0] ?? '') !== a.id) return;
        const d = Number(dates[i]?.[0]);
        if (d > prevDate) { prevDate = d; prevRow = i + 2; }
      });
      let prev = [];
      if (prevRow) [[prev = []]] = await batchGet([`'${BH}'!A${prevRow}:${lastCol}${prevRow}`]);

      const now = new Date();
      const serial = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000 + 25569;
      const today = serial(now);
      const sunday = new Date(now); sunday.setDate(now.getDate() - now.getDay());
      const balanceId = (crypto.randomUUID && crypto.randomUUID()) || `app-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const vals = Array.from({ length: h.length }, (_, i) => prev[i] ?? '');
      const set = (n, v) => { if (at(n) >= 0) vals[at(n)] = v; };
      set('Date', today);
      set('Time', (now.getHours() * 60 + now.getMinutes()) / 1440);
      set('Account ID', a.id);
      set('Balance ID', balanceId);
      set('Balance', Math.abs(value));
      set('Month', serial(new Date(now.getFullYear(), now.getMonth(), 1)));
      set('Week', serial(sunday));
      set('Date Added', today + (now.getHours() * 60 + now.getMinutes()) / 1440);
      if (!prevRow) {
        set('Account', a.name);
        set('Institution', a.institution || '');
        set('Class', a.liability ? 'Liability' : 'Asset');
      }

      const sheetId = this.sheetIds[BH];
      const cell = (v) => (v === '' || v === null || v === undefined ? {}
        : { userEnteredValue: typeof v === 'number' ? { numberValue: v } : { stringValue: String(v) } });
      await api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: [
        // Inserted above the newest row; it takes that row's formats (dates, $, text).
        { insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: 1, endIndex: 2 }, inheritFromBefore: false } },
        { updateCells: { range: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: h.length },
          rows: [{ values: vals.map(cell) }], fields: 'userEnteredValue' } },
      ] }) });
      const [check] = await batchGet([`'${BH}'!${colLetter(at('Account ID'))}2`]);
      if (String(check[0]?.[0] ?? '') !== a.id) throw new Error('The value was saved, but the sheet changed at the same moment. Check the Balance History tab.');
    },

    // Sets a category's monthly budgets: `was` and `now` are { 'YYYY-MM': amount } for the months
    // being changed. Budget cells are often formulas ("same as last month"), so changing one would
    // carry into later months; those cells are saved as the amounts they already show. The row and
    // columns are looked up again first, and the whole row is checked afterwards.
    async saveBudget(name, was, now) {
      const [[head = []], names] = await batchGet(['Categories!1:1', 'Categories!A:A'], 'FORMATTED_VALUE');
      const nameCol = head.indexOf('Category');
      const cols = budgetColumns(head).sort((a, b) => a.key.localeCompare(b.key));
      if (nameCol < 0) throw new Error("Couldn't find the Category column on the Categories tab.");
      const list = nameCol === 0 ? names : (await batchGet([`Categories!${colLetter(nameCol)}:${colLetter(nameCol)}`]))[0];
      const rows = list.map((r, i) => (i && String(r[0] ?? '') === name ? i + 1 : 0)).filter(Boolean);
      if (rows.length !== 1) throw new Error(rows.length ? `“${name.trim()}” is on the Categories tab more than once, so nothing was changed.` : `“${name.trim()}” isn't on the Categories tab any more. Nothing was changed.`);
      const row = rows[0], range = `Categories!A${row}:${colLetter(Math.max(...cols.map((c) => c.i), nameCol))}${row}`;
      const [[vals = []]] = await batchGet([range]);
      const [[formulas = []]] = await batchGet([range], 'FORMULA');
      const cents = (v) => Math.round((Number(v) || 0) * 100);
      const changed = cols.filter((c) => c.key in now);
      if (changed.length !== Object.keys(now).length) throw new Error('The Categories tab has no column for one of these months. Nothing was changed.');
      if (String(vals[nameCol] ?? '') !== name || changed.some((c) => Math.abs(cents(vals[c.i])) !== cents(was[c.key]))) {
        throw new Error('This budget changed in the sheet since the app loaded it. Nothing was changed. Refresh and try again.');
      }
      const first = changed[0].key;
      const isFormula = (c) => String(formulas[c.i] ?? '').startsWith('=');
      const write = cols.filter((c) => c.key in now || (c.key > first && isFormula(c)));
      const want = (c) => (c.key in now ? now[c.key] : Number(vals[c.i]) || 0);
      await api('/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW',
        data: write.map((c) => ({ range: `Categories!${colLetter(c.i)}${row}`, values: [[want(c)]] })) }) });
      const [[after = []]] = await batchGet([range]);
      if (String(after[nameCol] ?? '') !== name || cols.some((c) => cents(after[c.i]) !== cents(want(c)))) {
        throw new Error("The budget was saved, but the row doesn't read back as expected. Check it on the Categories tab.");
      }
    },

    // Splits one transaction into two rows the way Tiller does: the original row keeps the first
    // part and becomes "split:<ID>[1]"; a copy right below gets the second part as "split:<ID>[2]".
    // (Splitting a split row again adds the next number.) Everything else — date, account,
    // descriptions, Date Added — is copied, so Tiller and the duplicate checks treat it like
    // Tiller's own splits. The insert and both rows are written in one all-or-nothing request.
    async splitTransaction(t, parts) {
      const c = this.txCols;
      if (!c['Transaction ID'] || !c.Amount || !c.Category) throw new Error("Your Transactions tab is missing a column needed to split.");
      const row = await this.locate(t);
      const width = this.txHeaders.length;
      const idIdx = this.txHeaders.indexOf('Transaction ID');
      const amtIdx = this.txHeaders.indexOf('Amount');
      const catIdx = this.txHeaders.indexOf('Category');
      const [[orig = []]] = await batchGet([`Transactions!A${row}:${colLetter(width - 1)}${row}`]);
      if (String(orig[idIdx] ?? '') !== t.id) throw new Error('The sheet changed while splitting. Nothing was changed. Refresh and try again.');
      if (Math.round(Number(orig[amtIdx]) * 100) !== Math.round((parts[0].amount + parts[1].amount) * 100)) {
        throw new Error("The parts don't add up to the transaction amount. Nothing was changed.");
      }

      // New split IDs.
      const m = /^split:(.+)\[(\d+)\]$/.exec(t.id);
      let id1 = t.id, id2;
      if (m) {
        const [ids] = await batchGet([`Transactions!${c['Transaction ID']}2:${c['Transaction ID']}`]);
        const used = ids.map((r) => /^split:(.+)\[(\d+)\]$/.exec(String(r[0] ?? ''))).filter((x) => x && x[1] === m[1]).map((x) => Number(x[2]));
        id2 = `split:${m[1]}[${Math.max(...used, 1) + 1}]`;
      } else {
        id1 = `split:${t.id}[1]`;
        id2 = `split:${t.id}[2]`;
      }

      // One all-or-nothing request: insert a row below, copy the original into it (formulas and
      // formatting adjust like a normal copy), then set just the cells that differ.
      const sheetId = this.sheetIds.Transactions;
      const one = (r, col, value) => ({ updateCells: {
        range: { sheetId, startRowIndex: r, endRowIndex: r + 1, startColumnIndex: col, endColumnIndex: col + 1 },
        rows: [{ values: [value === '' ? {} : { userEnteredValue: typeof value === 'number' ? { numberValue: value } : { stringValue: String(value) } }] }],
        fields: 'userEnteredValue' } });
      const requests = [
        { insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: row, endIndex: row + 1 }, inheritFromBefore: true } },
        { copyPaste: { source: { sheetId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 0, endColumnIndex: width },
          destination: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 0, endColumnIndex: width }, pasteType: 'PASTE_NORMAL' } },
        one(row, idIdx, id2), one(row, amtIdx, parts[1].amount), one(row, catIdx, parts[1].category),
        one(row - 1, idIdx, id1), one(row - 1, amtIdx, parts[0].amount), one(row - 1, catIdx, parts[0].category),
      ];
      for (const name of ['Note', 'Reviewed', 'Ask']) { const k = this.txHeaders.indexOf(name); if (k >= 0) requests.push(one(row, k, '')); }
      await api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests }) });

      // Confirm both rows landed where expected.
      const [check] = await batchGet([`Transactions!${c['Transaction ID']}${row}:${c['Transaction ID']}${row + 1}`]);
      if (String(check[0]?.[0] ?? '') !== id1 || String(check[1]?.[0] ?? '') !== id2) {
        throw new Error('The split was written, but the sheet changed at the same moment. Check this transaction on the Transactions tab.');
      }
      t.id = id1;
    },

    // Writes cells for one transaction, by column heading, e.g. { Category: 'Groceries', Note: '…' }.
    async setFields(t, fields) {
      if (!Object.keys(fields).length) return;
      const c = this.txCols;
      for (const k of Object.keys(fields)) if (!c[k]) throw new Error(`Your Transactions tab has no "${k}" column.`);
      const row = await this.locate(t);
      const data = Object.entries(fields).map(([k, v]) => ({ range: `Transactions!${c[k]}${row}`, values: [[v]] }));
      await api('/values:batchUpdate', { method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data }) });
      t.row = row;
    },
  };

  function defaultGroup(type, liability) {
    if (/credit/.test(type)) return 'Credit cards';
    if (/loan|mortgage/.test(type)) return 'Loans';
    if (/invest|brokerage|retire/.test(type)) return 'Investments';
    if (/depository|checking|savings|cash/.test(type)) return 'Cash';
    return liability ? 'Liabilities' : 'Other';
  }

  // Writes are counted so a load that overlaps one (and may have read the sheet before the write
  // landed) is thrown away and done again once the writes finish.
  const WRITES = ['saveEvent', 'saveBudget', 'updateManualBalance', 'splitTransaction', 'setFields', 'setFieldBatch', 'fixCategories', 'saveGoal', 'saveTrip', 'setTripItem', 'saveTripTotals', 'saveCarry', 'deleteDuplicates', 'approveRule', 'dismissRule'];
  let writing = 0, writeSeq = 0, reloadQueued = false;
  function trackWrites(src) {
    return new Proxy(src, {
      get(obj, key) {
        const v = obj[key];
        if (typeof v !== 'function') return v;
        if (!WRITES.includes(key)) return v.bind(obj);
        return async (...args) => {
          writing++; writeSeq++;
          try { return await v.apply(obj, args); } finally {
            writing--; writeSeq++;
            if (state.data) updateConnectionsBadge();
            if (!writing && reloadQueued && !state.loading) { reloadQueued = false; loadData({ quiet: true }); }
          }
        };
      },
    });
  }
  const source = trackWrites(DEMO ? window.DEMO_SOURCE : sheetSource);

  // ---------- Loading ----------

  // Returns 'ok', 'queued' (another load or a write was running; it will run again after),
  // 'auth', 'sheet' or 'error'.
  async function loadData({ quiet } = {}) {
    if (state.loading) { reloadQueued = true; return 'queued'; }
    state.loading = true;
    $('refresh-btn').classList.add('spinning');
    if (!state.data && !quiet) renderLoading();
    const seq = writeSeq;
    try {
      const data = await source.load({ full: state.fullHistory });
      if (state.data && (writing || seq !== writeSeq)) { reloadQueued = true; return 'queued'; }
      state.data = data;
      state.data.txns.forEach((t, i) => { t.idx = i; });
      state.countUp = !quiet || !state.loadedAt;
      applyPhotos(data.photos);
      state.loadedAt = Date.now();
      hideBanner();
      if (state.budgetEditing && state.budgetEditing.failed) recheckBudgetForm();
      fillFilters();
      render();
      keepTrips();
      return 'ok';
    } catch (e) {
      if (e instanceof NeedSheetError) {
        showSheetSetup();
        return 'sheet';
      }
      if (e instanceof AuthError) {
        if (state.data) showBanner('Your sign-in expired.', 'Sign in', () => startSignIn(false));
        else showSignIn();
        return 'auth';
      }
      showBanner(e.message || "Couldn't load your data.", 'Retry', () => loadData());
      if (!state.data) $('view-' + state.tab).innerHTML = '';
      return 'error';
    } finally {
      state.loading = false;
      $('refresh-btn').classList.remove('spinning');
      if (reloadQueued && !writing) { reloadQueued = false; setTimeout(() => loadData({ quiet: true }), 0); }
    }
  }

  // Header photos chosen on the Automation Settings tab replace the built-in ones.
  function applyPhotos(photos) {
    const root = document.documentElement.style;
    for (const k of ['accounts', 'budget', 'insights', 'transactions', 'connections']) {
      const u = photos && photos[k];
      if (u) root.setProperty(`--photo-${k}`, `url("${u.replace(/"/g, '%22')}")`);
      else root.removeProperty(`--photo-${k}`);
    }
  }

  // Big figures count up from zero the first time they appear after a load.
  function animateCounts() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    document.querySelectorAll('[data-count]').forEach((el) => {
      const target = Number(el.dataset.count);
      if (!isFinite(target)) return;
      const start = performance.now(), dur = 650;
      const step = (now) => {
        const p = Math.min(1, (now - start) / dur), e = 1 - Math.pow(1 - p, 3);
        el.textContent = fmt0(target * e);
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  // ---------- Rendering ----------

  const TITLES = { home: 'Accounts', budget: 'Budget', insights: 'Insights', tx: 'Transactions', connections: 'To do' };

  // ---- Back: everything that opens a closer look calls leaveFor first, and the button in the top
  // bar returns to that page as it was: same month, filters, open lists and scroll position.
  const PAGE_KEYS = ['tab', 'budgetCat', 'chartFull', 'chartOpen', 'chartRange', 'chartScope', 'budgetMonth', 'budgetView', 'budgetYear', 'connBank',
    'insView', 'insMonth', 'insSpan', 'insPeriod', 'insAgainst', 'insBy', 'insTarget', 'insPick', 'insPlan', 'insYear', 'insOpen', 'insTrip', 'insEvents', 'insWorth', 'insWorthView', 'insPaid', 'billsOnly',
    'account', 'month', 'show', 'search', 'sort', 'limit'];
  const backList = (tab = state.tab) => (state.back[tab] = state.back[tab] || []);
  function leaveFor(label, tab = state.tab) {
    backList(tab).push({ label, y: window.scrollY, at: JSON.parse(JSON.stringify(Object.fromEntries(PAGE_KEYS.map((k) => [k, state[k]])))) });
  }
  function goBack() {
    const page = backList().pop();
    if (!page) return;
    Object.assign(state, page.at);
    $('tx-search').value = state.search;
    $('search-clear').hidden = !state.search;
    fillFilters();
    render();
    window.scrollTo(0, page.y);
  }
  // What the open page is called in the top bar next to the back button.
  function pageTitle() {
    const t = state.insTarget;
    if (state.tab === 'budget') return state.budgetCat || (state.chartFull ? 'Where it went' : '');
    if (state.tab === 'connections') return state.connBank;
    if (state.tab === 'tx') return state.account ? acctLabel(state.account) : state.show === 'uncat' ? 'Needs category' : '';
    if (state.tab === 'insights' && state.insView === 'trends') return t.merchant ? insModel().vendorNames.get(t.merchant) : t.cat;
    if (state.tab === 'insights' && state.insView === 'trips' && state.insEvents && state.data.events) return 'Events';
    if (state.tab === 'insights' && state.insTrip) return ((state.data.trips || []).find((x) => x.row === state.insTrip) || {}).name;
    return '';
  }
  function updateBack() {
    const list = backList(), page = list[list.length - 1], b = $('back-btn');
    b.hidden = !page;
    b.textContent = page ? `‹ ${page.label}` : '';
    if (page) b.setAttribute('aria-label', `Back to ${page.label}`);
    document.querySelector('.topbar').classList.toggle('has-back', !!page);
    $('title').textContent = (page && String(pageTitle() || '').trim()) || TITLES[state.tab];
  }

  function render() {
    $('title').textContent = TITLES[state.tab];
    document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
    for (const t of Object.keys(TITLES)) $('view-' + t).hidden = t !== state.tab;
    if (!state.data) return;
    updateBack();
    if (state.tab === 'home') renderHome();
    if (state.tab === 'budget') renderBudget();
    if (state.tab === 'insights') renderInsights();
    if (state.tab === 'tx') renderTx();
    if (state.tab === 'connections') renderConnections();
    if (state.countUp) { state.countUp = false; animateCounts(); }
    updateConnectionsBadge();
  }

  // Gray placeholders in the shape of the screen while the sheet loads.
  function renderLoading() {
    const row = (w1, w2, w3) => `<div class="sk-row"><div style="flex:1"><div class="sk" style="width:${w1}%"></div><div class="sk" style="width:${w2}%"></div></div><div class="sk" style="width:${w3}px"></div></div>`;
    const bar = (w1, w3) => `<div class="sk-row" style="display:block"><div style="display:flex;justify-content:space-between"><div class="sk" style="width:${w1}%"></div><div class="sk" style="width:${w3}px"></div></div><div class="sk sk-bar"></div></div>`;
    const list = state.tab === 'budget'
      ? `<div class="card">${bar(34, 90)}${bar(42, 80)}${bar(28, 96)}</div><div class="sk sk-label"></div><div class="card">${bar(38, 84)}${bar(30, 70)}</div>`
      : `<div class="card">${row(52, 36, 72)}${row(44, 30, 84)}${row(36, 40, 64)}</div><div class="sk sk-label"></div><div class="card">${row(40, 44, 78)}${row(48, 28, 70)}</div>`;
    $('view-' + state.tab).innerHTML = `<div class="sk sk-hero" aria-label="Loading"></div><div class="sk sk-label"></div>${list}`;
  }

  // Empty states: a quiet icon and one line.
  const EMPTY_ICONS = {
    list: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="14" rx="3"/><path d="M8 10h8M8 14h5"/></svg>',
    chart: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 4v8l5.5 5.5"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>',
    check: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.5l2.3 2.3L15.5 10"/></svg>',
  };
  const emptyHtml = (icon, text, sub) => `<div class="empty">${EMPTY_ICONS[icon] || ''}<div><b>${text}</b></div>${sub ? `<div class="small">${sub}</div>` : ''}</div>`;

  // Small outline icons (24x24 paths), drawn inline so they work offline and in both modes.
  const ICON_PATHS = {
    bank: 'M3 10l9-6 9 6M5 10v8M9 10v8M15 10v8M19 10v8M3 18h18M3 21h18',
    piggy: 'M3 12.5c0-3 2.5-5.5 5.5-5.5h5c2.5 0 4.5 2 4.5 4.5v.5l2 .5v2.5l-2 .5c-.3 1.2-1 2.2-2 2.8V20h-2.5l-.5-1.5H9L8.5 20H6v-2.6C4.2 16.5 3 14.6 3 12.5zM15.5 12h.01M9.5 7l1-2.5 2.5 2.5',
    card: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18M7 15h3',
    home: 'M4 11l8-7 8 7M6 10v10h12V10M10 20v-6h4v6',
    chart: 'M4 19V5M4 19h16M7 15l4-5 3 3 5-6',
    cart: 'M3 4h2l2.4 11h11.2L21 7H6M9 20a1 1 0 1 0 0-.01M17 20a1 1 0 1 0 0-.01',
    car: 'M5 16l1.5-5h11L19 16M5 16h14v3H5zM7 19v1M17 19v1M8 14h.01M16 14h.01',
    heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
    bolt: 'M13 3L5 14h6l-1 7 8-11h-6z',
    book: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 17h16M9 7h6',
    health: 'M12 21s-8-5-8-11a4 4 0 0 1 8-1.5A4 4 0 0 1 20 10c0 6-8 11-8 11zM12 8v6M9 11h6',
    wrench: 'M14.5 4.5a4 4 0 0 0-5 5L4 15v5h5l5.5-5.5a4 4 0 0 0 5-5l-3 3-2.5-2.5z',
    repeat: 'M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4',
    plane: 'M10 21l2-5 7-5a2 2 0 0 0-2-3l-7 3-6-2 2-2 5 1 4-4a2 2 0 0 1 3 3l-4 4 1 5z',
    film: 'M4 5h16v14H4zM4 9h16M4 15h16M8 5v14M16 5v14',
    smile: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9 10h.01M15 10h.01M9 14.5a4 4 0 0 0 6 0',
    bag: 'M6 8h12l1 12H5zM9 8a3 3 0 0 1 6 0',
    gem: 'M6 3h12l3 6-9 12L3 9zM3 9h18M9 3l3 6 3-6',
    tax: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
    run: 'M13 4a1 1 0 1 0 0-.01M6 20l4-7 3 2 2-4-3-3-4 2-3 3M14 15l3 5',
    shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
    percent: 'M19 5L5 19M7 9a2 2 0 1 0 0-.01M17 17a2 2 0 1 0 0-.01',
    coins: 'M8 11a5 2.5 0 1 0 10 0 5 2.5 0 1 0-10 0M8 11v4c0 1.4 2.2 2.5 5 2.5s5-1.1 5-2.5v-4M4 7a5 2.5 0 1 0 8 0',
    receipt: 'M6 3h12v18l-2-1.5L14 21l-2-1.5L10 21l-2-1.5L6 21zM9 8h6M9 12h6M9 16h4',
    tag: 'M4 4h7l9 9-7 7-9-9zM8 8h.01',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
    plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
    bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4',
    copy: 'M8 8h11v12H8zM5 16V4h11',
    calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M8 14h.01M12 14h.01M16 14h.01',
    pencil: 'M4 20l4-1 11-11-3-3L5 16zM13 7l3 3',
    listcheck: 'M4 7l2 2 3-3M4 13l2 2 3-3M4 19l2 2 3-3M12 7h8M12 13h8M12 19h8',
    faceid: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M9 10h.01M15 10h.01M12 10v3h-1M9 15a4 4 0 0 0 6 0',
    wand: 'M4 20l10-10M14 4l.8 2.2L17 7l-2.2.8L14 10l-.8-2.2L11 7l2.2-.8zM19 12l.5 1.5L21 14l-1.5.5L19 16l-.5-1.5L17 14l1.5-.5z',
    alert: 'M12 4l9 16H3zM12 10v4M12 17h.01',
    check: 'M5 12l4.5 4.5L19 7',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON_PATHS[name] || ICON_PATHS.tag}"/></svg>`;

  // Which icon and color an account gets, from its Tiller type and group.
  function accountKind(a) {
    const g = (a.group || '').toLowerCase(), t = (a.type || '').toLowerCase();
    if (/real estate|mortgage|loan|home/.test(g) || /mortgage|loan/.test(t)) return 'home';
    if (isManual(a)) return 'chart';
    if (/credit/.test(t) || /credit/.test(g)) return 'card';
    if (/saving/.test(t)) return 'piggy';
    if (/invest|brokerage|ira|trust|401|retire|other/.test(t) || /invest|retire/.test(g)) return 'chart';
    return 'bank';
  }
  const acctIcon = (a) => { const k = accountKind(a); return `<span class="ic ic-${k}">${icon(k)}</span>`; };

  // Section labels with a small leading icon (Connections uses these).
  const secLabel = (ic, title, right = '') => `<div class="section-label"><span><span class="gi">${icon(ic)}</span>${title}</span>${right}</div>`;
  const ALERT_ICONS = { duplicate: 'copy', 'double-charge': 'copy', bill: 'calendar', 'large-charge': 'bell', 'new-merchant': 'tag',
    manual: 'pencil', connection: 'plug', stuck: 'plug', fill: 'plug', pacing: 'chart', rule: 'wand', reimburse: 'coins', weekly: 'calendar', error: 'alert' };
  const alertIcon = (type) => `<span class="ic ic-alert ic-${ALERT_ICONS[type] ? 'a-' + type.replace(/[^a-z]/g, '') : 'a-other'}">${icon(ALERT_ICONS[type] || 'bell')}</span>`;

  // A small icon beside each budget group, picked from the group's name.
  const GROUP_ICONS = [
    [/food|grocer|dining|restaurant|coffee/, 'cart'], [/auto|car|gas|transport|vehicle/, 'car'], [/giving|charity|church|tithe/, 'heart'],
    [/utilit|electric|power|water|garbage|cable|internet|phone/, 'bolt'], [/educat|school|tuition|homeschool|tutor/, 'book'],
    [/health|medical|doctor|dental|fitness|exercise/, 'health'], [/household|home repair|maintenance|house/, 'wrench'],
    [/subscri|storage|software|streaming/, 'repeat'], [/travel|vacation|trip/, 'plane'], [/entertain|movie|fun/, 'film'],
    [/personal care|beauty|salon/, 'smile'], [/shop|cloth|dept|store/, 'bag'], [/jewel|watch|gift/, 'gem'], [/tax/, 'tax'],
    [/allowance/, 'user'], [/activit|sport|hobby|range|hunt|muy/, 'run'], [/insur/, 'shield'], [/interest|fee/, 'percent'],
    [/mortgage|rent|hoa|housing/, 'home'], [/income|paycheck|salary|distribution/, 'coins'], [/credit card/, 'card'],
    [/transfer|savings|brokerage/, 'bank'], [/misc|other/, 'receipt'],
  ];
  // Sections run from the essentials to the extras; anything unknown goes near the end, A to Z.
  const GROUP_ORDER = [/mortgage|\brent\b|housing|^home/, /utilit/, /food|grocer/, /household/, /^auto|\bcars?$|transport/, /insur/, /health|medical/, /personal/,
    /educat|school/, /subscri/, /allowance/, /activit|sport|hobb/, /entertain/, /shop|cloth/, /jewel|gift/, /travel|vacation/, /giving|charit/, /fee|interest|credit/, /tax/, /misc|other/];
  const groupRank = (name) => { const i = GROUP_ORDER.findIndex((re) => re.test(String(name).trim().toLowerCase())); return i < 0 ? GROUP_ORDER.length - 2.5 : i; };
  const byGroup = (a, b) => groupRank(a) - groupRank(b) || a.localeCompare(b);
  const byName = (a, b) => a.name.trim().localeCompare(b.name.trim());
  function groupIcon(name) {
    const n = String(name).toLowerCase();
    const hit = GROUP_ICONS.find(([re]) => re.test(n));
    return `<span class="gi">${icon(hit ? hit[1] : 'tag')}</span>`;
  }

  // A steady color per bank, for the little dot before its name.
  const INST_COLORS = ['#1d5fa5', '#0f6e56', '#993c1d', '#7f77dd', '#993556', '#854f0b', '#3f7c96', '#5f5e5a'];
  function instDot(name) {
    if (!name) return '';
    let h = 0;
    for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return `<i class="inst-dot" style="background:${INST_COLORS[h % INST_COLORS.length]}"></i>`;
  }

  const ASSET_ORDER = ['Bank Accounts', 'Investments'];
  const LIABILITY_ORDER = ['Credit Cards'];

  function renderClass(title, accts, order) {
    if (!accts.length) return '';
    const groups = new Map();
    for (const a of accts) {
      if (!groups.has(a.group)) groups.set(a.group, []);
      groups.get(a.group).push(a);
    }
    const sum = (list) => list.reduce((s, a) => s + a.balance, 0);
    const rank = (g) => { const i = order.findIndex((o) => o.toLowerCase() === g.toLowerCase()); return i < 0 ? 99 : i; };
    const names = [...groups.keys()].sort((x, y) => rank(x) - rank(y) || Math.abs(sum(groups.get(y))) - Math.abs(sum(groups.get(x))));
    const total = sum(accts);

    let html = `<div class="class-head"><span>${title}</span><span>${fmt0(total)}</span></div>`;
    for (const g of names) {
      const list = groups.get(g).sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance));
      html += `<div class="section-label"><span>${esc(g)}</span><span>${fmt0(sum(list))}</span></div><div class="card">`;
      for (const a of list) {
        const sub = [a.institution, a.number].filter(Boolean).join(' · ');
        html += `<button class="row acct-row" data-acct="${esc(acctKey(a.name, a.number))}">${acctIcon(a)}<div class="name"><div>${esc(a.name)}</div>
          <div class="muted small">${instDot(a.institution)}${esc(sub)}</div></div>
          <div class="amt">${fmt0(a.balance)} <span class="chev">›</span></div></button>`;
      }
      html += '</div>';
    }
    return html;
  }

  // ---------- Savings goals ----------
  // Each goal follows one account's balance. "On pace" compares the last ~90 days of growth
  // with what's needed per month to reach the target by its date.

  const goalAccount = (g) => state.data.accounts.find((a) => a.number === g.number && !a.hidden) ||
    state.data.accounts.find((a) => a.number === g.number);

  function goalStatus(g) {
    const a = goalAccount(g);
    const current = a ? a.balance : 0;
    const now = new Date();
    const [y, m] = (g.date || '').split('-').map(Number);
    const monthsLeft = y ? Math.max(0, (y - now.getFullYear()) * 12 + (m - 1 - now.getMonth()) + 1) : 0;
    const remaining = Math.max(0, g.target - current);
    const needed = monthsLeft ? remaining / monthsLeft : remaining;
    const ago = a ? state.data.balAgo?.[a.id] : undefined;
    const [ay, am, ad] = ago ? ago.d.split('-').map(Number) : [];
    const monthsAgo = ago ? Math.max(1, (now - new Date(ay, am - 1, ad)) / 86400000 / 30.44) : 0;
    const rate = ago ? (current - ago.v) / monthsAgo : null;
    let status = 'none';
    if (current >= g.target) status = 'done';
    else if (monthsLeft && rate !== null) status = rate >= needed ? 'pace' : 'behind';
    return { a, current, monthsLeft, remaining, needed, status };
  }

  function goalsHtml() {
    const goals = state.data.goals || [];
    let h = `<div class="section-label"><span>Savings goals</span></div>`;
    if (!goals.length) {
      return h + `<div class="card"><button class="row goal-add" id="goal-add"><div class="name"><div>Set a savings goal</div>
        <div class="muted small">Track progress toward a target, like a vacation or emergency fund</div></div><span class="chev">›</span></button></div>`;
    }
    h += '<div class="card">';
    for (const g of goals) {
      const st = goalStatus(g);
      const pct = Math.min(100, (st.current / g.target) * 100);
      const when = g.date ? `by ${monthLabel(g.date).replace(/ (\d{4})$/, ' $1')}` : '';
      const note = st.status === 'done' ? 'Goal reached' : st.status === 'pace' ? 'on pace' : !st.monthsLeft ? `${fmt0(st.remaining)} to go`
        : `${fmt0(st.needed)}/mo needed`;
      h += `<button class="goal-row" data-goal="${g.row}"><span class="ic ic-piggy">${icon('piggy')}</span><div class="goal-body"><div class="budget-top"><span>${esc(g.name)}</span>
        <span>${fmt0(st.current)} <span class="of">of ${fmt0(g.target)}</span> <span class="chev">›</span></span></div>
        <div class="bar ${st.status === 'behind' ? 'warn' : ''}"><i style="width:${pct}%"></i></div>
        <div class="muted small goal-sub">${esc(st.a ? st.a.name.trim() : 'Account not found')}${when ? ' · ' + when : ''} · ${note}</div></div></button>`;
    }
    return h + `</div><button class="btn-soft btn-block goal-add-btn" id="goal-add">+ Add a goal</button>`;
  }

  function openGoalForm(g) {
    state.goalEditing = g || null;
    const accts = state.data.accounts.filter((a) => !a.hidden && !a.liability && a.number);
    $('goal-title').textContent = g ? 'Edit goal' : 'New savings goal';
    $('goal-name').value = g ? g.name : '';
    $('goal-target').value = g ? g.target : '';
    $('goal-date').value = g ? g.date : '';
    $('goal-account').innerHTML = accts.map((a) => `<option value="${esc(a.number)}">${esc(a.name.trim())} (${esc(a.number.replace(/\D/g, '').slice(-4))})</option>`).join('');
    if (g) $('goal-account').value = g.number;
    $('goal-delete').hidden = !g;
    $('goal-error').hidden = true;
    $('goal-backdrop').hidden = false;
    $('goal-sheet').hidden = false;
  }

  function closeGoalForm() {
    $('goal-backdrop').hidden = true;
    $('goal-sheet').hidden = true;
    state.goalEditing = null;
  }

  async function submitGoal(deleted) {
    const g = state.goalEditing;
    const name = $('goal-name').value.trim();
    const target = Math.abs(Number(String($('goal-target').value).replace(/[$,]/g, '')));
    const date = $('goal-date').value;
    const number = $('goal-account').value;
    if (!deleted && (!name || !target || !number)) {
      $('goal-error').textContent = 'Enter a name, a target amount and an account.';
      $('goal-error').hidden = false;
      return;
    }
    if (deleted && !window.confirm(`Delete the goal “${g.name}”?`)) return;
    const acct = state.data.accounts.find((a) => a.number === number);
    closeGoalForm();
    toast('Saving…', 0);
    try {
      await source.saveGoal({ row: g ? g.row : null, original: g ? g.name : '', name, target, date, number,
        accountName: acct ? acct.name.trim() : '', deleted: !!deleted });
      toast(deleted ? 'Goal deleted' : 'Goal saved');
    } catch (e) {
      toast(e instanceof AuthError ? 'Your sign-in expired, so the goal wasn’t saved.' : (e.message || "Couldn't save the goal."), 4000);
    }
    await loadData({ quiet: true });
  }

  function renderHome() {
    const accts = state.data.accounts.filter((a) => !a.hidden);
    const net = accts.reduce((s, a) => s + a.balance, 0);
    const start = state.data.netWorthStart;
    let change = '';
    if (start !== null) {
      const d = net - start;
      change = `<div class="${d >= 0 ? 'pos' : 'neg'} small">${d >= 0 ? '+' : '−'}${fmt0(Math.abs(d))} this month</div>`;
    }

    let html = `<div class="hero photo photo-accounts"><div class="label">Net worth</div><div class="big"><span data-count="${net}">${fmt0(net)}</span></div>${change}</div>`;
    html += goalsHtml();
    html += renderClass('Assets', accts.filter((a) => !a.liability), ASSET_ORDER);
    html += renderClass('Liabilities', accts.filter((a) => a.liability), LIABILITY_ORDER);
    if (!accts.length) html += emptyHtml('list', 'No accounts yet', 'Accounts appear here once Tiller fills the Accounts tab.');
    html += `<div class="footnote">Updated ${ago(state.loadedAt)}${DEMO ? ' · demo data' : ''}</div>`;
    $('view-home').innerHTML = html;
  }

  const thisMonth = () => localKey(new Date()).slice(0, 7);
  const WARN_AT = 0.85;   // yellow once this share of the budget is spent
  const OVER_BY = 10;     // red once spending is this many dollars over budget
  // 'over' (red) at $10+ over budget; 'warn' (yellow) from 85% used up to that point;
  // '' (green) while on track. Spending within $1 of the budget counts as on track:
  // a bill paid in full is done, not a warning. With no budget, any spending counts as over it.
  const budgetStatus = (spent, budget) => {
    budget = budget > 0 ? budget : 0;
    if (spent >= budget + OVER_BY) return 'over';
    if (budget && Math.abs(budget - spent) <= 1) return '';
    if (!budget) return spent > 0.005 ? 'warn' : '';
    return spent >= budget * WARN_AT ? 'warn' : '';
  };

  // Budget for a category in a month ('YYYY-MM'), from that month's column on the Categories tab.
  const budgetFor = (c, month) => (c.budgets ? c.budgets[month] || 0 : c.budget || 0);
  // Unused (or overspent) budget brought into a month, for categories set to carry over.
  const carriedFor = (c, month) => window.Insights.carriedIn(state.data, c, month);
  const budgetMonth = () => state.budgetMonth || thisMonth();
  // The current month is kept as '' so the screen moves on when the month turns. A month that
  // isn't loaded (after a sign-in reload) goes back to this month instead of showing $0.
  function checkBudgetMonth() {
    if (state.budgetMonth && (state.budgetMonth === thisMonth() || !budgetMonths().includes(state.budgetMonth))) state.budgetMonth = '';
  }

  // Months to offer on the Budget screen: any month with a budget or transactions, up to this one.
  function budgetMonths() {
    const now = thisMonth();
    const keys = new Set(state.data.txns.map((t) => t.date.slice(0, 7)));
    for (const c of state.data.categories) for (const k of Object.keys(c.budgets || {})) keys.add(k);
    keys.add(now);
    // Months before the loaded history would show $0 spent, so they're offered via "Load months before…" instead.
    const from = state.fullHistory || !state.data.historyFrom ? '' : state.data.historyFrom.slice(0, 7);
    return [...keys].filter((k) => k <= now && k >= from).sort().reverse();
  }

  // ‹ Month › : arrows step one month; tapping the name opens the full list.
  function budgetMonthSelect() {
    const cur = budgetMonth();
    const months = budgetMonths();
    const i = months.indexOf(cur);
    const prev = months[i + 1], next = i > 0 ? months[i - 1] : null;
    return `<div class="month-nav"><button class="mn-arrow" data-mstep="${prev || ''}" aria-label="Previous month"${prev ? '' : ' disabled'}>‹</button>
      <select id="budget-month" class="month-select" aria-label="Month">${months
      .map((k) => `<option value="${k}"${k === cur ? ' selected' : ''}>${monthLabel(k)}</option>`).join('')}${olderOption()}</select>
      <button class="mn-arrow" data-mstep="${next || ''}" aria-label="Next month"${next ? '' : ' disabled'}>›</button></div>`;
  }

  function stepBudgetMonth(dir) {   // dir 1 = next month, -1 = previous
    const months = budgetMonths();
    const i = months.indexOf(budgetMonth());
    const to = i < 0 ? null : months[i - dir];
    if (!to) return;
    state.budgetMonth = to;
    state.chartOpen = null;
    renderBudget();
  }

  // Fixed bills (mortgage, insurance, utilities…) are paid once a month, so they're left out of
  // pace checks and the "Everyday" chart. "Fixed bill categories" on the Automation Settings tab
  // overrides the guess.
  const FIXED_NAME = /mortgage|\brent\b|insurance|utilit|electric|water|sewer|trash|internet|phone|mobile|cable|subscription|loan|hoa\b|tuition|day ?care|child ?care|charit|donation|tithe|tax/i;
  function isFixedCat(name) {
    const list = state.data.fixedCats;
    if (list && list.length) return list.includes(String(name).trim().toLowerCase());
    return FIXED_NAME.test(name);
  }

  // One line under a budget bar: how much is left, and whether spending is on pace for the month.
  function budgetPace(c, elapsed) {
    const left = c.budget - c.spent;
    if (!c.budget && !c.plain && !c.carried) return { cls: 'warn', bar: 'warn', text: 'No budget' };
    if (c.spent >= c.budget + OVER_BY) return { cls: 'over', bar: 'over', text: `${fmt0(c.spent - c.budget)} over` };
    if (isFixedCat(c.name)) {
      if (Math.abs(left) <= 1 || c.spent >= c.budget) return { cls: 'ok', bar: '', text: 'Paid' };
      return { cls: '', bar: '', text: c.spent > 0.005 ? `${fmt0(left)} left` : 'Not paid yet' };
    }
    if (left <= -0.5) return { cls: 'warn', bar: 'warn', text: `${fmt0(-left)} over` };   // over, but by less than OVER_BY
    if (elapsed >= 1) return { cls: '', bar: '', text: `${fmt0(left)} under` };
    const ahead = c.spent > 5 && c.spent > c.budget * elapsed * 1.1;
    return ahead ? { cls: 'warn', bar: 'warn', text: `${fmt0(left)} left · ahead of pace` }
      : { cls: 'ok', bar: '', text: `${fmt0(left)} left · on pace` };
  }

  function renderBudget() {
    updateBack();
    checkBudgetMonth();
    if (state.budgetView === 'year' && !state.budgetCat && !state.chartFull) { renderBudgetYear(); return; }
    if (state.budgetCat) { renderBudgetDetail(state.budgetCat); return; }
    if (state.chartFull) { renderChartFull(); return; }
    const month = budgetMonth();
    const spent = {};
    for (const t of state.data.txns) {
      if (t.date.startsWith(month)) spent[t.category] = (spent[t.category] || 0) - t.amount;
    }
    const all = expenseCategories().map((c) => ({ ...c, plain: budgetFor(c, month), carried: carriedFor(c, month), spent: spent[c.name] || 0 })).map((c) => ({ ...c, budget: c.plain + c.carried }));
    const items = all.filter((c) => !fundOf(c) && (c.plain > 0 || Math.abs(c.carried) >= 0.5 || Math.abs(c.spent) >= 0.01));
    const fromSavings = all.filter((c) => fundOf(c)).reduce((s, c) => s + c.spent, 0);

    const totalBudget = items.reduce((s, c) => s + c.budget, 0);
    const totalSpent = items.reduce((s, c) => s + c.spent, 0);
    const carriedTotal = items.reduce((s, c) => s + c.carried, 0);
    const left = totalBudget - totalSpent;
    const [y, m] = month.split('-').map(Number);
    const monthName = new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long' });
    let when = 'Month complete';
    if (month === thisMonth()) {
      const now = new Date();
      const daysLeft = new Date(y, m, 0).getDate() - now.getDate();
      when = daysLeft === 0 ? 'Last day of the month' : `${daysLeft} day${daysLeft === 1 ? '' : 's'} to go`;
    }
    // Ring on the right: how much of the budget is used, with a tick for how far through the month we are.
    const usedPct = totalBudget > 0 ? Math.max(0, Math.min(1, totalSpent / totalBudget)) : 0;
    const dim = new Date(y, m, 0).getDate();
    const elapsed = month < thisMonth() ? 1 : month > thisMonth() ? 0 : Math.min(1, new Date().getDate() / dim);
    const C = 2 * Math.PI * 15.915;
    const ringStatus = budgetStatus(totalSpent, totalBudget);
    const ring = totalBudget > 0 ? `<div class="ring ${ringStatus}" role="img" aria-label="${Math.round(usedPct * 100)}% of budget used">
      <svg viewBox="0 0 42 42"><circle class="ring-track" cx="21" cy="21" r="15.915"/>
      <circle class="ring-arc" cx="21" cy="21" r="15.915" stroke-dasharray="${(usedPct * C).toFixed(2)} ${C.toFixed(2)}"/>
      <line class="ring-tick" x1="21" y1="3.2" x2="21" y2="7.2" transform="rotate(${(elapsed * 360).toFixed(1)} 21 21)"/></svg>
      <div class="ring-mid"><b>${Math.round(usedPct * 100)}%</b><span>used</span></div></div>` : '';
    let html = `<div class="hero photo photo-budget budget-hero"><div class="hero-text">
      <div class="big"><span data-count="${totalSpent}">${fmt0(totalSpent)}</span> <span class="muted small" style="font-weight:400">${totalBudget > 0 ? `of ${fmt0(totalBudget)}` : 'spent'}</span></div>
      <div class="small ${totalBudget > 0 && ringStatus === 'over' ? 'neg' : 'muted'}">${totalBudget <= 0 ? `No budget set for ${monthName}` : left >= 0 ? fmt0(left) + ' left' : fmt0(-left) + ' over'} · ${when}</div>
      ${Math.abs(carriedTotal) >= 1 ? `<div class="small muted">${carriedTotal > 0 ? `Includes ${fmt0(carriedTotal)} carried over` : `After ${fmt0(-carriedTotal)} overspent earlier`}</div>` : ''}
      ${fromSavings >= 1 ? `<div class="small muted">Plus ${fmt0(fromSavings)} paid from savings</div>` : ''}</div>${ring}</div>`;
    html += planHtml(month, totalBudget, totalSpent, all);
    html += budgetViewSeg() + budgetMonthSelect() + budgetPickHtml('');
    html += donutHtml(month);

    // Spending with no category isn't in any budget line; show it so the totals stay honest.
    const uncat = state.data.txns.filter((t) => !t.category && t.amount < 0 && t.date.startsWith(month));
    if (uncat.length) {
      const total = -uncat.reduce((s, t) => s + t.amount, 0);
      html += `<div class="card uncat-card"><div class="row"><div class="name"><div>Needs a category</div>
        <div class="muted small">${uncat.length} transaction${uncat.length === 1 ? '' : 's'} not counted in any budget</div></div>
        <div class="amt">${fmt0(total)}</div></div>
        ${reviewQueue().length ? '<button class="btn-mini" id="budget-review">Review</button>' : ''}</div>`;
    }

    const row = (c) => {
      const pace = budgetPace(c, elapsed);
      const w = c.budget > 0 ? Math.min(100, Math.max(0, (c.spent / c.budget) * 100)) : (c.spent > 0 || c.budget < 0 ? 100 : 0);
      const brought = Math.abs(c.carried) >= 0.5 ? ` · ${c.carried > 0 ? `${fmt0(c.carried)} carried over` : `${fmt0(-c.carried)} overspent earlier`}` : '';
      // Tick: where spending would be by today if it were spread evenly over the month.
      const tick = elapsed > 0 && elapsed < 1 && c.budget > 0 && !isFixedCat(c.name) ? `<span class="pace-tick" style="left:${(elapsed * 100).toFixed(1)}%"></span>` : '';
      return `<button class="budget-item" data-cat="${esc(c.name)}"><div class="budget-top"><span>${esc(c.name)}</span>
        <span>${fmt0(c.spent)} <span class="of">/ ${fmt0(c.budget)}</span> <span class="chev">›</span></span></div>
        <div class="bar-wrap"><div class="bar ${pace.bar}"><i style="width:${w}%"></i></div>${tick}</div>
        <div class="pace ${pace.cls}">${pace.text}${brought}</div></button>`;
    };
    if (items.length) html += `<div class="budget-sort">${segHtml('bsort', [['group', 'Sections'], ['az', 'A to Z'], ['spent', 'Most spent']], budgetSort())}</div>`;
    if (items.length && budgetSort() !== 'group') {
      html += `<div class="card">${items.slice().sort(budgetSort() === 'az' ? byName : (x, y) => y.spent - x.spent || byName(x, y)).map(row).join('')}</div>`;
    } else {
      for (const g of [...new Set(items.map((c) => c.group))].sort(byGroup)) {
        const list = items.filter((c) => c.group === g).sort(byName), add = (k) => list.reduce((s, c) => s + c[k], 0);
        html += `<div class="section-label"><span>${groupIcon(g)}${esc(g)}</span>${list.length > 1 ? `<span>${fmt0(add('spent'))} of ${fmt0(add('budget'))}</span>` : ''}</div><div class="card">${list.map(row).join('')}</div>`;
      }
    }
    html += savingsHtml(month, all);
    if (!items.length) html += emptyHtml('chart', `Nothing to show for ${monthName}`, 'Set budgets on the Categories tab, or pick another month.');
    $('view-budget').innerHTML = html;
  }

  // After a savings amount: a green check once it has been transferred that month, a red X until then.
  const moveMark = (done) => `<svg class="move-mark ${done ? 'yes' : 'no'}" viewBox="0 0 24 24" role="img" aria-label="${done ? 'Transferred' : 'Not transferred'}"><circle cx="12" cy="12" r="11"/><path d="${done ? 'M7 12.5l3.3 3.3L17 9' : 'M8 8l8 8M16 8l-8 8'}"/></svg>`;

  // Right under the photo: the month's budgeted income next to its budgeted spending (the same
  // total as the photo), each with what has happened so far. Then what should go to savings, and what
  // that leaves (from plain budgets: money carried over was earned in an earlier month).
  function planHtml(month, budget, spent, cats) {
    const income = state.data.categories.filter((c) => /income/i.test(c.type) && !c.hidden), names = new Set(income.map((c) => c.name));
    const expected = income.reduce((s, c) => s + budgetFor(c, month), 0);
    const got = state.data.txns.reduce((s, t) => s + (names.has(t.category) && t.date.startsWith(month) ? t.amount : 0), 0);
    const savings = window.Insights.savingsPlan(state.data, month).filter((g) => g.amount >= 0.5), toSave = savings.reduce((s, g) => s + g.amount, 0);
    if (!expected && !budget && !toSave) return '';
    const left = Math.round(expected - cats.filter((c) => !fundOf(c)).reduce((s, c) => s + c.plain, 0) - toSave);
    const line = (label, v, cls = '') => `<div><span>${label}</span><b class="${cls}">${v}</b></div>`;
    const so = month === thisMonth() ? ' so far' : '';
    const part = (label, plan, now, word) => `<div class="ins-stat"><span>${label}</span><b>${plan ? fmt0(plan) : 'Not set'}</b><span>${fmt0(now)} ${word}${so}</span></div>`;
    return `<div class="card ins-card plan-card"><div class="ins-stats">${part('Expected income', expected, got, 'in')}${part('Expected spending', budget, spent, 'spent')}</div>
      ${savings.length ? `<div class="ins-lines marked">${savings.map((g) => line(`To ${esc(g.name)}`, fmt0(g.amount) + moveMark(window.Insights.transferred(state.data, g.digits, month, g.amount)))).join('')}${expected ? line(left < 0 ? 'Short' : 'Left over', fmt0(Math.abs(left)), left < 0 ? 'neg' : '') : ''}</div>` : ''}</div>`;
  }

  const expenseCategories = () => state.data.categories.filter((c) => /expense/i.test(c.type) && !c.hidden);
  // The savings target a category is paid from, if any (see fundOf in insights.js).
  const fundOf = (c) => window.Insights.fundOf(state.data, c);
  const SORT_KEY = 'pf_budget_sort';
  const budgetSort = () => (['az', 'spent'].includes(store.get(SORT_KEY)) ? store.get(SORT_KEY) : 'group');
  const budgetViewSeg = () => `<div class="ins-span">${segHtml('bview', [['month', 'Month'], ['year', 'Edit budget']], state.budgetView)}</div>`;

  // Jump straight to a category: its transactions, or its budget form in the year view.
  function budgetPickHtml(cur, cats = expenseCategories()) {
    const opt = (c) => `<option value="${esc(c.name)}"${c.name === cur ? ' selected' : ''}>${esc(c.name.trim())}</option>`;
    const groups = [...new Set(cats.map((c) => c.group))].sort(byGroup);
    return `<select id="budget-pick" class="ins-select" aria-label="Go to a category"><option value="">${cur ? 'All categories' : 'Go to a category…'}</option>${budgetSort() === 'group'
      ? groups.map((g) => `<optgroup label="${esc(g)}">${cats.filter((c) => c.group === g).sort(byName).map(opt).join('')}</optgroup>`).join('')
      : cats.slice().sort(byName).map(opt).join('')}</select>`;
  }

  // Money set aside each month, kept apart from spending. A category with the same name as a
  // savings target (such as Travel) is listed under it: that money was saved first, then spent.
  function savingsHtml(month, cats) {
    const targets = state.data.savings || [];
    if (!targets.length) return '';
    const from = `${month.slice(0, 4)}-01`;
    const inYear = (name) => -state.data.txns.filter((t) => t.category === name && t.date.slice(0, 7) >= from && t.date.slice(0, 7) <= month).reduce((s, t) => s + t.amount, 0);
    return `<div class="section-label"><span><span class="gi">${icon('piggy')}</span>Savings</span><span>set aside, not spent</span></div><div class="card">${targets.map((g) => {
      const put = window.Insights.savedIn(state.data, g.digits, month), met = put >= g.target - 0.5, moved = window.Insights.transferred(state.data, g.digits, month, g.target);
      const acct = state.data.accounts.find((a) => !a.hidden && String(a.number).replace(/\D/g, '').endsWith(g.digits));
      const line = [moved && !met ? `Transferred · ${fmt0(window.Insights.movedIn(state.data, g.digits, month).out)} moved out` : put < -0.5 ? `${fmt0(-put)} taken out` : met ? 'Done' : `${fmt0(g.target - put)} to go`, acct ? `account holds ${fmt0(acct.balance)}` : ''].filter(Boolean).join(' · ');
      return `<div class="fund"><div class="budget-top"><span>${esc(g.name)}</span><span>${fmt0(put)} <span class="of">/ ${fmt0(g.target)}</span>${g.target >= 0.5 ? moveMark(moved) : ''}</span></div>
        <div class="bar"><i style="width:${g.target ? Math.min(100, Math.max(0, (put / g.target) * 100)).toFixed(1) : 0}%"></i></div><div class="pace ${met || moved ? 'ok' : ''}">${line}</div>
        ${cats.filter((c) => fundOf(c) === g).map((c) => ({ c, year: inYear(c.name) })).filter(({ c, year }) => Math.abs(c.spent) >= 0.5 || Math.abs(year) >= 0.5).map(({ c, year }) => `<button class="fund-cat budget-item" data-cat="${esc(c.name)}">
          <span>${esc(c.name.trim())} spending</span><span>${fmt0(c.spent)} <span class="of">· ${fmt0(year)} in ${yearSpan(month)}</span> <span class="chev">›</span></span></button>`).join('')}</div>`;
    }).join('')}</div>`;
  }

  // ---- The year's budget, category by month. Tapping a row opens the form that changes it.
  const budgetYears = () => [...new Set(state.data.categories.flatMap((c) => Object.keys(c.budgets || {})).map((k) => k.slice(0, 4)))].sort();
  const budgetYear = () => { const ys = budgetYears(); return ys.includes(state.budgetYear) ? state.budgetYear : ys.includes(thisMonth().slice(0, 4)) ? thisMonth().slice(0, 4) : ys[ys.length - 1]; };
  const monthsOf = (y) => Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`);
  const editableCats = () => state.data.categories.filter((c) => !c.hidden && /expense|income/i.test(c.type));
  function renderBudgetYear() {
    const y = budgetYear(), years = budgetYears(), at = years.indexOf(y);
    if (!y) { $('view-budget').innerHTML = budgetViewSeg() + emptyHtml('chart', 'No monthly budgets', 'Tiller keeps them in month columns on the Categories tab.'); return; }
    const old = $('view-budget').querySelector('.year-scroll'), keep = old && old.dataset.year === y ? old.scrollLeft : null;
    const months = monthsOf(y), now = thisMonth(), num = (v) => (Math.round(v) || 0).toLocaleString('en-US').replace('-', '−');
    const cats = editableCats(), income = cats.filter((c) => /income/i.test(c.type)), spending = cats.filter((c) => !/income/i.test(c.type));
    const per = (list) => months.map((m) => list.reduce((s, c) => s + budgetFor(c, m), 0));
    const add = (a) => a.reduce((s, v) => s + v, 0);
    const inn = per(income), rest = spending.filter((c) => !fundOf(c) || y < window.Insights.START.slice(0, 4)), out = per(rest), left = inn.map((v, i) => v - out[i]);
    // Savings get their own section, so a category paid from savings (Travel) isn't listed as spending too.
    const plans = months.map((m) => window.Insights.savingsPlan(state.data, m)), saving = plans.map((p) => add(p.map((g) => g.amount)));
    saving.forEach((v, i) => { left[i] -= v; });
    const cells = (vals) => vals.map((v, i) => `<td class="${months[i] === now ? 'now' : ''}${v ? '' : ' nil'}">${num(v)}</td>`).join('') + `<td class="sum">${num(add(vals))}</td>`;
    const catRow = (c) => `<tr data-bedit="${esc(c.name)}"><th scope="row"><button>${esc(c.name.trim())}</button></th>${cells(months.map((m) => budgetFor(c, m)))}</tr>`;
    const total = (label, vals, cls = '') => `<tr class="tot ${cls}"><th scope="row">${label}</th>${cells(vals)}</tr>`;
    const savingRows = (plans[0] || []).map((g, n) => (g.cats.length ? g.cats.slice().sort(byName).map((c) => catRow(c)).join('')
      : `<tr><th scope="row">${esc(g.name)}</th>${cells(plans.map((p) => p[n].amount))}</tr>`)).join('');
    const section = (title, list) => (list.length ? `<tr class="grp"><th scope="rowgroup">${esc(title)}</th><td colspan="13"></td></tr>${list.sort(byName).map(catRow).join('')}` : '');
    const arrow = (v, label, sign) => `<button class="mn-arrow" data-byear="${v || ''}" aria-label="${label}"${v ? '' : ' disabled'}>${sign}</button>`;
    let html = `<div class="hero photo photo-budget"><div class="label">${y} budget</div><div class="big">${fmt0(add(out))} <span class="muted small" style="font-weight:400">of spending</span></div>
      <div class="small muted">${fmt0(add(inn))} income${add(saving) ? ` · ${fmt0(add(saving))} to savings` : ''} · ${Math.round(add(left)) >= 0 ? `${fmt0(Math.abs(add(left)))} left over` : `${fmt0(-add(left))} short`}</div></div>`;
    html += budgetViewSeg() + `<div class="month-nav">${arrow(years[at - 1], 'Previous year', '‹')}<div class="month-select ins-year">${y}</div>${arrow(years[at + 1], 'Next year', '›')}</div>` + budgetPickHtml('', cats);
    html += `<div class="card year-card"><div class="year-scroll" data-year="${y}" tabindex="0" role="region" aria-label="${y} budget by month"><table class="year-table"><thead><tr><th>Category</th>${months.map((m) => `<th class="${m === now ? 'now' : ''}">${new Date(+y, +m.slice(5) - 1, 1).toLocaleDateString('en-US', { month: 'short' })}</th>`).join('')}<th>Year</th></tr></thead><tbody>
      ${total('Income', inn)}${total('Spending', out)}${add(saving) ? total('Savings', saving) : ''}${total('Left over', left, 'left')}
      ${section('Income', income)}${add(saving) ? `<tr class="grp"><th scope="rowgroup">Savings</th><td colspan="13"></td></tr>${savingRows}` : ''}${[...new Set(rest.map((c) => c.group))].sort(byGroup).map((g) => section(g, rest.filter((c) => c.group === g))).join('')}</tbody></table></div></div>
      <div class="footnote">Tap a category to change its months. Slide the table sideways to see the rest of the year. Changes save to the Categories tab in Tiller.${(plans[0] || []).some((g) => !g.cats.length) ? ' Savings without a category use the target on the Automation Settings tab.' : ''}</div>`;
    $('view-budget').innerHTML = html;
    const box = $('view-budget').querySelector('.year-scroll'), cur = box.querySelector('thead .now');
    box.scrollLeft = keep !== null ? keep : cur ? Math.max(0, cur.offsetLeft - box.querySelector('thead th').offsetWidth) : 0;
  }

  const budgetText = (v) => (Math.round(v * 100) % 100 ? v.toFixed(2) : String(Math.round(v)));
  function openBudgetForm(name, year = budgetYear()) {
    const c = editableCats().find((x) => x.name === name);
    if (!c || !year) return;
    const months = monthsOf(year).filter((m) => m in (c.budgets || {})), now = thisMonth();
    if (!months.length) { toast(`The Categories tab has no months for ${year}`); return; }
    state.budgetEditing = { name, year, was: Object.fromEntries(months.map((m) => [m, budgetFor(c, m)])) };
    const sign = /income/i.test(c.type) ? 1 : -1, seen = {};
    for (const t of state.data.txns) if (t.category === name) seen[t.date.slice(0, 7)] = (seen[t.date.slice(0, 7)] || 0) + sign * t.amount;
    const since = state.fullHistory || !state.data.historyFrom ? '' : state.data.historyFrom.slice(0, 7);
    $('budget-title').textContent = name.trim();
    $('budget-months').innerHTML = months.map((m) => `<label class="field"><span>${monthShort(m)}${m <= now && m >= since ? ` <em>${fmt0(seen[m] || 0)} ${sign > 0 ? 'in' : 'spent'}</em>` : ''}</span>
      <input data-bm="${m}" type="text" inputmode="decimal" autocomplete="off" value="${budgetText(budgetFor(c, m))}" aria-label="${monthLabel(m)} budget"></label>`).join('');
    const from = months.find((m) => m >= now) || months[0];
    $('budget-from').innerHTML = months.map((m) => `<option value="${m}"${m === from ? ' selected' : ''}>${m === months[0] ? 'All year' : `${monthShort(m)} on`}</option>`).join('');
    $('budget-fill').value = '';
    $('budget-error').hidden = true;
    lockBudgetForm(state.budgetEditing, false);
    updateBudgetForm();
    $('budget-backdrop').hidden = false;
    $('budget-sheet').hidden = false;
    $('budget-sheet').scrollTop = 0;
  }
  function closeBudgetForm() {
    state.budgetEditing = null;
    $('budget-backdrop').hidden = true;
    $('budget-sheet').hidden = true;
  }
  const readMoney = (text) => { const v = String(text).replace(/[$,\s]/g, ''); return /^\d*\.?\d*$/.test(v) && v !== '.' ? Math.round(Number(v || 0) * 100) / 100 : NaN; };
  // The months whose amount differs from the sheet; null when one can't be read as money.
  function budgetChanges() {
    const now = {};
    for (const el of $('budget-months').querySelectorAll('[data-bm]')) {
      const v = readMoney(el.value);
      if (!isFinite(v)) return null;
      if (Math.round(v * 100) !== Math.round(state.budgetEditing.was[el.dataset.bm] * 100)) now[el.dataset.bm] = v;
    }
    return now;
  }
  function updateBudgetForm() {
    if (state.budgetEditing.saving) return;
    const e = state.budgetEditing, now = budgetChanges(), n = now ? Object.keys(now).length : 0;
    const total = (o) => Object.values(o).reduce((s, v) => s + v, 0), was = total(e.was), after = now ? total({ ...e.was, ...now }) : was;
    $('budget-sub').textContent = `${e.year}: ${fmt0(after)}${n && Math.round(after - was) ? ` (${signed(after - was)})` : ''}`;
    $('budget-save').disabled = !n;
    $('budget-save').textContent = n ? `Save ${n} month${n === 1 ? '' : 's'}` : now ? 'No changes' : 'Check the amounts';
  }
  // While a save is running nothing can be typed, so no edit is lost when the form closes.
  function lockBudgetForm(e, on) {
    e.saving = on;
    for (const el of $('budget-sheet').querySelectorAll('input, select, #budget-fill-btn')) el.disabled = on;
  }
  // After a save that failed, or whose answer never arrived: compare the form with what the sheet
  // holds now, so it can be saved again (or closed, if the change did go through).
  function recheckBudgetForm() {
    const e = state.budgetEditing, c = state.data.categories.find((x) => x.name === e.name);
    if (!c || e.saving) return;
    e.failed = false;
    const moved = [];
    for (const el of $('budget-months').querySelectorAll('[data-bm]')) {
      const m = el.dataset.bm, v = budgetFor(c, m), same = (a, b) => Math.round(a * 100) === Math.round(b * 100);
      if (same(v, e.was[m])) continue;
      const typed = readMoney(el.value);
      if (same(typed, e.was[m])) el.value = budgetText(v);        // not one of the user's changes
      if (!same(typed, v)) moved.push(`${monthShort(m)} is now ${fmt0(v)}`);
      e.was[m] = v;
    }
    const left = budgetChanges();
    if (left && !Object.keys(left).length && !moved.length) { closeBudgetForm(); toast(`${e.name.trim()} budget saved`, 3000); return; }
    updateBudgetForm();
    if (moved.length) $('budget-error').textContent = `The sheet has changed: ${moved.join(', ')}. ${left && Object.keys(left).length ? 'Save again to use your amounts.' : 'Check the amounts.'}`;
  }
  function fillBudgetForm() {
    const v = readMoney($('budget-fill').value);
    if (!$('budget-fill').value.trim() || !isFinite(v)) { $('budget-fill').focus(); return; }
    for (const el of $('budget-months').querySelectorAll('[data-bm]')) if (el.dataset.bm >= $('budget-from').value) el.value = budgetText(v);
    updateBudgetForm();
  }
  async function submitBudget() {
    const e = state.budgetEditing, now = e && budgetChanges();
    if (!now || !Object.keys(now).length || $('budget-save').disabled) return;
    lockBudgetForm(e, true);
    $('budget-save').disabled = true;
    $('budget-save').textContent = 'Saving…';
    $('budget-error').hidden = true;
    try {
      await source.saveBudget(e.name, Object.fromEntries(Object.keys(now).map((m) => [m, e.was[m]])), now);
      // Show it right away; the reload below confirms it.
      const c = state.data.categories.find((x) => x.name === e.name);
      if (c) Object.assign(c.budgets, now);
      dataChanged();
      if (state.budgetEditing === e) closeBudgetForm();
      render();
      toast(`${e.name.trim()} budget saved`, 3000);
      await loadData({ quiet: true });
    } catch (err) {
      const text = err instanceof AuthError ? 'Your sign-in expired before this was confirmed. Close this, sign in again and check the amounts.' : (err.message || "Couldn't save the budget.");
      if (state.budgetEditing !== e) { toast(text, 4000); return; }
      lockBudgetForm(e, false);
      e.failed = !(err instanceof AuthError);
      updateBudgetForm();
      $('budget-error').textContent = text;
      $('budget-error').hidden = false;
      if (!(err instanceof AuthError)) loadData({ quiet: true });   // show what the sheet really holds
    }
  }

  // Spending by expense category for the month, or the year up to that month, largest first.
  function spendingByCategory(month) {
    const from = state.chartRange === 'year' ? month.slice(0, 4) + '-01' : month;
    const types = new Map(state.data.categories.map((c) => [c.name, c]));
    const sums = new Map();
    for (const t of state.data.txns) {
      const m = t.date.slice(0, 7);
      if (m < from || m > month) continue;
      const c = types.get(t.category);
      if (!c || c.hidden || !/expense/i.test(c.type)) continue;
      if (state.chartScope === 'everyday' && isFixedCat(c.name)) continue;
      sums.set(t.category, (sums.get(t.category) || 0) - t.amount);
    }
    const rows = [...sums].filter(([, v]) => v > 0.5).sort((a, b) => b[1] - a[1]);
    // A category with more refunds than spending can't be a slice, but it still counts in the total.
    rows.net = [...sums.values()].reduce((s, v) => s + v, 0);
    return rows;
  }

  // What a year's total up to `month` covers: "2026 so far", "2026", "Jan–Nov 2026", or fewer
  // months when the loaded history starts partway through the year.
  function yearSpan(month) {
    const y = month.slice(0, 4), from = state.fullHistory || !state.data.historyFrom ? '' : state.data.historyFrom.slice(0, 7);
    const first = from > `${y}-01` ? from : `${y}-01`;
    if (first === month) return `${monthShort(month)} ${y}`;
    if (first > `${y}-01`) return `${monthShort(first)}–${monthShort(month)} ${y}`;
    if (month === thisMonth() && localKey(new Date()).slice(5) !== '12-31') return `${y} so far`;
    return month.slice(5) === '12' ? y : `Jan–${monthShort(month)} ${y}`;
  }
  const chartLabel = (month) => (state.chartRange === 'year' ? yearSpan(month)
    : state.chartScope === 'everyday' ? 'everyday'
    : new Date(+month.slice(0, 4), +month.slice(5, 7) - 1, 1).toLocaleDateString('en-US', { month: 'long' }));

  const rangeSeg = () => {
    const year = state.chartRange === 'year';
    const everyday = state.chartScope === 'everyday';
    return `<div class="seg"><button data-scope="all" class="${everyday ? '' : 'on'}">All</button><button data-scope="everyday" class="${everyday ? 'on' : ''}">Everyday</button></div>
      <div class="seg"><button data-range="month" class="${year ? '' : 'on'}">Month</button><button data-range="year" class="${year ? 'on' : ''}">Year</button></div>`;
  };

  // Donut arcs for [{ v, cls, name }] slices, starting at 12 o'clock.
  function arcsHtml(slices, total, attrs) {
    let offset = 25;
    return slices.map((sl) => {
      const len = (sl.v / total) * 100;
      const dash = Math.max(len - (slices.length > 1 ? 0.6 : 0), 0.1);
      const arc = `<circle class="arc ${sl.cls}" cx="21" cy="21" r="15.915" stroke-dasharray="${dash} ${100 - dash}" stroke-dashoffset="${offset}"${attrs(sl)}></circle>`;
      offset -= len;
      return arc;
    }).join('');
  }

  // Small chart on the Budget screen: top 5 categories plus Other. Tapping it opens the full chart.
  const donutTotal = (v, y) => `<text x="21" y="${y}" class="donut-total${fmt0(v).length > 7 ? ' long' : ''}">${fmt0(v)}</text>`;
  const refundNote = (rows, total) => (total - rows.net > 0.5 ? `<div class="muted small donut-note">The total takes off ${fmt0(total - rows.net)} in categories with more refunds than spending.</div>` : '');
  function donutHtml(month) {
    const rows = spendingByCategory(month);
    if (!rows.length) {
      return state.chartScope === 'everyday' ? `<div class="card donut-card"><div class="donut-head">${rangeSeg()}</div>
        <div class="muted small center donut-note">No everyday spending in ${esc(state.chartRange === 'year' ? yearSpan(month) : monthLabel(month))}.</div></div>` : '';
    }
    const total = rows.reduce((s, r) => s + r[1], 0);
    const top = rows.slice(0, 5);
    const other = rows.slice(5).reduce((s, r) => s + r[1], 0);
    const slices = top.map(([name, v], i) => ({ name, v, cls: `p${i + 1}` }));
    if (other > 0.5) slices.push({ name: 'Other', v: other, cls: 'p6' });
    const arcs = arcsHtml(slices, total, () => '');
    const label = chartLabel(month);
    const legend = slices.map((sl) => `<div class="leg-row">
      <span><i class="dot ${sl.cls}"></i>${esc(sl.name.trim())}</span><span>${Math.round((sl.v / total) * 100)}%</span></div>`).join('');
    return `<div class="card donut-card" id="chart-open"><button class="sr-only">Show all categories</button><div class="donut-head">
      ${rangeSeg()}</div>
      <div class="donut-body"><svg viewBox="0 0 42 42" class="donut" role="img" aria-label="Spending by category">
        <circle class="track" cx="21" cy="21" r="15.915"></circle>${arcs}
        ${donutTotal(rows.net, 21)}<text x="21" y="26.5" class="donut-sub">${esc(label)}</text></svg>
      <div class="legend">${legend}</div></div>${refundNote(rows, total)}${everydayNote()}</div>`;
  }

  const everydayNote = () => (state.chartScope === 'everyday' ? '<div class="muted small donut-note">Leaves out fixed bills like mortgage, insurance, utilities and subscriptions.</div>' : '');

  // Full chart: every category, largest first. Tapping a category (or its slice) shows its
  // transactions right under it.
  function renderChartFull() {
    const month = budgetMonth();
    const rows = spendingByCategory(month);
    const total = rows.reduce((s, r) => s + r[1], 0);
    const open = state.chartOpen && rows.some(([n]) => n === state.chartOpen) ? state.chartOpen : null;
    const slices = rows.map(([name, v], i) => ({ name, v, cls: `c${i % 12}` }));
    const sel = open && slices.find((sl) => sl.name === open);
    const arcs = arcsHtml(slices, total, (sl) => ` data-chart-cat="${esc(sl.name)}"${open && sl.name !== open ? ' opacity="0.25"' : ''}`);
    const from = state.chartRange === 'year' ? month.slice(0, 4) + '-01' : month;
    let html = budgetMonthSelect();
    html += `<div class="card donut-card"><div class="donut-head">${rangeSeg()}</div>`;
    if (!rows.length) {
      $('view-budget').innerHTML = html + emptyHtml('chart', `No spending in ${esc(chartLabel(month))}`) + '</div>';
      return;
    }
    html += `<svg viewBox="0 0 42 42" class="donut donut-big" role="img" aria-label="Spending by category">
        <circle class="track" cx="21" cy="21" r="15.915"></circle>${arcs}
        ${donutTotal(sel ? sel.v : rows.net, sel ? 20 : 21.2)}
        <text x="21" y="${sel ? 24 : 25.4}" class="donut-sub">${esc(sel ? sel.name.trim().slice(0, 22) : chartLabel(month))}</text>
        ${sel ? `<text x="21" y="27.4" class="donut-sub">${Math.round((sel.v / total) * 100)}% of ${fmt0(total)}</text>` : ''}</svg>`;
    html += `<div class="muted small center">${rows.length} categor${rows.length === 1 ? 'y' : 'ies'} · tap one to see its transactions</div>${refundNote(rows, total)}</div><div class="card">`;
    for (const sl of slices) {
      const isOpen = sl.name === open;
      html += `<button class="all-cat${isOpen ? ' open' : ''}" data-chart-cat="${esc(sl.name)}">
        <i class="dot ${sl.cls}"></i><span class="all-name">${esc(sl.name.trim())}</span>
        <span class="all-amt">${fmt0(sl.v)}</span><span class="all-pct">${Math.round((sl.v / total) * 100)}%</span></button>`;
      if (isOpen) {
        const list = state.data.txns.filter((t) => t.category === sl.name && t.date.slice(0, 7) >= from && t.date.slice(0, 7) <= month)
          .sort((a, b) => b.date.localeCompare(a.date) || a.row - b.row);
        html += `<div class="all-tx">${list.map((t) => txRowHtml(t, dayLabel(t.date))).join('')}</div>`;
      }
    }
    $('view-budget').innerHTML = html + '</div>';
  }

  // One category's transactions for the chosen month, opened by tapping it on the Budget screen.
  function renderBudgetDetail(name) {
    const month = budgetMonth();
    const cat = state.data.categories.find((c) => c.name === name) || { name, budget: 0 };
    const fund = fundOf(cat);   // paid from savings, so there's no monthly budget to be over
    const carried = fund ? 0 : carriedFor(cat, month), plain = fund ? 0 : budgetFor(cat, month);
    const budget = plain + carried, has = !!(plain || carried);
    const list = state.data.txns
      .filter((t) => t.category === name && t.date.startsWith(month))
      .sort((a, b) => b.date.localeCompare(a.date) || a.row - b.row);
    const spent = -list.reduce((s, t) => s + t.amount, 0);
    const isOver = has && spent > budget + 0.005;
    const over = !fund && budgetStatus(spent, budget) === 'over';
    const w = budget > 0 ? Math.min(100, Math.max(0, (spent / budget) * 100)) : (spent > 0 || budget < 0 ? 100 : 0);
    const label = monthLabel(month);

    let html = `<div class="hero photo photo-budget"><div class="label">${esc(name)} · ${label}</div>
      <div class="big ${over ? 'neg' : ''}">${fmt0(spent)} <span class="muted small" style="font-weight:400">${fund ? 'spent' : `of ${fmt0(budget)}`}</span></div>
      <div class="small ${over ? 'neg' : 'muted'}">${has ? (isOver ? fmt0(spent - budget) + ' over' : fmt0(budget - spent) + ' left') : fund ? `Paid from ${esc(fund.name)} savings` : 'No budget set'} · ${list.length} transaction${list.length === 1 ? '' : 's'}</div>
      ${fund ? '' : `<div class="bar progress-total ${budgetStatus(spent, budget)}"><i style="width:${w}%"></i></div>`}</div>`;
    html += budgetPickHtml(name) + budgetMonthSelect();
    if (editableCats().some((c) => c.name === name)) html += `<button class="show-more" data-bedit="${esc(name)}">Edit this budget</button>`;
    html += carryHtml(cat, month, plain, carried);
    html += list.length ? txGroupsHtml(list, false) : emptyHtml('list', `No ${esc(name.trim())} transactions`, `Nothing in this category for ${label}.`);
    $('view-budget').innerHTML = html;
  }

  // Carry-over: what's left of a category's budget rolls into the next month, until January.
  function carryHtml(c, month, plain, carried) {
    if (!expenseCategories().some((x) => x.name === c.name) || fundOf(c)) return '';
    const on = (state.data.carry || []).includes(c.name.trim().toLowerCase()), first = month.slice(5) === '01';
    const line = !on ? 'Good for costs that come unevenly, like gifts or legal fees. What you don\'t spend is added to the next month, and overspending is taken off it. It starts over each January.'
      : first ? 'Starts fresh in January. What is left at the end of the month moves to February.'
      : Math.abs(carried) < 0.5 ? `Nothing to carry into ${monthOnly(month)}. The budget is ${fmt0(plain)}.`
      : `${fmt0(plain)} for ${monthOnly(month)} ${carried > 0 ? `+ ${fmt0(carried)} left` : `− ${fmt0(-carried)} overspent`} from earlier months = ${carried + plain < 0 ? '−' : ''}${fmt0(Math.abs(carried + plain))}.`;
    return `<div class="card carry-card"><div class="name"><div>Carry over what's left</div><div class="muted small">${line}</div></div>
      <button class="btn-mini${on ? ' solid' : ''}" id="carry-toggle" role="switch" aria-checked="${on}" aria-label="Carry over what's left"${state.carryBusy ? ' disabled' : ''}>${on ? 'On' : 'Off'}</button></div>`;
  }
  async function toggleCarry() {
    const name = state.budgetCat, on = !(state.data.carry || []).includes(name.trim().toLowerCase());
    if (state.carryBusy) return;
    state.carryBusy = true; renderBudget();
    let failed = '';
    try { state.data.carry = await source.saveCarry(name, on); } catch (e) {
      failed = e instanceof AuthError ? 'Your sign-in expired, so nothing changed.' : (e.message || "Couldn't save that.");
    }
    state.carryBusy = false;
    toast(failed || (on ? `${name.trim()} carries over` : `${name.trim()} no longer carries over`), failed ? 4000 : undefined);
    renderBudget();
  }

  // ---------- Insights ----------
  // The math lives in insights.js. This part only draws it.

  const INS = window.Insights;
  const INS_VIEWS = [['forecast', 'Forecast'], ['trends', 'Trends'], ['year', 'Year'], ['compare', 'Compare'], ['worth', 'Net worth'], ['bills', 'Bills'], ['review', 'Review'], ['trips', 'Trips']];
  const insToday = () => localKey(new Date());
  const insModel = () => cached('insights:' + insToday(), () => INS.model(state.data, insToday()));
  const insForecast = () => cached('forecast:' + insToday(), () => INS.forecast(insModel(), isFixedCat));
  const monthShort = (m) => new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1).toLocaleDateString('en-US', { month: 'short' });
  const monthOnly = (m) => new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1).toLocaleDateString('en-US', { month: 'long' });
  const dayShort = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
  const signed = (n) => (Math.round(n) === 0 ? '$0' : `${n > 0 ? '+' : '−'}${fmt0(Math.abs(n))}`);
  const segHtml = (attr, list, cur) => `<div class="seg">${list.map(([v, label]) => `<button data-${attr}="${v}" class="${v === cur ? 'on' : ''}" aria-pressed="${v === cur}">${label}</button>`).join('')}</div>`;
  const statHtml = (label, value, cls = '') => `<div class="ins-stat"><span>${label}</span><b class="${cls}">${value}</b></div>`;
  const insHero = (label, big, sub, cls = '') => `<div class="hero photo photo-insights"><div class="label">${label}</div>
    <div class="big">${big}</div><div class="small ${cls || 'muted'}">${sub}</div></div>`;

  function renderInsights() {
    updateBack();
    const v = state.insView;
    const md = insModel();
    // Picks that mean "now" are kept that way, so they move on with the month and the year.
    if (state.insMonth === md.month) state.insMonth = '';
    if (state.insYear === md.month.slice(0, 4)) state.insYear = '';
    if (state.insSpan === md.month.slice(0, 4)) state.insSpan = 'now';
    const body = { forecast: insForecastHtml, compare: insCompareHtml, trends: insTrendsHtml, year: insYearHtml, worth: insWorthHtml, bills: insBillListHtml, review: insReviewHtml, trips: insTripsHtml }[v](md);
    $('view-insights').innerHTML = body.hero + `<div class="ins-nav">${segHtml('ins', INS_VIEWS, v)}</div>` + body.html;
  }

  // A round top for a chart scale: 0, half and top get grid lines.
  function niceTop(v) {
    if (!(v > 0)) return 100;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((n) => n * p).find((n) => n >= v);
  }
  const axisMoney = (v) => (Math.abs(v) >= 1e6 ? `$${+(v / 1e6).toFixed(2)}M` : Math.abs(v) >= 1000 ? `$${+(v / 1000).toFixed(2)}k` : Math.abs(v) < 10 && v % 1 ? `$${v.toFixed(2)}` : `$${Math.round(v)}`).replace('$-', '−$');
  const CH = { w: 340, h: 176, l: 40, r: 4, t: 10, b: 20 };   // chart box, in drawing units
  const gridHtml = (y, ticks) => ticks.map((v) => `<line class="ch-grid" x1="${CH.l}" x2="${CH.w - CH.r}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>
    <text class="ch-t" x="${CH.l - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${axisMoney(v)}</text>`).join('');
  // A bar with a rounded top and a flat base.
  const barPath = (x, y, w, base) => {
    const h = base - y, r = Math.min(4, w / 2, h);
    return h < 0.5 ? '' : `M${x} ${base}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${base}Z`;
  };

  // Monthly bars. cols = [{ month, bars: [{ v, cls }], mark, est, label }]; mark is the budget for that month.
  function barsHtml(cols, sel, label) {
    const top = niceTop(Math.max(...cols.flatMap((c) => [...c.bars.map((b) => b.v), c.mark || 0])));
    const base = CH.h - CH.b, y = (v) => base - (Math.max(0, v) / top) * (base - CH.t);
    const step = (CH.w - CH.l - CH.r) / cols.length;
    const n = cols[0].bars.length, w = Math.min(24, (step - 5 - 2 * (n - 1)) / n);
    let out = gridHtml(y, [0, top / 2, top]);
    cols.forEach((c, i) => {
      const x0 = CH.l + step * i, left = x0 + (step - (w * n + 2 * (n - 1))) / 2;
      if (c.month === sel) out += `<rect class="ch-sel" x="${x0.toFixed(1)}" y="${CH.t - 6}" width="${step.toFixed(1)}" height="${CH.h - CH.t + 6}" rx="6"/>`;
      c.bars.forEach((b, j) => { out += `<path class="${b.cls}${c.est ? ' est' : ''}" d="${barPath(+(left + j * (w + 2)).toFixed(1), +y(b.v).toFixed(1), +w.toFixed(1), base)}"/>`; });
      if (c.mark) out += `<line class="ch-mark" x1="${(x0 + 1).toFixed(1)}" x2="${(x0 + step - 1).toFixed(1)}" y1="${y(c.mark).toFixed(1)}" y2="${y(c.mark).toFixed(1)}"/>`;
      out += `<text class="ch-t${c.month === sel ? ' on' : ''}" x="${(x0 + step / 2).toFixed(1)}" y="${CH.h - 5}" text-anchor="middle">${monthShort(c.month)[0]}</text>
        <rect class="ch-hit" data-pick="${c.month}" x="${x0.toFixed(1)}" y="0" width="${step.toFixed(1)}" height="${CH.h}" role="button" aria-label="${esc(c.label)}"><title>${esc(c.label)}</title></rect>`;
    });
    return `<svg class="chart" viewBox="0 0 ${CH.w} ${CH.h}" role="group" aria-label="${esc(label)}">${out}</svg>`;
  }

  // ---- Forecast: where this month will end, bills still to come, and what's safe to spend.
  function insForecastHtml(md) {
    const f = insForecast();
    const diff = f.projected - f.budget, name = monthOnly(f.month), last = f.day === f.dim;
    const hero = insHero(last ? `${name} spending` : `${name} is heading for`, `<span data-count="${f.projected}">${fmt0(f.projected)}</span>`,
      !f.budget ? 'No budget set for this month' : Math.abs(diff) < 1 ? `Right on the ${fmt0(f.budget)} budget` : `${fmt0(Math.abs(diff))} ${diff > 0 ? 'over' : 'under'} the ${fmt0(f.budget)} budget`,
      f.budget && diff >= OVER_BY ? 'neg' : '');
    const daysLeft = f.dim - f.day + 1;
    const left = f.budget - f.spent;
    let html = last ? `<div class="card ins-card"><div class="ins-stats">
      ${statHtml('Spent', fmt0(f.spent))}${statHtml(left < 0 ? 'Over budget' : 'Left', fmt0(Math.abs(left)), left <= -OVER_BY ? 'neg' : '')}
      ${statHtml('Bills not posted', fmt0(f.reserved))}</div>
      ${f.reserved >= 1 ? '<div class="muted small">Bills that haven\'t posted yet are listed below and aren\'t in the total.</div>' : ''}</div>`
      : `<div class="card ins-card"><div class="ins-stats">
      ${statHtml('Safe to spend', f.safe >= 0 ? fmt0(f.safe) : `${fmt0(-f.safe)} over`, f.safe < 0 ? 'neg' : '')}
      ${statHtml(`A day, for ${daysLeft} days`, f.safe > 0 ? fmt0(f.safe / daysLeft) : '$0')}
      ${statHtml('Bills to come', fmt0(f.reserved))}</div>
      <div class="muted small">Safe to spend is the month's budget, less what's spent and the bills still to come.</div></div>`;

    // Running total by day, then a dotted line to the projected month end.
    const typ = f.typical;   // the year so far, as an average month
    const top = niceTop(Math.max(f.projected, f.budget, ...f.cum, ...(typ ? typ.cum : []))), base = CH.h - CH.b;
    const y = (v) => base - (Math.max(0, v) / top) * (base - CH.t), x = (d) => CH.l + ((d - 1) / (f.dim - 1)) * (CH.w - CH.l - CH.r - 6);
    const pts = f.cum.map((v, i) => `${x(i + 1).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    html += `<div class="card ins-card"><div class="ins-key"><span><i class="k-line"></i>Spent</span>${last ? '' : '<span><i class="k-dot"></i>Projected</span>'}${typ ? `<span><i class="k-line k-typ"></i>Average month in ${typ.year}</span>` : ''}${f.budget ? '<span><i class="k-dash"></i>Budget</span>' : ''}</div>
      <svg class="chart" viewBox="0 0 ${CH.w} ${CH.h}" role="img" aria-label="Spent ${fmt0(f.spent)} by day ${f.day}${typ ? `, ${fmt0(typ.cum[f.day - 1])} by then in an average month` : ''}, projected ${fmt0(f.projected)} by day ${f.dim}, budget ${fmt0(f.budget)}">
      ${gridHtml(y, [0, top / 2, top])}
      ${f.budget ? `<line class="ch-mark" x1="${CH.l}" x2="${CH.w - CH.r}" y1="${y(f.budget).toFixed(1)}" y2="${y(f.budget).toFixed(1)}"/>` : ''}
      ${typ ? `<polyline class="ch-line s2" points="${typ.cum.map((v, i) => `${x(i + 1).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/>` : ''}
      <polyline class="ch-line" points="${pts}"/>
      ${last ? '' : `<line class="ch-line dotted" x1="${x(f.day).toFixed(1)}" y1="${y(f.spent).toFixed(1)}" x2="${x(f.dim).toFixed(1)}" y2="${y(f.projected).toFixed(1)}"/>
        <circle class="ch-end hollow" cx="${x(f.dim).toFixed(1)}" cy="${y(f.projected).toFixed(1)}" r="4"/>`}
      <circle class="ch-end" cx="${x(f.day).toFixed(1)}" cy="${y(f.spent).toFixed(1)}" r="4"/>
      <text class="ch-t" x="${CH.l}" y="${CH.h - 5}">${monthShort(f.month)} 1</text><text class="ch-t" x="${CH.w - CH.r}" y="${CH.h - 5}" text-anchor="end">${monthShort(f.month)} ${f.dim}</text></svg>
      ${typ ? `<div class="ins-pick"><b>${last ? 'Against the year' : `By day ${f.day}`}</b><span>${Math.abs(f.spent - typ.cum[f.day - 1]) < 1 ? 'the same as' : `${fmt0(Math.abs(f.spent - typ.cum[f.day - 1]))} ${f.spent > typ.cum[f.day - 1] ? 'more' : 'less'} than`} average</span></div>` : ''}
      <div class="muted small">${fmt0(f.spent)} spent so far${typ ? `; ${typ.months === 1 ? 'the one finished month' : `the average of ${typ.months} finished months`} in ${typ.year} was ${fmt0(typ.cum[f.day - 1])}${last ? '' : ' by this day'}` : ''}.${f.aside >= 1 ? ` ${fmt0(f.aside)} paid from savings isn't counted.` : ''}${last ? '' : f.spent ? ' The forecast started at your budget and follows this month\'s spending more each day.' : ' With nothing spent yet, the forecast is your budget.'}</div></div>`;

    const over = f.rows.filter((r) => r.budget && r.projected >= r.budget + OVER_BY).sort((a, b) => (b.projected - b.budget) - (a.projected - a.budget));
    const unplanned = f.rows.filter((r) => !r.budget && r.projected >= OVER_BY).sort((a, b) => b.projected - a.projected);
    const fine = f.rows.filter((r) => !over.includes(r) && !unplanned.includes(r)).sort((a, b) => a.name.localeCompare(b.name));
    const row = (r) => {
      const max = Math.max(r.budget, r.projected, 1), isOver = over.includes(r);
      return `<button class="budget-item" data-trend="${esc(r.name)}"><div class="budget-top"><span>${esc(r.name.trim())}</span>
        <span>${fmt0(r.projected)} <span class="of">/ ${fmt0(r.budget)}</span> <span class="chev">›</span></span></div>
        <div class="bar-wrap"><div class="bar two ${isOver ? 'over' : r.budget ? '' : 'warn'}"><i style="width:${(Math.max(0, r.projected) / max) * 100}%" class="soft"></i><i style="width:${(Math.min(Math.max(0, r.spent), Math.max(0, r.projected)) / max) * 100}%"></i></div></div>
        <div class="pace ${isOver ? 'over' : ''}">${fmt0(r.spent)} spent${r.budget ? ` · ${fmt0(Math.abs(r.projected - r.budget))} ${Math.round(r.projected) > Math.round(r.budget) ? 'over' : 'under'}` : ' · no budget'}</div></button>`;
    };
    const group = (title, list) => (list.length ? `<div class="section-label"><span>${title}</span><span>${list.length}</span></div><div class="card">${list.map(row).join('')}</div>` : '');
    html += group(last ? 'Over budget' : 'Likely to go over', over) + insBillsHtml(f) + group('No budget set', unplanned) + group('Within budget', fine);
    const uncat = state.data.txns.filter((t) => !t.category && t.amount < 0 && t.date.startsWith(f.month));
    if (uncat.length) html += `<div class="footnote">${uncat.length} transaction${uncat.length === 1 ? '' : 's'} with no category (${fmt0(-uncat.reduce((s, t) => s + t.amount, 0))}) not counted.</div>`;
    return { hero, html };
  }

  function insBillsHtml(f) {
    const { due, soon, paid } = f.bills;
    if (!due.length && !soon.length && !paid.length) return '';
    const row = (b, status, cls) => `<button class="row" data-merchant="${esc(insModel().vendor(b.name).key)}"><div class="name"><div>${esc(insModel().vendor(b.name).name)}</div>
      <div class="small ${cls}">${status}</div></div><div class="amt">${fmt0(b.amount)}</div></button>`;
    let html = '<div class="section-label"><span>Upcoming bills</span></div><div class="card">';
    html += due.map((b) => (b.late ? row(b, `Late · expected ${dayShort(b.date)}`, 'warn-t') : row(b, `Expected ${dayShort(b.date)}`, 'muted'))).join('');
    html += soon.map((b) => row(b, `Expected ${dayShort(b.date)}`, 'muted')).join('');
    if (!due.length && !soon.length) html += '<div class="row"><div class="muted small">No regular bills expected in the next two weeks.</div></div>';
    if (paid.length) {
      html += `<button class="row" id="ins-paid" aria-expanded="${state.insPaid}"><div class="name"><div>Paid this month</div><div class="muted small">${paid.length} bill${paid.length === 1 ? '' : 's'}</div></div>
        <div class="amt">${fmt0(paid.reduce((s, b) => s + b.amount, 0))} <span class="chev${state.insPaid ? ' open' : ''}">›</span></div></button>`;
      if (state.insPaid) html += paid.map((b) => row(b, `Paid ${dayShort(b.date)}`, 'muted')).join('');
    }
    return html + '</div>';
  }

  // ---- Bills: every regular charge, what it costs in a year, and price changes.
  const EVERY = { 1: 'Monthly', 2: 'Every 2 months', 3: 'Every 3 months', 6: 'Twice a year', 12: 'Yearly' };
  const SUBS = /subscri|streaming|software|membership|\bapps?\b|storage/i;
  function insBillListHtml(md) {
    const r = cached('billlist:' + insToday(), () => INS.billList(md));
    const isSub = (b) => { const c = md.cats.get(b.category); return SUBS.test(b.category) || !!c && SUBS.test(c.group); };
    const hasSubs = r.active.some(isSub) && !r.active.every(isSub), only = hasSubs && state.billsOnly === 'subs';
    const list = only ? r.active.filter(isSub) : r.active, year = list.reduce((s, b) => s + b.year, 0);
    const hero = insHero(only ? 'Subscriptions' : 'Regular bills and subscriptions', `${fmt0(year / 12)} <span class="muted small" style="font-weight:400">a month</span>`,
      list.length ? `${fmt0(year)} a year · ${list.length} regular charge${list.length === 1 ? '' : 's'}` : 'None found yet');
    let html = hasSubs ? `<div class="ins-span">${segHtml('bills', [['', 'Everything'], ['subs', 'Subscriptions']], only ? 'subs' : '')}</div>` : '';
    const row = (b, line, right) => { const v = md.vendor(b.name); return `<button class="row" data-merchant="${esc(v.key)}"><div class="name"><div>${esc(v.name)}</div><div class="muted small">${line}</div></div>
      <div class="amt bill-amt">${right}</div></button>`; };
    const stopped = only ? r.stopped.filter(isSub) : r.stopped;
    if (stopped.length) html += `<div class="section-label"><span>May have stopped</span><span>not counted</span></div><div class="card">${stopped.map((b) =>
      row(b, `No charge since ${dayShort(b.last)}`, `${fmt0(b.amount)}<div class="muted small">a month</div>`)).join('')}</div>`;
    const up = r.up.filter((b) => list.includes(b));
    if (up.length) html += `<div class="section-label"><span>Price went up</span><span>+${fmt0(up.reduce((s, b) => s + (b.change.to - b.change.from) * 12 / b.every, 0))} a year</span></div><div class="card">${up.map((b) =>
      row(b, `${fmt(b.change.from)} to ${fmt(b.change.to)} on ${dayShort(b.change.date)}`, `<span class="warn-t">+${fmt((b.change.to - b.change.from) * 12 / b.every)}</span><div class="muted small">a year</div>`)).join('')}</div>`;
    if (list.length) html += `<div class="section-label" data-list="bills"><span>Most a year first</span><span>${list.length}</span></div><div class="card">${(state.insOpen.bills ? list : list.slice(0, 10)).map((b) =>
      row(b, [b.count === 2 ? 'Twice a month' : EVERY[b.every], b.next ? `next ${dayShort(b.next)}` : `last ${dayShort(b.last)}`, esc(b.category.trim())].join(' · '),
        `${b.varies ? 'About ' : ''}${b.varies ? fmt0(b.amount) : fmt(b.amount)}<div class="muted small">${fmt0(b.year)} a year</div>`)).join('')}</div>${moreHtml('bills', list.length, 10)}`;
    else html += emptyHtml('calendar', 'No regular charges yet', 'A bill shows here once it has come in at least 3 of the last 4 months.');
    html += '<div class="footnote">Found from your transactions. A yearly charge shows after it has come twice, and checks with changing names can\'t be spotted.</div>';
    return { hero, html };
  }

  // ---- Review: a year at a glance.
  function insReviewHtml(md) {
    const y = insYearOf(md), r = cached(`review:${y}:${insToday()}`, () => INS.review(md, y));
    const hero = insHero(`${y}${r.done ? ' in review' : ' so far'}`, `${fmt0(Math.abs(r.saved))} <span class="muted small" style="font-weight:400">${r.saved >= 0 ? 'left over' : 'short'}</span>`,
      `${fmt0(r.income)} in · ${fmt0(r.spent)} spent`);
    let html = yearNavHtml(md, y);
    if (!r.categories.length) return { hero, html: html + emptyHtml('chart', `Nothing to review in ${y} yet`) };
    const facts = [];
    if (r.before !== null) { const d = r.spent - r.before; facts.push(['Spending against ' + (Number(y) - 1), signed(d)]); }
    if (r.worth) facts.push([`Net worth since ${r.worth.from.month === `${Number(y) - 1}-12` ? `the end of ${Number(y) - 1}` : `the end of ${monthOnly(r.worth.from.month)}`}`, signed(r.worth.to.net - r.worth.from.net)]);
    if (r.full > 1) facts.push([`Lowest month, ${monthOnly(r.low.month)}`, fmt0(r.low.spent)], [`Highest month, ${monthOnly(r.high.month)}`, fmt0(r.high.spent)]);
    if (r.budgeted) facts.push(['Months within budget', `${r.under} of ${r.budgeted}`]);
    html += `<div class="card ins-card"><div class="ins-pick first"><b>The year at a glance</b></div><div class="ins-lines">${facts.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div>${r.often.length ? `
      <div class="ins-pick"><b>Most visited</b></div><div class="ins-lines">${r.often.map((v) => `<div><span>${esc(v.name)}</span><b>${v.count} times</b></div>`).join('')}</div>` : ''}</div>`;
    const top = r.categories.slice(0, 6), max = top[0].total;
    html += `<div class="section-label"><span>Biggest categories</span><span>${y}</span></div><div class="card">${top.map((c) => `<button class="budget-item" data-trend="${esc(c.name)}"><div class="budget-top"><span>${esc(c.name.trim())}</span><span>${fmt0(c.total)} <span class="chev">›</span></span></div>
      <div class="bar"><i style="width:${((c.total / max) * 100).toFixed(1)}%"></i></div><div class="pace">${Math.round((c.total / Math.max(1, r.spent)) * 100)}% of spending</div></button>`).join('')}</div>`;
    if (r.changed && r.changed.rows.length) {
      const c = r.changed, per = c.than ? '' : ' a month', span = (l) => `${monthShort(l[0])}–${monthShort(l[l.length - 1])}`;
      html += `<div class="section-label"><span>What changed most</span><span>${c.than ? `against ${c.than}` : `${span(c.second)} against ${span(c.first)}`}</span></div><div class="card">${c.rows.slice(0, 6).map((x) =>
        `<button class="row" data-trend="${esc(x.key)}"><div class="name"><div>${esc(x.name.trim())}</div><div class="muted small">${fmt0(x.was)} to ${fmt0(x.now)}${per}</div></div><div class="amt">${signed(x.diff)} <span class="chev">›</span></div></button>`).join('')}</div>`;
    }
    if (r.savings.length) html += `<div class="section-label"><span>Set aside</span><span>${y}</span></div><div class="card">${r.savings.map((g) => `<div class="fund"><div class="budget-top"><span>${esc(g.name)}</span><span>${signed(g.put).replace('+', '')} <span class="of">/ ${fmt0(g.target)}</span></span></div>
      <div class="bar"><i style="width:${g.target ? Math.min(100, Math.max(0, (g.put / g.target) * 100)).toFixed(1) : 0}%"></i></div></div>`).join('')}</div>`;
    const trips = (state.data.trips || []).filter((t) => t.start.startsWith(y) && t.start <= md.today).map((t) => ({ t, v: tripOf(md, t).total }));
    if (trips.length) html += `<div class="section-label"><span>Trips</span><span>${fmt0(trips.reduce((s, x) => s + x.v, 0))}</span></div><div class="card">${trips.map(({ t, v }) => `<button class="row" data-trip="${t.row}"><div class="name"><div>${esc(t.name)}</div><div class="muted small">${tripDates(t)}</div></div><div class="amt">${fmt0(v)} <span class="chev">›</span></div></button>`).join('')}</div>`;
    html += `<div class="section-label"><span>Where the most went</span><span>${y}</span></div><div class="card">${r.vendors.slice(0, 6).map((v) => `<button class="row" data-merchant="${esc(v.key)}"><div class="name"><div>${esc(v.name)}</div><div class="muted small">${v.count} time${v.count === 1 ? '' : 's'}</div></div><div class="amt">${fmt0(v.total)} <span class="chev">›</span></div></button>`).join('')}</div>`;
    html += `<div class="section-label"><span>Biggest purchases</span></div><div class="card">${r.biggest.map((t) => txRowHtml(t, dayLabel(t.date))).join('')}</div>`;
    return { hero, html };
  }

  // ---- Trips: what a trip cost, whatever categories the spending is in.
  // Worked out from the transactions while they're loaded; after that, read from the trip's saved row.
  const tripOf = (md, t) => cached(`trip:${t.row}:${insToday()}`, () => (!INS.tripLoaded(state.data, t, state.fullHistory) && INS.parseTripRecord(t.saved || [])) || INS.trip(md, t, state.data.trips));
  // Saves the totals of trips that have started and changed since they were last saved. It runs on its
  // own shortly after a load or a change; if it fails, the next load tries again.
  let keepTimer = 0;
  function keepTrips() {
    clearTimeout(keepTimer);
    keepTimer = setTimeout(async () => {
      if (!state.data || !(state.data.trips || []).length) return;
      if (writing || state.loading) { keepTrips(); return; }
      const data = state.data, md = insModel(), today = insToday();
      const list = data.trips.filter((t) => t.start <= today && INS.tripLoaded(data, t, state.fullHistory))
        .map((t) => ({ trip: t, rec: INS.tripRecord(INS.trip(md, t, data.trips)) }))
        .filter(({ trip: t, rec }) => rec.some((v, i) => String(v) !== String((t.saved || [])[i] ?? '')))
        .map(({ trip, rec }) => ({ trip: { ...trip, added: [...trip.added], out: [...trip.out] }, values: [...rec, today] }));
      if (!list.length) return;
      try {
        for (const { trip, values } of await source.saveTripTotals(list)) {
          const t = state.data.trips.find((x) => x.row === trip.row && x.name === trip.name);
          if (t) t.saved = values;
        }
      } catch (e) { /* tried again after the next load */ }
    }, 1500);
  }
  const OLD_TRIP = 'Load older transactions first (the button on the trip), so its total stays right.';
  function tripDates(t) {
    const [a, b] = [t.start, t.end], y = a.slice(0, 4) === b.slice(0, 4) ? '' : `, ${a.slice(0, 4)}`;
    return a === b ? `${dayShort(a)}, ${a.slice(0, 4)}` : `${dayShort(a)}${y} – ${a.slice(0, 7) === b.slice(0, 7) ? Number(b.slice(8)) : dayShort(b)}, ${b.slice(0, 4)}`;
  }
  function insTripsHtml(md) {
    const plan = state.data.events;
    if (state.insEvents && plan) return insEventsHtml(md, plan);
    state.insEvents = false;
    const trips = (state.data.trips || []).slice().sort((a, b) => b.start.localeCompare(a.start));
    const open = trips.find((t) => t.row === state.insTrip);
    if (open) return insTripHtml(md, open);
    state.insTrip = 0;
    const list = trips.map((t) => ({ t, r: tripOf(md, t) })), latest = list.find((x) => x.t.start <= md.today) || list[0];
    const hero = latest ? insHero(esc(latest.t.name), fmt0(latest.r.total), tripDates(latest.t)) : insHero('Trips', 'Trip Viewer', 'Add a trip\'s dates to find out');
    const link = state.data.tripsLink ? `<a class="row" id="trips-link" href="${esc(state.data.tripsLink)}" target="_blank" rel="noopener noreferrer"><div class="name"><div>Events planning sheet</div>
      <div class="muted small">Opens in Google Sheets</div></div><div class="amt"><span class="chev">›</span></div></a>` : '';
    let html = plan ? `<button class="row" id="events-open"><div class="name"><div>${plan.year} events</div>
      <div class="muted small">${plan.extra > 0.5 ? 'Extra distributions needed' : 'Nothing extra needed'}</div></div><div class="amt">${fmt0(plan.extra)} <span class="chev">›</span></div></button>` : '';
    if (html || link) html = `<div class="card">${html}${link}</div>`;
    html += '<button class="btn-primary trip-add" id="trip-add">Add a trip</button>';
    if (!list.length) return { hero, html: html + emptyHtml('plane', 'No trips yet', 'Enter a name and the dates. Everything you spent on those days is added up, including coffee, groceries and restaurants. You can add flights and hotels you paid for earlier.') };
    html += `<div class="card">${list.map(({ t, r }) => `<button class="row" data-trip="${t.row}"><div class="name"><div>${esc(t.name)}</div>
      <div class="muted small">${tripDates(t)}${r.maybe.length ? ` · ${r.maybe.length} to check` : ''}</div></div><div class="amt">${fmt0(r.total)} <span class="chev">›</span></div></button>`).join('')}</div>`;
    return { hero, html };
  }
  // The year's events, from the "<year> Events" tab. Tapping one opens the form; Yes/No is changed in the sheet.
  function insEventsHtml(md, plan) {
    const neg = (n) => (Math.round(n) < 0 ? `−${fmt0(-n)}` : fmt0(Math.abs(n))), tone = (n) => (Math.round(n) < 0 ? 'neg' : '');
    const take = plan.months.filter((m) => m.extra > 0.5), next = take.find((m) => m.month >= md.month);
    const hero = insHero(`${plan.year} · extra distributions needed`, fmt0(plan.extra), next ? `Next: ${fmt0(next.extra)} in ${monthOnly(next.month)}` : take.length ? 'None left this year' : 'Every month is covered');
    let html = '';
    if (take.length) html += `<div class="section-label"><span>When to take them</span><span>${fmt0(plan.extra)}</span></div><div class="card">${take.map((m) => `<div class="row"><div class="name"><div>${monthOnly(m.month)}</div></div><div class="amt">${fmt0(m.extra)}</div></div>`).join('')}</div>`;
    const shown = plan.items.filter((i) => !i.hidden), on = shown.filter((i) => i.on), row = (i) => `<button class="row" data-event="${i.row}"><div class="name"><div>${esc(i.event)}</div><div class="muted small">${esc([i.item, i.when].filter(Boolean).join(' · '))}</div></div><div class="amt">${i.cost == null ? '<span class="muted">No cost yet</span>' : fmt0(i.cost)} <span class="chev">›</span></div></button>`;
    const group = (title, list) => (list.length ? `<div class="section-label"><span>${title}</span><span>${fmt0(list.reduce((s, i) => s + (i.cost || 0), 0))}</span></div><div class="card">${list.map(row).join('')}</div>` : '');
    for (const m of [...new Set(on.map((i) => i.pay).filter((p) => p.slice(0, 4) === plan.year))].sort()) html += group(monthOnly(m), on.filter((i) => i.pay === m));
    html += group(`After ${plan.year}`, on.filter((i) => i.pay > plan.year + '-12')) + group('No date yet', on.filter((i) => !i.pay)) + group('Left out', shown.filter((i) => !i.on));
    if (plan.months.length) html += `<div class="section-label"><span>Month by month</span></div><div class="card ev-card"><table class="ev-table"><thead><tr><th>Month</th><th>Carried in</th><th>This month</th><th>Extra</th><th>Left</th></tr></thead>
      <tbody>${plan.months.map((m) => `<tr${m.month === md.month ? ' class="on"' : ''}><th>${monthShort(m.month)}</th><td>${neg(m.start)}</td><td class="${tone(m.net)}">${neg(m.net)}</td><td>${m.extra > 0.5 ? `<b>${fmt0(m.extra)}</b>` : '–'}</td><td class="${tone(m.left)}">${neg(m.left)}</td></tr>`).join('')}</tbody></table></div>
      <div class="footnote">This month is budgeted income less spending, savings transfers and events. Money left over carries into the next month.</div>`;
    return { hero, html: html + `<div class="footnote">Tap an event to change it. Changes save to the ${plan.year} Events tab, and your budget stays as it is. Use Yes or No there to leave an event in or out.</div>` };
  }
  function insTripHtml(md, t) {
    const r = tripOf(md, t), going = t.end >= md.today, days = `${r.days} day${r.days === 1 ? '' : 's'}`;
    const hero = insHero(`${esc(t.name)} · ${tripDates(t)}`, fmt0(r.total), t.start > md.today ? 'Paid before the trip' : `${going ? 'So far' : days} · ${fmt0(going ? r.total / Math.max(1, Math.round((Date.parse(md.today) - Date.parse(t.start)) / 864e5) + 1) : r.perDay)} a day`);
    const pick = (x, label, counted, why) => `<div class="trip-tx">${txRowHtml(x, dayLabel(x.date) + (why ? ` · ${why}` : ''))}${x.id ? `<button class="btn-mini${counted ? '' : ' ghost'}" data-tripset="${counted ? 'in' : 'out'}" data-tid="${esc(x.id)}" aria-label="${label} ${esc(x.desc)}">${label}</button>` : ''}</div>`;
    let html = '';
    if (r.saved) {
      const max = Math.max(1, ...r.categories.map((c) => c.total));
      html += `<div class="section-label"><span>By category</span><span>${fmt0(r.total)}</span></div><div class="card">${r.categories.map((c) => `<div class="budget-item"><div class="budget-top"><span>${esc(c.name)}</span><span>${fmt0(c.total)}</span></div>
        <div class="bar"><i style="width:${((Math.max(0, c.total) / max) * 100).toFixed(1)}%"></i></div></div>`).join('')}</div>`;
      html += `<div class="section-label"><span>Counted</span><span>${r.count} transaction${r.count === 1 ? '' : 's'}</span></div><div class="card">${r.list.slice().reverse().map((x) => `<div class="row"><div class="name"><div>${esc(x.desc)}</div><div class="muted small">${esc(x.category)} · ${dayShort(x.date)}, ${x.date.slice(0, 4)}</div></div><div class="amt">${fmt(-x.spent)}</div></div>`).join('')}</div>`;
      html += '<div class="footnote">Read from the Trips tab, because this trip is older than the transactions the app loads.</div><button class="show-more" id="trip-older">Load older transactions to change it</button><button class="show-more" id="trip-edit">Edit name</button>';
      return { hero, html };
    }
    if (!INS.tripLoaded(state.data, t, state.fullHistory)) html += `<div class="footnote">Only spending since ${monthLabel(state.data.historyFrom.slice(0, 7))} is loaded, so this trip's total is missing some. </div><button class="show-more" id="trip-older">Load older transactions</button>`;
    for (const [why, title] of [['before', 'Booked before this trip?'], ['after', 'Posted after you got home']]) {
      const list = r.maybe.filter((x) => x.why === why), key = 'trip-' + why;
      if (list.length) html += `<div class="section-label" data-list="${key}"><span>${title}</span><span>not counted</span></div><div class="card">${(state.insOpen[key] ? list : list.slice(0, 4)).map(({ t: x }) => pick(x, 'Add', true)).join('')}</div>${moreHtml(key, list.length, 4)}`;
    }
    if (r.items.length) {
      const max = Math.max(1, ...r.categories.map((c) => c.total));
      html += `<div class="section-label"><span>By category</span><span>${fmt0(r.total)}</span></div><div class="card">${r.categories.map((c) => `<div class="budget-item"><div class="budget-top"><span>${esc(c.name.trim() || 'Needs a category')}</span><span>${fmt0(c.total)}</span></div>
        <div class="bar"><i style="width:${((Math.max(0, c.total) / max) * 100).toFixed(1)}%"></i></div></div>`).join('')}</div>`;
      if (Math.abs(r.fromSavings) >= 1) html += `<div class="card ins-card"><div class="ins-stats">${statHtml('From savings', fmt0(r.fromSavings))}${statHtml('From monthly budgets', fmt0(r.total - r.fromSavings))}</div></div>`;
      html += `<div class="section-label"><span>Counted</span><span>${r.items.length} transaction${r.items.length === 1 ? '' : 's'}</span></div><div class="card">${r.items.map((x) => pick(x, 'Leave out', false)).join('')}</div>`;
    } else html += emptyHtml('plane', t.start > md.today ? 'Nothing paid yet' : 'No spending on these dates', t.start > md.today ? 'Flights and hotels you book show above once they post.' : '');
    if (r.left.length) html += `<div class="section-label"><span>Not counted</span><span>${r.left.length}</span></div><div class="card">${r.left.map(({ t: x, why }) => pick(x, 'Add', true, why)).join('')}</div>`;
    html += '<div class="footnote">Spending on the trip\'s dates counts by the day the bank posted it. To add anything else, open it on Transactions and pick the trip there. Categories and budgets don\'t change.</div><button class="show-more" id="trip-edit">Edit name and dates</button>';
    return { hero, html };
  }

  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v);
  function fillEventForm(ev, d, keys = ['event', 'when', 'pay', 'cost']) {
    if (keys.includes('event')) $('event-name').value = ev.event;
    if (keys.includes('when')) { $('event-start').value = d.start; $('event-end').value = d.end === d.start ? '' : d.end; }
    if (keys.includes('pay')) $('event-pay').value = ev.pay;
    if (keys.includes('cost')) $('event-cost').value = ev.cost == null ? '' : ev.cost;
  }
  function lockEventForm(on) {
    for (const el of $('event-sheet').querySelectorAll('input, #event-save')) el.disabled = on;
    $('event-save').textContent = on ? 'Saving…' : 'Save event';
  }
  function openEventForm(ev) {
    if (!ev) return;
    const plan = state.data.events, d = INS.eventDates(ev.when, plan.year), others = plan.items.filter((i) => i.event === ev.event && !i.hidden).length - 1;   // never hint at a hidden cost
    state.eventEditing = { ev, d };
    lockEventForm(false);
    $('event-sub').textContent = ev.item;
    fillEventForm(ev, d);
    $('event-note').textContent = [ev.when && !d.start ? `Date now: ${ev.when}.` : '', others > 0 ? `A new name also goes on this event's ${others === 1 ? 'other cost' : `${others} other costs`}. The amount, dates and month paid are for this cost only.` : ''].filter(Boolean).join(' ');
    $('event-error').hidden = true;
    $('event-backdrop').hidden = false;
    $('event-sheet').hidden = false;
  }
  function closeEventForm() {
    $('event-backdrop').hidden = true;
    $('event-sheet').hidden = true;
    state.eventEditing = null;
  }
  // When an event is paid in the month it happens, moving the event moves the payment too. Costs paid ahead stay put.
  function eventMoved() {
    const { ev, d } = state.eventEditing, start = $('event-start').value;
    if (isDate(start) && ev.pay && ev.pay === d.month) $('event-pay').value = start.slice(0, 7);
  }
  async function submitEvent() {
    const editing = state.eventEditing, { ev, d } = editing, plan = state.data.events, name = $('event-name').value.trim(), start = $('event-start').value, end = $('event-end').value, pay = $('event-pay').value.trim();
    const typed = $('event-cost').value.replace(/[$,\s]/g, ''), cost = typed === '' ? null : Number(typed);
    const bad = (text) => { $('event-error').textContent = text; $('event-error').hidden = false; };
    if (!name) { bad('Enter a name.'); return; }
    if (cost != null && !(cost >= 0)) { bad('Enter the amount as a number, like 1200.'); return; }
    if (pay && !/^\d{4}-(0[1-9]|1[0-2])$/.test(pay)) { bad('Pick the month it is paid.'); return; }
    if (end && !start) { bad('Enter the first day too.'); return; }
    if (start && end && end < start) { bad('The last day is before the first day.'); return; }
    const moved = start !== d.start || (end || start) !== d.end;
    const now = { event: name, when: moved ? INS.eventWhen(start, end, plan.year) : ev.when, pay, cost };
    if (['event', 'when', 'pay', 'cost'].every((k) => now[k] === ev[k])) { closeEventForm(); return; }
    $('event-error').hidden = true;
    lockEventForm(true);
    let failed = '', after = null, fresh = null;
    try { after = await source.saveEvent(ev, now); } catch (e) {
      failed = e instanceof AuthError ? 'Your sign-in expired before this was confirmed. Go back, tap ↻ to sign in and check the event.' : (e.message || "Couldn't save the event.");
      fresh = e.plan || null;
    }
    const open = state.eventEditing === editing;   // false once they went back while it was saving
    if (open) lockEventForm(false);
    if (fresh) {
      // The sheet isn't what the form was opened with: show what it holds now, and find this cost there.
      state.data.events = fresh;
      if (state.tab === 'insights') renderInsights();
      const match = fresh.items.filter((i) => !i.hidden && i.item === ev.item && (i.event === ev.event || i.event === now.event)), got = match.length === 1 ? match[0] : null;
      if (got && ['event', 'when', 'pay', 'cost'].every((k) => got[k] === now[k])) after = fresh;   // an earlier try went through after all
      else if (!got) {
        if (open) closeEventForm();
        toast('That cost moved or changed on the sheet, so check it here and try again.', 4000);
        return;
      } else if (open) { rebaseEventForm(got, now); return; }
    }
    if (!after) { if (open) bad(failed); else toast(failed, 4000); return; }   // what was typed stays in the form
    state.data.events = after;
    if (open) closeEventForm();
    toast('Event saved');
    if (state.tab === 'insights') renderInsights();
  }
  // Keeps what was typed, updates the rest of the form from the sheet, and says what is different there.
  function rebaseEventForm(got, now) {
    const was = state.eventEditing.ev, keys = ['event', 'when', 'pay', 'cost'], d = INS.eventDates(got.when, state.data.events.year);
    const say = { event: () => `the name is now ${got.event}`, when: () => `the date is now ${got.when || 'blank'}`, pay: () => (got.pay ? `it is now paid in ${monthLabel(got.pay)}` : 'the month paid is now blank'), cost: () => (got.cost == null ? 'the amount is now blank' : `the amount is now ${fmt0(got.cost)}`) };
    const moved = keys.filter((k) => got[k] !== was[k]).map((k) => say[k]());
    fillEventForm(got, d, keys.filter((k) => now[k] === was[k]));
    state.eventEditing = { ev: got, d };
    $('event-error').textContent = `${moved.length ? `The sheet has changed: ${moved.join(', ')}.` : 'This cost moved to another row on the sheet.'} Save again to use what you entered.`;
    $('event-error').hidden = false;
  }

  function openTripForm(t) {
    state.tripEditing = t || null;
    $('trip-title').textContent = t ? 'Edit trip' : 'New trip';
    $('trip-name').value = t ? t.name : '';
    $('trip-start').value = t ? t.start : '';
    $('trip-end').value = t ? t.end : '';
    $('trip-delete').hidden = !t;
    $('trip-error').hidden = true;
    $('trip-backdrop').hidden = false;
    $('trip-sheet').hidden = false;
  }
  function closeTripForm() {
    $('trip-backdrop').hidden = true;
    $('trip-sheet').hidden = true;
    state.tripEditing = null;
  }
  async function submitTrip(deleted) {
    const t = state.tripEditing, name = $('trip-name').value.trim(), start = $('trip-start').value, end = $('trip-end').value || start;
    const bad = (text) => { $('trip-error').textContent = text; $('trip-error').hidden = false; };
    if (!deleted) {
      if (!name || !isDate(start) || !isDate(end)) { bad('Enter a name and the first and last day.'); return; }
      if (end < start) { bad('The last day is before the first day.'); return; }
      if ((state.data.trips || []).some((x) => x !== t && x.name.toLowerCase() === name.toLowerCase())) { bad('Another trip has that name.'); return; }
      if (t && (t.start !== start || t.end !== end) && tripOf(insModel(), t).saved) { bad(OLD_TRIP); return; }
    }
    if (deleted && !window.confirm(`Delete the trip “${t.name}”? Its transactions stay as they are.`)) return;
    $('trip-save').disabled = $('trip-delete').disabled = true;
    let failed = '';
    try {
      await source.saveTrip({ row: t ? t.row : null, original: t ? t.name : '', name, start, end, deleted: !!deleted });
    } catch (e) { failed = e instanceof AuthError ? 'Your sign-in expired, so the trip wasn’t saved.' : (e.message || "Couldn't save the trip."); }
    $('trip-save').disabled = $('trip-delete').disabled = false;
    if (failed) { bad(failed); return; }   // what was typed stays in the form
    closeTripForm();
    toast(deleted ? 'Trip deleted' : 'Trip saved');
    if (deleted) { state.insTrip = 0; backList('insights').pop(); }
    await loadData({ quiet: true });
    if (!t && !deleted && state.tab === 'insights' && state.insView === 'trips') {
      const made = (state.data.trips || []).find((x) => x.name === name && x.start === start);
      if (made) { leaveFor('Trips'); state.insTrip = made.row; renderInsights(); window.scrollTo(0, 0); }
    }
  }
  // Counts a transaction in a trip or leaves it out, then redraws from the lists the sheet now has.
  async function setTripItem(row, id, counted, quiet) {
    const t = (state.data.trips || []).find((x) => x.row === row);
    if (!t || !id) return false;
    if (tripOf(insModel(), t).saved) { toast(OLD_TRIP, 4000); return false; }
    try {
      const lists = await source.setTripItem(t, id, counted);
      const now = (state.data.trips || []).find((x) => x.row === row && x.name === t.name);
      if (now) Object.assign(now, lists);
    } catch (e) {
      toast(e instanceof AuthError ? 'Your sign-in expired, so nothing changed.' : (e.message || "Couldn't change the trip."), 4000);
      return false;
    }
    if (!quiet) toast(counted ? `Added to ${t.name}` : `Left out of ${t.name}`);
    if (state.tab === 'insights') renderInsights();
    keepTrips();
    return true;
  }
  // In the transaction panel: which trip this belongs to. Saved as soon as it's picked.
  const tripFor = (t) => (state.data.trips || []).find((x) => tripOf(insModel(), x).items.some((i) => i.id === t.id));
  async function pickTrip(row) {
    const t = state.editing, sel = $('trip-pick'), was = tripFor(t);
    sel.disabled = true;
    let ok = !was || was.row === row || await setTripItem(was.row, t.id, false, !!row);
    if (ok && row) ok = await setTripItem(row, t.id, true);
    sel.disabled = false;
    if (state.editing === t) renderExtras(t);
  }

  const insMonthOf = (md) => (md.months.includes(state.insMonth) ? state.insMonth : md.month);
  const insYearOf = (md) => (INS.yearsOf(md).includes(state.insYear) ? state.insYear : md.month.slice(0, 4));
  function monthNavHtml(md, month) {
    const i = md.months.indexOf(month);
    return `<div class="month-nav"><button class="mn-arrow" data-imonth="${md.months[i - 1] || ''}" aria-label="Previous month"${i > 0 ? '' : ' disabled'}>‹</button>
      <select id="ins-month" class="month-select" aria-label="Month">${md.months.slice().reverse().map((m) => `<option value="${m}"${m === month ? ' selected' : ''}>${monthLabel(m)}</option>`).join('')}</select>
      <button class="mn-arrow" data-imonth="${md.months[i + 1] || ''}" aria-label="Next month"${i < md.months.length - 1 ? '' : ' disabled'}>›</button></div>`;
  }
  function yearNavHtml(md, y) {
    const years = INS.yearsOf(md), i = years.indexOf(y);
    return years.length < 2 ? '' : `<div class="month-nav"><button class="mn-arrow" data-iyear="${years[i - 1] || ''}" aria-label="Previous year"${i > 0 ? '' : ' disabled'}>‹</button>
      <div class="month-select ins-year">${y}</div><button class="mn-arrow" data-iyear="${years[i + 1] || ''}" aria-label="Next year"${i < years.length - 1 ? '' : ' disabled'}>›</button></div>`;
  }

  // ---- Compare: one month or year against another, the average, or the budget, by category or merchant.
  function insCompareHtml(md) {
    const yearly = state.insPeriod === 'year';
    const month = yearly ? insYearOf(md) : insMonthOf(md);   // 'YYYY' when comparing years
    const prev = yearly ? String(Number(month) - 1) : INS.addMonths(month, -1);
    const hasYear = md.months.includes(yearly ? `${prev}-01` : INS.addMonths(month, -12));
    let against = state.insAgainst;
    if (against === 'year' && !hasYear) against = yearly ? 'budget' : 'last';
    if (yearly && against !== 'budget') against = hasYear ? 'year' : 'budget';
    const by = against === 'budget' ? 'cat' : state.insBy;
    const c = INS.compare(md, month, against, by);
    const vs = { last: yearly ? '' : monthOnly(prev), year: yearly ? prev : monthLabel(INS.addMonths(month, -12)), avg: c.base.length === 1 ? monthOnly(c.base[0]) : `your ${c.base.length}-month average`, budget: 'budget' }[against];
    const d = c.now - c.was;
    const hero = insHero(yearly ? `${month}${c.toDate ? ', so far' : ''}` : `${monthLabel(month)}${c.through ? `, through day ${c.through}` : ''}`, fmt0(c.now),
      !c.ok ? 'Nothing to compare with' : Math.abs(d) < 1 ? `The same as ${vs}` : `${fmt0(Math.abs(d))} ${d > 0 ? 'more' : 'less'} than ${vs}${c.through || (c.toDate && against === 'year') ? ' by the same day' : ''}`);
    let html = `<div class="ins-span">${segHtml('period', [['month', 'Month'], ['year', 'Year']], yearly ? 'year' : 'month')}</div>${yearly ? yearNavHtml(md, month) : monthNavHtml(md, month)}`;
    const choices = yearly ? [...(hasYear ? [['year', prev]] : []), ['budget', 'Budget']]
      : [['last', 'Last month'], ...(hasYear ? [['year', 'Last year']] : []), ['avg', 'Average'], ['budget', 'Budget']];
    html += `<div class="ins-filters">${segHtml('against', choices, against)}
      ${against === 'budget' ? '' : segHtml('by', [['cat', 'Category'], ['merchant', 'Merchant']], by)}</div>`;
    if (!c.ok && yearly) return { hero, html: html + emptyHtml('chart', `No budget in ${month}`) };
    if (!c.ok) return { hero, html: html + emptyHtml('chart', `Nothing before ${monthOnly(month)}`, `Insights starts in ${monthLabel(md.months[0])}.`) };
    const max = Math.max(1, ...c.rows.map((r) => Math.abs(r.diff)));
    const shown = state.insOpen.compare ? c.rows : c.rows.slice(0, 15);
    html += '<div class="card" data-list="compare">' + shown.map((r) => {
      const w = (Math.abs(r.diff) / max) * 50, more = r.diff > 0;
      return `<button class="budget-item" data-${by === 'merchant' ? 'merchant' : 'trend'}="${esc(r.key)}"><div class="budget-top"><span>${esc(r.name.trim())}</span><span>${signed(r.diff)}</span></div>
        <div class="diff"><i class="${more ? 'more' : 'less'}" style="width:${w.toFixed(1)}%"></i></div>
        <div class="pace">${fmt0(r.now)} against ${fmt0(r.was)}</div></button>`;
    }).join('') + (shown.length ? '' : emptyHtml('chart', 'No spending to compare')) + '</div>';
    html += moreHtml('compare', c.rows.length, 15);
    if (yearly && against === 'budget') {
      const span = `${monthOnly(c.base[0])}${c.base.length > 1 ? ` to ${monthOnly(c.base[c.base.length - 1])}` : ''}`;
      if (c.toDate) html += `<div class="footnote">Spending so far against the budget for ${span}, including all of this month's budget.</div>`;
      else if (c.base.length < 12) html += `<div class="footnote">Counts only the months with a budget: ${span}.</div>`;
    }
    if (against === 'budget' && month === md.month && insForecast().day < insForecast().dim) html += '<div class="footnote">The month isn\'t over: this is spending so far against the full month\'s budget.</div>';
    return { hero, html };
  }

  // Under a long list: show all of it, or go back to the short one.
  const moreHtml = (list, n, short) => (n <= short ? '' : `<button class="show-more" data-more="${list}" aria-expanded="${!!state.insOpen[list]}">${state.insOpen[list] ? 'Show less' : `Show all ${n}`}</button>`);

  // One picker for any month, any year, or the last 12 months. The arrows step by month or by year.
  function whenHtml(md, cur) {
    const years = INS.yearsOf(md);
    const steps = cur.length === 7 ? md.months : cur ? years : [], i = steps.indexOf(cur);
    const opt = (v, label) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
    const arrow = (v, label, sign) => `<button class="mn-arrow" data-when="${v || ''}" aria-label="${label}"${v ? '' : ' disabled'}>${sign}</button>`;
    return `<div class="month-nav">${arrow(steps[i - 1], 'Earlier', '‹')}
      <select id="ins-when" class="month-select" aria-label="Year or month"><optgroup label="Whole year">${years.slice().reverse().map((y) => opt(y, y === md.month.slice(0, 4) ? `${y} so far` : `All of ${y}`)).join('')}${years.length > 1 ? opt('', 'Last 12 months') : ''}</optgroup>
      <optgroup label="One month">${md.months.slice().reverse().map((m) => opt(m, monthLabel(m))).join('')}</optgroup></select>
      ${arrow(steps[i + 1], 'Later', '›')}</div>`;
  }
  // Total spending split by category; the rows add up to the total.
  function categoriesHtml(t, spanName) {
    const max = Math.max(1, ...t.categories.map((r) => r.total));
    return `<div class="section-label"><span>By category</span><span>${spanName}</span></div><div class="card">${t.categories.map((r) => {
      const share = t.total > 0 && r.total > 0 ? (r.total / t.total) * 100 : 0;
      const line = [share ? `${share < 1 ? 'Under 1' : Math.round(share)}% of spending` : 'More refunds than spending', r.budget ? `budget ${fmt0(r.budget)}` : ''].filter(Boolean).join(' · ');
      return `<button class="budget-item" data-trend="${esc(r.name)}"><div class="budget-top"><span>${esc(r.name.trim())}</span><span>${fmt0(r.total)} <span class="chev">›</span></span></div>
        <div class="bar ${r.budget && r.total >= r.budget + OVER_BY ? 'over' : ''}"><i style="width:${((Math.max(0, r.total) / max) * 100).toFixed(1)}%"></i></div>
        <div class="pace">${line}</div></button>`;
    }).join('')}</div>`;
  }

  // Accounts that paid for something, under their current name ("Visa Signature 1234").
  const insAccounts = () => cached('insaccts:' + insToday(), () => INS.accountList(insModel()));
  function insAcctName(key) {
    const a = state.data.accounts.filter((x) => acctKey(x.name, x.number) === key).sort((x, y) => x.hidden - y.hidden)[0];
    if (a) return `${a.name.trim()}${a.number ? ` ${a.number.replace(/^[x*]+/i, '')}` : ''}`;
    const t = state.data.txns.find((x) => acctKey(x.account, x.number) === key);
    return t ? `${t.account.trim()}${t.number ? ` ${t.number.replace(/^[x*]+/i, '')}` : ''}` : 'Account';
  }

  // ---- Trends: a category, a merchant, or everything, for one month, a year, or the last 12 months.
  function insTrendsHtml(md) {
    // An account or vendor that is no longer in the data would show $0 with nothing picked.
    if (state.insTarget.acct && !insAccounts().some((x) => x.key === state.insTarget.acct)) state.insTarget = { ...state.insTarget, acct: '' };
    if (state.insTarget.merchant && !md.vendorNames.has(state.insTarget.merchant)) state.insTarget = { ...state.insTarget, merchant: '' };
    const target = state.insTarget;
    const years = INS.yearsOf(md), thisYear = md.month.slice(0, 4);
    // With one year loaded, the year and the last 12 months are the same thing.
    const spans = ['month', ...(years.length > 1 ? [''] : []), ...years];
    const mode = spans.includes(state.insSpan) ? state.insSpan : thisYear;
    const month = insMonthOf(md), one = mode === 'month';
    const t = INS.trend(md, target, one ? month : mode);
    const acct = target.acct ? insAcctName(target.acct) : '';
    const vendor = target.merchant ? t.name || md.vendorNames.get(target.merchant) || 'Vendor' : '';
    const name = `${vendor || (target.cat ? target.cat.trim() : 'All spending')}${acct ? ` · ${acct}` : ''}`;
    const avail = (p) => (p.budget || p.extra ? p.budget + p.extra : 0);   // with money carried over
    const isOver = (p) => (p.budget || p.extra) && p.spent >= avail(p) + OVER_BY;
    const months = (n) => `${n} full month${n === 1 ? '' : 's'}`;
    const per = (v, label) => `${fmt0(v)} <span class="muted small" style="font-weight:400">${label}</span>`;
    const overLine = t.budgeted ? `Over budget in ${t.over} of ${months(t.budgeted)}` : '';
    const sel = one ? month : '';
    const cur = t.points.find((p) => p.month === sel);
    let hero;
    if (one) {
      const d = cur.spent - avail(cur);
      hero = insHero(esc(name), per(cur.spent, `in ${monthLabel(month)}`), cur.budget || cur.extra ? (Math.abs(d) < 1 ? 'Right on budget' : `${fmt0(Math.abs(d))} ${d > 0 ? 'over' : 'under'} the ${fmt0(avail(cur))} budget${Math.abs(cur.extra) >= 1 ? ', with carry-over' : ''}`) : t.full ? `Usually ${fmt0(t.average)} a month` : 'So far this month');
    } else if (mode) {
      hero = insHero(esc(name), per(t.total, `in ${mode}${mode === thisYear && md.today.slice(5) < '12-31' ? ' so far' : ''}`), [t.full ? `${fmt0(t.average)} a month` : '', overLine].filter(Boolean).join(' · ') || 'So far this month');
    } else {
      hero = insHero(esc(name), per(t.total, 'in the last 12 months'), [t.full ? `${fmt0(t.average)} a month` : '', overLine].filter(Boolean).join(' · ') || 'So far this month');
    }
    const cats = [...new Set([...md.byCat.keys(), ...(target.cat ? [target.cat] : [])])].sort((a, b) => a.localeCompare(b));
    let html = whenHtml(md, one ? month : mode);
    html += `<div class="ins-picks">${target.merchant ? '' : `<select id="ins-cat" class="ins-select" aria-label="Category"><option value="">All categories</option>${cats.map((c) => `<option value="${esc(c)}"${c === target.cat ? ' selected' : ''}>${esc(c.trim())}</option>`).join('')}</select>`}
      <button class="ins-select" id="ins-vendor" aria-label="Vendor: ${esc(vendor || 'all')}">${esc(vendor || 'All vendors')}</button></div>
      <select id="ins-acct" class="ins-select" aria-label="Account"><option value="">All accounts</option>${insAccounts().map((x) => `<option value="${esc(x.key)}"${x.key === target.acct ? ' selected' : ''}>${esc(insAcctName(x.key))}</option>`).join('')}</select>`;
    const budgets = t.points.filter((p) => p.budget), budget = budgets.reduce((s, p) => s + p.budget, 0);
    const shownBudget = cur ? avail(cur) : budgets.length === t.points.length ? budget : 0;
    const spanName = cur ? monthLabel(sel) : mode || `Last ${t.points.length} months`;
    html += `<div class="card ins-card"><div class="ins-key"><span><i class="k-s1"></i>Spent</span>${budgets.length ? '<span><i class="k-over"></i>Over budget</span><span><i class="k-dash"></i>Budget</span>' : ''}</div>
      ${barsHtml(t.points.map((p) => ({ month: p.month, bars: [{ v: p.spent, cls: isOver(p) ? 'ch-over' : 'ch-s1' }], mark: Math.max(0, avail(p)),
        label: `${monthLabel(p.month)}: ${fmt0(p.spent)}${avail(p) ? ` of ${fmt0(avail(p))} budget` : ''}` })), sel, `${name} by month`)}
      <div class="ins-pick"><b>${spanName}</b><span>${fmt0(cur ? cur.spent : t.total)}${shownBudget ? ` <span class="of">of ${fmt0(shownBudget)}</span>` : ''}</span></div>
      <div class="muted small">${one ? `Tap ${monthOnly(month)} again to see all of ${month.slice(0, 4)}.` : 'Tap a month to see just that month.'}</div></div>`;
    if (target.merchant && t.count) html += `<div class="card ins-card"><div class="ins-stats">${statHtml('Purchases', String(t.count))}${statHtml('Average each', fmt(t.total / t.count))}</div></div>`;
    if (t.categories.length > (target.merchant ? 1 : 0)) html += categoriesHtml(t, spanName);
    if (!one && t.full >= 3) {
      html += `<div class="card ins-card"><div class="ins-stats">${statHtml('Highest month', `${fmt0(t.high.spent)}`)}${statHtml('In', monthLabel(t.high.month).replace(/^(\w{3})\w*/, '$1'))}${statHtml('Average', fmt0(t.average))}</div></div>`;
    }
    if (t.merchants.length > 1) {
      const list = state.insOpen.vendors ? t.merchants : t.merchants.slice(0, 8);
      html += `<div class="section-label" data-list="vendors"><span>Where it goes</span><span>${spanName}</span></div><div class="card">${list.map((r) => `<button class="row" data-merchant="${esc(r.key)}">
        <div class="name"><div>${esc(r.name)}</div><div class="muted small">${r.count} time${r.count === 1 ? '' : 's'}${r.count ? ` · ${fmt0(r.total / r.count)} each` : ''}</div></div><div class="amt">${fmt0(r.total)} <span class="chev">›</span></div></button>`).join('')}</div>`;
      html += moreHtml('vendors', t.merchants.length, 8);
    }
    if (target.cat || target.merchant) {
      const txns = t.txns.slice().sort((a, b) => b.date.localeCompare(a.date) || a.row - b.row);
      const list = state.insOpen.txns ? txns : txns.slice(0, 25);
      html += `<div class="section-label" data-list="txns"><span>${spanName}</span><span>${txns.length} transaction${txns.length === 1 ? '' : 's'}</span></div>`;
      html += list.length ? `<div class="card">${list.map((x) => txRowHtml(x, dayLabel(x.date))).join('')}</div>` : emptyHtml('list', `Nothing in ${cur ? monthOnly(sel) : spanName}`);
      html += moreHtml('txns', txns.length, 25);
    }
    return { hero, html };
  }

  // ---- Year: income and spending by month with an estimated year end, and what-if changes.
  function insYearHtml(md) {
    const y = insYearOf(md);
    const r = INS.year(md, y, insForecast());
    const hero = insHero(`${y}${r.estimated ? ', estimated' : ''}`, `${fmt0(Math.abs(r.saved))} <span class="muted small" style="font-weight:400">${r.saved >= 0 ? 'left over' : 'short'}</span>`,
      `${fmt0(r.income)} in · ${fmt0(r.spent)} spent`);
    const sel = r.points.some((p) => p.month === state.insPick) ? state.insPick : r.points.some((p) => p.month === md.month) ? md.month : r.points[r.points.length - 1].month;
    const cur = r.points.find((p) => p.month === sel);
    let html = yearNavHtml(md, y);
    html += `<div class="card ins-card"><div class="ins-key"><span><i class="k-s2"></i>Income</span><span><i class="k-s1"></i>Spending</span>${r.estimated ? '<span><i class="k-est"></i>Lighter = estimate</span>' : ''}</div>
      ${barsHtml(r.points.map((p) => ({ month: p.month, est: p.est, bars: [{ v: p.income, cls: 'ch-s2' }, { v: p.spent, cls: 'ch-s1' }],
        label: `${monthLabel(p.month)}${p.est ? ' (estimate)' : ''}: ${fmt0(p.income)} in, ${fmt0(p.spent)} spent` })), sel, `Income and spending in ${y}`)}
      <div class="ins-pick"><b>${monthOnly(sel)}${cur.est ? ' (estimate)' : ''}</b><span>${signed(cur.income - cur.spent)}</span></div>
      <div class="muted small">${fmt0(cur.income)} in, ${fmt0(cur.spent)} spent.</div></div>`;
    const diff = r.spent - r.budget;
    // Only a year with a budget in every month is a fair match for a year of spending.
    if (r.budgetMonths === r.points.length) html += `<div class="card ins-card"><div class="ins-stats">${statHtml('Spending', fmt0(r.spent))}${statHtml('Budget', fmt0(r.budget))}${statHtml(diff > 0 ? 'Over' : 'Under', fmt0(Math.abs(diff)), diff > 0 ? 'neg' : 'pos')}</div></div>`;
    else if (r.budgetMonths) html += `<div class="footnote">The budget comparison shows once every month of ${y} has a budget.</div>`;
    if (r.estimated) html += `<div class="footnote">${md.done.length ? `Estimated months use your average of the last ${Math.min(12, md.done.length)} full month${md.done.length === 1 ? '' : 's'}.` : 'Estimates start once there is a full month of history.'}</div>`;
    html += `<button class="show-more" data-trend="">See ${y} spending by category ›</button>`;
    return { hero, html: html + insYearPlanHtml(y, sel) + insYearEndHtml(md) + insWhatIfHtml(md) };
  }

  // The year's budget by month: what each month leaves over or falls short, and the running total.
  function insYearPlanHtml(y, sel) {
    const pts = INS.yearPlan(state.data, y);
    if (!pts.length) return '';
    // Year to date runs through the current month, so a finished year has only months and the whole year.
    const now = insToday().slice(0, 7), ongoing = now.startsWith(y), mode = state.insPlan === 'ytd' && !ongoing ? 'year' : state.insPlan;
    const one = pts.find((p) => p.month === sel) || pts[0], last = mode === 'month' ? one.month : mode === 'ytd' ? now : pts[11].month, first = mode === 'month' ? last : pts[0].month;
    const cur = mode === 'month' ? one : INS.planThrough(pts, last), end = pts[11].run, open = !!state.insOpen.plan;
    const short = (v) => Math.round(v) < 0, word = (v) => `${fmt0(Math.abs(v))} ${short(v) ? 'short' : 'left over'}`;
    const low = pts.filter((p) => short(p.left)).length;
    const line = (k, v, cls = '') => `<div><span>${k}</span><b class="${cls}">${v}</b></div>`;
    return `<div class="section-label" data-list="plan"><span>Budget by month</span><span>${y}</span></div><div class="card ins-card plan-months">
      <div class="ins-key"><span><i class="k-ok"></i>Left over</span><span><i class="k-over"></i>Short</span></div>
      ${signedHtml(pts, 'left', [first, last], `Left over or short each month of ${y}`, word)}
      <div class="ins-key plan-run"><span><i class="k-line k-typ"></i>Running total</span></div>
      ${signedHtml(pts, 'run', [first, last], `Running total through ${y}`, signed, true)}
      <div class="ins-span plan-span">${segHtml('plan', [['month', 'Month'], ...(ongoing ? [['ytd', 'YTD']] : []), ['year', y]], mode)}</div>
      ${mode === 'month' ? `<select id="plan-month" class="ins-select" aria-label="Month">${pts.map((p) => `<option value="${p.month}"${p.month === last ? ' selected' : ''}>${monthLabel(p.month)}</option>`).join('')}</select>` : ''}
      <div class="ins-pick"><b>${first === last ? monthOnly(last) : `${monthShort(first)}–${monthShort(last)} ${y}`}</b><span class="${short(cur.left) ? 'neg' : ''}">${word(cur.left)}</span></div>
      <div class="ins-lines">${line('Income', fmt0(cur.income))}${line('Spending', fmt0(cur.spending))}${cur.saved ? line('To savings', fmt0(cur.saved)) : ''}${line('Running total', signed(cur.run), short(cur.run) ? 'neg' : '')}</div>
      <div class="muted small">${low ? `Short in ${low} of 12 months` : 'No month is short'}. The year ends ${fmt0(Math.abs(end))} ${short(end) ? 'short' : 'ahead'}. Budgeted amounts, starting from $0 on January 1.</div>
      ${open ? `<table class="plan-table"><thead><tr><th scope="col">Month</th><th scope="col">Left over or short</th><th scope="col">Running total</th></tr></thead><tbody>${pts.map((p) => `<tr><th scope="row">${monthOnly(p.month)}</th><td class="${short(p.left) ? 'neg' : ''}">${signed(p.left)}</td><td class="${short(p.run) ? 'neg' : ''}">${signed(p.run)}</td></tr>`).join('')}</tbody></table>` : ''}</div>
      <button class="show-more" data-more="plan" aria-expanded="${open}">${open ? 'Show less' : 'Show every month'}</button>`;
  }

  // Monthly amounts that can fall below zero, as bars from the zero line or as one line.
  // sel = [first, last] month to highlight.
  function signedHtml(points, key, sel, label, say, asLine) {
    const vals = points.map((p) => p[key]), lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    const gap = niceTop(Math.max(hi - lo, 100) / 3.5), from = Math.floor(lo / gap) * gap, to = Math.max(from + gap, Math.ceil(hi / gap) * gap);
    const base = CH.h - CH.b, y = (v) => base - ((v - from) / (to - from)) * (base - CH.t), step = (CH.w - CH.l - CH.r) / points.length, w = Math.min(24, step - 7);
    const ticks = []; for (let v = from; v <= to + gap / 2; v += gap) ticks.push(Math.round(v));
    const mid = (i) => CH.l + step * (i + 0.5), [fi, si] = sel.map((m) => points.findIndex((p) => p.month === m));
    const shade = `<rect class="ch-sel" x="${(CH.l + step * fi).toFixed(1)}" y="${CH.t - 6}" width="${(step * (si - fi + 1)).toFixed(1)}" height="${CH.h - CH.t + 6}" rx="6"/>`;   // drawn first, so the grid and zero lines show over it
    let marks = '', hits = '';
    points.forEach((p, i) => {
      const v = p[key], top = y(Math.max(0, v)), name = `${monthLabel(p.month)}: ${say(v)}`;
      if (!asLine) marks += `<rect class="${v < 0 ? 'ch-over' : 'ch-ok'}" x="${(mid(i) - w / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${w.toFixed(1)}" height="${Math.abs(y(v) - y(0)).toFixed(1)}" rx="2"/>`;
      hits += `<text class="ch-t${i >= fi && i <= si ? ' on' : ''}" x="${mid(i).toFixed(1)}" y="${CH.h - 5}" text-anchor="middle">${monthShort(p.month)[0]}</text>
        <rect class="ch-hit" data-pick="${p.month}" x="${(CH.l + step * i).toFixed(1)}" y="0" width="${step.toFixed(1)}" height="${CH.h}" role="button" aria-label="${esc(name)}"><title>${esc(name)}</title></rect>`;
    });
    if (asLine) marks += `<polyline class="ch-line s2" points="${vals.map((v, i) => `${mid(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/><circle class="ch-end s2" cx="${mid(si).toFixed(1)}" cy="${y(vals[si]).toFixed(1)}" r="4"/>`;
    return `<svg class="chart" viewBox="0 0 ${CH.w} ${CH.h}" role="group" aria-label="${esc(label)}">${shade}${gridHtml(y, ticks)}<line class="ch-zero" x1="${CH.l}" x2="${CH.w - CH.r}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"/>${marks}${hits}</svg>`;
  }

  // Savings and investments at the year end if every month left lands on budget.
  function insYearEndHtml(md) {
    const e = cached('yearend:' + insToday(), () => INS.yearEnd(md));
    const head = '<div class="section-label"><span>If you stay on budget</span></div><div class="card ins-card">';
    if (!e.ok) return `${head}<div class="muted small">This needs income and spending budgets for every month left in ${e.year}. ${monthLabel(e.missing)} doesn't have both yet.</div></div>`;
    if (e.points.length < 2) return '';
    return `${head}<div class="ins-pick first"><b>Savings and investments, end of ${e.year}</b></div><div class="ins-big">${fmt0(e.end)}</div>
      ${plotHtml([{ cls: 's2', vals: e.points.map((p) => p.v) }], e.points.map((p, i) => (i ? monthShort(p.month)[0] : 'Now')), `From ${fmt0(e.start)} today to ${fmt0(e.end)} at the end of ${e.year}`, { floor: true })}
      <div class="ins-lines">${[['Today', fmt0(e.start)], ['Left over from the budget', signed(e.budget)], ...(e.work ? [['Work plan contributions', signed(e.work)]] : []), ['Investment growth', signed(e.growth)]].map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div>
      <div class="muted small">Budgeted income less budgeted spending, every month${md.aside.size ? ', with money set aside for trips counted as spent on them' : ''}. Checking isn't included. An estimate, not a promise.</div></div>`;
  }

  // A simple line chart from zero (or from near the lowest value with `floor`). `labels` go under
  // the points; empty ones are skipped. `dots` marks points worth reading.
  function plotHtml(lines, labels, label, { floor = false, dots = [labels.length - 1] } = {}) {
    const vals = lines.flatMap((l) => l.vals), hi = Math.max(...vals, 1), lo = Math.min(...vals);
    let from = 0, to = niceTop(hi);
    if (floor || lo < 0) {
      const step = niceTop(Math.max(hi - lo, Math.abs(hi) * 0.02, 100) * 0.5);
      from = Math.floor(lo / step) * step; to = from + step;
      while (to < hi) to += step;
    }
    const base = CH.h - CH.b, y = (v) => base - ((v - from) / (to - from)) * (base - CH.t);
    const l = CH.l + 10, step = (CH.w - l - CH.r - 10) / Math.max(1, labels.length - 1), x = (i) => l + step * i;
    return `<svg class="chart" viewBox="0 0 ${CH.w} ${CH.h}" role="img" aria-label="${esc(label)}">${gridHtml(y, [from, (from + to) / 2, to])}
      ${lines.map((ln) => `<polyline class="ch-line ${ln.cls}" points="${ln.vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/>`).join('')}
      ${dots.map((i) => `<circle class="ch-end ${lines[0].cls}" cx="${x(i).toFixed(1)}" cy="${y(lines[0].vals[i]).toFixed(1)}" r="4"/>`).join('')}
      ${labels.map((t, i) => (t ? `<text class="ch-t" x="${x(i).toFixed(1)}" y="${CH.h - 5}" text-anchor="middle">${t}</text>` : '')).join('')}</svg>`;
  }

  // What if: try a different monthly amount for a category. Nothing is saved to the sheet.
  // The usual amount is rounded to the slider's step, so an untouched slider changes nothing.
  const whatIfStep = (v) => (v >= 1000 ? 25 : v >= 200 ? 10 : 5);
  const whatIfUsual = (md, name) => { const v = INS.usualFor(md, name), step = whatIfStep(v); return Math.round(v / step) * step; };
  const whatIfCats = (md) => [...md.byCat.keys()].map((name) => ({ name, usual: whatIfUsual(md, name) })).filter((c) => c.usual >= 5).sort((a, b) => b.usual - a.usual);
  function whatIfTotals(md) {
    const u = INS.usual(md);
    const monthly = Object.entries(state.whatIf).reduce((s, [name, v]) => s + (whatIfUsual(md, name) - v), 0);
    return { monthly, before: u.income - u.spent, after: u.income - u.spent + monthly };
  }
  const whatIfResult = (md) => {
    const w = whatIfTotals(md);
    return `<div class="ins-stats">${statHtml(w.monthly >= 0 ? 'Saved a year' : 'Extra a year', fmt0(Math.abs(w.monthly * 12)), Math.round(w.monthly) === 0 ? '' : w.monthly > 0 ? 'pos' : 'neg')}
      ${statHtml('Left a month', fmt0(w.after))}${statHtml('Left now', fmt0(w.before))}</div>`;
  };
  const whatIfLine = (usual, v) => `${fmt0(v)} <span class="of">usually ${fmt0(usual)}</span>`;
  function insWhatIfHtml(md) {
    const cats = whatIfCats(md);
    if (!cats.length) return '';
    for (const name of Object.keys(state.whatIf)) if (!cats.some((c) => c.name === name)) delete state.whatIf[name];
    const on = Object.keys(state.whatIf);
    let html = `<div class="section-label"><span>What if</span>${on.length ? '<button class="btn-mini ghost" id="whatif-clear">Start over</button>' : ''}</div><div class="card ins-card">`;
    for (const name of on) {
      const c = cats.find((x) => x.name === name);
      if (!c) continue;
      const step = whatIfStep(INS.usualFor(md, name)), max = Math.max(step, Math.ceil((c.usual * 2) / step) * step);
      html += `<div class="whatif"><div class="budget-top"><span>${esc(name.trim())}</span><span data-wline="${esc(name)}">${whatIfLine(c.usual, state.whatIf[name])}</span></div>
        <input type="range" min="0" max="${max}" step="${step}" value="${state.whatIf[name]}" data-whatif="${esc(name)}" aria-label="${esc(name.trim())} a month"></div>`;
    }
    html += `<select id="whatif-add" class="ins-select" aria-label="Pick a category to change"><option value="">Pick a category to change…</option>${cats
      .map((c) => `<option value="${esc(c.name)}"${c.name === state.whatIfPick && on.includes(c.name) ? ' selected' : ''}>${esc(c.name.trim())} (${fmt0(c.usual)} a month)</option>`).join('')}</select>`;
    if (on.length) html += `<div id="whatif-result" aria-live="polite">${whatIfResult(md)}</div>`;
    return html + '<div class="muted small">Just for trying things out. Your budget in the sheet doesn\'t change.</div></div>';
  }

  // ---- Net worth: month-end line from Balance History, with assets and debts under it.
  function insLine(points, key, sel, cls, label) {
    const vals = points.map((p) => p[key]);
    const lo = Math.min(...vals), hi = Math.max(...vals), span = Math.max(hi - lo, Math.abs(hi) * 0.02, 100);
    // This scale starts near the lowest value, not at zero, so month-to-month change shows.
    const step = niceTop(span * 0.75), from = Math.floor(lo / step) * step;
    let to = from + step; while (to < hi) to += step;
    const base = CH.h - CH.b, y = (v) => base - ((v - from) / (to - from)) * (base - CH.t);
    const l = CH.l + 8, w = (CH.w - l - CH.r - 6) / Math.max(1, points.length - 1), x = (i) => l + 4 + w * i;
    const ticks = []; for (let v = from; v <= to + 1; v += step) ticks.push(v);
    const si = points.findIndex((p) => p.month === sel);
    return `<svg class="chart" viewBox="0 0 ${CH.w} ${CH.h}" role="group" aria-label="${esc(label)}">${gridHtml(y, ticks)}
      <line class="ch-cross" x1="${x(si).toFixed(1)}" x2="${x(si).toFixed(1)}" y1="${CH.t}" y2="${base}"/>
      <polyline class="ch-line ${cls}" points="${vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/>
      <circle class="ch-end ${cls}" cx="${x(si).toFixed(1)}" cy="${y(vals[si]).toFixed(1)}" r="4"/>
      ${points.map((p, i) => `<text class="ch-t${p.month === sel ? ' on' : ''}" x="${x(i).toFixed(1)}" y="${CH.h - 5}" text-anchor="middle">${points.length > 14 && i % 2 ? '' : monthShort(p.month)[0]}</text>
        <rect class="ch-hit" data-pick="${p.month}" x="${(x(i) - w / 2).toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${CH.h}" role="button" aria-label="${monthLabel(p.month)}: ${fmt0(p[key])}"><title>${monthLabel(p.month)}: ${fmt0(p[key])}</title></rect>`).join('')}</svg>`;
  }
  // ---- Net worth: investments and debts looking 10, 15 and 20 years ahead.
  const AHEAD = [10, 15, 20];
  const yearLabels = () => { const y0 = Number(insToday().slice(0, 4)); return Array.from({ length: 21 }, (_, i) => (i % 5 ? '' : i ? String(y0 + i) : 'Now')); };
  const moneyShort = (v) => (Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : fmt0(v));
  const aheadStats = (pts) => `<div class="ins-stats">${statHtml('Today', moneyShort(pts[0].v))}${AHEAD.map((n) => statHtml(`${n} years`, moneyShort(pts[n].v))).join('')}</div>`;
  // One account: a row that opens to its own chart.
  const pocketHtml = (a, right, sub, body) => {
    const open = !!state.insPocket[a.id];
    return `<div class="pocket"><button class="row" data-pocket="${esc(a.id)}" aria-expanded="${open}">${acctIcon(a)}<div class="name"><div>${esc(a.name.trim())}</div><div class="muted small">${sub}</div></div>
      <div class="amt">${right} <span class="chev${open ? ' open' : ''}">›</span></div></button>${open ? `<div class="pocket-body">${body()}</div>` : ''}</div>`;
  };
  const worthSeg = () => `<div class="ins-span">${segHtml('wview', [['', 'Overview'], ['grow', 'Investments'], ['debts', 'Debts']], state.insWorthView)}</div>`;

  function insGrowHtml() {
    const { list, empty } = INS.investments(state.data);
    const total = INS.addUp(list);
    if (!list.length) return { hero: insHero('Investments', '$0', 'No accounts in an Investments group'), html: worthSeg() + emptyHtml('chart', 'No investment accounts', 'Accounts in a group with "Investment" in its name show here.') };
    const chart = (pts, name) => `<div class="ins-key"><span><i class="k-line k-typ"></i>Balance</span><span><i class="k-dash"></i>Without growth</span></div>
      ${plotHtml([{ cls: 's2', vals: pts.map((p) => p.v) }, { cls: 'plain', vals: pts.map((p) => p.put) }], yearLabels(), `${name}: ${AHEAD.map((n) => `${fmt0(pts[n].v)} in ${n} years`).join(', ')}`, { dots: AHEAD })}${aheadStats(pts)}`;
    const how = (x) => `${x.monthly ? `${fmt0(x.monthly)} a month` : 'No contributions'} · ${+x.rate.toFixed(2)}%`;
    const monthly = list.reduce((s, x) => s + x.monthly, 0);
    const hero = insHero('Investments today', fmt0(total[0].v), `${moneyShort(total[20].v)} in 20 years, as an estimate`);
    let html = worthSeg() + `<div class="section-label"><span>All investments</span><span>${fmt0(monthly)} a month going in</span></div><div class="card ins-card">${chart(total, 'All investments')}</div>`;
    html += `<div class="section-label"><span>By account</span><span>in 20 years</span></div><div class="card">${list.map((x) => pocketHtml(x.a, moneyShort(x.pts[20].v), how(x), () => chart(x.pts, x.a.name.trim()))).join('')}</div>`;
    html += `<div class="footnote">Assumes the same growth every year and the same contribution every month, before taxes and inflation. Real returns go up and down. Home and business values aren't included${empty ? `, and ${empty} empty account${empty === 1 ? ' is' : 's are'} left out` : ''}. Rates and contributions are on the Automation Settings tab.</div>`;
    return { hero, html };
  }

  function insDebtsHtml() {
    const list = INS.debts(state.data);
    if (!list.length) return { hero: insHero('Debts today', '$0', 'Nothing owed'), html: worthSeg() + emptyHtml('chart', 'No debts') };
    const total = INS.addUp(list), hist = state.data.netHistory || [];
    const when = (m) => monthLabel(INS.addMonths(insToday().slice(0, 7), m));
    const chart = (pts, name) => plotHtml([{ cls: 'over', vals: pts.map((p) => p.v) }], yearLabels(), `${name}: ${AHEAD.map((n) => `${fmt0(pts[n].v)} in ${n} years`).join(', ')}`, { dots: AHEAD }) + aheadStats(pts);
    // A card or a debt with no payment set: its month-end balances so far.
    const past = (x) => {
      const pts = hist.filter((p) => p.by && x.a.id in p.by).slice(-12);
      return pts.length < 2 ? '<div class="muted small">No balance history yet.</div>'
        : plotHtml([{ cls: 'over', vals: pts.map((p) => p.by[x.a.id]) }], pts.map((p) => monthShort(p.month)[0]), `${x.a.name.trim()} by month`) + '<div class="muted small">Balance at the end of each month. Counted as staying at today\'s balance in the total.</div>';
    };
    const loans = list.filter((x) => x.plan), rest = list.filter((x) => !x.plan);
    const sub = (x) => `${fmt0(x.plan.monthly)} a month · ${+x.plan.rate.toFixed(2)}% · ${x.paidOff ? `paid off ${when(x.paidOff)}` : x.pts[20].v > x.pts[0].v ? 'payment is less than the interest' : `${moneyShort(x.pts[20].v)} left in 20 years`}`;
    const hero = insHero('Debts today', fmt0(total[0].v), `${moneyShort(total[20].v)} left in 20 years at today's payments`);
    let html = worthSeg() + `<div class="section-label"><span>All debts</span></div><div class="card ins-card">${chart(total, 'All debts')}</div>`;
    if (loans.length) html += `<div class="section-label"><span>Loans</span><span>owed today</span></div><div class="card">${loans.map((x) => pocketHtml(x.a, fmt0(x.pts[0].v), sub(x), () => chart(x.pts, x.a.name.trim()))).join('')}</div>`;
    if (rest.length) html += `<div class="section-label"><span>${loans.length ? 'Cards and other' : 'By account'}</span><span>owed today</span></div><div class="card">${rest.map((x) => pocketHtml(x.a, fmt0(x.pts[0].v), esc(x.a.institution), () => past(x))).join('')}</div>`;
    html += '<div class="footnote">Loans are paid down at the payment and rate on the Automation Settings tab. If a rate or payment changes, so does this.</div>';
    return { hero, html };
  }

  function insWorthHtml() {
    if (state.insWorthView === 'grow') return insGrowHtml();
    if (state.insWorthView === 'debts') return insDebtsHtml();
    const all = state.data.netHistory || [];
    const live = state.data.accounts.filter((a) => !a.hidden).reduce((s, a) => s + a.balance, 0);
    if (all.length < 2) return { hero: insHero('Net worth', fmt0(live), 'Today'), html: worthSeg() + emptyHtml('chart', 'Not enough history yet', 'This fills in as Balance History grows in your sheet.') };
    const years = [...new Set(all.map((p) => p.month.slice(0, 4)))];
    const y = years.length > 1 && years.includes(state.insWorth) ? state.insWorth : '';
    // A year starts from the December before it, so January's change counts.
    const pts = y ? all.filter((p) => p.month.startsWith(y) || p.month === `${y - 1}-12`) : all.slice(-24), first = pts[0], last = pts[pts.length - 1], d = last.net - first.net;
    const hero = insHero(y ? `Net worth, ${y}` : 'Net worth', `<span data-count="${last.net}">${fmt0(last.net)}</span>`, `${signed(d)} since the end of ${monthLabel(first.month)}`, d >= 0 ? 'pos' : 'neg');
    const sel = pts.some((p) => p.month === state.insPick) ? state.insPick : last.month;
    const i = pts.findIndex((p) => p.month === sel), cur = pts[i], prev = pts[i - 1];
    const block = (title, key, cls, label) => `<div class="section-label"><span>${title}</span><span>${fmt0(cur[key])}</span></div><div class="card ins-card">${insLine(pts, key, sel, cls, label)}</div>`;
    const html = `${worthSeg()}${years.length > 1 ? `<div class="ins-span">${segHtml('worth', [['', 'All'], ...years.slice(-2).reverse().map((v) => [v, v])], y)}</div>` : ''}<div class="card ins-card">${insLine(pts, 'net', sel, '', 'Net worth by month')}
      <div class="ins-pick"><b>${sel === all[all.length - 1].month ? 'Today' : `End of ${monthLabel(sel)}`}</b><span>${fmt0(cur.net)}</span></div>
      <div class="muted small">${prev ? `${signed(cur.net - prev.net)} from the month before.` : 'The first month shown.'} Tap a month to see it.</div></div>`
      + block('Assets', 'assets', 's2', 'Assets by month') + block('Debts', 'debts', 'over', 'Debts by month')
      + '<div class="footnote">An account added partway through counts at its first balance in earlier months. These charts don\'t start at zero.</div>';
    return { hero, html };
  }

  // span: what Trends should cover, when it should change (see state.insSpan).
  function openTrend(target, span = state.insSpan) {
    state.insView = 'trends';
    state.insSpan = span;
    state.insTarget = target;
    state.insPick = '';
    state.insOpen = {};
    renderInsights();
    window.scrollTo(0, 0);
  }

  // ---- Vendor picker: search every vendor paid since Insights starts.
  const vendorList = (acct = state.insTarget.acct || '') => cached(`vendors:${acct}:${insToday()}`, () => INS.vendorList(insModel(), acct));
  function openVendors() {
    $('vendor-search').value = '';
    renderVendors();
    $('vendor-backdrop').hidden = false;
    $('vendor-sheet').hidden = false;
    $('vendor-list').scrollTop = 0;
  }
  function closeVendors() {
    $('vendor-backdrop').hidden = true;
    $('vendor-sheet').hidden = true;
  }
  const plain = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  function renderVendors() {
    const q = plain($('vendor-search').value);
    const found = vendorList().filter((v) => !q || plain(v.name).includes(q));
    const rows = found.slice(0, 60);
    $('vendor-list').innerHTML = rows.length ? `<div class="cat-opts">${q || !state.insTarget.merchant ? '' : '<button class="cat-opt" data-vendor=""><span>All vendors</span></button>'}${rows.map((v) => `<button class="cat-opt ${v.key === state.insTarget.merchant ? 'current' : ''}" data-vendor="${esc(v.key)}">
      <span>${esc(v.name)}</span><span class="muted small">${fmt0(v.total)}</span></button>`).join('')}</div>${found.length > rows.length ? `<div class="footnote">${found.length - rows.length} more. Type a name to find them.</div>` : ''}`
      : emptyHtml('search', 'No matching vendors');
  }

  const INS_NAMES = { forecast: 'Forecast', trends: 'Trends', year: 'Year', compare: 'Compare', worth: 'Net worth', bills: 'Bills', review: 'Review', trips: 'Trips' };
  const leaveInsights = () => leaveFor(String((state.insView === 'trends' || state.insTrip || state.insEvents ? pageTitle() : '') || INS_NAMES[state.insView]).trim());
  // Choosing "All" in a Trends picker undoes the pick, so the page before it isn't kept to go back to.
  function dropPick(key) {
    const list = backList(), at = (list[list.length - 1] || {}).at;
    if (at && at.insView === 'trends' && !at.insTarget[key]) list.pop();
  }

  function bindInsights() {
    $('vendor-cancel').onclick = closeVendors;
    $('vendor-backdrop').onclick = closeVendors;
    $('vendor-search').oninput = renderVendors;
    $('vendor-list').onclick = (e) => {
      const b = e.target.closest('[data-vendor]');
      if (!b) return;
      closeVendors();
      if (!b.dataset.vendor) dropPick('merchant'); else if (!state.insTarget.merchant) leaveInsights();
      openTrend(target({ merchant: b.dataset.vendor, cat: state.insTarget.cat || '' }));
    };
    const view = $('view-insights');
    // The account picked on Trends stays picked while moving around in Trends.
    const target = (o) => ({ ...o, acct: state.insView === 'trends' ? state.insTarget.acct || '' : '' });
    const redraw = () => renderInsights();
    // From Compare, Trends opens on the period being compared. From Forecast, on its usual view.
    const spanFrom = () => (state.insView === 'trends' ? state.insSpan : state.insView === 'year' || state.insView === 'review' ? insYearOf(insModel()) : state.insView !== 'compare' ? 'now' : state.insPeriod === 'year' ? insYearOf(insModel()) : 'month');
    // Trends' picker: 'YYYY-MM', 'YYYY', or '' for the last 12 months.
    const setWhen = (v) => {
      if (v.length === 7) { state.insSpan = 'month'; state.insMonth = v; } else state.insSpan = v;
      state.insOpen = {};
      redraw();
    };
    view.onclick = (e) => {
      const hit = (sel) => e.target.closest(sel);
      let b;
      if ((b = hit('[data-tripset]'))) {
        for (const x of view.querySelectorAll('[data-tripset]')) x.disabled = true;   // one change at a time
        setTripItem(state.insTrip, b.dataset.tid, b.dataset.tripset === 'in').then((ok) => { if (!ok) redraw(); });
        return;
      }
      if ((b = hit('[data-event]'))) { openEventForm(state.data.events.items.find((i) => i.row === Number(b.dataset.event))); return; }
      if (hit('#events-open')) { leaveInsights(); state.insEvents = true; state.insOpen = {}; redraw(); window.scrollTo(0, 0); return; }
      if ((b = hit('[data-trip]'))) { leaveInsights(); state.insView = 'trips'; state.insTrip = Number(b.dataset.trip); state.insOpen = {}; redraw(); window.scrollTo(0, 0); return; }
      if (hit('#trip-add')) { openTripForm(null); return; }
      if (hit('#trip-edit')) { openTripForm(state.data.trips.find((t) => t.row === state.insTrip)); return; }
      if (hit('#trip-older')) { loadOlderHistory(); return; }
      if ((b = hit('[data-bills]'))) { state.billsOnly = b.dataset.bills; redraw(); return; }
      if ((b = hit('[data-ins]'))) {
        // In January the year worth reviewing is the one that just ended.
        if (b.dataset.ins === 'review' && state.insView !== 'review' && !state.insYear) { const md = insModel(), last = String(Number(md.month.slice(0, 4)) - 1); if (md.month.slice(5) === '01' && INS.yearsOf(md).includes(last)) state.insYear = last; }
        state.insTrip = 0;
        state.insEvents = false;
        state.back.insights = [];
        state.insTarget = { cat: '', acct: state.insTarget.acct || '' };   // the switch always opens a whole screen
        state.insView = b.dataset.ins; state.insOpen = {}; state.insPick = ''; redraw(); window.scrollTo(0, 0); return; }
      if ((b = hit('[data-when]'))) { setWhen(b.dataset.when); return; }
      if ((b = hit('[data-period]'))) { state.insPeriod = b.dataset.period; state.insOpen = {}; redraw(); return; }
      if ((b = hit('[data-worth]'))) { state.insWorth = b.dataset.worth; state.insPick = ''; redraw(); return; }
      if ((b = hit('[data-plan]'))) { state.insPlan = b.dataset.plan; redraw(); return; }
      if ((b = hit('[data-wview]'))) { state.insWorthView = b.dataset.wview; redraw(); return; }
      if ((b = hit('[data-pocket]'))) { state.insPocket[b.dataset.pocket] = !state.insPocket[b.dataset.pocket]; redraw(); return; }
      if ((b = hit('[data-against]'))) { state.insAgainst = b.dataset.against; state.insOpen = {}; redraw(); return; }
      if ((b = hit('[data-by]'))) { state.insBy = b.dataset.by; state.insOpen = {}; redraw(); return; }
      if ((b = hit('[data-imonth]'))) { if (b.dataset.imonth) { state.insMonth = b.dataset.imonth; redraw(); } return; }
      if ((b = hit('[data-iyear]'))) { if (b.dataset.iyear) { state.insYear = b.dataset.iyear; state.insPick = ''; redraw(); } return; }
      if ((b = hit('[data-pick]'))) {
        const m = b.dataset.pick;
        if (b.closest('.plan-months')) state.insPlan = 'month';   // a tapped month is the one to show
        if (state.insView !== 'trends') state.insPick = m;
        else { setWhen(state.insSpan === 'month' && m === insMonthOf(insModel()) ? m.slice(0, 4) : m); return; }   // a second tap shows the whole year
        redraw();
        return;
      }
      if ((b = hit('[data-more]'))) {
        const list = b.dataset.more;
        state.insOpen[list] = !state.insOpen[list];
        redraw();
        // Closing a long list leaves you far below it, so go back to its top.
        if (!state.insOpen[list]) view.querySelector(`[data-list="${list}"]`).scrollIntoView({ block: 'start' });
        return;
      }
      if (hit('#ins-vendor')) { openVendors(); return; }
      if (hit('#ins-paid')) { state.insPaid = !state.insPaid; redraw(); return; }
      if (hit('#whatif-clear')) { state.whatIf = {}; state.whatIfPick = ''; redraw(); return; }
      if ((b = hit('[data-trend]'))) { leaveInsights(); openTrend(target({ cat: b.dataset.trend }), spanFrom()); return; }
      if ((b = hit('[data-merchant]'))) { leaveInsights(); openTrend(target({ merchant: b.dataset.merchant, cat: state.insView === 'trends' ? state.insTarget.cat : '' }), spanFrom()); return; }
      if ((b = hit('.tx'))) openSheet(state.data.txns[Number(b.dataset.idx)]);
    };
    view.onchange = (e) => {
      if (e.target.id === 'ins-month') { state.insMonth = e.target.value; redraw(); }
      if (e.target.id === 'plan-month') { state.insPick = e.target.value; redraw(); }
      if (e.target.id === 'ins-when') setWhen(e.target.value);
      if (e.target.id === 'ins-cat') {
        if (!e.target.value) dropPick('cat'); else if (!state.insTarget.cat) leaveInsights();
        openTrend(target({ cat: e.target.value }));
      }
      if (e.target.id === 'ins-acct') openTrend({ ...state.insTarget, acct: e.target.value });
      if (e.target.id === 'whatif-add') {
        state.whatIfPick = e.target.value;
        if (e.target.value && !(e.target.value in state.whatIf)) state.whatIf[e.target.value] = whatIfUsual(insModel(), e.target.value);
        redraw();
      }
    };
    // Dragging a slider updates the numbers in place; redrawing would drop the drag.
    view.oninput = (e) => {
      const name = e.target.dataset && e.target.dataset.whatif;
      if (!name) return;
      const md = insModel();
      state.whatIf[name] = Number(e.target.value);
      const line = [...view.querySelectorAll('[data-wline]')].find((x) => x.dataset.wline === name);
      if (line) line.innerHTML = whatIfLine(whatIfUsual(md, name), state.whatIf[name]);
      $('whatif-result').innerHTML = whatIfResult(md);
    };
  }

  function txRowHtml(t, sub) {
    return `<button class="tx" data-idx="${t.idx}">
        <div class="name" style="min-width:0"><div>${esc(t.desc)}</div>
        <div class="small"><span class="tag ${t.category ? '' : 'uncat'}">${esc(t.category || 'Needs category')}</span>${t.ask ? '<span class="tag uncat">Asked</span>' : ''}<span class="muted"> · ${esc(sub)}</span></div>
        ${t.note ? `<div class="tx-note">${esc(t.note)}</div>` : ''}</div>
        <div class="amt ${t.amount > 0 ? 'pos' : ''}">${t.amount > 0 ? '+' : ''}${fmt(t.amount)}</div></button>`;
  }

  // Transactions in cards under date headings, or account headings when byAccount.
  // Date headings carry the day's net total, counted over `all` so a day cut off by "Show more"
  // still shows its full total.
  function txGroupsHtml(list, byAccount, all = list) {
    let html = '';
    let head = null;
    const dayTotals = new Map();
    if (!byAccount) for (const t of all) dayTotals.set(t.date, (dayTotals.get(t.date) || 0) + t.amount);
    for (const t of list) {
      const h = byAccount ? t.account || 'No account' : t.date;
      if (h !== head) {
        if (head !== null) html += '</div>';
        head = h;
        const sum = byAccount ? null : dayTotals.get(h);
        const total = sum != null && Math.abs(sum) >= 0.005 ? `<span class="day-total${sum > 0 ? ' pos' : ''}">${sum > 0 ? '+' : ''}${fmt0(sum)}</span>` : '';
        html += `<div class="section-label"><span>${esc(byAccount ? h : dayLabel(h))}</span>${total}</div><div class="card">`;
      }
      html += txRowHtml(t, byAccount ? dayLabel(t.date) : t.account);
    }
    if (head !== null) html += '</div>';
    return html;
  }

  const monthLabel = (key) => {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  };

  // Accounts are told apart by number, since two accounts can share a name.
  // Accounts are matched by account number, so an account Tiller renamed after a reconnect
  // keeps its whole history. Accounts without a number fall back to their name.
  const acctKey = (name, number) => (number ? `#${number}` : `@${name}`);
  const acctLabel = (key) => {
    if (key.startsWith('@')) return key.slice(1).trim();
    const number = key.slice(1);
    const a = state.data.accounts.find((x) => x.number === number && !x.hidden) || state.data.accounts.find((x) => x.number === number);
    const t = !a && state.data.txns.find((x) => x.number === number);
    const name = (a && a.name) || (t && t.account) || '';
    const last4 = number.replace(/\D/g, '').slice(-4);
    return name ? `${name.trim()} (${last4})` : `Account ${last4}`;
  };
  const OLDER = '__older';
  const olderOption = () => (state.data.hasOlder && !state.fullHistory
    ? `<option value="${OLDER}">Load months before ${monthLabel(state.data.historyFrom.slice(0, 7))}…</option>` : '');

  function fillFilters() {
    const months = [...new Set(state.data.txns.map((t) => t.date.slice(0, 7)))].sort().reverse();
    const msel = $('tx-month');
    msel.innerHTML = '<option value="">All months</option>' + months.map((k) => `<option value="${k}">${monthLabel(k)}</option>`).join('') + olderOption();
    if (!months.includes(state.month)) state.month = '';
    msel.value = state.month;

    const sel = $('tx-account');
    const keys = [...new Set(state.data.txns.filter((t) => t.account).map((t) => acctKey(t.account, t.number)))]
      .sort((a, b) => acctLabel(a).localeCompare(acctLabel(b)));
    if (state.account && !keys.includes(state.account)) keys.unshift(state.account);   // opened from Accounts
    sel.innerHTML = '<option value="">All accounts</option>' + keys.map((k) => `<option value="${esc(k)}">${esc(acctLabel(k))}</option>`).join('');
    sel.value = state.account;
    $('tx-sort').value = state.sort;
  }

  function loadOlderHistory() {
    state.fullHistory = true;
    toast('Loading older history…', 0);
    loadData({ quiet: true }).then((r) => {
      if (r === 'error' || r === 'auth') { state.fullHistory = false; render(); }   // offer it again
      toast(r === 'ok' ? 'Older history loaded' : '', 2000);
    });
  }

  // Small chips under the search box showing which filters are on; × clears one.
  function activeChipsHtml() {
    const chips = [];
    const SHOW = { uncat: 'Needs category', asked: 'Asked' };
    if (state.show) chips.push(['show', SHOW[state.show]]);
    if (state.month) chips.push(['month', monthLabel(state.month)]);
    if (state.account) chips.push(['account', acctLabel(state.account)]);
    if (state.sort === 'account') chips.push(['sort', 'By account']);
    return chips.map(([k, label]) => `<button class="fchip" data-clear="${k}">${esc(label)} <span aria-hidden="true">×</span></button>`).join('');
  }

  function renderTxControls() {
    $('tx-filter-panel').hidden = !state.filtersOpen;
    $('filter-btn').classList.toggle('on', state.filtersOpen);
    const n = (state.month ? 1 : 0) + (state.account ? 1 : 0) + (state.sort === 'account' ? 1 : 0) + (state.show ? 1 : 0);
    $('tx-show').value = state.show;
    $('filter-count').textContent = n ? String(n) : '';
    $('filter-count').hidden = !n;
    $('tx-active').innerHTML = activeChipsHtml();
    $('tx-active').hidden = !n;
  }

  // Opens the Transactions tab showing one account's transactions (tapped on Accounts).
  function openAccount(key) {
    state.back.tx = [];
    leaveFor('Accounts', 'tx');
    state.account = key;
    state.month = '';
    state.show = '';
    state.search = '';
    $('tx-search').value = '';
    $('search-clear').hidden = true;
    state.limit = PAGE_SIZE;
    state.tab = 'tx';
    fillFilters();
    render();
    window.scrollTo(0, 0);
  }

  function filteredTx() {
    const q = state.search.trim().toLowerCase();
    const amt = q.replace(/[$,]/g, '');   // "$1,234" finds 1234.00
    let list = state.data.txns.filter((t) => {
      if (state.account && acctKey(t.account, t.number) !== state.account) return false;
      if (state.show === 'uncat' && (t.category || t.reviewed)) return false;
      if (state.show === 'asked' && !t.ask) return false;
      if (state.month && !t.date.startsWith(state.month)) return false;
      if (!q) return true;
      return t.desc.toLowerCase().includes(q) || t.category.toLowerCase().includes(q) || (t.note || '').toLowerCase().includes(q) ||
        t.account.toLowerCase().includes(q) || (!!amt && (-t.amount).toFixed(2).includes(amt));
    });
    list = list.slice().sort((a, b) =>
      state.sort === 'account'
        ? a.account.localeCompare(b.account) || b.date.localeCompare(a.date) || a.row - b.row
        : b.date.localeCompare(a.date) || a.row - b.row);
    return list;
  }

  // Banner summary for the month picked in the filter, or this month when none is picked.
  function renderTxHero() {
    const month = state.month || thisMonth();
    const uncat = state.data.txns.filter((t) => t.date.startsWith(month) && !t.category && !t.reviewed).length;
    const queue = reviewQueue().length;
    const monthName = monthLabel(month);
    // Small print only (no big headline, so the photo shows): how many wait for review, and the
    // month's uncategorized count as a link.
    const uncatLink = uncat ? `<button class="hero-count" id="uncat-show" aria-label="Show transactions that need a category">
      <span class="small warn">${uncat} in ${esc(monthName.split(' ')[0])} need${uncat === 1 ? 's' : ''} a category ›</span></button>` : '';
    $('tx-hero').innerHTML = `<div class="hero photo photo-transactions"><div class="label">${monthName}</div>
      ${queue ? `<div class="small">${queue} to review</div>${uncatLink}
      <button class="hero-btn" id="review-open">Review</button>`
        : uncatLink || '<div class="small">Everything is categorized</div>'}</div>`;
  }

  function renderTx() {
    updateBack();
    renderTxHero();
    renderTxControls();
    const list = filteredTx();
    const shown = list.slice(0, state.limit);
    let html = '';
    // Totals whenever a search or filter narrows the list.
    if (state.search.trim() || state.month || state.account || state.show) {
      const out = list.filter((t) => t.amount < 0).reduce((s, t) => s + t.amount, 0);
      const inn = list.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0);
      html += `<div class="tx-total"><b>${list.length} transaction${list.length === 1 ? '' : 's'}</b>
        <span>${out ? `${fmt(out)} out` : ''}${out && inn ? ' · ' : ''}${inn ? `<span class="pos">+${fmt(inn)} in</span>` : ''}</span></div>`;
    }
    html += list.length ? txGroupsHtml(shown, state.sort === 'account', list) : emptyHtml('search', 'No transactions match', state.search.trim() ? 'Try a shorter search, or clear a filter.' : 'Try clearing a filter.');
    if (list.length > shown.length) html += `<button class="show-more" id="show-more">Show more (${list.length - shown.length} left)</button>`;
    if (state.data.hasOlder && !state.fullHistory && list.length <= shown.length) {
      html += `<button class="show-more" id="load-older">Load transactions before ${monthLabel(state.data.historyFrom.slice(0, 7))}</button>`;
    }
    $('tx-list').innerHTML = html;
  }

  // ---------- Connections ----------
  // Health of each bank connection, judged from each account's "Last Update" on the
  // Accounts tab. Only accounts that show on Tiller's Balances tab (not hidden) count.

  const TILLER_CONSOLE = 'https://my.tiller.com';
  const CONN_OK_DAYS = 2;    // updated within 2 days: OK
  const CONN_FIX_DAYS = 7;   // 7+ days: needs a fix; in between: check

  function daysSince(key) {
    if (!key) return null;
    const [y, m, d] = key.split('-').map(Number);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return Math.round((today - new Date(y, m - 1, d)) / 86400000);
  }

  // Manually entered accounts (home value, business value, …) have no bank to refresh.
  const isManual = (a) => a.id.startsWith('manual:') || (!a.institution && !a.number);

  // Accounts listed under "Ignore accounts for connection alerts" on the Automation Settings
  // tab (last 4 digits or exact names) are left out, matching the sheet's script.
  function isIgnored(a) {
    const digits = a.number.replace(/\D/g, '');
    const name = a.name.trim().toLowerCase();
    return (state.data.ignore || []).some((x) => (/^\d{3,}$/.test(x) ? digits.endsWith(x) : name === x));
  }

  // The Connections checks scan every transaction, so each result is kept until the data
  // changes: a new load (new state.data) or any save (writeSeq moves on every write).
  const memo = { data: null, seq: -1, v: {} };
  const dataChanged = () => { memo.data = null; };
  function cached(name, fn) {
    if (memo.data !== state.data || memo.seq !== writeSeq) { memo.data = state.data; memo.seq = writeSeq; memo.v = {}; }
    return name in memo.v ? memo.v[name] : (memo.v[name] = fn());
  }
  const duplicates = () => cached('dups', () => findDuplicates(state.data.txns));

  // How often each account usually updates, from its Balance History dates over the last
  // 90 days: { [accountId]: { gap, outages } }. gap = the usual days between updates (1 for a
  // bank that updates daily, 7 for a weekly one); outages = times in the last 60 days it went
  // 2+ days past that and came back. Needs 6+ update days to judge; Automation.gs has the same.
  function updateRhythm(rows, today) {
    const dayNo = (k) => Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10)) / 86400000;
    const t = dayNo(today);
    const byId = new Map();
    for (const r of rows) {
      if (!r.d || !r.id) continue;
      const n = dayNo(r.d);
      if (!(n <= t && n > t - 90)) continue;
      if (!byId.has(r.id)) byId.set(r.id, new Set());
      byId.get(r.id).add(n);
    }
    const out = {};
    for (const [id, set] of byId) {
      const ds = [...set].sort((a, b) => a - b);
      if (ds.length < 6) continue;
      const gaps = ds.slice(1).map((d, i) => d - ds[i]);
      const mid = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
      const gap = Math.min(14, Math.max(1, mid));
      const outages = gaps.filter((g, i) => g >= gap + 2 && ds[i + 1] > t - 60).length;
      out[id] = { gap, outages };
    }
    return out;
  }

  // An account is judged against its own rhythm: a daily bank is a day late at 2 days and
  // stopped at 3; a weekly one at 8 and 9. Without enough history, the old 3 / 7 day rule.
  function accountStatus(a) {
    if (a.days === null) return 'fix';
    if (!a.gap) return a.days <= CONN_OK_DAYS ? 'ok' : a.days < CONN_FIX_DAYS ? 'check' : 'fix';
    if (a.days <= a.gap) return 'ok';
    return a.days >= a.gap + 2 ? 'fix' : 'check';
  }
  const RANK = { ok: 0, check: 1, fix: 2 };
  const rhythmWord = (gap) => (!gap ? '' : gap === 1 ? 'usually daily' : gap === 7 ? 'usually weekly' : `usually every ${gap} days`);

  function connectionGroups() { return cached('groups', connectionGroupsNow); }
  function connectionGroupsNow() {
    const banks = new Map();
    for (const a of state.data.accounts) {
      if (a.hidden || isManual(a) || isIgnored(a)) continue;
      const key = a.institution || a.name;
      if (!banks.has(key)) banks.set(key, []);
      const acct = { ...a, days: daysSince(a.updated) };
      acct.status = accountStatus(acct);
      banks.get(key).push(acct);
    }
    return [...banks].map(([name, accts]) => {
      // The worst account decides: a broken login stops all of its accounts.
      const days = Math.max(...accts.map((a) => (a.days === null ? 9999 : a.days)));
      const status = accts.reduce((s, a) => (RANK[a.status] > RANK[s] ? a.status : s), 'ok');
      const gap = Math.min(...accts.map((a) => a.gap || 99));
      const outages = Math.max(0, ...accts.map((a) => a.outages || 0));
      return { name, accts, days, status, gap: gap < 99 ? gap : null, outages };
    }).sort((a, b) => RANK[b.status] - RANK[a.status] || b.days - a.days || a.name.localeCompare(b.name));
  }

  const agoDays = (d) => (d === null || d >= 9999 ? 'never updated' : d === 0 ? 'today' : d === 1 ? '1 day ago' : `${d} days ago`);
  const STATUS_TAG = { ok: '<span class="tag ok">OK</span>', check: '<span class="tag check">Check</span>', fix: '<span class="tag fix">Needs a fix</span>' };

  // When Tiller last filled the sheet: the newest "Date Added" on the Transactions tab.
  // Sheet dates are serial numbers in the sheet's own time zone (Los Angeles), so they
  // are shown as-is rather than converted from the phone's time zone.
  // "Date Added" only moves when new transactions arrive, and quiet days (weekends) add
  // nothing even when AutoFill runs every 6 hours, so only warn after 2 days.
  const FILL_LATE_HOURS = 48;

  function sheetSerialNow() {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) / 86400000 + 25569;
  }

  function lastFilledHtml() {
    const serials = state.data.txns.map((t) => t.added).filter((v) => typeof v === 'number');
    if (!serials.length) return '';
    const last = serials.reduce((m, v) => (v > m ? v : m), -Infinity);
    const d = new Date(Math.round((last - 25569) * 86400000));
    const when = d.toLocaleString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const hours = (sheetSerialNow() - last) * 24;
    const ago = hours < 1 ? 'less than an hour ago' : hours < 48 ? `${Math.floor(hours)} hr ago` : `${Math.floor(hours / 24)} days ago`;
    const late = hours > FILL_LATE_HOURS;
    const stale = hours > 24 && !late;
    return `<div class="fill-strip ${late ? 'late' : stale ? 'stale' : 'ok'}"><span class="sdot ${late ? 'fix' : stale ? 'check' : 'ok'}"></span>
      <div class="name"><div><b>Sheet updated ${ago}</b></div>
      <div class="muted small">${when.replace(',', '').replace(/, (\d)/, ' at $1')} PT${late ? ' · Nothing new in 2 days. Check that AutoFill is on.' : ''}</div></div></div>`;
  }

  // Transactions whose category matches a budget category except for spaces or capitals.
  // Tiller matches names exactly, so these are left out of budgets until fixed.
  // Old categories that are no longer on the Categories tab are
  // deliberately ignored.
  function categoryIssues() { return cached('cats', categoryIssuesNow); }
  function categoryIssuesNow() {
    const exact = new Set(state.data.categories.map((c) => c.name));
    const loose = new Map(state.data.categories.map((c) => [c.name.trim().toLowerCase(), c.name]));
    const fixable = [];
    for (const t of state.data.txns) {
      if (!t.category || !t.id || exact.has(t.category)) continue;
      const to = loose.get(t.category.trim().toLowerCase());
      if (to) fixable.push({ t, to });
    }
    return { fixable };
  }

  // To do: one row per thing that needs a decision, each with its own button.
  function todoHtml(dups) {
    const rows = [];
    const n = dups.safe.reduce((s, g) => s + g.remove.length, 0);
    if (n) {
      const list = dups.safe.slice(0, 3).map((g) => `${esc(g.keep.desc)} ${fmt(g.keep.amount)}`).join(' · ') + (dups.safe.length > 3 ? ' …' : '');
      rows.push(`<div class="row todo-row">${alertIcon('duplicate')}<div class="name">
        <div class="wrap"><b>${n} duplicate transaction${n === 1 ? '' : 's'}</b></div>
        <div class="muted small wrap">${list}</div>
        <div class="muted small wrap">One copy of each is kept; deleted rows are saved to the “${LOG_TAB}” tab.</div></div>
        <button class="btn-mini danger" id="dup-delete"${state.deleting ? ' disabled' : ''}>${state.deleting ? 'Deleting…' : 'Delete'}</button></div>`);
    }
    for (const g of dups.review) {
      const t = g.copies[0];
      rows.push(`<div class="row todo-row">${alertIcon('duplicate')}<div class="name">
        <div class="wrap"><b>${esc(t.desc)} ${fmt(t.amount)}</b></div>
        <div class="muted small wrap">Same ID, but the copies differ. Check these in your sheet.</div></div>
        <span class="tag check">Review</span></div>`);
    }
    (state.data.rules || []).forEach((r, i) => {
      const busy = state.ruleBusy === i;
      rows.push(`<div class="row todo-row rule-row">${alertIcon('rule')}<div class="name">
        <div class="wrap">${esc(r.keyword)} → <b>${esc(r.category.trim())}</b></div>
        <div class="muted small wrap">Suggested rule · seen ${r.count} times${r.uncategorized ? ` · ${r.uncategorized} uncategorized now` : ''}</div></div>
        <div class="rule-btns"><button class="btn-mini solid" data-rule="${i}" data-act="approve"${busy ? ' disabled' : ''}>${busy ? '…' : 'Approve'}</button>
        <button class="btn-mini ghost" data-rule="${i}" data-act="dismiss"${busy ? ' disabled' : ''}>Dismiss</button></div></div>`);
    });
    const cats = categoryIssues().fixable;
    if (cats.length) {
      rows.push(`<div class="row todo-row"><span class="ic ic-st-check">${icon('listcheck')}</span><div class="name">
        <div class="wrap"><b>${cats.length} transaction${cats.length === 1 ? ' has' : 's have'} a category name that's slightly off</b></div>
        <div class="muted small wrap">An extra space or capital letter, so Tiller leaves ${cats.length === 1 ? 'it' : 'them'} out of budgets</div></div>
        <button class="btn-mini" id="cat-fix"${state.fixing ? ' disabled' : ''}>${state.fixing ? 'Fixing…' : 'Fix'}</button></div>`);
    }
    if (!rows.length) return `<div class="card todo-clear"><span class="ic ic-st-ok">${icon('check')}</span><div><b>Nothing needs you right now</b>
      <div class="muted small">New duplicates, rule suggestions and bank problems show up here.</div></div></div>`;
    return `<div class="card todo-card">${rows.join('')}</div>` +
      (rows.some((r) => r.includes('data-rule')) ? `<div class="footnote">Approving a rule adds it to your AutoCat tab and categorizes matching transactions that have no category.</div>` : '');
  }

  // Reloads after a change, then shows what went wrong: a successful load clears the banner.
  async function reloadThen(failed, soWhat, fallback) {
    await loadData({ quiet: true });
    if (!failed) return;
    if (failed instanceof AuthError) showBanner(`Your sign-in expired, ${soWhat}.`, 'Sign in', () => startSignIn(false));
    else showBanner(failed.message || fallback);
  }

  async function fixCategoryNames() {
    if (state.fixing) return;
    const items = categoryIssues().fixable;
    if (!items.length) return;
    if (!window.confirm(`Change ${items.length} transaction${items.length === 1 ? '' : 's'} to the exact category name${items.length === 1 ? '' : 's'} from your Categories tab?`)) return;
    state.fixing = true;
    renderConnections();
    let failed = null;
    try {
      const n = await source.fixCategories(items.map(({ t, to }) => ({ id: t.id, row: t.row, from: t.category, to })));
      toast(`Fixed ${n} transaction${n === 1 ? '' : 's'}`, 3000);
    } catch (e) {
      failed = e;
    }
    state.fixing = false;
    await reloadThen(failed, 'so nothing was changed', "Couldn't fix the category names.");
  }

  // Everything on the To do screen that needs a decision: banks that need a fix, cards that stopped
  // sending transactions, duplicates, suggested AutoCat rules and category names to fix. The tab shows how many.
  // ---------- Fix accounts ----------
  // One card with every bank that needs you today and one button into Tiller. Tapping it
  // starts a "fix trip": when you come back to the app it reloads at once (not only after
  // STALE_MS) and shows which banks are updating again. Kept in sessionStorage for 3 hours.
  const TRIP_KEY = 'pf_fix_trip';
  const TRIP_MS = 3 * 3600000;
  function fixTrip() {
    try {
      const t = JSON.parse(sessionStorage.getItem(TRIP_KEY) || 'null');
      return t && Date.now() - t.at < TRIP_MS ? t : null;
    } catch (_) { return null; }
  }
  function startFixTrip(names) {
    if (!names.length) return;
    try { sessionStorage.setItem(TRIP_KEY, JSON.stringify({ at: Date.now(), banks: names, checked: 0 })); } catch (_) { /* private mode */ }
  }
  const endFixTrip = () => { try { sessionStorage.removeItem(TRIP_KEY); } catch (_) { /* ignore */ } };
  // The banks from the trip that are updating again, and those still waiting.
  function tripProgress(groups) {
    const t = fixTrip();
    if (!t) return null;
    const now = new Map(groups.map((g) => [g.name, g.status]));
    const fixed = t.banks.filter((n) => (now.get(n) || 'ok') === 'ok');
    return { fixed, waiting: t.banks.filter((n) => !fixed.includes(n)) };
  }
  // Called when the app comes back to the screen: true if a fix trip wants a reload now.
  function tripWantsReload() {
    const t = fixTrip();
    if (!t || Date.now() - (t.checked || 0) < 20000) return false;
    t.checked = Date.now();
    try { sessionStorage.setItem(TRIP_KEY, JSON.stringify(t)); } catch (_) { /* ignore */ }
    return true;
  }
  function reportTrip() {
    const p = state.data && tripProgress(connectionGroups());
    if (!p) return;
    if (!p.waiting.length) {
      endFixTrip();
      toast(`${p.fixed.join(', ')} ${p.fixed.length === 1 ? 'is' : 'are'} updating again ✓`, 4000);
    } else {
      toast(`Still waiting on ${p.waiting.join(', ')}. New data can take a while to reach your sheet.`, 4000);
    }
  }

  function fixCardHtml(groups) {
    const need = groups.filter((g) => g.status !== 'ok');
    const trip = tripProgress(groups);
    if (!need.length && !(trip && trip.fixed.length)) return '';
    let h = secLabel('plug', need.length ? 'Fix accounts' : 'Fixed today') + '<div class="card fix-card">';
    for (const g of need) {
      const stopped = g.status === 'fix';
      const late = g.accts.filter((a) => a.status !== 'ok');
      const which = late.length === g.accts.length ? `${g.accts.length} account${g.accts.length === 1 ? '' : 's'}`
        : late.map((a) => esc(a.name.trim())).join(', ');
      const often = g.outages >= 3 ? `<div class="small warn-text wrap">Broke ${g.outages} times in the last 60 days</div>` : '';
      h += `<button class="row conn-bank fix-row" data-bank="${esc(g.name)}"><span class="ic ic-st-${g.status}">${icon('plug')}</span><div class="name">
        <div><b>${esc(g.name)}</b></div>
        <div class="muted small wrap">${stopped ? 'Stopped updating' : 'A day late'} · ${which} · last update ${agoDays(g.days)}${g.gap ? ` (${rhythmWord(g.gap)})` : ''}</div>${often}</div>
        <span class="tag ${g.status}">${stopped ? 'Fix' : 'Refresh'}</span></button>`;
    }
    if (trip) for (const n of trip.fixed) {
      h += `<div class="row fix-done"><span class="ic ic-st-ok">${icon('check')}</span><div class="name"><div>${esc(n)}</div>
        <div class="muted small">Updating again</div></div></div>`;
    }
    if (need.length) {
      const names = need.map((g) => g.name);
      const tip = need.some((g) => g.status === 'fix')
        ? 'In Tiller, tap <b>Fix</b> next to each bank and sign in again. <b>Refresh</b> is enough for the ones a day late.'
        : 'In Tiller, tap <b>Refresh Accounts</b> at the top.';
      h += `<div class="fix-foot"><a class="btn-primary btn-block btn-link" id="fix-open" data-banks="${esc(JSON.stringify(names))}" href="${TILLER_CONSOLE}" target="_blank" rel="noopener noreferrer">Open Tiller to fix ${need.length === 1 ? esc(need[0].name) : need.length + ' banks'}</a>
        <div class="muted small wrap">${tip} When you come back here the app checks again.</div>
        ${trip && trip.waiting.length ? `<div class="muted small wrap">Waiting on ${esc(trip.waiting.join(', '))}. Pull down to check again.</div>` : ''}</div>`;
    }
    return h + '</div>';
  }

  function todoCount() {
    const dups = duplicates();
    return connectionGroups().filter((g) => g.status !== 'ok').length + recentAlerts().filter(isStuckAlert).length +
      (dups.safe.length ? 1 : 0) + dups.review.length + (state.data.rules || []).length +
      (categoryIssues().fixable.length ? 1 : 0);
  }

  function updateConnectionsBadge() {
    const btn = document.querySelector('.tabbar button[data-tab="connections"]');
    if (!btn || !state.data) return;
    const n = todoCount();
    let b = btn.querySelector('.count-badge');
    if (!n) { if (b) b.remove(); btn.removeAttribute('aria-label'); return; }
    if (!b) { b = document.createElement('span'); b.className = 'count-badge'; btn.appendChild(b); }
    b.textContent = n > 9 ? '9+' : String(n);
    btn.setAttribute('aria-label', `To do, ${n} item${n === 1 ? '' : 's'}`);
  }

  function renderConnections() {
    updateBack();
    if (state.connBank) { renderBankDetail(state.connBank); return; }
    const groups = connectionGroups();
    const fix = groups.filter((g) => g.status === 'fix');
    const check = groups.filter((g) => g.status === 'check');
    const ok = groups.filter((g) => g.status === 'ok');
    const manual = state.data.accounts.filter((a) => !a.hidden && isManual(a));
    const dups = duplicates();
    const stuck = recentAlerts().filter(isStuckAlert).length;

    const banks = [];
    if (fix.length) banks.push(`<span class="sdot fix"></span>${fix.length} bank${fix.length === 1 ? ' needs' : 's need'} a fix`);
    if (stuck) banks.push(`<span class="sdot fix"></span>${stuck} account${stuck === 1 ? '' : 's'} not sending transactions`);
    if (check.length) banks.push(`<span class="sdot check"></span>${check.length} running late`);
    let html = `<div class="hero photo photo-connections"><div class="label">To do</div>
      <div class="small hero-banks">${banks.length ? banks.join(' &nbsp;') : '<span class="sdot ok"></span>All banks updating'}</div></div>
      ${fixCardHtml(groups)}
      <div class="card conn-card">${lastFilledHtml()}
      <a class="btn-soft btn-block btn-link conn-console" href="${TILLER_CONSOLE}" target="_blank" rel="noopener noreferrer">Open Tiller Console</a></div>`;

    html += todoHtml(dups);
    html += alertsHtml();

    const STATUS_WORD = { ok: 'Updating normally', check: 'Check soon', fix: 'Needs a fix' };
    const section = (title, list) => {
      if (!list.length) return '';
      let h = (title ? secLabel('plug', title) : '') + `<div class="card">`;
      for (const g of list) {
        h += `<button class="row conn-bank" data-bank="${esc(g.name)}"><span class="ic ic-st-${g.status}">${icon('plug')}</span><div class="name"><div>${esc(g.name)}</div>
          <div class="muted small">${STATUS_WORD[g.status]}${g.gap ? ` (${rhythmWord(g.gap)})` : ''} · ${g.accts.length} account${g.accts.length === 1 ? '' : 's'} · ${agoDays(g.days)}</div></div>
          <span class="chev">›</span></button>`;
      }
      return h + '</div>';
    };
    if (ok.length) {
      html += secLabel('plug', 'Healthy') + `<div class="card"><button class="row" id="toggle-healthy"><span class="ic ic-st-ok">${icon('plug')}</span><div class="name">
        <div>${ok.length} bank${ok.length === 1 ? '' : 's'} updating normally</div>
        <div class="muted small wrap">${esc(ok.map((g) => g.name).join(', '))}</div></div>
        <span class="chev${state.showHealthy ? ' open' : ''}">›</span></button></div>`;
      if (state.showHealthy) html += section('', ok);
    }
    if (manual.length) {
      html += secLabel('pencil', 'Manual entries') + `<div class="card">`;
      for (const a of manual) {
        const days = daysSince(a.updated);
        html += `<button class="row manual-row" data-manual="${esc(a.id)}">${acctIcon(a)}<div class="name"><div>${esc(manualName(a))}</div>
          <div class="muted small">Updated ${days === null ? 'never' : agoDays(days)}</div></div>
          <div class="amt">${fmt0(Math.abs(a.balance))}</div><span class="upd">Update</span></button>`;
      }
      html += `</div>`;
    }
    html += lockHtml();
    html += `<div class="footnote legend"><span><i class="sdot ok"></i>On its usual schedule</span><span><i class="sdot check"></i>A day late</span><span><i class="sdot fix"></i>Stopped updating</span></div>
      <div class="footnote">Each bank is judged by how often it usually updates, learned from Balance History.</div>`;
    $('view-connections').innerHTML = html;
    bindAlertSwipes();
  }

  const serialToText = (v) => new Date(Math.round((v - 25569) * 86400000))
    .toLocaleString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  // Alerts from the last 7 days, from the sheet's automation script.
  // "Stopped updating" and sheet-filling alerts are left out: the live status at the top of this
  // screen already shows them, and clears as soon as they're fixed. A quiet account (`quiet:` key)
  // is kept and listed first: its balance still updates, so the live status calls its bank healthy.
  const LIVE_TYPES = new Set(['connection', 'fill']);
  const DISMISSED_KEY = 'pf_dismissed_alerts';
  const alertKey = (a) => `${a.when}|${a.title}`;
  function dismissedAlerts() {
    try { return new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]')); } catch (_) { return new Set(); }
  }
  function dismissAlert(key) {
    const keep = new Set((state.data.alerts || []).map(alertKey));   // forget alerts that have aged out
    const set = new Set([...dismissedAlerts()].filter((k) => keep.has(k)));
    set.add(key);
    try { localStorage.setItem(DISMISSED_KEY, JSON.stringify([...set])); } catch (_) { /* ignore */ }
  }

  // An alert that has sorted itself out: a "hasn't posted yet" bill that has since posted, or a
  // quiet account that has new transactions again.
  function alertResolved(a) {
    const k = a.key || '';
    let m = /^late:(.+):(\d{4}-\d{2})$/.exec(k);
    if (m) return state.data.txns.some((t) => t.date >= `${m[2]}-01` && t.amount < 0 && merchant(t.desc) === m[1]);
    m = /^quiet:([^:]+):(\d{4}-\d{2}-\d{2})$/.exec(k);
    if (m) return state.data.txns.some((t) => (t.number === maskNumber(m[1]) || t.account.trim() === m[1]) && t.date > m[2]);
    return false;
  }

  const isStuckAlert = (a) => /^quiet:/.test(a.key || '');

  function recentAlerts() {
    const hidden = dismissedAlerts();
    const seen = new Set();
    // Quiet-account alerts repeat every 7 days; the extra day covers the gap until the repeat.
    return (state.data.alerts || [])
      .filter((a) => sheetSerialNow() - a.when <= (isStuckAlert(a) ? 8 : 7) && (isStuckAlert(a) || !LIVE_TYPES.has(a.type)))
      .filter((a) => {                                   // the same alert repeated: keep only the newest
        const id = a.key || a.title;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .filter((a) => !hidden.has(alertKey(a)) && !alertResolved(a));   // after merging, so dismissing one never brings back an older copy
  }

  function alertsHtml() {
    const all = recentAlerts();
    const stuck = all.filter(isStuckAlert);
    const recent = stuck.concat(all.filter((a) => !isStuckAlert(a))).slice(0, Math.max(6, stuck.length));
    if (!recent.length) return '';
    let h = secLabel('bell', 'Recent alerts', '<span class="hint-sm">Swipe left to dismiss</span>') + `<div class="card">`;
    for (const a of recent) {
      h += `<div class="row alert-row" data-alert="${esc(alertKey(a))}">${alertIcon(isStuckAlert(a) ? 'stuck' : a.type)}<div class="name"><div class="wrap"><b>${esc(a.title)}</b></div>
        <div class="muted small wrap">${esc(a.message).replace(/\n/g, '<br>')}</div>
        <div class="muted small">${serialToText(a.when)}</div></div>
        <button class="alert-x" aria-label="Dismiss alert">×</button></div>`;
    }
    return h + '</div>';
  }

  function removeAlertRow(row) {
    dismissAlert(row.dataset.alert);
    row.style.transition = 'transform 0.2s, opacity 0.2s';
    row.style.transform = 'translateX(-100%)';
    row.style.opacity = '0';
    setTimeout(() => { renderConnections(); updateConnectionsBadge(); }, 200);
  }

  // Transactions list: swipe a row left to pick its category, or right to mark it reviewed
  // (only for rows waiting in the review queue). The row is wrapped while it moves so a
  // colored hint shows underneath.
  function bindTxSwipes() {
    const list = $('tx-list');
    let row = null, wrap = null, x0 = 0, y0 = 0, dx = 0, mode = null, canReview = false;
    const reset = () => {
      if (!row) return;
      const r = row, w = wrap;
      r.style.transition = 'transform 0.2s';
      r.style.transform = '';
      setTimeout(() => { if (w && w.parentNode) { w.replaceWith(r); r.style.transition = ''; } }, 200);
      row = wrap = null;
    };
    list.addEventListener('touchstart', (e) => {
      const r = e.target.closest('.tx');
      if (!row) { mode = null; dx = 0; }   // a new touch: the last swipe no longer blocks taps
      if (!r || row) return;
      row = r; x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; mode = null;
      const t = state.data.txns[Number(r.dataset.idx)];
      canReview = !!(t && state.data.hasReviewed && ((!t.category && !t.reviewed) || t.ask));
    }, { passive: true });
    list.addEventListener('touchmove', (e) => {
      if (!row) return;
      const mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0;
      if (!mode) {
        if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
        mode = Math.abs(mx) > Math.abs(my) ? 'swipe' : 'scroll';
        if (mode === 'scroll') { row = null; return; }
        wrap = document.createElement('div');
        wrap.className = 'tx-swipe';
        wrap.innerHTML = `<div class="sw-hint sw-review">✓ Reviewed</div><div class="sw-hint sw-cat">Category</div>`;
        row.replaceWith(wrap);
        wrap.appendChild(row);
        row.style.transition = 'none';
      }
      dx = Math.max(-140, Math.min(canReview ? 140 : 0, mx));
      wrap.classList.toggle('left', dx < 0);
      wrap.classList.toggle('ready', Math.abs(dx) > 80);
      row.style.transform = `translateX(${dx}px)`;
    }, { passive: true });
    const end = () => {
      if (!row || mode !== 'swipe') { row = null; return; }
      const t = state.data.txns[Number(row.dataset.idx)];
      const d = dx;
      reset();
      if (d < -80 && t) openSheet(t);
      else if (d > 80 && t && canReview) markReviewed(t);
    };
    list.addEventListener('touchend', end);
    list.addEventListener('touchcancel', () => reset());
    // A swipe shouldn't also count as a tap.
    list.addEventListener('click', (e) => { if (mode === 'swipe' && Math.abs(dx) > 8) { e.stopPropagation(); mode = null; } }, true);
  }

  // Swipe-right on a transaction: same as "No category needed" in the review queue.
  async function markReviewed(t) {
    t = currentTx(t);
    const fields = { Reviewed: localKey(new Date()) };
    if (t.ask) fields.Ask = '';
    try {
      await source.setFields(t, fields);
      t.reviewed = true;
      t.ask = false;
      toast('Marked reviewed');
      renderTx();
    } catch (e) {
      toast(e instanceof AuthError ? 'Your sign-in expired, so that wasn’t saved.' : (e.message || "Couldn't save."), 4000);
    }
  }

  // Swipe an alert left to dismiss it.
  function bindAlertSwipes() {
    document.querySelectorAll('#view-connections .alert-row').forEach((row) => {
      let x0 = null, y0 = 0, dx = 0;
      row.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; row.style.transition = 'none'; }, { passive: true });
      row.addEventListener('touchmove', (e) => {
        if (x0 === null) return;
        const mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0;
        if (Math.abs(my) > Math.abs(mx)) { dx = 0; row.style.transform = ''; return; }   // scrolling, not swiping
        dx = Math.min(0, mx);
        row.style.transform = `translateX(${dx}px)`;
      }, { passive: true });
      row.addEventListener('touchend', () => {
        x0 = null;
        if (dx < -80) { removeAlertRow(row); return; }
        row.style.transition = 'transform 0.2s';
        row.style.transform = '';
      });
    });
  }

  async function ruleAction(i, act) {
    const rule = (state.data.rules || [])[i];
    if (!rule || state.ruleBusy != null) return;
    state.ruleBusy = i;
    renderConnections();
    let failed = null;
    try {
      if (act === 'approve') {
        const n = await source.approveRule(rule, state.data.txns);
        toast(`Rule added${n ? ` · ${n} transaction${n === 1 ? '' : 's'} categorized` : ''}`, 3000);
      } else {
        await source.dismissRule(rule);
        toast('Suggestion dismissed');
      }
    } catch (e) {
      failed = e;
    }
    state.ruleBusy = null;
    await reloadThen(failed, 'so the rule may not have been saved', "Couldn't update the rule.");
  }

  function renderBankDetail(name) {
    const g = connectionGroups().find((x) => x.name === name);
    if (!g) { state.connBank = null; state.back.connections = []; renderConnections(); return; }
    let html = `<div class="hero photo photo-connections conn-summary"><div class="big-sm">${esc(g.name)}</div>
      <div class="small">${STATUS_TAG[g.status]} <span class="muted">last update ${agoDays(g.days)}${g.gap ? ` · ${rhythmWord(g.gap)}` : ''}</span></div></div>
      <div class="section-label">Accounts</div><div class="card">`;
    for (const a of g.accts.sort((x, y) => (y.days ?? 9999) - (x.days ?? 9999))) {
      html += `<div class="row"><span class="sdot ${a.status}"></span><div class="name"><div>${esc(a.name)}</div><div class="muted small">${esc(a.number)}</div></div>
        <div class="muted small">${agoDays(a.days)}</div></div>`;
    }
    html += '</div>';
    if (g.outages >= 3) {
      html += `<div class="section-label">Breaks often</div><div class="card"><div class="row"><div class="name">
        <div class="wrap">${esc(g.name)} stopped updating ${g.outages} times in the last 60 days.</div>
        <div class="muted small wrap">If it keeps asking you to sign in, try linking it again through the other data service in Tiller (Plaid or Yodlee, whichever it isn't on now). Move one bank at a time, then hide the old accounts on the Accounts tab.</div></div></div></div>`;
    }
    if (g.status === 'ok') {
      html += `<div class="footnote">This connection is updating normally.</div>`;
    } else {
      html += `<div class="section-label">How to fix</div><div class="card steps">
        <div class="step"><span class="num">1</span><span>Tap <b>Open Tiller Console</b> below.</span></div>
        <div class="step"><span class="num">2</span><span>Go to <b>Accounts</b> and find ${esc(g.name)}.</span></div>
        <div class="step"><span class="num">3</span><span>${g.status === 'check'
          ? 'Tap <b>Refresh</b> next to it, or <b>Refresh Accounts</b> at the top.'
          : 'Tap the orange <b>Fix</b> button, or the gear then <b>Edit credentials</b>, and sign in to your bank again.'}</span></div>
        <div class="step"><span class="num">4</span><span>Come back here. The app checks again right away; new data can take a while to reach your sheet, so pull down to check later too.</span></div></div>
        <a class="btn-primary btn-link" data-banks="${esc(JSON.stringify([g.name]))}" href="${TILLER_CONSOLE}" target="_blank" rel="noopener noreferrer">Open Tiller Console</a>`;
    }
    $('view-connections').innerHTML = html;
  }

  async function deleteDuplicates() {
    if (state.deleting) return;
    const dups = duplicates().safe;
    const n = dups.reduce((s, g) => s + g.remove.length, 0);
    if (!n) return;
    const ok = window.confirm(`Delete ${n} duplicate transaction${n === 1 ? '' : 's'}?\n\nOne copy of each is kept, and the deleted rows are saved to the “${LOG_TAB}” tab.`);
    if (!ok) return;
    state.deleting = true;
    renderConnections();
    let failed = null;
    try {
      const removed = await source.deleteDuplicates(dups.map((g) => g.id));
      toast(`Deleted ${removed} duplicate${removed === 1 ? '' : 's'}`, 3000);
    } catch (e) {
      failed = e;
    }
    state.deleting = false;
    await reloadThen(failed, 'so the duplicates may not have been deleted', "Couldn't delete the duplicates.");
  }

  // ---------- Pull to refresh ----------
  // Pull down from the top of any screen to reload from the sheet.
  function bindPullToRefresh() {
    const ptr = $('ptr');
    let y0 = null, dy = 0;
    const blocked = () => $('app').hidden || !$('sheet').hidden || !$('review').hidden || !$('lock').hidden ||
      !$('split-sheet').hidden || !$('goal-sheet').hidden || !$('trip-sheet').hidden || !$('event-sheet').hidden || !$('manual-sheet').hidden || !$('vendor-sheet').hidden || !$('budget-sheet').hidden;
    document.addEventListener('touchstart', (e) => {
      if (window.scrollY > 0 || blocked() || state.loading) { y0 = null; return; }
      y0 = e.touches[0].clientY; dy = 0;
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (y0 === null) return;
      dy = Math.max(0, e.touches[0].clientY - y0);
      if (!dy) return;
      const h = Math.min(dy * 0.5, 70);
      ptr.style.height = h + 'px';
      ptr.classList.toggle('ready', h >= 55);
    }, { passive: true });
    document.addEventListener('touchend', () => {
      if (y0 === null) return;
      const go = ptr.classList.contains('ready');
      y0 = null;
      ptr.style.height = '0';
      ptr.classList.remove('ready');
      if (go) loadData({ quiet: true });
    });
  }

  // ---------- Review queue ----------
  // Uncategorized transactions that nobody has reviewed yet, newest first. Saving sets the
  // category (and note) and stamps the Reviewed column, so both phones share one queue.

  const reviewQueue = () => state.data.txns.filter((t) => (!t.category && !t.reviewed) || t.ask)
    .sort((a, b) => (b.ask ? 1 : 0) - (a.ask ? 1 : 0) || b.date.localeCompare(a.date) || a.row - b.row);

  const merchant = (d) => window.Insights.merchantKey(d);   // the automation's alert keys use the same rule

  // Likely categories: what this merchant was categorized as before, then your most used ones.
  function suggestCategories(t) {
    const valid = new Set(state.data.categories.filter((c) => !c.hidden).map((c) => c.name));
    const count = (list) => {
      const m = new Map();
      list.forEach((x) => { if (x.category && valid.has(x.category)) m.set(x.category, (m.get(x.category) || 0) + 1); });
      return [...m].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
    };
    const k = merchant(t.desc);
    const fromMerchant = k ? count(state.data.txns.filter((x) => x !== t && merchant(x.desc) === k)) : [];
    const yearAgo = localKey(new Date(Date.now() - 365 * 86400000));
    const popular = count(state.data.txns.filter((x) => x.date >= yearAgo));
    const chips = [...new Set([...fromMerchant, ...popular])].slice(0, 4);
    return { chips, best: fromMerchant[0] || '' };
  }

  function openReview() {
    const list = reviewQueue();
    state.review = { list, i: 0, chosen: null, note: null, saving: false };   // note: what's typed, kept while the card redraws
    if (list.length) state.review.chosen = list[0].category || suggestCategories(list[0]).best || null;
    $('review').hidden = false;
    document.body.classList.add('no-scroll');
    renderReview();
  }

  function closeReview() {
    state.review = null;
    $('review').hidden = true;
    document.body.classList.remove('no-scroll');
    render();
  }

  function renderReview() {
    const r = state.review;
    if (!r) return;
    const t = r.list[r.i];
    const done = r.list.length ? r.i / r.list.length : 1;
    const RC = 2 * Math.PI * 15.915;
    let html = `<div class="review-top"><button class="text-btn" id="rv-done">‹ Done</button><b>Review</b>
      <span class="rv-ring" aria-label="${Math.round(done * 100)}% done"><svg viewBox="0 0 42 42"><circle class="ring-track" cx="21" cy="21" r="15.915"/>
      <circle class="ring-arc" cx="21" cy="21" r="15.915" stroke-dasharray="${(done * RC).toFixed(2)} ${RC.toFixed(2)}"/></svg>
      <span class="muted small">${t ? `${r.i + 1}/${r.list.length}` : ''}</span></span></div>`;
    if (!t) {
      html += `<div class="rv-empty"><div class="rv-check"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M7 12.5l3.2 3.2L17 9"/></svg></div>
        <div class="big-sm">All caught up</div>
        <div class="muted">Nothing is waiting for a category.</div>
        <button class="btn-primary" id="rv-finish">Done</button></div>`;
      $('review').innerHTML = html;
      return;
    }
    const { chips } = suggestCategories(t);
    if (r.chosen && !chips.includes(r.chosen)) chips.unshift(r.chosen);
    html += `<div class="card rv-card" id="rv-card">
      <div class="muted small">${esc(dayLabel(t.date))} · ${esc(t.account)}</div>
      <div class="rv-desc">${esc(t.desc)}</div>
      <div class="rv-amt ${t.amount > 0 ? 'pos' : ''}">${t.amount > 0 ? '+' : ''}${fmt(t.amount)}</div>
      ${t.ask ? `<div class="ask-box"><b>Question</b><div>${esc(t.note || 'No question written yet.')}</div></div>` : ''}
      <div class="section-label">Category</div>
      <div class="chips">${chips.map((c) => `<button class="chip ${c === r.chosen ? 'on' : ''}" data-chip="${esc(c)}">${esc(c.trim())}</button>`).join('')}
        <button class="chip more" id="rv-more">More…</button></div>
      ${state.data.hasNote ? `<div class="section-label">Note</div><textarea id="rv-note" rows="2" placeholder="Add a note (optional)">${esc(r.note ?? t.note ?? '')}</textarea>` : ''}
    </div>
    <div class="rv-btns"><button class="btn-soft" id="rv-skip">Skip</button>
      <button class="btn-primary" id="rv-save"${r.chosen && !r.saving ? '' : ' disabled'}>${r.saving ? 'Saving…' : t.ask ? 'Answered ✓' : 'Save ✓'}</button></div>
    <div class="footnote">Swipe right to save · left to skip${t.ask && t.category ? '' : '<br><button class="text-btn small" id="rv-none">Mark reviewed without a category</button>'}</div>`;
    $('review').innerHTML = html;
    bindSwipe($('rv-card'));
  }

  function reviewNext() {
    const r = state.review;
    r.i++;
    r.note = null;
    const nxt = r.list[r.i];
    r.chosen = nxt ? nxt.category || suggestCategories(nxt).best || null : null;
    renderReview();
  }

  function reviewPick(t, name) {
    if (!state.review) return;
    state.review.chosen = name;
    renderReview();
  }

  async function reviewSave(withCategory) {
    const r = state.review;
    let t = r && r.list[r.i];
    if (!t || r.saving || (withCategory && !r.chosen)) return;
    t = r.list[r.i] = currentTx(t);
    const chosen = r.chosen;
    const note = state.data.hasNote ? (r.note ?? t.note ?? '').trim() : t.note;
    const fields = {};
    if (withCategory && chosen !== t.category) fields.Category = chosen;
    if (t.ask) fields.Ask = '';
    if (state.data.hasReviewed) fields.Reviewed = localKey(new Date());
    if (state.data.hasNote && note !== (t.note || '')) fields.Note = note;
    r.saving = true;
    renderReview();
    try {
      await source.setFields(t, fields);
      if (withCategory) t.category = chosen;
      t.ask = false;
      if ('Note' in fields) t.note = note;
      t.reviewed = true;
      dataChanged();
      r.saving = false;
      if (state.review === r) reviewNext(); else render();   // closed with Done while saving
    } catch (e) {
      r.saving = false;
      if (state.review === r) renderReview();
      toast(e instanceof AuthError ? 'Your sign-in expired, so that wasn’t saved.' : (e.message || "Couldn't save."), 4000);
    }
  }

  // Swipe the card: right saves, left skips.
  function bindSwipe(el) {
    if (!el) return;
    let x0 = null, dx = 0;
    el.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; dx = 0; el.style.transition = 'none'; }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      if (x0 === null) return;
      dx = e.touches[0].clientX - x0;
      el.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`;
    }, { passive: true });
    el.addEventListener('touchend', () => {
      el.style.transition = 'transform 0.2s';
      el.style.transform = '';
      if (!state.review) return;
      if (dx > 90 && state.review.chosen) reviewSave(true);
      else if (dx < -90 && !state.review.saving) reviewNext();
      x0 = null;
    });
  }

  // ---------- Face ID lock ----------
  // A passkey on this phone (Face ID, or the phone passcode as backup) must be used to open
  // the app after 5 minutes away. It's a lock on this device; Google sign-in still protects the data.

  const LOCK_KEY = 'pf_lock_cred';
  const ACTIVE_KEY = 'pf_last_active';
  const LOCK_AFTER_MS = 5 * 60 * 1000;
  const lockSupported = () => !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext);
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* ignore */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch (_) { /* ignore */ } },
  };
  const lockEnabled = () => !!store.get(LOCK_KEY);
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
  const markActive = () => store.set(ACTIVE_KEY, String(Date.now()));

  function showLock() {
    $('lock').hidden = false;
    $('lock-error').hidden = true;
    document.body.classList.add('locked');
  }

  async function unlock() {
    try {
      await navigator.credentials.get({ publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId: location.hostname,
        allowCredentials: [{ type: 'public-key', id: unb64(store.get(LOCK_KEY)), transports: ['internal'] }],
        userVerification: 'required', timeout: 60000,
      } });
      $('lock').hidden = true;
      document.body.classList.remove('locked');
      markActive();
    } catch (e) {
      $('lock-error').textContent = "Face ID didn't unlock the app. Tap to try again.";
      $('lock-error').hidden = false;
    }
  }

  async function enableLock() {
    try {
      const cred = await navigator.credentials.create({ publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: 'Porter Finances', id: location.hostname },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'Porter Finances lock', displayName: 'Porter Finances' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
        timeout: 60000,
      } });
      store.set(LOCK_KEY, b64(cred.rawId));
      markActive();
      toast('Face ID lock is on', 2500);
    } catch (e) {
      toast("Face ID lock wasn't turned on.", 3000);
    }
    render();
  }

  function disableLock() {
    store.del(LOCK_KEY);
    toast('Face ID lock is off', 2500);
    render();
  }

  function lockHtml() {
    if (!lockSupported()) return '';
    const on = lockEnabled();
    return secLabel('faceid', 'This phone') + `<div class="card"><div class="row"><div class="name">
      <div>Face ID lock</div><div class="muted small wrap">${on ? 'On · asks after 5 minutes away' : 'Off'}</div></div>
      <button class="btn-mini${on ? ' ghost' : ''}" id="${on ? 'lock-off' : 'lock-on'}">${on ? 'Turn off' : 'Turn on'}</button></div></div>`;
  }

  // ---------- Recategorize sheet ----------

  function openSheet(t, picking) {
    state.editing = t;
    state.picking = !!picking;          // choosing a category for the review queue, not saving it
    const noteBox = $('tx-note');
    noteBox.hidden = picking || !state.data.hasNote;
    noteBox.value = t.note || '';
    state.pendingAsk = !!t.ask;
    renderExtras(t);
    $('sheet-title').textContent = t.desc;
    $('sheet-sub').textContent = `${fmt(t.amount)} · ${dayLabel(t.date)} · ${t.account}`;
    $('cat-search').value = '';
    renderCats();
    $('sheet-backdrop').hidden = false;
    $('sheet').hidden = false;
  }

  // Ask flag in the transaction panel. Like the note, it is only saved with the ✓ button
  // (or by choosing a category); Cancel throws both away.
  function renderExtras(t) {
    const canSplit = !!(t.id && t.amount && source.splitTransaction);
    const show = !state.picking && (state.data.hasAsk || canSplit || !!(state.data.trips || []).length);
    $('tx-extras').hidden = !show;
    if (show) {
      $('ask-row').hidden = !state.data.hasAsk;
      $('ask-toggle').textContent = state.pendingAsk ? 'Asked ✓' : 'Ask';
      $('ask-toggle').classList.toggle('on', state.pendingAsk);
      $('split-row').hidden = !canSplit;
      const trips = (state.data.trips || []).slice().sort((a, b) => b.start.localeCompare(a.start));
      $('trip-row').hidden = !trips.length || !t.id;
      if (trips.length && t.id) {
        const cur = tripFor(t);
        $('trip-pick').innerHTML = `<option value="">None</option>${trips.map((x) => `<option value="${x.row}"${x === cur ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}`;
      }
    }
    updateSheetSave();
  }

  // ---------- Split a transaction into two categories (the same way Tiller does) ----------

  function catOptionsHtml(selected) {
    const typeRank = (c) => (/expense/i.test(c.type) ? 0 : /income/i.test(c.type) ? 1 : 2);
    const cats = state.data.categories.filter((c) => !c.hidden || c.name === selected)
      .sort((a, b) => typeRank(a) - typeRank(b) || byGroup(a.group, b.group) || byName(a, b));
    let html = `<option value=""${selected ? '' : ' selected'}>Choose a category</option>`, group = null;
    for (const c of cats) {
      if (c.group !== group) { if (group !== null) html += '</optgroup>'; group = c.group; html += `<optgroup label="${esc(group.trim())}">`; }
      html += `<option value="${esc(c.name)}"${c.name === selected ? ' selected' : ''}>${esc(c.name.trim())}</option>`;
    }
    return html + (group !== null ? '</optgroup>' : '');
  }

  function openSplit(t) {
    const pending = panelChanges(t);   // a typed note or Ask is saved first, not lost
    closeSheet();
    if (Object.keys(pending).length) savePanel(t, pending);
    state.splitting = t;
    $('split-title').textContent = t.desc;
    $('split-total').textContent = `${fmt(t.amount)} · ${dayLabel(t.date)} · ${t.account.trim()}`;
    $('split-amt1').value = '';
    $('split-cat1').innerHTML = catOptionsHtml(t.category);
    $('split-cat2').innerHTML = catOptionsHtml('');
    $('split-error').hidden = true;
    $('split-save').disabled = false;
    $('split-save').textContent = 'Split';
    updateSplit();
    $('split-backdrop').hidden = false;
    $('split-sheet').hidden = false;
    $('split-amt1').focus();
  }

  // ---------- Manual account values ----------

  // Long names drop a trailing "Value" ("Primary Real Estate Value" -> "Primary Real Estate").
  const manualName = (a) => { const n = a.name.trim(); return n.length > 18 ? n.replace(/\s+value$/i, '') : n; };

  function openManual(id) {
    const a = state.data.accounts.find((x) => x.id === id);
    if (!a) return;
    state.manualEditing = a;
    const days = daysSince(a.updated);
    $('manual-title').textContent = manualName(a);
    $('manual-sub').textContent = `Now ${fmt0(Math.abs(a.balance))} · updated ${days === null ? 'never' : agoDays(days)}`;
    // Starts with the current value: change it, or save it as-is to confirm it's still right.
    $('manual-value').value = Math.round(Math.abs(a.balance)).toLocaleString('en-US');
    $('manual-value').placeholder = 'New value';
    $('manual-error').hidden = true;
    $('manual-save').disabled = false;
    $('manual-save').textContent = 'Save value';
    $('manual-backdrop').hidden = false;
    $('manual-sheet').hidden = false;
    $('manual-value').focus();
    $('manual-value').select();
  }

  function closeManual() {
    state.manualEditing = null;
    $('manual-backdrop').hidden = true;
    $('manual-sheet').hidden = true;
  }

  async function submitManual() {
    const a = state.manualEditing;
    if (!a) return;
    const raw = String($('manual-value').value).replace(/[$,\s]/g, '');
    const value = Number(raw);
    if (!raw || !isFinite(value) || value < 0) {
      $('manual-error').textContent = 'Enter the new value, like 850000.';
      $('manual-error').hidden = false;
      return;
    }
    $('manual-save').disabled = true;
    $('manual-save').textContent = 'Saving…';
    $('manual-error').hidden = true;
    try {
      await source.updateManualBalance(a, value);
      closeManual();
      toast(`${manualName(a)} updated to ${fmt0(value)}`, 3000);
      await loadData({ quiet: true });
    } catch (e) {
      $('manual-save').disabled = false;
      $('manual-save').textContent = 'Save value';
      $('manual-error').textContent = e instanceof AuthError ? 'Your sign-in expired, so nothing was saved. Close this and sign in again.'
        : (e.message || "Couldn't save the value.");
      $('manual-error').hidden = false;
    }
  }

  function closeSplit() {
    state.splitting = null;
    $('split-backdrop').hidden = true;
    $('split-sheet').hidden = true;
  }

  // The second part is whatever is left of the total.
  function splitParts() {
    const t = state.splitting;
    const total = Math.round(Math.abs(t.amount) * 100);
    const a = Math.round(Number(String($('split-amt1').value).replace(/[$,\s]/g, '')) * 100);
    return { total, a, b: total - a, ok: a > 0 && a < total };
  }

  function updateSplit() {
    const { b, ok } = splitParts();
    $('split-amt2').textContent = ok ? fmt(b / 100) : '—';
  }

  async function submitSplit() {
    const t = state.splitting;
    if (!t) return;
    const { a, b, ok } = splitParts();
    const c1 = $('split-cat1').value, c2 = $('split-cat2').value;
    const err = !ok ? `Enter an amount between $0.01 and ${fmt(Math.abs(t.amount) - 0.01)} for the first part.`
      : !c1 || !c2 ? 'Choose a category for both parts.' : '';
    if (err) { $('split-error').textContent = err; $('split-error').hidden = false; return; }
    const sign = t.amount < 0 ? -1 : 1;
    $('split-save').disabled = true;
    $('split-save').textContent = 'Splitting…';
    $('split-error').hidden = true;
    try {
      await source.splitTransaction(t, [{ amount: sign * a / 100, category: c1 }, { amount: sign * b / 100, category: c2 }]);
      closeSplit();
      toast(`Split into ${c1.trim()} and ${c2.trim()}`, 3000);
      await loadData({ quiet: true });
    } catch (e) {
      // Keep the form open with what was entered, and say why.
      $('split-save').disabled = false;
      $('split-save').textContent = 'Split';
      $('split-error').textContent = e instanceof AuthError ? 'Your sign-in expired, so nothing was split. Close this and sign in again.'
        : (e.message || "Couldn't split the transaction.");
      $('split-error').hidden = false;
    }
  }

  function splitHalf() {
    const t = state.splitting;
    if (!t) return;
    $('split-amt1').value = (Math.floor(Math.round(Math.abs(t.amount) * 100) / 2) / 100).toFixed(2);
    updateSplit();
  }

  // A refresh while a panel is open swaps in new transactions; this finds the current copy of one.
  function currentTx(t) {
    const all = state.data.txns;
    if (all[t.idx] === t) return t;
    const same = t.id ? all.filter((x) => x.id === t.id) : all.filter((x) => x.row === t.row && x.desc === t.desc && x.amount === t.amount);
    return same.find((x) => x.row === t.row) || same[0] || t;
  }

  // What the panel would change on the sheet: { Note, Ask } entries that differ from now.
  function panelChanges(t) {
    const fields = {};
    if (state.picking || !t) return fields;
    const note = $('tx-note').value.trim();
    if (state.data.hasNote && note !== (t.note || '').trim()) fields.Note = note;
    if (state.data.hasAsk && state.pendingAsk !== !!t.ask) fields.Ask = state.pendingAsk ? 'Yes' : '';
    return fields;
  }

  function updateSheetSave() {
    $('sheet-save').hidden = !Object.keys(panelChanges(state.editing)).length;
  }

  function toggleAsk() {
    state.pendingAsk = !state.pendingAsk;
    renderExtras(state.editing);
    if (state.pendingAsk && !$('tx-note').value.trim()) $('tx-note').focus();
  }

  // Saves the panel's note and Ask changes, plus a category if one was chosen.
  async function savePanel(t, fields) {
    if (!Object.keys(fields).length) return;
    t = currentTx(t);
    const before = { note: t.note, ask: t.ask, category: t.category };
    if ('Note' in fields) t.note = fields.Note;
    if ('Ask' in fields) t.ask = !!fields.Ask;
    if ('Category' in fields) t.category = fields.Category;
    dataChanged();
    render();
    toast('Saving…', 0);
    try {
      await source.setFields(t, fields);
      toast('Category' in fields ? `Changed to ${fields.Category}` : 'Ask' in fields ? (t.ask ? 'Question saved' : 'Question removed') : (t.note ? 'Note saved' : 'Note removed'));
    } catch (e) {
      Object.assign(t, before);
      dataChanged();
      render();
      if (e instanceof AuthError) {
        toast('');
        showBanner('Your sign-in expired, so the change wasn’t saved.', 'Sign in', () => startSignIn(false));
      } else {
        toast(e.message || "Couldn't save the change.", 4000);
      }
    }
  }

  function closeSheet() {
    state.editing = null;
    state.picking = false;
    $('sheet-backdrop').hidden = true;
    $('sheet').hidden = true;
  }

  function renderCats() {
    const q = $('cat-search').value.trim().toLowerCase();
    const cur = state.editing?.category;
    const typeRank = (c) => (/expense/i.test(c.type) ? 0 : /income/i.test(c.type) ? 1 : 2);
    const cats = state.data.categories
      .filter((c) => (!c.hidden || c.name === cur) && (!q || c.name.toLowerCase().includes(q) || c.group.toLowerCase().includes(q)))
      .sort((a, b) => typeRank(a) - typeRank(b) || byGroup(a.group, b.group) || byName(a, b));
    let html = '';
    let group = null;
    for (const c of cats) {
      if (c.group !== group) {
        if (group !== null) html += '</div>';
        group = c.group;
        html += `<div class="cat-group">${esc(group)}</div><div class="cat-opts">`;
      }
      const isCur = c.name === cur;
      html += `<button class="cat-opt ${isCur ? 'current' : ''}" data-cat="${esc(c.name)}"><span>${esc(c.name)}</span><span>${isCur ? '✓' : ''}</span></button>`;
    }
    if (group !== null) html += '</div>';
    $('cat-list').innerHTML = html || emptyHtml('search', 'No matching categories');
  }

  function chooseCategory(name) {
    if (state.picking) { const t = state.editing; closeSheet(); reviewPick(t, name); return; }
    const t = state.editing;
    if (!t) return;
    const fields = panelChanges(t);
    if (name !== t.category) fields.Category = name;
    closeSheet();
    savePanel(t, fields);
  }

  function saveSheet() {
    const t = state.editing;
    if (!t) return;
    const fields = panelChanges(t);
    closeSheet();
    savePanel(t, fields);
  }

  // ---------- Small UI bits ----------

  let toastTimer;
  function toast(msg, ms = 2200) {
    clearTimeout(toastTimer);
    const el = $('toast');
    el.classList.remove('leaving');
    el.textContent = msg;
    el.hidden = !msg;
    if (msg && ms) {
      toastTimer = setTimeout(() => {
        el.classList.add('leaving');
        toastTimer = setTimeout(() => { el.hidden = true; el.classList.remove('leaving'); }, 220);
      }, ms);
    }
  }

  function showBanner(msg, label, action) {
    const b = $('banner');
    b.innerHTML = `<span>${esc(msg)}</span>`;
    if (label) {
      const btn = document.createElement('button');
      btn.textContent = label;
      btn.onclick = action;
      b.appendChild(btn);
    }
    b.hidden = false;
  }
  function hideBanner() { $('banner').hidden = true; }

  function showSheetSetup(error) {
    $('app').hidden = true;
    $('signin').hidden = true;
    $('sheet-setup').hidden = false;
    $('sheet-setup-error').hidden = !error;
    $('sheet-setup-error').textContent = error || '';
  }

  async function connectSheet() {
    const id = parseSheetId($('sheet-link').value);
    if (!id) { showSheetSetup('That doesn\u2019t look like a Google Sheets link. Copy it from Share \u2192 Copy link in Google Sheets.'); return; }
    try { localStorage.setItem(SHEET_KEY, id); } catch (_) { /* ignore */ }
    $('sheet-setup').hidden = true;
    showApp();
    const result = await loadData();
    if (result === 'auth') return;   // the sign-in screen is showing; keep the sheet link
    if (!state.data) {
      try { localStorage.removeItem(SHEET_KEY); } catch (_) { /* ignore */ }
      hideBanner();
      showSheetSetup("Couldn't open that sheet. Check the link, and that this Google account has access to it.");
    }
  }

  function showSignIn(error) {
    $('app').hidden = true;
    $('signin').hidden = false;
    $('signin-error').hidden = !error;
    $('signin-error').textContent = error || '';
    // A quiet status line, so a stuck automatic sign-in can be diagnosed from the phone.
    const last = localStorage.getItem(LAST_SILENT_KEY);
    const h = localStorage.getItem(HINT_KEY) || '';
    const remembered = h ? (h.includes('@') ? 'yes (' + h.replace(/^(.).*(@.*)$/, '$1…$2') + ')' : 'yes (id)') : localStorage.getItem(AUTHUSER_KEY) ? 'partly' : 'no';
    $('signin-note').textContent = `Automatic sign-in: ${last && last !== 'tried' && last !== '' ? last.replace(/_/g, ' ') : 'not tried'} · account remembered: ${remembered}`;
  }

  function showApp() {
    $('signin').hidden = true;
    $('app').hidden = false;
    render();
  }

  // ---------- Events ----------

  function bind() {
    $('signin-btn').onclick = () => {
      if (!CFG.clientId || CFG.clientId.startsWith('PASTE')) {
        showSignIn("This app isn't connected to Google yet. Finish the setup steps first.");
        return;
      }
      startSignIn(false);
    };
    $('back-btn').onclick = goBack;
    $('refresh-btn').onclick = () => loadData({ quiet: true });
    $('sheet-connect').onclick = connectSheet;
    document.querySelectorAll('.tabbar button').forEach((b) => {
      b.onclick = () => {
        if (b.dataset.tab === 'budget') { state.budgetCat = null; state.chartFull = false; state.budgetView = 'month'; }
        if (b.dataset.tab !== 'insights') state.back[b.dataset.tab] = [];   // Insights reopens where it was
        if (b.dataset.tab === 'insights') { state.insPick = ''; state.insOpen = {}; }
        if (b.dataset.tab === 'connections') state.connBank = null;
        state.tab = b.dataset.tab;
        render();
        window.scrollTo(0, 0);
      };
    });

    let searchTimer;
    $('tx-search').oninput = (e) => {
      $('search-clear').hidden = !e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { state.search = e.target.value; state.limit = PAGE_SIZE; renderTx(); }, 150);
    };
    // × in the search box: empty it and show every transaction again.
    $('search-clear').onclick = () => {
      clearTimeout(searchTimer);
      $('tx-search').value = '';
      $('search-clear').hidden = true;
      $('tx-search').blur();
      state.search = '';
      state.limit = PAGE_SIZE;
      renderTx();
    };
    $('tx-account').onchange = (e) => { state.account = e.target.value; state.limit = PAGE_SIZE; renderTx(); };
    $('tx-month').onchange = (e) => {
      if (e.target.value === OLDER) { e.target.value = state.month; loadOlderHistory(); return; }
      state.month = e.target.value; state.limit = PAGE_SIZE; renderTx();
    };
    $('filter-btn').onclick = () => { state.filtersOpen = !state.filtersOpen; renderTxControls(); };
    $('tx-show').onchange = (e) => { state.show = e.target.value; state.limit = PAGE_SIZE; renderTx(); };
    $('trip-pick').onchange = (e) => pickTrip(Number(e.target.value) || 0);
    $('tx-extras').onclick = (e) => {
      const t = state.editing;
      if (!t) return;
      if (e.target.closest('#ask-toggle')) toggleAsk();
      if (e.target.closest('#split-open')) openSplit(t);
    };
    $('tx-active').onclick = (e) => {
      const c = e.target.closest('[data-clear]');
      if (!c) return;
      if (c.dataset.clear === 'month') state.month = '';
      if (c.dataset.clear === 'show') state.show = '';
      if (c.dataset.clear === 'account') { state.account = ''; state.back.tx = []; }
      if (c.dataset.clear === 'sort') state.sort = 'date';
      state.limit = PAGE_SIZE;
      fillFilters();
      renderTx();
    };
    $('view-home').onclick = (e) => {
      if (e.target.closest('#goal-add')) { openGoalForm(null); return; }
      const goal = e.target.closest('[data-goal]');
      if (goal) { openGoalForm((state.data.goals || []).find((g) => String(g.row) === goal.dataset.goal)); return; }
      const row = e.target.closest('.acct-row');
      if (row) openAccount(row.dataset.acct);
    };
    $('tx-sort').onchange = (e) => { state.sort = e.target.value; state.limit = PAGE_SIZE; renderTx(); };
    $('tx-list').onclick = (e) => {
      if (e.target.closest('#show-more')) { state.limit += PAGE_SIZE; renderTx(); return; }
      if (e.target.closest('#load-older')) { loadOlderHistory(); return; }
      const btn = e.target.closest('.tx');
      if (btn) openSheet(state.data.txns[Number(btn.dataset.idx)]);
    };

    $('view-budget').onchange = (e) => {
      if (e.target.id === 'budget-pick') {
        const name = e.target.value;
        if (state.budgetView === 'year' && !state.budgetCat) { e.target.value = ''; openBudgetForm(name); return; }
        if (!name) { if (backList().length) goBack(); else { state.budgetCat = null; renderBudget(); } return; }
        if (!state.budgetCat) leaveFor('Budget');
        state.budgetCat = name;
        renderBudget();
        window.scrollTo(0, 0);
        return;
      }
      if (e.target.id !== 'budget-month') return;
      if (e.target.value === OLDER) { loadOlderHistory(); return; }
      state.budgetMonth = e.target.value; renderBudget();
    };
    // Swipe sideways on the Budget screen to move between months (left = next, right = previous).
    let bx = null, by = 0;
    $('view-budget').addEventListener('touchstart', (e) => {
      bx = e.target.closest('select, .seg') || state.budgetCat || state.budgetView === 'year' ? null : e.touches[0].clientX;
      by = e.touches[0].clientY;
    }, { passive: true });
    $('view-budget').addEventListener('touchend', (e) => {
      if (bx === null) return;
      const dx = e.changedTouches[0].clientX - bx, dy = e.changedTouches[0].clientY - by;
      bx = null;
      if (Math.abs(dx) > 70 && Math.abs(dy) < 40) stepBudgetMonth(dx < 0 ? 1 : -1);
    }, { passive: true });
    $('view-budget').onclick = (e) => {
      if (e.target.closest('#budget-review')) { openReview(); return; }
      const hit = (sel) => e.target.closest(sel);
      let b;
      if ((b = hit('[data-bview]'))) { state.budgetView = b.dataset.bview; renderBudget(); return; }
      if ((b = hit('[data-bsort]'))) { store.set(SORT_KEY, b.dataset.bsort); renderBudget(); return; }
      if ((b = hit('[data-byear]'))) { if (b.dataset.byear) { state.budgetYear = b.dataset.byear; renderBudget(); } return; }
      if ((b = hit('[data-bedit]'))) { openBudgetForm(b.dataset.bedit, state.budgetCat ? budgetMonth().slice(0, 4) : undefined); return; }
      const rng = e.target.closest('[data-range]');
      if (rng) { state.chartRange = rng.dataset.range; renderBudget(); return; }
      const scope = e.target.closest('[data-scope]');
      if (scope) { state.chartScope = scope.dataset.scope; state.chartOpen = null; renderBudget(); return; }
      const step = e.target.closest('[data-mstep]');
      if (step) { if (step.dataset.mstep) { state.budgetMonth = step.dataset.mstep; state.chartOpen = null; renderBudget(); } return; }
      if (e.target.closest('#chart-open')) { leaveFor('Budget'); state.chartFull = true; state.chartOpen = null; renderBudget(); window.scrollTo(0, 0); return; }
      const slice = e.target.closest('[data-chart-cat]');
      if (slice) {
        const name = slice.dataset.chartCat;
        state.chartOpen = state.chartOpen === name ? null : name;
        renderBudget();
        if (state.chartOpen && slice.tagName === 'circle') {
          const row = [...document.querySelectorAll('.all-cat')].find((b) => b.dataset.chartCat === name);
          if (row) row.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        return;
      }
      if (e.target.closest('#carry-toggle')) { toggleCarry(); return; }
      const item = e.target.closest('.budget-item');
      if (item) { leaveFor('Budget'); state.budgetCat = item.dataset.cat; renderBudget(); window.scrollTo(0, 0); return; }
      const tx = e.target.closest('.tx');
      if (tx) openSheet(state.data.txns[Number(tx.dataset.idx)]);
    };

    $('view-connections').onclick = (e) => {
      // Opening Tiller from a fix list: the link opens as usual; remember which banks to re-check.
      const go = e.target.closest('[data-banks]');
      if (go) { try { startFixTrip(JSON.parse(go.dataset.banks)); } catch (_) { /* ignore */ } return; }
      if (e.target.closest('#dup-delete')) { deleteDuplicates(); return; }
      if (e.target.closest('#cat-fix')) { fixCategoryNames(); return; }
      if (e.target.closest('#toggle-healthy')) { state.showHealthy = !state.showHealthy; renderConnections(); return; }
      const x = e.target.closest('.alert-x');
      if (x) { removeAlertRow(x.closest('.alert-row')); return; }
      if (e.target.closest('#lock-on')) { enableLock(); return; }
      if (e.target.closest('#lock-off')) { disableLock(); return; }
      const rb = e.target.closest('[data-rule]');
      if (rb) { ruleAction(Number(rb.dataset.rule), rb.dataset.act); return; }
      const bank = e.target.closest('.conn-bank');
      if (bank) { leaveFor('To do'); state.connBank = bank.dataset.bank; renderConnections(); window.scrollTo(0, 0); return; }
      const manual = e.target.closest('[data-manual]');
      if (manual) openManual(manual.dataset.manual);
    };

    $('tx-hero').onclick = (e) => {
      if (e.target.closest('#review-open')) { openReview(); return; }
      // Tapping the count lists just those transactions for that month.
      if (e.target.closest('#uncat-show')) {
        // The count covers every account, so the list has to as well.
        if (state.show !== 'uncat') leaveFor(state.account ? acctLabel(state.account) : 'Transactions');
        state.show = 'uncat';
        state.account = state.search = '';
        $('tx-search').value = '';
        $('search-clear').hidden = true;
        if (!state.month) state.month = thisMonth();
        state.limit = PAGE_SIZE;
        fillFilters();
        renderTx();
      }
    };
    $('review').onclick = (e) => {
      if (e.target.closest('#rv-done') || e.target.closest('#rv-finish')) { closeReview(); return; }
      if (e.target.closest('#rv-skip')) { if (!state.review.saving) reviewNext(); return; }
      if (e.target.closest('#rv-save')) { reviewSave(true); return; }
      if (e.target.closest('#rv-none')) { reviewSave(false); return; }
      if (e.target.closest('#rv-more')) { openSheet(state.review.list[state.review.i], true); return; }
      const chip = e.target.closest('[data-chip]');
      if (chip) { state.review.chosen = chip.dataset.chip; renderReview(); }
    };
    $('review').oninput = (e) => { if (e.target.id === 'rv-note' && state.review) state.review.note = e.target.value; };
    $('lock-btn').onclick = unlock;
    bindInsights();
    bindPullToRefresh();
    bindTxSwipes();
    // Blur the screen in the app switcher, and ask for Face ID after 5 minutes away.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        document.body.classList.add('privacy');
        if (!document.body.classList.contains('locked')) markActive();
      } else {
        document.body.classList.remove('privacy');
        if (lockEnabled() && Date.now() - Number(store.get(ACTIVE_KEY) || 0) > LOCK_AFTER_MS) showLock();
      }
    });

    $('budget-cancel').onclick = closeBudgetForm;
    $('budget-backdrop').onclick = closeBudgetForm;
    $('budget-months').oninput = updateBudgetForm;
    $('budget-fill-btn').onclick = fillBudgetForm;
    $('budget-fill').onkeydown = (e) => { if (e.key === 'Enter') fillBudgetForm(); };
    $('budget-save').onclick = submitBudget;
    $('event-cancel').onclick = $('event-backdrop').onclick = closeEventForm;
    $('event-start').onchange = eventMoved;
    $('event-save').onclick = submitEvent;
    $('trip-cancel').onclick = closeTripForm;
    $('trip-backdrop').onclick = closeTripForm;
    $('trip-save').onclick = () => submitTrip(false);
    $('trip-delete').onclick = () => submitTrip(true);
    // Picking the first day fills in the last, so the calendar opens on the right month.
    $('trip-start').onchange = () => { const a = $('trip-start').value; if (a && (!$('trip-end').value || $('trip-end').value < a)) $('trip-end').value = a; };
    $('goal-cancel').onclick = closeGoalForm;
    $('goal-backdrop').onclick = closeGoalForm;
    $('split-backdrop').onclick = closeSplit;
    $('manual-backdrop').onclick = closeManual;
    $('manual-cancel').onclick = closeManual;
    $('manual-save').onclick = submitManual;
    $('manual-value').onkeydown = (e) => { if (e.key === 'Enter') submitManual(); };
    $('split-cancel').onclick = closeSplit;
    $('split-save').onclick = submitSplit;
    $('split-amt1').oninput = updateSplit;
    $('split-half').onclick = splitHalf;
    $('goal-save').onclick = () => submitGoal(false);
    $('goal-delete').onclick = () => submitGoal(true);

    $('sheet-close').onclick = closeSheet;
    $('sheet-save').onclick = saveSheet;
    $('tx-note').oninput = updateSheetSave;
    $('sheet-backdrop').onclick = closeSheet;
    $('cat-search').oninput = renderCats;
    $('cat-list').onclick = (e) => {
      const b = e.target.closest('.cat-opt');
      if (b) chooseCategory(b.dataset.cat);
    };

    // The title starts large and shrinks into a compact bar once the page scrolls.
    let compact = false;
    const onScroll = () => {
      const want = window.scrollY > 28;
      if (want !== compact) { compact = want; document.querySelector('.topbar').classList.toggle('compact', compact); }
    };
    window.addEventListener('scroll', onScroll, { passive: true });

    // Refresh when you come back to the app after a while.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      // Home-screen apps resume without reloading, so look for a new version here.
      navigator.serviceWorker?.getRegistration?.().then((reg) => reg && reg.update()).catch(() => {});
      if (!state.data) return;
      // Back from fixing banks in Tiller: check again right away and say which are updating.
      const trip = tripWantsReload();
      if (!trip && Date.now() - state.loadedAt < STALE_MS) return;
      if (DEMO || getToken()) loadData({ quiet: true }).then((r) => { if (trip && r === 'ok') reportTrip(); });
      else if (busy()) showBanner('Your sign-in expired.', 'Sign in', () => startSignIn(false));
      else startSignIn(true);   // quiet re-sign-in; Google asks for a tap only if it must
    });
  }

  // ---------- Start ----------

  // Something open or saving that a reload or sign-in redirect would throw away.
  const busy = () => writing > 0 || !$('sheet').hidden || !$('review').hidden || !$('goal-sheet').hidden || !$('trip-sheet').hidden || !$('event-sheet').hidden || !$('split-sheet').hidden || !$('manual-sheet').hidden || !$('budget-sheet').hidden;

  function start() {
    bind();
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      // When a new version of the app installs, reload once so it shows right away.
      const hadController = !!navigator.serviceWorker.controller;
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || reloaded) return;
        reloaded = true;
        if (busy()) showBanner('A new version of the app is ready.', 'Update', () => location.reload());
        else location.reload();
      });
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
    }

    if (lockEnabled() && (!DEMO || location.search.includes('lock')) &&
        Date.now() - Number(store.get(ACTIVE_KEY) || 0) > LOCK_AFTER_MS) showLock();

    // The morning phone alert links to ?tab=todo, which opens the To do tab.
    const linked = new URLSearchParams(location.search).get('tab');
    if (linked) {
      const q = new URLSearchParams(location.search); q.delete('tab');
      history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
    }
    const openLinked = () => { if (linked === 'todo') { state.tab = 'connections'; state.connBank = null; } };

    if (DEMO) { openLinked(); showApp(); loadData(); return; }

    const result = handleRedirect();
    if (result?.error) { showSignIn(result.error); return; }
    restoreUi();
    openLinked();
    if (getToken()) { showApp(); loadData(); return; }

    // Returning user: try a silent sign-in first (no tap needed if Google still
    // remembers you). If Google needs you to tap, show the button instead.
    const configured = CFG.clientId && !CFG.clientId.startsWith('PASTE');
    if (configured && !result?.needsTap && localStorage.getItem(RETURNING_KEY)) {
      startSignIn(true);
      return;
    }
    showSignIn();
  }

  start();
})();
