"""Run a local, synthetic ResQNet review scenario in an isolated database."""

import argparse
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--once", action="store_true", help="Exit after the checks")
    args = parser.parse_args()

    # Keep routing deterministic and prevent calls to external routing services.
    with tempfile.TemporaryDirectory(prefix="resqnet-review-") as temp, patch(
        "dispatch.urllib.request.urlopen", side_effect=URLError("offline demo")
    ):
        server, _ = create_server(
            host="127.0.0.1", port=args.port, config_path=ROOT / "config.json",
            db_path=Path(temp) / "review.db",
        )
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        port = server.server_address[1]

        def post(path, payload):
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
            try:
                conn.request("POST", path, json.dumps(payload),
                             {"Content-Type": "application/json"})
                response = conn.getresponse()
                return response.status, json.loads(response.read())
            finally:
                conn.close()

        try:
            packet = {
                "incident_id": "REVIEW-NH16-01",
                "device_id": "SYNTHETIC-REVIEW",
                "gnss": {"fix_valid": True, "lat": 20.40, "lon": 85.84},
            }
            path = "/api/v1/telemetry/incident"
            code, first = post(path, packet)
            assert code == 201 and first.get("status") == "ACK", (code, first)
            print(f"PASS  New incident: HTTP {code}, {first['ack_token']}", flush=True)
            code, retry = post(path, packet)
            assert code == 200 and retry.get("deduplicated") is True, (code, retry)
            print(f"PASS  Retry: HTTP {code}, deduplicated", flush=True)
            code, _ = post(path, {"incident_id": "REVIEW-MISSING-LOCATION"})
            assert code == 400, code
            print(f"PASS  Missing location: HTTP {code}, rejected", flush=True)
            code, _ = post("/api/v1/incidents/REVIEW-NH16-01/hospital-state",
                           {"state": "MARKED_READY"})
            assert code == 409, code
            print(f"PASS  Invalid readiness jump: HTTP {code}, rejected", flush=True)
            code, state = post("/api/v1/incidents/REVIEW-NH16-01/hospital-state",
                               {"state": "ACKNOWLEDGED"})
            assert code == 200 and state["incident"]["hospital_state"] == "ACKNOWLEDGED"
            print("PASS  Hospital workflow: ACKNOWLEDGED", flush=True)
            print(f"Local console: http://127.0.0.1:{port}", flush=True)
            print("Synthetic data only. Routing uses offline estimates.", flush=True)
            if not args.once:
                print("Press Ctrl+C to stop and remove the temporary database.", flush=True)
                threading.Event().wait()
        except KeyboardInterrupt:
            pass
        finally:
            server.shutdown()
            server.server_close()
            worker.join(timeout=2)


if __name__ == "__main__":
    main()
