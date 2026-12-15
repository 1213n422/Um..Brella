'use strict';
/* =========================================================
   Umbrella Music — 악보에 매달린 음표가 하나씩 떨어져 우산 윗면에서 튕겨 나간다.
   1) COCO-SSD가 우산의 위치(네모 박스)를 찾는다.
   2) 박스 안에서 어두운 픽셀의 맨 윗선을 따서 "우산 윗면 선"을 만든다.
   3) 악보(music)는 배경에 깔리고, 음표(note_1~7)는 각자 자리에 걸려 있다가 랜덤한 때에 떨어진다.
      떨어진 음표는 곧 악보 위쪽에서 다시 내려와 제자리에 걸리고, 시간이 지나면 또 떨어진다.
   키: B 디버그 / D 어두운 영역 모드(화면 전체) / M 마우스 모드 / [ ] 어두움 기준
   ========================================================= */
const $ = s => document.querySelector(s);
const cv = $('#c'), ctx = cv.getContext('2d'), video = $('#v'), hud = $('#hud'), dbg = $('#dbg');
const grab = document.createElement('canvas'), gctx = grab.getContext('2d', { willReadFrequently: true });
const GS = 4;                       // 어두운 영역을 읽을 때 화면을 1/4로 줄인다
const P = { threshold: 70, mode: 'camera', dark: false, debug: false };
const U = { box: null, seen: 0, top: null };   // box: 화면 좌표 {x1,y1,x2,y2}, top: 열마다 우산 윗면의 y (없으면 NaN)
const map = { s: 1, ox: 0, oy: 0 };
let W = 0, H = 0, gw = 0, gh = 0, dpr = 1, model = null, camOK = false, mouse = { x: 0, y: 0 }, clock = 0;
const params = new URLSearchParams(location.search);
if (params.has('mouse')) P.mode = 'mouse';

function resize() {
  dpr = Math.min(devicePixelRatio || 1, 2); W = innerWidth; H = innerHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  gw = Math.ceil(W / GS); gh = Math.ceil(H / GS); grab.width = gw; grab.height = gh;
  U.top = new Float32Array(gw).fill(NaN); mouse.x = W / 2; mouse.y = H * 0.62;
}
addEventListener('resize', resize); resize();
addEventListener('pointermove', e => { mouse.x = e.clientX; mouse.y = e.clientY; });
addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (k === 'b') P.debug = !P.debug;
  if (k === 'd') { P.dark = !P.dark; U.box = null; }
  if (k === 'm') P.mode = P.mode === 'mouse' ? 'camera' : 'mouse';
  if (k === '[') P.threshold = Math.max(20, P.threshold - 8);
  if (k === ']') P.threshold = Math.min(160, P.threshold + 8);
});

