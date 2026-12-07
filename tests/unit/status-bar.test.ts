import { describe, expect, it } from 'vitest';
import { formatUpdatedAt } from '../../src/renderer/components/StatusBar';

describe('snapshot freshness status', () => {
  it('keeps the generated timestamp in the rendered status bar contract', () => {
    expect(formatUpdatedAt('2026-07-13T12:34:56.000Z')).toMatch(/^Updated Jul 13/u);
    expect(formatUpdatedAt('not-a-date')).toBe('Updated time unavailable');
  });
});
