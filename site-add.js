/* ============================================================
   ADD TO SITE — link.html's publishing cards.
   A film (YouTube link) or a concert (Drive folder of photos) goes straight onto the live site:
   this page edits clips.js / photos.js and commits to GitHub (main) through the GitHub API,
   with a fine-grained token that lives only in this browser (localStorage). Pages rebuilds in ~1 min.
   Photos are downloaded from Drive, resized here (2000px full, 760px thumb — the same sizes as the
   sips recipe in CLAUDE.md) and committed with the config in ONE commit.
   A film's grid photos / scrub frames can't be made in a browser: the Mac job
   (tools/frames-watch.sh, launchd) notices the new film and publishes them a few minutes later.
   ============================================================ */
(function () {
  "use strict";
  const OWNER = "rotem1chen", REPO = "cn.music-production", BRANCH = "main";
  const API = `https://api.github.com/repos/${OWNER}/${REPO}`;
  const TOKEN_KEY = "cn-gh-token";
  const DKEY = (typeof MEDIA !== "undefined" && MEDIA.apiKey) ? MEDIA.apiKey : "";
  const $ = (id) => document.getElementById(id);
  const YT_RE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})/;
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  /* ---------------- GitHub ---------------- */
  const token = () => { try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; } };
  async function gh(path, opts = {}) {
    const r = await fetch(path.startsWith("http") ? path : API + path, {
      ...opts,
      headers: { Authorization: "Bearer " + token(), Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(opts.body ? { "Content-Type": "application/json" } : {}) },
      cache: "no-store",
    });
    if (!r.ok) { const e = new Error("GitHub " + r.status); e.status = r.status; try { e.detail = (await r.json()).message; } catch {} throw e; }
    return r.status === 204 ? null : r.json();
  }
  const b64ToText = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, "")), (c) => c.charCodeAt(0)));
  const textToB64 = (t) => { const u = new TextEncoder().encode(t); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  async function readFile(path, ref) { return b64ToText((await gh(`/contents/${path}?ref=${ref}`)).content); }

  /* One commit on main: `edit(read)` returns { path: newText } for text files; `blobs` are already-uploaded
     images { path, sha }. If main moved underneath us, start again from the new head. */
  async function commit(message, edit, blobs = []) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const head = (await gh(`/git/ref/heads/${BRANCH}`)).object.sha;
      const base = (await gh(`/git/commits/${head}`)).tree.sha;
      const texts = await edit((p) => readFile(p, head));
      const tree = blobs.map((b) => ({ path: b.path, mode: "100644", type: "blob", sha: b.sha }));
      for (const [path, content] of Object.entries(texts)) tree.push({ path, mode: "100644", type: "blob", content });
      const t = await gh("/git/trees", { method: "POST", body: JSON.stringify({ base_tree: base, tree }) });
      const c = await gh("/git/commits", { method: "POST", body: JSON.stringify({ message, tree: t.sha, parents: [head] }) });
      try { await gh(`/git/refs/heads/${BRANCH}`, { method: "PATCH", body: JSON.stringify({ sha: c.sha, force: false }) }); return c.sha; }
      catch (e) { if (e.status !== 422) throw e; }            // someone else committed first — redo on top of them
    }
    throw new Error("GitHub kept changing underneath — try again");
  }
  const blobUpload = (b64) => gh("/git/blobs", { method: "POST", body: JSON.stringify({ content: b64, encoding: "base64" }) }).then((r) => r.sha);

  /* ---------------- config files: find the array's entries, insert one ---------------- */
  // A tiny scanner (strings, comments, nesting) so the edit lands between entries whatever their layout.
  function entries(src, name) {
    const m = new RegExp(`const\\s+${name}\\s*=\\s*\\[`).exec(src);
    if (!m) throw new Error(`${name} not found`);
    const list = []; let depth = 0, i = m.index + m[0].length, start = -1;
    for (; i < src.length; i++) {
      const ch = src[i];
      if (ch === '"' || ch === "'" || ch === "`") { for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === "\\") i++; continue; }
      if (ch === "/" && src[i + 1] === "/") { i = src.indexOf("\n", i); if (i < 0) break; continue; }
      if (ch === "/" && src[i + 1] === "*") { i = src.indexOf("*/", i) + 1; continue; }
      if ("[{(".includes(ch)) { if (depth === 0 && ch === "{") start = i; depth++; }
      else if ("]})".includes(ch)) {
        if (depth === 0) return { list, close: i };
        depth--; if (depth === 0 && start >= 0) { list.push({ start, end: i + 1 }); start = -1; }
      }
    }
    throw new Error(`${name} isn't closed`);
  }
  function insertAt(src, name, pos, entry, gap) {
    const { list, close } = entries(src, name);
    if (pos < list.length) {
      const s = list[pos].start, ls = src.lastIndexOf("\n", s - 1) + 1, before = src.slice(ls, s);
      const indent = /^\s*$/.test(before) ? before : "  ";
      return src.slice(0, s) + entry + "," + gap + indent + src.slice(s);
    }
    if (!list.length) return src.slice(0, close) + "\n  " + entry + ",\n" + src.slice(close);
    let e = list[list.length - 1].end; const comma = /^\s*,/.exec(src.slice(e));
    const head = comma ? src.slice(0, e + comma[0].length) : src.slice(0, e) + ",";
    return head + gap + "  " + entry + "," + src.slice(comma ? e + comma[0].length : e);
  }
  const bump = (html, file) => html.replace(new RegExp(file.replace(".", "\\.") + "\\?v=(\\d+)", "g"), (_, n) => `${file}?v=${+n + 1}`);
  function evalConfig(src, name) { return new Function(src.replace(/^\s*const\s+/gm, "var ") + `;return typeof ${name}!=="undefined"?${name}:[];`)(); }

  /* ---------------- connection ---------------- */
  const ghBox = $("asGh"), ghState = $("asGhState");
  async function checkToken() {
    if (!token()) { ghBox.classList.remove("ok"); ghState.textContent = "Not connected"; $("asGhForm").hidden = false; $("asGhOut").hidden = true; refreshButtons(); return false; }
    ghState.textContent = "Checking…";
    try {
      const r = await gh("");
      if (!r.permissions || !r.permissions.push) throw Object.assign(new Error(), { status: 403 });
      ghBox.classList.add("ok"); ghState.textContent = "Connected ✓ — publishes to the live site";
      $("asGhForm").hidden = true; $("asGhOut").hidden = false; refreshButtons(); loadLists(); return true;
    } catch (e) {
      ghBox.classList.remove("ok"); $("asGhForm").hidden = false; $("asGhOut").hidden = true;
      ghState.textContent = e.status === 401 ? "⚠ That token doesn't work (expired or mistyped)." : e.status === 403 || e.status === 404 ? "⚠ That token can't write to the site repo — give it Contents: Read and write on cn.music-production." : "⚠ Couldn't reach GitHub right now.";
      refreshButtons(); return false;
    }
  }
  $("asGhSave").addEventListener("click", () => { const v = $("asGhIn").value.trim(); if (!v) return; try { localStorage.setItem(TOKEN_KEY, v); } catch {} $("asGhIn").value = ""; checkToken(); });
  $("asGhOff").addEventListener("click", () => { try { localStorage.removeItem(TOKEN_KEY); } catch {} checkToken(); });

  /* ---------------- position lists ---------------- */
  let clips = [], concerts = [];
  function fillSelect(sel, items, label) {
    const keep = sel.value;
    sel.innerHTML = "";
    items.forEach((it, i) => sel.add(new Option(`${i + 1} — before \u2068${label(it)}\u2069`, String(i))));   // isolate Hebrew so it reads right inside the English
    sel.add(new Option(`${items.length + 1} — last`, String(items.length)));
    sel.value = keep && +keep <= items.length ? keep : "0";
  }
  async function loadLists() {
    // GitHub when connected (the truth, even seconds after a publish); the site's own files before that
    const live = (f) => fetch(`${f}?l=${Date.now()}`, { cache: "no-store" }).then((r) => r.text());
    try {
      const head = token() ? (await gh(`/git/ref/heads/${BRANCH}`)).object.sha : "";
      clips = evalConfig(head ? await readFile("clips.js", head) : await live("clips.js"), "CLIPS");
      concerts = evalConfig(head ? await readFile("photos.js", head) : await live("photos.js"), "CONCERTS");
    } catch { /* lists stay as they were */ }
    fillSelect($("afPos"), clips, (c) => `${c.title}${c.artist ? " · " + c.artist : ""}`);
    fillSelect($("acPos"), concerts, (c) => `${c.artist} · ${c.date}`);
    if (!orderDirty()) { order = clips.slice(); original = clips.slice(); renderOrder(); }
  }

  /* ---------------- shared bits ---------------- */
  const busy = { film: false, concert: false, order: false };
  function say(el, text, kind) { el.textContent = text; el.classList.toggle("ok", kind === "ok"); el.classList.toggle("bad", kind === "bad"); }
  // after a commit: wait until the live site serves it, then say so
  function watchLive(file, needle, el, done) {
    const t0 = Date.now();
    (function poll() {
      fetch(`${file}?live=${Date.now()}`, { cache: "no-store" }).then((r) => r.text()).then((t) => {
        if (typeof needle === "function" ? needle(t) : t.includes(needle)) return done();
        if (Date.now() - t0 < 6 * 60e3) setTimeout(poll, 8000); else say(el, "Committed ✓ — GitHub Pages is slow today; it'll appear within a few minutes.", "ok");
      }).catch(() => setTimeout(poll, 8000));
    })();
  }

  /* ================= FILM ================= */
  let film = null;   // { id, ratio, ytTitle }
  const afStatus = $("afStatus"), afOut = $("afOut");
  function ratioOf(w, h) {
    const r = w / h;
    if (Math.abs(r - 16 / 9) < 0.04) return "";
    const known = [["4/3", 4 / 3], ["1/1", 1], ["9/16", 9 / 16], ["4/5", 0.8], ["3/2", 1.5], ["21/9", 21 / 9]];
    const best = known.reduce((a, k) => (Math.abs(k[1] - r) < Math.abs(a[1] - r) ? k : a));
    return Math.abs(best[1] - r) / r < 0.04 ? best[0] : `${w}/${h}`;
  }
  let ytTimer = 0;
  $("afUrl").addEventListener("input", () => {
    clearTimeout(ytTimer);
    const raw = $("afUrl").value.trim(), m = raw.match(YT_RE) || raw.match(/^([\w-]{11})$/);
    film = null; refreshButtons();
    if (!m) { say(afStatus, raw ? "That isn't a YouTube link." : "", raw ? "bad" : ""); return; }
    const id = m[1];
    if (clips.some((c) => (c.url || "").includes(id))) { say(afStatus, "⚠ This film is already on the site.", "bad"); return; }
    say(afStatus, "Checking YouTube…");
    ytTimer = setTimeout(async () => {
      try {
        const r = await fetch("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent("https://www.youtube.com/watch?v=" + id));
        if (!r.ok) throw r.status;
        const d = await r.json();
        film = { id, ratio: ratioOf(d.width, d.height), ytTitle: d.title };
        $("afTitle").placeholder = d.title;
        say(afStatus, `✓ “${d.title}”${film.ratio ? ` · shape ${film.ratio} (the tile will match)` : ""}`, "ok");
      } catch (s) {
        say(afStatus, (s === 401 || s === 403 || s === 404) ? "⚠ YouTube won't embed this — it's Private, embedding is off, or the link is wrong." : "⚠ Couldn't check YouTube right now.", "bad");
      }
      refreshButtons();
    }, 300);
  });
  $("afPub").addEventListener("click", async () => {
    if (!film || busy.film) return;
    const title = $("afTitle").value.trim() || film.ytTitle, artist = $("afArtist").value.trim(), pos = +$("afPos").value;
    busy.film = true; refreshButtons(); afOut.hidden = false;
    const entry = `{ url: ${JSON.stringify("https://youtu.be/" + film.id)}, title: ${JSON.stringify(title)}, artist: ${JSON.stringify(artist)}, format: "DIGITAL"${film.ratio ? `, ratio: ${JSON.stringify(film.ratio)}` : ""} }`;
    try {
      say(afOut, "Publishing…");
      await commit(`Add film: ${title}${artist ? " — " + artist : ""} (from Link Maker)`, async (read) => {
        const out = { "clips.js": insertAt(await read("clips.js"), "CLIPS", pos, entry, "\n") };
        for (const page of ["index.html", "review.html"]) {
          const h = await read(page).catch(() => null);
          if (h && /clips\.js\?v=\d+/.test(h)) out[page] = bump(h, "clips.js");
        }
        return out;
      });
      say(afOut, "Committed ✓ — waiting for the live site…", "ok");
      const id = film.id;
      watchLive("clips.js", id, afOut, () => {
        say(afOut, `Live ✓ “${title}” is film #${pos + 1}. Grid photos: the Mac adds them in a few minutes (when it's on).`, "ok");
        watchLive("storyboards.js", `"${id}"`, $("afFrames"), () => say($("afFrames"), "✓ Grid photos are live too.", "ok"));
      });
      $("afUrl").value = ""; $("afTitle").value = ""; $("afTitle").placeholder = "e.g. wonderbar"; $("afArtist").value = ""; film = null; say(afStatus, "");
      loadLists();
    } catch (e) { say(afOut, `⚠ Not published — ${e.detail || e.message}. Nothing on the site changed.`, "bad"); }
    busy.film = false; refreshButtons();
  });

  /* ================= CONCERT ================= */
  let folder = null;   // { id, files:[{id,name,thumb}], cover }
  const acStatus = $("acStatus"), acOut = $("acOut"), acThumbs = $("acThumbs");
  let fTimer = 0;
  $("acUrl").addEventListener("input", () => {
    clearTimeout(fTimer);
    const raw = $("acUrl").value.trim();
    const m = raw.match(/folders\/([\w-]{10,})/) || raw.match(/[?&]id=([\w-]{10,})/) || raw.match(/^([\w-]{20,})$/);
    folder = null; acThumbs.innerHTML = ""; refreshButtons();
    if (!m) { say(acStatus, raw ? "Paste a Drive folder link." : "", raw ? "bad" : ""); return; }
    if (!DKEY) { say(acStatus, "⚠ No Drive API key in media-config.js.", "bad"); return; }
    say(acStatus, "Reading the folder…");
    fTimer = setTimeout(async () => {
      try {
        const q = encodeURIComponent(`'${m[1]}' in parents and trashed = false and mimeType contains 'image/'`);
        const r = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType)&orderBy=name_natural&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true&key=${DKEY}`);
        if (!r.ok) throw r.status;
        const files = ((await r.json()).files || []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        if (!files.length) { say(acStatus, "⚠ No photos in that folder (or it isn't shared “Anyone with the link”).", "bad"); return; }
        folder = { id: m[1], files, cover: 0 };
        const heic = files.filter((f) => /heic|heif/i.test(f.mimeType + f.name)).length;
        say(acStatus, `✓ ${files.length} photos. Tap one to make it the cover.${heic ? ` ⚠ ${heic} are HEIC — export those as JPG first.` : ""}`, heic ? "bad" : "ok");
        files.forEach((f, i) => {
          const b = document.createElement("button"); b.type = "button"; b.className = "as-thumb" + (i === 0 ? " on" : "");
          b.title = f.name; b.setAttribute("aria-label", "Cover: " + f.name);
          const img = document.createElement("img"); img.loading = "lazy"; img.alt = ""; img.src = `https://drive.google.com/thumbnail?id=${f.id}&sz=w240`;
          b.appendChild(img);
          b.addEventListener("click", () => { folder.cover = i; acThumbs.querySelectorAll(".as-thumb").forEach((x, j) => x.classList.toggle("on", j === i)); });
          acThumbs.appendChild(b);
        });
      } catch (s) { say(acStatus, (s === 403 || s === 404) ? "⚠ Not shared yet — Drive: Share → “Anyone with the link” → Viewer." : "⚠ Couldn't read the folder right now.", "bad"); }
      refreshButtons();
    }, 300);
  });

  // the folder name on the site: the artist in latin letters
  const HEB = { "א": "", "ב": "b", "ג": "g", "ד": "d", "ה": "h", "ו": "v", "ז": "z", "ח": "ch", "ט": "t", "י": "y", "כ": "k", "ך": "k", "ל": "l", "מ": "m", "ם": "m", "נ": "n", "ן": "n", "ס": "s", "ע": "", "פ": "p", "ף": "f", "צ": "tz", "ץ": "tz", "ק": "k", "ר": "r", "ש": "sh", "ת": "t" };
  function slug(artist, taken) {
    let s = [...artist.toLowerCase()].map((c) => (c in HEB ? HEB[c] : c)).join("").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "concert";
    let out = s, n = 2;
    while (taken.has(out)) out = `${s}-${n++}`;
    return out;
  }
  async function resize(bitmap, max, q) {
    let w = bitmap.width, h = bitmap.height, src = bitmap;
    const k = Math.min(1, max / Math.max(w, h)), tw = Math.round(w * k), th = Math.round(h * k);
    while (w / 2 >= tw * 1.5) {                       // halve in steps: one big jump down aliases
      const c = document.createElement("canvas"); c.width = Math.round(w / 2); c.height = Math.round(h / 2);
      const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(src, 0, 0, c.width, c.height);
      src = c; w = c.width; h = c.height;
    }
    const c = document.createElement("canvas"); c.width = tw; c.height = th;
    const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(src, 0, 0, tw, th);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", q));
    return new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(",")[1]); fr.readAsDataURL(blob); });
  }
  $("acPub").addEventListener("click", async () => {
    if (!folder || busy.concert) return;
    const artist = $("acArtist").value.trim(), venue = $("acVenue").value.trim(), mv = $("acDate").value, pos = +$("acPos").value;
    const date = mv ? `${MONTHS[+mv.slice(5, 7) - 1]} ${mv.slice(0, 4)}` : "";
    busy.concert = true; refreshButtons(); acOut.hidden = false;
    try {
      const taken = new Set(concerts.map((c) => (c.dir || "").replace(/^photos\/|\/$/g, "")).concat(["scrub", "covers", "grade"]));
      const dir = slug(`${artist} ${mv}`, taken), blobs = [], shots = [];   // e.g. "nh-zk-2026-12": Hebrew has no vowels, the month keeps it recognisable
      const pad = String(folder.files.length).length > 2 ? 3 : 2;
      for (let i = 0; i < folder.files.length; i++) {
        const f = folder.files[i], name = String(i + 1).padStart(pad, "0") + ".jpg";
        say(acOut, `Photo ${i + 1} of ${folder.files.length} — downloading & resizing…`);
        const r = await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media&supportsAllDrives=true&key=${DKEY}`);
        if (!r.ok) throw new Error(`Drive refused “${f.name}” (${r.status})`);
        let bmp;
        try { bmp = await createImageBitmap(await r.blob(), { imageOrientation: "from-image" }); }
        catch { throw new Error(`this browser can't open “${f.name}” — export it as JPG`); }
        const [full, thumb] = [await resize(bmp, 2000, 0.8), await resize(bmp, 760, 0.66)];
        bmp.close && bmp.close();
        say(acOut, `Photo ${i + 1} of ${folder.files.length} — uploading…`);
        blobs.push({ path: `photos/${dir}/${name}`, sha: await blobUpload(full) });
        blobs.push({ path: `photos/${dir}/thumb/${name}`, sha: await blobUpload(thumb) });
        shots.push(name);
      }
      const lines = [];
      for (let i = 0; i < shots.length; i += 8) lines.push("      " + shots.slice(i, i + 8).map((s) => JSON.stringify(s)).join(", ") + ",");
      const entry = `{\n    artist: ${JSON.stringify(artist)},\n    venue: ${JSON.stringify(venue)},\n    date: ${JSON.stringify(date)},\n    dir: "photos/${dir}/",\n` +
        (folder.cover ? `    cover: ${JSON.stringify(shots[folder.cover])},\n` : "") + `    shots: [\n${lines.join("\n")}\n    ],\n  }`;
      say(acOut, "Publishing…");
      await commit(`New concert: ${artist}${venue ? " @ " + venue : ""} — ${shots.length} photos (from Link Maker)`, async (read) => {
        const out = { "photos.js": insertAt(await read("photos.js"), "CONCERTS", pos, entry, "\n\n") };
        for (const page of ["index.html", "show.html"]) {
          const h = await read(page).catch(() => null);
          if (h && /photos\.js\?v=\d+/.test(h)) out[page] = bump(h, "photos.js");
        }
        return out;
      }, blobs);
      say(acOut, "Committed ✓ — waiting for the live site…", "ok");
      watchLive("photos.js", `photos/${dir}/`, acOut, () => say(acOut, `Live ✓ ${artist} — ${shots.length} photos, card #${pos + 1} in STILLS.`, "ok"));
      $("acUrl").value = ""; $("acArtist").value = ""; $("acVenue").value = ""; folder = null; acThumbs.innerHTML = ""; say(acStatus, "");
      loadLists();
    } catch (e) { say(acOut, `⚠ Not published — ${e.detail || e.message}. Nothing on the site changed.`, "bad"); }
    busy.concert = false; refreshButtons();
  });

  /* ================= REORDER ================= */
  // The commit re-reads clips.js and moves whole entries (matched by url), so a film added
  // meanwhile is never lost: the save is refused and the page asks for a reload instead.
  const aoList = $("aoList"), aoOut = $("aoOut");
  let order = [], original = [];
  const ytIdOf = (u) => ((u || "").match(YT_RE) || [])[1] || "";
  function orderDirty() { return order.length !== original.length || order.some((c, i) => c !== original[i]); }
  function renderOrder() {
    aoList.innerHTML = "";
    if (!order.length) { aoList.innerHTML = '<li class="as-empty">No films found.</li>'; refreshButtons(); return; }
    order.forEach((c, i) => {
      if (i === 5) { const f = document.createElement("li"); f.className = "as-fold"; f.textContent = "↑ first screen · after “Keep pulling” ↓"; aoList.appendChild(f); }
      const li = document.createElement("li"); li.className = "as-item" + (c !== original[i] ? " moved" : ""); li._c = c;
      li.innerHTML = '<span class="as-grip" title="Drag">⠿</span><span class="as-idx"></span><img class="as-cov" alt="" loading="lazy"><span class="as-t" dir="auto"><b></b><small></small></span>' +
        '<span class="as-mv"><button type="button">↑</button><button type="button">↓</button></span>';
      li.querySelector(".as-idx").textContent = String(i + 1).padStart(2, "0");
      const id = ytIdOf(c.url); li.querySelector("img").src = c.thumb || (id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : "");
      li.querySelector("b").textContent = c.title || "(untitled)"; li.querySelector("small").textContent = c.artist || "";
      const [up, dn] = li.querySelectorAll(".as-mv button");
      up.setAttribute("aria-label", `Move “${c.title}” up`); dn.setAttribute("aria-label", `Move “${c.title}” down`);
      up.disabled = i === 0; dn.disabled = i === order.length - 1;
      up.onclick = () => move(i, i - 1, 0); dn.onclick = () => move(i, i + 1, 1);
      li.querySelector(".as-grip").addEventListener("pointerdown", (e) => drag(e, li));
      aoList.appendChild(li);
    });
    refreshButtons();
  }
  function move(i, j, which) {
    const [c] = order.splice(i, 1); order.splice(j, 0, c); renderOrder();
    const btn = aoList.querySelectorAll(".as-item")[j].querySelectorAll(".as-mv button")[which];
    (btn.disabled ? btn.parentNode.querySelector("button:not(:disabled)") : btn).focus();
  }
  function drag(e, li) {
    if (e.button > 0) return;
    e.preventDefault();
    // listen on window, not with pointer capture: moving the row in the DOM drops a capture (and with it the pointerup)
    const pid = e.pointerId;
    const grab = e.clientY - li.getBoundingClientRect().top;
    li.classList.add("drag");
    const follow = (y) => { li.style.transform = "none"; li.style.transform = `translateY(${y - grab - li.getBoundingClientRect().top}px)`; };
    const onMove = (ev) => {
      if (ev.pointerId !== pid) return;
      const y = ev.clientY, others = [...aoList.querySelectorAll(".as-item")].filter((x) => x !== li);
      const before = others.find((o) => { const r = o.getBoundingClientRect(); return y < r.top + r.height / 2; }) || null;
      if (before ? li.nextElementSibling !== before : aoList.lastElementChild !== li) aoList.insertBefore(li, before);
      follow(y);
      if (y < 70) scrollBy({ top: -14, behavior: "instant" }); else if (y > innerHeight - 70) scrollBy({ top: 14, behavior: "instant" });   // phones: drag past the screen edge
    };
    const onUp = (ev) => {
      if (ev.pointerId !== pid) return;
      removeEventListener("pointermove", onMove); removeEventListener("pointerup", onUp); removeEventListener("pointercancel", onUp);
      order = [...aoList.querySelectorAll(".as-item")].map((x) => x._c);
      renderOrder();
    };
    addEventListener("pointermove", onMove); addEventListener("pointerup", onUp); addEventListener("pointercancel", onUp);
  }
  function reorder(src, want) {
    const { list } = entries(src, "CLIPS");
    const parts = list.map((e) => { const text = src.slice(e.start, e.end); return { text, url: new Function(`return (${text})`)().url }; });
    if (parts.length !== want.length || want.some((u) => !parts.some((p) => p.url === u))) throw new Error("the film list changed since this page loaded — reload and try again");
    const sep = list.length > 1 ? src.slice(list[0].end, list[1].start) : "";
    return src.slice(0, list[0].start) + want.map((u) => parts.find((p) => p.url === u).text).join(sep) + src.slice(list[list.length - 1].end);
  }
  $("aoReset").addEventListener("click", () => { order = original.slice(); renderOrder(); });
  $("aoSave").addEventListener("click", async () => {
    if (!orderDirty() || busy.order) return;
    const want = order.map((c) => c.url);
    busy.order = true; refreshButtons(); aoOut.hidden = false; say(aoOut, "Publishing…");
    try {
      await commit(`Reorder films: ${order.slice(0, 5).map((c) => c.title).join(", ")}… (from Link Maker)`, async (read) => {
        const out = { "clips.js": reorder(await read("clips.js"), want) };
        for (const page of ["index.html", "review.html"]) {
          const h = await read(page).catch(() => null);
          if (h && /clips\.js\?v=\d+/.test(h)) out[page] = bump(h, "clips.js");
        }
        return out;
      });
      original = order.slice(); renderOrder();
      say(aoOut, "Committed ✓ — waiting for the live site…", "ok");
      const ids = want.map(ytIdOf);
      watchLive("clips.js", (t) => ids.every((id, k) => !k || t.indexOf(ids[k - 1]) < t.indexOf(id)), aoOut,
        () => say(aoOut, `Live ✓ — the reel now opens with “${order[0].title}”.`, "ok"));
    } catch (e) { say(aoOut, `⚠ Not saved — ${e.detail || e.message}. Nothing on the site changed.`, "bad"); }
    busy.order = false; refreshButtons();
  });

  /* ---------------- buttons ---------------- */
  function refreshButtons() {
    const on = !!token() && ghBox.classList.contains("ok");
    $("afPub").disabled = !on || !film || busy.film || !$("afArtist").value.trim();
    $("acPub").disabled = !on || !folder || busy.concert || !$("acArtist").value.trim() || !$("acDate").value;
    $("afPub").querySelector("span").textContent = busy.film ? "Publishing…" : "Add film to site";
    $("acPub").querySelector("span").textContent = busy.concert ? "Publishing…" : "Add concert to site";
    $("aoSave").disabled = !on || busy.order || !orderDirty(); $("aoReset").disabled = busy.order || !orderDirty();
    $("aoSave").querySelector("span").textContent = busy.order ? "Publishing…" : "Save order";
  }
  ["afTitle", "afArtist", "acArtist", "acVenue", "acDate"].forEach((id) => $(id).addEventListener("input", refreshButtons));
  const d = new Date(); $("acDate").value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  window.addEventListener("beforeunload", (e) => { if (busy.film || busy.concert || busy.order || orderDirty()) { e.preventDefault(); e.returnValue = ""; } });
  loadLists(); checkToken();
})();
