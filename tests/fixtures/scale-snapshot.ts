import type { Entity, Relationship, SnapshotV2 } from '../../src/shared/contracts';
import { deriveOpaqueId } from '../../src/shared/safety';

interface RepositoryGroup {
  readonly domain: Entity;
  readonly repository: Entity;
}

function cloneBaseSnapshot(base: SnapshotV2): SnapshotV2 {
  return {
    ...base,
    coverage: Object.fromEntries(Object.entries(base.coverage).map(([key, value]) => [key, { ...value }])),
    entities: base.entities.map((entity) => ({
      ...entity,
      evidenceRefs: entity.evidenceRefs === undefined ? undefined : [...entity.evidenceRefs],
    })),
    relationships: base.relationships.map((relationship) => ({ ...relationship })),
    layouts: Object.fromEntries(Object.entries(base.layouts).map(([name, layout]) => [
      name,
      Object.fromEntries(Object.entries(layout).map(([id, point]) => [id, { ...point }])),
    ])) as SnapshotV2['layouts'],
  };
}

function seedRepositoryGroups(base: SnapshotV2, groupCount: number, namespace: string): RepositoryGroup[] {
  const domains = base.entities.filter((entity) => entity.type === 'domain');
  const repositories = base.entities.filter((entity) => entity.type === 'repository');
  const owner = base.entities.find((entity) => entity.type === 'owner');
  if (domains.length === 0 || repositories.length === 0 || owner === undefined) {
    throw new TypeError('baseline must contain an owner, domain, and repository to create a scale fixture');
  }

  return Array.from({ length: groupCount }, (_, index) => {
    const domainTemplate = domains[index % domains.length]!;
    const repositoryTemplate = repositories.find((entity) => entity.domainId === domainTemplate.id) ?? repositories[0]!;
    const domainId = deriveOpaqueId('domain', `${namespace}:domain:${index}`);
    const repositoryId = deriveOpaqueId('repository', `${namespace}:repository:${index}`);
    return {
      domain: {
        ...domainTemplate,
        id: domainId,
        label: `${domainTemplate.label} scale ${index + 1}`,
        sourceRef: deriveOpaqueId('source', `${namespace}:domain:${index}`),
      },
      repository: {
        ...repositoryTemplate,
        id: repositoryId,
        label: `${repositoryTemplate.label} scale ${index + 1}`,
        domainId,
        sourceRef: deriveOpaqueId('source', `${namespace}:repository:${index}`),
      },
    };
  });
}

function appendGroupLayouts(
  snapshot: SnapshotV2,
  groups: readonly RepositoryGroup[],
  base: SnapshotV2,
): void {
  for (const [layoutName, layout] of Object.entries(snapshot.layouts)) {
    for (const [index, group] of groups.entries()) {
      const domainTemplate = base.entities.find((entity) => entity.type === 'domain' && entity.label === group.domain.label.replace(/ scale \d+$/u, ''))!;
      const repositoryTemplate = base.entities.find((entity) => entity.type === 'repository' && entity.label === group.repository.label.replace(/ scale \d+$/u, ''))!;
      const offset = index + 1;
      const domainPoint = base.layouts[layoutName as keyof SnapshotV2['layouts']][domainTemplate.id]!;
      const repositoryPoint = base.layouts[layoutName as keyof SnapshotV2['layouts']][repositoryTemplate.id]!;
      layout[group.domain.id] = { x: domainPoint.x + offset * 430, y: domainPoint.y + offset * 290 };
      layout[group.repository.id] = { x: repositoryPoint.x + offset * 430, y: repositoryPoint.y + offset * 290 };
    }
  }
}

function fileGroupIndex(fileIndex: number, fileCount: number, groupCount: number): number {
  if (groupCount <= 1 || fileIndex < Math.ceil(fileCount * 0.7)) return 0;
  return 1 + ((fileIndex - Math.ceil(fileCount * 0.7)) % (groupCount - 1));
}

/** Creates a deterministic, file-heavy valid snapshot for packaged scale traces. */
export function createScaleSnapshot(base: SnapshotV2, targetEntityCount: number): SnapshotV2 {
  if (!Number.isInteger(targetEntityCount) || targetEntityCount < base.entities.length) {
    throw new TypeError('targetEntityCount must be an integer at least as large as baseline');
  }

  const snapshot = cloneBaseSnapshot(base);
  const remaining = targetEntityCount - base.entities.length;
  if (remaining === 0) return snapshot;

  const namespace = `scale:${targetEntityCount}`;
  const groupCount = Math.min(4, Math.floor(remaining / 3));
  const groups = seedRepositoryGroups(base, groupCount, namespace);
  const fallbackRepository = base.entities.find((entity) => entity.type === 'repository');
  if (fallbackRepository === undefined) {
    throw new TypeError('baseline must contain a repository to create a scale fixture');
  }
  const fallbackDomainId = fallbackRepository.domainId;
  if (fallbackDomainId === undefined) {
    throw new TypeError('baseline repository must declare a domain parent');
  }

  snapshot.entities.push(...groups.flatMap((group) => [group.domain, group.repository]));
  appendGroupLayouts(snapshot, groups, base);
  const owner = base.entities.find((entity) => entity.type === 'owner')!;
  groups.forEach((group, index) => {
    snapshot.relationships.push(
      {
        id: deriveOpaqueId('relationship', `${namespace}:owner-domain:${index}`),
        source: owner.id,
        target: group.domain.id,
        type: 'contains',
        confidence: group.domain.confidence,
        sourceRef: deriveOpaqueId('source', `${namespace}:owner-domain:${index}`),
      },
      {
        id: deriveOpaqueId('relationship', `${namespace}:domain-repository:${index}`),
        source: group.domain.id,
        target: group.repository.id,
        type: 'contains',
        confidence: group.repository.confidence,
        sourceRef: deriveOpaqueId('source', `${namespace}:domain-repository:${index}`),
      },
    );
  });

  const fileCount = remaining - groups.length * 2;
  for (let index = 0; index < fileCount; index += 1) {
    const group = groups[fileGroupIndex(index, fileCount, groups.length)];
    const repository = group?.repository ?? fallbackRepository;
    const domainId = group?.domain.id ?? fallbackDomainId;
    const identity = `${namespace}:file:${index}`;
    const file: Entity = {
      id: deriveOpaqueId('file', identity),
      type: 'file',
      label: `src/generated/cluster-${fileGroupIndex(index, fileCount, groups.length)}/module-${index}.ts`,
      confidence: repository.confidence,
      sourceRef: deriveOpaqueId('source', identity),
      repositoryId: repository.id,
      domainId,
      path: `src/generated/cluster-${fileGroupIndex(index, fileCount, groups.length)}/module-${index}.ts`,
      sizeMetric: 80 + (index % 4_000),
    };
    snapshot.entities.push(file);
    snapshot.relationships.push({
      id: deriveOpaqueId('relationship', `${identity}:contains`),
      source: repository.id,
      target: file.id,
      type: 'contains',
      confidence: file.confidence,
      sourceRef: deriveOpaqueId('source', `${identity}:contains`),
    });
    for (const [layoutName, layout] of Object.entries(snapshot.layouts)) {
      const repositoryPoint = layout[repository.id]!;
      const angle = index * 2.399963229728653;
      const radius = 48 + (index % 47) * 7;
      const layoutOffset = layoutName === 'chronicle' ? index * 0.9 : 0;
      layout[file.id] = {
        x: repositoryPoint.x + Math.cos(angle) * radius + layoutOffset,
        y: repositoryPoint.y + Math.sin(angle) * radius,
      };
    }
  }

  return snapshot;
}
