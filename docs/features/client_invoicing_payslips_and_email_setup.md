# Client Invoicing, Payslips & Email Setup — Implementation Report

_Date: 2026-12-19_

This document records what was built, found, fixed, and verified for:

1. **Client invoice generation** — NDIS time-band engine, period invoice runs, SIL billing, NDIS claiming, persisted payslips.
2. **Admin invoicing flows** — Generate Invoices / Employee Invoice / Enhanced Invoice, Auto Invoices, NDIS Claiming, SIL Management, Client Invoice Run, Invoice List.
3. **Email Settings (Gmail + app password)** — the setup that unlocks the invoicing flows, seeded with random values for QA because no real email is being sent.

---

## 1. Summary of delivered work

### Backend (`CareNest_backend`, branch `dev`)

| Commit | Summary |
|---|---|
| `3df9655` | Time-band client invoice runs, SIL/claim hardening, persisted payslips |
| `5c56df0` | Persist `periodKey` metadata for idempotent runs; seed QA admin |
| `3647eec` | Use the Sydney service date on period-run line items |
| `875bc16` | Seed QA admin org membership |
| `8a0d637` | Gmail mailbox setup for invoice/SIL dispatch; email setup hardening |
| `de37864` | Seed invoice-flow client, bank details, issuer profile, fallback rate |
| `f83c265` | Bind `sendInvoiceEmail` handler; seed org cache invalidation |

New services / models / endpoints:

- `services/ndisTimeBandService.js` — pure NDIS time-band + break splitter (Australia/Sydney wall clock).
- `services/clientInvoicePeriodService.js` — period invoice run (preview + persist, idempotent).
- `POST /api/invoice/period-generate` (`routes/invoiceManagement.js`, `endpoints/invoice_management_endpoints.js`).
- `models/Payslip.js`, `services/payslipService.js`, `controllers/payslipController.js`.
- `POST /api/payroll/payslips/generate`, `GET /api/payroll/payslips`, `GET /api/payroll/payslips/:id`.
- Legacy `POST /api/payroll-advanced/generate-payslips` now delegates to `payslipService`.
- `models/Invoice.js`: line items and metadata now persist audit fields (`ndisItemNumber`, `gstCode`, `priceCap`, `exceedsPriceCap`, band/pricing metadata, `periodKey`, `servicePeriod`, `serviceStart/End`, `registrationOverrides`, `registrationOverrideReason`, `planBudgetValidation`).
- `scripts/seed_billing_payroll_qa.js` — idempotent QA seed (billing + payroll + email settings).

### App (Flutter, branch `main`)

| Commit | Summary |
|---|---|
| `a0e9301e` | Client Invoice Run and Payslips screens |
| `89e368e6` | Real email sending, setup flow hardening, auto-invoice feedback |
| `fe8d69df` | Price overrides satisfy the missing-rate gate |
| `660bf8c4` | Clear stale generation error on retry |

New screens / files:

- **Client Invoice Run** — `lib/app/features/invoice/views/client_invoice_run_view.dart` (+ models, viewmodel). Command Desk → Invoicing & Claims.
- **Payslips** (admin generate/list/detail + PDF download/share) — `lib/app/features/payroll/views/payslips_view.dart`, `services/payslip_pdf_service.dart`, `viewmodels/payslips_viewmodel.dart`, `models/payslip_models.dart`. Command Desk → People & Payroll.
- **My Payslips** — employee home action card opens the same screen in employee mode (self-scoped API).
- `ApiMethod` methods: `generateClientPeriodInvoices`, `generatePayslipRecords`, `listPayslipRecords`, `getPayslipRecord`.
- Command Desk registry + 3D icons for `client-invoice-run` and `payslips`.

---

## 2. How the NDIS time-band engine works

`services/ndisTimeBandService.js` splits a shift into billable segments using **Sydney wall-clock boundaries** (not UTC):

