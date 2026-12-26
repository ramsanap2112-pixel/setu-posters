// 🖼️ SETU poster sync — Firebase (admin uploads) → GitHub Pages (केंद्रांना Firestore reads 0).
// GitHub Action दर ~10 मिनिटांनी चालवते. नवीन चित्रं site/img मध्ये, thumbnail site/th मध्ये, यादी site/posters.json.
// जुनी चित्रं ठेवतो — फक्त Firebase मधून कायमचे गेलेले Festival posters (सणानंतर 2 दिवस) ची चित्रं काढतो (2026-12-26).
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
    startDate: p.startDate, endDate: p.endDate, active: p.active, img, ...(p.group ? { group: p.group } : {}),
    th: fs.existsSync(path.join(SITE, th)) ? th : img });
}
/* 🎬 Videos (2026-12-18) — site/vid/<id>.mp4 + site/vth/<id>.jpg. 12 MB पेक्षा मोठा नाही, फक्त mp4. */
const vids = [];
fs.mkdirSync(path.join(SITE, "vid"), { recursive: true });
fs.mkdirSync(path.join(SITE, "vth"), { recursive: true });
for (const v of (Array.isArray(feed.videos) ? feed.videos : [])) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(v.id)) continue;
  const file = `vid/${v.id}.mp4`;
  if (!fs.existsSync(path.join(SITE, file))) {
    try {
      const buf = Buffer.from(await (await get(v.videoUrl)).arrayBuffer());
      if (!buf.length || buf.length > 12 * 1024 * 1024) throw new Error("size " + buf.length);
      if (buf.toString("ascii", 4, 8) !== "ftyp") throw new Error("not mp4");
      fs.writeFileSync(path.join(SITE, file), buf);
      added++;
    } catch (e) { console.warn("skip video", v.id, e.message); failed++; continue; }
  }
  const th = `vth/${v.id}.jpg`;
  if (!fs.existsSync(path.join(SITE, th)) && v.thumbUrl) {
    try {
      const tb = Buffer.from(await (await get(v.thumbUrl)).arrayBuffer());
      await sharp(tb).resize({ width: 360, withoutEnlargement: true }).jpeg({ quality: 72, mozjpeg: true }).toFile(path.join(SITE, th));
    } catch (e) { console.warn("vthumb", v.id, e.message); }
  }
  vids.push({ id: v.id, title: v.title, category: v.category, createdAt: v.createdAt,
    startDate: v.startDate, endDate: v.endDate, active: v.active, file, ...(v.group ? { group: v.group } : {}),
    th: fs.existsSync(path.join(SITE, th)) ? th : "", dur: v.dur || 0, w: v.w || 0, h: v.h || 0,
    kb: Math.ceil(fs.statSync(path.join(SITE, file)).size / 1024) });
}

/* 🧹 2026-12-26: Firebase ने कायमचे काढलेले Festival posters (functions posterFestCleanup) — त्यांची
   site/img + site/th चित्रं पण काढा, म्हणजे Pages ची जागा वाढत नाही. सुरक्षितता: फक्त मागच्या यादीत
   Festival category असलेले आणि आता feed मध्ये नसलेले; feed रिकामा/तुटका वाटला किंवा एकदम खूप जात असतील तर काहीच नाही. */
let pruned = 0;
{
  const now = new Set(feed.posters.map(p => p.id));
  const gone = (prev.posters || []).filter(p => !now.has(p.id) && /festival|सण|उत्सव/i.test(String(p.category || "")));
  const safe = feed.posters.length >= 20 && gone.length <= Math.max(50, Math.floor((prev.posters || []).length * 0.6));
  if (gone.length && !safe) console.warn("prune skipped (safety)", gone.length, feed.posters.length);
  if (safe) for (const p of gone) {
    for (const rel of [p.img, p.th]) {
      if (!rel || !/^(img|th)\/[A-Za-z0-9_-]{1,80}\.(jpg|jpeg|png|webp)$/.test(rel)) continue;
      const fp = path.join(SITE, rel);
      if (fs.existsSync(fp)) { fs.unlinkSync(fp); pruned++; }
    }
  }
}
const body = { v: 1, categories: feed.categories || [], posters: list, videos: vids };
const same = JSON.stringify({ v: prev.v, categories: prev.categories, posters: prev.posters, videos: prev.videos || [] }) === JSON.stringify(body);
if (!same) fs.writeFileSync(prevPath, JSON.stringify({ ...body, builtAt: Date.now() }));
console.log(`posters=${list.length} videos=${vids.length} added=${added} failed=${failed} pruned=${pruned} changed=${!same}`);
out("changed", same ? "false" : "true");
