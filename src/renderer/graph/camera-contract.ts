export interface RenderCameraState {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

export type FrameScheduler = (callback: FrameRequestCallback) => number;

export class RafCameraPublisher {
  private pending: RenderCameraState | undefined;
  private scheduled = false;

  constructor(
    private readonly publish: (camera: RenderCameraState) => void,
    private readonly schedule: FrameScheduler = requestAnimationFrame,
  ) {}

  offer(camera: RenderCameraState): void {
    this.pending = camera;
    if (this.scheduled) return;
    this.scheduled = true;
    this.schedule(() => this.flush());
  }

  private flush(): void {
    this.scheduled = false;
    const camera = this.pending;
    this.pending = undefined;
    if (camera !== undefined) this.publish(camera);
  }
}
