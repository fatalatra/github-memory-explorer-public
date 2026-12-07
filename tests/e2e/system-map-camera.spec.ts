import { expect, test } from '@playwright/test';
import { closeBuiltApp, launchBuiltApp } from './helpers';

test('System Map exposes one Pixi world with bounded render counters', async () => {
  const launched = await launchBuiltApp();
  try {
    await launched.page.getByRole('button', { name: 'System Map' }).click();
    const systemMap = launched.page.getByRole('region', { name: 'System Map structural view' });
    const viewport = systemMap.locator('[data-system-map-viewport]');
    const canvas = viewport.locator('canvas[data-system-map-canvas="true"]');
    await expect(launched.page.getByRole('button', { name: 'Zoom in' })).toBeEnabled();
    await expect(viewport).toHaveAttribute('data-system-map-detail', /^(overview|branches|details)$/u);
    await expect(canvas).toHaveCount(1);
    await expect(viewport).toHaveAttribute('data-rendered-node-count', /^\d+$/u);
    await expect(viewport).toHaveAttribute('data-rendered-edge-count', /^\d+$/u);
    expect(Number(await viewport.getAttribute('data-rendered-node-count'))).toBeLessThanOrEqual(250);
    expect(Number(await viewport.getAttribute('data-rendered-edge-count'))).toBeLessThanOrEqual(400);
    const initialScale = await viewport.getAttribute('data-system-map-scale');
    await launched.page.getByRole('button', { name: 'Zoom in' }).click();
    await expect(viewport).not.toHaveAttribute('data-system-map-scale', initialScale!);
    await launched.page.getByRole('button', { name: 'Fit graph' }).click();
    await expect(viewport).toHaveAttribute('data-semantic-tier', /^(overview|structural|focus)$/u);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('System Map exposes a compact screen-reader list rather than DOM cards', async () => {
  const launched = await launchBuiltApp();
  try {
    await launched.page.getByRole('button', { name: 'System Map' }).click();
    const systemMap = launched.page.getByRole('region', { name: 'System Map structural view' });
    await expect(systemMap.locator('canvas[data-system-map-canvas="true"]')).toHaveCount(1);
    await expect(systemMap.locator('[data-system-map-viewport]')).toHaveAttribute('data-semantic-tier', /^(overview|structural|focus)$/u);
    await expect(systemMap.getByRole('list', { name: 'Displayed System Map entities' })).toContainText('MEMORY CORE');
    await expect(systemMap.getByRole('button')).toHaveCount(0);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('System Map selects the Pixi core without converting it into a DOM card', async () => {
  const launched = await launchBuiltApp();
  try {
    await launched.page.getByRole('button', { name: 'System Map' }).click();
    const viewport = launched.page.locator('[data-system-map-viewport]');
    const box = await viewport.boundingBox();
    expect(box).not.toBeNull();
    await launched.page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await expect(launched.page.getByTestId('github-memory-explorer')).toHaveAttribute('data-selected-entity', /^owner:/u);
    await expect(launched.page.getByRole('complementary', { name: 'Inspector' })).toContainText('fatalatra');
    await expect(viewport.getByRole('button')).toHaveCount(0);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('System Map pans and zooms with pointer input', async () => {
  const launched = await launchBuiltApp();
  try {
    await launched.page.getByRole('button', { name: 'System Map' }).click();
    const viewport = launched.page.locator('[data-system-map-viewport]');
    const box = await viewport.boundingBox();
    expect(box).not.toBeNull();
    const initialScale = await viewport.getAttribute('data-system-map-scale');
    await launched.page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await launched.page.mouse.wheel(0, -420);
    await expect(viewport).not.toHaveAttribute('data-system-map-scale', initialScale!);
    await launched.page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await launched.page.mouse.down();
    await launched.page.mouse.move(box!.x + box!.width / 2 + 32, box!.y + box!.height / 2 + 24, { steps: 3 });
    await launched.page.mouse.up();
    await expect(viewport).toHaveAttribute('data-system-map-detail', /^(overview|branches|details)$/u);
  } finally {
    await closeBuiltApp(launched);
  }
});

test('System Map restores a user camera after switching modes', async () => {
  const launched = await launchBuiltApp();
  try {
    await launched.page.getByRole('button', { name: 'System Map' }).click();
    const viewport = launched.page.locator('[data-system-map-viewport]');
    await launched.page.getByRole('button', { name: 'Zoom in' }).click();
    await expect(viewport).toHaveAttribute('data-system-map-scale', /^(?!1\.000$)\d+\.\d+$/u);
    await launched.page.waitForTimeout(100);
    const scale = await viewport.getAttribute('data-system-map-scale');
    expect(scale).not.toBeNull();
    await launched.page.keyboard.press('Control+1');
    await launched.page.keyboard.press('Control+2');
    await expect(viewport).toHaveAttribute('data-system-map-scale', scale!);
  } finally {
    await closeBuiltApp(launched);
  }
});