/* ---------- 카메라와 모델 ---------- */
async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 1280, height: 720 }, audio: false });
    video.srcObject = stream; await video.play(); camOK = true;
  } catch (e) { camOK = false; P.mode = 'mouse'; }
}
let modelState = 'loading', modelErr = '';
function addScript(src) { return new Promise((ok, no) => { const el = document.createElement('script'); el.src = src; el.onload = ok; el.onerror = () => no(new Error('스크립트를 불러오지 못함: ' + src)); document.head.appendChild(el); }); }
async function loadModel() {
  try {
    if (!window.cocoSsd) {            // jsdelivr가 막혔으면 unpkg로 한 번 더 시도
      await addScript('https://unpkg.com/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
      await addScript('https://unpkg.com/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js');
    }
    model = await Promise.race([cocoSsd.load({ base: 'lite_mobilenet_v2' }), new Promise((_, no) => setTimeout(() => no(new Error('시간 초과 (20초)')), 20000))]);
    modelState = 'ready';
  } catch (e) {
    console.error('[umbrella] 모델 로딩 실패', e); modelErr = String(e.message || e).slice(0, 80);
    modelState = 'failed'; P.dark = true;          // 모델이 없으면 어두운 영역 모드로 자동 전환
  }
}
function updateMap() {
  const vw = video.videoWidth || 1280, vh = video.videoHeight || 720;
  map.s = Math.max(W / vw, H / vh); map.ox = (W - vw * map.s) / 2; map.oy = (H - vh * map.s) / 2; map.vw = vw; map.vh = vh;
}
function setBox(b) {        // b = [x, y, w, h] (영상 좌표) → 화면 좌표(좌우 반전)
  const s = map.s, x1 = W - ((b[0] + b[2]) * s + map.ox), x2 = W - (b[0] * s + map.ox), y1 = b[1] * s + map.oy, y2 = (b[1] + b[3]) * s + map.oy;
  const nb = { x1, y1, x2, y2 };
  if (U.box) for (const k in nb) nb[k] = U.box[k] + (nb[k] - U.box[k]) * 0.5;   // 떨림 줄이기
  U.box = nb;
}
async function detectLoop() {
  if (P.mode === 'camera' && camOK && video.readyState >= 2) {
    if (P.dark) { U.box = { x1: 0, y1: 0, x2: W, y2: H }; U.seen = performance.now(); }
    else if (model) {
      try {
        const res = await model.detect(video, 6, 0.2);
        const u = res.filter(r => r.class === 'umbrella').sort((a, b) => b.score - a.score)[0];
        if (u) { setBox(u.bbox); U.seen = performance.now(); }
      } catch (e) { }
    }
  }
  setTimeout(detectLoop, 110);
}

/* ---------- 우산 윗면 선 ---------- */
function surfaceFromCamera() {
  U.top.fill(NaN);
  const b = U.box; if (!b) { if (U.prev) U.prev.fill(NaN); return; }
  const mx = (b.x2 - b.x1) * 0.04, my = (b.y2 - b.y1) * 0.04;
  const gx0 = clampI((b.x1 - mx) / GS, 0, gw - 1), gx1 = clampI((b.x2 + mx) / GS, 0, gw - 1);
  const gy0 = clampI((b.y1 - my) / GS, 0, gh - 1), gy1 = clampI((b.y2 + my) / GS, 0, gh - 1);
  const w = gx1 - gx0 + 1, h = gy1 - gy0 + 1; if (w < 4 || h < 4) return;
  const d = gctx.getImageData(gx0, gy0, w, h).data, T = P.threshold, raw = new Float32Array(w).fill(NaN);
  for (let x = 0; x < w; x++) for (let y = 0; y < h - 1; y++) {
    const i = (y * w + x) * 4, j = i + w * 4;
    if (lum(d, i) < T && lum(d, j) < T) {                                              // 위에서 처음 만나는 어두운 픽셀
      let run = 0; while (y + run < h && lum(d, ((y + run) * w + x) * 4) < T) run++;
      if (run >= 6) raw[x] = (gy0 + y) * GS;                                           // 어두운 부분이 24px 이상 이어질 때만 우산으로 본다
      break;
    }
  }
  for (let x = 0; x < w; x++) {                                                         // 가운데값으로 튀는 점 없애기
    const v = []; for (let k = -2; k <= 2; k++) { const r = raw[x + k]; if (r === r) v.push(r); }
    if (v.length >= 3) { v.sort((a, c) => a - c); U.top[gx0 + x] = v[v.length >> 1]; }
  }
  if (!P.dark) {   // 우산 박스 안에서는 박스 윗변과 폭으로 둥근 윤곽을 만들고, 어두운 픽셀에서 찾은 선이 그보다 아래(우산 안쪽)로 잡히면 윤곽을 쓴다
    const bw = b.x2 - b.x1, bh = b.y2 - b.y1, cx = (b.x1 + b.x2) / 2, hb = Math.min(bh * 0.9, bw * 0.62);
    for (let c = gx0; c <= gx1; c++) {
      const t = Math.abs((c * GS - cx) / (bw / 2)); if (t >= 1) continue;
      const prior = b.y1 + hb * (1 - Math.pow(1 - Math.pow(t, 2.4), 1 / 2.4)), cur = U.top[c];
      U.top[c] = cur === cur ? Math.min(cur, prior) : prior;
    }
  }
  if (!U.prev || U.prev.length !== gw) U.prev = new Float32Array(gw).fill(NaN);   // 프레임 사이 떨림 줄이기
  for (let c = 0; c < gw; c++) { const n = U.top[c], o = U.prev[c]; U.top[c] = (n === n && o === o) ? o + (n - o) * 0.6 : n; U.prev[c] = U.top[c]; }
}
const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
const clampI = (v, a, b) => Math.max(a, Math.min(b, Math.round(v)));
function surfaceFromMouse() {            // 카메라가 없을 때 쓰는 가짜 우산(반원)
  U.top.fill(NaN);
  const a = Math.min(W, H) * 0.2, hgt = a * 0.55;
  for (let c = 0; c < gw; c++) { const t = (c * GS - mouse.x) / a; if (Math.abs(t) < 1) U.top[c] = mouse.y - hgt * Math.sqrt(1 - t * t); }
  U.dome = { x: mouse.x, y: mouse.y, a, h: hgt };
}
function topAt(x) { const c = Math.floor(x / GS); return c >= 0 && c < gw ? U.top[c] : NaN; }
function normalAt(x) {                   // 윗면의 기울기 → 위쪽을 향한 법선
  const c = Math.floor(x / GS), a = U.top[c - 2], b = U.top[c + 2];
  const m = (a === a && b === b) ? (b - a) / (4 * GS) : 0, l = Math.hypot(m, 1);
  return [m / l, -1 / l];
}

/* ---------- 악보와 음표 ----------
   이미지는 music.png, note_1.png ~ note_7.png (왼쪽부터 순서대로). 전부 같은 크기의 화면(1920×1080)에 그려진 그림이고,
   음표는 악보 위에서 제자리에 놓인 위치 그대로 걸린다. 파일은 sketch.js와 같은 폴더(또는 img/, images/ 폴더)에 둔다. 확장자는 .png/.PNG 모두 된다. */
const HINT = '우산을 펼쳐 보세요.';     // 처음 안내 문구
/* 테마: 배경 그림 하나 + 번호가 붙은 조각들(왼쪽부터 차례대로). 새 테마는 여기에 한 줄 추가하면 된다. */
const THEMES = [
  { name: '악보', bg: 'music', item: 'note_', count: 7, sound: 'song', hang: [0.6, 3.2], gap: 0.4,
    boxes: [[280,78,330,232],[451,109,527,263],[632,8,797,191],[991,82,1042,202],[1169,83,1216,223],[1411,43,1477,169],[1667,89,1812,247]] },
  { name: '목걸이', bg: 'string', item: 'bead_', count: 18, sound: 'bead', hang: [1.5, 7], gap: 0.3, dy: -45,   // dy: 그림 전체를 위/아래로 옮기는 값 (그림 기준 픽셀, 마이너스 = 위로)
   
    boxes: [[81,90,192,192],[206,125,263,204],[268,134,325,209],[330,141,387,215],[397,138,508,232],[517,157,648,238],[662,173,743,244],[746,182,827,251],[833,182,915,251],[929,194,1091,256],[1102,163,1214,269],[1218,173,1301,242],[1306,166,1388,239],[1391,147,1499,246],[1508,141,1563,216],[1566,125,1623,204],[1629,110,1686,190],[1700,77,1832,162]] },
  { name: '시험지', bg: 'paper', files: ['check_1', 'check_2', 'cross_1', 'cross_2', 'cross_3', 'cross_4', 'cross_5', 'triangle'], count: 8, free: true, bgOnTop: true,
    sound: 'pencil', hang: [1, 1], gap: 0, rate: [0.3, 0.8], margin: 170, zone: [183, 1701],
    boxes: [[255,367,374,500],[1192,620,1312,750],[640,294,779,419],[1537,382,1660,512],[125,784,263,964],[709,718,858,883],[1482,777,1605,924],[993,350,1142,486]] },   // boxes: 각 그림에서 조각이 있는 위치 (파일을 더블클릭으로 열어도 동작하도록 미리 적어 둔 값)   // free: 자리가 없고 시험지 폭 안에서 위에서 아래로 계속 떨어진다 / bgOnTop: 시험지를 맨 위에 그려서 그 밑에서 나오는 것처럼 보인다 / rate: 떨어지는 간격(초) / margin: 종이 가장자리에서 더 안쪽으로 들이는 여백(그림 기준 px, 클수록 가운데로만 떨어진다)
];
let TH = THEMES[0], themeIdx = 0, loadToken = 0;
const NOTE_SCALE = 1;               // 음표 크기 배율 (1 = 그림 그대로, 화면 가로에 맞춰 같이 커지고 작아진다)
let HANG_TIME = TH.hang, RELEASE_GAP = TH.gap;   // 한 번 걸린 조각이 떨어지기까지 걸리는 시간(초)의 범위 / 연달아 떨어질 때 최소 간격(초)
const PATHS = ['', 'img/', 'images/'], EXTS = ['.png', '.PNG'];
function loadImage(base) {
  return new Promise(done => {
    const tries = []; for (const p of PATHS) for (const e of EXTS) tries.push(p + base + e);
    let i = 0;
    (function next() { if (i >= tries.length) return done(null); const im = new Image(); im.onload = () => done(im); im.onerror = next; im.src = tries[i++]; })();
  });
}
let music = null, FW = 1920, scoreState = 'loading';   // music = 지금 테마의 배경 그림
const slots = [], stats = { releases: 0, bounces: 0, returns: 0 };
function makeSlot(im, idx) {              // 화면 크기 그림에서 음표가 있는 부분만 잘라 내고, 그 위치를 자리로 기억한다
  const W0 = im.naturalWidth, H0 = im.naturalHeight;
  let x0 = W0, y0 = H0, x1 = -1, y1 = -1;
  try {                                   // 파일을 더블클릭(file://)으로 열면 픽셀을 읽을 수 없어서 아래 기본 위치를 쓴다
    const c = document.createElement('canvas'); c.width = W0; c.height = H0;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0);
    const d = x.getImageData(0, 0, W0, H0).data, B = 4, bw = Math.ceil(W0 / B), bh = Math.ceil(H0 / B), occ = new Uint8Array(bw * bh);
    for (let y = 0; y < H0; y++) for (let xx = 0; xx < W0; xx++) if (d[(y * W0 + xx) * 4 + 3] > 24) occ[((y / B) | 0) * bw + ((xx / B) | 0)] = 1;
    let best = null, seen = new Uint8Array(bw * bh);            // 가장 큰 덩어리만 조각으로 본다 (그림 구석에 남은 작은 점은 무시)
    for (let i = 0; i < occ.length; i++) if (occ[i] && !seen[i]) {
      const st = [i]; seen[i] = 1; let cnt = 0, bx0 = bw, by0 = bh, bx1 = -1, by1 = -1;
      while (st.length) { const p = st.pop(), px = p % bw, py = (p / bw) | 0; cnt++; if (px < bx0) bx0 = px; if (px > bx1) bx1 = px; if (py < by0) by0 = py; if (py > by1) by1 = py;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = px + dx, ny = py + dy; if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue; const q = ny * bw + nx; if (occ[q] && !seen[q]) { seen[q] = 1; st.push(q); } } }
      if (!best || cnt > best.cnt) best = { cnt, bx0, by0, bx1, by1 };
    }
    if (best) for (let y = best.by0 * B; y < Math.min(H0, (best.by1 + 1) * B); y++) for (let xx = best.bx0 * B; xx < Math.min(W0, (best.bx1 + 1) * B); xx++) if (d[(y * W0 + xx) * 4 + 3] > 24) { if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  } catch (e) { const b = TH.boxes && TH.boxes[idx]; if (b) { x0 = b[0]; y0 = b[1]; x1 = b[2]; y1 = b[3]; } else if (TH.free && W0 < 1000) { x0 = 0; y0 = 0; x1 = W0 - 1; y1 = H0 - 1; } }   // 위치를 못 읽을 때: 작게 잘린 그림이면 그림 전체를 그대로 쓰고, 화면 크기(1920) 그림이면 쓰지 않는다 (그러면 엉뚱한 곳에서 떨어지고 소리도 먼저 난다)
  if (x1 < 0) { readFail = true; return null; }
  x0 = Math.max(0, x0 - 3); y0 = Math.max(0, y0 - 3); x1 = Math.min(W0 - 1, x1 + 3); y1 = Math.min(H0 - 1, y1 + 3);
  const spr = document.createElement('canvas'); spr.width = x1 - x0 + 1; spr.height = y1 - y0 + 1; spr.getContext('2d').drawImage(im, -x0, -y0);
  return { id: idx + 1, name: (TH.files || [])[idx] || '', spr, fx: (x0 + x1) / 2, fy: (y0 + y1) / 2 + (TH.dy || 0), w: spr.width, h: spr.height, state: TH.free ? 'free' : 'hung', t: 1 + Math.random() * 3, e: 1, phase: Math.random() * 6.28, ang: 0 };
}
let readFail = false, ZONE = [0, 1920], spawnT = 0;
function detectZone(im, th) {                            // 시험지 그림에서 "위에서 아래로 떨어져도 계속 종이 위인" 가로 범위를 찾는다 (기울어진 양옆 가장자리 안쪽 + 여백)
  const mg = th.margin || 0;
  try {
    const c = document.createElement('canvas'), w = Math.round(im.naturalWidth / 4), h = Math.round(im.naturalHeight / 4); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, w, h); const d = x.getImageData(0, 0, w, h).data;
    const L = new Array(h).fill(-1), R = new Array(h).fill(-1); let bottom = 0;
    for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) if (d[(y * w + xx) * 4 + 3] > 24) { if (L[y] < 0) L[y] = xx; R[y] = xx; bottom = y; }
    let lo = 0, hi = w;
    for (let y = 0; y <= bottom * 0.7; y++) if (L[y] >= 0) { lo = Math.max(lo, L[y]); hi = Math.min(hi, R[y] + 1); }   // 윗부분 모든 줄에서 종이가 있는 안쪽 범위
    if (hi > lo) return [lo * 4 + mg, hi * 4 - mg];
  } catch (e) { }
  const z = th.zone || [im.naturalWidth * 0.1, im.naturalWidth * 0.88]; return [z[0] + mg, z[1] - mg];
}
function spawnFree(dt) {                                 // 시험지 테마: 화면 위 바깥에서 시험지 폭 안의 아무 곳에서나 떨어뜨린다
  if (!TH.free || scoreState !== 'ready' || !slots.length || drops.length > 16) return;
  spawnT -= dt; if (spawnT > 0) return;
  spawnT = TH.rate[0] + Math.random() * (TH.rate[1] - TH.rate[0]);
  const n = slots[Math.floor(Math.random() * slots.length)], k = frameScale(), s = k * NOTE_SCALE, w = n.w * s, h = n.h * s;
  const a = ZONE[0] * k + w / 2 + 8, b = ZONE[1] * k - w / 2 - 8, x = a < b ? a + Math.random() * (b - a) : (ZONE[0] + ZONE[1]) * k / 2;
  drops.push({ x, y: -h * 0.6 - 6, vx: (Math.random() - .5) * 40, vy: 40, vmax: 380 + Math.random() * 190, bounced: false, life: 1,
    note: null, name: n.name, spr: n.spr, w, h, r: h * 0.48, rot: (Math.random() - .5) * 0.16, spin: (Math.random() - .5) * 0.08 });   // 오답처럼 보이도록 거의 돌지 않는다 (±5° 안팎)
}
async function loadScore() {
  const tok = ++loadToken, th = TH;
  scoreState = 'loading'; readFail = false; slots.length = 0; drops.length = 0; splash.length = 0; music = null;
  const bg = await loadImage(th.bg);
  const imgs = await Promise.all(Array.from({ length: th.count }, (_, i) => loadImage(th.files ? th.files[i] : th.item + (i + 1))));
  if (tok !== loadToken) return;                          // 그 사이에 다른 테마로 바뀌었다
  music = bg; if (bg) { FW = bg.naturalWidth; ZONE = detectZone(bg, th); spawnT = 0.4; }
  imgs.forEach((im, i) => { if (im) { const s = makeSlot(im, i); if (s) slots.push(s); } });
  scoreState = music && slots.length ? 'ready' : 'failed';
}
function setTheme(i) {
  themeIdx = (i + THEMES.length) % THEMES.length; TH = THEMES[themeIdx]; HANG_TIME = TH.hang; RELEASE_GAP = TH.gap;
  loadScore(); const t = $('#tname'); t.textContent = TH.name; t.classList.remove('show'); void t.offsetWidth; t.classList.add('show');
}
const frameScale = () => W / FW;                          // 악보 그림은 화면 가로에 맞추고, 위쪽에 붙인다
const easeOutBack = t => { const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
let lastRelease = -9;

function releaseNote(n) {                                // 걸려 있던 음표가 떨어진다
  const s = frameScale() * NOTE_SCALE, w = n.w * s, h = n.h * s;
  drops.push({ x: n.fx * frameScale(), y: n.fy * frameScale(), vx: (Math.random() - .5) * 50, vy: 30, vmax: 520 + Math.random() * 200, bounced: false, life: 1,
    note: n, spr: n.spr, w, h, r: h * 0.5 * 0.9, rot: n.ang, spin: (Math.random() - .5) * 0.9 });
  n.state = 'fall'; lastRelease = clock; stats.releases++;
}
function updateSlots(dt) {
  for (const n of slots) {
    if (n.state === 'hung') {
      n.t -= dt;
      if (n.t <= 0) { if (clock - lastRelease < RELEASE_GAP) n.t = 0.15 + Math.random() * 0.4; else { n.state = 'shake'; n.t = 0.5; } }   // 다른 음표와 겹치지 않게 조금 미룬다
    } else if (n.state === 'shake') { n.t -= dt; if (n.t <= 0) releaseNote(n); }
    else if (n.state === 'away') { n.t -= dt; if (n.t <= 0) { n.state = 'enter'; n.e = 0; } }
    else if (n.state === 'enter') { n.e += dt / 0.6; if (n.e >= 1) { n.e = 1; n.state = 'hung'; n.t = HANG_TIME[0] + Math.random() * (HANG_TIME[1] - HANG_TIME[0]); stats.returns++; } }
  }
}
function drawScore() {
  if (!music) return;
  ctx.drawImage(music, 0, (TH.dy || 0) * frameScale(), FW * frameScale(), music.naturalHeight * frameScale());
}
function drawHungNotes() {                               // 악보에 걸려 있는 음표 (살짝 흔들리다가, 떨어지기 직전에 크게 떤다)
  const k = frameScale(), s = k * NOTE_SCALE;
  for (const n of slots) {
    if (n.state === 'fall' || n.state === 'away' || n.state === 'free') continue;
    let x = n.fx * k, y = n.fy * k, ang = Math.sin(clock * 1.4 + n.phase) * 0.022;
    if (n.state === 'shake') { const p = 1 - n.t / 0.5; ang = Math.sin(clock * 42) * (0.05 + 0.1 * p); x += Math.sin(clock * 57) * 2.2 * p; }
    if (n.state === 'enter') {                           // 화면 위에서 내려와 제자리에 걸린다
      const top = -n.h * s * 0.5 - 24, f = easeOutBack(Math.min(1, n.e));
      y = top + (y - top) * f; ang = Math.sin(n.e * 9) * 0.12 * (1 - n.e);
    }
    n.ang = ang;
    ctx.save(); ctx.translate(x, y); ctx.rotate(ang); ctx.drawImage(n.spr, -n.w * s / 2, -n.h * s / 2, n.w * s, n.h * s); ctx.restore();
  }
}


/* ---------- 소리: 음표가 우산에 튕길 때마다 멜로디의 다음 음이 난다 ----------
   노래를 골라 두면 튕길 때마다 다음 음이 나고, 끝나면 처음부터 반복된다. */
const SONGS = {                                          // 숫자는 MIDI 음 번호 (72 = 높은 도, 74 = 레, 76 = 미, 77 = 파, 79 = 솔, 81 = 라)
  별: [72,72,79,79,81,81,79, 77,77,76,76,74,74,72, 79,79,77,77,76,76,74, 79,79,77,77,76,76,74, 72,72,79,79,81,81,79, 77,77,76,76,74,74,72],   // 반짝반짝 작은 별
  학교종: [79,79,81,81,79,79,76, 79,79,76,76,74, 79,79,81,81,79,79,76, 79,76,74,76,72],                                                   // 학교종이 땡땡땡
  나비야: [79,76,76, 77,74,74, 72,74,76,77,79,79,79, 79,76,76, 77,74,74, 72,76,79,79,76],                                                   // 나비야
};
const PLAYLIST = ['별', '학교종', '나비야'];               // 이 순서대로 한 곡씩 이어서 나오고, 마지막 곡이 끝나면 처음부터 반복된다
let songIdx = 0;
let AC = null, master = null, melodyIdx = 0;
function audioInit() {
  try {
    if (!AC) { AC = new (window.AudioContext || window.webkitAudioContext)(); master = AC.createGain(); master.gain.value = 0.55;
      const comp = AC.createDynamicsCompressor(); master.connect(comp); comp.connect(AC.destination); }
    if (AC.state !== 'running') AC.resume();
  } catch (e) { }
}
['pointerdown', 'mousedown', 'click', 'keydown', 'touchstart', 'touchend'].forEach(ev => addEventListener(ev, audioInit, { passive: true, capture: true }));
const soundBtn = document.getElementById('sound');
function syncSound() { if (soundBtn) soundBtn.style.display = (AC && AC.state === 'running') ? 'none' : 'block'; }
setInterval(syncSound, 300);
if (soundBtn) soundBtn.addEventListener('click', () => { audioInit(); setTimeout(() => playNote(72), 120); });
function playNote(midi, at) {                                // 맑은 '띵' 소리 (사인 + 배음, 빠르게 울렸다가 길게 사라진다)
  if (!AC || AC.state !== 'running') return;
  const t = Math.max(at || 0, AC.currentTime), f = 440 * Math.pow(2, (midi - 69) / 12), g = AC.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
  g.connect(master);
  [[1, 'sine', 1], [2, 'sine', 0.28], [3, 'triangle', 0.1], [4.01, 'sine', 0.06]].forEach(([m, type, a]) => {
    const o = AC.createOscillator(), og = AC.createGain(); o.type = type; o.frequency.value = f * m; og.gain.value = a;
    o.connect(og); og.connect(g); o.start(t); o.stop(t + 1);
  });
}
const BEAT = 0.3;                                        // 박자 간격(초). 작을수록 곡이 빨라진다
let lastBeat = 0;
function playBead() {                                   // 맑은 비즈 소리: 높이·길이·세기가 매번 조금씩 다르다
  if (!AC || AC.state !== 'running') return;
  const t = AC.currentTime, scale = [1, 9/8, 5/4, 3/2, 5/3], f = 1700 * scale[Math.floor(Math.random() * scale.length)] * (1 + (Math.random() - .5) * 0.06) * (Math.random() < 0.3 ? 2 : 1);
  const dur = 0.25 + Math.random() * 0.45, vol = 0.18 + Math.random() * 0.22, g = AC.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); g.connect(master);
  [[1, 1], [2.76, 0.35], [5.4, 0.12]].forEach(([m, a]) => {
    const o = AC.createOscillator(), og = AC.createGain(); o.type = 'sine'; o.frequency.value = f * m * (1 + (Math.random() - .5) * 0.004); og.gain.value = a;
    o.connect(og); og.connect(g); o.start(t); o.stop(t + dur + 0.05);
  });
}
/* ---------- 시험지 소리: pencil_1~3.mp3 (연필로 긋는 소리) 중 하나를 랜덤으로, sigh.mp3 (한숨)은 가끔 ----------
   mp3 파일은 sketch.js와 같은 폴더(또는 sound/, sounds/, audio/, img/, images/)에 둔다. 재생 속도와 크기를 매번 조금씩 달리해서 소리가 조금씩 다르게 난다. */
