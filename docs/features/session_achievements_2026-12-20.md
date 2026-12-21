# Session Achievements — 2026-12-20

> Part of the 2026-12-19 → 2026-12-22 session — see the master log: [session_achievements_2026-12-22.md](session_achievements_2026-12-22.md) and the index [README.md](README.md).

Detailed record of what was built, fixed, verified, and decided in this session.
Covers three workstreams:

1. **Superannuation** — admin-side editing for employees and admins, shared form,
   theme fix, required-field labels.
2. **Leave accrual** — hours-worked accrual replacing the fixed monthly credit,
   casual rule, SCHADS 5-week annual leave rule.
3. **Real-Time Portal** — full data-source audit and fixes across live tracking,
   messaging, service confirmations, family access, timeline, and admin scoping.

Earlier work (unified document sending, organisation-owned Gmail mailbox, email
templates, payslip/leave fixes) is documented in
[`document_send_plan.md`](./document_send_plan.md).

---

## 1. Superannuation

### 1.1 Admin-side editing (employees + the admin themselves)

**Problem.** Employees could edit their own super details from onboarding or
Personal Settings, but admins had no way to view or correct an employee's super
fund/member number used on payslips.

**Backend** (`routes/onboarding.js`, `controllers/onboardingController.js`)

| Endpoint | Purpose |
|---|---|
| `GET /api/onboarding/admin/superannuation/:userId` | Read a user's `steps.superannuation` (org-scoped) |
| `PUT /api/onboarding/admin/superannuation/:userId` | Update allow-listed super fields (org-scoped) |

- Admin-only (`requireAdmin`) and scoped to the acting admin's organisation; a
  user from another organisation returns **404**.
- Same validation as the onboarding step (fundType `apra`/`smsf`, 11-digit ABN,
  USI ≤ 20, member number ≤ 40, SMSF ESA ≤ 20, BSB 6 digits, account 1–9 digits).
- The PUT never sends `currentStep`, so onboarding progress is preserved.

**Runtime bug found on device.** Opening an employee returned **400 "Invalid ID
format"**. Cause: `OnboardingService.getOnboardingStatus` calls
`toSafeString(userId)`, which returns `''` for a raw Mongoose `ObjectId`
instance (the `typeof val === 'object'` branch). The controller passed
`user._id` from a `.lean()` doc, so `OnboardingRecord.findOne({ userId: '' })`
threw a CastError. Fixed by passing `String(user._id)` at both call sites; a
regression test was added (`passes a string userId to OnboardingService...`).

**App**

- `lib/app/features/settings/widgets/superannuation_details_form.dart` — shared
  form extracted from the employee screen and reused by the admin editor.
- `lib/app/features/settings/views/superannuation_settings_view.dart` —
  employee self-service (Employee Home → Personal Settings → Superannuation).
