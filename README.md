# HesapKitap

HesapKitap is a Turkish personal cash-flow planner based on the structure of the supplied workbook: income and expenses, installments, recurring costs, planned purchases, and a 12-month forecast.

The workbook itself contains private financial information. It is intentionally excluded from Git with the `*.xlsx` and `*.xls` ignore rules and must not be uploaded to the public repository.

## Local preview

Open `index.html` through a local static web server. The app has no build step or package dependencies.

## Firebase setup

Firebase project `hesapkitap-7f6d2c` is registered with a Web app. Google Authentication is enabled, the default Cloud Firestore database is created, and `firestore.rules` has been published. The Web app config is stored in `firebase-config.js`.

After publishing to GitHub Pages, add the generated `*.github.io` domain to Authentication's authorized domains.

Each signed-in user's documents are stored beneath `users/{uid}`. The Firestore rules restrict reads and writes to that authenticated UID. Firebase's browser configuration is visible to visitors by design; access control is enforced by Authentication and Firestore rules, not by hiding the config.

## GitHub Pages

Publish the repository root from the `main` branch in the repository's **Settings → Pages** section. After publishing, add the generated `*.github.io` domain to Firebase Authentication's authorized domains.

## Workbook mapping

- `VeriGiris`: income/expense movements and installment details
- `SabitHarcama`: recurring monthly costs
- `HayaliHarcama`: planned expenses
- `NakitAkisi`: monthly income, expenses, and remaining cash
- Loan scenario sheet: represented by the app's forward cash-flow projection

The source workbook is used as a model for the app's features; its actual transaction rows and amounts are not copied into this project.
