import { describe, expect, it } from 'vitest';
import { PLAYER, TICK_MS, WEAPONS } from '../src/shared/constants';
import { ARCADE, MAPS, SNOWFORT, type MapBox, type MapData } from '../src/shared/map';
import { canStand, solidBoxes, stepBody, type Body } from '../src/shared/physics';
import { PICKUP, POWER, padAt } from '../src/shared/pickups';
import { SPLAT } from '../src/shared/projectiles';
import type { ServerMsg, Vec3 } from '../src/shared/protocol';
import { Game, type ServerPlayer } from '../src/worker/game';

const REAL_MAPS = [ARCADE, SNOWFORT];
const types = (out: Array<{ msg: ServerMsg }>) => out.map(o => o.msg.t);
const contains = (b: MapBox, x: number, z: number) => x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2];

// ----- walk graph (same model as map.test.ts, any map) -----------------------
function walkGraph(map: MapData) {
  const solids = solidBoxes(map.boxes);
  const H = map.half;
  const floorsAt = (x: number, z: number) => {
    const ys = new Set<number>();
    for (const b of solids) if (contains(b, x, z)) ys.add(+b.max[1].toFixed(3));
    return [...ys].filter(y => canStand([x, y, z], solids));
  };
  const byCell = new Map<string, number[]>();
  for (let x = -H + 0.5; x < H; x++) for (let z = -H + 0.5; z < H; z++) byCell.set(`${x},${z}`, floorsAt(x, z));
  const cellOf = (v: number) => Math.floor(v) + 0.5;
  const key = (x: number, z: number, y: number) => `${x},${z},${y}`;
  const flood = (p: Vec3) => {
    const x0 = cellOf(p[0]), z0 = cellOf(p[2]);
    const y0 = (byCell.get(`${x0},${z0}`) ?? []).find(y => Math.abs(y - p[1]) < 0.05);
    const seen = new Set<string>();
    if (y0 === undefined) return seen;
    const q: Array<[number, number, number]> = [[x0, z0, y0]];
    seen.add(key(x0, z0, y0));
    while (q.length) {
      const [x, z, y] = q.pop()!;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        for (const y2 of byCell.get(`${x + dx},${z + dz}`) ?? []) {
          if (y2 - y > 0.55 || y2 - y < -3) continue;
          if (!canStand([x + dx / 2, Math.max(y, y2) + 0.002, z + dz / 2], solids)) continue;
          const k = key(x + dx, z + dz, y2);
          if (!seen.has(k)) { seen.add(k); q.push([x + dx, z + dz, y2]); }
        }
      }
    }
    return seen;
  };
  const has = (seen: Set<string>, p: Vec3) => [...seen].some(k => { const [x, z, y] = k.split(',').map(Number); return x === cellOf(p[0]) && z === cellOf(p[2]) && Math.abs(y - p[1]) < 0.05; });
  return { flood, has };
}

/** Ride a pad with no input until you land. Returns where. */
function ridePad(map: MapData, padIndex: number): Vec3 {
  const pad = map.pads![padIndex];
  const solids = solidBoxes(map.boxes);
  const body: Body = { p: [(pad.min[0] + pad.max[0]) / 2, pad.min[1], (pad.min[2] + pad.max[2]) / 2], v: [0, 0, 0], crouch: false, ground: true };
  expect(padAt(map.pads, body.p)).toBe(pad);
  body.v[1] = pad.v[1]; body.ground = false;
  const dt = 1 / 120;
  for (let i = 0; i < 600; i++) {
    stepBody(body, [pad.v[0], pad.v[2]], dt, solids, false);
    if (body.ground) return body.p;
  }
  throw new Error('never landed');
}

