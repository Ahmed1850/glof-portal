import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CdpBrowser, IGNORED_THIRD_PARTY_HOSTS } from './lib/cdp_client.mjs';
import { createIsolatedUiHarness } from './lib/ui_harness.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const MODE = (process.env.GLOF_E2E_MODE || 'full').trim().toLowerCase();
const IS_BASELINE = MODE === 'baseline';
const RAW_TIER = (process.env.GLOF_E2E_TIER || 'all').trim().toLowerCase();
const ENABLED_TIERS =
  RAW_TIER === '' || RAW_TIER === 'all'
    ? new Set([1, 2, 3, 4])
    : new Set(RAW_TIER.split(',').map((t) => Number(t.trim())));

const tierEnabled = (t) => ENABLED_TIERS.has(t);
const API_BASE_URL = (process.env.GLOF_E2E_API_URL || '').trim();

if (!API_BASE_URL) {
  throw new Error('GLOF_E2E_API_URL environment variable is required to run test_ui_e2e.mjs');
}

let uiHarness = null;
let browser = null;
let uiUrl = (process.env.GLOF_E2E_UI_URL || '').trim();
let tempRoot = null;

// Exact 9 Single-Purpose Sidebar Tabs Contract (PROJECT.md § Interface Contracts)
const TABS = {
  command: { id: 'command', label: 'Sentinel Command', h2: 'Sentinel Command' },
  terrain3d: { id: 'terrain3d', label: '3D Terrain Twin', h2: '3D Glacial Terrain|3D Terrain' },
  satelliteLab: { id: 'satellite-lab', label: 'Satellite Lab', h2: 'Satellite Lab' },
  registry: { id: 'registry', label: 'Lake Registry', h2: 'Lake Registry' },
  breach: { id: 'breach', label: 'Breach Simulator', h2: 'Breach' },
  triggers: { id: 'triggers', label: 'Trigger Watch', h2: 'Trigger Watch' },
  basins: { id: 'basins', label: 'Basin Cascade', h2: 'Basin Cascade' },
  kashGlof: { id: 'kash-glof', label: 'KASH-GLOF Lab', h2: 'KASH-GLOF' },
  ogcHub: { id: 'ogc-hub', label: 'QGIS & OGC Hub', h2: 'QGIS|OGC' },
};

const ALL_NINE_TABS = [
  TABS.command,
  TABS.terrain3d,
  TABS.satelliteLab,
  TABS.registry,
  TABS.breach,
  TABS.triggers,
  TABS.basins,
  TABS.kashGlof,
  TABS.ogcHub,
];

const INVENTORY_READY_SEL = 'main table thead, main table th';
const INVENTORY_SEARCH_SEL =
  'main input[placeholder*="inventory" i], main input[placeholder*="lake name" i], main input[type="search"]:not([placeholder*="Quick-jump" i]):not([placeholder*="Jump" i]), main input[placeholder*="Search" i]:not([placeholder*="Quick-jump" i]):not([placeholder*="Jump" i])';

async function waitForMainText(patternStr, { timeoutMs = 15000, flags = 'i' } = {}) {
  return browser.waitFor(
    (pat, fl) => {
      const re = new RegExp(pat, fl);
      const main = document.querySelector('main');
      const normalized = ((main ? main.innerText : '') || '').replace(/\s+/g, ' ');
      return re.test(normalized);
    },
    [patternStr, flags],
    { timeoutMs, label: `main text /${patternStr}/${flags}` },
  );
}

function parseXmlAttrs(attrStr) {
  const attrs = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];
  }
  return attrs;
}

function assertValidQlrXml(qlrXml) {
  assert.match(qlrXml, /<!DOCTYPE qgis-layer-definition>/i);
  assert.match(qlrXml, /<qlr[\s>]/i);

  const providerMatch = qlrXml.match(/<provider\b[^>]*>([\s\S]*?)<\/provider>/i);
  assert.ok(providerMatch && /WFS/i.test(providerMatch[1]), 'Missing <provider>WFS</provider> in .qlr');

  const dsMatch = qlrXml.match(/<datasource\b[^>]*>([\s\S]*?)<\/datasource>/i);
  assert.ok(dsMatch, 'Missing <datasource> element in .qlr');
  const dsText = dsMatch[1];
  assert.match(dsText, /\/ogc\/wfs/i, '.qlr datasource missing /ogc/wfs');
  assert.match(dsText, /glof:glacial_lakes/, '.qlr datasource missing glof:glacial_lakes');
  assert.match(dsText, /EPSG:4326/i, '.qlr datasource missing EPSG:4326');

  const rendererMatch = qlrXml.match(/<renderer-v2\b([^>]*)>([\s\S]*?)<\/renderer-v2>/i);
  assert.ok(rendererMatch, 'Missing <renderer-v2> in .qlr');
  const rendererAttrs = parseXmlAttrs(rendererMatch[1]);
  assert.equal(rendererAttrs.type, 'graduatedSymbol', 'Expected graduatedSymbol renderer-v2');
  assert.equal(rendererAttrs.attr, 'glof_risk_index', 'Expected attr="glof_risk_index"');
  const rendererBody = rendererMatch[2];

  const ranges = [];
  const rangeRe = /<range\b([^>]*?)\/?>/gi;
  let rm;
  while ((rm = rangeRe.exec(rendererBody)) !== null) {
    const attrs = parseXmlAttrs(rm[1]);
    ranges.push({
      lower: Number(attrs.lower),
      upper: Number(attrs.upper),
      symbol: String(attrs.symbol ?? ''),
      label: String(attrs.label ?? ''),
    });
  }
  assert.ok(ranges.length >= 3, `Expected >= 3 <range> elements in .qlr, got ${ranges.length}`);

  const symbolColors = new Map();
  const symRe = /<symbol\b([^>]*)>([\s\S]*?)<\/symbol>/gi;
  let sm;
  while ((sm = symRe.exec(rendererBody)) !== null) {
    const sAttrs = parseXmlAttrs(sm[1]);
    const sName = String(sAttrs.name ?? '');
    const sBody = sm[2];
    const colors = [];
    const propRe = /<(?:prop|Option)\b([^>]*?)\/?>/gi;
    let pm;
    while ((pm = propRe.exec(sBody)) !== null) {
      const pAttrs = parseXmlAttrs(pm[1]);
      if (pAttrs.k === 'color' || pAttrs.name === 'color') {
        colors.push(String(pAttrs.v ?? pAttrs.value ?? '').toLowerCase());
      }
    }
    symbolColors.set(sName, colors.join(' '));
  }

  const isGreen = (c) => c.includes('#22c55e') || c.includes('34,197,94');
  const isYellow = (c) => c.includes('#eab308') || c.includes('234,179,8');
  const isRed = (c) => c.includes('#ef4444') || c.includes('239,68,68');

  const lowRange = ranges.find((r) => r.lower >= 0 && r.upper <= 40.01);
  const modRange = ranges.find((r) => r.lower >= 39.99 && r.upper <= 70.01);
  const highRange = ranges.find((r) => r.lower >= 69.99 && r.upper <= 100.01);

  assert.ok(lowRange, `Missing Low (0-40) <range> in ${JSON.stringify(ranges)}`);
  assert.ok(modRange, `Missing Moderate (40-70) <range> in ${JSON.stringify(ranges)}`);
  assert.ok(highRange, `Missing High (70-100) <range> in ${JSON.stringify(ranges)}`);

  const lowColor = symbolColors.get(lowRange.symbol) || '';
  const modColor = symbolColors.get(modRange.symbol) || '';
  const highColor = symbolColors.get(highRange.symbol) || '';

  assert.ok(isGreen(lowColor) && !isRed(lowColor), `Low range must map to Green, got ${lowColor}`);
  assert.ok(isYellow(modColor), `Moderate range must map to Yellow, got ${modColor}`);
  assert.ok(isRed(highColor) && !isGreen(highColor), `High range must map to Red, got ${highColor}`);
}

