"""SQLite persistence layer for ResQNet telemetry, dispatch, hazards, beds, and audit trails."""

from __future__ import annotations

import contextlib
import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator


HOSPITAL_STATE_SEQUENCE = (
    "DELIVERED",
    "ACKNOWLEDGED",
    "ACCEPTED",
    "MARKED_READY",
    "PATIENT_HANDOVER",
)

SUPPRESSION_ZONES = ("engine_bay", "fuel_tank", "ev_battery", "cabin_mist")


def utc_now_iso() -> str:
    """Return the current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class ResQNetDB:
    """Thread-safe SQLite store for vehicle crash telemetry, corridor hazards, beds, and agency workflow."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_schema()

    @contextlib.contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA foreign_keys = ON;")
            yield conn
        finally:
            conn.close()

    def _init_schema(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS incidents (
                    incident_id TEXT PRIMARY KEY,
                    device_id TEXT NOT NULL,
                    timestamp_utc TEXT NOT NULL,
                    received_at_utc TEXT NOT NULL,
                    updated_at_utc TEXT NOT NULL,
                    trigger_source TEXT NOT NULL,
                    transport_channel TEXT NOT NULL,
                    overall_severity TEXT NOT NULL,
                    fire_risk_level TEXT NOT NULL,
                    pipeline_stage INTEGER NOT NULL,
                    duplicate_count INTEGER NOT NULL DEFAULT 0,
                    ack_sent INTEGER NOT NULL DEFAULT 1,
                    resolved INTEGER NOT NULL DEFAULT 0,
                    lat REAL,
                    lon REAL,
                    gnss_valid INTEGER NOT NULL DEFAULT 0,
                    hdop REAL,
                    speed_kmph REAL,
                    estimated_occupants INTEGER NOT NULL DEFAULT 1,
                    selected_hospital_id TEXT,
                    hospital_state TEXT NOT NULL DEFAULT 'DELIVERED',
                    raw_packet_json TEXT NOT NULL,
                    context_packet_json TEXT NOT NULL,
                    active_protection_json TEXT NOT NULL,
                    suppression_json TEXT NOT NULL,
                    dispatch_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS audit_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    incident_id TEXT NOT NULL,
                    timestamp_utc TEXT NOT NULL,
                    channel TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    target TEXT NOT NULL,
                    status TEXT NOT NULL,
                    detail TEXT NOT NULL,
                    FOREIGN KEY (incident_id) REFERENCES incidents(incident_id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS road_hazards (
                    hazard_id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    severity TEXT NOT NULL,
                    lat REAL NOT NULL,
                    lon REAL NOT NULL,
                    radius_m INTEGER NOT NULL DEFAULT 300,
                    reported_by TEXT NOT NULL,
                    created_at_utc TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS hospital_beds (
                    hospital_id TEXT PRIMARY KEY,
                    available_icu_beds INTEGER NOT NULL,
                    available_trauma_beds INTEGER NOT NULL,
                    updated_at_utc TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_audit_incident
                    ON audit_log(incident_id, id DESC);
                """
            )
            # Safe migration for existing databases missing 'resolved'
            cols = {r["name"] for r in conn.execute("PRAGMA table_info(incidents)").fetchall()}
            if "resolved" not in cols:
                conn.execute("ALTER TABLE incidents ADD COLUMN resolved INTEGER NOT NULL DEFAULT 0")
                conn.commit()

    def _row_to_dict(self, row: sqlite3.Row, audit_rows: list[sqlite3.Row]) -> dict[str, Any]:
        return {
            "incident_id": row["incident_id"],
            "device_id": row["device_id"],
            "timestamp_utc": row["timestamp_utc"],
            "received_at_utc": row["received_at_utc"],
            "updated_at_utc": row["updated_at_utc"],
            "trigger_source": row["trigger_source"],
            "transport_channel": row["transport_channel"],
            "overall_severity": row["overall_severity"],
            "fire_risk_level": row["fire_risk_level"],
            "pipeline_stage": row["pipeline_stage"],
            "duplicate_count": row["duplicate_count"],
            "ack_sent": bool(row["ack_sent"]),
            "resolved": bool(row["resolved"]),
            "lat": row["lat"],
            "lon": row["lon"],
            "gnss_valid": bool(row["gnss_valid"]),
            "hdop": row["hdop"],
            "speed_kmph": row["speed_kmph"],
            "estimated_occupants": row["estimated_occupants"],
            "selected_hospital_id": row["selected_hospital_id"],
            "hospital_state": row["hospital_state"],
            "raw_packet": json.loads(row["raw_packet_json"]),
            "context_packet": json.loads(row["context_packet_json"]),
            "active_protection": json.loads(row["active_protection_json"]),
            "suppression": json.loads(row["suppression_json"]),
            "dispatch": json.loads(row["dispatch_json"]),
            "audit_log": [
                {
                    "id": a["id"],
                    "incident_id": a["incident_id"],
                    "timestamp_utc": a["timestamp_utc"],
                    "channel": a["channel"],
                    "event_type": a["event_type"],
                    "target": a["target"],
                    "status": a["status"],
                    "detail": a["detail"],
                }
                for a in audit_rows
            ],
        }

    def get_incident(self, incident_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM incidents WHERE incident_id = ?",
                (incident_id,),
            ).fetchone()
            if row is None:
                return None
            audit_rows = conn.execute(
                "SELECT * FROM audit_log WHERE incident_id = ? ORDER BY id DESC",
                (incident_id,),
            ).fetchall()
            return self._row_to_dict(row, audit_rows)

    def list_incidents(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM incidents ORDER BY resolved ASC, received_at_utc DESC, incident_id DESC"
            ).fetchall()
            results: list[dict[str, Any]] = []
            for row in rows:
                audit_rows = conn.execute(
                    "SELECT * FROM audit_log WHERE incident_id = ? ORDER BY id DESC",
                    (row["incident_id"],),
                ).fetchall()
                results.append(self._row_to_dict(row, audit_rows))
            return results

    def get_kpis(self) -> dict[str, int]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT resolved, duplicate_count, estimated_occupants, hospital_state,
                       suppression_json, dispatch_json
                FROM incidents
                """
            ).fetchall()
            active_incidents = 0
            fire_alerts = 0
            police_dispatches = 0
            estimated_occupants = 0
            duplicates_blocked = 0
            hospitals_ready = 0

            for r in rows:
                duplicates_blocked += int(r["duplicate_count"] or 0)
                if not r["resolved"]:
                    active_incidents += 1
                    estimated_occupants += int(r["estimated_occupants"] or 0)
                if r["hospital_state"] in ("MARKED_READY", "PATIENT_HANDOVER"):
                    hospitals_ready += 1

                suppression = json.loads(r["suppression_json"])
                dispatch = json.loads(r["dispatch_json"])
                zones = suppression.get("zones", {})
                any_discharged = any(
                    z.get("status") in ("AUTO_DISCHARGED", "MANUAL_DISCHARGED", "CONFIRMED_EXTINGUISHED")
                    for z in zones.values()
                )
                if dispatch.get("fire_station") or any_discharged:
                    fire_alerts += 1
                if dispatch.get("police_station"):
                    police_dispatches += 1

            return {
                "active_incidents": active_incidents,
                "fire_suppression_and_station_alerts": fire_alerts,
                "police_dispatches": police_dispatches,
                "estimated_total_occupants": estimated_occupants,
                "duplicate_retries_blocked": duplicates_blocked,
                "hospitals_marked_ready": hospitals_ready,
            }

    def record_duplicate_retry(
        self,
        incident_id: str,
        transport_channel: str,
        detail: str,
    ) -> dict[str, Any] | None:
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT duplicate_count FROM incidents WHERE incident_id = ?",
                (incident_id,),
            ).fetchone()
            if row is None:
                return None
            new_count = int(row["duplicate_count"]) + 1
            conn.execute(
                """
                UPDATE incidents
                SET duplicate_count = ?, updated_at_utc = ?
                WHERE incident_id = ?
                """,
                (new_count, now, incident_id),
            )
            conn.execute(
                """
                INSERT INTO audit_log (
                    incident_id, timestamp_utc, channel, event_type, target, status, detail
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    incident_id,
                    now,
                    transport_channel,
                    "DUPLICATE_RETRY_SUPPRESSED",
                    "RESQNET_INGESTION",
                    "ACK_RESENT",
                    detail,
                ),
            )
            conn.commit()
        return self.get_incident(incident_id)

    def insert_incident(
        self,
        record: dict[str, Any],
        initial_audit_entries: list[dict[str, str]],
    ) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO incidents (
                    incident_id, device_id, timestamp_utc, received_at_utc, updated_at_utc,
                    trigger_source, transport_channel, overall_severity, fire_risk_level,
                    pipeline_stage, duplicate_count, ack_sent, resolved, lat, lon, gnss_valid,
                    hdop, speed_kmph, estimated_occupants, selected_hospital_id,
                    hospital_state, raw_packet_json, context_packet_json,
                    active_protection_json, suppression_json, dispatch_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    record["incident_id"],
                    record["device_id"],
                    record["timestamp_utc"],
                    record["received_at_utc"],
                    record["updated_at_utc"],
                    record["trigger_source"],
                    record["transport_channel"],
                    record["overall_severity"],
                    record["fire_risk_level"],
                    record["pipeline_stage"],
                    0,
                    1,
                    0,
                    record["lat"],
                    record["lon"],
                    1 if record["gnss_valid"] else 0,
                    record["hdop"],
                    record["speed_kmph"],
                    record["estimated_occupants"],
                    record["selected_hospital_id"],
                    record["hospital_state"],
                    json.dumps(record["raw_packet"]),
                    json.dumps(record["context_packet"]),
                    json.dumps(record["active_protection"]),
                    json.dumps(record["suppression"]),
                    json.dumps(record["dispatch"]),
                ),
            )
            for entry in initial_audit_entries:
                conn.execute(
                    """
                    INSERT INTO audit_log (
                        incident_id, timestamp_utc, channel, event_type, target, status, detail
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        record["incident_id"],
                        entry["timestamp_utc"],
                        entry["channel"],
                        entry["event_type"],
                        entry["target"],
                        entry["status"],
                        entry["detail"],
                    ),
                )
            conn.commit()
        created = self.get_incident(record["incident_id"])
        assert created is not None
        return created

    def update_suppression(
        self,
        incident_id: str,
        zone: str,
        action: str,
        operator_id: str,
        note: str = "",
    ) -> dict[str, Any] | None:
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT suppression_json, pipeline_stage FROM incidents WHERE incident_id = ?",
                (incident_id,),
            ).fetchone()
            if row is None:
                return None

            suppression = json.loads(row["suppression_json"])
            zones = suppression.get("zones", {})
            target_zones = list(SUPPRESSION_ZONES) if zone == "all" else [zone]
            status_map = {
                "trigger": "MANUAL_DISCHARGED",
                "confirm": "CONFIRMED_EXTINGUISHED",
                "arm": "ARMED",
            }
            new_status = status_map[action]

            for z_name in target_zones:
                if z_name in zones:
                    zones[z_name]["status"] = new_status
                    zones[z_name]["trigger_mode"] = f"OPERATOR_{action.upper()}"
                    zones[z_name]["last_updated_utc"] = now
                    zones[z_name]["operator_id"] = operator_id

            suppression["last_operator_action_utc"] = now
            pipeline_stage = max(int(row["pipeline_stage"]), 4)

            conn.execute(
                """
                UPDATE incidents
                SET suppression_json = ?, pipeline_stage = ?, updated_at_utc = ?
                WHERE incident_id = ?
                """,
                (json.dumps(suppression), pipeline_stage, now, incident_id),
            )
            conn.execute(
                """
                INSERT INTO audit_log (
                    incident_id, timestamp_utc, channel, event_type, target, status, detail
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    incident_id,
                    now,
                    "ECU_COMMAND_UPLINK",
                    f"SUPPRESSION_{action.upper()}",
                    f"ZONE:{zone}",
                    new_status,
                    f"Operator {operator_id} set {zone} -> {new_status}"
                    + (f" ({note})" if note else ""),
                ),
            )
            conn.commit()
        return self.get_incident(incident_id)

    def transition_hospital_state(
        self,
        incident_id: str,
        target_state: str,
        actor: str = "HOSPITAL_COORDINATOR",
        note: str = "",
    ) -> tuple[dict[str, Any] | None, str | None]:
        """Enforce strict sequential TraumaReady state transitions."""
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT hospital_state, selected_hospital_id, pipeline_stage FROM incidents WHERE incident_id = ?",
                (incident_id,),
            ).fetchone()
            if row is None:
                return None, "NOT_FOUND"

            current_state = row["hospital_state"]
            if target_state not in HOSPITAL_STATE_SEQUENCE:
                return None, f"Invalid hospital state '{target_state}'."

            curr_idx = HOSPITAL_STATE_SEQUENCE.index(current_state)
            next_idx = HOSPITAL_STATE_SEQUENCE.index(target_state)
            if next_idx != curr_idx + 1:
                expected = (
                    HOSPITAL_STATE_SEQUENCE[curr_idx + 1]
                    if curr_idx + 1 < len(HOSPITAL_STATE_SEQUENCE)
                    else "NONE (terminal state)"
                )
                return (
                    None,
                    f"Strict transition violation: current state is {current_state}; next allowed state is {expected}.",
                )

            pipeline_stage = 5 if target_state in ("MARKED_READY", "PATIENT_HANDOVER") else max(int(row["pipeline_stage"]), 4)
            conn.execute(
                """
                UPDATE incidents
                SET hospital_state = ?, pipeline_stage = ?, updated_at_utc = ?
                WHERE incident_id = ?
                """,
                (target_state, pipeline_stage, now, incident_id),
            )
            conn.execute(
                """
                INSERT INTO audit_log (
                    incident_id, timestamp_utc, channel, event_type, target, status, detail
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    incident_id,
                    now,
                    "TRAUMAREADY_PORTAL",
                    "HOSPITAL_STATE_TRANSITION",
                    str(row["selected_hospital_id"]),
                    target_state,
                    f"{current_state} -> {target_state} by {actor}"
                    + (f" ({note})" if note else ""),
                ),
            )
            conn.commit()
        return self.get_incident(incident_id), None

    def update_reroute(
        self,
        incident_id: str,
        selected_hospital_id: str,
        dispatch_payload: dict[str, Any],
        lat: float,
        lon: float,
        reason: str,
    ) -> dict[str, Any] | None:
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT hospital_state FROM incidents WHERE incident_id = ?",
                (incident_id,),
            ).fetchone()
            if row is None:
                return None
            new_state = "DELIVERED"
            conn.execute(
                """
                UPDATE incidents
                SET selected_hospital_id = ?, hospital_state = ?, dispatch_json = ?,
                    lat = ?, lon = ?, updated_at_utc = ?
                WHERE incident_id = ?
                """,
                (
                    selected_hospital_id,
                    new_state,
                    json.dumps(dispatch_payload),
                    lat,
                    lon,
                    now,
                    incident_id,
                ),
            )
            conn.execute(
                """
                INSERT INTO audit_log (
                    incident_id, timestamp_utc, channel, event_type, target, status, detail
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    incident_id,
                    now,
                    "ROUTESYNC_ENGINE",
                    "HOSPITAL_REROUTE",
                    selected_hospital_id,
                    new_state,
                    reason,
                ),
            )
            conn.commit()
        return self.get_incident(incident_id)

    def add_incident_note(
        self,
        incident_id: str,
        author: str,
        note_text: str,
    ) -> dict[str, Any] | None:
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT incident_id FROM incidents WHERE incident_id = ?",
                (incident_id,),
            ).fetchone()
            if row is None:
                return None
            conn.execute(
                "UPDATE incidents SET updated_at_utc = ? WHERE incident_id = ?",
                (now, incident_id),
            )
            conn.execute(
                """
                INSERT INTO audit_log (
                    incident_id, timestamp_utc, channel, event_type, target, status, detail
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    incident_id,
                    now,
                    "RESPONDER_NOTE",
                    "FIELD_LOG_NOTE",
                    author,
                    "RECORDED",
                    note_text,
                ),
            )
            conn.commit()
        return self.get_incident(incident_id)

    def resolve_incident(self, incident_id: str, actor: str, note: str = "") -> dict[str, Any] | None:
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT incident_id FROM incidents WHERE incident_id = ?",
                (incident_id,),
            ).fetchone()
            if row is None:
                return None
            conn.execute(
                """
                UPDATE incidents
                SET resolved = 1, pipeline_stage = 5, updated_at_utc = ?
                WHERE incident_id = ?
                """,
                (now, incident_id),
            )
            conn.execute(
                """
                INSERT INTO audit_log (
                    incident_id, timestamp_utc, channel, event_type, target, status, detail
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    incident_id,
                    now,
                    "COMMAND_CONSOLE",
                    "INCIDENT_RESOLVED",
                    actor,
                    "CLOSED",
                    note or "All patients handed over and scene cleared.",
                ),
            )
            conn.commit()
        return self.get_incident(incident_id)

    # ------------------------------------------------------------------------
    # PERSISTENT CORRIDOR ROAD HAZARDS ("WHERE NOT TO GO")
    # ------------------------------------------------------------------------
    def list_road_hazards(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM road_hazards ORDER BY created_at_utc DESC"
            ).fetchall()
            return [dict(r) for r in rows]

    def add_road_hazard(
        self,
        title: str,
        reason: str,
        severity: str,
        lat: float,
        lon: float,
        radius_m: int,
        reported_by: str,
    ) -> dict[str, Any]:
        hazard_id = f"HAZ-{uuid.uuid4().hex[:6].upper()}"
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO road_hazards (
                    hazard_id, title, reason, severity, lat, lon, radius_m, reported_by, created_at_utc
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (hazard_id, title, reason, severity, lat, lon, radius_m, reported_by, now),
            )
            conn.commit()
        return {
            "hazard_id": hazard_id,
            "title": title,
            "reason": reason,
            "severity": severity,
            "lat": lat,
            "lon": lon,
            "radius_m": radius_m,
            "reported_by": reported_by,
            "created_at_utc": now,
        }

    def delete_road_hazard(self, hazard_id: str) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute("DELETE FROM road_hazards WHERE hazard_id = ?", (hazard_id,))
            conn.commit()
            return cur.rowcount > 0

    # ------------------------------------------------------------------------
    # PERSISTENT LIVE HOSPITAL BED CAPACITIES
    # ------------------------------------------------------------------------
    def get_hospital_bed_overrides(self) -> dict[str, dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT * FROM hospital_beds").fetchall()
            return {
                r["hospital_id"]: {
                    "available_icu_beds": r["available_icu_beds"],
                    "available_trauma_beds": r["available_trauma_beds"],
                    "updated_at_utc": r["updated_at_utc"],
                }
                for r in rows
            }

    def update_hospital_beds(
        self, hospital_id: str, icu_beds: int, trauma_beds: int
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO hospital_beds (hospital_id, available_icu_beds, available_trauma_beds, updated_at_utc)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(hospital_id) DO UPDATE SET
                    available_icu_beds = excluded.available_icu_beds,
                    available_trauma_beds = excluded.available_trauma_beds,
                    updated_at_utc = excluded.updated_at_utc
                """,
                (hospital_id, max(0, icu_beds), max(0, trauma_beds), now),
            )
            conn.commit()
        return {
            "hospital_id": hospital_id,
            "available_icu_beds": max(0, icu_beds),
            "available_trauma_beds": max(0, trauma_beds),
            "updated_at_utc": now,
        }
