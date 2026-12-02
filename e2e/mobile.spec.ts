import { test, expect } from '@playwright/test';
import { newPeer, createConsultation, enterRoomAsJunior, expectPlayingVideo, assertNoPageErrors } from './helpers';

test('mobile companion pairs, streams to the junior, and is unpaired on revoke', async ({ browser }) => {
  const junior = await newPeer(browser);
  await createConsultation(junior.page);
  await enterRoomAsJunior(junior.page);

  await junior.page.getByRole('button', { name: /mobile qr/i }).first().click();
  const modal = junior.page.getByRole('dialog', { name: /connect mobile companion camera/i });
  await expect(modal).toBeVisible();
  const link = modal.getByLabel('Pairing link');
  await expect(link).toHaveValue(/pt=/, { timeout: 15_000 });
  const pairingUrl = await link.inputValue();
  expect(pairingUrl).toMatch(/\/room\/CASE-[A-Z0-9]{6}\/mobile/);

  const phone = await newPeer(browser, { mobile: true });
  await phone.page.goto(pairingUrl);

  // junior sees the phone feed playing and the modal reports the phone as connected
  await expect(modal.getByText(/phone connected/i)).toBeVisible({ timeout: 45_000 });
  await expectPlayingVideo(junior.page, '[data-feed="mobile"] video');

  // the pairing token must be stripped from the phone's URL bar after redeem
  await expect.poll(() => new URL(phone.page.url()).search).not.toContain('pt=');

  // revoke
  await modal.getByRole('button', { name: /revoke \/ unpair mobile/i }).click();
  await expect(phone.page.getByText(/unpaired this phone|revoked|no longer paired/i).first()).toBeVisible({ timeout: 20_000 });
  await expect(junior.page.locator('[data-feed="mobile"] video:visible')).toHaveCount(0, { timeout: 15_000 });

  assertNoPageErrors(junior, phone);
  await Promise.all([junior.ctx.close(), phone.ctx.close()]);
});
