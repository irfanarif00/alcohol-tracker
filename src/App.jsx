import { useState, useEffect, useRef } from 'react';
import { subHours, subMinutes, addMinutes, format, isToday, isThisYear } from 'date-fns';
import { Download, Upload, Settings, X, CheckCircle2, Clock, AlertTriangle, Sun, Moon, RotateCcw, Trash2, HelpCircle, Eye, EyeOff, Cloud, CloudOff, RefreshCw, Check, Copy, Pencil, Minus, Plus } from 'lucide-react';
import { ResponsiveContainer, BarChart, Bar, XAxis, LabelList } from 'recharts';
import { createClient } from '@supabase/supabase-js';

// Utility functions for localStorage
const getStoredUsers = () => {
  const users = localStorage.getItem('alcoholTracker');
  return users ? JSON.parse(users) : {};
};

const getStoredWaitingTime = () => {
  const time = localStorage.getItem('waitingTime');
  return time ? parseInt(time, 10) : 60; // Default 60 minutes
};

const saveUsers = (users) => {
  localStorage.setItem('alcoholTracker', JSON.stringify(users));
};

const saveWaitingTime = (minutes) => {
  localStorage.setItem('waitingTime', minutes.toString());
};

// Percentage thresholds (of the wait still remaining), persisted in localStorage
const getStoredPct = (key, fallback) => {
  const v = localStorage.getItem(key);
  const n = v != null ? parseInt(v, 10) : NaN;
  return Number.isFinite(n) ? n : fallback;
};

const getInitialTheme = () => {
  try {
    const stored = localStorage.getItem('theme');
    if (stored === 'light' || stored === 'dark') return stored;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch (e) { /* ignore */ }
  return 'light';
};

// Normalize a user ID so entry/search is case-insensitive
const normalizeId = (id) => id.trim().toLowerCase();

// Preset amount (ml) shortcuts for quick entry
const AMOUNT_PRESETS = [0.25, 0.5, 0.75, 0.8, 0.9, 1, 1.2, 1.5];

// Default settings values (used by "Reset to defaults")
const DEFAULT_WAITING_MINUTES = 60;
const DEFAULT_ALMOST_READY_PCT = 11;
const DEFAULT_CONFIRM_PCT = 89;

// Amount logged by the one-tap buttons until changed at the top of the page
const DEFAULT_DRINK_AMOUNT = 1;

const getStoredDefaultDrink = () => {
  const n = parseFloat(localStorage.getItem('defaultDrink'));
  return n > 0 ? n : DEFAULT_DRINK_AMOUNT;
};

// Guest names: an alliterative "adjective animal" pair (e.g. "happy hippo").
// Words are short, concrete, easy to spell and say, and kind to the person named.
const GUEST_NAME_WORDS = {
  b: [['bold', 'brave', 'bright', 'bouncy'], ['bear', 'beaver', 'bison', 'bunny']],
  c: [['calm', 'clever', 'cosy', 'cheery'], ['cat', 'camel', 'crab', 'koala']],
  d: [['daring', 'dapper', 'dandy'], ['dolphin', 'duck', 'deer', 'dingo']],
  f: [['funny', 'fancy', 'friendly', 'fuzzy'], ['fox', 'frog', 'falcon', 'ferret']],
  g: [['gentle', 'glad', 'golden', 'groovy'], ['goose', 'gecko', 'goat', 'gorilla']],
  h: [['happy', 'handy', 'honest', 'humble'], ['hippo', 'hedgehog', 'horse', 'hawk']],
  j: [['jolly', 'jazzy', 'jaunty'], ['jaguar', 'jellyfish', 'giraffe']],
  l: [['lucky', 'lively', 'loyal'], ['lion', 'llama', 'lemur', 'lobster']],
  m: [['merry', 'mighty', 'mellow'], ['monkey', 'moose', 'meerkat', 'mole']],
  p: [['proud', 'polite', 'perky', 'plucky'], ['panda', 'penguin', 'parrot', 'puffin']],
  r: [['rapid', 'rosy', 'ready'], ['rabbit', 'raccoon', 'robin', 'raven']],
  s: [['sunny', 'snappy', 'silver', 'super'], ['seal', 'swan', 'sloth', 'squid']],
  t: [['tidy', 'trusty', 'tiny'], ['tiger', 'turtle', 'toucan', 'turkey']],
  w: [['witty', 'warm', 'wise'], ['wolf', 'walrus', 'whale', 'wombat']],
};

const pickRandom = (list) => list[Math.floor(Math.random() * list.length)];

// Pick a name not already taken, preferring an animal nobody else has so that
// guests stay easy to tell apart.
const generateGuestName = (takenIds) => {
  const taken = new Set(takenIds);
  const usedAnimals = new Set(takenIds.map((id) => id.split(' ')[1]));
  const free = Object.values(GUEST_NAME_WORDS)
    .flatMap(([adjectives, animals]) =>
      adjectives.flatMap((adjective) => animals.map((animal) => ({ name: `${adjective} ${animal}`, animal }))))
    .filter(({ name }) => !taken.has(name));
  const fresh = free.filter(({ animal }) => !usedAnimals.has(animal));
  if (free.length > 0) return pickRandom(fresh.length > 0 ? fresh : free).name;
  // Every combination is taken: number a repeat
  let n = 2;
  while (taken.has(`happy hippo ${n}`)) n += 1;
  return `happy hippo ${n}`;
};

const calculateRecentConsumption = (records, hoursAgo) => {
  const now = new Date();
  const cutoffTime = subHours(now, hoursAgo);
  return records
    .filter(record => new Date(record.timestamp) > cutoffTime)
    .reduce((sum, record) => sum + record.amount, 0);
};

// Build the "last 6 hours" chart data as rolling windows ending at now
const CHART_BUCKET_MINUTES = 30;
const CHART_BUCKETS = 12; // 12 x 30 min = 6 hours

const buildRecentChartData = (records) => {
  const now = new Date();
  const buckets = [];
  for (let i = CHART_BUCKETS - 1; i >= 0; i--) {
    const end = subMinutes(now, i * CHART_BUCKET_MINUTES);
    const start = subMinutes(end, CHART_BUCKET_MINUTES);
    buckets.push({ start, end, total: 0 });
  }
  records.forEach((r) => {
    const t = new Date(r.timestamp);
    for (const b of buckets) {
      if (t > b.start && t <= b.end) {
        b.total += r.amount;
        break;
      }
    }
  });
  return buckets.map((b) => ({ time: format(b.end, 'h:mm'), ml: Math.round(b.total * 100) / 100 }));
};

const getWaitingTime = (lastConsumptionTime, waitingMinutes) => {
  const now = new Date();
  const waitTimeAfterLast = addMinutes(new Date(lastConsumptionTime), waitingMinutes);
  // Round up so the wait never ends early
  return Math.max(0, Math.ceil((waitTimeAfterLast - now) / 60000));
};

// Exact elapsed time, e.g. "56 min" or "3 h 20 min"
const formatElapsed = (timestamp) => {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(timestamp)) / 60000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'}`;
};

const formatRecordTime = (timestamp) => {
  const d = new Date(timestamp);
  if (isToday(d)) return `Today, ${format(d, 'h:mm a')}`;
  return format(d, isThisYear(d) ? 'MMM d, h:mm a' : 'MMM d, yyyy, h:mm a');
};

// Build the export payload: the full dataset (all users + records) as JSON.
// Lossless and import-ready — restores the exact dataset on another device.
const buildDataExport = () => JSON.stringify({
  app: 'alcohol-tracker',
  type: 'dataset',
  version: 1,
  exportedAt: new Date().toISOString(),
  users: getStoredUsers(),
});

const triggerDownload = (content, filename, mime) => {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

// Base64-encode a byte buffer (chunked to stay within call-stack limits)
const toBase64 = (buffer) => {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};

const PBKDF2_ITERATIONS = 250000;

// Encrypt text with a passphrase: PBKDF2-SHA256 -> AES-256-GCM
const encryptText = async (plaintext, passphrase) => {
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
  );
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plaintext));
  return {
    format: 'alcohol-tracker-encrypted',
    version: 1,
    algorithm: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(ciphertext),
  };
};

// Encrypt the full dataset and download it as an encrypted .json envelope
const downloadEncryptedData = async (passphrase) => {
  const data = buildDataExport();
  const payload = await encryptText(data, passphrase);
  const filename = `alcohol_tracker_backup_${format(new Date(), 'yyyy-MM-dd')}.json`;
  triggerDownload(JSON.stringify(payload, null, 2), filename, 'application/json');
};

const fromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// Decrypt an encrypted-export payload back to plaintext (throws on wrong passphrase)
const decryptText = async (payload, passphrase) => {
  const enc = new TextEncoder();
  const salt = fromBase64(payload.salt);
  const iv = fromBase64(payload.iv);
  const ciphertext = fromBase64(payload.ciphertext);
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
  );
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: payload.iterations, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  return new TextDecoder().decode(plaintext);
};

// Merge imported users into existing ones: normalize IDs to lowercase, merge
// records, drop exact duplicates (same timestamp+amount), and sort chronologically
const normalizeAndMerge = (existingUsers, importedUsers) => {
  const result = {};
  const add = (id, recs) => {
    const key = normalizeId(id);
    result[key] = [...(result[key] || []), ...(Array.isArray(recs) ? recs : [])];
  };
  Object.entries(existingUsers).forEach(([id, recs]) => add(id, recs));
  Object.entries(importedUsers).forEach(([id, recs]) => add(id, recs));
  Object.keys(result).forEach((key) => {
    const seen = new Set();
    result[key] = result[key]
      .filter((r) => {
        const sig = `${r.timestamp}|${r.amount}`;
        if (seen.has(sig)) return false;
        seen.add(sig);
        return true;
      })
      .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  });
  return result;
};

// Node.js snippet shown in the help popup for decrypting an export
const DECRYPT_SNIPPET = `const fs = require('fs');
const crypto = require('crypto');

const pass = 'YOUR_PASSPHRASE';
const f = JSON.parse(fs.readFileSync('backup.json', 'utf8'));
const salt = Buffer.from(f.salt, 'base64');
const iv = Buffer.from(f.iv, 'base64');
const blob = Buffer.from(f.ciphertext, 'base64');
const data = blob.subarray(0, blob.length - 16);   // ciphertext
const tag = blob.subarray(blob.length - 16);        // GCM auth tag
const key = crypto.pbkdf2Sync(pass, salt, f.iterations, 32, 'sha256');
const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
d.setAuthTag(tag);
const json = Buffer.concat([d.update(data), d.final()]).toString('utf8');
fs.writeFileSync('decrypted.json', json);
console.log('Wrote decrypted.json');`;

// Shared style tokens
const card = 'rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-gray-700/70 dark:bg-gray-800/60';
// Popups need a solid background; the regular dark card is see-through
const modalCard = 'rounded-2xl border border-gray-200 bg-white shadow-xl dark:border-gray-700 dark:bg-gray-800';
const primaryBtn =
  'inline-flex items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 py-3 font-medium text-white transition-colors hover:bg-teal-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-100 dark:bg-teal-600 dark:hover:bg-teal-500 dark:focus-visible:ring-offset-gray-950';
const inputCls =
  'w-full min-w-0 rounded-xl border border-gray-300 bg-white px-4 py-3 text-base text-gray-900 placeholder-gray-400 transition focus:border-teal-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600/50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:placeholder-gray-500';

// Number setting that can be cleared and retyped; saves on blur or Enter
function NumberSetting({ value, min, max, onSave, label }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const save = () => {
    const n = parseInt(draft, 10);
    const valid = Number.isFinite(n) && n >= min && (max === undefined || n <= max);
    setDraft(String(valid ? n : value));
    if (valid && n !== value) onSave(n);
  };
  return (
    <input
      type="number"
      inputMode="numeric"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      min={min}
      max={max}
      aria-label={label}
      className={`${inputCls.replace('w-full', 'w-24 shrink-0')} tabular-nums`}
    />
  );
}

