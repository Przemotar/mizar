// T1895 (s853) — the evidence page of `live-check-probe.mjs`: one static HTML file the owner opens
// and approves by eye. Pure (no I/O), so the page shape is unit-tested without a launcher.
//
// An item is `{ id, look, verdict, detail, wallMs, before, after, frames?, frameGapMs? }`:
// `look` is the one Polish sentence of what to look at, `before`/`after` are file names next to
// the page, `frames` an optional ordered list of frame file names played as a flipbook (plain JS,
// no encoder, no dependency).

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** "PASS" / "FAIL" / "SKIP" from a probe item's `ok` (true / false / null). */
export function verdictLabel(ok) {
  if (ok === true) return "PASS";
  if (ok === false) return "FAIL";
  return "SKIP";
}

/** Median gap in ms between consecutive frame timestamps; null for fewer than two frames. */
export function medianGap(stamps) {
  if (!Array.isArray(stamps) || stamps.length < 2) return null;
  const gaps = stamps.slice(1).map((t, i) => t - stamps[i]).sort((a, b) => a - b);
  return Math.round(gaps[Math.floor((gaps.length - 1) / 2)]);
}

function flipbook(item) {
  if (!item.frames?.length) return "";
  const gap = item.frameGapMs ?? 200;
  const list = JSON.stringify(item.frames);
  const fid = `fb-${esc(item.id)}`;
  return `
    <figure class="flip">
      <img id="${fid}" src="${esc(item.frames[0])}" alt="${esc(item.id)} ruch, klatka 1">
      <figcaption>Motion: ${item.frames.length} frames, every ~${gap} ms (played in a loop)</figcaption>
      <script>(()=>{const f=${list};let i=0;const el=document.getElementById(${JSON.stringify(fid)});
      setInterval(()=>{i=(i+1)%f.length;el.src=f[i];el.alt=${JSON.stringify(`${item.id} ruch, klatka `)}+(i+1);},${gap});})();</script>
    </figure>`;
}

/** The whole page. `meta` = `{ title, generatedAt, commit, binary, notes[] }`. */
export function renderPage(items, meta = {}) {
  const rows = items
    .map(
      (it) => `
  <section class="item">
    <h2>${esc(it.id)} <span class="v v-${verdictLabel(it.ok).toLowerCase()}">${verdictLabel(it.ok)}</span></h2>
    <p class="look">${esc(it.look)}</p>
    <p class="detail">${esc(it.detail)} · ${Math.round((it.wallMs ?? 0) / 100) / 10} s</p>
    <div class="pair">
      <figure><img src="${esc(it.before)}" alt="${esc(it.id)} przed"><figcaption>Przed</figcaption></figure>
      <figure><img src="${esc(it.after)}" alt="${esc(it.id)} po"><figcaption>Po</figcaption></figure>
    </div>${flipbook(it)}
  </section>`,
    )
    .join("\n");
  const notes = (meta.notes ?? []).map((n) => `<li>${esc(n)}</li>`).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${esc(meta.title ?? "Launcher: live check")}</title>
<style>
  body{margin:0;padding:24px 32px;background:#0f1216;color:#d8dee6;font:14px/1.5 system-ui,sans-serif}
  h1{font-size:18px;margin:0 0 4px} .meta{color:#8a96a3;font-size:12px;margin:0 0 20px}
  .item{border-top:1px solid #26303a;padding:18px 0}
  h2{font-size:15px;margin:0 0 6px} .look{margin:0 0 4px;font-size:15px} .detail{margin:0 0 12px;color:#8a96a3;font-size:12px}
  .v{font-size:11px;padding:1px 6px;border-radius:4px;margin-left:6px;vertical-align:middle}
  .v-pass{background:#1d3b2a;color:#7fd6a0} .v-fail{background:#44201f;color:#f09a92} .v-skip{background:#2a2f36;color:#aab4bf}
  .pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}
  figure{margin:0} img{width:100%;border:1px solid #26303a;border-radius:6px;display:block}
  figcaption{color:#8a96a3;font-size:12px;margin-top:4px} .flip{margin-top:12px;max-width:50%}
  ul{color:#8a96a3;font-size:12px}
</style></head><body>
<h1>${esc(meta.title ?? "Launcher: live check")}</h1>
<p class="meta">${esc(meta.generatedAt ?? "")} · commit ${esc(meta.commit ?? "?")} · ${esc(meta.binary ?? "")}</p>
${rows}
${notes ? `<section class="item"><h2>Uwagi</h2><ul>${notes}</ul></section>` : ""}
</body></html>
`;
}
