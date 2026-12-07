import { describe, expect, it } from 'vitest';

import baseline from '../../resources/baseline-v2.json';
import { getAvailableActions } from '../../src/renderer/app/actions';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import { resolveKeyboardCommand } from '../../src/renderer/app/keyboard';
import * as modeVisualLanguage from '../../src/renderer/graph/mode-visual-language';
import {
  PRODUCT_LAYOUTS,
  isProductLayout,
} from '../../src/renderer/graph/mode-visual-language';
import { validateSnapshotV2 } from '../../src/shared/schema';

describe('Chronicle compatibility boundary', () => {
  it('derives the keyboard mode reference from the two product layouts', () => {
    expect(modeVisualLanguage).toMatchObject({
      PRODUCT_MODE_SHORTCUT_REFERENCE: {
        label: 'Orbit Map / System Map',
        shortcut: 'Ctrl 1 / 2',
      },
    });
  });

  it('reads a legacy Snapshot V2 chronicle layout while product modes omit it', () => {
    const snapshot = validateSnapshotV2(structuredClone(baseline));

    expect(snapshot.layouts.chronicle).toBeDefined();
    expect(PRODUCT_LAYOUTS).toEqual(['galaxy', 'blueprint']);
    expect(isProductLayout('chronicle')).toBe(false);
  });

  it('does not expose Chronicle through the command palette or Ctrl+3', () => {
    const actions = getAvailableActions(createInitialExplorerState(), []);

    expect(actions.map(({ id }) => id)).toEqual(expect.not.arrayContaining(['view-chronicle']));
    expect(resolveKeyboardCommand({ key: '3', ctrlKey: true })).toBeUndefined();
  });
});
