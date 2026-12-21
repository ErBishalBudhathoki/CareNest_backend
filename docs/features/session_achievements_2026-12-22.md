# Session Work Log — 2026-12-19 → 2026-12-22

A detailed record of everything implemented in this session across the CareNest
Flutter app (`/Users/bishal/Developer/invoice`, `main`) and the Node/Express +
MongoDB backend (`/Users/bishal/Developer/invoice/backend`, `dev`).

Companion documents:

| Document | Covers |
|---|---|
| `client_invoicing_payslips_and_email_setup.md` | Client invoicing, payslips, email setup (start of session) |
| `document_send_plan.md` | Unified document send / email delivery |
| `session_achievements_2026-12-20.md` | Superannuation, leave accrual, Real-Time Portal, Smart Scheduling, time-zone work, screen flow maps (§6–§7) |
| `smart_scheduling.md` | Smart Scheduling architecture, API and device verification |
| `offline_mode.md` | Employee Offline Mode (outbox, replay, idempotency) |
| `admin_flow/` | Admin screen flow captures + interactive HTML + exports |
| `user_flows/` | Employee, client and family screen flows + captures |

---

## 0. Summary of what shipped

| # | Work package | Backend commits (`dev`) | Frontend commits (`main`) |
|---|---|---|---|
| 1 | Unified document send, org-owned Gmail mailbox, email templates | `425388d`, `edbc885`, `be29de1`, `0a54d9e`, `aacd150` | `b207ef9e`, `1360d870`, `79043b77`, `9b2d73c2`, `07905288` |
| 2 | Admin + employee superannuation editing, required-field labels, theme-compliant cards, hours-worked leave accrual (casual + SCHADS 5-week) | `4a71025`, `c0dce9e`, `b907f24`, `6386805`, `5a0a328` | `20185f0d`, `92955a74`, `e3339b60`, `60660956` |
| 3 | Real-Time Portal data-source audit & fixes, location sharing + shift window, client identity headers, stale-session cron | `c32c303`, `52a9d28`, `03c0c0e`, `fc3d921`, `80139d0`, `952aebe` | `97199b47`, `a4947b69` |
| 4 | Smart Scheduling (drafts from client expectations + availability, deterministic matcher, approval → live schedule) | `ed12e5d`, `ecd8473`, `02e8e16`, `1c3635a`, `3aae6d3` | `37aecee2`, `a083a5f9` |
| 5 | Organisation-state time zone everywhere; legacy `/api/scheduling` stub removed | `c618231`, `ebd2dd5` | `3c6befe2`, `cf3f5bf0` |
| 6 | Admin screen flow map (88 screens, full-length) → HTML + Google Stitch | `85acc09`, `665cd23`, `5830226`, `197b601`, `891de53`, `72ecb93` | — |
| 7 | Employee / client / family portal flows → HTML + Google Stitch; QA role accounts | `4efb818`, `1e2cf56` | — |
| 8 | AI Consent screen UI fix | — | `ec5316f6` |
| 9 | Expense Management redesign + missing data sources (analytics, role scoping, recurring engine, real receipt AI, CSV export) | `f398e99`, `6fb712a` | `a4f2dd8e` |
| 10 | Export buttons: system "Save to" picker instead of quick share | — | `e537ab51` |
| 11 | Employee Offline Mode: durable outbox, ordered replay, backend replay recognition + idempotency | `661456c`, `cc1c5e4`, `fe7740f` | `fa5f5c5f`, `044827da`, `069ae7e0`, `6fd3a08b` |

All backend commits were pushed to `dev` and deployed through the
"Backend Deploy - Development (Hybrid Secure)" workflow before any device
testing. All frontend commits were pushed to `main`.

---

## 1. AI Consent screen fix

**Problem.** Opening *Smart Invoicing* without consent shows `InvoiceAIConsentView`.
The card was painted with `Theme.of(context).colorScheme.onPrimary`, which in
this app's light **and** dark themes is the dark ink colour (`textDark`). The
title, body copy and the "NOT NOW" button used `onSurface` (also dark in light
theme) — so in light theme the card was dark-on-dark and effectively blank.

**Fix** (`lib/app/features/invoice/views/invoice_ai_consent_view.dart`):

- Card: `colorScheme.surface` background, `colorScheme.outline` 2 px border,
  hard `BauhausDesign.neoInk` offset shadow (same convention as other Bauhaus
  cards).
