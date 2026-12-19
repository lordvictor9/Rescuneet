# ResQNet 3D

**Road Safety – 3D Crash Intelligence and Emergency Response Platform**

[Open the public project overview](https://lordvictor9.github.io/Rescuneet/) · [Browse source code](https://github.com/lordvictor9/Rescuneet)

ResQNet is a hackathon prototype for turning vehicle incident signals into a shared view for emergency-response coordination. It combines a Python and SQLite backend with a browser command console, a 3D vehicle view, and live incident updates.

![Concept illustration of a vehicle, road incident and response hub](assets/resqnet-overview.svg)

## Project overview

After a road incident, responders may need to reconcile location, vehicle information, and receiving-facility readiness. ResQNet explores a single workspace for reviewing those details and recording coordination decisions.

## Prototype features

- Accepts JSON incident telemetry and compact gateway frames.
- Stores incidents in SQLite and deduplicates repeated incident IDs.
- Streams updates to the command console using Server-Sent Events.
- Presents a 3D vehicle view, corridor map, and coordination workflows.
- Includes hospital readiness, incident notes, route estimates, and optional gateway relay examples.

## Run locally

Use Python 3.10 or newer and a modern browser. From the repository root, run the following commands in PowerShell.

```powershell
$env:RESQNET_HOST = '127.0.0.1'
$env:RESQNET_PORT = '8080'
python server.py
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). The Python backend uses the standard library and SQLite. Stop the server with `Ctrl+C`.

The console references local Leaflet and Three.js assets under `static/vendor/`. These libraries were absent from the supplied package. Add compatible, trusted releases and their license notices at the paths referenced by `static/index.html` before using map and 3D features. Until then, those views may be unavailable.

## Verify

```bash
python -m unittest discover -s tests -v
```

The integration suite uses a temporary local server and database. Seven tests passed during preparation of this repository.

## Source layout

```text
config.json                 Demo corridor and response configuration
server.py                   HTTP server and event stream
db.py                       SQLite persistence
dispatch.py                 Incident and coordination logic
static/index.html           Command console
static/css/styles.css       Console styles
static/js/                  Console, 3D views and translations
connectors/                 Optional PHP and Node.js gateway relays
tests/test_resqnet.py         Integration tests
assets/resqnet-overview.svg  Concept illustration
index.html                  Public project overview for GitHub Pages
```

## API overview

| Method | Route | Purpose |
| --- | --- | --- |
| POST | `/api/v1/telemetry/incident` | Receive an incident packet |
| GET | `/api/v1/incidents` | Retrieve incidents and summary metrics |
| GET | `/api/v1/stream` | Subscribe to live updates |
| GET | `/api/v1/config` | Read corridor configuration |
| POST | `/api/v1/incidents/{incident_id}/hospital-state` | Update hospital workflow state |
| POST | `/api/v1/incidents/{incident_id}/reroute` | Recalculate a receiving-facility assignment |
| POST | `/api/v1/incidents/{incident_id}/suppression` | Record an operator status update |

## Configuration and safety

`config.json` contains demonstration corridor data. Contact numbers and external webhook destinations have been cleared for public sharing. Review all locations and thresholds before adapting the prototype. The optional connectors take their endpoint from `RESQNET_ENDPOINT`.

**Demonstration only.** This project is not certified for emergency dispatch, medical triage, vehicle control, or fire suppression. Operator authentication is disabled in the supplied configuration. Keep the server on localhost, use synthetic data, and do not connect it to real response systems or safety-critical hardware. Production deployment would require independent engineering, security, clinical, and regulatory review.

## Source provenance

The Python backend files were supplied directly. The frontend, connectors, and tests were recovered from the supplied source PDF. Damaged Hindi and Odia translation entries use English fallback, as do affected Arabic entries. Review these translations and recovered files against the original source before release.

## Reviewer walkthrough

1. Read the architecture and run the integration tests.
2. Start the server on localhost and open the command console.
3. Review the incident workflow using synthetic test data. The console starts in standby without fabricated incidents.
4. Inspect `server.py`, `db.py`, and `dispatch.py` for the backend flow.

The public overview is available through GitHub Pages when enabled. The interactive command console requires the local Python server.
