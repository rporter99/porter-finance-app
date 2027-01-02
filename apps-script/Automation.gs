/**
 * Porter Finances – automation for the Tiller sheet
 *
 * Paste this whole file into Extensions > Apps Script (replacing anything there),
 * choose "setup" in the toolbar, and click Run once. It then runs on its own:
 *
 *  Every hour
 *   - Duplicates: removes exact duplicate rows (same Transaction ID and identical
 *     details), after saving a copy to the "Removed Duplicates" tab. Copies that
 *     differ are only reported, never deleted.
 *   - Re-imports: when a bank is reconnected, Tiller can download weeks of old
 *     transactions again with new IDs. Copies that arrive a day or more after an
 *     identical original (same date, amount, card, description and full description)
 *     are removed, after saving a copy to "Removed Duplicates". Refunds that come
 *     back with slightly different wording are caught too. Rows with a Note are kept.
 *   - Possible double charges: different IDs, same account and amount, similar
 *     description, a few days apart (pending vs. posted, or a merchant charging twice).
 *   - The sheet not filling (2 days).
 *   - Large charges and charges from merchants you've never used.
 *   - Low balances on the accounts you choose.
 *  Every morning (7 AM)
 *   - Backs up the whole sheet to a Google Drive folder, keeping the last 14.
 *   - Accounts to fix today: every bank that is behind its usual update rhythm, in one
 *     alert that opens the app's To do tab.
 *   - Bills and subscriptions: late bills, price changes, new subscriptions.
 *   - 15th and 22nd: budget pacing. Mondays: AutoCat rule suggestions and work
 *     reimbursements. First day of each quarter: update your manual accounts.
 *   - Sundays: a phone summary of what's left to spend, bills ahead and what to review.
 *
 * Alerts go to your phone through Pushover (menu: Automation > Set up phone alerts),
 * or by email until Pushover is set up. Every alert is also listed on the "Alerts"
 * tab and on the Connections screen of the Finances app. Change amounts and
 * thresholds on the "Automation Settings" tab.
 */

const APP_URL = 'https://rporter99.github.io/porter-finance-app/';
const TAB = {
  tx: 'Transactions', accounts: 'Accounts', categories: 'Categories', autocat: 'AutoCat',
  settings: 'Automation Settings', alerts: 'Alerts', suggestions: 'Suggested Rules', removed: 'Removed Duplicates',
};
const BACKUP_FOLDER = 'Porter Finances Backups';

// Settings tab: [setting, default value, explanation]
const SETTINGS = [
  ['Large charge alert ($)', 500, 'Alert for any single charge at least this big.'],
  ['New merchant alert minimum ($)', 100, 'Alert for a first-ever charge from a merchant, at least this big.'],
  ['Low balance accounts', '', 'Account names from the Accounts tab, separated by commas. Leave blank to turn off.'],
  ['Low balance floor ($)', 1000, 'Alert when one of those accounts drops below this.'],
  ['Remove exact duplicates automatically', 'Yes', 'Yes or No. Removed rows are always saved to the Removed Duplicates tab.'],
  ['Remove re-imported duplicates automatically', 'Yes', 'Yes or No. Catches old transactions Tiller downloads again (with new IDs) after a bank is reconnected.'],
  ['Double charge minimum ($)', 20, 'Smaller repeat charges (like coffee) are not flagged as possible double charges.'],
  ['Budget pacing days', '15, 22', 'Days of the month to check whether categories are on pace to go over.'],
  ['Work expense category', 'Work Expense', 'Category for expenses you get paid back for.'],
  ['Work reimbursement category', 'Work Reimburse', 'Category for the payments you get back.'],
  ['Reimbursement wait (days)', 30, 'Alert when a work expense has waited this long without being paid back.'],
  ['Backups to keep', 14, 'Daily backups saved in the "' + BACKUP_FOLDER + '" folder in Google Drive.'],
  ['Quiet hours', '22 to 7', 'Alerts between these hours (24-hour clock) arrive without a sound.'],
  ['Also email alerts', 'No', 'Yes to get an email as well as the phone alert.'],
  ['Quiet account alert (days)', 5, 'Alert when a card or account you normally use often has had no new transactions for this many days (the bank feed may be stuck). 0 turns it off.'],
  ['Photo: Accounts', '', 'Optional. A direct https link to an image (ends in .jpg or .png) for the Accounts header in the app. Blank keeps the built-in photo.'],
  ['Photo: Budget', '', 'Optional. Image link for the Budget header.'],
  ['Photo: Transactions', '', 'Optional. Image link for the Transactions header.'],
  ['Photo: Connections', '', 'Optional. Image link for the Connections header.'],
  ['Monthly summary emails', '', 'Who gets the monthly summary, separated by commas. Leave blank to turn it off.'],
  ['Monthly summary day', 3, 'Day of the month to send last month\'s summary. The 3rd leaves time for the last charges to post.'],
  ['Monthly summary: overspent minimum ($)', 250, 'Categories over budget by at least this much are listed. The rest are added up on one line.'],
  ['Monthly summary: savings accounts', '', 'Last digits of the accounts that count as savings, separated by commas.'],
  ['Monthly summary: savings targets', '', 'Name = last digits = monthly amount. Separate targets with semicolons. Example: Travel = 1234 = 500'],
  ['Monthly summary: travel account', '', 'Last digits of the travel savings account.'],
  ['Monthly summary: card allowances', '', 'Name = allowance category = last digits of that person\'s cards. Separate people with semicolons. Example: Pat = Pat Allowance = 1111, 2222'],
  ['Carry-over categories', '', 'Categories whose unused budget rolls into the next month, separated by semicolons. Turned on and off in the app (Budget, tap a category).'],
  ['Weekly summary day', 'Sunday', 'Day of the week for a phone alert with what is left to spend, bills in the next 7 days and anything to review. "No" turns it off.'],
  ['Create next year\'s budget', 'Yes', 'Yes or No. On December 28, adds next year\'s 12 budget columns to the Categories tab, copied from this year.'],
  ['Ignore accounts for connection alerts', '', 'Accounts to leave out of "stopped updating" alerts: last 4 digits (like 1234) or exact names, separated by commas.'],
];

// ---------- Menu, setup ----------

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Automation')
    .addItem('Run all checks now', 'runAllNow')
    .addItem('Set up phone alerts (Pushover)', 'setupPushover')
    .addItem('Send a test alert', 'sendTestAlert')
    .addItem('Email me a sample monthly summary', 'sendSampleSummary')
    .addSeparator()
    .addItem('Turn on automation', 'setup')
    .addItem('Turn off automation', 'teardown')
    .addToUi();
}

/** Run once from the editor. Creates the settings tab and the hourly and daily schedules. */
function setup() {
  teardown();
  ensureSettingsTab_();
  ScriptApp.newTrigger('runHourly').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('runDaily').timeBased().atHour(7).everyDays(1).create();
  // Start the "new charges" watermark now, so existing history doesn't trigger alerts.
  const ctx = loadContext_();
  const props = PropertiesService.getScriptProperties();
  // Running setup again keeps a recent watermark, so charges since the last run still alert.
  if (Date.now() - Number(props.getProperty('watermark') || 0) > 3 * 86400000) props.setProperty('watermark', String(maxAdded_(ctx.txns)));
  if (!props.getProperty('summarySent')) props.setProperty('summarySent', addMonths(ctx.today.slice(0, 7), -1));
  Logger.log('Automation is on. Runs every hour, plus every morning at 7.');
}

/** Removes every schedule this script created (including the older duplicate check). */
function teardown() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
}

function runAllNow() {
  runHourly();
  runDaily();
  try { SpreadsheetApp.getUi().alert('All checks ran. Any alerts are on the Alerts tab.'); } catch (_) { /* no UI */ }
}

function setupPushover() {
  const ui = SpreadsheetApp.getUi();
  const user = ui.prompt('Phone alerts', 'Paste your Pushover User Key (from pushover.net after you sign in).\nFor more than one person, separate keys with commas.', ui.ButtonSet.OK_CANCEL);
  if (user.getSelectedButton() !== ui.Button.OK || !user.getResponseText().trim()) return;
  const token = ui.prompt('Phone alerts', 'Paste the API Token of the application you created on pushover.net.', ui.ButtonSet.OK_CANCEL);
  if (token.getSelectedButton() !== ui.Button.OK || !token.getResponseText().trim()) return;
  PropertiesService.getScriptProperties().setProperties({
    pushoverUser: user.getResponseText().trim(), pushoverToken: token.getResponseText().trim(),
  });
  sendTestAlert();
}

/** Sends a test straight to Pushover and reports exactly what Pushover answered. */
function sendTestAlert() {
  const props = PropertiesService.getScriptProperties();
  const users = String(props.getProperty('pushoverUser') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const token = String(props.getProperty('pushoverToken') || '').trim();
  let report;
  if (!token || !users.length) {
    report = 'Pushover keys are not set up yet. Use Automation > Set up phone alerts.';
  } else {
    report = users.map((user, i) => {
      const res = UrlFetchApp.fetch('https://api.pushover.net/1/messages.json', {
        method: 'post', muteHttpExceptions: true,
        payload: { token, user, title: 'Finances: alerts are working', message: 'You will get alerts like this when something needs your attention.', url: APP_URL, url_title: 'Open Finances' },
      });
      let body = {};
      try { body = JSON.parse(res.getContentText()); } catch (_) { /* not JSON */ }
      const who = users.length > 1 ? `User key ${i + 1}: ` : '';
      if (res.getResponseCode() === 200 && body.status === 1) return who + 'Pushover accepted the test alert. If it does not appear on your phone, open the Pushover app and check that this phone is logged in and notifications are allowed.';
      return who + 'Pushover said: ' + ((body.errors || []).join(' ') || res.getContentText().slice(0, 300));
    }).join('\n\n');
  }
  try { SpreadsheetApp.getUi().alert(report); } catch (_) { Logger.log(report); }
}

// ---------- Scheduled jobs ----------

// Google stops a run after 6 minutes. Row cleanup stops at this point so the checks after it still run.
const CLEANUP_LIMIT_MS = 200000;
let runStart_ = Date.now();

function runHourly() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  runStart_ = Date.now();
  try {
    if (PropertiesService.getScriptProperties().getProperty('dailyWaiting')) { dailyChecks_(); return; }
    safely_('Run time', () => checkLastRunFinished_());
    let ctx = loadContext_();
    // Cleanup changes the sheet, so reload only when rows were removed.
    if (safely_('Duplicates', () => checkDuplicates_(ctx))) ctx = loadContext_();
    if (safely_('Re-imports', () => checkReimports_(ctx))) ctx = loadContext_();
    safely_('Double charges', () => checkNearDuplicates_(ctx));
    safely_('Sheet filling', () => checkFill_(ctx));
    safely_('Quiet accounts', () => checkQuietAccounts_(ctx));
    safely_('New charges', () => checkNewCharges_(ctx));
    safely_('Low balances', () => checkLowBalances_(ctx));
    PropertiesService.getScriptProperties().setProperty('unfinishedRuns', '0');
  } finally {
    lock.releaseLock();
  }
}

/** Google gives no error the script can catch when a run is cut off, so each run counts itself
 *  as unfinished at the start and resets the count at the end. */
function checkLastRunFinished_() {
  const props = PropertiesService.getScriptProperties();
  const n = Number(props.getProperty('unfinishedRuns') || 0);
  if (n >= 2) {
    notify_('unfinished', 'error', 'Automation is not finishing',
      `The last ${n} hourly checks were cut off before the end, so some alerts may be missing. Look at Extensions > Apps Script > Executions.`, { repeatDays: 1 });
  }
  props.setProperty('unfinishedRuns', String(n + 1));
}

function runDaily() {
  const lock = LockService.getScriptLock();
  // An hourly run is busy (a big cleanup): the next hourly run does the morning checks instead.
  if (!lock.tryLock(30000)) { PropertiesService.getScriptProperties().setProperty('dailyWaiting', 'yes'); return; }
  runStart_ = Date.now();
  try {
    dailyChecks_();
  } finally {
    lock.releaseLock();
  }
}

