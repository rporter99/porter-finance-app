# Data sources

Everything the app shows comes from one Google Sheet maintained by Tiller, plus a few tabs the app and its automation add. Columns are always found by their heading, never by position, so Tiller can reorder them.

## Tabs the app reads

| Tab | What it provides | Notes |
|---|---|---|
| **Transactions** | Every transaction. Date, Description, Amount, Category, Account, Account #, Transaction ID, Full Description, Date Added, plus custom columns Note, Reviewed, Ask | The last 13 months are loaded by default, or back to last January if that is further, so Insights can compare years (it never reaches past January 2026 for that); "Load older" fetches the rest. The boundary row is remembered on the phone and re-checked weekly. Account # may be written "xxxx1234" (Yodlee) or "1234" (Plaid); the app and the automation treat them as the same account. |
| **Accounts** | Account name, number, institution, type, class, group, hide flag, last update, last balance | Tiller keeps two header blocks on this tab; the app uses the right-hand one (last occurrence of each heading). |
| **Categories** | Category, Group, Type, Hide From Reports, and the monthly budget columns ("Jan 2026", …). Insights compares a year with its budget only when every month has one | Category names are matched exactly, including trailing spaces, because Tiller does the same. |
| **Balance History** | Dated balances per account | Used for the net-worth change this month, savings-goal pace (balance ~90 days ago) and the Net worth screen on Insights (month-end balances from January 2026). |
| **Alerts** | Written by the automation: When, Type, Title, Message, Key | Shown under "Recent alerts" on the To do tab for 7 days (8 for an account that stopped sending transactions); repeats collapse to the newest; resolved bill/quiet alerts are hidden. "Stopped updating" and sheet-filling alerts are left to the live status; an account that stopped sending transactions is listed first and counted on the tab. |
| **Suggested Rules** | AutoCat suggestions from the automation | Approve adds a row to AutoCat and categorizes matching uncategorized transactions. |
| **Automation Settings** | Setting / Value pairs | Thresholds for the automation, the ignore list for connection alerts, the monthly summary's recipients, accounts and targets, investment growth, contributions and loan payments for Insights, optional header photo links, and the optional link to a planning sheet on Insights > Trips (opened, never read). "Carry-over categories" is also written by the app. The app reads rows 2 to 120. |
| **Goals** | Goal, Target, Target Date (YYYY-MM), Account #, Account | Created by the app on first save. |
| **Trips** | Trip, First Day, Last Day, Added (Transaction IDs), Left Out (Transaction IDs), then the trip's history: Total, Days, Per Day, Paid From Savings, Transactions, By Category, Transaction List, Saved On | Created by the app on the first saved trip. A deleted trip leaves an empty row. |
| **<year> Events** | Event, Item, Event Date, Pay By, Cost, Include, and the "Monthly plan with carryover" table | Optional, kept by hand in the sheet. Shown under Insights > Trips, where an event's name, dates, month paid and cost can be changed. |
| **AutoCat** | Tiller's own rules | Read only for its headings when approving a suggestion. |

## Columns the app adds

- **Note** and **Reviewed** on Transactions (added by hand originally).
- **Ask** on Transactions: added automatically at the far right if missing. "Yes" puts a transaction in the review queue for the other person.
- A **Goals** tab, created on the first saved goal, and a **Trips** tab, created on the first saved trip.

Tiller ignores extra columns and tabs.

## What the app writes

