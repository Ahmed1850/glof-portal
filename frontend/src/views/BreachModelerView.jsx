import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import BreachSimulatorPanel from '../components/BreachSimulatorPanel';
import MapView from '../components/MapView';
import { fetchFloodCorridor, fetchGeeExposure, fetchLakeExposure, isAbortError } from '../api';

const CATEGORY_FILTERS = [
  { id: 'all', label: 'All Assets' },
  { id: 'road', label: 'Roads' },
  { id: 'bridge', label: 'Bridges' },
  { id: 'village', label: 'Villages' },
];

const SEVERITY_COLORS = {
  Critical: '#f0433a',
  Warning: '#f5a524',
  Watch: '#38bdf8',
  Low: '#2dd48e',
};

export default function BreachModelerView({
  lakes = [],
  selectedLakeId,
  setSelectedLakeId,
  selectedLake,
  onOpenLakeDetails,
  pal,
  cardStyle,
  sectionTitle,
  eyebrow,
  calculateRisk,
}) {
  const [selectedRisk, setSelectedRisk] = useState('All');
  const [corridorData, setCorridorData] = useState(null);
  const [exposureData, setExposureData] = useState(null);
  const [exposureLoading, setExposureLoading] = useState(false);
  const [exposureError, setExposureError] = useState(null);
  const [categoryFilter, setCategoryFilter] = useState('all');

  const [breachParams, setBreachParams] = useState({ dam_type: 'moraine', breach_fraction: 0.75 });
  const [breachData, setBreachData] = useState(null);
  const [simTimeMin, setSimTimeMin] = useState(0);
  const [simPlaying, setSimPlaying] = useState(false);

  // WorldPop Regional Population Exposure Scan
  const [populationRisk, setPopulationRisk] = useState('All');
  const [popExposureData, setPopExposureData] = useState({});
  const [popExposureLoading, setPopExposureLoading] = useState(false);
  const [exposureLimit, setExposureLimit] = useState(10);
  const [exposureProgress, setExposureProgress] = useState(null);
  const [exposureMeta, setExposureMeta] = useState(null);

  // Fetch flood corridor when selectedLakeId changes
  useEffect(() => {
    if (!selectedLakeId) return undefined;
    const controller = new AbortController();
    fetchFloodCorridor(selectedLakeId, { signal: controller.signal })
      .then((data) => setCorridorData(data))
      .catch((err) => {
        if (!isAbortError(err)) setCorridorData(null);
      });
    return () => controller.abort();
  }, [selectedLakeId]);

  // Fetch vulnerable roads, bridges, and villages exposure
  useEffect(() => {
    if (!selectedLakeId) return undefined;
    const controller = new AbortController();
    setExposureLoading(true);
    setExposureError(null);

    fetchLakeExposure(selectedLakeId, breachParams, { signal: controller.signal })
      .then((data) => setExposureData(data))
      .catch((err) => {
        if (isAbortError(err)) return;
        setExposureError(err?.detail || err?.message || 'Failed to compute infrastructure exposure');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setExposureLoading(false);
        }
      });

    return () => controller.abort();
  }, [selectedLakeId, breachParams]);

  const handleSimulationData = useCallback((data) => {
    setBreachData(data);
    const p = data?.params;
    if (p?.dam_type && p?.breach_fraction != null) {
      setBreachParams((prev) => {
        if (
          prev.dam_type === p.dam_type &&
          Math.abs(Number(prev.breach_fraction) - Number(p.breach_fraction)) < 0.001
        ) {
          return prev;
        }
        return { dam_type: p.dam_type, breach_fraction: Number(p.breach_fraction) };
      });
    }
  }, []);

  const allExposureRows = useMemo(() => {
    if (!exposureData) return [];
    return [
      ...(exposureData.roads || []),
      ...(exposureData.bridges || []),
      ...(exposureData.villages || []),
    ];
  }, [exposureData]);

  const filteredRows = useMemo(() => {
    if (categoryFilter === 'all') return allExposureRows;
    return allExposureRows.filter((item) => item.category === categoryFilter);
  }, [allExposureRows, categoryFilter]);

  const summary = exposureData?.summary || {};
  const downstreamNodes = breachData?.downstream_nodes || [];

  const fetchExposureForLakes = async (lakesList, limitOverride) => {
    const limit = Number(limitOverride ?? exposureLimit) || 10;
    setPopExposureLoading(true);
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
      setPopExposureData({ ...results });
    }
    setExposureMeta({
      limit,
      analysed: targets.length,
      eligible: eligible.length,
      high: highCount,
      medium: targets.length - highCount,
      names: targets.map((l) => l.name),
    });
    setPopExposureLoading(false);
    setExposureProgress(null);
  };

  const topExposureData = lakes
    .filter((l) => popExposureData[l.id])
    .sort((a, b) => (popExposureData[b.id]?.danger_population || 0) - (popExposureData[a.id]?.danger_population || 0))
    .slice(0, 5)
    .map((l) => ({
      name: l.name.length > 14 ? `${l.name.slice(0, 12)}…` : l.name,
      danger: popExposureData[l.id]?.danger_population || 0,
      warning: popExposureData[l.id]?.warning_population || 0,
    }));

  const totalDangerPop = Object.values(popExposureData).reduce((s, e) => s + (e.danger_population || 0), 0);
  const totalWarningPop = Object.values(popExposureData).reduce((s, e) => s + (e.warning_population || 0), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* Synchronized Lake Control Bar */}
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
          <div style={eyebrow}>Hydrological Breach &amp; Inundation Scenario</div>
          <h3 style={sectionTitle}>
            {selectedLake?.name || 'Select Glacial Lake'} · Dam-Breach &amp; Exposure Twin
          </h3>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <select
            aria-label="Select glacial lake for breach modeling"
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
          {exposureData?.basin_name && (
            <span
              className="mono-label"
              style={{
                padding: '6px 12px',
                borderRadius: 999,
                background: 'rgba(56,189,248,0.12)',
                border: '1px solid rgba(56,189,248,0.3)',
                color: pal.signal,
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              {exposureData.basin_name}
            </span>
          )}
        </div>
      </div>

      {/* Docked Breach Simulator Panel */}
      <BreachSimulatorPanel
        lake={selectedLake}
        corridorData={corridorData}
        simTimeMin={simTimeMin}
        onTimeChange={setSimTimeMin}
        isPlaying={simPlaying}
        onPlayingChange={setSimPlaying}
        onSimulationData={handleSimulationData}
      />

      {/* Settlement Arrival ETAs Strip (from Breach Simulator nodes) */}
      {downstreamNodes.length > 0 && (
        <div style={{ ...cardStyle, padding: 20 }}>
          <div style={eyebrow}>Wavefront Propagation</div>
          <h3 style={{ ...sectionTitle, fontSize: 16, marginBottom: 12 }}>
            Downstream Settlement Arrival ETAs
          </h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
            {downstreamNodes.map((node, i) => {
              const sevColor = SEVERITY_COLORS[node.severity] || pal.signal;
              return (
                <div
                  key={`${node.name}-${i}`}
                  style={{
                    padding: '12px 14px',
                    borderRadius: 12,
                    background: pal.panelAlt,
                    border: `1px solid ${pal.border}`,
                    borderLeft: `4px solid ${sevColor}`,
                  }}
                >
                  <div style={{ fontWeight: 700, color: pal.hi, fontSize: 13.5 }}>{node.name}</div>
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5, color: sevColor, fontWeight: 700, marginTop: 4 }}>
                    ETA {node.eta_min} min · +{node.stage_rise_m} m
                  </div>
                  <div style={{ fontSize: 11.5, color: pal.mid, marginTop: 2 }}>
                    {node.distance_km} km · {Number(node.attenuated_q_m3s || 0).toLocaleString()} m³/s
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Inundation & OGC Raster Map */}
      <div style={{ ...cardStyle, padding: 22 }}>
        <div style={{ marginBottom: 12 }}>
          <div style={eyebrow}>OGC Inundation, Bathymetry &amp; Exposure GIS</div>
          <h3 style={sectionTitle}>Inundation Zones &amp; Vulnerable Infrastructure Map</h3>
        </div>
        <MapView
          selectedRisk={selectedRisk}
          setSelectedRisk={setSelectedRisk}
          lakes={lakes}
          setSelectedLake={onOpenLakeDetails}
          onLakeFocus={(lake) => lake?.id && setSelectedLakeId(lake.id)}
          loading={false}
          mapHeight="480px"
          resizeTrigger="breach"
          defaultOgcLayers={{ inundation_zones: true, bathymetry: false, satellite_basemap: false }}
          showOgcQuickBar={true}
          exposureData={exposureData}
          externalCorridorData={corridorData}
          externalSimTimeMin={simTimeMin}
          externalBreachData={breachData}
          externalShowBreachSim={true}
        />
      </div>

      {/* Vulnerable Infrastructure Exposure Summary & Table */}
      <div style={{ ...cardStyle, padding: 22 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            marginBottom: 16,
          }}
        >
          <div>
            <div style={eyebrow}>Downstream Asset Exposure</div>
            <h3 style={sectionTitle}>
              Vulnerable Roads, Bridges &amp; Villages
              {exposureLoading ? ' · Calculating…' : ''}
            </h3>
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {CATEGORY_FILTERS.map((cat) => {
              const active = categoryFilter === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setCategoryFilter(cat.id)}
                  className="btn-3d"
                  style={{
                    padding: '7px 13px',
                    borderRadius: 8,
                    border: active ? '1px solid #5eead4' : `1px solid ${pal.border}`,
                    background: active ? 'rgba(94,234,212,0.16)' : pal.panelAlt,
                    color: active ? '#5eead4' : pal.mid,
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        </div>

        {exposureError && (
          <div
            role="alert"
            style={{
              marginBottom: 14,
              padding: '10px 14px',
              borderRadius: 10,
              background: 'rgba(240,67,58,0.12)',
              border: '1px solid rgba(240,67,58,0.35)',
              color: '#fca5a5',
              fontSize: 13,
            }}
          >
            {exposureError}
          </div>
        )}

        {/* Summary KPI Cards */}
        <div className="grid-4" style={{ marginBottom: 18 }}>
          <div style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>Roads Exposed</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: '#f5a524' }}>
              {summary.roads_count ?? (exposureData?.roads?.length || 0)}
            </div>
          </div>
          <div style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>Bridges Exposed</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: '#38bdf8' }}>
              {summary.bridges_count ?? (exposureData?.bridges?.length || 0)}
            </div>
          </div>
          <div style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>Villages at Risk</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: '#f0433a' }}>
              {summary.villages_count ?? (exposureData?.villages?.length || 0)}
            </div>
          </div>
          <div style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>Population at Risk</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: pal.accent }}>
              {Number(summary.estimated_population_at_risk || 0).toLocaleString()}
            </div>
          </div>
        </div>

        {/* Exposure Table */}
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: pal.panelAlt }}>
                {['Asset Name', 'Category', 'Distance (km)', 'ETA (min)', 'Stage Rise (+m)', 'Attenuated Q (m³/s)', 'Severity'].map((h) => (
                  <th key={h} className="mono-label" style={{ padding: '11px 12px', fontSize: 10.5, color: pal.mid, textAlign: 'left' }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: 32, textAlign: 'center', color: pal.mid }}>
                    {exposureLoading ? 'Loading exposure corridor…' : 'No exposed assets in selected filter'}
                  </td>
                </tr>
              ) : (
                filteredRows.map((item, idx) => {
                  const sevColor = SEVERITY_COLORS[item.severity] || pal.signal;
                  const catLabel =
                    item.category === 'road' ? 'Road' : item.category === 'bridge' ? 'Bridge' : 'Village';
                  return (
                    <tr key={`${item.id || item.name}-${idx}`} style={{ borderBottom: `1px solid ${pal.border}` }}>
                      <td style={{ padding: '11px 12px', fontWeight: 700, color: pal.hi }}>
                        {item.name}
                        {item.population != null && (
                          <span style={{ display: 'block', fontSize: 11, fontWeight: 500, color: pal.mid }}>
                            Pop: {Number(item.population).toLocaleString()}
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '11px 12px', fontWeight: 700, color: pal.signal }}>{catLabel}</td>
                      <td style={{ padding: '11px 12px', fontFamily: 'var(--font-mono)', color: pal.mid }}>{item.distance_km} km</td>
                      <td style={{ padding: '11px 12px', fontFamily: 'var(--font-mono)', fontWeight: 700, color: pal.hi }}>{item.eta_min} min</td>
                      <td style={{ padding: '11px 12px', fontFamily: 'var(--font-mono)', color: '#f5a524' }}>+{item.stage_rise_m} m</td>
                      <td style={{ padding: '11px 12px', fontFamily: 'var(--font-mono)', color: pal.mid }}>
                        {Number(item.attenuated_q_m3s || 0).toLocaleString()} m³/s
                      </td>
                      <td style={{ padding: '11px 12px' }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '3px 10px',
                            borderRadius: 999,
                            fontSize: 11.5,
                            fontWeight: 700,
                            background: `${sevColor}18`,
                            color: sevColor,
                          }}
                        >
                          {item.severity}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* WorldPop Regional Population Exposure Scan */}
      <div style={{ ...cardStyle, padding: 22 }}>
        <div style={eyebrow}>WorldPop Scan Settings</div>
        <h3 style={{ ...sectionTitle, marginBottom: 12 }}>Population Exposure Scan</h3>
        <div className="grid-3" style={{ marginBottom: 16 }}>
          <div style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>Lakes Analysed</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: pal.signal }}>
              {Object.keys(popExposureData).length}
            </div>
          </div>
          <div style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>People in Danger Zones</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: '#f0433a' }}>
              {totalDangerPop.toLocaleString()}
            </div>
          </div>
          <div style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
            <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>People in Warning Zones</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: '#f5a524' }}>
              {totalWarningPop.toLocaleString()}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', marginBottom: 16 }}>
          <select
            aria-label="Exposure lake limit"
            value={exposureLimit}
            disabled={popExposureLoading}
            onChange={(e) => setExposureLimit(Number(e.target.value))}
            style={{
              padding: '9px 12px',
              borderRadius: 10,
              border: `1px solid ${pal.border}`,
              background: pal.panelAlt,
              color: pal.hi,
              fontWeight: 600,
            }}
          >
            <option value={5}>5 lakes</option>
            <option value={10}>10 lakes (default)</option>
            <option value={15}>15 lakes</option>
          </select>
          <button
            type="button"
            disabled={popExposureLoading || !lakes.length}
            onClick={() => fetchExposureForLakes(lakes, exposureLimit)}
            className="btn-3d"
            style={{
              padding: '10px 18px',
              borderRadius: 10,
              border: 'none',
              background: popExposureLoading ? '#94a3b8' : 'linear-gradient(135deg,#f0433a,#f5a524)',
              color: '#fff',
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            {popExposureLoading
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
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0c1826',
                  border: `1px solid ${pal.border}`,
                  borderRadius: 10,
                  color: '#eaf4f8',
                  fontSize: 12.5,
                }}
              />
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
            loading={false}
            showZones={true}
            mapHeight="420px"
            resizeTrigger="breach-exposure"
          />
        </div>
      </div>
    </div>
  );
}