function dailyChecks_() {
  const props = PropertiesService.getScriptProperties();
  props.deleteProperty('dailyWaiting');
  const [triedOn, n] = String(props.getProperty('dailyTries') || '').split(':');
  const tries = triedOn === todayKey_() ? Number(n) || 0 : 0;
  if (!tries) {
    if (new Date().getDay() === 1) safely_('Removed Duplicates tidy-up', () => tidyRemovedLog());
    safely_('Backup', () => backupSpreadsheet_());
  }
  let ctx;
  try {
    ctx = loadContext_();
  } catch (e) {
    // The sheet didn't load. The next hourly run tries again, up to 3 times in a day.
    props.setProperty('dailyTries', todayKey_() + ':' + (tries + 1));
    if (tries < 2) { props.setProperty('dailyWaiting', 'yes'); throw e; }
    safely_('Morning checks', () => { throw e; });
    return;
  }
  props.deleteProperty('dailyTries');
  const day = Number(ctx.today.slice(8, 10));
  const monday = new Date().getDay() === 1;
  safely_('Accounts to fix', () => checkFixList_(ctx));
  safely_('Bills', () => checkBills_(ctx));
  if (listNumbers_(ctx.settings['Budget pacing days']).includes(day)) safely_('Budget pacing', () => checkPacing_(ctx));
  if (monday) safely_('Rule suggestions', () => refreshRuleSuggestions_(ctx));
  if (monday) safely_('Reimbursements', () => checkReimbursements_(ctx));
  if (day === 1 && ['01', '04', '07', '10'].includes(ctx.today.slice(5, 7))) safely_('Manual accounts', () => remindManualAccounts_(ctx));
  // From December 28, and in the first week of January in case those runs were missed.
  if (ctx.today.slice(5) >= '12-28' || ctx.today.slice(5) <= '01-07') safely_('Next year\'s budget', () => createNextYearBudget_(ctx));
  safely_('Monthly summary', () => checkMonthlySummary_(ctx));
  safely_('Weekly summary', () => checkWeeklySummary_(ctx));
}

function safely_(name, fn) {
  try {
    return fn();
  } catch (e) {
    console.error(name + ': ' + (e && e.stack || e));
    try {
      notify_('error:' + name + ':' + todayKey_(), 'error', 'Automation problem: ' + name, String(e && e.message || e));
    } catch (e2) {
      console.error('Could not send that alert: ' + e2);   // the checks after this one still run
    }
  }
}

// ---------- Checks ----------

function checkDuplicates_(ctx) {
  const { safe, review } = findDuplicates(ctx.txns);
  review.forEach((g) => {
    const t = g.copies[0];
    notify_('dupreview:' + g.id, 'duplicate', 'Duplicate needs a look',
      `${t.desc} ${money_(t.amount)} on ${day_(t.date)} (${t.account.trim()}) has ${g.copies.length} copies that differ. Check them on the Transactions tab.`);
  });
  if (!safe.length) return 0;
  if (!yes_(ctx.settings['Remove exact duplicates automatically'])) {
    safe.forEach((g) => notify_('dup:' + g.id, 'duplicate', 'Duplicate transaction',
      `${g.keep.desc} ${money_(g.keep.amount)} on ${day_(g.keep.date)} appears ${g.copies.length} times. Remove it on the Connections tab.`));
    return 0;
  }
  const removed = removeRows_(ctx, safe.flatMap((g) => g.remove));
  if (removed) {
    const names = safe.slice(0, 5).map((g) => `${g.keep.desc} ${money_(g.keep.amount)}`).join(', ');
    notify_(null, 'duplicate', `Removed ${removed} duplicate transaction${removed === 1 ? '' : 's'}`,
      `${names}${safe.length > 5 ? ', …' : ''}. Copies are saved on the Removed Duplicates tab.`);
  }
  return removed;
}

/** Saves full copies of the rows to "Removed Duplicates", then deletes them, bottom row first.
 *  Works in groups: one read to re-check the group's Transaction IDs, one write to the log, then
 *  the deletes. A copy already in the log is not logged again. If Tiller adds rows in the middle of
 *  a group and another row is hit, that row is put back and the cleanup stops until the next run.
 *  Stops at the time limit and leaves the rest for the next run. Returns how many were removed. */
function removeRows_(ctx, list) {
  if (!list.length) return 0;
  const targets = list.slice().sort((a, b) => b.row - a.row);
  const sheet = ctx.txSheet;
  const width = ctx.txHead.length;
  const idCol = ctx.col.id + 1;
  const log = ensureTab_(TAB.removed, ['Removed on'].concat(ctx.txHead));
  const stamp = Utilities.formatDate(new Date(), ctx.tz, 'yyyy-MM-dd HH:mm');
  const readIds = () => sheet.getRange(1, idCol, sheet.getLastRow(), 1).getValues().map((r) => String(r[0]));
  const logged = new Set(log.getLastRow() > 1
    ? log.getRange(2, 2, log.getLastRow() - 1, width).getDisplayValues().map((r) => r.join('\u0001')) : []);
  const GROUP = 50, MARGIN = 300;
  let gone = 0;
  let ids = readIds();
  for (let i = 0; i < targets.length; i += GROUP) {
    if (i && Date.now() - runStart_ > CLEANUP_LIMIT_MS) break;
    const wanted = targets.slice(i, i + GROUP).filter((t) => ids[t.row - 1] === t.id);
    if (!wanted.length) continue;
    const low = wanted[wanted.length - 1].row, high = wanted[0].row;
    const shown = sheet.getRange(low, 1, high - low + 1, width).getDisplayValues();
    const top = Math.max(2, low - MARGIN);
    const saved = sheet.getRange(top, 1, high - top + 1, width).getValues();
    // If rows moved since the IDs were read, nothing in this group is where it was: leave it for the next run.
    const group = wanted.filter((t) => shown[t.row - low][ctx.col.id] === t.id);
    if (group.length < wanted.length) break;
    const rows = [];
    group.forEach((t) => {
      const cells = shown[t.row - low];
      const k = cells.join('\u0001');
      if (!logged.has(k)) { rows.push([stamp].concat(cells)); logged.add(k); }
    });
    if (rows.length) {
      const start = log.getLastRow() + 1;
      const short = start + rows.length - 1 - log.getMaxRows();
      if (short > 0) log.insertRowsAfter(log.getMaxRows(), short);
      log.getRange(start, 1, rows.length, rows[0].length).setNumberFormat('@').setValues(rows);
      SpreadsheetApp.flush();
    }
    rowRuns(group.map((t) => t.row)).forEach((run) => sheet.deleteRows(run.from, run.count));
    SpreadsheetApp.flush();
    const after = readIds();
    const lost = missingIds(ids, after, group.map((t) => t.id));
    gone += group.length;
    const blanks = (list) => list.filter((id) => !id).length;
    if (blanks(after) < blanks(ids)) {
      notify_('lostblank:' + stamp, 'error', 'Duplicate cleanup was interrupted',
        'The sheet changed during the cleanup, and a transaction without a Transaction ID (one typed by hand) may be gone. Compare with the newest backup in Google Drive.');
      if (!lost.length) break;
    }
    if (lost.length) {
      const back = lost.map((id) => saved.find((r) => String(r[ctx.col.id]) === id)).filter(Boolean);
      if (back.length) {
        const at = sheet.getLastRow() + 1;
        const short = at + back.length - 1 - sheet.getMaxRows();
        if (short > 0) sheet.insertRowsAfter(sheet.getMaxRows(), short);
        sheet.getRange(at, 1, back.length, width).setValues(back);
      }
      notify_('lostrows:' + stamp, 'error', 'Duplicate cleanup was interrupted',
        `The sheet changed during the cleanup. ${back.length} of ${lost.length} affected transaction${lost.length === 1 ? '' : 's'} ` +
        `${back.length === 1 ? 'was' : 'were'} put back at the bottom of Transactions. IDs: ${lost.slice(0, 5).join(', ')}`);
      break;
    }
    ids = after;
  }
  return gone;
}

/** Keeps one copy of each row on "Removed Duplicates" (the newest), so the tab and the backups stay small. */
function tidyRemovedLog() {
  const log = SpreadsheetApp.getActive().getSheetByName(TAB.removed);
  if (!log || log.getLastRow() < 3) return 0;
  const n = log.getLastRow() - 1;
  const width = log.getLastColumn();
  const rows = log.getRange(2, 1, n, width).getDisplayValues();
  const keep = uniqueLogRows(rows);
  if (keep.length === n) return 0;
  log.getRange(2, 1, keep.length, width).setNumberFormat('@').setValues(keep);
  SpreadsheetApp.flush();
  log.deleteRows(keep.length + 2, n - keep.length);
  Logger.log(`Removed Duplicates: ${n} rows, now ${keep.length}.`);
  return n - keep.length;
}

function checkReimports_(ctx) {
  let found = findReimports(ctx.txns, 3);
  // Copies removed on earlier runs count toward the limit, or a genuine repeat purchase would be next.
  if (found.length) found = findReimports(ctx.txns, 3, removedRows_(ctx), (ms) => Utilities.formatDate(new Date(ms), ctx.tz, 'yyyy-MM-dd'));
  if (!found.length) return 0;
  const total = found.reduce((s, t) => s + t.amount, 0);
  const span = found.map((t) => t.date).sort();
  const range = span[0] === span[span.length - 1] ? day_(span[0]) : `${day_(span[0])} – ${day_(span[span.length - 1])}`;
  if (!yes_(ctx.settings['Remove re-imported duplicates automatically'])) {
    notify_('reimport:' + found.map((t) => t.id).sort().join('').slice(0, 60), 'duplicate',
      `${found.length} re-imported duplicate${found.length === 1 ? '' : 's'} found`,
      `Old transactions (${range}, ${money_(total)}) came in again with new IDs, probably after a bank reconnect. ` +
      'Turn on "Remove re-imported duplicates automatically" on the Automation Settings tab, or remove them in the sheet.');
    return 0;
  }
  const removed = removeRows_(ctx, found);
  if (removed) {
    const cards = [...new Set(found.map((t) => t.account.trim()))].join(', ');
    notify_(null, 'duplicate', `Removed ${removed} re-imported duplicate${removed === 1 ? '' : 's'}`,
      (removed < found.length ? `${found.length - removed} more will be removed on the next hourly run. ` : '') +
      `${cards}: ${range}, ${money_(total)} that would have been counted twice. Originals kept; copies saved on the Removed Duplicates tab.`);
  }
  return removed;
}

/** What "Removed Duplicates" says was already removed, leaving out copies whose ID is still on Transactions. */
function removedRows_(ctx) {
  const log = ctx.ss.getSheetByName(TAB.removed);
  if (!log || log.getLastRow() < 2) return [];
  const here = new Set(ctx.txns.map((t) => t.id));
  return parseRemoved(log.getRange(1, 1, log.getLastRow(), log.getLastColumn()).getDisplayValues()).filter((t) => !here.has(t.id));
}

function checkNearDuplicates_(ctx) {
  const min = num_(ctx.settings['Double charge minimum ($)'], 20);
  findNearDuplicates(ctx.txns, ctx.today, min).forEach((p) => {
    notify_('near:' + [p.a.id, p.b.id].sort().join('|'), 'double-charge', 'Possible double charge',
      `${p.a.desc} ${money_(p.a.amount)} ${p.a.date === p.b.date ? 'twice on ' + day_(p.a.date) : 'on ' + day_(p.a.date) + ' and ' + day_(p.b.date)} (${p.a.account.trim()}). ` +
      'This can be a pending charge that posted again, or a merchant charging twice.');
  });
}

