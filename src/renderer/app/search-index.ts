import type {
  Entity,
  EntityType,
  ExplorerState,
} from '../../shared/contracts';

export type SearchMatchKind =
  | 'exact-label'
  | 'prefix'
  | 'token-prefix'
  | 'substring'
  | 'subsequence';

export type SearchField = 'label' | 'path' | 'sha' | 'number' | 'repository' | 'type';

export interface SearchFilters {
  readonly domains?: readonly string[];
  readonly repositories?: readonly string[];
  readonly types?: readonly EntityType[];
  readonly from?: string;
  readonly to?: string;
}

export interface SearchScope extends SearchFilters {
  readonly filters?: SearchFilters;
  readonly structuralScope?: ExplorerState['structuralScope'];
}

export interface SearchResult {
  readonly entity: Entity;
  readonly matchKind: SearchMatchKind;
  readonly matchedField: SearchField;
  readonly score: number;
  readonly scopeLabel: string;
  readonly outsideActiveFilters: boolean;
}

export interface SearchIndex {
  readonly size: number;
  search(query: string, scope?: SearchScope): readonly SearchResult[];
}

interface IndexedField {
  readonly kind: SearchField;
  readonly value: string;
  readonly compact: string;
  readonly tokens: readonly string[];
  readonly priority: number;
}

interface IndexedEntity {
  readonly entity: Entity;
  readonly normalizedLabel: string;
  readonly fields: readonly IndexedField[];
  readonly repositoryLabel?: string;
  readonly repositoryDomainId?: string;
}

interface Match {
  readonly kind: SearchMatchKind;
  readonly rank: number;
  readonly field: SearchField;
  readonly quality: number;
}

const TYPE_LABELS: Record<EntityType, string> = {
  owner: 'Owner',
  domain: 'Domain',
  repository: 'Repository',
  module: 'Module',
  artifact: 'Artifact',
  file: 'File',
  commit: 'Commit',
  issue: 'Issue',
  pullRequest: 'Pull request',
  activityBucket: 'Activity bucket',
};

const TYPE_ALIASES: Record<EntityType, readonly string[]> = {
  owner: ['owner', 'account'],
  domain: ['domain', 'group'],
  repository: ['repository', 'repo'],
  module: ['module'],
  artifact: ['artifact'],
  file: ['file', 'path'],
  commit: ['commit', 'revision'],
  issue: ['issue', 'ticket'],
  pullRequest: ['pull request', 'pullrequest', 'pr'],
  activityBucket: ['activity bucket', 'activity', 'history'],
};

const FIELD_PRIORITY: Record<SearchField, number> = {
  label: 0,
  path: 1,
  sha: 2,
  number: 3,
  repository: 4,
  type: 5,
};

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function toField(kind: SearchField, rawValue: string): IndexedField | undefined {
  const value = normalizeSearchText(rawValue);
  if (value.length === 0) return undefined;
  return Object.freeze({
    kind,
    value,
    compact: value.replaceAll(' ', ''),
    tokens: Object.freeze(value.split(' ')),
    priority: FIELD_PRIORITY[kind],
  });
}

function compactSubsequenceSpan(query: string, candidate: string): number | undefined {
  let queryIndex = 0;
  let firstMatch = -1;
  let lastMatch = -1;
  for (let candidateIndex = 0; candidateIndex < candidate.length; candidateIndex += 1) {
    if (candidate[candidateIndex] !== query[queryIndex]) continue;
    if (firstMatch < 0) firstMatch = candidateIndex;
    lastMatch = candidateIndex;
    queryIndex += 1;
    if (queryIndex === query.length) return lastMatch - firstMatch + 1;
  }
  return undefined;
}

function bestField(
  fields: readonly IndexedField[],
  predicate: (field: IndexedField) => boolean,
): IndexedField | undefined {
  return fields
    .filter(predicate)
    .sort((left, right) => left.priority - right.priority || compareText(left.value, right.value))[0];
}

function matchIndexedEntity(
  indexed: IndexedEntity,
  normalizedQuery: string,
  queryTokens: readonly string[],
): Match | undefined {
  if (indexed.normalizedLabel === normalizedQuery) {
    return { kind: 'exact-label', rank: 0, field: 'label', quality: 0 };
  }

  const prefixField = bestField(indexed.fields, (field) => field.value.startsWith(normalizedQuery));
  if (prefixField !== undefined) {
    return {
      kind: 'prefix',
      rank: 1,
      field: prefixField.kind,
      quality: prefixField.value.length - normalizedQuery.length,
    };
  }

  const allTokens = indexed.fields.flatMap((field) => field.tokens.map((token) => ({ field, token })));
  const tokenMatches = queryTokens.map((queryToken) => allTokens.find(({ token }) => token.startsWith(queryToken)));
  if (tokenMatches.every((match) => match !== undefined)) {
    const first = tokenMatches[0] as { field: IndexedField; token: string };
    const quality = tokenMatches.reduce(
      (total, match, index) => total + (match?.token.length ?? 0) - queryTokens[index].length,
      0,
    );
    return { kind: 'token-prefix', rank: 2, field: first.field.kind, quality };
  }

  const substringField = bestField(indexed.fields, (field) => field.value.includes(normalizedQuery));
  if (substringField !== undefined) {
    return {
      kind: 'substring',
      rank: 3,
      field: substringField.kind,
      quality: substringField.value.indexOf(normalizedQuery),
    };
  }

  const compactQuery = normalizedQuery.replaceAll(' ', '');
  let subsequence: { field: IndexedField; span: number } | undefined;
  for (const field of indexed.fields) {
    const span = compactSubsequenceSpan(compactQuery, field.compact);
    if (span === undefined) continue;
    if (subsequence === undefined
      || span < subsequence.span
      || (span === subsequence.span && field.priority < subsequence.field.priority)) {
      subsequence = { field, span };
    }
  }
  if (subsequence !== undefined) {
    return {
      kind: 'subsequence',
      rank: 4,
      field: subsequence.field.kind,
      quality: subsequence.span - compactQuery.length,
    };
  }
  return undefined;
}

