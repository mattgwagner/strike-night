# STRIKE NIGHT — agent notes

Family browser paintball FPS for a family of five. Nobody dies: you get marked.
Live: https://strikenight.redleg.dev · Repo: mattgwagner/strike-night · Worker `strike-night` in the Red Leg Dev CF account.

## Stack
- Client: Vite 8 + TypeScript + three.js 0.186, no framework. DOM HUD. WebAudio synth SFX (no asset files).
- Server: Cloudflare Worker serving `dist/client` via ASSETS, `/api/room/<code>` → one `Room` Durable Object per room running the authoritative `Game` (`src/worker/game.ts`) at 20 Hz over WebSockets (hibernation API).
- Shared (`src/shared/`): `constants.ts` (weapons, player dims, characters, match rules), `protocol.ts` (wire messages), `map.ts` (box-world map data, `block()`/`box()`/`stairs()` helpers), `physics.ts` (AABB move-and-slide, rays, line of sight). **Both client and server import these; keep them free of DOM/three/workers types.**

## Commands
```
npm run dev          # vite + local workerd (the CF plugin runs the DO locally). Port 5190, or the next free one — read the log.
npm test             # vitest: tests/*.test.ts (physics, game + hits model, elim rounds, bots, projectiles, map)
npm run typecheck    # tsc for client AND worker (separate tsconfigs)
npm run build        # must pass before push
npm run deploy       # manual build + wrangler deploy. Normal path: push to main → Actions deploys (secret is set).
PLAYWRIGHT_DIR=~/.local/share/mise/installs/npm-playwright/latest/node_modules/playwright CHROMIUM=/usr/bin/chromium node e2e/two.mjs http://127.0.0.1:<port> e2e/out
```
`e2e/two.mjs` joins two headless browsers to a random room, walks one, has it mark the other out with three semi-marker clicks, prints the victim's hp after each (expect `[2,1,0]`) and screenshots both. Run it against the dev server before every push and against production after a deploy. Also: `e2e/fire.mjs` (paint fx, marked cam, pump scope), `e2e/nades.mjs` (grenades), `e2e/ui.mjs` (join, HUD, pause, scoreboards incl. elim), `e2e/scale.mjs` (rig scale after respawn), `e2e/nolock.mjs` (iPad-style soft lock, no Pointer Lock API).

