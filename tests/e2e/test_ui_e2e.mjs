import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { CdpBrowser } from './lib/cdp_client.mjs';
import { createIsolatedUiHarness } from './lib/ui_harness.mjs';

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

const TABS = {
  monitoring: ['Real-Time Monitoring', '^Real-Time Monitoring & Sentinel Time-Series$'],
  breach: ['Breach & Inundation', '^Hydrological Breach & Inundation Modeler$'],
  telemetry: ['Early Warning Telemetry', '^Early Warning & Hydro-Met Telemetry$'],
  gis: ['GIS & Data Exchange', '^GIS & Data Exchange Hub \\(QGIS Integration\\)$'],
};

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
  // Allow Framer Motion entrance stagger/fadeUp animations to settle before clicking hero CTAs
  await new Promise((r) => setTimeout(r, 700));
}

async function enterPortal() {
  await openLanding();
  await browser.clickByText('button', 'Enter Portal');
  await browser.waitForText('Total Lakes:\\s*[4-9]\\d');
  await browser.waitForSelector('.leaflet-container');
  await new Promise((r) => setTimeout(r, 350));
}

async function navigateTab(tabOrRegex, expectedH2Regex) {
  const [sidebarLabelRegex, h2Pat] = Array.isArray(tabOrRegex)
    ? tabOrRegex
    : [tabOrRegex, expectedH2Regex];
  await browser.clickByText(
    'aside nav .btn-3d, aside nav button, [role="tab"]',
    sidebarLabelRegex,
  );
  await browser.waitFor(
    (pat) => {
      const h2 = document.querySelector('header h2');
      return Boolean(h2 && new RegExp(pat, 'i').test(h2.innerText.trim()));
    },
    [h2Pat],
    { timeoutMs: 12000, label: `header h2 matching /${h2Pat}/i` },
  );
}

