import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import MapView from '../components/MapView';
import LayerSwipeControl from '../components/LayerSwipeControl';
import { useConfirm, useToast } from '../components/ToastProvider';
import { IconSatellite } from '../components/Icons';
import { cardItem, staggerContainer } from '../motion';
import {
  bulkCreateLakes,
  createLake,
  deleteLake,
  fetchDetectLakes,
  fetchGeeExposure,
  fetchGeeHistorical,
  fetchGeeThumbnail,
  fetchLakeComparison,
  fetchLakeTimeSeries,
  getSentinelCompareImageUrl,
  isAbortError,
  matchLakeNames,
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

const SUB_VIEWS = [
  { id: 'overview', label: 'Command Overview' },
  { id: 'inventory', label: 'Lakes Inventory' },
  { id: 'satellite', label: 'Satellite Detection' },
  { id: 'register', label: 'Register New Lake' },
  { id: 'analytics', label: 'Analytics & Exposure' },
];

const RADAR_COLORS = ['#5eead4', '#38bdf8', '#f472b6', '#f5a524', '#a78bfa'];

export default function MonitoringView({
  lakes = [],
  loading,
  selectedRisk,
  setSelectedRisk,
  selectedLakeId,
  setSelectedLakeId,
  selectedLake,
  dashboardWeather,
  onOpenLakeDetails,
  onOpenRenameModal,
  onRefreshLakes,
  pendingCorridorTarget,
  onClearPendingCorridor,
  geeReady = false,
  isDark,
  pal,
  cardStyle,
  sectionTitle,
  eyebrow,
  calculateRisk,
  RISK_COLOR,
  isUnknownName,
  fmtWeather,
}) {
  const toast = useToast();
  const confirm = useConfirm();

  const [subView, setSubView] = useState('overview');

  // Time-series & expansion rate (km²/yr)
  const [tsData, setTsData] = useState(null);
  const [tsLoading, setTsLoading] = useState(false);

  // Lakes Inventory
  const [searchQuery, setSearchQuery] = useState('');
  const [showUnknownOnly, setShowUnknownOnly] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareIds, setCompareIds] = useState([]);
  const [compareData, setCompareData] = useState(null);
  const [compareLoading, setCompareLoading] = useState(false);

  // Satellite Detection
  const [detecting, setDetecting] = useState(false);
  const [detectedLakes, setDetectedLakes] = useState([]);
  const [lastGEEResults, setLastGEEResults] = useState([]);
  const [detectionMeta, setDetectionMeta] = useState(null);
  const [savingDetected, setSavingDetected] = useState(false);
  const [satelliteRisk, setSatelliteRisk] = useState('All');

  // Register New Lake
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

  // Analytics & Exposure
  const [populationRisk, setPopulationRisk] = useState('All');
  const [exposureData, setExposureData] = useState({});
  const [exposureLoading, setExposureLoading] = useState(false);
  const [exposureLimit, setExposureLimit] = useState(10);
  const [exposureProgress, setExposureProgress] = useState(null);
  const [exposureMeta, setExposureMeta] = useState(null);
  const [histLakeId, setHistLakeId] = useState('');
  const [histData, setHistData] = useState(null);
  const [histLoading, setHistLoading] = useState(false);

  // Auto-switch back to Command Overview when a corridor trace is triggered from Dossier modal
  useEffect(() => {
    if (pendingCorridorTarget?.id) {
      setSubView('overview');
    }
  }, [pendingCorridorTarget]);

  // Fetch km²/yr expansion time-series whenever selectedLakeId changes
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
    return () => controller.abort();
  }, [selectedLakeId]);

  // Prune deleted/missing lake IDs and default compare IDs to first 3 lakes
  useEffect(() => {
    const validIds = new Set(lakes.map((l) => l.id));
    setCompareIds((prev) => {
      const kept = prev.filter((id) => validIds.has(id));
      if (kept.length >= 2) {
        return kept.length === prev.length ? prev : kept;
      }
      if (lakes.length >= 2) {
        return lakes.slice(0, Math.min(3, lakes.length)).map((l) => l.id);
      }
      return lakes.map((l) => l.id);
    });
  }, [lakes]);

  useEffect(() => {
    if (!compareOpen || compareIds.length === 0) return undefined;
    const controller = new AbortController();
    setCompareLoading(true);
    fetchLakeComparison(compareIds, { signal: controller.signal })
      .then((data) => setCompareData(data))
      .catch((err) => {
        if (!isAbortError(err)) {
          toast.error('Failed to load multi-lake radar comparison', { title: 'Comparison' });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setCompareLoading(false);
      });
    return () => controller.abort();
  }, [compareOpen, compareIds, toast]);

  const highRisk = lakes.filter((l) => calculateRisk(l.area_ha, l.risk_level) === 'High').length;
  const mediumRisk = lakes.filter((l) => calculateRisk(l.area_ha, l.risk_level) === 'Medium').length;
  const lowRisk = lakes.filter((l) => calculateRisk(l.area_ha, l.risk_level) === 'Low').length;
  const totalLakes = lakes.length;
  const unknownCount = lakes.filter((l) => isUnknownName(l.name)).length;

  const filteredLakes = useMemo(
    () =>
      lakes
        .filter((l) => selectedRisk === 'All' || calculateRisk(l.area_ha, l.risk_level) === selectedRisk)
        .filter((l) => !searchQuery || (l.name || '').toLowerCase().includes(searchQuery.toLowerCase()))
        .filter((l) => !showUnknownOnly || isUnknownName(l.name)),
    [lakes, selectedRisk, searchQuery, showUnknownOnly, calculateRisk, isUnknownName],
  );

  const chartTooltipStyle = {
    backgroundColor: isDark ? '#0c1826' : '#ffffff',
    border: `1px solid ${pal.border}`,
    borderRadius: 10,
    color: pal.hi,
    fontSize: 13,
  };

  // Radar comparison chart rows (6 axes)
  const radarRows = useMemo(() => {
    const compared = compareData?.lakes || [];
    if (compared.length === 0) return [];
    const axes = [
      { key: 'area', label: 'Area' },
      { key: 'volume', label: 'Volume' },
      { key: 'discharge', label: 'Peak Q' },
      { key: 'glacier_proximity', label: 'Glacier Prox.' },
      { key: 'exposure', label: 'Exposure' },
      { key: 'trigger', label: 'Trigger' },
    ];
    return axes.map((ax) => {
      const row = { axis: ax.label };
      compared.forEach((lk) => {
        row[`lake_${lk.id}`] = Number(lk.normalized_radar?.[ax.key] ?? 0);
      });
      return row;
    });
  }, [compareData]);

  // Inventory actions
  const handleMatchNames = async () => {
    const ok = await confirm({
      title: 'Auto-Match Lake Names',
      message: 'Auto-rename lakes close to known famous glacial lakes?',
      confirmText: 'Confirm',
      cancelText: 'Cancel',
      tone: 'primary',
    });
    if (!ok) return;
    try {
      const res = await matchLakeNames();
      toast.success(res?.message || 'Lake names matched', { title: 'Auto-Match Names' });
      onRefreshLakes?.();
    } catch (err) {
      toast.error(err?.detail || 'Name matching failed', { title: 'Auto-Match Names' });
    }
  };

  const handleDelete = async (id, name) => {
    const ok = await confirm({
      title: 'Delete Lake',
      message: `Delete "${name}" from the monitored inventory?`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await deleteLake(id);
      toast.success(`Deleted "${name}"`, { title: 'Lake Removed' });
      onRefreshLakes?.();
    } catch (err) {
      toast.error(err?.detail || 'Delete failed', { title: 'Delete Lake' });
    }
  };

  const exportToCSV = () => {
    if (!filteredLakes.length) {
      toast.warning('No lakes match current filter', { title: 'CSV Export' });
      return;
    }
    const headers = ['ID', 'Name', 'Area', 'Risk', 'Lat', 'Lon'];
    const rows = filteredLakes.map((l) => [
      l.id,
      `"${String(l.name || '').replace(/"/g, '""')}"`,
      l.area_ha,
      calculateRisk(l.area_ha, l.risk_level),
      l.latitude ?? '',
      l.longitude ?? '',
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'GLOF_Lakes.csv';
    document.body.appendChild(a);
    a.click();
    window.setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 2500);
    toast.success('Exported inventory CSV', { title: 'CSV Export' });
  };

  const exportToPDF = () => {
    if (!filteredLakes.length) {
      toast.warning('No lakes match current filter', { title: 'PDF Export' });
      return;
    }
    const doc = new jsPDF();
    doc.text('GLOF Portal Report', 14, 20);
    autoTable(doc, {
      startY: 28,
      head: [['#', 'Name', 'Area', 'Risk', 'Lat', 'Lon']],
      body: filteredLakes.map((l, i) => [
        i + 1,
        l.name,
        l.area_ha,
        calculateRisk(l.area_ha, l.risk_level),
        l.latitude ?? '—',
        l.longitude ?? '—',
      ]),
      headStyles: { fillColor: [2, 132, 199] },
    });
    doc.save('GLOF_Lakes.pdf');
    toast.success('Exported inventory PDF', { title: 'PDF Export' });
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
      setRegThumbNdwi(null);
      setRegThumbRgb(null);
      setRegThumbSar(null);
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

  // Satellite Detection handlers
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

  // Exposure scan (Analytics & Exposure sub-view)
  const fetchExposureForLakes = async (lakesList, limitOverride) => {
    const limit = Number(limitOverride ?? exposureLimit) || 10;
    setExposureLoading(true);
    setExposureProgress({ done: 0, total: 0, current: null });
    setExposureMeta(null);
    const riskRank = { High: 0, Medium: 1, Low: 2 };
    const eligible = lakesList
      .filter((l) => {
        const r = calculateRisk(l.area_ha, l.risk_level);
        return (r === 'High' || r === 'Medium') && l.latitude != null && l.longitude != null;
      })
      .sort((a, b) => {
        const ra = riskRank[calculateRisk(a.area_ha, a.risk_level)] ?? 9;
        const rb = riskRank[calculateRisk(b.area_ha, b.risk_level)] ?? 9;
        if (ra !== rb) return ra - rb;
        return (Number(b.area_ha) || 0) - (Number(a.area_ha) || 0);
      });
    const targets = eligible.slice(0, Math.max(1, Math.min(limit, 15)));
    const highCount = targets.filter((l) => calculateRisk(l.area_ha, l.risk_level) === 'High').length;
    setExposureProgress({ done: 0, total: targets.length, current: null });

    const results = {};
    for (let i = 0; i < targets.length; i += 1) {
      const lake = targets[i];
      setExposureProgress({ done: i, total: targets.length, current: lake.name });
      try {
        const risk = calculateRisk(lake.area_ha, lake.risk_level);
        const data = await fetchGeeExposure(lake.latitude, lake.longitude, risk);
        results[lake.id] = { ...data, lake_name: lake.name, risk_level: risk };
      } catch {
        results[lake.id] = {
          danger_population: 0,
          warning_population: 0,
          error: true,
          lake_name: lake.name,
          risk_level: calculateRisk(lake.area_ha, lake.risk_level),
        };
      }
      setExposureData({ ...results });
    }
    setExposureMeta({
      limit,
      analysed: targets.length,
      eligible: eligible.length,
      high: highCount,
      medium: targets.length - highCount,
      names: targets.map((l) => l.name),
    });
    setExposureLoading(false);
    setExposureProgress(null);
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

  // Analytics derived data
  const riskPieData = [
    { name: 'High Risk', value: highRisk, color: '#f0433a' },
    { name: 'Medium Risk', value: mediumRisk, color: '#f5a524' },
    { name: 'Low Risk', value: lowRisk, color: '#2dd48e' },
  ].filter((d) => d.value > 0);

  const riskBarData = [
    { name: 'High', count: highRisk, fill: '#f0433a' },
    { name: 'Medium', count: mediumRisk, fill: '#f5a524' },
    { name: 'Low', count: lowRisk, fill: '#2dd48e' },
  ];

  const topLakesData = [...lakes]
    .sort((a, b) => (b.area_ha || 0) - (a.area_ha || 0))
    .slice(0, 5)
    .map((l) => ({
      name: l.name.length > 14 ? `${l.name.slice(0, 12)}…` : l.name,
      area: Number(l.area_ha || 0),
      fill: RISK_COLOR[calculateRisk(l.area_ha, l.risk_level)],
    }));

  const topExposureData = lakes
    .filter((l) => exposureData[l.id])
    .sort((a, b) => (exposureData[b.id]?.danger_population || 0) - (exposureData[a.id]?.danger_population || 0))
    .slice(0, 5)
    .map((l) => ({
      name: l.name.length > 14 ? `${l.name.slice(0, 12)}…` : l.name,
      danger: exposureData[l.id]?.danger_population || 0,
      warning: exposureData[l.id]?.warning_population || 0,
    }));

  const totalDangerPop = Object.values(exposureData).reduce((s, e) => s + (e.danger_population || 0), 0);
  const totalWarningPop = Object.values(exposureData).reduce((s, e) => s + (e.warning_population || 0), 0);

  const mapDetected = detectedLakes.map((l, i) => ({
    ...l,
    id: 1000 + i,
    risk_level: calculateRisk(l.area_ha),
  }));

  const outlierAlerts = tsData?.outlier_alerts || [];
  const tsSeries = tsData?.series || [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Sub-view Navigation Strip */}
      <div
        role="tablist"
        aria-label="Real-Time Monitoring sub-views"
        style={{
          display: 'flex',
          gap: 8,
          flexWrap: 'wrap',
          padding: '8px 10px',
          borderRadius: 14,
          background: pal.panel,
          border: `1px solid ${pal.border}`,
        }}
      >
        {SUB_VIEWS.map((sv) => {
          const active = subView === sv.id;
          return (
            <button
              key={sv.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubView(sv.id)}
              className="btn-3d"
              style={{
                padding: '9px 15px',
                borderRadius: 10,
                border: active ? 'none' : `1px solid ${pal.border}`,
                background: active ? 'linear-gradient(135deg,#5eead4,#38bdf8)' : pal.panelAlt,
                color: active ? '#06131a' : pal.mid,
                fontWeight: active ? 800 : 600,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              {sv.label}
            </button>
          );
        })}
      </div>

      {/* SUB-VIEW 1: COMMAND OVERVIEW (Map + Swipe + Expansion Rate + Outliers) */}
      {subView === 'overview' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
          {/* Atmospheric Telemetry Strip */}
          <motion.div
            className="hud-frame"
            variants={cardItem}
            initial="hidden"
            animate="show"
            style={{ ...cardStyle, padding: '18px 22px' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
              <div>
                <div style={eyebrow}>Atmospheric Telemetry</div>
                <h3 style={sectionTitle}>Gilgit-Baltistan Basin</h3>
              </div>
              <span className="mono-label" style={{ fontSize: 10.5, color: pal.lo }}>
                Live · {dashboardWeather?.source || 'Weather'}
              </span>
            </div>
            <div style={{ minHeight: 116 }}>
              {dashboardWeather ? (
                <div className="grid-4">
                  {[
                    { label: 'Temperature', value: fmtWeather(dashboardWeather.temperature_2m, '°C'), color: pal.signal },
                    { label: 'Precipitation', value: fmtWeather(dashboardWeather.precipitation, ' mm'), color: pal.accent },
                    { label: 'Humidity', value: fmtWeather(dashboardWeather.relative_humidity_2m, '%'), color: pal.signal },
                    { label: 'Wind Speed', value: fmtWeather(dashboardWeather.wind_speed_10m, ' km/h'), color: pal.mid },
                  ].map((item, i) => (
                    <div
                      key={i}
                      style={{ textAlign: 'center', padding: '14px 10px', borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}
                    >
                      <div className="mono-label" style={{ fontSize: 10, color: pal.mid, marginBottom: 6 }}>{item.label}</div>
                      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 22, fontWeight: 700, color: item.color }}>{item.value}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ color: pal.mid, padding: 8 }}>Loading weather telemetry…</div>
              )}
            </div>
          </motion.div>

          {/* 4 Risk KPI Cards */}
          <motion.div variants={staggerContainer} initial="hidden" animate="show" className="grid-4">
            {[
              { label: 'Total Lakes', value: totalLakes, color: pal.signal, risk: 'All' },
              { label: 'High Risk', value: highRisk, color: '#f0433a', risk: 'High' },
              { label: 'Medium Risk', value: mediumRisk, color: '#f5a524', risk: 'Medium' },
              { label: 'Low Risk', value: lowRisk, color: '#2dd48e', risk: 'Low' },
            ].map((c) => (
              <motion.button
                key={c.risk}
                type="button"
                variants={cardItem}
                onClick={() => setSelectedRisk(c.risk)}
                className="btn-3d hud-frame"
                style={{
                  ...cardStyle,
                  textAlign: 'left',
                  padding: '18px 20px',
                  cursor: 'pointer',
                  border: selectedRisk === c.risk ? `1.5px solid ${c.color}` : cardStyle.border,
                }}
              >
                <div className="mono-label" style={{ fontSize: 10.5, color: pal.mid, marginBottom: 8 }}>{c.label}</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 30, fontWeight: 700, color: c.color }}>{c.value}</div>
              </motion.button>
            ))}
          </motion.div>

          {/* Interactive Risk Map */}
          <div style={{ ...cardStyle, padding: 22 }}>
            <div style={eyebrow}>Geospatial Feed</div>
            <h3 style={{ ...sectionTitle, marginBottom: 14 }}>Interactive Risk Map</h3>
            <MapView
              selectedRisk={selectedRisk}
              setSelectedRisk={setSelectedRisk}
              lakes={lakes}
              setSelectedLake={onOpenLakeDetails}
              onLakeFocus={(lake) => lake?.id && setSelectedLakeId(lake.id)}
              loading={loading}
              resizeTrigger={`monitoring-${subView}`}
              externalCorridorTarget={pendingCorridorTarget}
              onExternalCorridorConsumed={onClearPendingCorridor}
            />
          </div>

          {/* Synchronized Lake Selector for Swipe + Time-Series */}
          <div
            style={{
              ...cardStyle,
              padding: '16px 20px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 14,
              flexWrap: 'wrap',
            }}
          >
            <div>
              <div style={eyebrow}>Synchronized Lake Target</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: pal.hi }}>
                Sentinel Swipe &amp; Annual Expansion Rate Analytics
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <select
                aria-label="Select glacial lake for Sentinel monitoring"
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

          {/* Interactive Layer Swipe Comparator */}
          <LayerSwipeControl lake={selectedLake} isDark={isDark} />

          {/* Area Expansion Rate (km²/yr) & Outlier Detection */}
          <div style={{ ...cardStyle, padding: 22 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
              <div>
                <div style={eyebrow}>Time-Series Rate Analytics &amp; Anomaly Detection</div>
                <h3 style={sectionTitle}>
                  Area Expansion Rate (km²/yr) — {tsData?.lake_name || selectedLake?.name || 'Selected Lake'}
                  {tsLoading ? ' · Updating…' : ''}
                </h3>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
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
                  {outlierAlerts.length > 0
                    ? `${outlierAlerts.length} Outlier / Anomaly Surge(s)`
                    : 'Anomaly / Z-score Monitor: Normal'}
                </span>
              </div>
            </div>

            {/* KPI Summary Row */}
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
                    formatter={(value, name) => {
                      if (name.includes('Rate')) return [`${value} km²/yr`, name];
                      return [`${value} km²`, name];
                    }}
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
                  <Line
                    yAxisId="area"
                    type="monotone"
                    dataKey="area_km2"
                    name="Lake Area (km²)"
                    stroke="#5eead4"
                    strokeWidth={2.5}
                    dot={{ r: 3 }}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            )}

            {/* Outlier Alerts List */}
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
                <div
                  style={{
                    padding: '10px 14px',
                    borderRadius: 10,
                    background: pal.panelAlt,
                    border: `1px solid ${pal.border}`,
                    color: pal.mid,
                    fontSize: 12.5,
                  }}
                >
                  No significant expansion Anomaly / Z-score spike detected for this lake across 2015–2025.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUB-VIEW 2: LAKES INVENTORY */}
      {subView === 'inventory' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div style={{ ...cardStyle, padding: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18, flexWrap: 'wrap', gap: 12 }}>
              <div>
                <div style={eyebrow}>Registry</div>
                <h3 style={sectionTitle}>{showUnknownOnly ? `Unknown Lakes (${unknownCount})` : 'Lakes Inventory'}</h3>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search lakes inventory by name..."
                  aria-label="Search lakes inventory"
                  className="input-3d"
                  style={{
                    minWidth: 220,
                    padding: '8px 12px',
                    borderRadius: 10,
                    border: `1px solid ${pal.border}`,
                    background: pal.panelAlt,
                    color: pal.hi,
                    fontSize: 13,
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowUnknownOnly(!showUnknownOnly)}
                  className="btn-3d"
                  style={{
                    padding: '8px 14px',
                    borderRadius: 10,
                    border: showUnknownOnly ? '1px solid #f5a524' : `1px solid ${pal.border}`,
                    background: showUnknownOnly ? (isDark ? 'rgba(245,165,36,0.18)' : '#fff7ed') : pal.panelAlt,
                    color: '#f5a524',
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  {showUnknownOnly ? 'Show All Lakes' : `Unknown Lakes (${unknownCount})`}
                </button>
                <button
                  type="button"
                  onClick={handleMatchNames}
                  className="btn-3d"
                  style={{
                    padding: '8px 14px',
                    borderRadius: 10,
                    border: '1px solid #99f6e4',
                    background: isDark ? 'rgba(45,212,142,0.1)' : '#f0fdf4',
                    color: '#16a34a',
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  Auto-Match Names
                </button>
                <button
                  type="button"
                  onClick={() => setCompareOpen((prev) => !prev)}
                  className="btn-3d"
                  aria-pressed={compareOpen}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 10,
                    border: compareOpen ? '1px solid #5eead4' : `1px solid ${pal.border}`,
                    background: compareOpen ? 'rgba(94,234,212,0.16)' : pal.panelAlt,
                    color: pal.accent,
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  {compareOpen ? 'Hide Compare' : 'Compare'}
                </button>
                <button
                  type="button"
                  onClick={exportToCSV}
                  className="btn-3d"
                  style={{
                    padding: '8px 14px',
                    borderRadius: 10,
                    border: `1px solid ${pal.border}`,
                    background: isDark ? 'rgba(56,189,248,0.1)' : '#f0f9ff',
                    color: pal.signal,
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  CSV
                </button>
                <button
                  type="button"
                  onClick={exportToPDF}
                  className="btn-3d"
                  style={{
                    padding: '8px 14px',
                    borderRadius: 10,
                    border: '1px solid rgba(240,67,58,0.3)',
                    background: isDark ? 'rgba(240,67,58,0.1)' : '#fef2f2',
                    color: '#f0433a',
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  PDF
                </button>
              </div>
            </div>

            {/* 6-Axis Multi-Lake Radar Comparison Panel */}
            {compareOpen && (
              <div
                style={{
                  marginBottom: 22,
                  padding: 18,
                  borderRadius: 14,
                  background: pal.panelAlt,
                  border: `1px solid ${pal.border}`,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
                  <div>
                    <div style={eyebrow}>6-Axis Multi-Lake Hazard Radar</div>
                    <h4 style={{ margin: 0, fontSize: 15.5, fontWeight: 700, color: pal.hi }}>
                      Comparative Risk Profile {compareLoading ? '· Loading…' : ''}
                    </h4>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {lakes.slice(0, 6).map((l) => {
                      const checked = compareIds.includes(l.id);
                      return (
                        <button
                          key={l.id}
                          type="button"
                          onClick={() => {
                            setCompareIds((prev) =>
                              prev.includes(l.id)
                                ? prev.length > 1 ? prev.filter((id) => id !== l.id) : prev
                                : [...prev.slice(-4), l.id],
                            );
                          }}
                          style={{
                            padding: '4px 10px',
                            borderRadius: 999,
                            border: checked ? '1px solid #5eead4' : `1px solid ${pal.border}`,
                            background: checked ? 'rgba(94,234,212,0.16)' : pal.panel,
                            color: checked ? '#5eead4' : pal.mid,
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {l.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {radarRows.length > 0 && (
                  <ResponsiveContainer width="100%" height={300} minWidth={0}>
                    <RadarChart data={radarRows}>
                      <PolarGrid stroke={pal.border} />
                      <PolarAngleAxis dataKey="axis" tick={{ fill: pal.hi, fontSize: 12 }} />
                      <PolarRadiusAxis domain={[0, 100]} tick={{ fill: pal.mid, fontSize: 10 }} />
                      {(compareData?.lakes || []).map((lk, i) => (
                        <Radar
                          key={lk.id}
                          name={lk.name}
                          dataKey={`lake_${lk.id}`}
                          stroke={RADAR_COLORS[i % RADAR_COLORS.length]}
                          fill={RADAR_COLORS[i % RADAR_COLORS.length]}
                          fillOpacity={0.22}
                          isAnimationActive={false}
                        />
                      ))}
                      <Legend />
                      <Tooltip contentStyle={chartTooltipStyle} />
                    </RadarChart>
                  </ResponsiveContainer>
                )}
              </div>
            )}

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: pal.panelAlt }}>
                    {['#', 'Name', 'Area', 'Risk', 'Lat', 'Lon', 'Actions'].map((h) => (
                      <th key={h} className="mono-label" style={{ padding: '12px 14px', fontSize: 10.5, color: pal.mid, textAlign: 'left' }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredLakes.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ padding: 40, textAlign: 'center', color: pal.mid }}>
                        {showUnknownOnly ? 'No unknown lakes found' : 'No lakes match the current filter'}
                      </td>
                    </tr>
                  ) : (
                    filteredLakes.map((lake, i) => {
                      const risk = calculateRisk(lake.area_ha, lake.risk_level);
                      const rc = RISK_COLOR[risk];
                      const unknown = isUnknownName(lake.name);
                      return (
                        <tr
                          key={lake.id}
                          style={{
                            borderBottom: `1px solid ${pal.border}`,
                            background: String(selectedLakeId) === String(lake.id)
                              ? (isDark ? 'rgba(94,234,212,0.06)' : 'rgba(13,148,136,0.05)')
                              : 'transparent',
                          }}
                        >
                          <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', color: pal.mid }}>
                            {String(i + 1).padStart(2, '0')}
                          </td>
                          <td style={{ padding: '12px 14px', fontWeight: 700, color: unknown ? '#f5a524' : pal.hi }}>
                            {lake.name}
                          </td>
                          <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', color: pal.mid }}>
                            {lake.area_ha} ha
                          </td>
                          <td style={{ padding: '12px 14px' }}>
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                padding: '3px 10px',
                                borderRadius: 20,
                                fontSize: 11.5,
                                fontWeight: 700,
                                background: `${rc}18`,
                                color: rc,
                              }}
                            >
                              <span style={{ width: 6, height: 6, borderRadius: '50%', background: rc }} />
                              {risk}
                            </span>
                          </td>
                          <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', fontSize: 12.5, color: pal.mid }}>
                            {lake.latitude ?? '—'}
                          </td>
                          <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', fontSize: 12.5, color: pal.mid }}>
                            {lake.longitude ?? '—'}
                          </td>
                          <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedLakeId?.(lake.id);
                                onOpenLakeDetails?.(lake);
                              }}
                              style={{
                                marginRight: 6,
                                padding: '5px 10px',
                                borderRadius: 8,
                                border: `1px solid ${pal.border}`,
                                background: isDark ? 'rgba(56,189,248,0.1)' : '#f0f9ff',
                                color: pal.signal,
                                cursor: 'pointer',
                                fontSize: 12,
                                fontWeight: 600,
                              }}
                            >
                              Details
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenRenameModal?.(lake)}
                              style={{
                                marginRight: 6,
                                padding: '5px 10px',
                                borderRadius: 8,
                                border: `1px solid ${pal.border}`,
                                background: pal.panelAlt,
                                color: pal.mid,
                                cursor: 'pointer',
                                fontSize: 12,
                              }}
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(lake.id, lake.name)}
                              style={{
                                padding: '5px 10px',
                                borderRadius: 8,
                                border: '1px solid rgba(240,67,58,0.3)',
                                background: isDark ? 'rgba(240,67,58,0.1)' : '#fef2f2',
                                color: '#f0433a',
                                cursor: 'pointer',
                                fontSize: 12,
                              }}
                            >
                              Delete
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-VIEW 3: SATELLITE DETECTION */}
      {subView === 'satellite' && (
        <div style={{ ...cardStyle, padding: 26 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 22, flexWrap: 'wrap', gap: 16 }}>
            <div>
              <div style={eyebrow}>Remote Sensing</div>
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
                    STEP {s.step}{used ? ' · USED' : st ? ` · ${String(st).toUpperCase()}` : ''}
                  </div>
                  <div style={{ marginTop: 4, fontSize: 13, fontWeight: 700, color: pal.hi }}>{s.label}</div>
                  {attempt?.detail && <div style={{ marginTop: 6, fontSize: 11, color: pal.mid }}>{attempt.detail}</div>}
                </div>
              );
            })}
          </div>

          {detectedLakes.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 50, color: pal.mid }}>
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
                mapHeight="420px"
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
                          <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', color: pal.mid }}>{String(i + 1).padStart(2, '0')}</td>
                          <td style={{ padding: '12px 14px', fontWeight: 700, color: pal.hi }}>{lake.name}</td>
                          <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', color: pal.signal, fontWeight: 700 }}>{lake.area_ha ?? '—'}</td>
                          <td style={{ padding: '12px 14px', color: rc, fontWeight: 700 }}>{risk}</td>
                          <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', fontSize: 12.5, color: pal.mid }}>{lake.latitude?.toFixed(5) ?? '—'}</td>
                          <td style={{ padding: '12px 14px', fontFamily: 'var(--font-mono)', fontSize: 12.5, color: pal.mid }}>{lake.longitude?.toFixed(5) ?? '—'}</td>
                          <td style={{ padding: '12px 14px', fontSize: 12, color: pal.mid }}>{lake.source || detectionMeta?.source_label || '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* SUB-VIEW 4: REGISTER NEW LAKE */}
      {subView === 'register' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 22, maxWidth: 1100, margin: '0 auto', width: '100%' }}>
          <div style={{ ...cardStyle, padding: 28 }}>
            <div style={eyebrow}>Field Registration</div>
            <h3 style={{ ...sectionTitle, marginBottom: 6 }}>Register New Lake</h3>
            <p style={{ margin: '0 0 22px', color: pal.mid, fontSize: 13.5, lineHeight: 1.5 }}>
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
                  <label style={{ display: 'block', marginBottom: 6, fontSize: 13, fontWeight: 600, color: pal.mid }}>Area (ha)</label>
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
                  <label style={{ display: 'block', marginBottom: 6, fontSize: 13, fontWeight: 600, color: pal.mid }}>Latitude</label>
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
                  <label style={{ display: 'block', marginBottom: 6, fontSize: 13, fontWeight: 600, color: pal.mid }}>Longitude</label>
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
          </div>

          {formData.latitude && formData.longitude && (regThumbNdwi || regThumbRgb || regThumbSar || regThumbLoading) && (
            <div className="grid-3">
              {[
                { label: 'NDWI / Water Highlight', src: regThumbNdwi },
                { label: 'True Color (RGB)', src: regThumbRgb },
                { label: 'SAR VV (all-weather)', src: regThumbSar },
              ].map((t) => (
                <div key={t.label} style={{ ...cardStyle, padding: 18 }}>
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
            <div style={{ ...cardStyle, padding: 20 }}>
              <div style={eyebrow}>Location Preview</div>
              <h3 style={{ ...sectionTitle, marginBottom: 12 }}>{foundLakeForMap.name}</h3>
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
                mapHeight="380px"
                resizeTrigger={`register-${foundLakeForMap.name}`}
              />
            </div>
          )}
        </div>
      )}

      {/* SUB-VIEW 5: ANALYTICS & WORLDPOP EXPOSURE */}
      {subView === 'analytics' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
          <div className="grid-2">
            <div style={{ ...cardStyle, padding: 22 }}>
              <div style={eyebrow}>Distribution</div>
              <h3 style={{ ...sectionTitle, marginBottom: 14 }}>Risk Distribution</h3>
              <ResponsiveContainer width="100%" height={250} minWidth={0}>
                <PieChart>
                  <Pie data={riskPieData} cx="50%" cy="50%" innerRadius={58} outerRadius={90} paddingAngle={3} dataKey="value" isAnimationActive={false}>
                    {riskPieData.map((entry, idx) => (
                      <Cell key={idx} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={chartTooltipStyle} />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
            </div>

            <div style={{ ...cardStyle, padding: 22 }}>
              <div style={eyebrow}>Comparison</div>
              <h3 style={{ ...sectionTitle, marginBottom: 14 }}>Lakes by Risk Level</h3>
              <ResponsiveContainer width="100%" height={250} minWidth={0}>
                <BarChart data={riskBarData}>
                  <CartesianGrid strokeDasharray="3 3" stroke={pal.border} />
                  <XAxis dataKey="name" tick={{ fill: pal.mid, fontSize: 12 }} />
                  <YAxis tick={{ fill: pal.mid, fontSize: 12 }} allowDecimals={false} />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  <Bar dataKey="count" radius={[6, 6, 0, 0]} isAnimationActive={false}>
                    {riskBarData.map((entry, idx) => (
                      <Cell key={idx} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div style={{ ...cardStyle, padding: 22 }}>
            <div style={eyebrow}>Ranking</div>
            <h3 style={{ ...sectionTitle, marginBottom: 14 }}>Top 5 Largest Lakes (by Area)</h3>
            <ResponsiveContainer width="100%" height={260} minWidth={0}>
              <BarChart data={topLakesData} layout="vertical" margin={{ top: 5, right: 24, left: 20, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={pal.border} />
                <XAxis type="number" tick={{ fill: pal.mid, fontSize: 12 }} unit=" ha" />
                <YAxis type="category" dataKey="name" width={110} tick={{ fill: pal.hi, fontSize: 12 }} />
                <Tooltip contentStyle={chartTooltipStyle} />
                <Bar dataKey="area" radius={[0, 6, 6, 0]} barSize={20} isAnimationActive={false}>
                  {topLakesData.map((entry, idx) => (
                    <Cell key={idx} fill={entry.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          {/* WorldPop Exposure Scan */}
          <div style={{ ...cardStyle, padding: 22 }}>
            <div style={eyebrow}>WorldPop Scan Settings</div>
            <h3 style={{ ...sectionTitle, marginBottom: 12 }}>Population Exposure Scan</h3>
            <div className="grid-3" style={{ marginBottom: 16 }}>
              <div style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>Lakes Analysed</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: pal.signal }}>{Object.keys(exposureData).length}</div>
              </div>
              <div style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>People in Danger Zones</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: '#f0433a' }}>{totalDangerPop.toLocaleString()}</div>
              </div>
              <div style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>People in Warning Zones</div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: '#f5a524' }}>{totalWarningPop.toLocaleString()}</div>
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', marginBottom: 16 }}>
              <select
                aria-label="Exposure lake limit"
                value={exposureLimit}
                disabled={exposureLoading}
                onChange={(e) => setExposureLimit(Number(e.target.value))}
                style={{ padding: '9px 12px', borderRadius: 10, border: `1px solid ${pal.border}`, background: pal.panelAlt, color: pal.hi, fontWeight: 600 }}
              >
                <option value={5}>5 lakes</option>
                <option value={10}>10 lakes (default)</option>
                <option value={15}>15 lakes</option>
              </select>
              <button
                type="button"
                disabled={exposureLoading || !lakes.length}
                onClick={() => fetchExposureForLakes(lakes, exposureLimit)}
                className="btn-3d"
                style={{
                  padding: '10px 18px',
                  borderRadius: 10,
                  border: 'none',
                  background: exposureLoading ? '#94a3b8' : 'linear-gradient(135deg,#f0433a,#f5a524)',
                  color: '#fff',
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                {exposureLoading
                  ? `Calculating… ${exposureProgress ? `${exposureProgress.done}/${exposureProgress.total}` : ''}`
                  : `Calculate top ${exposureLimit} lakes`}
              </button>
              {exposureMeta && (
                <span style={{ fontSize: 12.5, color: pal.mid }}>
                  Analysed {exposureMeta.analysed} lakes ({exposureMeta.high} High, {exposureMeta.medium} Medium)
                </span>
              )}
            </div>

            {topExposureData.length > 0 && (
              <ResponsiveContainer width="100%" height={240} minWidth={0}>
                <BarChart data={topExposureData} layout="vertical" margin={{ top: 5, right: 20, left: 20, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={pal.border} />
                  <XAxis type="number" tick={{ fill: pal.mid, fontSize: 12 }} />
                  <YAxis type="category" dataKey="name" width={110} tick={{ fill: pal.hi, fontSize: 12 }} />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  <Legend />
                  <Bar dataKey="danger" name="Danger Zone" fill="#f0433a" barSize={14} isAnimationActive={false} />
                  <Bar dataKey="warning" name="Warning Zone" fill="#f5a524" barSize={14} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            )}

            <div style={{ marginTop: 18 }}>
              <MapView
                selectedRisk={populationRisk}
                setSelectedRisk={setPopulationRisk}
                lakes={lakes}
                setSelectedLake={onOpenLakeDetails}
                loading={loading}
                showZones={true}
                mapHeight="440px"
                resizeTrigger={`exposure-${subView}`}
              />
            </div>
          </div>

          {/* Legacy Historical S2/SAR Loader */}
          <div style={{ ...cardStyle, padding: 22 }}>
            <div style={eyebrow}>Dual-Sensor Series</div>
            <h3 style={{ ...sectionTitle, marginBottom: 12 }}>Lake Area History</h3>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 16 }}>
              <select
                value={histLakeId || String(selectedLakeId || '')}
                onChange={(e) => setHistLakeId(e.target.value)}
                style={{ minWidth: 240, padding: '9px 12px', borderRadius: 10, border: `1px solid ${pal.border}`, background: pal.panelAlt, color: pal.hi }}
              >
                {lakes.filter((l) => l.latitude != null && l.longitude != null).map((l) => (
                  <option key={l.id} value={l.id}>{l.name} ({l.area_ha} ha)</option>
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
        </div>
      )}
    </div>
  );
}
