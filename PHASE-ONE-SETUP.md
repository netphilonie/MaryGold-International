# Phase one admissions prototype

This adds a local Node.js API for the admissions page. It uses Node's built-in SQLite support and does not need npm packages.

## Run it locally

1. Install Node.js 22.5 or later.
2. Copy `.env.example` to `.env`. Email delivery stays off until you add a Resend key and sender address; status changes stay off until you set an admin token.
3. In the project folder, run `npm start` (or `node --env-file=.env server.js`).
4. Open `http://127.0.0.1:3000/admissions.html`.

Applications are stored in `private/admissions.sqlite`, which is excluded from Git and blocked from the public website. The API accepts only a parent/guardian name, email and phone, child name, requested level, day/boarding choice, and a required consent to email updates. It does not accept photos, documents, passwords, or payment details.

## Before any real use

This is a review prototype, not a production-ready school system. Use fake information while reviewing it. SQLite data is not encrypted by this code. Before collecting real family or child information, the school must choose and configure protected persistent storage, HTTPS hosting, backups, retention/deletion rules, and authorized staff access. Payments, assessment results, user accounts, and photo uploads are not included.

## Parent email updates

1. An adult (18+) account owner must create the Resend account and API key. Verify a sending domain they control, then use an address on that domain for `EMAIL_FROM`.
2. Put the API key and sender address in your local `.env` file. Keep that file private; it is ignored by Git.
3. Set `ADMIN_API_TOKEN` to a long random secret. The admin token is required for status changes.
4. Restart the server. New applicants must check the email consent box to receive a receipt, weekly progress emails, and status-change emails. Older records are not emailed unless consent is collected separately.

The server checks for due weekly updates hourly while it is running. If it is stopped, due updates wait until it starts again. A status can be changed with the protected `PATCH /api/applications/{reference}/status` endpoint using the admin bearer token; there is not yet an admin dashboard. Email messages include the application reference and status, not the child's name. If email settings are missing or a delivery fails, the application is still saved and the page reports that email was not sent.

For a local status change, enter the same admin token you saved in `.env`, then run this in PowerShell. Replace the sample reference and status as needed:

```powershell
$env:ADMIN_API_TOKEN = Read-Host "Enter ADMIN_API_TOKEN"
$headers = @{ Authorization = "Bearer $env:ADMIN_API_TOKEN" }
$body = @{ status = "under_review" } | ConvertTo-Json
Invoke-RestMethod -Method Patch -Uri "http://127.0.0.1:3000/api/applications/MG-2026-ABC123/status" -Headers $headers -ContentType "application/json" -Body $body
```

Allowed statuses are `received`, `under_review`, `assessment_scheduled`, `accepted`, and `declined`.