- Shield icon: 52×52 `primary` badge with ink border and `onPrimary` icon.
- Copy: `onSurface`; the italic privacy note uses `onSurfaceVariant`.
- Buttons: primary `FilledButton` (`primary` / `onPrimary`) and an
  `OutlinedButton` (`onSurface` on `surface`).
- App bar title/back arrow use `onPrimary` on `primary` (unchanged pattern).

**Test** — `test/app/features/invoice/invoice_ai_consent_view_test.dart`:
pumps the view in light and dark themes and asserts the card colour is
`surface` (never `onPrimary`) and WCAG contrast > 4.5 between card/copy,
card/title, primary/agree and card/"NOT NOW" (2 tests).

Verified on the emulator: captured in `admin_flow/raw/full/smart-invoicing.png`.

---

## 2. Admin screen flow map (88 screens, full-length) + Google Stitch

Detailed in `session_achievements_2026-12-20.md` §6. Key points:

- **Coverage**: Admin Dashboard, Command Desk, all 61 Command Desk actions, 20
  drill-down screens (invoice detail, SIL rosters/agreements, five Real-Time
  Portal modules, Smart Scheduling draft, service expectation client + editor,
  availability editor, superannuation editor, schedule next week, assignment
  details, organisation edit, email settings update, requests approved, pricing
  overview, advanced payroll employee), and 5 Settings screens (Settings,
  Change Password, Date Format, Theme, Submit Feedback).
- **Full-length capture** — `scripts/capture_admin_full.py`:
  - scrolls each screen to the bottom with `adb input swipe`, screenshots each
    viewport (`raw/scroll/<id>_sN.png`), then stitches them (`raw/full/<id>.png`).
  - `find_shift` measures the content movement between frames: coarse pass at
    1/20 scale, refine at 1/4 scale, median-ratio peak check, identical-frame
    short-circuit.
  - `_same_row_prefix` detects fixed chrome (app bar / bottom nav) from the top
    and bottom of the frames (tolerant of isolated mismatching rows such as
    borders and shadows); chrome is kept once.
  - Floating action buttons (FABs) sit above the footer and would repeat in
    every frame; `stitch()` takes the last 300 px of each frame from the *next*
    frame, where the same content sits higher and is not covered.
  - Composition is done with one `ffmpeg` `crop` + `vstack` filter graph.
- **Interactive HTML** — `scripts/flow_page.py` (shared renderer) +
  `scripts/build_admin_flow.py`:
  - domain columns with connector wires (Dashboard → Command Desk → domain →
    tile → drill-down; Dashboard → Settings), search, detail drawer
    (full-length screenshot + scroll-step viewport strip + opens-from/leads-to),
    list view, light/dark themes.
  - every card shows the full-length image at its real aspect ratio with a
    `FULL-LENGTH · 1080×H` tag.
  - screenshots are referenced from `raw/` next to the page (the HTML itself is
    ~79 KB); open it from the repo folder.
  - `flow.json` includes `full`, `fullSize`, `scrolls` and `domainEntry`;
    `flow.mmd` is a Mermaid equivalent.
- **Google Stitch** — `scripts/stitch_push_admin_flow.js` (role-aware and
  resumable; `node scripts/stitch_push_admin_flow.js [admin|employee|client|family]`):
  - creates/uses a project, generates placeholder screens in batches of 6,
    replaces each screen's screenshot with the full-length PNG, lays out the
    canvas with `SCREEN_INSTANCE` / `TEXT_INSTANCE` nodes sized to the real
    aspect ratio.
  - **Important**: Stitch draws canvas cards from each screen's `html_code`
    design, not the screenshot file. Replacing only the screenshot left the
    generated black placeholder on the canvas. The push now also sets
    `html_code` to a page displaying the capture (540 px JPEG embedded as a data
    URI, `img{width:100%;height:auto}`), which makes Stitch re-render the
    screen, and then re-uploads the crisp full-resolution PNG screenshot.
  - Project: **CareNest Admin Flow — Screen Map** (`projects/14234995903549242237`),
    88 screens + 13 labels (101 canvas instances).

---

## 3. Employee, Client and Family portal flows + Stitch

Detailed in `session_achievements_2026-12-20.md` §7. Key points:

- **QA accounts** — `scripts/seed_user_flow_qa.js` (idempotent, prints emails
  only): employee `billing.worker@mailinator.com`, client
  `billing.ndia.client@mailinator.com` (Nia Ndia), family
  `billing.family@mailinator.com` (Fiona Family, linked to Nia Ndia's Client
  record with all view permissions active). It also creates a `UserOrganization`
  membership for the client and family users — without it the app's
  org-scoped background calls returned "Access denied to organization" and the
  client dashboard failed to load.