// Default drink amount: type any value, or step through the presets. Valid input
// applies straight away so a one-tap button never uses a stale amount.
function DefaultDrinkControl({ value, onChange }) {
  const [draft, setDraft] = useState(null); // text being typed, or null when not editing
  const step = (n) => { setDraft(null); onChange(n); };
  const lower = AMOUNT_PRESETS.filter((n) => n < value).pop();
  const higher = AMOUNT_PRESETS.find((n) => n > value);
  const stepBtn = 'flex w-11 shrink-0 items-center justify-center text-gray-600 transition-colors hover:bg-gray-100 disabled:opacity-30 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600 dark:text-gray-300 dark:hover:bg-gray-700';
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <label htmlFor="default-drink" className="text-sm font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
        Default drink
      </label>
      <div className="flex h-11 overflow-hidden rounded-xl border border-gray-300 bg-white dark:border-gray-600 dark:bg-gray-900">
        <button type="button" disabled={!lower} onClick={() => step(lower)} aria-label="Smaller default drink" className={stepBtn}>
          <Minus size={16} aria-hidden="true" />
        </button>
        <input
          id="default-drink"
          type="number"
          inputMode="decimal"
          min="0.01"
          step="0.01"
          value={draft ?? String(value)}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            setDraft(e.target.value);
            const n = Math.round(parseFloat(e.target.value) * 100) / 100;
            if (n > 0) onChange(n);
          }}
          onBlur={() => setDraft(null)}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          className="no-spinner w-16 border-x border-gray-200 bg-transparent text-center text-base tabular-nums text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-600 dark:border-gray-700 dark:text-gray-100"
        />
        <button type="button" disabled={!higher} onClick={() => step(higher)} aria-label="Larger default drink" className={stepBtn}>
          <Plus size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

// Supabase multi-device Cloud Sync helpers
const SUPABASE_CONFIG_KEY = 'supabaseConfig';
const SUPABASE_RESET_MAP_KEY = 'supabaseLastResetAt';

const SUPABASE_SETUP_SQL = `-- Alcohol Tracker Supabase schema (multi-device sync)
-- Run this in your Supabase project's SQL Editor.

create table if not exists public.alcohol_tracker_rooms (
  room_id text primary key,
  waiting_minutes integer not null default 60 check (waiting_minutes > 0),
  almost_ready_pct integer not null default 11 check (almost_ready_pct >= 0 and almost_ready_pct <= 100),
  confirm_pct integer not null default 89 check (confirm_pct >= 0 and confirm_pct <= 100),
  reset_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.alcohol_tracker_records (
  id text primary key,
  room_id text not null,
  user_id text not null,
  amount numeric(10, 2) not null check (amount >= 0),
  recorded_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_alcohol_tracker_records_room_recorded
  on public.alcohol_tracker_records (room_id, recorded_at asc);

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete
  on public.alcohol_tracker_rooms, public.alcohol_tracker_records
  to anon, authenticated;

alter table public.alcohol_tracker_rooms enable row level security;
alter table public.alcohol_tracker_records enable row level security;

drop policy if exists "room_select" on public.alcohol_tracker_rooms;
create policy "room_select" on public.alcohol_tracker_rooms
  for select to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "room_insert" on public.alcohol_tracker_rooms;
create policy "room_insert" on public.alcohol_tracker_rooms
  for insert to anon, authenticated
  with check (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "room_update" on public.alcohol_tracker_rooms;
create policy "room_update" on public.alcohol_tracker_rooms
  for update to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  )
  with check (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "room_delete" on public.alcohol_tracker_rooms;
create policy "room_delete" on public.alcohol_tracker_rooms
  for delete to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "records_select" on public.alcohol_tracker_records;
create policy "records_select" on public.alcohol_tracker_records
  for select to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "records_insert" on public.alcohol_tracker_records;
create policy "records_insert" on public.alcohol_tracker_records
  for insert to anon, authenticated
  with check (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "records_update" on public.alcohol_tracker_records;
create policy "records_update" on public.alcohol_tracker_records
  for update to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  )
  with check (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

drop policy if exists "records_delete" on public.alcohol_tracker_records;
create policy "records_delete" on public.alcohol_tracker_records
  for delete to anon, authenticated
  using (
    room_id = (select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-room-id', ''))
  );

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'alcohol_tracker_rooms'
    ) then
      alter publication supabase_realtime add table public.alcohol_tracker_rooms;
    end if;

    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'alcohol_tracker_records'
    ) then
      alter publication supabase_realtime add table public.alcohol_tracker_records;
    end if;
  end if;
end
$$;`;

