// Browser adapter contract checks using Node's built-in test tools.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
function createDemo() {
  const storage = new Map();
  const window = { addEventListener() {}, fetch: globalThis.fetch, EventSource: class {} };
  const context = vm.createContext({
    window, location: { href: "https://example.org/Rescuneet/", origin: "https://example.org", reload() {} },
    sessionStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) },
    URL, Response, EventTarget, Event, MessageEvent, setTimeout, Date, console,
  });
  vm.runInContext(fs.readFileSync(path.join(root, "demo/fixture.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "demo/adapter.js"), "utf8"), context);
  return window;
}

test("loads the source console fixture and records local workflow changes", async () => {
  const w = createDemo();
  const get = async p => (await w.fetch(p)).json();
  const post = (p, data) => w.fetch(p, { method: "POST", body: JSON.stringify(data) });
  const config = await get("/api/v1/config");
  const snapshot = await get("/api/v1/incidents");
  assert.ok(config.hospitals.length > 0);
  const incident = snapshot.incidents[0];
  assert.equal(incident.incident_id, "DEMO-NH16-001");
  const base = "/api/v1/incidents/" + incident.incident_id;
  assert.equal((await post(base + "/hospital-state", { state: "MARKED_READY" })).status, 409);
  const ack = await post(base + "/hospital-state", { state: "ACKNOWLEDGED" });
  assert.equal((await ack.json()).incident.hospital_state, "ACKNOWLEDGED");
  assert.equal((await post(base + "/notes", { note: "Synthetic review note" })).status, 200);
  assert.equal((await post(base + "/suppression", {})).status, 403);
  assert.equal((await post("/api/v1/room/messages", { message: "Demo message" })).status, 200);
  assert.equal((await get("/api/v1/room/messages")).messages[0].message, "Demo message");
});

test("emits a local snapshot and estimates routes", async () => {
  const w = createDemo();
  const stream = new w.EventSource("/api/v1/stream");
  const snapshot = await new Promise(resolve => stream.addEventListener("snapshot", e => resolve(JSON.parse(e.data))));
  assert.equal(snapshot.incidents.length, 1);
  stream.close();
  const route = await (await w.fetch("/api/v1/route?from_lat=20.4&from_lon=85.8&to_lat=20.5&to_lon=85.9")).json();
  assert.equal(route.source, "demo_estimate");
  assert.equal(route.geometry.length, 3);
});
