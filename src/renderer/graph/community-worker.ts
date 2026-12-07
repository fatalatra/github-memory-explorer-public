import type { MemoryGraph } from './build-graph';
import {
  detectCommunities,
  type DetectCommunitiesOptions,
} from './communities';
import type { ProjectionWorkerPort } from './projection-worker';
import type {
  ProjectionWorkerRequest,
  ProjectionWorkerResult,
} from './render-projection';

/**
 * Communities half of the projection-worker protocol (plan §6.3 P2.1).
 * `computeCommunitiesResult` is the pure payload builder;
 * `SynchronousProjectionWorker` wraps it behind the ProjectionWorkerPort
 * message interface so a real Web Worker can replace it without touching
 * ProjectionWorkerClient.
 */

export function computeCommunitiesResult(
  graph: MemoryGraph,
  revision: number,
  options: DetectCommunitiesOptions = {},
): ProjectionWorkerResult {
  const detection = detectCommunities(graph, options);
  const communities: Record<string, string> = {};
  for (const [nodeId, cid] of detection.nodeCommunity) communities[nodeId] = cid;
  const communityInfo: Record<string, { name: string; size: number; cohesion: number }> = {};
  for (const [cid, info] of detection.communities) {
    communityInfo[cid] = { name: info.name, size: info.size, cohesion: info.cohesion };
  }
  return { revision, positions: {}, communities, communityInfo };
}

type WorkerListener = (event: Event) => void;

export class SynchronousProjectionWorker implements ProjectionWorkerPort {
  private readonly listeners = new Map<string, Set<WorkerListener>>();

  constructor(
    private readonly graph: MemoryGraph,
    private readonly options: DetectCommunitiesOptions = {},
  ) {}

  postMessage(request: ProjectionWorkerRequest): void {
    if (request.kind !== 'orbit-community') return;
    // Async dispatch so a newer request can supersede this one in flight,
    // mirroring real worker latency; ProjectionWorkerClient discards stale
    // revisions.
    setTimeout(() => {
      const result = computeCommunitiesResult(this.graph, request.revision, this.options);
      this.dispatch('message', { data: result } as unknown as Event);
    }, 0);
  }

  addEventListener(type: 'message' | 'error', listener: WorkerListener): void {
    const set = this.listeners.get(type) ?? new Set<WorkerListener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  private dispatch(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}