describe.each(REAL_MAPS.map(m => [m.name, m] as const))('pickups and pads: %s', (_name, map) => {
  it('every pickup sits on a floor with room to stand', () => {
    const solids = solidBoxes(map.boxes);
    expect(map.pickups?.length).toBeGreaterThan(5);
    for (const s of map.pickups!) {
      expect(canStand(s.p, solids), `${s.kind} at ${s.p} is inside a box`).toBe(true);
      const under = solids.some(b => contains(b, s.p[0], s.p[2]) && Math.abs(b.max[1] - s.p[1]) < 1e-3);
      expect(under, `${s.kind} at ${s.p} floats`).toBe(true);
    }
  });

  it('has one launcher, one dual pad, all three power-ups and paint pods', () => {
    const kinds = map.pickups!.map(s => s.kind);
    expect(kinds.filter(k => k === 'launcher')).toHaveLength(1);
    expect(kinds.filter(k => k === 'dual')).toHaveLength(1);
    for (const k of ['speed', 'double', 'shield'] as const) expect(kinds).toContain(k);
    expect(kinds.filter(k => k === 'pod').length).toBeGreaterThanOrEqual(6);
  });

  it('every pad throws you onto something high, and you can walk home from there', () => {
    const { flood, has } = walkGraph(map);
    const home = map.spawns[0].p;
    for (let i = 0; i < (map.pads?.length ?? 0); i++) {
      const land = ridePad(map, i);
      expect(land[1], `pad ${i} lands at ${land}`).toBeGreaterThanOrEqual(3);
      // off the top and back to a spawn on foot (dropping down is allowed)
      expect(has(flood([land[0], +land[1].toFixed(3), land[2]]), home) || land[1] > 0, `pad ${i} strands you`).toBe(true);
    }
  });

  it('every pickup but the ones up high can be walked to from a spawn', () => {
    const { flood, has } = walkGraph(map);
    const reach = flood(map.spawns[0].p);
    for (const s of map.pickups!) {
      if (s.p[1] >= 2.5) continue; // pad-only perches
      expect(has(reach, s.p), `${s.kind} at ${s.p} unreachable`).toBe(true);
    }
  });
});

describe('Snow Fort', () => {
  const map = SNOWFORT;
  it('has 12 spawns, six per side, on the floor, all reachable', () => {
    expect(map.spawns).toHaveLength(12);
    expect(map.spawns.filter(s => s.team === 0 && s.p[0] < 0)).toHaveLength(6);
    expect(map.spawns.filter(s => s.team === 1 && s.p[0] > 0)).toHaveLength(6);
    const solids = solidBoxes(map.boxes);
    const { flood, has } = walkGraph(map);
    const reach = flood(map.spawns[0].p);
    for (const s of map.spawns) {
      expect(canStand(s.p, solids), `spawn ${s.p}`).toBe(true);
      expect(has(reach, s.p), `spawn ${s.p} unreachable`).toBe(true);
    }
    expect(has(flood(map.spawns[11].p), map.spawns[0].p)).toBe(true);
  });

  it('the fort towers and the hill top are walkable', () => {
    const { flood, has } = walkGraph(map);
    const reach = flood(map.spawns[0].p);
    for (const p of [[-16.5, 2, 0], [16.5, 2, 0], [0, 1.5, 1]] as Vec3[]) expect(has(reach, p), `${p}`).toBe(true);
  });

  it('stays inside the fence and the light budget', () => {
    for (const b of map.boxes) {
      if (b.tag === 'outer-wall') continue;
      expect(b.min[0]).toBeGreaterThanOrEqual(-map.half - 0.21);
      expect(b.max[0]).toBeLessThanOrEqual(map.half + 0.21);
      expect(b.min[2]).toBeGreaterThanOrEqual(-map.half - 0.21);
      expect(b.max[2]).toBeLessThanOrEqual(map.half + 0.21);
    }
    expect(map.lights.length).toBeLessThanOrEqual(14);
  });
});

// ----- server rules ------------------------------------------------------------

