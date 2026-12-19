# Demo recording and pitch guide

[Watch the supplied demo video on Google Drive](https://drive.google.com/file/d/1xUNmaTxUtEwvLWk4Kn2NaHmtqtJYtZSD/view?usp=drivesdk). Check that evaluators can view it and that it is at most two minutes long.

## Record a working demo in 120 seconds or less

Prepare the local console using the README. Start with a fresh demo database or a fresh copy of the project. Open the console at http://127.0.0.1:8080 and keep a terminal ready in the repository folder. Use only synthetic data.

| Time | Show | Suggested narration |
| --- | --- | --- |
| 0–15 s | Standby console | A crash can leave responders with fragmented information. ResQNet brings the incident view into one workspace. |
| 15–40 s | Run `python examples/send_demo.py` | This local script sends a synthetic incident and retries it. The server acknowledges the first request and identifies the retry. |
| 40–75 s | Return to the live console and open the incident | Show the incident record, map and 3D view if the browser supports them. Point out which values are estimated. |
| 75–100 s | Show the hospital readiness and incident notes panels | Explain how an operator can review and record coordination updates in the prototype. |
| 100–115 s | Run `python tests/benchmark_resqnet.py --count 25` | Show the local test conditions and results. Field effectiveness remains unmeasured. |

Use a screen recorder such as Windows Snipping Tool screen recording or another recorder you already have if you need to revise the demo. Capture the actual application and terminal. Review the recording for personal information and keep the final file under two minutes. In Google Drive, open **Share**, grant evaluators viewing access as required by the organizer, and copy the link. Test the link in a private browser window. Add any revised link to the submission form and README.

## Pitch deck outline

1. **Novelty** — A shared incident view that combines telemetry, 3D context and coordination records.
2. **Theme and problem** — Emergency Care that Saves Crash Victims. Explain fragmented post-crash information.
3. **Road users and place** — Occupants and other road users on the NH-16 corridor, especially where connectivity is uneven.
4. **Solution** — Show the console and the people who would use it.
5. **Architecture** — Vehicle or test client, HTTP or gateway, Python and SQLite, live console.
6. **Evidence and components** — Cite MoRTH and WHO. Show the software stack and estimated prototype costs.
7. **Results and limits** — Show the benchmark and seven integration tests. Explain offline routing and untested field conditions.
8. **Impact and feasibility** — Propose a supervised pilot with response agencies and measure acknowledgement and handover times.
9. **Team and demo** — Present the team ownership in the README and the linked Drive video.
