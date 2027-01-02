# HesapKitap

HesapKitap is a Turkish personal cash-flow planner based on the structure of the supplied workbook: income and expenses, installments, recurring costs, planned purchases, and a 12-month forecast.

The workbook itself contains private financial information. It is intentionally excluded from Git with the `*.xlsx` and `*.xls` ignore rules and must not be uploaded to the public repository.

## Live site

https://0zancan.github.io/hesapkitap/

## Local preview

Open `index.html` through a local static web server. The app has no build step or package dependencies.

## Firebase setup

Firebase project `hesapkitap-7f6d2c` is registered with a Web app. Google Authentication is enabled, the default Cloud Firestore database is created, and `0zancan.github.io` is authorized. The Web app config is stored in `firebase-config.js`.

The Firebase browser configuration is visible to visitors by design. Access control is enforced by Authentication and Firestore rules, not by hiding the config.

Financial documents remain beneath the account owner's `users/{uid}` path. The owner can invite another Google account as a viewer or editor; the invitee must sign in with the invited email and accept the invitation. Existing transactions without a `budgetMonth` continue to use their transaction date's month.

Cloud invitations and shared access require both `firestore.rules` and `firestore.indexes.json` to be deployed. The `members.memberUid` collection-group index powers the list of accounts shared with a signed-in user.

The home page focuses on monthly balance, the 12-month cash-flow chart/table, and all transactions. The selected start month can be saved as the workspace default. The transaction table can be filtered by budget month and can hide realized movements. Transaction entry, recurring costs, planned expenses, percentage calculations, and account sharing each have their own page. Transactions can be duplicated, and new-entry forms retain their values until explicitly reset. Expenses can be entered as either a total split across installments or a per-installment amount multiplied by the number of installments. Installments are distributed across their scheduled months, and each installment can be marked realized independently. Legacy realized installment transactions are treated as having their first installment realized. The entered monthly cash is the money on hand now: it already contains realized income and excludes realized expenses, so net remaining is cash plus pending income minus pending expenses. Expenses cover transactions, recurring costs, and planned costs, which can be marked paid for the selected month on their own pages. Months without entered cash start from the previous month's net balance; entering cash for a month replaces the carried balance. The monthly card and the forecast share the same calculation. Recurring records (stored in `recurringCosts`) are expenses unless `type` is `income`; they can have an optional `endMonth` and dated `amountChanges`, so a new amount does not alter earlier months. Unpaid transaction and recurring expenses from past months are listed as overdue and deducted in months with entered cash. An empty `settings/dashboard.defaultStartMonth` means the app opens on the current month. YüzdeHesap shows 1%–100% increase or decrease scenarios for an amount and lets the user save and revisit named calculations.

To enable cloud-saved percentage calculations, monthly cash balances, and workspace default months, deploy the updated `firestore.rules` alongside the app.

On `localhost` or `127.0.0.1`, newly added, edited, or deleted records, percentage calculations, and monthly cash balances stay in the current browser tab and do not change Firestore data. Sharing actions are disabled in local preview.

## Categories

Expenses can have a `categoryId`. The workspace's list, with optional monthly limits, is stored in `settings/categories`; until it is saved, `DEFAULT_CATEGORIES` in `notifier/finance.js` is used. Records of a deleted category count as uncategorized. The remaining debt shown per category covers unpaid transactions and recurring costs with an end month.

## Savings