const getStoredSupabaseConfig = () => {
  const defaults = {
    enabled: false,
    url: import.meta.env.VITE_SUPABASE_URL || '',
    anonKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '',
    roomCode: '',
    passphrase: '',
  };
  try {
    const raw = localStorage.getItem(SUPABASE_CONFIG_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return {
      enabled: Boolean(parsed.enabled),
      url: typeof parsed.url === 'string' ? parsed.url : defaults.url,
      anonKey: typeof parsed.anonKey === 'string' ? parsed.anonKey : defaults.anonKey,
      roomCode: typeof parsed.roomCode === 'string' ? parsed.roomCode : '',
      passphrase: typeof parsed.passphrase === 'string' ? parsed.passphrase : '',
    };
  } catch {
    return defaults;
  }
};

const saveSupabaseConfig = (cfg) => {
  try {
    localStorage.setItem(SUPABASE_CONFIG_KEY, JSON.stringify(cfg));
  } catch { /* ignore */ }
};

const getLastResetAtForRoom = (roomId) => {
  try {
    const raw = localStorage.getItem(SUPABASE_RESET_MAP_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw);
    return map && typeof map[roomId] === 'string' ? map[roomId] : null;
  } catch {
    return null;
  }
};

const saveLastResetAtForRoom = (roomId, isoTimestamp) => {
  try {
    const raw = localStorage.getItem(SUPABASE_RESET_MAP_KEY);
    const map = raw ? JSON.parse(raw) : {};
    map[roomId] = isoTimestamp;
    localStorage.setItem(SUPABASE_RESET_MAP_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
};

// Per-user deletion/rename markers, so Cloud Sync doesn't bring old names back.
// Stored locally as { [roomId]: { [userId]: { at, pending, to? } } } and in the
// cloud as a zero-amount row in the records table with a marker id. `to` is set
// when the user was renamed rather than deleted.
const DELETED_USERS_KEY = 'deletedUsers';
const DELETION_ID_TAG = ':deleted:';
const RENAME_ID_TAG = ':renamed-to:';

const isDeletionRow = (row) => String(row?.id || '').includes(DELETION_ID_TAG);

const getDeletions = () => {
  try {
    return JSON.parse(localStorage.getItem(DELETED_USERS_KEY)) || {};
  } catch {
    return {};
  }
};

const saveDeletion = (roomId, userId, at, pending, to) => {
  const all = getDeletions();
  all[roomId] = { ...all[roomId], [userId]: { at, pending, to } };
  localStorage.setItem(DELETED_USERS_KEY, JSON.stringify(all));
};

// Take a user's records up to the given time out of their name: moved to `to`
// when renaming, otherwise removed. Anything newer is kept.
const removeUserUpTo = (users, userId, atIso, to) => {
  const { [userId]: records, ...rest } = users;
  if (!records) return users;
  const isOld = (r) => new Date(r.timestamp) <= new Date(atIso);
  const kept = records.filter((r) => !isOld(r));
  const next = kept.length > 0 ? { ...rest, [userId]: kept } : rest;
  return to ? normalizeAndMerge(next, { [to]: records.filter(isOld) }) : next;
};

// Copy a user's cloud records to their new name, including any added by other
// devices that this one hasn't seen yet
const copyCloudRecords = async (client, roomId, from, to, at) => {
  const rows = [];
  const pageSize = 1000;
  while (true) {
    const { data: page, error } = await client
      .from('alcohol_tracker_records')
      .select('id, amount, recorded_at')
      .eq('room_id', roomId)
      .eq('user_id', from)
      .lte('recorded_at', at)
      .order('id', { ascending: true })
      .range(rows.length, rows.length + pageSize - 1);
    if (error) throw error;
    rows.push(...(page || []));
    if (!page || page.length < pageSize) break;
  }
  const copies = rows.filter((row) => !isDeletionRow(row)).map((row) => ({
    id: buildRecordId(roomId, to, row.recorded_at, row.amount),
    room_id: roomId,
    user_id: to,
    amount: Number(row.amount),
    recorded_at: row.recorded_at,
  }));
  if (copies.length === 0) return;
  const { error } = await client
    .from('alcohol_tracker_records')
    .upsert(copies, { onConflict: 'id', ignoreDuplicates: true });
  if (error) throw error;
};

// Upload deletions and renames made on this device, oldest first
const pushPendingDeletions = async (client, roomId) => {
  const pending = Object.entries(getDeletions()[roomId] || {})
    .filter(([, d]) => d.pending)
    .sort(([, a], [, b]) => new Date(a.at) - new Date(b.at));
  for (const [userId, { at, to }] of pending) {
    if (to) await copyCloudRecords(client, roomId, userId, to, at);
    const { error: delErr } = await client
      .from('alcohol_tracker_records')
      .delete()
      .eq('room_id', roomId)
      .eq('user_id', userId)
      .lte('recorded_at', at);
    if (delErr) throw delErr;
    const { error: markErr } = await client
      .from('alcohol_tracker_records')
      .upsert(
        {
          id: `${roomId.slice(0, 16)}${DELETION_ID_TAG}${userId}${to ? RENAME_ID_TAG + to : ''}`,
          room_id: roomId,
          user_id: userId,
          amount: 0,
          recorded_at: at,
        },
        { onConflict: 'id' }
      );
    if (markErr) throw markErr;
    // Leave it pending if the user was changed again while this was uploading
    if (getDeletions()[roomId]?.[userId]?.at === at) saveDeletion(roomId, userId, at, false, to);
  }
  return pending.length;
};

// Derive a 64-char capability ID from Room Code + Passphrase so only devices
// knowing both can read/write that room under x-room-id RLS.
const deriveRoomId = async (roomCode, passphrase) => {
  if (!crypto?.subtle) {
    throw new Error('Web Crypto is unavailable (requires HTTPS or localhost).');
  }
  const enc = new TextEncoder();
  const normalizedRoom = normalizeId(roomCode);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(`alcohol-tracker-room-v1:${normalizedRoom}`),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return Array.from(new Uint8Array(bits))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
};

const buildRecordId = (roomId, userId, timestamp, amount) =>
  `${roomId.slice(0, 16)}:${normalizeId(userId)}:${new Date(timestamp).toISOString()}:${Number(amount)}`;

const formatSupabaseError = (err) => {
  const msg = err && err.message ? err.message : 'Cloud sync failed.';
  if (
    msg.includes('alcohol_tracker_rooms') ||
    msg.includes('alcohol_tracker_records') ||
    msg.includes('PGRST205') ||
    msg.includes('does not exist')
  ) {
    return 'Tables not found in Supabase. Click "?" next to Cloud Sync and run the SQL setup script in your Supabase SQL Editor.';
  }
  if (msg.includes('Invalid API key') || msg.includes('JWT') || msg.includes('permission denied')) {
    return 'Invalid Supabase URL or Publishable/Anon Key, or missing table permissions.';
  }
  return msg;
};

const supportsWebInstall =
  typeof Navigator !== 'undefined' && typeof Navigator.prototype.install === 'function';

const isStandaloneMode = () =>
  typeof window !== 'undefined' &&
  (Boolean(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator?.standalone === true);

export default function App() {
  const [userId, setUserId] = useState('');
  const [currentUser, setCurrentUser] = useState(null);
  const [amount, setAmount] = useState('');
  const [records, setRecords] = useState([]);
  const [waitingMinutes, setWaitingMinutes] = useState(getStoredWaitingTime());
  const [almostReadyPct, setAlmostReadyPct] = useState(() => getStoredPct('almostReadyPct', 11));
  const [confirmPct, setConfirmPct] = useState(() => getStoredPct('confirmPct', 89));
  const [defaultDrink, setDefaultDrink] = useState(getStoredDefaultDrink);
  const [suggestions, setSuggestions] = useState([]);
  const [isInputActive, setIsInputActive] = useState(false);
  const [allUserIds, setAllUserIds] = useState([]);
  const [selectedLetter, setSelectedLetter] = useState('all');
  const [justRecorded, setJustRecorded] = useState(false);
  const [showConfig, setShowConfig] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null); // user ID awaiting delete confirmation
  const [renameTarget, setRenameTarget] = useState(null); // user ID being renamed
  const [renameInput, setRenameInput] = useState('');
  const [renameError, setRenameError] = useState('');
  const [resetConfirm, setResetConfirm] = useState(null); // null | 'defaults' | 'data'
  const [showEncryptPrompt, setShowEncryptPrompt] = useState(false);
  const [showEncryptHelp, setShowEncryptHelp] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [passphraseConfirm, setPassphraseConfirm] = useState('');
  const [showPass1, setShowPass1] = useState(false);
  const [showPass2, setShowPass2] = useState(false);
  const [encryptBusy, setEncryptBusy] = useState(false);
  const [encryptError, setEncryptError] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [importFile, setImportFile] = useState(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [importMode, setImportMode] = useState('merge'); // 'merge' | 'replace'
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const [importSuccess, setImportSuccess] = useState('');
  const [theme, setTheme] = useState(getInitialTheme);
  const [, setTick] = useState(0);
  const deferredInstallPromptRef = useRef(null);
  const [canInstall, setCanInstall] = useState(() => supportsWebInstall && !isStandaloneMode());
  const [installStatus, setInstallStatus] = useState('');

  // Supabase Cloud Sync state & refs
  const [supabaseConfig, setSupabaseConfig] = useState(getStoredSupabaseConfig);
  const [cloudUrlInput, setCloudUrlInput] = useState(() => getStoredSupabaseConfig().url);
  const [cloudKeyInput, setCloudKeyInput] = useState(() => getStoredSupabaseConfig().anonKey);
  const [cloudRoomInput, setCloudRoomInput] = useState(() => getStoredSupabaseConfig().roomCode);
  const [cloudPassInput, setCloudPassInput] = useState(() => getStoredSupabaseConfig().passphrase);
  const [showCloudKey, setShowCloudKey] = useState(false);
  const [showCloudPass, setShowCloudPass] = useState(false);
  const [showSupabaseHelp, setShowSupabaseHelp] = useState(false);
  const [sqlCopied, setSqlCopied] = useState(false);
  const [syncStatus, setSyncStatus] = useState('idle'); // 'idle' | 'syncing' | 'connected' | 'error'
  const [syncError, setSyncError] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState(null);

  const cloudSessionRef = useRef(null);
  const currentUserRef = useRef(currentUser);
  const settingsRef = useRef({ waitingMinutes, almostReadyPct, confirmPct });
  const isSyncingRef = useRef(false);
  const pendingResyncRef = useRef(false);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  useEffect(() => {
    settingsRef.current = { waitingMinutes, almostReadyPct, confirmPct };
  }, [waitingMinutes, almostReadyPct, confirmPct]);

  const applyMergedUsers = (merged) => {
    saveUsers(merged);
    setAllUserIds(Object.keys(merged).sort());
    const activeUser = currentUserRef.current;
    if (activeUser) {
      const key = normalizeId(activeUser);
      setRecords(merged[key] || []);
    }
  };

  const applyRemoteSettings = (row) => {
    if (!row || typeof row !== 'object') return;
    const nextWait = Number.isFinite(Number(row.waiting_minutes)) && Number(row.waiting_minutes) > 0
      ? parseInt(row.waiting_minutes, 10)
      : settingsRef.current.waitingMinutes;
    const nextAlmost = Number.isFinite(Number(row.almost_ready_pct)) && Number(row.almost_ready_pct) >= 0 && Number(row.almost_ready_pct) <= 100
      ? parseInt(row.almost_ready_pct, 10)
      : settingsRef.current.almostReadyPct;
    const nextConfirm = Number.isFinite(Number(row.confirm_pct)) && Number(row.confirm_pct) >= 0 && Number(row.confirm_pct) <= 100
      ? parseInt(row.confirm_pct, 10)
      : settingsRef.current.confirmPct;

    settingsRef.current = {
      waitingMinutes: nextWait,
      almostReadyPct: nextAlmost,
      confirmPct: nextConfirm,
    };
    setWaitingMinutes(nextWait);
    saveWaitingTime(nextWait);
    setAlmostReadyPct(nextAlmost);
    localStorage.setItem('almostReadyPct', String(nextAlmost));
    setConfirmPct(nextConfirm);
    localStorage.setItem('confirmPct', String(nextConfirm));
  };

  const purgeLocalRecordsUpTo = (roomId, resetAtIso) => {
    if (!resetAtIso) return;
    const resetMs = new Date(resetAtIso).getTime();
    if (!Number.isFinite(resetMs)) return;

    const localUsers = getStoredUsers();
    const cleaned = {};
    Object.entries(localUsers).forEach(([id, recs]) => {
      const kept = (Array.isArray(recs) ? recs : []).filter(
        (r) => new Date(r.timestamp).getTime() > resetMs
      );
      if (kept.length > 0) {
        cleaned[id] = kept;
      }
    });
    saveLastResetAtForRoom(roomId, resetAtIso);
    saveUsers(cleaned);
    setAllUserIds(Object.keys(cleaned).sort());
    if (currentUserRef.current) {
      const key = normalizeId(currentUserRef.current);
      if (cleaned[key]) {
        setRecords(cleaned[key]);
      } else {
        setCurrentUser(null);
        setRecords([]);
        setUserId('');
        setJustRecorded(false);
      }
    }
  };

  // Apply a deletion or rename to this device's data and to the screen
  const removeUserLocally = (id, atIso, to) => {
    const users = removeUserUpTo(getStoredUsers(), id, atIso, to);
    saveUsers(users);
    setAllUserIds(Object.keys(users).sort());
    setSuggestions((prev) => prev.filter((name) => name !== id || users[id]));
    if (currentUserRef.current !== id) return;
    if (users[id]) {
      setRecords(users[id]);
    } else if (to && users[to]) {
      // Renamed: stay on the same person under their new name
      currentUserRef.current = to;
      setCurrentUser(to);
      setRecords(users[to]);
      setUserId(to);
    } else {
      currentUserRef.current = null;
      setCurrentUser(null);
      setRecords([]);
      setUserId('');
      setAmount('');
      setJustRecorded(false);
      setShowConfirm(false);
    }
  };

  const syncRoomWithSupabase = async (sessionOverride = null) => {
    const session = sessionOverride || cloudSessionRef.current;
    if (!session) return;

    if (isSyncingRef.current) {
      pendingResyncRef.current = true;
      return;
    }

    isSyncingRef.current = true;
    setSyncStatus('syncing');
    setSyncError('');

    try {
      const { client, roomId } = session;

      const { data: roomRow, error: roomErr } = await client
        .from('alcohol_tracker_rooms')
        .select('room_id, waiting_minutes, almost_ready_pct, confirm_pct, reset_at')
        .eq('room_id', roomId)
        .maybeSingle();
      if (roomErr) throw roomErr;
      if (cloudSessionRef.current !== session) return;

      if (roomRow) {
        applyRemoteSettings(roomRow);
        if (roomRow.reset_at) {
          const lastLocalReset = getLastResetAtForRoom(roomId);
          const remoteResetMs = new Date(roomRow.reset_at).getTime();
          const localResetMs = lastLocalReset ? new Date(lastLocalReset).getTime() : 0;
          if (Number.isFinite(remoteResetMs) && remoteResetMs > localResetMs) {
            purgeLocalRecordsUpTo(roomId, roomRow.reset_at);
          }
        }
      } else {
        const { error: initErr } = await client
          .from('alcohol_tracker_rooms')
          .upsert(
            {
              room_id: roomId,
              waiting_minutes: settingsRef.current.waitingMinutes,
              almost_ready_pct: settingsRef.current.almostReadyPct,
              confirm_pct: settingsRef.current.confirmPct,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'room_id' }
          );
        if (initErr) throw initErr;
      }

      const pushed = await pushPendingDeletions(client, roomId);
      const deletionsBefore = localStorage.getItem(DELETED_USERS_KEY);

      const remoteRows = [];
      const pageSize = 1000;
      let offset = 0;
      while (true) {
        const { data: page, error: recErr } = await client
          .from('alcohol_tracker_records')
          .select('id, user_id, amount, recorded_at')
          .eq('room_id', roomId)
          .order('recorded_at', { ascending: true })
          .range(offset, offset + pageSize - 1);
        if (recErr) throw recErr;
        if (!page || page.length === 0) break;
        remoteRows.push(...page);
        if (page.length < pageSize) break;
        offset += pageSize;
      }
      if (cloudSessionRef.current !== session) return;
      // A user was deleted while we were fetching: start over with fresh data
      if (localStorage.getItem(DELETED_USERS_KEY) !== deletionsBefore) {
        pendingResyncRef.current = true;
        return;
      }

      // Apply deletions made on other devices, before uploading anything
      remoteRows.filter(isDeletionRow).forEach((row) => {
        const key = normalizeId(row.user_id || '');
        const at = new Date(row.recorded_at).toISOString();
        const known = getDeletions()[roomId]?.[key];
        if (!key || (known && new Date(known.at) >= new Date(at))) return;
        const to = String(row.id).split(RENAME_ID_TAG)[1];
        saveDeletion(roomId, key, at, false, to);
        removeUserLocally(key, at, to);
      });
      const deletionsApplied = localStorage.getItem(DELETED_USERS_KEY);

      const remoteUsers = {};
      const remoteIdSet = new Set();
      remoteRows.forEach((row) => {
        if (isDeletionRow(row)) return;
        const key = normalizeId(row.user_id || '');
        if (!key) return;
        const iso = new Date(row.recorded_at).toISOString();
        const amt = Number(row.amount);
        remoteIdSet.add(row.id);
        if (!remoteUsers[key]) remoteUsers[key] = [];
        remoteUsers[key].push({ timestamp: iso, amount: amt });
      });

      const localUsers = getStoredUsers();
      const missingRemote = [];
      Object.entries(localUsers).forEach(([id, recs]) => {
        const key = normalizeId(id);
        if (!key || !Array.isArray(recs)) return;
        recs.forEach((r) => {
          const iso = new Date(r.timestamp).toISOString();
          const amt = Number(r.amount);
          const recId = buildRecordId(roomId, key, iso, amt);
          if (!remoteIdSet.has(recId)) {
            remoteIdSet.add(recId);
            missingRemote.push({
              id: recId,
              room_id: roomId,
              user_id: key,
              amount: amt,
              recorded_at: iso,
            });
          }
        });
      });

      for (let i = 0; i < missingRemote.length; i += 500) {
        const chunk = missingRemote.slice(i, i + 500);
        const { error: upsertErr } = await client
          .from('alcohol_tracker_records')
          .upsert(chunk, { onConflict: 'id', ignoreDuplicates: true });
        if (upsertErr) throw upsertErr;
      }
      // Tell other devices only now, so renamed records are already there
      if (pushed > 0) {
        session.channel.send({ type: 'broadcast', event: 'user_deleted', payload: {} }).catch(() => {});
      }
      if (cloudSessionRef.current !== session) return;
      // A user was deleted while we were uploading: don't merge them back in
      if (localStorage.getItem(DELETED_USERS_KEY) !== deletionsApplied) {
        pendingResyncRef.current = true;
        return;
      }

      // Re-read so records added during the upload aren't overwritten
      const merged = normalizeAndMerge(getStoredUsers(), remoteUsers);
      applyMergedUsers(merged);
      setSyncStatus('connected');
      setLastSyncedAt(new Date());
    } catch (err) {
      if (cloudSessionRef.current === session) {
        setSyncStatus('error');
        setSyncError(formatSupabaseError(err));
      }
    } finally {
      isSyncingRef.current = false;
      if (pendingResyncRef.current && cloudSessionRef.current === session) {
        pendingResyncRef.current = false;
        syncRoomWithSupabase(session);
      } else {
        pendingResyncRef.current = false;
      }
    }
  };

  // Manage Supabase client & Realtime subscription lifecycle
  useEffect(() => {
    let cancelled = false;
    let activeSession = null;

    const cleanup = () => {
      cancelled = true;
      window.removeEventListener('online', handleReconnectSync);
      document.removeEventListener('visibilitychange', handleVisibilitySync);
      if (activeSession) {
        if (cloudSessionRef.current === activeSession) {
          cloudSessionRef.current = null;
        }
        activeSession.client.removeChannel(activeSession.channel).catch(() => {});
        activeSession = null;
      }
    };

    function handleReconnectSync() {
      if (!cancelled && activeSession) {
        syncRoomWithSupabase(activeSession);
      }
    }

    function handleVisibilitySync() {
      if (!cancelled && activeSession && document.visibilityState === 'visible') {
        syncRoomWithSupabase(activeSession);
      }
    }

    if (!supabaseConfig.enabled) {
      if (cloudSessionRef.current) {
        const prev = cloudSessionRef.current;
        cloudSessionRef.current = null;
        prev.client.removeChannel(prev.channel).catch(() => {});
      }
      setSyncStatus('idle');
      setSyncError('');
      return undefined;
    }

    const url = (supabaseConfig.url || '').trim().replace(/\/+$/, '');
    const anonKey = (supabaseConfig.anonKey || '').trim();
    const roomCode = (supabaseConfig.roomCode || '').trim();
    const pass = supabaseConfig.passphrase || '';

    if (!url || !anonKey || !roomCode || !pass) {
      setSyncStatus('error');
      setSyncError('Fill in Supabase URL, API key, Room Code, and Passphrase.');
      return undefined;
    }

    (async () => {
      try {
        setSyncStatus('syncing');
        setSyncError('');
        const roomId = await deriveRoomId(roomCode, pass);
        if (cancelled) return;

        const client = createClient(url, anonKey, {
          auth: { persistSession: false, autoRefreshToken: false },
          global: { headers: { 'x-room-id': roomId } },
        });

        const mergeIncomingRecord = (userRaw, recordedAtRaw, amountRaw) => {
          const key = normalizeId(userRaw || '');
          if (!key) return;
          const incoming = {
            [key]: [{ timestamp: new Date(recordedAtRaw).toISOString(), amount: Number(amountRaw) }],
          };
          const merged = normalizeAndMerge(getStoredUsers(), incoming);
          applyMergedUsers(merged);
        };

        const channel = client
          .channel(`at-room-${roomId.slice(0, 24)}`)
          .on('broadcast', { event: 'record_added' }, ({ payload }) => {
            if (cancelled || !payload) return;
            mergeIncomingRecord(payload.user_id, payload.recorded_at, payload.amount);
            setLastSyncedAt(new Date());
          })
          .on('broadcast', { event: 'settings_updated' }, ({ payload }) => {
            if (cancelled || !payload) return;
            applyRemoteSettings(payload);
            setLastSyncedAt(new Date());
          })
          .on('broadcast', { event: 'data_reset' }, ({ payload }) => {
            if (cancelled) return;
            const resetAt = payload && payload.resetAt ? payload.resetAt : new Date().toISOString();
            purgeLocalRecordsUpTo(roomId, resetAt);
            setLastSyncedAt(new Date());
          })
          .on('broadcast', { event: 'user_deleted' }, () => {
            if (!cancelled) syncRoomWithSupabase(activeSession);
          })
          .on('broadcast', { event: 'bulk_sync' }, ({ payload }) => {
            if (cancelled) return;
            if (payload && payload.replaced && payload.resetAt) {
              purgeLocalRecordsUpTo(roomId, payload.resetAt);
            }
            syncRoomWithSupabase(activeSession);
          })
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'alcohol_tracker_records', filter: `room_id=eq.${roomId}` },
            (payload) => {
              if (cancelled) return;
              if (isDeletionRow(payload.new)) {
                syncRoomWithSupabase(activeSession);
              } else if (payload.eventType === 'INSERT' && payload.new) {
                mergeIncomingRecord(payload.new.user_id, payload.new.recorded_at, payload.new.amount);
                setLastSyncedAt(new Date());
              } else if (payload.eventType === 'DELETE') {
                syncRoomWithSupabase(activeSession);
              }
            }
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'alcohol_tracker_rooms', filter: `room_id=eq.${roomId}` },
            (payload) => {
              if (cancelled || !payload.new) return;
              applyRemoteSettings(payload.new);
              if (payload.new.reset_at) {
                const lastLocalReset = getLastResetAtForRoom(roomId);
                const remoteResetMs = new Date(payload.new.reset_at).getTime();
                const localResetMs = lastLocalReset ? new Date(lastLocalReset).getTime() : 0;
                if (Number.isFinite(remoteResetMs) && remoteResetMs > localResetMs) {
                  syncRoomWithSupabase(activeSession);
                  return;
                }
              }
              setLastSyncedAt(new Date());
            }
          )
          .subscribe();

        activeSession = { client, channel, roomId, roomCode };
        cloudSessionRef.current = activeSession;

        window.addEventListener('online', handleReconnectSync);
        document.addEventListener('visibilitychange', handleVisibilitySync);

        await syncRoomWithSupabase(activeSession);
      } catch (err) {
        if (!cancelled) {
          setSyncStatus('error');
          setSyncError(formatSupabaseError(err));
        }
      }
    })();

    return cleanup;
  }, [supabaseConfig]);

  const pushRecordToCloud = async (user, record) => {
    const session = cloudSessionRef.current;
    if (!session) return;
    try {
      const { client, channel, roomId } = session;
      const key = normalizeId(user);
      const iso = new Date(record.timestamp).toISOString();
      const amt = Number(record.amount);
      const { error } = await client
        .from('alcohol_tracker_records')
        .upsert(
          {
            id: buildRecordId(roomId, key, iso, amt),
            room_id: roomId,
            user_id: key,
            amount: amt,
            recorded_at: iso,
          },
          { onConflict: 'id', ignoreDuplicates: true }
        );
      if (error) throw error;
      channel.send({
        type: 'broadcast',
        event: 'record_added',
        payload: { user_id: key, amount: amt, recorded_at: iso },
      }).catch(() => {});
      setSyncStatus('connected');
      setSyncError('');
      setLastSyncedAt(new Date());
    } catch (err) {
      setSyncStatus('error');
      setSyncError(formatSupabaseError(err));
    }
  };

  const pushSettingsToCloud = async (nextSettings) => {
    const session = cloudSessionRef.current;
    if (!session) return;
    try {
      const { client, channel, roomId } = session;
      const payload = {
        waiting_minutes: nextSettings.waitingMinutes,
        almost_ready_pct: nextSettings.almostReadyPct,
        confirm_pct: nextSettings.confirmPct,
      };
      const { error } = await client
        .from('alcohol_tracker_rooms')
        .upsert(
          {
            room_id: roomId,
            ...payload,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'room_id' }
        );
      if (error) throw error;
      channel.send({
        type: 'broadcast',
        event: 'settings_updated',
        payload,
      }).catch(() => {});
      setSyncStatus('connected');
      setSyncError('');
      setLastSyncedAt(new Date());
    } catch (err) {
      setSyncStatus('error');
      setSyncError(formatSupabaseError(err));
    }
  };

  const pushDataResetToCloud = async () => {
    const session = cloudSessionRef.current;
    if (!session) return;
    try {
      const { client, channel, roomId } = session;
      const resetAt = new Date().toISOString();
      saveLastResetAtForRoom(roomId, resetAt);
      const { error: delErr } = await client
        .from('alcohol_tracker_records')
        .delete()
        .eq('room_id', roomId);
      if (delErr) throw delErr;
      const { error: roomErr } = await client
        .from('alcohol_tracker_rooms')
        .upsert(
          {
            room_id: roomId,
            waiting_minutes: settingsRef.current.waitingMinutes,
            almost_ready_pct: settingsRef.current.almostReadyPct,
            confirm_pct: settingsRef.current.confirmPct,
            reset_at: resetAt,
            updated_at: resetAt,
          },
          { onConflict: 'room_id' }
        );
      if (roomErr) throw roomErr;
      channel.send({
        type: 'broadcast',
        event: 'data_reset',
        payload: { resetAt },
      }).catch(() => {});
      setSyncStatus('connected');
      setSyncError('');
      setLastSyncedAt(new Date());
    } catch (err) {
      setSyncStatus('error');
      setSyncError(formatSupabaseError(err));
    }
  };

  const pushImportToCloud = async (replaced) => {
    const session = cloudSessionRef.current;
    if (!session) return;
    try {
      const { client, channel, roomId } = session;
      let resetAt = null;
      if (replaced) {
        resetAt = new Date().toISOString();
        saveLastResetAtForRoom(roomId, resetAt);
        const { error: delErr } = await client
          .from('alcohol_tracker_records')
          .delete()
          .eq('room_id', roomId);
        if (delErr) throw delErr;
        const { error: roomErr } = await client
          .from('alcohol_tracker_rooms')
          .upsert(
            {
              room_id: roomId,
              waiting_minutes: settingsRef.current.waitingMinutes,
              almost_ready_pct: settingsRef.current.almostReadyPct,
              confirm_pct: settingsRef.current.confirmPct,
              reset_at: resetAt,
              updated_at: resetAt,
            },
            { onConflict: 'room_id' }
          );
        if (roomErr) throw roomErr;
      }
      await syncRoomWithSupabase(session);
      channel.send({
        type: 'broadcast',
        event: 'bulk_sync',
        payload: { replaced, resetAt },
      }).catch(() => {});
    } catch (err) {
      setSyncStatus('error');
      setSyncError(formatSupabaseError(err));
    }
  };

  const handleConnectSupabase = (e) => {
    if (e) e.preventDefault();
    const cleanUrl = cloudUrlInput.trim().replace(/\/+$/, '');
    const cleanKey = cloudKeyInput.trim();
    const cleanRoom = cloudRoomInput.trim();
    const pass = cloudPassInput;
    if (!cleanUrl || !cleanKey || !cleanRoom || !pass) {
      setSyncStatus('error');
      setSyncError('All 4 fields (URL, Key, Room Code, Passphrase) are required.');
      return;
    }
    const nextCfg = {
      enabled: true,
      url: cleanUrl,
      anonKey: cleanKey,
      roomCode: cleanRoom,
      passphrase: pass,
    };
    setCloudUrlInput(cleanUrl);
    setCloudKeyInput(cleanKey);
    setCloudRoomInput(cleanRoom);
    saveSupabaseConfig(nextCfg);
    setSupabaseConfig(nextCfg);
  };

  const handleDisconnectSupabase = () => {
    const nextCfg = {
      ...supabaseConfig,
      enabled: false,
    };
    saveSupabaseConfig(nextCfg);
    setSupabaseConfig(nextCfg);
    setSyncStatus('idle');
    setSyncError('');
  };

  const handleSyncNow = () => {
    const cleanUrl = cloudUrlInput.trim().replace(/\/+$/, '');
    const cleanKey = cloudKeyInput.trim();
    const cleanRoom = cloudRoomInput.trim();
    if (
      !supabaseConfig.enabled ||
      cleanUrl !== supabaseConfig.url ||
      cleanKey !== supabaseConfig.anonKey ||
      cleanRoom !== supabaseConfig.roomCode ||
      cloudPassInput !== supabaseConfig.passphrase
    ) {
      handleConnectSupabase();
    } else {
      syncRoomWithSupabase();
    }
  };

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(SUPABASE_SETUP_SQL);
      setSqlCopied(true);
      setTimeout(() => setSqlCopied(false), 2000);
    } catch {
      /* ignore clipboard failures */
    }
  };

  // Re-render regularly so the countdown, elapsed time and chart stay current
  useEffect(() => {
    const refresh = () => setTick((t) => t + 1);
    const timer = setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  // Apply theme to <html>, sync theme-color meta, and persist
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', theme === 'dark' ? '#030712' : '#0f766e');
    }
    try { localStorage.setItem('theme', theme); } catch (e) { /* ignore */ }
  }, [theme]);

  // Capture beforeinstallprompt (Android/Chromium) and listen for appinstalled
  useEffect(() => {
    if (isStandaloneMode()) {
      setCanInstall(false);
      return;
    }

    const handleBeforeInstallPrompt = (event) => {
      event.preventDefault();
      deferredInstallPromptRef.current = event;
      if (!supportsWebInstall) {
        setCanInstall(true);
      }
    };

    const handleAppInstalled = () => {
      deferredInstallPromptRef.current = null;
      setCanInstall(false);
      setInstallStatus('The app was installed.');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const handleInstallClick = async (e) => {
    const button = e.currentTarget;
    if (button.getAttribute('aria-disabled') === 'true') return;
    // Use aria-disabled instead of disabled so activating the button does not drop focus.
    button.setAttribute('aria-disabled', 'true');

    try {
      if (supportsWebInstall) {
        // Call directly from this handler to preserve transient user activation.
        await navigator.install();
        setInstallStatus('The app was installed or opened.');
        setCanInstall(false);
      } else if (deferredInstallPromptRef.current) {
        // Save and clear the single-use event before awaiting the user's choice.
        const promptEvent = deferredInstallPromptRef.current;
        deferredInstallPromptRef.current = null;
        await promptEvent.prompt();
        const { outcome } = await promptEvent.userChoice;

        setInstallStatus(
          outcome === 'accepted'
            ? 'The app was installed.'
            : 'Installation canceled.'
        );
        if (!deferredInstallPromptRef.current) {
          setCanInstall(false);
        }
      }
    } catch (error) {
      if (error && error.name === 'AbortError') {
        // Cancellation is an expected user choice; keep the button available to retry.
        setInstallStatus('Installation was canceled or could not complete.');
      } else {
        setInstallStatus('Installation could not start.');
        console.error(error);
      }
    } finally {
      button.removeAttribute('aria-disabled');
    }
  };

  // One-time migration: lowercase any existing user IDs, merging duplicates
  useEffect(() => {
    const users = getStoredUsers();
    let changed = false;
    const migrated = {};
    Object.entries(users).forEach(([id, userRecords]) => {
      const key = normalizeId(id);
      if (key !== id) changed = true;
      migrated[key] = migrated[key] ? [...migrated[key], ...userRecords] : userRecords;
    });
    if (changed) {
      Object.keys(migrated).forEach(key => {
        migrated[key].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
      });
      saveUsers(migrated);
    }
    setAllUserIds(Object.keys(migrated).sort());
  }, []);

  // Get suggestions based on input
  useEffect(() => {
    if (userId.trim()) {
      const users = getStoredUsers();
      const matches = Object.keys(users).filter(id =>
        id.toLowerCase().includes(userId.toLowerCase())
      );
      setSuggestions(matches);
    } else {
      setSuggestions([]);
    }
  }, [userId]);

  // Load and display user data when ID is entered
  const handleSearch = (selectedId = userId) => {
    const id = normalizeId(selectedId);
    if (!id) return;
    // Close the autocomplete dropdown so it doesn't cover messages below
    setIsInputActive(false);
    setSuggestions([]);
    // Viewing a user (vs. just recording) shows the wait warning, not the green confirmation
    setJustRecorded(false);
    const users = getStoredUsers();
    if (users[id]) {
      setCurrentUser(id);
      setRecords(users[id]);
      setUserId(id);
    } else {
      setCurrentUser(null);
      setRecords([]);
    }
  };

  // Handle suggestion selection
  const handleSuggestionClick = (suggestion) => {
    document.activeElement?.blur(); // hide the phone keyboard
    handleSearch(suggestion);
  };

  // Create new user
  const handleCreateUser = () => {
    const id = normalizeId(userId);
    if (!id) return;
    const users = getStoredUsers();
    users[id] = users[id] || [];
    saveUsers(users);
    setAllUserIds(Object.keys(users).sort());
    setJustRecorded(false);
    setCurrentUser(id);
    setRecords(users[id]);
    setUserId(id);
  };

  // Actually save the record
  const commitRecord = () => {
    if (!amount || !currentUser) return;
    const users = getStoredUsers();
    const newRecord = {
      timestamp: new Date().toISOString(),
      amount: parseFloat(amount)
    };

    users[currentUser] = [...(users[currentUser] || []), newRecord];
    saveUsers(users);
    setRecords(users[currentUser]);
    setAmount('');
    setJustRecorded(true);
    setShowConfirm(false);
    pushRecordToCloud(currentUser, newRecord);
  };

  const handleDefaultDrinkChange = (n) => {
    setDefaultDrink(n);
    localStorage.setItem('defaultDrink', String(n));
  };

  // Log the default drink for a new name and start their timer. Uses the typed name, or
  // generates one for a guest.
  const handleQuickStart = (name) => {
    const users = getStoredUsers();
    const id = name ? normalizeId(name) : generateGuestName(Object.keys(users));
    const newRecord = { timestamp: new Date().toISOString(), amount: defaultDrink };
    users[id] = [...(users[id] || []), newRecord];
    saveUsers(users);
    setAllUserIds(Object.keys(users).sort());
    setSelectedLetter('all');
    setCurrentUser(id);
    setRecords(users[id]);
    setUserId(id);
    setAmount('');
    setIsInputActive(false);
    setShowConfirm(false);
    setJustRecorded(true);
    pushRecordToCloud(id, newRecord);
  };

  const openRename = () => {
    setRenameTarget(currentUser);
    setRenameInput(currentUser);
    setRenameError('');
  };

  const handleRenameUser = (e) => {
    e.preventDefault();
    const from = renameTarget;
    const to = normalizeId(renameInput);
    if (!from || !to) return;
    if (to !== from) {
      // Renaming onto someone else would mix two people's drinks
      if (getStoredUsers()[to]) {
        setRenameError(`"${to}" is already taken.`);
        return;
      }
      const at = new Date().toISOString();
      const session = cloudSessionRef.current;
      if (session) saveDeletion(session.roomId, from, at, true, to);
      removeUserLocally(from, at, to);
      setSelectedLetter('all');
      syncRoomWithSupabase();
    }
    setRenameTarget(null);
  };

  // Permanently delete one user and their records
  const handleDeleteUser = () => {
    const id = deleteTarget;
    if (!id) return;
    const at = new Date().toISOString();
    const session = cloudSessionRef.current;
    if (session) saveDeletion(session.roomId, id, at, true);
    removeUserLocally(id, at);
    // Show all names if that was the last one under the selected letter
    if (!Object.keys(getStoredUsers()).some((name) => firstLetterOf(name) === selectedLetter)) {
      setSelectedLetter('all');
    }
    setDeleteTarget(null);
    syncRoomWithSupabase();
  };

  // Add new consumption record — confirm first if the last drink was very recent
  const handleAddRecord = (e) => {
    e.preventDefault();
    if (!amount || !currentUser) return;
    // Most of the wait still remaining => they just drank; confirm before adding another
    if (lastConsumptionTime && waitingMinutes > 0 && waitingTimeNeeded / waitingMinutes >= confirmPct / 100) {
      setShowConfirm(true);
      return;
    }
    commitRecord();
  };

  // Cancel the "add another drink?" prompt and clear the entered amount
  const cancelConfirm = () => {
    setShowConfirm(false);
    setAmount('');
  };

  // Reset settings (waiting time + thresholds) to their defaults
  const handleResetDefaults = () => {
    const nextSettings = {
      waitingMinutes: DEFAULT_WAITING_MINUTES,
      almostReadyPct: DEFAULT_ALMOST_READY_PCT,
      confirmPct: DEFAULT_CONFIRM_PCT,
    };
    settingsRef.current = nextSettings;
    setWaitingMinutes(DEFAULT_WAITING_MINUTES);
    saveWaitingTime(DEFAULT_WAITING_MINUTES);
    setAlmostReadyPct(DEFAULT_ALMOST_READY_PCT);
    localStorage.setItem('almostReadyPct', String(DEFAULT_ALMOST_READY_PCT));
    setConfirmPct(DEFAULT_CONFIRM_PCT);
    localStorage.setItem('confirmPct', String(DEFAULT_CONFIRM_PCT));
    handleDefaultDrinkChange(DEFAULT_DRINK_AMOUNT);
    setResetConfirm(null);
    pushSettingsToCloud(nextSettings);
  };

  // Permanently delete all users and their records
  const handleResetData = () => {
    saveUsers({});
    setAllUserIds([]);
    setCurrentUser(null);
    setRecords([]);
    setUserId('');
    setSuggestions([]);
    setJustRecorded(false);
    setSelectedLetter('all');
    setResetConfirm(null);
    pushDataResetToCloud();
  };

  // Encrypt the all-users CSV with the entered passphrase and download it
  const handleEncryptDownload = async () => {
    if (!passphrase) {
      setEncryptError('Please enter a passphrase.');
      return;
    }
    if (passphrase !== passphraseConfirm) {
      setEncryptError("Passphrases don't match.");
      return;
    }
    try {
      setEncryptBusy(true);
      setEncryptError('');
      await downloadEncryptedData(passphrase);
      setShowEncryptPrompt(false);
      setPassphrase('');
      setPassphraseConfirm('');
      setShowPass1(false);
      setShowPass2(false);
    } catch (err) {
      setEncryptError('Encryption failed: ' + (err && err.message ? err.message : 'unknown error'));
    } finally {
      setEncryptBusy(false);
    }
  };

  const cancelEncrypt = () => {
    setShowEncryptPrompt(false);
    setPassphrase('');
    setPassphraseConfirm('');
    setShowPass1(false);
    setShowPass2(false);
    setEncryptError('');
  };

  // Decrypt a backup file with the entered passphrase and merge it into the data
  const handleImport = async () => {
    if (!importFile) { setImportError('Choose a backup file.'); return; }
    if (!importPassphrase) { setImportError('Enter the passphrase.'); return; }
    try {
      setImportBusy(true);
      setImportError('');
      setImportSuccess('');
      const text = await importFile.text();
      let payload;
      try { payload = JSON.parse(text); } catch { throw new Error('That file is not a valid backup (not JSON).'); }
      if (!payload || !payload.ciphertext || !payload.salt || !payload.iv || !payload.iterations) {
        throw new Error('That file is not a recognized encrypted backup.');
      }
      let plaintext;
      try {
        plaintext = await decryptText(payload, importPassphrase);
      } catch {
        throw new Error('Incorrect passphrase, or the file is corrupted.');
      }
      let dataset;
      try { dataset = JSON.parse(plaintext); } catch { throw new Error('Decrypted data is not valid.'); }
      const importedUsers = dataset && typeof dataset.users === 'object' && dataset.users ? dataset.users : null;
      if (!importedUsers) throw new Error('Decrypted file is not a valid dataset.');

      // Merge into existing, or replace existing entirely (still normalize + dedup)
      const base = importMode === 'replace' ? {} : getStoredUsers();
      const merged = normalizeAndMerge(base, importedUsers);
      saveUsers(merged);
      setAllUserIds(Object.keys(merged).sort());
      const n = Object.keys(importedUsers).length;
      setImportSuccess(
        importMode === 'replace'
          ? `Replaced all data with ${n} imported user${n === 1 ? '' : 's'}.`
          : `Imported and merged ${n} user${n === 1 ? '' : 's'}.`
      );
      setImportFile(null);
      setImportPassphrase('');
      // Refresh the currently-viewed user (if any) from the merged data
      if (currentUser) {
        const key = normalizeId(currentUser);
        setRecords(merged[key] || []);
        setCurrentUser(merged[key] ? key : null);
      }
      await pushImportToCloud(importMode === 'replace');
    } catch (err) {
      setImportError(err && err.message ? err.message : 'Import failed.');
    } finally {
      setImportBusy(false);
    }
  };

  const cancelImport = () => {
    setShowImport(false);
    setImportFile(null);
    setImportPassphrase('');
    setImportMode('merge');
    setImportError('');
    setImportSuccess('');
  };

  // Handle waiting time change
  const handleWaitingTimeChange = (newTime) => {
    const nextSettings = { ...settingsRef.current, waitingMinutes: newTime };
    settingsRef.current = nextSettings;
    setWaitingMinutes(newTime);
    saveWaitingTime(newTime);
    pushSettingsToCloud(nextSettings);
  };

  // Handle threshold (%) changes
  const handleAlmostReadyPctChange = (n) => {
    const nextSettings = { ...settingsRef.current, almostReadyPct: n };
    settingsRef.current = nextSettings;
    setAlmostReadyPct(n);
    localStorage.setItem('almostReadyPct', String(n));
    pushSettingsToCloud(nextSettings);
  };
  const handleConfirmPctChange = (n) => {
    const nextSettings = { ...settingsRef.current, confirmPct: n };
    settingsRef.current = nextSettings;
    setConfirmPct(n);
    localStorage.setItem('confirmPct', String(n));
    pushSettingsToCloud(nextSettings);
  };

  // Close the topmost popup (same as tapping its Cancel/close button)
  const closeTopPopup = [
    [renameTarget, () => setRenameTarget(null)],
    [deleteTarget, () => setDeleteTarget(null)],
    [showSupabaseHelp, () => setShowSupabaseHelp(false)],
    [showEncryptHelp, () => setShowEncryptHelp(false)],
    [showImport, cancelImport],
    [showEncryptPrompt, cancelEncrypt],
    [resetConfirm, () => setResetConfirm(null)],
    [showConfirm, cancelConfirm],
    [showConfig, () => setShowConfig(false)],
  ].find(([open]) => open)?.[1];
  const popupOpen = !!closeTopPopup;

  useEffect(() => {
    if (!closeTopPopup) return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      document.activeElement?.blur(); // saves a half-edited setting
      closeTopPopup();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Keep the page behind a popup from scrolling
  useEffect(() => {
    document.body.style.overflow = popupOpen ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [popupOpen]);

  const totalConsumption = records.reduce((sum, record) => sum + record.amount, 0);
  const last2HoursConsumption = calculateRecentConsumption(records, 2);
  const lastConsumptionTime = records.length > 0 ? records[records.length - 1].timestamp : null;
  const waitingTimeNeeded = lastConsumptionTime ? getWaitingTime(lastConsumptionTime, waitingMinutes) : 0;
  const nextAllowedTime = lastConsumptionTime
    ? format(addMinutes(new Date(lastConsumptionTime), waitingMinutes), 'h:mm a')
    : null;
  const hasRecords = !!currentUser && records.length > 0;
  // Still inside the waiting window (more time needed before the next drink)
  const withinWaitWindow = !!currentUser && !!lastConsumptionTime && waitingTimeNeeded > 0;
  // Remaining wait has dropped below the configured "almost ready" percentage
  const isAlmostReady = withinWaitWindow && waitingMinutes > 0 && waitingTimeNeeded / waitingMinutes < almostReadyPct / 100;

  // Quick-select: first letter (non-letters grouped under '#'), letter tabs, and filtered list
  const firstLetterOf = (id) => {
    const c = id.charAt(0).toUpperCase();
    return c >= 'A' && c <= 'Z' ? c : '#';
  };
  const letterTabs = ['all', ...Array.from(new Set(allUserIds.map(firstLetterOf))).sort()];
  const filteredUserIds = selectedLetter === 'all'
    ? allUserIds
    : allUserIds.filter((id) => firstLetterOf(id) === selectedLetter);

  const defaultDrinkLabel = `${defaultDrink} ${defaultDrink > 1 ? 'drinks' : 'drink'}`;

  // The typed name, if nobody has it yet
  const typedId = normalizeId(userId);
  const typedNewId = typedId && !allUserIds.includes(typedId) ? typedId : null;

  // Chart: ml per 30-min window over the last 6 hours
  const chartData = buildRecentChartData(records);
  const last6hTotal = chartData.reduce((sum, d) => sum + d.ml, 0);
  const isDark = theme === 'dark';
  const barColor = isDark ? '#2dd4bf' : '#0f766e'; // teal-400 / teal-700
  const axisColor = isDark ? '#9ca3af' : '#6b7280'; // gray-400 / gray-500

  return (
    <div className="min-h-screen bg-gray-100 font-sans text-gray-900 dark:bg-gray-950 dark:text-gray-100">
      {/* Config modal */}
      {showConfig && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/40 p-4 backdrop-blur-sm"
          onClick={() => setShowConfig(false)}
        >
          <div
            className={`${modalCard} max-h-[90vh] w-full max-w-sm overflow-y-auto p-6`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-6 flex items-center justify-between">
              <h2 className="font-serif text-xl font-semibold text-gray-900 dark:text-white">Settings</h2>
              <button
                onClick={() => setShowConfig(false)}
                className="-m-2 rounded-lg p-2 text-gray-400 transition-colors hover:text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:hover:text-white"
                aria-label="Close settings"
              >
                <X size={22} />
              </button>
            </div>

            {/* Appearance */}
            <div className="mb-6">
              <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">Appearance</h3>
              <div className="inline-flex rounded-xl border border-gray-200 bg-gray-100 p-1 dark:border-gray-700 dark:bg-gray-900">
                {[
                  { key: 'light', label: 'Light', Icon: Sun },
                  { key: 'dark', label: 'Dark', Icon: Moon },
                ].map(({ key, label, Icon }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTheme(key)}
                    className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                      theme === key
                        ? 'bg-white text-teal-700 shadow-sm dark:bg-gray-700 dark:text-teal-300'
                        : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
                    }`}
                  >
                    <Icon size={16} />
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Waiting Time */}
            <div className="mb-6">
              <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">Waiting Time</h3>
              <div className="flex items-center gap-3">
                <NumberSetting value={waitingMinutes} min={1} onSave={handleWaitingTimeChange} label="Waiting time in minutes" />
                <span className="text-gray-600 dark:text-gray-300">minutes between drinks</span>
              </div>
            </div>

            {/* Thresholds */}
            <div className="mb-6">
              <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                Thresholds <span className="font-normal normal-case">(% of wait remaining)</span>
              </h3>
              <div className="space-y-3">
                <label className="flex items-center gap-3">
                  <NumberSetting value={almostReadyPct} min={0} max={100} onSave={handleAlmostReadyPctChange} label="Almost ready threshold percent" />
                  <span className="text-sm text-gray-600 dark:text-gray-300">
                    Show <span className="font-medium text-gray-900 dark:text-gray-100">“Almost ready”</span> when below this %
                  </span>
                </label>
                <label className="flex items-center gap-3">
                  <NumberSetting value={confirmPct} min={0} max={100} onSave={handleConfirmPctChange} label="Confirm threshold percent" />
                  <span className="text-sm text-gray-600 dark:text-gray-300">
                    <span className="font-medium text-gray-900 dark:text-gray-100">Confirm</span> a new drink when above this %
                  </span>
                </label>
              </div>
            </div>

            <div className="my-5 border-t border-gray-200 dark:border-gray-700" />

            {/* Cloud Sync (Supabase) */}
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                  Cloud Sync (Supabase)
                </h3>
                <button
                  type="button"
                  onClick={() => setShowSupabaseHelp(true)}
                  className="inline-flex shrink-0 items-center justify-center rounded-lg p-1 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:hover:bg-gray-700 dark:hover:text-white"
                  title="Supabase setup SQL & instructions"
                  aria-label="Supabase setup SQL and instructions"
                >
                  <HelpCircle size={18} />
                </button>
              </div>
              <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
                Share records and wait thresholds across multiple devices. Devices using the same Supabase project, Room Code, and Passphrase sync live.
              </p>

              {(supabaseConfig.enabled || syncError) && (
                <div
                  className={`mb-3 rounded-xl border px-3 py-2 text-xs ${
                    syncStatus === 'error'
                      ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-800/70 dark:bg-red-900/20 dark:text-red-300'
                      : 'border-teal-200 bg-teal-50 text-teal-800 dark:border-teal-800/70 dark:bg-teal-900/25 dark:text-teal-200'
                  }`}
                >
                  {syncStatus === 'error' ? (
                    <p>{syncError}</p>
                  ) : syncStatus === 'syncing' ? (
                    <p>Syncing with Supabase…</p>
                  ) : (
                    <p>
                      Connected to <span className="font-semibold">{supabaseConfig.roomCode}</span>
                      {lastSyncedAt ? ` · Last synced ${format(lastSyncedAt, 'h:mm:ss a')}` : ''}
                    </p>
                  )}
                </div>
              )}

              <form onSubmit={handleConnectSupabase} className="space-y-2.5">
                <input
                  type="url"
                  value={cloudUrlInput}
                  onChange={(e) => setCloudUrlInput(e.target.value)}
                  placeholder="Project URL (https://xxx.supabase.co)"
                  autoComplete="url"
                  className={inputCls}
                />
                <div className="relative">
                  <input
                    type={showCloudKey ? 'text' : 'password'}
                    value={cloudKeyInput}
                    onChange={(e) => setCloudKeyInput(e.target.value)}
                    placeholder="Publishable / Anon Key"
                    autoComplete="off"
                    className={`${inputCls} pr-12`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowCloudKey((v) => !v)}
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-gray-400 transition-colors hover:text-gray-700 focus:outline-none focus-visible:text-teal-600 dark:hover:text-white"
                    aria-label={showCloudKey ? 'Hide API key' : 'Show API key'}
                    tabIndex={-1}
                  >
                    {showCloudKey ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
                <input
                  type="text"
                  value={cloudRoomInput}
                  onChange={(e) => setCloudRoomInput(e.target.value)}
                  placeholder="Room Code (e.g. venue-bar-1)"
                  autoComplete="off"
                  className={inputCls}
                />
                <div className="relative">
                  <input
                    type={showCloudPass ? 'text' : 'password'}
                    value={cloudPassInput}
                    onChange={(e) => setCloudPassInput(e.target.value)}
                    placeholder="Room Passphrase"
                    autoComplete="off"
                    className={`${inputCls} pr-12`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowCloudPass((v) => !v)}
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-gray-400 transition-colors hover:text-gray-700 focus:outline-none focus-visible:text-teal-600 dark:hover:text-white"
                    aria-label={showCloudPass ? 'Hide passphrase' : 'Show passphrase'}
                    tabIndex={-1}
                  >
                    {showCloudPass ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>

                {supabaseConfig.enabled ? (
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleSyncNow}
                      disabled={syncStatus === 'syncing'}
                      className={`${primaryBtn} flex-1 py-2.5 text-sm disabled:opacity-60`}
                    >
                      <RefreshCw size={16} className={syncStatus === 'syncing' ? 'animate-spin' : ''} />
                      {syncStatus === 'syncing' ? 'Syncing…' : 'Sync Now'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDisconnectSupabase}
                      className="rounded-xl border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
                    >
                      Disconnect
                    </button>
                  </div>
                ) : (
                  <button type="submit" className={`${primaryBtn} mt-1 w-full py-2.5 text-sm`}>
                    <Cloud size={16} />
                    Connect &amp; Sync
                  </button>
                )}
              </form>
            </div>

            <div className="my-5 border-t border-gray-200 dark:border-gray-700" />

            {/* Download all users (encrypted) + help */}
            <div className="flex gap-2">
              <button
                onClick={() => { setEncryptError(''); setShowEncryptPrompt(true); }}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white px-5 py-3 font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
              >
                <Download size={18} />
                Download All Users Data
              </button>
              <button
                onClick={() => setShowEncryptHelp(true)}
                className="inline-flex shrink-0 items-center justify-center rounded-xl border border-gray-300 bg-white px-3 text-gray-500 transition-colors hover:bg-gray-50 hover:text-gray-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white"
                title="How encryption works"
                aria-label="How encryption works"
              >
                <HelpCircle size={20} />
              </button>
            </div>

            <button
              onClick={() => { setImportError(''); setImportSuccess(''); setShowImport(true); }}
              className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white px-5 py-3 font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
            >
              <Upload size={18} />
              Import Backup
            </button>

            <div className="my-5 border-t border-gray-200 dark:border-gray-700" />

            <div className="space-y-2">
              <button
                onClick={() => setResetConfirm('defaults')}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white px-5 py-3 font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
              >
                <RotateCcw size={18} />
                Reset to Defaults
              </button>
              <button
                onClick={() => setResetConfirm('data')}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-red-300 bg-white px-5 py-3 font-medium text-red-700 transition-colors hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:border-red-800/70 dark:bg-gray-900 dark:text-red-400 dark:hover:bg-red-900/20"
              >
                <Trash2 size={18} />
                Reset Data
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset confirmation */}
      {resetConfirm && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-900/50 p-4 backdrop-blur-sm"
          onClick={() => setResetConfirm(null)}
        >
          <div className={`${modalCard} w-full max-w-sm p-6`} onClick={(e) => e.stopPropagation()}>
            <div className="mb-5 flex gap-3">
              <AlertTriangle
                className={`mt-0.5 shrink-0 ${resetConfirm === 'data' ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}
                size={22}
              />
              <div>
                <h2 className="font-serif text-xl font-semibold text-gray-900 dark:text-white">
                  {resetConfirm === 'data' ? 'Reset all data?' : 'Reset settings to defaults?'}
                </h2>
                <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
                  {resetConfirm === 'data'
                    ? 'This permanently deletes all users and their records. This cannot be undone.'
                    : `Waiting time, thresholds and default drink will return to their defaults (${DEFAULT_WAITING_MINUTES} min, ${DEFAULT_ALMOST_READY_PCT}% / ${DEFAULT_CONFIRM_PCT}%, ${DEFAULT_DRINK_AMOUNT} drink).`}
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setResetConfirm(null)}
                className="flex-1 rounded-xl border border-gray-300 bg-white px-5 py-3 font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
              >
                Cancel
              </button>
              {resetConfirm === 'data' ? (
                <button
                  onClick={handleResetData}
                  className="inline-flex flex-1 items-center justify-center rounded-xl bg-red-600 px-5 py-3 font-medium text-white transition-colors hover:bg-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-100 dark:focus-visible:ring-offset-gray-950"
                >
                  Delete all
                </button>
              ) : (
                <button onClick={handleResetDefaults} className={`${primaryBtn} flex-1`}>
                  Reset
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* "Add another drink?" confirmation */}
      {showConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/40 p-4 backdrop-blur-sm"
          onClick={cancelConfirm}
        >
          <div className={`${modalCard} w-full max-w-sm p-6`} onClick={(e) => e.stopPropagation()}>
            <div className="mb-5 flex gap-3">
              <AlertTriangle className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" size={22} />
              <div>
                <h2 className="font-serif text-xl font-semibold text-gray-900 dark:text-white">Add another drink?</h2>
                <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
                  It's recommended to wait until <span className="font-medium text-gray-900 dark:text-gray-100">{nextAllowedTime}</span> (about {waitingTimeNeeded} min from now) before the next drink.
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                onClick={cancelConfirm}
                className="flex-1 rounded-xl border border-gray-300 bg-white px-5 py-3 font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
              >
                No
              </button>
              <button onClick={commitRecord} className={`${primaryBtn} flex-1`}>
                Yes, add
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Encrypt & download passphrase prompt */}
      {showEncryptPrompt && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-900/50 p-4 backdrop-blur-sm"
          onClick={cancelEncrypt}
        >
          <div className={`${modalCard} w-full max-w-sm p-6`} onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-serif text-xl font-semibold text-gray-900 dark:text-white">Encrypt &amp; download</h2>
              <button
                onClick={cancelEncrypt}
                className="-m-2 rounded-lg p-2 text-gray-400 transition-colors hover:text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:hover:text-white"
                aria-label="Close"
              >
                <X size={22} />
              </button>
            </div>
            <p className="mb-3 text-sm text-gray-600 dark:text-gray-300">
              Enter a passphrase. Your full dataset is encrypted with it (AES-256-GCM) for backup/transfer to another device. You'll need this exact passphrase to restore it — it cannot be recovered.
            </p>
            <form onSubmit={(e) => { e.preventDefault(); handleEncryptDownload(); }} className="space-y-3">
              <div className="relative">
                <input
                  type={showPass1 ? 'text' : 'password'}
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Passphrase"
                  autoComplete="new-password"
                  className={`${inputCls} pr-12`}
                />
                <button
                  type="button"
                  onClick={() => setShowPass1((v) => !v)}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-gray-400 transition-colors hover:text-gray-700 focus:outline-none focus-visible:text-teal-600 dark:hover:text-white"
                  aria-label={showPass1 ? 'Hide passphrase' : 'Show passphrase'}
                  tabIndex={-1}
                >
                  {showPass1 ? <EyeOff size={20} /> : <Eye size={20} />}
                </button>
              </div>
              <div className="relative">
                <input
                  type={showPass2 ? 'text' : 'password'}
                  value={passphraseConfirm}
                  onChange={(e) => setPassphraseConfirm(e.target.value)}
                  placeholder="Confirm passphrase"
                  autoComplete="new-password"
                  className={`${inputCls} pr-12`}
                />
                <button
                  type="button"
                  onClick={() => setShowPass2((v) => !v)}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-gray-400 transition-colors hover:text-gray-700 focus:outline-none focus-visible:text-teal-600 dark:hover:text-white"
                  aria-label={showPass2 ? 'Hide passphrase' : 'Show passphrase'}
                  tabIndex={-1}
                >
                  {showPass2 ? <EyeOff size={20} /> : <Eye size={20} />}
                </button>
              </div>
              {encryptError && <p className="text-sm text-red-600 dark:text-red-400">{encryptError}</p>}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={cancelEncrypt}
                  className="flex-1 rounded-xl border border-gray-300 bg-white px-5 py-3 font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
                >
                  Cancel
                </button>
                <button type="submit" disabled={encryptBusy} className={`${primaryBtn} flex-1 disabled:opacity-60`}>
                  {encryptBusy ? 'Encrypting…' : 'Encrypt & Download'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Import backup */}
      {showImport && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-900/50 p-4 backdrop-blur-sm"
          onClick={cancelImport}
        >
          <div className={`${modalCard} w-full max-w-sm p-6`} onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-serif text-xl font-semibold text-gray-900 dark:text-white">Import backup</h2>
              <button
                onClick={cancelImport}
                className="-m-2 rounded-lg p-2 text-gray-400 transition-colors hover:text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:hover:text-white"
                aria-label="Close"
              >
                <X size={22} />
              </button>
            </div>
            <p className="mb-3 text-sm text-gray-600 dark:text-gray-300">
              Choose an encrypted backup file and enter its passphrase. User names are normalized to lowercase on import.
            </p>
            <div className="mb-3">
              <div className="inline-flex rounded-xl border border-gray-200 bg-gray-100 p-1 dark:border-gray-700 dark:bg-gray-900">
                {[{ key: 'merge', label: 'Merge' }, { key: 'replace', label: 'Replace' }].map(({ key, label }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setImportMode(key)}
                    className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                      importMode === key
                        ? 'bg-white text-teal-700 shadow-sm dark:bg-gray-700 dark:text-teal-300'
                        : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                {importMode === 'merge'
                  ? 'Adds imported users to the current data; exact duplicate records are skipped.'
                  : 'Deletes all current data first, then loads only the imported data.'}
              </p>
            </div>
            <form onSubmit={(e) => { e.preventDefault(); handleImport(); }} className="space-y-3">
              <input
                type="file"
                accept=".json,application/json"
                onChange={(e) => { setImportFile(e.target.files && e.target.files[0] ? e.target.files[0] : null); setImportError(''); setImportSuccess(''); }}
                className="block w-full text-sm text-gray-600 file:mr-3 file:rounded-lg file:border-0 file:bg-teal-700 file:px-4 file:py-2 file:font-medium file:text-white hover:file:bg-teal-800 dark:text-gray-300 dark:file:bg-teal-600 dark:hover:file:bg-teal-500"
              />
              <input
                type="password"
                value={importPassphrase}
                onChange={(e) => setImportPassphrase(e.target.value)}
                placeholder="Passphrase"
                autoComplete="off"
                className={inputCls}
              />
              {importError && <p className="text-sm text-red-600 dark:text-red-400">{importError}</p>}
              {importSuccess && <p className="text-sm text-green-700 dark:text-green-400">{importSuccess}</p>}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={cancelImport}
                  className="flex-1 rounded-xl border border-gray-300 bg-white px-5 py-3 font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
                >
                  {importSuccess ? 'Done' : 'Cancel'}
                </button>
                <button type="submit" disabled={importBusy} className={`${primaryBtn} flex-1 disabled:opacity-60`}>
                  {importBusy ? 'Importing…' : 'Import'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Encryption help */}
      {showEncryptHelp && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-900/50 p-4 backdrop-blur-sm"
          onClick={() => setShowEncryptHelp(false)}
        >
          <div className={`${modalCard} max-h-[85vh] w-full max-w-lg overflow-y-auto p-6`} onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-serif text-xl font-semibold text-gray-900 dark:text-white">How the encryption works</h2>
              <button
                onClick={() => setShowEncryptHelp(false)}
                className="-m-2 rounded-lg p-2 text-gray-400 transition-colors hover:text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:hover:text-white"
                aria-label="Close"
              >
                <X size={22} />
              </button>
            </div>
            <div className="space-y-3 text-sm text-gray-600 dark:text-gray-300">
              <p>The export is your full dataset (all users and records) as JSON, encrypted with a passphrase you choose, using the browser's built-in Web Crypto API. The file is encrypted-only — it contains no readable data, just the cipher parameters and ciphertext.</p>
              <ul className="list-disc space-y-1 pl-5">
                <li>Cipher: <span className="font-medium text-gray-900 dark:text-gray-100">AES-256-GCM</span> (authenticated encryption).</li>
                <li>Key derivation: <span className="font-medium text-gray-900 dark:text-gray-100">PBKDF2-SHA256</span>, {PBKDF2_ITERATIONS.toLocaleString()} iterations, with a random 16-byte salt.</li>
                <li>A fresh random 12-byte IV is generated for every export.</li>
              </ul>
              <p>
                The downloaded <code className="rounded bg-gray-100 px-1 dark:bg-gray-700">.json</code> file stores
                {' '}<code className="rounded bg-gray-100 px-1 dark:bg-gray-700">algorithm</code>,
                {' '}<code className="rounded bg-gray-100 px-1 dark:bg-gray-700">kdf</code>,
                {' '}<code className="rounded bg-gray-100 px-1 dark:bg-gray-700">iterations</code>,
                {' '}<code className="rounded bg-gray-100 px-1 dark:bg-gray-700">salt</code>,
                {' '}<code className="rounded bg-gray-100 px-1 dark:bg-gray-700">iv</code>, and
                {' '}<code className="rounded bg-gray-100 px-1 dark:bg-gray-700">ciphertext</code> (salt, iv and ciphertext are base64).
                The passphrase itself is never stored — keep it safe, it cannot be recovered.
              </p>
              <p className="font-medium text-gray-900 dark:text-gray-100">To decrypt (Node.js):</p>
              <pre className="overflow-x-auto rounded-lg bg-gray-900 p-3 text-xs leading-relaxed text-gray-100">{DECRYPT_SNIPPET}</pre>
              <p>Replace <code className="rounded bg-gray-100 px-1 dark:bg-gray-700">YOUR_PASSPHRASE</code> and the input filename, then run it with Node. It writes <code className="rounded bg-gray-100 px-1 dark:bg-gray-700">decrypted.json</code> — the full dataset, ready to import.</p>
            </div>
          </div>
        </div>
      )}

      {/* Supabase setup help */}
      {showSupabaseHelp && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-900/50 p-4 backdrop-blur-sm"
          onClick={() => setShowSupabaseHelp(false)}
        >
          <div className={`${modalCard} max-h-[85vh] w-full max-w-lg overflow-y-auto p-6`} onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-serif text-xl font-semibold text-gray-900 dark:text-white">Supabase Cloud Sync setup</h2>
              <button
                onClick={() => setShowSupabaseHelp(false)}
                className="-m-2 rounded-lg p-2 text-gray-400 transition-colors hover:text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:hover:text-white"
                aria-label="Close"
              >
                <X size={22} />
              </button>
            </div>
            <div className="space-y-3 text-sm text-gray-600 dark:text-gray-300">
              <ol className="list-decimal space-y-1.5 pl-5">
                <li>Open your Supabase project&apos;s <span className="font-medium text-gray-900 dark:text-gray-100">SQL Editor</span> and run the setup script below.</li>
                <li>Copy your <span className="font-medium text-gray-900 dark:text-gray-100">Project URL</span> and <span className="font-medium text-gray-900 dark:text-gray-100">Publishable / Anon Key</span> from <span className="font-medium text-gray-900 dark:text-gray-100">Project Settings → API Keys</span>.</li>
                <li>Paste those into Settings along with a shared <span className="font-medium text-gray-900 dark:text-gray-100">Room Code</span> and <span className="font-medium text-gray-900 dark:text-gray-100">Passphrase</span> on every device you want to sync.</li>
              </ol>
              <div className="flex items-center justify-between pt-1">
                <span className="font-medium text-gray-900 dark:text-gray-100">SQL setup script</span>
                <button
                  type="button"
                  onClick={handleCopySql}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
                >
                  {sqlCopied ? <Check size={14} className="text-teal-600 dark:text-teal-400" /> : <Copy size={14} />}
                  {sqlCopied ? 'Copied!' : 'Copy SQL'}
                </button>
              </div>
              <pre className="max-h-72 overflow-auto rounded-lg bg-gray-900 p-3 text-xs leading-relaxed text-gray-100">{SUPABASE_SETUP_SQL}</pre>
            </div>
          </div>
        </div>
      )}

      {renameTarget && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-900/50 p-4 backdrop-blur-sm"
          onClick={() => setRenameTarget(null)}
        >
          <form onSubmit={handleRenameUser} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="rename-user-title" className={`${modalCard} w-full max-w-sm p-6`}>
            <h2 id="rename-user-title" className="font-serif text-xl font-semibold text-gray-900 dark:text-white">Edit name</h2>
            <input
              type="text"
              value={renameInput}
              onChange={(e) => { setRenameInput(e.target.value); setRenameError(''); }}
              onFocus={(e) => e.target.select()}
              autoFocus
              aria-label="New name"
              className={`${inputCls} mt-3`}
            />
            {renameError && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{renameError}</p>}
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="flex-1 rounded-xl border border-gray-300 px-5 py-3 font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
              >
                Cancel
              </button>
              <button type="submit" disabled={!renameInput.trim()} className={`${primaryBtn} flex-1 disabled:opacity-50`}>
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {deleteTarget && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-gray-900/50 p-4 backdrop-blur-sm"
          onClick={() => setDeleteTarget(null)}
        >
          <div onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="delete-user-title" className={`${modalCard} w-full max-w-sm p-6`}>
            <h2 id="delete-user-title" className="font-serif text-xl font-semibold text-gray-900 break-words dark:text-white">
              Delete {deleteTarget}?
            </h2>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              This permanently removes the name and all of its records{supabaseConfig.enabled ? ' from every synced device' : ''}. It can&apos;t be undone.
            </p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="flex-1 rounded-xl border border-gray-300 px-5 py-3 font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteUser}
                className="flex-1 rounded-xl bg-red-600 px-5 py-3 font-medium text-white hover:bg-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="p-4 sm:p-8">
        <div className={`mx-auto ${hasRecords ? 'max-w-md md:max-w-4xl' : 'max-w-md'}`}>
          {/* Header */}
          <header className="mb-8 flex items-start justify-between gap-3 border-b border-gray-200 pb-5 dark:border-gray-800">
            <div>
              <p className="text-xs font-medium uppercase tracking-[0.2em] text-teal-700 dark:text-teal-400">Beverage Monitoring</p>
              <h1 className="mt-1 font-serif text-3xl font-semibold tracking-tight text-gray-900 sm:text-4xl dark:text-white">
                Alcohol Tracker
              </h1>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {supabaseConfig.enabled && (
                <button
                  type="button"
                  onClick={() => setShowConfig(true)}
                  className={`inline-flex max-w-[10.5rem] items-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                    syncStatus === 'error'
                      ? 'border-red-300 bg-red-50 text-red-700 hover:bg-red-100 dark:border-red-800/70 dark:bg-red-900/25 dark:text-red-300 dark:hover:bg-red-900/40'
                      : 'border-teal-700/25 bg-teal-50 text-teal-800 hover:bg-teal-100 dark:border-teal-500/30 dark:bg-teal-900/30 dark:text-teal-200 dark:hover:bg-teal-900/50'
                  }`}
                  title={syncStatus === 'error' ? syncError : `Cloud Sync: ${supabaseConfig.roomCode}`}
                >
                  {syncStatus === 'error' ? (
                    <CloudOff size={14} className="shrink-0" aria-hidden="true" />
                  ) : syncStatus === 'syncing' ? (
                    <RefreshCw size={14} className="shrink-0 animate-spin" aria-hidden="true" />
                  ) : (
                    <Cloud size={14} className="shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">
                    {syncStatus === 'error'
                      ? 'Sync error'
                      : syncStatus === 'syncing'
                        ? 'Syncing…'
                        : `Synced · ${supabaseConfig.roomCode}`}
                  </span>
                </button>
              )}
              <button
                type="button"
                hidden={!canInstall}
                onClick={handleInstallClick}
                className={`${canInstall ? 'inline-flex' : 'hidden'} items-center gap-1.5 rounded-xl border border-teal-700/25 bg-teal-50 px-3 py-2 text-sm font-medium text-teal-800 transition-colors hover:bg-teal-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 aria-disabled:opacity-60 dark:border-teal-500/30 dark:bg-teal-900/30 dark:text-teal-200 dark:hover:bg-teal-900/50`}
              >
                <Download size={16} aria-hidden="true" />
                Install
              </button>
              <button
                onClick={() => setShowConfig(true)}
                className="-m-1 shrink-0 rounded-xl p-3 text-gray-500 transition-colors hover:bg-gray-200 hover:text-gray-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white"
                title="Settings"
                aria-label="Open settings"
              >
                <Settings size={24} />
              </button>
            </div>
          </header>
          <p role="status" className="sr-only">{installStatus}</p>

          <div className={hasRecords ? 'md:grid md:grid-cols-2 md:gap-6 md:items-start' : ''}>
            {/* Controls column */}
            <div>
              <DefaultDrinkControl value={defaultDrink} onChange={handleDefaultDrinkChange} />
              <button type="button" onClick={() => handleQuickStart()} className={`${primaryBtn} mb-6 w-full`}>
                <Clock size={18} aria-hidden="true" />
                Quick start new guest · {defaultDrinkLabel}
              </button>

              {/* Quick name selector: A–Z filter + tappable name chips */}
              {allUserIds.length > 0 && (
                <div className="mb-6">
                  <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">Select a name</h2>
                  <div className="flex gap-1 overflow-x-auto -mx-1 px-1 py-1">
                    {letterTabs.map((letter) => (
                      <button
                        key={letter}
                        type="button"
                        onClick={() => setSelectedLetter(letter)}
                        className={`shrink-0 min-w-[2.5rem] rounded-lg px-2 py-2 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                          selectedLetter === letter
                            ? 'bg-teal-700 text-white dark:bg-teal-600'
                            : 'border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'
                        }`}
                      >
                        {letter === 'all' ? 'All' : letter}
                      </button>
                    ))}
                  </div>
                  <div className="mt-1 flex max-h-56 flex-wrap gap-2 overflow-y-auto -mx-1 px-1 py-1">
                    {filteredUserIds.map((name) => (
                      <button
                        key={name}
                        type="button"
                        onClick={() => handleSearch(name)}
                        className={`rounded-xl px-3 py-2 text-base transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                          currentUser === name
                            ? 'bg-teal-700 text-white dark:bg-teal-600'
                            : 'border border-gray-200 bg-white text-gray-700 hover:border-teal-400 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200 dark:hover:border-teal-500'
                        }`}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* User ID Input with Autocomplete */}
              <div className="relative mb-6">
                <form
                  onSubmit={(e) => { e.preventDefault(); document.activeElement?.blur(); handleSearch(); }}
                  className="flex items-stretch gap-2"
                >
                  <input
                    type="text"
                    value={userId}
                    onChange={(e) => { setUserId(e.target.value); setIsInputActive(true); }}
                    onFocus={(e) => { e.target.select(); setIsInputActive(true); }}
                    onBlur={() => setIsInputActive(false)}
                    placeholder="Search or add a name"
                    aria-label="Search or add a name"
                    autoComplete="off"
                    autoCapitalize="none"
                    enterKeyHint="search"
                    className={inputCls}
                  />
                  <button type="submit" className={`${primaryBtn} shrink-0`}>
                    Search
                  </button>
                </form>

                {typedNewId && (
                  <div className="mt-2 space-y-2">
                    <button type="button" onClick={() => handleQuickStart(typedNewId)} className={`${primaryBtn} w-full`}>
                      <Clock size={18} className="shrink-0" aria-hidden="true" />
                      <span className="min-w-0 break-words">Add {typedNewId} · track {defaultDrinkLabel}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCreateUser}
                      className="w-full rounded-xl border border-gray-300 bg-white px-5 py-3 font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
                    >
                      Add name only
                    </button>
                  </div>
                )}

                {/* Suggestions dropdown */}
                {suggestions.length > 0 && isInputActive && (
                  <div
                    onMouseDown={(e) => e.preventDefault() /* keep focus so the tap registers */}
                    className="absolute z-10 mt-1 max-h-64 w-full overflow-y-auto rounded-xl border border-gray-200 bg-white shadow-lg dark:border-gray-700 dark:bg-gray-800"
                  >
                    {suggestions.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        className="block w-full break-words text-left px-4 py-3 text-gray-800 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-gray-700"
                        onClick={() => handleSuggestionClick(suggestion)}
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Green confirmation — only right after clicking Add Record */}
              {currentUser && justRecorded && withinWaitWindow && (
                <div className="mb-6 flex gap-3 rounded-2xl border border-green-200 bg-green-50 p-4 text-green-800 dark:border-green-800/70 dark:bg-green-900/25 dark:text-green-200">
                  <CheckCircle2 className="mt-0.5 shrink-0" size={20} />
                  <div>
                    <p className="font-semibold">Amount recorded for <span className="text-lg">{currentUser}</span></p>
                    <p className="text-sm opacity-90">
                      The next drink can be taken at <span className="font-medium">{nextAllowedTime}</span> (about {waitingTimeNeeded} min from now).
                    </p>
                  </div>
                </div>
              )}

              {/* Wait warning when viewing an existing user within the waiting window */}
              {currentUser && !justRecorded && withinWaitWindow && (
                isAlmostReady ? (
                  <div className="mb-6 flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900 dark:border-amber-700/60 dark:bg-amber-900/25 dark:text-amber-200">
                    <Clock className="mt-0.5 shrink-0" size={20} />
                    <div>
                      <p className="font-semibold">Almost ready</p>
                      <p className="text-sm opacity-90">
                        About {waitingTimeNeeded} min left — the next drink can be taken at <span className="font-medium">{nextAllowedTime}</span>.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="mb-6 flex gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-red-800 dark:border-red-800/70 dark:bg-red-900/25 dark:text-red-200">
                    <AlertTriangle className="mt-0.5 shrink-0" size={20} />
                    <div>
                      <p className="font-semibold">Please wait</p>
                      <p className="text-sm opacity-90">
                        About {waitingTimeNeeded} more minutes — the next drink can be taken at <span className="font-medium">{nextAllowedTime}</span>.
                      </p>
                    </div>
                  </div>
                )
              )}

              {/* Add Record Form */}
              {currentUser && (
                <div className={`${card} mb-6 p-5`}>
                  <h2 className="mb-3 flex flex-wrap items-center gap-x-1.5 font-serif text-xl font-semibold text-gray-900 dark:text-white">
                    Add record
                    <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                      <span className="min-w-0 break-words font-sans text-base font-normal text-gray-500 dark:text-gray-400">· {currentUser}</span>
                      <button
                        type="button"
                        onClick={openRename}
                        className="-my-2 shrink-0 rounded-lg p-2.5 text-gray-500 transition-colors hover:bg-gray-200 hover:text-gray-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-white"
                        title="Edit name"
                        aria-label={`Edit name ${currentUser}`}
                      >
                        <Pencil size={16} aria-hidden="true" />
                      </button>
                    </span>
                  </h2>
                  <form onSubmit={handleAddRecord} className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="number"
                      inputMode="decimal"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      placeholder="Amount (ml)"
                      min="0"
                      step="0.01"
                      className={`${inputCls} tabular-nums`}
                    />
                    <button type="submit" className={`${primaryBtn} shrink-0`}>
                      Add Record
                    </button>
                  </form>
                  <div className="mt-3 grid grid-cols-4 gap-2">
                    {AMOUNT_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setAmount(preset.toString())}
                        aria-pressed={parseFloat(amount) === preset}
                        className={`rounded-xl border py-2.5 text-base tabular-nums transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 ${
                          parseFloat(amount) === preset
                            ? 'border-teal-600 bg-teal-50 font-semibold text-teal-800 dark:border-teal-500 dark:bg-teal-900/40 dark:text-teal-200'
                            : 'border-gray-200 bg-gray-50 text-gray-700 hover:border-teal-400 hover:bg-white active:bg-gray-100 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:border-teal-500 dark:hover:bg-gray-800'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Data column */}
            <div>
              {/* Consumption Statistics */}
              {currentUser && records.length > 0 && (
                <div className={`${card} mb-6 p-5`}>
                  <h2 className="mb-4 font-serif text-xl font-semibold text-gray-900 dark:text-white">Statistics</h2>
                  <dl className="space-y-3">
                    <div className="flex items-baseline justify-between gap-4">
                      <dt className="text-gray-500 dark:text-gray-400">Total consumption</dt>
                      <dd className="font-medium tabular-nums text-gray-900 dark:text-gray-100">{totalConsumption.toFixed(2)} ml</dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-4">
                      <dt className="text-gray-500 dark:text-gray-400">Last 2 hours</dt>
                      <dd className="font-medium tabular-nums text-gray-900 dark:text-gray-100">{last2HoursConsumption.toFixed(2)} ml</dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-4">
                      <dt className="text-gray-500 dark:text-gray-400">Time since last drink</dt>
                      <dd className="font-medium text-gray-900 dark:text-gray-100">{formatElapsed(lastConsumptionTime)}</dd>
                    </div>
                  </dl>

                  {/* Last 6 hours, ml per 30-min window */}
                  <div className="mt-5 border-t border-gray-200 pt-4 dark:border-gray-700">
                    <p className="mb-2 text-sm font-medium text-gray-500 dark:text-gray-400">Last 6 hours</p>
                    {last6hTotal > 0 ? (
                      <ResponsiveContainer width="100%" height={110}>
                        <BarChart data={chartData} margin={{ top: 16, right: 6, bottom: 0, left: 6 }}>
                          <XAxis
                            dataKey="time"
                            tickLine={false}
                            axisLine={false}
                            interval={1}
                            tick={{ fontSize: 10, fill: axisColor }}
                          />
                          <Bar dataKey="ml" fill={barColor} radius={[3, 3, 0, 0]} maxBarSize={22} isAnimationActive={false}>
                            <LabelList
                              dataKey="ml"
                              position="top"
                              formatter={(v) => (v > 0 ? v : '')}
                              style={{ fontSize: 9, fill: axisColor }}
                            />
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    ) : (
                      <p className="text-sm text-gray-400 dark:text-gray-500">No consumption in the last 6 hours.</p>
                    )}
                  </div>
                </div>
              )}

              {/* Records Display */}
              {currentUser && records.length > 0 && (
                <div className={`${card} mb-6 p-5`}>
                  <h2 className="mb-3 font-serif text-xl font-semibold text-gray-900 dark:text-white">Records</h2>
                  <div className="md:max-h-[55vh] md:overflow-y-auto">
                    <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                      {[...records].reverse().map((record, index) => (
                        <li key={records.length - index} className="flex items-baseline justify-between gap-4 py-3">
                          <span className="font-medium tabular-nums text-gray-900 dark:text-gray-100">{record.amount.toFixed(2)} ml</span>
                          <span className="text-sm text-gray-500 dark:text-gray-400">{formatRecordTime(record.timestamp)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Delete the selected user — kept at the very bottom, below the records */}
          {currentUser && (
            <button
              type="button"
              onClick={() => setDeleteTarget(currentUser)}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-red-300 bg-red-50 px-5 py-3 font-medium text-red-700 transition-colors hover:bg-red-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:border-red-800/70 dark:bg-red-900/25 dark:text-red-300 dark:hover:bg-red-900/40"
            >
              <Trash2 size={18} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">Delete user {currentUser}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
