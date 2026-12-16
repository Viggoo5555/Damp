// Drives each level with a simple autopilot through the real game code + Rapier physics (no rendering) and reports.
const PLANS = {
  0: { path: [[8,0],[-42,0],[-86,0],[-90,-1.75],[-124,-1.75],[-127,0],[-170,0]], jumps: [-30.2, -130.2], boost: [] },
  1: { path: [[8,0],[-6,0],[-8,-3.5],[-19,-3.5],[-24,1],[-40,0],[-46,-1.5],[-55,1.5],[-64,-1.5],[-73,1.5],[-82,-1.5],[-90,0],[-93,1.75],[-130,1.75],[-134,0],[-196,0],[-202,2.2],[-208,2.2],[-214,0]], jumps: [-134.2], boost: [] },
  2: { path: [[8,0],[-92,0],[-99,0],[-115,0],[-121,0],[-128,0],[-130,0],[-155.4,0],[-164,0],[-169,1.8],[-200,1.8],[-214,2.4]], jumps: [-91.7, -123.7, -155.7], boost: [] },
};
module.exports = async ({ page, logs }) => {
  for (const idx of [0, 1, 2]) {
    const plan = { ...PLANS[idx], ...(process.env['BOT_' + idx] ? JSON.parse(process.env['BOT_' + idx]) : {}) };
    const res = await page.evaluate(({ idx, plan }) => {
      const cc = window.__cc; cc.start(idx);
      const lerpPath = z => { const P = plan.path; for (let i = 0; i < P.length - 1; i++) { const [z0, x0] = P[i], [z1, x1] = P[i + 1]; if (z <= z0 && z >= z1) return x0 + (x1 - x0) * (z0 - z) / (z0 - z1); } return P[P.length - 1][1]; };
      let steps = 0, deaths = 0, prev = cc.p, fired = new Set(), jumpHold = 0, minY = 1e9, crashes = 0, lastSpeed = 0;
      const log = [];
      while (steps < 60 * 150 && !cc.done) {
        const p = cc.p, s = cc.s;
        if (Math.hypot(p.x - prev.x, p.z - prev.z) > 4) { deaths++; log.push('respawn near z=' + prev.z.toFixed(1) + ' y=' + prev.y.toFixed(1)); fired = new Set([...fired].filter(z => z > p.z)); }
        prev = p;
        const look = 7, tz = p.z - look, tx = lerpPath(tz);
        const want = Math.atan2(-(tx - p.x), -(tz - p.z)), e = want - s.yaw;
        const input = { throttle: 1, steer: Math.max(-1, Math.min(1, e * 3)), boost: plan.boost.some(([a, b]) => p.z < a && p.z > b) ? 1 : 0, jump: 0 };
        for (const z of plan.jumps) if (p.z < z && !fired.has(z) && p.z > z - 4) { fired.add(z); jumpHold = 3; }
        if (jumpHold > 0) { input.jump = 1; jumpHold--; }
        cc.force(input); cc.step(1);
        if (s.wobble > .5 && lastSpeed - s.speed > 3) crashes++;
        lastSpeed = s.speed; minY = Math.min(minY, p.y); steps++;
      }
      cc.force(null);
      return { level: cc.L.name, finished: cc.done, time: +cc.time.toFixed(1), coins: cc.got + '/' + cc.coins.length, deaths, crashes, steps, endZ: +cc.p.z.toFixed(1), log: log.slice(0, 8) };
    }, { idx, plan });
    console.log(JSON.stringify(res));
  }
};
