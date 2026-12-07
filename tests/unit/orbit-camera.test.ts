import { describe, expect, it, vi } from 'vitest';
import { createOrbitCameraPublisher } from '../../src/renderer/modes/GalaxyView';
import type { SemanticTier } from '../../src/renderer/graph/semantic-lod';

describe('Orbit camera publication', () => {
  it('keeps the local zoom label current while publishing React tier changes only at crossings', () => {
    const semanticTierRef: { current: SemanticTier } = { current: 'structural' };
    const onTierChange = vi.fn();
    const onCameraRatioChange = vi.fn();
    const scheduled: FrameRequestCallback[] = [];
    const publisher = createOrbitCameraPublisher(
      semanticTierRef,
      onTierChange,
      onCameraRatioChange,
      (callback) => {
        scheduled.push(callback);
        return scheduled.length;
      },
    );

    publisher.offer({ x: 0, y: 0, scale: 1 });
    scheduled.shift()!(16);
    expect(onTierChange).not.toHaveBeenCalled();
    expect(onCameraRatioChange).toHaveBeenCalledExactlyOnceWith(1);

    publisher.offer({ x: 0, y: 0, scale: 1.5 });
    scheduled.shift()!(32);
    expect(onTierChange).toHaveBeenCalledExactlyOnceWith('focus');
    expect(onCameraRatioChange).toHaveBeenLastCalledWith(1 / 1.5);

    publisher.offer({ x: 0, y: 0, scale: 1.43 });
    scheduled.shift()!(48);
    expect(onTierChange).toHaveBeenCalledOnce();
    expect(onCameraRatioChange).toHaveBeenCalledTimes(3);
    expect(onCameraRatioChange).toHaveBeenLastCalledWith(1 / 1.43);
  });
});
