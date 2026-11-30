import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { all, first, review } from '../src/report.mjs';

const run = promisify(execFile);
const repo = fileURLToPath(new URL('..', import.meta.url));
const media = resolve(repo, 'public/media');
const scratch = resolve(process.argv[2] ?? resolve(repo, 'captures/film'));
const origin = process.env.MIGRATION_REVIEW_URL ?? 'http://127.0.0.1:4186/';
const size = { width: 1440, height: 810 };
const original = await readFile(resolve(repo, 'public/data/postgres-17.json'));
const report = JSON.parse(original);
const result = review(report);
const serial = report.paths.direct;
const staged = report.paths.staged;
const failed = all(serial, 'write').find(row => !row.ok);
const committed = result.restart.find(row => row.boundary === 'committed');
const batch = result.batches.find(row => row.worker === committed.worker && row.attempted > 0);
const empty = result.batches.find(row => row.attempted === 0);
const retry = result.batches.at(-1);
const rename = first(serial, 'schema').sql;
const version = report.database.version.split(' ')[0];
const integer = value => new Intl.NumberFormat('en-US').format(value);
const proofFile = 'migration-gate-report.json';
const sha = buffer => createHash('sha256').update(buffer).digest('hex');
const downloadDigest = sha(Buffer.from(JSON.stringify(report, null, 2) + '\n'));

assert(failed && committed && batch && empty && result.early.pending > 0);
assert.equal(result.verdict, 'HOLD');
assert.equal(result.stagedVerdict, 'ALLOW');
await mkdir(scratch, { recursive: true });
await mkdir(media, { recursive: true });

const css = `
  body.film-capture { background:#10242f; color:#f5f1e5; margin:0; width:100vw; min-height:100vh; overflow:hidden; }
  .film-capture #main {margin:0; width:auto;}
  .film-capture #main>.mast,.film-capture .top,.film-capture .footer,.film-capture .skip,.film-capture #notice {display:none !important;}
  .film-capture #review {position:absolute; left:64px; right:64px; top:469px; height:242px; overflow:hidden;}
  .film-capture #review .diagram {margin:0; min-height:0;}
  .film-capture #review .routing {height:184px;}
  .film-capture #review .diagram-foot {display:none;}
  .film-capture #review .inspection {display:none;}
  .film-capture[data-stage-view=evidence] #review .diagram {display:none;}
  .film-capture[data-stage-view=evidence] #review .inspection {display:block; margin:0; max-width:none;color:#13232d;}
  .film-capture[data-stage-view=evidence] #review .raw {display:none;}
  .film-capture[data-stage-view=evidence] #review .inspection button {min-height:38px;}
  .film-capture[data-stage-view=artifact] #review {visibility:hidden;}
  .film-capture .film-edit {position:absolute; inset:44px 64px 110px; pointer-events:none; font-family:system-ui,sans-serif;}
  .film-edit .serial {color:#a7bfca; margin:0 0 8px; font-size:27px; font-weight:650; letter-spacing:.02em;}
  .film-edit h1 {margin:0; color:#f5f1e5; font:610 79px/.99 system-ui,sans-serif; letter-spacing:-.043em;word-spacing:.055em;}
  .film-edit .deck {margin:14px 0 0;color:#c9dce0;font-size:34px;line-height:1.2;}
  .film-edit .rule {height:1px;background:#53727c;margin-block:24px 18px;}
  .film-edit .facts {margin-top:16px;display:grid;grid-template-columns:1fr 1fr;gap:18px;}
  .film-edit .fact {border-left:3px solid #7e9da6;padding:0 0 2px 19px;}
  .film-edit .fact.held {border-color:#efa486;}
  .film-edit .fact.clear {border-color:#d4edb0;}
  .film-edit .fact .label {display:block;color:#bfd1d5;font-weight:650;font-size:43px;line-height:1.14;}
  .film-edit .fact b {display:block;font:650 93px/.98 system-ui,sans-serif;letter-spacing:-.07em;font-variant-numeric:tabular-nums;}
  .film-edit .held b,.film-edit .held-text {color:#f2a587;}
  .film-edit .clear b {color:#d8edb2;}
  .film-edit .fact small {display:block;font-size:27px;line-height:1.18;color:#c9dce0;margin-top:10px;}
  .film-edit .probe-marks {display:flex;gap:6px;margin-top:12px;}
  .film-edit .probe-marks i {width:30px;height:7px;display:block;background:#adc9cc;}
  .film-edit .probe-marks i[data-ok=false] {background:none;border:1px solid #f2a587;}
  .film-edit .query {font:500 39px/1.17 ui-monospace,monospace;margin:22px 0 0;color:#d8e5e6;white-space:pre-line;}
  .film-edit .takeaway {margin:14px 0 0;font-size:28px;color:#c4d7da;}
  .film-edit .name {font:630 81px/1 system-ui,sans-serif;letter-spacing:-.06em;margin:28px 0 18px;color:#d8edb2;}
  .film-edit .digest {font:34px ui-monospace,monospace;color:#c5d7dc;}
  .film-edit .link {font-size:37px;color:#ecf1e5;font-weight:650;margin-top:45px;}
  .film-edit .sr {position:absolute;width:1px;height:1px;overflow:hidden;}
  .film-edit [data-film-reveal] {visibility:hidden;}
  .cover .film-edit [data-film-reveal] {visibility:visible;}
  .film-capture .film-footer {position:absolute;left:64px;right:64px;top:722px;color:#a7bec8;display:flex;justify-content:space-between;gap:10px;font:21px/1.25 ui-monospace,monospace;}
  .film-capture .film-spot {position:fixed;z-index:1000;pointer-events:none;border:3px solid #114d6d;box-shadow:0 0 0 3px #e6f3eb;width:26px;height:26px;border-radius:50%;transform:translate(-50%,-50%);}
  .film-capture .film-start {position:fixed;top:0;left:0;width:10px;height:8px;background:#f000df;z-index:1000;}
  .film-capture.cover .film-edit h1 {font-size:103px;}
  .film-capture.cover .film-edit .fact b {font-size:115px;}
  .film-capture.cover #review {top:520px; height:196px;}
  .film-capture.cover #review .routing {height:154px;}
  .film-capture.cover .film-footer {top:735px;}
`;

