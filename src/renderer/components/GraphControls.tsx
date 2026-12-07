import { Maximize2, Minus, Plus } from 'lucide-react';
import type { Ref } from 'react';

export interface GraphControlsProps {
  zoomLabel: string;
  zoomLabelRef?: Ref<HTMLOutputElement>;
  canZoomIn: boolean;
  canZoomOut: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
}

export function GraphControls({
  zoomLabel,
  zoomLabelRef,
  canZoomIn,
  canZoomOut,
  onZoomIn,
  onZoomOut,
  onFit,
}: GraphControlsProps) {
  return (
    <div className="graph-controls" role="group" aria-label="Graph controls">
      <button className="icon-button control" type="button" aria-label="Zoom out" disabled={!canZoomOut} onClick={onZoomOut}>
        <Minus size={16} aria-hidden="true" />
      </button>
      <output ref={zoomLabelRef} className="zoom-label" aria-label="Zoom level">{zoomLabel}</output>
      <button className="icon-button control" type="button" aria-label="Zoom in" disabled={!canZoomIn} onClick={onZoomIn}>
        <Plus size={16} aria-hidden="true" />
      </button>
      <button className="icon-button control" type="button" aria-label="Fit graph" onClick={onFit}>
        <Maximize2 size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
