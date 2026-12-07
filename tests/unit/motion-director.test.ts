import { describe, expect, it } from 'vitest';
import {
  createMotionDirector,
  type EffectFrameScheduler,
  type MotionFrameSink,
  type MotionRenderResult,
} from '../../src/renderer/effects/motion-director';
import type { EffectTick } from '../../src/renderer/effects/effects-types';

class FakeScheduler implements EffectFrameScheduler {
  currentTime = 0;
  private nextId = 1;
  private readonly callbacks = new Map<number, (timestamp: number) => void>();

  get pendingCount(): number {
    return this.callbacks.size;
  }

  now(): number {
    return this.currentTime;
  }

  requestFrame(callback: (timestamp: number) => void): number {
    const id = this.nextId++;
    this.callbacks.set(id, callback);
    return id;
  }

  cancelFrame(id: number): void {
    this.callbacks.delete(id);
  }

  capturePending(): (timestamp: number) => void {
    const callback = this.callbacks.values().next().value;
    if (!callback) throw new Error('No pending frame');
    return callback;
  }

  runFrame(timestamp: number): void {
    const entries = [...this.callbacks.entries()];
    this.callbacks.clear();
    this.currentTime = timestamp;
    for (const [, callback] of entries) callback(timestamp);
  }
}

class FakeSink implements MotionFrameSink {
  readonly renderedTicks: EffectTick[] = [];
  result: MotionRenderResult = { continuous: false };

  renderFrame(tick: EffectTick): MotionRenderResult {
    this.renderedTicks.push(tick);
    return this.result;
  }
}

function makeHarness() {
  const scheduler = new FakeScheduler();
  const sink = new FakeSink();
  const director = createMotionDirector(scheduler, sink);
  return { scheduler, sink, director };
}

