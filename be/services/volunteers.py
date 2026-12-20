"""Volunteer roster management (filters out auth account rows cleanly)."""
import time
import uuid

import db
import models as m
from services import auth


def _safe_scan_volunteers():
    try:
        return db.scan(m.VOLUNTEERS_TABLE)
    except Exception:
        return None


def ensure_default_volunteers():
    """Seed default volunteer roster rows once unless already seeded."""
    rows = _safe_scan_volunteers()
    if rows is None:
        return False
    has_marker = any(m.is_meta_row(r) and r.get("volunteer_id") == "meta_roster_seeded" for r in rows)
    if has_marker:
        return False
    roster_rows = [r for r in rows if not m.is_account_row(r) and not m.is_meta_row(r)]
    seeded = False
    if not roster_rows:
        for i, default_name in enumerate(m.DEFAULT_VOLUNTEERS, start=1):
            db.put(m.VOLUNTEERS_TABLE, {
                "volunteer_id": f"v_default_{i}",
                "name": default_name,
                "created_at": 0,
            })
        seeded = True
    try:
        db.put(m.VOLUNTEERS_TABLE, {
            "volunteer_id": "meta_roster_seeded",
            "record_type": "meta",
            "created_at": int(time.time() * 1000),
        })
    except Exception:
        pass
    return seeded


def list_volunteers(claims=None):
    rows = _safe_scan_volunteers()
    account_emails = auth.list_account_emails_by_name()
    seen = {}
    out = []

    def add_entry(name, volunteer_id=None, created_at=0, email=None, lat=None, lng=None, location_updated_at=None):
        clean = str(name or "").strip()[:30]
        if not clean:
            return
        key = clean.lower()
        if key in seen:
            existing = seen[key]
            if volunteer_id and not existing.get("volunteer_id"):
                existing["volunteer_id"] = volunteer_id
            if email and not existing.get("email"):
                existing["email"] = email
                existing["has_account"] = True
            if lat is not None and lng is not None and existing.get("lat") is None:
                existing["lat"] = lat
                existing["lng"] = lng
                existing["location_updated_at"] = int(location_updated_at or 0)
            return
        resolved_email = email or account_emails.get(key) or ""
        entry = {
            "volunteer_id": volunteer_id or "",
            "name": clean,
            "created_at": int(created_at or 0),
            "has_account": bool(resolved_email),
        }
        if resolved_email:
            entry["email"] = resolved_email
        if lat is not None and lng is not None:
            entry["lat"] = lat
            entry["lng"] = lng
            entry["location_updated_at"] = int(location_updated_at or 0)
        seen[key] = entry
        out.append(entry)

    has_marker = False
    if rows is not None:
        has_marker = any(m.is_meta_row(r) and r.get("volunteer_id") == "meta_roster_seeded" for r in rows)
        roster_rows = [r for r in rows if not m.is_account_row(r) and not m.is_meta_row(r)]
        for row in sorted(roster_rows, key=lambda x: -int(x.get("created_at", 0))):
            add_entry(
                row.get("name"),
                volunteer_id=row.get("volunteer_id"),
                created_at=row.get("created_at", 0),
                email=row.get("email"),
                lat=row.get("lat"),
                lng=row.get("lng"),
                location_updated_at=row.get("location_updated_at"),
            )

        for row in rows:
            if m.is_account_row(row) and row.get("role") == "volunteer" and not row.get("unrostered"):
                add_entry(
                    row.get("name"),
                    created_at=row.get("created_at", 0),
                    email=row.get("email"),
                )

    if claims:
        for c in claims:
            if c.get("status") in (m.CLAIMED, m.PROOF_SUBMITTED):
                add_entry(c.get("volunteer"), created_at=c.get("created_at", 0))

    if rows is None or not has_marker:
        for default_name in m.DEFAULT_VOLUNTEERS:
            add_entry(default_name, created_at=0)

    return out


def add_volunteer(name, email=None, password=None):
    clean = str(name or "").strip()[:30]
    if not clean:
        raise m.ApiError(400, "INVALID", "Enter a volunteer name.")

    clean_email = str(email or "").strip().lower()
    raw_pw = str(password or "")
    existing = list_volunteers()
    pre_existing = next((v for v in existing if m.same_person(v["name"], clean)), None)

    created_account = False
    if clean_email:
        if len(raw_pw) < 6:
            raise m.ApiError(400, "INVALID", "Set a password of at least 6 characters when creating a volunteer login.")
        auth.create_account_record(clean_email, raw_pw, clean, role="volunteer")
        created_account = True

    if pre_existing:
        if clean_email and pre_existing.get("volunteer_id"):
            try:
                db.transact([{
                    "table": m.VOLUNTEERS_TABLE,
                    "key": {"volunteer_id": pre_existing["volunteer_id"]},
                    "update": "SET #email = :em",
                    "values": {":em": clean_email},
                }])
            except Exception:
                pass
        return {
            "volunteer_id": pre_existing.get("volunteer_id", ""),
            "name": pre_existing["name"],
            "email": clean_email or pre_existing.get("email", ""),
            "created_at": pre_existing.get("created_at", 0),
            "already_exists": True,
            "created_account": created_account,
        }

    # Note: create_account_record may have inserted a roster row via _ensure_volunteer_roster.
    refreshed = list_volunteers() if created_account else []
    linked = next((v for v in refreshed if m.same_person(v["name"], clean)), None)
    if linked and linked.get("volunteer_id"):
        return {
            "volunteer_id": linked["volunteer_id"],
            "name": linked["name"],
            "email": clean_email or linked.get("email", ""),
            "created_at": linked.get("created_at", 0),
            "already_exists": False,
            "created_account": created_account,
        }

    now = int(time.time() * 1000)
    vid = "v_" + uuid.uuid4().hex[:8]
    item = {
        "volunteer_id": vid,
        "name": clean,
        "created_at": now,
    }
    if clean_email:
        item["email"] = clean_email
    try:
        db.put(m.VOLUNTEERS_TABLE, item)
    except Exception:
        pass
    return {
        "volunteer_id": vid,
        "name": clean,
        "email": clean_email,
        "created_at": now,
        "already_exists": False,
        "created_account": created_account,
    }


