import { useMemo, useState } from 'react';

const SECTIONS = [
  { id: '01_big_picture', code: '01', label: 'The Big Picture' },
  { id: '02_every_tab_explained', code: '02', label: 'Every Tab Simply' },
  { id: '03_dashboard_parts_glossary', code: '03', label: 'Plain Dictionary' },
  { id: '04_where_data_comes_from', code: '04', label: 'Data Sources' },
  { id: '05_quick_note', code: '05', label: 'Good to Know' },
];

const COLOR_KEY = [
  { color: '#00C896', label: 'Cool Teal — Safe / Stable', meaning: 'Everything looks normal. Sensors and satellite links are working.' },
  { color: '#0088FF', label: 'Electric Blue — Watch', meaning: 'Water or heat is slightly higher than usual. Keep an eye on it.' },
  { color: '#FF5E00', label: 'Thermal Orange — Warning', meaning: 'Real danger signs (like leaking rock walls or fast-rising water). Get ready.' },
  { color: '#FF1A3C', label: 'Signal Scarlet — Critical', meaning: 'A flood could happen very soon or is starting. Evacuation alert priority.' },
];

const TAB_CARDS = [
  {
    id: 'map',
    tabId: 'command',
    tab: '01 // MAP',
    whatYouSee: "A bird's-eye view of the mountains showing glacial lakes, rivers, and color-coded risk rings.",
    whyItMatters: 'Lets you spot dangerous lakes in two seconds and see which river valleys sit below them.',
    howItWorks: 'Satellites map the land height and lake size. We draw colored circles around each lake based on how risky it is right now.',
  },
  {
    id: 'thermal',
    tabId: 'kash-glof',
    tab: '02 // THERMAL',
    whatYouSee: 'A heat map and color barcode showing the last 30 days of temperature changes at each lake.',
    whyItMatters: 'Abnormal heat melts glaciers faster and weakens frozen dirt walls—often days before any crack shows up.',
    howItWorks: 'Heat-sensing satellites measure surface temperature from space and compare it to what is normal for that mountain.',
  },
  {
    id: 'runout',
    tabId: 'breach',
    tab: '03 // RUNOUT SIM',
    whatYouSee: 'A flood-path preview and a slider showing how high the water could get and when it would reach downstream towns.',
    whyItMatters: "Turns confusing science numbers into one simple answer: 'How many hours do villages have to reach higher ground?'",
    howItWorks: 'A computer model checks the steepness of the valley and the size of the lake to estimate how fast water would rush downhill.',
  },
  {
    id: 'compare',
    tabId: 'satellite-lab',
    tab: '04 // COMPARE',
    whatYouSee: 'A side-by-side wipe slider showing an old satellite photo next to the newest photo of the same lake.',
    whyItMatters: 'Makes it easy for anyone to visually spot if a lake grew bigger, shrank, or lost a chunk of ice.',
    howItWorks: 'Special radar satellites can see straight through thick mountain clouds, so we always get clear before-and-after views.',
  },
  {
    id: 'qgis',
    tabId: 'ogc-hub',
    tab: '05 // QGIS SYNC',
    whatYouSee: 'Copyable data links and file downloads for a free mapping program called QGIS.',
    whyItMatters: 'Lets researchers, students, and disaster teams load these map layers straight into their own computers to make detailed reports.',
    howItWorks: 'Uses standard web-map links (called OGC/WMS/GeoJSON) so updates on the portal show up automatically inside QGIS.',
  },
  {
    id: 'alerts',
    tabId: 'triggers',
    tab: '06 // ALERTS',
    whatYouSee: 'Ground-shaking wave charts, a countdown to the next satellite flyover, and a two-step evacuation button.',
    whyItMatters: 'Catches sudden ground tremors inside the dam and prevents anyone from accidentally pressing the emergency alarm.',
    howItWorks: 'Sensors in the valley listen for tiny shakes and water pressure spikes. Operators flip a safety latch before sending any alert.',
  },
];