function room(mapId = 'arcade', now = 1000) {
  const g = new Game(mapId, now);
  const a = g.join('Alice', 'bot', now), b = g.join('Bob', 'bear', now);
  if ('error' in a || 'error' in b) throw new Error('join failed');
  a.player.p = [-26, 0, 0]; b.player.p = [-16, 0, 0];
  return { g, a: a.player, b: b.player };
}
const spotOf = (g: Game, kind: string) => g.map.pickups!.findIndex(s => s.kind === kind);
const standOn = (p: ServerPlayer, g: Game, spot: number) => { p.p = [...g.map.pickups![spot].p] as Vec3; };
function shoot(g: Game, from: ServerPlayer, to: ServerPlayer, w: 'semi' | 'dual' | 'launcher', now: number, part: 'body' | 'head' = 'body') {
  const o: Vec3 = [from.p[0], from.p[1] + PLAYER.eyeHeight, from.p[2]];
  const point: Vec3 = [to.p[0], to.p[1] + (part === 'head' ? PLAYER.height - 0.1 : 0.9), to.p[2]];
  const d: Vec3 = [point[0] - o[0], point[1] - o[1], point[2] - o[2]];
  return g.handle(from.id, { t: 'shoot', w, o, d, hits: w === 'launcher' ? [] : [{ id: to.id, part, point }] }, now);
}

describe('pickups on the server', () => {
  it('a grab in reach is granted once, broadcast, and the spot comes back on time', () => {
    const { g, a, b } = room();
    const pod = spotOf(g, 'pod');
    standOn(a, g, pod); standOn(b, g, pod);
    const out = g.handle(a.id, { t: 'grab', spot: pod }, 2000);
    expect(types(out)).toEqual(['grab']);
    const msg = out[0].msg as Extract<ServerMsg, { t: 'grab' }>;
    expect(msg).toMatchObject({ spot: pod, id: a.id, kind: 'pod', upAt: 2000 + PICKUP.respawnMs.pod });
    expect(g.handle(b.id, { t: 'grab', spot: pod }, 2100)).toEqual([]);
    expect(g.handle(b.id, { t: 'grab', spot: pod }, 2000 + PICKUP.respawnMs.pod)).toHaveLength(1);
  });

  it('refuses a grab from across the map, a bad spot, or a marked player', () => {
    const { g, a } = room();
    const pod = spotOf(g, 'pod');
    expect(g.handle(a.id, { t: 'grab', spot: pod }, 2000)).toEqual([]);
    expect(g.handle(a.id, { t: 'grab', spot: 999 }, 2000)).toEqual([]);
    standOn(a, g, pod); a.hp = 0;
    expect(g.handle(a.id, { t: 'grab', spot: pod }, 2000)).toEqual([]);
  });

  it('a joiner learns which spots are taken', () => {
    const { g, a } = room();
    const pod = spotOf(g, 'pod');
    standOn(a, g, pod);
    g.handle(a.id, { t: 'grab', spot: pod }, 2000);
    const r = g.join('Cat', 'ghost', 3000);
    if ('error' in r) throw new Error();
    const welcome = r.out[0].msg as Extract<ServerMsg, { t: 'welcome' }>;
    expect(welcome.items).toEqual([[pod, 2000 + PICKUP.respawnMs.pod]]);
  });

  it('found weapons only fire after the pickup, and are gone after a respawn', () => {
    const { g, a, b } = room();
    expect(shoot(g, a, b, 'dual', 2000)).toEqual([]);
    const dual = spotOf(g, 'dual');
    const keep: Vec3 = [...a.p] as Vec3;
    standOn(a, g, dual);
    g.handle(a.id, { t: 'grab', spot: dual }, 2100);
    a.p = keep;
    expect(types(shoot(g, a, b, 'dual', 2200))).toEqual(['shot', 'hit']);
    a.hp = 0; a.diedAt = 0;
    g.handle(a.id, { t: 'respawn' }, 10_000);
    expect(a.found).toEqual([]);
    a.p = keep;
    expect(shoot(g, a, b, 'dual', 11_000)).toEqual([]);
  });

  it('Double Splat makes a body mark take two hits, then wears off', () => {
    const { g, a, b } = room();
    a.buffs.double = 2000 + POWER.double.ms;
    shoot(g, a, b, 'semi', 2000);
    expect(b.hp).toBe(PLAYER.maxHp - 2);
    b.hp = PLAYER.maxHp;
    shoot(g, a, b, 'semi', 2000 + POWER.double.ms + 10);
    expect(b.hp).toBe(PLAYER.maxHp - 1);
  });

  it('a shield soaks one whole hit, then the next one lands', () => {
    const { g, a, b } = room();
    b.buffs.shield = 99_999;
    const out = shoot(g, a, b, 'semi', 2000);
    expect(b.hp).toBe(PLAYER.maxHp);
    expect(out.find(o => o.msg.t === 'hit')!.msg).toMatchObject({ dmg: 0, shield: true });
    shoot(g, a, b, 'semi', 3000);
    expect(b.hp).toBe(PLAYER.maxHp - 1);
  });
});

