# Runbook

Day-to-day operations: publishing, setting up phones, installing the automation, and fixing the things that have gone wrong before.

## Publish an app update

1. Edit the files in the repo folder on the Mac.
2. Bump the cache name in `sw.js` (`pf-shell-vNN` → `vNN+1`). Without this, phones keep the old files.
3. Commit and push to `main`:
   ```bash
   git add -A && git commit -m "What changed" && git push origin main
   ```
4. Wait a minute, then confirm the new version is live:
   ```bash
   curl -s "https://<pages-url>/sw.js?x=$RANDOM" | grep -o "pf-shell-v[0-9]*"
   ```
5. Phones update the next time the app opens or comes back to the foreground. If a panel is open or a save is in progress, the app shows an "Update" banner instead of reloading.

## Set up a phone

1. Open the app's URL in Safari, tap Share → **Add to Home Screen** → Add.
2. Open it from the Home Screen (not Safari). Sign in with the Google account that has access to the sheet. If Google shows a permission screen for your email address, allow it; that's what lets later sign-ins be silent.
3. Paste the sheet's link when asked. This happens once per phone.
4. To do → **This phone** → turn on Face ID lock.
5. Swipe the app away and reopen it: it should go Face ID → Accounts with no taps.

Deleting the icon throws away everything in "What is stored on the phone" (see `DATA-SOURCES.md`); re-adding it means redoing steps 2–4.

## Install or update the automation

1. In the sheet: **Extensions → Apps Script**.
2. Select all in the editor, paste the full contents of `apps-script/Automation.gs`, Save.
3. Choose `setup` from the function menu and Run. Approve the permissions if asked. This creates the hourly and daily triggers and adds any new rows to **Automation Settings** with their defaults.
4. For phone alerts: in the sheet's menu, **Automation → Set up phone alerts (Pushover)** and paste the Pushover user key and app token. **Automation → Send a test alert** confirms it.

Settings live on the **Automation Settings** tab (column B). Each row's column C explains it.

**Automation → Email me a sample monthly summary** sends the month so far to the script's owner only.

## Every January

The automation adds the budget columns for the new year on December 28 as a copy of the old year (or on a later run up to January 7 if those days were missed). Change any amounts in the app (Budget > Edit budget, then the › arrow to the new year) or on Categories, check that all 12 months are there (the Year screen on Insights needs them to compare with the budget), then set the year on the Yearly Budget tab and the year and month on the Monthly Budget tab.

## Automation Settings reference

| Setting | Meaning |
|---|---|
| Large charge alert ($) | Alert for any single charge at least this big. Charges more than 14 days old when they arrive are skipped |
| New merchant alert minimum ($) | First-ever charge from a merchant, at least this big |
| Low balance accounts / floor | Comma-separated account names and the balance that triggers an alert |
| Remove exact duplicates automatically | Yes/No. Same Transaction ID, identical fields |
| Remove re-imported duplicates automatically | Yes/No. Old transactions downloaded again with new IDs after a bank reconnect |
| Double charge minimum ($) | Smaller repeat charges are not flagged |
| Budget pacing days | Days of the month to check whether categories are on pace to go over |
| Quiet account alert (days) | A busy card with no new transactions for this many days while its balance still updates |
| Ignore accounts for connection alerts | Last-4 digits or exact names to leave out |
| Monthly summary emails | Who gets the monthly email, comma-separated. Blank turns it off |
| Monthly summary day | Day of the month last month's summary goes out (default 3, so late charges have posted) |
| Monthly summary: overspent minimum ($) | Categories over budget by at least this much are listed; the rest are one total line |
| Monthly summary: savings accounts / travel account | Last digits of those accounts |
| Monthly summary: savings targets | `Name = last digits = monthly amount`, separated by semicolons. The app shows these under Savings on Budget. A red X beside the amount turns into a green check once that much has been transferred in during the month. To rename a target, change its name here. In the app, the monthly email and the budget alerts, a category or group with the same name (such as Travel) counts as paid from savings instead of the monthly budget |
| Investment growth rate (%) | Yearly growth for investment accounts without their own rate (7 if missing) |
| Investment contributions | `Last digits or account name = monthly amount = yearly growth %`, separated by semicolons. Add `= work` when the money goes in through work and not from the household budget |
| Loan payments | `Last digits or account name = monthly payment = yearly interest rate %`, separated by semicolons. Principal and interest only, no escrow |
| Monthly summary: card allowances | `Name = allowance category = last digits of that person's cards`, people separated by semicolons |
| Carry-over categories | Category names separated by semicolons. Turned on and off in the app (Budget, tap a category). What is left or overspent since January is added to the month's budget in the app, the budget alerts, the weekly summary and the monthly email |
| Weekly summary day | Day of the week for the phone summary (Sunday if the row is missing): what is left to spend, bills in the next 7 days, how many to review. "No" turns it off |
| Create next year's budget | Yes/No. From December 28 to January 7, adds the new year's 12 budget columns if they aren't there |
| Backups to keep / Quiet hours / Also email alerts | Housekeeping |
| Photo: Accounts / Budget / Transactions / Connections | Optional direct https image links for the header photos ("Connections" is the To do tab) |
| Photo: Insights | Optional, same idea. `setup` doesn't add this row, so type it in yourself. Blank or missing = the built-in Accounts photo |
| Trips: Google Sheet link | Optional. The full address of a Google Sheet to open from Insights → Trips ("Events planning sheet"). Type the row in yourself. Blank, missing or not a Google Sheets address = no link. Anyone who should open it needs access to that sheet in Google |
| Fixed bill categories | Optional, comma-separated category names. These are left out of the Budget "Everyday" chart and get Paid / Not paid yet instead of a pace check. The Insights forecast also treats them as bills, not everyday spending. Blank = the app guesses (mortgage, rent, insurance, utilities, phone, internet, subscriptions, loans, charity, donations, tax…) |

