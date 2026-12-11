/* EcoSwap in-browser engine.
 * A JavaScript copy of the Python backend (ecoswap/*.py) so the dashboard also runs with no
 * server, e.g. from GitHub Pages or a shared link. Same seeded generator, same rules.
 */
(function (global) {
  "use strict";

  const DEFAULT_CONFIG = {
    buses: 100, segments_per_bus: 5, segment_kwh: 70, cells_in_series_per_segment: 40,
    nominal_cell_v: 3.6, daily_route_kwh: 250, usable_window: 0.85,
    pack_price_eur: 70000, swap_labour_eur: 400, night_out_of_service_eur: 300,
    matched_segment_discount: 0.6, deficit_cost_per_kwh_eur: 1.5, electricity_eur_per_kwh: 0.2,
    service_days_per_month: 26, horizon_months: 12,
    bus_min_soh: 0.8, second_life_min_soh: 0.6, figure_conflict_tolerance: 0.03,
    new_segment_min_avg_soh: 0.95, match_tolerance: 0.05,
    storage_soc_min: 0.3, storage_soc_max: 0.5, storage_min_temp_c: 0, storage_max_temp_c: 35,
    max_cell_temp_c: 55, max_voltage_spread_v: 0.15,
  };
  const segPrice = (c) => c.pack_price_eur / c.segments_per_bus;
  const segV = (c) => c.cells_in_series_per_segment * c.nominal_cell_v;
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const r1 = (x) => Math.round(x * 10) / 10;
  const pct = (x) => Math.round(x * 100) + "%";
  const eur = (x) => "€" + Math.round(x).toLocaleString("en-US");
  const clone = (o) => JSON.parse(JSON.stringify(o));

  // ---------- simulator ----------
  function Rng(seed) {
    let a = seed >>> 0;
    this.random = function () {
      let t = (a = (a + 0x6d2b79f5) | 0);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    this.uniform = (lo, hi) => lo + (hi - lo) * this.random();
  }
  const resistance = (soh) => r3(1.2 * (1 + 3.0 * (1 - soh)));
  const DOCS_ALL = () => ({ bms_history: true, test_report: true, passport: true });

  function segmentSoh(rng, age) {
    let fade = 0.022 * age + rng.uniform(-0.015, 0.015);
    if (rng.random() < 0.06) fade += rng.uniform(0.08, 0.2);
    return r3(Math.max(0.45, Math.min(1, 1 - fade)));
  }

  function makeSeg(o) {
    return Object.assign({
      segment_id: "", bus_id: null, position: null, location: "bus", soh: 1, soh_test: null,
      resistance_mohm: 0, cycles: 0, soc: 0.5, temp_c: 20, voltage_v: 0, cell_spread_v: 0,
      is_new: false, damaged: false, documents: { bms_history: true, test_report: false, passport: true },
      alarms: [], last_seen: 0, isolated: false,
    }, o);
  }

  function buildFleet(seed, cfg) {
    const rng = new Rng(seed), out = [];
    for (let b = 1; b <= cfg.buses; b++) {
      const bus = "BUS-" + String(b).padStart(3, "0");
      const age = rng.uniform(0.3, 9.0);
      for (let p = 1; p <= cfg.segments_per_bus; p++) {
        const soh = segmentSoh(rng, age);
        out.push(makeSeg({ segment_id: `${bus}-S${p}`, bus_id: bus, position: p, soh,
          resistance_mohm: resistance(soh), cycles: Math.trunc(age * 300),
          soc: r3(rng.uniform(0.4, 0.9)), voltage_v: r1(segV(cfg)), is_new: age < 0.5 }));
      }
    }
    for (let i = 1; i <= 18; i++) {
      const soh = r3(rng.uniform(0.8, 0.96));
      out.push(makeSeg({ segment_id: "POOL-" + String(i).padStart(2, "0"), location: "pool", soh,
        soh_test: soh, resistance_mohm: resistance(soh), cycles: Math.trunc((1 - soh) * 12000),
        soc: 0.4, documents: DOCS_ALL() }));
    }
    for (let i = 1; i <= 3; i++) {
      out.push(makeSeg({ segment_id: "NEW-" + String(i).padStart(2, "0"), location: "pool", soh: 1,
        soh_test: 1, resistance_mohm: resistance(1), soc: 0.4, is_new: true, documents: DOCS_ALL() }));
    }
    const storage = [
      ["STORE-01", 0.72, 0.71, DOCS_ALL(), 0.42, 14],
      ["STORE-02", 0.84, null, { bms_history: true, test_report: false, passport: true }, 0.35, 9],
      ["STORE-03", 0.78, 0.64, DOCS_ALL(), 0.55, 18],
      ["STORE-04", 0.66, 0.66, { bms_history: true, test_report: true, passport: false }, 0.31, -3],
      ["STORE-05", 0.41, 0.40, DOCS_ALL(), 0.24, 12],
    ];
    for (const [id, soh, test, docs, soc, temp] of storage) {
      out.push(makeSeg({ segment_id: id, location: "storage", soh, soh_test: test,
        resistance_mohm: resistance(soh), cycles: Math.trunc((1 - soh) * 12000), soc, temp_c: temp,
        documents: docs }));
    }
    return out;
  }

  function Gateway(segments, seed, cfg) {
    this.rng = new Rng(seed);
    this.trueSoh = {}; this.soc = {}; this.cycles = {}; this.tickNo = 0;
    for (const s of segments) { this.trueSoh[s.segment_id] = s.soh; this.soc[s.segment_id] = s.soc; this.cycles[s.segment_id] = s.cycles; }
    this.reading = (seg, ts) => {
      const rng = this.rng, id = seg.segment_id;
      if (this.trueSoh[id] === undefined) this.trueSoh[id] = seg.soh;
      const t = this.trueSoh[id];
      const hour = this.tickNo % 24, driving = hour >= 6 && hour <= 22;
      const current = driving ? rng.uniform(60, 180) : -rng.uniform(80, 120);
      let soc = this.soc[id] ?? 0.6;
      soc += (driving ? -0.035 : 0.06) / Math.max(t, 0.3);
      soc = Math.min(0.98, Math.max(0.08, soc));
      this.soc[id] = soc;
      if (!driving && soc >= 0.97) this.cycles[id] = (this.cycles[id] || 0) + 1;
      const weak = 1 - t, cellV = 3.0 + 1.15 * soc;
      const spread = 0.01 + 0.25 * weak * weak + rng.uniform(0, 0.01);
      const temp = 18 + Math.abs(current) * 0.07 + 25 * weak + rng.uniform(-1.5, 1.5);
      const noisy = t + rng.uniform(-0.01, 0.01);
      return { segment_id: id, bus_id: seg.bus_id || "", ts,
        pack_voltage_v: r1(cellV * cfg.cells_in_series_per_segment),
        cell_v_min: r3(cellV - spread / 2), cell_v_max: r3(cellV + spread / 2),
        current_a: r1(current), temp_c: r1(temp), soc: r3(soc),
        soh: r3(Math.max(0, Math.min(1, noisy))),
        resistance_mohm: r3(resistance(t) * (1 + 0.004 * (temp - 25))), cycles: this.cycles[id] || 0 };
    };
    this.tick = (segs, ts) => {
      this.tickNo += 1;
      for (const k in this.trueSoh) this.trueSoh[k] = Math.max(0.3, this.trueSoh[k] - 0.00002);
      return segs.filter((s) => s.location === "bus" && !s.isolated).map((s) => this.reading(s, ts));
    };
  }

  // ---------- processing ----------
  const LIMITS = { pack_voltage_v: [0, 1000], cell_v_min: [2, 4.4], cell_v_max: [2, 4.4],
    current_a: [-1000, 1000], temp_c: [-40, 90], soc: [0, 1], soh: [0, 1], resistance_mohm: [0, 100] };

  function validate(r) {
    const p = [];
    for (const k in LIMITS) {
      const v = r[k], [lo, hi] = LIMITS[k];
      if (typeof v !== "number" || isNaN(v) || v < lo || v > hi) p.push(`${k}=${v} outside ${lo}..${hi}`);
    }
    if (r.cell_v_min > r.cell_v_max) p.push("cell_v_min is above cell_v_max");
    if (r.cycles < 0) p.push("cycles is negative");
    return p;
  }

  function ingest(seg, r, cfg) {
    const prev = seg.soh;
    seg.soh = Math.round((0.8 * seg.soh + 0.2 * r.soh) * 10000) / 10000;
    seg.soc = r.soc; seg.temp_c = r.temp_c; seg.voltage_v = r.pack_voltage_v;
    seg.cell_spread_v = r3(r.cell_v_max - r.cell_v_min); seg.resistance_mohm = r.resistance_mohm;
    seg.cycles = Math.max(seg.cycles, r.cycles); seg.last_seen = r.ts;
    const alarms = [];
    if (r.temp_c > cfg.max_cell_temp_c) alarms.push(`High temperature: ${r.temp_c} °C`);
    if (seg.cell_spread_v > cfg.max_voltage_spread_v) alarms.push(`Cell voltage spread ${seg.cell_spread_v} V (cell imbalance)`);
    if (prev - r.soh > 0.05) alarms.push(`Sudden health drop: reading ${r.soh.toFixed(2)} vs ${prev.toFixed(2)}`);
    seg.alarms = alarms;
    return alarms;
  }

  // ---------- economics ----------
  const FADE = 0.0018, HEAT = 0.02, NEW_R = 1.2;
  const usableKwh = (minSoh, c) => c.segments_per_bus * c.segment_kwh * minSoh * c.usable_window;
  function rangeCostMonth(soh, others, c) {
    if (!others.length) return 0;
    const now = Math.min(soh, ...others), after = Math.min(...others);
    if (soh > now + 1e-9) return 0;
    const dn = Math.max(0, c.daily_route_kwh - usableKwh(now, c));
    const da = Math.max(0, c.daily_route_kwh - usableKwh(after, c));
    return (dn - da) * c.deficit_cost_per_kwh_eur * c.service_days_per_month;
  }
  function heatCostMonth(res, c) {
    const extra = Math.max(0, res / NEW_R - 1);
    return (c.daily_route_kwh / c.segments_per_bus) * HEAT * extra * c.electricity_eur_per_kwh * c.service_days_per_month;
  }
  function replacementCost(soh, isNew, c) {
    const price = isNew ? segPrice(c) : segPrice(c) * soh * c.matched_segment_discount;
    return price + c.swap_labour_eur + c.night_out_of_service_eur;
  }
  function decide(seg, others, c) {
    const os = others.map((o) => o.soh);
    const target = os.length ? os.reduce((a, b) => a + b, 0) / os.length : seg.soh;
    const keep = (rangeCostMonth(seg.soh, os, c) + heatCostMonth(seg.resistance_mohm, c)) * c.horizon_months;
    const replace = replacementCost(target, false, c);
    let action = "keep", reasons = [];
    if (seg.damaged) { action = "replace"; reasons = ["Marked damaged"]; }
    else if (seg.soh < c.second_life_min_soh) { action = "replace"; reasons = [`Health ${pct(seg.soh)} is below the safe minimum`]; }
    else if (keep > replace) { action = "replace"; reasons.push(`Keeping it costs about ${eur(keep)} over ${c.horizon_months} months; a matched replacement costs about ${eur(replace)}`); }
    if (seg.alarms.some((a) => a.includes("High temperature"))) { action = "replace"; reasons.push("Overheating: inspect before the next shift"); }
    if (action === "keep") reasons.push(`Keeping it costs about ${eur(keep)} over ${c.horizon_months} months, less than a ${eur(replace)} swap`);
    return { segment_id: seg.segment_id, action, keep_cost_eur: Math.round(keep * 100) / 100,
      replace_cost_eur: Math.round(replace * 100) / 100, reasons };
  }
  function monthsUntilFlag(seg, others, c, max) {
    for (let m = 0; m <= max; m++) {
      const f = Object.assign({}, seg, { soh: Math.max(0, seg.soh - FADE * m * 1.5), resistance_mohm: seg.resistance_mohm * (1 + 0.01 * m) });
      const of = others.map((o) => Object.assign({}, o, { soh: Math.max(0, o.soh - FADE * m) }));
      if (decide(f, of, c).action === "replace") return m;
    }
    return null;
  }
  function swapSaving(c, matched = 0.85) {
    const whole = c.pack_price_eur + c.swap_labour_eur + c.night_out_of_service_eur;
    const one = replacementCost(matched, false, c);
    return { whole_pack_eur: Math.round(whole), one_matched_segment_eur: Math.round(one),
      one_new_segment_eur: Math.round(replacementCost(1, true, c)), saving_eur: Math.round(whole - one),
      saving_share: r3((whole - one) / whole) };
  }

  // ---------- matching ----------
  const evidenceComplete = (s) => s.soh_test !== null && s.documents.bms_history && s.documents.test_report && s.documents.passport;
  function findMatch(staying, pool, c) {
    if (!staying.length) return { match: null, target_soh: null, note: "No segments stay in this bus" };
    const target = staying.reduce((a, s) => a + s.soh, 0) / staying.length;
    const allowNew = target >= c.new_segment_min_avg_soh;
    const cands = pool.filter((p) => p.location === "pool" && !p.damaged && evidenceComplete(p) && (allowNew || !p.is_new));
    if (!cands.length) return { match: null, target_soh: r3(target), note: "No suitable segment in the pool" };
    cands.sort((a, b) => Math.abs(a.soh - target) - Math.abs(b.soh - target) || a.segment_id.localeCompare(b.segment_id));
    const best = cands[0], gap = Math.abs(best.soh - target);
    return { match: best.segment_id, match_soh: best.soh, target_soh: r3(target), gap: r3(gap),
      within_tolerance: gap <= c.match_tolerance, is_new: best.is_new,
      note: gap <= c.match_tolerance ? "Health matches the segments staying in the bus"
        : `Closest available is ${pct(gap)} away from the others: order a closer match if possible` };
  }

  // ---------- safety ----------
  function requestIsolation(b) {
    const pre = [
      ["Bus parked", b.parked], ["Gear in neutral", b.in_neutral], ["Parking brake on", b.parking_brake],
      ["Charger unplugged", !b.charger_connected], ["No current flowing", Math.abs(b.pack_current_a || 0) < 1],
      ["Technician certified", b.certified], ["Technician on site", b.on_site],
      ["Command over depot local network", b.local_network], ["Technician named", !!(b.technician || "").trim()],
    ].map(([check, ok]) => ({ check, passed: !!ok }));
    if (!pre.every((c) => c.passed)) {
      return { allowed: false, isolated: false, checks: pre,
        message: "Blocked: " + pre.filter((c) => !c.passed).map((c) => c.check).join(", ") };
    }
    const confirmed = b.contactors_confirmed !== false;
    const post = [
      { check: "Positive contactor open", passed: true },
      { check: "Negative contactor open", passed: confirmed },
      { check: "Output below 1.0 V", passed: confirmed },
    ];
    if (!confirmed) return { allowed: true, isolated: false, checks: pre.concat(post),
      message: "Fault: contactors could not be confirmed open. Swap blocked; call maintenance." };
    return { allowed: true, isolated: true, checks: pre.concat(post),
      message: "Segment isolated. Next: pull the manual service disconnect (blocks below 60 V), then remove the segment. Bus is locked out until the job is closed." };
  }

  // ---------- storage ----------
  function storageStatus(s, c) {
    const actions = []; let ok = true;
    if (s.damaged || s.alarms.length) { ok = false; actions.push("Abnormal: move to the separate damaged-battery cabinet and send to Test"); }
    if (s.soc < c.storage_soc_min) {
      ok = false;
      actions.push(s.temp_c <= c.storage_min_temp_c
        ? `Charge low (${pct(s.soc)}) but too cold to charge: warm above ${c.storage_min_temp_c} °C first, then top up to ${pct(c.storage_soc_min)}`
        : `Top up from ${pct(s.soc)} to ${pct(c.storage_soc_min)}-${pct(c.storage_soc_max)}`);
    } else if (s.soc > c.storage_soc_max) { ok = false; actions.push(`Discharge from ${pct(s.soc)} to ${pct(c.storage_soc_max)} at the discharge station`); }
    if (s.temp_c <= c.storage_min_temp_c) { ok = false; actions.push(`${s.temp_c} °C: switch on the enclosure heater; never charge below 0 °C`); }
    else if (s.temp_c > c.storage_max_temp_c) { ok = false; actions.push(`${s.temp_c} °C: improve ventilation or move to a cooler room`); }
    if (!actions.length) actions.push("Stored correctly: keep monitoring");
    return { segment_id: s.segment_id, ok, soc: s.soc, temp_c: s.temp_c, actions };
  }

  // ---------- routing ----------
  const DOC_NAMES = { bms_history: "BMS history", test_report: "lab test report", passport: "battery passport" };
  const DEST = { pool: "Segment pool (another bus)", second_life: "Second life (battery bank)", recycling: "Recycling" };
  const destFor = (soh, damaged, c) => damaged ? "recycling" : soh >= c.bus_min_soh ? "pool" : soh >= c.second_life_min_soh ? "second_life" : "recycling";
  function route(s, c) {
    const res = (outcome, planning, steps, next, intended = null) => ({ segment_id: s.segment_id, outcome, planning_soh: planning, intended, steps, next_step: next });
    const figs = [s.soh, s.soh_test].filter((f) => f !== null && f !== undefined), steps = [];
    if (!figs.length) { steps.push("No health figure on file"); return res("test", null, steps, "Run a capacity test before any match"); }
    steps.push("Health figure on file");
    const planning = Math.min(...figs);
    if (figs.length === 2 && Math.abs(s.soh - s.soh_test) > c.figure_conflict_tolerance + 1e-9) {
      steps.push(`Figures disagree: BMS ${pct(s.soh)} vs test ${pct(s.soh_test)}`);
      return res("test", planning, steps, `Re-test; until then plan with ${pct(planning)} (${DEST[destFor(planning, s.damaged, c)]})`);
    }
    steps.push(figs.length === 2 ? "Figures agree" : "Only one figure, nothing to compare");
    const dest = destFor(planning, s.damaged, c);
    steps.push("Fits: " + DEST[dest]);
    if (dest === "recycling") return res("recycling", planning, steps, "Send to the recycler; materials go back to the maker");
    if (!s.documents.test_report) { steps.push("Missing: lab test report"); return res("test", planning, steps, `Fits ${DEST[dest]} on paper; run a capacity test before sending it`, dest); }
    const missing = Object.keys(DOC_NAMES).filter((k) => !s.documents[k]).map((k) => DOC_NAMES[k]);
    if (missing.length) { steps.push("Missing: " + missing.join(", ")); return res("ask", planning, steps, `Fits ${DEST[dest]}, but ask for the ${missing.join(", ")}`, dest); }
    steps.push("All documents on file");
    return res(dest, planning, steps, "Send to " + DEST[dest]);
  }

  // ---------- RENEW ----------
  const PROJECTS = [["Community greenhouse (solar storage)", 4.0], ["Tool library (backup power)", 2.0]];
  const RECORDS = [
    { id: "R-01", reported_kwh: 5.0, report_kwh: null, missing: [], note: "Test report and usage history on file" },
    { id: "R-02", reported_kwh: 2.6, report_kwh: null, missing: [], note: "Test report and usage history on file" },
    { id: "R-03", reported_kwh: 4.5, report_kwh: null, missing: ["usage history"], note: "Usage history missing" },
    { id: "R-04", reported_kwh: 3.2, report_kwh: 1.8, missing: [], note: "Attached report says 1.8 kWh" },
    { id: "R-05", reported_kwh: null, report_kwh: null, missing: ["test report"], note: "Test report missing" },
    { id: "R-06", reported_kwh: 1.5, report_kwh: null, missing: [], note: "Test report and usage history on file" },
  ];
  const bestProject = (k) => { for (const [n, need] of PROJECTS) if (k >= need) return n; return null; };
  function renewCompare() {
    let br = 0, er = 0, bv = 0, ev = 0, et = 0; const rows = [];
    for (const r of RECORDS) {
      let b, bw, e, ew;
      if (r.reported_kwh === null) { b = "Review"; bw = "Energy figure missing"; }
      else { const p = bestProject(r.reported_kwh); [b, bw] = p ? ["Match", p] : ["Review", `${r.reported_kwh} kWh fits neither project`]; }
      if (r.reported_kwh === null) { e = "Test"; ew = "No energy figure: run a capacity test before any match"; }
      else if (r.report_kwh !== null && r.report_kwh !== r.reported_kwh) {
        const low = Math.min(r.reported_kwh, r.report_kwh);
        e = "Test"; ew = `Record says ${r.reported_kwh} kWh, report says ${r.report_kwh} kWh: re-test; planning with ${low} kWh fits ${bestProject(low) || "no project"}`;
      } else {
        const p = bestProject(r.reported_kwh);
        if (!p) { e = "No match"; ew = `${r.reported_kwh} kWh fits neither project`; }
        else if (r.missing.length) { e = "Ask"; ew = `Fits ${p}, but ask the owner for the ${r.missing.join(", ")}`; }
        else { e = "Match"; ew = p; }
      }
      const weak = r.reported_kwh === null || r.report_kwh !== null || r.missing.length > 0;
      br += b === "Match" && weak; er += e === "Match" && weak; bv += b !== "Match"; ev += e !== "Match"; et += e === "Test";
      rows.push(Object.assign({}, r, { baseline: b, baseline_reason: bw, ecoswap: e, ecoswap_reason: ew, changed: b !== e }));
    }
    return { rows, summary: { matched_on_weak_evidence: { baseline: br, ecoswap: er }, sent_to_review: { baseline: bv, ecoswap: ev }, lab_tests_needed: et, records: RECORDS.length },
      example: "R-04 is reported at 3.2 kWh, but its own test report says 1.8 kWh. The baseline sends it to the tool library (needs 2 kWh), where it would run out during a power cut. EcoSwap holds it for a re-test. Trade-off: one more battery waits for a test, in exchange for no match made on conflicting data." };
  }

  // ---------- service (same methods as the Python API) ----------
  function LocalBackend(seed = 7) {
    const self = this;
    self.mode = "browser";
    self.cfg = clone(DEFAULT_CONFIG);
    let segs, gw, testRng, events, clock, readings;

    function log(kind, id, actor, message) { events.unshift({ ts: Date.now() / 1000, kind, segment_id: id, actor, message }); if (events.length > 300) events.pop(); }
    function get(id) { const s = segs[id]; if (!s) throw new Error("Unknown segment " + id); return s; }
    const all = () => Object.values(segs);
    const busSegs = (bus) => all().filter((s) => s.bus_id === bus && s.location === "bus").sort((a, b) => a.position - b.position);
    const busIds = () => [...new Set(all().filter((s) => s.bus_id && s.location === "bus").map((s) => s.bus_id))].sort();
    const decisionFor = (s) => decide(s, busSegs(s.bus_id).filter((o) => o.segment_id !== s.segment_id), self.cfg);

    function reset() {
      segs = {}; for (const s of buildFleet(seed, self.cfg)) segs[s.segment_id] = s;
      gw = new Gateway(all(), seed + 4, self.cfg); testRng = new Rng(seed + 99);
      events = []; clock = 1797033600; readings = {};
      log("system", null, "system", `Fleet loaded: ${self.cfg.buses} buses, ${all().length} segments`);
    }

    function ingestBatch(batch) {
      let accepted = 0; const rejected = [], alarms = [];
      for (const r of batch) {
        const s = segs[r.segment_id];
        if (!s) { rejected.push({ segment_id: r.segment_id, problems: ["unknown segment"] }); continue; }
        if (s.isolated) { rejected.push({ segment_id: r.segment_id, problems: ["segment is isolated"] }); continue; }
        const p = validate(r);
        if (p.length) { rejected.push({ segment_id: r.segment_id, problems: p }); continue; }
        for (const a of ingest(s, r, self.cfg)) { alarms.push({ segment_id: r.segment_id, alarm: a }); log("alarm", r.segment_id, "bms", a); }
        (readings[r.segment_id] = readings[r.segment_id] || []).push(r);
        if (readings[r.segment_id].length > 48) readings[r.segment_id].shift();
        accepted++;
      }
      return { accepted, rejected, alarms };
    }

    function busView(bus) {
      const ss = busSegs(bus);
      if (!ss.length) throw new Error("Unknown bus " + bus);
      let flagged = 0;
      const items = ss.map((s) => { const d = decisionFor(s); flagged += d.action === "replace"; return Object.assign(clone(s), { decision: d }); });
      const minSoh = Math.min(...ss.map((s) => s.soh)), locked = ss.some((s) => s.isolated);
      return { bus_id: bus, segments: items, min_soh: minSoh, locked_out: locked,
        status: locked ? "locked" : flagged ? "swap" : minSoh < 0.84 ? "watch" : "ok",
        usable_kwh: r1(usableKwh(minSoh, self.cfg)), route_kwh: self.cfg.daily_route_kwh };
    }

    const api = {
      health: async () => ({ ok: true }),
      getConfig: async () => Object.assign(clone(self.cfg), { segment_price_eur: segPrice(self.cfg) }),
      putConfig: async (v) => { for (const k in v) { if (!(k in DEFAULT_CONFIG)) throw new Error("Unknown setting: " + k); self.cfg[k] = Number(v[k]); } return api.getConfig(); },
      telemetry: async (batch) => ingestBatch(batch),
      tick: async (hours = 1) => {
        const t = { accepted: 0, rejected: 0, alarms: 0 };
        for (let i = 0; i < Math.max(1, Math.min(hours, 168)); i++) {
          clock += 3600;
          const r = ingestBatch(gw.tick(all(), clock));
          t.accepted += r.accepted; t.rejected += r.rejected.length; t.alarms += r.alarms.length;
        }
        return t;
      },
      reset: async () => { reset(); return { ok: true }; },
      fleet: async () => {
        const buses = busIds().map(busView);
        const counts = {}; for (const k of ["ok", "watch", "swap", "locked"]) counts[k] = buses.filter((b) => b.status === k).length;
        const locations = {}; for (const s of all()) locations[s.location] = (locations[s.location] || 0) + 1;
        return { buses, counts, locations, saving: swapSaving(self.cfg), sim_time: clock,
          alarms: all().filter((s) => s.alarms.length && s.location === "bus").map((s) => ({ segment_id: s.segment_id, alarms: s.alarms })) };
      },
      bus: async (id) => busView(id),
      segment: async (id) => Object.assign(clone(get(id)), { history: (readings[id] || []).slice() }),
      decisions: async () => {
        const out = [];
        for (const b of busIds()) for (const s of busSegs(b)) {
          const d = decisionFor(s);
          if (d.action === "replace") out.push(Object.assign(d, { bus_id: b, soh: s.soh, margin_eur: Math.round((d.keep_cost_eur - d.replace_cost_eur) * 100) / 100 }));
        }
        return out.sort((a, b) => a.soh - b.soh);
      },
      forecast: async (months = 12) => {
        const buckets = new Array(months + 1).fill(0);
        for (const b of busIds()) { const ss = busSegs(b); for (const s of ss) { const m = monthsUntilFlag(s, ss.filter((o) => o !== s), self.cfg, months); if (m !== null) buckets[m]++; } }
        return { months: [...Array(months + 1).keys()], segments_to_order: buckets, note: "Month 0 = flagged now. Assumes typical fade; a weak segment fades faster." };
      },
      match: async (id) => {
        const s = get(id);
        if (s.location !== "bus") throw new Error(id + " is not in a bus");
        return findMatch(busSegs(s.bus_id).filter((o) => o.segment_id !== id), all().filter((p) => p.location === "pool"), self.cfg);
      },
      isolate: async (id, body) => {
        const s = get(id);
        if (s.location !== "bus") throw new Error(id + " is not in a bus");
        const r = requestIsolation(body);
        if (r.isolated) { s.isolated = true; log("isolate", id, body.technician, "Contactors opened and confirmed; bus locked out"); }
        else log("isolate_blocked", id, body.technician || "unknown", r.message);
        return r;
      },
      swap: async (id, repId, tech) => {
        const old = get(id), nw = get(repId);
        if (!old.isolated) throw new Error("Isolate the segment first: the swap is blocked until its contactors are confirmed open");
        if (nw.location !== "pool") throw new Error(repId + " is not in the segment pool");
        if (!(tech || "").trim()) throw new Error("Name the technician closing the job");
        const bus = old.bus_id, pos = old.position;
        const staying = busSegs(bus).filter((o) => o.segment_id !== id);
        const soc = staying.length ? r3(staying.reduce((a, o) => a + o.soc, 0) / staying.length) : 0.5;
        Object.assign(nw, { location: "bus", bus_id: bus, position: pos, soc, isolated: false });
        gw.trueSoh[nw.segment_id] = nw.soh; gw.soc[nw.segment_id] = soc;
        Object.assign(old, { location: "storage", bus_id: null, position: null, isolated: false, alarms: [],
          soc: self.cfg.storage_soc_min, temp_c: 15, soh_test: null, documents: Object.assign({}, old.documents, { test_report: false }) });
        log("swap", id, tech, `Replaced by ${repId} in ${bus} slot ${pos}; job closed, lockout released`);
        log("storage", id, tech, `Brought to ${pct(self.cfg.storage_soc_min)} at the discharge station and stored`);
        return { bus: busView(bus), removed: clone(old), next: "Overnight charge balances the pack. Removed segment waits for a lab test." };
      },
      storage: async () => all().filter((s) => s.location === "storage" || s.location === "testing")
        .map((s) => Object.assign(storageStatus(s, self.cfg), { route: route(s, self.cfg) })),
      route: async (id) => route(get(id), self.cfg),
      applyRoute: async (id) => {
        const s = get(id);
        if (s.location !== "storage" && s.location !== "testing") throw new Error(id + " is not waiting for routing");
        const r = route(s, self.cfg);
        const move = { pool: "pool", second_life: "second_life", recycling: "recycling", test: "testing" }[r.outcome];
        if (move) { s.location = move; log("route", id, "app", `${r.outcome}: ${r.next_step}`); }
        else log("route", id, "app", "Held: " + r.next_step);
        return Object.assign(r, { location: s.location });
      },
      labTest: async (id) => {
        const s = get(id);
        if (s.location !== "storage" && s.location !== "testing") throw new Error(id + " is not at the testing centre or in storage");
        const m = r3(Math.max(0, Math.min(1, (s.soh ?? 0.7) + testRng.uniform(-0.02, 0.02))));
        s.soh_test = m; if (s.soh === null) s.soh = m;
        if (Math.abs(s.soh - m) > self.cfg.figure_conflict_tolerance) s.soh = m;
        s.documents = Object.assign({}, s.documents, { test_report: true }); s.location = "storage";
        log("test", id, "testing centre", "Capacity test: " + pct(m));
        return { segment: clone(s), route: route(s, self.cfg) };
      },
      addDocument: async (id, doc) => {
        const s = get(id);
        if (!(doc in DOC_NAMES)) throw new Error("Unknown document " + doc);
        s.documents = Object.assign({}, s.documents, { [doc]: true });
        log("document", id, "owner", DOC_NAMES[doc] + " received");
        return { segment: clone(s), route: route(s, self.cfg) };
      },
      renew: async () => renewCompare(),
      events: async (limit = 100) => events.slice(0, limit),
    };
    Object.assign(self, api);
    reset();
  }

  global.EcoSwapEngine = { LocalBackend, Rng, DEFAULT_CONFIG, route, decide, findMatch, requestIsolation, storageStatus, renewCompare, swapSaving, buildFleet };
  if (typeof module !== "undefined") module.exports = global.EcoSwapEngine;
})(typeof window !== "undefined" ? window : globalThis);
