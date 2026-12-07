import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import { createInitialExplorerState } from '../../src/renderer/app/explorer-store';
import { RENDER_BUDGETS } from '../../src/renderer/graph/render-projection';
import { materializeOrbit } from '../../src/renderer/modes/orbit-materialization';
import { convertGraphifyGraph } from '../../src/main/services/graphify-import';
import type { SnapshotV2 } from '../../src/shared/contracts';

const snapshot = baseline as SnapshotV2;

function entityType(id: string, source: SnapshotV2 = snapshot): string | undefined {
  return source.entities.find((entity) => entity.id === id)?.type;
}

/** Synthetic Graphify corpus: many files + interlinked modules under one repo. */
function codeGraphSnapshot(fileCount = 240): SnapshotV2 {
  const nodes = [];
  const links = [];
  for (let index = 0; index < fileCount; index += 1) {
    const fileName = `file-${String(index).padStart(3, '0')}.ts`;
    nodes.push({ id: `n-file-${index}`, label: fileName, source_file: `src/${fileName}` });
    nodes.push({ id: `n-mod-${index}`, label: `.#handler${index}()`, source_file: `src/${fileName}` });
    links.push({ source: `n-mod-${index}`, target: `n-file-${index}`, relation: 'references' });
    if (index > 0) {
      // Well-connected files: every file references the previous one.
      links.push({ source: `n-file-${index}`, target: `n-file-${index - 1}`, relation: 'references' });
    }
  }
  const codeGraph = convertGraphifyGraph({ nodes, links }, { repositoryName: 'code-corpus' });
  return codeGraph as SnapshotV2;
}

function manyReposSnapshot(repositoryCount: number): SnapshotV2 {
  const owner = snapshot.entities.find((entity) => entity.type === 'owner')!;
  const domain = snapshot.entities.find((entity) => entity.type === 'domain')!;
  const relationshipTemplate = snapshot.relationships.find((edge) => edge.type === 'contains')!;
  const repositories = Array.from({ length: repositoryCount }, (_, index) => ({
    ...snapshot.entities.find((entity) => entity.type === 'repository')!,
    id: `repository:many-${String(index).padStart(3, '0')}`,
    label: `many-${index}`,
    domainId: domain.id,
  }));
  const relationships = [
    { ...relationshipTemplate, id: 'contains:owner-domain', source: owner.id, target: domain.id },
    ...repositories.map((repository, index) => ({
      ...relationshipTemplate,
      id: `contains:domain-repo-${index}`,
      source: domain.id,
      target: repository.id,
    })),
  ];
  return {
    ...snapshot,
    entities: [owner, domain, ...repositories],
    relationships,
  } as SnapshotV2;
}

describe('Orbit overview completeness', () => {
  it('shows the full baseline structural backbone plus top-level code nodes', () => {
    const result = materializeOrbit(snapshot, createInitialExplorerState(), 'overview');
    const types = result.nodeIds.map((id) => entityType(id));

    const repositories = snapshot.entities.filter((entity) => entity.type === 'repository');
    const domains = snapshot.entities.filter((entity) => entity.type === 'domain');
    const owner = snapshot.entities.find((entity) => entity.type === 'owner')!;
    for (const structural of [owner, ...domains, ...repositories]) {
      expect(result.nodeIds).toContain(structural.id);
    }
    // Baseline top-level code content: repository → contains → artifact.
    const artifacts = snapshot.entities.filter((entity) => entity.type === 'artifact');
    for (const artifact of artifacts) expect(result.nodeIds).toContain(artifact.id);
    // Time-based entities stay out of the overview.
    expect(types).not.toContain('commit');
    expect(types).not.toContain('activityBucket');
    expect(result.nodeIds.length).toBe(1 + domains.length + repositories.length + artifacts.length);
  });

  it('keeps every repository in overview even when they exceed the node budget', () => {
    const dense = manyReposSnapshot(RENDER_BUDGETS.overview.nodes + 40);
    const result = materializeOrbit(dense, createInitialExplorerState(), 'overview');
    for (const entity of dense.entities) {
      if (entity.type === 'repository' || entity.type === 'domain' || entity.type === 'owner') {
        expect(result.nodeIds).toContain(entity.id);
      }
    }
  });

  it('renders repository and top-level files for an imported code graph', () => {
    const codeGraph = codeGraphSnapshot();
    const result = materializeOrbit(codeGraph, createInitialExplorerState(), 'overview');
    const types = new Set(result.nodeIds.map((id) => entityType(id, codeGraph)));

    expect(types).toContain('owner');
    expect(types).toContain('domain');
    expect(types).toContain('repository');
    expect(types).toContain('file');
    // Far more than the previous 2-node skeleton, still within the budget lane
    // (backbone is mandatory; ordinary files respect the budget).
    expect(result.nodeIds.length).toBeGreaterThan(40);
    expect(result.nodeIds.length).toBeLessThanOrEqual(
      RENDER_BUDGETS.overview.nodes + 3, // 3 backbone nodes are mandatory
    );
    // Overview edges remain purely structural.
    const edgeById = new Map(codeGraph.relationships.map((edge) => [edge.id, edge]));
    expect(result.edgeIds.every((id) => edgeById.get(id)?.type === 'contains')).toBe(true);
  });

  it('excludes deeper code symbols from overview but includes them in structural tier', () => {
    const codeGraph = codeGraphSnapshot();
    const overview = materializeOrbit(codeGraph, createInitialExplorerState(), 'overview');
    const overviewTypes = new Set(overview.nodeIds.map((id) => entityType(id, codeGraph)));
    // Modules are linked via references only — never top-level contains children.
    expect(overviewTypes).not.toContain('module');

    const structural = materializeOrbit(codeGraph, createInitialExplorerState(), 'structural');
    const structuralTypes = new Set(structural.nodeIds.map((id) => entityType(id, codeGraph)));
    expect(structuralTypes).toContain('repository');
    expect(structuralTypes).toContain('file');
  });

  it('respects domain filters even for the mandatory overview backbone', () => {
    const domain = snapshot.entities.find((entity) => entity.type === 'domain')!;
    const keptRepositories = snapshot.entities.filter((entity) => (
      entity.type === 'repository' && entity.domainId === domain.id
    ));
    const droppedRepositories = snapshot.entities.filter((entity) => (
      entity.type === 'repository' && entity.domainId !== domain.id
    ));
    expect(keptRepositories.length).toBeGreaterThan(0);
    expect(droppedRepositories.length).toBeGreaterThan(0);

    const state = createInitialExplorerState({
      filters: { domains: [domain.id], repositories: [], types: [] },
    });
    const result = materializeOrbit(snapshot, state, 'overview');
    for (const repository of keptRepositories) expect(result.nodeIds).toContain(repository.id);
    for (const repository of droppedRepositories) expect(result.nodeIds).not.toContain(repository.id);
  });
});
