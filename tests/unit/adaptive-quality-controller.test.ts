import { describe, expect, it, vi } from 'vitest';
import {
  createAdaptiveQualityController,
  type AdaptiveQualityControllerPort,
} from '../../src/renderer/effects/adaptive-quality-controller';

function makeHarness(initialPreference: 'auto' | 'ultra' = 'auto') {
  let now = 0;
  const controller = createAdaptiveQualityController({
    initialPreference,
    now: () => now,
  });

  return {
    controller,
    setNow(value: number) {
      now = value;
    },
  };
}

function beginTelemetry(controller: AdaptiveQualityControllerPort, timestamp = 0): number {
  controller.setEffectsActive(true);
  controller.recordFrame(timestamp);
  return timestamp;
}

function recordWindow(
  controller: AdaptiveQualityControllerPort,
  start: number,
  interval: number,
): number {
  let timestamp = start;
  while (timestamp - start < 1_000) {
    timestamp += interval;
    controller.recordFrame(timestamp);
  }
  return timestamp;
}

describe('adaptive effects quality controller', () => {
  it('starts Auto at Balanced and never auto-upgrades to Ultra', () => {
    const { controller } = makeHarness('auto');
    expect(controller.tier).toBe('balanced');

    let timestamp = beginTelemetry(controller);
    controller.setCameraMoving(false);
    for (let index = 0; index < 20; index += 1) {
      timestamp = recordWindow(controller, timestamp, 16);
    }

    expect(controller.tier).toBe('balanced');
  });

  it('starts explicit Ultra at Ultra and keeps it through bad frames', () => {
    const { controller } = makeHarness('ultra');
    expect(controller.tier).toBe('ultra');

    let timestamp = beginTelemetry(controller);
    controller.recordLongTask(500, timestamp);
    timestamp = recordWindow(controller, timestamp, 40);
    timestamp = recordWindow(controller, timestamp, 40);
    recordWindow(controller, timestamp, 40);

    expect(controller.tier).toBe('ultra');
  });

  it('keeps Auto on Balanced through bad windows and long tasks', () => {
    const { controller } = makeHarness();
    let timestamp = beginTelemetry(controller);

    timestamp = recordWindow(controller, timestamp, 40);
    timestamp = recordWindow(controller, timestamp, 40);
    recordWindow(controller, timestamp, 40);
    controller.recordLongTask(250, timestamp);

    expect(controller.tier).toBe('balanced');
  });

  it('switches preference Ultra ↔ Auto and updates tier immediately', () => {
    const { controller } = makeHarness('auto');
    expect(controller.tier).toBe('balanced');

    controller.setPreference('ultra');
    expect(controller.tier).toBe('ultra');

    controller.setPreference('auto');
    expect(controller.tier).toBe('balanced');
  });

  it('treats same-preference calls as no-ops', () => {
    const { controller } = makeHarness();
    controller.setPreference('auto');
    expect(controller.tier).toBe('balanced');
  });

  it('ignores long tasks while effects are inactive', () => {
    const { controller } = makeHarness('ultra');

    controller.recordLongTask(250, 10);

    expect(controller.tier).toBe('ultra');
  });

  it('notifies subscribers only on actual tier changes and destroy is terminal', () => {
    const { controller, setNow } = makeHarness();
    const listener = vi.fn();
    const unsubscribe = controller.subscribe(listener);
    controller.setPreference('auto');
    expect(listener).not.toHaveBeenCalled();

    controller.setPreference('ultra');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith('ultra');

    setNow(20_000);
    controller.setPreference('auto');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith('balanced');

    controller.destroy();
    controller.destroy();
    unsubscribe();
    controller.setPreference('ultra');
    controller.setEffectsActive(true);
    controller.recordLongTask(500, 30_000);
    controller.recordFrame(30_000);
    controller.setCameraMoving(true);
    controller.subscribe(listener);

    expect(controller.preference).toBe('auto');
    expect(controller.tier).toBe('balanced');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
