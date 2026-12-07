import { createHash } from 'node:crypto';
import type { SnapshotV2 } from './contracts';
import { REFRESH_SCOPE_V1 } from './refresh-scope';
import { validateSnapshotV2 } from './schema';

export const FORBIDDEN_PATTERNS: readonly RegExp[] = [
  /gh[pousr]_[A-Za-z0-9]{20,}/i,
  /github_pat_[A-Za-z0-9_]{20,}/i,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/i,
  /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/i,
  /\b(?:api[_-]?key|token|secret|password|passwd|ki|opc)\b\s*[:=]/i,
  /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i,
  /\b(?:account|user|login)[_-]?(?:id|name)\s*[:=]/i,
  /(?:\+?\d[\d ()-]{7,}\d)|\b(?:imsi|iccid|msisdn)\b/i,
  /\b(?:sim(?:[-_ ]?(?:id|identifier|number|serial))?|partner|customer|subscriber|tenant|device)[-_ ]?(?:id|identifier|number|serial)\b/i,
  /\b(?:ssh|rdp|tailscale|proxycommand|wireguard|openvpn|vpn|vnc)\b|(?:ssh|tcp|udp):\/\//i,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:host(?:name)?|server|vps|endpoint|port)\s*[:=]\s*\S+/i,
  /\b(?:anti[- ]?fraud|fraud bypass|detection bypass|evasion tactics?|security tactics?|geo(?:location)? spoof(?:ing)?|location spoof(?:ing)?|geolocation tactics?|base station|private lte|imsi catcher)\b/i,
  /\b(?:delivery|drop|pickup)[-_ ]?(?:address|route|coordinates?|location)\b/i,
];

