# ResQNet 3D — Road Safety Intelligence and Emergency Response

**Description.** ResQNet is a road-safety hackathon prototype for reviewing vehicle incident signals and coordinating post-crash response. It combines a Python and SQLite backend, a browser command console, a 3D vehicle view, and live updates for operators.

[Interactive browser demo](https://lordvictor9.github.io/Rescuneet/) · [Project overview](https://lordvictor9.github.io/Rescuneet/overview.html) · [Source repository](https://github.com/lordvictor9/Rescuneet) · [Watch the demo video](https://drive.google.com/file/d/1xUNmaTxUtEwvLWk4Kn2NaHmtqtJYtZSD/view?usp=drivesdk) · [Demo and pitch guide](docs/demo-and-pitch.md)

![Concept illustration of a road incident and response hub](assets/resqnet-overview.svg)

## Reviewer quick start

**ResQNet helps a control-room operator review a crash report, identify duplicate retries and track hospital acknowledgement in one local console.** The proposed hardware and rural communications extensions require further validation.

| Review in two minutes | Open |
| --- | --- |
| Understand the idea and evidence | [Reviewer brief](docs/judge-brief.md) |
| See the product working | [Demo video](https://drive.google.com/file/d/1xUNmaTxUtEwvLWk4Kn2NaHmtqtJYtZSD/view?usp=drivesdk) |
| Run the isolated scenario | `python examples/judge_demo.py` |
| Review the pitch | [Nine-slide pitch](docs/ResQNet-Pitch.pdf) |

The scenario starts a temporary local database and prints the console URL. Use `--port 8081` if port 8080 is occupied. Stop with Ctrl+C. The public browser demo uses synthetic data and a browser-only adapter. The Python console below runs the actual backend locally.

## Public browser demo

The public page uses the recovered console HTML, CSS, 3D views, maps and eight workspace tabs. It loads one synthetic incident so reviewers can explore the interface. Hospital readiness, notes, room messages, bed counts and map reports are stored in the current browser session. Use **Reset demo** to restore the sample.

The browser adapter does not connect to the Python service, other users, emergency agencies or vehicle equipment. Equipment actions are unavailable. Routes are illustrative estimates and map tiles require internet access. The highway backdrop is an original SVG replacement for the image referenced by the source, which was not included in the PDF. Hindi and Odia use English fallback in the recovered source.

To check the adapter with Node.js 18 or newer, run `node --test tests/test_browser_adapter.cjs`. The synthetic fixture can be regenerated with `python demo/generate_fixture.py`. The original local service and its integration tests remain available below.

## 1. Theme

**Emergency Care that Saves Crash Victims** is the best fit among the challenge's three themes. ResQNet focuses on post-crash information sharing, response coordination and receiving-facility readiness. The proposed NH-16 corridor also relates to rural and highway safety, but emergency care is the primary theme.

## 2. Problem definition

After a road crash, responders may need to assemble the location, vehicle context and hospital readiness from separate sources. Incomplete or repeated reports can make it harder to maintain a shared incident picture. ResQNet explores how a single, auditable workspace could support timely human coordination.

## 3. Road users and place

The initial scenario is the NH-16 Cuttack–Bhubaneswar corridor in Odisha, including nearby rural links. Vehicle occupants, motorcyclists, pedestrians and other injured road users may need help after a crash, especially where connectivity is uneven. The software currently models vehicle-originated reports, so people without a reporting device may be missed. The corridor configuration is illustrative and has not been validated by local agencies.

## 4. Proposed solution

The prototype accepts incident telemetry over HTTP or a compact gateway frame, stores records, detects duplicate retries and streams updates to a browser console. Operators can review a 3D vehicle view, map context, estimated information, incident notes and hospital readiness. Optional gateway relay examples are included. These are software workflows for human review. The prototype has no authority to dispatch real services.

## 5. Novelty

### A crash signal is only the beginning — the integration is the novelty

ResQNet proposes connecting vehicle safety context, rural communications and multi-agency coordination in one incident workflow. The software prototype records and displays information for human review. The four areas below separate the proposed hardware from the demonstrated backend.

| Area | Concept | Status |
| --- | --- | --- |
| 01 · Multi-zone fire protection | Proposed monitoring and protection across the engine, fuel tank, EV battery and cabin areas. The concept names MQ-2/5, DS18B20, YG1006 and foam/aerosol protection. | Proposed hardware integration. No certified suppression system is included. |
| 02 · Smart occupant safety | Proposed occupant-aware front and side curtain airbags and pretensioners, with seat count and optional wearable information. | Proposed hardware integration. The console can display supplied or estimated context. |
| 03 · Coordinated responder alerts | Incident time, location and severity in a shared record for fire, police, ambulance and hospital coordination. | Backend coordination workflow is implemented. Live agency notifications require authorised integrations. Delivery time is not guaranteed. |
| 04 · RuralConnect and RouteSync | Proposed LTE and LoRa connectivity with a microSD queue and acknowledgements, plus two route views for ambulance planning. The concept uses the India 865–867 MHz band. | Software supports compact frame intake, duplicate acknowledgement and route estimates. Device-side queuing and field coverage remain unverified. |

The incident context uses evidence labels to distinguish observed, estimated and unavailable information. The map and 3D view support review of the same incident. A comparative field study has not been completed.

### Comparison with common crash-alert approaches

This is a qualitative comparison of typical approaches. Features vary by product, region and deployment. EU eCall includes a minimum set of data and an emergency call, so it should not be described as a location-only system.

| Capability | Phone crash detection | Basic GPS / SOS | EU 112 eCall | ResQNet prototype |
| --- | --- | --- | --- | --- |
| Reporting device | Compatible phone or watch | Depends on device or manual input | In-vehicle system | Vehicle or gateway report |
| Incident context | Location and crash alert, depending on product | Usually a location or distress signal | Standardised minimum data set | Extensible context with evidence labels |
| Occupant and fire protection | Outside the typical phone alert scope | Outside the basic SOS scope | Vehicle safety systems may be separate | Integrated protection concept remains proposed |
| Rural communications | Depends on device and service coverage | Depends on service coverage | Cellular emergency calling | LTE/LoRa concept; field coverage unverified |
| Response coordination | Emergency services or contacts | Configured contact or service | Emergency call centre | Multi-agency workflow and hospital state tracking in software |

Sources for comparison include [European Commission eCall](https://transport.ec.europa.eu/transport-themes/smart-mobility/road/its-directive-and-action-plan/interoperable-eu-wide-ecall_en), [Apple Crash Detection](https://support.apple.com/en-md/104959) and [LoRa Alliance regional parameters](https://lora-alliance.org/wp-content/uploads/2021/05/RP-2-1.0.3.pdf). The LoRa concept uses the India regional band as a planning reference. Local radio compliance and real-world performance require review.

## 6. Road safety impact

The target outcome is faster, more consistent post-crash coordination. A supervised pilot should measure time from incident receipt to operator acknowledgement, time to receiving-facility readiness, duplicate rate, missing-location rate and false alerts. Compare with the existing workflow using matched scenarios. Track adverse outcomes and review errors with responders. No reduction in injuries or deaths has been demonstrated.

## 7. Evidence

- India's Ministry of Road Transport and Highways reported **487,707 road accidents, 177,175 deaths and 471,441 injuries** in 2024. These are national figures from State and Union Territory police reports. They do not establish the effectiveness of ResQNet. [Road Accidents in India 2024, section 1](https://morth.gov.in/backend/documents/uploaded/Road%20Accidents%20in%20India%20-%202024.pdf)
- WHO estimated **1.19 million** road traffic deaths worldwide in 2021 in its 2023 report. More than half of fatalities were among pedestrians, cyclists and motorcyclists. [WHO Global Status Report on Road Safety 2023](https://www.who.int/publications/b/68866)
- The included tests use synthetic incident data. No field dataset, patient records, clinical validation or real agency pilot was used. Corridor locations, bed counts and thresholds are demonstration configuration.

## 8. Feasibility and rough cost

An engineering team could prepare a supervised pilot with an authorised emergency control room, hospital representatives and road-safety partners. Start with a laptop and synthetic reports. Production use would require security, privacy, clinical, legal, connectivity and safety reviews.

| Item | Indicative cost (INR) | Basis |
| --- | ---: | --- |
| Python, SQLite and local browser | ₹0 incremental licence cost | Existing computer assumed |
| Optional ESP32-S3 development board | About ₹600 | [Robo Bazar listing](https://robobazar.in/product/esp32-s3-devkit-n16r8-development-board/), checked December 2026 |
| Optional GNSS and communications modules | ₹900–₹2,500 | Planning allowance, obtain quotes |
| Power supply, enclosure and cabling | ₹500–₹1,500 | Planning allowance |
| Small bench prototype | About ₹2,000–₹6,000 | Rounded estimate including contingency |

Costs exclude staff time, vehicle integration, connectivity plans, hosting, certification and maintenance. The supplied repository contains software and relay examples. It does not include validated vehicle firmware or certified hardware.

## How it works

### Console features

The eight console areas cover the command center, 3D car and route map, hospital beds, rescue directory, hardware and gateways, global models and guide, 3D virtual twin, and operations deck. The backend receives reports, maintains incident records and streams updates to these views.

The team describes an ESP32-S3 Rev 3.2 hardware design with sensors, UPS and LoRa/LTE firmware. The repository includes gateway relay examples. The schematic and firmware files are not part of this software package.

```text
Synthetic client / vehicle gateway
              |
          HTTP intake
              |
     Python incident service
        |              |
    SQLite          SSE updates
                       |
                Browser console
```

`server.py` handles HTTP and live events. `db.py` stores incidents and audit information. `dispatch.py` normalises inputs and prepares coordination estimates. `config.json` contains the sample corridor, facilities and thresholds. `static/` contains the console, map and 3D views. `connectors/` contains optional PHP and Node.js relays. `tests/` contains the integration suite and benchmark. `examples/judge_demo.py` starts the isolated reviewer scenario.

## Setup and run

Use Python 3.10 or newer and a modern browser. From the repository root in PowerShell:

```powershell
$env:RESQNET_HOST = '127.0.0.1'
$env:RESQNET_PORT = '8080'
python server.py
```

Open `http://127.0.0.1:8080`. In a second terminal, run `python examples/send_demo.py` to send a synthetic incident and retry. Watch the console update. Stop the server with `Ctrl+C`. The local database is `resqnet.db`. Use a fresh project copy for a clean demo.

The console uses Leaflet 1.9.4 and Three.js 0.147.0 under `static/vendor/`. See their included licences. Map tiles and live routing may require internet access. Routing falls back to an estimate when the external service is unavailable.

## Results and failure conditions

The following results were measured locally on 19 December 2026. They describe software behaviour under controlled conditions.

| Test | Result | Conditions |
| --- | --- | --- |
| Integration suite | 7/7 passed | Temporary SQLite database and local HTTP server |
| New incident intake | 25/25 accepted | Sequential synthetic JSON requests |
| Duplicate retry | 25/25 deduplicated | Same incident ID submitted twice |
| New request latency | Median 39.22 ms, p95 50.19 ms | Localhost, 25 requests, external routing forced offline |
| Missing ID or coordinates | HTTP 400 in both cases | Deliberately incomplete requests |

The isolated `python examples/judge_demo.py --once --port 0` scenario also checks acknowledgement, retry deduplication, missing-location rejection and hospital-state ordering.

Reproduce with `python -m unittest discover -s tests -v` and `python tests/benchmark_resqnet.py --count 25`. Timing varies by machine. The benchmark does not measure crash-detection accuracy or emergency response time.

### Known limitations

- Missing location prevents intake. Incorrect sensor readings, unsupported devices and network loss can prevent or distort an alert.
- Night, rain, rural radio coverage and real crashes have not been field-tested. No sensitivity, specificity or clinical accuracy is established.
- Offline routes are estimates and may cross inaccessible roads. Live hospital capacity and actual travel times require authorised data feeds.
- Operator authentication is disabled in the supplied configuration. The server is for localhost demonstrations only. Do not expose it publicly or connect it to real emergency or safety-critical systems.
- The public browser demo uses a local adapter and synthetic data. It cannot provide live telemetry or shared room synchronization. Use the local Python server for backend workflows. Hindi and Odia translations use English fallback after PDF recovery.

## Demo video and pitch

Watch the [ResQNet demo video](https://drive.google.com/file/d/1xUNmaTxUtEwvLWk4Kn2NaHmtqtJYtZSD/view?usp=drivesdk). The [idea brief](docs/ResQNet-Idea.pdf) and [nine-slide pitch](docs/ResQNet-Pitch.pdf) are available for review. The [recording and pitch guide](docs/demo-and-pitch.md) explains the local walkthrough. The video should be no longer than two minutes. Confirm evaluator viewing access in Google Drive before submitting.

## Core team and ownership

| Team member | Area | Contributions |
| --- | --- | --- |
| Bhabesh Kumar Lenka | Hardware and firmware | ESP32-S3 Rev 3.2 schematic, sensors, UPS and LoRa/LTE firmware |
| Subhojeet Kumar Nayak | Backend engineering | Telemetry ingestion API, SQLite persistence and ACK deduplication |
| Soumya Sidhartha Sahoo | Backend engineering | Multi-agency coordination logic, RouteSync routing and hospital state workflow |
| Varun Kumar | Frontend and visualization | Eight-layer web console, Three.js 3D virtual twin, Leaflet maps and internationalisation |

Ownership is provided by the team. This repository contains the Python service, browser console and gateway examples. The hardware schematic and firmware source were not included in the supplied software package.

## Credits and source provenance

The backend was supplied directly. Frontend, connectors and tests were recovered from the supplied source PDF. Leaflet and Three.js are included with their upstream licences. Routing may use [OSRM](https://project-osrm.org/) and map data may use [OpenStreetMap](https://www.openstreetmap.org/copyright). Review external service terms and attribution before deployment. The concept illustration is original to this repository.

Challenge details are available on the [Road Safety Hackathon 2027 listing](https://unstop.com/hackathons/road-safety-innovation-challenge-and-hackathon-2027-iit-madras-1849206/amp).
