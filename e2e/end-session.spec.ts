import { test, expect } from '@playwright/test';
import { startSession, assertNoPageErrors } from './helpers';

test('junior ends the consultation for everyone; tokens stop working', async ({ browser }) => {
  const { junior, senior } = await startSession(browser);
  await expect(senior.page.getByRole('list', { name: /connection status/i }).first()).toContainText(/Live/, { timeout: 45_000 });

  const roomUrl = senior.page.url();
  await junior.page.getByRole('button', { name: 'End consultation' }).first().click();
  await junior.page.getByRole('button', { name: /confirm end consultation/i }).click();

  await expect(junior.page).toHaveURL(/\/$|\/\?/, { timeout: 20_000 });
  await expect(senior.page.getByText(/This consultation has ended/i)).toBeVisible({ timeout: 20_000 });

  // The senior's stored token is now rejected on reload.
  await senior.page.goto(roomUrl);
  await expect(senior.page.getByRole('heading', { name: /consultation has ended|access pass is not valid/i })).toBeVisible({ timeout: 20_000 });

  assertNoPageErrors(junior, senior);
  await Promise.all([junior.ctx.close(), senior.ctx.close()]);
});
