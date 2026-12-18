import { motion } from 'framer-motion';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import MapView from '../components/MapView';
import { cardItem, staggerContainer } from '../motion';

export default function CommandView({
  lakes = [],
  loading,
  selectedRisk,
  setSelectedRisk,
  selectedLakeId,
  setSelectedLakeId,
  dashboardWeather,
  onOpenLakeDetails,
  pendingCorridorTarget,
  onClearPendingCorridor,
  onNavigateTab,
  isDark,
  pal,
  cardStyle,
  sectionTitle,
  eyebrow,
  calculateRisk,
  RISK_COLOR,
  fmtWeather,
}) {
  const highRisk = lakes.filter((l) => calculateRisk(l.area_ha, l.risk_level) === 'High').length;
  const mediumRisk = lakes.filter((l) => calculateRisk(l.area_ha, l.risk_level) === 'Medium').length;
  const lowRisk = lakes.filter((l) => calculateRisk(l.area_ha, l.risk_level) === 'Low').length;
  const totalLakes = lakes.length;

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

  const priorityLakes = [...lakes]
    .sort((a, b) => (b.area_ha || 0) - (a.area_ha || 0))
    .slice(0, 4);

  const chartTooltipStyle = {
    backgroundColor: isDark ? '#0c1826' : '#ffffff',
    border: `1px solid ${pal.border}`,
    borderRadius: 10,
    color: pal.hi,
    fontSize: 13,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* Atmospheric Telemetry Strip */}
      <motion.div
        className="hud-frame"
        variants={cardItem}
        initial="hidden"
        animate="show"
        style={{ ...cardStyle, padding: '18px 22px' }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 14,
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div>
            <div style={eyebrow}>Atmospheric Telemetry</div>
            <h3 style={sectionTitle}>Gilgit-Baltistan Regional Basin</h3>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span className="mono-label" style={{ fontSize: 10.5, color: pal.lo }}>
              Synced · {dashboardWeather?.source || 'Weather'}
            </span>
            {onNavigateTab && (
              <button
                type="button"
                onClick={() => onNavigateTab('terrain3d')}
                className="btn-3d"
                style={{
                  padding: '6px 12px',
                  borderRadius: 9,
                  border: '1px solid rgba(94,234,212,0.35)',
                  background: 'rgba(94,234,212,0.12)',
                  color: pal.accent,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Open 3D Terrain Twin →
              </button>
            )}
          </div>
        </div>
        <div style={{ minHeight: 96 }}>
          {dashboardWeather ? (
            <div className="grid-4">
              {[
                { label: 'Temperature', value: fmtWeather(dashboardWeather.temperature_2m, '°C'), color: pal.signal },
                { label: 'Precipitation', value: fmtWeather(dashboardWeather.precipitation, ' mm'), color: pal.accent },
                { label: 'Humidity', value: fmtWeather(dashboardWeather.relative_humidity_2m, '%'), color: pal.signal },
                { label: 'Wind Speed', value: fmtWeather(dashboardWeather.wind_speed_10m, ' km/h'), color: pal.mid },
              ].map((item) => (
                <div
                  key={item.label}
                  style={{
                    textAlign: 'center',
                    padding: '14px 10px',
                    borderRadius: 12,
                    background: pal.panelAlt,
                    border: `1px solid ${pal.border}`,
                  }}
                >
                  <div className="mono-label" style={{ fontSize: 10, color: pal.mid, marginBottom: 6 }}>
                    {item.label}
                  </div>
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: 22, fontWeight: 700, color: item.color }}>
                    {item.value}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ color: pal.mid, padding: 8 }}>Loading weather telemetry…</div>
          )}
        </div>
      </motion.div>

      {/* 4 Risk KPI Filter Cards */}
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
            <div className="mono-label" style={{ fontSize: 10.5, color: pal.mid, marginBottom: 8 }}>
              {c.label}
            </div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 30, fontWeight: 700, color: c.color }}>
              {c.value}
            </div>
          </motion.button>
        ))}
      </motion.div>

      {/* Interactive 2D Geospatial Risk Map */}
      <div style={{ ...cardStyle, padding: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
          <div>
            <div style={eyebrow}>Geospatial Command Surface</div>
            <h3 style={sectionTitle}>Interactive Risk Map &amp; ArcGIS Pro Overlays</h3>
          </div>
          <span className="mono-label" style={{ fontSize: 10.5, color: pal.mid }}>
            District Choropleth · Spatial Query · Flood Routing
          </span>
        </div>
        <MapView
          selectedRisk={selectedRisk}
          setSelectedRisk={setSelectedRisk}
          lakes={lakes}
          setSelectedLake={onOpenLakeDetails}
          onLakeFocus={(lake) => lake?.id && setSelectedLakeId(lake.id)}
          loading={loading}
          resizeTrigger="command"
          externalCorridorTarget={pendingCorridorTarget}
          onExternalCorridorConsumed={onClearPendingCorridor}
        />
      </div>

      {/* Priority Lakes Quick Access Strip */}
      {priorityLakes.length > 0 && (
        <div style={{ ...cardStyle, padding: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
            <div>
              <div style={eyebrow}>Priority Targets</div>
              <h3 style={{ ...sectionTitle, fontSize: 16 }}>Largest Monitored Glacial Lakes</h3>
            </div>
            {onNavigateTab && (
              <button
                type="button"
                onClick={() => onNavigateTab('kash-glof')}
                style={{
                  padding: '6px 12px',
                  borderRadius: 8,
                  border: `1px solid ${pal.border}`,
                  background: pal.panelAlt,
                  color: pal.signal,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Inspect in KASH-GLOF Lab →
              </button>
            )}
          </div>
          <div className="grid-4">
            {priorityLakes.map((lk) => {
              const r = calculateRisk(lk.area_ha, lk.risk_level);
              const rc = RISK_COLOR[r] || pal.signal;
              const isSelected = String(selectedLakeId) === String(lk.id);
              return (
                <div
                  key={lk.id}
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    background: pal.panelAlt,
                    border: isSelected ? `1.5px solid ${pal.accent}` : `1px solid ${pal.border}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontWeight: 700, color: pal.hi, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {lk.name}
                    </span>
                    <span style={{ fontSize: 11, fontWeight: 700, color: rc }}>{r}</span>
                  </div>
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: pal.mid }}>
                    {lk.area_ha} ha · {lk.latitude?.toFixed(2)}°N, {lk.longitude?.toFixed(2)}°E
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedLakeId(lk.id);
                      onOpenLakeDetails?.(lk);
                    }}
                    className="btn-3d"
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: `1px solid ${pal.border}`,
                      background: pal.panel,
                      color: pal.accent,
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Open Dossier
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Regional Distribution & Ranking Analytics */}
      <div className="grid-2">
        <div style={{ ...cardStyle, padding: 22 }}>
          <div style={eyebrow}>Distribution</div>
          <h3 style={{ ...sectionTitle, marginBottom: 14 }}>Risk Distribution</h3>
          <ResponsiveContainer width="100%" height={240} minWidth={0}>
            <PieChart>
              <Pie
                data={riskPieData}
                cx="50%"
                cy="50%"
                innerRadius={56}
                outerRadius={88}
                paddingAngle={3}
                dataKey="value"
                isAnimationActive={false}
              >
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
          <ResponsiveContainer width="100%" height={240} minWidth={0}>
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
        <ResponsiveContainer width="100%" height={250} minWidth={0}>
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
    </div>
  );
}
