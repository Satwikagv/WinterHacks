"""Email + password authentication using Python stdlib only (zero extra Lambda packages).

Accounts are stored in the existing Volunteers DynamoDB table using partition keys
prefixed with `acct_` and `record_type = "account"`, so no new DynamoDB table is required.
"""
import base64
import hashlib
import hmac
import json
import secrets
import time
import uuid

import db
import models as m

DEMO_ACCOUNTS = [
    {
        "email": "coordinator@blanketrun.org",
        "password": "admin123",
        "name": "Administrator",
        "role": "admin",
        "shelter_id": None,
    },
    {
        "email": "asha@blanketrun.org",
        "password": "pass123",
        "name": "Asha",
        "role": "volunteer",
        "shelter_id": None,
    },
    {
        "email": "ramya@blanketrun.org",
        "password": "pass123",
        "name": "Ramya",
        "role": "volunteer",
        "shelter_id": None,
    },
    {
        "email": "shelter@blanketrun.org",
        "password": "pass123",
        "name": "Night Shelter, Gandhi Nagar",
        "role": "shelter",
        "shelter_id": "sh_01",
    },
    {
        "email": "shelter1@blanketrun.org",
        "password": "pass123",
        "name": "Night Shelter, Gandhi Nagar",
        "role": "shelter",
        "shelter_id": "sh_01",
    },
    {
        "email": "shelter2@blanketrun.org",
        "password": "pass123",
        "name": "Govt Hospital Gate Shelter",
        "role": "shelter",
        "shelter_id": "sh_02",
    },
    {
        "email": "shelter3@blanketrun.org",
        "password": "pass123",
        "name": "Railway Station Camp",
        "role": "shelter",
        "shelter_id": "sh_03",
    },
    {
        "email": "shelter4@blanketrun.org",
        "password": "pass123",
        "name": "Old Bus Stand Shelter",
        "role": "shelter",
        "shelter_id": "sh_04",
    },
    {
        "email": "shelter5@blanketrun.org",
        "password": "pass123",
        "name": "Market Yard Night Camp",
        "role": "shelter",
        "shelter_id": "sh_05",
    },
]


def _normalize_email(email):
    clean = str(email or "").strip().lower()
    if "@" not in clean or "." not in clean.split("@")[-1] or len(clean) > 120:
        raise m.ApiError(400, "INVALID", "Enter a valid email address.")
    return clean


def _account_key(email):
    return "acct_" + hashlib.sha256(email.encode("utf-8")).hexdigest()[:16]


def _hash_password(password, salt_hex):
    salt = bytes.fromhex(salt_hex)
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 100_000).hex()


def _b64e(raw_bytes):
    return base64.urlsafe_b64encode(raw_bytes).rstrip(b"=").decode("ascii")


def _b64d(text):
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + pad)


def _sign(payload_b64):
    return _b64e(hmac.new(m.AUTH_SECRET.encode("utf-8"), payload_b64.encode("ascii"), hashlib.sha256).digest())


def public_user(acct):
    return {
        "email": acct.get("email", ""),
        "name": acct.get("name", ""),
        "role": acct.get("role", "volunteer"),
        "shelter_id": acct.get("shelter_id") or None,
    }


