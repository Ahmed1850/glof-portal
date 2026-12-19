import axios from 'axios';

/**
 * Backend base URL.
 * - Local dev: defaults to http://127.0.0.1:8000
 * - Same-origin free host (Render): set VITE_API_URL= (empty) at build time
 * - Split host (Vercel UI + Render API): set VITE_API_URL=https://your-api.onrender.com
 *
 * Also auto-detects onrender.com at runtime so a bad/missing build env never
 * points the production UI at 127.0.0.1.
 */
function resolveApiBase() {
  if (typeof window !== 'undefined') {
    const host = window.location.hostname || '';
    // Single-service Render deploy: always same-origin
    if (host.endsWith('onrender.com')) {
      return '';
    }
  }
  if (import.meta.env.VITE_API_URL === undefined || import.meta.env.VITE_API_URL === null) {
    return 'http://127.0.0.1:8000';
  }
  return String(import.meta.env.VITE_API_URL).replace(/\/$/, '');
}

export const API_BASE = resolveApiBase();

/**
 * Resolve an API endpoint path against API_BASE.
 * @param {string} [path='']
 * @returns {string}
 */
export const apiUrl = (path = '') => {
  if (/^https?:\/\//i.test(path)) return path;
  const p = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${p}`;
};

/**
 * Determine whether an error originated from an aborted/canceled request.
 * @param {unknown} err
 * @returns {boolean}
 */
export function isAbortError(err) {
  if (!err || typeof err !== 'object') return false;
  return (
    axios.isCancel(err) ||
    err.name === 'AbortError' ||
    err.name === 'CanceledError' ||
    err.code === 'ERR_CANCELED'
  );
}

/**
 * Strip null, undefined, empty string, and optionally 'All' filter values.
 * @param {Record<string, unknown>} [params]
 * @param {{ omitAll?: boolean }} [opts]
 * @returns {Record<string, string | number | boolean>}
 */
function cleanParams(params = {}, { omitAll = false } = {}) {
  const cleaned = {};
  for (const [key, val] of Object.entries(params || {})) {
    if (val === undefined || val === null || val === '') continue;
    if (omitAll && val === 'All') continue;
    cleaned[key] = val;
  }
  return cleaned;
}

/**
 * Build a URL with sanitized query parameters.
 * @param {string} path
 * @param {Record<string, unknown>} [params]
 * @param {{ omitAll?: boolean }} [opts]
 * @returns {string}
 */
function buildEndpointUrl(path, params = {}, opts = {}) {
  const cleaned = cleanParams(params, opts);
  const qs = new URLSearchParams();
  for (const [key, val] of Object.entries(cleaned)) {
    qs.set(key, String(val));
  }
  const query = qs.toString();
  return apiUrl(query ? `${path}?${query}` : path);
}

/**
 * Normalize an axios failure into an Error carrying `status` and `detail`.
 * @param {unknown} err
 * @returns {Error & { status?: number, detail?: string }}
 */
function normalizeApiError(err) {
  if (isAbortError(err)) return err;
  const status = err?.response?.status;
  const rawDetail = err?.response?.data?.detail;
  const detail =
    typeof rawDetail === 'string' && rawDetail.trim()
      ? rawDetail.trim()
      : err?.message || (status ? `Request failed (${status})` : 'Network request failed');
  const normalized = new Error(detail);
  normalized.status = status;
  normalized.detail = detail;
  normalized.cause = err;
  return normalized;
}

/**
 * Support passing either `{ signal, timeout, omitAll }` or a bare `AbortSignal`.
 * @param {AbortSignal | { signal?: AbortSignal, timeout?: number, omitAll?: boolean }} [optionsOrSignal]
 * @returns {{ signal?: AbortSignal, timeout?: number, omitAll?: boolean }}
 */
function normalizeOptions(optionsOrSignal) {
  if (!optionsOrSignal) return {};
  if (typeof AbortSignal !== 'undefined' && optionsOrSignal instanceof AbortSignal) {
    return { signal: optionsOrSignal };
  }
  if (typeof optionsOrSignal.aborted === 'boolean' && typeof optionsOrSignal.addEventListener === 'function') {
    return { signal: optionsOrSignal };
  }
  return optionsOrSignal;
}

/**
 * Perform an AbortSignal-aware GET request via axios.
 * @template T
 * @param {string} path
 * @param {{ params?: Record<string, unknown>, timeout?: number, signal?: AbortSignal, omitAll?: boolean }} [options]
 * @returns {Promise<T>}
 */
async function apiGet(path, { params = {}, timeout = 20000, signal, omitAll = false } = {}) {
  try {
    const res = await axios.get(apiUrl(path), {
      params: cleanParams(params, { omitAll }),
      timeout,
      signal,
    });
    return res.data;
  } catch (err) {
    throw normalizeApiError(err);
  }
}

async function apiSend(method, path, data = null, { params = {}, timeout = 20000, signal, omitAll = false } = {}) {
  try {
    const res = await axios({
      method,
      url: apiUrl(path),
      data,
      params: cleanParams(params, { omitAll }),
      timeout,
      signal,
    });
    return res.data;
  } catch (err) {
    throw normalizeApiError(err);
  }
}

/**
 * @typedef {Object} BreachSimulationParams
 * @property {number} [breach_fraction=0.75]
 * @property {'moraine'|'ice'|'landslide'} [dam_type='moraine']
 * @property {number} [breach_duration_min=45]
 * @property {number} [mean_depth_m]
 */

/**
 * @typedef {Object} BreachSimulationResponse
 * @property {number} lake_id
 * @property {string} lake_name
 * @property {string} basin_id
 * @property {string} basin_name
 * @property {Object} params
 * @property {number} volume_m3
 * @property {{ froehlich_m3s: number, costa_m3s: number, walder_oconnor_m3s: number, ensemble_m3s: number }} peak_discharge
 * @property {Array<{ distance_km: number, elevation_m: number, label: string }>} elevation_profile
 * @property {Array<{ time_min: number, discharge_m3s: number }>} hydrograph
 * @property {Array<{ name: string, distance_km: number, elevation_m: number, eta_min: number, recession_min: number, attenuated_q_m3s: number, stage_rise_m: number, severity: string }>} downstream_nodes
 * @property {{ elevation_source: string, fallback_used: boolean }} provenance
 */

export function fetchBreachSimulation(lakeId, params = {}, options = {}) {
  const opts = normalizeOptions(options);
  return apiGet(`/analytics/breach-simulation/${encodeURIComponent(lakeId)}`, {
    params: {
      breach_fraction: params.breach_fraction ?? 0.75,
      dam_type: params.dam_type ?? 'moraine',
      breach_duration_min: params.breach_duration_min ?? 45,
      mean_depth_m: params.mean_depth_m,
    },
    ...opts,
  });
}

export function fetchLakeTriggers(lakeId, options = {}) {
  return apiGet(`/analytics/triggers/${encodeURIComponent(lakeId)}`, normalizeOptions(options));
}

export function fetchRegionalTriggers(options = {}) {
  return apiGet('/analytics/triggers/regional', normalizeOptions(options));
}

export function fetchDistrictAnalytics(options = {}) {
  return apiGet('/analytics/districts', normalizeOptions(options));
}

export function fetchBasinCascade(options = {}) {
  return apiGet('/analytics/basins/cascade', normalizeOptions(options));
}

export function fetchLakeComparison(lakeIds, options = {}) {
  const serialized = Array.isArray(lakeIds) ? lakeIds.join(',') : lakeIds;
  return apiGet('/analytics/compare', {
    params: serialized ? { lake_ids: serialized } : {},
    ...normalizeOptions(options),
  });
}

export function fetchSensitivity(lakeId, params = {}, options = {}) {
  return apiGet(`/analytics/sensitivity/${encodeURIComponent(lakeId)}`, {
    params: {
      temp_delta_c: params.temp_delta_c ?? 0.0,
      n_samples: params.n_samples ?? 500,
    },
    ...normalizeOptions(options),
  });
}

export function fetchProviderTelemetry(options = {}) {
  return apiGet('/analytics/providers', normalizeOptions(options));
}

export function fetchSitrepBriefing(lakeId, options = {}) {
  return apiGet(`/reports/sitrep/${encodeURIComponent(lakeId)}/briefing`, normalizeOptions(options));
}

export function fetchLakeRisk(lakeId, options = {}) {
  return apiGet(`/risk/${encodeURIComponent(lakeId)}`, normalizeOptions(options));
}

export function fetchFloodCorridor(lakeId, options = {}) {
  return apiGet(`/lakes/${encodeURIComponent(lakeId)}/flood-corridor`, normalizeOptions(options));
}

export function fetchSpatialSearch(params = {}, options = {}) {
  return apiGet('/lakes/spatial-search', {
    params,
    ...normalizeOptions(options),
  });
}

export function getExportGeoJsonUrl(params = {}) {
  return buildEndpointUrl('/reports/export/geojson', params, { omitAll: true });
}

export function getExportCsvUrl(params = {}) {
  return buildEndpointUrl('/reports/export/csv', params, { omitAll: true });
}

export function getSitrepBriefingUrl(lakeId) {
  return apiUrl(`/reports/sitrep/${encodeURIComponent(lakeId)}/briefing`);
}

export function getSitrepPdfUrl(lakeId) {
  return apiUrl(`/reports/sitrep/${encodeURIComponent(lakeId)}`);
}

export function getLakesGeoJsonUrl(params = {}) {
  return buildEndpointUrl('/lakes/geojson', params, { omitAll: true });
}

// ==================== R1 TAB BRIDGES & OGC / QGIS HELPERS ====================

/**
 * Fetch annual area expansion rate (km²/yr) and z-score outlier alerts (`GET /analytics/time-series/{lakeId}`).
 */
export function fetchLakeTimeSeries(lakeId, options = {}) {
  return apiGet(`/analytics/time-series/${encodeURIComponent(lakeId)}`, normalizeOptions(options));
}

/**
 * Fetch Sentinel past vs latest imagery comparison metadata (`GET /analytics/sentinel-compare/{lakeId}`).
 */
export function fetchSentinelCompare(lakeId, params = {}, options = {}) {
  return apiGet(`/analytics/sentinel-compare/${encodeURIComponent(lakeId)}`, {
    params: {
      past_year: params.past_year ?? 2018,
      latest_year: params.latest_year ?? 2025,
      sensor: params.sensor ?? 's2_ndwi',
    },
    ...normalizeOptions(options),
  });
}

/**
 * Build deterministic Sentinel compare PNG image URL (`GET /analytics/sentinel-compare/{lakeId}/image`).
 */
export function getSentinelCompareImageUrl(lakeId, params = {}) {
  return buildEndpointUrl(`/analytics/sentinel-compare/${encodeURIComponent(lakeId)}/image`, {
    year: params.year ?? 2025,
    sensor: params.sensor ?? 's2_ndwi',
  });
}

/**
 * Fetch downstream vulnerable roads, bridges, and villages exposure (`GET /analytics/exposure/{lakeId}`).
 */
export function fetchLakeExposure(lakeId, params = {}, options = {}) {
  return apiGet(`/analytics/exposure/${encodeURIComponent(lakeId)}`, {
    params: {
      breach_fraction: params.breach_fraction ?? 0.75,
      dam_type: params.dam_type ?? 'moraine',
    },
    ...normalizeOptions(options),
  });
}

/**
 * Fetch current hydro-meteorological telemetry with Watch/Warning/Critical thresholds (`GET /analytics/hydromet/{lakeId}`).
 */
export function fetchLakeHydromet(lakeId, options = {}) {
  return apiGet(`/analytics/hydromet/${encodeURIComponent(lakeId)}`, normalizeOptions(options));
}

/**
 * Build QGIS Layer Definition (.qlr) XML download URL (`GET /ogc/qgis/{lakeId}.qlr`).
 */
export function getQgisQlrUrl(lakeId, params = {}) {
  const scope = typeof params === 'string' ? params : (params.scope ?? 'lake');
  return buildEndpointUrl(`/ogc/qgis/${encodeURIComponent(lakeId)}.qlr`, { scope });
}

/**
 * Build OGC WFS URL (`GET /ogc/wfs`).
 */
export function getOgcWfsUrl(params = {}) {
  return buildEndpointUrl(
    '/ogc/wfs',
    {
      SERVICE: 'WFS',
      VERSION: '2.0.0',
      REQUEST: params.REQUEST ?? params.request ?? 'GetFeature',
      TYPENAMES: 'glof:glacial_lakes',
      OUTPUTFORMAT: 'application/geo+json',
      ...params,
    },
    { omitAll: true },
  );
}

/**
 * Base OGC WMS URL (`/ogc/wms`).
 */
export function getOgcWmsBaseUrl() {
  return apiUrl('/ogc/wms');
}

/**
 * Build OGC WMS GetCapabilities URL (`/ogc/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities`).
 */
export function getOgcWmsCapabilitiesUrl() {
  return buildEndpointUrl('/ogc/wms', {
    SERVICE: 'WMS',
    VERSION: '1.3.0',
    REQUEST: 'GetCapabilities',
  });
}

/**
 * Build OGC XYZ raster tile template URL (`/ogc/tiles/{layer}/{z}/{x}/{y}.png`).
 */
export function getOgcTileUrl(layer = 'inundation_zones') {
  return apiUrl(`/ogc/tiles/${encodeURIComponent(layer)}/{z}/{x}/{y}.png`);
}

// ==================== LAKES CRUD, GEE & EARLY WARNING HELPERS ====================

export function fetchLakes(options = {}) {
  return apiGet('/lakes/', normalizeOptions(options));
}

export function createLake(payload, options = {}) {
  return apiSend('post', '/lakes/', payload, normalizeOptions(options));
}

export function deleteLake(lakeId, options = {}) {
  return apiSend('delete', `/lakes/${encodeURIComponent(lakeId)}`, null, normalizeOptions(options));
}

export function renameLake(lakeId, newName, options = {}) {
  return apiSend('put', `/lakes/${encodeURIComponent(lakeId)}/rename`, null, {
    params: { new_name: newName },
    ...normalizeOptions(options),
  });
}

export function matchLakeNames(options = {}) {
  return apiSend('post', '/lakes/match-names', null, normalizeOptions(options));
}

export function bulkCreateLakes(payload, options = {}) {
  return apiSend('post', '/lakes/bulk', payload, normalizeOptions(options));
}

export function fetchBasins(options = {}) {
  return apiGet('/early-warning/basins', { timeout: 60000, ...normalizeOptions(options) });
}

export function fetchEarlyWarningMonitor(params = {}, options = {}) {
  return apiGet('/early-warning/monitor', {
    params,
    timeout: 90000,
    ...normalizeOptions(options),
  });
}

export function startEarlyWarningJob(params = {}, options = {}) {
  return apiSend('post', '/early-warning/monitor/jobs', null, {
    params,
    timeout: 30000,
    ...normalizeOptions(options),
  });
}

export function fetchEarlyWarningJobStatus(jobId, options = {}) {
  return apiGet(`/early-warning/monitor/jobs/${encodeURIComponent(jobId)}`, {
    timeout: 20000,
    ...normalizeOptions(options),
  });
}

export function fetchDetectLakes(options = {}) {
  return apiGet('/gee/detect-lakes', { timeout: 90000, ...normalizeOptions(options) });
}

export function fetchGeeHistorical(lat, lon, options = {}) {
  return apiGet('/gee/historical', {
    params: { lat, lon },
    timeout: 90000,
    ...normalizeOptions(options),
  });
}

export function fetchGeeThumbnail(lat, lon, mode = 'ndwi', options = {}) {
  return apiGet('/gee/thumbnail', {
    params: { lat, lon, mode },
    timeout: 45000,
    ...normalizeOptions(options),
  });
}

export function fetchGeeThumbnailsPack(lat, lon, bufferM = 12000, options = {}) {
  return apiGet('/gee/thumbnails', {
    params: { lat, lon, buffer_m: bufferM, modes: 'ndwi,rgb,sar' },
    timeout: 120000,
    ...normalizeOptions(options),
  });
}

export function fetchGeeExposure(lat, lon, riskLevel, options = {}) {
  return apiGet('/gee/exposure', {
    params: { lat, lon, risk_level: riskLevel },
    timeout: 120000,
    ...normalizeOptions(options),
  });
}

export function fetchGeeStatus(options = {}) {
  return apiGet('/gee/status', { timeout: 10000, ...normalizeOptions(options) });
}

// ==================== STATIC GEOJSON & ARCGIS PRO CACHE ====================

const _STATIC_GEO_CACHE = new Map();

/**
 * Fetch and cache static GeoJSON/JSON assets with in-flight promise deduplication.
 * @param {string} url
 * @param {{ signal?: AbortSignal, optional?: boolean }} [options]
 */
export function fetchStaticJsonCached(url, options = {}) {
  const opts = normalizeOptions(options);
  const target = url.startsWith('/') || /^https?:\/\//i.test(url) ? url : `/${url}`;
  if (_STATIC_GEO_CACHE.has(target)) {
    return _STATIC_GEO_CACHE.get(target);
  }
  const p = fetch(target, { signal: opts.signal })
    .then(async (res) => {
      if (!res.ok) {
        if (opts.optional && res.status === 404) return null;
        const err = new Error(`Static asset unavailable (${res.status}): ${target}`);
        err.status = res.status;
        throw err;
      }
      return res.json();
    })
    .catch((err) => {
      _STATIC_GEO_CACHE.delete(target);
      if (opts.optional && !isAbortError(err)) return null;
      throw err;
    });
  _STATIC_GEO_CACHE.set(target, p);
  return p;
}

export function fetchProvincialBoundaryGeoJson(options = {}) {
  return fetchStaticJsonCached('/geo/glof_provincial_boundary.geojson', options);
}

export function fetchDistrictsGeoJson(options = {}) {
  return fetchStaticJsonCached('/geo/glof_districts.geojson', options);
}

/**
 * Fetch ArcGIS Pro web-ready layer manifest.
 * Priority: 1) GET /analytics/arcgis-assets (M2), 2) static /arcgis/manifest.json, 3) empty fallback.
 */
export async function fetchArcgisAssets(options = {}) {
  const opts = normalizeOptions(options);
  try {
    const data = await apiGet('/analytics/arcgis-assets', { timeout: 8000, ...opts });
    if (data && Array.isArray(data.assets) && data.assets.length > 0) {
      return {
        available: true,
        generated_by: data.generated_by || 'ArcGIS Pro / ArcPy',
        assets: data.assets,
      };
    }
  } catch (err) {
    if (isAbortError(err)) throw err;
  }

  try {
    const manifest = await fetchStaticJsonCached('/arcgis/manifest.json', { ...opts, optional: true });
    const rawAssets = Array.isArray(manifest?.assets)
      ? manifest.assets
      : Array.isArray(manifest?.layers)
        ? manifest.layers
        : [];
    const assets = rawAssets.map((a, idx) => ({
      id: a.id || a.key || `arcgis_${idx}`,
      name: a.name || a.title || `ArcGIS Layer ${idx + 1}`,
      description: a.description || '',
      url: a.url || (a.file ? `/arcgis/${a.file}` : `/arcgis/${a.id}.geojson`),
      geometry_type: a.geometry_type || a.type || 'GeoJSON',
      feature_count: Number(a.feature_count ?? a.count ?? 0),
      style_hint: a.style_hint || a.kind || null,
    }));
    return {
      available: assets.length > 0,
      generated_by: manifest?.generated_by || 'ArcGIS Pro / ArcPy',
      assets,
    };
  } catch (err) {
    if (isAbortError(err)) throw err;
  }

  return { available: false, generated_by: 'ArcGIS Pro / ArcPy', assets: [] };
}

export async function fetchArcgisLayerGeoJson(assetUrl, options = {}) {
  if (!assetUrl) return null;
  const target = assetUrl.startsWith('/') || /^https?:\/\//i.test(assetUrl)
    ? assetUrl
    : `/arcgis/${assetUrl}`;
  return fetchStaticJsonCached(target, { ...options, optional: true });
}

// ==================== KASH-GLOF v1 RESEARCH MODEL ====================

export const KASH_GLOF_CITATIONS = [
  {
    id: 'huggel2002',
    citation: 'Huggel et al. (2002)',
    journal: 'Can. Geotech. J. 39(2):316–330',
    role: 'Empirical lake depth D = 0.104·A^0.42 & outburst volume V = 0.104·A^1.42 scaling',
  },
  {
    id: 'allen2019',
    citation: 'Allen et al. (2019)',
    journal: 'Sci. Bull. 64(7):435–444',
    role: '4-factor Himalayan susceptibility, ≥30° avalanche source slope & 1 km dam distal slope',
  },
  {
    id: 'rounce2016',
    citation: 'Rounce et al. (2016)',
    journal: 'HESS 20:3455–3475',
    role: 'Ice/rock avalanche mass-movement trajectories (45–60°), freeboard & expansion rate',
  },
  {
    id: 'emmer2014',
    citation: 'Emmer & Vilímek (2014)',
    journal: 'HESS 18(9):3461–3479',
    role: 'Scenario-decomposed trigger pathways & dominant dam failure mode classification',
  },
  {
    id: 'veh2020',
    citation: 'Veh, Korup & Walz (2020)',
    journal: 'PNAS 117(2):907–912',
    role: 'Nonlinear lake volume & expansion rate outburst hazard scaling across High Mountain Asia',
  },
  {
    id: 'zheng2021',
    citation: 'Zheng et al. (2021)',
    journal: 'Nature Clim. Change 11:411–417',
    role: 'Weighted Third Pole multi-parameter susceptibility & downstream exposure synthesis',
  },
  {
    id: 'richardson2000',
    citation: 'Richardson & Reynolds (2000)',
    journal: 'Quat. Int. 65–66:31–47',
    role: 'Ice-cored moraine dam piping & Himalayan GLOF discharge mechanics',
  },
];

function classifyKashBand(score) {
  if (score >= 75) {
    return {
      band: 'Critical',
      guidance:
        'Extreme outburst volume, steep unstable dam or headwall, and high downstream exposure — maintain immediate early-warning vigilance.',
    };
  }
  if (score >= 50) {
    return {
      band: 'High',
      guidance:
        'Large or expanding lake with steep avalanche or moraine-dam terrain — prioritize satellite monitoring and community readiness.',
    };
  }
  if (score >= 25) {
    return {
      band: 'Moderate',
      guidance:
        'Noticeable water storage or steep surrounding slopes — track summer melt expansion and river gauge readings.',
    };
  }
  return {
    band: 'Low',
    guidance: 'Compact or stable glacial lake with gentler surroundings — routine seasonal satellite check.',
  };
}

function buildClientKashFallback(lake, riskRes = null, triggerRes = null) {
  const areaHa = Math.max(0.5, Number(lake?.area_ha || 10));
  const areaM2 = areaHa * 10000;
  const meanDepthM = Math.max(3.5, Math.min(90, 0.104 * Math.pow(areaM2, 0.42)));
  const volumeM3 = areaM2 * meanDepthM;
  const qpM3s = 0.0048 * Math.pow(volumeM3, 0.89);
  const glacierKm = Number(riskRes?.spatial_metrics?.dist_to_glacier_km ?? 4.5);
  const expPct = Number(riskRes?.spatial_metrics?.estimated_expansion_rate_pct ?? 4.0);
  const slopeDeg = Number(riskRes?.spatial_metrics?.terrain_slope_deg ?? 24.0);
  const trigScore = Number(triggerRes?.composite_trigger_score ?? 25.0) / 100;

  const sVol = Math.min(1, Math.max(0, Math.log1p(volumeM3 / 1e5) / Math.log1p(500)));
  const sExp = Math.min(1, Math.max(0, expPct / 25));
  const p1 = +(0.65 * sVol + 0.35 * sExp).toFixed(3);
  const sAval = Math.min(1, Math.max(0, 0.6 * Math.min(1, (slopeDeg + 8 - 14) / 36) + 0.2));
  const sGlac = Math.exp(-glacierKm / 4.5);
  const p2 = +(0.60 * sAval + 0.40 * sGlac).toFixed(3);
  const p3 = +Math.min(1, 0.45 * 0.45 + 0.30 * 0.85 + 0.25 * 0.4).toFixed(3);
  const sQp = Math.min(1, Math.log1p(qpM3s) / Math.log1p(15000));
  const cDown = 0.55 * 0.35 + 0.45 * sQp;
  const p4 = +(0.45 * trigScore + 0.55 * cDown).toFixed(3);

  const sGeo = +((100 * (0.30 * p1 + 0.25 * p2 + 0.20 * p3)) / 0.75).toFixed(1);
  const hKash = +(100 * (0.30 * p1 + 0.25 * p2 + 0.20 * p3 + 0.25 * p4)).toFixed(1);
  const { band, guidance } = classifyKashBand(hKash);

  return {
    lake_id: lake?.id,
    lake_name: lake?.name || `Lake #${lake?.id}`,
    model_name: 'KASH-GLOF v1 (Client Baseline Adapter)',
    fallback_used: true,
    geomorphic_susceptibility_s_geo: sGeo,
    hazard_index_h_kash: hKash,
    band,
    plain_language_guidance: guidance,
    dominant_failure_mode: p2 >= p3 ? 'Ice/Rock Avalanche Overtopping' : 'Moraine/Dam Distal Piping',
    dominant_driver: p1 >= p2 ? 'Lake Storage & Expansion' : 'Steep Headwall & Glacier Proximity',
    pillars: {
      storage_expansion: Math.round(p1 * 100),
      topographic_trigger: Math.round(p2 * 100),
      dam_hydrology: Math.round(p3 * 100),
      dynamic_consequence: Math.round(p4 * 100),
    },
    physical_estimates: {
      mean_depth_m: +meanDepthM.toFixed(1),
      volume_m3: Math.round(volumeM3),
      peak_discharge_m3s: Math.round(qpM3s),
    },
    citations: KASH_GLOF_CITATIONS,
  };
}

