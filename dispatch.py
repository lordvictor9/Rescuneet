"""Telemetry normalization, evidence labelling, and multi-agency dispatch logic."""

from __future__ import annotations

import json
import math
import threading
import urllib.error
import urllib.request
from typing import Any

from db import SUPPRESSION_ZONES, utc_now_iso

_ROUTE_CACHE: dict[tuple[float, float, float, float], dict[str, Any]] = {}
_ROUTE_CACHE_LOCK = threading.Lock()


def compute_road_route(
    from_lat: float,
    from_lon: float,
    to_lat: float,
    to_lon: float,
    road_factor: float = 1.24,
    fallback_speed_kmph: float = 58.0,
) -> dict[str, Any]:
    """
    Fetch an actual road-following driving path and plain-English turn-by-turn steps
    via OSRM, with caching and deterministic fallback if offline.
    """
    cache_key = (round(from_lat, 4), round(from_lon, 4), round(to_lat, 4), round(to_lon, 4))
    with _ROUTE_CACHE_LOCK:
        if cache_key in _ROUTE_CACHE:
            return _ROUTE_CACHE[cache_key]

    osrm_url = (
        f"https://router.project-osrm.org/route/v1/driving/"
        f"{from_lon:.6f},{from_lat:.6f};{to_lon:.6f},{to_lat:.6f}"
        f"?overview=full&geometries=geojson&steps=true"
    )
    try:
        req = urllib.request.Request(osrm_url, headers={"User-Agent": "ResQNet-Corridor/3.2"})
        with urllib.request.urlopen(req, timeout=4) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        if data.get("code") == "Ok" and data.get("routes"):
            route = data["routes"][0]
            coords = [[pt[1], pt[0]] for pt in route["geometry"]["coordinates"]]
            steps: list[dict[str, Any]] = []
            for leg in route.get("legs", []):
                for st in leg.get("steps", []):
                    man = st.get("maneuver", {})
                    m_type = str(man.get("type", "continue")).replace("_", " ").capitalize()
                    mod = str(man.get("modifier") or "").strip()
                    road_name = str(st.get("name") or "Corridor Road").strip() or "Corridor Road"
                    dist_m = float(st.get("distance", 0.0))
                    dur_s = float(st.get("duration", 0.0))
                    if m_type.lower() == "arrive":
                        instruction = "Arrive at destination"
                    elif m_type.lower() == "depart":
                        instruction = f"Head {mod or 'forward'} on {road_name}"
                    else:
                        instruction = f"{m_type} {mod} onto {road_name}".replace("  ", " ").strip()
                    steps.append(
                        {
                            "instruction": instruction,
                            "distance_m": round(dist_m),
                            "duration_min": round(dur_s / 60.0, 1),
                        }
                    )
            result = {
                "source": "osrm_live",
                "distance_km": round(float(route["distance"]) / 1000.0, 2),
                "duration_min": round(float(route["duration"]) / 60.0, 1),
                "geometry": coords,
                "steps": steps,
            }
            with _ROUTE_CACHE_LOCK:
                _ROUTE_CACHE[cache_key] = result
            return result
    except (urllib.error.URLError, TimeoutError, ValueError, KeyError, OSError):
        pass

    dist_km, eta_min = road_distance_and_eta(
        from_lat, from_lon, to_lat, to_lon, road_factor, fallback_speed_kmph
    )
    mid_lat = (from_lat + to_lat) / 2.0 + 0.004
    mid_lon = (from_lon + to_lon) / 2.0 - 0.003
    fallback = {
        "source": "corridor_fallback",
        "distance_km": dist_km,
        "duration_min": eta_min,
        "geometry": [[from_lat, from_lon], [mid_lat, mid_lon], [to_lat, to_lon]],
        "steps": [
            {
                "instruction": "Follow primary highway emergency corridor toward destination",
                "distance_m": round(dist_km * 1000),
                "duration_min": eta_min,
            }
        ],
    }
    with _ROUTE_CACHE_LOCK:
        _ROUTE_CACHE[cache_key] = fallback
    return fallback


