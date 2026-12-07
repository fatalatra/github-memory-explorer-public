import type { LayoutName, Point, SnapshotV2 } from '../../shared/contracts';
import { toImmutableReadonlySet } from './neighborhood';

type LayoutMap = Readonly<Record<string, Readonly<Point>>>;

const LAYOUT_NAMES = Object.freeze([
  'galaxy',
  'blueprint',
  'chronicle',
] as const satisfies readonly LayoutName[]);

function sortedIds(layout: Record<string, Point>): string[] {
  return Object.keys(layout).sort();
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function copyLayout(name: LayoutName, value: Record<string, Point>, ids: readonly string[]): LayoutMap {
  const copied: Record<string, Readonly<Point>> = {};
  for (const id of ids) {
    const point = value[id];
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      throw new TypeError(`layout ${name} must contain a finite point for ${id}`);
    }
    copied[id] = Object.freeze({ x: point.x, y: point.y });
  }
  return Object.freeze(copied);
}

export class LayoutRegistry {
  readonly names: readonly LayoutName[] = LAYOUT_NAMES;

  readonly #ids: ReadonlySet<string>;
  readonly #layouts: Readonly<Record<LayoutName, LayoutMap>>;
  #visibleIds: ReadonlySet<string>;

  constructor(layouts: SnapshotV2['layouts'], expectedEntityIds?: Iterable<string>) {
    if (!layouts || typeof layouts !== 'object') throw new TypeError('layouts must be an object');
    const names = Object.keys(layouts).sort();
    const expectedNames = [...LAYOUT_NAMES].sort();
    if (!sameIds(names, expectedNames)) {
      throw new TypeError('layouts must contain exactly galaxy, blueprint, and chronicle');
    }
    const ids = sortedIds(layouts.galaxy ?? {});
    for (const name of LAYOUT_NAMES) {
      const layout = layouts[name];
      if (!layout || typeof layout !== 'object' || !sameIds(sortedIds(layout), ids)) {
        throw new TypeError('all named layouts must contain exactly the same entity ids');
      }
    }
    this.#ids = toImmutableReadonlySet(ids);
    this.#visibleIds = this.#ids;
    this.#layouts = Object.freeze({
      galaxy: copyLayout('galaxy', layouts.galaxy, ids),
      blueprint: copyLayout('blueprint', layouts.blueprint, ids),
      chronicle: copyLayout('chronicle', layouts.chronicle, ids),
    });
    Object.freeze(this.names);
    if (expectedEntityIds !== undefined) this.assertExactEntityIds(expectedEntityIds);
  }

  get(name: LayoutName, id: string): Readonly<Point> {
    const point = this.#layouts[name]?.[id];
    if (!point) throw new TypeError(`layout ${name} has no entity id ${id}`);
    return point;
  }

  getLayout(name: LayoutName): LayoutMap {
    const layout = this.#layouts[name];
    if (!layout) throw new TypeError(`unknown layout ${String(name)}`);
    return layout;
  }

  has(id: string): boolean {
    return this.#ids.has(id);
  }

  getEntityIds(): ReadonlySet<string> {
    return this.#ids;
  }

  assertExactEntityIds(entityIds: Iterable<string>): void {
    const actualIds = [...entityIds].sort();
    const layoutIds = [...this.#ids];
    if (!sameIds(actualIds, layoutIds)) {
      throw new TypeError('layout entity ids must exactly match graph entity ids');
    }
  }

  setVisible(ids: ReadonlySet<string>): void {
    for (const id of ids) {
      if (!this.#ids.has(id)) throw new TypeError(`unknown entity id ${id}`);
    }
    this.#visibleIds = toImmutableReadonlySet(ids);
  }

  getVisible(): ReadonlySet<string> {
    return this.#visibleIds;
  }
}
