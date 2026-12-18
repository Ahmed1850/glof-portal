import { motion, useReducedMotion } from 'framer-motion';
import { IconMountain, IconSatellite, IconGlobe, IconPulseDot, IconShield, IconInfo, IconCube3D, IconFlask } from './Icons';
import {
  easeOut,
  fadeUp,
  staggerContainer,
  cardItem,
  springSoft,
  springSnappy,
} from '../motion';

const CONTOUR_PATHS = [
  'M -50,620 C 120,560 260,600 380,520 C 520,430 600,300 720,260 C 860,214 980,240 1100,180 C 1220,124 1300,60 1450,20',
  'M -50,660 C 140,610 300,650 420,570 C 560,478 650,340 780,300 C 920,256 1020,286 1140,222 C 1260,164 1340,96 1450,58',
  'M -50,700 C 160,660 340,700 460,620 C 610,524 700,384 840,344 C 980,300 1060,332 1180,266 C 1300,206 1370,132 1450,96',
  'M -50,740 C 180,708 380,748 500,672 C 660,570 750,428 900,388 C 1040,346 1100,378 1220,312 C 1330,250 1400,172 1450,134',
  'M -50,780 C 200,756 420,794 540,724 C 710,616 800,472 960,432 C 1100,392 1140,424 1260,358 C 1360,296 1420,214 1450,172',
];

const RIDGE_PATH = 'M -50,560 C 100,500 240,520 360,440 C 500,346 590,224 710,190 C 850,148 960,182 1080,116 C 1200,54 1300,-10 1450,-40';

function ContourField({ opacity = 0.5 }) {
  return (
    <svg
      viewBox="0 0 1400 800"
      preserveAspectRatio="none"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity }}
    >
      <defs>
        <linearGradient id="contourFade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#5eead4" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.15" />
        </linearGradient>
      </defs>
      <g style={{ animation: 'contour-drift 40s linear infinite alternate' }}>
        <path d={RIDGE_PATH} fill="none" stroke="url(#contourFade)" strokeWidth="1.2" opacity="0.55" />
        {CONTOUR_PATHS.map((d, i) => (
          <path key={i} d={d} fill="none" stroke="url(#contourFade)" strokeWidth="1" opacity={0.75 - i * 0.11} />
        ))}
      </g>
    </svg>
  );
}

function StatTile({ value, label, sub, accent }) {
  return (
    <motion.div
      variants={cardItem}
      whileHover={{ y: -2 }}
      style={{ textAlign: 'left', padding: '4px 0' }}
    >
      <div className="mono-label" style={{ fontSize: 10.5, color: '#5b7690', marginBottom: 8 }}>{label}</div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 28, fontWeight: 700, color: accent, lineHeight: 1, marginBottom: 6 }}>
        {value}
      </div>
      <div style={{ fontSize: 12.5, color: '#8ea3ba' }}>{sub}</div>
    </motion.div>
  );
}

function FeatureCard({ icon: Icon, title, desc, badge }) {
  return (
    <motion.div
      variants={cardItem}
      whileHover={{
        y: -6,
        borderColor: 'rgba(94,234,212,0.35)',
        boxShadow: '0 12px 32px rgba(56,189,248,0.12)',
      }}
      transition={springSoft}
      style={{
        padding: '18px 16px',
        borderRadius: 14,
        background: 'rgba(12,24,38,0.55)',
        border: '1px solid rgba(103,232,249,0.12)',
        cursor: 'default',
        position: 'relative',
      }}
    >
      {badge && (
        <span
          className="mono-label"
          style={{
            position: 'absolute',
            top: 12,
            right: 12,
            fontSize: 9,
            fontWeight: 700,
            letterSpacing: 0.6,
            color: '#5eead4',
            background: 'rgba(94,234,212,0.1)',
            border: '1px solid rgba(94,234,212,0.22)',
            padding: '3px 7px',
            borderRadius: 999,
          }}
        >
          {badge}
        </span>
      )}
      <motion.div
        whileHover={{ rotate: [0, -6, 6, 0], scale: 1.06 }}
        transition={{ duration: 0.45 }}
        style={{
          width: 36, height: 36, borderRadius: 10, marginBottom: 12,
          background: 'rgba(94,234,212,0.1)', border: '1px solid rgba(94,234,212,0.2)',
          display: 'flex', alignItems: 'center', justifyContent: 'center'
        }}
      >
        <Icon size={17} color="#5eead4" />
      </motion.div>
      <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 14, color: '#eaf4f8', marginBottom: 6, paddingRight: badge ? 48 : 0 }}>
        {title}
      </div>
      <div style={{ fontSize: 12.5, color: '#8ea3ba', lineHeight: 1.5 }}>
        {desc}
      </div>
    </motion.div>
  );
}

