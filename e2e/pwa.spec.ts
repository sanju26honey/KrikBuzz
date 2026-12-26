import { createECDH } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';

/** Opens a match and waits until the service worker is in charge and the score is up. */
async function openMatch(page: Page, path = '/match/demo') {
  await page.goto(path);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => {
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
      });
    }
  });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/ v /);
}

const section = (page: Page, name: string) => page.getByRole('tab', { name });
const feed = (page: Page) => page.getByRole('tabpanel', { name: 'Live' });

async function signUp(page: Page) {
  // Predict and Chat have the same form, hidden but present.
  const form = page.getByRole('tabpanel', { name: 'Ask' });
  await form.getByLabel('Name').fill('Fan');
  await form.getByLabel('Email').fill(`fan-${Date.now()}@krikbuzz.test`);
  await form.getByLabel('Password').fill('password123');
  await form.getByRole('button', { name: 'Create account' }).click();
}

test('can be installed', async ({ page, request }) => {
  await openMatch(page);
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const manifest = (await (await request.get(href!)).json()) as {
    display: string;
    start_url: string;
    icons: { src: string }[];
  };
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('/');
  for (const { src } of manifest.icons) expect((await request.get(src)).ok()).toBe(true);
  // Chromium's own verdict on the manifest.
  const session = await page.context().newCDPSession(page);
  const { installabilityErrors } = await session.send('Page.getInstallabilityErrors');
  // Playwright's contexts are private windows, which cannot install anything.
  expect(installabilityErrors.filter((e) => e.errorId !== 'in-incognito')).toEqual([]);
});

test('moves between pages without reloading, with the worker in charge', async ({ page }) => {
  await openMatch(page);
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  await page.getByRole('link', { name: 'All matches' }).click();
  await page.getByRole('link', { name: / v / }).nth(1).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/JAI v CHE/);
  expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true);
});

test('keeps the scorecard with no network and catches up when it returns', async ({ page, context }) => {
  await openMatch(page);
  await section(page, 'Scorecard').click();
  const scorecard = page.getByRole('tabpanel', { name: 'Scorecard' });
  await expect(scorecard.getByRole('table').first()).toBeVisible();
  // The on-device copy is written once a second.
  await page.waitForTimeout(2500);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('You are offline.')).toBeVisible();
  await section(page, 'Scorecard').click();
  await expect(scorecard.getByRole('table').first()).toBeVisible();

  await section(page, 'Ask').click();
  await expect(
    page.getByRole('tabpanel', { name: 'Ask' }).getByRole('button', { name: 'Create account' }),
  ).toBeDisabled();

  await section(page, 'Live').click();
  const held = await feed(page).innerText();
  await context.setOffline(false);
  await expect(page.getByText('You are offline.')).toBeHidden();
  await expect.poll(() => feed(page).innerText()).not.toBe(held);
});

test('opens the home page and another match offline', async ({ page, context }) => {
  await openMatch(page);
  await page.goto('/');
  await expect(page.getByRole('link', { name: / v / }).first()).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('link', { name: / v / })).toHaveCount(3);
  // Never opened, so there is nothing saved: it says so rather than loading for ever.
  await page.getByRole('link', { name: / v / }).nth(2).click();
  await expect(page.getByText("isn't saved on this device")).toBeVisible();
});

test('answers a spoken question, by the browser or by recording', async ({ page }) => {
  await page.addInitScript(() => {
    class Recognition {
      onresult?: (event: unknown) => void;
      onerror?: (event: { error: string }) => void;
      start() {
        setTimeout(() => {
          // The second time there is no recognition service, so the page records instead.
          if (sessionStorage.getItem('heard')) this.onerror?.({ error: 'network' });
          else this.onresult?.({ results: [[{ transcript: 'what is the run rate' }]] });
          sessionStorage.setItem('heard', '1');
        }, 100);
      }
      stop() {}
      abort() {}
    }
    Object.assign(window, { SpeechRecognition: Recognition, webkitSpeechRecognition: Recognition });
  });
  await openMatch(page);
  await section(page, 'Ask').click();
  await signUp(page);
  const answers = page.getByRole('tabpanel', { name: 'Ask' }).getByRole('listitem');

  await page.getByRole('button', { name: 'Ask by voice' }).click();
  await expect(answers.first()).toContainText('what is the run rate');
  await expect(answers.first()).not.toContainText('Thinking.');

  await page.getByRole('button', { name: 'Ask by voice' }).click();
  await expect(page.getByText('Recording, 15 seconds at most.')).toBeVisible();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Stop listening' }).click();
  // What the development server's stand-in for Whisper hears.
  await expect(answers.first()).toContainText("What's the score?");
  await expect(answers.first()).not.toContainText('Thinking.');
});

test('turns match alerts on, and shows one that arrives', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['notifications']);
  // A test browser has no push service to subscribe with, so the subscription is stood in for.
  await page.addInitScript((point) => {
    const subscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/e2e',
      options: {},
      unsubscribe: () => Promise.resolve(true),
      toJSON: () => ({
        endpoint: 'https://fcm.googleapis.com/fcm/send/e2e',
        // A real point on P-256, which the API checks for.
        keys: { p256dh: point, auth: 'a'.repeat(22) },
      }),
    } as unknown as PushSubscription;
    PushManager.prototype.getSubscription = () => Promise.resolve(subscription);
    PushManager.prototype.subscribe = () => Promise.resolve(subscription);
  }, createECDH('prime256v1').generateKeys('base64url'));
  const worker = await context.newCDPSession(page);
  let registrationId = '';
  worker.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    registrationId = registrations[0]?.registrationId ?? registrationId;
  });
  await worker.send('ServiceWorker.enable');
  await openMatch(page);

  const toggle = page.getByRole('switch', { name: 'Alerts for this match' });
  await toggle.click();
  await expect(toggle).toBeChecked();

  const deliver = (matchId: string) =>
    worker.send('ServiceWorker.deliverPushMessage', {
      origin: baseURL!,
      registrationId,
      data: JSON.stringify({
        matchId,
        title: `Wicket! ${matchId}`,
        body: 'Gone.',
        tag: `krikbuzz:${matchId}`,
        url: `/match/${matchId}`,
      }),
    });
  const shown = () =>
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return (await registration.getNotifications()).map((n) => n.title);
    });
  // The match on screen stays quiet; another one does not.
  await deliver('demo');
  await deliver('jai-che');
  await expect.poll(shown).toEqual(['Wicket! jai-che']);

  await toggle.click();
  await expect(toggle).not.toBeChecked();
});

test('shows the health of the hub and the API', async ({ page }) => {
  await page.goto('/status');
  const hub = page.getByRole('region', { name: 'Hub a' });
  await expect(hub.getByText('Up', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'API' })).toContainText('Upstash commands');
});
