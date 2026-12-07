import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, Scrollbar, ScrollHandle } from "gpui-base";
import {
  appHome,
  checking,
  exec,
  machines,
  nextCommand,
  pickFiles,
  props,
  settings,
  spaces,
  theme,
  watchFolder,
  window,
} from "herdr";
import * as fs from "fs/promises";

const ZOOM_STEPS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0];
const PAGE_GAP = 16;
const PAD_X = 16;
const MAX_CONCURRENT_RENDERS = 2;

const REV_STATE = (globalThis[Symbol.for("herdr.pdfViewer.revState")] ??= {
  seq: 0,
  activeByFolder: new Map(), // folderId -> Map<rev, refCount>
});

function nextRev() {
  REV_STATE.seq += 1;
  return `${Date.now().toString(36)}_${REV_STATE.seq}`;
}

function retainRev(folderId, rev) {
  if (!folderId || !rev) return;
  let counts = REV_STATE.activeByFolder.get(folderId);
  if (!counts) {
    counts = new Map();
    REV_STATE.activeByFolder.set(folderId, counts);
  }
  counts.set(rev, (counts.get(rev) || 0) + 1);
}

function releaseRev(folderId, rev) {
  if (!folderId || !rev) return;
  const counts = REV_STATE.activeByFolder.get(folderId);
  if (!counts) return;
  const next = (counts.get(rev) || 0) - 1;
  if (next <= 0) counts.delete(rev);
  else counts.set(rev, next);
  if (counts.size === 0) REV_STATE.activeByFolder.delete(folderId);
}

