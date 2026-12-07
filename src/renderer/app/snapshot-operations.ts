export type SnapshotOperationKind = 'refresh' | 'restore' | 'reset' | 'import' | 'export';

export interface SnapshotOperationToken {
  readonly generation: number;
  readonly kind: SnapshotOperationKind;
}

export interface SnapshotOperationCoordinator {
  begin(kind: SnapshotOperationKind): SnapshotOperationToken | undefined;
  isCurrent(token: SnapshotOperationToken): boolean;
  finish(token: SnapshotOperationToken): boolean;
  isBusy(): boolean;
  invalidate(): void;
}

export function createSnapshotOperationCoordinator(): SnapshotOperationCoordinator {
  let generation = 0;
  let current: SnapshotOperationToken | undefined;
  return Object.freeze({
    begin(kind: SnapshotOperationKind): SnapshotOperationToken | undefined {
      if (current !== undefined) return undefined;
      generation += 1;
      current = Object.freeze({ generation, kind });
      return current;
    },
    isCurrent(token: SnapshotOperationToken): boolean {
      return current !== undefined
        && current.generation === token.generation
        && current.kind === token.kind;
    },
    finish(token: SnapshotOperationToken): boolean {
      if (current === undefined
        || current.generation !== token.generation
        || current.kind !== token.kind) return false;
      current = undefined;
      return true;
    },
    isBusy(): boolean {
      return current !== undefined;
    },
    invalidate(): void {
      generation += 1;
      current = undefined;
    },
  });
}
