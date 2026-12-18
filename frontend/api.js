// Unified API layer supporting live AWS Lambda Function URL, S3 presigned uploads, and Location GPS sync.
window.Api = (() => {
  const base = ((window.APP_CONFIG && window.APP_CONFIG.API_BASE_URL) || "").trim().replace(/\/+$/, "");
  let useAws = Boolean(base);

  function normalizeTs(ts) {
    if (!ts) return null;
    const num = Number(ts);
    if (!Number.isFinite(num)) return null;
    return num < 1e12 ? num * 1000 : num;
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
        code: data.code || `HTTP_${res.status}`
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
        c.expires_at = normalizeTs(c.expires_at) || Date.now();
      });
      return {
        points: s.points || [],
        shelters: s.shelters || [],
        bundles: s.bundles || [],
        requests: s.requests || [],
        claims: s.claims || []
      };
    },

    claim: (p) => (useAws ? call("/claim", "POST", p) : LocalEngine.claim(p)),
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
    updateVolunteerLocation: (p) => (useAws ? call("/volunteer/location", "POST", p) : LocalEngine.updateVolunteerLocation(p)),
    resetLocal: () => LocalEngine.reset()
  };
})();