- `lib/app/features/settings/views/admin_superannuation_view.dart` —
  **Command Desk → People & Payroll → Superannuation**. Lists the organisation's
  employees (search by name/email, the admin's own row tagged **YOU**); tapping
  a row opens the shared form pre-filled with that employee's saved details.
- `lib/backend/api_method.dart` — `getEmployeeSuperannuation`,
  `updateEmployeeSuperannuation`.

![Command Desk — Superannuation tile](screenshots/command_desk_superannuation.jpg)

### 1.2 Theme compliance + card fix

**Problem reported.** In light mode the employee list cards were **black with
dark text** (unreadable) and did not follow the design system.

**Root cause.** The card `Container` had a `BoxDecoration` with a `boxShadow`
but **no fill colour**. Flutter paints the hard black shadow through the
transparent box, covering the whole card. In dark mode it accidentally looked
acceptable (black card, light text).

**Fix** (`admin_superannuation_view.dart`)

- Card is now the standard Bauhaus card: `Container` with
  `color: colorScheme.surface`, 2px structural border, hard shadow, and a
  transparent `Material` + `InkWell` for the ripple (same pattern as Command
  Desk tiles).
- Themed ink: `onSurface` for names, `onSurfaceVariant` for email, `onSurface`
  chevron.
- Role colour blocks/pills using the palette with `readableOnColor`:
  blue **ADMIN** (admin/owner), teal **EMPLOYEE**, plus the **YOU** chip.
- Added regression tests that pump the list with `BauhausDesign.lightTheme` and
  `BauhausDesign.darkTheme` and assert the card paints the theme surface, text
  uses `onSurface`/`onSurfaceVariant`, and the contrast ratio is > 4.5:1.

| Before (light) | After (light) |
|---|---|
| ![Before light](screenshots/superannuation_list_light_before.jpg) | ![After light](screenshots/superannuation_list_light_after.jpg) |

| Before (dark, old card style) | After (dark) |
|---|---|
| ![Before dark](screenshots/superannuation_list_dark_before.jpg) | ![After dark](screenshots/superannuation_list_dark_after.jpg) |

### 1.3 Required-field labels

Every field in the shared form is validated as required, so each label now ends
with `*`; there are no optional fields, so no `(optional)` suffix was needed.

- APRA: `Fund Name *`, `Fund ABN *`, `USI *`, `Member / Account Number *`,
  `Full Name (as on fund record) *`
- SMSF: `SMSF Name *`, `SMSF ABN *`, `ESA (Electronic Service Address) *`,
  `BSB *`, `Account Number *`

No fund name is hard-coded — the Fund Name field accepts any value (placeholder
is generic) and test fixtures were renamed from "Rest Super" to a neutral
example.

![Required labels](screenshots/employee_super_form_required_labels.jpg)

### 1.4 On-device verification

- Loaded and saved Roi Raker's super (member number, ABN, full name persisted
  across reopen), and the admin's own record (Hostplus / ADM-0001).
- ABN checksum validation blocked an invalid ABN (`Invalid ABN (checksum
  failed)`).
- Verified in light and dark themes.

| Form loaded | Validation error | Saved |
|---|---|---|
| ![Form](screenshots/employee_super_form_light.jpg) | ![ABN error](screenshots/employee_super_form_abn_validation.jpg) | ![Saved](screenshots/employee_super_form_saved.jpg) |

![Form dark](screenshots/employee_super_form_dark.jpg)

---

## 2. Leave accrual — hours worked replaces the monthly credit

### 2.1 Rules implemented

| Rule | Implementation |
|---|---|
| Accrual basis | **Ordinary hours worked + paid leave taken** in the period |
| Counted hours | Base + afternoon + night + Saturday + Sunday + public-holiday ordinary hours; **overtime and sleepover excluded** |
| Annual leave | NES 4 weeks/year → `4/52` = **0.07692 h per ordinary hour** |
| Personal/carer's | NES 2 weeks (10 days)/year → `2/52` = **0.03846 h per ordinary hour** |
| Paid leave taken | Counts as ordinary hours for accrual (leave does not reduce future accrual); unpaid leave does not |
| **Casual employees** | Accrue **no** paid leave (25% casual loading is in lieu); payslip accrual is zero and the cron skips them |
| **SCHADS cl. 31.2** | 5 weeks annual leave → `5/52` = **0.09615 h/h** when the employee works **>4 ordinary hours on 10+ weekends** in their leave year (overtime and sleepover excluded). Detected from shift history or an explicit `sevenDayShiftWorker` flag |

The home-care 24-hour care-shift variant (8+ care shifts) is not auto-detected
from shift data.

### 2.2 Where it is applied

- `services/advancedPayrollService.js` — `calculateLeaveAccrual(hours, rate,
  {isCasual, isShiftWorker})`; per-shift and aggregate payroll paths use
  ordinary (non-overtime) hours and the 4/5-week rate.
- `services/payrollExportService.js` — per-period accrual recomputed on
  `accrualHours + paid leave taken` (prorated to the pay period), with casual
  and 7-day shift-worker detection (`isCasualEmployee`, `isSevenDayShiftWorker`).
