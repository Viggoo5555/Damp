import fs from 'fs';import os from 'os';import path from 'path';import assert from 'assert';
const h=fs.readFileSync('index.html','utf8').replace(/\r\n/g,'\n');
const tmp=path.join(os.tmpdir(),'cc-syntax-'+process.pid+'.mjs');
fs.writeFileSync(tmp,h.split('<script type="module">')[1].split('</script>')[0]);
(await import('child_process')).execSync('node --check "'+tmp+'"');fs.unlinkSync(tmp);

// --- driving, downhill cap and finish braking
const {drive,downhill,finishBrake}=new Function(h.split('//DRIVE')[1].split('//END')[0]+';return{drive,downhill,finishBrake}')();
const run=(s,i,g=true,n=300)=>{for(let k=0;k<n;k++)drive(s,i,1/60,g);return s};
const go={throttle:1,steer:0,boost:0};
let s=run({speed:0,yaw:0,lean:0},go);assert(Math.abs(s.speed-14)<.3,'top speed '+s.speed);
run(s,{...go,boost:1});assert(s.speed>21,'boost');
run(s,go,true,60);assert(s.speed<15.1&&s.speed>13.9,'boost fades back to normal top speed: '+s.speed);
run(s,{...go,boost:1});run(s,{throttle:0,steer:0},true);assert(s.speed<1,'coasting slows');
s=run({speed:10,yaw:0,lean:0},{...go,steer:1},true,30);assert(s.yaw>0&&s.lean>0,'left turn');
s=run({speed:0,yaw:0,lean:0},{...go,steer:1,throttle:0});assert(s.yaw===0,'no turning when stopped');
const mud=run({speed:14,yaw:0,lean:0},go);for(let k=0;k<300;k++)drive(mud,go,1/60,true,{max:.45,drag:3,slow:30});assert(mud.speed<7,'mud slows '+mud.speed);
const w=drive({speed:10,yaw:0,lean:0,wobble:1},{...go,steer:1},1/60,true),c=drive({speed:10,yaw:0,lean:0},{...go,steer:1},1/60,true);assert(w.yaw<c.yaw,'wobble weakens steering');
{ const sl=.316,f={max:1,drag:.7},st={speed:14,yaw:0,lean:0,power:1};
  for(let k=0;k<300;k++){drive(st,go,1/60,true,{...f,max:1+sl*2.5});downhill(st,go,1/60,f,sl)}
  const cap=14*(1+sl*2.5);assert(st.speed<=cap+1e-9&&st.speed>cap-.1,'downhill speed capped: '+st.speed+' cap '+cap);
  const fast={speed:30,yaw:0,lean:0,power:1};downhill(fast,go,1/60,f,sl);assert(fast.speed===30,'downhill never adds speed above the cap');
  const slow={speed:10,yaw:0,lean:0,power:1};downhill(slow,{throttle:-1,steer:0,boost:0},1/60,f,sl);assert(slow.speed===10,'braking gets no downhill push');
  const st2={speed:27,vx:27,vz:0};for(let k=0;k<120;k++)finishBrake(st2,1/60);assert(st2.speed===0&&Math.abs(st2.vx)<.01,'finish brake stops the cart');
  console.log('Drive, downhill and finish brake checks passed'); }

// --- jump edge trigger and coyote time
{ const {jumpState}=new Function(h.split('//JUMP')[1].split('//END JUMP')[0]+';return{jumpState}')();
  let r=jumpState(true,0,true,false,1/60);assert(r.jumpNow&&r.latch&&r.coyote===0,'first press jumps');
  r=jumpState(true,r.coyote,true,r.latch,1/60);assert(!r.jumpNow,'holding jump does not jump again');
  r=jumpState(false,r.coyote,false,r.latch,1/60);assert(!r.latch,'release clears the latch');
  r=jumpState(false,.1,true,false,1/60);assert(r.jumpNow,'coyote jump just after a ledge');
  r=jumpState(false,0,true,false,1/60);assert(!r.jumpNow,'no jump after coyote time expires');
  console.log('Jump edge and coyote checks passed'); }

// --- suspension spring/damper and speed-sensitive steering
{ const {SUSP,HARD_Y,RIDE,springDamper,steerAngle,steerGain,steerUpdate,yawTargetRate,STEER}=new Function(h.split('//DRIVE')[1].split('//END SUSP')[0]+';return{SUSP,HARD_Y,RIDE,springDamper,steerAngle,steerGain,steerUpdate,yawTargetRate,STEER}')();
  assert(RIDE>0.2&&RIDE<0.5,'ride height is sensible: '+RIDE);
  assert(SUSP.spring>0&&SUSP.damping>0&&SUSP.travel>0,'suspension setup is positive');
  const sag=SUSP.mass*SUSP.gravity/(4*SUSP.spring);
  assert(sag>0.02&&sag<SUSP.travel,'static sag sits inside suspension travel: '+sag);
  assert(springDamper(0,0)===0,'no force at zero compression');
  assert(springDamper(0.04,0)>0,'compressed spring pushes up');
  assert(springDamper(0.04,-1)>springDamper(0.04,0),'compressing damper adds force');
  assert(springDamper(0.04,1)<springDamper(0.04,0),'extending damper reduces force');
  assert(springDamper(0,5)===0,'suspension never pulls the wheel into the ground');
  assert(springDamper(SUSP.travel+0.03,0)>springDamper(SUSP.travel,0),'bump stop adds force');
  assert(Math.abs(steerAngle(1,0)-SUSP.maxSteer)<1e-9,'full steer at rest');
  assert(steerAngle(0,10)===0&&steerAngle(-1,5)<0,'steer sign and neutral');
  assert(steerAngle(1,20)<steerAngle(1,0),'less steering lock at high speed');
  assert(steerAngle(1,20)>0,'steering still works at top speed');
  assert(Math.abs(STEER.maxSteer-SUSP.maxSteer)<1e-9&&SUSP.maxSteer<=0.36,'steering lock is reduced');
  assert(Math.abs(steerGain(0)-1)<1e-9&&Math.abs(steerGain(STEER.refSpeed)-STEER.minGain)<1e-9,'steering gain curve runs from 1.0 to the minimum');
  let lg=1;for(let v=1;v<=STEER.refSpeed+2;v++){const g=steerGain(v);assert(g<=lg+1e-9&&lg-g<0.06,'smooth steering gain at '+v+' m/s');lg=g}
  assert(Math.abs(steerGain(60)-steerGain(STEER.refSpeed))<1e-9,'gain stays at the minimum above top speed');
  assert(steerAngle(1,16)<steerAngle(1,0)*0.6,'steering lock drops clearly at medium-high speed');
  {const st={};let a=3;for(let k=0;k<a;k++)steerUpdate(st,1,1/60);assert(st.steer>0.05&&st.steer<0.32,'steering builds progressively: '+st.steer);
   for(let k=0;k<60;k++)steerUpdate(st,1,1/60);const full=st.steer;assert(full>0.85&&full<=1,'held steering reaches full lock: '+full);
   for(let k=0;k<6;k++)steerUpdate(st,0,1/60);assert(st.steer<full*0.45&&st.steer>0,'release returns smoothly toward centre');
   for(let k=0;k<40;k++)steerUpdate(st,0,1/60);assert(Math.abs(st.steer)<0.01,'released steering centres fully: '+st.steer)
   const sl={},sr={};for(let k=0;k<30;k++){steerUpdate(sl,1,1/60);steerUpdate(sr,-1,1/60)}assert(Math.abs(sl.steer+sr.steer)<1e-9,'steering builds equally in both directions: '+sl.steer+' vs '+sr.steer);
   const sl2={steer:0.8,hold:1,dir:1},sr2={steer:-0.8,hold:1,dir:-1};for(let k=0;k<30;k++){steerUpdate(sl2,-1,1/60);steerUpdate(sr2,1,1/60)}assert(Math.abs(sl2.steer+sr2.steer)<1e-9,'counter-steer is symmetric: '+sl2.steer+' vs '+sr2.steer)}
  {const l=yawTargetRate(1,4),m=yawTargetRate(1,10),hi=yawTargetRate(1,20);assert(l>0.8&&l<1.3&&l/4>0.18,'low speed turns stay responsive and tight: '+l);assert(m>0.9&&hi<1&&yawTargetRate(1,STEER.refSpeed)<0.62&&hi<m&&yawTargetRate(1,14)<m&&l/4>hi/20*2,'yaw authority falls again at high speed and low speed turns tighter: '+[l,m,hi].map(x=>x.toFixed(2)));assert(Math.abs(yawTargetRate(-1,10)+m)<1e-9,'steering is symmetric');assert(yawTargetRate(1,0)===0,'no yaw target at rest')}
  const models=fs.readFileSync('models.js','utf8');
  assert(models.includes('"wheel":"')&&models.includes('"cart":"'),'cart body and suspension wheels are in models.js');
  console.log('Suspension spring, damper and steering checks passed'); }

// --- gamepad mapping
{ const {padInput}=new Function(h.split('//INPUT')[1].split('//END INPUT')[0]+';return{padInput}')();
  const B=(pressed,value)=>({pressed,value}),pad=(axes,buttons)=>({axes,buttons});
  const idle=Array.from({length:16},()=>({pressed:false,value:0}));
  let p=padInput(pad([0,-1],idle));assert(p.throttle===1&&p.steer===0&&!p.jump&&!p.boost,'left stick up accelerates');
  p=padInput(pad([0,0],idle.map((b,i)=>i===7?B(true,1):b)));assert(p.throttle===1,'RT accelerates');
  p=padInput(pad([0,0],idle.map((b,i)=>i===6?B(true,0):b)));assert(p.throttle===-1,'LT brakes even when value is 0');
  p=padInput(pad([-1,0],idle.map((b,i)=>i===0||i===2||i===5?B(true,1):b)));assert(p.steer===1&&p.jump===1&&!p.boost,'stick left, A jumps, X and RB do not boost');
  p=padInput(pad([0,0],idle));assert(p.throttle===0&&p.steer===0&&!p.jump&&!p.boost,'idle pad is neutral');
  assert(padInput(null)===null,'no pad returns null');
  console.log('Gamepad input checks passed'); }

