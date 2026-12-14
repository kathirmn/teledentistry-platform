import { test, expect } from '@playwright/test';
import {
  assertNoPageErrors,
  createConsultation,
  enterRoomAsJunior,
  expectPlayingVideo,
  joinAsSenior,
  newPeer,
} from './helpers';

test('Institution Mode + Silent Read-Only CCTV Command Wall & Inspector', async ({ browser }) => {
  // 1. Create a normal room on `/` to verify strict multi-tenant isolation
  const normalPeer = await newPeer(browser);
  const { roomId: normalRoomId } = await createConsultation(normalPeer.page, 'Dr. Normal');
  await enterRoomAsJunior(normalPeer.page);

  // 2. Create an institutional room on `/institution` (1-click straight into room)
  const junior = await newPeer(browser);
  await junior.ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await junior.page.goto('/institution');
  await expect(junior.page.locator('#institution')).toHaveValue('vinayaka-missions');
  await junior.page.locator('#chair-label').fill('Chair 2');
  await junior.page.getByLabel(/your name/i).fill('Dr. Priya (Inst)');
  await junior.page.getByRole('button', { name: /start clinical chair/i }).click();

  await expect(junior.page).toHaveURL(/\/room\/CASE-[A-Z0-9]{6}/);
  const instRoomId = junior.page.url().match(/CASE-[A-Z0-9]{6}/)![0];
  await junior.page.getByRole('button', { name: /copy specialist invite link/i }).click();
  await expect(junior.page.getByText('Invite link copied')).toBeVisible({ timeout: 5000 });
  const inviteUrl = await junior.page.evaluate(() => navigator.clipboard.readText());

  // 3. Senior Specialist joins via invite link with zero monitored indicator
  const senior = await newPeer(browser);
  await joinAsSenior(senior.page, inviteUrl, 'Dr. Rao (Senior)');
  await expectPlayingVideo(junior.page);
  await expectPlayingVideo(senior.page);

  // 4. Admin logs in at `/institution/admin` and sees only the institutional room on the Command Wall
  const admin = await newPeer(browser);
  await admin.page.goto('/institution/admin');
  await admin.page.locator('#admin-email').fill('admin@vinayakamissions.edu');
  await admin.page.locator('#admin-password').fill('VinayakaAdmin2026!');
  await admin.page.getByRole('button', { name: /sign in to command center/i }).click();

  await expect(admin.page).toHaveURL(/\/institution\/admin\/dashboard/);
  await expect(admin.page.getByText(instRoomId)).toBeVisible({ timeout: 15_000 });
  await expect(admin.page.getByText('Endodontics · Chair 2')).toBeVisible();
  await expect(admin.page.getByText(normalRoomId)).toHaveCount(0);

  // 5. Admin clicks into Tier B Silent Read-Only Inspector
  await admin.page.getByText(instRoomId).click();
  await expect(admin.page).toHaveURL(new RegExp(`/institution/admin/room/${instRoomId}`));
  await expect(admin.page.getByText('Read-Only Monitor')).toBeVisible({ timeout: 15_000 });

  // Live video plays in observer inspector
  await expectPlayingVideo(admin.page);

  // Audio defaults to muted, toggles cleanly
  const listenBtn = admin.page.getByRole('button', { name: /audio \(muted/i });
  await expect(listenBtn).toBeVisible();
  await listenBtn.click();
  await expect(admin.page.getByRole('button', { name: /audio live \(mute\)/i })).toBeVisible();

  // Zero clinician mutation controls rendered
  await expect(admin.page.getByRole('button', { name: /end consultation/i })).toHaveCount(0);
  await expect(admin.page.getByRole('button', { name: /clear case/i })).toHaveCount(0);
  await expect(admin.page.getByPlaceholder(/write a clinical note/i)).toHaveCount(0);

  // Live Chat & Case Notes sync read-only from Junior to Admin
  await junior.page.getByRole('button', { name: /chat/i }).click();
  await junior.page.getByPlaceholder(/write a clinical note/i).fill('MB2 canal located on tooth 16');
  await junior.page.getByRole('button', { name: /send message/i }).click();

  await admin.page.getByRole('button', { name: /chat/i }).click();
  await expect(admin.page.getByText('MB2 canal located on tooth 16')).toBeVisible({ timeout: 10_000 });

  await junior.page.getByRole('button', { name: /case files/i }).click();
  await junior.page.getByRole('tab', { name: /notes/i }).click();
  await junior.page.locator('#case-chiefComplaint').fill('Acute irreversible pulpitis #16');

  await admin.page.getByRole('button', { name: /^case/i }).first().click();
  await admin.page.getByRole('tab', { name: /notes/i }).click();
  await expect(admin.page.locator('#case-chiefComplaint')).toHaveValue('Acute irreversible pulpitis #16', { timeout: 10_000 });
  await expect(admin.page.locator('#case-chiefComplaint')).toHaveAttribute('readonly', '');

  // ZERO toast, badge, or monitored indicator on Junior or Senior screens
  await expect(junior.page.getByText(/admin|monitor|supervisor|observ/i)).toHaveCount(0);
  await expect(senior.page.getByText(/admin|monitor|supervisor|observ/i)).toHaveCount(0);

  assertNoPageErrors(normalPeer, junior, senior, admin);
  await Promise.all([normalPeer.ctx.close(), junior.ctx.close(), senior.ctx.close(), admin.ctx.close()]);
});
