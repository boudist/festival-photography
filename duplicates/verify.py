"""Compares likely duplicate pairs closely, at about 1024px, and makes thumbnails for the review page.

Read-only: it only downloads images. The pairs can include private photos and this repo is public, so
pairs.enc comes in encrypted, verified.enc goes out encrypted, and nothing about the photos is logged.

For each pair it lines the two images up (so crops and resizes still match) and measures how alike the
overlapping part is, overall and tile by tile. Two frames from a burst line up but differ in some tiles.
"""
import base64, gzip, hashlib, json, os, struct, sys, time, urllib.error, urllib.request
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

HERE = Path(__file__).parent
PAD = 4 * 1024 * 1024
LONG_SIDE = 1000
THUMB = 400
TILES = 8


def open_pairs():
    key = hashlib.sha256(('duplicates:' + os.environ['FLICKR_API_SECRET']).encode()).digest()
    b = (HERE / 'pairs.enc').read_bytes()
    return json.loads(gzip.decompress(AESGCM(key).decrypt(b[:12], b[12:], None)))


def seal(name, data):
    """Same format as seal() in scan.mjs."""
    public = serialization.load_pem_public_key((HERE / 'public-key.pem').read_bytes())
    key, iv = os.urandom(32), os.urandom(12)
    padded = struct.pack('>Q', len(data)) + data
    padded += bytes(PAD - len(padded) % PAD)
    box = AESGCM(key).encrypt(iv, padded, None)
    oaep = padding.OAEP(padding.MGF1(hashes.SHA256()), hashes.SHA256(), None)
    (HERE / name).write_bytes(public.encrypt(key, oaep) + iv + box[-16:] + box[:-16])


def download(photo):
    for suffix in ('_b', '_z', '', '_n'):
        url = f"https://live.staticflickr.com/{photo['server']}/{photo['id']}_{photo['secret']}{suffix}.jpg"
        for attempt in range(4):
            try:
                with urllib.request.urlopen(url, timeout=30) as r:
                    return r.read()
            except urllib.error.HTTPError as e:
                if e.code in (404, 410):
                    break
                time.sleep(3 * (attempt + 1))
            except OSError:
                time.sleep(3 * (attempt + 1))
    return None


def load(path):
    img = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if img is None:
        return None
    scale = LONG_SIDE / max(img.shape[:2])
    return img if scale >= 1 else cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)


def correlation(a, b):
    a, b = a - a.mean(), b - b.mean()
    return float((a * b).sum() / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-6))


def compare(paths):
    cv2.setNumThreads(1)
    a, b = load(paths[0]), load(paths[1])
    if a is None or b is None:
        return None
    ga, gb = (cv2.cvtColor(x, cv2.COLOR_BGR2GRAY) for x in (a, b))
    colour = [float(cv2.cvtColor(x, cv2.COLOR_BGR2HSV)[..., 1].mean()) for x in (a, b)]
    out = {'colour': colour, 'inliers': 0}
    sift = cv2.SIFT_create(1500)
    (ka, da), (kb, db) = sift.detectAndCompute(ga, None), sift.detectAndCompute(gb, None)
    if da is None or db is None or len(ka) < 8 or len(kb) < 8:
        return out
    good = [m for m, n in cv2.BFMatcher().knnMatch(db, da, k=2) if m.distance < 0.75 * n.distance]
    if len(good) < 8:
        return out
    src = np.float32([kb[m.queryIdx].pt for m in good])
    dst = np.float32([ka[m.trainIdx].pt for m in good])
    move, inliers = cv2.estimateAffinePartial2D(src, dst, ransacReprojThreshold=3, maxIters=5000)
    if move is None:
        return out
    h, w = ga.shape
    warped = cv2.warpAffine(gb, move, (w, h), flags=cv2.INTER_AREA)
    mask = cv2.warpAffine(np.full_like(gb, 255), move, (w, h)) > 250
    scale = float(np.hypot(move[0, 0], move[1, 0]))
    out.update(inliers=int(inliers.sum()), matches=len(good), scale=scale,
               angle=float(np.degrees(np.arctan2(move[1, 0], move[0, 0]))),
               coverA=float(mask.mean()), coverB=float(mask.sum() / (gb.size * scale * scale + 1e-6)))
    if mask.mean() < 0.1:
        return out
    fa, fb = (cv2.GaussianBlur(x, (0, 0), 2).astype(np.float32) for x in (ga, warped))
    out['alike'] = correlation(fa[mask], fb[mask])
    tiles = []
    for ys in np.array_split(np.arange(h), TILES):
        for xs in np.array_split(np.arange(w), TILES):
            box = np.s_[ys[0]:ys[-1] + 1, xs[0]:xs[-1] + 1]
            if mask[box].mean() > 0.98 and fa[box].std() > 8:
                tiles.append(correlation(fa[box], fb[box]))
    if tiles:
        out['tiles'] = [len(tiles), float(np.min(tiles)), float(np.percentile(tiles, 10)), float(np.median(tiles))]
    return out


def thumbnail(path):
    img = cv2.imread(str(path), cv2.IMREAD_COLOR)
    scale = min(1, THUMB / max(img.shape[:2]))
    img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    return base64.b64encode(cv2.imencode('.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, 78])[1].tobytes()).decode()


def main():
    todo = open_pairs()
    photos, pairs = {p['id']: p for p in todo['photos']}, todo['pairs']
    folder = Path(os.environ['RUNNER_TEMP']) / 'images'
    folder.mkdir(exist_ok=True)

    def fetch(photo):
        data = download(photo)
        if data:
            (folder / f"{photo['id']}.jpg").write_bytes(data)

    with ThreadPoolExecutor(16) as pool:
        list(pool.map(fetch, photos.values()))
    paths = [(folder / f'{a}.jpg', folder / f'{b}.jpg') for a, b in pairs]
    with ProcessPoolExecutor() as pool:
        results = list(pool.map(compare, paths, chunksize=8))
    seal('verified.enc', gzip.compress(json.dumps({'pairs': pairs, 'results': results}).encode()))

    def close(r):
        return r and r['inliers'] >= 12 and r.get('alike', 0) > 0.95 and r.get('tiles', [0, 0, 1])[2] > 0.8

    wanted = sorted({i for pair, r in zip(pairs, results) if close(r) for i in pair})
    for n in range(0, len(wanted), 1500):      # in parts, as GitHub refuses files over 100 MB
        thumbs = {i: thumbnail(folder / f'{i}.jpg') for i in wanted[n:n + 1500]}
        seal(f'thumbs-{n // 1500}.enc', gzip.compress(json.dumps(thumbs).encode()))
    print('Comparison saved, encrypted')


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print('Comparison failed:', type(e).__name__, 'at line', e.__traceback__.tb_next and e.__traceback__.tb_next.tb_lineno)
        sys.exit(1)
