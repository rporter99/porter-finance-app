// The math behind the Insights tab: plain data in, plain data out, no page access.
// Dates are 'YYYY-MM-DD', months 'YYYY-MM', amounts are negative for charges.
window.Insights = (() => {
  'use strict';

  const START = '2026-01';   // Insights never looks further back than this month

  const pad = (n) => String(n).padStart(2, '0');
  const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
  const daysInMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
  const dayNum = (key) => { const [y, m, d] = key.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400000; };
  const daysBetween = (a, b) => Math.round(dayNum(b) - dayNum(a));
  const monthRange = (a, b) => { const out = []; for (let m = a; m <= b; m = addMonths(m, 1)) out.push(m); return out; };
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  const mean = (a) => (a.length ? sum(a) / a.length : 0);
  const median = (a) => {
    if (!a.length) return 0;
    const s = a.slice().sort((x, y) => x - y), i = Math.floor(s.length / 2);
    return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
  };

  // Same rule as merchantKey in the sheet's automation script.
  const merchantKey = (desc) => String(desc).toLowerCase().replace(/[#*]/g, ' ')
    .split(/\s+/).filter((w) => w && !/\d/.test(w)).join(' ').replace(/[^a-z0-9&' ]/g, '').replace(/\s+/g, ' ').trim();

  // One vendor, however the bank wrote it: "Sp Sunny Candles, Reno, NV" and "Sunny Candles"
  // are both "Sunny Candles". Drops the payment service in front (Shopify's "Sp", Square's "Sq *",
  // Toast's "Tst*"), then the city, phone number and store number after the name.
  // Only for grouping on screen; bills and the automation keep merchantKey.
  const SERVICE = /^\s*(?:(?:sp|sq|tst|py|pp|paypal|ctlp|ane|par|fsp|tcb)\s*\*+\s*|(?:sp|sq|tst)\s+)(?=\S)/i;
  const STATES = 'AL AK AZ AR CA CO CT DC DE FL GA HI IA ID IL IN KS KY LA MA MD ME MI MN MO MS MT NC ND NE NH NJ NM NV NY OH OK OR PA RI SC SD TN TX UT VA VT WA WI WV WY'.split(' ');
  // Payment services with many payees behind one name keep the whole description.
  const MANY = /^(?:paypal|venmo|zelle|cash app|check|a|atm|debit|purchase|payment|transfer)$/i;
  function vendorName(desc) {
    const full = String(desc).trim().replace(/^x ?\d{4}[a-z]?\s+(?=\S)/i, '');   // a store number in front
    let rest = full.replace(SERVICE, '');
    // Toast adds the location after a dash: "Tst* Sunny Diner - Reno".
    if (/^\s*(?:tst|par)\s*\*/i.test(full)) rest = rest.replace(/^([^,]{4,}?)\s*-\s+[^,]*/, '$1');
    const text = rest === full ? full : rest[0].toUpperCase() + rest.slice(1);
    const parts = text.split(',').map((p) => p.trim());
    let head = parts[0];
    if (/^a$/i.test(head) && /^\*/.test(parts[1] || '')) head = parts[1].replace(/^\*\s*/, '');   // "A, *somecharity"
    if (MANY.test(head)) return text;
    // Refunds read "Name City, ST, Credit", with no comma before the city.
    if (parts.length === 3 && /^credit$/i.test(parts[2]) && STATES.includes(parts[1].toUpperCase())) head = head.replace(/\s+\S+$/, '') || head;
    // "BIG STORE #0123 RENO NV": no commas, so the store or phone number ends the name.
    const end = parts.length === 1 && / ([A-Za-z]{2})$/.exec(head);
    if (parts.length === 1) head = head.replace(/^(\D{4,}?)\s*#\d.*$/, '$1');
    if (end && STATES.includes(end[1].toUpperCase())) {
      const cut = /^(\D{4,}?)\s+\S*\d/.exec(head);
      if (cut) head = cut[1];
    }
    // Order, store and phone numbers at the end.
    const name = head.replace(/\*/g, ' ').replace(/([a-z]{4})#/gi, '$1 #').split(/\s+/).filter((w, i) => i === 0 || !/\d|x-x|www\.|\.com\/|^amzn|^[a-z][a-z-]*\.[a-z][a-z-]{2,}$/i.test(w)).join(' ').replace(/[\s*#:-]+$/, '');
    return name.replace(/[^A-Za-z0-9]/g, '').length >= 3 ? name : text;
  }
  function vendorKey(desc) {
    const name = vendorName(desc).toLowerCase().replace(/^www[. ]/, '').replace(/[ ,]+(?:inc|llc|ltd)\.?$/, '').replace(/[. ]com$/, '');
    return name.replace(/[^a-z0-9&]/g, '') || merchantKey(desc) || String(desc);
  }

  // National chains that bill under several names. [pattern on the cleaned name, name to show]
  const CHAINS = [
    [/^wholefds\b|^whole foods\b/i, 'Whole Foods'], [/^starbucks\b/i, 'Starbucks'], [/^shell(?: oil.*)?$/i, 'Shell'],
    [/^chipotle\b/i, 'Chipotle'], [/^panda express\b/i, 'Panda Express'], [/^five guys\b/i, 'Five Guys'],
    [/^costco (?:whse|wholesale)\b/i, 'Costco'], [/^(?:www )?costco(?:[. ]com)?$/i, 'Costco.com'], [/^nordstrom(?:\.com| direct.*)?$/i, 'Nordstrom'],
    [/^target(?:\.com| plus| t)?$/i, 'Target'], [/^hudson(?: st| news)?$/i, 'Hudson'],
    [/^amazon(?:$| (?:mktpl|mark\b|marketplace|reta)|\.com)/i, 'Amazon'], [/^amazon groce/i, 'Amazon Grocery'],
  ];
  const letters = (t) => String(t).toLowerCase().replace(/[^a-z]/g, '');
  const SAME_COMPANY = /^(?:market|stores?|shop(?:use?)?|online(?:uc)?|ecomm(?:erce)?)$/;

  // Joins the spellings that only make sense side by side. Card networks send a 25-letter name, a
  // 13-letter city and a state; depending on the bank the name is cut at 11, 22, 23 or 25 letters,
  // or the city is run onto it ("Sunny Candles Reno NV"). Returns description -> { key, name }.
  function vendorIndex(descs) {
    const list = [...new Set(descs)], cities = new Set();
    for (const d of list) {
      const p = String(d).split(',').map((x) => x.trim());
      if (p.length === 3 && STATES.includes(p[2].toUpperCase()) && /^[a-z .'-]{4,}$/i.test(p[1])) cities.add(letters(p[1]));
      // "Santa Claritaca": a 13-letter city with the state stuck on.
      if (p.length === 2 && p[1].length === 15 && /^[a-z .'-]+$/i.test(p[1]) && STATES.includes(p[1].slice(-2).toUpperCase())
        && !letters(p[1]).startsWith(letters(p[0].replace(SERVICE, '')).slice(0, 5))) cities.add(letters(p[1].slice(0, 13)));
    }
    // The name alone, when the city was run onto it. cut = the name filled its column.
    const split = (d) => {
      const raw = String(d).trim(), p = raw.split(',').map((x) => x.trim());
      if (MANY.test(p[0])) return { text: raw, cut: false };
      const tail = letters(raw.slice(25));
      if (!raw.slice(0, 25).includes(',') && ((STATES.includes(tail.slice(-2).toUpperCase()) && cities.has(tail.slice(0, -2))) || /^gosq\.com/i.test(raw.slice(25)))) return { text: raw.slice(0, 25).trim(), cut: true };
      const m = /^([^,]+?)(?:,?\s+([a-z]{2})|,\s*[a-z]{1,2},?\s+credit)$/i.exec(raw);
      if (m && (!m[2] || STATES.includes(m[2].toUpperCase()))) {
        const words = m[1].split(/\s+/);
        for (let n = Math.min(3, words.length - 1); n > 0; n--) {
          if (cities.has(letters(words.slice(-n).join('')))) { const text = words.slice(0, -n).join(' '); return { text, cut: text.length >= 22 }; }
        }
      }
      const n = p[0].length;
      const first = vendorName(raw);
      const whole = p.length > 1 && letters(first).slice(-3) === letters(p[0]).slice(-3);   // nothing was dropped from the end
      return { text: raw, cut: whole && (n === 22 || n === 23 || (first.length === 11 && /^x-x/i.test(p[1]) && !/\.com$/i.test(first))) || (p.length === 1 && first.length === 16) };
    };
    const all = new Map(), cut = new Set(), names = new Map();
    for (const d of list) {
      const { text, cut: isCut } = split(d);
      let name = vendorName(text);
      if (isCut) name = name.replace(/\s+(?:in|ll)$/i, '');
      const chain = CHAINS.find(([re]) => re.test(name));
      if (chain) name = chain[1];
      const key = chain ? letters(name) : vendorKey(name) || vendorKey(d);
      all.set(d, key);
      if (!names.has(key)) names.set(key, name);
      if (isCut && !chain) cut.add(key);
    }
    const keys = [...names.keys()].sort(), to = new Map();
    keys.forEach((k, i) => {
      if (k.length < 5) return;
      const rest = [];
      for (let j = i + 1; j < keys.length && keys[j].startsWith(k); j++) {
        const l = keys[j], more = l.slice(k.length);
        const place = cities.has(more) || (more.length >= (cut.has(l) ? 6 : 8) && [...cities].some((c) => c.startsWith(more)))
          || (k.length >= 10 && more.length === 2 && STATES.includes(more.toUpperCase()));
        if (place || SAME_COMPANY.test(more)) { if (!to.has(l)) to.set(l, k); } else rest.push(l);
      }
      // A cut-off name joins the full one only when there is a single candidate.
      if (cut.has(k) && rest.length && !to.has(k) && rest.every((l) => l.startsWith(rest[0]))) to.set(k, rest[0]);
    });
    // Zelle names are typed by hand: long ones that differ by a single letter are one payee.
    const typed = keys.filter((k) => /^zelle.{15,}$/.test(k));
    typed.forEach((k, i) => {
      const twin = typed.slice(0, i).find((o) => o.length === k.length && [...o].filter((ch, n) => ch !== k[n]).length === 1);
      if (twin && !to.has(k)) to.set(k, twin);
    });
    // A cafe that bills as "Sunny Cafe" and "Sunny Coffee", or as "Sunny Cafe" and "Sunny Reno" (its city).
    const CAFE = /(?:cafe|coffee|caffe)$/, bases = new Map();
    keys.filter((k) => CAFE.test(k) && !to.has(k)).forEach((k) => {
      const base = k.replace(CAFE, '');
      if (base.length < 4 || cities.has(base)) return;
      if (!bases.has(base)) bases.set(base, []);
      bases.get(base).push(k);
    });
    bases.forEach((same, base) => {
      const main = same.find((k) => names.get(k).includes("'")) || same[0];   // "Jo's" reads better than "Jos"
      same.forEach((k) => { if (k !== main) to.set(k, main); });
      keys.forEach((k) => { if (!same.includes(k) && !to.has(k) && k.startsWith(base) && cities.has(k.slice(base.length))) to.set(k, main); });
    });
    const end = (k) => { const seen = new Set(); while (to.has(k) && !seen.has(k)) { seen.add(k); k = to.get(k); } return k; };
    const out = new Map();
    all.forEach((k, d) => { const e = end(k); out.set(d, { key: e, name: names.get(e) }); });
    return out;
  }

  // Which account a transaction belongs to: its number, or its name when it has none. A card that was
  // reissued keeps its name but gets a new number, so a number that isn't on the Accounts list
  // counts toward the one open account with the same name.
  function accountKeys(accounts) {
    const known = new Set(accounts.map((a) => a.number)), byName = new Map();
    for (const a of accounts) if (!a.hidden) byName.set(low(a.name), byName.has(low(a.name)) ? null : a);
    return (t) => {
      const now = known.has(t.number) ? null : byName.get(low(t.account));
      return now ? (now.number ? `#${now.number}` : `@${now.name}`) : t.number ? `#${t.number}` : `@${t.account}`;
    };
  }

  // Everything the screens share, worked out once per load.
  // Only visible Expense and Income categories count, the same as the Budget screen.
  function model(data, today) {
    const cats = new Map(data.categories.map((c) => [c.name, c]));
    const kind = (name) => {
      const c = cats.get(name);
      if (!c || c.hidden) return '';
      return /expense/i.test(c.type) ? 'expense' : /income/i.test(c.type) ? 'income' : '';
    };
    const month = today.slice(0, 7);
    let first = month;
    for (const t of data.txns) if (t.date && t.date.slice(0, 7) < first) first = t.date.slice(0, 7);
    if (data.historyFrom && data.historyFrom.slice(0, 7) > first) first = data.historyFrom.slice(0, 7);
    if (first < START) first = START;
    const months = monthRange(first, month);
    const expenses = [], income = {}, byCat = new Map();
    for (const t of data.txns) {
      const m = t.date.slice(0, 7);
      if (m < first || t.date > today) continue;
      const k = kind(t.category);
      if (k === 'income') income[m] = (income[m] || 0) + t.amount;
      if (k !== 'expense') continue;
      expenses.push(t);
      if (!byCat.has(t.category)) byCat.set(t.category, {});
      const row = byCat.get(t.category);
      row[m] = (row[m] || 0) - t.amount;
    }
    const aside = asideCats(data);
    const vendors = vendorIndex(expenses.map((t) => t.desc));
    const vendor = (desc) => vendors.get(desc) || { key: vendorKey(desc), name: vendorName(desc) };
    const vendorNames = new Map([...vendors.values()].map((v) => [v.key, v.name]));
    return { vendor, vendorNames, aside, acct: accountKeys(data.accounts || []), data, today, month, months, done: months.slice(0, -1), cats, kind, expenses, income, byCat, bills: findBills(data.txns, today, kind, cats) };
  }

  // Savings targets from the sheet's settings: "Name = last digits = monthly amount; …".
  // A spending category (or its group) with the same name as a target is paid from that savings
  // account, so it is money already set aside and not part of the month's spending budget.
  const cash = (v) => { const n = Number(String(v).replace(/[$,%\s]/g, '')); return isFinite(n) ? n : 0; };
  const settingRows = (text) => String(text || '').split(';').map((p) => p.split('=').map((x) => x.trim())).filter((p) => p.length >= 3 && p[0]);
  const parseTargets = (text) => settingRows(text).filter((p) => /^\d{3,}$/.test(p[1])).map(([name, digits, amount]) => ({ name, digits, target: cash(amount) }));
  const low = (v) => String(v || '').trim().toLowerCase();
  const fundOf = (data, c) => (data.savings || []).find((s) => low(s.name) === low(c.name) || low(s.name) === low(c.group)) || null;
  // What should go into each savings target in a month: the monthly budget of its categories (such as
  // Travel) when they have one that year, else the target itself. Every target is counted once.
  function savingsPlan(data, month) {
    if (month < START) return [];
    return (data.savings || []).map((g) => {
      const cats = data.categories.filter((c) => /expense/i.test(c.type) && !c.hidden && fundOf(data, c) === g
        && Object.entries(c.budgets || {}).some(([m, v]) => m.startsWith(month.slice(0, 4)) && v));
      return { name: g.name, digits: g.digits, cats, amount: cats.length ? sum(cats.map((c) => c.budgets[month] || 0)) : g.target };
    });
  }
  // The year as budgeted: each month's income less spending less savings, and the running total from
  // $0 on January 1. Same amounts as the card under the Budget photo (plain budgets, no carry-over).
  // Empty unless every month has both an income and a spending budget.
  function yearPlan(data, y) {
    const shown = data.categories.filter((c) => !c.hidden), at = (list, m) => sum(list.map((c) => (c.budgets || {})[m] || 0));
    const income = shown.filter((c) => /income/i.test(c.type)), spending = shown.filter((c) => /expense/i.test(c.type) && !fundOf(data, c));
    let run = 0;
    const points = monthRange(`${y}-01`, `${y}-12`).map((m) => {
      const p = { month: m, income: at(income, m), spending: at(spending, m), saved: sum(savingsPlan(data, m).map((g) => g.amount)) };
      p.left = p.income - p.spending - p.saved;
      p.run = run += p.left;
      return p;
    });
    return points.every((p) => p.income && p.spending) ? points : [];
  }
  // Those months added up from January through the month given; the running total is the last one's.
  function planThrough(points, month) {
    const upTo = points.filter((p) => p.month <= month), add = (k) => sum(upTo.map((p) => p[k]));
    return { income: add('income'), spending: add('spending'), saved: add('saved'), left: add('left'), run: add('left') };
  }
  const asideCats = (data) => new Set(data.categories.filter((c) => /expense/i.test(c.type) && !c.hidden && fundOf(data, c)).map((c) => c.name));
  const endsWith = (number, digits) => String(number || '').replace(/\D/g, '').endsWith(digits);
  // Moved into and out of a savings account in a month. Trades and card payments don't count.
  function movedIn(data, digits, month) {
    const types = new Map(data.categories.map((c) => [c.name, c.type]));
    const moves = data.txns.filter((t) => t.date.startsWith(month) && endsWith(t.number, digits) && /transfer/i.test(types.get(t.category) || '')
      && !/brokerage|credit card/i.test(t.category)).map((t) => t.amount);
    return { in: sum(moves.filter((v) => v > 0)), out: -sum(moves.filter((v) => v < 0)) };
  }
  // What stayed there: transfers in less transfers out. Same rule as the monthly email.
  const savedIn = (data, digits, month) => { const m = movedIn(data, digits, month); return m.in - m.out; };
  // The month's amount has been transferred. Money moved out again later (to pay for a trip, say) doesn't undo it.
  const transferred = (data, digits, month, amount) => amount >= 0.5 && movedIn(data, digits, month).in >= amount - 0.5;

  // Categories whose unused budget rolls into the next month ("Carry-over categories" in the sheet's
  // settings, separated by semicolons). What was left, or overspent, since January is added to the
  // month's budget. It starts over each January, when the new year's budget begins. Money paid from
  // savings has no monthly budget, so it never carries. Follows carriedIn in the automation script.
  const parseCarry = (text) => String(text || '').split(';').map(low).filter(Boolean);
  const carries = (data, c) => (data.carry || []).includes(low(c.name)) && !c.hidden && /expense/i.test(c.type) && !fundOf(data, c);
  function carriedIn(data, c, month) {
    const from = `${month.slice(0, 4)}-01`;
    if (month === from || !carries(data, c)) return 0;
    // Without the whole year loaded the sum would be wrong, so nothing is carried.
    if (data.historyFrom && data.historyFrom.slice(0, 7) > from) return 0;
    let left = 0;
    for (const m of monthRange(from, addMonths(month, -1))) left += (c.budgets && c.budgets[m]) || 0;
    for (const t of data.txns) if (t.category === c.name && t.date.slice(0, 7) >= from && t.date.slice(0, 7) < month) left += t.amount;
    return Math.round(left * 100) / 100;
  }

  const spentIn = (md, name, m) => (md.byCat.get(name) || {})[m] || 0;
  const totalIn = (md, m) => { let s = 0; for (const row of md.byCat.values()) s += row[m] || 0; return s; };
  const budgetOf = (md, name, m) => { const c = md.cats.get(name); return (c && c.budgets && c.budgets[m]) || 0; };
  // A month's budget with anything carried over: what Budget, Forecast and a month on Compare use.
  // Year totals use the plain budgets, since carried money would be counted twice.
  const availableIn = (md, name, m) => { const c = md.cats.get(name); return c ? budgetOf(md, name, m) + carriedIn(md.data, c, m) : 0; };
  const totalBudget = (md, m) => sum(expenseCats(md).map((c) => budgetOf(md, c.name, m)));
  const expenseCats = (md) => [...md.cats.values()].filter((c) => !c.hidden && /expense/i.test(c.type));

  // Merchants charging once or twice a month in at least 3 of the last 4 full months.
  // Follows findRecurring in the automation script; only bills in an Expense category count here.
  function findBills(txns, today, kind, cats) {
    // An old or misspelled category still counts as a payment; only known transfers and income don't.
    const other = (name) => { const c = cats.get(name); return !!c && !/expense/i.test(c.type); };
    const month = today.slice(0, 7);
    const byKey = new Map();
    for (const t of txns) {
      if (t.amount >= 0 || t.date > today || daysBetween(t.date, today) > 400) continue;
      if (other(t.category)) continue;
      const k = merchantKey(t.desc);
      if (k.length < 3) continue;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(t);
    }
    const out = [];
    byKey.forEach((list, key) => {
      list.sort((a, b) => a.date.localeCompare(b.date));
      const per = {};
      for (const t of list) (per[t.date.slice(0, 7)] = per[t.date.slice(0, 7)] || []).push(t);
      if (Object.values(per).some((l) => l.length > 2)) return;
      const last4 = [1, 2, 3, 4].map((n) => addMonths(month, -n)).filter((m) => per[m]);
      if (last4.length < 3) return;
      const categorized = list.filter((t) => kind(t.category) === 'expense');
      if (!categorized.length) return;
      const recent = list.slice(-3);
      out.push({
        key, name: list[list.length - 1].desc, category: categorized[categorized.length - 1].category, list, per,
        count: Math.max(1, Math.round(median(last4.slice(0, 3).map((m) => per[m].length)))),
        day: median(recent.map((t) => Number(t.date.slice(8, 10)))),
        amount: median(recent.map((t) => -t.amount)),
      });
    });
    return out;
  }

  // A bill's expected dates in a month that no payment covers yet. A payment up to 12 days
  // before the date counts, so a bill due on the 1st and paid on the 30th isn't expected twice.
  function unpaidDates(b, month) {
    const before = [1, 2].map((n) => addMonths(month, -n)).find((m) => b.per[m]);
    if (!before) return [];
    const at = (d) => `${month}-${pad(Math.min(Math.max(1, Math.round(d)), daysInMonth(month)))}`;
    if (b.count === 1) {
      const due = at(b.day);
      return b.list.some((t) => t.date.startsWith(month) || (t.date < due && daysBetween(t.date, due) <= 12)) ? [] : [due];
    }
    const paid = (b.per[month] || []).length;
    return b.per[before].slice(0, b.count).map((t) => at(Number(t.date.slice(8, 10)))).slice(paid);
  }

  // Bills still to come this month, those in the next two weeks of next month, and those paid.
  function bills(md) {
    const { month, today } = md;
    const next = addMonths(month, 1);
    const due = [], soon = [], paid = [];
    for (const b of md.bills) {
      // A bill that also skipped last month has probably been cancelled, unless last month's was paid early.
      const last = addMonths(month, -1);
      if (b.per[last] || b.per[month] || !unpaidDates(b, last).length) {
        for (const date of unpaidDates(b, month)) due.push({ ...b, date, late: daysBetween(date, today) > 5 });
      }
      for (const date of unpaidDates(b, next)) if (daysBetween(today, date) <= 14) soon.push({ ...b, date, late: false });
      for (const t of b.per[month] || []) paid.push({ ...b, date: t.date, amount: -t.amount });
    }
    const order = (a, b) => a.date.localeCompare(b.date) || b.amount - a.amount;
    return { due: due.sort(order), soon: soon.sort(order), paid: paid.sort(order) };
  }

  // How spending usually builds up through a month: the average running total, day by day, over
  // this year's finished months (last year's in January). Null until there is one.
  function typicalMonth(md, dim) {
    const same = md.done.filter((m) => m.slice(0, 4) === md.month.slice(0, 4)), base = same.length ? same : md.done.slice(-12);
    if (!base.length) return null;
    const by = Array(dim).fill(0);
    for (const t of md.expenses) {
      if (md.aside.has(t.category) || !base.includes(t.date.slice(0, 7))) continue;
      by[Math.min(dim, Number(t.date.slice(8, 10))) - 1] -= t.amount / base.length;
    }
    let run = 0;
    return { months: base.length, year: base[0].slice(0, 4), cum: by.map((v) => (run += v)) };
  }

  // Where this month's spending will end. It starts at the budget, and what is really spent takes over
  // as the month goes on; on the last day it is the spending itself. Earlier months don't move it,
  // except to tell which bills are still to come.
  function forecast(md, isFixed) {
    const { month, today } = md;
    const dim = daysInMonth(month), day = Number(today.slice(8, 10));
    const billKeys = new Set(md.bills.map((b) => b.key));
    const list = bills(md);
    const recent = md.done.slice(-6);
    const counted = md.expenses.filter((t) => !md.aside.has(t.category));   // trips paid from savings are left out
    const everyday = new Map();   // category -> this month's amounts, regular bills left out
    let latest = 0;
    for (const t of counted) {
      if (!t.date.startsWith(month)) continue;
      latest = Math.max(latest, Number(t.date.slice(8, 10)));
      if (billKeys.has(merchantKey(t.desc))) continue;
      if (!everyday.has(t.category)) everyday.set(t.category, []);
      everyday.get(t.category).push(-t.amount);
    }
    // How far along the spending is. Banks post a few days late, so days with nothing in yet don't
    // count as days without spending; with no spending at all the forecast is exactly the budget.
    const part = latest ? Math.min(day, Math.max(latest, day - 3)) / dim : 0, rest = 1 - part;
    const planned = totalBudget(md, month) > 0;   // with no budget at all, the month's pace is all there is
    const rows = [];
    for (const c of expenseCats(md)) {
      if (md.aside.has(c.name)) continue;
      const budget = availableIn(md, c.name, month), spent = spentIn(md, c.name, month);
      const billsLeft = sum(list.due.filter((b) => b.category === c.name).map((b) => b.amount));
      let reserved = billsLeft, paced = 0;
      if (isFixed(c.name)) {
        // A fixed bill the merchant check can't see (a check, a changing name): expect the usual amount.
        // Not when a known bill already covers this month, such as one paid a few days early.
        const covered = md.bills.some((b) => b.category === c.name && !unpaidDates(b, month).length);
        if (!billsLeft && !covered && Math.abs(spent) < 1 && day < dim) {
          reserved = Math.max(0, median(recent.slice(-3).map((m) => spentIn(md, c.name, m))));
        }
      } else {
        // A purchase bigger than half the month's budget is counted once, not repeated at that pace,
        // and neither is the refund of one.
        paced = Math.max(0, sum((everyday.get(c.name) || []).filter((v) => Math.abs(v) <= Math.max(budget / 2, 50))));
      }
      // What's left of the budget: first the bills still to come, then the rest of the plan, which
      // fades as the days pass. Bills the budget doesn't cover are added as the month goes on.
      const left = Math.max(0, budget - Math.max(0, spent - paced)), bill = Math.min(left, reserved), plan = left - bill;
      const toCome = bill + part * (reserved - bill) + rest * (isFixed(c.name) ? plan : rest * plan + (planned || !part ? paced : paced / part));
      if (!budget && Math.abs(spent) < 0.01 && toCome < 0.5) continue;
      // On the last day the month's total is what was spent; bills that haven't posted are only listed.
      rows.push({ name: c.name, budget, spent, reserved, projected: day === dim ? spent : spent + toCome });
    }
    const total = (k) => sum(rows.map((r) => r[k]));
    const cum = [];
    let run = 0;
    for (let d = 1; d <= day; d++) {
      const key = `${month}-${pad(d)}`;
      for (const t of counted) if (t.date === key) run -= t.amount;
      cum.push(run);
    }
    const budget = total('budget'), spent = total('spent'), reserved = total('reserved');
    return { month, day, dim, rows, budget, spent, projected: total('projected'), reserved, safe: budget - spent - reserved, cum, typical: typicalMonth(md, dim), aside: sum([...md.aside].map((n) => spentIn(md, n, month))), bills: list };
  }

  // Every regular charge with what it costs in a year: monthly bills, plus those that come every few
  // months or once a year. A monthly bill with no charge for a while is listed as maybe stopped.
  const newAmount = (now, was) => Math.abs(now - was) > Math.max(1, was * 0.03);
  // The last time a steady price changed: the same amount twice or more, then a new one.
  function priceChange(list) {
    const v = list.map((t) => -t.amount);
    for (let i = v.length - 1; i >= 2; i--) {
      if (Math.abs(v[i - 1] - v[i - 2]) > 0.5 || !newAmount(v[i], v[i - 1])) continue;
      const after = v.slice(i + 1);
      // One charge far from the old price may be an extra payment, so a big jump has to repeat.
      if (!after.length && Math.abs(v[i] - v[i - 1]) > v[i - 1] * 0.5) return null;
      return after.every((x) => Math.abs(x - v[i]) <= 0.5) ? { from: v[i - 1], to: v[i], date: list[i].date } : null;
    }
    return null;
  }
  // A shop visited about once a month isn't a bill: a bill has a steady amount or a steady day.
  function isRegular(b) {
    const spread = (a) => { const m = median(a); return { m, off: median(a.map((x) => Math.abs(x - m))) }; };
    const last = b.list.slice(-6), amt = spread(last.map((t) => -t.amount)), day = spread(last.map((t) => Number(t.date.slice(8, 10))));
    return amt.off <= amt.m * 0.1 || day.off <= 3;
  }
  function billList(md) {
    const { today, month } = md;
    const active = [], stopped = [];
    const monthly = new Set(md.bills.map((b) => b.key));
    const due = new Map();
    const { due: now, soon } = bills(md);
    for (const b of [...now, ...soon]) if (!due.has(b.key)) due.set(b.key, b.date);
    for (const b of md.bills) {
      if (!isRegular(b)) continue;
      const last = b.list[b.list.length - 1];
      const row = { key: b.key, name: b.name, category: b.category, last: last.date, every: 1, count: b.count, amount: b.amount,
        next: due.get(b.key) || unpaidDates(b, addMonths(month, 1))[0] || '', change: b.count === 1 ? priceChange(b.list) : null };
      // The newest price is what the next one will cost.
      if (row.change) row.amount = row.change.to;
      const vals = b.list.slice(-4).map((t) => -t.amount);
      row.varies = !row.change && Math.max(...vals) - Math.min(...vals) > Math.max(1, b.amount * 0.03);
      row.year = row.amount * b.count * 12;
      if (daysBetween(last.date, today) > 45) stopped.push(row); else active.push(row);
    }
    const byKey = new Map();
    for (const t of md.expenses) {
      if (t.amount >= 0 || md.aside.has(t.category)) continue;   // flights every few months aren't a bill
      const k = merchantKey(t.desc);
      if (k.length < 3 || monthly.has(k)) continue;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(t);
    }
    byKey.forEach((list, key) => {
      list.sort((a, b) => a.date.localeCompare(b.date));
      const gaps = list.slice(1).map((t, i) => daysBetween(list[i].date, t.date)), gap = median(gaps);
      const v = list.map((t) => -t.amount), usual = median(v), last = list[list.length - 1];
      const every = [[2, 55, 67], [3, 83, 99], [6, 170, 196], [12, 350, 380]].find(([, lo, hi]) => gap >= lo && gap <= hi);
      if (!every || gaps.length < (every[0] === 12 ? 1 : 2) || gaps.some((g) => Math.abs(g - gap) > 12)) return;
      if (v.some((x) => Math.abs(x - usual) > usual * (every[0] === 12 ? 0.2 : 0.5)) || daysBetween(last.date, today) > gap + 20) return;
      const next = new Date(Date.parse(last.date + 'T00:00:00Z') + Math.round(gap) * 86400000).toISOString().slice(0, 10);
      const was = v[v.length - 2], steady = v.slice(0, -1).every((x) => Math.abs(x - was) <= 0.5);
      active.push({ key, name: last.desc, category: last.category, last: last.date, every: every[0], count: 1, amount: v[v.length - 1], next: next >= today ? next : '',
        change: steady && newAmount(v[v.length - 1], was) ? { from: was, to: v[v.length - 1], date: last.date } : null,
        varies: !steady, year: v[v.length - 1] * (12 / every[0]) });
    });
    const order = (a, b) => b.year - a.year || a.name.localeCompare(b.name);
    const since = addMonths(month, -11) + '-01';
    return { active: active.sort(order), stopped: stopped.sort(order), year: sum(active.map((b) => b.year)),
      up: active.filter((b) => b.change && b.change.to > b.change.from && b.change.date >= since) };
  }

  // A year in review. Averages and the best and worst months use finished months only.
  function review(md, y) {
    const months = yearMonths(md, y), lastDay = Number(md.today.slice(8, 10)) === daysInMonth(md.month);
    const full = months.filter((m) => m < md.month || lastDay);
    const mine = md.expenses.filter((t) => t.date.startsWith(y));
    const spent = sum(months.map((m) => totalIn(md, m))), income = sum(months.map((m) => md.income[m] || 0));
    const categories = [...md.byCat.keys()].map((name) => ({ name, total: sum(months.map((m) => spentIn(md, name, m))) })).filter((c) => c.total >= 0.5).sort((a, b) => b.total - a.total);
    // Against last year when all of it is loaded; otherwise the second half of the year against the first.
    const prev = compareYear(md, y, 'last', 'cat');
    let changed = null;
    if (prev.ok) changed = { than: String(Number(y) - 1), rows: prev.rows };
    else if (full.length >= 6) {
      const half = Math.floor(full.length / 2), a = full.slice(0, half), b = full.slice(-half);
      changed = { than: '', first: a, second: b, rows: [...md.byCat.keys()].map((name) => {
        const was = mean(a.map((m) => spentIn(md, name, m))), now = mean(b.map((m) => spentIn(md, name, m)));
        return { key: name, name, now, was, diff: now - was };
      }) };
    }
    if (changed) changed.rows = changed.rows.filter((r) => Math.abs(r.diff) >= 10).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
    const vendors = new Map();
    for (const t of mine) {
      const { key, name } = md.vendor(t.desc);
      if (!vendors.has(key)) vendors.set(key, { key, name, total: 0, count: 0 });
      const v = vendors.get(key);
      v.total -= t.amount; if (t.amount < 0) v.count++;
    }
    const byMonth = full.map((m) => ({ month: m, spent: totalIn(md, m) })).sort((a, b) => a.spent - b.spent);
    const hist = (md.data.netHistory || []).filter((p) => p.month.startsWith(y) || p.month === `${Number(y) - 1}-12`);
    const budgeted = full.filter((m) => totalBudget(md, m) > 0);
    return { year: y, months, full: full.length, done: y < md.month.slice(0, 4) || (md.month === `${y}-12` && lastDay), spent, income, saved: income - spent, categories, changed,
      before: prev.ok ? prev.was : null,
      vendors: [...vendors.values()].filter((v) => v.total > 0.5).sort((a, b) => b.total - a.total),
      often: [...vendors.values()].filter((v) => v.count > 1).sort((a, b) => b.count - a.count || b.total - a.total).slice(0, 5),
      biggest: mine.filter((t) => t.amount < 0).sort((a, b) => a.amount - b.amount).slice(0, 5),
      low: byMonth[0] || null, high: byMonth[byMonth.length - 1] || null,
      under: budgeted.filter((m) => totalIn(md, m) < totalBudget(md, m) + 10).length, budgeted: budgeted.length,
      savings: (md.data.savings || []).map((g) => ({ name: g.name, put: sum(months.map((m) => savedIn(md.data, g.digits, m))), target: g.target * months.length })),
      worth: hist.length > 1 ? { from: hist[0], to: hist[hist.length - 1] } : null };
  }

  // ---- Trips. A trip is a name and its dates. Everything spent on those days counts, whatever its
  // category, except regular bills. Single transactions can be added (flights booked earlier) or
  // left out. Categories and budgets never change.
  const TRAVEL = /travel|vacation|\btrips?\b|airfare|airline|flight|hotel|lodging/i;
  // A split transaction keeps the original ID inside "split:<ID>[n]".
  const baseId = (id) => String(id || '').replace(/^split:(.+)\[\d+\]$/, '$1');
  const shiftDays = (key, n) => new Date(Date.parse(key + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  function trip(md, tr, all = []) {
    const added = new Set(tr.added), out = new Set(tr.out);
    const choice = (t) => {
      if (!t.id) return '';
      if (out.has(t.id)) return 'out';
      if (added.has(t.id)) return 'in';
      const b = baseId(t.id);
      return b === t.id ? '' : out.has(b) ? 'out' : added.has(b) ? 'in' : '';
    };
    const other = new Set(all.filter((x) => x !== tr).flatMap((x) => x.added));
    const inOther = (t) => other.has(t.id) || other.has(baseId(t.id)) || all.some((x) => x !== tr && t.date >= x.start && t.date <= x.end);
    const bill = billsAround(md, tr.end.slice(0, 7));
    const before = shiftDays(tr.start, -240), after = shiftDays(tr.end, 4);
    const isTravel = (t) => { const c = md.cats.get(t.category); return !!c && (md.aside.has(c.name) || TRAVEL.test(c.name) || TRAVEL.test(c.group)); };
    const items = [], left = [], maybe = [];
    for (const t of md.data.txns) {
      if (t.date > md.today) continue;
      const pick = choice(t);
      // A category no longer on the Categories tab still counts, so an old trip's total doesn't shrink.
      const spending = md.kind(t.category) === 'expense' || ((!t.category || !md.cats.has(t.category)) && t.amount < 0);
      const during = t.date >= tr.start && t.date <= tr.end;
      if (pick === 'in') { items.push(t); continue; }
      if (!spending) continue;
      if (pick === 'out') { if (during) left.push({ t, why: 'Left out' }); continue; }
      if (during) {
        if (bill.has(merchantKey(t.desc)) && !isTravel(t)) left.push({ t, why: 'Regular bill' }); else items.push(t);
      } else if (!t.id || inOther(t)) continue;
      else if (t.date > tr.end && t.date <= after && !bill.has(merchantKey(t.desc))) maybe.push({ t, why: 'after' });
      else if (t.date >= before && t.date < tr.start && isTravel(t)) maybe.push({ t, why: 'before' });
    }
    const total = -sum(items.map((t) => t.amount));
    const by = new Map();
    let fromSavings = 0;
    for (const t of items) {
      by.set(t.category, (by.get(t.category) || 0) - t.amount);
      if (md.aside.has(t.category)) fromSavings -= t.amount;
    }
    const newest = (a, b) => b.date.localeCompare(a.date) || a.row - b.row;
    const days = daysBetween(tr.start, tr.end) + 1;
    return { items: items.sort(newest), left: left.sort((a, b) => newest(a.t, b.t)), maybe: maybe.sort((a, b) => newest(a.t, b.t)), total, days, perDay: total / days, fromSavings,
      categories: [...by].map(([name, v]) => ({ name, total: v })).filter((c) => Math.abs(c.total) >= 0.005).sort((a, b) => b.total - a.total) };
  }

  // Regular bills as they were around a month (the 4 months ending with it, or starting with it), not
  // as they are today, so a trip's total stays the same after a bill is cancelled.
  function billsAround(md, month) {
    const cache = md.billsAround = md.billsAround || {};
    if (!cache[month]) {
      const asOf = [1, 4].map((n) => `${addMonths(month, n)}-01`).map((d) => (d < md.today ? d : md.today));
      cache[month] = new Set([...new Set(asOf)].flatMap((d) => findBills(md.data.txns, d, md.kind, md.cats)).filter(isRegular).map((b) => b.key));
    }
    return cache[month];
  }

  // Whether everything a trip's total needs is loaded: its dates, the months that show which charges
  // are regular bills, and each transaction added by hand.
  function tripLoaded(data, tr, full) {
    if (full || !data.historyFrom || !data.hasOlder) return true;
    const from = data.historyFrom.slice(0, 7);
    if (tr.start < data.historyFrom || (from > START && addMonths(tr.start.slice(0, 7), -3) < from)) return false;
    if (!tr.added.length) return true;
    const have = new Set(data.txns.flatMap((t) => [t.id, baseId(t.id || '')]));
    return tr.added.every((id) => have.has(id) || have.has(baseId(id)));
  }

  // What is kept on the Trips tab: totals, categories and each charge, as plain text that reads well there.
  function tripRecord(r) {
    const clean = (s) => String(s).replace(/;/g, ',').replace(/\s+/g, ' ').trim(), cents = (v) => Math.round(v * 100) / 100 || 0;
    const lines = r.items.slice().sort((a, b) => a.date.localeCompare(b.date) || b.row - a.row)
      .map((t) => `${t.date} | ${clean(t.desc)} | ${clean(t.category) || 'Needs a category'} | ${cents(-t.amount).toFixed(2)}`);
    let list = lines.join('; ');
    if (list.length > 45000) list = `${list.slice(0, list.lastIndexOf('; ', 45000))}; and more`;   // a cell holds 50,000 characters
    return [cents(r.total), r.days, cents(r.perDay), cents(r.fromSavings), r.items.length,
      r.categories.map((c) => `${clean(c.name) || 'Needs a category'} = ${cents(c.total).toFixed(2)}`).join('; '), list];
  }
  // The same row read back, or null if nothing was saved yet.
  function parseTripRecord(cells) {
    if (typeof cells[0] !== 'number') return null;
    const [total, days, perDay, fromSavings, count, cats, list] = cells, split = (v) => String(v || '').split(';').map((x) => x.trim()).filter(Boolean);
    return { saved: true, total, days: Number(days) || 1, perDay: Number(perDay) || 0, fromSavings: Number(fromSavings) || 0, count: Number(count) || 0, items: [], left: [], maybe: [],
      categories: split(cats).map((x) => { const i = x.lastIndexOf('='); return { name: x.slice(0, i).trim(), total: Number(x.slice(i + 1)) || 0 }; }).filter((c) => c.name),
      list: split(list).map((x) => x.split(' | ')).filter((x) => x.length >= 4).map((x) => ({ date: x[0], desc: x.slice(1, -2).join(' | '), category: x[x.length - 2], spent: Number(x[x.length - 1]) || 0 })) };
  }

  // The months of a year that are loaded, up to this month.
  const yearMonths = (md, y) => md.months.filter((m) => m.startsWith(y));
  const yearsOf = (md) => [...new Set(md.months.map((m) => m.slice(0, 4)))];

  // One month (or a year, 'YYYY') against another, the average of recent months, or the budget.
  // The current one is compared through the same day, so a half month isn't set against a full one.
  function compare(md, month, against, by) {
    if (month.length === 4) return compareYear(md, month, against, by);
    const partial = month === md.month && Number(md.today.slice(8, 10)) < daysInMonth(month);
    const through = partial && against !== 'budget' ? Number(md.today.slice(8, 10)) : 31;
    let base = [];
    if (against === 'last') base = [addMonths(month, -1)];
    if (against === 'year') base = [addMonths(month, -12)];
    if (against === 'avg') base = md.months.filter((m) => m < month).slice(-6);
    base = base.filter((m) => md.months.includes(m));
    const inDays = (d) => Number(d.slice(8, 10)) <= through;
    const c = compareRows(md, by, (d) => d.slice(0, 7) === month && inDays(d), (d) => base.includes(d.slice(0, 7)) && inDays(d), base.length, against === 'budget' ? [month] : []);
    return { ...c, base, through: through < 31 ? through : 0, ok: against === 'budget' || base.length > 0 };
  }

  function compareYear(md, y, against, by) {
    const months = yearMonths(md, y), prev = String(Number(y) - 1);
    const toDate = y === md.month.slice(0, 4) && md.today.slice(5) < '12-31' ? md.today.slice(5) : '';
    if (against === 'budget') {
      // Months without a budget are left out on both sides. This month counts with its full budget.
      const base = months.filter((m) => totalBudget(md, m) > 0);
      return { ...compareRows(md, by, (d) => base.includes(d.slice(0, 7)), () => false, 1, base), base, through: 0, toDate, ok: base.length > 0 };
    }
    const base = yearMonths(md, prev);
    const inDays = (d) => !toDate || d.slice(5) <= toDate;
    // A year that isn't loaded from January can't be set against a full one.
    const c = compareRows(md, by, (d) => d.startsWith(y), (d) => d.startsWith(prev) && inDays(d), 1, []);
    return { ...c, base, through: 0, toDate, ok: base[0] === `${prev}-01` };
  }

  // Spending by category or merchant in two periods. Budget months, if any, fill the second one.
  function compareRows(md, by, isNow, isWas, share, budgetMonths) {
    const rows = new Map();
    const row = (key, name) => { if (!rows.has(key)) rows.set(key, { key, name, now: 0, was: 0 }); return rows.get(key); };
    for (const t of md.expenses) {
      const now = isNow(t.date);
      if (!now && !isWas(t.date)) continue;
      const v = by === 'merchant' ? md.vendor(t.desc) : { key: t.category, name: t.category };
      const r = row(v.key, v.name);
      if (now) r.now -= t.amount; else r.was -= t.amount / share;
    }
    for (const m of budgetMonths) for (const c of expenseCats(md)) { const b = budgetMonths.length === 1 ? availableIn(md, c.name, m) : budgetOf(md, c.name, m); if (b) row(c.name, c.name).was += b; }
    const list = [...rows.values()].map((r) => ({ ...r, diff: r.now - r.was })).filter((r) => Math.abs(r.now) >= 0.5 || Math.abs(r.was) >= 0.5)
      .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
    return { rows: list, now: sum(list.map((r) => r.now)), was: sum(list.map((r) => r.was)) };
  }

  // One category, one merchant, or all spending. span: '' = the last 12 months, 'YYYY' = that year,
  // 'YYYY-MM' = that month, charted among the 12 months around it. `txns`, `total` and `merchants`
  // cover only the span; the chart and the averages cover every month in `points`.
  function trend(md, target, span = '') {
    const at = span.length === 7 ? md.months.indexOf(span) : -1;
    const months = span.length === 4 ? yearMonths(md, span) : at >= 0 && at < md.months.length - 12 ? md.months.slice(Math.max(0, at - 11), Math.max(0, at - 11) + 12) : md.months.slice(-12);
    const part = target.merchant || target.acct;   // part of the spending, so budgets don't apply
    const mine = (t) => (!target.acct || md.acct(t) === target.acct) && (target.merchant ? md.vendor(t.desc).key === target.merchant : target.cat ? t.category === target.cat : true);
    const charted = md.expenses.filter((t) => mine(t) && t.date.slice(0, 7) >= months[0] && t.date.slice(0, 7) <= months[months.length - 1]);
    const txns = at >= 0 ? charted.filter((t) => t.date.startsWith(span)) : charted;
    const spent = {};
    for (const t of charted) spent[t.date.slice(0, 7)] = (spent[t.date.slice(0, 7)] || 0) - t.amount;
    const points = months.map((m) => ({
      month: m, spent: spent[m] || 0,
      budget: part ? 0 : target.cat ? budgetOf(md, target.cat, m) : totalBudget(md, m),
      extra: part || !target.cat ? 0 : availableIn(md, target.cat, m) - budgetOf(md, target.cat, m),   // carried in from earlier months
    }));
    // The month in progress isn't a full month, so it stays out of the averages until its last day.
    const full = points.filter((p) => p.month < md.month || Number(md.today.slice(8, 10)) === daysInMonth(md.month));
    const values = full.map((p) => p.spent);
    const merchants = new Map();
    if (!target.merchant) {
      for (const t of txns) {
        const { key: k, name } = md.vendor(t.desc);
        if (!merchants.has(k)) merchants.set(k, { key: k, name, total: 0, count: 0 });
        const r = merchants.get(k);
        r.total -= t.amount; if (t.amount < 0) r.count++;   // a refund isn't another visit
      }
    }
    // Every category in the span, so the list adds up to the total.
    const inSpan = at >= 0 ? [span] : months;
    const inCat = (name) => (part ? -sum(txns.filter((t) => t.category === name).map((t) => t.amount)) : sum(inSpan.map((m) => spentIn(md, name, m))));
    const categories = target.cat && !target.merchant ? [] : [...md.byCat.keys()].map((name) => ({
      name, total: inCat(name), budget: part ? 0 : sum(inSpan.map((m) => budgetOf(md, name, m))),
    })).filter((r) => Math.abs(r.total) >= 0.5).sort((a, b) => b.total - a.total);
    return {
      points, txns, name: md.vendorNames.get(target.merchant) || '', count: txns.filter((t) => t.amount < 0).length, total: -sum(txns.map((t) => t.amount)), full: full.length, average: mean(values),
      high: full.slice().sort((a, b) => b.spent - a.spent)[0] || null,
      over: full.filter((p) => p.budget && p.spent >= p.budget + p.extra + 10).length, budgeted: full.filter((p) => p.budget).length,
      categories,
      merchants: [...merchants.values()].filter((r) => r.total > 0.5).sort((a, b) => b.total - a.total),
    };
  }

  // Every vendor paid since START, the most money first.
  function vendorList(md, acct = '') {
    const rows = new Map();
    for (const t of md.expenses) {
      if (acct && md.acct(t) !== acct) continue;
      const { key, name } = md.vendor(t.desc);
      if (!rows.has(key)) rows.set(key, { key, name, total: 0, count: 0 });
      const r = rows.get(key);
      r.total -= t.amount; if (t.amount < 0) r.count++;
    }
    return [...rows.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  }

  // Accounts that paid for something since START, the most money first. Newest name wins.
  function accountList(md) {
    const rows = new Map();
    for (const t of md.expenses) {
      const key = md.acct(t);
      if (!rows.has(key)) rows.set(key, { key, total: 0 });
      rows.get(key).total -= t.amount;
    }
    return [...rows.values()].sort((a, b) => b.total - a.total);
  }

  // A usual full month: the average of up to 12 finished months (averages keep yearly bills in).
  function usual(md) {
    const last = md.done.slice(-12);
    return { months: last.length, spent: mean(last.map((m) => totalIn(md, m))), income: mean(last.map((m) => md.income[m] || 0)) };
  }
  const usualFor = (md, name) => mean(md.done.slice(-12).map((m) => spentIn(md, name, m)));

  // A calendar year by month: finished months as they were, then this month's forecast and
  // a usual month for each one after it.
  function year(md, y, fc) {
    const u = usual(md);
    const lastDay = fc.day === fc.dim;
    const points = monthRange(`${y}-01`, `${y}-12`).filter((m) => m >= md.months[0]).map((m) => {
      if (m < md.month) return { month: m, income: md.income[m] || 0, spent: totalIn(md, m), est: false };
      if (m === md.month) {
        const got = md.income[m] || 0;
        return { month: m, income: lastDay ? got : Math.max(got, u.income), spent: fc.projected + (fc.aside || 0), est: !lastDay };
      }
      return { month: m, income: u.income, spent: u.spent, est: true };
    });
    const income = sum(points.map((p) => p.income)), spent = sum(points.map((p) => p.spent));
    const budgets = points.map((p) => sum(expenseCats(md).map((c) => budgetOf(md, c.name, p.month))));
    return { points, income, spent, saved: income - spent, budget: sum(budgets), budgetMonths: budgets.filter(Boolean).length, estimated: points.some((p) => p.est) };
  }

  // Month-end assets and debts from Balance History rows [{ d, id, v }]. An account with no balance
  // yet counts at its first known one, so connecting an account doesn't look like new money.
  function netWorth(accounts, rows, today) {
    const months = monthRange(START, today.slice(0, 7));
    const shown = accounts.filter((a) => !a.hidden);
    const best = new Map(shown.map((a) => [a.id, { by: {}, first: null }]));
    let oldest = '';
    for (const r of rows) {
      const b = best.get(r.id);
      if (!b || !r.d || r.d > today) continue;
      if (!oldest || r.d < oldest) oldest = r.d;
      const m = r.d.slice(0, 7) < START ? '' : r.d.slice(0, 7);
      if (!b.by[m] || b.by[m].d < r.d) b.by[m] = r;
      if (!b.first || r.d < b.first.d) b.first = r;
    }
    if (!oldest) return [];
    const out = months.map((m) => ({ month: m, assets: 0, debts: 0, by: {} }));
    for (const a of shown) {
      const b = best.get(a.id);
      let cur = b.by[''] || b.first;
      months.forEach((m, i) => {
        if (b.by[m]) cur = b.by[m];
        const v = i === months.length - 1 || !cur ? a.balance : cur.v;
        out[i].by[a.id] = Math.abs(v);
        if (a.liability) out[i].debts += Math.abs(v); else out[i].assets += v;
      });
    }
    return out.filter((p) => p.month >= oldest.slice(0, 7)).map((p) => ({ ...p, net: p.assets - p.debts }));
  }

  // ---- Looking ahead: investments, loans and the year end ----

  // "Who = monthly amount = yearly rate %", where who is an account's last digits or its name.
  // A fourth part "work" marks money that never passes through the household budget.
  const parsePlans = (text) => settingRows(text).map(([who, amount, rate, from]) => ({ who, monthly: cash(amount), rate: cash(rate), work: /work/i.test(from || '') }));
  const planFor = (a, plans) => (plans || []).find((p) => (/^\d{3,}$/.test(p.who) ? endsWith(a.number, p.who) : low(p.who) === low(a.name))) || null;
  const monthlyRate = (yearly) => Math.pow(1 + yearly / 100, 1 / 12) - 1;
  const YEARS = 20;

  const isInvestment = (a) => !a.hidden && !a.liability && /invest|retire|brokerage/i.test(a.group);
  // Each investment account by year for 20 years: `v` is the balance, `put` what went in without
  // growth. Contributions land at the end of each month. Accounts with nothing in them are left out.
  function investments(data) {
    const g = data.growth || {}, base = g.rate == null ? 7 : g.rate;
    const list = data.accounts.filter(isInvestment).map((a) => {
      const p = planFor(a, g.invest), monthly = p ? p.monthly : 0, rate = p ? p.rate : base, i = monthlyRate(rate);
      let v = a.balance;
      const pts = [{ v, put: v }];
      for (let m = 1; m <= YEARS * 12; m++) {
        v = v * (1 + i) + monthly;
        if (m % 12 === 0) pts.push({ v, put: a.balance + monthly * m });
      }
      return { a, monthly, rate, work: !!(p && p.work), pts };
    });
    return { list: list.filter((x) => x.a.balance >= 1 || x.monthly).sort((x, y) => y.pts[YEARS].v - x.pts[YEARS].v), empty: list.filter((x) => x.a.balance < 1 && !x.monthly).length };
  }

  // Each debt by year. A loan with a payment and rate is paid down month by month (interest is the
  // yearly rate / 12, as lenders charge it). Anything else stays at today's balance.
  function debts(data) {
    const plans = (data.growth || {}).loans;
    return data.accounts.filter((a) => !a.hidden && a.liability).map((a) => {
      const p = planFor(a, plans), owed = Math.abs(a.balance), pts = [{ v: owed }];
      let v = owed, paidOff = 0;
      for (let m = 1; m <= YEARS * 12; m++) {
        if (p && v > 0) { v = Math.max(0, v * (1 + p.rate / 1200) - p.monthly); if (!v) paidOff = m; }
        if (m % 12 === 0) pts.push({ v });
      }
      return { a, plan: p, paidOff, pts };
    }).sort((x, y) => y.pts[0].v - x.pts[0].v);
  }

  const addUp = (list) => list[0] ? list[0].pts.map((_, i) => ({ v: sum(list.map((x) => x.pts[i].v)), put: sum(list.map((x) => x.pts[i].put || 0)) })) : [];

  // Savings and investments at the end of the year if every month left lands on budget: budgeted
  // income less budgeted spending is saved, work contributions go in on top, and investments grow at
  // their rate. In December it looks at next year. This month counts for the days it has left.
  function yearEnd(md) {
    const { data, month, today } = md;
    const y = month.endsWith('-12') ? String(Number(month.slice(0, 4)) + 1) : month.slice(0, 4);
    const isSaving = (a) => !a.hidden && !a.liability && !isInvestment(a) && (/saving/i.test(a.type) || /saving/i.test(a.name));
    const inv = investments(data).list.map((x) => ({ ...x, v: x.a.balance }));
    let cashNow = sum(data.accounts.filter(isSaving).map((a) => a.balance));
    const start = cashNow + sum(inv.map((x) => x.v));
    const income = [...md.cats.values()].filter((c) => !c.hidden && /income/i.test(c.type));
    const points = [{ month: '', v: start }];
    let budget = 0, work = 0, growth = 0;
    for (const m of monthRange(month, `${y}-12`)) {
      const share = m === month ? 1 - Number(today.slice(8, 10)) / daysInMonth(m) : 1;
      if (share <= 0) continue;
      const inB = sum(income.map((c) => budgetOf(md, c.name, m))), outB = totalBudget(md, m);
      if (!inB || !outB) return { year: y, ok: false, missing: m };
      const left = (inB - outB) * share;
      budget += left;
      cashNow += left;
      for (const x of inv) {
        const g = x.v * (Math.pow(1 + monthlyRate(x.rate), share) - 1), put = x.monthly * share;
        x.v += g + put; growth += g;
        if (x.work) work += put; else cashNow -= put;   // a transfer out of what the budget leaves over
      }
      points.push({ month: m, v: cashNow + sum(inv.map((x) => x.v)) });
    }
    return { year: y, ok: true, start, end: points[points.length - 1].v, budget, work, growth, points };
  }

  // The yearly events plan ("<year> Events" tab): one row per cost under the headings in row 1, and the
  // month table titled "Monthly plan with carryover" somewhere to its right. Everything is found by heading.
  const NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function parseEvents(rows, year, dateKey) {
    const txt = (v) => String(v ?? '').trim(), head = (rows[0] || []).map(txt), col = (n) => head.indexOf(n);
    const at = { event: col('Event'), item: col('Item'), when: col('Event Date'), pay: col('Pay By'), cost: col('Cost'), on: col('Include'), notes: col('Notes') };
    if (at.event < 0 || at.cost < 0 || at.pay < 0) return null;
    const get = (r, c) => (c < 0 ? '' : r[c]);
    const when = (v) => { if (typeof v !== 'number') return txt(v); const k = dateKey(v), m = NAMES[+k.slice(5, 7) - 1], d = +k.slice(8); return d === 1 ? `${m} ${k.slice(0, 4)}` : `${m} ${d}${k.slice(0, 4) === year ? '' : `, ${k.slice(0, 4)}`}`; };
    const items = rows.slice(1).map((r, i) => [r, i + 2]).filter(([r]) => txt(r[at.event])).map(([r, row]) => ({
      row,
      event: txt(r[at.event]), item: txt(get(r, at.item)), when: when(get(r, at.when)),
      pay: txt(r[at.pay]) ? (dateKey(r[at.pay]) || '').slice(0, 7) : '', cost: typeof r[at.cost] === 'number' ? r[at.cost] : null,
      hidden: /hide in app/i.test(txt(get(r, at.notes))),   // still counted in the month table
      on: at.on < 0 || txt(r[at.on]) !== 'No',
    }));
    const months = [], t = rows.findIndex((r) => r.some((v) => txt(v) === 'Monthly plan with carryover'));
    if (t >= 0) {
      const h = (rows[t + 1] || []).map(txt), first = rows[t].findIndex((v) => txt(v) === 'Monthly plan with carryover'), c = (n) => h.indexOf(n, first);
      const m = { start: c('Carried In'), net: c('This Month, With Events'), extra: c('Extra Distribution Needed'), left: c('Carried to Next Month') };
      if (Object.values(m).every((n) => n >= 0)) {
        for (const r of rows.slice(t + 2)) {
          if (typeof r[first] !== 'number') break;
          months.push({ month: dateKey(r[first]).slice(0, 7), ...Object.fromEntries(Object.entries(m).map(([k, n]) => [k, Number(r[n]) || 0])) });
        }
      }
    }
    return { year, cols: at, items, months, extra: months.reduce((n, x) => n + x.extra, 0) };
  }

  // A trip's first and last day out of what the sheet says ("Mar 20", "Aug 3-7", "May 15 to June 30"), or '' when it
  // names no day; and `month`, which also understands "Early March".
  function eventDates(when, year) {
    const mon = (w) => NAMES.findIndex((n) => w.toLowerCase().startsWith(n.toLowerCase())) + 1, two = (n) => String(n).padStart(2, '0');
    const found = [...when.matchAll(/\b((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\.? (\d{1,2})(?!\d)(?:\s*(?:-|–|to)\s*(\d{1,2})(?!\d))?(?:, (\d{4}))?/gi)];
    const days = found.flatMap((m) => [m[2], m[3]].filter(Boolean).map((d) => `${m[4] || year}-${two(mon(m[1]))}-${two(d)}`));
    // "Dec 28 to Jan 2" ends in the next year.
    if (found.length > 1 && !found[1][4] && days[1] < days[0]) days[1] = `${+days[0].slice(0, 4) + 1}${days[1].slice(4)}`;
    if (/before/i.test(when) || !days.length) {
      const m = /before/i.test(when) ? null : /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b(?: (\d{4}))?/i.exec(when);
      return { start: '', end: '', month: m ? `${m[2] || year}-${two(mon(m[1]))}` : '' };
    }
    return { start: days[0], end: days[1] || days[0], month: days[0].slice(0, 7) };
  }
  function eventWhen(start, end, year) {
    const one = (k) => `${NAMES[+k.slice(5, 7) - 1]} ${+k.slice(8)}${k.slice(0, 4) === year ? '' : `, ${k.slice(0, 4)}`}`;
    return !start ? '' : !end || end === start ? one(start) : `${one(start)} to ${one(end)}`;
  }

  return { START, parseEvents, eventDates, eventWhen, parseCarry, carries, carriedIn, tripLoaded, tripRecord, parseTripRecord, billList, review, trip, parseTargets, parsePlans, fundOf, savingsPlan, yearPlan, planThrough, movedIn, savedIn, transferred, accountList, investments, debts, addUp, yearEnd, addMonths, daysInMonth, merchantKey, vendorKey, vendorName, vendorIndex, yearsOf, model, bills, forecast, compare, trend, vendorList, usual, usualFor, year, netWorth, spentIn, budgetOf };
})();
