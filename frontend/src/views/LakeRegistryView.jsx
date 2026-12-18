import { useEffect, useMemo, useState } from 'react';
import {
  Legend,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';
import { useConfirm, useToast } from '../components/ToastProvider';
import {
  deleteLake,
  fetchLakeComparison,
  isAbortError,
  matchLakeNames,
} from '../api';

const RADAR_COLORS = ['#5eead4', '#38bdf8', '#f472b6', '#f5a524', '#a78bfa'];

export default function LakeRegistryView({
  lakes = [],
  selectedRisk,
  setSelectedRisk,
  selectedLakeId,
  setSelectedLakeId,
  onOpenLakeDetails,
  onOpenRenameModal,
  onRefreshLakes,
  onNavigateTab,
  isDark,
  pal,
  cardStyle,
  sectionTitle,
  eyebrow,
  calculateRisk,
  RISK_COLOR,
  isUnknownName,
}) {
  const toast = useToast();
  const confirm = useConfirm();

  const [searchQuery, setSearchQuery] = useState('');
  const [showUnknownOnly, setShowUnknownOnly] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareIds, setCompareIds] = useState([]);
  const [compareData, setCompareData] = useState(null);
  const [compareLoading, setCompareLoading] = useState(false);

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

  const unknownCount = lakes.filter((l) => isUnknownName(l.name)).length;

  const filteredLakes = useMemo(
    () =>
      lakes
        .filter((l) => selectedRisk === 'All' || calculateRisk(l.area_ha, l.risk_level) === selectedRisk)
        .filter((l) => !searchQuery || (l.name || '').toLowerCase().includes(searchQuery.toLowerCase()))
        .filter((l) => !showUnknownOnly || isUnknownName(l.name)),
    [lakes, selectedRisk, searchQuery, showUnknownOnly, calculateRisk, isUnknownName],
  );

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

  const chartTooltipStyle = {
    backgroundColor: isDark ? '#0c1826' : '#ffffff',
    border: `1px solid ${pal.border}`,
    borderRadius: 10,
    color: pal.hi,
    fontSize: 13,
  };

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

  const exportToPDF = async () => {
    if (!filteredLakes.length) {
      toast.warning('No lakes match current filter', { title: 'PDF Export' });
      return;
    }
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable'),
    ]);
    const doc = new jsPDF();
    doc.text('GLOF Portal Inventory Report', 14, 20);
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ ...cardStyle, padding: 24 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 16,
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div>
            <div style={eyebrow}>Registry &amp; Comparative Profiling</div>
            <h3 style={sectionTitle}>
              {showUnknownOnly ? `Unknown Lakes (${unknownCount})` : `Glacial Lake Registry (${filteredLakes.length})`}
            </h3>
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
            {onNavigateTab && (
              <button
                type="button"
                onClick={() => onNavigateTab('satellite-lab')}
                className="btn-3d"
                style={{
                  padding: '8px 14px',
                  borderRadius: 10,
                  border: 'none',
                  background: 'linear-gradient(135deg,#5eead4,#38bdf8)',
                  color: '#06131a',
                  fontWeight: 800,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                + Register Lake
              </button>
            )}
          </div>
        </div>

        {/* Risk Filter Bar */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
          {['All', 'High', 'Medium', 'Low'].map((risk) => {
            const active = selectedRisk === risk;
            const color = risk === 'All' ? pal.signal : RISK_COLOR[risk];
            return (
              <button
                key={risk}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedRisk(risk)}
                style={{
                  padding: '6px 14px',
                  borderRadius: 999,
                  border: active ? `1px solid ${color}` : `1px solid ${pal.border}`,
                  background: active ? `${color}18` : pal.panelAlt,
                  color: active ? color : pal.mid,
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {risk === 'All' ? 'All Risk Levels' : `${risk} Risk`}
              </button>
            );
          })}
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
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 12,
                flexWrap: 'wrap',
                gap: 10,
              }}
            >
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
                            ? prev.length > 1
                              ? prev.filter((id) => id !== l.id)
                              : prev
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

        {/* Inventory Table */}
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: pal.panelAlt }}>
                {['#', 'Name', 'Area', 'Risk', 'Lat', 'Lon', 'Actions'].map((h) => (
                  <th
                    key={h}
                    className="mono-label"
                    style={{ padding: '12px 14px', fontSize: 10.5, color: pal.mid, textAlign: 'left' }}
                  >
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
                        background:
                          String(selectedLakeId) === String(lake.id)
                            ? isDark
                              ? 'rgba(94,234,212,0.06)'
                              : 'rgba(13,148,136,0.05)'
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
  );
}
