import { REFRESH_SCOPE_V1 } from '../../shared/refresh-scope';
import { normalizeSafeText, normalizeSafeTimestamp } from '../../shared/safety';
import {
  GhRunnerError,
  type GhGetRequest,
  type GhRunnerLike,
} from './gh-runner';

export type GithubSliceRetrieval = 'complete' | 'partial' | 'failed';

export interface GithubSlice<T> {
  readonly items: readonly T[];
  readonly retrieval: GithubSliceRetrieval;
  readonly omitted: number;
}

export interface GithubAuthenticatedUser {
  readonly login: 'fatalatra';
  readonly url: 'https://github.com/fatalatra';
}

export interface GithubRepository {
  readonly id: number;
  readonly name: string;
  readonly owner: 'fatalatra';
  readonly visibility: 'public' | 'private' | 'internal';
  readonly defaultBranch: string;
  readonly language?: string;
  readonly topics: readonly string[];
  readonly description?: string;
  readonly safetyOmitted: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly pushedAt: string;
  readonly url: string;
}

export interface GithubTreeEntry {
  readonly path: string;
  readonly type: 'blob' | 'tree' | 'commit';
  readonly sha: string;
  readonly size?: number;
}

export interface GithubCommit {
  readonly sha: string;
  readonly title: string;
  readonly timestamp: string;
  readonly url: string;
}

export interface GithubIssue {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt?: string;
  readonly url: string;
}

export interface GithubPullRequest extends GithubIssue {
  readonly mergedAt?: string;
}

export interface GithubRepositorySlice {
  readonly repository: GithubRepository;
  readonly tree: GithubSlice<GithubTreeEntry>;
  readonly commits: GithubSlice<GithubCommit>;
  readonly issues: GithubSlice<GithubIssue>;
  readonly pullRequests: GithubSlice<GithubPullRequest>;
}

type JsonRecord = Record<string, unknown>;

const OWNER = REFRESH_SCOPE_V1.owner;
const REPOSITORY_NAME = /^[A-Za-z0-9._-]{1,100}$/u;
const HEX_OBJECT_ID = /^[a-f0-9]{7,64}$/iu;
const ISO_UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;

class GithubGatewayResponseError extends Error {
  constructor() {
    super('GitHub response did not match the allowlisted shape');
    this.name = 'GithubGatewayResponseError';
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown): JsonRecord {
  if (!isRecord(value)) throw new GithubGatewayResponseError();
  return value;
}

function abortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function requiredSafeText(value: unknown, maximum: number): string {
  if (typeof value !== 'string') throw new GithubGatewayResponseError();
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new GithubGatewayResponseError();
  try {
    return normalizeSafeText(trimmed, maximum);
  } catch {
    throw new GithubGatewayResponseError();
  }
}

function optionalSafeText(value: unknown, maximum: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    return requiredSafeText(value, maximum);
  } catch {
    return undefined;
  }
}

function requiredTimestamp(value: unknown): string {
  if (typeof value !== 'string') throw new GithubGatewayResponseError();
  const trimmed = value.trim();
  if (!ISO_UTC_TIMESTAMP.test(trimmed) || !Number.isFinite(Date.parse(trimmed))) {
    throw new GithubGatewayResponseError();
  }
  try {
    return normalizeSafeTimestamp(trimmed, 40);
  } catch {
    throw new GithubGatewayResponseError();
  }
}

function optionalTimestamp(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    return requiredTimestamp(value);
  } catch {
    return undefined;
  }
}

function positiveInteger(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) throw new GithubGatewayResponseError();
  return value as number;
}

function safeRepositoryName(value: unknown): string {
  const name = requiredSafeText(value, 100);
  if (!REPOSITORY_NAME.test(name) || name === '.' || name === '..') {
    throw new GithubGatewayResponseError();
  }
  return name;
}

function safeRef(value: unknown): string {
  const ref = requiredSafeText(value, 255);
  if (/[\u0000-\u0020\u007f~^:?*\[\\%]/u.test(ref)
    || ref.includes('..')
    || ref.includes('@{')
    || ref.includes('//')
    || ref.startsWith('/')
    || ref.endsWith('/')
    || ref.startsWith('.')
    || ref.endsWith('.')
    || ref.split('/').some((segment) => segment.length === 0 || segment.endsWith('.lock'))) {
    throw new GithubGatewayResponseError();
  }
  return ref;
}

function safeSha(value: unknown): string {
  if (typeof value !== 'string' || !HEX_OBJECT_ID.test(value)) {
    throw new GithubGatewayResponseError();
  }
  return value.toLowerCase();
}

function ownerLogin(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.login !== 'string') return undefined;
  const normalized = value.login.normalize('NFKC').trim().toLowerCase();
  return normalized === OWNER ? OWNER : undefined;
}

function visibility(record: JsonRecord): GithubRepository['visibility'] {
  if (record.visibility === 'public' || record.visibility === 'private' || record.visibility === 'internal') {
    return record.visibility;
  }
  if (record.private === true) return 'private';
  if (record.private === false) return 'public';
  throw new GithubGatewayResponseError();
}

