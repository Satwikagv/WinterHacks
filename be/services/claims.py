"""All stock rules live here. Supports dual delivery completion (Photo Proof OR Shelter Confirm)."""
import time
import uuid
from decimal import Decimal

import db
import models as m
from services import geo


def claim(bundle_id, request_id, volunteer, expected_request_version, point_id=None, item_type=None, qty=None):
    volunteer = str(volunteer or "").strip()[:30]
    if not volunteer:
        raise m.ApiError(400, "INVALID", "Select a volunteer first.")

    request = db.get(m.REQUESTS_TABLE, {"request_id": request_id}) if request_id else None
    if not request:
        raise m.ApiError(404, "NOT_FOUND", "Shelter request not found.")

    if bundle_id:
        bundle = db.get(m.BUNDLES_TABLE, {"bundle_id": bundle_id})
        if not bundle:
            raise m.ApiError(404, "NOT_FOUND", "Bundle not found.")
        if bundle["status"] != m.AVAILABLE:
            raise m.ApiError(409, "BUNDLE_TAKEN", f"Already assigned to {bundle.get('claimed_by', 'another volunteer')}. Pick another item.")
        point_id = point_id or bundle["point_id"]
        item_type = item_type or bundle["item_type"]
        take_qty = m.positive_int(qty) if qty is not None else int(bundle["qty"])
    else:
        if item_type not in m.ITEM_TYPES or not point_id:
            raise m.ApiError(400, "INVALID", "point_id and valid item_type (blanket, jacket, soup, food) are required.")
        take_qty = m.positive_int(qty)

    if not take_qty:
        raise m.ApiError(400, "INVALID", "Enter a valid pickup quantity (1 or more).")

    if item_type != request["item_type"]:
        raise m.ApiError(400, "MISMATCH", "Item type does not match the shelter request.")

    all_bundles = db.scan(m.BUNDLES_TABLE)
    candidates = sorted(
        [
            b for b in all_bundles
            if b.get("point_id") == point_id
            and b.get("item_type") == item_type
            and b.get("status") == m.AVAILABLE
            and int(b.get("qty", 0)) > 0
        ],
        key=lambda x: (0 if x["bundle_id"] == bundle_id else 1, -int(x.get("qty", 0)), x["bundle_id"]),
    )
    total_avail = sum(int(b["qty"]) for b in candidates)
    if total_avail < take_qty:
        raise m.ApiError(409, "INSUFFICIENT_STOCK", f"Only {total_avail} {item_type}(s) available at this centre.")

    if int(request["version"]) != expected_request_version:
        raise m.ApiError(409, "REQUEST_CHANGED", "This shelter updated its request. Review the new numbers and confirm.")
    if int(request["qty_open"]) < take_qty:
        raise m.ApiError(409, "REQUEST_FULL", f"This shelter only needs {request['qty_open']} more. Reduce the pickup quantity.")

    now = int(time.time())
    expires = (now + m.CLAIM_TTL_SECONDS) if m.CLAIM_TTL_SECONDS > 0 else 0
    claim_id = "c_" + uuid.uuid4().hex[:10]

    ops = []
    if int(candidates[0]["qty"]) == take_qty:
        target_bundle_id = candidates[0]["bundle_id"]
        bundle_update = "SET #status = :cl, #claimed_by = :v, #claim_id = :cid"
        bundle_vals = {":av": m.AVAILABLE, ":cl": m.CLAIMED, ":v": volunteer, ":cid": claim_id, ":one": 1, ":q": take_qty}
        if expires > 0:
            bundle_update += ", #claim_expires_at = :exp"
            bundle_vals[":exp"] = expires
        bundle_update += " ADD #version :one"
        ops.append({
            "table": m.BUNDLES_TABLE,
            "key": {"bundle_id": target_bundle_id},
            "cond": "#status = :av AND #qty = :q",
            "update": bundle_update,
            "values": bundle_vals,
        })
    else:
        remaining = take_qty
        for src in candidates:
            if remaining <= 0:
                break
            src_qty = int(src["qty"])
            take = min(remaining, src_qty)
            remaining -= take
            if take < src_qty:
                ops.append({
                    "table": m.BUNDLES_TABLE,
                    "key": {"bundle_id": src["bundle_id"]},
                    "cond": "#status = :av AND #qty >= :take",
                    "update": "ADD #qty :ntake, #version :one",
                    "values": {":av": m.AVAILABLE, ":take": take, ":ntake": -take, ":one": 1},
                })
            else:
                ops.append({
                    "table": m.BUNDLES_TABLE,
                    "key": {"bundle_id": src["bundle_id"]},
                    "cond": "#status = :av AND #qty = :take",
                    "update": "SET #status = :cons, #qty = :zero ADD #version :one",
                    "values": {":av": m.AVAILABLE, ":cons": m.CONSUMED, ":take": take, ":zero": 0, ":one": 1},
                })

        target_bundle_id = "b_" + uuid.uuid4().hex[:8]
        new_bundle = {
            "bundle_id": target_bundle_id,
            "point_id": point_id,
            "item_type": item_type,
            "qty": take_qty,
            "status": m.CLAIMED,
            "claimed_by": volunteer,
            "claim_id": claim_id,
            "version": 1,
        }
        if expires > 0:
            new_bundle["claim_expires_at"] = expires
        ops.append({
            "table": m.BUNDLES_TABLE,
            "cond": "attribute_not_exists(#bundle_id)",
            "put": new_bundle,
        })

    if len(ops) > 98:
        raise m.ApiError(400, "TOO_MANY_BUNDLES", "Too many fragmented bundles to fill in one claim. Combine stock first.")

    req_idx = len(ops)
    ops.append({
        "table": m.REQUESTS_TABLE,
        "key": {"request_id": request_id},
        "cond": "#version = :ev AND #qty_open >= :q",
        "update": "ADD #qty_allocated :q, #qty_open :nq",
        "values": {":ev": expected_request_version, ":q": take_qty, ":nq": -take_qty},
    })
    claim_item = {
        "claim_id": claim_id,
        "bundle_id": target_bundle_id,
        "point_id": point_id,
        "item_type": item_type,
        "request_id": request_id,
        "volunteer": volunteer,
        "qty": take_qty,
        "status": m.CLAIMED,
        "created_at": now,
    }
    if expires > 0:
        claim_item["expires_at"] = expires
    ops.append({
        "table": m.CLAIMS_TABLE,
        "cond": "attribute_not_exists(#claim_id)",
        "put": claim_item,
    })

    try:
        db.transact(ops)
    except db.TransactionFailed as e:
        r = e.reasons + [None] * len(ops)
        if r[req_idx] == "ConditionalCheckFailed":
            cur = db.get(m.REQUESTS_TABLE, {"request_id": request_id})
            if cur and int(cur["version"]) != expected_request_version:
                raise m.ApiError(409, "REQUEST_CHANGED", "This shelter updated its request. Review the new numbers and confirm.")
            raise m.ApiError(409, "REQUEST_FULL", "Another volunteer just covered that need. Pick another shelter.")
        raise m.ApiError(409, "CONFLICT", "Stock changed concurrently. Refresh and try again.")
    return {
        "claim_id": claim_id,
        "bundle_id": target_bundle_id,
        "point_id": point_id,
        "item_type": item_type,
        "request_id": request_id,
        "volunteer": volunteer,
        "qty": take_qty,
        "expires_at": expires or None,
    }