- Bands: Weekday Daytime 06:00–20:00, Weekday Evening 20:00–24:00, Weekday Night 00:00–06:00, Saturday, Sunday, Public Holiday (whole calendar day; PH overrides weekend/weekday).
- `splitShiftIntoBands({startTime, endTime, totalHours, breakMinutes, breakStart, holidaySet})`
  - Handles shifts crossing midnight, day, band and PH boundaries, and DST transitions.
  - End ≤ start with no `totalHours` → empty; missing `endTime` derives from `startTime + totalHours + breakMinutes`.
  - Break minutes are deducted from the segment containing `breakStart` when known, else from the first segment; never negative.
  - Consecutive same-band/same-day segments merge; hours rounded to 2 dp.
- `stripBandSuffix` / `isBandVariantOf` identify catalogue siblings by name stem (band siblings do **not** share the item-number prefix; e.g. `01_011` Weekday Daytime vs `01_013` Saturday).

### Band item resolution (`clientInvoicePeriodService.resolveBandItem`)

- Base item comes from the assignment (`assignedNdisItemNumber`), else `workedTime.ndisItem`, else skip with warning.
- Stem = item name minus trailing band suffix. Sibling = same stem + ` - <Band Label>` (with `- High Intensity` stem when high-intensity).
- Effective-dated lookup (`startDate <= serviceDate <= endDate`, fallback latest).
- Unbanded items (e.g. sleepover) bill as-is without warning.
- Missing sibling → falls back to the base item and emits an `unresolved_band_item` warning.

### Pricing per segment

1. Custom price (client-specific → org → fallback base rate) via `invoiceGenerationService.getPricingForItem`.
2. NDIS cap for the client's state + service postcode via `priceValidationService.validatePrice` (no org registration side effects passed in; registration handled explicitly next).
3. Proposed price = custom price if present, else the cap. Above-cap prices clamp to the cap with `price_capped` warning.
4. Missing price / unknown item / no cap → line skipped with `missing_price` warning.
5. Registration rules via `ndisRegistrationPricingService.applyRuleToLine`:
   - Unregistered (`applying` counts as unregistered): modifier categories clamped to cap × factor (`registration_clamped`), blocked categories skipped with `blocked_category` unless `allowBlockedItems` + `overrideReason` (≥10 chars), which is recorded in `metadata.registrationOverrides`.
6. Line items carry the **Sydney service date** (`YYYY-MM-DDT00:00:00Z`) so claim CSV/BPR dates are correct; `pricingMetadata.segmentStart/End` keeps the real instants.

### Period run behaviour

- `generatePeriodInvoices({organizationId, from, to, clientEmails?, persist, allowBlockedItems, overrideReason, actor, silMode})`.
- Worked times are filtered by their **Sydney start date** (query widened by a day either side because `workDate` may carry a time-of-day or UTC date).
- **SIL clients** (active/under-review roster of care) delegate to `silBillingService.generateInvoiceFromRosterOfCare`; unregistered orgs are blocked with `sil_blocked_unregistered` unless explicitly overridden.
- **Idempotency**: `metadata.periodKey = "<from>_<to>"`; existing invoice per client+period is returned as `status: existing` (no duplicate). SIL idempotency remains `(silRosterOfCareId, silPeriod)`.
- `persist:false` returns a preview with line items/totals and writes nothing.
- Output includes per-invoice entries, summary counters, and a flat `warnings[]` list (`blocked_category`, `missing_price`, `price_capped`, `registration_clamped`, `unresolved_band_item`, `missing_support_item`, `invalid_shift_time`, `zero_hours_shift`, `client_not_found`, `sil_blocked_unregistered`, `sil_skipped`, `sil_failed`, `invoice_failed`).

---

## 3. SIL billing hardening (`services/silBillingService.js`)

- Billing period is clamped to the RoC's `effectiveFrom`/`effectiveTo`; no overlap → `invalidPeriod`.
- `gstCode` from each RoC support is preserved on line items (irregular SIL lines default `P2`).
- Each line is validated against the catalogue cap for the client's state and the registration pricing rules (`price_capped`, `blocked_category`, `registration_clamped` warnings returned on the result).
- If all lines are blocked → `invalidState` with the warnings.
- Dispatch (`dispatchInvoice`) now prefers the org's Gmail mailbox (`orgMailService.sendOrgMail`), falling back to the shared `emailService` only on `EMAIL_SETTINGS_MISSING`. Email body no longer claims an attachment that isn't sent; includes invoice number, period and total. `emailSent`/`emailError` are returned in `data`.

