const ids = new Set([
  'seed','holder','ddl-wait','reader-wait','timeout','holder-released','schema','reader-finished',
  'write','gate','storage','compatibility','batch','restart','skipped-row','mismatch-rejected','rollback-read',
]);
const int = (number, min = 0, max = 1e9) => Number.isSafeInteger(number) && number >= min && number <= max;
const bounded = (number) => Number.isFinite(number) && number >= 0 && number < 1e6;
const hash = /^[a-f\d]{32}$/;
export const all = (events, id) => events.filter((event) => event.id === id);
export const first = (events, id) => events.find((event) => event.id === id);

function check(test, problem) {
  if (!test) throw new Error(problem);
}

export function review(raw) {
  check(raw?.schema === 'migration-gate/1' && Number.isFinite(Date.parse(raw.capturedAt))
    && typeof raw.database?.version === 'string' && raw.database.version.length <= 70 && int(raw.database.versionNum)
    && int(raw.fixture?.rows, 1) && bounded(raw.fixture?.scheduledHoldMs) && bounded(raw.fixture?.stagedTimeoutMs)
    && Array.isArray(raw.fixture?.writes) && raw.fixture.writes.length >= 2 && raw.fixture.writes.length <= 200
    && /^[a-f\d]{64}$/.test(raw.fixture.runner) && /^[a-f\d]{64}$/.test(raw.fixture.worker), 'Expected a Migration Gate version 1 report.');
  const wanted = raw.fixture.writes;
  check(wanted.every((entry) => ['legacy','next'].includes(entry.writer) && int(entry.id,1) && int(entry.cents))
    && new Set(wanted.map((entry) => entry.writer)).size === 2, 'The fixture must declare both writer contracts.');
  for (const path of ['direct','staged']) {
    const events = raw.paths?.[path];
    check(Array.isArray(events) && events.length >= 8 && events.length <= 2000
      && events.every((event,index) => event && ids.has(event.id) && bounded(event.at) && (!index || event.at >= events[index-1].at)),
      'A path has invalid or nonchronological events.');
    const seed = first(events,'seed');
    check(seed?.rows === raw.fixture.rows && hash.test(seed.digest), 'A path lacks the fixture fingerprint.');
    const holder = first(events,'holder');
    const ddl = first(events,'ddl-wait');
    const reader = first(events,'reader-wait');
    const read = first(events,'reader-finished');
    const schema = first(events,'schema');
    check(int(holder?.pid, 1) && holder.mode === 'RowExclusiveLock' && int(ddl?.pid,1) && int(reader?.pid,1)
      && new Set([holder.pid,ddl.pid,reader.pid]).size === 3
      && ddl.mode === 'AccessExclusiveLock' && reader.mode === 'AccessShareLock'
      && ddl.granted === false && reader.granted === false && ddl.wait_event_type === 'Lock' && reader.wait_event_type === 'Lock'
      && Array.isArray(ddl.blockers) && ddl.blockers.includes(holder.pid)
      && Array.isArray(reader.blockers) && reader.blockers.includes(ddl.pid)
      && holder.at <= ddl.at && ddl.at <= reader.at && reader.at <= read?.at && bounded(read.durationMs)
      && bounded(read.startedAt) && bounded(read.completedAt) && read.startedAt <= reader.at
      && read.completedAt >= reader.at && read.completedAt <= read.at
      && Math.abs(read.durationMs - (read.completedAt-read.startedAt)) < .002
      && read.originalHolderOpen === (path === 'staged') && schema && typeof schema.sql === 'string' && schema.sql.length <= 240,
      'The server-backed lock chain is missing or inconsistent.');
    const observed = all(events,'write');
    check(observed.length === wanted.length && wanted.every(({writer,id,cents},index) => {
      const row = observed[index];
      return row.writer === writer && row.row === id && row.cents === cents && typeof row.ok === 'boolean'
        && (row.ok || /^[0-9A-Z]{5}$/.test(row.code));
    }), 'The two paths must exercise the declared writer sequence.');
  }
  const {direct,staged} = raw.paths;
  check(first(direct,'seed').digest === first(staged,'seed').digest,'Seed fingerprints differ.');
  const directWrites = all(direct,'write');
  const stagedWrites = all(staged,'write');
  const recordedDirect = first(direct,'gate');
  const directRelease = first(direct,'holder-released');
  check(directRelease && first(direct,'reader-wait').at <= directRelease.at
    && first(direct,'reader-finished').completedAt >= directRelease.at
    && first(direct,'schema').at >= directRelease.at, 'The direct reader must finish after the original holder releases.');
  const directOk = directWrites.filter((entry) => entry.ok).length;
  check(recordedDirect?.successful === directOk && recordedDirect.attempts === wanted.length
    && recordedDirect.result === (directOk < wanted.length ? 'HOLD' : 'REVIEW'), 'Direct decision conflicts with observed writes.');
  const stagedOk = stagedWrites.filter((entry) => entry.ok).length;
  const timeout = first(staged,'timeout');
  const timeRelease = first(staged,'holder-released')?.at;
  const restart = all(staged,'restart');
  const batches = all(staged,'batch');
  const gate = all(staged,'gate');
  const skipped = first(staged,'skipped-row');
  const reject = first(staged,'mismatch-rejected');
  const fallback = first(staged,'rollback-read');
  check(timeout?.code === '55P03' && bounded(timeout.durationMs)
    && timeout.durationMs >= raw.fixture.stagedTimeoutMs - 1
    && timeout.at - timeout.durationMs >= first(staged,'holder').at - 1
    && timeout.at - timeout.durationMs <= first(staged,'ddl-wait').at + 1
    && first(staged,'reader-wait').at <= timeout.at && timeout.at <= first(staged,'reader-finished').completedAt
    && first(staged,'reader-finished').at <= timeRelease && first(staged,'schema').at >= timeRelease, 'The bounded retry proof is incomplete.');
  check(restart.length === 2 && restart.every((event) => int(event.worker,1) && int(event.previous,1) && int(event.backend,1) && event.worker !== event.previous)
    && restart[0].boundary === 'rolled-back' && int(restart[0].remaining,1)
    && restart[1].boundary === 'committed' && restart[1].steps === 1 && int(restart[1].committed,1)
    && batches.length >= 4 && batches[0].rollback === true && batches[0].committed === 0
    && batches[0].worker === restart[0].previous && batches[1].worker === restart[0].worker
    && restart[1].previous === restart[0].worker && batches[2].worker === restart[1].worker
    && batches[1].rollback === false && batches[1].committed === restart[1].committed
    && batches.every((batch,index) => int(batch.number,1) && int(batch.attempted) && int(batch.committed)
      && typeof batch.rollback === 'boolean' && batch.committed === ((batches[index-1]?.committed || 0) + (batch.rollback ? 0 : batch.attempted)))
    && skipped?.row === 1 && batches.some((event) => event.attempted === 0 && event.at <= skipped.at)
    && batches.at(-1).at >= skipped.at && batches.at(-1).attempted > 0, 'The backfill restart or skipped-row proof is missing.');
  check(gate.length === 2 && gate.every((event) => int(event.total,1) && int(event.pending) && int(event.mismatches)
    && typeof event.enforced === 'boolean' && hash.test(event.digest))
    && gate[0].at >= skipped.at && gate[0].pending === 1 && gate[1].at > gate[0].at
    && reject?.code === '23514' && int(fallback?.total_cents) && fallback.total_cents === fallback.amount_cents,
  'Final equality, constraint or compatibility checks are missing.');
  const inserted = new Set(stagedWrites.filter((row)=>row.ok && row.row > raw.fixture.rows).map((row)=>row.row));
  const totalRows = raw.fixture.rows + inserted.size;
  const seededWrites = stagedWrites.filter((row)=>row.ok && row.row <= raw.fixture.rows);
  const beforeBackfill = new Set(seededWrites.filter((row)=>row.at < batches[0].at).map((row)=>row.row));
  const writtenLater = new Set(seededWrites.filter((row)=>row.at >= batches[0].at && !beforeBackfill.has(row.row)).map((row)=>row.row));
  const pendingBeforeBackfill = raw.fixture.rows - beforeBackfill.size;
  const accountedByWorker = batches.at(-1).committed + gate[1].pending;
  check(restart[0].remaining === pendingBeforeBackfill && accountedByWorker <= pendingBeforeBackfill
    && accountedByWorker + writtenLater.size >= pendingBeforeBackfill,
    'Committed checkpoints do not reconcile with the seeded rows and writer probes.');
  const latestNext = [...stagedWrites].reverse().find((row)=>row.ok && row.writer==='next');
  const latestValue = [...stagedWrites].reverse().find((row)=>row.ok && row.row===latestNext?.row);
  check(gate.every((event)=>event.total===totalRows) && gate[0].result==='HOLD' && gate[0].enforced===false
    && latestValue && fallback.idRead===latestNext.row && fallback.total_cents===latestValue.cents,
    'Row counts, early verdict or legacy readback conflict with the workload.');
  const verdict = directOk < wanted.length ? 'HOLD' : 'REVIEW';
  const final = gate[1];
  const stagedVerdict = stagedOk === wanted.length && final.pending === 0 && final.mismatches === 0 && final.enforced ? 'ALLOW' : 'HOLD';
  check(final.result === stagedVerdict, 'Final decision conflicts with the release evidence.');
  return { verdict, stagedVerdict, directOk, stagedOk, attempts:wanted.length, final,
    early:gate[0], skipped, restart, batches, timeout, lock: {
      direct:first(direct,'reader-finished'), staged:first(staged,'reader-finished'),
    } };
}
