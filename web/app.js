/* EcoSwap dashboard. Talks to the Python API when it is running; otherwise runs the same
 * logic in the browser (engine.js), so the page also works from GitHub Pages or a shared link. */
(function () {
  "use strict";

  // ---------- backend ----------
  function ApiBackend() {
    const call = async (method, path, body) => {
      const r = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.detail ? (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail)) : r.statusText);
      return data;
    };
    return {
      mode: "live",
      health: () => call("GET", "/api/health"),
      getConfig: () => call("GET", "/api/config"),
      putConfig: (v) => call("PUT", "/api/config", v),
      telemetry: (b) => call("POST", "/api/telemetry", b),
      tick: (h) => call("POST", "/api/simulate/tick?hours=" + h),
      reset: () => call("POST", "/api/reset"),
      fleet: () => call("GET", "/api/fleet"),
      bus: (id) => call("GET", "/api/buses/" + id),
      segment: (id) => call("GET", "/api/segments/" + id),
      decisions: () => call("GET", "/api/decisions"),
      forecast: () => call("GET", "/api/forecast"),
      match: (id) => call("GET", "/api/match/" + id),
      isolate: (id, b) => call("POST", "/api/isolate/" + id, b),
      swap: (id, rep, tech) => call("POST", "/api/swap/" + id, { replacement_id: rep, technician: tech }),
      storage: () => call("GET", "/api/storage"),
      route: (id) => call("GET", "/api/route/" + id),
      applyRoute: (id) => call("POST", "/api/route/" + id + "/apply"),
      labTest: (id) => call("POST", "/api/test/" + id),
      addDocument: (id, doc) => call("POST", "/api/documents/" + id, { document: doc }),
      renew: () => call("GET", "/api/renew"),
      events: () => call("GET", "/api/events"),
    };
  }

  async function pickBackend() {
    if (location.protocol.startsWith("http")) {
      try {
        const ctrl = new AbortController();
        setTimeout(() => ctrl.abort(), 1500);
        const r = await fetch("/api/health", { signal: ctrl.signal });
        if (r.ok && (await r.json()).ok) return ApiBackend();
      } catch (e) { /* no server: fall back to the browser engine */ }
    }
    return new window.EcoSwapEngine.LocalBackend();
  }

  // ---------- helpers ----------
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pct = (x) => (x === null || x === undefined ? "—" : Math.round(x * 100) + "%");
  const eur = (x) => "€" + Math.round(x).toLocaleString("en-US");
  const healthColor = (s) => (s >= 0.84 ? "var(--good)" : s >= 0.72 ? "var(--watch)" : "var(--bad)");
  const meter = (s) => `<div class="health"><div class="meter"><i style="width:${Math.round((s || 0) * 100)}%;background:${healthColor(s)}"></i></div><span>${pct(s)}</span></div>`;
  const OUTCOME = { pool: "Another bus", second_life: "Second life", recycling: "Recycling", test: "Test", ask: "Ask", testing: "At testing centre",
    storage: "Storage", bus: "In bus" };
  const badge = (key, label) => `<span class="badge b-${esc(key).replace(" ", "")}">${esc(label || OUTCOME[key] || key)}</span>`;
  function toast(text) { const t = $("#toast"); t.textContent = text; t.classList.add("show"); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 3200); }

  // ---------- state ----------
  let B;
  const S = { view: "fleet", filter: "all", bus: null, swap: null, streamTimer: null, lastBatch: null, feedSeg: "BUS-026-S3", faultLog: [] };

  async function run(fn) {
    try { await fn(); } catch (e) { toast(e.message); console.error(e); }
  }

  // ---------- views ----------
  const views = {};

  views.fleet = async () => {
    const f = await B.fleet();
    const flagged = f.buses.reduce((n, b) => n + b.segments.filter((s) => s.decision.action === "replace").length, 0);
    const buses = f.buses.filter((b) => S.filter === "all" || b.status === S.filter);
    const sel = S.bus ? f.buses.find((b) => b.bus_id === S.bus) : null;
    $("#main").innerHTML = `
      <h1>Monitor the fleet</h1>
      <p class="lead">Every bus carries five battery segments. Each tile shows their health; the bus is only as strong as its weakest segment. Click a bus to see why a segment is flagged.</p>
      <div class="kpis">
        <div class="kpi good"><div class="v">${f.counts.ok}</div><div class="l">Buses healthy</div></div>
        <div class="kpi watch"><div class="v">${f.counts.watch}</div><div class="l">Buses to watch</div></div>
        <div class="kpi bad"><div class="v">${flagged}</div><div class="l">Segments to replace</div></div>
        <div class="kpi"><div class="v" style="color:var(--lock)">${f.counts.locked}</div><div class="l">Buses locked out (swap in progress)</div></div>
        <div class="kpi accent"><div class="v">${eur(f.saving.saving_eur)}</div><div class="l">Saved per swap vs a whole pack</div></div>
      </div>
      <div class="row">
        <div class="grow panel">
          <div class="chips">${["all", "swap", "watch", "ok", "locked"].map((k) => `<button class="chip ${S.filter === k ? "active" : ""}" data-filter="${k}">${{ all: "All buses", swap: "Needs a swap", watch: "Watch", ok: "Healthy", locked: "Locked out" }[k]}</button>`).join("")}</div>
          <div class="grid">${buses.map((b) => `
            <button class="bus ${S.bus === b.bus_id ? "sel" : ""}" data-bus="${b.bus_id}" title="${b.bus_id}: weakest segment ${pct(b.min_soh)}">
              <div class="id"><span>${b.bus_id.replace("BUS-", "#")}</span><span class="dot st-${b.status}"></span></div>
              <div class="bars">${b.segments.map((s) => `<i style="height:${Math.max(8, Math.round((s.soh - 0.4) / 0.6 * 100))}%;background:${s.isolated ? "var(--lock)" : healthColor(s.soh)}"></i>`).join("")}</div>
            </button>`).join("") || `<div class="empty">No buses in this group.</div>`}
          </div>
        </div>
        <div class="drawer panel">${sel ? busDetail(sel) : `<div class="empty">Select a bus to see its five segments, the cost of keeping each one and the cost of replacing it.</div>`}</div>
      </div>`;
  };

  function busDetail(b) {
    const maxCost = Math.max(...b.segments.map((s) => Math.max(s.decision.keep_cost_eur, s.decision.replace_cost_eur)), 1);
    return `
      <div style="display:flex;justify-content:space-between;align-items:center">
        <h2 style="margin:0">${b.bus_id}</h2>${badge(b.status === "swap" ? "replace" : b.status === "locked" ? "ask" : b.status, { ok: "Healthy", watch: "Watch", swap: "Needs a swap", locked: "Locked out" }[b.status])}
      </div>
      <p class="small muted">Usable today: <b>${b.usable_kwh} kWh</b> of ${b.route_kwh} kWh needed for the day's routes${b.usable_kwh < b.route_kwh ? " — short, limited by the weakest segment" : ""}.</p>
      ${b.segments.map((s) => {
        const d = s.decision, flag = d.action === "replace";
        return `<div class="seg-card ${flag ? "flag" : ""}">
          <div class="top"><span class="mono">Slot ${s.position} · ${s.segment_id}</span>${s.isolated ? badge("ask", "Isolated") : badge(d.action, flag ? "Replace" : "Keep")}</div>
          <div class="stats">
            <div>Health<b>${pct(s.soh)}</b></div><div>Charge<b>${pct(s.soc)}</b></div>
            <div>Temp<b>${s.temp_c} °C</b></div><div>Resistance<b>${s.resistance_mohm} mΩ</b></div>
          </div>
          <div class="cost"><span style="width:118px" class="muted">Keep (${12} mo)</span><div class="costbar" style="width:${Math.round(d.keep_cost_eur / maxCost * 150)}px;background:${flag ? "var(--bad)" : "#b8c2ca"}"></div><span>${eur(d.keep_cost_eur)}</span></div>
          <div class="cost"><span style="width:118px" class="muted">Replace (matched)</span><div class="costbar" style="width:${Math.round(d.replace_cost_eur / maxCost * 150)}px;background:var(--accent)"></div><span>${eur(d.replace_cost_eur)}</span></div>
          ${s.alarms.length ? `<div class="msg err small">${s.alarms.map(esc).join("<br>")}</div>` : ""}
          <div class="small muted" style="margin-top:4px">${esc(d.reasons[0])}</div>
          ${flag && !s.isolated ? `<button class="btn primary sm" style="margin-top:8px" data-startswap="${s.segment_id}">Start swap →</button>` : ""}
          ${s.isolated ? `<button class="btn sm" style="margin-top:8px" data-startswap="${s.segment_id}">Continue swap →</button>` : ""}
        </div>`;
      }).join("")}`;
  }

  views.decide = async () => {
    const [dec, fc, cfg] = await Promise.all([B.decisions(), B.forecast(), B.getConfig()]);
    const max = Math.max(...fc.segments_to_order, 1), W = 1000, H = 150, bw = W / fc.months.length;
    const extra = (d) => d.reasons.filter((r) => !r.startsWith("Keeping it costs")).join(" ") || "Cost threshold crossed";
    $("#main").innerHTML = `
      <h1>Decide what to replace</h1>
      <p class="lead">A segment is flagged when keeping it for the next ${cfg.horizon_months} months costs more than a health-matched replacement. Keeping costs include lost range (the weakest segment limits the whole pack) and energy wasted as heat.</p>
      <div class="panel">
        <h2 style="margin-top:0">Swap queue · ${dec.length} segments</h2>
        ${dec.length ? `<table><thead><tr><th>Segment</th><th>Health</th><th class="num">Keep, ${cfg.horizon_months} mo</th><th class="num">Replace</th><th class="num">Saved by swapping</th><th>Note</th><th></th></tr></thead><tbody>
          ${dec.map((d) => `<tr><td class="mono">${d.segment_id}</td><td>${meter(d.soh)}</td><td class="num">${eur(d.keep_cost_eur)}</td><td class="num">${eur(d.replace_cost_eur)}</td><td class="num"><b>${eur(Math.max(0, d.margin_eur))}</b></td><td class="small muted">${esc(extra(d))}</td><td><button class="btn primary sm" data-startswap="${d.segment_id}">Swap</button></td></tr>`).join("")}
        </tbody></table>` : `<div class="empty">Nothing to replace right now.</div>`}
      </div>
      <div class="panel chart" style="margin-top:16px">
        <h2 style="margin-top:0">Ordering forecast: segments expected to cross the threshold</h2>
        <svg viewBox="0 0 ${W} ${H + 50}" role="img" aria-label="Segments to order by month">
          ${fc.segments_to_order.map((v, i) => {
            const h = (v / max) * H, x = i * bw + 6, y = H - h + 20;
            return `<rect x="${x}" y="${y}" width="${bw - 12}" height="${h}" rx="3" fill="${i === 0 ? "#d2483a" : "#1f8a5b"}"></rect>
              <text x="${x + (bw - 12) / 2}" y="${y - 4}" text-anchor="middle" font-size="12" fill="#14202b">${v || ""}</text>
              <text x="${x + (bw - 12) / 2}" y="${H + 40}" text-anchor="middle" font-size="11" fill="#7c8a97">${i === 0 ? "now" : "+" + i + "m"}</text>`;
          }).join("")}
          <line x1="0" x2="${W}" y1="${H + 20}" y2="${H + 20}" stroke="#dfe4e8"></line>
        </svg>
        <p class="small muted">${esc(fc.note)} Order ${fc.segments_to_order.slice(1, 4).reduce((a, b) => a + b, 0)} more segments for the next three months.</p>
      </div>`;
  };

  views.swap = async () => {
    if (!S.swap) {
      const dec = await B.decisions();
      $("#main").innerHTML = `<h1>Swap safely</h1><p class="lead">Pick a flagged segment to start. The swap follows the depot process: match, isolate with safety checks, manual disconnect, swap, overnight balancing charge.</p>
        <div class="panel">${dec.length ? `<table><thead><tr><th>Segment</th><th>Health</th><th>Note</th><th></th></tr></thead><tbody>${dec.map((d) => `<tr><td class="mono">${d.segment_id}</td><td>${meter(d.soh)}</td><td class="small muted">${esc(d.reasons[0])}</td><td><button class="btn primary sm" data-startswap="${d.segment_id}">Start</button></td></tr>`).join("")}</tbody></table>` : `<div class="empty">No segments flagged.</div>`}</div>`;
      return;
    }
    const sw = S.swap;
    const bus = await B.bus(sw.bus_id);
    const seg = bus.segments.find((s) => s.segment_id === sw.segment_id);
    const stage = sw.done ? 4 : seg && seg.isolated ? 3 : sw.match ? 2 : 1;
    const steps = ["Match a replacement", "Isolate (app + checks)", "Disconnect & swap", "Done"];
    let body = "";
    if (stage <= 2) {
      const m = sw.match;
      const f = sw.form;
      body = `
        <div class="row">
          <div class="grow panel">
            <h2 style="margin-top:0">1 · Health-matched replacement</h2>
            ${m.match ? `<p>Install <b class="mono">${m.match}</b> at <b>${pct(m.match_soh)}</b> health. The four segments staying in ${sw.bus_id} average <b>${pct(m.target_soh)}</b>.</p>
              <div class="msg ${m.within_tolerance ? "ok" : "info"}">${esc(m.note)}${m.is_new ? " (brand-new segment: this bus is nearly new)" : ""}</div>
              <p class="small muted">Before the bus returns, the replacement is charged or discharged to the same level as the pack, so no current rushes between segments when it is connected.</p>` :
              `<div class="msg err">${esc(m.note)}</div>`}
          </div>
          <div class="grow panel">
            <h2 style="margin-top:0">2 · Isolate ${esc(sw.segment_id)}</h2>
            <p class="small muted">The app asks the BMS to open this segment's contactors only if every check passes. Try it with the charger still plugged in.</p>
            <div class="form-grid">
              <div>
                <div class="small muted" style="margin:4px 0">Bus</div>
                ${[["parked", "Bus parked"], ["in_neutral", "Gear in neutral"], ["parking_brake", "Parking brake on"], ["charger_connected", "Charger still plugged in"]].map(([k, l]) => `<label class="check"><input type="checkbox" data-form="${k}" ${f[k] ? "checked" : ""}>${l}</label>`).join("")}
              </div>
              <div>
                <div class="small muted" style="margin:4px 0">Technician</div>
                ${[["certified", "Certified for high voltage"], ["on_site", "On site at the depot"], ["local_network", "Using the depot's local network"]].map(([k, l]) => `<label class="check"><input type="checkbox" data-form="${k}" ${f[k] ? "checked" : ""}>${l}</label>`).join("")}
                <div class="field" style="margin-top:6px"><input data-form="technician" placeholder="Technician name" value="${esc(f.technician)}"></div>
              </div>
            </div>
            <label class="check small muted"><input type="checkbox" data-form="fault" ${f.fault ? "checked" : ""}>Simulate a stuck contactor</label>
            <button class="btn primary" id="isolate" ${m.match ? "" : "disabled"}>Isolate segment</button>
            ${sw.isolation ? `<ul class="results">${sw.isolation.checks.map((c) => `<li class="${c.passed ? "" : "fail"}">${esc(c.check)}</li>`).join("")}</ul>
              <div class="msg ${sw.isolation.isolated ? "ok" : "err"}">${esc(sw.isolation.message)}</div>` : ""}
          </div>
        </div>`;
    } else if (stage === 3) {
      body = `<div class="panel" style="max-width:720px">
        <h2 style="margin-top:0">3 · Manual disconnect and swap</h2>
        <div class="msg ok">${esc(sw.isolation ? sw.isolation.message : "Segment isolated; bus locked out.")}</div>
        <label class="check"><input type="checkbox" id="mds" ${sw.mds ? "checked" : ""}>Manual service disconnect pulled (segment split into blocks below 60 V)</label>
        <label class="check"><input type="checkbox" id="ppe" ${sw.ppe ? "checked" : ""}>Insulated gloves and tools in use; absence of voltage verified with a meter</label>
        <p>Remove <b class="mono">${esc(sw.segment_id)}</b> and install <b class="mono">${esc(sw.match.match)}</b> in slot ${seg.position}.</p>
        <button class="btn primary" id="doswap" ${sw.mds && sw.ppe ? "" : "disabled"}>Close job: reconnect and release lockout</button>
      </div>`;
    } else {
      const r = sw.result;
      body = `<div class="panel" style="max-width:760px">
        <h2 style="margin-top:0">Swap complete</h2>
        <div class="msg ok">${esc(sw.match.match)} is now in ${esc(sw.bus_id)} slot ${esc(String(r.bus.segments.find((s) => s.segment_id === sw.match.match)?.position ?? ""))}. ${esc(r.next)}</div>
        <p>Usable energy for ${esc(sw.bus_id)} is now <b>${r.bus.usable_kwh} kWh</b> (needs ${r.bus.route_kwh} kWh).</p>
        <p><b class="mono">${esc(sw.segment_id)}</b> was brought to ${pct(r.removed.soc)} at the discharge station and moved to monitored storage.</p>
        <button class="btn primary" data-view-go="storage">Route the removed segment →</button>
        <button class="btn" id="swapdone">Back to the swap queue</button>
      </div>`;
    }
    $("#main").innerHTML = `<h1>Swap ${esc(sw.segment_id)}</h1>
      <p class="lead">Done at the depot while the bus is out of service; the bus is back on the road the next morning.</p>
      <div class="steps">${steps.map((s, i) => `<div class="${i + 1 < stage ? "done" : i + 1 === stage ? "cur" : ""}">${i + 1}. ${s}</div>`).join("")}</div>${body}`;
  };

  views.storage = async () => {
    const [st, fleet] = await Promise.all([B.storage(), B.fleet()]);
    const loc = fleet.locations;
    $("#main").innerHTML = `
      <h1>Store and route removed segments</h1>
      <p class="lead">Removed segments wait at 30–50% charge, above freezing, disconnected and still monitored. The SecondCharge rules then ask four questions in order and only send a segment on when its evidence is complete.</p>
      <div class="kpis">
        <div class="kpi"><div class="v">${loc.storage || 0}</div><div class="l">In storage</div></div>
        <div class="kpi watch"><div class="v">${loc.testing || 0}</div><div class="l">At the testing centre</div></div>
        <div class="kpi good"><div class="v">${loc.pool || 0}</div><div class="l">In the segment pool</div></div>
        <div class="kpi accent"><div class="v">${loc.second_life || 0}</div><div class="l">In second-life battery banks</div></div>
        <div class="kpi bad"><div class="v">${loc.recycling || 0}</div><div class="l">Sent to recycling</div></div>
      </div>
      <div class="panel">
        <div class="flow" style="margin-bottom:10px"><span>1. Health figure on file?</span><span>2. Figures agree?</span><span>3. Fits a destination?</span><span>4. Documents complete?</span></div>
        ${st.length ? `<table><thead><tr><th>Segment</th><th>BMS / lab test</th><th>Storage</th><th>Routing</th><th>Next step</th><th></th></tr></thead><tbody>
        ${st.map((x) => {
          const r = x.route;
          const missingDoc = r.outcome === "ask" ? (r.next_step.includes("passport") ? "passport" : r.next_step.includes("BMS") ? "bms_history" : null) : null;
          return `<tr>
            <td class="mono">${x.segment_id}${x.location === "testing" ? "<br>" + badge("testing") : ""}</td>
            <td>${pct(r.planning_soh)}<div class="small muted">${esc(r.steps[1] || "")}</div></td>
            <td>${badge(x.ok ? "ok" : "watch", x.ok ? "OK" : "Action")} <span class="small muted">${pct(x.soc)} · ${x.temp_c} °C</span><div class="small">${x.actions.map(esc).join("<br>")}</div></td>
            <td>${badge(r.outcome)}</td>
            <td class="small">${esc(r.next_step)}</td>
            <td style="white-space:nowrap">
              ${r.outcome === "test" ? `<button class="btn sm" data-test="${x.segment_id}">Run lab test</button>` : ""}
              ${missingDoc ? `<button class="btn sm" data-doc="${x.segment_id}:${missingDoc}">Record received</button>` : ""}
              ${["pool", "second_life", "recycling"].includes(r.outcome) ? `<button class="btn primary sm" data-apply="${x.segment_id}">Send</button>` : ""}
            </td></tr>`;
        }).join("")}</tbody></table>` : `<div class="empty">Nothing waiting. Swap a segment to see it here.</div>`}
      </div>`;
  };

  views.feed = async () => {
    const [fleet, ev, seg] = await Promise.all([B.fleet(), B.events(), B.segment(S.feedSeg).catch(() => null)]);
    const hist = seg ? seg.history.slice(-48) : [];
    const spark = (key, color, lo, hi) => {
      if (hist.length < 2) return `<div class="empty small">Run the feed to collect readings.</div>`;
      const W = 300, H = 60, pts = hist.map((h, i) => `${(i / (hist.length - 1)) * W},${H - ((h[key] - lo) / (hi - lo)) * H}`).join(" ");
      return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:60px"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2"></polyline></svg>`;
    };
    const last = hist[hist.length - 1];
    $("#main").innerHTML = `
      <h1>Data feed</h1>
      <p class="lead">Each bus's data gateway sends one reading per segment: voltage, cell spread, current, temperature, charge, health, resistance and cycles. Readings are checked before they are used; anything out of range or from an unknown segment is rejected, not guessed.</p>
      <div class="kpis">
        <div class="kpi"><div class="v">${S.lastBatch ? S.lastBatch.accepted.toLocaleString() : "—"}</div><div class="l">Readings accepted (last run)</div></div>
        <div class="kpi bad"><div class="v">${S.lastBatch ? S.lastBatch.rejected : "—"}</div><div class="l">Rejected</div></div>
        <div class="kpi watch"><div class="v">${fleet.alarms.length}</div><div class="l">Segments with live alarms</div></div>
      </div>
      <div class="row">
        <div class="grow panel">
          <h2 style="margin-top:0">Segment readings</h2>
          <div class="field"><select id="feedseg">${fleet.buses.flatMap((b) => b.segments.map((s) => s.segment_id)).map((id) => `<option ${id === S.feedSeg ? "selected" : ""}>${id}</option>`).join("")}</select></div>
          ${last ? `<table><tbody>
            <tr><td>Voltage</td><td class="num mono">${last.pack_voltage_v} V</td><td>Cells</td><td class="num mono">${last.cell_v_min}–${last.cell_v_max} V</td></tr>
            <tr><td>Current</td><td class="num mono">${last.current_a} A</td><td>Temperature</td><td class="num mono">${last.temp_c} °C</td></tr>
            <tr><td>Charge</td><td class="num mono">${pct(last.soc)}</td><td>Health (reading)</td><td class="num mono">${pct(last.soh)}</td></tr>
            <tr><td>Resistance</td><td class="num mono">${last.resistance_mohm} mΩ</td><td>Cycles</td><td class="num mono">${last.cycles}</td></tr></tbody></table>` : ""}
          <div class="small muted" style="margin-top:10px">Charge over the last ${hist.length} hours</div>${spark("soc", "#1f8a5b", 0, 1)}
          <div class="small muted">Temperature</div>${spark("temp_c", "#d2483a", 10, 60)}
        </div>
        <div class="grow panel">
          <h2 style="margin-top:0">Try a bad reading</h2>
          <p class="small muted">Send one reading straight to the ingest endpoint and see how the pipeline handles it.</p>
          <button class="btn" data-fault="hot">Overheating segment</button>
          <button class="btn" data-fault="invalid">Impossible value</button>
          <button class="btn" data-fault="unknown">Unknown segment</button>
          ${S.faultLog.map((f) => `<div class="msg ${f.ok ? "info" : "err"} small">${esc(f.text)}</div>`).join("")}
        </div>
      </div>
      <div class="panel log" style="margin-top:16px">
        <h2 style="margin-top:0">Event log (audit trail)</h2>
        <table><tbody>${ev.slice(0, 60).map((e) => `<tr><td>${badge(e.kind === "alarm" || e.kind === "isolate_blocked" ? "replace" : e.kind === "swap" || e.kind === "isolate" ? "ask" : "keep", e.kind)}</td><td class="mono">${esc(e.segment_id || "")}</td><td>${esc(e.message)}</td><td class="small muted">${esc(e.actor)}</td></tr>`).join("")}</tbody></table>
      </div>`;
  };

  views.renew = async () => {
    const r = await B.renew();
    const s = r.summary;
    $("#main").innerHTML = `
      <h1>RENEW challenge test</h1>
      <p class="lead">The routing rules run on the six fictional used-battery records from the RENEW brief, next to a baseline that trusts the reported energy only. Projects: a tool library needing 2 kWh and a greenhouse needing 4 kWh.</p>
      <div class="kpis">
        <div class="kpi bad"><div class="v">${s.matched_on_weak_evidence.baseline}</div><div class="l">Baseline: matched on missing or conflicting evidence</div></div>
        <div class="kpi good"><div class="v">${s.matched_on_weak_evidence.ecoswap}</div><div class="l">EcoSwap: matched on missing or conflicting evidence</div></div>
        <div class="kpi watch"><div class="v">${s.lab_tests_needed} of ${s.records}</div><div class="l">Records needing a lab test</div></div>
      </div>
      <div class="panel"><table><thead><tr><th>Record</th><th class="num">Reported</th><th>Intake note</th><th>Baseline</th><th>EcoSwap</th><th>Reason</th></tr></thead><tbody>
        ${r.rows.map((x) => `<tr${x.id === "R-04" ? ' style="background:#fffaf0"' : ""}><td class="mono">${x.id}</td><td class="num">${x.reported_kwh ?? "—"} kWh</td><td class="small">${esc(x.note)}</td><td>${badge(x.baseline === "Match" ? "match" : "review", x.baseline)}</td><td>${badge({ Match: "match", Test: "test", Ask: "ask", "No match": "nomatch" }[x.ecoswap], x.ecoswap)}</td><td class="small muted">${esc(x.ecoswap_reason)}</td></tr>`).join("")}
      </tbody></table>
      <div class="msg info" style="margin-top:12px">${esc(r.example)}</div></div>`;
  };

  views.settings = async () => {
    const c = await B.getConfig();
    const fields = [
      ["pack_price_eur", "Price of one new 5-segment pack (€)", "Replace with a real quote"],
      ["daily_route_kwh", "Energy a bus needs per day (kWh)"],
      ["segment_kwh", "Energy per segment when new (kWh)"],
      ["deficit_cost_per_kwh_eur", "Cost of covering missing range (€/kWh)", "Spare bus or mid-day top-up"],
      ["swap_labour_eur", "Technician time per swap (€)"],
      ["matched_segment_discount", "Used segment price factor", "0.6 = 60% of new price × health"],
      ["horizon_months", "Keep-vs-replace horizon (months)"],
      ["bus_min_soh", "Minimum health for a bus (0–1)"],
      ["second_life_min_soh", "Minimum health for second life (0–1)"],
      ["figure_conflict_tolerance", "Allowed gap between BMS and lab test (0–1)"],
    ];
    $("#main").innerHTML = `
      <h1>Assumptions</h1>
      <p class="lead">These are demo numbers, not measured data. Change them and every decision, cost and saving updates. Saving per swap right now: <b>${eur((await B.fleet()).saving.saving_eur)}</b>.</p>
      <div class="panel" style="max-width:640px">
        ${fields.map(([k, l, h]) => `<div class="field"><label>${l}${h ? ` <span class="muted">· ${h}</span>` : ""}</label><input type="number" step="any" data-cfg="${k}" value="${c[k]}"></div>`).join("")}
        <button class="btn primary" id="savecfg">Apply</button>
      </div>`;
  };

  // ---------- render + events ----------
  async function render() {
    document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === S.view));
    await run(views[S.view]);
    await run(async () => {
      const f = await B.fleet();
      $("#clock").textContent = new Date(f.sim_time * 1000).toISOString().slice(0, 16).replace("T", " ") + " (sim)";
    });
  }

  async function startSwap(id) {
    const bus = id.split("-S")[0];
    const seg = (await B.bus(bus)).segments.find((s) => s.segment_id === id);
    const match = await B.match(id);
    S.swap = { segment_id: id, bus_id: bus, match, isolation: null, done: false, mds: false, ppe: false,
      form: { parked: true, in_neutral: true, parking_brake: true, charger_connected: true, certified: false, on_site: false, local_network: false, technician: "", fault: false } };
    if (seg && seg.isolated) S.swap.isolation = { isolated: true, message: "Segment already isolated; bus locked out.", checks: [] };
    S.view = "swap";
    render();
  }

  document.addEventListener("click", (e) => run(async () => {
    const t = e.target.closest("button, [data-view-go]");
    if (!t) return;
    if (t.dataset.view) { S.view = t.dataset.view; return render(); }
    if (t.dataset.viewGo) { S.view = t.dataset.viewGo; return render(); }
    if (t.dataset.filter) { S.filter = t.dataset.filter; return render(); }
    if (t.dataset.bus) { S.bus = t.dataset.bus; return render(); }
    if (t.dataset.startswap) return startSwap(t.dataset.startswap);
    if (t.dataset.tick) { S.lastBatch = await B.tick(Number(t.dataset.tick)); toast(`${S.lastBatch.accepted.toLocaleString()} readings processed`); return render(); }
    if (t.id === "reset") { await B.reset(); S.swap = null; S.bus = null; S.lastBatch = null; S.faultLog = []; toast("Fleet reloaded"); return render(); }
    if (t.id === "stream") {
      if (S.streamTimer) { clearInterval(S.streamTimer); S.streamTimer = null; t.classList.remove("on"); t.textContent = "▶ Live feed"; }
      else {
        t.classList.add("on"); t.textContent = "■ Stop feed";
        S.streamTimer = setInterval(() => run(async () => { S.lastBatch = await B.tick(1); if (["fleet", "feed"].includes(S.view)) render(); }), 1500);
      }
      return;
    }
    if (t.id === "isolate") {
      const f = S.swap.form;
      S.swap.isolation = await B.isolate(S.swap.segment_id, { parked: f.parked, in_neutral: f.in_neutral, parking_brake: f.parking_brake,
        charger_connected: f.charger_connected, pack_current_a: 0, technician: f.technician, certified: f.certified, on_site: f.on_site,
        local_network: f.local_network, contactors_confirmed: !f.fault });
      return render();
    }
    if (t.id === "doswap") {
      S.swap.result = await B.swap(S.swap.segment_id, S.swap.match.match, S.swap.form.technician || "Technician");
      S.swap.done = true; toast("Swap complete; lockout released");
      return render();
    }
    if (t.id === "swapdone") { S.swap = null; return render(); }
    if (t.dataset.test) { const r = await B.labTest(t.dataset.test); toast(`Lab test: ${pct(r.segment.soh_test)} → ${r.route.next_step}`); return render(); }
    if (t.dataset.doc) { const [id, doc] = t.dataset.doc.split(":"); await B.addDocument(id, doc); toast("Record added"); return render(); }
    if (t.dataset.apply) { const r = await B.applyRoute(t.dataset.apply); toast(`${t.dataset.apply} → ${OUTCOME[r.location] || r.location}`); return render(); }
    if (t.dataset.fault) {
      const base = { segment_id: S.feedSeg, bus_id: S.feedSeg.split("-S")[0], ts: Date.now() / 1000, pack_voltage_v: 150, cell_v_min: 3.70,
        cell_v_max: 3.74, current_a: 120, temp_c: 30, soc: 0.6, soh: 0.8, resistance_mohm: 1.8, cycles: 1000 };
      const r = { hot: { temp_c: 63 }, invalid: { soc: 1.7 }, unknown: { segment_id: "BUS-999-S9" } }[t.dataset.fault];
      const res = await B.telemetry([Object.assign(base, r)]);
      const text = res.rejected.length ? `Rejected ${res.rejected[0].segment_id}: ${res.rejected[0].problems.join(", ")}`
        : res.alarms.length ? `Accepted with alarm on ${res.alarms[0].segment_id}: ${res.alarms[0].alarm}. Its decision is now "replace" (inspect before next shift).`
        : "Accepted.";
      S.faultLog.unshift({ ok: !res.rejected.length && !res.alarms.length, text }); S.faultLog = S.faultLog.slice(0, 4);
      return render();
    }
    if (t.id === "savecfg") {
      const v = {}; document.querySelectorAll("[data-cfg]").forEach((i) => { v[i.dataset.cfg] = Number(i.value); });
      await B.putConfig(v); toast("Assumptions updated"); return render();
    }
  }));

  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.form && S.swap) { S.swap.form[t.dataset.form] = t.type === "checkbox" ? t.checked : t.value; }
    if (t.id === "mds" || t.id === "ppe") { S.swap[t.id] = t.checked; render(); }
    if (t.id === "feedseg") { S.feedSeg = t.value; render(); }
  });
  document.addEventListener("input", (e) => {
    if (e.target.dataset.form === "technician" && S.swap) S.swap.form.technician = e.target.value;
  });

  (async () => {
    B = await pickBackend();
    const m = $("#mode");
    m.textContent = B.mode === "live" ? "Live API" : "Browser demo";
    m.classList.toggle("live", B.mode === "live");
    m.title = B.mode === "live" ? "Connected to the EcoSwap Python server" : "No server found: running the same logic in your browser";
    await B.tick(24);
    S.lastBatch = null;
    render();
  })();
})();
