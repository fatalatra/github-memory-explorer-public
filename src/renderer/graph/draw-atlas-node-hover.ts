import type { NodeHoverDrawingFunction } from 'sigma/rendering';



import type {

  MemoryEdgeAttributes,

  MemoryNodeAttributes,

} from './create-graph';



const HOVER_OUTLINE = 'rgba(201, 160, 106, 0.75)';



/**

 * Hover chrome only — never paint the label here.

 * Labels stay on the Sigma labels layer (`drawViewportSafeNodeLabel`);

 * double-drawing caused stacked glyphs like "PPrroductscts".

 */

export const drawAtlasNodeHover: NodeHoverDrawingFunction<

  MemoryNodeAttributes,

  MemoryEdgeAttributes

> = (context, data): void => {

  const radius = Math.max(data.size + 3, 6);

  context.save();

  context.beginPath();

  context.arc(data.x, data.y, radius, 0, Math.PI * 2);

  context.strokeStyle = HOVER_OUTLINE;

  context.lineWidth = 1.25;

  context.stroke();

  context.beginPath();

  context.arc(data.x, data.y, Math.max(1.5, data.size), 0, Math.PI * 2);

  context.fillStyle = data.color;

  context.fill();

  context.strokeStyle = 'rgba(255, 255, 255, 0.35)';

  context.lineWidth = 1;

  context.stroke();

  context.restore();

};



export const drawOrbitNodeHover: NodeHoverDrawingFunction<

  MemoryNodeAttributes,

  MemoryEdgeAttributes

> = (context, data): void => {

  const radius = Math.max(data.size + 2.5, 5);

  context.save();

  context.beginPath();

  context.arc(data.x, data.y, radius, 0, Math.PI * 2);

  context.strokeStyle = 'rgba(201, 160, 106, 0.8)';

  context.lineWidth = 1.15;

  context.stroke();

  context.restore();

};