async function openMonitoringSubView(btnRegex, readyCheck, timeoutMs = 12000) {
  const isReady = async () => {
    if (typeof readyCheck === 'function') {
      return Boolean(await readyCheck());
    }
    return browser.evaluate((selOrText) => {
      const main = document.querySelector('main') || document.body;
      if (!main) return false;
      try {
        const el = main.querySelector(selOrText);
        if (el) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return true;
        }
      } catch {
        // Ignore invalid CSS selector; fall through to text regex check
      }
      return new RegExp(selOrText, 'i').test((main.innerText || '').replace(/\s+/g, ' '));
    }, [readyCheck]);
  };

  if (await isReady()) {
    return;
  }

  const clicked = await browser.evaluate((pat) => {
    const re = new RegExp(pat, 'i');
    const main = document.querySelector('main') || document.body;
    const btns = Array.from(main.querySelectorAll('button, [role="tab"]'));
    for (const btn of btns) {
      const txt = (btn.innerText || btn.textContent || '').trim();
      if (!re.test(txt)) continue;
      const r = btn.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      btn.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      btn.click();
      return true;
    }
    return false;
  }, [btnRegex]);

  if (!clicked) {
    await browser.clickByText('main button, main [role="tab"], button', btnRegex);
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isReady()) return;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for monitoring sub-view /${btnRegex}/i`);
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
      // Fallback: any visible unobstructed marker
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
      // Scan grid inside map region avoiding markers, controls, popups, and interactive polygon paths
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

function assertCleanBrowserHealth() {
  assert.deepEqual(
    browser.pageErrors,
    [],
    `Uncaught page JS errors detected: ${JSON.stringify(browser.pageErrors)}`,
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
// TIER 1 — SMOKE & CORE HAPPY PATHS (FEATURES 11–17)
// ==============================================================================
describe('Tier 1 — UI & GIS Core Happy Paths', { skip: !tierEnabled(1) }, () => {
  it('T1.1 LandingPage elements, dual launch CTAs & portal inventory hydration', async () => {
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
      return { h1, pathCount, missingCards, hasPipeline };
    });

    assert.match(
      landingSummary.h1.replace(/\s+/g, ' '),
      /Every glacial lake, watched before it breaks the valley\./,
    );
    assert.equal(landingSummary.pathCount, 6);
    assert.deepEqual(landingSummary.missingCards, []);
    assert.equal(landingSummary.hasPipeline, true);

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
    'T1.2 All 4 Primary Portal Tabs render with expected headings and zero JS errors',
    { skip: IS_BASELINE ? 'Baseline mode: 4-tab UI not active' : false },
    async () => {
      await enterPortal();
      const tabs = [
        TABS.monitoring,
        TABS.breach,
        TABS.telemetry,
        TABS.gis,
        TABS.monitoring,
      ];

      for (const tabSpec of tabs) {
        await navigateTab(tabSpec);
        const mainLen = await browser.evaluate(
          () => (document.querySelector('main')?.innerText || '').trim().length,
        );
        assert.ok(mainLen > 20, `Tab ${tabSpec[0]} rendered empty content`);
      }
      assertCleanBrowserHealth();
    },
  );

  it('T1.3 MapView baseline GIS controls: 4 basemaps, Layers toggle, WGS84 cursor telemetry', async () => {
    await enterPortal();

    // 1. Basemap switcher buttons (Google Maps + Dark GIS)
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

    // 2. Layers panel toggle & overlay count change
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
    // Toggle back on
    await browser.clickByText('label, button, span', 'Provincial Boundary');

    // Close and re-open Layers panel via Layers button
    await browser.clickByText('button', 'Layers');
    await browser.waitFor(() => !document.body.innerText.includes('Map Layers'), [], {
      label: 'Map Layers panel hidden',
    });
    await browser.clickByText('button', 'Layers');
    await browser.waitForText('Map Layers');

    // 3. Live WGS84 cursor telemetry updates on mousemove over .leaflet-container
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
    // Collapse Layers panel so markers in upper-right are unobstructed
    await browser.clickByText('button', 'Layers');

    const pt = await findClickableMarkerPoint();
    await browser.clickPoint(pt.x, pt.y);
    await browser.waitForSelector('.leaflet-popup-content-wrapper');
    await browser.waitForText('Trace Flood Corridor');
    // Allow Leaflet popup autoPan & fade animation to settle, and ensure button is centered & unclipped
    await new Promise((r) => setTimeout(r, 500));
    await browser.evaluate(() => {
      const btn = Array.from(
        document.querySelectorAll('.leaflet-popup-content-wrapper button'),
      ).find((b) => /Trace Flood Corridor/i.test(b.innerText || ''));
      if (btn) btn.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    });
    await new Promise((r) => setTimeout(r, 150));

    await browser.clickByText('.leaflet-popup-content-wrapper button', 'Trace Flood Corridor');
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

    // Center map near Gilgit-Baltistan lake cluster if needed, then click open point
    const pt = await findOpenMapPoint();
    await browser.clickPoint(pt.x, pt.y);
    await browser.waitForText('Lakes Within 60 km');
    assertCleanBrowserHealth();
  });

  it(
    'T1.6 GeoJSON & Tabular CSV/PDF export triggers across Tab 1 & Tab 4',
    { skip: IS_BASELINE ? 'Baseline mode: 4-tab GIS Hub not active' : false },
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

      await navigateTab(TABS.gis);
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
    'T1.7 M2/M3 Showcase core controls (Zones, Quick-Jump, Scale, Choropleth, Breach Player, Dossier, Compare, Cascade, Telemetry, Tour, Search)',
    { skip: IS_BASELINE ? 'Baseline mode: M2/M3 showcase not active' : false },
    async () => {
      await enterPortal();

      // F12: Scale bar & Quick-Jump & Zone toggles & Choropleth
      await browser.waitForSelector('.leaflet-control-scale-line');
      const layersOpen = await browser.evaluate(() =>
        /map layers/i.test(document.body.innerText || ''),
      );
      if (!layersOpen) {
        await browser.clickByText('button', 'Layers');
      }
      await browser.clickByText('label, button, span', 'Danger Zone');
      await browser.clickByText('label, button, span', 'Warning Zone');

      // District Choropleth toggle
      await browser.clickByText('label, button, span', 'Choropleth|District Risk');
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

      // Quick-Jump lake search
      const jumpInputSel =
        'input[placeholder*="Jump" i], input[placeholder*="Quick" i], input[placeholder*="Search lake" i]';
      await browser.waitForSelector(jumpInputSel);
      await browser.typeInto(jumpInputSel, 'Attabad');
      await browser.clickByText('button, li, [role="option"]', 'Attabad Lake');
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
      await browser.evaluate(() => {
        const mapEl = document.querySelector('.leaflet-container');
        mapEl?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      });

      // Breach Simulation Player via popup or Tab 2
      let pt = null;
      const settleDeadline = Date.now() + 15000;
      while (Date.now() < settleDeadline) {
        const p1 = await findClickableMarkerPoint();
        await new Promise((r) => setTimeout(r, 140));
        const p2 = await findClickableMarkerPoint();
        if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 2) {
          pt = p2;
          break;
        }
      }
      assert.ok(pt, 'Expected stable clickable marker coordinates after Quick-Jump');
      await browser.clickPoint(pt.x, pt.y);
      await browser.waitForSelector('.leaflet-popup-content-wrapper');
      await browser.clickByText('.leaflet-popup-content-wrapper button', 'Trace Flood Corridor');
      await browser.waitForText('GLOF Outburst Routing Trace');
      await browser.clickByText('button', 'Breach Sim|Simulate Breach');
      await browser.waitForText('Froehlich|Costa|Walder');
      await browser.waitForSelector('.recharts-wrapper .recharts-area, .recharts-wrapper svg');

      // Guided Showcase Tour
      await browser.clickByText('button', 'Tour|Showcase|Guide');
      await browser.waitForText('1\\s*/\\s*4');
      await browser.clickByText('button', '^Next');
      await browser.waitForText('2\\s*/\\s*4');
      await browser.clickByText('button', '^Next');
      await browser.waitForText('3\\s*/\\s*4');
      await browser.clickByText('button', '^Next');
      await browser.waitForText('4\\s*/\\s*4');
      await browser.clickByText('button', 'Finish|Done|Close');

      // Provider Telemetry Drawer
      await browser.clickByText('button', 'Providers|Telemetry|Health');
      await browser.waitForText('Open-Meteo|USGS');
      await browser.clickByText('button', 'Close|×');

      // Basin Domino Cascade (folded into Tab 3 Early Warning Telemetry)
      await navigateTab(TABS.telemetry);
      const hasCascade = await browser.evaluate(() =>
        /Domino|Cascade/i.test(document.body.innerText || ''),
      );
      if (!hasCascade) {
        await browser.clickByText('button', 'Load GLOF Basins|Refresh Basins|Basin Cascade|GLOF Basins');
      }
      await browser.waitForText('Domino|Cascade');

      // Folded Tab 1 Lakes Inventory Search + Dossier + Multi-Lake Comparison
      await navigateTab(TABS.monitoring);
      await openMonitoringSubView('Lakes Inventory|Inventory', INVENTORY_READY_SEL);
      await browser.typeInto(INVENTORY_SEARCH_SEL, 'Attabad');
      await waitForMainText('Attabad Lake');
      await browser.clickByText('main table button', '^Details$');
      await browser.waitForSelector('[role="dialog"]');
      await browser.waitForText('P10|P50|P90');
      await browser.waitForSelector('[role="dialog"] .recharts-wrapper');
      await browser.clickByText('[role="dialog"] button', '^×$|Close');

      // Clear search and test Multi-Lake Comparison
      await browser.typeInto(INVENTORY_SEARCH_SEL, '');
      await browser.clickByText('main button', 'Compare|Comparison');
      await browser.waitForSelector('.recharts-radar-polygon, .recharts-polar-grid');

      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.8 Tab 1 Sentinel Layer Swipe Comparator, km²/yr Expansion Rate Chart & Outlier Alert Badge',
    { skip: IS_BASELINE ? 'Baseline mode: R1 Tab 1 Sentinel Swipe not active' : false },
    async () => {
      await enterPortal();
      await navigateTab(TABS.monitoring);

      // Verify /analytics/time-series/ and /analytics/sentinel-compare/ 200 responses
      const apiDeadline = Date.now() + 12000;
      let hasTimeSeries = false;
      let hasSwipeCompare = false;
      while (Date.now() < apiDeadline) {
        hasTimeSeries = browser.apiResponses.some(
          (r) => r.url.includes('/analytics/time-series/') && r.status === 200,
        );
        hasSwipeCompare = browser.apiResponses.some(
          (r) => r.url.includes('/analytics/sentinel-compare/') && r.status === 200,
        );
        if (hasTimeSeries && hasSwipeCompare) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(hasTimeSeries, 'Expected 200 /analytics/time-series/{id} response on Tab 1');
      assert.ok(hasSwipeCompare, 'Expected 200 /analytics/sentinel-compare/{id} response on Tab 1');

      // Locate explicit Sentinel swipe slider/handle strictly inside main (no arbitrary range fallback)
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
        'Expected explicit Sentinel swipe slider/handle inside main (aria-label/data-testid matching swipe)',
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

      // Allow swipe DOM/imagery state to settle and verify real visual/DOM delta + rendered imagery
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

      // Assert km²/yr expansion rate chart geometry & outlier alert badge scoped to main
      await browser.waitForSelector(
        'main .recharts-wrapper svg path.recharts-line-curve, main .recharts-wrapper svg path.recharts-area-curve, main .recharts-wrapper svg .recharts-bar-rectangle',
      );
      await waitForMainText('km²/y|km²/yr|km2/y');
      await waitForMainText('Outlier|Anomaly|Z-score');
      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.9 Tab 2 Hydrological Breach Modeler, Roads/Bridges/Villages Exposure & OGC WMS/XYZ Overlay',
    { skip: IS_BASELINE ? 'Baseline mode: R1 Tab 2 Modeler not active' : false },
    async () => {
      await enterPortal();
      browser.clearTelemetry();
      await navigateTab(TABS.breach);

      await waitForMainText('Froehlich|Costa|Ensemble Peak|m³/s');
      await waitForMainText('\\bETA\\b|\\b\\d+(?:\\.\\d+)?\\s*min\\b');
      await browser.waitForSelector('main .recharts-wrapper svg');

      // Exposure endpoint & vulnerable infrastructure lists
      const expDeadline = Date.now() + 12000;
      let hasExposure = false;
      while (Date.now() < expDeadline) {
        hasExposure = browser.apiResponses.some(
          (r) => r.url.includes('/analytics/exposure/') && r.status === 200,
        );
        if (hasExposure) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(hasExposure, 'Expected 200 /analytics/exposure/{id} response on Tab 2');
      await waitForMainText('\\bRoad');
      await waitForMainText('\\bBridge');
      await waitForMainText('\\bVillage');

      // Scope OGC overlay toggle strictly inside main / .leaflet-control (NEVER aside nav)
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
      assert.ok(hasOgcTile, 'Expected 200 /ogc/wms or /ogc/tiles/ response on Tab 2');
      assertCleanBrowserHealth();
    },
  );

  it(
    'T1.10 Tab 3 Hydro-Met Telemetry Charts (Water Level, Temp, Precip) & Threshold Bands',
    { skip: IS_BASELINE ? 'Baseline mode: R1 Tab 3 Telemetry not active' : false },
    async () => {
      await enterPortal();
      browser.clearTelemetry();
      await navigateTab(TABS.telemetry);

      const hmDeadline = Date.now() + 12000;
      let hasHydromet = false;
      while (Date.now() < hmDeadline) {
        hasHydromet = browser.apiResponses.some(
          (r) => r.url.includes('/analytics/hydromet/') && r.status === 200,
        );
        if (hasHydromet) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(hasHydromet, 'Expected 200 /analytics/hydromet/{id} response on Tab 3');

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
    'T1.11 Tab 4 GIS & Data Exchange Hub: OGC URLs, PyQGIS Guide & .qlr XML Download',
    { skip: IS_BASELINE ? 'Baseline mode: R3/R4 Tab 4 GIS Hub not active' : false },
    async () => {
      await enterPortal();
      await navigateTab(TABS.gis);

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
});

// ==============================================================================
// TIER 2 — EDGE CASES, VALIDATION, MOBILE 390x844 & OFFLINE RESILIENCE
// ==============================================================================
describe('Tier 2 — Validation, Mobile Viewport & Offline Resilience', { skip: !tierEnabled(2) }, () => {
  it(
    'T2.1 Register New Lake validation & autocomplete auto-fill',
    { skip: IS_BASELINE ? 'Baseline mode: 4-tab UI not active' : false },
    async () => {
      await enterPortal();
      await navigateTab(TABS.monitoring);
      await openMonitoringSubView('Register New Lake|Register', 'input[placeholder*="Attabad Lake"]');

      // Empty Find Lake click (handled gracefully by ToastProvider or CDP dialog auto-accept)
      await browser.clickByText('main button, button', '^Find Lake$');
      // Nonexistent lake lookup
      const searchInputSel = 'main input[placeholder*="Attabad Lake"]';
      await browser.typeInto(searchInputSel, 'NonexistentGlacierXYZ999');
      await browser.clickByText('main button, button', '^Find Lake$');
      await new Promise((r) => setTimeout(r, 300));

      // Autocomplete suggestion -> click Attabad Lake -> numeric fields auto-fill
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

  it('T2.2 Mobile viewport (390x844) zero horizontal overflow & responsive layout', async () => {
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
      // Collapsible mobile sidebar toggle -> switch across 4-tab layout
      await browser.clickSelector(
        'button[aria-label*="menu" i], button[aria-label*="nav" i], button[aria-label*="sidebar" i]',
      );
      await browser.waitForText('GIS & Data Exchange');
      await navigateTab(TABS.gis);
      const gisWidth = await browser.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(
        gisWidth <= 390,
        `Tab 4 mobile horizontal overflow: scrollWidth=${gisWidth} > 390`,
      );
    }

    await browser.setViewport(1440, 900, false);
    assertCleanBrowserHealth();
  });

  it(
    'T2.3 Rename Modal Cancel & validation without mutating DB',
    { skip: IS_BASELINE ? 'Baseline mode: 4-tab UI not active' : false },
    async () => {
      await enterPortal();
      await navigateTab(TABS.monitoring);
      await openMonitoringSubView('Lakes Inventory|Inventory', INVENTORY_READY_SEL);
      await browser.clickByText('main table button', '^Rename$');
      await browser.waitForText('Rename Lake');
      await new Promise((r) => setTimeout(r, 450));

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
    'T2.4 Lakes Inventory unknown/empty search & Unknown Lakes filter',
    { skip: IS_BASELINE ? 'Baseline mode: M3 Inventory search not wired yet' : false },
    async () => {
      await enterPortal();
      await navigateTab(TABS.monitoring);
      await openMonitoringSubView('Lakes Inventory|Inventory', INVENTORY_READY_SEL);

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
    'T2.5 Offline third-party CDN/API resilience in browser',
    { skip: IS_BASELINE ? 'Baseline mode: M2/M3 offline showcase not active' : false },
    async () => {
      await enterPortal();
      await browser.blockExternalHosts([
        'open-meteo.com',
        'fonts.googleapis.com',
        'basemaps.cartocdn.com',
        'server.arcgisonline.com',
      ]);

      try {
        await browser.clickByText('button', 'Layers');
        const pt = await findClickableMarkerPoint();
        await browser.clickPoint(pt.x, pt.y);
        await browser.waitForSelector('.leaflet-popup-content-wrapper');
        await browser.clickByText('.leaflet-popup-content-wrapper button', 'View Risk Assessment');
        await browser.waitForSelector('[role="dialog"]');
        await browser.waitForText('P10|P50|P90');
        await browser.clickByText('[role="dialog"] button', '^×$|Close');
      } finally {
        await browser.unblockExternalHosts();
      }
      assertCleanBrowserHealth();
    },
  );

  it(
    'T2.6 MapResizeController non-zero Leaflet bounds & Cross-Tab Lake Selection Sync to Tab 4 .qlr',
    { skip: IS_BASELINE ? 'Baseline mode: 4-tab MapResizeController not active' : false },
    async () => {
      await enterPortal();

      // Cycle across non-map and map tabs verifying Leaflet container recovers non-zero bounds
      const cycle = [
        [TABS.monitoring, true],
        [TABS.telemetry, false],
        [TABS.breach, true],
        [TABS.gis, false],
        [TABS.monitoring, true],
      ];
      for (const [tabSpec, expectMap] of cycle) {
        await navigateTab(tabSpec);
        if (expectMap) {
          await new Promise((r) => setTimeout(r, 250));
          const dims = await browser.evaluate(() => {
            const el = document.querySelector('.leaflet-container');
            if (!el) return { w: 0, h: 0 };
            const r = el.getBoundingClientRect();
            return { w: r.width, h: r.height };
          });
          assert.ok(
            dims.w > 100 && dims.h > 100,
            `Expected non-zero .leaflet-container on ${tabSpec[0]}, got ${JSON.stringify(dims)}`,
          );
        }
      }

      // Select Shisper Lake in Quick-Jump and assert Tab 4 automatically syncs to Lake 2
      const jumpInputSel =
        'main input[placeholder*="Quick-jump" i], main input[placeholder*="Jump" i], main input[placeholder*="Quick" i]';
      const hasJump = await browser.evaluate((sel) => Boolean(document.querySelector(sel)), [jumpInputSel]);
      assert.equal(hasJump, true, 'Expected Quick-Jump lake search input to be present on Tab 1');
      await browser.typeInto(jumpInputSel, 'Shisper');
      await browser.clickByText('main button, main li, main [role="option"]', 'Shisper Lake');

      await navigateTab(TABS.gis);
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
          `Expected Tab 4 lake selector to auto-sync to Shisper Lake after Tab 1 selection, got ${JSON.stringify(syncedSelect)}`,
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
        'Expected Tab 4 .qlr download to target Shisper Lake (ID 2) via cross-tab sync',
      );

      // Now verify changing Tab 4's <select> via prototype setter updates .qlr target to Attabad (ID 1)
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
      assert.ok(switched.found && switched.hasOption, 'Expected Tab 4 <select> with Attabad option');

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
        'Expected Tab 4 .qlr download to update to Attabad Lake (ID 1) after changing <select>',
      );
      assertCleanBrowserHealth();
    },
  );
});

// ==============================================================================
// TIER 3 — CROSS-FEATURE UI CHAINS
// ==============================================================================
describe('Tier 3 — Cross-Feature UI Workflows', { skip: !tierEnabled(3) || IS_BASELINE }, () => {
  it('T3.1 Tab 1 Risk Filter -> Map Marker -> Flood Corridor -> Breach Simulator (Ice)', async () => {
    await enterPortal();
    await navigateTab(TABS.monitoring);
    await browser.clickByText('.btn-3d.hud-frame, button', 'High Risk');
    await browser.clickByText('button', 'Layers');

    const pt = await findClickableMarkerPoint();
    await browser.clickPoint(pt.x, pt.y);
    await browser.waitForSelector('.leaflet-popup-content-wrapper');
    await browser.clickByText('.leaflet-popup-content-wrapper button', 'Trace Flood Corridor');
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

  it('T3.2 Tab 1 Inventory Search -> Unified Lake Dossier -> +3.0C Scenario -> Corridor CTA', async () => {
    await enterPortal();
    await navigateTab(TABS.monitoring);
    await openMonitoringSubView('Lakes Inventory|Inventory', INVENTORY_READY_SEL);
    await browser.typeInto(INVENTORY_SEARCH_SEL, 'Shisper');
    await waitForMainText('Shisper Lake');
    await browser.clickByText('main table button', '^Details$');

    await browser.waitForSelector('[role="dialog"]');
    await browser.waitForText('P10|P50|P90');
    await browser.clickByText('[role="dialog"] button', '\\+3\\.0|3\\.0°C');
    await browser.clickByText('[role="dialog"] button', 'Trace Flood Corridor');
    await browser.waitForText('GLOF Outburst Routing Trace');
    assertCleanBrowserHealth();
  });

  it('T3.3 Tab 3 Early Warning Fast Scan -> View GLOF Basin -> Domino Cascade', async () => {
    await enterPortal();
    await navigateTab(TABS.telemetry);
    // Ensure GEE checkbox inside main is unchecked for fast deterministic scan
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
    await browser.clickByText('main button', 'Run Early Warning Scan');
    await waitForMainText('View GLOF Basin|Domino|Cascade Tier', { timeoutMs: 25000 });
    const hasViewBasin = await browser.evaluate(() =>
      Array.from(document.querySelectorAll('main button')).some((b) =>
        /View GLOF Basin/i.test(b.innerText || ''),
      ),
    );
    if (hasViewBasin) {
      await browser.clickByText('main button', 'View GLOF Basin');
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
});

// ==============================================================================
// TIER 4 — REALISTIC STAKEHOLDER UI JOURNEYS
// ==============================================================================
describe('Tier 4 — Stakeholder UI Journeys', { skip: !tierEnabled(4) || IS_BASELINE }, () => {
  it('T4.1 Disaster Reviewer Briefing across 4 Tabs: Tour -> Telemetry -> Scan & Cascade -> Dossier -> Exports', async () => {
    await enterPortal();

    // 1. 4-stop Guided Showcase Tour
    await browser.clickByText('button', 'Tour|Showcase|Guide');
    for (let i = 0; i < 3; i++) {
      await browser.clickByText('button', '^Next');
    }
    await browser.clickByText('button', 'Finish|Done|Close');

    // 2. Provider Telemetry
    await browser.clickByText('button', 'Providers|Telemetry|Health');
    await browser.waitForText('Open-Meteo|USGS');
    await browser.clickByText('button', 'Close|×');

    // 3. Tab 3 Early Warning scan & Basins Cascade
    await navigateTab(TABS.telemetry);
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
    await browser.clickByText('main button', 'Run Early Warning Scan');
    await waitForMainText('View GLOF Basin|Domino|Cascade', { timeoutMs: 25000 });
    const hasViewBasin = await browser.evaluate(() =>
      Array.from(document.querySelectorAll('main button')).some((b) =>
        /View GLOF Basin/i.test(b.innerText || ''),
      ),
    );
    if (hasViewBasin) {
      await browser.clickByText('main button', 'View GLOF Basin');
    }
    await waitForMainText('Domino|Cascade');

    // 4. Tab 1 Inventory Dossier + +3.0C + SITREP PDF check
    await navigateTab(TABS.monitoring);
    await openMonitoringSubView('Lakes Inventory|Inventory', INVENTORY_READY_SEL);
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

    // 5. Tab 4 GIS Hub .qlr check
    await navigateTab(TABS.gis);
    await waitForMainText('Download QGIS Layer Definition \\(\\.qlr\\)');
    assertCleanBrowserHealth();
  });

  it('T4.2 Field Researcher CRUD & Cleanup via Tab 1 Sub-Views: Register -> Search -> Rename -> Dossier -> Delete', async () => {
    await enterPortal();

    const baselineCountText = await browser.evaluate(
      () =>
        Array.from(document.querySelectorAll('.mono-label')).find((e) =>
          /total lakes:/i.test(e.innerText || ''),
        )?.innerText || '',
    );
    const baselineCount = Number(baselineCountText.match(/(\d+)/)?.[1] || 0);
    assert.ok(baselineCount >= 46);

    // 1. Register New Lake (Tab 1 sub-view)
    await navigateTab(TABS.monitoring);
    await openMonitoringSubView('Register New Lake|Register', 'main input[placeholder*="Attabad Lake"]');
    await browser.typeInto('main input[placeholder*="Attabad Lake"]', 'E2E Probe Lake');
    const nums = await browser.evaluate(() =>
      Array.from(document.querySelectorAll('main input[type="number"]')).length,
    );
    assert.ok(nums >= 3);
    await browser.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll('main input[type="number"]'));
      const vals = ['24.0', '36.35', '74.85'];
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
    await browser.waitForText('Lake registered successfully');

    // Verify Total Lakes incremented by 1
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

    // 2. Search -> Rename (Tab 1 Inventory sub-view)
    await openMonitoringSubView('Lakes Inventory|Inventory', INVENTORY_READY_SEL);
    await browser.typeInto(INVENTORY_SEARCH_SEL, 'E2E Probe Lake');
    await waitForMainText('E2E Probe Lake');
    await browser.clickByText('main table button', '^Rename$');
    await browser.typeInto('[role="dialog"] input[type="text"], .hud-frame input[type="text"]', 'E2E Probe Lake v2');
    await browser.clickByText('button', '^Save Name$');
    await browser.typeInto(INVENTORY_SEARCH_SEL, 'E2E Probe Lake v2');
    await waitForMainText('E2E Probe Lake v2');

    // 3. Details Dossier
    await browser.clickByText('main table button', '^Details$');
    await browser.waitForSelector('[role="dialog"]');
    await browser.clickByText('[role="dialog"] button', '^×$|Close');

    // 4. Delete via non-blocking confirm dialog
    await browser.clickByText('main table button', '^Delete$');
    await browser.clickByText('[role="dialog"] button, [role="alertdialog"] button', 'Confirm|Delete');

    // Verify Total Lakes returns to baseline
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
});