// --- progression unlocks
{ const {levelOpen}=new Function(h.split('//PROGRESS')[1].split('//END PROGRESS')[0]+';return{levelOpen}')();
  const lv=[{id:'a'},{id:'b'},{id:'c'}];
  assert(levelOpen(0,lv,{})&&!levelOpen(1,lv,{})&&!levelOpen(2,lv,{}),'fresh save locks later levels');
  assert(levelOpen(1,lv,{a:[14]})&&!levelOpen(2,lv,{a:[14]}),'finishing a level unlocks the next');
  assert(levelOpen(2,lv,{a:[14],b:[15]}),'finishing level 2 unlocks level 3');
  console.log('Progression checks passed'); }

// --- rider data and level data
JSON.parse(h.split('const BODY=')[1].split(';\n//END BODY')[0]);
console.log('Stage 2 checks passed');
{ const lv=new Function(h.split('//LEVELS')[1].split('//END LEVELS')[0]+';return LEVELS')();
  const tf=new Function(h.split('//TRACK')[1].split('//END TRACK')[0]+';return {compileTrack,trackAt,trackRef,lateralAt}')();
  assert(lv.length>=4,'four levels'); assert(new Set(lv.map(l=>l.id)).size===lv.length,'unique level ids');
  assert(lv.map(l=>l.id).join()==='sky,desert,frost,magma','world order');
  const models=fs.readFileSync('models.js','utf8');
  for(const kind of ['bigtree','rock','grass','bridgepost','tunnel','boostpad','cone','sign','tower','rampwood','wheel','cart','pinegreen','castle','waterfall']) assert(models.includes('"'+kind+'":"'),'GLB for '+kind+' is in models.js');
  for(const kind of ['cactus','desertrock','desertisland','mesaruins','sandcloud','tumbleweed','sandcrate','deserttower','desertarch']) assert(models.includes('"'+kind+'":"'),'desert GLB for '+kind+' is in models.js');
  for(const kind of ['snowpine','frostrock','frozenwaterfall','icepeak','frosttower']) assert(models.includes('"'+kind+'":"'),'snowy GLB for '+kind+' is in models.js');
  assert(lv[2].theme.frost&&lv[2].theme.cold&&lv[2].theme.island==='snowisland'&&lv[2].theme.tree==='pine'&&lv[2].name==='Snowy Summit','Snowy Summit world theme');
  for(const kind of ['volcanorock','lavafall','lavariver','volcano','magmatower']) assert(models.includes('"'+kind+'":"'),'volcano GLB for '+kind+' is in models.js');
  assert(lv[3].theme.magma&&lv[3].theme.ember&&lv[3].theme.island==='magmaisland'&&lv[3].theme.tree==='embertree'&&lv[3].name==='Volcano Valley','Volcano Valley world theme');
  assert(lv[0].theme.highlands&&lv[0].theme.pine==='pinegreen'&&lv[0].name==='Green Highlands','Green Highlands world theme');
  assert(lv[1].theme.desert&&lv[1].theme.island==='desertisland'&&lv[1].theme.tree==='cactus'&&lv[1].roll.some(r=>r.kind==='tumbleweed')&&lv[1].preview==='img/desert.jpg'&&lv[1].name==='Desert Rush','Desert Rush world theme');
  for(const l of lv){
    for(const kind of [l.crateKind,l.theme.island,l.theme.tree,l.theme.cloud,l.menKind||'snowman',...l.roll.map(r=>r.kind),...l.ramps.map(r=>r.kind)]) assert(models.includes('"'+kind+'":"'),l.id+': GLB for '+kind+' is in models.js');
    assert(l.theme.sky&&l.theme.fog&&l.theme.road&&l.theme.ramp&&l.theme.wood,l.id+': theme colours set');
    const tr=tf.compileTrack(l),on=z=>tf.trackAt(tr,z);
    assert(tr.runs.length>=2,l.id+': has a jump gap');
    for(const run of tr.runs){const S=run.samples;for(let i=1;i<S.length;i++)assert(S[i-1].z>S[i].z,l.id+': samples run toward -z')}
    assert(tr.samples.every(s=>Number.isFinite(s.x)&&Number.isFinite(s.y)&&Number.isFinite(s.w)),l.id+': track samples are finite');
    const xs=tr.samples.map(s=>s.x),ys=tr.samples.map(s=>s.y),ws=tr.samples.map(s=>s.w);
    assert(Math.max(...xs)-Math.min(...xs)>8&&Math.max(...ys)-Math.min(...ys)>20,l.id+': curved roads and real downhill height');
    assert(Math.max(...ws)-Math.min(...ws)>4,l.id+': road width varies');
    assert(on(l.start.z),l.id+': start is on the road');assert(l.start.z<l.track[0].z,l.id+': start has road behind it');
    const fz=on(l.finishZ),lastRun=tr.runs[tr.runs.length-1],lastEnd=lastRun.samples[lastRun.samples.length-1];
    assert(fz&&fz.w>=10.5,l.id+': finish gate fits on a wide road');
    assert(l.finishZ>lastEnd.z,l.id+': finish is in last run');
    assert(l.finishZ-lastEnd.z>=12,l.id+': finish has at least 12 m of run-out road');
    for(const rp of l.ramps){const lip=rp.z,len=rp.kind==='rampwood'?6:5,low=lip+len;const q=on(low),n=on(lip+.1);assert(q&&!n,l.id+': ramp at '+lip+' bridges the road end into the gap');assert(q&&Math.abs(q.slope)<.02,l.id+': ramp base sits on flat road')}
    for(const t of l.tunnels||[]){assert(on(t.z0)&&on(t.z1),l.id+': tunnel on road');for(let z=t.z0;z>=t.z1;z-=1.5){const a=on(z);assert(a&&a.w<=12.6,l.id+': tunnel road fits through the arch')}}
    for(const c of l.collapse||[]){const a=on(c.z0),b=on(c.z1);assert(c.z0>c.z1&&a&&b&&a.w<=10,l.id+': collapsing bridge span on a narrow wooden deck')}
    for(const z of l.flags)assert(on(z)&&on(z-6),l.id+': checkpoint '+z+' zone on road');
    for(const p of l.boostPads){const a=on(p.z);assert(a&&Math.abs(p.off)+p.w/2<=a.w/2+.1,l.id+': boost pad '+p.z+' inside road')}
    for(const f of l.patches){const a=on(f.z);assert(a,l.id+': surface patch on road');assert(Math.abs(f.off)+(f.w||9)/2<=a.w/2+.5,l.id+': surface patch fits road')}
    for(const [off,dy,z] of l.coins){const a=on(z);assert(a&&Math.abs(off)<a.w/2-.2,l.id+': coin at '+z+' sits on the road')}
    for(const [off,y,z] of l.airCoins||[])assert(!on(z),l.id+': air coin '+z+' is over the gap');
    assert(l.coins.length+(l.airCoins||[]).length>=30,l.id+': lots of coins');assert((l.airCoins||[]).length>=4,l.id+': jump coin trail');
    for(const [off,z] of l.barriers){const a=on(z);assert(a&&Math.abs(off)+1.5<=a.w/2,l.id+': barrier at '+z+' fits the road')}
    for(const [off,z] of l.men){const a=on(z);assert(a&&Math.abs(off)+.75<=a.w/2,l.id+': snowman/totem at '+z+' fits')}
    for(const [off,z] of l.cones){const a=on(z);assert(a&&Math.abs(off)+.3<=a.w/2,l.id+': cone at '+z+' fits')}
    for(const [off,dy,z] of l.crates){const a=on(z);assert(a&&Math.abs(off)+.6<=a.w/2,l.id+': crate at '+z+' fits')}
    for(const m of l.movers){const a=on(m.z);assert(a&&Math.abs(m.off)+(m.range||0)+1.5<=a.w/2,l.id+': moving barrier at '+m.z+' sweeps inside the road')}
    for(const rg of l.roll){assert(on(rg.startZ)&&on(rg.endZ)&&rg.startZ<rg.endZ,l.id+': rolling hazards travel on the road');for(const lane of rg.offs)for(const z of [rg.startZ,(rg.startZ+rg.endZ)/2,rg.endZ]){const a=on(z);assert(a&&Math.abs(lane)+.85<=a.w/2,l.id+': rolling hazard lane fits at '+z)}}
    assert(tr.samples.some(s=>s.w<=5.6&&s.style==='wood'),l.id+': narrow wooden bridge');
    assert(tr.samples.filter(s=>s.style==='wood').length>=6,l.id+': wooden bridge deck');
    assert(l.boostPads.length>=2&&l.movers.length>=2&&l.roll.length>=1&&l.towers.length>=3&&l.signs.length>=4&&l.collapse.length>=1,l.id+': course features');
    const rampZ=Math.min(...l.ramps.map(r=>r.z));
    assert(l.boostPads.filter(p=>p.z<rampZ-20).length>=3,l.id+': speed section has at least three boost pads after the big jump');
    assert(l.movers.some(m=>m.z<l.collapse[0].z1),l.id+': final challenge has a moving barrier after the collapsing bridge');
    assert(l.flags.some(z=>z<l.collapse[0].z1)&&l.coins.some(c=>c[2]<l.collapse[0].z1-10),l.id+': final stretch has a checkpoint and coin trail');
  }
  const sky=lv[0];assert(sky.id==='sky'&&sky.tunnels.length>=1&&sky.boostPads.length>=4&&sky.ramps.some(r=>r.kind==='rampwood'),'Sky Run has all nine section types');
  assert(tf.compileTrack(sky).runs.length===2&&sky.collapse.length>=1,'Sky Run has a big gap jump and a collapsing bridge');
  console.log('Level data checks passed ('+lv.map(l=>l.name).join(', ')+')'); }

