// Drives all three levels with the stage autopilot through the real game physics and prints finish results.
// Run with: node playtest/browser_test.cjs . out playtest/scen_bot.cjs
const PLANS = {
  0: [[30, 0], [-66, 0], [-69, -1.3], [-77, -1.3], [-84.5, 1.3], [-89, 1.3], [-97, -1.3], [-101.5, -1.3], [-105, 0], [-168, 0], [-206, 0], [-213, 0], [-217, -1.1], [-223, -1.1], [-230, 1.0], [-235, 3.8], [-276, 3.8], [-284, 0.5], [-289, 0], [-340, 0], [-346, -1.3], [-351, -1.3], [-357, 0], [-370, 0], [-392, 0], [-400, 0.3], [-408, 3.1], [-422, 3.1], [-431, 0], [-470, 0]],
  1: [[30, 0], [-66, 0], [-70, -1.2], [-78, -1.2], [-85, 1.2], [-88.5, 1.2], [-94.5, -1.2], [-98.5, -1.2], [-104.5, 1.2], [-110, 1.2], [-114, 0], [-122, 0], [-214, 0], [-220, 0], [-226, 1.8], [-233, 3.7], [-260, 3.7], [-268, 2.0], [-276, 0], [-288, 0], [-344, 0], [-349, -2.8], [-365, -2.8], [-368, -2.2], [-383, -2.2], [-386, 0], [-414, 0]],
  2: [[30, 0], [-58, 0], [-62, -1.2], [-70, -1.2], [-77, 1.2], [-80.5, 1.2], [-86.5, -1.2], [-90.5, -1.2], [-96.5, 1.2], [-102, 1.2], [-106, 0], [-120, 0], [-212, 0], [-218, 2.0], [-225, 3.7], [-262, 3.7], [-268, 2.0], [-276, 0], [-330, 0], [-358, 0], [-378, 0], [-392, 4.0], [-424, 4.0], [-430, 0], [-460, 0]],
};
const ZONES = {
  0: [[-42, -58, 20], [-58, -106, 10], [-156, -222, 10], [-226, -282, 12], [-280, -331, 26], [-331, -360, 15], [-362, -392, 16], [-398, -430, 9.5]],
  1: [[-42, -58, 20], [-58, -122, 9.5], [-154, -216, 10], [-220, -272, 12], [-274, -290, 16], [-294, -344, 26], [-346, -384, 10]],
  2: [[-40, -56, 20], [-56, -114, 9.5], [-151, -214, 10], [-214, -270, 12], [-296, -335, 15], [-360, -378, 16], [-390, -426, 13]],
};
module.exports = async ({ page }) => {
  for (const lv of [0, 1, 2]) {
    const res = await page.evaluate(({ lv, plan, zones }) => {
      const cc = window.__cc; cc.start(lv);
      document.querySelectorAll('section').forEach(s => s.hidden = true);
      const pts = plan.slice().sort((a, b) => b[0] - a[0]);
      const laneAt = z => {
        if (z >= pts[0][0]) return pts[0][1];
        if (z <= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
        for (let i = 0; i < pts.length - 1; i++) { const a = pts[i], b = pts[i + 1]; if (z <= a[0] && z >= b[0]) { const t = (a[0] - z) / (a[0] - b[0] || 1); return a[1] + (b[1] - a[1]) * t; } }
        return 0;
      };
      let prevZ = cc.p.z, prevYaw = cc.s.yaw, resets = 0, deaths = [], maxSpeed = 0, boostFrames = 0, planksDropped = 0, landedGap = false, wasInGap = false;
      const L = cc.L, runs = cc.track.runs, gap = [runs[0].samples[runs[0].samples.length - 1].z, runs[1].samples[0].z];
      for (let i = 0; i < 150 * 60; i++) {
        if (cc.done) break;
        const p = cc.p, s = cc.s, speed = Math.abs(s.v || s.speed || 0);
        const slalZone = lv === 0 ? (p.z > -114 && p.z < -62) : lv === 1 ? (p.z > -116 && p.z < -62) : (p.z > -108 && p.z < -56);
        const smax = Math.min(1, 0.3 + speed * 0.045);
        let lane, err, steer, yawRate = 0;
        if (slalZone && lv !== 0) {
          const rp = cc.trackAt(p.z) || cc.trackRef(p.z);
          const yawRoad = Math.atan2(-rp.tx, -rp.tz);
          let hRel = s.yaw - yawRoad; while (hRel > Math.PI) hRel -= 2 * Math.PI; while (hRel < -Math.PI) hRel += 2 * Math.PI;
          const leadS = 1.2 + speed * 0.2;
          lane = laneAt(p.z - leadS);
          const ln2 = laneAt(p.z - leadS - 1);
          const laneSlope = (ln2 - lane) / 1;
          const offErr = lane - cc.lateralAt(p.x, p.z);
          let hD = -Math.atan(laneSlope) - Math.atan(offErr * 0.4);
          hD = Math.max(-0.42, Math.min(0.42, hD));
          let hE = hRel - hD; while (hE > Math.PI) hE -= 2 * Math.PI; while (hE < -Math.PI) hE += 2 * Math.PI;
          yawRate = (s.yaw - prevYaw) * 60; prevYaw = s.yaw;
          steer = Math.max(-smax, Math.min(smax, -(hE * 1.8 + yawRate * 0.24)));
          err = hE;
        } else {
          const look = slalZone ? 7.5 : Math.max(4.5, Math.min(13, 4.5 + speed * 0.33));
          const zt = p.z - look, pose = cc.trackAt(zt) || cc.trackRef(zt);
          lane = pose.on === false ? 0 : laneAt(zt);
          const tx = pose.x + pose.rx * lane, tz = pose.z + pose.rz * lane;
          const want = Math.atan2(-(tx - p.x), -(tz - p.z));
          err = want - s.yaw; while (err > Math.PI) err -= 2 * Math.PI; while (err < -Math.PI) err += 2 * Math.PI;
          yawRate = (s.yaw - prevYaw) * 60; prevYaw = s.yaw;
          steer = Math.max(-smax, Math.min(smax, err * 2.1 - yawRate * 0.16));
        }
        let throttle = 1;
        const inCollapse = (L.collapse || []).some(c => p.z < c.z0 + 4 && p.z > c.z1 - 2);
        if (Math.abs(err) > 0.22 && speed > 8) throttle = 0.4;
        if (Math.abs(err) > 0.5 && speed > 10) throttle = -0.3;
        if (Math.abs(err) > 0.85 && speed > 12) throttle = -1;
        for (const [z0, z1, lim] of zones) if (p.z <= z0 && p.z >= z1) { if (speed > lim) throttle = speed > lim + 1.2 ? -1 : -0.2; }
        if (inCollapse && Math.abs(err) < 0.5) throttle = 1;
        cc.force({ throttle, steer, boost: 0, jump: 0 });
        cc.step(1);
        const q = cc.p;
        maxSpeed = Math.max(maxSpeed, speed);
        if (cc.boost > 0.05) boostFrames++;
        const hits = cc.wheels.filter(w => w.hit).length;
        if (q.z < gap[0] && q.z > gap[1]) wasInGap = true;
        if (wasInGap && q.z <= gap[1] && hits >= 3) { landedGap = true; wasInGap = false; }
        planksDropped = Math.max(planksDropped, cc.planks.filter(pl => pl.state === 2).length);
        if (q.z > prevZ + 6) { resets++; deaths.push(+prevZ.toFixed(1)); }
        prevZ = q.z;
        if (q.z < L.track[L.track.length - 1].z - 5) break;
      }
      cc.force(null);
      return { level: L.name, finished: cc.done, time: +cc.time.toFixed(2), resets, deaths, coins: cc.got + '/' + cc.coins.length, maxSpeed: +maxSpeed.toFixed(1), landedGap, planksDropped, boostFrames };
    }, { lv, plan: PLANS[lv], zones: ZONES[lv] });
    console.log(JSON.stringify(res));
  }
};
