# Unified Document Send — Plan

_Date: 2026-12-19_

## Goal

Give every document/export surface (invoices, payslips, payroll CSV, claim CSV, timesheets, service agreements, reports) a real **Send** action that emails the actual document, with the correct subject/body context, to the correct recipient (client / plan manager / employee / admin staff) through the organisation's Gmail mailbox (Email Settings: Gmail + app password), with honest success/failure feedback and no silent stubs.

## What the codebase scan found

### Backend
- **Working transports:** `orgMailService` (org Gmail, attachments supported, throws `EMAIL_SETTINGS_MISSING`), server-SMTP/Temporal invoice activity (org mailbox preferred, server SMTP fallback), `invoiceEmailDeliveryLog` (durable dedupe ledger), listmonk `emailService` (no attachments, swallows failures).
- **Inconsistent/stubbed send paths:**
  - `POST /api/invoices/:id/share` with `shareMethod: 'email'` **never sends an email** (only mints a share link); the link route `shared-invoice/:token` has no server endpoint; validation shape and service options don't match (`sharedWith` always empty).
  - SIL invoice dispatch marks the invoice `sent` even when `emailSent=false` / no recipient, and sends no PDF attachment.
  - Communication Hub SMS/email and bulk `send-messages` are stubs returning fake success.
  - Payroll exports / claim CSV / payslips / timesheets have **no send at all**; claim batch has no download endpoint.
- **Org isolation/guards:** admin document surfaces use `authenticateUser + organizationContextMiddleware + requireMatchingOrganization + requireAdminSurface`.

### App
- **Four different download behaviours:** system save picker (payroll CSV, payslip, claim CSV), share sheet labelled "Download" (PDF viewer, client portal), zip-then-share with a non-public Android path (`DownloadService`), raw filesystem-path snackbar (timesheet export).
- **Invoice share dialog:** Email/WhatsApp options only open the OS share sheet; recipient (`clientEmail` / plan manager) is never used; dead `sendInvoiceViaWhatsApp`.
- **Invoice List share button:** calls `/share` but never opens the share sheet or shows feedback — a no-op.
- **Enhanced invoice send:** emails the **admin** (`widget.email`) instead of the billed client/plan manager.
- **Auto invoice send:** sends to `billTo` (correct) via the fixed backend path.
- **Payslips / payroll export / claim CSV:** download + share only; no direct email to employee/admin.
- **Service agreement:** share sheet only; "send for signature" goes to the participant portal (not email).
- **Workforce exports:** temp file + share sheet, errors swallowed.
- **Email Settings gate** is checked on Command Desk / invoice-list FAB, not on individual share/send actions.

## Architecture

### 1. Backend — one document send endpoint

`POST /api/documents/send` (admin, org-scoped, rate-limited) → `controllers/documentController.sendDocument` → `services/documentSendService.sendDocument`.

Request:
```json
{
  "type": "invoice|payslip|payroll_export|claim_batch|timesheet|generic",
  "documentId": "<id>",
  "recipientEmail": "optional override",
  "recipientName": "optional",
  "subject": "optional override (generic requires)",
  "message": "optional note from the admin",
  "fileName": "optional override",
  "pdfBase64": "client-rendered PDF (payslip, timesheet, fresh invoice)",
  "csvContent": "CSV text (claim batch / payroll export)",
  "contentBase64": "generic binary attachment",
  "meta": { "employeeName": "...", "periodStart": "...", "periodEnd": "...", "totalHours": 38 }
}
```

