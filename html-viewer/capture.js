#!/usr/bin/env node
// Chụp #stage của một file HTML tại các mốc giây, ra PNG 1920x1080.
//
// Dùng:    node capture.js <file.html> <giây> [<giây> ...] [--out <thư mục>]
// Ví dụ:   node capture.js sample.html 0 1.5 3
//
// Trang phải có phần tử #stage và hàm window.renderAt(giây) (được phép trả về Promise).

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { chromium } = require('playwright');

const WIDTH = 1920;
const HEIGHT = 1080;
const USAGE = 'Dùng: node capture.js <file.html> <giây> [<giây> ...] [--out <thư mục>]';

function parseArgs(argv) {
  const args = [...argv];
  let outDir = null;
  const i = args.indexOf('--out');
  if (i !== -1) {
    outDir = args[i + 1];
    if (!outDir) throw new Error(USAGE);
    args.splice(i, 2);
  }
  const [file, ...rest] = args;
  const times = rest.join(',').split(',').filter((s) => s.trim() !== '').map(Number);
  if (!file || times.length === 0 || times.some((t) => !Number.isFinite(t) || t < 0)) {
    throw new Error(USAGE);
  }
  if (!fs.existsSync(file)) throw new Error(`Không thấy file: ${file}`);
  const name = path.basename(file, path.extname(file));
  return { file: path.resolve(file), times, outDir: path.resolve(outDir || path.join(__dirname, 'out', name)) };
}

async function main() {
  const { file, times, outDir } = parseArgs(process.argv.slice(2));
  fs.mkdirSync(outDir, { recursive: true });

  const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY } : undefined;
  const browser = await chromium.launch({ proxy });
  const warnings = [];
  try {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => warnings.push(`lỗi JS: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && warnings.push(`console: ${m.text()}`));
    page.on('requestfailed', (r) => warnings.push(`không tải được: ${r.url()} (${r.failure().errorText})`));
    page.on('response', (r) => r.status() >= 400 && warnings.push(`HTTP ${r.status()}: ${r.url()}`));

    await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
    if (!(await page.evaluate(() => typeof window.renderAt === 'function'))) {
      throw new Error('Trang không có window.renderAt');
    }
    const stage = page.locator('#stage');
    if ((await stage.count()) !== 1) throw new Error('Trang phải có đúng một #stage');

    // ẩn mọi thứ nằm ngoài #stage (thanh gợi ý, đồng hồ...) để không đè vào ảnh
    await stage.evaluate((el) => {
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        for (const sib of n.parentElement.children) {
          if (sib !== n) sib.style.setProperty('visibility', 'hidden', 'important');
        }
      }
    });

    for (const t of times) {
      await page.evaluate(async (sec) => {
        await window.renderAt(sec);
        await document.fonts.ready;
        // chờ hai frame để trình duyệt vẽ xong
        await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
      }, t);

      const box = await stage.boundingBox();
      if (!box) throw new Error(`#stage bị ẩn tại giây ${t}`);
      if (Math.round(box.width) !== WIDTH || Math.round(box.height) !== HEIGHT) {
        warnings.push(`giây ${t}: #stage là ${box.width}x${box.height}, không phải ${WIDTH}x${HEIGHT}`);
      }
      const out = path.join(outDir, `t${t.toFixed(3)}.png`);
      await stage.screenshot({ path: out });
      console.log(out);
    }

    const badFonts = await page.evaluate(() =>
      [...document.fonts].filter((f) => f.status === 'error').map((f) => `${f.family} ${f.weight}`));
    for (const f of badFonts) warnings.push(`font lỗi: ${f}`);
  } finally {
    await browser.close();
    for (const w of new Set(warnings)) console.error(`CẢNH BÁO ${w}`);
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