- `temporal/activities/system_cron.js` —
  `processHolidayBalanceAccrualActivity`: fixed 7.6 / 3.8 monthly credit
  replaced by hours-worked accrual for the previous calendar month. Skips
  balances already credited this month (idempotent), skips casuals, computes
  ordinary hours from `WorkedTime` via `calculatePayroll` (raw-hour fallback),
  adds prorated approved paid leave, detects 5-week shift workers over the
  trailing 12 months, and credits the annual row and personal (or sick) row.

### 2.3 Tests

`tests/payroll/payrollExportService.test.js`:

- casual accrual is 0;
- app-label leave ("Annual Leave", "Personal / Carer's Leave") + proration +
  paid-leave accrual basis (0.74 / 0.37 h);
- SCHADS 7-day shift worker: 10 × 5h Saturdays → annual 0.48 / personal 0.19.

---

## 3. Real-Time Portal — data-source audit and fixes

Every data source the Real-Time Portal UI reads was checked end to end:
frontend API wrapper → viewmodel → backend route → controller → service → model
→ response shape → Dart parser.

### 3.1 Data-source matrix

| Data source | Endpoint / source | Before | After |
|---|---|---|---|
| Clients for the Insights Client selector | `GET /organization/:orgId/clients` | Works | Works; admin-only portal |
| User identity / display name | SharedPrefs + `GET /initData/:email` | Works | Works |
| Checklist template | `GET /realtime-portal/checklist/:serviceType` | Returned generic `default` for `home_care`; wiped by empty confirmation | Real `home_care` template; template survives an appointment with no confirmation |
| Conversations | `GET /realtime-portal/conversations/user/:userId` | Admin saw only threads already created by participants | Admin loading a client provisions `conv-<scheduleId>` from that client's assignments |
| Messages read/send | `GET /messages/:conversationId`, `POST /messages/send` | Works, but unread never reset | Added mark-as-read; per-user `unreadForUser`; dashboard counts only the caller's unread |
| Family members / invite / permissions / status / access log / my-permissions | `/realtime-portal/family/*` | Works | Works; invite email stays on app email (listmonk) |
| Appointment Timeline | `GET /client-portal/dashboard/:clientId` + `/service-history/:clientId` | Works for admin/client | Works with admin-selected client |
| Live Insights | `GET /realtime-portal/tracking/live/:appointmentId` | **Broken**: nested payload parsed as flat `LiveLocation`; fake WebSocket; nothing published GPS; release placeholder | Flat + nested payload; REST polling every 10 s; worker publishes GPS on clock-in/out; works in release |
| Service Confirmation | `POST /signature/save`, `POST /service-confirmation/submit`, `GET /service-confirmation/:appointmentId` | **Broken**: `_id` vs `id` parse error; in-memory storage lost on deploy | Persisted in MongoDB; responses include `id`; detail sheet works |
| Tracking start/stop | `POST /tracking/start`, `POST /tracking/stop` | Response shapes did not match `TrackingSession` | Return `sessionId`, `appointmentId`, `workerId`, `status`, `startTime` |
| Messaging audit | conversations by `clientId` + org employees | Empty until worker/client opened chat | Provisioned from client assignments |
| Portal access | `/realtime-portal/dashboard` route | Reachable by any role; dashboard assumed admin | Admin-only deep-link guard; preloads scoped to the admin-selected client |

### 3.2 Backend changes

- **Models:** `models/DigitalSignature.js`, `models/ServiceConfirmation.js`.
- **`services/digitalSignatureService.js`** rewritten: signatures and
  confirmations persist in MongoDB, responses include `id` and `_id`,
  resubmitting upserts by appointment, PDF report generation is best-effort,
  added the `home_care` checklist template.
- **`services/realtimeTrackingService.js`:**
  - `buildLiveTrackingFromSession` adds flat `latitude/longitude/accuracy/
    timestamp` alongside the nested `currentLocation` (client portal keeps using
    the nested shape).
  - `startTrackingSession` / `stopTrackingSession` return the `TrackingSession`
    contract.
  - `expireStaleTrackingSessions({ olderThanMinutes })` closes active sessions
    with no update for the threshold (`TRACKING_STALE_MINUTES`, default 30) as
    `stale` with `endTime = lastUpdate || startTime`.