// One morning alert listing every bank behind its usual rhythm (a daily bank after one missed
// day), so the day's fixes are one trip into Tiller. Its link opens the app's To do tab,
// which lists the same banks with an "Open Tiller" button. Sent once a day at most.
function checkFixList_(ctx) {
  const rhythm = updateRhythm(readBalanceDates_(ctx), ctx.today);
  const banks = connectionProblems(ctx.accounts, ctx.today, ignoreList_(ctx.settings['Ignore accounts for connection alerts']), rhythm);
  if (!banks.length) return;
  const lines = banks.map((b) => {
    const who = b.stale.length === b.total ? b.name : `${b.name} (${b.stale.map((a) => a.label).join(', ')})`;
    const when = b.days >= 9999 ? 'never updated' : `last update ${b.days} day${b.days === 1 ? '' : 's'} ago`;
    const often = b.outages >= 3 ? `, broke ${b.outages} times in 60 days` : '';
    return `${who}: ${b.level === 'fix' ? 'stopped updating, sign in again' : 'a day late, Refresh'} (${when}${often})`;
  });
  const title = banks.length === 1 ? `${banks[0].name} needs a fix` : `${banks.length} banks to fix today`;
  notify_('fixlist:' + ctx.today, 'connection', title,
    lines.join('\n') + '\n\nOpen To do in the app, then tap Open Tiller.', { url: APP_URL + '?tab=todo' });
}

/** [{ d: 'YYYY-MM-DD', id }] from the Balance History tab's Date and Account ID columns. */
function readBalanceDates_(ctx) {
  const sh = ctx.ss.getSheetByName('Balance History');
  if (!sh || sh.getLastRow() < 2) return [];
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const di = head.indexOf('Date'), ii = head.indexOf('Account ID');
  if (di < 0 || ii < 0) return [];
  const n = sh.getLastRow() - 1;
  const dates = sh.getRange(2, di + 1, n, 1).getValues();
  const ids = sh.getRange(2, ii + 1, n, 1).getValues();
  const seen = new Map();
  const out = [];
  for (let r = 0; r < n; r++) {
    const v = dates[r][0];
    if (!(v instanceof Date) || !ids[r][0]) continue;
    const ms = v.getTime();
    if (!seen.has(ms)) seen.set(ms, Utilities.formatDate(v, ctx.tz, 'yyyy-MM-dd'));
    out.push({ d: seen.get(ms), id: String(ids[r][0]) });
  }
  return out;
}

// An account can keep "updating" (fresh balance) while its bank feed stops sending new
// transactions, so this looks at the transactions themselves. Repeats weekly until new ones arrive.
function checkQuietAccounts_(ctx) {
  const days = num_(ctx.settings['Quiet account alert (days)'], 5);
  if (!days) return;
  const ignore = ignoreList_(ctx.settings['Ignore accounts for connection alerts']);
  quietAccounts(ctx.accounts, ctx.txns, ctx.today, ignore, days).forEach((q) => {
    notify_('quiet:' + (q.number || q.name) + ':' + q.last, 'connection', `No new ${q.name} transactions since ${day_(q.last)}`,
      `${q.name}${q.institution ? ' (' + q.institution + ')' : ''} is normally used often, but nothing new has arrived for ${q.days} days. ` +
      'If you have used it since, open the Tiller Console and refresh this bank. If it is still stuck after that, ask Tiller support to refresh the account.', { repeatDays: 7 });
  });
}

function checkFill_(ctx) {
  const last = maxAdded_(ctx.txns);
  if (!last) return;
  const hours = (Date.now() - last) / 3600000;
  if (hours >= 48) {
    notify_('fill', 'fill', 'No new transactions in 2 days',
      'Your sheet hasn\'t received new transactions since ' +
      Utilities.formatDate(new Date(last), ctx.tz, 'EEE MMM d, h:mm a') + '. Check that Tiller AutoFill is on.', { repeatDays: 2 });
  }
}

function checkNewCharges_(ctx) {
  const props = PropertiesService.getScriptProperties();
  const mark = Number(props.getProperty('watermark') || 0);
  const newest = maxAdded_(ctx.txns);
  if (!mark) { props.setProperty('watermark', String(newest)); return; }
  const found = newChargeAlerts(ctx.txns, mark, {
    today: ctx.today,
    large: num_(ctx.settings['Large charge alert ($)'], 500),
    newMin: num_(ctx.settings['New merchant alert minimum ($)'], 100),
    catTypes: ctx.catTypes,
    recurring: new Map(findRecurring(ctx.txns, ctx.today, ctx.catTypes).map((r) => [r.key, usualAmount(r.amounts)])),
  });
  found.large.forEach((t) => notify_('large:' + t.id, 'large-charge', `Large charge: ${money_(t.amount)}`,
    `${t.desc} on ${day_(t.date)} (${t.account.trim()}).`));
  found.newMerchant.forEach((t) => notify_('newm:' + t.id, 'new-merchant', `New merchant: ${t.desc}`,
    `${money_(t.amount)} on ${day_(t.date)} (${t.account.trim()}). First time this merchant has charged you.`));
  if (newest > mark) props.setProperty('watermark', String(newest));
}

function checkLowBalances_(ctx) {
  const names = String(ctx.settings['Low balance accounts'] || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!names.length) return;
  const floor = num_(ctx.settings['Low balance floor ($)'], 1000);
  const props = PropertiesService.getScriptProperties();
  const low = JSON.parse(props.getProperty('lowBalance') || '{}');
  ctx.accounts.filter((a) => !a.hidden && names.includes(a.name.trim().toLowerCase())).forEach((a) => {
    if (a.balance < floor && !low[a.id]) {
      low[a.id] = true;
      notify_(null, 'low-balance', `Low balance: ${a.name.trim()}`, `Balance is ${money_(a.balance)}, below your ${money_(floor)} floor.`);
    } else if (a.balance >= floor + 50) {
      delete low[a.id];
    }
  });
  props.setProperty('lowBalance', JSON.stringify(low));
}

function checkBills_(ctx) {
  billAlerts(ctx.txns, ctx.today, ctx.catTypes).forEach((a) => {
    if (a.kind === 'late') {
      notify_('late:' + a.bill.key + ':' + a.month, 'bill', `${a.bill.name} hasn't posted yet`,
        `It usually posts around the ${ordinal_(a.bill.day)} (last time ${money_(a.bill.lastAmount)}). ` +
        'Check that it was paid, or refresh the account in Tiller.');
    } else if (a.kind === 'price') {
      notify_('price:' + a.bill.key + ':' + a.bill.lastId, 'bill', `${a.bill.name} price changed`,
        `Now ${money_(a.bill.lastAmount)}, was ${money_(a.previous)}.`);
    } else if (a.kind === 'new') {
      notify_('newsub:' + a.bill.key, 'bill', `New recurring charge: ${a.bill.name}`,
        `${money_(a.bill.lastAmount)} a month, charged ${a.bill.months} months in a row (${a.bill.account.trim()}).`);
    }
  });
}

function checkPacing_(ctx) {
  const recurring = new Set(findRecurring(ctx.txns, ctx.today, ctx.catTypes).map((r) => r.key));
  const res = budgetPacing(ctx.txns, ctx.categories, ctx.today, recurring, paidFromSavings(ctx.categories, ctx.settings['Monthly summary: savings targets']),
    carriedIn(ctx.txns, ctx.categories, ctx.settings, ctx.today.slice(0, 7)));
  if (!res.onPace.length && !res.over.length) return;
  const lines = res.onPace.slice(0, 5).map((c) => `${c.name.trim()}: heading for ${money_(c.projected)} of ${money_(c.budget)}`)
    .concat(res.over.slice(0, 5).map((c) => `${c.name.trim()}: already ${money_(c.spent - c.budget)} over`));
  notify_('pace:' + ctx.today, 'budget', 'Budget check', lines.join('\n'));
}

function checkWeeklySummary_(ctx) {
  const day = String(ctx.settings['Weekly summary day'] || '').trim().toLowerCase().slice(0, 3);
  if (day.length < 3 || day !== WEEKDAYS[weekday(ctx.today)].toLowerCase()) return;
  const w = weeklySummary(ctx);
  notify_('week:' + ctx.today, 'weekly', w.title, w.message);
}

function checkReimbursements_(ctx) {
  const res = reimbursementsOutstanding(ctx.txns, ctx.settings['Work expense category'], ctx.settings['Work reimbursement category'],
    ctx.today, num_(ctx.settings['Reimbursement wait (days)'], 30));
  if (!res.overdue.length) return;
  const oldest = res.overdue[0];
  notify_('reimb:' + ctx.today, 'reimbursement', `${money_(res.total)} in work expenses not paid back`,
    `${res.overdue.length} expense${res.overdue.length === 1 ? '' : 's'} waiting ${ctx.settings['Reimbursement wait (days)']}+ days. ` +
    `Oldest: ${oldest.desc} ${money_(oldest.amount)} on ${day_(oldest.date)}.`);
}

function refreshRuleSuggestions_(ctx) {
  const sheet = ensureTab_(TAB.suggestions, ['Status', 'Category', 'Description Contains', 'Times Seen', 'Uncategorized Now', 'Suggested On']);
  const existing = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getValues() : [];
  const kept = existing.filter((r) => String(r[0]).trim());               // approved / dismissed history
  const known = new Set(existing.map((r) => String(r[2]).trim().toLowerCase()));
  const rules = ctx.autocatContains;
  const list = ruleSuggestions(ctx.txns, rules, ctx.categories, ctx.today)
    .filter((s) => !kept.some((r) => String(r[2]).trim().toLowerCase() === s.keyword.toLowerCase() ||
      String(r[2]).trim().toLowerCase().indexOf(s.keyword.toLowerCase() + ' ') === 0 ||
      String(r[2]).trim().toLowerCase().indexOf(s.keyword.toLowerCase() + ',') === 0));
  const pending = list.map((s) => ['', s.category, s.keyword, s.count, s.uncategorized, ctx.today]);
  const all = kept.concat(pending);
  sheet.getRange(2, 1, Math.max(sheet.getLastRow() - 1, 1), 6).clearContent();
  if (all.length) sheet.getRange(2, 1, all.length, 6).setValues(all);
  const fresh = list.filter((s) => !known.has(s.keyword.toLowerCase()));
  if (fresh.length) {
    notify_('rules:' + ctx.today, 'rules', `${fresh.length} new AutoCat rule suggestion${fresh.length === 1 ? '' : 's'}`,
      fresh.slice(0, 5).map((s) => `${s.keyword} → ${s.category.trim()}`).join('\n') + '\nApprove them on the Connections tab.');
  }
}

function remindManualAccounts_(ctx) {
  const manual = ctx.accounts.filter((a) => !a.hidden && isManual(a));
  if (!manual.length) return;
  notify_('manual:' + ctx.today.slice(0, 7), 'manual', 'Time to update your manual accounts',
    manual.map((a) => `${a.name.trim()} (last updated ${a.updated ? day_(a.updated) : 'never'})`).join('\n') +
    '\nUpdate them in the app: Connections > Manual entries.');
}

function backupSpreadsheet_() {
  const ss = SpreadsheetApp.getActive();
  const tz = ss.getSpreadsheetTimeZone();
  const folders = DriveApp.getFoldersByName(BACKUP_FOLDER);
  const folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(BACKUP_FOLDER);
  const name = `${ss.getName()} backup ${Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd')}`;
  if (folder.getFilesByName(name).hasNext()) return;
  DriveApp.getFileById(ss.getId()).makeCopy(name, folder);
  const keep = num_(readSettings_()['Backups to keep'], 14);
  const files = [];
  const it = folder.getFiles();
  while (it.hasNext()) files.push(it.next());
  files.filter((f) => f.getName().indexOf(ss.getName() + ' backup ') === 0)
    .sort((a, b) => b.getDateCreated() - a.getDateCreated())
    .slice(keep)
    .forEach((f) => f.setTrashed(true));   // moved to Drive trash, not permanently deleted
}

// ---------- Monthly summary email ----------

function checkMonthlySummary_(ctx) {
  const to = String(ctx.settings['Monthly summary emails'] || '').trim();
  if (!to) return;
  const props = PropertiesService.getScriptProperties();
  const month = addMonths(ctx.today.slice(0, 7), -1);
  const sent = props.getProperty('summarySent');
  if (!sent) { props.setProperty('summarySent', month); return; }
  if (sent >= month || Number(ctx.today.slice(8, 10)) < Math.min(num_(ctx.settings['Monthly summary day'], 3), daysInMonth(ctx.today.slice(0, 7)))) return;
  sendSummary_(ctx, month, to, false);
  props.setProperty('summarySent', month);
}

/** Emails this month so far, only to the owner of the script. */
function sendSampleSummary() {
  const ctx = loadContext_();
  sendSummary_(ctx, ctx.today.slice(0, 7), Session.getEffectiveUser().getEmail(), true);
}