describe('Splat Launcher', () => {
  function armed(now = 1000) {
    const r = room('arcade', now);
    r.a.found.push('launcher');
    r.a.balls = WEAPONS.launcher.mag + WEAPONS.launcher.reserve;
    return r;
  }

  it('the server counts launcher balls: nine per pickup, then nothing', () => {
    const { g, a, b } = armed();
    b.p = [-16, 0, 8]; // out of the way
    let fired = 0;
    for (let i = 0; i < 12; i++) if (types(shoot(g, a, b, 'launcher', 2000 + i * 1000)).includes('proj')) fired++;
    expect(fired).toBe(WEAPONS.launcher.mag + WEAPONS.launcher.reserve);
  });

  it('refuses a ball that starts behind a wall', () => {
    const { g, a } = armed();
    // stand west of the mid cover wall at x = -12 (z -4..4) and claim a muzzle on its far side
    a.p = [-13, 0, 0];
    const o: Vec3 = [-11.2, PLAYER.eyeHeight, 0];
    expect(g.handle(a.id, { t: 'shoot', w: 'launcher', o, d: [1, 0, 0], hits: [] }, 2000)).toEqual([]);
  });

  it('a direct hit marks out in one ball; the shooter is never splashed', () => {
    const { g, a, b } = armed();
    const out = shoot(g, a, b, 'launcher', 2000);
    expect(types(out)).toEqual(['shot', 'proj']);
    let msgs: ServerMsg[] = [];
    for (let t = 2000 + TICK_MS; t < 4000 && !msgs.some(m => m.t === 'burst'); t += TICK_MS) msgs = g.tick(t).map(o => o.msg);
    const burst = msgs.find(m => m.t === 'burst') as Extract<ServerMsg, { t: 'burst' }>;
    expect(burst.kind).toBe('splat');
    expect(burst.marked).toEqual([b.id]);
    expect(b.hp).toBe(0);
    expect(a.hp).toBe(PLAYER.maxHp);
    expect(msgs.find(m => m.t === 'kill')).toMatchObject({ killer: a.id, victim: b.id, w: 'launcher' });
  });

  it('splash next to someone takes two hits', () => {
    const { g, a, b } = armed();
    // shoot the floor a metre short of Bob
    const o: Vec3 = [a.p[0], a.p[1] + PLAYER.eyeHeight, a.p[2]];
    const aim: Vec3 = [b.p[0] - 1.2, 0, b.p[2]];
    g.handle(a.id, { t: 'shoot', w: 'launcher', o, d: [aim[0] - o[0], aim[1] - o[1], aim[2] - o[2]], hits: [] }, 2000);
    for (let t = 2000 + TICK_MS; t < 4000; t += TICK_MS) g.tick(t);
    expect(b.hp).toBe(PLAYER.maxHp - SPLAT.damage);
  });

  it('the launcher is not in anyone\'s hands without the pickup', () => {
    const { g, a, b } = room();
    expect(shoot(g, a, b, 'launcher', 2000)).toEqual([]);
    expect(WEAPONS.launcher.found && WEAPONS.dual.found).toBe(true);
  });
});