- **Temporal:** `expireStaleTrackingSessionsActivity` in
  `temporal/activities/system_cron.js`, `StaleTrackingCleanupCronWorkflow` in
  `temporal/workflows/system_cron.js`, registered in `temporal/workflows/index.js`
  and `temporal-worker.js`, scheduled in `scripts/register-temporal-schedules.js`
  (`*/10 * * * *`). The Oracle worker image is built by Dokploy from the pushed
  repo and registers schedules on startup, so the Cloud Run deploy workflows
  need no extra step.
- **Messaging (`services/messagingService.js`, controller, route):**
  - `POST /realtime-portal/conversations/:conversationId/read` — marks messages
    read **only when the caller is a participant** (an admin auditing a thread
    does not clear participants' unread flags) and resets only the caller's
    unread counter.
  - `getUserConversations` returns `unreadForUser` and, for an admin requesting
    a client id, provisions conversations from that client's assignments.
- **Routes/controllers:** new mark-read route/controller; existing endpoints
  unchanged.

### 3.3 App changes

- **`RealtimePortalRepository`** normalises live tracking (flat or nested
  payload; returns null when no session or no GPS yet), maps `_id → id` for
  signatures/confirmations, and adds `markConversationRead`.
- **`RealtimeTrackingViewModel`** stores `activeAppointmentId`; `getLiveTracking`
  supports silent polling.
- **`LiveTrackingView`** — fake WebSocket and release placeholder removed; polls
  `tracking/live/:appointmentId` every 10 s with a refresh button, draws the
  worker marker, shows ETA/distance/status/accuracy/last update.
- **`WorkerLocationPublisher`** (`lib/app/features/realtime_portal/services/location_publisher.dart`)
  — starts when the worker clocks in (`client_appointment_details_view.dart`),
  publishes GPS every 20 s via `POST /tracking/update`, stops/closes the session
  on clock-out. Appointment id matches the portal's ids (schedule item `_id`,
  else `<assignmentId>_<index>`).
- **`RealtimePortalDashboard`** — preloads the admin-selected client's
  conversations, family members and access log; resolves the active appointment
  (first conversation, else today's first appointment from the client portal
  dashboard) for live tracking and confirmation; Live Insights opens
  `LiveTrackingView` for admins too (org-wide `EmployeeTrackingView` remains on
  the Command Desk).
- **`ServiceConfirmationViewModel`** — restores the checklist template when an
  appointment has no saved confirmation (was showing "Checklist: Not Loaded").
- **`SecureMessagingView`** — marks the open thread read on load and when new
  messages arrive.
- **`app_pages.dart`** — `Routes.realtimePortal` added to `adminOnlyRoutes`.

### 3.4 On-device verification (admin, emulator)

| Screen | Result |
|---|---|
| Portal dashboard | Selected client Nia Ndia; **5 conversations** (provisioned), **0 unread**, checklist **0/5**, family 0 |
| Live Insights | Map + "No Active Insights" (no active tracking session); polls REST with refresh |
| Appointment Timeline | Active shift today + completed history (2026-12-19, 2026-12-15) for the selected client |
| Audit detail sheet | Opens, requests confirmation; shows "Detailed confirmation data is pending client submission." when none exists |
| Secure Messaging ledger | 5 threads for the selected client |
| Family Administration | Loads for the selected client ("No Family Members" empty state) |
| Service Confirmation Ledger | Completed shifts with "PENDING CLIENT" status |

**Dashboard (light)**

![Portal dashboard](screenshots/portal_dashboard_light.jpg)

**Module Control (light)**

![Portal modules](screenshots/portal_modules_light.jpg)

**Live Insights (light)**

![Live Insights](screenshots/live_insights_light.jpg)

**Appointment Timeline (light / dark)**

