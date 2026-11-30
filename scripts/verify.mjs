import { readFile } from 'node:fs/promises';
import { review } from '../src/report.mjs';
const path = process.argv[2] ?? 'public/data/postgres-17.json';
const result = review(JSON.parse(await readFile(path,'utf8')));
console.log(JSON.stringify({direct:result.verdict,staged:result.stagedVerdict,
  writes:[result.directOk,result.stagedOk,result.attempts],pending:result.final.pending,
  mismatches:result.final.mismatches,constraintValidated:result.final.enforced,digest:result.final.digest},null,2));
if (result.stagedVerdict !== 'ALLOW') process.exitCode=2;
