/* eslint-disable */
/**
 * High-DPI Canvas 2D visualizations for ОК-30:
 * - Meridional flowpath with animated streamlines & click-to-select-stage
 * - Velocity triangles (inlet 1 & exit 2) with Euler closure
 * - 2D airfoil cascade lattice (rotor or stator) with camber/stagger/deviation
 * - 5-section radial twist overlay
 * - p_t/T_t chart, DH/DF/Mach chart, Root stress chart, Spanwise stress chart,
 *   Campbell vibration diagram, and approximate compressor operating map.
 */
(function (root) {
  'use strict';

  const MONO = "'Cascadia Mono', 'JetBrains Mono', Consolas, monospace";

  function prepCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return null;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(rect.width);
    const H = Math.round(rect.height);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    return { ctx, W, H };
  }

  function niceTicks(min, max, count) {
    const span = max - min || 1;
    const raw = span / Math.max(2, count || 5);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    let step = mag;
    if (norm > 5) step = 10 * mag;
    else if (norm > 2) step = 5 * mag;
    else if (norm > 1) step = 2 * mag;
    const start = Math.floor(min / step) * step;
    const end = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = start; v <= end + step * 0.001; v += step) ticks.push(v);
    return { min: start, max: end, step, ticks };
  }

  function drawArrow(ctx, x0, y0, x1, y1, color, lw, headLen) {
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 2) return;
    const hl = Math.min(headLen || 9, len * 0.45);
    const ang = Math.atan2(dy, dx);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lw || 2;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - hl * Math.cos(ang - 0.36), y1 - hl * Math.sin(ang - 0.36));
    ctx.lineTo(x1 - hl * Math.cos(ang + 0.36), y1 - hl * Math.sin(ang + 0.36));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // =========================================================================
  // 1. MERIDIONAL FLOWPATH (with clickable stage zones & particles)
  // =========================================================================
  const flowPhase = { t: 0, lastHit: [] };

  function drawMeridional(canvas, data, selectedStageIdx, animT) {
    const c = prepCanvas(canvas);
    if (!c || !data) return;
    const { ctx, W, H } = c;
    const stages = data.stages;
    const last = stages[stages.length - 1];
    const zMax = last.axialPos.zStatorEnd;
    let rMax = 0.05;
    for (const s of stages) rMax = Math.max(rMax, s.geo1.rTip, s.geo2.rTip);

    const padL = 56, padR = 46, padT = 34, padB = 38;
    const plotW = W - padL - padR;
    const halfH = (H - padT - padB) * 0.5;
    const yMid = padT + halfH;
    // Scale keeping pleasant proportions
    const sx = plotW / (zMax * 1.06);
    const sy = (halfH * 0.88) / rMax;

    const toX = (z) => padL + (z + zMax * 0.03) * sx;
    const toY = (r) => yMid - r * sy;
    const toYb = (r) => yMid + r * sy;

    // Axis centerline
    ctx.save();
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = 'rgba(138, 160, 189, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL - 20, yMid); ctx.lineTo(W - padR + 20, yMid); ctx.stroke();
    ctx.restore();

    // Subtle vertical shaft body
    const hitBoxes = [];

    // Draw casing intercooler gap schematic if 2 casings
    if (data.intercooler && data.casings.length === 2) {
      const lpEnd = data.casings[0].stages[data.casings[0].stages.length - 1];
      const hpStart = data.casings[1].stages[0];
      const x0 = toX(lpEnd.axialPos.zStatorEnd) + 4;
      const x1 = toX(hpStart.axialPos.zRotorStart) - 4;
      const xm = 0.5 * (x0 + x1);
      // Ducts up/down to cooler symbol
      ctx.fillStyle = 'rgba(45, 212, 191, 0.12)';
      ctx.strokeStyle = 'rgba(45, 212, 191, 0.65)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(x0, padT + 4, Math.max(24, x1 - x0), 28, 6);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#5eead4';
      ctx.font = `600 9.5px ${MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(`ПО ${data.intercooler.TtOutC.toFixed(0)}°C`, xm, padT + 17);
      ctx.fillText(`−${data.intercooler.heatRejectedMW.toFixed(1)} МВт`, xm, padT + 27);
      // Vertical connector arrows
      ctx.strokeStyle = 'rgba(45,212,191,0.4)';
      ctx.beginPath();
      ctx.moveTo(x0 + 8, toY(lpEnd.geo3.rTip)); ctx.lineTo(x0 + 8, padT + 32);
      ctx.moveTo(x1 - 8, padT + 32); ctx.lineTo(x1 - 8, toY(hpStart.geo1.rTip));
      ctx.stroke();
    }

    // Draw upper and lower blade rows for every stage
    for (let i = 0; i < stages.length; i++) {
      const st = stages[i];
      const isSel = i === selectedStageIdx;
      const xR0 = toX(st.axialPos.zRotorStart);
      const xR1 = toX(st.axialPos.zRotorEnd);
      const xS0 = toX(st.axialPos.zStatorStart);
      const xS1 = toX(st.axialPos.zStatorEnd);
      const xEnd = xS1;

      hitBoxes.push({ idx: i, x0: xR0 - 2, x1: xEnd + 2 });

      if (isSel) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
        ctx.fillRect(xR0 - 2, padT - 4, xEnd - xR0 + 4, H - padT - padB + 8);
      }

      // Draw rotor trapezoid top & bottom
      function poly(pts, fill, stroke, lw) {
        ctx.beginPath();
        pts.forEach((p, k) => (k === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 0.8; ctx.stroke(); }
      }

      const rCol = st.material.color;
      // Top rotor blade
      poly(
        [[xR0, toY(st.geo1.rHub)], [xR1, toY(st.geo2.rHub)], [xR1, toY(st.geo2.rTip)], [xR0, toY(st.geo1.rTip)]],
        isSel ? '#ffffff' : rCol,
        '#09101b',
        isSel ? 1.4 : 0.7
      );
      // Bottom rotor blade (mirror)
      poly(
        [[xR0, toYb(st.geo1.rHub)], [xR1, toYb(st.geo2.rHub)], [xR1, toYb(st.geo2.rTip)], [xR0, toYb(st.geo1.rTip)]],
        isSel ? '#ffffff' : rCol,
        '#09101b',
        isSel ? 1.4 : 0.7
      );

      // Stator vane (translucent cyan/amber for tandem OGV)
      const sCol = st.isTandemOGV ? 'rgba(245, 158, 11, 0.58)' : 'rgba(56, 189, 248, 0.34)';
      const sStroke = st.isTandemOGV ? '#f59e0b' : 'rgba(56,189,248,0.65)';
      poly([[xS0, toY(st.geo2.rHub)], [xS1, toY(st.geo3.rHub)], [xS1, toY(st.geo3.rTip)], [xS0, toY(st.geo2.rTip)]], sCol, sStroke, 0.7);
      poly([[xS0, toYb(st.geo2.rHub)], [xS1, toYb(st.geo3.rHub)], [xS1, toYb(st.geo3.rTip)], [xS0, toYb(st.geo2.rTip)]], sCol, sStroke, 0.7);

      // Stage number label
      if (stages.length <= 20 || i % 2 === 0 || isSel) {
        ctx.fillStyle = isSel ? '#38bdf8' : '#7b93b2';
        ctx.font = `${isSel ? '700' : '500'} 10px ${MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText(String(st.globalIndex), 0.5 * (xR0 + xS1), H - 14);
      }
    }

    // Draw continuous hub & tip casing curves per casing
    for (const cas of data.casings) {
      const sts = cas.stages;
      // Upper hub drum fill
      ctx.beginPath();
      ctx.moveTo(toX(sts[0].axialPos.zRotorStart), yMid);
      for (const s of sts) {
        ctx.lineTo(toX(s.axialPos.zRotorStart), toY(s.geo1.rHub));
        ctx.lineTo(toX(s.axialPos.zStatorEnd), toY(s.geo3.rHub));
      }
      ctx.lineTo(toX(sts[sts.length - 1].axialPos.zStatorEnd), yMid);
      ctx.closePath();
      ctx.fillStyle = 'rgba(55, 76, 108, 0.38)';
      ctx.fill();

      // Lower hub drum fill
      ctx.beginPath();
      ctx.moveTo(toX(sts[0].axialPos.zRotorStart), yMid);
      for (const s of sts) {
        ctx.lineTo(toX(s.axialPos.zRotorStart), toYb(s.geo1.rHub));
        ctx.lineTo(toX(s.axialPos.zStatorEnd), toYb(s.geo3.rHub));
      }
      ctx.lineTo(toX(sts[sts.length - 1].axialPos.zStatorEnd), yMid);
      ctx.closePath();
      ctx.fill();

      // Casing outer lines
      ctx.strokeStyle = '#60a5fa';
      ctx.lineWidth = 1.6;
      [toY, toYb].forEach((fn) => {
        ctx.beginPath();
        sts.forEach((s, k) => {
          if (k === 0) ctx.moveTo(toX(s.axialPos.zRotorStart), fn(s.geo1.rTip));
          else ctx.lineTo(toX(s.axialPos.zRotorStart), fn(s.geo1.rTip));
          ctx.lineTo(toX(s.axialPos.zStatorEnd), fn(s.geo3.rTip));
        });
        ctx.stroke();
      });

      // Animated streamlines (3 radial fractions in upper + lower half)
      const phase = (animT || 0) * 0.45;
      ctx.fillStyle = 'rgba(125, 211, 252, 0.85)';
      for (const fr of [0.22, 0.5, 0.78]) {
        for (let k = 0; k < 4; k++) {
          const u = ((phase + k * 0.25 + fr * 0.17) % 1);
          const fIdx = u * (sts.length - 1);
          const idx = Math.floor(fIdx);
          const s = sts[idx];
          const sN = sts[Math.min(sts.length - 1, idx + 1)];
          const t = fIdx - idx;
          const z = s.axialPos.zRotorStart + (sN.axialPos.zStatorEnd - s.axialPos.zRotorStart) * t;
          const rH = s.geo1.rHub + (sN.geo3.rHub - s.geo1.rHub) * t;
          const rT = s.geo1.rTip + (sN.geo3.rTip - s.geo1.rTip) * t;
          const r = rH + (rT - rH) * fr;
          const px = toX(z);
          ctx.beginPath(); ctx.arc(px, toY(r), 1.8, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.arc(px, toYb(r), 1.8, 0, Math.PI * 2); ctx.fill();
        }
      }
    }

    // Dimension callouts (D_k1, h1, h_last, L_ax)
    const st0 = stages[0];
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `600 10.5px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText(`D_к1=${(st0.geo1.rTip * 2000).toFixed(0)} мм`, 8, padT + 10);
    ctx.fillText(`h₁=${(st0.hRotor * 1000).toFixed(1)} мм`, 8, toY(st0.rMean) + 4);
    ctx.textAlign = 'right';
    ctx.fillText(`h_выx=${(last.hRotor * 1000).toFixed(1)} мм`, W - 8, toY(last.rMean) + 4);
    ctx.fillText(`p₂*=${last.p2Bar.toFixed(1)} бар`, W - 8, padT + 10);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#8aa0bd';
    ctx.fillText(`Осевая длина тракта L_ax = ${data.summary.totalAxialLength.toFixed(2)} м`, W * 0.5, 16);

    flowPhase.lastHit = hitBoxes;
    return hitBoxes;
  }

  // =========================================================================
  // 2. VELOCITY TRIANGLES (Inlet 1 & Exit 2 side-by-side)
  // =========================================================================
  function drawVelocityTriangles(canvas, stage, spanIdx) {
    const c = prepCanvas(canvas);
    if (!c || !stage) return;
    const { ctx, W, H } = c;
    const sec = stage.rotorSections[spanIdx];

    const vMax = Math.max(sec.u, sec.w1, sec.w2, sec.c1, sec.c2, sec.ca1) * 1.15;
    const leftCx = W * 0.28;
    const rightCx = W * 0.74;
    const topY = 58;
    const botY = H - 56;
    const scale = Math.min((botY - topY) / Math.max(120, sec.ca1 * 1.15), (W * 0.40) / Math.max(150, vMax));

    function drawTri(cx, isInlet) {
      const ca = isInlet ? sec.ca1 : sec.ca2;
      const cu = isInlet ? sec.cu1 : sec.cu2;
      const wu = isInlet ? sec.wu1 : sec.wu2;
      const u = sec.u;
      const cMag = isInlet ? sec.c1 : sec.c2;
      const wMag = isInlet ? sec.w1 : sec.w2;
      const alpha = isInlet ? sec.alpha1Deg : sec.alpha2Deg;
      const beta = isInlet ? sec.beta1Deg : sec.beta2Deg;

      // Anchor tip of vectors (leading edge or trailing edge point)
      const tipY = botY - ca * scale * 0.1;
      const baseY = tipY - ca * scale;
      // Place u spanning symmetrically around cx
      const uLen = u * scale;
      const xStart = cx + uLen * 0.35 - Math.max(cu, 0) * scale * 0.5;
      const tipX = xStart + cu * scale; // endpoint of c vector!
      const baseX = xStart; // axial start
      const uLeftX = tipX - uLen; // since c = w + u => w starts at baseX, ends at tipX - u? Wait:
      // Let's draw standard textbook triangle meeting at common origin (baseX, baseY):
      // Origin O = (ox, oy) at top-center; axial line points down (+y = axial z, +x = tangential u)
      const ox = cx - (cu + wu) * 0.22 * scale;
      const oy = baseY;
      const axY = oy + ca * scale;
      const cEndX = ox + cu * scale;
      const wEndX = ox + wu * scale; // wu is negative

      // Axial reference dashed line
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(138, 160, 189, 0.4)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(ox, oy - 10); ctx.lineTo(ox, axY + 14); ctx.stroke();
      ctx.restore();

      // Vectors: c (cyan), w (coral), u (amber) closing w -> c!
      drawArrow(ctx, ox, oy, cEndX, axY, '#38bdf8', 2.4, 10);
      drawArrow(ctx, ox, oy, wEndX, axY, '#fb7185', 2.4, 10);
      drawArrow(ctx, wEndX, axY, cEndX, axY, '#f59e0b', 2.4, 10);

      // c_a vertical indicator
      ctx.fillStyle = 'rgba(148,163,184,0.7)';
      ctx.font = `10px ${MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(`c_a${isInlet ? '1' : '2'}=${ca.toFixed(0)}`, ox + 4, oy + ca * scale * 0.5);

      // Angle arcs from axial
      function angleArc(angDeg, color, r, lbl) {
        if (Math.abs(angDeg) < 1) return;
        const rad = angDeg * Math.PI / 180;
        const start = Math.PI / 2;
        const end = start - rad; // +x swings angle toward right (CCW from +y down? wait +y is down so screen angle = atan2(dy,dx) = pi/2 - rad!)
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(ox, oy, r, Math.min(start, end), Math.max(start, end));
        ctx.stroke();
        const mid = 0.5 * (start + end);
        ctx.fillStyle = color;
        ctx.font = `600 10px ${MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText(lbl, ox + (r + 15) * Math.cos(mid), oy + (r + 15) * Math.sin(mid) + 3);
      }
      angleArc(alpha, '#38bdf8', 30, `α${isInlet ? '₁' : '₂'} ${alpha.toFixed(1)}°`);
      angleArc(-beta, '#fb7185', 46, `β${isInlet ? '₁' : '₂'} ${beta.toFixed(1)}°`);

      // Vector labels
      ctx.font = `700 11px ${MONO}`;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(`c${isInlet ? '₁' : '₂'} = ${cMag.toFixed(0)} м/с`, 0.5 * (ox + cEndX) + 18, 0.5 * (oy + axY) - 6);
      ctx.fillStyle = '#fb7185';
      ctx.fillText(`w${isInlet ? '₁' : '₂'} = ${wMag.toFixed(0)} м/с`, 0.5 * (ox + wEndX) - 24, 0.5 * (oy + axY) - 6);
      ctx.fillStyle = '#f59e0b';
      ctx.fillText(`u = ${u.toFixed(0)} м/с`, 0.5 * (wEndX + cEndX), axY + 18);

      // Header
      ctx.fillStyle = '#e6eef9';
      ctx.font = `700 12px ${MONO}`;
      ctx.fillText(isInlet ? 'ВХОД В РК (сечение 1)' : 'ВЫХОД ИЗ РК (сечение 2)', cx, 24);
      ctx.fillStyle = '#8aa0bd';
      ctx.font = `10.5px ${MONO}`;
      ctx.fillText(
        isInlet ? `M_w1 = ${sec.Mw1.toFixed(3)} • c_u1 = ${cu.toFixed(1)} м/с` : `DH = ${sec.deHaller.toFixed(3)} • c_u2 = ${cu.toFixed(1)} м/с`,
        cx,
        40
      );
    }

    // Divider line
    ctx.strokeStyle = 'rgba(33, 50, 75, 0.8)';
    ctx.beginPath(); ctx.moveTo(W * 0.5, 16); ctx.lineTo(W * 0.5, H - 16); ctx.stroke();

    drawTri(leftCx, true);
    drawTri(rightCx, false);

    // Bottom legend
    ctx.font = `10.5px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#8aa0bd';
    ctx.fillText(`Замыкание: c = w + u  |  Вектор u направлен вправо (+u)  |  Поток направлен вниз (+z)  |  Высота сечения: ${sec.label}`, W * 0.5, H - 12);
  }

  // =========================================================================
  // 3. 2D AIRFOIL CASCADE LATTICE
  // =========================================================================
  function drawCascade(canvas, stage, spanIdx, rowMode) {
    const c = prepCanvas(canvas);
    if (!c || !stage) return;
    const { ctx, W, H } = c;
    const isRotor = rowMode !== 'stator';
    const sec = isRotor ? stage.rotorSections[spanIdx] : stage.statorSections[spanIdx];
    const foil = sec.airfoil;
    const pitch = isRotor
      ? (2 * Math.PI * sec.r) / stage.zRotor
      : (2 * Math.PI * sec.r) / stage.zStator;

    const nBlades = 4;
    const totalU = pitch * nBlades + foil.uSpan;
    const scale = Math.min((W * 0.52) / Math.max(0.01, foil.axialChord * 1.4), (H * 0.80) / Math.max(0.02, totalU));
    const cx = W * 0.5;
    const cy = H * 0.52;

    // Reference axial guide lines
    const zMinX = cx - foil.axialChord * 0.5 * scale;
    const zMaxX = cx + foil.axialChord * 0.5 * scale;
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(138, 160, 189, 0.25)';
    ctx.beginPath(); ctx.moveTo(zMinX, 16); ctx.lineTo(zMinX, H - 16); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(zMaxX, 16); ctx.lineTo(zMaxX, H - 16); ctx.stroke();
    ctx.restore();

    const baseOffsets = [-1.5, -0.5, 0.5, 1.5];
    baseOffsets.forEach((mult, idx) => {
      const uy = cy - mult * pitch * scale;
      const isFocus = idx === 1;
      ctx.beginPath();
      foil.axialPoly.forEach((pt, k) => {
        const px = cx + pt[0] * scale;
        const py = uy - pt[1] * scale;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = isFocus
        ? (isRotor ? stage.material.color : '#38bdf8')
        : 'rgba(100, 130, 170, 0.35)';
      ctx.fill();
      ctx.strokeStyle = isFocus ? '#f8fafc' : 'rgba(148,163,184,0.45)';
      ctx.lineWidth = isFocus ? 1.5 : 0.9;
      ctx.stroke();

      // Camber line on focal blade
      if (isFocus) {
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = '#09101b';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        foil.axialCamber.forEach((pt, k) => {
          const px = cx + pt[0] * scale;
          const py = uy - pt[1] * scale;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
        ctx.restore();

        // Inlet & exit flow arrows
        const inAng = (isRotor ? sec.beta1Deg : sec.alpha2Deg) * Math.PI / 180;
        const outAng = (isRotor ? sec.beta2Deg : sec.alpha3Deg) * Math.PI / 180;
        const le = foil.axialCamber[0];
        const te = foil.axialCamber[foil.axialCamber.length - 1];
        const leX = cx + le[0] * scale, leY = uy - le[1] * scale;
        const teX = cx + te[0] * scale, teY = uy - te[1] * scale;
        const al = 52;
        drawArrow(ctx, leX - Math.cos(inAng) * al, leY + Math.sin(inAng) * al, leX - 4, leY, '#fb7185', 2, 8);
        drawArrow(ctx, teX + 4, teY, teX + Math.cos(outAng) * al, teY - Math.sin(outAng) * al, '#2dd4bf', 2, 8);

        ctx.font = `600 10px ${MONO}`;
        ctx.fillStyle = '#fb7185';
        ctx.textAlign = 'right';
        ctx.fillText(
          `${isRotor ? 'β₁' : 'α₂'} ${(isRotor ? sec.beta1Deg : sec.alpha2Deg).toFixed(1)}°`,
          leX - Math.cos(inAng) * al - 4,
          leY + Math.sin(inAng) * al
        );
        ctx.fillStyle = '#2dd4bf';
        ctx.textAlign = 'left';
        ctx.fillText(
          `${isRotor ? 'β₂' : 'α₃'} ${(isRotor ? sec.beta2Deg : sec.alpha3Deg).toFixed(1)}°`,
          teX + Math.cos(outAng) * al + 4,
          teY - Math.sin(outAng) * al
        );
      }
    });

    // Pitch t indicator between blade 2 and 3
    const y1 = cy - 0.5 * pitch * scale;
    const y2 = cy + 0.5 * pitch * scale;
    const pxT = W - 44;
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(pxT, y1); ctx.lineTo(pxT, y2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(pxT - 5, y1); ctx.lineTo(pxT + 5, y1); ctx.moveTo(pxT - 5, y2); ctx.lineTo(pxT + 5, y2); ctx.stroke();
    ctx.fillStyle = '#f59e0b';
    ctx.font = `600 10px ${MONO}`;
    ctx.textAlign = 'right';
    ctx.fillText(`t=${(pitch * 1000).toFixed(1)}`, pxT - 6, 0.5 * (y1 + y2) + 3);

    // Top badge
    ctx.fillStyle = '#e6eef9';
    ctx.font = `700 11.5px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText(
      `${isRotor ? 'РК' : stage.isTandemOGV ? '2× ВА' : 'НА'} • ${foil.family} • γ=${sec.cascade.staggerDeg.toFixed(1)}° • θ=${sec.cascade.camberDeg.toFixed(1)}° • δ=${sec.cascade.deviationDeg.toFixed(1)}°`,
      12,
      20
    );
  }

  // =========================================================================
  // 4. 5-SECTION RADIAL TWIST OVERLAY
  // =========================================================================
  function drawTwistOverlay(canvas, stage) {
    const c = prepCanvas(canvas);
    if (!c || !stage) return;
    const { ctx, W, H } = c;
    const secs = stage.rotorSections;
    let maxExtent = 0.01;
    for (const s of secs) {
      for (const p of s.airfoil.axialPoly) {
        maxExtent = Math.max(maxExtent, Math.abs(p[0]), Math.abs(p[1]));
      }
    }
    const scale = (Math.min(W, H) * 0.40) / maxExtent;
    const cx = W * 0.5;
    const cy = H * 0.52;

    // Crosshairs
    ctx.strokeStyle = 'rgba(138, 160, 189, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(20, cy); ctx.lineTo(W - 20, cy); ctx.moveTo(cx, 20); ctx.lineTo(cx, H - 20); ctx.stroke();

    const cols = ['#38bdf8', '#22d3ee', '#2dd4bf', '#facc15', '#fb7185'];
    secs.forEach((s, i) => {
      ctx.beginPath();
      s.airfoil.axialPoly.forEach((p, k) => {
        const px = cx + p[0] * scale;
        const py = cy - p[1] * scale;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = cols[i] + '18';
      ctx.fill();
      ctx.strokeStyle = cols[i];
      ctx.lineWidth = i === 0 || i === 4 ? 2 : 1.3;
      ctx.stroke();
    });

    // Legend
    ctx.font = `600 10.5px ${MONO}`;
    secs.forEach((s, i) => {
      const lx = 14 + i * Math.min(108, (W - 28) / 5);
      ctx.fillStyle = cols[i];
      ctx.fillRect(lx, H - 20, 9, 9);
      ctx.fillStyle = '#cbd5e1';
      ctx.textAlign = 'left';
      ctx.fillText(`${Math.round(s.spanFrac * 100)}% γ=${s.cascade.staggerDeg.toFixed(0)}°`, lx + 13, H - 12);
    });
  }

  // =========================================================================
  // 5. GENERIC MULTI-SERIES LINE CHART (with hover tooltip helper)
  // =========================================================================
  function drawLineChart(canvas, opts) {
    const c = prepCanvas(canvas);
    if (!c) return;
    const { ctx, W, H } = c;
    const padL = opts.padL || 52;
    const padR = opts.padR || 50;
    const padT = 28;
    const padB = 34;
    const pW = W - padL - padR;
    const pH = H - padT - padB;

    const xs = opts.xs;
    const yL = niceTicks(opts.yLeftMin, opts.yLeftMax, 4);
    const yR = opts.yRightMin !== undefined ? niceTicks(opts.yRightMin, opts.yRightMax, 4) : null;

    const toX = (i) => padL + (xs.length === 1 ? pW * 0.5 : (i / (xs.length - 1)) * pW);
    const toYL = (v) => padT + pH - ((v - yL.min) / (yL.max - yL.min || 1)) * pH;
    const toYR = (v) => yR ? padT + pH - ((v - yR.min) / (yR.max - yR.min || 1)) * pH : toYL(v);

    // Grid
    ctx.strokeStyle = 'rgba(33, 50, 75, 0.7)';
    ctx.lineWidth = 1;
    ctx.font = `10px ${MONO}`;
    for (const v of yL.ticks) {
      const y = toYL(v);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.fillStyle = opts.leftColor || '#8aa0bd';
      ctx.textAlign = 'right';
      ctx.fillText(opts.fmtLeft ? opts.fmtLeft(v) : v.toFixed(1), padL - 6, y + 3);
    }
    if (yR) {
      for (const v of yR.ticks) {
        const y = toYR(v);
        ctx.fillStyle = opts.rightColor || '#f59e0b';
        ctx.textAlign = 'left';
        ctx.fillText(opts.fmtRight ? opts.fmtRight(v) : v.toFixed(0), W - padR + 6, y + 3);
      }
    }

    // X ticks
    ctx.fillStyle = '#8aa0bd';
    ctx.textAlign = 'center';
    const xStep = Math.max(1, Math.ceil(xs.length / 10));
    xs.forEach((lbl, i) => {
      if (i % xStep === 0 || i === xs.length - 1) ctx.fillText(lbl, toX(i), H - 14);
    });
    if (opts.xTitle) {
      ctx.fillStyle = '#5d7392';
      ctx.fillText(opts.xTitle, padL + pW * 0.5, H - 2);
    }

    // Reference threshold lines
    if (opts.thresholds) {
      for (const th of opts.thresholds) {
        const y = th.axis === 'right' ? toYR(th.val) : toYL(th.val);
        if (y < padT - 4 || y > padT + pH + 4) continue;
        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = th.color;
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
        ctx.restore();
        ctx.fillStyle = th.color;
        ctx.font = `600 9.5px ${MONO}`;
        ctx.textAlign = 'left';
        ctx.fillText(th.label, padL + 4, y - 3);
      }
    }

    // Highlight selected stage column
    if (typeof opts.highlightIdx === 'number' && opts.highlightIdx >= 0 && opts.highlightIdx < xs.length) {
      const hx = toX(opts.highlightIdx);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, padT + pH); ctx.stroke();
    }

    // Series
    for (const s of opts.series) {
      const yFn = s.axis === 'right' ? toYR : toYL;
      ctx.save();
      if (s.dash) ctx.setLineDash(s.dash);
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width || 2;
      ctx.beginPath();
      s.vals.forEach((v, i) => {
        const x = toX(i), y = yFn(v);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();

      if (s.dots !== false) {
        ctx.fillStyle = s.color;
        s.vals.forEach((v, i) => {
          ctx.beginPath(); ctx.arc(toX(i), yFn(v), i === opts.highlightIdx ? 4.2 : 2.3, 0, Math.PI * 2); ctx.fill();
        });
      }
    }

    // Top Legend
    let lx = padL;
    ctx.font = `600 10px ${MONO}`;
    ctx.textAlign = 'left';
    for (const s of opts.series) {
      ctx.fillStyle = s.color;
      ctx.fillRect(lx, 10, 10, 4);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(s.label, lx + 14, 15);
      lx += ctx.measureText(s.label).width + 26;
    }

    return { padL, padR, pW, count: xs.length };
  }

  function drawPTChart(canvas, data, selIdx) {
    const sts = data.stages;
    return drawLineChart(canvas, {
      xs: sts.map((s) => String(s.globalIndex)),
      xTitle: 'Ступень',
      yLeftMin: 0,
      yLeftMax: Math.max(32, data.summary.pOutBar * 1.08),
      yRightMin: Math.min(0, data.summary.T1C - 10),
      yRightMax: Math.max(...sts.map((s) => s.Tt2 - 273.15)) * 1.12,
      leftColor: '#38bdf8',
      rightColor: '#f59e0b',
      fmtLeft: (v) => v.toFixed(0),
      fmtRight: (v) => v.toFixed(0) + '°',
      highlightIdx: selIdx,
      series: [
        { label: 'p₂*, бар', color: '#38bdf8', vals: sts.map((s) => s.p2Bar), axis: 'left' },
        { label: 'T₂*, °C', color: '#f59e0b', vals: sts.map((s) => s.Tt2 - 273.15), axis: 'right' },
      ],
    });
  }

  function drawAeroChart(canvas, data, selIdx) {
    const sts = data.stages;
    return drawLineChart(canvas, {
      xs: sts.map((s) => String(s.globalIndex)),
      xTitle: 'Ступень',
      yLeftMin: 0.25,
      yLeftMax: 1.05,
      yRightMin: 0.3,
      yRightMax: Math.max(1.4, data.summary.maxMach * 1.08),
      leftColor: '#2dd4bf',
      rightColor: '#fb7185',
      fmtLeft: (v) => v.toFixed(2),
      fmtRight: (v) => v.toFixed(2),
      highlightIdx: selIdx,
      thresholds: [
        { val: 0.70, color: '#2dd4bf', label: 'DH ≥ 0.70' },
        { val: 0.55, color: '#f59e0b', label: 'DF ≤ 0.55' },
        { val: 1.00, axis: 'right', color: 'rgba(251,113,133,0.65)', label: 'M=1.0' },
      ],
      series: [
        { label: 'DH_РК', color: '#2dd4bf', vals: sts.map((s) => s.dhRotor) },
        { label: 'DF_РК', color: '#f59e0b', vals: sts.map((s) => s.dfRotor) },
        { label: 'M_w1,к', color: '#fb7185', vals: sts.map((s) => s.Mw1Tip), axis: 'right' },
      ],
    });
  }

  function drawStressChart(canvas, data, selIdx) {
    const sts = data.stages;
    const maxY = Math.max(...sts.map((s) => s.material.yieldMPa)) * 1.08;
    return drawLineChart(canvas, {
      xs: sts.map((s) => String(s.globalIndex)),
      xTitle: 'Ступень',
      yLeftMin: 0,
      yLeftMax: maxY,
      yRightMin: 0,
      yRightMax: Math.max(4.5, Math.max(...sts.map((s) => s.stress.sfYield)) * 1.15),
      leftColor: '#fb7185',
      rightColor: '#2dd4bf',
      fmtLeft: (v) => v.toFixed(0),
      fmtRight: (v) => v.toFixed(1),
      highlightIdx: selIdx,
      series: [
        { label: 'σ₀.₂(T)', color: '#94a3b8', vals: sts.map((s) => s.material.yieldMPa), dash: [4, 4], dots: false },
        { label: 'σ_общ, МПа', color: '#fb7185', vals: sts.map((s) => s.stress.sigmaTotalRootMPa) },
        { label: 'σ_ц, МПа', color: '#38bdf8', vals: sts.map((s) => s.stress.sigmaCentRootMPa) },
        { label: 'n_т', color: '#2dd4bf', vals: sts.map((s) => s.stress.sfYield), axis: 'right' },
      ],
    });
  }

  function drawSpanStress(canvas, stage) {
    const sp = stage.stress.spanStress;
    return drawLineChart(canvas, {
      xs: sp.map((p) => Math.round(p.spanFrac * 100) + '%'),
      xTitle: 'Высота лопатки (0% корень → 100% вершина)',
      yLeftMin: 0,
      yLeftMax: Math.max(100, stage.stress.sigmaTotalRootMPa * 1.18),
      leftColor: '#e6eef9',
      fmtLeft: (v) => v.toFixed(0),
      padR: 20,
      series: [
        { label: 'σ_общ, МПа', color: '#fb7185', vals: sp.map((p) => p.sigmaTotalMPa), width: 2.5 },
        { label: 'σ_ц, МПа', color: '#38bdf8', vals: sp.map((p) => p.sigmaCentMPa) },
        { label: 'σ_изг, МПа', color: '#f59e0b', vals: sp.map((p) => p.sigmaBendMPa) },
      ],
    });
  }

  // =========================================================================
  // 6. CAMPBELL DIAGRAM
  // =========================================================================
  function drawCampbell(canvas, stage) {
    const c = prepCanvas(canvas);
    if (!c || !stage) return;
    const { ctx, W, H } = c;
    const vib = stage.vibration;
    const nDesign = vib.fRot * 60;
    const nMax = nDesign * 1.25;
    const f1_at = (rpm) => Math.sqrt(vib.f1_static ** 2 + vib.southwellB * (rpm / 60) ** 2);
    const fMax = Math.max(f1_at(nMax) * 1.35, 4 * (nMax / 60) * 1.15);

    const padL = 54, padR = 24, padT = 28, padB = 36;
    const pW = W - padL - padR, pH = H - padT - padB;
    const toX = (n) => padL + (n / nMax) * pW;
    const toY = (f) => padT + pH - (f / fMax) * pH;

    // Grid
    const yT = niceTicks(0, fMax, 5);
    ctx.strokeStyle = 'rgba(33, 50, 75, 0.7)';
    ctx.font = `10px ${MONO}`;
    for (const v of yT.ticks) {
      if (v > fMax * 1.01) continue;
      ctx.beginPath(); ctx.moveTo(padL, toY(v)); ctx.lineTo(W - padR, toY(v)); ctx.stroke();
      ctx.fillStyle = '#8aa0bd'; ctx.textAlign = 'right'; ctx.fillText(v.toFixed(0), padL - 6, toY(v) + 3);
    }
    const xT = niceTicks(0, nMax, 5);
    for (const n of xT.ticks) {
      if (n > nMax * 1.01) continue;
      ctx.fillStyle = '#8aa0bd'; ctx.textAlign = 'center'; ctx.fillText((n / 1000).toFixed(1) + 'k', toX(n), H - 14);
    }
    ctx.fillStyle = '#5d7392';
    ctx.fillText('Обороты ротора, об/мин', padL + pW * 0.5, H - 2);

    // Operating band (95%..105% RPM)
    ctx.fillStyle = 'rgba(45, 212, 191, 0.08)';
    ctx.fillRect(toX(nDesign * 0.95), padT, toX(nDesign * 1.05) - toX(nDesign * 0.95), pH);
    ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = '#2dd4bf';
    ctx.beginPath(); ctx.moveTo(toX(nDesign), padT); ctx.lineTo(toX(nDesign), padT + pH); ctx.stroke();
    ctx.restore();

    // Excitation harmonic rays (1x, 2x, 3x, 4x)
    [1, 2, 3, 4].forEach((k) => {
      const fEnd = k * (nMax / 60);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.42)';
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(toX(0), toY(0));
      if (fEnd <= fMax) {
        ctx.lineTo(toX(nMax), toY(fEnd));
        ctx.fillStyle = '#f59e0b'; ctx.textAlign = 'right';
        ctx.fillText(`${k}×`, toX(nMax) - 2, toY(fEnd) - 3);
      } else {
        const nHit = (fMax / k) * 60;
        ctx.lineTo(toX(nHit), toY(fMax));
        ctx.fillStyle = '#f59e0b'; ctx.textAlign = 'left';
        ctx.fillText(`${k}×`, toX(nHit) + 2, toY(fMax) + 10);
      }
      ctx.stroke();
    });

    // Natural frequency curve f1(n)
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const n = (nMax * i) / 40;
      const y = toY(f1_at(n));
      if (i === 0) ctx.moveTo(toX(n), y);
      else ctx.lineTo(toX(n), y);
    }
    ctx.stroke();

    // Operating point dot
    const fOp = vib.f1_rot;
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath(); ctx.arc(toX(nDesign), toY(fOp), 5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#09101b'; ctx.lineWidth = 1.5; ctx.stroke();

    ctx.fillStyle = '#e6eef9';
    ctx.font = `600 10.5px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText(`f₁(100%) = ${fOp.toFixed(0)} Гц (${vib.fOrder.toFixed(2)}×)`, padL + 6, 16);
    ctx.fillStyle = '#8aa0bd';
    ctx.textAlign = 'right';
    ctx.fillText(`BPF НА: ${(stage.zStator * vib.fRot / 1000).toFixed(1)} кГц`, W - padR, 16);
  }

  // =========================================================================
  // 7. APPROXIMATE COMPRESSOR MAP (pi* vs G)
  // =========================================================================
  function drawCompressorMap(canvas, data) {
    const c = prepCanvas(canvas);
    if (!c || !data) return;
    const { ctx, W, H } = c;
    const map = data.map;

    let gMin = Infinity, gMax = -Infinity, pMin = Infinity, pMax = -Infinity;
    for (const l of map.lines) {
      for (const pt of l.points) {
        gMin = Math.min(gMin, pt.g); gMax = Math.max(gMax, pt.g);
        pMin = Math.min(pMin, pt.pi); pMax = Math.max(pMax, pt.pi);
      }
    }
    gMin = Math.max(0, gMin * 0.88); gMax *= 1.08;
    pMin = Math.max(1, pMin * 0.85); pMax *= 1.08;

    const padL = 52, padR = 24, padT = 28, padB = 36;
    const pW = W - padL - padR, pH = H - padT - padB;
    const toX = (g) => padL + ((g - gMin) / (gMax - gMin)) * pW;
    const toY = (pi) => padT + pH - ((pi - pMin) / (pMax - pMin)) * pH;

    // Grid
    ctx.strokeStyle = 'rgba(33, 50, 75, 0.7)';
    ctx.font = `10px ${MONO}`;
    for (const v of niceTicks(pMin, pMax, 5).ticks) {
      if (v < pMin || v > pMax) continue;
      ctx.beginPath(); ctx.moveTo(padL, toY(v)); ctx.lineTo(W - padR, toY(v)); ctx.stroke();
      ctx.fillStyle = '#8aa0bd'; ctx.textAlign = 'right'; ctx.fillText(v.toFixed(0), padL - 6, toY(v) + 3);
    }
    for (const g of niceTicks(gMin, gMax, 5).ticks) {
      if (g < gMin || g > gMax) continue;
      ctx.fillStyle = '#8aa0bd'; ctx.textAlign = 'center'; ctx.fillText(g.toFixed(0), toX(g), H - 14);
    }
    ctx.fillStyle = '#5d7392';
    ctx.fillText('Расход воздуха G, кг/с', padL + pW * 0.5, H - 2);

    // Speed lines
    for (const line of map.lines) {
      const is100 = Math.abs(line.nRel - 1) < 0.01;
      ctx.strokeStyle = is100 ? '#38bdf8' : 'rgba(148, 163, 184, 0.55)';
      ctx.lineWidth = is100 ? 2.4 : 1.4;
      ctx.beginPath();
      line.points.forEach((pt, k) => {
        if (k === 0) ctx.moveTo(toX(pt.g), toY(pt.pi));
        else ctx.lineTo(toX(pt.g), toY(pt.pi));
      });
      ctx.stroke();
      const lastPt = line.points[line.points.length - 1];
      ctx.fillStyle = is100 ? '#38bdf8' : '#8aa0bd';
      ctx.textAlign = 'left';
      ctx.fillText(line.label, toX(lastPt.g) + 3, toY(lastPt.pi) + 3);
    }

    // Surge line
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = '#fb7185';
    ctx.lineWidth = 2;
    ctx.beginPath();
    map.surgePoints.forEach((pt, k) => (k === 0 ? ctx.moveTo(toX(pt.g), toY(pt.pi)) : ctx.lineTo(toX(pt.g), toY(pt.pi))));
    ctx.stroke();
    ctx.restore();

    // Working line
    ctx.strokeStyle = '#2dd4bf';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    map.workingLine.forEach((pt, k) => (k === 0 ? ctx.moveTo(toX(pt.g), toY(pt.pi)) : ctx.lineTo(toX(pt.g), toY(pt.pi))));
    ctx.stroke();

    // Design point
    const dp = map.designPoint;
    ctx.fillStyle = '#facc15';
    ctx.beginPath(); ctx.arc(toX(dp.g), toY(dp.pi), 5.5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#09101b'; ctx.lineWidth = 1.6; ctx.stroke();

    // Labels
    ctx.font = `600 10px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fb7185'; ctx.fillText('Помпаж', padL + 6, 15);
    ctx.fillStyle = '#2dd4bf'; ctx.fillText('Раб. линия', padL + 62, 15);
    ctx.fillStyle = '#facc15';
    ctx.textAlign = 'right';
    ctx.fillText(`Запас ΔK_уст ≈ ${map.surgeMarginPct.toFixed(1)}%`, W - padR, 15);
  }

  root.CompressorCharts = {
    drawMeridional,
    drawVelocityTriangles,
    drawCascade,
    drawTwistOverlay,
    drawPTChart,
    drawAeroChart,
    drawStressChart,
    drawSpanStress,
    drawCampbell,
    drawCompressorMap,
    getMeridionalHits: () => flowPhase.lastHit,
  };
})(typeof self !== 'undefined' ? self : this);
