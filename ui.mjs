import fs from 'fs';import assert from 'assert';
const h=fs.readFileSync('index.html','utf8').replace(/\r\n/g,'\n');
const ids=[...h.matchAll(/<section id="(\w+)"/g)].map(m=>m[1]).concat('play','new');
for(const m of h.matchAll(/data-go="(\w+)"/g)) assert(ids.includes(m[1]),'button leads nowhere: '+m[1]);
for(const m of h.matchAll(/\$\('(\w+)'\)/g)) assert(h.includes('id="'+m[1]+'"'),'missing element '+m[1]);
for(const id of ['levelList','cartList','outfitList','pantsList','shoeList','hairList','hairColorList','hatList','accList','wheelDesignList','wheelColorList','wheelMatList','trailList','cartInfo','trailInfo','upgradeList','keyList','setMusic','setSfx','setQuality','setCam','setSteer','finish','finNext','finRetry','finMenu','finProgress','finConfetti','finReward','hudRoot','speedo','progressTrack','boostBar','dailyList','dailyBadge','dailyTimer','achList','achBadge','achCount','achTotal','statsGrid','statsWorlds','toasts']) assert(h.includes('id="'+id+'"'),'missing UI element '+id);
for(const label of ['Play Again','Next Level','Main Menu']) assert(h.includes('>'+label+'<'),'finish screen has a '+label+' button');
for(const token of ['lc-goal','3★ <b>','2★ <b>','startBanner','finish-progress','fin-progbar','burstConfetti','4 Levels · 36 Sections','finProgress']) assert(h.includes(token),'Stage 9 polish has '+token);
assert(!/three levels \(Sky Run/.test(h),'meta description is up to date');
assert(!/Next\/Retry\/Levels/.test(h),'finish buttons are updated');
assert(h.includes('STAR_TIMES={sky:[50,62],desert:[56,70],frost:[58,72],magma:[62,78]}'),'star targets are defined for all four worlds');
for(const f of ['img/sky.jpg','img/desert.jpg','img/frost.jpg','img/magma.jpg']) assert(fs.existsSync(f),'missing level preview '+f);
// Graphics presets and the developer performance overlay.
assert(h.includes('data-q="0"')&&h.includes('data-q="1"')&&h.includes('data-q="2"')&&h.includes('data-q="3"'),'four graphics quality buttons exist');
assert(/data-q="0"[^>]*>Low<.*data-q="1"[^>]*>Medium<.*data-q="2"[^>]*>High<.*data-q="3"[^>]*>Ultra</.test(h),'quality buttons read Low, Medium, High, Ultra in order');
assert(h.includes('id="perfHud" hidden'),'developer performance overlay exists and starts hidden');
for(const t of ['Low: short view distance','Medium: balanced view','High: full view','Ultra: farthest view']) assert(h.includes(t),'quality hint describes '+t);
// Secret speed line wording and final polish copy in the UI markup.
assert(h.includes('Discover a secret speed line.')&&!h.includes('Discover a secret shortcut'),'Explorer achievement uses secret speed line wording');
assert(h.includes('Secret speed lines')&&h.includes('Secret speed line!'),'stats and toast use secret speed line wording');
const readme=fs.readFileSync('README.txt','utf8');
assert(readme.includes('secret speed line')&&!/shortcut/i.test(readme),'README uses secret speed line wording only');
console.log('Menu checks passed');
const {buy,equippedId,resolveLook,CATALOG,UPGRADES}=new Function(h.split('//SHOP')[1].split('//END SHOP')[0]+';return{buy,equippedId,resolveLook,CATALOG,UPGRADES}')();
const v={coins:70,speed:0,grip:0,stab:0,cart:'steel',outfit:'red',color:'steel',char:'red',owned:['steel','red']};
buy(v,'speed');assert(v.speed===1&&v.coins===50,'upgrade');
buy(v,'gold');assert(v.cart==='steel'&&v.coins===50,'cannot overspend');
buy(v,'blue');buy(v,'steel');buy(v,'blue');assert(v.cart==='blue'&&v.coins===20,'pay once and equip');
buy(v,'stab');assert(v.stab===1&&v.coins===0,'stability upgrade');
buy(v,'stab');assert(v.stab===1&&v.coins===0,'cannot overspend on stability');
console.log('Shop checks passed');
// Cosmetic catalogue: every category has a free default, unique ids, valid kinds and sane prices.
const cats=[...new Set(Object.values(CATALOG).map(i=>i.cat))];
for(const c of ['cart','outfit','pants','shoes','hair','hairColor','hat','accessory','wheelColor','wheelDesign','wheelMaterial','trail']) assert(cats.includes(c),'missing category '+c);
for(const [id,it] of Object.entries(CATALOG)) assert(it.name&&it.desc&&it.cat&&it.swatch&&Number.isFinite(it.cost)&&it.cost>=0,'bad catalog item '+id);
assert(Object.keys(CATALOG).filter(id=>CATALOG[id].cat==='cart').length>=7,'seven cart designs');
for(const c of cats) assert(Object.values(CATALOG).some(i=>i.cat===c&&i.cost===0),'free default for '+c);
// Purchases save coins, equip in the right slot, and never equip what cannot be paid for.
const k={coins:700,upgrades:0,speed:0,grip:0,stab:0,cart:'steel',outfit:'red',pants:'pants_jeans',shoes:'shoe_sneakers',hair:'hair_short',hairColor:'hc_chestnut',hat:'hat_none',accessory:'acc_none',trail:'trail_none',wheels:{color:'wc_steel',design:'wd_standard',material:'wm_rubber'},owned:['steel','red','pants_jeans','shoe_sneakers','hair_short','hc_chestnut','hat_none','acc_none','trail_none','wc_steel','wd_standard','wm_rubber'],color:'steel',char:'red'};
assert(buy(k,'racing')&&k.cart==='racing'&&k.coins===580,'cart purchase equips');
assert(buy(k,'hat_crown')&&k.hat==='hat_crown'&&k.coins===500,'hat purchase equips');
assert(buy(k,'wc_gold')&&k.wheels.color==='wc_gold'&&buy(k,'wd_star')&&k.wheels.design==='wd_star'&&buy(k,'wm_chrome')&&k.wheels.material==='wm_chrome','wheel parts equip in their own slots');
assert(buy(k,'trail_rainbow')&&k.trail==='trail_rainbow','trail purchase equips');
assert(buy(k,'hair_mohawk')&&buy(k,'pants_violet')&&buy(k,'acc_pack')&&k.hair==='hair_mohawk'&&k.pants==='pants_violet'&&k.accessory==='acc_pack','rider cosmetics equip');
const broke={coins:0,speed:0,grip:0,stab:0,cart:'steel',outfit:'red',wheels:{color:'wc_steel',design:'wd_standard',material:'wm_rubber'},owned:['steel','red','wc_steel','wd_standard','wm_rubber']};
assert(buy(broke,'future')===false&&broke.cart==='steel'&&broke.coins===0,'cannot buy an unaffordable cart');
assert(buy(broke,'hat_crown')===false&&!broke.owned.includes('hat_crown'),'cannot buy an unaffordable cosmetic');
// Previewing an unowned item changes only that category and leaves the saved look untouched.
const before=JSON.stringify(k);const pv=resolveLook('future',k);
assert(pv.cartKind==='cart_future'&&pv.wheelDesign==='wheel_star'&&JSON.stringify(k)===before,'preview does not mutate the save');
const wp=resolveLook('wc_cyan',k);assert(wp.wheelColor==='#3ee0ff'&&wp.cartId===k.cart,'wheel colour preview keeps the equipped cart');
console.log('Cosmetic catalogue and preview checks passed');