---

## 4. NDIS claiming hardening (`services/ndisClaimService.js`)

- Batch generation rejects unregistered orgs (`CLAIM_REQUIRES_REGISTERED_ORG`, 403); `applying` is treated as unregistered.
- Missing registration number still fails validation (`RegistrationNumber must be 6–9 digits`).
- Price validation uses the participant's state (`line.state` → org address state → NSW fallback) instead of hard-coded NSW, and the line's service date/provider type.
- Claim lines are stamped with client state/provider type; the 16-column BPR CSV is unchanged.

---

## 5. Payslips

- `models/Payslip.js`: unique `(organizationId, employeeId, periodStart, periodEnd)`, `periodKey`, full earnings by category, allowances, gross/PAYG/super/net, super fund/member, employer name/ABN, employee address, YTD, leave, anomalies, status `issued`, generatedBy/At.
- `payslipService.generatePayslips` reuses `payrollExportService.buildExport` rows (SCHADS engine, PAYG, SG, leave, YTD), scopes onboarding lookup by organisation, skips employees with zero activity, and upserts payslips.
- Onboarding lookup in `payrollExportService.buildExport` is now org-scoped.
- Listing: admin gets org payslips with optional `employeeEmail`/`employeeId`/`from`/`to`/`status`; employees are **forced** to their own email by the controller regardless of query params.
- Single payslip: owning employee (id or email) or org admin only; cross-org → 404.
- PDF rendered on-device (`PayslipPdfService`) with earnings, allowances, deductions/super, YTD, leave, anomalies; download via system save picker (cancel is neutral), share via share sheet.

---

## 6. Email Settings (Gmail + app password)

Existing model: `InvoicingEmailDetail` (sender Gmail address + client-encrypted app password, `v2:` ChaCha20-Poly1305 under `SHA-256(clientSecret)`) and `InvoicingEmailKey` (the client secret, AES-256-GCM wrapped server-side as `w2:` via `utils/invoicingKeyWrap`).

### QA seeding (random values — no real mail)

`scripts/seed_billing_payroll_qa.js` → `ensureOrgMailSettings`:

- Random Gmail-style sender address (`carenest.qa.mailbox@gmail.com`) and a freshly generated random 16-letter app password, encrypted with the same `v2:` envelope as the app; key wrapped with `invoicingKeyWrap.wrap`.
- Seeded for the registered org's QA admin and for the unregistered org's admin.
- Self-verifies `orgMailService.resolveOrgMailCredentials` in-process (warns if `INVOICING_EMAIL_KEY_WRAP_SECRET` is unset).
- Credentials file: `screenshots/qa-billing-credentials.txt` (gitignored); existing unregistered creds in `screenshots/qa-unregistered-credentials.txt`.

### Hardening

- `addUpdateInvoicingEmailDetail` **upserts** existing user+org details (re-configure / repair) instead of 409.
- `setInvoicingEmailDetailKey` requires an existing active detail row (409 otherwise) — prevents key-only setups passing the gate.
- `checkInvoicingEmailKey` reports "found" only when **both** the key and the detail exist.
- `sendInvoiceEmail`:
  - Fixed **missing `crypto` import** and **unbound controller method** (route handler lost `this`).
  - Requires either the org Gmail mailbox or server SMTP env, else 409 `EMAIL_SETTINGS_MISSING`.
  - Enqueues Temporal with `organizationId` + `userEmail` only (no password in workflow history).
- Temporal `sendInvoiceEmailActivity` resolves the org mailbox via `orgMailService` (smtp.gmail.com:465, secure) and falls back to server SMTP env only when no org mailbox resolves.
- App form (`AddUpdateInvoicingEmailView` / `ApiMethod.addUpdateInvoicingEmailDetail`):
  - No artificial 3-second delay; real submitting state with double-tap guard.
  - Stays open on failure so the user can correct and retry.
  - Saves the key even when details already exist (heals partial setup).
  - Fails honestly if the key could not be stored.
  - Trims/validates email and password; labels switch to "Update" when already configured.
  - Configured `InvoicingEmailView` button now says "UPDATE EMAIL DETAILS".