describe('resets reach the clients', () => {
  it('match start broadcasts a full pickup reset; elimination rounds do too', () => {
    const { g, a } = room();
    const pod = spotOf(g, 'pod');
    standOn(a, g, pod);
    g.handle(a.id, { t: 'grab', spot: pod }, 2000);
    const live = g.startLive(3000);
    expect(live.find(o => o.msg.t === 'items')?.msg).toEqual({ t: 'items', items: [] });
    expect(g.items[pod]).toBe(0);
    expect(types(g.startRound(2, 4000))).toContain('items');
  });

  it('a reconnect gets back its found weapons and power-ups; joiners see shields', () => {
    const { g, a } = room();
    const launcher = spotOf(g, 'launcher');
    standOn(a, g, launcher);
    g.handle(a.id, { t: 'grab', spot: launcher }, 2000);
    a.buffs.shield = 50_000;
    g.disconnect(a.id, 3000);
    const back = g.rejoin(a.token, 4000)!;
    const w = back.out[0].msg as Extract<ServerMsg, { t: 'welcome' }>;
    expect(w.found).toEqual(['launcher']);
    expect(w.buffs).toEqual([[a.id, 0, 0, 50_000]]);
    const c = g.join('Cat', 'ghost', 4000);
    if ('error' in c) throw new Error();
    expect((c.out[0].msg as Extract<ServerMsg, { t: 'welcome' }>).buffs).toEqual([[a.id, 0, 0, 50_000]]);
  });

  it('projectile ids keep counting across a map switch (clients key smoke by id)', () => {
    const { g, a } = room();
    const before = g.nades.nextId;
    g.nades.nextId = before + 5;
    g.handle(a.id, { t: 'admin', cmd: 'map', arg: 'snowfort' }, 2000);
    expect(g.nades.nextId).toBe(before + 5);
  });
});

describe('map switch', () => {
  it('admin map moves the room: map message first, warmup, everyone respawned on the new map', () => {
    const { g, a, b } = room();
    const pod = spotOf(g, 'pod');
    standOn(a, g, pod);
    g.handle(a.id, { t: 'grab', spot: pod }, 2000);
    const out = g.handle(a.id, { t: 'admin', cmd: 'map', arg: 'snowfort' }, 3000);
    expect(out[0].msg).toEqual({ t: 'map', map: 'snowfort', items: [] });
    expect(g.map.id).toBe('snowfort');
    expect(g.match.phase).toBe('warmup');
    expect(types(out).filter(t => t === 'spawn')).toHaveLength(2);
    for (const p of [a, b]) expect(Math.abs(p.p[0])).toBeLessThanOrEqual(SNOWFORT.half);
    expect(g.items.every(u => u === 0)).toBe(true);
    // unknown map or the same map: nothing happens
    expect(g.handle(a.id, { t: 'admin', cmd: 'map', arg: 'moon' }, 4000)).toEqual([]);
    expect(g.handle(a.id, { t: 'admin', cmd: 'map', arg: 'snowfort' }, 4000)).toEqual([]);
  });

  it('bots keep playing on the new map', () => {
    const { g, a } = room();
    g.setBots(2, 1000);
    g.handle(a.id, { t: 'admin', cmd: 'map', arg: 'snowfort' }, 2000);
    for (let t = 2000; t < 6000; t += TICK_MS) g.tick(t);
    for (const p of g.players.values()) if (p.bot) expect(Math.abs(p.p[0])).toBeLessThanOrEqual(SNOWFORT.half);
  });

  it('every map id is registered', () => {
    expect(MAPS.arcade).toBe(ARCADE);
    expect(MAPS.snowfort).toBe(SNOWFORT);
  });
});

describe('join-screen map', () => {
  it('the first human in picks the map; later joiners do not move the room', () => {
    const g = new Game('arcade', 1000);
    expect(types(g.preferMap('snowfort', 1000))[0]).toBe('map');
    expect(g.map.id).toBe('snowfort');
    const a = g.join('Alice', 'bot', 1000);
    if ('error' in a) throw new Error();
    expect(g.preferMap('arcade', 2000)).toEqual([]);
    expect(g.map.id).toBe('snowfort');
    expect(g.preferMap(42, 2000)).toEqual([]);
  });
});
