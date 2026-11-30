import pg from 'pg';

const schema = process.argv[2];
if (!/^gate_[a-f\d]{32}_staged$/.test(schema)) throw new Error('Run this worker through the rehearsal runner.');
const client = new pg.Client({connectionString:process.env.PG_GATE_URL,
  application_name:'migration-gate-backfill', connectionTimeoutMillis:3500, statement_timeout:8000});
await client.connect();
process.send({ready:true, worker:process.pid, backend:client.processID});

process.on('message', async ({type, number}) => {
  try {
    if (type === 'close') {
      await client.end();
      process.disconnect();
      return;
    }
    if (!['batch','stage'].includes(type) || !Number.isSafeInteger(number)) throw new Error('Invalid worker command.');
    await client.query('BEGIN');
    const updated = await client.query(`
      WITH todo AS (SELECT id FROM ${schema}.orders WHERE amount_cents IS NULL ORDER BY id
        LIMIT 1000 FOR UPDATE SKIP LOCKED)
      UPDATE ${schema}.orders t SET amount_cents=t.total_cents FROM todo WHERE t.id=todo.id RETURNING t.id
    `);
    if (updated.rowCount) await client.query(`INSERT INTO ${schema}.checkpoints VALUES ($1,$2)`, [number,updated.rowCount]);
    if (type === 'batch') await client.query('COMMIT');
    process.send({attempted:updated.rowCount, worker:process.pid, backend:client.processID});
  } catch (error) {
    await client.query('ROLLBACK').catch(()=>{});
    process.send({error:error.code || 'worker-failed'});
  }
});
