"""Thin DynamoDB layer. Services only talk to this file, so tests can swap it for a fake."""
import re

_client = None
_resource = None


class TransactionFailed(Exception):
    def __init__(self, reasons):
        super().__init__("transaction cancelled")
        self.reasons = reasons


def _names(*exprs):
    found = set()
    for e in exprs:
        found |= set(re.findall(r"#\w+", e or ""))
    return {n: n[1:] for n in found}


def _boto():
    global _client, _resource
    if _client is None:
        import boto3
        _client = boto3.client("dynamodb")
        _resource = boto3.resource("dynamodb")
    return _client, _resource


def get(table, key):
    _, res = _boto()
    return res.Table(table).get_item(Key=key, ConsistentRead=True).get("Item")


def scan(table):
    _, res = _boto()
    t = res.Table(table)
    out, kwargs = [], {"ConsistentRead": True}
    while True:
        page = t.scan(**kwargs)
        out += page.get("Items", [])
        if "LastEvaluatedKey" not in page:
            return out
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def put(table, item):
    _, res = _boto()
    res.Table(table).put_item(Item=item)


def delete(table, key):
    _, res = _boto()
    res.Table(table).delete_item(Key=key)


def transact(ops):
    """ops: {"table","key","cond","update","values"} or {"table","put","cond"}. Values are plain Python.
    Either every op applies or none does."""
    from boto3.dynamodb.types import TypeSerializer
    from botocore.exceptions import ClientError
    client, _ = _boto()
    ser = TypeSerializer()
    items = []
    for op in ops:
        vals = {k: ser.serialize(v) for k, v in op.get("values", {}).items()}
        if "put" in op:
            body = {"TableName": op["table"], "Item": {k: ser.serialize(v) for k, v in op["put"].items()}}
            if op.get("cond"):
                body["ConditionExpression"] = op["cond"]
                names = _names(op["cond"])
                if names:
                    body["ExpressionAttributeNames"] = names
            if vals:
                body["ExpressionAttributeValues"] = vals
            items.append({"Put": body})
        else:
            body = {"TableName": op["table"], "Key": {k: ser.serialize(v) for k, v in op["key"].items()},
                    "UpdateExpression": op["update"]}
            if op.get("cond"):
                body["ConditionExpression"] = op["cond"]
            names = _names(op["update"], op.get("cond"))
            if names:
                body["ExpressionAttributeNames"] = names
            if vals:
                body["ExpressionAttributeValues"] = vals
            items.append({"Update": body})
    try:
        client.transact_write_items(TransactItems=items)
    except ClientError as e:
        if e.response["Error"]["Code"] == "TransactionCanceledException":
            raise TransactionFailed([r.get("Code") for r in e.response.get("CancellationReasons", [])])
        raise
