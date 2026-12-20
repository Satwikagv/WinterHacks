import base64
import copy
import json
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import db
import handler
import models as m
from services import agent, auth, claims, requests as reqs, stock, volunteers


PK_MAP = {
    m.POINTS_TABLE: "point_id",
    m.SHELTERS_TABLE: "shelter_id",
    m.BUNDLES_TABLE: "bundle_id",
    m.REQUESTS_TABLE: "request_id",
    m.CLAIMS_TABLE: "claim_id",
    m.VOLUNTEERS_TABLE: "volunteer_id",
}


class FakeDynamo:
    def __init__(self):
        self.tables = {t: {} for t in PK_MAP}

    def get(self, table, key):
        pk = PK_MAP[table]
        item = self.tables[table].get(key[pk])
        return copy.deepcopy(item) if item is not None else None

    def scan(self, table):
        return [copy.deepcopy(v) for v in self.tables[table].values()]

    def put(self, table, item):
        pk = PK_MAP[table]
        self.tables[table][item[pk]] = copy.deepcopy(item)

    def delete(self, table, key):
        pk = PK_MAP[table]
        self.tables[table].pop(key[pk], None)

    def _eval_cond(self, item, cond, values):
        if not cond:
            return True
        clauses = [c.strip() for c in cond.split(" AND ")]
        for cl in clauses:
            if cl.startswith("attribute_not_exists("):
                if item is not None:
                    return False
                continue
            if item is None:
                return False
            mt = re.match(r"^#(\w+)\s*(=|>=|<=|>|<|<>)\s*(:\w+)$", cl)
            if not mt:
                raise AssertionError(f"Unsupported cond in test fake: {cl}")
            attr, op, vname = mt.groups()
            left = item.get(attr)
            right = values[vname]
            if left is None:
                return False
            if op == "=" and not (left == right):
                return False
            if op == "<>" and not (left != right):
                return False
            if op == ">=" and not (left >= right):
                return False
            if op == "<=" and not (left <= right):
                return False
            if op == ">" and not (left > right):
                return False
            if op == "<" and not (left < right):
                return False
        return True

    def _apply_update(self, item, expr, values):
        # Split into SET / REMOVE / ADD sections in any order
        tokens = re.split(r"\b(SET|REMOVE|ADD)\b", expr.strip())
        i = 1
        while i < len(tokens):
            kw = tokens[i]
            body = tokens[i + 1].strip()
            i += 2
            if kw == "SET":
                for assign in body.split(","):
                    k, v = assign.split("=", 1)
                    attr = k.strip().lstrip("#")
                    val = values[v.strip()]
                    item[attr] = copy.deepcopy(val)
            elif kw == "REMOVE":
                for k in body.split(","):
                    attr = k.strip().lstrip("#")
                    item.pop(attr, None)
            elif kw == "ADD":
                for pair in body.split(","):
                    k, v = pair.strip().split(None, 1)
                    attr = k.strip().lstrip("#")
                    delta = values[v.strip()]
                    item[attr] = item.get(attr, 0) + delta

    def transact(self, ops):
        reasons = []
        failed = False
        for op in ops:
            table = op["table"]
            pk = PK_MAP[table]
            if "put" in op:
                existing = self.tables[table].get(op["put"][pk])
                ok = self._eval_cond(existing, op.get("cond"), op.get("values", {}))
            else:
                existing = self.tables[table].get(op["key"][pk])
                ok = existing is not None and self._eval_cond(existing, op.get("cond"), op.get("values", {}))
            reasons.append("None" if ok else "ConditionalCheckFailed")
            if not ok:
                failed = True
        if failed:
            raise db.TransactionFailed(reasons)

        # Atomic apply on deep copy backup
        for op in ops:
            table = op["table"]
            pk = PK_MAP[table]
            if "put" in op:
                self.tables[table][op["put"][pk]] = copy.deepcopy(op["put"])
            else:
                item = self.tables[table][op["key"][pk]]
                self._apply_update(item, op["update"], op.get("values", {}))