- **Capture**: `scripts/capture_employee_flow.py`,
  `capture_employee_subs.py`, `capture_client_flow.py`,
  `capture_family_flow.py` share `scripts/user_flow.py` (login/logout helpers
  using `mobilecli io fill` because `adb input text` drops characters in
  Flutter fields; login verifies which field holds the email and that the
  password field shows bullets before submitting).
- **Screens**:
  - Employee (27): dashboard, Time Clock (+ Timesheet, Requests tabs), shift
    detail, Shift Exchange, Leave Insights (+ New Request), My Availability,
    Earnings, Payslips, Superannuation, Bank Details, Training & Compliance
    (+ Certifications, Training Modules, Compliance Checklists), Expense
    Management (+ Add Expense), Mileage, Notification Settings, Offline Sync,
    Settings (+ Change Password, Date Format, Theme, Feedback).
  - Client (9): dashboard, Invoices tab + invoice detail, Appointments tab +
    appointment detail, Family Access + Invite Family Member dialog, Service
    Confirmation, Secure Messaging.
  - Family (6): dashboard, Invoices + detail, Appointments + detail, Secure
    Messaging.
- **Build**: `scripts/build_user_flow.py <role>` renders `index.html` from
  `flow_config.json` + `raw/` using the shared `flow_page.py` renderer.
- **Stitch**: each role has its own project (same push script with a role
  argument):
  - Employee — `projects/14293481249697485229` (27 screens + 10 labels)
  - Client — `projects/9812720079740365595` (9 screens + 7 labels)
  - Family — `projects/16083894205752030478` (6 screens + 5 labels)
- **Gotchas found**:
  - The app caches the signed-in user in memory: logging out and signing in as
    another role in the same process left the previous role cached (e.g. the
    Family Access invite button missing for a client session started after an
    employee session). Restart the app after logout when switching roles.
  - Android autofill can fill the login form with a saved account — the login
    helper clears both fields explicitly before typing.

---

## 4. Expense Management redesign + data sources

### 4.1 What existed before

- Flutter `ExpenseManagementView` (tabs: Dashboard, Expense List, Add Expense,
  Approvals [admin], Recurring, Reports) computed everything client-side from
  the first page (50 rows) of `GET expenses/organization/:id`; no filters UI;
  "Export Report" was a snackbar; Recurring tab filtered `isRecurring` from the
  loaded list (always empty); `SmartExpenseDashboard` was hard-coded mock data.
- Backend: `Expense` model, list/statistics/approval endpoints, a legacy
  `recurringExpenseService` on raw MongoClient querying the wrong fields, and a
  mocked `smartExpenseService`.
- QA org had 0 expenses, 0 recurring templates, 0 trips.

### 4.2 Backend (commit `f398e99`, fix `6fb712a`)

**Models**
- `models/Expense.js`: added `isRecurring`, `recurringFrequency`,
  `recurringTemplateId`; indexes `{organizationId, submittedBy, expenseDate}`
  and `{organizationId, category}`.
- `models/RecurringExpense.js` (existing) is now the single source for
  recurring templates.

**Analytics** — `expenseService.getExpenseAnalytics(orgId, options)` and
`GET /api/expenses/analytics/:organizationId?startDate&endDate&trendMonths`:
- `summary`: total, average, reimbursable, approved/pending/rejected amounts
  and counts, total count, `withReceiptsCount`, `missingReceiptsCount`,
  `recurringCount`.
- `categories`: `[{category, amount, count}]` sorted by amount.
- `trend`: last N months (default 6, max 24) ending at the period end,
  zero-filled `[{month: 'YYYY-MM', amount, count}]`.
- `topSubmitters` (admin only): top 5 by amount.
- `clients` (admin only): spend by `clientId`, resolved to client names.
- `approvals`: `{pendingCount, pendingAmount, oldestPending}` (oldest by
  `expenseDate`/`createdAt`).
- `recurring`: active/paused counts, monthly equivalent (daily ×30, weekly
  ×52/12, biweekly ×26/12, quarterly ÷3, yearly ÷12), next run date.
- `scope`: `organization` or `self`.

**Role scoping** — `controllers/expenseController.js`:
- `isAdmin(req)` checks `req.user.roles`/`role` against
  admin/superadmin/owner/manager.
