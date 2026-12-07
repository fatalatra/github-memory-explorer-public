export type LayoutName = 'galaxy' | 'blueprint' | 'chronicle';
export type ProductLayoutName = Exclude<LayoutName, 'chronicle'>;
export type EntityType =
  | 'owner' | 'domain' | 'repository' | 'module' | 'artifact' | 'file'
  | 'commit' | 'issue' | 'pullRequest' | 'activityBucket';
export type Confidence = 'confirmed' | 'inferred';
export type RetrievalStatus = 'complete' | 'partial' | 'stale';
export type SafetyStatus = 'clean' | 'filtered';
export type EffectsQualityPreference = 'auto' | 'ultra';

export interface Point { x: number; y: number }
export interface Entity {
  id: string;
  type: EntityType;
  label: string;
  confidence: Confidence;
  sourceRef: string;
  repositoryId?: string;
  domainId?: string;
  summary?: string;
  path?: string;
  sha?: string;
  number?: number;
  state?: string;
  timestamp?: string;
  url?: string;
  sizeMetric?: number;
  evidenceRefs?: string[];
}
export interface Relationship {
  id: string;
  source: string;
  target: string;
  type: 'contains' | 'activityOf' | 'related' | 'references';
  confidence: Confidence;
  sourceRef: string;
  /** Original relation vocabulary from external graphs (e.g. graphify: imports, imports_from, re_exports, calls, method, inherits, implements, indirect_call). SnapshotV2-native edges leave undefined; `type` stays the canonical enum. */
  relation?: string;
}
export interface CoverageClass {
  retrieval: RetrievalStatus;
  safety: SafetyStatus;
  loaded: number;
  omitted: number;
  note?: string;
}
export interface SnapshotV2 {
  schemaVersion: 2;
  refreshScopeVersion: 1;
  owner: 'fatalatra';
  generatedAt: string;
  sanitizerVersion: string;
  entities: Entity[];
  relationships: Relationship[];
  layouts: Record<LayoutName, Record<string, Point>>;
  coverage: Record<string, CoverageClass>;
}
export interface ExplorerState {
  mode: ProductLayoutName;
  selectedEntityId?: string;
  hoveredEntityId?: string;
  savedPinIds: string[];
  inspectorMode: 'follow' | 'pinned';
  inspectorEntityId?: string;
  filters: { domains: string[]; repositories: string[]; types: EntityType[]; from?: string; to?: string };
  structuralScope?: { kind: 'owner' | 'domain' | 'repository'; id: string };
  query: string;
  temporaryRevealEntityId?: string;
  expandedRepositoryIds: string[];
  focusDepth: 1 | 2 | 3 | 'all';
  playhead?: string;
  isPlaying: boolean;
  playbackRate: 1 | 2;
  panelWidths: { left: number; right: number };
  collapsedPanels: { left: boolean; right: boolean };
  density: 'compact' | 'comfortable';
  effectsQuality: EffectsQualityPreference;
  reducedMotion: boolean;
  expertCommands: boolean;
}
export type RefreshStage = 'auth' | 'repositories' | 'metadata' | 'trees' | 'activity' | 'sanitize' | 'layouts' | 'promote';
export interface RefreshProgress { stage: RefreshStage; completed: number; total: number; repositoryId?: string }
export interface RefreshResult { status: 'complete' | 'partial' | 'cancelled'; snapshot: SnapshotV2 }
export interface PersistedSettings {
  savedPinIds: string[];
  inspectorMode: 'follow' | 'pinned';
  panelWidths: { left: number; right: number };
  collapsedPanels: { left: boolean; right: boolean };
  density: 'compact' | 'comfortable';
  effectsQuality: EffectsQualityPreference;
  reducedMotion: boolean;
  expertCommands: boolean;
  lastMode: ProductLayoutName;
}
export interface GraphifyImportStats {
  /** Entities converted from graphify nodes (synthetic skeleton excluded). */
  readonly nodes: number;
  /** Relationships converted from graphify links (structural edges excluded). */
  readonly edges: number;
  readonly skipped: { readonly nodes: number; readonly edges: number };
  /** graphify `contains` edges demoted to `references` (SnapshotV2 tuple rules). */
  readonly containsAsReferences: number;
  /** Text fields replaced by safe fallbacks before the sanitizer gate. */
  readonly sanitizedLabels: number;
  /** Histogram of every graphify relation seen in the input. */
  readonly relations: Record<string, number>;
}
/**
 * Main→renderer push payload (P2.5): the watched Graphify graph file changed
 * on disk. Notification only — re-import is always a user decision.
 */
export interface GraphifyFileChangedEvent {
  /** Absolute path of the imported graph file (machine path, never rendered as HTML). */
  readonly path: string;
  /** File modification time in ms since epoch at detection time. */
  readonly mtimeMs: number;
}
/**
 * Result of the git-native graph export (P2.6): the current snapshot written
 * as a committable `.graphify/graph.json` inside the chosen repository.
 * IPC-serializable mirror of `GraphExportResult` in main/services/graph-export.
 */
export interface GraphExportStats {
  /** Absolute paths actually written or changed during this export. */
  readonly written: string[];
  /** Byte length of the serialized `.graphify/graph.json` payload. */
  readonly bytes: number;
}
export interface DesktopApi {
  loadSnapshot(): Promise<SnapshotV2>;
  refresh(): Promise<RefreshResult>;
  cancelRefresh(): Promise<void>;
  onRefreshProgress(handler: (progress: RefreshProgress) => void): () => void;
  onGraphifyFileChanged(handler: (event: GraphifyFileChangedEvent) => void): () => void;
  openGithub(url: string): Promise<void>;
  loadSettings(): Promise<PersistedSettings>;
  saveSettings(value: PersistedSettings): Promise<void>;
  restorePrevious(): Promise<SnapshotV2>;
  resetBundled(): Promise<SnapshotV2>;
  importGraphifySnapshot(filePath: string): Promise<GraphifyImportStats>;
  /**
   * Native open-file dialog for a Graphify `graph.json`. Resolves to the
   * chosen absolute path, or `undefined` when the user cancels the dialog.
   */
  pickGraphifyJsonFile(): Promise<string | undefined>;
  /**
   * Git-native graph export (P2.6): writes the current snapshot as
   * `.graphify/graph.json` inside the chosen repository directory and
   * idempotently appends the union merge-driver line to `.gitattributes`.
   * The repo path must be absolute; main re-validates it before writing.
   */
  exportGraphToRepo(repoPath: string): Promise<GraphExportStats>;
  /**
   * Native directory picker for the export target repository. Resolves to the
   * chosen absolute path, or `undefined` when the user cancels the dialog.
   */
  pickRepoDirectory(): Promise<string | undefined>;
}
