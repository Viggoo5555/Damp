// node browser_test.cjs <projectDir> <outDir> [script.js]  -- serves the game, maps CDN imports to node_modules, runs a scenario
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const proj = path.resolve(process.argv[2]), out = path.resolve(process.argv[3]);
fs.mkdirSync(out, { recursive: true });
const nm = path.join(__dirname, 'node_modules');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.glb': 'model/gltf-binary', '.json': 'application/json' };
const server = http.createServer((q, r) => {
  const f = path.join(proj, decodeURIComponent(q.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  if (!f.startsWith(proj) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
});
(async () => {
  await new Promise(ok => server.listen(0, ok));
  const url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.route('https://cdn.jsdelivr.net/**', route => {
    const u = new URL(route.request().url()); let p = u.pathname.replace('/npm/', '');
    let f;
    if (p.startsWith('three@0.160.0/')) f = path.join(nm, 'three', p.slice('three@0.160.0/'.length));
    else if (p.startsWith('@dimforge/rapier3d-compat@0.12.0/')) f = path.join(nm, '@dimforge/rapier3d-compat', p.slice('@dimforge/rapier3d-compat@0.12.0/'.length));
    if (f && fs.existsSync(f)) return route.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(f) });
    console.log('UNMAPPED CDN', u.href); route.abort();
  });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) logs.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', e => logs.push('pageerror: ' + e.message));
  await page.goto(url);
  await page.waitForFunction(() => /Blender models|Could not start|Error/.test(document.getElementById('help').textContent), null, { timeout: 60000 });
  const shot = async n => page.screenshot({ path: path.join(out, n + '.png') });
  const ctxObj = { page, shot, url, logs, sleep: ms => page.waitForTimeout(ms) };
  const scen = process.argv[4] ? require(path.resolve(process.argv[4])) : async c => { await c.shot('menu'); };
  try { await scen(ctxObj); } catch (e) { logs.push('scenario failed: ' + e.stack); }
  console.log('HELP:', await page.textContent('#help'));
  console.log('LOGS:', logs.length ? '\n' + logs.join('\n') : 'none');
  await browser.close(); server.close();
})();
