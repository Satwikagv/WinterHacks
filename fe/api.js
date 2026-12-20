// Unified API layer: sends auth_token in JSON body to prevent CORS Authorization preflight issues.
window.Api = (() => {
  const base = ((window.APP_CONFIG && window.APP_CONFIG.API_BASE_URL) || "").trim().replace(/\/+$/, "");
  const SESSION_KEY = "blanket_run_session_v1";
  let useAws = Boolean(base);

  function loadSession() {
    try {
      const s = JSON.parse(localStorage.getItem(SESSION_KEY));
      return s && s.token && s.user ? s : null;
    } catch { return null; }
  }

  function saveSession(session) {
    if (!session) localStorage.removeItem(SESSION_KEY);
    else localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function normalizeTs(ts) {
    if (!ts) return null;
    const num = Number(ts);
    if (!Number.isFinite(num)) return null;
    return num < 1e12 ? num * 1000 : num;
  }

  async function call(path, method, body, skipAuthToken = false) {
    const sess = loadSession();
    let payload = body;
    if (method === "POST" && !skipAuthToken && sess && sess.token) {
      payload = { ...(body || {}), auth_token: sess.token };
    }
    const res = await fetch(base + path, {
      method,
      headers: payload ? { "Content-Type": "application/json" } : {},
      body: payload ? JSON.stringify(payload) : undefined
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

  function compressToThumbnail(file, maxWidth = 420, quality = 0.58) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Could not read image file."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Invalid image file."));
        img.onload = () => {
          const scale = Math.min(1, maxWidth / (img.width || maxWidth));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", quality));
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  }

  return {
    isAws: () => useAws,
    getSession: loadSession,
    logout: () => saveSession(null),

    login: async (p) => {
      const res = useAws ? await call("/auth/login", "POST", p, true) : await LocalEngine.login(p);
      saveSession({ token: res.token, user: res.user });
      return res;
    },

    register: async (p) => {
      const res = useAws ? await call("/auth/register", "POST", p, true) : await LocalEngine.register(p);
      saveSession({ token: res.token, user: res.user });
      return res;
    },

    me: async () => {
      if (!useAws) {
        const s = loadSession();
        return s ? { user: s.user } : null;
      }
      return call("/auth/me", "POST", {});
    },

    getState: async () => {
      if (!useAws) return LocalEngine.getState();
      const s = await call("/state", "GET");
      (s.bundles || []).forEach((b) => { b.claim_expires_at = normalizeTs(b.claim_expires_at); });
      (s.requests || []).forEach((r) => { r.changed_at = normalizeTs(r.changed_at); });
      (s.claims || []).forEach((c) => {
        c.created_at = normalizeTs(c.created_at) || Date.now();
        c.delivered_at = c.delivered_at ? normalizeTs(c.delivered_at) : null;
        c.proof_submitted_at = c.proof_submitted_at ? normalizeTs(c.proof_submitted_at) : null;
        c.location_updated_at = c.location_updated_at ? normalizeTs(c.location_updated_at) : null;
      });
      return s;
    },

    getWeather: async () => {
      if (!useAws) return LocalEngine.fetchWeather();
      try { return await call("/weather", "GET"); }
      catch { return LocalEngine.fetchWeather(); }
    },

    claim: (p) => (useAws ? call("/claim", "POST", p) : LocalEngine.claim(p)),
    release: (p) => (useAws ? call("/release", "POST", p) : LocalEngine.release(p)),
    redirect: (p) => (useAws ? call("/redirect", "POST", p) : LocalEngine.redirect(p)),
    confirmDelivery: (p) => (useAws ? call("/claim/confirm", "POST", p) : LocalEngine.deliver({ ...p, confirmed_by: "shelter" })),
    deliver: (p) => (useAws ? call("/deliver", "POST", p) : LocalEngine.deliver({ ...p, confirmed_by: "admin" })),
    rejectProof: (p) => (useAws ? call("/claim/reject-proof", "POST", p) : LocalEngine.rejectProof(p)),

    submitProof: async ({ claim_id, volunteer, file, lat, lng }) => {
      if (!file) throw new Error("Attach a delivery proof photo first.");
      if (!useAws) {
        const photo_url = await compressToThumbnail(file, 500, 0.72);
        return LocalEngine.submitProof({ claim_id, volunteer, photo_url, lat, lng });
      }
      const ctype = file.type || "image/jpeg";
      try {
        const presign = await call("/photo/upload-url", "POST", { claim_id, content_type: ctype });
        const putRes = await fetch(presign.upload_url, { method: "PUT", headers: { "Content-Type": ctype }, body: file });
        if (!putRes.ok) throw new Error(`S3 upload failed (${putRes.status}).`);
        return call("/claim/proof", "POST", { claim_id, photo_key: presign.photo_key, lat, lng, auto_complete: true });
      } catch (e) {
        if (e.code === "S3_NOT_CONFIGURED") {
          const thumb = await compressToThumbnail(file, 380, 0.56);
          return call("/claim/proof", "POST", { claim_id, photo_data: thumb, lat, lng, auto_complete: true });
        }
        throw e;
      }
    },

    updateRequest: (p) => (useAws ? call("/request/update", "POST", p) : LocalEngine.updateRequest(p)),
    addRequest: (p) => (useAws ? call("/request", "POST", p) : LocalEngine.addRequest(p)),
    addBundle: (p) => (useAws ? call("/bundle", "POST", p) : LocalEngine.addBundle(p)),
    addPoint: (p) => (useAws ? call("/point", "POST", p) : LocalEngine.addPoint(p)),
    renamePoint: (p) => (useAws ? call("/point/update", "POST", p) : LocalEngine.renamePoint(p)),
    addVolunteer: (p) => (useAws ? call("/volunteer", "POST", p) : LocalEngine.addVolunteer(p)),
    updateVolunteer: (p) => (useAws ? call("/volunteer/update", "POST", p) : LocalEngine.updateVolunteer(p)),
    deleteVolunteer: (p) => (useAws ? call("/volunteer/delete", "POST", p) : LocalEngine.deleteVolunteer(p)),
    updateVolunteerLocation: (p) => (useAws ? call("/volunteer/location", "POST", p) : LocalEngine.updateVolunteerLocation(p)),

    agentRecommend: async (p, fallbackState) => {
      if (!useAws) return LocalEngine.agentRecommend(p);
      try { return await call("/agent/recommend", "POST", p); }
      catch {
        const w = await LocalEngine.fetchWeather();
        return fallbackState ? LocalEngine.buildAgentReply(fallbackState, p && p.prompt, w) : { advice: "Night Assistant is reconnecting.", weather: w };
      }
    },

    resetLocal: () => LocalEngine.reset()
  };
})();
