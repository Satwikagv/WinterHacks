window.Render = (() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const label = (t) => (t === "blanket" ? "Blankets" : "Jackets");
  const open = (r) => Number(r.qty_needed || 0) - Number(r.qty_allocated || 0);
  const minsLeft = (ts) => Math.max(0, Math.round((ts - Date.now()) / 60000));
  const shelterName = (s, shelterId) => (s.shelters.find((x) => x.shelter_id === shelterId) || {}).name || shelterId;
  const pointName = (s, pointId) => (s.points.find((x) => x.point_id === pointId) || {}).name || pointId;

  let bannerTimer = null;
  const selectedPhotos = new Map();

  function showSkeletons() {
    $("kpis").innerHTML = "";
    for (let i = 0; i < 4; i++) {
      const sk = el("div", "kpi-card skeleton-card");
      sk.style.height = "92px";
      $("kpis").appendChild(sk);
    }
    $("pointsList").innerHTML = '<div class="skeleton-card"></div><div class="skeleton-card"></div>';
    $("requestsList").innerHTML = '<div class="skeleton-card"></div>';
    $("routeList").innerHTML = '<div class="skeleton-card"></div>';
  }

  function renderKpis(s) {
    const stock = s.bundles.filter((b) => b.status === "AVAILABLE").reduce((sum, b) => sum + b.qty, 0);
    const need = s.requests.reduce((sum, r) => sum + Math.max(0, open(r)), 0);
    const road = s.requests.reduce((sum, r) => sum + Math.max(0, r.qty_allocated - r.qty_delivered), 0);
    const done = s.requests.reduce((sum, r) => sum + r.qty_delivered, 0);

    const cards = [
      ["In stock at centres", stock, "Available to claim now", "k-stock"],
      ["Still unpromised", need, "Remaining shelter demand", "k-open"],
      ["On the road", road, "Claimed and in transit", "k-road"],
      ["Delivered", done, "Handed over to shelters", "k-done"]
    ];

    const root = $("kpis");
    root.innerHTML = "";
    cards.forEach(([title, val, hint, cls]) => {
      const card = el("article", "kpi-card");
      card.append(
        el("span", "kpi-label", title),
        el("strong", `kpi-value ${cls}`, String(val)),
        el("span", "kpi-hint", hint)
      );
      root.appendChild(card);
    });
  }

  function renderPoints(s, ctx) {
    const root = $("pointsList");
    root.innerHTML = "";

    if (!s.points.length) {
      root.appendChild(el("div", "empty-box", "No distribution centres found."));
      return;
    }

    s.points.forEach((p) => {
      const card = el("article", "centre-card");
      const bs = s.bundles.filter((b) => b.point_id === p.point_id);

      const top = el("div", "card-top");
      top.appendChild(el("h3", "", p.name));

      const chips = el("div", "summary-chips");
      ["blanket", "jacket"].forEach((t) => {
        const avQty = bs.filter((b) => b.item_type === t && b.status === "AVAILABLE").reduce((sum, b) => sum + b.qty, 0);
        if (bs.some((b) => b.item_type === t)) {
          chips.appendChild(el("span", "stat-chip av", `${avQty} ${label(t).toLowerCase()} ready`));
        }
      });
      const roadQty = bs.filter((b) => b.status === "CLAIMED").reduce((sum, b) => sum + b.qty, 0);
      const doneQty = bs.filter((b) => b.status === "DELIVERED").reduce((sum, b) => sum + b.qty, 0);
      if (roadQty) chips.appendChild(el("span", "stat-chip cl", `${roadQty} claimed`));
      if (doneQty) chips.appendChild(el("span", "stat-chip", `${doneQty} delivered`));

      top.appendChild(chips);
      card.appendChild(top);

      if (!bs.length) {
        card.appendChild(el("div", "empty-box", "No bundles stocked at this centre yet."));
      } else {
        const list = el("div", "bundle-list");
        bs.forEach((b) => {
          const row = el("div", "bundle-row");

          const item = el("div", "bundle-item");
          item.append(el("span", `item-dot ${b.item_type}`), el("span", "", `${b.qty} ${label(b.item_type)}`));

          const actions = el("div", "bundle-actions");
          if (b.status === "AVAILABLE") {
            const opts = s.requests.filter((r) => r.item_type === b.item_type && open(r) >= b.qty);
            const sel = el("select");
            sel.setAttribute("aria-label", `Choose shelter for ${b.qty} ${label(b.item_type)} at ${p.name}`);

            if (!s.requests.length) {
              sel.appendChild(new Option("No shelter requests in database", ""));
            } else if (!opts.length) {
              sel.appendChild(new Option("No shelter needs this bundle size", ""));
            } else {
              opts.forEach((r) => {
                sel.appendChild(new Option(`${shelterName(s, r.shelter_id)} (needs ${open(r)})`, r.request_id));
              });
            }

            const btn = el("button", "btn btn-primary btn-sm", "Claim");
            btn.type = "button";
            btn.disabled = !opts.length;
            btn.onclick = () => ctx.onClaim(b.bundle_id, sel.value);

            actions.append(el("span", "tag tag-av", "In stock"), sel, btn);
          } else if (b.status === "CLAIMED") {
            actions.appendChild(el("span", "tag tag-cl", `Claimed by ${b.claimed_by || "volunteer"}`));
          } else {
            actions.appendChild(el("span", "tag tag-dn", "Delivered"));
          }

          row.append(item, actions);
          list.appendChild(row);
        });
        card.appendChild(list);
      }

      root.appendChild(card);
    });
  }

  function renderRequests(s, ctx) {
    const root = $("requestsList");
    root.innerHTML = "";

    if (!s.requests.length && Api.isAws()) {
      const box = el("div", "empty-box");
      box.appendChild(el("strong", "", "Your live AWS backend currently has 0 shelter requests"));
      box.appendChild(
        document.createTextNode(
          "Use + Add Request above to create one, or switch to Local Demo Preview to test the full flow immediately."
        )
      );
      const wrap = el("div", "empty-actions");
      const btn = el("button", "btn btn-primary btn-sm", "Try Local Demo Preview");
      btn.type = "button";
      btn.onclick = () => ctx.onSwitchMode(false);
      wrap.appendChild(btn);
      box.appendChild(wrap);
      root.appendChild(box);
    }

    s.shelters.forEach((sh) => {
      const card = el("article", "shelter-card");
      const reqs = s.requests.filter((r) => r.shelter_id === sh.shelter_id);

      const top = el("div", "card-top");
      top.appendChild(el("h3", "", sh.name));
      top.appendChild(el("span", "stat-chip", reqs.length ? `${reqs.length} active need${reqs.length === 1 ? "" : "s"}` : "No active requests"));
      card.appendChild(top);

      reqs.forEach((r) => {
        const row = el("div", "req-row");

        const head = el("div", "req-header");
        head.appendChild(el("span", "", `${label(r.item_type)}: ${r.qty_needed} needed`));
        if (r.changed_at && Date.now() - r.changed_at < 600000) {
          head.appendChild(el("span", "tag tag-ch", "Request updated"));
        }

        const cap = Math.max(r.qty_needed, r.qty_allocated, 1);
        const bar = el("div", "progress-bar");
        const doneSeg = el("div", "progress-seg done");
        const roadSeg = el("div", "progress-seg road");
        doneSeg.style.width = `${Math.min(100, (r.qty_delivered / cap) * 100)}%`;
        roadSeg.style.width = `${Math.min(100, (Math.max(0, r.qty_allocated - r.qty_delivered) / cap) * 100)}%`;
        bar.append(doneSeg, roadSeg);

        const footer = el("div", "req-footer");
        const onRoad = Math.max(0, r.qty_allocated - r.qty_delivered);
        const remaining = Math.max(0, open(r));
        footer.appendChild(el("span", "nums", `${r.qty_delivered} delivered · ${onRoad} on road · ${remaining} still open`));

        const editForm = el("div", "edit-need");
        const inp = el("input");
        inp.type = "number";
        inp.min = "0";
        inp.step = "1";
        inp.placeholder = "New need";
        inp.setAttribute("aria-label", `Update ${label(r.item_type)} needed for ${sh.name}`);
        const updBtn = el("button", "btn btn-ghost btn-sm", "Update need");
        updBtn.type = "button";
        updBtn.onclick = () => ctx.onUpdate(r.request_id, inp.value);
        editForm.append(inp, updBtn);
        footer.appendChild(editForm);

        row.append(head, bar, footer);

        if (open(r) < 0) {
          row.appendChild(
            el("div", "warn-callout", `Over-promised by ${-open(r)} items. Redirect or return a claimed bundle.`)
          );
        }

        card.appendChild(row);
      });

      root.appendChild(card);
    });
  }

  function renderRoute(s, me, ctx) {
    const root = $("routeList");
    root.innerHTML = "";
    $("routeSub").textContent = `Active pickups claimed by ${me || "you"}`;

    const mine = s.claims.filter(
      (c) => String(c.volunteer || "").trim().toLowerCase() === String(me || "").trim().toLowerCase() && c.status === "CLAIMED"
    );
    $("routeCountBadge").textContent = String(mine.length);

    if (!mine.length) {
      root.appendChild(el("div", "empty-box", "No claimed pickups yet. Pick any available bundle on the left to build your route."));
      return;
    }

    mine.forEach((c) => {
      const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
      const r = s.requests.find((x) => x.request_id === c.request_id);
      if (!b || !r) return;

      const p = s.points.find((x) => x.point_id === b.point_id);
      const sh = s.shelters.find((x) => x.shelter_id === r.shelter_id);

      const card = el("article", "route-card");
      const top = el("div", "card-top");
      top.appendChild(el("h3", "", `${c.qty} ${label(b.item_type)}`));
      top.appendChild(el("span", "tag tag-cl", `Expires in ${minsLeft(c.expires_at)} min`));

      const stops = el("div", "route-stops");
      stops.append(
        el("div", "", `Pick up: ${pointName(s, b.point_id)}`),
        el("div", "", `Drop off: ${shelterName(s, r.shelter_id)}`)
      );

      if (p && sh && window.ReliefMap) {
        const fromLL = (typeof c.volunteer_lng === "number" && typeof c.volunteer_lat === "number")
          ? [c.volunteer_lng, c.volunteer_lat]
          : ReliefMap.getCoord(p, "point_id");
        const toLL = ReliefMap.getCoord(sh, "shelter_id");
        const km = ReliefMap.distanceKm(fromLL[1], fromLL[0], toLL[1], toLL[0]);
        stops.append(el("div", "nums", `Estimated distance: ~${km} km`));
      }

      card.append(top, stops);

      if (open(r) < 0) {
        card.appendChild(
          el("div", "warn-callout", `${shelterName(s, r.shelter_id)} reduced demand by ${-open(r)}. Redirect or return this bundle.`)
        );
      }

      // Optional S3 Delivery Proof Photo attachment
      const photoBox = el("div", "photo-box");
      const photoLabel = el("label", "photo-label", "Optional: attach delivery proof photo (Amazon S3)");
      const photoInput = el("input");
      photoInput.type = "file";
      photoInput.accept = "image/*";
      photoInput.setAttribute("capture", "environment");
      photoInput.setAttribute("aria-label", `Attach delivery photo for ${c.qty} ${label(b.item_type)}`);

      const preview = el("img", "photo-preview hidden");
      preview.alt = "Delivery proof preview";

      const existingFile = selectedPhotos.get(c.claim_id);
      if (existingFile) {
        preview.src = URL.createObjectURL(existingFile);
        preview.classList.remove("hidden");
      }

      photoInput.addEventListener("change", () => {
        const file = photoInput.files && photoInput.files[0];
        if (file) {
          selectedPhotos.set(c.claim_id, file);
          preview.src = URL.createObjectURL(file);
          preview.classList.remove("hidden");
        } else {
          selectedPhotos.delete(c.claim_id);
          preview.classList.add("hidden");
        }
      });

      photoBox.append(photoLabel, photoInput, preview);
      card.appendChild(photoBox);

      const actions = el("div", "route-actions");
      const delBtn = el("button", "btn btn-primary btn-sm", "Mark Delivered");
      delBtn.type = "button";
      delBtn.onclick = () => {
        const file = selectedPhotos.get(c.claim_id) || null;
        selectedPhotos.delete(c.claim_id);
        ctx.onDeliver(c.claim_id, file);
      };

      const relBtn = el("button", "btn btn-warn btn-sm", "Return to Centre");
      relBtn.type = "button";
      relBtn.onclick = () => {
        selectedPhotos.delete(c.claim_id);
        ctx.onRelease(c.claim_id);
      };

      actions.append(delBtn, relBtn);
      card.appendChild(actions);

      const alt = s.requests.filter((x) => x.request_id !== r.request_id && x.item_type === r.item_type && open(x) >= c.qty);
      if (alt.length) {
        const rd = el("div", "redirect-row");
        const sel = el("select");
        sel.setAttribute("aria-label", `Redirect ${c.qty} ${label(b.item_type)} to another shelter`);
        alt.forEach((a) => sel.appendChild(new Option(`${shelterName(s, a.shelter_id)} (needs ${open(a)})`, a.request_id)));

        const goBtn = el("button", "btn btn-secondary btn-sm", "Redirect");
        goBtn.type = "button";
        goBtn.onclick = () => ctx.onRedirect(c.claim_id, sel.value);
        rd.append(sel, goBtn);
        card.appendChild(rd);
      } else {
        card.appendChild(el("div", "nums", "No other shelter needs this bundle size right now."));
      }

      root.appendChild(card);
    });
  }

  function renderActivity(s, ctx) {
    const root = $("activityList");
    root.innerHTML = "";
    const recent = [...(s.claims || [])].sort((a, b) => (b.created_at || 0) - (a.created_at || 0)).slice(0, 6);

    if (!recent.length) {
      root.appendChild(el("li", "empty-box", "No volunteer claims recorded yet."));
      return;
    }

    recent.forEach((c) => {
      const b = s.bundles.find((x) => x.bundle_id === c.bundle_id);
      const r = s.requests.find((x) => x.request_id === c.request_id);
      const li = el("li", "activity-item");
      const itemLabel = b ? label(b.item_type).toLowerCase() : "items";
      const target = r ? shelterName(s, r.shelter_id) : "shelter";
      const summary = `${c.volunteer} · ${c.status.toLowerCase()} ${c.qty} ${itemLabel} → ${target}`;
      li.appendChild(document.createTextNode(summary));
      li.appendChild(el("span", "activity-meta", new Date(c.created_at).toLocaleTimeString()));

      if (c.photo_url) {
        const viewBtn = el("button", "btn btn-secondary btn-sm photo-link-btn", "View Proof Photo");
        viewBtn.type = "button";
        viewBtn.onclick = () => ctx.onViewPhoto(c.photo_url, summary);
        li.appendChild(viewBtn);
      }

      root.appendChild(li);
    });
  }

  function banner(msg, kind) {
    const b = $("banner");
    clearTimeout(bannerTimer);
    if (!msg) {
      b.className = "banner hidden";
      b.textContent = "";
      return;
    }
    b.textContent = msg;
    b.className = `banner ${kind || "info"}`;
    if (kind === "ok") {
      bannerTimer = setTimeout(() => b.classList.add("hidden"), 3500);
    }
  }

  return {
    showSkeletons,
    banner,
    all: (s, me, ctx) => {
      renderKpis(s);
      renderPoints(s, ctx);
      renderRequests(s, ctx);
      renderRoute(s, me, ctx);
      renderActivity(s, ctx);
      if (window.ReliefMap) {
        ReliefMap.update(s);
      }
    }
  };
})();
