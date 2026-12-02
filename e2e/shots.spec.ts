import { test, expect } from '@playwright/test';
import { startSession, expectPlayingVideo, newPeer } from './helpers';

const DIR = process.env.E2E_SHOTS_DIR;
test.skip(!DIR, 'screenshots only when E2E_SHOTS_DIR is set');

test('capture review screenshots', async ({ browser }) => {
  const lobby = await newPeer(browser);
  await lobby.page.goto('/');
  await lobby.page.screenshot({ path: `${DIR}/1-lobby.png` });
  await lobby.ctx.close();

  const { junior, senior } = await startSession(browser);
  await expectPlayingVideo(junior.page, '[data-feed="senior-cam"] video');
  await junior.page.waitForTimeout(2500);
  await junior.page.screenshot({ path: `${DIR}/2-junior-room.png` });
  await senior.page.screenshot({ path: `${DIR}/2b-senior-room.png` });

  await junior.page.locator('body').click({ position: { x: 5, y: 400 } });
  await junior.page.keyboard.press('Space');
  await expect(junior.page.getByText(/Snapshot #1 saved/)).toBeVisible({ timeout: 20_000 });
  await junior.page.screenshot({ path: `${DIR}/3-studio.png` });
  await junior.page.getByRole('button', { name: 'Close studio' }).click();
  await junior.page.getByRole('button', { name: /case files/i }).first().click();
  await junior.page.waitForTimeout(500);
  await junior.page.screenshot({ path: `${DIR}/4-case-drawer.png` });
  await junior.page.getByRole('button', { name: /close case gallery/i }).click();

  await junior.page.getByRole('button', { name: 'Settings', exact: true }).click();
  await junior.page.waitForTimeout(500);
  await junior.page.screenshot({ path: `${DIR}/5-settings.png` });
  await junior.page.getByRole('button', { name: /close settings/i }).click();

  await junior.page.getByRole('button', { name: /mobile qr/i }).first().click();
  await expect(junior.page.getByLabel('Pairing link')).toHaveValue(/pt=/);
  const url = await junior.page.getByLabel('Pairing link').inputValue();
  await junior.page.screenshot({ path: `${DIR}/6-pairing-modal.png` });
  const phone = await newPeer(browser, { mobile: true });
  await phone.page.goto(url);
  await expectPlayingVideo(junior.page, '[data-feed="mobile"] video');
  await phone.page.waitForTimeout(1500);
  await phone.page.screenshot({ path: `${DIR}/7-mobile.png` });
  await junior.page.getByRole('button', { name: /close mobile pairing/i }).click();

  await junior.page.getByRole('button', { name: /^record/i }).first().click();
  const dlg = junior.page.getByRole('dialog', { name: /local recording/i });
  await dlg.getByRole('button', { name: /start recording/i }).click();
  await junior.page.screenshot({ path: `${DIR}/8-consent.png` });
  await dlg.getByRole('button', { name: /confirm patient consent/i }).click();
  await junior.page.waitForTimeout(1500);
  await junior.page.screenshot({ path: `${DIR}/9-recording-panel.png` });
  await junior.page.getByRole('button', { name: /close recording panel/i }).click();
  await junior.page.screenshot({ path: `${DIR}/10-recording-hud.png` });
  await senior.page.screenshot({ path: `${DIR}/10b-senior-sees-rec.png` });
});
