export type E2eRecoveryScenario =
  | 'projection-failure-once'
  | 'invalid-refresh-candidate'
  | 'empty-first-run';

const RECOVERY_SCENARIOS = new Set<E2eRecoveryScenario>([
  'projection-failure-once',
  'invalid-refresh-candidate',
  'empty-first-run',
]);

export function requestedE2eRecoveryScenario(): E2eRecoveryScenario | undefined {
  if (typeof location === 'undefined') return undefined;
  const value = new URLSearchParams(location.search).get('recoveryScenario');
  return value !== null && RECOVERY_SCENARIOS.has(value as E2eRecoveryScenario)
    ? value as E2eRecoveryScenario
    : undefined;
}
