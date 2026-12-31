#!/usr/bin/env python3
"""Compile Overture Maps extracts of Greater Hyderabad into the game's streaming map format.

  python fetch_map.py  RAW_DIR          # download the extracts first
  python build_map.py  RAW_DIR OUT_DIR

World space: metres, origin at Charminar, +x = east, +z = south, +y = up.
Every tile is TILE m square and is written as  t_<ix>_<iz>.js  (gzip + base64 inside
a script call, so the game also runs from file://).  Format documented in ../README.md
"""
import base64, collections, gzip, heapq, json, math, multiprocessing as mp, os, sys, time
import numpy as np, pyarrow.parquet as pq, shapely
from shapely import STRtree

RAW, OUT = sys.argv[1], sys.argv[2]
LON0, LAT0 = 78.47464, 17.36160          # centroid of the Charminar footprint
KX, KZ = 111320 * math.cos(math.radians(17.42)), 110662
BB = (78.18, 17.17, 78.72, 17.66)
TILE, CH, NC = 4096, 512, 8
CLS = dict(motorway=0, trunk=1, primary=2, secondary=3, tertiary=4, residential=5, unclassified=5,
           living_street=5, unknown=6, service=6, track=6, footway=7, path=7, pedestrian=7)
# half width [two-way, one-way]
HW = [(11, 7.5), (10, 7), (9, 6.5), (8, 6), (6, 5), (3.2, 3.0), (2.5, 2.4), (1.4, 1.4)]
HWL = 4.0
T0 = time.time()
def log(*a): print(f'[{time.time()-T0:6.1f}s]', *a, flush=True)
def xy(a):
    a = np.asarray(a, float); return np.column_stack([(a[:, 0]-LON0)*KX, (LAT0-a[:, 1])*KZ])
def rd(n, cols=None): return pq.read_table(f'{RAW}/{n}.parquet', columns=cols)
def geo(t): return shapely.transform(shapely.from_wkb(t['geometry'].to_numpy(zero_copy_only=False)), xy)
def nm(x):
    if not x or not x['primary']: return ''
    p = x['primary']
    if not p.isascii():
        for k, v in (x.get('common') or []):
            if k == 'en': return v
        if sum(c.isascii() for c in p) < len(p)*.6: return ''
    return p
def q(v): return int(round(v*10))/10

def write(path, name, raw):
    b = base64.b64encode(gzip.compress(raw, 9, mtime=0)).decode()
    with open(path, 'w') as f: f.write(f'DHMAP({json.dumps(name)},"{b}");\n')
    return len(b)

# ---------------------------------------------------------------- roads
def cut(P, S, a, b):
    """slice polyline P (cumulative length S) between lengths a..b"""
    i, j = np.searchsorted(S, a, 'right'), np.searchsorted(S, b, 'left')
    f = lambda s: [np.interp(s, S, P[:, 0]), np.interp(s, S, P[:, 1])]
    m = P[i:j]
    return np.vstack([[f(a)], m, [f(b)]]) if len(m) else np.array([f(a), f(b)])
def simp(P, tol):
    if len(P) < 3: return P
    return shapely.get_coordinates(shapely.simplify(shapely.linestrings(P), tol))

