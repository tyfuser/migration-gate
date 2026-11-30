import pg from 'pg';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const connectionString = process.env.PG_GATE_URL;
if (!connectionString) throw new Error('Set PG_GATE_URL to a disposable PostgreSQL database.');
const target = new URL(connectionString);
if (!['localhost','127.0.0.1','[::1]'].includes(target.hostname)) {
  throw new Error('The rehearsal runner accepts a loopback PostgreSQL endpoint.');
}
const parent = 'gate_' + randomUUID().replaceAll('-', '');
const count = 8_000;
const started = performance.now();
const rows = { direct: [], staged: [] };
const connections = new Set();
const owned = [];
const database = await open('observer');
const elapsed = () => Math.round((performance.now() - started) * 1000) / 1000;
const interval = (a, b) => Math.round((a-b)*1000)/1000;
const digest = (text) => createHash('sha256').update(text).digest('hex');

async function open(role) {
  const client = new pg.Client({ connectionString, application_name: 'migration-gate-' + role,
    connectionTimeoutMillis: 3500, query_timeout: 10000, statement_timeout: 8000 });
  await client.connect();
  connections.add(client);
  return client;
}
async function close(client) {
  if (!connections.has(client)) return;
  connections.delete(client);
  await client.end();
}
function emit(path, id, data) {
  rows[path].push({ id, at: elapsed(), ...data });
}
function observe(promise) {
  return promise.then((value) => ({ value, finished: elapsed() }), (error) => ({ error, finished: elapsed() }));
}
async function until(fn, label) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const result = await fn();
    if (result) return result;
    await sleep(4);
  }
  throw new Error('Could not observe ' + label);
}

async function lockState(client, relation, mode, blockers) {
  const result = await database.query(`
    SELECT l.mode, l.granted, pg_blocking_pids(l.pid) AS blockers, a.wait_event_type
    FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
    WHERE l.pid = $1 AND l.relation = $2::regclass AND l.mode = $3
  `, [client.processID, relation, mode]);
  return result.rows.find((row) => !row.granted && blockers.every((pid) => row.blockers.includes(pid)));
}

async function setup(path) {
  const schema = parent + '_' + path;
  await database.query('CREATE SCHEMA ' + schema);
  owned.push(schema);
  const table = schema + '.orders';
  await database.query(`
    CREATE TABLE ${table} (id integer PRIMARY KEY, total_cents integer NOT NULL);
    INSERT INTO ${table} SELECT id, (id * 17 + 19) % 100000 FROM generate_series(1,${count}) AS id;
  `);
  const init = await database.query(`
    SELECT md5(string_agg(id::text || ':' || total_cents::text, ',' ORDER BY id)) AS fingerprint FROM ${table}
  `);
  const file = await database.query('SELECT pg_relation_filenode($1::regclass)::text AS node', [table]);
  emit(path, 'seed', { rows: count, digest: init.rows[0].fingerprint });
  return { schema, table, node: file.rows[0].node };
}

