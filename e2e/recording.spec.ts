import { test, expect } from '@playwright/test';
import { startSession, assertNoPageErrors } from './helpers';
import * as fs from 'node:fs';

test('local recording (OPFS path) saves a valid WebM; senior sees the REC HUD', async ({ browser }) => {
  const { junior, senior } = await startSession(browser);
  // Force the OPFS sink (no File System Access picker) before any app script runs.
  await junior.page.addInitScript(() => {
    (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined;
  });
  await junior.page.reload();
  await expect(junior.page.getByRole('button', { name: /end consultation/i })).toBeVisible({ timeout: 30_000 });
  await expect(senior.page.getByRole('list', { name: /connection status/i }).first()).toContainText(/Live/, { timeout: 45_000 });

  await junior.page.getByRole('button', { name: /^record/i }).first().click();
  const dlg = junior.page.getByRole('dialog', { name: /local recording/i });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: /start recording/i }).click();
  await dlg.getByRole('button', { name: /confirm patient consent/i }).click();
  await expect(dlg.getByText('Recording', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(dlg.getByText(/Browser storage \(OPFS\)/)).toBeVisible();

  // senior sees the REC HUD
  await expect(senior.page.getByText(/Recording locally on .* device/)).toBeVisible({ timeout: 15_000 });

  await junior.page.waitForTimeout(2500);
  await dlg.getByRole('button', { name: /^pause/i }).click();
  await expect(dlg.getByText('Paused', { exact: true })).toBeVisible();
  await dlg.getByRole('button', { name: /^resume/i }).click();
  await expect(dlg.getByText('Recording', { exact: true })).toBeVisible();
  await junior.page.waitForTimeout(2500);

  const downloadP = junior.page.waitForEvent('download', { timeout: 30_000 });
  await dlg.getByRole('button', { name: /stop & save/i }).click();
  const download = await downloadP;
  const path = await download.path();
  const buf = fs.readFileSync(path);
  expect(buf.length).toBeGreaterThan(10 * 1024);
  const isWebm = buf.subarray(0, 4).toString('hex') === '1a45dfa3';
  const isMp4 = buf.subarray(4, 8).toString('ascii') === 'ftyp';
  expect(isWebm || isMp4, `unexpected container, header=${buf.subarray(0, 8).toString('hex')}`).toBe(true);
  expect(download.suggestedFilename()).toMatch(/\.(webm|mp4)$/);

  await expect(senior.page.getByText(/Recording locally on .* device/)).toHaveCount(0, { timeout: 15_000 });
  assertNoPageErrors(junior, senior);
  await Promise.all([junior.ctx.close(), senior.ctx.close()]);
});
