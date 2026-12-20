import json
import os
import uuid
from decimal import Decimal

import db
import models as m
from services import geo, media, volunteers


def add_point(name, lat=None, lng=None):
    clean_name = str(name or "").strip()[:50]
    if not clean_name:
        raise m.ApiError(400, "INVALID", "Enter a distribution centre name.")
    existing = next((p for p in db.scan(m.POINTS_TABLE) if m.same_person(p.get("name"), clean_name)), None)
    if existing:
        raise m.ApiError(409, "EXISTS", "A distribution centre with that name already exists.")

    nlat = geo._valid_coord(lat, -90.0, 90.0)
    nlng = geo._valid_coord(lng, -180.0, 180.0)
    if nlat is None or nlng is None:
        count = len(db.scan(m.POINTS_TABLE))
        offset_lat = ((count % 3) - 1) * 0.009
        offset_lng = (((count // 3) % 3) - 1) * 0.011
        nlat = round(m.CITY_LAT + offset_lat + 0.004, 6)
        nlng = round(m.CITY_LNG + offset_lng - 0.003, 6)

    item = {
        "point_id": "cp_" + uuid.uuid4().hex[:6],
        "name": clean_name,
        "lat": Decimal(str(nlat)),
        "lng": Decimal(str(nlng)),
    }
    db.put(m.POINTS_TABLE, item)
    return item


def rename_point(point_id, name):
    clean_name = str(name or "").strip()[:50]
    if not point_id or not clean_name:
        raise m.ApiError(400, "INVALID", "Centre ID and new name are required.")
    if not db.get(m.POINTS_TABLE, {"point_id": point_id}):
        raise m.ApiError(404, "NOT_FOUND", "Distribution centre not found.")
    db.transact([{
        "table": m.POINTS_TABLE,
        "key": {"point_id": point_id},
        "update": "SET #name = :n",
        "values": {":n": clean_name},
    }])
    return db.get(m.POINTS_TABLE, {"point_id": point_id})


def add_bundle(point_id, item_type, qty):
    q = m.positive_int(qty)
    if item_type not in m.ITEM_TYPES or not q or not point_id:
        raise m.ApiError(400, "INVALID", "point_id, valid item_type (blanket, jacket, soup, food) and positive qty are required.")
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
                "values": {":av": m.AVAILABLE, ":ev": int(existing.get("version") or 1), ":q": q, ":one": 1},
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
    claims = sorted(db.scan(m.CLAIMS_TABLE), key=lambda x: -int(x.get("created_at") or 0))
    all_bundles = db.scan(m.BUNDLES_TABLE)
    bundle_by_id = {b.get("bundle_id"): b for b in all_bundles if b.get("bundle_id")}
    for c in claims:
        if not c.get("item_type"):
            b = bundle_by_id.get(c.get("bundle_id"))
            c["item_type"] = (b and b.get("item_type")) or "blanket"
    media.attach_photo_urls(claims)
    bundles = [b for b in sorted(all_bundles, key=lambda x: x["bundle_id"]) if b.get("status") != m.CONSUMED]
    return {
        "points": sorted(points, key=lambda x: x.get("point_id", "")),
        "shelters": sorted(shelters, key=lambda x: x.get("shelter_id", "")),
        "bundles": bundles,
        "requests": sorted(db.scan(m.REQUESTS_TABLE), key=lambda x: x["request_id"]),
        "claims": claims,
        "volunteers": volunteers.list_volunteers(claims),
    }


def seed_if_empty():
    volunteers.ensure_default_volunteers()
    pts = db.scan(m.POINTS_TABLE)
    shs = db.scan(m.SHELTERS_TABLE)
    bnds = db.scan(m.BUNDLES_TABLE)
    reqs = db.scan(m.REQUESTS_TABLE)

    path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "seed_data.json")
    with open(path) as f:
        data = json.load(f)

    seeded_any = False
    # Backfill any missing seed points/shelters (e.g. sh_04/sh_05 added after initial v1 seed)
    existing_pt_ids = {p.get("point_id") for p in pts}
    for p in data["points"]:
        if p["point_id"] not in existing_pt_ids:
            db.put(m.POINTS_TABLE, p)
            seeded_any = True

    existing_sh_ids = {s.get("shelter_id") for s in shs}
    for s in data["shelters"]:
        if s["shelter_id"] not in existing_sh_ids:
            db.put(m.SHELTERS_TABLE, s)
            seeded_any = True

    if not bnds:
        for b in data["bundles"]:
            b.update(status=m.AVAILABLE, version=1)
            db.put(m.BUNDLES_TABLE, b)
            seeded_any = True

    if not reqs:
        for r in data["requests"]:
            r.update(qty_allocated=0, qty_delivered=0, qty_open=r["qty_needed"], version=1)
            db.put(m.REQUESTS_TABLE, r)
            seeded_any = True

    return seeded_any


def seed():
    seeded_vols = volunteers.ensure_default_volunteers()
    has_points = bool(db.scan(m.POINTS_TABLE))
    has_shelters = bool(db.scan(m.SHELTERS_TABLE))
    has_bundles = bool(db.scan(m.BUNDLES_TABLE))
    has_requests = bool(db.scan(m.REQUESTS_TABLE))
    if has_points and has_shelters and has_bundles and has_requests and not seeded_vols:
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
