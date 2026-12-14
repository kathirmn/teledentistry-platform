import { test, expect, type Page } from '@playwright/test';
import { startSession, newPeer, expectPlayingVideo, assertNoPageErrors } from './helpers';

async function closeStudioIfOpen(page: Page) {
  const close = page.getByRole('button', { name: 'Close studio' });
  await close.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
  if (await close.isVisible().catch(() => false)) await close.click();
}

test.describe('two-party consultation', () => {
  test('video, link pill, chat, telestration, snapshot, persistence, ROOM_FULL', async ({ browser }) => {
    const { junior, senior, inviteUrl } = await startSession(browser);

    // --- link pill connected on both sides
    for (const p of [junior, senior]) {
      await expect(p.page.getByRole('list', { name: /connection status/i }).first()).toContainText(/Live/, { timeout: 45_000 });
    }

    // --- remote video flowing both ways
    await expectPlayingVideo(junior.page, '[data-feed="senior-cam"] video');
    await expectPlayingVideo(senior.page, '[data-feed="intraoral"] video, [data-feed="webcam"] video');

    // --- chat round trip
    await senior.page.getByRole('button', { name: /open clinical chat/i }).click();
    await senior.page.getByRole('textbox', { name: /message as/i }).fill('hello from senior');
    await senior.page.getByRole('button', { name: /send message/i }).click();
    await junior.page.getByRole('button', { name: /open clinical chat/i }).click();
    await expect(junior.page.getByRole('log', { name: /chat messages/i }).or(junior.page.locator('[aria-label="Chat messages"]'))).toContainText('hello from senior');
    await junior.page.getByRole('textbox', { name: /message as/i }).fill('reply from junior');
    await junior.page.getByRole('button', { name: /send message/i }).click();
    await expect(senior.page.locator('[aria-label="Chat messages"]')).toContainText('reply from junior');
    await junior.page.getByRole('button', { name: /close workspace dock/i }).click();
    await senior.page.getByRole('button', { name: /close workspace dock/i }).click();

    // --- live telestration: senior draws on the intraoral viewport, junior's overlay gets pixels
    // With Smart Auto-Stage, the active webcam feed may already be primary; focus it if it's in the dock.
    const swapClinician = senior.page.getByRole('button', { name: /make clinician.*primary view/i });
    if (await swapClinician.isVisible().catch(() => false)) {
      await swapClinician.click();
    }
    const sFeed = senior.page.locator('[data-feed="webcam"]').first();
    await sFeed.hover();
    const tele = sFeed.getByRole('button', { name: /telestration o(n|ff)/i });
    await expect(tele).toBeVisible();
    if (/^telestration off/i.test((await tele.getAttribute('aria-label')) ?? '')) await tele.click();
    const sCanvas = sFeed.locator('canvas').first();
    const box = (await sCanvas.boundingBox())!;
    await senior.page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await senior.page.mouse.down();
    for (let i = 1; i <= 12; i++) await senior.page.mouse.move(box.x + box.width * (0.3 + i * 0.03), box.y + box.height * (0.3 + i * 0.02), { steps: 2 });
    await senior.page.mouse.up();
    await junior.page.waitForFunction(() => {
      const cs = Array.from(document.querySelectorAll<HTMLCanvasElement>('[data-feed="webcam"] canvas'));
      return cs.some((c) => {
        if (!c.width || !c.height) return false;
        const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
        return false;
      });
    }, undefined, { timeout: 15_000 });

    // --- snapshot: senior requests, junior device captures; both get it
    await senior.page.getByRole('button', { name: /freeze and capture snapshot/i }).click();
    await expect(junior.page.getByText(/Snapshot #1 saved/)).toBeVisible({ timeout: 20_000 });
    await expect(senior.page.getByText(/Snapshot #1 received|Snapshot #1 saved/)).toBeVisible({ timeout: 20_000 });
    await closeStudioIfOpen(junior.page);
    await closeStudioIfOpen(senior.page);
    // junior presses Space for a second snapshot
    await expect(junior.page.getByRole('dialog')).toHaveCount(0);
    await junior.page.locator('body').click({ position: { x: 5, y: 400 } });
    await junior.page.keyboard.press('Space');
    await junior.page.getByRole('button', { name: /save to case gallery/i }).click();
    await expect(junior.page.getByText(/Snapshot #2 saved/)).toBeVisible({ timeout: 20_000 });
    await closeStudioIfOpen(junior.page);
    await closeStudioIfOpen(senior.page);

    for (const p of [junior, senior]) {
      await p.page.getByRole('button', { name: /case files/i }).first().click();
      const drawer = p.page.getByLabel('Case documentation gallery');
      await expect(drawer).toBeVisible();
      await expect(drawer.getByRole('button', { name: /open snapshot 2/i })).toBeVisible({ timeout: 15_000 });
      await p.page.getByRole('button', { name: /close workspace dock/i }).click();
    }

    // --- persistence: reload junior, snapshots survive
    await junior.page.reload();
    await expect(junior.page.getByRole('button', { name: /end consultation/i })).toBeVisible({ timeout: 30_000 });
    await junior.page.getByRole('button', { name: /case files/i }).first().click();
    await expect(junior.page.getByRole('button', { name: /open snapshot 2/i })).toBeVisible({ timeout: 15_000 });
    await junior.page.getByRole('button', { name: /close workspace dock/i }).click();

    // --- security: second senior on the same invite is rejected (invite single-use / seat taken)
    const intruder = await newPeer(browser);
    await intruder.page.goto(inviteUrl);
    await intruder.page.getByLabel(/your name/i).fill('Intruder');
    await intruder.page.getByRole('button', { name: /join consultation/i }).click();
    await expect(intruder.page.getByRole('heading', { name: /room is full/i })).toBeVisible({ timeout: 20_000 });
    await expect(intruder.page.getByRole('button', { name: /end consultation/i })).toHaveCount(0);

    assertNoPageErrors(junior, senior);
    await Promise.all([junior.ctx.close(), senior.ctx.close(), intruder.ctx.close()]);
  });
});
