// 🖼️ SETU poster sync — Firebase (admin uploads) → GitHub Pages (केंद्रांना Firestore reads 0).
// GitHub Action दर ~10 मिनिटांनी चालवते. नवीन चित्रं site/img मध्ये, thumbnail site/th मध्ये, यादी site/posters.json.
// जुनी चित्रं कधीच काढत नाही.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const FEED = "https://us-central1-setu-billing-6a469.cloudfunctions.net/posterFeed";
const SITE = "site";
const out = (k, v) => { if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); };

async function get(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": "setu-poster-sync" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r;
    } catch (e) { if (i >= tries) throw e; await new Promise(r => setTimeout(r, 1500 * i)); }
  }
}
const extOf = (ct, url) => {
  if (/png/i.test(ct)) return "png";
  if (/webp/i.test(ct)) return "webp";
  if (/jpe?g/i.test(ct)) return "jpg";
  const m = decodeURIComponent(url).match(/\.(png|jpe?g|webp)(\?|$)/i);
  return m ? m[1].toLowerCase().replace("jpeg", "jpg") : "jpg";
};

const feed = await (await get(FEED)).json();
if (!feed || feed.ok !== true || !Array.isArray(feed.posters)) throw new Error("bad feed");

const prevPath = path.join(SITE, "posters.json");
const prev = fs.existsSync(prevPath) ? JSON.parse(fs.readFileSync(prevPath, "utf8")) : { posters: [] };
const prevById = new Map((prev.posters || []).map(p => [p.id, p]));
let added = 0, failed = 0;
const list = [];
for (const p of feed.posters) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(p.id)) continue;
  let img = prevById.get(p.id)?.img;
  if (!img || !fs.existsSync(path.join(SITE, img))) {
    try {
      const r = await get(p.imageUrl);
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length || buf.length > 15 * 1024 * 1024) throw new Error("size " + buf.length);
      await sharp(buf).metadata();                      // खरंच चित्र आहे ना
      img = `img/${p.id}.${extOf(r.headers.get("content-type") || "", p.imageUrl)}`;
      fs.writeFileSync(path.join(SITE, img), buf);
      added++;
    } catch (e) { console.warn("skip", p.id, e.message); failed++; continue; }
  }
  const th = `th/${p.id}.jpg`;
  if (!fs.existsSync(path.join(SITE, th))) {
    try {
      await sharp(fs.readFileSync(path.join(SITE, img))).rotate().resize({ width: 360, withoutEnlargement: true })
        .flatten({ background: "#ffffff" }).jpeg({ quality: 72, mozjpeg: true }).toFile(path.join(SITE, th));
    } catch (e) { console.warn("thumb", p.id, e.message); }
  }
  list.push({ id: p.id, title: p.title, category: p.category, createdAt: p.createdAt,
    startDate: p.startDate, endDate: p.endDate, active: p.active, img,
    th: fs.existsSync(path.join(SITE, th)) ? th : img });
}
const body = { v: 1, categories: feed.categories || [], posters: list };
const same = JSON.stringify({ v: prev.v, categories: prev.categories, posters: prev.posters }) === JSON.stringify(body);
if (!same) fs.writeFileSync(prevPath, JSON.stringify({ ...body, builtAt: Date.now() }));
console.log(`posters=${list.length} added=${added} failed=${failed} changed=${!same}`);
out("changed", same ? "false" : "true");
