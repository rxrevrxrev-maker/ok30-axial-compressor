/* eslint-disable */
/**
 * Custom zero-dependency 3D software-rendered CAD viewer for axial compressor:
 * - Full multi-stage rotor drum + 3D twisted blades built from actual solver airfoil sections
 * - Semi-transparent cutaway casing shroud & stator vane rings
 * - Single-stage isolation & single-blade zoomed inspection (true 5-section loft!)
 * - Orbit drag, scroll zoom, spin animation, material/stress/temp/Mach color modes
 */
(function (root) {
  'use strict';

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function lerp(a, b, t) { return a + (b - a) * t; }

  function lerpRGB(c1, c2, t) {
    const k = clamp(t, 0, 1);
    return [
      Math.round(lerp(c1[0], c2[0], k)),
      Math.round(lerp(c1[1], c2[1], k)),
      Math.round(lerp(c1[2], c2[2], k)),
    ];
  }

  function hexToRGB(hex) {
    const h = hex.replace('#', '');
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    ];
  }

  function heatColor(t) {
    // Blue -> Cyan -> Teal -> Amber -> Coral
    const k = clamp(t, 0, 1);
    if (k < 0.25) return lerpRGB([46, 125, 255], [45, 212, 191], k / 0.25);
    if (k < 0.55) return lerpRGB([45, 212, 191], [234, 179, 8], (k - 0.25) / 0.30);
    if (k < 0.80) return lerpRGB([234, 179, 8], [249, 115, 22], (k - 0.55) / 0.25);
    return lerpRGB([249, 115, 22], [244, 63, 94], (k - 0.80) / 0.20);
  }

  function tempColor(t) {
    const k = clamp(t, 0, 1);
    if (k < 0.33) return lerpRGB([56, 189, 248], [94, 234, 212], k / 0.33);
    if (k < 0.66) return lerpRGB([94, 234, 212], [250, 204, 21], (k - 0.33) / 0.33);
    return lerpRGB([250, 204, 21], [249, 115, 22], (k - 0.66) / 0.34);
  }

  function shadeColor(rgb, nx, ny, nz, specPow, specStrength, alpha) {
    // Two directional lights + hemisphere ambient for crisp CAD metallic feel
    const l1 = Math.max(0, nx * 0.45 + ny * 0.72 + nz * 0.53);
    const l2 = Math.max(0, nx * -0.60 + ny * -0.20 + nz * -0.77) * 0.35;
    // Blinn half-vector approximation (view direction roughly [0,0,1])
    const hx = 0.25, hy = 0.42, hz = 0.87;
    const ndh = Math.max(0, nx * hx + ny * hy + nz * hz);
    const spec = Math.pow(ndh, specPow || 18) * (specStrength || 0.42);
    const amb = 0.24 + 0.10 * Math.max(-1, ny);
    const lit = amb + 0.68 * l1 + l2;
    const r = Math.min(255, Math.round(rgb[0] * lit + 255 * spec));
    const g = Math.min(255, Math.round(rgb[1] * lit + 255 * spec));
    const b = Math.min(255, Math.round(rgb[2] * lit + 255 * spec));
    return alpha !== undefined && alpha < 0.995
      ? `rgba(${r},${g},${b},${alpha.toFixed(3)})`
      : `rgb(${r},${g},${b})`;
  }

  function CompressorViewer3D(canvas, legendEl, hudEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.legendEl = legendEl;
    this.hudEl = hudEl;
    this.data = null;
    this.selectedStageIdx = 0; // 0-based
    this.viewMode = 'full'; // 'full' | 'stage' | 'blade'
    this.colorMode = 'material'; // 'material' | 'stress' | 'temp' | 'mach'
    this.spinning = true;
    this.showCasing = true;

    this.yaw = -0.58;
    this.pitch = 0.32;
    this.zoom = 1.0;
    this.spinAngle = 0;
    this.dragging = false;
    this.lastX = 0;
    this.lastY = 0;
    this.meshes = null;
    this.rafId = null;
    this.lastTime = 0;

    this._bindEvents();
    this._loop(0);
  }

  CompressorViewer3D.prototype._bindEvents = function () {
    const c = this.canvas;
    const self = this;

    c.addEventListener('pointerdown', (e) => {
      self.dragging = true;
      self.lastX = e.clientX;
      self.lastY = e.clientY;
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', (e) => {
      if (!self.dragging) return;
      const dx = e.clientX - self.lastX;
      const dy = e.clientY - self.lastY;
      self.lastX = e.clientX;
      self.lastY = e.clientY;
      self.yaw += dx * 0.008;
      self.pitch = clamp(self.pitch + dy * 0.007, -1.25, 1.25);
    });
    c.addEventListener('pointerup', (e) => {
      self.dragging = false;
      try { c.releasePointerCapture(e.pointerId); } catch (_) {}
    });
    c.addEventListener('pointercancel', () => { self.dragging = false; });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      self.zoom = clamp(self.zoom * (e.deltaY > 0 ? 0.91 : 1.10), 0.45, 3.2);
    }, { passive: false });
  };

  CompressorViewer3D.prototype.resetCamera = function () {
    if (this.viewMode === 'blade') {
      this.yaw = -0.95;
      this.pitch = 0.25;
      this.zoom = 1.15;
    } else if (this.viewMode === 'stage') {
      this.yaw = -0.52;
      this.pitch = 0.28;
      this.zoom = 1.05;
    } else {
      this.yaw = -0.62;
      this.pitch = 0.30;
      this.zoom = 1.05;
    }
  };

  CompressorViewer3D.prototype.setState = function (opts) {
    let needRebuild = false;
    if (opts.data && opts.data !== this.data) {
      this.data = opts.data;
      needRebuild = true;
    }
    if (typeof opts.selectedStageIdx === 'number' && opts.selectedStageIdx !== this.selectedStageIdx) {
      this.selectedStageIdx = opts.selectedStageIdx;
      needRebuild = true;
    }
    if (opts.viewMode && opts.viewMode !== this.viewMode) {
      this.viewMode = opts.viewMode;
      this.resetCamera();
      needRebuild = true;
    }
    if (opts.colorMode && opts.colorMode !== this.colorMode) {
      this.colorMode = opts.colorMode;
      needRebuild = true;
    }
    if (typeof opts.spinning === 'boolean') this.spinning = opts.spinning;
    if (typeof opts.showCasing === 'boolean') {
      this.showCasing = opts.showCasing;
      needRebuild = true;
    }
    if (needRebuild && this.data) {
      this._rebuildLegendAndScene();
    }
  };

  CompressorViewer3D.prototype._getColor = function (stage, spanFrac) {
    const s = this.data.summary;
    if (this.colorMode === 'stress') {
      const sp = stage.stress.spanStress;
      // Interpolate spanwise stress
      const idx = Math.min(3, Math.floor(spanFrac * 4));
      const t = spanFrac * 4 - idx;
      const sig = lerp(sp[idx].sigmaTotalMPa, sp[idx + 1].sigmaTotalMPa, t);
      return heatColor(sig / Math.max(250, s.maxStress * 1.05));
    }
    if (this.colorMode === 'temp') {
      const T = stage.Tt2 - 273.15;
      const tMin = s.T1C;
      const tMax = Math.max(tMin + 100, s.TOutC);
      return tempColor((T - tMin) / (tMax - tMin));
    }
    if (this.colorMode === 'mach') {
      const sec = stage.rotorSections[Math.min(4, Math.round(spanFrac * 4))];
      return heatColor((sec.Mw1 - 0.3) / 1.05);
    }
    return hexToRGB(stage.material.color);
  };

  CompressorViewer3D.prototype._rebuildLegendAndScene = function () {
    const d = this.data;
    if (!d) return;

    // Update legend
    if (this.legendEl) {
      if (this.colorMode === 'material') {
        this.legendEl.innerHTML =
          '<span><i style="display:inline-block;width:9px;height:9px;border-radius:2px;background:#6ec6ff;margin-right:4px"></i>ВТ6</span>' +
          '<span><i style="display:inline-block;width:9px;height:9px;border-radius:2px;background:#b0bec5;margin-right:4px"></i>ЭИ961</span>' +
          '<span><i style="display:inline-block;width:9px;height:9px;border-radius:2px;background:#f5b971;margin-right:4px"></i>IN718</span>';
      } else if (this.colorMode === 'stress') {
        this.legendEl.innerHTML =
          `<span>σ_общ: 0</span><span style="display:inline-block;width:90px;height:7px;border-radius:3px;background:linear-gradient(90deg,#2e7dff,#2dd4bf,#eab308,#f97316,#f43f5e)"></span><span>${(d.summary.maxStress * 1.05).toFixed(0)} МПа</span>`;
      } else if (this.colorMode === 'temp') {
        this.legendEl.innerHTML =
          `<span>${d.summary.T1C.toFixed(0)} °C</span><span style="display:inline-block;width:90px;height:7px;border-radius:3px;background:linear-gradient(90deg,#38bdf8,#5eead4,#facc15,#f97316)"></span><span>${d.summary.TOutC.toFixed(0)} °C</span>`;
      } else {
        this.legendEl.innerHTML =
          `<span>M_w1: 0.30</span><span style="display:inline-block;width:90px;height:7px;border-radius:3px;background:linear-gradient(90deg,#2e7dff,#2dd4bf,#eab308,#f97316,#f43f5e)"></span><span>1.35</span>`;
      }
    }

    const stages = d.stages;
    const sel = stages[clamp(this.selectedStageIdx, 0, stages.length - 1)];

    // Build reusable low/medium-poly rotating + static face arrays
    const rotFaces = []; // rotate around X (axial) axis
    const statFaces = []; // fixed in world space

    if (this.viewMode === 'blade') {
      // Single twisted rotor blade LOFTED from all 5 exact airfoil sections!
      const h = sel.hRotor;
      const rMid = sel.rMean;
      const secs = sel.rotorSections;
      const nSub = 16; // sample contour nicely for smooth surface
      function sampleClosed(poly, count) {
        const out = [];
        for (let i = 0; i < count; i++) {
          const idx = Math.floor((i / count) * poly.length);
          out.push(poly[idx]);
        }
        return out;
      }
      const rings = secs.map((sec) => {
        const pts = sampleClosed(sec.airfoil.axialPoly, nSub);
        return {
          y: sec.r - rMid, // vertical span axis in blade view
          rgb: this._getColor(sel, sec.spanFrac),
          pts: pts.map((p) => [p[0], sec.r - rMid, p[1]]), // [z_ax, y_span, u_tan]
        };
      });

      // Platform/root block
      const bRoot = sel.chordR * 1.15;
      const uRoot = Math.max(sel.pitchR * 0.45, bRoot * 0.45);
      const yBase = -0.5 * h;
      const yPlatBot = yBase - Math.max(0.012, h * 0.16);
      const box = [
        [-bRoot * 0.55, yPlatBot, -uRoot * 0.5],
        [bRoot * 0.55, yPlatBot, -uRoot * 0.5],
        [bRoot * 0.55, yBase, -uRoot * 0.5],
        [-bRoot * 0.55, yBase, -uRoot * 0.5],
        [-bRoot * 0.55, yPlatBot, uRoot * 0.5],
        [bRoot * 0.55, yPlatBot, uRoot * 0.5],
        [bRoot * 0.55, yBase, uRoot * 0.5],
        [-bRoot * 0.55, yBase, uRoot * 0.5],
      ];
      const baseRGB = [72, 88, 112];
      const bQuads = [
        [0,1,2,3], [5,4,7,6], [4,5,1,0], [3,2,6,7], [4,0,3,7], [1,5,6,2],
      ];
      for (const q of bQuads) {
        rotFaces.push({ v: q.map((k) => box[k]), rgb: baseRGB, alpha: 1, spec: 0.3 });
      }

      for (let s = 0; s < rings.length - 1; s++) {
        const r0 = rings[s];
        const r1 = rings[s + 1];
        const midRGB = lerpRGB(r0.rgb, r1.rgb, 0.5);
        for (let i = 0; i < nSub; i++) {
          const j = (i + 1) % nSub;
          rotFaces.push({
            v: [r0.pts[i], r0.pts[j], r1.pts[j], r1.pts[i]],
            rgb: midRGB,
            alpha: 1,
            spec: 0.52,
            twoSided: true,
          });
        }
      }
      // Tip cap
      const top = rings[rings.length - 1];
      const cx = top.pts.reduce((a, p) => a + p[0], 0) / nSub;
      const cz = top.pts.reduce((a, p) => a + p[2], 0) / nSub;
      for (let i = 0; i < nSub; i++) {
        const j = (i + 1) % nSub;
        rotFaces.push({
          v: [top.pts[i], top.pts[j], [cx, top.y, cz]],
          rgb: top.rgb,
          alpha: 1,
          spec: 0.45,
          twoSided: true,
        });
      }

      this.meshes = {
        center: [0, 0, 0],
        scaleRef: Math.max(h * 1.15, sel.chordR * 1.5),
        rotFaces,
        statFaces,
      };
      return;
    }

    // Full rotor OR single stage view
    const targetStages = this.viewMode === 'stage' ? [sel] : stages;
    const zMin = targetStages[0].axialPos.zRotorStart - (this.viewMode === 'stage' ? 0.04 : 0.05);
    const zMax = targetStages[targetStages.length - 1].axialPos.zStatorEnd + (this.viewMode === 'stage' ? 0.04 : 0.05);
    const zCenter = 0.5 * (zMin + zMax);
    let maxR = 0.1;
    for (const st of targetStages) maxR = Math.max(maxR, st.geo1.rTip, st.geo2.rTip);

    // Shaft end-stub caps & drum segments
    const nSeg = this.viewMode === 'stage' ? 28 : 20;
    function addCylSegment(arr, z0, z1, r0, r1, rgb, alpha, angStart, angEnd) {
      const a0 = angStart !== undefined ? angStart : 0;
      const a1 = angEnd !== undefined ? angEnd : Math.PI * 2;
      const steps = a1 - a0 < Math.PI * 1.9 ? Math.max(10, Math.round(nSeg * 0.65)) : nSeg;
      for (let i = 0; i < steps; i++) {
        const t0 = a0 + ((a1 - a0) * i) / steps;
        const t1 = a0 + ((a1 - a0) * (i + 1)) / steps;
        const c0 = Math.cos(t0), s0 = Math.sin(t0);
        const c1 = Math.cos(t1), s1 = Math.sin(t1);
        arr.push({
          v: [
            [z0 - zCenter, r0 * s0, r0 * c0],
            [z1 - zCenter, r1 * s0, r1 * c0],
            [z1 - zCenter, r1 * s1, r1 * c1],
            [z0 - zCenter, r0 * s1, r0 * c1],
          ],
          rgb,
          alpha: alpha !== undefined ? alpha : 1,
          spec: alpha && alpha < 0.9 ? 0.25 : 0.45,
        });
      }
    }

    // Add shaft extensions in full mode
    if (this.viewMode === 'full') {
      const rShaft = targetStages[0].geo1.rHub * 0.42;
      addCylSegment(rotFaces, zMin - 0.12, zMin + 0.03, rShaft, targetStages[0].geo1.rHub, [65, 84, 112], 1);
      const last = targetStages[targetStages.length - 1];
      addCylSegment(rotFaces, zMax - 0.02, zMax + 0.16, last.geo3.rHub, rShaft * 1.05, [76, 92, 118], 1);
    }

    // Render each stage's hub drum, twisted rotor blades, cutaway stator vanes & casing shroud
    for (const st of targetStages) {
      const isSelected = st.globalIndex === sel.globalIndex;
      const zR0 = st.axialPos.zRotorStart;
      const zR1 = st.axialPos.zRotorEnd;
      const zS0 = st.axialPos.zStatorStart;
      const zS1 = st.axialPos.zStatorEnd;
      const zGapEnd = st.axialPos.zStatorEnd + st.axialPos.gapSR;

      const drumRGB = isSelected ? [95, 130, 175] : [62, 79, 105];
      addCylSegment(rotFaces, zR0, zS0, st.geo1.rHub, st.geo2.rHub, drumRGB, 1);
      addCylSegment(rotFaces, zS0, zGapEnd, st.geo2.rHub, st.geo3.rHub, [52, 68, 92], 1);

      // Blade display count (capped for crisp 60fps software rendering while showing realistic density)
      const visZr = this.viewMode === 'stage' ? Math.min(44, st.zRotor) : Math.min(24, Math.max(14, Math.round(st.zRotor * 0.55)));
      const visZs = this.viewMode === 'stage' ? Math.min(44, st.zStator) : Math.min(20, Math.max(12, Math.round(st.zStator * 0.35)));

      // Rotor blades (simplified twisted ribbon quad strip from hub -> mid -> tip!)
      const secH = st.rotorSections[0];
      const secM = st.rotorSections[2];
      const secT = st.rotorSections[4];
      const zMidR = 0.5 * (zR0 + zR1) - zCenter;

      function chordEndpoints(sec, chordScale) {
        const g = sec.cascade.staggerDeg * Math.PI / 180;
        const hc = 0.5 * sec.airfoil.chord * (chordScale || 1);
        return {
          leZ: -hc * Math.cos(g),
          leU: -hc * Math.sin(g),
          teZ: hc * Math.cos(g),
          teU: hc * Math.sin(g),
        };
      }
      const cH = chordEndpoints(secH, 1.0);
      const cM = chordEndpoints(secM, 1.0);
      const cT = chordEndpoints(secT, 1.0);

      const rgbH = isSelected && this.viewMode === 'full' ? lerpRGB(this._getColor(st, 0), [255, 255, 255], 0.28) : this._getColor(st, 0);
      const rgbT = isSelected && this.viewMode === 'full' ? lerpRGB(this._getColor(st, 1), [255, 255, 255], 0.28) : this._getColor(st, 1);
      const alphaBlade = this.viewMode === 'full' && !isSelected ? 0.96 : 1.0;

      for (let b = 0; b < visZr; b++) {
        const ang = (b / visZr) * Math.PI * 2;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const tx = -sa, ty = ca; // tangential unit vector in (y, z_perp) -> here coords [x_ax, y, z]

        function pt(r, dz, du) {
          return [zMidR + dz, r * sa + du * ca, r * ca - du * sa];
        }
        // Hub->Mid and Mid->Tip twisted faces (double-sided visually by shading abs(ndotl) in renderer for thin ribbons)
        const pH_le = pt(st.geo1.rHub, cH.leZ, cH.leU);
        const pH_te = pt(st.geo1.rHub, cH.teZ, cH.teU);
        const pM_le = pt(st.rMean, cM.leZ, cM.leU);
        const pM_te = pt(st.rMean, cM.teZ, cM.teU);
        const pT_le = pt(st.geo2.rTip, cT.leZ, cT.leU);
        const pT_te = pt(st.geo2.rTip, cT.teZ, cT.teU);

        // Give slight camber offset to make blades read solidly in 3D
        rotFaces.push({ v: [pH_le, pH_te, pM_te, pM_le], rgb: rgbH, alpha: alphaBlade, spec: 0.55, twoSided: true });
        rotFaces.push({ v: [pM_le, pM_te, pT_te, pT_le], rgb: rgbT, alpha: alphaBlade, spec: 0.62, twoSided: true });
      }

      // Stator vanes (cutaway bottom-front sector left open so rotor blades shine clearly!)
      if (this.showCasing) {
        const zMidS = 0.5 * (zS0 + zS1) - zCenter;
        const csH = chordEndpoints(st.statorSections[0], 0.96);
        const csT = chordEndpoints(st.statorSections[4], 0.96);
        const stRGB = st.isTandemOGV ? [245, 185, 85] : [80, 125, 175];

        for (let b = 0; b < visZs; b++) {
          const ang = (b / visZs) * Math.PI * 2;
          // Hide front-bottom cutaway wedge (-1.1..0.9 rad)
          const normA = Math.atan2(Math.sin(ang), Math.cos(ang));
          if (normA > -0.95 && normA < 1.05 && this.viewMode === 'full') continue;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          function pts(r, dz, du) {
            return [zMidS + dz, r * sa + du * ca, r * ca - du * sa];
          }
          statFaces.push({
            v: [
              pts(st.geo2.rHub + 0.002, csH.leZ, csH.leU),
              pts(st.geo2.rHub + 0.002, csH.teZ, csH.teU),
              pts(st.geo3.rTip, csT.teZ, csT.teU),
              pts(st.geo3.rTip, csT.leZ, csT.leU),
            ],
            rgb: stRGB,
            alpha: this.viewMode === 'stage' ? 0.62 : 0.48,
            spec: 0.25,
            twoSided: true,
          });
        }

        // Translucent cutaway casing shroud shell (back half)
        addCylSegment(
          statFaces,
          zR0,
          zGapEnd,
          st.geo1.rTip + 0.008,
          st.geo3.rTip + 0.008,
          isSelected ? [56, 189, 248] : [38, 62, 92],
          isSelected ? 0.22 : 0.14,
          1.15,
          Math.PI * 2 - 1.05
        );
      }
    }

    // Intercooler bridge pipe in 2-casing full mode
    if (this.viewMode === 'full' && d.casings.length === 2) {
      const lp = d.casings[0];
      const hp = d.casings[1];
      const lpEnd = lp.stages[lp.stages.length - 1];
      const hpStart = hp.stages[0];
      addCylSegment(
        statFaces,
        lpEnd.axialPos.zStatorEnd,
        hpStart.axialPos.zRotorStart,
        lpEnd.geo3.rTip * 0.65,
        hpStart.geo1.rTip * 0.65,
        [45, 212, 191],
        0.28,
        0,
        Math.PI * 2
      );
      // Inner shaft connecting LP/HP line visually
      addCylSegment(
        rotFaces,
        lpEnd.axialPos.zStatorEnd,
        hpStart.axialPos.zRotorStart,
        lpEnd.geo3.rHub * 0.45,
        hpStart.geo1.rHub * 0.45,
        [80, 100, 128],
        1
      );
    }

    this.meshes = {
      center: [0, 0, 0],
      scaleRef: Math.max((zMax - zMin) * 0.56, maxR * 1.6),
      rotFaces,
      statFaces,
    };
  };

  CompressorViewer3D.prototype._loop = function (t) {
    const dt = Math.min(0.05, (t - this.lastTime) / 1000 || 0.016);
    this.lastTime = t;
    if (this.spinning && this.viewMode !== 'blade') {
      this.spinAngle += dt * (this.viewMode === 'stage' ? 0.9 : 1.35);
    } else if (this.spinning && this.viewMode === 'blade') {
      this.yaw += dt * 0.28;
    }
    this._render();
    this.rafId = requestAnimationFrame((nt) => this._loop(nt));
  };

  CompressorViewer3D.prototype._render = function () {
    const canvas = this.canvas;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(rect.width);
    const H = Math.round(rect.height);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // Subtle CAD grid backdrop
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.05)';
    ctx.lineWidth = 1;
    const step = 36;
    for (let x = 0; x < W; x += step) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = 0; y < H; y += step) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    if (!this.meshes || !this.data) return;

    const { rotFaces, statFaces, scaleRef } = this.meshes;
    const baseScale = (Math.min(W, H) * 0.44 * this.zoom) / scaleRef;
    const fovDist = scaleRef * 4.8;
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const cr = Math.cos(this.spinAngle), sr = Math.sin(this.spinAngle);

    function xform(p, isRot) {
      let x = p[0], y = p[1], z = p[2];
      if (isRot) {
        const y2 = y * cr - z * sr;
        const z2 = y * sr + z * cr;
        y = y2; z = z2;
      }
      // Yaw around Y
      const x1 = x * cy + z * sy;
      const z1 = -x * sy + z * cy;
      // Pitch around X
      const y2 = y * cp - z1 * sp;
      const z2 = y * sp + z1 * cp;
      return [x1, y2, z2];
    }

    const drawList = [];

    function pushFaces(faces, isRot) {
      for (let i = 0; i < faces.length; i++) {
        const f = faces[i];
        const v = f.v;
        const tv = new Array(v.length);
        let zSum = 0;
        for (let k = 0; k < v.length; k++) {
          const tp = xform(v[k], isRot);
          tv[k] = tp;
          zSum += tp[2];
        }
        // Normal in camera space
        const e1x = tv[1][0] - tv[0][0], e1y = tv[1][1] - tv[0][1], e1z = tv[1][2] - tv[0][2];
        const e2x = tv[2][0] - tv[0][0], e2y = tv[2][1] - tv[0][1], e2z = tv[2][2] - tv[0][2];
        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        const nlen = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= nlen; ny /= nlen; nz /= nlen;
        if (f.twoSided && nz < 0) { nx = -nx; ny = -ny; nz = -nz; }

        drawList.push({
          tv,
          zAvg: zSum / v.length,
          nx, ny, nz,
          rgb: f.rgb,
          alpha: f.alpha,
          spec: f.spec,
        });
      }
    }

    pushFaces(rotFaces, true);
    pushFaces(statFaces, false);

    // Painter's depth sort (back to front)
    drawList.sort((a, b) => a.zAvg - b.zAvg);

    const cx = W * 0.5;
    const cyS = H * 0.52;

    for (let i = 0; i < drawList.length; i++) {
      const f = drawList[i];
      const tv = f.tv;
      ctx.beginPath();
      for (let k = 0; k < tv.length; k++) {
        const persp = fovDist / Math.max(scaleRef * 0.5, fovDist - tv[k][2]);
        const sx = cx + tv[k][0] * baseScale * persp;
        const syS = cyS - tv[k][1] * baseScale * persp;
        if (k === 0) ctx.moveTo(sx, syS);
        else ctx.lineTo(sx, syS);
      }
      ctx.closePath();
      ctx.fillStyle = shadeColor(f.rgb, f.nx, f.ny, f.nz, 18, f.spec, f.alpha);
      ctx.fill();
      if (f.alpha >= 0.85) {
        ctx.strokeStyle = 'rgba(10,18,30,0.22)';
        ctx.lineWidth = 0.5;
        ctx.stroke();
      }
    }

    // Center axis arrow (airflow direction) in full / stage mode
    if (this.viewMode !== 'blade') {
      const pA = xform([-scaleRef * 0.92, 0, 0], false);
      const pB = xform([scaleRef * 0.96, 0, 0], false);
      const sA = [cx + pA[0] * baseScale * (fovDist / (fovDist - pA[2])), cyS - pA[1] * baseScale * (fovDist / (fovDist - pA[2]))];
      const sB = [cx + pB[0] * baseScale * (fovDist / (fovDist - pB[2])), cyS - pB[1] * baseScale * (fovDist / (fovDist - pB[2]))];
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = 'rgba(56,189,248,0.45)';
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(sA[0], sA[1]); ctx.lineTo(sB[0], sB[1]); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#38bdf8';
      ctx.font = '10.5px ' + getComputedStyle(document.body).fontFamily;
      ctx.fillText('Вход p₁*', sA[0] - 20, sA[1] - 8);
      ctx.fillText('Выход p₂*', sB[0] - 28, sB[1] - 8);
    }

    // Update HUD
    if (this.hudEl) {
      const st = this.data.stages[clamp(this.selectedStageIdx, 0, this.data.stages.length - 1)];
      if (this.viewMode === 'blade') {
        this.hudEl.innerHTML =
          `Лопатка РК ст. ${st.globalIndex} (${st.rotorSections[2].cascade.family})<br>` +
          `h = ${(st.hRotor * 1000).toFixed(1)} мм • b = ${(st.chordR * 1000).toFixed(1)} мм<br>` +
          `Закрутка Δγ = ${st.twistDeg.toFixed(1)}° • ${st.material.short}`;
      } else {
        this.hudEl.innerHTML =
          `Выбрана ст. ${st.globalIndex}: ${st.p2Bar.toFixed(2)} бар • ${(st.Tt2 - 273.15).toFixed(0)} °C<br>` +
          `z_РК = ${st.zRotor} • z_НА = ${st.zStator}${st.isTandemOGV ? ' (2× ВА)' : ''}<br>` +
          `σ_общ = ${st.stress.sigmaTotalRootMPa.toFixed(0)} МПа (n_т = ${st.stress.sfYield.toFixed(2)})`;
      }
    }
  };

  root.CompressorViewer3D = CompressorViewer3D;
})(typeof self !== 'undefined' ? self : this);