async function acquireTable(path, table, ddl, bounded) {
  const [holder, change, reader] = await Promise.all([open('existing-writer'),open('migration'),open('reader')]);
  try {
    await holder.query('BEGIN');
    await holder.query(`UPDATE ${table} SET total_cents=total_cents WHERE id=1`);
    emit(path, 'holder', { pid: holder.processID, mode: 'RowExclusiveLock' });
    await change.query('BEGIN');
    await change.query(bounded ? "SET LOCAL lock_timeout='200ms'" : "SET LOCAL lock_timeout='2000ms'");
    const start = elapsed();
    const running = observe(change.query(ddl));
    const waits = await until(() => lockState(change, table, 'AccessExclusiveLock', [holder.processID]), 'DDL waiting behind writer');
    emit(path, 'ddl-wait', { pid: change.processID, ...waits });

    const readStarted = elapsed();
    const probing = observe(reader.query(`SELECT id FROM ${table} WHERE id=3`));
    const readWait = await until(() => lockState(reader, table, 'AccessShareLock', [change.processID]), 'fresh read behind DDL');
    emit(path, 'reader-wait', { pid: reader.processID, ...readWait });

    if (bounded) {
      const result = await running;
      if (result.error?.code !== '55P03') throw new Error('Expected a lock timeout in the bounded attempt.');
      emit(path, 'timeout', { code: result.error.code, durationMs: interval(result.finished,start) });
      await change.query('ROLLBACK');
      const probe = await probing;
      if (probe.error || probe.value.rowCount !== 1) throw new Error('Fresh read did not recover.');
      const openState = await database.query('SELECT state, xact_start IS NOT NULL AS open FROM pg_stat_activity WHERE pid=$1', [holder.processID]);
      if (!openState.rows[0]?.open) throw new Error('The original holder was released early.');
      emit(path, 'reader-finished', { startedAt:readStarted, completedAt:probe.finished, durationMs:interval(probe.finished,readStarted), originalHolderOpen: true });
      await sleep(Math.max(0, 420 - (elapsed() - start)));
      await holder.query('COMMIT');
      emit(path, 'holder-released', {});
      await change.query("SET lock_timeout='200ms'");
      await change.query(ddl);
      emit(path, 'schema', { retry: true, sql: ddl.replaceAll(table, 'orders') });
    } else {
      await sleep(Math.max(0, 420 - (elapsed() - start)));
      await holder.query('COMMIT');
      emit(path, 'holder-released', {});
      const result = await running;
      if (result.error) throw result.error;
      await change.query('COMMIT');
      emit(path, 'schema', { retry: false, sql: ddl.replaceAll(table, 'orders') });
      const probe = await probing;
      if (probe.error || probe.value.rowCount !== 1) throw new Error('Probe did not finish.');
      emit(path, 'reader-finished', { startedAt:readStarted, completedAt:probe.finished, durationMs:interval(probe.finished,readStarted), originalHolderOpen: false });
    }
  } finally {
    await Promise.allSettled([close(holder), close(change), close(reader)]);
  }
}

async function write(path, entry, table) {
  const c = await open(entry.writer);
  const column = entry.writer === 'legacy' ? 'total_cents' : 'amount_cents';
  try {
    await c.query(`INSERT INTO ${table} (id,${column}) VALUES ($1,$2)
      ON CONFLICT (id) DO UPDATE SET ${column}=excluded.${column}`, [entry.id, entry.cents]);
    emit(path, 'write', { writer:entry.writer, row:entry.id, cents:entry.cents, ok:true });
  } catch (error) {
    emit(path, 'write', { writer:entry.writer, row:entry.id, cents:entry.cents, ok:false, code: error.code ?? 'unknown' });
  } finally {
    await close(c);
  }
}

async function measure(table) {
  const result = await database.query(`
    SELECT count(*)::int AS total,
      count(*) FILTER (WHERE amount_cents IS NULL)::int AS pending,
      count(*) FILTER (WHERE amount_cents IS DISTINCT FROM total_cents AND amount_cents IS NOT NULL)::int AS mismatches,
      md5(string_agg(id::text || ':' || coalesce(amount_cents::text, '~'), ',' ORDER BY id)) AS digest
    FROM ${table}
  `);
  return result.rows[0];
}

async function gate(path, table, label, constraint) {
  const proof = await measure(table);
  const catalog = await database.query(`SELECT c.convalidated FROM pg_constraint c
    WHERE c.conrelid=$1::regclass AND c.conname='amounts_agree'`, [table]);
  const enforced = catalog.rows[0]?.convalidated === true;
  if (enforced !== constraint) throw new Error('Unexpected release constraint state.');
  const result = proof.pending === 0 && proof.mismatches === 0 && enforced ? 'ALLOW' : 'HOLD';
  emit(path, 'gate', { ...proof, enforced, result, label });
  return result;
}