def _release_by_id(claim_id, volunteer, new_status):
    c = db.get(m.CLAIMS_TABLE, {"claim_id": claim_id}) if claim_id else None
    if not c or c["status"] not in (m.CLAIMED, m.PROOF_SUBMITTED) or (volunteer is not None and not m.same_person(c["volunteer"], volunteer)):
        raise m.ApiError(400, "INVALID", "Claim cannot be returned to stock.")
    qty = int(c["qty"])

    def _run_simple():
        ops = [
            {"table": m.CLAIMS_TABLE, "key": {"claim_id": claim_id}, "cond": "#status = :cur",
             "update": "SET #status = :new", "values": {":cur": c["status"], ":new": new_status}},
            {"table": m.BUNDLES_TABLE, "key": {"bundle_id": c["bundle_id"]}, "cond": "#claim_id = :cid",
             "update": "SET #status = :av REMOVE #claimed_by, #claim_expires_at, #claim_id ADD #version :one",
             "values": {":cid": claim_id, ":av": m.AVAILABLE, ":one": 1}},
            {"table": m.REQUESTS_TABLE, "key": {"request_id": c["request_id"]},
             "update": "ADD #qty_allocated :nq, #qty_open :q", "values": {":nq": -qty, ":q": qty}},
        ]
        try:
            db.transact(ops)
        except db.TransactionFailed:
            raise m.ApiError(409, "CONFLICT", "Claim changed. Refresh.")

    # Merge released stock back into an existing AVAILABLE bundle of the same centre and item type
    # so repeated claim/release cycles do not fragment inventory.
    point_id = c.get("point_id")
    item_type = c.get("item_type")
    if not point_id or not item_type:
        bundle = db.get(m.BUNDLES_TABLE, {"bundle_id": c["bundle_id"]})
        if bundle:
            point_id = bundle.get("point_id")
            item_type = bundle.get("item_type")

    merge_target = None
    if point_id and item_type:
        merge_target = next(
            (
                b for b in db.scan(m.BUNDLES_TABLE)
                if b.get("bundle_id") != c["bundle_id"]
                and b.get("point_id") == point_id
                and b.get("item_type") == item_type
                and b.get("status") == m.AVAILABLE
            ),
            None,
        )

    if merge_target:
        ops = [
            {"table": m.CLAIMS_TABLE, "key": {"claim_id": claim_id}, "cond": "#status = :cur",
             "update": "SET #status = :new", "values": {":cur": c["status"], ":new": new_status}},
            {"table": m.BUNDLES_TABLE, "key": {"bundle_id": c["bundle_id"]}, "cond": "#claim_id = :cid",
             "update": "SET #status = :cons, #qty = :zero REMOVE #claimed_by, #claim_expires_at, #claim_id ADD #version :one",
             "values": {":cid": claim_id, ":cons": m.CONSUMED, ":zero": 0, ":one": 1}},
            {"table": m.BUNDLES_TABLE, "key": {"bundle_id": merge_target["bundle_id"]}, "cond": "#status = :av",
             "update": "ADD #qty :q, #version :one",
             "values": {":av": m.AVAILABLE, ":q": qty, ":one": 1}},
            {"table": m.REQUESTS_TABLE, "key": {"request_id": c["request_id"]},
             "update": "ADD #qty_allocated :nq, #qty_open :q", "values": {":nq": -qty, ":q": qty}},
        ]
        try:
            db.transact(ops)
        except db.TransactionFailed:
            # Target bundle may have been claimed concurrently; fall back cleanly without losing stock.
            _run_simple()
    else:
        _run_simple()
    return {"claim_id": claim_id, "status": new_status}


