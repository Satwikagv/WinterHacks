"""Lambda entry point (Function URL). Routing only.
GET /state, POST /claim, /release, /redirect, /deliver, /request/update, /bundle.
CORS is set on the Function URL in the console, NOT here (setting it in both places breaks browsers)."""
import json

import models as m
from services import agent, claims, geo, media, requests as reqs, stock, volunteers

HEADERS = {"Content-Type": "application/json"}


def respond(status, body):
    return {"statusCode": status, "headers": HEADERS, "body": json.dumps(m.clean(body))}


def _ver(body):
    ver = body.get("expected_request_version")
    if isinstance(ver, bool) or not isinstance(ver, int):
        raise m.ApiError(400, "INVALID", "expected_request_version is required.")
    return ver


def lambda_handler(event, context):
    if event.get("action") == "seed":  # only possible from the Lambda console Test tab, never from the web
        return stock.seed()
    method = event.get("httpMethod") or event.get("requestContext", {}).get("http", {}).get("method", "")
    path = (event.get("rawPath") or event.get("path") or "").rstrip("/")
    try:
        if method == "GET" and path.endswith("/state"):
            stock.seed_if_empty()
            claims.expire_stale()
            return respond(200, stock.full_state())
        if method != "POST":
            return respond(404, {"code": "NOT_FOUND", "message": f"Unsupported route {method} {path}"})
        body = json.loads(event.get("body") or "{}")
        if path.endswith("/claim"):
            return respond(
                200,
                claims.claim(
                    body.get("bundle_id"),
                    body.get("request_id"),
                    body.get("volunteer"),
                    _ver(body),
                    point_id=body.get("point_id"),
                    item_type=body.get("item_type"),
                    qty=body.get("qty"),
                ),
            )
        if path.endswith("/release"):
            return respond(200, claims.release(body.get("claim_id"), body.get("volunteer")))
        if path.endswith("/redirect"):
            return respond(200, claims.redirect(body.get("claim_id"), body.get("volunteer"), body.get("new_request_id"), _ver(body)))
        if path.endswith("/deliver"):
            return respond(200, claims.deliver(body.get("claim_id"), body.get("volunteer"), body.get("photo_key")))
        if path.endswith("/photo/upload-url"):
            return respond(200, media.create_upload_url(body.get("claim_id"), body.get("content_type")))
        if path.endswith("/volunteer/location"):
            return respond(200, geo.update_volunteer_location(body.get("volunteer"), body.get("lat"), body.get("lng"), body.get("claim_id")))
        if path.endswith("/volunteer"):
            return respond(200, volunteers.add_volunteer(body.get("name")))
        if path.endswith("/agent/recommend"):
            return respond(200, agent.recommend(body.get("prompt"), body.get("volunteer")))
        if path.endswith("/route/calc"):
            return respond(200, geo.calculate_route(body.get("from_lng"), body.get("from_lat"), body.get("to_lng"), body.get("to_lat")))
        if path.endswith("/request/update"):
            return respond(200, reqs.update_need(body.get("request_id"), body.get("qty_needed")))
        if path.endswith("/request"):
            return respond(200, reqs.add_request(body.get("shelter_id"), body.get("item_type"), body.get("qty_needed")))
        if path.endswith("/bundle"):
            return respond(200, stock.add_bundle(body.get("point_id"), body.get("item_type"), body.get("qty")))
        return respond(404, {"code": "NOT_FOUND", "message": f"Unsupported route {method} {path}"})
    except m.ApiError as e:
        return respond(e.status, {"code": e.code, "message": e.message})
    except json.JSONDecodeError:
        return respond(400, {"code": "BAD_JSON", "message": "Invalid JSON body"})