![Timeline light](screenshots/appointment_timeline_light.jpg)

![Timeline dark](screenshots/appointment_timeline_dark.jpg)

**Secure Messaging ledger (light)**

![Messaging audit](screenshots/messaging_audit_light.jpg)

**Service Confirmation Ledger (light)**

![Service confirmation ledger](screenshots/service_confirmation_ledger_light.jpg)

**Family Administration (light / dark)**

![Family admin light](screenshots/family_administration_light.jpg)

![Family admin dark](screenshots/family_administration_dark.jpg)

---

## 3.5 Follow-up: location sharing, shift window, and client identity

### Location sharing setting (worker side)

- `NotificationPreference.locationSharingEnabled` (default **true**) is exposed
  through the notification preferences API.
- The worker's **Notification Settings** (Employee Home → Personal Settings →
  Smart Notifications → *Geofence Settings*) now has a **Share Live Location**
  toggle: *"Let your organisation see your location while on shift"*.
- `WorkerLocationPublisher` only starts/publishes while the setting is on. If
  the worker turns it off mid-shift, the publisher closes the tracking session
  (`tracking/stop`) and the portal stops showing location. Turning it back on
  resumes publishing for the same shift.
- Reopening an active shift's appointment screen after an app restart resumes
  publishing for the shift covering now.

![Share Live Location setting](screenshots/share_live_location_setting_pixel.jpg)

### On-shift requirement (±30 minutes)

- The backend resolves the appointment's scheduled shift window in
  **Australia/Sydney** wall clock and only exposes location while
  `now ∈ [start − tolerance, end + tolerance]`; `TRACKING_SHIFT_TOLERANCE_MINUTES`
  (default **30**). Start, update and read endpoints enforce it; a worker with
  sharing disabled is rejected with 403.
- The worker app picks the schedule slot covering the current time (falling
  back to the first slot today) when choosing which appointment id to publish.

### Bug found during the two-device test

Turning sharing off closed the session; turning it back on made
`tracking/update` fail with `E11000 duplicate key` because `appointmentId` is
unique and `updateWorkerLocation` tried to `create` a second session row.
Fixed by restarting the existing session in place with `findOneAndUpdate`
upsert (regression test added).

### Client identity instead of MongoDB IDs

- Portal headers (Appointment Timeline, Secure Messaging ledger, Service
  Confirmation ledger) now show **`Client: <client email>`** instead of
  `Client ID: <mongo id>`; the email is passed from the dashboard and falls
  back to a lookup in the loaded client list.
- The dashboard's context line no longer prints the organisation MongoDB id
  (`Organization context loaded • N clients fetched`).
- Worker/client title fallbacks no longer truncate MongoDB ids; they show the
  resolved name or "Worker"/"Client".

| Timeline | Messaging ledger | Confirmation ledger |
|---|---|---|
| ![Timeline](screenshots/appointment_timeline_client_email.jpg) | ![Messaging](screenshots/messaging_audit_client_email.jpg) | ![Confirmation](screenshots/service_confirmation_ledger_client_email.jpg) |

### Two-device verification (emulator = admin, Pixel 7a = worker)

1. Created the QA worker login (`billing.worker@mailinator.com`, employee of
   Onboard Care Co, onboarding completed) and added a 16:00–20:00 shift for
   today on Nia Ndia's assignment.
2. Worker on **Pixel 7a**: clocked in on the shift → publisher sent
   `tracking/start` + `tracking/update` with real GPS (permission already
   granted).
3. Admin on the **emulator** → Real-Time Portal → Live Insights: **LIVE**
   badge, status `active`, accuracy and "Just now" update; dashboard tile
   showed *Session active · Updated Just now*.
4. Worker toggled **Share Live Location** off and saved → `tracking/stop` was
   sent; admin's Live Insights (10 s poll) returned to **No Active Insights**.
5. Worker toggled it back on → publisher resumed; after the duplicate-key fix
   the session restarted and admin's Live Insights showed **LIVE** again.
6. Also verified the worker settings save reaches the backend preferences API.

