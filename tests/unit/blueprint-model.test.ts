import baseline from '../../resources/baseline-v2.json';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import {
  buildBlueprintRows,
  formatPath,
  type BlueprintColumn,
} from '../../src/renderer/modes/blueprint-model';
import type { Entity, SnapshotV2 } from '../../src/shared/contracts';
import { describe, expect, it } from 'vitest';

const snapshot = baseline as SnapshotV2;
const byLabel = (label: string): Entity => {
  const entity = snapshot.entities.find((candidate) => candidate.label === label);
  if (!entity) throw new Error(`Missing baseline entity ${label}`);
  return entity;
};

function sorted(values: readonly string[]): string[] {
  return [...values].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}

function addSyntheticStructure(): {
  snapshot: SnapshotV2;
  repositoryId: string;
  moduleId: string;
  fileId: string;
  longPath: string;
} {
  const value = structuredClone(snapshot);
  const repository = byLabel('signal-platform');
  const moduleId = 'module:00000000000000000001';
  const fileId = 'file:00000000000000000002';
  const longPath = 'src/renderer/structural/precision/lanes/BlueprintView.tsx';
  value.entities.push(
    {
      id: moduleId,
      type: 'module',
      label: 'renderer',
      confidence: 'confirmed',
      sourceRef: 'source:00000000000000000001',
      repositoryId: repository.id,
      domainId: repository.domainId,
      path: 'src/renderer',
    },
    {
      id: fileId,
      type: 'file',
      label: 'BlueprintView.tsx',
      confidence: 'confirmed',
      sourceRef: 'source:00000000000000000002',
      repositoryId: repository.id,
      domainId: repository.domainId,
      path: longPath,
    },
  );
  value.relationships.push(
    {
      id: 'relationship:00000000000000000001',
      source: repository.id,
      target: moduleId,
      type: 'contains',
      confidence: 'confirmed',
      sourceRef: 'source:00000000000000000003',
    },
    {
      id: 'relationship:00000000000000000002',
      source: moduleId,
      target: fileId,
      type: 'contains',
      confidence: 'confirmed',
      sourceRef: 'source:00000000000000000004',
    },
  );
  for (const layoutName of ['galaxy', 'blueprint', 'chronicle'] as const) {
    value.layouts[layoutName][moduleId] = { x: 220, y: 162 };
    value.layouts[layoutName][fileId] = { x: 660, y: 164 };
  }
  return { snapshot: value, repositoryId: repository.id, moduleId, fileId, longPath };
}

