/**
 * Hisab — Minimal USD-Only Store: Phone + PIN Auth, Phone Search, Groups, HLC Multi-Phone Sync
 */

import { DEFAULT_CLOUD_CONFIG } from './config.js';
import {
  allocateByWeights,
  formatUSD,
  MAX_AMOUNT_CENTS,
  parseCentsStrict,
  toCents,
  toDollars
} from './math.js';

export { formatUSD };

const STORAGE_KEY = 'hisab_usd_db_v1';
const SESSION_KEY = 'hisab_usd_session_v1';
const CLOUD_KEY = 'hisab_usd_cloud_v1';
const DIRTY_KEY = 'hisab_usd_dirty_v1';
const SEED_TIMESTAMP = '2026-01-01T00:00:00.000Z';
const MAX_CLOCK_SKEW_MS = 86_400_000; // Clamp remote future timestamps to +24h max

export const DEMO_USER_IDS = new Set(['u_alex', 'u_ben', 'u_chris', 'u_dan']);
const DEMO_GROUP_IDS = new Set(['g_trip', 'g_apt']);

export const DEFAULT_CATEGORIES = [
  { id: 'general', name: 'General', icon: '🧾', color: '#64748B' },
  { id: 'restaurants', name: 'Food & Dining', icon: '🍽️', color: '#D94814' },
  { id: 'groceries', name: 'Groceries', icon: '🛒', color: '#1E8449' },
  { id: 'accommodation', name: 'Accommodation', icon: '🏨', color: '#2D9CDB' },
  { id: 'transport', name: 'Transport', icon: '🚕', color: '#D97706' },
  { id: 'entertainment', name: 'Entertainment', icon: '🎟️', color: '#8E44AD' },
  { id: 'drinks', name: 'Drinks', icon: '🍹', color: '#C0392B' },
  { id: 'utilities', name: 'Rent & Utilities', icon: '⚡', color: '#0F766E' },
  { id: 'shopping', name: 'Shopping', icon: '🛍️', color: '#34495E' }
];

const AVATAR_COLORS = [
  '#2D9CDB',
  '#1E8449',
  '#D94814',
  '#8E44AD',
  '#D97706',
  '#0F766E',
  '#C0392B',
  '#34495E'
];

// Wall-Clock-Offset Hybrid Logical Clock (advances at real wall speed even when local clock is slow, and clamps extreme future timestamps!)
let hlcOffsetMs = 0;
let hlcLastMs = 0;

function sanitizeTimestamp(ts, fallback = SEED_TIMESTAMP) {
  if (!ts) return fallback;
  const parsed = Date.parse(String(ts));
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  const maxAllowed = Date.now() + MAX_CLOCK_SKEW_MS;
  const clamped = Math.min(parsed, maxAllowed);
  return new Date(clamped).toISOString();
}

export function monotonicISO(...referenceTimestamps) {
  const wallNow = Date.now();
  const ceiling = wallNow + MAX_CLOCK_SKEW_MS;

  for (const ts of referenceTimestamps) {
    if (!ts) continue;
    const parsed = Date.parse(String(ts));
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= ceiling) {
      if (parsed - wallNow > hlcOffsetMs) {
        hlcOffsetMs = parsed - wallNow;
      }
      if (parsed > hlcLastMs) {
        hlcLastMs = parsed;
      }
    }
  }

  const candidate = Math.max(wallNow + hlcOffsetMs, hlcLastMs + 1);
  const safeMs = Math.min(candidate, ceiling + 60_000);
  hlcLastMs = safeMs;
  return new Date(safeMs).toISOString();
}

const memoryFallback = new Map();

function safeStorageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return memoryFallback.get(key) ?? null;
  }
}

function safeStorageSet(key, val) {
  const str = String(val);
  try {
    localStorage.setItem(key, str);
    memoryFallback.set(key, str);
  } catch (err) {
    if (err && (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014)) {
      throw new Error('Browser storage is full. Delete old groups or entries to free space.');
    }
    memoryFallback.set(key, str);
  }
}

function safeStorageRemove(key) {
  memoryFallback.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export function localISODate(d = new Date()) {
  const dt = d instanceof Date && !Number.isNaN(d.getTime()) ? d : new Date();
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return localISODate(d);
}

function encodeUTF8Bytes(input) {
  const str = String(input ?? '');
  let out = '';
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const low = str.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (code <= 0x7f) {
      out += String.fromCharCode(code);
    } else if (code <= 0x7ff) {
      out += String.fromCharCode(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      out += String.fromCharCode(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    } else {
      out += String.fromCharCode(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return out;
}

function decodeUTF8BytesStrict(byteStr) {
  if (typeof TextDecoder === 'function') {
    const arr = new Uint8Array(byteStr.length);
    for (let i = 0; i < byteStr.length; i++) arr[i] = byteStr.charCodeAt(i) & 0xff;
    return new TextDecoder('utf-8', { fatal: true }).decode(arr);
  }
  let out = '';
  let i = 0;
  while (i < byteStr.length) {
    const b0 = byteStr.charCodeAt(i++) & 0xff;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0) {
      if (i >= byteStr.length) throw new Error('Invalid UTF-8');
      const b1 = byteStr.charCodeAt(i++) & 0xff;
      if ((b1 & 0xc0) !== 0x80) throw new Error('Invalid UTF-8');
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0) {
      if (i + 1 >= byteStr.length) throw new Error('Invalid UTF-8');
      const b1 = byteStr.charCodeAt(i++) & 0xff;
      const b2 = byteStr.charCodeAt(i++) & 0xff;
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) throw new Error('Invalid UTF-8');
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else {
      throw new Error('Invalid UTF-8');
    }
  }
  return out;
}

export function sha256(input) {
  function rightRotate(value, amount) {
    return (value >>> amount) | (value << (32 - amount));
  }
  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  let ascii = encodeUTF8Bytes(input);
  let result = '';
  const words = [];
  const asciiBitLength = ascii.length * 8;

  let hash = (sha256.h = sha256.h || []);
  const k = (sha256.k = sha256.k || []);
  let primeCounter = k.length;

  const isComposite = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
    }
  }

  ascii += '\x80';
  while ((ascii.length % 64) - 56) ascii += '\x00';
  for (let i = 0; i < ascii.length; i++) {
    const j = ascii.charCodeAt(i);
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = Math.floor(asciiBitLength / maxWord);
  words[words.length] = asciiBitLength >>> 0;

  for (let j = 0; j < words.length; ) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash;
    hash = hash.slice(0, 8);

    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const a = hash[0];
      const e = hash[4];
      const temp1 =
        hash[7] +
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
        ((e & hash[5]) ^ (~e & hash[6])) +
        k[i] +
        (w[i] =
          i < 16
            ? w[i]
            : (w[i - 16] +
                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                w[i - 7] +
                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
              0);
      const temp2 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
        ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));

      hash = [(temp1 + temp2) | 0].concat(hash);
      hash[4] = (hash[4] + temp1) | 0;
    }
    for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
  }

  for (let i = 0; i < 8; i++) {
    for (let j = 3; j + 1; j--) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? 0 : '') + b.toString(16);
    }
  }
  return result;
}

export function normalizeUnicodeDigits(str) {
  return String(str ?? '').replace(
    /[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F\uFF10-\uFF19]/g,
    ch => {
      const code = ch.charCodeAt(0);
      if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
      if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
      if (code >= 0x0966 && code <= 0x096f) return String(code - 0x0966);
      if (code >= 0xff10 && code <= 0xff19) return String(code - 0xff10);
      return ch;
    }
  );
}

export function normalizePhone(raw) {
  const cleaned = normalizeUnicodeDigits(raw)
    .trim()
    .replace(/\s*(?:ext\.?|extension|x)\s*\d+\s*$/i, '');
  const hasPlus = cleaned.startsWith('+');
  const digits = cleaned.replace(/\D/g, '');
  if (!digits) return '';

  if (hasPlus) {
    if (digits.length === 11 && digits.startsWith('1')) {
      return digits.slice(1);
    }
    return digits;
  }

  if (digits.length === 11 && /^1[2-9]\d{2}[2-9]\d{6}$/.test(digits)) {
    return digits.slice(1);
  }
  return digits;
}

export function formatPhone(raw) {
  const d = normalizePhone(raw);
  if (!d) return '';
  if (d.length === 7) return `${d.slice(0, 3)}-${d.slice(3)}`;
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length > 10 && !d.startsWith('0')) return `+${d}`;
  return d;
}

export function hashPin(phoneDigits, pin) {
  const cleanPin = normalizeUnicodeDigits(pin).trim();
  let digest = sha256(`hisab_v2:${phoneDigits}:${cleanPin}`);
  for (let i = 0; i < 999; i++) {
    digest = sha256(`${digest}:${phoneDigits}`);
  }
  return digest;
}

function verifyLegacyOrCurrentPin(user, cleanPin) {
  if (user.pinHash === hashPin(user.phone, cleanPin)) return true;
  const v1 = sha256(`hisab_usd:${user.phone}:${cleanPin}`);
  if (user.pinHash === v1) {
    user.pinHash = hashPin(user.phone, cleanPin);
    return true;
  }
  return false;
}

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function safeHexColor(color, fallbackSeed = '') {
  if (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color.trim())) {
    return color.trim();
  }
  return pickColor(fallbackSeed);
}

export function pickColor(seed = '') {
  const str = String(seed ?? '');
  let s = 0;
  for (let i = 0; i < str.length; i++) s += str.charCodeAt(i);
  return AVATAR_COLORS[s % AVATAR_COLORS.length];
}