- Employees are forced to `submittedBy = req.user.email` on list, statistics,
  analytics, export; `getExpenseById`, `updateExpense`, `deleteExpense` verify
  ownership (403 otherwise; employees cannot edit/delete approved expenses);
  `updateExpenseApproval` and `bulkImportExpenses` are admin-only; `createExpense`
  always submits as the caller for non-admins.

**List & filters** — `GET /api/expenses/organization/:organizationId`:
- query: `page`, `limit` (max 200), `status`, `approvalStatus`, `category`,
  `search`, `startDate`, `endDate`, `minAmount`, `maxAmount`, `hasReceipt`,
  `sortBy`, `sortOrder`, `submittedBy` (admin only).
- summary aggregation extended with status counts, receipt counts and
  `missingReceiptsCount`.

**CSV export** — `GET /api/expenses/export/:organizationId` (JSON-wrapped
`{success, filename, rowCount, csv}`): columns Date, Description, Category,
Subcategory, Support Item Number, Support Item Name, Client, Amount (AUD),
Status, Reimbursable, Recurring, Submitted By, Approved By, Receipt Attached,
Notes; RFC-style escaping; role-scoped; up to 5000 rows.

**Recurring engine rewritten** — `services/recurringExpenseService.js` on the
`RecurringExpense` model (previously a legacy raw-MongoClient implementation):
- `calculateNextRunDate` for daily/weekly/biweekly/monthly/quarterly/yearly
  (month-end clamping, `annually` normalised to `yearly`), `firstRunDate`
  advances past start dates.
- `createRecurringExpense`, `getRecurringExpenses` (status/active filter,
  paging), `updateRecurringExpense`, `deactivateRecurringExpense`,
  `getRecurringExpenseStats` (counts, active amount, monthly equivalent, next
  run).
- `processRecurringExpenses({organizationId, processDate})` (also callable with
  `null` from the Temporal cron): for each active template with
  `nextRunDate <= processDate` creates an `Expense` (pending approval when the
  template requires it, approved otherwise; `isRecurring`, `recurringFrequency`,
  `recurringTemplateId` set), advances `lastRunDate`/`nextRunDate`, appends
  history, cancels at `endDate`; returns `{processed, created,
  templatesProcessed, results, errors}`.
- Routes (`routes/recurringExpense.js`): validation aligned with the model
  (frequency list incl. yearly; name or description), `submittedBy` from the
  auth user, role scoping on templates/stats; fixed the default `active` query
  parsing (boolean vs string) that returned an empty list (`6fb712a`).

**Smart expenses made real** — `services/smartExpenseService.js`:
- `scanReceipt(imageBase64, mimeType)`: Gemini via Vertex AI (model
  `EXPENSE_AI_MODEL`/`INVOICE_AI_MODEL`/`gemini-2.5-flash`) with a structured
  JSON schema (merchant, date, amount, tax, currency, category, subcategory,
  paymentMethod, items, confidence); returns `{success, data}` or a clear error
  when AI is not configured.
- `categorizeExpense`: Gemini structured output first, deterministic keyword
  rules as fallback (`source: 'gemini' | 'rules'`).
- `detectDuplicateReceipts(receiptHash, organizationId)`: real lookup on
  `Expense.receiptMetadata.hash`/`receiptHash`.
- `POST /api/expenses/parse-receipt`: the route the on-device OCR flow calls
  (`QuickExpenseCaptureView` → `parseReceiptText`), using
  `ocrService.parseReceiptText` (previously 404, fell back to `ocr/parse`).
- `validateExpensePolicy` and `calculateMileage` kept.

**Tests** — `tests/expense_controller_contract.test.js` extended (12 tests:
role scoping, analytics options, employee cannot approve, ownership, export
scoping, create as caller) and `tests/unit/expenseAnalytics.test.js` (10 tests:
analytics aggregation & zero-filled trend, self scope, CSV escaping, recurring
dates/processing/validation/stats, smart fallback rules, duplicate detection).

**QA seed** — `scripts/seed_expenses_qa.js` (idempotent, marker
"QA expense seed"): 18 expenses across 5 months, 6 categories, 3 statuses, 3
submitters, 2 clients (Nia Ndia, Sia Sil), most with receipts; 2 active
recurring templates (Office rent $1,800 monthly; Coffee and milk supplies $35
weekly).

### 4.3 Flutter (commit `a4f2dd8e`)

- `models/expense_analytics_model.dart`: typed `ExpenseAnalytics`,
  `ExpenseSummary`, `CategorySpend`, `MonthlySpend`, `SubmitterSpend`,
  `ClientSpend`, `ApprovalsSnapshot`, `OldestPendingExpense`,
  `RecurringOverview`, `RecurringTemplate`, `RecurringStats`, `ExpensePage`.
