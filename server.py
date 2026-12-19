"""ResQNet Live Telemetry Ingestion Server & Command Console Backend."""

from __future__ import annotations

import json
import mimetypes
import os
import queue
import re
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from db import SUPPRESSION_ZONES, ResQNetDB, utc_now_iso
from dispatch import (
    build_active_protection,
    build_context_packet,
    build_suppression_state,
    calculate_multi_agency_dispatch,
    compute_road_route,
    dispatch_external_webhooks,
    evaluate_fire_risk,
    normalize_incoming_payload,
)


BASE_DIR = Path(__file__).resolve().parent
DEFAULT_CONFIG_PATH = BASE_DIR / "config.json"
DEFAULT_DB_PATH = BASE_DIR / "resqnet.db"
STATIC_DIR = BASE_DIR / "static"


class SSEBroker:
    """Thread-safe Server-Sent Events fan-out broker."""

    def __init__(self) -> None:
        self._clients: list[queue.Queue[str]] = []
        self._lock = threading.Lock()

    def client_count(self) -> int:
        with self._lock:
            return len(self._clients)

    def subscribe(self) -> queue.Queue[str]:
        q: queue.Queue[str] = queue.Queue(maxsize=64)
        with self._lock:
            self._clients.append(q)
        return q

    def unsubscribe(self, q: queue.Queue[str]) -> None:
        with self._lock:
            if q in self._clients:
                self._clients.remove(q)

    def publish(self, event_name: str, data: dict[str, Any]) -> None:
        payload = f"event: {event_name}\ndata: {json.dumps(data)}\n\n"
        with self._lock:
            clients = list(self._clients)
        for q in clients:
            try:
                q.put_nowait(payload)
            except queue.Full:
                try:
                    q.get_nowait()
                    q.put_nowait(payload)
                except queue.Empty:
                    pass


