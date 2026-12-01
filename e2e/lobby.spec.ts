import { test, expect } from '@playwright/test';
import { newPeer, createConsultation, enterRoomAsJunior, assertNoPageErrors } from './helpers';

test('junior creates a consultation, sees invite link and enters the room', async ({ browser }) => {
  const j = await newPeer(browser);
  const { roomId, inviteUrl } = await createConsultation(j.page);
  expect(roomId).toMatch(/^CASE-[A-Z0-9]{6}$/);
  expect(inviteUrl).toContain(roomId);
  await enterRoomAsJunior(j.page);
  const url = new URL(j.page.url());
  expect(url.pathname).toBe(`/room/${roomId}`);
  expect(url.search).toBe('');
  expect(url.href).not.toMatch(/junior|senior|Junior|role|name/);
  assertNoPageErrors(j);
  await j.ctx.close();
});

test('role toggle does not reset a pasted room id; invalid id shows inline error', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('radio', { name: /senior specialist/i }).click();
  const room = page.locator('#room');
  await room.fill('CASE-ABC123');
  await page.getByRole('radio', { name: /junior clinician/i }).click();
  await page.getByRole('radio', { name: /senior specialist/i }).click();
  await expect(room).toHaveValue('CASE-ABC123');
  await room.fill('bogus');
  await room.blur();
  await expect(page.getByRole('alert').filter({ hasText: /Room code must look like/ })).toBeVisible();
});

test('room URL without a token shows the friendly no-token screen', async ({ page }) => {
  await page.goto('/room/CASE-ABC123');
  await expect(page.getByRole('heading', { name: /join this consultation first/i })).toBeVisible();
  await page.getByRole('link', { name: /go to the lobby/i }).click();
  await expect(page).toHaveURL(/\/\?room=CASE-ABC123|\/$/);
});