const FEATURES = [
  {
    icon: IconSatellite,
    title: 'Multi-Source Detection',
    badge: 'CASCADE',
    desc: 'GEE Sentinel-2 → Planetary Computer → Sentinel-1 SAR → known-lakes inventory when clouds or sensors fail',
  },
  {
    icon: IconPulseDot,
    title: 'Flood Monitoring',
    badge: 'S2 + SAR',
    desc: 'Early-warning scores from area, growth (optical then SAR), elevation, glaciers & downstream population',
  },
  {
    icon: IconGlobe,
    title: 'GLOF Basins',
    desc: 'Drainage corridors, storage nodes, outburst volume and basin-center NDWI / RGB / SAR views',
  },
  {
    icon: IconShield,
    title: 'Hybrid Historical',
    badge: '2015–2025',
    desc: 'Dual-sensor area series: Sentinel-2 NDWI with Sentinel-1 SAR fill for cloudy monsoon summers',
  },
  {
    icon: IconInfo,
    title: 'Population Exposure',
    desc: 'WorldPop danger & warning zones with interactive lake limits (5 / 10 / 15) prioritising High risk',
  },
  {
    icon: IconMountain,
    title: 'Find Lake & Assessment',
    desc: 'Name search auto-fills coords plus on-demand NDWI, true-color and all-weather SAR for risk profiles',
  },
];

const SHOWCASE_CAPABILITIES = [
  {
    icon: IconCube3D,
    title: '3D Terrain & Lake Twin',
    badge: 'MAPLIBRE · ARCGIS',
    desc: 'Interactive 3D Karakoram terrain with extruded glacial lake columns, camera presets & ArcGIS layers',
  },
  {
    icon: IconFlask,
    title: 'KASH-GLOF v1 Research Model',
    badge: '7-PAPER ENSEMBLE',
    desc: 'Deterministic geomorphic susceptibility S_geo & composite hazard H_KASH with plain-language guidance',
  },
  {
    icon: IconSatellite,
    title: 'GEE Satellite Lab & Swipe',
    badge: 'ΔNDWI · ROI SCANNER',
    desc: 'Streamed Earth Engine raster overlays, dual-date temporal swipe & bounding-box lake vectorizer',
  },
  {
    icon: IconGlobe,
    title: 'ArcGIS Pro Spatial Layers',
    badge: 'KDE · Gi* HOTSPOTS',
    desc: 'Pre-computed ArcPy hazard density contours, Getis-Ord Gi* hotspots & district choropleth analytics',
  },
  {
    icon: IconPulseDot,
    title: 'Dam-Breach Simulator',
    badge: 'FROEHLICH · COSTA',
    desc: '0–240 min kinematic flood-wave player, outburst hydrograph Q(t), stage rise & downstream node ETAs',
  },
  {
    icon: IconShield,
    title: 'Sensitivity & Comparison',
    badge: 'MONTE CARLO · SSP',
    desc: 'N=500 uncertainty (P10/P50/P90), +1.5/+3.0°C SSP scenarios, multi-lake radar & domino cascade',
  },
];

const WORKSPACE_MODULES = [
  '01 · Sentinel Command',
  '02 · 3D Terrain Twin',
  '03 · Satellite Lab',
  '04 · Lake Registry',
  '05 · Breach Simulator',
  '06 · Trigger Watch',
  '07 · Basin Cascade',
  '08 · KASH-GLOF Lab',
  '09 · QGIS & OGC Hub',
];