def roads():
    t = rd('segment'); G = geo(t)
    sub = t['subtype'].to_pylist(); cl = t['class'].to_pylist(); sc = t['subclass'].to_pylist()
    con = t['connectors'].to_pylist(); lev = t['level_rules'].to_pylist()
    acc = t['access_restrictions'].to_pylist(); names = [nm(x) for x in t['names'].to_pylist()]
    use, useM = collections.Counter(), collections.Counter()
    for i in range(len(t)):
        if sub[i] != 'road' or cl[i] not in CLS: continue
        for k in con[i]:
            use[k['connector_id']] += 1
            if CLS[cl[i]] <= 4: useM[k['connector_id']] += 1
    E, major, rail = [], [], []
    for i in range(len(t)):
        P = shapely.get_coordinates(G[i])
        if len(P) < 2: continue
        if sub[i] == 'rail': rail.append((cl[i] or '', P)); continue
        if sub[i] != 'road' or cl[i] not in CLS: continue
        c = CLS[cl[i]]; link = sc[i] == 'link'
        S = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(P, axis=0).T))]); L = S[-1]
        if L < 1: continue
        ow = 0
        for r in acc[i] or []:
            w = r['when'] or {}
            if r['access_type'] == 'denied' and w.get('heading') and not w.get('mode') and not w.get('during'):
                ow = 1 if w['heading'] == 'backward' else -1
        lv = [((r['between'] or [0, 1])[0]*L, (r['between'] or [0, 1])[1]*L, r['value']) for r in lev[i] or [] if (r['value'] or 0) > 0]
        lv = [r for r in lv if r[1]-r[0] > 26]
        cuts = {0., L}
        for k in con[i]:
            if use[k['connector_id']] > 1: cuts.add(k['at']*L)
        for r in lv: cuts |= {r[0], r[1]}
        cs = sorted(cuts); cc = [cs[0]]
        for s in cs[1:]:
            if s-cc[-1] > .6: cc.append(s)
        cc[-1] = L
        for a, b in zip(cc, cc[1:]):
            m = (a+b)/2; l = max([r[2] for r in lv if r[0] <= m <= r[1]] or [0])
            n = max(1, math.ceil((b-a)/400))
            for k in range(n):
                p = cut(P, S, a+(b-a)*k/n, a+(b-a)*(k+1)/n)
                if ow < 0: p = p[::-1]
                E.append([c, abs(ow), link, l, names[i], p])
        if c <= 4:
            ms = [0.]+[k['at']*L for k in con[i] if useM[k['connector_id']] > 1 and .6 < k['at']*L < L-.6]+[L]
            for a, b in zip(ms, ms[1:]):
                p = simp(cut(P, S, a, b), 2.5)
                major.append([c, abs(ow), link, names[i], p[::-1] if ow < 0 else p])
    log('edges', len(E), 'major', len(major))
    # bridge heights: distance along the bridge graph to the nearest at-grade node
    key = lambda p: (round(p[0]*10), round(p[1]*10))
    ground, br, adj = set(), [], collections.defaultdict(list)
    for e in E:
        a, b = key(e[5][0]), key(e[5][-1])
        if e[3] <= 0:
            if e[0] < 7: ground |= {a, b}
        else:
            br.append(e); d = float(np.hypot(*np.diff(e[5], axis=0).T).sum())
            adj[a].append((b, d)); adj[b].append((a, d))
    D = {n: 0. for n in adj if n in ground or len(adj[n]) == 1}
    h = [(0., n) for n in D]; heapq.heapify(h)
    while h:
        d, n = heapq.heappop(h)
        if d > D.get(n, 1e9): continue
        for m, w in adj[n]:
            if d+w < D.get(m, 1e9): D[m] = d+w; heapq.heappush(h, (d+w, m))
    lvl = collections.defaultdict(int)
    for e in br:
        for p in (e[5][0], e[5][-1]): lvl[key(p)] = max(lvl[key(p)], e[3])
    def hh(d, cap):
        u = min(1, d*.085/cap); return cap*u*u*(3-2*u)
    for e in br:
        P = shapely.get_coordinates(shapely.segmentize(shapely.linestrings(e[5]), 10))
        S = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(P, axis=0).T))]); L = S[-1]
        a, b = key(P[0]), key(P[-1]); ca, cb = 6.6*min(lvl[a], 3), 6.6*min(lvl[b], 3)
        da, db = D.get(a, 200), D.get(b, 200)
        e[5] = P; e.append([hh(min(da+s, db+L-s), ca+(cb-ca)*s/L) for s in S])
    for e in E:
        if len(e) == 6: e[5] = simp(e[5], .35); e.append(None)
    log('bridge edges', len(br), 'max h', max(max(e[6]) for e in br))
    return E, major, rail

# ---------------------------------------------------------------- buildings
def bchunk(a):
    w, floors, height, xs = a
    g = shapely.transform(shapely.from_wkb(w), xy); area = shapely.area(g)
    r = shapely.oriented_envelope(g); c = shapely.get_coordinates(r)
    n = shapely.get_num_coordinates(r); ok = (n == 5) & (area >= 18)
    out = np.zeros((len(g), 8))
    idx = np.concatenate([[0], np.cumsum(n)[:-1]])[ok]
    p0, p1, p2 = c[idx], c[idx+1], c[idx+2]
    w1 = np.hypot(*(p1-p0).T); w2 = np.hypot(*(p2-p1).T); ang = np.arctan2(*(p1-p0).T[::-1]) % math.pi
    k = np.sqrt(np.clip(area[ok]/np.maximum(w1*w2, 1), .35, 1)); m = (p0+p2)/2
    out[ok] = np.column_stack([m, w1*k, w2*k, ang, area[ok], floors[ok], height[ok]])
    return out[ok]

