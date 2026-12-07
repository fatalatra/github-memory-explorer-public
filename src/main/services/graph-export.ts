import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { SnapshotV2 } from '../../shared/contracts';

/**
 * Git-native graph export (P2.6 «граф как файл», see
 * fatal-brain/explorer/graphify_vs_explorer.md §6.3): writes the current
 * SnapshotV2 as a committable NetworkX node-link `graph.json` under
 * `<repoPath>/.graphify/` — the same format `graphify-import.ts` consumes,
 * so export → import is a lossless-enough round trip — and appends the
 * union merge driver line to the repo's `.gitattributes` (idempotently).
 *
 * Reverse mapping from SnapshotV2:
 * - entity → node `{ id, label, source_file? }` (`source_file` rides from
 *   `Entity.path`; SnapshotV2 carries no file_type/community data, so those
 *   optional graphify fields are omitted, never fabricated)
 * - relationship → link `{ source, target, relation, confidence }` where
 *   `relation` is the original external vocabulary (`Relationship.relation`)
 *   or falls back to the canonical `type`, and confidence maps
 *   confirmed→EXTRACTED / inferred→INFERRED (exact inverse of
 *   `mapEdgeConfidence` in graphify-import.ts)
 * - `built_at_commit` stamps the repo's `git rev-parse HEAD`; when git is
 *   unavailable or the repo has no commits, the field is omitted — the
 *   export never fails because of git.
 *
 * Guarantees: atomic write (temp+rename inside `.graphify/`, by the
 * snapshot-repository.ts pattern), deterministic serialization (entities
 * and relationships sorted by stable keys, object keys sorted at every
 * level — git diffs stay minimal), and writes are confined to `.graphify/`
 * plus an append-only `.gitattributes` line. The post-commit rebuild hook
 * from the plan is intentionally NOT part of this module.
 */

export const GRAPH_EXPORT_DIRECTORY = '.graphify';
export const GRAPH_EXPORT_FILENAME = 'graph.json';
export const GRAPH_EXPORT_GITATTRIBUTES_LINE = '.graphify/graph.json merge=union';
export const GRAPH_EXPORT_GIT_TIMEOUT_MS = 5000;

export interface GraphExportOptions {
  /**
   * Resolves the repo's HEAD commit sha, or `undefined` when unavailable.
   * Injectable for determinism in tests; default shells out to
   * `git rev-parse HEAD` with a bounded timeout and never rejects.
   */
  readonly resolveHeadCommit?: (repoPath: string) => Promise<string | undefined>;
  /** Set false to skip the `.gitattributes` merge-driver line. Default: true. */
  readonly updateGitAttributes?: boolean;
}

export interface GraphExportResult {
  /** Absolute paths actually written or changed during this export. */
  readonly written: string[];
  /** Byte length of the serialized `.graphify/graph.json` payload. */
  readonly bytes: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Recursive sorted-key stringify: minimal, stable git diffs. */
function stableStringify(value: unknown): string {
  return `${JSON.stringify(sortDeep(value), null, 2)}\n`;
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (!isRecord(value)) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    sorted[key] = sortDeep(value[key]);
  }
  return sorted;
}

/** Default HEAD lookup: bounded, read-only, failure-tolerant. */
function defaultResolveHeadCommit(repoPath: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['rev-parse', 'HEAD'],
      { cwd: repoPath, timeout: GRAPH_EXPORT_GIT_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error !== null) {
          resolve(undefined);
          return;
        }
        const sha = stdout.trim();
        resolve(/^[0-9a-f]{40}$/iu.test(sha) ? sha : undefined);
      },
    );
  });
}