- `models/expense_model.dart`: added `subcategory`, `isReimbursable`,
  `approvalNotes`, `supportItemName`, `supportItemNumber`.
- `data/expense_repository.dart`: `getExpensesPage` (filters + paging),
  `getExpenseAnalytics`, `exportExpensesCsv`, recurring template
  list/create/cancel, `getRecurringStats`, `processRecurringExpenses`;
  `createExpense` now falls back to the offline outbox (see §5).
- `providers/expense_provider.dart`: state extended with analytics,
  paging/filters, recurring templates/stats, `lastAddQueuedOffline`; methods
  `fetchExpenses`, `loadMore`, `applyFilters`, `fetchAnalytics`, `loadDashboard`,
  `fetchRecurring`, `createRecurringTemplate`, `cancelRecurringTemplate`,
  `processRecurringExpenses`.
- **Dashboard tab** (`views/widgets/expense_dashboard_tab.dart`):
  - period selector (This month / Last 30 days / This quarter / This year)
    driving the analytics query;
  - KPI tiles: Total spend / My spend (employees), Pending approval, Approved,
    Rejected, Reimbursable, Average expense — all from server-side aggregates;
  - Approvals waiting card (admin, when pending > 0): pending count/amount,
    oldest waiting expense, quick Approve / Reject, Open queue;
  - Spend trend (fl_chart bar chart, 6 months, zero-filled);
  - By category (horizontal bars with amount, share and count);
  - Insights: receipt coverage bar + missing-receipt warning, active recurring
    count + monthly equivalent, top submitters and spend by client (admin);
  - Quick actions and Recent Expenses (opens the detail screen).
  - Employee view hides approvals snapshot, submitters and client allocation.
- **Expense List tab** (`expense_list_tab.dart`): search (450 ms debounce),
  status chips (All/Pending/Approved/Rejected), category dropdown, total count,
  paginated list with "Load more (N remaining)", empty states, card shows
  receipt/recurring chips and submitter.
- **Recurring tab** (`expense_recurring_tab.dart`): stat boxes (active,
  monthly equivalent, next run, total), admin "Process due now", new-template
  dialog (description, amount, category, frequency, start date, requires
  approval), template cards with status/frequency/category chips and cancel.
- **Reports tab** (`expense_reports_tab.dart`): period selector, summary tiles
  (counts + amounts), category breakdown, trend and "Export report (CSV)" —
  opens the system "Save to" picker (see §6), showing saved/cancelled states.
- **Approvals tab** (admin only): kept, now uses the shared `_quickApprove` /
  `_quickReject` and refreshes analytics.
- **Smart Expenses screen** (`smart_expense_dashboard.dart`): real stats from
  analytics (with receipts, categorised, missing receipts, total), Scan Receipt
  → `QuickExpenseCaptureView`, Categorize dialog → `POST expenses/categorize`,
  Policy Check dialog → `POST expenses/validate-policy`, Calculate Mileage →
  `MileageTrackerView`.
- **Add Expense** (`add_expense_view.dart`): shows "Expense saved offline — it
  will sync when you are back online" when the repository queued the expense.
- **Tests**: `expense_dashboard_redesign_test.dart` (7: admin/employee
  dashboards in light/dark, period selector callback, 320 px layout, model
  parsing, period ranges) and the existing `expense_dashboard_layout_test.dart`
  (5: 320 px in en/de × light/dark, heading shrink) — all pass.

### 4.4 Verified on the emulator (QA org)

- Admin (Billing Admin): This month **$433.90 / 7 expenses**, Pending approval
  **$78.20 (2 waiting)**, Approved $332.90 (4), Rejected $22.80 (1),
  Reimbursable $433.90, Average $61.99; approvals snapshot with the oldest
  waiting expense and Approve/Reject; trend Jul–Dec; categories Supplies
  $126.40 · 29 %, Professional Services $89.00 · 21 %, Administration $79.00 ·
  18 %, Travel $75.30 · 17 %, Client Support $64.20 · 15 %; receipt coverage
  6/7 · 86 % (1 missing); 2 active recurring · $1,951.67/mo; top submitters
  (worker $229.10 · 3, admin $168.00 · 2, roi $36.80 · 2); by client Sia Sil
  $126.40, Nia Ndia $116.70.