async function run() {
  const direct = await setup('direct');
  const staged = await setup('staged');
  const workload = [
    {writer:'legacy', id:7, cents:138},
    {writer:'next', id:8001, cents:2190},
    {writer:'legacy', id:8002, cents:1780},
    {writer:'next',id:8,cents:2201},
    {writer:'legacy',id:8,cents:2300},
    {writer:'next',id:8003,cents:1450},
  ];

  await acquireTable('direct', direct.table, `ALTER TABLE ${direct.table} RENAME COLUMN total_cents TO amount_cents`, false);
  for (const entry of workload) await write('direct', entry, direct.table);
  const success = rows.direct.filter((event) => event.id === 'write' && event.ok).length;
  emit('direct','gate',{ result:'HOLD', successful:success, attempts:workload.length, label:'Legacy write contract' });

  await acquireTable('staged', staged.table, `ALTER TABLE ${staged.table} ADD COLUMN amount_cents bigint`, true);
  const node = await database.query('SELECT pg_relation_filenode($1::regclass)::text AS node',[staged.table]);
  emit('staged','storage',{same:node.rows[0].node===staged.node});

  await database.query(`
    CREATE FUNCTION ${staged.schema}.pair_amount() RETURNS trigger LANGUAGE plpgsql AS $pair$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.amount_cents IS NULL THEN
          NEW.amount_cents := NEW.total_cents;
        ELSIF NEW.total_cents IS NULL THEN
          NEW.total_cents := NEW.amount_cents;
        END IF;
      ELSIF OLD.amount_cents IS NULL AND NEW.amount_cents IS NULL THEN
        NEW.amount_cents := NEW.total_cents;
      ELSIF NEW.total_cents IS DISTINCT FROM OLD.total_cents AND NEW.amount_cents IS NOT DISTINCT FROM OLD.amount_cents THEN
        NEW.amount_cents := NEW.total_cents;
      ELSIF NEW.amount_cents IS DISTINCT FROM OLD.amount_cents AND NEW.total_cents IS NOT DISTINCT FROM OLD.total_cents THEN
        NEW.total_cents := NEW.amount_cents;
      END IF;
      IF NEW.total_cents IS DISTINCT FROM NEW.amount_cents THEN
        RAISE EXCEPTION 'amount columns differ' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END; $pair$;
    CREATE TRIGGER pair_amount BEFORE INSERT OR UPDATE ON ${staged.table}
      FOR EACH ROW EXECUTE FUNCTION ${staged.schema}.pair_amount();
    CREATE TABLE ${staged.schema}.checkpoints (batch integer PRIMARY KEY, updated integer NOT NULL);
  `);
  emit('staged','compatibility',{writerKinds:['legacy','next']});
  for (const entry of workload.slice(0,3)) await write('staged', entry, staged.table);

  const locked = await open('locked-low-id');
  const startWorker = async () => {
    const process = fork(fileURLToPath(new URL('./backfill.mjs', import.meta.url)), [staged.schema]);
    const closed = once(process, 'exit');
    const waitMessage = () => Promise.race([
      once(process, 'message').then(([message]) => {
        if (message?.error) throw new Error('Backfill worker ' + message.error);
        return message;
      }),
      closed.then(() => { throw new Error('Backfill worker stopped early.'); }),
    ]);
    try {
      const ready = await waitMessage();
      if (!ready.ready) throw new Error('Backfill worker did not initialize.');
      return { process, closed, identity: {worker:ready.worker, backend:ready.backend}, async request(type, number) {
        const pending = waitMessage();
        process.send({type, number});
        return await pending;
      } };
    } catch (error) {
      if (process.exitCode === null) process.kill();
      throw error;
    }
  };
  let worker;
  let aborted;
  async function stop(entry, crash=false) {
    if (!entry || entry.process.exitCode !== null || entry.process.signalCode !== null) return;
    if (crash) entry.process.kill('SIGTERM');
    else entry.process.send({type:'close'});
    await entry.closed;
    await until(async () => {
      const results = await database.query('SELECT count(*)::int AS open FROM pg_stat_activity WHERE pid=$1',[entry.identity.backend]);
      return results.rows[0].open === 0;
    }, 'the former worker backend to exit');
  }
  await locked.query('BEGIN');
  await locked.query(`SELECT id FROM ${staged.table} WHERE id=1 FOR UPDATE`);
  async function batch(number, crash=false) {
    const result = await worker.request(crash ? 'stage' : 'batch',number);
    if (crash) { aborted = worker.identity.worker; await stop(worker,true); }
    const total = await database.query(`SELECT coalesce(sum(updated),0)::int AS committed FROM ${staged.schema}.checkpoints`);
    emit('staged','batch',{ number, attempted:result.attempted, committed:total.rows[0].committed,
      rollback:crash, worker:result.worker, backend:result.backend });
    return result.attempted;
  }
  try {
    worker = await startWorker();
    await batch(1,true);
    worker = await startWorker();
    emit('staged','restart',{ boundary:'rolled-back', remaining:(await measure(staged.table)).pending,
      previous:aborted, ...worker.identity });

    await batch(1);
    const former = worker.identity.worker;
    await stop(worker);
    worker = await startWorker();
    const cursor = await database.query(`SELECT count(*)::int AS steps, sum(updated)::int AS committed FROM ${staged.schema}.checkpoints`);
    emit('staged','restart',{ boundary:'committed', previous:former, ...worker.identity, ...cursor.rows[0] });
    for (const entry of workload.slice(3)) await write('staged', entry, staged.table);
    let i=2;
    while (await batch(i++)) {
      if (i>20) throw new Error('Backfill batch bound exceeded.');
    }
    const stranded = await database.query(`SELECT id FROM ${staged.table} WHERE amount_cents IS NULL ORDER BY id`);
    if (stranded.rowCount !== 1 || stranded.rows[0].id !== 1) throw new Error('Expected exactly the intentionally locked ID.');
    emit('staged','skipped-row',{ row:1 });
    if (await gate('staged',staged.table,'Skipped-row reconciliation',false)!=='HOLD') throw new Error('Skipped row must hold release.');
    await locked.query('COMMIT');
    await batch(i);
  } finally {
    await Promise.allSettled([close(locked),stop(worker)]);
  }

  await database.query(`ALTER TABLE ${staged.table}
    ADD CONSTRAINT amounts_agree CHECK (amount_cents IS NOT DISTINCT FROM total_cents) NOT VALID`);
  await database.query(`ALTER TABLE ${staged.table} VALIDATE CONSTRAINT amounts_agree`);
  const bad = await observe(database.query(`INSERT INTO ${staged.table}(id,total_cents,amount_cents) VALUES (8010,100,101)`));
  if (bad.error?.code !== '23514') throw new Error('A mismatched write should be rejected.');
  emit('staged','mismatch-rejected',{ code:bad.error.code });
  if (await gate('staged',staged.table,'Compatible read cutover',true)!=='ALLOW') throw new Error('Expected validated compatible read cutover.');
  const legacyRead = await database.query(`SELECT total_cents FROM ${staged.table} WHERE id=8003`);
  const nextRead = await database.query(`SELECT amount_cents::int AS amount_cents FROM ${staged.table} WHERE id=8003`);
  const rollback = {...legacyRead.rows[0], ...nextRead.rows[0]};
  if (rollback.total_cents !== rollback.amount_cents) throw new Error('Legacy read could not see the new write.');
  emit('staged','rollback-read',{ idRead:8003, ...rollback });

  const server = await database.query(`SELECT current_setting('server_version') AS version,
    current_setting('server_version_num')::int AS "versionNum"`);
  return { schema:'migration-gate/1', capturedAt:new Date().toISOString(), database:server.rows[0],
    fixture:{ rows:count, scheduledHoldMs:420, stagedTimeoutMs:200, writes:workload,
      runner:digest(await (await import('node:fs/promises')).readFile(new URL(import.meta.url))),
      worker:digest(await (await import('node:fs/promises')).readFile(new URL('./backfill.mjs',import.meta.url))) }, paths:rows };
}

try {
  const report = await run();
  const output = process.argv[2] || 'captures/report.json';
  await mkdir(dirname(output),{recursive:true});
  const temporary = output+'.'+randomUUID()+'.partial';
  try { await writeFile(temporary,JSON.stringify(report,null,2)+'\n',{flag:'wx'}); await rename(temporary,output); }
  finally { await rm(temporary,{force:true}); }
  console.log(`Wrote ${output} from PostgreSQL ${report.database.version}.`);
} finally {
  for (const client of connections) if (client!==database) await close(client).catch(()=>{});
  for (const schema of owned.reverse()) await database.query('DROP SCHEMA '+schema+' CASCADE').catch(()=>{});
  await close(database);
}
