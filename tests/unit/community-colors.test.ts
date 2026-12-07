import { describe, expect, it } from 'vitest';
import {
  COMMUNITY_LEGEND_LIMIT,
  COMMUNITY_PALETTE,
  communityColor,
  resolveCommunityLegend,
} from '../../src/renderer/graph/community-colors';
import type { ProjectionCommunityInfo } from '../../src/renderer/graph/render-projection';

function hexToHsl(hex: string): { hue: number; saturation: number; lightness: number } {
  const match = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/iu.exec(hex);
  if (!match) throw new TypeError(`not a hex color: ${hex}`);
  const red = Number.parseInt(match[1]!, 16) / 255;
  const green = Number.parseInt(match[2]!, 16) / 255;
  const blue = Number.parseInt(match[3]!, 16) / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  if (max === min) return { hue: 0, saturation: 0, lightness };
  const delta = max - min;
  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  let hue = 0;
  if (max === red) hue = 60 * (((green - blue) / delta) % 6);
  else if (max === green) hue = 60 * ((blue - red) / delta + 2);
  else hue = 60 * ((red - green) / delta + 4);
  return { hue: (hue + 360) % 360, saturation, lightness };
}

function info(size: number, name = `Community ${size}`): ProjectionCommunityInfo {
  return { name, size, cohesion: 0.5 };
}

describe('communityColor', () => {
  it('is deterministic for the same community id', () => {
    expect(communityColor('c7')).toBe(communityColor('c7'));
    expect(communityColor('c0')).toBe(communityColor('c0'));
    expect(communityColor('community:ghost')).toBe(communityColor('community:ghost'));
  });

  it('always returns a member of the frozen muted palette', () => {
    for (const id of ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c11', 'c42', 'x', 'long-community-id']) {
      expect(COMMUNITY_PALETTE).toContain(communityColor(id));
    }
  });

  it('hashes into the first N palette slots when paletteSize is restricted', () => {
    for (const id of ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9']) {
      expect(COMMUNITY_PALETTE.slice(0, 4)).toContain(communityColor(id, 4));
    }
    expect(communityColor('c3', 1)).toBe(COMMUNITY_PALETTE[0]);
  });

  it('clamps an oversized paletteSize to the palette length', () => {
    for (const id of ['c0', 'c5', 'c9']) {
      expect(communityColor(id, 999)).toBe(communityColor(id));
    }
  });

  it('rejects invalid arguments', () => {
    expect(() => communityColor('')).toThrow(TypeError);
    expect(() => communityColor('c1', 0)).toThrow(TypeError);
    expect(() => communityColor('c1', -2)).toThrow(TypeError);
    expect(() => communityColor('c1', 2.5)).toThrow(TypeError);
  });
});

describe('COMMUNITY_PALETTE muted contract (Dense Instrument)', () => {
  it('keeps every swatch below the saturation threshold', () => {
    for (const color of COMMUNITY_PALETTE) {
      const { saturation } = hexToHsl(color);
      expect(saturation).toBeLessThan(0.45);
    }
  });

  it('keeps every swatch in the mid-lightness band (no neon, no mud)', () => {
    for (const color of COMMUNITY_PALETTE) {
      const { lightness } = hexToHsl(color);
      expect(lightness).toBeGreaterThanOrEqual(0.4);
      expect(lightness).toBeLessThanOrEqual(0.7);
    }
  });

  it('contains only unique, lowercase hex swatches', () => {
    expect(new Set(COMMUNITY_PALETTE).size).toBe(COMMUNITY_PALETTE.length);
    for (const color of COMMUNITY_PALETTE) {
      expect(color).toMatch(/^#[a-f\d]{6}$/u);
    }
  });
});

describe('resolveCommunityLegend', () => {
  it('sorts by size descending with id ascending as the tie-break', () => {
    const legend = resolveCommunityLegend({
      c2: info(8, 'beta'),
      c0: info(8, 'alpha'),
      c1: info(30, 'gamma'),
      c9: info(3, 'delta'),
    });
    expect(legend.map((entry) => entry.id)).toEqual(['c1', 'c0', 'c2', 'c9']);
    expect(legend[1]!.name).toBe('alpha');
    expect(legend[2]!.name).toBe('beta');
  });

  it('limits the rows to the top-N communities', () => {
    const communityInfo: Record<string, ProjectionCommunityInfo> = {};
    for (let index = 0; index < COMMUNITY_LEGEND_LIMIT + 4; index += 1) {
      communityInfo[`c${index}`] = info(100 - index);
    }
    const legend = resolveCommunityLegend(communityInfo);
    expect(legend).toHaveLength(COMMUNITY_LEGEND_LIMIT);
    expect(legend.map((entry) => entry.size)).toEqual([100, 99, 98, 97, 96, 95]);
    expect(resolveCommunityLegend(communityInfo, 3)).toHaveLength(3);
  });

  it('colors each marker with the same communityColor mapping used for nodes', () => {
    const legend = resolveCommunityLegend({ c4: info(10), c1: info(20) });
    expect(legend[0]!.color).toBe(communityColor('c1'));
    expect(legend[1]!.color).toBe(communityColor('c4'));
    expect(COMMUNITY_PALETTE).toContain(legend[0]!.color);
  });

  it('returns a frozen array and rejects invalid input', () => {
    const legend = resolveCommunityLegend({ c0: info(1) });
    expect(Object.isFrozen(legend)).toBe(true);
    expect(resolveCommunityLegend({})).toEqual([]);
    expect(() => resolveCommunityLegend(null as never)).toThrow(TypeError);
    expect(() => resolveCommunityLegend({ c0: info(1) }, 0)).toThrow(TypeError);
  });
});