function normalizeKashPayload(raw) {
  const pillars = raw?.pillars || {};
  const toPct = (v) => (v == null ? 0 : Number(v) <= 1.0 ? Math.round(Number(v) * 100) : Math.round(Number(v)));
  return {
    ...raw,
    model_name: raw?.model_name || 'KASH-GLOF v1',
    fallback_used: Boolean(raw?.fallback_used),
    geomorphic_susceptibility_s_geo: Number(raw?.geomorphic_susceptibility_s_geo ?? raw?.s_geo ?? 0),
    hazard_index_h_kash: Number(raw?.hazard_index_h_kash ?? raw?.h_kash ?? 0),
    pillars: {
      storage_expansion: toPct(pillars.storage_expansion),
      topographic_trigger: toPct(pillars.topographic_trigger),
      dam_hydrology: toPct(pillars.dam_hydrology),
      dynamic_consequence: toPct(pillars.dynamic_consequence),
    },
    citations: Array.isArray(raw?.citations) && raw.citations.length ? raw.citations : KASH_GLOF_CITATIONS,
  };
}

export async function fetchKashGlofLake(lakeId, lakeFallbackObj = null, options = {}) {
  const opts = normalizeOptions(options);
  try {
    const data = await apiGet(`/analytics/kash-glof/${encodeURIComponent(lakeId)}`, opts);
    return normalizeKashPayload(data);
  } catch (err) {
    if (isAbortError(err)) throw err;
    const [riskRes, trigRes] = await Promise.allSettled([
      fetchLakeRisk(lakeId, opts),
      fetchLakeTriggers(lakeId, opts),
    ]);
    const riskData = riskRes.status === 'fulfilled' ? riskRes.value : null;
    const trigData = trigRes.status === 'fulfilled' ? trigRes.value : null;
    if (riskData?.kash_glof) {
      return normalizeKashPayload(riskData.kash_glof);
    }
    return buildClientKashFallback(
      lakeFallbackObj || { id: lakeId, name: riskData?.lake_name, area_ha: riskData?.area_ha },
      riskData,
      trigData,
    );
  }
}

