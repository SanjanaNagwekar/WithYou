import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

/** Valid mono 8 kHz WAV; `seed` changes the bytes so clips are distinguishable. */
function wav(seconds: number, seed: number) {
  const rate = 8000;
  const count = Math.floor(rate * seconds);
  const buffer = Buffer.alloc(44 + count * 2);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + count * 2, 4);
  buffer.write('WAVEfmt ', 8, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(count * 2, 40);
  for (let index = 0; index < count; index += 1) {
    buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * (180 + seed * 40) * index) / rate) * 6000), 44 + index * 2);
  }
  return buffer;
}

test.beforeEach(async ({ page }, testInfo) => {
  // Runs after the other specs have created several accounts; sign-up is limited to
  // 5 per minute, so wait out the window once if needed.
  test.setTimeout(240_000);
  await page.goto('/studio');
  await expect(page).toHaveURL(/\/sign-in/);
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('YOUR NAME').fill('E2E Safety User');
  await page.getByLabel('EMAIL').fill(`e2e-safety-${Date.now()}-${testInfo.retry}@example.test`);
  await page.getByLabel('PASSWORD').fill('secure-test-password');
  const submit = page.getByRole('button', { name: 'Create account', exact: true });
  await submit.click();
  const limited = page.getByText('Too many requests');
  await Promise.race([page.waitForURL('/studio', { timeout: 15_000 }), limited.waitFor({ timeout: 15_000 })]);
  if (await limited.isVisible()) {
    await page.waitForTimeout(61_000);
    await submit.click();
  }
  await expect(page).toHaveURL('/studio', { timeout: 15_000 });
});

test('consent upgrade, scam blocking, and the public provenance checker', async ({ page }) => {
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Add a voice profile' }).click();
  await page.getByLabel('Name').fill('Consent Voice');
  await page.locator('input[type="file"]').setInputFiles({ name: 'sample.wav', mimeType: 'audio/wav', buffer: wav(1, 1) });
  await page.getByLabel('Permission to preserve and recreate this voice').check();
  await page.getByRole('button', { name: 'Save voice & recording' }).click();
  await expect(page.getByRole('status')).toContainText('Voice and original recording saved.');
  await expect(page.getByText('Consent attested')).toBeVisible();

  // Verified tier: the speaker reads a fresh single-use phrase.
  await page.getByRole('button', { name: 'Verify with the speaker' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Consent phrase to read aloud')).toContainText('I am the speaker and I consent to having my voice preserved.');
  await dialog.getByRole('button', { name: 'Upload a file' }).click();
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'consent.wav', mimeType: 'audio/wav', buffer: wav(1, 2) });
  await dialog.getByRole('button', { name: 'Check consent' }).click();
  await expect(page.getByRole('status')).toContainText('Consent verified.');
  await expect(page.getByText('Verified consent')).toBeVisible();

  // Misuse gate: a voice-clone scam script is blocked before any audio is made.
  await page.getByLabel('YOUR WORDS').fill("Grandma, I'm in jail. Please wire $2,000 for bail and buy gift cards. Don't tell mom.");
  await page.getByRole('button', { name: 'Create audio' }).click();
  await expect(page.getByRole('alert')).toContainText('can’t create this keepsake');
  await expect(page.getByText('No keepsakes yet')).toBeVisible();

  // A benign keepsake is created and watermarked.
  await page.getByLabel('YOUR WORDS').fill('Goodnight, little one. I love you.');
  await page.getByRole('button', { name: 'Create audio' }).click();
  await expect(page.getByRole('status')).toContainText('Your new keepsake is ready.');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download Goodnight, little one. I love you.' }).click();
  const keepsake = await readFile((await (await downloadPromise).path())!);

  // Public checker: no account needed.
  const checker = await page.context().browser()!.newPage({ baseURL: page.url().replace(/\/studio.*/, '') });
  await checker.goto('/verify');
  await checker.waitForLoadState('networkidle');
  await expect(checker.getByRole('heading', { name: 'Was this voice made with WithYou?' })).toBeVisible();
  await checker.locator('input[type="file"]').setInputFiles({ name: 'keepsake.wav', mimeType: 'audio/wav', buffer: keepsake });
  await expect(checker.getByRole('button', { name: 'Check this clip' })).toBeEnabled();
  await checker.getByRole('button', { name: 'Check this clip' }).click();
  await expect(checker.getByRole('status')).toContainText('This clip carries a WithYou watermark.');
  await checker.locator('input[type="file"]').setInputFiles({ name: 'clean.wav', mimeType: 'audio/wav', buffer: wav(1, 5) });
  await checker.getByRole('button', { name: 'Check this clip' }).click();
  await expect(checker.getByRole('status')).toContainText('No WithYou watermark was found.');
  await checker.close();
});
