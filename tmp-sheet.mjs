import sharp from 'sharp'; import {readFileSync} from 'fs';
const ids=readFileSync('tmp-ids.txt','utf8').split('\n').map(l=>l.split(','));const W=200,H=133,N=9;
const make=async list=>{const c=await Promise.all(list.map(async([,s,i,k],n)=>({input:await sharp(Buffer.from(await(await fetch(`https://live.staticflickr.com/${s}/${i}_${k}_n.jpg`)).arrayBuffer())).resize(W-4,H-4).toBuffer(),left:n%N*W,top:Math.floor(n/N)*H})));
return (await sharp({create:{width:W*N,height:H*Math.ceil(list.length/N),channels:3,background:'#fff'}}).composite(c).jpeg({quality:72}).toBuffer()).toString('base64').replace(/.{4000}/g,'$&\n')};
console.log('BEGIN_A\n'+await make(ids.filter(x=>x[0]!='s'))+'\nEND_A');console.log('BEGIN_B\n'+await make(ids.filter(x=>x[0]=='s'))+'\nEND_B');