async function assertRepoPath(repoPath: string): Promise<string> {
  if (typeof repoPath !== 'string' || repoPath.length === 0) {
    throw new TypeError('repoPath must be a non-empty string');
  }
  if (!path.isAbsolute(repoPath)) {
    throw new TypeError(`repoPath must be absolute: ${repoPath}`);
  }
  const resolved = path.resolve(repoPath);
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    throw new Error(`repoPath does not exist: ${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`repoPath is not a directory: ${resolved}`);
  }
  try {
    await fs.stat(path.join(resolved, '.git'));
  } catch {
    throw new Error(`repoPath is not a git repository (missing .git): ${resolved}`);
  }
  return resolved;
}

function buildGraphJson(snapshot: SnapshotV2, builtAtCommit: string | undefined): Record<string, unknown> {
  const nodes = snapshot.entities
    .map((entity) => {
      const node: Record<string, unknown> = { id: entity.id, label: entity.label };
      if (entity.path !== undefined) node.source_file = entity.path;
      return node;
    })
    .sort((left, right) => {
      const leftId = left.id as string;
      const rightId = right.id as string;
      return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
    });

  const links = snapshot.relationships
    .map((relationship) => ({
      source: relationship.source,
      target: relationship.target,
      relation: relationship.relation ?? relationship.type,
      confidence: relationship.confidence === 'confirmed' ? 'EXTRACTED' : 'INFERRED',
    }))
    .sort((left, right) => {
      const leftKey = `${left.source}|${left.relation}|${left.target}`;
      const rightKey = `${right.source}|${right.relation}|${right.target}`;
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });

  const graph: Record<string, unknown> = {
    directed: false,
    multigraph: false,
    graph: {},
    nodes,
    links,
    hyperedges: [],
  };
  if (builtAtCommit !== undefined) graph.built_at_commit = builtAtCommit;
  return graph;
}

/** Atomic temp+rename write inside the target directory (never outside). */
async function writeFileAtomically(target: string, payload: string): Promise<void> {
  const temporary = path.join(
    path.dirname(target),
    `${path.basename(target)}.tmp-${process.pid}-${randomUUID()}`,
  );
  let exists = false;
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    exists = true;
    try {
      await handle.writeFile(payload);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, target);
    exists = false;
  } finally {
    if (exists) await fs.unlink(temporary).catch(() => undefined);
  }
}

function normalizeAttributesLine(line: string): string {
  return line.replace(/\s+/gu, ' ').trim();
}

/** Append the union merge driver line unless already present (idempotent). */
async function ensureGitAttributes(repoPath: string): Promise<boolean> {
  const attributesPath = path.join(repoPath, '.gitattributes');
  let existing = '';
  try {
    existing = await fs.readFile(attributesPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') throw error;
  }
  const wanted = normalizeAttributesLine(GRAPH_EXPORT_GITATTRIBUTES_LINE);
  const present = existing
    .split('\n')
    .some((line) => normalizeAttributesLine(line) === wanted);
  if (present) return false;
  const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  await fs.writeFile(attributesPath, `${existing}${prefix}${GRAPH_EXPORT_GITATTRIBUTES_LINE}\n`, 'utf8');
  return true;
}

export async function exportSnapshotToRepo(
  snapshot: SnapshotV2,
  repoPath: string,
  options: GraphExportOptions = {},
): Promise<GraphExportResult> {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.entities) || !Array.isArray(snapshot.relationships)) {
    throw new TypeError('snapshot must be a SnapshotV2-shaped object with entities and relationships arrays');
  }
  const resolved = await assertRepoPath(repoPath);
  const resolveHead = options.resolveHeadCommit ?? defaultResolveHeadCommit;
  const builtAtCommit = await resolveHead(resolved).catch(() => undefined);

  const graphDirectory = path.join(resolved, GRAPH_EXPORT_DIRECTORY);
  await fs.mkdir(graphDirectory, { recursive: true });
  const graphPath = path.join(graphDirectory, GRAPH_EXPORT_FILENAME);
  const payload = stableStringify(buildGraphJson(snapshot, builtAtCommit));
  await writeFileAtomically(graphPath, payload);

  const written = [graphPath];
  if (options.updateGitAttributes !== false && await ensureGitAttributes(resolved)) {
    written.push(path.join(resolved, '.gitattributes'));
  }
  return { written, bytes: Buffer.byteLength(payload, 'utf8') };
}

export interface GraphExportService {
  /** Exports the current snapshot into the chosen repository's `.graphify/`. */
  exportToRepo(repoPath: string, options?: GraphExportOptions): Promise<GraphExportResult>;
}

export interface GraphExportServiceDependencies {
  readonly snapshots: { loadCurrent(): Promise<SnapshotV2> };
}

/**
 * Main-process service factory, mirroring createGraphifyImportService: the IPC
 * layer resolves the repo path (directory picker), this loads the current
 * snapshot and performs the export. No renderer/Electron imports here.
 */
export function createGraphExportService(
  dependencies: GraphExportServiceDependencies,
): GraphExportService {
  return {
    async exportToRepo(repoPath, options = {}) {
      const snapshot = await dependencies.snapshots.loadCurrent();
      return exportSnapshotToRepo(snapshot, repoPath, options);
    },
  };
}
