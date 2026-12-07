import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { computeLayoutMaps } from '../../shared/compute-layouts';
import type { Confidence, Entity, GraphifyImportStats, Relationship, SnapshotV2 } from '../../shared/contracts';
import { REFRESH_SCOPE_V1 } from '../../shared/refresh-scope';
import { normalizeSafeText } from '../../shared/safety';

/**
 * Offline converter: Graphify `graph.json` (NetworkX node-link format)
 * → Explorer SnapshotV2. No network, no LLM, no subprocesses — the input is a
 * finished graph file on disk. See fatal-brain/explorer/graphify_vs_explorer.md
 * §6.2 P1.1 and the §6.4 constraint checklist.
 *
 * Format facts (verified against the real corpus, 1313 nodes / 3115 links):
 * - top level: directed/multigraph/graph/nodes/links/hyperedges/built_at_commit
 * - edges live under `links`, NOT `edges`; `hyperedges` are ignored by design
 * - `built_at_commit` is untrusted (graphify may stamp a foreign HEAD) → dropped
 * - nodes carry no type discriminator: a *file node* is detected by
 *   `label === basename(source_file)`; everything else is a code symbol
 */

export const GRAPHIFY_IMPORT_SANITIZER_VERSION = '2.0.0';
export const GRAPHIFY_IMPORT_MAX_FILE_BYTES = REFRESH_SCOPE_V1.responseBytes;
export const GRAPHIFY_IMPORT_MAX_PATH_LENGTH = 500;

export interface GraphifyImportOptions {
  /** ISO UTC timestamp; injectable for determinism. Default: now. */
  readonly generatedAt?: string;
  /** Label/identity of the synthetic repository anchoring the import. */
  readonly repositoryName?: string;
}

// Canonical declaration lives in shared/contracts.ts (the IPC return type);
// re-exported here so main-process consumers keep a single import site.
export type { GraphifyImportStats };

export interface GraphifyImportResult {
  readonly snapshot: SnapshotV2;
  readonly stats: GraphifyImportStats;
}

export interface GraphifyImportService {
  importFromFile(filePath: string, options?: GraphifyImportOptions): Promise<GraphifyImportStats>;
  /**
   * Absolute path of the last successfully imported graph file (P2.5 watch
   * source of truth); `undefined` until the first successful promote.
   */
  lastImportedPath(): string | undefined;
}

