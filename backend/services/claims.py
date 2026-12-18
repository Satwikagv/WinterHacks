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


def claim(bundle_id, request_id, volunteer, expected_request_version):
    volunteer = str(volunteer or "").strip()[:30]
    if not volunteer:
        raise m.ApiError(400, "INVALID", "Enter your volunteer name first.")
    bundle, request = _get_bundle_request(bundle_id, request_id)
    if bundle["item_type"] != request["item_type"]:
        raise m.ApiError(400, "MISMATCH", "Bundle type does not match the request.")

    now = int(time.time())
    if bundle["status"] == m.CLAIMED and int(bundle.get("claim_expires_at", 0)) < now:
        try:
            _release_by_id(bundle["claim_id"], None, m.EXPIRED)
        except m.ApiError:
            pass
        bundle, request = _get_bundle_request(bundle_id, request_id)
    if bundle["status"] != m.AVAILABLE:
        raise m.ApiError(409, "BUNDLE_TAKEN", f"Just taken by {bundle.get('claimed_by', 'another volunteer')}. Pick another bundle.")

    qty = int(bundle["qty"])
    if int(request["version"]) != expected_request_version:
        raise m.ApiError(409, "REQUEST_CHANGED", "This shelter updated its request. Review the new numbers and confirm.")
    if int(request["qty_open"]) < qty:
        raise m.ApiError(409, "REQUEST_FULL", "This shelter does not need that many more. Pick another bundle or shelter.")

    expires = now + m.CLAIM_TTL_SECONDS
    claim_id = "c_" + uuid.uuid4().hex[:10]
    ops = [
        {"table": m.BUNDLES_TABLE, "key": {"bundle_id": bundle_id},
         "cond": "#status = :av",
         "update": "SET #status = :cl, #claimed_by = :v, #claim_expires_at = :exp, #claim_id = :cid ADD #version :one",
         "values": {":av": m.AVAILABLE, ":cl": m.CLAIMED, ":v": volunteer, ":exp": expires, ":cid": claim_id, ":one": 1}},
        {"table": m.REQUESTS_TABLE, "key": {"request_id": request_id},
         "cond": "#version = :ev AND #qty_open >= :q",
         "update": "ADD #qty_allocated :q, #qty_open :nq",
         "values": {":ev": expected_request_version, ":q": qty, ":nq": -qty}},
        {"table": m.CLAIMS_TABLE, "cond": "attribute_not_exists(#claim_id)",
         "put": {"claim_id": claim_id, "bundle_id": bundle_id, "request_id": request_id, "volunteer": volunteer,
                 "qty": qty, "status": m.CLAIMED, "created_at": now, "expires_at": expires}},
    ]
    try:
        db.transact(ops)
    except db.TransactionFailed as e:
        r = e.reasons + [None, None, None]
        if r[0] == "ConditionalCheckFailed":
            raise m.ApiError(409, "BUNDLE_TAKEN", "Just taken by another volunteer. Pick another bundle.")
        if r[1] == "ConditionalCheckFailed":
            cur = db.get(m.REQUESTS_TABLE, {"request_id": request_id})
            if int(cur["version"]) != expected_request_version:
                raise m.ApiError(409, "REQUEST_CHANGED", "This shelter updated its request. Review the new numbers and confirm.")
            raise m.ApiError(409, "REQUEST_FULL", "Another volunteer just covered that need. Pick another shelter.")
        raise m.ApiError(409, "CONFLICT", "Could not claim. Refresh and try again.")
    return {"claim_id": claim_id, "bundle_id": bundle_id, "request_id": request_id, "qty": qty, "expires_at": expires}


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
    now = int(time.time())
    freed = 0
    for c in db.scan(m.CLAIMS_TABLE):
        if c["status"] == m.CLAIMED and int(c["expires_at"]) < now:
            try:
                _release_by_id(c["claim_id"], None, m.EXPIRED)
                freed += 1
            except m.ApiError:
                pass
    return freed
