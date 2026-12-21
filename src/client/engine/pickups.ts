// Client pickups: draws paint pods, weapon pads, power-ups and jump pads; asks
// the server for a pickup when you walk over one you can use; applies what you
// got (paint, a weapon, a power-up timer) and shows other players' shields.
// Wired from game.ts: one constructor call, setMap() on a map change, update()
// per frame. It listens to the net itself.
import * as THREE from 'three';
import { WEAPONS } from '../../shared/constants';
import type { MapData } from '../../shared/map';
import {
  PICKUP_COLORS, PICKUP_NAMES, POD_SHARE, POWER, POWER_KINDS, inReach, isPower, pickupWeapon,
  type PickupKind, type PickupSpot, type PowerKind,
} from '../../shared/pickups';
import type { ServerMsg, Vec3 } from '../../shared/protocol';
import type { Game } from '../game';

type Buffs = Record<PowerKind, number>;
const none = (): Buffs => ({ speed: 0, double: 0, shield: 0 });
const LABEL: Record<PickupKind, string> = { pod: 'PAINT', dual: 'DUAL', launcher: 'SPLAT', speed: 'SPEED', double: '2× SPLAT', shield: 'SHIELD' };

interface Item { spot: PickupSpot; group: THREE.Group; spin: THREE.Object3D; upAt: number; askedAt: number }

export class Pickups {
  /** Your power-ups: server ms when each ends. */
  mine: Buffs = none();
  private items: Item[] = [];
  private root = new THREE.Group();
  private pads: Array<{ ring: THREE.Mesh; arrows: THREE.Mesh }> = [];
  private others = new Map<number, Buffs>();
  private bubbles = new Map<number, THREE.Mesh>();
  private disposables: Array<{ dispose(): void }> = [];
  private bubbleGeo = new THREE.SphereGeometry(1.05, 20, 14);
  private bubbleMat = new THREE.MeshBasicMaterial({ color: PICKUP_COLORS.shield, transparent: true, opacity: 0.22, depthWrite: false });
  private shownBuffs = '';

  constructor(private game: Game) {
    game.scene.add(this.root);
    this.setMap(game.map);
    game.net.on(m => this.onMsg(m));
  }

  setMap(map: MapData) {
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.root.clear();
    this.items = (map.pickups ?? []).map(spot => this.build(spot));
    this.pads = (map.pads ?? []).map(pad => this.buildPad(pad.min, pad.max));
    this.mine = none();
    this.others.clear();
  }

  // ----- meshes --------------------------------------------------------------

  private keep<T extends { dispose(): void }>(x: T): T { this.disposables.push(x); return x; }