export async function fetchKashGlofAll(lakesFallback = [], options = {}) {
  const opts = normalizeOptions(options);
  try {
    const data = await apiGet('/analytics/kash-glof', opts);
    const list = Array.isArray(data?.lakes) ? data.lakes.map(normalizeKashPayload) : [];
    return {
      ...data,
      lakes: list,
      citations: data?.citations?.length ? data.citations : KASH_GLOF_CITATIONS,
      fallback_used: Boolean(data?.fallback_used),
    };
  } catch (err) {
    if (isAbortError(err)) throw err;
    const list = (lakesFallback || [])
      .map((l) => buildClientKashFallback(l))
      .sort((a, b) => b.hazard_index_h_kash - a.hazard_index_h_kash);
    return {
      model_name: 'KASH-GLOF v1 (Client Baseline Adapter)',
      count: list.length,
      lakes: list,
      citations: KASH_GLOF_CITATIONS,
      fallback_used: true,
    };
  }
}

// ==================== EXPANDED GEE EARTH OBSERVATION ENDPOINTS ====================

const _GEE_TILE_CACHE = new Map();

/**
 * Fetch zoomable GEE getMapId() XYZ tile URL (`GET /gee/tiles/{layer}`).
 * Layers: 's2_ndwi' | 's2_rgb' | 's1_sar' | 'srtm_slope' | 'srtm_hillshade' | 'lst_summer'
 */