SEAT_KEYS = (
    ("driver", "Driver (FL)"),
    ("front_passenger", "Front Passenger (FR)"),
    ("rear_left", "Rear Left (RL)"),
    ("rear_center", "Rear Center (RC)"),
    ("rear_right", "Rear Right (RR)"),
)


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Calculate great-circle distance in kilometers between two WGS84 points."""
    r = 6371.0
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lon2 - lon1)
    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lam / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
    return r * c


def road_distance_and_eta(
    lat1: float,
    lon1: float,
    lat2: float,
    lon2: float,
    road_factor: float,
    avg_speed_kmph: float,
) -> tuple[float, float]:
    """Estimate road distance (km) and travel ETA (minutes)."""
    straight_km = haversine_km(lat1, lon1, lat2, lon2)
    road_km = round(straight_km * road_factor, 2)
    speed = max(avg_speed_kmph, 10.0)
    eta_min = round((road_km / speed) * 60.0, 1)
    return road_km, eta_min


def field(value: Any, evidence: str, unit: str | None = None, note: str | None = None) -> dict[str, Any]:
    """Create an evidence-labelled telemetry field ('observed', 'estimated', 'unavailable')."""
    if evidence not in ("observed", "estimated", "unavailable"):
        raise ValueError(f"Invalid evidence tag: {evidence}")
    out: dict[str, Any] = {"value": value, "evidence": evidence}
    if unit is not None:
        out["unit"] = unit
    if note is not None:
        out["note"] = note
    return out


def parse_lora_compact_frame(raw_frame: str, gateway_id: str = "SX1262-GATEWAY") -> dict[str, Any]:
    """
    Parse compact LoRa frame emitted by ESP32-S3 firmware:
    RQ|<incident_id>|<timestamp_utc>|<lat>,<lon>|<severity>|<fire_risk>|<ppm>ppm|<temp>C|FLAME:<0|1>
    """
    parts = [p.strip() for p in raw_frame.strip().split("|")]
    if len(parts) < 9 or parts[0] != "RQ":
        raise ValueError("Invalid SX1262 compact LoRa frame format.")

    lat_str, lon_str = parts[3].split(",")
    ppm_val = float(parts[6].lower().replace("ppm", "").strip())
    temp_val = float(parts[7].upper().replace("C", "").strip())
    flame_flag = parts[8].split(":")[-1].strip() in ("1", "true", "TRUE")

    return {
        "incident_id": parts[1],
        "device_id": gateway_id,
        "timestamp_utc": parts[2],
        "trigger_source": "SX1262_LORA_EMERGENCY_FRAME",
        "transport_channel": "SX1262_LORA",
        "overall_severity": parts[4],
        "fire_fuel_telemetry": {
            "fuel_vapor_ppm": ppm_val,
            "engine_temp_c": temp_val,
            "ir_flame_detected": flame_flag,
            "fire_risk_level": parts[5],
        },
        "gnss": {
            "fix_valid": True,
            "lat": float(lat_str),
            "lon": float(lon_str),
        },
    }


def normalize_incoming_payload(payload: dict[str, Any] | str) -> dict[str, Any]:
    """Normalize either JSON telemetry from ESP32-S3 or a LoRa-to-HTTP gateway payload."""
    if isinstance(payload, str):
        return parse_lora_compact_frame(payload)
    if "raw_lora_frame" in payload and isinstance(payload["raw_lora_frame"], str):
        parsed = parse_lora_compact_frame(
            payload["raw_lora_frame"],
            gateway_id=str(payload.get("gateway_id") or payload.get("device_id") or "SX1262-GATEWAY"),
        )
        # Preserve optional gateway metadata if supplied
        if "rssi_dbm" in payload:
            parsed["rssi_dbm"] = payload["rssi_dbm"]
        if "snr_db" in payload:
            parsed["snr_db"] = payload["snr_db"]
        return parsed
    return dict(payload)


def evaluate_fire_risk(
    fuel_ppm: float | None,
    engine_temp_c: float | None,
    ev_temp_c: float | None,
    temp_rise_10s_c: float | None,
    ir_flame: bool | None,
    peak_g: float | None,
    thresholds: dict[str, Any],
) -> str:
    """Compute fire/thermal hazard classification from ECU sensor thresholds."""
    ff_cfg = thresholds["fire_and_fuel"]
    crash_cfg = thresholds["crash"]

    vapor = fuel_ppm or 0.0
    temp = engine_temp_c or 0.0
    ev_temp = ev_temp_c or 0.0
    rise = temp_rise_10s_c or 0.0
    flame = bool(ir_flame)
    crash_occurred = (peak_g or 0.0) >= crash_cfg["high_g_trigger_g"]

    if flame or temp >= ff_cfg["temp_critical_c"] or ev_temp >= ff_cfg["ev_battery_critical_c"]:
        return "CRITICAL_ACTIVE_FIRE"
    if (
        (vapor >= ff_cfg["fuel_vapor_critical_ppm"] and (crash_occurred or temp >= ff_cfg["temp_overheat_warn_c"] or rise >= ff_cfg["temp_rise_rate_10s_warn_c"]))
        or (vapor >= ff_cfg["fuel_vapor_warn_ppm"] and rise >= ff_cfg["temp_rise_rate_10s_warn_c"])
        or ev_temp >= ff_cfg["ev_battery_warn_c"]
    ):
        return "HIGH_FIRE_IGNITION_RISK"
    if (
        vapor >= ff_cfg["fuel_vapor_warn_ppm"]
        or temp >= ff_cfg["temp_overheat_warn_c"]
        or rise >= ff_cfg["temp_rise_rate_10s_warn_c"]
    ):
        return "ELEVATED_OVERHEAT_RISK"
    return "NORMAL"


def build_active_protection(
    raw: dict[str, Any],
    peak_g: float | None,
    rollover_est: bool,
    thresholds: dict[str, Any],
) -> dict[str, Any]:
    """Build Stage-3 Adaptive Airbag, Side Curtain & Seatbelt Pretensioner state."""
    ap_raw = raw.get("active_protection") or {}
    crash_cfg = thresholds["crash"]
    g_val = peak_g or 0.0

    if "front_airbags" in ap_raw:
        front_airbags = field(str(ap_raw["front_airbags"]), "observed")
    elif g_val >= crash_cfg["severe_impact_g"]:
        front_airbags = field("STAGE_2_FULL_ADAPTIVE", "estimated", note="Derived from ADXL372 peak G")
    elif g_val >= crash_cfg["high_g_trigger_g"]:
        front_airbags = field("STAGE_1_SOFT_ADAPTIVE", "estimated", note="Derived from ADXL372 peak G")
    else:
        front_airbags = field("STANDBY", "estimated", note="Below deployment G threshold")

    if "side_curtain_airbags" in ap_raw:
        side_curtains = field(str(ap_raw["side_curtain_airbags"]), "observed")
    elif rollover_est or g_val >= crash_cfg["severe_impact_g"]:
        side_curtains = field("DEPLOYED", "estimated", note="Derived from rollover/high-energy impact")
    else:
        side_curtains = field("STANDBY", "estimated")

    if "seatbelt_pretensioners" in ap_raw:
        pretensioners = field(str(ap_raw["seatbelt_pretensioners"]), "observed")
    elif g_val >= crash_cfg["severe_impact_g"] or rollover_est:
        pretensioners = field("ENGAGED_STAGE_2", "estimated")
    elif g_val >= crash_cfg["high_g_trigger_g"]:
        pretensioners = field("ENGAGED_STAGE_1", "estimated")
    else:
        pretensioners = field("STANDBY", "estimated")

    return {
        "stage_label": "STAGE_3_ACTIVE_PROTECTION",
        "front_airbags": front_airbags,
        "side_curtain_airbags": side_curtains,
        "seatbelt_pretensioners": pretensioners,
    }


def build_suppression_state(
    raw: dict[str, Any],
    fire_risk_level: str,
    propulsion: str,
    now_utc: str,
) -> dict[str, Any]:
    """Build 4-zone Nano-Foam / Aerosol Automatic Fire Suppression state."""
    raw_supp = (raw.get("active_protection") or {}).get("fire_suppression") or raw.get("fire_suppression") or {}
    is_ev = "EV" in propulsion.upper() or "HYBRID" in propulsion.upper() or "ELECTRIC" in propulsion.upper()

    zone_meta = {
        "engine_bay": ("Engine Bay", "Nano-Foam + Clean Aerosol"),
        "fuel_tank": ("Fuel Tank & Rail", "AFFF Nano-Foam Blanket"),
        "ev_battery": ("EV HV Battery Pack", "Thermal Encapsulation Mist / Aerosol"),
        "cabin_mist": ("Occupant Cabin", "Micro-Water / Non-Toxic Cooling Mist"),
    }

    zones: dict[str, Any] = {}
    for z_key in SUPPRESSION_ZONES:
        label, agent = zone_meta[z_key]
        if z_key in raw_supp and isinstance(raw_supp[z_key], dict):
            z_in = raw_supp[z_key]
            status = str(z_in.get("status", "STANDBY"))
            trigger_mode = str(z_in.get("trigger_mode", "ECU_REPORTED"))
            evidence = "observed"
        elif z_key in raw_supp and isinstance(raw_supp[z_key], str):
            status = raw_supp[z_key]
            trigger_mode = "ECU_REPORTED"
            evidence = "observed"
        else:
            evidence = "estimated"
            if fire_risk_level == "CRITICAL_ACTIVE_FIRE":
                if z_key == "engine_bay":
                    status = "AUTO_DISCHARGED"
                    trigger_mode = "ECU_AUTO_THERMAL_FLAME"
                elif z_key == "ev_battery" and is_ev:
                    status = "AUTO_DISCHARGED"
                    trigger_mode = "ECU_AUTO_EV_THERMAL"
                elif z_key == "fuel_tank" and not is_ev:
                    status = "ARMED"
                    trigger_mode = "PRE_ARMED_HAZARD"
                else:
                    status = "ARMED"
                    trigger_mode = "PRE_ARMED_HAZARD"
            elif fire_risk_level == "HIGH_FIRE_IGNITION_RISK":
                status = "ARMED"
                trigger_mode = "PRE_ARMED_VAPOR_HEAT"
            else:
                status = "STANDBY"
                trigger_mode = "MONITORING"

        zones[z_key] = {
            "zone_id": z_key,
            "label": label,
            "agent_type": agent,
            "status": status,
            "trigger_mode": trigger_mode,
            "evidence": evidence,
            "last_updated_utc": now_utc,
            "operator_id": None,
        }

    return {
        "zones": zones,
        "last_operator_action_utc": None,
    }


def build_context_packet(
    raw: dict[str, Any],
    fire_risk_level: str,
    transport_channel: str,
    thresholds: dict[str, Any],
) -> tuple[dict[str, Any], int]:
    """Construct the 4-card evidence-labelled Crash Context Packet and occupant count."""
    vp = raw.get("vehicle_profile") or {}
    ff = raw.get("fire_fuel_telemetry") or {}
    gnss = raw.get("gnss") or {}
    power = raw.get("power") or {}
    seats_raw = raw.get("seat_occupancy") or raw.get("occupants") or {}
    watch_raw = raw.get("smartwatch_vitals") or raw.get("biometrics")

    # Card 1: Vehicle & Hazards
    vehicle_type = vp.get("vehicle_type")
    propulsion = vp.get("propulsion")
    fuel_ppm = ff.get("fuel_vapor_ppm")
    engine_temp_c = ff.get("engine_temp_c")
    ev_temp_c = ff.get("ev_battery_temp_c")
    temp_rise_10s = ff.get("temp_rise_10s_c")
    ir_flame = ff.get("ir_flame_detected")

    hazmat_flags: list[str] = []
    if fuel_ppm is not None and float(fuel_ppm) >= thresholds["fire_and_fuel"]["fuel_vapor_warn_ppm"]:
        hazmat_flags.append("HYDROCARBON_VAPOR_LEAK")
    if engine_temp_c is not None and float(engine_temp_c) >= thresholds["fire_and_fuel"]["temp_overheat_warn_c"]:
        hazmat_flags.append("THERMAL_OVERHEAT")
    if ev_temp_c is not None and float(ev_temp_c) >= thresholds["fire_and_fuel"]["ev_battery_warn_c"]:
        hazmat_flags.append("EV_CELL_THERMAL_RISK")
    if ir_flame:
        hazmat_flags.append("OPTICAL_IR_FLAME_DETECTED")

    card1 = {
        "vehicle_type": field(vehicle_type, "observed") if vehicle_type else field("Passenger Vehicle (Class Unspecified)", "unavailable"),
        "propulsion": field(propulsion, "observed") if propulsion else field("Unspecified Propulsion", "unavailable"),
        "fuel_vapor_ppm": field(round(float(fuel_ppm), 1), "observed", "ppm") if fuel_ppm is not None else field(None, "unavailable", "ppm"),
        "engine_temp_c": field(round(float(engine_temp_c), 1), "observed", "°C") if engine_temp_c is not None else field(None, "unavailable", "°C"),
        "ev_battery_temp_c": field(round(float(ev_temp_c), 1), "observed", "°C") if ev_temp_c is not None else field(None, "unavailable", "°C"),
        "temp_rise_10s_c": field(round(float(temp_rise_10s), 1), "observed", "°C/10s") if temp_rise_10s is not None else field(None, "unavailable", "°C/10s"),
        "ir_flame_detected": field(bool(ir_flame), "observed") if ir_flame is not None else field(None, "unavailable"),
        "fire_risk_level": field(fire_risk_level, "observed" if ff else "estimated"),
        "hazmat_flags": hazmat_flags,
    }

    # Card 2: Passengers & 5-Seat Cabin Grid
    seat_grid: list[dict[str, Any]] = []
    observed_seat_data = isinstance(seats_raw, dict) and any(k in seats_raw for k, _ in SEAT_KEYS)
    occupied_count = 0

    for seat_key, seat_label in SEAT_KEYS:
        if observed_seat_data and seat_key in seats_raw:
            seat_val = seats_raw[seat_key]
            if isinstance(seat_val, dict):
                occ = bool(seat_val.get("occupied", False))
                belt = seat_val.get("seatbelt_fastened")
                airbag_suppressed = seat_val.get("airbag_suppressed")
            else:
                occ = bool(seat_val)
                belt = None
                airbag_suppressed = None
            if occ:
                occupied_count += 1
            seat_grid.append(
                {
                    "seat_id": seat_key,
                    "label": seat_label,
                    "occupied": occ,
                    "seatbelt_fastened": belt,
                    "airbag_suppressed": airbag_suppressed,
                    "evidence": "observed",
                }
            )
        else:
            # Driver seat assumed occupied in active crash/SOS if seat sensors absent
            is_driver = seat_key == "driver"
            if is_driver:
                occupied_count += 1
            seat_grid.append(
                {
                    "seat_id": seat_key,
                    "label": seat_label,
                    "occupied": True if is_driver else None,
                    "seatbelt_fastened": None,
                    "airbag_suppressed": None,
                    "evidence": "estimated" if is_driver else "unavailable",
                }
            )

    explicit_count = seats_raw.get("total_count") if isinstance(seats_raw, dict) else None
    if explicit_count is not None:
        est_occupants = int(explicit_count)
        count_field = field(est_occupants, "observed", "occupants")
    elif observed_seat_data:
        est_occupants = occupied_count
        count_field = field(est_occupants, "observed", "occupants")
    else:
        est_occupants = max(1, occupied_count)
        count_field = field(est_occupants, "estimated", "occupants", "Seat occupancy sensors absent; driver assumed")

    card2 = {
        "occupant_count": count_field,
        "seats": seat_grid,
    }

    # Card 3: Optional BLE Smartwatch Biometrics (Never clinical diagnosis)
    if isinstance(watch_raw, dict) and any(
        watch_raw.get(k) is not None for k in ("pulse_bpm", "spo2_pct", "systolic_bp", "diastolic_bp")
    ):
        pulse = watch_raw.get("pulse_bpm")
        spo2 = watch_raw.get("spo2_pct")
        sys_bp = watch_raw.get("systolic_bp")
        dia_bp = watch_raw.get("diastolic_bp")
        bp_str = f"{sys_bp}/{dia_bp}" if sys_bp is not None and dia_bp is not None else None
        card3 = {
            "wearable_connected": True,
            "wearer_seat": field(watch_raw.get("wearer_seat", "driver"), "observed" if "wearer_seat" in watch_raw else "estimated"),
            "device_name": field(watch_raw.get("device_name", "BLE Wearable"), "observed" if "device_name" in watch_raw else "unavailable"),
            "pulse_bpm": field(pulse, "observed", "bpm") if pulse is not None else field("UNAVAILABLE", "unavailable"),
            "spo2_pct": field(spo2, "observed", "%") if spo2 is not None else field("UNAVAILABLE", "unavailable"),
            "blood_pressure_mmhg": field(bp_str, "observed", "mmHg") if bp_str is not None else field("UNAVAILABLE", "unavailable"),
            "clinical_disclaimer": "Non-diagnostic BLE telemetry only. Not a clinical medical diagnosis.",
        }
    else:
        card3 = {
            "wearable_connected": False,
            "wearer_seat": field("UNAVAILABLE", "unavailable"),
            "device_name": field("UNAVAILABLE", "unavailable"),
            "pulse_bpm": field("UNAVAILABLE", "unavailable"),
            "spo2_pct": field("UNAVAILABLE", "unavailable"),
            "blood_pressure_mmhg": field("UNAVAILABLE", "unavailable"),
            "clinical_disclaimer": "No BLE smartwatch paired or worn. Sensor data is never a clinical diagnosis.",
        }

    # Card 4: Impact Dynamics & UPS Power Reliability
    peak_g = raw.get("adxl372_peak_g")
    roll_deg = raw.get("mpu6050_roll_deg")
    pitch_deg = raw.get("mpu6050_pitch_deg")
    rollover_est = raw.get("rollover_detected")
    if rollover_est is None and (roll_deg is not None or pitch_deg is not None):
        limit = thresholds["crash"]["rollover_angle_deg"]
        rollover_est = abs(float(roll_deg or 0.0)) >= limit or abs(float(pitch_deg or 0.0)) >= limit

    veh_12v = power.get("vehicle_12v_present")
    vbat = power.get("ups_battery_v")
    ups_backup_min = round(max(0.0, (float(vbat) - 3.2) * 180.0), 0) if vbat is not None else None

    card4 = {
        "adxl372_peak_g": field(round(float(peak_g), 2), "observed", "g") if peak_g is not None else field(None, "unavailable", "g"),
        "mpu6050_roll_deg": field(round(float(roll_deg), 1), "observed", "°") if roll_deg is not None else field(None, "unavailable", "°"),
        "mpu6050_pitch_deg": field(round(float(pitch_deg), 1), "observed", "°") if pitch_deg is not None else field(None, "unavailable", "°"),
        "rollover_detected": field(bool(rollover_est), "observed" if "rollover_detected" in raw else ("estimated" if roll_deg is not None else "unavailable")),
        "speed_kmph": field(round(float(gnss["speed_kmph"]), 1), "observed", "km/h") if gnss.get("speed_kmph") is not None else field(None, "unavailable", "km/h"),
        "gnss_hdop": field(round(float(gnss["hdop"]), 2), "observed") if gnss.get("hdop") is not None else field(None, "unavailable"),
        "vehicle_12v_present": field(bool(veh_12v), "observed") if veh_12v is not None else field(None, "unavailable"),
        "ups_battery_v": field(round(float(vbat), 2), "observed", "V") if vbat is not None else field(None, "unavailable", "V"),
        "ups_backup_est_min": field(int(ups_backup_min), "estimated", "min") if ups_backup_min is not None else field(None, "unavailable", "min"),
        "transport_channel": field(transport_channel, "observed"),
    }

    return (
        {
            "vehicle_and_hazards": card1,
            "passengers_and_seats": card2,
            "smartwatch_biometrics": card3,
            "impact_and_power": card4,
        },
        est_occupants,
    )


def _score_hospital(
    hosp: dict[str, Any],
    road_km: float,
    eta_min: float,
    fire_risk_level: str,
    severity: str,
) -> float:
    """Rank hospitals by proximity, trauma/burn match, and bed capacity."""
    score = eta_min * 2.0 + road_km * 0.8
    burn_needed = fire_risk_level in ("HIGH_FIRE_IGNITION_RISK", "CRITICAL_ACTIVE_FIRE")
    severe_trauma = "LEVEL-1" in severity.upper() or "SEVERE" in severity.upper() or "CRITICAL" in severity.upper()

    if severe_trauma and "LEVEL-1" not in hosp.get("trauma_level", "").upper():
        score += 18.0
    if burn_needed and "LEVEL-1 BURN" not in hosp.get("burn_level", "").upper():
        score += 14.0
    if int(hosp.get("available_icu_beds", 0)) <= 0:
        score += 35.0
    if int(hosp.get("available_trauma_beds", 0)) <= 0:
        score += 25.0
    return round(score, 2)


def calculate_multi_agency_dispatch(
    incident_id: str,
    timestamp_utc: str,
    lat: float,
    lon: float,
    gnss_valid: bool,
    overall_severity: str,
    fire_risk_level: str,
    fuel_vapor_ppm: float | None,
    engine_temp_c: float | None,
    ir_flame_detected: bool | None,
    suppression: dict[str, Any],
    context_packet: dict[str, Any],
    config: dict[str, Any],
    forced_hospital_id: str | None = None,
) -> dict[str, Any]:
    """Compute Fire, Police, Ambulance Route A, and Hospital Route B dispatches."""
    corridor = config["corridor"]
    road_factor = float(corridor.get("road_factor", 1.24))
    speeds = corridor["average_speeds_kmph"]

    maps_url = f"https://maps.google.com/?q={lat:.6f},{lon:.6f}"
    osm_url = f"https://www.openstreetmap.org/?mlat={lat:.6f}&mlon={lon:.6f}#map=16/{lat:.6f}/{lon:.6f}"

    # 1. Nearest Fire & Hazmat Station
    fire_candidates = []
    for fs in config["fire_stations"]:
        dist_km, eta_min = road_distance_and_eta(
            fs["lat"], fs["lon"], lat, lon, road_factor, speeds["fire_tender"]
        )
        fire_candidates.append({**fs, "distance_km": dist_km, "eta_min": eta_min})
    fire_candidates.sort(key=lambda x: x["distance_km"])
    nearest_fire = fire_candidates[0]

    discharged_zones = [
        z["label"]
        for z in suppression.get("zones", {}).values()
        if z.get("status") in ("AUTO_DISCHARGED", "MANUAL_DISCHARGED", "CONFIRMED_EXTINGUISHED")
    ]
    armed_zones = [
        z["label"] for z in suppression.get("zones", {}).values() if z.get("status") == "ARMED"
    ]
    supp_summary = (
        f"Discharged: {', '.join(discharged_zones)}"
        if discharged_zones
        else (f"Armed: {', '.join(armed_zones)}" if armed_zones else "Standby")
    )

    vapor_txt = f"{fuel_vapor_ppm:.0f} ppm" if fuel_vapor_ppm is not None else "N/A"
    temp_txt = f"{engine_temp_c:.1f}°C" if engine_temp_c is not None else "N/A"
    flame_txt = "ACTIVE IR FLAME" if ir_flame_detected else "No optical flame"

    fire_alert_text = (
        f"[RESQNET FIRE & HAZMAT DISPATCH] ID: {incident_id}\n"
        f"INCIDENT TIME (UTC): {timestamp_utc}\n"
        f"PIN-POINT GPS: {lat:.6f}, {lon:.6f} ({'GNSS LOCK' if gnss_valid else 'LAST KNOWN FIX'})\n"
        f"MAP LINK: {maps_url}\n"
        f"SEVERITY: {overall_severity}\n"
        f"FUEL/FIRE RISK: {fire_risk_level} | Vapor: {vapor_txt} | Temp: {temp_txt} | {flame_txt}\n"
        f"AUTO-SUPPRESSION: {supp_summary}\n"
        f"DISPATCH UNIT: {nearest_fire['name']} ({nearest_fire['distance_km']} km, ETA {nearest_fire['eta_min']} min)"
    )
    nearest_fire["alert_message"] = fire_alert_text
    nearest_fire["maps_url"] = maps_url
    nearest_fire["osm_url"] = osm_url
    nearest_fire["suppression_summary"] = supp_summary

    # 2. Nearest Police Station / Highway Patrol
    police_candidates = []
    for ps in config["police_stations"]:
        dist_km, eta_min = road_distance_and_eta(
            ps["lat"], ps["lon"], lat, lon, road_factor, speeds["police_patrol"]
        )
        police_candidates.append({**ps, "distance_km": dist_km, "eta_min": eta_min})
    police_candidates.sort(key=lambda x: x["distance_km"])
    nearest_police = police_candidates[0]

    perimeter_action = (
        "ESTABLISH 150M HAZMAT/FIRE EXCLUSION PERIMETER & CLEAR AMBULANCE CORRIDOR"
        if fire_risk_level in ("HIGH_FIRE_IGNITION_RISK", "CRITICAL_ACTIVE_FIRE")
        else "SECURE CRASH SCENE PERIMETER & CLEAR EMERGENCY RESPONSE LANE"
    )
    police_alert_text = (
        f"[RESQNET POLICE / HIGHWAY PATROL DISPATCH] ID: {incident_id}\n"
        f"INCIDENT TIME (UTC): {timestamp_utc}\n"
        f"PIN-POINT GPS: {lat:.6f}, {lon:.6f} ({'GNSS LOCK' if gnss_valid else 'LAST KNOWN FIX'})\n"
        f"MAP LINK: {maps_url}\n"
        f"SEVERITY: {overall_severity}\n"
        f"TRAFFIC/PERIMETER ACTION: {perimeter_action}\n"
        f"DISPATCH UNIT: {nearest_police['name']} ({nearest_police['distance_km']} km, ETA {nearest_police['eta_min']} min)"
    )
    nearest_police["alert_message"] = police_alert_text
    nearest_police["maps_url"] = maps_url
    nearest_police["perimeter_action"] = perimeter_action

    # 3. Nearest Ambulance (RouteSync Route A: Ambulance -> Crash)
    amb_candidates = []
    for amb in config["ambulance_bases"]:
        dist_km, eta_min = road_distance_and_eta(
            amb["lat"], amb["lon"], lat, lon, road_factor, speeds["ambulance_route_a"]
        )
        amb_candidates.append({**amb, "distance_km": dist_km, "eta_min": eta_min})
    amb_candidates.sort(key=lambda x: x["distance_km"])
    nearest_amb = amb_candidates[0]

    # 4. Rank Hospitals & Compute RouteSync Route B (Crash -> Hospital)
    ranked_hospitals: list[dict[str, Any]] = []
    for h in config["hospitals"]:
        dist_km, eta_min = road_distance_and_eta(
            lat, lon, h["lat"], h["lon"], road_factor, speeds["ambulance_route_b"]
        )
        rank_score = _score_hospital(h, dist_km, eta_min, fire_risk_level, overall_severity)
        ranked_hospitals.append(
            {
                **h,
                "distance_km": dist_km,
                "eta_min": eta_min,
                "total_routesync_eta_min": round(nearest_amb["eta_min"] + eta_min, 1),
                "rank_score": rank_score,
            }
        )
    ranked_hospitals.sort(key=lambda x: x["rank_score"])

    selected_hospital = ranked_hospitals[0]
    if forced_hospital_id:
        for h in ranked_hospitals:
            if h["id"] == forced_hospital_id:
                selected_hospital = h
                break

    occ_val = context_packet["passengers_and_seats"]["occupant_count"]["value"]
    occ_ev = context_packet["passengers_and_seats"]["occupant_count"]["evidence"]
    watch = context_packet["smartwatch_biometrics"]
    watch_note = (
        f"Pulse {watch['pulse_bpm']['value']} bpm / SpO2 {watch['spo2_pct']['value']}% (non-diagnostic wearable)"
        if watch["wearable_connected"]
        else "Smartwatch biometrics UNAVAILABLE"
    )

    trauma_ready_payloads = {
        "whatsapp_business": {
            "to": selected_hospital["whatsapp_number"],
            "template": "resqnet_traumaready_prealert_v3",
            "body": (
                f"TRAUMAREADY PRE-ALERT | {incident_id}\n"
                f"Receiving: {selected_hospital['name']} ({selected_hospital['trauma_level']} / {selected_hospital['burn_level']})\n"
                f"Incident Time: {timestamp_utc} | Severity: {overall_severity}\n"
                f"Occupants: {occ_val} ({occ_ev}) | Fire Risk: {fire_risk_level}\n"
                f"RouteSync: Amb->Crash {nearest_amb['eta_min']}m + Crash->Hosp {selected_hospital['eta_min']}m = {selected_hospital['total_routesync_eta_min']}m total\n"
                f"Wearable: {watch_note} | GPS: {maps_url}"
            ),
        },
        "sms_fallback": {
            "to": selected_hospital["sms_number"],
            "body": (
                f"RESQNET TRAUMAREADY {incident_id}: {overall_severity}, Fire={fire_risk_level}, "
                f"Occupants={occ_val}({occ_ev}), ETA={selected_hospital['total_routesync_eta_min']}m. GPS {lat:.5f},{lon:.5f}"
            ),
        },
        "automated_voice_escalation": {
            "to": selected_hospital["voice_escalation_number"],
            "tts_script": (
                f"ResQNet TraumaReady critical pre-alert for {selected_hospital['name']}. "
                f"Incident {incident_id}. Severity {overall_severity}. "
                f"Estimated {occ_val} occupant or occupants. Fire hazard {fire_risk_level}. "
                f"Combined ambulance arrival in {selected_hospital['total_routesync_eta_min']} minutes. "
                f"Confirm bay readiness on the TraumaReady console."
            ),
        },
    }

    return {
        "corridor_name": corridor["name"],
        "maps_url": maps_url,
        "osm_url": osm_url,
        "fire_station": nearest_fire,
        "police_station": nearest_police,
        "ambulance": nearest_amb,
        "selected_hospital": selected_hospital,
        "hospitals_ranked": ranked_hospitals,
        "routesync": {
            "route_a": {
                "label": "Route A: Ambulance -> Crash",
                "from_name": nearest_amb["callsign"],
                "from_lat": nearest_amb["lat"],
                "from_lon": nearest_amb["lon"],
                "to_lat": lat,
                "to_lon": lon,
                "distance_km": nearest_amb["distance_km"],
                "eta_min": nearest_amb["eta_min"],
            },
            "route_b": {
                "label": "Route B: Crash -> Hospital",
                "from_lat": lat,
                "from_lon": lon,
                "to_name": selected_hospital["name"],
                "to_lat": selected_hospital["lat"],
                "to_lon": selected_hospital["lon"],
                "distance_km": selected_hospital["distance_km"],
                "eta_min": selected_hospital["eta_min"],
            },
            "total_eta_min": selected_hospital["total_routesync_eta_min"],
        },
        "trauma_ready_payloads": trauma_ready_payloads,
    }


def dispatch_external_webhooks(
    config: dict[str, Any],
    incident_id: str,
    dispatch_data: dict[str, Any],
) -> list[dict[str, str]]:
    """
    Attempt HTTP webhook delivery ONLY when gateway URLs are configured in config.json.
    Records delivery attempt or local queue readiness in the audit log without mocking.
    """
    now = utc_now_iso()
    gateways = config.get("gateways", {})
    timeout = int(gateways.get("webhook_timeout_seconds", 4))
    entries: list[dict[str, str]] = []

    def _post_if_configured(url: str, channel: str, target: str, payload: dict[str, Any]) -> None:
        if not url:
            entries.append(
                {
                    "timestamp_utc": now,
                    "channel": channel,
                    "event_type": "DISPATCH_PAYLOAD_READY",
                    "target": target,
                    "status": "READY_GATEWAY_UNCONFIGURED",
                    "detail": f"Payload generated and queued; configure gateway URL in config.json for live external transmission.",
                }
            )
            return
        try:
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                entries.append(
                    {
                        "timestamp_utc": now,
                        "channel": channel,
                        "event_type": "DISPATCH_TRANSMITTED",
                        "target": target,
                        "status": f"HTTP_{resp.status}",
                        "detail": f"Delivered live webhook to {url}",
                    }
                )
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            entries.append(
                {
                    "timestamp_utc": now,
                    "channel": channel,
                    "event_type": "DISPATCH_DELIVERY_FAILED",
                    "target": target,
                    "status": "RETRY_NEEDED",
                    "detail": f"Webhook delivery error: {exc}",
                }
            )

    _post_if_configured(
        gateways.get("fire_dispatch_webhook_url", ""),
        "FIRE_HAZMAT_GATEWAY",
        dispatch_data["fire_station"]["name"],
        {"incident_id": incident_id, "alert": dispatch_data["fire_station"]["alert_message"]},
    )
    _post_if_configured(
        gateways.get("police_dispatch_webhook_url", ""),
        "POLICE_ERSS_GATEWAY",
        dispatch_data["police_station"]["name"],
        {"incident_id": incident_id, "alert": dispatch_data["police_station"]["alert_message"]},
    )
    _post_if_configured(
        gateways.get("whatsapp_business_api_url", ""),
        "WHATSAPP_BUSINESS",
        dispatch_data["selected_hospital"]["name"],
        dispatch_data["trauma_ready_payloads"]["whatsapp_business"],
    )
    _post_if_configured(
        gateways.get("sms_gateway_url", ""),
        "SMS_FALLBACK",
        dispatch_data["selected_hospital"]["sms_number"],
        dispatch_data["trauma_ready_payloads"]["sms_fallback"],
    )
    _post_if_configured(
        gateways.get("voice_escalation_url", ""),
        "VOICE_ESCALATION",
        dispatch_data["selected_hospital"]["voice_escalation_number"],
        dispatch_data["trauma_ready_payloads"]["automated_voice_escalation"],
    )
    return entries
