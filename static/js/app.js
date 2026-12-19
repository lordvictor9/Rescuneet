"use strict";

const HOSPITAL_STEPS = [
  { key: "DELIVERED", label: "1. Alert Sent to Hospital" },
  { key: "ACKNOWLEDGED", label: "2. Seen by Hospital Desk" },
  { key: "ACCEPTED", label: "3. Patient Accepted" },
  { key: "MARKED_READY", label: "4. Emergency Bay Ready" },
  { key: "PATIENT_HANDOVER", label: "5. Patient Arrived" },
];

const SUPPRESSION_ZONE_DEFAULTS = [
  { zone_id: "engine_bay", label: "Engine Bay", agent_type: "Nano-Foam + Clean Aerosol" },
  { zone_id: "fuel_tank", label: "Fuel Tank & Lines", agent_type: "Fire-Blocking Foam Blanket" },
  { zone_id: "ev_battery", label: "EV Battery Pack", agent_type: "Battery Cooling Mist" },
  { zone_id: "cabin_mist", label: "Inside Car Cabin", agent_type: "Safe Cooling Mist" },
];

const GLOBAL_MODELS = [
  { id: "IN-112", country: "India", standard: "ERSS-112 + IN865 LoRa", summary: "Dual 4G LTE + 866 MHz rural LoRa offline fallback + 108 TraumaReady hospital routing." },
  { id: "EU-ECALL", country: "European Union", standard: "eCall EN 16072 (MSD)", summary: "140-byte Minimum Set of Data (MSD) with GPS, propulsion type, airbag & seat count to PSAP 112." },
  { id: "US-NG911", country: "United States", standard: "NG911 / FirstNet CAD", summary: "Real-time JSON telemetry + Hazmat ERG exclusion perimeter + multi-agency CAD handoff." },
  { id: "JP-DCALL", country: "Japan", standard: "D-Call Net", summary: "Vehicle impact velocity + rollover + regional trauma severity triage for helicopter/EMS dispatch." },
  { id: "DE-ADAC", country: "Germany", standard: "ADAC Rescue Sheet", summary: "EV high-voltage cut-off & propulsion hazard identification for fire brigade hydraulic extraction." },
];

const CONNECTOR_SNIPPETS = {
  cpp: `// ESP32-S3 Firmware (ResQNet v3.2) -> 4G LTE HTTP POST or SX1262 LoRa
constexpr char BACKEND_API_URL[] = "http://<SERVER_IP>:8080/api/v1/telemetry/incident";
// Returns HTTP 201/200 with {"status":"ACK","ack_token":"ACK:<incident_id>"}
// Duplicate retries automatically return 200 OK + ACK to stop SD-card queue retries.`,
  php: `<?php
// connectors/php_lora_relay.php — Forward SX1262 LoRa / HTTP JSON to ResQNet
$ch = curl_init("http://127.0.0.1:8080/api/v1/telemetry/incident");
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_POSTFIELDS => $rawJsonOrLoraFrame,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ["Content-Type: application/json", "X-ResQNet-Gateway: PHP-RELAY"],
]);
$ackResponse = json_decode(curl_exec($ch), true);`,
  js: `// connectors/node_gateway.mjs — JavaScript / Node.js LoRa Gateway Forwarder
const res = await fetch("http://127.0.0.1:8080/api/v1/telemetry/incident", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ raw_lora_frame: loraFrame, gateway_id: "SX1262-NODE-GW-01" }),
});
const { ack_token } = await res.json();`,
  curl: `# Direct Telemetry Ingestion Verification (Real ECU Format)
curl -X POST http://127.0.0.1:8080/api/v1/telemetry/incident \\
  -H "Content-Type: application/json" \\
  -d '{"incident_id":"INC-REAL001","device_id":"RESQNET-UNIT-001","gnss":{"fix_valid":true,"lat":20.5024,"lon":85.8165}}'`,
};

const state = {
  incidents: [],
  kpis: {
    active_incidents: 0,
    fire_suppression_and_station_alerts: 0,
    police_dispatches: 0,
    estimated_total_occupants: 0,
    duplicate_retries_blocked: 0,
    hospitals_marked_ready: 0,
  },
  corridorConfig: null,
  operatorHazards: [],
  roomMessages: [],
  connectedConsoles: 1,
  metrics: null,
  selectedId: null,
  activeTab: "fire-police",
  activeLayer: "overview",
  carPhase: "cruise",
  carPhaseManual: false,
  lang: "en",
  queueSearch: "",
  dirKind: "all",
  dirSearch: "",
  connectorLang: "cpp",
  globalModel: "IN-112",
  soundEnabled: false,
  plannedRoute: null,
  overviewMap: null,
  overviewLayers: null,
  fullMap: null,
  fullLayers: null,
  overviewCar3D: null,
  twinCar3D: null,
  fxMode: "auto-vary",
  fxCycleIdx: 0,
  routeCache: {},
};

const FX_CYCLE = ["cube-3d", "flip-3d", "orbit-3d", "slide-depth", "zoom-rise"];

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(message, isError = false) {
  const container = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${isError ? "error" : ""}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function playAlertChime() {
  if (!state.soundEnabled) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(784, ctx.currentTime);
    osc.frequency.setValueAtTime(988, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {}
}

function startUtcClock() {
  const clockEl = document.getElementById("utc-clock");
  const update = () => {
    clockEl.textContent = new Date().toISOString().slice(0, 19).replace("T", " ");
  };
  update();
  setInterval(update, 1000);
}

function applyLanguage(langCode) {
  const dict = (window.RESQNET_I18N && window.RESQNET_I18N[langCode]) || window.RESQNET_I18N?.en;
  if (!dict) return;
  state.lang = langCode;
  document.documentElement.dir = dict.dir || "ltr";
  document.documentElement.lang = langCode;
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n;
    if (dict[key]) el.textContent = dict[key];
  });
}

function friendlyEvidenceLabel(ev) {
  if (ev === "observed") return "Measured";
  if (ev === "estimated") return "Estimated";
  return "Unavailable";
}

function evidencePill(evidence) {
  const ev = String(evidence || "unavailable").toLowerCase();
  const cls = ev === "observed" ? "ev-observed" : ev === "estimated" ? "ev-estimated" : "ev-unavailable";
  return `<span class="evidence-tag ${cls}">${escapeHtml(friendlyEvidenceLabel(ev))}</span>`;
}

function formatMetric(fieldObj) {
  if (!fieldObj || fieldObj.value === null || fieldObj.value === undefined) {
    return { text: "Not Available", evidence: fieldObj?.evidence || "unavailable" };
  }
  const val = typeof fieldObj.value === "boolean" ? (fieldObj.value ? "Yes" : "No") : String(fieldObj.value);
  const unit = fieldObj.unit ? ` ${fieldObj.unit}` : "";
  return { text: `${val}${unit}`, evidence: fieldObj.evidence };
}

function friendlyAirbagLabel(code) {
  const map = {
    STANDBY: "Ready (Standby)",
    STAGE_1_SOFT_ADAPTIVE: "Deployed (Soft Cushion)",
    STAGE_2_FULL_ADAPTIVE: "Deployed (Full Protection)",
    DEPLOYED: "Deployed",
    ENGAGED_STAGE_1: "Tightened (Stage 1)",
    ENGAGED_STAGE_2: "Tightened (Max Hold)",
  };
  return map[code] || code;
}

function friendlyZoneStatus(status) {
  const map = {
    STANDBY: "Ready",
    ARMED: "Armed & Ready",
    AUTO_DISCHARGED: "Auto-Sprayed",
    MANUAL_DISCHARGED: "Sprayed by Operator",
    CONFIRMED_EXTINGUISHED: "Fire Out (Confirmed)",
  };
  return map[status] || status;
}

function friendlyRiskBadge(risk) {
  const map = {
    CRITICAL_ACTIVE_FIRE: "ACTIVE FIRE DANGER",
    HIGH_FIRE_IGNITION_RISK: "HIGH FIRE RISK",
    ELEVATED_OVERHEAT_RISK: "HEAT / FUME WARNING",
    NORMAL: "SAFE / NORMAL",
  };
  return map[risk] || risk;
}

function getSelectedIncident() {
  if (!state.incidents.length) return null;
  const found = state.incidents.find((inc) => inc.incident_id === state.selectedId);
  if (found) return found;
  state.selectedId = state.incidents[0].incident_id;
  return state.incidents[0];
}

function upsertIncident(incident) {
  const idx = state.incidents.findIndex((i) => i.incident_id === incident.incident_id);
  if (idx >= 0) state.incidents[idx] = incident;
  else {
    state.incidents.unshift(incident);
    if (!state.selectedId) state.selectedId = incident.incident_id;
  }
}

async function apiRequest(url, method = "GET", payload = null) {
  const opts = { method, headers: {} };
  if (payload !== null) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(payload);
  }
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function fetchRoadRoute(fromLat, fromLon, toLat, toLon) {
  const key = `${fromLat.toFixed(4)},${fromLon.toFixed(4)}->${toLat.toFixed(4)},${toLon.toFixed(4)}`;
  if (state.routeCache[key]) return state.routeCache[key];
  const data = await apiRequest(`/api/v1/route?from_lat=${fromLat}&from_lon=${fromLon}&to_lat=${toLat}&to_lon=${toLon}`);
  state.routeCache[key] = data;
  return data;
}

/* ============================================================================
   3D CAR STATE TRANSITION STAGE (REAL THREE.JS + HUD)
   ============================================================================ */
function ensureOverviewCar3D() {
  if (state.overviewCar3D || typeof window.ResQNetCar3D === "undefined") return;
  const mount = document.getElementById("car-3d-webgl");
  if (mount) state.overviewCar3D = new window.ResQNetCar3D(mount);
}

function ensureTwinCar3D() {
  if (state.twinCar3D || typeof window.ResQNetCar3D === "undefined") return;
  const mount = document.getElementById("twin-3d-webgl");
  if (mount) state.twinCar3D = new window.ResQNetCar3D(mount);
}