- Employee (Billing Worker): **My spend $229.10 / 3 expenses**, pending $64.20
  (1 waiting), approved $164.90 (2), no approvals queue, no submitters/clients
  insight, 5 tabs (no Approvals).
- Expense List: 18 total, search + chips + category filter, cards with status
  badges and receipt markers.
- Approvals: pending cards with Approve/Reject/View.
- Reports: period tiles, category split, trend, export button.
- Recurring: 2 templates (Coffee and milk supplies weekly $35; Office rent
  monthly $1,800 needs approval), stats and Process due now.
- Checked in light and dark themes.

---

## 5. Employee Offline Mode

Full detail in `offline_mode.md`. Summary:

### 5.1 What works offline
- **Shift logging**: clock in (`POST active-timers/start`), clock out
  (`POST active-timers/stop`), worked time incl. sleepover disturbances /
  active-night conversion (`POST setWorkedTime`), progress notes (`POST notes`,
  free text and structured).
- **Expenses** with receipt photos (`POST expenses/create`; photos stored
  locally and uploaded on replay) and **mileage trips** (`POST api/trips`).
- **Reads**: employee home upcoming shifts (existing `HomeCacheService`) and
  the shift's client/appointment details (`OfflineCache` — cached on success,
  served when the live fetch fails).

### 5.2 Client — `OfflineOutbox` (`lib/app/core/services/offline/offline_outbox.dart`)
- Hive box `offline_outbox`; items store kind, label, endpoint/method/body (or
  typed args for worked time), local file paths, `idempotencyKey`, timestamps,
  attempts, `lastError`, status (`pending`/`failed`).
- `enqueue` persists then schedules an immediate sync (800 ms).
- `sync()` replays oldest-first, one at a time, 450 ms apart:
  - `X-Offline-Replay: 1`, `X-Idempotency-Key`, `X-Offline-Queued-At` headers
    through `ApiMethod.replayOffline` / `replayWorkedTime` (30 s timeout).
  - `409`/`429` retried on the same item (honouring `Retry-After`); 2xx removes
    the item.
  - permanent 4xx → item marked **failed** (Retry/Discard in Offline Mode),
    next item continues.
  - network error / 5xx → run pauses, remaining items stay pending, backoff
    retry (10 s → 30 s → 1 m → 2 m) runs while pending items remain; resets on
    reconnect.
- Triggers: app start (`main.dart`, `main_development.dart`,
  `main_production.dart`), connectivity restored, after enqueue, and Sync now.
- `WorkedTimeQueueService` is now a facade over the outbox; legacy
  `worked_time_queue` entries are migrated at init.
- `OfflineCache` (`offline_cache.dart`): SharedPreferences JSON cache with
  `cachedAt`, plus last-sync timestamp.

### 5.3 Offline Mode screen (`offline_sync_dashboard.dart`)
Online/offline status card, queued vs needs-attention counts, last sync, Sync
now (disabled offline / when empty / while syncing), pending & failed item
cards (kind icon, label, time, status chip, error box, Retry/Discard), and an
info card listing what syncs.

### 5.4 Backend — `middleware/offlineReplay.js` (commits `661456c`, `cc1c5e4`)
- `isOfflineReplayRequest` / `skipForOfflineReplay(limiter)`: replay requests
  skip the global per-IP limiter (wrapped in `app.js`) and the per-route write
  limiters on `expenses/create`, `setWorkedTime`, `active-timers/start|stop`,
  `notes` POST and `trips` POST.
- Dedicated replay allowance: `offlineReplayGate` on `/api` — only replay
  requests are counted, 600 per 15 min keyed by user email
  (`X-Offline-User`/`req.user.email`) falling back to the default IP key.
- `idempotencyGuard` (after `authenticateUser`, only when `X-Idempotency-Key`
  is present):
  - atomic claim via `findOneAndUpdate` upsert on `IdempotencyRecord`
    (`includeResultMetadata: true` + `returnDocument: 'after'`; mongoose 8
    returns the document directly otherwise, which made every first attempt
    look like an in-progress claim — fixed in `cc1c5e4`);
  - unique index `{userEmail, key}`, 24 h TTL;
  - first request runs the handler; the `res.json` wrapper stores the 2xx
    status + body;
  - retries with the same key get the stored response back
    (`X-Idempotent-Replay: true`) without running the handler;
  - concurrent duplicate → `409 IDEMPOTENCY_IN_PROGRESS`;
  - 5xx deletes the claim; claims older than 2 min are taken over.
- Worked time also has a business-level guard: unique sparse index
  `{userEmail, clientRequestId}` on `WorkedTime` and `setWorkedTime` returns
  the existing row (`idempotent: true`).