class ResQNetApp:
    """Application state & request handling logic decoupled from socket transport."""

    def __init__(self, config_path: Path = DEFAULT_CONFIG_PATH, db_path: Path = DEFAULT_DB_PATH) -> None:
        self.config_path = Path(config_path)
        self.config = json.loads(self.config_path.read_text(encoding="utf-8"))
        self.db = ResQNetDB(db_path)
        self.broker = SSEBroker()
        self.started_at = time.time()
        self._room_messages: list[dict[str, Any]] = []
        self._room_lock = threading.Lock()

    def _effective_hospitals(self) -> list[dict[str, Any]]:
        overrides = self.db.get_hospital_bed_overrides()
        hospitals: list[dict[str, Any]] = []
        for h in self.config["hospitals"]:
            item = dict(h)
            if h["id"] in overrides:
                item["available_icu_beds"] = overrides[h["id"]]["available_icu_beds"]
                item["available_trauma_beds"] = overrides[h["id"]]["available_trauma_beds"]
                item["beds_updated_at_utc"] = overrides[h["id"]]["updated_at_utc"]
            hospitals.append(item)
        return hospitals

    def _effective_config(self) -> dict[str, Any]:
        cfg = dict(self.config)
        cfg["hospitals"] = self._effective_hospitals()
        return cfg

    def public_corridor_config(self) -> dict[str, Any]:
        return {
            "corridor": self.config["corridor"],
            "thresholds": self.config["thresholds"],
            "fire_stations": self.config["fire_stations"],
            "police_stations": self.config["police_stations"],
            "ambulance_bases": self.config["ambulance_bases"],
            "hospitals": self._effective_hospitals(),
            "corridor_advisories": self.config.get("corridor_advisories", {}),
            "operator_hazards": self.db.list_road_hazards(),
        }

    def get_metrics(self) -> dict[str, Any]:
        kpis = self.db.get_kpis()
        hospitals = self._effective_hospitals()
        total_icu = sum(int(h.get("available_icu_beds", 0)) for h in hospitals)
        total_trauma = sum(int(h.get("available_trauma_beds", 0)) for h in hospitals)
        hospitals_with_icu = sum(1 for h in hospitals if int(h.get("available_icu_beds", 0)) > 0)
        readiness_pct = round((hospitals_with_icu / max(1, len(hospitals))) * 100)
        return {
            "uptime_seconds": round(time.time() - self.started_at, 1),
            "connected_consoles": self.broker.client_count(),
            "total_icu_beds": total_icu,
            "total_trauma_beds": total_trauma,
            "corridor_readiness_pct": readiness_pct,
            "operator_hazards_count": len(self.db.list_road_hazards()),
            "kpis": kpis,
            "server_utc": utc_now_iso(),
        }

    def ingest_telemetry(self, raw_input: dict[str, Any] | str) -> tuple[int, dict[str, Any]]:
        try:
            raw = normalize_incoming_payload(raw_input)
        except (ValueError, TypeError) as exc:
            return HTTPStatus.BAD_REQUEST, {"error": f"Malformed telemetry payload: {exc}"}

        incident_id = str(raw.get("incident_id") or "").strip()
        if not incident_id:
            return HTTPStatus.BAD_REQUEST, {"error": "Missing required field 'incident_id'."}

        transport_channel = str(
            raw.get("transport_channel")
            or ("SX1262_LORA" if "LORA" in str(raw.get("trigger_source", "")).upper() else "4G_LTE_HTTP")
        )

        # Store-and-Forward Deduplication & Explicit ACK
        existing = self.db.get_incident(incident_id)
        if existing is not None:
            updated = self.db.record_duplicate_retry(
                incident_id=incident_id,
                transport_channel=transport_channel,
                detail=f"Suppressed duplicate ECU retry via {transport_channel}; explicit receiver ACK returned.",
            )
            assert updated is not None
            kpis = self.db.get_kpis()
            self.broker.publish("incident_updated", {"incident": updated, "kpis": kpis})
            return HTTPStatus.OK, {
                "status": "ACK",
                "ack_token": f"ACK:{incident_id}",
                "deduplicated": True,
                "incident_id": incident_id,
                "duplicate_count": updated["duplicate_count"],
                "message": "Duplicate incident retry suppressed; explicit receiver ACK confirmed.",
            }

        now_utc = utc_now_iso()
        device_id = str(raw.get("device_id") or "ESP32-S3-UNKNOWN")
        timestamp_utc = str(raw.get("timestamp_utc") or now_utc)
        trigger_source = str(raw.get("trigger_source") or "AUTO_CRASH_HAZARD_FUSION")

        gnss = raw.get("gnss") or {}
        gnss_valid = bool(gnss.get("fix_valid", False))
        if gnss.get("lat") is None or gnss.get("lon") is None:
            return HTTPStatus.BAD_REQUEST, {"error": "Missing GNSS coordinates (gnss.lat, gnss.lon)."}
        lat = float(gnss["lat"])
        lon = float(gnss["lon"])
        hdop = float(gnss["hdop"]) if gnss.get("hdop") is not None else None
        speed_kmph = float(gnss["speed_kmph"]) if gnss.get("speed_kmph") is not None else None

        ff = raw.get("fire_fuel_telemetry") or {}
        fuel_ppm = float(ff["fuel_vapor_ppm"]) if ff.get("fuel_vapor_ppm") is not None else None
        engine_temp_c = float(ff["engine_temp_c"]) if ff.get("engine_temp_c") is not None else None
        ev_temp_c = float(ff["ev_battery_temp_c"]) if ff.get("ev_battery_temp_c") is not None else None
        temp_rise_10s = float(ff["temp_rise_10s_c"]) if ff.get("temp_rise_10s_c") is not None else None
        ir_flame = ff.get("ir_flame_detected")
        peak_g = float(raw["adxl372_peak_g"]) if raw.get("adxl372_peak_g") is not None else None

        fire_risk_level = str(
            ff.get("fire_risk_level")
            or evaluate_fire_risk(
                fuel_ppm,
                engine_temp_c,
                ev_temp_c,
                temp_rise_10s,
                bool(ir_flame) if ir_flame is not None else None,
                peak_g,
                self.config["thresholds"],
            )
        )
        overall_severity = str(raw.get("overall_severity") or "LEVEL-2 MODERATE (TELEMETRY ALERT)")

        context_packet, est_occupants = build_context_packet(
            raw=raw,
            fire_risk_level=fire_risk_level,
            transport_channel=transport_channel,
            thresholds=self.config["thresholds"],
        )

        rollover_est = bool(context_packet["impact_and_power"]["rollover_detected"]["value"])
        active_protection = build_active_protection(
            raw=raw,
            peak_g=peak_g,
            rollover_est=rollover_est,
            thresholds=self.config["thresholds"],
        )
        propulsion = str(context_packet["vehicle_and_hazards"]["propulsion"]["value"] or "")
        suppression = build_suppression_state(
            raw=raw,
            fire_risk_level=fire_risk_level,
            propulsion=propulsion,
            now_utc=now_utc,
        )

        effective_cfg = self._effective_config()
        dispatch_data = calculate_multi_agency_dispatch(
            incident_id=incident_id,
            timestamp_utc=timestamp_utc,
            lat=lat,
            lon=lon,
            gnss_valid=gnss_valid,
            overall_severity=overall_severity,
            fire_risk_level=fire_risk_level,
            fuel_vapor_ppm=fuel_ppm,
            engine_temp_c=engine_temp_c,
            ir_flame_detected=bool(ir_flame) if ir_flame is not None else None,
            suppression=suppression,
            context_packet=context_packet,
            config=effective_cfg,
        )

        audit_entries = [
            {
                "timestamp_utc": now_utc,
                "channel": transport_channel,
                "event_type": "TELEMETRY_INGESTED_ACK",
                "target": device_id,
                "status": "ACK_SENT",
                "detail": f"Ingested {trigger_source} packet ({overall_severity}); explicit receiver ACK issued.",
            }
        ]
        audit_entries.extend(dispatch_external_webhooks(self.config, incident_id, dispatch_data))

        record = {
            "incident_id": incident_id,
            "device_id": device_id,
            "timestamp_utc": timestamp_utc,
            "received_at_utc": now_utc,
            "updated_at_utc": now_utc,
            "trigger_source": trigger_source,
            "transport_channel": transport_channel,
            "overall_severity": overall_severity,
            "fire_risk_level": fire_risk_level,
            "pipeline_stage": 4,
            "lat": lat,
            "lon": lon,
            "gnss_valid": gnss_valid,
            "hdop": hdop,
            "speed_kmph": speed_kmph,
            "estimated_occupants": est_occupants,
            "selected_hospital_id": dispatch_data["selected_hospital"]["id"],
            "hospital_state": "DELIVERED",
            "raw_packet": raw,
            "context_packet": context_packet,
            "active_protection": active_protection,
            "suppression": suppression,
            "dispatch": dispatch_data,
        }

        created = self.db.insert_incident(record, audit_entries)
        kpis = self.db.get_kpis()
        self.broker.publish("incident_created", {"incident": created, "kpis": kpis})

        return HTTPStatus.CREATED, {
            "status": "ACK",
            "ack_token": f"ACK:{incident_id}",
            "deduplicated": False,
            "incident_id": incident_id,
            "duplicate_count": 0,
            "incident": created,
        }

    def handle_suppression(self, incident_id: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        zone = str(body.get("zone") or "").strip()
        action = str(body.get("action") or "trigger").strip().lower()
        operator_id = str(body.get("operator_id") or "CONSOLE-OP-01").strip()
        note = str(body.get("note") or "").strip()

        if zone != "all" and zone not in SUPPRESSION_ZONES:
            return HTTPStatus.BAD_REQUEST, {
                "error": f"Invalid zone '{zone}'. Expected one of {SUPPRESSION_ZONES} or 'all'."
            }
        if action not in ("trigger", "confirm", "arm"):
            return HTTPStatus.BAD_REQUEST, {
                "error": f"Invalid action '{action}'. Expected 'trigger', 'confirm', or 'arm'."
            }

        updated = self.db.update_suppression(incident_id, zone, action, operator_id, note)
        if updated is None:
            return HTTPStatus.NOT_FOUND, {"error": f"Incident '{incident_id}' not found."}

        kpis = self.db.get_kpis()
        self.broker.publish("incident_updated", {"incident": updated, "kpis": kpis})
        return HTTPStatus.OK, {"status": "OK", "incident": updated}

    def handle_hospital_state(self, incident_id: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        target_state = str(body.get("state") or "").strip().upper()
        actor = str(body.get("actor") or "TRAUMAREADY-HOSPITAL-DESK").strip()
        note = str(body.get("note") or "").strip()

        if not target_state:
            return HTTPStatus.BAD_REQUEST, {"error": "Missing required field 'state'."}

        updated, err = self.db.transition_hospital_state(incident_id, target_state, actor, note)
        if err == "NOT_FOUND":
            return HTTPStatus.NOT_FOUND, {"error": f"Incident '{incident_id}' not found."}
        if err is not None:
            return HTTPStatus.CONFLICT, {"error": err}

        assert updated is not None
        kpis = self.db.get_kpis()
        self.broker.publish("incident_updated", {"incident": updated, "kpis": kpis})
        return HTTPStatus.OK, {"status": "OK", "incident": updated}

    def handle_reroute(self, incident_id: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        incident = self.db.get_incident(incident_id)
        if incident is None:
            return HTTPStatus.NOT_FOUND, {"error": f"Incident '{incident_id}' not found."}

        hospital_id = str(body.get("hospital_id") or incident["selected_hospital_id"] or "").strip()
        valid_ids = {h["id"] for h in self.config["hospitals"]}
        if hospital_id not in valid_ids:
            return HTTPStatus.BAD_REQUEST, {"error": f"Unknown hospital_id '{hospital_id}'."}

        lat = float(body["lat"]) if body.get("lat") is not None else float(incident["lat"])
        lon = float(body["lon"]) if body.get("lon") is not None else float(incident["lon"])
        reason = str(
            body.get("reason")
            or f"Operator reassigned receiving hospital to {hospital_id} and recalculated RouteSync ETAs."
        )

        ff = incident["context_packet"]["vehicle_and_hazards"]
        new_dispatch = calculate_multi_agency_dispatch(
            incident_id=incident_id,
            timestamp_utc=incident["timestamp_utc"],
            lat=lat,
            lon=lon,
            gnss_valid=incident["gnss_valid"],
            overall_severity=incident["overall_severity"],
            fire_risk_level=incident["fire_risk_level"],
            fuel_vapor_ppm=ff["fuel_vapor_ppm"]["value"],
            engine_temp_c=ff["engine_temp_c"]["value"],
            ir_flame_detected=ff["ir_flame_detected"]["value"],
            suppression=incident["suppression"],
            context_packet=incident["context_packet"],
            config=self._effective_config(),
            forced_hospital_id=hospital_id,
        )

        updated = self.db.update_reroute(
            incident_id=incident_id,
            selected_hospital_id=new_dispatch["selected_hospital"]["id"],
            dispatch_payload=new_dispatch,
            lat=lat,
            lon=lon,
            reason=reason,
        )
        assert updated is not None
        kpis = self.db.get_kpis()
        self.broker.publish("incident_updated", {"incident": updated, "kpis": kpis})
        return HTTPStatus.OK, {"status": "OK", "incident": updated}

    def handle_add_note(self, incident_id: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        note_text = str(body.get("note") or "").strip()
        author = str(body.get("author") or "COMMAND-ROOM").strip()
        if not note_text:
            return HTTPStatus.BAD_REQUEST, {"error": "Note text cannot be empty."}
        updated = self.db.add_incident_note(incident_id, author, note_text)
        if updated is None:
            return HTTPStatus.NOT_FOUND, {"error": f"Incident '{incident_id}' not found."}
        self.broker.publish("incident_updated", {"incident": updated, "kpis": self.db.get_kpis()})
        return HTTPStatus.OK, {"status": "OK", "incident": updated}

    def handle_resolve(self, incident_id: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        actor = str(body.get("actor") or "COMMAND-ROOM").strip()
        note = str(body.get("note") or "").strip()
        updated = self.db.resolve_incident(incident_id, actor, note)
        if updated is None:
            return HTTPStatus.NOT_FOUND, {"error": f"Incident '{incident_id}' not found."}
        self.broker.publish("incident_updated", {"incident": updated, "kpis": self.db.get_kpis()})
        return HTTPStatus.OK, {"status": "OK", "incident": updated}

    def handle_add_hazard(self, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        title = str(body.get("title") or "").strip()
        reason = str(body.get("reason") or "").strip()
        severity = str(body.get("severity") or "AVOID_ROADBLOCK").strip()
        reported_by = str(body.get("reported_by") or "CORRIDOR-OPERATOR").strip()
        try:
            lat = float(body["lat"])
            lon = float(body["lon"])
            radius_m = int(body.get("radius_m", 300))
        except (KeyError, TypeError, ValueError):
            return HTTPStatus.BAD_REQUEST, {"error": "Valid lat, lon, and radius_m are required."}

        if not title or not reason:
            return HTTPStatus.BAD_REQUEST, {"error": "Title and reason are required."}

        hazard = self.db.add_road_hazard(title, reason, severity, lat, lon, max(50, min(5000, radius_m)), reported_by)
        hazards = self.db.list_road_hazards()
        self.broker.publish("hazards_updated", {"operator_hazards": hazards})
        return HTTPStatus.CREATED, {"status": "OK", "hazard": hazard, "operator_hazards": hazards}

    def handle_delete_hazard(self, hazard_id: str) -> tuple[int, dict[str, Any]]:
        deleted = self.db.delete_road_hazard(hazard_id)
        if not deleted:
            return HTTPStatus.NOT_FOUND, {"error": f"Hazard '{hazard_id}' not found."}
        hazards = self.db.list_road_hazards()
        self.broker.publish("hazards_updated", {"operator_hazards": hazards})
        return HTTPStatus.OK, {"status": "OK", "operator_hazards": hazards}

    def handle_update_beds(self, hospital_id: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        valid_ids = {h["id"] for h in self.config["hospitals"]}
        if hospital_id not in valid_ids:
            return HTTPStatus.NOT_FOUND, {"error": f"Unknown hospital '{hospital_id}'."}
        try:
            icu = int(body["available_icu_beds"])
            trauma = int(body["available_trauma_beds"])
        except (KeyError, TypeError, ValueError):
            return HTTPStatus.BAD_REQUEST, {"error": "Numeric available_icu_beds and available_trauma_beds required."}
        updated = self.db.update_hospital_beds(hospital_id, icu, trauma)
        hospitals = self._effective_hospitals()
        self.broker.publish("hospitals_updated", {"hospitals": hospitals})
        return HTTPStatus.OK, {"status": "OK", "updated": updated, "hospitals": hospitals}

    def handle_room_message(self, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        sender = str(body.get("sender") or "Control Room").strip()[:40]
        role = str(body.get("role") or "Coordinator").strip()[:30]
        message = str(body.get("message") or "").strip()[:320]
        if not message:
            return HTTPStatus.BAD_REQUEST, {"error": "Message cannot be empty."}
        entry = {
            "id": f"MSG-{int(time.time() * 1000)}",
            "timestamp_utc": utc_now_iso(),
            "sender": sender,
            "role": role,
            "message": message,
        }
        with self._room_lock:
            self._room_messages.append(entry)
            self._room_messages = self._room_messages[-50:]
            snapshot = list(self._room_messages)
        self.broker.publish("room_message", {"entry": entry, "messages": snapshot})
        return HTTPStatus.CREATED, {"status": "OK", "entry": entry, "messages": snapshot}


def make_handler(app: ResQNetApp, static_dir: Path = STATIC_DIR):
    """Create a request handler class bound to the given ResQNetApp instance."""

    class ResQNetRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            pass

        def _send_json(self, status: int, payload: dict[str, Any]) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(raw)

        def _read_body_json_or_text(self) -> dict[str, Any] | str | None:
            length = int(self.headers.get("Content-Length", "0"))
            raw_bytes = self.rfile.read(length) if length > 0 else b""
            text = raw_bytes.decode("utf-8", errors="replace").strip()
            if not text:
                return {}
            if text.startswith("RQ|"):
                return text
            try:
                return json.loads(text)
            except json.JSONDecodeError:
                return None

        def do_OPTIONS(self) -> None:
            self.send_response(HTTPStatus.NO_CONTENT)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            if path == "/api/v1/stream":
                self._handle_sse()
                return

            if path == "/api/v1/incidents":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "incidents": app.db.list_incidents(),
                        "kpis": app.db.get_kpis(),
                        "corridor": app.config["corridor"],
                        "thresholds": app.config["thresholds"],
                        "server_utc": utc_now_iso(),
                    },
                )
                return

            if path == "/api/v1/config":
                self._send_json(HTTPStatus.OK, app.public_corridor_config())
                return

            if path == "/api/v1/hazards":
                self._send_json(HTTPStatus.OK, {"operator_hazards": app.db.list_road_hazards()})
                return

            if path == "/api/v1/metrics":
                self._send_json(HTTPStatus.OK, app.get_metrics())
                return

            if path == "/api/v1/room/messages":
                with app._room_lock:
                    msgs = list(app._room_messages)
                self._send_json(HTTPStatus.OK, {"messages": msgs, "connected_consoles": app.broker.client_count()})
                return

            if path == "/api/v1/route":
                qs = parse_qs(parsed.query)
                try:
                    from_lat = float(qs["from_lat"][0])
                    from_lon = float(qs["from_lon"][0])
                    to_lat = float(qs["to_lat"][0])
                    to_lon = float(qs["to_lon"][0])
                except (KeyError, IndexError, ValueError):
                    self._send_json(
                        HTTPStatus.BAD_REQUEST,
                        {"error": "Provide numeric from_lat, from_lon, to_lat, and to_lon query params."},
                    )
                    return
                route = compute_road_route(
                    from_lat,
                    from_lon,
                    to_lat,
                    to_lon,
                    road_factor=float(app.config["corridor"].get("road_factor", 1.24)),
                )
                self._send_json(HTTPStatus.OK, route)
                return

            if path == "/api/v1/health":
                self._send_json(HTTPStatus.OK, {"status": "ONLINE", "server_utc": utc_now_iso()})
                return

            m_inc = re.fullmatch(r"/api/v1/incidents/([A-Za-z0-9_-]+)", path)
            if m_inc:
                inc = app.db.get_incident(m_inc.group(1))
                if inc is None:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Incident not found."})
                else:
                    self._send_json(HTTPStatus.OK, {"incident": inc})
                return

            self._serve_static(path)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            if path in ("/api/v1/telemetry/incident", "/api/incidents"):
                body = self._read_body_json_or_text()
                if body is None:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON body."})
                    return
                status, resp = app.ingest_telemetry(body)
                self._send_json(status, resp)
                return

            if path == "/api/v1/hazards":
                body = self._read_body_json_or_text()
                if not isinstance(body, dict):
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Expected JSON object."})
                    return
                status, resp = app.handle_add_hazard(body)
                self._send_json(status, resp)
                return

            if path == "/api/v1/room/messages":
                body = self._read_body_json_or_text()
                if not isinstance(body, dict):
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Expected JSON object."})
                    return
                status, resp = app.handle_room_message(body)
                self._send_json(status, resp)
                return

            m_beds = re.fullmatch(r"/api/v1/hospitals/([A-Za-z0-9_-]+)/beds", path)
            if m_beds:
                body = self._read_body_json_or_text()
                if not isinstance(body, dict):
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Expected JSON object."})
                    return
                status, resp = app.handle_update_beds(m_beds.group(1), body)
                self._send_json(status, resp)
                return

            m_supp = re.fullmatch(r"/api/v1/incidents/([A-Za-z0-9_-]+)/suppression", path)
            if m_supp:
                body = self._read_body_json_or_text()
                if not isinstance(body, dict):
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Expected JSON object."})
                    return
                status, resp = app.handle_suppression(m_supp.group(1), body)
                self._send_json(status, resp)
                return

            m_hosp = re.fullmatch(r"/api/v1/incidents/([A-Za-z0-9_-]+)/hospital-state", path)
            if m_hosp:
                body = self._read_body_json_or_text()
                if not isinstance(body, dict):
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Expected JSON object."})
                    return
                status, resp = app.handle_hospital_state(m_hosp.group(1), body)
                self._send_json(status, resp)
                return

            m_reroute = re.fullmatch(r"/api/v1/incidents/([A-Za-z0-9_-]+)/reroute", path)
            if m_reroute:
                body = self._read_body_json_or_text()
                if not isinstance(body, dict):
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Expected JSON object."})
                    return
                status, resp = app.handle_reroute(m_reroute.group(1), body)
                self._send_json(status, resp)
                return

            m_note = re.fullmatch(r"/api/v1/incidents/([A-Za-z0-9_-]+)/notes", path)
            if m_note:
                body = self._read_body_json_or_text()
                if not isinstance(body, dict):
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Expected JSON object."})
                    return
                status, resp = app.handle_add_note(m_note.group(1), body)
                self._send_json(status, resp)
                return

            m_res = re.fullmatch(r"/api/v1/incidents/([A-Za-z0-9_-]+)/resolve", path)
            if m_res:
                body = self._read_body_json_or_text()
                if not isinstance(body, dict):
                    body = {}
                status, resp = app.handle_resolve(m_res.group(1), body)
                self._send_json(status, resp)
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown endpoint {path}"})

        def do_DELETE(self) -> None:
            parsed = urlparse(self.path)
            m_haz = re.fullmatch(r"/api/v1/hazards/([A-Za-z0-9_-]+)", parsed.path)
            if m_haz:
                status, resp = app.handle_delete_hazard(m_haz.group(1))
                self._send_json(status, resp)
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown endpoint {parsed.path}"})

        def _handle_sse(self) -> None:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()

            q = app.broker.subscribe()
            try:
                with app._room_lock:
                    room_msgs = list(app._room_messages)
                snapshot = {
                    "incidents": app.db.list_incidents(),
                    "kpis": app.db.get_kpis(),
                    "operator_hazards": app.db.list_road_hazards(),
                    "hospitals": app._effective_hospitals(),
                    "room_messages": room_msgs,
                    "connected_consoles": app.broker.client_count(),
                    "server_utc": utc_now_iso(),
                }
                init_msg = f"event: snapshot\ndata: {json.dumps(snapshot)}\n\n"
                self.wfile.write(init_msg.encode("utf-8"))
                self.wfile.flush()

                while True:
                    try:
                        msg = q.get(timeout=15)
                        self.wfile.write(msg.encode("utf-8"))
                        self.wfile.flush()
                    except queue.Empty:
                        self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass
            finally:
                app.broker.unsubscribe(q)

        def _serve_static(self, url_path: str) -> None:
            rel = "index.html" if url_path in ("/", "") else url_path.lstrip("/")
            candidate = (static_dir / rel).resolve()
            if not str(candidate).startswith(str(static_dir.resolve())) or not candidate.is_file():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Resource not found."})
                return

            mime, _ = mimetypes.guess_type(str(candidate))
            data = candidate.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(data)

    return ResQNetRequestHandler


def create_server(
    host: str = "0.0.0.0",
    port: int = 8080,
    config_path: Path = DEFAULT_CONFIG_PATH,
    db_path: Path = DEFAULT_DB_PATH,
) -> tuple[ThreadingHTTPServer, ResQNetApp]:
    app = ResQNetApp(config_path=config_path, db_path=db_path)
    handler_cls = make_handler(app, STATIC_DIR)
    server = ThreadingHTTPServer((host, port), handler_cls)
    return server, app


def main() -> None:
    host = os.environ.get("RESQNET_HOST", "0.0.0.0")
    port = int(os.environ.get("RESQNET_PORT", "8080"))
    server, app = create_server(host=host, port=port)
    print(f"[ResQNet] Telemetry Ingestion & Command Console listening on http://{host}:{port}")
    print(f"[ResQNet] Corridor: {app.config['corridor']['name']}")
    print(f"[ResQNet] SQLite persistence: {app.db.db_path}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[ResQNet] Shutting down server.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
