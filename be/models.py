import os
from decimal import Decimal

POINTS_TABLE = os.environ.get("POINTS_TABLE", "Points")
SHELTERS_TABLE = os.environ.get("SHELTERS_TABLE", "Shelters")
BUNDLES_TABLE = os.environ.get("BUNDLES_TABLE", "Bundles")
REQUESTS_TABLE = os.environ.get("REQUESTS_TABLE", "Requests")
CLAIMS_TABLE = os.environ.get("CLAIMS_TABLE", "Claims")
VOLUNTEERS_TABLE = os.environ.get("VOLUNTEERS_TABLE", "Volunteers")
CLAIM_TTL_SECONDS = int(os.environ.get("CLAIM_TTL_SECONDS", "0"))

# Auth signing secret (set AUTH_SECRET in Lambda environment variables for production)
AUTH_SECRET = os.environ.get("AUTH_SECRET", "blanket-run-nordic-secret-v2-change-me").strip()
TOKEN_TTL_SECONDS = int(os.environ.get("TOKEN_TTL_SECONDS", str(7 * 24 * 3600)))
ALLOW_DEMO_ACCOUNTS = os.environ.get("ALLOW_DEMO_ACCOUNTS", "true").strip().lower() not in ("0", "false", "no")

# Optional AWS S3, Amazon Location Service & Amazon Bedrock configuration
PHOTO_BUCKET = os.environ.get("PHOTO_BUCKET", "").strip()
ROUTE_CALCULATOR = os.environ.get("ROUTE_CALCULATOR", "").strip()
BEDROCK_MODEL_ID = os.environ.get("BEDROCK_MODEL_ID", "").strip()
AWS_REGION = os.environ.get("AWS_REGION", "ap-southeast-2").strip()

# Weather target (Bengaluru)
CITY_NAME = os.environ.get("CITY_NAME", "Bengaluru").strip()
CITY_LAT = float(os.environ.get("CITY_LAT", "12.9716"))
CITY_LNG = float(os.environ.get("CITY_LNG", "77.5946"))

AVAILABLE, CLAIMED, PROOF_SUBMITTED, DELIVERED = "AVAILABLE", "CLAIMED", "PROOF_SUBMITTED", "DELIVERED"
RELEASED, EXPIRED, CONSUMED = "RELEASED", "EXPIRED", "CONSUMED"
ITEM_TYPES = ("blanket", "jacket", "soup", "food")
ROLES = ("admin", "volunteer", "shelter")
DEFAULT_VOLUNTEERS = ["Asha", "Sanjana", "Satwika", "Hima", "Ramya"]
MAX_INLINE_PHOTO_LEN = 85000


class ApiError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def positive_int(v):
    if isinstance(v, (bool, float)):
        return None
    if isinstance(v, str) and not v.strip().lstrip("+").isdigit():
        return None
    try:
        n = int(v)
        return n if n > 0 else None
    except (TypeError, ValueError):
        return None


def same_person(a, b):
    return str(a or "").strip().lower() == str(b or "").strip().lower()


def is_account_row(item):
    if not isinstance(item, dict):
        return False
    return item.get("record_type") == "account" or str(item.get("volunteer_id", "")).startswith("acct_")


def is_meta_row(item):
    return isinstance(item, dict) and item.get("record_type") == "meta"


def clean(obj):
    if isinstance(obj, list):
        return [clean(x) for x in obj]
    if isinstance(obj, dict):
        return {k: clean(v) for k, v in obj.items()}
    if isinstance(obj, Decimal):
        return int(obj) if obj % 1 == 0 else float(obj)
    return obj
