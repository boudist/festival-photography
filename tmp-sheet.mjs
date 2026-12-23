import sharp from 'sharp'; import {readFileSync} from 'fs';
const ids=readFileSync('tmp-ids.txt','utf8').split('\n').map(l=>l.split(','));
const make=async(list,N,W,H,gap,size,q,bg)=>{const c=await Promise.all(list.map(async([,s,i,k],n)=>({input:await sharp(Buffer.from(await(await fetch(`https://live.staticflickr.com/${s}/${i}_${k}_${size}.jpg`)).arrayBuffer())).resize(W-gap,H-gap).toBuffer(),left:n%N*W+(gap>>1),top:Math.floor(n/N)*H+(gap>>1)})));
return (await sharp({create:{width:W*N,height:H*Math.ceil(list.length/N),channels:3,background:bg}}).composite(c).png().toBuffer().then(b=>sharp(b).resize(W*N,size=='z'?630:undefined).jpeg({quality:q,mozjpeg:true}).toBuffer())).toString('base64').replace(/.{4000}/g,'$&\n')};
console.log('BEGIN_A\n'+await make(ids.filter(x=>x[0]=='c'),5,240,158,4,'z',84,'#f6f3ec')+'\nEND_A');console.log('BEGIN_B\n'+await make(ids.filter(x=>x[0]=='s'),9,200,133,4,'n',72,'#fff')+'\nEND_B');
