// Unified API layer supporting live AWS Lambda Function URL, S3 presigned uploads, Bedrock Agent & Location GPS sync.
window.Api = (() => {
  const base = ((window.APP_CONFIG && window.APP_CONFIG.API_BASE_URL) || "").trim().replace(/\/+$/, "");
  const VOL_CACHE_KEY = "warmth_bridge_aws_volunteers_v1";
  let useAws = Boolean(base);

  function normalizeTs(ts) {
    if (!ts) return null;
    const num = Number(ts);
    if (!Number.isFinite(num)) return null;
    return num < 1e12 ? num * 1000 : num;
  }

  function loadLocalVolunteers() {
    try {
      const list = JSON.parse(localStorage.getItem(VOL_CACHE_KEY));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  function saveLocalVolunteer(name) {
    const clean = String(name || "").trim().slice(0, 30);
    if (!clean) return;
    const existing = loadLocalVolunteers().filter((v) => String(v.name || "").toLowerCase() !== clean.toLowerCase());
    existing.unshift({ name: clean, created_at: Date.now() });
    localStorage.setItem(VOL_CACHE_KEY, JSON.stringify(existing));
  }

  function mergeVolunteers(serverVols, claims) {
    const seen = new Set();
    const out = [];
    const add = (name, created_at = 0) => {
      const clean = String(name || "").trim().slice(0, 30);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ name: clean, created_at });
    };
    loadLocalVolunteers().forEach((v) => add(v.name, v.created_at || 0));
    (serverVols || []).forEach((v) => add(typeof v === "string" ? v : v.name, v.created_at || 0));
    (claims || []).forEach((c) => add(c.volunteer, c.created_at || 0));
    ["Asha", "Sanjana", "Satwika", "Hima"].forEach((v) => add(v, 0));
    return out;
  }

  async function call(path, method, body) {
    const res = await fetch(base + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data.message || `Request failed (${res.status})`), {
        code: data.code || `HTTP_${res.status}`,
        status: res.status
      });
    }
    return data;
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Could not read image file."));
      reader.readAsDataURL(file);
    });
  }

  return {
    hasAwsConfig: () => Boolean(base),
    isAws: () => useAws,
    setUseAws: (flag) => {
      useAws = Boolean(base) && Boolean(flag);
    },

    getState: async () => {
      if (!useAws) return LocalEngine.getState();
      const s = await call("/state", "GET");
      (s.bundles || []).forEach((b) => {
        b.claim_expires_at = normalizeTs(b.claim_expires_at);
      });
      (s.requests || []).forEach((r) => {
        r.changed_at = normalizeTs(r.changed_at);
      });
      (s.claims || []).forEach((c) => {
        c.created_at = normalizeTs(c.created_at) || Date.now();
        c.expires_at = c.expires_at ? normalizeTs(c.expires_at) : null;
      });
      return {
        points: s.points || [],
        shelters: s.shelters || [],
        bundles: s.bundles || [],
        requests: s.requests || [],
        claims: s.claims || [],
        volunteers: mergeVolunteers(s.volunteers, s.claims)
      };
    },

    claim: async (p) => {
      if (!useAws) return LocalEngine.claim(p);
      try {
        return await call("/claim", "POST", p);
      } catch (e) {
        // Backward compatibility if remote Lambda hasn't been redeployed yet
        if (e.code === "NOT_FOUND" && p.bundle_id) {
          return call("/claim", "POST", {
            bundle_id: p.bundle_id,
            request_id: p.request_id,
            volunteer: p.volunteer,
            expected_request_version: p.expected_request_version
          });
        }
        throw e;
      }
    },
    release: (p) => (useAws ? call("/release", "POST", p) : LocalEngine.release(p)),
    redirect: (p) => (useAws ? call("/redirect", "POST", p) : LocalEngine.redirect(p)),

    deliverWithPhoto: async ({ claim_id, volunteer, file }) => {
      if (!useAws) {
        const photo_url = file ? await fileToDataUrl(file) : null;
        return LocalEngine.deliver({ claim_id, volunteer, photo_url });
      }
      let photo_key = null;
      if (file) {
        const ctype = file.type || "image/jpeg";
        const presign = await call("/photo/upload-url", "POST", { claim_id, content_type: ctype });
        const putRes = await fetch(presign.upload_url, {
          method: "PUT",
          headers: { "Content-Type": ctype },
          body: file
        });
        if (!putRes.ok) {
          throw new Error(`S3 photo upload failed (${putRes.status}). Check S3 bucket CORS.`);
        }
        photo_key = presign.photo_key;
      }
      return call("/deliver", "POST", { claim_id, volunteer, photo_key });
    },

    updateRequest: (p) => (useAws ? call("/request/update", "POST", p) : LocalEngine.updateRequest(p)),
    addRequest: (p) => (useAws ? call("/request", "POST", p) : LocalEngine.addRequest(p)),
    addBundle: (p) => (useAws ? call("/bundle", "POST", p) : LocalEngine.addBundle(p)),

    addVolunteer: async (p) => {
      if (!useAws) return LocalEngine.addVolunteer(p);
      saveLocalVolunteer(p && p.name);
      try {
        return await call("/volunteer", "POST", p);
      } catch (e) {
        if (e.status === 404) {
          return { name: String((p && p.name) || "").trim(), already_exists: false };
        }
        throw e;
      }
    },

    updateVolunteerLocation: (p) => (useAws ? call("/volunteer/location", "POST", p) : LocalEngine.updateVolunteerLocation(p)),

    agentRecommend: async (p, fallbackState) => {
      if (!useAws) return LocalEngine.agentRecommend(p);
      try {
        return await call("/agent/recommend", "POST", p);
      } catch {
        return fallbackState ? LocalEngine.buildAgentReply(fallbackState, p && p.prompt, p && p.volunteer) : LocalEngine.agentRecommend(p);
      }
    },

    resetLocal: () => LocalEngine.reset()
  };
})();