def buildings(pool):
    t = rd('building', ['geometry', 'num_floors', 'height'])
    w = t['geometry'].to_numpy(zero_copy_only=False)
    fl = np.nan_to_num(t['num_floors'].to_numpy(zero_copy_only=False).astype(float))
    ht = np.nan_to_num(t['height'].to_numpy(zero_copy_only=False).astype(float))
    n = 40000
    R = pool.map(bchunk, [(w[i:i+n], fl[i:i+n], ht[i:i+n], 0) for i in range(0, len(w), n)], 1)
    B = np.vstack(R); log('buildings', len(w), '->', len(B)); return B

def ll(lon, lat): return ((lon-LON0)*KX, (LAT0-lat)*KZ)
def estimate_heights(B):
    """Only ~0.1% of footprints carry a real height; the rest are plausible estimates from size + district."""
    rng = np.random.default_rng(7); u = rng.random(len(B)); A = B[:, 5]
    d = lambda p: np.hypot(B[:, 0]-p[0], B[:, 1]-p[1])
    f = np.where(A < 50, 1+(u > .7), np.where(A < 110, 1+np.floor(u*2.7), np.where(A < 220, 2+np.floor(u*3),
        np.where(A < 600, 3+np.floor(u*3.4), np.where(A < 1600, 3+np.floor(u*4), 2+np.floor(u*3))))))
    it = (d(ll(78.3805, 17.4475)) < 2600) | (d(ll(78.345, 17.418)) < 2800) | (d(ll(78.362, 17.44)) < 2000)
    f = np.where(it & (A > 350), 6+np.floor(u*u*24), f)
    old = d((0, 0)) < 2300; f = np.where(old, np.minimum(f, 1+np.floor(u*3.2)), f)
    f = np.where(B[:, 6] > 0, np.clip(B[:, 6], 1, 60), f)
    return np.clip(np.where(B[:, 7] > 0, B[:, 7], f*3.2+.4), 3, 200)

G_ = {}
def cull(a):
    """returns per building: scale (1 = keep, .8/.62 = shrunk clear of a road, 0 = drop) and shopfront flag"""
    lo, hi = a; B, tree, ecl, hw = G_['B'][lo:hi], G_['tree'], G_['ecl'], G_['hw']
    c, s = np.cos(B[:, 4]), np.sin(B[:, 4]); scale = np.ones(len(B)); shop = np.zeros(len(B), bool)
    def rect(ix, k):
        X, Y = B[ix, 2]/2*k, B[ix, 3]/2*k; C, S_ = c[ix], s[ix]
        return shapely.polygons(np.stack([np.column_stack([B[ix, 0]+i*X*C-j*Y*S_, B[ix, 1]+i*X*S_+j*Y*C]) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1), (-1, -1))], 1))
    todo = np.arange(len(B))
    for k, nxt in ((1, .8), (.8, .62), (.62, 0)):
        r = rect(todo, k); i, j = tree.query(r, 'dwithin', 22. if k == 1 else 11.)
        dist = shapely.distance(r[i], tree.geometries[j]); e, w = ecl[j], hw[j]
        if k == 1: shop[i[(e >= 1) & (e <= 4) & (dist < w+11)]] = 1
        bad = np.unique(i[(dist < np.where(e <= 4, w-.3, w-.9)) & (e < 7)])
        todo = todo[bad]; scale[todo] = nxt
        if not len(todo): break
    return scale, shop

