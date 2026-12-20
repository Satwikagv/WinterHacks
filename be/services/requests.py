import time
import uuid

import db
import models as m


def add_request(shelter_id, item_type, qty_needed):
    """Creates a new shelter request or updates the existing request for the same shelter & item_type."""
    q = m.positive_int(qty_needed)
    if not shelter_id or item_type not in m.ITEM_TYPES or not q:
        raise m.ApiError(400, "INVALID", "shelter_id, valid item_type (blanket, jacket, soup, food) and positive qty_needed are required.")
    if not db.get(m.SHELTERS_TABLE, {"shelter_id": shelter_id}):
        raise m.ApiError(404, "NOT_FOUND", "Shelter not found.")

    existing = next(
        (
            r for r in db.scan(m.REQUESTS_TABLE)
            if r.get("shelter_id") == shelter_id and r.get("item_type") == item_type
        ),
        None,
    )
    if existing:
        return update_need(existing["request_id"], q)

    item = {
        "request_id": "r_" + uuid.uuid4().hex[:8],
        "shelter_id": shelter_id,
        "item_type": item_type,
        "qty_needed": q,
        "qty_allocated": 0,
        "qty_delivered": 0,
        "qty_open": q,
        "version": 1,
        "changed_at": int(time.time() * 1000),
    }
    db.put(m.REQUESTS_TABLE, item)
    return item


def update_need(request_id, qty_needed):
    if isinstance(qty_needed, (bool, float)):
        raise m.ApiError(400, "INVALID", "qty_needed must be a whole number, 0 or more.")
    try:
        qty_needed = int(qty_needed)
    except (TypeError, ValueError):
        raise m.ApiError(400, "INVALID", "qty_needed must be a whole number, 0 or more.")
    if qty_needed < 0:
        raise m.ApiError(400, "INVALID", "qty_needed must be a whole number, 0 or more.")
    for _ in range(5):
        r = db.get(m.REQUESTS_TABLE, {"request_id": request_id}) if request_id else None
        if not r:
            raise m.ApiError(404, "NOT_FOUND", "Request not found.")
        delivered = int(r.get("qty_delivered") or 0)
        if qty_needed < delivered:
            raise m.ApiError(
                400,
                "BELOW_DELIVERED",
                f"Cannot reduce need below {delivered} already delivered.",
            )
        try:
            db.transact([{
                "table": m.REQUESTS_TABLE, "key": {"request_id": request_id},
                "cond": "#version = :rv",
                "update": "SET #qty_needed = :n, #qty_open = :o, #changed_at = :t ADD #version :one",
                "values": {":rv": int(r["version"]), ":n": qty_needed, ":o": qty_needed - int(r["qty_allocated"]),
                           ":t": int(time.time() * 1000), ":one": 1}}])
            return db.get(m.REQUESTS_TABLE, {"request_id": request_id})
        except db.TransactionFailed:
            continue
    raise m.ApiError(409, "CONFLICT", "Busy. Try again.")
