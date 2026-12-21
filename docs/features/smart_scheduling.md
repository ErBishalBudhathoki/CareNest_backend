# Smart Scheduling

> Part of the 2026-12-19 → 2026-12-22 session — see the master log: [session_achievements_2026-12-22.md](session_achievements_2026-12-22.md) and the index [README.md](README.md).

Smart Scheduling turns **clients' expected services** (normal core supports and
SIL) plus **employee availability** into a **draft schedule**. The admin reviews
the proposed employees, swaps or skips slots, and approves — approval writes the
real schedule records immediately.

## Before this change

`AutoScheduleDashboard` (Command Desk → Smart Scheduling) was a stub: hardcoded
stats and snackbar-only buttons. The `/api/scheduling/*` endpoints it called
were a toy: `Appointment` (an alias of `ClientAssignment`) with non-existent
`User.skills` / `employee.location` / `shift.requiredSkills`, no persistence.
There was no employee availability data and no service-expectation model.

## Data model

| Model | Purpose |
|---|---|
| `ClientServicePattern` (new) | One recurring expected service: client, NDIS item / support items, days, start/end (Sydney wall clock), break minutes, high intensity, frequency (weekly/fortnightly), shift type (SIL), preferred employees, required certifications, effective dates. `source`: `manual`, `agreement` (synced from a signed `ServiceAgreement`), `sil_roc` (mirrored from an active `SILRosterOfCare`). |
| `ServiceAgreement.patterns` (extended) | Expected-service rows are part of the agreement and frozen once signed; signing (or recording an externally signed PDF) syncs them into `ClientServicePattern` (`source: 'agreement'`). SIL RoC activation / quote conversion mirrors `roc.supports[]` into patterns (`source: 'sil_roc'`); ending a RoC deactivates its patterns. |
| `EmployeeAvailability` (new) | Per employee per org: recurring weekly windows (`{day 0..6, startTime, endTime}`), date exceptions (`{date, available, startTime?, endTime?, note?}`), `maxWeeklyHours` (default 38). No record = no window restriction (leave/conflicts still block). |
| `AutoScheduleDraft` (new) | One generated draft: period, options, status (`draft` / `approved` / `partially_approved` / `discarded`), slots and summary. Drafts never touch the live schedule until approval. |
| `Shift.sourceDraftId`, `ClientAssignment.schedule[].sourceDraftId` | Trace approved records back to the draft. |
| `User.homePostcode` | Optional input for the proximity score. |

## Demand generation — `services/autoScheduleDemandService.js`

- Active `ClientServicePattern` rows for the org, filtered by `includeSil` /
  `includeNonSil`.
- For every date in `[from, to]` (max 62 days) matching `days`, `frequency`
  (fortnightly anchored on `effectiveFrom`) and effective dates → required slot
  (UTC instants built from the Sydney wall clock).
- **Coverage skip**: a slot already present in any active `ClientAssignment`
  schedule item or a non-cancelled SIL `Shift` (same client, Sydney date and
  start time) is reported as `covered`, not as a gap.
- **SIL staffing**: `silRatioService.requiredStaff` with the active
  `SILOccupancy` count for the RoC property → one slot per required staff
  member (`requiredStaffIndex`).
- Slots already in the past are reported as `skipped`.

## Matcher — `services/autoScheduleMatcher.js`

Deterministic and explainable. Hard constraints (any failure excludes the
employee, reasons are collected for the unfilled reason):

1. Active employee of the organisation (admin-only, client and family accounts
   are excluded).
2. Not on approved leave covering the slot date (`Request` `TimeOff` Approved
   and legacy `LeaveRequest`).
3. Inside `EmployeeAvailability` weekly windows (exceptions override).
4. No overlap with existing assignment schedule items, `Shift` docs, or slots
   already assigned earlier in the same run.
5. Weekly hours (existing + in-run) within `maxWeeklyHours`.
6. Required certifications (active, not expired) when the pattern sets them.

Soft score (0–100, every factor returned with the candidate):