def release(claim_id, volunteer):
    return _release_by_id(claim_id, volunteer, m.RELEASED)


def redirect(claim_id, volunteer, new_request_id, expected_request_version):
    c = db.get(m.CLAIMS_TABLE, {"claim_id": claim_id}) if claim_id else None
    if not c or c["status"] not in (m.CLAIMED, m.PROOF_SUBMITTED) or (volunteer is not None and not m.same_person(c["volunteer"], volunteer)):
        raise m.ApiError(400, "INVALID", "This claim cannot be redirected.")
    old_id = c["request_id"]
    new = db.get(m.REQUESTS_TABLE, {"request_id": new_request_id}) if new_request_id else None
    old = db.get(m.REQUESTS_TABLE, {"request_id": old_id})
    if not new or not old or new_request_id == old_id:
        raise m.ApiError(400, "INVALID", "Pick a different shelter.")
    if new["item_type"] != old["item_type"]:
        raise m.ApiError(400, "MISMATCH", "That shelter asked for a different item type.")
    qty = int(c["qty"])
    if int(new["version"]) != expected_request_version:
        raise m.ApiError(409, "REQUEST_CHANGED", "That shelter updated its request. Review the new numbers and confirm.")
    if int(new["qty_open"]) < qty:
        raise m.ApiError(409, "REQUEST_FULL", "That shelter does not need that many more.")
    cur_status = c["status"]
    claim_update = "SET #request_id = :new, #status = :cl" if cur_status == m.PROOF_SUBMITTED else "SET #request_id = :new"
    claim_vals = {":cur": cur_status, ":old": old_id, ":new": new_request_id}
    if cur_status == m.PROOF_SUBMITTED:
        claim_vals[":cl"] = m.CLAIMED
        claim_update += " REMOVE #photo_key, #photo_data, #proof_submitted_at, #proof_lat, #proof_lng, #proof_distance_km, #location_verified"
    ops = [
        {"table": m.CLAIMS_TABLE, "key": {"claim_id": claim_id}, "cond": "#status = :cur AND #request_id = :old",
         "update": claim_update, "values": claim_vals},
        {"table": m.REQUESTS_TABLE, "key": {"request_id": old_id},
         "update": "ADD #qty_allocated :nq, #qty_open :q", "values": {":nq": -qty, ":q": qty}},
        {"table": m.REQUESTS_TABLE, "key": {"request_id": new_request_id},
         "cond": "#version = :ev AND #qty_open >= :q",
         "update": "ADD #qty_allocated :q, #qty_open :nq", "values": {":ev": expected_request_version, ":q": qty, ":nq": -qty}},
    ]
    try:
        db.transact(ops)
    except db.TransactionFailed:
        raise m.ApiError(409, "CONFLICT", "Something changed. Refresh and try again.")
    return {"claim_id": claim_id, "request_id": new_request_id}


