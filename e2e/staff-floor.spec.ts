import { expect, test } from '@playwright/test';

const ADMIN_EMAIL = 'admin@vinayakamissions.edu';
const ADMIN_PASSWORD = 'VinayakaAdmin2026!';
const STAFF_PASSWORD = 'StaffPass2026!';

test.describe('Institution Staff Floor Command Hub', () => {
  test('Admin governs depts/staff, Junior requests targeted Senior, Staff joins & co-consults cleanly', async ({ browser }) => {
    const suffix = Date.now();
    const staff1Email = `e2e-staff1-${suffix}@vinayakamissions.edu`;
    const staff2Email = `e2e-staff2-${suffix}@vinayakamissions.edu`;
    const deptName = `Pedodontics-${suffix}`;

    const adminCtx = await browser.newContext();
    const juniorCtx = await browser.newContext();
    const staff1Ctx = await browser.newContext();
    const staff2Ctx = await browser.newContext();

    try {
      const adminPage = await adminCtx.newPage();
      await adminPage.goto('/institution/admin');
      await adminPage.locator('#admin-email').fill(ADMIN_EMAIL);
      await adminPage.locator('#admin-password').fill(ADMIN_PASSWORD);
      await adminPage.getByRole('button', { name: /sign in to command center/i }).click();
      await expect(adminPage).toHaveURL(/\/institution\/admin\/dashboard/);

      // Governance: Create department, create 2 Senior Staff accounts, & save Floor Policies
      await adminPage.getByRole('button', { name: /departments & chairs/i }).click();
      await adminPage.getByPlaceholder(/department name/i).fill(deptName);
      await adminPage.getByPlaceholder(/code/i).fill('PEDO');
      await adminPage.getByRole('button', { name: /add department/i }).click();
      await expect(adminPage.getByText(deptName)).toBeVisible();

      await adminPage.getByRole('button', { name: /senior staff & mapping/i }).click();
      await adminPage.getByPlaceholder(/full name/i).fill('Dr. E2E One');
      await adminPage.getByPlaceholder(/^email$/i).fill(staff1Email);
      await adminPage.getByPlaceholder(/password \(min 10 chars\)/i).fill(STAFF_PASSWORD);
      await adminPage.getByRole('button', { name: /create staff account/i }).click();
      await expect(adminPage.getByText(staff1Email)).toBeVisible();

      await adminPage.getByPlaceholder(/full name/i).fill('Dr. E2E Two');
      await adminPage.getByPlaceholder(/^email$/i).fill(staff2Email);
      await adminPage.getByPlaceholder(/password \(min 10 chars\)/i).fill(STAFF_PASSWORD);
      await adminPage.getByRole('button', { name: /create staff account/i }).click();
      await expect(adminPage.getByText(staff2Email)).toBeVisible();

      await adminPage.getByRole('button', { name: /floor policies/i }).click();
      await adminPage.getByRole('button', { name: /save floor policies/i }).click();

      // Switch back to Live CCTV Wall
      await adminPage.getByRole('button', { name: /live cctv wall/i }).click();

      // Staff 1 opens Floor Command
      const staff1Page = await staff1Ctx.newPage();
      await staff1Page.goto('/institution/staff');
      await staff1Page.locator('#email').fill(staff1Email);
      await staff1Page.locator('#password').fill(STAFF_PASSWORD);
      await staff1Page.getByRole('button', { name: /open floor command/i }).click();
      await expect(staff1Page).toHaveURL(/\/institution\/staff\/dashboard/);

      // Junior starts a clinical chair via /institution (1-click straight into room)
      const juniorPage = await juniorCtx.newPage();
      await juniorPage.goto('/institution');
      await juniorPage.getByPlaceholder(/e\.g\. chair 4/i).fill('Chair 4');
      await juniorPage.getByLabel(/your name/i).fill('Dr. Student E2E');
      await juniorPage.getByRole('button', { name: /start clinical chair/i }).click();
      await expect(juniorPage).toHaveURL(/\/room\/CASE-[A-Z0-9]{6}/);

      // Junior triggers Request Senior targeting Staff 1
      await juniorPage.getByRole('button', { name: /request senior/i }).click();
      await juniorPage.getByRole('button', { name: /prep margin/i }).click();
      const targetSelect = juniorPage.locator('#target-staff');
      if (await targetSelect.isVisible()) {
        const opt = targetSelect.locator('option', { hasText: /Dr\. E2E One/i });
        if ((await opt.count()) > 0) {
          const val = await opt.first().getAttribute('value');
          if (val) await targetSelect.selectOption(val);
        }
      }
      await juniorPage.getByRole('button', { name: /send request/i }).click();
      await expect(juniorPage.getByText(/Prep Margin/i)).toBeVisible();

      // Staff 1 sees pinned chair and clicks Join Chair
      await expect(staff1Page.getByText('Chair 4', { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(staff1Page.getByText('Prep Margin', { exact: true })).toBeVisible();
      await staff1Page.getByRole('button', { name: /join chair/i }).first().click();
      await expect(staff1Page).toHaveURL(/\/room\/CASE-[A-Z0-9]{6}/);
      await expect(staff1Page.getByRole('button', { name: /← floor grid/i })).toBeVisible();

      // Staff 2 opens Floor Command and proposes Co-Consult on occupied Chair 4
      const staff2Page = await staff2Ctx.newPage();
      await staff2Page.goto('/institution/staff');
      await staff2Page.locator('#email').fill(staff2Email);
      await staff2Page.locator('#password').fill(STAFF_PASSWORD);
      await staff2Page.getByRole('button', { name: /open floor command/i }).click();
      await expect(staff2Page).toHaveURL(/\/institution\/staff\/dashboard/);

      await expect(staff2Page.getByText('Chair 4', { exact: true })).toBeVisible({ timeout: 10_000 });
      await staff2Page.getByRole('button', { name: /consult/i }).first().click();
      await staff2Page.getByRole('button', { name: /request co-consult/i }).click();

      // Staff 1 accepts Co-Consult
      await expect(staff1Page.getByRole('button', { name: /co-consult together/i })).toBeVisible({ timeout: 10_000 });
      await staff1Page.getByRole('button', { name: /co-consult together/i }).click();
      await expect(staff2Page).toHaveURL(/\/room\/CASE-[A-Z0-9]{6}/, { timeout: 10_000 });

      // Admin CCTV sees the chair silently; Junior has zero Admin badge/toast
      await expect(adminPage.getByText('Dr. Student E2E')).toBeVisible({ timeout: 10_000 });
      await expect(juniorPage.getByText(/Vinayaka Admin|Admin joined|Monitored/i)).toHaveCount(0);
    } finally {
      await adminCtx.close();
      await juniorCtx.close();
      await staff1Ctx.close();
      await staff2Ctx.close();
    }
  });
});
