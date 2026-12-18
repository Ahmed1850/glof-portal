import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useToast } from '../components/ToastProvider';
import {
  API_BASE,
  fetchEarlyWarningJobStatus,
  fetchEarlyWarningMonitor,
  fetchLakeHydromet,
  fetchLakeTriggers,
  fetchRegionalTriggers,
  isAbortError,
  startEarlyWarningJob,
} from '../api';

const LEVEL_COLOR = {
  Critical: '#f0433a',
  Warning: '#f5a524',
  Watch: '#38bdf8',
  Normal: '#2dd48e',
};

const PRED_COLOR = {
  High: '#f0433a',
  Likely: '#f5a524',
  Possible: '#38bdf8',
  Unlikely: '#2dd48e',
};

const DEFAULT_THRESHOLDS = {
  water_level_m: { watch: 1.8, warning: 2.5, critical: 3.4, unit: 'm' },
  air_temp_c: { watch: 8.0, warning: 14.0, critical: 20.0, unit: '°C' },
  precipitation_mm: { watch: 15.0, warning: 35.0, critical: 60.0, unit: 'mm' },
};

function normalizeThresholdBand(raw, fallback) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const num = (val, def) => {
    const n = Number(val);
    return val != null && val !== '' && Number.isFinite(n) ? n : def;
  };
  return {
    watch: num(src.watch, fallback.watch),
    warning: num(src.warning, fallback.warning),
    critical: num(src.critical, fallback.critical),
    unit: typeof src.unit === 'string' && src.unit ? src.unit : fallback.unit,
  };
}

function mergeEwChunks(lakes, lastMeta, partial = false) {
  const counts = { Critical: 0, Warning: 0, Watch: 0, Normal: 0 };
  const prediction_counts = { High: 0, Likely: 0, Possible: 0, Unlikely: 0 };
  const order = { Critical: 0, Warning: 1, Watch: 2, Normal: 3 };
  const sorted = [...(lakes || [])].sort((a, b) => {
    const la = a?.early_warning?.level || 'Normal';
    const lb = b?.early_warning?.level || 'Normal';
    const d = (order[la] ?? 9) - (order[lb] ?? 9);
    if (d !== 0) return d;
    return (b?.early_warning?.score || 0) - (a?.early_warning?.score || 0);
  });
  for (const r of sorted) {
    const lvl = r?.early_warning?.level;
    if (lvl in counts) counts[lvl] += 1;
    const pl = r?.flood_prediction?.likelihood;
    if (pl in prediction_counts) prediction_counts[pl] += 1;
  }
  return {
    ...(lastMeta || {}),
    total: sorted.length,
    counts,
    prediction_counts,
    lakes: sorted,
    basins: lastMeta?.basins,
    use_gee: true,
    partial,
    chunked: true,
  };
}