function sendSummary_(ctx, month, to, sample) {
  const mail = summaryEmail(monthlySummary(ctx, month), sample);
  MailApp.sendEmail({ to, subject: mail.subject, body: mail.text, htmlBody: mail.html, name: 'Porter Finances' });
  Logger.log(`Sent "${mail.subject}".`);
}

// ---------- Next year's budget ----------

/** Adds next year's 12 month columns to the Categories tab, copied from this year. Does nothing if they exist. */
function createNextYearBudget_(ctx) {
  if (!yes_(ctx.settings['Create next year\'s budget'])) return;
  const year = Number(ctx.today.slice(0, 4)) - (ctx.today.slice(5, 7) === '01' ? 1 : 0);   // in January, the year that just ended
  const sheet = ctx.ss.getSheetByName(TAB.categories);
  const lastCol = sheet.getLastColumn(), lastRow = sheet.getLastRow();
  const months = (vals) => vals.map((h) => (h instanceof Date ? Utilities.formatDate(h, ctx.tz, 'yyyy-MM') : ''));
  const have = months(sheet.getRange(1, 1, 1, lastCol).getValues()[0]);
  const want = (y) => Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`);
  if (want(year + 1).every((k) => have.includes(k))) return;
  const first = have.indexOf(`${year}-01`) + 1;
  if (!first || want(year).some((k, i) => have[first - 1 + i] !== k) || first + 11 !== lastCol) {
    throw new Error(`Could not add the ${year + 1} budget: the last 12 columns on the Categories tab are not January to December ${year}. Add the columns by hand.`);
  }
  const short = lastCol + 12 - sheet.getMaxColumns();
  if (short > 0) sheet.insertColumnsAfter(sheet.getMaxColumns(), short);
  const from = sheet.getRange(1, first, lastRow, 12);
  const dest = sheet.getRange(1, lastCol + 1, lastRow, 12);
  from.copyTo(dest, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  const values = from.getValues().slice(1);
  sheet.getRange(2, lastCol + 1, lastRow - 1, 12).setValues(values);
  sheet.getRange(1, lastCol + 1, 1, 12).setFormulaR1C1('=EOMONTH(R[0]C[-1],0)+1');
  for (let i = 0; i < 12; i++) sheet.setColumnWidth(lastCol + 1 + i, sheet.getColumnWidth(first + i));
  widenFilter_(sheet, lastCol + 12);
  SpreadsheetApp.flush();
  const now = months(sheet.getRange(1, lastCol + 1, 1, 12).getValues()[0]);
  const same = JSON.stringify(sheet.getRange(2, lastCol + 1, lastRow - 1, 12).getValues()) === JSON.stringify(values);
  if (now.join() !== want(year + 1).join() || !same) throw new Error(`The ${year + 1} budget columns were added but do not match ${year}. Check the Categories tab.`);
  notify_('budgetyear:' + (year + 1), 'budget', `Your ${year + 1} budget is ready`,
    `Each month was copied from ${year}. Change any amounts on the Categories tab, then set the year on the Yearly Budget and Monthly Budget tabs.`);
}

/** Stretches the tab's filter to a new last column, keeping any filters that are on. */
function widenFilter_(sheet, lastCol) {
  const filter = sheet.getFilter();
  if (!filter) return;
  const r = filter.getRange();
  if (r.getLastColumn() >= lastCol) return;
  const on = [];
  for (let c = r.getColumn(); c <= r.getLastColumn(); c++) {
    const rule = filter.getColumnFilterCriteria(c);
    if (rule) on.push([c, rule.copy().build()]);
  }
  filter.remove();
  const wide = sheet.getRange(r.getRow(), r.getColumn(), r.getNumRows(), lastCol - r.getColumn() + 1).createFilter();
  on.forEach((x) => wide.setColumnFilterCriteria(x[0], x[1]));
}

// ---------- Notifications ----------

/**
 * Sends an alert to the phone (Pushover) and/or email, and logs it on the Alerts tab.
 * key: alerts with the same key are sent once, or again after opts.repeatDays.
 */
function notify_(key, type, title, message, opts) {
  opts = opts || {};
  const log = ensureTab_(TAB.alerts, ['When', 'Type', 'Title', 'Message', 'Key']);
  if (key) {
    const last = lastAlertTime_(log, key);
    if (last && (!opts.repeatDays || Date.now() - last < opts.repeatDays * 86400000)) return false;
  }
  const settings = readSettings_();
  const props = PropertiesService.getScriptProperties();
  const users = String(props.getProperty('pushoverUser') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const token = props.getProperty('pushoverToken');
  const quiet = inQuietHours_(settings['Quiet hours']);
  let sent = false;
  if (token && users.length) {
    users.forEach((user) => {
      try {
        const res = UrlFetchApp.fetch('https://api.pushover.net/1/messages.json', {
          method: 'post', muteHttpExceptions: true,
          payload: {
            token, user, title: 'Finances: ' + title, message: message.slice(0, 1000),
            url: opts.url || APP_URL, url_title: 'Open Finances', priority: quiet ? '-1' : '0',
          },
        });
        sent = sent || res.getResponseCode() === 200;
      } catch (e) {
        console.error('Pushover: ' + e);   // no connection: the email below goes out instead
      }
    });
  }
  if (!sent || yes_(settings['Also email alerts'])) {
    MailApp.sendEmail({
      to: Session.getEffectiveUser().getEmail(), subject: 'Finances: ' + title,
      body: message + '\n\nOpen the Finances app: ' + (opts.url || APP_URL),
    });
    sent = true;
  }
  if (type !== 'test') {
    log.insertRowAfter(1);
    log.getRange(2, 1, 1, 5).setValues([[new Date(), type, title, message, key || '']]);
    if (log.getLastRow() > 501) log.deleteRows(502, log.getLastRow() - 501);   // keep the newest 500
    if (key && alertTimes_) alertTimes_.set(key, Date.now());
  }
  return sent;
}

let alertTimes_ = null;   // key -> newest time, read once per run
function lastAlertTime_(log, key) {
  if (!alertTimes_) {
    alertTimes_ = new Map();
    const n = log.getLastRow() - 1;
    if (n > 0) {
      log.getRange(2, 1, n, 5).getValues().forEach((r) => {
        if (r[4] && !alertTimes_.has(r[4])) alertTimes_.set(r[4], new Date(r[0]).getTime());
      });
    }
  }
  return alertTimes_.get(key) || 0;
}

function inQuietHours_(spec) {
  const m = quietHours(spec);
  if (!m) return false;
  const h = Number(Utilities.formatDate(new Date(), SpreadsheetApp.getActive().getSpreadsheetTimeZone(), 'H'));
  const from = m[0], to = m[1];
  return from > to ? (h >= from || h < to) : (h >= from && h < to);
}

// ---------- Reading the sheet ----------

function loadContext_() {
  const ss = SpreadsheetApp.getActive();
  const tz = ss.getSpreadsheetTimeZone();
  const txSheet = ss.getSheetByName(TAB.tx);
  const values = txSheet.getDataRange().getValues();
  const head = values[0].map(String);
  const col = {
    id: head.indexOf('Transaction ID'), date: head.indexOf('Date'), desc: head.indexOf('Description'),
    full: head.indexOf('Full Description'), amount: head.indexOf('Amount'), account: head.indexOf('Account'),
    category: head.indexOf('Category'), added: head.indexOf('Date Added'), note: head.indexOf('Note'),
    number: head.indexOf('Account #'), reviewed: head.indexOf('Reviewed'), ask: head.indexOf('Ask'),
  };
  const seenDates = new Map();   // formatDate is slow; the same few hundred dates repeat
  const key = (d) => {
    if (!(d instanceof Date)) return '';
    const ms = d.getTime();
    if (!seenDates.has(ms)) seenDates.set(ms, Utilities.formatDate(d, tz, 'yyyy-MM-dd'));
    return seenDates.get(ms);
  };
  const txns = [];
  for (let r = 1; r < values.length; r++) {
    const v = values[r];
    const date = key(v[col.date]);
    const amount = Number(v[col.amount]);
    if (!date || !isFinite(amount) || v[col.amount] === '') continue;
    txns.push({
      row: r + 1,
      id: col.id < 0 ? '' : String(v[col.id] || ''),
      date, amount,
      desc: String(v[col.desc] || ''),
      fullDesc: col.full < 0 ? '' : String(v[col.full] || ''),
      account: String(v[col.account] || ''),
      number: col.number < 0 ? '' : maskNumber(v[col.number]),
      category: String(v[col.category] || ''),
      note: col.note < 0 ? '' : String(v[col.note] || ''),
      reviewed: col.reviewed >= 0 && !!String(v[col.reviewed] || '').trim(), ask: col.ask >= 0 && !!String(v[col.ask] || '').trim(),
      added: col.added >= 0 && v[col.added] instanceof Date ? v[col.added].getTime() : null,
    });
  }

  // Categories, with each month's budget ("Sep 2026" columns).
  const cv = ss.getSheetByName(TAB.categories).getDataRange().getValues();
  const ch = cv[0].map(String);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthCols = [];
  cv[0].forEach((h, i) => {
    let k = '';
    if (h instanceof Date) k = Utilities.formatDate(h, tz, 'yyyy-MM');
    else {
      const m = /^([A-Za-z]{3})\w*\s+(\d{4})$/.exec(String(h).trim());
      const mi = m ? MONTHS.indexOf(m[1][0].toUpperCase() + m[1].slice(1, 3).toLowerCase()) : -1;
      if (mi >= 0) k = m[2] + '-' + String(mi + 1).padStart(2, '0');
    }
    if (k) monthCols.push({ k, i });
  });
  const ci = (n) => ch.indexOf(n);
  const categories = [];
  const catTypes = {};
  for (let r = 1; r < cv.length; r++) {
    const name = String(cv[r][ci('Category')] || '');
    if (!name.trim()) continue;
    const budgets = {};
    monthCols.forEach((m) => { budgets[m.k] = Math.abs(Number(cv[r][m.i]) || 0); });
    const c = {
      name, type: String(cv[r][ci('Type')] || '').trim(), group: String(cv[r][ci('Group')] || '').trim(),
      hidden: /^(hide|true|yes|x)$/i.test(String(cv[r][ci('Hide From Reports')] || '').trim()), budgets,
    };
    categories.push(c);
    catTypes[name] = c.type;
  }

  // Accounts: Tiller's list on the right-hand side of the Accounts tab.
  const av = ss.getSheetByName(TAB.accounts).getDataRange().getValues();
  const ah = av[0].map(String);
  const R = (n) => ah.lastIndexOf(n);
  const accounts = [];
  for (let r = 1; r < av.length; r++) {
    const a = av[r];
    const name = String(a[R('Account')] || '');
    if (!name.trim()) continue;
    const cls = String(a[R('Class')] || '');
    const type = String(a[R('Type')] || '').toLowerCase();
    const liability = /liab/i.test(cls) || (!cls && /credit|loan|mortgage/.test(type));
    const raw = Number(a[R('Last Balance')]) || 0;
    accounts.push({
      id: String(a[R('Account Id')] || ''), name,
      number: maskNumber(a[R('Account #')]), institution: String(a[R('Institution')] || '').trim(), type,
      group: String(a[R('Group')] || '').trim() || defaultGroup(type, liability),
      hidden: /^(hide|true|yes|x)$/i.test(String(a[R('Hide')] || '').trim()),
      balance: liability ? -Math.abs(raw) : raw,
      updated: key(a[R('Last Update')]),
    });
  }

  // AutoCat "Description Contains" values, to avoid suggesting rules that already exist.
  const autoSheet = ss.getSheetByName(TAB.autocat);
  let autocatContains = [];
  if (autoSheet) {
    const av2 = autoSheet.getDataRange().getValues();
    const di = av2[0].map(String).indexOf('Description Contains');
    if (di >= 0) autocatContains = av2.slice(1).flatMap((r) => ruleTexts(r[di]));
  }

  return {
    ss, tz, txSheet, txHead: head, col, txns, categories, catTypes, accounts, autocatContains,
    settings: readSettings_(), today: Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd'),
  };
}

function readSettings_() {
  const out = {};
  SETTINGS.forEach((s) => { out[s[0]] = s[1]; });
  const sheet = SpreadsheetApp.getActive().getSheetByName(TAB.settings);
  if (!sheet || sheet.getLastRow() < 2) return out;
  sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().forEach((r) => {
    if (String(r[0]).trim() in out && String(r[1]).trim() !== '') out[String(r[0]).trim()] = r[1];
    else if (String(r[0]).trim() in out) out[String(r[0]).trim()] = '';
  });
  return out;
}

function ensureSettingsTab_() {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName(TAB.settings);
  if (!sheet) {
    sheet = ss.insertSheet(TAB.settings);
    sheet.getRange(1, 1, 1, 3).setValues([['Setting', 'Value', 'What it does']]).setFontWeight('bold');
  }
  const have = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues().map((r) => String(r[0]).trim()) : [];
  const missing = SETTINGS.filter((s) => !have.includes(s[0]));
  if (missing.length) {
    const start = sheet.getLastRow() + 1;
    sheet.getRange(start, 2, missing.length, 1).setNumberFormat('@');   // keep values as typed (no date guessing)
    sheet.getRange(start, 1, missing.length, 3).setValues(missing.map((r) => [r[0], String(r[1]), r[2]]));
  }
  sheet.setColumnWidth(1, 280); sheet.setColumnWidth(2, 220); sheet.setColumnWidth(3, 520);
}

function ensureTab_(name, header) {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// ---------- Small helpers ----------

const money_ = (n) => (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const yes_ = (v) => /^(yes|y|true|on)$/i.test(String(v).trim());
/** A setting as a number; "$2,500" is 2500. */
const num_ = (v, d) => { const s = String(v == null ? '' : v).replace(/[$,\s]/g, ''); return s !== '' && isFinite(Number(s)) ? Number(s) : d; };
const ignoreList_ = (v) => String(v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const listNumbers_ = (v) => String(v).split(/[^\d]+/).filter(Boolean).map(Number);
const todayKey_ = () => Utilities.formatDate(new Date(), SpreadsheetApp.getActive().getSpreadsheetTimeZone(), 'yyyy-MM-dd');
const maxAdded_ = (txns) => txns.reduce((m, t) => (t.added && t.added > m ? t.added : m), 0);
/** '2026-09-16' -> 'Sep 16' */
function day_(key) {
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return m[Number(key.slice(5, 7)) - 1] + ' ' + Number(key.slice(8, 10));
}
function ordinal_(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }

// =====================================================================
// Pure logic below: plain data in, plain data out. Tested on the Mac.
// Dates are 'YYYY-MM-DD' strings; amounts are negative for charges.
// =====================================================================

function dayNum(key) { const p = key.split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]) / 86400000; }
function daysBetween(a, b) { return Math.round(dayNum(b) - dayNum(a)); }
function addMonths(ym, n) { const p = ym.split('-').map(Number); const d = new Date(Date.UTC(p[0], p[1] - 1 + n, 1)); return d.toISOString().slice(0, 7); }
function daysInMonth(ym) { const p = ym.split('-').map(Number); return new Date(Date.UTC(p[0], p[1], 0)).getUTCDate(); }

/** Merchant name without store numbers, card digits or punctuation. */
function merchantKey(desc) {
  return String(desc).toLowerCase()
    .replace(/[#*]/g, ' ')
    .split(/\s+/).filter((w) => w && !/\d/.test(w)).join(' ')
    .replace(/[^a-z0-9&' ]/g, '').replace(/\s+/g, ' ').trim();
}

function isManual(a) { return a.id.indexOf('manual:') === 0 || (!a.institution && !a.number); }

/** "22 to 7", "22:00 to 7:00" or "10 PM to 7 AM" -> [22, 7]; null when there are no two times. */
function quietHours(spec) {
  const found = [...String(spec || '').matchAll(/(\d{1,2})(?::\d{2})*\s*([ap])?/gi)].slice(0, 2)
    .map((m) => (m[2] ? Number(m[1]) % 12 + (/p/i.test(m[2]) ? 12 : 0) : Number(m[1])));
  return found.length === 2 ? found : null;
}

/** Yodlee writes a card's number "xxxx1234" and Plaid "1234"; both become "xxxx1234". Same rule as the app. */
function maskNumber(v) {
  const n = String(v == null ? '' : v).trim();
  return /^\d{4}$/.test(n) ? 'xxxx' + n : n;
}

/** The group for an account that has none on the Accounts tab. Same rule as the app. */
function defaultGroup(type, liability) {
  if (/credit/.test(type)) return 'Credit cards';
  if (/loan|mortgage/.test(type)) return 'Loans';
  if (/invest|brokerage|retire/.test(type)) return 'Investments';
  if (/depository|checking|savings|cash/.test(type)) return 'Cash';
  return liability ? 'Liabilities' : 'Other';
}

/** Same rules as the app: exact copies are safe; anything that differs (including two different notes) goes to review. */
function findDuplicates(txns) {
  const byId = new Map();
  txns.forEach((t) => {
    if (!t.id) return;
    if (!byId.has(t.id)) byId.set(t.id, []);
    byId.get(t.id).push(t);
  });
  const same = (a, b) => a.date === b.date && a.amount === b.amount && a.account === b.account &&
    a.desc === b.desc && a.fullDesc === b.fullDesc;
  const safe = [], review = [];
  byId.forEach((copies, id) => {
    if (copies.length < 2) return;
    const cats = new Set(copies.map((t) => t.category).filter(Boolean));
    const notes = new Set(copies.map((t) => t.note || '').filter(Boolean));
    const keep = copies.slice().sort((a, b) =>
      (b.category ? 1 : 0) - (a.category ? 1 : 0) ||
      (b.note ? 1 : 0) - (a.note ? 1 : 0) ||
      ((a.added == null ? Infinity : a.added) - (b.added == null ? Infinity : b.added)) ||
      b.row - a.row)[0];
    // The kept copy must hold the note, or deleting the others would lose it.
    const identical = cats.size <= 1 && notes.size <= 1 && (!notes.size || !!keep.note) && copies.every((t) => same(t, copies[0]));
    (identical ? safe : review).push({ id, keep, remove: copies.filter((t) => t !== keep), copies });
  });
  return { safe, review };
}

const sameKey = (t) => [t.date, t.amount.toFixed(2), t.number || t.account, t.desc, t.fullDesc].join('\u0001');

/** Keeps the copies that, with those already removed from the same arrival day, stay within the number of originals. */
function withinLimit(copies, originals, removed, dayOf) {
  if (!removed.length || !dayOf) return copies;
  const used = {};
  removed.forEach((r) => { used[r.addedDay] = (used[r.addedDay] || 0) + 1; });
  return copies.filter((t) => { const d = dayOf(t.added); used[d] = (used[d] || 0) + 1; return used[d] <= originals; });
}

/** Rows of "Removed Duplicates" as shown in the sheet (heading first) -> transactions. */
function parseRemoved(rows) {
  const at = (n) => rows[0].indexOf(n);
  const c = { id: at('Transaction ID'), date: at('Date'), desc: at('Description'), full: at('Full Description'), amount: at('Amount'),
    account: at('Account'), number: at('Account #'), added: at('Date Added') };
  const day = (v) => {
    const s = String(v || '');
    let m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    m = /(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(s);
    return m ? `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : '';
  };
  const get = (r, i) => (i < 0 ? '' : String(r[i] || ''));
  return rows.slice(1).map((r) => {
    const v = get(r, c.amount), n = Number(v.replace(/[^\d.]/g, ''));
    return { id: get(r, c.id), date: day(get(r, c.date)), desc: get(r, c.desc), fullDesc: get(r, c.full), amount: /[-−(]/.test(v) ? -n : n,
      account: get(r, c.account), number: maskNumber(get(r, c.number)), addedDay: day(get(r, c.added)) };
  }).filter((t) => t.date && isFinite(t.amount));
}

