import {readFileSync as r,readdirSync} from 'node:fs';
const J=f=>JSON.parse(r(f)),c=J('sections.json').sections.find(s=>s.photos),d='site/data/',S=J(d+'sections/parties-awards.json').map(p=>p[0]),on=new Set(readdirSync(d+'years').flatMap(f=>J(d+'years/'+f).map(p=>p[0]))),pk=new Set(c.photos);
console.log('picked',pk.size,'in section',S.filter(i=>pk.has(i)).length,'on site',[...pk].filter(i=>on.has(i)).length,'section total',S.length,'dupes',S.length-new Set(S).size,'site total',on.size);
for(const f of readdirSync(d+'sections')){const n=J(d+'sections/'+f).filter(p=>pk.has(p[0])).length;if(n)console.log(f,n)}
