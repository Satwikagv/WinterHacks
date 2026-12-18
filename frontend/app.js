(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  let state = null;
  let lastTransientError = false;
  let gpsWatchId = null;
  let activeVolunteer = "Asha";
  let pinnedPointId = null;
  let focusedItemKey = null;
  let activeTab = "dashboard";
  let lastAgentPrompt = "";

  const me = () => activeVolunteer;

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
  }

  function setTab(tabName) {
    activeTab = tabName || "dashboard";
    $("workspaceGrid").setAttribute("data-active-tab", activeTab);
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      const isCurrent = btn.dataset.tab === activeTab;
      btn.classList.toggle("active", isCurrent);
      btn.setAttribute("aria-selected", String(isCurrent));
    });
    if (activeTab === "dashboard" && window.ReliefMap) {
      setTimeout(() => ReliefMap.fitAll(), 60);
    }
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

  async function refreshAgent(prompt = lastAgentPrompt) {
    if (!state) return;
    lastAgentPrompt = prompt || "";
    try {
      const res = await Api.agentRecommend({ prompt: lastAgentPrompt, volunteer: me() }, state);
      Render.renderAgent(res, me(), ctx);
    } catch {
      const fallback = LocalEngine.buildAgentReply(state, lastAgentPrompt, me());
      Render.renderAgent(fallback, me(), ctx);
    }
  }

  const ctx = {
    get pinnedPointId() {
      return pinnedPointId;
    },
    get focusedItemKey() {
      return focusedItemKey;
    },

    onSelectVolunteer: (name) => {
      activeVolunteer = name;
      if (state) {
        Render.all(state, me(), ctx);
        refreshAgent();
      }
    },

    onPinCentre: (pointId) => {
      pinnedPointId = pointId;
      focusedItemKey = null;
      if (state) Render.all(state, me(), ctx);
      const card = document.querySelector(`.centre-card[data-point-id="${pointId}"]`);
      if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    },

    onFocusCentreItem: (pointId, itemType) => {
      pinnedPointId = pointId;
      focusedItemKey = `${pointId}::${itemType}`;
      if (activeTab === "volunteers" || activeTab === "shelters") {
        setTab("dashboard");
      }
      if (state) Render.all(state, me(), ctx);
      const row = document.querySelector(`.bundle-row[data-item-key="${focusedItemKey}"]`);
      if (row) {
        row.scrollIntoView({ behavior: "smooth", block: "center" });
        const input = row.querySelector(".bundle-qty-input");
        if (input) input.focus();
      }
    },

    onLocateVolunteer: (volunteerName) => {
      activeVolunteer = volunteerName;
      if (activeTab !== "dashboard") setTab("dashboard");
      if (state) Render.all(state, me(), ctx);

      const mapEl = $("mapPanel");
      if (mapEl) mapEl.scrollIntoView({ behavior: "smooth", block: "nearest" });

      setTimeout(() => {
        if (window.ReliefMap && !ReliefMap.focusVolunteer(volunteerName)) {
          Render.banner(`${volunteerName} has no active route on the map yet. Assign a pickup or simulate GPS first.`, "info");
        }
      }, 160);
    },

    onClaim: ({ point_id, item_type, qty, request_id, bundle_id }) =>
      runAction(async () => {
        if (!request_id) throw new Error("Choose a destination shelter first.");
        if (!Number.isInteger(qty) || qty <= 0) throw new Error("Enter a valid quantity (1 or more).");
        const req = state.requests.find((r) => r.request_id === request_id);
        await Api.claim({
          bundle_id,
          point_id,
          item_type,
          qty,
          request_id,
          volunteer: me(),
          expected_request_version: req ? req.version : 1
        });
        Render.banner(`Assigned ${qty} ${item_type}s to ${me()}'s Route.`, "ok");
      }),

    onAssignBestRoute: (bestRoute) =>
      runAction(async () => {
        if (!bestRoute || !bestRoute.stops || !bestRoute.stops.length) {
          throw new Error("No optimal route available right now.");
        }
        let assignedCount = 0;
        for (const stop of bestRoute.stops) {
          const freshState = await Api.getState();
          const req = freshState.requests.find((r) => r.request_id === bestRoute.request_id);
          if (!req) break;
          await Api.claim({
            point_id: stop.point_id,
            item_type: bestRoute.item_type,
            qty: stop.qty,
            request_id: bestRoute.request_id,
            volunteer: me(),
            expected_request_version: req.version
          });
          assignedCount++;
        }
        Render.banner(
          `Assigned ${bestRoute.total_qty} ${bestRoute.item_type}s across ${assignedCount} stop(s) to ${me()}'s Route.`,
          "ok"
        );
      }),

    onDeliver: (claim_id, file) =>
      runAction(async () => {
        await Api.deliverWithPhoto({ claim_id, volunteer: me(), file });
        Render.banner(file ? "Delivery & S3 proof photo saved!" : "Delivery recorded!", "ok");
      }),

    onRelease: (claim_id) =>
      runAction(async () => {
        await Api.release({ claim_id, volunteer: me() });
        Render.banner("Stock returned to distribution centre.", "ok");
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
        Render.banner("Delivery redirected to the selected shelter.", "ok");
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
      Render.banner(useAws ? "Switched to live AWS Lambda backend." : "Switched to Local Demo.", "info");
      refresh(false);
    }
  };

  async function refresh(silent = false) {
    try {
      state = await Api.getState();
      if (state.volunteers && state.volunteers.length) {
        const exists = state.volunteers.some((v) => String(v.name || v).toLowerCase() === activeVolunteer.toLowerCase());
        if (!exists) activeVolunteer = state.volunteers[0].name || state.volunteers[0];
      }
      populatePointSelect();
      Render.all(state, me(), ctx);
      refreshAgent();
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

  // Navigation Tabs
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => setTab(btn.dataset.tab));
  });

  // Add Volunteer (immediately visible at top of list)
  $("addVolunteerForm").addEventListener("submit", (event) => {
    event.preventDefault();
    runAction(async () => {
      const name = String($("newVolunteerInput").value || "").trim();
      if (!name) throw new Error("Enter a volunteer name.");
      const res = await Api.addVolunteer({ name });
      activeVolunteer = res.name || name;
      $("newVolunteerInput").value = "";
      $("volunteerList").scrollTop = 0;
      Render.banner(
        res.already_exists ? `Selected ${activeVolunteer}.` : `Added ${activeVolunteer} to the top of the volunteer list.`,
        "ok"
      );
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

  // AWS Architecture Modal
  $("awsArchBtn").addEventListener("click", () => $("awsModal").classList.remove("hidden"));
  $("closeAwsModalBtn").addEventListener("click", () => $("awsModal").classList.add("hidden"));
  $("awsModal").addEventListener("click", (e) => {
    if (e.target === $("awsModal")) $("awsModal").classList.add("hidden");
  });

  // Map & Live GPS Controls
  $("fitMapBtn").addEventListener("click", () => ReliefMap.fitAll());

  $("shareGpsBtn").addEventListener("click", () => {
    if (gpsWatchId !== null) {
      navigator.geolocation.clearWatch(gpsWatchId);
      gpsWatchId = null;
      $("shareGpsBtn").textContent = "Share Live GPS";
      $("gpsStatusText").textContent = "Live GPS sharing paused.";
      return;
    }
    if (!navigator.geolocation) {
      Render.banner("Browser geolocation is unavailable here — use Simulate GPS to preview.", "info");
      return;
    }
    $("shareGpsBtn").textContent = "Stop Live GPS";
    $("gpsStatusText").textContent = "Acquiring GPS coordinates...";
    gpsWatchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        $("gpsStatusText").textContent = `Live GPS (${lat}, ${lng}) for ${me()}`;
        try {
          await Api.updateVolunteerLocation({ volunteer: me(), lat, lng });
          await refresh(true);
          if (window.ReliefMap) {
            ReliefMap.flashVolunteerPopup(me(), 3500);
          }
        } catch (err) {
          $("gpsStatusText").textContent = `GPS sync warning: ${err.message}`;
        }
      },
      (err) => {
        Render.banner(`GPS error: ${err.message}. You can use Simulate GPS instead.`, "err");
        navigator.geolocation.clearWatch(gpsWatchId);
        gpsWatchId = null;
        $("shareGpsBtn").textContent = "Share Live GPS";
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
        throw new Error(`Assign a pickup to ${me()} first so there is an active route to move along.`);
      }
      const b = state.bundles.find((x) => x.bundle_id === mine.bundle_id);
      const r = state.requests.find((x) => x.request_id === mine.request_id);
      const pid = mine.point_id || (b && b.point_id);
      const p = pid && state.points.find((x) => x.point_id === pid);
      const sh = r && state.shelters.find((x) => x.shelter_id === r.shelter_id);
      const fromLL = ReliefMap.getCoord(p, "point_id");
      const toLL = ReliefMap.getCoord(sh, "shelter_id");
      const curLat = typeof mine.volunteer_lat === "number" ? mine.volunteer_lat : fromLL[1];
      const curLng = typeof mine.volunteer_lng === "number" ? mine.volunteer_lng : fromLL[0];
      const nextLat = Number(((curLat + toLL[1]) / 2).toFixed(6));
      const nextLng = Number(((curLng + toLL[0]) / 2).toFixed(6));
      await Api.updateVolunteerLocation({ volunteer: me(), lat: nextLat, lng: nextLng, claim_id: mine.claim_id });
      $("gpsStatusText").textContent = `Simulated GPS ping for ${me()} (${nextLat}, ${nextLng})`;
      await refresh(true);
      if (window.ReliefMap) {
        ReliefMap.flashVolunteerPopup(me(), 3500);
      }
      Render.banner(`Updated live GPS position for ${me()}.`, "ok");
    })
  );

  // AWS AI Dispatch Agent
  document.querySelectorAll(".agent-prompt-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prompt = btn.dataset.prompt || "";
      $("agentPromptInput").value = prompt;
      refreshAgent(prompt);
    });
  });

  $("agentAskForm").addEventListener("submit", (event) => {
    event.preventDefault();
    refreshAgent(String($("agentPromptInput").value || "").trim());
  });

  // Add Stock & Add Request drawers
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
      Render.banner("Stock added to distribution centre.", "ok");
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
      Render.banner("Shelter request saved.", "ok");
    });
  });

  // Simulation tools
  $("simRaviBtn").addEventListener("click", () =>
    runAction(async () => {
      if (!state || !state.requests.length) {
        throw new Error("No open shelter requests available to simulate a pickup.");
      }
      const match = state.bundles.find(
        (b) => b.status === "AVAILABLE" && state.requests.some((r) => r.item_type === b.item_type && r.qty_needed - r.qty_allocated > 0)
      );
      if (!match) {
        throw new Error("No matching stock and open shelter request found.");
      }
      const req = state.requests.find((r) => r.item_type === match.item_type && r.qty_needed - r.qty_allocated > 0);
      const takeQty = Math.min(match.qty, req.qty_needed - req.qty_allocated);
      await Api.claim({
        point_id: match.point_id,
        item_type: match.item_type,
        qty: takeQty,
        request_id: req.request_id,
        volunteer: "Ravi",
        expected_request_version: req.version
      });
      Render.banner(`Simulated Ravi picking up ${takeQty} ${match.item_type}(s).`, "info");
    })
  );

  $("simShelterBtn").addEventListener("click", () =>
    runAction(async () => {
      if (!state || !state.requests.length) {
        throw new Error("No shelter requests exist to edit.");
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
      pinnedPointId = null;
      focusedItemKey = null;
      activeVolunteer = "Asha";
      Render.banner("Local demo reset to initial sample data.", "ok");
    })
  );

  // Proof photo modal & Escape key close
  $("closePhotoModalBtn").addEventListener("click", () => $("photoModal").classList.add("hidden"));
  $("photoModal").addEventListener("click", (e) => {
    if (e.target === $("photoModal")) $("photoModal").classList.add("hidden");
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      $("photoModal").classList.add("hidden");
      $("awsModal").classList.add("hidden");
    }
  });

  // Boot
  syncModeUI();
  Render.showSkeletons();
  if (window.ReliefMap) {
    ReliefMap.init({
      pinnedPointId,
      onCentreClick: ctx.onPinCentre,
      onCentreItemClick: ctx.onFocusCentreItem
    });
  }
  refresh(false);

  const pollMs = ((window.APP_CONFIG && window.APP_CONFIG.POLL_SECONDS) || 8) * 1000;
  setInterval(() => {
    const tag = (document.activeElement && document.activeElement.tagName) || "";
    if (!["INPUT", "SELECT"].includes(tag)) {
      refresh(true);
    }
  }, pollMs);
})();
