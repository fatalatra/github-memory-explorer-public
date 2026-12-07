import type { NodeDisplayData } from 'sigma/types';

export interface LabelViewport {
  readonly width: number;
  readonly height: number;
}

export interface LabelGeometry {
  readonly x: number;
  readonly y: number;
  readonly nodeSize: number;
  readonly labelWidth: number;
  readonly labelHeight: number;
}

export interface GraphLabelCandidate extends LabelGeometry {
  readonly id: string;
  readonly priority: number;
  readonly required?: boolean;
}

export interface GraphLabelNodeObstacle {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

export interface GraphLabelPlacement {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly side: 'left' | 'right';
}

export interface GraphLabelSelectionOptions {
  readonly edgePadding?: number;
  readonly collisionPadding?: number;
  readonly maximumLabels?: number;
  readonly nodeObstacles?: readonly GraphLabelNodeObstacle[];
}

interface LabelDrawingSettings {
  readonly labelSize: number;
  readonly labelFont: string;
  readonly labelWeight: string;
  readonly labelColor: { readonly color?: string };
}

const LABEL_GAP = 5;
const DEFAULT_EDGE_PADDING = 8;
const DEFAULT_COLLISION_PADDING = 7;

function assertFinitePositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive finite number`);
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  if (maximum < minimum) return minimum;
  return Math.max(minimum, Math.min(maximum, value));
}

export function placeGraphLabel(
  geometry: LabelGeometry,
  viewport: LabelViewport,
  edgePadding = DEFAULT_EDGE_PADDING,
): GraphLabelPlacement {
  assertFinitePositive(viewport.width, 'viewport width');
  assertFinitePositive(viewport.height, 'viewport height');
  assertFinitePositive(geometry.labelWidth, 'label width');
  assertFinitePositive(geometry.labelHeight, 'label height');
  if (!Number.isFinite(geometry.x) || !Number.isFinite(geometry.y)) {
    throw new TypeError('label coordinates must be finite');
  }
  if (!Number.isFinite(geometry.nodeSize) || geometry.nodeSize < 0) {
    throw new TypeError('node size must be a finite non-negative number');
  }
  if (!Number.isFinite(edgePadding) || edgePadding < 0) {
    throw new TypeError('edge padding must be a finite non-negative number');
  }

  const maximumX = Math.max(edgePadding, viewport.width - edgePadding - geometry.labelWidth);
  const rightX = geometry.x + geometry.nodeSize + LABEL_GAP;
  const leftX = geometry.x - geometry.nodeSize - LABEL_GAP - geometry.labelWidth;
  const rightFits = rightX + geometry.labelWidth <= viewport.width - edgePadding;
  const leftFits = leftX >= edgePadding;
  const side = rightFits || !leftFits ? 'right' : 'left';
  const preferredX = side === 'right' ? rightX : leftX;
  const x = clamp(preferredX, edgePadding, maximumX);
  const maximumY = Math.max(edgePadding, viewport.height - edgePadding - geometry.labelHeight);
  const y = clamp(geometry.y - geometry.labelHeight / 2, edgePadding, maximumY);

  return Object.freeze({
    x,
    y,
    width: Math.min(geometry.labelWidth, Math.max(0, viewport.width - edgePadding * 2)),
    height: Math.min(geometry.labelHeight, Math.max(0, viewport.height - edgePadding * 2)),
    side,
  });
}

function boxesIntersect(
  left: GraphLabelPlacement,
  right: GraphLabelPlacement,
  padding: number,
): boolean {
  return left.x < right.x + right.width + padding
    && left.x + left.width + padding > right.x
    && left.y < right.y + right.height + padding
    && left.y + left.height + padding > right.y;
}

function boxIntersectsNode(
  box: GraphLabelPlacement,
  obstacle: GraphLabelNodeObstacle,
  padding: number,
): boolean {
  const nearestX = clamp(obstacle.x, box.x - padding, box.x + box.width + padding);
  const nearestY = clamp(obstacle.y, box.y - padding, box.y + box.height + padding);
  const x = obstacle.x - nearestX;
  const y = obstacle.y - nearestY;
  return x * x + y * y < obstacle.radius * obstacle.radius;
}

export function selectGraphLabelIds(
  candidates: readonly GraphLabelCandidate[],
  viewport: LabelViewport,
  options: GraphLabelSelectionOptions = {},
): ReadonlySet<string> {
  const edgePadding = options.edgePadding ?? DEFAULT_EDGE_PADDING;
  const collisionPadding = options.collisionPadding ?? DEFAULT_COLLISION_PADDING;
  const maximumLabels = options.maximumLabels ?? candidates.length;
  const nodeObstacles = options.nodeObstacles ?? [];
  if (!Number.isSafeInteger(maximumLabels) || maximumLabels < 0) {
    throw new TypeError('maximum labels must be a non-negative safe integer');
  }
  if (!Number.isFinite(collisionPadding) || collisionPadding < 0) {
    throw new TypeError('collision padding must be a finite non-negative number');
  }

  const accepted = new Set<string>();
  const boxes: GraphLabelPlacement[] = [];
  const ordered = [...candidates].sort((left, right) => (
    left.priority - right.priority || left.id.localeCompare(right.id, 'en-US')
  ));
  for (const candidate of ordered) {
    if (accepted.size >= maximumLabels || accepted.has(candidate.id)) continue;
    const box = placeGraphLabel(candidate, viewport, edgePadding);
    const crossesLabel = boxes.some((existing) => boxesIntersect(existing, box, collisionPadding));
    const crossesNode = nodeObstacles.some((obstacle) => (
      obstacle.id !== candidate.id && boxIntersectsNode(box, obstacle, collisionPadding)
    ));
    if (!candidate.required && (crossesLabel || crossesNode)) continue;
    accepted.add(candidate.id);
    boxes.push(box);
  }
  return accepted;
}

export function estimateGraphLabelWidth(label: string, fontSize: number): number {
  assertFinitePositive(fontSize, 'font size');
  const glyphUnits = [...label].reduce((total, character) => {
    if (/\s/u.test(character)) return total + 0.34;
    if (/[ilI1|.,'`]/u.test(character)) return total + 0.34;
    if (/[MW@%]/u.test(character)) return total + 0.9;
    if (/[A-Z]/u.test(character)) return total + 0.68;
    return total + 0.58;
  }, 0);
  return Math.max(fontSize, glyphUnits * fontSize + 2);
}

