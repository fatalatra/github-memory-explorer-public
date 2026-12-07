import type { SnapshotV2 } from '../../src/shared/contracts';

const ownerId = 'owner:11111111111111111111';
const domainId = 'domain:22222222222222222222';
const repositoryId = 'repository:33333333333333333333';
const artifactId = 'artifact:44444444444444444444';

export function makeSafeSnapshot(): SnapshotV2 {
  const coordinates = {
    [ownerId]: { x: 0, y: 0 },
    [domainId]: { x: -100, y: 0 },
    [repositoryId]: { x: 100, y: 0 },
    [artifactId]: { x: 200, y: 0 },
  };

  return {
    schemaVersion: 2,
    refreshScopeVersion: 1,
    owner: 'fatalatra',
    generatedAt: '2026-07-10T14:15:07.449Z',
    sanitizerVersion: 'safety-v2',
    entities: [
      {
        id: ownerId,
        type: 'owner',
        label: 'fatalatra',
        confidence: 'confirmed',
        sourceRef: 'source:11111111111111111111',
      },
      {
        id: domainId,
        type: 'domain',
        label: 'Products',
        confidence: 'confirmed',
        sourceRef: 'source:22222222222222222222',
      },
      {
        id: repositoryId,
        type: 'repository',
        label: 'example-repository',
        confidence: 'confirmed',
        sourceRef: 'source:33333333333333333333',
        domainId,
      },
      {
        id: artifactId,
        type: 'artifact',
        label: 'README.md',
        confidence: 'confirmed',
        sourceRef: 'source:44444444444444444444',
        repositoryId,
        domainId,
        summary: 'Safe bundled metadata.',
        path: 'README.md',
        state: 'docs',
        timestamp: '2026-07-10T14:15:07.449Z',
        url: 'https://github.com/fatalatra/example-repository/blob/main/README.md',
        sizeMetric: 6,
      },
    ],
    relationships: [
      {
        id: 'relationship:55555555555555555555',
        source: ownerId,
        target: domainId,
        type: 'contains',
        confidence: 'confirmed',
        sourceRef: 'source:55555555555555555555',
      },
      {
        id: 'relationship:66666666666666666666',
        source: domainId,
        target: repositoryId,
        type: 'contains',
        confidence: 'confirmed',
        sourceRef: 'source:66666666666666666666',
      },
      {
        id: 'relationship:77777777777777777777',
        source: repositoryId,
        target: artifactId,
        type: 'contains',
        confidence: 'confirmed',
        sourceRef: 'source:77777777777777777777',
      },
    ],
    layouts: {
      galaxy: structuredClone(coordinates),
      blueprint: structuredClone(coordinates),
      chronicle: structuredClone(coordinates),
    },
    coverage: {
      'example-repository:artifacts': {
        retrieval: 'partial',
        safety: 'clean',
        loaded: 1,
        omitted: 0,
        note: 'Bundled read-only metadata.',
      },
    },
  };
}

type ProhibitedFieldSnapshot = {
  field: string;
  marker: string;
  snapshot: SnapshotV2;
};

function withMarker(
  field: string,
  marker: string,
  apply: (snapshot: SnapshotV2) => void,
): ProhibitedFieldSnapshot {
  const snapshot = makeSafeSnapshot();
  apply(snapshot);
  return { field, marker, snapshot };
}

export const prohibitedFieldSnapshots: ProhibitedFieldSnapshot[] = [
  withMarker('entity.label', 'ghp_abcdefghijklmnopqrstuvwxyz123456', (snapshot) => {
    snapshot.entities[3].label = 'ghp_abcdefghijklmnopqrstuvwxyz123456';
  }),
  withMarker('entity.summary', 'github_pat_abcdefghijklmnopqrstuvwxyz_123456', (snapshot) => {
    snapshot.entities[3].summary = 'github_pat_abcdefghijklmnopqrstuvwxyz_123456';
  }),
  withMarker('entity.path', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature_123', (snapshot) => {
    snapshot.entities[3].path = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature_123';
  }),
  withMarker('coverage.note', '-----BEGIN PRIVATE KEY-----', (snapshot) => { // gitleaks:allow (fake test marker)
    snapshot.coverage['example-repository:artifacts'].note =
      '-----BEGIN PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----'; // gitleaks:allow (fake test marker)
  }),
  withMarker('entity.state', 'password=correct-horse', (snapshot) => {
    snapshot.entities[3].state = 'password=correct-horse';
  }),
  withMarker('entity.summary', 'owner@example.com', (snapshot) => {
    snapshot.entities[3].summary = 'Contact owner@example.com';
  }),
  withMarker('relationship.sourceRef', 'username: alice', (snapshot) => {
    snapshot.relationships[2].sourceRef = 'username: alice';
  }),
  withMarker('coverage.note', 'IMSI 310150123456789', (snapshot) => {
    snapshot.coverage['example-repository:artifacts'].note = 'IMSI 310150123456789';
  }),
  withMarker('entity.summary', 'device identifier', (snapshot) => {
    snapshot.entities[3].summary = 'device identifier';
  }),
  withMarker('coverage.note', 'ssh://example.invalid', (snapshot) => {
    snapshot.coverage['example-repository:artifacts'].note = 'ssh://example.invalid';
  }),
  withMarker('entity.summary', '203.0.113.42', (snapshot) => {
    snapshot.entities[3].summary = 'Endpoint 203.0.113.42';
  }),
  withMarker('entity.summary', 'anti-fraud', (snapshot) => {
    snapshot.entities[3].summary = 'anti-fraud tactics';
  }),
  withMarker('coverage.note', 'delivery address', (snapshot) => {
    snapshot.coverage['example-repository:artifacts'].note = 'delivery address';
  }),
];