def make_token(acct):
    now = int(time.time())
    payload = {
        **public_user(acct),
        "iat": now,
        "exp": now + max(3600, m.TOKEN_TTL_SECONDS),
    }
    body_b64 = _b64e(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    return f"{body_b64}.{_sign(body_b64)}"


def verify_token(token):
    raw = str(token or "").strip()
    if not raw or "." not in raw:
        return None
    parts = raw.split(".", 1)
    if len(parts) != 2:
        return None
    body_b64, sig = parts
    expected = _sign(body_b64)
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        payload = json.loads(_b64d(body_b64).decode("utf-8"))
    except Exception:
        return None
    if int(payload.get("exp") or 0) < int(time.time()):
        return None
    if payload.get("role") not in m.ROLES:
        return None
    return public_user(payload)


def extract_token(event, body):
    headers = (event or {}).get("headers") or {}
    for k, v in headers.items():
        if str(k).lower() == "authorization":
            val = str(v or "").strip()
            if val.lower().startswith("bearer "):
                return val[7:].strip()
    if isinstance(body, dict) and body.get("auth_token"):
        return str(body.get("auth_token")).strip()
    return ""


def get_user(event, body):
    return verify_token(extract_token(event, body))


def require_auth(event, body, allowed_roles=None):
    user = get_user(event, body)
    if not user:
        raise m.ApiError(401, "AUTH_REQUIRED", "Please sign in to continue.")
    if allowed_roles and user["role"] not in allowed_roles:
        raise m.ApiError(403, "FORBIDDEN", "Your account does not have permission for this action.")
    return user


def _is_missing_table(err):
    return "ResourceNotFoundException" in str(err)


def _ensure_volunteer_roster(name, email):
    """Ensure volunteer account also has a roster entry for GPS & coordinator lists."""
    try:
        rows = db.scan(m.VOLUNTEERS_TABLE)
        exists = next(
            (r for r in rows if not m.is_account_row(r) and m.same_person(r.get("name"), name)),
            None,
        )
        if not exists:
            db.put(m.VOLUNTEERS_TABLE, {
                "volunteer_id": "v_" + uuid.uuid4().hex[:8],
                "name": name,
                "email": email,
                "created_at": int(time.time() * 1000),
            })
        elif email and not exists.get("email"):
            db.transact([{
                "table": m.VOLUNTEERS_TABLE,
                "key": {"volunteer_id": exists["volunteer_id"]},
                "update": "SET #email = :em",
                "values": {":em": email},
            }])
    except Exception:
        pass


def create_account_record(email, password, name, role="volunteer", shelter_id=None, skip_duplicate_check=False):
    clean_email = _normalize_email(email)
    raw_pw = str(password or "")
    if len(raw_pw) < 6:
        raise m.ApiError(400, "INVALID", "Password must be at least 6 characters.")
    clean_name = str(name or "").strip()[:40]
    if not clean_name:
        raise m.ApiError(400, "INVALID", "Enter your full name.")
    clean_role = str(role or "volunteer").strip().lower()
    if clean_role not in m.ROLES:
        raise m.ApiError(400, "INVALID", "Role must be admin, volunteer, or shelter.")

    clean_shelter_id = None
    if clean_role == "shelter":
        clean_shelter_id = str(shelter_id or "").strip()
        if not clean_shelter_id:
            raise m.ApiError(400, "INVALID", "Select a shelter for this account.")
        sh = db.get(m.SHELTERS_TABLE, {"shelter_id": clean_shelter_id})
        if not sh:
            raise m.ApiError(404, "NOT_FOUND", "Selected shelter was not found.")
        if clean_name.lower() in ("shelter", "manager"):
            clean_name = sh["name"]

    acct_id = _account_key(clean_email)
    if not skip_duplicate_check:
        try:
            existing = db.get(m.VOLUNTEERS_TABLE, {"volunteer_id": acct_id})
        except Exception as e:
            if _is_missing_table(e):
                raise m.ApiError(
                    503,
                    "TABLE_MISSING",
                    "Create a DynamoDB table named 'Volunteers' (partition key: volunteer_id, String) to save accounts.",
                )
            raise
        if existing:
            raise m.ApiError(409, "EMAIL_EXISTS", "An account with this email already exists. Try signing in.")

    salt = secrets.token_hex(16)
    record = {
        "volunteer_id": acct_id,
        "record_type": "account",
        "email": clean_email,
        "name": clean_name,
        "role": clean_role,
        "pw_salt": salt,
        "pw_hash": _hash_password(raw_pw, salt),
        "created_at": int(time.time() * 1000),
    }
    if clean_shelter_id:
        record["shelter_id"] = clean_shelter_id

    try:
        db.put(m.VOLUNTEERS_TABLE, record)
    except Exception as e:
        if _is_missing_table(e):
            raise m.ApiError(
                503,
                "TABLE_MISSING",
                "Create a DynamoDB table named 'Volunteers' (partition key: volunteer_id, String) to save accounts.",
            )
        raise

    if clean_role == "volunteer":
        _ensure_volunteer_roster(clean_name, clean_email)

    return record


def register(email, password, name, role="volunteer", shelter_id=None):
    record = create_account_record(email, password, name, role=role, shelter_id=shelter_id)
    return {"token": make_token(record), "user": public_user(record)}


def login(email, password):
    clean_email = _normalize_email(email)
    raw_pw = str(password or "")
    if not raw_pw:
        raise m.ApiError(400, "INVALID", "Enter your password.")

    acct = None
    try:
        acct = db.get(m.VOLUNTEERS_TABLE, {"volunteer_id": _account_key(clean_email)})
    except Exception:
        acct = None

    if acct and m.is_account_row(acct):
        computed = _hash_password(raw_pw, acct.get("pw_salt", ""))
        if not hmac.compare_digest(computed, acct.get("pw_hash", "")):
            raise m.ApiError(401, "BAD_CREDENTIALS", "Incorrect email or password.")
        return {"token": make_token(acct), "user": public_user(acct)}

    if m.ALLOW_DEMO_ACCOUNTS:
        demo = next((d for d in DEMO_ACCOUNTS if d["email"] == clean_email), None)
        if demo and hmac.compare_digest(raw_pw, demo["password"]):
            user_obj = {
                "email": demo["email"],
                "name": demo["name"],
                "role": demo["role"],
                "shelter_id": demo["shelter_id"],
            }
            return {"token": make_token(user_obj), "user": user_obj}

    raise m.ApiError(401, "BAD_CREDENTIALS", "Incorrect email or password.")


def list_account_emails_by_name():
    """Returns lowercased volunteer name -> email map (never includes hashes or salts)."""
    try:
        rows = db.scan(m.VOLUNTEERS_TABLE)
    except Exception:
        return {}
    out = {}
    for row in rows:
        if m.is_account_row(row) and row.get("role") == "volunteer" and row.get("name"):
            out[str(row["name"]).strip().lower()] = row.get("email", "")
    if m.ALLOW_DEMO_ACCOUNTS:
        for d in DEMO_ACCOUNTS:
            if d["role"] == "volunteer":
                out.setdefault(d["name"].strip().lower(), d["email"])
    return out
