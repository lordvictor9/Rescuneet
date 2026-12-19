"""Local, synthetic benchmark. No external routing or operational integrations."""
from __future__ import annotations

import argparse
import http.client
import json
import math
import statistics
import sys
import tempfile
import threading
import time
import urllib.error
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from server import create_server


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--count', type=int, default=25)
    args = parser.parse_args()
    if not 1 <= args.count <= 500:
        parser.error('--count must be between 1 and 500')

    with tempfile.TemporaryDirectory() as temp, patch(
        'dispatch.urllib.request.urlopen', side_effect=urllib.error.URLError('offline benchmark')
    ):
        server, _ = create_server(host='127.0.0.1', port=0,
                                  config_path=ROOT / 'config.json', db_path=Path(temp) / 'bench.db')
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        port = server.server_address[1]

        def request(payload: dict) -> tuple[int, dict]:
            conn = http.client.HTTPConnection('127.0.0.1', port, timeout=15)
            try:
                conn.request('POST', '/api/v1/telemetry/incident',
                             body=json.dumps(payload), headers={'Content-Type': 'application/json'})
                response = conn.getresponse()
                return response.status, json.loads(response.read())
            finally:
                conn.close()

        try:
            timings, created, duplicates = [], 0, 0
            for i in range(args.count):
                packet = {'incident_id': f'BENCH-{i:04d}', 'device_id': 'SIM-DEVICE',
                          'gnss': {'fix_valid': True, 'lat': 20.40, 'lon': 85.84}}
                start = time.perf_counter()
                status, data = request(packet)
                timings.append((time.perf_counter() - start) * 1000)
                created += status == 201
                status, data = request(packet)
                duplicates += status == 200 and data.get('deduplicated') is True
            missing_id, _ = request({'gnss': {'lat': 20.40, 'lon': 85.84}})
            missing_location, _ = request({'incident_id': 'BENCH-NO-LOCATION'})
            ordered = sorted(timings)
            result = {'conditions': 'localhost, sequential JSON, temporary SQLite, external routing forced offline',
                      'requests_per_case': args.count, 'new_incidents_201': created,
                      'duplicate_retries_200': duplicates,
                      'new_request_median_ms': round(statistics.median(timings), 2),
                      'new_request_p95_ms': round(ordered[math.ceil(0.95 * len(ordered)) - 1], 2),
                      'missing_id_http_status': missing_id,
                      'missing_coordinates_http_status': missing_location}
            print(json.dumps(result, indent=2))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


if __name__ == '__main__':
    main()
