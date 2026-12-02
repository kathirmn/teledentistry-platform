import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

export interface Peer {
  ctx: BrowserContext;
  page: Page;
  errors: string[];
}

export async function newPeer(browser: Browser, opts: { mobile?: boolean } = {}): Promise<Peer> {
  const ctx = await browser.newContext({
    permissions: ['camera', 'microphone'],
    acceptDownloads: true,
    ...(opts.mobile
      ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36' }
      : { viewport: { width: 1280, height: 800 } }),
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  if (process.env.E2E_LOG_CONSOLE) page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log(`[console.${m.type()}]`, m.text().slice(0, 300)); });
  return { ctx, page, errors };
}

/** Junior creates a room from the lobby. Returns room id and the specialist invite URL (still on the lobby page). */
export async function createConsultation(page: Page, name = 'Dr. Junior Test') {
  await page.goto('/');
  await page.getByLabel(/your name/i).fill(name);
  await page.getByRole('button', { name: /start consultation/i }).click();
  const invite = page.locator('#invite-link');
  await expect(invite).toBeVisible();
  const inviteUrl = await invite.inputValue();
  const roomId = (await page.getByText(/Room CASE-[A-Z0-9]{6} is ready/).textContent())!.match(/CASE-[A-Z0-9]{6}/)![0];
  return { roomId, inviteUrl };
}

export async function enterRoomAsJunior(page: Page) {
  await page.getByRole('button', { name: /enter consultation room/i }).click();
  await waitInRoom(page);
}

export async function waitInRoom(page: Page) {
  await expect(page.getByRole('button', { name: /end consultation/i })).toBeVisible({ timeout: 30_000 });
}

export async function joinAsSenior(page: Page, inviteUrl: string, name = 'Dr. Senior Test') {
  await page.goto(inviteUrl);
  await page.getByLabel(/your name/i).fill(name);
  await page.getByRole('button', { name: /join consultation/i }).click();
  await waitInRoom(page);
}

/** Standard two-party session. */
export async function startSession(browser: Browser) {
  const junior = await newPeer(browser);
  const { roomId, inviteUrl } = await createConsultation(junior.page);
  await enterRoomAsJunior(junior.page);
  const senior = await newPeer(browser);
  await joinAsSenior(senior.page, inviteUrl);
  return { junior, senior, roomId, inviteUrl };
}

/** Wait until some <video> in the page is playing real frames (videoWidth>0 and currentTime advancing). */
export async function expectPlayingVideo(page: Page, scope = 'video', timeout = 45_000) {
  await page.waitForFunction(
    (sel) =>
      new Promise<boolean>((resolve) => {
        const vids = Array.from(document.querySelectorAll<HTMLVideoElement>(sel)).filter((v) => v.videoWidth > 0 && !v.paused);
        if (!vids.length) return resolve(false);
        const t0 = vids.map((v) => v.currentTime);
        setTimeout(() => resolve(vids.some((v, i) => v.currentTime > t0[i])), 600);
      }),
    scope,
    { timeout, polling: 1000 },
  );
}

export function assertNoPageErrors(...peers: Peer[]) {
  for (const p of peers) expect(p.errors, 'uncaught page errors').toEqual([]);
}
