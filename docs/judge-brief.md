# ResQNet 3D | Reviewer brief

**Theme** — Emergency Care that Saves Crash Victims  
**Scope** — A local software prototype for reviewing crash reports and recording response coordination. No live emergency dispatch is connected.

## The problem

After a crash, a control room needs a usable location, an up-to-date incident record and a receiving facility that has acknowledged the case. Repeated reports and missing information can complicate that handover. Our illustrative setting is the NH-16 Cuttack–Bhubaneswar corridor in Odisha.

## What to look for

1. A synthetic incident enters the Python API and is stored in SQLite.
2. A retry receives an acknowledgement without creating a second incident.
3. The console receives live updates and shows the incident, map and 3D context.
4. The hospital workflow rejects an out-of-order readiness change and records a valid acknowledgement.
5. Missing location data is rejected so an operator can see the input limitation.

## Run the review scenario

From the project root, with Python 3.10 or newer:

```powershell
python examples/judge_demo.py
```

Open the localhost URL printed in the terminal. The script starts an isolated temporary database, runs the checks and keeps the console open. Press Ctrl+C to stop it. If port 8080 is in use, add `--port 8081`. To run the checks and exit, use `python examples/judge_demo.py --once --port 0`. Routing uses offline estimates in this scenario. The [public browser demo](https://lordvictor9.github.io/Rescuneet/) uses synthetic data and does not run the Python service.

## Evidence and limitations

The 19 December 2026 local run passed all 7 integration tests. In a separate sequential localhost benchmark with temporary SQLite and external routing forced offline, 25 of 25 new reports were accepted and 25 of 25 retries were deduplicated. Median intake latency was 39.22 ms and p95 was 50.19 ms. Missing ID and missing location each returned HTTP 400. These values vary by machine and do not measure emergency response time or crash-detection accuracy.

Reproduce with `python -m unittest discover -s tests -v` and `python tests/benchmark_resqnet.py --count 25`. The benchmark uses synthetic data. Hardware integration, radio coverage, clinical outcomes and live agency connections remain unvalidated. The local console is not approved for operational deployment.

## Pilot proposal

An authorised control room and hospital partner could compare matched simulated incidents with their current process. Record receipt-to-acknowledgement time, readiness-update time, duplicate records and missing locations. Review false alerts and failures with responders before any field trial. Establish privacy, security and safety review before collecting real data.

## Submission links

- [Source repository](https://github.com/lordvictor9/Rescuneet)
- [Interactive browser demo](https://lordvictor9.github.io/Rescuneet/)
- [Public overview](https://lordvictor9.github.io/Rescuneet/overview.html)
- [Demo video](https://drive.google.com/file/d/1xUNmaTxUtEwvLWk4Kn2NaHmtqtJYtZSD/view?usp=drivesdk)
- [Pitch deck](ResQNet-Pitch.pdf)
- [Idea brief](ResQNet-Idea.pdf)
- [Recording guide](demo-and-pitch.md)

The demo video should be checked for evaluator viewing access and a maximum duration of two minutes before submission.
