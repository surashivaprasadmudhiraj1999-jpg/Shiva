/* Deccan Heat - core helpers. Classic scripts sharing one global scope, so index.html also runs from file:// */
'use strict';
const TAU = Math.PI * 2, clamp = (v, a, b) => v < a ? a : v > b ? b : v, lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
const angDiff = (a, b) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };
const dampAng = (a, b, k, dt) => a + angDiff(a, b) * (1 - Math.exp(-k * dt));
const dist2 = (a, b, c, d) => Math.hypot(a - c, b - d), smooth = t => (t = clamp(t, 0, 1), t * t * (3 - 2 * t));
const rand = (a = 1, b) => b === undefined ? Math.random() * a : a + Math.random() * (b - a);
const pick = a => a[Math.random() * a.length | 0];
const hash = (x, y = 0) => { let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263); h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967296; };
function rng(seed) { let s = seed >>> 0 || 1; return () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const isTouch = matchMedia('(pointer: coarse)').matches;

/* ---- settings ---- */
const Settings = Object.assign({ view: isTouch ? 1 : 2, quality: isTouch ? 1 : 2, shadows: !isTouch, traffic: isTouch ? 1 : 1.3, crowd: isTouch ? 1 : 1.7, volume: .7, radio: .5, sens: 1, invert: false, pads: true }, (() => { try { return JSON.parse(localStorage.getItem('dh.settings')) || {}; } catch { return {}; } })());
const saveSettings = () => { try { localStorage.setItem('dh.settings', JSON.stringify(Settings)); } catch { } };

/* ---- map file loading: each file calls DHMAP(name, base64 gzip) ---- */
const mapWait = new Map();
function DHMAP(name, b64) { const w = mapWait.get(name); if (w) w(b64); }
async function loadMap(name) {
  const b64 = await new Promise((ok, no) => {
    const s = document.createElement('script'); mapWait.set(name, ok); s.src = `map/${name}.js`; s.async = true;
    s.onerror = () => no(new Error('Could not load map/' + name + '.js')); s.onload = () => { s.remove(); mapWait.delete(name); }; document.head.append(s);
  });
  const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/* ---- geometry batching ---- */
class Batch {                       // growing vertex buffer with optional material groups
  constructor(uv = true) { this.p = []; this.n = []; this.c = []; this.t = uv ? [] : null; this.i = []; this.groups = []; this.gs = 0; }
  v(x, y, z, nx, ny, nz, c, u = 0, w = 0) { this.p.push(x, y, z); this.n.push(nx * 127, ny * 127, nz * 127, 0); this.c.push(c[0], c[1], c[2], 255); if (this.t) this.t.push(u, w); return this.p.length / 3 - 1; }
  quad(a, b, c, d, n, col, u0 = 0, v0 = 0, u1 = 1, v1 = 1) {   // counter-clockwise from outside
    const k = this.v(...a, ...n, col, u0, v0); this.v(...b, ...n, col, u1, v0); this.v(...c, ...n, col, u1, v1); this.v(...d, ...n, col, u0, v1);
    this.i.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }
  box(x, y, z, hx, hy, hz, cs, sn, col, bottom) {   // centred x,z ; y = base ; axis u=(cs,sn) v=(-sn,cs)
    const P = (i, j, yy) => [x + i * hx * cs - j * hz * sn, yy, z + i * hx * sn + j * hz * cs], t = y + hy * 2;
    this.quad(P(-1, 1, y), P(1, 1, y), P(1, 1, t), P(-1, 1, t), [-sn, 0, cs], col); this.quad(P(1, -1, y), P(-1, -1, y), P(-1, -1, t), P(1, -1, t), [sn, 0, -cs], col);
    this.quad(P(1, 1, y), P(1, -1, y), P(1, -1, t), P(1, 1, t), [cs, 0, sn], col); this.quad(P(-1, -1, y), P(-1, 1, y), P(-1, 1, t), P(-1, -1, t), [-cs, 0, -sn], col);
    this.quad(P(-1, 1, t), P(1, 1, t), P(1, -1, t), P(-1, -1, t), [0, 1, 0], col); if (bottom) this.quad(P(-1, -1, y), P(1, -1, y), P(1, 1, y), P(-1, 1, y), [0, -1, 0], col);
  }
  group(m) { if (this.i.length > this.gs) this.groups.push([this.gs, this.i.length - this.gs, m]); this.gs = this.i.length; }
  geo() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.p), 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(this.n), 4, true));
    g.setAttribute('color', new THREE.BufferAttribute(lin(this.c), 4, true)); if (this.t) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.t), 2));
    g.setIndex(new THREE.BufferAttribute(this.p.length / 3 > 65535 ? new Uint32Array(this.i) : new Uint16Array(this.i), 1));
    for (const q of this.groups) g.addGroup(...q); g.computeBoundingSphere(); return g;
  }
}
const lin = c => { const o = new Uint8Array(c.length); for (let i = 0; i < c.length; i++) o[i] = (i & 3) === 3 ? c[i] : LIN[Math.min(255, c[i] | 0)]; return o; };
const LIN = Uint8Array.from({ length: 256 }, (_, i) => Math.round(255 * ((i /= 255) <= .04045 ? i / 12.92 : ((i + .055) / 1.055) ** 2.4)));   // vertex colours are linear in three.js
const rgb = h => [h >> 16 & 255, h >> 8 & 255, h & 255];