export function initials(name = '') {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function generateUniqueCode(cleanName, existingGroups = []) {
  const prefix = String(cleanName || '')
    .replace(/[^a-zA-Z]/g, '')
    .toUpperCase()
    .slice(0, 3)
    .padEnd(3, 'G');
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const taken = new Set(
    existingGroups.map(g => String(g?.code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''))
  );

  for (let attempt = 0; attempt < 500; attempt++) {
    let suffix = '';
    for (let i = 0; i < 4; i++) {
      suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    const candidate = `${prefix}-${suffix}`;
    if (!taken.has(`${prefix}${suffix}`)) return candidate;
  }
  return `${prefix}-${Date.now().toString(36).toUpperCase().slice(-5)}`;
}

function collectReferencedMemberIds(entries) {
  const refIds = new Set();
  for (const e of entries || []) {
    if (!e) continue;
    if (e.type === 'payment') {
      if (e.fromMemberId) refIds.add(e.fromMemberId);
      if (e.toMemberId) refIds.add(e.toMemberId);
      continue;
    }
    if (e.paidBy) refIds.add(e.paidBy);
    for (const p of e.paidByList || []) {
      if (p?.memberId) refIds.add(p.memberId);
    }
    for (const s of e.splits || []) {
      if (s?.memberId) refIds.add(s.memberId);
    }
  }
  return refIds;
}

function sanitizeDatabase(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!Array.isArray(raw.users) || !Array.isArray(raw.groups)) return null;

  const dbUpdatedAt = sanitizeTimestamp(raw.updatedAt, SEED_TIMESTAMP);

  const users = [];
  const seenPhones = new Set();
  for (const u of raw.users) {
    if (!u || typeof u !== 'object' || typeof u.id !== 'string') continue;
    const phone = normalizePhone(u.phone);
    if (!phone || seenPhones.has(phone)) continue;
    seenPhones.add(phone);
    const name = String(u.name || 'User').trim().slice(0, 60);
    users.push({
      id: u.id.slice(0, 64),
      name: name || 'User',
      phone: phone.slice(0, 15),
      pinHash: typeof u.pinHash === 'string' ? u.pinHash : '',
      color: safeHexColor(u.color, name + phone),
      isDemo: Boolean(u.isDemo || DEMO_USER_IDS.has(u.id)),
      updatedAt: sanitizeTimestamp(u.updatedAt || dbUpdatedAt, SEED_TIMESTAMP)
    });
  }

  const groups = [];
  for (const g of raw.groups) {
    if (!g || typeof g !== 'object' || typeof g.id !== 'string') continue;
    const gName = String(g.name || 'Group').trim().slice(0, 80) || 'Group';
    const gCreatedAt = sanitizeTimestamp(g.createdAt, SEED_TIMESTAMP);
    const gUpdatedAt = sanitizeTimestamp(g.updatedAt || gCreatedAt, SEED_TIMESTAMP);
    const gNameUpdatedAt = sanitizeTimestamp(g.nameUpdatedAt || gUpdatedAt, SEED_TIMESTAMP);

    const memberIdRemap = {};
    if (g.memberIdRemap && typeof g.memberIdRemap === 'object') {
      for (const [k, v] of Object.entries(g.memberIdRemap)) {
        if (typeof k === 'string' && typeof v === 'string' && k !== v) {
          memberIdRemap[k.slice(0, 64)] = v.slice(0, 64);
        }
      }
    }

    const resolveMemId = mid => {
      let cur = String(mid || '');
      let guard = 0;
      while (memberIdRemap[cur] && guard++ < 8) cur = memberIdRemap[cur];
      return cur;
    };

    const entries = Array.isArray(g.entries)
      ? g.entries
          .filter(e => e && typeof e === 'object' && typeof e.id === 'string')
          .map(e => {
            if (e.type === 'payment') {
              const cents = parseCentsStrict(e.amount);
              if (!Number.isSafeInteger(cents) || cents <= 0) return null;
              const fromId = resolveMemId(e.fromMemberId);
              const toId = resolveMemId(e.toMemberId);
              if (!fromId || !toId || fromId === toId) return null;
              return {
                id: e.id.slice(0, 64),
                type: 'payment',
                title: 'Payment',
                fromMemberId: fromId,
                toMemberId: toId,
                amount: toDollars(cents),
                date: String(e.date || localISODate()).slice(0, 10),
                notes: String(e.notes || '').trim().slice(0, 200),
                createdBy: String(e.createdBy || '').trim().slice(0, 60),
                createdAt: sanitizeTimestamp(e.createdAt || gCreatedAt, SEED_TIMESTAMP),
                updatedAt: sanitizeTimestamp(e.updatedAt || e.createdAt || gCreatedAt, SEED_TIMESTAMP)
              };
            }
            const cents = parseCentsStrict(e.amount);
            if (!Number.isSafeInteger(cents) || cents <= 0) return null;
            const splits = Array.isArray(e.splits)
              ? e.splits
                  .filter(s => s && typeof s.memberId === 'string')
                  .map(s => ({
                    memberId: resolveMemId(s.memberId),
                    share: toDollars(Math.max(0, parseCentsStrict(s.share) || 0)),
                    weight:
                      Number.isFinite(Number(s.weight)) && Number(s.weight) > 0
                        ? Math.round(Number(s.weight) * 100) / 100
                        : 1
                  }))
              : [];
            const paidByList = Array.isArray(e.paidByList)
              ? e.paidByList
                  .filter(p => p && typeof p.memberId === 'string' && parseCentsStrict(p.amount) > 0)
                  .map(p => ({
                    memberId: resolveMemId(p.memberId),
                    amount: toDollars(parseCentsStrict(p.amount))
                  }))
              : null;
            return {
              id: e.id.slice(0, 64),
              type: 'expense',
              title: String(e.title || 'Expense').trim().slice(0, 120) || 'Expense',
              categoryId: String(e.categoryId || 'general').slice(0, 48),
              amount: toDollars(cents),
              paidBy: resolveMemId(e.paidBy || paidByList?.[0]?.memberId || ''),
              paidByList: paidByList && paidByList.length > 1 ? paidByList : null,
              splitMode: ['equal', 'shares', 'exact', 'percent'].includes(e.splitMode)
                ? e.splitMode
                : 'equal',
              splits,
              date: String(e.date || localISODate()).slice(0, 10),
              notes: String(e.notes || '').trim().slice(0, 200),
              createdBy: String(e.createdBy || '').trim().slice(0, 60),
              updatedBy: String(e.updatedBy || '').trim().slice(0, 60),
              createdAt: sanitizeTimestamp(e.createdAt || gCreatedAt, SEED_TIMESTAMP),
              updatedAt: sanitizeTimestamp(e.updatedAt || e.createdAt || gCreatedAt, SEED_TIMESTAMP)
            };
          })
          .filter(Boolean)
      : [];

    const referencedIds = collectReferencedMemberIds(entries);
    const deletedMemberIds = Array.isArray(g.deletedMemberIds)
      ? g.deletedMemberIds.map(String).filter(id => !referencedIds.has(id))
      : [];
    const deletedMemSet = new Set(deletedMemberIds);

    const allRawMembers = Array.isArray(g.members)
      ? g.members.filter(m => m && typeof m === 'object' && typeof m.id === 'string')
      : [];
    let filteredRawMembers = allRawMembers.filter(
      m => !deletedMemSet.has(m.id) || referencedIds.has(m.id)
    );
    if (!filteredRawMembers.length && allRawMembers.length) {
      filteredRawMembers = [allRawMembers[0]];
      deletedMemSet.delete(allRawMembers[0].id);
    }

    const members = filteredRawMembers.map(m => {
      const mName = String(m.name || 'Member').trim().slice(0, 60) || 'Member';
      const mPhone = normalizePhone(m.phone).slice(0, 15);
      return {
        id: m.id.slice(0, 64),
        userId: typeof m.userId === 'string' && m.userId ? m.userId : null,
        name: mName,
        customName: Boolean(m.customName),
        phone: mPhone,
        color: safeHexColor(m.color, mName + mPhone),
        retroEqualAt: m.retroEqualAt ? sanitizeTimestamp(m.retroEqualAt, '') : '',
        updatedAt: sanitizeTimestamp(m.updatedAt || gUpdatedAt, SEED_TIMESTAMP)
      };
    });
    if (!members.length) continue;

    const customCategories = Array.isArray(g.customCategories)
      ? g.customCategories
          .filter(c => c && typeof c === 'object' && typeof c.id === 'string' && c.name)
          .map(c => ({
            id: c.id.slice(0, 48),
            name: String(c.name).trim().slice(0, 40),
            icon: String(c.icon || '🏷️').slice(0, 8),
            color: safeHexColor(c.color, c.name)
          }))
      : [];

    groups.push({
      id: g.id.slice(0, 64),
      name: gName,
      nameUpdatedAt: gNameUpdatedAt,
      code: String(g.code || generateUniqueCode(gName, groups)).slice(0, 16),
      createdBy: typeof g.createdBy === 'string' ? g.createdBy : members[0]?.userId || null,
      createdAt: gCreatedAt,
      updatedAt: gUpdatedAt,
      isSeed: Boolean(g.isSeed),
      memberIdRemap,
      deletedEntryIds: Array.isArray(g.deletedEntryIds)
        ? g.deletedEntryIds.slice(-500).map(String)
        : [],
      deletedMemberIds: [...deletedMemSet].slice(-200),
      customCategories,
      members,
      entries
    });
  }

  return {
    version: 3,
    updatedAt: dbUpdatedAt,
    deletedGroupIds: Array.isArray(raw.deletedGroupIds)
      ? raw.deletedGroupIds.slice(-200).map(String)
      : [],
    users,
    groups
  };
}

function stripUntouchedDemoData(db) {
  return {
    ...db,
    users: (db.users || []).filter(u => !u.isDemo),
    groups: (db.groups || []).filter(
      g => !(DEMO_GROUP_IDS.has(g.id) && g.updatedAt === SEED_TIMESTAMP)
    )
  };
}

function seedData() {
  const now = SEED_TIMESTAMP;
  const users = [
    { id: 'u_alex', name: 'Alex', phone: '5550101', pinHash: hashPin('5550101', '1234'), color: '#2D9CDB', isDemo: true, updatedAt: now },
    { id: 'u_ben', name: 'Ben', phone: '5550102', pinHash: hashPin('5550102', '1234'), color: '#1E8449', isDemo: true, updatedAt: now },
    { id: 'u_chris', name: 'Chris', phone: '5550103', pinHash: hashPin('5550103', '1234'), color: '#D94814', isDemo: true, updatedAt: now },
    { id: 'u_dan', name: 'Dan', phone: '5550104', pinHash: hashPin('5550104', '1234'), color: '#8E44AD', isDemo: true, updatedAt: now }
  ];

  const groups = [
    {
      id: 'g_trip',
      name: 'Vegas Weekend Trip',
      nameUpdatedAt: now,
      code: 'VEG-4829',
      createdBy: 'u_alex',
      createdAt: '2025-12-28T12:00:00.000Z',
      updatedAt: now,
      isSeed: true,
      memberIdRemap: {},
      deletedEntryIds: [],
      deletedMemberIds: [],
      customCategories: [],
      members: [
        { id: 'm_1', userId: 'u_alex', name: 'Alex', customName: false, phone: '5550101', color: '#2D9CDB', retroEqualAt: '', updatedAt: now },
        { id: 'm_2', userId: 'u_ben', name: 'Ben', customName: false, phone: '5550102', color: '#1E8449', retroEqualAt: '', updatedAt: now },
        { id: 'm_3', userId: 'u_chris', name: 'Chris', customName: false, phone: '5550103', color: '#D94814', retroEqualAt: '', updatedAt: now },
        { id: 'm_4', userId: 'u_dan', name: 'Dan', customName: false, phone: '5550104', color: '#8E44AD', retroEqualAt: '', updatedAt: now }
      ],
      entries: [
        {
          id: 'e_3',
          type: 'expense',
          title: 'Gas & Airport Uber',
          categoryId: 'transport',
          amount: 75,
          paidBy: 'm_3',
          paidByList: null,
          splitMode: 'equal',
          splits: [
            { memberId: 'm_1', share: 25, weight: 1 },
            { memberId: 'm_2', share: 25, weight: 1 },
            { memberId: 'm_3', share: 25, weight: 1 }
          ],
          date: daysAgo(0),
          notes: 'Ride to terminal',
          createdBy: 'Chris',
          updatedBy: '',
          createdAt: '2025-12-30T18:00:00.000Z',
          updatedAt: now
        },
        {
          id: 'e_2',
          type: 'expense',
          title: 'Steakhouse Dinner',
          categoryId: 'restaurants',
          amount: 220,
          paidBy: 'm_2',
          paidByList: null,
          splitMode: 'equal',
          splits: [
            { memberId: 'm_1', share: 55, weight: 1 },
            { memberId: 'm_2', share: 55, weight: 1 },
            { memberId: 'm_3', share: 55, weight: 1 },
            { memberId: 'm_4', share: 55, weight: 1 }
          ],
          date: daysAgo(1),
          notes: '',
          createdBy: 'Ben',
          updatedBy: '',
          createdAt: '2025-12-29T20:00:00.000Z',
          updatedAt: now
        },
        {
          id: 'e_1',
          type: 'expense',
          title: 'Hotel Suite (2 nights)',
          categoryId: 'accommodation',
          amount: 480,
          paidBy: 'm_1',
          paidByList: null,
          splitMode: 'equal',
          splits: [
            { memberId: 'm_1', share: 120, weight: 1 },
            { memberId: 'm_2', share: 120, weight: 1 },
            { memberId: 'm_3', share: 120, weight: 1 },
            { memberId: 'm_4', share: 120, weight: 1 }
          ],
          date: daysAgo(2),
          notes: '',
          createdBy: 'Alex',
          updatedBy: '',
          createdAt: '2025-12-28T15:00:00.000Z',
          updatedAt: now
        }
      ]
    },
    {
      id: 'g_apt',
      name: 'Apartment Bills',
      nameUpdatedAt: now,
      code: 'APT-9104',
      createdBy: 'u_alex',
      createdAt: '2025-12-26T12:00:00.000Z',
      updatedAt: now,
      isSeed: true,
      memberIdRemap: {},
      deletedEntryIds: [],
      deletedMemberIds: [],
      customCategories: [],
      members: [
        { id: 'm_a1', userId: 'u_alex', name: 'Alex', customName: false, phone: '5550101', color: '#2D9CDB', retroEqualAt: '', updatedAt: now },
        { id: 'm_a2', userId: 'u_ben', name: 'Ben', customName: false, phone: '5550102', color: '#1E8449', retroEqualAt: '', updatedAt: now },
        { id: 'm_a3', userId: 'u_chris', name: 'Chris', customName: false, phone: '5550103', color: '#D94814', retroEqualAt: '', updatedAt: now }
      ],
      entries: [
        {
          id: 'e_a2',
          type: 'expense',
          title: 'Costco Groceries',
          categoryId: 'groceries',
          amount: 96,
          paidBy: 'm_a2',
          paidByList: null,
          splitMode: 'equal',
          splits: [
            { memberId: 'm_a1', share: 32, weight: 1 },
            { memberId: 'm_a2', share: 32, weight: 1 },
            { memberId: 'm_a3', share: 32, weight: 1 }
          ],
          date: daysAgo(1),
          notes: '',
          createdBy: 'Ben',
          updatedBy: '',
          createdAt: '2025-12-29T16:00:00.000Z',
          updatedAt: now
        },
        {
          id: 'e_a1',
          type: 'expense',
          title: 'Wi-Fi & Electricity',
          categoryId: 'utilities',
          amount: 150,
          paidBy: 'm_a1',
          paidByList: null,
          splitMode: 'equal',
          splits: [
            { memberId: 'm_a1', share: 50, weight: 1 },
            { memberId: 'm_a2', share: 50, weight: 1 },
            { memberId: 'm_a3', share: 50, weight: 1 }
          ],
          date: daysAgo(3),
          notes: '',
          createdBy: 'Alex',
          updatedBy: '',
          createdAt: '2025-12-27T14:00:00.000Z',
          updatedAt: now
        }
      ]
    }
  ];

  return { version: 3, updatedAt: now, deletedGroupIds: [], users, groups };
}

export function validateHttpsCloudUrl(rawUrl) {
  const cleanUrl = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!cleanUrl) return '';
  const parsedUrl = new URL(cleanUrl);
  if (parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    throw new Error('Enter a clean Supabase base URL without credentials or query parameters.');
  }
  const isLocal = parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1';
  const pageIsHttps =
    typeof window !== 'undefined' && window.location?.protocol === 'https:';
  if (parsedUrl.protocol !== 'https:' && (!isLocal || pageIsHttps)) {
    throw new Error('Cloud Sync URL must use HTTPS.');
  }
  const cleanPath = (parsedUrl.pathname || '').replace(/\/+$/, '');
  return `${parsedUrl.origin || `${parsedUrl.protocol}//${parsedUrl.hostname}`}${cleanPath}`;
}