function setCarStagePhase(phase, inc = null) {
  state.carPhase = phase;
  const stage = document.getElementById("car-3d-stage");
  const headline = document.getElementById("car-stage-headline");
  stage.dataset.carPhase = phase;

  document.querySelectorAll("#car-phase-pills .phase-btn, #twin-phase-dock .phase-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.phase === phase);
  });

  const titles = {
    cruise: "Stage 1: Highway Cruise & Live Sensor Watch",
    impact: "Stage 2: High-G Impact / Rollover Physics Detected",
    airbags: "Stage 3: Smart Airbags & Seatbelts Deployed",
    foam: "Stage 4: 4-Zone Nano-Foam & Cooling Mist Active",
    rescue: "Stage 5: GPS Lock Confirmed & Rescue En Route",
  };
  headline.textContent = titles[phase] || titles.cruise;

  ensureOverviewCar3D();
  if (state.overviewCar3D) state.overviewCar3D.updateFromPhaseAndIncident(phase, inc);
  if (state.twinCar3D) state.twinCar3D.updateFromPhaseAndIncident(phase, inc);

  const gEl = document.getElementById("hud-gforce");
  const tiltEl = document.getElementById("hud-tilt");
  const fireEl = document.getElementById("hud-fire");
  const upsEl = document.getElementById("hud-ups");

  if (inc) {
    const dyn = inc.context_packet.impact_and_power;
    const gVal = dyn.adxl372_peak_g?.value;
    const rVal = dyn.mpu6050_roll_deg?.value;
    const vVal = dyn.ups_battery_v?.value;
    gEl.textContent = gVal !== null && gVal !== undefined ? `${gVal} g` : "N/A";
    tiltEl.textContent = rVal !== null && rVal !== undefined ? `${rVal}°` : "0.0°";
    fireEl.textContent = friendlyRiskBadge(inc.fire_risk_level);
    upsEl.textContent = vVal !== null && vVal !== undefined ? `${vVal} V` : "Ready";
  } else {
    gEl.textContent = phase === "impact" ? "Threshold > 8g" : "1.0 g";
    tiltEl.textContent = phase === "impact" ? "Roll > 45°" : "0.0°";
    fireEl.textContent = phase === "foam" ? "Foam Active" : "Clear";
    upsEl.textContent = "Backup Ready";
  }
}

/* ============================================================================
   MULTI-LAYER SWITCHER (8 LAYERS + VARIED 3D TRANSITIONS)
   ============================================================================ */
