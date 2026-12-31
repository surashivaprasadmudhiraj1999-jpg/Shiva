/* Look of the world: procedural PBR textures, weathering, foliage, near-field building and street detail, sky lighting, post-processing */
const U = { wet: { value: 0 }, time: { value: 0 }, noise: { value: null }, sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunFog: { value: new THREE.Color(0) } };
const TEX = isTouch ? 512 : 1024;

/* ---------- fog that warms towards the sun (aerial perspective) ---------- */
THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\nvarying float vFogDepth;varying vec3 vFogW;\n#endif';
THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\nvFogDepth=-mvPosition.z;vFogW=(vec4(mvPosition.xyz,0.)*viewMatrix).xyz;\n#endif';
THREE.ShaderChunk.fog_pars_fragment = '#ifdef USE_FOG\nuniform vec3 fogColor;varying float vFogDepth;varying vec3 vFogW;uniform float fogNear;uniform float fogFar;\n#endif';
THREE.ShaderChunk.fog_fragment = '#ifdef USE_FOG\n{float a=smoothstep(fogNear,fogFar,vFogDepth);float hz=1.-exp(-vFogDepth*.00042);gl_FragColor.rgb=mix(gl_FragColor.rgb,fogColor,max(a,hz));}\n#endif';

const Tex = {
  /* tileable RGBA noise: four octave mixes */
  noise() {
    const N = 256, d = new Uint8Array(N * N * 4), lay = (f, seed) => { const a = new Float32Array(N * N); let amp = 1, sum = 0; for (let o = 0; o < 5 && f < N; o++, f *= 2, amp *= .55) { sum += amp; for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const X = x / N * f, Y = y / N * f, i = X | 0, j = Y | 0, u = smooth(X - i), v = smooth(Y - j), h = (a, b) => hash(a % f + seed * 131 + o * 977, b % f + seed * 17); a[y * N + x] += amp * lerp(lerp(h(i, j), h(i + 1, j), u), lerp(h(i, j + 1), h(i + 1, j + 1), u), v); } } return a.map(v => v / sum); };
    [[4, 1], [8, 2], [16, 3], [64, 4]].forEach(([f, s], c) => { const a = lay(f, s); let lo = 1, hi = 0; for (const v of a) { lo = Math.min(lo, v); hi = Math.max(hi, v); } for (let i = 0; i < a.length; i++) d[i * 4 + c] = (a[i] - lo) / (hi - lo) * 255; });
    const t = new THREE.DataTexture(d, N, N); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true; return t;
  },
  /* paint(P, w, h): P.r(x,y,w,h, colour, height 0-255, rough 0-255, paint 0-255, metal 0-255). Produces map, normalMap and a packed mask (R wall-paint, G rough, B metal) */
  surf(w, h, paint, k = 1.6, tilt) {
    const mk = () => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }); return g; }, A = mk(), H = mk(), M = mk();
    const P = { A, H, M, r(x, y, ww, hh, col, ht, ro, pa = 0, me = 0) { if (col) { A.fillStyle = col; A.fillRect(x, y, ww, hh); } if (ht != null) { H.fillStyle = `rgb(${ht},${ht},${ht})`; H.fillRect(x, y, ww, hh); } if (ro != null) { M.fillStyle = `rgb(${pa},${ro},${me})`; M.fillRect(x, y, ww, hh); } } };
    paint(P, w, h); const src = H.getImageData(0, 0, w, h).data, out = H.createImageData(w, h), o = out.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const q = (i, j) => src[(((y + j + h) % h) * w + (x + i + w) % w) * 4], i = (y * w + x) * 4, dx = (q(-1, 0) - q(1, 0)) * k * w / 1024, dy = (q(0, 1) - q(0, -1)) * k * w / 1024; const l = 1 / Math.hypot(dx, dy, 64); o[i] = 128 + dx * l * 127; o[i + 1] = 128 + dy * l * 127; o[i + 2] = 128 + 64 * l * 127; o[i + 3] = 255; }
    if (tilt) tilt((x, y, ww, hh, nx, ny) => { for (let j = y | 0; j < y + hh && j < h; j++) for (let i = x | 0; i < x + ww && i < w; i++) { const q = (j * w + i) * 4; o[q] += nx; o[q + 1] += ny; } });
    H.putImageData(out, 0, 0); const T = (g, c) => { const t = new THREE.CanvasTexture(g.canvas); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = isTouch ? 4 : 12; t.colorSpace = c ? THREE.SRGBColorSpace : THREE.NoColorSpace; return t; };
    return { map: T(A, 1), normalMap: T(H), roughnessMap: T(M) };
  }
};

/* facade cell kinds: 0 blank wall, 1 window, 2 balcony door, 3 small window. Shared by the texture painter and the 3D detail builder */
const FAC = [[.1, .66, .18], [.08, .8, .06], [.04, .6, .34], [0, 1, 0]].map(([b, w, d], s) => { const r = rng(91 + s * 7); return Array.from({ length: 8 }, (_, j) => Array.from({ length: 8 }, (_, i) => { const k = r(); if (s === 0 && i === 3) return 3; return k < b ? 0 : k < b + w ? 1 : 2; })); });