describe('single-loop motion director', () => {
  it('coalesces invalidations into one pending frame without latching a transition', () => {
    const { scheduler, sink, director } = makeHarness();

    director.invalidate('state');
    director.invalidate('camera');
    director.invalidate('transition');

    expect(scheduler.pendingCount).toBe(1);
    expect(director.state).toBe('active');
    scheduler.runFrame(240);
    expect(sink.renderedTicks.at(-1)?.now).toBe(240);
    expect(director.state).toBe('idle');
  });

  it('uses frame timestamps, zeroes the first tick, and clamps later delta to 100 ms', () => {
    const { scheduler, sink, director } = makeHarness();
    sink.result = { continuous: true };

    director.invalidate('state');
    scheduler.runFrame(240);
    scheduler.runFrame(270);
    scheduler.runFrame(500);

    expect(sink.renderedTicks).toEqual([
      { now: 240, delta: 0, elapsed: 0 },
      { now: 270, delta: 30, elapsed: 30 },
      { now: 500, delta: 100, elapsed: 260 },
    ]);
    expect(scheduler.pendingCount).toBe(1);
  });

  it('stops unless the result is continuous or activeUntil is finite and in the future', () => {
    const { scheduler, sink, director } = makeHarness();

    sink.result = { continuous: false, activeUntil: 101 };
    director.invalidate('state');
    scheduler.runFrame(100);
    expect(scheduler.pendingCount).toBe(1);

    sink.result = { continuous: false, activeUntil: 101 };
    scheduler.runFrame(101);
    expect(scheduler.pendingCount).toBe(0);
    expect(director.state).toBe('idle');

    sink.result = { continuous: false, activeUntil: Number.POSITIVE_INFINITY };
    director.invalidate('camera');
    scheduler.runFrame(200);
    expect(scheduler.pendingCount).toBe(0);
  });

  it('restarts a stopped loop for state, camera, transition, and resize invalidations', () => {
    const { scheduler, sink, director } = makeHarness();

    for (const reason of ['state', 'camera', 'transition', 'resize'] as const) {
      director.invalidate(reason);
      expect(scheduler.pendingCount).toBe(1);
      scheduler.runFrame(scheduler.currentTime + 10);
      expect(scheduler.pendingCount).toBe(0);
    }

    expect(sink.renderedTicks).toHaveLength(4);
    expect(sink.renderedTicks.every(({ delta, elapsed }) => delta === 0 && elapsed === 0)).toBe(true);
  });

  it('records dirty work while hidden and resume never bypasses document visibility', () => {
    const { scheduler, sink, director } = makeHarness();

    director.setDocumentVisible(false);
    director.invalidate('state');
    director.resume();
    expect(director.state).toBe('paused');
    expect(scheduler.pendingCount).toBe(0);
    expect(sink.renderedTicks).toHaveLength(0);

    director.setDocumentVisible(true);
    expect(scheduler.pendingCount).toBe(1);
    scheduler.runFrame(50);
    expect(sink.renderedTicks).toEqual([{ now: 50, delta: 0, elapsed: 0 }]);
  });

  it('pause cancels a frame, records dirty work, and resume schedules only one current render', () => {
    const { scheduler, sink, director } = makeHarness();

    director.invalidate('state');
    director.pause();
    director.invalidate('camera');
    expect(director.state).toBe('paused');
    expect(scheduler.pendingCount).toBe(0);

    director.resume();
    director.resume();
    expect(scheduler.pendingCount).toBe(1);
    scheduler.runFrame(75);
    expect(sink.renderedTicks).toEqual([{ now: 75, delta: 0, elapsed: 0 }]);
  });

  it('resume renders current state even when pause began while idle', () => {
    const { scheduler, sink, director } = makeHarness();

    director.pause();
    director.resume();
    director.resume();
    expect(scheduler.pendingCount).toBe(1);
    scheduler.runFrame(80);
    expect(sink.renderedTicks).toEqual([{ now: 80, delta: 0, elapsed: 0 }]);
  });

  it('enabling Reduced Motion cancels RAF and renders once synchronously, then each invalidation renders once', () => {
    const { scheduler, sink, director } = makeHarness();
    scheduler.currentTime = 90;
    director.invalidate('state');

    director.setReducedMotion(true);
    expect(scheduler.pendingCount).toBe(0);
    expect(sink.renderedTicks).toEqual([{ now: 90, delta: 0, elapsed: 0 }]);

    scheduler.currentTime = 95;
    director.invalidate('camera');
    expect(sink.renderedTicks).toEqual([
      { now: 90, delta: 0, elapsed: 0 },
      { now: 95, delta: 0, elapsed: 0 },
    ]);
    expect(scheduler.pendingCount).toBe(0);
  });

  it('does not render synchronously in Reduced Motion while paused or hidden, but preserves dirty work', () => {
    const { scheduler, sink, director } = makeHarness();
    director.setReducedMotion(true);
    sink.renderedTicks.length = 0;
    director.pause();
    director.invalidate('state');
    director.resume();
    expect(sink.renderedTicks).toHaveLength(1);

    director.setDocumentVisible(false);
    director.invalidate('camera');
    expect(sink.renderedTicks).toHaveLength(1);
    director.setDocumentVisible(true);
    expect(sink.renderedTicks).toHaveLength(2);
  });

  it('only setTransitioning controls the transitioning state', () => {
    const { scheduler, director } = makeHarness();

    director.invalidate('transition');
    expect(director.state).toBe('active');
    director.setTransitioning(true);
    expect(director.state).toBe('transitioning');
    scheduler.runFrame(10);
    expect(director.state).toBe('transitioning');
    director.setTransitioning(false);
    expect(director.state).toBe('idle');
  });

  it('destroy is terminal and idempotent, and a captured callback cannot render late', () => {
    const { scheduler, sink, director } = makeHarness();
    director.invalidate('state');
    const staleCallback = scheduler.capturePending();

    director.destroy();
    director.destroy();
    expect(director.state).toBe('destroyed');
    expect(scheduler.pendingCount).toBe(0);

    staleCallback(100);
    director.invalidate('camera');
    director.resume();
    director.setDocumentVisible(true);
    director.setReducedMotion(true);
    director.setTransitioning(true);
    expect(sink.renderedTicks).toHaveLength(0);
    expect(scheduler.pendingCount).toBe(0);
    expect(director.state).toBe('destroyed');
  });

  it('does not retain false active state when the sink or scheduler throws', () => {
    const scheduler = new FakeScheduler();
    const sink: MotionFrameSink = {
      renderFrame() {
        throw new Error('render failed');
      },
    };
    const director = createMotionDirector(scheduler, sink);
    director.invalidate('state');
    expect(() => scheduler.runFrame(10)).toThrow('render failed');
    expect(director.state).toBe('idle');
    expect(scheduler.pendingCount).toBe(0);

    const throwingScheduler: EffectFrameScheduler = {
      now: () => 0,
      requestFrame: () => { throw new Error('schedule failed'); },
      cancelFrame: () => undefined,
    };
    const second = createMotionDirector(throwingScheduler, new FakeSink());
    expect(() => second.invalidate('state')).toThrow('schedule failed');
    expect(second.state).toBe('idle');
  });
});