---

## 7. Bugs found & fixed

1. **`sendInvoiceEmail` always threw 500** — `crypto` used without `require('crypto')` in `controllers/invoicingEmailController.js`.
2. **`sendInvoiceEmail` lost `this` when used as an Express handler** — method was not bound in the constructor (`Cannot read properties of undefined (reading '_normalizeEmail')`).
3. **Invoice email ignored Email Settings** — backend used server SMTP env only; now uses org Gmail mailbox (Temporal activity resolves credentials), server SMTP as fallback.
4. **`InvoiceEmailService` dead check** — called `getEmailDetailToSendEmail` and discarded the result; now fails with a clear message when Email Settings are missing or PDF is missing/empty, and uses safe subject/filename fallbacks.
5. **Enhanced multi-invoice email used first invoice's number/date for every PDF** — now matches the PDF to its own invoice via a stored `pdfPath`.
6. **Auto Invoices send button was a stub** (`SendInvoiceService` slept 2s and always returned `true`; no email sent, fake success). Replaced with a real backend send (Email Settings pre-check, PDF existence/empty checks, error propagation, per-PDF busy state).
7. **Auto Invoices silently skipped employees** whose assignment fetch failed / had no assignments / no matching clients. Now tracked in `AutomaticInvoiceState.skippedEmployees` and shown in a warning card with reasons.
8. **Auto Invoices completed with zero invoices** — now sets an explicit error and does not show "completed".
9. **Enhanced price overrides never satisfied the missing-rate gate** — override keys are `<assignment|email>_<itemNumber>_<date>_<startTime>` and item numbers contain underscores; `split('_')[1]` produced `01`. Replaced with token-boundary matching (`utils/price_override_matching.dart`) and an immediate preflight refresh after applying overrides.
10. **Stale generation error persisted after a successful retry** — `invoiceGenerationErrorProvider` was not cleared at the start of a run (enhanced and automatic viewmodels).
11. **Email setup partial state was a dead end** — details saved but key missing could never be repaired (409 on re-add). Fixed with upsert + key save on conflict + key requires detail + gate requires both.
12. **SIL dispatch claimed an attachment it never sent** and ignored the org mailbox; email errors were swallowed and the app showed success. Now uses org mailbox, honest body, and the app shows `silDispatchEmailFailed` warning when `emailSent == false`.
13. **Period-run idempotency silently failed** — `metadata.periodKey`/`servicePeriod` were dropped by Mongoose strict mode (not in the Invoice metadata schema), so re-runs created duplicate invoices. Added the fields; rerun now reports `existing`.
14. **Claim CSV/BPR dates were a day early for Sydney-morning segments** — line `date` was the UTC instant of midnight Sydney, which also caused the weekday-daytime line to fall outside the claim period and be dropped. Now the line date is the Sydney calendar date.
15. **SIL lines could exceed NDIS caps and bypass registration rules; `gstCode` was dropped** — added cap clamp, registration rules, and `gstCode` preservation.
16. **NDIS claiming allowed unregistered orgs and validated prices against hard-coded NSW** — added registered-org gate and state-aware validation.
17. **`checkInvoicingEmailKey` passed with key only** (details missing) — now requires both.
18. **App payment/claim CSV had no save** — claim dashboard CSV could only be copied/viewed; added Save CSV via system picker with cancel-neutral handling.
19. **Seed cache staleness** — organisation details are cached (`org:v2:<id>`, 15 min); seed now invalidates the cache after updating contact details (issuer email/phone are required to save invoices).
20. **QA admin could not access org APIs** — `UserOrganization` membership is required by org-scoped middleware; seed now creates it.
21. **Test/dev catalogue assumptions** — dev DB has no complete participation (cat 4) band set; seed falls back to any modifier category with a complete six-band stem (currently cat 1) and to any cat-8 hourly item for blocked-category cases.

---

## 8. Edge cases handled (by flow)

