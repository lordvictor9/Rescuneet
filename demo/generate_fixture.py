"""Generate browser-demo fixtures from the local ResQNet service using synthetic data."""
import http.client
import json
import sys
import tempfile
import threading
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from server import create_server

with tempfile.TemporaryDirectory() as temp, patch(
    "dispatch.urllib.request.urlopen", side_effect=URLError("offline demo")
):
    server, _ = create_server(host="127.0.0.1", port=0,
                              config_path=ROOT / "config.json", db_path=Path(temp) / "demo.db")
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def request(method, path, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", server.server_address[1], timeout=20)
        try:
            conn.request(method, path, json.dumps(body) if body is not None else None,
                         {"Content-Type": "application/json"})
            response = conn.getresponse()
            data = json.loads(response.read())
            if response.status >= 400:
                raise RuntimeError((response.status, data))
            return data
        finally:
            conn.close()

    try:
        packet = {
            "incident_id": "DEMO-NH16-001", "device_id": "DEMO-UNIT-01",
            "timestamp_utc": "2026-12-19T10:15:00Z",
            "trigger_source": "SYNTHETIC_DEMO", "overall_severity": "DEMO INCIDENT",
            "vehicle_profile": {"vehicle_type": "Passenger sedan", "propulsion": "Petrol"},
            "gnss": {"fix_valid": True, "lat": 20.5024, "lon": 85.8165,
                     "speed_kmph": 48.0},
            "seat_occupancy": {"driver": {"occupied": True},
                               "front_passenger": {"occupied": True}},
        }
        request("POST", "/api/v1/telemetry/incident", packet)
        request("POST", "/api/v1/telemetry/incident", packet)
        config = request("GET", "/api/v1/config")
        snapshot = request("GET", "/api/v1/incidents")
        metrics = request("GET", "/api/v1/metrics")
        fixture = {"config": config, "snapshot": snapshot, "metrics": metrics}
        target = ROOT / "demo" / "fixture.js"
        target.write_text("window.RESQNET_DEMO_FIXTURE = " +
                          json.dumps(fixture, ensure_ascii=True, separators=(",", ":")) +
                          ";\n", encoding="utf-8")
        print("Wrote", target)
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)