const SOUND_PATHS = ['', 'sound/', 'sounds/', 'audio/', 'img/', 'images/'];
const sfx = { pencil: [], sigh: null };
let lastSigh = -99, lastPencil = -9;
function loadAudio(base) {
  return new Promise(done => {
    const tries = []; for (const p of SOUND_PATHS) tries.push(p + base + '.mp3');
    let i = 0;
    (function next() {
      if (i >= tries.length) return done(null);
      const a = new Audio(); a.preload = 'auto'; let fin = false;
      const ok = () => { if (!fin) { fin = true; done(a); } }, no = () => { if (!fin) { fin = true; next(); } };
      a.addEventListener('loadeddata', ok); a.addEventListener('canplaythrough', ok); a.addEventListener('error', no); a.src = tries[i++]; a.load();
    })();
  });
}
async function loadSounds() {
  const ps = await Promise.all([1, 2, 3].map(i => loadAudio('pencil_' + i)));
  sfx.pencil = ps.filter(Boolean); sfx.sigh = await loadAudio('sigh');
}
function playClip(a, vol, rate, maxSec) {                // 같은 소리가 겹쳐도 되도록 복제해서 재생한다
  if (!a) return;
  const c = a.cloneNode(true); c.volume = Math.max(0, Math.min(1, vol)); c.playbackRate = rate; c.preservesPitch = false; c.mozPreservesPitch = false; c.webkitPreservesPitch = false;
  const p = c.play(); if (p && p.catch) p.catch(() => { });
  if (maxSec) setTimeout(() => { try { c.pause(); } catch (e) { } }, maxSec * 1000);
}
function playPencil(name) {                              // 닿을 때마다 연필 소리 하나 (빠르게 연달아 닿으면 일부는 건너뛴다)
  if (!sfx.pencil.length || clock - lastPencil < 0.07) return;
  lastPencil = clock;
  playClip(sfx.pencil[Math.floor(Math.random() * sfx.pencil.length)], 0.65 + Math.random() * 0.35, 0.9 + Math.random() * 0.25, 1.6);
  const p = /^cross/.test(name) ? 0.14 : 0.03;           // 오답(X)이 닿았을 때 가끔 한숨 (한 번 나면 8초 동안은 안 나온다)
  if (sfx.sigh && clock - lastSigh > 8 && Math.random() < p) { lastSigh = clock; setTimeout(() => playClip(sfx.sigh, 0.7, 0.95 + Math.random() * 0.1), 250); }
}
function playNext() {                                    // 튕긴 순간이 아니라 가장 가까운 박자에 맞춰 소리를 낸다 → 불규칙하게 튕겨도 곡처럼 들린다
  if (!AC || AC.state !== 'running') return false;
  const now = AC.currentTime;
  let tb = Math.ceil(now / BEAT) * BEAT; if (tb < now + 0.02) tb += BEAT;
  if (tb <= lastBeat + 1e-3) tb = lastBeat + BEAT;       // 같은 박자에 두 음이 겹치지 않게 다음 박자로 민다
  if (tb - now > 0.5) return false;                      // 너무 밀리면 이번 음은 건너뛴다 (멜로디도 넘어가지 않는다)
  if (now - lastBeat > 6) melodyIdx = 0;                 // 6초 넘게 조용했으면 곡을 처음부터 다시 시작한다
  lastBeat = tb; const song = SONGS[PLAYLIST[songIdx]];
  playNote(song[melodyIdx++], tb);
  if (melodyIdx >= song.length) { melodyIdx = 0; songIdx = (songIdx + 1) % PLAYLIST.length; }   // 곡이 끝나면 다음 곡으로
  return true;
}

