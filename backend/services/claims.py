"""All stock rules live here. The frontend never decides availability.

Counting rules (kept true by all-or-nothing transactions):
  request.qty_open      = qty_needed - qty_allocated   (stored, because DynamoDB conditions cannot do maths)
  request.qty_allocated = sum of qty over claims that are CLAIMED or DELIVERED
  request.version       only changes when a shelter edits its need.
A claim is accepted only when the bundle is AVAILABLE, the request version is the one the volunteer saw,
and qty_open >= bundle qty. So allocated can never pass needed through a claim or a redirect.
"""
import time
import uuid

import db
import models as m


def _get_bundle_request(bundle_id, request_id):
    bundle = db.get(m.BUNDLES_TABLE, {"bundle_id": bundle_id}) if bundle_id else None
    request = db.get(m.REQUESTS_TABLE, {"request_id": request_id}) if request_id else None
    if not bundle or not request:
        raise m.ApiError(404, "NOT_FOUND", "Bundle or request not found.")
    return bundle, request


def claim(bundle_id, request_id, volunteer, expected_request_version, point_id=None, item_type=None, qty=None):
    volunteer = str(volunteer or "").strip()[:30]
    if not volunteer:
        raise m.ApiError(400, "INVALID", "Select or enter a volunteer name first.")

    request = db.get(m.REQUESTS_TABLE, {"request_id": request_id}) if request_id else None
    if not request:
        raise m.ApiError(404, "NOT_FOUND", "Shelter request not found.")

    if bundle_id and not point_id:
        bundle = db.get(m.BUNDLES_TABLE, {"bundle_id": bundle_id})
        if not bundle:
            raise m.ApiError(404, "NOT_FOUND", "Bundle not found.")
        if bundle["status"] != m.AVAILABLE:
            raise m.ApiError(409, "BUNDLE_TAKEN", f"Already assigned to {bundle.get('claimed_by', 'another volunteer')}. Pick another item.")
        point_id = bundle["point_id"]
        item_type = bundle["item_type"]
        take_qty = m.positive_int(qty) if qty is not None else int(bundle["qty"])
    else:
        if item_type not in m.ITEM_TYPES or not point_id:
            raise m.ApiError(400, "INVALID", "point_id and item_type (blanket or jacket) are required.")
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
    # Exact match on the first candidate bundle -> claim it directly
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
        # Partial or multi-bundle deduction -> update source bundles & create dedicated claimed bundle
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
    if not c or c["status"] != m.CLAIMED or (volunteer is not None and not m.same_person(c["volunteer"], volunteer)):
        raise m.ApiError(400, "INVALID", "Claim cannot be released.")
    qty = int(c["qty"])
    ops = [
        {"table": m.CLAIMS_TABLE, "key": {"claim_id": claim_id}, "cond": "#status = :cl",
         "update": "SET #status = :new", "values": {":cl": m.CLAIMED, ":new": new_status}},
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
    return {"claim_id": claim_id, "status": new_status}


def release(claim_id, volunteer):
    return _release_by_id(claim_id, volunteer, m.RELEASED)


def redirect(claim_id, volunteer, new_request_id, expected_request_version):
    """Mid-route change: the carried bundle moves to another shelter that still needs it.
    One all-or-nothing write: old shelter gets the quantity back, new shelter is charged for it."""
    c = db.get(m.CLAIMS_TABLE, {"claim_id": claim_id}) if claim_id else None
    if not c or c["status"] != m.CLAIMED or not m.same_person(c["volunteer"], volunteer):
        raise m.ApiError(400, "INVALID", "This claim cannot be redirected.")
    old_id = c["request_id"]
    new = db.get(m.REQUESTS_TABLE, {"request_id": new_request_id}) if new_request_id else None
    old = db.get(m.REQUESTS_TABLE, {"request_id": old_id})
    if not new or new_request_id == old_id:
        raise m.ApiError(400, "INVALID", "Pick a different shelter.")
    if new["item_type"] != old["item_type"]:
        raise m.ApiError(400, "MISMATCH", "That shelter asked for a different item type.")
    qty = int(c["qty"])
    if int(new["version"]) != expected_request_version:
        raise m.ApiError(409, "REQUEST_CHANGED", "That shelter updated its request. Review the new numbers and confirm.")
    if int(new["qty_open"]) < qty:
        raise m.ApiError(409, "REQUEST_FULL", "That shelter does not need that many more.")
    ops = [
        {"table": m.CLAIMS_TABLE, "key": {"claim_id": claim_id}, "cond": "#status = :cl AND #request_id = :old",
         "update": "SET #request_id = :new", "values": {":cl": m.CLAIMED, ":old": old_id, ":new": new_request_id}},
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


def deliver(claim_id, volunteer, photo_key=None):
    c = db.get(m.CLAIMS_TABLE, {"claim_id": claim_id}) if claim_id else None
    if not c or c["status"] != m.CLAIMED or not m.same_person(c["volunteer"], volunteer):
        raise m.ApiError(400, "INVALID", "This claim cannot be marked delivered (it may have expired).")
    qty = int(c["qty"])
    claim_update = "SET #status = :dn"
    claim_vals = {":cl": m.CLAIMED, ":dn": m.DELIVERED}
    clean_key = str(photo_key or "").strip()
    if clean_key:
        claim_update += ", #photo_key = :pk"
        claim_vals[":pk"] = clean_key

    ops = [
        {"table": m.CLAIMS_TABLE, "key": {"claim_id": claim_id}, "cond": "#status = :cl",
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
        raise m.ApiError(409, "CONFLICT", "Claim changed (it may have expired). Refresh.")
    out = {"claim_id": claim_id, "status": m.DELIVERED}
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