const Facade = {
  /* window box per style as fractions of a 3 m x 3.2 m cell: x0,y0,w,h (y from the top) */
  box: [[.2, .22, .6, .46], [.27, .16, .46, .62], [.1, .2, .8, .54], [0, .24, 1, .5]],
  paint(s, night) {
    return (P, w, h) => {
      const c = w / 8, r = rng(40 + s), A = P.A, px = c / 128; P.r(0, 0, w, h, night ? '#000' : '#fff', 150, 218, 255);
      if (!night) { for (let i = 0; i < 2600; i++) { const a = r() * .05; A.fillStyle = r() < .5 ? `rgba(60,50,40,${a})` : `rgba(255,255,255,${a})`; A.fillRect(r() * w, r() * h, 4 + r() * 50 * px, 3 + r() * 30 * px); } P.H.globalAlpha = .045; for (let i = 0; i < 40000; i++) { P.H.fillStyle = r() < .5 ? '#000' : '#fff'; P.H.fillRect(r() * w, r() * h, 1 + r() * 2, 1); } P.H.globalAlpha = 1; }
      for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
        const x = i * c, y = j * c, k = FAC[s][j][i], v = r(), lit = r(), warm = ['#ffc777', '#ffdca2', '#e4efff', '#ffb25a', '#ffd48f'][r() * 5 | 0];
        if (!night) { P.r(x, y + c - 7 * px, c, 7 * px, 'rgba(90,82,74,.35)', 185, 215, 255); P.r(x, y + c - 1, c, 2, 'rgba(0,0,0,.35)', 90); if (s === 2 && j % 2 === 0) { A.fillStyle = 'rgba(70,64,60,.35)'; A.fillRect(x, y, c, c * .18); } if (s === 3) { P.r(x, y, c, c * .24, 'rgba(120,120,118,.25)'); P.r(x, y, 2, c, 'rgba(0,0,0,.4)', 70); } if (s === 1) P.r(x, y, c, 5 * px, 'rgba(255,255,255,.35)', 200); }
        if (!k) continue; let [bx, by, bw, bh] = this.box[s]; if (k === 2) { bx = .16; bw = .68; by = .16; bh = .8; } if (k === 3) { bx = .36; bw = .28; by = .2; bh = .22; } const X = x + bx * c, Y = y + by * c, W = bw * c, Hh = bh * c;
        const fr = [['#7d6b58', '#e9e6de', '#5a4a3c'], ['#4d6b52', '#6b4630', '#3f5a6e'], ['#2b2d30', '#c9ccce', '#2b2d30'], ['#8f979c', '#8f979c', '#8f979c']][s][v * 3 | 0], f = s === 3 ? 0 : 5 * px, g = [X + f, Y + f, W - 2 * f, Hh - 2 * f];
        if (night) { if (lit < (s === 3 ? .34 : .4)) { const q = A.createLinearGradient(0, Y, 0, Y + Hh); q.addColorStop(0, warm); q.addColorStop(1, 'rgba(90,60,30,1)'); A.globalAlpha = .35 + r() * .65; A.fillStyle = q; A.fillRect(...g); A.globalAlpha = 1; A.fillStyle = 'rgba(0,0,0,.75)'; const n = s === 3 ? 2 : k === 3 ? 1 : 2; for (let q = 1; q < n + (s === 2 ? 1 : 0); q++) A.fillRect(X + W * q / (n + (s === 2 ? 1 : 0)) - 2, Y, 4 * px, Hh); if (r() < .5) { A.fillStyle = 'rgba(20,12,6,.55)'; A.fillRect(g[0], g[1], g[2] * (.2 + r() * .3), g[3]); } } continue; }
        if (s !== 3) { P.r(X - 7 * px, Y - 7 * px, W + 14 * px, Hh + 14 * px, 'rgba(235,228,214,.8)', 178, 205, 120); }
        P.r(X, Y, W, Hh, fr, 95, 130); const dark = 34 + v * 22 | 0; P.r(...g, `rgb(${dark},${dark + 7},${dark + 11})`, 45, 18, 0, 90);
        const q = A.createLinearGradient(0, Y, 0, Y + Hh); q.addColorStop(0, 'rgba(0,0,0,.55)'); q.addColorStop(.3, 'rgba(0,0,0,0)'); q.addColorStop(1, 'rgba(150,175,190,.22)'); A.fillStyle = q; A.fillRect(...g);
        if (r() < .55) { const cw = g[2] * (.16 + r() * .28), cc = ['rgba(196,178,146,.75)', 'rgba(140,70,60,.6)', 'rgba(210,210,205,.7)', 'rgba(88,104,120,.6)'][r() * 4 | 0]; for (const e of r() < .5 ? [0] : [0, 1]) { const cx = e ? g[0] + g[2] - cw : g[0]; A.fillStyle = cc; A.fillRect(cx, g[1], cw, g[3]); A.fillStyle = 'rgba(0,0,0,.22)'; for (let t = 0; t < cw; t += 7 * px) A.fillRect(cx + t, g[1], 2 * px, g[3]); } }
        const n = s === 3 ? 2 : k === 3 ? 1 : s === 2 ? 3 : 2; for (let t = 1; t < n; t++) P.r(X + W * t / n - 2.5 * px, Y, 5 * px, Hh, fr, 100, 120); if (s !== 3 && k !== 3) P.r(X, Y + Hh * .28, W, 4 * px, fr, 100, 120);
        if (s === 0 && k === 1 && v < .7) for (let t = 0; t < 9; t++) P.r(X + W * (t + .5) / 9, Y, 2 * px, Hh, 'rgba(52,48,46,.9)', 130, 160);
        if (s === 1 && k === 1) for (const e of [-1, 1]) { const sx = e < 0 ? X - W * .42 : X + W * 1.0, sw = W * .42; P.r(sx, Y, sw, Hh, fr, 185, 180); for (let t = 0; t < 12; t++) P.r(sx + 4 * px, Y + Hh * (t + .15) / 12, sw - 8 * px, 3 * px, 'rgba(0,0,0,.35)', 150); }
        if (k !== 2) { P.r(X - 9 * px, Y + Hh + 1, W + 18 * px, 6 * px, 'rgba(225,218,204,.9)', 215, 200, 90); for (let t = 0; t < 5; t++) { const sx = X + r() * W, sl = c * (.08 + r() * .2), z = A.createLinearGradient(0, Y + Hh, 0, Y + Hh + sl); z.addColorStop(0, 'rgba(60,50,42,.28)'); z.addColorStop(1, 'rgba(60,50,42,0)'); A.fillStyle = z; A.fillRect(sx, Y + Hh + 7 * px, (2 + r() * 6) * px, sl); } }
        A.fillStyle = 'rgba(0,0,0,.28)'; A.fillRect(X - 4 * px, Y, W + 8 * px, 5 * px);
        if (k === 2) { A.fillStyle = 'rgba(30,28,26,.8)'; for (let t = 0; t < 12; t++) A.fillRect(x + c * (.06 + t * .078), y + c * .64, 2 * px, c * .3); A.fillRect(x + c * .04, y + c * .62, c * .92, 4 * px); }
      }
    };
  },
  glass(night) {
    return (P, w, h) => { const c = w / 8, r = rng(9), px = c / 128; P.r(0, 0, w, h, night ? '#000' : '#3a4044', 120, 90, 0, 120); for (let j = 0; j < 8; j++) for (let i = 0; i < 16; i++) { const x = i * c / 2, y = j * c, v = r(), l = r(); if (night) { if (l < .42) { P.A.globalAlpha = .25 + r() * .6; P.A.fillStyle = v < .55 ? '#e6f0ff' : '#ffe2b4'; P.A.fillRect(x + 2, y + c * .3, c / 2 - 4, c * .66); P.A.globalAlpha = 1; } continue; }
      const g = 118 + v * 34; P.r(x + 3 * px, y + c * .27, c / 2 - 6 * px, c * .7, `rgb(${g * .82 | 0},${g * .96 | 0},${g * 1.04 | 0})`, 105, 14, 120, 225); P.r(x + 3 * px, y + 4 * px, c / 2 - 6 * px, c * .21, `rgb(${g * .5 | 0},${g * .58 | 0},${g * .62 | 0})`, 112, 42, 120, 190); if (l < .16) { P.A.fillStyle = 'rgba(210,205,195,.35)'; P.A.fillRect(x + 4 * px, y + c * .28, c / 2 - 8 * px, c * (.1 + r() * .4)); } } };
  },
  glassTilt: f => { const r = rng(77), c = TEX / 8; for (let j = 0; j < 8; j++) for (let i = 0; i < 16; i++) f(i * c / 2, j * c, c / 2, c, (r() - .5) * 7, (r() - .5) * 7); }
};