| Factor | Weight |
|---|---|
| Preferred worker (pattern `preferredEmployeeEmails`) | 30 |
| Client continuity (existing assignment with this client) | 25 |
| Weekly load balance (lower scheduled hours scores higher) | 25 |
| Proximity (same postcode, when both have one) | 10 |
| Employment type (permanent > casual) | 10 |

Ties break by score then email. Slots are assigned greedily in chronological
order; unfilled slots carry a reason such as
`No eligible employee (2 × On approved leave, 1 × Time outside availability)`.

## Draft + approval — `services/autoScheduleService.js`

- `createDraft` → demand + matcher → `AutoScheduleDraft`.
- `updateSlot` → manual override (validated) or skip.
- `approveDraft` → **re-validates every selected slot against current data**
  (leave, availability, conflicts, weekly cap) and reports failures; then:
  - non-SIL: appends the slot to the matching `ClientAssignment.schedule[]`
    (creating the assignment when needed), with `sourceDraftId`;
  - SIL: creates a `Shift` (`status: 'approved'`, linked to the RoC, support
    items, shift type) — or assigns an existing unassigned shift for the same
    RoC/start time;
  - marks the draft `approved` or `partially_approved`.
- `discardDraft` marks it discarded.

## API

- `/api/auto-schedule` (admin, org-scoped):
  `GET /demand`, `POST /drafts`, `GET /drafts`, `GET /drafts/:id`,
  `GET /drafts/:id/slots/:slotId/candidates`,
  `PUT /drafts/:id/slots/:slotId`, `POST /drafts/:id/approve`,
  `POST /drafts/:id/discard`.
- `/api/service-patterns` (admin): list/create/update/delete manual patterns;
  agreement/SIL-sourced rows are read-only.
- `/api/availability`: `GET/PUT /me` (employee), `GET /`, `GET/PUT /:userId`
  (admin override).
- `/api/service-agreements` (admin): general service agreements including
  `patterns`.
- `SchedulerService.findBestMatch` (`GET /api/schedule/recommendations`, used
  by the manual Smart Assign dialog) now uses the same matcher, so manual
  recommendations show real availability, conflicts and reasons.

## App

- **Smart Scheduling** (`lib/app/features/scheduling/`): planning window
  (start date, 1–4 weeks, include SIL / core supports), demand preview, generate
  draft, draft list grouped by date with status, employee + score + top
  factors, unfilled/skip reasons, slot sheet with ranked candidates and
  skip, approve selected / approve all / discard, recent drafts, open Schedule.
- **My Availability** (`lib/app/features/availability/`): employee Personal
  Settings card; weekly windows per day, date exceptions, max weekly hours.
  Admins: Command Desk → People & Payroll → Employee Availability (override).
- **Service Expectations**: Command Desk → Care & Clients → Service
  Expectations (pick client) — list/add/edit/remove manual patterns with NDIS
  item picker, days, times, break, high intensity, frequency, preferred
  employees. Agreement and SIL RoC rows are shown read-only.

## QA data used for verification (dev)

- Nia Ndia (core): manual pattern Mon/Wed/Fri 09:00–12:00, self-care
  `01_011_0107_1_1`, preferred Roi Raker.
- Sia Sil (SIL): active RoC supports mirrored into patterns (day 09:00–11:00,
  evening 18:00–20:00, active night 22:00–05:00 ×2 staff, sleepover).
- Availability: Roi Raker and Billing Worker Mon–Fri 09:00–17:00 (38h max);
  approved leave for Billing Worker on 2026-12-23.

## Verified

- Backend unit tests: `tests/unit/smartScheduling.test.js` (12 tests) —
  availability windows/exceptions/overnight, pattern sanitisation + sync,
  demand (coverage skip, fortnightly, past, SIL ratio), matcher hard
  constraints + ranking + in-run double-booking, roster filtering, approval
  (assignment append, SIL shift creation, re-validation failure).
- Engine run against the dev database: generated a draft for 2026-12-21 →
  2026-12-23 (8 slots), approved it — 2 slots appended to Roi Raker's
  `ClientAssignment` for Nia Ndia and 6 SIL `Shift` docs created as `approved`;
  re-running demand for the same window reports all 8 as covered (0 gaps).
