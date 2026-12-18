import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  KASH_GLOF_CITATIONS,
  fetchGeeCatchmentMetrics,
  fetchKashGlofAll,
  fetchKashGlofLake,
  isAbortError,
} from '../api';

const BAND_COLORS = {
  Critical: '#f0433a',
  High: '#f5a524',
  Moderate: '#38bdf8',
  Low: '#2dd48e',
};

export default function KashGlofView({
  lakes = [],
  selectedLakeId,
  setSelectedLakeId,
  selectedLake,
  onOpenLakeDetails,
  isDark,
  pal,
  cardStyle,
  sectionTitle,
  eyebrow,
  calculateRisk,
}) {
  const [kashData, setKashData] = useState(null);
  const [kashLoading, setKashLoading] = useState(false);
  const [regionalKash, setRegionalKash] = useState(null);
  const [catchmentMetrics, setCatchmentMetrics] = useState(null);
  const [searchRank, setSearchRank] = useState('');
  const [citationsOpen, setCitationsOpen] = useState(true);

  useEffect(() => {
    if (!selectedLakeId) return undefined;
    const controller = new AbortController();
    setKashLoading(true);

    fetchKashGlofLake(selectedLakeId, selectedLake, { signal: controller.signal })
      .then((res) => setKashData(res))
      .catch((err) => {
        if (!isAbortError(err)) setKashData(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setKashLoading(false);
      });

    if (selectedLake?.latitude != null && selectedLake?.longitude != null) {
      fetchGeeCatchmentMetrics(
        {
          lat: selectedLake.latitude,
          lon: selectedLake.longitude,
          area_ha: selectedLake.area_ha,
        },
        { signal: controller.signal },
      )
        .then((res) => setCatchmentMetrics(res))
        .catch(() => {});
    }

    return () => controller.abort();
  }, [selectedLakeId, selectedLake]);

  useEffect(() => {
    const controller = new AbortController();
    fetchKashGlofAll(lakes, { signal: controller.signal })
      .then((res) => setRegionalKash(res))
      .catch(() => {});
    return () => controller.abort();
  }, [lakes]);

  const pillarRows = useMemo(() => {
    const p = kashData?.pillars || {};
    return [
      { name: 'Storage & Expansion (w=0.30)', score: Number(p.storage_expansion ?? 0), fill: '#38bdf8' },
      { name: 'Avalanche Trigger (w=0.25)', score: Number(p.topographic_trigger ?? 0), fill: '#f5a524' },
      { name: 'Dam & Hydrology (w=0.20)', score: Number(p.dam_hydrology ?? 0), fill: '#a78bfa' },
      { name: 'Dynamic Consequence (w=0.25)', score: Number(p.dynamic_consequence ?? 0), fill: '#f0433a' },
    ];
  }, [kashData]);

  const rankedLakes = useMemo(() => {
    const list = regionalKash?.lakes || [];
    const q = searchRank.trim().toLowerCase();
    return list.filter((row) => !q || (row.lake_name || '').toLowerCase().includes(q));
  }, [regionalKash, searchRank]);

  const bandColor = BAND_COLORS[kashData?.band] || pal.signal;
  const chartTooltipStyle = {
    backgroundColor: isDark ? '#0c1826' : '#ffffff',
    border: `1px solid ${pal.border}`,
    borderRadius: 10,
    color: pal.hi,
    fontSize: 12.5,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      {/* Top Control Bar */}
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
          <div style={eyebrow}>Peer-Reviewed Multi-Pillar GLOF Model</div>
          <h3 style={sectionTitle}>
            KASH-GLOF v1 Research Hazard Lab
            {kashLoading ? ' · Computing…' : ''}
          </h3>
          <div style={{ fontSize: 12, color: pal.mid, marginTop: 3 }}>
            Karakoram Avalanche, Storage &amp; Hydro-geomorphic Susceptibility Model (7-paper synthesis)
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <select
            aria-label="Select glacial lake for KASH-GLOF analysis"
            value={String(selectedLakeId || '')}
            onChange={(e) => setSelectedLakeId(Number(e.target.value))}
            style={{
              minWidth: 230,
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

          <span
            className="mono-label"
            style={{
              padding: '6px 12px',
              borderRadius: 999,
              fontSize: 10,
              fontWeight: 700,
              background: kashData?.fallback_used ? 'rgba(245,165,36,0.14)' : 'rgba(45,212,142,0.14)',
              color: kashData?.fallback_used ? '#f5a524' : '#2dd48e',
            }}
          >
            {kashData?.fallback_used ? 'Client Baseline Adapter' : 'Backend Research Engine'}
          </span>
        </div>
      </div>

      {/* Hero Assessment Grid */}
      <div className="grid-2">
        {/* Left: Dual Hazard Gauges */}
        <div className="hud-frame" style={{ ...cardStyle, padding: 22 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, gap: 10 }}>
            <div>
              <div style={eyebrow}>Composite Indices (0–100)</div>
              <h4 style={{ margin: 0, fontSize: 16.5, fontWeight: 700, color: pal.hi }}>
                {kashData?.lake_name || selectedLake?.name || 'Glacial Lake'}
              </h4>
            </div>
            <span
              className="mono-label"
              style={{
                padding: '5px 12px',
                borderRadius: 999,
                background: `${bandColor}20`,
                border: `1px solid ${bandColor}55`,
                color: bandColor,
                fontSize: 11,
                fontWeight: 800,
              }}
            >
              {kashData?.band || 'Moderate'} Band
            </span>
          </div>

          <div className="grid-2">
            <div style={{ padding: 16, borderRadius: 14, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
                Geomorphic Susceptibility (S_geo)
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 34, fontWeight: 700, color: pal.signal, marginTop: 6 }}>
                {kashData?.geomorphic_susceptibility_s_geo ?? '—'}
              </div>
              <div style={{ fontSize: 11.5, color: pal.mid, marginTop: 4 }}>
                Static terrain, dam &amp; lake volume proneness
              </div>
            </div>

            <div style={{ padding: 16, borderRadius: 14, background: pal.panelAlt, border: `1.5px solid ${bandColor}55` }}>
              <div className="mono-label" style={{ fontSize: 10, color: pal.mid }}>
                Composite Hazard (H_KASH)
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 34, fontWeight: 700, color: bandColor, marginTop: 6 }}>
                {kashData?.hazard_index_h_kash ?? '—'}
              </div>
              <div style={{ fontSize: 11.5, color: pal.mid, marginTop: 4 }}>
                Geomorphic + hydro-met &amp; downstream exposure
              </div>
            </div>
          </div>

          <div className="grid-3" style={{ marginTop: 14 }}>
            <div style={{ padding: 10, borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Mean Depth (Huggel)</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: pal.hi }}>
                {kashData?.physical_estimates?.mean_depth_m ?? '—'} m
              </div>
            </div>
            <div style={{ padding: 10, borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Volume (Huggel)</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: pal.accent }}>
                {kashData?.physical_estimates?.volume_m3 != null
                  ? `${(kashData.physical_estimates.volume_m3 / 1e6).toFixed(2)} M m³`
                  : '—'}
              </div>
            </div>
            <div style={{ padding: 10, borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Peak Qp</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: '#f472b6' }}>
                {kashData?.physical_estimates?.peak_discharge_m3s != null
                  ? `${Number(kashData.physical_estimates.peak_discharge_m3s).toLocaleString()} m³/s`
                  : '—'}
              </div>
            </div>
          </div>
        </div>

        {/* Right: Plain-Language Guidance & Failure Mode */}
        <div style={{ ...cardStyle, padding: 22, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 14 }}>
          <div>
            <div style={eyebrow}>Plain-Language Interpretation</div>
            <h4 style={{ margin: '0 0 10px', fontSize: 16.5, fontWeight: 700, color: pal.hi }}>
              Actionable Risk Guidance
            </h4>
            <div
              style={{
                padding: 16,
                borderRadius: 12,
                background: `${bandColor}14`,
                borderLeft: `4px solid ${bandColor}`,
                color: pal.hi,
                fontSize: 14,
                lineHeight: 1.6,
                fontWeight: 500,
              }}
            >
              {kashData?.plain_language_guidance || 'Select a glacial lake to view plain-language KASH-GLOF guidance.'}
            </div>
          </div>

          <div className="grid-2">
            <div style={{ padding: 12, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Dominant Failure Mode</div>
              <div style={{ fontWeight: 700, fontSize: 13.5, color: '#f5a524', marginTop: 4 }}>
                {kashData?.dominant_failure_mode || '—'}
              </div>
            </div>
            <div style={{ padding: 12, borderRadius: 12, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Primary Hazard Driver</div>
              <div style={{ fontWeight: 700, fontSize: 13.5, color: pal.accent, marginTop: 4 }}>
                {kashData?.dominant_driver || '—'}
              </div>
            </div>
          </div>

          {selectedLake && (
            <button
              type="button"
              onClick={() => onOpenLakeDetails?.(selectedLake)}
              className="btn-3d"
              style={{
                alignSelf: 'flex-start',
                padding: '9px 16px',
                borderRadius: 10,
                border: 'none',
                background: 'linear-gradient(135deg,#5eead4,#38bdf8)',
                color: '#06131a',
                fontWeight: 800,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              Open Full Lake Dossier &amp; Monte Carlo SSP
            </button>
          )}
        </div>
      </div>

      {/* 4-Pillar Score Breakdown & GEE Catchment Morphometry */}
      <div className="grid-split">
        <div style={{ ...cardStyle, padding: 22 }}>
          <div style={eyebrow}>Weighted Pillar Architecture</div>
          <h3 style={{ ...sectionTitle, marginBottom: 14 }}>4-Pillar KASH-GLOF Decomposition</h3>
          <ResponsiveContainer width="100%" height={220} minWidth={0}>
            <BarChart data={pillarRows} layout="vertical" margin={{ top: 4, right: 24, left: 10, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={pal.border} />
              <XAxis type="number" domain={[0, 100]} tick={{ fill: pal.mid, fontSize: 11 }} />
              <YAxis type="category" dataKey="name" width={190} tick={{ fill: pal.hi, fontSize: 11.5 }} />
              <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [`${v} / 100`, 'Pillar Score']} />
              <Bar dataKey="score" radius={[0, 6, 6, 0]} barSize={18} isAnimationActive={false}>
                {pillarRows.map((entry, idx) => (
                  <Cell key={idx} fill={entry.fill} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div style={{ ...cardStyle, padding: 22 }}>
          <div style={eyebrow}>GEE DEM Catchment Metrics</div>
          <h3 style={{ ...sectionTitle, fontSize: 16, marginBottom: 12 }}>Upstream Avalanche &amp; Dam Slope</h3>
          <div className="grid-2">
            <div style={{ padding: 12, borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Max Upstream Slope</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 18, fontWeight: 700, color: '#f5a524' }}>
                {catchmentMetrics?.max_upstream_slope_deg != null ? `${catchmentMetrics.max_upstream_slope_deg}°` : '—'}
              </div>
            </div>
            <div style={{ padding: 12, borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Steep ≥30° Fraction</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 18, fontWeight: 700, color: '#f0433a' }}>
                {catchmentMetrics?.steep_fraction_30deg != null
                  ? `${Math.round(Number(catchmentMetrics.steep_fraction_30deg) * 100)}%`
                  : '—'}
              </div>
            </div>
            <div style={{ padding: 12, borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Dam Distal Slope</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 18, fontWeight: 700, color: pal.signal }}>
                {catchmentMetrics?.dam_distal_slope_deg != null ? `${catchmentMetrics.dam_distal_slope_deg}°` : '—'}
              </div>
            </div>
            <div style={{ padding: 12, borderRadius: 10, background: pal.panelAlt, border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid }}>Mean Elevation</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 18, fontWeight: 700, color: pal.accent }}>
                {catchmentMetrics?.mean_elevation_m != null ? `${catchmentMetrics.mean_elevation_m} m` : '—'}
              </div>
            </div>
          </div>
          <div style={{ fontSize: 11.5, color: pal.mid, marginTop: 10 }}>
            Source: {catchmentMetrics?.source || 'SRTM 30m DEM'}
          </div>
        </div>
      </div>

      {/* Regional KASH-GLOF Ranking Table */}
      <div style={{ ...cardStyle, padding: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
          <div>
            <div style={eyebrow}>Regional Prioritization</div>
            <h3 style={sectionTitle}>All-Lake KASH-GLOF Hazard Ranking ({rankedLakes.length})</h3>
          </div>
          <input
            type="search"
            value={searchRank}
            onChange={(e) => setSearchRank(e.target.value)}
            placeholder="Filter ranked lakes..."
            aria-label="Filter KASH-GLOF ranking"
            className="input-3d"
            style={{
              minWidth: 210,
              padding: '8px 12px',
              borderRadius: 10,
              border: `1px solid ${pal.border}`,
              background: pal.panelAlt,
              color: pal.hi,
              fontSize: 13,
            }}
          />
        </div>

        <div style={{ overflowX: 'auto', maxHeight: 380, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: pal.panelAlt }}>
                {['Rank', 'Lake Name', 'S_geo', 'H_KASH', 'Band', 'Dominant Failure Mode', 'Action'].map((h) => (
                  <th key={h} className="mono-label" style={{ padding: '11px 12px', fontSize: 10, color: pal.mid, textAlign: 'left' }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rankedLakes.map((row, idx) => {
                const bc = BAND_COLORS[row.band] || pal.signal;
                return (
                  <tr
                    key={row.lake_id ?? idx}
                    onClick={() => row.lake_id && setSelectedLakeId(row.lake_id)}
                    style={{
                      borderBottom: `1px solid ${pal.border}`,
                      cursor: 'pointer',
                      background: String(selectedLakeId) === String(row.lake_id) ? 'rgba(94,234,212,0.08)' : 'transparent',
                    }}
                  >
                    <td style={{ padding: '10px 12px', fontFamily: 'var(--font-mono)', color: pal.mid }}>
                      {String(idx + 1).padStart(2, '0')}
                    </td>
                    <td style={{ padding: '10px 12px', fontWeight: 700, color: pal.hi }}>{row.lake_name}</td>
                    <td style={{ padding: '10px 12px', fontFamily: 'var(--font-mono)', color: pal.signal }}>
                      {row.geomorphic_susceptibility_s_geo}
                    </td>
                    <td style={{ padding: '10px 12px', fontFamily: 'var(--font-mono)', fontWeight: 800, color: bc }}>
                      {row.hazard_index_h_kash}
                    </td>
                    <td style={{ padding: '10px 12px' }}>
                      <span style={{ padding: '3px 9px', borderRadius: 999, background: `${bc}18`, color: bc, fontSize: 11.5, fontWeight: 700 }}>
                        {row.band}
                      </span>
                    </td>
                    <td style={{ padding: '10px 12px', fontSize: 12.5, color: pal.mid }}>{row.dominant_failure_mode}</td>
                    <td style={{ padding: '10px 12px' }}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const lk = lakes.find((l) => String(l.id) === String(row.lake_id));
                          if (lk) onOpenLakeDetails?.(lk);
                        }}
                        style={{
                          padding: '4px 10px',
                          borderRadius: 7,
                          border: `1px solid ${pal.border}`,
                          background: pal.panelAlt,
                          color: pal.accent,
                          fontSize: 11.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Dossier
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Peer-Reviewed Scientific Basis & Model Equations */}
      <div style={{ ...cardStyle, padding: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div>
            <div style={eyebrow}>Scientific Basis &amp; Citations</div>
            <h3 style={sectionTitle}>7 Peer-Reviewed References &amp; Governing Equations</h3>
          </div>
          <button
            type="button"
            onClick={() => setCitationsOpen((p) => !p)}
            style={{
              padding: '6px 12px',
              borderRadius: 8,
              border: `1px solid ${pal.border}`,
              background: pal.panelAlt,
              color: pal.mid,
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {citationsOpen ? 'Collapse' : 'Expand'}
          </button>
        </div>

        {citationsOpen && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div
              style={{
                padding: 14,
                borderRadius: 12,
                background: pal.panelAlt,
                border: `1px solid ${pal.border}`,
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                color: pal.accent,
                lineHeight: 1.7,
              }}
            >
              S_geo = 100 · (0.30·P_storage + 0.25·P_avalanche + 0.20·P_dam) / 0.75
              <br />
              H_KASH = 100 · (0.30·P_storage + 0.25·P_avalanche + 0.20·P_dam + 0.25·P_dynamic)
              <br />
              D = 0.104 · A^0.42 (m) · V = 0.104 · A^1.42 (m³) · Qp = 0.0048 · V^0.89 (m³/s)
            </div>

            <div className="grid-2">
              {(kashData?.citations?.length ? kashData.citations : KASH_GLOF_CITATIONS).map((c) => (
                <div
                  key={c.id || c.citation}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: pal.panelAlt,
                    border: `1px solid ${pal.border}`,
                  }}
                >
                  <div style={{ fontWeight: 700, color: pal.hi, fontSize: 13.5 }}>{c.citation}</div>
                  {c.journal && (
                    <div className="mono-label" style={{ fontSize: 10, color: pal.signal, marginTop: 2 }}>
                      {c.journal}
                    </div>
                  )}
                  <div style={{ fontSize: 12.5, color: pal.mid, marginTop: 4, lineHeight: 1.45 }}>{c.role}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
