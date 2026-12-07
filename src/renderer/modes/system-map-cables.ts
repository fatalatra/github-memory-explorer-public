export interface SystemMapCableCard {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface OrthogonalCable {
  readonly points: readonly { readonly x: number; readonly y: number }[];
}

function horizontalCable(source: SystemMapCableCard, target: SystemMapCableCard): OrthogonalCable {
  const direction = target.x >= source.x ? 1 : -1;
  const start = Object.freeze({ x: source.x + direction * source.width / 2, y: source.y });
  const end = Object.freeze({ x: target.x - direction * target.width / 2, y: target.y });
  const elbowX = (start.x + end.x) / 2;
  return Object.freeze({ points: Object.freeze([
    start,
    Object.freeze({ x: elbowX, y: start.y }),
    Object.freeze({ x: elbowX, y: end.y }),
    end,
  ]) });
}

function verticalCable(source: SystemMapCableCard, target: SystemMapCableCard): OrthogonalCable {
  const direction = target.y >= source.y ? 1 : -1;
  const start = Object.freeze({ x: source.x, y: source.y + direction * source.height / 2 });
  const end = Object.freeze({ x: target.x, y: target.y - direction * target.height / 2 });
  const elbowY = (start.y + end.y) / 2;
  return Object.freeze({ points: Object.freeze([
    start,
    Object.freeze({ x: start.x, y: elbowY }),
    Object.freeze({ x: end.x, y: elbowY }),
    end,
  ]) });
}

export function orthogonalCable(source: SystemMapCableCard, target: SystemMapCableCard): OrthogonalCable {
  return Math.abs(target.x - source.x) >= Math.abs(target.y - source.y)
    ? horizontalCable(source, target)
    : verticalCable(source, target);
}
