/* Browser-only adapter for the recovered console. No real services are contacted. */
(() => {
  "use strict";
  const copy = (x) => JSON.parse(JSON.stringify(x));
  const initial = window.RESQNET_DEMO_FIXTURE;
  const listeners = new Set();
  const storageKey = "resqnet-browser-demo-v1";
  let store = copy(initial);
  store.messages = [];
  try {
    const saved = sessionStorage.getItem(storageKey);
    if (saved) store = JSON.parse(saved);
  } catch {}
  const save = () => { try { sessionStorage.setItem(storageKey, JSON.stringify(store)); } catch {} };
  const now = () => new Date().toISOString();
  const kpis = () => store.snapshot.kpis;
  const snapshot = () => ({
    incidents: store.snapshot.incidents, kpis: kpis(),
    operator_hazards: store.config.operator_hazards,
    hospitals: store.config.hospitals, room_messages: store.messages,
    connected_consoles: 1, server_utc: now(),
  });
  function emit(type, payload) {
    for (const source of listeners) source.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(payload) }));
  }
  function changed(type, payload) { save(); emit(type, payload); }
  function response(data, status = 200) {
    return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  }
  function audit(inc, type, detail) {
    inc.updated_at_utc = now();
    inc.audit_log.unshift({ timestamp_utc: now(), channel: "BROWSER_DEMO",
      event_type: type, target: "Demo operator", status: "RECORDED", detail });
  }
  function updateIncident(inc, type, detail) {
    audit(inc, type, detail);
    changed("incident_updated", { incident: inc, kpis: kpis() });
    return response({ status: "OK", incident: inc });
  }
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, options = {}) => {
    const raw = typeof input === "string" ? input : input.url;
    const url = new URL(raw, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/v1/")) return nativeFetch(input, options);
    const path = url.pathname;
    const method = (options.method || "GET").toUpperCase();
    let body = {};
    try { if (options.body) body = JSON.parse(options.body); }
    catch { return response({ error: "Invalid JSON." }, 400); }
    if (method === "GET") {
      if (path === "/api/v1/config") return response(store.config);
      if (path === "/api/v1/incidents") return response(store.snapshot);
      if (path === "/api/v1/metrics") return response({ ...store.metrics, kpis: kpis(),
        operator_hazards_count: store.config.operator_hazards.length });
      if (path === "/api/v1/hazards") return response({ operator_hazards: store.config.operator_hazards });
      if (path === "/api/v1/room/messages") return response({ messages: store.messages, connected_consoles: 1 });
      if (path === "/api/v1/route") {
        const [a,b,c,d] = ["from_lat","from_lon","to_lat","to_lon"].map(k => Number(url.searchParams.get(k)));
        if (![a,b,c,d].every(Number.isFinite)) return response({ error: "Invalid coordinates." }, 400);
        const km = Math.round(Math.hypot((c-a)*111, (d-b)*111*Math.cos(a*Math.PI/180))*1.24*100)/100;
        const minutes = Math.round(km/58*60*10)/10;
        return response({ source: "demo_estimate", distance_km: km, duration_min: minutes,
          geometry: [[a,b],[(a+c)/2,(b+d)/2],[c,d]],
          steps: [{ instruction: "Illustrative route estimate", distance_m: Math.round(km*1000), duration_min: minutes }] });
      }
      const match = path.match(/^\/api\/v1\/incidents\/([^/]+)$/);
      if (match) {
        const inc = store.snapshot.incidents.find(i => i.incident_id === decodeURIComponent(match[1]));
        return inc ? response({ incident: inc }) : response({ error: "Incident not found." }, 404);
      }
    }
    const match = path.match(/^\/api\/v1\/incidents\/([^/]+)\/(.+)$/);
    if (method === "POST" && match) {
      const inc = store.snapshot.incidents.find(i => i.incident_id === decodeURIComponent(match[1]));
      if (!inc) return response({ error: "Incident not found." }, 404);
      if (match[2] === "hospital-state") {
        const steps = ["DELIVERED","ACKNOWLEDGED","ACCEPTED","MARKED_READY","PATIENT_HANDOVER"];
        if (steps.indexOf(body.state) !== steps.indexOf(inc.hospital_state)+1)
          return response({ error: "Complete the next readiness step first." }, 409);
        inc.hospital_state = body.state;
        return updateIncident(inc, "HOSPITAL_STATE", "Demo readiness updated to " + body.state);
      }
      if (match[2] === "notes") {
        if (!String(body.note || "").trim()) return response({ error: "Note is required." }, 400);
        return updateIncident(inc, "FIELD_NOTE", String(body.note));
      }
      if (match[2] === "resolve") {
        inc.resolved = true;
        kpis().active_incidents = store.snapshot.incidents.filter(i => !i.resolved).length;
        return updateIncident(inc, "RESOLVED", "Demo incident marked resolved.");
      }
      if (match[2] === "reroute") {
        const hospital = inc.dispatch.hospitals_ranked.find(h => h.id === body.hospital_id);
        if (!hospital) return response({ error: "Unknown hospital." }, 400);
        inc.selected_hospital_id = hospital.id;
        inc.dispatch.selected_hospital = copy(hospital);
        inc.hospital_state = "DELIVERED";
        inc.dispatch.routesync.total_eta_min = hospital.eta_min;
        return updateIncident(inc, "REROUTE", "Demo receiving hospital changed.");
      }
      if (match[2] === "suppression") {
        return response({ error: "Equipment actions are unavailable in the browser demo." }, 403);
      }
    }
    if (method === "POST" && path === "/api/v1/room/messages") {
      if (!String(body.message || "").trim()) return response({ error: "Message is required." }, 400);
      store.messages.push({ sender: String(body.sender || "Control Desk"), message: String(body.message), timestamp_utc: now() });
      changed("room_message", { messages: store.messages });
      return response({ messages: store.messages });
    }
    const beds = path.match(/^\/api\/v1\/hospitals\/([^/]+)\/beds$/);
    if (method === "POST" && beds) {
      const h = store.config.hospitals.find(x => x.id === decodeURIComponent(beds[1]));
      if (!h) return response({ error: "Hospital not found." }, 404);
      for (const key of ["available_icu_beds","available_trauma_beds"]) {
        if (!Number.isInteger(body[key]) || body[key] < 0 || body[key] > 200)
          return response({ error: "Enter a bed count between 0 and 200." }, 400);
      }
      Object.assign(h, { available_icu_beds: body.available_icu_beds, available_trauma_beds: body.available_trauma_beds });
      changed("hospitals_updated", { hospitals: store.config.hospitals });
      return response({ hospitals: store.config.hospitals });
    }
    if (method === "POST" && path === "/api/v1/hazards") {
      const h = { ...body, hazard_id: "DEMO-" + Date.now() };
      store.config.operator_hazards.push(h);
      changed("hazards_updated", { operator_hazards: store.config.operator_hazards });
      return response({ hazard: h, operator_hazards: store.config.operator_hazards }, 201);
    }
    const hazard = path.match(/^\/api\/v1\/hazards\/([^/]+)$/);
    if (method === "DELETE" && hazard) {
      store.config.operator_hazards = store.config.operator_hazards.filter(h => h.hazard_id !== decodeURIComponent(hazard[1]));
      changed("hazards_updated", { operator_hazards: store.config.operator_hazards });
      return response({ operator_hazards: store.config.operator_hazards });
    }
    return response({ error: "This action is unavailable in the browser demo." }, 404);
  };
  const NativeEventSource = window.EventSource;
  window.EventSource = class extends EventTarget {
    constructor(url, options) {
      super();
      if (String(url) !== "/api/v1/stream") return new NativeEventSource(url, options);
      listeners.add(this);
      setTimeout(() => {
        if (!listeners.has(this)) return;
        this.dispatchEvent(new Event("open"));
        this.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(snapshot()) }));
      }, 0);
    }
    close() { listeners.delete(this); }
  };
  window.addEventListener("DOMContentLoaded", () => {
    document.getElementById("reset-browser-demo")?.addEventListener("click", () => {
      try { sessionStorage.removeItem(storageKey); } catch {}
      location.reload();
    });
  });
})();
