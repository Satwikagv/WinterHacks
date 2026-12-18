// Local demo engine: mirrors AWS Lambda + DynamoDB + S3 + Location Service rules.
window.LocalEngine = (() => {
  const KEY = "blanket_run_pro_v2";
  const SEED = {
    points: [
      { point_id: "cp_01", name: "Community Hall Centre", lat: 12.9716, lng: 77.5946 },
      { point_id: "cp_02", name: "Temple Annex Centre", lat: 12.9825, lng: 77.6081 },
      { point_id: "cp_03", name: "College Main Gate Centre", lat: 12.9612, lng: 77.6387 }
    ],
    shelters: [
      { shelter_id: "sh_01", name: "Night Shelter, Gandhi Nagar", lat: 12.9784, lng: 77.5762 },
      { shelter_id: "sh_02", name: "Govt Hospital Gate Shelter", lat: 12.9592, lng: 77.5855 },
      { shelter_id: "sh_03", name: "Railway Station Camp", lat: 12.9767, lng: 77.5713 }
    ],
    bundles: [
      { bundle_id: "b_01", point_id: "cp_01", item_type: "blanket", qty: 12 },
      { bundle_id: "b_02", point_id: "cp_01", item_type: "jacket", qty: 5 },
      { bundle_id: "b_03", point_id: "cp_02", item_type: "blanket", qty: 20 },
      { bundle_id: "b_04", point_id: "cp_02", item_type: "blanket", qty: 8 },
      { bundle_id: "b_05", point_id: "cp_03", item_type: "jacket", qty: 10 },
      { bundle_id: "b_06", point_id: "cp_03", item_type: "blanket", qty: 15 }
    ],
    requests: [
      { request_id: "r_01", shelter_id: "sh_01", item_type: "blanket", qty_needed: 25 },
      { request_id: "r_02", shelter_id: "sh_01", item_type: "jacket", qty_needed: 10 },
      { request_id: "r_03", shelter_id: "sh_02", item_type: "blanket", qty_needed: 30 },
      { request_id: "r_04", shelter_id: "sh_03", item_type: "jacket", qty_needed: 8 }
    ]
  };

  const ttl = () => (window.APP_CONFIG.CLAIM_TTL_MINUTES || 120) * 60000;
  const err = (code, message) => Object.assign(new Error(message), { code });
  const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
  const open = (r) => r.qty_needed - r.qty_allocated;

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s && Array.isArray(s.bundles)) return s;
    } catch {}
    const s = JSON.parse(JSON.stringify(SEED));
    s.bundles.forEach((b) => Object.assign(b, { status: "AVAILABLE", claimed_by: null, claim_expires_at: null, version: 1 }));
    s.requests.forEach((r) => Object.assign(r, { qty_allocated: 0, qty_delivered: 0, version: 1, changed_at: null }));
    s.claims = [];
    return s;
  }

  const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));

  function revert(s, c, status) {
    const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
    const r = s.requests.find((x) => x.request_id === c.request_id);
    c.status = status;
    if (b && b.status === "CLAIMED") {
      Object.assign(b, { status: "AVAILABLE", claimed_by: null, claim_expires_at: null, version: b.version + 1 });
    }
    if (r) r.qty_allocated = Math.max(0, r.qty_allocated - c.qty);
  }

  function expire(s) {
    const now = Date.now();
    s.claims.filter((c) => c.status === "CLAIMED" && c.expires_at < now).forEach((c) => revert(s, c, "EXPIRED"));
  }

  function mine(s, claim_id, volunteer, what) {
    const c = s.claims.find((x) => x.claim_id === claim_id);
    if (!c || c.status !== "CLAIMED" || !same(c.volunteer, volunteer)) {
      throw err("INVALID", `This claim cannot be ${what} (it may have expired or belongs to another volunteer).`);
    }
    return c;
  }

  return {
    async getState() {
      const s = load();
      expire(s);
      save(s);
      return JSON.parse(JSON.stringify(s));
    },

    async claim({ bundle_id, request_id, volunteer, expected_request_version }) {
      volunteer = String(volunteer || "").trim();
      if (!volunteer) throw err("INVALID", "Enter your volunteer name first.");
      const s = load();
      expire(s);
      const b = s.bundles.find((x) => x.bundle_id === bundle_id);
      const r = s.requests.find((x) => x.request_id === request_id);
      if (!b || !r) throw err("NOT_FOUND", "Bundle or shelter request not found.");
      if (b.status !== "AVAILABLE") {
        save(s);
        throw err("BUNDLE_TAKEN", `Just claimed by ${b.claimed_by || "another volunteer"}. Pick another bundle.`);
      }
      if (b.item_type !== r.item_type) throw err("MISMATCH", "Bundle item type does not match the shelter request.");
      if (r.version !== expected_request_version) {
        save(s);
        throw err("REQUEST_CHANGED", "This shelter updated its request. Review the updated numbers and try again.");
      }
      if (open(r) < b.qty) {
        save(s);
        throw err("REQUEST_FULL", "This shelter does not need that many more items.");
      }

      const now = Date.now();
      const claim = {
        claim_id: "c_" + now + Math.floor(Math.random() * 1000),
        bundle_id,
        request_id,
        volunteer,
        qty: b.qty,
        status: "CLAIMED",
        created_at: now,
        expires_at: now + ttl()
      };
      Object.assign(b, { status: "CLAIMED", claimed_by: volunteer, claim_expires_at: claim.expires_at, version: b.version + 1 });
      r.qty_allocated += b.qty;
      s.claims.unshift(claim);
      save(s);
      return claim;
    },

    async release({ claim_id, volunteer }) {
      const s = load();
      const c = mine(s, claim_id, volunteer, "released");
      revert(s, c, "RELEASED");
      save(s);
      return c;
    },

    async redirect({ claim_id, volunteer, new_request_id, expected_request_version }) {
      const s = load();
      const c = mine(s, claim_id, volunteer, "redirected");
      const old = s.requests.find((x) => x.request_id === c.request_id);
      const nw = s.requests.find((x) => x.request_id === new_request_id);
      if (!nw || nw === old) throw err("INVALID", "Pick a different shelter.");
      if (nw.item_type !== old.item_type) throw err("MISMATCH", "That shelter requested a different item type.");
      if (nw.version !== expected_request_version) {
        throw err("REQUEST_CHANGED", "That shelter updated its request. Review the updated numbers and confirm.");
      }
      if (open(nw) < c.qty) throw err("REQUEST_FULL", "That shelter does not need that many more.");
      old.qty_allocated = Math.max(0, old.qty_allocated - c.qty);
      nw.qty_allocated += c.qty;
      c.request_id = nw.request_id;
      save(s);
      return c;
    },

    async deliver({ claim_id, volunteer, photo_url }) {
      const s = load();
      const c = mine(s, claim_id, volunteer, "marked delivered");
      const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
      const r = s.requests.find((x) => x.request_id === c.request_id);
      c.status = "DELIVERED";
      if (photo_url) c.photo_url = photo_url;
      if (b) {
        b.status = "DELIVERED";
        b.version += 1;
      }
      if (r) r.qty_delivered += c.qty;
      save(s);
      return c;
    },

    async updateRequest({ request_id, qty_needed }) {
      const s = load();
      const r = s.requests.find((x) => x.request_id === request_id);
      if (!r || !Number.isInteger(qty_needed) || qty_needed < 0) {
        throw err("INVALID", "Enter a whole number, 0 or more.");
      }
      r.qty_needed = qty_needed;
      r.version += 1;
      r.changed_at = Date.now();
      save(s);
      return r;
    },

    async addRequest({ shelter_id, item_type, qty_needed }) {
      const s = load();
      if (!s.shelters.find((sh) => sh.shelter_id === shelter_id) || !["blanket", "jacket"].includes(item_type) || !Number.isInteger(qty_needed) || qty_needed <= 0) {
        throw err("INVALID", "Pick a shelter, item type, and whole number above 0.");
      }
      const req = {
        request_id: "r_" + Date.now(),
        shelter_id,
        item_type,
        qty_needed,
        qty_allocated: 0,
        qty_delivered: 0,
        version: 1,
        changed_at: Date.now()
      };
      s.requests.push(req);
      save(s);
      return req;
    },

    async addBundle({ point_id, item_type, qty }) {
      const s = load();
      if (!s.points.find((p) => p.point_id === point_id) || !["blanket", "jacket"].includes(item_type) || !Number.isInteger(qty) || qty <= 0) {
        throw err("INVALID", "Pick a centre, item type, and whole number above 0.");
      }
      s.bundles.push({
        bundle_id: "b_" + Date.now(),
        point_id,
        item_type,
        qty,
        status: "AVAILABLE",
        claimed_by: null,
        claim_expires_at: null,
        version: 1
      });
      save(s);
    },

    async updateVolunteerLocation({ volunteer, lat, lng, claim_id }) {
      const s = load();
      let updated = 0;
      s.claims.forEach((c) => {
        if (c.status === "CLAIMED" && same(c.volunteer, volunteer) && (!claim_id || c.claim_id === claim_id)) {
          c.volunteer_lat = lat;
          c.volunteer_lng = lng;
          c.location_updated_at = Date.now();
          updated++;
        }
      });
      save(s);
      return { volunteer, lat, lng, updated_claims: updated };
    },

    async reset() {
      localStorage.removeItem(KEY);
    }
  };
})();