class RedesignBackendTests(unittest.TestCase):
    def setUp(self):
        self.fake = FakeDynamo()
        self._orig = {
            "get": db.get,
            "scan": db.scan,
            "put": db.put,
            "delete": db.delete,
            "transact": db.transact,
        }
        db.get = self.fake.get
        db.scan = self.fake.scan
        db.put = self.fake.put
        db.delete = self.fake.delete
        db.transact = self.fake.transact
        self._orig_demo = m.ALLOW_DEMO_ACCOUNTS
        m.ALLOW_DEMO_ACCOUNTS = True
        stock.seed_if_empty()

    def tearDown(self):
        for k, v in self._orig.items():
            setattr(db, k, v)
        m.ALLOW_DEMO_ACCOUNTS = self._orig_demo

    def test_positive_int_validation(self):
        self.assertEqual(m.positive_int(5), 5)
        self.assertEqual(m.positive_int("12"), 12)
        for bad in (0, -2, True, False, 1.5, "2.5", "abc", "", None):
            self.assertIsNone(m.positive_int(bad), f"Expected None for {bad!r}")

    def test_handler_base64_and_non_dict_body(self):
        payload = base64.b64encode(json.dumps({"email": "asha@blanketrun.org", "password": "pass123"}).encode()).decode()
        res = handler.lambda_handler({
            "httpMethod": "POST",
            "rawPath": "/auth/login",
            "isBase64Encoded": True,
            "body": payload,
        }, None)
        self.assertEqual(res["statusCode"], 200)
        body = json.loads(res["body"])
        self.assertEqual(body["user"]["name"], "Asha")

        bad = handler.lambda_handler({
            "httpMethod": "POST",
            "rawPath": "/auth/login",
            "body": "[1, 2, 3]",
        }, None)
        self.assertEqual(bad["statusCode"], 400)
        self.assertEqual(json.loads(bad["body"])["code"], "BAD_JSON")

    def test_claim_split_release_merges_and_preserves_totals(self):
        # cp_01 starts with 24 blankets (b_01); r_01 needs 25 blankets (v=1)
        total_before = sum(int(b["qty"]) for b in self.fake.scan(m.BUNDLES_TABLE) if b["point_id"] == "cp_01" and b["item_type"] == "blanket")
        c = claims.claim(None, "r_01", "Asha", expected_request_version=1, point_id="cp_01", item_type="blanket", qty=10)
        self.assertEqual(c["qty"], 10)
        avail_after_claim = [b for b in self.fake.scan(m.BUNDLES_TABLE) if b["point_id"] == "cp_01" and b["item_type"] == "blanket" and b["status"] == m.AVAILABLE]
        self.assertEqual(sum(int(b["qty"]) for b in avail_after_claim), total_before - 10)

        # Returning the 10-blanket split bundle must merge back into b_01 rather than leaving two 14 & 10 bundles
        claims.release(c["claim_id"], "Asha")
        avail_after_release = [b for b in self.fake.scan(m.BUNDLES_TABLE) if b["point_id"] == "cp_01" and b["item_type"] == "blanket" and b["status"] == m.AVAILABLE]
        self.assertEqual(len(avail_after_release), 1)
        self.assertEqual(int(avail_after_release[0]["qty"]), total_before)
        req = self.fake.get(m.REQUESTS_TABLE, {"request_id": "r_01"})
        self.assertEqual(int(req["qty_open"]), 25)
        self.assertEqual(int(req["qty_allocated"]), 0)

    def test_claim_mismatch_version_and_fragment_cap(self):
        with self.assertRaises(m.ApiError) as cm:
            claims.claim(None, "r_01", "Asha", 1, point_id="cp_01", item_type="soup", qty=5)
        self.assertEqual(cm.exception.code, "MISMATCH")

        reqs.update_need("r_01", 20)  # bumps version to 2
        with self.assertRaises(m.ApiError) as cm2:
            claims.claim(None, "r_01", "Asha", 1, point_id="cp_01", item_type="blanket", qty=5)
        self.assertEqual(cm2.exception.code, "REQUEST_CHANGED")

        # Put 100 tiny 1-unit bundles at cp_01 for food -> claim 99 should fail TOO_MANY_BUNDLES instead of blowing DynamoDB 100-item limit
        for idx in range(100):
            self.fake.put(m.BUNDLES_TABLE, {"bundle_id": f"frag_{idx}", "point_id": "cp_01", "item_type": "food", "qty": 1, "status": m.AVAILABLE, "version": 1})
        reqs.update_need("r_04", 200)
        with self.assertRaises(m.ApiError) as cm3:
            claims.claim(None, "r_04", "Asha", 2, point_id="cp_01", item_type="food", qty=129)
        self.assertEqual(cm3.exception.code, "TOO_MANY_BUNDLES")

    def test_redirect_clears_proof_and_checks_guards(self):
        c = claims.claim(None, "r_01", "Asha", 1, point_id="cp_01", item_type="blanket", qty=5)
        res_proof = claims.submit_proof(c["claim_id"], "Asha", photo_data="data:image/jpeg;base64,abc", lat=12.9784, lng=77.5762, auto_complete=False)
        self.assertEqual(res_proof["status"], m.PROOF_SUBMITTED)
        self.assertTrue(res_proof["location_verified"])

        # Redirecting PROOF_SUBMITTED claim to r_03 (Govt Hospital blankets) resets to CLAIMED & clears proof fields
        claims.redirect(c["claim_id"], "Asha", "r_03", expected_request_version=1)
        stored = self.fake.get(m.CLAIMS_TABLE, {"claim_id": c["claim_id"]})
        self.assertEqual(stored["status"], m.CLAIMED)
        self.assertNotIn("photo_data", stored)
        self.assertNotIn("location_verified", stored)

    def test_submit_proof_null_gps_does_not_fake_verified(self):
        c = claims.claim(None, "r_01", "Asha", 1, point_id="cp_01", item_type="blanket", qty=4)
        out = claims.submit_proof(c["claim_id"], "Asha", photo_data="data:image/jpeg;base64,abc", lat=None, lng=None, auto_complete=True)
        self.assertEqual(out["status"], m.DELIVERED)
        self.assertNotIn("proof_distance_km", out)
        self.assertNotIn("location_verified", out)

    def test_mid_route_drop_and_shelter_ownership(self):
        c = claims.claim(None, "r_01", "Asha", 1, point_id="cp_01", item_type="blanket", qty=10)
        # Drop need to 4 (< 10 allocated): qty_open becomes -6 so UI warns volunteer
        upd = reqs.update_need("r_01", 4)
        self.assertEqual(upd["qty_open"], -6)

        # Shelter sh_02 cannot confirm r_01 (which belongs to sh_01)
        with self.assertRaises(m.ApiError) as cm:
            claims.deliver(c["claim_id"], confirmed_by="shelter", shelter_id="sh_02")
        self.assertEqual(cm.exception.status, 403)

        # Shelter sh_01 confirms delivery -> qty_delivered=10; cannot drop below 10 afterwards
        claims.deliver(c["claim_id"], confirmed_by="shelter", shelter_id="sh_01")
        with self.assertRaises(m.ApiError) as cm2:
            reqs.update_need("r_01", 5)
        self.assertEqual(cm2.exception.code, "BELOW_DELIVERED")

    def test_volunteers_delete_persists_and_rename_propagates(self):
        # Deleting default volunteer "Ramya" must persist across list_volunteers() & seed_if_empty()
        volunteers.delete_volunteer(name="Ramya")
        stock.seed_if_empty()
        names = [v["name"] for v in volunteers.list_volunteers()]
        self.assertNotIn("Ramya", names)

        # New volunteer add with account returns already_exists=False on first add
        res1 = volunteers.add_volunteer("Meera", email="meera@example.com", password="password12")
        self.assertFalse(res1["already_exists"])
        self.assertTrue(res1["created_account"])

        # Assign claim to Meera -> cannot delete Meera even by volunteer_id alone
        c = claims.claim(None, "r_01", "Meera", 1, point_id="cp_01", item_type="blanket", qty=5)
        with self.assertRaises(m.ApiError) as cm:
            volunteers.delete_volunteer(volunteer_id=res1["volunteer_id"])
        self.assertEqual(cm.exception.code, "HAS_ACTIVE_DISPATCH")

        # Rename Meera -> Meera Rao propagates to claim & bundle
        volunteers.update_volunteer(res1["volunteer_id"], "Meera Rao", old_name="Meera")
        c_after = self.fake.get(m.CLAIMS_TABLE, {"claim_id": c["claim_id"]})
        self.assertEqual(c_after["volunteer"], "Meera Rao")
        b_after = self.fake.get(m.BUNDLES_TABLE, {"bundle_id": c["bundle_id"]})
        self.assertEqual(b_after["claimed_by"], "Meera Rao")

    def test_demo_accounts_flag_and_agent_wmo(self):
        m.ALLOW_DEMO_ACCOUNTS = False
        with self.assertRaises(m.ApiError) as cm:
            auth.login("coordinator@blanketrun.org", "admin123")
        self.assertEqual(cm.exception.code, "BAD_CREDENTIALS")

        # Real registered PBKDF2 account still works with ALLOW_DEMO_ACCOUNTS=False
        reg = auth.register("real@example.com", "secret99", "Real Coord", role="admin")
        logged = auth.login("real@example.com", "secret99")
        self.assertEqual(logged["user"]["role"], "admin")
        self.assertTrue(auth.verify_token(reg["token"])["name"] == "Real Coord")

        # Weather labels include full WMO set
        for code in (55, 65, 71, 81, 82, 96):
            self.assertIn(code, agent.WMO_LABELS)
        reply = agent.recommend("Stock status?", volunteer="Coordinator", role="admin")
        self.assertEqual(reply["engine"], "night-assistant-ops")

    def test_multiple_loads_per_volunteer_allowed(self):
        c1 = claims.claim(None, "r_01", "Asha", 1, point_id="cp_01", item_type="blanket", qty=5)
        c2 = claims.claim(None, "r_02", "Asha", 1, point_id="cp_01", item_type="soup", qty=5)
        self.assertEqual(self.fake.get(m.CLAIMS_TABLE, {"claim_id": c1["claim_id"]})["status"], m.CLAIMED)
        self.assertEqual(self.fake.get(m.CLAIMS_TABLE, {"claim_id": c2["claim_id"]})["status"], m.CLAIMED)

        # Volunteer cannot call POST /claim directly (admin-only dispatch)
        vol_login = auth.login("asha@blanketrun.org", "pass123")
        res = handler.lambda_handler({
            "httpMethod": "POST",
            "rawPath": "/claim",
            "body": json.dumps({
                "auth_token": vol_login["token"],
                "point_id": "cp_01",
                "item_type": "blanket",
                "qty": 2,
                "request_id": "r_01",
                "expected_request_version": 1,
            }),
        }, None)
        self.assertEqual(res["statusCode"], 403)

        # All 5 shelter demo logins resolve to sh_01..sh_05 and can submit needs even after partial v1 seed
        self.fake.delete(m.SHELTERS_TABLE, {"shelter_id": "sh_04"})
        self.fake.delete(m.SHELTERS_TABLE, {"shelter_id": "sh_05"})
        stock.seed_if_empty()
        for i in range(1, 6):
            sh_res = auth.login(f"shelter{i}@blanketrun.org", "pass123")
            sid = sh_res["user"]["shelter_id"]
            self.assertEqual(sid, f"sh_0{i}")
            req_res = reqs.add_request(sid, "food", 4)
            self.assertEqual(req_res["shelter_id"], sid)


if __name__ == "__main__":
    unittest.main(verbosity=2)