export async function fetchGeeTileLayer(layer = 's2_ndwi', params = {}, options = {}) {
  const opts = normalizeOptions(options);
  const cacheKey = `${layer}:${params.year ?? ''}:${params.lat ?? ''}:${params.lon ?? ''}`;
  const cached = _GEE_TILE_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.ts < 20 * 60 * 1000) {
    return cached.data;
  }
  try {
    const data = await apiGet(`/gee/tiles/${encodeURIComponent(layer)}`, {
      params,
      timeout: 30000,
      ...opts,
    });
    _GEE_TILE_CACHE.set(cacheKey, { ts: Date.now(), data });
    return data;
  } catch (err) {
    if (isAbortError(err)) throw err;
    const ogcMap = {
      s2_ndwi: 'inundation_zones',
      s2_rgb: 'satellite_basemap',
      s1_sar: 'bathymetry',
      srtm_slope: 'bathymetry',
      srtm_hillshade: 'satellite_basemap',
      lst_summer: 'inundation_zones',
    };
    return {
      layer,
      status: 'fallback',
      tile_url: getOgcTileUrl(ogcMap[layer] || 'satellite_basemap'),
      attribution: 'GLOF Portal OGC Fallback Tile Service',
      legend: { label: layer, min: 0, max: 1 },
      fallback_used: true,
    };
  }
}