`savings.js` (drawing in `savings-view.js`, calculations in `notifier/portfolio.js`, charts in `charts.js`) tracks purchases and sales of gold, silver, currencies, and custom assets in the `savings` collection. Cost uses the weighted average method, and a sale larger than the amount held on that date is refused. Current prices, custom assets, and the goal are stored in `settings/savings`; a later purchase or sale price takes precedence over older prices. Gold, silver, and currency prices come from the free [Trunçgil Finans](https://finans.truncgil.com/) feed (buying price, refreshed at most every 10 minutes while the app is open). The last prices are kept in the browser for when the feed is unreachable. An owner can set their own price for any asset; custom assets are always priced by hand. Savings are separate from the cash forecast.

For the charts, daily prices per asset are stored in `settings/savingPrices-<year>`, both by the app when it is open and by the daily GitHub Actions run. Portfolio history is calculated from those prices and the trades; before the first stored day it uses trade prices only and is drawn as a dashed estimate.

`settings/savings` keeps entered prices, custom assets, the goal (amount, name, month, monthly target), the target distribution, and per-asset quantity goals and notes. A trade can move Toplam Nakit; `cashTaken` on the record (positive for purchases, negative for sales) is returned when it is deleted and adjusted when it is edited.

Price alarms (`alarms.js`) are stored in `settings/priceAlarms` and checked in each run of the notifications workflow. A device receives each alarm once.

## Debts and net worth

`debts.js` lists installments, recurring costs with an end month, and single payments in the built-in debt categories. Net worth is cash on hand plus savings minus unpaid debt; one value per day is kept in `settings/netWorth-<year>` by the app and by the daily run (`notifier/history.js`).

## Credit cards and quick add

Cards (`cards.js`) are in `settings/cards`. A transaction with a `cardId` is budgeted in the month its statement is due; statements are shown and reminded as one payment. The + button (`quick-add.js`) saves an expense made today. When it is paid in cash, the amount is taken from the entered cash and kept in `cashTaken`, so it can be given back if the record is deleted or unmarked.

`payments.js` marks payments as paid. With `settings/cash.auto` on, this also moves the entered cash; the amounts are kept in `cashTaken` and `cashTakenMonths`.

`planning.js` has the "can I afford it" check (nothing is saved) and the payment calendar with its `.ics` export.

`quick-text.js` reads amounts from bank messages and speech. Android's share menu posts a text to `sw.js`, which keeps it on the device until the page opens it.

### Card debt updates

Instead of adding purchases one by one, the owner types the spending of the open period as the bank shows it, and types it again when it grows. All cards are on one sheet ("Kartları güncelle"); the window of a single card also takes the whole debt instead. The sheet also takes amounts for the next statements, each again one record that is overwritten and that becomes the open one in its turn. A debt kept in an ordinary record so far can be linked to a card, which turns that record into the statement. `notifier/card-balance.js` keeps one expense per card and statement (`cardBalance: "statement"`) and overwrites its amount; `balanceUpdates` holds the history. After the statement day the form asks for the final amount, and a new record starts for the new period. Purchases recorded one by one on the same card are subtracted from the total, so nothing counts twice. Payments made before a statement closes are separate records (`cardBalance: "payment"`). `card-updates.js` has the form and the overview panel.

## Monthly report

`reports.js` compares a month with the one before it. In the first week of a month the notifier sends the last month's report once per device (`lastReport`).

The reports also show the largest expenses, regular costs against installments, a 12-month trend per category, and average spending per weekday. A report can be shared as text or printed.

## Overview notes and lists

`notifier/insights.js` holds the pure calculations behind the notes on the overview (negative month, category limits, unusual amounts, duplicates, ending installments), the spending pace, the tightest day of the month, and the reports. `overview.js` draws them; which sections are shown is kept on the device. `records.js` has the record list with its filters, totals, and bulk actions. `recurring.js` stops regular costs and turns plans into expenses.

`refresh.js` reloads the data when the app is opened again after five minutes. `tools.js` has the loan, gold and currency, and bill-splitting calculators; nothing entered there is saved.

`notifier/advisor.js` turns the records into sentences: the budget score, the briefing, the insight card of every page, the lines under sections, the comment while a record is typed, and the answers in "Hesabına sor". These are fixed calculations; no AI or outside service is involved. `smart-insights.js` draws them.

## Privacy

`privacy.js` hides amounts and locks the app with the device's screen lock (WebAuthn platform authenticator). Format amounts with `currency` or `installmentCurrency`, never with a separate `Intl.NumberFormat`, so they can be hidden. The lock only covers the screen of this device.

## Backup

The settings page (`backup.js`) downloads every collection of the active workspace as JSON and can add back missing records or return the workspace to the backup. Add new collections to `BACKUP_COLLECTIONS`. The CSV lists are for spreadsheets only.

## Theme

`theme.js` applies the light or dark theme before the page is painted. It follows the device until the header button is used; the choice is kept per device. Use the color variables at the top of `styles.css` instead of fixed colors so both themes stay consistent.

## Installable app

`manifest.webmanifest`, `sw.js`, and `icons/` make the site installable. The service worker only provides `offline.html` when a page cannot be loaded; everything else always comes from the network. Recurring records and installment expenses can have a `payDay` (1–31, clamped to the month's last day), which the upcoming payments list uses.

## Notifications

`.github/workflows/notifications.yml` runs `notifier/send.js` twice a day, at about 09:17 and 12:47 Istanbul time. The second run only reaches devices that got nothing in the first one. It needs the repository secret `FIREBASE_SERVICE_ACCOUNT`, which holds the JSON key of a Firebase service account; the key gives full access to the project and must never be committed. Running the workflow by hand sends a test notification.

GitHub disables scheduled workflows in a public repository after 60 days without activity; re-enable it from the Actions tab. Workflow logs are public, so the notifier must not print user data.

`.github/workflows/firestore-rules.yml` uses the same secret to publish `firestore.rules` whenever the file changes on `main`. Index changes still have to be deployed with the Firebase CLI.

Each device's messaging token and preferences live in `users/{uid}/notificationDevices`, readable only by that user, which requires the current `firestore.rules`. The notifier checks workspace access again before sending.

`notifier/finance.js` contains the shared calculations. The site loads the same file, so it must stay free of DOM and Firebase code. Run `npm --prefix notifier test` to test the notification rules.

## GitHub Pages

The public repository `0zancan/hesapkitap` publishes the repository root from the `main` branch. Pushes to `main` trigger a Pages rebuild.

## Workbook mapping

- `VeriGiris`: income/expense movements and installment details
- `SabitHarcama`: recurring monthly costs
- `HayaliHarcama`: planned expenses
- `NakitAkisi`: monthly income, expenses, and remaining cash
- Loan scenario sheet: represented by the app's forward cash-flow projection

The source workbook is used as a model for the app's features; its actual transaction rows and amounts are not copied into this project.

## Expected spending

The owner can enter what they usually spend a month besides installments and regular expenses (`expected`, `expectedPay`, and `expectedOff` in `settings/cash`). The forecast adds it to every later month, shown apart from the recorded expenses. Paid by card, it goes to the statements; the running period only takes the share of the days after the last card update, so each update replaces part of the estimate. The daily budget does not take it off, because that is the money it is spent from. Reports and the calendar only show records.

## Large expenses and reminders

`journal.js` (calculations in `notifier/journal.js`) keeps large expenses to look back on and dated jobs such as car tax, insurance, and maintenance. Both are maps in `settings/journal`, written one entry at a time. They do not change the budget, because such an expense is already part of a card debt or a record. Marking a job as done adds what it cost to the expenses and moves it to its next date. Reminders show on the overview 30 days ahead and in the calendar, and the daily workflow sends them on the chosen day before, the day before, the day itself, and weekly when late.