/* ---------- weathering injected into standard materials (world-space, so tiling never shows) ---------- */
function weather(m, kind) {
  m.customProgramCacheKey = () => 'dh' + kind; m.onBeforeCompile = s => {
    s.uniforms.uNoise = U.noise; s.uniforms.uWet = U.wet; s.uniforms.uTime = U.time;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;varying vec3 vWn;uniform float uTime;').replace('#include <project_vertex>', `#include <project_vertex>
      {vec4 q=vec4(transformed,1.);vec3 nn=objectNormal;
      #ifdef USE_INSTANCING
      q=instanceMatrix*q;nn=mat3(instanceMatrix)*nn;
      #endif
      vWp=(modelMatrix*q).xyz;vWn=mat3(modelMatrix)*nn;}`);
    const VA = kind === 'wall' ? 'float vA=vColor.a;' : 'float vA=0.;'; let f = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;varying vec3 vWn;uniform sampler2D uNoise;uniform float uWet;float gR=0.;');
    const wall = `float al=abs(vWn.x)>abs(vWn.z)?vWp.z:vWp.x;vec4 n1=texture2D(uNoise,vec2(al,vWp.y)*.021);vec4 n2=texture2D(uNoise,vec2(al*.22,vWp.y*.017));float st=smoothstep(.5,.85,n2.b)*(.35+.65*n1.r);float top=smoothstep(.72,1.,vA)*smoothstep(.3,.7,n2.g);float low=smoothstep(1.7,0.,vWp.y+n1.g*.9);`;
    const K = {
      wall: `vec4 tm=texture2D(roughnessMap,vRoughnessMapUv);diffuseColor.rgb*=mix(vec3(1.),vColor.rgb,tm.r);${wall}float pm=.35+.65*tm.r;diffuseColor.rgb*=1.-pm*(.2*st+.5*top*(.5+.5*n2.a)+.12*(1.-n1.b));diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(.55,.47,.38),low*.75*pm);diffuseColor.rgb*=.72+.28*smoothstep(0.,2.2,vWp.y);`,
      glass: `vec4 tm=texture2D(roughnessMap,vRoughnessMapUv);diffuseColor.rgb*=mix(vec3(1.),vColor.rgb,tm.r);diffuseColor.rgb*=.75+.25*smoothstep(0.,4.,vWp.y);`,
      plain: `diffuseColor.rgb*=vColor.rgb;if(abs(vWn.y)>.6){vec4 n1=texture2D(uNoise,vWp.xz*.03),n2=texture2D(uNoise,vWp.xz*.21);diffuseColor.rgb*=(.62+.5*n1.r)*(.86+.28*n2.a);diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(.45,.42,.38),smoothstep(.55,.8,n1.g)*.7);gR=-.45*uWet;}else{${wall}diffuseColor.rgb*=(.82+.3*n1.r)*(1.-.3*st)*(1.-.35*low);diffuseColor.rgb*=.94+.12*texture2D(uNoise,vec2(al,vWp.y)*.35).a;}`,
      stone: `diffuseColor.rgb*=vColor.rgb;{vec3 w=abs(normalize(vWn));vec4 a=texture2D(uNoise,vWp.zy*.06)*w.x+texture2D(uNoise,vWp.xz*.06)*w.y+texture2D(uNoise,vWp.xy*.06)*w.z;vec4 b=texture2D(uNoise,vWp.zy*vec2(.5,.45))*w.x+texture2D(uNoise,vWp.xz*.45)*w.y+texture2D(uNoise,vWp.xy*vec2(.5,.45))*w.z;float al=w.x>w.z?vWp.z:vWp.x;float dr=texture2D(uNoise,vec2(al*.35,vWp.y*.02)).b;diffuseColor.rgb*=(.7+.42*a.r)*(.84+.32*b.a);diffuseColor.rgb*=1.-.38*smoothstep(.52,.82,dr)*(1.-w.y);diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(.62,.56,.48),smoothstep(3.,0.,vWp.y)*.6);}`,
      road: `diffuseColor.rgb*=vColor.rgb;{vec4 a=texture2D(uNoise,vWp.xz*.013),b=texture2D(uNoise,vWp.xz*.11),d=texture2D(uNoise,vWp.xz*1.7);float lum=dot(diffuseColor.rgb,vec3(.33));float pt=smoothstep(.22,.42,lum);diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.085),pt*smoothstep(.45,.75,b.b)*.65*(1.-step(.77,vMapUv.x)));diffuseColor.rgb*=(.74+.42*a.r)*(.86+.24*b.g)*(.74+.5*d.a)*(.8+.4*texture2D(uNoise,vWp.xz*vec2(5.3,-5.1)).a);diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.23,.18,.125),smoothstep(.62,.9,a.g)*.35);if(vMapUv.x>.77){vec2 pg=abs(fract(vWp.xz*2.)-.5);float fw=fwidth(vWp.x)+fwidth(vWp.z);diffuseColor.rgb*=1.-.4*smoothstep(.44,.48,max(pg.x,pg.y))*smoothstep(.5,.08,fw);vec2 id=floor(vWp.xz*2.);diffuseColor.rgb*=.86+.2*fract(sin(dot(id,vec2(12.9,78.2)))*437.5);}float pud=smoothstep(.62-.25*uWet,.7,b.r*.6+a.b*.4)*uWet;diffuseColor.rgb*=1.-.45*uWet;gR=-.42*uWet-.4*pud;}`,
      ground: `{vec4 a=texture2D(uNoise,vWp.xz*.0061),b=texture2D(uNoise,vWp.xz*.047),d=texture2D(uNoise,vWp.xz*.9);\n#ifdef USE_COLOR\ndiffuseColor.rgb*=vColor.rgb;\n#endif\ndiffuseColor.rgb*=(.66+.5*a.r)*(.76+.4*b.g)*(.72+.52*d.a);diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(.62,.74,.42),smoothstep(.5,.75,b.r*.5+a.g*.5)*.75);diffuseColor.rgb*=1.-.4*uWet;gR=-.35*uWet;}`
    }[kind];
    f = f.replace('#include <color_fragment>', VA + K).replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor=clamp(roughnessFactor+gR,.04,1.);');
    if (kind === 'road') f = f.replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal=normalize(mix(normal,normalize(vNormal),uWet*.7));');
    s.fragmentShader = f;
  }; return m;
}