### 5.5 Verified on the emulator
1. Airplane mode on → logged an expense ("Offline taxi to participant", $37.50)
   and a mileage trip (Office → Participant home, 12.5 km); Offline Mode showed
   `OFFLINE`, 2 queued, "Waiting for connection".
2. Airplane mode off → expense replayed and synced; trip was rejected once
   (`clientId: null` validation), synced after Retry → "All synced".
3. DB: one expense (pending, $37.50, by billing.worker), one trip (PENDING,
   12.5 km, BETWEEN_CLIENTS), `IdempotencyRecord`s for both keys
   (`/api/expenses/create` 201, `/api/trips` 201).

### 5.6 Issues found and fixed along the way
- **Mileage trips without a client were always rejected** (pre-existing): the
  app sent `clientId: null` and the validator treats null as a value. Empty
  optional fields are now omitted when saving and null fields are stripped
  from queued bodies on replay (`069ae7e0`).
- **Flavor entrypoints never started the offline queue** — `main_development.dart`
  and `main_production.dart` have their own `main()`; the outbox now starts in
  all three entrypoints (`044827da`).
- **Mongoose 8 claim detection** (`cc1c5e4`, regression test added).
- Retry backoff now stops when only failed items remain (`6fd3a08b`).

### 5.7 Boundaries
- Idempotency keys are sent on replayed (queued) actions. Live online
  submissions don't carry a key yet, so a rapid double-tap of e.g. "Submit
  Expense" while online can still create two records (worked time is the
  exception — it always sends `clientRequestId`).
- Receipt file uploads are not keyed: a replay interrupted between upload and
  create can leave an orphan uploaded file, but the expense record is created
  once.
- Two different devices queueing the same real-world action get different keys.

### 5.8 Tests
- Backend `tests/unit/offlineReplay.test.js` (8).
- Flutter `offline_outbox_test.dart` (9), `offline_sync_dashboard_test.dart`
  (3), `worked_time_queue_test.dart` (2).

---

## 6. Export buttons use the system "Save to" picker

The app convention (payroll exports, payslips, timesheets, invoice PDFs,
claims) is: **Download / Save / Export → `FilePicker.saveFile`** (Storage
Access Framework on Android, document picker on iOS) with cancel detection;
the share sheet is kept only for explicit **Share** actions.

- `expense_reports_tab.dart`: "Export report (CSV)" now opens
  `FilePicker.saveFile` (suggested name `expenses-YYYY-MM-DD.csv`), picker-open
  guard, cancel shows "Save cancelled", success shows the saved path.
  Verified on the emulator: the Android "Save to" dialog opened and saved
  `/sdcard/Download/expenses-2026-12-21.csv` (683 bytes, role-scoped rows).
- `workforce_export_helper.dart`: `shareTextFile`/`shareBytes` (which used
  `Share.shareXFiles`) replaced by `saveTextFile`/`saveBytes` built on
  `FilePicker.saveFile`, returning an `ExportSaveResult`
  (`saved`/`cancelled`/`error`); updated callers: Workforce Planning, Resource
  Allocation, Performance Analytics, Quality Assurance, Business Intelligence,
  Report Builder (CSV/JSON/PDF).
- Audit: remaining `SharePlus` usages are genuine Share actions (payroll export
  share, timesheet "Share PDF", payslip share, invoice share, organisation
  invite, SIL agreement "Share PDF", PDF viewer share) or the unused legacy
  `download_service.dart`.

---

## 7. Earlier work in this session (see linked docs for detail)

- **Document send / email** (`document_send_plan.md`): unified Send Document
  sheet across invoices, payslips and exports with correct recipients and
  context; default per-type email templates; org-owned Gmail mailbox with app
  password (whitespace stripped on save, seed preserves org Email Settings);
  real email sending and setup flow hardening; price override gate; stale
  generation error cleared on retry.
- **Superannuation & leave** (`session_achievements_2026-12-20.md` §1–§2):
  admin superannuation editing for employees and admins, shared form, no
  hard-coded fund names, required `*` labels, theme-compliant Bauhaus cards;
  hours-worked leave accrual replaces the monthly credit (casuals accrue none —
  25 % loading in lieu; SCHADS cl. 31.2 5-week rule); leave taken/accrual/balance
  fixes; ObjectId → string fix for the onboarding service.
