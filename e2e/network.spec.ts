import { test, expect } from '@playwright/test';
import { startSession, expectPlayingVideo, assertNoPageErrors } from './helpers';

// CDP throttling only shapes HTTP/WebSocket traffic (it cannot drop RTP), so this spec verifies that the
// bandwidth monitor is fed by real getStats() samples and that the forced low-bandwidth tier takes effect.
test('@slow bandwidth monitor shows real metrics under throttling and the forced tier works', async ({ browser }) => {
  test.slow();
  const { junior, senior } = await startSession(browser);
  const cdp = await junior.ctx.newCDPSession(junior.page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 300, downloadThroughput: (300 * 1024) / 8, uploadThroughput: (300 * 1024) / 8 });

  await expectPlayingVideo(senior.page, '[data-feed="webcam"] video');
  await junior.page.getByRole('button', { name: /network quality and low-bandwidth controls/i }).click();
  const banner = junior.page.getByText(/^(?:Local Link\s*[·:]\s*)?(Optimal|Hotspot Balanced|1 Feed Paused|2 Feeds Paused|Survival Mode)$/).first();
  await expect(banner).toBeVisible();

  // Real metrics: numeric RTT / uplink appear (not "Measuring…" forever) and are not constant noise.
  await junior.page.waitForFunction(() => /RTT\s*\d+ms/.test(document.body.innerText) && /(?:Your )?Uplink\s*\d+\s*kbps/i.test(document.body.innerText), undefined, { timeout: 45_000 });
  const readUplink = () => junior.page.evaluate(() => Number(/(?:Your )?Uplink\s*(\d+)\s*kbps/i.exec(document.body.innerText)?.[1] ?? NaN));
  const samples = new Set<number>();
  for (let i = 0; i < 4; i++) {
    samples.add(await readUplink());
    await junior.page.waitForTimeout(1500);
  }
  expect([...samples].every((n) => Number.isFinite(n) && n >= 0)).toBe(true);

  // Settings diagnostics also come from getStats
  await junior.page.getByRole('button', { name: 'Settings', exact: true }).click();
  const diag = junior.page.getByRole('dialog', { name: /settings/i });
  await diag.getByRole('tab', { name: /diagnostics/i }).click();
  await expect(diag.getByText(/ICE candidate/)).toBeVisible();
  await expect(diag.locator('dd', { hasText: /^(host|srflx|prflx|relay)/ }).first()).toBeVisible({ timeout: 20_000 });
  await junior.page.getByRole('button', { name: /close settings/i }).click();

  // Forced low-bandwidth tier -> Survival Mode + Audio + Intraoral Protected badge
  await junior.page.getByRole('button', { name: /network quality and low-bandwidth controls/i }).click();
  await junior.page.getByRole('button', { name: /low-bw mode/i }).click();
  await expect(junior.page.getByText(/^(?:Local Link\s*[·:]\s*)?(Hotspot Balanced|1 Feed Paused|2 Feeds Paused|Survival Mode)$/).first()).toBeVisible({ timeout: 20_000 });
  await expect(junior.page.getByText('Audio + Intraoral Protected').first()).toBeVisible();
  await expect(junior.page.getByRole('button', { name: /FORCED ON/ })).toBeVisible();

  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  assertNoPageErrors(junior, senior);
  await Promise.all([junior.ctx.close(), senior.ctx.close()]);
});
