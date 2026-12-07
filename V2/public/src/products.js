// /products: the scroll blueprint. A hand-written wireframe renderer: no library, no network.
// The drawing is a function of one number, s (0..5), read from how far the steps have scrolled:
//   0 the repository · 1 BASTION scans · 2 BASTION fixes · 3 Citadel seals · 4 anyone verifies · 5 CooL
(() => {
  const stage = document.querySelector("[data-bp-stage]");
  const canvas = stage && stage.querySelector("canvas");
  const steps = [...document.querySelectorAll("[data-bp-step]")];
  if (!canvas || !steps.length) return;
  const ctx = canvas.getContext("2d");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const smooth = (v, a, b) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
  const mix = (a, b, t) => a + (b - a) * t;

  // camera keyframes, one per step
  const CAM = [
    { yaw: 0.62, pitch: 0.92, dist: 15.5, tx: 0, ty: 0.4 },
    { yaw: 0.36, pitch: 0.78, dist: 13.5, tx: 0, ty: 0.5 },
    { yaw: 0.18, pitch: 0.70, dist: 13.5, tx: 0, ty: 0.6 },
    { yaw: -0.18, pitch: 0.46, dist: 15.5, tx: 0, ty: 1.8 },
    { yaw: -0.34, pitch: 0.36, dist: 14.5, tx: 0, ty: 2.0 },
    { yaw: 0.52, pitch: 0.50, dist: 20.0, tx: 1.7, ty: 1.6 },
  ];
  const cols = 8, rows = 5;
  const FLAG = new Set([2, 5, 9, 12, 14, 19, 22, 25, 27, 30, 33, 36]); // tiles BASTION flags
  const KEEP = new Set([14, 30]);                                   // still on the plan after the upgrade

  let W = 0, H = 0, dpr = 1, s = reduce ? 5 : 0, target = s, cam = CAM[0];

  function resize() {
    const r = stage.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = r.width; H = r.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    draw();
  }

  function camAt(v) {
    const i = Math.min(CAM.length - 2, Math.floor(v)), t = smooth(v - i, 0, 1), a = CAM[i], b = CAM[i + 1];
    const o = {}; for (const k in a) o[k] = mix(a[k], b[k], t); return o;
  }
  function P([x, y, z]) {
    x -= cam.tx; y -= cam.ty;
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    let X = x * cy - z * sy, Z = x * sy + z * cy;
    const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const Y = y * cp - Z * sp; Z = y * sp + Z * cp + cam.dist;
    const f = Math.min(W * 1.25, H * 1.7) * 1.0, k = f / Math.max(0.1, Z);
    return [W * 0.5 + X * k, H * 0.52 - Y * k];
  }
  function line(a, b, alpha, w = 1, dash) {
    if (alpha <= 0.01) return;
    const p = P(a), q = P(b);
    ctx.globalAlpha = alpha; ctx.lineWidth = w;
    ctx.setLineDash(dash || []);
    ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke();
  }
  function poly(pts, alpha, w = 1, fill) {
    if (alpha <= 0.01) return;
    const q = pts.map(P);
    ctx.setLineDash([]); ctx.globalAlpha = alpha; ctx.lineWidth = w;
    ctx.beginPath(); q.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.stroke();
  }
  function box(cx, cy, cz, w, h, d, alpha, lw = 1) {
    const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy, y1 = cy + h, z0 = cz - d / 2, z1 = cz + d / 2;
    poly([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], alpha, lw, "#000");
    poly([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], alpha, lw, "#000");
    poly([[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]], alpha, lw, "#000");
  }
  function label(text, at, alpha, size = 13) {
    if (alpha <= 0.01) return;
    const p = P(at);
    ctx.globalAlpha = alpha; ctx.fillStyle = "#9A9A9A";
    ctx.font = `500 ${size}px "Plus Jakarta Sans", "Helvetica Neue", Arial, sans-serif`;
    ctx.fillText(text, p[0], p[1]);
  }

  function draw() {
    if (!W) return;
    cam = camAt(s);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = "#FFFFFF"; ctx.lineJoin = "round";

    // ---- the repository: a plate of file tiles
    const built = reduce ? 1 : smooth(s, -0.6, 0.35);
    const plate = [[-4.4, 0, -2.9], [4.4, 0, -2.9], [4.4, 0, 2.9], [-4.4, 0, 2.9]];
    poly(plate, 0.28 * built);
    for (let i = 0; i < cols * rows; i++) {
      const c = i % cols, r = Math.floor(i / cols);
      const x = -3.5 + c, z = -2 + r, a = smooth(built, i / (cols * rows) * 0.7, i / (cols * rows) * 0.7 + 0.3);
      let lift = 0, hot = 0;
      if (FLAG.has(i)) {
        hot = smooth(s, 0.45 + (z + 2) * 0.1, 0.6 + (z + 2) * 0.1);
        lift = hot * 0.7 * (KEEP.has(i) ? 1 : 1 - smooth(s, 1.45 + c * 0.04, 1.75 + c * 0.04));
      }
      const y = lift, t = 0.38;
      const sq = [[x - t, y, z - t], [x + t, y, z - t], [x + t, y, z + t], [x - t, y, z + t]];
      const fixed = FLAG.has(i) && !KEEP.has(i) && s > 1.6 + c * 0.04;
      poly(sq, a * (hot > 0.5 && !fixed ? 1 : 0.42), hot > 0.5 && !fixed ? 1.4 : 1);
      if (lift > 0.02) { line([x, 0, z], [x, y, z], 0.5 * a); }
      if (hot > 0.5 && !fixed) { line([x - t, y, z - t], [x + t, y, z + t], 0.8 * a); line([x + t, y, z - t], [x - t, y, z + t], 0.8 * a); }
    }
    label("your repository: code, configs, certificates, keys", [-4.4, 0, 3.4], 0.9 * built * (1 - smooth(s, 4.6, 5)));

    // ---- BASTION: the scan bar sweeps the plate
    const scanA = smooth(s, 0.25, 0.4) * (1 - smooth(s, 1.1, 1.3));
    if (scanA > 0.01) {
      const z = mix(-2.9, 2.9, smooth(s, 0.35, 1.05));
      line([-4.4, 0.02, z], [4.4, 0.02, z], scanA, 2);
      poly([[-4.4, 0, z], [4.4, 0, z], [4.4, 0.9, z], [-4.4, 0.9, z]], scanA * 0.35);
      label("BASTION scan", [4.6, 0.9, z], scanA);
    }
    label("12 flagged · quantum risk rated · CBOM written", [-4.4, 1.15, -2.9], smooth(s, 0.8, 1.0) * (1 - smooth(s, 1.3, 1.45)));
    label("upgraded in place · 0 introduced · 2 left on the plan", [-4.4, 1.15, -2.9], smooth(s, 1.75, 1.95) * (1 - smooth(s, 2.5, 2.7)));

    // ---- Citadel: sealed records chained above the repository, then the tree head
    const LY = 3.1;
    const recX = [-3.3, -1.1, 1.1];
    let verified = smooth(s, 3.55, 4.3);
    recX.forEach((x, i) => {
      const a = smooth(s, 2.55 + i * 0.22, 2.85 + i * 0.22);
      if (a <= 0.01) return;
      const y = LY + (1 - a) * 1.4;
      line([0, 0.05, 0], [x, y, 0], 0.35 * a, 1, [4, 5]);
      const lit = smooth(verified, i * 0.25, i * 0.25 + 0.2);
      box(x, y, 0, 1.5, 0.5, 1.0, a, 1 + lit * 0.8);
      label(`record ${i + 1}`, [x - 0.75, y + 0.95, -0.5], a * 0.9, 12);
      if (i > 0) line([recX[i - 1] + 0.75, LY + 0.25, 0], [x - 0.75, y + 0.25, 0], a, 1.4);
    });
    const ta = smooth(s, 3.2, 3.5);
    if (ta > 0.01) {
      const x = 3.3, y = LY + (1 - ta) * 1.4;
      line([recX[2] + 0.75, LY + 0.25, 0], [x - 0.6, y + 0.25, 0], ta, 1.4);
      box(x, y, 0, 1.2, 0.5, 1.0, ta, 1 + smooth(verified, 0.75, 0.95) * 0.8);
      const apex = [x, y + 1.25, 0];
      for (const [px, pz] of [[-0.6, -0.5], [0.6, -0.5], [0.6, 0.5], [-0.6, 0.5]]) line([x + px, y + 0.5, pz], apex, ta * 0.8);
      label("tree head", [x - 0.6, y + 1.55, -0.5], ta * 0.9, 12);
    }

    // ---- CooL: the same idea for AI changes, a column of receipts beside the stack
    const ca = smooth(s, 4.45, 4.8);
    if (ca > 0.01) {
      const x = 6.6;
      poly([[x - 1, 0, -0.8], [x + 1, 0, -0.8], [x + 1, 0, 0.8], [x - 1, 0, 0.8]], 0.3 * ca);
      for (let i = 0; i < 9; i++) {
        const a = smooth(s, 4.5 + i * 0.05, 4.7 + i * 0.05);
        const y = 0.25 + i * 0.36;
        poly([[x - 0.75, y, -0.5], [x + 0.75, y, -0.5], [x + 0.75, y, 0.5], [x - 0.75, y, 0.5]], a * 0.85);
      }
      label("CooL: every AI change, sealed", [x - 1, 3.9, -0.8], ca);
    }
    ctx.globalAlpha = 1; ctx.setLineDash([]);
  }

  // ---- scroll: which step is in view, and how far between it and the next
  function measure() {
    const mid = window.innerHeight * 0.5;
    let v = 0;
    steps.forEach((el, i) => {
      const r = el.getBoundingClientRect();
      const t = clamp((mid - r.top) / r.height);
      if (r.top < mid) v = i + t;
      el.classList.toggle("is-on", r.top < mid && r.bottom > mid);
    });
    target = clamp(v - 0.5, 0, 5);
  }
  let raf = 0;
  function tick() {
    raf = 0;
    const d = target - s;
    s = Math.abs(d) < 0.002 ? target : s + d * 0.14;
    draw();
    if (s !== target) raf = requestAnimationFrame(tick);
  }
  function onScroll() { measure(); if (reduce) { s = target; draw(); return; } if (!raf) raf = requestAnimationFrame(tick); }

  new ResizeObserver(resize).observe(stage);
  window.addEventListener("scroll", onScroll, { passive: true });
  document.fonts && document.fonts.ready.then(draw);
  measure(); s = reduce ? target : target; resize();

  // ---- trailers play silently while on screen; demo films wait for a click
  if (!reduce && "IntersectionObserver" in window) {
    const io = new IntersectionObserver((es) => es.forEach((e) => { const v = e.target; if (e.isIntersecting) v.play().catch(() => {}); else v.pause(); }), { threshold: 0.5 });
    document.querySelectorAll("video[data-autoplay]").forEach((v) => io.observe(v));
  }
})();
