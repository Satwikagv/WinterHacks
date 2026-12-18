import os
from decimal import Decimal

POINTS_TABLE = os.environ.get("POINTS_TABLE", "Points")
SHELTERS_TABLE = os.environ.get("SHELTERS_TABLE", "Shelters")
BUNDLES_TABLE = os.environ.get("BUNDLES_TABLE", "Bundles")
REQUESTS_TABLE = os.environ.get("REQUESTS_TABLE", "Requests")
CLAIMS_TABLE = os.environ.get("CLAIMS_TABLE", "Claims")
VOLUNTEERS_TABLE = os.environ.get("VOLUNTEERS_TABLE", "Volunteers")
CLAIM_TTL_SECONDS = int(os.environ.get("CLAIM_TTL_SECONDS", "0"))

# Optional AWS S3, Amazon Location Service & Amazon Bedrock configuration
PHOTO_BUCKET = os.environ.get("PHOTO_BUCKET", "").strip()
ROUTE_CALCULATOR = os.environ.get("ROUTE_CALCULATOR", "").strip()
BEDROCK_MODEL_ID = os.environ.get("BEDROCK_MODEL_ID", "").strip()
AWS_REGION = os.environ.get("AWS_REGION", "ap-southeast-2").strip()

AVAILABLE, CLAIMED, DELIVERED = "AVAILABLE", "CLAIMED", "DELIVERED"
RELEASED, EXPIRED, CONSUMED = "RELEASED", "EXPIRED", "CONSUMED"
ITEM_TYPES = ("blanket", "jacket")
DEFAULT_VOLUNTEERS = ["Asha", "Sanjana", "Satwika", "Hima"]


class ApiError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def positive_int(v):
    if isinstance(v, bool):
        return None
    try:
        n = int(v)
        return n if n > 0 else None
    except (TypeError, ValueError):
        return None


def same_person(a, b):
    return str(a or "").strip().lower() == str(b or "").strip().lower()


def clean(obj):
    if isinstance(obj, list):
        return [clean(x) for x in obj]
    if isinstance(obj, dict):
        return {k: clean(v) for k, v in obj.items()}
    if isinstance(obj, Decimal):
        return int(obj) if obj % 1 == 0 else float(obj)
    return obj
