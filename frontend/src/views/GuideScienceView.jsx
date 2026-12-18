import { useMemo, useState } from 'react';
import { useToast } from '../components/ToastProvider';

const SECTIONS = [
  { id: '01_platform_overview', code: '01', label: 'Platform Overview' },
  { id: '02_tab_by_tab_guide', code: '02', label: 'Tab-by-Tab Guide' },
  { id: '03_glossary_and_definitions', code: '03', label: 'Scientific Glossary' },
  { id: '04_ui_visual_language_key', code: '04', label: 'Visual Signals Key' },
  { id: '05_data_sources_and_disclaimer', code: '05', label: 'Sources & Disclaimer' },
];

const TAB_SPECS = [
  {
    id: 'map',
    tabId: 'command',
    name: '01 // MAP — Central Reconnaissance Viewport',
    what: 'Full-bleed interactive monochrome terrain map overlaid with monitored glacial lake markers, river networks, hazard severity rings, and cursor-tracked elevation/coordinate readouts.',
    science: 'Digital Elevation Model (DEM) rendering, spatial clustering, and watershed hydrology mapping. Risk tiers combine lake area expansion rates, dam freeboard height, steepness of downstream slope, and proximity to parent glaciers.',
    params: 'Latitude/Longitude (WGS84), Elevation (m a.s.l.), Surface Area (km²), Risk Status (Normal / Watch / Warning / Critical).',
    benefit: 'Enables rapid regional triage—operators can spot high-risk basins and trace downstream river valleys in seconds.',
    sources: 'Sentinel-2 Optical, SRTM / Copernicus DEM, HydroSHEDS River Networks, Google/Carto/Esri basemaps.',
  },
  {
    id: 'thermal',
    tabId: 'kash-glof',
    name: '02 // THERMAL — Thermal Heat-Index & Hazard Lab',
    what: '30-day horizontal thermal progression indicators per lake, snowmelt/surface temperature anomaly overlays, 7-paper KASH-GLOF v1 hazard decomposition, and blue-to-scarlet hazard heatmaps.',
    science: 'Land Surface Temperature (LST) and thermal infrared remote sensing detect abnormal warming, rapid ice-melt influx, and weakening of ice cores inside moraine dams.',
    params: 'Thermal Anomaly Index (°C delta), 30-day Risk Progression, KASH-GLOF Composite Index (0–100), Meltwater Flux Indicator.',
    benefit: 'Identifies slow-building thermal stress days or weeks before a physical dam breach becomes visible in optical imagery.',
    sources: 'Landsat 8/9 TIRS, MODIS Land Surface Temperature, ERA5 Reanalysis meteorological feeds, Peer-Reviewed KASH-GLOF Citations.',
  },
  {
    id: 'runout',
    tabId: 'breach',
    name: '03 // RUNOUT SIM — Flood Wave & Breach Modeling',
    what: 'Interactive Flood Wave Elevation Profile, downstream travel-time timeline (0h to 6h+), discharge velocity charts (Froehlich, Costa, Walder & O’Connor), and village/infrastructure vulnerability highlights.',
    science: 'Hydrodynamic routing and empirical breach-discharge modeling (peak discharge Q_max estimated from lake volume V and dam drop height H using standard dam-break scaling relationships) combined with slope-driven flood wave propagation along valley thalwegs.',
    params: 'Peak Discharge Q_max (m³/s), Flood Wave Depth (m), Estimated Time of Arrival (ETA), Distance Downstream (km), Channel Slope (°).',
    benefit: 'Translates abstract lake volumes into concrete evacuation windows for specific downstream communities, bridges, and hydropower infrastructure.',
    sources: 'High-resolution DEM terrain profiles, regional watershed masks, WorldPop population grids, historical GLOF empirical records.',
  },
  {
    id: 'compare',
    tabId: 'satellite-lab',
    name: '04 // COMPARE — Split-Screen Temporal Satellite Wipe',
    what: 'Hard-edge interactive swipe slider comparing historical vs. latest satellite imagery directly over any selected glacial lake, plus ROI water-polygon scanning and area expansion charts.',
    science: 'Multi-temporal change detection using Normalized Difference Water Index (NDWI) and Synthetic Aperture Radar (SAR) backscatter thresholding to map water extent even through persistent mountain cloud cover.',
    params: 'Acquisition Date Delta, Water Surface Area Change (%), Expansion Rate (km²/yr), Shoreline Retreat/Advance (m).',
    benefit: 'Provides visual verification of lake expansion, ice-calving events, or sudden drainage before triggering public alerts.',
    sources: 'Sentinel-1 C-Band SAR (cloud-penetrating), Sentinel-2 MSI (10m optical), Google Earth Engine archives.',
  },
  {
    id: 'qgis',
    tabId: 'ogc-hub',
    name: '05 // QGIS SYNC — Two-Way GIS & OGC Interoperability',
    what: 'OGC endpoint URLs (WMS/WFS/XYZ/GeoJSON), copyable layer links, one-click `.qlr` layer definition file export with graduated risk symbology, ArcGIS Pro exported layers, and PyQGIS plugin sync.',
    science: 'Open Geospatial Consortium (OGC) web mapping standards enable geospatial layers, vector polygons, and telemetry attributes to stream directly into desktop GIS software without manual shapefile downloads.',
    params: 'Endpoint Status, Coordinate Reference System (EPSG:4326 / EPSG:3857), Sync Latency (ms), Feature Count.',
    benefit: 'Bridges the web portal directly into QGIS and ArcGIS Pro for advanced spatial analysis, cartographic map exports, and agency workflows.',
    sources: 'GLOF-EYE FastAPI Backend, OGC WFS 2.0 / WMS 1.3.0 specs, GeoJSON & PostGIS feeds.',
  },
  {
    id: 'alerts',
    tabId: 'triggers',
    name: '06 // ALERTS — Telemetry, Sensors & Evacuation Protocol',
    what: 'Hydro-Met threshold charts (Water Level, Air Temp, Precipitation), 3-pillar physical trigger monitoring (thermal melt, GloFAS river discharge, USGS seismicity), and Early Warning Priority Board.',
    science: 'In-situ gauges, weather stations, and seismic feeds detect sub-surface piping, moraine cracking, and micro-seismic tremors associated with dam instability, while multi-threshold checks prevent false alarms.',
    params: 'Water Level (m), Air Temperature (°C), Precipitation (mm), Seismic Magnitude (M ≥ 3.5), Alert Level (Normal / Watch / Warning / Critical).',
    benefit: 'Compresses emergency response time when a genuine breach trigger occurs while keeping routine monitoring noise muted.',
    sources: 'Open-Meteo Hydro-Met & GloFAS River Discharge, USGS ComCat Seismic Feed, Sentinel-1/2 orbital schedules.',
  },
];

