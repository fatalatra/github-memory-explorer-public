import { useEffect, useRef, type ReactElement } from 'react';
import { Application, BitmapText, Container, Graphics } from 'pixi.js';
import type { SystemMapCameraSnapshot } from './system-map-camera';
import type { SystemMapLayout } from './system-map-layout';
import type { SystemMapScene } from './system-map-pixi-scene';

export interface SystemMapPixiViewProps {
  readonly scene: SystemMapScene;
  readonly layout: SystemMapLayout;
  readonly onSelect?: (id: string) => void;
  readonly onHover?: (id: string | undefined) => void;
  readonly onFocus?: (id: string) => void;
}

interface CameraWorld {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

function drawScene(world: Container, scene: SystemMapScene): void {
  const grid = new Graphics();
  grid.setStrokeStyle({ color: '#406270', alpha: 0.34, width: 1 });
  for (let x = -200; x <= 1_200; x += 64) grid.moveTo(x, -120).lineTo(x, 780).stroke();
  for (let y = -120; y <= 780; y += 64) grid.moveTo(-200, y).lineTo(1_200, y).stroke();
  world.addChild(grid);

  const cableLayer = new Graphics();
  for (const edge of scene.edges) {
    cableLayer.setStrokeStyle({ color: edge.color, alpha: edge.structural ? 0.82 : 0.46, width: edge.structural ? 4 : 2 });
    edge.cable.points.forEach((point, index) => {
      if (index === 0) cableLayer.moveTo(point.x, point.y);
      else cableLayer.lineTo(point.x, point.y);
    });
    cableLayer.stroke();
  }
  world.addChild(cableLayer);

  const labelIds = new Set(scene.labelIds);
  for (const node of scene.nodes) {
    const card = new Graphics();
    const left = node.x - node.width / 2;
    const top = node.y - node.height / 2;
    card.roundRect(left, top, node.width, node.height, node.kind === 'entity' ? 10 : 16)
      .fill({ color: '#0c141c', alpha: node.kind === 'core' ? 0.98 : 0.94 })
      .stroke({ color: node.color, alpha: node.selected || node.hovered ? 1 : 0.72, width: node.kind === 'sector' ? 3 : 2 });
    world.addChild(card);
    if (!labelIds.has(node.id)) continue;
    const label = new BitmapText({
      text: node.label,
      style: { fontFamily: '"IBM Plex Sans", sans-serif', fontSize: node.kind === 'core' ? 16 : 13, fill: '#e9ebf0' },
    });
    label.x = left + 14;
    label.y = top + 12;
    world.addChild(label);
  }
}

function eventWorldPoint(host: HTMLElement, event: MouseEvent, camera: CameraWorld): { readonly x: number; readonly y: number } {
  const rect = host.getBoundingClientRect();
  return Object.freeze({
    x: (event.clientX - rect.left - camera.x) / camera.scale,
    y: (event.clientY - rect.top - camera.y) / camera.scale,
  });
}

/** A canvas-only System Map surface. React keeps HUD/a11y data, Pixi owns every visible graph primitive. */
export function SystemMapPixiView({ scene, layout: _layout, onSelect, onHover, onFocus }: SystemMapPixiViewProps): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<Container | undefined>(undefined);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const callbacksRef = useRef({ onSelect, onHover, onFocus });
  callbacksRef.current = { onSelect, onHover, onFocus };

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return undefined;
    let disposed = false;
    let app: Application | undefined;
    let world: Container | undefined;
    let camera: SystemMapCameraSnapshot = { x: 0, y: 0, scale: 1, userControlled: false };
    let nodePointerId: number | undefined;
    const updateCamera = (next: SystemMapCameraSnapshot): void => {
      camera = next;
      if (world !== undefined) {
        world.position.set(next.x, next.y);
        world.scale.set(next.scale);
      }
    };
    const pointerMove = (event: PointerEvent): void => {
      const point = eventWorldPoint(host, event, camera);
      const hit = sceneRef.current.hitIndex.hit(point.x, point.y);
      callbacksRef.current.onHover?.(hit?.id);
    };
    const pointerDown = (event: PointerEvent): void => {
      const point = eventWorldPoint(host, event, camera);
      if (sceneRef.current.hitIndex.hit(point.x, point.y) === undefined) return;
      // Stop before BlueprintView's camera listener captures this pointer. The
      // paired pointerup will then reach this host and select the exact hit.
      nodePointerId = event.pointerId;
      event.stopPropagation();
    };
    const pointerLeave = (): void => callbacksRef.current.onHover?.(undefined);
    const pointerUp = (event: PointerEvent): void => {
      if (nodePointerId !== event.pointerId) return;
      nodePointerId = undefined;
      const point = eventWorldPoint(host, event, camera);
      const hit = sceneRef.current.hitIndex.hit(point.x, point.y);
      if (hit !== undefined) callbacksRef.current.onSelect?.(hit.id);
    };
    const doubleClick = (event: MouseEvent): void => {
      const point = eventWorldPoint(host, event, camera);
      const hit = sceneRef.current.hitIndex.hit(point.x, point.y);
      if (hit !== undefined) callbacksRef.current.onFocus?.(hit.id);
    };
    const onCamera = (event: Event): void => updateCamera((event as CustomEvent<SystemMapCameraSnapshot>).detail);
    host.addEventListener('gme:system-map-camera', onCamera);
    host.addEventListener('pointerdown', pointerDown);
    host.addEventListener('pointermove', pointerMove);
    host.addEventListener('pointerleave', pointerLeave);
    host.addEventListener('pointerup', pointerUp);
    host.addEventListener('dblclick', doubleClick);

