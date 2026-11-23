import { vi } from 'vitest';

vi.hoisted(() => {
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  Object.assign(globalThis, {
    document: { createElement: () => ({ width: 128, height: 128, style: {}, getContext: () => ctx }) },
  });
});

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CHARACTERS, PLAYER } from '../src/shared/constants';
import { buildSkin, type SkinRig } from '../src/client/world/skins';

const NEW_IDS = ['crooner', 'clonk', 'biscuit'] as const;
const PRIOR = ['bot', 'slugger', 'bear', 'ghost', 'astro', 'chef'];

function under(obj: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = obj; p; p = p.parent) if (p === root) return true;
  return false;
}

/** Body and head only. The shared marker and the paint discs sit outside the player box on every skin. */
function bodyBox(rig: SkinRig): THREE.Box3 {
  const box = new THREE.Box3();
  rig.group.updateWorldMatrix(true, true);
  rig.group.traverse(obj => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || under(mesh, rig.gun)) return;
    if (mesh.geometry instanceof THREE.PlaneGeometry) return;
    box.union(new THREE.Box3().setFromObject(mesh));
  });
  return box;
}

function kitMeshes(rig: SkinRig): number {
  let n = 0;
  rig.group.traverse(obj => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || under(mesh, rig.gun)) return;
    if (mesh.geometry instanceof THREE.PlaneGeometry) return;
    n++;
  });
  return n;
}

function headHasUnlit(rig: SkinRig): boolean {
  let hit = false;
  rig.head.traverse(obj => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (mats.some(m => m instanceof THREE.MeshBasicMaterial)) hit = true;
  });
  return hit;
}

describe('new skins', () => {
  it('adds three characters with their own paint', () => {
    expect(CHARACTERS.map(c => c.id)).toEqual([...PRIOR, ...NEW_IDS]);
    const colors = CHARACTERS.map(c => c.color.toLowerCase());
    expect(new Set(colors).size).toBe(colors.length);
    for (const id of NEW_IDS) {
      const def = CHARACTERS.find(c => c.id === id)!;
      expect(def.name.length).toBeGreaterThan(0);
      expect(def.blurb.length).toBeGreaterThan(0);
    }
  });

  it('keeps each new body and head inside the shared player box', () => {
    const R = PLAYER.radius;
    const headY = PLAYER.height - PLAYER.headHeight;
    for (const id of NEW_IDS) {
      const rig = buildSkin(id);
      const box = bodyBox(rig);
      expect(box.min.x, `${id} min x`).toBeGreaterThanOrEqual(-R - 1e-3);
      expect(box.max.x, `${id} max x`).toBeLessThanOrEqual(R + 1e-3);
      expect(box.min.z, `${id} min z`).toBeGreaterThanOrEqual(-R - 1e-3);
      expect(box.max.z, `${id} max z`).toBeLessThanOrEqual(R + 1e-3);
      expect(box.min.y, `${id} min y`).toBeGreaterThanOrEqual(-1e-3);
      expect(box.max.y, `${id} max y`).toBeLessThanOrEqual(PLAYER.height + 1e-3);
      const head = new THREE.Box3().setFromObject(rig.head);
      expect(head.min.y, `${id} head`).toBeGreaterThanOrEqual(headY - 1e-3);
      expect(head.max.y, `${id} head`).toBeLessThanOrEqual(PLAYER.height + 1e-3);
      expect(head.max.x, `${id} head`).toBeLessThanOrEqual(R + 1e-3);
      expect(head.min.x, `${id} head`).toBeGreaterThanOrEqual(-R - 1e-3);
      rig.setCrouch(true);
      expect(rig.group.scale.y).toBeCloseTo(PLAYER.crouchHeight / PLAYER.height);
      rig.mark('#ff00ff');
      rig.mark(null);
    }
  });

  it('uses about as many draw calls as the skins already in the game', () => {
    const prior = Math.max(...PRIOR.map(id => kitMeshes(buildSkin(id))));
    for (const id of NEW_IDS) expect(kitMeshes(buildSkin(id)), id).toBeLessThanOrEqual(prior);
  });

  it('gives Crooner and Clonk ordinary lit faces, not glowing eyes', () => {
    expect(headHasUnlit(buildSkin('crooner'))).toBe(false);
    expect(headHasUnlit(buildSkin('clonk'))).toBe(false);
    expect(headHasUnlit(buildSkin('bear'))).toBe(true);
  });
});
