/* EcoSwap dashboard. Talks to the Python API when it is running; otherwise runs the same
 * logic in the browser (engine.js), so the page also works from GitHub Pages or a shared link. */
{
  "use strict";

  // ---------- backend ----------
  const ApiBackend = () => {
    const call = async (method, path, body) => {
      const r = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof data.detail === "string" ? data.detail : r.statusText);
      return data;
    };
    return {
      mode: "live",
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
      applyRoute: (id) => call("POST", "/api/route/" + id + "/apply"),
      labTest: (id) => call("POST", "/api/test/" + id),
      addDocument: (id, doc) => call("POST", "/api/documents/" + id, { document: doc }),
      renew: () => call("GET", "/api/renew"),
      events: () => call("GET", "/api/events"),
    };
  };

  const pickBackend = async () => {
    if (location.protocol.startsWith("http")) {
      try {
        const ctrl = new AbortController();
        setTimeout(() => ctrl.abort(), 1500);
        const r = await fetch("/api/health", { signal: ctrl.signal });
        if (r.ok && (await r.json()).ok) return ApiBackend();
      } catch (e) { /* no server: use the browser engine */ }
    }
    return new window.EcoSwapEngine.LocalBackend();
  };

  // ---------- helpers ----------
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pct = (x) => (x === null || x === undefined ? "—" : Math.round(x * 100) + "%");
  const eur = (x) => "€" + Math.round(x).toLocaleString("en-US");
  const band = (s) => (s >= 0.84 ? "good" : s >= 0.72 ? "watch" : "bad");
  const col = (s) => `var(--${band(s)})`;
  const hbar = (s) => `<div class="hbar"><div class="m"><i style="width:${Math.round((s || 0) * 100)}%;background:${col(s)}"></i></div><span>${pct(s)}</span></div>`;
  const B_ = (cls, text) => `<span class="badge b-${cls}">${esc(text)}</span>`;
  const OUT = {
    pool: ["good", "Another bus"], second_life: ["teal", "Second life"], recycling: ["bad", "Recycling"],
    test: ["watch", "Needs a test"], ask: ["lock", "Ask for record"], testing: ["watch", "At testing centre"],
  };
  const outBadge = (k) => B_(...(OUT[k] || ["", k]));
  const STATUS = { ok: ["good", "Healthy"], watch: ["watch", "Watch"], swap: ["bad", "Needs a swap"], locked: ["lock", "Locked out"] };
  const head = (step, title, lead) => `<header class="ph"><div><div class="eyebrow">${step}</div><h1>${title}</h1>${lead ? `<p class="lead">${lead}</p>` : ""}</div></header>`;
  const toast = (text) => { const t = $("#toast"); t.textContent = text; t.classList.add("show"); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 3400); };

  // ---------- state ----------
  let B;
  const S = { view: "fleet", filter: "all", q: "", bus: null, swap: null, timer: null, last: null, feedSeg: "BUS-026-S3", faults: [] };
  // True while the person is using a dropdown or text box on the page: the live feed then
  // skips its redraw, so an open dropdown or half-typed search isn't replaced under them.
  const userBusy = () => {
    const a = document.activeElement;
    return !!(a && a.closest && a.closest("#main") && /^(SELECT|INPUT|TEXTAREA)$/.test(a.tagName));
  };
  const run = async (fn) => { try { await fn(); } catch (e) { toast(e.message); console.error(e); } };
  const views = {};

  // ---------- 1. monitor ----------
  views.fleet = async () => {
    const f = await B.fleet();
    const all = f.buses.flatMap((b) => b.segments);
    const flagged = all.filter((s) => s.decision.action === "replace").length;
    const bands = { good: 0, watch: 0, bad: 0 };
    all.forEach((s) => bands[band(s.soh)]++);
    const q = S.q.trim().toUpperCase();
    const buses = f.buses.filter((b) => (S.filter === "all" || b.status === S.filter) && (!q || b.bus_id.includes(q)));
    if (!S.bus && f.buses.length) S.bus = (f.buses.find((b) => b.status === "swap") || f.buses[0]).bus_id;
    const sel = f.buses.find((b) => b.bus_id === S.bus);
    const filters = [["all", "All", f.buses.length], ["swap", "Needs a swap", f.counts.swap], ["watch", "Watch", f.counts.watch], ["ok", "Healthy", f.counts.ok], ["locked", "Locked out", f.counts.locked]];
    $("#main").innerHTML = `
      ${head("<b>Step 1</b> · Monitor", `<em>${flagged}</em> of ${all.length} segments should be swapped today`,
        `${f.buses.length} buses, five segments each. The weakest segment limits the whole pack, so EcoSwap watches every segment and replaces only the one that is holding the bus back.`)}
      <div class="stats">
        <div class="stat hero"><div class="v">${eur(f.saving.saving_eur)}</div><div class="l">Saved per swap vs buying a whole pack</div></div>
        <div class="stat"><div class="v"><span class="dotv c-ok"></span>${f.counts.ok}</div><div class="l">Buses healthy</div></div>
        <div class="stat"><div class="v"><span class="dotv c-watch"></span>${f.counts.watch}</div><div class="l">Buses to watch</div></div>
        <div class="stat"><div class="v"><span class="dotv c-swap"></span>${f.counts.swap}</div><div class="l">Buses needing a swap</div></div>
        <div class="stat"><div class="v"><span class="dotv c-locked"></span>${f.counts.locked}</div><div class="l">Locked out for a swap</div></div>
      </div>
      <div class="card" style="margin-bottom:18px">
        <h2>Fleet segment health</h2>
        <div class="strip">${["good", "watch", "bad"].map((k) => `<i style="width:${(bands[k] / all.length) * 100}%;background:var(--${k})"></i>`).join("")}</div>
        <div class="legend"><span style="--c:var(--good)">${bands.good} healthy (84%+)</span><span style="--c:var(--watch)">${bands.watch} ageing (72–84%)</span><span style="--c:var(--bad)">${bands.bad} weak (under 72%)</span></div>
      </div>
      <div class="cols">
        <section class="card">
          <div class="toolbar">
            <div class="seg" role="group" aria-label="Filter buses">${filters.map(([k, l, n]) => `<button class="${S.filter === k ? "active" : ""}" data-filter="${k}">${l}<span class="c">${n}</span></button>`).join("")}</div>
            <input class="search" id="search" placeholder="Find a bus, e.g. 026" value="${esc(S.q)}" aria-label="Find a bus">
          </div>
          <div class="grid">${buses.map((b) => `
            <button class="bus ${S.bus === b.bus_id ? "sel" : ""}" data-bus="${b.bus_id}" aria-label="${b.bus_id}, ${STATUS[b.status][1]}, weakest segment ${pct(b.min_soh)}">
              <div class="top"><span>${b.bus_id.replace("BUS-", "Bus ")}</span><span class="st c-${b.status}"></span></div>
              <div class="batt">${b.segments.map((s) => `<i style="height:${Math.max(14, Math.round(((s.soh - 0.4) / 0.6) * 100))}%;background:${s.isolated ? "var(--lock)" : col(s.soh)}"></i>`).join("")}</div>
              <div class="min">min ${pct(b.min_soh)}</div>
            </button>`).join("") || `<div class="empty">No buses match.</div>`}
          </div>
        </section>
        <aside class="card drawer" data-bus="${sel ? sel.bus_id : ""}" aria-label="Selected bus">${sel ? busDetail(sel) : `<div class="empty">Select a bus.</div>`}</aside>
      </div>`;
  };

  const busDetail = (b) => {
    const maxCost = Math.max(...b.segments.map((s) => Math.max(s.decision.keep_cost_eur, s.decision.replace_cost_eur)), 1);
    const need = b.route_kwh, cap = 350 * 0.85;
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><h2>${b.bus_id}</h2>${B_(...STATUS[b.status])}</div>
      <div class="bigbatt">${b.segments.map((s) => `<button class="${s.decision.action === "replace" ? "flag" : ""} ${s.isolated ? "iso" : ""}" data-jump="${s.segment_id}" title="Slot ${s.position}: ${pct(s.soh)}">
          <span class="fill" style="height:${Math.round(s.soh * 100)}%;background:${s.isolated ? "var(--lock)" : col(s.soh)}"></span><span class="lbl">${pct(s.soh)}</span></button>`).join("")}</div>
      <div class="energy"><span>Usable today <b class="num">${b.usable_kwh} kWh</b></span><span class="muted">needs ${need} kWh</span></div>
      <div class="ebar"><i style="width:${Math.min(100, (b.usable_kwh / cap) * 100)}%;background:${b.usable_kwh >= need ? "var(--good)" : "var(--bad)"}"></i><b style="left:${(need / cap) * 100}%"></b></div>
      ${b.segments.map((s) => {
        const d = s.decision, flag = d.action === "replace";
        return `<div class="segrow ${flag ? "flag" : ""}" id="seg-${s.segment_id}">
          <div class="hd"><span class="mono">Slot ${s.position} · ${s.segment_id}</span>${s.isolated ? B_("lock", "Isolated") : flag ? B_("bad", "Replace") : B_("good", "Keep")}</div>
          <div class="kv"><div>Health<b>${pct(s.soh)}</b></div><div>Charge<b>${pct(s.soc)}</b></div><div>Temp<b>${Math.round(s.temp_c)}°C</b></div><div>Resist.<b>${s.resistance_mohm.toFixed(2)}</b></div></div>
          ${flag || s.isolated ? `
          <div class="vs"><span class="muted">Keep 12 mo</span><div class="bar"><i style="width:${(d.keep_cost_eur / maxCost) * 100}%;background:var(--bad)"></i></div><span class="amt">${eur(d.keep_cost_eur)}</span></div>
          <div class="vs"><span class="muted">Replace</span><div class="bar"><i style="width:${(d.replace_cost_eur / maxCost) * 100}%;background:var(--good)"></i></div><span class="amt">${eur(d.replace_cost_eur)}</span></div>
          ${s.alarms.length ? `<div class="note err"><span>${s.alarms.map(esc).join("<br>")}</span></div>` : ""}
          <div class="btnrow"><button class="btn go sm" data-startswap="${s.segment_id}">${s.isolated ? "Continue swap" : "Start swap"} →</button></div>` :
          `<div class="why">${esc(d.reasons[0])}</div>`}
        </div>`;
      }).join("")}`;
  };

  // ---------- 2. decide ----------
  views.decide = async () => {
    const [dec, fc, cfg] = await Promise.all([B.decisions(), B.forecast(), B.getConfig()]);
    const total = dec.reduce((a, d) => a + Math.max(0, d.margin_eur), 0);
    const max = Math.max(...fc.segments_to_order, 1);
    const next3 = fc.segments_to_order.slice(1, 4).reduce((a, b) => a + b, 0);
    $("#main").innerHTML = `
      ${head("<b>Step 2</b> · Decide", `Swapping these ${dec.length} segments saves <em>${eur(total)}</em> over ${cfg.horizon_months} months`,
        "A segment is flagged when keeping it costs more than a health-matched replacement. Keeping it costs lost range, because the weakest segment caps the pack, plus energy wasted as heat.")}
      <section class="card">
        <h2>Swap queue</h2><p class="sub">Sorted by health, weakest first</p>
        ${dec.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Segment</th><th>Health</th><th class="r">Keep, ${cfg.horizon_months} mo</th><th class="r">Replace</th><th class="r">Saved</th><th></th></tr></thead><tbody>
          ${dec.map((d) => `<tr><td class="mono">${d.segment_id}</td><td>${hbar(d.soh)}</td><td class="r num">${eur(d.keep_cost_eur)}</td><td class="r num">${eur(d.replace_cost_eur)}</td><td class="r num"><b>${eur(Math.max(0, d.margin_eur))}</b></td><td class="r"><button class="btn go sm" data-startswap="${d.segment_id}">Swap</button></td></tr>`).join("")}
        </tbody></table></div>` : `<div class="empty">Nothing to replace right now.</div>`}
      </section>
      <section class="card" style="margin-top:18px">
        <h2>Order ahead: ${next3} more segments in the next three months</h2><p class="sub">${esc(fc.note)}</p>
        <div class="fc">${fc.segments_to_order.map((v, i) => `<div><b>${v || ""}</b><i class="${i === 0 ? "now" : ""}" style="height:${(v / max) * 140}px"></i><small>${i === 0 ? "Now" : "+" + i}</small></div>`).join("")}</div>
        <p class="sample">Months from today. Bars show segments expected to cross the keep-or-replace threshold.</p>
      </section>`;
  };

  // ---------- 3. swap ----------
  views.swap = async () => {
    if (!S.swap) {
      const dec = await B.decisions();
      $("#main").innerHTML = `${head("<b>Step 3</b> · Swap", "Pick a segment to swap", "The depot process: match a replacement, isolate the segment from the app after safety checks, pull the manual disconnect, swap, and let the overnight charge balance the pack.")}
        <section class="card">${dec.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Segment</th><th>Health</th><th>Saved by swapping</th><th></th></tr></thead><tbody>${dec.map((d) => `<tr><td class="mono">${d.segment_id}</td><td>${hbar(d.soh)}</td><td class="num">${eur(Math.max(0, d.margin_eur))}</td><td class="r"><button class="btn go sm" data-startswap="${d.segment_id}">Start →</button></td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No segments flagged.</div>`}</section>`;
      return;
    }
    const sw = S.swap;
    const bus = await B.bus(sw.bus_id);
    const seg = bus.segments.find((s) => s.segment_id === sw.segment_id);
    const stage = sw.done ? 4 : seg && seg.isolated ? 3 : 2;
    const steps = ["Match", "Isolate", "Disconnect & swap", "Back in service"];
    const m = sw.match, f = sw.form;
    let body = "";
    if (stage === 2) {
      const sws = (items, warn) => items.map(([k, l]) => `<label class="sw ${warn && k === "charger_connected" ? "warn" : ""}">${l}<input type="checkbox" data-form="${k}" ${f[k] ? "checked" : ""}></label>`).join("");
      body = `<div class="cols2">
        <section class="card">
          <h2>Health-matched replacement</h2><p class="sub">From the pool of tested used segments</p>
          ${m.match ? `<div class="matchviz">
              <div class="mchip out"><small>Out · ${esc(sw.segment_id)}</small><b>${pct(seg ? seg.soh : null)}</b></div><span class="arrow">→</span>
              <div class="mchip in"><small>In · ${esc(m.match)}</small><b>${pct(m.match_soh)}</b></div>
            </div>
            <p class="small">The four segments staying in ${esc(sw.bus_id)} average <b>${pct(m.target_soh)}</b>. ${esc(m.note)}${m.is_new ? " This bus is nearly new, so it gets a brand-new segment." : ""}</p>
            <div class="note info"><span>Before the bus returns, the replacement is brought to the same charge level as the pack, so no current rushes between segments when it is connected.</span></div>` :
            `<div class="note err"><span>${esc(m.note)}</span></div>`}
        </section>
        <section class="card">
          <h2>Isolate ${esc(sw.segment_id)}</h2><p class="sub">The app opens this segment's contactors only when every check passes. Try it with the charger still plugged in.</p>
          <div class="grouplbl">Bus</div>
          <div class="switches">${sws([["parked", "Parked"], ["in_neutral", "In neutral"], ["parking_brake", "Parking brake on"], ["charger_connected", "Charger plugged in"]], true)}</div>
          <div class="grouplbl">Technician</div>
          <div class="switches">${sws([["certified", "High-voltage certified"], ["on_site", "On site"], ["local_network", "Depot local network"]])}<label class="sw">Stuck contactor (test)<input type="checkbox" data-form="fault" ${f.fault ? "checked" : ""}></label></div>
          <div class="field"><label for="tech">Technician name</label><input id="tech" data-form="technician" value="${esc(f.technician)}" placeholder="e.g. Alex Lind"></div>
          <button class="btn go" id="isolate" ${m.match ? "" : "disabled"}>Isolate segment</button>
          ${sw.iso ? `<ul class="checks">${sw.iso.checks.map((c, i) => `<li style="--i:${i}" class="${c.passed ? "" : "fail"}">${esc(c.check)}</li>`).join("")}</ul>
            <div class="note ${sw.iso.isolated ? "ok" : "err"}"><span>${esc(sw.iso.message)}</span></div>` : ""}
        </section></div>`;
    } else if (stage === 3) {
      body = `<section class="card" style="max-width:760px">
        <h2>Manual disconnect and swap</h2><p class="sub">${esc(sw.bus_id)} is locked out: it cannot be driven or charged until this job is closed.</p>
        <div class="note ok"><span>Contactors open and confirmed, output below 1 V.</span></div>
        <div class="switches" style="grid-template-columns:1fr">
          <label class="sw">Manual service disconnect pulled (blocks below 60 V)<input type="checkbox" id="mds" ${sw.mds ? "checked" : ""}></label>
          <label class="sw">Insulated gloves on, absence of voltage checked with a meter<input type="checkbox" id="ppe" ${sw.ppe ? "checked" : ""}></label>
        </div>
        <div class="matchviz"><div class="mchip out"><small>Remove from slot ${seg.position}</small><b class="mono">${esc(sw.segment_id)}</b></div><span class="arrow">→</span><div class="mchip in"><small>Install</small><b class="mono">${esc(m.match)}</b></div></div>
        <button class="btn lime" id="doswap" ${sw.mds && sw.ppe ? "" : "disabled"}>Close job and release lockout</button>
      </section>`;
    } else {
      const r = sw.result;
      body = `<section class="card success" style="max-width:760px;margin:0 auto">
        <div class="ring">✓</div>
        <h2 style="font-size:24px">${esc(sw.bus_id)} is back in service tomorrow</h2>
        <p class="lead" style="margin:8px auto 0">${esc(m.match)} is in. Usable energy is now <b>${r.bus.usable_kwh} kWh</b> against ${r.bus.route_kwh} kWh needed${r.bus.usable_kwh >= r.bus.route_kwh ? "." : `: still ${Math.ceil(r.bus.route_kwh - r.bus.usable_kwh)} kWh short, so plan a mid-day top-up until its next weakest segment is swapped.`} ${esc(r.next)}</p>
        <p class="small muted"><span class="mono">${esc(sw.segment_id)}</span> was brought to ${pct(r.removed.soc)} at the discharge station and moved to monitored storage.</p>
        <div class="btnrow" style="justify-content:center"><button class="btn lime" data-go="storage">Route the removed segment →</button><button class="btn" id="swapdone">Next swap</button></div>
      </section>`;
    }
    $("#main").innerHTML = `${head(`<b>Step 3</b> · Swap · ${esc(sw.bus_id)}`, `Swap <em>${esc(sw.segment_id)}</em> overnight`, "")}
      <div class="stepper">${steps.map((s, i) => `<div class="${i + 1 < stage ? "done" : i + 1 === stage ? "cur" : ""}"><i>${i + 1 < stage ? "✓" : i + 1}</i>${s}</div>`).join("")}</div>${body}`;
  };

  // ---------- 4. store & route ----------
  const qDots = (r) => {
    const s = r.steps.join(" | ");
    let st;
    if (s.includes("No health figure")) st = ["stop", "skip", "skip", "skip"];
    else if (s.includes("Figures disagree")) st = ["", "stop", "skip", "skip"];
    else if (r.outcome === "recycling") st = ["", "", "end", "skip"];
    else if (r.outcome === "test" || r.outcome === "ask") st = ["", "", "", "stop"];
    else st = ["", "", "", ""];
    return `<div class="qs" aria-label="Routing questions">${st.map((c, i) => `<i class="${c}">${i + 1}</i>`).join("")}</div>`;
  };

  views.storage = async () => {
    const [st, fleet] = await Promise.all([B.storage(), B.fleet()]);
    const L = fleet.locations;
    const waiting = st.length;
    $("#main").innerHTML = `
      ${head("<b>Step 4</b> · Store &amp; route", `${waiting} removed segment${waiting === 1 ? "" : "s"} waiting for their next life`,
        "Removed segments are kept at 30–50% charge, above freezing, disconnected and still monitored. The SecondCharge rules ask four questions in order and only send a segment on when its evidence is complete.")}
      <div class="lanes">
        <div class="lane"><div class="v">${(L.storage || 0)}</div><div class="l">In monitored storage</div></div>
        <div class="lane t-test"><div class="v">${L.testing || 0}</div><div class="l">At the testing centre</div></div>
        <div class="lane t-pool"><div class="v">${L.pool || 0}</div><div class="l">Segment pool (next bus)</div></div>
        <div class="lane t-sl"><div class="v">${L.second_life || 0}</div><div class="l">Second-life battery banks</div></div>
        <div class="lane t-rec"><div class="v">${L.recycling || 0}</div><div class="l">Recycling</div></div>
      </div>
      <section class="card">
        <div class="qhead"><span><b>1</b>Health figure on file?</span><span><b>2</b>Figures agree?</span><span><b>3</b>Fits a destination?</span><span><b>4</b>Records complete?</span></div>
        ${st.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Segment</th><th>Health</th><th>Storage</th><th>Questions</th><th>Outcome</th><th>Next step</th><th></th></tr></thead><tbody>
        ${st.map((x) => {
          const r = x.route;
          const doc = r.outcome === "ask" ? (r.next_step.includes("passport") ? "passport" : r.next_step.includes("BMS") ? "bms_history" : null) : null;
          return `<tr>
            <td class="mono">${x.segment_id}</td>
            <td>${r.planning_soh === null ? "—" : hbar(r.planning_soh)}</td>
            <td>${x.ok ? B_("good", "OK") : B_("watch", "Action")}<div class="small muted" style="margin-top:4px">${pct(x.soc)} · ${x.temp_c}°C</div>${x.ok ? "" : `<div class="small">${x.actions.map(esc).join("<br>")}</div>`}</td>
            <td>${qDots(r)}</td>
            <td>${outBadge(r.outcome)}</td>
            <td class="small">${esc(r.next_step)}</td>
            <td class="r" style="white-space:nowrap">
              ${r.outcome === "test" ? `<button class="btn sm" data-test="${x.segment_id}">Run lab test</button>` : ""}
              ${doc ? `<button class="btn sm" data-doc="${x.segment_id}:${doc}">Record received</button>` : ""}
              ${["pool", "second_life", "recycling"].includes(r.outcome) ? `<button class="btn go sm" data-apply="${x.segment_id}">Send</button>` : ""}
            </td></tr>`;
        }).join("")}</tbody></table></div>` : `<div class="empty">Nothing waiting. Swap a segment to see it here.</div>`}
      </section>`;
  };

  // ---------- data feed ----------
  views.feed = async () => {
    const [fleet, ev, seg] = await Promise.all([B.fleet(), B.events(), B.segment(S.feedSeg).catch(() => null)]);
    const hist = seg ? seg.history.slice(-48) : [];
    const spark = (key, color, lo, hi) => {
      if (hist.length < 2) return `<div class="empty small">Run the feed to collect readings.</div>`;
      const W = 400, H = 70, pts = hist.map((h, i) => `${((i / (hist.length - 1)) * W).toFixed(1)},${(H - 4 - ((h[key] - lo) / (hi - lo)) * (H - 8)).toFixed(1)}`);
      return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="0,${H} ${pts.join(" ")} ${W},${H}" fill="${color}" opacity=".12"></polyline><polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"></polyline></svg>`;
    };
    const l = hist[hist.length - 1];
    const ids = fleet.buses.flatMap((b) => b.segments.map((s) => s.segment_id));
    $("#main").innerHTML = `
      ${head("Evidence · Data feed", `${S.last ? S.last.accepted.toLocaleString() + " readings processed" : "Every segment reports every hour"}`,
        "Each bus's data gateway sends one reading per segment. Readings are checked before they are used: anything out of range or from an unknown segment is rejected, not guessed.")}
      <div class="stats">
        <div class="stat"><div class="v">${S.last ? S.last.accepted.toLocaleString() : "—"}</div><div class="l">Accepted in the last run</div></div>
        <div class="stat"><div class="v">${S.last ? S.last.rejected : "—"}</div><div class="l">Rejected</div></div>
        <div class="stat"><div class="v">${fleet.alarms.length}</div><div class="l">Segments with live alarms</div></div>
      </div>
      <div class="cols2">
        <section class="card">
          <div class="field"><label for="feedseg">Segment</label><select id="feedseg">${ids.map((id) => `<option ${id === S.feedSeg ? "selected" : ""}>${id}</option>`).join("")}</select></div>
          ${l ? `<div class="readout">
            <div>Voltage<b>${l.pack_voltage_v} V</b></div><div>Cells<b>${l.cell_v_min}–${l.cell_v_max}</b></div><div>Current<b>${l.current_a} A</b></div><div>Temp<b>${l.temp_c}°C</b></div>
            <div>Charge<b>${pct(l.soc)}</b></div><div>Health<b>${pct(l.soh)}</b></div><div>Resistance<b>${l.resistance_mohm} mΩ</b></div><div>Cycles<b>${l.cycles}</b></div></div>` : ""}
          <div class="small muted">Charge, last ${hist.length} h</div>${spark("soc", "var(--good)", 0, 1)}
          <div class="small muted" style="margin-top:8px">Temperature</div>${spark("temp_c", "var(--bad)", 10, 65)}
        </section>
        <section class="card">
          <h2>Send a bad reading</h2><p class="sub">Post one reading straight to the ingest endpoint for ${esc(S.feedSeg)}.</p>
          <div class="btnrow" style="margin-top:0"><button class="btn" data-fault="hot">Overheating</button><button class="btn" data-fault="invalid">Impossible value</button><button class="btn" data-fault="unknown">Unknown segment</button></div>
          ${S.faults.map((x) => `<div class="note ${x.kind}"><span>${esc(x.text)}</span></div>`).join("")}
        </section>
      </div>
      <section class="card log" style="margin-top:18px">
        <h2>Audit trail</h2><p class="sub">Every alarm, isolation, swap, test and routing decision, newest first</p>
        <table><tbody>${ev.slice(0, 60).map((e) => {
          const k = { alarm: "bad", isolate_blocked: "bad", isolate: "lock", swap: "lock", route: "teal", test: "watch", storage: "good", document: "brand" }[e.kind] || "brand";
          return `<tr><td>${B_(k, e.kind.replace("_", " "))}</td><td class="mono">${esc(e.segment_id || "")}</td><td>${esc(e.message)}</td><td class="small muted">${esc(e.actor)}</td></tr>`;
        }).join("")}</tbody></table>
      </section>`;
  };

  // ---------- RENEW ----------
  views.renew = async () => {
    const r = await B.renew(), s = r.summary;
    const bb = (v) => (v === "Match" ? B_("good", v) : v === "Test" ? B_("watch", v) : v === "Ask" ? B_("lock", v) : B_("", v));
    $("#main").innerHTML = `
      ${head("Evidence · RENEW challenge records", `Trusting the label: <em>${s.matched_on_weak_evidence.baseline}</em> risky matches. With EcoSwap's rules: <em>${s.matched_on_weak_evidence.ecoswap}</em>.`,
        "Six fictional used batteries from the RENEW brief, two projects: a tool library needing 2 kWh and a greenhouse needing 4 kWh. The baseline trusts the reported energy; EcoSwap asks the four routing questions.")}
      <div class="stats">
        <div class="stat"><div class="v" style="color:var(--bad)">${s.matched_on_weak_evidence.baseline}</div><div class="l">Baseline matches on missing or conflicting evidence</div></div>
        <div class="stat hero"><div class="v">${s.matched_on_weak_evidence.ecoswap}</div><div class="l">EcoSwap matches on missing or conflicting evidence</div></div>
        <div class="stat"><div class="v">${s.lab_tests_needed}<span class="muted" style="font-size:18px"> of ${s.records}</span></div><div class="l">Records sent for a lab test</div></div>
      </div>
      <section class="card"><div class="scroll"><table class="stack"><thead><tr><th>Record</th><th class="r">Reported</th><th>Intake note</th><th>Baseline</th><th>EcoSwap</th><th>Why</th></tr></thead><tbody>
        ${r.rows.map((x) => `<tr${x.id === "R-04" ? ' style="background:var(--watch-soft)"' : ""}><td class="mono">${x.id}</td><td class="r num">${x.reported_kwh ?? "—"} kWh</td><td class="small">${esc(x.note)}</td><td>${bb(x.baseline)}</td><td>${bb(x.ecoswap)}</td><td class="small muted">${esc(x.ecoswap_reason)}</td></tr>`).join("")}
      </tbody></table></div>
      <div class="note info"><span>${esc(r.example)}</span></div></section>`;
  };

  // ---------- assumptions ----------
  views.settings = async () => {
    const [c, f] = await Promise.all([B.getConfig(), B.fleet()]);
    const fields = [
      ["pack_price_eur", "Price of one new 5-segment pack (€)", "Replace with a real quote"],
      ["daily_route_kwh", "Energy a bus needs per day (kWh)"],
      ["segment_kwh", "Energy per segment when new (kWh)"],
      ["deficit_cost_per_kwh_eur", "Cost of covering missing range (€ per kWh)", "Spare bus or a mid-day top-up"],
      ["swap_labour_eur", "Technician time per swap (€)"],
      ["matched_segment_discount", "Used segment price factor", "0.6 means 60% of new price × health"],
      ["horizon_months", "Keep-or-replace horizon (months)"],
      ["bus_min_soh", "Minimum health for a bus (0–1)"],
      ["second_life_min_soh", "Minimum health for second life (0–1)"],
      ["figure_conflict_tolerance", "Allowed gap between BMS and lab test (0–1)"],
    ];
    $("#main").innerHTML = `
      ${head("Evidence · Assumptions", `Right now one swap saves <em>${eur(f.saving.saving_eur)}</em>`, "These are demo numbers, not measured data. Change them and every decision, cost and saving updates.")}
      <section class="card" style="max-width:720px"><div class="cols2">
        ${fields.map(([k, l, h]) => `<div class="field"><label for="cfg-${k}">${l}</label><input id="cfg-${k}" type="number" step="any" data-cfg="${k}" value="${c[k]}">${h ? `<span class="small muted">${h}</span>` : ""}</div>`).join("")}
      </div><button class="btn go" id="savecfg">Apply</button></section>`;
  };

  // ---------- render + events ----------
  const render = async () => {
    document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === S.view));
    // keep the bus panel's own scroll position across redraws (e.g. live feed), unless the bus changed
    const dr = document.querySelector(".drawer");
    const keep = dr ? { bus: dr.dataset.bus, top: dr.scrollTop } : null;
    await run(views[S.view]);
    const dr2 = document.querySelector(".drawer");
    if (dr2 && keep && keep.bus === dr2.dataset.bus) dr2.scrollTop = keep.top;
    document.querySelectorAll("table.stack").forEach((t) => {
      const hs = [...t.tHead.rows[0].cells].map((c) => c.textContent);
      [...t.tBodies[0].rows].forEach((r) => [...r.cells].forEach((c, i) => { c.dataset.l = hs[i] || ""; }));
    });
    await run(async () => {
      const f = await B.fleet();
      const d = new Date(f.sim_time * 1000);
      $("#clock").textContent = d.toISOString().slice(5, 16).replace("T", " ");
    });
  };
  const go = (v) => { S.view = v; if (location.hash.slice(1) !== v) history.replaceState(null, "", "#" + v); render(); window.scrollTo(0, 0); };

  const startSwap = async (id) => {
    const bus = id.split("-S")[0];
    const seg = (await B.bus(bus)).segments.find((s) => s.segment_id === id);
    S.swap = { segment_id: id, bus_id: bus, match: await B.match(id), iso: null, done: false, mds: false, ppe: false,
      form: { parked: true, in_neutral: true, parking_brake: true, charger_connected: true, certified: false, on_site: false, local_network: false, technician: "", fault: false } };
    if (seg && seg.isolated) S.swap.iso = { isolated: true, message: "Segment already isolated.", checks: [] };
    go("swap");
  };

  document.addEventListener("click", (e) => run(async () => {
    const t = e.target.closest("button");
    if (!t) return;
    const d = t.dataset;
    if (d.view) return go(d.view);
    if (d.go) return go(d.go);
    if (d.filter) { S.filter = d.filter; return render(); }
    if (d.bus) { S.bus = d.bus; return render(); }
    if (d.jump) { document.getElementById("seg-" + d.jump)?.scrollIntoView({ behavior: "smooth", block: "nearest" }); return; }
    if (d.startswap) return startSwap(d.startswap);
    if (d.tick) { S.last = await B.tick(Number(d.tick)); toast(`${S.last.accepted.toLocaleString()} readings processed`); return render(); }
    if (t.id === "reset") { await B.reset(); Object.assign(S, { swap: null, bus: null, last: null, faults: [] }); toast("Fleet reloaded"); return render(); }
    if (t.id === "stream") {
      if (S.timer) { clearInterval(S.timer); S.timer = null; t.classList.remove("on"); }
      else { t.classList.add("on"); S.timer = setInterval(() => run(async () => { S.last = await B.tick(1); if (["fleet", "feed"].includes(S.view) && !userBusy()) render(); }), 1500); }
      return;
    }
    if (t.id === "isolate") {
      const f = S.swap.form;
      S.swap.iso = await B.isolate(S.swap.segment_id, { parked: f.parked, in_neutral: f.in_neutral, parking_brake: f.parking_brake, charger_connected: f.charger_connected,
        pack_current_a: 0, technician: f.technician, certified: f.certified, on_site: f.on_site, local_network: f.local_network, contactors_confirmed: !f.fault });
      return render();
    }
    if (t.id === "doswap") {
      S.swap.result = await B.swap(S.swap.segment_id, S.swap.match.match, S.swap.form.technician || "Technician");
      S.swap.done = true; return render();
    }
    if (t.id === "swapdone") { S.swap = null; return render(); }
    if (d.test) { const r = await B.labTest(d.test); toast(`Lab test ${pct(r.segment.soh_test)}: ${r.route.next_step}`); return render(); }
    if (d.doc) { const [id, doc] = d.doc.split(":"); await B.addDocument(id, doc); toast("Record added"); return render(); }
    if (d.apply) { const r = await B.applyRoute(d.apply); toast(`${d.apply} sent: ${(OUT[r.location] || ["", r.location])[1]}`); return render(); }
    if (d.fault) {
      const base = { segment_id: S.feedSeg, bus_id: S.feedSeg.split("-S")[0], ts: Date.now() / 1000, pack_voltage_v: 150, cell_v_min: 3.7, cell_v_max: 3.74, current_a: 120, temp_c: 30, soc: 0.6, soh: 0.8, resistance_mohm: 1.8, cycles: 1000 };
      const res = await B.telemetry([Object.assign(base, { hot: { temp_c: 63 }, invalid: { soc: 1.7 }, unknown: { segment_id: "BUS-999-S9" } }[d.fault])]);
      const text = res.rejected.length ? `Rejected ${res.rejected[0].segment_id}: ${res.rejected[0].problems.join(", ")}`
        : res.alarms.length ? `Accepted with an alarm: ${res.alarms[0].alarm}. ${res.alarms[0].segment_id} is now flagged for inspection before the next shift.` : "Accepted.";
      S.faults.unshift({ kind: res.rejected.length || res.alarms.length ? "err" : "ok", text }); S.faults = S.faults.slice(0, 4);
      return render();
    }
    if (t.id === "savecfg") {
      const v = {}; document.querySelectorAll("[data-cfg]").forEach((i) => { v[i.dataset.cfg] = Number(i.value); });
      await B.putConfig(v); toast("Assumptions updated"); return render();
    }
  }));

  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.form && S.swap) S.swap.form[t.dataset.form] = t.type === "checkbox" ? t.checked : t.value;
    if (t.id === "mds" || t.id === "ppe") { S.swap[t.id] = t.checked; render(); }
    if (t.id === "feedseg") { S.feedSeg = t.value; t.blur(); render(); }
  });
  document.addEventListener("input", (e) => {
    const t = e.target;
    if (t.dataset.form === "technician" && S.swap) S.swap.form.technician = t.value;
    if (t.id === "search") { S.q = t.value; clearTimeout(t._h); t._h = setTimeout(async () => { await render(); const s = $("#search"); if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); } }, 200); }
  });
  window.addEventListener("hashchange", () => { const v = location.hash.slice(1); if (views[v] && v !== S.view) go(v); });

  (async () => {
    const h = location.hash.slice(1);
    if (views[h]) S.view = h;
    B = await pickBackend();
    const m = $("#mode");
    m.textContent = B.mode === "live" ? "Live API" : "Browser demo";
    m.classList.toggle("live", B.mode === "live");
    m.title = B.mode === "live" ? "Connected to the EcoSwap Python server" : "No server found: running the same logic in your browser";
    await B.tick(24);
    render();
  })();
}