/**
 * Re-imported copies: after a bank reconnect Tiller can download old transactions again
 * with new IDs. Within a group of identical transactions (same date, amount, card,
 * description and full description, all with different IDs), copies that arrived a day
 * or more after the first copy, for a transaction already at least minAgeDays old when
 * they arrived, are re-imports. Never more are flagged than there were originals, so
 * genuine repeat purchases survive; copies carrying a note are left alone, and so is the only
 * copy with a category. `removed` holds copies deleted on earlier runs (see parseRemoved): those
 * that arrived on the same day (dayOf turns a time into a day) use up the same limit.
 */
function findReimports(txns, minAgeDays, removed, dayOf) {
  const DAY = 86400000;
  const groups = new Map();
  txns.forEach((t) => {
    if (!t.id || t.added == null) return;
    const k = sameKey(t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  });
  const out = [];
  groups.forEach((list, k) => {
    if (list.length < 2 || new Set(list.map((t) => t.id)).size !== list.length) return;   // same-ID copies are handled elsewhere
    list.sort((a, b) => a.added - b.added);
    const first = list[0].added;
    const originals = list.filter((t) => t.added - first < DAY);
    const p = list[0].date.split('-').map(Number);
    const txDay = Date.UTC(p[0], p[1] - 1, p[2]);
    const later = list.filter((t) => t.added - first >= DAY && (t.added - txDay) / DAY >= minAgeDays && !t.note &&
      (!t.category || originals.some((o) => o.category)));
    const n = Math.min(later.length, originals.length);
    out.push(...withinLimit(later.slice(later.length - n), originals.length, (removed || []).filter((r) => sameKey(r) === k), dayOf));
  });
  return out.concat(findRewordedRefunds(txns, new Set(out), removed, dayOf));
}

/**
 * Refunds that were re-imported with different wording ("ALASKA AIR SEATTLE WA CREDIT" for
 * "ALASKA AIR SEATTLE WA"): same date, amount and card, and the same first five letters. Only
 * money coming in, only copies that arrived a day or more after the first one and two weeks or
 * more after the refund, never more than there were originals, and never a row with a note.
 */
function findRewordedRefunds(txns, skip, removed, dayOf) {
  const DAY = 86400000;
  const startOf = (t) => (t.fullDesc || t.desc).toLowerCase().replace(/[^a-z]/g, '').slice(0, 5);
  const refundKey = (t) => [t.date, t.amount.toFixed(2), t.number || t.account, startOf(t)].join('\u0001');
  const groups = new Map();
  txns.forEach((t) => {
    if (!t.id || t.added == null || t.amount <= 0 || skip.has(t) || t.id.indexOf('split:') === 0) return;
    if (startOf(t).length < 5) return;
    const k = refundKey(t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  });
  const out = [];
  groups.forEach((list, k) => {
    if (list.length < 2 || new Set(list.map((t) => t.id)).size !== list.length) return;
    list.sort((a, b) => a.added - b.added);
    const first = list[0].added;
    const originals = list.filter((t) => t.added - first < DAY);
    const texts = new Set(originals.map((t) => t.fullDesc));
    const later = list.filter((t) => t.added - first >= DAY && t.added / DAY - dayNum(t.date) >= 14 && !t.note && !texts.has(t.fullDesc) &&
      (!t.category || originals.some((o) => o.category)));
    out.push(...withinLimit(later.slice(Math.max(0, later.length - originals.length)), originals.length, (removed || []).filter((r) => refundKey(r) === k), dayOf));
  });
  return out;
}

/** [9, 8, 7, 3] -> [{from: 7, count: 3}, {from: 3, count: 1}], bottom row first. */
function rowRuns(rows) {
  const runs = [];
  rows.slice().sort((a, b) => b - a).forEach((r) => {
    const last = runs[runs.length - 1];
    if (last && last.from === r + 1) { last.from = r; last.count++; } else runs.push({ from: r, count: 1 });
  });
  return runs;
}

/** IDs in `before` that are not in `after` and were not removed on purpose. */
function missingIds(before, after, gone) {
  const left = new Map();
  after.concat(gone).forEach((id) => left.set(id, (left.get(id) || 0) + 1));
  return before.filter((id) => {
    const n = left.get(id) || 0;
    if (n) { left.set(id, n - 1); return false; }
    return !!id;
  });
}

/** One row per removed transaction: rows that match in everything but the "Removed on" time keep the newest. */
function uniqueLogRows(rows) {
  const seen = new Set();
  const out = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const cells = rows[i].slice(1);
    if (!cells.some((c) => String(c).trim())) continue;
    const k = cells.join('\u0001');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(rows[i]);
  }
  return out.reverse();
}

/** Charges with different IDs that look like the same purchase twice (last 30 days). */
function findNearDuplicates(txns, today, minAmount) {
  // Split rows (split:<ID>[n]) are parts of one purchase, never a double charge.
  const recent = txns.filter((t) => t.amount < 0 && Math.abs(t.amount) >= minAmount && t.id && t.id.indexOf('split:') !== 0 && daysBetween(t.date, today) <= 30);
  const groups = new Map();
  recent.forEach((t) => {
    const k = t.account + '|' + t.amount.toFixed(2) + '|' + merchantKey(t.desc);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  });
  const pairs = [];
  groups.forEach((list) => {
    list.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i], b = list[i + 1];
      if (a.id !== b.id && daysBetween(a.date, b.date) <= 3) pairs.push({ a, b });
    }
  });
  return pairs;
}