async function waitForExportResult({ urlRegex, filenamePattern, minTimestamp, timeoutMs = 8000 }) {
  const reUrl = urlRegex instanceof RegExp ? urlRegex : new RegExp(urlRegex, 'i');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const apiHit = browser.apiResponses.find((r) => reUrl.test(r.url) && r.status === 200);
    if (apiHit) {
      return { kind: 'api', apiHit };
    }
    try {
      const dl = await browser.waitForDownload({
        filenamePattern,
        timeoutMs: 350,
        minTimestamp,
      });
      return { kind: 'download', dl };
    } catch (err) {
      if (String(err?.message || '').includes('Download canceled')) {
        throw err;
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(
    `Timed out waiting for export API (${reUrl}) or download (${filenamePattern})`,
  );
}

async function openLanding() {
  browser.clearTelemetry();
  await browser.setViewport(1440, 900, false);
  await browser.goto(uiUrl);
  await browser.waitForSelector('h1');
  await browser.waitForText('Every glacial lake, watched before it breaks the valley\\.');
  await new Promise((r) => setTimeout(r, 700));
}

async function enterPortal() {
  await openLanding();
  await browser.clickByText('button', 'Enter Portal');
  await browser.waitForText('Total Lakes:\\s*[4-9]\\d');
  await browser.waitForSelector('.leaflet-container');
  await new Promise((r) => setTimeout(r, 350));
}

async function navigateTab(tabSpec) {
  const { id, h2 } = tabSpec;
  const sel = `[data-testid="nav-tab-${id}"], [data-tab="${id}"]`;
  await browser.waitForSelector(sel, { timeoutMs: 12000 });
  await browser.clickSelector(sel);
  await browser.waitFor(
    (pat, tabId) => {
      const h2El = document.querySelector('header h2');
      const h2Match = Boolean(h2El && new RegExp(pat, 'i').test(h2El.innerText.trim()));
      const mainLen = (document.querySelector('main')?.innerText || '').trim().length;
      const btn = document.querySelector(`[data-testid="nav-tab-${tabId}"], [data-tab="${tabId}"]`);
      const isActive =
        btn?.getAttribute('aria-current') === 'page' ||
        btn?.getAttribute('aria-pressed') === 'true' ||
        btn?.getAttribute('data-active') === 'true';
      return (h2Match || isActive) && mainLen > 15;
    },
    [h2, id],
    { timeoutMs: 15000, label: `tab "${id}" active and header h2 matching /${h2}/i` },
  );
  await new Promise((r) => setTimeout(r, 200));
}

async function ensureInMain(readySel, toggleBtnRegex, timeoutMs = 12000) {
  const isReady = () =>
    browser.evaluate((sel) => {
      const main = document.querySelector('main');
      if (!main) return false;
      const el = main.querySelector(sel);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }, [readySel]);

  if (await isReady()) return;
  await browser.clickByText('main button, main [role="tab"]', toggleBtnRegex);
  await browser.waitFor(
    (sel) => {
      const main = document.querySelector('main');
      if (!main) return false;
      const el = main.querySelector(sel);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    },
    [readySel],
    { timeoutMs, label: `main ${readySel}` },
  );
}

async function findClickableMarkerPoint() {
  return browser.waitFor(
    () => {
      const mapEl = document.querySelector('.leaflet-container');
      if (!mapEl) return null;
      const mapRect = mapEl.getBoundingClientRect();
      const markers = Array.from(
        document.querySelectorAll('.leaflet-marker-pane .custom-3d-marker'),
      );
      const candidates = [];
      for (const m of markers) {
        const r = m.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (
          cx < mapRect.left + 80 ||
          cx > mapRect.right - 80 ||
          cy < mapRect.top + mapRect.height * 0.40 ||
          cy > mapRect.bottom - 50
        ) {
          continue;
        }
        const hit = document.elementFromPoint(cx, cy);
        if (hit && (m.contains(hit) || hit.closest('.custom-3d-marker') === m)) {
          candidates.push({ x: cx, y: cy });
        }
      }
      if (candidates.length > 0) {
        return candidates[Math.floor(candidates.length / 2)];
      }
      for (const m of markers) {
        const r = m.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        if (hit && (m.contains(hit) || hit.closest('.custom-3d-marker') === m)) {
          return { x: cx, y: cy };
        }
      }
      return null;
    },
    [],
    { timeoutMs: 15000, label: 'visible clickable lake marker' },
  );
}

async function findOpenMapPoint() {
  return browser.waitFor(
    () => {
      const mapEl = document.querySelector('.leaflet-container');
      if (!mapEl) return null;
      const mr = mapEl.getBoundingClientRect();
      for (let fx = 0.15; fx <= 0.85; fx += 0.07) {
        for (let fy = 0.18; fy <= 0.82; fy += 0.08) {
          const px = mr.left + mr.width * fx;
          const py = mr.top + mr.height * fy;
          const hit = document.elementFromPoint(px, py);
          if (!hit) continue;
          if (!mapEl.contains(hit)) continue;
          if (hit.tagName && hit.tagName.toLowerCase() === 'path') continue;
          if (hit.closest('.custom-3d-marker, .leaflet-popup, .leaflet-control, button, a')) {
            continue;
          }
          return { x: px, y: py };
        }
      }
      return null;
    },
    [],
    { timeoutMs: 10000, label: 'open point inside .leaflet-container' },
  );
}

function extractUrlsFromText(text) {
  return String(text || '').match(/https?:\/\/[^\s)\]"'<>]+/gi) || [];
}

function isLocalHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function isHostInList(hostname, hostList) {
  const h = String(hostname || '').toLowerCase();
  return hostList.some((entry) => {
    const e = String(entry || '').toLowerCase();
    return h === e || h.endsWith(`.${e}`);
  });
}

function filterUnexpectedConsoleErrors(errors, blockedPatterns = []) {
  const criticalRe =
    /(webgl|shader|gl_invalid|maplibre|three|uncaught|typeerror|referenceerror|syntaxerror|rangeerror|react|127\.0\.0\.1|localhost|\/lakes|\/analytics|\/gee|\/ogc|\/reports|\/risk|\/auth|\/early-warning)/i;
  const resourceErrRe =
    /(Failed to load resource|net::ERR_|ERR_FAILED|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED)/i;
  return (errors || []).filter((msg) => {
    if (criticalRe.test(msg)) return true;
    const urls = extractUrlsFromText(msg);
    if (urls.length > 0) {
      const parsedHosts = urls
        .map((u) => {
          try {
            return new URL(u).hostname;
          } catch {
            return '';
          }
        })
        .filter(Boolean);
      if (parsedHosts.some((h) => isLocalHostname(h))) {
        return true;
      }
      const allExternalIgnoredOrBlocked =
        parsedHosts.length > 0 &&
        parsedHosts.every(
          (h) =>
            isHostInList(h, IGNORED_THIRD_PARTY_HOSTS) ||
            blockedPatterns.some((pat) => h.includes(String(pat).toLowerCase())),
        );
      if (allExternalIgnoredOrBlocked) return false;
      return true;
    }
    if (!resourceErrRe.test(msg) && IGNORED_THIRD_PARTY_HOSTS.some((h) => msg.includes(h))) {
      return false;
    }
    return true;
  });
}

function assertCleanBrowserHealth() {
  assert.deepEqual(
    browser.pageErrors,
    [],
    `Uncaught page JS errors detected: ${JSON.stringify(browser.pageErrors)}`,
  );
  assert.deepEqual(
    browser.webglErrors,
    [],
    `WebGL / shader errors detected: ${JSON.stringify(browser.webglErrors)}`,
  );
  const badConsole = filterUnexpectedConsoleErrors(
    browser.consoleErrors,
    browser._blockedPatterns || [],
  );
  assert.deepEqual(
    badConsole,
    [],
    `Unexpected console errors detected: ${JSON.stringify(badConsole)}`,
  );
  assert.deepEqual(
    browser.sameOriginServerErrors,
    [],
    `Same-origin >=500 API responses detected: ${JSON.stringify(browser.sameOriginServerErrors)}`,
  );
  if (!IS_BASELINE) {
    assert.deepEqual(
      browser.dialogs,
      [],
      `Expected zero native alert/confirm dialogs post-M2, saw: ${JSON.stringify(browser.dialogs)}`,
    );
  }
}

async function assertNoLiveWordInDom(contextLabel) {
  const violation = await browser.evaluate(() => {
    const text = document.body?.innerText || '';
    const m = text.match(/\blive\b/i);
    if (m) {
      const idx = m.index || 0;
      const snippet = text
        .slice(Math.max(0, idx - 40), Math.min(text.length, idx + 40))
        .replace(/\s+/g, ' ');
      return { kind: 'innerText', match: m[0], snippet };
    }
    if (/\blive\b/i.test(document.title || '')) {
      return { kind: 'document.title', match: 'live', snippet: document.title };
    }
    const attrNames = ['title', 'aria-label', 'placeholder'];
    for (const attr of attrNames) {
      const els = document.querySelectorAll(`[${attr}]`);
      for (const el of els) {
        const val = el.getAttribute(attr) || '';
        const am = val.match(/\blive\b/i);
        if (am) {
          return {
            kind: `attr:${attr}`,
            match: am[0],
            snippet: `${el.tagName.toLowerCase()}[${attr}="${val.slice(0, 100)}"]`,
          };
        }
      }
    }
    return null;
  });
  assert.equal(
    violation,
    null,
    `Zero-"live" policy violated in ${contextLabel}: ${JSON.stringify(violation)}`,
  );
}

async function assertNoUserGuideInDom(contextLabel) {
  const violation = await browser.evaluate(() => {
    const text = document.body?.innerText || '';
    const textMatch = text.match(/(user[- ]guide|user_guide\.md)/i);
    if (textMatch) return { kind: 'text', match: textMatch[0] };
    const badEls = Array.from(
      document.querySelectorAll('a, button, [role="tab"], [data-tab]'),
    ).filter((el) => {
      const href = el.getAttribute('href') || '';
      const testId = el.getAttribute('data-testid') || '';
      const tab = el.getAttribute('data-tab') || '';
      const label = el.innerText || el.textContent || '';
      return (
        /user[-_ ]?guide/i.test(href) ||
        /user[-_ ]?guide/i.test(testId) ||
        /user[-_ ]?guide/i.test(tab) ||
        /user\s*guide/i.test(label)
      );
    });
    if (badEls.length > 0) {
      return {
        kind: 'element',
        text: (badEls[0].innerText || badEls[0].outerHTML).slice(0, 120),
      };
    }
    return null;
  });
  assert.equal(
    violation,
    null,
    `Off-website USER_GUIDE.md policy violated in ${contextLabel}: ${JSON.stringify(violation)}`,
  );
}

function scanFrontendSourceForLiveWord() {
  const scanTargets = [
    path.join(REPO_ROOT, 'frontend', 'index.html'),
    path.join(REPO_ROOT, 'frontend', 'src'),
  ];
  const exts = new Set(['.js', '.jsx', '.ts', '.tsx', '.css', '.html']);
  const violations = [];

  function walk(target) {
    if (!fs.existsSync(target)) return;
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(target)) {
        walk(path.join(target, entry));
      }
      return;
    }
    if (!exts.has(path.extname(target).toLowerCase())) return;
    const lines = fs.readFileSync(target, 'utf-8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      const cleaned = line.replace(/\baria-live\s*=\s*(?:"[^"]*"|'[^']*'|\{[^}]*\})?/gi, '');
      const m = cleaned.match(/\blive\b/i);
      if (m) {
        violations.push({
          file: path.relative(REPO_ROOT, target),
          line: idx + 1,
          match: m[0],
          snippet: line.trim().slice(0, 120),
        });
      }
    });
  }

  for (const t of scanTargets) walk(t);
  return violations;
}

function scanFrontendSourceForUserGuide() {
  const scanTargets = [
    path.join(REPO_ROOT, 'frontend', 'index.html'),
    path.join(REPO_ROOT, 'frontend', 'src'),
  ];
  const exts = new Set(['.js', '.jsx', '.ts', '.tsx', '.css', '.html']);
  const violations = [];

  function walk(target) {
    if (!fs.existsSync(target)) return;
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(target)) {
        walk(path.join(target, entry));
      }
      return;
    }
    if (!exts.has(path.extname(target).toLowerCase())) return;
    const lines = fs.readFileSync(target, 'utf-8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      const m = line.match(/user[\s_-]?guide/i);
      if (m) {
        violations.push({
          file: path.relative(REPO_ROOT, target),
          line: idx + 1,
          match: m[0],
          snippet: line.trim().slice(0, 120),
        });
      }
    });
  }

  for (const t of scanTargets) walk(t);
  return violations;
}