/**
 * Dual-date temporal change & delta-NDWI XYZ tiles (`GET /gee/temporal-change`).
 */
export async function fetchGeeTemporalChange(params = {}, options = {}) {
  const opts = normalizeOptions(options);
  try {
    return await apiGet('/gee/temporal-change', {
      params: {
        lat: params.lat,
        lon: params.lon,
        year_a: params.year_a ?? 2018,
        year_b: params.year_b ?? 2025,
      },
      timeout: 45000,
      ...opts,
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (params.lakeId) {
      const cmp = await fetchSentinelCompare(
        params.lakeId,
        {
          past_year: params.year_a ?? 2018,
          latest_year: params.year_b ?? 2025,
          sensor: 's2_ndwi',
        },
        opts,
      );
      return {
        year_a: params.year_a ?? 2018,
        year_b: params.year_b ?? 2025,
        tile_url_a: getSentinelCompareImageUrl(params.lakeId, { year: params.year_a ?? 2018, sensor: 's2_ndwi' }),
        tile_url_b: getSentinelCompareImageUrl(params.lakeId, { year: params.year_b ?? 2025, sensor: 's2_ndwi' }),
        delta_tile_url: null,
        area_a_ha: cmp?.past?.area_ha ?? null,
        area_b_ha: cmp?.latest?.area_ha ?? null,
        change_ha: cmp?.delta?.area_ha_change ?? 0,
        change_pct_per_yr:
          cmp?.delta?.pct_change != null
            ? +(Number(cmp.delta.pct_change) / Math.max(1, Number(cmp.delta.years_span || 1))).toFixed(2)
            : 0,
        fallback_used: true,
      };
    }
    return {
      year_a: params.year_a ?? 2018,
      year_b: params.year_b ?? 2025,
      tile_url_a: null,
      tile_url_b: null,
      delta_tile_url: null,
      area_a_ha: null,
      area_b_ha: null,
      change_ha: 0,
      change_pct_per_yr: 0,
      fallback_used: true,
    };
  }
}

/**
 * Vectorize water polygons inside a bounding box (`POST /gee/analyze-roi`).
 */
export async function analyzeGeeRoi(bbox, options = {}) {
  const opts = normalizeOptions(options);
  try {
    return await apiSend('post', '/gee/analyze-roi', bbox, { timeout: 60000, ...opts });
  } catch (err) {
    if (isAbortError(err)) throw err;
    const spatial = await fetchSpatialSearch(
      {
        min_lat: bbox.min_lat,
        min_lon: bbox.min_lon,
        max_lat: bbox.max_lat,
        max_lon: bbox.max_lon,
      },
      opts,
    );
    return {
      source: 'Inventory BBox Fallback',
      fallback_used: true,
      candidates: (spatial?.results || []).map((r) => ({
        name: r.name,
        latitude: r.latitude,
        longitude: r.longitude,
        area_ha: r.area_ha,
        elevation_m: null,
        max_slope_deg: null,
        polygon_geojson: null,
      })),
    };
  }
}

/**
 * Upstream avalanche slope & dam distal slope metrics (`GET /gee/catchment-metrics`).
 */
export async function fetchGeeCatchmentMetrics(params = {}, options = {}) {
  const opts = normalizeOptions(options);
  try {
    return await apiGet('/gee/catchment-metrics', {
      params: { lat: params.lat, lon: params.lon, area_ha: params.area_ha },
      timeout: 30000,
      ...opts,
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    return {
      max_upstream_slope_deg: null,
      steep_fraction_30deg: null,
      dam_distal_slope_deg: null,
      mean_elevation_m: null,
      source: 'Offline / GEE Morphometry Unavailable',
      fallback_used: true,
    };
  }
}


/**
 * Send a message to the server-side GLOF-EYE Gemini AI Copilot (`POST /api/gemini-chat`).
 */
export async function sendGeminiChat(payload, options = {}) {
  const opts = normalizeOptions(options);
  return apiPost('/api/gemini-chat', payload, {
    timeout: 30000,
    ...opts,
  });
}
