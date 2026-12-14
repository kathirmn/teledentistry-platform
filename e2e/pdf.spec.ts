import { test, expect } from '@playwright/test';
import { startSession, expectPlayingVideo, assertNoPageErrors } from './helpers';
import * as fs from 'node:fs';

test('case summary PDF export after a snapshot', async ({ browser }) => {
  const { junior, senior } = await startSession(browser);
  await expectPlayingVideo(junior.page, '[data-feed="webcam"] video');
  await expect(senior.page.getByRole('list', { name: /connection status/i }).first()).toContainText(/Live/, { timeout: 45_000 });

  await junior.page.locator('body').click({ position: { x: 5, y: 400 } });
  await junior.page.keyboard.press('Space');
  await junior.page.getByRole('button', { name: /save to case gallery/i }).click();
  await expect(junior.page.getByText(/Snapshot #1 saved/)).toBeVisible({ timeout: 20_000 });
  const close = junior.page.getByRole('button', { name: 'Close studio' });
  await close.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
  if (await close.isVisible().catch(() => false)) await close.click();

  await junior.page.getByRole('button', { name: /case files/i }).first().click();
  const downloadP = junior.page.waitForEvent('download', { timeout: 30_000 });
  await junior.page.getByRole('button', { name: /export case summary pdf/i }).click();
  const dl = await downloadP;
  const buf = fs.readFileSync((await dl.path())!);
  expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  expect(buf.length).toBeGreaterThan(5 * 1024);
  expect(dl.suggestedFilename()).toMatch(/\.pdf$/);
  assertNoPageErrors(junior, senior);
  await Promise.all([junior.ctx.close(), senior.ctx.close()]);
});