/** Matches an account against an ignore list of last-4 digits or exact names. */
function isIgnored(a, ignore) {
  const digits = String(a.number || '').replace(/\D/g, '');
  const name = a.name.trim().toLowerCase();
  return (ignore || []).some((x) => (/^\d{3,}$/.test(x) ? digits.endsWith(x) : name === x));
}

/**
 * Cards and bank accounts in regular use (10+ transactions in the 60 days before their newest one)
 * whose newest transaction is `minDays` or more days old, while the account itself still updates
 * (a stale account already gets the "stopped updating" alert). Investment accounts, whose activity
 * is naturally irregular, and hidden, manual and ignored accounts are skipped.
 * Transactions are matched to the account by account number, or by name when there is none.
 */
function quietAccounts(accounts, txns, today, ignore, minDays) {
  const out = [];
  accounts.forEach((a) => {
    if (a.hidden || isManual(a) || isIgnored(a, ignore)) return;
    if (a.type && !/credit|checking|savings/i.test(a.type)) return;
    if (!a.updated || daysBetween(a.updated, today) >= 7) return;
    const mine = txns.filter((t) => (a.number ? t.number === a.number : t.account.trim() === a.name.trim()) && t.date);
    if (!mine.length) return;
    const last = mine.reduce((m, t) => (t.date > m ? t.date : m), '');
    const recent = mine.filter((t) => daysBetween(t.date, last) <= 60).length;
    const days = daysBetween(last, today);
    if (recent >= 10 && days >= minDays) out.push({ name: a.name.trim(), number: a.number, institution: a.institution, last, days });
  });
  return out;
}

/**
 * How often each account usually updates, from Balance History rows [{ d, id }] of the last
 * 90 days: { [id]: { gap, outages } }. gap = usual days between updates (1 = daily, 7 = weekly,
 * at most 14); outages = times in the last 60 days it went 2+ days past that and came back.
 * Needs 6+ update days. Same as updateRhythm in app.js; keep the two in step.
 */
function updateRhythm(rows, today) {
  const t = dayNum(today);
  const byId = new Map();
  rows.forEach((r) => {
    if (!r.d || !r.id) return;
    const n = dayNum(r.d);
    if (!(n <= t && n > t - 90)) return;
    if (!byId.has(r.id)) byId.set(r.id, new Set());
    byId.get(r.id).add(n);
  });
  const out = {};
  byId.forEach((set, id) => {
    const ds = [...set].sort((a, b) => a - b);
    if (ds.length < 6) return;
    const gaps = ds.slice(1).map((d, i) => d - ds[i]);
    const mid = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
    const gap = Math.min(14, Math.max(1, mid));
    out[id] = { gap, outages: gaps.filter((g, i) => g >= gap + 2 && ds[i + 1] > t - 60).length };
  });
  return out;
}

/** 'ok', 'check' (a day late) or 'fix' (stopped), judged by the account's own rhythm; the app's accountStatus. */
function accountStatus(days, gap) {
  if (days >= 9999) return 'fix';
  if (!gap) return days <= 2 ? 'ok' : days < 7 ? 'check' : 'fix';
  if (days <= gap) return 'ok';
  return days >= gap + 2 ? 'fix' : 'check';
}

/**
 * Banks with accounts behind their usual update rhythm (only accounts shown on Balances),
 * and which ones: [{ name, days, total, level: 'check'|'fix', outages, stale: [{ label, days }] }].
 * Without rhythm (or for an account with too little history) the old rule: 3+ days late, 7+ stopped.
 */
function connectionProblems(accounts, today, ignore, rhythm) {
  rhythm = rhythm || {};
  const banks = new Map();
  accounts.filter((a) => !a.hidden && !isManual(a) && !isIgnored(a, ignore)).forEach((a) => {
    const name = a.institution || a.name.trim();
    if (!banks.has(name)) banks.set(name, { name, days: 0, total: 0, level: 'check', outages: 0, stale: [] });
    const b = banks.get(name);
    const days = a.updated ? daysBetween(a.updated, today) : 9999;
    const r = rhythm[a.id] || {};
    b.total++;
    b.outages = Math.max(b.outages, r.outages || 0);
    const status = accountStatus(days, r.gap);
    if (status === 'ok') return;
    if (status === 'fix') b.level = 'fix';
    b.days = Math.max(b.days, days);
    const digits = String(a.number || '').replace(/\D/g, '');
    b.stale.push({ label: a.name.trim() + (digits ? ` (${digits})` : ''), days });
  });
  return [...banks.values()].filter((b) => b.stale.length);
}

const SKIP_TYPES = /^(transfer|income)$/i;

/**
 * Monthly bills and subscriptions: a merchant charged at most twice a month,
 * in at least 3 of the last 4 complete months (or 2 in a row for new ones).
 */
function findRecurring(txns, today, catTypes) {
  const thisMonth = today.slice(0, 7);
  const byKey = new Map();
  txns.forEach((t) => {
    if (t.amount >= 0) return;
    if (t.category && SKIP_TYPES.test(catTypes[t.category] || '')) return;
    if (daysBetween(t.date, today) > 400) return;
    const k = merchantKey(t.desc);
    if (k.length < 3) return;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(t);
  });
  const out = [];
  byKey.forEach((list, k) => {
    list.sort((a, b) => a.date.localeCompare(b.date));
    const perMonth = new Map();
    list.forEach((t) => { const m = t.date.slice(0, 7); perMonth.set(m, (perMonth.get(m) || 0) + 1); });
    if ([...perMonth.values()].some((n) => n > 2)) return;              // shops you visit often, not bills
    const last4 = [1, 2, 3, 4].map((n) => addMonths(thisMonth, -n));
    const hits = last4.filter((m) => perMonth.has(m)).length;
    const last = list[list.length - 1];
    const recentDays = list.slice(-3).map((t) => Number(t.date.slice(8, 10))).sort((a, b) => a - b);
    const bill = {
      key: k, name: last.desc, account: last.account, lastAmount: last.amount, lastId: last.id, lastDate: last.date,
      day: recentDays[Math.floor(recentDays.length / 2)], amounts: list.map((t) => t.amount), dates: list.map((t) => t.date),
      months: perMonth.size, firstDate: list[0].date, perMonth,
    };
    if (hits >= 3) out.push(Object.assign(bill, { established: true }));
    else if (perMonth.size === 2 && list.length === 2 && addMonths(list[0].date.slice(0, 7), 1) === list[1].date.slice(0, 7)) {
      out.push(Object.assign(bill, { established: false }));
    }
  });
  return out;
}

/** Late bills, price changes on fixed-price bills, and new subscriptions. */
function billAlerts(txns, today, catTypes) {
  const thisMonth = today.slice(0, 7);
  const alerts = [];
  findRecurring(txns, today, catTypes).forEach((b) => {
    if (b.established) {
      // Late: 6+ days past its usual date, not paid in that month or up to 12 days early, and paid the
      // month before. Last month counts for 15 days, so a bill due on the 28th is caught in the new month.
      [addMonths(thisMonth, -1), thisMonth].forEach((m) => {
        const due = `${m}-${String(Math.min(b.day, daysInMonth(m))).padStart(2, '0')}`;
        const past = daysBetween(due, today);
        const paid = b.dates.some((d) => d >= m + '-01' || (d < due && daysBetween(d, due) <= 12));
        if (past >= 6 && (m === thisMonth || past <= 15) && !paid && b.perMonth.has(addMonths(m, -1))) alerts.push({ kind: 'late', bill: b, month: m });
      });
      const a = b.amounts;
      if (a.length >= 4 && daysBetween(b.lastDate, today) <= 10) {
        const prev = a.slice(-4, -1);
        const stable = Math.max.apply(null, prev) - Math.min.apply(null, prev) <= 0.5;
        const was = prev[prev.length - 1];
        const diff = Math.abs(b.lastAmount - was);
        if (stable && diff > Math.max(1, Math.abs(was) * 0.03)) alerts.push({ kind: 'price', bill: b, previous: was });
      }
    } else if (daysBetween(b.firstDate, today) <= 70 && daysBetween(b.lastDate, today) <= 10) {
      const [x, y] = b.amounts;
      const d1 = Number(b.firstDate.slice(8, 10)), d2 = Number(b.lastDate.slice(8, 10));
      if (Math.abs(x - y) <= Math.abs(x) * 0.05 && Math.abs(d1 - d2) <= 4) alerts.push({ kind: 'new', bill: b });
    }
  });
  return alerts;
}

/** The middle amount of a bill's charges before the newest one. */
function usualAmount(amounts) {
  const a = (amounts.length > 1 ? amounts.slice(0, -1) : amounts).map(Math.abs).sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}

/**
 * New charges since the watermark: large ones, and first-ever merchants. Charges more than two weeks
 * old are left out: they come from a newly linked or reconnected account, dozens at a time.
 */
function newChargeAlerts(txns, watermark, opts) {
  const seenBefore = new Set();
  const fresh = [];
  txns.forEach((t) => {
    if (t.added != null && t.added > watermark) fresh.push(t);
    else seenBefore.add(merchantKey(t.desc));
  });
  const payment = /\b(payment|autopay|transfer|xfer|pmt)\b/i;
  const large = [], newMerchant = [];
  fresh.forEach((t) => {
    if (t.amount >= 0) return;
    if (t.category && SKIP_TYPES.test(opts.catTypes[t.category] || '')) return;
    if (!t.category && payment.test(t.desc)) return;
    const k = merchantKey(t.desc);
    const known = seenBefore.has(k);
    seenBefore.add(k);
    if (opts.today && daysBetween(t.date, opts.today) > 14) return;
    // Regular bills are expected, unless this one is far above its usual amount.
    if (opts.recurring.has(k) && Math.abs(t.amount) <= opts.recurring.get(k) * 1.5) return;
    if (Math.abs(t.amount) >= opts.large) large.push(t);
    else if (Math.abs(t.amount) >= opts.newMin && k && !known) newMerchant.push(t);
  });
  return { large, newMerchant };
}

/**
 * Categories on pace to go over this month. Bills (recurring charges) count as-is;
 * everything else is projected from the pace so far. Categories in `aside` are paid from savings, so they are skipped.
 * `carried` is what each carry-over category brings in from earlier months.
 */
function budgetPacing(txns, categories, today, recurringKeys, aside, carried) {
  const month = today.slice(0, 7);
  const day = Number(today.slice(8, 10));
  const days = daysInMonth(month);
  const onPace = [], over = [];
  categories.forEach((c) => {
    if (c.hidden || !/expense/i.test(c.type) || (aside && aside.has(c.name))) return;
    const extra = (carried && carried.get(c.name)) || 0, budget = (c.budgets[month] || 0) + extra;
    if (!budget && !extra) return;
    let fixed = 0, variable = 0;
    txns.forEach((t) => {
      if (t.category !== c.name || t.date.slice(0, 7) !== month) return;
      if (recurringKeys.has(merchantKey(t.desc))) fixed -= t.amount; else variable -= t.amount;
    });
    const spent = fixed + variable;
    const projected = fixed + Math.max(variable, 0) / day * days;
    if (spent >= budget + 10) over.push({ name: c.name, budget, spent });
    else if (projected >= budget + 10) onPace.push({ name: c.name, budget, spent, projected });
  });
  onPace.sort((a, b) => (b.projected - b.budget) - (a.projected - a.budget));
  over.sort((a, b) => (b.spent - b.budget) - (a.spent - a.budget));
  return { onPace, over };
}

