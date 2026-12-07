import { RafCameraPublisher, type FrameScheduler, type RenderCameraState } from '../graph/camera-contract';
import { resolveSemanticTier, type SemanticTier } from '../graph/semantic-lod';

export interface OrbitCameraTierRef {
  current: SemanticTier;
}

export interface OrbitCameraPublisher {
  offer(camera: RenderCameraState): void;
}

export function createOrbitCameraPublisher(
  semanticTierRef: OrbitCameraTierRef,
  onTierChange: (tier: SemanticTier) => void,
  onCameraRatioChange: (ratio: number) => void,
  scheduleFrame: FrameScheduler,
): OrbitCameraPublisher {
  const publisher = new RafCameraPublisher((camera) => {
    onCameraRatioChange(1 / camera.scale);
    const nextTier = resolveSemanticTier(camera.scale, semanticTierRef.current);
    if (nextTier === semanticTierRef.current) return;
    semanticTierRef.current = nextTier;
    onTierChange(nextTier);
  }, scheduleFrame);
  return {
    offer: (camera) => publisher.offer(camera),
  };
}
