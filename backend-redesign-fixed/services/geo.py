"""Amazon Location Service helpers + live volunteer GPS coordinate storage."""
import math
import time
import uuid
from decimal import Decimal

import db
import models as m

_location = None

DEFAULT_COORDS = {
    "cp_01": (12.9716, 77.5946),
    "cp_02": (12.9825, 77.6081),
    "cp_03": (12.9612, 77.6387),
    "cp_04": (12.9538, 77.5682),
    "sh_01": (12.9784, 77.5762),
    "sh_02": (12.9592, 77.5855),
    "sh_03": (12.9767, 77.5713),
    "sh_04": (12.9685, 77.6194),
    "sh_05": (12.9489, 77.5968),
}


def _client():
    global _location
    if _location is None:
        import boto3
        _location = boto3.client("location", region_name=m.AWS_REGION)
    return _location


def _valid_coord(val, low, high):
    if isinstance(val, bool):
        return None
    try:
        num = float(val)
        if math.isfinite(num) and low <= num <= high:
            return round(num, 6)
    except (TypeError, ValueError):
        pass
    return None


def attach_coords(points, shelters):
    for p in points:
        if "lat" not in p or "lng" not in p:
            lat, lng = DEFAULT_COORDS.get(p.get("point_id"), (12.9716, 77.5946))
            p["lat"] = lat
            p["lng"] = lng
    for sh in shelters:
        if "lat" not in sh or "lng" not in sh:
            lat, lng = DEFAULT_COORDS.get(sh.get("shelter_id"), (12.9750, 77.5850))
            sh["lat"] = lat
            sh["lng"] = lng


def update_volunteer_location(volunteer, lat, lng, claim_id=None):
    name = str(volunteer or "").strip()[:30]
    nlat = _valid_coord(lat, -90.0, 90.0)
    nlng = _valid_coord(lng, -180.0, 180.0)
    if not name or nlat is None or nlng is None:
        raise m.ApiError(400, "INVALID", "Valid volunteer name, lat (-90..90), and lng (-180..180) are required.")

    now = int(time.time())
    dlat = Decimal(str(nlat))
    dlng = Decimal(str(nlng))
    claims = db.scan(m.CLAIMS_TABLE)
    updated = 0
    for c in claims:
        if c.get("status") not in (m.CLAIMED, m.PROOF_SUBMITTED):
            continue
        if claim_id and c.get("claim_id") != claim_id:
            continue
        if not m.same_person(c.get("volunteer"), name):
            continue
        try:
            db.transact([{
                "table": m.CLAIMS_TABLE,
                "key": {"claim_id": c["claim_id"]},
                "cond": "#status = :cur",
                "update": "SET #volunteer_lat = :lat, #volunteer_lng = :lng, #location_updated_at = :ts",
                "values": {":cur": c["status"], ":lat": dlat, ":lng": dlng, ":ts": now},
            }])
            updated += 1
        except db.TransactionFailed:
            continue

    try:
        vols = db.scan(m.VOLUNTEERS_TABLE)
        match = next((v for v in vols if not m.is_account_row(v) and m.same_person(v.get("name"), name)), None)
        if match:
            db.transact([{
                "table": m.VOLUNTEERS_TABLE,
                "key": {"volunteer_id": match["volunteer_id"]},
                "update": "SET #lat = :lat, #lng = :lng, #location_updated_at = :ts",
                "values": {":lat": dlat, ":lng": dlng, ":ts": now},
            }])
        else:
            db.put(m.VOLUNTEERS_TABLE, {
                "volunteer_id": "v_" + uuid.uuid4().hex[:8],
                "name": name,
                "created_at": now * 1000,
                "lat": dlat,
                "lng": dlng,
                "location_updated_at": now,
            })
    except Exception:
        pass

    return {"volunteer": name, "lat": nlat, "lng": nlng, "updated_claims": updated, "timestamp": now}


def _haversine_km(lat1, lng1, lat2, lng2):
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a)), 2)


def calculate_route(from_lng, from_lat, to_lng, to_lat):
    flng = _valid_coord(from_lng, -180.0, 180.0)
    flat = _valid_coord(from_lat, -90.0, 90.0)
    tlng = _valid_coord(to_lng, -180.0, 180.0)
    tlat = _valid_coord(to_lat, -90.0, 90.0)
    if None in (flng, flat, tlng, tlat):
        raise m.ApiError(400, "INVALID", "Valid from/to coordinates are required.")

    if m.ROUTE_CALCULATOR:
        try:
            res = _client().calculate_route(
                CalculatorName=m.ROUTE_CALCULATOR,
                DeparturePosition=[flng, flat],
                DestinationPosition=[tlng, tlat],
                TravelMode="Car",
                DistanceUnit="Kilometers",
            )
            summary = res.get("Summary", {})
            dist = round(float(summary.get("Distance", 0)), 2)
            dur_min = max(1, round(float(summary.get("DurationSeconds", 0)) / 60))
            return {
                "source": "aws-location",
                "distance_km": dist,
                "duration_min": dur_min,
                "geometry": [[flng, flat], [tlng, tlat]],
            }
        except Exception:
            pass

    dist = _haversine_km(flat, flng, tlat, tlng)
    dur_min = max(2, round((dist / 22.0) * 60))
    return {
        "source": "estimate",
        "distance_km": dist,
        "duration_min": dur_min,
        "geometry": [[flng, flat], [tlng, tlat]],
    }
