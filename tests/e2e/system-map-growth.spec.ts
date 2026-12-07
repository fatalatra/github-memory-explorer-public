import { expect, test } from '@playwright/test';
import baseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';
import { createSystemMapGrowthSnapshot } from '../fixtures/system-map-growth';
import {
  closeBuiltApp,
  createE2eUserDataDirectory,
  launchBuiltApp,
  removeE2eUserDataDirectory,
  seedE2eSnapshots,
} from './helpers';

test('System Map scales to a five-batch growth snapshot and keeps semantic zoom', async () => {
  const userDataDirectory = await createE2eUserDataDirectory();
  const snapshot = createSystemMapGrowthSnapshot(baseline as SnapshotV2, 5);
  await seedE2eSnapshots(userDataDirectory, { current: snapshot });
  const launched = await launchBuiltApp({ userDataDirectory, cleanupUserData: false, startupRefresh: false });
  try {
    await launched.page.getByRole('button', { name: 'System Map' }).click();
    const systemMap = launched.page.getByRole('region', { name: 'System Map structural view' });
    await expect(systemMap.locator('[data-system-node-type="domain"]')).toHaveCount(20);
    await expect(systemMap.locator('[data-system-node-type="repository"]')).toHaveCount(45);
    await expect(systemMap.locator('[data-system-map-viewport]')).toHaveAttribute('data-system-map-detail', /^(overview|branches|details)$/u);

    const repository = systemMap.getByRole('button', { name: /signal-platform · 1 repository/u }).first();
    await expect(repository).toHaveCount(1);
    await repository.dblclick();
    await expect(systemMap.locator('[data-system-map-viewport]')).toHaveAttribute('data-system-map-detail', 'details');
    await expect(launched.page.getByRole('complementary', { name: 'Inspector' })).toContainText('signal-platform');
  } finally {
    await closeBuiltApp(launched);
    await removeE2eUserDataDirectory(userDataDirectory);
  }
});
