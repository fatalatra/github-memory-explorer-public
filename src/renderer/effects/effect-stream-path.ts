import type { EffectStream } from './effects-types';

export interface EffectStreamPoint {
  readonly x: number;
  readonly y: number;
}

export function effectStreamPath(stream: EffectStream): readonly EffectStreamPoint[] {
  const source = Object.freeze({ x: stream.sourceX, y: stream.sourceY });
  const target = Object.freeze({ x: stream.targetX, y: stream.targetY });
  if (!stream.orthogonal || stream.sourceX === stream.targetX || stream.sourceY === stream.targetY) {
    return Object.freeze([source, target]);
  }
  return Object.freeze([
    source,
    Object.freeze({ x: stream.targetX, y: stream.sourceY }),
    target,
  ]);
}

export function effectStreamPointAtProgress(stream: EffectStream, progress: number): EffectStreamPoint {
  const bounded = Math.max(0, Math.min(1, progress));
  if (!stream.orthogonal) {
    return Object.freeze({
      x: stream.sourceX + (stream.targetX - stream.sourceX) * bounded,
      y: stream.sourceY + (stream.targetY - stream.sourceY) * bounded,
    });
  }
  const horizontal = Math.abs(stream.targetX - stream.sourceX);
  const vertical = Math.abs(stream.targetY - stream.sourceY);
  const length = horizontal + vertical;
  if (length === 0) return Object.freeze({ x: stream.sourceX, y: stream.sourceY });
  const travelled = length * bounded;
  if (travelled <= horizontal && horizontal > 0) {
    return Object.freeze({
      x: stream.sourceX + Math.sign(stream.targetX - stream.sourceX) * travelled,
      y: stream.sourceY,
    });
  }
  return Object.freeze({
    x: stream.targetX,
    y: stream.sourceY + Math.sign(stream.targetY - stream.sourceY) * (travelled - horizontal),
  });
}