// --- run progress: coins, checkpoints, timer and finish
{ const src=h.split('//RUN')[1].split('//END RUN')[0];
  const el={},$=id=>el[id]??={},coins=[{x:0,y:1,z:-5,g:{visible:true}}],checks=[-40];
  const t=new Function('$','coins','checks','finished','L','roadY',src+';spawn={z:8};time=got=0;running=done=false;return{progress,get:()=>({spawn,time,got,done,best})}')($,coins,checks,()=>{},{finishZ:-160},()=>0);
  const go={throttle:1};
  t.progress({x:0,y:1,z:-5},go,1);t.progress({x:0,y:1,z:-5},go,1);assert(t.get().got===1,'coin counted once');
  t.progress({x:0,y:1,z:-42},go,1);assert(t.get().spawn.z===-40,'checkpoint');
  t.progress({x:0,y:1,z:-161},go,1);t.progress({x:0,y:1,z:-161},go,1);assert(t.get().done&&t.get().time===4&&t.get().best===4,'timer stops at finish');
  console.log('Stage 4 checks passed'); }

// --- Stage 1: persistent save format and completion rewards
{ const {normalizeSave}=new Function(h.split('//SAVE')[1].split('//END SAVE')[0]+';return{normalizeSave}')();
  const old=normalizeSave({coins:45.9,color:'blue',char:'forest',speed:9,owned:['steel','red','blue','forest'],times:[18.2,20.5]});
  assert(old.coins===45&&old.cart==='blue'&&old.outfit==='forest','old save migrates colour and rider');
  assert(old.times.sky.length===2&&old.times.sky[0]===18.2,'old single-level times become sky times');
  assert(old.speed===3,'upgrade level is clamped');
  assert(old.stats&&typeof old.stats.distance==='number'&&old.owned.includes('blue'),'stats defaults and owned items exist');
  const fresh=normalizeSave(null);assert(fresh.coins===0&&fresh.cart==='steel'&&fresh.outfit==='red'&&fresh.stars&&fresh.times,'fresh save is complete');
  assert(normalizeSave({coins:-5,times:{sky:'bad'}}).coins===0,'bad values are repaired');
  const {starsFor,calcFinishReward}=new Function(h.split('//REWARD')[1].split('//END REWARD')[0]+';return{starsFor,calcFinishReward}')();
  assert(starsFor('sky',49)===3&&starsFor('sky',55)===2&&starsFor('sky',70)===1,'star thresholds');
  assert(starsFor('sky',0)===1&&starsFor('nope',10)===1,'unknown or empty times give one star');
  const fast=calcFinishReward({id:'sky'},45,40,true,true),slow=calcFinishReward({id:'sky'},90,10,false,false);
  assert(fast.stars===3&&fast.total===40+10+16+8+15+10,'fast first clean reward: '+fast.total);
  assert(slow.stars===1&&slow.total===20&&slow.bonus===10,'slow non-first reward: '+slow.total);
  assert(fast.total>slow.total,'faster and cleaner runs pay more');
  console.log('Stage 1 save and reward checks passed'); }

// --- Stage 2: achievements, daily challenges and legacy unlock handling
{ const {normalizeSave}=new Function(h.split('//SAVE')[1].split('//END SAVE')[0]+';return{normalizeSave}')();
  const {levelOpen}=new Function(h.split('//PROGRESS')[1].split('//END PROGRESS')[0]+';return{levelOpen}')();
  const lv=[{id:'sky'},{id:'desert'},{id:'frost'},{id:'magma'}];
  assert(levelOpen(1,lv,{sky:[40]})&&!levelOpen(2,lv,{sky:[40]})&&levelOpen(3,lv,{magma:[50]}),'progression opens the next world and keeps old saves open');
  const {ACHIEVEMENTS,checkAchievements,achievementProgress}=new Function(h.split('//ACH')[1].split('//END ACH')[0]+';return{ACHIEVEMENTS,checkAchievements,achievementProgress}')();
  assert(ACHIEVEMENTS.length>=10&&['first_finish','speed_demon','coin_collector','perfect_run','explorer','comeback','pro_driver'].every(id=>ACHIEVEMENTS.some(a=>a.id===id)),'required achievements exist');
  const s=normalizeSave({owned:['steel','red']});
  let u=checkAchievements(s,{type:'finish',diff:1,clean:true,levelId:'sky',stars:3,kmh:74,time:44});
  assert(u.includes('first_finish')&&u.includes('speed_demon')&&u.includes('perfect_run')&&!u.includes('pro_driver'),'finish unlocks first finish, speed demon and perfect run: '+u);
  s.stats.finishes=1;s.stats.coinsEarned=120;s.stats.shortcuts=1;s.owned.push('blue','gold','racing');
  u=checkAchievements(s,{type:'finish',diff:3,clean:false,recovering:true});
  assert(u.includes('coin_collector')&&u.includes('explorer')&&u.includes('pro_driver')&&u.includes('comeback')&&u.includes('cart_collector'),'more achievements unlock from their conditions: '+u);
  assert(achievementProgress('coin_collector',s)[0]===100&&achievementProgress('cart_collector',s)[0]===3,'achievement progress is reported');
  const {makeDailies,ensureDaily,dailyEvent,dailyDayKey}=new Function(h.split('//DAILY')[1].split('//END DAILY')[0]+';return{makeDailies,ensureDaily,dailyEvent,dailyDayKey}')();
  const ds=normalizeSave({owned:['steel','red','blue']});
  const d1=dailyDayKey(new Date(2026,11,17,12)),d2=dailyDayKey(new Date(2026,11,18,12));
  assert(makeDailies(d1,ds).map(c=>c.type).join()===makeDailies(d1,ds).map(c=>c.type).join(),'daily challenges are stable for one day');
  for(const day of ['2026-12-17','2026-12-18','2026-12-19','2026-12-20','2026-12-21']){const list=makeDailies(day,ds);assert(list.length===3&&new Set(list.map(c=>c.type)).size===3,'three different daily challenge types');for(const c of list)if(c.type==='cart')assert(['steel','blue'].includes(c.param.cartId),'daily cart challenge only asks for an owned cart');}
  assert(ensureDaily(ds,new Date(2026,11,17,12))&&!ensureDaily(ds,new Date(2026,11,17,23)),'daily refreshes once per day and stays saved');
  assert(ensureDaily(ds,new Date(2026,11,18,8)),'daily refreshes on the next day');
  const t={coins:0,stats:{coinsEarned:0},daily:{day:'test',allDone:false,list:[
    {type:'coins',goal:2,reward:40,progress:0,done:false},{type:'speed',goal:65,reward:40,progress:0,done:false},{type:'finish',goal:2,reward:45,progress:0,done:false}]}};
  dailyEvent(t,{type:'coin'});assert(t.daily.list[0].progress===1&&t.coins===0,'coin progress saves');
  dailyEvent(t,{type:'coin'});assert(t.daily.list[0].done&&t.coins===40,'coin challenge pays coins');
  dailyEvent(t,{type:'speed',kmh:70});assert(t.daily.list[1].done&&t.coins===80,'speed challenge pays coins');
  dailyEvent(t,{type:'finish'});let r=dailyEvent(t,{type:'finish'});assert(r.allDone&&t.coins===80+45+60,'all three dailies pay rewards and the bonus chest: '+t.coins);
  console.log('Stage 2 achievement and daily checks passed'); }

// --- Stage 3: customisation assets and catalogue link up with Blender models
{ const {CATALOG}=new Function(h.split('//SHOP')[1].split('//END SHOP')[0]+';return{CATALOG}')();
  const models=fs.readFileSync('models.js','utf8');
  const knew=['cart_gold','cart_racing','cart_wood','cart_neon','cart_heavy','cart_future','hair_spiky','hair_long','hair_mohawk','hair_bun','hat_cap','hat_crown','hat_party','hat_propeller','hat_beanie','acc_shades','acc_pack','acc_scarf','wheel_sport','wheel_chunky','wheel_star'];
  for(const k of knew) assert(models.includes('"'+k+'":"'),'GLB for '+k+' is in models.js');
  for(const [id,it] of Object.entries(CATALOG)) if(it.kind) assert(knew.includes(it.kind)||['cart','wheel'].includes(it.kind),'catalogue item '+id+' points to a real model: '+it.kind);
  assert(Object.keys(CATALOG).filter(id=>CATALOG[id].cat==='cart').length===8,'eight carts including Blue Classic');
  assert(Object.keys(CATALOG).filter(id=>CATALOG[id].cat==='trail').length===6,'six trail choices');
  console.log('Stage 3 customisation asset checks passed'); }