### Client Invoice Run / period service
- Preview writes nothing; generation returns existing invoices on re-run (per client+period).
- Shift crossing midnight / band / day / PH; PH on a weekend; DST; exact boundary times.
- Break deducted from correct segment; break ≥ shift → zero hours; missing end time derived from `totalHours`.
- Overnight shift into a public holiday splits evening + PH correctly.
- Worked time without start/end or assignment item → warning, shift skipped, no crash.
- Item not in catalogue → `missing_price`; sibling missing → base item + `unresolved_band_item`.
- Custom price above cap → clamped + warning; custom price below cap used.
- Unregistered org: modifier clamped, blocked skipped unless override with ≥10-char reason; override recorded on invoice metadata.
- Unregistered org SIL client → blocked with warning unless override.
- SIL RoC not overlapping period → skipped; SIL conflict/existing → `existing`; SIL failure → `sil_failed` warning.
- `createInvoice` failure (e.g. plan budget, cap gate) → per-client `failed` status + `invoice_failed` warning; other clients still processed.
- Unknown `clientEmails` filter entries → `client_not_found` warning.
- Invalid period (`to < from`) / override reason too short → 400 with explicit error code.

### Payslips
- Missing org / invalid period → explicit error.
- Zero-activity employees skipped (`summary.skipped`).
- Re-generating a period upserts (no duplicate key error).
- Employee list is always self-scoped server-side; single-payslip access is owner-or-admin; cross-org returns 404.
- PDF missing path / picker cancel / double-open picker handled; cancel shows neutral message.

### Enhanced / Auto / Generate Invoices
- No selected employees/clients, no relationships, no assignments, partial assignment lookup failures → explicit errors or skipped-employee notice.
- Empty generation result → error state, not fake completion.
- Missing base rates → "Missing Base Rates Detected" with recovery actions; overrides now clear it immediately.
- Issuer profile incomplete → backend validation error surfaced (seed now provides org contact details + admin profile + bank details).
- Duplicate invoice numbers → retry with backend-generated number (existing behaviour kept).
- Multi-invoice email → per-invoice metadata.
- Send while busy disabled; success/error snackbar reflects the real outcome.
- Email Settings missing → clear message before upload.

### Email setup
- Re-submitting updates existing configuration.
- Partial setup (detail saved, key missing) heals by re-submitting.
- Key-only setup rejected and not treated as configured.
- Key-save failure reported instead of false success.
- Empty/invalid email or empty app password rejected client-side.

### SIL Management
- Unregistered org cannot generate SIL invoices (403 from controller; period service also gates).
- Duplicate RoC period → 409 `DUPLICATE_PERIOD`; idempotency replay returns 200.
- Dispatch with no recipient / email failure → dispatch recorded with `emailSent:false` + `emailError`; app shows warning, not success.
- Dispatch with org mailbox → uses Gmail; no fallback to a second transport on auth failure (avoids double-send).

### NDIS Claiming
- Invalid dates 400; unregistered org 403; plan-budget gate 422; validation errors 422 with `allowInvalid` retry; idempotency key per org/from/to; duplicate claim prevention across batches.
- CSV save picker cancel is neutral; empty CSV guarded.

---

## 9. Verification performed

### Automated tests
- Backend unit suite (`npm test`): **1541 passed / 1541 total** (135+ suites), including new tests:
  - `tests/billing/ndisTimeBandService.test.js` (18 tests)
  - `tests/billing/clientInvoicePeriodService.test.js` (24 tests)
  - `tests/sil/silBillingHardening.test.js` (7 tests)
  - `tests/claiming/ndisClaimService.test.js` (added registration gate + state-aware tests)
  - `tests/payroll/payslipService.test.js` (10 tests), `tests/payroll/payslipEndpoints.test.js`
  - `tests/unit/invoicePeriodGenerateEndpoint.test.js`
  - `tests/unit/invoicingEmailController.test.js` (11 tests incl. unbound-handler regression)
  - `tests/middleware/invoiceEmailTemporal.test.js` (org mailbox, server fallback, missing config)
  - `tests/sil/silMilestone7.test.js` (org mailbox preferred; no fallback on auth failure)
