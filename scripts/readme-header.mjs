#!/usr/bin/env node
// Generates the README header: the n8n and Resend logos side by side, as a
// partner lockup, in two versions.
//
//   pnpm readme:header
//
// .github/media/header-light.png  dark logos, for light pages (and npm)
// .github/media/header-dark.png   light logos, for GitHub's dark theme
//
// Each version is laid out as an SVG, then rendered to PNG with resvg, so
// every Markdown viewer shows the same image.
//
// The lockup follows n8n's logo rules (https://guidelines.n8n.design/logo):
// - the n8n logo comes first, then a plus, then the partner's logo;
// - the plus is half as tall and as wide as the n8n symbol;
// - the partner's logo is as tall as the n8n wordmark, with the same gap on
//   either side of the plus as in n8n's own partner lockup example;
// - the lockup keeps clear space as tall as the symbol on every side. That
//   space is part of the image, so nothing on the page can crowd it.
//
// The logos come from unchanged copies of the official files, kept in
// .github/media/brand:
//   https://guidelines.n8n.design/downloads/logo/lockup/n8n-logo-black-accent.svg
//   https://guidelines.n8n.design/downloads/logo/lockup/n8n-logo-white-accent.svg
//   https://cdn.resend.com/brand/resend-wordmark-black.svg
//   https://cdn.resend.com/brand/resend-wordmark-white.svg
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const MEDIA_DIR = fileURLToPath(new URL('../.github/media/', import.meta.url));

// Sizes are in the units of the n8n logo files, which are 480 by 96: the
// symbol takes their full height, and the wordmark the middle 76.
const SYMBOL = 96;
const WORDMARK = 76;
const PLUS = SYMBOL / 2;
// The plus's line width and the gap on either side of it, measured from
// n8n's partner lockup example.
const PLUS_LINE = SYMBOL / 28;
const GAP = (SYMBOL * 4) / 7;
const CLEAR_SPACE = SYMBOL;

/** The PNGs' width in pixels: sharp on high-density screens. */
const PNG_WIDTH = 2400;

// The plus takes the n8n wordmark's color.
const VERSIONS = {
  light: {
    n8n: 'n8n-logo-black-accent.svg',
    resend: 'resend-wordmark-black.svg',
    plus: '#191919',
  },
  dark: {
    n8n: 'n8n-logo-white-accent.svg',
    resend: 'resend-wordmark-white.svg',
    plus: '#FAFAFA',
  },
};

/** Rounds a coordinate to two decimals, to keep the SVG short. */
const round = (value) => Number(value.toFixed(2));

/**
 * A logo file drawn at the given height with its top left corner at (x, y),
 * as a nested <svg>, and the width it takes.
 */
function logo(file, x, y, height) {
  const svg = readFileSync(join(MEDIA_DIR, 'brand', file), 'utf8');
  const [w, h] = svg
    .match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/)
    .slice(1)
    .map(Number);
  const width = (height * w) / h;
  // The n8n files draw their symbol twice: in the wordmark's color, then in
  // pink on top. The hidden copy shows as a dark edge around the pink, so a
  // path that is drawn again later is left out. The clip groups around the
  // two only trim to the symbol's own box, so they are left out too.
  const paths = svg.match(/<path [^>]*\/>/g);
  const d = (path) => path.match(/ d="([^"]*)"/)[1];
  const shown = paths.filter(
    (path, i) => !paths.slice(i + 1).some((later) => d(later) === d(path)),
  );
  const box = `x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}"`;
  return {
    width,
    svg: `<svg ${box} viewBox="0 0 ${w} ${h}">\n${shown.join('\n')}\n</svg>`,
  };
}

/** One version of the header, as an SVG document. */
function header({ n8n, resend, plus }) {
  const height = CLEAR_SPACE + SYMBOL + CLEAR_SPACE;
  const middle = height / 2;
  let x = CLEAR_SPACE;

  const n8nLogo = logo(n8n, x, CLEAR_SPACE, SYMBOL);
  x += n8nLogo.width + GAP;

  const bar = (left, top, width, height) =>
    `<rect x="${round(left)}" y="${round(top)}" width="${round(width)}" height="${round(height)}" fill="${plus}"/>`;
  const plusSign = [
    bar(x, middle - PLUS_LINE / 2, PLUS, PLUS_LINE),
    bar(x + PLUS / 2 - PLUS_LINE / 2, middle - PLUS / 2, PLUS_LINE, PLUS),
  ].join('\n');
  x += PLUS + GAP;

  const resendLogo = logo(resend, x, middle - WORDMARK / 2, WORDMARK);
  x += resendLogo.width + CLEAR_SPACE;

  const size = `width="${round(x)}" height="${height}"`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" ${size} viewBox="0 0 ${round(x)} ${height}">`,
    n8nLogo.svg,
    plusSign,
    resendLogo.svg,
    '</svg>',
  ].join('\n');
}

for (const [name, version] of Object.entries(VERSIONS)) {
  const file = join(MEDIA_DIR, `header-${name}.png`);
  const png = new Resvg(header(version), {
    fitTo: { mode: 'width', value: PNG_WIDTH },
    // The header has no text, so it needs no fonts.
    font: { loadSystemFonts: false },
  })
    .render()
    .asPng();
  writeFileSync(file, png);
  console.log(`wrote ${file}`);
}
