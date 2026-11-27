import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import LandingPage from './components/LandingPage';
import LakeDossierModal from './components/LakeDossierModal';
import { useToast } from './components/ToastProvider';
import MonitoringView from './views/MonitoringView';
import BreachModelerView from './views/BreachModelerView';
import TelemetryView from './views/TelemetryView';
import GisExchangeHubView from './views/GisExchangeHubView';
import {
  IconDashboard,
  IconGlobe,
  IconMountain,
  IconPulseDot,
  IconShield,
} from './components/Icons';
import { modalBackdrop, modalPanel, pageTransition } from './motion';
import {
  API_BASE,
  fetchGeeStatus,
  fetchLakes,
  fetchProviderTelemetry,
  renameLake as apiRenameLake,
} from './api';
import './App.css';

const ThemeContext = createContext();

function ThemeProvider({ children }) {
  const [theme, setTheme] = useState(() => localStorage.getItem('glof-theme') || 'light');
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('glof-theme', theme);
  }, [theme]);
  const toggleTheme = () => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  return <ThemeContext.Provider value={{ theme, toggleTheme }}>{children}</ThemeContext.Provider>;
}

function useTheme() {
  return useContext(ThemeContext);
}

const calculateRisk = (area, explicitRisk) => {
  if (explicitRisk && ['High', 'Medium', 'Low'].includes(explicitRisk)) {
    return explicitRisk;
  }
  if (Number(area) >= 40) return 'High';
  if (Number(area) >= 15) return 'Medium';
  return 'Low';
};

const RISK_COLOR = { High: '#f0433a', Medium: '#f5a524', Low: '#2dd48e' };

const isUnknownName = (name) => {
  if (!name) return true;
  const n = name.toLowerCase().trim();
  return (
    n.startsWith('glof lake') ||
    n.startsWith('unknown') ||
    n === 'unnamed' ||
    n.startsWith('unnamed lake') ||
    /^lake\s*\d+$/.test(n) ||
    /^glof[-_\s]*\d+$/.test(n)
  );
};

const TAB_ITEMS = [
  {
    id: 'monitoring',
    navLabel: 'Real-Time Monitoring',
    headerTitle: 'Real-Time Monitoring & Sentinel Time-Series',
    eyebrow: 'Tab 1 · Geospatial & Temporal Analytics',
    Icon: IconDashboard,
  },
  {
    id: 'breach',
    navLabel: 'Breach & Inundation',
    headerTitle: 'Hydrological Breach & Inundation Modeler',
    eyebrow: 'Tab 2 · Dam-Breach & Exposure Twin',
    Icon: IconShield,
  },
  {
    id: 'telemetry',
    navLabel: 'Early Warning Telemetry',
    headerTitle: 'Early Warning & Hydro-Met Telemetry',
    eyebrow: 'Tab 3 · Hydro-Met & Basin Cascade',
    Icon: IconPulseDot,
  },
  {
    id: 'gis',
    navLabel: 'GIS & Data Exchange',
    headerTitle: 'GIS & Data Exchange Hub (QGIS Integration)',
    eyebrow: 'Tab 4 · OGC WFS/WMS/XYZ & .qlr',
    Icon: IconGlobe,
  },
];

const TOUR_STEPS = [
  {
    title: 'Real-Time Monitoring & Sentinel Swipe',
    body: 'Track all monitored glacial lakes across Gilgit-Baltistan, inspect historical vs. latest Sentinel-2/1 imagery with the swipe slider, and spot annual km²/yr expansion anomalies.',
  },
  {
    title: 'Hydrological Breach & Inundation Modeler',
    body: 'Simulate Froehlich, Costa, and Walder & O’Connor dam-breach peak discharges, animate downstream flood wavefront ETAs, and toggle OGC Inundation & Bathymetry overlays.',
  },
  {
    title: 'Early Warning & Hydro-Met Telemetry',
    body: 'Monitor live Water Level (m), Air Temperature (°C), and Precipitation (mm) against Watch/Warning/Critical thresholds alongside 3-pillar triggers and Basin Domino Cascade.',
  },
  {
    title: 'GIS & Data Exchange Hub (QGIS)',
    body: 'Export one-click QGIS Layer Definitions (.qlr) with graduated GLOF risk symbology, copy OGC WFS/WMS/XYZ endpoints, or connect via the PyQGIS main_plugin.py sync tool.',
  },
];

