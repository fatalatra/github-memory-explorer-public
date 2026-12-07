import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { SnapshotV2 } from '../../src/shared/contracts';
import { createSnapshotOperationCoordinator } from '../../src/renderer/app/snapshot-operations';
import {
  closeBuiltApp,
  createE2eUserDataDirectory,
  launchBuiltApp,
  removeE2eUserDataDirectory,
  seedE2eSnapshots,
} from './helpers';

test('snapshot operations serialize and stale completions cannot win', () => {
  const coordinator = createSnapshotOperationCoordinator();
  const refresh = coordinator.begin('refresh');
  expect(refresh).toBeDefined();
  expect(coordinator.begin('restore')).toBeUndefined();
  expect(coordinator.isCurrent(refresh!)).toBe(true);

  coordinator.invalidate();
  const reset = coordinator.begin('reset');
  expect(reset).toBeDefined();
  expect(coordinator.isCurrent(refresh!)).toBe(false);
  expect(coordinator.finish(refresh!)).toBe(false);
  expect(coordinator.isCurrent(reset!)).toBe(true);
  expect(coordinator.finish(reset!)).toBe(true);
  expect(coordinator.isBusy()).toBe(false);
});

test('launches the finished desktop composition with real snapshot metadata', async () => {
  const launched = await launchBuiltApp();
  try {
    await expect(launched.page).toHaveTitle(/GitHub Memory Explorer/u);
    await expect(launched.page.getByRole('button', { name: 'Orbit Map' })).toBeVisible();
    await expect(launched.page.getByRole('button', { name: 'System Map' })).toBeVisible();
    await expect(launched.page.getByRole('button', { name: 'Chronicle' })).toHaveCount(0);
    await expect(launched.page.getByText(/79 entities/u)).toBeVisible();
    await expect(launched.page.locator('[aria-live="polite"]')).toHaveCount(4);
    await expect(launched.page.locator('output[aria-label="Refresh status"]'))
      .toHaveText('Startup refresh complete');
  } finally {
    await closeBuiltApp(launched);
  }
});

test('refresh, cancel, settings, and recovery are wired to desktop actions', async () => {
  const launched = await launchBuiltApp();
  try {
    await launched.page.getByRole('button', { name: /Refresh snapshot/u }).click();
    await expect(launched.page.getByRole('button', { name: /Cancel refresh/u })).toBeVisible();
    await expect(launched.page.locator('[data-live-region="refresh"]')).toContainText(/auth|repositories|metadata/u);

    await launched.page.locator('.titlebar-status').click();
    const busyRecovery = launched.page.getByRole('dialog', { name: 'Source and recovery' });
    await expect(busyRecovery.getByRole('button', { name: /Restore previous snapshot/u })).toBeDisabled();
    await expect(busyRecovery.getByRole('button', { name: /Reset to bundled snapshot/u })).toBeDisabled();
    await busyRecovery.getByRole('button', { name: /Cancel refresh/u }).click();
    await busyRecovery.getByRole('button', { name: /Close source and recovery/u }).click();
    const refreshStatus = launched.page.locator('output[aria-label="Refresh status"]');
    await expect(refreshStatus).toHaveText('Refresh cancelled');
    await launched.page.waitForTimeout(250);
    await expect(refreshStatus).toHaveText('Refresh cancelled');

    await launched.page.getByRole('button', { name: 'Settings' }).click();
    const dialog = launched.page.getByRole('dialog', { name: 'Settings' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: /Close settings/u }).click();

    await launched.page.locator('.titlebar-status').click();
    const recovery = launched.page.getByRole('dialog', { name: 'Source and recovery' });
    await expect(recovery.getByRole('button', { name: /Restore previous snapshot/u })).toBeVisible();
    await expect(recovery.getByRole('button', { name: /Reset to bundled snapshot/u })).toBeVisible();
  } finally {
    await closeBuiltApp(launched);
  }
});

test('mode and Ultra effects preference persist across relaunch only inside one reused E2E profile', async () => {
  const userDataDirectory = await createE2eUserDataDirectory();
  try {
    const first = await launchBuiltApp({ userDataDirectory });
    try {
      await first.page.keyboard.press('Control+2');
      const root = first.page.getByTestId('github-memory-explorer');
      await expect(root).toHaveAttribute('data-mode', 'blueprint');
      await first.page.getByRole('button', { name: 'Settings' }).click();
      const settings = first.page.getByRole('dialog', { name: 'Settings' });
      await settings.getByRole('button', { name: 'Ultra effects quality' }).click();
      await expect(root).toHaveAttribute('data-effects-preference', 'ultra');
      await settings.getByRole('button', { name: 'Close settings' }).click();
      await expect.poll(async () => {
        try {
          return await readFile(resolve(userDataDirectory, 'settings.json'), 'utf8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
          throw error;
        }
      }).toContain('"effectsQuality": "ultra"');
    } finally {
      await closeBuiltApp(first);
    }

    const second = await launchBuiltApp({ userDataDirectory });
    try {
      const root = second.page.getByTestId('github-memory-explorer');
      await expect(root).toHaveAttribute('data-mode', 'blueprint');
      await expect(root).toHaveAttribute('data-effects-preference', 'ultra');
    } finally {
      await closeBuiltApp(second);
    }
  } finally {
    await removeE2eUserDataDirectory(userDataDirectory);
  }
});

test('seeded previous snapshot recovery updates source, status, and snapshot together', async () => {
  const userDataDirectory = await createE2eUserDataDirectory();
  const bundled = JSON.parse(
    await readFile(resolve(process.cwd(), 'resources/baseline-v2.json'), 'utf8'),
  ) as SnapshotV2;
  const previous: SnapshotV2 = { ...bundled, generatedAt: '2025-01-02T03:04:05.000Z' };
  // Startup refresh promotes the current snapshot and rotates it into the
  // previous slot. Seed the same fixture as current so recovery remains
  // deterministic while exercising the post-startup path.
  await seedE2eSnapshots(userDataDirectory, { current: previous, previous });
  try {
    const launched = await launchBuiltApp({ userDataDirectory });
    try {
      await expect(launched.page.locator('output[aria-label="Refresh status"]'))
        .toHaveText(/(?:Startup refresh|Refresh) (?:complete|failed|cancelled)/u);
      await launched.page.locator('.titlebar-status').click();
      const recovery = launched.page.getByRole('dialog', { name: 'Source and recovery' });
      await recovery.getByRole('button', { name: /Restore previous snapshot/u }).click();
      await expect(recovery.getByText('Previous snapshot restored')).toBeVisible();
      await expect(recovery.getByText('Previous local snapshot')).toBeVisible();
      await expect(recovery.getByText('2025-01-02T03:04:05.000Z')).toBeVisible();
    } finally {
      await closeBuiltApp(launched);
    }
  } finally {
    await removeE2eUserDataDirectory(userDataDirectory);
  }
});
