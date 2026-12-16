import fs from 'fs';import assert from 'assert';
const h=fs.readFileSync('index.html','utf8');
const ids=[...h.matchAll(/<section id="(\w+)"/g)].map(m=>m[1]).concat('play','new');
for(const m of h.matchAll(/data-go="(\w+)"/g)) assert(ids.includes(m[1]),'button leads nowhere: '+m[1]);
for(const m of h.matchAll(/\$\('(\w+)'\)/g)) assert(h.includes('id="'+m[1]+'"'),'missing element '+m[1]);
console.log('Menu checks passed');
