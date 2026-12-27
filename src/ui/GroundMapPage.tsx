import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { AIRPORTS, GROUND_MAPS, type GroundMap } from '../core';
import { STAND_SIZES } from '../core/ground/map';
import { GROUND_LESSONS, type GroundLesson } from '../game/groundLessons';
import { loadDoneLessons, saveDoneLessons } from '../game/groundProgress';
import type { Settings } from '../game/settings';
import type { GroundStart } from './menuModel';
import {
  GroundMapView,
  apronFrame,
  fitFrame,
  fromPx,
  panFrame,
  pickStandOrHold,
  toRunway,
  zoomFrame,
  type MapFrame,
} from '../render/groundmap';
import { MapGesture } from '../render/gesture';
import { GroundScenery, type GroundContext } from '../render/groundscene';
import { GROUND } from '../render/groundPalette';
import { activeTheme, onThemeChange } from './themes';
import type { Tts } from '../speech/tts';
import type { VoiceInput } from '../speech/voiceInput';
import { GroundGame } from './GroundGame';
import { groundInfoAt, type GroundInfo } from './groundInfo';
import { examplePlanes, formatRoute, routeInfo } from './groundRoute';
import { touchText } from './touchText';
import { usePhone } from './phone';
import contextData from '../../data/ground/VNKT-context.json';
import './groundmappage.css';

const AP = AIRPORTS.VNKT!;
const MAP: GroundMap = GROUND_MAPS.VNKT!;
const CONTEXT = contextData as unknown as GroundContext;
const SCENERY = new GroundScenery(AP, MAP, CONTEXT);
const EXAMPLE_PLANES = examplePlanes(AP, MAP);

function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  if (!y || !m || !d) return iso;
  return `${d} ${months[m - 1]} ${y}`;
}

/** The map viewer, or the game once a mode or lesson is chosen. */
export function GroundMapPage(p: {
  settings: Settings;
  voice: VoiceInput;
  tts: Tts;
  onSettings: () => void;
  onEnableVoice: () => void;
  onClose: () => void;
  start?: GroundStart;
}) {
  const start = p.start;
  const [playing, setPlaying] = useState<'beginner' | 'pro' | null>(() =>
    !start ? null : 'mode' in start ? start.mode : 'beginner',
  );
  const [lesson, setLesson] = useState<GroundLesson | null>(() => {
    if (!start || !('lesson' in start)) return null;
    return GROUND_LESSONS.find((l) => l.id === start.lesson) ?? null;
  });
  const [gameKey, setGameKey] = useState(0);
  const [doneLessons, setDoneLessons] = useState<string[]>(() => loadDoneLessons());

  const finishLesson = (id: string) => {
    setDoneLessons((cur) => {
      if (cur.includes(id)) return cur;
      const next = [...cur, id];
      saveDoneLessons(next);
      return next;
    });
  };

  if (!playing && !lesson) {
    return (
      <MapViewer
        onPlay={(mode) => {
          setLesson(null);
          setPlaying(mode);
          setGameKey((k) => k + 1);
        }}
        onLesson={(l) => {
          setPlaying('beginner');
          setLesson(l);
          setGameKey((k) => k + 1);
        }}
        doneLessons={doneLessons}
        onClose={p.onClose}
      />
    );
  }

  const nextLesson = lesson
    ? (GROUND_LESSONS[GROUND_LESSONS.findIndex((l) => l.id === lesson.id) + 1] ?? null)
    : null;

  return (
    <GroundGame
      key={gameKey}
      mode={lesson ? 'beginner' : playing!}
      lesson={lesson ?? undefined}
      settings={p.settings}
      voice={p.voice}
      tts={p.tts}
      onSettings={p.onSettings}
      onEnableVoice={p.onEnableVoice}
      onLessonDone={finishLesson}
      onNextLesson={
        nextLesson
          ? () => {
              setLesson(nextLesson);
              setGameKey((k) => k + 1);
            }
          : undefined
      }
      onQuit={() => {
        if (p.start) p.onClose();
        else {
          setLesson(null);
          setPlaying(null);
        }
      }}
      onAgain={() => setGameKey((k) => k + 1)}
    />
  );
}