![Live Insights active](screenshots/live_insights_active.jpg)

---

## 4. Tests, builds, and deployments

| Area | Tests | Result |
|---|---|---|
| Backend — full suite | 146 suites | **1609 passed** |
| Backend — new | `tests/unit/digitalSignatureService.test.js` (5), `realtimeTrackingService.test.js` (5), `messagingPortal.test.js` (4), `staleTrackingCron.test.js` (1) | Pass |
| Backend — updated | `onboardingAdminSuperannuation.test.js` (ObjectId regression) | Pass |
| Flutter — new | `test/app/features/realtime_portal/realtime_portal_repository_test.dart` (6), `realtime_portal_viewmodels_test.dart` (3), `admin_superannuation_view_test.dart` (6 incl. light/dark theme assertions) | Pass |
| Flutter — related | settings, command desk, admin dashboard, payroll suites | Pass |
| `flutter analyze lib` | — | No issues |

**Deployments.** Backend commits pushed to `dev` and deployed green via
"Backend Deploy - Development (Hybrid Secure)":

- `4a71025` admin superannuation edit + hours-worked leave accrual
- `c0dce9e` ObjectId fix
- `c32c303` realtime portal backend fixes
- `52a9d28` admin audit must not clear participant unread flags
- `03c0c0e`, `1feb249`, `38b620a` documentation
- `fc3d921` location-sharing setting + shift-window (±30 min) gating
- `80139d0` restart closed tracking session on update (E11000 fix)

Frontend commits on `main` (local, matching the existing unpushed state):

- `92955a74` admin superannuation view; shared form; no hard-coded fund names
- `e3339b60` required superannuation labels with `*`
- `60660956` superannuation card theme fix + theme tests
- `97199b47` realtime portal REST polling, worker publish, read state, admin scoping
- `a4947b69` location-sharing setting, shift-window gating, client email headers

---

## 5. Decisions and open items

### Decisions

- **Family invitations** stay on the app email service (listmonk): an account
  activation email like onboarding/notifications, not an organisation document;
  the flow already returns an honest warning when delivery fails.
- **Live Insights** uses REST polling + worker publishing (no WebSocket server),
  with Temporal used for periodic stale-session cleanup.
- **Service confirmations/signatures** are persisted in MongoDB.
- **Portal access** is admin-only (Command Desk → Real-Time Portal), with all
  preloads scoped to the admin-selected client.

### Open items

- `lib/app/features/realtime_portal/services/websocket_service.dart` is now
  unreferenced (no backend WebSocket server); left in place pending approval to
  delete. The dead-code ratchet test lists it alongside the pre-existing
  `lib/app/features/invoice/services/download_service.dart`.
- Pre-existing unrelated Flutter test failures remain: design-shape ratchets in
  `client_invoice_run_view.dart` and `admin_onboarding_list_view.dart`, the
  Material date-picker migration test, and the dead-code test above.
- SCHADS 24-hour home-care care-shift variant of the 5-week rule (8+ care
  shifts) is not auto-detected from shift data.
- The client-portal `resolveClientContext` does not yet check family-member
  permissions when a family user passes a `clientId`; the portal itself is now
  admin-only, but the client-portal endpoints remain shared.

---

## 6. Admin screen flow map (88 screens, full-length) + Google Stitch

Captured **every admin UI screen** from the dev build on the emulator (logged in
as the QA admin, Onboard Care Co / NSW): the Admin Dashboard, the Command Desk
launcher, **all 61 Command Desk actions**, **20 drill-down screens** (invoice
detail, SIL rosters/agreements tabs, all five Real-Time Portal modules, Smart
Scheduling draft view, service expectation client list + editor, availability
editor, superannuation editor, schedule next week, assignment details,
organisation edit, email settings update, requests approved tab, pricing
overview, advanced payroll employee view) and the **Settings area** reached from
the dashboard (Settings, Change Password, Date Format Settings, Theme Settings,
Submit Feedback).