export const MAX_SAFE_TEXT_LENGTH = 420;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u;
const BIDI_CHARACTERS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const DEFAULT_IGNORABLE_CHARACTERS = /\p{Default_Ignorable_Code_Point}/u;
const UNPAIRED_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(^|[^\ud800-\udbff])[\udc00-\udfff]/u;
const GREGORIAN_DATE_SPAN = /^(\d{4})-(\d{2})-(\d{2})$/u;
const OPAQUE_ID = /^[a-z][A-Za-z0-9]*:[a-f0-9]{20}$/u;
const HEX_OBJECT_ID = /^[a-f0-9]{7,64}$/iu;
const ADDITIONAL_FORBIDDEN_PATTERNS: readonly RegExp[] = [
  /\b(?:api[_-]?key|token|secret|password|passwd|ki|opc)\b["']?\s*[:=]/i,
  /\b(?:account|user|login)[_-]?(?:id|name)\b["']?\s*[:=]/i,
  /\bauthorization\b["']?\s*[:=]/i,
  /\bbearer\s+\S+/i,
  /\b(?:host(?:name)?|server|vps|endpoint|port)\b["']?\s*[:=]\s*\S+/i,
];
const ASSIGNMENT_PREFIX_WINDOW = 96;
const MAX_ASSIGNMENT_KEY_LENGTH = 64;
const ASSIGNMENT_KEY_TAIL = /([\p{Letter}\p{Number}\p{Mark}_.-]{1,64}(?:\s+[\p{Letter}\p{Number}\p{Mark}_.-]{1,64}){0,63})$/u;
const TRAILING_KEY_PUNCTUATION = /[.,;!?]+$/u;
const UNICODE_LETTER = /\p{Letter}/u;
const UNICODE_MARK = /\p{Mark}/u;
const KEY_SKELETON_SEPARATOR = /[\p{White_Space}_.-]/u;
const ASCII_KEY_CHARACTER = /^[a-z0-9]$/u;

const KEY_WRAPPERS: ReadonlyMap<string, string> = new Map([
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  ['[', ']'],
  ['(', ')'],
  ['{', '}'],
  ['<', '>'],
  ['“', '”'],
  ['‘', '’'],
  ['«', '»'],
]);
const KEY_WRAPPER_OPENERS: ReadonlyMap<string, string> = new Map(
  [...KEY_WRAPPERS].map(([open, close]) => [close, open]),
);
const KEY_WRAPPER_CHARACTERS: ReadonlySet<string> = new Set([
  ...KEY_WRAPPERS.keys(),
  ...KEY_WRAPPERS.values(),
]);

const PROTECTED_ASSIGNMENT_KEY_SKELETONS: ReadonlySet<string> = new Set([
  'apikey',
  'token',
  'secret',
  'password',
  'passwd',
  'ki',
  'opc',
  'accountid',
  'accountname',
  'userid',
  'username',
  'loginid',
  'loginname',
  'authorization',
  'bearer',
  'host',
  'hostname',
  'server',
  'vps',
  'endpoint',
  'port',
]);

// Compact UTS-39-style skeleton families for protected ASCII keys. NFKD and
// lower-casing handle width, case, and combining-mark variants before lookup.
const CONFUSABLE_LETTER_FAMILIES: Readonly<Record<string, string>> = {
  a: 'аӑӓәα',
  b: 'бвьъβϐ',
  c: 'сҫϲ',
  d: 'дԁδ',
  e: 'еёєӗεϵ',
  f: 'ғԃϝ',
  g: 'ґӻԍγ',
  h: 'нһӈ',
  i: 'іӏїι',
  j: 'јϳ',
  k: 'кқӄκ',
  l: 'лӀλ',
  m: 'мμ',
  n: 'пңην',
  o: 'оөӧο',
  p: 'рҏρ',
  q: 'ԛҩϙ',
  r: 'гя',
  s: 'ѕσς',
  t: 'тҭτ',
  u: 'цυ',
  v: 'ѵѷ',
  w: 'шщԝω',
  x: 'хҳχ',
  y: 'уүұ',
  z: 'зζ',
};

const CONFUSABLE_TO_ASCII: ReadonlyMap<string, string> = (() => {
  const mapping = new Map<string, string>();
  for (const [ascii, family] of Object.entries(CONFUSABLE_LETTER_FAMILIES)) {
    mapping.set(ascii, ascii);
    for (const character of family) mapping.set(character, ascii);
  }
  return mapping;
})();

function findFinalWrapperStart(value: string, open: string, close: string): number {
  if (open === close) return value.lastIndexOf(open, value.length - 2);
  let depth = 0;
  for (let index = value.length - 1; index >= 0; index -= 1) {
    if (value[index] === close) depth += 1;
    if (value[index] === open) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function unwrapAssignmentKey(value: string): string {
  let candidate = value.trim();
  for (let depth = 0; depth < 8; depth += 1) {
    const before = candidate;
    candidate = candidate.replace(TRAILING_KEY_PUNCTUATION, '').trim();
    const first = candidate[0];
    const last = candidate[candidate.length - 1];
    if (!first || !last) break;
    if (KEY_WRAPPERS.get(first) === last) {
      candidate = candidate.slice(first.length, -last.length).trim();
    } else {
      if (KEY_WRAPPER_CHARACTERS.has(candidate[0])) candidate = candidate.slice(1).trimStart();
      if (KEY_WRAPPER_CHARACTERS.has(candidate[candidate.length - 1])) {
        candidate = candidate.slice(0, -1).trimEnd();
      }
    }
    if (candidate === before) break;
  }
  return candidate.replace(TRAILING_KEY_PUNCTUATION, '').trim();
}

function isBoundedAssignmentKey(value: string): boolean {
  if (!UNICODE_LETTER.test(value)) return false;
  let normalizedLength = 0;
  for (const character of value.normalize('NFKD').toLowerCase()) {
    if (UNICODE_MARK.test(character) || KEY_SKELETON_SEPARATOR.test(character)) continue;
    if (!UNICODE_LETTER.test(character) && !/\d/u.test(character)) return false;
    normalizedLength += 1;
    if (normalizedLength > MAX_ASSIGNMENT_KEY_LENGTH) return false;
  }
  return normalizedLength > 0;
}

function assignmentKeyCandidates(value: string, delimiterIndex: number): string[] {
  let prefix = value
    .slice(Math.max(0, delimiterIndex - ASSIGNMENT_PREFIX_WINDOW), delimiterIndex)
    .trimEnd()
    .replace(TRAILING_KEY_PUNCTUATION, '')
    .trimEnd();
  if (!prefix) return [];

  const close = prefix[prefix.length - 1];
  const open = KEY_WRAPPER_OPENERS.get(close);
  if (open) {
    const start = findFinalWrapperStart(prefix, open, close);
    if (start >= 0) {
      const wrapped = unwrapAssignmentKey(prefix.slice(start));
      return isBoundedAssignmentKey(wrapped) ? [wrapped] : [];
    }
  }

  prefix = unwrapAssignmentKey(prefix);
  const tail = ASSIGNMENT_KEY_TAIL.exec(prefix)?.[1]?.trim();
  if (!tail) return [];
  const words = tail.split(/\s+/u);
  const candidates: string[] = [];
  for (let start = 0; start < words.length; start += 1) {
    const candidate = words.slice(start).join(' ');
    if (isBoundedAssignmentKey(candidate)) candidates.push(candidate);
  }
  return candidates;
}

function protectedKeySkeleton(value: string): string {
  let skeleton = '';
  for (const character of value.normalize('NFKD').toLowerCase()) {
    if (UNICODE_MARK.test(character)) continue;
    if (KEY_SKELETON_SEPARATOR.test(character)) continue;
    if (/\d/u.test(character)) {
      skeleton += character;
      continue;
    }
    const mapped = CONFUSABLE_TO_ASCII.get(character);
    if (!mapped) return '';
    skeleton += mapped;
  }
  return skeleton;
}

function matchesMixedAsciiProtectedKey(value: string): boolean {
  const units: Array<string | undefined> = [];
  let asciiCount = 0;
  let nonAsciiCount = 0;
  for (const character of value.normalize('NFKD').toLowerCase()) {
    if (UNICODE_MARK.test(character)) continue;
    if (KEY_SKELETON_SEPARATOR.test(character)) continue;
    if (ASCII_KEY_CHARACTER.test(character)) {
      units.push(character);
      asciiCount += 1;
      continue;
    }
    if (!UNICODE_LETTER.test(character)) return false;
    units.push(undefined);
    nonAsciiCount += 1;
  }
  if (asciiCount === 0 || nonAsciiCount === 0 || units.length > MAX_ASSIGNMENT_KEY_LENGTH) return false;
  for (const protectedKey of PROTECTED_ASSIGNMENT_KEY_SKELETONS) {
    if (protectedKey.length !== units.length) continue;
    if (units.every((unit, index) => unit === undefined || unit === protectedKey[index])) return true;
  }
  return false;
}

function hasProtectedAssignmentKey(value: string): boolean {
  for (const match of value.matchAll(/[:=]/gu)) {
    const delimiterIndex = match.index;
    for (const key of assignmentKeyCandidates(value, delimiterIndex)) {
      if (matchesMixedAsciiProtectedKey(key)
        || PROTECTED_ASSIGNMENT_KEY_SKELETONS.has(protectedKeySkeleton(key))) return true;
    }
  }
  return false;
}

function isValidGregorianDate(yearText: string, monthText: string, dayText: string): boolean {
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(0, 0, 0, 0);
  return calendar.getUTCFullYear() === year
    && calendar.getUTCMonth() === month - 1
    && calendar.getUTCDate() === day;
}

function isExemptGregorianPhoneMatch(value: string, span: string, start: number): boolean {
  const matched = GREGORIAN_DATE_SPAN.exec(span);
  if (!matched) return false;
  const before = start > 0 ? value[start - 1] : '';
  const after = start + span.length < value.length ? value[start + span.length] : '';
  if (/\d/u.test(before) || /\d/u.test(after)) return false;
  return isValidGregorianDate(matched[1], matched[2], matched[3]);
}

function hasForbiddenPhoneMatch(value: string, machineField: boolean): boolean {
  if (machineField && (OPAQUE_ID.test(value) || HEX_OBJECT_ID.test(value))) return false;
  const mandatoryPhonePattern = FORBIDDEN_PATTERNS[7];
  const matcher = new RegExp(
    mandatoryPhonePattern.source,
    mandatoryPhonePattern.flags.includes('g')
      ? mandatoryPhonePattern.flags
      : `${mandatoryPhonePattern.flags}g`,
  );
  for (const match of value.matchAll(matcher)) {
    if (!isExemptGregorianPhoneMatch(value, match[0], match.index)) return true;
  }
  return false;
}

function normalizeText(
  value: unknown,
  maxLength: number,
  machineField: boolean,
): string {
  if (typeof value !== 'string') throw new TypeError('safe text must be a string');
  if (!Number.isSafeInteger(maxLength) || maxLength <= 0) throw new TypeError('safe text length limit is invalid');
  const normalized = value.normalize('NFKC');
  if (normalized.length > maxLength) throw new Error(`safe text exceeds length limit ${maxLength}`);
  if (CONTROL_CHARACTERS.test(normalized)) throw new Error('safe text contains a control character');
  if (BIDI_CHARACTERS.test(normalized)) throw new Error('safe text contains a bidi control character');
  if (DEFAULT_IGNORABLE_CHARACTERS.test(normalized)) {
    throw new Error('safe text contains a default-ignorable Unicode character');
  }
  if (UNPAIRED_SURROGATE.test(normalized)) throw new Error('safe text contains an unpaired surrogate');
  if (hasProtectedAssignmentKey(normalized)) {
    throw new Error('safe text contains a forbidden protected confusable assignment key');
  }
  for (const [index, pattern] of FORBIDDEN_PATTERNS.entries()) {
    if (index === 7) {
      if (hasForbiddenPhoneMatch(normalized, machineField)) {
        throw new Error('safe text matches a forbidden pattern');
      }
      continue;
    }
    if (pattern.test(normalized)) throw new Error('safe text matches a forbidden pattern');
  }
  for (const pattern of ADDITIONAL_FORBIDDEN_PATTERNS) {
    if (pattern.test(normalized)) throw new Error('safe text matches an additional forbidden pattern');
  }
  return normalized;
}

export function normalizeSafeText(value: unknown, maxLength = MAX_SAFE_TEXT_LENGTH): string {
  return normalizeText(value, maxLength, false);
}

export function normalizeSafeTimestamp(value: unknown, maxLength = MAX_SAFE_TEXT_LENGTH): string {
  return normalizeText(value, maxLength, false);
}

export function deriveOpaqueId(type: string, identity: string): string {
  const safeType = normalizeSafeText(type, 64);
  if (!/^[a-z][A-Za-z0-9]*$/.test(safeType)) throw new TypeError('opaque id type is invalid');
  const safeIdentity = normalizeSafeText(identity);
  const digest = createHash('sha256').update(safeIdentity, 'utf8').digest('hex').slice(0, 20);
  return `${safeType}:${digest}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isMachineValuePath(path: string): boolean {
  return /\.(?:id|source|target|sourceRef|repositoryId|domainId|sha)$/u.test(path)
    || /\.evidenceRefs\[\d+\]$/u.test(path);
}

function isMachineKeyPath(path: string): boolean {
  return /^snapshot\.layouts\.(?:galaxy|blueprint|chronicle)$/u.test(path);
}

function normalizeGraph(value: unknown, path: string): unknown {
  if (typeof value === 'string') {
    return normalizeText(value, MAX_SAFE_TEXT_LENGTH, isMachineValuePath(path));
  }
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`${path} contains a non-finite number`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => normalizeGraph(item, `${path}[${index}]`));
  if (!isRecord(value)) throw new TypeError(`${path} contains a non-JSON value`);

  const normalized: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, item] of Object.entries(value)) {
    const normalizedKey = normalizeText(key, MAX_SAFE_TEXT_LENGTH, isMachineKeyPath(path));
    if (Object.hasOwn(normalized, normalizedKey)) {
      throw new TypeError(`${path} has colliding normalized keys`);
    }
    normalized[normalizedKey] = normalizeGraph(item, `${path}.${normalizedKey}`);
  }
  return normalized;
}

export function assertSafeSnapshot(snapshot: SnapshotV2): Buffer {
  const normalized = normalizeGraph(snapshot, 'snapshot');
  validateSnapshotV2(normalized);
  const bytes = Buffer.from(`${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  if (bytes.byteLength > REFRESH_SCOPE_V1.responseBytes) {
    throw new Error(`snapshot exceeds ${REFRESH_SCOPE_V1.responseBytes} bytes`);
  }

  const reparsed: unknown = JSON.parse(bytes.toString('utf8'));
  const rescanned = normalizeGraph(reparsed, 'snapshot');
  validateSnapshotV2(rescanned);
  const verifiedBytes = Buffer.from(`${JSON.stringify(rescanned, null, 2)}\n`, 'utf8');
  if (!verifiedBytes.equals(bytes)) throw new Error('snapshot bytes changed during safety reparse');
  return bytes;
}