def _shelter_dist_km(request_id, nlat, nlng):
    if nlat is None or nlng is None or not request_id:
        return None
    req = db.get(m.REQUESTS_TABLE, {"request_id": request_id})
    if not req:
        return None
    sh = db.get(m.SHELTERS_TABLE, {"shelter_id": req.get("shelter_id")})
    if not sh:
        return None
    if "lat" in sh and "lng" in sh:
        sh_lat, sh_lng = float(sh["lat"]), float(sh["lng"])
    else:
        sh_lat, sh_lng = geo.DEFAULT_COORDS.get(sh.get("shelter_id"), (m.CITY_LAT, m.CITY_LNG))
    return geo._haversine_km(nlat, nlng, sh_lat, sh_lng)


def submit_proof(claim_id, volunteer, photo_key=None, lat=None, lng=None, photo_data=None, auto_complete=True):
    """Volunteer uploads a proof photo; by default completes delivery immediately (confirmed_by='photo')."""
    c = db.get(m.CLAIMS_TABLE, {"claim_id": claim_id}) if claim_id else None
    if not c or c["status"] not in (m.CLAIMED, m.PROOF_SUBMITTED) or (volunteer is not None and not m.same_person(c["volunteer"], volunteer)):
        raise m.ApiError(400, "INVALID", "Active dispatch not found for proof submission.")

    clean_key = str(photo_key or "").strip()
    clean_data = str(photo_data or "").strip()
    if clean_data:
        if not clean_data.startswith("data:image/") or len(clean_data) > m.MAX_INLINE_PHOTO_LEN:
            raise m.ApiError(400, "INVALID", "Proof image thumbnail is too large or invalid format.")
    if not clean_key and not clean_data:
        raise m.ApiError(400, "INVALID", "Attach a delivery proof photo first.")

    now = int(time.time())
    nlat = geo._valid_coord(lat, -90.0, 90.0)
    nlng = geo._valid_coord(lng, -180.0, 180.0)
    dist_km = _shelter_dist_km(c.get("request_id"), nlat, nlng)

    if auto_complete:
        qty = int(c["qty"])
        parts = [
            "#status = :dn",
            "#proof_submitted_at = :ts",
            "#delivered_at = :ts",
            "#confirmed_by = :cb",
        ]
        vals = {":cur": c["status"], ":dn": m.DELIVERED, ":ts": now, ":cb": "photo"}
        if clean_key:
            parts.append("#photo_key = :pk")
            vals[":pk"] = clean_key
        if clean_data:
            parts.append("#photo_data = :pd")
            vals[":pd"] = clean_data
        if nlat is not None and nlng is not None:
            parts.extend(["#proof_lat = :plat", "#proof_lng = :plng"])
            vals[":plat"] = Decimal(str(nlat))
            vals[":plng"] = Decimal(str(nlng))
        if dist_km is not None:
            parts.extend(["#proof_distance_km = :pdk", "#location_verified = :lv"])
            vals[":pdk"] = Decimal(str(dist_km))
            vals[":lv"] = bool(dist_km <= 0.8)

        ops = [
            {
                "table": m.CLAIMS_TABLE,
                "key": {"claim_id": claim_id},
                "cond": "#status = :cur",
                "update": "SET " + ", ".join(parts),
                "values": vals,
            },
            {
                "table": m.BUNDLES_TABLE,
                "key": {"bundle_id": c["bundle_id"]},
                "cond": "#claim_id = :cid",
                "update": "SET #status = :dn REMOVE #claim_expires_at ADD #version :one",
                "values": {":cid": claim_id, ":dn": m.DELIVERED, ":one": 1},
            },
            {
                "table": m.REQUESTS_TABLE,
                "key": {"request_id": c["request_id"]},
                "update": "ADD #qty_delivered :q",
                "values": {":q": qty},
            },
        ]
        try:
            db.transact(ops)
        except db.TransactionFailed:
            raise m.ApiError(409, "CONFLICT", "Dispatch changed concurrently. Refresh.")

        out = {
            "claim_id": claim_id,
            "status": m.DELIVERED,
            "confirmed_by": "photo",
            "proof_submitted_at": now,
            "delivered_at": now,
        }
        if clean_key:
            out["photo_key"] = clean_key
        if dist_km is not None:
            out["proof_distance_km"] = dist_km
            out["location_verified"] = bool(dist_km <= 0.8)
        if nlat is not None and nlng is not None:
            out["proof_lat"] = nlat
            out["proof_lng"] = nlng
        return out

    parts = ["#status = :ps", "#proof_submitted_at = :ts"]
    vals = {":cur": c["status"], ":ps": m.PROOF_SUBMITTED, ":ts": now}
    if clean_key:
        parts.append("#photo_key = :pk")
        vals[":pk"] = clean_key
    if clean_data:
        parts.append("#photo_data = :pd")
        vals[":pd"] = clean_data
    if nlat is not None and nlng is not None:
        parts.extend(["#proof_lat = :plat", "#proof_lng = :plng"])
        vals[":plat"] = Decimal(str(nlat))
        vals[":plng"] = Decimal(str(nlng))
    if dist_km is not None:
        parts.extend(["#proof_distance_km = :pdk", "#location_verified = :lv"])
        vals[":pdk"] = Decimal(str(dist_km))
        vals[":lv"] = bool(dist_km <= 0.8)
    try:
        db.transact([{
            "table": m.CLAIMS_TABLE,
            "key": {"claim_id": claim_id},
            "cond": "#status = :cur",
            "update": "SET " + ", ".join(parts),
            "values": vals,
        }])
    except db.TransactionFailed:
        raise m.ApiError(409, "CONFLICT", "Dispatch changed concurrently. Refresh.")
    out = {"claim_id": claim_id, "status": m.PROOF_SUBMITTED, "proof_submitted_at": now, "proof_distance_km": dist_km}
    if dist_km is not None:
        out["location_verified"] = bool(dist_km <= 0.8)
    return out


