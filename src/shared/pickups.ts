// Pickups placed on the map: paint pods (ammo), weapon pads (found weapons) and
// power-ups. Shared so the server validates the same spots and timings the
// client draws. Plain data only.
import type { WeaponId } from './constants';
import type { Vec3 } from './protocol';

export type PowerKind = 'speed' | 'double' | 'shield';
export type PickupKind = 'pod' | 'launcher' | 'dual' | PowerKind;
export const POWER_KINDS: PowerKind[] = ['speed', 'double', 'shield'];

/** A pickup sitting on the floor at `p` (feet height). `id` is its index in MapData.pickups. */
export interface PickupSpot { p: Vec3; kind: PickupKind }

export const PICKUP = {
  /** Horizontal reach from the player's feet to the spot (m). */
  reach: 1.1,
  /** The server allows this much extra for lag. */
  slack: 1.6,
  /** ms until a taken spot is back. */
  respawnMs: { pod: 20_000, dual: 30_000, launcher: 45_000, speed: 40_000, double: 50_000, shield: 40_000 } as Record<PickupKind, number>,
} as const;

/** What a paint pod gives: this share of each weapon's full reserve, capped at the full reserve. */
export const POD_SHARE = 0.5;

export const POWER = {
  speed: { ms: 10_000, mul: 1.35 },
  double: { ms: 10_000, mul: 2 },
  /** Soaks up the next hit (any damage), or wears off. */
  shield: { ms: 30_000 },
} as const;

export const PICKUP_NAMES: Record<PickupKind, string> = {
  pod: 'Paint Pod', dual: 'Dual Sidearms', launcher: 'Splat Launcher',
  speed: 'Speed Boots', double: 'Double Splat', shield: 'Shield',
};

export const PICKUP_COLORS: Record<PickupKind, string> = {
  pod: '#ffd23b', dual: '#ffb300', launcher: '#ff3bd5', speed: '#36e0ff', double: '#ff4a2a', shield: '#7dff6a',
};

/** The weapon a pickup gives, if it is a weapon pad. */
export function pickupWeapon(k: PickupKind): WeaponId | null { return k === 'dual' || k === 'launcher' ? k : null; }
export function isPower(k: PickupKind): k is PowerKind { return (POWER_KINDS as string[]).includes(k); }

/** Jump pad: standing on the box `min..max` (feet inside it, on the ground) launches you at `v`. */
export interface JumpPad { min: Vec3; max: Vec3; v: Vec3 }

/** The pad under a player's feet, if any. */
export function padAt(pads: readonly JumpPad[] | undefined, p: Vec3): JumpPad | null {
  if (!pads) return null;
  for (const pad of pads) {
    if (p[0] >= pad.min[0] && p[0] <= pad.max[0] && p[2] >= pad.min[2] && p[2] <= pad.max[2] && p[1] >= pad.min[1] - 0.05 && p[1] <= pad.max[1]) return pad;
  }
  return null;
}

/** Horizontal distance from feet to a pickup, and whether the heights line up. */
export function inReach(feet: Vec3, spot: PickupSpot, reach: number = PICKUP.reach): boolean {
  return Math.hypot(feet[0] - spot.p[0], feet[2] - spot.p[2]) <= reach && Math.abs(feet[1] - spot.p[1]) < 1.4;
}
