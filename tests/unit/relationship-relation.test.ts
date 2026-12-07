import { describe, expect, it } from 'vitest';

import {
  convertGraphifyGraph,
  convertGraphifyGraphDetailed,
} from '../../src/main/services/graphify-import';
import type { Relationship, SnapshotV2 } from '../../src/shared/contracts';
import { assertSafeSnapshot } from '../../src/shared/safety';
import { validateSnapshotV2 } from '../../src/shared/schema';

const FIXED_TIME = '2026-07-18T03:15:00.000Z';

function codeFileNode(id: string, label: string, sourceFile: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    label,
    file_type: 'code',
    source_file: sourceFile,
    source_location: 'L1',
    _origin: 'ast',
    community: 7,
    norm_label: label.toLowerCase(),
    ...extra,
  };
}

function link(
  source: string,
  target: string,
  relation: string,
  confidence = 'EXTRACTED',
  extra: Record<string, unknown> = {},
) {
  return {
    source,
    target,
    relation,
    confidence,
    weight: 1,
    source_file: 'src/main.ts',
    source_location: 'L3',
    _origin: 'ast',
    ...extra,
  };
}

/**
 * Covers every relation flavour seen in the real corpus plus a module→file
 * `contains` that stays a legal SnapshotV2 contains tuple.
 */
function relationGraph() {
  return {
    directed: true,
    multigraph: false,
    graph: {},
    nodes: [
      codeFileNode('src_main', 'main.ts', 'src/main.ts'),
      codeFileNode('src_main_boot', 'boot()', 'src/main.ts', { source_location: 'L3' }),
      codeFileNode('src_lib', 'lib.ts', 'src/lib.ts'),
      codeFileNode('src_lib_helper', 'helper', 'src/lib.ts', { source_location: 'L9' }),
      codeFileNode('docs_readme', 'README.md', 'README.md', { file_type: 'doc' }),
    ],
    links: [
      link('src_main_boot', 'src_main', 'contains'), // module→file: stays contains
      link('src_main', 'src_main_boot', 'contains'), // file→module: demoted to references
      link('src_main', 'src_lib', 'imports'),
      link('src_main', 'src_lib_helper', 'imports_from'),
      link('src_main_boot', 'src_lib_helper', 'calls'),
      link('src_main_boot', 'src_lib_helper', 'indirect_call', 'INFERRED', { source_location: 'L5' }),
      link('src_main_boot', 'src_lib_helper', 'method', 'EXTRACTED', { source_location: 'L6' }),
      link('src_lib', 'docs_readme', 're_exports'),
      link('src_lib_helper', 'src_main_boot', 'inherits'),
      link('src_lib_helper', 'src_main_boot', 'implements', 'INFERRED', { source_location: 'L7' }),
    ],
    hyperedges: [],
    built_at_commit: 'deadbeef'.repeat(5),
  };
}

function withRelation(snapshot: SnapshotV2, relation: unknown): SnapshotV2 {
  const clone = JSON.parse(JSON.stringify(snapshot)) as SnapshotV2;
  const target = clone.relationships.find((relationship) => relationship.type === 'references');
  if (!target) throw new Error('no references relationship in fixture snapshot');
  if (relation === undefined) {
    delete (target as Partial<Relationship>).relation;
  } else {
    (target as Relationship).relation = relation as string;
  }
  return clone;
}

describe('Relationship.relation — schema validation (P2.3 foundation)', () => {
  const base = convertGraphifyGraph(relationGraph(), { generatedAt: FIXED_TIME });

  it('accepts a valid lowercase-snake relation and keeps it optional', () => {
    expect(() => validateSnapshotV2(withRelation(base, 'imports_from'))).not.toThrow();
    expect(() => validateSnapshotV2(withRelation(base, 'contains'))).not.toThrow();
    expect(() => validateSnapshotV2(withRelation(base, undefined))).not.toThrow();
    const accepted = validateSnapshotV2(withRelation(base, 're_exports'));
    const edge = accepted.relationships.find((relationship) => relationship.relation !== undefined);
    expect(edge?.relation).toBe('re_exports');
  });

  it.each([
    ['UPPERCASE', 'Imports'],
    ['spaces', 'imports from'],
    ['hyphens', 'imports-from'],
    ['digits', 'calls2'],
    ['over 64 chars', 'a'.repeat(65)],
    ['empty string', ''],
  ])('rejects an invalid relation (%s)', (_label, relation) => {
    expect(() => validateSnapshotV2(withRelation(base, relation))).toThrow(TypeError);
  });

  it.each([
    ['a number', 7],
    ['null', null],
    ['an object', { value: 'imports' }],
    ['an array', ['imports']],
    ['a boolean', true],
  ])('rejects a non-string relation (%s)', (_label, relation) => {
    expect(() => validateSnapshotV2(withRelation(base, relation))).toThrow(TypeError);
  });

  it('accepts a 64-character boundary relation', () => {
    expect(() => validateSnapshotV2(withRelation(base, 'a'.repeat(64)))).not.toThrow();
  });
});