    void (async () => {
      const next = new Application();
      await next.init({
        resizeTo: host,
        backgroundAlpha: 0,
        antialias: true,
        autoDensity: true,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
      });
      if (disposed) {
        next.destroy(true, { children: true });
        return;
      }
      app = next;
      const canvas = next.canvas;
      canvas.dataset.systemMapCanvas = 'true';
      canvas.setAttribute('aria-hidden', 'true');
      host.append(canvas);
      world = new Container();
      worldRef.current = world;
      next.stage.addChild(world);
      drawScene(world, sceneRef.current);
      updateCamera(camera);
    })();

    return () => {
      disposed = true;
      host.removeEventListener('gme:system-map-camera', onCamera);
      host.removeEventListener('pointerdown', pointerDown);
      host.removeEventListener('pointermove', pointerMove);
      host.removeEventListener('pointerleave', pointerLeave);
      host.removeEventListener('pointerup', pointerUp);
      host.removeEventListener('dblclick', doubleClick);
      app?.destroy(true, { children: true });
      worldRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    const world = worldRef.current;
    if (world === undefined) return;
    const children = world.removeChildren();
    children.forEach((child) => child.destroy({ children: true }));
    drawScene(world, scene);
  }, [scene]);

  return (
    <div
      ref={hostRef}
      className="system-map-pixi-world"
      data-system-map-world="true"
      data-system-map-pixi-world="true"
      data-system-map-viewport="true"
      data-system-map-detail={scene.tier === 'overview' ? 'overview' : scene.tier === 'structural' ? 'branches' : 'details'}
      data-system-map-scale="1.000"
      data-system-cables="true"
      data-rendered-node-count={scene.displayedNodeIds.length}
      data-rendered-edge-count={scene.displayedEdgeIds.length}
      data-rendered-label-count={scene.labelIds.length}
      data-semantic-tier={scene.tier}
      aria-label="System Map relationship topology"
    >
      <ul className="sr-only" aria-label="Displayed System Map entities">
        {scene.nodes.map((node) => <li key={node.id} data-system-node-id={node.id} data-system-node-type={node.kind}>{node.label}</li>)}
      </ul>
    </div>
  );
}
