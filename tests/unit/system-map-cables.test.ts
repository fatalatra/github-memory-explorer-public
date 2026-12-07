import { describe, expect, it } from 'vitest';
import { orthogonalCable } from '../../src/renderer/modes/system-map-cables';

describe('System Map cables', () => {
  it('meets the facing card sides without protruding stubs', () => {
    const source = { x: 500, y: 330, width: 260, height: 170 };
    const target = { x: 190, y: 160, width: 230, height: 92 };
    const cable = orthogonalCable(source, target);

    expect(cable.points[0]).toEqual({ x: source.x - source.width / 2, y: source.y });
    expect(cable.points.at(-1)).toEqual({ x: target.x + target.width / 2, y: target.y });
    expect(cable.points.every((point) => (
      point.x >= target.x - target.width / 2 && point.x <= source.x + source.width / 2
      && point.y >= target.y - target.height / 2 && point.y <= source.y + source.height / 2
    ))).toBe(true);
  });

  it('routes every segment orthogonally', () => {
    const cable = orthogonalCable(
      { x: 500, y: 330, width: 260, height: 170 },
      { x: 810, y: 500, width: 230, height: 92 },
    );

    expect(cable.points.slice(1).every((point, index) => (
      point.x === cable.points[index].x || point.y === cable.points[index].y
    ))).toBe(true);
  });
});
