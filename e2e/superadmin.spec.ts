import { test, expect } from '@playwright/test';
import { newPeer, assertNoPageErrors } from './helpers';

test('Superadmin console: create institution & admin, verify /institution + /institution/admin, and revoke access', async ({ browser }) => {
  const sa = await newPeer(browser);
  await sa.page.goto('/superadmin');
  await sa.page.locator('#sa-email').fill('superadmin@teledentistry.local');
  await sa.page.locator('#sa-password').fill('SuperAdmin2026!');
  await sa.page.getByRole('button', { name: /sign in to superadmin/i }).click();

  await expect(sa.page).toHaveURL(/\/superadmin\/dashboard/);
  await sa.page.getByRole('button', { name: /institutions & admins/i }).click();

  // Create Saveetha Dental College
  await sa.page.getByRole('button', { name: /add institution/i }).click();
  await sa.page.locator('#new-inst-name').fill('Saveetha Dental College');
  await sa.page.locator('#new-inst-slug').fill('saveetha-dental');
  await sa.page.locator('#new-inst-depts').fill('Prosthodontics, Endodontics');
  await sa.page.getByRole('button', { name: /create institution/i }).click();

  await expect(sa.page.getByRole('button', { name: /saveetha dental college/i })).toBeVisible({ timeout: 10_000 });

  // Open detail sheet and add an admin account
  await sa.page.getByRole('button', { name: /saveetha dental college/i }).click();
  await sa.page.getByRole('button', { name: /admin accounts/i }).click();
  await sa.page.getByPlaceholder(/full name/i).fill('Dr. Saveetha Dean');
  await sa.page.getByPlaceholder(/email/i).fill('dean@saveetha.edu');
  await sa.page.getByPlaceholder(/password \(min 10 chars\)/i).fill('SaveethaDean2026!');
  await sa.page.getByRole('button', { name: /create admin/i }).click();
  await expect(sa.page.getByText('dean@saveetha.edu', { exact: true })).toBeVisible({ timeout: 10_000 });

  // Close modal
  await sa.page.getByRole('button', { name: /close detail/i }).click();

  // Verify /institution dropdown dynamically shows Saveetha Dental College alongside Vinayaka Missions
  const instLobby = await newPeer(browser);
  await instLobby.page.goto('/institution');
  await expect(instLobby.page.locator('#institution option[value="saveetha-dental"]')).toHaveCount(1, { timeout: 10_000 });
  await expect(instLobby.page.locator('#institution option[value="vinayaka-missions"]')).toHaveCount(1);

  // Verify / Normal Mode remains 100% untouched
  await instLobby.page.goto('/');
  await expect(instLobby.page.locator('#institution')).toHaveCount(0);

  // Log in at /institution/admin with newly created Saveetha Dental College admin credentials
  const instAdmin = await newPeer(browser);
  await instAdmin.page.goto('/institution/admin');
  await instAdmin.page.locator('#admin-institution').selectOption('saveetha-dental');
  await instAdmin.page.locator('#admin-email').fill('dean@saveetha.edu');
  await instAdmin.page.locator('#admin-password').fill('SaveethaDean2026!');
  await instAdmin.page.getByRole('button', { name: /sign in to command center/i }).click();
  await expect(instAdmin.page).toHaveURL(/\/institution\/admin\/dashboard/);
  await expect(instAdmin.page.getByText(/saveetha dental college/i).first()).toBeVisible();

  // Return to /superadmin -> suspend Saveetha Dental College -> confirm immediate revocation
  await sa.page.getByRole('button', { name: /saveetha dental college/i }).click();
  await sa.page.getByRole('button', { name: /suspend institution/i }).click();
  await expect(sa.page.getByText('Institution is Suspended')).toBeVisible({ timeout: 10_000 });
  await sa.page.getByRole('button', { name: /close detail/i }).click();

  // Audit log tab records creation & suspension
  await sa.page.getByRole('button', { name: /audit logs/i }).click();
  await expect(sa.page.getByText('institution_created')).toBeVisible();
  await expect(sa.page.getByText('institution_suspended')).toBeVisible();

  // Suspended admin can no longer fetch /api/institution/me
  const meStatus = await instAdmin.page.evaluate(async () => {
    const r = await fetch('/api/institution/me', { credentials: 'same-origin' });
    return r.status;
  });
  expect(meStatus).toBe(401);

  assertNoPageErrors(sa, instLobby, instAdmin);
  await Promise.all([sa.ctx.close(), instLobby.ctx.close(), instAdmin.ctx.close()]);
});
