# Architecture

Porter Finances is a personal-finance web app for two people, installed on their iPhones from Safari ("Add to Home Screen"). It reads and writes a Tiller-powered Google Sheet directly from the phone. There is no server of our own.

## The pieces

```
iPhone (home-screen web app)                 Google                      Google Sheet
┌───────────────────────────┐   OAuth    ┌──────────────┐           ┌──────────────────────┐
│ index.html / styles.css   │──────────▶ │ accounts.    │           │ Transactions         │
│ app.js, insights.js       │ ◀───token─ │ google.com   │           │ Accounts             │
│ sw.js (offline shell)     │            └──────────────┘           │ Categories           │
│ config.js (client ID)     │   Sheets API (read/write, HTTPS)      │ Balance History      │
│                           │──────────────────────────────────────▶│ Alerts, Goals, …     │
└───────────────────────────┘                                       └──────────▲───────────┘
        ▲                                                                      │ hourly / 7 AM
        │ Pushover notification                                     ┌──────────┴───────────┐
        └───────────────────────────────────────────────────────────│ Apps Script          │
                                                                    │ (Automation.gs)      │
                                                                    └──────────────────────┘
```

- **Web app** (`index.html`, `styles.css`, `app.js`, `insights.js`, `config.js`, `sw.js`, `manifest.webmanifest`, `icons/`, `images/`): plain HTML, CSS and JavaScript with no build step and no framework. Hosted as static files on GitHub Pages.
- **Google sign-in**: OAuth redirect flow in the browser. The access token lives in `sessionStorage` only and expires in about an hour; a silent re-sign-in (`prompt=none`) refreshes it. The account's email is kept on the phone as a `login_hint` so the silent sign-in never has to ask which Google account to use.
- **Google Sheets API**: every read and write goes straight from the phone to `sheets.googleapis.com` with the user's token. Nothing is proxied or stored elsewhere.
- **Apps Script automation** (`apps-script/Automation.gs`): pasted by hand into the sheet's script editor. Runs hourly and daily to remove duplicates, watch bank connections, bills, large charges, budgets and so on. Also emails a monthly summary and adds next year's budget columns each December. Sends alerts through Pushover (or email) and logs them to an "Alerts" tab that the app displays.
- **Service worker** (`sw.js`): caches only the app shell (HTML, CSS, JS, icons, photos) so it opens instantly. It never caches sheet data. The cache name (`pf-shell-vNN`) is bumped on every release; when a new version takes over, the app reloads itself once (unless something is mid-edit).

## How the app is organised

`app.js` is one file in a single closure; the only logic outside it is `insights.js`, the math behind the Insights tab. Reading top to bottom:

1. **Config and helpers**: constants, date/number formatting (`toDateKey`, `fmt`, `fmt0`), `esc()` for HTML escaping (every string from the sheet passes through it).
2. **Auth**: `getToken`, `startSignIn`, `handleRedirect`, `rememberAccount`.
3. **Sheet source** (`sheetSource`): `load()` reads everything in a few batched requests and returns a plain data object; the write methods (`setFields`, `setFieldBatch`, `splitTransaction`, `saveGoal`, `deleteDuplicates`, `approveRule`, `updateManualBalance`, …) each re-locate their target row by Transaction ID before writing. A `DEMO_SOURCE` in `demo-data.js` has the same shape for previews.
4. **State**: one `state` object (current tab, filters, open panels, loaded data). `render()` redraws the current tab from state.
5. **Loading**: `loadData()` with the write/load race protection (`trackWrites`, `writeSeq`, `reloadQueued`).
6. **Screens**: `renderHome` (Accounts), `renderBudget` (+ `renderBudgetYear` for editing, `renderBudgetDetail`, `renderChartFull`), `renderInsights` (eight screens: Forecast, Trends, Year, Compare, Net worth, Bills, Review, Trips), `renderTx` (+ hero, controls, list), `renderConnections` (the To do tab, + bank detail). Each builds an HTML string and sets `innerHTML`.
7. **Panels and flows**: transaction panel (category, note, Ask, Split), review queue, goal form, event form, budget form, manual-value form, Face ID lock, pull-to-refresh.
8. **Events**: `bind()` attaches one delegated click handler per screen; `start()` runs the sign-in / sheet-link / lock sequence.

**Going back**: every tap that opens a closer look calls `leaveFor` first, which remembers the page and its scroll position for that tab. The "‹ …" button in the top bar (`goBack`) returns to it, one level at a time. Slide-up panels have their own "‹ Back".

## Data flow for one edit

Tap a transaction → panel opens with its category list → choose a category → `savePanel` updates the in-memory transaction and re-renders immediately → `source.setFields` locates the row by Transaction ID (the sheet gains rows as Tiller fills it), writes the cell(s) with one `values:batchUpdate` → on failure the local change is rolled back and a toast explains. Loads that overlap a write are discarded and re-run after it, so a stale read never undoes a fresh edit.

## How Insights works

`insights.js` exposes `window.Insights`: pure functions that take the loaded data and return numbers. `app.js` draws them as inline SVG and caches the results until the data changes. What-if changes are never saved. The only thing the tab writes is the Trips tab.