def main():
    os.makedirs(OUT, exist_ok=True)
    pool = mp.Pool(4)
    B = buildings(pool); pool.close()
    H = estimate_heights(B)
    E, major, rail = roads()
    lm = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'landmarks.json')))
    lines = shapely.linestrings(np.concatenate([e[5] for e in E]), indices=np.repeat(np.arange(len(E)), [len(e[5]) for e in E]))
    G_.update(B=B, tree=STRtree(lines), ecl=np.array([e[0] for e in E]),
              hw=np.array([HWL if e[2] else HW[e[0]][e[1]] for e in E], float))
    n = 45000
    with mp.Pool(4) as p2: R = p2.map(cull, [(i, min(i+n, len(B))) for i in range(0, len(B), n)], 1)
    scale = np.concatenate([r[0] for r in R]); drop = scale == 0; B[:, 2:4] *= np.maximum(scale, .1)[:, None]; shop = np.concatenate([r[1] for r in R])
    for l in lm:                                     # hand-modelled landmarks replace the raw footprints
        x, z = ll(l['lon'], l['lat']); drop |= np.hypot(B[:, 0]-x, B[:, 1]-z) < l.get('clear', 0)
    log('shrunk', ((scale < 1) & (scale > 0)).sum(), 'dropped', drop.sum(), 'shopfronts', (shop & ~drop).sum())
    B, H, shop = B[~drop], H[~drop], shop[~drop]

    # ---- tiles
    x0, z0 = ll(BB[0], BB[3]); x1, z1 = ll(BB[2], BB[1])
    T = collections.defaultdict(lambda: ([], []))
    inb = (B[:, 0] > x0) & (B[:, 0] < x1) & (B[:, 1] > z0) & (B[:, 1] < z1)
    B, H, shop = B[inb], H[inb], shop[inb]
    tx, tz = np.floor(B[:, 0]/TILE).astype(int), np.floor(B[:, 1]/TILE).astype(int)
    for k in np.unique(np.column_stack([tx, tz]), axis=0):
        T[tuple(int(v) for v in k)][0].append(np.nonzero((tx == k[0]) & (tz == k[1]))[0])
    ne = 0
    for e in E:
        m = e[5][len(e[5])//2]
        if x0 < m[0] < x1 and z0 < m[1] < z1:
            T[(math.floor(m[0]/TILE), math.floor(m[1]/TILE))][1].append((m, e)); ne += 1
    tot, mx = 0, 0; index = []
    for (ix, iz), (bi, el) in sorted(T.items()):
        ox, oz = ix*TILE, iz*TILE; cx, cz = ox+TILE/2, oz+TILE/2
        bi = bi[0] if bi else np.zeros(0, int); b = B[bi]
        ch = (np.floor((b[:, 0]-ox)/CH)+NC*np.floor((b[:, 1]-oz)/CH)).astype(int)
        o = np.argsort(ch, kind='stable'); b, bi, ch = b[o], bi[o], ch[o]
        bc = np.bincount(ch, minlength=64)
        el.sort(key=lambda m: int((m[0][0]-ox)//CH)+NC*int((m[0][1]-oz)//CH))
        ec = np.bincount([int((m[0]-ox)//CH)+NC*int((m[1]-oz)//CH) for m, _ in el], minlength=64) if el else np.zeros(64, int)
        nt = {'': 0}; fl, nv, ni, X, Y, HH = [], [], [], [], [], []
        for _, e in el:
            P = e[5]
            if len(P) > 255: P = P[np.linspace(0, len(P)-1, 255).astype(int)]
            fl.append(e[0] | (8 if e[1] else 0) | (16 if e[2] else 0) | (32 if e[6] else 0))
            nv.append(len(P)); ni.append(nt.setdefault(e[4], len(nt)))
            qx = np.round(P[:, 0]*10).astype(int)-int(cx*10); qz = np.round(P[:, 1]*10).astype(int)-int(cz*10)
            X.append(np.diff(qx, prepend=0)); Y.append(np.diff(qz, prepend=0))
            if e[6]: HH += [min(255, round(v*10)) for v in e[6][:len(P)]]
        cat = lambda a, t: (np.concatenate(a) if a else np.zeros(0)).astype(t).tobytes()
        u16 = lambda a: np.asarray(a).astype('<u2').tobytes()
        nb = '\n'.join(nt).encode(); nE, nV = len(el), int(sum(nv))
        ang = np.round(b[:, 4]/math.pi*255).astype(int)
        body = [np.array([nE, nV, len(HH), len(b), len(nb)], '<u4').tobytes(), ec.astype('<u4').tobytes(), bc.astype('<u4').tobytes(),
                u16(ni), cat(X, '<i2'), cat(Y, '<i2'),
                u16(np.round((b[:, 0]-ox)*10)), u16(np.round((b[:, 1]-oz)*10)),
                u16(np.clip(np.round(b[:, 2]*10), 10, 65535)), u16(np.clip(np.round(b[:, 3]*10), 10, 65535)),
                bytes(fl), bytes(nv), bytes(HH), ang.astype('u1').tobytes(),
                np.clip(np.round(H[bi]), 1, 255).astype('u1').tobytes(), shop[bi].astype('u1').tobytes(), nb]
        s = write(f'{OUT}/t_{ix}_{iz}.js', f't_{ix}_{iz}', b''.join(body)); tot += s; mx = max(mx, s); index.append([ix, iz])
    log(f'{len(index)} tiles, {tot/1e6:.1f} MB, largest {mx/1e6:.2f} MB, {len(B)} buildings, {ne} edges')

    # ---- overview: whole-city data that is always in memory
    rnd = lambda P: [int(v) for v in np.round(np.diff(np.round(P*2), axis=0, prepend=[[0, 0]])).ravel()]   # 0.5 m deltas
    names = {'': 0}
    M = [[c | (8 if o else 0) | (16 if l else 0), names.setdefault(n, len(names)), rnd(p)] for c, o, l, n, p in major]
    def polys(layer, keep, amin, tol):
        t = rd(layer); g = geo(t); o = []
        for c, x, n in zip(t['class'].to_pylist(), g, t['names'].to_pylist()):
            if c not in keep or x.geom_type not in ('Polygon', 'MultiPolygon'): continue
            for p in shapely.get_parts(x):
                if p.area < amin: continue
                p = p.simplify(tol)
                if p.geom_type != 'Polygon' or p.is_empty: continue
                holes = [rnd(shapely.get_coordinates(r)[:-1]) for r in p.interiors if shapely.Polygon(r).area > 300]
                o.append([keep[c], nm(n), rnd(shapely.get_coordinates(p.exterior)[:-1]), holes])
        return o
    water = polys('water', dict.fromkeys(['water', 'pond', 'lake', 'reservoir', 'river', 'basin', 'wastewater'], 0), 500, 2)
    green = polys('land_use', dict(park=0, garden=0, national_park=1, nature_reserve=1, zoo=1, grass=0, golf_course=0, pitch=2, forest=1,
                  recreation_ground=2, orchard=1, farmland=3, meadow=3, playground=2, cemetery=4, grave_yard=4, military=5, theme_park=0, stadium=2), 900, 2)
    t = rd('water'); rivers = [[nm(n), rnd(simp(shapely.get_coordinates(x), 4))] for c, x, n in zip(t['class'].to_pylist(), geo(t), t['names'].to_pylist())
                               if c == 'river' and x.geom_type == 'LineString']
    t = rd('infrastructure'); gi = geo(t); run, st = [], {}
    for c, x, n in zip(t['class'].to_pylist(), gi, t['names'].to_pylist()):
        if c in ('runway', 'taxiway') and x.geom_type == 'LineString': run.append([0 if c == 'runway' else 1, rnd(simp(shapely.get_coordinates(x), 2))])
        if c == 'subway_station' and nm(n) and 'u/c' not in nm(n): st.setdefault(nm(n), [round(x.centroid.x), round(x.centroid.y)])
    def merge(f):
        g = shapely.line_merge(shapely.multilinestrings([shapely.linestrings(np.round(p, 1)) for c, p in rail if f(c)]))
        return [rnd(simp(shapely.get_coordinates(p), .8)) for p in shapely.get_parts(g) if p.length > 60]
    t = rd('division'); areas = [[nm(n), round(g.x), round(g.y), 1 if s in ('locality', 'macrohood') else 0]
        for n, g, s in zip(t['names'].to_pylist(), geo(t), t['subtype'].to_pylist()) if s in ('neighborhood', 'locality', 'macrohood') and nm(n) and g.geom_type == 'Point']
    t = rd('place', ['names', 'geometry', 'basic_category', 'confidence']); poi = {'hospital': [], 'police': [], 'fuel': []}
    for n, g, c, cf in zip(t['names'].to_pylist(), geo(t), t['basic_category'].to_pylist(), t['confidence'].to_pylist()):
        p = nm(n); k = 'police' if 'police station' in p.lower() else 'hospital' if c == 'hospital' and 'hospital' in p.lower() else 'fuel' if c == 'gas_station' else None
        if k and (cf or 0) > (.6 if k == 'police' else .9): 
            if all(math.hypot(g.x-a[1], g.y-a[2]) > (700 if k != 'fuel' else 250) for a in poi[k]): poi[k].append([p[:60], round(g.x), round(g.y)])
    for l in lm: l['x'], l['z'] = (round(v, 1) for v in ll(l['lon'], l['lat']))
    ov = dict(tile=TILE, chunk=CH, tiles=index, bounds=[round(v) for v in (x0, z0, x1, z1)], names=list(names), roads=M, water=water, green=green, rivers=rivers,
              runway=run, metro=merge(lambda c: c == 'subway'), rail=merge(lambda c: c == 'standard_gauge'), stations=[[k, *v] for k, v in st.items()],
              areas=areas, poi=poi, landmarks=lm, geo=[LON0, LAT0, KX, KZ])
    raw = json.dumps(ov, separators=(',', ':'), ensure_ascii=False).encode()
    log('overview', len(raw)//1024, 'KB raw ->', write(f'{OUT}/overview.js', 'overview', raw)//1024, 'KB', {k: len(v) for k, v in ov.items() if hasattr(v, '__len__')}, {k: len(v) for k, v in poi.items()})
if __name__ == '__main__': main()
