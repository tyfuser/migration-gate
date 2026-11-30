import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { review, first, all } from '../src/report.mjs';

const report=JSON.parse(readFileSync(new URL('../public/data/postgres-17.json',import.meta.url)));

test('Real paired PostgreSQL witness verifies the verdict and durable worker checkpoints',()=>{
  const data=review(report);
  assert.equal(data.verdict,'HOLD');
  assert.equal(data.stagedVerdict,'ALLOW');
  assert.deepEqual([data.directOk,data.stagedOk,data.attempts],[3,6,6]);
  assert.deepEqual([data.early.pending,data.final.pending,data.final.mismatches],[1,0,0]);
  assert.equal(data.final.enforced,true);
  assert.equal(data.early.total,8003);
  assert.equal(new Set(data.restart.flatMap((event)=>[event.previous,event.worker])).size,3);
  assert.ok(data.lock.staged.originalHolderOpen);
});

test('The validator rejects contradictions in locks, row counts and reported gate decisions',()=>{
  const mutations=[
    (r)=>{first(r.paths.direct,'reader-finished').durationMs=0;},
    (r)=>{all(r.paths.staged,'gate').at(-1).total=1;},
    (r)=>{first(r.paths.staged,'rollback-read').idRead=11;},
    (r)=>{first(r.paths.staged,'gate').result='ALLOW';},
    (r)=>{first(r.paths.staged,'ddl-wait').blockers=[];},
    (r)=>{first(r.paths.staged,'timeout').durationMs=0;},
    (r)=>{const read=first(r.paths.direct,'reader-finished');read.completedAt=first(r.paths.direct,'reader-wait').at;read.durationMs=read.completedAt-read.startedAt;},
    (r)=>{let n=0;for(const batch of all(r.paths.staged,'batch')){if(!batch.rollback && batch.attempted){batch.attempted=1;n++;}batch.committed=n;}all(r.paths.staged,'restart')[1].committed=1;},
  ];
  for(const edit of mutations){const invalid=structuredClone(report);edit(invalid);assert.throws(()=>review(invalid));}
});
