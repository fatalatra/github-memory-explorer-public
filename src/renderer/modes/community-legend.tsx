import type { ReactElement } from 'react';
import type { CommunityLegendEntry } from '../graph/community-colors';

/**
 * Non-interactive Orbit HUD listing the top detected communities (plan §6.3
 * P2.1 visual). The panel is pure presentation: `pointer-events: none` in
 * app.css keeps Sigma the single interactive surface, and marker colors come
 * from the same communityColor mapping as the node tints.
 */
export function CommunityLegend({
  entries,
}: {
  readonly entries: readonly CommunityLegendEntry[];
}): ReactElement | null {
  if (entries.length === 0) return null;
  return (
    <aside className="community-legend" aria-label="Detected communities" data-testid="community-legend">
      <h2 className="community-legend-title">Communities</h2>
      <ol className="community-legend-list">
        {entries.map((entry) => (
          <li key={entry.id} className="community-legend-row" data-community-id={entry.id}>
            <span
              className="community-legend-dot"
              style={{ background: entry.color }}
              aria-hidden="true"
            />
            <span className="community-legend-name">{entry.name}</span>
            <span className="community-legend-size">{entry.size}</span>
          </li>
        ))}
      </ol>
    </aside>
  );
}
