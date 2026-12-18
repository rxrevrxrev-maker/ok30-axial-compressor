'use strict';

const solver = require('./solver.js');

function check(cond, msg) {
  if (!cond) {
    console.error('FAIL:', msg);
    process.exitCode = 1;
  }
}

console.log('=== 1. Thermodynamic Dry Air Validation ===');
const cpTests = [
  [250, 1003.4],
  [300, 1005.0],
  [500, 1029.5],
  [700, 1075.0],
  [900, 1121.0],
];
for (const [T, ref] of cpTests) {
  const calc = solver.cpAir(T);
  const errPct = Math.abs(calc - ref) / ref * 100;
  console.log(`  cp(${T} K) = ${calc.toFixed(2)} J/(kg*K), ref = ${ref}, err = ${errPct.toFixed(2)}%`);
  check(errPct < 0.7, `cpAir(${T}) error ${errPct.toFixed(2)}% too high`);
}

// Round-trip enthalpy / temperature
for (const T of [288.15, 500, 825, 1000]) {
  const back = solver.tempFromEnthalpy(solver.enthalpyAir(T), 350);
  check(Math.abs(back - T) < 1e-4, `tempFromEnthalpy roundtrip failed for ${T}: ${back}`);
}

console.log('\n=== 2. Preset Full Compressor Verification ===');
for (const [key, preset] of Object.entries(solver.PRESETS)) {
  const res = solver.solveCompressor(preset);
  const s = res.summary;
  console.log(`\n--- ${key} (${preset.label}) ---`);
  console.log(
    `  Stages: ${s.numStages} | p: ${s.p1Bar.toFixed(2)} -> ${s.pOutBar.toFixed(2)} bar (pi*=${s.piTotal.toFixed(2)}) | ` +
    `T_out: ${s.TOutC.toFixed(1)} °C`
  );
  console.log(
    `  N_comp: ${s.totalCompPowerMW.toFixed(2)} MW | N_GTD: ${s.gtdPowerMW.toFixed(2)} MW (margin ${s.gtdMarginPct.toFixed(1)}%) | ` +
    `IC saving: ${s.intercoolSavingPct.toFixed(1)}%`
  );
  console.log(
    `  L_ax: ${s.totalAxialLength.toFixed(2)} m | Thrust: ${s.totalThrust_kN.toFixed(1)} kN | ` +
    `Blades R/S: ${s.totalRotorBlades}/${s.totalStatorVanes} | Blade mass: ${s.totalBladeMassKg.toFixed(1)} kg`
  );
  console.log(
    `  Checks: passed ${s.passedStages}/${s.numStages} | min DH=${s.minDH.toFixed(3)} | max DF=${s.maxDF.toFixed(3)} | ` +
    `max M_w1_tip=${s.maxMach.toFixed(3)} | max sig=${s.maxStress.toFixed(1)} MPa | min SF=${s.minSF.toFixed(2)} | ` +
    `min SF_fat=${s.minSFFat.toFixed(2)} | min h=${s.minHeightMm.toFixed(1)} mm`
  );

  if (res.warnings.length > 0) {
    for (const w of res.warnings) {
      console.log(`  [${w.level.toUpperCase()}] ${w.text}`);
    }
  }

  // Numerical conservation checks on every stage
  let sumDu = 0;
  for (const st of res.stages) {
    // 1. Velocity triangle vector closure: c = w + u
    const errCu1 = Math.abs(st.cu1 - (st.wu1 + st.uMean));
    const errCu2 = Math.abs(st.cu2 - (st.wu2 + st.uMean));
    check(errCu1 < 1e-6, `${key} st${st.globalIndex} velocity triangle closure error at inlet: ${errCu1}`);
    check(errCu2 < 1e-6, `${key} st${st.globalIndex} velocity triangle closure error at exit: ${errCu2}`);

    // 2. Euler work closure: l_u = u * (c_u2 - c_u1)
    const eulerWork = st.uMean * (st.cu2 - st.cu1) / 1000;
    const errWork = Math.abs(eulerWork - st.duStage_kJ);
    check(errWork < 0.05, `${key} st${st.globalIndex} Euler work mismatch: ${eulerWork.toFixed(3)} vs ${st.duStage_kJ.toFixed(3)}`);

    // 3. Mass conservation at rotor inlet & exit
    const A1_calc = Math.PI * (st.geo1.rTip ** 2 - st.geo1.rHub ** 2);
    const G1 = st.st1.rho * st.ca1 * A1_calc * st.blockage;
    const errG1 = Math.abs(G1 - preset.massFlow) / preset.massFlow;
    check(errG1 < 0.005, `${key} st${st.globalIndex} mass flow err=${(errG1 * 100).toFixed(2)}%`);

    // 4. Positive airfoil properties
    for (const sec of st.rotorSections) {
      check(sec.airfoil.props.area > 1e-6, `${key} st${st.globalIndex} zero area airfoil`);
      check(sec.airfoil.props.Imin > 0 && sec.airfoil.props.Imax >= sec.airfoil.props.Imin, `${key} st${st.globalIndex} invalid Imin/Imax`);
    }

    sumDu += st.duStage_kJ;
  }

  // Overall pressure ratio hits 30 bar target within 0.5%
  const piErr = Math.abs(s.pOutBar - preset.pOutBar) / preset.pOutBar;
  check(piErr < 0.005, `${key} exit pressure mismatch: ${s.pOutBar.toFixed(3)} vs ${preset.pOutBar}`);
  check(Math.abs(sumDu - s.totalWork_kJ) < 0.5, `${key} work sum mismatch`);
  check(s.passedStages === s.numStages, `${key} has failing stages: ${s.passedStages}/${s.numStages}`);

  // Print Stage 1, Mid, Last detailed dump for first preset
  if (key === 'ps90_single') {
    console.log('\n  Stage Table (ps90_single):');
    console.log('  #  | p2 bar | T2 °C | pi_i  | u_m  | h mm | zR/zS | b mm | R_m  | DH_R/S    | DF_R/S    | Mtip | sig MPa| n_t  | f1 Hz | Mat');
    for (const st of res.stages) {
      console.log(
        `  ${String(st.globalIndex).padStart(2)} | ${st.p2Bar.toFixed(2).padStart(6)} | ${(st.Tt2 - 273.15).toFixed(1).padStart(5)} | ` +
        `${st.piStage.toFixed(3)} | ${st.uMean.toFixed(0).padStart(4)} | ${(st.hRotor * 1000).toFixed(1).padStart(4)} | ` +
        `${String(st.zRotor).padStart(2)}/${String(st.zStator).padStart(2)} | ${(st.chordR * 1000).toFixed(1).padStart(4)} | ` +
        `${st.reaction.toFixed(2)} | ${st.dhRotor.toFixed(2)}/${st.dhStator.toFixed(2)} | ${st.dfRotor.toFixed(2)}/${st.dfStator.toFixed(2)} | ${st.Mw1Tip.toFixed(2)} | ` +
        `${st.stress.sigmaTotalRootMPa.toFixed(0).padStart(6)} | ${st.stress.sfYield.toFixed(2)} | ${st.vibration.f1_rot.toFixed(0).padStart(5)} | ${st.material.short}`
      );
    }
  }
}

console.log('\n=== Verification Complete ===');
