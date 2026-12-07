import type { LayoutName } from '../../shared/contracts';
import type { GraphEffectsState } from '../effects/effects-types';

export interface GraphInteractionState {
  readonly selectedEntityId?: string;
  readonly hoveredEntityId?: string;
}

export interface GraphEventBridge {
  readonly onSelectEntity?: (id: string | undefined) => void;
  readonly onHoverEntity?: (id: string | undefined) => void;
  readonly onCameraRatioChange?: (ratio: number) => void;
}

export type PrioritizedLabelIds = readonly string[];

export interface LayoutTransitionBoundary {
  readonly layout: LayoutName;
  readonly generation: number;
  readonly reducedMotion: boolean;
  readonly animated: boolean;
  readonly startedAt: number;
}

export interface LayoutSettledBoundary extends LayoutTransitionBoundary {
  readonly settledAt: number;
  readonly duration: number;
}

export interface LayoutTransitionObserver {
  readonly onStart?: (boundary: LayoutTransitionBoundary) => void;
  readonly onSettled?: (boundary: LayoutSettledBoundary) => void;
}

export interface GraphView {
  mount(container: HTMLElement): void;
  setVisibility(nodeIds: ReadonlySet<string>, edgeIds?: ReadonlySet<string>): void;
  setInteraction(state: GraphInteractionState): void;
  setEffectsState(state: GraphEffectsState): void;
  setPrioritizedLabels(nodeIds?: PrioritizedLabelIds): void;
  transitionTo(
    layout: LayoutName,
    reducedMotion: boolean,
    observer?: LayoutTransitionObserver,
  ): Promise<void>;
  focusEntity(id: string): Promise<void>;
  fit(): Promise<void>;
  zoomBy(factor: number): Promise<void>;
  reset(): Promise<void>;
  destroy(): void;
}
