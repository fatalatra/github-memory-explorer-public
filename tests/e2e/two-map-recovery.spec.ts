import { expect, test } from '@playwright/test';

import { closeBuiltApp, launchBuiltApp } from './helpers';

test('keeps the last valid map mounted through refresh cancellation', async () => {
  const launched = await launchBuiltApp({ startupRefresh: false });
  try {
    const root = launched.page.getByTestId('github-memory-explorer');
    const map = launched.page.locator('[data-layout-mode="galaxy"]');
    await expect(root).toHaveAttribute('data-projection-recovery-kind', 'ready');
    await expect(map).toBeVisible();

    await launched.page.getByRole('button', { name: 'Refresh snapshot' }).click();
    await expect(launched.page.getByRole('button', { name: 'Cancel refresh' })).toBeVisible();
    await expect(root).toHaveAttribute('data-projection-recovery-kind', 'refreshing');
    await expect(map).toBeVisible();

    await launched.page.getByRole('button', { name: 'Cancel refresh' }).click();
    await expect(root).toHaveAttribute('data-projection-recovery-kind', 'ready');
    await expect(map).toBeVisible();
  } finally {
    await closeBuiltApp(launched);
  }
});

test('keeps the mounted map and retries the current projection in place after a projection failure', async () => {
  const launched = await launchBuiltApp({
    startupRefresh: false,
    recoveryScenario: 'projection-failure-once',
  });
  try {
    const root = launched.page.getByTestId('github-memory-explorer');
    const map = launched.page.locator('[data-layout-mode="galaxy"]');
    const refreshStatus = launched.page.getByRole('status', { name: 'Refresh status' });

    await expect(root).toHaveAttribute('data-projection-recovery-kind', 'recoverable-error');
    await expect(map).toBeVisible();
    await expect(refreshStatus).toContainText('Map update failed; last-known-good projection retained');
    await launched.page.getByRole('button', { name: 'Retry projection' }).click();

    await expect(root).toHaveAttribute('data-projection-recovery-kind', 'ready');
    await expect(map).toBeVisible();
    await expect(refreshStatus).toContainText('Map projection recovered in place');
    await expect(launched.page.getByRole('button', { name: 'Cancel refresh' })).toHaveCount(0);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('rejects an invalid refresh candidate without claiming refresh completion', async () => {
  const launched = await launchBuiltApp({
    startupRefresh: false,
    recoveryScenario: 'invalid-refresh-candidate',
  });
  try {
    const root = launched.page.getByTestId('github-memory-explorer');
    const map = launched.page.locator('[data-layout-mode="galaxy"]');
    const refreshStatus = launched.page.getByRole('status', { name: 'Refresh status' });
    await expect(map).toBeVisible();

    await launched.page.getByRole('button', { name: 'Refresh snapshot' }).click();

    await expect(root).toHaveAttribute('data-projection-recovery-kind', 'recoverable-error');
    await expect(map).toBeVisible();
    await expect(refreshStatus).toContainText('Refresh failed; last-known-good snapshot retained');
    await expect(refreshStatus).not.toContainText('Refresh complete');
    await expect(launched.page.getByRole('button', { name: 'Retry projection' })).toBeVisible();
  } finally {
    await closeBuiltApp(launched);
  }
});

test('keeps Reset and Refresh reachable for an empty first run', async () => {
  const launched = await launchBuiltApp({
    startupRefresh: false,
    recoveryScenario: 'empty-first-run',
  });
  try {
    const root = launched.page.getByTestId('github-memory-explorer');
    await expect(root).toHaveAttribute('data-projection-recovery-kind', 'empty');
    await expect(launched.page.getByRole('button', { name: 'Reset' })).toBeEnabled();
    await expect(launched.page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();

    await launched.page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(root).toHaveAttribute('data-projection-recovery-kind', 'ready');
    await expect(launched.page.locator('[data-layout-mode="galaxy"]')).toBeVisible();
  } finally {
    await closeBuiltApp(launched);
  }
});