const DICTIONARY = [
  {
    term: 'Moraine Dam',
    definition: 'A natural wall of loose rocks, mud, and hidden ice holding back a mountain lake. Because it is not solid concrete, it can break.',
  },
  {
    term: 'Freeboard Height',
    definition: 'How much empty wall is left between the top of the water and the rim of the lake. Less space means higher risk of spilling over.',
  },
  {
    term: 'Thermal Heat-Index Strip',
    definition: 'The thin barcode beside each lake showing how its risk level shifted over the past 30 days—left is older, right is today.',
  },
  {
    term: 'Terrain Crosshair',
    definition: 'The thin lines that follow your mouse on the map, showing exact ground height (in meters) and coordinates right under your cursor.',
  },
  {
    term: 'Moraine Integrity Oscilloscope',
    definition: 'The wavy line chart showing ground vibrations. Flat lines mean calm; sudden tall spikes mean shifting rocks, cracking ice, or tremors.',
  },
  {
    term: 'Satellite Pass Countdown',
    definition: 'A timer showing when the next space satellite will fly directly overhead to take a fresh picture of these mountains.',
  },
  {
    term: 'Flood Wave Scrubber',
    definition: "A slider under a lake's profile. Drag it left-to-right to follow the simulated flood wave down the valley and see its arrival time at each spot.",
  },
  {
    term: 'Peak Discharge (m³/s)',
    definition: 'The maximum amount of water rushing down the river per second during a flood—1 cubic meter is about 1 full bathtub-sized cube of water.',
  },
  {
    term: 'ETA (Estimated Time of Arrival)',
    definition: 'How long it would take flood water to travel from the breaking lake to a downstream village or bridge.',
  },
  {
    term: 'Elevation (m a.s.l.)',
    definition: 'How high a place sits above sea level, measured in meters.',
  },
  {
    term: 'SAR (Synthetic Aperture Radar)',
    definition: 'A type of satellite camera that uses radar waves instead of sunlight—meaning it can see lakes even at night or through heavy clouds.',
  },
  {
    term: 'NDWI (Water Index)',
    definition: 'A simple satellite color formula that highlights open water so computers can easily measure how big a lake is.',
  },
  {
    term: 'DEM (Digital Elevation Model)',
    definition: 'A 3D digital map of the mountains that tells the computer where every peak, slope, and valley floor is.',
  },
  {
    term: 'Runout Zone',
    definition: 'The valley path downhill from a lake where flood water and mud would likely travel if the dam broke.',
  },
  {
    term: 'Arm-and-Fire Trigger',
    definition: "A two-step emergency button where you first flip a safety switch ('ARM ALERT') before the red dispatch button unlocks—just like in a cockpit.",
  },
  {
    term: 'QGIS / OGC / .qlr',
    definition: "QGIS is a free desktop map program. OGC links and .qlr files are simple shortcuts that open GLOF-EYE's layers inside QGIS.",
  },
  {
    term: 'UTC vs. PKT Time',
    definition: 'UTC is standard world satellite time. PKT is Pakistan Standard Time (5 hours ahead of UTC).',
  },
];

const DATA_ROWS = [
  { source: 'Sentinel-1', gives: 'Cloud-free radar images', simple: 'European space satellite that sees lakes through clouds and darkness.' },
  { source: 'Sentinel-2', gives: 'High-detail color photos', simple: 'Sharp photos from space showing lake edges, ice, and snow.' },
  { source: 'Landsat 8/9', gives: 'Surface temperature maps', simple: 'Satellites that check how warm the ground and ice are getting.' },
  { source: 'Copernicus / SRTM DEM', gives: '3D mountain height', simple: 'Shows how steep the slopes are so we know which way water flows.' },
  { source: 'ERA5 Weather', gives: 'Rain & temperature trends', simple: 'Global weather records tracking warm spells and heavy storms.' },
  { source: 'Ground Sensors (AWS)', gives: 'Local station readings', simple: 'Real stations in the mountains measuring shakes, pressure, and air temperature.' },
];

