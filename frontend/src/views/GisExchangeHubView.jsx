import { useEffect, useState } from 'react';
import { useToast } from '../components/ToastProvider';
import {
  API_BASE,
  fetchArcgisAssets,
  getExportCsvUrl,
  getExportGeoJsonUrl,
  getOgcTileUrl,
  getOgcWfsUrl,
  getOgcWmsCapabilitiesUrl,
  getQgisQlrUrl,
  getSitrepPdfUrl,
} from '../api';

export default function GisExchangeHubView({
  lakes = [],
  selectedLakeId,
  setSelectedLakeId,
  selectedLake,
  selectedRisk = 'All',
  pal,
  cardStyle,
  sectionTitle,
  eyebrow,
  calculateRisk,
}) {
  const toast = useToast();
  const [qlrScope, setQlrScope] = useState('lake');
  const [downloadingQlr, setDownloadingQlr] = useState(false);
  const [downloadingCsv, setDownloadingCsv] = useState(false);
  const [downloadingGeoJson, setDownloadingGeoJson] = useState(false);
  const [arcgisManifest, setArcgisManifest] = useState({ available: false, assets: [] });

  useEffect(() => {
    fetchArcgisAssets()
      .then((res) => {
        if (res) setArcgisManifest(res);
      })
      .catch(() => {});
  }, []);

  const originPrefix =
    typeof window !== 'undefined' && !API_BASE ? window.location.origin : API_BASE;

  const toDisplayUrl = (relOrAbs) => {
    if (/^https?:\/\//i.test(relOrAbs)) return relOrAbs;
    return `${originPrefix}${relOrAbs.startsWith('/') ? relOrAbs : `/${relOrAbs}`}`;
  };

  const wfsFeaturesUrl = toDisplayUrl(
    getOgcWfsUrl({ REQUEST: 'GetFeature', LAKE_ID: qlrScope === 'lake' ? selectedLakeId : undefined }),
  );
  const wfsCapsUrl = toDisplayUrl(getOgcWfsUrl({ REQUEST: 'GetCapabilities' }));
  const wmsCapsUrl = toDisplayUrl(getOgcWmsCapabilitiesUrl());
  const inundationTileUrl = toDisplayUrl(getOgcTileUrl('inundation_zones'));
  const bathymetryTileUrl = toDisplayUrl(getOgcTileUrl('bathymetry'));
  const satelliteTileUrl = toDisplayUrl(getOgcTileUrl('satellite_basemap'));

  const copyText = async (label, value) => {
    try {
      await navigator.clipboard?.writeText(value);
      toast.success(`Copied ${label} URL to clipboard`, { title: 'Clipboard' });
    } catch {
      toast.info(value, { title: label });
    }
  };

  const triggerBlobDownload = async (url, filename, setBusy, successTitle) => {
    setBusy(true);
    try {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      window.setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(objUrl);
      }, 2500);
      toast.success(`Downloaded ${filename}`, { title: successTitle });
    } catch (err) {
      toast.error(`Download failed (${err?.message || 'network error'})`, { title: successTitle });
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadQlr = () => {
    if (!selectedLakeId) {
      toast.warning('Select a glacial lake first', { title: 'QGIS .qlr Export' });
      return;
    }
    const url = getQgisQlrUrl(selectedLakeId, { scope: qlrScope });
    const fname = qlrScope === 'all' ? 'glof_lakes_all.qlr' : `glof_lake_${selectedLakeId}.qlr`;
    triggerBlobDownload(url, fname, setDownloadingQlr, 'QGIS Layer Definition');
  };

  const handleExportCsv = () => {
    triggerBlobDownload(
      getExportCsvUrl({ risk_level: selectedRisk }),
      'glof_lakes_export.csv',
      setDownloadingCsv,
      'CSV Export',
    );
  };

  const handleExportGeoJson = () => {
    triggerBlobDownload(
      getExportGeoJsonUrl({ risk_level: selectedRisk }),
      'glof_lakes_export.geojson',
      setDownloadingGeoJson,
      'GeoJSON Export',
    );
  };

  const pyqgisSnippet = `# glof_portal_sync / main_plugin.py quick-start
PORTAL_BASE = "${originPrefix || 'https://glof-portal.onrender.com'}"
TARGET_LAKE_ID = ${selectedLakeId || 1}
# 1. Authenticate: POST {PORTAL_BASE}/auth/login (username, password)
# 2. Load WFS Polygons: {PORTAL_BASE}/ogc/wfs?SERVICE=WFS&REQUEST=GetFeature&TYPENAMES=glof:glacial_lakes
# 3. Push Edited Polygon: POST {PORTAL_BASE}/lakes/${selectedLakeId || 1}/geometry`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* Synchronized Target Lake & One-Click QGIS .qlr Card */}
      <div className="hud-frame" style={{ ...cardStyle, padding: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginBottom: 18 }}>
          <div style={{ flex: '1 1 300px', minWidth: 0 }}>
            <div style={eyebrow}>QGIS Desktop Integration (R3)</div>
            <h3 style={sectionTitle}>One-Click QGIS Layer Definition (.qlr)</h3>
            <p style={{ margin: '6px 0 0', fontSize: 13.5, color: pal.mid, lineHeight: 1.5 }}>
              Generates an XML <code>.qlr</code> definition pointing to the active OGC WFS polygon layer with pre-baked
              graduated symbology mapped to <code>glof_risk_index</code>.
            </p>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 260, maxWidth: '100%' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: pal.mid }}>
              <span className="mono-label" style={{ fontSize: 10 }}>Target Glacial Lake</span>
              <select
                aria-label="Select glacial lake for QGIS export"
                value={String(selectedLakeId || '')}
                onChange={(e) => setSelectedLakeId(Number(e.target.value))}
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: `1px solid ${pal.border}`,
                  background: pal.panelAlt,
                  color: pal.hi,
                  fontSize: 13.5,
                  fontWeight: 600,
                }}
              >
                {lakes.map((l) => (
                  <option key={l.id} value={String(l.id)}>
                    {l.name} ({l.area_ha} ha · {calculateRisk(l.area_ha, l.risk_level)})
                  </option>
                ))}
              </select>
            </label>

            <div style={{ display: 'flex', gap: 8 }}>
              {[
                { id: 'lake', label: 'Selected Lake' },
                { id: 'all', label: 'All Monitored Lakes' },
              ].map((sc) => {
                const active = qlrScope === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setQlrScope(sc.id)}
                    style={{
                      flex: 1,
                      padding: '7px 10px',
                      borderRadius: 8,
                      border: active ? '1px solid #5eead4' : `1px solid ${pal.border}`,
                      background: active ? 'rgba(94,234,212,0.16)' : pal.panelAlt,
                      color: active ? '#5eead4' : pal.mid,
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {sc.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Graduated Symbology Legend Preview & Primary Download CTA */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 14,
            flexWrap: 'wrap',
            padding: '14px 16px',
            borderRadius: 12,
            background: pal.panelAlt,
            border: `1px solid ${pal.border}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <span className="mono-label" style={{ fontSize: 10, color: pal.mid }}>Graduated Symbology</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: '#22c55e' }}>
              <span style={{ width: 10, height: 10, borderRadius: 3, background: '#22c55e' }} /> Low (0–40)
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: '#eab308' }}>
              <span style={{ width: 10, height: 10, borderRadius: 3, background: '#eab308' }} /> Moderate (40–70)
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: '#ef4444' }}>
              <span style={{ width: 10, height: 10, borderRadius: 3, background: '#ef4444' }} /> High (70–100)
            </span>
          </div>

          <button
            type="button"
            disabled={downloadingQlr || !selectedLakeId}
            onClick={handleDownloadQlr}
            className="btn-3d"
            style={{
              padding: '11px 20px',
              borderRadius: 10,
              border: 'none',
              background: downloadingQlr ? '#94a3b8' : 'linear-gradient(135deg,#5eead4,#38bdf8)',
              color: '#06131a',
              fontWeight: 800,
              fontSize: 13.5,
              cursor: downloadingQlr ? 'wait' : 'pointer',
            }}
          >
            Download QGIS Layer Definition (.qlr)
          </button>
        </div>
      </div>

      {/* OGC Web Services Endpoints */}
      <div style={{ ...cardStyle, padding: 24 }}>
        <div style={eyebrow}>OGC Spatial Endpoints (PostGIS / FastAPI)</div>
        <h3 style={{ ...sectionTitle, marginBottom: 14 }}>WFS Vector, WMS &amp; XYZ Raster Tile Services</h3>

        <div className="grid-2">
          {[
            { label: 'OGC WFS GetFeature (GeoJSON Polygons)', url: wfsFeaturesUrl },
            { label: 'OGC WFS GetCapabilities (XML)', url: wfsCapsUrl },
            { label: 'OGC WMS GetCapabilities (XML)', url: wmsCapsUrl },
            { label: 'XYZ Tiles · Inundation Zones', url: inundationTileUrl },
            { label: 'XYZ Tiles · Bathymetry', url: bathymetryTileUrl },
            { label: 'XYZ Tiles · Satellite Basemap', url: satelliteTileUrl },
          ].map((ep) => (
            <div
              key={ep.label}
              style={{
                padding: 14,
                borderRadius: 12,
                background: pal.panelAlt,
                border: `1px solid ${pal.border}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="mono-label" style={{ fontSize: 10, color: pal.accent, fontWeight: 700 }}>{ep.label}</span>
                <button
                  type="button"
                  onClick={() => copyText(ep.label, ep.url)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 7,
                    border: `1px solid ${pal.border}`,
                    background: pal.panel,
                    color: pal.signal,
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Copy URL
                </button>
              </div>
              <code
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11.5,
                  color: pal.hi,
                  wordBreak: 'break-all',
                  lineHeight: 1.4,
                }}
              >
                {ep.url}
              </code>
            </div>
          ))}
        </div>
      </div>

      {/* Bulk Data Exports & SITREP + PyQGIS Plugin Guide */}
      <div className="grid-2">
        {/* Bulk Exports */}
        <div style={{ ...cardStyle, padding: 24 }}>
          <div style={eyebrow}>Self-Serve Data Export Center</div>
          <h3 style={{ ...sectionTitle, marginBottom: 10 }}>Inventory &amp; SITREP Downloads</h3>
          <p style={{ margin: '0 0 18px', fontSize: 13, color: pal.mid, lineHeight: 1.5 }}>
            Download filtered inventory tables, RFC 7946 GeoJSON polygons/points, or an official GLOF Situation Report PDF for{' '}
            <strong>{selectedLake?.name || 'selected lake'}</strong>.
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={downloadingCsv}
              onClick={handleExportCsv}
              className="btn-3d"
              style={{
                padding: '10px 16px',
                borderRadius: 10,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                color: pal.signal,
                fontWeight: 800,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              {downloadingCsv ? 'Exporting CSV…' : 'Export CSV'}
            </button>
            <button
              type="button"
              disabled={downloadingGeoJson}
              onClick={handleExportGeoJson}
              className="btn-3d"
              style={{
                padding: '10px 16px',
                borderRadius: 10,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                color: pal.accent,
                fontWeight: 800,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              {downloadingGeoJson ? 'Exporting GeoJSON…' : 'Export GeoJSON'}
            </button>
            {selectedLakeId && (
              <a
                href={getSitrepPdfUrl(selectedLakeId)}
                target="_blank"
                rel="noreferrer"
                className="btn-3d"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  padding: '10px 16px',
                  borderRadius: 10,
                  background: 'linear-gradient(135deg, #ec4899, #38bdf8)',
                  color: '#fff',
                  fontWeight: 800,
                  fontSize: 13,
                  textDecoration: 'none',
                }}
              >
                Download SITREP PDF
              </a>
            )}
          </div>
        </div>

        {/* Bi-Directional PyQGIS Plugin Guide */}
        <div style={{ ...cardStyle, padding: 24 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <div>
              <div style={eyebrow}>Bi-Directional QGIS Sync (R4)</div>
              <h3 style={sectionTitle}>PyQGIS Plugin (<code>main_plugin.py</code>)</h3>
            </div>
            <button
              type="button"
              onClick={() => copyText('PyQGIS snippet', pyqgisSnippet)}
              style={{
                padding: '6px 12px',
                borderRadius: 8,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                color: pal.accent,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Copy Config
            </button>
          </div>
          <ol style={{ margin: '8px 0 12px', paddingLeft: 18, fontSize: 12.5, color: pal.mid, lineHeight: 1.55 }}>
            <li>Install <code>qgis_plugin/glof_portal_sync/main_plugin.py</code> in your QGIS Python plugins folder.</li>
            <li>Authenticate via <code>POST /auth/login</code> to obtain a Bearer JWT token.</li>
            <li>Load monitored polygons via <code>GET /ogc/wfs</code> or load the downloaded <code>.qlr</code> layer.</li>
            <li>Digitize updated lake boundaries and push changes via <code>POST /lakes/&#123;lake_id&#125;/geometry</code>.</li>
          </ol>
          <pre
            style={{
              margin: 0,
              padding: 12,
              borderRadius: 10,
              background: '#060b13',
              border: `1px solid ${pal.border}`,
              color: '#5eead4',
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              overflowX: 'auto',
              whiteSpace: 'pre-wrap',
            }}
          >
            {pyqgisSnippet}
          </pre>
        </div>
      </div>

      {/* ArcGIS Pro Exported Web-Ready Assets */}
      <div style={{ ...cardStyle, padding: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
          <div>
            <div style={eyebrow}>ArcGIS Pro / ArcPy Pipeline Exports</div>
            <h3 style={sectionTitle}>Web-Ready ArcGIS Pro GeoJSON Assets</h3>
          </div>
          <span
            className="mono-label"
            style={{
              padding: '5px 12px',
              borderRadius: 999,
              fontSize: 10.5,
              fontWeight: 700,
              background: arcgisManifest?.assets?.length ? 'rgba(45,212,142,0.14)' : 'rgba(245,165,36,0.14)',
              color: arcgisManifest?.assets?.length ? '#2dd48e' : '#f5a524',
            }}
          >
            {arcgisManifest?.assets?.length ? `${arcgisManifest.assets.length} ArcGIS Layers Active` : 'Awaiting ArcGIS Export'}
          </span>
        </div>

        {arcgisManifest?.assets?.length > 0 ? (
          <div className="grid-2">
            {arcgisManifest.assets.map((asset) => {
              const fullUrl = toDisplayUrl(asset.url);
              return (
                <div
                  key={asset.id}
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: pal.panelAlt,
                    border: `1px solid ${pal.border}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 700, color: pal.hi, fontSize: 13.5 }}>{asset.name}</span>
                    <span className="mono-label" style={{ fontSize: 10, color: pal.accent }}>
                      {asset.geometry_type} · {asset.feature_count} features
                    </span>
                  </div>
                  {asset.description && (
                    <div style={{ fontSize: 12, color: pal.mid }}>{asset.description}</div>
                  )}
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <code style={{ flex: 1, fontFamily: 'var(--font-mono)', fontSize: 11, color: pal.signal, wordBreak: 'break-all' }}>
                      {fullUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyText(asset.name, fullUrl)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 7,
                        border: `1px solid ${pal.border}`,
                        background: pal.panel,
                        color: pal.signal,
                        fontSize: 11.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Copy URL
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p style={{ margin: 0, fontSize: 13, color: pal.mid }}>
            ArcGIS Pro geoprocessing outputs (KDE Hazard Density, Getis-Ord Gi* Hotspots, Watershed Buffers) will appear
            here automatically once exported to <code>/arcgis/manifest.json</code>.
          </p>
        )}
      </div>
    </div>
  );
}
