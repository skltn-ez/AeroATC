import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { AIRPORTS, GROUND_MAPS, type GroundMap } from '../core';
import { nearestNode, routeNodes, type P2 } from '../core/ground/graph';
import { taxiRoute } from '../core/ground/taxiRoute';
import type { GroundAircraft, GroundCommand } from '../core/ground/types';
import type { GroundLesson } from '../game/groundLessons';
import type { GroundLogEntry, GroundSessionApi } from '../game/groundSessionApi';
import { GROUND_RULE_TEXT } from '../phraseology/ground';
import { RULE_TEXT } from '../phraseology/phrases';
import {
  GroundMapView,
  apronFrame,
  fitFrame,
  fromPx,
  panFrame,
  zoomFrame,
  type MapFrame,
} from '../render/groundmap';
import { MapGesture } from '../render/gesture';
import { GroundScenery, type GroundContext } from '../render/groundscene';
import { GroundTrafficView, inEdgeBox, pickAircraft } from '../render/groundtraffic';
import type { VoiceState } from '../speech/voice';
import contextData from '../../data/ground/VNKT-context.json';
import { addPick, draftCommand, emptyDraft, pickPlace, undoPick, type RouteDraft } from './groundBuild';
import {
  availableActions,
  categorizeStrips,
  formatWait,
  isWaitingForPlayer,
  stripRouteText,
  stripStateText,
  type StripAction,
} from './groundStrips';
import { RunwayPanel } from './groundRunwayPanel';
import { touchText } from './touchText';
import { runwayBoard } from './groundRunway';
import { usePhone } from './phone';
import {
  MicIcon,
  PhoneBar,
  PhoneCall,
  PhoneMenu,
  PhoneTabs,
  initialPanel,
  latestCall,
  panelAfterTab,
  panelAfterTurn,
  runwayBadge,
  usePhoneWide,
  waitingBadge,
  type PhonePanel,
  type PhoneTab,
} from './phoneParts';
import './groundplay.css';
import { RouteHelp } from './RouteHelp';
import { routeState, type RouteState } from './groundBuild';
import { frameBoth, inView, type Insets } from '../render/groundview';
import { measureInsets, useMapFrame } from './useMapFrame';

const AP = AIRPORTS.VNKT!;
const MAP: GroundMap = GROUND_MAPS.VNKT!;
const CONTEXT = contextData as unknown as GroundContext;
const SCENERY = new GroundScenery(AP, MAP, CONTEXT);
const ATTRIBUTION =
  "The airport as planned, with its expansion finished. Routes, stands and pushbacks are the game's own. © OpenStreetMap contributors";

const SPEEDS = [1, 2, 4] as const;

const TONE_ICON = { info: 'ℹ', good: '✓', warn: '!', bad: '✕' } as const;
const TONE_LABEL = { info: 'Info', good: 'OK', warn: 'Notice', bad: 'Alert' } as const;
const TONE_COLOR = {
  info: 'var(--dim)',
  good: 'var(--green)',
  warn: 'var(--amber)',
  bad: 'var(--red)',
} as const;

const VOICE_LABEL: Record<VoiceState['status'], string> = {
  off: 'VOICE OFF',
  loading: 'LOADING VOICE MODEL',
  ready: 'READY',
  recording: 'LISTENING',
  transcribing: 'TRANSCRIBING',
  error: 'VOICE ERROR',
};

const ACTION_LABELS: Record<StripAction, string> = {
  clearance: 'Clearance',
  startup: 'Start up',
  pushNorth: 'Push north',
  pushSouth: 'Push south',
  taxi: 'Taxi…',
  holdPosition: 'Hold position',
  continueTaxi: 'Continue',
  giveWay: 'Give way to…',
  contactTower: 'Tower',
  towBack: 'Tow back',
};

