import { getDeviceId } from './deviceId';
import type { FieldStamp, Role } from '@/state/schema';

/**
 * Who is using this copy of the app.
 *
 * Not an account or a login — PhotoTrack has no server of its own to check
 * one against. It's a name that goes on every change and every comment, so
 * that across sites and time zones "QC ✓" always comes with "by whom, when",
 * and an executive's concern shows who raised it. Stored per machine in
 * localStorage: a few bytes, outside any project file.
 */

export interface Identity {
  name: string;
  role: Role;
}

const KEY = 'phototrack.identity';

type Listener = () => void;
const listeners = new Set<Listener>();
let cached: Identity | null | undefined;

export function getIdentity(): Identity | null {
  if (cached !== undefined) return cached;
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<Identity>) : null;
    cached =
      parsed && parsed.name
        ? {
            name: String(parsed.name),
            role: parsed.role === 'executive' ? 'executive' : parsed.role === 'admin' ? 'admin' : 'staff',
          }
        : null;
  } catch {
    cached = null;
  }
  return cached;
}

export function setIdentity(identity: Identity): void {
  cached = { name: identity.name.trim(), role: identity.role };
  try {
    localStorage.setItem(KEY, JSON.stringify(cached));
  } catch {
    // Private browsing can refuse; the name still applies for this session.
  }
  listeners.forEach((l) => l());
}

export function onIdentityChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The display name to stamp edits with. */
export const currentUserName = (): string => getIdentity()?.name ?? '';

/**
 * Maximum future peer drift (24 hours) absorbed into the local monotonic stamp
 * floor. Prevents a corrupt year-2099 timestamp in a hand-edited JSON file
 * from poisoning future stamps while seamlessly absorbing any real clock skew
 * between studio/remote Macs.
 */
const MAX_FUTURE_DRIFT_MS = 24 * 60 * 60 * 1000;
let lastStampTime = 0;

/** Advance the local monotonic clock floor when observing peer timestamps. */
export function observeStampTime(t: number | undefined | null): void {
  if (typeof t !== 'number' || !Number.isFinite(t) || t <= lastStampTime) return;
  if (t <= Date.now() + MAX_FUTURE_DRIFT_MS) {
    lastStampTime = Math.floor(t);
  }
}

/** Next monotonic timestamp (>= Date.now() and strictly > previous local stamps). */
export function nextMonotonicTime(): number {
  const wall = Date.now();
  const next = wall > lastStampTime ? wall : lastStampTime + 1;
  lastStampTime = next;
  return next;
}

/** A fresh edit stamp for "now, by me, on this machine". */
export function stampNow(at?: number): FieldStamp {
  const t = at !== undefined ? at : nextMonotonicTime();
  if (at === undefined) observeStampTime(t);
  const u = currentUserName();
  return u ? { t, d: getDeviceId(), u } : { t, d: getDeviceId() };
}

/**
 * Guarantee `base` strictly beats every previous stamp in `prevs` under
 * `isNewerStamp` (even if a peer's clock was arbitrarily far ahead).
 */
export function ensureNewerStamp(
  base: FieldStamp,
  ...prevs: Array<FieldStamp | null | undefined>
): FieldStamp {
  let minT = base.t;
  for (const p of prevs) {
    if (!p || typeof p.t !== 'number' || !Number.isFinite(p.t)) continue;
    if (p.t > minT || (p.t === minT && p.d >= base.d)) {
      minT = p.t + 1;
    }
  }
  if (minT === base.t) return base;
  observeStampTime(minT);
  return { ...base, t: minT };
}
