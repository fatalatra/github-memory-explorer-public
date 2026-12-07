import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import generatedBaseline from '../../resources/baseline-v2.json';
import type { SnapshotV2 } from '../../src/shared/contracts';
import { migrateV1 } from '../../src/shared/migrate-v1';
import { assertSafeSnapshot, normalizeSafeText } from '../../src/shared/safety';
import { makeSafeSnapshot, prohibitedFieldSnapshots } from '../fixtures/prohibited-fields';
import { describe, expect, it } from 'vitest';

/**
 * The V1 corpus lives OUTSIDE the repo (never vendored — it was imported from a sibling
 * checkout since the initial commit 09c22f1). Tests that need it are skipped unless the
 * dataset is found; to enable them, place github-memory-dataset.json at
 * <repo>/../../work/github-memory/ or point GME_V1_DATASET at the file, e.g.
 * GME_V1_DATASET=/path/to/github-memory-dataset.json npx vitest run
 */
const datasetPath = process.env.GME_V1_DATASET
  ?? resolve(process.cwd(), '..', '..', 'work', 'github-memory', 'github-memory-dataset.json');
const datasetAvailable = existsSync(datasetPath);
const baseline: unknown = datasetAvailable
  ? JSON.parse(readFileSync(datasetPath, 'utf8'))
  : undefined;

describe('safe text normalization', () => {
  it('normalizes NFKC before scanning', () => {
    expect(normalizeSafeText('ＲＥＡＤＭＥ．ｍｄ')).toBe('README.md');
    expect(() => normalizeSafeText('ｐａｓｓｗｏｒｄ＝secret-value')).toThrow(/forbidden/i);
  });

  it('rejects control characters, bidi controls, and text over the retained limit', () => {
    expect(() => normalizeSafeText('line one\nline two')).toThrow(/control/i);
    expect(() => normalizeSafeText('safe\u202Emisdirected')).toThrow(/bidi/i);
    expect(() => normalizeSafeText('x'.repeat(421))).toThrow(/length/i);
  });

  it.each(['\u200B', '\u034F', '\uFE0F'])(
    'rejects invisible Unicode U+%s that could split a forbidden token',
    (character) => {
      expect(() => normalizeSafeText(`pass${character}word=secret-value`)).toThrow(/ignorable|format|control/i);
    },
  );

  it('does not apply machine-ID phone exemptions to ordinary retained text', () => {
    expect(() => normalizeSafeText('20255550123a')).toThrow(/forbidden/i);
  });

  it.each(['p\u0430ssword=secret-value', 'p\u03B1ssword=secret-value'])(
    'rejects a common-script confusable credential key: %s',
    (value) => expect(() => normalizeSafeText(value)).toThrow(/forbidden/i),
  );

  it.each([
    'log\u0131nid=alice',
    'p\u0251ssword=secret-value',
    'pa\u017F\u017Fword=secret-value',
    'passw\u03BFrd=secret-value',
    't\u043Eken=secret-value',
  ])('rejects an ASCII-position protected key with a non-ASCII confusable: %s', (value) => {
    expect(() => normalizeSafeText(value)).toThrow(/confusable|protected|forbidden/i);
  });

  it.each([
    'Mention p\u0251ssword in ordinary prose',
    'p\u0251sswordless=enabled',
    'log\u0131nStatus=готово',
    'buildВерсия=готово',
  ])('allows a nearby non-protected confusable or benign mixed-script form: %s', (value) => {
    expect(normalizeSafeText(value)).toBe(value);
  });

  it('rejects a Cyrillic confusable outside the legacy hand-written skeleton', () => {
    expect(() => normalizeSafeText('passwor\u0501=secret-value')).toThrow(/confusable|mixed|forbidden/i);
  });

  it.each([
    'раѕѕԝогԁ=secret-value',
    'ѕесгет=secret-value',
    'τοκεν=secret-value',
  ])('rejects an all-single-script confusable protected assignment key: %s', (value) => {
    expect(() => normalizeSafeText(value)).toThrow(/confusable|protected|forbidden/i);
  });

  it.each([
    '"password " : "correct-horse"',
    '`password`: `correct-horse`',
    '[password]: correct-horse',
    '`password` = secret-value',
    '[password] = secret-value',
    '( password ) : secret-value',
    '{раѕѕԝогԁ} = secret-value',
    '[ `раѕѕԝогԁ ` ] : secret-value',
    '[password], = secret-value',
    '"password". = secret-value',
    '“ password ” : secret-value',
    'password... = secret-value',
  ])('rejects a wrapped or whitespace-padded protected assignment key: %s', (value) => {
    expect(() => normalizeSafeText(value)).toThrow(/confusable|protected|forbidden/i);
  });

  it.each([
    'p a s s w o r d = secret-value',
    'p a s s w o r d : secret-value',
    'password] = secret-value',
    'password] : secret-value',
    'password) = secret-value',
    'password) : secret-value',
  ])('rejects a fully separated or unmatched-wrapper protected key: %s', (value) => {
    expect(() => normalizeSafeText(value)).toThrow(/confusable|protected|forbidden/i);
  });

  it.each([
    'p a s s w o r d l e s s = enabled',
    'с т а т у с = готово',
  ])('allows a fully separated non-protected assignment key: %s', (value) => {
    expect(normalizeSafeText(value)).toBe(value);
  });

  it.each([
    'статус=готово',
    'состояние: готово',
    '[состояние] = готово',
    '`статус`=готово',
    'парольная_подсказка=отключена',
    'buildВерсия=готово',
  ])('allows an ordinary non-protected assignment key: %s', (value) => {
    expect(normalizeSafeText(value)).toBe(value);
  });

  it('allows ordinary Russian user-visible text outside mixed-script assignment keys', () => {
    const text = 'Статус релиза: готов к проверке';
    expect(normalizeSafeText(text)).toBe(text);
  });

  it('allows a real Gregorian YYYY-MM-DD token as a phone-regex false-positive exception', () => {
    expect(normalizeSafeText('2026-07-10')).toBe('2026-07-10');
  });

  it.each(['2026-13-10', '2026-02-31', '12026-07-10', '2026-07-101', '202-555-0123'])(
    'rejects an invalid date-like or conventional phone value: %s',
    (value) => expect(() => normalizeSafeText(value)).toThrow(/forbidden/i),
  );

  it.each([
    '2026-07-10 123',
    '2026-07-10-123',
    '2026-07-10 (123)',
    'Call 2026-07-10 123 now',
  ])('rejects a phone-shaped span that only starts with a valid date: %s', (value) => {
    expect(() => normalizeSafeText(value)).toThrow(/forbidden/i);
  });
});