- Flutter tests: `test/app/features/scheduling/auto_schedule_viewmodel_test.dart`
  (3 tests).

## Device verification (emulator, admin)

1. Command Desk → Smart Scheduling → planning window 2026-12-21 → 2027-01-03
   (2 weeks, core + SIL) → **Check demand**: 32 required, 23 gaps, 9 already
   covered (the 8 shifts approved earlier by the engine run + 1 existing).
2. **Generate draft**: 23 slots, 23 assigned, 0 unfilled. Slots grouped by
   date show SIL/CORE badge, client, NDIS item, proposed employee, match % and
   top factors (e.g. Roi Raker on Nia Ndia: 90% — preferred worker, client
   continuity, weekly load balance).
3. Slot sheet: ranked candidates with full factor detail; swapped the first
   SIL slot from Casey Casual to Roi Raker.
4. **Approve selected** (1 Nia Ndia slot) → draft `partially_approved`,
   banner "Approved 1 shift(s)".
5. **Approve all** exposed a bug: SIL shifts needing 2 staff (active night,
   ratio 2:1) failed on the second slot with "Shift is already assigned to
   another employee". Fixed in `autoScheduleService.approveDraft` — match on
   employee first, then reuse an unassigned materialised shift, else create a
   shift for that employee. Retried **Approve all** → "Approved 4 shift(s)",
   draft `approved` (23/23).
6. **Open Schedule** (Dec 21–27) shows the approved assignment-backed shifts
   (Nia Ndia / Roi Raker, 9:00 AM–12:00 PM) and the approved SIL Shift docs
   (Sia Sil, evening / active night staff).
7. **Service Expectations** (Command Desk → Care & Clients): Nia Ndia shows
   the manual pattern with item, times, days, weekly frequency, preferred
   employee, edit/remove and add.
8. **Employee Availability** (Command Desk → People & Payroll): Roi Raker
   shows max weekly hours 38 and Mon–Fri 09:00–17:00 windows.

## Organisation state time zone

All scheduling times are interpreted and displayed in the organisation's
**registered state time zone** (`utils/orgTimeZone.js` + Flutter
`lib/app/shared/utils/org_time_zone.dart`):

| State / territory | IANA zone |
|---|---|
| NSW | Australia/Sydney |
| ACT | Australia/Canberra |
| VIC | Australia/Melbourne |
| QLD | Australia/Brisbane |
| SA | Australia/Adelaide |
| WA | Australia/Perth |
| TAS | Australia/Hobart |
| NT | Australia/Darwin |

- Resolved from `Organization.address.state` (unknown/empty → Australia/Sydney).
- Backend: `SchedulerService` builds assignment-backed shift instants and runs
  conflict checks in the org zone; Smart Scheduling demand/matcher,
  `silRosterService` materialisation, the realtime tracking shift window, SIL
  appointment cards (`appointmentService`), shift chat windows
  (`chatWindowPolicy`/`clientPortalService`/`messagingService`) all use it.
- App: the Schedule dashboard converts every shift instant to the org zone for
  day grouping, labels, cancel/provider-travel dialogs and week bounds (week
  bounds are sent as UTC instants); the create-shift dialog interprets the
  picked date/time as org wall clock and sends the UTC instant; the SIL roster
  builder shows entry times in the org zone.
- Example: a 09:00–11:00 SIL shift in a NSW org is stored as 22:00Z (previous
  day) and now reads **9:00 AM – 11:00 AM** on the Schedule screen (previously
  it showed as 10:00 PM UTC).

## Known follow-ups

- Employee self-service "My Availability" (Employee Home → Personal Settings)
  uses the same screen against `/api/availability/me`; the admin override
  path and the service are verified.
- The legacy `/api/scheduling/*` stub (`shiftMatchingService`,
  `schedulingController`, `schedulingRoutes`) and the Flutter
  `shift_matching_*` files + `Routes.shiftMatching` were deleted (superseded
  by Smart Scheduling and `SchedulerService.findBestMatch`).
- Smart Assign dialog's old score fields (`skillScore`) map to preferred/continuity
  factors; the dialog UI could be upgraded to show the new factor list.