/* ---------- 떨어지는 음표 ---------- */
const drops = [], splash = [];
function contact(d, x, yb) {         // 조각 아래쪽 폭(양끝 포함)에서 가장 먼저 우산 면에 닿는 지점을 찾는다 (yb = 조각의 맨 아래 y)
  const hw = d.w * 0.42; let best = null;
  for (let i = -2; i <= 2; i++) { const sx = x + hw * i / 2, ts = topAt(sx); if (ts === ts && yb >= ts && (!best || ts < best.ts)) best = { ts, sx }; }
  return best;
}
function hit(d, x, y, nx) {          // 윗면에 닿으면 반드시 튕긴다 (x = 조각 가운데, y = 닿은 면의 높이, nx = 닿은 지점)
  const n = normalAt(nx == null ? x : nx); let vn = d.vx * n[0] + d.vy * n[1];
  if (vn > 0) vn = 0;
  const e = 0.7;                                         // 튕기는 세기 (0~1)
  const cx = U.box ? (U.box.x1 + U.box.x2) / 2 : (U.dome ? U.dome.x : x), away = Math.max(-1, Math.min(1, (x - cx) / 70));   // 우산 가운데에서 바깥쪽으로 밀어낸다
  d.vx = (d.vx - (1 + e) * vn * n[0]) * 0.95 + away * 170 + (Math.random() - .5) * 120;
  d.vy = (d.vy - (1 + e) * vn * n[1]) * 0.95;
  d.x = x; d.y = y - d.r - 1; d.bounced = true; d.life = 1; if (TH.sound === 'bead') playBead(); else if (TH.sound === 'pencil') playPencil(d.name || ''); else if (!d.played) { d.played = true; playNext(); }   // 음표는 첫 튕김에서만 노래의 다음 음이, 비즈는 닿을 때마다 소리가 난다
   d.spin = (Math.random() - .5) * (TH.free ? 0.3 : 7); stats.bounces++;
  for (let i = 0; i < 4; i++) splash.push({ x, y: y - 1, vx: n[0] * 160 + (Math.random() - .5) * 200, vy: n[1] * (80 + Math.random() * 200), life: 0.3 + Math.random() * 0.25 });
  return false;
}
function updateRain(dt) {
  for (let i = drops.length - 1; i >= 0; i--) {
    const d = drops[i];
    if (d.bounced) d.vy += 1500 * dt; else d.vy = Math.min(d.vmax, d.vy + 1400 * dt);
    d.rot += d.spin * dt;
    const r = d.r, ox = d.x, oy = d.y + r; d.x += d.vx * dt; d.y += d.vy * dt;
    const py0 = d.y + r; 
    if (d.vy >= 0) {                                   // 우산을 납작한 면으로 보고, 조각의 아래쪽 "폭 전체"가 그 면 안으로 들어오지 못하게 막는다
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(py0 - oy), Math.abs(d.x - ox)) / 4));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps, x = ox + (d.x - ox) * t, y = oy + (py0 - oy) * t, c = contact(d, x, y);
        if (c) { hit(d, x, c.ts, c.sx); break; }
      }
    }
    if (d.bounced) d.age = (d.age || 0) + dt;                                   // 화면 안에서는 사라지지 않고, 화면 밖으로 나가야 악보로 돌아간다 (너무 오래 남으면 안전장치로만 정리)
    if (d.y > H + 120 || d.x < -200 || d.x > W + 200 || (d.age || 0) > 30) {
      if (d.note) { d.note.state = 'away'; d.note.t = 0.2 + Math.random() * 0.8; d.note.ang = 0; }   // 곧 악보 위쪽에서 다시 내려온다
      drops.splice(i, 1);
    }
  }
  for (let i = splash.length - 1; i >= 0; i--) {
    const s = splash[i]; s.vy += 1400 * dt; s.x += s.vx * dt; s.y += s.vy * dt; s.life -= dt;
    const ts = topAt(s.x);
    if (s.life <= 0 || (ts === ts && s.y > ts + 3 && s.vy > 0)) splash.splice(i, 1);
  }
}
function drawRain() {
  for (const d of drops) {
    ctx.globalAlpha = 1;
    ctx.save(); ctx.translate(d.x, d.y); ctx.rotate(d.rot); ctx.drawImage(d.spr, -d.w / 2, -d.h / 2, d.w, d.h); ctx.restore();
  }
  ctx.fillStyle = 'rgba(30,30,30,.8)';
  for (const s of splash) { ctx.globalAlpha = Math.max(0, s.life * 2.2); ctx.fillRect(s.x - 1.5, s.y - 1.5, 3, 3); }
  ctx.globalAlpha = 1;
}


