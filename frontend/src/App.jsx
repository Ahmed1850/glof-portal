import { Component, Suspense, createContext, lazy, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import LandingPage from './components/LandingPage';
import { useToast } from './components/ToastProvider';
import ErrorBoundary from './components/ErrorBoundary';
import GeminiCopilot from './components/GeminiCopilot';
import {
  IconCube3D,
  IconDashboard,
  IconFlask,
  IconGlobe,
  IconLakes,
  IconLayers,
  IconMountain,
  IconPulseDot,
  IconSatellite,
  IconSearch,
  IconShield,
  IconWave,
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

const CommandView = lazy(() => import('./views/CommandView'));
const Terrain3DView = lazy(() => import('./views/Terrain3DView'));
const SatelliteLabView = lazy(() => import('./views/SatelliteLabView'));
const LakeRegistryView = lazy(() => import('./views/LakeRegistryView'));
const BreachModelerView = lazy(() => import('./views/BreachModelerView'));
const TriggerWatchView = lazy(() => import('./views/TriggerWatchView'));
const BasinCascadeView = lazy(() => import('./views/BasinCascadeView'));
const KashGlofView = lazy(() => import('./views/KashGlofView'));
const GisExchangeHubView = lazy(() => import('./views/GisExchangeHubView'));
const GuideScienceView = lazy(() => import('./views/GuideScienceView'));
const LakeDossierModal = lazy(() => import('./components/LakeDossierModal'));

const ThemeContext = createContext();

function ThemeProvider({ children }) {
  const [theme, setTheme] = useState('dark');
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

const RISK_COLOR = { High: '#FF1A3C', Warning: '#FF5E00', Medium: '#0088FF', Low: '#00C896' };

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

const TAB_GROUPS = ['SURVEILLANCE', 'MODELING & SCIENCE', 'EXCHANGE', 'DOCUMENTATION'];

const TAB_ITEMS = [
  {
    id: 'command',
    group: 'SURVEILLANCE',
    navLabel: 'Sentinel Command',
    subtitle: '2D Atlas & KPIs',
    headerTitle: 'Sentinel Command & Atlas Overview',
    eyebrow: '01 · Regional Surveillance',
    Icon: IconDashboard,
  },
  {
    id: 'terrain3d',
    group: 'SURVEILLANCE',
    navLabel: '3D Terrain Twin',
    subtitle: 'ArcGIS + MapLibre',
    headerTitle: '3D Glacial Terrain & Lake Twin',
    eyebrow: '02 · ArcGIS + MapLibre 3D',
    Icon: IconCube3D,
  },
  {
    id: 'satellite-lab',
    group: 'SURVEILLANCE',
    navLabel: 'Satellite Lab',
    subtitle: 'GEE · Swipe · ROI',
    headerTitle: 'Satellite Lab & Temporal Change',
    eyebrow: '03 · GEE Optical & SAR',
    Icon: IconSatellite,
  },
  {
    id: 'registry',
    group: 'SURVEILLANCE',
    navLabel: 'Lake Registry',
    subtitle: 'Inventory & Radar',
    headerTitle: 'Glacial Lake Registry & Comparison',
    eyebrow: '04 · Inventory & Profiling',
    Icon: IconLakes,
  },
  {
    id: 'breach',
    group: 'MODELING & SCIENCE',
    navLabel: 'Breach Simulator',
    subtitle: 'Qp · ETAs · WorldPop',
    headerTitle: 'Hydrological Breach & Exposure Simulator',
    eyebrow: '05 · Dam-Breach Physics',
    Icon: IconShield,
  },
  {
    id: 'triggers',
    group: 'MODELING & SCIENCE',
    navLabel: 'Trigger Watch',
    subtitle: 'Hydro-Met & EW',
    headerTitle: 'Trigger Watch & Early Warning Board',
    eyebrow: '06 · Hydro-Met & Seismic',
    Icon: IconPulseDot,
  },
  {
    id: 'basins',
    group: 'MODELING & SCIENCE',
    navLabel: 'Basin Cascade',
    subtitle: '9 River Corridors',
    headerTitle: 'Basin Cascade & Corridor Matrix',
    eyebrow: '07 · 9 Karakoram Basins',
    Icon: IconWave,
  },
  {
    id: 'kash-glof',
    group: 'MODELING & SCIENCE',
    navLabel: 'KASH-GLOF Lab',
    subtitle: '7-Paper Model',
    headerTitle: 'KASH-GLOF v1 Research Hazard Lab',
    eyebrow: '08 · Peer-Reviewed Model',
    Icon: IconFlask,
  },
  {
    id: 'ogc-hub',
    group: 'EXCHANGE',
    navLabel: 'QGIS & OGC Hub',
    subtitle: 'WFS · WMS · .qlr',
    headerTitle: 'QGIS & OGC Data Exchange Hub',
    eyebrow: '09 · WFS / WMS / XYZ / .qlr',
    Icon: IconGlobe,
  },
  {
    id: 'guide-science',
    group: 'DOCUMENTATION',
    navLabel: 'Start Here & Guide',
    subtitle: 'Plain-English Manual',
    headerTitle: 'Start Here — Plain-English Guide',
    eyebrow: '07 // BEGINNER MANUAL',
    Icon: IconLayers,
  },
];

const TOUR_STEPS = [
  {
    title: 'Sentinel Command & Temporal Swipe',
    body: 'Track monitored glacial lakes across Gilgit-Baltistan with district choropleths, ArcGIS Pro hotspot layers, spatial proximity queries, and regional risk analytics.',
  },
  {
    title: '3D Terrain Twin & Satellite Lab',
    body: 'Fly across 3D Karakoram mountain valleys with extruded glacial lake columns, switch GEE NDWI/SAR/Slope overlays, compare dual-date ΔNDWI imagery, and scan new ROIs.',
  },
  {
    title: 'Breach Simulator, Triggers & KASH-GLOF v1',
    body: 'Simulate Froehlich/Costa/Walder-O’Connor peak discharges, inspect active Water Level/Temp/Precip thresholds and 3-pillar triggers, and explore the 7-paper KASH-GLOF hazard model.',
  },
  {
    title: 'QGIS & OGC Data Exchange Hub',
    body: 'Export one-click QGIS Layer Definitions (.qlr) with graduated symbology, copy OGC WFS/WMS/XYZ endpoints, or download official SITREP PDFs and ArcGIS Pro layers.',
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

function ViewSkeleton({ pal }) {
  return (
    <div
      style={{
        background: pal.panel,
        border: `1px solid ${pal.border}`,
        borderRadius: 18,
        padding: 40,
        minHeight: 360,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 14,
        color: pal.mid,
      }}
    >
      <div
        style={{
          width: 40,
          height: 40,
          borderRadius: '50%',
          border: '3px solid rgba(94,234,212,0.16)',
          borderTopColor: pal.accent,
          animation: 'spin-ring 1s linear infinite',
        }}
      />
      <div className="mono-label" style={{ fontSize: 11 }}>
        Loading Workspace Module…
      </div>
    </div>
  );
}

class ViewErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      const { pal, onResetHome } = this.props;
      return (
        <div
          role="alert"
          data-testid="view-error-boundary"
          style={{
            background: pal.panel,
            border: '1px solid rgba(240,67,58,0.38)',
            borderRadius: 18,
            padding: 32,
            minHeight: 280,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            gap: 14,
          }}
        >
          <div className="mono-label" style={{ fontSize: 10.5, color: '#f0433a', fontWeight: 700 }}>
            WORKSPACE VIEW RECOVERY
          </div>
          <h3 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 18, color: pal.hi }}>
            This workspace module encountered a rendering error
          </h3>
          <p style={{ margin: 0, maxWidth: 480, fontSize: 13.5, color: pal.mid, lineHeight: 1.5 }}>
            {this.state.error?.message || 'Unexpected data or rendering failure inside this tab.'}
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              className="btn-3d"
              style={{
                padding: '9px 18px',
                borderRadius: 10,
                border: 'none',
                background: 'linear-gradient(135deg,#5eead4,#38bdf8)',
                color: '#06131a',
                fontWeight: 800,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              Reload View
            </button>
            {onResetHome && (
              <button
                type="button"
                onClick={() => {
                  this.setState({ error: null });
                  onResetHome();
                }}
                className="btn-3d"
                style={{
                  padding: '9px 18px',
                  borderRadius: 10,
                  border: `1px solid ${pal.border}`,
                  background: pal.panelAlt,
                  color: pal.hi,
                  fontWeight: 700,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                Return to Sentinel Command
              </button>
            )}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function AppContent() {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';
  const toast = useToast();
  const prefersReducedMotion = useReducedMotion();

  const [enteredPortal, setEnteredPortal] = useState(false);
  const [activeTab, setActiveTab] = useState('command');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem('glof-sidebar-collapsed') === 'true',
  );

  const [lakes, setLakes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedRisk, setSelectedRisk] = useState('All');
  const [selectedLakeId, setSelectedLakeId] = useState(null);
  const [selectedBasinId, setSelectedBasinId] = useState(null);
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

  // Guided Tour, Providers Telemetry & Ctrl+K Palette Modals
  const [tourStep, setTourStep] = useState(null);
  const [providersOpen, setProvidersOpen] = useState(false);
  const [providersData, setProvidersData] = useState(null);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providersError, setProvidersError] = useState(null);
  const [scrollProgress, setScrollProgress] = useState(0);

  const handleMainScroll = useCallback((e) => {
    const el = e.currentTarget;
    const max = el.scrollHeight - el.clientHeight;
    setScrollProgress(max > 0 ? Math.min(100, Math.max(0, (el.scrollTop / max) * 100)) : 0);
  }, []);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIdx, setPaletteIdx] = useState(0);

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem('glof-sidebar-collapsed', String(next));
      return next;
    });
  };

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

  const openProvidersDrawer = useCallback(async () => {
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
  }, []);

  // Global Ctrl+K / Cmd+K Quick-Jump Listener
  useEffect(() => {
    if (!enteredPortal) return undefined;
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
        setPaletteQuery('');
        setPaletteIdx(0);
      } else if (e.key === 'Escape' && paletteOpen) {
        setPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enteredPortal, paletteOpen]);

  const paletteResults = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    const tabEntries = TAB_ITEMS.filter(
      (t) => !q || t.navLabel.toLowerCase().includes(q) || t.subtitle.toLowerCase().includes(q),
    ).map((t) => ({
      kind: 'tab',
      key: `tab-${t.id}`,
      label: t.navLabel,
      meta: t.eyebrow,
      action: () => setActiveTab(t.id),
    }));

    const lakeEntries = lakes
      .filter((l) => !q || (l.name || '').toLowerCase().includes(q))
      .slice(0, q ? 8 : 5)
      .map((l) => ({
        kind: 'lake',
        key: `lake-${l.id}`,
        label: l.name,
        meta: `${l.area_ha} ha · ${calculateRisk(l.area_ha, l.risk_level)} Risk`,
        action: () => {
          setSelectedLakeId(l.id);
          setDetailLake(l);
        },
      }));

    const quickActions = [
      {
        kind: 'action',
        key: 'act-3d',
        label: 'Launch 3D Terrain Twin',
        meta: 'Workspace Shortcut',
        action: () => setActiveTab('terrain3d'),
      },
      {
        kind: 'action',
        key: 'act-theme',
        label: `Switch to ${isDark ? 'Light' : 'Dark'} Theme`,
        meta: 'Appearance',
        action: () => toggleTheme(),
      },
      {
        kind: 'action',
        key: 'act-providers',
        label: 'Inspect Provider Health & Cache',
        meta: 'Diagnostics',
        action: () => openProvidersDrawer(),
      },
      {
        kind: 'action',
        key: 'act-tour',
        label: 'Start Portal Guided Tour',
        meta: 'Onboarding',
        action: () => setTourStep(0),
      },
    ].filter((a) => !q || a.label.toLowerCase().includes(q));

    return [...tabEntries, ...lakeEntries, ...quickActions];
  }, [paletteQuery, lakes, isDark, toggleTheme, openProvidersDrawer]);

  const handleRenameSubmit = async () => {
    const trimmed = newName.trim();
    if (!trimmed) {
      toast.warning('Please enter a valid lake name', { title: 'Rename Lake' });
      return;
    }
    const targetId = renameTarget?.id;
    const prevName = renameTarget?.name;
    if (!targetId) return;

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
    setActiveTab('command');
  };

  const handleViewBasin = (basinId) => {
    if (basinId) setSelectedBasinId(basinId);
    setActiveTab('basins');
  };

  const selectedLake = useMemo(
    () => lakes.find((l) => String(l.id) === String(selectedLakeId)) || lakes[0] || null,
    [lakes, selectedLakeId],
  );

  const pal = {
    appBg: '#050505',
    panel: '#0C0C0E',
    panelAlt: '#141417',
    border: '#222226',
    hi: '#F2F0EA',
    mid: '#7A7A85',
    lo: '#4B4B52',
    accent: '#0088FF',
    signal: '#0088FF',
  };

  const cardStyle = {
    background: '#0C0C0E',
    border: '1px solid #222226',
    borderRadius: 2,
    boxShadow: 'none',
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
      {/* Main Column */}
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
            <button
              type="button"
              className="desktop-collapse-btn btn-3d"
              aria-label={sidebarCollapsed ? 'Expand navigation sidebar' : 'Collapse navigation sidebar'}
              onClick={toggleSidebarCollapsed}
              title={sidebarCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                color: pal.mid,
                fontSize: 14,
                cursor: 'pointer',
              }}
            >
              <IconLayers size={15} color={pal.accent} />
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
              data-testid="quick-jump-trigger"
              onClick={() => {
                setPaletteOpen(true);
                setPaletteQuery('');
                setPaletteIdx(0);
              }}
              className="btn-3d"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 12px',
                borderRadius: 10,
                border: `1px solid ${pal.border}`,
                background: pal.panelAlt,
                color: pal.hi,
                fontSize: 12.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <IconSearch size={13} color={pal.accent} />
              <span>Quick Jump</span>
              <span
                className="mono-label"
                style={{
                  fontSize: 9.5,
                  padding: '2px 6px',
                  borderRadius: 5,
                  background: pal.panel,
                  border: `1px solid ${pal.border}`,
                  color: pal.mid,
                }}
              >
                Ctrl+K
              </span>
            </button>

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
                background: isDark ? 'rgba(56,189,248,0.12)' : 'rgba(2,132,199,0.10)',
                border: isDark ? '1px solid rgba(56,189,248,0.35)' : '1px solid rgba(2,132,199,0.30)',
                padding: '6px 12px',
                borderRadius: 8,
                color: pal.accent,
                fontWeight: 700,
                fontSize: 11.5,
              }}
            >
              Total Lakes: {lakes.length}
            </div>
          </div>
        </header>

        {/* Telemetry Status Bar */}
        <div
          className="telemetry-strip"
          style={{
            background: pal.panelAlt,
            borderBottom: `1px solid ${pal.border}`,
            fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {selectedLake && (
              <button
                type="button"
                onClick={() => setDetailLake(selectedLake)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '4px 10px',
                  borderRadius: 999,
                  border: `1px solid ${pal.border}`,
                  background: pal.panel,
                  color: pal.hi,
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: RISK_COLOR[calculateRisk(selectedLake.area_ha, selectedLake.risk_level)] || pal.signal,
                  }}
                />
                Active Lake: {selectedLake.name} ({selectedLake.area_ha} ha)
              </button>
            )}
            <span
              className="mono-label"
              style={{
                padding: '4px 10px',
                borderRadius: 999,
                background: pal.panel,
                border: `1px solid ${pal.border}`,
                color: pal.signal,
                fontSize: 10.5,
                fontWeight: 700,
              }}
            >
              Basin Weather: {dashboardWeather ? `${fmtWeather(dashboardWeather.temperature_2m, '°C')} · ${dashboardWeather.source}` : 'Syncing…'}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              className="mono-label"
              style={{
                padding: '4px 10px',
                borderRadius: 999,
                background: geeReady ? 'rgba(45,212,142,0.14)' : 'rgba(245,165,36,0.14)',
                color: geeReady ? '#2dd48e' : '#f5a524',
                fontSize: 10,
                fontWeight: 700,
              }}
            >
              {geeReady ? 'GEE Engine Ready' : 'GEE Fallback Ready'}
            </span>
          </div>
        </div>

        {/* Unified Lake Dossier Modal (lazy-loaded) */}
        <Suspense fallback={null}>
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
        </Suspense>

        {/* Quick-Jump Command Palette Modal (Ctrl+K) */}
        {paletteOpen && (
          <div
            onClick={() => setPaletteOpen(false)}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(6,11,19,0.72)',
              backdropFilter: 'blur(5px)',
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'center',
              paddingTop: 76,
              paddingLeft: 16,
              paddingRight: 16,
              zIndex: 1280,
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Quick Jump Command Palette"
              className="hud-frame"
              onClick={(e) => e.stopPropagation()}
              style={{
                width: 'min(580px, 100%)',
                background: pal.panel,
                borderRadius: 16,
                border: `1px solid ${pal.border}`,
                boxShadow: '0 24px 64px rgba(0,0,0,0.55)',
                overflow: 'hidden',
              }}
            >
              <div style={{ padding: '12px 16px', borderBottom: `1px solid ${pal.border}`, display: 'flex', alignItems: 'center', gap: 10 }}>
                <IconSearch size={16} color={pal.accent} />
                <input
                  type="text"
                  autoFocus
                  value={paletteQuery}
                  onChange={(e) => {
                    setPaletteQuery(e.target.value);
                    setPaletteIdx(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setPaletteIdx((i) => Math.min(i + 1, Math.max(0, paletteResults.length - 1)));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setPaletteIdx((i) => Math.max(0, i - 1));
                    } else if (e.key === 'Enter' && paletteResults[paletteIdx]) {
                      e.preventDefault();
                      paletteResults[paletteIdx].action();
                      setPaletteOpen(false);
                    }
                  }}
                  placeholder="Jump to any of 9 tabs, search a glacial lake, or trigger an action..."
                  style={{
                    flex: 1,
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    color: pal.hi,
                    fontSize: 14,
                    fontFamily: 'var(--font-body)',
                  }}
                />
                <button
                  type="button"
                  onClick={() => setPaletteOpen(false)}
                  style={{
                    padding: '4px 8px',
                    borderRadius: 6,
                    border: `1px solid ${pal.border}`,
                    background: pal.panelAlt,
                    color: pal.mid,
                    fontSize: 11,
                    cursor: 'pointer',
                  }}
                >
                  ESC
                </button>
              </div>
              <div style={{ maxHeight: 340, overflowY: 'auto', padding: 8 }}>
                {paletteResults.length === 0 ? (
                  <div style={{ padding: 24, textAlign: 'center', color: pal.mid, fontSize: 13 }}>
                    No matching tabs, lakes, or commands.
                  </div>
                ) : (
                  paletteResults.map((item, idx) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => {
                        item.action();
                        setPaletteOpen(false);
                      }}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '10px 12px',
                        borderRadius: 10,
                        cursor: 'pointer',
                        background: idx === paletteIdx ? 'rgba(94,234,212,0.14)' : 'transparent',
                        color: pal.hi,
                      }}
                    >
                      <span style={{ fontWeight: 600, fontSize: 13.5 }}>{item.label}</span>
                      <span className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
                        {item.meta}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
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
              <h3 style={{ margin: '0 0 8px', fontFamily: 'var(--font-display)', fontSize: 18 }}>
                {TOUR_STEPS[tourStep].title}
              </h3>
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

        <main className="app-main" onScroll={handleMainScroll}>
          <ViewErrorBoundary key={activeTab} pal={pal} onResetHome={() => setActiveTab('command')}>
            <Suspense fallback={<ViewSkeleton pal={pal} />}>
            {(() => {
              const handleOpenLake = (lake) => {
                if (lake?.id) setSelectedLakeId(lake.id);
                setDetailLake(lake);
              };

              const tabView = (
                <>
                  {activeTab === 'command' && (
                    <CommandView
                      lakes={lakes}
                      loading={loading}
                      selectedRisk={selectedRisk}
                      setSelectedRisk={setSelectedRisk}
                      selectedLakeId={selectedLakeId}
                      setSelectedLakeId={setSelectedLakeId}
                      dashboardWeather={dashboardWeather}
                      onOpenLakeDetails={handleOpenLake}
                      pendingCorridorTarget={pendingCorridorTarget}
                      onClearPendingCorridor={() => setPendingCorridorTarget(null)}
                      onNavigateTab={setActiveTab}
                      isDark={isDark}
                      pal={pal}
                      cardStyle={cardStyle}
                      sectionTitle={sectionTitle}
                      eyebrow={eyebrow}
                      calculateRisk={calculateRisk}
                      RISK_COLOR={RISK_COLOR}
                      fmtWeather={fmtWeather}
                    />
                  )}

                  {activeTab === 'terrain3d' && (
                    <Terrain3DView
                      lakes={lakes}
                      selectedLakeId={selectedLakeId}
                      setSelectedLakeId={setSelectedLakeId}
                      selectedLake={selectedLake}
                      onOpenLakeDetails={handleOpenLake}
                      onNavigateTab={setActiveTab}
                      pal={pal}
                      cardStyle={cardStyle}
                      sectionTitle={sectionTitle}
                      eyebrow={eyebrow}
                      calculateRisk={calculateRisk}
                    />
                  )}

                  {activeTab === 'satellite-lab' && (
                    <SatelliteLabView
                      lakes={lakes}
                      selectedLakeId={selectedLakeId}
                      setSelectedLakeId={setSelectedLakeId}
                      selectedLake={selectedLake}
                      onOpenLakeDetails={handleOpenLake}
                      onRefreshLakes={loadLakes}
                      geeReady={geeReady}
                      isDark={isDark}
                      pal={pal}
                      cardStyle={cardStyle}
                      sectionTitle={sectionTitle}
                      eyebrow={eyebrow}
                      calculateRisk={calculateRisk}
                      RISK_COLOR={RISK_COLOR}
                    />
                  )}

                  {activeTab === 'registry' && (
                    <LakeRegistryView
                      lakes={lakes}
                      selectedRisk={selectedRisk}
                      setSelectedRisk={setSelectedRisk}
                      selectedLakeId={selectedLakeId}
                      setSelectedLakeId={setSelectedLakeId}
                      onOpenLakeDetails={handleOpenLake}
                      onOpenRenameModal={(lake) => {
                        setRenameTarget(lake);
                        setNewName(lake.name || '');
                      }}
                      onRefreshLakes={loadLakes}
                      onNavigateTab={setActiveTab}
                      isDark={isDark}
                      pal={pal}
                      cardStyle={cardStyle}
                      sectionTitle={sectionTitle}
                      eyebrow={eyebrow}
                      calculateRisk={calculateRisk}
                      RISK_COLOR={RISK_COLOR}
                      isUnknownName={isUnknownName}
                    />
                  )}

                  {activeTab === 'breach' && (
                    <BreachModelerView
                      lakes={lakes}
                      selectedLakeId={selectedLakeId}
                      setSelectedLakeId={setSelectedLakeId}
                      selectedLake={selectedLake}
                      onOpenLakeDetails={handleOpenLake}
                      pal={pal}
                      cardStyle={cardStyle}
                      sectionTitle={sectionTitle}
                      eyebrow={eyebrow}
                      calculateRisk={calculateRisk}
                    />
                  )}

                  {activeTab === 'triggers' && (
                    <TriggerWatchView
                      lakes={lakes}
                      selectedLakeId={selectedLakeId}
                      setSelectedLakeId={setSelectedLakeId}
                      selectedLake={selectedLake}
                      onViewBasin={handleViewBasin}
                      isDark={isDark}
                      pal={pal}
                      cardStyle={cardStyle}
                      sectionTitle={sectionTitle}
                      eyebrow={eyebrow}
                      calculateRisk={calculateRisk}
                    />
                  )}

                  {activeTab === 'basins' && (
                    <BasinCascadeView
                      lakes={lakes}
                      selectedBasinId={selectedBasinId}
                      setSelectedBasinId={setSelectedBasinId}
                      onOpenLakeDetails={handleOpenLake}
                      geeReady={geeReady}
                      pal={pal}
                      cardStyle={cardStyle}
                      sectionTitle={sectionTitle}
                      eyebrow={eyebrow}
                    />
                  )}

                  {activeTab === 'kash-glof' && (
                    <KashGlofView
                      lakes={lakes}
                      selectedLakeId={selectedLakeId}
                      setSelectedLakeId={setSelectedLakeId}
                      selectedLake={selectedLake}
                      onOpenLakeDetails={handleOpenLake}
                      isDark={isDark}
                      pal={pal}
                      cardStyle={cardStyle}
                      sectionTitle={sectionTitle}
                      eyebrow={eyebrow}
                      calculateRisk={calculateRisk}
                    />
                  )}

                  {activeTab === 'ogc-hub' && (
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

                  {activeTab === 'guide-science' && (
                    <GuideScienceView onNavigateTab={setActiveTab} />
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
            </Suspense>
          </ViewErrorBoundary>
        </main>
      </div>

      {/* Mobile Sidebar Backdrop */}
      <div
        className={`app-sidebar-backdrop ${mobileNavOpen ? 'open' : ''}`}
        onClick={() => setMobileNavOpen(false)}
      />

      {/* Collapsible Glassmorphic Sidebar */}
      <aside className={`app-sidebar ${mobileNavOpen ? 'open' : ''} ${sidebarCollapsed ? 'collapsed' : ''}`}>
        <div className="sidebar-scroll-rail" aria-hidden="true">
          <div className="sidebar-scroll-rail-fill" style={{ height: `${Math.max(4, scrollProgress)}%` }} />
        </div>
        <div
          style={{
            marginBottom: 16,
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: sidebarCollapsed ? 'center' : 'flex-start',
            gap: 12,
            padding: sidebarCollapsed ? '0' : '0 8px',
          }}
        >
          <div
            className="hud-frame"
            style={{
              width: 38,
              height: 38,
              flexShrink: 0,
              borderRadius: 2,
              background: '#141417',
              border: '1px solid #222226',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <IconMountain size={19} color="#0088FF" />
          </div>
          {!sidebarCollapsed && (
            <div style={{ minWidth: 0 }}>
              <h1 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 15.5, color: '#F2F0EA', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase' }}>
                GLOF-EYE
              </h1>
              <p style={{ margin: 0, fontFamily: 'var(--font-mono)', fontSize: 9, letterSpacing: '0.09em', color: '#38BDF8', fontWeight: 600 }}>
                ORBITAL RECON CONSOLE
              </p>
            </div>
          )}
        </div>

        <nav aria-label="Primary 9-tab navigation" style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 2 }}>
          {TAB_GROUPS.map((group) => {
            const items = TAB_ITEMS.filter((t) => t.group === group);
            return (
              <div key={group} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {!sidebarCollapsed && (
                  <div
                    className="mono-label"
                    style={{
                      fontSize: 9.5,
                      color: '#5b7690',
                      padding: '4px 10px 2px',
                      fontWeight: 700,
                    }}
                  >
                    {group}
                  </div>
                )}
                {items.map((item) => {
                  const active = activeTab === item.id;
                  const Icon = item.Icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-tab={item.id}
                      data-testid={`nav-tab-${item.id}`}
                      className="btn-3d"
                      aria-current={active ? 'page' : undefined}
                      aria-label={item.navLabel}
                      title={sidebarCollapsed ? `${item.navLabel} — ${item.subtitle}` : undefined}
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileNavOpen(false);
                      }}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: sidebarCollapsed ? 'center' : 'flex-start',
                        gap: 11,
                        padding: sidebarCollapsed ? '11px 8px' : '10px 12px',
                        borderRadius: 11,
                        cursor: 'pointer',
                        fontFamily: 'var(--font-display)',
                        fontWeight: active ? 700 : 500,
                        fontSize: 13.5,
                        color: active ? '#F2F0EA' : '#F2F0EA',
                        background: active ? '#0088FF' : 'transparent',
                        border: active ? '1px solid #0088FF' : '1px solid transparent',
                        boxShadow: 'none',
                      }}
                    >
                      <Icon size={15} color={active ? '#F2F0EA' : '#7A7A85'} />
                      {!sidebarCollapsed && (
                        <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                          <span style={{ lineHeight: 1.2, letterSpacing: '0.04em', textTransform: 'uppercase', fontSize: 12 }}>{item.navLabel}</span>
                          <span
                            style={{
                              fontSize: 9.5,
                              fontFamily: 'var(--font-mono)',
                              color: active ? 'rgba(242, 240, 234, 0.85)' : '#7A7A85',
                              fontWeight: 500,
                            }}
                          >
                            {item.subtitle}
                          </span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {!sidebarCollapsed && (
          <div className="hud-frame" style={{ marginTop: 12, flexShrink: 0, padding: 12, borderRadius: 2, background: '#141417', border: '1px solid #222226' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <IconPulseDot color="#00C896" />
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.08em', color: '#00C896', fontWeight: 700 }}>
                QGIS / OGC • SYNCED
              </span>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: '#F2F0EA', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase' }}>Gilgit-Baltistan</p>
            <p className="tabular-nums" style={{ margin: '2px 0 0', fontSize: 10, color: '#7A7A85' }}>
              35.92°N · 74.31°E
            </p>
          </div>
        )}
      </aside>

      {/* Isolated, fault-tolerant GLOF-EYE AI Copilot */}
      <ErrorBoundary label="GLOF-EYE AI Copilot">
        <GeminiCopilot
          activeTab={activeTab}
          activeTabLabel={activeMeta?.navLabel || activeMeta?.title || activeTab}
          selectedLake={selectedLake}
          kpis={{
            total_lakes: Array.isArray(lakes) ? lakes.length : 0,
            high_risk: Array.isArray(lakes)
              ? lakes.filter((l) => calculateRisk(l.area_ha, l.risk_level) === 'High').length
              : 0,
          }}
          onNavigateTab={(tabId) => setActiveTab(tabId)}
        />
      </ErrorBoundary>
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