const GLOSSARY_TERMS = [
  {
    term: 'GLOF (Glacial Lake Outburst Flood)',
    meaning: 'A sudden, high-energy release of water and sediment from a glacial lake caused by failure of a moraine or ice dam, capable of travelling tens of kilometres downstream.',
    spec: 'Hazard Class · High-Mountain Cryosphere',
  },
  {
    term: 'Moraine Dam & Ice-Cored Moraine',
    meaning: 'Unconsolidated rock and debris ridges deposited by retreating glaciers that impound meltwater. Ice-cored moraines lose structural strength as buried ice thaws.',
    spec: 'Dam Type · Unconsolidated Till / Ice Core',
  },
  {
    term: 'Freeboard Height',
    meaning: 'Vertical distance from the glacial lake water surface to the lowest crest point of the impounding moraine dam. Low freeboard increases overtopping risk from waves or avalanches.',
    spec: 'Unit: meters (m)',
  },
  {
    term: 'SAR (Synthetic Aperture Radar)',
    meaning: 'Active microwave satellite imaging (Sentinel-1 C-band) that penetrates clouds and operates day and night, enabling reliable water-surface mapping during monsoon and winter storms.',
    spec: 'Band: C-Band (5.405 GHz) · VV/VH',
  },
  {
    term: 'NDWI (Normalized Difference Water Index)',
    meaning: 'Optical spectral index that highlights open liquid water bodies against snow, ice, and bare rock using Green and Near-Infrared reflectance bands.',
    spec: 'NDWI = (Green - NIR) / (Green + NIR)',
  },
  {
    term: 'DEM (Digital Elevation Model)',
    meaning: '3D gridded representation of bare-earth terrain elevation used to calculate catchment slopes, hanging-glacier zones, valley cross-sections, and flood runout paths.',
    spec: 'Resolution: 30m SRTM / Copernicus GLO-30',
  },
  {
    term: 'Runout Zone / Inundation Path',
    meaning: 'Downstream river valley corridor projected to experience elevated flood wave depth and debris-flow inundation following a dam breach.',
    spec: 'Metric: Downstream Distance (km) & Depth (m)',
  },
  {
    term: 'Peak Discharge (Q_max)',
    meaning: 'Maximum volumetric flow rate released at the dam breach crest during an outburst event, estimated via Froehlich (2008), Costa (1985), and Walder & O’Connor (1997) ensembles.',
    spec: 'Unit: m³/s (cubic meters per second)',
  },
  {
    term: 'OGC / WMS / WFS / .qlr Layer Definition',
    meaning: 'Open Geospatial Consortium standards for streaming raster tiles (WMS/XYZ) and vector lake polygons (WFS) directly into QGIS, bundled with pre-styled graduated symbology in `.qlr` XML.',
    spec: 'Standards: WFS 2.0 · WMS 1.3.0 · EPSG:4326',
  },
  {
    term: 'UTC vs. PKT Timestamps',
    meaning: 'Coordinated Universal Time (UTC) is used for satellite acquisition and global seismic records; Pakistan Standard Time (PKT = UTC+5) aligns operational alerts with local Gilgit-Baltistan agencies.',
    spec: 'Offset: PKT = UTC + 05:00',
  },
  {
    term: 'Risk Classification Tiers',
    meaning: 'Standardized 4-tier operational alert scale used across all GLOF-EYE maps, tables, and gauges.',
    spec: 'Teal = Normal · Electric Blue = Watch · Orange = Warning · Scarlet = Critical',
  },
];

