window.Render = (() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const ITEM_TYPES = ["blanket", "jacket", "soup", "food"];
  const ITEM_LABELS = { blanket: "Blankets", jacket: "Jackets", soup: "Hot Soup", food: "Food Packs" };
  const label = (t) => ITEM_LABELS[t] || String(t || "item");
  const open = (r) => Number(r.qty_needed || 0) - Number(r.qty_allocated || 0);
  const shelterName = (s, id) => (s.shelters.find((x) => x.shelter_id === id) || {}).name || id;
  const pointName = (s, id) => (s.points.find((x) => x.point_id === id) || {}).name || id;
  const samePerson = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

  const selectedPhotos = new Map();
  const savedQty = new Map();
  const savedSh = new Map();
  const savedVol = new Map();
  const savedNeeds = new Map();
  const confirmRemoveMap = new Set();
  const editingVols = new Set();
  const editingPoints = new Set();

  function makeDemoProofFile(claim, shName) {
    return new Promise((resolve) => {
      const c = document.createElement("canvas");
      c.width = 480;
      c.height = 300;
      const g = c.getContext("2d");
      const grad = g.createLinearGradient(0, 0, 480, 300);
      grad.addColorStop(0, "#1D4B73");
      grad.addColorStop(1, "#0F766E");
      g.fillStyle = grad;
      g.fillRect(0, 0, 480, 300);
      g.fillStyle = "rgba(255,255,255,0.14)";
      g.fillRect(24, 24, 432, 252);
      g.fillStyle = "#FFFFFF";
      g.font = "700 22px Inter, Arial, sans-serif";
      g.fillText("Blanket Run · Delivery Proof", 44, 78);
      g.font = "600 18px Inter, Arial, sans-serif";
      g.fillText(`${claim.qty} ${label(claim.item_type)}`, 44, 126);
      g.font = "500 16px Inter, Arial, sans-serif";
      g.fillStyle = "#E2F1FA";
      g.fillText(`Shelter: ${String(shName || "Shelter").slice(0, 36)}`, 44, 162);
      g.fillText(`Volunteer: ${claim.volunteer || "Volunteer"}`, 44, 194);
      g.fillText(`Verified demo drop-off · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`, 44, 232);
      c.toBlob((blob) => {
        resolve(new File([blob], "demo-proof.jpg", { type: "image/jpeg" }));
      }, "image/jpeg", 0.85);
    });
  }

  function setPhoto(claimId, file, lat, lng, distKm) {
    const prev = selectedPhotos.get(claimId);
    if (prev && prev.previewUrl) URL.revokeObjectURL(prev.previewUrl);
    if (file) selectedPhotos.set(claimId, { file, previewUrl: URL.createObjectURL(file), lat, lng, distKm });
    else selectedPhotos.delete(claimId);
  }

  function prunePhotos(claims) {
    const active = new Set((claims || []).filter((c) => ["CLAIMED", "PROOF_SUBMITTED"].includes(c.status)).map((c) => c.claim_id));
    selectedPhotos.forEach((v, k) => {
      if (!active.has(k)) { if (v.previewUrl) URL.revokeObjectURL(v.previewUrl); selectedPhotos.delete(k); }
    });
  }

  function toast(msg, kind = "info") {
    const stack = $("toastStack");
    if (!stack || !msg) return;
    const node = el("div", `toast ${kind}`, msg);
    stack.appendChild(node);
    setTimeout(() => {
      node.style.opacity = "0";
      node.style.transform = "translateY(-6px)";
      node.style.transition = "all 0.2s ease";
      setTimeout(() => node.remove(), 220);
    }, 3200);
  }

  function renderAdminBadges(s) {
    const stockTotal = (s.bundles || []).filter((b) => b.status === "AVAILABLE").reduce((sum, b) => sum + Number(b.qty || 0), 0);
    const openTotal = (s.requests || []).reduce((sum, r) => sum + Math.max(0, open(r)), 0);
    $("tabBadgeVols").textContent = String((s.volunteers || []).length);
    $("tabBadgeStock").textContent = String(stockTotal);
    if ($("overviewNeedsCount")) $("overviewNeedsCount").textContent = `${openTotal} open`;

    const pending = (s.claims || []).filter((c) => c.status === "PROOF_SUBMITTED");
    const strip = $("proofAlertStrip");
    const bell = $("notifBtn");
    if (pending.length) {
      bell.classList.remove("hidden");
      $("notifCount").textContent = String(pending.length);
      strip.classList.remove("hidden");
      strip.innerHTML = "";
      strip.appendChild(el("span", "", `${pending.length} legacy delivery proof(s) waiting for review.`));
      const btn = el("button", "btn btn-primary btn-sm", "Review");
      btn.type = "button";
      btn.onclick = () => window.__brCtx && window.__brCtx.onOpenProofReview(pending[0]);
      strip.appendChild(btn);
    } else {
      bell.classList.add("hidden");
      strip.classList.add("hidden");
    }
  }

  function renderActivityFilter(s, ctx) {
    const sel = $("activityFilterSelect");
    const cur = ctx.activityFilter || "__all__";
    sel.innerHTML = "";
    sel.appendChild(new Option("All Activity", "__all__"));
    (s.volunteers || []).forEach((v) => {
      const cnt = (s.claims || []).filter((c) => samePerson(c.volunteer, v.name) && ["CLAIMED", "PROOF_SUBMITTED"].includes(c.status)).length;
      sel.appendChild(new Option(cnt ? `${v.name} (${cnt} active)` : v.name, v.name));
    });
    if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
    else sel.value = "__all__";
    $("filterLocateBtn").classList.toggle("hidden", sel.value === "__all__");
  }

  function renderOverviewSide(s, ctx) {
    renderActivityFilter(s, ctx);
    const filter = ctx.activityFilter || "__all__";
    const actList = $("activityList");
    const routeList = $("routeList");

    if (filter === "__all__") {
      $("sidePanelHeading").textContent = "Recent Activity";
      actList.classList.remove("hidden");
      routeList.classList.add("hidden");
      actList.innerHTML = "";

      const recent = [...(s.claims || [])]
        .sort((a, b) => (b.delivered_at || b.proof_submitted_at || b.created_at || 0) - (a.delivered_at || a.proof_submitted_at || a.created_at || 0))
        .slice(0, 12);
      $("sideCountBadge").textContent = String(recent.length);

      if (!recent.length) {
        actList.appendChild(el("li", "empty-box", "No dispatches or deliveries yet."));
        return;
      }

      recent.forEach((c) => {
        const r = s.requests.find((x) => x.request_id === c.request_id);
        const target = r ? shelterName(s, r.shelter_id) : "shelter";
        const verb = { DELIVERED: "delivered", RELEASED: "returned", EXPIRED: "timed out" }[c.status] || "assigned";
        const li = el("li", "activity-item");

        const top = el("div", "activity-top");
        top.appendChild(el("span", "", `${c.volunteer} ${verb} ${c.qty} ${label(c.item_type).toLowerCase()} → ${target}`));
        if (c.status === "DELIVERED") {
          if (c.confirmed_by === "shelter") {
            top.appendChild(el("span", "tag tag-av", "Shelter"));
          } else {
            const pTag = el("button", "tag tag-av tag-btn", "Photo");
            pTag.type = "button";
            pTag.title = c.photo_url ? "Open proof photo" : "No image stored for older entry";
            pTag.onclick = () => {
              if (c.photo_url) ctx.onOpenProofReview(c);
              else toast("No image stored for this earlier delivery.", "info");
            };
            top.appendChild(pTag);
          }
        } else if (c.status === "CLAIMED") {
          top.appendChild(el("span", "tag tag-cl", "En Route"));
        } else if (c.status === "EXPIRED") {
          top.appendChild(el("span", "tag tag-muted", "Expired"));
        } else {
          top.appendChild(el("span", "tag tag-muted", c.status));
        }

        const metaRow = el("div", "activity-meta-row");
        const ts = c.delivered_at || c.proof_submitted_at || c.created_at;
        metaRow.appendChild(el("span", "activity-meta", ts ? new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"));
        if (c.photo_url) {
          const btn = el("button", "btn btn-secondary btn-xs", "View Proof");
          btn.type = "button";
          btn.onclick = () => ctx.onOpenProofReview(c);
          metaRow.appendChild(btn);
        }
        li.append(top, metaRow);
        actList.appendChild(li);
      });
      return;
    }

    // Specific volunteer dispatches view
    $("sidePanelHeading").textContent = `${filter}'s Dispatches`;
    actList.classList.add("hidden");
    routeList.classList.remove("hidden");
    routeList.innerHTML = "";

    const mine = (s.claims || []).filter((c) => samePerson(c.volunteer, filter) && ["CLAIMED", "PROOF_SUBMITTED"].includes(c.status));
    $("sideCountBadge").textContent = String(mine.length);

    if (!mine.length) {
      routeList.appendChild(el("div", "empty-box", `No active runs for ${filter}.`));
      return;
    }

    mine.forEach((c) => {
      const r = s.requests.find((x) => x.request_id === c.request_id);
      if (!r) return;
      const p = s.points.find((x) => x.point_id === c.point_id);
      const sh = s.shelters.find((x) => x.shelter_id === r.shelter_id);

      const card = el("article", "route-card");
      const top = el("div", "card-top");
      top.appendChild(el("h3", "", `${c.qty} ${label(c.item_type)}`));
      top.appendChild(el("span", c.status === "PROOF_SUBMITTED" ? "tag tag-proof" : "tag tag-cl", c.status === "PROOF_SUBMITTED" ? "Proof Sent" : "In Transit"));

      const stops = el("div", "route-stops");
      stops.append(el("div", "", `From: ${pointName(s, c.point_id)}`), el("div", "", `To: ${shelterName(s, r.shelter_id)}`));
      if (p && sh && window.ReliefMap) {
        const fromLL = typeof c.volunteer_lng === "number" ? [c.volunteer_lng, c.volunteer_lat] : ReliefMap.getCoord(p, "point_id");
        const toLL = ReliefMap.getCoord(sh, "shelter_id");
        const km = ReliefMap.distanceKm(fromLL[1], fromLL[0], toLL[1], toLL[0]);
        stops.appendChild(el("div", "nums", `~${km} km · ~${ReliefMap.etaMins(km)} min`));
      }
      card.append(top, stops);

      if (open(r) < 0) card.appendChild(el("div", "warn-callout", "Shelter lowered this need — redirect or return stock."));

      if (c.status === "PROOF_SUBMITTED") {
        const rev = el("button", "btn btn-success btn-sm", "Review Proof");
        rev.type = "button";
        rev.onclick = () => ctx.onOpenProofReview(c);
        card.appendChild(rev);
      }

      const alt = s.requests.filter((x) => x.request_id !== r.request_id && x.item_type === r.item_type && open(x) >= c.qty);
      if (alt.length) {
        const rd = el("div", "redirect-row");
        const sel = el("select");
        alt.forEach((a) => sel.appendChild(new Option(`${shelterName(s, a.shelter_id)} (${open(a)})`, a.request_id)));
        const go = el("button", "btn btn-secondary btn-sm", "Redirect");
        go.type = "button";
        go.onclick = () => ctx.onRedirect(c.claim_id, sel.value);
        rd.append(sel, go);
        card.appendChild(rd);
      }

      const acts = el("div", "route-actions");
      const ret = el("button", "btn btn-warn btn-sm", "Return to Stock");
      ret.type = "button";
      ret.onclick = () => ctx.onRelease(c.claim_id);
      acts.appendChild(ret);
      card.appendChild(acts);

      routeList.appendChild(card);
    });
  }

  function renderVolunteersTable(s, ctx) {
    const tbody = $("volunteerTableBody");
    tbody.innerHTML = "";
    const query = String(ctx.volSearch || "").trim().toLowerCase();
    const vols = (s.volunteers || []).filter((v) => !query || String((v && v.name) || "").toLowerCase().includes(query) || String((v && v.email) || "").toLowerCase().includes(query));

    if (!vols.length) {
      const tr = el("tr");
      const td = el("td", "empty-box", "No matching volunteers.");
      td.colSpan = 5;
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    vols.forEach((v) => {
      const activeRuns = (s.claims || []).filter((c) => samePerson(c.volunteer, v.name) && ["CLAIMED", "PROOF_SUBMITTED"].includes(c.status));
      const hasGps = (typeof v.lat === "number" && typeof v.lng === "number") || activeRuns.some((c) => typeof c.volunteer_lat === "number");
      const key = v.volunteer_id || v.name;
      const tr = el("tr");

      // Col 1: Name + email (or inline rename)
      const tdName = el("td");
      if (editingVols.has(key)) {
        const wrap = el("div", "inline-edit-wrap");
        const inp = el("input");
        inp.value = v.name;
        const saveBtn = el("button", "btn btn-primary btn-xs", "Save");
        saveBtn.type = "button";
        saveBtn.onclick = () => {
          const nxt = inp.value.trim();
          editingVols.delete(key);
          if (nxt && nxt !== v.name) ctx.onRenameVolunteer(v, nxt);
          else Render.all(s, ctx.currentUser, ctx);
        };
        const cancelBtn = el("button", "btn btn-ghost btn-xs", "Cancel");
        cancelBtn.type = "button";
        cancelBtn.onclick = () => { editingVols.delete(key); Render.all(s, ctx.currentUser, ctx); };
        wrap.append(inp, saveBtn, cancelBtn);
        tdName.appendChild(wrap);
      } else {
        const cell = el("div", "vol-cell");
        cell.appendChild(el("span", "vol-avatar", v.name.slice(0, 1).toUpperCase()));
        const info = el("div");
        info.appendChild(el("div", "vol-cell-name", v.name));
        if (v.email) info.appendChild(el("div", "vol-cell-email", v.email));
        cell.appendChild(info);
        tdName.appendChild(cell);
      }

      // Col 2: Status
      const tdStatus = el("td");
      if (activeRuns.length) {
        const tg = el("span", "tag tag-cl");
        tg.append(el("span", "pulse-dot"), document.createTextNode("En Route"));
        tdStatus.appendChild(tg);
      } else {
        tdStatus.appendChild(el("span", "tag tag-av", "Available"));
      }

      // Col 3: GPS
      const tdGps = el("td");
      tdGps.appendChild(el("span", hasGps ? "tag tag-cl" : "tag tag-muted", hasGps ? "Live GPS" : "No GPS"));

      // Col 4: Active Runs count
      const tdRuns = el("td", "nums", activeRuns.length ? `${activeRuns.length} run${activeRuns.length > 1 ? "s" : ""}` : "—");

      // Col 5: Actions
      const tdAct = el("td", "text-right");
      const acts = el("div", "row-actions");

      const assignBtn = el("button", "btn btn-primary btn-xs", "Assign Run");
      assignBtn.type = "button";
      assignBtn.onclick = () => ctx.onOpenAssignModal(v.name);
      acts.appendChild(assignBtn);

      if (hasGps) {
        const locBtn = el("button", "btn btn-secondary btn-xs", "Locate");
        locBtn.type = "button";
        locBtn.onclick = () => ctx.onLocateVolunteer(v.name);
        acts.appendChild(locBtn);
      }

      const editBtn = el("button", "btn btn-ghost btn-xs", "Edit");
      editBtn.type = "button";
      editBtn.onclick = () => { editingVols.add(key); Render.all(s, ctx.currentUser, ctx); };
      acts.appendChild(editBtn);

      const rmKey = key;
      const isArmed = confirmRemoveMap.has(rmKey);
      const rmBtn = el("button", isArmed ? "btn btn-danger btn-xs" : "btn btn-ghost btn-xs", isArmed ? "Confirm?" : "Remove");
      rmBtn.type = "button";
      rmBtn.onclick = () => {
        if (!confirmRemoveMap.has(rmKey)) {
          confirmRemoveMap.add(rmKey);
          Render.all(s, ctx.currentUser, ctx);
          setTimeout(() => {
            if (confirmRemoveMap.delete(rmKey) && ctx.currentUser) Render.all(s, ctx.currentUser, ctx);
          }, 3500);
          return;
        }
        confirmRemoveMap.delete(rmKey);
        ctx.onDeleteVolunteer(v);
      };
      acts.appendChild(rmBtn);
      tdAct.appendChild(acts);

      tr.append(tdName, tdStatus, tdGps, tdRuns, tdAct);
      tbody.appendChild(tr);
    });
  }

  function renderCentresGrid(s, ctx) {
    const root = $("pointsList");
    root.innerHTML = "";

    (s.points || []).forEach((p) => {
      const card = el("article", `centre-card${ctx.pinnedPointId === p.point_id ? " pinned" : ""}`);
      const bs = (s.bundles || []).filter((b) => b.point_id === p.point_id);

      const top = el("div", "card-top");
      const left = el("div", "centre-head-left");
      if (editingPoints.has(p.point_id)) {
        const wrap = el("div", "inline-edit-wrap");
        const inp = el("input");
        inp.value = p.name;
        const sv = el("button", "btn btn-primary btn-xs", "Save");
        sv.type = "button";
        sv.onclick = () => {
          const val = inp.value.trim();
          editingPoints.delete(p.point_id);
          if (val && val !== p.name) ctx.onRenamePoint(p.point_id, val);
          else Render.all(s, ctx.currentUser, ctx);
        };
        const cn = el("button", "btn btn-ghost btn-xs", "Cancel");
        cn.type = "button";
        cn.onclick = () => { editingPoints.delete(p.point_id); Render.all(s, ctx.currentUser, ctx); };
        wrap.append(inp, sv, cn);
        left.appendChild(wrap);
      } else {
        left.appendChild(el("h3", "", p.name));
        const ed = el("button", "btn btn-ghost btn-xs", "Edit");
        ed.type = "button";
        ed.onclick = () => { editingPoints.add(p.point_id); Render.all(s, ctx.currentUser, ctx); };
        left.appendChild(ed);
      }
      top.appendChild(left);

      const consolidated = ITEM_TYPES.map((t) => ({
        item_type: t,
        qty: bs.filter((b) => b.item_type === t && b.status === "AVAILABLE").reduce((sum, b) => sum + Number(b.qty || 0), 0)
      })).filter((x) => x.qty > 0);
      const enRoute = bs.filter((b) => b.status === "CLAIMED").reduce((sum, b) => sum + Number(b.qty || 0), 0);

      const chips = el("div", "summary-chips");
      const tot = consolidated.reduce((sum, x) => sum + x.qty, 0);
      chips.appendChild(el("span", tot > 0 ? "stat-chip av" : "stat-chip", `${tot} in stock`));
      if (enRoute > 0) chips.appendChild(el("span", "stat-chip cl", `${enRoute} en route`));
      top.appendChild(chips);
      card.appendChild(top);

      if (!consolidated.length) {
        card.appendChild(el("div", "empty-box", "No stock currently available."));
      } else {
        const list = el("div", "bundle-list");
        consolidated.forEach(({ item_type, qty }) => {
          const rKey = `${p.point_id}::${item_type}`;
          const row = el("div", `bundle-row${ctx.focusedItemKey === rKey ? " focused-item" : ""}`);
          const rTop = el("div", "bundle-row-top bundle-row-compact");
          const item = el("div", "bundle-item");
          item.append(el("span", `item-dot ${item_type}`), document.createTextNode(`${qty} ${label(item_type)}`));
          const claimedForType = bs
            .filter((b) => b.item_type === item_type && b.status === "CLAIMED")
            .reduce((sum, b) => sum + Number(b.qty || 0), 0);
          const meta = el("div", "bundle-meta-tags");
          meta.appendChild(el("span", "tag tag-av", "In stock"));
          if (claimedForType > 0) meta.appendChild(el("span", "tag tag-cl", `${claimedForType} en route`));
          rTop.append(item, meta);
          row.appendChild(rTop);
          list.appendChild(row);
        });
        card.appendChild(list);
      }
      root.appendChild(card);
    });
  }

  function renderAdminShelters(s) {
    const root = $("requestsList");
    root.innerHTML = "";
    (s.shelters || []).forEach((sh) => {
      const card = el("article", "shelter-card");
      const reqs = (s.requests || []).filter((r) => r.shelter_id === sh.shelter_id);
      const totalOpen = reqs.reduce((sum, r) => sum + Math.max(0, open(r)), 0);

      const top = el("div", "card-top");
      top.appendChild(el("h3", "", sh.name));
      top.appendChild(el("span", totalOpen > 0 ? "stat-chip open" : "stat-chip av", totalOpen > 0 ? `${totalOpen} open` : "Covered"));
      card.appendChild(top);

      if (!reqs.length) card.appendChild(el("div", "empty-box", "No open needs."));
      reqs.forEach((r) => {
        const eff = Math.max(Number(r.qty_needed || 0), Number(r.qty_delivered || 0));
        const cap = Math.max(eff, Number(r.qty_allocated || 0), 1);
        const onRoad = Math.max(0, Number(r.qty_allocated || 0) - Number(r.qty_delivered || 0));
        const rem = Math.max(0, open(r));

        const row = el("div", "req-row");
        const head = el("div", "req-header");
        head.appendChild(el("span", "", `${label(r.item_type)}: ${eff} needed`));
        if (r.changed_at && Date.now() - r.changed_at < 600000) head.appendChild(el("span", "tag tag-ch", "Updated"));

        const bar = el("div", "progress-bar");
        const dSeg = el("div", "progress-seg done"); dSeg.style.width = `${Math.min(100, (r.qty_delivered / cap) * 100)}%`;
        const rSeg = el("div", "progress-seg road"); rSeg.style.width = `${Math.min(100, (onRoad / cap) * 100)}%`;
        bar.append(dSeg, rSeg);

        const foot = el("div", "req-footer");
        foot.appendChild(el("span", "nums", `${r.qty_delivered} delivered · ${onRoad} on road · ${rem} open`));
        row.append(head, bar, foot);

        if (open(r) < 0 && onRoad > 0) {
          row.appendChild(el("div", "warn-callout", `Need dropped by ${-open(r)} — redirect or return stock.`));
        }
        card.appendChild(row);
      });
      root.appendChild(card);
    });
  }

  function renderVolunteerView(s, user, ctx) {
    prunePhotos(s.claims);
    const root = $("volPickupsList");
    root.innerHTML = "";
    const me = user.name;
    $("volGreeting").textContent = `Signed in as ${me}`;
    const mine = (s.claims || []).filter((c) => samePerson(c.volunteer, me) && ["CLAIMED", "PROOF_SUBMITTED"].includes(c.status));
    $("volPickupBadge").textContent = String(mine.length);

    if (!mine.length) {
      root.appendChild(el("div", "empty-box", "No pickups assigned yet. Your coordinator will assign a run here."));
      return;
    }

    mine.forEach((c) => {
      const r = s.requests.find((x) => x.request_id === c.request_id);
      if (!r) return;
      const p = s.points.find((x) => x.point_id === c.point_id);
      const sh = s.shelters.find((x) => x.shelter_id === r.shelter_id);
      const shLL = window.ReliefMap ? ReliefMap.getCoord(sh, "shelter_id") : [77.5762, 12.9784];
      const fromLL = typeof c.volunteer_lng === "number" ? [c.volunteer_lng, c.volunteer_lat] : (window.ReliefMap ? ReliefMap.getCoord(p, "point_id") : shLL);
      const km = window.ReliefMap ? ReliefMap.distanceKm(fromLL[1], fromLL[0], shLL[1], shLL[0]) : 1.5;

      const card = el("article", "route-card");
      const top = el("div", "card-top");
      top.appendChild(el("h3", "", `${c.qty} ${label(c.item_type)}`));
      const eta = window.ReliefMap ? ReliefMap.etaMins(km) : Math.max(4, Math.round(km * 4 + 3));
      top.appendChild(el("span", "tag tag-cl", `In Transit · ~${eta} min`));

      const stops = el("div", "route-stops");
      stops.append(el("div", "", `Pick up: ${pointName(s, c.point_id)}`), el("div", "", `Deliver to: ${shelterName(s, r.shelter_id)}`), el("div", "nums", `~${km} km away`));
      card.append(top, stops);

      if (open(r) < 0) card.appendChild(el("div", "warn-callout", "Shelter lowered this need — redirect or return to stock."));

      // Styled Photo Dropzone with GPS proximity check
      const photoBox = el("div", "photo-box");
      const fileInp = el("input", "photo-file-input");
      fileInp.type = "file";
      fileInp.accept = "image/*";
      fileInp.id = `file_${c.claim_id}`;
      fileInp.setAttribute("capture", "environment");

      const dropLbl = el("label", "photo-drop-btn");
      dropLbl.htmlFor = fileInp.id;
      dropLbl.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg><span>Take or Upload Proof Photo</span>`;

      const demoProofBtn = el("button", "btn btn-secondary btn-xs", "Demo Proof + GPS");
      demoProofBtn.type = "button";

      const photoPickRow = el("div", "photo-pick-row");
      photoPickRow.append(dropLbl, demoProofBtn);

      const prevImg = el("img", "photo-preview hidden");
      prevImg.alt = "Proof photo preview";
      const geoBadge = el("span", "geo-badge hidden");

      const submitBtn = el("button", "btn btn-teal btn-sm", "Complete with Photo Proof");
      submitBtn.type = "button";
      submitBtn.disabled = true;

      const applyGeoBadge = (distKm) => {
        if (typeof distKm !== "number") {
          geoBadge.className = "geo-badge muted";
          geoBadge.textContent = "Location unavailable";
        } else if (distKm <= 0.8) {
          geoBadge.className = "geo-badge verified";
          geoBadge.textContent = `${distKm} km from shelter · Location verified`;
        } else {
          geoBadge.className = "geo-badge far";
          geoBadge.textContent = `${distKm} km from shelter`;
        }
      };

      const curSel = selectedPhotos.get(c.claim_id);
      if (curSel) {
        prevImg.src = curSel.previewUrl; prevImg.classList.remove("hidden");
        applyGeoBadge(curSel.distKm);
        submitBtn.disabled = false;
      }

      fileInp.addEventListener("change", async () => {
        const file = fileInp.files && fileInp.files[0];
        if (!file) return;
        let lat = null, lng = null, gpsOk = false;
        if (navigator.geolocation) {
          try {
            const pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { timeout: 4000 }));
            lat = Number(pos.coords.latitude.toFixed(6));
            lng = Number(pos.coords.longitude.toFixed(6));
            gpsOk = true;
          } catch {}
        }
        const dist = gpsOk && window.ReliefMap ? ReliefMap.distanceKm(lat, lng, shLL[1], shLL[0]) : null;
        setPhoto(c.claim_id, file, lat, lng, dist);
        const sObj = selectedPhotos.get(c.claim_id);
        prevImg.src = sObj.previewUrl; prevImg.classList.remove("hidden");
        applyGeoBadge(dist);
        submitBtn.disabled = false;
      });

      demoProofBtn.onclick = async () => {
        const file = await makeDemoProofFile(c, sh ? sh.name : shelterName(s, r.shelter_id));
        const dLat = Number((shLL[1] + 0.0004).toFixed(6));
        const dLng = Number((shLL[0] + 0.0003).toFixed(6));
        const dist = window.ReliefMap ? ReliefMap.distanceKm(dLat, dLng, shLL[1], shLL[0]) : 0.05;
        setPhoto(c.claim_id, file, dLat, dLng, dist);
        const sObj = selectedPhotos.get(c.claim_id);
        prevImg.src = sObj.previewUrl; prevImg.classList.remove("hidden");
        applyGeoBadge(dist);
        submitBtn.disabled = false;
      };

      submitBtn.onclick = () => {
        const sel = selectedPhotos.get(c.claim_id);
        if (sel) ctx.onSubmitProof(c.claim_id, sel.file, sel.lat, sel.lng);
      };

      const hint = el("p", "dual-hint", 'Or ask the shelter to click "Confirm Received" on their screen.');
      photoBox.append(fileInp, photoPickRow, prevImg, geoBadge, submitBtn, hint);
      card.appendChild(photoBox);

      const acts = el("div", "route-actions");
      const retBtn = el("button", "btn btn-warn btn-sm", "Return to Stock");
      retBtn.type = "button";
      retBtn.onclick = () => ctx.onRelease(c.claim_id);
      acts.appendChild(retBtn);

      const alt = s.requests.filter((x) => x.request_id !== r.request_id && x.item_type === r.item_type && open(x) >= c.qty);
      if (alt.length) {
        const sel = el("select");
        alt.forEach((a) => sel.appendChild(new Option(`${shelterName(s, a.shelter_id)} (${open(a)})`, a.request_id)));
        const go = el("button", "btn btn-secondary btn-sm", "Redirect");
        go.type = "button";
        go.onclick = () => ctx.onRedirect(c.claim_id, sel.value);
        const rd = el("div", "redirect-row");
        rd.append(sel, go);
        card.append(acts, rd);
      } else {
        card.appendChild(acts);
      }
      root.appendChild(card);
    });
  }

  function renderShelterView(s, user, ctx) {
    const sh = s.shelters.find((x) => x.shelter_id === user.shelter_id);
    if (!sh) {
      $("shelterTopText").textContent = user.name || user.shelter_id || "Shelter";
      $("shelterNeedsList").innerHTML = "";
      $("shelterNeedsList").appendChild(el("div", "empty-box", "Shelter record not synced yet — click Refresh or redeploy backend."));
      return;
    }
    $("shelterTopText").textContent = sh.name;

    const shReqs = s.requests.filter((r) => r.shelter_id === sh.shelter_id);
    const reqIds = new Set(shReqs.map((r) => r.request_id));
    const incoming = s.claims.filter((c) => reqIds.has(c.request_id) && ["CLAIMED", "PROOF_SUBMITTED"].includes(c.status));

    // Needs List
    const nRoot = $("shelterNeedsList");
    nRoot.innerHTML = "";
    if (!shReqs.length) nRoot.appendChild(el("div", "empty-box", "No active supply requests."));
    shReqs.forEach((r) => {
      const eff = Math.max(Number(r.qty_needed || 0), Number(r.qty_delivered || 0));
      const cap = Math.max(eff, Number(r.qty_allocated || 0), 1);
      const onRoad = Math.max(0, Number(r.qty_allocated || 0) - Number(r.qty_delivered || 0));
      const rem = Math.max(0, open(r));

      const card = el("article", "shelter-card");
      const head = el("div", "req-header");
      head.appendChild(el("span", "", `${label(r.item_type)}: ${eff} needed`));
      const bar = el("div", "progress-bar");
      const dSeg = el("div", "progress-seg done"); dSeg.style.width = `${Math.min(100, (r.qty_delivered / cap) * 100)}%`;
      const rSeg = el("div", "progress-seg road"); rSeg.style.width = `${Math.min(100, (onRoad / cap) * 100)}%`;
      bar.append(dSeg, rSeg);

      const foot = el("div", "req-footer");
      foot.appendChild(el("span", "nums", `${r.qty_delivered} delivered · ${onRoad} on road · ${rem} open`));

      const edit = el("div", "edit-need");
      const inp = el("input");
      inp.type = "number"; inp.min = String(r.qty_delivered || 0); inp.placeholder = String(eff);
      inp.value = savedNeeds.get(r.request_id) || "";
      inp.addEventListener("input", () => savedNeeds.set(r.request_id, inp.value));

      const upd = el("button", "btn btn-secondary btn-sm", "Update");
      upd.type = "button";
      upd.onclick = () => { const v = inp.value; savedNeeds.delete(r.request_id); ctx.onUpdateNeed(r.request_id, v); };
      const drp = el("button", "btn btn-warn btn-sm", "Drop Need");
      drp.type = "button";
      drp.onclick = () => ctx.onUpdateNeed(r.request_id, r.qty_delivered || 0);
      edit.append(inp, upd, drp);
      foot.appendChild(edit);
      card.append(head, bar, foot);
      if (open(r) < 0 && onRoad > 0) {
        card.appendChild(el("div", "warn-callout", "Lowered below on-road dispatches — volunteers will redirect or return spare items."));
      }
      nRoot.appendChild(card);
    });

    // Upgraded Live Arrivals (real progress bar + Left Centre / Near Shelter + Confirm Received!)
    $("shelterIncomingBadge").textContent = String(incoming.length);
    const incRoot = $("shelterIncomingList");
    incRoot.innerHTML = "";
    if (!incoming.length) {
      incRoot.appendChild(el("div", "empty-box", "No incoming deliveries right now."));
    } else {
      const shLL = window.ReliefMap ? ReliefMap.getCoord(sh, "shelter_id") : [77.5762, 12.9784];
      incoming.forEach((c) => {
        const p = s.points.find((x) => x.point_id === c.point_id);
        const startLL = window.ReliefMap ? ReliefMap.getCoord(p, "point_id") : shLL;
        const curLL = typeof c.volunteer_lng === "number" ? [c.volunteer_lng, c.volunteer_lat] : startLL;
        const totalKm = window.ReliefMap ? Math.max(0.2, ReliefMap.distanceKm(startLL[1], startLL[0], shLL[1], shLL[0])) : 1.5;
        const remainKm = window.ReliefMap ? ReliefMap.distanceKm(curLL[1], curLL[0], shLL[1], shLL[0]) : 1.0;
        const pct = Math.min(96, Math.max(12, Math.round((1 - remainKm / totalKm) * 100)));
        const mins = window.ReliefMap ? ReliefMap.etaMins(remainKm) : Math.max(4, Math.round(remainKm * 4 + 3));

        const card = el("article", "route-card");
        const top = el("div", "card-top");
        top.appendChild(el("h3", "", `${c.volunteer} · ${c.qty} ${label(c.item_type)}`));
        top.appendChild(el("span", "tag tag-eta", `Arriving in ~${mins} min`));

        const progWrap = el("div", "arrival-progress-wrap");
        const track = el("div", "arrival-track");
        const fill = el("div", "arrival-track-fill");
        fill.style.width = `${pct}%`;
        track.appendChild(fill);
        const lbls = el("div", "arrival-labels");
        lbls.append(el("span", "", `Left ${pointName(s, c.point_id).split(" ")[0]}`), el("span", "", remainKm <= 0.6 ? "Near Shelter" : `${remainKm} km away`));
        progWrap.append(track, lbls);

        const acts = el("div", "route-actions");
        const confirmBtn = el("button", "btn btn-success btn-sm", "Confirm Received");
        confirmBtn.type = "button";
        confirmBtn.onclick = () => ctx.onConfirmReceived(c.claim_id);

        if (typeof c.volunteer_lat === "number") {
          const trackBtn = el("button", "btn btn-secondary btn-sm", "Track");
          trackBtn.type = "button";
          trackBtn.onclick = () => ctx.onLocateVolunteer(c.volunteer);
          acts.append(confirmBtn, trackBtn);
        } else {
          acts.appendChild(confirmBtn);
        }
        card.append(top, progWrap, acts);
        incRoot.appendChild(card);
      });
    }

    // Delivery Proofs & History
    const histRoot = $("shelterHistoryList");
    histRoot.innerHTML = "";
    const done = s.claims.filter((c) => reqIds.has(c.request_id) && c.status === "DELIVERED");
    if (!done.length) histRoot.appendChild(el("li", "empty-box", "No confirmed deliveries yet."));
    done.slice(0, 10).forEach((c) => {
      const li = el("li", "activity-item");
      const top = el("div", "activity-top");
      top.appendChild(el("span", "", `${c.volunteer} delivered ${c.qty} ${label(c.item_type).toLowerCase()}`));
      if (c.confirmed_by === "shelter") {
        top.appendChild(el("span", "tag tag-av", "Confirmed"));
      } else {
        const pTag = el("button", "tag tag-av tag-btn", "Photo Proof");
        pTag.type = "button";
        pTag.title = c.photo_url ? "Open proof photo" : "No image stored for older entry";
        pTag.onclick = () => {
          if (c.photo_url) ctx.onOpenProofReview(c);
          else toast("No image stored for this earlier delivery.", "info");
        };
        top.appendChild(pTag);
      }

      const meta = el("div", "activity-meta-row");
      const dts = c.delivered_at || c.created_at;
      meta.appendChild(el("span", "activity-meta", dts ? new Date(dts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"));
      if (c.photo_url) {
        const vb = el("button", "btn btn-secondary btn-xs", "View Proof");
        vb.type = "button";
        vb.onclick = () => ctx.onOpenProofReview(c);
        meta.appendChild(vb);
      }
      li.append(top, meta);
      histRoot.appendChild(li);
    });
  }

  function renderWeatherBadge(weather) {
    const chip = $("snowbotWeatherChip");
    const banner = $("snowbotAlertBanner");
    const dot = $("snowbotAlertDot");
    if (!chip || !weather) return;
    if (weather.live) {
      chip.textContent = `${weather.city} · ${weather.temp_c}°C · ${weather.condition}`;
      const isAlert = ["cold", "rain", "chilly"].includes(weather.alert_level);
      banner.classList.toggle("hidden", !isAlert);
      banner.textContent = isAlert ? weather.alert_text : "";
      dot.classList.toggle("hidden", weather.alert_level !== "cold" && weather.alert_level !== "rain");
    } else {
      chip.textContent = `${weather.city} · Offline`;
      banner.classList.add("hidden");
      dot.classList.add("hidden");
    }
  }

  function appendChat(role, text) {
    const box = $("snowbotMessages");
    if (!box) return;
    box.appendChild(el("div", `chat-msg ${role}`, text));
    box.scrollTop = box.scrollHeight;
  }

  return {
    toast,
    clearPhoto: (cid) => setPhoto(cid, null),
    resetTransientUi: () => {
      selectedPhotos.forEach((v) => { if (v.previewUrl) URL.revokeObjectURL(v.previewUrl); });
      selectedPhotos.clear();
      savedQty.clear();
      savedSh.clear();
      savedVol.clear();
      savedNeeds.clear();
      confirmRemoveMap.clear();
      editingVols.clear();
      editingPoints.clear();
    },
    renderWeatherBadge,
    appendChat,
    all: (s, user, ctx) => {
      if (!user || !s) return;
      if (user.role === "admin") {
        renderAdminBadges(s);
        renderOverviewSide(s, ctx);
        renderVolunteersTable(s, ctx);
        renderCentresGrid(s, ctx);
        renderAdminShelters(s);
      } else if (user.role === "volunteer") {
        renderVolunteerView(s, user, ctx);
      } else {
        renderShelterView(s, user, ctx);
      }
      if (window.ReliefMap) {
        ReliefMap.update(s, {
          pinnedPointId: ctx.pinnedPointId,
          isAdmin: user.role === "admin",
          onCentreItemClick: ctx.onFocusCentreItem
        });
      }
    }
  };
})();