## Adding a trip

Insights → Trips → Add a trip, with the first and last day. Everything spent on those days is counted. Tap Add next to flights and hotels paid for earlier, and Leave out for anything that wasn't part of the trip. The bank's posting date decides the day, so check the "Posted after you got home" list. One transaction can also be added from its own panel ("Part of a trip").

The Trips tab keeps each trip's total, categories and charges for good. The app updates them while the trip's transactions are loaded, so don't type in columns F to M. To change a trip from years ago, open it and tap "Load older transactions to change it".

## The year's events plan

Insights → Trips → "<year> events", shown when the sheet has a tab named like "2027 Events". It lists the extra distributions needed and when, every event by the month it is paid, and the month-by-month table with what carries over.

- **Change an event in the app:** tap it and edit the name, amount, first and last day, or month paid. A new name goes on every cost of that event. Moving the first day also moves the month paid when the two were the same month; something paid ahead stays where it is. The amount, dates and month paid belong to the one cost you tapped. The totals come back recalculated by the sheet. If the sheet was changed since the app loaded it, nothing is saved yet: the form says what is different, and Save again uses what you typed.
- **Leave an event in or out:** set Include to Yes or No on the tab.
- **Keep a surprise off the app:** type "Hide in app" in its Notes. It still counts in the totals.
- **Next year:** duplicate the tab, name it "<next year> Events" and change the months. The app uses the newest year. Keep the headings in row 1 and the title "Monthly plan with carryover".

None of this changes the budget. The tab reads the budget from Categories.

**The planning sheet is separate.** "Events planning sheet" under the events row only opens another Google Sheet. The app doesn't read it, so a cost changed there doesn't change the events plan in the app, or the other way around. To point the link at a new sheet, change "Trips: Google Sheet link" on Automation Settings.

## Things that have gone wrong, and the fix

**Asked to sign in every launch, or shown the Google account chooser.** The phone has two Google accounts and the app lost its memory of which one to use (usually after re-adding the icon). Sign in once more from the Home Screen app, choosing the right account; it is remembered from then on. The sign-in screen's small gray status line reports whether an account is remembered.

**A bank is under "Fix accounts".** Tiller's connection to that bank needs you. Each bank is judged by how often it usually updates (from Balance History), so a bank that updates daily shows up the morning after it misses a day ("A day late": Refresh is usually enough), and as "Stopped updating" a day later (sign in again with Fix). The morning alert "Accounts to fix today" lists the same banks and opens To do. Tap **Open Tiller to fix …**, fix or refresh each bank, then come back to the app: it checks again at once and says which banks are updating again (new data can take a while to reach the sheet; pull down to check later). The app can't do the fix itself; Tiller has no API and banks require a human for re-approval. A bank that "Broke N times in the last 60 days" is a candidate for linking through Tiller's other data service (Plaid or Yodlee); move one bank at a time and hide the old accounts.