async function pruneCacheFolder(cacheAbs, folderId) {
  if (!cacheAbs || !folderId) return;
  try {
    const entries = await fs.readdir(cacheAbs);
    const active = REV_STATE.activeByFolder.get(folderId);
    const sep = cacheAbs.includes("\\") ? "\\" : "/";
    for (const name of entries) {
      const m = name.match(/^p\d+-d\d+-v([A-Za-z0-9_-]+)\.(?:png|jpg)$/i);
      if (!m) continue;
      if (active && active.has(m[1])) continue;
      await fs.unlink(`${cacheAbs}${sep}${name}`).catch(() => {});
    }
  } catch {
    // Folder may not exist yet or file is temporarily in use
  }
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function baseName(p) {
  if (!p) return "";
  const parts = String(p).split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

function dirName(p) {
  if (!p) return null;
  const idx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  if (idx <= 0) return null;
  if (idx === 2 && p[1] === ":") return p.slice(0, 3);
  return p.slice(0, idx);
}

function normalizeForCompare(p) {
  return String(p || "")
    .replace(/^\\\\\?\\/, "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

function decodeBase64(b64) {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const lookup = new Uint8Array(256);
  for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i;
  let pad = 0;
  if (clean.endsWith("==")) pad = 2;
  else if (clean.endsWith("=")) pad = 1;
  const len = (clean.length * 3) / 4 - pad;
  const out = new Uint8Array(len);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = lookup[clean.charCodeAt(i)];
    const b = lookup[clean.charCodeAt(i + 1)];
    const c = lookup[clean.charCodeAt(i + 2)];
    const d = lookup[clean.charCodeAt(i + 3)];
    out[p++] = (a << 2) | (b >> 4);
    if (p < len) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (p < len) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

function parsePdfInfo(stdout) {
  let pages = 0;
  let title = "";
  let defaultSize = { w: 595, h: 842 };
  const pageSizes = new Map();
  const pageRots = new Map();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    const pagesMatch = line.match(/^Pages:\s+(\d+)/i);
    if (pagesMatch) {
      pages = parseInt(pagesMatch[1], 10);
      continue;
    }
    const titleMatch = line.match(/^Title:\s+(.+)/i);
    if (titleMatch) {
      title = titleMatch[1].trim();
      continue;
    }
    const singleSize = line.match(/^Page size:\s+([\d.]+)\s*x\s*([\d.]+)\s*pts/i);
    if (singleSize) {
      defaultSize = { w: parseFloat(singleSize[1]) || 595, h: parseFloat(singleSize[2]) || 842 };
      continue;
    }
    const singleRot = line.match(/^Page rot:\s+(-?\d+)/i);
    if (singleRot) {
      const rot = ((parseInt(singleRot[1], 10) % 360) + 360) % 360;
      if (rot === 90 || rot === 270) {
        defaultSize = { w: defaultSize.h, h: defaultSize.w };
      }
      continue;
    }
    const pageSizeMatch = line.match(/^Page\s+(\d+)\s+size:\s+([\d.]+)\s*x\s*([\d.]+)\s*pts/i);
    if (pageSizeMatch) {
      const n = parseInt(pageSizeMatch[1], 10);
      pageSizes.set(n, { w: parseFloat(pageSizeMatch[2]) || 595, h: parseFloat(pageSizeMatch[3]) || 842 });
      continue;
    }
    const pageRotMatch = line.match(/^Page\s+(\d+)\s+rot:\s+(-?\d+)/i);
    if (pageRotMatch) {
      const n = parseInt(pageRotMatch[1], 10);
      pageRots.set(n, ((parseInt(pageRotMatch[2], 10) % 360) + 360) % 360);
    }
  }

  for (const [n, rot] of pageRots) {
    if ((rot === 90 || rot === 270) && pageSizes.has(n)) {
      const s = pageSizes.get(n);
      pageSizes.set(n, { w: s.h, h: s.w });
    }
  }

  return { pages, title, defaultSize, pageSizes };
}

function resolveMachine(name) {
  if (!name || checking()) return null;
  try {
    const list = machines();
    if (Array.isArray(list) && list.some((m) => m.name === name)) return name;
  } catch {}
  return null;
}

export default class PdfViewer extends View {
  init(initialProps, cx) {
    this.focusHandle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.paneSize = { width: 720, height: 800 };

    const p = props() || initialProps || {};
    const activeMachine = !checking() ? (spaces().find((s) => s.active)?.machine ?? null) : null;
    this.file = p.file || null;
    const rawMachine = p.machine !== undefined ? p.machine : (this.file ? null : activeMachine);
    this.machine = resolveMachine(rawMachine);
    this.page = Math.max(1, Number(p.page) || 1);
    this.initialScrollPending = this.page > 1;
    this.pageCount = 0;
    this.docTitle = "";
    this.defaultSize = { w: 595, h: 842 };
    this.pageSizes = new Map();

    // Zoom: "fit" (fit width), "page" (fit whole page), or "custom" (zoomFactor * fit width)
    const initZoom = Number(p.zoom);
    if (initZoom > 0 && initZoom !== 1) {
      this.zoomMode = "custom";
      this.zoomFactor = Math.min(3.0, Math.max(0.5, initZoom));
    } else {
      this.zoomMode = "fit";
      this.zoomFactor = 1.0;
    }

    // Render state
    this.docGen = 0;
    this.watchGen = 0;
    this.cacheId = null;
    this.rev = "";
    this.fallbackRev = "";
    this.rendered = new Map(); // key `${page}:${dpi}:${rev}` -> relative image path
    this.fallbackImages = new Map(); // page -> last rendered relative image path (avoids flicker on reload/zoom)
    this.inFlight = new Set(); // active render keys
    this.activeRenders = 0;
    this.desiredPages = [];
    this.visibleRange = { start: 1, end: 1 };
    this.loadingDoc = false;
    this.slowLoad = false;
    this.error = null;

    // Scroll tracking state
    this.lastScrollY = -1;
    this.programmaticScrollUntil = 0;

    // Page jump input & path input
    this.editingPage = false;
    this.pageInput = null;
    this.editingPath = false;
    this.pathInput = null;

    // File watcher
    this.folderWatch = null;

    if (checking()) return;

    // Listen for focus / mod commands
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") {
          this.focusHandle.focus();
        } else if (cmd === "reload") {
          this.reloadDocument(cx);
        } else if (cmd === "next") {
          this.goToPage(this.page + 1, cx);
        } else if (cmd === "prev") {
          this.goToPage(this.page - 1, cx);
        }
        cx.notify();
      }
    });

    // Sync visible pages & current page number as the user continuously scrolls
    cx.timer.every(140, (cx) => this.syncFromScroll(cx));

    if (this.file) {
      this.openFile(this.file, this.machine, this.page, cx);
    }
  }

  async close() {
    this.watchGen += 1;
    this.docGen += 1;
    this.folderWatch?.cancel?.();
    this.folderWatch = null;
    this.pageInput?.release?.();
    this.pageInput = null;
    this.pathInput?.release?.();
    this.pathInput = null;
    this.scroll?.release?.();
    this.scroll = null;

    const prevId = this.cacheId;
    const prevAbs = this.file ? this.cacheFolderAbs() : null;
    releaseRev(prevId, this.rev);
    releaseRev(prevId, this.fallbackRev);
    this.rev = "";
    this.fallbackRev = "";
    this.cacheId = null;
    if (prevAbs && prevId) {
      await pruneCacheFolder(prevAbs, prevId);
    }
  }

  targetDpi() {
    const appZoom = Number(settings()?.zoom) || 1;
    const effective = this.zoomFactor * appZoom;
    if (effective <= 1.15) return 150;
    if (effective <= 1.85) return 225;
    return 300;
  }

  cacheFolderId() {
    return hashString(`${this.machine ?? "local"}::${this.file ?? ""}`);
  }

  cacheFolderRel() {
    return `data/pdf-viewer/${this.cacheFolderId()}`;
  }

  cacheFolderAbs() {
    const root = appHome().replace(/[\\/]+$/, "");
    const sep = root.includes("\\") ? "\\" : "/";
    return `${root}${sep}data${sep}pdf-viewer${sep}${this.cacheFolderId()}`;
  }

  pageDimensions(pageNum) {
    return this.pageSizes.get(pageNum) || this.defaultSize || { w: 595, h: 842 };
  }

  viewportMetrics() {
    const appZoom = Number(settings()?.zoom) || 1;
    const vpW = Math.max(240, Math.floor((this.paneSize.width || 720) / appZoom));
    const vpH = Math.max(240, Math.floor((this.paneSize.height || 800) / appZoom - 38));
    return { vpW, vpH };
  }

  computeDisplaySize(pageNum) {
    const { w, h } = this.pageDimensions(pageNum);
    const ratio = h / Math.max(1, w);
    const { vpW, vpH } = this.viewportMetrics();
    const availW = Math.max(240, vpW - PAD_X * 2);
    const availH = Math.max(240, vpH - PAGE_GAP * 2 - 20);
    if (this.zoomMode === "page") {
      const byHeightW = availH / Math.max(0.1, ratio);
      const displayW = Math.round(Math.min(availW, byHeightW));
      const displayH = Math.round(displayW * ratio);
      return { width: displayW, height: displayH };
    }
    const displayW = Math.round(availW * this.zoomFactor);
    const displayH = Math.round(displayW * ratio);
    return { width: displayW, height: displayH };
  }

  computeAllPageLayouts() {
    const { vpW } = this.viewportMetrics();
    const items = [];
    let y = 0;
    let maxPageW = 0;
    for (let p = 1; p <= this.pageCount; p++) {
      const { width, height } = this.computeDisplaySize(p);
      if (width > maxPageW) maxPageW = width;
      const rowH = height + PAGE_GAP;
      items.push({ page: p, width, height, rowH, yTop: y, yBottom: y + rowH });
      y += rowH;
    }
    const contentW = Math.max(vpW, maxPageW + PAD_X * 2);
    return { items, contentW, totalHeight: y };
  }

  openFile(file, machine, startPage, cx) {
    this.folderWatch?.cancel?.();
    this.folderWatch = null;
    this.cancelPageEdit();
    this.cancelPathEdit();

    const prevId = this.cacheId;
    const prevAbs = this.file ? this.cacheFolderAbs() : null;
    releaseRev(prevId, this.rev);
    releaseRev(prevId, this.fallbackRev);
    this.fallbackRev = "";
    if (prevAbs && prevId) {
      pruneCacheFolder(prevAbs, prevId);
    }

    this.file = file;
    this.machine = resolveMachine(machine ?? null);
    this.cacheId = this.cacheFolderId();
    this.rev = nextRev();
    retainRev(this.cacheId, this.rev);
    pruneCacheFolder(this.cacheFolderAbs(), this.cacheId);

    this.page = Math.max(1, Number(startPage) || 1);
    this.initialScrollPending = this.page > 1;
    this.pageCount = 0;
    this.docTitle = "";
    this.pageSizes = new Map();
    this.rendered = new Map();
    this.fallbackImages = new Map();
    this.inFlight = new Set();
    this.desiredPages = [];
    this.visibleRange = { start: this.page, end: this.page };
    this.lastScrollY = -1;
    this.error = null;
    this.docGen += 1;
    this.watchGen += 1;
    const gen = this.docGen;
    const watchGen = this.watchGen;

    this.loadMetadataAndRender(gen, cx);
    this.startWatching(watchGen, cx);
  }

  reloadDocument(cx) {
    if (!this.file) return;
    releaseRev(this.cacheId, this.fallbackRev);
    this.fallbackRev = this.rev;
    this.rev = nextRev();
    retainRev(this.cacheId, this.rev);
    pruneCacheFolder(this.cacheFolderAbs(), this.cacheId);

    this.docGen += 1;
    this.rendered = new Map();
    this.inFlight = new Set();
    this.error = null;
    const gen = this.docGen;
    this.loadMetadataAndRender(gen, cx);
  }

  startWatching(watchGen, cx) {
    if (this.machine || !this.file) return;
    const dir = dirName(this.file);
    if (!dir) return;
    this.folderWatch?.cancel?.();
    this.folderWatch = null;
    const targetNorm = normalizeForCompare(this.file);
    const dirNorm = normalizeForCompare(dir);

    cx.spawn(async (cx) => {
      try {
        while (this.watchGen === watchGen && this.file && !this.machine) {
          const watch = watchFolder(dir);
          this.folderWatch = watch;
          const changed = await watch;
          if (this.watchGen !== watchGen) return;
          if (!changed || !changed.length) continue;

          const matched = changed.some((p) => {
            const norm = normalizeForCompare(p);
            return norm === targetNorm || norm === dirNorm;
          });
          if (!matched) continue;

          await cx.sleep(350);
          if (this.watchGen !== watchGen) return;
          this.reloadDocument(cx);
        }
      } catch {
        // Watch unavailable; user can still click Reload
      }
    });
  }

  loadMetadataAndRender(gen, cx) {
    const file = this.file;
    const machine = this.machine;
    this.loadingDoc = true;
    this.slowLoad = false;
    cx.notify();

    cx.spawn(async (cx) => {
      await cx.sleep(1500);
      if (this.docGen === gen && this.loadingDoc) {
        this.slowLoad = true;
        cx.notify();
      }
    });

    cx.spawn(async (cx) => {
      try {
        const info = await exec("pdfinfo", [file], { on: machine, timeout: 90000 });
        if (this.docGen !== gen) return;
        if (info.code !== 0) {
          throw new Error((info.stderr || info.stdout || "pdfinfo failed").trim());
        }

        const parsed = parsePdfInfo(info.stdout);
        if (!parsed.pages || parsed.pages < 1) {
          throw new Error("Unable to determine PDF page count (file may be empty or corrupt).");
        }

        this.pageCount = parsed.pages;
        this.docTitle = parsed.title;
        this.defaultSize = parsed.defaultSize;
        this.page = Math.min(Math.max(1, this.page), this.pageCount);
        for (const pNum of [...this.fallbackImages.keys()]) {
          if (pNum > this.pageCount) this.fallbackImages.delete(pNum);
        }
        this.loadingDoc = false;
        this.slowLoad = false;

        // Seed visible window around current page
        const start = Math.max(1, this.page - 1);
        const end = Math.min(this.pageCount, this.page + 2);
        this.visibleRange = { start, end };
        this.enqueueAround(this.page, start, end, gen, cx);
        cx.notify();

        if (this.initialScrollPending && this.page > 1) {
          this.initialScrollPending = false;
          this.programmaticScrollUntil = Date.now() + 400;
          this.scroll?.scroll_to_item?.(this.page - 1);
        }

        // Fetch per-page dimensions in one pass for small/medium PDFs
        if (this.pageCount > 1 && this.pageCount <= 100) {
          exec("pdfinfo", ["-f", "1", "-l", String(this.pageCount), file], { on: machine, timeout: 30000 })
            .then((allInfo) => {
              if (this.docGen !== gen || allInfo.code !== 0) return;
              const p = parsePdfInfo(allInfo.stdout);
              if (p.pageSizes.size > 0) {
                this.pageSizes = p.pageSizes;
                cx.notify();
              }
            })
            .catch(() => {});
        }
      } catch (err) {
        if (this.docGen !== gen) return;
        this.loadingDoc = false;
        this.slowLoad = false;
        this.error = String(err?.message || err);
        cx.notify();
      }
    });
  }

  enqueueAround(centerPage, visStart, visEnd, gen, cx) {
    if (!this.pageCount) return;
    const bufStart = Math.max(1, visStart - 1);
    const bufEnd = Math.min(this.pageCount, visEnd + 2);
    const list = [];
    // Prioritize visible pages closest to center first, then buffer pages
    for (let p = bufStart; p <= bufEnd; p++) list.push(p);
    list.sort((a, b) => {
      const aVis = a >= visStart && a <= visEnd ? 0 : 1;
      const bVis = b >= visStart && b <= visEnd ? 0 : 1;
      if (aVis !== bVis) return aVis - bVis;
      return Math.abs(a - centerPage) - Math.abs(b - centerPage);
    });
    this.desiredPages = list;
    this.pumpRenderQueue(gen, cx);
  }

  pumpRenderQueue(gen, cx) {
    if (this.docGen !== gen || !this.pageCount) return;
    const dpi = this.targetDpi();
    const rev = this.rev;

    while (this.activeRenders < MAX_CONCURRENT_RENDERS) {
      const nextPage = this.desiredPages.find((p) => {
        const key = `${p}:${dpi}:${rev}`;
        return !this.rendered.has(key) && !this.inFlight.has(key);
      });
      if (!nextPage) break;
      const key = `${nextPage}:${dpi}:${rev}`;
      this.inFlight.add(key);
      this.activeRenders += 1;
      cx.spawn(async (cx) => {
        try {
          await this.renderSinglePage(nextPage, dpi, rev, gen, cx);
        } finally {
          this.inFlight.delete(key);
          this.activeRenders = Math.max(0, this.activeRenders - 1);
          if (this.docGen === gen) {
            this.pumpRenderQueue(gen, cx);
          }
        }
      });
    }
  }

  async renderSinglePage(pageNum, dpi, rev, gen, cx) {
    if (this.docGen !== gen) return;
    const key = `${pageNum}:${dpi}:${rev}`;

    try {
      const cacheAbs = this.cacheFolderAbs();
      const cacheRel = this.cacheFolderRel();
      await fs.mkdir(cacheAbs, { recursive: true });
      if (this.docGen !== gen) return;

      const fileStem = `p${pageNum}-d${dpi}-v${rev}`;
      const sep = cacheAbs.includes("\\") ? "\\" : "/";
      const outPrefix = `${cacheAbs}${sep}${fileStem}`;
      let finalRel = `${cacheRel}/${fileStem}.png`;

      if (!this.machine) {
        const res = await exec(
          "pdftoppm",
          ["-png", "-r", String(dpi), "-f", String(pageNum), "-l", String(pageNum), "-singlefile", this.file, outPrefix],
          { timeout: 90000 }
        );
        if (this.docGen !== gen) return;
        if (res.code !== 0) {
          throw new Error((res.stderr || res.stdout || "pdftoppm failed").trim());
        }
      } else {
        const script =
          'tmp=$(mktemp -d) && pdftoppm -png -r "$1" -f "$2" -l "$2" -singlefile "$3" "$tmp/p" >/dev/null 2>&1 && ' +
          'sz=$(wc -c < "$tmp/p.png") && ' +
          'if [ "$sz" -gt 5500000 ]; then pdftoppm -jpeg -jpegopt quality=88 -r "$1" -f "$2" -l "$2" -singlefile "$3" "$tmp/p" >/dev/null 2>&1 && printf "JPG:" && base64 "$tmp/p.jpg"; ' +
          'else printf "PNG:" && base64 "$tmp/p.png"; fi; st=$?; rm -rf "$tmp"; exit $st';
        let res;
        try {
          res = await exec("sh", ["-c", script, "herdr-pdf", String(dpi), String(pageNum), this.file], {
            on: this.machine,
            timeout: 90000,
          });
        } catch (e) {
          if (!String(e).includes("cannot start sh")) throw e;
          const psFile = this.file.replace(/['‘’‚‛]/g, "$&$&");
          const psScript =
            `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ` +
            `$t = Join-Path $env:TEMP ('herdr-pdf-' + [guid]::NewGuid().ToString('N')); ` +
            `New-Item -ItemType Directory -Force -Path $t | Out-Null; ` +
            `try { ` +
            `& pdftoppm -png -r ${dpi} -f ${pageNum} -l ${pageNum} -singlefile '${psFile}' (Join-Path $t 'p') 2>$null; ` +
            `if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; ` +
            `$png = Join-Path $t 'p.png'; ` +
            `if ((Get-Item $png).Length -gt 5500000) { ` +
            `& pdftoppm -jpeg -jpegopt quality=88 -r ${dpi} -f ${pageNum} -l ${pageNum} -singlefile '${psFile}' (Join-Path $t 'p') 2>$null; ` +
            `if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; ` +
            `[Console]::Write('JPG:' + [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $t 'p.jpg')))) ` +
            `} else { ` +
            `[Console]::Write('PNG:' + [Convert]::ToBase64String([IO.File]::ReadAllBytes($png))) ` +
            `} } finally { Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue }`;
          res = await exec("powershell", ["-NoProfile", "-Command", psScript], {
            on: this.machine,
            timeout: 90000,
          });
        }
        if (this.docGen !== gen) return;
        const rawOut = (res.stdout || "").trim();
        if (res.code !== 0 || !rawOut) {
          throw new Error((res.stderr || "Remote pdftoppm failed (is pdftoppm installed on remote?)").trim());
        }
        let ext = "png";
        let payloadB64 = rawOut;
        if (rawOut.startsWith("JPG:")) {
          ext = "jpg";
          payloadB64 = rawOut.slice(4);
        } else if (rawOut.startsWith("PNG:")) {
          payloadB64 = rawOut.slice(4);
        }
        const remoteAbs = `${outPrefix}.${ext}`;
        finalRel = `${cacheRel}/${fileStem}.${ext}`;
        const bytes = decodeBase64(payloadB64);
        await fs.writeFile(remoteAbs, bytes);
        if (this.docGen !== gen) return;
      }

      if (!this.pageSizes.has(pageNum) && this.pageCount > 100) {
        exec("pdfinfo", ["-f", String(pageNum), "-l", String(pageNum), this.file], { on: this.machine, timeout: 10000 })
          .then((r) => {
            if (this.docGen !== gen || r.code !== 0) return;
            const p = parsePdfInfo(r.stdout);
            if (p.pageSizes.has(pageNum)) {
              this.pageSizes.set(pageNum, p.pageSizes.get(pageNum));
              cx.notify();
            }
          })
          .catch(() => {});
      }

      this.rendered.set(key, finalRel);
      this.fallbackImages.set(pageNum, finalRel);
      this.error = null;
      cx.notify();
    } catch (err) {
      if (this.docGen === gen && pageNum === this.page && this.fallbackImages.size === 0) {
        this.error = String(err?.message || err);
        cx.notify();
      }
    }
  }

  syncFromScroll(cx) {
    if (!this.file || !this.pageCount || this.loadingDoc || !this.scroll) return;
    if (window()?.visible === false) return;

    const off = this.scroll.offset();
    const vp = this.scroll.viewport_size();
    if (!vp || vp.height <= 0) return;

    const scrollY = Math.round(off.y);
    if (scrollY === this.lastScrollY && this.activeRenders === 0 && this.desiredPages.length > 0) {
      // Nothing moved; still ensure visible range is rendered if DPI changed
      const dpi = this.targetDpi();
      const missing = this.desiredPages.some((p) => !this.rendered.has(`${p}:${dpi}:${this.rev}`));
      if (!missing) return;
    }
    this.lastScrollY = scrollY;

    const { items } = this.computeAllPageLayouts();
    const top = off.y;
    const bottom = off.y + vp.height;
    const center = off.y + vp.height * 0.4;

    let visStart = this.pageCount;
    let visEnd = 1;
    let centerPage = this.page;
    let bestDist = Infinity;

    for (const it of items) {
      if (it.yBottom >= top - 40 && it.yTop <= bottom + 40) {
        if (it.page < visStart) visStart = it.page;
        if (it.page > visEnd) visEnd = it.page;
      }
      if (center >= it.yTop && center <= it.yBottom) {
        centerPage = it.page;
        bestDist = 0;
      } else {
        const mid = (it.yTop + it.yBottom) * 0.5;
        const d = Math.abs(mid - center);
        if (d < bestDist) {
          bestDist = d;
          centerPage = it.page;
        }
      }
    }

    if (visStart > visEnd) {
      visStart = centerPage;
      visEnd = centerPage;
    }

    let changed = false;
    if (visStart !== this.visibleRange.start || visEnd !== this.visibleRange.end) {
      this.visibleRange = { start: visStart, end: visEnd };
      changed = true;
    }

    if (Date.now() >= this.programmaticScrollUntil && centerPage !== this.page) {
      this.page = centerPage;
      changed = true;
    }

    this.enqueueAround(this.page, visStart, visEnd, this.docGen, cx);
    if (changed) cx.notify();
  }

  goToPage(nextPage, cx) {
    if (!this.pageCount) return;
    const clamped = Math.min(Math.max(1, Math.floor(nextPage)), this.pageCount);
    this.page = clamped;
    this.cancelPageEdit();
    this.programmaticScrollUntil = Date.now() + 400;
    this.scroll?.scroll_to_item?.(clamped - 1);
    const visStart = Math.max(1, clamped - 1);
    const visEnd = Math.min(this.pageCount, clamped + 1);
    this.visibleRange = { start: visStart, end: visEnd };
    this.enqueueAround(clamped, visStart, visEnd, this.docGen, cx);
    cx.notify();
  }

  setZoom(nextFactor, mode, cx) {
    const clamped = Math.min(3.0, Math.max(0.5, Math.round(nextFactor * 100) / 100));
    this.zoomMode = mode;
    this.zoomFactor = clamped;
    this.lastScrollY = -1;
    cx.notify();
    if (this.file && this.pageCount > 0) {
      this.enqueueAround(this.page, this.visibleRange.start, this.visibleRange.end, this.docGen, cx);
    }
  }

  zoomIn(cx) {
    const next = ZOOM_STEPS.find((z) => z > this.zoomFactor + 0.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
    this.setZoom(next, "custom", cx);
  }

  zoomOut(cx) {
    const prev = [...ZOOM_STEPS].reverse().find((z) => z < this.zoomFactor - 0.01) ?? ZOOM_STEPS[0];
    this.setZoom(prev, "custom", cx);
  }

  resetZoom(cx) {
    if (this.zoomMode === "fit") {
      this.setZoom(1.0, "page", cx);
    } else {
      this.setZoom(1.0, "fit", cx);
    }
  }

  openPicker(cx) {
    cx.spawn(async (cx) => {
      try {
        const picked = await pickFiles({ prompt: "Open PDF", multiple: false });
        if (!picked || !picked.length) return;
        this.openFile(picked[0], null, 1, cx);
      } catch (err) {
        this.error = String(err?.message || err);
        cx.notify();
      }
    });
  }

  openInSystem(cx) {
    if (!this.file || this.machine) return;
    const file = this.file;
    const plat = window()?.platform;
    cx.spawn(async () => {
      try {
        if (plat === "windows") {
          await exec("cmd", ["/c", "start", "", file]);
        } else if (plat === "macos") {
          await exec("open", [file]);
        } else {
          await exec("xdg-open", [file]);
        }
      } catch {}
    });
  }

  startPageEdit(cx) {
    if (!this.pageCount) return;
    this.cancelPathEdit();
    this.pageInput?.release?.();
    this.pageInput = InputState.new({ value: String(this.page), placeholder: "Page" });
    this.pageInput.on("submit", (_e, cx) => {
      const val = parseInt(this.pageInput?.value?.() || "", 10);
      this.cancelPageEdit();
      if (!Number.isNaN(val)) this.goToPage(val, cx);
      else cx.notify();
      this.focusHandle.focus();
    });
    this.pageInput.on("blur", (_e, cx) => {
      this.cancelPageEdit();
      cx.notify();
    });
    this.editingPage = true;
    cx.notify();
    this.pageInput.focus();
  }

  cancelPageEdit() {
    this.editingPage = false;
    this.pageInput?.release?.();
    this.pageInput = null;
  }

  startPathEdit(cx) {
    this.cancelPageEdit();
    this.pathInput?.release?.();
    this.pathInput = InputState.new({
      value: this.file || "",
      placeholder: this.machine ? `Path on ${this.machine} (e.g. C:\\...\\file.pdf)` : "PDF path…",
    });
    this.pathInput.on("submit", (_e, cx) => {
      const raw = (this.pathInput?.value?.() || "").trim().replace(/^["']|["']$/g, "");
      this.cancelPathEdit();
      if (raw) {
        const targetMachine = this.machine ?? (spaces().find((s) => s.active)?.machine ?? null);
        this.openFile(raw, targetMachine, 1, cx);
      } else {
        cx.notify();
      }
      this.focusHandle.focus();
    });
    this.pathInput.on("blur", (_e, cx) => {
      this.cancelPathEdit();
      cx.notify();
    });
    this.editingPath = true;
    cx.notify();
    this.pathInput.focus();
  }

  cancelPathEdit() {
    this.editingPath = false;
    this.pathInput?.release?.();
    this.pathInput = null;
  }

  handleKeyDown(e, cx) {
    if (this.editingPage || this.editingPath) {
      if (e.key === "escape") {
        this.cancelPageEdit();
        this.cancelPathEdit();
        this.focusHandle.focus();
        cx.notify();
      }
      return;
    }

    const ks = e.keystroke;
    const k = e.key;
    if (k === "right" || k === "j" || k === "pagedown" || k === "space") {
      this.goToPage(this.page + 1, cx);
    } else if (k === "left" || k === "k" || k === "pageup" || k === "backspace") {
      this.goToPage(this.page - 1, cx);
    } else if (k === "home" || ks === "g") {
      this.goToPage(1, cx);
    } else if (k === "end" || ks === "shift-g") {
      this.goToPage(this.pageCount, cx);
    } else if (k === "=" || k === "+" || ks === "cmd-=") {
      this.zoomIn(cx);
    } else if (k === "-" || ks === "cmd--") {
      this.zoomOut(cx);
    } else if (k === "0" || ks === "cmd-0") {
      this.resetZoom(cx);
    } else if (ks === "r") {
      this.reloadDocument(cx);
    } else if (ks === "o") {
      this.openPicker(cx);
    } else if (ks === "l" || ks === "cmd-l") {
      this.startPathEdit(cx);
    }
  }

  toolButton(id, label, disabled, onClick, t) {
    return div()
      .id(id)
      .px(8)
      .h(24)
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_size(12)
      .text_color(disabled ? t.dim : t.foreground)
      .when(!disabled, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => onClick(cx))
      )
      .child(label);
  }

  renderToolbar(t) {
    const hasDoc = Boolean(this.file && this.pageCount > 0);
    const zoomLabel =
      this.zoomMode === "fit"
        ? "Fit W"
        : this.zoomMode === "page"
          ? "Fit P"
          : `${Math.round(this.zoomFactor * 100)}%`;
    const titleText = this.file ? baseName(this.file) : "PDF Viewer";

    return h_flex()
      .id("pdf-toolbar")
      .h(38)
      .flex_none()
      .px(10)
      .gap(6)
      .items_center()
      .justify_between()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .flex_1()
          .min_w(0)
          .child(
            div()
              .id("pdf-open-btn")
              .px(8)
              .h(24)
              .flex()
              .items_center()
              .rounded(5)
              .bg(t.surface)
              .border(1)
              .border_color(t.border)
              .text_size(12)
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.openPicker(cx))
              .child("Open")
          )
          .child(
            this.editingPath && this.pathInput
              ? Input.new(this.pathInput)
                  .flex_1()
                  .min_w(140)
                  .h(24)
                  .px(8)
                  .rounded(5)
                  .bg(t.surface)
                  .border(1)
                  .border_color(t.accent)
                  .text_size(12)
                  .text_color(t.foreground)
              : div()
                  .id("pdf-title-path")
                  .flex_1()
                  .min_w(0)
                  .px(6)
                  .h(24)
                  .flex()
                  .items_center()
                  .rounded(5)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => this.startPathEdit(cx))
                  .child(
                    div()
                      .w_full()
                      .truncate()
                      .text_size(12.5)
                      .font_medium()
                      .text_color(this.file ? t.foreground : t.muted)
                      .child(titleText)
                  )
          )
          .when(Boolean(this.machine), (el) =>
            el.child(
              div()
                .px(6)
                .py(1)
                .rounded(4)
                .bg(t.surface)
                .text_size(11)
                .text_color(t.muted)
                .child(this.machine)
            )
          )
      )
      .child(
        h_flex()
          .gap(4)
          .items_center()
          .flex_none()
          .child(this.toolButton("pdf-prev", "‹", !hasDoc || this.page <= 1, (cx) => this.goToPage(this.page - 1, cx), t))
          .child(
            this.editingPage && this.pageInput
              ? h_flex()
                  .items_center()
                  .gap(4)
                  .child(
                    Input.new(this.pageInput)
                      .w(44)
                      .h(24)
                      .px(6)
                      .rounded(5)
                      .bg(t.surface)
                      .border(1)
                      .border_color(t.accent)
                      .text_size(12)
                      .text_color(t.foreground)
                  )
                  .child(div().text_size(12).text_color(t.muted).child(`/ ${this.pageCount}`))
              : div()
                  .id("pdf-page-indicator")
                  .px(8)
                  .h(24)
                  .flex()
                  .items_center()
                  .rounded(5)
                  .text_size(12)
                  .text_color(hasDoc ? t.foreground : t.dim)
                  .when(hasDoc, (el) =>
                    el
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => this.startPageEdit(cx))
                  )
                  .child(hasDoc ? `${this.page} / ${this.pageCount}` : "— / —")
          )
          .child(
            this.toolButton(
              "pdf-next",
              "›",
              !hasDoc || this.page >= this.pageCount,
              (cx) => this.goToPage(this.page + 1, cx),
              t
            )
          )
      )
      .child(
        h_flex()
          .gap(2)
          .items_center()
          .flex_none()
          .child(this.toolButton("pdf-zoom-out", "−", !hasDoc, (cx) => this.zoomOut(cx), t))
          .child(this.toolButton("pdf-zoom-reset", zoomLabel, !hasDoc, (cx) => this.resetZoom(cx), t))
          .child(this.toolButton("pdf-zoom-in", "+", !hasDoc, (cx) => this.zoomIn(cx), t))
          .child(div().w(1).h(14).mx(3).bg(t.border))
          .child(this.toolButton("pdf-reload", "↻", !this.file, (cx) => this.reloadDocument(cx), t))
          .when(!this.machine, (el) =>
            el.child(this.toolButton("pdf-system", "↗", !this.file, (cx) => this.openInSystem(cx), t))
          )
      );
  }

  renderEmpty(t) {
    return v_flex()
      .flex_1()
      .size_full()
      .items_center()
      .justify_center()
      .p(24)
      .gap(12)
      .child(
        v_flex()
          .max_w(380)
          .p(24)
          .gap(12)
          .items_center()
          .rounded(10)
          .bg(t.surface)
          .border(1)
          .border_color(t.border)
          .child(div().text_size(15).font_semibold().text_color(t.foreground).child("PDF Viewer"))
          .child(
            div()
              .text_size(12.5)
              .text_color(t.muted)
              .text_center()
              .child("Drop a .pdf file here, Ctrl+click a .pdf path in any terminal, or open a file below.")
          )
          .child(
            h_flex()
              .mt(4)
              .gap(8)
              .child(
                div()
                  .id("pdf-empty-open")
                  .px(14)
                  .h(32)
                  .flex()
                  .items_center()
                  .rounded(7)
                  .bg(t.solid)
                  .text_color(t.solid_foreground)
                  .text_size(13)
                  .font_medium()
                  .cursor_pointer()
                  .on_click((_e, cx) => this.openPicker(cx))
                  .child("Open Local PDF…")
              )
              .child(
                div()
                  .id("pdf-empty-path")
                  .px(14)
                  .h(32)
                  .flex()
                  .items_center()
                  .rounded(7)
                  .bg(t.raised)
                  .border(1)
                  .border_color(t.border)
                  .text_color(t.foreground)
                  .text_size(13)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => this.startPathEdit(cx))
                  .child(this.machine ? `Open Path on ${this.machine}…` : "Enter Path…")
              )
          )
      );
  }

  renderError(t) {
    return v_flex()
      .flex_1()
      .size_full()
      .items_center()
      .justify_center()
      .p(24)
      .child(
        v_flex()
          .max_w(440)
          .p(20)
          .gap(10)
          .rounded(10)
          .bg(t.surface)
          .border(1)
          .border_color(t.border)
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Unable to render PDF"))
          .child(div().text_size(12).text_color(t.muted).child(this.file || ""))
          .child(div().text_size(12).text_color(t.ansi1).child(this.error || "Unknown error"))
          .child(
            h_flex()
              .mt(4)
              .gap(8)
              .child(
                div()
                  .id("pdf-retry")
                  .px(12)
                  .h(28)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .bg(t.solid)
                  .text_color(t.solid_foreground)
                  .text_size(12)
                  .cursor_pointer()
                  .on_click((_e, cx) => this.reloadDocument(cx))
                  .child("Retry")
              )
              .when(!this.machine && Boolean(this.file), (el) =>
                el.child(
                  div()
                    .id("pdf-err-sys")
                    .px(12)
                    .h(28)
                    .flex()
                    .items_center()
                    .rounded(6)
                    .bg(t.raised)
                    .border(1)
                    .border_color(t.border)
                    .text_color(t.foreground)
                    .text_size(12)
                    .cursor_pointer()
                    .on_click((_e, cx) => this.openInSystem(cx))
                    .child("Open in system viewer")
                )
              )
          )
      );
  }

  renderLoading(t) {
    return v_flex()
      .flex_1()
      .size_full()
      .items_center()
      .justify_center()
      .p(24)
      .child(
        div()
          .text_size(13)
          .text_color(t.muted)
          .child(
            this.slowLoad
              ? "Reading PDF… (waiting for cloud download if in iCloud/OneDrive)"
              : "Reading PDF…"
          )
      );
  }

  renderDocument(t) {
    if (this.loadingDoc && this.pageCount === 0) {
      return this.renderLoading(t);
    }

    const dpi = this.targetDpi();
    const { items, contentW } = this.computeAllPageLayouts();
    const mountMin = Math.max(1, this.visibleRange.start - 4);
    const mountMax = Math.min(this.pageCount, this.visibleRange.end + 4);

    const rows = items.map((it) => {
      const key = `${it.page}:${dpi}:${this.rev}`;
      const near = it.page >= mountMin && it.page <= mountMax;
      const imgPath = near ? (this.rendered.get(key) || this.fallbackImages.get(it.page) || null) : null;

      return div()
        .id(`pdf-page-row-${it.page}`)
        .w(contentW)
        .h(it.rowH)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .child(
          div()
            .id(`pdf-page-sheet-${it.page}`)
            .relative()
            .w(it.width)
            .h(it.height)
            .flex_none()
            .bg("#ffffff")
            .rounded(4)
            .overflow_hidden()
            .border(1)
            .border_color(t.border)
            .when(Boolean(imgPath), (el) => el.child(image(imgPath).w(it.width).h(it.height)))
            .when(!imgPath, (el) =>
              el.child(
                v_flex()
                  .size_full()
                  .items_center()
                  .justify_center()
                  .bg(t.surface)
                  .text_size(12)
                  .text_color(t.dim)
                  .child(`Page ${it.page}`)
              )
            )
        );
    });

    rows.push(
      div()
        .id("pdf-footer-row")
        .w(contentW)
        .h(36)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .text_size(11.5)
        .text_color(t.dim)
        .child(`End of document (${this.pageCount} pages)  ·  Scroll continuously  ·  +/- or Ctrl+wheel to zoom  ·  r to reload`)
    );

    return div()
      .id("pdf-viewport")
      .flex_1()
      .min_h(0)
      .min_w(0)
      .relative()
      .overflow_hidden()
      .on_scroll_wheel((e, cx) => {
        if (e.modifiers?.control || e.modifiers?.platform) {
          if (e.delta.y > 0) this.zoomIn(cx);
          else if (e.delta.y < 0) this.zoomOut(cx);
        }
      })
      .child(
        v_flex()
          .id("pdf-scroll-area")
          .absolute()
          .inset_0()
          .overflow_scroll()
          .track_scroll(this.scroll)
          .children(rows)
      )
      .child(Scrollbar.new("pdf-scroll-area").mode("always").absolute().inset_0());
  }

  render() {
    const t = theme();

    return v_flex()
      .id("pdf-viewer-root")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(t.canvas)
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.focusHandle)
      .on_mouse_down("left", () => {
        if (!this.editingPage && !this.editingPath) this.focusHandle.focus();
      })
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.paneSize.width) > 4 || Math.abs(size.height - this.paneSize.height) > 4) {
          this.paneSize = size;
          this.lastScrollY = -1;
          cx.notify();
        }
      })
      .on_key_down((e, cx) => this.handleKeyDown(e, cx))
      .on_drop((event, cx) => {
        const pdf = (event?.paths || []).find((p) => /\.pdf$/i.test(p));
        if (pdf) this.openFile(pdf, null, 1, cx);
      })
      .child(this.renderToolbar(t))
      .child(
        !this.file
          ? this.renderEmpty(t)
          : this.error && this.fallbackImages.size === 0
            ? this.renderError(t)
            : this.renderDocument(t)
      );
  }
}
