import fs from 'fs';import os from 'os';import path from 'path';import assert from 'assert';
const h=fs.readFileSync('index.html','utf8');
const tmp=path.join(os.tmpdir(),'cc-syntax-'+process.pid+'.mjs');
fs.writeFileSync(tmp,h.split('<script type="module">')[1].split('</script>')[0]);
(await import('child_process')).execSync('node --check "'+tmp+'"');fs.unlinkSync(tmp);
const drive=eval('('+h.split('//DRIVE')[1].split('//END')[0]+')');
const run=(s,i,g=true,n=300)=>{for(let k=0;k<n;k++)drive(s,i,1/60,g);return s};
const go={throttle:1,steer:0,boost:0};
let s=run({speed:0,yaw:0,lean:0},go);assert(Math.abs(s.speed-14)<.3,'top speed '+s.speed);
run(s,{...go,boost:1});assert(s.speed>21,'boost');
run(s,go,true,60);assert(s.speed<15.1&&s.speed>13.9,'boost fades back to normal top speed: '+s.speed);
run(s,{...go,boost:1});run(s,{throttle:0,steer:0},true);assert(s.speed<1,'coasting slows');
s=run({speed:10,yaw:0,lean:0},{...go,steer:1},true,30);assert(s.yaw>0&&s.lean>0,'left turn');
s=run({speed:0,yaw:0,lean:0},{...go,steer:1,throttle:0});assert(s.yaw===0,'no turning when stopped');
console.log('All checks passed');
const mud=run({speed:14,yaw:0,lean:0},go);for(let k=0;k<300;k++)drive(mud,go,1/60,true,{max:.45,drag:3,slow:30});assert(mud.speed<7,'mud slows '+mud.speed);
const w=drive({speed:10,yaw:0,lean:0,wobble:1},{...go,steer:1},1/60,true),c=drive({speed:10,yaw:0,lean:0},{...go,steer:1},1/60,true);assert(w.yaw<c.yaw,'wobble weakens steering');
JSON.parse(h.split('const BODY=')[1].split(';\n//END BODY')[0]);
console.log('Stage 2 checks passed');
{ const lv=new Function(h.split('//LEVELS')[1].split('//END LEVELS')[0]+';return LEVELS')();
  assert(lv.length>=3,'three levels'); assert(new Set(lv.map(l=>l.id)).size===lv.length,'unique level ids');
  const models=fs.readFileSync('models.js','utf8');
  for(const l of lv){
    for(const kind of [l.crateKind,l.roll.kind,l.theme.island,l.theme.tree,l.theme.cloud,l.menKind||'snowman']) assert(models.includes('"'+kind+'":"'),l.id+': GLB for '+kind+' is in models.js');
    assert(l.theme.sky&&l.theme.fog&&l.theme.road&&l.theme.ramp,l.id+': theme colours set');
    let y=0;const secs=l.sections.map(([z0,z1,w,drop=0])=>{const o={z0,z1,w,drop,y0:y};y-=drop;return o});
    const on=(z,pad=0)=>secs.find(q=>z<=q.z0-pad&&z>=q.z1+pad);
    secs.forEach((q,i)=>{assert(q.z0>q.z1,l.id+': section runs toward -z'); if(i) assert(secs[i-1].z1>=q.z0,l.id+': sections do not overlap')});
    assert(on(l.start.z),l.id+': start is on the road');
    assert(on(l.finishZ,3),l.id+': finish gate sits on the last stretch'); assert(on(l.finishZ)===secs[secs.length-1],l.id+': finish in last section');
    assert(l.finishZ-secs[secs.length-1].z1>=12,l.id+': finish has at least 12 m of run-out road');
    for(const z of l.ramps){const q=on(z,2.5);assert(q&&q.drop===0,l.id+': ramp '+z+' fully on flat road')}
    for(const [z] of l.flags) assert(on(z)&&on(z-6),l.id+': checkpoint '+z+' zone on road');
    for(const f of l.patches) assert(on(f.z)&&on(f.z).drop===0,l.id+': surface patch on flat road');
    for(const [x,dy,z] of l.coins) assert(on(z)||dy>1,l.id+': coin at '+z+' is over road or in the air');
    for(const [x,z] of [...l.barriers,...l.men,...l.roll.list,...l.crates.map(c=>[c[0],c[2]])]) assert(on(z),l.id+': obstacle at '+z+' on road');
    for(const [x,z] of l.roll.list) assert(on(z)&&on(z).drop===0&&on(l.roll.start)&&on(l.roll.end),l.id+': rolling hazards run on flat road');
    assert(l.roll.start<l.roll.end,l.id+': hazards respawn upstream');
    assert(l.coins.length===24,l.id+': 24 coins');
    assert(l.flags.length>=3,l.id+': checkpoints');
  }
  console.log('Level data checks passed ('+lv.map(l=>l.name).join(', ')+')'); }
{ const src=h.split('//RUN')[1].split('//END RUN')[0];
  const el={},$=id=>el[id]??={},coins=[{x:0,y:1,z:-5,g:{visible:true}}],checks=[-40];
  const t=new Function('$','coins','checks','finished','L','roadY',src+';spawn={z:8};time=got=0;running=done=false;return{progress,get:()=>({spawn,time,got,done,best})}')($,coins,checks,()=>{},{finishZ:-160},()=>0);
  const go={throttle:1};
  t.progress({x:0,y:1,z:-5},go,1);t.progress({x:0,y:1,z:-5},go,1);assert(t.get().got===1,'coin counted once');
  t.progress({x:0,y:1,z:-42},go,1);assert(t.get().spawn.z===-40,'checkpoint');
  t.progress({x:0,y:1,z:-161},go,1);t.progress({x:0,y:1,z:-161},go,1);assert(t.get().done&&t.get().time===4&&t.get().best===4,'timer stops at finish');
  console.log('Stage 4 checks passed'); process.exit(0); }