**A card's balance updates but no new transactions arrive.** The bank feed is stuck even though the connection looks healthy. Refresh the bank in the Tiller Console; if it stays stuck, ask Tiller support to refresh that account. The automation sends a "No new … transactions since …" alert after 5 days (adjustable) and repeats it weekly. The app lists it first under Recent alerts and counts it on the To do tab until new transactions arrive or you swipe it away. The monthly email also warns that spending may be missing. To fill the gap, download the card's transactions from the bank as a CSV and add them to Transactions.

**Hundreds of old transactions reappear after a reconnect.** Tiller re-downloaded history with new IDs. The automation removes them on its next hourly run (copies saved on Removed Duplicates); a very large batch can take a few runs. Refunds that come back with different wording are caught too. To check what was removed, filter that tab by the "Removed on" column.

**Budget tabs in the sheet show $0 actuals.** A formula points at a tab that no longer exists. Find it with Edit → Find and replace (search the old tab name across all sheets) and repoint it to Transactions.

**Recent alerts repeat or linger.** Repeats of one alert collapse to the newest; bill alerts disappear once the bill posts; quiet-account alerts disappear once new transactions arrive. Anything else can be swiped away. If one truly looks wrong, check its Key on the Alerts tab.

**A real charge keeps being removed as a duplicate.** Type anything in its Note on Transactions. The re-import cleanup never removes a row with a note. (Before December 31, 2026 the script could also take a real repeat purchase on a second hourly run; make sure the sheet has the current script.)

**"Automation is not finishing" alert.** Google cut off two or more hourly runs, so some checks were skipped. Extensions → Apps Script → Executions shows how long runs take; a normal one takes seconds.

**The 7 AM checks came late.** If an hourly run is still busy at 7, the next hourly run does the morning checks and skips its own; the hour after that is back to normal.

**The monthly email didn't arrive.** Check spam, then the addresses on Automation Settings. The script sends once per month, on the first morning run on or after the chosen day.

**Something was deleted that shouldn't have been.** Every row the app or automation removes is on the **Removed Duplicates** tab with all its columns; copy it back to Transactions. Daily backups of the whole sheet are in the Drive folder named in Automation Settings.

**A split or manual value failed with "the sheet changed".** Tiller filled the sheet at the same moment. Nothing was written; refresh and try again.

**The app shows "You're offline" or "Google Sheets is busy".** Pull down to retry. Busy means Google's per-minute quota; it clears within a minute.

**Need to start a phone over.** Delete the Home Screen icon and follow "Set up a phone".

**A bill is missing from Upcoming bills on Insights.** It shows once the merchant has charged once or twice a month in at least 3 of the last 4 full months, in an Expense category. Quarterly and yearly bills are not listed.

**The Insights forecast looks off.** Categorize the month's transactions first; uncategorized ones aren't counted (the total left out is shown at the bottom of Forecast). It starts each month at your budget and follows that month's spending more each day, so early on it mostly shows the budget. A regular bill that hasn't posted is still expected, even when late.

**Last year is missing on Compare, Trends or Net worth.** Insights starts at January 2026, so a year before appears from January 2027.

**A projection on Net worth or Year looks off.** Check the investment and loan rows on Automation Settings (`setup` doesn't add them), then the account's balance. Manual accounts only change when someone updates them.

**Travel isn't in the monthly email's spending total.** Categories paid from savings are shown on their own line in the email and never trigger budget alerts. Cash flow still includes them, because the money was really spent.

**Saving a budget says it changed in the sheet.** Someone edited it since the app loaded. Refresh and try again.

## Cleaning the public repo

Never commit the sheet ID, account names, numbers, balances or email addresses. If one slips in, remove it, then squash the history (orphan branch, single commit, force-push) or delete and recreate the repo, and turn GitHub Pages back on from Settings → Pages (branch `main`, folder `/`).
