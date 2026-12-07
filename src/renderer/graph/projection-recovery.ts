import type { Entity, SnapshotV2 } from '../../shared/contracts';

export type ProjectionRecoveryAction = 'refresh' | 'reset' | 'retry';
export type ProjectionRecoveryKind = 'ready' | 'refreshing' | 'recoverable-error' | 'empty';

export interface ProjectionRecoveryState {
  readonly kind: ProjectionRecoveryKind;
  readonly message: string;
  readonly actions: readonly ProjectionRecoveryAction[];
}

export interface ProjectionFailureRecovery<T> {
  readonly projection: T | undefined;
  readonly state: ProjectionRecoveryState;
}

export interface ResolveProjectionRecoveryOptions {
  readonly refreshing?: boolean;
  readonly error?: unknown;
}

const READY = Object.freeze<ProjectionRecoveryState>({
  kind: 'ready',
  message: 'Map ready.',
  actions: Object.freeze([]),
});

const REFRESHING = Object.freeze<ProjectionRecoveryState>({
  kind: 'refreshing',
  message: 'Refreshing map data while keeping the last valid projection visible.',
  actions: Object.freeze([]),
});

const EMPTY = Object.freeze<ProjectionRecoveryState>({
  kind: 'empty',
  message: 'No valid map is available yet.',
  actions: Object.freeze(['reset', 'refresh']),
});

const RECOVERABLE_ERROR = Object.freeze<ProjectionRecoveryState>({
  kind: 'recoverable-error',
  message: 'Map update failed; the last valid projection is still visible.',
  actions: Object.freeze(['retry']),
});

export function hasRenderableProjection(
  snapshot: Pick<SnapshotV2, 'entities'> | undefined,
): boolean {
  return snapshot?.entities.some((entity: Entity) => entity.type === 'owner') === true;
}

export function resolveProjectionRecovery<T>(
  previousProjection: T | undefined,
  incomingItems: readonly unknown[],
  options: ResolveProjectionRecoveryOptions = {},
): ProjectionRecoveryState {
  if (previousProjection === undefined && incomingItems.length === 0) return EMPTY;
  if (options.error !== undefined) return previousProjection === undefined ? EMPTY : RECOVERABLE_ERROR;
  if (options.refreshing && previousProjection !== undefined) return REFRESHING;
  return READY;
}

export function retainProjectionAfterFailure<T>(
  previousProjection: T | undefined,
  error: unknown,
): ProjectionFailureRecovery<T> {
  return Object.freeze({
    projection: previousProjection,
    state: resolveProjectionRecovery(previousProjection, [], { error }),
  });
}