/* ---------- foliage: alpha-cut leaf cards with crown normals ---------- */
const Leaves = {
  atlas() {
    return canvasTex(1024, 1024, (g) => {
      const r = rng(21), leaf = (x, y, l, w, a, col) => { g.save(); g.translate(x, y); g.rotate(a); g.fillStyle = col; g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(l * .45, -w, l, 0); g.quadraticCurveTo(l * .45, w, 0, 0); g.fill(); g.strokeStyle = 'rgba(255,255,220,.16)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(0, 0); g.lineTo(l, 0); g.stroke(); g.restore(); };
      for (const q of [0, 1]) { const ox = q * 512 + 256; for (let i = 0; i < 26; i++) { const a = r() * TAU, d = 40 + r() * 165; g.strokeStyle = '#4a3a28'; g.lineWidth = 4; g.beginPath(); g.moveTo(ox, 256); g.lineTo(ox + Math.cos(a) * d, 256 + Math.sin(a) * d); g.stroke(); }
        for (let i = 0; i < 430; i++) { const a = r() * TAU, d = Math.sqrt(r()) * 205, x = ox + Math.cos(a) * d, y = 256 + Math.sin(a) * d, L = 34 + r() * 24, k = r(); leaf(x, y, L, 10 + r() * 7, a + (r() - .5) * 2.2, q && k < .62 ? `hsl(${8 + r() * 14},${78 + r() * 14}%,${42 + r() * 16}%)` : `hsl(${78 + r() * 26},${34 + r() * 20}%,${20 + (i / 430) * 17 + r() * 9}%)`); } }
      g.save(); g.translate(20, 768); g.strokeStyle = '#7d8a45'; g.lineWidth = 9; g.beginPath(); g.moveTo(0, 0); g.lineTo(478, 0); g.stroke(); for (let i = 0; i < 74; i++) { const t = i / 74, L = 190 * Math.sin(Math.PI * (.12 + t * .86)) + 25; for (const s of [-1, 1]) leaf(12 + t * 455, 0, L, 7, s * (1.12 - t * .55), `hsl(${76 + r() * 18},${38 + r() * 14}%,${23 + r() * 15}%)`); } g.restore();
      for (let i = 0; i < 210; i++) { const x = 530 + r() * 370, h = 90 + r() * r() * 340, b = (r() - .5) * 110; g.fillStyle = `hsl(${54 + r() * 34},${32 + r() * 18}%,${26 + r() * 22}%)`; g.beginPath(); g.moveTo(x - 6, 1024); g.quadraticCurveTo(x, 1024 - h * .6, clamp(x + b, 520, 915), 1024 - h); g.quadraticCurveTo(x + 8, 1024 - h * .5, x + 7, 1024); g.fill(); }
      g.fillStyle = '#8f7d68'; g.fillRect(944, 520, 80, 504); for (let i = 0; i < 260; i++) { g.fillStyle = r() < .6 ? 'rgba(40,30,20,.35)' : 'rgba(220,205,180,.22)'; g.fillRect(944 + r() * 80, 520 + r() * 504, 3 + r() * 4, 20 + r() * 60); }
    }, false);
  },
  material(map) { const m = new THREE.MeshStandardMaterial({ map, vertexColors: true, alphaTest: .38, side: THREE.DoubleSide, roughness: .82, metalness: 0, envMapIntensity: .55 }); m.customProgramCacheKey = () => 'dhleaf'; m.onBeforeCompile = s => { s.uniforms.uTime = U.time; s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace('#include <begin_vertex>', '#include <begin_vertex>\n#ifdef USE_INSTANCING\n{float k=max(0.,position.y-2.)*.012;float p=instanceMatrix[3].x*.3+instanceMatrix[3].z*.2;transformed.x+=k*sin(uTime*1.3+p+position.x);transformed.z+=k*cos(uTime*1.1+p+position.z);}\n#endif'); s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n{vec2 dq=fwidth(vMapUv)*1024.;diffuseColor.a*=1.+max(0.,log2(max(dq.x,dq.y)))*.28;vec3 fn=normalize(cross(dFdx(vViewPosition),dFdy(vViewPosition)));diffuseColor.a*=smoothstep(.04,.3,abs(dot(fn,normalize(vViewPosition))));}').replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal=normalize(vNormal);'); }; return m; },
  tree(kind, n, seed) {   // kind: leaf, gul, neem (tall)
    const r = rng(seed), b = new Batch(), bark = [.945, .52], limb = (x, y, z, X, Y, Z, a, c) => { const d = new THREE.Vector3(X - x, Y - y, Z - z).normalize(), u = new THREE.Vector3(1, 0, .01).cross(d).normalize(), v = d.clone().cross(u); let L = -1; for (let i = 0; i <= 6; i++) { const t = i / 6 * TAU, q = u.clone().multiplyScalar(Math.cos(t)).addScaledVector(v, Math.sin(t)), k = b.v(x + q.x * a, y + q.y * a, z + q.z * a, q.x, q.y, q.z, [255, 246, 232], bark[0] + i / 6 * .05, .02); b.v(X + q.x * c, Y + q.y * c, Z + q.z * c, q.x, q.y, q.z, [255, 246, 232], bark[0] + i / 6 * .05, .4); if (i) b.i.push(L, L + 1, k, k, L + 1, k + 1); L = k; } };
    const S = { leaf: [2.5, 3.1, 1.75, 4.9], gul: [2.3, 3.7, 1.25, 4.5], neem: [3.2, 2.3, 2.4, 6.1] }[kind], [th, R, V, cy] = S; limb(0, -.1, 0, .12, th, .05, .26, .17); for (let i = 0; i < 6; i++) { const a = i / 6 * TAU + r(), k = .5 + r() * .3; limb(.12, th - .15, .05, Math.cos(a) * R * k, cy + (r() - .45) * V * .8, Math.sin(a) * R * k, .12, .035); }
    for (let i = 0; i < n; i++) { const a = i * 2.399, f = 1 - 2 * (i + .5) / n, q = Math.sqrt(1 - f * f), rr = .62 + r() * .4, x = Math.cos(a) * q * R * rr, y = f * V * rr, z = Math.sin(a) * q * R * rr, s = R * (.36 + r() * .16); const N = new THREE.Vector3(x / R, y / V * .9 + .35, z / R).normalize(), E = new THREE.Euler(r() * 6, r() * 6, r() * 6), u = new THREE.Vector3(1, 0, 0).applyEuler(E).multiplyScalar(s), v = new THREE.Vector3(0, 1, 0).applyEuler(E).multiplyScalar(s), sh = 120 + 135 * clamp((y / V + 1) * .42 + (rr - .62) * .6, 0, 1), col = [sh, sh, sh * .95], U0 = kind === 'gul' && f > -.15 ? .5 : 0, C = (i, j) => [x + u.x * i + v.x * j, cy + y + u.y * i + v.y * j, z + u.z * i + v.z * j]; b.quad(C(-1, -1), C(1, -1), C(1, 1), C(-1, 1), [N.x, N.y, N.z], col, U0 + .02, .52, U0 + .48, .98); }
    return b.geo();
  },
  palm() { const b = new Batch(), n = 7, P = []; for (let i = 0; i <= n; i++) P.push([Math.sin(i / n * 1.2) * .7, i / n * 7.2, .2 - i / n * .07]); for (let i = 0; i < n; i++) for (let k = 0; k < 8; k++) { const p = (j, a) => { const t = a / 8 * TAU; return [P[j][0] + Math.cos(t) * P[j][2], P[j][1], Math.sin(t) * P[j][2]]; }, t = (k + .5) / 8 * TAU, g = i % 2 ? 235 : 205; b.quad(p(i, k + 1), p(i, k), p(i + 1, k), p(i + 1, k + 1), [Math.cos(t), 0, Math.sin(t)], [g, g, g], .95, .02, .99, .1); }
    for (let i = 0; i < 17; i++) { const a = i * 2.399, e = .9 - (i / 17) * 1.35, c = Math.cos(a), s = Math.sin(a), Q = (t, w) => { const l = t * 3.3, y = 7.2 + Math.sin(e) * l - t * t * 2.1, d = Math.cos(e) * l; return [P[n][0] + c * d - s * w, y - Math.abs(w) * .25, s * d + c * w]; }; for (let k = 0; k < 4; k++) for (const w of [-1, 1]) { const A = Q(k / 4, 0), B = Q((k + 1) / 4, 0), C = Q((k + 1) / 4, w * .85), D = Q(k / 4, w * .85), v = .245, g = 215 + (i % 3) * 18; const u = q => .02 + q / 4 * .46, i0 = b.v(...A, c * .3, .9, s * .3, [g, g, g], u(k), v); b.v(...B, c * .3, .9, s * .3, [g, g, g], u(k + 1), v); b.v(...C, c * .3, .9, s * .3, [g, g, g], u(k + 1), v + w * .19); b.v(...D, c * .3, .9, s * .3, [g, g, g], u(k), v + w * .19); b.i.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3); } } return b.geo(); },
  tuft() { const b = new Batch(); for (let i = 0; i < 3; i++) { const a = i / 3 * Math.PI, c = Math.cos(a) * .55, s = Math.sin(a) * .55; b.quad([-c, 0, -s], [c, 0, s], [c, .62, s], [-c, .62, -s], [0, 1, 0], [255, 255, 255], .52, .01, .89, .43); } return b.geo(); }
};

