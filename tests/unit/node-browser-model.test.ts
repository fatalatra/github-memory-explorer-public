import { describe, expect, it } from 'vitest';
import {
  isInternalEntityLabel,
  orderBrowserEntities,
  partitionInternalEntities,
} from '../../src/renderer/components/node-browser-model';
import type { Entity, EntityType } from '../../src/shared/contracts';

function entity(id: string, type: EntityType, label: string): Entity {
  return { id, type, label, confidence: 'confirmed', sourceRef: `source:${id}` } as Entity;
}

describe('node browser model', () => {
  it('flags internal implementation symbols leaked from code graphs', () => {
    expect(isInternalEntityLabel('.#animateCamera()')).toBe(true);
    expect(isInternalEntityLabel('.#apply()')).toBe(true);
    expect(isInternalEntityLabel('.[Symbol.iterator]()')).toBe(true);
    expect(isInternalEntityLabel('.settings')).toBe(false);
    expect(isInternalEntityLabel('#private-field')).toBe(false);
    expect(isInternalEntityLabel('animateCamera()')).toBe(false);
    expect(isInternalEntityLabel('App.tsx')).toBe(false);
    expect(isInternalEntityLabel('')).toBe(false);
  });

  it('partitions internal nodes away from regular entities', () => {
    const entities = [
      entity('module:1', 'module', '.#animateCamera()'),
      entity('file:1', 'file', 'App.tsx'),
      entity('module:2', 'module', '.[Symbol.iterator]()'),
      entity('repository:1', 'repository', 'github-memory-explorer'),
    ];
    const { regular, internal } = partitionInternalEntities(entities);
    expect(regular.map((item) => item.id)).toEqual(['file:1', 'repository:1']);
    expect(internal.map((item) => item.id)).toEqual(['module:1', 'module:2']);
    // Empty input stays empty.
    const empty = partitionInternalEntities([]);
    expect(empty.regular).toHaveLength(0);
    expect(empty.internal).toHaveLength(0);
  });

  it('orders repositories and domains first, code content alphabetically, activity last', () => {
    const entities = [
      entity('bucket:2', 'activityBucket', '2026-05 · 19 commits'),
      entity('file:2', 'file', 'zeta.ts'),
      entity('repo:1', 'repository', 'signal-platform'),
      entity('module:1', 'module', 'alpha()'),
      entity('bucket:1', 'activityBucket', '2026-04 · 81 commits'),
      entity('domain:1', 'domain', 'Trading'),
      entity('file:1', 'file', 'app.ts'),
      entity('owner:1', 'owner', 'fatalatra'),
      entity('commit:1', 'commit', 'abc1234'),
    ];
    const ordered = orderBrowserEntities(entities);
    expect(ordered.map((item) => item.id)).toEqual([
      'owner:1',
      'domain:1',
      'repo:1',
      'file:1', // app.ts < zeta.ts
      'file:2',
      'module:1',
      'commit:1',
      'bucket:1',
      'bucket:2',
    ]);
  });

  it('breaks group ties alphabetically regardless of input order', () => {
    const left = orderBrowserEntities([
      entity('repo:2', 'repository', 'beta'),
      entity('repo:1', 'repository', 'alpha'),
    ]);
    const right = orderBrowserEntities([
      entity('repo:1', 'repository', 'alpha'),
      entity('repo:2', 'repository', 'beta'),
    ]);
    expect(left.map((item) => item.id)).toEqual(['repo:1', 'repo:2']);
    expect(right.map((item) => item.id)).toEqual(['repo:1', 'repo:2']);
  });
});
