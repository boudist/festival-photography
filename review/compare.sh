set -e
snap(){ node -e 'const f=require("fs"),r=x=>JSON.parse(f.readFileSync("site/data/"+x));const i=r("index.json");const all=[];for(const y of f.readdirSync("site/data/years"))all.push(...r("years/"+y).map(p=>p[0]));f.writeFileSync(process.argv[1],JSON.stringify({all,sections:Object.fromEntries(i.sections.map(s=>[s.slug,r("sections/"+s.slug+".json").map(p=>p[0])]))}))' $1; }
mkdir -p result
node scripts/fetch-flickr.mjs; snap result/new.json
git fetch -q --depth 1 origin main
git checkout -q FETCH_HEAD -- sections.json scripts/fetch-flickr.mjs
node scripts/fetch-flickr.mjs; snap result/old.json
git checkout -q HEAD -- sections.json scripts site cache; git clean -fdq site cache