export default function TriggerWatchView({
  lakes = [],
  selectedLakeId,
  setSelectedLakeId,
  selectedLake,
  onViewBasin,
  isDark,
  pal,
  cardStyle,
  sectionTitle,
  eyebrow,
  calculateRisk,
}) {
  const toast = useToast();

  const [hydrometData, setHydrometData] = useState(null);
  const [hydrometLoading, setHydrometLoading] = useState(false);
  const [hydrometError, setHydrometError] = useState(null);
  const [triggersData, setTriggersData] = useState(null);
  const [regionalSummary, setRegionalSummary] = useState(null);

  const [ewData, setEwData] = useState(null);
  const [ewLoading, setEwLoading] = useState(false);
  const [ewProgress, setEwProgress] = useState(null);
  const [ewUseGee, setEwUseGee] = useState(false);
  const [ewFilter, setEwFilter] = useState('All');
  const [ewSelected, setEwSelected] = useState(null);
  const ewAbortRef = useRef(null);

  useEffect(() => () => {
    ewAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchRegionalTriggers({ signal: controller.signal })
      .then((res) => setRegionalSummary(res))
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!selectedLakeId) return undefined;
    const controller = new AbortController();
    setHydrometLoading(true);
    setHydrometError(null);

    fetchLakeHydromet(selectedLakeId, { signal: controller.signal })
      .then((data) => setHydrometData(data))
      .catch((err) => {
        if (isAbortError(err)) return;
        setHydrometError(err?.detail || err?.message || 'Failed to load Hydro-Met telemetry');
      })
      .finally(() => {
        if (!controller.signal.aborted) setHydrometLoading(false);
      });

    fetchLakeTriggers(selectedLakeId, { signal: controller.signal })
      .then((data) => setTriggersData(data))
      .catch((err) => {
        if (!isAbortError(err)) setTriggersData(null);
      });

    return () => controller.abort();
  }, [selectedLakeId]);

  const fetchEarlyWarningBoard = async (useGee = ewUseGee) => {
    ewAbortRef.current?.abort();
    const controller = new AbortController();
    ewAbortRef.current = controller;
    const { signal } = controller;

    setEwLoading(true);
    setEwSelected(null);
    setEwProgress(null);
    let partialLakes = [];
    const sleep = (ms) =>
      new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        const timer = window.setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          window.clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });

    try {
      if (!useGee) {
        const data = await fetchEarlyWarningMonitor({ use_gee: 'false', limit: 46, offset: 0 }, { signal });
        if (signal.aborted) return;
        if (!data?.lakes) throw new Error('Invalid response from early-warning API');
        setEwData(data);
        return;
      }

      const start = await startEarlyWarningJob({ use_gee: 'true', limit: 46 }, { signal });
      if (signal.aborted) return;
      const jobId = start?.job_id;
      if (!jobId) throw new Error('Monitor job did not return job_id');
      const totalHint = start?.total || 46;
      setEwProgress({ done: start?.done || 0, total: totalHint, label: `GEE scan 0/${totalHint}` });

      for (let i = 0; i < 600; i += 1) {
        await sleep(i === 0 ? 800 : 2000);
        const snap = await fetchEarlyWarningJobStatus(jobId, { signal });
        if (signal.aborted) return;
        const done = snap.done || 0;
        const total = snap.total || totalHint;
        setEwProgress({ done, total, label: `GEE scan ${done}/${total}` });

        const board =
          snap.result ||
          (snap.lakes?.length
            ? mergeEwChunks(snap.lakes, { use_gee: true, gee: snap.gee }, snap.status === 'running')
            : null);
        if (board?.lakes?.length) {
          partialLakes = board.lakes;
          setEwData({ ...board, partial: snap.status === 'running', job_id: jobId });
        }
        if (snap.status === 'done') {
          if (snap.result?.lakes) setEwData({ ...snap.result, partial: false, job_id: jobId });
          setEwProgress(null);
          return;
        }
        if (snap.status === 'error') {
          throw new Error(snap.error || 'GEE monitor job failed');
        }
      }
      throw new Error('GEE scan timed out');
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      const msg = err?.detail || err?.message || 'Failed to load early warning scores';
      if (partialLakes.length) {
        setEwData(mergeEwChunks(partialLakes, null, true));
        toast.warning(`Partial scan kept: ${msg}`, { title: 'Early Warning' });
      } else {
        toast.error(`Flood Monitoring failed: ${msg}`, { title: 'Early Warning' });
        setEwData(null);
      }
    } finally {
      if (!signal.aborted) {
        setEwLoading(false);
        setEwProgress(null);
      }
    }
  };

  const chartTooltipStyle = {
    backgroundColor: isDark ? '#0c1826' : '#ffffff',
    border: `1px solid ${pal.border}`,
    borderRadius: 10,
    color: pal.hi,
    fontSize: 12.5,
  };

  const series = Array.isArray(hydrometData?.series) ? hydrometData.series : [];
  const rawThresholds =
    hydrometData?.thresholds && typeof hydrometData.thresholds === 'object' ? hydrometData.thresholds : {};
  const thresholds = {
    water_level_m: normalizeThresholdBand(rawThresholds.water_level_m, DEFAULT_THRESHOLDS.water_level_m),
    air_temp_c: normalizeThresholdBand(rawThresholds.air_temp_c, DEFAULT_THRESHOLDS.air_temp_c),
    precipitation_mm: normalizeThresholdBand(rawThresholds.precipitation_mm, DEFAULT_THRESHOLDS.precipitation_mm),
  };
  const current = hydrometData?.current && typeof hydrometData.current === 'object' ? hydrometData.current : {};

  const rawCounts = ewData?.counts && typeof ewData.counts === 'object' ? ewData.counts : {};
  const counts = {
    Critical: rawCounts.Critical ?? 0,
    Warning: rawCounts.Warning ?? 0,
    Watch: rawCounts.Watch ?? 0,
    Normal: rawCounts.Normal ?? 0,
  };
  const board = (Array.isArray(ewData?.lakes) ? ewData.lakes : []).filter(
    (row) => row && (ewFilter === 'All' || row?.early_warning?.level === ewFilter),
  );
  const selectedEw = ewSelected || board[0] || null;
  const ewInfo = selectedEw?.early_warning;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* Lake Selector & Station Telemetry Header */}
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
          <div style={eyebrow}>Hydro-Met Station &amp; Alert Threshold Bands</div>
          <h3 style={sectionTitle}>
            {hydrometData?.station_name || `${selectedLake?.name || 'Glacial Lake'} Telemetry Gauge`}
            {hydrometLoading ? ' · Syncing…' : ''}
          </h3>
          <div style={{ fontSize: 12, color: pal.mid, marginTop: 3 }}>
            Source: {hydrometData?.source || `${API_BASE || 'Same-origin'} Hydro-Met Bridge`}
            {regionalSummary?.regional_status ? ` · Regional Stress: ${regionalSummary.regional_status}` : ''}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <select
            aria-label="Select glacial lake for telemetry"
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
            {(Array.isArray(lakes) ? lakes : []).map((l) => (
              <option key={l.id} value={String(l.id)}>
                {l.name} ({l.area_ha} ha · {calculateRisk(l.area_ha, l.risk_level)})
              </option>
            ))}
          </select>

          {hydrometData?.trigger_level && (
            <span
              className="mono-label"
              style={{
                padding: '6px 12px',
                borderRadius: 999,
                background: `${LEVEL_COLOR[hydrometData.trigger_level] || pal.signal}22`,
                border: `1px solid ${LEVEL_COLOR[hydrometData.trigger_level] || pal.signal}55`,
                color: LEVEL_COLOR[hydrometData.trigger_level] || pal.signal,
                fontSize: 11,
                fontWeight: 700,
              }}
            >
              Status: {hydrometData.trigger_level} ({hydrometData.composite_trigger_score ?? '—'})
            </span>
          )}
        </div>
      </div>

      {hydrometError && (
        <div
          role="alert"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: 'rgba(240,67,58,0.12)',
            border: '1px solid rgba(240,67,58,0.35)',
            color: '#fca5a5',
            fontSize: 13,
          }}
        >
          {hydrometError}
        </div>
      )}

      {/* Current Hydro-Met Reading Strip + Threshold Band Legend */}
      <div className="grid-4">
        <div style={{ ...cardStyle, padding: 16 }}>
          <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
            Water Level
          </div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: '#38bdf8' }}>
            {current.water_level_m != null ? `${current.water_level_m} m` : '— m'}
          </div>
          <div style={{ fontSize: 11.5, color: pal.mid, marginTop: 4 }}>
            Watch {thresholds.water_level_m.watch}m · Warning {thresholds.water_level_m.warning}m · Critical{' '}
            {thresholds.water_level_m.critical}m
          </div>
        </div>

        <div style={{ ...cardStyle, padding: 16 }}>
          <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
            Air Temperature
          </div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: '#f5a524' }}>
            {current.air_temp_c != null ? `${current.air_temp_c} °C` : '— °C'}
          </div>
          <div style={{ fontSize: 11.5, color: pal.mid, marginTop: 4 }}>
            Watch {thresholds.air_temp_c.watch}°C · Warning {thresholds.air_temp_c.warning}°C · Critical{' '}
            {thresholds.air_temp_c.critical}°C
          </div>
        </div>

        <div style={{ ...cardStyle, padding: 16 }}>
          <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
            Precipitation
          </div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: '#5eead4' }}>
            {current.precipitation_mm != null ? `${current.precipitation_mm} mm` : '— mm'}
          </div>
          <div style={{ fontSize: 11.5, color: pal.mid, marginTop: 4 }}>
            Watch {thresholds.precipitation_mm.watch}mm · Warning {thresholds.precipitation_mm.warning}mm · Critical{' '}
            {thresholds.precipitation_mm.critical}mm
          </div>
        </div>

        <div style={{ ...cardStyle, padding: 16 }}>
          <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
            Alert Threshold Bands
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            <span style={{ padding: '3px 8px', borderRadius: 6, background: 'rgba(56,189,248,0.16)', color: '#38bdf8', fontSize: 11.5, fontWeight: 700 }}>
              Watch
            </span>
            <span style={{ padding: '3px 8px', borderRadius: 6, background: 'rgba(245,165,36,0.16)', color: '#f5a524', fontSize: 11.5, fontWeight: 700 }}>
              Warning
            </span>
            <span style={{ padding: '3px 8px', borderRadius: 6, background: 'rgba(240,67,58,0.16)', color: '#f0433a', fontSize: 11.5, fontWeight: 700 }}>
              Critical
            </span>
          </div>
        </div>
      </div>

      {/* 3 Separate Hydro-Met Recharts Charts with Alert Threshold Bands */}
      <div className="grid-3">
        <div style={{ ...cardStyle, padding: 18 }}>
          <div style={eyebrow}>Manning Stage-Discharge</div>
          <h4 style={{ ...sectionTitle, fontSize: 15.5, marginBottom: 10 }}>Water Level (m)</h4>
          <ResponsiveContainer width="100%" height={230} minWidth={0}>
            <AreaChart data={series} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={pal.border} />
              <XAxis dataKey="date" tick={{ fill: pal.mid, fontSize: 10.5 }} tickFormatter={(d) => String(d).slice(5)} />
              <YAxis
                tick={{ fill: pal.mid, fontSize: 11 }}
                unit=" m"
                domain={[0, (max) => Math.max(Number(max || 0) + 0.5, thresholds.water_level_m.critical + 0.5)]}
              />
              <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [`${v} m`, 'Water Level']} />
              <ReferenceArea y1={thresholds.water_level_m.watch} y2={thresholds.water_level_m.warning} fill="#38bdf8" fillOpacity={0.08} />
              <ReferenceArea y1={thresholds.water_level_m.warning} y2={thresholds.water_level_m.critical} fill="#f5a524" fillOpacity={0.1} />
              <ReferenceArea y1={thresholds.water_level_m.critical} y2={thresholds.water_level_m.critical + 2} fill="#f0433a" fillOpacity={0.1} />
              <ReferenceLine y={thresholds.water_level_m.watch} stroke="#38bdf8" strokeDasharray="4 4" label={{ value: 'Watch', fill: '#38bdf8', fontSize: 10 }} />
              <ReferenceLine y={thresholds.water_level_m.warning} stroke="#f5a524" strokeDasharray="4 4" label={{ value: 'Warning', fill: '#f5a524', fontSize: 10 }} />
              <ReferenceLine y={thresholds.water_level_m.critical} stroke="#f0433a" strokeDasharray="4 4" label={{ value: 'Critical', fill: '#f0433a', fontSize: 10 }} />
              <Area type="monotone" dataKey="water_level_m" name="Water Level (m)" stroke="#38bdf8" fill="rgba(56,189,248,0.22)" strokeWidth={2.2} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        <div style={{ ...cardStyle, padding: 18 }}>
          <div style={eyebrow}>Thermal Melt Stress</div>
          <h4 style={{ ...sectionTitle, fontSize: 15.5, marginBottom: 10 }}>Air Temperature (°C)</h4>
          <ResponsiveContainer width="100%" height={230} minWidth={0}>
            <LineChart data={series} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={pal.border} />
              <XAxis dataKey="date" tick={{ fill: pal.mid, fontSize: 10.5 }} tickFormatter={(d) => String(d).slice(5)} />
              <YAxis
                tick={{ fill: pal.mid, fontSize: 11 }}
                unit="°C"
                domain={['auto', (max) => Math.max(Number(max || 0) + 2, thresholds.air_temp_c.critical + 2)]}
              />
              <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [`${v} °C`, 'Air Temp']} />
              <ReferenceArea y1={thresholds.air_temp_c.watch} y2={thresholds.air_temp_c.warning} fill="#38bdf8" fillOpacity={0.07} />
              <ReferenceArea y1={thresholds.air_temp_c.warning} y2={thresholds.air_temp_c.critical} fill="#f5a524" fillOpacity={0.1} />
              <ReferenceLine y={thresholds.air_temp_c.watch} stroke="#38bdf8" strokeDasharray="4 4" label={{ value: 'Watch', fill: '#38bdf8', fontSize: 10 }} />
              <ReferenceLine y={thresholds.air_temp_c.warning} stroke="#f5a524" strokeDasharray="4 4" label={{ value: 'Warning', fill: '#f5a524', fontSize: 10 }} />
              <ReferenceLine y={thresholds.air_temp_c.critical} stroke="#f0433a" strokeDasharray="4 4" label={{ value: 'Critical', fill: '#f0433a', fontSize: 10 }} />
              <Line type="monotone" dataKey="air_temp_c" name="Air Temp (°C)" stroke="#f5a524" strokeWidth={2.4} dot={{ r: 2.5 }} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>

        <div style={{ ...cardStyle, padding: 18 }}>
          <div style={eyebrow}>Catchment Rainfall / Snowmelt</div>
          <h4 style={{ ...sectionTitle, fontSize: 15.5, marginBottom: 10 }}>Precipitation (mm)</h4>
          <ResponsiveContainer width="100%" height={230} minWidth={0}>
            <BarChart data={series} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={pal.border} />
              <XAxis dataKey="date" tick={{ fill: pal.mid, fontSize: 10.5 }} tickFormatter={(d) => String(d).slice(5)} />
              <YAxis
                tick={{ fill: pal.mid, fontSize: 11 }}
                unit=" mm"
                domain={[0, (max) => Math.max(Number(max || 0) + 5, thresholds.precipitation_mm.critical + 5)]}
              />
              <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [`${v} mm`, 'Precipitation']} />
              <ReferenceArea y1={thresholds.precipitation_mm.watch} y2={thresholds.precipitation_mm.warning} fill="#38bdf8" fillOpacity={0.07} />
              <ReferenceArea y1={thresholds.precipitation_mm.warning} y2={thresholds.precipitation_mm.critical} fill="#f5a524" fillOpacity={0.1} />
              <ReferenceLine y={thresholds.precipitation_mm.watch} stroke="#38bdf8" strokeDasharray="4 4" label={{ value: 'Watch', fill: '#38bdf8', fontSize: 10 }} />
              <ReferenceLine y={thresholds.precipitation_mm.warning} stroke="#f5a524" strokeDasharray="4 4" label={{ value: 'Warning', fill: '#f5a524', fontSize: 10 }} />
              <ReferenceLine y={thresholds.precipitation_mm.critical} stroke="#f0433a" strokeDasharray="4 4" label={{ value: 'Critical', fill: '#f0433a', fontSize: 10 }} />
              <Bar dataKey="precipitation_mm" name="Precipitation (mm)" fill="#5eead4" radius={[4, 4, 0, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* 3-Pillar Physical Triggers Summary */}
      {triggersData?.pillars && (
        <div style={{ ...cardStyle, padding: 20 }}>
          <div style={eyebrow}>3-Pillar Physical Trigger Feeds</div>
          <h3 style={{ ...sectionTitle, fontSize: 16, marginBottom: 12 }}>
            Thermal Melt · GloFAS Discharge · USGS Seismic ({triggersData?.lake_name || selectedLake?.name || 'Glacial Lake'})
          </h3>
          <div className="grid-3">
            {(() => {
              const tm = triggersData.pillars.thermal_melt || triggersData.pillars.thermal;
              const hg = triggersData.pillars.hydrological_glofas || triggersData.pillars.hydrological;
              const su = triggersData.pillars.seismic_usgs || triggersData.pillars.seismic;
              return [
                {
                  title: 'Thermal Melt & Freezing Level',
                  data: tm,
                  color: '#f5a524',
                  summary: tm
                    ? `PDD ${tm.pdd_14d ?? '—'}°C·d · Freezing ${tm.freezing_level_m ?? '—'} m · Max ${tm.max_temp_c ?? '—'}°C`
                    : 'No thermal melt telemetry',
                },
                {
                  title: 'GloFAS River Discharge',
                  data: hg,
                  color: '#38bdf8',
                  summary: hg
                    ? `Discharge ${hg.discharge_m3s ?? '—'} m³/s · ${hg.anomaly_ratio ?? '—'}× baseline`
                    : 'No hydrological telemetry',
                },
                {
                  title: 'USGS Seismic (M≥3.5)',
                  data: su,
                  color: '#f0433a',
                  summary: su
                    ? `${su.event_count_30d ?? 0} events (30d) · Max M${su.max_magnitude ?? '—'}${su.nearest_km != null ? ` · ${su.nearest_km} km` : ''}`
                    : 'No seismic telemetry',
                },
              ];
            })().map((p) => (
              <div key={p.title} style={{ padding: 14, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 10, color: p.color, marginBottom: 4 }}>
                  {p.title}
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 20, fontWeight: 700, color: pal.hi }}>
                  Score: {p.data?.score ?? '—'} / 100
                </div>
                <div style={{ fontSize: 12, color: pal.mid, marginTop: 4 }}>{p.summary}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Early Warning Priority Board */}
      <div style={{ ...cardStyle, padding: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginBottom: 16 }}>
          <div style={{ flex: '1 1 280px', minWidth: 0 }}>
            <div style={eyebrow}>GLOF Early Warning Score</div>
            <h3 style={{ ...sectionTitle, marginBottom: 6 }}>Early Warning Priority Board</h3>
            <p style={{ margin: 0, color: pal.mid, fontSize: 13, lineHeight: 1.5 }}>
              Composite score combining lake area, Sentinel growth, elevation, glacier proximity, and downstream population.
            </p>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: pal.mid, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={ewUseGee}
                onChange={(e) => setEwUseGee(e.target.checked)}
                disabled={ewLoading}
              />
              Include GEE growth (S2+SAR) + population (slower)
            </label>
            <motion.button
              type="button"
              className="btn-3d"
              whileHover={{ scale: ewLoading ? 1 : 1.03 }}
              whileTap={{ scale: ewLoading ? 1 : 0.97 }}
              disabled={ewLoading}
              onClick={() => fetchEarlyWarningBoard(ewUseGee)}
              style={{
                padding: '10px 18px',
                borderRadius: 10,
                border: 'none',
                background: ewLoading ? '#94a3b8' : 'linear-gradient(135deg,#5eead4,#38bdf8)',
                color: '#06131a',
                fontWeight: 800,
                fontSize: 13,
                cursor: ewLoading ? 'wait' : 'pointer',
              }}
            >
              {ewLoading ? 'Scoring lakes…' : 'Run Early Warning Scan'}
            </motion.button>
            {ewProgress && (
              <div style={{ fontSize: 11.5, color: pal.accent, fontFamily: 'var(--font-mono)' }}>
                {ewProgress.label}
              </div>
            )}
          </div>
        </div>

        <div className="grid-4" style={{ marginBottom: 16 }}>
          {['Critical', 'Warning', 'Watch', 'Normal'].map((lvl) => (
            <button
              key={lvl}
              type="button"
              onClick={() => setEwFilter(ewFilter === lvl ? 'All' : lvl)}
              style={{
                textAlign: 'left',
                padding: '14px 16px',
                borderRadius: 12,
                background: pal.panelAlt,
                border: ewFilter === lvl ? `1.5px solid ${LEVEL_COLOR[lvl]}` : `1px solid ${pal.border}`,
                cursor: 'pointer',
              }}
            >
              <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
                {lvl}
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 24, fontWeight: 700, color: LEVEL_COLOR[lvl] }}>
                {counts[lvl] ?? 0}
              </div>
            </button>
          ))}
        </div>

        {ewData && (
          <div className="grid-split">
            <div style={{ overflowX: 'auto', maxHeight: 420, overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: pal.panelAlt }}>
                    {['#', 'Lake', 'Score', 'Level', 'Flood Pred.', 'Temp'].map((h) => (
                      <th key={h} className="mono-label" style={{ padding: '10px', fontSize: 10, color: pal.mid, textAlign: 'left' }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {board.map((row, i) => {
                    const level = row.early_warning?.level || 'Normal';
                    const color = LEVEL_COLOR[level] || pal.mid;
                    const pl = row.flood_prediction?.likelihood || '—';
                    return (
                      <tr
                        key={row.lake_id || i}
                        onClick={() => setEwSelected(row)}
                        style={{
                          borderBottom: `1px solid ${pal.border}`,
                          cursor: 'pointer',
                          background: selectedEw?.lake_id === row.lake_id ? 'rgba(56,189,248,0.1)' : 'transparent',
                        }}
                      >
                        <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', color: pal.mid }}>
                          {String(i + 1).padStart(2, '0')}
                        </td>
                        <td style={{ padding: '10px', fontWeight: 700, color: pal.hi }}>{row.name}</td>
                        <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', fontWeight: 700, color }}>
                          {row.early_warning?.score ?? '—'}
                        </td>
                        <td style={{ padding: '10px', color, fontWeight: 700 }}>{level}</td>
                        <td style={{ padding: '10px', color: PRED_COLOR[pl] || pal.mid, fontWeight: 700 }}>{pl}</td>
                        <td style={{ padding: '10px', fontFamily: 'var(--font-mono)', color: pal.mid }}>
                          {row.temperature?.temperature_c != null ? `${row.temperature.temperature_c}°C` : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {selectedEw && (
              <div style={{ padding: 16, borderRadius: 14, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
                <div style={eyebrow}>Selected Lake Early Warning Profile</div>
                <h4 style={{ margin: '0 0 6px', fontSize: 16.5, fontWeight: 700, color: pal.hi }}>{selectedEw.name}</h4>
                <div style={{ fontSize: 12.5, color: pal.mid, marginBottom: 10 }}>
                  {selectedEw.basin?.name || 'Basin unassigned'} · Score {ewInfo?.score ?? '—'} ({ewInfo?.level})
                </div>
                <p style={{ margin: '0 0 12px', fontSize: 13, color: pal.mid, lineHeight: 1.5 }}>{ewInfo?.advice}</p>
                {selectedEw.basin?.id && (
                  <button
                    type="button"
                    onClick={() => onViewBasin?.(selectedEw.basin.id)}
                    className="btn-3d"
                    style={{
                      width: '100%',
                      padding: '9px 14px',
                      borderRadius: 10,
                      border: `1px solid ${pal.border}`,
                      background: pal.panel,
                      color: pal.signal,
                      fontWeight: 700,
                      fontSize: 12.5,
                      cursor: 'pointer',
                    }}
                  >
                    View GLOF Basin →
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