## Architecture invariants
- Movement is client-authoritative with a server clamp (`Game.handle` input: max distance per tick, resync after 8 rejects). Hits are client-detected (`Weapons.fire` raycasts world + player boxes) and **server-validated** (`Game.validateHit`: alive, range, hit point near the server's idea of the target, line of sight through `bulletBoxes`). Keep both halves in sync when you change player size or weapon ranges.
- Everything collidable is an axis-aligned box in `MapData.boxes`. Ramps are `stairs()`. `nocollide` = visual only. `shootThrough` = blocks movement, not bullets. The renderer merges boxes by `mat` into one mesh each.
- Remote players render at `serverNow() - 100ms` interpolation. Local player renders immediately.
- `yaw 0` looks down -Z; `forward()` in physics.ts is the single source of truth for yaw/pitch → direction.
- Character meshes (`world/skins.ts`) must fit inside the PLAYER box; the head mesh sits in the top `PLAYER.headHeight` so what you see is what gets hit. Rig scale is set absolutely every frame (`setCrouch` owns `scale.y`); never scale the group multiplicatively.
- **Hits model.** `PLAYER.maxHp = 3` hits. `hp` on the wire is hits left. Damage = `round(WeaponDef.damage × (head ? headshot : 1))`: body mark 1, head mark 2, pump 3, hand tag 3 (instant out). Paint grenade `PAINT.damage = 1`. Change hits only in `constants.ts`; the HUD pips read `PLAYER.maxHp`.
- **Markers.** `WeaponId = 'tag' | 'pistol' | 'semi' | 'auto' | 'pump'` (renamed 2026-10-19 from knife/rifle/shotgun/sniper). Slot 1 = `PRIMARY_WEAPONS` (semi, auto, pump; `DEFAULT_PRIMARY` semi), slot 2 = pistol (sidearm marker), slot 3 = tag. All markers are hitscan, one ball per shot (`pellets: 1`). Only `pump` has `scope`.
- **Paint colour = the shooter's skin colour** (`CHARACTERS[].color`): ball streaks, player-hit bursts, wall splats (`Fx.decal`, 200 max, ~20 s), grenade bursts, and the splat disc on a marked rig (`SkinRig.mark`). Player-facing words are "mark/marked"; protocol names (`hp`, `kill`, `kills`, `deaths`) stay. `kill.nade = 'paint'` when a grenade made the mark (`applyDamage(..., w, nade)`).
- **Modes.** `ffa` (default for a new room), `tdm`, `elim`. `isTeamMode()` in protocol.ts is the one check for "two sides" (friendly fire, team spawns, bot targeting, grenade immunity); use it, not `=== 'tdm'`.
- **Elimination rounds** (`ELIM` in constants, `Game.tickRound` on the server). `match.round = { n, stage: 'freeze' | 'live' | 'over', winner?, why? }` and `match.endsAt` is the end of the current stage. Freeze 5 s (move, no shots/grenades: `Game.canAttack()`), live 2:30, a side with players and nobody standing loses (`why: 'wipe'`; both at once = draw, `winner: -1`), timeout gives the round to `ELIM.defenders` = team 1 (Day), 4 s round-over banner, first to 7 rounds (`teamScore` = rounds won). `Game.canRespawn()` is false for the whole live elim match: it gates the respawn message, the server auto-respawn, bots, and late joiners (they join with hp 0 and come in next round). `startRound` respawns everyone at their side's spawns. Marked players spectate client-side (click cycles living teammates).
- Active smoke is sent to a joiner right after `welcome`; the client derives a cloud's age from `until - SMOKE.durationMs`.

- Netcode hardening (2026-10-19): `join.v` must equal `PROTOCOL_VERSION` or the server answers `error: update` and the client reloads, so bump the version whenever the wire format or weapon ids change. The client reconnects with capped exponential backoff plus jitter and closes a socket that has not seen a pong for 6 s. A dropped socket keeps its player for `RECONNECT_GRACE_MS` (10 s); the welcome carries a token and a join with that token re-attaches to the same id and score.

## Pickups, found weapons, maps (wave 3, 2026-12-21)
- **Maps.** `MAPS` in `src/shared/map.ts`: `arcade` (The Arcade) and `snowfort` (Snow Fort, 40 m, `weather: 'snow'`). Pause menu "Map" sends `admin map <id>`; `Game.setMap` swaps boxes, projectiles, bots' minds and pickups, sends `{t:'map'}` **before** the warmup + respawns, and the client `Game.loadMap` rebuilds the world in place (Input has window listeners with no remove, so never construct a second client Game). A welcome on another map also calls `loadMap`. Keep box edges on whole metres where people must walk: the nav grid samples at half-metres (the Snow Fort hill terraces failed this first).
- **Pickups** (`src/shared/pickups.ts`, `MapData.pickups`, index = spot id): `pod` (paint: `POD_SHARE` of each loadout weapon's full reserve), `dual` / `launcher` (found weapons), `speed` / `double` / `shield` (power-ups, `POWER`). The client asks with `{t:'grab', spot}` only when it wants the item (it knows its own ammo); the server checks alive, in reach (`PICKUP.reach + slack`), and that the spot is up, then broadcasts `grab` with `upAt`. `Game.items[i]` = upAt; reset on startLive, startRound and map switch; joiners get `welcome.items`. Bots ignore pickups.
- **Found weapons** (`WeaponDef.found`): `dual` (slot 2, replaces the pistol) and `launcher` (slot 4, `proj: true`). Server `ServerPlayer.found` gates `shoot` and `input.w`; cleared on respawn. Launcher shots spawn a `splat` projectile (`SPLAT` in projectiles.ts, gravity ×0.4) that bursts on first touch: the touched player takes `SPLAT.direct` (3), splash `SPLAT.damage` (2), never the shooter.
- **Power-ups** live on `ServerPlayer.buffs` (end times). Double: `validateHit` doubles hitscan damage. Shield: `applyDamage` soaks one whole hit and sends `hit` with `dmg: 0, shield: true`. Speed: client `LocalPlayer.speedMul` (1.35, inside the server clamp's 1.5× slack). Remote buff state is derived from `grab` broadcasts (no snapshot field).
- **Jump pads** (`MapData.pads`, `padAt`): client physics only; standing on one replaces your velocity with `pad.v`. Arcade pads perch you on the arena and dock towers; Snow Fort pads reach the shed roof. `tests/pickups.test.ts` rides every pad and checks the landing.
- `e2e/pickups.mjs` checks pod refill, launcher pickup + one-ball mark, a pad, the map switch and the Snow Fort pad, and screenshots them. Warmup is 15 s and ends with a respawn: do map-switch checks first.

## Graphics quality (High / Low)
- `src/client/quality.ts`. Pref `quality` in the `strike-night` localStorage object is the player's explicit choice (pause menu "Graphics") and is never overridden. With no choice: Low if `hardwareConcurrency <= 4`, `deviceMemory <= 4`, a `CrOS` UA, or a saved `autoQuality: 'low'`; otherwise `main.ts autoQuality()` times 60 live frames (after 10 warm-up) and switches to Low under 40 fps, saves `autoQuality`, and posts one chat-line note (`qualityNoted`).
- `Game.setQuality(q)` applies live: pixel ratio (High ≤ 2; Low ≤ 1, 0.75 at ≥ 1600 css px wide), `world.setQuality` (map point lights merged by room via `mergeLights`, 13 → 6, plus a hemisphere fill; every `MeshStandardMaterial` in the world group swapped for a cached Lambert twin), `fx.setQuality` (no muzzle point lights; particle pools and splats capped: 60 splats), smoke `low` (14 bigger puffs instead of 40; new clouds only). Antialias is fixed at renderer creation, so it follows the quality the page loaded with.
- Where the cost lives: every lit fragment loops over every visible point light (13 map + 2 muzzle on High), MSAA, and smoke (one sprite = one draw call and a screen of overdraw up close). Skins and the viewmodel keep PBR materials (`remote.ts` holds their material refs for hit flashes).
- `e2e/perf.mjs` profiles both levels (draw calls on a fixed view with smoke up, lights, frame time) and checks the auto-switch + menu; `QUALITY=high|low node e2e/two.mjs …` pins a level. Without a pinned level, headless runs drop to Low after ~70 live frames (SwiftShader is far under 40 fps).

## Gotchas
- Headless Chromium has no pointer lock. Tests set `window.strike.input.locked = true` and `setPaused(false)` to drive the game (that path is the hard-lock path: `soft` stays false). `window.strike` is the `Game` instance (always exposed).
- **Soft lock** (`Input.soft`, engine/input.ts): where `requestPointerLock` is missing (iPad Safari, even with a Magic Keyboard), both requests reject, or no `pointerlockchange` arrives within 300 ms, `Input.lock()` sets `locked = true` without the API, hides the canvas cursor and fires `onLockChange(true)`. Look uses `movementX/Y`, else the `clientX/Y` change; the cursor is not captured, so look stops at the screen edge (accepted). Only presses on the canvas fire, so the pause menu and chat stay clickable. `unlock()` (Escape) clears it and fires `onLockChange(false)` itself. A one-finger drag on the canvas looks around. Once a hard lock has succeeded, later refusals (Chrome's re-lock cooldown) do not fall back. `e2e/nolock.mjs` deletes the API in an init script and checks lock, move, look, fire, Escape and RESUME without touching `locked`.
- SwiftShader renders at a few fps; an auto weapon needs the mouse held across a frame. A click is also queued (`fireQueued`) so semi-auto always fires once.
- The server rejects a position jump > ~2.9 m per tick. Test teleports must hop in ≤2 m steps (see `hopTo` in e2e/two.mjs).
- `vitest.config.ts` is separate from `vite.config.ts` because the Cloudflare plugin breaks under vitest.
- `npm install` on node 26 needs `allowScripts` for esbuild/workerd (already in package.json).
- three.js uses physical light units: point lights need intensity in the hundreds to be visible.

## House rules for parallel agents
- Work in your own worktree: `git worktree add ~/Code/strike-night-wt-<name> -b wt/<name> origin/main`, then `npm ci` there. Never touch `~/Code/strike-night` (the driver's checkout).
- `git pull --rebase origin main` before starting and before every push. Stage by path, never `-A`. Never `git reset --hard`. Push with `git push origin HEAD:main`.
- Gate before push: `npm test && npm run typecheck && npm run build`, plus `e2e/two.mjs` against your dev server.
- Stay inside your workstream's files (the current wave's collision map, below, when there is one). If you must touch a shared file, add; don't rewrite. Say so in the commit message.
- Don't deploy. The driver deploys after merging.

## Wave 2 (2026-10-19) — paintball conversion
One agent (paint) owned the whole repo for this wave: markers and the hits model, paint fx and wording, elimination rounds, and the grenade follow-ups (sounds, smoke for late joiners, no local splat through smoke, bot count read-back, no crosshair in the marked cam). The wave-1 collision map is retired; when several agents run again, write a new map here before starting.