export default function GuideScienceView({ onNavigateTab }) {
  const [query, setQuery] = useState('');
  const [activeSection, setActiveSection] = useState('01_big_picture');
  const [openTabs, setOpenTabs] = useState({ map: true, runout: true });

  const q = query.trim().toLowerCase();

  const filteredTabs = useMemo(() => {
    if (!q) return TAB_CARDS;
    return TAB_CARDS.filter((t) =>
      `${t.tab} ${t.whatYouSee} ${t.whyItMatters} ${t.howItWorks}`.toLowerCase().includes(q),
    );
  }, [q]);

  const filteredTerms = useMemo(() => {
    if (!q) return DICTIONARY;
    return DICTIONARY.filter((d) => `${d.term} ${d.definition}`.toLowerCase().includes(q));
  }, [q]);

  const filteredRows = useMemo(() => {
    if (!q) return DATA_ROWS;
    return DATA_ROWS.filter((r) => `${r.source} ${r.gives} ${r.simple}`.toLowerCase().includes(q));
  }, [q]);

  const toggleTabCard = (id) => {
    setOpenTabs((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const jumpTo = (id) => {
    setActiveSection(id);
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const panel = {
    background: '#0C0C0E',
    border: '1px solid #222226',
    borderRadius: 2,
    padding: 20,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Quick Search */}
      <div className="hud-frame" style={{ ...panel, padding: '14px 18px' }}>
        <label
          htmlFor="guide-quick-search"
          className="mono-label"
          style={{ display: 'block', fontSize: 10, color: '#38BDF8', marginBottom: 6 }}
        >
          QUICK SEARCH · PLAIN-ENGLISH MANUAL
        </label>
        <input
          id="guide-quick-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search any word, button, or tab..."
          className="input-3d"
          style={{
            width: '100%',
            padding: '10px 12px',
            background: '#141417',
            border: '1px solid #222226',
            color: '#F2F0EA',
            fontSize: 13.5,
            fontFamily: 'var(--font-body)',
          }}
        />
      </div>

      {/* Left Mini TOC + Spacious Right Column */}
      <div className="grid-split" style={{ gridTemplateColumns: 'minmax(190px, 220px) minmax(0, 1fr)', alignItems: 'start', gap: 18 }}>
        <aside
          style={{
            ...panel,
            padding: 12,
            position: 'sticky',
            top: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          <div className="mono-label" style={{ fontSize: 10, color: '#7A7A85', padding: '4px 8px 8px', borderBottom: '1px solid #222226', marginBottom: 4 }}>
            START HERE
          </div>
          {SECTIONS.map((s) => {
            const active = activeSection === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => jumpTo(s.id)}
                style={{
                  textAlign: 'left',
                  padding: '8px 10px',
                  background: active ? 'rgba(0, 136, 255, 0.14)' : 'transparent',
                  border: 'none',
                  borderLeft: active ? '2px solid #0088FF' : '2px solid transparent',
                  color: active ? '#F2F0EA' : '#7A7A85',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  fontWeight: active ? 700 : 500,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <span style={{ color: active ? '#0088FF' : '#4B4B52' }}>{s.code}</span>
                <span>{s.label}</span>
              </button>
            );
          })}
        </aside>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18, minWidth: 0 }}>
          {/* 01 // Big Picture */}
          <section id="01_big_picture" className="hud-frame" style={panel}>
            <div className="mono-label" style={{ fontSize: 10, color: '#0088FF', marginBottom: 4 }}>
              01 // THE BIG PICTURE
            </div>
            <h3 style={{ margin: '0 0 14px', fontFamily: 'var(--font-display)', fontSize: 18, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#F2F0EA' }}>
              What is GLOF-EYE? (In 30 Seconds)
            </h3>

            <div className="grid-2" style={{ gap: 12, marginBottom: 14 }}>
              <div style={{ padding: 14, background: '#141417', border: '1px solid #222226', borderLeft: '2px solid #0088FF' }}>
                <div className="mono-label" style={{ fontSize: 10.5, color: '#38BDF8', marginBottom: 6 }}>
                  What is a GLOF?
                </div>
                <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.6, color: '#F2F0EA' }}>
                  High in the mountains, melting glaciers fill up huge lakes held back only by loose rock, dirt, and ice. If that natural wall breaks, water rushes down the valley at once—like a sudden tsunami in the mountains.
                </p>
              </div>
              <div style={{ padding: 14, background: '#141417', border: '1px solid #222226', borderLeft: '2px solid #00C896' }}>
                <div className="mono-label" style={{ fontSize: 10.5, color: '#00C896', marginBottom: 6 }}>
                  What does this dashboard do?
                </div>
                <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.6, color: '#F2F0EA' }}>
                  GLOF-EYE watches those lakes from space and ground sensors. It looks for early warning signs—rising water, warming ice, or shaking ground—so people downstream get warned before a flood arrives.
                </p>
              </div>
            </div>

            <div className="mono-label" style={{ fontSize: 10, color: '#7A7A85', marginBottom: 8 }}>
              How to read the colors (Takes 5 Seconds)
            </div>
            <div className="grid-2" style={{ gap: 10 }}>
              {COLOR_KEY.map((c) => (
                <div key={c.label} style={{ padding: 12, background: '#141417', border: `1px solid ${c.color}` }}>
                  <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 700, color: c.color, marginBottom: 4 }}>
                    {c.label}
                  </div>
                  <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: '#F2F0EA' }}>{c.meaning}</p>
                </div>
              ))}
            </div>
          </section>

          {/* 02 // Every Tab Explained Simply */}
          <section id="02_every_tab_explained" className="hud-frame" style={panel}>
            <div className="mono-label" style={{ fontSize: 10, color: '#0088FF', marginBottom: 4 }}>
              02 // WALKTHROUGH
            </div>
            <h3 style={{ margin: '0 0 14px', fontFamily: 'var(--font-display)', fontSize: 18, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#F2F0EA' }}>
              Every Tab Explained Simply ({filteredTabs.length})
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {filteredTabs.map((item) => {
                const isOpen = Boolean(openTabs[item.id]) || Boolean(q);
                return (
                  <div key={item.id} style={{ background: '#141417', border: '1px solid #222226' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 14px', gap: 10, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => toggleTabCard(item.id)}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#F2F0EA',
                          fontFamily: 'var(--font-mono)',
                          fontSize: 12.5,
                          fontWeight: 700,
                          letterSpacing: '0.05em',
                          cursor: 'pointer',
                          textAlign: 'left',
                          padding: 0,
                          flex: 1,
                        }}
                      >
                        <span style={{ color: '#0088FF', marginRight: 8 }}>{isOpen ? '[-]' : '[+]'}</span>
                        {item.tab}
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigateTab?.(item.tabId)}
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
                        OPEN TAB →
                      </button>
                    </div>
                    {isOpen && (
                      <div style={{ padding: '12px 14px 14px', borderTop: '1px solid #222226', display: 'grid', gap: 10, fontSize: 13, lineHeight: 1.55 }}>
                        <div>
                          <span className="mono-label" style={{ fontSize: 10, color: '#0088FF', display: 'block' }}>What you see here</span>
                          <span style={{ color: '#F2F0EA' }}>{item.whatYouSee}</span>
                        </div>
                        <div>
                          <span className="mono-label" style={{ fontSize: 10, color: '#00C896', display: 'block' }}>Why it matters</span>
                          <span style={{ color: '#F2F0EA' }}>{item.whyItMatters}</span>
                        </div>
                        <div>
                          <span className="mono-label" style={{ fontSize: 10, color: '#38BDF8', display: 'block' }}>How it works (simply)</span>
                          <span style={{ color: '#94A3B8' }}>{item.howItWorks}</span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* 03 // Plain Dictionary */}
          <section id="03_dashboard_parts_glossary" className="hud-frame" style={panel}>
            <div className="mono-label" style={{ fontSize: 10, color: '#0088FF', marginBottom: 4 }}>
              03 // IN PLAIN ENGLISH
            </div>
            <h3 style={{ margin: '0 0 14px', fontFamily: 'var(--font-display)', fontSize: 18, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#F2F0EA' }}>
              Dictionary: Every Part & Word ({filteredTerms.length})
            </h3>
            <div className="grid-2" style={{ gap: 10 }}>
              {filteredTerms.map((d) => (
                <div key={d.term} style={{ padding: '12px 14px', background: '#141417', border: '1px solid #222226' }}>
                  <div style={{ fontFamily: 'var(--font-display)', fontSize: 13, fontWeight: 700, color: '#0088FF', marginBottom: 5 }}>
                    {d.term}
                  </div>
                  <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.55, color: '#F2F0EA' }}>{d.definition}</p>
                </div>
              ))}
            </div>
          </section>

          {/* 04 // Where Data Comes From */}
          <section id="04_where_data_comes_from" className="hud-frame" style={panel}>
            <div className="mono-label" style={{ fontSize: 10, color: '#0088FF', marginBottom: 4 }}>
              04 // SOURCES
            </div>
            <h3 style={{ margin: '0 0 14px', fontFamily: 'var(--font-display)', fontSize: 18, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#F2F0EA' }}>
              Where Does the Data Come From?
            </h3>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #222226', textAlign: 'left' }}>
                    {['Source', 'What It Gives Us', 'In Simple Terms'].map((h) => (
                      <th key={h} className="mono-label" style={{ padding: '8px 10px', fontSize: 10, color: '#38BDF8' }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((row) => (
                    <tr key={row.source} style={{ borderBottom: '1px solid #222226' }}>
                      <td style={{ padding: '9px 10px', fontFamily: 'var(--font-mono)', fontWeight: 700, color: '#00C896' }}>{row.source}</td>
                      <td style={{ padding: '9px 10px', color: '#F2F0EA', fontWeight: 600 }}>{row.gives}</td>
                      <td style={{ padding: '9px 10px', color: '#94A3B8' }}>{row.simple}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* 05 // Good to Know */}
          <section id="05_quick_note" className="hud-frame" style={{ ...panel, border: '1px solid #FF5E00' }}>
            <div className="mono-label" style={{ fontSize: 10, color: '#FF5E00', marginBottom: 6 }}>
              05 // GOOD TO KNOW
            </div>
            <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.65, color: '#F2F0EA' }}>
              GLOF-EYE is built to help people understand risk early and prepare faster. Satellite views and computer simulations are estimates—always follow official alerts from local disaster authorities and emergency services during real events.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
