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
 * Fetch live hydro-meteorological telemetry with Watch/Warning/Critical thresholds (`GET /analytics/hydromet/{lakeId}`).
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