const DATA_SOURCES = [
  {
    dataset: 'Sentinel-1 C-Band SAR',
    resolution: '10 m (GRD)',
    cadence: '6–12 days',
    role: 'All-weather water extent & cloud-penetrating change detection',
  },
  {
    dataset: 'Sentinel-2 MSI Optical',
    resolution: '10 m (B3/B8)',
    cadence: '5 days',
    role: 'NDWI lake shoreline mapping & temporal swipe comparison',
  },
  {
    dataset: 'Copernicus / SRTM DEM',
    resolution: '30 m',
    cadence: 'Static baseline',
    role: '3D terrain mesh, catchment slope, and downstream breach routing',
  },
  {
    dataset: 'Landsat 8/9 TIRS & MODIS LST',
    resolution: '100 m / 1 km',
    cadence: '8–16 days / Daily',
    role: 'Thermal anomaly tracking & snowmelt stress indicators',
  },
  {
    dataset: 'Open-Meteo ERA5 & GloFAS',
    resolution: '9–25 km',
    cadence: 'Hourly / Daily',
    role: 'Air temperature, precipitation, and river discharge anomalies',
  },
  {
    dataset: 'USGS ComCat Seismic Feed',
    resolution: 'Point epicenters',
    cadence: 'Continuous (M ≥ 3.5)',
    role: 'Regional seismic trigger monitoring near moraine dams',
  },
  {
    dataset: 'HydroSHEDS & OGC / QGIS Feeds',
    resolution: 'Vector / 15 arc-sec',
    cadence: 'On-demand sync',
    role: 'River corridor networks, WFS/WMS endpoints, and `.qlr` export',
  },
];