describe('snapshot byte safety gate', () => {
  it.each(prohibitedFieldSnapshots)('rejects prohibited text in $field', ({ snapshot, marker }) => {
    expect(JSON.stringify(snapshot)).toContain(marker);
    expect(() => assertSafeSnapshot(snapshot)).toThrow();
  });

  it.each(['Authorization: Basic abcdef', 'Bearer abcdefghijklmnopqrstuvwxyz'])(
    'rejects retained authorization material: %s',
    (marker) => {
      const snapshot = makeSafeSnapshot();
      snapshot.entities[3].summary = marker;
      expect(() => assertSafeSnapshot(snapshot)).toThrow(/forbidden/i);
    },
  );

  it('rejects a quoted JSON-style credential assignment', () => {
    const snapshot = makeSafeSnapshot();
    snapshot.entities[3].summary = '"password" : "correct-horse"';
    expect(() => assertSafeSnapshot(snapshot)).toThrow(/forbidden/i);
  });

  it.each([
    '"username": "alice"',
    '"Authorization": "Basic abcdef"',
    '"server": "example.invalid"',
  ])('rejects quoted assignment-style protected metadata: %s', (marker) => {
    const snapshot = makeSafeSnapshot();
    snapshot.entities[3].summary = marker;
    expect(() => assertSafeSnapshot(snapshot)).toThrow(/forbidden/i);
  });

  it.skipIf(!datasetAvailable)('accepts the migrated bundled baseline as deterministic reparsable UTF-8 bytes [needs GME_V1_DATASET]', () => {
    const snapshot = migrateV1(baseline);
    const before = JSON.stringify(snapshot);
    const bytes = assertSafeSnapshot(snapshot);
    const reparsed = JSON.parse(bytes.toString('utf8'));

    expect(Buffer.isBuffer(bytes)).toBe(true);
    expect(bytes).toEqual(Buffer.from(`${JSON.stringify(reparsed, null, 2)}\n`, 'utf8'));
    expect(assertSafeSnapshot(reparsed)).toEqual(bytes);
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  // core.autocrlf=true checkouts rewrite the working-tree JSON to CRLF while the
  // sanitizer's canonical form is LF; compare in canonical (LF) form so the byte
  // contract holds on any checkout EOL policy.
  const canonicalDiskBytes = (): Buffer => Buffer.from(
    readFileSync('resources/baseline-v2.json').toString('utf8').replaceAll('\r\n', '\n'),
    'utf8',
  );

  it('accepts the generated resource as the exact bytes on disk', () => {
    expect(assertSafeSnapshot(generatedBaseline as SnapshotV2)).toEqual(canonicalDiskBytes());
  });

  it.skipIf(!datasetAvailable)('matches the external V1 corpus migration to the exact bytes on disk [needs GME_V1_DATASET]', () => {
    expect(assertSafeSnapshot(migrateV1(baseline))).toEqual(canonicalDiskBytes());
  });

  it('allows a real Gregorian date token in an ordinary snapshot summary', () => {
    const snapshot = makeSafeSnapshot();
    snapshot.entities[3].summary = 'Released on 2026-07-10';
    expect(() => assertSafeSnapshot(snapshot)).not.toThrow();
  });

  it('allows schema-valid numeric hashes only in machine identity fields', () => {
    const snapshot = makeSafeSnapshot();
    snapshot.entities[3].sha = '123456789';
    expect(() => assertSafeSnapshot(snapshot)).not.toThrow();
  });

  it('walks optional and nested strings and rejects unknown retained fields', () => {
    const nested = makeSafeSnapshot();
    nested.entities[3].evidenceRefs = ['ghp_abcdefghijklmnopqrstuvwxyz123456'];
    expect(() => assertSafeSnapshot(nested)).toThrow();

    const unknown = makeSafeSnapshot() as ReturnType<typeof makeSafeSnapshot> & { raw?: { payload: string } };
    unknown.raw = { payload: 'otherwise safe' };
    expect(() => assertSafeSnapshot(unknown)).toThrow(/unknown field/i);
  });

  it('rejects raw entity identities at the acceptance boundary', () => {
    const snapshot = makeSafeSnapshot();
    const oldId = snapshot.entities[0].id;
    snapshot.entities[0].id = 'fatalatra';
    for (const relationship of snapshot.relationships) {
      if (relationship.source === oldId) relationship.source = 'fatalatra';
      if (relationship.target === oldId) relationship.target = 'fatalatra';
    }
    for (const layout of Object.values(snapshot.layouts)) {
      layout.fatalatra = layout[oldId];
      delete layout[oldId];
    }
    expect(() => assertSafeSnapshot(snapshot)).toThrow(/opaque/i);
  });

  it('rejects a raw provenance sourceRef at the acceptance boundary', () => {
    const snapshot = makeSafeSnapshot();
    snapshot.entities[3].sourceRef = 'README.md';
    expect(() => assertSafeSnapshot(snapshot)).toThrow(/sourceRef|opaque/i);
  });

  it.each([
    ['locale-form generatedAt', (snapshot: SnapshotV2) => { snapshot.generatedAt = '01/02/2026'; }],
    ['impossible entity timestamp', (snapshot: SnapshotV2) => { snapshot.entities[3].timestamp = '2026-02-31T00:00:00Z'; }],
  ])('rejects %s instead of relying on permissive Date.parse', (_name, mutate) => {
    const snapshot = makeSafeSnapshot();
    mutate(snapshot);
    expect(() => assertSafeSnapshot(snapshot)).toThrow(/ISO|forbidden/i);
  });

  it('rejects an enumerable __proto__ field instead of dropping it during normalization', () => {
    const snapshot = makeSafeSnapshot() as SnapshotV2 & Record<string, unknown>;
    Object.defineProperty(snapshot, '__proto__', {
      value: { payload: 'otherwise safe' },
      enumerable: true,
      configurable: true,
    });
    expect(Object.keys(snapshot)).toContain('__proto__');
    expect(() => assertSafeSnapshot(snapshot)).toThrow(/unknown field/i);
  });
});