// --- Stage 8: character rig, funny events, horns and audio
{ const models=fs.readFileSync('models.js','utf8');
  for(const kind of ['bird','billboard','duck']) assert(models.includes('"'+kind+'":"'),'GLB for '+kind+' is in models.js');
  const buf=fs.readFileSync('character.glb'),jl=buf.readUInt32LE(12),gltf=JSON.parse(buf.slice(20,20+jl).toString('utf8'));
  const nodeNames=gltf.nodes.map(n=>n.name||'');
  for(const n of ['CharHead','CharTorso','CharLegs','CC_character']) assert(nodeNames.includes(n),'character rig node '+n+' exists');
  const clips=(gltf.animations||[]).map(a=>a.name.toLowerCase());
  for(const c of ['idle','air','crash','finish']) assert(clips.some(n=>n.includes(c)),'character animation clip '+c+' exists');
  const html=fs.readFileSync('index.html','utf8');
  for(const token of ['function honk()','MUSIC_TRACKS','function spawnFlock','#wipe.go','function cartPersonalitySfx','function setRiderAnim','ensureBirdProto','eggPos','SECRET_LINES','Secret speed line!','DEFAULT_KEYS={left:\'KeyA\',right:\'KeyD\',up:\'KeyW\',down:\'KeyS\',jump:\'Space\',restart:\'KeyR\',pause:\'KeyP\',horn:\'KeyH\'']) assert(html.includes(token),'Stage 8 code has '+token);
  assert(html.includes("['horn','Cart horn']"),'horn key is listed in the controls');
  for(const id of ['sky','desert','frost','magma']) assert(new RegExp(id+':\\[-\\d+,\\s*-?1\\]').test(html),'secret speed line is set for '+id);
  assert(/stats\.shortcuts=\(save\.stats\.shortcuts\|\|0\)\+1/.test(html),'finding a secret speed line counts toward Explorer');
  console.log('Stage 8 character rig, funny events and audio checks passed'); }

// --- Stage 9: victory screen, star targets and final polish
{ const html=fs.readFileSync('index.html','utf8');
  for(const label of ['Play Again','Next Level','Main Menu']) assert(html.includes('>'+label+'<'),'finish overlay offers '+label);
  for(const id of ['finProgress','finConfetti','finMenu']) assert(html.includes('id="'+id+'"'),'finish overlay has '+id);
  assert(/const cleared=LEVELS\.filter\(l=>\(save\.times\[l\.id\]\|\|\[\]\)\.length\)\.length/.test(html),'finish screen computes world progress');
  assert(html.includes('class="lc-goal">3★ <b>')&&html.includes('class="lc-goal">2★ <b>'),'level cards show three-star and two-star target times');
  assert(html.includes('function startBanner()'),'pre-run banner shows star target times');
  assert(html.includes('const tt=STAR_TIMES[l.id]||[60,80]'),'level cards read the star times');
  assert(html.includes('burstConfetti()'),'finish screen fires confetti');
  assert(html.includes('4 Levels · 36 Sections'),'menu footer shows four levels');
  assert(!/Sky Run[^']*Frosty Peaks[^']*Magma Rush/.test(html.split('</head>')[0]),'page meta uses the new world names');
  const readme=fs.readFileSync('README.txt','utf8');
  for(const name of ['Green Highlands','Desert Rush','Snowy Summit','Volcano Valley']) assert(readme.includes(name),'README lists '+name);
  assert(readme.includes('H honks the horn'),'README documents the horn key');
  for(const f of ['img/sky.jpg','img/desert.jpg','img/frost.jpg','img/magma.jpg']) assert(fs.existsSync(f)&&fs.statSync(f).size>8000,'preview image exists: '+f);
  console.log('Stage 9 victory screen, star targets and polish checks passed'); }

