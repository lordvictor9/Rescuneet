"""Automated integration tests for ResQNet backend & static UI invariants."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

from server import create_server


class ResQNetIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmpdir.name) / "test_resqnet.db"
        self.server, self.app = create_server(
            host="127.0.0.1",
            port=0,
            config_path=ROOT_DIR / "config.json",
            db_path=self.db_path,
        )
        self.port = self.server.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self._thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self._thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self._tmpdir.cleanup()

    def _req(self, method: str, path: str, body: dict | str | None = None) -> tuple[int, dict]:
        data = None
        headers = {}
        if isinstance(body, dict):
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        elif isinstance(body, str):
            data = body.encode("utf-8")
            headers["Content-Type"] = "text/plain"
        req = urllib.request.Request(f"{self.base_url}{path}", data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_empty_standby_and_no_dummy_incidents(self) -> None:
        status, data = self._req("GET", "/api/v1/incidents")
        self.assertEqual(status, 200)
        self.assertEqual(data["incidents"], [])
        self.assertEqual(data["kpis"]["active_incidents"], 0)

    def test_ingest_deduplicate_suppression_hospital_lifecycle_and_reroute(self) -> None:
        packet = {
            "incident_id": "INC-TEST0001",
            "device_id": "RESQNET-UNIT-001",
            "timestamp_utc": "2026-12-15T17:20:00Z",
            "trigger_source": "AUTO_CRASH_HAZARD_FUSION",
            "overall_severity": "LEVEL-1 SEVERE (HIGH-G / FIRE IGNITION RISK)",
            "vehicle_profile": {
                "vehicle_type": "Passenger Sedan (5-Seater)",
                "propulsion": "Petrol / CNG Dual-Fuel",
            },
            "adxl372_peak_g": 18.4,
            "mpu6050_roll_deg": 52.1,
            "mpu6050_pitch_deg": 11.4,
            "fire_fuel_telemetry": {
                "fuel_vapor_ppm": 710.0,
                "engine_temp_c": 109.2,
                "temp_rise_10s_c": 7.5,
                "ir_flame_detected": False,
                "fire_risk_level": "HIGH_FIRE_IGNITION_RISK",
            },
            "gnss": {
                "fix_valid": True,
                "lat": 20.5024,
                "lon": 85.8165,
                "hdop": 1.1,
                "speed_kmph": 74.5,
            },
            "seat_occupancy": {
                "driver": {"occupied": True, "seatbelt_fastened": True},
                "front_passenger": {"occupied": True, "seatbelt_fastened": True},
                "rear_left": {"occupied": False},
                "rear_center": {"occupied": False},
                "rear_right": {"occupied": False},
            },
            "power": {
                "vehicle_12v_present": False,
                "ups_battery_v": 3.92,
            },
        }

        # 1. Initial ingestion
        status, res = self._req("POST", "/api/v1/telemetry/incident", packet)
        self.assertEqual(status, 201)
        self.assertEqual(res["status"], "ACK")
        self.assertEqual(res["ack_token"], "ACK:INC-TEST0001")
        self.assertFalse(res["deduplicated"])
        inc = res["incident"]
        self.assertEqual(inc["estimated_occupants"], 2)
        self.assertEqual(inc["context_packet"]["smartwatch_biometrics"]["pulse_bpm"]["evidence"], "unavailable")
        self.assertEqual(inc["context_packet"]["smartwatch_biometrics"]["pulse_bpm"]["value"], "UNAVAILABLE")
        self.assertIn("clinical diagnosis", inc["context_packet"]["smartwatch_biometrics"]["clinical_disclaimer"].lower())
        self.assertEqual(inc["active_protection"]["front_airbags"]["value"], "STAGE_2_FULL_ADAPTIVE")
        self.assertEqual(inc["hospital_state"], "DELIVERED")

        # 2. Store-and-forward deduplication
        status2, res2 = self._req("POST", "/api/v1/telemetry/incident", packet)
        self.assertEqual(status2, 200)
        self.assertEqual(res2["status"], "ACK")
        self.assertTrue(res2["deduplicated"])
        self.assertEqual(res2["duplicate_count"], 1)

        # 3. Suppression control
        s_code, s_res = self._req(
            "POST",
            "/api/v1/incidents/INC-TEST0001/suppression",
            {"zone": "engine_bay", "action": "trigger", "operator_id": "OP-9"},
        )
        self.assertEqual(s_code, 200)
        self.assertEqual(s_res["incident"]["suppression"]["zones"]["engine_bay"]["status"], "MANUAL_DISCHARGED")

        s_all, s_all_res = self._req(
            "POST",
            "/api/v1/incidents/INC-TEST0001/suppression",
            {"zone": "all", "action": "confirm", "operator_id": "OP-9"},
        )
        self.assertEqual(s_all, 200)
        for z in s_all_res["incident"]["suppression"]["zones"].values():
            self.assertEqual(z["status"], "CONFIRMED_EXTINGUISHED")

        # 4. Strict hospital state progression
        bad_code, _ = self._req(
            "POST",
            "/api/v1/incidents/INC-TEST0001/hospital-state",
            {"state": "MARKED_READY"},
        )
        self.assertEqual(bad_code, 409)

        for next_state in ("ACKNOWLEDGED", "ACCEPTED", "MARKED_READY", "PATIENT_HANDOVER"):
            code, h_res = self._req(
                "POST",
                "/api/v1/incidents/INC-TEST0001/hospital-state",
                {"state": next_state},
            )
            self.assertEqual(code, 200)
            self.assertEqual(h_res["incident"]["hospital_state"], next_state)

        # 5. Reroute hospital
        r_code, r_res = self._req(
            "POST",
            "/api/v1/incidents/INC-TEST0001/reroute",
            {"hospital_id": "HOSP-AIIMS"},
        )
        self.assertEqual(r_code, 200)
        self.assertEqual(r_res["incident"]["selected_hospital_id"], "HOSP-AIIMS")
        self.assertEqual(r_res["incident"]["hospital_state"], "DELIVERED")

    def test_lora_compact_frame_ingestion(self) -> None:
        frame = "RQ|INC-LORA0099|2026-12-15T17:25:00Z|20.491000,85.821000|LEVEL-1 CRITICAL|CRITICAL_ACTIVE_FIRE|680ppm|121C|FLAME:1"
        status, res = self._req("POST", "/api/v1/telemetry/incident", frame)
        self.assertEqual(status, 201)
        self.assertEqual(res["ack_token"], "ACK:INC-LORA0099")
        self.assertEqual(res["incident"]["transport_channel"], "SX1262_LORA")
        self.assertEqual(res["incident"]["suppression"]["zones"]["engine_bay"]["status"], "AUTO_DISCHARGED")

    def test_sse_stream_and_smartwatch_vitals(self) -> None:
        with urllib.request.urlopen(f"{self.base_url}/api/v1/stream", timeout=5) as stream_resp:
            self.assertEqual(stream_resp.status, 200)
            self.assertIn("text/event-stream", stream_resp.headers.get("Content-Type", ""))
            first_line = stream_resp.readline().decode("utf-8").strip()
            self.assertEqual(first_line, "event: snapshot")

        packet = {
            "incident_id": "INC-BLE0002",
            "device_id": "RESQNET-UNIT-002",
            "timestamp_utc": "2026-12-15T17:28:00Z",
            "gnss": {"fix_valid": True, "lat": 20.4700, "lon": 85.8600, "hdop": 0.9, "speed_kmph": 50.0},
            "smartwatch_vitals": {"wearer_seat": "driver", "pulse_bpm": 112, "spo2_pct": 96, "systolic_bp": 138, "diastolic_bp": 86},
        }
        status, res = self._req("POST", "/api/v1/telemetry/incident", packet)
        self.assertEqual(status, 201)
        watch = res["incident"]["context_packet"]["smartwatch_biometrics"]
        self.assertTrue(watch["wearable_connected"])
        self.assertEqual(watch["pulse_bpm"]["evidence"], "observed")
        self.assertEqual(watch["blood_pressure_mmhg"]["value"], "138/86")
        self.assertIn("not a clinical medical diagnosis", watch["clinical_disclaimer"].lower())

    def test_route_and_corridor_advisories_static_usability(self) -> None:
        cfg_code, cfg = self._req("GET", "/api/v1/config")
        self.assertEqual(cfg_code, 200)
        self.assertTrue(len(cfg.get("corridor_advisories", {}).get("avoid_zones", [])) >= 1)

        r_code, route = self._req(
            "GET",
            "/api/v1/route?from_lat=20.4792&from_lon=85.8624&to_lat=20.4718&to_lon=85.8879",
        )
        self.assertEqual(r_code, 200)
        self.assertIn("geometry", route)
        self.assertGreaterEqual(len(route["geometry"]), 2)
        self.assertIn("steps", route)
        self.assertGreater(route["distance_km"], 0)

    def test_hazards_hospital_beds_room_notes_and_metrics(self) -> None:
        # 1. Persistent road hazard create + delete
        h_code, h_res = self._req(
            "POST",
            "/api/v1/hazards",
            {
                "title": "Test Bridge Closure",
                "reason": "Waterlogging on west approach",
                "lat": 20.481,
                "lon": 85.881,
                "radius_m": 400,
            },
        )
        self.assertEqual(h_code, 201)
        haz_id = h_res["hazard"]["hazard_id"]
        self.assertEqual(len(h_res["operator_hazards"]), 1)

        del_req = urllib.request.Request(f"{self.base_url}/api/v1/hazards/{haz_id}", method="DELETE")
        with urllib.request.urlopen(del_req, timeout=5) as del_resp:
            self.assertEqual(del_resp.status, 200)
            del_data = json.loads(del_resp.read().decode("utf-8"))
            self.assertEqual(del_data["operator_hazards"], [])

        # 2. Persistent hospital bed capacity update
        b_code, b_res = self._req(
            "POST",
            "/api/v1/hospitals/HOSP-SCB/beds",
            {"available_icu_beds": 9, "available_trauma_beds": 15},
        )
        self.assertEqual(b_code, 200)
        scb = next(h for h in b_res["hospitals"] if h["id"] == "HOSP-SCB")
        self.assertEqual(scb["available_icu_beds"], 9)

        # 3. Live room message + metrics
        m_code, m_res = self._req("POST", "/api/v1/room/messages", {"sender": "Desk", "message": "Corridor clear"})
        self.assertEqual(m_code, 201)
        self.assertEqual(len(m_res["messages"]), 1)

        met_code, met = self._req("GET", "/api/v1/metrics")
        self.assertEqual(met_code, 200)
        self.assertIn("corridor_readiness_pct", met)

    def test_frontend_contains_no_simulator_or_fake_controls(self) -> None:
        html = (ROOT_DIR / "static" / "index.html").read_text(encoding="utf-8")
        js = (ROOT_DIR / "static" / "js" / "app.js").read_text(encoding="utf-8")
        combined = (html + "\n" + js).lower()
        for forbidden in ("simulate", "inject scenario", "test demo", "simulate_crash"):
            self.assertNotIn(forbidden, combined)
        self.assertIn("Listening for ESP32-S3 ECU Telemetry", html)


if __name__ == "__main__":
    unittest.main(verbosity=2)
