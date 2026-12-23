# Builds the one-file mockup: the real site code plus a colour-balanced selection of photos
import json, random, re
random.seed(7)
d = json.load(open('mockups/photos.json')); c = json.load(open('cache/colours.json'))
s = open('site/app.js').read(); css = open('site/boud.css').read()
H = [(a, int(x), int(y)) for a, x, y in re.findall(r"\['(#\w+)', (\d+), (\d+)\]", s.split('const HUES')[1].split(';')[0])]
grey = int(re.search(r'GREY = (\d+)', s)[1])
rare = int(re.search(r'RARE = (\d+)', s)[1])
def group(v):
    if v[1] < (rare if 2 < v[0] < 12 else grey): return 'dark' if v[2] < 40 else 'light'
    return next(h for h, a, b in H if (a <= v[0] <= b if a <= b else v[0] >= a or v[0] <= b))
G = {}
for p in d['photos']:
    if p[0] in c: G.setdefault(group(c[p[0]]), []).append(p[:7] + c[p[0]])
out = []
for g, l in G.items():
    l.sort(key=lambda p: p[8] if g in ('dark', 'light') else -p[8])
    out += l[:220] + random.sample(l[220:], min(100, len(l[220:]))); print(g, len(l))
print('in mockup', len(out))
h = open('site/index.html').read()
h = h.replace('<link rel="stylesheet" href="style.css?v=dev">', '<meta name="robots" content="noindex"><style>' + open('site/style.css').read() + '</style>')
h = h.replace('<link rel="stylesheet" href="boud.css?v=dev">', '<style>' + css + '</style>')
j = s.replace("fetch(path, path", "fetch('https://festival-photography.com/' + path, path").replace("'vendor/minisearch", "'https://festival-photography.com/vendor/minisearch")
data = json.dumps({'data/pool.json': out}, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
h = h.replace('<script src="app.js?v=dev"></script>', '<script>window.__DATA=' + data + '</script>\n<script>' + j + '</script>')
open('mockups/colour-wall.html', 'w').write(h)