// --- Performance optimization: profiles, culling, LOD, streaming, instancing, physics and overlay
{ const html=fs.readFileSync('index.html','utf8');
  const qa=html.indexOf('const QUALITY_NAMES='),qb=html.indexOf('let qualityIdx=');
  assert(qa>0&&qb>qa,'quality profiles are defined');
  const {QUALITY_NAMES,QUALITY_PROFILES}=new Function(html.slice(qa,qb)+';return {QUALITY_NAMES,QUALITY_PROFILES}')();
  assert(QUALITY_NAMES.join(',')==='Low,Medium,High,Ultra','four graphics presets: '+QUALITY_NAMES);
  assert(QUALITY_PROFILES.length===4,'four quality profiles');
  assert(QUALITY_PROFILES.map(p=>p.shadowSize).join(',')==='0,1024,2048,4096','shadow quality scales across presets');
  for(const k of ['pixel','distMul','lodMul','particles','decor','grass','secAhead','secBehind'])for(const p of QUALITY_PROFILES)assert(Number.isFinite(p[k]),'profile field '+k);
  for(const k of ['distMul','lodMul','particles'])for(let i=1;i<4;i++)assert(QUALITY_PROFILES[i][k]>QUALITY_PROFILES[i-1][k],'preset '+k+' rises from '+QUALITY_NAMES[i-1]+' to '+QUALITY_NAMES[i]);
  for(const k of ['decor','grass']){for(let i=1;i<4;i++)assert(QUALITY_PROFILES[i][k]>=QUALITY_PROFILES[i-1][k],'preset '+k+' never drops from '+QUALITY_NAMES[i-1]+' to '+QUALITY_NAMES[i]);assert(QUALITY_PROFILES[0][k]<QUALITY_PROFILES[2][k],'High has fuller '+k+' density than Low');assert(QUALITY_PROFILES[3][k]===1,'Ultra keeps full '+k+' density');}
  assert(QUALITY_PROFILES[3].particles>QUALITY_PROFILES[2].particles&&QUALITY_PROFILES[3].particles<=1.25,'Ultra adds particles without exceeding the preallocated particle buffers');
  for(let i=1;i<4;i++)assert(QUALITY_PROFILES[i].pixel>=QUALITY_PROFILES[i-1].pixel,'pixel ratio never drops in a higher preset');
  assert(QUALITY_PROFILES[0].pixel<QUALITY_PROFILES[2].pixel,'higher presets raise render resolution');
  for(const p of QUALITY_PROFILES)assert(p.secAhead>=2&&p.secBehind>=1,'section buffers keep upcoming and previous sections loaded');
  assert(QUALITY_PROFILES[3].secAhead>QUALITY_PROFILES[1].secAhead,'Ultra has a longer streaming buffer');
  const dm=html.match(/const DIST_BASE=(\{grass:[^}]+\});/);assert(dm,'distance table exists');
  const DIST=new Function('return ('+dm[1]+')')();
  for(const k of ['grass','small','rock','tree','background','large'])assert(DIST[k]>0,'distance limit for '+k);
  assert(DIST.moving===Infinity,'moving obstacles and gameplay props have no distance limit');
  assert(DIST.grass<DIST.tree&&DIST.tree<DIST.background&&DIST.small<DIST.rock&&DIST.rock<DIST.background&&DIST.background<DIST.large,'distance limits follow object size and importance');
  for(const t of ['function updateSceneryVisibility(cam)','_visFrustum.setFromProjectionMatrix','_visFrustum.intersectsSphere(_visSphere)','const edge=(DIST_BASE[info.cat]||DIST_BASE.small)*prof.distMul+b.r','show=info.on?dist<=edge:dist<=edge*0.9','const GAMEPLAY_PROP_KINDS=new Set('])assert(html.includes(t),'frustum/distance culling: '+t);
  for(const t of ['function buildLod(kind)','function simplifyMergedGeo(src)','function makeFarGeo(kind,cat,bb,avg)','const LOD_BASE={grass:','info.inst.push(lod,g)','const shared=(props[kind]||[]).length>=2&&!UNBATCHED.has(kind)','new THREE.InstancedMesh','im.computeBoundingSphere()','_visFrustum.intersectsSphere(_gs)','mid.castShadow=!SOFT.includes(kind)'])assert(html.includes(t),'LOD/instancing: '+t);
  for(const t of ['const SECTION_COUNT=9','function initSections()','function updateSections(p)','function streamPhysics(idx,lo,hi)','function setStreamBody(o,on)','o.b.setEnabled(false)','o.col.setEnabled(false)','setStreamBody(o,true)','if(mv._en===false)continue','if(bl._en===false)continue'])assert(html.includes(t),'section streaming and physics deactivation: '+t);
  { const rb=html.slice(html.indexOf('function reset(){'),html.indexOf('//SAVE'));
    assert(rb.includes('setStreamBody(o,true)')&&rb.includes('lastStreamSec=-1')&&rb.indexOf('lastStreamSec=-1')<rb.indexOf('updateSections('),'reset re-enables bodies, invalidates the stream cache and re-applies sections'); }
  for(const t of ['SN_CAP=Math.ceil(SN*1.25)','ASH_CAP=Math.ceil(ASHN*1.25)','Math.min(SN_CAP,Math.round(SN*prof.particles))','Math.min(ASH_CAP,Math.round(ASHN*prof.particles))'])assert(html.includes(t),'Ultra particle buffers stay in range: '+t);
  for(const t of ['const sharedRes=new Set(),matCache=new Map(),boxGeoCache=new Map()','function disposePropBatches()','function disposeLevelResources(root)','const rodGeo=new THREE.CylinderGeometry(1,1,1,5)','skyTex.dispose()','updatePropBatches();'])assert(html.includes(t),'sharing and safe disposal: '+t);
  for(const t of ['function perfTick(now)','function perfUpdateHud(now,force)','function perfToggle()','e.code===\'F3\'','if(!e.repeat)perfToggle()','const perf={fps:0,ms:0,draws:0,tris:0,visible:0,culled:0','lodFull:0,lodMid:0,lodFar:0','perf.bodies+\'/\'+perf.bodyTotal','sections <b>','quality <b>'])assert(html.includes(t),'developer performance overlay: '+t);
  assert(html.includes('id="perfHud" hidden'),'overlay starts hidden');
  assert(/for\(const cr of L\.crates[^\n]+?world\.createRigidBody/.test(html)&&!/new THREE\.Mesh\(new THREE\.BoxGeometry\(w,h,d\)/.test(html),'decorative props do not create physics bodies or uncached box materials');
  const readme=fs.readFileSync('README.txt','utf8');
  for(const t of ['F3','InstancedMesh','9 sections','Low, Medium, High and Ultra','disposed','no physics bodies','vertex clustering','never distance culled','extra particles','moving obstacles'])assert(readme.toLowerCase().includes(t.toLowerCase()),'README documents performance feature: '+t);
  console.log('Performance optimization checks passed'); }

// --- Final polish: truthful finish reward, pickup and boost sounds, finish keys, speed line wording
{ const html=fs.readFileSync('index.html','utf8'),readme=fs.readFileSync('README.txt','utf8');
  assert(html.includes('Discover a secret speed line.'),'Explorer achievement uses secret speed line wording');
  assert(!/Discover a secret shortcut/.test(html),'no UI achievement text says secret shortcut');
  assert(html.includes("card('🧭','Secret speed lines'")&&html.includes("say('Secret speed line!')"),'stats and pickup toast use secret speed line wording');
  assert(html.includes("function onCoinPickup(c){uiSound('coin');applyDaily({type:'coin',n:1})}")&&!/if\(got>was\[0\]\)/.test(html),'coin pickup plays the coin chime directly');
  assert(html.includes('function boostWhoosh()')&&html.includes('if(bfx&&!boostFxOn){boostFxOn=true;boostWhoosh()}'),'boost start plays the whoosh');
  assert(html.includes("if(finOpen&&(e.code==='Escape'||e.code===K.pause)){e.preventDefault();return}"),'Escape and pause are blocked behind the finish screen');
  assert(html.includes("if(!finOpen&&e.code===K.horn&&!e.repeat){honk();e.preventDefault();return}"),'horn is blocked behind the finish screen');
  assert(html.includes('if(edge(9)&&!finOpen)')&&html.includes("if(mode==='play'&&!finOpen&&edge(3))honk()"),'gamepad pause and horn are blocked behind the finish screen');
  assert(html.includes('if(dres.coins){lastReward.dailyBonus=dres.coins;lastReward.total+=dres.coins}'),'finish reward total includes the daily bonus paid');
  assert(/const dailyBonus=rw\.dailyBonus\|\|0;[^\n]*rEl\.innerHTML='<b>\+'+\+rw\.total\+' coins<\/b>/.test(html)&&html.includes("dailyBonus?' · +'+dailyBonus+' daily bonus'"),'finish reward screen shows the single total and lists the daily bonus');
  assert(readme.includes('secret speed line')&&!/shortcut/i.test(readme),'README uses secret speed line wording only');
  console.log('Final polish checks passed'); }

// --- Boost pads only: no Shift or gamepad boost control
{ const html=fs.readFileSync('index.html','utf8'),readme=fs.readFileSync('README.txt','utf8');
  assert(html.includes("const DEFAULT_KEYS={left:'KeyA',right:'KeyD',up:'KeyW',down:'KeyS',jump:'Space',restart:'KeyR',pause:'KeyP',horn:'KeyH'};"),'boost is not in default key bindings');
  assert(!/const KEY_ACTIONS=\[[^\n]*'boost'/.test(html),'boost is not in the key binding list');
  assert(!/down\(K\.boost|boost:down\(|k\.boost|g\.boost|boost:press\(/.test(html),'keyboard and gamepad input have no boost control');
  assert(html.includes("delete opts.keys.boost"),'old saved boost bindings are dropped');
  assert(html.includes("else if(grounded&&boostPads.length)")&&html.includes("boostT=Math.max(boostT,1.15)")&&html.includes("boostPads.push({z:bp.z"),'boost pads still trigger boost');
  assert(!/boostHeld/.test(html),'boostT is the only boost-active state');
  assert(!/Shift to boost|Shift boosts|X boost/.test(html)&&!/Shift boosts|X boost/.test(readme),'help text and README list no manual boost keys');
  assert(readme.includes('Boost pads give a burst of speed'),'README says boost pads give speed');
  console.log('Boost pad-only checks passed'); }

// --- Level editor: validation, chain snapping, runtime level build and custom isolation
{ const html=fs.readFileSync('index.html','utf8');
  const mem={};const store={getItem:k=>Object.prototype.hasOwnProperty.call(mem,k)?mem[k]:null,setItem:(k,v)=>{mem[k]=String(v)},removeItem:k=>{delete mem[k]}};
  const lvSrc=html.split('//LEVELS')[1].split('//END LEVELS')[0],trSrc=html.split('//TRACK')[1].split('//END TRACK')[0],edSrc=html.split('//EDITOR PURE')[1].split('//END EDITOR PURE')[0];
  const ed=new Function('THREE','localStorage',lvSrc+'\n'+trSrc+'\n'+edSrc+'\nreturn {edNewDef,edNormalizeDef,edChain,validateEditorDef,editorToRuntimeLevel};')({Group:class{}},store);
  const def=ed.edNewDef('Unit Test Track');
  assert(def.format==='cartchaos-level'&&def.version===1&&def.objects.length>=8,'level data has a shareable format');
  const ch=ed.edChain(def);
  assert(ch.pieces.length===2&&ch.endZ===-52,'chained straight pieces snap end to end: '+ch.endZ);
  assert(ch.nodes.every((n,i,a)=>i===0||n.z<a[i-1].z),'chain nodes run strictly downhill');
  const v=ed.validateEditorDef(def);
  assert(v.ok&&v.finishZ===-34,'fresh template is a valid level: '+v.errors.join('|'));
  assert(!ed.validateEditorDef({...def,name:'   '}).ok,'empty level name is rejected');
  assert(!ed.validateEditorDef({...def,objects:def.objects.filter(o=>o.kind!=='finish')}).ok,'finish is required');
  {const t=def.objects.filter(o=>o.kind==='track');const noTrack={...def,objects:def.objects.filter(o=>o.kind!=='track')};assert(!ed.validateEditorDef(noTrack).ok,'track is required');}
  {const d=JSON.parse(JSON.stringify(def));d.objects.find(o=>o.kind==='finish').z=-48;assert(!ed.validateEditorDef(d).ok,'finish without run-out is rejected');d.objects.find(o=>o.kind==='finish').z=-34;d.objects.filter(o=>o.kind==='track').forEach(o=>o.width=9);assert(!ed.validateEditorDef(d).ok,'finish on narrow road is rejected');d.objects.filter(o=>o.kind==='track').forEach(o=>o.width=12);assert(ed.validateEditorDef(d).ok,'widening the road fixes the finish');}
  {const d=JSON.parse(JSON.stringify(def));d.objects.find(o=>o.kind==='coin').z=-90;assert(!ed.validateEditorDef(d).ok,'objects outside the track range are rejected');}
  {const d=ed.edNewDef();const curve={id:'c1',kind:'track',piece:'curve',length:24,turn:30,drop:-6,width:12,style:'road'};d.objects.push(curve);const c2=ed.edChain(d);assert(c2.pieces.length===3&&c2.pieces[2].end.z<c2.endZ+0.01,'curve extends the chain');assert(c2.endZ<c2.pieces[1].end.z,'curve moves forward along the turn');}
  {const bridge=ed.edNewDef();bridge.objects.unshift({id:'b1',kind:'track',piece:'bridge',length:24,turn:0,drop:-1,width:8,style:'wood'});const cb=ed.edChain(bridge);assert(cb.pieces[0].nodes.every(n=>n.style==='wood'),'bridge pieces carry the wood style');}
  const rt=ed.editorToRuntimeLevel(def);
  assert(rt.custom===true&&rt.id==='custom-draft'&&rt.finishZ===-34&&rt.flags.includes(-12)&&rt.boostPads.length===1&&rt.coins.length===3&&rt.decor.length===1,'custom objects map to gameplay arrays');
  assert(rt.track===undefined||Array.isArray(rt.track)&&rt.track.length>=5,'runtime track is compiled from chain nodes');
  assert(!('id' in rt)||rt.custom===true,'custom runtime level is marked custom');
  {const d=JSON.parse(JSON.stringify(def));d.objects.push({id:'x1',kind:'ramp',z:-22,off:0,h:0,rot:0,scale:1},{id:'x2',kind:'platform',z:-24,off:4,h:2,rot:0,scale:1},{id:'x3',kind:'barrel',z:-26,off:0,h:0,rot:0,scale:1},{id:'x4',kind:'barrier',z:-28,off:2,h:0,rot:0,scale:1},{id:'x5',kind:'mover',z:-30,off:0,h:0,rot:0,scale:1},{id:'x6',kind:'rock',z:-16,off:-6,h:0,rot:0,scale:1});const r=ed.editorToRuntimeLevel(d);assert(r.ramps.length===1&&r.platforms.length===1&&r.roll.length===1&&r.barriers.length===1&&r.movers.length===1&&r.decor.some(x=>x.kind==='rock'),'all obstacle types convert for real gameplay');assert(ed.validateEditorDef(d).ok,'level with every obstacle type stays valid: '+ed.validateEditorDef(d).errors.join('|'));}
  {const dirty=JSON.parse(JSON.stringify(def));dirty.format='evil';dirty.objects.push({id:'bad',kind:'nope',z:0},{id:'big',kind:'platform',z:'NaN',off:999,scale:99});const norm=ed.edNormalizeDef(dirty);assert(norm.format==='cartchaos-level'&&norm.version===1&&!norm.objects.some(o=>o.kind==='nope'),'unknown objects are dropped');const pf=norm.objects.find(o=>o.kind==='platform');assert(pf.scale===4&&pf.off===40,'loaded values are clamped');assert(ed.edNormalizeDef(JSON.parse(JSON.stringify(norm))).objects.length===norm.objects.length,'saved levels round-trip through JSON');}
  for(const id of ['editor','edName','edTheme','edSaved','edObjects','edProps','edUndo','edRedo','edSnap','edSave','edTest','edLoad','edDelete','edNew','edDup','edDel','edPlaceZ','finEditor','pauseEditor'])assert(html.includes('id="'+id+'"'),'editor UI element #'+id+' exists');
  for(const k of ['track-straight','track-curve','track-bridge','ramp','platform','checkpoint','finish','coin','barrel','barrier','crate','cone','mover','boostpad','tree','rock'])assert(html.includes('data-add="'+k+'"'),'palette can add '+k);
  assert(html.includes("if(next==='editor'&&typeof openEditorView==='function')openEditorView()")&&html.includes("if(mode==='editor'){editorKey(e);return}")&&html.includes("if(mode==='editor'){acc=0;updateEditor(dt);renderer.render(editorScene,editorCam)"),'editor has its own mode, camera and key router');
  assert(html.includes("if(L.custom){lastReward=")&&html.includes("custom?'<span>Custom level test · campaign records are unchanged</span>'")&&html.includes("if(!L.custom)for(let k=0;k<3;k++){const sp=boostPads.find(bp=>bp.secret)"),'custom test runs skip campaign rewards and secrets');
  {const d=JSON.parse(JSON.stringify(def));d.objects.push({id:'r1',kind:'barrier',z:-28,off:2,h:0,rot:25,scale:1.5},{id:'r2',kind:'crate',z:-26,off:1,h:0,rot:30,scale:1.4},{id:'r3',kind:'cone',z:-24,off:-1,h:0,rot:-45,scale:.8},{id:'r4',kind:'barrel',z:-22,off:3,h:0,rot:10,scale:1.3});const r=ed.editorToRuntimeLevel(d);const br=r.barriers[0],cr=r.crates[0],cn=r.cones[0],rl=r.roll[0];assert(br.length===4&&br[0]===2&&br[1]===-28&&br[2]===25&&br[3]===1.5,'barrier keeps editor offset, rotation and scale');assert(cr.length===5&&cr[0]===1&&Math.abs(cr[1]-.84)<1e-9&&cr[2]===-26&&cr[3]===30&&cr[4]===1.4,'crate keeps editor lane, height, rotation and scale');assert(cn.length===4&&cn[0]===-1&&cn[1]===-24&&cn[2]===-45&&cn[3]===.8,'cone keeps editor rotation and scale');assert(rl&&rl.kind==='barrel'&&rl.offs[0]===3&&rl.startZ===-22&&rl.scale===1.3&&Math.abs(rl.speed-6.1)<1e-9,'rolling barrel keeps editor offset and scale');}
  assert(html.includes("const g=prop('barrier',pos.x,pos.y,pos.z,3*sc,1*sc,.6*sc,'#f7efe0')")&&html.includes('cuboid(.6*sc,.6*sc,.6*sc)')&&html.includes('cuboid(.2*sc,.32*sc,.2*sc)')&&html.includes('R.col(sc)')&&html.includes('if(rot)q.multiply(new THREE.Quaternion().setFromAxisAngle(_Y,rot*Math.PI/180))'),'test-run obstacles apply editor rotation and scale to game meshes and colliders');
  assert(html.includes("if(mode==='paused'&&editorTestActive){restart();show('play');startBanner();return}")&&html.includes("if(editorTestActive||curLevel<0||!L||L.custom){editorTestActive=false;editorRuntime=null;startLevel(lastCampaignLevel);show('play');startBanner();return}")&&html.includes("if(!custom)lastCampaignLevel="),'main-menu Play restores the campaign after an editor test and pause Restart keeps the test active');
  console.log('Level editor checks passed'); }

// --- Ghost racing: recording format, interpolation, delta, personal best and previous attempt
{ const html=fs.readFileSync('index.html','utf8');
  const gh=new Function(html.split('//GHOST')[1].split('//END GHOST')[0]+';return {GHOST_DT,GHOST_MAX,ghostNorm,ghostSampleAt,ghostDelta,ghostSaveResult};')();
  assert(gh.GHOST_DT===0.1&&gh.GHOST_MAX>=1800,'ghost sampling is 10 Hz with a bounded buffer');
  const raw=[[0,0,0,0,0,0,0,1,12],[0.5,5,0,-10,0,0,0,2,14],[1,10,0,-20,0,0,0,1,16]];
  const g=gh.ghostNorm(raw);assert(g&&g.s.length===3&&Math.abs(g.dur-1)<1e-9&&Math.abs(g.s[1][4]+Math.abs(g.s[1][4]))<1e-6,'ghost data is normalized with unit quaternions: '+JSON.stringify(g.s[1].slice(4,8)));
  assert(gh.ghostNorm([])===null&&gh.ghostNorm([[0,0,0,0,0,0,0,1,0]])===null&&gh.ghostNorm([[0,0,0,0,0,0,0,1,0],[0,1,2,3,0,0,0,1,0]])===null,'empty and non-increasing ghosts are rejected');
  const mixed=gh.ghostNorm([[0,0,0,0,0,0,0,1,1],['x',1,2,3,0,0,0,1,1],[.2,2,1,-4,0,0,0,1,5],[.3,3,1,-6,NaN,0,0,1,5],[.4,4,1,-8,0,0,0,1,6]]);
  assert(mixed&&mixed.s.length===3,'bad samples inside a ghost are skipped');
  const a=gh.ghostSampleAt(g,0.25);assert(a&&Math.abs(a[1]-2.5)<1e-9&&Math.abs(a[3]+5)<1e-9&&Math.abs(a[8]-13)<1e-9,'position and speed interpolate between timestamped samples');
  const qa=gh.ghostSampleAt(g,0.5);assert(Math.abs(Math.hypot(qa[4],qa[5],qa[6],qa[7])-1)<1e-9,'interpolated quaternion is normalized');
  assert(gh.ghostSampleAt(g,0)[1]===0&&gh.ghostSampleAt(g,99)[3]===-20,'playback clamps at the start and end');
  assert(Math.abs(gh.ghostDelta(g,-5,0.1)-0.15)<1e-9&&gh.ghostDelta(g,-5,0.5)<0,'positive means player ahead, negative means behind');
  assert(Math.abs(gh.ghostDelta(g,1,0) - 0)<1e-9&&Math.abs(gh.ghostDelta(g,-30,2)+1)<1e-9,'delta clamps before the start and after the finish');
  const sb={};const r1=gh.ghostSaveResult(sb,'sky',1,raw);assert(r1&&r1.isPB&&Math.abs(sb.ghosts.sky.best.dur-1)<1e-9&&sb.ghosts.sky.prev===sb.ghosts.sky.best,'first finish records both personal best and previous attempt');
  const slow=raw.map(s=>[s[0]*2,s[1],s[2],s[3],s[4],s[5],s[6],s[7],s[8]]);const r2=gh.ghostSaveResult(sb,'sky',2,slow);assert(r2&&!r2.isPB&&Math.abs(sb.ghosts.sky.prev.dur-2)<1e-9&&Math.abs(sb.ghosts.sky.best.dur-1)<1e-9,'slower attempt becomes the previous attempt and keeps the best');
  const fast=raw.map(s=>[s[0]*.5,s[1],s[2],s[3],s[4],s[5],s[6],s[7],s[8]]);const r3=gh.ghostSaveResult(sb,'sky',.5,fast);assert(r3&&r3.isPB&&Math.abs(sb.ghosts.sky.best.dur-.5)<1e-9&&Math.abs(sb.ghosts.sky.prev.dur-.5)<1e-9,'faster attempt replaces personal best and previous attempt');
  assert(gh.ghostSaveResult(sb,'sky',1,[])===null&&gh.ghostSaveResult(null,'sky',1,raw)===null,'invalid ghost results are ignored');
  assert(!JSON.stringify(sb).includes('cart')&&Object.keys(sb.ghosts).join()==='sky','ghost records are kept per level');
  const {normalizeSave}=new Function(html.split('//SAVE')[1].split('//END SAVE')[0]+';return{normalizeSave}')();
  const fresh=normalizeSave(null);assert(fresh.ghosts&&fresh.ghostMode==='best','fresh saves default to personal best ghosts');
  const saved=normalizeSave(JSON.parse(JSON.stringify(sb)));assert(saved.ghosts.sky.best&&saved.ghosts.sky.prev,'ghost records survive save normalization');
  const corrupt=normalizeSave({ghosts:{sky:{best:{s:[[0,0,0,0,0,0,0,1,0],[.1,'x',0,0,0,0,0,1,0]]},prev:{s:'bad'}},desert:{best:{s:raw}}},ghostMode:'weird'});
  assert(!corrupt.ghosts.sky&&corrupt.ghosts.desert.best&&corrupt.ghostMode==='best','corrupt ghosts and unknown ghost modes are repaired');
  assert(normalizeSave({ghostMode:'none'}).ghostMode==='none'&&normalizeSave({ghostMode:'prev'}).ghostMode==='prev','ghost choice persists');
  for(const t of ['id="ghostBar"','data-ghost="none"','data-ghost="best"','data-ghost="prev"','id="ghostHud"','id="ghostDelta"','id="ghostLabel"','id="ghostInfo"'])assert(html.includes(t),'ghost UI token '+t+' exists');
  assert(html.includes("if(running&&!done&&typeof ghostRecordTick==='function')ghostRecordTick();")&&html.includes("if(typeof ghostCompleteRun==='function')ghostCompleteRun(t);"),'runs record timestamps while moving and save only on finish');
  assert(html.includes('transparent:true,opacity:.42')&&html.includes("ghostVisual=new THREE.Group();ghostVisual.name='ghostRacer'")&&!/ghostVisual[^\n]*createCollider|createCollider[^\n]*ghost/i.test(html),'ghost is a translucent visual clone without physics');
  assert(html.includes("if(mode==='play'&&ghostMixer)ghostMixer.update(dt)")&&html.includes('a=ghostSampleAt(g,Math.max(0,time))'),'ghost playback follows the race timer');
  console.log('Ghost racing checks passed'); }

// --- Cinematic crash replay: significance gating, camera choice, recorded interpolation, slow motion and skip
{ const html=fs.readFileSync('index.html','utf8');
  const pure=html.split('//REPLAY PURE')[1].split('//END REPLAY PURE')[0];
  const frames=[{t:0,x:0,y:0,z:0,qx:0,qy:0,qz:0,qw:1,spd:10},{t:.5,x:5,y:1,z:-4,qx:0,qy:0.7071,qz:0,qw:0.7071,spd:14},{t:1,x:10,y:2,z:-10,qx:0,qy:1,qz:0,qw:0,spd:20}];
  const rp=new Function('replay','replayClock',pure+';return {replayChooseAngle,replayPoseAt,replayRate};')({frames,type:'crash'},4);
  assert(rp.replayChooseAngle('flip','',0)==='elevated'&&rp.replayChooseAngle('fall','',0)==='wide','flips and falls pick elevated and wide cameras');
  assert(rp.replayChooseAngle('crash','barrier',8)==='side'&&rp.replayChooseAngle('crash','barrel',8)==='wide'&&rp.replayChooseAngle('crash','mover',8)==='elevated'&&rp.replayChooseAngle('crash','crate',8)==='close'&&rp.replayChooseAngle('crash','cone',8)==='close','crash types map to different camera angles');
  const pool=new Set(['side','close','wide','elevated']);for(let k=0;k<12;k++){const a=new Function('replayClock',pure+';return replayChooseAngle("crash","unknown",'+k+');')(k);assert(pool.has(a),'unknown crash still picks a cinematic angle');}
  const a0=rp.replayPoseAt(-1),am=rp.replayPoseAt(.25),a1=rp.replayPoseAt(5);
  assert(a0.x===0&&a1.x===10,'replay frames clamp at both ends');
  assert(Math.abs(am.x-2.5)<1e-9&&Math.abs(am.y-.5)<1e-9&&Math.abs(am.z+2)<1e-9&&Math.abs(am.spd-12)<1e-9,'recorded positions interpolate between frames');
  const ql=Math.hypot(am.qx,am.qy,am.qz,am.qw);assert(Math.abs(ql-1)<1e-9&&am.qy>0,'replay rotation is interpolated and normalized');
  assert(rp.replayRate(0)===.72&&rp.replayRate(.4)===.6&&rp.replayRate(.9)===.3,'replay slows down for the crash moment');
  {const fall=new Function('replay','replayClock',pure+';return {replayRate};')({type:'fall'},0);assert(fall.replayRate(.75)===.6&&fall.replayRate(.9)===.3,'fall replays slow down for the drop');}
  for(const t of ['id="replay"','id="replaySkip"','id="replayFill"','id="replayAngle"','id="replaySlow"','>Skip ▸<','CRASH REPLAY','SLOW MOTION','WIDE CINEMATIC','CLOSE-UP','ELEVATED'])assert(html.includes(t),'replay UI token '+t+' exists');
  assert(html.includes("((!soft&&impact>5.5)||(soft&&impact>7.5)))replaySchedule('crash',hitKind,impact)"),'only significant impacts schedule a replay');
  assert(html.includes('replayBuf.length<8')&&html.includes('replayNextAt=replayClock+3.2')&&html.includes("kind=(tnow.y<roadY(tnow.z)-6.5||tnow.y<deathY)?'fall':'flip'"),'replays need enough recorded frames, have a cooldown and cover flips and falls');
  assert(html.includes('if(replay.active){acc=0;break}step(1/60);acc-=1/60}'),'physics steps pause during replay');
  assert(html.includes('if(pend){replayReturn=0;reset();wipe()}')&&html.includes('replayReturn=.9')&&html.includes('replay.pendingReset=replay.type===\'flip\'||replay.type===\'fall\''),'only flip/fall replays defer the auto-reset; other crashes return to the same pose smoothly');
  assert(html.includes("if(replay.active&&typeof replayUpdateView==='function'){replayUpdateView(dt,now)}"),'replay camera takes over the view without touching the physics body');
  assert(html.includes("if(typeof replay!=='undefined'&&replay.active){if(b.id==='replaySkip'){e.preventDefault();skipReplay()}")&&html.includes("if(e.code==='Escape'||e.code==='Space'||e.code==='Enter'){e.preventDefault();replayEnd(true)}"),'SKIP button and Space/Esc skip immediately');
  assert(html.includes('replayRecord(dt);replayTick(dt)')&&html.includes('replayBuf.push({t:replayClock,x:p.x,y:p.y,z:p.z,qx:q.x,qy:q.y,qz:q.z,qw:q.w,spd:'),'replay records actual gameplay poses at 30 Hz');
  console.log('Crash replay checks passed'); }

// --- Online leaderboard: validation, ranking, personal records, real Firebase paths and rules ---
{ const html=fs.readFileSync('index.html','utf8');
  const pure=html.split('//LEADERBOARD PURE')[1].split('//END LEADERBOARD PURE')[0];
  const levels=[{id:'sky',name:'Green Highlands'},{id:'desert',name:'Desert Rush'},{id:'frost',name:'Snowy Summit'},{id:'magma',name:'Volcano Valley'}];
  const lb=new Function('LEVELS',pure+';return {LB_LEVELS,LB_MIN_MS,LB_MAX_MS,LB_PUBLIC_LIMIT,LB_GLOBAL_LIMIT,LB_GLOBAL_FETCH,lbCleanName,lbValidLevel,lbValidScore,lbMs,lbClock,lbWithRanks,lbMergeGlobal,lbRecordUpdate,lbLevelName};')(levels);
  assert(lb.LB_LEVELS.join()==='sky,desert,frost,magma'&&lb.LB_PUBLIC_LIMIT>=40&&lb.LB_GLOBAL_LIMIT===50&&lb.LB_GLOBAL_FETCH>=lb.LB_GLOBAL_LIMIT,'only the four campaign levels have online boards and global reads keep enough rows per world');
  assert(lb.lbValidLevel('sky')&&!lb.lbValidLevel('custom-1')&&!lb.lbValidLevel('../x')&&!lb.lbValidLevel(''),'level ids are validated');
  assert(lb.lbValidScore('sky',45250,'Racer')&&!lb.lbValidScore('sky',9999,'Racer')&&!lb.lbValidScore('sky',1800001,'Racer')&&!lb.lbValidScore('sky',45000.5,'Racer')&&!lb.lbValidScore('sky','45000','Racer')&&!lb.lbValidScore('custom-1',45000,'Racer'),'scores must be whole milliseconds inside the allowed range on a campaign level');
  assert(!lb.lbValidScore('sky',45000,'')&&!lb.lbValidScore('sky',45000,'   ')&&!lb.lbValidScore('sky',45000,'x'.repeat(25))&&lb.lbValidScore('sky',45000,'x'.repeat(24)),'names must be 1 to 24 characters');
  assert(lb.lbCleanName('  Ada   Lovelace \n ') === 'Ada Lovelace'&&lb.lbCleanName(null)===''&&lb.lbCleanName('x'.repeat(50)).length===24,'names are trimmed and capped');
  assert(lb.lbMs(45.6784)===45678&&lb.lbMs(-2)===0&&lb.lbMs('abc')===0,'times convert to integer milliseconds');
  assert(lb.lbClock(0)==='00:00.000'&&lb.lbClock(61234)==='01:01.234'&&lb.lbClock(5999999)==='99:59.999','times format as mm:ss.mmm');
  const ranked=lb.lbWithRanks([{uid:'a',ms:40000},{uid:'b',ms:42000},{uid:'c',ms:42000},{uid:'d',ms:45000}]);
  assert(ranked.map(r=>r.rank).join()==='1,2,2,4','ties share a rank and the next rank skips a place');
  const merged=lb.lbMergeGlobal({sky:[{uid:'s',name:'S',ms:41000},{uid:'t',name:'T',ms:50000}],desert:[{uid:'d',name:'D',ms:39000}],frost:[{uid:'f',name:'F',ms:41000}],magma:[]},3);
  assert(merged.length===3&&merged[0].uid==='d'&&merged[0].level==='desert'&&merged[1].uid==='f'&&merged[2].uid==='s','global board merges every level and keeps the fastest runs');
  assert(merged.map(r=>r.rank).join()==='1,2,2'&&merged[1].ms===41000&&merged[2].ms===41000&&lb.lbMergeGlobal({},10).length===0,'global ranks share ties and limit the list');
  assert(lb.lbLevelName('frost')==='Snowy Summit'&&lb.lbLevelName('unknown')==='unknown','level names resolve for display');
  const sb={};
  const r1=lb.lbRecordUpdate(sb,'sky',47.5,0);assert(r1&&r1.best===47500&&r1.prev===0&&r1.delta===0&&sb.records.sky.best===47500,'first finish stores a personal best');
  const r2=lb.lbRecordUpdate(sb,'sky',50,47.5);assert(r2&&r2.best===47500&&r2.prev===0,'a slower finish keeps the personal best');
  const r3=lb.lbRecordUpdate(sb,'sky',44.25,47.5);assert(r3&&r3.best===44250&&r3.prev===47500&&r3.delta===3250,'a faster finish stores previous best and improvement');
  const r4=lb.lbRecordUpdate(sb,'desert',61,0);assert(r4&&r4.prev===0&&r4.delta===0&&sb.records.desert.best===61000,'records are separate per level');
  assert(lb.lbRecordUpdate(sb,'custom-1',30,0)===null&&lb.lbRecordUpdate(null,'sky',30,0)===null&&lb.lbRecordUpdate(sb,'sky',0,0)===null,'custom and invalid records are rejected');
  // Global merge must be fed the top 50 of every world: 45 fast Snowy runs plus two sky runs faster than a 47.2s sky run.
  {const by={frost:[],sky:[{uid:'b',ms:41000,name:'B'},{uid:'m',ms:42000,name:'M'}],desert:[],magma:[]};for(let i=0;i<45;i++)by.frost.push({uid:'f'+i,ms:40000+i*100,name:'F'+i});by.sky.push({uid:'me',ms:47200,name:'Me'});for(let i=0;i<5;i++)by.desert.push({uid:'d'+i,ms:50000+i*100,name:'D'+i});const g=lb.lbMergeGlobal(by,lb.LB_GLOBAL_LIMIT);assert(g.length===50,'global board fills to its limit from every world');assert(g.some(r=>r.uid==='f44'&&r.level==='frost'),'global board keeps ranks 41 to 45 from a strong world');assert(g.find(r=>r.uid==='me').rank===48,'global rank counts every faster run in every world');}
  const {normalizeSave}=new Function(html.split('//SAVE')[1].split('//END SAVE')[0]+';return{normalizeSave}')();
  const fresh=normalizeSave(null);assert(fresh.records&&typeof fresh.records==='object'&&fresh.lbSent&&typeof fresh.lbSent==='object','fresh saves include records and sent scores');
  const legacy=normalizeSave({times:{sky:[44.5,47.2,50],desert:[60]},records:{sky:{best:'x'},bonus:{best:1}},lbSent:{u1:{sky:44500,bad:5,custom:1},bad:{x:1}}});
  assert(legacy.records.sky.best===44500&&legacy.records.sky.prev===47200&&legacy.records.sky.delta===2700,'legacy best times seed personal records');
  assert(legacy.records.desert.best===60000&&!legacy.records.bonus,'invalid record entries are removed and valid levels kept');
  assert(legacy.lbSent.u1.sky===44500&&!legacy.lbSent.u1.bad&&!legacy.lbSent.u1.custom&&!legacy.lbSent.bad,'sent-score cache only keeps valid campaign entries');
  const badRec=normalizeSave({records:{sky:{best:-5}},lbSent:'oops'});assert(!badRec.records.sky&&badRec.lbSent&&typeof badRec.lbSent==='object','corrupt leaderboard save fields are repaired');
  for(const t of ['id="leaderboard"','data-go="leaderboard"','id="lbAuth"','id="lbAuthText"','id="lbRefresh"','id="lbTabs"','id="lbBoardHead"','id="lbList"','id="lbRecords"','id="lbNote"','id="finRecord"'])assert(html.includes(t),'leaderboard UI token '+t+' exists');
  assert(html.includes("projectId:'damp-2406a'")&&html.includes("authDomain:'damp-2406a.firebaseapp.com'")&&html.includes("apiKey:'AIzaSyDJhWSi7QZKXtOPYwKHPF7zPg_klh1If7w'")&&html.includes("appId:'1:940989851976:web:f8fd07c258afa71fd22b7d'"),'leaderboard reuses the DampGames.dk Firebase project');
  assert(html.includes("'/vendor/firebase/firebase-app.js'")&&html.includes('https://www.gstatic.com/firebasejs/10.14.1/'),'Firebase SDK loads from the Damp site vendor path with the same-version CDN fallback');
  assert(!/initializeApp\(LB_CONFIG\)[^\n]*initializeApp|createUserWithEmailAndPassword|signInWithEmailAndPassword|signInAnonymously/.test(html),'the game does not create a second Firebase app or invent its own auth');
  assert(html.includes("'cartchaos_times',levelId,'scores',uid")&&html.includes("'people',who.uid")&&html.includes("localStorage.getItem('damp-name')")&&html.includes("onAuthStateChanged(auth,"),'scores use the existing Damp account identity and people name lookup');
  assert(html.includes("F.setDoc(ref,{name:nm,ms,at:F.serverTimestamp()})")&&html.includes("F.orderBy('ms','asc')")&&html.includes("F.getCountFromServer(q)"),'scores are written with server timestamps and read fastest-first from Firestore');
  assert(html.includes("if(cur&&Number.isInteger(cur.ms)&&cur.ms<=ms){lbMarkSent(uid,levelId,cur.ms);return {skipped:true,ms:cur.ms}}")&&html.includes("if(sent&&sent<=best){lbSetFinishStatus('Already posted '+lbClock(sent)+' ✓',true);return}"),'slower or duplicate submissions are blocked before writing');
  assert(html.includes("const best=lbBestLocal(levelId)||ms;")&&html.includes("if(!Number.isInteger(best)||best<LB_MIN_MS){lbSetFinishStatus('Run too short to post to the online board',false);return}")&&html.includes("const r=await lbSubmit(levelId,best);")&&html.includes("best!==ms?'Posted personal best '+lbClock(best)+' to online leaderboard':'Posted to online leaderboard'"),'finishing submits the best known local time for the world');
  assert(html.includes("if(!lbValidScore(levelId,best,lbCleanName(lbState.name)||'player')){lbSetFinishStatus('Score did not pass validation',false);return}")&&html.includes("if(!lbValidScore(levelId,ms,nm))throw new Error('Score did not pass validation.')"),'runs are validated before submitting');
  assert(html.includes('function lbQueue(task){const run=lbState.writeChain.then(task,task);lbState.writeChain=run.catch(()=>{});return run}')&&html.includes('writeChain:Promise.resolve()')&&html.includes("lbState.uid!==uidAtCall"),'score writes are queued and tied to the signed-in account');
  assert(html.includes("const fetchLevel=async(id,lim=LB_PUBLIC_LIMIT)=>")&&html.includes("fetchLevel(id,LB_GLOBAL_FETCH)")&&html.includes("rows=lbMergeGlobal(by,LB_GLOBAL_LIMIT)")&&!/const fetchLevel=async id=>/.test(html),'global board reads 50 rows per world before merging');
  assert(html.includes("lbOnFinish(L.id,Math.round(t*1000));")&&html.includes("lbRecordUpdate(save,L.id,t,prevBest)")&&html.includes('if(custom)frec.hidden=true;'),'finishing updates personal records and submits only campaign runs');
  assert(html.includes("finishStatus")&&html.includes("if(!lbState.user){lbSetFinishStatus('Sign in on DampGames.dk to post your time',false);return}")&&html.includes("if(lbState.auth==='guest')"),'guests get view-only boards and a clear finish message');
  assert(html.includes("class=\"lb-spinner\"")&&html.includes('data-lb-action="retry"')&&html.includes('No times posted yet')&&html.includes("class=\"lb-row'+rankCls")&&html.includes("rank-1")&&html.includes("class=\"lb-me-pin\""),'board has loading, error, empty, top-three and own-position presentation');
  assert(html.includes("data-lb-tab=\"global\"")&&html.includes("lbState.tab=b.dataset.lbTab;renderLeaderboard();lbFetchBoard(lbState.tab)")&&html.includes('function lbRefresh(forceSync)'),'global and per-level tabs refresh through Firestore');
  const rules=fs.readFileSync('firestore.rules','utf8');
  assert(rules.includes('match /cartchaos_times/{levelId}/scores/{uid}')&&rules.includes("levelId in ['sky', 'desert', 'frost', 'magma']"),'Firestore rules add the Cart Chaos board for campaign levels only');
  assert(rules.includes('function cartChaosScore(data)')&&rules.includes('data.keys().hasOnly([\'name\', \'ms\', \'at\'])')&&rules.includes('data.ms >= 10000')&&rules.includes('data.ms <= 1800000')&&rules.includes('data.at == request.time'),'rules validate fields, range and server timestamp');
  assert(rules.includes("allow create: if request.auth != null && request.auth.uid == uid")&&rules.includes("allow update: if request.auth != null && request.auth.uid == uid")&&rules.includes('request.resource.data.ms < resource.data.ms')&&rules.includes('&& !exists(/databases/$(database)/documents/cartchaos_times/$(levelId)/scores/$(uid))'),'rules only let owners create once or improve their own time');
  assert(rules.includes('match /cartchaos_times/{levelId}/scores/{uid} {')&&/match \/cartchaos_times[\s\S]{0,1000}allow delete: if false;/.test(rules)&&rules.includes("match /skalstrack_tracks/{trackId}/scores/{uid}")&&/match \/\{document=\*\*\} \{\s+allow read, write: if false;/.test(rules),'existing rules stay intact and Cart Chaos rows cannot be deleted');
  const readme=fs.readFileSync('README.txt','utf8');
  assert(readme.includes('Level editor:')&&readme.includes('Ghost racing:')&&readme.includes('Cinematic crash replay:')&&readme.includes('Online leaderboard:')&&readme.includes('firestore.rules')&&readme.includes('cartchaos_times')&&readme.includes('merge only that block')&&readme.includes('Security limit:'),'README documents the new systems, rules merge and security limit');
  console.log('Online leaderboard checks passed'); }
