# Phase one admissions prototype

This adds a local Node.js/SQLite API for the existing admissions page.

## Run it locally

1. Install Node.js 20 or later.
2. In the project folder, run `npm install`.
3. Run `npm start`.
4. Open `http://127.0.0.1:3000/admissions.html`.

Applications are stored in `private/admissions.sqlite`, which is excluded from Git. The API accepts only a parent/guardian name, email and phone, child name, requested level, and day/boarding choice. It does not accept photos, documents, passwords, or payment details.

## Before any real use

This is a review prototype, not a production-ready school system. Use fake information while reviewing it. SQLite data is not encrypted by this code. Before collecting real family or child information, the school must choose and configure protected persistent storage, HTTPS hosting, backups, retention/deletion rules, and authorized staff access. Email notifications, payments, assessment results, user accounts, and photo uploads are intentionally not included in this phase.
