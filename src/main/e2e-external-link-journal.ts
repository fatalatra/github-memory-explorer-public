import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';

const E2E_EXTERNAL_LINK_JOURNAL = 'e2e-external-links.jsonl';

export function e2eExternalLinkJournalPath(baseDirectory: string): string {
  return join(baseDirectory, E2E_EXTERNAL_LINK_JOURNAL);
}

export function createE2eExternalLinkJournal(
  baseDirectory: string,
): (url: string) => Promise<void> {
  const journalPath = e2eExternalLinkJournalPath(baseDirectory);
  return (url: string) => appendFile(journalPath, `${JSON.stringify(url)}\n`, 'utf8');
}