describe('Blueprint structural rows', () => {
  it('expands signal-platform deterministically and collapses all repository children', () => {
    const repository = byLabel('signal-platform');
    const state = createInitialExplorerState();
    const collapsed = buildBlueprintRows(snapshot, { ...state, expandedRepositoryIds: [] });
    const expanded = buildBlueprintRows(snapshot, {
      ...state,
      expandedRepositoryIds: [repository.id],
    });

    expect(collapsed.some((row) => row.parentId === repository.id)).toBe(false);
    expect(expanded.filter((row) => row.repositoryId === repository.id).length).toBeGreaterThan(3);
    expect(expanded.find((row) => row.entityId === repository.id)?.isExpanded).toBe(true);
    expect(expanded.some((row) => row.type === 'activityBucket')).toBe(false);
    expect(expanded.map((row) => row.column)).toEqual(
      [...expanded.map((row) => row.column)].sort((left, right) => left - right),
    );
    for (const column of [0, 1, 2, 3] as const satisfies readonly BlueprintColumn[]) {
      const ids = expanded.filter((row) => row.column === column).map((row) => row.entityId);
      expect(ids).toEqual(sorted(ids));
    }
  });

  it('auto-expands a selected hidden child without changing filters or explicit expansion', () => {
    const artifact = snapshot.entities.find((entity) => entity.type === 'artifact')!;
    const state = createInitialExplorerState({ selectedEntityId: artifact.id });
    const originalFilters = structuredClone(state.filters);
    const rows = buildBlueprintRows(snapshot, state);

    expect(rows.some((row) => row.entityId === artifact.id)).toBe(true);
    expect(rows.find((row) => row.entityId === artifact.repositoryId)?.isExpanded).toBe(true);
    expect(rows.find((row) => row.entityId === artifact.id)?.isSelected).toBe(true);
    expect(state.filters).toEqual(originalFilters);
    expect(state.expandedRepositoryIds).toEqual([]);
  });

  it('uses exact columns and relationship parents for synthetic modules and files', () => {
    const fixture = addSyntheticStructure();
    const rows = buildBlueprintRows(fixture.snapshot, createInitialExplorerState({
      expandedRepositoryIds: [fixture.repositoryId],
    }));
    const repository = fixture.snapshot.entities.find((entity) => entity.id === fixture.repositoryId)!;

    expect(rows.find((row) => row.entityId === repository.domainId)?.column).toBe(0);
    expect(rows.find((row) => row.entityId === fixture.repositoryId)?.column).toBe(1);
    expect(rows.find((row) => row.entityId === fixture.moduleId)).toMatchObject({
      column: 2,
      parentId: fixture.repositoryId,
      repositoryId: fixture.repositoryId,
    });
    expect(rows.find((row) => row.entityId === fixture.fileId)).toMatchObject({
      column: 3,
      parentId: fixture.moduleId,
      repositoryId: fixture.repositoryId,
    });
  });

  it('applies repository and type filters while retaining only required structural anchors', () => {
    const repository = byLabel('signal-platform');
    const state = createInitialExplorerState({
      expandedRepositoryIds: [repository.id],
      filters: { repositories: [repository.id], types: ['artifact'] },
    });
    const before = structuredClone(state.filters);
    const rows = buildBlueprintRows(snapshot, state);

    expect(rows.filter((row) => row.type === 'repository').map((row) => row.entityId))
      .toEqual([repository.id]);
    expect(rows.filter((row) => row.column === 3).every((row) => row.type === 'artifact')).toBe(true);
    expect(rows.some((row) => row.type === 'commit')).toBe(false);
    expect(rows.find((row) => row.entityId === repository.domainId)?.type).toBe('domain');
    expect(state.filters).toEqual(before);
  });

  it('retains a module anchor when a type filter reveals its file child', () => {
    const fixture = addSyntheticStructure();
    const rows = buildBlueprintRows(fixture.snapshot, createInitialExplorerState({
      expandedRepositoryIds: [fixture.repositoryId],
      filters: { repositories: [fixture.repositoryId], types: ['file'] },
    }));

    expect(rows.some((row) => row.entityId === fixture.moduleId)).toBe(true);
    expect(rows.find((row) => row.entityId === fixture.fileId)?.parentId).toBe(fixture.moduleId);
  });

  it('temporarily reveals an outside-filter child and its structural anchors without clearing filters', () => {
    const filteredRepository = byLabel('signal-platform');
    const revealed = snapshot.entities.find((entity) => (
      entity.type === 'artifact' && entity.repositoryId !== filteredRepository.id
    ))!;
    const state = createInitialExplorerState({
      filters: { repositories: [filteredRepository.id] },
      temporaryRevealEntityId: revealed.id,
    });
    const before = structuredClone(state.filters);
    const rows = buildBlueprintRows(snapshot, state);

    expect(rows.some((row) => row.entityId === revealed.id)).toBe(true);
    expect(rows.find((row) => row.entityId === revealed.repositoryId)?.isExpanded).toBe(true);
    expect(rows.some((row) => row.entityId === revealed.domainId)).toBe(true);
    expect(state.filters).toEqual(before);
  });

  it('temporarily reveals a native domain outside the active domain filter without mutating filters', () => {
    const domains = snapshot.entities.filter((entity) => entity.type === 'domain');
    const filteredDomain = domains[0];
    const revealedDomain = domains[1];
    const state = createInitialExplorerState({
      filters: { domains: [filteredDomain.id] },
      temporaryRevealEntityId: revealedDomain.id,
    });
    const before = structuredClone(state.filters);
    const rows = buildBlueprintRows(snapshot, state);

    expect(rows.find((row) => row.entityId === filteredDomain.id)?.column).toBe(0);
    expect(rows.find((row) => row.entityId === revealedDomain.id)).toMatchObject({
      column: 0,
      isTemporaryReveal: true,
    });
    expect(state.filters).toEqual(before);

    const revealedRepository = snapshot.entities.find((entity) => (
      entity.type === 'repository' && entity.domainId === revealedDomain.id
    ))!;
    const repositoryState = createInitialExplorerState({
      filters: { domains: [filteredDomain.id] },
      temporaryRevealEntityId: revealedRepository.id,
    });
    const repositoryFiltersBefore = structuredClone(repositoryState.filters);
    const repositoryRows = buildBlueprintRows(snapshot, repositoryState);
    expect(repositoryRows.some((row) => row.entityId === revealedRepository.id)).toBe(true);
    expect(repositoryRows.some((row) => row.entityId === revealedDomain.id)).toBe(true);
    expect(repositoryState.filters).toEqual(repositoryFiltersBefore);
  });

  it('removes modules when a repository-only type filter has no visible leaf requiring an anchor', () => {
    const fixture = addSyntheticStructure();
    const rows = buildBlueprintRows(fixture.snapshot, createInitialExplorerState({
      expandedRepositoryIds: [fixture.repositoryId],
      filters: { repositories: [fixture.repositoryId], types: ['repository'] },
    }));

    expect(rows.some((row) => row.entityId === fixture.moduleId)).toBe(false);
    expect(rows.some((row) => row.entityId === fixture.fileId)).toBe(false);
    expect(rows.filter((row) => row.type === 'repository').map((row) => row.entityId))
      .toEqual([fixture.repositoryId]);
  });

  it('applies activity type and date filters to expanded activity lanes', () => {
    const commit = snapshot.entities.find((entity) => entity.type === 'commit' && entity.timestamp)!;
    const rows = buildBlueprintRows(snapshot, createInitialExplorerState({
      expandedRepositoryIds: [commit.repositoryId!],
      filters: {
        repositories: [commit.repositoryId!],
        types: ['commit'],
        from: commit.timestamp,
        to: commit.timestamp,
      },
    }));
    const activityRows = rows.filter((row) => row.column === 3);

    expect(activityRows.some((row) => row.entityId === commit.id)).toBe(true);
    expect(activityRows.every((row) => row.type === 'commit')).toBe(true);
  });

  it('omits orphan repositories and children instead of producing broken parent references', () => {
    const value = structuredClone(snapshot);
    const domain = value.entities.find((entity) => entity.type === 'domain')!;
    const orphanRepositoryId = 'repository:00000000000000000003';
    const orphanArtifactId = 'artifact:00000000000000000004';
    value.entities.push(
      {
        id: orphanRepositoryId,
        type: 'repository',
        label: 'orphan-repository',
        confidence: 'confirmed',
        sourceRef: 'source:00000000000000000005',
        domainId: 'domain:missing',
      },
      {
        id: orphanArtifactId,
        type: 'artifact',
        label: 'orphan.txt',
        confidence: 'confirmed',
        sourceRef: 'source:00000000000000000006',
        domainId: domain.id,
        repositoryId: 'repository:missing',
        path: 'orphan.txt',
      },
    );
    value.layouts.blueprint[orphanRepositoryId] = { x: -200, y: 9999 };
    value.layouts.blueprint[orphanArtifactId] = { x: 660, y: 10000 };
    const rows = buildBlueprintRows(value, createInitialExplorerState({
      selectedEntityId: orphanArtifactId,
      expandedRepositoryIds: [orphanRepositoryId],
    }));

    expect(rows.some((row) => row.entityId === orphanRepositoryId)).toBe(false);
    expect(rows.some((row) => row.entityId === orphanArtifactId)).toBe(false);
    expect(rows.every((row) => row.parentId === undefined
      || value.entities.some((entity) => entity.id === row.parentId))).toBe(true);
  });
});

