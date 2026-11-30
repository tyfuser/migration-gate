<p align="center"><img src="public/media/mark.svg" width="76" height="76" alt="Migration Gate logo"></p>
<h1 align="center">Migration Gate</h1>
<p align="center"><strong>Rehearse a PostgreSQL schema change before the release.</strong></p>
<p align="center">
  <a href="https://tyfuser.github.io/migration-gate/">Live demo</a> ·
  <a href="https://tyfuser.github.io/migration-gate/film.html">Film</a> ·
  <a href="docs/method.md">Method</a> ·
  <a href="public/data/postgres-17.json">JSON</a>
</p>

**Same 8,000 orders.** A direct rename passed **3/6** write probes. A staged change passed **6/6** and cleared the release gate.

<a href="https://tyfuser.github.io/migration-gate/">
  <picture>
    <source media="(max-width: 600px)" srcset="public/media/rehearsal-mobile.webp">
    <img src="public/media/rehearsal.webp" alt="Migration Gate showing a direct write failure and a staged path to release">
  </picture>
</a>

Migration Gate runs two versions of one migration against disposable PostgreSQL schemas and captures the evidence a release reviewer needs. Replay the lock queue by backend PID, compare old and new write contracts, and follow a stopped backfill through its committed checkpoint to a row-level release decision.

## Recorded result

Both paths start from the same **8,000 orders** and run the same six interleaved client probes against PostgreSQL **17.7**. The concurrent lock experiment uses separate writer, migration and reader sessions.

| Evidence | Direct rename | Staged change |
| --- | --- | --- |
| Reader elapsed | 423.925 ms | 202.027 ms |
| Write probes | **3/6** | **6/6** |
| Final gate | **HOLD** | **ALLOW** |

The direct rename caused legacy writes to return `42703`. On the staged path, the fresh read recovered while the original writer was still open. The reader figures are client-side elapsed times from one capture. Separate server events identify the PostgreSQL blockers, wait modes and recovery order. The [source report](public/data/postgres-17.json) drives both the viewer and command-line verifier.

### Inspect a restart

The new process resumed with **1,000 committed rows** on record. A locked row still held the release when the eligible batch came back empty. The final check covered **8,003 rows** with **0 missing** and **0 unequal**, and the database validated the equality constraint.

[![Backfill evidence with zero committed on interruption, 1,000 retained on restart, and one locked order still pending](public/media/checkpoint.webp)](https://tyfuser.github.io/migration-gate/#path=staged&step=resume)

Click a step to inspect the underlying events. Expand **Raw PostgreSQL evidence** for process IDs, checkpoint counts and SQLSTATEs. **Report JSON** exports the selected capture, and **Open report** loads a new capture locally. Each selected step has an address you can share.

<a href="https://tyfuser.github.io/migration-gate/film.html"><img src="public/media/film-poster.webp" width="540" alt="Watch the introduction with English and Chinese captions"></a>

## Run it

The viewer and verifier need Node.js 24 and npm. The bundled report runs without a database.

```sh
npm ci
npm run verify
npm run dev
```

To produce a fresh report, use a disposable PostgreSQL 17 instance on loopback. In a separate terminal start an instance with Docker, or use a local PostgreSQL 17 cluster you control.

```sh
docker run --rm --name migration-gate-pg -p 127.0.0.1:55432:5432 \
  -e POSTGRES_PASSWORD=rehearsal postgres:17-alpine
```

After PostgreSQL reports that it is ready, capture and verify the result. Open the report from the viewer to compare it with the published capture.

```sh
PG_GATE_URL=postgresql://postgres:rehearsal@127.0.0.1:55432/postgres \
  npm run rehearse -- captures/report.json
npm run verify -- captures/report.json
```

Stop the disposable Docker container with `docker stop migration-gate-pg`. The runner creates unique schemas and attempts to remove them when the process exits normally. `npm test` checks the report model. For the built-site tests, run `npx playwright install chromium`, `npm run build`, then `npm run test:browser`.

## Architecture and scope

- **Collector** runs the [paired rehearsal](scripts/rehearse.mjs) and records lock snapshots, application writes, transaction-backed checkpoints and reconciliation queries.
- **Worker** processes [bounded batches](scripts/backfill.mjs) in separate Node processes; each committed batch and its checkpoint share a PostgreSQL transaction.
- **Verifier and viewer** use the [same report model](src/report.mjs). The static demo only replays captures. Imported reports are checked for structural and semantic consistency.

The direct change renames the original `integer` column. The staged change introduces a separate `bigint` column and retains the original signed `integer` range during compatibility. `ALLOW` means the fixture satisfied its gate for compatible reads while the legacy projection stayed available. For SQL predicates, connection roles, seed generation, timing and the evidence contract, see the [rehearsal method](docs/method.md).

## License

[MIT](LICENSE)
