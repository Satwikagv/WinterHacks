(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  let state = null;
  let lastTransientError = false;
  let gpsWatchId = null;

  const me = () => ($("volunteerInput").value || "Asha").trim();

  function syncModeUI() {
    const pill = $("modeToggleBtn");
    const txt = $("modeText");
    const resetBtn = $("resetDemoBtn");
    const awsActive = Api.isAws();

    if (awsActive) {
      pill.className = "status-pill aws";
      txt.textContent = "AWS Live";
      resetBtn.disabled = true;
      resetBtn.title = "Reset Local Demo is only available in Local Demo mode";
    } else {
      pill.className = "status-pill local";
      txt.textContent = Api.hasAwsConfig() ? "Local Demo (Switch to AWS)" : "Local Demo";
      resetBtn.disabled = false;
      resetBtn.title = "Reset local demo seed data";
    }

    document.querySelectorAll(".chip-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.volunteer.toLowerCase() === me().toLowerCase());
    });
  }

  function populatePointSelect() {
    const sel = $("addPointSelect");
    const prev = sel.value;
    sel.innerHTML = "";
    (state.points || []).forEach((p) => sel.appendChild(new Option(p.name, p.point_id)));
    if (prev && [...sel.options].some((o) => o.value === prev)) {
      sel.value = prev;
    }

    const shSel = $("addShelterSelect");
    const prevSh = shSel.value;
    shSel.innerHTML = "";
    (state.shelters || []).forEach((sh) => shSel.appendChild(new Option(sh.name, sh.shelter_id)));
    if (prevSh && [...shSel.options].some((o) => o.value === prevSh)) {
      shSel.value = prevSh;
    }
  }

  const ctx = {
    onClaim: (bundle_id, request_id) =>
      runAction(async () => {
        if (!request_id) throw new Error("Choose a shelter request first.");
        const req = state.requests.find((r) => r.request_id === request_id);
        await Api.claim({
          bundle_id,
          request_id,
          volunteer: me(),
          expected_request_version: req ? req.version : 1
        });
        Render.banner("Bundle claimed and added to your route.", "ok");
      }),

    onDeliver: (claim_id, file) =>
      runAction(async () => {
        await Api.deliverWithPhoto({ claim_id, volunteer: me(), file });
        Render.banner(file ? "Delivery & S3 proof photo saved!" : "Delivery recorded. Thank you!", "ok");
      }),

    onRelease: (claim_id) =>
      runAction(async () => {
        await Api.release({ claim_id, volunteer: me() });
        Render.banner("Bundle returned to distribution centre stock.", "ok");
      }),

    onRedirect: (claim_id, new_request_id) =>
      runAction(async () => {
        const req = state.requests.find((r) => r.request_id === new_request_id);
        await Api.redirect({
          claim_id,
          volunteer: me(),
          new_request_id,
          expected_request_version: req ? req.version : 1
        });
        Render.banner("Claim redirected to the new shelter.", "ok");
      }),

    onUpdate: (request_id, rawQty) =>
      runAction(async () => {
        const qty_needed = Number(String(rawQty || "").trim());
        if (!Number.isInteger(qty_needed) || qty_needed < 0) {
          throw new Error("Enter a whole number, 0 or more.");
        }
        await Api.updateRequest({ request_id, qty_needed });
        Render.banner("Shelter demand updated.", "ok");
      }),

    onViewPhoto: (url, metaText) => {
      $("photoModalImg").src = url;
      $("photoModalMeta").textContent = metaText || "";
      $("photoModal").classList.remove("hidden");
    },

    onSwitchMode: (useAws) => {
      Api.setUseAws(useAws);
      syncModeUI();
      Render.banner(useAws ? "Switched to live AWS Lambda backend." : "Switched to Local Demo Preview.", "info");
      refresh(false);
    }
  };

  async function refresh(silent = false) {
    try {
      state = await Api.getState();
      populatePointSelect();
      Render.all(state, me(), ctx);
      $("syncStamp").textContent = `Updated ${new Date().toLocaleTimeString()}`;

      if (lastTransientError) {
        lastTransientError = false;
        Render.banner("", "info");
      }
    } catch (err) {
      lastTransientError = true;
      if (!silent) {
        Render.banner(`Could not reach backend: ${err.message}`, "err");
      } else {
        $("syncStamp").textContent = `Reconnecting... (${err.message})`;
      }
    }
  }

  async function runAction(fn) {
    try {
      await fn();
      await refresh(true);
    } catch (err) {
      Render.banner(err.message || "Action failed.", "err");
      await refresh(true);
    }
  }

  // Volunteer & header controls
  $("volunteerInput").addEventListener("input", () => {
    syncModeUI();
    if (state) Render.all(state, me(), ctx);
  });

  document.querySelectorAll(".chip-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("volunteerInput").value = btn.dataset.volunteer;
      syncModeUI();
      if (state) Render.all(state, me(), ctx);
    });
  });

  $("modeToggleBtn").addEventListener("click", () => {
    if (!Api.hasAwsConfig()) {
      Render.banner("No AWS API_BASE_URL configured in config.js — running in Local Demo mode.", "info");
      return;
    }
    ctx.onSwitchMode(!Api.isAws());
  });

  $("refreshBtn").addEventListener("click", () => refresh(false));

  // Map & Live GPS Controls
  $("fitMapBtn").addEventListener("click", () => ReliefMap.fitAll());

  $("shareGpsBtn").addEventListener("click", () => {
    if (gpsWatchId !== null) {
      navigator.geolocation.clearWatch(gpsWatchId);
      gpsWatchId = null;
      $("shareGpsBtn").textContent = "Share My Live GPS";
      $("gpsStatusText").textContent = "Live GPS sharing paused.";
      return;
    }
    if (!navigator.geolocation) {
      Render.banner("Browser geolocation is unavailable here — use Simulate GPS Ping to demo.", "info");
      return;
    }
    $("shareGpsBtn").textContent = "Stop Live GPS";
    $("gpsStatusText").textContent = "Acquiring GPS coordinates...";
    gpsWatchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        $("gpsStatusText").textContent = `Sharing live GPS (${lat}, ${lng}) for ${me()}`;
        try {
          await Api.updateVolunteerLocation({ volunteer: me(), lat, lng });
          await refresh(true);
        } catch (err) {
          $("gpsStatusText").textContent = `GPS sync warning: ${err.message}`;
        }
      },
      (err) => {
        Render.banner(`GPS error: ${err.message}. You can use Simulate GPS Ping instead.`, "err");
        navigator.geolocation.clearWatch(gpsWatchId);
        gpsWatchId = null;
        $("shareGpsBtn").textContent = "Share My Live GPS";
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    );
  });

  $("simGpsBtn").addEventListener("click", () =>
    runAction(async () => {
      if (!state) throw new Error("Wait for state to load first.");
      const mine = (state.claims || []).find(
        (c) => c.status === "CLAIMED" && String(c.volunteer || "").trim().toLowerCase() === me().toLowerCase()
      );
      if (!mine) {
        throw new Error(`Claim a bundle as ${me()} first so there is an active route to move along.`);
      }
      const b = state.bundles.find((x) => x.bundle_id === mine.bundle_id);
      const r = state.requests.find((x) => x.request_id === mine.request_id);
      const p = b && state.points.find((x) => x.point_id === b.point_id);
      const sh = r && state.shelters.find((x) => x.shelter_id === r.shelter_id);
      const fromLL = ReliefMap.getCoord(p, "point_id");
      const toLL = ReliefMap.getCoord(sh, "shelter_id");
      const curLat = typeof mine.volunteer_lat === "number" ? mine.volunteer_lat : fromLL[1];
      const curLng = typeof mine.volunteer_lng === "number" ? mine.volunteer_lng : fromLL[0];
      const nextLat = Number(((curLat + toLL[1]) / 2).toFixed(6));
      const nextLng = Number(((curLng + toLL[0]) / 2).toFixed(6));
      await Api.updateVolunteerLocation({ volunteer: me(), lat: nextLat, lng: nextLng, claim_id: mine.claim_id });
      $("gpsStatusText").textContent = `Simulated GPS ping for ${me()} (${nextLat}, ${nextLng})`;
      Render.banner(`Updated live GPS position for ${me()} on map.`, "ok");
    })
  );

  // Add Bundle & Add Request drawers
  $("toggleAddBundleBtn").addEventListener("click", () => {
    const drawer = $("addBundleDrawer");
    const isHidden = drawer.classList.toggle("hidden");
    $("toggleAddBundleBtn").setAttribute("aria-expanded", String(!isHidden));
  });

  $("addBundleDrawer").addEventListener("submit", (event) => {
    event.preventDefault();
    runAction(async () => {
      const point_id = $("addPointSelect").value;
      const item_type = $("addTypeSelect").value;
      const qty = Number(String($("addQtyInput").value || "").trim());
      if (!point_id || !Number.isInteger(qty) || qty <= 0) {
        throw new Error("Pick a centre and enter a whole number above 0.");
      }
      await Api.addBundle({ point_id, item_type, qty });
      $("addQtyInput").value = "";
      Render.banner("New bundle added to distribution centre stock.", "ok");
    });
  });

  $("toggleAddReqBtn").addEventListener("click", () => {
    const drawer = $("addReqDrawer");
    const isHidden = drawer.classList.toggle("hidden");
    $("toggleAddReqBtn").setAttribute("aria-expanded", String(!isHidden));
  });

  $("addReqDrawer").addEventListener("submit", (event) => {
    event.preventDefault();
    runAction(async () => {
      const shelter_id = $("addShelterSelect").value;
      const item_type = $("addReqTypeSelect").value;
      const qty_needed = Number(String($("addReqQtyInput").value || "").trim());
      if (!shelter_id || !Number.isInteger(qty_needed) || qty_needed <= 0) {
        throw new Error("Pick a shelter and enter a whole number above 0.");
      }
      await Api.addRequest({ shelter_id, item_type, qty_needed });
      $("addReqQtyInput").value = "";
      Render.banner("New shelter request created.", "ok");
    });
  });

  // Simulation tools
  $("simRaviBtn").addEventListener("click", () =>
    runAction(async () => {
      if (!state || !state.requests.length) {
        throw new Error("No open shelter requests available to simulate a claim.");
      }
      const match = state.bundles.find(
        (b) => b.status === "AVAILABLE" && state.requests.some((r) => r.item_type === b.item_type && r.qty_needed - r.qty_allocated >= b.qty)
      );
      if (!match) {
        throw new Error("No matching available bundle and open shelter request found.");
      }
      const req = state.requests.find((r) => r.item_type === match.item_type && r.qty_needed - r.qty_allocated >= match.qty);
      await Api.claim({
        bundle_id: match.bundle_id,
        request_id: req.request_id,
        volunteer: "Ravi",
        expected_request_version: req.version
      });
      Render.banner(`Simulated Ravi claiming ${match.qty} ${match.item_type}(s).`, "info");
    })
  );

  $("simShelterBtn").addEventListener("click", () =>
    runAction(async () => {
      if (!state || !state.requests.length) {
        throw new Error("No shelter requests exist to edit. Switch to Local Demo Preview to test conflict simulation.");
      }
      const req = state.requests[0];
      const nextNeed = Math.max(0, req.qty_needed > 10 ? req.qty_needed - 10 : req.qty_needed + 10);
      await Api.updateRequest({ request_id: req.request_id, qty_needed: nextNeed });
      Render.banner(`Simulated shelter edit: updated need to ${nextNeed} (version ${req.version + 1}).`, "info");
    })
  );

  $("resetDemoBtn").addEventListener("click", () =>
    runAction(async () => {
      if (Api.isAws()) {
        throw new Error("Reset Local Demo is disabled while connected to AWS.");
      }
      await Api.resetLocal();
      Render.banner("Local demo reset to initial sample data.", "ok");
    })
  );

  // Proof photo modal
  $("closePhotoModalBtn").addEventListener("click", () => $("photoModal").classList.add("hidden"));
  $("photoModal").addEventListener("click", (e) => {
    if (e.target === $("photoModal")) $("photoModal").classList.add("hidden");
  });

  // Boot
  syncModeUI();
  Render.showSkeletons();
  if (window.ReliefMap) ReliefMap.init();
  refresh(false);

  const pollMs = ((window.APP_CONFIG && window.APP_CONFIG.POLL_SECONDS) || 8) * 1000;
  setInterval(() => {
    const tag = (document.activeElement && document.activeElement.tagName) || "";
    if (!["INPUT", "SELECT"].includes(tag)) {
      refresh(true);
    }
  }, pollMs);
})();
