// Numbered contact sheets of the Crowds section, for sorting by eye.
import sharp from 'sharp'; import { readFile, writeFile, mkdir } from 'node:fs/promises';
const list = JSON.parse(await readFile('site/data/sections/crowds.json'));
const tags = {};
for (const y of new Set(list.map(p => p[3].slice(0,4)))) Object.assign(tags, JSON.parse(await readFile(`site/data/tags/${y}.json`)));
await mkdir('out', { recursive: true });
const W=260,H=230,C=6,R=5, bufs=new Array(list.length); let next=0;
const get = async p => { for (let t=0;t<5;t++) { try { const r=await fetch(`https://live.staticflickr.com/${p[1]}/${p[0]}_${p[2]}_n.jpg`); if (r.ok) return Buffer.from(await r.arrayBuffer()); } catch {} await new Promise(r=>setTimeout(r,2000*(t+1))); } return null; };
await Promise.all(Array.from({length:8}, async()=>{ while(next<list.length){ const i=next++; const b=await get(list[i]); if (b) bufs[i]=await sharp(b).resize(W-4,H-22,{fit:'inside'}).toBuffer(); }}));
for (let s=0;s*C*R<list.length;s++) { const comp=[];
  for (let k=0;k<C*R;k++){ const i=s*C*R+k; if(i>=list.length)break; const x=k%C*W,y=(k/C|0)*H;
    if(bufs[i]) comp.push({input:bufs[i],left:x+2,top:y+20});
    comp.push({input:Buffer.from(`<svg width="${W}" height="20"><text x="4" y="16" font-family="sans-serif" font-weight="bold" font-size="17" fill="#ff0">${i}</text></svg>`),left:x,top:y}); }
  await sharp({create:{width:C*W,height:R*H,channels:3,background:'#222'}}).composite(comp).jpeg({quality:82}).toFile(`out/sheet-${String(s).padStart(2,'0')}.jpg`); }
await writeFile('out/list.json', JSON.stringify(list.map((p,i)=>({i,id:p[0],date:p[3],title:p[4],sec:p[5],tags:tags[p[0]]||[],ok:!!bufs[i]}))));
console.log(list.length, 'photos', bufs.filter(Boolean).length, 'downloaded');
// run 2
