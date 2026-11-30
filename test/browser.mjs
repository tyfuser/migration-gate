import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { preview } from 'vite';

const mount = '/migration-gate/';
const sampleBytes = await readFile(new URL('../public/data/postgres-17.json', import.meta.url));
const sample = JSON.parse(sampleBytes);
let server;
let browser;
let address;

before(async () => {
  server = await preview({ base: mount, preview: { host: '127.0.0.1', port: 0, strictPort: true } });
  address = new URL(mount, `http://127.0.0.1:${server.httpServer.address().port}`);
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    await server?.close();
  }
});

async function openPage(context, options) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(10000);
  context.after(() => page.close());
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin !== address.origin) errors.push(`Unexpected request to ${url.href}`);
  });
  return { page, errors };
}

const recorded = (path, eventId) => sample.paths[path].find((event) => event.id === eventId);

test('desktop review preserves evidence through imports, downloads and deep links', async (context) => {
  const { page, errors } = await openPage(context, { viewport: { width: 1440, height: 900 } });
  await page.goto(address.href);
  await page.locator('#review').waitFor();
  const measure = page.locator('#measure');
  const chapters = [
    ['Direct Lock chain', `${Math.round(recorded('direct', 'reader-finished').durationMs)} ms`],
    ['Direct Write probes', '3 / 6'],
    ['Direct final verdict HOLD', 'HOLD'],
    ['Staged Bounded DDL', `${Math.round(recorded('staged', 'reader-finished').durationMs)} ms`],
    ['Staged Write probes', '6 / 6'],
    ['Staged Backfill', '1 pending'],
    ['Staged final verdict ALLOW', 'ALLOW'],
  ];
  for (const [label, value] of chapters) {
    const button = page.getByRole('button', { name: label, exact: true });
    await button.focus();
    await button.press('Enter');
    assert.equal(await button.getAttribute('aria-pressed'), 'true', label);
    assert.ok(await button.evaluate((element) => element === document.activeElement), label);
    assert.equal(await measure.textContent(), value, label);
  }

  await page.getByText('Raw PostgreSQL evidence', { exact: true }).click();
  const raw = JSON.parse(await page.locator('#raw').textContent());
  assert.deepEqual(raw.find((event) => event.id === 'rollback-read'), recorded('staged', 'rollback-read'));
  assert.ok(raw.some((event) => event.id === 'gate' && event.result === 'ALLOW' && event.enforced));
  const contradictory = structuredClone(sample);
  contradictory.paths.staged.findLast((event) => event.id === 'gate').total = 1;
  const file = page.locator('#file');
  await file.setInputFiles({ name: 'contradictory.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(contradictory)) });
  await page.locator('#notice').waitFor();
  assert.match(await page.locator('#notice').textContent(), /row counts/i);
  assert.equal(await measure.textContent(), 'ALLOW');
  assert.equal(await page.getByRole('button', { name: 'Staged final verdict ALLOW' }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(JSON.parse(await page.locator('#raw').textContent()), raw);

  await file.setInputFiles({ name: 'rehearsal.json', mimeType: 'application/json', buffer: sampleBytes });
  await page.locator('#notice').waitFor({ state: 'hidden' });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Report JSON' }).click();
  const downloaded = await download;
  assert.deepEqual(await readFile(await downloaded.path()), sampleBytes);

  await page.goto(new URL('#path=staged&step=decision', address).href);
  await page.reload();
  await page.locator('#review').waitFor();
  assert.equal(await measure.textContent(), 'ALLOW');
  assert.deepEqual(errors, []);
});

test('320px and 390px touch layouts expose backfill evidence without horizontal overflow', async (context) => {
  for (const width of [320, 390]) {
    const { page, errors } = await openPage(context, { viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
    await page.goto(address.href);
    await page.locator('#review').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.getByRole('button', { name: 'Staged Backfill' }).tap();
    assert.equal(await page.locator('#measure').textContent(), '1 pending');
    await page.getByRole('button', { name: 'Next recorded step' }).tap();
    assert.equal(await page.locator('#measure').textContent(), 'ALLOW');
    await page.getByText('Raw PostgreSQL evidence', { exact: true }).tap();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.deepEqual(errors, []);
  }
});

test('the introduction plays, seeks and loads both timed caption tracks', async (context) => {
  const { page, errors } = await openPage(context, { viewport: { width: 1280, height: 800 } });
  await page.goto(address.href);
  await page.getByRole('link', { name: 'Introduction film' }).click();
  await page.waitForURL(new URL('film.html', address).href);
  const video = page.locator('video[aria-label="Migration Gate introduction"]');
  await page.waitForFunction(() => document.querySelector('video').readyState >= 1, null, { timeout: 10000 });
  const media = await video.evaluate((element) => ({
    duration: element.duration,
    dimensions: [element.videoWidth, element.videoHeight],
    controls: element.controls,
    paused: element.paused,
  }));
  assert.ok(Number.isFinite(media.duration) && media.duration > 5);
  assert.deepEqual(media.dimensions, [1920, 1080]);
  assert.ok(media.controls && media.paused);

  await video.evaluate((element) => element.play());
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0.2, null, { timeout: 10000 });
  await video.evaluate((element) => {
    element.pause();
    for (const track of element.textTracks) track.mode = 'hidden';
  });
  await page.waitForFunction(() => [...document.querySelector('video').textTracks].every((track) => track.cues?.length), null, { timeout: 10000 });
  const captions = await video.evaluate((element) => [...element.textTracks].map((track) => ({
    language: track.language,
    start: track.cues[0].startTime,
    end: track.cues[track.cues.length - 1].endTime,
  })));
  assert.deepEqual(captions.map((track) => track.language), ['en', 'zh']);
  assert.ok(captions.every(({ start, end }) => start === 0 && Math.abs(end - media.duration) < 0.15));

  const target = media.duration * 0.6;
  const sought = await video.evaluate((element, time) => new Promise((resolve) => {
    element.addEventListener('seeked', () => resolve(element.currentTime), { once: true });
    element.currentTime = time;
  }), target);
  assert.ok(Math.abs(sought - target) < 0.1);
  const range = await page.request.get(new URL('media/migration-gate.mp4', address).href, { headers: { Range: 'bytes=0-1023' } });
  assert.equal(range.status(), 206);
  assert.match(range.headers()['content-range'], /^bytes 0-1023\/\d+$/);
  assert.equal((await range.body()).length, 1024);

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download exact report' }).click();
  const downloaded = await download;
  assert.deepEqual(await readFile(await downloaded.path()), sampleBytes);
  await page.setViewportSize({width:320,height:740});
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),320);
  await page.getByRole('link', { name: 'Live demo', exact: true }).click();
  await page.waitForURL(address.href);
  await page.locator('#review').waitFor();
  assert.deepEqual(errors, []);
});
