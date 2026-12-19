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