/** Re-render when the ground session changes, throttled so the UI stays responsive. */
function useGroundSession(session: GroundSessionApi) {
  const [, bump] = useState(0);
  useEffect(() => {
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;
    const off = session.subscribe(() => {
      if (pending) return;
      pending = true;
      timer = setTimeout(() => {
        pending = false;
        bump((v) => v + 1);
      }, 120);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [session]);
}

function StripItem({
  ac,
  selected,
  heard,
  simTime,
  towerStyle,
  hasAdvice,
  onSelect,
}: {
  ac: Readonly<GroundAircraft>;
  selected: boolean;
  heard?: boolean;
  simTime: number;
  towerStyle?: boolean;
  hasAdvice?: boolean;
  onSelect: () => void;
}) {
  const waiting = isWaitingForPlayer(ac);
  const headOn = ac.waiting === 'headOn';
  const waitStr = waiting && ac.stoppedAt !== null ? `waiting ${formatWait(simTime - ac.stoppedAt)}` : null;
  const route = stripRouteText(ac);
  const state = stripStateText(ac);
  const cls = [
    'gp-strip',
    selected ? 'selected' : '',
    heard ? 'heard' : '',
    waiting ? 'waiting' : '',
    headOn ? 'headon' : '',
    towerStyle ? 'tower' : '',
    hasAdvice ? 'has-advice' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      class={cls}
      aria-pressed={selected}
      aria-label={`${ac.callsign}, ${ac.type}, ${route}, ${state}${waitStr ? `, ${waitStr}` : ''}`}
      onClick={onSelect}
      style={heard ? { outline: '2px solid var(--heard)', outlineOffset: '-1px' } : undefined}
    >
      <div class="gp-strip-row">
        <span class="gp-strip-cs">
          {ac.callsign}
          {hasAdvice && (
            <span class="gp-strip-advice" aria-hidden="true" title="Next instruction ready">
              {' '}
              •
            </span>
          )}
        </span>
        <span class="gp-strip-type">{ac.type}</span>
      </div>
      <div class="gp-strip-route">{route}</div>
      <div class="gp-strip-state">
        <span>{state}</span>
        {waitStr && <span class="gp-strip-wait">{waitStr}</span>}
      </div>
    </button>
  );
}

function LogEntryView({ e, clockAt }: { e: GroundLogEntry; clockAt: (t: number) => string }) {
  if (e.kind === 'system') {
    return (
      <div class="entry system" style={{ color: TONE_COLOR[e.tone] }}>
        <span>
          <b aria-hidden="true">{TONE_ICON[e.tone]}</b> <span class="sr-only">{TONE_LABEL[e.tone]}: </span>
          {e.text}
        </span>
      </div>
    );
  }
  if (e.kind === 'pilot') {
    return (
      <div class="entry pilot">
        <div class="meta">
          <span class="who" aria-hidden="true">
            {e.callsign}
          </span>
          <span aria-hidden="true">{clockAt(e.time)}</span>
        </div>
        <div>
          <span class="sr-only">{e.callsign}: </span>
          {e.text}
        </div>
      </div>
    );
  }
  return (
    <div class="entry you">
      <div class="meta">
        <span class="who">YOU</span>
        <span>{clockAt(e.time)}</span>
      </div>
      <div style={e.understood ? undefined : { color: 'var(--dim)' }}>{e.text}</div>
      {(e.callsign || e.chips.length > 0) && (
        <div class="chips">
          {e.callsign && <span class="chip cs">{e.callsign}</span>}
          {e.chips.map((c, idx) => (
            <span class="chip" key={`${c}-${idx}`}>
              {c}
            </span>
          ))}
        </div>
      )}
      {e.issues.map((iss, idx) => (
        <div class={`note ${iss.severity}`} key={`${iss.rule}-${idx}`}>
          {iss.severity === 'error' ? '✕ ' : iss.severity === 'warn' ? '! ' : '· '}
          {iss.said ? (
            <>
              <span class="gp-issue-said">“{iss.said}”</span>
              {iss.expected ? (
                <>
                  {' '}
                  — ICAO: <span class="gp-issue-expected">“{iss.expected}”</span>
                </>
              ) : null}
            </>
          ) : (
            (GROUND_RULE_TEXT[iss.rule] ?? RULE_TEXT[iss.rule] ?? iss.rule)
          )}
        </div>
      ))}
      {e.understood && e.issues.length > 0 && e.expected && (
        <div class="note info">
          ICAO: <span class="mono">“{e.expected}”</span>
        </div>
      )}
    </div>
  );
}

function previewToTaxiway(pos: P2, taxiway: string): P2[] | null {
  const start = nearestNode(MAP.graph, pos);
  if (start < 0) return null;
  let bestNode = -1;
  let bestD = Infinity;
  for (let i = 0; i < MAP.graph.nodes.length; i++) {
    for (const e of MAP.graph.adj[i]!) {
      if (e.ref === taxiway && !e.closed) {
        const n = MAP.graph.nodes[i]!;
        const d = Math.hypot(n.x - pos.x, n.z - pos.z);
        if (d < bestD) {
          bestD = d;
          bestNode = i;
        }
        break;
      }
    }
  }
  if (bestNode < 0) return null;
  const path = routeNodes(MAP.graph, start, bestNode);
  return path && path.length >= 2 ? path.map((i) => MAP.graph.nodes[i]!) : null;
}

export function GroundPlay(p: {
  session: GroundSessionApi;
  voice: VoiceState;
  draft: string;
  setDraft: (s: string) => void;
  inputRef: { current: HTMLInputElement | null };
  onPttDown: () => void;
  onPttUp: () => void;
  onEnableVoice: () => void;
  onSettings: () => void;
  onEnd: () => void;
  onFrame?: (frame: MapFrame, dtS: number) => void;
  lesson?: GroundLesson;
  lessonStep?: number;
  lessonFinished?: boolean;
  onLessonSay?: (text: string) => void;
  onNextLesson?: () => void;
}) {
  const {
    session,
    voice,
    draft,
    setDraft,
    inputRef,
    onPttDown,
    onPttUp,
    onEnableVoice,
    onSettings,
    onEnd,
    onFrame,
    lesson,
    lessonStep = 0,
    lessonFinished = false,
    onLessonSay,
    onNextLesson,
  } = p;
  useGroundSession(session);
  const phone = usePhone();
  const wide = usePhoneWide();
  const [panel, setPanel] = useState<PhonePanel>(() => initialPanel(wide, !!lesson));
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (phone) setPanel((cur) => panelAfterTurn(cur, wide, !!lesson));
  }, [phone, wide, lesson]);

  const mapCanvasRef = useRef<HTMLCanvasElement>(null);
  const trafficCanvasRef = useRef<HTMLCanvasElement>(null);
  const mapViewRef = useRef<GroundMapView | null>(null);
  const trafficViewRef = useRef<GroundTrafficView | null>(null);
  const frameRef = useRef<MapFrame | null>(null);
  const baseRef = useRef<MapFrame | null>(null);
  const dragRef = useRef(new MapGesture());
  const sizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const logRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<{ list: string[]; i: number; draft: string }>({ list: [], i: -1, draft: '' });
  const shownRef = useRef<readonly Readonly<GroundAircraft>[]>(session.sim.aircraft);

  const [frameTick, bumpFrame] = useState(0);
  const [, bumpWait] = useState(0);
  const [routeDraft, setRouteDraft] = useState<RouteDraft | null>(null);
  const [pickingGiveWayFor, setPickingGiveWayFor] = useState<string | null>(null);
  const [saidStep, setSaidStep] = useState(-1);

  useEffect(() => {
    if ((routeDraft || pickingGiveWayFor) && !wide) setPanel('none');
  }, [routeDraft !== null, pickingGiveWayFor, wide]);

  useEffect(() => {
    setSaidStep(-1);
  }, [lessonStep]);

  useEffect(() => {
    if (saidStep < 0) return;
    const t = setTimeout(() => setSaidStep(-1), 4000);
    return () => clearTimeout(t);
  }, [saidStep]);

  const lists = useMemo(() => categorizeStrips(session.sim.aircraft), [session, session.version]);
  const selectedAc = useMemo(
    () =>
      session.selected ? (session.sim.aircraft.find((a) => a.callsign === session.selected) ?? null) : null,
    [session, session.selected, session.version],
  );

  // Advice is computed once per version and at most twice a second.
  const adviceRef = useRef({
    session: null as GroundSessionApi | null,
    version: -1,
    at: 0,
    map: new Map<string, GroundCommand | null>(),
  });
  const now = Date.now();
  if (
    session !== adviceRef.current.session ||
    (session.version !== adviceRef.current.version && now - adviceRef.current.at >= 500)
  ) {
    const m = new Map<string, GroundCommand | null>();
    if (!lesson && session.mode === 'beginner') {
      for (const ac of session.sim.aircraft) m.set(ac.callsign, session.advice(ac.callsign));
    }
    adviceRef.current = { session, version: session.version, at: now, map: m };
  }
  const adviceMap = adviceRef.current.map;

  // Draft preview is recomputed when the draft changes, or at most 4 times a second as the aircraft moves.
  const previewRef = useRef({
    shape: '',
    posKey: '',
    at: 0,
    result: { points: null as readonly P2[] | null, ok: true, error: null as string | null },
  });
  const shape = routeDraft
    ? `${routeDraft.callsign}|${routeDraft.goal?.kind ?? ''}|${routeDraft.goal?.id ?? ''}|${routeDraft.via.join(',')}|${routeDraft.holdShort ?? ''}`
    : '';
  let draftPreview: { points: readonly P2[] | null; ok: boolean; error: string | null };
  if (!routeDraft || !selectedAc || routeDraft.callsign !== selectedAc.callsign) {
    draftPreview = { points: null, ok: true, error: null };
    previewRef.current = { shape, posKey: '', at: now, result: draftPreview };
  } else {
    const posKey = `${selectedAc.pos.x.toFixed(1)}|${selectedAc.pos.z.toFixed(1)}|${selectedAc.headingDeg.toFixed(0)}`;
    const shapeChanged = shape !== previewRef.current.shape;
    const moved = posKey !== previewRef.current.posKey;
    if (shapeChanged || (moved && now - previewRef.current.at >= 250)) {
      let result: { points: readonly P2[] | null; ok: boolean; error: string | null };
      if (routeDraft.goal) {
        // From a stand the way starts along the stand's own line, which the simulation knows.
        const { goal, via, holdShort } = routeDraft;
        const r =
          session.sim.previewWay?.(selectedAc.callsign, goal, via, holdShort ?? undefined) ??
          taxiRoute(
            MAP,
            { pos: selectedAc.pos, headingDeg: selectedAc.headingDeg },
            { to: goal, via, ...(holdShort ? { holdShort } : {}) },
            AP.runways,
          );
        result = r.ok
          ? { points: r.points, ok: true, error: null }
          : { points: null, ok: false, error: r.text };
      } else {
        const lastTw = routeDraft.via[routeDraft.via.length - 1];
        if (lastTw) {
          result = { points: previewToTaxiway(selectedAc.pos, lastTw), ok: true, error: null };
        } else {
          result = { points: null, ok: true, error: null };
        }
      }
      previewRef.current = { shape, posKey, at: now, result };
    }
    draftPreview = previewRef.current.result;
  }
  const draftPreviewRef = useRef(draftPreview);
  draftPreviewRef.current = draftPreview;
  const draftGoalRef = useRef(false);
  const routeStateRef = useRef<RouteState | null>(null);

  const routeStateNow =
    routeDraft && selectedAc?.callsign === routeDraft.callsign
      ? routeState({
          kind: selectedAc.kind,
          draft: routeDraft,
          stand: selectedAc.stand,
          runway: AP.config.departure,
          advisedHold: session.advisedHold(),
          error: draftPreview.error,
          type: selectedAc.type,
          map: MAP,
          mode: session.mode,
          holdRefusal: (id) => session.holdRefusal(selectedAc.callsign, id),
        })
      : null;
  routeStateRef.current = routeStateNow;
  draftGoalRef.current = routeDraft?.goal != null;

  // The place the route should end at must be on the map: moved into view once when a route is started, and
  // again only when the player asks (the label at the edge, or the Show button).
  const mover = useMapFrame(frameRef, () => bumpFrame((n) => n + 1));
  const insetsRef = useRef<Insets>({ top: 0, right: 0, bottom: 0, left: 0 });
  const goalNow =
    routeStateNow?.goals.find((g) => g.state === 'advised' || selectedAc?.kind === 'arrival') ?? null;
  const goalHidden =
    goalNow !== null && frameRef.current !== null
      ? !inView(AP, frameRef.current, goalNow.pos, insetsRef.current, 14)
      : false;
  const showGoal = () => {
    const canvas = trafficCanvasRef.current;
    const base = baseRef.current;
    const frame = frameRef.current;
    if (!canvas || !base || !frame || !goalNow || !selectedAc) return;
    insetsRef.current = measureInsets(canvas);
    const to = frameBoth(AP, base, frame, selectedAc.pos, goalNow.pos, insetsRef.current);
    if (to !== frame) mover.moveTo(to);
  };
  const showGoalRef = useRef(showGoal);
  showGoalRef.current = showGoal;
  const routeFor = routeDraft?.callsign ?? null;
  useEffect(() => {
    if (!routeFor) return;
    // two frames later the action area has its new height, and so has the map
    let id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => showGoalRef.current());
    });
    return () => cancelAnimationFrame(id);
  }, [routeFor]);
  useEffect(() => {
    if (routeFor && trafficCanvasRef.current) insetsRef.current = measureInsets(trafficCanvasRef.current);
  });

  // Tick every second while running so waiting times on strips count up.
  useEffect(() => {
    if (session.paused || session.finished) return;
    const id = setInterval(() => bumpWait((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [session, session.paused, session.finished]);

  // Clear route builder or give-way mode if selection changes away from that aircraft.
  useEffect(() => {
    if (routeDraft && routeDraft.callsign !== session.selected) setRouteDraft(null);
    if (pickingGiveWayFor && pickingGiveWayFor !== session.selected) setPickingGiveWayFor(null);
  }, [session.selected, routeDraft, pickingGiveWayFor]);

  // Redraw static map only when frame changes (or font loads).
  useEffect(() => {
    const canvas = mapCanvasRef.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return;
    if (!mapViewRef.current) mapViewRef.current = new GroundMapView(canvas);
    mapViewRef.current.draw({
      ap: AP,
      map: MAP,
      frame,
      from: null,
      to: null,
      route: null,
      highlight: null,
      scenery: SCENERY,
    });
  }, [frameTick]);

  // Reload map once font is ready.
  useEffect(() => {
    let live = true;
    void document.fonts.load('11px "Atkinson Hyperlegible Mono Variable"').finally(() => {
      mapViewRef.current = null;
      if (live) bumpFrame((n) => n + 1);
    });
    return () => {
      live = false;
    };
  }, []);

  // Resize observer for the map container.
  useEffect(() => {
    const canvas = mapCanvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.floor(entry.contentRect.width);
      const h = Math.floor(entry.contentRect.height);
      if (w <= 0 || h <= 0) return;
      const moving = mover.moving();
      mover.stop();
      const prev = sizeRef.current;
      sizeRef.current = { w, h };
      const base = fitFrame(AP, MAP, w, h);
      baseRef.current = base;
      if (frameRef.current && prev.w > 0 && prev.h > 0) {
        const old = frameRef.current;
        const zoom = old.scale / (fitFrame(AP, MAP, prev.w, prev.h).scale || 1);
        // zoom by 1: only keeps it inside the base view
        frameRef.current = zoomFrame(
          base,
          { ...base, scale: base.scale * zoom, cx: old.cx, cy: old.cy },
          1,
          w / 2,
          h / 2,
        );
      } else {
        frameRef.current = apronFrame(AP, MAP, base);
      }
      bumpFrame((n) => n + 1);
      // a move that was under way aims at the old size: start it again
      if (moving) showGoalRef.current();
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  // Single requestAnimationFrame loop: advance session time and draw live traffic.
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;
  useEffect(() => {
    let raf = 0;
    let prev: number | null = null;
    const loop = (now: number) => {
      const dtS = prev === null ? 0 : Math.min(0.25, Math.max(0, (now - prev) / 1000));
      prev = now;
      session.frame(now);
      const shown = session.shownAircraft();
      shownRef.current = shown;
      const frame = frameRef.current;
      const canvas = trafficCanvasRef.current;
      if (frame) {
        if (canvas) {
          if (!trafficViewRef.current) trafficViewRef.current = new GroundTrafficView(canvas);
          trafficViewRef.current.draw({
            ap: AP,
            frame,
            aircraft: shown,
            selected: session.selected,
            heard: session.heard,
            draft: draftPreviewRef.current.points,
            draftOk: draftPreviewRef.current.ok,
            draftGoal: draftGoalRef.current,
            goals: routeStateRef.current?.goals,
            insets: insetsRef.current,
            time: session.sim.time,
          });
        }
        onFrameRef.current?.(frame, dtS);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [session]);

  // Keep radio log scrolled to the newest (bottom) entry.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [session.log.length]);

  // Wheel zoom on the traffic canvas.
  useEffect(() => {
    const canvas = trafficCanvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      mover.stop();
      const base = baseRef.current;
      const frame = frameRef.current;
      if (!base || !frame) return;
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const k = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      frameRef.current = zoomFrame(base, frame, k, px, py);
      bumpFrame((n) => n + 1);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  // Keyboard shortcuts during route building or give-way picking.
  useEffect(() => {
    if (!routeDraft && !pickingGiveWayFor) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setRouteDraft(null);
        setPickingGiveWayFor(null);
        return;
      }
      if (!routeDraft) return;
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.key === 'Backspace') {
        e.preventDefault();
        setRouteDraft((d) => (d ? undoPick(d) : null));
      } else if (e.key === 'Enter' && !(target instanceof HTMLButtonElement)) {
        if (!routeStateRef.current?.step.canSend) return;
        const cmd = draftCommand(routeDraft);
        if (cmd) {
          e.preventDefault();
          session.send(routeDraft.callsign, [cmd]);
          setRouteDraft(null);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [routeDraft, pickingGiveWayFor, session]);

  function doZoom(k: number, px?: number, py?: number) {
    mover.stop();
    const base = baseRef.current;
    const frame = frameRef.current;
    if (!base || !frame) return;
    frameRef.current = zoomFrame(base, frame, k, px ?? frame.w / 2, py ?? frame.h / 2);
    bumpFrame((n) => n + 1);
  }

  function doPan(dx: number, dy: number) {
    mover.stop();
    const base = baseRef.current;
    const frame = frameRef.current;
    if (!base || !frame) return;
    frameRef.current = panFrame(base, frame, dx, dy);
    bumpFrame((n) => n + 1);
  }

  function doFit() {
    mover.stop();
    if (!baseRef.current) return;
    frameRef.current = baseRef.current;
    bumpFrame((n) => n + 1);
  }

  function doApron() {
    mover.stop();
    if (!baseRef.current) return;
    frameRef.current = apronFrame(AP, MAP, baseRef.current);
    bumpFrame((n) => n + 1);
  }

  function onPointerDown(e: PointerEvent) {
    mover.stop();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    dragRef.current.down(e.pointerId, e.clientX, e.clientY, e.pointerType === 'touch');
  }

  function onPointerMove(e: PointerEvent) {
    const m = dragRef.current.move(e.pointerId, e.clientX, e.clientY);
    if (!m) return;
    if (m.dx !== 0 || m.dy !== 0) doPan(m.dx, m.dy);
    if (m.k !== 1) {
      const rect = trafficCanvasRef.current?.getBoundingClientRect();
      if (rect) doZoom(m.k, m.px - rect.left, m.py - rect.top);
    }
  }

  function onPointerUp(e: PointerEvent) {
    if (!dragRef.current.up(e.pointerId)) return;

    const canvas = trafficCanvasRef.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const touch = e.pointerType === 'touch';

    const edge = trafficViewRef.current?.edgeBox;
    if (routeDraft && edge && inEdgeBox(edge, px, py, touch)) {
      showGoal();
      return;
    }

    if (routeDraft && selectedAc) {
      const groundPt = fromPx(AP, frame, px, py);
      // On touch a holding point is picked up to 22 px away.
      const pick = pickPlace(MAP, groundPt, 1 / frame.scale, touch ? 2.75 : 1);
      if (pick) {
        setRouteDraft((cur) => (cur ? addPick(cur, pick, selectedAc.kind) : null));
      }
      return;
    }

    const reach = touch ? 26 : undefined;
    const hit =
      pickAircraft(AP, frame, shownRef.current, px, py, undefined, reach) ??
      pickAircraft(AP, frame, shownRef.current, px, py, trafficViewRef.current?.labels, reach);
    if (pickingGiveWayFor) {
      if (hit && hit !== pickingGiveWayFor) {
        session.send(pickingGiveWayFor, [{ type: 'giveWay', to: hit }]);
      }
      setPickingGiveWayFor(null);
      return;
    }

    session.select(hit);
  }

  function onMapKeyDown(e: KeyboardEvent) {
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

  function runAction(action: StripAction) {
    if (!selectedAc) return;
    const cs = selectedAc.callsign;
    switch (action) {
      case 'clearance':
        session.send(cs, [{ type: 'clearance' }]);
        break;
      case 'startup':
        session.send(cs, [{ type: 'startup' }]);
        break;
      case 'pushNorth':
        session.send(cs, [{ type: 'pushback', facing: 'north' }]);
        break;
      case 'pushSouth':
        session.send(cs, [{ type: 'pushback', facing: 'south' }]);
        break;
      case 'taxi':
        setPickingGiveWayFor(null);
        setRouteDraft(emptyDraft(cs));
        break;
      case 'holdPosition':
        session.send(cs, [{ type: 'holdPosition' }]);
        break;
      case 'continueTaxi':
        session.send(cs, [{ type: 'continueTaxi' }]);
        break;
      case 'giveWay':
        setRouteDraft(null);
        setPickingGiveWayFor(cs);
        break;
      case 'contactTower':
        session.send(cs, [{ type: 'contactTower' }]);
        break;
      case 'towBack':
        session.send(cs, [{ type: 'towBack' }]);
        break;
    }
  }

  const submitDraft = (e: Event) => {
    e.preventDefault();
    if (!draft.trim()) return;
    session.transmit(draft, 'typed');
    const h = historyRef.current;
    if (h.list.at(-1) !== draft) h.list = [...h.list, draft].slice(-50);
    h.i = -1;
    setDraft('');
  };

  const recallHistory = (step: 1 | -1) => {
    const h = historyRef.current;
    const i = Math.max(-1, Math.min(h.list.length - 1, h.i + step));
    if (i === h.i) return;
    if (h.i === -1) h.draft = draft;
    h.i = i;
    setDraft(i === -1 ? h.draft : h.list[h.list.length - 1 - i]!);
  };

  const adviceCmd: GroundCommand | null =
    !lesson && session.mode === 'beginner' && selectedAc ? session.advice(selectedAc.callsign) : null;
  const advicePhrase = adviceCmd && selectedAc ? session.phraseFor(selectedAc.callsign, [adviceCmd]) : null;
  const adviceWaitText: string | null =
    !lesson && session.mode === 'beginner' && selectedAc && !adviceCmd
      ? session.adviceWait(selectedAc.callsign)
      : null;
  const actions = selectedAc ? availableActions(selectedAc, MAP) : [];
  const lessonStepNow = lesson && !lessonFinished ? lesson.steps[lessonStep] : undefined;

  const r = session.radio;
  const txClass = r.playerKeyed ? 'me' : r.current ? 'busy' : '';
  const live = voice.status === 'recording' || voice.status === 'transcribing';
  const micClass = `gp-ptt-btn${voice.status === 'recording' ? ' live' : ''}`;
  const voiceInactive = voice.status === 'off' || voice.status === 'error';

  const call = latestCall(session.log, session.radio);
  const board = runwayBoard(session.sim);
  const phoneTabs: PhoneTab[] = [];
  if (lesson) phoneTabs.push({ id: 'lesson', label: 'Lesson' });
  phoneTabs.push({
    id: 'aircraft',
    label: 'Aircraft',
    badge: waitingBadge(session.sim.aircraft),
  });
  phoneTabs.push({ id: 'runway', label: 'Runway', badge: runwayBadge(board.tone) });
  phoneTabs.push({ id: 'radio', label: 'Radio' });
  const activeTab: string | null = panel === 'none' ? (lesson ? 'lesson' : null) : panel;
  const chooseTab = (id: string) => {
    const target: PhonePanel = id === 'aircraft' || id === 'runway' || id === 'radio' ? id : 'none';
    setPanel(panelAfterTab(panel, target, wide));
  };
  // upright the sheet lies over the map: out of the way once an aircraft is chosen
  const pickStrip = (callsign: string) => {
    session.select(callsign);
    if (phone && !wide) setPanel('none');
  };
  const lessonCard = lesson && (
    <section
      class={`gp-lesson-card${phone ? ' phone-lesson' : ''}`}
      role="status"
      aria-live="polite"
      aria-label="Lesson"
    >
      {lessonFinished ? (
        <>
          <h2 class="gp-lesson-title">Lesson finished</h2>
          <div class="gp-lesson-actions">
            {onNextLesson && (
              <button type="button" class="btn small primary" onClick={onNextLesson}>
                Next lesson
              </button>
            )}
            <button type="button" class="btn small" onClick={onEnd}>
              Back to the menu
            </button>
          </div>
        </>
      ) : (
        lessonStepNow && (
          <>
            <div class="gp-lesson-head">
              <span>LESSON · {lesson.title.toUpperCase()}</span>
              <span>
                Step {lessonStep + 1} of {lesson.steps.length}
              </span>
            </div>
            <p class="gp-lesson-text">{touchText(lessonStepNow.text)}</p>
            {lessonStepNow.say && (
              <>
                <div class="gp-lesson-say">{lessonStepNow.say}</div>
                <button
                  type="button"
                  class="btn small primary"
                  disabled={saidStep === lessonStep}
                  onClick={() => {
                    onLessonSay?.(lessonStepNow.say!);
                    setSaidStep(lessonStep);
                  }}
                >
                  {saidStep === lessonStep ? 'Said' : 'Say it'}
                </button>
              </>
            )}
            {!lessonStepNow.say && !lessonStepNow.callsign && (
              <div class="gp-lesson-wait">Nothing to say now. Use 4× to speed up.</div>
            )}
          </>
        )
      )}
    </section>
  );
  const menu = menuOpen && (
    <PhoneMenu onClose={() => setMenuOpen(false)}>
      <div class="phone-menu-head">
        <h2>Menu</h2>
      </div>
      <div class="phone-menu-facts mono">
        <div>{session.clock}</div>
        <div>{session.station.mhz}</div>
      </div>
      <div class="phone-menu-actions">
        <button
          type="button"
          class="btn"
          onClick={() => {
            setMenuOpen(false);
            onSettings();
          }}
        >
          Settings
        </button>
        <button
          type="button"
          class="btn"
          onClick={() => {
            setMenuOpen(false);
            onEnd();
          }}
        >
          End
        </button>
      </div>
      <p class="dim">{ATTRIBUTION}</p>
    </PhoneMenu>
  );

  return (
    <div class={`gp-app${phone ? ' phone-game' : ''}`} data-panel={phone ? panel : undefined}>
      {phone ? (
        <PhoneBar
          paused={session.paused}
          speed={session.speed}
          speeds={SPEEDS}
          setPaused={(v) => session.setPaused(v)}
          setSpeed={(v) => session.setSpeed(v)}
          menuOpen={menuOpen}
          onMenu={() => setMenuOpen((v) => !v)}
        >
          {!lesson && (
            <span>
              Score{' '}
              <b style={{ color: session.score < 0 ? 'var(--red)' : 'var(--green)' }}>
                {session.score.toLocaleString('en')}
              </b>
            </span>
          )}
          <span>
            {session.stats.arrivals} in {session.stats.departures} out
          </span>
        </PhoneBar>
      ) : (
        <header class="topbar gp-topbar">
          <div class="brand">
            <span class="brand-name">Kathmandu Ground</span>
            <span class="mono dim">{session.station.mhz}</span>
          </div>
          <div class="gp-stats mono">
            <div>{session.clock}</div>
            <div>
              {session.stats.arrivals} in {session.stats.departures} out
            </div>
            {!lesson && (
              <div>
                <span class="dim">Score </span>
                <span style={{ color: session.score < 0 ? 'var(--red)' : 'var(--green)' }}>
                  {session.score.toLocaleString('en')}
                </span>
              </div>
            )}
          </div>
          <div class="spacer" />
          <div class="seg" role="group" aria-label="Simulation speed">
            {SPEEDS.map((s) => (
              <button
                type="button"
                key={s}
                aria-pressed={session.speed === s}
                onClick={() => session.setSpeed(s)}
              >
                {s}×
              </button>
            ))}
          </div>
          <button
            type="button"
            class="btn"
            aria-pressed={session.paused}
            onClick={() => session.setPaused(!session.paused)}
          >
            {session.paused ? 'Resume' : 'Pause'}
          </button>
          <div class="seg" role="group" aria-label="Map zoom">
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
          <button type="button" class="btn" onClick={onSettings}>
            Settings
          </button>
          <button type="button" class="btn" onClick={onEnd}>
            End
          </button>
        </header>
      )}

      <div class="gp-body">
        <aside class="gp-left" aria-label="Flight strips">
          <RunwayPanel session={session} />
          <div class="panel-title">
            <span>Arrivals</span>
            <span>{lists.arrivals.length}</span>
          </div>
          <div class="gp-strips">
            {lists.arrivals.map((ac) => (
              <StripItem
                key={ac.id}
                ac={ac}
                selected={session.selected === ac.callsign}
                heard={session.heard === ac.callsign}
                simTime={session.sim.time}
                hasAdvice={
                  !lesson && session.mode === 'beginner' && (adviceMap.get(ac.callsign) ?? null) !== null
                }
                onSelect={() => pickStrip(ac.callsign)}
              />
            ))}
            {!lists.arrivals.length && (
              <span class="dim" style="padding:2px 4px">
                None.
              </span>
            )}
          </div>

          <div class="panel-title">
            <span>Ready at the stand</span>
            <span>{lists.readyAtStand.length}</span>
          </div>
          <div class="gp-strips">
            {lists.readyAtStand.map((ac) => (
              <StripItem
                key={ac.id}
                ac={ac}
                selected={session.selected === ac.callsign}
                heard={session.heard === ac.callsign}
                simTime={session.sim.time}
                hasAdvice={
                  !lesson && session.mode === 'beginner' && (adviceMap.get(ac.callsign) ?? null) !== null
                }
                onSelect={() => pickStrip(ac.callsign)}
              />
            ))}
            {!lists.readyAtStand.length && (
              <span class="dim" style="padding:2px 4px">
                None.
              </span>
            )}
          </div>

          <div class="panel-title">
            <span>Departures taxiing</span>
            <span>{lists.departuresTaxiing.length}</span>
          </div>
          <div class="gp-strips">
            {lists.departuresTaxiing.map((ac) => (
              <StripItem
                key={ac.id}
                ac={ac}
                selected={session.selected === ac.callsign}
                heard={session.heard === ac.callsign}
                simTime={session.sim.time}
                towerStyle={ac.comms === 'tower'}
                hasAdvice={
                  !lesson && session.mode === 'beginner' && (adviceMap.get(ac.callsign) ?? null) !== null
                }
                onSelect={() => pickStrip(ac.callsign)}
              />
            ))}
            {!lists.departuresTaxiing.length && (
              <span class="dim" style="padding:2px 4px">
                None.
              </span>
            )}
          </div>
        </aside>

        <div class="gp-center">
          <main class="gp-map-wrap">
            <canvas ref={mapCanvasRef} class="gp-canvas" aria-hidden="true" />
            <canvas
              ref={trafficCanvasRef}
              class={`gp-canvas gp-traffic-canvas${routeDraft || pickingGiveWayFor ? ' picking' : ''}`}
              role="img"
              aria-label={touchText(
                'Kathmandu ground control map. Click an aircraft to select it, drag to pan, scroll or use plus and minus to zoom, arrow keys to pan.',
              )}
              tabIndex={0}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={(e) => {
                dragRef.current.cancel(e.pointerId);
              }}
              onLostPointerCapture={(e) => {
                dragRef.current.cancel(e.pointerId);
              }}
              onKeyDown={onMapKeyDown}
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
            {session.paused && (
              <div class="gp-paused-banner" role="status">
                PAUSED
              </div>
            )}
            {!phone && lessonCard}
            <div class="gp-attribution">{phone ? '© OpenStreetMap contributors' : ATTRIBUTION}</div>
          </main>

          {phone && lessonCard}
          {selectedAc && (
            <section class="gp-action-area" aria-label="Selected aircraft actions">
              {adviceCmd && advicePhrase && !(phone && routeStateNow) && (
                <div class="gp-help-line">
                  <span>Say: "{advicePhrase}"</span>
                  <button
                    type="button"
                    class="btn small"
                    onClick={() => session.send(selectedAc.callsign, [adviceCmd])}
                  >
                    Say it
                  </button>
                </div>
              )}
              {adviceWaitText && !(phone && routeStateNow) && (
                <div class="gp-help-line">
                  <span>{adviceWaitText}</span>
                </div>
              )}

              {routeDraft && routeStateNow && routeDraft.callsign === selectedAc.callsign ? (
                <RouteHelp
                  ac={selectedAc}
                  draft={routeDraft}
                  step={routeStateNow.step}
                  session={session}
                  map={MAP}
                  runways={AP.runways}
                  setDraft={setRouteDraft}
                  onSend={(cmd) => {
                    session.send(selectedAc.callsign, [cmd]);
                    setRouteDraft(null);
                  }}
                  onCancel={() => setRouteDraft(null)}
                  showGoal={goalNow && goalHidden ? { label: `Show ${goalNow.id}`, onShow: showGoal } : null}
                />
              ) : pickingGiveWayFor === selectedAc.callsign ? (
                <div class="gp-actions">
                  <span class="dim">{touchText('Click an aircraft on the map to give way to')}</span>
                  <button type="button" class="btn small" onClick={() => setPickingGiveWayFor(null)}>
                    Cancel
                  </button>
                </div>
              ) : (
                actions.length > 0 && (
                  <div class="gp-actions">
                    {actions.map((act) => (
                      <button
                        type="button"
                        key={act}
                        class={`btn small${act === 'towBack' ? ' warn' : ''}`}
                        onClick={() => runAction(act)}
                      >
                        {ACTION_LABELS[act]}
                      </button>
                    ))}
                  </div>
                )
              )}
            </section>
          )}
        </div>

        <aside class="gp-right" aria-label="Radio">
          <div class="radio-head">
            <div class="panel-title">
              <span>RADIO</span>
              <span class="mono" style="color:var(--text2);letter-spacing:0">
                {session.station.mhz}
              </span>
            </div>
            <div class={`tx ${txClass}`} role="status" aria-live="polite">
              <span class="dot" />
              {r.playerKeyed ? (
                <span>
                  <b class="mono">YOU</b> <span class="dim">transmitting</span>
                </span>
              ) : r.current ? (
                <span>
                  <b class="mono">{r.current.from}</b> <span class="dim">transmitting</span>
                </span>
              ) : (
                <span class="dim">Frequency clear{r.waiting ? ` · ${r.waiting} waiting` : ''}</span>
              )}
            </div>
          </div>
          <div ref={logRef} class="log" role="log" aria-live="polite" aria-label="Radio log" tabIndex={0}>
            {session.log.slice(-300).map((e) => (
              <LogEntryView key={e.id} e={e} clockAt={(t) => session.clockAt(t)} />
            ))}
            {!session.log.length && <span class="dim">Transmissions will appear here.</span>}
          </div>
        </aside>
      </div>

      {phone && <PhoneCall call={call} onOpen={() => setPanel('radio')} />}
      {phone && <PhoneTabs tabs={phoneTabs} active={activeTab} onSelect={chooseTab} />}

      <footer class="pttbar">
        {phone ? (
          <button
            type="button"
            class={`gp-ptt-btn phone-mic${voice.status === 'recording' ? ' live' : voiceInactive ? ' off' : ''}`}
            aria-label={voiceInactive ? 'Turn on voice' : 'Hold to talk'}
            aria-pressed={voice.status === 'recording'}
            onPointerDown={(e) => {
              if (voiceInactive) return onEnableVoice();
              (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
              onPttDown();
            }}
            onPointerUp={() => voice.status === 'recording' && onPttUp()}
            onPointerCancel={() => voice.status === 'recording' && onPttUp()}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                e.preventDefault();
                if (voiceInactive) onEnableVoice();
                else onPttDown();
              }
            }}
            onKeyUp={(e) => (e.key === 'Enter' || e.key === ' ') && voice.status === 'recording' && onPttUp()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <MicIcon />
          </button>
        ) : voiceInactive ? (
          <button type="button" class="btn" onClick={onEnableVoice}>
            Turn on voice
          </button>
        ) : (
          <button
            type="button"
            class={micClass}
            aria-label="Hold to talk"
            aria-pressed={voice.status === 'recording'}
            onPointerDown={(e) => {
              (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
              onPttDown();
            }}
            onPointerUp={onPttUp}
            onPointerCancel={onPttUp}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                e.preventDefault();
                onPttDown();
              }
            }}
            onKeyUp={(e) => (e.key === 'Enter' || e.key === ' ') && onPttUp()}
          >
            Hold to talk
          </button>
        )}

        <div class="ptt-mid">
          <div class="ptt-line" role="status" aria-live="polite">
            <span
              class="ptt-state"
              style={
                voice.status === 'error'
                  ? { color: 'var(--red)' }
                  : voice.status === 'off'
                    ? { color: 'var(--dim)' }
                    : undefined
              }
            >
              {VOICE_LABEL[voice.status]}
            </span>
            {voice.status === 'loading' && (
              <span
                class="progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(voice.progress * 100)}
              >
                <div style={{ width: `${voice.progress * 100}%` }} />
              </span>
            )}
            <span>
              {touchText(
                voice.message ??
                  (voice.status === 'off'
                    ? 'voice is off · type an instruction below'
                    : voice.status === 'ready'
                      ? 'hold Space to talk · type below'
                      : ''),
              )}
            </span>
            {session.heard && <span class="chip cs">{session.heard}</span>}
          </div>

          {live ? (
            <div class="transcript">
              {voice.partial || <span class="dim">…</span>}
              <span style="color:var(--blue)">▍</span>
            </div>
          ) : (
            <form onSubmit={submitDraft}>
              <input
                ref={inputRef}
                class="cmd-input"
                type="text"
                value={draft}
                onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
                  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    recallHistory(e.key === 'ArrowUp' ? 1 : -1);
                  }
                }}
                placeholder="Type an instruction, for example: taxi to stand 5 via foxtrot"
                aria-label={touchText('Type an instruction and press Enter to send')}
                autocomplete="off"
                spellcheck={false}
                enterkeyhint={phone ? 'send' : undefined}
              />
              {phone && draft.trim() && (
                <button type="submit" class="btn primary phone-send">
                  Send
                </button>
              )}
            </form>
          )}
        </div>
      </footer>
      {menu}
    </div>
  );
}
