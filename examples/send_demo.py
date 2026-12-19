"""Send a synthetic incident to a localhost-only ResQNet demo server."""
import http.client
import json
import time

packet = {
    'incident_id': 'DEMO-LOCAL-01',
    'device_id': 'SIMULATED-DEMO',
    'gnss': {'fix_valid': True, 'lat': 20.40, 'lon': 85.84},
}
for label in ('First submission', 'Duplicate retry'):
    connection = http.client.HTTPConnection('127.0.0.1', 8080, timeout=20)
    try:
        connection.request('POST', '/api/v1/telemetry/incident', json.dumps(packet),
                           {'Content-Type': 'application/json'})
        response = connection.getresponse()
        data = json.loads(response.read())
        print(f"{label}: HTTP {response.status}, status={data.get('status')}, "
              f"deduplicated={data.get('deduplicated')}")
    finally:
        connection.close()
    time.sleep(2)