function activeFilters(scope: SearchScope | undefined): SearchFilters {
  if (scope === undefined) return {};
  return {
    ...scope.filters,
    ...(scope.domains === undefined ? {} : { domains: scope.domains }),
    ...(scope.repositories === undefined ? {} : { repositories: scope.repositories }),
    ...(scope.types === undefined ? {} : { types: scope.types }),
    ...(scope.from === undefined ? {} : { from: scope.from }),
    ...(scope.to === undefined ? {} : { to: scope.to }),
  };
}

function isOutsideFilters(indexed: IndexedEntity, scope: SearchScope | undefined): boolean {
  const filters = activeFilters(scope);
  const entity = indexed.entity;
  const domainId = entity.type === 'domain'
    ? entity.id
    : entity.domainId ?? indexed.repositoryDomainId;
  const repositoryId = entity.type === 'repository' ? entity.id : entity.repositoryId;

  if ((filters.domains?.length ?? 0) > 0 && !filters.domains?.includes(domainId ?? '')) return true;
  if ((filters.repositories?.length ?? 0) > 0
    && !filters.repositories?.includes(repositoryId ?? '')) return true;
  if ((filters.types?.length ?? 0) > 0 && !filters.types?.includes(entity.type)) return true;
  if (filters.from !== undefined
    && (entity.timestamp === undefined || entity.timestamp < filters.from)) return true;
  if (filters.to !== undefined
    && (entity.timestamp === undefined || entity.timestamp > filters.to)) return true;

  const structuralScope = scope?.structuralScope;
  if (structuralScope?.kind === 'domain' && structuralScope.id !== domainId) return true;
  if (structuralScope?.kind === 'repository' && structuralScope.id !== repositoryId) return true;
  return false;
}

function scopeLabel(indexed: IndexedEntity): string {
  const typeLabel = TYPE_LABELS[indexed.entity.type];
  return indexed.repositoryLabel === undefined || indexed.entity.type === 'repository'
    ? typeLabel
    : `${typeLabel} · ${indexed.repositoryLabel}`;
}

function cloneFrozenEntity(entity: Entity): Entity {
  const clone: Entity = { ...entity };
  if (entity.evidenceRefs !== undefined) {
    clone.evidenceRefs = Object.freeze([...entity.evidenceRefs]) as string[];
  }
  return Object.freeze(clone);
}

export function buildSearchIndex(entities: readonly Entity[]): SearchIndex {
  const entitySnapshots = Object.freeze(entities.map(cloneFrozenEntity));
  const repositories = new Map(
    entitySnapshots
      .filter((entity): entity is Entity & { type: 'repository' } => entity.type === 'repository')
      .map((repository) => [repository.id, repository]),
  );

  const indexedEntities: readonly IndexedEntity[] = Object.freeze(
    [...entitySnapshots]
      .sort((left, right) => compareText(left.id, right.id))
      .map((entity) => {
        const repository = entity.type === 'repository'
          ? entity
          : entity.repositoryId === undefined
            ? undefined
            : repositories.get(entity.repositoryId);
        const rawFields: Array<[SearchField, string | undefined]> = [
          ['label', entity.label],
          ['path', entity.path],
          ['sha', entity.sha],
          ['number', entity.number === undefined ? undefined : `#${entity.number}`],
          ['repository', repository?.label],
          ...TYPE_ALIASES[entity.type].map((alias): [SearchField, string] => ['type', alias]),
        ];
        const fields = rawFields
          .map(([kind, value]) => value === undefined ? undefined : toField(kind, value))
          .filter((field): field is IndexedField => field !== undefined);
        return Object.freeze({
          entity,
          normalizedLabel: normalizeSearchText(entity.label),
          fields: Object.freeze(fields),
          repositoryLabel: repository?.label,
          repositoryDomainId: repository?.domainId,
        });
      }),
  );

  const index: SearchIndex = {
    size: indexedEntities.length,
    search(query, scope = {}) {
      const normalizedQuery = normalizeSearchText(query);
      if (normalizedQuery.length === 0) return Object.freeze([]);
      const queryTokens = normalizedQuery.split(' ');
      const matches: Array<SearchResult & { rank: number; fieldPriority: number; quality: number }> = [];

      for (const indexed of indexedEntities) {
        const match = matchIndexedEntity(indexed, normalizedQuery, queryTokens);
        if (match === undefined) continue;
        matches.push({
          entity: indexed.entity,
          matchKind: match.kind,
          matchedField: match.field,
          score: match.rank * 1_000_000 + FIELD_PRIORITY[match.field] * 10_000 + match.quality,
          scopeLabel: scopeLabel(indexed),
          outsideActiveFilters: isOutsideFilters(indexed, scope),
          rank: match.rank,
          fieldPriority: FIELD_PRIORITY[match.field],
          quality: match.quality,
        });
      }

      matches.sort((left, right) => left.rank - right.rank
        || left.fieldPriority - right.fieldPriority
        || left.quality - right.quality
        || compareText(normalizeSearchText(left.entity.label), normalizeSearchText(right.entity.label))
        || compareText(left.entity.id, right.entity.id));

      return Object.freeze(matches.map(({ rank: _rank, fieldPriority: _field, quality: _quality, ...result }) => (
        Object.freeze(result)
      )));
    },
  };
  return Object.freeze(index);
}
