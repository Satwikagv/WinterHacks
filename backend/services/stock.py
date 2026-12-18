import json
import os
import uuid

import db
import models as m
from services import geo, media, volunteers


def add_bundle(point_id, item_type, qty):
    q = m.positive_int(qty)
    if item_type not in m.ITEM_TYPES or not q or not point_id:
        raise m.ApiError(400, "INVALID", "point_id, item_type (blanket or jacket) and a positive qty are required.")
    if not db.get(m.POINTS_TABLE, {"point_id": point_id}):
        raise m.ApiError(404, "NOT_FOUND", "Collection point not found.")

    existing = next(
        (
            b for b in db.scan(m.BUNDLES_TABLE)
            if b.get("point_id") == point_id
            and b.get("item_type") == item_type
            and b.get("status") == m.AVAILABLE
        ),
        None,
    )
    if existing:
        try:
            db.transact([{
                "table": m.BUNDLES_TABLE,
                "key": {"bundle_id": existing["bundle_id"]},
                "cond": "#status = :av AND #version = :ev",
                "update": "ADD #qty :q, #version :one",
                "values": {":av": m.AVAILABLE, ":ev": int(existing["version"]), ":q": q, ":one": 1},
            }])
            return db.get(m.BUNDLES_TABLE, {"bundle_id": existing["bundle_id"]})
        except db.TransactionFailed:
            pass

    item = {"bundle_id": "b_" + uuid.uuid4().hex[:8], "point_id": point_id, "item_type": item_type,
            "qty": q, "status": m.AVAILABLE, "version": 1}
    db.put(m.BUNDLES_TABLE, item)
    return item


def full_state():
    points = db.scan(m.POINTS_TABLE)
    shelters = db.scan(m.SHELTERS_TABLE)
    geo.attach_coords(points, shelters)
    claims = sorted(db.scan(m.CLAIMS_TABLE), key=lambda x: -int(x["created_at"]))
    media.attach_photo_urls(claims)
    bundles = [b for b in sorted(db.scan(m.BUNDLES_TABLE), key=lambda x: x["bundle_id"]) if b.get("status") != m.CONSUMED]
    return {
        "points": points,
        "shelters": shelters,
        "bundles": bundles,
        "requests": sorted(db.scan(m.REQUESTS_TABLE), key=lambda x: x["request_id"]),
        "claims": claims,
        "volunteers": volunteers.list_volunteers(claims),
    }


def seed_if_empty():
    """First run (or partially seeded DB): load any empty table from seed_data.json.
    Only inserts into tables that are currently empty, so it never overwrites live data."""
    has_points = bool(db.scan(m.POINTS_TABLE))
    has_shelters = bool(db.scan(m.SHELTERS_TABLE))
    has_bundles = bool(db.scan(m.BUNDLES_TABLE))
    has_requests = bool(db.scan(m.REQUESTS_TABLE))
    if has_points and has_shelters and has_bundles and has_requests:
        return False

    path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "seed_data.json")
    with open(path) as f:
        data = json.load(f)
    for b in data["bundles"]:
        b.update(status=m.AVAILABLE, version=1)
    for r in data["requests"]:
        r.update(qty_allocated=0, qty_delivered=0, qty_open=r["qty_needed"], version=1)

    targets = (
        (has_points, m.POINTS_TABLE, "points", "point_id"),
        (has_shelters, m.SHELTERS_TABLE, "shelters", "shelter_id"),
        (has_bundles, m.BUNDLES_TABLE, "bundles", "bundle_id"),
        (has_requests, m.REQUESTS_TABLE, "requests", "request_id"),
    )
    seeded_any = False
    for exists, table, key, pk in targets:
        if exists:
            continue
        for item in data[key]:
            if not db.get(table, {pk: item[pk]}):
                db.put(table, item)
                seeded_any = True
    return seeded_any


def seed():
    """One-time starting data. Run from the Lambda console Test tab with {"action": "seed"}.
    Seeds any table that is currently empty without overwriting existing rows."""
    has_points = bool(db.scan(m.POINTS_TABLE))
    has_shelters = bool(db.scan(m.SHELTERS_TABLE))
    has_bundles = bool(db.scan(m.BUNDLES_TABLE))
    has_requests = bool(db.scan(m.REQUESTS_TABLE))
    if has_points and has_shelters and has_bundles and has_requests:
        return {"seeded": False, "message": "All tables already have data. Nothing changed."}
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "seed_data.json")
    with open(path) as f:
        data = json.load(f)
    counts = {}
    if not has_points:
        for p in data["points"]:
            db.put(m.POINTS_TABLE, p)
        counts["points"] = len(data["points"])
    if not has_shelters:
        for s in data["shelters"]:
            db.put(m.SHELTERS_TABLE, s)
        counts["shelters"] = len(data["shelters"])
    if not has_bundles:
        for b in data["bundles"]:
            db.put(m.BUNDLES_TABLE, dict(b, status=m.AVAILABLE, version=1))
        counts["bundles"] = len(data["bundles"])
    if not has_requests:
        for r in data["requests"]:
            db.put(m.REQUESTS_TABLE, dict(r, qty_allocated=0, qty_delivered=0, qty_open=r["qty_needed"], version=1))
        counts["requests"] = len(data["requests"])
    return {"seeded": True, **counts}
