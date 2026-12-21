# Feature documentation

Start with the session work log, then dive into the per-feature documents.

| Document | What it covers |
|---|---|
| [session_achievements_2026-12-22.md](session_achievements_2026-12-22.md) | **Master log for the 2026-12-19 → 2026-12-22 session**: every work package, architecture, API, data model, file map, verification evidence, tests, commits, limitations and runbooks. |
| [session_achievements_2026-12-20.md](session_achievements_2026-12-20.md) | Superannuation, hours-worked leave accrual, Real-Time Portal audit + follow-ups, Smart Scheduling, organisation time zone, admin + user-role screen flow maps. |
| [offline_mode.md](offline_mode.md) | Employee Offline Mode: outbox, ordered replay, backend replay recognition and idempotency. |
| [smart_scheduling.md](smart_scheduling.md) | Smart Scheduling: service expectations, availability, demand, deterministic matcher, draft approval, time zone, device verification. |
| [document_send_plan.md](document_send_plan.md) | Unified document send / email delivery, org-owned Gmail mailbox, templates. |
| [client_invoicing_payslips_and_email_setup.md](client_invoicing_payslips_and_email_setup.md) | Client invoicing, payslips, email setup (start of session). |
| `admin_flow/` | Admin screen flow map: `admin_flow.html`, `flow.json`, `flow.mmd`, `raw/full` (88 full-length screenshots), `raw/scroll` (scroll steps). |
| `user_flows/<employee\|client\|family>/` | Role screen flows: `index.html`, `flow.json`, `flow.mmd`, `flow_config.json`, `raw/`. |
| `screenshots/` | Device screenshots for the 2026-12-20 features. |

## Quick verification commands

```bash
# Backend unit suite
cd backend && npx jest --testPathIgnorePatterns="integration|seed-data|tests/e2e"

# Flutter suites for the newest work
flutter test test/app/core/services/offline test/app/features/offline \
  test/services/worked_time_queue_test.dart test/app/features/expenses \
  test/app/features/invoice/invoice_ai_consent_view_test.dart

# Seed QA data (dev database; idempotent)
node backend/scripts/seed_user_flow_qa.js
node backend/scripts/seed_expenses_qa.js

# Rebuild flow pages from raw captures
python3 backend/scripts/build_admin_flow.py
python3 backend/scripts/build_user_flow.py employee   # or client / family

# Push a flow to Google Stitch (resumable)
node backend/scripts/stitch_push_admin_flow.js employee   # or client / family / admin
```

Open the flow pages from their folders (`admin_flow/admin_flow.html`,
`user_flows/<role>/index.html`) — screenshots are loaded from `raw/` next to
each page.