const CITATION_TEXT =
  'GLOF-EYE Geospatial Intelligence Portal (2026). Glacial Lake Outburst Flood Monitoring, Hydrodynamic Breach Modeling (Froehlich 2008; Costa 1985; Walder & O’Connor 1997), and OGC/QGIS Interoperability Platform for Gilgit-Baltistan & Karakoram Basins. https://glof-portal.onrender.com';

export default function GuideScienceView({ onNavigateTab }) {
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [activeSection, setActiveSection] = useState('01_platform_overview');
  const [openAccordions, setOpenAccordions] = useState({ map: true, runout: true });

  const q = query.trim().toLowerCase();

  const filteredTabs = useMemo(() => {
    if (!q) return TAB_SPECS;
    return TAB_SPECS.filter((t) =>
      `${t.name} ${t.what} ${t.science} ${t.params} ${t.benefit} ${t.sources}`.toLowerCase().includes(q),
    );
  }, [q]);

  const filteredGlossary = useMemo(() => {
    if (!q) return GLOSSARY_TERMS;
    return GLOSSARY_TERMS.filter((g) => `${g.term} ${g.meaning} ${g.spec}`.toLowerCase().includes(q));
  }, [q]);

  const filteredSources = useMemo(() => {
    if (!q) return DATA_SOURCES;
    return DATA_SOURCES.filter((s) =>
      `${s.dataset} ${s.resolution} ${s.cadence} ${s.role}`.toLowerCase().includes(q),
    );
  }, [q]);

  const toggleAccordion = (id) => {
    setOpenAccordions((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const jumpToSection = (id) => {
    setActiveSection(id);
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleCopyCitation = async () => {
    try {
      await navigator.clipboard.writeText(CITATION_TEXT);
      toast?.success?.('Methodology citation copied to clipboard.');
    } catch {
      toast?.info?.('Copy unavailable in this browser context.');
    }
  };

  const cardBox = {
    background: '#0C0C0E',
    border: '1px solid #222226',
    borderRadius: 2,
    padding: 18,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Top Search & Citation Utility Bar */}
      <div
        className="hud-frame"
        style={{
          ...cardBox,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ flex: '1 1 280px', minWidth: 220 }}>
          <label htmlFor="guide-search" className="mono-label" style={{ display: 'block', fontSize: 10, color: '#38BDF8', marginBottom: 6 }}>
            SYSTEM MANUAL FILTER · DEFINITIONS, FORMULAS, MODULES, SOURCES
          </label>
          <input
            id="guide-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter guide (e.g., NDWI, Froehlich, SAR, QGIS, Q_max, Sentinel-1)..."
            className="input-3d"
            style={{
              width: '100%',
              padding: '9px 12px',
              background: '#141417',
              border: '1px solid #222226',
              color: '#F2F0EA',
              fontSize: 13,
              fontFamily: 'var(--font-body)',
            }}
          />
        </div>
        <button
          type="button"
          onClick={handleCopyCitation}
          className="btn-3d"
          style={{
            padding: '10px 14px',
            background: '#141417',
            border: '1px solid #0088FF',
            color: '#38BDF8',
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: '0.06em',
            cursor: 'pointer',
            textTransform: 'uppercase',
          }}
        >
          COPY CITATION / METHODOLOGY
        </button>
      </div>

      {/* Two-Column Technical Manual Layout */}
      <div className="grid-split" style={{ gridTemplateColumns: 'minmax(200px, 230px) minmax(0, 1fr)', alignItems: 'start' }}>
        {/* Sticky Mini Table of Contents */}
        <aside
          style={{
            ...cardBox,
            padding: 12,
            position: 'sticky',
            top: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          <div className="mono-label" style={{ fontSize: 10, color: '#7A7A85', padding: '4px 8px 8px', borderBottom: '1px solid #222226', marginBottom: 4 }}>
            MANUAL INDEX
          </div>
          {SECTIONS.map((sec) => {
            const isActive = activeSection === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => jumpToSection(sec.id)}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  background: isActive ? 'rgba(0, 136, 255, 0.14)' : 'transparent',
                  border: 'none',
                  borderLeft: isActive ? '2px solid #0088FF' : '2px solid transparent',
                  color: isActive ? '#F2F0EA' : '#7A7A85',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  fontWeight: isActive ? 700 : 500,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <span style={{ color: isActive ? '#0088FF' : '#4B4B52' }}>{sec.code}</span>
                <span>{sec.label}</span>
              </button>
            );
          })}
        </aside>

        {/* Documentation Cards */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18, minWidth: 0 }}>
          {/* 01 // Platform Overview */}
          <section id="01_platform_overview" className="hud-frame" style={cardBox}>
            <div className="mono-label" style={{ fontSize: 10, color: '#0088FF', marginBottom: 4 }}>
              SECTION 01 // EXECUTIVE OVERVIEW
            </div>
            <h3 style={{ margin: '0 0 10px', fontFamily: 'var(--font-display)', fontSize: 18, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#F2F0EA' }}>
              What is GLOF-EYE?
            </h3>
            <p style={{ margin: '0 0 10px', fontSize: 13.5, lineHeight: 1.65, color: '#F2F0EA' }}>
              <strong>GLOF-EYE</strong> is a Glacial Lake Outburst Flood (GLOF) monitoring, hydrodynamic hazard modeling, and early warning decision-support portal engineered for high-altitude mountain basins in Gilgit-Baltistan and the Karakoram–Himalaya.
            </p>
            <p style={{ margin: '0 0 14px', fontSize: 13.5, lineHeight: 1.65, color: '#94A3B8' }}>
              Glacial lakes impounded by unstable moraine or ice dams can breach suddenly due to climate-driven warming, ice avalanches, or seismic tremors—releasing destructive flood waves and debris flows downstream with minimal lead time.
            </p>
            <div className="grid-2" style={{ gap: 10 }}>
              {[
                'Early hazard detection before catastrophic dam breach occurs',
                'Quantitative downstream arrival-time (ETA) and inundation forecasting',
                'Two-way OGC/QGIS interoperability for researchers and disaster agencies',
                'Clear, low-latency visual triage for emergency operators',
              ].map((item) => (
                <div
                  key={item}
                  style={{
                    padding: '10px 12px',
                    background: '#141417',
                    border: '1px solid #222226',
                    borderLeft: '2px solid #00C896',
                    fontSize: 12.5,
                    color: '#F2F0EA',
                    lineHeight: 1.5,
                  }}
                >
                  {item}
                </div>
              ))}
            </div>
          </section>

          {/* 02 // Tab-by-Tab Technical Guide */}
          <section id="02_tab_by_tab_guide" className="hud-frame" style={cardBox}>
            <div className="mono-label" style={{ fontSize: 10, color: '#0088FF', marginBottom: 4 }}>
              SECTION 02 // MODULE SPECIFICATIONS
            </div>
            <h3 style={{ margin: '0 0 14px', fontFamily: 'var(--font-display)', fontSize: 18, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#F2F0EA' }}>
              Tab-by-Tab Technical Guide ({filteredTabs.length})
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {filteredTabs.map((spec) => {
                const isOpen = Boolean(openAccordions[spec.id]) || Boolean(q);
                return (
                  <div key={spec.id} style={{ background: '#141417', border: '1px solid #222226' }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '11px 14px',
                        gap: 10,
                        flexWrap: 'wrap',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => toggleAccordion(spec.id)}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#F2F0EA',
                          fontFamily: 'var(--font-mono)',
                          fontSize: 12.5,
                          fontWeight: 700,
                          letterSpacing: '0.04em',
                          cursor: 'pointer',
                          textAlign: 'left',
                          padding: 0,
                          flex: 1,
                        }}
                      >
                        <span style={{ color: '#0088FF', marginRight: 8 }}>{isOpen ? '[-]' : '[+]'}</span>
                        {spec.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigateTab?.(spec.tabId)}
                        className="btn-3d"
                        style={{
                          padding: '5px 10px',
                          background: 'rgba(0, 136, 255, 0.14)',
                          border: '1px solid #0088FF',
                          color: '#38BDF8',
                          fontFamily: 'var(--font-mono)',
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        OPEN MODULE →
                      </button>
                    </div>
                    {isOpen && (
                      <div
                        style={{
                          padding: '12px 14px 14px',
                          borderTop: '1px solid #222226',
                          display: 'grid',
                          gap: 10,
                          fontSize: 13,
                          lineHeight: 1.6,
                        }}
                      >
                        <div>
                          <span className="mono-label" style={{ fontSize: 10, color: '#0088FF', display: 'block' }}>[1] What It Provides</span>
                          <span style={{ color: '#F2F0EA' }}>{spec.what}</span>
                        </div>
                        <div>
                          <span className="mono-label" style={{ fontSize: 10, color: '#38BDF8', display: 'block' }}>[2] The Science Behind It</span>
                          <span style={{ color: '#94A3B8' }}>{spec.science}</span>
                        </div>
                        <div>
                          <span className="mono-label" style={{ fontSize: 10, color: '#00C896', display: 'block' }}>[3] Key Parameters & Thresholds</span>
                          <span className="tabular-nums" style={{ color: '#F2F0EA', fontSize: 12 }}>{spec.params}</span>
                        </div>
                        <div>
                          <span className="mono-label" style={{ fontSize: 10, color: '#FF5E00', display: 'block' }}>[4] Operational Benefit</span>
                          <span style={{ color: '#F2F0EA' }}>{spec.benefit}</span>
                        </div>
                        <div>
                          <span className="mono-label" style={{ fontSize: 10, color: '#7A7A85', display: 'block' }}>[5] Data Sources</span>
                          <span style={{ color: '#94A3B8', fontSize: 12.5 }}>{spec.sources}</span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* 03 // Core Scientific Glossary */}
          <section id="03_glossary_and_definitions" className="hud-frame" style={cardBox}>
            <div className="mono-label" style={{ fontSize: 10, color: '#0088FF', marginBottom: 4 }}>
              SECTION 03 // TERMINOLOGY & FORMULAS
            </div>
            <h3 style={{ margin: '0 0 14px', fontFamily: 'var(--font-display)', fontSize: 18, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#F2F0EA' }}>
              Core Scientific Glossary ({filteredGlossary.length})
            </h3>
            <div className="grid-2" style={{ gap: 10 }}>
              {filteredGlossary.map((item) => (
                <div
                  key={item.term}
                  style={{
                    padding: '12px 14px',
                    background: '#141417',
                    border: '1px solid #222226',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ fontFamily: 'var(--font-display)', fontSize: 12.5, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: '#0088FF' }}>
                    {item.term}
                  </div>
                  <div style={{ fontSize: 12.5, lineHeight: 1.55, color: '#F2F0EA' }}>{item.meaning}</div>
                  <div className="tabular-nums" style={{ fontSize: 11, color: '#38BDF8', paddingTop: 4, borderTop: '1px solid #222226' }}>
                    {item.spec}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* 04 // UI Visual Language Key */}
          <section id="04_ui_visual_language_key" className="hud-frame" style={cardBox}>
            <div className="mono-label" style={{ fontSize: 10, color: '#0088FF', marginBottom: 4 }}>
              SECTION 04 // INTERFACE SIGNALS
            </div>
            <h3 style={{ margin: '0 0 14px', fontFamily: 'var(--font-display)', fontSize: 18, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#F2F0EA' }}>
              How to Read the GLOF-EYE Interface
            </h3>
            <div className="grid-4" style={{ gap: 10, marginBottom: 14 }}>
              {[
                { label: 'NORMAL / SYNCED', hex: '#00C896', desc: 'Stable lake & active OGC/QGIS link' },
                { label: 'WATCH / ACTIVE', hex: '#0088FF', desc: 'Advisory level, focus & selection' },
                { label: 'WARNING / SEEPAGE', hex: '#FF5E00', desc: 'Elevated discharge or melt anomaly' },
                { label: 'CRITICAL / BREACH', hex: '#FF1A3C', desc: 'Immediate breach risk & evacuation' },
              ].map((c) => (
                <div key={c.label} style={{ padding: 12, background: '#141417', border: `1px solid ${c.hex}` }}>
                  <div className="mono-label" style={{ fontSize: 10, fontWeight: 700, color: c.hex, marginBottom: 4 }}>
                    {c.label}
                  </div>
                  <div className="tabular-nums" style={{ fontSize: 11, color: '#7A7A85', marginBottom: 6 }}>{c.hex}</div>
                  <div style={{ fontSize: 12, color: '#F2F0EA', lineHeight: 1.45 }}>{c.desc}</div>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 13, lineHeight: 1.65, color: '#94A3B8' }}>
              <strong style={{ color: '#F2F0EA' }}>Key Tactical Widgets:</strong> Pulsing scarlet rings mark Critical outburst lakes; the vertical 2px Electric Blue rail along the sidebar tracks scroll depth; L-bracket corners highlight active reconnaissance panels; and the QGIS/OGC footer badge confirms live geospatial endpoint availability.
            </div>
          </section>

          {/* 05 // Data Sources & Operational Disclaimer */}
          <section id="05_data_sources_and_disclaimer" className="hud-frame" style={cardBox}>
            <div className="mono-label" style={{ fontSize: 10, color: '#0088FF', marginBottom: 4 }}>
              SECTION 05 // PROVENANCE & DISCLAIMER
            </div>
            <h3 style={{ margin: '0 0 14px', fontFamily: 'var(--font-display)', fontSize: 18, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#F2F0EA' }}>
              Data Sources & Update Cadence
            </h3>
            <div style={{ overflowX: 'auto', marginBottom: 14 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #222226', textAlign: 'left' }}>
                    {['Dataset / Source', 'Spatial Resolution', 'Revisit / Cadence', 'Role in GLOF-EYE'].map((h) => (
                      <th key={h} className="mono-label" style={{ padding: '8px 10px', fontSize: 10, color: '#38BDF8' }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredSources.map((row) => (
                    <tr key={row.dataset} style={{ borderBottom: '1px solid #222226' }}>
                      <td style={{ padding: '9px 10px', fontWeight: 700, color: '#F2F0EA' }}>{row.dataset}</td>
                      <td className="tabular-nums" style={{ padding: '9px 10px', color: '#00C896' }}>{row.resolution}</td>
                      <td className="tabular-nums" style={{ padding: '9px 10px', color: '#94A3B8' }}>{row.cadence}</td>
                      <td style={{ padding: '9px 10px', color: '#94A3B8' }}>{row.role}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div
              style={{
                padding: '12px 14px',
                background: '#141417',
                border: '1px solid #FF5E00',
                fontSize: 12.5,
                lineHeight: 1.6,
                color: '#F2F0EA',
              }}
            >
              <strong className="mono-label" style={{ color: '#FF5E00', fontSize: 10.5, display: 'block', marginBottom: 4 }}>
                OPERATIONAL DISCLAIMER
              </strong>
              Simulated breach runout models, KASH-GLOF indices, and satellite-derived indicators are scientific decision-support tools. All elevated alerts must be cross-verified with official meteorological/disaster management authorities (PMD, NDMA, GBDMA) and ground instrumentation before issuing public evacuation orders.
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