- **Real-Time Portal** (§3, §3.5): data-source audit; MongoDB persistence for
  confirmations and signatures; tracking payload contracts; mark-as-read with
  per-user unread; admin conversation provisioning and admin-only scoping;
  Temporal `StaleTrackingCleanupCronWorkflow`; worker location gated on the
  location-sharing setting + shift window (±30 min); client email instead of
  MongoDB IDs in portal headers.
- **Smart Scheduling** (`smart_scheduling.md`): `ClientServicePattern`,
  `EmployeeAvailability`, `AutoScheduleDraft`; demand from patterns + agreements
  + SIL RoC; deterministic matcher with explainable factors; approval goes live
  (assignment schedule items or approved SIL Shift docs); multi-staff SIL fix;
  Flutter dashboard, availability and service expectation screens.
- **Time zone** (§5 of the 12-20 doc): organisation state → IANA time zone
  everywhere (schedule rendering/creation, SIL roster builder, smart
  scheduling, client portal, chat window, tracking window); legacy
  `/api/scheduling` stub removed.

---

## 8. Tests & verification summary

| Suite | Command | Result |
|---|---|---|
| Backend unit | `cd backend && npx jest --testPathIgnorePatterns="integration\|seed-data\|tests/e2e"` | **150 suites / 1651 tests passed** |
| Flutter (new/changed suites) | `flutter test test/app/core/services/offline test/app/features/offline test/services/worked_time_queue_test.dart test/app/features/expenses test/app/features/invoice/invoice_ai_consent_view_test.dart` | **28 tests passed** |
| Flutter analyze | `flutter analyze lib` | clean (one pre-existing info lint) |
| Device verification | Emulator (QA org "Onboard Care Co") | AI consent, admin + employee/client/family flows, expense dashboard (light/dark), CSV save picker, offline queue → replay → DB check |

Seed / helper scripts:

| Script | Purpose |
|---|---|
| `backend/scripts/seed_billing_payroll_qa.js` | QA org, clients, invoices, payroll |
| `backend/scripts/seed_user_flow_qa.js` | Employee / client / family logins + org membership |
| `backend/scripts/seed_expenses_qa.js` | 18 expenses + 2 recurring templates |
| `backend/scripts/capture_admin_flow.py`, `capture_admin_subs.py` | Admin tile + drill-down capture |
| `backend/scripts/capture_admin_full.py`, `capture_admin_subs_full.py` | Full-length scroll capture + stitch (`base`, `tiles`, `settings`, `one`, `restitch`) |
| `backend/scripts/capture_employee_flow.py`, `capture_employee_subs.py`, `capture_client_flow.py`, `capture_family_flow.py`, `user_flow.py` | Role flows |
| `backend/scripts/build_admin_flow.py`, `build_user_flow.py`, `flow_page.py` | Flow JSON / Mermaid / HTML |
| `backend/scripts/stitch_push_admin_flow.js` (`<role>`), `stitch_mcp.js` | Google Stitch upload / MCP CLI |

---

## 9. Known limitations & open items

- **Online double-tap idempotency**: only replayed (offline) requests carry
  `X-Idempotency-Key`; extending the same guard to the live submit path would
  collapse accidental online double-taps (worked time already does).
- **Role switch without app restart**: the app caches the current user in
  memory; logging out and into a different role in the same process leaves the
  previous role cached until restart.
- **Stitch screen titles**: batch generation can return placeholder screens in
  a different order than requested, so the internal Stitch screen title may not
  match the canvas label (canvas labels are set by us and are correct).
- **User-role Stitch projects are DESKTOP-typed** (project-level device type);
  the canvas cards are sized by our instances and render the HTML correctly.
- **Unused legacy code**: `lib/app/features/invoice/services/download_service.dart`
  (still uses the share sheet, unreferenced) and `SyncManager`
  (`core/services/sync/sync_manager.dart`) — the Offline Mode dashboard now uses
  `OfflineOutbox`.
- **`backend/offlineSyncService.js` + `/api/offline/*`** remain a stub; the
  implemented offline flow replays through the normal endpoints instead.
- **Pre-existing flaky backend tests**: `admin-dev-ops` CSRF regex and
  `admin-dev-optional`/`admin-dev-ledgers` under parallel load pass
  individually.
- **Pre-existing Flutter test failures** unrelated to this session: design-shape
  ratchets (`client_invoice_run_view.dart`, `admin_onboarding_list_view.dart`),
  Material date-picker migration test, dead-code test.
- **Autofill on login**: the emulator login screen can autofill a saved account
  (including the user's own); always clear the fields or restart the app when
  switching QA roles.