def _propagate_volunteer_rename(old_name, new_name):
    if not old_name or old_name == new_name:
        return
    try:
        for r in db.scan(m.VOLUNTEERS_TABLE):
            if m.is_account_row(r) and r.get("role") == "volunteer" and m.same_person(r.get("name"), old_name):
                db.transact([{
                    "table": m.VOLUNTEERS_TABLE,
                    "key": {"volunteer_id": r["volunteer_id"]},
                    "update": "SET #name = :n",
                    "values": {":n": new_name},
                }])
    except Exception:
        pass
    try:
        for c in db.scan(m.CLAIMS_TABLE):
            if m.same_person(c.get("volunteer"), old_name):
                db.transact([{
                    "table": m.CLAIMS_TABLE,
                    "key": {"claim_id": c["claim_id"]},
                    "update": "SET #volunteer = :n",
                    "values": {":n": new_name},
                }])
    except Exception:
        pass
    try:
        for b in db.scan(m.BUNDLES_TABLE):
            if b.get("status") in (m.CLAIMED, m.DELIVERED) and m.same_person(b.get("claimed_by"), old_name):
                db.transact([{
                    "table": m.BUNDLES_TABLE,
                    "key": {"bundle_id": b["bundle_id"]},
                    "update": "SET #claimed_by = :n",
                    "values": {":n": new_name},
                }])
    except Exception:
        pass


def update_volunteer(volunteer_id, new_name, old_name=None):
    clean = str(new_name or "").strip()[:30]
    if not clean:
        raise m.ApiError(400, "INVALID", "Enter a valid volunteer name.")

    rows = _safe_scan_volunteers() or []
    target = None
    if volunteer_id:
        target = next((r for r in rows if r.get("volunteer_id") == volunteer_id and not m.is_account_row(r) and not m.is_meta_row(r)), None)
    if not target and old_name:
        target = next((r for r in rows if not m.is_account_row(r) and not m.is_meta_row(r) and m.same_person(r.get("name"), old_name)), None)

    if any(not m.is_account_row(r) and not m.is_meta_row(r) and m.same_person(r.get("name"), clean) and (not target or r.get("volunteer_id") != target.get("volunteer_id")) for r in rows):
        raise m.ApiError(409, "DUPLICATE", f"Volunteer '{clean}' already exists.")

    prev_name = (target.get("name") if target else None) or (str(old_name or "").strip()[:30])
    if target:
        db.transact([{
            "table": m.VOLUNTEERS_TABLE,
            "key": {"volunteer_id": target["volunteer_id"]},
            "update": "SET #name = :n",
            "values": {":n": clean},
        }])
        _propagate_volunteer_rename(prev_name, clean)
        return {"volunteer_id": target["volunteer_id"], "name": clean}

    vid = "v_" + uuid.uuid4().hex[:8]
    item = {"volunteer_id": vid, "name": clean, "created_at": int(time.time() * 1000)}
    try:
        db.put(m.VOLUNTEERS_TABLE, item)
    except Exception:
        pass
    _propagate_volunteer_rename(prev_name, clean)
    return {"volunteer_id": vid, "name": clean}


def delete_volunteer(volunteer_id=None, name=None):
    rows = _safe_scan_volunteers() or []
    target_name = str(name or "").strip()
    if not target_name and volunteer_id:
        matched = next((r for r in rows if r.get("volunteer_id") == volunteer_id), None)
        if matched:
            target_name = str(matched.get("name") or "").strip()

    active = [
        c for c in db.scan(m.CLAIMS_TABLE)
        if c.get("status") in (m.CLAIMED, m.PROOF_SUBMITTED)
        and target_name and m.same_person(c.get("volunteer"), target_name)
    ]
    if active:
        raise m.ApiError(409, "HAS_ACTIVE_DISPATCH", f"Return or reassign {target_name}'s {len(active)} active dispatch(es) before removing.")

    removed = 0
    for r in rows:
        if m.is_meta_row(r):
            continue
        if m.is_account_row(r):
            if target_name and r.get("role") == "volunteer" and m.same_person(r.get("name"), target_name):
                try:
                    db.transact([{
                        "table": m.VOLUNTEERS_TABLE,
                        "key": {"volunteer_id": r["volunteer_id"]},
                        "update": "SET #unrostered = :t",
                        "values": {":t": True},
                    }])
                except Exception:
                    pass
            continue
        if (volunteer_id and r.get("volunteer_id") == volunteer_id) or (target_name and m.same_person(r.get("name"), target_name)):
            try:
                db.delete(m.VOLUNTEERS_TABLE, {"volunteer_id": r["volunteer_id"]})
                removed += 1
            except Exception:
                pass
    return {"removed": removed, "name": target_name}
