"""Amazon S3 presigned upload & view URL helpers for delivery proof photos."""
import uuid

import db
import models as m

_s3 = None

ALLOWED_TYPES = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
}


def _client():
    global _s3
    if _s3 is None:
        import boto3
        _s3 = boto3.client("s3", region_name=m.AWS_REGION)
    return _s3


def create_upload_url(claim_id, content_type):
    if not m.PHOTO_BUCKET:
        raise m.ApiError(
            400,
            "S3_NOT_CONFIGURED",
            "S3 photo uploads are not enabled yet.",
        )
    ctype = str(content_type or "image/jpeg").lower().strip()
    if ctype not in ALLOWED_TYPES:
        raise m.ApiError(400, "INVALID", "Only JPEG, PNG, or WebP images are supported.")
    c = db.get(m.CLAIMS_TABLE, {"claim_id": claim_id}) if claim_id else None
    if not c or c.get("status") not in (m.CLAIMED, m.PROOF_SUBMITTED):
        raise m.ApiError(400, "INVALID", "Active claim not found for photo upload.")

    ext = ALLOWED_TYPES[ctype]
    photo_key = f"deliveries/{claim_id}/{uuid.uuid4().hex[:8]}.{ext}"
    upload_url = _client().generate_presigned_url(
        "put_object",
        Params={"Bucket": m.PHOTO_BUCKET, "Key": photo_key, "ContentType": ctype},
        ExpiresIn=300,
    )
    return {"upload_url": upload_url, "photo_key": photo_key, "content_type": ctype}


def attach_photo_urls(claims):
    if m.PHOTO_BUCKET:
        s3 = _client()
        for c in claims:
            key = c.get("photo_key")
            if key:
                try:
                    c["photo_url"] = s3.generate_presigned_url(
                        "get_object",
                        Params={"Bucket": m.PHOTO_BUCKET, "Key": key},
                        ExpiresIn=3600,
                    )
                except Exception:
                    pass
    for c in claims:
        if not c.get("photo_url") and c.get("photo_data"):
            c["photo_url"] = c["photo_data"]
    return claims