describe('Relationship.relation — sanitizer gate', () => {
  it('passes assertSafeSnapshot byte-for-byte with relation present', () => {
    const snapshot = convertGraphifyGraph(relationGraph(), { generatedAt: FIXED_TIME });
    expect(snapshot.relationships.some((relationship) => relationship.relation === 'imports_from')).toBe(true);

    const bytes = assertSafeSnapshot(snapshot);
    const reparsed = JSON.parse(bytes.toString('utf8')) as SnapshotV2;
    expect(reparsed.relationships).toEqual(snapshot.relationships);
    const relation = reparsed.relationships.find((relationship) => relationship.relation === 'imports_from');
    expect(relation?.relation).toBe('imports_from');
    // re-serializing the reparse is stable: relation survives the round trip untouched
    expect(assertSafeSnapshot(reparsed).equals(bytes)).toBe(true);
  });
});

describe('graphify-import converter — per-edge relation', () => {
  it('stamps every imported edge with its original graphify relation', () => {
    const { snapshot } = convertGraphifyGraphDetailed(relationGraph(), { generatedAt: FIXED_TIME });
    const imported = snapshot.relationships.filter((relationship) => (
      relationship.type === 'references' || relationship.source.startsWith('module:')
    ));
    expect(imported.length).toBeGreaterThan(0);
    const relations = imported.map((relationship) => relationship.relation).sort();
    expect(relations).toEqual([
      'calls',
      'contains', // file→module demoted to references keeps relation 'contains'
      'contains', // module→file stays a legal contains tuple, still relation 'contains'
      'implements',
      'imports',
      'imports_from',
      'indirect_call',
      'inherits',
      'method',
      're_exports',
    ]);
  });

  it("keeps relation='contains' on contains-legal edges (module→file and skeleton)", () => {
    const snapshot = convertGraphifyGraph(relationGraph(), { generatedAt: FIXED_TIME });
    const containsEdges = snapshot.relationships.filter((relationship) => relationship.type === 'contains');
    expect(containsEdges.length).toBeGreaterThan(0);
    for (const edge of containsEdges) {
      expect(edge.relation).toBe('contains');
    }
    // owner→domain and domain→repository skeleton edges included
    const owner = snapshot.entities.find((entity) => entity.type === 'owner');
    const skeletonEdge = containsEdges.find((edge) => edge.source === owner?.id);
    expect(skeletonEdge?.relation).toBe('contains');
  });

  it('keeps output deterministic with relation stamps', () => {
    const first = convertGraphifyGraphDetailed(relationGraph(), { generatedAt: FIXED_TIME });
    const second = convertGraphifyGraphDetailed(relationGraph(), { generatedAt: FIXED_TIME });
    expect(JSON.stringify(first.snapshot)).toBe(JSON.stringify(second.snapshot));
    expect(JSON.stringify(first.stats)).toBe(JSON.stringify(second.stats));
    expect(assertSafeSnapshot(first.snapshot).equals(assertSafeSnapshot(second.snapshot))).toBe(true);
  });

  it('keeps the aggregated relation histogram in coverage.note unchanged', () => {
    const { snapshot, stats } = convertGraphifyGraphDetailed(relationGraph(), { generatedAt: FIXED_TIME });
    expect(stats.relations).toEqual({
      contains: 2,
      imports: 1,
      imports_from: 1,
      calls: 1,
      indirect_call: 1,
      method: 1,
      re_exports: 1,
      inherits: 1,
      implements: 1,
    });
    const note = Object.values(snapshot.coverage)[0]?.note ?? '';
    expect(note).toContain('imports_from=1');
    expect(note).toContain('contains→references: 1');
  });
});
