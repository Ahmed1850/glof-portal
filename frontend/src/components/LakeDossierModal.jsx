import { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  fetchGeeHistorical,
  fetchGeeThumbnail,
  fetchLakeTimeSeries,
  fetchSensitivity,
  getSentinelCompareImageUrl,
  getSitrepPdfUrl,
  isAbortError,
} from '../api';
import { modalBackdrop, modalPanel } from '../motion';

const SSP_SCENARIOS = [
  { label: 'Baseline (0.0°C)', delta: 0.0 },
  { label: '+1.5°C (SSP1-2.6)', delta: 1.5 },
  { label: '+2.0°C (SSP2-4.5)', delta: 2.0 },
  { label: '+3.0°C (SSP5-8.5)', delta: 3.0 },
];

export default function LakeDossierModal({
  lake,
  onClose,
  onTraceCorridor,
  lakeWeather,
  weatherLoading,
  geeReady = false,
  isDark = true,
  pal,
  calculateRisk,
  RISK_COLOR,
  fmtWeather,
}) {
  const prefersReducedMotion = useReducedMotion();
  const [tempDelta, setTempDelta] = useState(0.0);
  const [sensitivityData, setSensitivityData] = useState(null);
  const [sensitivityLoading, setSensitivityLoading] = useState(false);

  const [tsData, setTsData] = useState(null);
  const [tsLoading, setTsLoading] = useState(false);
  const [geeHistData, setGeeHistData] = useState(null);

  const [thumbNdwi, setThumbNdwi] = useState(null);
  const [thumbRgb, setThumbRgb] = useState(null);
  const [thumbSar, setThumbSar] = useState(null);

  useEffect(() => {
    setTempDelta(0.0);
    setSensitivityData(null);
    setTsData(null);
    setGeeHistData(null);
  }, [lake?.id]);

  // Fetch Monte Carlo Sensitivity whenever lake or SSP delta changes
  useEffect(() => {
    if (!lake?.id) return undefined;
    const controller = new AbortController();
    setSensitivityLoading(true);

    fetchSensitivity(lake.id, { temp_delta_c: tempDelta, n_samples: 500 }, { signal: controller.signal })
      .then((data) => setSensitivityData(data))
      .catch((err) => {
        if (!isAbortError(err)) {
          setSensitivityData(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setSensitivityLoading(false);
        }
      });

    return () => controller.abort();
  }, [lake?.id, tempDelta]);

  // Fetch Area Time-Series (always 200) + optional on-demand GEE thumbnails/history when GEE is ready
  useEffect(() => {
    if (!lake?.id) return undefined;
    const controller = new AbortController();
    setTsLoading(true);

    fetchLakeTimeSeries(lake.id, { signal: controller.signal })
      .then((data) => setTsData(data))
      .catch((err) => {
        if (!isAbortError(err)) setTsData(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setTsLoading(false);
      });

    setThumbNdwi(getSentinelCompareImageUrl(lake.id, { year: 2025, sensor: 's2_ndwi' }));
    setThumbRgb(getSentinelCompareImageUrl(lake.id, { year: 2025, sensor: 's2_rgb' }));
    setThumbSar(getSentinelCompareImageUrl(lake.id, { year: 2025, sensor: 's1_sar' }));

    if (geeReady && lake.latitude != null && lake.longitude != null) {
      Promise.allSettled([
        fetchGeeThumbnail(lake.latitude, lake.longitude, 'ndwi', { signal: controller.signal }),
        fetchGeeThumbnail(lake.latitude, lake.longitude, 'rgb', { signal: controller.signal }),
        fetchGeeThumbnail(lake.latitude, lake.longitude, 'sar', { signal: controller.signal }),
      ]).then((res) => {
        if (controller.signal.aborted) return;
        if (res[0].status === 'fulfilled' && res[0].value?.url) setThumbNdwi(res[0].value.url);
        if (res[1].status === 'fulfilled' && res[1].value?.url) setThumbRgb(res[1].value.url);
        if (res[2].status === 'fulfilled' && res[2].value?.url) setThumbSar(res[2].value.url);
      });

      fetchGeeHistorical(lake.latitude, lake.longitude, { signal: controller.signal })
        .then((res) => setGeeHistData(res))
        .catch(() => {});
    }

    return () => controller.abort();
  }, [lake?.id, lake?.latitude, lake?.longitude, geeReady]);

  if (!lake) return null;

  const area = Number(lake.area_ha) || 0;
  const risk = calculateRisk(area, lake.risk_level);
  const rc = RISK_COLOR[risk] || '#38bdf8';

  const riskInfo =
    risk === 'High'
      ? {
          title: 'High Outburst Risk',
          color: '#f0433a',
          bg: isDark ? 'rgba(240,67,58,0.12)' : '#fef2f2',
          reason: `Large surface area of ${area} ha. High potential for catastrophic outburst flood.`,
        }
      : risk === 'Medium'
        ? {
            title: 'Medium Outburst Risk',
            color: '#f5a524',
            bg: isDark ? 'rgba(245,165,36,0.12)' : '#fff7ed',
            reason: `Moderate surface area of ${area} ha. Elevated downstream flood risk under melt/seismic stress.`,
          }
        : {
            title: 'Low Outburst Risk',
            color: '#2dd48e',
            bg: isDark ? 'rgba(45,212,142,0.12)' : '#f0fdf4',
            reason: `Compact surface area of ${area} ha. Baseline surveillance maintained.`,
          };

  const chartSeries = (geeHistData?.years?.length
    ? geeHistData.years.map((y) => ({
        year: String(y.year),
        area_ha: y.area_ha,
        optical: y.optical_area_ha,
        sar: y.sar_area_ha,
      }))
    : (tsData?.series || []).map((y) => ({
        year: String(y.year),
        area_ha: y.area_ha,
        rate: y.expansion_rate_km2_yr,
      }))
  );

  const tornadoData = (sensitivityData?.tornado_drivers || []).map((d) => ({
    factor: d.factor,
    impact: Number(d.impact_pct || 0),
  }));

  const chartTooltipStyle = {
    backgroundColor: isDark ? '#0c1826' : '#ffffff',
    border: `1px solid ${pal.border}`,
    borderRadius: 10,
    color: pal.hi,
    fontSize: 12.5,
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

  const BackdropComp = prefersReducedMotion ? 'div' : motion.div;
  const PanelComp = prefersReducedMotion ? 'div' : motion.div;
  const backdropMotionProps = prefersReducedMotion
    ? {}
    : { variants: modalBackdrop, initial: 'hidden', animate: 'show', exit: 'exit' };
  const panelMotionProps = prefersReducedMotion
    ? {}
    : { variants: modalPanel, initial: 'hidden', animate: 'show', exit: 'exit' };

  return (
    <BackdropComp
      key="lake-details-backdrop"
      {...backdropMotionProps}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6,11,19,0.74)',
        backdropFilter: 'blur(5px)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        overflowY: 'auto',
        zIndex: 1200,
        padding: '28px 16px',
      }}
      onClick={onClose}
    >
      <PanelComp
        role="dialog"
        aria-modal="true"
        aria-labelledby="dossier-title"
        className="hud-frame"
        {...panelMotionProps}
        style={{
          background: pal.panel,
          borderRadius: 20,
          border: `1px solid ${pal.border}`,
          width: '100%',
          maxWidth: 980,
          maxHeight: '92vh',
          overflowY: 'auto',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '18px 24px',
            borderBottom: `1px solid ${pal.border}`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div>
            <div style={eyebrow}>Unified Glacial Lake Dossier</div>
            <h2
              id="dossier-title"
              style={{
                margin: 0,
                fontFamily: 'var(--font-display)',
                fontSize: 22,
                fontWeight: 700,
                color: pal.hi,
              }}
            >
              {lake.name}
            </h2>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 12px',
                borderRadius: 20,
                fontSize: 12,
                fontWeight: 700,
                background: `${rc}18`,
                color: rc,
              }}
            >
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: rc }} />
              {risk} Risk
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close lake dossier"
              style={{
                background: pal.panelAlt,
                border: `1px solid ${pal.border}`,
                width: 34,
                height: 34,
                borderRadius: 10,
                fontSize: 18,
                cursor: 'pointer',
                color: pal.hi,
              }}
            >
              ×
            </button>
          </div>
        </div>

        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 20 }}>
          {/* Action CTAs */}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="btn-3d"
              onClick={() => onTraceCorridor?.(lake)}
              style={{
                padding: '9px 16px',
                borderRadius: 10,
                border: '1px solid rgba(236,72,153,0.45)',
                background: 'rgba(236,72,153,0.14)',
                color: '#f472b6',
                fontWeight: 800,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              🌊 Trace Flood Corridor
            </button>
            <a
              href={getSitrepPdfUrl(lake.id)}
              target="_blank"
              rel="noreferrer"
              className="btn-3d"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '9px 16px',
                borderRadius: 10,
                background: 'linear-gradient(135deg, #5eead4, #38bdf8)',
                color: '#06131a',
                fontWeight: 800,
                fontSize: 13,
                textDecoration: 'none',
              }}
            >
              📄 Download SITREP PDF
            </a>
          </div>

          {/* KPI Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
            <div style={{ background: pal.panelAlt, borderRadius: 12, padding: '14px 16px', border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 10, color: pal.mid, marginBottom: 6 }}>Surface Area</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 20, fontWeight: 700, color: pal.signal }}>
                {lake.area_ha ?? '—'} <span style={{ fontSize: 12, color: pal.mid }}>ha</span>
              </div>
            </div>
            <div style={{ background: pal.panelAlt, borderRadius: 12, padding: '14px 16px', border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 10, color: pal.mid, marginBottom: 6 }}>Latitude</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: pal.hi }}>
                {lake.latitude ?? '—'}
              </div>
            </div>
            <div style={{ background: pal.panelAlt, borderRadius: 12, padding: '14px 16px', border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 10, color: pal.mid, marginBottom: 6 }}>Longitude</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: pal.hi }}>
                {lake.longitude ?? '—'}
              </div>
            </div>
            <div style={{ background: pal.panelAlt, borderRadius: 12, padding: '14px 16px', border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 10, color: pal.mid, marginBottom: 6 }}>Area Trend</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: pal.accent, textTransform: 'capitalize' }}>
                {tsLoading ? 'Loading…' : tsData?.trend || geeHistData?.trend || 'Stable'}
              </div>
            </div>
            <div style={{ background: pal.panelAlt, borderRadius: 12, padding: '14px 16px', border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 10, color: pal.mid, marginBottom: 6 }}>Local Weather</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 16, fontWeight: 700, color: pal.hi }}>
                {weatherLoading ? '…' : lakeWeather ? fmtWeather(lakeWeather.temperature_2m, '°C') : '—'}
              </div>
            </div>
          </div>

          {/* Risk Banner */}
          <div style={{ background: riskInfo.bg, borderRadius: 14, padding: 16, borderLeft: `4px solid ${riskInfo.color}` }}>
            <h4 style={{ margin: '0 0 6px', color: riskInfo.color, fontWeight: 800 }}>{riskInfo.title}</h4>
            <p style={{ margin: 0, fontSize: 13.5, color: pal.mid }}>{riskInfo.reason}</p>
          </div>

          {/* Monte Carlo Sensitivity & SSP Scenario Explorer */}
          <div
            style={{
              background: pal.panelAlt,
              borderRadius: 16,
              padding: 18,
              border: `1px solid ${pal.border}`,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                flexWrap: 'wrap',
                marginBottom: 14,
              }}
            >
              <div>
                <div style={eyebrow}>Monte Carlo Uncertainty (N=500) &amp; IPCC SSP Scenarios</div>
                <h3 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 16, fontWeight: 700, color: pal.hi }}>
                  Stochastic Breach &amp; Climate Sensitivity
                  {sensitivityLoading ? ' · Simulating…' : ''}
                </h3>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {SSP_SCENARIOS.map((sc) => {
                  const active = Math.abs(tempDelta - sc.delta) < 0.05;
                  return (
                    <button
                      key={sc.label}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setTempDelta(sc.delta)}
                      style={{
                        padding: '6px 11px',
                        borderRadius: 8,
                        border: active ? '1px solid #5eead4' : `1px solid ${pal.border}`,
                        background: active ? 'rgba(94,234,212,0.16)' : pal.panel,
                        color: active ? '#5eead4' : pal.mid,
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {sc.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 16 }}>
              <div style={{ padding: 12, borderRadius: 12, background: pal.panel, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid, marginBottom: 6 }}>
                  Early Warning Score (P10 / P50 / P90)
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 15, fontWeight: 700, color: '#f5a524' }}>
                  {sensitivityData?.ew_score
                    ? `P10: ${sensitivityData.ew_score.p10} · P50: ${sensitivityData.ew_score.p50} · P90: ${sensitivityData.ew_score.p90}`
                    : 'P10: — · P50: — · P90: —'}
                </div>
                {sensitivityData?.exceedance_prob && (
                  <div style={{ fontSize: 11.5, color: pal.mid, marginTop: 4 }}>
                    P(Warning ≥50): {(Number(sensitivityData.exceedance_prob.warning_ge_50) * 100).toFixed(0)}% ·{' '}
                    P(Critical ≥75): {(Number(sensitivityData.exceedance_prob.critical_ge_75) * 100).toFixed(0)}%
                  </div>
                )}
              </div>

              <div style={{ padding: 12, borderRadius: 12, background: pal.panel, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid, marginBottom: 6 }}>
                  Peak Discharge m³/s (P10 / P50 / P90)
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 15, fontWeight: 700, color: '#f472b6' }}>
                  {sensitivityData?.peak_discharge_m3s
                    ? `${Math.round(sensitivityData.peak_discharge_m3s.p10)} / ${Math.round(sensitivityData.peak_discharge_m3s.p50)} / ${Math.round(sensitivityData.peak_discharge_m3s.p90)}`
                    : '— / — / —'}
                </div>
              </div>

              <div style={{ padding: 12, borderRadius: 12, background: pal.panel, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 9.5, color: pal.mid, marginBottom: 6 }}>
                  Outburst Volume M m³ (P10 / P50 / P90)
                </div>
                <div style={{ fontFamily: 'var(--font-mono)', fontSize: 15, fontWeight: 700, color: '#38bdf8' }}>
                  {sensitivityData?.volume_m3
                    ? `${(sensitivityData.volume_m3.p10 / 1e6).toFixed(2)} / ${(sensitivityData.volume_m3.p50 / 1e6).toFixed(2)} / ${(sensitivityData.volume_m3.p90 / 1e6).toFixed(2)}`
                    : '— / — / —'}
                </div>
              </div>
            </div>

            {tornadoData.length > 0 && (
              <div style={{ background: pal.panel, borderRadius: 12, padding: 12, border: `1px solid ${pal.border}` }}>
                <div className="mono-label" style={{ fontSize: 10, color: pal.mid, marginBottom: 8 }}>
                  Tornado Sensitivity Drivers (% Variance Contribution)
                </div>
                <ResponsiveContainer width="100%" height={180} minWidth={0}>
                  <BarChart data={tornadoData} layout="vertical" margin={{ top: 4, right: 20, left: 10, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={pal.border} />
                    <XAxis type="number" tick={{ fill: pal.mid, fontSize: 11 }} unit="%" />
                    <YAxis type="category" dataKey="factor" width={130} tick={{ fill: pal.hi, fontSize: 11 }} />
                    <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [`${v}%`, 'Impact']} />
                    <Bar dataKey="impact" radius={[0, 6, 6, 0]} barSize={16} isAnimationActive={false}>
                      {tornadoData.map((_, i) => (
                        <Cell key={i} fill={i === 0 ? '#f0433a' : i === 1 ? '#f5a524' : '#38bdf8'} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Sentinel Imagery */}
          <div>
            <div style={eyebrow}>Sentinel Multi-Sensor Imagery</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              {[
                { label: 'Sentinel-2 NDWI', src: thumbNdwi },
                { label: 'True Color (RGB)', src: thumbRgb },
                { label: 'Sentinel-1 SAR VV', src: thumbSar },
              ].map((img) => (
                <div key={img.label} style={{ background: pal.panelAlt, borderRadius: 12, padding: 12, border: `1px solid ${pal.border}` }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: pal.hi, marginBottom: 8 }}>{img.label}</div>
                  {img.src ? (
                    <img
                      src={img.src}
                      alt={`${lake.name} ${img.label}`}
                      style={{ width: '100%', height: 180, objectFit: 'cover', borderRadius: 10, border: `1px solid ${pal.border}`, display: 'block' }}
                    />
                  ) : (
                    <div style={{ height: 180, display: 'flex', alignItems: 'center', justifyContent: 'center', color: pal.mid, fontSize: 12 }}>
                      Image unavailable
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Surface Area Over Time Chart */}
          {chartSeries.length > 0 && (
            <div style={{ background: pal.panelAlt, borderRadius: 14, padding: 16, border: `1px solid ${pal.border}` }}>
              <div className="mono-label" style={{ fontSize: 10, color: pal.accent, marginBottom: 8 }}>
                Surface Area Time-Series (ha)
              </div>
              <ResponsiveContainer width="100%" height={210} minWidth={0}>
                <LineChart data={chartSeries} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={pal.border} />
                  <XAxis dataKey="year" tick={{ fill: pal.mid, fontSize: 11 }} />
                  <YAxis tick={{ fill: pal.mid, fontSize: 11 }} unit=" ha" />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  <Legend />
                  <Line type="monotone" dataKey="area_ha" name="Area (ha)" stroke="#5eead4" strokeWidth={2.5} dot={{ r: 3 }} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </PanelComp>
    </BackdropComp>
  );
}