async function waitForApiResponse(predicate, { timeoutMs = 15000, label = 'API response' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = browser.apiResponses.find(predicate);
    if (match) return match;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

async function clickPopupButton(patternStr, { timeoutMs = 15000 } = {}) {
  const probe = () =>
    browser.evaluate((pat) => {
      const re = new RegExp(pat, 'i');
      const pop = document.querySelector('.leaflet-popup');
      if (!pop || getComputedStyle(pop).visibility === 'hidden') return null;
      const btn = Array.from(document.querySelectorAll('.leaflet-popup-content-wrapper button')).find(
        (b) => re.test((b.innerText || '').trim()),
      );
      if (!btn || getComputedStyle(btn).visibility === 'hidden') return null;
      btn.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = btn.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      if (!hit || (hit !== btn && !btn.contains(hit))) return null;
      return { x: cx, y: cy };
    }, [patternStr]);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const p1 = await probe();
    if (p1) {
      await new Promise((r) => setTimeout(r, 150));
      const p2 = await probe();
      if (p2 && Math.hypot(p2.x - p1.x, p2.y - p1.y) < 2) {
        await browser.clickPoint(p2.x, p2.y);
        return;
      }
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for visible clickable popup button /${patternStr}/i`);
}

async function runFastEarlyWarningScan() {
  await waitForApiResponse((r) => r.url.includes('/analytics/hydromet/'), { timeoutMs: 12000 }).catch(() => {});
  await waitForApiResponse((r) => r.url.includes('/analytics/triggers/'), { timeoutMs: 12000 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 350));

  await browser.evaluate(() => {
    const main = document.querySelector('main') || document.body;
    const labels = Array.from(main.querySelectorAll('label'));
    const geeLabel = labels.find((l) => /gee|earth engine|satellite/i.test(l.innerText || ''));
    const cb = geeLabel
      ? (geeLabel.querySelector('input[type="checkbox"]') ||
        (geeLabel.htmlFor ? document.getElementById(geeLabel.htmlFor) : null))
      : main.querySelector('input[type="checkbox"]');
    if (cb && cb.checked) cb.click();
  });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const pos = await browser.waitFor(() => {
      const btn = Array.from(document.querySelectorAll('main button')).find((b) =>
        /Run Early Warning Scan/i.test((b.innerText || '').trim()),
      );
      if (!btn) return null;
      btn.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = btn.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    }, [], { timeoutMs: 15000, label: 'Run Early Warning Scan button' });
    await new Promise((r) => setTimeout(r, 180));
    const pos2 = await browser.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('main button')).find((b) =>
        /Run Early Warning Scan/i.test((b.innerText || '').trim()),
      );
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    const target = pos2 && Math.hypot(pos2.x - pos.x, pos2.y - pos.y) < 4 ? pos2 : pos;
    await browser.clickPoint(target.x, target.y);
    await new Promise((r) => setTimeout(r, 250));
    const startedOrDone = await browser.evaluate(() => {
      const main = document.querySelector('main');
      const txt = main?.innerText || '';
      return /Scoring lakes|View GLOF Basin/i.test(txt) || (main?.querySelectorAll('table tbody tr').length || 0) > 0;
    });
    if (startedOrDone || browser.apiResponses.some((r) => r.url.includes('/early-warning/monitor'))) {
      return;
    }
  }
}

async function auditInteractiveModals(prefix) {
  // 1. Guided Tour Modal
  await browser.clickByText('header button', '^Tour$');
  await browser.waitForSelector('[role="dialog"][aria-label="GLOF Portal Guided Tour"]');
  await browser.waitForText('1\\s*/\\s*4');
  await assertNoLiveWordInDom(`${prefix}-TourModal`);
  await assertNoUserGuideInDom(`${prefix}-TourModal`);
  await browser.clickSelector('[role="dialog"][aria-label="GLOF Portal Guided Tour"] button[aria-label="Close tour"]');
  await browser.waitFor(
    () => !document.querySelector('[role="dialog"][aria-label="GLOF Portal Guided Tour"]'),
    [],
    { label: 'Tour modal closed' },
  );

  // 2. Quick Jump Command Palette (Ctrl+K)
  await browser.clickSelector('[data-testid="quick-jump-trigger"]');
  await browser.waitForSelector('[role="dialog"][aria-label="Quick Jump Command Palette"]');
  await assertNoLiveWordInDom(`${prefix}-QuickJumpPalette`);
  await assertNoUserGuideInDom(`${prefix}-QuickJumpPalette`);
  await browser.clickByText('[role="dialog"][aria-label="Quick Jump Command Palette"] button', '^ESC$');
  await browser.waitFor(
    () => !document.querySelector('[role="dialog"][aria-label="Quick Jump Command Palette"]'),
    [],
    { label: 'Quick Jump palette closed' },
  );

  // 3. Providers Telemetry Drawer
  await browser.clickByText('header button', '^Providers$');
  await browser.waitForSelector('[role="dialog"][aria-label="Upstream Provider Telemetry"]');
  await assertNoLiveWordInDom(`${prefix}-ProvidersDrawer`);
  await assertNoUserGuideInDom(`${prefix}-ProvidersDrawer`);
  await browser.clickByText('[role="dialog"][aria-label="Upstream Provider Telemetry"] button', '^Close$');
  await browser.waitFor(
    () => !document.querySelector('[role="dialog"][aria-label="Upstream Provider Telemetry"]'),
    [],
    { label: 'Providers drawer closed' },
  );

  // 4. Flood Corridor Drawer on Sentinel Command
  await navigateTab(TABS.command);
  await browser.waitForSelector('.leaflet-container');
  const hasLayersClose = await browser.evaluate(() =>
    Boolean(document.querySelector('[aria-label="Close Map Layers panel"]')),
  );
  if (hasLayersClose) {
    await browser.clickSelector('[aria-label="Close Map Layers panel"]');
  }
  const pt = await findClickableMarkerPoint();
  await browser.clickPoint(pt.x, pt.y);
  await clickPopupButton('Trace Flood Corridor');
  await browser.waitForText('GLOF Outburst Routing Trace');
  await assertNoLiveWordInDom(`${prefix}-FloodCorridorDrawer`);
  await assertNoUserGuideInDom(`${prefix}-FloodCorridorDrawer`);
  await browser.clickSelector('[aria-label="Close flood corridor overlay"]');
}

async function openRegisterLakeForm() {
  const inputSel = 'main input[placeholder*="Attabad Lake"]';
  const alreadyVisible = await browser.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }, [inputSel]);
  if (alreadyVisible) return;
  await navigateTab(TABS.satelliteLab);
  await browser.waitForSelector(inputSel, { timeoutMs: 15000 });
}

before(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glof_e2e_ui_suite_'));
  if (!uiUrl) {
    uiHarness = await createIsolatedUiHarness({
      apiBaseUrl: API_BASE_URL,
      tempRoot: path.join(tempRoot, 'harness'),
    });
    uiUrl = uiHarness.uiUrl;
  }
  browser = await new CdpBrowser({
    uiOrigin: new URL(uiUrl).origin,
    apiOrigin: new URL(API_BASE_URL).origin,
    userDataDir: path.join(tempRoot, 'cdp_profile'),
  }).launch();
});

after(async () => {
  if (browser) {
    await browser.close();
  }
  if (uiHarness) {
    await uiHarness.cleanup();
  }
  if (tempRoot && fs.existsSync(tempRoot)) {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    } catch {
      // Ignore residual Windows Crashpad file handle lock after browser process tree kill
    }
  }
});

// ==============================================================================
// TIER 1 — SMOKE & CORE HAPPY PATHS (F1–F9)
// ==============================================================================
describe('Tier 1 — UI & GIS Core Happy Paths', { skip: !tierEnabled(1) }, () => {
  it('T1.1 LandingPage elements, 9 Workspaces strip, dual launch CTAs & portal inventory hydration', async () => {
    await openLanding();

    const landingSummary = await browser.evaluate(() => {
      const h1 = document.querySelector('h1')?.innerText?.trim() || '';
      const svg = document.querySelector('svg[viewBox="0 0 1400 800"]');
      const pathCount = svg ? svg.querySelectorAll('path').length : 0;
      const body = document.body.innerText;
      const expectedCards = [
        'Multi-Source Detection',
        'Flood Monitoring',
        'GLOF Basins',
        'Hybrid Historical',
        'Population Exposure',
        'Find Lake & Assessment',
      ];
      const missingCards = expectedCards.filter((c) => !body.includes(c));
      const upperBody = body.toUpperCase();
      const hasPipeline =
        upperBody.includes('DETECTION PIPELINE') &&
        upperBody.includes('1 · GEE S2') &&
        upperBody.includes('4 · INVENTORY');
      const hasNineWorkspaces =
        upperBody.includes('9 WORKSPACES') &&
        upperBody.includes('01 · SENTINEL COMMAND') &&
        upperBody.includes('09 · QGIS & OGC HUB');
      return { h1, pathCount, missingCards, hasPipeline, hasNineWorkspaces };
    });

    assert.match(
      landingSummary.h1.replace(/\s+/g, ' '),
      /Every glacial lake, watched before it breaks the valley\./,
    );
    assert.equal(landingSummary.pathCount, 6);
    assert.deepEqual(landingSummary.missingCards, []);
    assert.equal(landingSummary.hasPipeline, true);
    assert.equal(landingSummary.hasNineWorkspaces, true);

    await assertNoLiveWordInDom('LandingPage');
    await assertNoUserGuideInDom('LandingPage');

    // Secondary CTA: Launch Command Dashboard ->
    await browser.clickByText('button', 'Launch Command Dashboard');
    await browser.waitForText('Total Lakes:\\s*[4-9]\\d');
    const markerCount = await browser.evaluate(
      () => document.querySelectorAll('.leaflet-marker-pane .custom-3d-marker').length,
    );
    assert.ok(markerCount >= 46, `Expected >=46 map markers, got ${markerCount}`);
    assertCleanBrowserHealth();
  });

  it(
    'T1.2 All 9 Single-Purpose Sidebar Tabs render cleanly with distinct headings and zero JS errors',
    { skip: IS_BASELINE ? 'Baseline mode: 9-tab UI not active' : false },
    async () => {
      await enterPortal();

      const navSummary = await browser.evaluate((expectedIds) => {
        const found = expectedIds.map((id) => {
          const el = document.querySelector(`[data-testid="nav-tab-${id}"]`);
          const dataTabEl = document.querySelector(`[data-tab="${id}"]`);
          return {
            id,
            hasTestId: Boolean(el),
            hasDataTab: Boolean(dataTabEl),
            text: (el?.innerText || dataTabEl?.innerText || '').trim(),
          };
        });
        return found;
      }, [ALL_NINE_TABS.map((t) => t.id)]);

      for (const item of navSummary) {
        assert.ok(item.hasTestId, `Missing sidebar nav button [data-testid="nav-tab-${item.id}"]`);
        assert.ok(item.hasDataTab, `Missing [data-tab="${item.id}"] on nav button`);
        assert.ok(item.text.length > 0, `Empty label on nav-tab-${item.id}`);
      }

      const seenHeadings = new Set();
      for (const tabSpec of ALL_NINE_TABS) {
        await navigateTab(tabSpec);
        const info = await browser.evaluate(() => ({
          h2: (document.querySelector('header h2')?.innerText || '').trim(),
          mainLen: (document.querySelector('main')?.innerText || '').trim().length,
          stackedTablists: document.querySelectorAll('main [role="tablist"], [aria-label*="sub-views" i]').length,
        }));
        assert.ok(info.mainLen > 20, `Tab ${tabSpec.id} rendered empty content`);
        if (tabSpec.id === 'command') {
          assert.equal(
            info.stackedTablists,
            0,
            'Sentinel Command must not render stacked sub-views tablists',
          );
        }
        if (info.h2) {
          seenHeadings.add(info.h2);
        }
        await assertNoLiveWordInDom(`tab:${tabSpec.id}`);
        await assertNoUserGuideInDom(`tab:${tabSpec.id}`);
      }
      assert.equal(
        seenHeadings.size,
        9,
        `Expected 9 distinct tab headings across all 9 tabs, got ${JSON.stringify([...seenHeadings])}`,
      );
      assertCleanBrowserHealth();
    },
  );

  it('T1.3 Sentinel Command MapView GIS controls: 4 basemaps, Layers toggle, WGS84 cursor telemetry', async () => {
    await enterPortal();

    const basemaps = [
      ['Google Hybrid', 'lyrs=s,h'],
      ['Google Satellite', 'lyrs=s'],
      ['Google Terrain', 'lyrs=p'],
      ['Google Streets', 'lyrs=m'],
      ['Dark GIS', 'dark_all'],
    ];
    for (const [btnLabel, expectedUrlToken] of basemaps) {
      await browser.clickByText('button', `^${btnLabel}$`);
      await browser.waitFor(
        (token) =>
          Array.from(document.querySelectorAll('.leaflet-tile')).some((img) =>
            (img.getAttribute('src') || '').includes(token),
          ),
        [expectedUrlToken],
        { timeoutMs: 8000, label: `basemap tile src containing ${expectedUrlToken}` },
      );
    }

    await browser.waitForText('Map Layers');
    const pathsBefore = await browser.evaluate(
      () => document.querySelectorAll('.leaflet-overlay-pane svg path.leaflet-interactive').length,
    );
    await browser.clickByText('label, button, span', 'Provincial Boundary');
    const pathsAfter = await browser.evaluate(
      () => document.querySelectorAll('.leaflet-overlay-pane svg path.leaflet-interactive').length,
    );
    assert.notEqual(
      pathsAfter,
      pathsBefore,
      'Toggling Provincial Boundary should change .leaflet-interactive SVG path count',
    );
    await browser.clickByText('label, button, span', 'Provincial Boundary');

    await browser.clickByText('button', 'Layers');
    await browser.waitFor(() => !document.body.innerText.includes('Map Layers'), [], {
      label: 'Map Layers panel hidden',
    });
    await browser.clickByText('button', 'Layers');
    await browser.waitForText('Map Layers');

    const mapRect = await browser.evaluate(() => {
      const container = document.querySelector('.leaflet-container');
      container.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = container.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    const readCoords = () =>
      browser.evaluate(() => {
        const el = Array.from(document.querySelectorAll('div, span')).find(
          (n) =>
            n.children.length <= 4 &&
            (n.innerText || '').includes('WGS84 (EPSG:4326)') &&
            (n.innerText || '').length < 120,
        );
        return el ? el.innerText : '';
      });
    await browser.moveMouse(mapRect.left + mapRect.width * 0.30, mapRect.top + mapRect.height * 0.55);
    await new Promise((r) => setTimeout(r, 80));
    const coords1 = await readCoords();
    await browser.moveMouse(mapRect.left + mapRect.width * 0.52, mapRect.top + mapRect.height * 0.72);
    await new Promise((r) => setTimeout(r, 80));
    const coords2 = await readCoords();
    assert.match(coords1, /Lat:\s*\d+\.\d+/);
    assert.match(coords2, /Lon:\s*\d+\.\d+/);
    assert.notEqual(coords1, coords2, 'WGS84 cursor telemetry did not update on mousemove');
    assertCleanBrowserHealth();
  });

  it('T1.4 Lake popup -> Flood Corridor trace -> SITREP PDF link', async () => {
    await enterPortal();
    await browser.clickByText('button', 'Layers');

    const pt = await findClickableMarkerPoint();
    await browser.clickPoint(pt.x, pt.y);
    await clickPopupButton('Trace Flood Corridor');
    await browser.waitForText('GLOF Outburst Routing Trace');

    const corridorInfo = await browser.evaluate(() => {
      const text = document.body.innerText;
      const link = document.querySelector('a[href*="/reports/sitrep/"]');
      return {
        hasQp: text.includes('PEAK DISCHARGE (Qp)'),
        hasVol: text.includes('OUTBURST VOLUME'),
        hasFeeder: text.includes('GLACIER FEEDER'),
        hasLength: text.includes('CORRIDOR LENGTH'),
        sitrepHref: link ? link.getAttribute('href') : null,
      };
    });
    assert.equal(corridorInfo.hasQp, true);
    assert.equal(corridorInfo.hasVol, true);
    assert.equal(corridorInfo.hasFeeder, true);
    assert.equal(corridorInfo.hasLength, true);
    assert.ok(corridorInfo.sitrepHref, 'Missing SITREP PDF link');

    const pdfUrl = new URL(corridorInfo.sitrepHref, uiUrl).toString();
    const pdfRes = await fetch(pdfUrl);
    assert.equal(pdfRes.status, 200);
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    const header = Buffer.from(pdfBytes.slice(0, 5)).toString('ascii');
    assert.equal(header, '%PDF-');
    assertCleanBrowserHealth();
  });

  it('T1.5 Spatial Proximity Query mode (60 km radius)', async () => {
    await enterPortal();
    await browser.clickByText('button', 'Layers');

    await browser.clickByText('button', 'Spatial Query');
    await browser.waitForText('Spatial Proximity Mode Active:');
    await browser.clickByText('button', '^60 km$');
    await browser.waitForText('Radius Query \\(60 km ON\\)');

    const pt = await findOpenMapPoint();
    await browser.clickPoint(pt.x, pt.y);
    await browser.waitForText('Lakes Within 60 km');
    assertCleanBrowserHealth();
  });

  it(
    'T1.6 GeoJSON & Tabular CSV export triggers across Sentinel Command & QGIS/OGC Hub',
    { skip: IS_BASELINE ? 'Baseline mode: 9-tab GIS Hub not active' : false },
    async () => {
      await enterPortal();
      browser.clearTelemetry();
      await browser.clickByText('main button, button', 'GeoJSON');
      const deadline = Date.now() + 8000;
      let geojsonCall = null;
      while (Date.now() < deadline) {
        geojsonCall = browser.apiResponses.find(
          (r) => r.url.includes('/lakes/geojson') || r.url.includes('/reports/export/geojson'),
        );
        if (geojsonCall) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(geojsonCall, 'Expected GeoJSON export API request');
      assert.equal(geojsonCall.status, 200);

      await navigateTab(TABS.ogcHub);
      browser.clearTelemetry();
      const csvTs = Date.now();
      await browser.clickByText('main button', 'CSV|Export CSV');
      await waitForExportResult({
        urlRegex: /\/reports\/export\/csv/i,
        filenamePattern: '\\.csv$',
        minTimestamp: csvTs - 1000,
      });

      browser.clearTelemetry();
      const geoTs = Date.now();
      await browser.clickByText('main button', 'GeoJSON|Export GeoJSON');
      await waitForExportResult({
        urlRegex: /\/reports\/export\/geojson|\/lakes\/geojson/i,
        filenamePattern: '\\.geo?json$',
        minTimestamp: geoTs - 1000,
      });
      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.7 Showcase controls across Command, Basin Cascade & Lake Registry (Zones, Choropleth, Quick-Jump, Tour, Providers, Dossier, Radar)',
    { skip: IS_BASELINE ? 'Baseline mode: Showcase controls not active' : false },
    async () => {
      await enterPortal();

      // Command tab: Scale bar, Zone toggles, Choropleth, Quick-Jump
      await browser.waitForSelector('.leaflet-control-scale-line');
      const layersOpen = await browser.evaluate(() =>
        /map layers/i.test(document.body.innerText || ''),
      );
      if (!layersOpen) {
        await browser.clickByText('button', 'Layers');
      }
      await browser.clickByText('label, button, span', 'Danger Zone');
      await browser.clickByText('label, button, span', 'Warning Zone');

      await browser.clickByText('button[role="switch"], label', 'District Risk Choropleth|Choropleth');
      const districtDeadline = Date.now() + 12000;
      while (Date.now() < districtDeadline) {
        const hasDistrictsApi = browser.apiResponses.some(
          (r) => r.url.includes('/analytics/districts') && r.status === 200,
        );
        if (hasDistrictsApi) break;
        await new Promise((r) => setTimeout(r, 120));
      }
      await browser.waitFor(
        () => {
          const frame =
            document.querySelector('.hud-frame[data-choropleth-loading]') ||
            document.querySelector('.leaflet-container')?.closest('.hud-frame');
          if (!frame || frame.getAttribute('data-choropleth-loading') !== 'false') {
            return false;
          }
          return /District Hazard Density/i.test(document.body?.innerText || '');
        },
        [],
        { timeoutMs: 12000, label: 'Choropleth loading=false and District Hazard Density legend' },
      );

      const jumpInputSel =
        'main input[placeholder*="Quick-jump" i], main input[placeholder*="Jump" i], main input[placeholder*="Quick" i]';
      await browser.waitForSelector(jumpInputSel);
      await browser.typeInto(jumpInputSel, 'Attabad');
      await browser.clickByText('#quick-jump-listbox [role="option"], #quick-jump-listbox button', 'Attabad Lake');
      await browser.waitFor(
        () => {
          if (document.querySelector('#quick-jump-listbox')) return false;
          const frame =
            document.querySelector('.hud-frame[data-map-zoom]') ||
            document.querySelector('.leaflet-container')?.closest('.hud-frame');
          const zoom = Number(frame?.getAttribute('data-map-zoom') || 0);
          return zoom >= 11;
        },
        [],
        { timeoutMs: 12000, label: 'Quick-Jump close and map zoom >= 11' },
      );
      const hasLayersPanelClose = await browser.evaluate(() =>
        Boolean(document.querySelector('[aria-label="Close Map Layers panel"]')),
      );
      if (hasLayersPanelClose) {
        await browser.clickSelector('[aria-label="Close Map Layers panel"]');
      }
      await browser.evaluate(() => {
        const mapEl = document.querySelector('.leaflet-container');
        mapEl?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      });
      await new Promise((r) => setTimeout(r, 1200));

      let popupReady = false;
      for (let clickAttempt = 0; clickAttempt < 3 && !popupReady; clickAttempt += 1) {
        let pt = null;
        const settleDeadline = Date.now() + 15000;
        while (Date.now() < settleDeadline) {
          const p1 = await findClickableMarkerPoint();
          await new Promise((r) => setTimeout(r, 180));
          const p2 = await findClickableMarkerPoint();
          if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 2) {
            pt = p2;
            break;
          }
        }
        assert.ok(pt, 'Expected stable clickable marker coordinates after Quick-Jump');
        await browser.clickPoint(pt.x, pt.y);
        try {
          await browser.waitFor(
            () =>
              Array.from(document.querySelectorAll('.leaflet-popup-content-wrapper button')).some((b) =>
                /Trace Flood Corridor/i.test(b.textContent || ''),
              ),
            [],
            { timeoutMs: 3500, label: 'Trace Flood Corridor popup button' },
          );
          popupReady = true;
        } catch {
          await new Promise((r) => setTimeout(r, 400));
        }
      }
      await clickPopupButton('Trace Flood Corridor');
      await browser.waitForText('GLOF Outburst Routing Trace');
      await browser.clickByText('button', 'Breach Sim|Simulate Breach');
      await browser.waitForText('Froehlich|Costa|Walder');
      await browser.waitForSelector('.recharts-wrapper .recharts-area, .recharts-wrapper svg');

      // Guided Showcase Tour
      await browser.clickByText('header button', '^Tour$');
      await browser.waitForText('1\\s*/\\s*4');
      await assertNoLiveWordInDom('TourModal');
      await assertNoUserGuideInDom('TourModal');
      await browser.clickByText('[role="dialog"] button', '^Next');
      await browser.waitForText('2\\s*/\\s*4');
      await browser.clickByText('[role="dialog"] button', '^Next');
      await browser.waitForText('3\\s*/\\s*4');
      await browser.clickByText('[role="dialog"] button', '^Next');
      await browser.waitForText('4\\s*/\\s*4');
      await browser.clickByText('[role="dialog"] button', 'Finish|Done|Close');

      // Provider Telemetry Drawer + Zero-"live" / Zero-Guide check while open
      await browser.clickByText('header button', '^Providers$');
      await browser.waitForText('Open-Meteo|USGS');
      await assertNoLiveWordInDom('ProvidersDrawer');
      await assertNoUserGuideInDom('ProvidersDrawer');
      await browser.clickByText('[role="dialog"] button', '^Close$|^×$');

      // Basin Cascade dedicated tab
      await navigateTab(TABS.basins);
      const hasCascade = await browser.evaluate(() =>
        /Domino|Cascade/i.test(document.body.innerText || ''),
      );
      if (!hasCascade) {
        await browser.clickByText('button', 'Load GLOF Basins|Refresh Basins|Basin Cascade|GLOF Basins');
      }
      await browser.waitForText('Domino|Cascade');

      // Lake Registry dedicated tab: Search + Dossier Modal + Radar Compare
      await navigateTab(TABS.registry);
      await browser.waitForSelector(INVENTORY_READY_SEL, { timeoutMs: 15000 });
      await browser.typeInto(INVENTORY_SEARCH_SEL, 'Attabad');
      await waitForMainText('Attabad Lake');
      await browser.clickByText('main table button', '^Details$');
      await browser.waitForSelector('[role="dialog"]');
      await browser.waitForText('P10|P50|P90');
      await browser.waitForSelector('[role="dialog"] .recharts-wrapper');
      await assertNoLiveWordInDom('LakeDossierModal');
      await assertNoUserGuideInDom('LakeDossierModal');
      await browser.clickByText('[role="dialog"] button', '^×$|Close');

      await browser.typeInto(INVENTORY_SEARCH_SEL, '');
      await browser.clickByText('main button', 'Compare|Comparison');
      await browser.waitForSelector('.recharts-radar-polygon, .recharts-polar-grid');

      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.8 Satellite Lab: GEE XYZ Overlays, Temporal Swipe Comparator, ROI Scanner, Detection Cascade & km²/yr Chart',
    { skip: IS_BASELINE ? 'Baseline mode: Satellite Lab not active' : false },
    async () => {
      await enterPortal();
      browser.clearTelemetry();
      await navigateTab(TABS.satelliteLab);

      const apiDeadline = Date.now() + 12000;
      let hasTimeSeries = false;
      let hasSwipeCompare = false;
      while (Date.now() < apiDeadline) {
        hasTimeSeries = browser.apiResponses.some(
          (r) => r.url.includes('/analytics/time-series/') && r.status === 200,
        );
        hasSwipeCompare = browser.apiResponses.some(
          (r) =>
            (r.url.includes('/analytics/sentinel-compare/') ||
              r.url.includes('/gee/temporal-change')) &&
            r.status === 200,
        );
        if (hasTimeSeries && hasSwipeCompare) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(hasTimeSeries, 'Expected 200 /analytics/time-series/{id} response in Satellite Lab');
      assert.ok(hasSwipeCompare, 'Expected 200 temporal/sentinel compare response in Satellite Lab');

      // Verify GEE / ROI / Detection controls present in Satellite Lab
      await waitForMainText('NDWI|SAR|Sentinel|ROI|Detect|Expansion');

      // Exercise GEE XYZ overlay buttons -> /gee/tiles/{layer}
      const geeButtons = [
        ['Sentinel-2 RGB', '/gee/tiles/s2_rgb'],
        ['Sentinel-1 SAR', '/gee/tiles/s1_sar'],
        ['SRTM Slope', '/gee/tiles/srtm_slope'],
      ];
      for (const [btnPat, expectedPath] of geeButtons) {
        browser.clearTelemetry();
        await browser.clickByText('main button', btnPat);
        await waitForApiResponse(
          (r) => r.url.includes(expectedPath) && r.status === 200,
          { timeoutMs: 12000, label: `200 ${expectedPath} after clicking ${btnPat}` },
        );
        const pressed = await browser.evaluate((pat) => {
          const re = new RegExp(pat, 'i');
          const btn = Array.from(document.querySelectorAll('main button')).find((b) =>
            re.test((b.innerText || b.textContent || '').trim()),
          );
          return btn?.getAttribute('aria-pressed');
        }, [btnPat]);
        assert.equal(pressed, 'true', `Expected aria-pressed="true" on "${btnPat}"`);
      }

      // Exercise Draw-Your-Own ROI Scanner -> POST /gee/analyze-roi
      browser.clearTelemetry();
      await browser.clickByText('main button', 'Scan Current Map View|Scan Drawn ROI');
      await waitForApiResponse(
        (r) => r.url.includes('/gee/analyze-roi') && r.status === 200,
        { timeoutMs: 25000, label: '200 /gee/analyze-roi' },
      );
      await waitForMainText('ROI Water Candidates');

      const swipeInfo = await browser.evaluate(() => {
        const readSnapshot = (root) => {
          const nodes = [root, ...Array.from(root.querySelectorAll('*'))];
          const styleSig = nodes
            .map((el) => {
              const s = el.style;
              return `${s.clipPath || ''}|${s.clip || ''}|${s.width || ''}|${s.left || ''}|${s.transform || ''}`;
            })
            .filter((sig) => sig !== '||||')
            .join(';');
          const imgs = Array.from(root.querySelectorAll('img'));
          const loadedImages = imgs.filter((img) => img.complete && img.naturalWidth > 0).length;
          const hasCanvasOrTiles = Array.from(
            root.querySelectorAll('canvas, .leaflet-tile'),
          ).some((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          });
          return {
            styleSig,
            text: (root.innerText || '').replace(/\s+/g, ' ').trim(),
            loadedImages,
            imgCount: imgs.length,
            hasCanvasOrTiles,
          };
        };

        const slider =
          document.querySelector('main input[type="range"][aria-label*="swipe" i]') ||
          document.querySelector('main [data-testid*="swipe" i] input[type="range"]') ||
          document.querySelector('main [aria-label*="swipe" i] input[type="range"]') ||
          document.querySelector('main [data-testid*="swipe" i][role="slider"]') ||
          document.querySelector('main [aria-label*="swipe" i][role="slider"]') ||
          document.querySelector('main [data-testid*="swipe" i]') ||
          document.querySelector('main [aria-label*="swipe" i]');
        if (!slider) return { found: false };

        const container =
          (slider.tagName === 'INPUT'
            ? slider.parentElement?.closest('[data-testid*="swipe" i]') || slider.parentElement
            : slider.closest('[data-testid*="swipe" i]')) ||
          slider.closest('[aria-label*="swipe" i]')?.parentElement ||
          slider.parentElement ||
          document.querySelector('main');
        const beforeSnap = readSnapshot(container);
        const beforeAria = slider.getAttribute('aria-valuenow');
        const isRangeInput = slider.tagName === 'INPUT' && slider.type === 'range';

        if (isRangeInput) {
          const beforeVal = slider.value;
          const nextVal = Number(beforeVal) >= 60 ? '25' : '75';
          const setter = Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            'value',
          )?.set;
          setter.call(slider, nextVal);
          slider.dispatchEvent(new Event('input', { bubbles: true }));
          slider.dispatchEvent(new Event('change', { bubbles: true }));
          return {
            found: true,
            isRangeInput: true,
            beforeVal,
            afterVal: slider.value,
            beforeAria,
            beforeSnap,
          };
        }

        const r = slider.getBoundingClientRect();
        return {
          found: true,
          isRangeInput: false,
          rect: { left: r.left, top: r.top, width: r.width, height: r.height },
          beforeAria,
          beforeSnap,
        };
      });
      assert.ok(
        swipeInfo.found,
        'Expected explicit Sentinel swipe slider/handle inside Satellite Lab',
      );

      if (!swipeInfo.isRangeInput && swipeInfo.rect) {
        const startX = swipeInfo.rect.left + swipeInfo.rect.width / 2;
        const startY = swipeInfo.rect.top + swipeInfo.rect.height / 2;
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: startX,
          y: startY,
          button: 'none',
        });
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: startX,
          y: startY,
          button: 'left',
          clickCount: 1,
        });
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: startX + 80,
          y: startY,
          button: 'left',
        });
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: startX + 80,
          y: startY,
          button: 'left',
          clickCount: 1,
        });
      }

      const swipeAfter = await browser.waitFor(
        () => {
          const slider =
            document.querySelector('main input[type="range"][aria-label*="swipe" i]') ||
            document.querySelector('main [data-testid*="swipe" i] input[type="range"]') ||
            document.querySelector('main [aria-label*="swipe" i] input[type="range"]') ||
            document.querySelector('main [data-testid*="swipe" i][role="slider"]') ||
            document.querySelector('main [aria-label*="swipe" i][role="slider"]') ||
            document.querySelector('main [data-testid*="swipe" i]') ||
            document.querySelector('main [aria-label*="swipe" i]');
          const container =
            (slider?.tagName === 'INPUT'
              ? slider.parentElement?.closest('[data-testid*="swipe" i]') || slider.parentElement
              : slider?.closest('[data-testid*="swipe" i]')) ||
            slider?.closest('[aria-label*="swipe" i]')?.parentElement ||
            slider?.parentElement ||
            document.querySelector('main');
          const nodes = container ? [container, ...Array.from(container.querySelectorAll('*'))] : [];
          const styleSig = nodes
            .map((el) => {
              const s = el.style;
              return `${s.clipPath || ''}|${s.clip || ''}|${s.width || ''}|${s.left || ''}|${s.transform || ''}`;
            })
            .filter((sig) => sig !== '||||')
            .join(';');
          const imgs = container ? Array.from(container.querySelectorAll('img')) : [];
          const loadedImages = imgs.filter((img) => img.complete && img.naturalWidth > 0).length;
          const hasCanvasOrTiles = container
            ? Array.from(container.querySelectorAll('canvas, .leaflet-tile')).some((el) => {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
              })
            : false;
          if (!(loadedImages >= 1 || hasCanvasOrTiles)) {
            return null;
          }
          return {
            styleSig,
            text: (container?.innerText || '').replace(/\s+/g, ' ').trim(),
            ariaVal: slider?.getAttribute('aria-valuenow') ?? null,
            loadedImages,
            hasCanvasOrTiles,
          };
        },
        [],
        { timeoutMs: 12000, label: 'rendered comparator imagery in swipe container' },
      );

      const domChanged =
        swipeAfter.styleSig !== swipeInfo.beforeSnap.styleSig ||
        swipeAfter.text !== swipeInfo.beforeSnap.text ||
        swipeAfter.ariaVal !== swipeInfo.beforeAria;
      assert.ok(
        domChanged,
        'Swipe interaction must update visual clipPath/width/left/aria-valuenow or label in swipe container',
      );
      assert.ok(
        swipeAfter.loadedImages >= 1 || swipeAfter.hasCanvasOrTiles,
        'Expected rendered comparator imagery (loaded img or visible tile/canvas) in swipe container',
      );

      // Exercise 4-Step Satellite Detection Cascade -> GET /gee/detect-lakes
      browser.clearTelemetry();
      await browser.clickByText('main button', '^Run Satellite Detection$');
      await waitForApiResponse(
        (r) => r.url.includes('/gee/detect-lakes') && r.status === 200,
        { timeoutMs: 90000, label: '200 /gee/detect-lakes' },
      );
      await waitForMainText('Save \\d+ Lakes|lakes ·');

      await browser.waitForSelector(
        'main .recharts-wrapper svg path.recharts-line-curve, main .recharts-wrapper svg path.recharts-area-curve, main .recharts-wrapper svg .recharts-bar-rectangle',
      );
      await waitForMainText('km²/y|km²/yr|km2/y');
      await waitForMainText('Outlier|Anomaly|Z-score');
      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.9 Breach Simulator: Hydrological Breach Modeler, Roads/Bridges/Villages Exposure & OGC WMS/XYZ Overlay',
    { skip: IS_BASELINE ? 'Baseline mode: Breach Simulator not active' : false },
    async () => {
      await enterPortal();
      browser.clearTelemetry();
      await navigateTab(TABS.breach);

      await waitForMainText('Froehlich|Costa|Ensemble Peak|m³/s');
      await waitForMainText('\\bETA\\b|\\b\\d+(?:\\.\\d+)?\\s*min\\b');
      await browser.waitForSelector('main .recharts-wrapper svg');

      const expDeadline = Date.now() + 12000;
      let hasExposure = false;
      while (Date.now() < expDeadline) {
        hasExposure = browser.apiResponses.some(
          (r) => r.url.includes('/analytics/exposure/') && r.status === 200,
        );
        if (hasExposure) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(hasExposure, 'Expected 200 /analytics/exposure/{id} response on Breach Simulator');
      await waitForMainText('\\bRoad');
      await waitForMainText('\\bBridge');
      await waitForMainText('\\bVillage');

      const overlaySel = 'main label, main button, .leaflet-control label, .leaflet-control button';
      const hasOverlayBtn = await browser.evaluate((sel) => {
        const re = /Inundation Zones|Bathymetry/i;
        return Array.from(document.querySelectorAll(sel)).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && re.test((el.innerText || el.textContent || '').trim());
        });
      }, [overlaySel]);

      if (!hasOverlayBtn) {
        await browser.clickByText('main button, .leaflet-control button', '^Layers$');
      }

      const readToggleState = () =>
        browser.evaluate((sel) => {
          const re = /Inundation Zones|Bathymetry/i;
          const el = Array.from(document.querySelectorAll(sel)).find((n) => {
            const r = n.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && re.test((n.innerText || n.textContent || '').trim());
          });
          if (!el) return null;
          const cb = el.querySelector('input[type="checkbox"]');
          return {
            checked: cb ? cb.checked : null,
            pressed: el.getAttribute('aria-pressed'),
            active: el.getAttribute('data-active'),
            cls: el.className || '',
            txt: (el.innerText || '').trim(),
          };
        }, [overlaySel]);

      const beforeToggle = await readToggleState();
      assert.ok(beforeToggle, 'Expected Inundation Zones / Bathymetry overlay control inside main/.leaflet-control');
      await browser.clickByText(overlaySel, 'Inundation Zones|Bathymetry');
      await new Promise((r) => setTimeout(r, 150));
      const afterToggle = await readToggleState();
      assert.notDeepEqual(
        afterToggle,
        beforeToggle,
        'Expected OGC overlay toggle state to change after click',
      );
      if (afterToggle.checked === false || afterToggle.pressed === 'false') {
        await browser.clickByText(overlaySel, 'Inundation Zones|Bathymetry');
      }

      const ogcDeadline = Date.now() + 10000;
      let hasOgcTile = false;
      while (Date.now() < ogcDeadline) {
        hasOgcTile = browser.apiResponses.some(
          (r) =>
            (r.url.includes('/ogc/wms') || r.url.includes('/ogc/tiles/')) && r.status === 200,
        );
        if (hasOgcTile) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(hasOgcTile, 'Expected 200 /ogc/wms or /ogc/tiles/ response on Breach Simulator');
      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.10 Trigger Watch: Hydro-Met Telemetry Charts (Water Level, Temp, Precip) & Threshold Bands',
    { skip: IS_BASELINE ? 'Baseline mode: Trigger Watch not active' : false },
    async () => {
      await enterPortal();
      browser.clearTelemetry();
      await navigateTab(TABS.triggers);

      const hmDeadline = Date.now() + 12000;
      let hasHydromet = false;
      while (Date.now() < hmDeadline) {
        hasHydromet = browser.apiResponses.some(
          (r) => r.url.includes('/analytics/hydromet/') && r.status === 200,
        );
        if (hasHydromet) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(hasHydromet, 'Expected 200 /analytics/hydromet/{id} response on Trigger Watch');

      await waitForMainText('Water Level');
      await waitForMainText('Air Temp|Temperature');
      await waitForMainText('Precipitation');
      await waitForMainText('\\bWatch\\b');
      await waitForMainText('\\bWarning\\b');
      await waitForMainText('\\bCritical\\b');
      await waitForMainText('\\b(m|meters)\\b');
      await waitForMainText('°C');
      await waitForMainText('\\bmm\\b');

      const chartCount = await browser.evaluate(
        () => document.querySelectorAll('main .recharts-wrapper svg').length,
      );
      assert.ok(chartCount >= 3, `Expected >=3 Recharts telemetry SVGs inside main, got ${chartCount}`);
      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.11 QGIS & OGC Hub: OGC URLs, PyQGIS Guide & .qlr XML Download',
    { skip: IS_BASELINE ? 'Baseline mode: QGIS & OGC Hub not active' : false },
    async () => {
      await enterPortal();
      await navigateTab(TABS.ogcHub);

      await waitForMainText('/ogc/wfs');
      await waitForMainText('/ogc/wms');
      await waitForMainText('/ogc/tiles/');
      await waitForMainText('main_plugin\\.py');

      browser.clearTelemetry();
      const clickTs = Date.now();
      await browser.clickByText(
        'main button, main a',
        '^Download QGIS Layer Definition \\(\\.qlr\\)$',
      );

      const dl = await browser.waitForDownload({
        filenamePattern: '\\.qlr$',
        timeoutMs: 15000,
        minTimestamp: clickTs - 1000,
      });
      const qlrXml = fs.readFileSync(dl.filePath, 'utf-8');
      assertValidQlrXml(qlrXml);
      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.12 3D Terrain Twin renders active WebGL canvas or clean fallback with zero WebGL/console errors',
    { skip: IS_BASELINE ? 'Baseline mode: 3D Terrain Twin not active' : false },
    async () => {
      await enterPortal();
      browser.clearTelemetry();
      await navigateTab(TABS.terrain3d);

      const containerSel = '[data-testid="terrain-3d-view"]';
      await browser.waitForSelector(containerSel, { timeoutMs: 15000 });

      const terrainState = await browser.waitFor(
        (sel) => {
          const root = document.querySelector(sel);
          if (!root) return null;
          const rect = root.getBoundingClientRect();
          const canvases = Array.from(root.querySelectorAll('canvas'));
          const activeCanvas = canvases.find((c) => {
            const r = c.getBoundingClientRect();
            return c.width > 100 && c.height > 100 && r.width > 100 && r.height > 100;
          });
          const text = (root.innerText || '').trim();
          const hasExactFallbackBanner =
            /2\.5D Topographic Fallback Mode/i.test(text) &&
            /Hardware WebGL acceleration is unavailable/i.test(text);
          if (!activeCanvas && !(canvases.length === 0 && hasExactFallbackBanner)) {
            return null;
          }
          return {
            found: true,
            width: rect.width,
            height: rect.height,
            canvasCount: canvases.length,
            hasActiveCanvas: Boolean(activeCanvas),
            hasWebglContext: activeCanvas
              ? Boolean(activeCanvas.getContext('webgl2') || activeCanvas.getContext('webgl'))
              : false,
            canvasDims: activeCanvas
              ? {
                  w: activeCanvas.width,
                  h: activeCanvas.height,
                  cssW: activeCanvas.getBoundingClientRect().width,
                  cssH: activeCanvas.getBoundingClientRect().height,
                }
              : null,
            hasExactFallbackBanner,
            textLen: text.length,
          };
        },
        [containerSel],
        { timeoutMs: 15000, label: '3D Terrain Twin active WebGL canvas or exact 2.5D fallback banner' },
      );

      assert.equal(terrainState.found, true, 'Missing [data-testid="terrain-3d-view"]');
      assert.ok(terrainState.width > 100 && terrainState.height > 100, `Unexpected 3D container size: ${JSON.stringify(terrainState)}`);
      if (terrainState.hasActiveCanvas) {
        assert.ok(
          terrainState.canvasDims.w > 100 &&
            terrainState.canvasDims.h > 100 &&
            terrainState.canvasDims.cssW > 100 &&
            terrainState.canvasDims.cssH > 100,
          `Expected non-trivial 3D canvas dimensions (>100px), got ${JSON.stringify(terrainState.canvasDims)}`,
        );
        assert.equal(
          terrainState.hasWebglContext,
          true,
          'Expected active 3D <canvas> to have a valid WebGL2/WebGL context under SwiftShader',
        );
        await browser.clickByText('main button', 'Hunza / Shisper-Attabad|Karakoram Overview');
        await new Promise((r) => setTimeout(r, 250));
      } else {
        assert.equal(
          terrainState.canvasCount,
          0,
          `Expected 0 <canvas> elements in fallback mode, got ${terrainState.canvasCount}`,
        );
        assert.equal(
          terrainState.hasExactFallbackBanner,
          true,
          `Expected exact "2.5D Topographic Fallback Mode" banner when no <canvas> exists: ${JSON.stringify(terrainState)}`,
        );
      }
      assert.deepEqual(browser.webglErrors, [], `WebGL errors in 3D Terrain Twin: ${JSON.stringify(browser.webglErrors)}`);
      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.13 KASH-GLOF Lab renders S_geo, H_KASH, 4 pillars, plain-language guidance & peer-reviewed citations',
    { skip: IS_BASELINE ? 'Baseline mode: KASH-GLOF Lab not active' : false },
    async () => {
      await enterPortal();
      browser.clearTelemetry();
      await navigateTab(TABS.kashGlof);

      const kashDeadline = Date.now() + 12000;
      let hasKashApi = false;
      while (Date.now() < kashDeadline) {
        hasKashApi = browser.apiResponses.some(
          (r) => r.url.includes('/analytics/kash-glof') && r.status === 200,
        );
        if (hasKashApi) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(hasKashApi, 'Expected 200 /analytics/kash-glof response in KASH-GLOF Lab');

      await waitForMainText('KASH-GLOF');
      await waitForMainText('S_geo|Geomorphic');
      await waitForMainText('H_KASH|Hazard Index');
      await waitForMainText('Huggel|Allen|Rounce|Emmer|Veh|Zheng|Richardson');
      await waitForMainText('Low|Moderate|High|Critical');
      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.14 Zero-"Live" Policy: Static source scan (frontend/src + index.html) & Runtime DOM across all views',
    { skip: IS_BASELINE ? 'Baseline mode: Zero-Live enforcement runs post-M3' : false },
    async () => {
      const staticViolations = scanFrontendSourceForLiveWord();
      assert.deepEqual(
        staticViolations,
        [],
        `Found standalone "live" occurrences in frontend source (exempting aria-live): ${JSON.stringify(staticViolations, null, 2)}`,
      );

      await openLanding();
      await assertNoLiveWordInDom('LandingPage');
      await browser.clickByText('button', 'Enter Portal');
      await browser.waitForText('Total Lakes:\\s*[4-9]\\d');

      for (const tabSpec of ALL_NINE_TABS) {
        await navigateTab(tabSpec);
        await assertNoLiveWordInDom(`tab:${tabSpec.id}`);
      }
      await auditInteractiveModals('T1.14');
      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.15 Off-Website User Guide Policy: Zero USER_GUIDE/User Guide references in frontend source or rendered UI',
    { skip: IS_BASELINE ? 'Baseline mode: User Guide policy check runs post-M3' : false },
    async () => {
      const sourceViolations = scanFrontendSourceForUserGuide();
      assert.deepEqual(
        sourceViolations,
        [],
        `Found forbidden User Guide references in frontend source: ${JSON.stringify(sourceViolations, null, 2)}`,
      );

      const guidePath = path.join(REPO_ROOT, 'USER_GUIDE.md');
      if (fs.existsSync(guidePath)) {
        const content = fs.readFileSync(guidePath, 'utf-8');
        assert.ok(content.trim().length > 1000, 'USER_GUIDE.md is unexpectedly short');
        assert.match(content, /GLOF Portal/i);
        const codeBlocks = content.match(/```[\s\S]*?```/g) || [];
        for (const blk of codeBlocks) {
          assert.ok(
            blk.split(/\r?\n/).length <= 15,
            'USER_GUIDE.md should remain plain-language without large code-dump blocks',
          );
        }
      }

      await openLanding();
      await assertNoUserGuideInDom('LandingPage');
      await browser.clickByText('button', 'Enter Portal');
      await browser.waitForText('Total Lakes:\\s*[4-9]\\d');
      for (const tabSpec of ALL_NINE_TABS) {
        await navigateTab(tabSpec);
        await assertNoUserGuideInDom(`tab:${tabSpec.id}`);
      }
      assertCleanBrowserHealth();
    },
  );
});

// ==============================================================================
// TIER 2 — EDGE CASES, VALIDATION, MOBILE 390x844 & OFFLINE RESILIENCE
// ==============================================================================
describe('Tier 2 — Validation, Mobile Viewport & Offline Resilience', { skip: !tierEnabled(2) }, () => {
  it(
    'T2.1 Satellite Lab / Registry: Register New Lake validation & autocomplete auto-fill',
    { skip: IS_BASELINE ? 'Baseline mode: Register Lake not active' : false },
    async () => {
      await enterPortal();

      // Verify + Register Lake shortcut in Lake Registry navigates cleanly to Satellite Lab
      await navigateTab(TABS.registry);
      await browser.clickByText('main button', '\\+ Register Lake');
      await browser.waitForSelector('[data-tab="satellite-lab"][aria-current="page"]', {
        timeoutMs: 12000,
      });

      // Also verify direct navigation to Satellite Lab Register New Lake form
      await navigateTab(TABS.satelliteLab);
      const searchInputSel = 'main input[placeholder*="Attabad Lake"]';
      await browser.waitForSelector(searchInputSel, { timeoutMs: 15000 });

      await browser.clickByText('main button, button', '^Find Lake$');
      await browser.typeInto(searchInputSel, 'NonexistentGlacierXYZ999');
      await browser.clickByText('main button, button', '^Find Lake$');
      await new Promise((r) => setTimeout(r, 300));

      await browser.typeInto(searchInputSel, 'Atta');
      await waitForMainText('Attabad Lake');
      await browser.clickByText('main div[style*="cursor: pointer"] span, main button, main li', '^Attabad Lake$');

      const filled = await browser.evaluate(() => {
        const nums = Array.from(document.querySelectorAll('main input[type="number"]'));
        return nums.map((el) => Number(el.value));
      });
      assert.ok(filled.length >= 3);
      assert.ok(filled[0] > 0, `Expected Area auto-filled, got ${JSON.stringify(filled)}`);
      assert.ok(filled[1] > 30, `Expected Lat auto-filled, got ${JSON.stringify(filled)}`);
      assert.ok(filled[2] > 70, `Expected Lon auto-filled, got ${JSON.stringify(filled)}`);
      assertCleanBrowserHealth();
    },
  );

  it('T2.2 Mobile viewport (390x844) zero horizontal overflow & 9-tab responsive layout', async () => {
    await browser.clearTelemetry();
    await browser.setViewport(390, 844, true);
    await browser.goto(uiUrl);
    await browser.waitForSelector('h1');

    const landingWidth = await browser.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(
      landingWidth.scrollWidth <= 390,
      `LandingPage mobile horizontal overflow: scrollWidth=${landingWidth.scrollWidth} > 390`,
    );

    await browser.clickByText('button', 'Enter Portal');
    await browser.waitForText('Total Lakes:\\s*[4-9]\\d');

    if (!IS_BASELINE) {
      const portalWidth = await browser.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      assert.ok(
        portalWidth.scrollWidth <= 390,
        `Portal mobile horizontal overflow: scrollWidth=${portalWidth.scrollWidth} > 390`,
      );
      await browser.clickSelector(
        'button.mobile-nav-toggle, button[aria-label*="Toggle navigation sidebar" i]',
      );
      await browser.waitFor(
        (tabId) => {
          const el = document.querySelector(`[data-testid="nav-tab-${tabId}"], [data-tab="${tabId}"]`);
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= 390;
        },
        [TABS.ogcHub.id],
        { timeoutMs: 12000, label: 'mobile sidebar drawer slide-in complete for ogc-hub' },
      );
      await navigateTab(TABS.ogcHub);
      const ogcWidth = await browser.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(
        ogcWidth <= 390,
        `QGIS & OGC Hub mobile horizontal overflow: scrollWidth=${ogcWidth} > 390`,
      );
    }

    await browser.setViewport(1440, 900, false);
    assertCleanBrowserHealth();
  });

  it(
    'T2.3 Rename Modal Cancel & validation without mutating DB (+ zero-"live" in modal)',
    { skip: IS_BASELINE ? 'Baseline mode: Lake Registry not active' : false },
    async () => {
      await enterPortal();
      await navigateTab(TABS.registry);
      await browser.waitForSelector(INVENTORY_READY_SEL, { timeoutMs: 15000 });
      await browser.clickByText('main table button', '^Rename$');
      await browser.waitForText('Rename Lake');
      await new Promise((r) => setTimeout(r, 450));
      await assertNoLiveWordInDom('RenameModal');

      await browser.typeInto('input.input-3d[type="text"], [role="dialog"] input[type="text"]', '');
      await browser.clickByText('button', '^Save Name$');
      await browser.waitForSelector('[role="status"], [role="alert"], [aria-live]');

      await browser.clickByText('button', '^Cancel$');
      await browser.waitFor(() => !document.body.innerText.includes('Rename Lake'), [], {
        label: 'Rename modal closed',
      });
      assertCleanBrowserHealth();
    },
  );

  it(
    'T2.4 Lake Registry unknown/empty search & Unknown Lakes filter',
    { skip: IS_BASELINE ? 'Baseline mode: Lake Registry not active' : false },
    async () => {
      await enterPortal();
      await navigateTab(TABS.registry);
      await browser.waitForSelector(INVENTORY_READY_SEL, { timeoutMs: 15000 });

      await browser.typeInto(INVENTORY_SEARCH_SEL, 'ZZZZ_NO_SUCH_LAKE_999');
      await waitForMainText('No lakes match the current filter');

      await browser.typeInto(INVENTORY_SEARCH_SEL, '');
      await waitForMainText('Attabad Lake');

      await browser.clickByText('main button', 'Unknown Lakes');
      await waitForMainText('Show All Lakes');
      await browser.clickByText('main button', 'Show All Lakes');
      assertCleanBrowserHealth();
    },
  );

  it(
    'T2.5 Offline third-party CDN/API resilience in browser (Command Dossier + 3D Terrain Twin)',
    { skip: IS_BASELINE ? 'Baseline mode: offline showcase not active' : false },
    async () => {
      await enterPortal();
      await browser.blockExternalHosts([
        'open-meteo.com',
        'fonts.googleapis.com',
        'basemaps.cartocdn.com',
        'server.arcgisonline.com',
        'services.arcgisonline.com',
        'basemaps-api.arcgis.com',
        'earthengine.googleapis.com',
        's3.amazonaws.com',
      ]);

      try {
        await browser.clickByText('button', 'Layers');
        const pt = await findClickableMarkerPoint();
        await browser.clickPoint(pt.x, pt.y);
        await clickPopupButton('View Risk Assessment');
        await browser.waitForSelector('[role="dialog"]');
        await browser.waitForText('P10|P50|P90');
        await browser.clickByText('[role="dialog"] button', '^×$|Close');

        // Also ensure 3D Terrain Twin renders without uncaught errors when external tiles are blocked
        await navigateTab(TABS.terrain3d);
        await browser.waitForSelector('[data-testid="terrain-3d-view"]', { timeoutMs: 15000 });
        await new Promise((r) => setTimeout(r, 400));
      } finally {
        await browser.unblockExternalHosts();
      }
      assertCleanBrowserHealth();
    },
  );

  it(
    'T2.6 MapResizeController non-zero Leaflet bounds & Cross-Tab Lake Selection Sync to QGIS/OGC Hub .qlr',
    { skip: IS_BASELINE ? 'Baseline mode: MapResizeController not active' : false },
    async () => {
      await enterPortal();

      const cycle = [
        [TABS.command, true],
        [TABS.triggers, false],
        [TABS.breach, true],
        [TABS.ogcHub, false],
        [TABS.command, true],
      ];
      for (const [tabSpec, expectMap] of cycle) {
        await navigateTab(tabSpec);
        if (expectMap) {
          const dims = await browser.waitFor(
            () => {
              const el = document.querySelector('.leaflet-container');
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return r.width > 100 && r.height > 100 ? { w: r.width, h: r.height } : null;
            },
            [],
            { timeoutMs: 15000, label: `non-zero .leaflet-container on ${tabSpec.id}` },
          );
          assert.ok(
            dims && dims.w > 100 && dims.h > 100,
            `Expected non-zero .leaflet-container on ${tabSpec.id}, got ${JSON.stringify(dims)}`,
          );
        }
      }

      const jumpInputSel =
        'main input[placeholder*="Quick-jump" i], main input[placeholder*="Jump" i], main input[placeholder*="Quick" i]';
      const hasJump = await browser.evaluate((sel) => Boolean(document.querySelector(sel)), [jumpInputSel]);
      assert.equal(hasJump, true, 'Expected Quick-Jump lake search input to be present on Sentinel Command');
      await browser.typeInto(jumpInputSel, 'Shisper');
      await browser.clickByText('#quick-jump-listbox [role="option"], #quick-jump-listbox button', 'Shisper Lake');

      await navigateTab(TABS.ogcHub);
      const syncedSelect = await browser.evaluate(() => {
        const sel = document.querySelector('main select');
        if (!sel) return { hasSelect: false };
        const opt = sel.options[sel.selectedIndex];
        return {
          hasSelect: true,
          value: sel.value,
          text: opt ? opt.text : '',
        };
      });
      if (syncedSelect.hasSelect) {
        assert.match(
          `${syncedSelect.value} ${syncedSelect.text}`,
          /Shisper|^2\b/i,
          `Expected QGIS & OGC Hub lake selector to auto-sync to Shisper Lake, got ${JSON.stringify(syncedSelect)}`,
        );
      }

      browser.clearTelemetry();
      const clickTs2 = Date.now();
      await browser.clickByText('main button, main a', '^Download QGIS Layer Definition \\(\\.qlr\\)$');
      const dl2 = await browser.waitForDownload({
        filenamePattern: 'glof_lake_2\\.qlr$|\\.qlr$',
        timeoutMs: 12000,
        minTimestamp: clickTs2 - 1000,
      });
      const qlr2Hit = browser.apiResponses.find(
        (r) =>
          (r.url.includes('/ogc/qgis/2.qlr') || r.url.includes('/reports/qgis/2.qlr')) &&
          r.status === 200,
      );
      const xml2 = fs.readFileSync(dl2.filePath, 'utf-8');
      assert.ok(
        qlr2Hit || /LAKE_ID=2\b/i.test(xml2) || /Shisper/i.test(xml2),
        'Expected QGIS Hub .qlr download to target Shisper Lake (ID 2) via cross-tab sync',
      );

      browser.clearTelemetry();
      const switched = await browser.evaluate(() => {
        const sel = document.querySelector('main select');
        if (!sel) return { found: false };
        const opt = Array.from(sel.options).find((o) => /Attabad/i.test(o.text) || o.value === '1');
        if (!opt) return { found: true, hasOption: false };
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLSelectElement.prototype,
          'value',
        )?.set;
        setter.call(sel, opt.value);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return { found: true, hasOption: true, newValue: sel.value };
      });
      assert.ok(switched.found && switched.hasOption, 'Expected QGIS Hub <select> with Attabad option');

      const clickTs1 = Date.now();
      await browser.clickByText('main button, main a', '^Download QGIS Layer Definition \\(\\.qlr\\)$');
      const dl1 = await browser.waitForDownload({
        filenamePattern: 'glof_lake_1\\.qlr$|\\.qlr$',
        timeoutMs: 12000,
        minTimestamp: clickTs1 - 1000,
      });
      const qlr1Hit = browser.apiResponses.find(
        (r) =>
          (r.url.includes('/ogc/qgis/1.qlr') || r.url.includes('/reports/qgis/1.qlr')) &&
          r.status === 200,
      );
      const xml1 = fs.readFileSync(dl1.filePath, 'utf-8');
      assert.ok(
        qlr1Hit || /LAKE_ID=1\b/i.test(xml1) || /Attabad/i.test(xml1),
        'Expected QGIS Hub .qlr download to update to Attabad Lake (ID 1) after changing <select>',
      );
      assertCleanBrowserHealth();
    },
  );

  it(
    'T2.7 Rapid cycling across all 9 tabs maintains WebGL/Leaflet integrity and zero errors',
    { skip: IS_BASELINE ? 'Baseline mode: 9-tab UI not active' : false },
    async () => {
      await enterPortal();
      for (const tabSpec of [...ALL_NINE_TABS, TABS.command]) {
        await navigateTab(tabSpec);
      }
      const dims = await browser.evaluate(() => {
        const el = document.querySelector('.leaflet-container');
        if (!el) return { w: 0, h: 0 };
        const r = el.getBoundingClientRect();
        return { w: r.width, h: r.height };
      });
      assert.ok(dims.w > 100 && dims.h > 100, `Command map failed to recover after 9-tab cycle: ${JSON.stringify(dims)}`);
      assertCleanBrowserHealth();
    },
  );
});

// ==============================================================================
// TIER 3 — CROSS-FEATURE UI CHAINS
// ==============================================================================
describe('Tier 3 — Cross-Feature UI Workflows', { skip: !tierEnabled(3) || IS_BASELINE }, () => {
  it('T3.1 Sentinel Command Risk Filter -> Map Marker -> Flood Corridor -> Breach Simulator (Ice)', async () => {
    await enterPortal();
    await navigateTab(TABS.command);
    await browser.clickByText('.btn-3d.hud-frame, button', 'High Risk');
    await browser.clickByText('button', 'Layers');

    const pt = await findClickableMarkerPoint();
    await browser.clickPoint(pt.x, pt.y);
    await clickPopupButton('Trace Flood Corridor');
    await browser.waitForText('GLOF Outburst Routing Trace');

    await browser.clickByText('button', 'Breach Sim|Simulate Breach');
    await browser.waitForSelector('.recharts-wrapper');
    await browser.clickByText('button', '^Ice$');
    const iceDeadline = Date.now() + 8000;
    let hasIceCall = false;
    while (Date.now() < iceDeadline) {
      hasIceCall = browser.apiResponses.some(
        (r) =>
          r.url.includes('/analytics/breach-simulation/') &&
          r.url.includes('dam_type=ice') &&
          r.status === 200,
      );
      if (hasIceCall) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(hasIceCall, 'Expected breach-simulation API call with dam_type=ice');
    assertCleanBrowserHealth();
  });

  it('T3.2 Lake Registry Search -> Unified Lake Dossier -> +3.0C Scenario -> Corridor CTA', async () => {
    await enterPortal();
    await navigateTab(TABS.registry);
    await browser.waitForSelector(INVENTORY_READY_SEL, { timeoutMs: 15000 });
    await browser.typeInto(INVENTORY_SEARCH_SEL, 'Shisper');
    await waitForMainText('Shisper Lake');
    await browser.clickByText('main table button', '^Details$');

    await browser.waitForSelector('[role="dialog"]');
    await browser.waitForText('P10|P50|P90');
    await assertNoLiveWordInDom('LakeDossierModal-T3.2');
    await browser.clickByText('[role="dialog"] button', '\\+3\\.0|3\\.0°C');
    await browser.clickByText('[role="dialog"] button', 'Trace Flood Corridor');
    await browser.waitForText('GLOF Outburst Routing Trace');
    assertCleanBrowserHealth();
  });

  it('T3.3 Trigger Watch Early Warning Fast Scan -> View GLOF Basin -> Basin Cascade', async () => {
    await enterPortal();
    await navigateTab(TABS.triggers);
    await runFastEarlyWarningScan();
    await waitForMainText('View GLOF Basin|Domino|Cascade Tier', { timeoutMs: 95000 });
    const hasViewBasin = await browser.evaluate(() =>
      Array.from(document.querySelectorAll('main button')).some((b) =>
        /View GLOF Basin/i.test(b.innerText || ''),
      ),
    );
    if (hasViewBasin) {
      await browser.clickByText('main button', 'View GLOF Basin');
    } else {
      await navigateTab(TABS.basins);
    }
    await waitForMainText('Domino|Cascade Tier');
    assertCleanBrowserHealth();
  });

  it('T3.4 Dark/Light Theme Persistence across reload', async () => {
    await enterPortal();
    const initialTheme = await browser.evaluate(() =>
      document.documentElement.getAttribute('data-theme') || 'dark',
    );
    const hasAriaTheme = await browser.evaluate(() =>
      Boolean(document.querySelector('header button[aria-label*="theme" i], button[aria-label*="theme" i]')),
    );
    if (hasAriaTheme) {
      await browser.clickSelector('header button[aria-label*="theme" i], button[aria-label*="theme" i]');
    } else {
      await browser.clickByText('header button', '🌙|☀️');
    }
    const toggledTheme = await browser.evaluate(() =>
      document.documentElement.getAttribute('data-theme'),
    );
    assert.notEqual(toggledTheme, initialTheme);

    await browser.reload();
    await browser.waitForSelector('h1, main');
    const persisted = await browser.evaluate(() => ({
      storage: localStorage.getItem('glof-theme'),
      attr: document.documentElement.getAttribute('data-theme'),
    }));
    assert.equal(persisted.storage, toggledTheme);
    assert.equal(persisted.attr, toggledTheme);
    assertCleanBrowserHealth();
  });

  it('T3.5 Cross-tab KASH-GLOF Lab -> Satellite Lab -> 3D Terrain Twin coherence', async () => {
    await enterPortal();
    await navigateTab(TABS.kashGlof);
    await waitForMainText('KASH-GLOF');
    await assertNoLiveWordInDom('tab:kash-glof');

    await navigateTab(TABS.satelliteLab);
    await waitForMainText('NDWI|SAR|Sentinel');
    await assertNoLiveWordInDom('tab:satellite-lab');

    await navigateTab(TABS.terrain3d);
    await browser.waitForSelector('[data-testid="terrain-3d-view"]');
    await assertNoLiveWordInDom('tab:terrain3d');
    assertCleanBrowserHealth();
  });

  it('T3.6 Sentinel Command ArcGIS Pro overlay + QGIS & OGC Hub export parity', async () => {
    await enterPortal();
    await navigateTab(TABS.command);

    await waitForApiResponse(
      (r) => r.url.includes('/analytics/arcgis-assets') && r.status === 200,
      { timeoutMs: 15000, label: '200 /analytics/arcgis-assets on Sentinel Command' },
    );

    const layersOpen = await browser.evaluate(() =>
      /Map Layers/i.test(document.body?.innerText || ''),
    );
    if (!layersOpen) {
      await browser.clickByText('main button, button', '^Layers$');
      await browser.waitForText('Map Layers');
    }

    const arcgisSwitchBox = await browser.waitFor(
      () => {
        const heading = Array.from(document.querySelectorAll('main .mono-label, .mono-label')).find((el) =>
          /ArcGIS Pro Geoprocessing/i.test(el.innerText || ''),
        );
        const section = heading?.parentElement;
        if (!section) return null;
        const sw = section.querySelector('button[role="switch"]');
        if (!sw) return null;
        sw.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        const r = sw.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        return {
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
          label: (sw.innerText || '').trim(),
          checked: sw.getAttribute('aria-checked'),
        };
      },
      [],
      { timeoutMs: 12000, label: 'ArcGIS Pro overlay switch in Sentinel Command Layers panel' },
    );

    await browser.clickPoint(arcgisSwitchBox.x, arcgisSwitchBox.y);
    await waitForApiResponse(
      (r) => /\/arcgis\/[^/]+\.geojson/i.test(r.url) && r.status === 200,
      { timeoutMs: 15000, label: '200 /arcgis/*.geojson after toggling ArcGIS Pro overlay' },
    );

    await navigateTab(TABS.ogcHub);
    await waitForMainText('Download QGIS Layer Definition');
    assertCleanBrowserHealth();
  });
});

// ==============================================================================
// TIER 4 — REALISTIC STAKEHOLDER UI JOURNEYS
// ==============================================================================
describe('Tier 4 — Stakeholder UI Journeys', { skip: !tierEnabled(4) || IS_BASELINE }, () => {
  it('T4.1 Emergency Planner Briefing: Tour -> Providers -> Triggers Scan -> Basins Cascade -> Registry Dossier -> KASH-GLOF -> OGC Hub', async () => {
    await enterPortal();

    await browser.clickByText('header button', '^Tour$');
    await browser.waitForText('1\\s*/\\s*4');
    await assertNoLiveWordInDom('TourModal-T4.1');
    await assertNoUserGuideInDom('TourModal-T4.1');
    for (let i = 0; i < 3; i++) {
      await browser.clickByText('[role="dialog"] button', '^Next');
    }
    await browser.clickByText('[role="dialog"] button', 'Finish|Done|Close');

    await browser.clickByText('header button', '^Providers$');
    await browser.waitForText('Open-Meteo|USGS');
    await assertNoLiveWordInDom('ProvidersDrawer-T4.1');
    await assertNoUserGuideInDom('ProvidersDrawer-T4.1');
    await browser.clickByText('[role="dialog"] button', '^Close$|^×$');

    await navigateTab(TABS.triggers);
    await runFastEarlyWarningScan();
    await waitForMainText('View GLOF Basin|Domino|Cascade', { timeoutMs: 95000 });

    await navigateTab(TABS.basins);
    await waitForMainText('Domino|Cascade');

    await navigateTab(TABS.registry);
    await browser.waitForSelector(INVENTORY_READY_SEL, { timeoutMs: 15000 });
    await browser.clickByText('main table button', '^Details$');
    await browser.waitForSelector('[role="dialog"]');
    await browser.clickByText('[role="dialog"] button', '\\+3\\.0|3\\.0°C');

    const sitrepHref = await browser.evaluate(() => {
      const a = document.querySelector('[role="dialog"] a[href*="/reports/sitrep/"]');
      return a ? a.getAttribute('href') : null;
    });
    assert.ok(sitrepHref, 'Expected Download SITREP PDF link inside Dossier');
    const pdfRes = await fetch(new URL(sitrepHref, uiUrl).toString());
    assert.equal(pdfRes.status, 200);
    await browser.clickByText('[role="dialog"] button', '^×$|Close');

    await navigateTab(TABS.kashGlof);
    await waitForMainText('KASH-GLOF');

    await navigateTab(TABS.ogcHub);
    await waitForMainText('Download QGIS Layer Definition \\(\\.qlr\\)');
    assertCleanBrowserHealth();
  });

  it('T4.2 Field Researcher CRUD & Cleanup via Satellite Lab & Lake Registry: Register -> Search -> Rename -> Dossier -> Delete', async () => {
    await enterPortal();

    const baselineCountText = await browser.evaluate(
      () =>
        Array.from(document.querySelectorAll('.mono-label')).find((e) =>
          /total lakes:/i.test(e.innerText || ''),
        )?.innerText || '',
    );
    const baselineCount = Number(baselineCountText.match(/(\d+)/)?.[1] || 0);
    assert.ok(baselineCount >= 46);

    await navigateTab(TABS.satelliteLab);
    await browser.waitForSelector('main input[placeholder*="Attabad Lake"]', { timeoutMs: 15000 });
    await waitForApiResponse(
      (r) => r.url.includes('/analytics/time-series/') && r.status === 200,
      { timeoutMs: 15000, label: 'Satellite Lab initial time-series load' },
    ).catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    await browser.typeInto('main input[placeholder*="Attabad Lake"]', 'E2E Probe Lake');
    const nums = await browser.evaluate(() =>
      Array.from(document.querySelectorAll('main input[type="number"]')).length,
    );
    assert.ok(nums >= 3);
    await browser.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll('main input[type="number"]'));
      const vals = ['24.0', '35.95', '74.45'];
      inputs.slice(0, 3).forEach((el, idx) => {
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value',
        )?.set;
        setter.call(el, vals[idx]);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
    });
    await browser.clickByText('main button', '^Register Lake$');
    await browser.waitForText('Lake registered successfully', { timeoutMs: 45000 });

    await browser.waitFor(
      (expected) => {
        const txt =
          Array.from(document.querySelectorAll('.mono-label')).find((e) =>
            /total lakes:/i.test(e.innerText || ''),
          )?.innerText || '';
        const n = Number(txt.match(/(\d+)/)?.[1] || 0);
        return n === expected;
      },
      [baselineCount + 1],
      { timeoutMs: 10000, label: `Total Lakes: ${baselineCount + 1}` },
    );

    await navigateTab(TABS.registry);
    await browser.waitForSelector(INVENTORY_READY_SEL);
    await browser.typeInto(INVENTORY_SEARCH_SEL, 'E2E Probe Lake');
    await waitForMainText('E2E Probe Lake');
    await browser.clickByText('main table button', '^Rename$');
    await browser.waitForText('Rename Lake');
    await browser.typeInto('[role="dialog"] input[type="text"]', 'E2E Probe Lake v2');
    await browser.clickByText('[role="dialog"] button', '^Save Name$');
    await browser.waitFor(() => !document.body.innerText.includes('Rename Lake'), [], {
      timeoutMs: 10000,
      label: 'Rename modal closed',
    });
    await browser.typeInto(INVENTORY_SEARCH_SEL, 'E2E Probe Lake v2');
    await waitForMainText('E2E Probe Lake v2');

    await browser.clickByText('main table button', '^Details$');
    await browser.waitForSelector('[role="dialog"]');
    await browser.clickByText('[role="dialog"] button', '^×$|Close');

    await browser.clickByText('main table button', '^Delete$');
    await browser.clickByText('[role="dialog"] button, [role="alertdialog"] button', 'Confirm|Delete');

    await browser.waitFor(
      (expected) => {
        const txt =
          Array.from(document.querySelectorAll('.mono-label')).find((e) =>
            /total lakes:/i.test(e.innerText || ''),
          )?.innerText || '';
        const n = Number(txt.match(/(\d+)/)?.[1] || 0);
        return n === expected;
      },
      [baselineCount],
      { timeoutMs: 10000, label: `Total Lakes restored to ${baselineCount}` },
    );
    assertCleanBrowserHealth();
  });

  it('T4.3 Geospatial Analyst 3D Terrain Twin & ArcGIS Pro Layer Inspection with Zero WebGL Errors', async () => {
    await enterPortal();
    browser.clearTelemetry();
    await navigateTab(TABS.terrain3d);
    await browser.waitForSelector('[data-testid="terrain-3d-view"]', { timeoutMs: 15000 });

    await waitForApiResponse(
      (r) => r.url.includes('/analytics/arcgis-assets') && r.status === 200,
      { timeoutMs: 15000, label: '200 /analytics/arcgis-assets in 3D Terrain Twin' },
    );

    const canvasInfo = await browser.waitFor(
      () => {
        const root = document.querySelector('[data-testid="terrain-3d-view"]');
        if (!root) return null;
        const c = Array.from(root.querySelectorAll('canvas')).find((el) => {
          const r = el.getBoundingClientRect();
          return el.width > 100 && el.height > 100 && r.width > 100 && r.height > 100;
        });
        if (!c) return null;
        return {
          w: c.width,
          h: c.height,
          hasWebgl: Boolean(c.getContext('webgl2') || c.getContext('webgl')),
        };
      },
      [],
      { timeoutMs: 15000, label: 'Active 3D WebGL <canvas> in T4.3' },
    );
    assert.equal(canvasInfo.hasWebgl, true, 'Expected active WebGL context in 3D Terrain Twin');

    const arcgisBtnBox = await browser.waitFor(
      () => {
        const root = document.querySelector('[data-testid="terrain-3d-view"]');
        if (!root) return null;
        const lbl = Array.from(root.querySelectorAll('.mono-label')).find((el) =>
          /ArcGIS Pro Layers:/i.test(el.innerText || ''),
        );
        const strip = lbl?.parentElement;
        if (!strip) return null;
        const btn = strip.querySelector('button[aria-pressed]');
        if (!btn) return null;
        btn.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        const r = btn.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        return {
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
          label: (btn.innerText || '').trim(),
        };
      },
      [],
      { timeoutMs: 12000, label: 'ArcGIS Pro layer button in 3D Terrain Twin' },
    );

    await browser.clickPoint(arcgisBtnBox.x, arcgisBtnBox.y);
    await waitForApiResponse(
      (r) => /\/arcgis\/[^/]+\.geojson/i.test(r.url) && r.status === 200,
      { timeoutMs: 15000, label: '200 /arcgis/*.geojson in 3D Terrain Twin' },
    );
    const arcgisPressed = await browser.evaluate(() => {
      const root = document.querySelector('[data-testid="terrain-3d-view"]');
      const lbl = Array.from(root?.querySelectorAll('.mono-label') || []).find((el) =>
        /ArcGIS Pro Layers:/i.test(el.innerText || ''),
      );
      const btn = lbl?.parentElement?.querySelector('button[aria-pressed]');
      return btn?.getAttribute('aria-pressed');
    });
    assert.equal(arcgisPressed, 'true', 'Expected ArcGIS Pro layer button aria-pressed="true"');

    await browser.clickByText('[data-testid="terrain-3d-view"] button', 'Hunza / Shisper-Attabad');
    await new Promise((r) => setTimeout(r, 250));
    const healthyAfter = await browser.evaluate(() => {
      const c = document.querySelector('[data-testid="terrain-3d-view"] canvas');
      return Boolean(c && c.width > 100 && c.height > 100 && (c.getContext('webgl2') || c.getContext('webgl')));
    });
    assert.equal(healthyAfter, true, 'Expected 3D WebGL <canvas> to remain healthy after ArcGIS toggle & camera preset');
    await assertNoLiveWordInDom('tab:terrain3d-T4.3');
    assertCleanBrowserHealth();
  });

  it('T4.4 Scientific Hazard Audit: KASH-GLOF Lab -> Pillar & Citation Verification -> Basin Cascade', async () => {
    await enterPortal();
    await navigateTab(TABS.kashGlof);
    await waitForMainText('S_geo|Geomorphic');
    await waitForMainText('H_KASH|Hazard Index');
    await waitForMainText('Huggel|Allen|Rounce|Emmer|Veh|Zheng|Richardson');

    await navigateTab(TABS.basins);
    await waitForMainText('Hunza|Domino|Cascade');
    assertCleanBrowserHealth();
  });

  it('T4.5 Compliance Audit: Zero-"Live" Enforcement & Off-Website User Guide Policy Across Source, 9 Views & Modals', async () => {
    const violations = scanFrontendSourceForLiveWord();
    assert.deepEqual(violations, [], `Static Zero-"live" violation: ${JSON.stringify(violations)}`);

    const guideSourceViolations = scanFrontendSourceForUserGuide();
    assert.deepEqual(
      guideSourceViolations,
      [],
      `Static User Guide violation in frontend source: ${JSON.stringify(guideSourceViolations)}`,
    );

    const guidePath = path.join(REPO_ROOT, 'USER_GUIDE.md');
    if (fs.existsSync(guidePath)) {
      const content = fs.readFileSync(guidePath, 'utf-8');
      assert.ok(content.trim().length > 1000, 'USER_GUIDE.md is unexpectedly short');
    }

    await openLanding();
    await assertNoLiveWordInDom('LandingPage-T4.5');
    await assertNoUserGuideInDom('LandingPage-T4.5');

    await browser.clickByText('button', 'Enter Portal');
    await browser.waitForText('Total Lakes:\\s*[4-9]\\d');

    for (const tabSpec of ALL_NINE_TABS) {
      await navigateTab(tabSpec);
      await assertNoLiveWordInDom(`T4.5-${tabSpec.id}`);
      await assertNoUserGuideInDom(`T4.5-${tabSpec.id}`);
    }
    await auditInteractiveModals('T4.5');
    assertCleanBrowserHealth();
  });

  it('T4.6 Satellite Lab Multi-Epoch Change Detection & ROI Scanner Workflow', async () => {
    await enterPortal();
    await navigateTab(TABS.satelliteLab);
    await waitForMainText('NDWI|SAR|ROI|Detect');
    await browser.waitForSelector('main .recharts-wrapper svg');
    await assertNoLiveWordInDom('T4.6-satellite-lab');
    assertCleanBrowserHealth();
  });
});