Every screen is captured **full-length**: the capture script scrolls the screen
to the bottom, saves each scrolled viewport frame and stitches them into one
tall image with the fixed chrome (app bar, bottom nav) kept once and floating
buttons (FABs) masked from the following frame so they don't repeat mid-page.

Outputs (in `backend/docs/features/admin_flow/`):

| File | What it is |
|---|---|
| `admin_flow.html` | Interactive flow diagram: screens grouped in domain columns (Entry → Invoicing & Claims → Care & Clients → Rostering & Shifts → People & Payroll → Expenses → Intelligence & Analytics → Organisation Setup → Settings) with connector wires (Dashboard → Command Desk → domain → tile → drill-down; Dashboard → Settings), search, per-screen detail drawer (full-length screenshot, opens-from / leads-to, scroll-step viewport shots), list view, light + dark themes. **Every card shows the screen's full-length screenshot** (tagged `FULL-LENGTH · 1080×H`), so long screens like the Admin Dashboard and Schedule appear at their real height. All screenshots are referenced from `raw/` next to the page, so open it from the repo folder. |
| `flow.json` / `flow.mmd` | The same graph as JSON (with `full`, `fullSize`, `scrolls` per node) and a Mermaid flowchart for reuse elsewhere. |
| `raw/full/*.png` | The 88 full-length scroll-stitched screenshots (1080 px wide, up to 10,760 px tall). |
| `raw/scroll/*_sN.png` | Every scrolled viewport frame (226 files) — the individual steps that make up each full-length image. |
| `raw/*.png` | Top-viewport shot per screen (card thumbnails). |
| `stitch_state.json` | Resumable state for the Stitch upload. |

**Google Stitch**: the map was pushed to a Stitch project **"CareNest Admin Flow — Screen Map"**
(`projects/14234995903549242237`) through Stitch's MCP endpoint
(`STITCH_API_URL_MCP` + `STITCH_API_KEY` in `backend/.env`): 88 screen
instances + 13 canvas text labels laid out as the flow (Entry row, one column
per Command Desk domain, a drill-down column beside each, a Settings column),
each screen's screenshot replaced with its **full-length** capture and each
canvas card sized to the screenshot's real aspect ratio. Open it at
stitch.withgoogle.com.

**Why the canvas needs the HTML step**: Stitch draws a screen on the canvas
from its design (`html_code`); `update_screen` with only a screenshot updates
the file the API/agent reads but leaves the generated placeholder design on
the canvas (the black card with just the title). The push script therefore
also sets each screen's `html_code` to a page that displays the full-length
capture (embedded as a 540 px-wide JPEG that scales to the card width) — Stitch
then re-renders the screen and the canvas shows the real UI — and re-uploads
the crisp full-resolution PNG as the stored screenshot.

**AI Consent screen fix**: opening Smart Invoicing without consent shows the
`InvoiceAIConsentView`. Its card was painted with `colorScheme.onPrimary`
(dark ink in both themes), so in light theme the copy and the "NOT NOW" button
were dark-on-dark and invisible. The card now uses `surface` + ink border and
hard shadow, `onSurface` copy, a primary badge for the shield, a primary agree
button and an outlined not-now button. Covered by
`test/app/features/invoice/invoice_ai_consent_view_test.dart` (light + dark
contrast assertions).

Scripts (re-runnable): `scripts/capture_admin_flow.py` (base/tiles),
`scripts/capture_admin_subs.py` (drill-downs), `scripts/capture_admin_full.py`
(full-length scroll capture + stitch: `base`, `tiles`, `settings`, `one`,
`restitch`), `scripts/capture_admin_subs_full.py` (full-length drill-downs),
`scripts/build_admin_flow.py` (flow.json/mermaid/HTML),
`scripts/stitch_push_admin_flow.js` (Stitch upload, resumable),
`scripts/stitch_mcp.js` (generic Stitch MCP CLI).

---

## 7. Employee, Client and Family portal screen flows (full-length)

Three more interactive flow pages, same look and full-length scroll-stitched
screenshots as the admin map, one per non-admin user type:

| Role | Page | Screens | Who it is in the QA org |
|---|---|---|---|
| Employee (worker) | `docs/features/user_flows/employee/index.html` | 27 | `billing.worker@mailinator.com` (added by the organisation) |
| Client | `docs/features/user_flows/client/index.html` | 9 | `billing.ndia.client@mailinator.com` — Nia Ndia (added by the organisation) |
| Family member | `docs/features/user_flows/family/index.html` | 6 | `billing.family@mailinator.com` — Fiona Family (invited by the client) |

- **Employee** (domains: Shifts & Time, Leave & Availability, Pay & Banking, Training & Compliance, Expenses & Tools, Settings): dashboard, time clock + timesheet + requests tabs, shift detail, shift exchange, leave insights + new request form, my availability, earnings, payslips, superannuation, bank details, training hub + certifications / training modules / compliance checklists, expense management + add expense, mileage, notification settings, offline sync, settings + change password / date format / theme / feedback.
- **Client** (domains: Appointments, Invoices, Care & Family, Messaging): client dashboard, invoices tab + invoice detail, appointments tab + appointment detail, family access + invite family member dialog, service confirmation (feedback), secure messaging.
- **Family** (domains: Appointments, Invoices, Messaging): family dashboard (permission-scoped), invoices tab + invoice detail, appointments tab + appointment detail, secure messaging.

Each role folder under `docs/features/user_flows/<role>/` holds `index.html`,
`flow.json`, `flow.mmd`, `flow_config.json` (nodes + domains) and `raw/` with
`full/*.png` (stitched full-length), `scroll/*_sN.png` (scroll steps) and the
top-viewport `*.png` thumbnails. Open `index.html` from the repo folder.

**QA accounts**: `scripts/seed_user_flow_qa.js` is idempotent — it ensures the
three logins above exist in organisation VPMU72 (Firebase Auth passwords set,
User documents with role `employee` / `client` / `family`, client + family
linked to Nia Ndia's Client record, the FamilyMember record with all view
permissions active, and UserOrganization membership for the client and family
accounts so the app's org-scoped background calls pass). It prints emails only.

**Capture scripts**: `scripts/user_flow.py` (login/logout helpers — uses
`mobilecli io fill` because `adb input text` drops characters in Flutter
fields), `capture_employee_flow.py` + `capture_employee_subs.py`,
`capture_client_flow.py`, `capture_family_flow.py`, and
`scripts/build_user_flow.py <role>` which renders `index.html` with the shared
renderer in `scripts/flow_page.py` (also used by `build_admin_flow.py`).

**Google Stitch**: each role flow was pushed to its own Stitch project via
MCP (`node scripts/stitch_push_admin_flow.js <role>` — the script is now
role-aware and resumable through `stitch_state.json` in each role folder):

| Role | Stitch project |
|---|---|
| Employee | "CareNest Employee Flow — Screen Map" (`projects/14293481249697485229`) — 27 screens + 10 labels |
| Client | "CareNest Client Flow — Screen Map" (`projects/9812720079740365595`) — 9 screens + 7 labels |
| Family | "CareNest Family Flow — Screen Map" (`projects/16083894205752030478`) — 6 screens + 5 labels |

Every screen carries its full-length screenshot (verified: employee dashboard
1080×9540, client dashboard 1080×9488, family dashboard 1080×4840) and its
`html_code` renders that capture on the canvas (same HTML step as the admin
project, see §6), and each canvas card is sized to the real aspect ratio, one
column per domain.

Notes:
- The client/family dashboards only show the sections their permissions allow;
  the family member sees no Family Access management or feedback actions.
- Client and family sessions in the app cache the current user; switching
  roles without restarting the app leaves the previous role's user cached
  (e.g. the Family Access invite button is hidden for a client session that
  was started right after an employee session). Restart the app after logging
  out before signing in as a different role.
- Employee settings sub-screens (change password, date format, theme, feedback)
  are the same screens as the admin flow and reuse those captures.
