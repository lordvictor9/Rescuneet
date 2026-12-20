<div align="center">

# ResQNet 3D

### Road Safety Intelligence & Emergency Response

**A shared view of the crash. A clearer path to coordinated care.**

[![Live demo](https://img.shields.io/badge/Live_demo-Open_console-087F8C?style=for-the-badge)](https://lordvictor9.github.io/Rescuneet/)
[![Demo video](https://img.shields.io/badge/Demo_video-Watch-334155?style=for-the-badge)](https://drive.google.com/file/d/1xUNmaTxUtEwvLWk4Kn2NaHmtqtJYtZSD/view?usp=drivesdk)
[![Pitch deck](https://img.shields.io/badge/Pitch-PDF-334155?style=for-the-badge)](docs/ResQNet-Pitch.pdf)

**Road Safety Hackathon 2027** · Emergency Care that Saves Crash Victims

</div>

![ResQNet concept illustration showing a road incident and connected response locations](assets/resqnet-overview.svg)

## The idea

After a crash, a control-room operator needs a reliable location, a usable incident record and a way to follow the receiving hospital’s readiness. **ResQNet** brings these tasks into one review workspace, combining telemetry intake, a 3D vehicle view, maps and an auditable coordination workflow.

The working prototype runs a Python and SQLite backend locally. The public console is an interactive, synthetic demonstration. Vehicle protection hardware and rural radio coverage remain proposals requiring validation.

### Review in two minutes

| Start here | What to look for |
| --- | --- |
| [Interactive console](https://lordvictor9.github.io/Rescuneet/) | Explore the sample incident, map, 3D view and hospital workspace. Use **Reset demo** to restore the sample. |
| [Demo video](https://drive.google.com/file/d/1xUNmaTxUtEwvLWk4Kn2NaHmtqtJYtZSD/view?usp=drivesdk) | Watch the product walkthrough. |
| [Reviewer brief](docs/judge-brief.md) | Review the scenario, evidence and limits. |
| [Pitch deck](docs/ResQNet-Pitch.pdf) · [Idea brief](docs/ResQNet-Idea.pdf) | Review the proposal and pilot plan. |
| `python examples/judge_demo.py` | Run the isolated backend scenario with a temporary database. |

The public console uses synthetic data in the browser. It does not connect to emergency services, vehicle equipment or the Python backend.

## 1. Theme

**Emergency Care that Saves Crash Victims** is the primary fit among the [hackathon’s three themes](https://coers.iitm.ac.in/road-safety-hackathon-2027/). ResQNet focuses on the information handover between incident detection, response coordination and receiving-facility readiness. The proposed highway and rural corridor also provides a setting for exploring connectivity constraints.

## 2. Problem definition

Following a road crash, responders may need to assemble location, incident context and hospital readiness from separate sources. Missing information and repeated reports can complicate the handover. ResQNet explores how a shared, auditable incident record can support human coordination.

## 3. Road users and place

The illustrative setting is the NH-16 Cuttack–Bhubaneswar corridor in Odisha and nearby rural links. Vehicle occupants, motorcyclists and pedestrians may need timely assistance after a crash. The current intake models vehicle-originated reports, so people without a reporting device may be missed. Corridor facilities and capacities are sample configuration and have not been validated by local agencies.

## 4. Proposed solution

ResQNet accepts incident reports, stores them in SQLite, identifies retries and streams updates to the operator console. The console brings together incident context, a 3D vehicle view, map information, route estimates and hospital readiness updates. An operator can review the record and document coordination steps.

The eight console areas cover the command center, vehicle and route map, hospital beds, rescue directory, hardware and gateways, global models and guide, 3D virtual twin, and operations deck.

## 5. Novelty

### A crash signal is only the beginning — the integration is the novelty

Four connected ideas span in-vehicle protection, rural reach and response coordination. The status column distinguishes the software available here from proposed hardware.

| Area | Concept | Current status |
| --- | --- | --- |
| **01 · Multi-zone fire protection** | Proposed monitoring and protection for the engine, fuel tank, EV battery and cabin. | **Proposed.** No certified suppression hardware is included. |
| **02 · Smart occupant safety** | Proposed occupant-aware airbags and pretensioners, with seat count and optional wearable context. | **Proposed.** The console can display supplied or estimated context. |
| **03 · Coordinated responder alerts** | A shared record of time, location and severity for fire, police, ambulance and hospital coordination. | **Software workflow available.** Live agency notifications require authorised integrations. |
| **04 · RuralConnect + RouteSync** | Proposed LTE/LoRa store-and-forward with acknowledgements, alongside two ambulance route views. | **Software intake and route estimates available.** Device queuing, radio compliance and field coverage remain unverified. |

Evidence labels distinguish observed, estimated and unavailable information. The prototype does not guarantee alert delivery or response times.

### How it compares

This is a qualitative comparison of typical approaches. Capabilities vary by product and deployment.

| Capability | Phone crash detection | Basic GPS / SOS | EU 112 eCall | ResQNet |
| --- | --- | --- | --- | --- |
| Reporting | Compatible phone or watch | Device or manual input | In-vehicle system | Vehicle or gateway report |
| Context | Location and crash alert, depending on product | Usually location or distress signal | Standardised minimum data set | Extensible context with evidence labels |
| Rural communications | Depends on coverage | Depends on coverage | Cellular emergency calling | LTE/LoRa concept, field coverage unverified |
| Coordination | Emergency services or contacts | Configured contact or service | Emergency call centre | Multi-agency workflow and hospital state tracking |

Reference points include [Apple Crash Detection](https://support.apple.com/en-md/104959), [European Commission eCall](https://transport.ec.europa.eu/transport-themes/smart-mobility/road/its-directive-and-action-plan/interoperable-eu-wide-ecall_en) and [LoRa Alliance regional parameters](https://lora-alliance.org/wp-content/uploads/2021/05/RP-2-1.0.3.pdf). The proposed India radio band requires local compliance review.

## 6. Road safety impact

The target is faster, more consistent post-crash coordination. In a supervised pilot, compare matched scenarios with the existing process and measure

- Time from incident receipt to operator acknowledgement
- Time to receiving-facility readiness confirmation
- Duplicate records, missing locations and false alerts
- Failures and adverse outcomes reviewed with responders

No reduction in injuries or deaths has been demonstrated. The local tests below measure software behaviour.

## 7. Evidence

India’s Ministry of Road Transport and Highways reported **487,707 road accidents, 177,175 deaths and 471,441 injuries** in 2024. These national police-reported figures establish the scale of the problem. [Road Accidents in India 2024](https://morth.gov.in/backend/documents/uploaded/Road%20Accidents%20in%20India%20-%202024.pdf)

WHO estimated **1.19 million road traffic deaths worldwide** in 2021. [WHO Global Status Report on Road Safety 2023](https://www.who.int/publications/b/68866)

### Reproducible software results

A local run on **20 December 2026** used synthetic reports, temporary SQLite and offline routing. Results vary by machine.

| Check | Result | Conditions |
| --- | --- | --- |
| Integration suite | **7/7 passed** | Local HTTP and temporary database |
| New incident intake | **25/25 accepted** | Sequential JSON requests |
| Duplicate retries | **25/25 deduplicated** | Same incident ID submitted again |
| Intake latency | **61.94 ms median · 108.42 ms p95** | 25 localhost requests |
| Missing ID or coordinates | **HTTP 400** | Incomplete reports rejected |
| Out-of-order hospital readiness | **HTTP 409** | Invalid state change rejected in the review scenario |

### Where it fails or remains untested

- Missing location prevents intake. Bad sensor data, unsupported devices or network loss can prevent or distort an alert.
- Real crashes, night and rain conditions, rural radio coverage and clinical outcomes have not been field-tested.
- Offline routes are estimates and may cross inaccessible roads. Live capacity and travel times require authorised feeds.
- The public demo is browser-only. The local server has authentication disabled in the supplied configuration and should stay on localhost.
- No crash-detection sensitivity, specificity or emergency response improvement has been established.

## 8. Feasibility and rough cost

An engineering team could begin a supervised pilot with an authorised control room, hospital representatives and road-safety partners. Start with synthetic reports on an existing laptop. Review privacy, security, clinical safety, legal requirements and connectivity before any field use.

| Item | Indicative cost | Basis |
| --- | ---: | --- |
| Python, SQLite and browser | ₹0 incremental licence cost | Existing computer assumed |
| Optional ESP32-S3 development board | About ₹600 | [Retail reference](https://robobazar.in/product/esp32-s3-devkit-n16r8-development-board/) |
| Optional GNSS and communications modules | ₹900–₹2,500 | Planning allowance |
| Power supply, enclosure and cabling | ₹500–₹1,500 | Planning allowance |
| Small bench prototype | **About ₹2,000–₹6,000** | Rounded estimate with contingency |

Estimates exclude staff time, vehicle integration, connectivity plans, hosting, certification and maintenance. Obtain current quotes before purchasing. The schematic and firmware described by the team are not included in this software package.

## Architecture

```text
Synthetic client / vehicle gateway
              |
          HTTP intake
              |
     Python incident service
          /            \
    SQLite store      SSE updates
                          |
                   Browser console
```

| Component | Responsibility |
| --- | --- |
| [server.py](server.py) | HTTP endpoints and live event streaming |
| [db.py](db.py) | Incident persistence, audit records and hospital state |
| [dispatch.py](dispatch.py) | Input normalisation, coordination estimates and routing |
| [config.json](config.json) | Illustrative corridor, facilities and thresholds |
| [static/](static/) | Console, Leaflet maps and Three.js views |
| [connectors/](connectors/) | Optional PHP and Node.js gateway relay examples |
| [demo/](demo/) | Public browser adapter and synthetic fixture |
| [tests/](tests/) · [examples/](examples/) | Integration tests, benchmark and review scenario |

## Setup and run

Use Python 3.10 or newer and a modern browser. From the repository root, start the isolated review scenario in PowerShell.

```powershell
python examples/judge_demo.py
```

Open the localhost URL printed in the terminal. The script checks intake, retry handling, missing location and hospital state ordering. Use `--port 8081` if port 8080 is occupied. Press `Ctrl+C` to stop.

To run the checks and exit, or reproduce the test results

```powershell
python examples/judge_demo.py --once --port 0
python -m unittest discover -s tests -v
python tests/benchmark_resqnet.py --count 25
```

To start the persistent local console

```powershell
$env:RESQNET_HOST = '127.0.0.1'
$env:RESQNET_PORT = '8080'
python server.py
```

Open `http://127.0.0.1:8080`. In a second terminal, run `python examples/send_demo.py` to send a synthetic incident and retry. The local database is `resqnet.db`. Use a fresh project copy for a clean database.

The public demo uses a browser-only adapter and session-local state. It cannot provide shared room synchronization or live telemetry. Map tiles require internet access. The local service may use OSRM for routing and falls back to estimates when unavailable. Hindi and Odia use English fallback in the recovered source.

## Demo and pitch

[Watch the demo video](https://drive.google.com/file/d/1xUNmaTxUtEwvLWk4Kn2NaHmtqtJYtZSD/view?usp=drivesdk) · [Pitch deck](docs/ResQNet-Pitch.pdf) · [Recording guide](docs/demo-and-pitch.md)

## Core team and ownership

| Team member | Area | Contributions |
| --- | --- | --- |
| **Bhabesh Kumar Lenka** | Hardware and firmware | ESP32-S3 Rev 3.2 schematic, sensors, UPS and LoRa/LTE firmware |
| **Subhojeet Kumar Nayak** | Backend engineering | Telemetry ingestion API, SQLite persistence and ACK deduplication |
| **Soumya Sidhartha Sahoo** | Backend engineering | Multi-agency coordination logic, RouteSync and hospital state workflow |
| **Varun Kumar** | Frontend and visualization | Eight-layer web console, Three.js virtual twin, Leaflet maps and internationalisation |

Ownership is provided by the team. This repository contains the software console, Python service and gateway examples. The schematic and firmware source were not included in the supplied software package.

## Credits and source notes

The backend was supplied directly. Frontend, connectors and tests were recovered from the supplied source PDF. Leaflet and Three.js are included with their upstream licences. The highway backdrop is an original SVG replacement for the image referenced in the source. Map data may use [OpenStreetMap](https://www.openstreetmap.org/copyright) and routing may use [OSRM](https://project-osrm.org/). Review external service terms and attribution before deployment.

---

**ResQNet 3D** · Road Safety Hackathon 2027 · [Open the live demo](https://lordvictor9.github.io/Rescuneet/)