/* ---------- near-field detail: real balconies, sunshades, AC units, awnings, tanks, poles and wires around the player ---------- */
const Detail = {
  S: 128, cells: new Map(), job: null, done: 0,
  R() { return Post.q(); },
  update(x, z, ms = 3) {
    const S = this.S, cx = Math.floor(x / S), cz = Math.floor(z / S), R = this.R(); if (!R) { for (const k of [...this.cells.keys()]) this.drop(k); return; }
    for (const [k, c] of this.cells) if (Math.abs(c.i - cx) > R + 1 || Math.abs(c.j - cz) > R + 1 || c.ch.dead) this.drop(k);
    const t0 = performance.now(); while (performance.now() - t0 < ms) {
      if (!this.job) { let b = null, bd = 1e9; for (let i = cx - R; i <= cx + R; i++) for (let j = cz - R; j <= cz + R; j++) { const k = i + ',' + j; if (this.cells.has(k)) continue; const ch = World.chunks.get(Math.floor(i / 4) + ',' + Math.floor(j / 4)), d = Math.hypot((i + .5) * S - x, (j + .5) * S - z); if (ch && d < bd) { bd = d; b = [k, i, j, ch]; } } if (!b) { this.done = 1; return; } const c = { i: b[1], j: b[2], ch: b[3], m: [] }; this.cells.set(b[0], c); this.job = this.build(c); this.done = 0; }
      if (this.job.next().done) this.job = null;
    }
  },
  drop(k) { const c = this.cells.get(k); this.cells.delete(k); c.gone = true; for (const m of c.m) { World.scene.remove(m); if (m.isInstancedMesh) m.dispose(); else m.geometry.dispose(); } },
  cyl(b, x, y, z, r, h, col, n = 10) { let L = -1, T = b.v(x, y + h * 1.06, z, 0, 1, 0, col), Q = -1; for (let i = 0; i <= n; i++) { const a = i / n * TAU, c = Math.cos(a), s = Math.sin(a), k = b.v(x + c * r, y, z + s * r, c, 0, s, col); b.v(x + c * r, y + h, z + s * r, c, 0, s, col); const e = b.v(x + c * r, y + h, z + s * r, 0, 1, 0, col); if (i) { b.i.push(k, L, L + 1, k, L + 1, k + 1); b.i.push(T, e, Q); } L = k; Q = e; } },
  *build(c) {
    let b = new Batch(false); const S = this.S, M = World.mats, add = m => { m.matrixAutoUpdate = false; World.scene.add(m); c.m.push(m); }, flush = () => { if (!b.i.length || c.gone) return; const m = new THREE.Mesh(b.geo(), M.plain); m.castShadow = m.receiveShadow = true; add(m); b = new Batch(false); }, wires = [], r = rng(c.i * 7919 + c.j * 104729 + 5), list = c.ch.sub.get(c.i + ',' + c.j) || [], CONC = [196, 189, 178], IRON = [52, 50, 50];
    for (const B of list) {
      const { x, z, hx, hz, h, col, st } = B, C = B.c, D = B.s, U1 = [[C, D], [D, -C], [-C, -D], [-D, C]], N = [[-D, C], [C, D], [D, -C], [-C, -D]], ht = [hz, hx, hz, hx], hu = [hx, hz, hx, hz], fl = Math.max(1, Math.round(h / 3.2)), fh = h / fl, trim = col.map(v => Math.min(255, v * .55 + 105)), dark = col.map(v => v * .72);
      const seed = hash(B.i * 31 + 7, c.i), rail = [IRON, IRON, [178, 178, 176], [120, 74, 48]][seed * 4 | 0];
      for (let k = 0; k < 4; k++) {
        const nx = N[k][0], nz = N[k][1], ux = U1[k][0], uz = U1[k][1], fx = x + nx * ht[k], fz = z + nz * ht[k]; if (World.solidAt(fx + nx * .9, fz + nz * .9, .1, 1)) continue;
        const nu = Math.max(1, Math.round(hu[k] * 2 / 3)), cw = hu[k] * 2 / nu, put = (u, y, o, a, hh, d, cc) => b.box(fx + ux * u + nx * o, y, fz + uz * u + nz * o, a, hh / 2, d, ux, uz, cc);
        if (!B.g) { for (let f = 1; f <= fl; f++) if (st !== 0 || f % 2 === 0 || f === fl) put(0, f * fh - .16, .09, hu[k] + .1, .2, .1, trim); for (const e of [-1, 1]) if (seed > .35) put(e * (hu[k] - .16), 0, .07, .17, h, .08, trim);
          for (let f = B.shop ? 1 : 0; f < fl; f++) { if (b.p.length > 36000) { yield; flush(); } yield; for (let q = 0; q < nu; q++) {
            const kind = FAC[st][(7 - (B.v0 * 8 + f) % 8) % 8][(B.u0 * 8 + q) % 8], u = -hu[k] + (q + .5) * cw, y = f * fh, e = r(); if (!kind) { if (e < .3 && f) put(u, y + 1.2, .16, .4, .56, .16, [214, 213, 208]); continue; }
            const bx = Facade.box[st], W = (kind === 3 ? .16 : bx[2] / 2) * cw, top = y + fh * (1 - (kind === 3 ? .2 : bx[1])) + .1, bot = y + fh * (1 - (kind === 3 ? .42 : bx[1] + bx[3])) - .1;
            if (kind === 2 && f) { const d = .55, w = cw * .48; put(u, y - .06, d, w, .14, d, trim); if (seed < .3) { put(u, y + .08, d * 2 - .05, w, .85, .05, dark); for (const s of [-1, 1]) put(u + s * (w - .04), y + .08, d, .04, .85, d, dark); } else { put(u, y + .92, d * 2 - .05, w, .06, .035, rail); for (let t = 0; t <= 8; t++) put(u + (t / 4 - 1) * (w - .03), y + .08, d * 2 - .05, .014, .86, .014, rail); for (const s of [-1, 1]) { put(u + s * (w - .03), y + .92, d, .03, .06, d, rail); put(u + s * (w - .03), y + .45, d, .012, .03, d, rail); } } if (e < .28) for (let t = 0; t < 4; t++) put(u - w * .6 + t * w * .36, y + .45, d * 2 + .01, w * .13, .5, .012, rgb([0xb8433a, 0xe2d8c0, 0x3d6a8a, 0xd8a23a, 0x6b8a5a, 0xe9e4e0][r() * 6 | 0])); if (e > .72) put(u + w * .6, y + 1.7, .2, .4, .56, .17, [214, 213, 208]); }
            else if (st < 2 || kind === 3) { put(u, top, .27, W + .12, .07, .28, trim); if (e < .16 && f) { put(u + W * .2, bot - .62, .2, .4, .56, .18, [214, 213, 208]); put(u + W * .2 - .09, bot - .56, .385, .2, .4, .005, [92, 94, 96]); } }
            else if (st === 2) { put(u, top, .13, W + .05, .08, .14, dark); for (const s of [-1, 1]) if (seed > .5) put(u + s * (W + .04), bot, .12, .045, top - bot, .13, dark); }
          } }
          if (B.shop) { const m = Math.max(1, Math.round(hu[k] * 2 / 4.5)), w = hu[k] / m; for (let q = 0; q < m; q++) { const u = -hu[k] + (2 * q + 1) * w, e = r(), cc = rgb([0x9a4a34, 0x3f6f8c, 0xd9cfb8, 0x4d7a58, 0xa8a49c, 0xc78a2e][e * 6 | 0]), p = (s, o, y) => [fx + ux * (u + s * w * .94) + nx * o, y, fz + uz * (u + s * w * .94) + nz * o]; if (e < .8) { const A = p(-1, .14, 2.62), E = p(1, .14, 2.62), F = p(1, 1.35, 2.2), G = p(-1, 1.35, 2.2), n = [nx * .33, .94, nz * .33]; b.quad(G, F, E, A, n, cc); b.quad(A, E, F, G, [-n[0], -.94, -n[2]], cc.map(v => v * .6)); put(u, 2.02, 1.36, w * .94, .2, .012, cc.map(v => v * .85)); } put(u, 3.38, .2, w, .1, .2, trim); if (e > .3) { put(u + (e - .5) * w, 0, .75, .35, .45 + e * .5, .28, rgb([0x3a6ea5, 0xb0382c, 0x8c6b45, 0x5d8a3a][e * 17 % 4 | 0])); put(u + (e - .8) * w * 1.4, 0, .7, .24, .3, .24, [206, 178, 120]); } } }
          if (seed > .25) for (const e of [-.62, .62]) put(hu[k] * e, 0, .07, .05, h, .05, [150, 146, 138]);
        }
        put(0, h + .86, 0, hu[k] + .1, .12, .16, trim);
      }
      /* rooftop */ const P = (i, j) => [x + i * hx * C - j * hz * D, z + i * hx * D + j * hz * C];
      if (hx > 2.6 && hz > 2.6) { const [a, d] = P(-.5, .45); b.box(a, h, d, .7, .6, .7, C, D, CONC); this.cyl(b, a, h + 1.2, d, .62, 1.15, seed < .6 ? [30, 31, 34] : [222, 223, 224], 12); if (seed > .55) this.cyl(b, a + C * 1.5, h + 1.2, d + D * 1.5, .62, 1.15, [30, 31, 34], 12); if (seed < .5) for (const [i, j] of [[-.93, -.93], [.93, -.93], [.93, .93], [-.93, .93]]) { const [e, f] = P(i, j); b.box(e, h, f, .16, .85, .16, C, D, CONC); for (const t of [-.09, .09]) b.box(e + t, h + 1.7, f + t, .012, .4, .012, 1, 0, [112, 70, 46]); } const [e, f] = P(.2, -.6); b.box(e, h, f, .03, .55, .03, 1, 0, IRON); b.box(e, h + 1, f, .4, .35, .04, .8, .6, [205, 206, 208]); }
      if (B.g) { const [a, d] = P(.1, .1); b.box(a, h, d, hx * .3, 1.1, hz * .3, C, D, [150, 154, 156]); for (let t = 0; t < 3; t++) { const [e, f] = P(-.6 + t * .5, -.6); b.box(e, h, f, 1, .8, 1, C, D, [196, 198, 198]); } }
      if (b.p.length > 36000) { yield; flush(); }
      yield;
    }
    /* electricity poles and sagging wires along local streets */
    const X0 = c.i * S, Z0 = c.j * S, inside = (x, z) => x >= X0 && x < X0 + S && z >= Z0 && z < Z0 + S; for (const e of c.ch.edges) { if (e.h || e.c < 3 || e.c > 5 || e.len < 24) continue; let pv = null; for (let s = 6; s < e.len - 4; s += 27) { yield; const q = World.sample(e, s), x = q.x - q.dz * (e.hw + .75), z = q.z + q.dx * (e.hw + .75); if (!inside(x, z) || World.solidAt(x, z, .25, 1)) { pv = null; continue; } const n = World.nearRoad(x, z, 14, 1); if (n && n.d < n.e.hw + .3) { pv = null; continue; } b.box(x, 0, z, .13, 4.1, .1, q.dx, q.dz, [168, 164, 154]); b.box(x, 7.5, z, .06, .06, .85, q.dx, q.dz, IRON); b.box(x, 6.7, z, .05, .05, .55, q.dx, q.dz, IRON); if (hash(x | 0, z | 0) < .14) { b.box(x + q.dx * .5, 4.6, z + q.dz * .5, .45, .55, .4, q.dx, q.dz, [116, 124, 120]); b.box(x, 1, z, .3, .5, .22, q.dx, q.dz, [128, 134, 130]); }
      const T = [-.75, -.25, .25, .75].map(o => [x - q.dz * o, 7.66, z + q.dx * o]).concat([[x, 6.4, z], [x, 6.2, z]]); if (pv) T.forEach((t, i) => { const a = pv[i], g = .5 + i * .09; let L = a; for (let k = 1; k <= 7; k++) { const f = k / 7, w = [lerp(a[0], t[0], f), lerp(a[1], t[1], f) - g * 4 * f * (1 - f), lerp(a[2], t[2], f)]; wires.push(...L, ...w); L = w; } }); pv = T; } yield; }
    for (const e of c.ch.edges) { if (e.h || e.c > 4 || e.len < 6) continue; const n = Math.floor(e.len / 2); for (let i = 0; i < n; i++) { if (i % 10 === 9) yield; const q = World.sample(e, (i + .5) * e.len / n); for (const d of [1, -1]) { const x = q.x + q.dz * d * (e.hw + .09), z = q.z - q.dx * d * (e.hw + .09); if (!inside(x, z)) continue; const o = World.nearRoad(x, z, 14, 1); if (o && o.e !== e && o.d < o.e.hw + .25) continue; b.box(x, 0, z, e.len / n / 2 + .02, .085, .1, q.dx, q.dz, e.c <= 2 ? i % 2 ? [40, 40, 42] : [214, 172, 48] : [176, 170, 160]); } } yield; }
    if (c.gone) return; flush(); yield;
    if (wires.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3)); add(new THREE.LineSegments(g, M.wire)); }
    /* grass and weeds */
    const G = []; for (let i = 0; i < 900; i++) { const x = X0 + r() * S, z = Z0 + r() * S, g = World.polyAt(World.gcell, x, z), n = World.nearRoad(x, z, 14, 1); if (i % 25 === 24) yield; if (g ? false : r() > .32) continue; if (n && n.d < n.e.hw + 2.2 || World.solidAt(x, z, .3) || World.polyAt(World.wcell, x, z) || World.hillAt(x, z) > .1) continue; const k = g ? 6 : 1 + (r() * 3 | 0); for (let q = 0; q < k; q++) G.push([x + (q && r() * 2.4 - 1.2), z + (q && r() * 2.4 - 1.2), .3 + r() * .4, r() * 6, g ? 0 : 1]); }
    if (c.gone || !G.length) return; const I = new THREE.InstancedMesh(World.geos.tuft, M.tree, G.length), o = new THREE.Object3D(), cc = new THREE.Color(); yield; if (c.gone) return; for (let i = 0; i < G.length; i++) { if (i % 300 === 299) { yield; if (c.gone) return; } const [x, z, s, y, d] = G[i]; o.position.set(x, 0, z); o.scale.set(s, s * (.6 + r() * .6), s); o.rotation.y = y; o.updateMatrix(); I.setMatrixAt(i, o.matrix); I.setColorAt(i, d ? cc.setRGB(1, .86, .55) : cc.setRGB(.85, 1, .7)); } I.receiveShadow = true; I.boundingSphere = new THREE.Sphere(new THREE.Vector3(X0 + S / 2, 0, Z0 + S / 2), S * .75); add(I);
  }
};

