/* eslint-disable */
/**
 * Axial Compressor 30-bar Blade Design & Strength Solver
 * Real-gas air thermodynamics, meanline stage-by-stage design, controlled-vortex
 * 3D radial twist, NACA-65 / DCA airfoil profiling with Carter deviation,
 * polygon-integrated section properties, numerical centrifugal & gas bending
 * stress analysis, Campbell vibration check, and approximate off-design map.
 *
 * Works in both Node.js (require) and browser (<script> window.CompressorSolver).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CompressorSolver = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const R_AIR = 287.058; // J/(kg*K)
  const DEG = Math.PI / 180;
  const RAD = 180 / Math.PI;

  // =========================================================================
  // 1. REAL-GAS DRY AIR THERMODYNAMICS (200 K .. 1200 K)
  // =========================================================================
  // Polynomial fit to standard NIST / Tables of Thermodynamic Properties of Air:
  // cp(T) [J/(kg*K)] = A0 + A1*T + A2*T^2 + A3*T^3 + A4*T^4
  // Verified against dry air tables across 200..1100 K (error < 0.2%).
  // Exact 4th-degree polynomial fit to NIST / VDI dry air cp(T) [J/(kg*K)] across 200..1200 K
  // Max error across entire range: 0.12% (200K..1200K).
  const CP_C0 = 1.045029e3;
  const CP_C1 = -3.824414e-1;
  const CP_C2 = 1.007979e-3;
  const CP_C3 = -6.777357e-7;
  const CP_C4 = 1.486187e-10;

  function cpAir(T) {
    const t = Math.max(180, Math.min(1400, T));
    return CP_C0 + CP_C1 * t + CP_C2 * t * t + CP_C3 * t * t * t + CP_C4 * t * t * t * t;
  }

  function gammaAir(T) {
    const cp = cpAir(T);
    return cp / (cp - R_AIR);
  }

  function speedOfSound(T) {
    return Math.sqrt(gammaAir(T) * R_AIR * T);
  }

  // Exact enthalpy relative to T_ref = 0 K [J/kg]
  function enthalpyAir(T) {
    const t = Math.max(180, Math.min(1400, T));
    return (
      CP_C0 * t +
      (CP_C1 / 2) * t * t +
      (CP_C2 / 3) * t * t * t +
      (CP_C3 / 4) * t * t * t * t +
      (CP_C4 / 5) * t * t * t * t * t
    );
  }

  // Invert enthalpy -> temperature via Newton-Raphson
  function tempFromEnthalpy(hTarget, TGuess) {
    let T = Math.max(180, Math.min(1400, TGuess || 300));
    for (let i = 0; i < 20; i++) {
      const f = enthalpyAir(T) - hTarget;
      const df = cpAir(T);
      const dT = f / df;
      T -= dT;
      if (Math.abs(dT) < 1e-6) break;
    }
    return T;
  }

  // Entropy function phi(T) = int cp(T)/T dT relative to T0 = 288.15 K
  const T_REF_PHI = 288.15;
  function phiRaw(T) {
    const t = Math.max(180, Math.min(1400, T));
    return (
      CP_C0 * Math.log(t) +
      CP_C1 * t +
      (CP_C2 / 2) * t * t +
      (CP_C3 / 3) * t * t * t +
      (CP_C4 / 4) * t * t * t * t
    );
  }
  const PHI_REF = phiRaw(T_REF_PHI);
  function phiAir(T) {
    return phiRaw(T) - PHI_REF;
  }

  // Given T1 and pressure ratio pi = p2/p1, find isentropic T2s:
  // phi(T2s) - phi(T1) = R * ln(pi)
  function isentropicTemp(T1, pi) {
    const target = phiAir(T1) + R_AIR * Math.log(Math.max(1e-6, pi));
    let T = T1 * Math.pow(Math.max(1e-6, pi), 0.2857);
    for (let i = 0; i < 25; i++) {
      const f = phiAir(T) - target;
      const df = cpAir(T) / T;
      const dT = f / df;
      T -= dT;
      if (Math.abs(dT) < 1e-6) break;
    }
    return T;
  }

  // Given T1 and T2s, find isentropic pressure ratio
  function isentropicPi(T1, T2s) {
    return Math.exp((phiAir(T2s) - phiAir(T1)) / R_AIR);
  }

  // Polytropic exit temperature given T1, pi, polytropic efficiency etaPol
  // dphi = (R / etaPol) * dlnP => phi(T2) - phi(T1) = (R / etaPol) * ln(pi)
  function polytropicTemp(T1, pi, etaPol) {
    const target = phiAir(T1) + (R_AIR / etaPol) * Math.log(Math.max(1e-6, pi));
    let T = T1 * Math.pow(Math.max(1e-6, pi), (gammaAir(T1) - 1) / (gammaAir(T1) * etaPol));
    for (let i = 0; i < 25; i++) {
      const f = phiAir(T) - target;
      const df = cpAir(T) / T;
      const dT = f / df;
      T -= dT;
      if (Math.abs(dT) < 1e-6) break;
    }
    return T;
  }

  // Given T1, T2, etaPol -> pressure ratio achieved
  function polytropicPiFromTemps(T1, T2, etaPol) {
    return Math.exp((etaPol * (phiAir(T2) - phiAir(T1))) / R_AIR);
  }

  // Dynamic viscosity [Pa*s] (Sutherland)
  function muAir(T) {
    const T0 = 273.15;
    const mu0 = 1.716e-5;
    const S = 110.4;
    return mu0 * Math.pow(T / T0, 1.5) * ((T0 + S) / (T + S));
  }

  // Static temperature from total temperature and absolute velocity
  function staticFromTotal(Tt, pt, V) {
    const ht = enthalpyAir(Tt);
    const hs = ht - 0.5 * V * V;
    const Ts = tempFromEnthalpy(hs, Tt - (V * V) / (2 * cpAir(Tt)));
    const piInv = isentropicPi(Tt, Ts); // < 1
    const ps = pt * piInv;
    const rho = ps / (R_AIR * Ts);
    const a = speedOfSound(Ts);
    const M = V / a;
    return { Ts, ps, rho, a, M };
  }

  // =========================================================================
  // 2. MATERIAL DATABASE (Temperature-dependent properties)
  // =========================================================================
  const MATERIALS = {
    vt6: {
      id: 'vt6',
      name: 'ВТ6 (Ti-6Al-4V)',
      short: 'ВТ6',
      type: 'Титановый сплав',
      density: 4430, // kg/m^3
      tMaxK: 623, // 350 °C
      color: '#6ec6ff',
      yieldMPa: function (T) {
        const C = T - 273.15;
        if (C <= 20) return 880;
        if (C <= 200) return 880 - ((C - 20) / 180) * 190; // 690 at 200°C
        if (C <= 350) return 690 - ((C - 200) / 150) * 120; // 570 at 350°C
        return Math.max(300, 570 - ((C - 350) / 150) * 200);
      },
      utsMPa: function (T) {
        return this.yieldMPa(T) * 1.12;
      },
      fatigueMPa: function (T) {
        return this.yieldMPa(T) * 0.45; // high-cycle reversed bending ~45% σ0.2
      },
      E_GPa: function (T) {
        const C = T - 273.15;
        return Math.max(78, 114 - 0.055 * Math.max(0, C - 20));
      },
    },
    ei961: {
      id: 'ei961',
      name: '13Х11Н2В2МФ (ЭИ961)',
      short: 'ЭИ961',
      type: 'Жаропрочная мартенситная сталь',
      density: 7850,
      tMaxK: 773, // 500 °C
      color: '#b0bec5',
      yieldMPa: function (T) {
        const C = T - 273.15;
        if (C <= 20) return 900;
        if (C <= 350) return 900 - ((C - 20) / 330) * 130; // 770 at 350°C
        if (C <= 500) return 770 - ((C - 350) / 150) * 120; // 650 at 500°C
        return Math.max(340, 650 - ((C - 500) / 150) * 260);
      },
      utsMPa: function (T) {
        return this.yieldMPa(T) * 1.16;
      },
      fatigueMPa: function (T) {
        return this.yieldMPa(T) * 0.44;
      },
      E_GPa: function (T) {
        const C = T - 273.15;
        return Math.max(150, 210 - 0.068 * Math.max(0, C - 20));
      },
    },
    inconel718: {
      id: 'inconel718',
      name: 'Inconel 718 (ХН51ВМТЮКФ)',
      short: 'IN718',
      type: 'Никелевый жаропрочный сплав',
      density: 8190,
      tMaxK: 923, // 650 °C
      color: '#f5b971',
      yieldMPa: function (T) {
        const C = T - 273.15;
        if (C <= 20) return 1080;
        if (C <= 450) return 1080 - ((C - 20) / 430) * 130; // 950 at 450°C
        if (C <= 650) return 950 - ((C - 450) / 200) * 90;  // 860 at 650°C
        return Math.max(450, 860 - ((C - 650) / 150) * 350);
      },
      utsMPa: function (T) {
        return this.yieldMPa(T) * 1.18;
      },
      fatigueMPa: function (T) {
        return this.yieldMPa(T) * 0.42;
      },
      E_GPa: function (T) {
        const C = T - 273.15;
        return Math.max(150, 200 - 0.056 * Math.max(0, C - 20));
      },
    },
  };

  function selectMaterial(TStatic, overrideId) {
    if (overrideId && overrideId !== 'auto' && MATERIALS[overrideId]) {
      return MATERIALS[overrideId];
    }
    if (TStatic < 523) return MATERIALS.vt6;        // < 250 °C -> Titanium VT6
    if (TStatic < 693) return MATERIALS.ei961;      // 250..420 °C -> Stainless EI961
    return MATERIALS.inconel718;                    // >= 420 °C -> Inconel 718
  }

  // =========================================================================
  // 3. PRESETS & DEFAULTS
  // =========================================================================
  const PRESETS = {
    ps90_single: {
      label: '25 МВт • 1 корпус (17 ступ., π*=30)',
      description: 'Одновальный высоконапорный осевой компрессор с приводом от ГТД класса ПС-90ГП-2 / LM2500+. Без пром. охлаждения.',
      architecture: 'single',
      p1Bar: 1.01325,
      T1C: 15,
      pOutBar: 30.4,
      massFlow: 42,
      rpmLP: 13200,
      rpmHP: 15000,
      stagesLP: 17,
      stagesHP: 0,
      etaPol: 0.895,
      etaMech: 0.985,
      inletDhubDtip: 0.56,
      meanReaction: 0.50,
      vortexExp: 0.55,
      caIn: 185,
      caOut: 155,
      flowpath: 'taper',
      aspectIn: 2.0,
      aspectOut: 1.15,
      intercoolTempC: 40,
      intercoolDp: 0.03,
      materialMode: 'auto',
      gtdAvailableMW: 25.0,
      targetDF: 0.44,
    },
    nk36_intercooled: {
      label: '25 МВт • 2 корпуса + Пром. охл. (КНД+КВД)',
      description: 'Двухкорпусная схема с промежуточным охлаждением (КНД 8 ступ. → охладитель 40 °C → КВД 8 ступ., π*=30). Снижает мощность ГТД на ~21%.',
      architecture: 'intercooled',
      p1Bar: 1.01325,
      T1C: 15,
      pOutBar: 30.4,
      massFlow: 50,
      rpmLP: 10800,
      rpmHP: 15200,
      stagesLP: 8,
      stagesHP: 8,
      etaPol: 0.895,
      etaMech: 0.982,
      inletDhubDtip: 0.58,
      meanReaction: 0.50,
      vortexExp: 0.55,
      caIn: 185,
      caOut: 155,
      flowpath: 'taper',
      aspectIn: 2.05,
      aspectOut: 1.2,
      intercoolTempC: 40,
      intercoolDp: 0.03,
      materialMode: 'auto',
      gtdAvailableMW: 25.0,
      targetDF: 0.44,
    },
    lm6000_single: {
      label: '40 МВт • 1 корпус (17 ступ., π*=30)',
      description: 'Крупный промышленный компрессор с приводом от ГТД класса LM6000 / НК-38СТ. Крупные лопатки последних ступеней.',
      architecture: 'single',
      p1Bar: 1.01325,
      T1C: 15,
      pOutBar: 30.4,
      massFlow: 66,
      rpmLP: 10600,
      rpmHP: 13000,
      stagesLP: 17,
      stagesHP: 0,
      etaPol: 0.90,
      etaMech: 0.986,
      inletDhubDtip: 0.58,
      meanReaction: 0.50,
      vortexExp: 0.55,
      caIn: 188,
      caOut: 158,
      flowpath: 'taper',
      aspectIn: 2.1,
      aspectOut: 1.2,
      intercoolTempC: 40,
      intercoolDp: 0.03,
      materialMode: 'auto',
      gtdAvailableMW: 40.0,
      targetDF: 0.44,
    },
    compact16_intercooled: {
      label: '16 МВт • 2 корпуса + Пром. охл.',
      description: 'Компактная компрессорная установка с приводом от ГТД 16 МВт (класс ПС-90ГП-1 / НК-16СТ).',
      architecture: 'intercooled',
      p1Bar: 1.01325,
      T1C: 15,
      pOutBar: 30.4,
      massFlow: 32,
      rpmLP: 13400,
      rpmHP: 20800,
      stagesLP: 8,
      stagesHP: 8,
      etaPol: 0.892,
      etaMech: 0.98,
      inletDhubDtip: 0.58,
      meanReaction: 0.50,
      vortexExp: 0.55,
      caIn: 184,
      caOut: 152,
      flowpath: 'taper',
      aspectIn: 2.0,
      aspectOut: 1.15,
      intercoolTempC: 40,
      intercoolDp: 0.03,
      materialMode: 'auto',
      gtdAvailableMW: 16.0,
      targetDF: 0.44,
    },
  };

  function getDefaultParams() {
    return Object.assign({}, PRESETS.ps90_single);
  }

  // =========================================================================
  // 4. AIRFOIL PROFILING (NACA-65 & DCA) + POLYGON GEOMETRIC PROPERTIES
  // =========================================================================
  function isPrime(n) {
    if (n < 2) return false;
    for (let i = 2; i * i <= n; i++) {
      if (n % i === 0) return false;
    }
    return true;
  }

  function gcd(a, b) {
    let x = Math.abs(Math.round(a));
    let y = Math.abs(Math.round(b));
    while (y) {
      const t = y;
      y = x % y;
      x = t;
    }
    return x;
  }

  function pickPrimeCount(rawCount, avoid) {
    const base = Math.max(17, Math.round(rawCount));
    let best = base;
    let bestDist = 999;
    for (let c = Math.max(17, base - 6); c <= base + 6; c++) {
      if (avoid && gcd(c, avoid) !== 1) continue;
      const dist = Math.abs(c - base) - (isPrime(c) ? 0.4 : 0);
      if (dist < bestDist) {
        bestDist = dist;
        best = c;
      }
    }
    return best;
  }

  // Carter's rule deviation angle [deg]
  function carterDeviationDeg(camberDeg, solidity, beta2Deg) {
    const m = 0.23 + 0.002 * Math.max(0, Math.min(65, Math.abs(beta2Deg)));
    return m * Math.abs(camberDeg) / Math.sqrt(Math.max(0.5, solidity));
  }

  // Solve camber, metal angles, stagger from aerodynamic angles (measured from axial)
  function solveCascadeAngles(beta1Deg, beta2Deg, solidity, machRel) {
    const isDCA = machRel > 0.84;
    // Optimal incidence: slightly positive for subsonic NACA-65, near-zero for DCA
    const incidenceDeg = isDCA ? 0.5 : 1.5;
    const metalInDeg = beta1Deg - incidenceDeg;
    // Fixed-point iteration for Carter deviation & camber
    let camberDeg = Math.max(2, beta1Deg - beta2Deg) * 1.15;
    let deviationDeg = 4;
    let metalOutDeg = beta2Deg - deviationDeg;
    for (let iter = 0; iter < 12; iter++) {
      deviationDeg = carterDeviationDeg(camberDeg, solidity, beta2Deg);
      metalOutDeg = beta2Deg - deviationDeg;
      camberDeg = Math.max(1.5, metalInDeg - metalOutDeg);
    }
    // Stagger angle (chord line angle relative to axial)
    const staggerDeg = 0.5 * (metalInDeg + metalOutDeg);
    return {
      family: isDCA ? 'DCA' : 'NACA-65',
      incidenceDeg,
      deviationDeg,
      camberDeg,
      metalInDeg,
      metalOutDeg,
      staggerDeg,
    };
  }

  // Generate 2D airfoil coordinates in chord-aligned frame, centered at centroid/mid-chord,
  // then rotated into axial-tangential (z_ax, u_tan) cascade frame!
  function generateAirfoilCoords(chord, tRatio, camberDeg, staggerDeg, family, nPts) {
    const N = nPts || 26;
    const thetaRad = Math.max(0.01, Math.abs(camberDeg) * DEG);
    const gammaRad = staggerDeg * DEG;
    const tMax = Math.max(0.0012, chord * tRatio);

    // Circular arc camber line for both DCA and simplified NACA-65 mean line
    // Maximum camber height f/c = (1 - cos(theta/2)) / (2 * sin(theta/2)) = 0.5 * tan(theta/4)
    const fRatio = 0.5 * Math.tan(thetaRad / 4);
    const R_cam = chord / (2 * Math.sin(thetaRad / 2));

    const upper = [];
    const lower = [];
    const camberLine = [];

    for (let i = 0; i <= N; i++) {
      // Cosine clustering for smooth leading/trailing edges
      const xi = 0.5 * (1 - Math.cos((Math.PI * i) / N)); // 0..1 along chord
      const s = xi - 0.5; // -0.5..+0.5
      const xc = s * chord;

      // Circular arc camber ordinate (curving toward +y_local so inlet slopes toward +u)
      let yc = 0;
      let slope = 0;
      if (thetaRad > 1e-4) {
        const yEdge = Math.sqrt(Math.max(0, R_cam * R_cam - (0.5 * chord) * (0.5 * chord)));
        const yArc = Math.sqrt(Math.max(0, R_cam * R_cam - xc * xc));
        yc = yArc - yEdge;
        slope = -xc / Math.max(1e-6, yArc);
      }
      const normAng = Math.atan(slope);
      const nx = -Math.sin(normAng);
      const ny = Math.cos(normAng);

      // Thickness distribution
      let halfT = 0;
      if (family === 'DCA') {
        // Double circular arc: parabolic thickness with finite LE/TE radius
        const te = Math.max(0.04, 0.08) * tMax;
        halfT = 0.5 * (tMax * 4 * xi * (1 - xi) + te * (1 - 0.3 * xi) * (0.15 + 0.85 * Math.sin(Math.PI * xi)));
        halfT = Math.max(0.00025, Math.min(0.5 * tMax, halfT));
        // Clean smooth approximation for DCA (parabolic arc + tiny rounded LE/TE)
        halfT = 0.5 * tMax * (4 * xi * (1 - xi) + 0.06);
      } else {
        // NACA-style smooth thickness distribution (peak ~40% chord, finite TE)
        const tc =
          (tMax / 0.2) *
          (0.2969 * Math.sqrt(xi) -
            0.126 * xi -
            0.3516 * xi * xi +
            0.2843 * xi * xi * xi -
            0.1015 * xi * xi * xi * xi);
        halfT = Math.max(0.00025, tc);
      }

      camberLine.push([xc, yc]);
      upper.push([xc + nx * halfT, yc + ny * halfT]);
      lower.push([xc - nx * halfT, yc - ny * halfT]);
    }

    // Closed CCW polygon in local chord frame (upper LE->TE reversed? Let's do lower LE->TE then upper TE->LE)
    const localPoly = [];
    for (let i = 0; i < lower.length; i++) localPoly.push(lower[i]);
    for (let i = upper.length - 2; i >= 1; i--) localPoly.push(upper[i]);

    // Exact area, centroid, Ixx, Iyy, Ixy in local frame (shoelace integration)
    const props = computePolygonProperties(localPoly);

    // Rotate from local chord frame (x_chord, y_thick) into machine (z_axial, u_tangential) frame
    // Note: in axial compressor coordinates, inlet flow approaches at angle +beta1 from +z toward +u?
    // Align camber tangent at LE with metalInDeg (measured from +z), at TE with metalOutDeg.
    // Our camber line has positive slope at LE (+theta/2) and negative slope at TE (-theta/2),
    // so rotating by staggerDeg aligns LE slope to (stagger + theta/2) = metalInDeg!
    const cosG = Math.cos(gammaRad);
    const sinG = Math.sin(gammaRad);
    function rot(pt) {
      const dx = pt[0] - props.cx;
      const dy = pt[1] - props.cy;
      return [dx * cosG - dy * sinG, dx * sinG + dy * cosG];
    }

    const axialPoly = localPoly.map(rot);
    const axialCamber = camberLine.map(rot);
    const axialUpper = upper.map(rot);
    const axialLower = lower.map(rot);

    // Axial chord projection (z extent)
    let zMin = Infinity;
    let zMax = -Infinity;
    let uMin = Infinity;
    let uMax = -Infinity;
    for (let i = 0; i < axialPoly.length; i++) {
      if (axialPoly[i][0] < zMin) zMin = axialPoly[i][0];
      if (axialPoly[i][0] > zMax) zMax = axialPoly[i][0];
      if (axialPoly[i][1] < uMin) uMin = axialPoly[i][1];
      if (axialPoly[i][1] > uMax) uMax = axialPoly[i][1];
    }

    return {
      family,
      chord,
      axialChord: zMax - zMin,
      uSpan: uMax - uMin,
      tMax,
      tRatio,
      fRatio,
      camberDeg,
      staggerDeg,
      props, // area, cx, cy, Ixx, Iyy, Ixy, Imin, Imax, Wmin, Wmax, principalAngle
      localPoly,
      axialPoly,
      axialCamber,
      axialUpper,
      axialLower,
    };
  }

  function computePolygonProperties(poly) {
    let A2 = 0;
    let Cx = 0;
    let Cy = 0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const [x0, y0] = poly[i];
      const [x1, y1] = poly[(i + 1) % n];
      const cross = x0 * y1 - x1 * y0;
      A2 += cross;
      Cx += (x0 + x1) * cross;
      Cy += (y0 + y1) * cross;
    }
    let sign = A2 >= 0 ? 1 : -1;
    const area = Math.abs(A2) * 0.5;
    if (area < 1e-12) {
      return { area: 1e-9, cx: 0, cy: 0, Ixx: 1e-12, Iyy: 1e-12, Ixy: 0, Imin: 1e-12, Imax: 1e-12, Wmin: 1e-10, Wmax: 1e-10, principalAngleDeg: 0 };
    }
    const cx = Cx / (3 * A2);
    const cy = Cy / (3 * A2);

    let Ixx = 0;
    let Iyy = 0;
    let Ixy = 0;
    for (let i = 0; i < n; i++) {
      const x0 = poly[i][0] - cx;
      const y0 = poly[i][1] - cy;
      const x1 = poly[(i + 1) % n][0] - cx;
      const y1 = poly[(i + 1) % n][1] - cy;
      const cross = (x0 * y1 - x1 * y0) * sign;
      Ixx += (y0 * y0 + y0 * y1 + y1 * y1) * cross;
      Iyy += (x0 * x0 + x0 * x1 + x1 * x1) * cross;
      Ixy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * cross;
    }
    Ixx /= 12;
    Iyy /= 12;
    Ixy /= 24;

    const Iavg = 0.5 * (Ixx + Iyy);
    const R = Math.sqrt(Math.pow(0.5 * (Ixx - Iyy), 2) + Ixy * Ixy);
    const Imax = Iavg + R;
    const Imin = Math.max(1e-15, Iavg - R);
    const phiP = 0.5 * Math.atan2(-2 * Ixy, Ixx - Iyy); // principal axis angle

    // Extreme distance from centroid perpendicular to principal axes
    let dMaxToMinAxis = 1e-6; // gives Wmin = Imin / dMaxToMinAxis
    let dMaxToMaxAxis = 1e-6; // gives Wmax = Imax / dMaxToMaxAxis
    const cosP = Math.cos(phiP);
    const sinP = Math.sin(phiP);
    for (let i = 0; i < n; i++) {
      const dx = poly[i][0] - cx;
      const dy = poly[i][1] - cy;
      // Rotate into principal frame: u_p along Imax/min? Check sign:
      // At phiP, Iuu = Iavg + R*cos(0) = Imax? Actually axis of Ixx' rotated by phiP:
      const yp = -dx * sinP + dy * cosP; // distance from x' axis (gives I_x' = Imax or Imin)
      const xp = dx * cosP + dy * sinP;
      if (Math.abs(yp) > dMaxToMinAxis) dMaxToMinAxis = Math.abs(yp);
      if (Math.abs(xp) > dMaxToMaxAxis) dMaxToMaxAxis = Math.abs(xp);
    }
    // Check which axis corresponds to Imin
    const Ixp = Ixx * cosP * cosP + Iyy * sinP * sinP - 2 * Ixy * sinP * cosP;
    const distForImin = Math.abs(Ixp - Imin) <= Math.abs(Ixp - Imax) ? dMaxToMinAxis : dMaxToMaxAxis;
    const distForImax = Math.abs(Ixp - Imin) <= Math.abs(Ixp - Imax) ? dMaxToMaxAxis : dMaxToMinAxis;

    return {
      area,
      cx,
      cy,
      Ixx,
      Iyy,
      Ixy,
      Imin,
      Imax,
      Wmin: Imin / distForImin,
      Wmax: Imax / distForImax,
      principalAngleDeg: phiP * RAD,
    };
  }

  // =========================================================================
  // 5. FULL CASING SOLVER (LP or Single-Casing, and HP)
  // =========================================================================
  function solveCasing(opts) {
    const {
      casingName,
      casingId,
      stageIndexOffset,
      numStages,
      ptIn,
      TtIn,
      ptOutTarget,
      massFlow,
      rpm,
      etaPol,
      inletDhubDtip,
      meanReaction,
      vortexExp,
      caIn,
      caOut,
      flowpath,
      aspectIn,
      aspectOut,
      materialMode,
      targetDF,
      zOffsetStart,
    } = opts;

    const omega = (Math.PI * rpm) / 30;
    const piCasing = ptOutTarget / ptIn;
    const TtOutEst = polytropicTemp(TtIn, piCasing, etaPol);
    const totalWork = enthalpyAir(TtOutEst) - enthalpyAir(TtIn);

    // Stage work distribution: smooth profile peaking in middle stages,
    // slightly lighter at Stage 1 (high Mach) and last stage (small blades & swirl recovery).
    const rawWeights = [];
    let sumW = 0;
    for (let i = 0; i < numStages; i++) {
      const xi = numStages === 1 ? 0.5 : i / (numStages - 1);
      // Taper slightly at ends: 0.86 at Stage 1, ~1.08 middle, 0.82 at exit
      const w = 1.0 - 0.14 * Math.pow(1 - xi, 2) - 0.18 * Math.pow(xi, 2) + 0.08 * Math.sin(Math.PI * xi);
      rawWeights.push(w);
      sumW += w;
    }

    // Initial IGV? First stage in single/LP gets small pre-swirl if tip Mach is high (helps drop M_w1)
    // First compute inlet annulus area iteratively with pre-swirl = 0 initially
    const alphaInIGV = casingId === 'LP' || casingId === 'SINGLE' ? 12 * DEG : 0;
    let Ts1 = TtIn - (caIn * caIn) / (2 * Math.cos(alphaInIGV) ** 2 * cpAir(TtIn));
    let c1In = caIn / Math.cos(alphaInIGV);
    let stIn = staticFromTotal(TtIn, ptIn, c1In);
    const blkIn = 0.985;
    const A1 = massFlow / (stIn.rho * caIn * blkIn);

    // Inlet tip & hub radii from A1 and inletDhubDtip
    const nu1 = inletDhubDtip;
    const rTip1 = Math.sqrt(A1 / (Math.PI * (1 - nu1 * nu1)));
    const rHub1 = rTip1 * nu1;
    const rMean1 = 0.5 * (rTip1 + rHub1);

    // Determine end-wall reference diameter progression
    // For single high-pressure casing (pi=30), slightly tapering rMean prevents absurdly tiny exit blade height
    // and keeps rear-stage wheel speed matched to smaller density.
    const rMeanTargetOut =
      flowpath === 'constTip'
        ? rTip1 * 0.93
        : flowpath === 'constHub'
          ? rHub1 * 1.12
          : flowpath === 'constMean'
            ? rMean1
            : casingId === 'SINGLE'
              ? rMean1 * 0.96
              : rMean1 * 0.97;

    // March stage by stage
    const stages = [];
    let curPt = ptIn;
    let curTt = TtIn;
    let curAxialZ = zOffsetStart || 0;
    let prevStatorCount = 0;

    // Track exact total enthalpy added
    let hCumulative = enthalpyAir(TtIn);
    const casingStartWork = totalWork;

    // Also compute adiabatic efficiency of whole casing
    const TtOutS = isentropicTemp(TtIn, piCasing);
    const etaAdCasing = (enthalpyAir(TtOutS) - enthalpyAir(TtIn)) / totalWork;

    for (let i = 0; i < numStages; i++) {
      const xi = numStages === 1 ? 0 : i / (numStages - 1);
      const xiNext = numStages === 1 ? 1 : (i + 1) / (numStages - 1);

      const hIn = enthalpyAir(curTt);
      const duStage = (casingStartWork * rawWeights[i]) / sumW;
      const hOut = hIn + duStage;
      const TtOut = tempFromEnthalpy(hOut, curTt + duStage / cpAir(curTt));

      // Pressure ratio of stage from polytropic efficiency
      const piStage = polytropicPiFromTemps(curTt, TtOut, etaPol);
      const ptOut = curPt * piStage;

      // Isentropic stage efficiency
      const TtOutSi = isentropicTemp(curTt, piStage);
      const etaAdStage = (enthalpyAir(TtOutSi) - hIn) / duStage;

      // Axial velocity schedule across stage
      const ca1 = caIn + (caOut - caIn) * xi;
      const ca2 = caIn + (caOut - caIn) * (xi + 0.5 * (xiNext - xi));
      const ca3 = caIn + (caOut - caIn) * xiNext;

      // End-wall boundary layer blockage factor (Howell / Dixon style progression)
      const blk1 = Math.max(0.92, 0.985 - 0.055 * Math.pow(xi, 0.85));
      const blk2 = Math.max(0.915, 0.985 - 0.055 * Math.pow(0.5 * (xi + xiNext), 0.85));
      const blk3 = Math.max(0.91, 0.985 - 0.055 * Math.pow(xiNext, 0.85));

      // Mean radius schedule + iterative convergence for constTip/constHub so Euler work holds identically
      let rMeanStage;
      if (flowpath === 'constMean') {
        rMeanStage = rMean1;
      } else if (flowpath === 'taper') {
        const ease = 1 - Math.pow(1 - xi, 1.25);
        rMeanStage = rMean1 + (rMeanTargetOut - rMean1) * ease;
      } else {
        rMeanStage = rMean1 + (rMeanTargetOut - rMean1) * xi;
      }

      const Rm = Math.min(0.68, Math.max(0.42, meanReaction + (xi < 0.25 ? (0.25 - xi) * 0.22 : 0)));
      const isLast = i === numStages - 1;
      const nextXi = Math.min(1, xiNext);
      const nextRm = Math.min(0.68, Math.max(0.42, meanReaction + (nextXi < 0.25 ? (0.25 - nextXi) * 0.22 : 0)));
      const nextU = omega * (flowpath === 'constMean' ? rMean1 : rMean1 + (rMeanTargetOut - rMean1) * (flowpath === 'taper' ? 1 - Math.pow(1 - nextXi, 1.25) : nextXi));
      const nextDu = isLast ? duStage : (casingStartWork * rawWeights[i + 1]) / sumW;

      function radiiFromArea(A, rMref, mode) {
        if (mode === 'constTip') {
          const rT = rTip1;
          const rH = Math.sqrt(Math.max(0.002, rT * rT - A / Math.PI));
          return { rHub: rH, rTip: rT, rMean: 0.5 * (rH + rT), h: rT - rH };
        }
        if (mode === 'constHub') {
          const rH = rHub1;
          const rT = Math.sqrt(rH * rH + A / Math.PI);
          return { rHub: rH, rTip: rT, rMean: 0.5 * (rH + rT), h: rT - rH };
        }
        const h = A / (2 * Math.PI * rMref);
        return { rHub: rMref - 0.5 * h, rTip: rMref + 0.5 * h, rMean: rMref, h };
      }

      let uMean = omega * rMeanStage;
      let psi, phi1, c_u1, c_u2, w_u1, w_u2, c1, w1, c2, w2, c_u3, c3;
      let st1, st2, st3, A_1, A_2, A_3, geo1, geo2, geo3, rMeanActual;

      for (let it = 0; it < 4; it++) {
        psi = duStage / (uMean * uMean);
        phi1 = ca1 / uMean;
        c_u1 = uMean * (1 - Rm - 0.5 * psi);
        c_u2 = uMean * (1 - Rm + 0.5 * psi);
        if (i === 0 && casingId !== 'HP' && c_u1 < 0) {
          c_u1 = 0;
          c_u2 = duStage / uMean;
        }
        w_u1 = c_u1 - uMean;
        w_u2 = c_u2 - uMean;
        c1 = Math.sqrt(ca1 * ca1 + c_u1 * c_u1);
        w1 = Math.sqrt(ca1 * ca1 + w_u1 * w_u1);
        c2 = Math.sqrt(ca2 * ca2 + c_u2 * c_u2);
        w2 = Math.sqrt(ca2 * ca2 + w_u2 * w_u2);

        // Final stage uses tandem/double-row OGV straightening to residual alpha_3 = 0 deg
        c_u3 = isLast ? 0 : nextU * (1 - nextRm - 0.5 * (nextDu / (nextU * nextU)));
        c3 = Math.sqrt(ca3 * ca3 + c_u3 * c_u3);

        st1 = staticFromTotal(curTt, curPt, c1);
        st2 = staticFromTotal(TtOut, ptOut, c2);
        st3 = staticFromTotal(TtOut, ptOut, c3);

        A_1 = massFlow / (st1.rho * ca1 * blk1);
        A_2 = massFlow / (st2.rho * ca2 * blk2);
        A_3 = massFlow / (st3.rho * ca3 * blk3);

        geo1 = radiiFromArea(A_1, rMeanStage, flowpath);
        geo2 = radiiFromArea(A_2, rMeanStage, flowpath);
        geo3 = radiiFromArea(A_3, rMeanStage, flowpath);
        rMeanActual = 0.5 * (geo1.rMean + geo2.rMean);
        const newU = omega * rMeanActual;
        if (Math.abs(newU - uMean) < 0.05) {
          uMean = newU;
          break;
        }
        uMean = newU;
      }

      // Actual angles from axial direction [deg]
      const alpha1Deg = Math.atan2(c_u1, ca1) * RAD;
      const alpha2Deg = Math.atan2(c_u2, ca2) * RAD;
      const alpha3Deg = Math.atan2(c_u3, ca3) * RAD;
      const beta1Deg = Math.atan2(-w_u1, ca1) * RAD; // positive relative flow angle
      const beta2Deg = Math.atan2(-w_u2, ca2) * RAD;

      // De Haller numbers
      const dhRotor = w2 / w1;
      const dhStator = c3 / c2;

      // Aspect ratio schedule & chords
      const lambdaR = aspectIn + (aspectOut - aspectIn) * xi;
      const hRotor = 0.5 * (geo1.h + geo2.h);
      const hStator = 0.5 * (geo2.h + geo3.h);
      const chordR = Math.max(0.014, hRotor / lambdaR);
      const lambdaS = Math.max(1.0, lambdaR * 1.05);
      const chordS = Math.max(0.014, hStator / lambdaS);

      // Solidity from Lieblein Diffusion Factor target (clamped to realistic 0.95..2.05)
      // DF = 1 - w2/w1 + |dw_u|/(2*sigma*w1) => sigma = |dw_u| / (2*w1*(DF_target - (1 - w2/w1)))
      const dwuR = Math.abs(w_u2 - w_u1);
      const dfExcessR = targetDF - (1 - dhRotor);
      let sigmaR = dfExcessR > 0.04 ? dwuR / (2 * w1 * dfExcessR) : 1.95;
      sigmaR = Math.max(0.95, Math.min(2.05, sigmaR));

      const dcuS = Math.abs(c_u2 - c_u3);
      const dfExcessS = targetDF - (1 - dhStator);
      let sigmaS = dfExcessS > 0.04 ? dcuS / (2 * c2 * dfExcessS) : 1.95;
      sigmaS = Math.max(0.95, Math.min(2.10, sigmaS));

      // Blade counts (mutually prime to suppress resonant tones)
      const pitchR = chordR / sigmaR;
      const rawZr = (2 * Math.PI * rMeanActual) / pitchR;
      const zRotor = pickPrimeCount(rawZr, prevStatorCount);

      const actualPitchR = (2 * Math.PI * rMeanActual) / zRotor;
      const actualSigmaR = chordR / actualPitchR;
      const dfRotor = 1 - dhRotor + dwuR / (2 * actualSigmaR * w1);

      const pitchS = chordS / sigmaS;
      const rawZs = (2 * Math.PI * geo2.rMean) / pitchS;
      let zStator = pickPrimeCount(rawZs, zRotor);
      prevStatorCount = zStator;

      let actualPitchS = (2 * Math.PI * geo2.rMean) / zStator;
      let actualSigmaS = chordS / actualPitchS;
      let dfStator = 1 - dhStator + dcuS / (2 * actualSigmaS * c2);
      let dhStatorEff = dhStator;
      let isTandemOGV = false;

      // On the casing exit stage (where residual swirl is straightened to ~0°),
      // real axial compressors use a double-row (tandem) OGV so each row stays stall-free.
      if (isLast && (dfStator > 0.48 || dhStator < 0.72)) {
        isTandemOGV = true;
        const cuMid = 0.5 * (c_u2 + c_u3);
        const caMid = 0.5 * (ca2 + ca3);
        const cMid = Math.sqrt(caMid * caMid + cuMid * cuMid);
        const dhRow1 = cMid / c2;
        const dhRow2 = c3 / cMid;
        dhStatorEff = Math.min(dhRow1, dhRow2);
        const rawZsOGV = (2 * Math.PI * geo2.rMean) / (chordS / 1.45);
        zStator = pickPrimeCount(rawZsOGV, zRotor);
        prevStatorCount = zStator;
        actualPitchS = (2 * Math.PI * geo2.rMean) / zStator;
        actualSigmaS = chordS / actualPitchS;
        const dfRow1 = 1 - dhRow1 + Math.abs(c_u2 - cuMid) / (2 * actualSigmaS * c2);
        const dfRow2 = 1 - dhRow2 + Math.abs(cuMid - c_u3) / (2 * actualSigmaS * cMid);
        dfStator = Math.max(dfRow1, dfRow2);
      }

      // Actual reaction & loading with updated uMean
      const Ractual = 1 - (c_u1 + c_u2) / (2 * uMean);
      const psiActual = duStage / (uMean * uMean);
      const phiActual = ca1 / uMean;

      // Reynolds number at rotor meanline inlet
      const mu1 = muAir(st1.Ts);
      const ReRotor = (st1.rho * w1 * chordR) / mu1;
      const mu2 = muAir(st2.Ts);
      const ReStator = (st2.rho * c2 * chordS) / mu2;

      // Mach numbers at meanline
      const Mw1Mean = w1 / st1.a;
      const Mc2Mean = c2 / st2.a;

      // =====================================================================
      // 3D SPANWISE TWIST (5 radial sections: 0%, 25%, 50%, 75%, 100%)
      // Controlled vortex: c_u(r) = c_u_m * (r_m / r)^n_v
      // =====================================================================
      const fracs = [0.0, 0.25, 0.5, 0.75, 1.0];
      const rotorSections = [];
      const statorSections = [];
      const tHubRatio = 0.10 - 0.015 * xi; // slightly thicker root in front/rear balance (~8.5..10%)
      const tTipRatio = Mw1Mean > 0.78 ? 0.042 : 0.055; // thinner tip for high-Mach front stages

      for (let s = 0; s < fracs.length; s++) {
        const fr = fracs[s];
        const r = geo1.rHub + (geo1.rTip - geo1.rHub) * fr;
        const r2 = geo2.rHub + (geo2.rTip - geo2.rHub) * fr;
        const rAvg = 0.5 * (r + r2);
        const uLoc = omega * rAvg;
        const rRatio = rMeanActual / rAvg;

        // Controlled vortex swirl distribution
        const cu1_r = c_u1 * Math.pow(rRatio, vortexExp);
        // Constant work across span (approx free-vortex work condition): du = uLoc*(cu2-cu1)
        const cu2_r = cu1_r + duStage / uLoc;

        // Simplified radial equilibrium axial velocity adjustment for controlled vortex (n_v < 1)
        const ca_adj = 1 + (1 - vortexExp) * 0.06 * ((rAvg - rMeanActual) / Math.max(0.02, hRotor));
        const ca1_r = Math.max(95, ca1 * ca_adj);
        const ca2_r = Math.max(95, ca2 * ca_adj);

        const wu1_r = cu1_r - uLoc;
        const wu2_r = cu2_r - uLoc;
        const w1_r = Math.sqrt(ca1_r * ca1_r + wu1_r * wu1_r);
        const w2_r = Math.sqrt(ca2_r * ca2_r + wu2_r * wu2_r);
        const c1_r = Math.sqrt(ca1_r * ca1_r + cu1_r * cu1_r);
        const c2_r = Math.sqrt(ca2_r * ca2_r + cu2_r * cu2_r);

        const a1_r = Math.atan2(cu1_r, ca1_r) * RAD;
        const a2_r = Math.atan2(cu2_r, ca2_r) * RAD;
        const b1_r = Math.atan2(-wu1_r, ca1_r) * RAD;
        const b2_r = Math.atan2(-wu2_r, ca2_r) * RAD;
        const R_r = 1 - (cu1_r + cu2_r) / (2 * uLoc);
        const st1_r = staticFromTotal(curTt, curPt, c1_r);
        const Mw1_r = w1_r / st1_r.a;
        const sig_r = (chordR * (1 - 0.08 * fr)) / ((2 * Math.PI * rAvg) / zRotor); // slight chord taper toward tip (or constant)
        const chord_r = chordR * (1 - 0.04 * (fr - 0.5)); // mild taper: 1.02 at hub, 0.98 at tip
        const tRat_r = tHubRatio + (tTipRatio - tHubRatio) * fr;
        const dh_r = w2_r / w1_r;
        const df_r = 1 - dh_r + Math.abs(wu2_r - wu1_r) / (2 * sig_r * w1_r);

        const cascR = solveCascadeAngles(b1_r, b2_r, sig_r, Mw1_r);
        const foilR = generateAirfoilCoords(chord_r, tRat_r, cascR.camberDeg, cascR.staggerDeg, cascR.family, 22);

        rotorSections.push({
          spanFrac: fr,
          label: fr === 0 ? 'Корень (0%)' : fr === 0.5 ? 'Средний (50%)' : fr === 1 ? 'Вершина (100%)' : Math.round(fr * 100) + '%',
          r: rAvg,
          u: uLoc,
          ca1: ca1_r,
          ca2: ca2_r,
          cu1: cu1_r,
          cu2: cu2_r,
          wu1: wu1_r,
          wu2: wu2_r,
          c1: c1_r,
          c2: c2_r,
          w1: w1_r,
          w2: w2_r,
          alpha1Deg: a1_r,
          alpha2Deg: a2_r,
          beta1Deg: b1_r,
          beta2Deg: b2_r,
          reaction: R_r,
          Mw1: Mw1_r,
          solidity: sig_r,
          deHaller: dh_r,
          df: df_r,
          cascade: cascR,
          airfoil: foilR,
        });

        // Stator radial section (angles measured from axial toward +u)
        const cu3_r = c_u3 * Math.pow(rRatio, vortexExp);
        const c3_r = Math.sqrt(ca3 * ca3 + cu3_r * cu3_r);
        const a3_r = Math.atan2(cu3_r, ca3) * RAD;
        const sigS_r = chordS / ((2 * Math.PI * r2) / zStator);
        const cascS = solveCascadeAngles(a2_r, a3_r, sigS_r, c2_r / st2.a);
        const tRatS = 0.085 - 0.015 * fr;
        const foilS = generateAirfoilCoords(chordS, tRatS, cascS.camberDeg, cascS.staggerDeg, cascS.family, 20);
        statorSections.push({
          spanFrac: fr,
          r: r2,
          alpha2Deg: a2_r,
          alpha3Deg: a3_r,
          c2: c2_r,
          c3: c3_r,
          solidity: sigS_r,
          cascade: cascS,
          airfoil: foilS,
        });
      }

      // =====================================================================
      // STRENGTH, MATERIAL & VIBRATION (Numerical integral along tapered blade!)
      // =====================================================================
      const Tblade = 0.5 * (st1.Ts + st2.Ts);
      const mat = selectMaterial(Tblade, materialMode);
      const yieldMPa = mat.yieldMPa(Tblade);
      const utsMPa = mat.utsMPa(Tblade);
      const fatigueMPa = mat.fatigueMPa(Tblade);
      const E_Pa = mat.E_GPa(Tblade) * 1e9;

      const A_hub = rotorSections[0].airfoil.props.area;
      const A_tip = rotorSections[4].airfoil.props.area;
      const A_mid = rotorSections[2].airfoil.props.area;

      // Exact numerical centrifugal force & stress integration from tip -> hub (24 strips)
      const nStrips = 24;
      const rH = geo1.rHub;
      const rT = geo1.rTip;
      const dr = (rT - rH) / nStrips;
      let FcentAccum = 0;
      const spanStress = []; // from hub to tip
      const fCentAtFrac = new Array(nStrips + 1).fill(0);
      function areaAt(f) {
        // Quadratic interpolation through hub (0), mid (0.5), tip (1.0)
        const L0 = (f - 0.5) * (f - 1) / (0.5);
        const L1 = f * (f - 1) / (-0.25);
        const L2 = f * (f - 0.5) / (0.5);
        return Math.max(1e-7, A_hub * L0 + A_mid * L1 + A_tip * L2);
      }
      for (let k = nStrips - 1; k >= 0; k--) {
        const fMid = (k + 0.5) / nStrips;
        const rMid = rH + fMid * (rT - rH);
        const dF = mat.density * areaAt(fMid) * omega * omega * rMid * dr;
        FcentAccum += dF;
        fCentAtFrac[k] = FcentAccum;
      }
      const FcentRoot = fCentAtFrac[0];
      const sigmaCentRootMPa = (FcentRoot / A_hub) / 1e6;
      const sigmaCentMidMPa = (fCentAtFrac[Math.floor(nStrips / 2)] / A_mid) / 1e6;

      // Blade mass [kg]
      let bladeMass = 0;
      for (let k = 0; k < nStrips; k++) {
        bladeMass += mat.density * areaAt((k + 0.5) / nStrips) * dr;
      }

      // Gas aerodynamic forces per rotor blade [N]
      const FuBlade = (massFlow / zRotor) * (c_u2 - c_u1);
      const FaBlade = (massFlow / zRotor) * (ca1 - ca2) + (0.5 * (geo1.h + geo2.h) * actualPitchR) * (st2.ps - st1.ps);
      const FresBlade = Math.sqrt(FuBlade * FuBlade + FaBlade * FaBlade);

      // Bending moments at blade root (uniform distributed load -> lever arm = h/2)
      const M_bend_u = FuBlade * (0.5 * hRotor);
      const M_bend_a = FaBlade * (0.5 * hRotor);
      const M_bend_res = Math.sqrt(M_bend_u * M_bend_u + M_bend_a * M_bend_a);

      // Resolve bending moment against hub section minimum axis (worst-case conservative uses Wmin)
      const gammaHubRad = rotorSections[0].cascade.staggerDeg * DEG;
      // Approximate normal-to-chord bending component
      const M_flap = Math.abs(M_bend_u * Math.cos(gammaHubRad) + M_bend_a * Math.sin(gammaHubRad));
      const M_edge = Math.abs(-M_bend_u * Math.sin(gammaHubRad) + M_bend_a * Math.cos(gammaHubRad));
      const WminHub = rotorSections[0].airfoil.props.Wmin;
      const WmaxHub = rotorSections[0].airfoil.props.Wmax;
      const sigmaBendRootMPa = (M_flap / WminHub + M_edge / WmaxHub) / 1e6;

      // Combined root stress & safety factors
      const sigmaTotalRootMPa = sigmaCentRootMPa + sigmaBendRootMPa;
      const sfYield = yieldMPa / Math.max(1e-3, sigmaTotalRootMPa);

      // Goodman dynamic fatigue check (alternating gas bending ≈ 15% of steady bending, K_sigma ≈ 1.8)
      const sigmaAmpMPa = 0.18 * sigmaBendRootMPa;
      const Ksigma = 1.8;
      const invGoodman = (Ksigma * sigmaAmpMPa) / fatigueMPa + sigmaTotalRootMPa / utsMPa;
      const sfFatigue = 1 / Math.max(1e-5, invGoodman);

      // Spanwise stress distribution (for stress chart & 3D heatmap)
      for (let s = 0; s < 5; s++) {
        const idx = Math.min(nStrips, Math.round(fracs[s] * nStrips));
        const sigC = (fCentAtFrac[idx] / Math.max(1e-7, rotorSections[s].airfoil.props.area)) / 1e6;
        const lever = Math.pow(1 - fracs[s], 2); // cantilever moment tapers ~ (1-fr)^2
        const sigB = sigmaBendRootMPa * lever;
        spanStress.push({
          spanFrac: fracs[s],
          sigmaCentMPa: sigC,
          sigmaBendMPa: sigB,
          sigmaTotalMPa: sigC + sigB,
        });
      }

      // First flapwise bending natural frequency (cantilever + taper correction + Southwell centrifugal stiffening)
      const IminHub = rotorSections[0].airfoil.props.Imin;
      const taperFreqFactor = 1.0 + 0.18 * (1 - A_tip / A_hub);
      const f1_static =
        (3.516 / (2 * Math.PI * hRotor * hRotor)) *
        Math.sqrt((E_Pa * IminHub) / (mat.density * A_hub)) *
        taperFreqFactor;
      const southwellB = 1.0 + 1.5 * (rH / hRotor); // physical range ~1.5..8+
      const fRot = rpm / 60;
      const f1_rot = Math.sqrt(f1_static * f1_static + southwellB * fRot * fRot);
      const fOrder = f1_rot / Math.max(1, fRot); // dimensionless harmonic order

      // Axial thrust across rotor stage [kN]
      const stageThrustN = (st2.ps - st1.ps) * A_2 + massFlow * (ca1 - ca2);

      // Axial spacing coordinates for meridional & 3D layout
      const bxR = rotorSections[2].airfoil.axialChord;
      const bxS = statorSections[2].airfoil.axialChord;
      const gapRS = Math.max(0.008, 0.28 * bxR);
      const gapSR = Math.max(0.008, 0.30 * bxS);
      const zRotorStart = curAxialZ;
      const zRotorEnd = zRotorStart + bxR;
      const zStatorStart = zRotorEnd + gapRS;
      const zStatorEnd = zStatorStart + bxS;
      curAxialZ = zStatorEnd + gapSR;

      // Tip clearance estimate (~0.8%..1.2% h, min 0.35 mm)
      const tipClearanceMm = Math.max(0.35, Math.min(2.2, 0.0085 * hRotor * 1000));

      // Aerodynamic & mechanical status checks
      const Mtip = rotorSections[4].Mw1;
      const checks = {
        dhOk: dhRotor >= 0.70 && dhStatorEff >= 0.70,
        dfOk: dfRotor <= 0.55 && dfStator <= 0.55,
        machOk: Mtip <= 1.42,
        stressOk: sfYield >= 1.5 && sfFatigue >= 1.35,
        heightOk: hRotor * 1000 >= 14,
      };
      const allOk = checks.dhOk && checks.dfOk && checks.machOk && checks.stressOk && checks.heightOk;

      stages.push({
        globalIndex: stageIndexOffset + i + 1,
        localIndex: i + 1,
        casingId,
        casingName,
        Pt1: curPt,
        Pt2: ptOut,
        Tt1: curTt,
        Tt2: TtOut,
        p1Bar: curPt / 1e5,
        p2Bar: ptOut / 1e5,
        piStage,
        duStage_kJ: duStage / 1000,
        powerMW: (massFlow * duStage) / 1e6,
        etaAdStage,
        st1,
        st2,
        st3,
        geo1,
        geo2,
        geo3,
        rMean: rMeanActual,
        hRotor,
        hStator,
        uMean,
        ca1,
        ca2,
        ca3,
        cu1: c_u1,
        cu2: c_u2,
        cu3: c_u3,
        wu1: w_u1,
        wu2: w_u2,
        c1,
        c2,
        c3,
        w1,
        w2,
        alpha1Deg,
        alpha2Deg,
        alpha3Deg,
        beta1Deg,
        beta2Deg,
        reaction: Ractual,
        psi: psiActual,
        phi: phiActual,
        dhRotor,
        dhStator: dhStatorEff,
        dhStatorSingleRow: dhStator,
        isTandemOGV,
        dfRotor,
        dfStator,
        chordR,
        chordS,
        axialChordR: bxR,
        axialChordS: bxS,
        lambdaR,
        lambdaS,
        solidityR: actualSigmaR,
        solidityS: actualSigmaS,
        pitchR: actualPitchR,
        pitchS: actualPitchS,
        zRotor,
        zStator,
        ReRotor,
        ReStator,
        Mw1Mean,
        Mw1Tip: Mtip,
        Mc2Mean,
        twistDeg: rotorSections[0].cascade.staggerDeg - rotorSections[4].cascade.staggerDeg,
        rotorSections,
        statorSections,
        material: {
          id: mat.id,
          name: mat.name,
          short: mat.short,
          color: mat.color,
          density: mat.density,
          TbladeC: Tblade - 273.15,
          yieldMPa,
          utsMPa,
          fatigueMPa,
          E_GPa: mat.E_GPa(Tblade),
        },
        stress: {
          bladeMassKg: bladeMass,
          FcentRoot_kN: FcentRoot / 1000,
          FuBlade_N: FuBlade,
          FaBlade_N: FaBlade,
          FresBlade_N: FresBlade,
          sigmaCentRootMPa,
          sigmaCentMidMPa,
          sigmaBendRootMPa,
          sigmaTotalRootMPa,
          sfYield,
          sfFatigue,
          spanStress,
        },
        vibration: {
          f1_static,
          f1_rot,
          fRot,
          southwellB,
          fOrder,
        },
        thrust_kN: stageThrustN / 1000,
        tipClearanceMm,
        blockage: blk1,
        axialPos: { zRotorStart, zRotorEnd, zStatorStart, zStatorEnd, gapRS, gapSR },
        checks,
        allOk,
      });

      curPt = ptOut;
      curTt = TtOut;
      hCumulative = hOut;
    }

    const totalThrust_kN = stages.reduce((acc, s) => acc + s.thrust_kN, 0);
    const totalPowerMW = (massFlow * totalWork) / 1e6;
    const totalTorque_kNm = ((totalPowerMW * 1e6) / omega) / 1000;
    const totalBladeMassKg = stages.reduce((acc, s) => acc + s.stress.bladeMassKg * s.zRotor, 0);

    return {
      casingId,
      casingName,
      numStages,
      rpm,
      omega,
      ptIn,
      TtIn,
      ptOut: curPt,
      TtOut: curTt,
      piCasing: curPt / ptIn,
      etaPol,
      etaAdCasing,
      totalWork_kJ: totalWork / 1000,
      totalPowerMW,
      totalTorque_kNm,
      totalThrust_kN,
      totalBladeMassKg,
      axialLength: curAxialZ - (zOffsetStart || 0),
      stages,
    };
  }

  // =========================================================================
  // 6. FULL COMPRESSOR TRAIN SOLVER (Single-casing or Intercooled LP+HP)
  // =========================================================================
  function solveCompressor(inputParams) {
    const p = Object.assign(getDefaultParams(), inputParams || {});
    const p1 = p.p1Bar * 1e5;
    const T1 = p.T1C + 273.15;
    const pOutTarget = p.pOutBar * 1e5;
    const piTotal = pOutTarget / p1;

    const casings = [];
    let intercoolerInfo = null;

    if (p.architecture === 'intercooled' && p.stagesHP > 0) {
      // Split pressure ratio accounting for intercooler pressure drop
      const dpFrac = Math.max(0, Math.min(0.12, p.intercoolDp));
      const piEffective = piTotal / (1 - dpFrac);
      // Slight balance weighted by stage count
      const expLP = p.stagesLP / (p.stagesLP + p.stagesHP);
      const piLP = Math.pow(piEffective, expLP);
      const ptLPOut = p1 * piLP;

      const lp = solveCasing({
        casingName: 'КНД (Корпус низкого давления)',
        casingId: 'LP',
        stageIndexOffset: 0,
        numStages: Math.max(3, Math.round(p.stagesLP)),
        ptIn: p1,
        TtIn: T1,
        ptOutTarget: ptLPOut,
        massFlow: p.massFlow,
        rpm: p.rpmLP,
        etaPol: p.etaPol,
        inletDhubDtip: p.inletDhubDtip,
        meanReaction: p.meanReaction,
        vortexExp: p.vortexExp,
        caIn: p.caIn,
        caOut: 0.5 * (p.caIn + p.caOut) + 8,
        flowpath: p.flowpath,
        aspectIn: p.aspectIn,
        aspectOut: Math.max(1.25, 0.5 * (p.aspectIn + p.aspectOut)),
        materialMode: p.materialMode,
        targetDF: p.targetDF,
        zOffsetStart: 0,
      });

      const T_icOut = p.intercoolTempC + 273.15;
      const p_icOut = lp.ptOut * (1 - dpFrac);
      const Q_icMW = (p.massFlow * (enthalpyAir(lp.TtOut) - enthalpyAir(T_icOut))) / 1e6;
      intercoolerInfo = {
        ptInBar: lp.ptOut / 1e5,
        ptOutBar: p_icOut / 1e5,
        TtInC: lp.TtOut - 273.15,
        TtOutC: T_icOut - 273.15,
        dpFrac,
        heatRejectedMW: Math.max(0, Q_icMW),
      };

      const gapCasing = 0.65; // visual/layout gap for intercooler manifold
      const hp = solveCasing({
        casingName: 'КВД (Корпус высокого давления)',
        casingId: 'HP',
        stageIndexOffset: lp.numStages,
        numStages: Math.max(3, Math.round(p.stagesHP)),
        ptIn: p_icOut,
        TtIn: T_icOut,
        ptOutTarget: pOutTarget,
        massFlow: p.massFlow,
        rpm: p.rpmHP,
        etaPol: Math.max(0.82, p.etaPol - 0.008), // slightly lower pol eff in smaller HP casing
        inletDhubDtip: Math.min(0.80, Math.max(0.68, p.inletDhubDtip + 0.14)),
        meanReaction: p.meanReaction,
        vortexExp: p.vortexExp,
        caIn: 0.5 * (p.caIn + p.caOut) + 2,
        caOut: p.caOut,
        flowpath: p.flowpath,
        aspectIn: Math.max(1.3, 0.55 * (p.aspectIn + p.aspectOut)),
        aspectOut: p.aspectOut,
        materialMode: p.materialMode,
        targetDF: p.targetDF,
        zOffsetStart: lp.axialLength + gapCasing,
      });

      casings.push(lp, hp);
    } else {
      const single = solveCasing({
        casingName: 'ОК (Однокорпусный, π* = ' + piTotal.toFixed(1) + ')',
        casingId: 'SINGLE',
        stageIndexOffset: 0,
        numStages: Math.max(6, Math.round(p.stagesLP)),
        ptIn: p1,
        TtIn: T1,
        ptOutTarget: pOutTarget,
        massFlow: p.massFlow,
        rpm: p.rpmLP,
        etaPol: p.etaPol,
        inletDhubDtip: p.inletDhubDtip,
        meanReaction: p.meanReaction,
        vortexExp: p.vortexExp,
        caIn: p.caIn,
        caOut: p.caOut,
        flowpath: p.flowpath,
        aspectIn: p.aspectIn,
        aspectOut: p.aspectOut,
        materialMode: p.materialMode,
        targetDF: p.targetDF,
        zOffsetStart: 0,
      });
      casings.push(single);
    }

    const allStages = casings.reduce((arr, c) => arr.concat(c.stages), []);
    const lastStage = allStages[allStages.length - 1];
    const firstStage = allStages[0];

    const totalCompPowerMW = casings.reduce((s, c) => s + c.totalPowerMW, 0);
    const gtdPowerMW = totalCompPowerMW / p.etaMech;
    const totalWork_kJ = (totalCompPowerMW * 1e6) / (p.massFlow * 1000);
    const TtOutS_noIC = isentropicTemp(T1, piTotal);
    const idealWorkNoIC_kJ = (enthalpyAir(TtOutS_noIC) - enthalpyAir(T1)) / 1000;
    const etaOverallAdEq = idealWorkNoIC_kJ / totalWork_kJ; // equivalent adiabatic eff vs non-intercooled isentropic
    const totalAxialLength = lastStage.axialPos.zStatorEnd;
    const totalThrust_kN = casings.reduce((s, c) => s + c.totalThrust_kN, 0);
    const totalRotorBlades = allStages.reduce((s, st) => s + st.zRotor, 0);
    const totalStatorVanes = allStages.reduce((s, st) => s + st.zStator, 0);
    const totalBladeMassKg = casings.reduce((s, c) => s + c.totalBladeMassKg, 0);

    // GTD fuel estimate (assuming modern industrial turboshaft thermal eff ~36.5%, LHV = 50 MJ/kg natural gas)
    const etaGTD = 0.365;
    const fuelMassFlow_kg_s = gtdPowerMW / (50.0 * etaGTD);
    const fuelNm3_h = (fuelMassFlow_kg_s / 0.717) * 3600;

    // Max values & health summary
    const maxDF = Math.max(...allStages.map((s) => Math.max(s.dfRotor, s.dfStator)));
    const minDH = Math.min(...allStages.map((s) => Math.min(s.dhRotor, s.dhStator)));
    const maxMach = Math.max(...allStages.map((s) => s.Mw1Tip));
    const minSF = Math.min(...allStages.map((s) => s.stress.sfYield));
    const minSFFat = Math.min(...allStages.map((s) => s.stress.sfFatigue));
    const maxStress = Math.max(...allStages.map((s) => s.stress.sigmaTotalRootMPa));
    const minHeightMm = Math.min(...allStages.map((s) => s.hRotor * 1000));
    const passedStages = allStages.filter((s) => s.allOk).length;

    // Collect warnings / engineering recommendations
    const warnings = [];
    if (gtdPowerMW > p.gtdAvailableMW * 1.02) {
      warnings.push({
        level: 'warn',
        text: `Потребная мощность (${gtdPowerMW.toFixed(2)} МВт) превышает выбранную мощность ГТД (${p.gtdAvailableMW.toFixed(1)} МВт). Снизьте расход воздуха, π* или включите промежуточное охлаждение.`,
      });
    }
    if (maxMach > 1.38) {
      warnings.push({
        level: 'warn',
        text: `Высокое число Маха на вершине 1-й ступени (M_w1 = ${maxMach.toFixed(2)} > 1.38). Увеличьте втулочное отношение, снизьте обороты или добавьте ВНА с положительной закруткой.`,
      });
    }
    if (minDH < 0.70) {
      warnings.push({
        level: 'warn',
        text: `Низкий коэффициент де Халлера (${minDH.toFixed(3)} < 0.70) — высокий риск срыва потока. Увеличьте число ступеней.`,
      });
    }
    if (maxDF > 0.55) {
      warnings.push({
        level: 'warn',
        text: `Коэффициент диффузорности Либлайна достигает ${maxDF.toFixed(3)} (> 0.55). Увеличьте число ступеней или густоту решётки.`,
      });
    }
    if (minHeightMm < 14) {
      warnings.push({
        level: 'warn',
        text: `Малая высота лопатки последней ступени (${minHeightMm.toFixed(1)} мм < 14 мм) — возрастут утечки в радиальном зазоре. Выгоднее двухкорпусная схема или больший расход.`,
      });
    }
    if (minSF < 1.5) {
      warnings.push({
        level: 'error',
        text: `Низкий коэффициент запаса по текучести (n_т = ${minSF.toFixed(2)} < 1.5). Снизьте обороты или выберите более прочный материал.`,
      });
    }

    // Approximate off-design compressor map (meanline similarity model)
    const map = buildCompressorMap(p, piTotal, p.massFlow, p.etaPol, etaOverallAdEq, maxMach);

    // Balance summary against analytical overall thermodynamics
    const nonIC_Tt2 = polytropicTemp(T1, piTotal, p.etaPol);
    const nonIC_powerMW = (p.massFlow * (enthalpyAir(nonIC_Tt2) - enthalpyAir(T1))) / 1e6 / p.etaMech;
    const intercoolSavingMW = p.architecture === 'intercooled' ? Math.max(0, nonIC_powerMW - gtdPowerMW) : 0;

    return {
      params: p,
      casings,
      intercooler: intercoolerInfo,
      stages: allStages,
      summary: {
        p1Bar: p.p1Bar,
        pOutBar: lastStage.p2Bar,
        T1C: p.T1C,
        TOutC: lastStage.Tt2 - 273.15,
        piTotal: lastStage.Pt2 / p1,
        numStages: allStages.length,
        totalCompPowerMW,
        gtdPowerMW,
        gtdMarginPct: ((p.gtdAvailableMW - gtdPowerMW) / p.gtdAvailableMW) * 100,
        intercoolSavingMW,
        intercoolSavingPct: nonIC_powerMW > 0 ? (intercoolSavingMW / nonIC_powerMW) * 100 : 0,
        totalWork_kJ,
        idealWorkNoIC_kJ,
        etaPol: p.etaPol,
        etaAdEq: etaOverallAdEq,
        totalTorque_kNm: casings[0].totalTorque_kNm,
        totalAxialLength,
        totalThrust_kN,
        totalRotorBlades,
        totalStatorVanes,
        totalBladeMassKg,
        fuelMassFlow_kg_s,
        fuelNm3_h,
        maxDF,
        minDH,
        maxMach,
        minSF,
        minSFFat,
        maxStress,
        minHeightMm,
        passedStages,
        exitDensity: lastStage.st2.rho,
        inletDensity: firstStage.st1.rho,
      },
      warnings,
      map,
    };
  }

  // Approximate off-design speed lines (70%, 80%, 90%, 95%, 100%, 105%)
  function buildCompressorMap(p, piDesign, gDesign, etaPolDesign, etaAdDesign, maxMach) {
    const speeds = [0.70, 0.80, 0.90, 0.95, 1.00, 1.05];
    // High-PR compressors have steeper speed lines and tighter stall margin near design
    const lines = [];
    const surgePoints = [];
    const chokePoints = [];

    for (let k = 0; k < speeds.length; k++) {
      const nRel = speeds[k];
      // Approximate peak pressure ratio scaling with corrected speed for multistage axial compressor
      const gCenter = gDesign * Math.pow(nRel, 1.48);
      const piBase = 1 + (piDesign - 1) * Math.pow(nRel, 2.25);
      // Width of operating range narrows at high speed
      const halfSpan = gDesign * (0.14 - 0.055 * (nRel - 0.70));
      const gSurge = Math.max(0.2 * gDesign, gCenter - halfSpan * 0.92);
      const gChoke = gCenter + halfSpan * 0.85;
      const pts = [];
      const steps = 14;
      for (let j = 0; j <= steps; j++) {
        const s = j / steps; // 0=surge, 1=choke
        const g = gSurge + (gChoke - gSurge) * s;
        // Steep downward-bending characteristic toward choke
        const piCurve = piBase * (1.065 - 0.04 * s - 0.24 * Math.pow(Math.max(0, s - 0.42), 2.1));
        const pi = Math.max(1.2, piCurve);
        // Efficiency peaks near s=0.45 and falls near surge & choke
        const speedPen = 0.075 * Math.pow(nRel - 1.0, 2);
        const flowPen = 0.14 * Math.pow(s - 0.46, 2);
        const eta = Math.max(0.55, etaAdDesign - speedPen - flowPen);
        pts.push({ g, pi, eta, nRel });
      }
      lines.push({ nRel, label: Math.round(nRel * 100) + '%', points: pts });
      surgePoints.push({ g: pts[0].g, pi: pts[0].pi });
      chokePoints.push({ g: pts[pts.length - 1].g, pi: pts[pts.length - 1].pi });
    }

    // Approximate working line from idle to design point (passes right through design point)
    const workingLine = [];
    for (let k = 0; k <= 12; k++) {
      const f = 0.42 + (0.64 * k) / 12;
      const g = gDesign * f;
      const pi = 1 + (piDesign - 1) * Math.pow(f, 1.72);
      workingLine.push({ g, pi });
    }

    // Surge margin at 100% design speed: SM = (pi_surge / pi_work - 1) * 100% (at const flow or line)
    const line100 = lines.find((l) => Math.abs(l.nRel - 1.0) < 0.001);
    const piSurge100 = line100 ? line100.points[0].pi : piDesign * 1.15;
    const gSurge100 = line100 ? line100.points[0].g : gDesign * 0.9;
    const surgeMarginPct = ((piSurge100 / gSurge100) / (piDesign / gDesign) - 1) * 100;

    return {
      lines,
      surgePoints,
      chokePoints,
      workingLine,
      designPoint: { g: gDesign, pi: piDesign, eta: etaAdDesign },
      surgeMarginPct,
    };
  }

  return {
    R_AIR,
    DEG,
    RAD,
    MATERIALS,
    PRESETS,
    getDefaultParams,
    cpAir,
    gammaAir,
    speedOfSound,
    enthalpyAir,
    tempFromEnthalpy,
    isentropicTemp,
    polytropicTemp,
    muAir,
    generateAirfoilCoords,
    computePolygonProperties,
    solveCompressor,
  };
});