/* ---------- 사진 찍기 · 모아보기 (사이트 안에서만 보관, 새로고침하면 사라진다) ---------- */
const photos = [];                                    // 찍은 사진(캔버스), 최근 것이 맨 뒤
const shotBtn = $('#shot'), stackEl = $('#stack'), countEl = $('#count'), flashEl = $('#flash'), gal = $('#gallery'), grid = $('#grid'), big = $('#big');
let counting = false;
function startShot() {
  if (counting) return; counting = true; shotBtn.classList.add('busy');
  let n = 3;
  (function tick() {
    if (n === 0) { takePhoto(); counting = false; shotBtn.classList.remove('busy'); return; }
    countEl.textContent = n; countEl.classList.remove('pop'); void countEl.offsetWidth; countEl.classList.add('pop');
    n--; setTimeout(tick, 1000);
  })();
}
function takePhoto() {                                // 지금 화면(카메라 + 악보 + 음표)을 그대로 복사해 둔다
  const k = Math.min(1, 1280 / cv.width), c = document.createElement('canvas'); c.width = Math.round(cv.width * k); c.height = Math.round(cv.height * k);
  c.getContext('2d').drawImage(cv, 0, 0, c.width, c.height);
  photos.push(c); flashEl.classList.remove('go'); void flashEl.offsetWidth; flashEl.classList.add('go');
  renderStack(true);
}
function thumb(src) { const c = document.createElement('canvas'); c.width = 360; c.height = Math.round(360 * src.height / src.width); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return c; }
function renderStack(isNew) {
  stackEl.classList.toggle('on', photos.length > 0);
  stackEl.innerHTML = '';
  const top = photos.slice(-4);                       // 최근 4장만 쌓아서 보여 준다 (맨 위가 가장 최근)
  top.forEach((p, i) => {
    const im = thumb(p), k = top.length - 1 - i;      // k = 0이 맨 위
    im.style.transform = `translate(${-k * 7}px, ${-k * 6}px) rotate(${k ? (k % 2 ? -1 : 1) * (2 + k) : 0}deg)`;
    im.style.zIndex = 10 - k; if (isNew && k === 0) im.classList.add('new');
    stackEl.appendChild(im);
  });
  const b = document.createElement('b'); b.textContent = photos.length; stackEl.appendChild(b);
}
function openGallery() {
  grid.innerHTML = '';
  for (let i = photos.length - 1; i >= 0; i--) { const im = thumb(photos[i]); im.onclick = () => showBig(photos[i]); grid.appendChild(im); }   // 최근 것이 맨 앞
  $('#empty').style.display = photos.length ? 'none' : 'block'; $('#gnum').textContent = photos.length ? photos.length + '장' : '';
  gal.hidden = false; gal.scrollTop = 0;
}
function showBig(p) { const old = big.querySelector('canvas'); if (old) old.remove(); const c = document.createElement('canvas'); c.width = p.width; c.height = p.height; c.getContext('2d').drawImage(p, 0, 0); big.appendChild(c); big.hidden = false; }
function closeGallery() { if (!big.hidden) big.hidden = true; else gal.hidden = true; }
$('#prev').addEventListener('click', () => setTheme(themeIdx - 1)); $('#next').addEventListener('click', () => setTheme(themeIdx + 1));
shotBtn.addEventListener('click', startShot);
stackEl.addEventListener('click', openGallery);
$('#exit').addEventListener('click', () => { big.hidden = true; gal.hidden = true; });
big.addEventListener('click', () => { big.hidden = true; });
addEventListener('keydown', e => { if (e.key === 'Escape') closeGallery(); if (gal.hidden && e.key === 'ArrowLeft') setTheme(themeIdx - 1); if (gal.hidden && e.key === 'ArrowRight') setTheme(themeIdx + 1); if (e.key === ' ' && gal.hidden) { e.preventDefault(); startShot(); } });