def reject_proof(claim_id):
    c = db.get(m.CLAIMS_TABLE, {"claim_id": claim_id}) if claim_id else None
    if not c or c["status"] != m.PROOF_SUBMITTED:
        raise m.ApiError(400, "INVALID", "No pending proof found for this dispatch.")
    try:
        db.transact([{
            "table": m.CLAIMS_TABLE,
            "key": {"claim_id": claim_id},
            "cond": "#status = :ps",
            "update": "SET #status = :cl REMOVE #photo_key, #photo_data, #proof_submitted_at, #proof_lat, #proof_lng, #proof_distance_km, #location_verified",
            "values": {":ps": m.PROOF_SUBMITTED, ":cl": m.CLAIMED},
        }])
    except db.TransactionFailed:
        raise m.ApiError(409, "CONFLICT", "Dispatch changed concurrently. Refresh.")
    return {"claim_id": claim_id, "status": m.CLAIMED}


def deliver(claim_id, volunteer=None, photo_key=None, confirmed_by="admin", shelter_id=None):
    c = db.get(m.CLAIMS_TABLE, {"claim_id": claim_id}) if claim_id else None
    if not c or c["status"] not in (m.CLAIMED, m.PROOF_SUBMITTED) or (volunteer is not None and not m.same_person(c["volunteer"], volunteer)):
        raise m.ApiError(400, "INVALID", "This dispatch cannot be marked delivered.")
    if shelter_id:
        req = db.get(m.REQUESTS_TABLE, {"request_id": c["request_id"]})
        if not req or req.get("shelter_id") != shelter_id:
            raise m.ApiError(403, "FORBIDDEN", "This delivery is not assigned to your shelter.")

    cur_status = c["status"]
    qty = int(c["qty"])
    now = int(time.time())
    claim_update = "SET #status = :dn, #delivered_at = :da, #confirmed_by = :cb"
    claim_vals = {":cur": cur_status, ":dn": m.DELIVERED, ":da": now, ":cb": str(confirmed_by or "admin")}
    clean_key = str(photo_key or "").strip()
    if clean_key:
        claim_update += ", #photo_key = :pk"
        claim_vals[":pk"] = clean_key

    ops = [
        {"table": m.CLAIMS_TABLE, "key": {"claim_id": claim_id}, "cond": "#status = :cur",
         "update": claim_update, "values": claim_vals},
        {"table": m.BUNDLES_TABLE, "key": {"bundle_id": c["bundle_id"]}, "cond": "#claim_id = :cid",
         "update": "SET #status = :dn REMOVE #claim_expires_at ADD #version :one",
         "values": {":cid": claim_id, ":dn": m.DELIVERED, ":one": 1}},
        {"table": m.REQUESTS_TABLE, "key": {"request_id": c["request_id"]},
         "update": "ADD #qty_delivered :q", "values": {":q": qty}},
    ]
    try:
        db.transact(ops)
    except db.TransactionFailed:
        raise m.ApiError(409, "CONFLICT", "Dispatch changed concurrently. Refresh.")
    out = {"claim_id": claim_id, "status": m.DELIVERED, "delivered_at": now, "confirmed_by": claim_vals[":cb"]}
    if clean_key:
        out["photo_key"] = clean_key
    return out


def expire_stale():
    if m.CLAIM_TTL_SECONDS <= 0:
        return 0
    now = int(time.time())
    freed = 0
    for c in db.scan(m.CLAIMS_TABLE):
        exp = int(c.get("expires_at") or 0)
        if c["status"] == m.CLAIMED and exp > 0 and exp < now:
            try:
                _release_by_id(c["claim_id"], None, m.EXPIRED)
                freed += 1
            except m.ApiError:
                pass
    return freed
