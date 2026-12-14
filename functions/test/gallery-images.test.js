"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const publicDir = path.join(root, "public");
const galleryDir = path.join(publicDir, "images", "gallery");
const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
const css = fs.readFileSync(path.join(publicDir, "pz-premium.css"), "utf8");
const galleryScript = fs.readFileSync(path.join(publicDir, "our-work-gallery.js"), "utf8");
const sizes = "(max-width: 519px) calc(100vw - 3.5rem), (max-width: 899px) calc(50vw - 2rem), (max-width: 1119px) calc(32vw - 10.67px), 348px";
const assets = [
  ["packzen-refrigerator-packing", 1199, 1312],
  ["packzen-wheelchair-packing", 1199, 1312],
  ["packzen-carton-box-packing", 1199, 1312],
  ["packzen-door-packing", 1199, 1312],
  ["packzen-glass-items-packing", 1199, 1312],
  ["packzen-projector-packing", 1254, 1254]
];

const cards = [...html.matchAll(/<article class="pz-work-card">([\s\S]*?)<\/article>/g)]
  .map(([, card]) => card);
assert.equal(cards.length, assets.length, "Gallery must contain six cards");

for (const [index, [name, width, height]] of assets.entries()) {
  const card = cards[index];
  const originalName = `${name}.png`;
  const originalPath = path.join(galleryDir, originalName);
  const originalSize = fs.statSync(originalPath).size;
  const srcset = `images/gallery/${name}-480.webp 480w, images/gallery/${name}-800.webp 800w`;

  assert.ok(card.includes(`data-work-index="${index}"`), `${name}: card index`);
  assert.ok(card.includes(`<source type="image/webp" srcset="${srcset}" sizes="${sizes}">`), `${name}: responsive WebP source`);
  assert.ok(card.includes(`<img src="images/gallery/${originalName}" width="${width}" height="${height}"`), `${name}: dimensioned PNG fallback`);
  assert.ok(/loading="lazy" decoding="async"/.test(card), `${name}: preserve lazy loading and async decoding`);
  assert.ok(fs.existsSync(originalPath), `${name}: preserve original image`);

  for (const targetWidth of [480, 800]) {
    const variantName = `${name}-${targetWidth}.webp`;
    const variantPath = path.join(galleryDir, variantName);
    const bytes = fs.readFileSync(variantPath);
    assert.equal(bytes.toString("ascii", 0, 4), "RIFF", `${variantName}: RIFF signature`);
    assert.equal(bytes.toString("ascii", 8, 12), "WEBP", `${variantName}: WebP signature`);
    assert.equal(bytes.readUInt32LE(4) + 8, bytes.length, `${variantName}: complete RIFF payload`);
    assert.ok(bytes.length < originalSize * 0.1, `${variantName}: thumbnail is substantially smaller than the original`);
  }

  assert.ok(galleryScript.includes(`src: "images/gallery/${originalName}"`), `${name}: lightbox retains full-resolution image`);
  console.log(`PASS ${name}: responsive thumbnails, preserved source, and lazy image markup`);
}

assert.ok(html.includes('id="pzLbImg" src="images/gallery/packzen-refrigerator-packing.png"'), "Lightbox image starts with a full-resolution PNG");
assert.ok(/\.pz-work-thumb picture\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*background:/s.test(css), "Picture element fills the reserved frame and provides a loading placeholder");
assert.ok(/\.pz-work-thumb\s*\{[^}]*aspect-ratio:\s*11\s*\/\s*12/s.test(css), "Gallery frame reserves layout space before images load");
console.log(`\ngallery-images: ${assets.length} cards and ${assets.length * 2} WebP variants passed, 0 failed`);