- Flutter: 80 related tests passing (new: `payslip_models_test`, `payslips_view_test`, `client_invoice_run_models_test`, `client_invoice_run_view_test`, `send_invoice_service_test`, `automatic_invoice_viewmodel_test`, `price_override_matching_test`); `flutter analyze` clean on touched files.
- Pre-existing failing suites outside `npm test` scope (integration/seed-data/e2e, e.g. `tests/e2e/sil_billing_workflow.test.js` plan-budget failure) were confirmed unrelated.

### Seed + service-level verification against dev DB (VPMU72)
- Preview for 2026-12-14..27: 3 clients, 9 line items, total **$3,711.99** — NDIA client $3,491.25 (7.5 h day × $73.58 = $551.85, 2 h evening, 6 h night, 4 h evening, 4 h Saturday, 3 h Sunday, 2 h evening, 6 h PH × $163.46 = $980.76), plan-managed client $220.74.
- Persist run: 3 invoices generated; immediate rerun → **3 existing, 0 generated**.
- Claim batch: **12 lines, $7,581.25** (8 NDIA + 4 SIL); plan-managed client excluded; dates 14/12, 15/12, 16/12, 18/12, 19/12, 20/12, 24/12, 25/12 correct; 16-column header intact.
- Unregistered org (QUPM1, 2027 dates): modifier clamped ($73.58 → $69.17 at 0.94), SIL category blocked with warnings.
- Payslips: 3 generated, 121.5 h, gross $5,747, PAYG $817, super $633, net $4,930; super fund/member from onboarding.
- Later with fallback base rate $70 seeded, period preview used $70 as the custom/fallback price.

### Emulator verification (registered QA admin, light + dark themes)
- Command Desk: all invoicing tiles unlocked (no SETUP badge) once Email Settings were seeded; recents populate.
- Generate Invoices → employee/client selection (including "No clients assigned to this employee" edge state) → Enhanced Invoice: base-rate gate, price-override dialog, generation and persistence (`INVVPM6205FL`, $805, plan-managed → `invoice_pdf`).
- Auto Invoices: generated 2 PDFs, showed **"2 employees skipped"** with reasons, Send Invoice showed **"Invoices sent successfully!"** after the backend fix.
- SIL Management: Properties / Rosters tabs, generated `INVVPM6208SI` ($2,045, NDIA claim CSV), dispatch recorded with `emailSent:false` and Gmail 535 error (expected for random credentials).
- NDIS Claiming: generated a 4-line / $4,090 batch, Save CSV opened the system picker with `claim_batch_<ts>.csv`, cancel showed neutral "Save cancelled".
- Client Invoice Run: preview rendered summary/line items/warnings; both themes checked.
- Payslips: generated, listed (ISSUED), detail sheet breakdown, Download PDF opened picker and saved `Payslip_Pat_Perm_2026-12-14_2026-12-27.pdf` (5,408 bytes, valid `%PDF`), both themes checked.
- Email Settings screen shows CONFIGURATION / ACTIVE / Gmail address / masked password / UPDATE EMAIL DETAILS.

---

## 10. QA data reference

- Seed command (dev DB from `backend/.env`):
  ```bash
  cd backend && node scripts/seed_billing_payroll_qa.js
  ```
  Idempotent; runs `seed_payroll_qa.js` first. Seeded values include:
  - Registered org `VPMU72` — registration, ABN, NSW address, contact details, holidays 25/26 Dec 2026, fallback base rate $70, bank details, admin invoice profile, QA admin user + `UserOrganization` membership, random Email Settings.
  - Clients: `billing.ndia.client@mailinator.com` (NDIA-managed, 6 worked times covering day/break, evening, night, Saturday, Sunday, overnight into Christmas PH), `billing.plan.client@mailinator.com` (plan-managed), `billing.sil.client@mailinator.com` (SIL property, occupancy, ratio rules, accepted quote, active RoC with day/evening/active night/sleepover, SIL shifts incl. Sat/Sun/PH/break), `invoice.flow.client@mailinator.com` (plan-managed, assigned to `roiraket@guerrillamailblock.com` with 2 worked times for Enhanced/Auto flows).
  - Unregistered org `QUPM1` — Email Settings for its admin; modifier and blocked-category cases dated 2027-01-05.
