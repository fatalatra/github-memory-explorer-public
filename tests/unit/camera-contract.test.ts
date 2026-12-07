import { describe, expect, it, vi } from 'vitest';
import { RafCameraPublisher } from '../../src/renderer/graph/camera-contract';
import {
  ProjectionWorkerClient,
  type ProjectionWorkerPort,
} from '../../src/renderer/graph/projection-worker';
import type {
  ProjectionWorkerRequest,
  ProjectionWorkerResult,
} from '../../src/renderer/graph/render-projection';

class FakeProjectionWorker implements ProjectionWorkerPort {
  readonly requests: ProjectionWorkerRequest[] = [];
  private readonly listeners = new Map<'message' | 'error', Set<(event: Event) => void>>();

  postMessage(request: ProjectionWorkerRequest): void {
    this.requests.push(request);
  }

  addEventListener(type: 'message' | 'error', listener: (event: Event) => void): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  respond(result: ProjectionWorkerResult): void {
    for (const listener of this.listeners.get('message') ?? []) {
      listener({ data: result } as MessageEvent<ProjectionWorkerResult>);
    }
  }

  fail(): void {
    for (const listener of this.listeners.get('error') ?? []) listener(new Event('error'));
  }
}

describe('shared camera and worker contracts', () => {
  it('publishes only the newest camera state in an animation frame', () => {
    const publish = vi.fn();
    const scheduled: FrameRequestCallback[] = [];
    const camera = new RafCameraPublisher(publish, (callback) => {
      scheduled.push(callback);
      return scheduled.length;
    });

    camera.offer({ x: 1, y: 2, scale: 1 });
    camera.offer({ x: 3, y: 4, scale: 2 });
    expect(publish).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);

    scheduled[0](16);
    expect(publish).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenLastCalledWith({ x: 3, y: 4, scale: 2 });
  });

  it('discards a worker result older than the requested projection revision', () => {
    const fakeWorker = new FakeProjectionWorker();
    const client = new ProjectionWorkerClient(fakeWorker);
    client.request({ revision: 2, kind: 'orbit-community', entityIds: ['a'] });
    fakeWorker.respond({ revision: 1, positions: {}, communities: {} });

    expect(client.latest()).toBeUndefined();
  });

  it('retains the previous projection for a worker error or stale result', () => {
    const fakeWorker = new FakeProjectionWorker();
    const client = new ProjectionWorkerClient(fakeWorker);
    const valid = { revision: 2, positions: { a: { x: 1, y: 2 } }, communities: { a: 'one' } };

    client.request({ revision: 2, kind: 'orbit-community', entityIds: ['a'] });
    fakeWorker.respond(valid);
    client.request({ revision: 3, kind: 'orbit-community', entityIds: ['a'] });
    fakeWorker.fail();
    fakeWorker.respond(valid);

    expect(client.latest()).toStrictEqual(valid);
  });

  it('notifies subscribers only when the latest requested projection arrives', () => {
    const fakeWorker = new FakeProjectionWorker();
    const client = new ProjectionWorkerClient(fakeWorker);
    const receive = vi.fn();
    client.subscribe(receive);

    client.request({ revision: 2, kind: 'orbit-community', entityIds: ['a'] });
    fakeWorker.respond({ revision: 1, positions: {}, communities: {} });
    expect(receive).not.toHaveBeenCalled();

    fakeWorker.respond({ revision: 2, positions: { a: { x: 1, y: 2 } }, communities: {} });
    expect(receive).toHaveBeenCalledOnce();
    expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 2 }));
  });

  it('returns a defensive, runtime-immutable worker projection', () => {
    const fakeWorker = new FakeProjectionWorker();
    const client = new ProjectionWorkerClient(fakeWorker);
    const result = { revision: 2, positions: { a: { x: 1, y: 2 } }, communities: { a: 'one' } };

    client.request({ revision: 2, kind: 'orbit-community', entityIds: ['a'] });
    fakeWorker.respond(result);
    const latest = client.latest()!;

    expect(latest).not.toBe(result);
    (result.positions.a as { x: number }).x = 99;
    expect(latest.positions.a.x).toBe(1);
    expect(() => { (latest.positions.a as { x: number }).x = 42; }).toThrow();
    expect(() => { (latest.communities as Record<string, string>).a = 'changed'; }).toThrow();
  });
});