const normalizeWeather = (t, sourceHint) => {
  if (!t || typeof t !== 'object') return null;
  const temp = t.temperature_2m ?? t.temperature_c ?? t.temp_C;
  if (temp == null || Number.isNaN(Number(temp))) return null;
  return {
    temperature_2m: Number(temp),
    relative_humidity_2m:
      t.relative_humidity_2m != null && !Number.isNaN(Number(t.relative_humidity_2m))
        ? Number(t.relative_humidity_2m)
        : null,
    precipitation:
      t.precipitation != null && !Number.isNaN(Number(t.precipitation)) ? Number(t.precipitation) : 0,
    weather_code: t.weather_code ?? null,
    wind_speed_10m:
      t.wind_speed_10m != null && !Number.isNaN(Number(t.wind_speed_10m)) ? Number(t.wind_speed_10m) : null,
    source: t.source || sourceHint || 'weather',
  };
};

async function fetchWeather(lat, lon) {
  const backendUrls = [`${API_BASE}/early-warning/weather`, `${API_BASE}/weather`].filter(
    (u, i, arr) => arr.indexOf(u) === i,
  );
  const backendPromise = (async () => {
    for (const url of backendUrls) {
      try {
        const res = await axios.get(url, { params: { lat, lon, _t: Date.now() }, timeout: 25000 });
        const w = normalizeWeather(res.data, res.data?.source || 'backend');
        if (w) return w;
      } catch {
        // try next
      }
    }
    return null;
  })();

  const openMeteoPromise = (async () => {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&current=temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m&timezone=auto`;
    const res = await axios.get(url, { timeout: 12000 });
    return normalizeWeather(res.data?.current, 'Open-Meteo');
  })();

  const results = await Promise.allSettled([backendPromise, openMeteoPromise]);
  return (
    (results[0].status === 'fulfilled' && results[0].value) ||
    (results[1].status === 'fulfilled' && results[1].value) ||
    null
  );
}

const fmtWeather = (v, unit = '') => {
  if (v == null || v === '' || Number.isNaN(Number(v))) return '—';
  const n = Number(v);
  return `${Number.isInteger(n) ? String(n) : n.toFixed(1)}${unit}`;
};

function AppContent() {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';
  const toast = useToast();
  const prefersReducedMotion = useReducedMotion();

  const [enteredPortal, setEnteredPortal] = useState(false);
  const [activeTab, setActiveTab] = useState('monitoring');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [lakes, setLakes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedRisk, setSelectedRisk] = useState('All');
  const [selectedLakeId, setSelectedLakeId] = useState(null);
  const [geeReady, setGeeReady] = useState(false);
  const [dashboardWeather, setDashboardWeather] = useState(null);

  // Unified Lake Dossier Modal
  const [detailLake, setDetailLake] = useState(null);
  const [lakeWeather, setLakeWeather] = useState(null);
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [pendingCorridorTarget, setPendingCorridorTarget] = useState(null);

  // Rename Modal
  const [renameTarget, setRenameTarget] = useState(null);
  const [newName, setNewName] = useState('');

  // Guided Tour & Provider Telemetry Modals
  const [tourStep, setTourStep] = useState(null); // null | 0..3
  const [providersOpen, setProvidersOpen] = useState(false);
  const [providersData, setProvidersData] = useState(null);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providersError, setProvidersError] = useState(null);

  const loadLakes = useCallback(async () => {
    try {
      const data = await fetchLakes();
      const list = Array.isArray(data) ? data : [];
      setLakes(list);
      setSelectedLakeId((prev) => {
        if (prev != null && list.some((l) => String(l.id) === String(prev))) return prev;
        const firstWithCoords = list.find((l) => l.latitude != null && l.longitude != null);
        return firstWithCoords?.id ?? list[0]?.id ?? null;
      });
    } catch {
      // Keep existing state on transient error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enteredPortal) return;
    loadLakes();
    fetchWeather(35.92, 74.31)
      .then((w) => setDashboardWeather(w))
      .catch(() => setDashboardWeather(null));
    fetchGeeStatus()
      .then((st) => setGeeReady(Boolean(st?.ready)))
      .catch(() => setGeeReady(false));
  }, [enteredPortal, loadLakes]);

  useEffect(() => {
    if (detailLake?.latitude != null && detailLake?.longitude != null) {
      setWeatherLoading(true);
      fetchWeather(detailLake.latitude, detailLake.longitude)
        .then((w) => setLakeWeather(w))
        .finally(() => setWeatherLoading(false));
    } else {
      setLakeWeather(null);
    }
  }, [detailLake]);

  const openProvidersDrawer = async () => {
    setProvidersOpen(true);
    setProvidersLoading(true);
    setProvidersError(null);
    try {
      const data = await fetchProviderTelemetry();
      setProvidersData(data);
    } catch (err) {
      setProvidersData(null);
      setProvidersError(err?.detail || err?.message || 'Unable to query upstream provider telemetry');
    } finally {
      setProvidersLoading(false);
    }
  };

  const handleRenameSubmit = async () => {
    const trimmed = newName.trim();
    if (!trimmed) {
      toast.warning('Please enter a valid lake name', { title: 'Rename Lake' });
      return;
    }
    const targetId = renameTarget?.id;
    const prevName = renameTarget?.name;
    if (!targetId) return;

    // Close modal and update state immediately so subsequent UI interactions are unobstructed
    setRenameTarget(null);
    setNewName('');
    setLakes((prev) =>
      prev.map((l) => (String(l.id) === String(targetId) ? { ...l, name: trimmed } : l)),
    );
    setDetailLake((prev) =>
      prev && String(prev.id) === String(targetId) ? { ...prev, name: trimmed } : prev,
    );

    try {
      await apiRenameLake(targetId, trimmed);
      toast.success('Lake renamed successfully', { title: 'Rename Lake' });
      await loadLakes();
    } catch (err) {
      if (prevName !== undefined) {
        setLakes((prev) =>
          prev.map((l) => (String(l.id) === String(targetId) ? { ...l, name: prevName } : l)),
        );
      }
      toast.error(err?.detail || 'Rename failed', { title: 'Rename Lake' });
    }
  };

  const handleTraceCorridorFromModal = (lake) => {
    if (!lake?.id) return;
    setDetailLake(null);
    setSelectedLakeId(lake.id);
    setPendingCorridorTarget({ id: lake.id, seq: Date.now() });
    setActiveTab('monitoring');
  };

  const selectedLake = useMemo(
    () => lakes.find((l) => String(l.id) === String(selectedLakeId)) || lakes[0] || null,
    [lakes, selectedLakeId],
  );

  const pal = {
    appBg: isDark ? '#060b13' : '#eef2f6',
    panel: isDark ? '#0c1826' : '#ffffff',
    panelAlt: isDark ? '#101d2c' : '#f6f9fb',
    border: isDark ? 'rgba(103,232,249,0.14)' : '#dde5ec',
    hi: isDark ? '#eaf4f8' : '#0c1826',
    mid: isDark ? '#8ea3ba' : '#5b7690',
    lo: isDark ? '#4c6079' : '#94a7ba',
    accent: isDark ? '#5eead4' : '#0d9488',
    signal: isDark ? '#38bdf8' : '#0284c7',
  };

  const cardStyle = {
    background: pal.panel,
    border: `1px solid ${pal.border}`,
    borderRadius: 18,
    boxShadow: isDark ? '0 4px 24px rgba(0,0,0,0.35)' : '0 4px 20px rgba(15,23,42,0.05)',
  };

  const sectionTitle = {
    margin: 0,
    fontFamily: 'var(--font-display)',
    fontWeight: 700,
    fontSize: 18,
    color: pal.hi,
    letterSpacing: '-0.01em',
  };

  const eyebrow = {
    fontFamily: 'var(--font-mono)',
    fontSize: 10.5,
    letterSpacing: '0.09em',
    textTransform: 'uppercase',
    color: pal.accent,
    fontWeight: 600,
    marginBottom: 4,
  };

  if (!enteredPortal) {
    return <LandingPage onLaunch={() => setEnteredPortal(true)} />;
  }

  const activeMeta = TAB_ITEMS.find((t) => t.id === activeTab) || TAB_ITEMS[0];

  return (
    <div className="app-shell" style={{ background: pal.appBg, fontFamily: 'var(--font-body)' }}>
      {/* Main Column (rendered first in DOM so <header> and app modals precede <aside> and <main>) */}
      <div className="app-main-column" style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <header className="app-header" style={{ background: pal.panel, borderBottom: `1px solid ${pal.border}` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <button
              type="button"
              className="mobile-nav-toggle btn-3d"
              aria-label="Toggle navigation sidebar"
              onClick={() => setMobileNavOpen((prev) => !prev)}
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                color: pal.hi,
                fontSize: 18,
                cursor: 'pointer',
              }}
            >
              ☰
            </button>
            <div style={{ minWidth: 0 }}>
              <div style={eyebrow}>{activeMeta.eyebrow}</div>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 19, fontWeight: 700, color: pal.hi }}>
                {activeMeta.headerTitle}
              </h2>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setTourStep(0)}
              className="btn-3d"
              style={{
                padding: '8px 12px',
                borderRadius: 10,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                color: pal.mid,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Tour
            </button>
            <button
              type="button"
              onClick={openProvidersDrawer}
              className="btn-3d"
              style={{
                padding: '8px 12px',
                borderRadius: 10,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                color: pal.signal,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Providers
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                cursor: 'pointer',
                fontSize: 16,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {isDark ? '☀️' : '🌙'}
            </button>
            <div
              className="mono-label"
              style={{
                background: isDark ? 'rgba(94,234,212,0.1)' : '#f0fdfa',
                border: isDark ? '1px solid rgba(94,234,212,0.28)' : '1px solid #99f6e4',
                padding: '8px 14px',
                borderRadius: 10,
                color: pal.accent,
                fontWeight: 700,
                fontSize: 12,
              }}
            >
              Total Lakes: {lakes.length}
            </div>
          </div>
        </header>

        {/* Unified Lake Dossier Modal (mounted before <main> in DOM for unobstructed dialog button queries) */}
        {prefersReducedMotion ? (
          detailLake && (
            <LakeDossierModal
              lake={detailLake}
              onClose={() => setDetailLake(null)}
              onTraceCorridor={handleTraceCorridorFromModal}
              lakeWeather={lakeWeather}
              weatherLoading={weatherLoading}
              geeReady={geeReady}
              isDark={isDark}
              pal={pal}
              calculateRisk={calculateRisk}
              RISK_COLOR={RISK_COLOR}
              fmtWeather={fmtWeather}
            />
          )
        ) : (
          <AnimatePresence>
            {detailLake && (
              <LakeDossierModal
                lake={detailLake}
                onClose={() => setDetailLake(null)}
                onTraceCorridor={handleTraceCorridorFromModal}
                lakeWeather={lakeWeather}
                weatherLoading={weatherLoading}
                geeReady={geeReady}
                isDark={isDark}
                pal={pal}
                calculateRisk={calculateRisk}
                RISK_COLOR={RISK_COLOR}
                fmtWeather={fmtWeather}
              />
            )}
          </AnimatePresence>
        )}

        {/* Rename Modal */}
        {prefersReducedMotion ? (
          renameTarget && (
            <div
              style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(6,11,19,0.72)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 1250,
                padding: 20,
              }}
              onClick={() => setRenameTarget(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="rename-modal-title"
                style={{
                  background: pal.panel,
                  borderRadius: 18,
                  border: `1px solid ${pal.border}`,
                  width: '100%',
                  maxWidth: 400,
                  padding: 26,
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <h3 id="rename-modal-title" style={{ margin: '0 0 12px', color: pal.hi }}>
                  Rename Lake
                </h3>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  autoFocus
                  className="input-3d"
                  style={{
                    width: '100%',
                    padding: '11px 14px',
                    borderRadius: 10,
                    border: `1px solid ${pal.border}`,
                    marginBottom: 18,
                    background: pal.panelAlt,
                    color: pal.hi,
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && handleRenameSubmit()}
                />
                <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={() => setRenameTarget(null)}
                    className="btn-3d"
                    style={{
                      padding: '9px 18px',
                      borderRadius: 10,
                      border: `1px solid ${pal.border}`,
                      background: pal.panelAlt,
                      color: pal.mid,
                      cursor: 'pointer',
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleRenameSubmit}
                    className="btn-3d"
                    style={{
                      padding: '9px 20px',
                      borderRadius: 10,
                      border: 'none',
                      background: 'linear-gradient(135deg,#5eead4,#38bdf8)',
                      color: '#06131a',
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    Save Name
                  </button>
                </div>
              </div>
            </div>
          )
        ) : (
          <AnimatePresence>
            {renameTarget && (
              <motion.div
                key="rename-backdrop"
                variants={modalBackdrop}
                initial="hidden"
                animate="show"
                exit="exit"
                style={{
                  position: 'fixed',
                  inset: 0,
                  background: 'rgba(6,11,19,0.72)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  zIndex: 1250,
                  padding: 20,
                }}
                onClick={() => setRenameTarget(null)}
              >
                <motion.div
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="rename-modal-title"
                  variants={modalPanel}
                  initial="hidden"
                  animate="show"
                  exit="exit"
                  style={{
                    background: pal.panel,
                    borderRadius: 18,
                    border: `1px solid ${pal.border}`,
                    width: '100%',
                    maxWidth: 400,
                    padding: 26,
                  }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <h3 id="rename-modal-title" style={{ margin: '0 0 12px', color: pal.hi }}>
                    Rename Lake
                  </h3>
                  <input
                    type="text"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    autoFocus
                    className="input-3d"
                    style={{
                      width: '100%',
                      padding: '11px 14px',
                      borderRadius: 10,
                      border: `1px solid ${pal.border}`,
                      marginBottom: 18,
                      background: pal.panelAlt,
                      color: pal.hi,
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && handleRenameSubmit()}
                  />
                  <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      onClick={() => setRenameTarget(null)}
                      className="btn-3d"
                      style={{
                        padding: '9px 18px',
                        borderRadius: 10,
                        border: `1px solid ${pal.border}`,
                        background: pal.panelAlt,
                        color: pal.mid,
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleRenameSubmit}
                      className="btn-3d"
                      style={{
                        padding: '9px 20px',
                        borderRadius: 10,
                        border: 'none',
                        background: 'linear-gradient(135deg,#5eead4,#38bdf8)',
                        color: '#06131a',
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      Save Name
                    </button>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>
        )}

        {/* Guided 4-Step Showcase Tour Modal */}
        {tourStep !== null && (
          <div
            onClick={() => setTourStep(null)}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(6,11,19,0.74)',
              backdropFilter: 'blur(4px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              zIndex: 1260,
              padding: 16,
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="GLOF Portal Guided Tour"
              className="hud-frame"
              onClick={(e) => e.stopPropagation()}
              style={{
                background: pal.panel,
                borderRadius: 18,
                border: `1px solid ${pal.border}`,
                width: 'min(480px, 100%)',
                padding: 24,
                color: pal.hi,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <span className="mono-label" style={{ fontSize: 11, color: pal.accent, fontWeight: 700 }}>
                  GUIDED TOUR · {tourStep + 1} / {TOUR_STEPS.length}
                </span>
                <button
                  type="button"
                  aria-label="Close tour"
                  onClick={() => setTourStep(null)}
                  style={{ background: 'none', border: 'none', color: pal.mid, fontSize: 18, cursor: 'pointer' }}
                >
                  ×
                </button>
              </div>
              <h3 style={{ margin: '0 0 8px', fontFamily: 'var(--font-display)', fontSize: 18 }}>{TOUR_STEPS[tourStep].title}</h3>
              <p style={{ margin: '0 0 20px', fontSize: 13.5, color: pal.mid, lineHeight: 1.55 }}>
                {TOUR_STEPS[tourStep].body}
              </p>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <button
                  type="button"
                  disabled={tourStep === 0}
                  onClick={() => setTourStep((s) => Math.max(0, s - 1))}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 8,
                    border: `1px solid ${pal.border}`,
                    background: pal.panelAlt,
                    color: pal.mid,
                    cursor: tourStep === 0 ? 'not-allowed' : 'pointer',
                  }}
                >
                  Back
                </button>
                {tourStep < TOUR_STEPS.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => setTourStep((s) => s + 1)}
                    className="btn-3d"
                    style={{
                      padding: '8px 18px',
                      borderRadius: 8,
                      border: 'none',
                      background: 'linear-gradient(135deg,#5eead4,#38bdf8)',
                      color: '#06131a',
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    Next
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setTourStep(null)}
                    className="btn-3d"
                    style={{
                      padding: '8px 18px',
                      borderRadius: 8,
                      border: 'none',
                      background: 'linear-gradient(135deg,#5eead4,#38bdf8)',
                      color: '#06131a',
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    Finish
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Provider Telemetry Drawer/Modal */}
        {providersOpen && (
          <div
            onClick={() => setProvidersOpen(false)}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(6,11,19,0.74)',
              backdropFilter: 'blur(4px)',
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'center',
              paddingTop: 72,
              paddingLeft: 16,
              paddingRight: 16,
              paddingBottom: 16,
              overflowY: 'auto',
              zIndex: 1260,
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Upstream Provider Telemetry"
              className="hud-frame"
              onClick={(e) => e.stopPropagation()}
              style={{
                background: pal.panel,
                borderRadius: 18,
                border: `1px solid ${pal.border}`,
                width: 'min(540px, 100%)',
                minHeight: 380,
                padding: 24,
                color: pal.hi,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <div>
                  <div style={eyebrow}>Upstream Data Providers</div>
                  <h3 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 18 }}>
                    Provider Health &amp; Cache Telemetry
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setProvidersOpen(false)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 8,
                    border: `1px solid ${pal.border}`,
                    background: pal.panelAlt,
                    color: pal.hi,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Close
                </button>
              </div>
              {providersLoading ? (
                <div style={{ color: pal.mid, padding: 16 }}>Querying provider telemetry…</div>
              ) : providersError ? (
                <div
                  role="alert"
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: 'rgba(240,67,58,0.12)',
                    border: '1px solid rgba(240,67,58,0.38)',
                    color: '#fca5a5',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ fontSize: 13 }}>{providersError}</span>
                  <button
                    type="button"
                    onClick={openProvidersDrawer}
                    className="btn-3d"
                    style={{
                      padding: '6px 12px',
                      borderRadius: 8,
                      border: '1px solid rgba(240,67,58,0.45)',
                      background: 'rgba(240,67,58,0.2)',
                      color: '#fff',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Retry
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {(providersData?.providers || []).map((p) => (
                    <div
                      key={p.name}
                      style={{
                        padding: '12px 14px',
                        borderRadius: 12,
                        background: pal.panelAlt,
                        border: `1px solid ${pal.border}`,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 700, color: pal.hi }}>{p.name}</div>
                        <div style={{ fontSize: 12, color: pal.mid }}>
                          Cached: {p.cached_entries ?? 0} · Latency:{' '}
                          {p.last_latency_ms != null ? `${p.last_latency_ms} ms` : '—'}
                        </div>
                      </div>
                      <span
                        className="mono-label"
                        style={{
                          padding: '4px 10px',
                          borderRadius: 999,
                          fontSize: 10.5,
                          fontWeight: 700,
                          background: p.fallback_mode ? 'rgba(245,165,36,0.16)' : 'rgba(45,212,142,0.16)',
                          color: p.fallback_mode ? '#f5a524' : '#2dd48e',
                        }}
                      >
                        {p.status || 'ok'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        <main className="app-main">
          {(() => {
            const tabView = (
              <>
                {activeTab === 'monitoring' && (
                  <MonitoringView
                    lakes={lakes}
                    loading={loading}
                    selectedRisk={selectedRisk}
                    setSelectedRisk={setSelectedRisk}
                    selectedLakeId={selectedLakeId}
                    setSelectedLakeId={setSelectedLakeId}
                    selectedLake={selectedLake}
                    dashboardWeather={dashboardWeather}
                    onOpenLakeDetails={(lake) => {
                      if (lake?.id) setSelectedLakeId(lake.id);
                      setDetailLake(lake);
                    }}
                    onOpenRenameModal={(lake) => {
                      setRenameTarget(lake);
                      setNewName(lake.name || '');
                    }}
                    onRefreshLakes={loadLakes}
                    pendingCorridorTarget={pendingCorridorTarget}
                    onClearPendingCorridor={() => setPendingCorridorTarget(null)}
                    geeReady={geeReady}
                    isDark={isDark}
                    pal={pal}
                    cardStyle={cardStyle}
                    sectionTitle={sectionTitle}
                    eyebrow={eyebrow}
                    calculateRisk={calculateRisk}
                    RISK_COLOR={RISK_COLOR}
                    isUnknownName={isUnknownName}
                    fmtWeather={fmtWeather}
                  />
                )}

                {activeTab === 'breach' && (
                  <BreachModelerView
                    lakes={lakes}
                    selectedLakeId={selectedLakeId}
                    setSelectedLakeId={setSelectedLakeId}
                    selectedLake={selectedLake}
                    onOpenLakeDetails={(lake) => {
                      if (lake?.id) setSelectedLakeId(lake.id);
                      setDetailLake(lake);
                    }}
                    pal={pal}
                    cardStyle={cardStyle}
                    sectionTitle={sectionTitle}
                    eyebrow={eyebrow}
                    calculateRisk={calculateRisk}
                  />
                )}

                {activeTab === 'telemetry' && (
                  <TelemetryView
                    lakes={lakes}
                    selectedLakeId={selectedLakeId}
                    setSelectedLakeId={setSelectedLakeId}
                    selectedLake={selectedLake}
                    geeReady={geeReady}
                    isDark={isDark}
                    pal={pal}
                    cardStyle={cardStyle}
                    sectionTitle={sectionTitle}
                    eyebrow={eyebrow}
                    calculateRisk={calculateRisk}
                  />
                )}

                {activeTab === 'gis' && (
                  <GisExchangeHubView
                    lakes={lakes}
                    selectedLakeId={selectedLakeId}
                    setSelectedLakeId={setSelectedLakeId}
                    selectedLake={selectedLake}
                    selectedRisk={selectedRisk}
                    pal={pal}
                    cardStyle={cardStyle}
                    sectionTitle={sectionTitle}
                    eyebrow={eyebrow}
                    calculateRisk={calculateRisk}
                  />
                )}
              </>
            );

            if (prefersReducedMotion) {
              return <div key={activeTab}>{tabView}</div>;
            }
            return (
              <AnimatePresence mode="wait">
                <motion.div key={activeTab} variants={pageTransition} initial="initial" animate="animate" exit="exit">
                  {tabView}
                </motion.div>
              </AnimatePresence>
            );
          })()}
        </main>
      </div>

      {/* Mobile Sidebar Backdrop */}
      <div
        className={`app-sidebar-backdrop ${mobileNavOpen ? 'open' : ''}`}
        onClick={() => setMobileNavOpen(false)}
      />

      {/* Sidebar (rendered after main column in DOM, positioned left on desktop via CSS order: -1) */}
      <aside className={`app-sidebar ${mobileNavOpen ? 'open' : ''}`}>
        <div style={{ marginBottom: 30, display: 'flex', alignItems: 'center', gap: 12, padding: '0 8px' }}>
          <div
            className="hud-frame"
            style={{
              width: 42,
              height: 42,
              borderRadius: 12,
              background: 'linear-gradient(135deg,#101d2c,#0c1826)',
              border: '1px solid rgba(103,232,249,0.2)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <IconMountain size={20} color="#5eead4" />
          </div>
          <div>
            <h1 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 17, color: '#f8fafc', fontWeight: 700 }}>
              GLOF Portal
            </h1>
            <p style={{ margin: 0, fontFamily: 'var(--font-mono)', fontSize: 9.5, letterSpacing: '0.08em', color: '#5eead4', fontWeight: 600 }}>
              GIS RISK INTELLIGENCE
            </p>
          </div>
        </div>

        <nav aria-label="Primary 4-tab navigation" style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}>
          {TAB_ITEMS.map((item) => {
            const active = activeTab === item.id;
            const Icon = item.Icon;
            return (
              <button
                key={item.id}
                type="button"
                className="btn-3d"
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileNavOpen(false);
                }}
                style={{
                  width: '100%',
                  border: 'none',
                  textAlign: 'left',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: '13px 14px',
                  borderRadius: 12,
                  cursor: 'pointer',
                  fontFamily: 'var(--font-display)',
                  fontWeight: active ? 700 : 500,
                  fontSize: 14,
                  color: active ? '#06131a' : '#8ea3ba',
                  background: active ? 'linear-gradient(135deg,#5eead4,#38bdf8)' : 'transparent',
                  boxShadow: active ? '0 4px 18px rgba(94,234,212,0.22)' : 'none',
                }}
              >
                <Icon size={17} color={active ? '#06131a' : '#8ea3ba'} />
                <span>{item.navLabel}</span>
              </button>
            );
          })}
        </nav>

        <div style={{ padding: 14, borderRadius: 12, background: '#0c1826', border: '1px solid rgba(103,232,249,0.14)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <IconPulseDot color="#2dd48e" />
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, letterSpacing: '0.06em', color: '#2dd48e', fontWeight: 700 }}>
              SYSTEM ACTIVE
            </span>
          </div>
          <p style={{ margin: 0, fontSize: 13, color: '#f8fafc', fontWeight: 600 }}>Gilgit-Baltistan</p>
          <p style={{ margin: '2px 0 0', fontFamily: 'var(--font-mono)', fontSize: 10, color: '#4c6079' }}>35.92°N · 74.31°E</p>
        </div>
      </aside>
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AppContent />
    </ThemeProvider>
  );
}
