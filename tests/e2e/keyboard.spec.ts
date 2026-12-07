import { expect, test } from '@playwright/test';

import { resolveKeyboardCommand } from '../../src/renderer/app/keyboard';
import {
  closeBuiltApp,
  expandNodeBrowser,
  launchBuiltApp,
  readE2eExternalLinks,
} from './helpers';

test('resolves the complete global keyboard command map', () => {
  const command = (key: string, modifiers: Partial<{
    ctrlKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
  }> = {}) => resolveKeyboardCommand({ key, ...modifiers });

  expect(command('k', { ctrlKey: true })).toBe('open-global-search');
  expect(command('f', { ctrlKey: true })).toBe('open-mode-search');
  expect(command('1', { ctrlKey: true })).toBe('mode-galaxy');
  expect(command('2', { ctrlKey: true })).toBe('mode-blueprint');
  expect(command('3', { ctrlKey: true })).toBeUndefined();
  expect(command('ArrowLeft', { altKey: true })).toBe('navigate-back');
  expect(command('ArrowRight', { altKey: true })).toBe('navigate-forward');
  expect(command('ArrowUp')).toBe('move-previous');
  expect(command('ArrowLeft')).toBe('move-previous');
  expect(command('k')).toBe('move-previous');
  expect(command('ArrowDown')).toBe('move-next');
  expect(command('ArrowRight')).toBe('move-next');
  expect(command('j')).toBe('move-next');
  expect(command('Enter')).toBe('activate');
  expect(command('Enter', { ctrlKey: true })).toBe('open-github');
  expect(command('f')).toBe('focus-selection');
  expect(command('Escape')).toBe('escape');
  expect(command('+', { shiftKey: true })).toBe('zoom-in');
  expect(command('-')).toBe('zoom-out');
  expect(command('0')).toBe('zoom-reset');
  expect(command('?')).toBe('open-keyboard-reference');
  expect(command('x')).toBeUndefined();
});

test('global keyboard map switches modes and opens/closes discovery surfaces', async () => {
  const launched = await launchBuiltApp();
  try {
    const root = launched.page.getByTestId('github-memory-explorer');
    await launched.page.keyboard.press('Control+2');
    await expect(root).toHaveAttribute('data-mode', 'blueprint');
    await launched.page.keyboard.press('Control+3');
    await expect(root).toHaveAttribute('data-mode', 'blueprint');
    await launched.page.keyboard.press('Control+1');
    await expect(root).toHaveAttribute('data-mode', 'galaxy');
    await expect(root).toHaveAttribute('data-graph-layout-settled', 'galaxy');

    await launched.page.keyboard.press('Control+K');
    await expect(launched.page.getByRole('dialog', { name: /Command palette/u })).toBeVisible();
    await launched.page.keyboard.press('Escape');
    await expect(launched.page.getByRole('dialog', { name: /Command palette/u })).toHaveCount(0);

    await launched.page.keyboard.press('j');
    await expect(root).not.toHaveAttribute('data-selected-entity', '');
    const firstSelection = await root.getAttribute('data-selected-entity');
    await launched.page.keyboard.press('k');
    await expect(root).not.toHaveAttribute('data-selected-entity', firstSelection!);
    await launched.page.keyboard.press('Alt+ArrowLeft');
    await expect(root).toHaveAttribute('data-selected-entity', firstSelection!);
    await launched.page.keyboard.press('Alt+ArrowRight');
    await expect(root).not.toHaveAttribute('data-selected-entity', firstSelection!);

    await launched.page.keyboard.press('f');
    await expect(root).toHaveAttribute('data-focus-depth', '2');
    await launched.page.keyboard.press('Escape');
    await expect(root).toHaveAttribute('data-focus-depth', '1');

    await expandNodeBrowser(launched.page);
    await launched.page.getByRole('button', { name: /signal-platform repository/u }).click();
    await launched.page.keyboard.press('Control+Enter');
    await expect.poll(() => readE2eExternalLinks(launched.userDataDirectory)).toContain(
      'https://github.com/fatalatra/signal-platform',
    );

    await launched.page.keyboard.press('?');
    await expect(launched.page.getByRole('dialog', { name: /Keyboard shortcuts/u })).toBeVisible();
  } finally {
    await closeBuiltApp(launched);
  }
});

test('shortcuts are guarded while a text field owns focus', async () => {
  const launched = await launchBuiltApp();
  try {
    await launched.page.keyboard.press('Control+F');
    const search = launched.page.getByRole('searchbox', { name: /Search memory/u });
    await expect(search).toBeFocused();
    await search.press('Control+2');
    await expect(launched.page.getByTestId('github-memory-explorer')).toHaveAttribute('data-mode', 'galaxy');
    await search.type('jkf+-0?');
    await expect(search).toHaveValue('jkf+-0?');
  } finally {
    await closeBuiltApp(launched);
  }
});