/* ---------- 화면 ---------- */
function drawBackground() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  if (P.mode === 'camera' && camOK && video.readyState >= 2) {
    updateMap();
    ctx.save(); ctx.translate(W, 0); ctx.scale(-1, 1); ctx.drawImage(video, map.ox, map.oy, map.vw * map.s, map.vh * map.s); ctx.restore();
    gctx.setTransform(-1 / GS, 0, 0, 1 / GS, gw, 0); gctx.drawImage(video, map.ox, map.oy, map.vw * map.s, map.vh * map.s);
  }
}
function drawMouseDome() {
  const d = U.dome; if (!d) return;
  ctx.beginPath(); ctx.moveTo(d.x - d.a, d.y);
  for (let t = -1; t <= 1.001; t += 0.05) ctx.lineTo(d.x + t * d.a, d.y - d.h * Math.sqrt(Math.max(0, 1 - t * t)));
  ctx.closePath(); ctx.fillStyle = '#0b0b0d'; ctx.fill(); ctx.strokeStyle = 'rgba(80,80,80,.5)'; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(d.x, d.y); ctx.lineTo(d.x, d.y + d.a * 0.9); ctx.strokeStyle = '#2a2c31'; ctx.lineWidth = 4; ctx.stroke();
}
function drawDebug() {
  if (TH.free) { const k = frameScale(); ctx.strokeStyle = '#2a7'; ctx.lineWidth = 2; ctx.strokeRect(ZONE[0] * k, 0, (ZONE[1] - ZONE[0]) * k, H); }
  if (U.box && P.mode === 'camera') { ctx.strokeStyle = 'rgba(0,160,220,.8)'; ctx.lineWidth = 1; ctx.strokeRect(U.box.x1, U.box.y1, U.box.x2 - U.box.x1, U.box.y2 - U.box.y1); }
  ctx.strokeStyle = '#e0245e'; ctx.lineWidth = 2; ctx.beginPath(); let pen = false;
  for (let c = 0; c < gw; c++) { const t = U.top[c]; if (t === t) { pen ? ctx.lineTo(c * GS, t) : ctx.moveTo(c * GS, t); pen = true; } else pen = false; }
  ctx.stroke();
}