const text = value => String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const fact = (label, metric, details = '', status = '', marks = [], waitForCue = false) => `
  <div class="fact ${status}"${waitForCue ? ' data-film-reveal' : ''}><span class="label">${text(label)}</span><b>${text(metric)}</b>
  ${details ? `<small>${text(details)}</small>` : ''}
  ${marks.length ? `<div class="probe-marks">${marks.map(mark => `<i data-ok="${mark.ok}"></i>`).join('')}</div>` : ''}</div>`;
const facts = (...items) => `<div class="facts">${items.join('')}</div>`;
const comparison = facts(
  fact('Direct rename', `${result.directOk}/${result.attempts}`, 'Write probes committed', 'held', all(serial, 'write'), true),
  fact('Staged change', `${result.stagedOk}/${result.attempts}`, 'Write probes committed', 'clear', all(staged, 'write'), true),
);

async function wrap(page, title, deck, markup, source, part = 'diagram', poster = false) {
  await page.evaluate(({ title, deck, markup, source, part, poster, version }) => {
    document.body.classList.add('film-capture');
    document.body.classList.toggle('cover', poster);
    document.body.dataset.stageView = part;
    const section = document.createElement('section');
    section.className = 'film-edit';
    const eyebrow = document.createElement('p');
    eyebrow.className = 'serial';
    eyebrow.textContent = 'Migration Gate';
    const header = document.createElement('h1');
    header.textContent = title;
    const note = document.createElement('p');
    note.className = 'deck';
    note.textContent = deck;
    section.append(eyebrow, header, note);
    section.insertAdjacentHTML('beforeend', markup);
    document.body.append(section);
    const footer = document.createElement('div');
    footer.className = 'film-footer';
    for (const value of [`PostgreSQL ${version} · captured rehearsal`, source]) {
      const label = document.createElement('span');
      label.textContent = value;
      footer.append(label);
    }
    document.body.append(footer);
    if (!poster) {
      const marker = document.createElement('i');
      marker.className = 'film-start';
      document.body.append(marker);
    }
  }, { title, deck, markup, source, part, poster, version });
}

async function focus(page, target, shift = true) {
  const button = page.locator(target);
  const bounds = await button.boundingBox();
  assert(bounds, `Capture button unavailable: ${target}`);
  await page.evaluate(({ x, y, width, height }) => {
    document.querySelector('.film-spot')?.remove();
    const spot = document.createElement('i');
    spot.className = 'film-spot';
    const left = x + width / 2;
    const top = y + height / 2;
    Object.assign(spot.style, { left:`${left}px`, top:`${top}px` });
    document.body.append(spot);
    spot.animate([{ transform:'translate(-76px, 12px) scale(.7)', opacity:0 },
      { transform:'translate(-50%, -50%) scale(1)', opacity:1 }], { duration:360, fill:'both' });
  }, bounds);
  await page.waitForTimeout(420);
  await button.click();
  await page.waitForTimeout(330);
  await page.evaluate(shift => {
    document.querySelector('.film-spot')?.remove();
    if (shift) document.body.dataset.stageView = 'evidence';
  }, shift);
}