function switchLayer(layerName) {
  state.activeLayer = layerName;

  if (state.fxMode === "auto-vary") {
    state.fxCycleIdx = (state.fxCycleIdx + 1) % FX_CYCLE.length;
    document.body.dataset.fx = FX_CYCLE[state.fxCycleIdx];
  } else {
    document.body.dataset.fx = state.fxMode;
  }

  document.querySelectorAll(".layer-tab").forEach((btn) => {
    const active = btn.dataset.layer === layerName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".layer-view").forEach((view) => {
    view.classList.toggle("active", view.id === `layer-${layerName}`);
  });

  const activeEl = document.getElementById(`layer-${layerName}`);
  if (window.staggerLayerCards) window.staggerLayerCards(activeEl);

  setTimeout(() => {
    if (layerName === "overview") {
      if (state.overviewMap) state.overviewMap.invalidateSize();
      if (state.overviewCar3D) state.overviewCar3D.resize();
    }
    if (layerName === "routemap") {
      initFullMapIfNeeded();
      if (state.fullMap) state.fullMap.invalidateSize();
      syncFullMap();
    }
    if (layerName === "beds") renderHospitalBedsDesk();
    if (layerName === "directory") renderDirectory();
    if (layerName === "hardware") loadAndRenderHardwareMetrics();
    if (layerName === "guide") renderGlobalModels();
    if (layerName === "twin") {
      ensureTwinCar3D();
      if (state.twinCar3D) {
        state.twinCar3D.resize();
        state.twinCar3D.updateFromPhaseAndIncident(state.carPhase, getSelectedIncident());
      }
      renderTwinSensorMatrix(getSelectedIncident());
    }
    if (layerName === "ops") renderOperationsDeck();
  }, 65);
}

/* ============================================================================
   REAL OPENSTREETMAP LEAFLET MAPS (WHERE TO GO VS WHERE NOT TO GO)
   ============================================================================ */
function makeDivPin(label, cls, size = 26) {
  return L.divIcon({
    className: "",
    html: `<div class="rq-pin ${cls}" style="width:${size}px;height:${size}px;">${escapeHtml(label)}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

function attachStreetTileLayer(mapInstance) {
  if (typeof L === "undefined") return;
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19,
  }).addTo(mapInstance);
}

function initOverviewMap() {
  if (typeof L === "undefined" || state.overviewMap) return;
  state.overviewMap = L.map(document.getElementById("overview-map"), { zoomControl: true }).setView([20.44, 85.84], 11);
  attachStreetTileLayer(state.overviewMap);
  state.overviewLayers = {
    stations: L.layerGroup().addTo(state.overviewMap),
    avoid: L.layerGroup().addTo(state.overviewMap),
    routes: L.layerGroup().addTo(state.overviewMap),
    incident: L.layerGroup().addTo(state.overviewMap),
  };
}

function initFullMapIfNeeded() {
  if (typeof L === "undefined" || state.fullMap) return;
  state.fullMap = L.map(document.getElementById("full-map"), { zoomControl: true }).setView([20.44, 85.84], 11);
  attachStreetTileLayer(state.fullMap);
  state.fullLayers = {
    fire: L.layerGroup().addTo(state.fullMap),
    police: L.layerGroup().addTo(state.fullMap),
    hospitals: L.layerGroup().addTo(state.fullMap),
    safeRoutes: L.layerGroup().addTo(state.fullMap),
    avoidZones: L.layerGroup().addTo(state.fullMap),
    incident: L.layerGroup().addTo(state.fullMap),
  };
  state.fullMap.on("click", (e) => {
    document.getElementById("haz-lat").value = e.latlng.lat.toFixed(5);
    document.getElementById("haz-lon").value = e.latlng.lng.toFixed(5);
    showToast(`Map coordinates picked: ${e.latlng.lat.toFixed(4)}, ${e.latlng.lng.toFixed(4)}`);
  });
}

function drawStationsAndAdvisories(groups, cfg, visibility = null) {
  if (!cfg || typeof L === "undefined") return;
  const showFire = visibility ? visibility.fire : true;
  const showPolice = visibility ? visibility.police : true;
  const showHosp = visibility ? visibility.hospitals : true;
  const showAvoid = visibility ? visibility.avoid : true;

  if (groups.stations) groups.stations.clearLayers();
  if (groups.fire) groups.fire.clearLayers();
  if (groups.police) groups.police.clearLayers();
  if (groups.hospitals) groups.hospitals.clearLayers();
  if (groups.avoid) groups.avoid.clearLayers();
  if (groups.avoidZones) groups.avoidZones.clearLayers();

  const fireTarget = groups.fire || groups.stations;
  const policeTarget = groups.police || groups.stations;
  const hospTarget = groups.hospitals || groups.stations;
  const avoidTarget = groups.avoidZones || groups.avoid;

  if (showFire) {
    cfg.fire_stations.forEach((s) => {
      L.marker([s.lat, s.lon], { icon: makeDivPin("F", "fire", 24) })
        .bindPopup(`<strong>${escapeHtml(s.name)}</strong><br/>Fire &amp; Hazmat · ${escapeHtml(s.phone)}`)
        .addTo(fireTarget);
    });
  }
  if (showPolice) {
    cfg.police_stations.forEach((s) => {
      L.marker([s.lat, s.lon], { icon: makeDivPin("P", "police", 24) })
        .bindPopup(`<strong>${escapeHtml(s.name)}</strong><br/>Police Patrol · ${escapeHtml(s.phone)}`)
        .addTo(policeTarget);
    });
  }
  if (showHosp) {
    cfg.hospitals.forEach((h) => {
      L.marker([h.lat, h.lon], { icon: makeDivPin("H", "hosp", 26) })
        .bindPopup(`<strong>${escapeHtml(h.name)}</strong><br/>${escapeHtml(h.trauma_level)} · ICU ${h.available_icu_beds} / Tr ${h.available_trauma_beds}`)
        .addTo(hospTarget);
    });
  }

  (cfg.corridor_advisories?.safe_staging_points || []).forEach((st) => {
    L.marker([st.lat, st.lon], { icon: makeDivPin("S", "stage", 22) })
      .bindPopup(`<strong>Safe Staging: ${escapeHtml(st.name)}</strong><br/>${escapeHtml(st.note)}`)
      .addTo(hospTarget);
  });

  if (showAvoid) {
    const allAvoid = [
      ...(cfg.corridor_advisories?.avoid_zones || []),
      ...state.operatorHazards,
    ];
    allAvoid.forEach((az) => {
      L.circle([az.lat, az.lon], {
        radius: az.radius_m || 350,
        color: "#dc2626",
        fillColor: "#ef4444",
        fillOpacity: 0.18,
        weight: 2,
        dashArray: "6 5",
      })
        .bindPopup(`<strong style="color:#b91c1c;">WHERE NOT TO GO: ${escapeHtml(az.title)}</strong><br/>${escapeHtml(az.reason)}`)
        .addTo(avoidTarget);

      if (az.path && az.path.length > 1) {
        L.polyline(az.path, { color: "#dc2626", weight: 5, opacity: 0.85, dashArray: "8 8" })
          .bindPopup(`<strong style="color:#b91c1c;">Avoid Road: ${escapeHtml(az.title)}</strong><br/>${escapeHtml(az.reason)}`)
          .addTo(avoidTarget);
      }
    });
  }
}

async function drawIncidentRoutesOnMap(mapInstance, routeGroup, avoidGroup, incidentGroup, inc) {
  if (!mapInstance || typeof L === "undefined") return null;
  routeGroup.clearLayers();
  incidentGroup.clearLayers();
  if (!inc) return null;

  const d = inc.dispatch;
  const isFireDanger = ["HIGH_FIRE_IGNITION_RISK", "CRITICAL_ACTIVE_FIRE"].includes(inc.fire_risk_level);
  const exclRadius = isFireDanger ? 150 : 60;

  L.circle([inc.lat, inc.lon], {
    radius: exclRadius,
    color: "#dc2626",
    fillColor: "#dc2626",
    fillOpacity: 0.25,
    weight: 2.5,
  })
    .bindPopup(`<strong style="color:#b91c1c;">DO NOT ENTER (${exclRadius}m Exclusion Zone)</strong>`)
    .addTo(avoidGroup);

  L.marker([inc.lat, inc.lon], { icon: makeDivPin("!", "crash", 30) })
    .bindPopup(`<strong>CRASH LOCATION (${escapeHtml(inc.incident_id)})</strong>`)
    .addTo(incidentGroup);

  L.marker([d.ambulance.lat, d.ambulance.lon], { icon: makeDivPin("A", "amb", 26) })
    .bindPopup(`<strong>Ambulance: ${escapeHtml(d.ambulance.callsign)}</strong>`)
    .addTo(incidentGroup);

  try {
    const [routeA, routeB] = await Promise.all([
      fetchRoadRoute(d.ambulance.lat, d.ambulance.lon, inc.lat, inc.lon),
      fetchRoadRoute(inc.lat, inc.lon, d.selected_hospital.lat, d.selected_hospital.lon),
    ]);
    L.polyline(routeA.geometry, { color: "#1d4ed8", weight: 5, opacity: 0.92 })
      .bindPopup(`<strong>WHERE TO GO (Route A):</strong> ${routeA.distance_km} km · ~${routeA.duration_min} min`)
      .addTo(routeGroup);
    L.polyline(routeB.geometry, { color: "#059669", weight: 5, opacity: 0.92 })
      .bindPopup(`<strong>WHERE TO GO (Route B to ${escapeHtml(d.selected_hospital.name)}):</strong> ${routeB.distance_km} km · ~${routeB.duration_min} min`)
      .addTo(routeGroup);
    const bounds = L.latLngBounds([...routeA.geometry, ...routeB.geometry, [d.fire_station.lat, d.fire_station.lon]]);
    mapInstance.fitBounds(bounds.pad(0.14));
    return { routeA, routeB };
  } catch {
    mapInstance.setView([inc.lat, inc.lon], 12);
    return null;
  }
}

async function renderOverviewMap(inc) {
  initOverviewMap();
  if (!state.overviewMap || !state.corridorConfig) return;
  drawStationsAndAdvisories(state.overviewLayers, state.corridorConfig);

  const summaryEl = document.getElementById("map-routesync-summary");
  const goTxt = document.getElementById("overview-go-text");
  const avoidTxt = document.getElementById("overview-avoid-text");

  if (!inc) {
    state.overviewLayers.routes.clearLayers();
    state.overviewLayers.incident.clearLayers();
    summaryEl.textContent = `${state.corridorConfig.corridor.name} — Real OpenStreetMap view ready.`;
    goTxt.textContent = "NH-16 emergency corridor open. Click 'Full Map & Hazard Pin' to preview routes.";
    avoidTxt.textContent = `${(state.corridorConfig.corridor_advisories?.avoid_zones?.length || 0) + state.operatorHazards.length} red hazard/caution zones plotted on map.`;
    return;
  }

  const d = inc.dispatch;
  summaryEl.textContent = `Route A (${d.routesync.route_a.distance_km} km / ${d.routesync.route_a.eta_min}m) + Route B (${d.routesync.route_b.distance_km} km / ${d.routesync.route_b.eta_min}m)`;
  goTxt.textContent = `Blue: Ambulance to Crash · Green: Safe Transfer to ${d.selected_hospital.name}.`;
  avoidTxt.textContent = "Stay clear of the Red crash/fire exclusion ring around the vehicle.";

  await drawIncidentRoutesOnMap(
    state.overviewMap,
    state.overviewLayers.routes,
    state.overviewLayers.avoid,
    state.overviewLayers.incident,
    inc
  );
}

/* ============================================================================
   LAYER 2: ROUTE PLANNER & PERSISTENT ROAD HAZARDS
   ============================================================================ */
function populateRoutePlannerOptions() {
  const cfg = state.corridorConfig;
  if (!cfg) return;
  const fromSel = document.getElementById("planner-from");
  const toSel = document.getElementById("planner-to");

  const startItems = [
    ...cfg.ambulance_bases.map((a) => ({ label: `Ambulance: ${a.callsign}`, lat: a.lat, lon: a.lon })),
    ...cfg.fire_stations.map((f) => ({ label: `Fire: ${f.name}`, lat: f.lat, lon: f.lon })),
    ...cfg.police_stations.map((p) => ({ label: `Police: ${p.name}`, lat: p.lat, lon: p.lon })),
  ];
  const endItems = [
    ...cfg.hospitals.map((h) => ({ label: `Hospital: ${h.name}`, lat: h.lat, lon: h.lon })),
    ...(cfg.corridor_advisories?.safe_staging_points || []).map((s) => ({ label: `Safe Staging: ${s.name}`, lat: s.lat, lon: s.lon })),
  ];

  fromSel.innerHTML = startItems.map((it, idx) => `<option value="${idx}">${escapeHtml(it.label)}</option>`).join("");
  toSel.innerHTML = endItems.map((it, idx) => `<option value="${idx}">${escapeHtml(it.label)}</option>`).join("");
  fromSel._items = startItems;
  toSel._items = endItems;

  renderAvoidZonesList();
}

function renderAvoidZonesList() {
  const cfg = state.corridorConfig;
  if (!cfg) return;
  const avoidCards = document.getElementById("avoid-zones-cards");
  const baseAvoid = (cfg.corridor_advisories?.avoid_zones || []).map((z) => ({ ...z, removable: false }));
  const customAvoid = state.operatorHazards.map((z) => ({ ...z, removable: true }));
  const all = [...customAvoid, ...baseAvoid];

  avoidCards.innerHTML = all
    .map(
      (az) => `
      <div class="avoid-card">
        <div>
          <strong>${escapeHtml(az.title)}</strong>
          <span>${escapeHtml(az.reason)}</span>
        </div>
        ${
          az.removable
            ? `<button class="btn-xs warn del-hazard-btn" data-id="${escapeHtml(az.hazard_id)}" type="button">Clear</button>`
            : ""
        }
      </div>`
    )
    .join("");

  avoidCards.querySelectorAll(".del-hazard-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const res = await apiRequest(`/api/v1/hazards/${encodeURIComponent(btn.dataset.id)}`, "DELETE");
        state.operatorHazards = res.operator_hazards || [];
        renderAvoidZonesList();
        renderOverviewMap(getSelectedIncident());
        syncFullMap();
        showToast("Road hazard cleared.");
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}

async function computeStaticPlannedRoute() {
  const fromSel = document.getElementById("planner-from");
  const toSel = document.getElementById("planner-to");
  if (!fromSel._items || !toSel._items) return;
  const start = fromSel._items[Number(fromSel.value)];
  const dest = toSel._items[Number(toSel.value)];
  if (!start || !dest) return;

  try {
    const route = await fetchRoadRoute(start.lat, start.lon, dest.lat, dest.lon);
    state.plannedRoute = { start, dest, route };
    await syncFullMap();
    showToast(`Safe route loaded: ${route.distance_km} km (${route.duration_min} min)`);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function syncFullMap() {
  initFullMapIfNeeded();
  if (!state.fullMap || !state.corridorConfig) return;

  const vis = {
    safe: document.getElementById("chk-layer-safe").checked,
    avoid: document.getElementById("chk-layer-avoid").checked,
    fire: document.getElementById("chk-layer-fire").checked,
    police: document.getElementById("chk-layer-police").checked,
    hospitals: document.getElementById("chk-layer-hospitals").checked,
  };

  drawStationsAndAdvisories(state.fullLayers, state.corridorConfig, vis);
  state.fullLayers.safeRoutes.clearLayers();
  state.fullLayers.incident.clearLayers();

  const dirBox = document.getElementById("planner-directions");
  const inc = getSelectedIncident();

  if (state.plannedRoute && vis.safe) {
    const { start, dest, route } = state.plannedRoute;
    L.polyline(route.geometry, { color: "#1d4ed8", weight: 5, opacity: 0.92 })
      .bindPopup(`<strong>WHERE TO GO: ${escapeHtml(start.label)} &rarr; ${escapeHtml(dest.label)}</strong>`)
      .addTo(state.fullLayers.safeRoutes);
    state.fullMap.fitBounds(L.latLngBounds(route.geometry).pad(0.16));

    dirBox.innerHTML = `
      <h3>Where To Go — ${route.distance_km} km (${route.duration_min} min)</h3>
      <p class="muted-note">${escapeHtml(start.label)} &rarr; ${escapeHtml(dest.label)}</p>
      ${route.steps
        .slice(0, 8)
        .map(
          (st) => `
        <div class="dir-step-item">
          <span>${escapeHtml(st.instruction)}</span>
          <strong>${st.distance_m >= 1000 ? `${(st.distance_m / 1000).toFixed(1)} km` : `${st.distance_m} m`}</strong>
        </div>`
        )
        .join("")}`;
  } else if (inc && vis.safe) {
    const routes = await drawIncidentRoutesOnMap(
      state.fullMap,
      state.fullLayers.safeRoutes,
      state.fullLayers.avoidZones,
      state.fullLayers.incident,
      inc
    );
    if (routes) {
      dirBox.innerHTML = `
        <h3>Active Safe Routes (${escapeHtml(inc.incident_id)})</h3>
        <div class="dir-step-item"><span>Blue Route A: Ambulance to Crash</span><strong>${routes.routeA.distance_km} km · ${routes.routeA.duration_min}m</strong></div>
        <div class="dir-step-item"><span>Green Route B: Crash to Hospital</span><strong>${routes.routeB.distance_km} km · ${routes.routeB.duration_min}m</strong></div>`;
    }
  }
}

/* ============================================================================
   LAYER 3: HOSPITAL BED CAPACITY DESK (PERSISTENT)
   ============================================================================ */
function renderHospitalBedsDesk() {
  const cfg = state.corridorConfig;
  if (!cfg) return;
  const grid = document.getElementById("beds-management-grid");
  const hospitals = cfg.hospitals || [];

  const totalIcu = hospitals.reduce((acc, h) => acc + Number(h.available_icu_beds || 0), 0);
  const totalTrauma = hospitals.reduce((acc, h) => acc + Number(h.available_trauma_beds || 0), 0);
  const readyPct = Math.round((hospitals.filter((h) => Number(h.available_icu_beds || 0) > 0).length / Math.max(1, hospitals.length)) * 100);

  document.getElementById("beds-total-icu").textContent = `Total ICU: ${totalIcu}`;
  document.getElementById("beds-total-trauma").textContent = `Total Trauma: ${totalTrauma}`;
  document.getElementById("beds-readiness-pct").textContent = `Corridor Readiness: ${readyPct}%`;

  grid.innerHTML = hospitals
    .map(
      (h) => `
      <article class="bed-desk-card">
        <div class="agency-head">
          <div>
            <h3>${escapeHtml(h.name)}</h3>
            <div style="display:flex;gap:5px;margin-top:5px;flex-wrap:wrap;">
              <span class="pill pill-green">${escapeHtml(h.trauma_level)}</span>
              <span class="pill pill-amber">${escapeHtml(h.burn_level)}</span>
            </div>
          </div>
        </div>
        <div class="facility-tags">${h.facilities.map((f) => `<span>${escapeHtml(f.replaceAll("_", " "))}</span>`).join("")}</div>
        <div class="bed-controls-row">
          <div class="bed-input-box">
            <label for="icu-${escapeHtml(h.id)}">Available ICU Beds</label>
            <input id="icu-${escapeHtml(h.id)}" type="number" min="0" max="200" value="${Number(h.available_icu_beds)}" />
          </div>
          <div class="bed-input-box">
            <label for="tr-${escapeHtml(h.id)}">Available Trauma Beds</label>
            <input id="tr-${escapeHtml(h.id)}" type="number" min="0" max="200" value="${Number(h.available_trauma_beds)}" />
          </div>
        </div>
        <button class="btn-blue-primary save-beds-btn" data-hosp-id="${escapeHtml(h.id)}" type="button">Save Live Bed Count</button>
      </article>`
    )
    .join("");

  grid.querySelectorAll(".save-beds-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const hid = btn.dataset.hospId;
      const icu = Number(document.getElementById(`icu-${hid}`).value);
      const trauma = Number(document.getElementById(`tr-${hid}`).value);
      try {
        const res = await apiRequest(`/api/v1/hospitals/${encodeURIComponent(hid)}/beds`, "POST", {
          available_icu_beds: icu,
          available_trauma_beds: trauma,
        });
        state.corridorConfig.hospitals = res.hospitals;
        renderHospitalBedsDesk();
        renderDirectory();
        showToast(`Saved live beds for ${hid} (ICU: ${icu}, Trauma: ${trauma})`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}

/* ============================================================================
   LAYER 4: RESCUE DIRECTORY
   ============================================================================ */
function renderDirectory() {
  const cfg = state.corridorConfig;
  const grid = document.getElementById("directory-grid");
  if (!cfg) return;

  const entries = [
    ...cfg.hospitals.map((h) => ({
      kind: "hospital",
      badge: "Trauma Hospital",
      title: h.name,
      sub: `${h.trauma_level} · ${h.burn_level}`,
      meta: `Available Beds: ICU ${h.available_icu_beds} | Trauma ${h.available_trauma_beds}`,
      tags: h.facilities,
      contact: h.whatsapp_number,
      lat: h.lat,
      lon: h.lon,
    })),
    ...cfg.fire_stations.map((f) => ({
      kind: "fire",
      badge: "Fire & Hazmat",
      title: f.name,
      sub: `Radio: ${f.radio_channel}`,
      meta: `Emergency Phone: ${f.phone}`,
      tags: f.capabilities,
      contact: f.phone,
      lat: f.lat,
      lon: f.lon,
    })),
    ...cfg.police_stations.map((p) => ({
      kind: "police",
      badge: "Highway Police",
      title: p.name,
      sub: p.jurisdiction,
      meta: `Radio: ${p.radio_channel} · ${p.phone}`,
      tags: ["PERIMETER_CONTROL", "TRAFFIC_CORRIDOR", "ERSS_112"],
      contact: p.phone,
      lat: p.lat,
      lon: p.lon,
    })),
    ...cfg.ambulance_bases.map((a) => ({
      kind: "ambulance",
      badge: "108 Ambulance",
      title: a.callsign,
      sub: a.vehicle_type,
      meta: `Base GPS: ${a.lat.toFixed(4)}, ${a.lon.toFixed(4)}`,
      tags: ["ROUTE_SYNC_READY", "ALS_RESPONSE"],
      contact: "108",
      lat: a.lat,
      lon: a.lon,
    })),
  ];

  const q = state.dirSearch.trim().toLowerCase();
  const filtered = entries.filter((e) => {
    if (state.dirKind !== "all" && e.kind !== state.dirKind) return false;
    if (!q) return true;
    return `${e.title} ${e.sub} ${e.meta} ${e.tags.join(" ")}`.toLowerCase().includes(q);
  });

  grid.innerHTML = filtered
    .map(
      (e) => `
      <article class="dir-card ${e.kind} card-3d">
        <div class="agency-head">
          <div>
            <span class="pill ${e.kind === "fire" ? "pill-red" : e.kind === "hospital" ? "pill-green" : "pill-blue"}">${escapeHtml(e.badge)}</span>
            <h3 style="margin-top:6px;">${escapeHtml(e.title)}</h3>
          </div>
        </div>
        <div style="font-size:12px;font-weight:600;color:var(--text-body);">${escapeHtml(e.sub)}</div>
        <div style="font-size:11.5px;color:var(--text-muted);">${escapeHtml(e.meta)}</div>
        <div class="facility-tags">${e.tags.map((t) => `<span>${escapeHtml(t.replaceAll("_", " "))}</span>`).join("")}</div>
        <div class="dir-actions">
          <button class="btn-blue-outline dir-copy-btn" data-copy="${escapeHtml(e.title + " — " + e.contact)}" type="button">Copy Contact</button>
          <button class="btn-blue-soft dir-map-btn" data-lat="${e.lat}" data-lon="${e.lon}" type="button">Locate on Map</button>
        </div>
      </article>`
    )
    .join("");

  grid.querySelectorAll(".dir-copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy || "");
        showToast("Contact copied to clipboard.");
      } catch {
        showToast("Clipboard unavailable.", true);
      }
    });
  });

  grid.querySelectorAll(".dir-map-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const lat = Number(btn.dataset.lat);
      const lon = Number(btn.dataset.lon);
      switchLayer("routemap");
      setTimeout(() => {
        if (state.fullMap) state.fullMap.setView([lat, lon], 14);
      }, 120);
    });
  });
}

/* ============================================================================
   LAYER 5: HARDWARE & MULTI-LANGUAGE CONNECTORS
   ============================================================================ */
async function loadAndRenderHardwareMetrics() {
  try {
    state.metrics = await apiRequest("/api/v1/metrics");
  } catch {}
  const m = state.metrics;
  const rowsEl = document.getElementById("metrics-rows");
  if (m) {
    rowsEl.innerHTML = [
      `<div class="ctx-row"><span class="ctx-key">Server Uptime</span><span class="ctx-val">${m.uptime_seconds} s</span></div>`,
      `<div class="ctx-row"><span class="ctx-key">Consoles Connected in Room</span><span class="ctx-val">${m.connected_consoles}</span></div>`,
      `<div class="ctx-row"><span class="ctx-key">Total Corridor ICU / Trauma Beds</span><span class="ctx-val">${m.total_icu_beds} ICU / ${m.total_trauma_beds} Trauma</span></div>`,
      `<div class="ctx-row"><span class="ctx-key">Corridor Readiness</span><span class="ctx-val">${m.corridor_readiness_pct}%</span></div>`,
      `<div class="ctx-row"><span class="ctx-key">Operator Road Hazards Active</span><span class="ctx-val">${m.operator_hazards_count}</span> </div>`,
      `<div class="ctx-row"><span class="ctx-key">Duplicate ECU Retries Blocked</span><span class="ctx-val">${m.kpis.duplicate_retries_blocked} </span></div>`,
    ].join("");
  }

  const inc = getSelectedIncident();
  const insp = document.getElementById("raw-packet-inspector");
  insp.textContent = inc
    ? JSON.stringify({ ack_token: `ACK:${inc.incident_id}`, duplicate_count: inc.duplicate_count, raw_packet: inc.raw_packet }, null, 2)
    : "No packet selected yet. Waiting for genuine ESP32-S3 or LoRa gateway transmission.";

  document.getElementById("connector-code-view").textContent = CONNECTOR_SNIPPETS[state.connectorLang] || CONNECTOR_SNIPPETS.cpp;
}

/* ============================================================================
   LAYER 6: GLOBAL EMERGENCY MODELS
   ============================================================================ */
function renderGlobalModels() {
  const cardsEl = document.getElementById("global-models-cards");
  const previewEl = document.getElementById("global-export-preview");
  cardsEl.innerHTML = GLOBAL_MODELS.map(
    (m) => `
    <div class="model-card ${m.id === state.globalModel ? "active" : ""}">
      <h4>${escapeHtml(m.country)} · ${escapeHtml(m.standard)}</h4>
      <p>${escapeHtml(m.summary)}</p>
    </div>`
  ).join("");

  const inc = getSelectedIncident();
  if (!inc) {
    previewEl.textContent = `Selected Protocol: ${state.globalModel}\nAwaiting live ESP32-S3 telemetry packet to format protocol export.`;
    return;
  }

  const cp = inc.context_packet;
  const exportMap = {
    "IN-112": {
      standard: "INDIA ERSS-112 / 108 / IN865 LoRa",
      incident_id: inc.incident_id,
      gps: `${inc.lat}, ${inc.lon}`,
      fire_risk: inc.fire_risk_level,
      hospital: inc.dispatch.selected_hospital.name,
      routesync_eta_min: inc.dispatch.routesync.total_eta_min,
    },
    "EU-ECALL": {
      msd_version: 2,
      control_type: inc.trigger_source,
      vehicle_propulsion: cp.vehicle_and_hazards.propulsion.value,
      position_lat_lon: [inc.lat, inc.lon],
      number_of_passengers: cp.passengers_and_seats.occupant_count.value,
      timestamp_utc: inc.timestamp_utc,
    },
    "US-NG911": {
      protocol: "NENA-i3-Telemetry",
      incident_id: inc.incident_id,
      hazmat_erg_perimeter_m: inc.fire_risk_level.includes("FIRE") ? 150 : 60,
      peak_g: cp.impact_and_power.adxl372_peak_g.value,
      smartwatch_disclaimer: cp.smartwatch_biometrics.clinical_disclaimer,
    },
    "JP-DCALL": {
      system: "D-Call Net Compatible",
      impact_g: cp.impact_and_power.adxl372_peak_g.value,
      rollover: cp.impact_and_power.rollover_detected.value,
      trauma_center: inc.dispatch.selected_hospital.name,
    },
    "DE-ADAC": {
      rescue_sheet: "ADAC Vehicle Extraction Card",
      propulsion: cp.vehicle_and_hazards.propulsion.value,
      airbags: inc.active_protection.front_airbags.value,
      suppression_zones: Object.keys(inc.suppression.zones).map((k) => `${k}:${inc.suppression.zones[k].status}`),
    },
  };
  previewEl.textContent = JSON.stringify(exportMap[state.globalModel] || exportMap["IN-112"], null, 2);
}

/* ============================================================================
   ROOM MESSAGES & OVERVIEW RENDERING
   ============================================================================ */
function renderRoomMessages() {
  const listEl = document.getElementById("room-messages-list");
  document.getElementById("room-consoles-count").textContent = String(state.connectedConsoles || 1);
  if (!state.roomMessages.length) {
    listEl.innerHTML = `<div class="room-empty">Room connected — type below to broadcast to all open consoles.</div>`;
    return;
  }
  listEl.innerHTML = state.roomMessages
    .map(
      (m) => `
      <div class="room-msg">
        <div class="room-msg-head"><strong>${escapeHtml(m.sender)}</strong><span>${escapeHtml(m.timestamp_utc.slice(11, 19))}Z</span></div>
        <div>${escapeHtml(m.message)}</div>
      </div>`
    )
    .join("");
  listEl.scrollTop = listEl.scrollHeight;
}

function renderKPIs() {
  const k = state.kpis;
  document.getElementById("kpi-active-incidents").textContent = k.active_incidents ?? 0;
  document.getElementById("kpi-fire-alerts").textContent = k.fire_suppression_and_station_alerts ?? 0;
  document.getElementById("kpi-police-dispatches").textContent = k.police_dispatches ?? 0;
  document.getElementById("kpi-total-occupants").textContent = k.estimated_total_occupants ?? 0;
  document.getElementById("kpi-duplicates-blocked").textContent = k.duplicate_retries_blocked ?? 0;
  document.getElementById("kpi-hospitals-ready").textContent = k.hospitals_marked_ready ?? 0;
}

function renderQueue() {
  const queueEl = document.getElementById("incident-queue");
  const countPill = document.getElementById("queue-count-pill");
  countPill.textContent = String(state.incidents.length);

  if (!state.incidents.length) {
    const dict = (window.RESQNET_I18N && window.RESQNET_I18N[state.lang]) || window.RESQNET_I18N?.en || {};
    queueEl.innerHTML = `
      <div class="standby-state" id="queue-standby">
        <div class="radar-ring" aria-hidden="true"><div class="radar-core"></div></div>
        <h3 data-i18n="standby_title">${escapeHtml(dict.standby_title || "Listening for ESP32-S3 ECU Telemetry")}</h3>
        <p data-i18n="standby_desc">${escapeHtml(dict.standby_desc || "Connected to live room. Genuine crash, fire-risk, or SOS packets appear automatically.")}</p>
        <div class="standby-quick-links">
          <button class="btn-blue-soft js-jump-layer" data-target="routemap" type="button">Explore Safe Route Map</button>
          <button class="btn-outline-slate js-jump-layer" data-target="beds" type="button">Manage Hospital Beds</button>
        </div>
        <div class="standby-specs tech-only">
          <span>ADXL372 &plusmn;200g</span>
          <span>MPU6050 IMU</span>
          <span>MQ-2/MQ-5 Vapor</span>
          <span>DS18B20 Thermal</span>
          <span>YG1006 IR Flame</span>
          <span>NEO-M8N GNSS</span>
        </div>
      </div>`;
    queueEl.querySelectorAll(".js-jump-layer").forEach((b) => {
      b.addEventListener("click", () => switchLayer(b.dataset.target));
    });
    return;
  }

  const q = state.queueSearch.trim().toLowerCase();
  const list = state.incidents.filter((inc) => !q || `${inc.incident_id} ${inc.overall_severity} ${inc.device_id}`.toLowerCase().includes(q));
  const selected = getSelectedIncident();
  queueEl.innerHTML = list
    .map((inc) => {
      const isSelected = selected && inc.incident_id === selected.incident_id;
      const isHighFire = ["HIGH_FIRE_IGNITION_RISK", "CRITICAL_ACTIVE_FIRE"].includes(inc.fire_risk_level);
      const badgeCls = isHighFire ? "pill-red" : inc.fire_risk_level === "ELEVATED_OVERHEAT_RISK" ? "pill-amber" : "pill-green";
      const dupBadge = inc.duplicate_count > 0 ? `<span class="pill pill-amber">${inc.duplicate_count} blocked</span>` : "";
      const resBadge = inc.resolved ? `<span class="pill pill-muted">Resolved</span>` : "";
      return `
        <button class="incident-card ${isSelected ? "active" : ""}" data-incident-id="${escapeHtml(inc.incident_id)}">
          <div class="inc-card-top">
            <span class="inc-id">${escapeHtml(inc.incident_id)}</span>
            <span class="pill ${badgeCls}">${escapeHtml(friendlyRiskBadge(inc.fire_risk_level))}</span>
          </div>
          <div class="inc-severity">${escapeHtml(inc.overall_severity)}</div>
          <div class="inc-meta-row">
            <span class="pill pill-blue">${inc.transport_channel.includes("LORA") ? "LoRa Radio" : "4G Cellular"}</span>
            ${dupBadge} ${resBadge}
          </div>
        </button>`;
    })
    .join("");

  queueEl.querySelectorAll(".incident-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedId = btn.dataset.incidentId;
      state.carPhaseManual = false;
      renderAll();
    });
  });
}

function renderFireBanner(inc) {
  const banner = document.getElementById("fire-banner");
  const statusEl = document.getElementById("fire-banner-status");
  const badgeEl = document.getElementById("fire-risk-badge");
  const vaporValEl = document.getElementById("gauge-vapor-val");
  const vaporBarEl = document.getElementById("gauge-vapor-bar");
  const tempValEl = document.getElementById("gauge-temp-val");
  const tempBarEl = document.getElementById("gauge-temp-bar");
  const tempRiseEl = document.getElementById("gauge-temp-rise");
  const flameValEl = document.getElementById("gauge-flame-val");
  const flameBox = document.getElementById("flame-indicator-box");
  const flameText = document.getElementById("flame-indicator-text");

  if (!inc) {
    banner.dataset.risk = "STANDBY";
    statusEl.textContent = "All Systems Clear — Waiting for Vehicle Signal";
    badgeEl.textContent = "STANDBY";
    vaporValEl.textContent = "-- ppm";
    vaporBarEl.style.width = "0%";
    tempValEl.textContent = "-- °C";
    tempBarEl.style.width = "0%";
    tempRiseEl.textContent = "Rise: --";
    flameValEl.textContent = "STANDBY";
    flameBox.classList.remove("active");
    flameText.textContent = "No flame detected";
    if (window.setResQNet3DBackdropMode) window.setResQNet3DBackdropMode("normal");
    return;
  }

  const vh = inc.context_packet.vehicle_and_hazards;
  const risk = inc.fire_risk_level || "NORMAL";
  banner.dataset.risk = risk;
  badgeEl.textContent = friendlyRiskBadge(risk);
  if (window.setResQNet3DBackdropMode) {
    window.setResQNet3DBackdropMode(
      risk.includes("CRITICAL") || risk.includes("HIGH") ? "critical" : risk.includes("ELEVATED") ? "warn" : "normal"
    );
  }

  statusEl.textContent = {
    CRITICAL_ACTIVE_FIRE: "URGENT: Active Fire or Extreme Heat Detected!",
    HIGH_FIRE_IGNITION_RISK: "HIGH DANGER: Fuel Fumes & Heat — Suppression Ready",
    ELEVATED_OVERHEAT_RISK: "CAUTION: Engine Overheating or Fuel Vapor Rising",
    NORMAL: "Fire & Fuel Safety Check Normal",
  }[risk] || risk;

  const vapor = vh.fuel_vapor_ppm?.value;
  if (vapor !== null && vapor !== undefined) {
    vaporValEl.textContent = `${vapor} ppm`;
    vaporBarEl.style.width = `${Math.min(100, Math.round((Number(vapor) / 800) * 100))}%`;
    vaporBarEl.className = `gauge-fill ${vapor >= 650 ? "crit" : vapor >= 300 ? "warn" : ""}`;
  } else {
    vaporValEl.textContent = "N/A";
    vaporBarEl.style.width = "0%";
  }

  const tempDisplay = vh.ev_battery_temp_c?.value ?? vh.engine_temp_c?.value;
  if (tempDisplay !== null && tempDisplay !== undefined) {
    tempValEl.textContent = `${tempDisplay} °C`;
    tempBarEl.style.width = `${Math.min(100, Math.max(0, Math.round(((Number(tempDisplay) - 20) / 110) * 100)))}%`;
    tempBarEl.className = `gauge-fill ${tempDisplay >= 118 ? "crit" : tempDisplay >= 95 ? "warn" : ""}`;
  } else {
    tempValEl.textContent = "N/A";
    tempBarEl.style.width = "0%";
  }

  const rise = vh.temp_rise_10s_c?.value;
  tempRiseEl.textContent = rise !== null && rise !== undefined ? `Rise: ${rise >= 0 ? "+" : ""}${rise}°C` : "Rise: N/A";

  const flame = vh.ir_flame_detected?.value;
  if (flame === true) {
    flameValEl.textContent = "FIRE DETECTED";
    flameBox.classList.add("active");
    flameText.textContent = "Open flame detected!";
  } else if (flame === false) {
    flameValEl.textContent = "CLEAR";
    flameBox.classList.remove("active");
    flameText.textContent = "No open flame detected";
  } else {
    flameValEl.textContent = "N/A";
    flameBox.classList.remove("active");
    flameText.textContent = "Flame sensor not reported";
  }
}

function renderPipeline(inc) {
  const stage = inc ? Number(inc.pipeline_stage || 1) : 0;
  document.querySelectorAll(".pipeline-bar .pipe-step").forEach((step) => {
    const num = Number(step.dataset.stage);
    step.classList.remove("done", "current");
    if (stage > 0) {
      if (num < stage) step.classList.add("done");
      else if (num === stage) step.classList.add("current");
    }
  });
  document.querySelectorAll(".pipeline-bar .pipe-connector").forEach((conn, idx) => {
    conn.classList.toggle("active", stage > idx + 1);
  });
}

function renderProtectionAndSuppression(inc) {
  const evTag = document.getElementById("ap-evidence-tag");
  const frontEl = document.getElementById("ap-front-airbags");
  const sideEl = document.getElementById("ap-side-curtains");
  const beltEl = document.getElementById("ap-pretensioners");
  const zonesEl = document.getElementById("suppression-zones");
  const allBtn = document.getElementById("btn-trigger-all-zones");

  if (!inc) {
    evTag.textContent = "STANDBY";
    evTag.className = "evidence-tag ev-unavailable";
    frontEl.textContent = "Ready";
    sideEl.textContent = "Ready";
    beltEl.textContent = "Ready";
    allBtn.disabled = true;
    zonesEl.innerHTML = SUPPRESSION_ZONE_DEFAULTS.map(
      (z) => `
      <div class="zone-box">
        <div class="zone-head"><strong>${escapeHtml(z.label)}</strong><span class="pill pill-muted">Ready</span></div>
        <span class="zone-agent">${escapeHtml(z.agent_type)}</span>
      </div>`
    ).join("");
    return;
  }

  const ap = inc.active_protection;
  const frontCode = ap.front_airbags?.value || "STANDBY";
  const sideCode = ap.side_curtain_airbags?.value || "STANDBY";
  const beltCode = ap.seatbelt_pretensioners?.value || "STANDBY";
  const ev = ap.front_airbags?.evidence || "estimated";

  evTag.textContent = friendlyEvidenceLabel(ev);
  evTag.className = `evidence-tag ev-${ev}`;
  frontEl.textContent = friendlyAirbagLabel(frontCode);
  frontEl.className = `ap-state ${frontCode !== "STANDBY" ? "deployed" : ""}`;
  sideEl.textContent = friendlyAirbagLabel(sideCode);
  sideEl.className = `ap-state ${sideCode !== "STANDBY" ? "deployed" : ""}`;
  beltEl.textContent = friendlyAirbagLabel(beltCode);
  beltEl.className = `ap-state ${beltCode !== "STANDBY" ? "deployed" : ""}`;

  allBtn.disabled = false;
  allBtn.onclick = () => triggerSuppression(inc.incident_id, "all", "trigger");

  zonesEl.innerHTML = Object.values(inc.suppression.zones || {})
    .map((z) => {
      const isDischarged = z.status === "AUTO_DISCHARGED" || z.status === "MANUAL_DISCHARGED";
      const isExt = z.status === "CONFIRMED_EXTINGUISHED";
      const boxCls = isExt ? "extinguished" : isDischarged ? "discharged" : "";
      const pillCls = isExt ? "pill-green" : isDischarged ? "pill-red" : z.status === "ARMED" ? "pill-amber" : "pill-muted";
      return `
        <div class="zone-box ${boxCls}">
          <div class="zone-head">
            <strong>${escapeHtml(z.label)}</strong>
            <span class="pill ${pillCls}">${escapeHtml(friendlyZoneStatus(z.status))}</span>
          </div>
          <span class="zone-agent">${escapeHtml(z.agent_type)}</span>
          <div class="zone-actions">
            <button class="btn-xs warn" data-zone="${escapeHtml(z.zone_id)}" data-action="trigger" type="button">Spray Now</button>
            <button class="btn-xs" data-zone="${escapeHtml(z.zone_id)}" data-action="confirm" type="button">Fire Out</button>
          </div>
        </div>`;
    })
    .join("");

  zonesEl.querySelectorAll("button[data-zone]").forEach((btn) => {
    btn.addEventListener("click", () => triggerSuppression(inc.incident_id, btn.dataset.zone, btn.dataset.action));
  });
}

async function triggerSuppression(incidentId, zone, action) {
  try {
    const res = await apiRequest(`/api/v1/incidents/${encodeURIComponent(incidentId)}/suppression`, "POST", {
      zone,
      action,
      operator_id: "COMMAND-CONSOLE",
    });
    upsertIncident(res.incident);
    renderAll();
    showToast(`Fire extinguisher updated: ${zone.replace("_", " ")}`);
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderContextRow(label, fieldObj) {
  const m = formatMetric(fieldObj);
  return `
    <div class="ctx-row">
      <span class="ctx-key">${escapeHtml(label)}</span>
      <span class="ctx-val-wrap">
        <span class="ctx-val">${escapeHtml(m.text)}</span>
        ${evidencePill(m.evidence)}
      </span>
    </div>`;
}

function renderContextCards(inc) {
  const vehicleEl = document.getElementById("ctx-vehicle-rows");
  const passEl = document.getElementById("ctx-passengers-body");
  const watchEl = document.getElementById("ctx-watch-body");
  const dynEl = document.getElementById("ctx-dynamics-rows");

  if (!inc) {
    const empty = `<div class="empty-drawer-note">Waiting for live vehicle report.</div>`;
    vehicleEl.innerHTML = empty;
    passEl.innerHTML = empty;
    watchEl.innerHTML = empty;
    dynEl.innerHTML = empty;
    return;
  }

  const cp = inc.context_packet;
  const v = cp.vehicle_and_hazards;
  vehicleEl.innerHTML = [
    renderContextRow("Vehicle Type", v.vehicle_type),
    renderContextRow("Fuel / Power Type", v.propulsion),
    renderContextRow("Fuel Fumes", v.fuel_vapor_ppm),
    renderContextRow("Engine Heat", v.engine_temp_c),
    renderContextRow("EV Battery Heat", v.ev_battery_temp_c),
    renderContextRow("Flame Detected", v.ir_flame_detected),
  ].join("");

  const p = cp.passengers_and_seats;
  const seatTile = (s) => {
    let statusTxt = "Unknown";
    let cls = "";
    if (s.occupied === true) {
      statusTxt = s.evidence === "observed" ? "Person Seated" : "Likely Seated";
      cls = s.evidence === "observed" ? "occupied" : "estimated-occ";
    } else if (s.occupied === false) {
      statusTxt = "Empty";
    }
    return `
      <div class="seat-tile ${cls}">
        <span class="seat-name">${escapeHtml(s.label)}</span>
        <span class="seat-status">${statusTxt}</span>
        ${evidencePill(s.evidence)}
      </div>`;
  };

  passEl.innerHTML = `
    ${renderContextRow("Total People Inside", p.occupant_count)}
    <div class="seat-cabin">
      <div class="seat-row-front">${p.seats.slice(0, 2).map(seatTile).join("")}</div>
      <div class="seat-row-rear">${p.seats.slice(2, 5).map(seatTile).join("")}</div>
    </div>`;

  const w = cp.smartwatch_biometrics;
  watchEl.innerHTML = `
    <div class="ctx-rows">
      ${renderContextRow("Wearer Seat", w.wearer_seat)}
      ${renderContextRow("Heart Rate", w.pulse_bpm)}
      ${renderContextRow("Oxygen (SpO2)", w.spo2_pct)}
      ${renderContextRow("Blood Pressure", w.blood_pressure_mmhg)}
    </div>
    <div class="disclaimer-box">Health watch reading only — not a medical diagnosis.</div>`;

  const d = cp.impact_and_power;
  dynEl.innerHTML = [
    renderContextRow("Crash Force", d.adxl372_peak_g),
    renderContextRow("Car Tilt Angle", d.mpu6050_roll_deg),
    renderContextRow("Rollover Detected?", d.rollover_detected),
    renderContextRow("Speed", d.speed_kmph),
    renderContextRow("Main 12V Battery", d.vehicle_12v_present),
    renderContextRow("Backup Box Battery", d.ups_battery_v),
    renderContextRow("Connection", { value: String(d.transport_channel.value).includes("LORA") ? "LoRa Radio" : "4G Cellular", evidence: "observed" }),
  ].join("");
}

function renderRightDrawer(inc) {
  const firePoliceEl = document.getElementById("tab-fire-police");
  const hospitalsEl = document.getElementById("tab-hospitals");
  const auditEl = document.getElementById("tab-audit-log");

  if (!inc) {
    const cfg = state.corridorConfig;
    if (!cfg) return;
    firePoliceEl.innerHTML = `
      <div class="agency-card">
        <span class="section-eyebrow">STANDBY — FIRE &amp; RESCUE STATIONS</span>
        ${cfg.fire_stations.map((fs) => `<div class="ctx-row"><span class="ctx-key">${escapeHtml(fs.name)}</span><span class="pill pill- red">${escapeHtml(fs.phone)}</span></div>`).join("")}
      </div>
      <div class="agency-card">
        <span class="section-eyebrow">STANDBY — HIGHWAY POLICE POSTS</span>
        ${cfg.police_stations.map((ps) => `<div class="ctx-row"><span class="ctx-key">${escapeHtml(ps.name)}</span><span class="pill pill- blue">${escapeHtml(ps.phone)}</span></div>`).join("")}
      </div>`;
    hospitalsEl.innerHTML = cfg.hospitals
      .map(
        (h) => `
      <div class="hospital-card">
        <div class="agency-head">
          <div>
            <h4>${escapeHtml(h.name)}</h4>
            <div style="display:flex;gap:5px;margin-top:4px;flex-wrap:wrap;">
              <span class="pill pill-green">${escapeHtml(h.trauma_level)}</span>
              <span class="pill pill-amber">${escapeHtml(h.burn_level)}</span>
            </div>
          </div>
          <span class="ctx-val">ICU ${h.available_icu_beds} · Tr ${h.available_trauma_beds}</span>
        </div>
      </div>`
      )
      .join("");
    auditEl.innerHTML = `<div class="empty-drawer-note">No emergencies recorded yet. Field notes, dispatches, and blocked retries appear here live. </div>`;
    return;
  }

  const d = inc.dispatch;
  const fs = d.fire_station;
  const ps = d.police_station;

  firePoliceEl.innerHTML = `
    <div class="agency-card">
      <div class="agency-head">
        <div><span class="section-eyebrow">NEAREST FIRE &amp; HAZMAT</span><h4>${escapeHtml(fs.name)}</h4></div>
        <span class="pill pill-red">${fs.distance_km} km · ~${fs.eta_min}m</span>
      </div>
      <div class="ctx-rows">
        <div class="ctx-row"><span class="ctx-key">Time (UTC)</span><span class="ctx-val">${escapeHtml(inc.timestamp_utc)}</span></div>
        <div class="ctx-row"><span class="ctx-key">Exact GPS</span><a class="ctx-val" href="${escapeHtml(fs.maps_url)}" target="_blank" rel="noopener">Open Google Maps &nearr;</a></div>
      </div>
      <pre class="alert-pre">${escapeHtml(fs.alert_message)}</pre>
      <button class="btn-blue-outline copy-alert-btn" data-copy="${escapeHtml(fs.alert_message)}" type="button">Copy Fire Alert</button>
    </div>

    <div class="agency-card">
      <div class="agency-head">
        <div><span class="section-eyebrow">NEAREST HIGHWAY POLICE</span><h4>${escapeHtml(ps.name)}</h4></div>
        <span class="pill pill-blue">${ps.distance_km} km · ~${ps.eta_min}m</span>
      </div>
      <pre class="alert-pre">${escapeHtml(ps.alert_message)}</pre>
      <button class="btn-blue-outline copy-alert-btn" data-copy="${escapeHtml(ps.alert_message)}" type="button">Copy Police Alert</button>
    </div>

    <div class="agency-card">
      <span class="section-eyebrow">RESPONDER FIELD NOTES &amp; CLOSURE</span>
      <form id="field-note-form" class="room-chat-form">
        <input type="text" id="field-note-input" placeholder="Add field update to log..." required />
        <button class="btn-blue-primary" type="submit">Add</button>
      </form>
      <button class="btn-blue-soft" id="btn-resolve-incident" type="button" ${inc.resolved ? "disabled" : ""}>
        ${inc.resolved ? "Incident Closed & Archived" : "Mark Incident Resolved"}
      </button>
    </div>`;

  firePoliceEl.querySelectorAll(".copy-alert-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy || "");
        showToast("Alert copied.");
      } catch {
        showToast("Clipboard unavailable.", true);
      }
    });
  });

  document.getElementById("field-note-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("field-note-input");
    const txt = input.value.trim();
    if (!txt) return;
    try {
      const res = await apiRequest(`/api/v1/incidents/${encodeURIComponent(inc.incident_id)}/notes`, "POST", {
        author: "ROOM-OPERATOR",
        note: txt,
      });
      upsertIncident(res.incident);
      input.value = "";
      renderAll();
      showToast("Field note added.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById("btn-resolve-incident").addEventListener("click", async () => {
    try {
      const res = await apiRequest(`/api/v1/incidents/${encodeURIComponent(inc.incident_id)}/resolve`, "POST", {
        actor: "ROOM-OPERATOR",
      });
      upsertIncident(res.incident);
      renderAll();
      showToast(`Incident ${inc.incident_id} marked resolved.`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  const currIdx = HOSPITAL_STEPS.findIndex((s) => s.key === inc.hospital_state);
  hospitalsEl.innerHTML = `
    <div class="agency-card">
      <div class="agency-head">
        <div><span class="section-eyebrow">HOSPITAL READINESS CHECKLIST</span><h4>${escapeHtml(d.selected_hospital.name)}</h4></div>
        <span class="pill pill-green">${escapeHtml(inc.hospital_state.replaceAll("_", " "))}</span>
      </div>
      <div class="ctx-row"><span class="ctx-key">Total Arrival</span><span class="ctx-val">${d.routesync.total_eta_min} min</span></div>
      <div class="lifecycle-steps">
        ${HOSPITAL_STEPS.map((st, idx) => {
          const isDone = idx <= currIdx;
          const isNext = idx === currIdx + 1;
          return `
            <div class="lifecycle-step ${isDone ? "done" : ""}">
              <span>${escapeHtml(st.label)}</span>
              ${isDone ? `<span class="pill pill-green">Done</span>` : `<button class="btn-xs hosp-step-btn" data-state="${st.key}" ${isNext ? "" : "disabled"} type="button">Confirm</button>`}
            </div>`;
        }).join("")}
      </div>
    </div>
    ${d.hospitals_ranked
      .map((h) => {
        const isSel = h.id === inc.selected_hospital_id;
        return `
          <div class="hospital-card ${isSel ? "selected" : ""}">
            <div class="agency-head">
              <div><h4>${escapeHtml(h.name)}</h4><span class="pill pill-green">${escapeHtml(h.trauma_level)}</span></div>
              <span class="ctx-val">${h.distance_km} km · ~${h.eta_min}m</span>
            </div>
            <div class="ctx-row"><span class="ctx-key">Beds</span><span class="ctx-val">ICU ${h.available_icu_beds} · Tr ${h.available_trauma_beds} </span></div>
            ${isSel ? `<span class="pill pill-blue" style="align-self:flex-start;">Primary Receiving Hospital</span>` : `<button class="btn-blue- primary reroute-btn" data-hosp-id="${escapeHtml(h.id)}" type="button">Switch Hospital &amp; Update Route</button>`}
          </div>`;
      })
      .join("")}`;

  hospitalsEl.querySelectorAll(".hosp-step-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const res = await apiRequest(`/api/v1/incidents/${encodeURIComponent(inc.incident_id)}/hospital-state`, "POST", {
          state: btn.dataset.state,
          actor: "HOSPITAL-DESK",
        });
        upsertIncident(res.incident);
        renderAll();
        showToast(`Hospital updated: ${btn.dataset.state.replaceAll("_", " ")}`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  hospitalsEl.querySelectorAll(".reroute-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const res = await apiRequest(`/api/v1/incidents/${encodeURIComponent(inc.incident_id)}/reroute`, "POST", {
          hospital_id: btn.dataset.hospId,
        });
        upsertIncident(res.incident);
        renderAll();
        showToast("Hospital switched and route updated.");
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  auditEl.innerHTML = (inc.audit_log || [])
    .map(
      (a) => `
      <div class="audit-item ${a.event_type === "DUPLICATE_RETRY_SUPPRESSED" ? "dup" : ""}">
        <div class="audit-top"><span>${escapeHtml(a.channel.replaceAll("_", " "))}</span><span>${escapeHtml(a.timestamp_utc)}</span></div>
        <strong>${escapeHtml(a.target)} — ${escapeHtml(a.status.replaceAll("_", " "))}</strong>
        <span>${escapeHtml(a.detail)}</span>
      </div>`
    )
    .join("");
}

function renderCenterHeader(inc) {
  const titleEl = document.getElementById("center-incident-title");
  const subEl = document.getElementById("center-incident-subtitle");
  const badgesEl = document.getElementById("center-header-badges");
  const handoverBtn = document.getElementById("btn-open-handover");

  if (!inc) {
    titleEl.textContent = "Command Overview — Ready & Monitoring";
    subEl.textContent = "Connected to live room. Inspect the 3D car safety stages, safe road map, or hospital beds anytime.";
    badgesEl.innerHTML = "";
    handoverBtn.disabled = true;
    return;
  }
  handoverBtn.disabled = false;
  titleEl.textContent = `${inc.incident_id} · ${inc.overall_severity}`;
  subEl.textContent = `Unit: ${inc.device_id} | UTC: ${inc.timestamp_utc}`;
  badgesEl.innerHTML = `
    <span class="pill pill-blue">${inc.transport_channel.includes("LORA") ? "LoRa Radio" : "4G Cellular"}</span>
    <span class="pill pill-green">ACK Confirmed</span>
    ${inc.duplicate_count > 0 ? `<span class="pill pill-amber">${inc.duplicate_count} Retries Blocked</span>` : ""}
  `;
}

function openHandoverModal() {
  const inc = getSelectedIncident();
  if (!inc) return;
  const d = inc.dispatch;
  const cp = inc.context_packet;
  const summaryText =
    `RESQNET EMERGENCY HANDOVER SHEET\n` +
    `Incident ID: ${inc.incident_id} | UTC: ${inc.timestamp_utc}\n` +
    `Severity: ${inc.overall_severity} | Fire: ${friendlyRiskBadge(inc.fire_risk_level)}\n` +
    `GPS: ${inc.lat.toFixed(6)}, ${inc.lon.toFixed(6)} (${d.maps_url})\n` +
    `Occupants: ${cp.passengers_and_seats.occupant_count.value} (${cp.passengers_and_seats.occupant_count.evidence})\n` +
    `Fire: ${d.fire_station.name} (${d.fire_station.distance_km} km / ${d.fire_station.eta_min}m)\n` +
    `Police: ${d.police_station.name} (${d.police_station.distance_km} km / ${d.police_station.eta_min}m)\n` +
    `Hospital: ${d.selected_hospital.name} (${inc.hospital_state}) — ETA ${d.routesync.total_eta_min}m\n`;
  document.getElementById("handover-modal-body").innerHTML = `<pre class="alert-pre" id="handover-summary-pre">${escapeHtml(summaryText)}</pre>`;
  document.getElementById("handover-modal").hidden = false;
}

function renderTwinSensorMatrix(inc) {
  const el = document.getElementById("twin-sensor-matrix");
  if (!el) return;
  const rows = [
    ["ADXL372 High-G SPI", inc ? `${inc.context_packet.impact_and_power.adxl372_peak_g.value ?? "N/A"} g` : "Armed (±200g)"],
    ["MPU6050 6-Axis I2C", inc ? `${inc.context_packet.impact_and_power.mpu6050_roll_deg.value ?? 0}° roll` : "Armed (0x68)"],
    ["MQ-2/MQ-5 Vapor ADC", inc ? `${inc.context_packet.vehicle_and_hazards.fuel_vapor_ppm.value ?? "N/A"} ppm` : "Baseline"],
    ["DS18B20 1-Wire Probe", inc ? `${inc.context_packet.vehicle_and_hazards.engine_temp_c.value ?? "N/A"} °C` : "Nominal"],
    ["YG1006 IR Flame GPIO33", inc ? (inc.context_packet.vehicle_and_hazards.ir_flame_detected.value ? "FLAME!" : "Clear") : "Clear"],
    ["NEO-M8N GNSS UART1", inc ? `${inc.lat.toFixed(5)}, ${inc.lon.toFixed(5)}` : "Fix Ready"],
    ["SIM7600G-H 4G LTE", "HTTP + SMS Ready"],
    ["SX1262 LoRa 866 MHz", "IN865 Fallback Ready"],
    ["MicroSD Store-Forward", "Deduplication Armed"],
    ["1S Li-Ion UPS Rail", inc ? `${inc.context_packet.impact_and_power.ups_battery_v.value ?? "N/A"} V` : "Charged"],
  ];
  el.innerHTML = rows
    .map(([k, v]) => `<div class="ctx-row"><span class="ctx-key">${escapeHtml(k)}</span><span class="ctx-val">${escapeHtml(v)}</span></div>`)
    .join("");
}

function renderOperationsDeck() {
  const matrixEl = document.getElementById("ops-readiness-matrix");
  const timelineEl = document.getElementById("ops-unified-timeline");
  if (!matrixEl || !timelineEl || !state.corridorConfig) return;
  const cfg = state.corridorConfig;
  const totalIcu = cfg.hospitals.reduce((a, h) => a + Number(h.available_icu_beds || 0), 0);
  const totalTr = cfg.hospitals.reduce((a, h) => a + Number(h.available_trauma_beds || 0), 0);
  const avoidCount = (cfg.corridor_advisories?.avoid_zones?.length || 0) + state.operatorHazards.length;

  matrixEl.innerHTML = `
    <div class="ops-tile card-3d"><span>Fire &amp; Hazmat Stations</span><strong>${cfg.fire_stations.length}</strong><small>Foam &amp; rescue armed</small></div>
    <div class="ops-tile card-3d"><span>Highway Police Posts</span><strong>${cfg.police_stations.length}</strong><small>ERSS-112 corridor ready</small></div>
    <div class="ops-tile green card-3d"><span>Available ICU / Trauma Beds</span><strong>${totalIcu} / ${totalTr}</strong><small>Across ${cfg.hospitals.length} hospitals</small></div>
    <div class="ops-tile red card-3d"><span>Active Red Avoid Zones</span><strong>${avoidCount}</strong><small>Plotted on live map</small></div>
    <div class="ops-tile card-3d"><span>108 Ambulance Bases</span><strong>${cfg.ambulance_bases.length}</strong><small>RouteSync A/B ready</small> </div>
    <div class="ops-tile green card-3d"><span>Room Consoles Synced</span><strong>${state.connectedConsoles}</strong><small>Live SSE broadcast</small></div>
  `;

  const events = [];
  state.roomMessages.forEach((m) => {
    events.push({ time: m.timestamp_utc, title: `Room Broadcast · ${m.sender}`, detail: m.message, kind: "room" });
  });
  state.incidents.forEach((inc) => {
    (inc.audit_log || []).slice(0, 6).forEach((a) => {
      events.push({ time: a.timestamp_utc, title: `${inc.incident_id} · ${a.event_type}`, detail: a.detail, kind: a.event_type.includes("DUP") ? "dup" : "inc" });
    });
  });
  events.sort((a, b) => String(b.time).localeCompare(String(a.time)));

  timelineEl.innerHTML = events.length
    ? events
        .slice(0, 20)
        .map(
          (ev) => `
        <div class="audit-item ${ev.kind === "dup" ? "dup" : ""}">
          <div class="audit-top"><span>${escapeHtml(ev.title)}</span><span>${escapeHtml(ev.time)}</span></div>
          <span>${escapeHtml(ev.detail)}</span>
        </div>`
        )
        .join("")
    : `<div class="empty-drawer-note">No operational events yet. Room broadcasts and live ECU dispatches appear chronologically here.</div>`;
}

function renderAll() {
  const inc = getSelectedIncident();
  renderKPIs();
  renderQueue();
  renderRoomMessages();
  renderCenterHeader(inc);

  if (inc && !state.carPhaseManual) {
    const anyFoam = Object.values(inc.suppression.zones || {}).some((z) => z.status.includes("DISCHARGED"));
    const phase = anyFoam ? "foam" : inc.hospital_state === "PATIENT_HANDOVER" ? "rescue" : inc.active_protection.front_airbags?.value !== "STANDBY" ? "airbags" : "impact";
    setCarStagePhase(phase, inc);
  } else {
    setCarStagePhase(state.carPhase, inc);
  }

  renderFireBanner(inc);
  renderPipeline(inc);
  renderProtectionAndSuppression(inc);
  renderOverviewMap(inc);
  renderContextCards(inc);
  renderRightDrawer(inc);
  if (state.activeLayer === "routemap") syncFullMap();
  if (state.activeLayer === "beds") renderHospitalBedsDesk();
  if (state.activeLayer === "hardware") loadAndRenderHardwareMetrics();
  if (state.activeLayer === "guide") renderGlobalModels();
  if (state.activeLayer === "twin") renderTwinSensorMatrix(inc);
  if (state.activeLayer === "ops") renderOperationsDeck();
}

function bindEvents() {
  document.querySelectorAll(".layer-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchLayer(btn.dataset.layer));
  });

  document.getElementById("btn-expand-map").addEventListener("click", () => switchLayer("routemap"));

  document.querySelectorAll("#car-phase-pills .phase-btn, #twin-phase-dock .phase-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.carPhaseManual = true;
      setCarStagePhase(btn.dataset.phase, getSelectedIncident());
    });
  });

  document.getElementById("btn-car-explode")?.addEventListener("click", (e) => {
    ensureOverviewCar3D();
    if (!state.overviewCar3D) return;
    const next = !state.overviewCar3D.exploded;
    state.overviewCar3D.setExploded(next);
    e.currentTarget.classList.toggle("active", next);
  });

  document.getElementById("btn-car-labels")?.addEventListener("click", (e) => {
    ensureOverviewCar3D();
    if (!state.overviewCar3D) return;
    const next = !state.overviewCar3D.showLabels;
    state.overviewCar3D.setShowLabels(next);
    e.currentTarget.classList.toggle("active", next);
  });

  document.getElementById("btn-car-reset")?.addEventListener("click", () => {
    if (state.overviewCar3D) {
      state.overviewCar3D.setExploded(false);
      state.overviewCar3D.setCameraPreset("iso");
      document.getElementById("btn-car-explode")?.classList.remove("active");
    }
  });

  document.querySelectorAll(".twin-cam-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      ensureTwinCar3D();
      if (state.twinCar3D) state.twinCar3D.setCameraPreset(btn.dataset.cam);
    });
  });

  document.getElementById("btn-twin-explode")?.addEventListener("click", (e) => {
    ensureTwinCar3D();
    if (!state.twinCar3D) return;
    const next = !state.twinCar3D.exploded;
    state.twinCar3D.setExploded(next);
    e.currentTarget.textContent = next ? "Assemble 3D Layers" : "Explode 3D Layers";
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => {
        b.classList.remove("active");
        b.setAttribute("aria-selected", "false");
      });
      document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      btn.setAttribute("aria-selected", "true");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
      state.activeTab = btn.dataset.tab;
    });
  });

  document.getElementById("lang-select").addEventListener("change", (e) => applyLanguage(e.target.value));
  document.getElementById("transition-style-select").addEventListener("change", (e) => {
    state.fxMode = e.target.value;
    switchLayer(state.activeLayer);
  });
  document.getElementById("toggle-tech-details").addEventListener("change", (e) => {
    document.body.classList.toggle("show-tech", e.target.checked);
  });

  document.getElementById("btn-sound-toggle").addEventListener("click", (e) => {
    state.soundEnabled = !state.soundEnabled;
    e.currentTarget.classList.toggle("sound-on", state.soundEnabled);
    document.getElementById("sound-toggle-label").textContent = state.soundEnabled ? "Sound: On" : "Sound: Off";
  });

  document.getElementById("queue-search-input").addEventListener("input", (e) => {
    state.queueSearch = e.target.value;
    renderQueue();
  });

  document.getElementById("room-chat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const inp = document.getElementById("room-chat-input");
    const msg = inp.value.trim();
    if (!msg) return;
    try {
      const res = await apiRequest("/api/v1/room/messages", "POST", { sender: "Control Desk", message: msg });
      state.roomMessages = res.messages || state.roomMessages;
      inp.value = "";
      renderRoomMessages();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById("btn-compute-route").addEventListener("click", computeStaticPlannedRoute);
  ["chk-layer-safe", "chk-layer-avoid", "chk-layer-fire", "chk-layer-police", "chk-layer-hospitals"].forEach((id) => {
    document.getElementById(id).addEventListener("change", () => syncFullMap());
  });

  document.getElementById("hazard-report-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = document.getElementById("haz-title").value.trim();
    const reason = document.getElementById("haz-reason").value.trim();
    const lat = Number(document.getElementById("haz-lat").value);
    const lon = Number(document.getElementById("haz-lon").value);
    const radius_m = Number(document.getElementById("haz-radius").value || 350);
    try {
      const res = await apiRequest("/api/v1/hazards", "POST", { title, reason, lat, lon, radius_m });
      state.operatorHazards = res.operator_hazards || [];
      document.getElementById("hazard-report-form").reset();
      document.getElementById("haz-radius").value = "350";
      renderAvoidZonesList();
      renderOverviewMap(getSelectedIncident());
      syncFullMap();
      showToast("Red Avoid Zone pinned and synced to room.");
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById("dir-search").addEventListener("input", (e) => {
    state.dirSearch = e.target.value;
    renderDirectory();
  });

  document.querySelectorAll("#dir-filter-pills .filter-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#dir-filter-pills .filter-pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.dirKind = btn.dataset.kind;
      renderDirectory();
    });
  });

  document.querySelectorAll("#connector-tabs .filter-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#connector-tabs .filter-pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.connectorLang = btn.dataset.lang;
      loadAndRenderHardwareMetrics();
    });
  });

  document.getElementById("btn-refresh-metrics").addEventListener("click", loadAndRenderHardwareMetrics);
  document.getElementById("global-model-select").addEventListener("change", (e) => {
    state.globalModel = e.target.value;
    renderGlobalModels();
  });

  document.getElementById("btn-open-handover").addEventListener("click", openHandoverModal);
  document.getElementById("btn-close-handover").addEventListener("click", () => {
    document.getElementById("handover-modal").hidden = true;
  });
  document.getElementById("btn-copy-handover").addEventListener("click", async () => {
    const txt = document.getElementById("handover-summary-pre")?.textContent || "";
    try {
      await navigator.clipboard.writeText(txt);
      showToast("Summary copied.");
    } catch {
      showToast("Clipboard unavailable.", true);
    }
  });
  document.getElementById("btn-print-handover").addEventListener("click", () => window.print());
}

function connectSSE() {
  const indicator = document.getElementById("stream-indicator");
  const statusTxt = document.getElementById("stream-status-text");
  const source = new EventSource("/api/v1/stream");

  source.addEventListener("open", () => {
    indicator.dataset.state = "live";
    statusTxt.textContent = "Live & Connected";
  });

  source.addEventListener("snapshot", (evt) => {
    const payload = JSON.parse(evt.data);
    state.incidents = payload.incidents || [];
    state.kpis = payload.kpis || state.kpis;
    state.operatorHazards = payload.operator_hazards || state.operatorHazards;
    if (payload.hospitals && state.corridorConfig) state.corridorConfig.hospitals = payload.hospitals;
    state.roomMessages = payload.room_messages || state.roomMessages;
    state.connectedConsoles = payload.connected_consoles || 1;
    indicator.dataset.state = "live";
    statusTxt.textContent = "Live & Connected";
    renderAll();
  });

  source.addEventListener("incident_created", (evt) => {
    const payload = JSON.parse(evt.data);
    upsertIncident(payload.incident);
    state.selectedId = payload.incident.incident_id;
    state.carPhaseManual = false;
    if (payload.kpis) state.kpis = payload.kpis;
    renderAll();
    playAlertChime();
    showToast(`Emergency Alert Received: ${payload.incident.incident_id}`);
  });

  source.addEventListener("incident_updated", (evt) => {
    const payload = JSON.parse(evt.data);
    upsertIncident(payload.incident);
    if (payload.kpis) state.kpis = payload.kpis;
    renderAll();
  });

  source.addEventListener("hazards_updated", (evt) => {
    const payload = JSON.parse(evt.data);
    state.operatorHazards = payload.operator_hazards || [];
    renderAvoidZonesList();
    renderOverviewMap(getSelectedIncident());
    if (state.activeLayer === "routemap") syncFullMap();
  });

  source.addEventListener("hospitals_updated", (evt) => {
    const payload = JSON.parse(evt.data);
    if (state.corridorConfig && payload.hospitals) {
      state.corridorConfig.hospitals = payload.hospitals;
      renderDirectory();
      if (state.activeLayer === "beds") renderHospitalBedsDesk();
    }
  });

  source.addEventListener("room_message", (evt) => {
    const payload = JSON.parse(evt.data);
    state.roomMessages = payload.messages || state.roomMessages;
    renderRoomMessages();
  });

  source.addEventListener("error", () => {
    indicator.dataset.state = "error";
    statusTxt.textContent = "Reconnecting...";
  });
}

async function bootstrap() {
  startUtcClock();
  bindEvents();
  applyLanguage("en");

  try {
    const [cfgRes, incRes] = await Promise.all([
      apiRequest("/api/v1/config"),
      apiRequest("/api/v1/incidents"),
    ]);
    state.corridorConfig = cfgRes;
    state.operatorHazards = cfgRes.operator_hazards || [];
    document.getElementById("corridor-name").textContent = cfgRes.corridor?.name || "Corridor Ready";
    populateRoutePlannerOptions();
    renderDirectory();
    renderGlobalModels();
    state.incidents = incRes.incidents || [];
    state.kpis = incRes.kpis || state.kpis;
    renderAll();
  } catch {
    showToast("Failed to load corridor configuration.", true);
  }

  connectSSE();
}

document.addEventListener("DOMContentLoaded", bootstrap);
