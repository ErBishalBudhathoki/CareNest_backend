# Employee Offline Mode

> Part of the 2026-12-19 → 2026-12-22 session — see the master log: [session_achievements_2026-12-22.md](session_achievements_2026-12-22.md) and the index [README.md](README.md).

Workers often log shift information in low-coverage areas. Offline Mode keeps
those actions on the device and replays them safely when connectivity returns.

## What works offline (queued and replayed)

| Action | Endpoint | Notes |
|---|---|---|
| Clock in / clock out | `POST active-timers/start`, `POST active-timers/stop` | Local timer starts/stops immediately; the server call is queued. |
| Worked time (end shift) | `POST setWorkedTime` | Includes sleepover disturbances / active-night conversion; reuses the same payload builder as the live save. |
| Progress notes | `POST notes` | Free-text and structured (template) notes. |
| Expenses (+ receipts) | `POST expenses/create` | Receipt photos stay on the device and are uploaded when the expense replays. |
| Mileage trips | `POST api/trips` | Manual trips. |

Reads that keep the shift usable offline: the employee home upcoming shifts
(`HomeCacheService`) and the shift's client/appointment details (`OfflineCache`,
served when the live fetch fails).

## Client: durable outbox (`lib/app/core/services/offline/offline_outbox.dart`)

- Hive box `offline_outbox`; each item stores its kind, label, endpoint/body (or
  typed args), local file paths, `idempotencyKey` and timestamps.
- `enqueue` persists first, then schedules an immediate sync (800 ms) when the
  device is online.
- `sync()` replays **oldest first, one at a time**, 450 ms apart:
  - `X-Offline-Replay: 1`, `X-Idempotency-Key: <key>`, `X-Offline-Queued-At`
    headers on every replay (via `ApiMethod.replayOffline` /
    `replayWorkedTime`, 30 s request timeout).
  - `409 IDEMPOTENCY_IN_PROGRESS` and `429` are retried on the same item
    (honouring `Retry-After`); 2xx removes the item.
  - Permanent 4xx marks the item **failed** (shown in Offline Mode with
    Retry / Discard) and moves on.
  - Network errors / 5xx pause the run; the remaining items stay pending and a
    backoff retry (10 s → 30 s → 1 m → 2 m) runs until connectivity returns.
- Triggers: app start (`main_development.dart`, `main_production.dart`,
  `main.dart`), connectivity restored, after each enqueue, and the **Sync now**
  button.
- `WorkedTimeQueueService` is now a compatibility facade over the outbox; legacy
  `worked_time_queue` entries are migrated on first start.

## Offline Mode screen

`OfflineSyncDashboard` shows online/offline status, queued and failed counts,
last sync, the pending/failed items (kind, label, time, error), Retry/Discard,
and a Sync now button.

## Backend: replay recognition + idempotency

- `middleware/offlineReplay.js`:
  - `X-Offline-Replay: 1` requests skip the global per-IP limiter and the
    per-route write limiters (`skipForOfflineReplay`) and are counted against
    one dedicated, bounded per-user allowance (600 / 15 min, keyed by user email
    with `X-Offline-User`, falling back to IP).
  - `idempotencyGuard` on the replay write endpoints (`expenses/create`,
    `setWorkedTime`, `active-timers/start|stop`, `notes` POST, `trips` POST):
    the first request claims `X-Idempotency-Key` in `IdempotencyRecord`
    (unique `{userEmail, key}`, 24 h TTL), stores the 2xx response and returns
    it verbatim on retries (`X-Idempotent-Replay: true`); concurrent duplicates
    get `409 IDEMPOTENCY_IN_PROGRESS`; a 5xx releases the claim.
    Claim detection uses `includeResultMetadata` (mongoose 8 returns the
    document directly otherwise).

## Verified on the emulator (QA org, employee Billing Worker)

1. Airplane mode on → logged an expense ("Offline taxi to participant",
   $37.50) and a mileage trip (Office → Participant home, 12.5 km).
2. Offline Mode showed `OFFLINE`, 2 queued items, "Waiting for connection".
3. Airplane mode off → expense replayed and synced; trip initially rejected
   (backend `clientId: null` validation — fixed by omitting empty optional
   fields) and synced after Retry.
4. DB confirmed one expense (pending, $37.50), one trip (PENDING, 12.5 km) and
   idempotency records for both keys (`/api/expenses/create` 201,
   `/api/trips` 201); Offline Mode ended at "All synced".

## Tests

- Backend: `tests/unit/offlineReplay.test.js` (8).
- Flutter: `test/app/core/services/offline/offline_outbox_test.dart` (9),
  `test/app/features/offline/offline_sync_dashboard_test.dart` (3),
  `test/services/worked_time_queue_test.dart` (2).