Behaviour:
- **Recipient resolution (server-authoritative, override allowed):**
  | Type | Default recipient |
  |---|---|
  | invoice | `billing.recipientDetails.email` → client's linked plan manager → `client.clientEmail` → `invoice.clientEmail` |
  | payslip | `payslip.employeeEmail` |
  | payroll_export | acting admin (`userEmail`) |
  | claim_batch | acting admin (`userEmail`) |
  | timesheet | explicit `recipientEmail` (app pre-fills the employee's email) |
  | generic | explicit `recipientEmail` |
  Missing/invalid → 400 `RECIPIENT_REQUIRED` / `INVALID_RECIPIENT`.
- **Attachment:** type-specific source — stored invoice PDF artifact (`invoiceManagementService.getInvoicePdf`) or supplied `pdfBase64`; payslip/timesheet require supplied PDF; payroll export uses stored `csv`; claim batch uses supplied CSV or inline `fileRef` (R2 fallback attempted). Empty → 422 `ATTACHMENT_REQUIRED`; > 15 MB → 413 `ATTACHMENT_TOO_LARGE`. File names are sanitised; extensions limited to `.pdf`/`.csv`.
- **Email context:** HTML + plain text with a document-specific table (invoice: number, client, period, total, due date, funding-route wording; payslip: employee, period, gross/net, pay date; payroll export: period, frequency, employees, totals; claim batch: batch, period, lines, total; timesheet: employee, period, hours) and the admin's optional note (HTML-escaped).
- **Transport:** `orgMailService.sendOrgMail` (org Gmail mailbox, attachment included) with SMTP timeouts; missing settings → 409 `EMAIL_SETTINGS_MISSING`; SMTP failure → 502 `EMAIL_SEND_FAILED` with the provider message; nothing is marked sent on failure.
- **Dedupe:** `invoiceEmailDeliveryLog` keyed on `type|documentId|recipient|fileName|contentHash`; duplicate → 200 with `duplicate: true` and the original message id (no second send). Claim released on failure so retry works.
- **Audit/stamps:** invoice → `workflow.status = 'sent'` (if generated), `auditTrail.changeHistory` entry, `metadata.lastEmailedAt/To`; payslip → `delivery.lastSentAt/lastSentTo/sentCount` (new `delivery` sub-document).

Also fix `POST /api/invoices/:invoiceId/share`: `shareMethod: 'email'` delegates to `documentSendService` (requires recipient; returns `sentTo`); link sharing keeps the token flow; validation/options shape aligned so `sharing.sharedWith`/`sharedBy` record correctly.

### 2. App — shared Send Document sheet

- `ApiMethod.sendDocument({...})`.
- `lib/app/features/documents/models/document_send_models.dart` + `services/document_send_service.dart`.
- `lib/app/features/documents/widgets/send_document_sheet.dart`:
  - Shows document title, context summary, attachment name/size.
  - Recipient field pre-filled with the correct default; editable; suggestions chips when multiple (e.g. client email / plan manager email); email validation.
  - Optional note.
  - Send button with busy state + double-tap guard.
  - Success state ("Sent to <email>") with Done; duplicate state ("Already sent to <email>"); error state with message + Retry.
  - `EMAIL_SETTINGS_MISSING` → message + "Open Email Settings" button (existing `openEmailSettingsFlow`).
  - Offline/network errors shown inline.

### 3. Feature wiring

| Surface | Change |
|---|---|
| Invoice details share dialog | "Email" option opens Send sheet (recipient default: plan manager → client; attachment: stored/local PDF). Link keeps link share; PDF keeps share sheet. |
| Invoice list | Share action now opens the share sheet with feedback (fix no-op); add Send action per invoice. |
| Enhanced invoice | Send targets the invoice's billed party (`billTo.email` → client → employee → admin fallback) instead of the admin; uses unified send. |
| Auto invoices | Keep per-PDF send; recipient from `billTo` (already correct); switch to unified send service. |
| Payslips | Detail sheet gets "SEND TO EMPLOYEE" (payslip PDF, employee email prefilled); list card hint unchanged. |
| Payroll exports | Export card gets "SEND" (stored CSV, admin email prefilled). |
| Claim CSV | Generated-CSV card gets "SEND" (CSV content, admin email prefilled). |
| Timesheet export | Replace raw-path snackbar: system save picker + share sheet + "Send" to employee email. |
| PDF viewer / client portal | "Download" uses the system save picker (cancel-neutral) instead of zip-then-share / share-as-download. |
| Service agreements | Share sheet stays; add "Send to participant" using the unified send (agreement PDF, client email prefilled). |

## Edge cases covered

- Email Settings missing / unverified → explicit 409 + in-sheet shortcut to setup; no false success.
- SMTP auth failure (e.g. random QA credentials) / timeout → honest error with provider message; claim released; nothing marked sent.
- Duplicate taps/retries → busy guard + delivery-ledger dedupe.
- Missing attachment / empty PDF / >15 MB / unsupported extension → blocked before send with clear message.
- Missing or invalid recipient; document without client email → recipient required, never silently emailed to admin.
- Cross-org / deleted document → 404; admin-only guard.
- Superseded payslip / failed invoice → resend allowed, context reflects document state.
- Offline → error + retry; cancel paths neutral (save picker, share sheet, dialogs).
- Multi-invoice enhanced run → each PDF uses its own invoice number/recipient.

## Verification

- Backend unit tests: `documentSendService` (all types, recipient resolution incl. plan manager, missing settings, SMTP failure, dedupe, size/empty validation, cross-org, audit stamps), controller/route guard test, share-email delegation.
- Flutter tests: `SendDocumentSheet` widget tests (prefilled recipient, validation, missing settings shortcut, success/duplicate/error/retry, double-tap), service/model tests, updated existing invoice/payslip tests.
- Deploy backend to `dev`, rerun seed (Email Settings exist), emulator verification of each wired surface (light + dark where UI changed), including honest SMTP failure with the random QA mailbox and success state via mocked/unit tests.

---

# Implementation & verification report

## Backend delivered

- `services/documentSendService.js` — `sendDocument({organizationId, userEmail, type, documentId, recipientEmail, message, …})`:
  - Types: `invoice`, `payslip`, `payroll_export`, `claim_batch`, `timesheet`, `generic`.
  - Recipient resolution: invoice → `billing.recipientDetails.email` → `billingRoutingService.resolveBillingRecipient(client)` → client email → invoice client email; payslip → employee email; payroll export / claim batch → acting admin email; timesheet / generic → explicit recipient. Explicit override validated (400 `INVALID_RECIPIENT`); no recipient → 400 `RECIPIENT_REQUIRED` (never silently emails the admin).
  - Attachments: invoice uses supplied `pdfBase64` or stored artifact via `InvoiceManagementService.getInvoicePdf`; payslip/timesheet require supplied PDF; payroll export uses stored `csv` or supplied CSV; claim batch uses supplied CSV or inline `fileRef` (R2-only batches need the CSV content, which the app supplies); generic accepts `contentBase64`/`pdfBase64` PDF or CSV. Empty → 422 `ATTACHMENT_REQUIRED`; >15 MB → 413 `ATTACHMENT_TOO_LARGE`; non-PDF/CSV extension → 400 `UNSUPPORTED_ATTACHMENT`.
  - Transport: `orgMailService.sendOrgMail` (org Gmail mailbox) with SMTP timeouts (`connectionTimeout`/`greetingTimeout` 15 s, `socketTimeout` 20 s); `EMAIL_SETTINGS_MISSING` → 409; SMTP failure → 502 `EMAIL_SEND_FAILED` with the provider message; delivery-ledger claim released on failure.
  - Dedupe: `invoiceEmailDeliveryLog` keyed on `type|documentId|recipient|fileName|sha256(content)`; duplicate → 200 with `duplicate: true` and no second send.
  - Context: HTML + plain-text email with document-specific rows (invoice number/period/total/due/funding; payslip employee/period/gross/tax/net; payroll export period/employees/totals; claim batch/period/lines/total; timesheet employee/period/hours) and the admin's optional note (HTML-escaped).
  - Audit stamps: invoice `workflow.status = 'sent'` (when generated), `metadata.lastEmailedAt/To`, `billing.recipientDetails.dispatched*`, `auditTrail.changeHistory` entry; payslip `delivery.lastSentAt/lastSentTo/sentCount` (new schema fields).
- `controllers/documentController.js`, `routes/documentRoutes.js` mounted at `/api/documents` (`POST /api/documents/send`), guarded by `authenticateUser + organizationContextMiddleware + requireMatchingOrganization + requireAdminSurface` + 60/15 min rate limit + validator.
- `POST /api/invoices/:invoiceId/share`: `shareMethod: 'email'` now delegates to `documentSendService` (actually emails the invoice PDF and returns `sentTo`); link sharing passes the correct `sharedWith`/`sharedBy` shape so share history records the recipient.
- `services/orgMailService.js`: SMTP timeouts added; returns `{success, messageId}`.
- `models/Payslip.js`: `delivery` sub-document.

## App delivered

- `lib/app/features/documents/models/document_send_result.dart`, `services/document_send_service.dart`, `widgets/send_document_sheet.dart`, `helpers/invoice_send_helper.dart`; `ApiMethod.sendDocument`.
- Send sheet: document/context/attachment summary, prefilled recipient + suggestion chips, optional note, client-side email validation, busy guard, success / already-sent / error states, Retry, and "Open Email Settings" shortcut on `EMAIL_SETTINGS_MISSING`.
- Wired surfaces:
  - Invoice list: new Send action (stored/local PDF, client or plan-manager recipient); Share now opens the system share sheet with the invoice link and shows feedback (was a silent no-op).
  - Invoice detail: new full-width SEND INVOICE action; share dialog's Email option opens the Send sheet instead of the generic OS share sheet.
  - Enhanced / Auto invoices: emails go to the billed party (`billTo.email` → client → employee → admin fallback) via the unified endpoint when the invoice id is known (legacy endpoint fallback otherwise); invoice id now retained from persistence.
  - Payslips: SEND TO EMPLOYEE in the detail sheet (admin only) with employee email prefilled.
  - Payroll exports: SEND on each generated export (stored CSV, admin email prefilled).
  - NDIS claim CSV: SEND on the generated CSV card (CSV content + batch id, admin email prefilled).
  - Timesheet export: Save PDF (system picker) / Share PDF sheet replaces the raw-path snackbar.
  - PDF viewer and client portal invoice PDF: real system save picker with neutral cancel (removed Android zip-then-share and share-as-download); removed the unnecessary storage-permission gate on invoice PDF share.
  - Claim CSV send sheet formats period dates as `YYYY-MM-DD`.

## Edge cases exercised

- Invalid recipient → inline validation, no request.
- Missing recipient (document without email) → blocked, recipient required.
- Random Gmail credentials → real Gmail 535 surfaced verbatim with Retry; nothing marked sent; delivery claim released.
- Duplicate delivery → "ALREADY SENT" state, no second send.
- Missing/empty PDF, oversize attachment, unsupported extension → explicit errors (unit tests).
- Cross-org / deleted document → 404; admin-only guard (unit tests).
- Missing Email Settings → 409 + in-sheet shortcut to Email Settings (widget test).
- Double-tap while sending → single request (widget test).
- Save picker cancel → neutral "Save cancelled".

## Tests

- Backend: `tests/unit/documentSendService.test.js` (18 tests), `tests/unit/documentController.test.js` (5 tests); full unit suite **1564 passed**.
- Flutter: `test/app/features/documents/document_send_service_test.dart` (6), `send_document_sheet_test.dart` (8), updated `send_invoice_service_test.dart` (documentId path) and `payslips_view_test.dart` (Send button admin/employee); related suites **144 passed**, `flutter analyze` clean.

## Emulator verification (registered QA admin; light + dark)

- Payslips → detail → SEND TO EMPLOYEE: sheet showed `Payslip_Pat_Perm_2026-12-14_2026-12-27.pdf · 5.3 KB`, recipient prefilled `payroll.perm@mailinator.com`; invalid email blocked with "Enter a valid email address"; valid send reached `/api/documents/send` (payload with pdfBase64 + note) and surfaced the Gmail 535 error with RETRY SEND (light + dark screenshots).
- Invoice List → Send invoice: sheet showed `invoice_INVVPM6210FL.pdf · 5.7 KB` (stored artifact fetched by backend), recipient prefilled client email, suggestion chip; send surfaced 535.
- Invoice List → Share: opened the Android share chooser with the invoice link text (previously no-op).
- Payroll Export → SEND: sheet showed the stored CSV (`1.8 KB`, 3 employees, gross $5,047) with admin email prefilled; send surfaced 535.
- NDIS Claiming → generate 19–25 Dec batch (4 lines, $2,045) → Send CSV: sheet showed `claim_batch_712c553a.csv · 726 B` with admin email prefilled; send surfaced 535.

## Known limitations / follow-ups

- Actual delivery requires a real Gmail address + app password in Email Settings; with the seeded random credentials every send honestly fails at Gmail auth (535).
- R2-only claim batches need the CSV supplied by the app (the generated-CSV card does); historical batches without inline CSV would need a backend download route (none exists today).
- The invoice share link (`/shared-invoice/<token>`) still has no public server route (pre-existing); email/PDF sending is the reliable delivery path.
- Service agreements keep the existing portal "send for signature" flow and share sheet; they are not wired to the generic Send sheet.
- Timesheet email send is not exposed (employee-facing screen, backend send is admin-only); Save/Share fixed.
- Communication Hub SMS/email and bulk `send-messages` remain text-message stubs, outside this document-delivery scope.

---

## Addendum — default email templates & real-mailbox test (2026-12-20)

### Default templates per document type
- Added `services/documentEmailTemplates.js` with one default template per type (`invoice`, `payslip`, `payroll_export`, `claim_batch`, `timesheet`, `generic`): default title, subject, intro and context rows per type, shared HTML/text layout, header with the **sending organisation's own name** (loaded from its own `Organization` record) and a generic footer.
- Templates are organisation-agnostic: no hard-coded organisation names/addresses; the only tenant data rendered is the sending organisation's name plus the org-scoped document's own fields. Every value is HTML-escaped; empty rows are omitted; unknown types fall back to the generic template; subject/intro overrides are honoured.
- `documentSendService` now renders through `renderDocumentEmail(...)`; tests in `tests/unit/documentEmailTemplates.test.js` cover every type, org-agnostic rendering (org A vs org B vs none), escaping, overrides and fallback. Backend unit suite: **1571 passed**.

### Real-mailbox delivery test
- `backend/.env` contains `ADMIN_EMAIL` (Gmail) and `APP_PASSWORD` (no `OWNER_EMAIL` key). The seed supports `SEED_REAL_MAIL=1` to store this mailbox (app password whitespace-stripped) instead of the random QA credentials; `resolveOrgMailCredentials` decrypt verified locally.
- Seeded the registered QA org with the env mailbox and attempted a real invoice send from the app to the mailbox address. The request reached `/api/documents/send`, the backend resolved the stored PDF and attempted Gmail SMTP, and Gmail returned `535-5.7.8 Username and Password not accepted` (BadCredentials) — the stored app password is no longer valid. The failure was surfaced honestly in the Send sheet with Retry (nothing marked sent).
- To confirm real delivery: generate a fresh Gmail app password for `ADMIN_EMAIL`, update `APP_PASSWORD` in `backend/.env`, re-run `SEED_REAL_MAIL=1 node scripts/seed_billing_payroll_qa.js`, then send from the app (or update the app password in Email Settings).
- Mailinator: no API token/credentials were available for reading public inboxes; the env mailbox is Gmail, so inbox verification would need IMAP/mailbox access.

### Design-hook suppression
- `overused-font` finding for `Arial` in the transactional email HTML template was suppressed (user approved) via `impeccable hooks ignore-value overused-font "Arial"` (system-safe stack for email clients, not an app UI surface).

---

## Addendum 2 — org-owned mailbox only, app-password whitespace, state refresh (2026-12-20)

### Email source of truth
- Removed the temporary env-mailbox shortcut from the QA seed. Document emails always use the organisation's own Email Settings (`InvoicingEmailDetail` + `InvoicingEmailKey`), resolved by `orgMailService` for the sending organisation; no `OWNER_EMAIL`/`ADMIN_EMAIL`/`APP_PASSWORD` env references remain in the seed or document send path. The app-email (listmonk) flows for auth/onboarding/notifications are untouched.
- Seed now **preserves an existing active Email Settings record** and only bootstraps random placeholder credentials when none exist (`SEED_RESET_EMAIL=1` forces a reset). Verified: re-running the seed kept the admin-configured mailbox.

### Gmail app-password whitespace
- Gmail shows app passwords as `abcd efgh ijkl mnop`; SMTP expects 16 characters without whitespace.
- Server: `orgMailService.resolveOrgMailCredentials` strips all whitespace from the decrypted app password (fixes already-saved spaced passwords, and applies to every org-mail transport: document send, SIL dispatch, quote emails, Temporal invoice email).
- Client: `ApiMethod.addUpdateInvoicingEmailDetail` strips whitespace before encrypting new saves.

### Email Settings refresh state fix
- `InvoicingEmailView` now stores its details future and re-fetches after returning from the update form (plus refreshes the shared `invoicingEmailSetupProvider` gate state), so updated details appear immediately without leaving and reopening the screen.
- `openEmailSettingsFlow` also refreshes the gate state on return. Widget test: `test/app/features/invoice/invoice_email_view_refresh_test.dart`.

### Real delivery verification
- Admin configured `pratikshatiwaricareservice@gmail.com` + new app password in the app's Email Settings (password contained spaces).
- Real invoice send from Invoice List → Send invoice (`INVVPM6210FL`, 5.7 KB PDF): **SENT** — "Emailed to pratikshatiwaricareservice@gmail.com."
- Re-sending the same invoice to the same recipient: **ALREADY SENT** (delivery-ledger dedupe; not sent twice).
- Real payslip send (device-rendered PDF, 5.3 KB): **SENT** to the same mailbox.
- Backend unit suite: 1575 passed; new `tests/unit/orgMailService.test.js` covers whitespace stripping, normal passwords, missing key/detail and bad ciphertext.

---

# Session achievements — detailed record (2026-12-19 → 2026-12-20)

## A. Unified document delivery (end-to-end)
- **Backend endpoint** `POST /api/documents/send` (`services/documentSendService.js`, `controllers/documentController.js`, `routes/documentRoutes.js`): types `invoice`, `payslip`, `payroll_export`, `claim_batch`, `timesheet`, `generic`. Server-side recipient resolution (plan manager → client for invoices; employee for payslips; acting admin for exports/claims; explicit for timesheets/generic) with validated override, attachment checks (PDF/CSV only, ≤15 MB), delivery-ledger dedupe, audit stamps on invoices (`workflow.status`, `auditTrail`, `metadata.lastEmailed*`) and payslips (`delivery.lastSent*`), and honest error codes (`EMAIL_SETTINGS_MISSING` 409, `EMAIL_SEND_FAILED` 502, `RECIPIENT_REQUIRED` 400, `ATTACHMENT_REQUIRED` 422, `ATTACHMENT_TOO_LARGE` 413, `DOCUMENT_NOT_FOUND` 404).
- **Email source of truth**: organisation-owned Email Settings only (`InvoicingEmailDetail` + `InvoicingEmailKey` via `orgMailService`). No env mailbox vars; seed preserves an existing active configuration and only bootstraps random placeholders when none exists (`SEED_RESET_EMAIL=1` resets). App-email (listmonk) flows untouched.
- **Default templates** (`services/documentEmailTemplates.js`): one organisation-agnostic template per type; only the sending organisation's own name is rendered; all values HTML-escaped; overrides honoured; generic fallback.
- **Gmail app-password whitespace**: server strips whitespace after decrypting (`orgMailService`), client strips before encrypting new saves (`ApiMethod.addUpdateInvoicingEmailDetail`), so `abcd efgh ijkl mnop` authenticates as 16 characters.
- **Email Settings state refresh**: `InvoicingEmailView` refetches details and refreshes the setup gate after returning from the update form; `openEmailSettingsFlow` refreshes the gate on return (widget test `invoice_email_view_refresh_test.dart`).
- **App surfaces wired**: Invoice list Send + working Share; Invoice detail SEND INVOICE + Email share option; Enhanced/Auto invoice emails use unified send with billed-party recipient; Payslips SEND TO EMPLOYEE; Payroll Export SEND; Claim CSV SEND; Timesheet Save/Share; PDF viewer + client portal real save pickers.
- **Real delivery verified** with the admin-configured mailbox (`pratikshatiwaricareservice@gmail.com`): invoice PDF SENT; repeat send → ALREADY SENT (dedupe); payslip PDF SENT.

## B. Superannuation on payslips — questions answered & fixes
- **"Rest Super - PERM9988"**: the superannuation row's detail text is `<fundName> - <memberNumber>` from the employee's onboarding record (`steps.superannuation`). Rest Super is the fund name; PERM9988 is the member number (seeded for the QA employee). The amount is Superannuation Guarantee (SG) computed on OTE by `taxService.calculateSuper`.
- **Capture UI**: onboarding step 4 (`SuperannuationForm`, APRA/SMSF toggle, fund name/ABN/USI/member number/name, or SMSF name/ABN/ESA/BSB/account) → `PUT /api/onboarding/step/superannuation`. There was **no post-onboarding view/update UI**, and the backend `OnboardingRecord.steps.superannuation` schema silently dropped fundType/fundAbn/employeeName/SMSF fields.
- **Fixes**: extended `OnboardingRecord` schema to persist all super fields; added validation on the onboarding step route; added an employee **Superannuation** screen (`SuperannuationSettingsView`, entry in Employee Home → Personal Settings) that loads saved details and updates them after onboarding (no `currentStep` sent, so onboarding progress is untouched). Payslip PDF/detail now label the fund and member number clearly (`Rest Super · Member PERM9988`).

## C. Leave data — questions answered & fixes
- **Where leave is captured**: employee `LeaveRequestForm` → `POST /api/requests/create` with `type: 'TimeOff'` and `details: {leaveType, startDate, endDate, totalHours, reason}` (stored in `Request`). Admin approves/declines via `PUT /api/requests/:id/status`; approval deducts the leave balance via `LeaveBalanceService.updateBalance`. A separate legacy `LeaveRequest` collection/`leaveService.submitLeaveRequest` exists but the app does not use it.
- **What "Balance" means**: stored `LeaveBalance.currentBalance` in hours (available leave balance), shown in the Leave tracker (with `hours / 7.6` days estimate) and snapshotted onto payslips. It is credited by the monthly `HolidayBalanceAccrualCronWorkflow` (default 7.6 annual + 3.8 sick hours/month, idempotent per month) and by manual adjustments, and debited when leave is approved.
- **"Taken"** on a payslip = approved leave overlapping the pay period; **"Accrued"** = this period's accrual from hours worked (`0.0769` annual / `0.0385` sick per ordinary hour).
- **Bugs found & fixed**:
  1. `updateBalance` used `leaveType.replace('Leave','')` so app labels (`"Annual Leave"`, `"Personal / Carer's Leave"`) produced invalid enum values and approval failed; now normalised (`normalizeLeaveType`) everywhere.
  2. Payslip leave-taken only read the legacy `LeaveRequest` collection, so app-submitted approved `TimeOff` requests never appeared; now both collections are counted and requests crossing the period boundary are prorated by days.
  3. Casual employees accrued annual/sick leave; now accrual is zero for casuals.
  4. Personal/carer's leave now draws from the combined personal + sick pool for balance checks and deductions; the Leave tracker "Personal / Sick Leave" card sums both.
  5. Leave forecast reported accrued/taken as 0 (read fields not returned by `getBalances`); now reads the annual balance row's counters.
  6. Payslip PDF/detail labels clarified: `Taken`, `Accrued (period)`, `Balance (available)` with an explanatory note; detail sheet shows taken + accrued + balance in hours.
- **Tests**: `tests/unit/leaveBalanceService.test.js`, updated `tests/payroll/payrollExportService.test.js` (casual accrual 0, app-label leave, proration); backend suite 1584 passed; Flutter superannuation widget tests + related suites passed.

## D. Admin-side superannuation editing + hours-worked leave accrual (addendum)

### Admin superannuation edit
- **Backend**: `GET /api/onboarding/admin/superannuation/:userId` and `PUT /api/onboarding/admin/superannuation/:userId` (requireAdmin, org-scoped to the acting admin's organisation — cross-org user IDs return 404). The GET returns the user plus `steps.superannuation`; the PUT allowlists super fields and writes via `OnboardingService.updateStep(user._id, 'superannuation', data)` without touching `currentStep`, so onboarding progress is preserved. Reuses the same field validation as the onboarding step (APRA/SMSF fund type, 11-digit ABN, USI ≤ 20, member number ≤ 40, SMSF ESA/BSB 6 digits/account 1-9 digits).
- **App**: `AdminSuperannuationView` (Command Desk → People & Payroll → **Superannuation**) lists the organisation's employees (search by name/email; the admin's own account is tagged **YOU**), and `AdminEmployeeSuperannuationView` opens the shared `SuperannuationDetailsForm` pre-filled with that employee's saved details. Employees still edit their own details from Employee Home → Personal Settings.
- **Tests**: `tests/unit/onboardingAdminSuperannuation.test.js` (5 tests: read own/employee, 404 cross-org/unknown, allowlist + validation, preserves onboarding progress).

### Leave accrual: hours-worked replaces fixed monthly credit
- **Rule implemented**: accrual is `ordinary hours worked + paid leave taken` in the period × rate — NES 4 weeks annual (`4/52` ≈ `0.07692` h per ordinary hour) and 2 weeks (10 days) personal/carer's (`2/52` ≈ `0.03846` h per ordinary hour). Ordinary hours include penalty-rate ordinary hours (afternoon/night/weekend/public holiday) and **exclude overtime and sleepover**. Paid annual/personal leave taken counts as ordinary hours (so leave doesn't reduce future accrual); unpaid leave does not.
- **Casual employees**: accrue **no** paid leave (25% casual loading is in lieu). Payslip accrual is zero and the cron skips them.
- **SCHADS cl.31.2 — 5th week of annual leave**: an employee who works **more than 4 ordinary hours on 10 or more weekends** in their leave year qualifies for 5 weeks (`5/52` ≈ `0.09615` h per ordinary hour) annual leave. Detected from shift history (weekend dates with >4 non-sleepover ordinary hours, ≥10 → shift worker); can also be flagged explicitly via `employee.sevenDayShiftWorker` / `shiftWorker` / award flag. Home-care 24-hour care-shift variant (8+ shifts) is not auto-detected from shift data.
- **Where applied**:
  - `advancedPayrollService.calculateLeaveAccrual(hours, rate, {isCasual, isShiftWorker})` + per-shift and aggregate payroll paths now use ordinary (non-overtime) hours and the 4/5-week rate.
  - `payrollExportService` recomputes per-period accrual on `accrualHours + paid leave taken` (prorated to the pay period), with casual + 7-day shift-worker detection (`isCasualEmployee`, `isSevenDayShiftWorker`).
  - `temporal/activities/system_cron.js` `processHolidayBalanceAccrualActivity`: the fixed 7.6 / 3.8 monthly credit is replaced by hours-worked accrual for the previous calendar month. It skips balances already credited this month (idempotent), skips casuals, computes ordinary hours from WorkedTime via `calculatePayroll` (raw-hour fallback), adds prorated approved paid leave, detects 5-week shift workers over the trailing 12 months, and credits the annual row and personal (or sick) row.
