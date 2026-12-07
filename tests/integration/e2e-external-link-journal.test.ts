import { readFile } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createE2eExternalLinkJournal,
  e2eExternalLinkJournalPath,
} from '../../src/main/e2e-external-link-journal';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => (
    rm(directory, { recursive: true, force: true })
  )));
});

describe('deterministic E2E external-link journal', () => {
  it('records accepted URLs inside the isolated profile without opening the network', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'github-memory-explorer-e2e-journal-'));
    directories.push(directory);
    const record = createE2eExternalLinkJournal(directory);
    const url = 'https://github.com/fatalatra/signal-platform';

    await record(url);

    await expect(readFile(e2eExternalLinkJournalPath(directory), 'utf8'))
      .resolves.toBe(`${JSON.stringify(url)}\n`);
  });
});
