import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const E2E_USER_DATA_PREFIX = 'github-memory-explorer-e2e-';
export const E2E_NETWORK_ATTEMPT_JOURNAL = 'e2e-network-attempt-count.json';

export interface BundledSnapshotPathOptions {
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly mainDirectory: string;
}

export interface BeforeRequestDetails {
  readonly url: string;
}

export type BeforeRequestCallback = (response: { readonly cancel: boolean }) => void;
export type BeforeRequestListener = (
  details: BeforeRequestDetails,
  callback: BeforeRequestCallback,
) => void;

export interface WebRequestPolicyPort {
  onBeforeRequest(
    filter: { readonly urls: readonly string[] },
    listener: BeforeRequestListener,
  ): void;
}

export interface RemoteRequestBlockerOptions {
  readonly journalDirectory?: string;
}

export function resolveE2eUserDataDirectory(requested: string): string {
  if (!path.isAbsolute(requested)) {
    throw new TypeError('E2E userData directory must be an absolute path');
  }
  const resolved = path.resolve(requested);
  const temporaryRoot = path.resolve(tmpdir());
  const fromTemporaryRoot = path.relative(temporaryRoot, resolved);
  if (fromTemporaryRoot === ''
    || fromTemporaryRoot.startsWith('..')
    || path.isAbsolute(fromTemporaryRoot)
    || !path.basename(resolved).startsWith(E2E_USER_DATA_PREFIX)) {
    throw new TypeError('E2E userData directory is outside the isolated OS-temp boundary');
  }
  return resolved;
}

export function resolveBundledSnapshotPath(options: BundledSnapshotPathOptions): string {
  return options.isPackaged
    ? path.resolve(options.resourcesPath, 'baseline-v2.json')
    : path.resolve(options.mainDirectory, '..', '..', 'resources', 'baseline-v2.json');
}

export function e2eNetworkAttemptJournalPath(baseDirectory: string): string {
  return path.join(resolveE2eUserDataDirectory(baseDirectory), E2E_NETWORK_ATTEMPT_JOURNAL);
}

function writeAttemptCount(journalPath: string, count: number): void {
  writeFileSync(
    journalPath,
    `${JSON.stringify({ blockedRemoteRequestAttempts: count })}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );
}

export function installRemoteRequestBlocker(
  webRequest: WebRequestPolicyPort,
  options: RemoteRequestBlockerOptions = {},
): void {
  let blockedRemoteRequestAttempts = 0;
  const journalPath = options.journalDirectory === undefined
    ? undefined
    : e2eNetworkAttemptJournalPath(options.journalDirectory);
  if (journalPath !== undefined) writeAttemptCount(journalPath, blockedRemoteRequestAttempts);

  webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => {
      blockedRemoteRequestAttempts += 1;
      if (journalPath !== undefined) {
        try {
          writeAttemptCount(journalPath, blockedRemoteRequestAttempts);
        } catch {
          // The deny decision is security-critical; E2E diagnostics are not.
        }
      }
      callback({ cancel: true });
    },
  );
}