- **Forecast**: starts at the month's budget and follows the month's own spending more each day, so with nothing spent it equals the budget. Each category is what's spent, plus regular bills still to come, plus what's left of its budget (fading as days pass), plus this month's pace. A bill is a merchant charging once or twice a month in at least 3 of the last 4 full months. A purchase bigger than half the category's budget counts once. On the last day of the month the total is only what was spent, and bills that haven't posted are listed separately.
- **Average month line**: the second line on the Forecast chart is the running total by day, averaged over the finished months of the year (`forecast().typical`). It is an average, not the year's total, so both lines share one scale.
- **Safe to spend**: the month's budget, less what's spent and the bills still to come.
- **Compare**: the current month is compared through the same day of the other month. Against the budget, it is set against the full month's budget. A year is compared with the year before through the same date, or with the budget of the months so far (this month counts with its full budget).
- **Trends**: one month, a year, or the last 12 months, chosen with one picker (`trend(md, target, span)`). The total and the category, vendor and transaction lists cover the chosen period; the chart and averages cover the charted months. The category list always adds up to the total. The target is all spending, one category, or one vendor picked from a searchable list (`vendorList`). An account can be added to any of them (`accountList`); a reissued card's old number counts toward the open account with the same name (`accountKeys`).
- **Year**: finished months as they were, this month's forecast, then an average month (last 12 full months) for the rest. "Budget by month" (`yearPlan`) is the budget alone: income less spending less savings each month, and the running total from $0 on January 1. Its figures cover one month, the year to date (through the current month) or the whole year. "If you stay on budget" (`yearEnd`) starts from today's savings and investments and adds budgeted income less budgeted spending, work plan contributions and growth, to the end of this year (next year in December).
- **Net worth**: the last balance in each month from Balance History, and live balances for the current month. An account added partway counts at its first balance before that. **Investments** (`investments`) and **Debts** (`debts`) look 20 years ahead, in total and per account, with the contributions, growth, payments and rates on Automation Settings. A debt without a payment set stays at today's balance. These are arithmetic, not predictions.

- **Bills** (`billList`): monthly bills with a steady amount or a steady day, plus charges that come every 2, 3, 6 or 12 months. Each shows its cost a year; On screen, in order: bills that may have stopped (no charge for 45+ days), price increases, then every bill by yearly cost (first ten, with Show all / Show less). A yearly charge shows after it has come twice.
- **Review** (`review`): one year's totals, biggest categories, what changed most, savings, vendors and purchases. "Most visited" is the five vendors with the most charges, online ones included. It opens on last year in January.
- **Trips** (`trip`): everything spent between a trip's first and last day, whatever the category, by the date the bank posted it. Regular bills are left out unless added. Travel charges from up to 240 days before, and anything posted up to 4 days after, are offered but not counted until added. Categories and budgets don't change. Totals, categories and the list of charges are saved on the trip's row on the Trips tab, and read from there once the trip is older than the loaded transactions. A split transaction stays in its trip because IDs are matched by their base ID.

**Carry-over** (`carriedIn`): a category on the "Carry-over categories" setting brings what was left, or overspent, since January into the month's budget. It starts over each January and never applies to a category paid from savings. Budget, Forecast and Compare by month use the larger budget; year totals use the plain one. `carriedIn` in `Automation.gs` must match.

**Paid from savings**: a category whose name or group matches a savings target's name ("Monthly summary: savings targets") is money set aside, not monthly spending. It is left out of the budget total and Forecast and shown under Savings on Budget. The budget plan (the card under the Budget photo and the Edit budget table) counts every savings target once a month (`savingsPlan`): the budget of its category if it has one that year, else the target itself. Left over = income − spending − savings. Trends, Year and Compare still count what was really spent.

Different spellings of one vendor are grouped on screen (`vendorName`, `vendorIndex`); the sheet's descriptions aren't changed.

Only visible Expense and Income categories count, and transactions with no category are left out. Nothing before January 2026 is used (`Insights.START`). A daily cash-balance forecast was left out on purpose because pending charges and card payment timing would make it wrong.

## Security model

- The sheet is private to the two Google accounts. Google sign-in is the real protection; the Face ID lock is a convenience lock on the phone only.
- The public repo contains no sheet ID, account names, numbers, balances or email addresses. The sheet link is pasted once per phone and kept in `localStorage`.
- Content Security Policy allows scripts only from the app itself, connections only to Google's Sheets and token endpoints, and images from the app or https (for optional header photos).
- The app never stores passwords or bank credentials. Tiller holds the bank connections; the app only links out to the Tiller Console.
- Writes are limited to specific cells (Category, Note, Reviewed, Ask, and one category's monthly budgets), trips, an event's name, dates, month paid and cost on the events plan, the carry-over setting, appended rows (Goals, Balance History, AutoCat, Removed Duplicates) and the guarded duplicate deletion described in `DATA-SOURCES.md`.

## Hosting and versions

GitHub Pages serves the `main` branch of the public repo at the app's URL. Publishing is a git push; the site updates within a minute or two. Phones pick up a new version the next time the app opens or returns to the foreground. See `RUNBOOK.md`.