| Write | Where | Safeguards |
|---|---|---|
| Category, Note, Reviewed, Ask | Transactions cells | Row re-located by Transaction ID right before the write; one batch request. |
| Fix category names / approve a rule | Transactions Category cells | `setFieldBatch` re-reads the ID and current value and only writes where both still match. |
| Split a transaction | Transactions: original row edited, a copy inserted below | Matches Tiller's own format (`split:<ID>[1]`, `[2]`); insert, copy and the changed cells go in one request; both IDs verified after. |
| Delete duplicates | Transactions rows | Re-reads the sheet, backs each row up to **Removed Duplicates**, re-checks IDs, snapshots the whole ID column, deletes bottom-up, then verifies the column equals the snapshot minus the deleted rows. The app only deletes exact copies (same ID and identical fields). The automation also removes re-imported copies that came in under new IDs; see below. |
| Monthly budgets | One category's row on Categories | `saveBudget` finds the row by exact name (refuses if it's there twice), compares the changed months with what the app showed and refuses if the sheet differs. Later months that are formulas ("same as last month") are saved as the amounts they already show, so changing one month never changes another. One request, then the row is read back. |
| Savings goals | Goals tab | Name verified before overwriting a row. |
| Manual account values | Balance History, new row at the top | Copied from the account's latest row with a fresh Balance ID and today's date/time, the way Tiller's Manual Accounts tool writes it. |
| AutoCat rule | AutoCat tab, appended row | Only Category and Description Contains are filled. |
| Trips | Trips tab, one row per trip | The row is checked against the trip's name before it is changed. Transactions aren't touched. The history columns (F to M) are filled in by the app after a load or a change, only if the trip on that row still matches, and never if those columns hold something else. |
| Events plan | "<year> Events" tab: Event, Event Date, Pay By and Cost of one row (Event on every row of the same event) | The row must still match what the app showed (if not, nothing is written and the form shows what the sheet holds now), and the plan is read back after. Categories and budgets are never touched. |
| Carry over on/off | Automation Settings, the "Carry-over categories" value | The setting is read again right before the write, so only the one category is added or removed. The row is added if missing. |

## What the automation writes (Apps Script)

- **Alerts** tab: one row per alert, with a Key used to avoid repeats.
- **Transactions** tab: deletes exact duplicates, re-imported duplicates and re-imported refunds with changed wording. Rows with a Note are never removed as re-imports. If another row is hit because Tiller filled the sheet at the same moment, it is put back at the bottom.
- **Removed Duplicates** tab: one full copy of each row it deletes. Repeated copies are cleared on Mondays.
- **Categories** tab: on December 28, next year's 12 budget columns, copied from this year.
- **Suggested Rules** tab: weekly AutoCat suggestions.
- Daily backups of the whole spreadsheet to a Drive folder.
- One email a month with last month's summary, to the addresses on Automation Settings. The script also keeps a few markers in its Script Properties (last month sent, unfinished runs, newest charge seen).

## What is stored on the phone

All in the browser's local storage for the home-screen app (lost if the icon is deleted and re-added):

| Key | Purpose |
|---|---|
| `pf_sheet_id` | The sheet's ID, pasted once from its link |
| `pf_login_hint` | Email of the Google account used, so silent sign-in never asks |
| `pf_returning` | Whether a sign-in has succeeded before |
| `pf_lock_cred` | Face ID passkey for the local lock |
| `pf_cutoff_row` | Where the loaded history ends on Transactions (a row number) |
| `pf_dismissed_alerts` | Alerts swiped away on the To do tab |
| `pf_banks_opened` | Which banks were opened in Tiller today from "Banks to refresh" (names and the date; starts over each day) |
| `pf_budget_sort` | How the Budget list is sorted |
| `pf_last_active` | When the app was last open, for the Face ID lock |
| `pf_authuser`, `pf_last_silent` | Which signed-in Google account to use, and how the last automatic sign-in went |
| `pf_ui` (session only) | The screen and filters that were open, across the sign-in redirect |
| `pf_token` (session only) | The current access token, about an hour |

No sheet data is cached on the phone.

## External services

- **Google OAuth** (`accounts.google.com`): sign-in. Scope: Google Sheets plus `openid email` for the login hint.
- **Google Sheets API** (`sheets.googleapis.com`): all reads and writes.
- **Google tokeninfo** (`www.googleapis.com`): fallback to identify the account if the id_token is missing.
- **Pushover**: phone notifications from the automation. Keys live in the script's properties, never in code.
- **Tiller Console** (`my.tiller.com`): linked from the To do tab for refreshing or fixing bank connections. Tiller has no public API.
- **Optional header photos**: any direct https image link entered on Automation Settings.
