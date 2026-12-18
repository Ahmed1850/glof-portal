import { useEffect, useState } from 'react';
import {
  MapContainer,
  Marker,
  Polygon,
  Popup,
  Rectangle,
  TileLayer,
  useMapEvents,
} from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import MapView from '../components/MapView';
import LayerSwipeControl from '../components/LayerSwipeControl';
import { IconSatellite } from '../components/Icons';
import { useConfirm, useToast } from '../components/ToastProvider';
import {
  analyzeGeeRoi,
  bulkCreateLakes,
  createLake,
  fetchDetectLakes,
  fetchGeeHistorical,
  fetchGeeTemporalChange,
  fetchGeeThumbnail,
  fetchGeeTileLayer,
  fetchLakeTimeSeries,
  getSentinelCompareImageUrl,
  isAbortError,
} from '../api';

const FAMOUS_LAKES = [
  { name: 'Attabad Lake', area_ha: 280, latitude: 36.3369, longitude: 74.8675 },
  { name: 'Shisper Lake', area_ha: 48.5, latitude: 36.412, longitude: 74.623 },
  { name: 'Hassanabad Lake', area_ha: 42, latitude: 36.405, longitude: 74.615 },
  { name: 'Passu Lake', area_ha: 12.5, latitude: 36.468, longitude: 74.895 },
  { name: 'Ghamu Bar Lake', area_ha: 16.7, latitude: 36.642, longitude: 73.409 },
  { name: 'Khurdopin Lake', area_ha: 22, latitude: 36.385, longitude: 75.112 },
  { name: 'Rush Lake', area_ha: 13.8, latitude: 36.174, longitude: 74.885 },
  { name: 'Borit Lake', area_ha: 7.5, latitude: 36.432, longitude: 74.862 },
  { name: 'Shimshal Lake', area_ha: 19.5, latitude: 36.485, longitude: 75.325 },
  { name: 'Hispar Lake', area_ha: 14.2, latitude: 36.178, longitude: 75.187 },
  { name: 'Satpara Lake', area_ha: 28, latitude: 35.225, longitude: 75.632 },
  { name: 'Sokha Lake', area_ha: 11.4, latitude: 35.918, longitude: 75.421 },
  { name: 'Baltoro Lake', area_ha: 35, latitude: 35.752, longitude: 76.435 },
  { name: 'Talidas Lake', area_ha: 5.2, latitude: 36.21, longitude: 73.85 },
];

const GEE_LAYERS = [
  { id: 's2_ndwi', label: 'Sentinel-2 NDWI (Water)' },
  { id: 's2_rgb', label: 'Sentinel-2 RGB' },
  { id: 's1_sar', label: 'Sentinel-1 SAR (All-Weather)' },
  { id: 'srtm_slope', label: 'SRTM Slope (>30° Avalanche)' },
  { id: 'srtm_hillshade', label: 'SRTM Hillshade' },
  { id: 'lst_summer', label: 'MODIS Summer LST' },
];

function RoiClickHandler({ active, onPickCorner, onBoundsChange }) {
  useMapEvents({
    click(e) {
      if (active) {
        onPickCorner([e.latlng.lat, e.latlng.lng]);
      }
    },
    moveend(e) {
      const b = e.target.getBounds();
      onBoundsChange({
        min_lat: +b.getSouth().toFixed(4),
        min_lon: +b.getWest().toFixed(4),
        max_lat: +b.getNorth().toFixed(4),
        max_lon: +b.getEast().toFixed(4),
      });
    },
  });
  return null;
}

