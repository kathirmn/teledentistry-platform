import { expect, test } from '@playwright/test';
import {
  assertNoPageErrors,
  createConsultation,
  enterRoomAsJunior,
  newPeer,
  waitInRoom,
} from './helpers';

test.describe('Audit v3 Release Regression Suite', () => {
  test('P0-01: preserves all 4 prejoin mic/cam opt-out combinations across room entry and receiver', async ({ browser }) => {
    const combos = [
      { micOff: true, camOff: true },
      { micOff: true, camOff: false },
      { micOff: false, camOff: true },
      { micOff: false, camOff: false },
    ] as const;

    for (const c of combos) {
      const junior = await newPeer(browser);
      const senior = await newPeer(browser);
      try {
        await junior.page.goto('/');
        await expect(junior.page.getByText(/all systems ready/i)).toBeVisible({ timeout: 10_000 });
        if (c.micOff) {
          await junior.page.getByRole('button', { name: /mute microphone/i }).click();
          await expect(junior.page.getByRole('button', { name: /unmute microphone/i })).toBeVisible();
        }
        if (c.camOff) {
          await junior.page.getByRole('button', { name: /turn camera off/i }).click();
          await expect(junior.page.getByRole('button', { name: /turn camera on/i })).toBeVisible();
        }

        await junior.page.getByLabel(/your name/i).fill('Dr. Junior P0');
        await junior.page.getByRole('button', { name: /start consultation/i }).click();
        const inviteUrl = await junior.page.locator('#invite-link').inputValue();
        await enterRoomAsJunior(junior.page);

        if (c.micOff) {
          await expect(junior.page.getByRole('button', { name: /unmute microphone/i })).toBeVisible();
        } else {
          await expect(junior.page.getByRole('button', { name: /mute microphone/i })).toBeVisible();
        }
        if (c.camOff) {
          await expect(junior.page.getByRole('button', { name: /turn camera on/i })).toBeVisible();
        } else {
          await expect(junior.page.getByRole('button', { name: /turn camera off/i })).toBeVisible();
        }

        // Senior joins with matching opt-out and verifies receiver sees muted/off state
        await senior.page.goto(inviteUrl);
        await expect(senior.page.getByText(/all systems ready/i)).toBeVisible({ timeout: 10_000 });
        if (c.micOff) {
          await senior.page.getByRole('button', { name: /mute microphone/i }).click();
          await expect(senior.page.getByRole('button', { name: /unmute microphone/i })).toBeVisible();
        }
        if (c.camOff) {
          await senior.page.getByRole('button', { name: /turn camera off/i }).click();
          await expect(senior.page.getByRole('button', { name: /turn camera on/i })).toBeVisible();
        }
        await senior.page.getByLabel(/your name/i).fill('Dr. Senior P0');
        await senior.page.getByRole('button', { name: /join consultation/i }).click();
        await waitInRoom(senior.page);

        if (c.micOff) {
          await expect(senior.page.getByRole('button', { name: /unmute microphone/i })).toBeVisible();
        }
        if (c.camOff) {
          await expect(senior.page.getByRole('button', { name: /turn camera on/i })).toBeVisible();
          // Senior should not receive active webcam video frames when Junior's camera is off
          const playingVideos = await senior.page.evaluate(() =>
            Array.from(document.querySelectorAll('video')).filter((v) => v.readyState >= 2 && v.videoWidth > 0).length
          );
          expect(playingVideos).toBe(0);
        }

        assertNoPageErrors(junior, senior);
      } finally {
        await Promise.all([junior.ctx.close(), senior.ctx.close()]);
      }
    }
  });

  test('P1-02, P1-03, P1-06: Freeze draft discard, unpaired feed pause guard, and Case Notes sync + PDF unlock', async ({ browser }) => {
    const junior = await newPeer(browser);
    const senior = await newPeer(browser);
    try {
      const { inviteUrl } = await createConsultation(junior.page, 'Dr. Junior P1');
      await enterRoomAsJunior(junior.page);

      // P1-03: Force Low-BW with no mobile paired and no senior joined -> no Bandwidth Pause / Resume on absent feeds
      await junior.page.getByRole('button', { name: /network quality and low-bandwidth controls/i }).click();
      await junior.page.getByRole('button', { name: /low-bw mode/i }).click();
      await expect(junior.page.getByText(/paused to protect intraoral/i)).toHaveCount(0);
      await expect(junior.page.getByRole('button', { name: /^resume$/i })).toHaveCount(0);
      await junior.page.keyboard.press('Escape');

      // P1-02: Freeze in Open Studio mode -> Draft does not increment Case Files until Save to Case Gallery
      await junior.page.getByRole('button', { name: /freeze and capture snapshot/i }).click();
      await expect(junior.page.getByRole('button', { name: /save to case gallery/i })).toBeVisible({ timeout: 10_000 });
      await expect(junior.page.getByRole('button', { name: /case files \(0\)/i })).toBeVisible();
      await junior.page.getByRole('button', { name: /discard/i }).click();
      await expect(junior.page.getByRole('button', { name: /case files \(0\)/i })).toBeVisible();

      // P1-06: Senior joins, Junior writes Case Notes -> syncs to Senior & unlocks Export PDF without snapshots
      await senior.page.goto(inviteUrl);
      await senior.page.getByLabel(/your name/i).fill('Dr. Senior P1');
      await senior.page.getByRole('button', { name: /join consultation/i }).click();
      await waitInRoom(senior.page);

      await junior.page.getByRole('button', { name: /case files/i }).click();
      await junior.page.getByRole('tab', { name: /notes/i }).click();
      await junior.page.locator('#case-chiefComplaint').fill('Fractured lingual cusp #46');
      await expect(junior.page.getByRole('button', { name: /export case summary pdf/i })).toBeEnabled();

      await senior.page.getByRole('button', { name: /case files/i }).click();
      await senior.page.getByRole('tab', { name: /notes/i }).click();
      await expect(senior.page.locator('#case-chiefComplaint')).toHaveValue('Fractured lingual cusp #46', { timeout: 10_000 });

      assertNoPageErrors(junior, senior);
    } finally {
      await Promise.all([junior.ctx.close(), senior.ctx.close()]);
    }
  });

  test('P2-10: intentional mobile companion disconnect emits zero reconnect toast', async ({ browser }) => {
    const junior = await newPeer(browser);
    const mobile = await newPeer(browser);
    try {
      await createConsultation(junior.page, 'Dr. Junior Mob');
      await enterRoomAsJunior(junior.page);

      await junior.page.getByRole('button', { name: /mobile qr/i }).click();
      const pairingInput = junior.page.locator('input[readonly][value*="/mobile?pt="]');
      await expect(pairingInput).toBeVisible({ timeout: 10_000 });
      const pairingUrl = await pairingInput.inputValue();
      await junior.page.keyboard.press('Escape');

      await mobile.page.goto(pairingUrl);
      await expect(mobile.page.getByRole('button', { name: /end mobile camera stream/i })).toBeVisible({ timeout: 15_000 });
      await mobile.page.getByRole('button', { name: /end mobile camera stream/i }).click();

      await expect(mobile.page.getByText(/disconnected from clinic pc/i)).toBeVisible();
      await expect(mobile.page.getByText(/connection lost|trying to reconnect/i)).toHaveCount(0);
    } finally {
      await Promise.all([junior.ctx.close(), mobile.ctx.close()]);
    }
  });

  test('v4-01 & v4-02: Cam Off Junior + forced Low-BW never shows bandwidth pause on Senior or false paused toast solo', async ({ browser }) => {
    const junior = await newPeer(browser);
    const senior = await newPeer(browser);
    try {
      await junior.page.goto('/');
      await expect(junior.page.getByText(/all systems ready/i)).toBeVisible({ timeout: 10_000 });
      await junior.page.getByRole('button', { name: /turn camera off/i }).click();
      await expect(junior.page.getByRole('button', { name: /turn camera on/i })).toBeVisible();

      await junior.page.getByLabel(/your name/i).fill('Dr. Junior CamOff');
      await junior.page.getByRole('button', { name: /start consultation/i }).click();
      const inviteUrl = await junior.page.locator('#invite-link').inputValue();
      await enterRoomAsJunior(junior.page);

      // v4-02: Solo forced Low-BW with no active secondary cameras must NOT show "Secondary camera paused..."
      await junior.page.getByRole('button', { name: /network quality and low-bandwidth controls/i }).click();
      await junior.page.getByRole('button', { name: /low-bw mode/i }).click();
      await expect(junior.page.getByText(/secondary camera paused/i)).toHaveCount(0);
      await expect(junior.page.getByText(/low-bandwidth protection enabled/i)).toBeVisible({ timeout: 5_000 });
      await junior.page.keyboard.press('Escape');

      // v4-01: Senior joins while Junior has Cam Off + forced Low-BW -> Senior must NOT see bandwidth pause / Resume on Junior webcam
      await senior.page.goto(inviteUrl);
      await senior.page.getByLabel(/your name/i).fill('Dr. Senior Observer');
      await senior.page.getByRole('button', { name: /join consultation/i }).click();
      await waitInRoom(senior.page);

      await expect(senior.page.getByText(/paused to protect intraoral/i)).toHaveCount(0);
      await expect(senior.page.getByRole('button', { name: /^resume$/i })).toHaveCount(0);

      assertNoPageErrors(junior, senior);
    } finally {
      await Promise.all([junior.ctx.close(), senior.ctx.close()]);
    }
  });

  test('v4-03: Admin dashboard header tabs stay strictly single-line at 1280x800', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    try {
      await page.goto('/institution/admin');
      await page.locator('#admin-email').fill('admin@vinayakamissions.edu');
      await page.locator('#admin-password').fill('VinayakaAdmin2026!');
      await page.getByRole('button', { name: /sign in to command center/i }).click();
      await page.waitForURL(/\/institution\/admin\/dashboard/, { timeout: 15_000 });

      const tabNames = ['CCTV Wall', 'Departments', 'Senior Staff', 'Policies'];
      for (const name of tabNames) {
        const btn = page.getByRole('button', { name, exact: true });
        await expect(btn).toBeVisible();
        const box = await btn.boundingBox();
        expect(box).not.toBeNull();
        // Single-line py-1 text-xs button should be well under 36px tall (2-line wrap is ~40px+)
        expect(box!.height).toBeLessThanOrEqual(34);
      }
    } finally {
      await ctx.close();
    }
  });
});