- Credentials: `screenshots/qa-billing-credentials.txt` (registered QA admin), `screenshots/qa-unregistered-credentials.txt` (unregistered admin). Both gitignored.
- Dev backend deploy: all commits above deployed green to `Backend Deploy - Development (Hybrid Secure)`.

---

## 11. Notes & limitations

- **Email sending is intentionally non-functional with random credentials**: Gmail returns `535 BadCredentials`. The setup gate, storage, encryption, Temporal enqueue and honest error surfacing are in place; replace the random address/app password in Email Settings with a real Gmail account + app password to send for real.
- Invoice emails are delivered asynchronously by Temporal; the HTTP response confirms enqueue, not SMTP delivery. The activity resolves org credentials itself so no secret enters workflow history.
- SIL dispatch email still does not attach a PDF (the invoice is viewable in-app); the email body was corrected to avoid claiming an attachment.
- NDIS claim results import remains paste-only; the generated CSV can be copied, viewed or saved.
- The Employee "My Payslips" screen is verified by widget tests and backend self-scoping tests; end-to-end emulator check as a real employee login was not performed (no seeded employee Firebase login).
- Backend `dev` has not been merged to `main` (per branch policy: merge after review).
- Pre-existing untracked scripts in `backend/scripts/` (`seed_clause_library_qa*.js`, `tmp_seed_grace_agreement.js`) were left untouched.

---

## 12. File index

### Backend (new / changed)
- New: `services/ndisTimeBandService.js`, `services/clientInvoicePeriodService.js`, `services/payslipService.js`, `models/Payslip.js`, `controllers/payslipController.js`, `scripts/seed_billing_payroll_qa.js`.
- Changed: `models/Invoice.js`, `services/silBillingService.js`, `services/ndisClaimService.js`, `services/payrollExportService.js`, `controllers/invoicingEmailController.js`, `controllers/advancedPayrollController.js`, `temporal/activities/invoice.js`, `endpoints/invoice_management_endpoints.js`, `routes/invoiceManagement.js`, `routes/payrollRoutes.js`.
- Tests: `tests/billing/*`, `tests/sil/silBillingHardening.test.js`, `tests/sil/silMilestone7.test.js`, `tests/claiming/ndisClaimService.test.js`, `tests/payroll/*`, `tests/unit/invoicePeriodGenerateEndpoint.test.js`, `tests/unit/invoicingEmailController.test.js`, `tests/middleware/invoiceEmailTemporal.test.js`.

### App (new / changed)
- New: `lib/app/features/invoice/{models/client_invoice_run_models.dart, viewmodels/client_invoice_run_viewmodel.dart, views/client_invoice_run_view.dart, utils/price_override_matching.dart}`, `lib/app/features/payroll/{models/payslip_models.dart, services/payslip_pdf_service.dart, viewmodels/payslips_viewmodel.dart, views/payslips_view.dart}`.
- Changed: `lib/backend/api_method.dart`, `lib/app/features/admin/command_desk/{command_desk_registry.dart, command_desk_icons.dart}`, `lib/app/features/home/views/employee_home_view.dart`, `lib/app/features/invoice/views/{enhanced_invoice_generation_view.dart, automatic_invoice_generation_view.dart, add_update_invoice_email_view.dart, invoice_email_view.dart}`, `lib/app/features/invoice/viewmodels/{enhanced_invoice_viewmodel.dart, automatic_invoice_viewmodel.dart}`, `lib/app/features/invoice/services/{enhanced_invoice_service.dart, invoice_email_service.dart, send_invoice_service.dart}`, `lib/app/features/sil/views/sil_dashboard_view.dart`, `lib/app/features/claiming/views/claim_dashboard_view.dart`, `lib/l10n/app_en.arb` (+ generated localizations).
- Tests: `test/app/features/invoice/**`, `test/app/features/payroll/**`, `test/app/features/admin/command_desk/command_desk_registry_test.dart`.