/* ---------- renderer: HDR target, ambient occlusion, bloom, film grade ---------- */
const Post = {
  auto: 0, q() { return Math.max(0, Settings.quality - this.auto); },
  init(R, sky) {
    this.R = R; this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); this.quad.frustumCulled = false; this.qs = new THREE.Scene(); this.qs.add(this.quad);
    const V = 'varying vec2 u;void main(){u=uv;gl_Position=vec4(position.xy,0.,1.);}', mk = (fs, un) => new THREE.ShaderMaterial({ vertexShader: V, fragmentShader: 'varying vec2 u;' + fs, uniforms: Object.fromEntries(Object.entries(un).map(([k, v]) => [k, { value: v }])), depthTest: false, depthWrite: false });
    this.ao = mk(`uniform sampler2D d;uniform vec2 px;uniform vec4 pj;uniform float nr,fr;float Z(vec2 p){float z=texture2D(d,p).x*2.-1.;return 2.*nr*fr/(fr+nr-z*(fr-nr));}vec3 P(vec2 p){float z=Z(p);return vec3((p*2.-1.)*pj.xy*z,-z);}
      void main(){vec2 c0=u+.5*px;vec3 p=P(c0);if(-p.z>170.){gl_FragColor=vec4(1.);return;}vec3 a=P(c0+vec2(px.x,0.))-p,b=p-P(c0-vec2(px.x,0.)),c=P(c0+vec2(0.,px.y))-p,e=p-P(c0-vec2(0.,px.y));vec3 n=normalize(cross(abs(a.z)<abs(b.z)?a:b,abs(c.z)<abs(e.z)?c:e));
      float t=6.2831*fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715)))),o=0.;float rad=1.5;for(int i=0;i<14;i++){float f=(float(i)+.6)/14.,g=t+float(i)*2.39996;vec2 q=vec2(cos(g),sin(g))*f*f*rad/(-p.z)/pj.xy*.5;q*=min(1.,.13/length(q));vec2 s=c0+q;if(s.x<.002||s.x>.998||s.y<.002||s.y>.998)continue;vec3 v=P(s)-p;float l=dot(v,v);o+=max(0.,dot(v,n)-.02-.0016*-p.z)/(l+.06)*smoothstep(rad*rad*2.2,rad*rad*.4,l);}
      float k=clamp(1.-o*.15,0.,1.);gl_FragColor=vec4(mix(k,1.,smoothstep(90.,170.,-p.z)));}`, { d: null, px: new THREE.Vector2(), pj: new THREE.Vector4(), nr: .3, fr: 6000 });
    this.blur = mk('uniform sampler2D t,d;uniform vec2 px;uniform float nr,fr;float Z(vec2 p){float z=texture2D(d,p).x*2.-1.;return 2.*nr*fr/(fr+nr-z*(fr-nr));}void main(){float z=Z(u),s=0.,w=0.;for(int i=-2;i<2;i++)for(int j=-2;j<2;j++){vec2 q=u+(vec2(i,j)+.5)*px;float k=max(.001,1.-abs(Z(q)-z)/(.05*z+.2));s+=texture2D(t,q).r*k;w+=k;}gl_FragColor=vec4(s/w);}', { t: null, d: null, px: new THREE.Vector2(), nr: .3, fr: 6000 });
    /* bloom: light above the white point spreads in proportion to its real HDR brightness, so a street lamp glows far more than a lit window */
    this.down = mk('uniform sampler2D t;uniform vec2 px;uniform float th;void main(){vec3 c=vec3(0.);float w=0.;for(int i=0;i<4;i++){vec2 o=vec2(i%2==0?-1.:1.,i<2?-1.:1.)*px;vec3 s=min(texture2D(t,u+o).rgb,vec3(64.));float k=th>0.?1./(1.+.08*max(s.r,max(s.g,s.b))):1.;c+=s*k;w+=k;}c/=w;if(th>0.){float l=max(c.r,max(c.g,c.b)),kn=th*.35,q=clamp(l-th+kn,0.,2.*kn);c*=max(q*q/(4.*kn),l-th)/max(l,1e-4);}gl_FragColor=vec4(c,1.);}', { t: null, px: new THREE.Vector2(), th: 0 });
    this.up = mk('uniform sampler2D t;uniform vec2 px;uniform float k;void main(){vec3 c=texture2D(t,u).rgb*4.;for(int i=0;i<4;i++){vec2 o=vec2(i%2==0?-1.:1.,i<2?-1.:1.)*px;c+=texture2D(t,u+o).rgb*2.;c+=texture2D(t,u+vec2(o.x,0.)*float(i%2==0?1:1)*(i<2?1.:0.)+vec2(0.,o.y)*(i<2?0.:1.)).rgb;}gl_FragColor=vec4(c/16.*k,1.);}', { t: null, px: new THREE.Vector2(), k: 1 }); this.up.blending = THREE.CustomBlending; this.up.blendSrc = this.up.blendDst = THREE.OneFactor; this.up.transparent = true;
    /* final grade: bloom, split tone (cool shadows, warm lights), vignette, ACES, black point, grain */
    this.fin = mk(`uniform sampler2D t,a,b;uniform float n,hurt,tm,bl;void main(){vec3 c=texture2D(t,u).rgb;float o=texture2D(a,u).r;c*=mix(vec3(o),vec3(1.),smoothstep(1.2,3.,max(c.r,max(c.g,c.b))));c+=texture2D(b,u).rgb*bl;
      float l=dot(c,vec3(.2126,.7152,.0722)),hi=smoothstep(.04,mix(.8,.5,n),l);c=mix(vec3(l),c,mix(.95,1.02,n));vec3 lo=mix(vec3(.95,.985,1.05),vec3(.78,.97,1.2),n),up=mix(vec3(1.035,1.,.95),vec3(1.07,1.,.9),n);c*=mix(lo,up,hi);
      vec2 q=(u-.5)*vec2(1.05,.95);float vg=dot(q,q);c*=mix(1.,.72,smoothstep(.1,.56,vg))*1.12;gl_FragColor=vec4(c,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      vec3 g=gl_FragColor.rgb;float bk=mix(.016,.034,n);g=max(g-bk*(1.-smoothstep(0.,.3,g)*.6),0.)/(1.-bk*.4);g=mix(g,smoothstep(0.,1.,g),mix(.24,.3,n));
      float y=dot(g,vec3(.3,.59,.11)),r1=fract(sin(dot(gl_FragCoord.xy+tm*61.,vec2(12.9898,78.233)))*43758.5453),r2=fract(sin(dot(gl_FragCoord.xy+tm*37.,vec2(39.346,11.135)))*24634.6345);g+=(r1+r2-1.)*mix(.018,.03,n)*(.25+sqrt(max(y,0.)))*(1.-.6*y);gl_FragColor.rgb=g;}`, { t: null, a: null, b: null, n: 0, hurt: 0, tm: 0, bl: 0 });
    this.white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); this.white.needsUpdate = true;
    /* environment light from the sky */ this.pm = new THREE.PMREMGenerator(R); this.es = new THREE.Scene(); const s = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 18), sky.material.clone()); s.material.uniforms = { ...sky.material.uniforms, g: { value: 1 } }; this.es.add(s);
  },
  env(scene, key) { if (key === this.ek) return; this.ek = key; const t = this.pm.fromScene(this.es, .02, .1, 200); scene.environment = t.texture; this.er?.dispose(); this.er = t; },
  size(w, h) {
    for (const t of this.T || []) t.dispose(); this.T = null; if (!this.q()) return; const H = THREE.HalfFloatType, rt = (a, b, o = {}) => new THREE.WebGLRenderTarget(Math.max(1, a | 0), Math.max(1, b | 0), { type: H, depthBuffer: false, ...o });
    this.main = rt(w, h, { depthBuffer: true, samples: isTouch ? 0 : 4 }); this.main.depthTexture = new THREE.DepthTexture(w | 0, h | 0, THREE.UnsignedIntType); this.a0 = rt(w / 2, h / 2, { type: THREE.UnsignedByteType }); this.a1 = rt(w / 2, h / 2, { type: THREE.UnsignedByteType }); this.b = []; for (let i = 1; i <= 6; i++) this.b.push(rt(w >> i, h >> i)); this.T = [this.main, this.a0, this.a1, ...this.b]; this.w = w; this.h = h;
  },
  pass(m, t, keep) { this.quad.material = m; this.R.setRenderTarget(t); const ac = this.R.autoClear; this.R.autoClear = !keep; this.R.render(this.qs, this.cam); this.R.autoClear = ac; },
  render(scene, cam) {
    const R = this.R; if (!this.q()) { R.setRenderTarget(null); R.render(scene, cam); return; } const v = R.getDrawingBufferSize(this.v ||= new THREE.Vector2()); if (!this.T || this.w !== v.x || this.h !== v.y) this.size(v.x, v.y);
    R.setRenderTarget(this.main); R.render(scene, cam); const sm = R.shadowMap.autoUpdate; const u = (m, o) => { for (const k in o) { const q = m.uniforms[k]; if (q.value?.isVector2 && Array.isArray(o[k])) q.value.set(...o[k]); else q.value = o[k]; } return m; }, d = this.main.depthTexture, hi = this.q() > 1; const ty = Math.tan(cam.fov * Math.PI / 360);
    if (hi) { this.ao.uniforms.pj.value.set(ty * cam.aspect, ty, 0, 0); this.pass(u(this.ao, { d, px: [1 / this.w, 1 / this.h] }), this.a0); this.pass(u(this.blur, { t: this.a0.texture, d, px: [2 / this.w, 2 / this.h] }), this.a1); }
    let s = this.main; this.b.forEach((t, i) => { this.pass(u(this.down, { t: s.texture, px: [.5 / s.width, .5 / s.height], th: i ? 0 : lerp(2.4, .95, Game.night) }), t); s = t; }); for (let i = this.b.length - 1; i > 0; i--) { const t = this.b[i]; this.pass(u(this.up, { t: t.texture, px: [1 / t.width, 1 / t.height], k: .86 }), this.b[i - 1], 1); }
    this.pass(u(this.fin, { t: this.main.texture, a: hi ? this.a1.texture : this.white, b: this.b[0].texture, n: Game.night, bl: lerp(.05, .15, Game.night), tm: Game.time % 10 }), null); R.shadowMap.autoUpdate = sm;
  }
};
