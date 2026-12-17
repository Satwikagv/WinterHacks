import json
from datetime import datetime, timezone

import boto3

db = boto3.resource("dynamodb")
hotspots = db.Table("Hotspots")
deliveries = db.Table("Deliveries")


def reply(data, code=200):
    # DynamoDB returns numbers as Decimal, so convert them to int
    return {"statusCode": code,
            "headers": {"Content-Type": "application/json"},
            "body": json.dumps(data, default=int)}


def add_need(area_id, name, count, confirmed):
    old = hotspots.get_item(Key={"area_id": area_id}).get("Item")

    # Only places that you added to the table are allowed
    if not old:
        return reply({"error": "This place is not on the approved list."}, 400)

    # Warn if this area was covered in the last 3 days
    if old.get("last_covered") and not confirmed:
        gap = datetime.now(timezone.utc) - datetime.fromisoformat(old["last_covered"])
        if gap.days < 3:
            return reply({"warning": gap.days})

    hotspots.update_item(
        Key={"area_id": area_id},
        UpdateExpression="SET #a = if_not_exists(#a, :a), "
                         "delivered = if_not_exists(delivered, :z), "
                         "total_delivered = if_not_exists(total_delivered, :z) "
                         "ADD needed :c",
        ExpressionAttributeNames={"#a": "area"},
        ExpressionAttributeValues={":a": name, ":c": count, ":z": 0},
    )
    return reply({"message": "Added."})


def deliver(area_id, count):
    now = datetime.now(timezone.utc).isoformat()
    try:
        spot = hotspots.update_item(
            Key={"area_id": area_id},
            UpdateExpression="ADD delivered :c",
            ConditionExpression="needed > :z",
            ExpressionAttributeValues={":c": count, ":z": 0},
            ReturnValues="ALL_NEW",
        )["Attributes"]
    except db.meta.client.exceptions.ConditionalCheckFailedException:
        return reply({"error": "This area has no open need."}, 400)

    deliveries.put_item(Item={"area_id": area_id, "delivered_at": now, "count": count})

    if spot["delivered"] < spot["needed"]:
        return reply({"message": "Delivery recorded."})

    hotspots.update_item(
        Key={"area_id": area_id},
        UpdateExpression="SET needed = :z, delivered = :z, last_covered = :t "
                         "ADD total_delivered :d",
        ExpressionAttributeValues={":z": 0, ":t": now, ":d": spot["delivered"]},
    )
    return reply({"message": "Task cleared: " + spot["area"]})


def lambda_handler(event, context):
    method = event.get("requestContext", {}).get("http", {}).get("method", "GET")
    if method == "GET":
        return reply({"hotspots": hotspots.scan()["Items"]})

    try:
        body = json.loads(event.get("body") or "{}")
        name = " ".join(str(body["area"]).split())
        count = int(body["count"])
        action = body["action"]
    except (KeyError, ValueError, TypeError):
        return reply({"error": "Send action, area and count."}, 400)

    if not name or count < 1:
        return reply({"error": "Enter an area and a number above 0."}, 400)

    if action == "need":
        return add_need(name.lower(), name, count, body.get("confirmed") is True)
    if action == "deliver":
        return deliver(name.lower(), count)
    return reply({"error": "Unknown action."}, 400)
