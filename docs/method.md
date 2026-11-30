# Rehearsal method

Migration Gate exercises a fixed change on a disposable PostgreSQL server. The application rule is to retain the `orders.total_cents` write contract while introducing `orders.amount_cents`, then require recorded evidence before shifting compatible reads.

## Fixture and timing

The runner creates two unique schemas. Each contains `orders(id integer primary key, total_cents integer not null)` with IDs 1–8,000 and `total_cents = (id * 17 + 19) % 100000`. The observer compares seed digests over `(id, total_cents)` tuples ordered by ID. The fixture declares a fixed six-write workload with legacy and next-client upserts, including a legacy upsert with the original value.

Each lock test uses an existing writer transaction, an ALTER session, a fresh reader and an observer. The writer holds `RowExclusiveLock`. PostgreSQL shows the ALTER's ungranted `AccessExclusiveLock` waiting for that session and the fresh reader's ungranted `AccessShareLock` waiting for the ALTER. The observer joins `pg_locks` with `pg_stat_activity` and asks `pg_blocking_pids` for each waiter. The harness schedules the holder release approximately 420 ms after the DDL starts. Both reader measurements are client-side elapsed times, measured on the same monotonic clock as the event timeline. Backend PIDs and durations vary by capture. See [PostgreSQL explicit locking](https://www.postgresql.org/docs/17/explicit-locking.html).

## Direct path

```sql
ALTER TABLE orders RENAME COLUMN total_cents TO amount_cents;
```

The queued ALTER commits after the holder releases. The fresh reader completes afterward. The six declared upserts are then submitted in order. The legacy upserts reference `total_cents` and return `42703`; the new upserts commit. A failed declared write yields `HOLD`. A direct path with all probes passing would still require release review.

## Staged path

The first attempt to add a nullable `amount_cents bigint` waits with local `lock_timeout = '200ms'` and returns `55P03`. After it rolls back, the observer confirms the reader completed while the original writer's transaction was still open. The bounded retry runs after the holder commits. The runner also compares the table's physical relation file node before and after that add-column operation. See [client connection settings](https://www.postgresql.org/docs/17/runtime-config-client.html).

A trigger mirrors old and new writes while both column names remain available. The legacy column keeps its signed 32-bit integer width throughout this experiment. Both write shapes are exercised in sequence, with three upserts before the backfill worker starts and three after a checkpoint restart. This covers compatibility during the migration window. The separate lock test supplies the concurrent-session evidence.

## Backfill and release

1. Hold the oldest order, ID `1`, with `SELECT ... FOR UPDATE` on a dedicated transaction. A worker scans `WHERE amount_cents IS NULL` in ID order with a limit and `FOR UPDATE SKIP LOCKED`.
2. Stop that operating-system process before commit, after it has issued the batch update and checkpoint write. Once PostgreSQL has closed its backend, the observer confirms that zero rows were committed by that worker.
3. Run a new process which commits the first batch and checkpoint atomically, then stop it. Start the next process and have the observer read the persisted checkpoint, which contains 1,000 committed rows in the bundled capture. The worker resumes scanning the pending set, including lower IDs, rather than advancing a high-water cursor past them.
4. When the eligible batch is empty, reconcile without `SKIP LOCKED`. Order `1` is still pending, so the recorded interim gate returns `HOLD`.
5. Release the row lock and run another batch. Check all rows for missing and unequal values. PostgreSQL validates `CHECK (amount_cents IS NOT DISTINCT FROM total_cents)`. A separate write probe sends inconsistent values and the compatibility trigger rejects it with `23514`. The observer verifies both projections return the most recent next-client write.

The staged gate yields `ALLOW` when the declared writes passed, the final whole-table query found zero missing and unequal values, and the equality constraint is validated. An ordered digest provides a fingerprint of the compared values for this fixture. The readback checks that the legacy projection remains available; application routing and removal of the legacy column are outside this experiment. See [bounded UPDATE and SKIP LOCKED](https://www.postgresql.org/docs/17/sql-update.html).

## Report and reproducibility

- The exact [release capture](../public/data/postgres-17.json) stores server version, source SHA-256 fingerprints for runner and worker, declared workload, and chronological `direct` and `staged` events. It contains synthetic orders and elapsed process measurements from a PostgreSQL 17.7 rehearsal.
- The [shared validator](../src/report.mjs) checks declared writes, lock ordering and blockers, checkpoint totals, early and final reconciliation, and legacy readback. Both the [CLI](../scripts/verify.mjs) and browser use it. The CLI exits `2` for a valid capture where staged release is held. Invalid capture data raises a validation error.
- Browsers process imported files locally. Report checks detect internal contradictions. The source digests describe the recorder scripts, and the row digests describe fixture values. Data authenticity depends on the source of a capture.
- Repeating the rehearsal on PostgreSQL 17 should preserve the qualitative result under the declared fixture. PIDs, source build details and elapsed times are local to each capture. It is a controlled release rehearsal whose measurements are specific to its fixture and scheduling.

## Introduction film

The [capture script](../scripts/capture-film.mjs) checks that the browser is replaying the bundled report, selects the actual stages in Chromium, and verifies the downloaded JSON. Large readouts repeat values from the report. The edited navigation has its own pacing and the elapsed query times refer to the database capture.

With FFmpeg (`libx264`, AAC and WebP) on `PATH`, run `npm run dev -- --port 4186 --strictPort` in one terminal. In a second terminal, run `npx playwright install chromium ffmpeg` and `node scripts/capture-film.mjs`. The script writes the MP4 and poster to `public/media`; the English and Chinese caption tracks are maintained alongside them.