/**
 * Budget brought into a month, by category name, for the "Carry-over categories" setting: what was
 * left (or overspent) since January. Starts over each January. Must match carriedIn in the app's insights.js.
 */
function carriedIn(txns, categories, settings, month) {
  const names = new Set(String(settings['Carry-over categories'] || '').split(';').map((n) => n.trim().toLowerCase()).filter(Boolean));
  const out = new Map(), from = month.slice(0, 4) + '-01';
  if (!names.size || month === from) return out;
  const aside = paidFromSavings(categories, settings['Monthly summary: savings targets']);
  categories.forEach((c) => {
    if (c.hidden || !/expense/i.test(c.type) || aside.has(c.name) || !names.has(c.name.trim().toLowerCase())) return;
    let left = 0;
    for (let m = from; m < month; m = addMonths(m, 1)) left += c.budgets[m] || 0;
    out.set(c.name, left);
  });
  txns.forEach((t) => { if (out.has(t.category) && t.date.slice(0, 7) >= from && t.date.slice(0, 7) < month) out.set(t.category, out.get(t.category) + t.amount); });
  out.forEach((v, k) => out.set(k, Math.round(v * 100) / 100));
  return out;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function weekday(key) { return new Date(key + 'T00:00:00Z').getUTCDay(); }
function shiftDays(key, n) { return new Date(Date.parse(key + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10); }

/** Regular bills expected in the next `days` days and not paid yet, soonest first. */
function billsAhead(txns, today, catTypes, days) {
  const end = shiftDays(today, days - 1), out = [];
  findRecurring(txns, today, catTypes).forEach((b) => {
    if (!b.established || daysBetween(b.lastDate, today) > 45) return;
    [today.slice(0, 7), addMonths(today.slice(0, 7), 1)].forEach((m) => {
      const due = `${m}-${String(Math.min(b.day, daysInMonth(m))).padStart(2, '0')}`;
      if (due < today || due > end) return;
      const times = Math.max.apply(null, [addMonths(m, -1), addMonths(m, -2)].map((x) => b.perMonth.get(x) || 0));
      const paid = b.dates.filter((d) => d.slice(0, 7) === m).length;
      // A bill charged twice a month counts until both have come.
      if (times > 1 ? paid >= times : paid || b.dates.some((d) => d < due && daysBetween(d, due) <= 12)) return;
      out.push({ name: b.name, date: due, amount: usualAmount(b.amounts.slice(-4)) });
    });
  });
  return out.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
}

/** The weekly phone alert: what's left this month (the Budget screen's number), bills ahead, and what to review. */
function weeklySummary(ctx) {
  const month = ctx.today.slice(0, 7), day = Number(ctx.today.slice(8, 10)), left = daysInMonth(month) - day + 1;
  const aside = paidFromSavings(ctx.categories, ctx.settings['Monthly summary: savings targets']);
  const carried = carriedIn(ctx.txns, ctx.categories, ctx.settings, month);
  const mine = new Set(ctx.categories.filter((c) => !c.hidden && /expense/i.test(c.type) && !aside.has(c.name)).map((c) => c.name));
  let budget = 0, spent = 0, week = 0;
  ctx.categories.forEach((c) => { if (mine.has(c.name)) budget += (c.budgets[month] || 0) + (carried.get(c.name) || 0); });
  const since = shiftDays(ctx.today, -7);
  ctx.txns.forEach((t) => {
    if (!mine.has(t.category) || t.date > ctx.today) return;
    if (t.date.slice(0, 7) === month) spent -= t.amount;
    if (t.date >= since && t.date < ctx.today) week -= t.amount;
  });
  const usd = (v) => '$' + Math.round(Math.abs(v)).toLocaleString('en-US'), rest = budget - spent;
  const days = `${left} day${left === 1 ? '' : 's'} to go`;
  const title = !budget ? `${usd(spent)} spent this month` : rest >= 0 ? `${usd(rest)} left this month` : `${usd(rest)} over budget this month`;
  const lines = [`Spent ${usd(spent)}${budget ? ` of ${usd(budget)}` : ''}, ${days}. Last 7 days: ${week < 0 ? '-' : ''}${usd(week)}.`];
  const bills = billsAhead(ctx.txns, ctx.today, ctx.catTypes, 7);
  if (bills.length) {
    lines.push(`Bills this week: ${bills.slice(0, 6).map((b) => `${b.name.split(',')[0].trim()} ${usd(b.amount)} (${WEEKDAYS[weekday(b.date)]})`).join(', ')}${bills.length > 6 ? ` and ${bills.length - 6} more` : ''}.`);
  } else lines.push('No regular bills expected this week.');
  // The same count as the app's review queue, over the months the app loads.
  const months13 = addMonths(month, -12), lastJan = Number(month.slice(0, 4)) - 1 + '-01';
  const start = lastJan >= '2026-01' && lastJan < months13 ? lastJan : months13;
  const queue = ctx.txns.filter((t) => t.date.slice(0, 7) >= start && ((!t.category && !t.reviewed) || t.ask)).length;
  if (queue) lines.push(`${queue} transaction${queue === 1 ? '' : 's'} to review.`);
  return { title, message: lines.join('\n'), bills, queue, budget, spent, week };
}

/** Work expenses (last 12 months) not yet covered by reimbursements, oldest first. */
function reimbursementsOutstanding(txns, expenseCat, reimbCat, today, waitDays) {
  const norm = (s) => String(s || '').trim().toLowerCase();
  const exp = norm(expenseCat), reimb = norm(reimbCat);
  if (!exp) return { overdue: [], total: 0 };
  const byDate = (a, b) => a.date.localeCompare(b.date);
  const credits = txns.filter((t) => t.amount > 0 && norm(t.category) && (norm(t.category) === reimb || norm(t.category) === exp)).sort(byDate);
  const expenses = txns.filter((t) => t.amount < 0 && norm(t.category) === exp).sort(byDate).map((t) => Object.assign({}, t, { owed: -t.amount }));
  // Each repayment covers the oldest open expense from the year before it (or up to 30 days after,
  // for one that posts late), so a repayment for last year's trip never pays for this year's.
  credits.forEach((c) => {
    let left = c.amount;
    expenses.forEach((t) => {
      const age = daysBetween(t.date, c.date);
      if (left < 0.005 || t.owed < 0.005 || age > 365 || age < -30) return;
      const used = Math.min(left, t.owed);
      t.owed -= used; left -= used;
    });
  });
  const open = expenses.filter((t) => t.owed >= 0.005 && daysBetween(t.date, today) <= 365);
  const overdue = open.filter((t) => daysBetween(t.date, today) >= waitDays);
  return { overdue, total: open.reduce((s, t) => s + t.owed, 0) };
}

/**
 * AutoCat rules worth adding: a merchant seen 3+ times in the last year, always
 * given the same budget category, and not already covered by an AutoCat rule.
 */
function ruleSuggestions(txns, autocatContains, categories, today) {
  const valid = new Set(categories.map((c) => c.name));
  const byKey = new Map();
  txns.forEach((t) => {
    if (daysBetween(t.date, today) > 365) return;
    const k = merchantKey(t.desc);
    if (k.length < 3) return;
    if (!byKey.has(k)) byKey.set(k, { cats: new Map(), uncategorized: 0, sample: t.desc, full: t.fullDesc });
    const g = byKey.get(k);
    if (t.category) g.cats.set(t.category, (g.cats.get(t.category) || 0) + 1);
    else g.uncategorized++;
  });
  const recent = txns.filter((t) => t.category && daysBetween(t.date, today) <= 365)
    .map((t) => ({ desc: t.desc.toLowerCase(), category: t.category }));
  const out = [];
  byKey.forEach((g, k) => {
    if (g.cats.size !== 1) return;
    const [category, count] = [...g.cats][0];
    if (count < 3 || !valid.has(category)) return;
    if (autocatContains.some((r) => k.indexOf(r) >= 0 || String(g.sample).toLowerCase().indexOf(r) >= 0)) return;
    const keyword = ruleKeyword(g.sample, g.full);
    if (keyword.length < 4 || out.some((s) => s.keyword.toLowerCase() === keyword.toLowerCase())) return;
    // The rule must really match this merchant, and nothing filed under another category.
    const hits = recent.filter((t) => t.desc.indexOf(keyword.toLowerCase()) >= 0);
    if (hits.length < 3 || hits.some((t) => t.category !== category)) return;
    out.push({ keyword, category, count: hits.length, uncategorized: g.uncategorized });
  });
  return out.sort((a, b) => b.count - a.count).slice(0, 20);
}

/**
 * The part of a description that names the merchant, copied exactly so an AutoCat rule matches it:
 * no city, no commas, and nothing from the first store or card number on. Card feeds put the
 * merchant in the first 25 characters of the full description and the city after that.
 */
function ruleKeyword(desc, full) {
  let name = String(desc);
  const lead = String(full || '').slice(0, 25).trim().replace(/\s+/g, ' ');
  if (String(full || '').length > 25 && name.toLowerCase().indexOf(lead.toLowerCase()) === 0) name = name.slice(0, lead.length);
  name = name.split(',')[0];
  const m = /^(.*?)(?:\s+\S*[\d#]\S*.*)?$/.exec(name);
  return (m ? m[1] : name).replace(/[\s#*-]+$/, '').trim();
}

/** An AutoCat cell holds one text, or several in quotes separated by commas. */
function ruleTexts(cell) {
  const v = String(cell || '').trim().toLowerCase();
  const quoted = v.match(/"[^"]+"/g);
  return (quoted ? quoted.map((q) => q.slice(1, -1).trim()) : [v]).filter(Boolean);
}

/** "A = 1 = 2; B = 3 = 4" -> [['A', '1', '2'], ['B', '3', '4']] */
function settingParts(v) {
  return String(v || '').split(';').map((p) => p.split('=').map((x) => x.trim())).filter((p) => p.length === 3 && p.every(Boolean));
}

/** "Travel = 1234 = 2,000; …" -> [{ name, digits, target }]. Same rule as the app (`parseTargets`): an amount that isn't a number counts as 0. */
function savingsTargets(v) {
  return String(v || '').split(';').map((p) => p.split('=').map((x) => x.trim())).filter((p) => p.length >= 3 && p[0] && /^\d{3,}$/.test(p[1]))
    .map((p) => ({ name: p[0], digits: p[1], target: Number(p[2].replace(/[$,%\s]/g, '')) || 0 }));
}

/**
 * The spending categories paid from savings, as a Map of category name to target name: the category or its
 * group has the same name as a savings target (such as Travel). Their budget is money set aside, not spending.
 * Same rule as the app (`fundOf`).
 */
function paidFromSavings(categories, targets) {
  const low = (v) => String(v || '').trim().toLowerCase();
  const list = savingsTargets(targets), out = new Map();
  categories.filter((c) => !c.hidden && /expense/i.test(c.type)).forEach((c) => {
    const t = list.find((x) => low(x.name) === low(c.name) || low(x.name) === low(c.group));
    if (t) out.set(c.name, t.name);
  });
  return out;
}

/** Every number in the monthly email. `month` is 'YYYY-MM'. Balances are today's. */
function monthlySummary(ctx, month) {
  const set = ctx.settings;
  // The exact name first; a name that differs only by spaces still finds its category.
  const exact = new Map(ctx.categories.map((c) => [c.name, c])), trimmed = new Map(ctx.categories.map((c) => [c.name.trim(), c]));
  const types = { get: (name) => exact.get(name) || trimmed.get(String(name).trim()) };
  const aside = paidFromSavings(ctx.categories, set['Monthly summary: savings targets']);
  const year = month.slice(0, 4);
  const spentBy = new Map(), asideBy = new Map();
  let income = 0, spending = 0, asideSpent = 0, yearNet = 0, loose = 0, looseTotal = 0;
  ctx.txns.forEach((t) => {
    if (t.date.slice(0, 4) !== year || t.date.slice(0, 7) > month) return;
    const inMonth = t.date.slice(0, 7) === month;
    const c = types.get(t.category);
    if (!c) { if (inMonth) { loose++; looseTotal += t.amount; } return; }
    if (c.hidden) return;
    if (/income/i.test(c.type)) { yearNet += t.amount; if (inMonth) income += t.amount; }
    else if (/expense/i.test(c.type)) {
      yearNet += t.amount;
      if (inMonth && aside.has(c.name)) {
        const g = aside.get(c.name);
        asideSpent -= t.amount; asideBy.set(g, (asideBy.get(g) || 0) - t.amount);
      } else if (inMonth) { spending -= t.amount; spentBy.set(c, (spentBy.get(c) || 0) - t.amount); }
    }
  });
  const shown = ctx.categories.filter((c) => !c.hidden && !aside.has(c.name));
  const carried = carriedIn(ctx.txns, ctx.categories, set, month);   // empty unless a category carries over
  const budgetOf = (c) => (c.budgets[month] || 0) + (carried.get(c.name) || 0);
  const budget = (re) => shown.filter((c) => re.test(c.type)).reduce((s, c) => s + budgetOf(c), 0);
  const min = num_(set['Monthly summary: overspent minimum ($)'], 250);
  const over = shown.filter((c) => /expense/i.test(c.type))
    .map((c) => ({ name: c.name.trim(), budget: budgetOf(c), spent: spentBy.get(c) || 0 }))
    .map((c) => Object.assign(c, { over: c.spent - c.budget })).filter((c) => c.over >= 0.01)
    .sort((a, b) => b.over - a.over);
  const big = over.filter((c) => c.over >= min), small = over.filter((c) => c.over < min);

  const live = ctx.accounts.filter((a) => !a.hidden);
  const byDigits = (d) => live.filter((a) => String(a.number || '').replace(/\D/g, '').endsWith(d) && /^\d{3,}$/.test(d));
  const digits = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
  const sum = (list) => list.reduce((s, a) => s + a.balance, 0);
  // Money moved into a savings account: bank transfers in, less transfers back out. Trades and card payments don't count.
  const targets = savingsTargets(set['Monthly summary: savings targets']).map(({ name, digits: d, target }) => {
    const moves = ctx.txns.filter((t) => t.date.slice(0, 7) === month && t.number.replace(/\D/g, '').endsWith(d) &&
      /transfer/i.test((types.get(t.category) || {}).type || '') && !/brokerage|credit card/i.test(t.category));
    const put = moves.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0);
    const out = -moves.filter((t) => t.amount < 0).reduce((s, t) => s + t.amount, 0);
    return { name, digits: d, target, put, out, added: put - out, met: put - out >= target - 0.5, found: byDigits(d).length > 0 };
  });
  const cards = live.filter((a) => /credit card/i.test(a.group));
  const used = new Set();
  const people = settingParts(set['Monthly summary: card allowances']).map(([name, category, d]) => {
    const mine = digits(d).flatMap((x) => byDigits(x)).filter((a) => cards.includes(a) && !used.has(a));
    mine.forEach((a) => used.add(a));
    const c = types.get(category);
    return { name, allowance: c ? budgetOf(c) : 0, cards: mine.map((a) => ({ name: a.name.trim(), owed: -a.balance })), owed: -sum(mine) };
  });
  const quietDays = num_(set['Quiet account alert (days)'], 5);
  const others = cards.filter((a) => !used.has(a) && Math.abs(a.balance) >= 0.005).map((a) => ({ name: a.name.trim(), owed: -a.balance }));
  return {
    month, today: ctx.today, income, spending, net: income - spending - asideSpent, yearNet,
    aside: [...asideBy].map(([name, spent]) => ({ name, spent })).filter((x) => Math.abs(x.spent) >= 0.5), asideSpent,
    budgetIncome: budget(/income/i), budgetSpending: budget(/expense/i), min, big, small,
    smallTotal: small.reduce((s, c) => s + c.over, 0), loose, looseTotal, targets,
    savings: sum([...new Set(digits(set['Monthly summary: savings accounts']).flatMap(byDigits))]),
    travel: set['Monthly summary: travel account'] === '' || set['Monthly summary: travel account'] == null ? null : sum(byDigits(String(set['Monthly summary: travel account']).trim())),
    investments: sum(live.filter((a) => /^investments$/i.test(a.group))), netWorth: sum(live),
    people, others, owed: -sum(cards),
    stuck: quietDays ? quietAccounts(ctx.accounts, ctx.txns, ctx.today, ignoreList_(set['Ignore accounts for connection alerts']), quietDays) : [],
  };
}

/** Turns the numbers into the email: { subject, html, text }. */
function summaryEmail(m, sample) {
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const name = MONTHS[Number(m.month.slice(5, 7)) - 1], year = m.month.slice(0, 4);
  const when = (k) => `${MONTHS[Number(k.slice(5, 7)) - 1]} ${Number(k.slice(8, 10))}, ${k.slice(0, 4)}`;
  const f = (n) => (Math.round(n) < 0 ? '-$' : '$') + String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const INK = '#1f2a30', MUTED = '#5b666c', LINE = '#dde2e4', RED = '#a3341f', GREEN = '#22663f';
  const html = [], text = [];
  const cell = (v, i, o) => `<td style="padding:7px 0 7px ${i ? 14 : 0}px;border-bottom:1px solid ${LINE};font-size:15px;color:${o.color && i === o.last ? o.color : INK};${i ? 'text-align:right;white-space:nowrap;' : ''}${o.bold ? 'font-weight:600;' : ''}">${esc(v)}</td>`;
  const row = (cells, o) => ({ cells, o: Object.assign({ last: cells.length - 1 }, o) });
  const section = (title, head, rows, after) => {
    html.push(`<h2 style="font-size:18px;margin:30px 0 6px;color:${INK}">${esc(title)}</h2><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">`);
    if (head) html.push('<tr>' + head.map((h, i) => `<th style="font-size:13px;font-weight:500;color:${MUTED};padding:4px 0 4px ${i ? 14 : 0}px;text-align:${i ? 'right' : 'left'};border-bottom:1px solid ${LINE}">${esc(h)}</th>`).join('') + '</tr>');
    rows.forEach((r) => html.push('<tr>' + r.cells.map((c, i) => cell(c, i, r.o)).join('') + '</tr>'));
    html.push('</table>');
    text.push('', title.toUpperCase());
    rows.forEach((r) => text.push(r.cells.map((c, i) => (head && head[i] && i ? head[i] + ' ' : '') + c).join('  |  ')));
    (after || []).forEach((a) => {
      html.push(`<p style="font-size:13px;color:${MUTED};margin:6px 0 0">${esc(a)}</p>`);
      text.push(a);
    });
  };
  const say = (lead, rest) => {
    html.push(`<p style="font-size:15px;line-height:1.5;margin:0 0 8px;color:${INK}">${lead ? `<b>${esc(lead)}</b> ` : ''}${esc(rest)}</p>`);
    text.push((lead ? lead + ' ' : '') + rest);
  };

  const gap = m.spending - m.budgetSpending;
  say(Math.round(gap) > 0 ? `You spent ${f(gap)} more than budgeted in ${name}.` : `You spent ${f(-gap)} less than budgeted in ${name}.`,
    m.aside.length ? `Income was ${f(m.income)} and spending was ${f(m.spending)}, plus ${m.aside.map((x) => `${f(x.spent)} for ${x.name}`).join(' and ')} that comes out of savings. Cash flow was ${f(m.net)}.`
      : `Income was ${f(m.income)} and spending was ${f(m.spending)}, so cash flow was ${f(m.net)}.`);
  say('', `Credit card balances total ${f(m.owed)}. Savings total ${f(m.savings)}.`);
  if (m.targets.length) {
    say('', m.targets.map((t) => `The ${t.name} target was ${t.met ? 'met' : 'missed'}.`).join(' '));
  }
  if (m.loose) say('', `${m.loose} transaction${m.loose === 1 ? '' : 's'} (${f(m.looseTotal)}) had no budget category and ${m.loose === 1 ? 'is' : 'are'} not counted here.`);
  m.stuck.forEach((q) => say('', `No ${q.name} transactions have arrived since ${when(q.last)}, so some spending may be missing.`));

  section('Budget', ['', 'Budget', 'Actual', 'Difference'], [
    row(['Income', f(m.budgetIncome), f(m.income), (m.income >= m.budgetIncome ? '+' : '') + f(m.income - m.budgetIncome)], { color: m.income >= m.budgetIncome ? GREEN : RED }),
    row(['Spending', f(m.budgetSpending), f(m.spending), f(Math.abs(gap)) + (gap > 0 ? ' over' : ' under')], { color: gap > 0 ? RED : GREEN }),
    ...m.aside.map((x) => row([`${x.name}, from savings`, '', f(x.spent), ''])),
  ]);
  section('Cash flow', null, [
    row([`${name}${sample ? ' so far' : ''}`, f(m.net)], { color: m.net < 0 ? RED : GREEN }),
    row([sample || m.month.slice(5) !== '12' ? `${year} so far` : `${year}, full year`, f(m.yearNet)], { color: m.yearNet < 0 ? RED : GREEN }),
  ]);
  if (m.targets.length) {
    section('Savings targets', ['', 'Target', 'Added', 'Result'],
      m.targets.map((t) => row([t.name, f(t.target), f(t.added), t.met ? 'Met' : 'Missed'], { color: t.met ? GREEN : RED })),
      m.targets.filter((t) => t.out >= 0.5).map((t) => `${t.name}: ${f(t.put)} was moved in and ${f(t.out)} was moved out.`)
        .concat(m.targets.filter((t) => !t.found).map((t) => `${t.name}: no account ending ${t.digits} was found. Check the Automation Settings tab.`)));
  }
  if (m.big.length || m.small.length) {
    const rows = m.big.map((c) => row([c.name, f(c.budget), f(c.spent), f(c.over)], { color: RED }));
    if (m.small.length) rows.push(row([`${m.big.length ? 'All other overspent categories' : 'All overspent categories'} (${m.small.length})`, '', '', f(m.smallTotal)], { color: RED, bold: true }));
    section(`Overspent by ${f(m.min)} or more`, ['Category', 'Budget', 'Spent', 'Over'], rows);
  }
  const stand = [row(['Savings total', f(m.savings)])];
  if (m.travel != null) stand.push(row(['Travel savings, included above', f(m.travel)]));
  stand.push(row(['Investments', f(m.investments)]), row(['Net worth', f(m.netWorth)], { bold: true }));
  section('Where you stand', null, stand, [`Balances as of ${when(m.today)}.`]);
  const owed = [];
  m.people.forEach((p) => {
    p.cards.forEach((c) => owed.push(row([c.name, f(c.owed)])));
    owed.push(row([`${p.name}: total against ${f(p.allowance)} monthly allowance`, f(p.owed)], { bold: true }));
    const left = p.owed - p.allowance;
    owed.push(left > 0.5 ? row([`Not covered by ${p.name}'s allowance`, f(left)], { color: RED }) : row([`Covered by ${p.name}'s allowance`, 'Yes'], { color: GREEN }));
  });
  m.others.forEach((c) => owed.push(row([c.name, f(c.owed)])));
  owed.push(row(['All cards together', f(m.owed)], { bold: true }));
  section('Credit cards', ['Card', 'Balance'], owed);

  const title = `${name} money summary`;
  const small = sample ? `SAMPLE, ${name} so far (${when(m.today)})` : `${name} ${year}`;
  return {
    subject: (sample ? 'Sample: ' : '') + `${name} ${year} money summary`,
    text: `${title}\n${small}\n\n${text.join('\n')}`,
    html: `<div style="background:#f3f5f5;font-family:Helvetica,Arial,sans-serif"><div style="max-width:600px;margin:0 auto;background:#ffffff;padding:26px 24px 34px">` +
      `<p style="font-size:13px;color:${MUTED};margin:0 0 4px">${esc(small)}</p><h1 style="font-size:25px;margin:0 0 14px;color:${INK}">${esc(title)}</h1>${html.join('')}</div></div>`,
  };
}