function MapViewer({
  onPlay,
  onLesson,
  doneLessons,
  onClose,
}: {
  onPlay: (mode: 'beginner' | 'pro') => void;
  onLesson: (lesson: GroundLesson) => void;
  doneLessons: readonly string[];
  onClose: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const phone = usePhone();
  const viewRef = useRef<GroundMapView | null>(null);
  const frameRef = useRef<MapFrame | null>(null);
  const baseRef = useRef<MapFrame | null>(null);
  const dragRef = useRef(new MapGesture());
  const sizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });

  const [from, setFrom] = useState<string>(MAP.stands.find((s) => !s.unused)?.id ?? '');
  const [to, setTo] = useState<string>(MAP.holds.find((h) => h.kind === 'runway')?.id ?? '');
  const [toStand, setToStand] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [showPlanes, setShowPlanes] = useState(true);
  /** What the pointer is on, and where to write it. */
  const [info, setInfo] = useState<{ x: number; y: number; what: GroundInfo } | null>(null);
  const [frameTick, bump] = useState(0);
  const [theme, setTheme] = useState(activeTheme());
  useEffect(
    () =>
      onThemeChange(() => {
        setTheme(activeTheme());
        bump((n) => n + 1);
      }),
    [],
  );

  const route = useMemo(() => routeInfo(MAP, from, to, toStand), [from, to, toStand]);
  const routeText = formatRoute(route);

  // taxiway name+status groups for the panel
  const taxiGroups = useMemo(() => {
    const seen = new Map<string, { name: string; status: string }>();
    for (const t of MAP.json.taxiways) {
      if (!t.ref) continue;
      const key = `${t.ref}|${t.status}`;
      if (!seen.has(key)) seen.set(key, { name: t.ref, status: t.status });
    }
    const statusOrder: Record<string, number> = { open: 0, works: 1, closed: 2 };
    return [...seen.values()].sort(
      (a, b) => (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9) || a.name.localeCompare(b.name),
    );
  }, []);

  const standsByArea = useMemo(() => {
    const groups = new Map<string, { id: string; unused: boolean }[]>();
    for (const s of MAP.stands) {
      if (s.unused) continue;
      const list = groups.get(s.area) ?? [];
      list.push({ id: s.id, unused: s.unused });
      groups.set(s.area, list);
    }
    return groups;
  }, []);

  const runwayHolds = useMemo(() => MAP.holds.filter((h) => h.kind === 'runway'), []);

  // Development only: what the Point button writes for a spot on the map.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    void import('../dev/pointAt').then(({ describeCanvas }) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      describeCanvas(canvas, (x, y) => {
        const f = frameRef.current;
        if (!f) return 'ground map';
        const what = groundInfoAt(AP, MAP, f, x, y);
        const r = toRunway(AP, fromPx(AP, f, x, y));
        const name = what ? [what.title, what.lines[0]].filter(Boolean).join(', ') : 'nothing named here';
        return `ground map, ${name} (${Math.round(r.x)} m along from 02, ${Math.round(r.y)} m across, zoom ${f.scale.toFixed(2)})`;
      });
    });
  }, []);

  // Redraw when the map view or frame changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return;
    if (!viewRef.current) viewRef.current = new GroundMapView(canvas);
    const pal = GROUND[theme].map;
    viewRef.current.draw({
      ap: AP,
      map: MAP,
      frame,
      from,
      to,
      route: route?.points ?? null,
      highlight,
      scenery: SCENERY,
      planes: showPlanes ? EXAMPLE_PLANES : undefined,
      palette: pal,
      theme,
    });
  }, [frameTick, from, to, route, highlight, showPlanes, theme]);

  // The map font may arrive after the first drawing: draw once more then.
  useEffect(() => {
    let live = true;
    void document.fonts.load('11px "Inter Variable"').finally(() => {
      viewRef.current = null;
      if (live) bump((n) => n + 1);
    });
    return () => {
      live = false;
    };
  }, []);

  // Resize observer.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      const w = Math.floor(width);
      const h = Math.floor(height);
      if (w <= 0 || h <= 0) return;
      const prev = sizeRef.current;
      sizeRef.current = { w, h };
      const base = fitFrame(AP, MAP, w, h);
      baseRef.current = base;
      // preserve zoom/pan when resizing if we already had a frame
      if (frameRef.current && prev.w > 0 && prev.h > 0) {
        const old = frameRef.current;
        const zoom = old.scale / (fitFrame(AP, MAP, prev.w, prev.h).scale || 1);
        frameRef.current = { ...base, scale: base.scale * zoom, cx: old.cx, cy: old.cy };
        frameRef.current = panFrame(base, frameRef.current, 0, 0); // clamp
      } else {
        frameRef.current = apronFrame(AP, MAP, base);
      }
      bump((n) => n + 1);
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  // Escape to close (only when viewing the map without an open dialog).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.overlay')) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  function doZoom(k: number, px?: number, py?: number) {
    setInfo(null);
    const base = baseRef.current;
    const frame = frameRef.current;
    if (!base || !frame) return;
    const x = px ?? frame.w / 2;
    const y = py ?? frame.h / 2;
    frameRef.current = zoomFrame(base, frame, k, x, y);
    bump((n) => n + 1);
  }

  function doPan(dx: number, dy: number) {
    setInfo(null);
    const base = baseRef.current;
    const frame = frameRef.current;
    if (!base || !frame) return;
    frameRef.current = panFrame(base, frame, dx, dy);
    bump((n) => n + 1);
  }

  function doFit() {
    setInfo(null);
    const base = baseRef.current;
    if (!base) return;
    frameRef.current = base;
    bump((n) => n + 1);
  }

  function doApron() {
    setInfo(null);
    const base = baseRef.current;
    if (!base) return;
    frameRef.current = apronFrame(AP, MAP, base);
    bump((n) => n + 1);
  }

  function onPointerDown(e: PointerEvent) {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    dragRef.current.down(e.pointerId, e.clientX, e.clientY, e.pointerType === 'touch');
    if (e.pointerType === 'touch') setInfo(null);
  }
  function onPointerMove(e: PointerEvent) {
    if (!dragRef.current.active) {
      if (e.pointerType === 'touch') {
        setInfo(null);
        return;
      }
      const frame = frameRef.current;
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!frame || !rect) return;
      const [x, y] = [e.clientX - rect.left, e.clientY - rect.top];
      const what = groundInfoAt(AP, MAP, frame, x, y);
      setInfo(what ? { x, y, what } : null);
      return;
    }
    const m = dragRef.current.move(e.pointerId, e.clientX, e.clientY);
    if (!m) return;
    setInfo(null);
    if (m.dx !== 0 || m.dy !== 0) doPan(m.dx, m.dy);
    if (m.k !== 1) {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (rect) doZoom(m.k, m.px - rect.left, m.py - rect.top);
    }
  }
  function onPointerUp(e: PointerEvent) {
    if (!dragRef.current.up(e.pointerId)) return;
    const canvas = canvasRef.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const touch = e.pointerType === 'touch';
    const pick = pickStandOrHold(AP, MAP, frame, px, py, touch ? 24 : 14);
    if (!pick) {
      // A touch tap on empty space shows the place info.
      if (touch) {
        const what = groundInfoAt(AP, MAP, frame, px, py);
        setInfo(what ? { x: px, y: py, what } : null);
      }
      return;
    }
    if (pick.kind === 'stand') setFrom(pick.id);
    else setTo(pick.id);
  }

  // wheel zoom (non-passive so we can prevent page scroll)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const k = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      doZoom(k, px, py);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      doPan(40, 0);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      doPan(-40, 0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      doPan(0, 40);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      doPan(0, -40);
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      doZoom(1.2);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      doZoom(1 / 1.2);
    } else if (e.key === '0') {
      e.preventDefault();
      doFit();
    }
  }

  return (
    <div class="app ground-page">
      <header class="topbar">
        {phone ? (
          <>
            <h1 class="brand-name" style="margin:0">
              Kathmandu ground
            </h1>
            <span class="spacer" />
            <button type="button" class="btn" onClick={onClose}>
              Back to menu
            </button>
          </>
        ) : (
          <>
            <div class="brand">
              <h1 class="brand-name" style="margin:0">
                Kathmandu ground map
              </h1>
            </div>
            <span class="dim">
              {MAP.json.finished
                ? 'With the expansion finished'
                : `Airport as of ${formatDate(MAP.json.date)}`}
            </span>
            <span class="spacer" />
            <div class="seg" role="group" aria-label="Zoom">
              <button type="button" class="btn" aria-label="Zoom out" onClick={() => doZoom(1 / 1.2)}>
                −
              </button>
              <button type="button" class="btn" aria-label="Zoom in" onClick={() => doZoom(1.2)}>
                +
              </button>
              <button type="button" class="btn" onClick={doFit}>
                Fit
              </button>
              <button type="button" class="btn" onClick={doApron}>
                Apron
              </button>
            </div>
            <button type="button" class="btn" onClick={onClose}>
              Back to menu
            </button>
          </>
        )}
      </header>
      <div class="ground-layout">
        <main class="ground-map-main">
          <canvas
            ref={canvasRef}
            class="ground-map-canvas"
            role="img"
            aria-label="Map of Kathmandu Tribhuvan airport showing taxiways, stands, holding points and the runway. Use arrow keys to pan, plus and minus to zoom."
            tabIndex={0}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={(e) => {
              // a finger "leaves" as soon as it lifts: what its tap shows stays
              if (e.pointerType !== 'touch') setInfo(null);
              dragRef.current.cancel(e.pointerId);
            }}
            onPointerCancel={(e) => {
              dragRef.current.cancel(e.pointerId);
            }}
            onLostPointerCapture={(e) => {
              dragRef.current.cancel(e.pointerId);
            }}
            onKeyDown={onKeyDown}
          />
          {phone && (
            <div class="seg phone-map-tools" role="group" aria-label="Map zoom">
              <button type="button" aria-label="Zoom out" onClick={() => doZoom(1 / 1.2)}>
                −
              </button>
              <button type="button" aria-label="Zoom in" onClick={() => doZoom(1.2)}>
                +
              </button>
              <button type="button" onClick={doFit}>
                Fit
              </button>
              <button type="button" onClick={doApron}>
                Apron
              </button>
            </div>
          )}
          {info && (
            <div
              class="ground-tip"
              style={{
                [info.x > sizeRef.current.w - 310 ? 'right' : 'left']:
                  `${info.x > sizeRef.current.w - 310 ? sizeRef.current.w - info.x + 14 : info.x + 14}px`,
                top: `${Math.max(4, Math.min(info.y + 14, sizeRef.current.h - 96))}px`,
              }}
            >
              <b>{info.what.title}</b>
              {info.what.lines.map((l) => (
                <span key={l}>{l}</span>
              ))}
            </div>
          )}
        </main>
        <aside class="ground-panel" aria-label="Route and map information">
          <section class="ground-start">
            <h2>Play Kathmandu Ground</h2>
            <p class="dim ground-note">
              {touchText(
                'Guide arrivals to their stands and departures to the runway hold, by voice or clicks.',
              )}
            </p>
            <div class="ground-mode-cards">
              <button type="button" class="ground-mode-btn" onClick={() => onPlay('beginner')}>
                <strong>Beginner</strong>
                <span>Light traffic, no time limit, with phrase suggestions.</span>
              </button>
              <button type="button" class="ground-mode-btn" onClick={() => onPlay('pro')}>
                <strong>Professional</strong>
                <span>Busier traffic, 45 minutes, no hints.</span>
              </button>
            </div>

            <h2>Learn</h2>
            <div class="ground-mode-cards">
              {GROUND_LESSONS.map((l) => {
                const done = doneLessons.includes(l.id);
                return (
                  <button
                    type="button"
                    key={l.id}
                    class="ground-mode-btn"
                    aria-label={`${l.title}${done ? ', finished' : ''}. ${l.about}`}
                    onClick={() => onLesson(l)}
                  >
                    <strong>
                      {l.title}
                      {done ? ' ✓' : ''}
                    </strong>
                    <span>{l.about}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section>
            <h2>Check a route</h2>
            <label class="form-row">
              <span>From stand</span>
              <select value={from} onChange={(e) => setFrom((e.target as HTMLSelectElement).value)}>
                {[...standsByArea.entries()].map(([area, stands]) => (
                  <optgroup label={area}>
                    {stands.map((s) => (
                      <option value={s.id}>{s.id}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <label class="form-row">
              <span>To holding point</span>
              <select value={to} onChange={(e) => setTo((e.target as HTMLSelectElement).value)}>
                {runwayHolds.map((h) => (
                  <option value={h.id}>Hold {h.id}</option>
                ))}
              </select>
            </label>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <button type="button" class="btn small" onClick={() => setToStand((v) => !v)}>
                Swap direction
              </button>
            </div>
            <p class="ground-route-result" aria-live="polite">
              {routeText}
            </p>
            <p class="dim ground-note">
              Shortest open route. Only the runway 20 route via F, H and P is published; the others are the
              game's own.
            </p>
          </section>

          <section>
            <label class="form-row" style="display:flex;gap:8px;align-items:center">
              <input
                type="checkbox"
                checked={showPlanes}
                onChange={(e) => setShowPlanes((e.target as HTMLInputElement).checked)}
              />
              <span>Show example aircraft (true size, not live traffic)</span>
            </label>
          </section>

          <section>
            <h2>Taxiways</h2>
            <div class="ground-taxiways">
              {taxiGroups.map((t) => {
                const key = `${t.name}|${t.status}`;
                const label =
                  t.status === 'open' ? 'Open' : t.status === 'closed' ? 'Closed' : 'Under construction';
                const isOn = highlight === key;
                return (
                  <button
                    type="button"
                    key={key}
                    class={`ground-taxiway ${t.status}`}
                    aria-pressed={isOn}
                    onClick={() => setHighlight((h) => (h === key ? null : key))}
                  >
                    <span class="ground-taxiway-name">{t.name}</span>
                    <span class="dim">{label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section>
            <h2>Key</h2>
            <ul class="ground-key">
              <li>
                <span
                  class="key-swatch"
                  aria-hidden="true"
                  style={`background:${GROUND[theme].map.taxiFill};border:1px solid ${GROUND[theme].map.taxiEdge}`}
                ></span>
                Runway and taxiways
              </li>
              <li>
                <span
                  class="key-swatch"
                  aria-hidden="true"
                  style={`border-top:3px solid ${GROUND[theme].map.holdRunway}`}
                ></span>
                Runway hold (red bar)
              </li>
              <li>
                <span
                  class="key-swatch"
                  aria-hidden="true"
                  style={`background:repeating-linear-gradient(90deg,${GROUND[theme].map.holdIntermediate} 0,${GROUND[theme].map.holdIntermediate} 3px,${GROUND[theme].map.taxiFill} 3px,${GROUND[theme].map.taxiFill} 6px);border:1px solid ${GROUND[theme].map.holdIntermediate}`}
                ></span>
                Painted hold line, seen when zoomed in
              </li>
              <li>
                <span
                  class="key-swatch"
                  aria-hidden="true"
                  style={`border-top:2px dashed ${GROUND[theme].map.holdIntermediate}`}
                ></span>
                Intermediate hold (dashed yellow): a waiting place, not the runway
              </li>
              {MAP.json.taxiways.some((t) => t.status === 'closed') && (
                <li>
                  <span
                    class="key-swatch"
                    aria-hidden="true"
                    style={`border-top:2px solid ${GROUND[theme].map.closedCross}`}
                  ></span>
                  Closed (red crosses)
                </li>
              )}
              {MAP.json.taxiways.some((t) => t.status === 'works') && (
                <li>
                  <span
                    class="key-swatch"
                    aria-hidden="true"
                    style={`border-top:2px dashed ${GROUND[theme].map.worksEdge}`}
                  ></span>
                  Under construction
                </li>
              )}
            </ul>
          </section>

          <section>
            <h2>Stand sizes</h2>
            <ul class="ground-key">
              {STAND_SIZES.map((c) => (
                <li key={c.size}>
                  <strong class="key-size">{c.size}</strong>
                  {c.fits}
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h2>Good to know</h2>
            <p class="dim ground-note">
              This is the airport as it is planned. On {formatDate(MAP.json.date)} the southern part of P, K,
              L, U, Q, R and the hangar areas were still being built, and A was closed but not yet removed.
            </p>
            <p class="dim ground-note">
              Bays N1 to N18 are the game's own: 18 is the number reported, but no plan of them is published.
            </p>
            <p class="dim ground-note">
              New parts and the holds are measured from the official drawing, to about 10 m.
            </p>
          </section>

          <section class="ground-credit">
            <p class="dim ground-note">
              Airport layout and surroundings{' '}
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
                © OpenStreetMap contributors
              </a>
            </p>
            <p class="dim ground-note">Names, closures and holds: facts from Nepal's AIP (CAAN).</p>
          </section>
        </aside>
      </div>
    </div>
  );
}
