/* ============================================================
   RAW PREVIEW — show a Canon .CR3 in the delivery page without downloading it.
   Drive makes no thumbnail for CR3, so the client saw only a file name. But every CR3 carries
   a finished 1620×1080 JPEG preview near its start:
     ftyp · moov (Canon CMT1 = TIFF IFD0, holds Orientation) · uuid XMP · uuid eaf42b5e… → PRVW → JPEG · mdat (the raw data)
   One Range request (~640 KB, a second one only if the preview runs past it) instead of 20–50 MB.
   Vertical shots are stored sideways (Orientation 6 / 8) — they're turned upright on a canvas.
   Results go to Cache Storage, so a client reopening the link doesn't fetch them again.
   window.cnRawPreview(url, fileId) → Promise<objectURL>;  window.cnIsRaw(name) → true for .cr3
   ============================================================ */
(function () {
  "use strict";
  const FIRST = 640 * 1024, MAX_PAR = 3, CACHE = "cn-raw-preview-v1";
  const PRVW_UUID = "eaf42b5e1c984b88b9fbb7dc406e4d16";
  const done = new Map();          // fileId -> Promise<objectURL>
  let active = 0; const queue = [];

  const hex = (b, o, n) => Array.from(b.subarray(o, o + n), (x) => x.toString(16).padStart(2, "0")).join("");
  const str = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
  const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

  async function range(url, from, to) {
    const r = await fetch(url, { headers: { Range: `bytes=${from}-${to}` } });
    if (!(r.ok || r.status === 206)) throw new Error("drive " + r.status);
    return new Uint8Array(await r.arrayBuffer());
  }

  // Orientation from the Canon CMT1 box (a little TIFF header + IFD0); 1 if anything looks off
  function orientation(b) {
    for (let i = 0; i < Math.min(b.length - 16, 4096); i++) {
      if (b[i] !== 0x43 || str(b, i, 4) !== "CMT1") continue;
      const t = i + 4, le = str(b, t, 2) === "II";
      const r16 = (o) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
      const r32 = (o) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : u32(b, o));
      const ifd = t + r32(t + 4), n = r16(ifd);
      if (ifd + 2 + n * 12 > b.length || n > 200) return 1;
      for (let k = 0; k < n; k++) { const e = ifd + 2 + k * 12; if (r16(e) === 0x112) return r16(e + 8) || 1; }
      return 1;
    }
    return 1;
  }

  async function extract(url) {
    let b = await range(url, 0, FIRST - 1);
    if (str(b, 4, 8) !== "ftypcrx ") throw new Error("not a CR3");
    const orient = orientation(b);
    // walk the top-level boxes to the preview's uuid box
    let o = 0, at = -1, len = 0;
    while (o + 32 <= b.length) {
      let size = u32(b, o); const type = str(b, o + 4, 4); let h = 8;
      if (size === 1) { size = u32(b, o + 8) * 2 ** 32 + u32(b, o + 12); h = 16; }
      if (size < 8) break;
      if (type === "uuid" && hex(b, o + h, 16) === PRVW_UUID) { at = o; len = size; break; }
      if (type === "mdat") break;
      o += size;
    }
    if (at < 0) throw new Error("no preview box");
    if (at + len > b.length) {                                  // preview runs past the first read — fetch the rest
      const more = await range(url, b.length, at + len - 1), all = new Uint8Array(at + len);
      all.set(b); all.set(more, b.length); b = all;
    }
    // inside: PRVW box, then the JPEG (size at PRVW+16, data at PRVW+20) — trust the markers, not the offsets
    let p = at; while (p < at + len - 4 && str(b, p, 4) !== "PRVW") p++;
    let soi = p; while (soi < at + len - 3 && !(b[soi] === 0xff && b[soi + 1] === 0xd8 && b[soi + 2] === 0xff)) soi++;
    if (soi >= at + len - 3) throw new Error("no JPEG");
    const jl = u32(b, p + 16), end = jl > 1000 && soi + jl <= at + len ? soi + jl : at + len;
    let blob = new Blob([b.subarray(soi, end)], { type: "image/jpeg" });
    if (orient === 6 || orient === 8 || orient === 3) blob = await upright(blob, orient);
    return blob;
  }

  async function upright(blob, orient) {
    const bmp = await createImageBitmap(blob);   // the preview JPEG has no EXIF of its own, so nothing turns it twice
    const side = orient !== 3, c = document.createElement("canvas");
    c.width = side ? bmp.height : bmp.width; c.height = side ? bmp.width : bmp.height;
    const x = c.getContext("2d");
    x.translate(c.width / 2, c.height / 2);
    x.rotate(orient === 6 ? Math.PI / 2 : orient === 8 ? -Math.PI / 2 : Math.PI);
    x.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
    bmp.close && bmp.close();
    return new Promise((r) => c.toBlob((out) => r(out || blob), "image/jpeg", 0.9));
  }

  async function cached(fileId, make) {
    const key = new Request("https://cn-raw-preview/" + fileId);
    let store = null;
    try { store = await caches.open(CACHE); const hit = await store.match(key); if (hit) return hit.blob(); } catch {}
    const blob = await make();
    try { if (store) await store.put(key, new Response(blob, { headers: { "Content-Type": "image/jpeg" } })); } catch {}
    return blob;
  }

  function pump() {
    while (active < MAX_PAR && queue.length) {
      const job = queue.shift(); active++;
      job().finally(() => { active--; pump(); });
    }
  }

  window.cnIsRaw = (name) => /\.cr3$/i.test(name || "");
  window.cnRawPreview = (url, fileId) => {
    if (!done.has(fileId)) done.set(fileId, new Promise((resolve, reject) => {
      queue.push(() => cached(fileId, () => extract(url)).then((blob) => resolve(URL.createObjectURL(blob)), (e) => { done.delete(fileId); reject(e); }));
      pump();
    }));
    return done.get(fileId);
  };
})();
