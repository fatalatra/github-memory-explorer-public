import { describe, expect, it } from 'vitest';
import type { Entity, Relationship } from '../../src/shared/contracts';
import {
  analyzeImportCycles,
  detectImportCycles,
  IMPORT_CYCLE_DEFAULT_LENGTH_BOUND,
  IMPORT_CYCLE_DEFAULT_MAX_CYCLES,
  type ImportCycle,
  type ImportRelationship,
} from '../../src/renderer/graph/cycles';

function makeEntity(id: string, type: Entity['type'], path?: string): Entity {
  const entity: Entity = { id, type, label: id, confidence: 'confirmed', sourceRef: 'test' };
  if (path !== undefined) entity.path = path;
  return entity;
}

function makeImport(id: string, source: string, target: string, relation = 'imports'): ImportRelationship {
  return {
    id,
    source,
    target,
    type: 'references',
    confidence: 'confirmed',
    sourceRef: 'test',
    relation,
  };
}

function cycleFiles(cycles: readonly ImportCycle[]): string[][] {
  return cycles.map((cycle) => [...cycle.files]);
}

function cycleEdgeIds(cycle: ImportCycle): string[] {
  return cycle.edges.map((edge) => edge.id);
}

/** Deterministic LCG shuffle: same seed → same permutation, different from input order. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const result = [...items];
  let state = seed;
  for (let index = result.length - 1; index > 0; index -= 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    const swap = state % (index + 1);
    [result[index], result[swap]] = [result[swap]!, result[index]!];
  }
  return result;
}

describe('detectImportCycles', () => {
  it('finds a simple A→B→A file cycle with an explicit edge set and stats', () => {
    const entities = [
      makeEntity('f-a', 'file', 'src/a.ts'),
      makeEntity('f-b', 'file', 'src/b.ts'),
    ];
    const relationships = [
      makeImport('e-ab', 'f-a', 'f-b'),
      makeImport('e-ba', 'f-b', 'f-a'),
    ];

    const analysis = analyzeImportCycles(entities, relationships);

    expect(cycleFiles(analysis.cycles)).toEqual([['src/a.ts', 'src/b.ts']]);
    const [cycle] = analysis.cycles;
    expect(cycle!.length).toBe(2);
    expect(cycleEdgeIds(cycle!)).toEqual(['e-ab', 'e-ba']);
    expect(cycle!.edges[0]).toEqual({ id: 'e-ab', sourceId: 'f-a', targetId: 'f-b' });
    expect(cycle!.edges[1]).toEqual({ id: 'e-ba', sourceId: 'f-b', targetId: 'f-a' });
    expect(analysis.stats).toEqual({
      filesWithImports: 2,
      importEdges: 2,
      cyclesFound: 1,
      truncated: false,
    });
    expect(Object.isFrozen(analysis)).toBe(true);
    expect(Object.isFrozen(analysis.cycles)).toBe(true);
    expect(Object.isFrozen(cycle)).toBe(true);
    expect(Object.isFrozen(cycle!.files)).toBe(true);
    expect(Object.isFrozen(cycle!.edges)).toBe(true);
    // detectImportCycles is the cycles-only view of the same analysis.
    expect(detectImportCycles(entities, relationships)).toEqual(analysis.cycles);
  });

  it('returns no cycles for a plain chain A→B→C', () => {
    const entities = [
      makeEntity('f-a', 'file', 'src/a.ts'),
      makeEntity('f-b', 'file', 'src/b.ts'),
      makeEntity('f-c', 'file', 'src/c.ts'),
    ];
    const relationships = [
      makeImport('e-ab', 'f-a', 'f-b'),
      makeImport('e-bc', 'f-b', 'f-c'),
    ];

    const analysis = analyzeImportCycles(entities, relationships);

    expect(analysis.cycles).toEqual([]);
    expect(analysis.stats).toEqual({
      filesWithImports: 3,
      importEdges: 2,
      cyclesFound: 0,
      truncated: false,
    });
  });

  it('finds two cycles sharing one node, sorted deterministically', () => {
    const entities = [
      makeEntity('f-a', 'file', 'src/a.ts'),
      makeEntity('f-b', 'file', 'src/b.ts'),
      makeEntity('f-c', 'file', 'src/c.ts'),
    ];
    const relationships = [
      makeImport('e-ab', 'f-a', 'f-b'),
      makeImport('e-ba', 'f-b', 'f-a'),
      makeImport('e-ac', 'f-a', 'f-c'),
      makeImport('e-ca', 'f-c', 'f-a'),
    ];

    const cycles = detectImportCycles(entities, relationships);

    expect(cycleFiles(cycles)).toEqual([
      ['src/a.ts', 'src/b.ts'],
      ['src/a.ts', 'src/c.ts'],
    ]);
  });

  it('applies the length bound: a 6-cycle needs lengthBound 6, a 5-cycle passes by default', () => {
    expect(IMPORT_CYCLE_DEFAULT_LENGTH_BOUND).toBe(5);
    const longEntities = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) =>
      makeEntity(`f-${name}`, 'file', `src/${name}.ts`));
    const longRelationships = [
      makeImport('e-ab', 'f-a', 'f-b'),
      makeImport('e-bc', 'f-b', 'f-c'),
      makeImport('e-cd', 'f-c', 'f-d'),
      makeImport('e-de', 'f-d', 'f-e'),
      makeImport('e-ef', 'f-e', 'f-f'),
      makeImport('e-fa', 'f-f', 'f-a'),
    ];

    expect(detectImportCycles(longEntities, longRelationships)).toEqual([]);
    expect(detectImportCycles(longEntities, longRelationships, { lengthBound: 6 })).toHaveLength(1);

    const fiveEntities = longEntities.slice(0, 5);
    const fiveRelationships = [
      ...longRelationships.slice(0, 4),
      makeImport('e-ea', 'f-e', 'f-a'),
    ];
    const fiveCycles = detectImportCycles(fiveEntities, fiveRelationships);
    expect(cycleFiles(fiveCycles)).toEqual([
      ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'],
    ]);
    expect(fiveCycles[0]!.length).toBe(5);
  });

  it('drops entity-level self-loops and collapse-level self-edges', () => {
    const entities = [
      makeEntity('f-a', 'file', 'src/a.ts'),
      makeEntity('m-a', 'module', 'src/a.ts'), // symbol inside the same file
    ];
    const relationships = [
      makeImport('e-self', 'f-a', 'f-a'),
      makeImport('e-collapsed', 'm-a', 'f-a'),
    ];

    const analysis = analyzeImportCycles(entities, relationships);

    expect(analysis.cycles).toEqual([]);
    expect(analysis.stats.importEdges).toBe(0);
    expect(analysis.stats.filesWithImports).toBe(0);
  });

  it('collapses module and artifact symbols into their files across all import relations', () => {
    const entities = [
      makeEntity('m-1', 'module', 'src/a.ts'),
      makeEntity('m-2', 'module', 'src/b.ts'),
      makeEntity('f-a', 'file', 'src/a.ts'),
      makeEntity('doc-c', 'artifact', 'docs/c.md'),
    ];
    const relationships = [
      makeImport('e-12', 'm-1', 'm-2', 'imports_from'),
      makeImport('e-21', 'm-2', 'm-1', 're_exports'),
      makeImport('e-fc', 'f-a', 'doc-c', 'imports'),
      makeImport('e-cf', 'doc-c', 'f-a', 'imports'),
    ];

    const cycles = detectImportCycles(entities, relationships);

    expect(cycleFiles(cycles)).toEqual([
      ['docs/c.md', 'src/a.ts'],
      ['src/a.ts', 'src/b.ts'],
    ]);
    const modulesCycle = cycles.find((cycle) => cycle.files[1] === 'src/b.ts')!;
    expect(cycleEdgeIds(modulesCycle)).toEqual(['e-12', 'e-21']);
    expect(modulesCycle.edges[0]).toEqual({ id: 'e-12', sourceId: 'm-1', targetId: 'm-2' });
  });

  it('includes every parallel import edge of a step, sorted by relationship id', () => {
    const entities = [
      makeEntity('m-1', 'module', 'src/a.ts'),
      makeEntity('m-2', 'module', 'src/a.ts'),
      makeEntity('f-b', 'file', 'src/b.ts'),
    ];
    const relationships = [
      makeImport('e-ab-2', 'm-2', 'f-b'),
      makeImport('e-ba', 'f-b', 'm-1'),
      makeImport('e-ab-1', 'm-1', 'f-b', 'imports_from'),
    ];

    const [cycle] = detectImportCycles(entities, relationships);

    expect(cycle!.files).toEqual(['src/a.ts', 'src/b.ts']);
    expect(cycleEdgeIds(cycle!)).toEqual(['e-ab-1', 'e-ab-2', 'e-ba']);
  });

  it('truncates to the top maxCycles (default 20) and reports the totals', () => {
    expect(IMPORT_CYCLE_DEFAULT_MAX_CYCLES).toBe(20);
    const entities: Entity[] = [];
    const relationships: ImportRelationship[] = [];
    for (let index = 0; index < 25; index += 1) {
      const prefix = `src/c${String(index).padStart(2, '0')}`;
      entities.push(makeEntity(`f-${index}a`, 'file', `${prefix}-a.ts`));
      entities.push(makeEntity(`f-${index}b`, 'file', `${prefix}-b.ts`));
      relationships.push(makeImport(`e-${index}-ab`, `f-${index}a`, `f-${index}b`));
      relationships.push(makeImport(`e-${index}-ba`, `f-${index}b`, `f-${index}a`));
    }

    const analysis = analyzeImportCycles(entities, relationships);

    expect(analysis.cycles).toHaveLength(20);
    expect(analysis.stats.cyclesFound).toBe(25);
    expect(analysis.stats.truncated).toBe(true);
    expect(analysis.stats.importEdges).toBe(50);
    // Truncation keeps the lexicographically smallest cycles, in order.
    expect(analysis.cycles[0]!.files[0]).toBe('src/c00-a.ts');
    expect(analysis.cycles[19]!.files[0]).toBe('src/c19-a.ts');

    const limited = analyzeImportCycles(entities, relationships, { maxCycles: 3 });
    expect(limited.cycles).toHaveLength(3);
    expect(limited.stats.cyclesFound).toBe(25);
    expect(limited.stats.truncated).toBe(true);
  });

  it('is deterministic under shuffled input order', () => {
    const entities = [
      makeEntity('f-a', 'file', 'src/a.ts'),
      makeEntity('f-b', 'file', 'src/b.ts'),
      makeEntity('f-c', 'file', 'src/c.ts'),
      makeEntity('f-d', 'file', 'src/d.ts'),
      makeEntity('m-b', 'module', 'src/b.ts'),
    ];
    const relationships = [
      makeImport('e-ab', 'f-a', 'f-b'),
      makeImport('e-bc', 'f-b', 'f-c'),
      makeImport('e-ca', 'f-c', 'f-a'),
      makeImport('e-bd', 'm-b', 'f-d', 're_exports'),
      makeImport('e-db', 'f-d', 'f-b', 'imports_from'),
      makeImport('e-ad', 'f-a', 'f-d'),
    ];

    const expected = analyzeImportCycles(entities, relationships);
    const actual = analyzeImportCycles(shuffled(entities, 42), shuffled(relationships, 7));

    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    expect(cycleFiles(actual.cycles)).toEqual([
      ['src/a.ts', 'src/b.ts', 'src/c.ts'],
      ['src/a.ts', 'src/d.ts', 'src/b.ts', 'src/c.ts'],
      ['src/b.ts', 'src/d.ts'],
    ]);
  });

  it('finds nothing when relationships carry no relation (native git snapshot)', () => {
    const entities = [
      makeEntity('f-a', 'file', 'src/a.ts'),
      makeEntity('f-b', 'file', 'src/b.ts'),
    ];
    const nativeRelationships: Relationship[] = [
      { id: 'e-ab', source: 'f-a', target: 'f-b', type: 'references', confidence: 'confirmed', sourceRef: 'test' },
      { id: 'e-ba', source: 'f-b', target: 'f-a', type: 'references', confidence: 'confirmed', sourceRef: 'test' },
    ];

    const analysis = analyzeImportCycles(entities, nativeRelationships);

    expect(analysis.cycles).toEqual([]);
    expect(analysis.stats).toEqual({
      filesWithImports: 0,
      importEdges: 0,
      cyclesFound: 0,
      truncated: false,
    });
  });

  it('ignores non-import relations like calls', () => {
    const entities = [
      makeEntity('m-1', 'module', 'src/a.ts'),
      makeEntity('m-2', 'module', 'src/b.ts'),
    ];
    const relationships = [
      makeImport('e-12', 'm-1', 'm-2', 'calls'),
      makeImport('e-21', 'm-2', 'm-1', 'calls'),
    ];

    expect(detectImportCycles(entities, relationships)).toEqual([]);
  });

  it('rejects invalid options', () => {
    const entities = [makeEntity('f-a', 'file', 'src/a.ts')];
    expect(() => detectImportCycles(entities, [], { lengthBound: 0 })).toThrow(TypeError);
    expect(() => detectImportCycles(entities, [], { lengthBound: 2.5 })).toThrow(TypeError);
    expect(() => detectImportCycles(entities, [], { maxCycles: 0 })).toThrow(TypeError);
  });
});
