"""Volunteer roster management with graceful DynamoDB fallback."""
import time
import uuid

import db
import models as m


def _safe_scan_volunteers():
    try:
        return db.scan(m.VOLUNTEERS_TABLE)
    except Exception:
        return None


def list_volunteers(claims=None):
    rows = _safe_scan_volunteers()
    seen = {}
    out = []

    def add_entry(name, created_at=0):
        clean = str(name or "").strip()[:30]
        if not clean:
            return
        key = clean.lower()
        if key in seen:
            return
        seen[key] = True
        out.append({"name": clean, "created_at": int(created_at or 0)})

    if rows:
        # Newest added volunteers first so admin sees new additions immediately without scrolling
        for row in sorted(rows, key=lambda x: -int(x.get("created_at", 0))):
            add_entry(row.get("name"), row.get("created_at", 0))

    if claims:
        for c in claims:
            add_entry(c.get("volunteer"), c.get("created_at", 0))

    for default_name in m.DEFAULT_VOLUNTEERS:
        add_entry(default_name, 0)

    return out


def add_volunteer(name):
    clean = str(name or "").strip()[:30]
    if not clean:
        raise m.ApiError(400, "INVALID", "Enter a volunteer name.")

    existing = list_volunteers()
    for v in existing:
        if m.same_person(v["name"], clean):
            return {"name": v["name"], "created_at": v.get("created_at", 0), "already_exists": True}

    now = int(time.time() * 1000)
    item = {
        "volunteer_id": "v_" + uuid.uuid4().hex[:8],
        "name": clean,
        "created_at": now,
    }
    try:
        db.put(m.VOLUNTEERS_TABLE, item)
    except Exception:
        # If Volunteers table is not provisioned in DynamoDB yet, return cleanly
        pass
    return {"name": clean, "created_at": now, "already_exists": False}
