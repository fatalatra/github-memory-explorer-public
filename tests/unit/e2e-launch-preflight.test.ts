import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { assertBuiltAppArtifacts, launchBuiltApp } from '../e2e/helpers';

const temporaryRoots: string[] = [];

async function temporaryAppRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'github-memory-explorer-build-preflight-'));
  temporaryRoots.push(root);
  return root;
}

async function writeArtifact(root: string, relativePath: string): Promise<void> {
  const artifact = join(root, relativePath);
  await mkdir(join(artifact, '..'), { recursive: true });
  await writeFile(artifact, 'artifact', 'utf8');
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('packaged E2E launch preflight', () => {
  test.each([
    ['main process entry', 'dist/index.html'],
    ['renderer entry', 'dist-electron/main/main.js'],
  ])('rejects when the %s is missing', async (_missing, presentArtifact) => {
    const root = await temporaryAppRoot();
    await writeArtifact(root, presentArtifact);

    await expect(assertBuiltAppArtifacts(root))
      .rejects.toThrow('Built Electron artifacts are missing. Run npm run build before launching packaged E2E tests.');
  });

  test('fails before invoking Electron when a temporary app root has no build artifacts', async () => {
    const root = await temporaryAppRoot();
    let launcherCalls = 0;

    await expect(launchBuiltApp({
      appRoot: root,
      launchElectron: async () => {
        launcherCalls += 1;
        throw new Error('Electron launcher must not be called');
      },
    })).rejects.toThrow('Built Electron artifacts are missing. Run npm run build before launching packaged E2E tests.');

    expect(launcherCalls).toBe(0);
    await expect(access(join(root, 'dist-electron', 'main', 'main.js'))).rejects.toThrow();
  });
});
