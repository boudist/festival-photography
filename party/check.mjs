import {readFileSync as r,readdirSync} from 'node:fs';
const J=f=>JSON.parse(r(f)),x=J('sections.json').sections.find(s=>s.slug==='parties').exclude_photos,d='site/data/',P=J(d+'sections/parties.json').map(p=>p[0]),S=new Set(P),on=new Set(readdirSync(d+'years').flatMap(f=>J(d+'years/'+f).map(p=>p[0])));
console.log('RESULT parties',P.length,'unique',S.size,'media wall in parties',x.filter(i=>S.has(i)).length,'media wall elsewhere on site',x.filter(i=>on.has(i)).length,'of',x.length,'site total',on.size);
for(const f of readdirSync(d+'sections'))console.log('RESULT',f,J(d+'sections/'+f).length);
