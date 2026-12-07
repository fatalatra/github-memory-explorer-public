import type {
  ProjectionWorkerRequest,
  ProjectionWorkerResult,
} from './render-projection';

export interface ProjectionWorkerPort {
  postMessage(request: ProjectionWorkerRequest): void;
  addEventListener(type: 'message' | 'error', listener: (event: Event) => void): void;
}

function immutableProjection(result: ProjectionWorkerResult): ProjectionWorkerResult {
  const positions: ProjectionWorkerResult['positions'] = Object.freeze(Object.fromEntries(
    Object.entries(result.positions).map(([id, position]) => [id, Object.freeze({
      x: position.x,
      y: position.y,
    })]),
  ));
  const communities: ProjectionWorkerResult['communities'] = Object.freeze({ ...result.communities });
  const communityInfo = result.communityInfo === undefined
    ? undefined
    : Object.freeze(Object.fromEntries(
      Object.entries(result.communityInfo).map(([id, info]) => [id, Object.freeze({
        name: info.name,
        size: info.size,
        cohesion: info.cohesion,
      })]),
    ));
  // Keep the legacy {revision, positions, communities} shape byte-identical
  // when no community metadata rides along (toStrictEqual-sensitive).
  if (communityInfo === undefined) {
    return Object.freeze({ revision: result.revision, positions, communities });
  }
  return Object.freeze({ revision: result.revision, positions, communities, communityInfo });
}

export class ProjectionWorkerClient {
  private requestedRevision: number | undefined;
  private projection: ProjectionWorkerResult | undefined;
  private readonly subscribers = new Set<(result: ProjectionWorkerResult) => void>();

  constructor(private readonly worker: ProjectionWorkerPort) {
    worker.addEventListener('message', this.handleMessage);
    worker.addEventListener('error', this.handleError);
  }

  request(request: ProjectionWorkerRequest): void {
    this.requestedRevision = request.revision;
    this.worker.postMessage(request);
  }

  latest(): ProjectionWorkerResult | undefined {
    return this.projection;
  }

  subscribe(listener: (result: ProjectionWorkerResult) => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  private readonly handleMessage = (event: Event): void => {
    const result = (event as MessageEvent<ProjectionWorkerResult>).data;
    if (result?.revision !== this.requestedRevision) return;
    this.projection = immutableProjection(result);
    for (const subscriber of this.subscribers) subscriber(this.projection);
  };

  private readonly handleError = (): void => {
    // Keep the last valid projection visible while a replacement request is in flight.
  };
}