function repositoryUrl(name: string): string {
  return `https://github.com/${OWNER}/${encodeURIComponent(name)}`;
}

function normalizeRepository(value: unknown): GithubRepository | undefined {
  try {
    const record = asRecord(value);
    if (ownerLogin(record.owner) !== OWNER) return undefined;
    const name = safeRepositoryName(record.name);
    let safetyOmitted = 0;
    const topics: string[] = [];
    if (record.topics !== undefined && record.topics !== null) {
      if (!Array.isArray(record.topics)) {
        safetyOmitted += 1;
      } else {
        safetyOmitted += Math.max(0, record.topics.length - 50);
        for (const topic of record.topics.slice(0, 50)) {
          const normalized = optionalSafeText(topic, 64);
          if (normalized === undefined) safetyOmitted += 1;
          else topics.push(normalized);
        }
      }
    }
    const language = optionalSafeText(record.language, 160);
    if (record.language !== undefined && record.language !== null && language === undefined) {
      safetyOmitted += 1;
    }
    const description = optionalSafeText(record.description, 280);
    if (record.description !== undefined && record.description !== null && description === undefined) {
      safetyOmitted += 1;
    }
    const repository: GithubRepository = {
      id: positiveInteger(record.id),
      name,
      owner: OWNER,
      visibility: visibility(record),
      defaultBranch: safeRef(record.default_branch),
      topics: Object.freeze(topics),
      safetyOmitted,
      createdAt: requiredTimestamp(record.created_at),
      updatedAt: requiredTimestamp(record.updated_at),
      pushedAt: requiredTimestamp(record.pushed_at),
      url: repositoryUrl(name),
      ...(language === undefined ? {} : { language }),
      ...(description === undefined ? {} : { description }),
    };
    return Object.freeze(repository);
  } catch {
    return undefined;
  }
}

function normalizeTreeEntry(value: unknown): GithubTreeEntry | undefined {
  try {
    const record = asRecord(value);
    const path = requiredSafeText(record.path, 512);
    if (path.startsWith('/') || path.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      throw new GithubGatewayResponseError();
    }
    if (record.type !== 'blob' && record.type !== 'tree' && record.type !== 'commit') {
      throw new GithubGatewayResponseError();
    }
    const size = record.size;
    if (size !== undefined && (!Number.isSafeInteger(size) || (size as number) < 0)) {
      throw new GithubGatewayResponseError();
    }
    return Object.freeze({
      path,
      type: record.type,
      sha: safeSha(record.sha),
      ...(size === undefined ? {} : { size: size as number }),
    });
  } catch {
    return undefined;
  }
}

function normalizeCommit(value: unknown, repository: GithubRepository): GithubCommit | undefined {
  try {
    const record = asRecord(value);
    const commit = asRecord(record.commit);
    if (typeof commit.message !== 'string') throw new GithubGatewayResponseError();
    const title = requiredSafeText(commit.message.split(/\r?\n/u, 1)[0], 160);
    const author = isRecord(commit.author) ? commit.author : undefined;
    const committer = isRecord(commit.committer) ? commit.committer : undefined;
    const timestamp = requiredTimestamp(author?.date ?? committer?.date);
    const sha = safeSha(record.sha);
    return Object.freeze({
      sha,
      title,
      timestamp,
      url: `${repository.url}/commit/${encodeURIComponent(sha)}`,
    });
  } catch {
    return undefined;
  }
}

function normalizeIssue(
  value: unknown,
  repository: GithubRepository,
  kind: 'issue' | 'pullRequest',
): GithubIssue | GithubPullRequest | undefined {
  try {
    const record = asRecord(value);
    if (kind === 'issue' && Object.hasOwn(record, 'pull_request')) return undefined;
    const number = positiveInteger(record.number);
    const base: GithubIssue = {
      number,
      title: requiredSafeText(record.title, 160),
      state: requiredSafeText(record.state, 32),
      createdAt: requiredTimestamp(record.created_at),
      updatedAt: requiredTimestamp(record.updated_at),
      url: `${repository.url}/${kind === 'issue' ? 'issues' : 'pull'}/${number}`,
      ...(optionalTimestamp(record.closed_at) === undefined
        ? {} : { closedAt: optionalTimestamp(record.closed_at) }),
    };
    if (kind === 'pullRequest') {
      return Object.freeze({
        ...base,
        ...(optionalTimestamp(record.merged_at) === undefined
          ? {} : { mergedAt: optionalTimestamp(record.merged_at) }),
      });
    }
    return Object.freeze(base);
  } catch {
    return undefined;
  }
}

function slice<T>(
  items: readonly T[],
  retrieval: GithubSliceRetrieval,
  omitted: number,
): GithubSlice<T> {
  return Object.freeze({
    items: Object.freeze([...items]),
    retrieval,
    omitted,
  });
}

function overflow(error: unknown): boolean {
  return error instanceof GhRunnerError && error.kind === 'overflow';
}

export class GithubGateway {
  constructor(private readonly runner: GhRunnerLike) {}