/* merge three.js primitives into one vertex-coloured geometry (models, landmarks, people) */
class Model {
  constructor() { this.parts = []; }
  add(geo, color, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, bone = 0, sx = 1, sy = 1, sz = 1) {
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz)));
    this.parts.push([g, new THREE.Color(color), bone]); return this;
  }
  box(w, h, d, color, x, y, z, rx, ry, rz, bone) { return this.add(new THREE.BoxGeometry(w, h, d), color, x, y, z, rx, ry, rz, bone); }
  cyl(r0, r1, h, color, x, y, z, rx, ry, rz, bone, seg = 10) { return this.add(new THREE.CylinderGeometry(r0, r1, h, seg), color, x, y, z, rx, ry, rz, bone); }
  ball(r, color, x, y, z, sx = 1, sy = 1, sz = 1, bone = 0, seg = 10) { return this.add(new THREE.SphereGeometry(r, seg, Math.max(6, seg * .7 | 0)), color, x, y, z, 0, 0, 0, bone, sx, sy, sz); }
  build(skin) {
    let n = 0; for (const p of this.parts) n += p[0].attributes.position.count;
    const P = new Float32Array(n * 3), N = new Float32Array(n * 3), C = new Float32Array(n * 3), I = skin && new Uint16Array(n * 4), W = skin && new Float32Array(n * 4); let o = 0;
    for (const [g, c, b] of this.parts) {
      const k = g.attributes.position.count; P.set(g.attributes.position.array, o * 3); N.set(g.attributes.normal.array, o * 3);
      for (let i = 0; i < k; i++) { C[(o + i) * 3] = c.r; C[(o + i) * 3 + 1] = c.g; C[(o + i) * 3 + 2] = c.b; if (skin) { I[(o + i) * 4] = b; W[(o + i) * 4] = 1; } } o += k;
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.BufferAttribute(N, 3)); g.setAttribute('color', new THREE.BufferAttribute(C, 3));
    if (skin) { g.setAttribute('skinIndex', new THREE.BufferAttribute(I, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(W, 4)); }
    g.computeBoundingSphere(); this.parts = []; return g;
  }
}
function canvasTex(w, h, draw, repeat = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
}
class Heap { constructor() { this.a = []; } get size() { return this.a.length; }
  push(k, v) { const a = this.a; let i = a.length; a.push([k, v]); while (i) { const p = i - 1 >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a, r = a[0], l = a.pop(); if (a.length) { a[0] = l; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= a.length) break; if (c + 1 < a.length && a[c + 1][0] < a[c][0]) c++; if (a[i][0] <= a[c][0]) break; [a[c], a[i]] = [a[i], a[c]]; i = c; } } return r; } }