export default function SatelliteLabView({
  lakes = [],
  selectedLakeId,
  setSelectedLakeId,
  selectedLake,
  onOpenLakeDetails,
  onRefreshLakes,
  geeReady = false,
  isDark,
  pal,
  cardStyle,
  sectionTitle,
  eyebrow,
  calculateRisk,
  RISK_COLOR,
}) {
  const toast = useToast();
  const confirm = useConfirm();

  // Card 1: GEE Earth Observation Raster Workbench
  const [activeGeeLayer, setActiveGeeLayer] = useState('s2_ndwi');
  const [geeOpacity, setGeeOpacity] = useState(0.78);
  const [geeTileInfo, setGeeTileInfo] = useState(null);
  const [geeTileLoading, setGeeTileLoading] = useState(false);
  const [mapBounds, setMapBounds] = useState({ min_lat: 35.7, min_lon: 74.1, max_lat: 36.6, max_lon: 75.2 });
  const [showDeltaOverlay, setShowDeltaOverlay] = useState(false);

  // Card 2: GEE Temporal ΔNDWI summary
  const [temporalData, setTemporalData] = useState(null);
  const [temporalLoading, setTemporalLoading] = useState(false);

  // Card 3A: Draw / BBox ROI Scanner
  const [roiDrawMode, setRoiDrawMode] = useState(false);
  const [roiCorners, setRoiCorners] = useState([]);
  const [roiScanning, setRoiScanning] = useState(false);
  const [roiResults, setRoiResults] = useState(null);
  const [registeringCandidateIdx, setRegisteringCandidateIdx] = useState(null);

  // Card 3B: 4-Step Satellite Detection Cascade
  const [detecting, setDetecting] = useState(false);
  const [detectedLakes, setDetectedLakes] = useState([]);
  const [lastGEEResults, setLastGEEResults] = useState([]);
  const [detectionMeta, setDetectionMeta] = useState(null);
  const [savingDetected, setSavingDetected] = useState(false);
  const [satelliteRisk, setSatelliteRisk] = useState('All');

  // Card 4A: Area Expansion Rate & Historical Dual-Sensor
  const [tsData, setTsData] = useState(null);
  const [tsLoading, setTsLoading] = useState(false);
  const [histLakeId, setHistLakeId] = useState('');
  const [histData, setHistData] = useState(null);
  const [histLoading, setHistLoading] = useState(false);

  // Card 4B: Register / Find Lake Form
  const [formData, setFormData] = useState({ name: '', area_ha: '', latitude: '', longitude: '' });
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [foundLakeForMap, setFoundLakeForMap] = useState(null);
  const [regThumbNdwi, setRegThumbNdwi] = useState(null);
  const [regThumbRgb, setRegThumbRgb] = useState(null);
  const [regThumbSar, setRegThumbSar] = useState(null);
  const [regThumbLoading, setRegThumbLoading] = useState(false);

  // Fetch GEE XYZ tile URL whenever activeGeeLayer changes
  useEffect(() => {
    const controller = new AbortController();
    setGeeTileLoading(true);
    fetchGeeTileLayer(
      activeGeeLayer,
      selectedLake?.latitude != null ? { lat: selectedLake.latitude, lon: selectedLake.longitude } : {},
      { signal: controller.signal },
    )
      .then((res) => setGeeTileInfo(res))
      .catch((err) => {
        if (!isAbortError(err)) setGeeTileInfo(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setGeeTileLoading(false);
      });
    return () => controller.abort();
  }, [activeGeeLayer, selectedLake?.latitude, selectedLake?.longitude]);

  // Fetch GEE ΔNDWI temporal change + km²/yr time series whenever selectedLake changes
  useEffect(() => {
    if (!selectedLakeId) return undefined;
    const controller = new AbortController();

    setTsLoading(true);
    fetchLakeTimeSeries(selectedLakeId, { signal: controller.signal })
      .then((data) => setTsData(data))
      .catch((err) => {
        if (!isAbortError(err)) setTsData(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setTsLoading(false);
      });

    if (selectedLake?.latitude != null && selectedLake?.longitude != null) {
      setTemporalLoading(true);
      fetchGeeTemporalChange(
        {
          lakeId: selectedLakeId,
          lat: selectedLake.latitude,
          lon: selectedLake.longitude,
          year_a: 2018,
          year_b: 2025,
        },
        { signal: controller.signal },
      )
        .then((res) => setTemporalData(res))
        .catch((err) => {
          if (!isAbortError(err)) setTemporalData(null);
        })
        .finally(() => {
          if (!controller.signal.aborted) setTemporalLoading(false);
        });
    }

    return () => controller.abort();
  }, [selectedLakeId, selectedLake?.latitude, selectedLake?.longitude]);

  const handlePickRoiCorner = (pt) => {
    setRoiCorners((prev) => (prev.length >= 2 ? [pt] : [...prev, pt]));
  };

  const activeRoiBox =
    roiCorners.length === 2
      ? {
          min_lat: Math.min(roiCorners[0][0], roiCorners[1][0]),
          min_lon: Math.min(roiCorners[0][1], roiCorners[1][1]),
          max_lat: Math.max(roiCorners[0][0], roiCorners[1][0]),
          max_lon: Math.max(roiCorners[0][1], roiCorners[1][1]),
        }
      : null;

  const runRoiScan = async (bbox) => {
    setRoiScanning(true);
    try {
      const res = await analyzeGeeRoi(bbox);
      setRoiResults(res);
      toast.success(`ROI Scan found ${(res?.candidates || []).length} water candidates`, {
        title: 'GEE ROI Scanner',
      });
    } catch (err) {
      toast.error(err?.detail || 'ROI analysis failed', { title: 'GEE ROI Scanner' });
    } finally {
      setRoiScanning(false);
    }
  };

  const registerRoiCandidate = async (cand, idx) => {
    setRegisteringCandidateIdx(idx);
    try {
      const created = await createLake({
        name: cand.name || `GEE ROI Lake ${idx + 1}`,
        area_ha: Number(cand.area_ha || 5),
        latitude: Number(cand.latitude),
        longitude: Number(cand.longitude),
      });
      toast.success(`Registered "${created?.name || cand.name}"`, { title: 'ROI Registration' });
      if (created?.id) setSelectedLakeId?.(created.id);
      onRefreshLakes?.();
    } catch (err) {
      toast.error(err?.detail || 'Could not register ROI lake', { title: 'ROI Registration' });
    } finally {
      setRegisteringCandidateIdx(null);
    }
  };

  const handleDetectLakes = async () => {
    setDetecting(true);
    setDetectionMeta(null);
    try {
      const data = await fetchDetectLakes();
      const list = data?.lakes || [];
      setDetectedLakes(list);
      setLastGEEResults(list);
      setDetectionMeta({
        source_used: data.source_used,
        source_label: data.source_label,
        cascade: data.cascade || [],
        fallback: Boolean(data.fallback),
        message: data.message,
        total_detected: data.total_detected ?? list.length,
      });
      toast.success(`Detected ${list.length} glacial lakes (${data.source_label || 'cascade'})`, {
        title: 'Satellite Detection',
      });
    } catch (err) {
      toast.error(err?.detail || 'Satellite detection failed', { title: 'Satellite Detection' });
    } finally {
      setDetecting(false);
    }
  };

  const handleSaveDetectedLakes = async () => {
    if (!detectedLakes.length) return;
    const ok = await confirm({
      title: 'Save Detected Lakes',
      message: `Save all ${detectedLakes.length} detected lakes to the database inventory?`,
      confirmText: 'Confirm Save',
      cancelText: 'Cancel',
      tone: 'primary',
    });
    if (!ok) return;
    setSavingDetected(true);
    try {
      const payload = detectedLakes.map((l) => ({
        name: l.name,
        area_ha: l.area_ha,
        latitude: l.latitude,
        longitude: l.longitude,
      }));
      const res = await bulkCreateLakes(payload);
      toast.success(res?.message || 'Detected lakes saved', { title: 'Inventory Updated' });
      onRefreshLakes?.();
    } catch (err) {
      toast.error(err?.detail || 'Failed to save lakes', { title: 'Save Failed' });
    } finally {
      setSavingDetected(false);
    }
  };

  const loadAnalyticsHistorical = async (lake) => {
    if (!lake) return;
    setHistLoading(true);
    setHistData(null);
    try {
      if (geeReady && lake.latitude != null && lake.longitude != null) {
        const data = await fetchGeeHistorical(lake.latitude, lake.longitude);
        setHistData(data);
      } else {
        const ts = await fetchLakeTimeSeries(lake.id);
        setHistData({
          trend: ts.trend,
          years: (ts.series || []).map((pt) => ({
            year: pt.year,
            area_ha: pt.area_ha,
            sensor: pt.sensor,
            source: ts.source,
          })),
        });
      }
    } catch (err) {
      toast.error(err?.detail || 'Failed to load historical data', { title: 'Historical Analysis' });
    } finally {
      setHistLoading(false);
    }
  };

  // Register New Lake helpers
  const loadRegisterThumbnails = async (lake) => {
    if (!lake || lake.latitude == null || lake.longitude == null) return;
    setRegThumbLoading(true);
    setRegThumbNdwi(null);
    setRegThumbRgb(null);
    setRegThumbSar(null);
    const invMatch = lakes.find(
      (l) => l.name?.toLowerCase() === lake.name?.toLowerCase() || l.id === lake.id,
    );
    if (!geeReady) {
      if (invMatch?.id) {
        setRegThumbNdwi(getSentinelCompareImageUrl(invMatch.id, { year: 2025, sensor: 's2_ndwi' }));
        setRegThumbRgb(getSentinelCompareImageUrl(invMatch.id, { year: 2025, sensor: 's2_rgb' }));
        setRegThumbSar(getSentinelCompareImageUrl(invMatch.id, { year: 2025, sensor: 's1_sar' }));
      }
      setRegThumbLoading(false);
      return;
    }
    try {
      const [ndwi, rgb, sar] = await Promise.allSettled([
        fetchGeeThumbnail(lake.latitude, lake.longitude, 'ndwi'),
        fetchGeeThumbnail(lake.latitude, lake.longitude, 'rgb'),
        fetchGeeThumbnail(lake.latitude, lake.longitude, 'sar'),
      ]);
      setRegThumbNdwi(ndwi.status === 'fulfilled' ? ndwi.value?.url || null : null);
      setRegThumbRgb(rgb.status === 'fulfilled' ? rgb.value?.url || null : null);
      setRegThumbSar(sar.status === 'fulfilled' ? sar.value?.url || null : null);
    } finally {
      setRegThumbLoading(false);
    }
  };

  const handleNameChange = (e) => {
    const value = e.target.value;
    setFormData((prev) => ({ ...prev, name: value }));
    setFoundLakeForMap(null);
    setRegThumbNdwi(null);
    setRegThumbRgb(null);
    setRegThumbSar(null);
    if (value.trim().length < 2) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    const search = value.toLowerCase();
    const matches = [...FAMOUS_LAKES, ...lastGEEResults, ...lakes]
      .filter((l) => (l.name || '').toLowerCase().includes(search))
      .slice(0, 8);
    setSuggestions(matches);
    setShowSuggestions(matches.length > 0);
  };

  const applySuggestion = (lake) => {
    setFormData({
      name: lake.name,
      area_ha: lake.area_ha ?? '',
      latitude: lake.latitude ?? '',
      longitude: lake.longitude ?? '',
    });
    setFoundLakeForMap(lake);
    setShowSuggestions(false);
    loadRegisterThumbnails(lake);
  };

  const handleFindLake = async () => {
    if (!formData.name.trim()) {
      toast.warning('Please type a lake name first', { title: 'Find Lake' });
      return;
    }
    const search = formData.name.toLowerCase().trim();
    const found =
      FAMOUS_LAKES.find((l) => l.name.toLowerCase().includes(search)) ||
      lastGEEResults.find((l) => (l.name || '').toLowerCase().includes(search)) ||
      lakes.find((l) => (l.name || '').toLowerCase().includes(search));

    if (!found) {
      toast.warning('Lake not found. Try a more exact name (e.g. Attabad, Shisper, Ghamu Bar).', {
        title: 'Find Lake',
      });
      setFoundLakeForMap(null);
      return;
    }

    setFormData({
      name: found.name,
      area_ha: found.area_ha ?? '',
      latitude: found.latitude ?? '',
      longitude: found.longitude ?? '',
    });
    setFoundLakeForMap(found);
    setShowSuggestions(false);
    await loadRegisterThumbnails(found);
  };

  const handleRegisterSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setMessage('');
    try {
      const created = await createLake({
        name: formData.name,
        area_ha: parseFloat(formData.area_ha),
        latitude: formData.latitude ? parseFloat(formData.latitude) : null,
        longitude: formData.longitude ? parseFloat(formData.longitude) : null,
      });
      setMessage('Lake registered successfully');
      toast.success(`Lake "${formData.name}" registered successfully`, { title: 'Lake Registered' });
      setFormData({ name: '', area_ha: '', latitude: '', longitude: '' });
      setFoundLakeForMap(null);
      setRegThumbNdwi(null);
      setRegThumbRgb(null);
      setRegThumbSar(null);
      if (created?.id) setSelectedLakeId?.(created.id);
      onRefreshLakes?.();
    } catch (err) {
      const detail = err?.detail || 'Failed to register lake';
      setMessage(detail);
      toast.error(detail, { title: 'Registration Failed' });
    } finally {
      setSubmitting(false);
    }
  };

  const chartTooltipStyle = {
    backgroundColor: isDark ? '#0c1826' : '#ffffff',
    border: `1px solid ${pal.border}`,
    borderRadius: 10,
    color: pal.hi,
    fontSize: 13,
  };

  const mapDetected = detectedLakes.map((l, i) => ({
    ...l,
    id: 1000 + i,
    risk_level: calculateRisk(l.area_ha),
  }));

  const outlierAlerts = tsData?.outlier_alerts || [];
  const tsSeries = tsData?.series || [];

  const mapCenter =
    selectedLake?.latitude != null && selectedLake?.longitude != null
      ? [Number(selectedLake.latitude), Number(selectedLake.longitude)]
      : [36.2, 74.7];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* Synchronized Lake Target Bar */}
      <div
        style={{
          ...cardStyle,
          padding: '16px 22px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 14,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <div style={eyebrow}>Google Earth Engine &amp; Multi-Sensor Lab</div>
          <h3 style={sectionTitle}>
            Satellite Lab — {selectedLake?.name || 'Karakoram Focus'}
          </h3>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <select
            aria-label="Select glacial lake for Satellite Lab"
            value={String(selectedLakeId || '')}
            onChange={(e) => setSelectedLakeId(Number(e.target.value))}
            style={{
              minWidth: 240,
              maxWidth: '100%',
              padding: '9px 12px',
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
          {selectedLake && (
            <button
              type="button"
              onClick={() => onOpenLakeDetails?.(selectedLake)}
              className="btn-3d"
              style={{
                padding: '9px 14px',
                borderRadius: 10,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                color: pal.accent,
                fontWeight: 700,
                fontSize: 12.5,
                cursor: 'pointer',
              }}
            >
              Open Lake Dossier
            </button>
          )}
        </div>
      </div>

      {/* Card 1: GEE Earth Observation Raster Workbench & ROI Map */}
      <div className="hud-frame" style={{ ...cardStyle, padding: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
          <div>
            <div style={eyebrow}>GEE Raster Tile Workbench</div>
            <h3 style={sectionTitle}>Earth Engine Optical, SAR &amp; Terrain Overlays</h3>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span
              className="mono-label"
              style={{
                padding: '5px 10px',
                borderRadius: 999,
                fontSize: 10,
                fontWeight: 700,
                background: geeTileInfo?.fallback_used ? 'rgba(245,165,36,0.14)' : 'rgba(45,212,142,0.14)',
                color: geeTileInfo?.fallback_used ? '#f5a524' : '#2dd48e',
              }}
            >
              {geeTileLoading ? 'Loading Tiles…' : geeTileInfo?.fallback_used ? 'OGC Tile Fallback' : 'Earth Engine Connected'}
            </span>
          </div>
        </div>

        {/* Layer Selector Pills + Opacity + ROI Draw */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {GEE_LAYERS.map((layer) => {
            const active = activeGeeLayer === layer.id;
            return (
              <button
                key={layer.id}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveGeeLayer(layer.id)}
                className="btn-3d"
                style={{
                  padding: '7px 13px',
                  borderRadius: 9,
                  border: active ? '1px solid #5eead4' : `1px solid ${pal.border}`,
                  background: active ? 'rgba(94,234,212,0.18)' : pal.panelAlt,
                  color: active ? '#5eead4' : pal.mid,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {layer.label}
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
              Layer Opacity: {Math.round(geeOpacity * 100)}%
            </span>
            <input
              type="range"
              aria-label="GEE raster layer opacity"
              min={0.2}
              max={1.0}
              step={0.05}
              value={geeOpacity}
              onChange={(e) => setGeeOpacity(Number(e.target.value))}
              style={{ width: 130, accentColor: '#5eead4', cursor: 'pointer' }}
            />
            {temporalData?.delta_tile_url && (
              <button
                type="button"
                aria-pressed={showDeltaOverlay}
                onClick={() => setShowDeltaOverlay((p) => !p)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 8,
                  border: showDeltaOverlay ? '1px solid #ec4899' : `1px solid ${pal.border}`,
                  background: showDeltaOverlay ? 'rgba(236,72,153,0.16)' : pal.panelAlt,
                  color: showDeltaOverlay ? '#f472b6' : pal.mid,
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                ΔNDWI Expansion Overlay
              </button>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              aria-pressed={roiDrawMode}
              onClick={() => {
                setRoiDrawMode((p) => !p);
                setRoiCorners([]);
              }}
              className="btn-3d"
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                border: roiDrawMode ? '1px solid #f5a524' : `1px solid ${pal.border}`,
                background: roiDrawMode ? 'rgba(245,165,36,0.16)' : pal.panelAlt,
                color: roiDrawMode ? '#f5a524' : pal.hi,
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {roiDrawMode ? `Draw ROI (${roiCorners.length}/2 corners)` : 'Draw ROI Box'}
            </button>
            <button
              type="button"
              disabled={roiScanning}
              onClick={() => runRoiScan(activeRoiBox || mapBounds)}
              className="btn-3d"
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border: 'none',
                background: roiScanning ? '#94a3b8' : 'linear-gradient(135deg,#5eead4,#38bdf8)',
                color: '#06131a',
                fontSize: 12,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              {roiScanning ? 'Scanning ROI…' : activeRoiBox ? 'Scan Drawn ROI' : 'Scan Current Map View'}
            </button>
          </div>
        </div>

        <div style={{ height: 400, borderRadius: 14, overflow: 'hidden', border: `1px solid ${pal.border}` }}>
          <MapContainer
            key={`${selectedLakeId}-${mapCenter[0].toFixed(3)}`}
            center={mapCenter}
            zoom={10}
            style={{ height: '100%', width: '100%' }}
          >
            <RoiClickHandler
              active={roiDrawMode}
              onPickCorner={handlePickRoiCorner}
              onBoundsChange={setMapBounds}
            />
            <TileLayer
              url="https://{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}"
              subdomains={['mt0', 'mt1', 'mt2', 'mt3']}
              attribution="&copy; Google Satellite"
            />
            {geeTileInfo?.tile_url && (
              <TileLayer
                key={`${activeGeeLayer}-${geeTileInfo.tile_url}`}
                url={geeTileInfo.tile_url}
                opacity={geeOpacity}
                attribution={geeTileInfo.attribution || 'Google Earth Engine'}
              />
            )}
            {showDeltaOverlay && temporalData?.delta_tile_url && (
              <TileLayer url={temporalData.delta_tile_url} opacity={0.8} attribution="GEE ΔNDWI" />
            )}
            {selectedLake?.latitude != null && selectedLake?.longitude != null && (
              <Marker position={[Number(selectedLake.latitude), Number(selectedLake.longitude)]}>
                <Popup>
                  <strong>{selectedLake.name}</strong> ({selectedLake.area_ha} ha)
                </Popup>
              </Marker>
            )}
            {activeRoiBox && (
              <Rectangle
                bounds={[
                  [activeRoiBox.min_lat, activeRoiBox.min_lon],
                  [activeRoiBox.max_lat, activeRoiBox.max_lon],
                ]}
                pathOptions={{ color: '#f5a524', weight: 2, dashArray: '5 4', fillOpacity: 0.12 }}
              />
            )}
            {(roiResults?.candidates || []).map((cand, idx) => {
              const polyCoords = cand.polygon_geojson?.coordinates?.[0];
              return (
                <span key={`roi-cand-${idx}`}>
                  {Array.isArray(polyCoords) && polyCoords.length >= 3 && (
                    <Polygon
                      positions={polyCoords.map(([lon, lat]) => [lat, lon])}
                      pathOptions={{ color: '#5eead4', weight: 2, fillOpacity: 0.3 }}
                    />
                  )}
                  {cand.latitude != null && cand.longitude != null && (
                    <Marker position={[cand.latitude, cand.longitude]}>
                      <Popup>
                        <strong>{cand.name}</strong> · {cand.area_ha} ha
                      </Popup>
                    </Marker>
                  )}
                </span>
              );
            })}
          </MapContainer>
        </div>

        {/* ROI Candidates Table */}
        {roiResults && (
          <div style={{ marginTop: 16 }}>
            <div className="mono-label" style={{ fontSize: 10.5, color: pal.accent, marginBottom: 8 }}>
              ROI Water Candidates ({(roiResults.candidates || []).length}) · {roiResults.source}
            </div>
            {(roiResults.candidates || []).length === 0 ? (
              <div style={{ fontSize: 13, color: pal.mid }}>No water polygons found inside selected bounding box.</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: pal.panelAlt }}>
                      {['Name', 'Area (ha)', 'Elev (m)', 'Max Slope', 'Coordinates', 'Action'].map((h) => (
                        <th key={h} className="mono-label" style={{ padding: '10px 12px', fontSize: 10, color: pal.mid, textAlign: 'left' }}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {roiResults.candidates.map((cand, idx) => (
                      <tr key={idx} style={{ borderBottom: `1px solid ${pal.border}` }}>
                        <td style={{ padding: '10px 12px', fontWeight: 700, color: pal.hi }}>{cand.name}</td>
                        <td style={{ padding: '10px 12px', fontFamily: 'var(--font-mono)', color: pal.signal }}>{cand.area_ha}</td>
                        <td style={{ padding: '10px 12px', fontFamily: 'var(--font-mono)', color: pal.mid }}>{cand.elevation_m ?? '—'}</td>
                        <td style={{ padding: '10px 12px', fontFamily: 'var(--font-mono)', color: pal.mid }}>
                          {cand.max_slope_deg != null ? `${cand.max_slope_deg}°` : '—'}
                        </td>
                        <td style={{ padding: '10px 12px', fontFamily: 'var(--font-mono)', fontSize: 12, color: pal.mid }}>
                          {cand.latitude?.toFixed(4)}, {cand.longitude?.toFixed(4)}
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          <button
                            type="button"
                            disabled={registeringCandidateIdx === idx}
                            onClick={() => registerRoiCandidate(cand, idx)}
                            style={{
                              padding: '5px 10px',
                              borderRadius: 7,
                              border: 'none',
                              background: '#2dd48e',
                              color: '#06131a',
                              fontWeight: 800,
                              fontSize: 11.5,
                              cursor: 'pointer',
                            }}
                          >
                            {registeringCandidateIdx === idx ? 'Saving…' : 'Register'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Card 2: Dual-Date Temporal Change & Swipe Comparator */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <LayerSwipeControl lake={selectedLake} isDark={isDark} />

        {temporalData && (
          <div style={{ ...cardStyle, padding: '14px 20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
              <span className="mono-label" style={{ fontSize: 10, color: pal.accent, fontWeight: 700 }}>
                GEE ΔNDWI TEMPORAL CHANGE ({temporalData.year_a} → {temporalData.year_b})
                {temporalLoading ? ' · Updating…' : ''}
              </span>
              <span className="mono-label" style={{ fontSize: 10, color: temporalData.fallback_used ? '#f5a524' : '#2dd48e' }}>
                {temporalData.fallback_used ? 'Baseline Adapter' : 'GEE Compute'}
              </span>
            </div>
            <div className="grid-4">
              <div style={{ padding: 10, borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Area ({temporalData.year_a})</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: pal.hi }}>
                  {temporalData.area_a_ha ?? '—'} ha
                </div>
              </div>
              <div style={{ padding: 10, borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Area ({temporalData.year_b})</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: pal.signal }}>
                  {temporalData.area_b_ha ?? '—'} ha
                </div>
              </div>
              <div style={{ padding: 10, borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Net Change</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: '#f5a524' }}>
                  {temporalData.change_ha >= 0 ? '+' : ''}
                  {temporalData.change_ha ?? 0} ha
                </div>
              </div>
              <div style={{ padding: 10, borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Annual Rate</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: pal.accent }}>
                  {temporalData.change_pct_per_yr ?? 0}% / yr
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Card 3: 4-Step Satellite Detection Cascade */}
      <div style={{ ...cardStyle, padding: 26 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 22, flexWrap: 'wrap', gap: 16 }}>
          <div>
            <div style={eyebrow}>Remote Sensing Cascade</div>
            <h3 style={sectionTitle}>Satellite Lake Detection</h3>
            <p style={{ margin: '8px 0 0', fontSize: 13, color: pal.mid, maxWidth: 540, lineHeight: 1.5 }}>
              Cascade: GEE Sentinel-2 → Planetary Computer S2 → Sentinel-1 SAR → Known Lakes Inventory
            </p>
          </div>
          <button
            type="button"
            onClick={handleDetectLakes}
            disabled={detecting}
            className="btn-3d"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '11px 20px',
              borderRadius: 12,
              border: 'none',
              background: detecting ? '#94a3b8' : 'linear-gradient(135deg,#5eead4,#38bdf8)',
              color: '#06131a',
              fontWeight: 800,
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            <IconSatellite size={18} color="#06131a" />
            {detecting ? 'Detecting...' : 'Run Satellite Detection'}
          </button>
        </div>

        <div className="grid-4" style={{ marginBottom: 20 }}>
          {[
            { step: 1, label: 'GEE Sentinel-2', key: 'gee_sentinel2' },
            { step: 2, label: 'Planetary Computer', key: 'mpc_sentinel2' },
            { step: 3, label: 'Sentinel-1 SAR', key: 'sentinel1_sar' },
            { step: 4, label: 'DB Inventory', key: 'database_inventory' },
          ].map((s) => {
            const attempt = (detectionMeta?.cascade || []).find((a) => a.step === s.step);
            const used = detectionMeta?.source_used === s.key;
            const st = attempt?.status;
            let bg = pal.panelAlt;
            let border = pal.border;
            let accent = pal.mid;
            if (used) {
              bg = 'rgba(45, 212, 142, 0.12)';
              border = '#2dd48e';
              accent = '#2dd48e';
            } else if (st === 'cloudy') {
              bg = 'rgba(251, 191, 36, 0.1)';
              border = '#fbbf24';
              accent = '#fbbf24';
            } else if (st === 'failed') {
              bg = 'rgba(248, 113, 113, 0.08)';
              border = '#f87171';
              accent = '#f87171';
            }
            return (
              <div key={s.step} style={{ padding: '12px 14px', borderRadius: 12, border: `1px solid ${border}`, background: bg }}>
                <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.6, color: accent, fontFamily: 'var(--font-mono)' }}>
                  STEP {s.step}
                  {used ? ' · USED' : st ? ` · ${String(st).toUpperCase()}` : ''}
                </div>
                <div style={{ marginTop: 4, fontSize: 13, fontWeight: 700, color: pal.hi }}>{s.label}</div>
                {attempt?.detail && <div style={{ marginTop: 6, fontSize: 11, color: pal.mid }}>{attempt.detail}</div>}
              </div>
            );
          })}
        </div>

        {detectedLakes.length === 0 ? (
          <div style={{ textAlign: 'center', padding: 36, color: pal.mid }}>
            No detection results yet. Click “Run Satellite Detection”.
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 12, marginBottom: 18, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                onClick={handleSaveDetectedLakes}
                disabled={savingDetected}
                className="btn-3d"
                style={{
                  padding: '11px 20px',
                  borderRadius: 12,
                  border: 'none',
                  background: savingDetected ? '#94a3b8' : '#2dd48e',
                  color: '#06131a',
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                {savingDetected ? 'Saving...' : `Save ${detectedLakes.length} Lakes`}
              </button>
              <span style={{ fontSize: 13, color: pal.mid }}>
                {detectedLakes.length} lakes · {detectionMeta?.source_label || 'cascade'}
              </span>
            </div>

            <MapView
              selectedRisk={satelliteRisk}
              setSelectedRisk={setSatelliteRisk}
              lakes={mapDetected}
              setSelectedLake={onOpenLakeDetails}
              loading={false}
              mapHeight="400px"
              resizeTrigger={`satellite-${detectedLakes.length}`}
            />

            <div style={{ overflowX: 'auto', marginTop: 20 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: pal.panelAlt }}>
                    {['#', 'Name', 'Area (ha)', 'Risk', 'Latitude', 'Longitude', 'Source'].map((h) => (
                      <th key={h} className="mono-label" style={{ padding: '12px 14px', fontSize: 10.5, color: pal.mid, textAlign: 'left' }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {detectedLakes.map((lake, i) => {
                    const risk = calculateRisk(lake.area_ha);
                    const rc = RISK_COLOR[risk];
                    return (
                      <tr key={i} style={{ borderBottom: `1px solid ${pal.border}` }}>
                        <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', color: pal.mid }}>
                          {String(i + 1).padStart(2, '0')}
                        </td>
                        <td style={{ padding: '12px 14px', fontWeight: 700, color: pal.hi }}>{lake.name}</td>
                        <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', color: pal.signal, fontWeight: 700 }}>
                          {lake.area_ha ?? '—'}
                        </td>
                        <td style={{ padding: '12px 14px', color: rc, fontWeight: 700 }}>{risk}</td>
                        <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', fontSize: 12.5, color: pal.mid }}>
                          {lake.latitude?.toFixed(5) ?? '—'}
                        </td>
                        <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', fontSize: 12.5, color: pal.mid }}>
                          {lake.longitude?.toFixed(5) ?? '—'}
                        </td>
                        <td style={{ padding: '12px 14px', fontSize: 12, color: pal.mid }}>
                          {lake.source || detectionMeta?.source_label || '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Card 4: Expansion Rate (km²/yr) & Z-Score Outliers + Historical Loader */}
      <div style={{ ...cardStyle, padding: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
          <div>
            <div style={eyebrow}>Time-Series Rate Analytics &amp; Anomaly Detection</div>
            <h3 style={sectionTitle}>
              Area Expansion Rate (km²/yr) — {tsData?.lake_name || selectedLake?.name || 'Selected Lake'}
              {tsLoading ? ' · Updating…' : ''}
            </h3>
          </div>
          <span
            className="mono-label"
            style={{
              padding: '6px 12px',
              borderRadius: 999,
              background: outlierAlerts.length > 0 ? 'rgba(240,67,58,0.14)' : 'rgba(45,212,142,0.14)',
              border: outlierAlerts.length > 0 ? '1px solid rgba(240,67,58,0.4)' : '1px solid rgba(45,212,142,0.35)',
              color: outlierAlerts.length > 0 ? '#f0433a' : '#2dd48e',
              fontSize: 11,
              fontWeight: 700,
            }}
          >
            {outlierAlerts.length > 0 ? `${outlierAlerts.length} Outlier / Anomaly Surge(s)` : 'Anomaly / Z-score Monitor: Normal'}
          </span>
        </div>

        <div className="grid-4" style={{ marginBottom: 16 }}>
          <div style={{ padding: 12, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>Latest Rate</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 20, fontWeight: 700, color: pal.signal }}>
              {tsData?.latest_rate_km2_yr != null ? `${tsData.latest_rate_km2_yr} km²/yr` : '— km²/yr'}
            </div>
          </div>
          <div style={{ padding: 12, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>Mean Annual Rate</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 20, fontWeight: 700, color: pal.accent }}>
              {tsData?.mean_rate_km2_yr != null ? `${tsData.mean_rate_km2_yr} km²/yr` : '— km²/yr'}
            </div>
          </div>
          <div style={{ padding: 12, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>Multi-Year Trend</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 20, fontWeight: 700, color: pal.hi, textTransform: 'capitalize' }}>
              {tsData?.trend || '—'}
            </div>
          </div>
          <div style={{ padding: 12, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>Z-Score Outliers</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 20, fontWeight: 700, color: outlierAlerts.length ? '#f0433a' : '#2dd48e' }}>
              {outlierAlerts.length} detected
            </div>
          </div>
        </div>

        {tsSeries.length > 0 && (
          <ResponsiveContainer width="100%" height={260} minWidth={0}>
            <ComposedChart data={tsSeries} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={pal.border} />
              <XAxis dataKey="year" tick={{ fill: pal.mid, fontSize: 12 }} />
              <YAxis yAxisId="rate" tick={{ fill: pal.mid, fontSize: 11.5 }} unit=" km²/yr" width={78} />
              <YAxis yAxisId="area" orientation="right" tick={{ fill: pal.mid, fontSize: 11.5 }} unit=" km²" width={68} />
              <Tooltip
                contentStyle={chartTooltipStyle}
                formatter={(value, name) => (name.includes('Rate') ? [`${value} km²/yr`, name] : [`${value} km²`, name])}
              />
              <Legend />
              <ReferenceLine yAxisId="rate" y={0} stroke={pal.mid} strokeDasharray="3 3" />
              <Bar yAxisId="rate" dataKey="expansion_rate_km2_yr" name="Expansion Rate (km²/yr)" radius={[6, 6, 0, 0]} isAnimationActive={false}>
                {tsSeries.map((pt, idx) => (
                  <Cell
                    key={`rate-${idx}`}
                    fill={pt.is_outlier ? '#f0433a' : Number(pt.expansion_rate_km2_yr) >= 0 ? '#38bdf8' : '#2dd48e'}
                  />
                ))}
              </Bar>
              <Line yAxisId="area" type="monotone" dataKey="area_km2" name="Lake Area (km²)" stroke="#5eead4" strokeWidth={2.5} dot={{ r: 3 }} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        )}

        <div style={{ marginTop: 16 }}>
          <div className="mono-label" style={{ fontSize: 10.5, color: pal.mid, marginBottom: 8 }}>
            Outlier &amp; Anomaly Alerts (|Z-score| ≥ 1.65 or |YoY| ≥ 20%)
          </div>
          {outlierAlerts.length > 0 ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
              {outlierAlerts.map((al, idx) => {
                const isCrit = al.severity === 'Critical';
                return (
                  <div
                    key={`${al.year}-${idx}`}
                    style={{
                      padding: '12px 14px',
                      borderRadius: 12,
                      background: isCrit ? 'rgba(240,67,58,0.1)' : 'rgba(245,165,36,0.1)',
                      border: `1px solid ${isCrit ? 'rgba(240,67,58,0.4)' : 'rgba(245,165,36,0.4)'}`,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <span style={{ fontWeight: 800, color: isCrit ? '#f0433a' : '#f5a524', fontSize: 13 }}>
                        {al.severity} Outlier · {al.year}
                      </span>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: pal.hi }}>
                        Z-score: {al.z_score}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, color: pal.mid }}>{al.message}</div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ padding: '10px 14px', borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}`, color: pal.mid, fontSize: 12.5 }}>
              No significant expansion Anomaly / Z-score spike detected for this lake across 2015–2025.
            </div>
          )}
        </div>
      </div>

      {/* Dual-Sensor Lake Area History */}
      <div style={{ ...cardStyle, padding: 22 }}>
        <div style={eyebrow}>Dual-Sensor Series</div>
        <h3 style={{ ...sectionTitle, marginBottom: 12 }}>Lake Area History</h3>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 16 }}>
          <select
            aria-label="Select lake for historical area chart"
            value={histLakeId || String(selectedLakeId || '')}
            onChange={(e) => setHistLakeId(e.target.value)}
            style={{ minWidth: 240, padding: '9px 12px', borderRadius: 10, border: `1px solid ${pal.border}`, background: pal.panelAlt, color: pal.hi }}
          >
            {lakes
              .filter((l) => l.latitude != null && l.longitude != null)
              .map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.area_ha} ha)
                </option>
              ))}
          </select>
          <button
            type="button"
            disabled={histLoading}
            onClick={() => {
              const target = lakes.find((l) => String(l.id) === String(histLakeId || selectedLakeId));
              if (target) loadAnalyticsHistorical(target);
            }}
            className="btn-3d"
            style={{
              padding: '9px 16px',
              borderRadius: 10,
              border: 'none',
              background: 'linear-gradient(135deg,#5eead4,#38bdf8)',
              color: '#06131a',
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            {histLoading ? 'Loading…' : 'Load Historical Data'}
          </button>
        </div>
        {histData?.years?.length > 0 && (
          <ResponsiveContainer width="100%" height={240} minWidth={0}>
            <LineChart data={histData.years}>
              <CartesianGrid strokeDasharray="3 3" stroke={pal.border} />
              <XAxis dataKey="year" tick={{ fill: pal.mid, fontSize: 12 }} />
              <YAxis tick={{ fill: pal.mid, fontSize: 12 }} unit=" ha" />
              <Tooltip contentStyle={chartTooltipStyle} />
              <Line type="monotone" dataKey="area_ha" name="Area (ha)" stroke="#5eead4" strokeWidth={2.5} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>

      {/* Register / Find Lake Form */}
      <div style={{ ...cardStyle, padding: 26 }}>
        <div style={eyebrow}>Field Registration</div>
        <h3 style={{ ...sectionTitle, marginBottom: 6 }}>Register New Lake</h3>
        <p style={{ margin: '0 0 20px', color: pal.mid, fontSize: 13.5, lineHeight: 1.5 }}>
          Type a lake name → click <strong>Find Lake</strong> → coordinates and satellite imagery fill automatically.
        </p>

        <form onSubmit={handleRegisterSubmit} style={{ display: 'grid', gap: 16 }}>
          <div style={{ position: 'relative' }}>
            <label style={{ display: 'block', marginBottom: 6, fontSize: 13, fontWeight: 600, color: pal.mid }}>
              Lake Name
            </label>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <input
                value={formData.name}
                onChange={handleNameChange}
                onFocus={() => formData.name.length >= 2 && setShowSuggestions(true)}
                required
                placeholder="e.g. Attabad Lake, Shisper, Ghamu Bar..."
                className="input-3d"
                style={{
                  flex: 1,
                  minWidth: 200,
                  padding: '12px 14px',
                  borderRadius: 10,
                  border: `1px solid ${pal.border}`,
                  background: pal.panelAlt,
                  color: pal.hi,
                  fontSize: 15,
                }}
              />
              <button
                type="button"
                onClick={handleFindLake}
                className="btn-3d"
                style={{
                  padding: '12px 20px',
                  borderRadius: 10,
                  border: 'none',
                  background: 'linear-gradient(135deg,#5eead4,#38bdf8)',
                  color: '#06131a',
                  fontWeight: 800,
                  fontSize: 14,
                  whiteSpace: 'nowrap',
                  cursor: 'pointer',
                }}
              >
                Find Lake
              </button>
            </div>

            {showSuggestions && suggestions.length > 0 && (
              <div
                style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  right: 0,
                  zIndex: 50,
                  background: pal.panel,
                  border: `1px solid ${pal.border}`,
                  borderRadius: 12,
                  marginTop: 6,
                  boxShadow: '0 12px 32px rgba(0,0,0,0.25)',
                  maxHeight: 260,
                  overflowY: 'auto',
                }}
              >
                {suggestions.map((lake, idx) => (
                  <div
                    key={idx}
                    onClick={() => applySuggestion(lake)}
                    style={{
                      padding: '11px 16px',
                      cursor: 'pointer',
                      borderBottom: `1px solid ${pal.border}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <span style={{ fontWeight: 600, color: pal.hi }}>{lake.name}</span>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: pal.mid }}>{lake.area_ha} ha</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid-3">
            <div>
              <label style={{ display: 'block', marginBottom: 6, fontSize: 13, fontWeight: 600, color: pal.mid }}>
                Area (ha)
              </label>
              <input
                type="number"
                value={formData.area_ha}
                onChange={(e) => setFormData({ ...formData, area_ha: e.target.value })}
                step="0.1"
                required
                placeholder="Auto-filled"
                className="input-3d"
                style={{ width: '100%', padding: 12, borderRadius: 10, border: `1px solid ${pal.border}`, background: pal.panelAlt, color: pal.hi }}
              />
            </div>
            <div>
              <label style={{ display: 'block', marginBottom: 6, fontSize: 13, fontWeight: 600, color: pal.mid }}>
                Latitude
              </label>
              <input
                type="number"
                value={formData.latitude}
                onChange={(e) => setFormData({ ...formData, latitude: e.target.value })}
                step="any"
                placeholder="Auto-filled"
                className="input-3d"
                style={{ width: '100%', padding: 12, borderRadius: 10, border: `1px solid ${pal.border}`, background: pal.panelAlt, color: pal.hi }}
              />
            </div>
            <div>
              <label style={{ display: 'block', marginBottom: 6, fontSize: 13, fontWeight: 600, color: pal.mid }}>
                Longitude
              </label>
              <input
                type="number"
                value={formData.longitude}
                onChange={(e) => setFormData({ ...formData, longitude: e.target.value })}
                step="any"
                placeholder="Auto-filled"
                className="input-3d"
                style={{ width: '100%', padding: 12, borderRadius: 10, border: `1px solid ${pal.border}`, background: pal.panelAlt, color: pal.hi }}
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="btn-3d"
            style={{
              padding: 14,
              borderRadius: 12,
              border: 'none',
              background: submitting ? '#94a3b8' : 'linear-gradient(135deg,#5eead4,#38bdf8)',
              color: '#06131a',
              fontWeight: 800,
              cursor: 'pointer',
              fontSize: 15,
            }}
          >
            {submitting ? 'Registering...' : 'Register Lake'}
          </button>

          {message && (
            <div style={{ color: message.includes('success') ? '#2dd48e' : '#f0433a', fontWeight: 700 }}>
              {message}
            </div>
          )}
        </form>

        {formData.latitude && formData.longitude && (regThumbNdwi || regThumbRgb || regThumbSar || regThumbLoading) && (
          <div className="grid-3" style={{ marginTop: 18 }}>
            {[
              { label: 'NDWI / Water Highlight', src: regThumbNdwi },
              { label: 'True Color (RGB)', src: regThumbRgb },
              { label: 'SAR VV (all-weather)', src: regThumbSar },
            ].map((t) => (
              <div key={t.label} style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
                <h4 style={{ margin: '0 0 10px', fontSize: 14, color: pal.hi }}>{t.label}</h4>
                {regThumbLoading ? (
                  <div style={{ height: 180, display: 'flex', alignItems: 'center', justifyContent: 'center', color: pal.mid }}>Loading…</div>
                ) : t.src ? (
                  <img src={t.src} alt={t.label} style={{ width: '100%', borderRadius: 10, border: `1px solid ${pal.border}` }} />
                ) : (
                  <div style={{ height: 180, display: 'flex', alignItems: 'center', justifyContent: 'center', color: pal.lo }}>Not available</div>
                )}
              </div>
            ))}
          </div>
        )}

        {foundLakeForMap && (
          <div style={{ marginTop: 18 }}>
            <div style={eyebrow}>Location Preview</div>
            <h4 style={{ ...sectionTitle, fontSize: 15.5, marginBottom: 10 }}>{foundLakeForMap.name}</h4>
            <MapView
              selectedRisk="All"
              setSelectedRisk={() => {}}
              lakes={[
                {
                  id: 9999,
                  name: foundLakeForMap.name,
                  area_ha: foundLakeForMap.area_ha,
                  latitude: foundLakeForMap.latitude,
                  longitude: foundLakeForMap.longitude,
                  risk_level: calculateRisk(foundLakeForMap.area_ha),
                },
              ]}
              setSelectedLake={() => {}}
              loading={false}
              mapHeight="360px"
              resizeTrigger={`register-${foundLakeForMap.name}`}
            />
          </div>
        )}
      </div>
    </div>
  );
}