interface MutableStats {
  nodes: number;
  edges: number;
  skippedNodes: number;
  skippedEdges: number;
  containsAsReferences: number;
  sanitizedLabels: number;
  relations: Record<string, number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hashHex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Local opaque-id derivation. Identities are converter-internal composites
 * (they embed previously minted hex digests); feeding them through
 * deriveOpaqueId would spuriously trip the sanitizer phone pattern on 8+
 * consecutive digits inside hex. The digest makes every id opaque anyway;
 * machine paths are exempt from the phone check inside assertSafeSnapshot.
 */
function opaqueId(type: string, identity: string): string {
  if (!/^[a-z][A-Za-z0-9]*$/u.test(type)) throw new TypeError('opaque id type is invalid');
  return `${type}:${hashHex(identity).slice(0, 20)}`;
}

function basename(filePath: string): string {
  return filePath.replace(/\\/gu, '/').split('/').pop() ?? filePath;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Letters-only hex suffix: digits in a label could trip the phone pattern. */
function safeHashSuffix(seed: string): string {
  return hashHex(seed)
    .replace(/[0-9]/gu, (digit) => 'abcdefghij'[Number(digit)]!)
    .slice(0, 12);
}

/** Text that must survive assertSafeSnapshot; unsafe text gets a safe fallback. */
function safeLabel(value: string, fallbackSeed: string, stats: MutableStats): string {
  try {
    return normalizeSafeText(value);
  } catch {
    stats.sanitizedLabels += 1;
    return `graphify-${safeHashSuffix(fallbackSeed)}`;
  }
}

function safeOptionalText(value: string | undefined, stats: MutableStats): string | undefined {
  if (value === undefined) return undefined;
  try {
    return normalizeSafeText(value);
  } catch {
    stats.sanitizedLabels += 1;
    return undefined;
  }
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

type ImportedKind = 'file' | 'module' | 'artifact';

/**
 * graphify file node → `file` (exact match with the git pipeline, where blob
 * → file); code symbol (function/class/method/interface…) → `module` (closest
 * available container type; `contains` file→symbol is not a legal SnapshotV2
 * tuple anyway, see below); non-code document/media node → `artifact`.
 */
function classifyNode(node: Record<string, unknown>): ImportedKind {
  const fileType = optionalString(node.file_type);
  if (fileType !== undefined && fileType !== 'code') return 'artifact';
  const sourceFile = optionalString(node.source_file);
  const label = optionalString(node.label);
  if (sourceFile !== undefined && label !== undefined && basename(sourceFile) === label) return 'file';
  return 'module';
}

function mapNodeConfidence(node: Record<string, unknown>): Confidence {
  const confidence = optionalString(node.confidence);
  if (confidence === 'EXTRACTED') return 'confirmed';
  if (confidence === 'INFERRED' || confidence === 'AMBIGUOUS') return 'inferred';
  return optionalString(node._origin) === 'ast' ? 'confirmed' : 'inferred';
}

function mapEdgeConfidence(link: Record<string, unknown>): Confidence {
  const confidence = optionalString(link.confidence);
  if (confidence === 'EXTRACTED') return 'confirmed';
  return 'inferred'; // INFERRED / AMBIGUOUS / missing / unknown → conservative
}

/**
 * SnapshotV2 relationship tuples are strict (schema.ts isLegalRelationshipTuple):
 * `contains` is only owner→domain, domain→repository, repository→structural child
 * or module→artifact|file; `related` is repository↔repository only; `activityOf`
 * is event→repository. Everything between imported file/module/artifact entities
 * therefore maps to `references` — including graphify `contains` (file→symbol),
 * which is demoted and counted in stats.containsAsReferences.
 */
function resolveEdgeType(relation: string, sourceType: ImportedKind, targetType: ImportedKind): Relationship['type'] {
  if (relation === 'contains'
    && sourceType === 'module'
    && (targetType === 'artifact' || targetType === 'file')) {
    return 'contains';
  }
  return 'references';
}

/**
 * Per-edge provenance for P2.3 (cycle detection over import edges) and exact
 * analytics: the original graphify relation rides alongside the canonical
 * SnapshotV2 `type`. The schema charset is lowercase snake (≤64); anything
 * else is dropped (metadata only — the edge itself and the histogram stay).
 */
const SAFE_RELATION = /^[a-z_]{1,64}$/u;

function safeRelation(relation: string): string | undefined {
  return SAFE_RELATION.test(relation) ? relation : undefined;
}

function nodeSummary(kind: ImportedKind, node: Record<string, unknown>): string | undefined {
  const sourceFile = optionalString(node.source_file);
  const location = optionalString(node.source_location);
  const communityName = optionalString(node.community_name);
  const community = typeof node.community === 'number' && Number.isFinite(node.community)
    ? `Community ${node.community}`
    : undefined;
  const parts = [`graphify ${kind}`];
  if (sourceFile !== undefined) parts.push(truncate(sourceFile, 220));
  if (location !== undefined) parts.push(location);
  const communityText = communityName ?? community;
  if (communityText !== undefined) parts.push(`community: ${truncate(communityText, 120)}`);
  return parts.join(' · ');
}

function buildSyntheticSkeleton(repositoryName: string): {
  owner: Entity;
  domain: Entity;
  repository: Entity;
  edges: Relationship[];
} {
  const ownerId = opaqueId('owner', 'graphify-import-owner:fatalatra');
  const domainId = opaqueId('domain', `graphify-import-domain:${repositoryName}`);
  const repositoryId = opaqueId('repository', `graphify-import-corpus:${repositoryName}`);
  const structuralSourceRef = opaqueId('source', `graphify-import:structure:${repositoryName}`);
  const owner: Entity = {
    id: ownerId,
    type: 'owner',
    label: 'fatalatra',
    confidence: 'confirmed',
    sourceRef: structuralSourceRef,
  };
  const domain: Entity = {
    id: domainId,
    type: 'domain',
    label: 'Code graph',
    confidence: 'confirmed',
    sourceRef: structuralSourceRef,
  };
  const repository: Entity = {
    id: repositoryId,
    type: 'repository',
    label: repositoryName,
    confidence: 'confirmed',
    sourceRef: structuralSourceRef,
    domainId,
  };
  const edges: Relationship[] = [
    {
      id: opaqueId('relationship', `graphify-import:structure:${ownerId}->${domainId}`),
      source: ownerId,
      target: domainId,
      type: 'contains',
      confidence: 'confirmed',
      sourceRef: structuralSourceRef,
      relation: 'contains',
    },
    {
      id: opaqueId('relationship', `graphify-import:structure:${domainId}->${repositoryId}`),
      source: domainId,
      target: repositoryId,
      type: 'contains',
      confidence: 'confirmed',
      sourceRef: structuralSourceRef,
      relation: 'contains',
    },
  ];
  return { owner, domain, repository, edges };
}

export function convertGraphifyGraphDetailed(
  input: unknown,
  options: GraphifyImportOptions = {},
): GraphifyImportResult {
  if (!isRecord(input)) throw new TypeError('graphify graph must be a JSON object');
  if (!Array.isArray(input.nodes)) {
    throw new TypeError('graphify graph must contain a nodes array');
  }
  if (!Array.isArray(input.links)) {
    throw new TypeError(
      input.edges !== undefined
        ? "graphify graph edges live under 'links', not 'edges'"
        : 'graphify graph must contain a links array',
    );
  }

  const stats: MutableStats = {
    nodes: 0,
    edges: 0,
    skippedNodes: 0,
    skippedEdges: 0,
    containsAsReferences: 0,
    sanitizedLabels: 0,
    relations: {},
  };

  let repositoryName = 'graphify-import';
  if (options.repositoryName !== undefined) {
    if (typeof options.repositoryName !== 'string' || options.repositoryName.length === 0) {
      throw new TypeError('repositoryName must be a non-empty string when present');
    }
    repositoryName = options.repositoryName;
  }
  try {
    repositoryName = normalizeSafeText(repositoryName);
  } catch {
    stats.sanitizedLabels += 1;
    repositoryName = 'graphify-import';
  }

  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const skeleton = buildSyntheticSkeleton(repositoryName);

  const entities: Entity[] = [];
  const kindByNodeId = new Map<string, ImportedKind>();
  const entityIdByNodeId = new Map<string, string>();

  for (const rawNode of input.nodes as unknown[]) {
    if (!isRecord(rawNode)) {
      stats.skippedNodes += 1;
      continue;
    }
    const nodeId = optionalString(rawNode.id);
    if (nodeId === undefined || entityIdByNodeId.has(nodeId)) {
      stats.skippedNodes += 1;
      continue;
    }
    const kind = classifyNode(rawNode);
    const entityId = opaqueId(kind, `graphify-node:${nodeId}`);
    const sourceFile = optionalString(rawNode.source_file);
    const location = optionalString(rawNode.source_location);
    const provenance = sourceFile !== undefined
      ? `graphify:${sourceFile}#${location ?? 'L0'}`
      : `graphify-node:${nodeId}`;
    const entity: Entity = {
      id: entityId,
      type: kind,
      label: safeLabel(optionalString(rawNode.label) ?? nodeId, `label:${nodeId}`, stats),
      confidence: mapNodeConfidence(rawNode),
      sourceRef: opaqueId('source', provenance),
      repositoryId: skeleton.repository.id,
      domainId: skeleton.domain.id,
    };
    const safePath = safeOptionalText(sourceFile, stats);
    if (safePath !== undefined) entity.path = safePath;
    const summary = safeOptionalText(nodeSummary(kind, rawNode), stats);
    if (summary !== undefined) entity.summary = summary;
    entities.push(entity);
    kindByNodeId.set(nodeId, kind);
    entityIdByNodeId.set(nodeId, entityId);
    stats.nodes += 1;
  }

  const relationships: Relationship[] = [];
  const seenEdgeKeys = new Set<string>();
  for (const rawLink of input.links as unknown[]) {
    if (!isRecord(rawLink)) {
      stats.skippedEdges += 1;
      continue;
    }
    const sourceNodeId = optionalString(rawLink.source);
    const targetNodeId = optionalString(rawLink.target);
    const relation = optionalString(rawLink.relation);
    if (sourceNodeId === undefined || targetNodeId === undefined || relation === undefined) {
      stats.skippedEdges += 1;
      continue;
    }
    stats.relations[relation] = (stats.relations[relation] ?? 0) + 1;
    const sourceEntityId = entityIdByNodeId.get(sourceNodeId);
    const targetEntityId = entityIdByNodeId.get(targetNodeId);
    if (sourceEntityId === undefined || targetEntityId === undefined || sourceEntityId === targetEntityId) {
      stats.skippedEdges += 1; // unknown endpoint or self-loop: neither is representable
      continue;
    }
    const dedupeKey = `${sourceNodeId}|${relation}|${targetNodeId}`;
    if (seenEdgeKeys.has(dedupeKey)) {
      stats.skippedEdges += 1;
      continue;
    }
    seenEdgeKeys.add(dedupeKey);

    const sourceKind = kindByNodeId.get(sourceNodeId)!;
    const targetKind = kindByNodeId.get(targetNodeId)!;
    const type = resolveEdgeType(relation, sourceKind, targetKind);
    if (relation === 'contains' && type === 'references') stats.containsAsReferences += 1;

    const edgeSourceFile = optionalString(rawLink.source_file);
    const edgeLocation = optionalString(rawLink.source_location);
    const edge: Relationship = {
      id: opaqueId('relationship', `graphify-edge:${dedupeKey}`),
      source: sourceEntityId,
      target: targetEntityId,
      type,
      confidence: mapEdgeConfidence(rawLink),
      sourceRef: opaqueId('source', `graphify-edge:${relation}:${edgeSourceFile ?? ''}#${edgeLocation ?? ''}`),
    };
    const safeOriginalRelation = safeRelation(relation);
    if (safeOriginalRelation !== undefined) edge.relation = safeOriginalRelation;
    relationships.push(edge);
    stats.edges += 1;
  }

  // Structural contains: repository → each imported file entity (Explorer's
  // containment skeleton; module/artifact children stay edge-described only).
  const structuralSourceRef = opaqueId('source', `graphify-import:structure:${repositoryName}`);
  for (const entity of entities) {
    if (entity.type !== 'file') continue;
    relationships.push({
      id: opaqueId('relationship', `graphify-import:structure:${skeleton.repository.id}->${entity.id}`),
      source: skeleton.repository.id,
      target: entity.id,
      type: 'contains',
      confidence: 'confirmed',
      sourceRef: structuralSourceRef,
      relation: 'contains',
    });
  }

  const allEntities = [skeleton.owner, skeleton.domain, skeleton.repository, ...entities]
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const allRelationships = [...skeleton.edges, ...relationships]
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

  const layouts = computeLayoutMaps(allEntities, allRelationships);

  const relationHistogram = Object.entries(stats.relations)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([relation, count]) => `${relation}=${count}`)
    .join(' ');
  const note = truncate(
    `graphify import · relations: ${relationHistogram || 'none'} · contains→references: ${stats.containsAsReferences}`,
    380,
  );

  const snapshot: SnapshotV2 = {
    schemaVersion: 2,
    refreshScopeVersion: 1,
    owner: 'fatalatra',
    generatedAt,
    sanitizerVersion: GRAPHIFY_IMPORT_SANITIZER_VERSION,
    entities: allEntities,
    relationships: allRelationships,
    layouts,
    coverage: {
      [repositoryName]: {
        retrieval: 'complete',
        safety: 'clean',
        loaded: allEntities.length,
        omitted: stats.skippedNodes + stats.skippedEdges,
        note,
      },
    },
  };

  return {
    snapshot,
    stats: {
      nodes: stats.nodes,
      edges: stats.edges,
      skipped: { nodes: stats.skippedNodes, edges: stats.skippedEdges },
      containsAsReferences: stats.containsAsReferences,
      sanitizedLabels: stats.sanitizedLabels,
      relations: { ...stats.relations },
    },
  };
}

export function convertGraphifyGraph(input: unknown, options: GraphifyImportOptions = {}): SnapshotV2 {
  return convertGraphifyGraphDetailed(input, options).snapshot;
}

/** Defensive local-file read: size ceiling, clear errors, no network. */
export async function readGraphifyGraphFile(filePath: string): Promise<unknown> {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.length > GRAPHIFY_IMPORT_MAX_PATH_LENGTH) {
    throw new TypeError('graphify graph path must be a non-empty string up to 500 characters');
  }
  if (!path.isAbsolute(filePath)) throw new TypeError('graphify graph path must be absolute');
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    throw new Error(`graphify graph file is not readable: ${filePath}`);
  }
  if (!stat.isFile()) throw new Error(`graphify graph path is not a file: ${filePath}`);
  if (stat.size > GRAPHIFY_IMPORT_MAX_FILE_BYTES) {
    throw new Error(`graphify graph exceeds ${GRAPHIFY_IMPORT_MAX_FILE_BYTES} bytes: ${filePath}`);
  }
  const text = await fs.readFile(filePath, 'utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown parse error';
    throw new Error(`graphify graph is not valid JSON: ${message}`);
  }
}

export interface GraphifyImportServiceDependencies {
  readonly snapshots: { promote(snapshot: SnapshotV2): Promise<SnapshotV2> };
  /**
   * Optional success hook (P2.5 watch wiring): called with the imported path
   * after promote resolves. Hook failures never fail the completed import.
   */
  readonly onImported?: (filePath: string) => void;
}

export function createGraphifyImportService(
  dependencies: GraphifyImportServiceDependencies,
): GraphifyImportService {
  let lastPath: string | undefined;
  return {
    async importFromFile(filePath, options = {}) {
      const input = await readGraphifyGraphFile(filePath);
      const { snapshot, stats } = convertGraphifyGraphDetailed(input, options);
      await dependencies.snapshots.promote(snapshot); // assertSafeSnapshot gate lives inside
      lastPath = filePath;
      try {
        dependencies.onImported?.(filePath);
      } catch {
        // A broken watch hook must never fail a completed import.
      }
      return stats;
    },
    lastImportedPath: () => lastPath,
  };
}