let last = performance.now(), leaks = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now; clock += dt;
  drawBackground(); if (!TH.bgOnTop) drawScore();
  if (P.mode === 'mouse') surfaceFromMouse();
  else if (now - U.seen < 800) surfaceFromCamera();
  else { U.top.fill(NaN); U.box = null; }
  if (P.mode === 'mouse') drawMouseDome();
  updateSlots(dt); spawnFree(dt); drawHungNotes(); updateRain(dt); drawRain(); if (TH.bgOnTop) drawScore();
  if (P.debug) drawDebug();
  // 안내 문구
  let msg = '';
  if (scoreState === 'failed') msg = readFail ? '조각 위치를 읽으려면 파일을 더블클릭하지 말고 주소(http)로 열어 주세요 (Live Server, GitHub Pages)' : `그림을 못 찾았어요 (${TH.bg}.png 와 조각 그림들이 sketch.js와 같은 폴더에 있는지 확인)`;
  else if (P.mode === 'mouse') msg = camOK ? '마우스 모드 (M 키로 카메라로 돌아가기)' : '카메라를 쓸 수 없어요. 마우스로 우산을 움직여 보세요';
  else if (modelState === 'loading') msg = '우산 인식 모델을 불러오는 중…';
  else if (modelState === 'failed') msg = U.box ? '모델을 못 불러와서 어두운 영역 모드로 동작 중 (' + modelErr + ')' : '모델을 못 불러왔어요 (' + modelErr + '). 어두운 물체를 카메라에 보여 주세요';
  else if (!U.box) msg = HINT;
  hud.classList.toggle('warn', scoreState === 'failed'); hud.textContent = msg; hud.style.opacity = msg ? (scoreState === 'failed' ? 1 : 0.8) : 0;
  dbg.textContent = P.debug ? `threshold ${P.threshold}  mode ${P.mode}${P.dark ? ' / dark' : ''}\nnotes ${slots.map(n => n.state[0]).join('')}  drops ${drops.length}  bounces ${stats.bounces}\nB 디버그  D 어두운영역  M 마우스  [ ] 기준` : '';
  // 시험용: 우산 안쪽으로 샌 음표 수
  if (P.mode === 'mouse' && U.dome) for (const d of drops) { const ts = topAt(d.x); if (ts === ts && d.y > ts + 36 && d.y < U.dome.y - 4 && Math.abs(d.x - U.dome.x) < U.dome.a * 0.92) leaks++; }
  requestAnimationFrame(frame);
}
window.__shot = { playNext, get songIdx() { return songIdx; }, get ac() { return AC && AC.state; }, photos, startShot, get melodyIdx() { return melodyIdx; } };
window.__umb = { setTheme, get theme() { return TH.name; }, P, U, drops, slots, stats, get leaks() { return leaks; }, get score() { return scoreState; } };
(async function boot() {
  requestAnimationFrame(frame);
  setTheme(0); loadSounds();
  if (P.mode !== 'mouse') await startCamera();
  loadModel(); detectLoop();
})();
