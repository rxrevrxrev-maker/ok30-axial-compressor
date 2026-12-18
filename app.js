/* eslint-disable */
(function () {
  'use strict';

  const Solver = window.CompressorSolver;
  const Charts = window.CompressorCharts;
  const Viewer3D = window.CompressorViewer3D;

  const state = {
    presetKey: 'ps90_single',
    params: Solver.getDefaultParams(),
    result: null,
    activeTab: 'overview',
    selectedStageIdx: 0,
    spanIdx: 2, // 50% meanline
    rowMode: 'rotor', // 'rotor' | 'stator'
    viewMode3D: 'full',
    colorMode3D: 'material',
    spin3D: true,
    casing3D: true,
    meridionalT: 0,
    chartMeta: {},
  };

  let viewer3D = null;
  let lastMeridionalTime = 0;

  function $(id) { return document.getElementById(id); }

  function fmtNum(n, dec) {
    return Number(n).toLocaleString('ru-RU', {
      minimumFractionDigits: dec,
      maximumFractionDigits: dec,
    });
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // =========================================================================
  // INITIALIZE PRESETS & CONTROLS
  // =========================================================================
  function initPresets() {
    const box = $('presetButtons');
    box.innerHTML = '';
    Object.entries(Solver.PRESETS).forEach(([key, preset]) => {
      const btn = document.createElement('button');
      btn.className = 'preset-btn' + (key === state.presetKey ? ' active' : '');
      btn.textContent = preset.label;
      btn.dataset.preset = key;
      btn.addEventListener('click', () => {
        state.presetKey = key;
        state.params = Object.assign({}, Solver.PRESETS[key]);
        state.selectedStageIdx = 0;
        syncControlsFromParams();
        document.querySelectorAll('.preset-btn').forEach((b) => b.classList.toggle('active', b.dataset.preset === key));
        recompute();
      });
      box.appendChild(btn);
    });
  }

  const sliderDefs = [
    ['pOutBar', (v) => v.toFixed(1) + ' бар'],
    ['massFlow', (v) => Math.round(v) + ' кг/с'],
    ['p1Bar', (v) => v.toFixed(3) + ' бар'],
    ['T1C', (v) => Math.round(v) + ' °C'],
    ['gtdAvailableMW', (v) => v.toFixed(1) + ' МВт'],
    ['etaPol', (v) => v.toFixed(3)],
    ['intercoolTempC', (v) => Math.round(v) + ' °C'],
    ['intercoolDp', (v) => (v * 100).toFixed(1) + ' %'],
    ['stagesLP', (v) => String(Math.round(v))],
    ['rpmLP', (v) => fmtNum(Math.round(v), 0) + ' об/мин'],
    ['stagesHP', (v) => String(Math.round(v))],
    ['rpmHP', (v) => fmtNum(Math.round(v), 0) + ' об/мин'],
    ['inletDhubDtip', (v) => v.toFixed(2)],
    ['caIn', (v) => Math.round(v) + ' м/с'],
    ['caOut', (v) => Math.round(v) + ' м/с'],
    ['meanReaction', (v) => v.toFixed(2)],
    ['vortexExp', (v) => v.toFixed(2)],
    ['aspectIn', (v) => v.toFixed(2)],
    ['aspectOut', (v) => v.toFixed(2)],
    ['targetDF', (v) => v.toFixed(2)],
  ];

  function syncControlsFromParams() {
    const p = state.params;
    sliderDefs.forEach(([key, fmt]) => {
      const inp = $('in_' + key);
      const valEl = $('val_' + key);
      if (inp) inp.value = p[key];
      if (valEl) valEl.textContent = fmt(p[key]);
    });
    if ($('in_flowpath')) $('in_flowpath').value = p.flowpath;
    if ($('in_materialMode')) $('in_materialMode').value = p.materialMode;

    document.querySelectorAll('#archToggle .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.arch === p.architecture);
    });
    const isIC = p.architecture === 'intercooled';
    $('icControls').classList.toggle('hidden', !isIC);
    $('hpControls').classList.toggle('hidden', !isIC);
    $('lbl_stagesLP').textContent = isIC ? 'Ступеней КНД' : 'Число ступеней';
    $('lbl_rpmLP').textContent = isIC ? 'Обороты КНД n_КНД' : 'Обороты n';
  }

  function bindControls() {
    sliderDefs.forEach(([key, fmt]) => {
      const inp = $('in_' + key);
      if (!inp) return;
      inp.addEventListener('input', () => {
        const v = parseFloat(inp.value);
        state.params[key] = v;
        if ($('val_' + key)) $('val_' + key).textContent = fmt(v);
        state.presetKey = '';
        document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
        recompute();
      });
    });

    $('in_flowpath').addEventListener('change', (e) => {
      state.params.flowpath = e.target.value;
      recompute();
    });
    $('in_materialMode').addEventListener('change', (e) => {
      state.params.materialMode = e.target.value;
      recompute();
    });

    document.querySelectorAll('#archToggle .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const arch = btn.dataset.arch;
        state.params.architecture = arch;
        if (arch === 'intercooled') {
          if (!state.params.stagesHP || state.params.stagesHP < 4) {
            state.params.stagesLP = 8;
            state.params.stagesHP = 8;
            state.params.rpmLP = Math.min(state.params.rpmLP, 11200);
            state.params.rpmHP = Math.max(state.params.rpmHP || 15200, 14800);
          }
        } else {
          state.params.stagesLP = Math.max(14, Math.min(20, state.params.stagesLP + (state.params.stagesHP || 0)));
          state.params.stagesHP = 0;
        }
        syncControlsFromParams();
        recompute();
      });
    });

    $('btnReset').addEventListener('click', () => {
      state.presetKey = 'ps90_single';
      state.params = Object.assign({}, Solver.PRESETS.ps90_single);
      state.selectedStageIdx = 0;
      syncControlsFromParams();
      document.querySelectorAll('.preset-btn').forEach((b) => b.classList.toggle('active', b.dataset.preset === 'ps90_single'));
      recompute();
    });

    $('btnToggleSidebar').addEventListener('click', () => {
      $('sidebar').classList.toggle('open');
    });

    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeTab = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + state.activeTab));
        renderAllViews();
      });
    });

    // 3D controls
    document.querySelectorAll('#viewMode3D .seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        state.viewMode3D = b.dataset.mode;
        document.querySelectorAll('#viewMode3D .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
        if (viewer3D) viewer3D.setState({ viewMode: state.viewMode3D });
      });
    });
    document.querySelectorAll('#colorMode3D .seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        state.colorMode3D = b.dataset.color;
        document.querySelectorAll('#colorMode3D .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
        if (viewer3D) viewer3D.setState({ colorMode: state.colorMode3D });
      });
    });
    $('btnSpin3D').addEventListener('click', (e) => {
      state.spin3D = !state.spin3D;
      e.target.classList.toggle('active', state.spin3D);
      if (viewer3D) viewer3D.setState({ spinning: state.spin3D });
    });
    $('btnCutaway3D').addEventListener('click', (e) => {
      state.casing3D = !state.casing3D;
      e.target.classList.toggle('active', state.casing3D);
      if (viewer3D) viewer3D.setState({ showCasing: state.casing3D });
    });
    $('btnReset3D').addEventListener('click', () => {
      if (viewer3D) viewer3D.resetCamera();
    });

    // Stage nav & span controls
    $('btnPrevStage').addEventListener('click', () => selectStage(Math.max(0, state.selectedStageIdx - 1)));
    $('btnNextStage').addEventListener('click', () => selectStage(Math.min(state.result.stages.length - 1, state.selectedStageIdx + 1)));

    document.querySelectorAll('#spanButtons .seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        state.spanIdx = parseInt(b.dataset.span, 10);
        document.querySelectorAll('#spanButtons .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
        renderStageDetail();
      });
    });

    document.querySelectorAll('#rowToggle .seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        state.rowMode = b.dataset.row;
        document.querySelectorAll('#rowToggle .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
        renderStageDetail();
      });
    });

    // Meridional click-to-select & hover tooltip
    const merCanvas = $('canvasMeridional');
    const merTip = $('tipMeridional');
    merCanvas.addEventListener('click', (e) => {
      const rect = merCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const hit = Charts.getMeridionalHits().find((h) => x >= h.x0 && x <= h.x1);
      if (hit) selectStage(hit.idx);
    });
    merCanvas.addEventListener('mousemove', (e) => {
      const rect = merCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const hit = Charts.getMeridionalHits().find((h) => x >= h.x0 && x <= h.x1);
      if (!hit || !state.result) {
        merTip.classList.add('hidden');
        merCanvas.style.cursor = 'default';
        return;
      }
      merCanvas.style.cursor = 'pointer';
      const st = state.result.stages[hit.idx];
      merTip.innerHTML =
        `<b>Ступень ${st.globalIndex}</b> (${st.casingId})<br>` +
        `p: ${st.p1Bar.toFixed(2)} → ${st.p2Bar.toFixed(2)} бар<br>` +
        `T₂*: ${(st.Tt2 - 273.15).toFixed(1)} °C • h = ${(st.hRotor * 1000).toFixed(1)} мм<br>` +
        `DH=${st.dhRotor.toFixed(2)} • DF=${st.dfRotor.toFixed(2)} • ${st.material.short}`;
      merTip.style.left = Math.min(rect.width - 190, Math.max(8, x + 12)) + 'px';
      merTip.style.top = Math.max(8, e.clientY - rect.top - 72) + 'px';
      merTip.classList.remove('hidden');
    });
    merCanvas.addEventListener('mouseleave', () => merTip.classList.add('hidden'));

    // Hover tooltips for stage charts
    bindStageChartTooltip('canvasPT', 'tipPT', 'pt', (st) =>
      `<b>Ст. ${st.globalIndex}</b><br>p₂* = ${st.p2Bar.toFixed(2)} бар (π=${st.piStage.toFixed(3)})<br>T₂* = ${(st.Tt2 - 273.15).toFixed(1)} °C`
    );
    bindStageChartTooltip('canvasAero', 'tipAero', 'aero', (st) =>
      `<b>Ст. ${st.globalIndex}</b><br>DH = ${st.dhRotor.toFixed(3)} / ${st.dhStator.toFixed(3)}<br>DF = ${st.dfRotor.toFixed(3)} / ${st.dfStator.toFixed(3)}<br>M_w1,к = ${st.Mw1Tip.toFixed(3)}`
    );
    bindStageChartTooltip('canvasStress', 'tipStress', 'stress', (st) =>
      `<b>Ст. ${st.globalIndex} (${st.material.short})</b><br>σ_ц = ${st.stress.sigmaCentRootMPa.toFixed(1)} МПа<br>σ_изг = ${st.stress.sigmaBendRootMPa.toFixed(1)} МПа<br>σ_общ = ${st.stress.sigmaTotalRootMPa.toFixed(1)} / σ₀.₂=${st.material.yieldMPa.toFixed(0)} МПа<br>n_т = ${st.stress.sfYield.toFixed(2)}`
    );

    // Exports
    $('btnExportCSV').addEventListener('click', exportStagesCSV);
    $('btnExportCSV2').addEventListener('click', exportStagesCSV);
    $('btnExportJSON').addEventListener('click', exportFullJSON);
    $('btnDownloadFoilCSV').addEventListener('click', exportActiveAirfoilCSV);

    // Resize listener
    let rzTimer;
    window.addEventListener('resize', () => {
      clearTimeout(rzTimer);
      rzTimer = setTimeout(renderAllViews, 80);
    });
  }

  function bindStageChartTooltip(canvasId, tipId, metaKey, formatFn) {
    const cv = $(canvasId);
    const tip = $(tipId);
    cv.addEventListener('mousemove', (e) => {
      const meta = state.chartMeta[metaKey];
      if (!meta || !state.result) return;
      const rect = cv.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const frac = (x - meta.padL) / (meta.pW || 1);
      if (frac < -0.02 || frac > 1.02) { tip.classList.add('hidden'); return; }
      const idx = Math.max(0, Math.min(meta.count - 1, Math.round(frac * (meta.count - 1))));
      const st = state.result.stages[idx];
      tip.innerHTML = formatFn(st);
      tip.style.left = Math.min(rect.width - 190, Math.max(8, x + 12)) + 'px';
      tip.style.top = Math.max(8, e.clientY - rect.top - 72) + 'px';
      tip.classList.remove('hidden');
    });
    cv.addEventListener('mouseleave', () => tip.classList.add('hidden'));
    cv.addEventListener('click', (e) => {
      const meta = state.chartMeta[metaKey];
      if (!meta || !state.result) return;
      const rect = cv.getBoundingClientRect();
      const frac = (e.clientX - rect.left - meta.padL) / (meta.pW || 1);
      if (frac < 0 || frac > 1) return;
      selectStage(Math.max(0, Math.min(meta.count - 1, Math.round(frac * (meta.count - 1)))));
    });
  }

  function selectStage(idx) {
    if (!state.result) return;
    state.selectedStageIdx = Math.max(0, Math.min(state.result.stages.length - 1, idx));
    updateStageStrips();
    if (viewer3D) viewer3D.setState({ selectedStageIdx: state.selectedStageIdx });
    renderAllViews();
    // Highlight row in full table
    document.querySelectorAll('#stagesTable tbody tr').forEach((tr, i) => {
      tr.classList.toggle('selected', i === state.selectedStageIdx);
    });
  }

  // =========================================================================
  // RECOMPUTE & RENDER
  // =========================================================================
  function recompute() {
    state.result = Solver.solveCompressor(state.params);
    if (state.selectedStageIdx >= state.result.stages.length) {
      state.selectedStageIdx = state.result.stages.length - 1;
    }
    updateHeaderAndKPI();
    updateStageStrips();
    renderTable();
    renderCompareCard();
    if (viewer3D) viewer3D.setState({ data: state.result, selectedStageIdx: state.selectedStageIdx });
    renderAllViews();
  }

  function updateHeaderAndKPI() {
    const r = state.result;
    const s = r.summary;

    // Preset description
    const presetObj = state.presetKey ? Solver.PRESETS[state.presetKey] : null;
    $('presetDesc').textContent = presetObj
      ? presetObj.description
      : `Пользовательская конфигурация • ${s.numStages} ступ. • ${r.params.architecture === 'intercooled' ? '2 корпуса с пром. охлаждением' : '1 корпус без охлаждения'} • Расход топлива ГТД ≈ ${s.fuelNm3_h.toFixed(0)} нм³/ч (при η_ГТД = 36.5%).`;

    // Health badge
    const badge = $('healthBadge');
    const allPass = s.passedStages === s.numStages && s.gtdMarginPct >= -2;
    const hasErr = r.warnings.some((w) => w.level === 'error');
    badge.className = 'status-pill ' + (hasErr ? 'err' : allPass ? 'ok' : 'warn');
    badge.textContent = `${s.passedStages}/${s.numStages} ступ. • ${allPass ? 'НОРМА' : hasErr ? 'ПРОВЕРЬТЕ ПРОЧНОСТЬ' : 'ЕСТЬ ЗАМЕЧАНИЯ'}`;

    // Warnings
    const wb = $('warningsBox');
    if (r.warnings.length === 0) {
      wb.classList.add('hidden');
      wb.innerHTML = '';
    } else {
      wb.classList.remove('hidden');
      wb.innerHTML = r.warnings.map((w) => `<div class="warn-item ${w.level}">${w.text}</div>`).join('');
    }

    // KPI values
    $('kpi_pOut').innerHTML = `${s.pOutBar.toFixed(2)} <small>бар</small>`;
    $('kpi_pi').textContent = `π* = ${s.piTotal.toFixed(2)} • ρ₂ = ${s.exitDensity.toFixed(1)} кг/м³`;

    $('kpi_power').innerHTML = `${s.gtdPowerMW.toFixed(2)} <small>МВт</small>`;
    const saveTxt = s.intercoolSavingMW > 0.1 ? ` • ПО −${s.intercoolSavingPct.toFixed(1)}%` : '';
    $('kpi_powerSub').textContent = `Запас ГТД: ${s.gtdMarginPct >= 0 ? '+' : ''}${s.gtdMarginPct.toFixed(1)}%${saveTxt}`;

    $('kpi_tOut').innerHTML = `${s.TOutC.toFixed(1)} <small>°C</small>`;
    $('kpi_eff').textContent = `η_ад.экв = ${(s.etaAdEq * 100).toFixed(1)}% • η_пол = ${(s.etaPol * 100).toFixed(1)}%`;

    $('kpi_blades').innerHTML = `${s.numStages} <small>ступ.</small>`;
    $('kpi_bladesSub').textContent = `РК: ${fmtNum(s.totalRotorBlades, 0)} • НА: ${fmtNum(s.totalStatorVanes, 0)} • ${s.totalBladeMassKg.toFixed(1)} кг`;

    $('kpi_len').innerHTML = `${s.totalAxialLength.toFixed(2)} <small>м</small>`;
    $('kpi_thrust').textContent = `F_ax = ${s.totalThrust_kN.toFixed(1)} кН • M = ${s.totalTorque_kNm.toFixed(1)} кН·м`;

    $('kpi_sf').innerHTML = `${s.minSF.toFixed(2)} <small>n_т</small>`;
    $('kpi_aeroSub').textContent = `min DH = ${s.minDH.toFixed(3)} • max DF = ${s.maxDF.toFixed(3)}`;
  }

  function updateStageStrips() {
    if (!state.result) return;
    ['stageStripOverview', 'stageStripDetail'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.innerHTML = '';
      state.result.stages.forEach((st, i) => {
        const b = document.createElement('button');
        b.className = 'st-chip' + (i === state.selectedStageIdx ? ' active' : '') + (!st.allOk ? ' fail' : '');
        b.textContent = st.globalIndex;
        b.title = `Ст. ${st.globalIndex} (${st.casingId}) • ${st.p2Bar.toFixed(1)} бар • ${st.material.short}`;
        b.addEventListener('click', () => selectStage(i));
        el.appendChild(b);
      });
    });
  }

  function renderAllViews() {
    if (!state.result) return;
    if (state.activeTab === 'overview') {
      Charts.drawMeridional($('canvasMeridional'), state.result, state.selectedStageIdx, state.meridionalT);
    } else if (state.activeTab === 'stage') {
      renderStageDetail();
    } else if (state.activeTab === 'charts') {
      renderChartsTab();
    }
  }

  function renderStageDetail() {
    const r = state.result;
    const st = r.stages[state.selectedStageIdx];
    const secR = st.rotorSections[state.spanIdx];
    const secS = st.statorSections[state.spanIdx];
    const isRotor = state.rowMode !== 'stator';
    const activeSec = isRotor ? secR : secS;

    $('stTitle').textContent = `Ступень ${st.globalIndex} (${st.casingId === 'SINGLE' ? 'ОК' : st.casingId})`;
    $('stSubtitle').textContent =
      `${st.material.name} • ${activeSec.cascade.family} • p: ${st.p1Bar.toFixed(2)} → ${st.p2Bar.toFixed(2)} бар • h = ${(st.hRotor * 1000).toFixed(1)} мм • z = ${st.zRotor}/${st.zStator}${st.isTandemOGV ? ' (2× ВА)' : ''}`;

    const euler = (secR.u * (secR.cu2 - secR.cu1)) / 1000;
    $('eulerBadge').textContent = `l_u = ${euler.toFixed(2)} кДж/кг | Δh* = ${st.duStage_kJ.toFixed(2)} кДж/кг`;
    $('twistBadge').textContent = `Δγ = ${st.twistDeg.toFixed(1)}°`;
    $('foilNote').textContent = isRotor
      ? `Рабочее колесо (РК): профиль ${secR.cascade.family}, зазор на конце ≈ ${st.tipClearanceMm.toFixed(2)} мм, Re = ${(st.ReRotor / 1e5).toFixed(2)}×10⁵.`
      : `Направляющий аппарат (${st.isTandemOGV ? 'двухрядный выпрямляющий ВА' : 'НА'}): профиль ${secS.cascade.family}, Re = ${(st.ReStator / 1e5).toFixed(2)}×10⁵.`;

    Charts.drawVelocityTriangles($('canvasTriangles'), st, state.spanIdx);
    Charts.drawCascade($('canvasCascade'), st, state.spanIdx, state.rowMode);
    Charts.drawTwistOverlay($('canvasTwist'), st);

    $('triMetrics').innerHTML = [
      ['α₁ / α₂', `${secR.alpha1Deg.toFixed(1)}° / ${secR.alpha2Deg.toFixed(1)}°`],
      ['β₁ / β₂', `${secR.beta1Deg.toFixed(1)}° / ${secR.beta2Deg.toFixed(1)}°`],
      ['Реактивность R', secR.reaction.toFixed(3)],
      ['Нагрузка ψ / φ', `${st.psi.toFixed(3)} / ${st.phi.toFixed(3)}`],
      ['c₁ / c₂', `${secR.c1.toFixed(0)} / ${secR.c2.toFixed(0)} м/с`],
      ['w₁ / w₂', `${secR.w1.toFixed(0)} / ${secR.w2.toFixed(0)} м/с`],
      ['Де Халлер DH', secR.deHaller.toFixed(3)],
      ['Либлайн DF', secR.df.toFixed(3)],
    ].map(([k, v]) => `<div class="mini-stat"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('');

    const af = activeSec.airfoil;
    $('foilMetrics').innerHTML = [
      ['Хорда b / осевая', `${(af.chord * 1000).toFixed(1)} / ${(af.axialChord * 1000).toFixed(1)} мм`],
      ['Толщина t_max', `${(af.tMax * 1000).toFixed(2)} мм (${(af.tRatio * 100).toFixed(1)}%)`],
      ['Густота σ = b/t', activeSec.solidity.toFixed(3)],
      ['Угол установки γ', `${activeSec.cascade.staggerDeg.toFixed(1)}°`],
      ['Изгиб θ / хорда', `${activeSec.cascade.camberDeg.toFixed(1)}°`],
      ['Атака i / отст. δ', `${activeSec.cascade.incidenceDeg.toFixed(1)}° / ${activeSec.cascade.deviationDeg.toFixed(1)}°`],
      ['Площадь A_сеч', `${(af.props.area * 1e6).toFixed(1)} мм²`],
      ['W_min / I_min', `${(af.props.Wmin * 1e9).toFixed(1)} мм³`],
    ].map(([k, v]) => `<div class="mini-stat"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('');

    // Sections table
    const tbody = $('sectionsTable').querySelector('tbody');
    tbody.innerHTML = st.rotorSections.map((sec, idx) => `
      <tr class="${idx === state.spanIdx ? 'selected' : ''}" data-sidx="${idx}">
        <td>${sec.label}</td>
        <td>${(sec.r * 1000).toFixed(1)}</td>
        <td>${sec.u.toFixed(0)}</td>
        <td>${sec.beta1Deg.toFixed(1)} / ${sec.beta2Deg.toFixed(1)}</td>
        <td>${sec.cascade.staggerDeg.toFixed(1)}</td>
        <td>${sec.cascade.camberDeg.toFixed(1)} / ${sec.cascade.deviationDeg.toFixed(1)}</td>
        <td>${(sec.airfoil.tRatio * 100).toFixed(1)}</td>
        <td>${sec.Mw1.toFixed(2)}</td>
        <td>${sec.reaction.toFixed(2)}</td>
        <td>${sec.df.toFixed(3)}</td>
        <td>${(sec.airfoil.props.area * 1e6).toFixed(1)}</td>
        <td>${(sec.airfoil.props.Wmin * 1e9).toFixed(1)}</td>
      </tr>
    `).join('');
    tbody.querySelectorAll('tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        state.spanIdx = parseInt(tr.dataset.sidx, 10);
        document.querySelectorAll('#spanButtons .seg-btn').forEach((b) => b.classList.toggle('active', parseInt(b.dataset.span, 10) === state.spanIdx));
        renderStageDetail();
      });
    });
  }

  function renderChartsTab() {
    const r = state.result;
    const st = r.stages[state.selectedStageIdx];
    state.chartMeta.pt = Charts.drawPTChart($('canvasPT'), r, state.selectedStageIdx);
    state.chartMeta.aero = Charts.drawAeroChart($('canvasAero'), r, state.selectedStageIdx);
    state.chartMeta.stress = Charts.drawStressChart($('canvasStress'), r, state.selectedStageIdx);
    Charts.drawSpanStress($('canvasSpanStress'), st);
    Charts.drawCampbell($('canvasCampbell'), st);
    Charts.drawCompressorMap($('canvasMap'), r);

    $('spanStressNote').textContent = `Ст. ${st.globalIndex} (${st.material.short}): F_ц = ${st.stress.FcentRoot_kN.toFixed(1)} кН, F_газ = ${st.stress.FresBlade_N.toFixed(0)} Н, n_т = ${st.stress.sfYield.toFixed(2)}, n_уст = ${st.stress.sfFatigue.toFixed(2)}.`;
    $('campbellNote').textContent = `Ст. ${st.globalIndex}: f₁,₀ = ${st.vibration.f1_static.toFixed(0)} Гц → f₁(100%) = ${st.vibration.f1_rot.toFixed(0)} Гц (B_s = ${st.vibration.southwellB.toFixed(2)}).`;
    $('mapNote').textContent = `Оценочная карта подобия для ${r.summary.numStages}-ступенчатого ОК. Запас до помпажа ΔK_уст ≈ ${r.map.surgeMarginPct.toFixed(1)}%.`;
  }

  function renderTable() {
    const tbody = $('stagesTable').querySelector('tbody');
    tbody.innerHTML = state.result.stages.map((st, idx) => `
      <tr class="${idx === state.selectedStageIdx ? 'selected' : ''}" data-idx="${idx}">
        <td><b>${st.globalIndex}</b></td>
        <td>${st.casingId === 'SINGLE' ? 'ОК' : st.casingId}</td>
        <td>${st.p1Bar.toFixed(2)}→${st.p2Bar.toFixed(2)}</td>
        <td>${st.piStage.toFixed(3)}</td>
        <td>${(st.Tt2 - 273.15).toFixed(1)}</td>
        <td>${(st.hRotor * 1000).toFixed(1)}</td>
        <td>${(st.rMean * 2000).toFixed(0)}</td>
        <td>${st.uMean.toFixed(0)}</td>
        <td>${st.zRotor}/${st.zStator}${st.isTandemOGV ? '<span class="ogv-tag">2×ВА</span>' : ''}</td>
        <td>${(st.chordR * 1000).toFixed(1)}</td>
        <td>${st.solidityR.toFixed(2)}</td>
        <td>${st.lambdaR.toFixed(2)}</td>
        <td>${st.alpha1Deg.toFixed(1)}/${st.alpha2Deg.toFixed(1)}</td>
        <td>${st.beta1Deg.toFixed(1)}/${st.beta2Deg.toFixed(1)}</td>
        <td>${st.twistDeg.toFixed(1)}</td>
        <td>${st.reaction.toFixed(2)}</td>
        <td>${st.dhRotor.toFixed(2)}/${st.dhStator.toFixed(2)}</td>
        <td>${st.dfRotor.toFixed(2)}/${st.dfStator.toFixed(2)}</td>
        <td>${st.Mw1Tip.toFixed(2)}</td>
        <td>${(st.ReRotor / 1e5).toFixed(2)}</td>
        <td><span class="mat-tag" style="background:${st.material.color}">${st.material.short}</span></td>
        <td>${st.stress.sigmaCentRootMPa.toFixed(0)}</td>
        <td>${st.stress.sigmaBendRootMPa.toFixed(0)}</td>
        <td>${st.stress.sigmaTotalRootMPa.toFixed(0)}</td>
        <td>${st.stress.sfYield.toFixed(2)}</td>
        <td>${st.stress.sfFatigue.toFixed(2)}</td>
        <td>${st.vibration.f1_rot.toFixed(0)}</td>
        <td>${st.allOk ? '<span class="ok-tag">OK</span>' : '<span class="fail-tag">!</span>'}</td>
      </tr>
    `).join('');

    tbody.querySelectorAll('tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        selectStage(parseInt(tr.dataset.idx, 10));
        state.activeTab = 'stage';
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'stage'));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-stage'));
        renderStageDetail();
      });
    });
  }

  function renderCompareCard() {
    const p = state.params;
    const singleRes = Solver.solveCompressor(Object.assign({}, p, {
      architecture: 'single',
      stagesLP: Math.max(15, p.stagesLP + (p.stagesHP || 0)),
      stagesHP: 0,
      rpmLP: p.architecture === 'single' ? p.rpmLP : 12800,
    }));
    const icRes = Solver.solveCompressor(Object.assign({}, p, {
      architecture: 'intercooled',
      stagesLP: 8,
      stagesHP: 8,
      rpmLP: p.architecture === 'intercooled' ? p.rpmLP : 10800,
      rpmHP: p.architecture === 'intercooled' ? p.rpmHP : 15200,
    }));
    const saving = ((singleRes.summary.gtdPowerMW - icRes.summary.gtdPowerMW) / singleRes.summary.gtdPowerMW) * 100;
    $('compareBox').innerHTML = `
      <div class="cmp-col">
        <strong>1 корпус (без ПО)</strong>
        N_ГТД: ${singleRes.summary.gtdPowerMW.toFixed(2)} МВт<br>
        T₂*: ${singleRes.summary.TOutC.toFixed(0)} °C<br>
        Длина: ${singleRes.summary.totalAxialLength.toFixed(2)} м<br>
        h_выx: ${singleRes.summary.minHeightMm.toFixed(1)} мм
      </div>
      <div class="cmp-col">
        <strong>2 корпуса + ПО (${p.intercoolTempC} °C)</strong>
        N_ГТД: ${icRes.summary.gtdPowerMW.toFixed(2)} МВт (${saving >= 0 ? '−' : '+'}${Math.abs(saving).toFixed(1)}%)<br>
        T₂*: ${icRes.summary.TOutC.toFixed(0)} °C<br>
        Длина: ${icRes.summary.totalAxialLength.toFixed(2)} м<br>
        h_выx: ${icRes.summary.minHeightMm.toFixed(1)} мм
      </div>
    `;
  }

  // =========================================================================
  // EXPORTS
  // =========================================================================
  function exportStagesCSV() {
    const hdr = [
      'Stage','Casing','p1_bar','p2_bar','pi_stage','T2_C','h_rotor_mm','D_mean_mm','u_m_ms',
      'z_rotor','z_stator','tandem_OGV','chord_R_mm','solidity_R','aspect_R','alpha1_deg','alpha2_deg',
      'beta1_deg','beta2_deg','twist_deg','reaction','DH_R','DH_S','DF_R','DF_S','Mw1_tip','Re_R',
      'Material','sigma_cent_MPa','sigma_bend_MPa','sigma_total_MPa','SF_yield','SF_fatigue','f1_rot_Hz','thrust_kN','OK'
    ];
    const rows = state.result.stages.map((st) => [
      st.globalIndex, st.casingId, st.p1Bar.toFixed(3), st.p2Bar.toFixed(3), st.piStage.toFixed(4),
      (st.Tt2 - 273.15).toFixed(2), (st.hRotor * 1000).toFixed(2), (st.rMean * 2000).toFixed(2),
      st.uMean.toFixed(2), st.zRotor, st.zStator, st.isTandemOGV ? 1 : 0, (st.chordR * 1000).toFixed(2),
      st.solidityR.toFixed(3), st.lambdaR.toFixed(3), st.alpha1Deg.toFixed(2), st.alpha2Deg.toFixed(2),
      st.beta1Deg.toFixed(2), st.beta2Deg.toFixed(2), st.twistDeg.toFixed(2), st.reaction.toFixed(3),
      st.dhRotor.toFixed(3), st.dhStator.toFixed(3), st.dfRotor.toFixed(3), st.dfStator.toFixed(3),
      st.Mw1Tip.toFixed(3), Math.round(st.ReRotor), st.material.short,
      st.stress.sigmaCentRootMPa.toFixed(2), st.stress.sigmaBendRootMPa.toFixed(2), st.stress.sigmaTotalRootMPa.toFixed(2),
      st.stress.sfYield.toFixed(3), st.stress.sfFatigue.toFixed(3), st.vibration.f1_rot.toFixed(1),
      st.thrust_kN.toFixed(2), st.allOk ? 'OK' : 'CHECK'
    ].join(','));
    downloadFile(`ok30_stages_${state.result.summary.pOutBar.toFixed(0)}bar.csv`, [hdr.join(','), ...rows].join('\n'), 'text/csv;charset=utf-8');
  }

  function exportFullJSON() {
    downloadFile(`ok30_full_design_${state.result.summary.pOutBar.toFixed(0)}bar.json`, JSON.stringify(state.result, null, 2), 'application/json');
  }

  function exportActiveAirfoilCSV() {
    const st = state.result.stages[state.selectedStageIdx];
    const isR = state.rowMode !== 'stator';
    const sec = isR ? st.rotorSections[state.spanIdx] : st.statorSections[state.spanIdx];
    const rows = ['point_idx,z_axial_mm,u_tangential_mm'];
    sec.airfoil.axialPoly.forEach((p, i) => {
      rows.push(`${i},${(p[0] * 1000).toFixed(4)},${(p[1] * 1000).toFixed(4)}`);
    });
    downloadFile(`ok30_st${st.globalIndex}_${isR ? 'R' : 'S'}_span${Math.round(sec.spanFrac * 100)}.csv`, rows.join('\n'), 'text/csv;charset=utf-8');
  }

  // Animated meridional loop
  function tickMeridional(t) {
    const dt = Math.min(0.05, (t - lastMeridionalTime) / 1000 || 0.016);
    lastMeridionalTime = t;
    if (state.activeTab === 'overview' && state.result) {
      state.meridionalT += dt;
      Charts.drawMeridional($('canvasMeridional'), state.result, state.selectedStageIdx, state.meridionalT);
    }
    requestAnimationFrame(tickMeridional);
  }

  // =========================================================================
  // BOOT
  // =========================================================================
  document.addEventListener('DOMContentLoaded', () => {
    viewer3D = new Viewer3D($('canvas3D'), $('legend3D'), $('hud3D'));
    initPresets();
    syncControlsFromParams();
    bindControls();
    recompute();
    requestAnimationFrame(tickMeridional);
  });
})();
