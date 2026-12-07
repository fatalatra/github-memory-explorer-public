export type RefreshSource = 'startup' | 'manual';
export type RefreshOutcome = 'complete' | 'partial' | 'cancelled' | 'failed';

export interface RefreshOutcomePresentation {
  readonly statusText: string;
  readonly shouldAcceptSnapshot: boolean;
  readonly preservesProjection: boolean;
}

export function shouldApplyRefreshProgress(refreshTerminal: boolean): boolean {
  return !refreshTerminal;
}

export function resolveRefreshOutcome(
  source: RefreshSource,
  outcome: RefreshOutcome,
): RefreshOutcomePresentation {
  const prefix = source === 'startup' ? 'Startup refresh' : 'Refresh';
  switch (outcome) {
    case 'complete':
      return { statusText: `${prefix} complete`, shouldAcceptSnapshot: true, preservesProjection: false };
    case 'partial':
      return {
        statusText: `${prefix} complete with partial coverage`,
        shouldAcceptSnapshot: true,
        preservesProjection: false,
      };
    case 'cancelled':
      return { statusText: `${prefix} cancelled`, shouldAcceptSnapshot: false, preservesProjection: true };
    case 'failed':
      return {
        statusText: `${prefix} failed; last-known-good snapshot retained`,
        shouldAcceptSnapshot: false,
        preservesProjection: true,
      };
  }
}
