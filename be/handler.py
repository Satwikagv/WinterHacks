"""Lambda entry point (Function URL).

CORS is set on the Function URL in the AWS console, NOT here.
Auth tokens are accepted from either `Authorization: Bearer <token>` or JSON body `auth_token`
so existing Function URL CORS Allow-Headers (`content-type`) never fail preflight.
"""
import base64
import json

import models as m
from services import agent, auth, claims, geo, media, requests as reqs, stock, volunteers

HEADERS = {"Content-Type": "application/json"}


def respond(status, body):
    return {"statusCode": status, "headers": HEADERS, "body": json.dumps(m.clean(body))}


def _ver(body):
    ver = body.get("expected_request_version")
    if isinstance(ver, bool) or not isinstance(ver, int):
        raise m.ApiError(400, "INVALID", "expected_request_version is required.")
    return ver


def lambda_handler(event, context):
    if event.get("action") == "seed":
        return stock.seed()

    method = event.get("httpMethod") or event.get("requestContext", {}).get("http", {}).get("method", "")
    path = (event.get("rawPath") or event.get("path") or "").rstrip("/")

    try:
        if method == "GET" and path.endswith("/state"):
            stock.seed_if_empty()
            claims.expire_stale()
            return respond(200, stock.full_state())
        if method == "GET" and path.endswith("/weather"):
            return respond(200, agent.get_weather())

        if method != "POST":
            return respond(404, {"code": "NOT_FOUND", "message": f"Unsupported route {method} {path}"})

        raw_body = event.get("body") or "{}"
        if event.get("isBase64Encoded") and isinstance(raw_body, str):
            raw_body = base64.b64decode(raw_body).decode("utf-8")
        body = json.loads(raw_body)
        if not isinstance(body, dict):
            return respond(400, {"code": "BAD_JSON", "message": "JSON body must be an object."})

        # Public auth routes
        if path.endswith("/auth/login"):
            return respond(200, auth.login(body.get("email"), body.get("password")))
        if path.endswith("/auth/register"):
            return respond(
                200,
                auth.register(
                    body.get("email"),
                    body.get("password"),
                    body.get("name"),
                    role=body.get("role", "volunteer"),
                    shelter_id=body.get("shelter_id"),
                ),
            )
        if path.endswith("/auth/me"):
            user = auth.require_auth(event, body)
            return respond(200, {"user": user})

        # Authenticated routes
        if path.endswith("/claim"):
            user = auth.require_auth(event, body, ("admin",))
            vol_name = body.get("volunteer")
            return respond(
                200,
                claims.claim(
                    body.get("bundle_id"),
                    body.get("request_id"),
                    vol_name,
                    _ver(body),
                    point_id=body.get("point_id"),
                    item_type=body.get("item_type"),
                    qty=body.get("qty"),
                ),
            )
        if path.endswith("/release"):
            user = auth.require_auth(event, body, ("admin", "volunteer"))
            vol_filter = None if user["role"] == "admin" else user["name"]
            return respond(200, claims.release(body.get("claim_id"), vol_filter))
        if path.endswith("/redirect"):
            user = auth.require_auth(event, body, ("admin", "volunteer"))
            vol_filter = None if user["role"] == "admin" else user["name"]
            return respond(200, claims.redirect(body.get("claim_id"), vol_filter, body.get("new_request_id"), _ver(body)))
        if path.endswith("/claim/confirm"):
            user = auth.require_auth(event, body, ("shelter", "admin"))
            sh_filter = user.get("shelter_id") if user["role"] == "shelter" else None
            cb = "shelter" if user["role"] == "shelter" else "admin"
            return respond(200, claims.deliver(body.get("claim_id"), volunteer=None, confirmed_by=cb, shelter_id=sh_filter))
        if path.endswith("/deliver"):
            user = auth.require_auth(event, body, ("admin", "shelter"))
            sh_filter = user.get("shelter_id") if user["role"] == "shelter" else None
            cb = "shelter" if user["role"] == "shelter" else "admin"
            return respond(200, claims.deliver(body.get("claim_id"), None, body.get("photo_key"), confirmed_by=cb, shelter_id=sh_filter))
        if path.endswith("/claim/proof"):
            user = auth.require_auth(event, body, ("volunteer", "admin"))
            vol_filter = None if user["role"] == "admin" else user["name"]
            return respond(
                200,
                claims.submit_proof(
                    body.get("claim_id"),
                    vol_filter,
                    photo_key=body.get("photo_key"),
                    lat=body.get("lat"),
                    lng=body.get("lng"),
                    photo_data=body.get("photo_data"),
                    auto_complete=bool(body.get("auto_complete", True)),
                ),
            )
        if path.endswith("/claim/reject-proof"):
            auth.require_auth(event, body, ("admin",))
            return respond(200, claims.reject_proof(body.get("claim_id")))
        if path.endswith("/photo/upload-url"):
            auth.require_auth(event, body, ("volunteer", "admin"))
            return respond(200, media.create_upload_url(body.get("claim_id"), body.get("content_type")))
        if path.endswith("/volunteer/location"):
            user = auth.require_auth(event, body, ("volunteer", "admin"))
            vol_name = body.get("volunteer") if user["role"] == "admin" else user["name"]
            return respond(200, geo.update_volunteer_location(vol_name, body.get("lat"), body.get("lng"), body.get("claim_id")))
        if path.endswith("/volunteer/update"):
            auth.require_auth(event, body, ("admin",))
            return respond(200, volunteers.update_volunteer(body.get("volunteer_id"), body.get("name"), body.get("old_name")))
        if path.endswith("/volunteer/delete"):
            auth.require_auth(event, body, ("admin",))
            return respond(200, volunteers.delete_volunteer(body.get("volunteer_id"), body.get("name")))
        if path.endswith("/volunteer"):
            auth.require_auth(event, body, ("admin",))
            return respond(200, volunteers.add_volunteer(body.get("name"), body.get("email"), body.get("password")))
        if path.endswith("/point/update"):
            auth.require_auth(event, body, ("admin",))
            return respond(200, stock.rename_point(body.get("point_id"), body.get("name")))
        if path.endswith("/point"):
            auth.require_auth(event, body, ("admin",))
            return respond(200, stock.add_point(body.get("name"), body.get("lat"), body.get("lng")))
        if path.endswith("/agent/recommend"):
            user = auth.require_auth(event, body)
            return respond(200, agent.recommend(body.get("prompt"), user.get("name"), role=user.get("role")))
        if path.endswith("/route/calc"):
            auth.require_auth(event, body)
            return respond(200, geo.calculate_route(body.get("from_lng"), body.get("from_lat"), body.get("to_lng"), body.get("to_lat")))
        if path.endswith("/request/update"):
            user = auth.require_auth(event, body, ("shelter", "admin"))
            if user["role"] == "shelter":
                r = reqs.db.get(m.REQUESTS_TABLE, {"request_id": body.get("request_id")}) if body.get("request_id") else None
                if not r or r.get("shelter_id") != user.get("shelter_id"):
                    raise m.ApiError(403, "FORBIDDEN", "You can only update your own shelter's requests.")
            return respond(200, reqs.update_need(body.get("request_id"), body.get("qty_needed")))
        if path.endswith("/request"):
            user = auth.require_auth(event, body, ("shelter", "admin"))
            target_sh = user.get("shelter_id") if user["role"] == "shelter" else body.get("shelter_id")
            return respond(200, reqs.add_request(target_sh, body.get("item_type"), body.get("qty_needed")))
        if path.endswith("/bundle"):
            auth.require_auth(event, body, ("admin",))
            return respond(200, stock.add_bundle(body.get("point_id"), body.get("item_type"), body.get("qty")))

        return respond(404, {"code": "NOT_FOUND", "message": f"Unsupported route {method} {path}"})
    except m.ApiError as e:
        return respond(e.status, {"code": e.code, "message": e.message})
    except json.JSONDecodeError:
        return respond(400, {"code": "BAD_JSON", "message": "Invalid JSON body"})