export function encodeSyncToken({ url, anonKey }) {
  const cleanUrl = validateHttpsCloudUrl(url);
  const json = JSON.stringify({ u: cleanUrl, k: String(anonKey || '').trim() });
  const utf8 = encodeUTF8Bytes(json);
  const encoded = typeof btoa === 'function' ? btoa(utf8) : '';
  return encoded.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeSyncToken(token) {
  try {
    const raw = String(token || '').trim();
    if (!raw || !/^[A-Za-z0-9_-]+$/.test(raw) || raw.length % 4 === 1) return null;
    if (typeof atob !== 'function') return null;
    const std = raw.replace(/-/g, '+').replace(/_/g, '/');
    const padded = std + '==='.slice((std.length + 3) % 4);
    const bytes = atob(padded);
    const json = decodeUTF8BytesStrict(bytes);
    const obj = JSON.parse(json);
    if (!obj || typeof obj.u !== 'string' || typeof obj.k !== 'string') return null;
    const url = validateHttpsCloudUrl(obj.u);
    const anonKey = obj.k.trim();
    if (!url || !anonKey) return null;
    return { enabled: true, url, anonKey };
  } catch {
    return null;
  }
}

class Store {
  constructor() {
    this.listeners = new Set();
    this._corruptRecovery = false;
    this._loginAttempts = new Map();
    this._cloudChain = Promise.resolve();
    this._lastMsgId = null;
    this._lastRemoteUpdatedAt = null;
    this._dirtyForCloud = safeStorageGet(DIRTY_KEY) === '1';
    this._pollTimer = null;
    this.pendingSyncInvite = null;
    this.syncState = 'idle';

    this.db = this._load();
    this.currentUserId = safeStorageGet(SESSION_KEY) || null;
    if (this.currentUserId && !this.db.users.some(u => u.id === this.currentUserId)) {
      this.currentUserId = null;
      safeStorageRemove(SESSION_KEY);
    }
    this._extractUrlSyncInvite();
    this.cloud = this._loadCloud();
    if (this.cloud.enabled) this.syncState = 'live';

    this.channel =
      typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('hisab_usd_sync') : null;
    if (this.channel) {
      this.channel.onmessage = evt => {
        if (evt?.data?.msgId && evt.data.msgId === this._lastMsgId) return;
        if (evt?.data?.msgId) this._lastMsgId = evt.data.msgId;
        this._reloadFromStorage();
      };
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('storage', e => {
        if (
          !e.key ||
          e.key === STORAGE_KEY ||
          e.key === SESSION_KEY ||
          e.key === CLOUD_KEY ||
          e.key === DIRTY_KEY
        ) {
          this._reloadFromStorage();
        }
      });
      window.addEventListener('hashchange', () => {
        if (this._extractUrlSyncInvite()) {
          this._emit();
        }
      });
    }

    this._setupAutoSyncLifecycle();
  }

  _setDirty(flag) {
    this._dirtyForCloud = Boolean(flag);
    if (flag) safeStorageSet(DIRTY_KEY, '1');
    else safeStorageRemove(DIRTY_KEY);
  }

  /**
   * Parse `#sync=...` into `this.pendingSyncInvite` (for explicit 1-click user confirmation)
   * rather than silently auto-posting local data to an unconfirmed URL!
   */
  _extractUrlSyncInvite() {
    if (typeof window === 'undefined' || !window.location?.hash) return false;
    const match = /^#sync=([A-Za-z0-9_-]+)$/.exec(window.location.hash.trim());
    if (!match) return false;
    const decoded = decodeSyncToken(match[1]);
    if (window.history?.replaceState) {
      window.history.replaceState(
        null,
        '',
        window.location.pathname + window.location.search
      );
    }
    if (!decoded) return false;
    // If already connected to this exact URL + key, no prompt needed
    if (
      this.cloud?.enabled &&
      this.cloud.url === decoded.url &&
      this.cloud.anonKey === decoded.anonKey
    ) {
      return false;
    }
    this.pendingSyncInvite = decoded;
    return true;
  }

  clearPendingSyncInvite() {
    this.pendingSyncInvite = null;
  }

  _setupAutoSyncLifecycle() {
    if (typeof window === 'undefined' || !window.addEventListener) return;

    const triggerPoll = () => {
      if (
        this.cloud.enabled &&
        (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      ) {
        this.pollCloud().catch(() => {});
      }
    };

    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') triggerPoll();
      });
    }
    window.addEventListener('focus', triggerPoll);
    window.addEventListener('online', triggerPoll);

    this._restartPollTimer();
  }

  _restartPollTimer() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    if (!this.cloud?.enabled || typeof setInterval === 'undefined') return;

    const rawMs = Number(DEFAULT_CLOUD_CONFIG?.pollIntervalMs) || 5000;
    const intervalMs = Math.min(60_000, Math.max(3000, rawMs));
    this._pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      this.pollCloud().catch(() => {});
    }, intervalMs);
  }

  _reloadFromStorage() {
    this.db = this._load();
    this._dirtyForCloud = safeStorageGet(DIRTY_KEY) === '1';
    this.currentUserId = safeStorageGet(SESSION_KEY) || null;
    if (this.currentUserId && !this.db.users.some(u => u.id === this.currentUserId)) {
      this.currentUserId = null;
      safeStorageRemove(SESSION_KEY);
    }
    this.cloud = this._loadCloud();
    this._restartPollTimer();
    this._emit();
  }

  _load() {
    const raw = safeStorageGet(STORAGE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        const sanitized = sanitizeDatabase(parsed);
        if (sanitized) {
          if (sanitized.updatedAt !== SEED_TIMESTAMP) {
            monotonicISO(sanitized.updatedAt);
          }
          return sanitized;
        }
      } catch {
        try {
          safeStorageSet(`${STORAGE_KEY}_corrupt_backup`, raw);
        } catch {
          // ignore
        }
        this._corruptRecovery = true;
      }
    }
    const initial = seedData();
    try {
      safeStorageSet(STORAGE_KEY, JSON.stringify(initial));
    } catch {
      // ignore
    }
    return initial;
  }

  _loadCloud() {
    let defUrl = '';
    let defKey = '';
    try {
      defUrl = validateHttpsCloudUrl(DEFAULT_CLOUD_CONFIG?.supabaseUrl || '');
      defKey = String(DEFAULT_CLOUD_CONFIG?.supabaseAnonKey || '').trim();
    } catch {
      defUrl = '';
      defKey = '';
    }

    try {
      const raw = safeStorageGet(CLOUD_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const validStoredUrl = parsed.url ? validateHttpsCloudUrl(parsed.url) : '';
          const storedKey = String(parsed.anonKey || '').trim();
          if (parsed.enabled && validStoredUrl && storedKey) {
            return {
              enabled: true,
              url: validStoredUrl,
              anonKey: storedKey,
              source: 'local'
            };
          }
          if (parsed.explicitDisable) {
            return {
              enabled: false,
              url: validStoredUrl || defUrl,
              anonKey: storedKey || defKey,
              source: 'none'
            };
          }
        }
      }
    } catch {
      // ignore malformed cloud config
    }

    if (defUrl && defKey) {
      return { enabled: true, url: defUrl, anonKey: defKey, source: 'config' };
    }

    return { enabled: false, url: '', anonKey: '', source: 'none' };
  }

  buildSyncInviteUrl() {
    if (!this.cloud.enabled || !this.cloud.url || !this.cloud.anonKey) {
      throw new Error('Enable and save Cloud Sync first to generate a shareable invite link.');
    }
    const token = encodeSyncToken(this.cloud);
    const base =
      typeof window !== 'undefined' && window.location
        ? `${window.location.origin}${window.location.pathname}`
        : '';
    return `${base}#sync=${token}`;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit() {
    for (const fn of this.listeners) fn(this.db);
  }

  _broadcast() {
    if (!this.channel) return;
    const msgId = uid('msg');
    this._lastMsgId = msgId;
    try {
      this.channel.postMessage({ msgId });
    } catch {
      // ignore
    }
  }

  _mutate(mutatorFn, { syncCloud = true } = {}) {
    const prevSnapshot = JSON.stringify(this.db);
    let result;
    try {
      result = mutatorFn();
      this.db.updatedAt = monotonicISO(this.db.updatedAt);
      safeStorageSet(STORAGE_KEY, JSON.stringify(this.db));
      if (syncCloud) this._setDirty(true);
    } catch (err) {
      this.db = JSON.parse(prevSnapshot);
      throw err;
    }

    this._corruptRecovery = false;
    this._broadcast();
    this._emit();

    if (syncCloud && this.cloud.enabled) {
      this._enqueueCloudSync();
    }
    return result;
  }

  // =========================================================================
  // Cloud Sync (Atomic CAS + HLC + Tombstones + Member Rescue + Error Reporting)
  // =========================================================================

  saveCloudConfig({ enabled, url, anonKey }) {
    const rawUrl = String(url || '').trim();
    const cleanKey = String(anonKey || '').trim();
    let cleanUrl = '';

    if (rawUrl) {
      try {
        cleanUrl = validateHttpsCloudUrl(rawUrl);
      } catch (err) {
        if (enabled) {
          throw new Error(
            err.message.includes('HTTPS') || err.message.includes('credentials')
              ? err.message
              : 'Enter a valid Supabase URL (e.g. https://xxxx.supabase.co).'
          );
        }
      }
    }

    if (enabled && (!cleanUrl || !cleanKey)) {
      throw new Error('Enter both your Supabase Project URL and Anon Public Key.');
    }

    this.pendingSyncInvite = null;
    this.cloud = {
      enabled: Boolean(enabled && cleanUrl && cleanKey),
      url: cleanUrl,
      anonKey: cleanUrl ? cleanKey : '',
      explicitDisable: !enabled,
      source: enabled ? 'local' : 'none'
    };
    this._lastRemoteUpdatedAt = null;
    this.syncState = this.cloud.enabled ? 'live' : 'idle';
    safeStorageSet(CLOUD_KEY, JSON.stringify(this.cloud));

    if (this.cloud.enabled) {
      // Clean untouched demo accounts/groups so fresh cloud projects aren't polluted with demo data
      const hadRealData =
        this.db.users.some(u => !u.isDemo) ||
        this.db.groups.some(g => !(DEMO_GROUP_IDS.has(g.id) && g.updatedAt === SEED_TIMESTAMP));
      this.db = stripUntouchedDemoData(this.db);
      if (this.currentUserId && !this.db.users.some(u => u.id === this.currentUserId)) {
        this.currentUserId = null;
        safeStorageRemove(SESSION_KEY);
      }
      safeStorageSet(STORAGE_KEY, JSON.stringify(this.db));
      if (hadRealData) this._setDirty(true);
    }

    this._restartPollTimer();
    this._broadcast();
    this._emit();
  }

  async _fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
    const hasAbort = typeof AbortController !== 'undefined';
    const ctrl = hasAbort ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      return await fetch(url, ctrl ? { ...options, signal: ctrl.signal } : options);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  _enqueueCloudSync(fn = () => this.syncCloud({ pushLocal: true })) {
    const run = this._cloudChain.then(fn);
    this._cloudChain = run.catch(() => {});
    return run;
  }

  async pollCloud() {
    if (!this.cloud.enabled) return false;
    return this._enqueueCloudSync(async () => {
      if (!this.cloud.enabled) return false;
      try {
        if (this._dirtyForCloud) {
          await this._runCasSync({ pushLocal: true });
          return true;
        }

        const metaRes = await this._fetchWithTimeout(
          `${this.cloud.url}/rest/v1/hisab_app_state?id=eq.global&select=updated_at`,
          {
            headers: {
              apikey: this.cloud.anonKey,
              Authorization: `Bearer ${this.cloud.anonKey}`
            }
          }
        );
        if (!metaRes.ok) throw new Error(`HTTP ${metaRes.status}`);
        const metaRows = await metaRes.json();

        if (!Array.isArray(metaRows) || metaRows.length === 0) {
          await this._runCasSync({ pushLocal: true });
          return true;
        }

        const remoteTs = String(metaRows[0].updated_at || '');
        if (remoteTs && remoteTs === this._lastRemoteUpdatedAt) {
          if (this.syncState !== 'live') {
            this.syncState = 'live';
            this._emit();
          }
          return false;
        }

        await this._runCasSync({ pushLocal: false });
        return true;
      } catch (err) {
        if (this.syncState !== 'offline') {
          this.syncState = 'offline';
          this._emit();
        }
        throw err;
      }
    });
  }

  async pullCloud() {
    if (!this.cloud.enabled) return;
    return this._enqueueCloudSync(async () => {
      await this._runCasSync({ pushLocal: this._dirtyForCloud });
    });
  }

  async pushCloud() {
    if (!this.cloud.enabled || this._corruptRecovery) return;
    this._setDirty(true);
    return this._enqueueCloudSync(async () => {
      await this._runCasSync({ pushLocal: true });
    });
  }

  async syncCloud({ pushLocal = true } = {}) {
    if (!this.cloud.enabled) return;
    return this._runCasSync({ pushLocal });
  }

  async _runCasSync({ pushLocal = true } = {}) {
    if (!this.cloud.enabled) return;
    const headers = {
      apikey: this.cloud.anonKey,
      Authorization: `Bearer ${this.cloud.anonKey}`
    };

    let anyClaimsOrDiff = false;

    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        if (attempt > 0 && typeof setTimeout === 'function') {
          const jitter = Math.floor(10 + Math.random() * 25 * attempt);
          await new Promise(r => setTimeout(r, jitter));
        }

        const res = await this._fetchWithTimeout(
          `${this.cloud.url}/rest/v1/hisab_app_state?id=eq.global&select=payload,updated_at`,
          { headers }
        );
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const rows = await res.json();
        const hasRow = Array.isArray(rows) && rows.length > 0;
        const remoteTs = hasRow ? String(rows[0].updated_at || '') : null;
        const remoteSanitized =
          hasRow && rows[0]?.payload ? sanitizeDatabase(rows[0].payload) : null;

        // Strip untouched demo records locally when operating in cloud mode
        const cleanLocal = stripUntouchedDemoData(this.db);

        if (remoteSanitized) {
          monotonicISO(remoteSanitized.updatedAt, remoteTs);

          const beforeJson = JSON.stringify({
            u: this.db.users,
            g: this.db.groups,
            d: this.db.deletedGroupIds
          });
          const remoteCanonJson = JSON.stringify({
            u: remoteSanitized.users,
            g: remoteSanitized.groups,
            d: remoteSanitized.deletedGroupIds
          });

          const { db: mergedDb, userIdRemap } = this._mergeDatabases(cleanLocal, remoteSanitized);
          this.db = mergedDb;

          // Preserve active session seamlessly if duplicate phone signup remapped `currentUserId`!
          if (this.currentUserId && userIdRemap.has(this.currentUserId)) {
            this._setSession(userIdRemap.get(this.currentUserId));
          }

          for (const u of this.db.users) {
            if (this._claimMembershipsInMemory(u)) anyClaimsOrDiff = true;
          }
          if (this.currentUserId && !this.db.users.some(u => u.id === this.currentUserId)) {
            this.currentUserId = null;
            safeStorageRemove(SESSION_KEY);
          }

          const afterJson = JSON.stringify({
            u: this.db.users,
            g: this.db.groups,
            d: this.db.deletedGroupIds
          });

          if (afterJson !== remoteCanonJson) {
            anyClaimsOrDiff = true;
          }
          if (afterJson !== beforeJson || anyClaimsOrDiff) {
            safeStorageSet(STORAGE_KEY, JSON.stringify(this.db));
            this._broadcast();
            this._emit();
          }
        } else {
          this.db = cleanLocal;
          safeStorageSet(STORAGE_KEY, JSON.stringify(this.db));
        }

        const shouldWrite =
          !this._corruptRecovery &&
          (pushLocal || this._dirtyForCloud || anyClaimsOrDiff || !hasRow);

        if (!shouldWrite) {
          this._lastRemoteUpdatedAt = remoteTs;
          this.syncState = 'live';
          this._emit();
          return;
        }

        const newTs = monotonicISO(remoteTs, this.db.updatedAt);
        // guarantee strict inequality for PostgREST CAS `updated_at=eq.<remoteTs>` even inside same ms
        const finalTs =
          remoteTs && newTs === remoteTs
            ? new Date(Date.parse(newTs) + 1).toISOString()
            : newTs;

        if (!hasRow) {
          const postRes = await this._fetchWithTimeout(
            `${this.cloud.url}/rest/v1/hisab_app_state`,
            {
              method: 'POST',
              headers: {
                ...headers,
                'Content-Type': 'application/json',
                Prefer: 'return=representation'
              },
              body: JSON.stringify({
                id: 'global',
                payload: this.db,
                updated_at: finalTs
              })
            }
          );
          if (postRes.status === 409) continue;
          if (!postRes.ok) {
            throw new Error(
              postRes.status === 400
                ? 'Cloud payload limit reached (1 MB).'
                : `HTTP ${postRes.status}`
            );
          }
          const inserted = await postRes.json().catch(() => null);
          this._lastRemoteUpdatedAt = inserted?.[0]?.updated_at || finalTs;
          this._setDirty(false);
          this.syncState = 'live';
          this._emit();
          return;
        }

        const patchUrl = `${this.cloud.url}/rest/v1/hisab_app_state?id=eq.global&updated_at=eq.${encodeURIComponent(
          remoteTs
        )}`;
        const patchRes = await this._fetchWithTimeout(patchUrl, {
          method: 'PATCH',
          headers: {
            ...headers,
            'Content-Type': 'application/json',
            Prefer: 'return=representation'
          },
          body: JSON.stringify({
            payload: this.db,
            updated_at: finalTs
          })
        });
        if (!patchRes.ok) {
          throw new Error(
            patchRes.status === 400
              ? 'Cloud payload limit reached (1 MB).'
              : `HTTP ${patchRes.status}`
          );
        }
        const updatedRows = await patchRes.json();
        if (Array.isArray(updatedRows) && updatedRows.length > 0) {
          this._lastRemoteUpdatedAt = String(updatedRows[0].updated_at || finalTs);
          this._setDirty(false);
          this.syncState = 'live';
          this._emit();
          return;
        }
      }

      this._setDirty(true);
      throw new Error('High cloud sync traffic — saved locally and retrying.');
    } catch (err) {
      this.syncState = 'offline';
      this._emit();
      throw err;
    }
  }

  /**
   * Merge two sanitized DB snapshots with:
   * - Phone-deduplicated users + full `userIdRemap` across all groups & active session
   * - `nameUpdatedAt` group rename LWW (never clobbered by child entry/category edits!)
   * - `memberIdRemap` + automatic untombstoning of any member referenced by surviving entries
   * - Canonical deterministic member ordering
   * - Retroactive equal-split reconciliation preserving concurrent title/amount/notes edits
   */
  _mergeDatabases(localDb, remoteDb) {
    const deletedGroups = new Set([
      ...(localDb.deletedGroupIds || []),
      ...(remoteDb.deletedGroupIds || [])
    ]);

    const userByPhone = new Map();
    const userIdRemap = new Map();
    for (const u of [...(localDb.users || []), ...(remoteDb.users || [])]) {
      const existing = userByPhone.get(u.phone);
      if (!existing) {
        userByPhone.set(u.phone, { ...u });
      } else {
        const keepNewer =
          String(u.updatedAt || '') > String(existing.updatedAt || '') ||
          (String(u.updatedAt || '') === String(existing.updatedAt || '') && u.id < existing.id);
        const winner = keepNewer ? { ...u } : { ...existing };
        const loser = keepNewer ? existing : u;
        if (loser.id !== winner.id) {
          userIdRemap.set(loser.id, winner.id);
        }
        userByPhone.set(u.phone, winner);
      }
    }

    const remapUid = uidVal =>
      uidVal && userIdRemap.has(uidVal) ? userIdRemap.get(uidVal) : uidVal || null;

    const remapGroupUsers = grp => ({
      ...grp,
      createdBy: remapUid(grp.createdBy),
      members: (grp.members || []).map(m => ({ ...m, userId: remapUid(m.userId) }))
    });

    const allGroupsMap = new Map();
    for (const g of localDb.groups || []) {
      if (!deletedGroups.has(g.id)) allGroupsMap.set(g.id, remapGroupUsers(g));
    }

    for (const rawRg of remoteDb.groups || []) {
      if (deletedGroups.has(rawRg.id)) continue;
      const rg = remapGroupUsers(rawRg);
      const lg = allGroupsMap.get(rg.id);
      if (!lg) {
        allGroupsMap.set(rg.id, rg);
        continue;
      }

      const deletedEntries = new Set([
        ...(lg.deletedEntryIds || []),
        ...(rg.deletedEntryIds || [])
      ]);
      const deletedMembers = new Set([
        ...(lg.deletedMemberIds || []),
        ...(rg.deletedMemberIds || [])
      ]);
      const memberIdRemap = {
        ...(lg.memberIdRemap || {}),
        ...(rg.memberIdRemap || {})
      };

      const resolveMemId = mid => {
        let cur = String(mid || '');
        let guard = 0;
        while (memberIdRemap[cur] && guard++ < 8) cur = memberIdRemap[cur];
        return cur;
      };

      // Deduplicate custom categories case-insensitively by name (remapping duplicate categoryIds)
      const catByName = new Map();
      const catIdRemap = new Map();
      for (const c of [...(lg.customCategories || []), ...(rg.customCategories || [])]) {
        const key = c.name.toLowerCase();
        const prev = catByName.get(key);
        if (!prev) {
          catByName.set(key, c);
        } else if (c.id !== prev.id) {
          const canon = c.id < prev.id ? c : prev;
          const dup = c.id < prev.id ? prev : c;
          catByName.set(key, canon);
          catIdRemap.set(dup.id, canon.id);
        }
      }

      // Build lookup of ALL known member objects (even tombstoned ones, in case a concurrent entry references them!)
      const allKnownMembers = new Map();
      for (const m of lg.members || []) {
        allKnownMembers.set(m.id, { ...m });
      }
      for (const rm of rg.members || []) {
        const lm = allKnownMembers.get(rm.id);
        if (!lm || String(rm.updatedAt || '') >= String(lm.updatedAt || '')) {
          allKnownMembers.set(rm.id, {
            ...rm,
            userId: rm.userId || lm?.userId || null,
            retroEqualAt: rm.retroEqualAt || lm?.retroEqualAt || ''
          });
        }
      }

      // Deduplicate concurrent unregistered manual members sharing the exact same phone
      const unregByPhone = new Map();
      for (const m of allKnownMembers.values()) {
        if (m.phone && !deletedMembers.has(m.id)) {
          const prev = unregByPhone.get(m.phone);
          if (!prev) {
            unregByPhone.set(m.phone, m);
          } else if (prev.id !== m.id) {
            const canon = prev.id < m.id ? prev : m;
            const dup = prev.id < m.id ? m : prev;
            memberIdRemap[dup.id] = canon.id;
            deletedMembers.add(dup.id);
            canon.userId = canon.userId || dup.userId || null;
            unregByPhone.set(m.phone, canon);
          }
        }
      }

      const normalizeEntryRefs = e => {
        if (e.type === 'payment') {
          return {
            ...e,
            fromMemberId: resolveMemId(e.fromMemberId),
            toMemberId: resolveMemId(e.toMemberId)
          };
        }
        const catId = catIdRemap.get(e.categoryId) || e.categoryId || 'general';
        let paidByList = null;
        if (Array.isArray(e.paidByList) && e.paidByList.length > 0) {
          const pMap = new Map();
          for (const p of e.paidByList) {
            const mid = resolveMemId(p.memberId);
            pMap.set(mid, toDollars(toCents(pMap.get(mid) || 0) + toCents(p.amount)));
          }
          const arr = [...pMap.entries()].map(([memberId, amount]) => ({ memberId, amount }));
          paidByList = arr.length > 1 ? arr : null;
        }
        const sMap = new Map();
        for (const s of e.splits || []) {
          const mid = resolveMemId(s.memberId);
          const prev = sMap.get(mid);
          if (prev) {
            prev.share = toDollars(toCents(prev.share) + toCents(s.share));
            prev.weight = Math.round(((Number(prev.weight) || 1) + (Number(s.weight) || 1)) * 100) / 100;
          } else {
            sMap.set(mid, { ...s, memberId: mid });
          }
        }
        return {
          ...e,
          categoryId: catId,
          paidBy: paidByList ? paidByList[0].memberId : resolveMemId(e.paidBy),
          paidByList,
          splits: [...sMap.values()]
        };
      };

      // Merge entries by ID using Last-Write-Wins `updatedAt`
      const entryMap = new Map();
      for (const e of lg.entries || []) {
        if (!deletedEntries.has(e.id)) {
          const norm = normalizeEntryRefs(e);
          if (!(norm.type === 'payment' && norm.fromMemberId === norm.toMemberId)) {
            entryMap.set(norm.id, norm);
          }
        }
      }
      for (const re of rg.entries || []) {
        if (deletedEntries.has(re.id)) continue;
        const normRe = normalizeEntryRefs(re);
        if (normRe.type === 'payment' && normRe.fromMemberId === normRe.toMemberId) continue;
        const le = entryMap.get(normRe.id);
        if (!le || String(normRe.updatedAt || '') >= String(le.updatedAt || '')) {
          entryMap.set(normRe.id, normRe);
        }
      }

      // Untombstone any member whose ID is still referenced in surviving entries!
      const referencedIds = collectReferencedMemberIds(entryMap.values());
      for (const refId of referencedIds) {
        deletedMembers.delete(refId);
      }

      let mergedMembers = [...allKnownMembers.values()].filter(
        m => !deletedMembers.has(m.id) && !memberIdRemap[m.id]
      );
      if (!mergedMembers.length && allKnownMembers.size > 0) {
        const sortedAll = [...allKnownMembers.values()].sort((a, b) => a.id.localeCompare(b.id));
        const rescued = sortedAll[0];
        deletedMembers.delete(rescued.id);
        mergedMembers = [rescued];
      }

      // Canonical deterministic sort by member ID so all phones share identical ordering
      mergedMembers.sort((a, b) => a.id.localeCompare(b.id));

      // Apply any retroactive group-wide equal-split inclusions without clobbering concurrent title/amount edits!
      const retroMembers = mergedMembers.filter(m => Boolean(m.retroEqualAt));
      if (retroMembers.length > 0) {
        let entryIdx = 0;
        for (const e of entryMap.values()) {
          if (e.type === 'expense' && e.splitMode === 'equal') {
            let changed = false;
            const splitIds = new Set((e.splits || []).map(s => s.memberId));
            for (const rm of retroMembers) {
              if (splitIds.has(rm.id)) continue;
              if (String(e.createdAt || '') > String(rm.retroEqualAt)) continue;
              // Check if all other members existing prior to `rm.retroEqualAt` were in `splitIds`
              const contemporaries = mergedMembers.filter(
                m => m.id !== rm.id && (!m.retroEqualAt || m.retroEqualAt <= rm.retroEqualAt)
              );
              if (contemporaries.length > 0 && contemporaries.every(c => splitIds.has(c.id))) {
                splitIds.add(rm.id);
                changed = true;
              }
            }
            if (changed) {
              const cents = parseCentsStrict(e.amount);
              if (cents > 0) {
                const orderedIds = mergedMembers
                  .map(m => m.id)
                  .filter(id => splitIds.has(id));
                e.splits = allocateByWeights(
                  cents,
                  orderedIds.map(memberId => ({ memberId, weight: 1 })),
                  entryIdx
                );
              }
            }
          }
          entryIdx++;
        }
      }

      // Merge group name independently via `nameUpdatedAt` so child edits never clobber group renames!
      const rNameNewer =
        String(rg.nameUpdatedAt || rg.updatedAt || '') >=
        String(lg.nameUpdatedAt || lg.updatedAt || '');
      const winningName = rNameNewer ? rg.name : lg.name;
      const winningNameTs = rNameNewer
        ? rg.nameUpdatedAt || rg.updatedAt
        : lg.nameUpdatedAt || lg.updatedAt;
      const newerGroup = String(rg.updatedAt || '') >= String(lg.updatedAt || '') ? rg : lg;

      allGroupsMap.set(rg.id, {
        ...newerGroup,
        name: winningName,
        nameUpdatedAt: winningNameTs,
        memberIdRemap,
        deletedEntryIds: [...deletedEntries].slice(-500),
        deletedMemberIds: [...deletedMembers].slice(-200),
        customCategories: [...catByName.values()],
        members: mergedMembers,
        entries: [...entryMap.values()]
      });
    }

    return {
      db: {
        version: 3,
        updatedAt: monotonicISO(localDb.updatedAt, remoteDb.updatedAt),
        deletedGroupIds: [...deletedGroups].slice(-200),
        users: [...userByPhone.values()],
        groups: [...allGroupsMap.values()]
      },
      userIdRemap
    };
  }

  // =========================================================================
  // Auth: Phone Number + PIN
  // =========================================================================

  getCurrentUser() {
    if (!this.currentUserId) return null;
    return this.db.users.find(u => u.id === this.currentUserId) || null;
  }

  _requireGroupAccess(groupId) {
    const me = this.getCurrentUser();
    if (!me) throw new Error('Please sign in first.');
    const group = this.getGroup(groupId);
    if (!group) throw new Error('Group not found.');
    const isMember = group.members.some(
      m => m.userId === me.id || (m.phone && normalizePhone(m.phone) === me.phone)
    );
    if (!isMember) throw new Error('You do not have access to this group.');
    return { me, group };
  }

  signUp({ name, phone, pin }) {
    const cleanName = String(name || '').trim().slice(0, 60);
    if (!cleanName) throw new Error('Enter your name.');
    const digits = normalizePhone(phone);
    if (digits.length < 7 || digits.length > 15) {
      throw new Error('Enter a valid phone number (7 to 15 digits).');
    }
    const cleanPin = normalizeUnicodeDigits(pin).trim();
    if (!/^\d{4,6}$/.test(cleanPin)) {
      throw new Error('PIN must be 4 to 6 digits.');
    }

    if (this.db.users.some(u => u.phone === digits)) {
      throw new Error('Phone number already registered. Please sign in.');
    }

    const now = monotonicISO(this.db.updatedAt);
    const user = {
      id: uid('u'),
      name: cleanName,
      phone: digits,
      pinHash: hashPin(digits, cleanPin),
      color: pickColor(cleanName + digits),
      isDemo: false,
      updatedAt: now
    };

    this._mutate(() => {
      this.db.users.push(user);
      this._claimMembershipsInMemory(user);
    });
    this._setSession(user.id);
    this._broadcast();
    this._emit();
    return user;
  }

  signIn({ phone, pin }) {
    const digits = normalizePhone(phone);
    if (!digits) throw new Error('Enter your phone number.');
    const cleanPin = normalizeUnicodeDigits(pin).trim();
    if (!cleanPin) throw new Error('Enter your PIN.');

    const attempt = this._loginAttempts.get(digits) || { count: 0, lockUntil: 0 };
    const nowMs = Date.now();
    if (attempt.lockUntil > nowMs) {
      const secs = Math.ceil((attempt.lockUntil - nowMs) / 1000);
      throw new Error(`Too many failed attempts. Try again in ${secs}s.`);
    }

    const user = this.db.users.find(u => u.phone === digits);
    if (!user || !verifyLegacyOrCurrentPin(user, cleanPin)) {
      attempt.count += 1;
      if (attempt.count >= 5) {
        attempt.lockUntil = nowMs + 30_000;
        attempt.count = 0;
      }
      this._loginAttempts.set(digits, attempt);
      throw new Error('Invalid phone number or PIN.');
    }

    this._loginAttempts.delete(digits);

    let claimed = false;
    this._mutate(
      () => {
        claimed = this._claimMembershipsInMemory(user);
      },
      { syncCloud: claimed }
    );

    this._setSession(user.id);
    this._broadcast();
    this._emit();
    return user;
  }

  async signUpAsync({ name, phone, pin }) {
    if (this.cloud.enabled) {
      await this.pullCloud().catch(() => {});
    }
    const user = this.signUp({ name, phone, pin });
    if (this.cloud.enabled) {
      await this._cloudChain.catch(() => {});
    }
    return user;
  }

  async signInAsync({ phone, pin }) {
    if (this.cloud.enabled) {
      await this.pullCloud().catch(() => {});
    }
    return this.signIn({ phone, pin });
  }

  async joinGroupByCodeAsync(rawCode) {
    if (this.cloud.enabled) {
      await this.pullCloud().catch(() => {});
    }
    const grp = this.joinGroupByCode(rawCode);
    if (this.cloud.enabled) {
      await this._cloudChain.catch(() => {});
    }
    return grp;
  }

  quickLogin(userId) {
    if (this.cloud.enabled || !DEMO_USER_IDS.has(userId)) {
      throw new Error('Quick demo login is only available for built-in demo accounts in local mode.');
    }
    const user = this.db.users.find(
      u => u.id === userId && u.isDemo && verifyLegacyOrCurrentPin(u, '1234')
    );
    if (!user) return null;

    this._mutate(
      () => {
        this._claimMembershipsInMemory(user);
      },
      { syncCloud: false }
    );
    this._setSession(user.id);
    this._broadcast();
    this._emit();
    return user;
  }

  signOut() {
    this.currentUserId = null;
    safeStorageRemove(SESSION_KEY);
    this._broadcast();
    this._emit();
  }

  _setSession(userId) {
    this.currentUserId = userId;
    safeStorageSet(SESSION_KEY, userId);
  }

  /**
   * Link phone-matched members to `user`, picking canonical `primary` deterministically (`id` sort),
   * respecting per-group `customName` nicknames, and recording `memberIdRemap` when merging duplicates!
   */
  _claimMembershipsInMemory(user) {
    let dirty = false;
    for (const g of this.db.groups) {
      const matching = g.members
        .filter(m => m.userId === user.id || (m.phone && normalizePhone(m.phone) === user.phone))
        .sort((a, b) => a.id.localeCompare(b.id));
      if (!matching.length) continue;

      const primary = matching[0];
      const wasUnlinked = !primary.userId;
      const targetName = primary.customName && !wasUnlinked ? primary.name : user.name;

      if (
        primary.userId !== user.id ||
        primary.name !== targetName ||
        primary.phone !== user.phone ||
        primary.color !== user.color
      ) {
        const ts = monotonicISO(primary.updatedAt, user.updatedAt, g.updatedAt);
        primary.userId = user.id;
        primary.name = targetName;
        primary.phone = user.phone;
        primary.color = user.color;
        primary.updatedAt = ts;
        g.updatedAt = ts;
        dirty = true;
      }

      if (matching.length > 1) {
        const ts = monotonicISO(g.updatedAt);
        const dupIds = new Set(matching.filter(m => m.id !== primary.id).map(m => m.id));
        if (!g.memberIdRemap || typeof g.memberIdRemap !== 'object') g.memberIdRemap = {};
        if (!Array.isArray(g.deletedMemberIds)) g.deletedMemberIds = [];
        for (const did of dupIds) {
          g.memberIdRemap[did] = primary.id;
          if (!g.deletedMemberIds.includes(did)) g.deletedMemberIds.push(did);
        }
        this._remapMemberIdsInGroup(g, dupIds, primary.id, ts);
        g.members = g.members.filter(m => !dupIds.has(m.id));
        g.updatedAt = ts;
        dirty = true;
      }
    }
    return dirty;
  }

  _remapMemberIdsInGroup(group, oldIdsSet, targetId, ts) {
    for (const e of group.entries || []) {
      let touched = false;
      if (e.type === 'payment') {
        if (oldIdsSet.has(e.fromMemberId)) {
          e.fromMemberId = targetId;
          touched = true;
        }
        if (oldIdsSet.has(e.toMemberId)) {
          e.toMemberId = targetId;
          touched = true;
        }
        if (touched) e.updatedAt = monotonicISO(e.updatedAt, ts);
        continue;
      }
      if (oldIdsSet.has(e.paidBy)) {
        e.paidBy = targetId;
        touched = true;
      }
      if (Array.isArray(e.paidByList)) {
        const pMap = new Map();
        for (const p of e.paidByList) {
          if (oldIdsSet.has(p.memberId)) touched = true;
          const mid = oldIdsSet.has(p.memberId) ? targetId : p.memberId;
          pMap.set(mid, toDollars(toCents(pMap.get(mid) || 0) + toCents(p.amount)));
        }
        const pArr = [...pMap.entries()].map(([memberId, amount]) => ({ memberId, amount }));
        e.paidByList = pArr.length > 1 ? pArr : null;
        if (pArr.length === 1) e.paidBy = pArr[0].memberId;
      }
      if (Array.isArray(e.splits)) {
        const sMap = new Map();
        for (const s of e.splits) {
          if (oldIdsSet.has(s.memberId)) touched = true;
          const mid = oldIdsSet.has(s.memberId) ? targetId : s.memberId;
          const prev = sMap.get(mid);
          if (prev) {
            prev.share = toDollars(toCents(prev.share) + toCents(s.share));
            prev.weight =
              Math.round(((Number(prev.weight) || 1) + (Number(s.weight) || 1)) * 100) / 100;
          } else {
            sMap.set(mid, { ...s, memberId: mid });
          }
        }
        e.splits = [...sMap.values()];
      }
      if (touched) e.updatedAt = monotonicISO(e.updatedAt, ts);
    }
    for (const e of group.entries || []) {
      if (e.type === 'payment' && e.fromMemberId === e.toMemberId) {
        if (!Array.isArray(group.deletedEntryIds)) group.deletedEntryIds = [];
        if (!group.deletedEntryIds.includes(e.id)) group.deletedEntryIds.push(e.id);
      }
    }
    group.entries = (group.entries || []).filter(
      e => !(e.type === 'payment' && e.fromMemberId === e.toMemberId)
    );
  }

  // =========================================================================
  // Phone Number User Search (supports partial `+1 415` as well as full numbers)
  // =========================================================================

  searchByPhone(query) {
    const raw = String(query || '').trim();
    if (!raw) return [];
    const qNorm = normalizePhone(raw);
    const qDigits = normalizeUnicodeDigits(raw).replace(/\D/g, '');
    const qPlus1Stripped =
      raw.startsWith('+1') && qDigits.length > 1 ? qDigits.slice(1) : '';
    const qText = raw.toLowerCase();
    const me = this.getCurrentUser();

    return this.db.users.filter(u => {
      if (me && u.id === me.id) return false;
      if (qNorm.length >= 1 && u.phone.includes(qNorm)) return true;
      if (qDigits.length >= 1 && u.phone.includes(qDigits)) return true;
      if (qPlus1Stripped.length >= 1 && u.phone.includes(qPlus1Stripped)) return true;
      if (qText.length >= 2 && u.name.toLowerCase().includes(qText)) return true;
      return false;
    });
  }

  // =========================================================================
  // Groups, Categories & Members
  // =========================================================================

  getMyGroups() {
    const me = this.getCurrentUser();
    if (!me) return [];
    return this.db.groups.filter(g =>
      g.members.some(m => m.userId === me.id || (m.phone && normalizePhone(m.phone) === me.phone))
    );
  }

  getGroup(groupId) {
    return this.db.groups.find(g => g.id === groupId) || null;
  }

  getGroupCategories(groupId) {
    const group = this.getGroup(groupId);
    const custom = group && Array.isArray(group.customCategories) ? group.customCategories : [];
    return [...DEFAULT_CATEGORIES, ...custom];
  }

  addCustomCategory(groupId, { name, icon = '🏷️' }) {
    const { group } = this._requireGroupAccess(groupId);
    const cleanName = String(name || '').trim().slice(0, 40);
    if (!cleanName) throw new Error('Enter a category name.');
    const all = this.getGroupCategories(groupId);
    const existing = all.find(c => c.name.toLowerCase() === cleanName.toLowerCase());
    if (existing) return existing;

    return this._mutate(() => {
      if (!Array.isArray(group.customCategories)) group.customCategories = [];
      const cat = {
        id: uid('cat'),
        name: cleanName,
        icon: String(icon || '🏷️').trim().slice(0, 8) || '🏷️',
        color: pickColor(cleanName)
      };
      group.customCategories.push(cat);
      group.updatedAt = monotonicISO(group.updatedAt);
      return cat;
    });
  }

  renameGroup(groupId, newName) {
    const { group } = this._requireGroupAccess(groupId);
    const cleanName = String(newName || '').trim().slice(0, 80);
    if (!cleanName) throw new Error('Enter a group name.');
    return this._mutate(() => {
      const ts = monotonicISO(group.nameUpdatedAt, group.updatedAt);
      group.name = cleanName;
      group.nameUpdatedAt = ts;
      group.updatedAt = ts;
      return group;
    });
  }

  _resolveCandidateMember(item) {
    const rawPhone = String(item?.phone || '').trim();
    const digits = rawPhone ? normalizePhone(rawPhone) : '';
    if (rawPhone && (digits.length < 7 || digits.length > 15)) {
      throw new Error('Phone number must be 7 to 15 digits (or leave phone blank).');
    }

    const matchedUser =
      (item?.userId && this.db.users.find(u => u.id === item.userId)) ||
      (digits && this.db.users.find(u => u.phone === digits)) ||
      null;

    const finalName = matchedUser
      ? matchedUser.name
      : String(item?.name || '').trim().slice(0, 60);
    const finalPhone = matchedUser ? matchedUser.phone : digits;

    if (!finalName) return null;
    return {
      userId: matchedUser ? matchedUser.id : null,
      name: finalName,
      customName: false,
      phone: finalPhone,
      color: matchedUser ? matchedUser.color : safeHexColor(item?.color, finalName + finalPhone)
    };
  }

  createGroup({ name, initialMembers = [] }) {
    const me = this.getCurrentUser();
    if (!me) throw new Error('Please sign in first.');
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) throw new Error('Enter a group name.');

    return this._mutate(() => {
      const now = monotonicISO(this.db.updatedAt);
      const code = generateUniqueCode(cleanName, this.db.groups);
      const members = [
        {
          id: uid('m'),
          userId: me.id,
          name: me.name,
          customName: false,
          phone: me.phone,
          color: me.color,
          retroEqualAt: '',
          updatedAt: now
        }
      ];

      for (const item of Array.isArray(initialMembers) ? initialMembers : []) {
        const resolved = this._resolveCandidateMember(item);
        if (!resolved) continue;
        const exists = members.some(
          m =>
            (resolved.userId && m.userId === resolved.userId) ||
            (resolved.phone && m.phone && normalizePhone(m.phone) === resolved.phone) ||
            m.name.toLowerCase() === resolved.name.toLowerCase()
        );
        if (exists) continue;
        members.push({ id: uid('m'), ...resolved, retroEqualAt: '', updatedAt: now });
      }

      members.sort((a, b) => a.id.localeCompare(b.id));

      const group = {
        id: uid('g'),
        name: cleanName,
        nameUpdatedAt: now,
        code,
        createdBy: me.id,
        createdAt: now,
        updatedAt: now,
        isSeed: false,
        memberIdRemap: {},
        deletedEntryIds: [],
        deletedMemberIds: [],
        customCategories: [],
        members,
        entries: []
      };
      this.db.groups.unshift(group);
      return group;
    });
  }

  joinGroupByCode(rawCode) {
    const me = this.getCurrentUser();
    if (!me) throw new Error('Please sign in first.');
    const clean = String(rawCode || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (clean.length < 6) {
      throw new Error('Enter a valid group code (e.g. VEG-4829).');
    }

    return this._mutate(() => {
      const group = this.db.groups.find(
        g => String(g?.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '') === clean
      );
      if (!group) throw new Error('No group found with that code.');

      const now = monotonicISO(group.updatedAt);
      const existing = group.members.find(
        m => m.userId === me.id || (m.phone && normalizePhone(m.phone) === me.phone)
      );
      if (existing) {
        existing.userId = me.id;
        if (!existing.customName) existing.name = me.name;
        existing.phone = me.phone;
        existing.color = me.color;
        existing.updatedAt = monotonicISO(existing.updatedAt, now);
      } else {
        group.members.push({
          id: uid('m'),
          userId: me.id,
          name: me.name,
          customName: false,
          phone: me.phone,
          color: me.color,
          retroEqualAt: '',
          updatedAt: now
        });
        group.members.sort((a, b) => a.id.localeCompare(b.id));
      }
      group.updatedAt = now;
      return group;
    });
  }

  addMember(groupId, { userId = null, name, phone = '', includeInExistingEqual = false }) {
    const { group } = this._requireGroupAccess(groupId);
    const resolved = this._resolveCandidateMember({ userId, name, phone });
    if (!resolved) throw new Error('Enter a name.');

    return this._mutate(() => {
      const now = monotonicISO(group.updatedAt);
      const priorMemberIds = group.members.map(m => m.id);
      let targetMember = null;

      const unlinkedSameName = group.members.find(
        m => !m.userId && !m.phone && m.name.toLowerCase() === resolved.name.toLowerCase()
      );
      if (unlinkedSameName && (resolved.phone || resolved.userId)) {
        const otherDup = group.members.find(
          m =>
            m.id !== unlinkedSameName.id &&
            ((resolved.userId && m.userId === resolved.userId) ||
              (resolved.phone && m.phone && normalizePhone(m.phone) === resolved.phone))
        );
        if (otherDup) throw new Error(`${otherDup.name} is already in this group.`);
        unlinkedSameName.userId = resolved.userId;
        unlinkedSameName.name = resolved.name;
        unlinkedSameName.phone = resolved.phone;
        unlinkedSameName.color = resolved.color;
        if (includeInExistingEqual) unlinkedSameName.retroEqualAt = now;
        unlinkedSameName.updatedAt = monotonicISO(unlinkedSameName.updatedAt, now);
        targetMember = unlinkedSameName;
      } else {
        const dup = group.members.find(
          m =>
            (resolved.userId && m.userId === resolved.userId) ||
            (resolved.phone && m.phone && normalizePhone(m.phone) === resolved.phone) ||
            m.name.toLowerCase() === resolved.name.toLowerCase()
        );
        if (dup) throw new Error(`${dup.name} is already in this group.`);

        targetMember = {
          id: uid('m'),
          ...resolved,
          retroEqualAt: includeInExistingEqual ? now : '',
          updatedAt: now
        };
        group.members.push(targetMember);
        group.members.sort((a, b) => a.id.localeCompare(b.id));
      }

      // Only expand existing group-wide equal splits (preserving private 2-person subset splits!), rotating pennies fairly
      if (includeInExistingEqual && priorMemberIds.length > 0) {
        let expIdx = 0;
        for (const e of group.entries || []) {
          if (e.type !== 'expense' || e.splitMode !== 'equal') continue;
          const cents = parseCentsStrict(e.amount);
          if (!Number.isSafeInteger(cents) || cents <= 0) continue;
          const prevIds = (e.splits || []).map(s => s.memberId);
          const wasGroupWide = priorMemberIds.every(pid => prevIds.includes(pid));
          if (wasGroupWide && !prevIds.includes(targetMember.id)) {
            const orderedIds = group.members
              .map(m => m.id)
              .filter(id => prevIds.includes(id) || id === targetMember.id);
            e.splits = allocateByWeights(
              cents,
              orderedIds.map(mid => ({ memberId: mid, weight: 1 })),
              expIdx
            );
          }
          expIdx++;
        }
      }

      group.updatedAt = now;
      return targetMember;
    });
  }

  renameMember(groupId, memberId, newName) {
    const { group } = this._requireGroupAccess(groupId);
    const member = group.members.find(m => m.id === memberId);
    if (!member) throw new Error('Member not found.');
    const cleanName = String(newName || '').trim().slice(0, 60);
    if (!cleanName) throw new Error('Enter a valid name.');
    const dup = group.members.find(
      m => m.id !== memberId && m.name.toLowerCase() === cleanName.toLowerCase()
    );
    if (dup) throw new Error(`Someone named "${dup.name}" is already in this group.`);

    return this._mutate(() => {
      const ts = monotonicISO(member.updatedAt, group.updatedAt);
      member.name = cleanName;
      member.customName = true;
      member.updatedAt = ts;
      group.updatedAt = ts;

      // Update own user display name only if it won't cause duplicate names in any other group
      if (member.userId && member.userId === this.currentUserId) {
        const me = this.getCurrentUser();
        const collidesElsewhere = this.db.groups.some(
          g =>
            g.id !== group.id &&
            g.members.some(m => m.userId === me?.id) &&
            g.members.some(
              m => m.userId !== me?.id && m.name.toLowerCase() === cleanName.toLowerCase()
            )
        );
        if (me && !collidesElsewhere) {
          me.name = cleanName;
          me.updatedAt = ts;
          member.customName = false;
        }
      }
      return member;
    });
  }

  canRemoveMember(group, memberId) {
    if (!group || !Array.isArray(group.members) || group.members.length <= 1) return false;
    return !(group.entries || []).some(e =>
      e.type === 'payment'
        ? e.fromMemberId === memberId || e.toMemberId === memberId
        : e.paidBy === memberId ||
          (Array.isArray(e.paidByList) && e.paidByList.some(p => p.memberId === memberId)) ||
          (e.splits || []).some(s => s.memberId === memberId)
    );
  }

  removeMember(groupId, memberId) {
    const { group } = this._requireGroupAccess(groupId);
    if (group.members.length <= 1) {
      throw new Error('Cannot remove the last person — delete the group instead.');
    }
    if (!this.canRemoveMember(group, memberId)) {
      throw new Error('Cannot remove someone who is part of existing expenses or payments.');
    }
    this._mutate(() => {
      if (!Array.isArray(group.deletedMemberIds)) group.deletedMemberIds = [];
      if (!group.deletedMemberIds.includes(memberId)) {
        group.deletedMemberIds.push(memberId);
      }
      group.members = group.members.filter(m => m.id !== memberId);
      group.updatedAt = monotonicISO(group.updatedAt);
    });
  }

  leaveGroup(groupId) {
    const { me, group } = this._requireGroupAccess(groupId);
    const myMem = group.members.find(
      m => m.userId === me.id || (m.phone && normalizePhone(m.phone) === me.phone)
    );
    if (!myMem) return;
    if (group.members.length <= 1) {
      this.deleteGroup(groupId);
      return;
    }
    if (!this.canRemoveMember(group, myMem.id)) {
      throw new Error(
        'You have logged expenses or payments in this group. Settle up or delete the group instead.'
      );
    }
    this.removeMember(groupId, myMem.id);
  }

  deleteGroup(groupId) {
    this._requireGroupAccess(groupId);
    this._mutate(() => {
      if (!Array.isArray(this.db.deletedGroupIds)) this.db.deletedGroupIds = [];
      if (!this.db.deletedGroupIds.includes(groupId)) {
        this.db.deletedGroupIds.push(groupId);
      }
      this.db.groups = this.db.groups.filter(g => g.id !== groupId);
    });
  }

  // =========================================================================
  // Expenses & Settlements (Strictly Validated + HLC Timestamps)
  // =========================================================================

  saveExpense(groupId, payload, editId = null) {
    const { me, group } = this._requireGroupAccess(groupId);
    if (!payload || typeof payload !== 'object') throw new Error('Invalid expense data.');

    const cleanCat = String(payload.categoryId || 'general').slice(0, 48);
    const cats = this.getGroupCategories(groupId);
    const catName = cats.find(c => c.id === cleanCat)?.name || 'Expense';
    // If title is left blank, auto-default to Category name
    const cleanTitle = String(payload.title || '').trim().slice(0, 120) || catName;

    const amountCents = toCents(payload.amount, { allowZero: false, allowNegative: false });
    const memberIds = new Set(group.members.map(m => m.id));

    let cleanPaidByList = null;
    let cleanPaidBy = String(payload.paidBy || '');

    if (Array.isArray(payload.paidByList) && payload.paidByList.length > 0) {
      const mergedPayers = new Map();
      for (const p of payload.paidByList) {
        if (!p || !memberIds.has(p.memberId)) {
          throw new Error('Selected payer is no longer in this group.');
        }
        const pc = toCents(p.amount, { allowZero: true, allowNegative: false });
        if (pc > 0) {
          mergedPayers.set(p.memberId, (mergedPayers.get(p.memberId) || 0) + pc);
        }
      }
      const sumPaid = [...mergedPayers.values()].reduce((s, c) => s + c, 0);
      if (sumPaid !== amountCents) {
        throw new Error(
          `Multi-payer amounts (${formatUSD(toDollars(sumPaid))}) must equal ${formatUSD(
            toDollars(amountCents)
          )}.`
        );
      }
      const list = [...mergedPayers.entries()].map(([memberId, cents]) => ({
        memberId,
        amount: toDollars(cents)
      }));
      cleanPaidBy = list[0].memberId;
      cleanPaidByList = list.length > 1 ? list : null;
    } else {
      if (!memberIds.has(cleanPaidBy)) {
        throw new Error('Select a valid group member who paid.');
      }
    }

    if (!Array.isArray(payload.splits) || !payload.splits.length) {
      throw new Error('Select at least one person to split between.');
    }

    const mergedSplits = new Map();
    for (const s of payload.splits) {
      if (!s || !memberIds.has(s.memberId)) {
        throw new Error('Split includes a person who is no longer in this group.');
      }
      const sc = toCents(s.share, { allowZero: true, allowNegative: false });
      const w =
        Number.isFinite(Number(s.weight)) && Number(s.weight) > 0
          ? Math.round(Number(s.weight) * 100) / 100
          : 1;
      const prev = mergedSplits.get(s.memberId);
      if (prev) {
        prev.cents += sc;
        prev.weight = Math.round((prev.weight + w) * 100) / 100;
      } else {
        mergedSplits.set(s.memberId, { cents: sc, weight: w });
      }
    }

    const splitSum = [...mergedSplits.values()].reduce((s, x) => s + x.cents, 0);
    if (splitSum !== amountCents) {
      throw new Error('Split shares must add up to the exact expense total.');
    }

    const cleanSplits = [...mergedSplits.entries()].map(([memberId, v]) => ({
      memberId,
      share: toDollars(v.cents),
      weight: v.weight
    }));

    const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.date || ''))
      ? String(payload.date)
      : localISODate();
    const cleanMode = ['equal', 'shares', 'exact', 'percent'].includes(payload.splitMode)
      ? payload.splitMode
      : 'equal';
    const cleanNotes = String(payload.notes || '').trim().slice(0, 200);

    return this._mutate(() => {
      if (editId) {
        const idx = group.entries.findIndex(e => e.id === editId && e.type === 'expense');
        if (idx === -1) throw new Error('Expense not found.');
        const prev = group.entries[idx];
        const ts = monotonicISO(prev.updatedAt, group.updatedAt);
        group.entries[idx] = {
          ...prev,
          title: cleanTitle,
          categoryId: cleanCat,
          amount: toDollars(amountCents),
          paidBy: cleanPaidBy,
          paidByList: cleanPaidByList,
          splitMode: cleanMode,
          splits: cleanSplits,
          date: cleanDate,
          notes: cleanNotes,
          updatedBy: me.name,
          id: editId,
          type: 'expense',
          updatedAt: ts
        };
        group.updatedAt = ts;
        return group.entries[idx];
      }

      const ts = monotonicISO(group.updatedAt);
      const entry = {
        id: uid('e'),
        type: 'expense',
        title: cleanTitle,
        categoryId: cleanCat,
        amount: toDollars(amountCents),
        paidBy: cleanPaidBy,
        paidByList: cleanPaidByList,
        splitMode: cleanMode,
        splits: cleanSplits,
        date: cleanDate,
        notes: cleanNotes,
        createdBy: me.name,
        updatedBy: '',
        createdAt: ts,
        updatedAt: ts
      };
      group.entries.unshift(entry);
      group.updatedAt = ts;
      return entry;
    });
  }

  savePayment(groupId, { fromMemberId, toMemberId, amount, date, notes = '' }, editId = null) {
    const { me, group } = this._requireGroupAccess(groupId);
    const amountCents = toCents(amount, { allowZero: false, allowNegative: false });

    // Allow settling with active group members OR any Former Member referenced in historical entries!
    const validIds = new Set(group.members.map(m => m.id));
    for (const refId of collectReferencedMemberIds(group.entries)) {
      validIds.add(refId);
    }

    if (!fromMemberId || !toMemberId || fromMemberId === toMemberId) {
      throw new Error('Choose two different people.');
    }
    if (!validIds.has(fromMemberId) || !validIds.has(toMemberId)) {
      throw new Error('Selected member is no longer in this group.');
    }

    const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))
      ? String(date)
      : localISODate();
    const cleanNotes = String(notes || '').trim().slice(0, 200);

    return this._mutate(() => {
      if (editId) {
        const idx = group.entries.findIndex(e => e.id === editId && e.type === 'payment');
        if (idx === -1) throw new Error('Payment not found.');
        const prev = group.entries[idx];
        const ts = monotonicISO(prev.updatedAt, group.updatedAt);
        group.entries[idx] = {
          ...prev,
          type: 'payment',
          title: 'Payment',
          fromMemberId,
          toMemberId,
          amount: toDollars(amountCents),
          date: cleanDate,
          notes: cleanNotes,
          id: editId,
          updatedAt: ts
        };
        group.updatedAt = ts;
        return group.entries[idx];
      }

      const ts = monotonicISO(group.updatedAt);
      const entry = {
        id: uid('p'),
        type: 'payment',
        title: 'Payment',
        fromMemberId,
        toMemberId,
        amount: toDollars(amountCents),
        date: cleanDate,
        notes: cleanNotes,
        createdBy: me.name,
        createdAt: ts,
        updatedAt: ts
      };
      group.entries.unshift(entry);
      group.updatedAt = ts;
      return entry;
    });
  }

  deleteEntry(groupId, entryId) {
    const { group } = this._requireGroupAccess(groupId);
    const ts = monotonicISO(group.updatedAt);
    this._mutate(() => {
      if (!Array.isArray(group.deletedEntryIds)) group.deletedEntryIds = [];
      if (!group.deletedEntryIds.includes(entryId)) {
        group.deletedEntryIds.push(entryId);
      }
      group.entries = group.entries.filter(e => e.id !== entryId);
      group.updatedAt = ts;
    });
  }

  resetDemo() {
    this._mutate(
      () => {
        this.db = seedData();
        if (this.currentUserId && !this.db.users.some(u => u.id === this.currentUserId)) {
          this.currentUserId = null;
          safeStorageRemove(SESSION_KEY);
        }
      },
      { syncCloud: false }
    );
  }
}

export const store = new Store();