async function reveal(page, selector, duration = 390) {
  await page.locator(selector).evaluate((node, duration) => {
    node.removeAttribute('data-film-reveal');
    node.animate([{ opacity:0, transform:'translateY(12px)' }, { opacity:1, transform:'none' }],
      { duration, easing:'ease-out', fill:'both' });
  }, duration);
}

const shots = [
  { name:'01-fork', seconds:5, async play(page) {
    await wrap(page, 'One rename. Six writes.', 'orders.total_cents → amount_cents', comparison, 'Same input · two migration paths');
    await reveal(page, '.facts > :first-child', 280);
    await page.waitForTimeout(330);
    await reveal(page, '.facts > :last-child', 310);
    await focus(page, '#direct [data-stage=writes]', false);
  } },
  { name:'02-direct', seconds:6, async play(page) {
    await wrap(page, 'The old writer lost its column.', 'The direct change committed before these client probes.',
      `<div class="query">${text(rename.replace(' RENAME', '\nRENAME'))}</div>
       <p class="takeaway" data-film-reveal><strong class="held-text">${text(failed.code)}</strong> · Legacy write rejected by PostgreSQL</p>`,
      'Direct rename · recorded write evidence');
    await page.waitForTimeout(790);
    await focus(page, '#direct [data-stage=writes]');
    await reveal(page, '.takeaway');
  } },
  { name:'03-lock', seconds:6, async play(page) {
    await wrap(page, 'Bound the lock wait.', 'The writer blocked ALTER. The queued ALTER blocked the new read.',
      facts(fact('ALTER lock timeout', result.timeout.code, '', 'held'),
        fact('Reader elapsed time', `${Math.round(result.lock.staged.durationMs)} ms`, 'Original writer still open', 'clear', [], true)),
      'Staged change · actual lock chain');
    await page.waitForTimeout(720);
    await focus(page, '#staged [data-stage=lock]');
    await reveal(page, '.facts > :last-child');
  } },
  { name:'04-restart', seconds:8, async play(page) {
    await wrap(page, 'A new process. Same checkpoint.', 'The rehearsal stopped the worker after a committed batch.',
      facts(fact('Rows already committed', integer(committed.committed), `Worker ${committed.previous} stopped`, 'held'),
        fact('Rows after next batch', integer(batch.committed), `New worker ${committed.worker} resumed`, 'clear', [], true)),
      'Backfill · captured OS worker identities');
    await page.waitForTimeout(940);
    await focus(page, '#staged [data-stage=resume]');
    await page.waitForTimeout(630);
    await reveal(page, '.facts > :last-child', 580);
  } },
  { name:'05-hold', seconds:6, async play(page) {
    await page.locator('#staged [data-stage=resume]').click();
    await wrap(page, 'The release stays on HOLD.', `Row ${result.skipped.row} was skipped while locked.`,
      facts(fact('Rows in empty batch', integer(empty.attempted)),
        fact('Still pending at the gate', integer(result.early.pending), 'Interim HOLD', 'held', [], true)),
      `After lock release · ${retry.attempted} row retried`);
    await page.waitForTimeout(830);
    await focus(page, '#staged [data-stage=resume]');
    await reveal(page, '.facts > :last-child');
  } },
  { name:'06-allow', seconds:8, async play(page) {
    await wrap(page, 'Allow the read cutover.', 'The skipped row was recovered. PostgreSQL validated the equality constraint.',
      facts(fact('Rows checked', integer(result.final.total), 'Recorded reconciliation', 'clear'),
        fact('Unequal values', integer(result.final.mismatches), `${result.final.pending} pending · ${result.stagedVerdict}`, 'clear', [], true)),
      'Staged gate · captured final result');
    await page.waitForTimeout(740);
    await focus(page, '#staged [data-stage=decision]');
    await reveal(page, '.facts > :last-child');
    await page.waitForTimeout(2200);
    const downloading = page.waitForEvent('download');
    await focus(page, '#download', false);
    const download = await downloading;
    assert.equal(download.suggestedFilename(), proofFile);
    const destination = resolve(scratch, proofFile);
    await download.saveAs(destination);
    const bytes = await readFile(destination);
    assert.deepEqual(JSON.parse(bytes), report);
    assert.equal(sha(bytes), downloadDigest);
  } },
  { name:'07-artifact', seconds:7, async play(page) {
    await wrap(page, 'Open the recorded rehearsal.', 'The browser export contains the exact inputs and outcomes in this film.',
      `<div class="rule"></div><p class="name" data-film-reveal>${text(proofFile)}</p>
       <p class="digest" data-film-reveal>SHA-256 ${downloadDigest.slice(0, 16)}…</p><p class="link">tyfuser.github.io/migration-gate</p>`,
      'Replay the change · download the report', 'artifact');
    await reveal(page, '.name', 480);
    await page.waitForTimeout(850);
    await reveal(page, '.digest', 450);
  } },
];

