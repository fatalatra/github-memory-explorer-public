import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import baseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';
import { createExplorerStore } from '../../src/renderer/app/explorer-store';
import { CommandBar } from '../../src/renderer/components/CommandBar';
import { createAppearanceReducers } from '../../src/renderer/graph/appearance-reducers';
import { createGraph } from '../../src/renderer/graph/create-graph';
import { LayoutRegistry } from '../../src/renderer/graph/layout-registry';
import { BlueprintView } from '../../src/renderer/modes/BlueprintView';
import { shouldRenderSystemMapRelationship } from '../../src/renderer/modes/SystemMapDiagram';

const snapshot = baseline as SnapshotV2;

describe('approved System Map surface', () => {
  it('renders the approved fixed topology without mounting a Sigma graph', () => {
    const graph = createGraph(snapshot);
    const layouts = new LayoutRegistry(snapshot.layouts, graph.nodes());
    const store = createExplorerStore({ mode: 'blueprint' });
    const markup = renderToStaticMarkup(createElement(BlueprintView, {
      snapshot,
      graph,
      layouts,
      store,
      snapshotGeneration: 1,
      effectsQuality: 'auto',
      reducedMotion: false,
    }));

    expect(markup).toContain('data-system-map-view="true"');
    expect(markup).toContain('data-system-map-diagram="true"');
    expect(markup).toContain('data-system-map-world="true"');
    expect(markup).toContain('data-system-map-detail="overview"');
    expect(markup).toContain('Memory core');
    expect(markup).toContain('79 entities');
    expect(markup).toContain('83 relationships');
    expect(markup).toContain('data-system-node-type="domain"');
    // Overview keeps repositories out of the landing composition.
    expect(markup).not.toContain('data-system-node-type="repository"');
    expect(markup).toContain('data-system-cables="true"');
    expect(markup).not.toContain('data-graph-mode="blueprint"');
    expect(markup).not.toContain('github-memory-graph');
  });

  it('shows repository cards after scoping a domain on System Map', () => {
    const graph = createGraph(snapshot);
    const layouts = new LayoutRegistry(snapshot.layouts, graph.nodes());
    const trading = snapshot.entities.find((entity) => entity.label === 'Trading')!;
    const store = createExplorerStore({
      mode: 'blueprint',
      selectedEntityId: trading.id,
      structuralScope: { kind: 'domain', id: trading.id },
    });
    const markup = renderToStaticMarkup(createElement(BlueprintView, {
      snapshot,
      graph,
      layouts,
      store,
      snapshotGeneration: 1,
      effectsQuality: 'auto',
      reducedMotion: false,
    }));

    expect(markup).toContain('data-system-map-detail="branches"');
    expect(markup).toContain('data-system-map-focus="domain"');
    expect(markup).toContain('data-system-node-type="repository"');
    // Focused domain: only one domain card remains on the canvas.
    expect(markup).toContain('Trading');
    const domainCards = markup.match(/data-system-node-type="domain"/g) ?? [];
    expect(domainCards).toHaveLength(1);
  });

  it('shows only Orbit Map and System Map names', () => {
    const markup = renderToStaticMarkup(createElement(CommandBar, {
      mode: 'galaxy',
      scopeLabel: 'All memory',
      isFiltered: false,
      onOpenPalette: () => undefined,
      onModeChange: () => undefined,
      onOpenSourceStatus: () => undefined,
    }));

    expect(markup).toContain('Orbit Map');
    expect(markup).toContain('System Map');
    expect(markup).not.toContain('Chronicle');
    expect(markup).not.toContain('aria-label="Galaxy"');
    expect(markup).not.toContain('aria-label="Blueprint"');
  });

  it('keeps selected nodes on their branch color instead of forcing orange', () => {
    const graph = createGraph(snapshot);
    const signalPlatform = snapshot.entities.find((entity) => entity.label === 'signal-platform')!;
    const reducers = createAppearanceReducers(graph, new Set(graph.nodes()), {
      selectedEntityId: signalPlatform.id,
    });

    expect(reducers.nodeReducer(
      signalPlatform.id,
      graph.getNodeAttributes(signalPlatform.id),
    )).toMatchObject({
      color: '#6d8fa6',
      highlighted: true,
    });
  });

  it('hides detail relationship cables until the user zooms into details', () => {
    expect(shouldRenderSystemMapRelationship('overview', 'repository', 'entity')).toBe(false);
    expect(shouldRenderSystemMapRelationship('overview', 'sector', 'repository')).toBe(false);
    expect(shouldRenderSystemMapRelationship('branches', 'sector', 'repository')).toBe(true);
    expect(shouldRenderSystemMapRelationship('details', 'repository', 'entity')).toBe(true);
  });

});
