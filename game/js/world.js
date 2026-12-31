/* World: decodes the compiled Hyderabad map, streams 512 m chunks around the player, answers spatial queries */
const CELL = 32, HW2 = [11, 10, 9, 8, 6, 3.2, 2.5, 1.4], HW1 = [7.5, 7, 6.5, 6, 5, 3, 2.4, 1.4], CLASS_SPEED = [27, 20, 16, 14, 12, 7.5, 6, 0];
const ck = (x, z) => (Math.floor(x / CELL) + 32768) * 65536 + Math.floor(z / CELL) + 32768, nk = (x, z) => (Math.round(x * 10) + 4e6) * 1e7 + Math.round(z * 10) + 4e6;
const WALLS = [0xece6d8, 0xe2d6bd, 0xd9c19a, 0xd2a98a, 0xc3cdc4, 0xb4c3cb, 0xf1eee6, 0xcfc9bd, 0xb98d72, 0xe6ddd0, 0xdcd0a6, 0xaeaaa2, 0xcfaaa0, 0xc4c9b0, 0xe9e2d6, 0xd8d4ca].map(rgb);
const GLASS = [0x9fc3d6, 0x88aabf, 0xb4c7cc, 0x7f9db5, 0xa5b8a9].map(rgb);

const World = {
  ov: null, scene: null, tiles: new Map(), chunks: new Map(), bcell: new Map(), ecell: new Map(), dcell: new Map(), nodes: new Map(), solids: [], hills: [], queue: [], mats: {},
  async init(scene, progress) {
    this.scene = scene; const buf = await loadMap('overview'); progress(.35);
    const o = this.ov = JSON.parse(new TextDecoder().decode(buf)); this.have = new Set(o.tiles.map(t => t.join()));
    const un = a => { const r = new Float32Array(a.length); let x = 0, z = 0; for (let i = 0; i < a.length; i += 2) { r[i] = (x += a[i]) / 2; r[i + 1] = (z += a[i + 1]) / 2; } return r; };
    o.roads = o.roads.map(([f, n, p]) => ({ c: f & 7, ow: !!(f & 8), link: !!(f & 16), name: o.names[n], p: un(p) }));
    for (const k of ['water', 'green']) o[k] = o[k].map(([kind, name, p, h]) => { p = un(p); let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (let i = 0; i < p.length; i += 2) { a = Math.min(a, p[i]); c = Math.max(c, p[i]); b = Math.min(b, p[i + 1]); d = Math.max(d, p[i + 1]); } return { kind, name, p, holes: h.map(un), box: [a, b, c, d] }; });
    o.rivers = o.rivers.map(([n, p]) => ({ name: n, p: un(p) })); o.runway = o.runway.map(([k, p]) => ({ k, p: un(p) })); o.metro = o.metro.map(un); o.rail = o.rail.map(un);
    { const s = new Set(); o.areas = o.areas.filter(a => { a[0] = a[0].replace(/^Ward \d+ /, ''); const k = a[0].toLowerCase() + Math.round(a[1] / 3000) + ',' + Math.round(a[2] / 3000); return !s.has(k) && s.add(k); }); } this.buildMajorGraph(); this.makeMaterials(); progress(.5); this.buildFlat(); progress(.65); this.buildMetro(); Landmarks.build(this); progress(.8);
  },
  geo(lon, lat) { const g = this.ov.geo; return [(lon - g[0]) * g[2], (g[1] - lat) * g[3]]; },

  /* ---------- whole-city road graph (motorway..tertiary) for GPS ---------- */
  buildMajorGraph() {
    const N = this.mn = new Map(), G = this.mg = new Map(), get = (x, z) => { const k = Math.round(x * 2) * 1e6 + Math.round(z * 2); let n = N.get(k); if (!n) N.set(k, n = { x, z, e: [] }); return n; };
    for (const r of this.ov.roads) {
      const p = r.p, L = p.length, a = get(p[0], p[1]), b = get(p[L - 2], p[L - 1]); let d = 0; for (let i = 2; i < L; i += 2) d += dist2(p[i], p[i + 1], p[i - 2], p[i - 1]); r.len = d;
      const w = d / CLASS_SPEED[r.c]; a.e.push([b, w, r, 1]); b.e.push([a, w, r, -1]);
    }
    for (const n of N.values()) if (n.e.length) { const k = (Math.floor(n.x / 400)) * 1e4 + Math.floor(n.z / 400); (G.get(k) || G.set(k, []).get(k)).push(n); }
  },
  nearMajor(x, z) {
    let best = null, bd = 1e9; const cx = Math.floor(x / 400), cz = Math.floor(z / 400);
    for (let r = 0; r < 14; r++) { for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) if (Math.max(Math.abs(i), Math.abs(j)) === r) for (const n of this.mg.get((cx + i) * 1e4 + cz + j) || []) { const d = dist2(n.x, n.z, x, z); if (d < bd) { bd = d; best = n; } } if (best && bd < r * 400) break; }
    return best;
  },
  route(x, z, tx, tz, free) { // free = ignore one-way rules (street races)
    const S = this.nearMajor(x, z), T = this.nearMajor(tx, tz); if (!S || !T) return [[x, z], [tx, tz]];
    const g = new Map([[S, 0]]), from = new Map(), h = new Heap(), done = new Set(); h.push(0, S); let it = 0, best = S, bd = 1e9;
    while (h.size && it++ < 60000) {
      const n = h.pop()[1]; if (done.has(n)) continue; done.add(n); const dn = dist2(n.x, n.z, T.x, T.z); if (dn < bd) { bd = dn; best = n; } if (n === T) break; const gn = g.get(n);
      for (const [m, w, r, d] of n.e) { if (d < 0 && r.ow && !free) continue; const c = gn + w; if (c < (g.get(m) ?? 1e9)) { g.set(m, c); from.set(m, [n, r, d]); h.push(c + dist2(m.x, m.z, T.x, T.z) / 27, m); } }
    }
    const out = [[tx, tz]]; let n = best; while (n !== S) { const [f, r, d] = from.get(n), p = r.p; if (d > 0) for (let i = p.length - 2; i >= 0; i -= 2) out.push([p[i], p[i + 1]]); else for (let i = 0; i < p.length; i += 2) out.push([p[i], p[i + 1]]); n = f; }
    out.push([x, z]); return out.reverse();
  },
  snap(lon, lat) { const [x, z] = this.geo(lon, lat); return this.snapXZ(x, z); },
  snapXZ(x, z) { const n = this.nearMajor(x, z), e = n.e[0]; let ry = 0; if (e) { const p = e[2].p, k = e[3] > 0 ? 2 : p.length - 4, o = e[3] > 0 ? 0 : p.length - 2; ry = Math.atan2(p[k] - p[o], p[k + 1] - p[o + 1]); } return { x: n.x, z: n.z, ry }; },

  /* ---------- materials ---------- */
  makeMaterials() {
    const M = this.mats; U.noise.value = Tex.noise();
    const std = (o, kind) => weather(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .85, metalness: 0, ...o }), kind), em = d => { const c = canvasTex(TEX / 2, TEX / 2, (g, w, h) => d({ A: g, r(x, y, a, b, col) { if (col) { g.fillStyle = col; g.fillRect(x, y, a, b); } } }, w, h)); return c; };
    const pbr = (t, o, kind) => std({ ...t, metalnessMap: t.roughnessMap, roughness: 1, metalness: 1, emissive: 0xffffff, emissiveIntensity: 0, ...o }, kind);
    M.walls = [0, 1, 2, 3].map(s => pbr(Tex.surf(TEX, TEX, Facade.paint(s)), { emissiveMap: em(Facade.paint(s, 1)) }, 'wall'));
    M.glass = pbr(Tex.surf(TEX, TEX, Facade.glass(), 1.6, Facade.glassTilt), { emissiveMap: em(Facade.glass(1)) }, 'glass');
    M.wire = new THREE.LineBasicMaterial({ color: 0x15161a });
    const SG = [['IRANI CHAI', '#7a1626', '#ffe9b8'], ['బిర్యానీ హౌస్', '#0c5a3c', '#ffd84a'], ['KIRANA & GENERAL', '#d9a514', '#5a1010'], ['MEDICALS', '#f4f4ef', '#0c8a4b'], ['TIFFINS', '#c23a14', '#fff'], ['LAC BANGLES', '#a3165c', '#ffe08a'], ['MOBILE REPAIR', '#123f8c', '#fff'], ['PEARLS & SAREES', '#3b1f5e', '#ffd9ef']];
    const shop = night => (P, w, h) => { const g = P.A, c = w / 4, d = h / 2, k = c / 256; if (!night) P.r(0, 0, w, h, '#8b8378', 150, 210, 0, 0); SG.forEach(([t, bg, fg], i) => { const x = i % 4 * c, y = (i / 4 | 0) * d, r = rng(i + 3); g.save(); g.fillStyle = night ? '#000' : '#8d867b'; g.fillRect(x, y, c, d);
      if (night) g.globalAlpha = .6; P.r(x + 4 * k, y + 6 * k, c - 8 * k, d * .27, bg, 190, 70, 0, 0); if (!night) { const q = g.createLinearGradient(0, y, 0, y + d * .3); q.addColorStop(0, 'rgba(255,255,255,.18)'); q.addColorStop(1, 'rgba(0,0,0,.22)'); g.fillStyle = q; g.fillRect(x + 4 * k, y + 6 * k, c - 8 * k, d * .27); g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 3 * k; g.strokeRect(x + 5 * k, y + 7 * k, c - 10 * k, d * .27 - 2 * k); } g.globalAlpha = 1;
      g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle'; let s = 40 * k; do { g.font = `700 ${s--}px "Ramabhadra","Noto Sans Telugu",sans-serif`; } while (g.measureText(t).width > c - 28 * k && s > 10); g.fillText(t, x + c / 2, y + d * .165);
      const X = x + 10 * k, Y = y + d * .34, W = c - 20 * k, H = d * .66; if (i % 3 === 2) { P.r(X, Y, W, H, night ? '#000' : '#66757f', 110, 120, 0, 90); if (!night) for (let q = 0; q < 22; q++) { P.r(X, Y + q * H / 22, W, 2 * k, 'rgba(0,0,0,.35)', 60); P.r(X, Y + q * H / 22 + 2 * k, W, 2 * k, 'rgba(255,255,255,.14)', 140); } }
      else { const q = g.createLinearGradient(0, Y, 0, Y + H); q.addColorStop(0, night ? '#ffdca0' : '#2a211b'); q.addColorStop(.5, night ? '#b8803e' : '#4a392c'); q.addColorStop(1, night ? '#5a3a1a' : '#2c231c'); P.r(X, Y, W, H, '#000', 40, 150, 0, 0); g.fillStyle = q; g.fillRect(X, Y, W, H);
        for (let row = 0; row < 5; row++) { const yy = Y + H * (.17 + row * .145); let xx = X + 6 * k; while (xx < X + W * .72) { const ww = (5 + r() * 12) * k, hh = H * (.06 + r() * .05); g.fillStyle = `hsl(${[8, 28, 45, 110, 205, 340][r() * 6 | 0]},${30 + r() * 40}%,${night ? 38 + r() * 25 : 24 + r() * 26}%)`; g.fillRect(xx, yy - hh, ww - k, hh); g.fillStyle = 'rgba(255,255,255,.2)'; g.fillRect(xx, yy - hh, 1.5 * k, hh); xx += ww; } g.fillStyle = 'rgba(16,10,6,.9)'; g.fillRect(X, yy, W * .74, 3 * k); }
        g.fillStyle = 'rgba(12,8,6,.55)'; g.fillRect(X + W * .76, Y + H * .1, W * .2, H * .74); P.r(X, Y + H * .8, W, H * .2, night ? '#5c4326' : '#6e5a44', 130, 120, 0, 0); g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(X, Y + H * .8, W, 3 * k); if (!night) { const z = g.createLinearGradient(0, Y, 0, Y + H * .4); z.addColorStop(0, 'rgba(0,0,0,.6)'); z.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = z; g.fillRect(X, Y, W, H * .4); } }
      g.restore(); }); };
    M.shop = pbr(Tex.surf(TEX * 2, TEX, shop(0)), { emissiveMap: canvasTex(TEX, TEX / 2, (g, w, h) => shop(1)({ A: g, r(x, y, a, b, col) { if (col) { g.fillStyle = col; g.fillRect(x, y, a, b); } } }, w, h)), vertexColors: true }, 'glass'); M.plain = std({ roughness: .9 }, 'plain');
    const T = (d, w = 512, h = 512) => canvasTex(w, h, d), flat = (map, o = {}) => new THREE.MeshStandardMaterial({ map, depthWrite: false, vertexColors: true, roughness: .95, metalness: 0, ...o });
    const road = Tex.surf(TEX, TEX, (P, w, h) => { const c = w / 4, r = rng(3), q = c / 128, g = P.A; ['#6d6961', '#56575a', '#525357', '#a39c90'].forEach((k, i) => P.r(i * c, 0, c, h, k, 128, 212, 0, 0));
      P.H.globalAlpha = .35; for (let i = 0; i < 60000; i++) { const x = r() * w * .75, y = r() * h, v = r(); g.fillStyle = v < .5 ? 'rgba(10,10,12,.16)' : 'rgba(215,210,200,.09)'; g.fillRect(x, y, 2, 2); P.H.fillStyle = v < .5 ? '#404040' : '#d0d0d0'; P.H.fillRect(x, y, 2, 2); } P.H.globalAlpha = 1;
      for (const [i, a] of [[1, .25], [1, .42], [1, .58], [1, .75], [2, .14], [2, .28], [2, .43], [2, .57], [2, .72], [2, .86]]) { const X = (i + a) * c, z = g.createLinearGradient(X - 9 * q, 0, X + 9 * q, 0); z.addColorStop(0, 'rgba(20,20,22,0)'); z.addColorStop(.5, 'rgba(20,20,22,.2)'); z.addColorStop(1, 'rgba(20,20,22,0)'); g.fillStyle = z; g.fillRect(X - 9 * q, 0, 18 * q, h); }
      for (let i = 0; i < 9; i++) { const x = r() * w * .7, y = r() * h, a = (16 + r() * 26) * q, b = (20 + r() * 70) * q; P.r(x, y, a, b, 'rgba(28,28,31,.42)', 140, 180, 0, 0); }
      for (let i = 0; i < 11; i++) { let x = r() * w * .73, y = r() * h, a = r() * 6; for (const [G, s] of [[g, 'rgba(14,14,16,.38)'], [P.H, '#505050']]) { G.strokeStyle = s; G.lineWidth = .7 * q; G.beginPath(); G.moveTo(x, y); const z = rng(i + 50); let X = x, Y = y, A = a; for (let k = 0; k < 14; k++) { A += (z() - .5) * 1.1; X += Math.cos(A) * 7 * q; Y += Math.sin(A) * 7 * q; G.lineTo(X, Y); } G.stroke(); } }
      const L = (x, y, a, b, col) => P.r(x, y, a, b, col, 142, 150, 0, 0), W = '#d8d4c6'; L(c + 8 * q, 0, 2.5 * q, h, W); L(2 * c - 10.5 * q, 0, 2.5 * q, h, W); L(2 * c + 8 * q, 0, 2.5 * q, h, W); L(3 * c - 10.5 * q, 0, 2.5 * q, h, '#c99a35'); L(1.5 * c - 1.6 * q, 0, 3.2 * q, h * .5, W); for (const f of [.36, .64]) L((2 + f) * c - 1.2 * q, 0, 2.4 * q, h * .34, W); }, 1.1);
    const rd = { ...road, normalScale: new THREE.Vector2(.7, .7), roughness: 1 }; M.road = std({ ...rd, depthWrite: false }, 'road'); M.deck = std(rd, 'road');
    M.kerb = [235, 230, 220];
    const gd = Tex.surf(TEX, TEX, (P, w, h) => { const r = rng(8), g = P.A; P.r(0, 0, w, h, '#a08e72', 128, 235, 0, 0); for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(${r() < .5 ? '84,66,44' : '205,190,160'},${.04 + r() * .1})`; const s = 2 + r() * 16; g.beginPath(); g.arc(r() * w, r() * h, s, 0, 7); g.fill(); } P.H.globalAlpha = .12; for (let i = 0; i < 50000; i++) { P.H.fillStyle = r() < .5 ? '#000' : '#fff'; P.H.fillRect(r() * w, r() * h, 1 + r() * 3, 1 + r() * 3); } P.H.globalAlpha = 1; for (let i = 0; i < 2600; i++) { const x = r() * w, y = r() * h, s = .6 + r() * r() * 2.6, v = 95 + r() * 90 | 0; g.fillStyle = `rgb(${v},${v * .92 | 0},${v * .8 | 0})`; g.beginPath(); g.arc(x, y, s, 0, 7); g.fill(); P.H.fillStyle = '#e8e8e8'; P.H.beginPath(); P.H.arc(x, y, s, 0, 7); P.H.fill(); } }, 1.2);
    M.ground = std({ ...gd, roughness: 1, vertexColors: false, depthWrite: false }, 'ground');
    M.green = std({ map: T((g, w, h) => { const r = rng(4); g.fillStyle = '#c4c9a6'; g.fillRect(0, 0, w, h); for (let i = 0; i < 26000; i++) { const x = r() * w, y = r() * h, a = r() * 6, l = 3 + r() * 9; g.strokeStyle = r() < .5 ? 'rgba(30,48,14,.3)' : 'rgba(255,250,190,.26)'; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke(); } }), roughness: 1, depthWrite: false }, 'ground');
    const nrm = T((g, w, h) => { const im = g.createImageData(w, h), H = (x, y) => { let s = 0; for (const [a, b, c] of [[2, 1, 1], [-1, 3, .8], [5, -2, .5], [3, 7, .35], [-9, 4, .22]]) s += Math.sin((x * a + y * b) / w * TAU + c * 9) * c; return s; };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const k = (y * w + x) * 4, a = H(x, y); im.data[k] = 128 + (a - H(x + 1, y)) * 500; im.data[k + 1] = 128 + (a - H(x, y + 1)) * 500; im.data[k + 2] = 255; im.data[k + 3] = 255; } g.putImageData(im, 0, 0); }, 128, 128); nrm.colorSpace = THREE.NoColorSpace;
    M.water = new THREE.MeshStandardMaterial({ color: 0x1d3a35, normalMap: nrm, normalScale: new THREE.Vector2(.055, .055), roughness: .12, metalness: .25, depthWrite: false }); M.water.customProgramCacheKey = () => 'dhwater'; M.water.onBeforeCompile = s => { s.uniforms.uNoise = U.noise; s.uniforms.uTime = U.time; s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;').replace('#include <project_vertex>', '#include <project_vertex>\nvWp=(modelMatrix*vec4(transformed,1.)).xyz;'); s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;uniform sampler2D uNoise;uniform float uTime;').replace('#include <normal_fragment_maps>', `{vec2 p=vWp.xz;vec2 a=texture2D(uNoise,p*.045+uTime*vec2(.006,.004)).ab-.5,b=texture2D(uNoise,p*.017-uTime*vec2(.003,.005)).ga-.5,c=texture2D(uNoise,p.yx*.19+uTime*.015).rg-.5;float f=1./(1.+length(vViewPosition)*.004);vec2 q=(a*.10+b*.07+c*.09)*f;normal=normalize((viewMatrix*vec4(q.x,1.,q.y,0.)).xyz);}`); };
    M.rail = flat(T((g, w, h) => { g.fillStyle = '#7d7366'; g.fillRect(0, 0, w, h); g.fillStyle = '#4b4038'; for (let i = 0; i < 6; i++) g.fillRect(w * .15, i * h / 6, w * .7, h / 14); g.fillStyle = '#b8b2aa'; g.fillRect(w * .28, 0, w * .04, h); g.fillRect(w * .68, 0, w * .04, h); }, 64, 128));
    M.tree = Leaves.material(Leaves.atlas()); M.lamp = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .55, metalness: .4 }); M.bulb = new THREE.MeshBasicMaterial({ color: 0xffd9a0 });
    M.pool = new THREE.MeshBasicMaterial({ map: canvasTex(64, 64, (g) => { const q = g.createRadialGradient(32, 32, 0, 32, 32, 32); q.addColorStop(0, 'rgba(255,200,120,.75)'); q.addColorStop(1, 'rgba(255,170,80,0)'); g.fillStyle = q; g.fillRect(0, 0, 64, 64); }, false), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 });
    // shared prop geometry
    const m = new Model(), n = isTouch ? 22 : 34; this.geos = { tree: Leaves.tree('leaf', n, 3), neem: Leaves.tree('neem', n + 6, 8), gul: Leaves.tree('gul', n, 5), palm: Leaves.palm(), tuft: Leaves.tuft() };
    m.cyl(.07, .11, 7.4, 0x8d9499, 0, 3.7, 0, 0, 0, 0, 0, 6); m.box(.1, .1, 2.2, 0x8d9499, 0, 7.3, 1); this.geos.lamp = m.build(); this.geos.bulb = new THREE.BoxGeometry(.28, .1, .7).translate(0, 7.22, 1.9); this.geos.pool = new THREE.PlaneGeometry(15, 15).rotateX(-Math.PI / 2).translate(0, .06, 2);
  },
  night(n) { const M = this.mats; for (const m of M.walls) m.emissiveIntensity = n * 1.25; M.glass.emissiveIntensity = n * .9; M.shop.emissiveIntensity = n * 1.7; M.pool.opacity = n * .5; M.bulb.color.setRGB(.55 + n * 7, .55 + n * 4.6, .55 + n * 2); },

  /* ---------- city-wide flat layers: ground, parks, lakes, rail, runways ---------- */
  buildFlat() {
    const M = this.mats, sc = this.scene, add = (g, m, o) => { const e = new THREE.Mesh(g, m); e.renderOrder = o; e.receiveShadow = true; e.frustumCulled = false; e.matrixAutoUpdate = false; sc.add(e); return e; };
    const gp = new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2), uv = gp.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 300, uv.getY(i) * 300); this.ground = add(gp, M.ground, -20); this.ground.matrixAutoUpdate = true; { const d = add(new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2).translate(0, -.025, 0), new THREE.MeshBasicMaterial({ colorWrite: false, fog: false }), -7); d.receiveShadow = false; d.matrixAutoUpdate = true; this.ground.add(d); }
    const tri = (list, col, s, m, o) => {
      const b = new Batch(); for (const w of list) { const v = p => { const a = []; for (let i = 0; i < p.length; i += 2) a.push(new THREE.Vector2(p[i], p[i + 1])); return a; }; const C = v(w.p), H = w.holes.map(v); let f; if (THREE.ShapeUtils.isClockWise(C)) C.reverse(); H.forEach(h => { if (!THREE.ShapeUtils.isClockWise(h)) h.reverse(); }); try { f = THREE.ShapeUtils.triangulateShape(C, H); } catch { continue; }
        const base = b.p.length / 3, c = col(w); for (const q of [C, ...H].flat()) b.v(q.x, 0, q.y, 0, 1, 0, c, q.x / s, q.y / s); for (const [x, y, z] of f) b.i.push(base + x, base + z, base + y); } return add(b.geo(), m, o); };
    const GC = [[122, 158, 78], [92, 126, 58], [150, 168, 92], [164, 158, 90], [140, 150, 104], [150, 152, 104]];
    tri([...this.ov.green].sort((a, b) => (b.box[2] - b.box[0]) - (a.box[2] - a.box[0])), w => GC[w.kind] || GC[0], 7, M.green, -18); this.waterMesh = tri(this.ov.water, () => [255, 255, 255], 9, M.water, -16);
    const rb = new Batch(); for (const r of this.ov.rail) this.ribbon(rb, r, 2, 0, 1, 5, [255, 255, 255]); add(rb.geo(), M.rail, -12);
    const ry = new Batch(); for (const r of this.ov.runway) this.ribbon(ry, r.p, r.k ? 11 : 24, .51, .74, 30, [255, 255, 255]); if (ry.p.length) add(ry.geo(), M.road, -13);
    const w = this.ov.water; this.wcell = new Map(); w.forEach((q, i) => { for (let a = Math.floor(q.box[0] / 256); a <= Math.floor(q.box[2] / 256); a++) for (let b = Math.floor(q.box[1] / 256); b <= Math.floor(q.box[3] / 256); b++) { const k = a * 1e4 + b; (this.wcell.get(k) || this.wcell.set(k, []).get(k)).push(q); } });
    this.gcell = new Map(); this.ov.green.forEach(q => { for (let a = Math.floor(q.box[0] / 256); a <= Math.floor(q.box[2] / 256); a++) for (let b = Math.floor(q.box[1] / 256); b <= Math.floor(q.box[3] / 256); b++) { const k = a * 1e4 + b; (this.gcell.get(k) || this.gcell.set(k, []).get(k)).push(q); } });
  },
  pip(p, x, z) { let c = false; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if ((p[i + 1] > z) !== (p[j + 1] > z) && x < (p[j] - p[i]) * (z - p[i + 1]) / (p[j + 1] - p[i + 1]) + p[i]) c = !c; return c; },
  polyAt(cells, x, z) { for (const w of cells.get(Math.floor(x / 256) * 1e4 + Math.floor(z / 256)) || []) if (x > w.box[0] && x < w.box[2] && z > w.box[1] && z < w.box[3] && this.pip(w.p, x, z) && !w.holes.some(h => this.pip(h, x, z))) return w; return null; },
  inWater(x, z) { if (!this.polyAt(this.wcell, x, z)) return false; const r = this.nearRoad(x, z, 24); return !(r && r.d < r.e.hw + 2.5) && !this.solids.some(s => s.dry && dist2(x, z, s.x, s.z) < s.dry); },

  /* flat strip along a polyline p=[x,z,...]; hs = optional heights */
  ribbon(b, p, hw, u0, u1, rep, col, hs, cap) {
    const n = p.length / 2; let s = 0, L0 = -1;
    for (let i = 0; i < n; i++) {
      const x = p[2 * i], z = p[2 * i + 1]; let ax = 0, az = 0, bx = 0, bz = 0;
      if (i) { ax = x - p[2 * i - 2]; az = z - p[2 * i - 1]; const l = Math.hypot(ax, az) || 1; s += l; ax /= l; az /= l; } if (i < n - 1) { bx = p[2 * i + 2] - x; bz = p[2 * i + 3] - z; const l = Math.hypot(bx, bz) || 1; bx /= l; bz /= l; } if (!i) { ax = bx; az = bz; } if (i === n - 1) { bx = ax; bz = az; }
      let tx = ax + bx, tz = az + bz; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l; const m = hw / Math.max(.5, tx * ax + tz * az), y = hs ? hs[i] : 0;
      const k = b.v(x + tz * m, y, z - tx * m, 0, 1, 0, col, u0, s / rep); b.v(x - tz * m, y, z + tx * m, 0, 1, 0, col, u1, s / rep);
      if (i) b.i.push(L0, L0 + 1, k, k, L0 + 1, k + 1); L0 = k;
      if (cap && (i === 0 || i === n - 1)) { const d = i ? 1 : -1, um = u0 + (u1 - u0) * .25, c = b.v(x, y, z, 0, 1, 0, col, um, 0); let q = -1; for (let j = 0; j <= 5; j++) { const a = j / 5 * Math.PI, e = b.v(x + tz * hw * Math.cos(a) + tx * d * hw * Math.sin(a), y, z - tx * hw * Math.cos(a) + tz * d * hw * Math.sin(a), 0, 1, 0, col, um, .05); if (j) d > 0 ? b.i.push(c, q, e) : b.i.push(c, e, q); q = e; } }
    }
  },
  /* solid beam (bridge deck sides, metro viaduct) */
  beam(b, p, hw, hs, up0, down, col, top, open) { // open(x,z,y): true where another deck continues, so no parapet
    const n = p.length / 2; for (let i = 0; i < n - 1; i++) { const x = p[2 * i], z = p[2 * i + 1], X = p[2 * i + 2], Z = p[2 * i + 3], l = Math.hypot(X - x, Z - z) || 1, rx = -(Z - z) / l, rz = (X - x) / l, y = hs[i], Y = hs[i + 1];
      for (const s of [1, -1]) { const up = open && open((x + X) / 2 + rx * hw * s, (z + Z) / 2 + rz * hw * s, (y + Y) / 2) ? -.05 : up0; const a = [x + rx * hw * s, 0, z + rz * hw * s], c = [X + rx * hw * s, 0, Z + rz * hw * s], N = [rx * s, 0, rz * s], A = [a[0], y - down, a[2]], B = [c[0], Y - down, c[2]], C = [c[0], Y + up, c[2]], D = [a[0], y + up, a[2]]; s > 0 ? b.quad(B, A, D, C, N, col) : b.quad(A, B, C, D, N, col); if (up > .3) { const M2 = N.map(v => -v), i2 = .25 * s, S = (q, h) => [q[0] - rx * i2, h, q[2] - rz * i2], E = S(a, y), F = S(c, Y), G = S(c, Y + up), H = S(a, y + up); s > 0 ? b.quad(E, F, G, H, M2, col) : b.quad(F, E, H, G, M2, col); b.quad(...(s > 0 ? [D, H, G, C] : [H, D, C, G]), [0, 1, 0], col); } }
      const q = (s, X0, Z0, yy) => [X0 + rx * hw * s, yy, Z0 + rz * hw * s]; b.quad(q(-1, x, z, y - down), q(1, x, z, y - down), q(1, X, Z, Y - down), q(-1, X, Z, Y - down), [0, -1, 0], col); if (top) b.quad(q(1, x, z, y + up0), q(-1, x, z, y + up0), q(-1, X, Z, Y + up0), q(1, X, Z, Y + up0), [0, 1, 0], top); }
  },
  buildMetro() {
    const H = 13; this.trains = []; const con = [196, 192, 184];
    for (const p of this.ov.metro) {
      const b = new Batch(), n = p.length / 2; let L = 0; this.beam(b, p, 2.4, new Float32Array(n).fill(H), .5, 1.5, con, [120, 116, 110]); let nx = 14;
      for (let i = 1; i < n; i++) { const x = p[2 * i - 2], z = p[2 * i - 1], dx = p[2 * i] - x, dz = p[2 * i + 1] - z, l = Math.hypot(dx, dz); while (nx < L + l) { const t = (nx - L) / l; b.box(x + dx * t, 0, z + dz * t, .8, (H - 1.5) / 2, .8, dx / l, dz / l, con); nx += 28; } L += l; }
      const m = new THREE.Mesh(b.geo(), this.mats.plain); m.castShadow = m.receiveShadow = true; m.matrixAutoUpdate = false; this.scene.add(m); if (L > 3000) this.trains.push({ p, L, s: rand(L), d: 1, wait: 0 }, { p, L, s: rand(L), d: -1, wait: 0 });
    }
    const m = new Model(); m.box(2.7, 2.7, 60, 0xd9dde0, 0, 2, 0); m.box(2.74, .9, 58, 0x23323a, 0, 2.4, 0); m.box(2.76, .35, 60, 0x1b62a8, 0, 1.2, 0); m.box(2.2, 1, .1, 0x23323a, 0, 2.5, 30); const g = m.build(); for (const t of this.trains) { t.m = new THREE.Mesh(g, this.mats.plain); t.m.visible = false; this.scene.add(t.m); }
    const sb = new Batch(), near = (x, z) => { let bd = 1e9, a = 0; for (const p of this.ov.metro) for (let i = 0; i < p.length - 2; i += 2) { const d = dist2(p[i], p[i + 1], x, z); if (d < bd) { bd = d; a = Math.atan2(p[i + 3] - p[i + 1], p[i + 2] - p[i]); } } return a; };
    for (const [, x, z] of this.ov.stations) { const a = near(x, z), c = Math.cos(a), s = Math.sin(a), at = (u, v) => [x + u * c - v * s, z + u * s + v * c]; for (const v of [-7.5, 7.5]) { const [X, Z] = at(0, v); sb.box(X, 12.2, Z, 45, .6, 3, c, s, [206, 202, 194], 1); sb.box(...((q) => [q[0], 13.4, q[1]])(at(0, v * 1.36)), 45, 1.6, .15, c, s, [60, 104, 150], 1); for (const u of [-36, -12, 12, 36]) { const [A, B] = at(u, v * 1.25); sb.box(A, 0, B, .5, 6.1, .5, c, s, con); } } sb.box(x, 19, z, 46, .25, 11.5, c, s, [228, 230, 232], 1); for (const u of [-40, 0, 40]) for (const v of [-10, 10]) { const [A, B] = at(u, v); sb.box(A, 13.4, B, .2, 2.8, .2, c, s, [120, 130, 138]); } }
    const sm = new THREE.Mesh(sb.geo(), this.mats.plain); sm.castShadow = true; this.scene.add(sm);
  },
  updateTrains(dt, px, pz) {
    for (const t of this.trains) { if (t.wait > 0) { t.wait -= dt; } else { t.s += t.d * 14 * dt; if (Math.random() < dt / 70) t.wait = 6; } if (t.s > t.L - 32) { t.d = -1; t.wait = 5; t.s = t.L - 32; } if (t.s < 32) { t.d = 1; t.wait = 5; t.s = 32; }
      let s = t.s, i = 0; const p = t.p; for (; i < p.length - 4; i += 2) { const l = dist2(p[i], p[i + 1], p[i + 2], p[i + 3]); if (s < l) break; s -= l; } const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l = Math.hypot(dx, dz) || 1, x = p[i] + dx * s / l, z = p[i + 1] + dz * s / l; t.x = x; t.z = z; t.m.visible = dist2(x, z, px, pz) < 1100; if (t.m.visible) { t.m.position.set(x, 13.4, z); t.m.rotation.y = Math.atan2(dx, dz); } }
  },

  /* ---------- tile decoding ---------- */
  async tile(ix, iz) {
    const k = ix + ',' + iz; if (this.tiles.has(k)) return this.tiles.get(k); if (!this.have.has(k)) return null;
    const pr = loadMap(`t_${ix}_${iz}`).then(buf => {
      const h = new Uint32Array(buf, 0, 5), [nE, nV, nH, nB, nN] = h, ec = new Uint32Array(buf, 20, 64), bc = new Uint32Array(buf, 276, 64); let o = 532; const g = (T, n) => { const a = new T(buf, o, n); o += n * T.BYTES_PER_ELEMENT; return a; };
      const t = { ox: ix * this.ov.tile, oz: iz * this.ov.tile, ni: g(Uint16Array, nE), X: g(Int16Array, nV), Z: g(Int16Array, nV), bx: g(Uint16Array, nB), bz: g(Uint16Array, nB), bw: g(Uint16Array, nB), bd: g(Uint16Array, nB), fl: g(Uint8Array, nE), nv: g(Uint8Array, nE), hh: g(Uint8Array, nH), ba: g(Uint8Array, nB), bh: g(Uint8Array, nB), bs: g(Uint8Array, nB) };
      t.names = new TextDecoder().decode(new Uint8Array(buf, o, nN)).split('\n'); const pre = a => { const r = new Uint32Array(65); for (let i = 0; i < 64; i++) r[i + 1] = r[i] + a[i]; return r; }; t.eo = pre(ec); t.bo = pre(bc); t.vo = new Uint32Array(nE + 1); t.ho = new Uint32Array(nE + 1);
      for (let i = 0; i < nE; i++) { t.vo[i + 1] = t.vo[i] + t.nv[i]; t.ho[i + 1] = t.ho[i] + (t.fl[i] & 32 ? t.nv[i] : 0); } this.tiles.set(k, t); return t; });
    this.tiles.set(k, pr); pr.catch(() => this.tiles.delete(k)); return pr;
  },
  edgePts(t, i) { const n = t.nv[i], o = t.vo[i], p = new Float32Array(n * 2); let x = 0, z = 0; const cx = t.ox + this.ov.tile / 2, cz = t.oz + this.ov.tile / 2; for (let k = 0; k < n; k++) { x += t.X[o + k]; z += t.Z[o + k]; p[2 * k] = cx + x / 10; p[2 * k + 1] = cz + z / 10; } return p; },

  /* ---------- streaming ---------- */
  stream(x, z, all) {
    const C = this.ov.chunk, cx = Math.floor(x / C), cz = Math.floor(z / C), R = Settings.view, want = [];
    for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) want.push([Math.hypot((cx + i + .5) * C - x, (cz + j + .5) * C - z), cx + i, cz + j]);
    want.sort((a, b) => a[0] - b[0]);
    for (const [k, c] of this.chunks) if (Math.abs(c.cx - cx) > R + 1 || Math.abs(c.cz - cz) > R + 1) { this.drop(c); this.chunks.delete(k); }
    let ready = 0, budget = all ? 99 : 1;
    for (const [, a, b] of want) { const k = a + ',' + b, ex = this.chunks.get(k); if (ex) { ready++; continue; } const ix = Math.floor(a / 8), iz = Math.floor(b / 8), t = this.tiles.get(ix + ',' + iz);
      if (!this.have.has(ix + ',' + iz)) { ready++; continue; } if (!t) { this.tile(ix, iz).catch(() => { }); continue; } if (t.then) continue; if (budget-- > 0) { this.chunks.set(k, this.build(t, a, b, (a - ix * 8) + 8 * (b - iz * 8))); ready++; } }
    if (this.tiles.size > 26) for (const [k, t] of this.tiles) { if (t.then) continue; const [i, j] = k.split(',').map(Number); if (Math.abs(i - cx / 8) > 2.5 || Math.abs(j - cz / 8) > 2.5) this.tiles.delete(k); }
    return ready / want.length;
  },
  put(m, k, v) { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); },
  build(t, cx, cz, ci) {
    const ch = { sub: new Map(), cx, cz, cells: new Set(), ecells: new Set(), edges: [], meshes: [], M: [new Path2D(), new Path2D()] }, M = this.mats;
    const mesh = (b, m, cast, ro) => { if (!b.i.length) return; const e = new THREE.Mesh(b.geo(), m); e.castShadow = cast; e.receiveShadow = true; e.matrixAutoUpdate = false; if (ro) e.renderOrder = ro; this.scene.add(e); ch.meshes.push(e); };
    /* roads */
    const flat = new Batch(), deck = new Batch(), conc = new Batch(), W = [255, 255, 255], E = [];
    for (let i = t.eo[ci]; i < t.eo[ci + 1]; i++) {
      const f = t.fl[i], c = f & 7, p = this.edgePts(t, i), n = p.length / 2, e = { c, ow: !!(f & 8), link: !!(f & 16), name: t.names[t.ni[i]], p, ch }; e.hw = e.link ? 4 : (e.ow ? HW1 : HW2)[c];
      e.cum = new Float32Array(n); for (let k = 1; k < n; k++) e.cum[k] = e.cum[k - 1] + dist2(p[2 * k], p[2 * k + 1], p[2 * k - 2], p[2 * k - 1]); e.len = e.cum[n - 1]; if (e.len < .3) continue;
      if (f & 32) { e.h = new Float32Array(n); for (let k = 0; k < n; k++) e.h[k] = t.hh[t.ho[i] + k] / 10; } E.push(e);
    }
    E.sort((a, b) => b.c - a.c); const D = E.filter(e => e.h); D.forEach((e, i) => { e.lift = (i % 5) * .012; const B = [1e9, 1e9, -1e9, -1e9], m = e.hw; for (let k = 0; k < e.p.length; k += 2) { B[0] = Math.min(B[0], e.p[k] - m); B[1] = Math.min(B[1], e.p[k + 1] - m); B[2] = Math.max(B[2], e.p[k] + m); B[3] = Math.max(B[3], e.p[k + 1] + m); } e.bx = B; }); const tint = c => c === 7 ? [225, 205, 175] : c === 6 ? [235, 222, 200] : W;
    for (const e of E) if (!e.h && e.c <= 4) this.ribbon(flat, e.p, e.hw + 1.7, .77, .98, 3, W, null, 1);
    for (const e of E) { const u = e.c >= 5 || e.link ? [.02, .23] : e.ow ? [.51, .74] : [.26, .49]; if (!e.h) this.ribbon(flat, e.p, e.hw, u[0], u[1], 12, tint(e.c), null, e.c < 7);
      else { this.ribbon(deck, e.p, e.hw, u[0], u[1], 12, W, e.h.map(v => v + e.lift)); this.beam(conc, e.p, e.hw + .3, e.h, .85, .9, [188, 184, 174], null, (x, z, y) => D.some(o => { if (o === e || x < o.bx[0] || x > o.bx[2] || z < o.bx[1] || z > o.bx[3]) return false; const q = this.project(o, x, z); return q.d < o.hw - .2 && Math.abs(q.h - y) < 1.4; })); for (let k = 2, l = 0; k < e.cum.length - 1; k++) if (e.h[k] > 3.2 && e.cum[k] - l > 28) { l = e.cum[k]; const dx = e.p[2 * k + 2] - e.p[2 * k], dz = e.p[2 * k + 3] - e.p[2 * k + 1], q = Math.hypot(dx, dz) || 1; conc.box(e.p[2 * k], 0, e.p[2 * k + 1], .9, (e.h[k] - .9) / 2, Math.min(e.hw * .45, 2.4), dx / q, dz / q, [176, 172, 162]); } } }
    for (const e of E) {
      ch.edges.push(e); const p = e.p, L = p.length; e.a = nk(p[0], p[1]); e.b = nk(p[L - 2], p[L - 1]); const seen = new Set();
      for (let i = 0; i < L - 2; i += 2) { const l = dist2(p[i], p[i + 1], p[i + 2], p[i + 3]), m = Math.max(1, Math.ceil(l / 14)), r = e.h ? e.hw + 1 : 0; for (let j = 0; j <= m; j++) { const x = lerp(p[i], p[i + 2], j / m), z = lerp(p[i + 1], p[i + 3], j / m); seen.add(ck(x, z)); if (r) for (const [a, b] of [[r, r], [r, -r], [-r, r], [-r, -r]]) seen.add(ck(x + a, z + b)); } }
      for (const k of seen) { this.put(this.ecell, k, e); ch.ecells.add(k); if (e.h) this.put(this.dcell, k, e); }
      if (e.c < 7) for (const [k, x, z] of [[e.a, p[0], p[1]], [e.b, p[L - 2], p[L - 1]]]) { let n = this.nodes.get(k); if (!n) this.nodes.set(k, n = { k, x, z, e: [] }); n.e.push(e); }
      const P = ch.M[e.c <= 4 ? 0 : 1]; P.moveTo(p[0], p[1]); for (let i = 2; i < L; i += 2) P.lineTo(p[i], p[i + 1]);
    }
    mesh(flat, M.road, false, -8); mesh(deck, M.deck, false); mesh(conc, M.plain, true);
    /* buildings */
    const wall = [0, 1, 2, 3].map(() => new Batch()), n0 = t.bo[ci], n1 = t.bo[ci + 1], roof = new Batch(false), gl = new Batch(), sh = new Batch(), RC = [[178, 170, 158], [160, 154, 146], [190, 176, 158], [150, 140, 132]];
    for (let i = n0; i < n1; i++) {
      const x = t.ox + t.bx[i] / 10, z = t.oz + t.bz[i] / 10, hx = t.bw[i] / 20, hz = t.bd[i] / 20, a = t.ba[i] / 255 * Math.PI, c = Math.cos(a), s = Math.sin(a), h = t.bh[i], r = hash(i, cx * 31 + cz), r2 = hash(i * 7 + 1, cz);
      this.addSolid(ch, { x, z, hx, hz, c, s, h, b: 0 }); const g = h > 26 && r < .75, st = h > 17 ? (r2 < .55 ? 2 : r2 < .85 ? 3 : 0) : x * x + z * z < 4e6 ? (r2 < .5 ? 1 : 0) : r2 < .62 ? 0 : r2 < .8 ? 1 : 2, B = g ? gl : wall[st], col = g ? GLASS[r * 97 % GLASS.length | 0] : WALLS[r * 991 % WALLS.length | 0], P = (i, j) => [x + i * hx * c - j * hz * s, z + i * hx * s + j * hz * c], K = [P(-1, 1), P(1, 1), P(1, -1), P(-1, -1)], N = [[-s, 0, c], [c, 0, s], [s, 0, -c], [-c, 0, -s]], v0 = (r2 * 8 | 0) / 8, u0 = (r * 57 % 8 | 0) / 8, fl = Math.max(1, Math.round(h / 3.2));
      { const key = Math.floor(x / 128) + ',' + Math.floor(z / 128); this.put(ch.sub, key, { i, x, z, hx, hz, c, s, h, col, st, g, u0, v0, shop: !!t.bs[i] }); }
      for (let k = 0; k < 4; k++) { const A = K[k], D = K[(k + 1) % 4], l = k % 2 ? hz * 2 : hx * 2, u = Math.max(1, Math.round(l / 3)) / 8; B.quad([A[0], 0, A[1]], [D[0], 0, D[1]], [D[0], h, D[1]], [A[0], h, A[1]], N[k], col, u0, v0, u0 + u, v0 + fl / 8); B.c[B.c.length - 13] = B.c[B.c.length - 9] = 0; { const q = .28, F = k % 2 ? hx : hz, E = (p, o) => [p[0] - N[k][0] * o, p[1] - N[k][2] * o], a = E(A, q), d = E(D, q), n2 = N[k].map(v => -v); roof.quad([A[0], h, A[1]], [D[0], h, D[1]], [D[0], h + .85, D[1]], [A[0], h + .85, A[1]], N[k], col); if (F > 1) roof.quad([d[0], h, d[1]], [a[0], h, a[1]], [a[0], h + .85, a[1]], [d[0], h + .85, d[1]], n2, col); roof.quad([A[0], h + .85, A[1]], [D[0], h + .85, D[1]], [d[0], h + .85, d[1]], [a[0], h + .85, a[1]], [0, 1, 0], col); }
        if (t.bs[i]) { const m = Math.max(1, Math.round(l / 4.5)), ox = N[k][0] * .12, oz = N[k][2] * .12; for (let q = 0; q < m; q++) { const X = lerp(A[0], D[0], q / m) + ox, Z = lerp(A[1], D[1], q / m) + oz, X1 = lerp(A[0], D[0], (q + 1) / m) + ox, Z1 = lerp(A[1], D[1], (q + 1) / m) + oz, w = hash(i * 13 + q, k) * 8 | 0, U = w % 4 / 4, V = 1 - ((w / 4 | 0) + 1) / 2; sh.quad([X, 0, Z], [X1, 0, Z1], [X1, 3.4, Z1], [X, 3.4, Z], N[k], W, U + .002, V + .004, U + .248, V + .496); } } }
      const rc = RC[r2 * 4 | 0]; roof.quad([K[0][0], h, K[0][1]], [K[1][0], h, K[1][1]], [K[2][0], h, K[2][1]], [K[3][0], h, K[3][1]], [0, 1, 0], rc);
      if (hx > 3 && hz > 3 && r2 < .55) { const q = P(.55, .5); if (r2 < .3) roof.box(...P(.4, .35).flatMap((v, j) => j ? [h, v] : [v]), hx * (.3 + r * .25), 1.45, hz * (.3 + r * .2), c, s, col); else roof.box(q[0], h, q[1], 1.3, 1.2, 1.5, c, s, col); }
    }
    wall.forEach((b, i) => mesh(b, M.walls[i], true)); mesh(gl, M.glass, true); mesh(sh, M.shop, false); mesh(roof, M.plain, true);
    this.props(ch, E, cx, cz); return ch;
  },
  props(ch, E, cx, cz) {
    const r = rng(cx * 7919 + cz * 104729), C = this.ov.chunk, X0 = cx * C, Z0 = cz * C, T = { tree: [], neem: [], gul: [], palm: [] }, lamps = [], ok = (x, z, m) => { const n = this.nearRoad(x, z, 14, 1); if ((this.dcell.get(ck(x, z)) || []).some(e => this.project(e, x, z).d < e.hw + 2.2)) return false; return !(n && n.d < n.e.hw + m) && !this.solidAt(x, z, .8) && !this.polyAt(this.wcell, x, z); };
    for (const e of E) { if (e.h || e.c > 4 || e.len < 20) continue; for (let s = 9 + r() * 8; s < e.len - 6; s += 19 + r() * 10) for (const d of [1, -1]) { const q = this.sample(e, s), x = q.x + q.dz * d * (e.hw + 2.4), z = q.z - q.dx * d * (e.hw + 2.4), k = r(); if (k < .4 && ok(x, z, 1.2)) T[k < .14 ? 'tree' : k < .26 ? 'neem' : k < .33 ? 'gul' : 'palm'].push([x, z, .75 + r() * .5, r() * 6]); }
      if (e.c <= 3 && !e.link) for (let s = 16; s < e.len - 8; s += 34) { const q = this.sample(e, s), x = q.x + q.dz * (e.hw + 1), z = q.z - q.dx * (e.hw + 1); if (ok(x, z, .4)) lamps.push([x, z, 1, Math.atan2(-q.dz, q.dx)]); } }
    for (let i = 0; i < 420; i++) { const x = X0 + r() * C, z = Z0 + r() * C, g = this.polyAt(this.gcell, x, z), D = [.5, 1, .1, .12, .3, .25]; if (g ? r() < D[g.kind] : r() < .12) if (ok(x, z, 1.5)) T[r() < .42 ? 'tree' : r() < .6 ? 'neem' : r() < .4 ? 'gul' : 'palm'].push([x, z, .8 + r() * .8, r() * 6]); }
    const inst = (g, m, a, cast, ro) => { if (!a.length) return; const I = new THREE.InstancedMesh(g, m, a.length), o = new THREE.Object3D(); a.forEach(([x, z, s, y], i) => { o.position.set(x, this.hillAt(x, z), z); o.scale.setScalar(s); o.rotation.y = y; o.updateMatrix(); I.setMatrixAt(i, o.matrix); if (m === this.mats.tree) { const v = hash(x * 9, z * 9), k = .78 + v * .4; I.setColorAt(i, o.cc = (o.cc || new THREE.Color()).setRGB(k * (.92 + v * .2), k, k * .86)); } }); I.castShadow = cast; I.receiveShadow = m === this.mats.tree; I.computeBoundingSphere(); I.matrixAutoUpdate = false; if (ro) I.renderOrder = ro; I.inst = 1; this.scene.add(I); ch.meshes.push(I); };
    for (const k in T) inst(this.geos[k], this.mats.tree, T[k], true); inst(this.geos.lamp, this.mats.lamp, lamps, false); inst(this.geos.bulb, this.mats.bulb, lamps, false); inst(this.geos.pool, this.mats.pool, lamps, false, 2);
  },
  addSolid(ch, o) { const R = Math.abs(o.hx * o.c) + Math.abs(o.hz * o.s), S = Math.abs(o.hx * o.s) + Math.abs(o.hz * o.c); for (let a = Math.floor((o.x - R) / CELL); a <= Math.floor((o.x + R) / CELL); a++) for (let b = Math.floor((o.z - S) / CELL); b <= Math.floor((o.z + S) / CELL); b++) { const k = (a + 32768) * 65536 + b + 32768; this.put(this.bcell, k, o); ch && ch.cells.add(k); } o.ch = ch; },
  drop(c) {
    c.dead = 1;
    for (const m of c.meshes) { this.scene.remove(m); if (m.inst) m.dispose(); else m.geometry.dispose(); }
    const rm = (M, ks) => { for (const k of ks) { const a = M.get(k); if (!a) continue; const b = a.filter(o => o.ch !== c); b.length ? M.set(k, b) : M.delete(k); } }; rm(this.bcell, c.cells); rm(this.ecell, c.ecells); rm(this.dcell, c.ecells);
    for (const e of c.edges) for (const k of [e.a, e.b]) { const n = this.nodes.get(k); if (n) { n.e = n.e.filter(q => q !== e); if (!n.e.length) this.nodes.delete(k); } }
  },

  /* ---------- queries ---------- */
  sample(e, s) { const c = e.cum, p = e.p; s = clamp(s, 0, e.len); let i = 1; while (i < c.length - 1 && c[i] < s) i++; const l = c[i] - c[i - 1] || 1, t = (s - c[i - 1]) / l, dx = (p[2 * i] - p[2 * i - 2]) / l, dz = (p[2 * i + 1] - p[2 * i - 1]) / l; return { x: lerp(p[2 * i - 2], p[2 * i], t), z: lerp(p[2 * i - 1], p[2 * i + 1], t), dx, dz, h: e.h ? lerp(e.h[i - 1], e.h[i], t) : 0 }; },
  project(e, x, z) { const p = e.p; let bd = 1e9, bs = 0, bh = 0, bx = 0, bz = 0; for (let i = 0; i < p.length - 2; i += 2) { const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], l2 = dx * dx + dz * dz || 1, t = clamp(((x - p[i]) * dx + (z - p[i + 1]) * dz) / l2, 0, 1), X = p[i] + dx * t, Z = p[i + 1] + dz * t, d = (x - X) ** 2 + (z - Z) ** 2; if (d < bd) { bd = d; bs = e.cum[i / 2] + Math.sqrt(l2) * t; bx = X; bz = Z; if (e.h) bh = lerp(e.h[i / 2], e.h[i / 2 + 1], t); } } return { e, d: Math.sqrt(bd), s: bs, h: bh, x: bx, z: bz }; },
  nearRoad(x, z, R = 60, flat, maxc = 7) { let best = null; const r = Math.ceil(R / CELL), seen = new Set(); for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (const e of this.ecell.get(ck(x + i * CELL, z + j * CELL)) || []) { if (e.c > maxc || (flat && e.h) || seen.has(e)) continue; seen.add(e); const q = this.project(e, x, z); if (q.d < R && (!best || q.d - e.hw < best.d - best.e.hw)) best = q; } return best; },
  hillAt(x, z) { let y = 0; for (const h of this.hills) { const d = dist2(x, z, h.x, h.z); if (d < h.r) y = Math.max(y, h.h * smooth((1 - d / h.r) * h.k)); } return y; },
  /* highest walkable surface that is not above y + step */
  height(x, z, y, step = 1.3) { let g = this.hillAt(x, z); this.onDeck = null; const L = this.dcell.get(ck(x, z)); if (L) for (const e of L) { const q = this.project(e, x, z); if (q.d <= e.hw + .3 && q.h <= y + step && q.h > g) { g = q.h; this.onDeck = q; } } return g; },
  /* keep something that was on a deck at height y from leaving it sideways */
  rail(o, r) { if (o.y < 1.3) return 0; let best = null; const L = this.dcell.get(ck(o.x, o.z)) || []; for (const e of L) { const q = this.project(e, o.x, o.z); if (Math.abs(q.h - o.y) < 1.8) { if (q.d <= e.hw - r) return 0; const ends = q.s < .05 || q.s > e.len - .05; if (!best || q.d - e.hw < best.d - best.e.hw) { best = q; best.end = ends; } } } if (!best || best.d > best.e.hw + 4 || best.d < .01) return 0; const nx = (best.x - o.x) / best.d, nz = (best.z - o.z) / best.d, m = best.d - (best.e.hw - r); o.x += nx * m; o.z += nz * m; return [nx, nz]; },
  solidAt(x, z, r, y = 0) { for (const o of this.bcell.get(ck(x, z)) || []) { if (y > o.h || y < o.b - 2) continue; const dx = x - o.x, dz = z - o.z; if (Math.abs(dx * o.c + dz * o.s) < o.hx + r && Math.abs(-dx * o.s + dz * o.c) < o.hz + r) return o; } return null; },
  /* push a circle out of buildings; returns the last contact normal or null */
  collide(o, r) { let hit = null; const seen = new Set(); for (const [i, j] of [[0, 0], [r, r], [-r, r], [r, -r], [-r, -r]]) for (const b of this.bcell.get(ck(o.x + i, o.z + j)) || []) { if (seen.has(b)) continue; seen.add(b); if (o.y > b.h - .3 || o.y + 1.6 < b.b) continue; const dx = o.x - b.x, dz = o.z - b.z, u = dx * b.c + dz * b.s, v = -dx * b.s + dz * b.c, cu = clamp(u, -b.hx, b.hx), cv = clamp(v, -b.hz, b.hz); let nu = u - cu, nv = v - cv, d = Math.hypot(nu, nv), push; if (d >= r) continue; if (d > 1e-4) { nu /= d; nv /= d; push = r - d; } else { const a = b.hx - Math.abs(u), q = b.hz - Math.abs(v); if (a < q) { nu = Math.sign(u) || 1; nv = 0; push = a + r; } else { nu = 0; nv = Math.sign(v) || 1; push = q + r; } } const nx = nu * b.c - nv * b.s, nz = nu * b.s + nv * b.c; o.x += nx * push; o.z += nz * push; hit = [nx, nz]; } return hit; },
  ray(x, y, z, dx, dy, dz, max) { // distance to first building / ground hit
    let best = dy < 0 ? Math.min(max, (this.hillAt(x, z) - y) / dy) : max; if (best < 0) best = 0; const seen = new Set(), n = Math.ceil(best / 16) + 1; for (let i = 0; i <= n; i++) { const t0 = Math.min(i * 16, best); for (const b of this.bcell.get(ck(x + dx * t0, z + dz * t0)) || []) { if (seen.has(b)) continue; seen.add(b); const ox = x - b.x, oz = z - b.z, u = ox * b.c + oz * b.s, v = -ox * b.s + oz * b.c, du = dx * b.c + dz * b.s, dv = -dx * b.s + dz * b.c; let t1 = 0, t2 = best; for (const [p, d, a, q] of [[u, du, -b.hx, b.hx], [v, dv, -b.hz, b.hz], [y, dy, b.b, b.h]]) { if (Math.abs(d) < 1e-7) { if (p < a || p > q) { t2 = -1; break; } } else { let A = (a - p) / d, B = (q - p) / d; if (A > B) [A, B] = [B, A]; t1 = Math.max(t1, A); t2 = Math.min(t2, B); } } if (t1 <= t2 && t2 > 0) best = Math.min(best, t1); } } return best; },
  areaName(x, z) { let b = null, bd = 1e9; for (const a of this.ov.areas) { const d = dist2(a[1], a[2], x, z) * (a[3] ? 1.15 : 1); if (d < bd) { bd = d; b = a; } } return b ? b[0].replace(/^Ward \d+ /, '') : ''; },
  /* A* on the full local street graph (loaded chunks only) */
  localRoute(x, z, tx, tz, max = 2500) {
    const A = this.nearRoad(x, z, 70, 0, 6), B = this.nearRoad(tx, tz, 90, 0, 6); if (!A || !B) return null; if (A.e === B.e) return [[tx, tz]];
    const g = new Map(), from = new Map(), h = new Heap(), done = new Set(), P = (e, d) => { const o = []; for (let i = 0; i < e.p.length; i += 2) o.push([e.p[i], e.p[i + 1]]); return d ? o : o.reverse(); }; for (const [k, c] of [[A.e.a, A.s], [A.e.b, A.e.len - A.s]]) { g.set(k, c); h.push(c, k); } let end = null, it = 0, best = null, bd = 1e9;
    while (h.size && it++ < max) { const k = h.pop()[1]; if (done.has(k)) continue; done.add(k); const n = this.nodes.get(k); if (!n) continue; const q = dist2(n.x, n.z, tx, tz); if (q < bd) { bd = q; best = k; } if (k === B.e.a || k === B.e.b) { end = k; break; } for (const e of n.e) { const d = e.a === k, m = d ? e.b : e.a, c = g.get(k) + e.len * (e.c >= 5 ? 1.3 : 1) * (e.ow && !d ? 2 : 1); if (c < (g.get(m) ?? 1e9)) { g.set(m, c); from.set(m, [k, e, d]); h.push(c + dist2(this.nodes.get(m)?.x ?? tx, this.nodes.get(m)?.z ?? tz, tx, tz), m); } } }
    let k = end ?? best; if (k == null) return null; const segs = []; while (from.has(k)) { const [f, e, d] = from.get(k); segs.push(P(e, d)); k = f; } const out = []; for (const s of segs.reverse()) out.push(...s); if (end != null) out.push([tx, tz]); return out;
  }
};