const browser = await chromium.launch({
  ...(process.env.PLAYWRIGHT_CHANNEL ? { channel:process.env.PLAYWRIGHT_CHANNEL } : {}),
});

async function open(context) {
  const page = await context.newPage();
  const response = page.waitForResponse(value => new URL(value.url()).pathname.endsWith('/data/postgres-17.json'));
  await page.goto(origin);
  assert.deepEqual(await (await response).json(), report, 'Viewer and source report differ');
  await page.locator('#review').waitFor();
  await page.addStyleTag({ content:css });
  return page;
}

async function record(shot) {
  const context = await browser.newContext({ viewport:size, acceptDownloads:true, recordVideo:{ dir:scratch, size } });
  const page = await open(context);
  const video = page.video();
  let start = Date.now();
  try {
    await shot.play(page);
    await page.waitForTimeout(Math.max(450, shot.seconds * 1000 + 320 - (Date.now() - start)));
  } finally { await context.close(); }
  const name = resolve(scratch, `${shot.name}.webm`);
  await video.saveAs(name);
  console.log(`Captured ${shot.name}`);
}

try {
  const cover = await browser.newContext({ viewport:size, deviceScaleFactor:1 });
  const page = await open(cover);
  await wrap(page,'Before the column changes.','The same six writes, recorded on two PostgreSQL paths.', comparison,
    'Watch the 46-second introduction', 'diagram', true);
  await page.screenshot({ path:resolve(scratch,'poster.png'), animations:'disabled' });
  await cover.close();
  for (let start = 0; start < shots.length; start += 3) {
    await Promise.all(shots.slice(start, start + 3).map(record));
  }
} finally { await browser.close(); }

async function ffmpeg(...args) {
  return run('ffmpeg', ['-hide_banner', '-loglevel','error','-y',...args], { encoding:'buffer', maxBuffer:4 * 1024 * 1024 });
}

for (const shot of shots) {
  const input = resolve(scratch, `${shot.name}.webm`);
  const sample = await ffmpeg('-i', input, '-an', '-vf', 'fps=30,crop=4:4:2:2,scale=1:1,format=rgb24', '-f', 'rawvideo', 'pipe:1');
  let start = 0;
  while (start < sample.stdout.length && !(sample.stdout[start] > 150 && sample.stdout[start + 1] < 80 && sample.stdout[start + 2] > 140)) {
    start += 3;
  }
  assert(start < sample.stdout.length, `Missing first-frame marker for ${shot.name}`);
  const offset = (start / 3 / 30).toFixed(6);
  await ffmpeg('-ss', offset, '-i', input, '-an', '-frames:v', String(shot.seconds * 30),
    '-vf','crop=1408:792:16:9,scale=1920:1080:flags=lanczos,fps=30,setsar=1,tpad=stop_mode=clone:stop_duration=2',
    '-c:v','libx264','-preset','fast','-profile:v','high','-crf','19','-pix_fmt','yuv420p','-threads','5',
    resolve(scratch,`${shot.name}.mp4`));
}

const duration = shots.reduce((sum,shot) => sum + shot.seconds, 0);
const score = `0.057*sin(2*PI*98*t)+0.035*sin(2*PI*146.83*t)*sin(PI*t/4)*sin(PI*t/4)+0.015*sin(2*PI*196*t)*exp(-6*mod(t\\,1.25))`;
await writeFile(resolve(scratch,'concat.txt'), shots.map(shot => `file '${shot.name}.mp4'`).join('\n') + '\n');
await ffmpeg('-f','concat','-safe','0','-i',resolve(scratch,'concat.txt'),
  '-f','lavfi','-i',`aevalsrc=${score}:s=48000:d=${duration}`,
  '-af',`afade=t=in:d=1.4,afade=t=out:st=${duration - 2}:d=2`,
  '-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','96k','-movflags','+faststart',
  '-t',String(duration),resolve(media,'migration-gate.mp4'));
await ffmpeg('-i',resolve(scratch,'poster.png'),'-frames:v','1','-c:v','libwebp','-quality','86',resolve(media,'film-poster.webp'));
console.log(`Assembled ${duration}s film and poster from ${shots.length} captured scenes.`);
