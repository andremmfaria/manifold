# Phase H Cutover — DB Snapshot, Rollback Plan, and Burn-In Checklist

Companion to `.plans/redesign/manifold-design-migration.md` §8 Phase H tasks 4 and 6. This
document is the operational record for the Python → Node infra cutover: how the pre-swap DB
snapshot is taken, how a rollback is performed if the swap needs to be reverted, and the burn-in
checklist that must pass in full before `backend-python-legacy/` is deleted.

## 1. DB Snapshot (Phase H task 4)

Take this snapshot **immediately before** swapping `docker-compose.yml`/`docker-compose.dev.yml`
over to the renamed `backend/` (Node) image, while the retained `backend-python-legacy/` image is
still the one actually serving traffic.

### SQLite (the default deployment target)

```bash
# Stop write traffic first (or accept a brief pause) so the file isn't mid-write.
docker compose exec backend python -c "
import sqlite3
con = sqlite3.connect('/app/data/manifold.db')
con.execute('PRAGMA wal_checkpoint(TRUNCATE)')  # folds the WAL into the main file --
con.commit()                                     # a plain cp of a WAL-mode DB without this
con.close()                                      # step can copy a torn/inconsistent file.
"
docker run --rm -v manifold_manifold-data:/data -v "$(pwd)/snapshots:/out" alpine:3 \
  cp /data/manifold.db "/out/manifold-pre-cutover-$(date +%Y%m%dT%H%M%S).db"
```

Verified locally this session (see §2's dry-run): `PRAGMA wal_checkpoint(TRUNCATE)` + a plain file
copy is sufficient for a SQLite target — no special tooling needed, and the resulting file is
byte-identical-safe to copy again for a restore.

### PostgreSQL / MariaDB

Not exercised this session (the docker-compose default is SQLite; see ADR's "Redis service stays
mandatory... already true for SQLite-default deployments" framing). For a PG/MariaDB-backed
deployment, use the engine's own native dump tool instead of a raw file copy:

```bash
# PostgreSQL
docker compose exec -T postgres pg_dump -U manifold manifold > "snapshots/manifold-pre-cutover-$(date +%Y%m%dT%H%M%S).sql"

# MariaDB
docker compose exec -T mariadb mariadb-dump -u manifold -p manifold > "snapshots/manifold-pre-cutover-$(date +%Y%m%dT%H%M%S).sql"
```

Restore with `psql`/`mariadb < snapshot.sql` respectively, against a fresh/empty target DB.

## 2. Rollback Plan — dry-run VERIFIED this session

**Trigger:** any burn-in-window regression serious enough that continuing to run Node is worse
than reverting (data corruption, auth breakage, a cron job silently failing in a way that risks
data loss). Not for routine bugs — those get fixed forward.

**Procedure:**

1. Stop the stack: `docker compose down` (or stop just `backend`/`migrate`/`manifold-tasker` if
   Redis/frontend can stay up).
2. Restore the DB from the pre-cutover snapshot (§1) — **this discards any writes made during the
   Node cutover window**; that data loss is the accepted cost of a snapshot-based rollback (not a
   point-in-time replay). If that data loss is unacceptable, don't roll back — fix forward instead.
3. Point `docker-compose.yml`/`docker-compose.dev.yml`'s `backend`/`migrate`/`manifold-tasker`
   services' build context back at `backend-python-legacy/` (the retained pre-rename directory —
   this is exactly why task 5 does NOT delete it, and why task 6 gates its deletion on a clean
   burn-in).
4. `docker compose up -d` and verify `GET /health` returns 200 and login works.

**Dry-run performed this session** (SQLite, standalone — not via the full compose stack, but
exercising the identical snapshot/restore/reboot sequence against real Python/Node processes):

1. Built a fresh alembic-head SQLite DB, created one Python-native user (`admin`).
2. Checkpointed the WAL and copied it as `pre-swap-snapshot.db` — the "snapshot".
3. Copied the snapshot to a working file (`live.db`) and booted **Node's** `server.ts` against
   it — simulating the swapped, live-traffic state.
4. Logged in as `admin` via Node and created a **second** user (`newuser`) via
   `POST /api/v1/users` — simulating real post-cutover write traffic. Confirmed `live.db` now had
   2 users.
5. Stopped Node. Performed the "rollback": `cp pre-swap-snapshot.db live.db`, overwriting the
   working file with the snapshot.
6. Confirmed `live.db` now had exactly 1 user again (`admin` — `newuser` correctly gone).
7. Booted **Python's** `uvicorn` against the rolled-back `live.db`. `GET /health` returned 200,
   and `POST /api/v1/auth/login` as `admin` succeeded (200, valid access token) — proving the
   retained Python backend reads the restored snapshot correctly and rollback recovers a fully
   working, serving state.

This confirms the snapshot/restore mechanics work end-to-end and that Python and Node can trade
places on the identical on-disk SQLite file without any transformation step, consistent with ADR
#5 (schema-compatible cutover, no data migration).

## 3. Burn-In Checklist (Phase H task 6)

**Gate: do not delete `backend-python-legacy/` until every item below is checked**, per a
continuous observation window (target: 24h wall-clock, long enough to observe every cron job at
least once at its configured cadence).

- [ ] `sync_all_connections` (`SYNC_CRON`, default `*/5 * * * *`) — observed running successfully
      at least once; spot-check a real connection's `last_sync_at` advanced and no `SyncRun` rows
      are stuck in `running` past their expected duration.
- [ ] `evaluate_all_alarms` (`ALARM_EVAL_CRON`, default `*/5 * * * *`) — observed running; a known
      alarm condition transitions state correctly (or confirmed no false negatives/positives
      against a manually-triggered condition).
- [ ] `detect_recurrence` (`RECURRENCE_DETECT_CRON`, default `0 3 * * *`) — observed running once
      (this one only fires once/day by default — the window MUST span past 3am UTC, or trigger it
      manually via the admin "run now" endpoint to observe within a shorter window if the 24h
      clock doesn't naturally cross that boundary).
- [ ] `run_data_retention_jobs` (`CLEANUP_CRON`, default `0 4 * * *`) — observed running once (same
      once-daily caveat as above).
- [ ] BullMQ worker process (`manifold-tasker`) stayed up for the full window with no crash-loop
      (`docker compose ps` shows continuous `Up`, not repeated restarts).
- [ ] No auth-session regressions: at least one real login/refresh/logout cycle observed clean
      during the window (idle-timeout behavior, device-binding, cookie flags all as expected).
- [ ] `GET /health` healthcheck has stayed `healthy` for the full window (`docker inspect
      --format='{{.State.Health.Status}}' <container>`), no flapping.
- [ ] No unexpected 5xx spike in logs relative to pre-cutover baseline.

**Only after every box above is checked**, delete `backend-python-legacy/` in its own, separately
labeled commit (per plan acceptance criterion: "deleted only after the burn-in window passes, in a
separate, clearly-labeled commit"). Do not bundle that deletion with any other change.
