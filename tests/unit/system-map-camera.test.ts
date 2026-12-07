import { describe, expect, it } from 'vitest';
import { systemMapDetailLevel } from '../../src/renderer/modes/system-map-layout';
import {
  clampSystemMapCamera,
  fitSystemMapCamera,
  zoomSystemMapCameraAt,
  type SystemMapCameraSnapshot,
} from '../../src/renderer/modes/system-map-camera';

describe('System Map camera', () => {
  it('zooms toward the pointer without moving the pointed world coordinate', () => {
    const before: SystemMapCameraSnapshot = { x: 100, y: 50, scale: 0.8, userControlled: false };
    const after = zoomSystemMapCameraAt(before, 1.25, { x: 420, y: 260 });
    expect((420 - before.x) / before.scale).toBeCloseTo((420 - after.x) / after.scale, 6);
    expect((260 - before.y) / before.scale).toBeCloseTo((260 - after.y) / after.scale, 6);
    expect(after.userControlled).toBe(true);
  });

  it('fits complete world bounds inside the viewport', () => {
    const fitted = fitSystemMapCamera(
      { x: -100, y: -100, width: 2000, height: 1200 },
      { width: 1200, height: 720 },
    );
    expect(fitted.scale).toBeCloseTo(0.52, 2);
    expect(fitted.x).toBeCloseTo(132, 0);
    expect(fitted.y).toBeCloseTo(100, 0);
    expect(fitted.userControlled).toBe(false);
  });

  it('clamps scale and maps camera scale to semantic detail levels', () => {
    const camera = clampSystemMapCamera(
      { x: 0, y: 0, scale: 99, userControlled: true },
      { x: -100, y: -100, width: 2000, height: 1200 },
      { width: 1200, height: 720 },
    );
    expect(camera.scale).toBe(2.6);
    expect(systemMapDetailLevel(0.6)).toBe('overview');
    expect(systemMapDetailLevel(0.9)).toBe('branches');
    expect(systemMapDetailLevel(1.7)).toBe('details');
  });
});