describe('Blueprint controlled view behavior', () => {
  it('marks a repository as selection-driven when the same child is selected and temporarily revealed', () => {
    const child = snapshot.entities.find((entity) => entity.type === 'artifact')!;
    const state = createInitialExplorerState({
      selectedEntityId: child.id,
      temporaryRevealEntityId: child.id,
    });
    const row = buildBlueprintRows(snapshot, state)
      .find((candidate) => candidate.entityId === child.repositoryId)!;

    expect(row).toMatchObject({
      isExpanded: true,
      isExplicitlyExpanded: false,
      isAutoExpandedByTemporaryReveal: true,
      isExpandedForSelectedItem: true,
    });
  });

});

describe('Blueprint path and accessibility data', () => {
  it('preserves short paths and compacts long paths to first segment, one ellipsis, and filename', () => {
    expect(formatPath('README.md')).toBe('README.md');
    expect(formatPath('src/renderer/components/structural/BlueprintView.tsx', 32))
      .toBe('src/…/BlueprintView.tsx');
    expect(formatPath('src\\renderer\\components\\BlueprintView.tsx', 30))
      .toBe('src/…/BlueprintView.tsx');
    expect(formatPath('src/a/b/c/file.ts', 14).match(/…/gu)).toHaveLength(1);
  });

  it('rejects invalid formatting boundaries', () => {
    expect(() => formatPath('', 20)).toThrow(/path/i);
    expect(() => formatPath(null as unknown as string, 20)).toThrow(/path/i);
    expect(() => formatPath('src/file.ts', 0)).toThrow(/length/i);
  });

  it('keeps the full path in frozen accessible and copy data', () => {
    const fixture = addSyntheticStructure();
    const rows = buildBlueprintRows(fixture.snapshot, createInitialExplorerState({
      selectedEntityId: fixture.fileId,
    }));
    const row = rows.find((candidate) => candidate.entityId === fixture.fileId)!;

    expect(row.displayPath).toBe('src/…/BlueprintView.tsx');
    expect(row.fullPath).toBe(fixture.longPath);
    expect(row.copyText).toBe(fixture.longPath);
    expect(row.accessibleText).toContain(fixture.longPath);
    expect(row.accessibleText).toContain('BlueprintView.tsx');
    expect(Object.isFrozen(row)).toBe(true);
  });
});

describe('Blueprint immutability', () => {
  it('returns deterministic deeply frozen rows and coordinates without mutating inputs', () => {
    const fixture = addSyntheticStructure();
    const state = createInitialExplorerState({ expandedRepositoryIds: [fixture.repositoryId] });
    const beforeSnapshot = structuredClone(fixture.snapshot);
    const beforeState = structuredClone(state);
    const first = buildBlueprintRows(fixture.snapshot, state);
    const second = buildBlueprintRows(fixture.snapshot, state);
    const fileRow = first.find((row) => row.entityId === fixture.fileId)!;
    const originalX = fileRow.position.x;

    expect(fixture.snapshot).toEqual(beforeSnapshot);
    expect(state).toEqual(beforeState);

    fixture.snapshot.layouts.blueprint[fixture.fileId].x += 1000;

    expect(first).toEqual(second);
    expect(fileRow.position.x).toBe(originalX);
    expect(Object.isFrozen(first)).toBe(true);
    expect(first.every(Object.isFrozen)).toBe(true);
    expect(first.every((row) => Object.isFrozen(row.position))).toBe(true);
  });
});
