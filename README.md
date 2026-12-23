# HesapKitap

HesapKitap is a Turkish personal cash-flow planner based on the structure of the supplied workbook: income and expenses, installments, recurring costs, planned purchases, and a 12-month forecast.

The workbook itself contains private financial information. It is intentionally excluded from Git with the `*.xlsx` and `*.xls` ignore rules and must not be uploaded to the public repository.

## Local preview

Open `index.html` through a local static web server. The app has no build step or package dependencies.

## Firebase setup

1. Create a Firebase project and register a Web app.
2. Enable **Authentication → Google** and add the GitHub Pages domain to Authentication's authorized domains.
3. Create a Cloud Firestore database.
4. Copy the Web app config values to `firebase-config.js`.
5. Publish the rules in `firestore.rules` using the Firebase console or Firebase CLI.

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