export default function LandingPage({ onLaunch, onEnter, stats, telemetry }) {
  const prefersReduced = useReducedMotion();
  const handleEnter = onLaunch || onEnter || (() => {});
  const resolvedStats = stats || telemetry || {};
  const edgePad = 'clamp(16px, 4vw, 56px)';

  return (
    <motion.div
      initial={prefersReduced ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: prefersReduced ? 0 : 0.5 }}
      style={{
        minHeight: '100vh',
        background: 'var(--void, #060b13)',
        color: 'var(--text-hi, #eaf4f8)',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: 'var(--font-body)',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Ambient radial glow */}
      <motion.div
        animate={
          prefersReduced
            ? undefined
            : {
                opacity: [0.75, 1, 0.75],
                scale: [1, 1.03, 1],
              }
        }
        transition={{ duration: 8, repeat: Infinity, ease: 'easeInOut' }}
        style={{
          position: 'absolute', inset: 0, pointerEvents: 'none',
          background: 'radial-gradient(ellipse 60% 45% at 85% 8%, rgba(56,189,248,0.14) 0%, transparent 60%), radial-gradient(ellipse 50% 40% at 8% 92%, rgba(94,234,212,0.10) 0%, transparent 60%)',
        }}
      />

      <ContourField opacity={0.55} />

      {/* Fine grid overlay */}
      <div style={{
        position: 'absolute', inset: 0, pointerEvents: 'none', opacity: 0.35,
        backgroundImage: 'linear-gradient(rgba(103,232,249,0.05) 1px, transparent 1px), linear-gradient(90deg, rgba(103,232,249,0.05) 1px, transparent 1px)',
        backgroundSize: '46px 46px',
        maskImage: 'radial-gradient(ellipse 70% 60% at 50% 20%, black 20%, transparent 75%)',
      }} />

      {/* Telemetry ticker */}
      <motion.div
        initial={prefersReduced ? false : { y: -20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: prefersReduced ? 0 : 0.45, ease: easeOut }}
        className="mono-label"
        style={{
          position: 'relative', zIndex: 10, display: 'flex', alignItems: 'center', gap: 10,
          padding: `9px ${edgePad}`, fontSize: 10.5, color: '#5b7690',
          borderBottom: '1px solid var(--line, rgba(103,232,249,0.12))',
          background: 'rgba(6,11,19,0.6)',
          flexWrap: 'wrap',
        }}
      >
        <motion.span
          animate={{ scale: [1, 1.2, 1], opacity: [1, 0.7, 1] }}
          transition={{ duration: 1.8, repeat: Infinity }}
          style={{ display: 'inline-flex' }}
        >
          <IconPulseDot color="#2dd48e" />
        </motion.span>
        <span style={{ color: '#2dd48e' }}>OPERATIONAL</span>
        <span style={{ opacity: 0.4 }}>·</span>
        <span>GLOF RISK INTELLIGENCE</span>
        <span style={{ opacity: 0.4 }}>·</span>
        <span>3D ARCGIS + MAPLIBRE TWIN</span>
        <span style={{ opacity: 0.4 }}>·</span>
        <span>KASH-GLOF v1 · GEE SENTINEL LAB</span>
        <span style={{ opacity: 0.4 }}>·</span>
        <span>GILGIT-BALTISTAN</span>
      </motion.div>

      {/* Navbar */}
      <motion.header
        initial={prefersReduced ? false : { y: -16, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: prefersReduced ? 0 : 0.5, delay: prefersReduced ? 0 : 0.08, ease: easeOut }}
        style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          padding: `20px ${edgePad}`, position: 'relative', zIndex: 10, gap: 12, flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <motion.div
            whileHover={{ rotate: 8, scale: 1.06 }}
            transition={springSnappy}
            className="hud-frame"
            style={{
              width: 44, height: 44, borderRadius: 12,
              background: 'linear-gradient(135deg, #101d2c, #0c1826)',
              border: '1px solid var(--line, rgba(103,232,249,0.14))',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}
          >
            <IconMountain size={21} color="#5eead4" />
          </motion.div>
          <div>
            <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 17, letterSpacing: '-0.01em' }}>GLOF Portal</div>
            <div className="mono-label" style={{ fontSize: 10, color: '#5eead4' }}>PNDDT · Disaster Digital Twin</div>
          </div>
        </div>

        <motion.button
          type="button"
          onClick={handleEnter}
          className="btn-3d"
          whileHover={{ scale: 1.04, borderColor: 'rgba(94,234,212,0.45)' }}
          whileTap={{ scale: 0.97 }}
          style={{
            background: 'transparent', color: '#eaf4f8',
            border: '1px solid var(--line, rgba(103,232,249,0.14))',
            padding: '11px 26px', borderRadius: 999, fontWeight: 600, fontSize: 13.5,
            cursor: 'pointer', fontFamily: 'var(--font-display)',
          }}
        >
          Enter Portal →
        </motion.button>
      </motion.header>

      {/* Hero */}
      <main style={{
        flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center',
        padding: `20px ${edgePad} 48px`, maxWidth: 1180, margin: '0 auto', width: '100%',
        position: 'relative', zIndex: 10,
      }}>
        <motion.div
          variants={staggerContainer}
          initial={prefersReduced ? false : 'hidden'}
          animate="show"
        >
          <motion.div
            variants={fadeUp}
            className="mono-label"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 8,
              color: '#5eead4', fontSize: 11.5, marginBottom: 28, width: 'fit-content',
            }}
          >
            <IconGlobe size={13} color="#5eead4" />
            Gilgit-Baltistan · Multi-Sensor Operational Coverage
          </motion.div>

          <motion.h1
            variants={fadeUp}
            style={{
              fontFamily: 'var(--font-display)', fontSize: 'clamp(36px, 5.4vw, 60px)',
              fontWeight: 700, lineHeight: 1.08, margin: '0 0 22px', letterSpacing: '-0.025em',
              maxWidth: 860,
            }}
          >
            Every glacial lake,<br />
            watched before it{' '}
            <span style={{
              background: 'linear-gradient(90deg, #5eead4, #38bdf8)',
              WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent',
            }}>
              breaks the valley.
            </span>
          </motion.h1>

          <motion.p
            variants={fadeUp}
            style={{
              fontSize: 16.5, color: '#8ea3ba', maxWidth: 660, lineHeight: 1.7, marginBottom: 36,
            }}
          >
            Operational GLOF intelligence for Northern Pakistan — 3D mountain terrain twin,
            multi-source optical + SAR satellite workbench, peer-reviewed KASH-GLOF v1 hazard modeling,
            ArcGIS Pro spatial layers, hydraulic dam-breach simulation, and Monte Carlo SSP sensitivity.
          </motion.p>

          <motion.div
            variants={fadeUp}
            style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 48, flexWrap: 'wrap' }}
          >
            <motion.button
              type="button"
              onClick={handleEnter}
              className="btn-3d"
              whileHover={{
                scale: 1.04,
                boxShadow: '0 12px 40px rgba(94,234,212,0.4)',
              }}
              whileTap={{ scale: 0.97 }}
              style={{
                background: 'linear-gradient(135deg, #5eead4, #38bdf8)', color: '#06131a',
                border: 'none', padding: '15px 32px', borderRadius: 12, fontWeight: 700,
                fontSize: 15, cursor: 'pointer', fontFamily: 'var(--font-display)',
                boxShadow: '0 8px 32px rgba(94,234,212,0.28)',
              }}
            >
              Launch Command Dashboard →
            </motion.button>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, color: '#5b7690', fontSize: 13 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <IconSatellite size={16} color="#5b7690" />
                GEE · Sentinel-2 · Sentinel-1 SAR · Planetary Computer
              </div>
              <div style={{ fontSize: 11.5, color: '#5b7690', paddingLeft: 25, opacity: 0.85 }}>
                Breach physics · GloFAS · USGS seismic · WorldPop · Flood board
              </div>
            </div>
          </motion.div>

          {/* Pipeline strip */}
          <motion.div
            variants={fadeUp}
            className="mono-label"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 8,
              marginBottom: 28,
              maxWidth: 960,
              fontSize: 10.5,
              color: '#8ea3ba',
            }}
          >
            <span style={{ color: '#5b7690', marginRight: 4 }}>DETECTION PIPELINE</span>
            {[
              { t: '1 · GEE S2', c: '#5eead4' },
              { t: '2 · MPC S2', c: '#38bdf8' },
              { t: '3 · S1 SAR', c: '#fbbf24' },
              { t: '4 · Inventory', c: '#8ea3ba' },
            ].map((step, i) => (
              <span key={step.t} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                {i > 0 && <span style={{ opacity: 0.35 }}>→</span>}
                <span
                  style={{
                    padding: '5px 10px',
                    borderRadius: 8,
                    border: `1px solid ${step.c}44`,
                    background: `${step.c}12`,
                    color: step.c,
                    fontWeight: 700,
                  }}
                >
                  {step.t}
                </span>
              </span>
            ))}
          </motion.div>

          {/* Core capabilities */}
          <motion.div
            variants={staggerContainer}
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 12,
              marginBottom: 24,
              maxWidth: 960,
            }}
          >
            {FEATURES.map((f) => (
              <FeatureCard
                key={f.title}
                icon={f.icon}
                title={f.title}
                desc={f.desc}
                badge={f.badge}
              />
            ))}
          </motion.div>

          {/* Digital Twin & Hazard Intelligence Showcase */}
          <motion.div variants={fadeUp} style={{ maxWidth: 960, marginBottom: 36 }}>
            <div
              className="mono-label"
              style={{ fontSize: 10.5, color: '#38bdf8', marginBottom: 10, fontWeight: 700 }}
            >
              DIGITAL TWIN &amp; HAZARD INTELLIGENCE
            </div>
            <motion.div
              variants={staggerContainer}
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                gap: 12,
              }}
            >
              {SHOWCASE_CAPABILITIES.map((cap) => (
                <FeatureCard
                  key={cap.title}
                  icon={cap.icon}
                  title={cap.title}
                  desc={cap.desc}
                  badge={cap.badge}
                />
              ))}
            </motion.div>
          </motion.div>

          {/* 9 Single-Purpose Workspaces Pill Strip */}
          <motion.div
            variants={fadeUp}
            className="mono-label"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 8,
              marginBottom: 24,
              maxWidth: 960,
              fontSize: 10,
              color: '#8ea3ba',
            }}
          >
            <span style={{ color: '#5b7690', marginRight: 4 }}>9 WORKSPACES</span>
            {WORKSPACE_MODULES.map((mod) => (
              <span
                key={mod}
                style={{
                  padding: '5px 10px',
                  borderRadius: 999,
                  border: '1px solid rgba(103,232,249,0.18)',
                  background: 'rgba(12,24,38,0.6)',
                  color: '#cbd5e1',
                  fontWeight: 600,
                }}
              >
                {mod}
              </span>
            ))}
          </motion.div>

          {/* Telemetry panel */}
          <motion.div
            variants={fadeUp}
            className="hud-frame"
            whileHover={{ borderColor: 'rgba(94,234,212,0.28)' }}
            style={{
              display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 24,
              padding: '28px 32px', background: 'rgba(12,24,38,0.7)', backdropFilter: 'blur(14px)',
              border: '1px solid var(--line, rgba(103,232,249,0.14))', borderRadius: 16, maxWidth: 960,
            }}
          >
            <StatTile value={resolvedStats.tabs || '9'} label="Focused Tabs" sub="Single-purpose views" accent="#5eead4" />
            <StatTile value={resolvedStats.twin || '3D'} label="Terrain Twin" sub="MapLibre + ArcGIS" accent="#38bdf8" />
            <StatTile value={resolvedStats.model || 'KASH'} label="GLOF Model" sub="7-paper hazard index" accent="#fbbf24" />
            <StatTile value={resolvedStats.cascade || '4×'} label="Sensor Cascade" sub="GEE · MPC · SAR · DB" accent="#5eead4" />
            <StatTile value={resolvedStats.popLimits || '5–15'} label="Pop. Limits" sub="WorldPop exposure scan" accent="#f0433a" />
            <StatTile value={resolvedStats.coverage || 'GB'} label="Coverage" sub="Gilgit-Baltistan focus" accent="#38bdf8" />
          </motion.div>
        </motion.div>
      </main>

      {/* Footer */}
      <motion.footer
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.6, duration: 0.5 }}
        style={{
          padding: `16px ${edgePad}`, borderTop: '1px solid var(--line, rgba(103,232,249,0.12))',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          fontSize: 12.5, color: '#5b7690', position: 'relative', zIndex: 10, flexWrap: 'wrap', gap: 10,
        }}
      >
        <div className="mono-label" style={{ fontWeight: 600 }}>GLOF PORTAL</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <motion.span
            animate={{ opacity: [1, 0.4, 1] }}
            transition={{ duration: 2, repeat: Infinity }}
            style={{ display: 'inline-flex' }}
          >
            <IconPulseDot color="#2dd48e" />
          </motion.span>
          System Operational · Optical + SAR Ready
        </div>
      </motion.footer>
    </motion.div>
  );
}