- **Tests**: `tests/payroll/payrollExportService.test.js` (casual accrual 0, app-label leave + proration + paid-leave accrual basis, SCHADS 7-day shift worker 5-week accrual: 10 × 5h Saturdays → annual 0.48 / personal 0.19); backend suite 1590 passed.
- **Runtime fix found on-device**: `OnboardingService.toSafeString` maps a raw `ObjectId` instance to `''`, so passing `user._id` from a `.lean()` doc made `OnboardingRecord.findOne({userId: ''})` throw a CastError → 400 "Invalid ID format". The controller now passes `String(user._id)`; regression test added (`passes a string userId...`). Verified on the emulator: admin loaded and saved Roi Raker's super (member number, ABN, full name persisted across reopen) and the admin's own record; both light and dark themes checked. No fund name is hard-coded — the Fund Name field accepts any value (placeholder is generic).

## E. Real-Time Portal — data-source audit and fixes (2026-12-20)

Audited every data source the Real-Time Portal UI reads (dashboard preloads, Live Insights, Appointment Timeline, Secure Messaging, Service Confirmation, Family Access, admin audit views) against the backend route → controller → service → model contracts.

### Fixed
- **Service confirmations + signatures persisted in MongoDB** (`models/ServiceConfirmation.js`, `models/DigitalSignature.js`; `services/digitalSignatureService.js` rewritten). Previously in in-memory `Map`s, lost on every deploy and not shared across instances. Responses now include `id` (and `_id`) so the Dart models parse; resubmitting a confirmation upserts by appointment. Added the `home_care` checklist template the portal requests.
- **Live tracking contract**: `GET /realtime-portal/tracking/live/:appointmentId` now carries flat `latitude/longitude/accuracy/timestamp` alongside the nested `currentLocation` (client portal keeps using the nested shape). `startTrackingSession` / `stopTrackingSession` return the `TrackingSession` contract (`sessionId`, `appointmentId`, `workerId`, `status`, `startTime`).
- **Stale sessions via Temporal**: new `expireStaleTrackingSessions` service helper, `expireStaleTrackingSessionsActivity`, `StaleTrackingCleanupCronWorkflow`, registered in the worker (`temporal-worker.js`) and the schedule list (`scripts/register-temporal-schedules.js`, every 10 min, `TRACKING_STALE_MINUTES` default 30). The worker image is built by Dokploy on Oracle from the pushed repo, so the dev/prod Cloud Run deploy workflow needs no extra step.
- **Worker location publishing (app)**: `WorkerLocationPublisher` starts when the worker clocks in (`client_appointment_details_view.dart`), publishes GPS every 20 s via `POST /realtime-portal/tracking/update`, and stops/closes the session at clock-out. Live Insights now polls the REST endpoint every 10 s (fake WebSocket and the release-build placeholder removed).
- **Messaging**: `POST /realtime-portal/conversations/:conversationId/read` marks messages read for participants (an admin auditing the thread does not clear participants' unread flags) and resets only the caller's unread counter; `getUserConversations` returns `unreadForUser`; the dashboard counts only the caller's unread; Secure Messaging marks the open thread read on load and when new messages arrive. Admins loading a client's conversations now provision `conv-<scheduleId>` rows from that client's assignments, so Messaging Audit is not empty before the worker/client opens chat.
- **Checklist template**: loading confirmation for an appointment with no saved confirmation cleared the freshly loaded template (`Checklist: Not Loaded`); the viewmodel now restores the template when no confirmation exists.
- **Portal scoping**: `Routes.realtimePortal` is admin-only (deep links guarded); the dashboard preloads conversations/family/access-log and resolves the active appointment (first conversation, else today's first appointment via the client portal dashboard) for the admin-selected client. Live Insights opens `LiveTrackingView` for admins too (the org-wide `EmployeeTrackingView` remains on the Command Desk).

### Decisions
- Family invitations stay on the app email service (listmonk): it is an account-activation email like onboarding/notifications, not an organisation document, and the flow already returns an honest warning when delivery fails.
- `lib/app/features/realtime_portal/services/websocket_service.dart` is now unreferenced (no backend WebSocket server); left in place pending approval to delete.

### Tests
- Backend: `tests/unit/digitalSignatureService.test.js`, `tests/unit/realtimeTrackingService.test.js`, `tests/unit/messagingPortal.test.js`, `tests/unit/staleTrackingCron.test.js`; full suite 1606 passed.
- Flutter: `test/app/features/realtime_portal/realtime_portal_repository_test.dart`, `realtime_portal_viewmodels_test.dart` (8 tests). Pre-existing unrelated failures remain in design-shape/dead-code/date-picker ratchet tests.