  async getAuthenticatedUser(signal: AbortSignal = new AbortController().signal): Promise<GithubAuthenticatedUser> {
    const response = asRecord(await this.runner.runGet({ endpoint: '/user', page: 1 }, signal));
    if (typeof response.login !== 'string'
      || response.login.normalize('NFKC').trim().toLowerCase() !== OWNER) {
      throw new Error('authenticated account does not match snapshot owner');
    }
    return Object.freeze({
      login: OWNER,
      url: 'https://github.com/fatalatra',
    });
  }

  listOwnedRepositories(signal: AbortSignal = new AbortController().signal): Promise<GithubSlice<GithubRepository>> {
    return this.fetchPaged(
      '/user/repos',
      Math.ceil(REFRESH_SCOPE_V1.maxRepositories / REFRESH_SCOPE_V1.commits.perPage),
      REFRESH_SCOPE_V1.commits.perPage,
      normalizeRepository,
      signal,
    );
  }

  async getRepositorySlice(
    input: GithubRepository,
    signal: AbortSignal,
  ): Promise<GithubRepositorySlice> {
    if (input.owner.toLowerCase() !== OWNER) throw new Error('repository owner is outside the allowlist');
    const requestedName = safeRepositoryName(input.name);
    const encodedRepository = encodeURIComponent(requestedName);
    const endpoint = `/repos/${OWNER}/${encodedRepository}`;
    const metadata = normalizeRepository(await this.runner.runGet({ endpoint, page: 1 }, signal));
    if (!metadata || metadata.name.toLowerCase() !== requestedName.toLowerCase()) {
      throw new GithubGatewayResponseError();
    }
    const encodedRef = encodeURIComponent(metadata.defaultBranch);

    const tree = await this.fetchTree(`${endpoint}/git/trees/${encodedRef}`, signal);
    const commits = await this.fetchPaged(
      `${endpoint}/commits`,
      REFRESH_SCOPE_V1.commits.pages,
      REFRESH_SCOPE_V1.commits.perPage,
      (value) => normalizeCommit(value, metadata),
      signal,
    );
    const issues = await this.fetchPaged(
      `${endpoint}/issues`,
      REFRESH_SCOPE_V1.issues.pages,
      REFRESH_SCOPE_V1.issues.perPage,
      (value) => normalizeIssue(value, metadata, 'issue') as GithubIssue | undefined,
      signal,
    );
    const pullRequests = await this.fetchPaged(
      `${endpoint}/pulls`,
      REFRESH_SCOPE_V1.pullRequests.pages,
      REFRESH_SCOPE_V1.pullRequests.perPage,
      (value) => normalizeIssue(value, metadata, 'pullRequest') as GithubPullRequest | undefined,
      signal,
    );
    return Object.freeze({ repository: metadata, tree, commits, issues, pullRequests });
  }

  private async fetchTree(endpoint: string, signal: AbortSignal): Promise<GithubSlice<GithubTreeEntry>> {
    try {
      const response = asRecord(await this.runner.runGet({ endpoint, page: 1 }, signal));
      if (!Array.isArray(response.tree) || typeof response.truncated !== 'boolean') {
        throw new GithubGatewayResponseError();
      }
      const items: GithubTreeEntry[] = [];
      let omitted = 0;
      for (const value of response.tree) {
        const item = normalizeTreeEntry(value);
        if (item === undefined) omitted += 1;
        else items.push(item);
      }
      return slice(items, response.truncated ? 'partial' : 'complete', omitted);
    } catch (error) {
      if (abortError(error)) throw error;
      return slice([], overflow(error) ? 'partial' : 'failed', 0);
    }
  }

  private async fetchPaged<T>(
    endpoint: string,
    maximumPages: number,
    perPage: number,
    normalize: (value: unknown) => T | undefined,
    signal: AbortSignal,
  ): Promise<GithubSlice<T>> {
    const items: T[] = [];
    let omitted = 0;
    try {
      for (let page = 1; page <= maximumPages; page += 1) {
        const response = await this.runner.runGet({ endpoint, page } satisfies GhGetRequest, signal);
        if (!Array.isArray(response)) throw new GithubGatewayResponseError();
        const bounded = response.slice(0, perPage);
        for (const value of bounded) {
          const item = normalize(value);
          if (item === undefined) omitted += 1;
          else items.push(item);
        }
        if (response.length > perPage) {
          omitted += response.length - perPage;
          return slice(items, 'partial', omitted);
        }
        if (response.length < perPage) return slice(items, 'complete', omitted);
      }

      const probe = await this.runner.runGet({ endpoint, page: maximumPages + 1 } satisfies GhGetRequest, signal);
      if (!Array.isArray(probe)) throw new GithubGatewayResponseError();
      if (probe.length > 0) return slice(items, 'partial', omitted + probe.length);
      return slice(items, 'complete', omitted);
    } catch (error) {
      if (abortError(error)) throw error;
      if (overflow(error)) return slice(items, 'partial', omitted);
      return slice([], 'failed', 0);
    }
  }
}