function canvasViewport(context: CanvasRenderingContext2D): LabelViewport {
  const canvas = context.canvas;
  const rectangle = typeof canvas.getBoundingClientRect === 'function'
    ? canvas.getBoundingClientRect()
    : undefined;
  const width = canvas.clientWidth || rectangle?.width || canvas.width;
  const height = canvas.clientHeight || rectangle?.height || canvas.height;
  return { width, height };
}

export function drawViewportSafeNodeLabel(
  context: CanvasRenderingContext2D,
  data: Pick<NodeDisplayData, 'x' | 'y' | 'size' | 'label' | 'color'>,
  settings: LabelDrawingSettings,
): void {
  if (typeof data.label !== 'string' || data.label.length === 0) return;
  context.save();
  context.font = `${settings.labelWeight} ${settings.labelSize}px ${settings.labelFont}`;
  const width = context.measureText(data.label).width;
  const placement = placeGraphLabel({
    x: data.x,
    y: data.y,
    nodeSize: data.size,
    labelWidth: Math.max(1, width),
    labelHeight: settings.labelSize,
  }, canvasViewport(context));
  context.fillStyle = settings.labelColor.color ?? data.color;
  context.textBaseline = 'middle';
  context.fillText(data.label, placement.x, placement.y + placement.height / 2);
  context.restore();
}
