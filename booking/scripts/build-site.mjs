// Copies the public website (repo root) plus the booking pages into ./.site for the Worker.
// Only an explicit allowlist is published, so docs, configs and git data never go online.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIconsScript, checkIconNames } from "./icons.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bookingDir = join(here, "..");
const siteRoot = join(bookingDir, "..");
const out = join(bookingDir, ".site");

const ROOT_FILES = [
  "index.html",
  "site.css",
  "robots.txt",
  "sitemap.xml",
  "site.webmanifest",
  "favicon.ico",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "apple-touch-icon.png",
  "android-chrome-192x192.png",
  "android-chrome-512x512.png",
  "berger-logo.svg",
  "lisa-vector.svg",
];
const ROOT_PATTERNS = [/^Lisa.*\.(avif|webp)$/];

if (existsSync(out)) rmSync(out, { recursive: true });
mkdirSync(out, { recursive: true });
for (const file of readdirSync(siteRoot)) {
  if (ROOT_FILES.includes(file) || ROOT_PATTERNS.some((re) => re.test(file))) {
    cpSync(join(siteRoot, file), join(out, file));
  }
}
// Self-hosted web fonts
cpSync(join(siteRoot, "fonts"), join(out, "fonts"), { recursive: true });
// Booking front-end files (booking.js, booking.css, admin.html, termin.html, …)
cpSync(join(bookingDir, "public"), out, { recursive: true });
// Icon subset (replaces the Lucide CDN); fails if a page uses an icon that is not in the subset
checkIconNames(
  readdirSync(out).filter((f) => /\.(html|js)$/.test(f)).map((f) => readFileSync(join(out, f), "utf8")),
);
writeFileSync(join(out, "icons.js"), buildIconsScript());

// Every local stylesheet, script and image a page loads gets "?v=<hash of its content>". The Worker
// lets browsers keep such addresses for a year (assetCacheControl in src/index.ts). When a file
// changes, its address changes with it, so nobody is left with a stale copy and no version number
// has to be raised by hand. Fonts are left out: the stylesheet loads them by their plain path.
const contentHash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 10);
for (const page of readdirSync(out).filter((f) => f.endsWith(".html"))) {
  const html = readFileSync(join(out, page), "utf8").replace(
    /\b(src|href|data-css)="([^"?#:]+\.(?:css|js|svg|avif|webp|png))(?:\?v=[^"]*)?"/g,
    (match, attr, ref) => {
      const file = join(out, decodeURI(ref));
      return existsSync(file) ? `${attr}="${ref}?v=${contentHash(file)}"` : match;
    },
  );
  // Same for the photo sizes in srcset="photo-480.avif 480w, …"
  writeFileSync(join(out, page), html.replace(/\bsrcset="([^"]+)"/g, (_, list) =>
    `srcset="${list.split(",").map((entry) => {
      const [ref, size] = entry.trim().split(/\s+/);
      const file = join(out, ref); // a missing photo size stops the build
      return `${ref}?v=${contentHash(file)} ${size}`;
    }).join(", ")}"`));
}
console.log("Site built into", out);