  private build(spot: PickupSpot): Item {
    const color = new THREE.Color(PICKUP_COLORS[spot.kind]);
    const g = new THREE.Group();
    g.position.set(spot.p[0], spot.p[1], spot.p[2]);
    const glow = this.keep(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
    const base = new THREE.Mesh(this.keep(new THREE.RingGeometry(0.42, 0.55, 28)), glow);
    base.rotation.x = -Math.PI / 2; base.position.y = 0.03;
    g.add(base);
    const spin = new THREE.Group();
    spin.position.y = 0.75;
    const solid = this.keep(new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.55, roughness: 0.35 }));
    const dark = this.keep(new THREE.MeshStandardMaterial({ color: 0x23262e, roughness: 0.5, metalness: 0.4 }));
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(this.keep(geo), mat); m.position.set(x, y, z); spin.add(m); return m; };
    switch (spot.kind) {
      case 'pod':
        // a paint pod: a clear tube of balls with a cap
        add(new THREE.CylinderGeometry(0.12, 0.12, 0.42, 14), this.keep(new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, roughness: 0.1 })));
        for (let i = 0; i < 4; i++) add(new THREE.SphereGeometry(0.075, 10, 8), solid, 0, -0.15 + i * 0.1, 0);
        add(new THREE.CylinderGeometry(0.135, 0.135, 0.06, 14), dark, 0, 0.23, 0);
        break;
      case 'dual':
        for (const x of [-0.12, 0.12]) {
          add(new THREE.BoxGeometry(0.07, 0.09, 0.3), solid, x, 0, 0);
          add(new THREE.BoxGeometry(0.05, 0.16, 0.07), dark, x, -0.1, 0.08);
        }
        break;
      case 'launcher':
        add(new THREE.CylinderGeometry(0.11, 0.13, 0.75, 14).rotateX(Math.PI / 2), solid);
        add(new THREE.SphereGeometry(0.14, 14, 10), dark, 0, 0.12, 0.1);
        add(new THREE.BoxGeometry(0.06, 0.18, 0.08), dark, 0, -0.15, 0.12);
        break;
      default:
        // power-ups: a glowing orb with a soft halo
        add(new THREE.IcosahedronGeometry(0.22, 1), solid);
        add(new THREE.SphereGeometry(0.34, 16, 12), this.keep(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.18, depthWrite: false })));
    }
    g.add(spin);
    g.add(this.label(LABEL[spot.kind], PICKUP_COLORS[spot.kind], spot.kind === 'pod' ? 0.9 : 1.35));
    this.root.add(g);
    return { spot, group: g, spin, upAt: 0, askedAt: 0 };
  }

  /** A small word floating over a pickup, so the kids know what it is before they grab it. */
  private label(text: string, color: string, y: number): THREE.Sprite {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 64;
    const g = c.getContext('2d')!;
    g.font = 'bold 34px system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 7; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.strokeText(text, 128, 34);
    g.fillStyle = color; g.fillText(text, 128, 34);
    const tex = this.keep(new THREE.CanvasTexture(c));
    tex.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(this.keep(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false })));
    s.scale.set(1.2, 0.3, 1);
    s.position.y = y;
    return s;
  }

  private buildPad(min: Vec3, max: Vec3) {
    const cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2;
    const r = Math.min(max[0] - min[0], max[2] - min[2]) / 2;
    const color = new THREE.Color('#36e0ff');
    const disc = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(r, r * 1.08, 0.08, 28)), this.keep(new THREE.MeshStandardMaterial({ color: 0x1b2a38, emissive: color, emissiveIntensity: 0.35, roughness: 0.4, metalness: 0.5 })));
    disc.position.set(cx, min[1] + 0.04, cz);
    const ring = new THREE.Mesh(this.keep(new THREE.RingGeometry(r * 0.55, r * 0.75, 28)), this.keep(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide })));
    ring.rotation.x = -Math.PI / 2; ring.position.set(cx, min[1] + 0.09, cz);
    // an upward chevron so it reads as "this throws you up"
    const shape = new THREE.Shape([new THREE.Vector2(-0.3, -0.15), new THREE.Vector2(0, 0.15), new THREE.Vector2(0.3, -0.15), new THREE.Vector2(0.3, -0.02), new THREE.Vector2(0, 0.28), new THREE.Vector2(-0.3, -0.02)]);
    const arrows = new THREE.Mesh(this.keep(new THREE.ShapeGeometry(shape)), this.keep(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide })));
    arrows.position.set(cx, min[1] + 0.6, cz);
    this.root.add(disc, ring, arrows);
    return { ring, arrows };
  }

  // ----- net -------------------------------------------------------------------

  private onMsg(m: ServerMsg) {
    const g = this.game;
    switch (m.t) {
      case 'welcome':
        for (const it of this.items) it.upAt = 0;
        for (const [i, upAt] of m.items ?? []) if (this.items[i]) this.items[i].upAt = upAt;
        this.mine = none(); this.others.clear();
        // a reconnect keeps what the server says you hold; everyone's shields show
        for (const [id, speed, double, shield] of m.buffs ?? []) {
          if (id === m.id) this.mine = { speed, double, shield }; else this.others.set(id, { speed, double, shield });
        }
        for (const w of m.found ?? []) { g.weapons.give(w); g.onWeaponChange(); }
        break;
      case 'items':
        for (const it of this.items) it.upAt = 0;
        for (const [i, upAt] of m.items) if (this.items[i]) this.items[i].upAt = upAt;
        break;
      case 'map':
        for (const [i, upAt] of m.items) if (this.items[i]) this.items[i].upAt = upAt;
        break;
      case 'grab': {
        const it = this.items[m.spot];
        if (it) it.upAt = m.upAt;
        if (m.id === g.myId) this.take(m.kind);
        else {
          if (isPower(m.kind)) { const b = this.others.get(m.id) ?? none(); b[m.kind] = g.net.serverNow() + POWER[m.kind].ms; this.others.set(m.id, b); }
          const r = g.remotes.get(m.id);
          if (r) { const e = g.me.eye(); g.sfx.pickup(m.kind, Math.hypot(r.p[0] - e[0], r.p[2] - e[2])); }
        }
        break;
      }
      case 'hit':
        if (m.shield) {
          if (m.to === g.myId) { this.mine.shield = 0; g.sfx.shieldPop(0); g.hud.toast('SHIELD SAVED YOU', PICKUP_COLORS.shield); }
          else { const b = this.others.get(m.to); if (b) b.shield = 0; g.sfx.shieldPop(10); }
          if (m.from === g.myId) g.hud.toast('BLOCKED BY A SHIELD', PICKUP_COLORS.shield);
        }
        break;
      case 'spawn':
        if (m.id === g.myId) this.mine = none(); else this.others.delete(m.id);
        break;
      case 'kill':
        if (m.victim === g.myId) this.mine = none(); else this.others.delete(m.victim);
        break;
      case 'leave': this.others.delete(m.id); break;
    }
  }

  /** The server gave you a pickup. */
  private take(kind: PickupKind) {
    const g = this.game;
    const w = pickupWeapon(kind);
    if (kind === 'pod') g.weapons.addPaint(POD_SHARE);
    else if (w) { g.weapons.give(w); g.onWeaponChange(); }
    else if (isPower(kind)) this.mine[kind] = g.net.serverNow() + POWER[kind].ms;
    g.sfx.pickup(kind, 0);
    g.hud.toast(kind === 'pod' ? '+ PAINT' : w ? `${WEAPONS[w].name.toUpperCase()} · ${WEAPONS[w].slot === 4 ? 'key 4' : 'key 2'}` : PICKUP_NAMES[kind].toUpperCase(), PICKUP_COLORS[kind]);
  }

  /** Whether walking onto this pickup should take it (the client knows its own ammo). */
  private wants(kind: PickupKind): boolean {
    const wp = this.game.weapons;
    if (kind === 'pod') return wp.wantsPaint();
    const w = pickupWeapon(kind);
    if (w) return !wp.carried().includes(w) || wp.mag[w] + wp.reserve[w] < WEAPONS[w].mag + WEAPONS[w].reserve;
    return true;
  }

  // ----- frame -------------------------------------------------------------------

  update(dt: number, t: number) {
    const g = this.game;
    const now = g.net.serverNow();
    const feet = g.me.body.p;
    const pnow = performance.now();
    for (const it of this.items) {
      const up = it.upAt <= now;
      it.group.visible = up;
      if (!up) continue;
      it.spin.rotation.y += dt * 1.6;
      it.spin.position.y = 0.75 + Math.sin(t * 2.2 + it.spot.p[0]) * 0.08;
      if (g.me.alive && g.myId >= 0 && pnow - it.askedAt > 500 && inReach(feet, it.spot) && this.wants(it.spot.kind)) {
        it.askedAt = pnow;
        g.net.send({ t: 'grab', spot: this.items.indexOf(it) });
      }
    }
    for (const [i, p] of this.pads.entries()) {
      const k = (t * 1.3 + i * 0.37) % 1;
      p.ring.scale.setScalar(0.6 + k * 0.9);
      (p.ring.material as THREE.MeshBasicMaterial).opacity = 0.8 * (1 - k);
      p.arrows.position.y = p.arrows.userData.y0 ?? (p.arrows.userData.y0 = p.arrows.position.y);
      p.arrows.position.y += Math.sin(t * 4 + i) * 0.12;
      p.arrows.lookAt(g.camera.position.x, p.arrows.position.y, g.camera.position.z);
    }
    // your power-ups: speed feeds the physics; the HUD shows what is running
    g.me.speedMul = this.mine.speed > now ? POWER.speed.mul : 1;
    const chips = POWER_KINDS.filter(k => this.mine[k] > now).map(k => ({ label: PICKUP_NAMES[k], color: PICKUP_COLORS[k], left: Math.ceil((this.mine[k] - now) / 1000) }));
    const key = chips.map(c => `${c.label}${c.left}`).join('|');
    if (key !== this.shownBuffs) { this.shownBuffs = key; g.hud.setBuffs(chips); }
    // shields on other players: a bubble that follows them
    for (const [id, r] of g.remotes) {
      const on = r.alive && (this.others.get(id)?.shield ?? 0) > now;
      let b = this.bubbles.get(id);
      if (on && !b) { b = new THREE.Mesh(this.bubbleGeo, this.bubbleMat); this.bubbles.set(id, b); g.scene.add(b); }
      if (b) { b.visible = on; if (on) b.position.set(r.p[0], r.p[1] + 0.95, r.p[2]); }
    }
    for (const [id, b] of this.bubbles) if (!g.remotes.has(id)) { g.scene.remove(b); this.bubbles.delete(id); }
  }

  /** Double Splat running on you (the HUD crosshair can show it). */
  get doubled() { return this.mine.double > this.game.net.serverNow(); }
}
