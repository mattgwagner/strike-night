// Pickups, the Splat Launcher, a jump pad and the map switch, in two headless browsers.
// Usage: node e2e/pickups.mjs http://127.0.0.1:5190 e2e/out   (room is random per run)
// Prints one line per check and screenshots the launcher, the pad perch and Snow Fort.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_DIR ?? 'playwright');
const url = process.argv[2] ?? 'http://127.0.0.1:5190';
const out = process.argv[3] ?? 'e2e/out';
mkdirSync(out, { recursive: true });
const room = 'e2e-' + Math.random().toString(36).slice(2, 7);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const errs = [];
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' · ' + detail : ''}`); };
const mk = async (tag) => {
  const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await p.addInitScript(q => { try { localStorage.setItem('strike-night', JSON.stringify({ quality: q })); } catch {} }, process.env.QUALITY ?? 'high');
  p.on('console', m => { if (m.type() === 'error') errs.push(`${tag}: ${m.text().slice(0, 300)}`); });
  p.on('pageerror', e => errs.push(`${tag}: ${e.message}`));
  return p;
};
const join = async (p, name, skin, w) => {
  await p.goto(`${url}/?room=${room}&name=${name}&skin=${skin}&w=${w}`);
  await p.waitForSelector('button.go');
  await p.click('button.go', { timeout: 90000 });
  await p.waitForFunction(() => window.strike && window.strike.myId > 0, null, { timeout: 15000 });
  await p.evaluate(() => { window.strike.input.locked = true; window.strike.setPaused(false); });
};
/** Walk-teleport in ≤1.5 m hops (the server rejects big jumps); the last hop sets the floor height. */
const hopTo = async (p, tx, ty, tz, fly = 0) => {
  for (let i = 0; i < 80; i++) {
    const done = await p.evaluate(([tx, ty, tz, fly]) => {
      const g = window.strike; const b = g.me.body;
      const dx = tx - b.p[0], dz = tz - b.p[2]; const d = Math.hypot(dx, dz);
      if (d < 0.2) { b.p[0] = tx; b.p[1] = ty; b.p[2] = tz; b.v = [0, 0, 0]; return true; }
      const k = Math.min(1.5, d) / d; b.p[0] += dx * k; b.p[2] += dz * k; b.p[1] = Math.max(b.p[1], ty, fly) + 0.02; b.v = [0, 0, 0];
      return false;
    }, [tx, ty, tz, fly]);
    if (done) break;
    await p.waitForTimeout(150);
  }
  await p.waitForTimeout(300);
};
const look = (p, x, y, z) => p.evaluate(([x, y, z]) => { const g = window.strike; const e = g.me.eye(); const dx = x - e[0], dy = y - e[1], dz = z - e[2]; g.me.yaw = Math.atan2(-dx, -dz); g.me.pitch = Math.atan2(dy, Math.hypot(dx, dz)); }, [x, y, z]);

const a = await mk('A'), b = await mk('B');
await join(a, 'Alpha', 'bot', 'semi');
await join(b, 'Bravo', 'bear', 'auto');
await a.waitForFunction(() => window.strike.remotes.size === 1, null, { timeout: 10000 });

// 1. paint pod: empty the semi's reserve, walk onto a pod, get paint back
await a.evaluate(() => { window.strike.weapons.reserve.semi = 0; });
await hopTo(a, 0, 0, -19);
const reserve = await a.waitForFunction(() => window.strike.weapons.reserve.semi > 0 && window.strike.weapons.reserve.semi, null, { timeout: 8000 }).then(h => h.jsonValue()).catch(() => 0);
check('paint pod refills the reserve', reserve > 0, `semi reserve 0 -> ${reserve}`);
const podHidden = await b.waitForFunction(() => window.strike.pickups['items'].some(it => it.spot.kind === 'pod' && it.upAt > window.strike.net.serverNow()), null, { timeout: 5000 }).then(() => true).catch(() => false);
check('the other player sees the pod taken', podHidden);

// 2. the launcher on mid
await hopTo(a, 0, 1, 0);
const got = await a.waitForFunction(() => window.strike.weapons.power === 'launcher' && window.strike.weapons.current === 'launcher', null, { timeout: 8000 }).then(() => true).catch(() => false);
check('launcher pickup goes to slot 4 and into your hands', got);
await hopTo(b, 0, 0, -8);
await b.waitForTimeout(800);
await look(a, 0, 0.9, -8);
await a.waitForTimeout(400);
await a.screenshot({ path: `${out}/pickups-launcher.png` });
await a.evaluate(() => window.strike['fireLocal']());
const bHp = await b.waitForFunction(() => window.strike.hp === 0, null, { timeout: 8000 }).then(() => 0).catch(async () => (await b.evaluate(() => window.strike.hp)));
check('a direct splat marks out in one ball', bHp === 0, `Bravo hp ${bHp}`);

// 3. jump pad up to the dock tower (5 m)
await hopTo(a, 10, 0, 5.5);
const top = await a.evaluate(async () => { const g = window.strike; let maxY = 0; for (let i = 0; i < 40; i++) { maxY = Math.max(maxY, g.me.body.p[1]); await new Promise(r => setTimeout(r, 100)); } return { maxY: +maxY.toFixed(2), y: +g.me.body.p[1].toFixed(2), ground: g.me.body.ground }; });
check('jump pad launches onto the tower', top.y >= 4.9 && top.ground, JSON.stringify(top));
await look(a, 0, 1, 0);
await a.waitForTimeout(400);
await a.screenshot({ path: `${out}/pickups-tower.png` });

// 4. switch the room to Snow Fort from the menu's admin command
await a.evaluate(() => window.strike.net.send({ t: 'admin', cmd: 'map', arg: 'snowfort' }));
const both = await Promise.all([a, b].map(p => p.waitForFunction(() => window.strike.map.id === 'snowfort', null, { timeout: 10000 }).then(() => true).catch(() => false)));
check('both players move to Snow Fort', both.every(Boolean));
const where = await a.evaluate(() => window.strike.me.body.p.map(n => +n.toFixed(1)));
check('respawned inside the new map', Math.abs(where[0]) <= 20 && Math.abs(where[2]) <= 20, `at ${where}`);
await a.waitForTimeout(800);
await a.screenshot({ path: `${out}/snowfort-spawn.png` });
// warmup is 15 s and ends with a respawn: pad first, hopping over the walls
await hopTo(a, -9.5, 0, 14.5, 4.6);
await hopTo(a, -8.5, 0, 14.5);
await a.waitForTimeout(2500);
const roof = await a.evaluate(() => window.strike.me.body.p.map(n => +n.toFixed(2)));
check('Snow Fort pad reaches the shed roof', roof[1] >= 3.1, `at ${roof}`);
await look(a, -14, 1, 0);
await a.waitForTimeout(400);
await a.screenshot({ path: `${out}/snowfort-roof.png` });
await hopTo(a, -11, 0, 0, 4.6);
await look(a, 0, 1.5, 0);
await a.waitForTimeout(500);
await a.screenshot({ path: `${out}/snowfort-fort.png` });

check('no console errors', errs.length === 0, errs.slice(0, 5).join(' | '));
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
