import { useEffect, useRef, useState } from 'preact/hooks';
import { approachName, runwayById } from '../core';
import { AIRPORT, stationPlace } from '../game/airport';
import type { Session } from '../game/session';
import { fitRange, hitTest, zoomView, type HitMap, type Scene, type View } from '../render/common';
import { forgetWidths } from '../render/fields';
import { UI_FONT } from '../render/font';
import { MapGesture } from '../render/gesture';
import { drawModern } from '../render/modern/scope';
import { SCOPE } from '../render/scopePalette';
import { sounds } from '../sound/sounds';
import { activeTheme } from './themes';
import { drawRealistic, type RealisticOptions } from '../render/realistic/scope';
import { touchText } from './touchText';
import { isTouch, usePhone } from './phone';

interface Props {
  session: Session;
  realistic: boolean;
  /** Realistic-mode display options driven by the DCB. */
  dcb: RealisticOptions;
  /** Range in NM; changing it re-centres the scope. */
  range: number;
  recenter: number;
  onCycleRange: () => void;
  onToggleHeadings: () => void;
  onToggleKey: () => void;
}

/** The radar canvas. Owns the frame loop: advances the session, then draws. */
export function ScopeView({
  session,
  realistic,
  dcb,
  range,
  recenter,
  onCycleRange,
  onToggleHeadings,
  onToggleKey,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const view = useRef<View>({ cx: 0, cy: 2, scale: 8, w: 800, h: 600 });
  const hit = useRef<HitMap>({ targets: [], labels: [] });
  const live = useRef({ session, realistic, dcb, phone: false });
  const phone = usePhone();
  live.current = { session, realistic, dcb, phone };
  const [, setTick] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    const resize = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const first = view.current.w === 800 && view.current.h === 600;
      view.current.w = Math.max(100, r.width);
      view.current.h = Math.max(100, r.height);
      canvas.width = Math.round(view.current.w * dpr);
      canvas.height = Math.round(view.current.h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (first) fitRange(view.current, range);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();
    void Promise.all(['', '700 '].map((w) => document.fonts.load(`${w}12.5px ${UI_FONT}`))).finally(
      forgetWidths,
    );
    let raf = 0;
    const frame = (now: number) => {
      const { session: s, realistic: real, dcb: opts, phone: small } = live.current;
      s.frame(now);
      const st = s.settings;
      const scene: Scene = {
        sim: s.sim,
        selectedId: s.selectedId,
        heardId: s.heardId,
        tickFraction: s.tickFraction,
        showTrails: st.showTrails,
        showIntent: st.showIntent && (s.mode === 'beginner' || !real),
        showConflicts: s.mode === 'beginner' || !real,
        showHeadings: st.showHeadings,
        isNew: (cs) => !s.wasContacted(cs),
        guide: s.finished ? undefined : s.lesson?.guide,
        halos: s.halos,
        labelsInside: small,
      };
      // conflict alert: predicted conflicts chime only where the scope shows them
      sounds.room(
        scene.showConflicts ? s.sim.conflicts : s.sim.conflicts.filter((c) => c.kind !== 'predicted'),
      );
      const t0 = performance.now();
      hit.current = real
        ? drawRealistic(ctx, view.current, scene, AIRPORT, opts)
        : drawModern(ctx, view.current, scene, AIRPORT, SCOPE[activeTheme()].scope);
      // dev-only hooks for performance checks and debugging
      if (import.meta.env.DEV)
        Object.assign(window, { __vectors: s, __drawMs: performance.now() - t0, __sounds: sounds });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      sounds.stop();
    };
  }, []);

  useEffect(() => {
    fitRange(view.current, range);
    // lessons: centre on the path to fly, a little low so the lesson card does not cover its far end
    const g = session.lesson?.guide;
    if (g) {
      const xs = g.path.map((p) => p.x);
      const ys = g.path.map((p) => p.y);
      view.current.cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      view.current.cy = (Math.min(...ys) + Math.max(...ys)) / 2 + 3;
    }
  }, [range, recenter, session]);

  const gesture = useRef(new MapGesture());
  const local = (e: MouseEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (e: PointerEvent) => {
    gesture.current.down(e.pointerId, e.clientX, e.clientY, e.pointerType === 'touch');
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    const m = gesture.current.move(e.pointerId, e.clientX, e.clientY);
    if (!m) return;
    const v = view.current;
    v.cx -= m.dx / v.scale;
    v.cy += m.dy / v.scale;
    if (m.k !== 1) {
      const r = canvasRef.current!.getBoundingClientRect();
      zoomView(v, m.k, m.px - r.left, m.py - r.top, 2.5, 60);
    }
  };
  const onUp = (e: PointerEvent) => {
    if (gesture.current.up(e.pointerId)) {
      const p = local(e);
      const reach = e.pointerType === 'touch' ? 30 : 16;
      session.select(hitTest(hit.current, p.x, p.y, reach));
      setTick((t) => t + 1);
    }
  };
  const onCancel = (e: PointerEvent) => {
    gesture.current.cancel(e.pointerId);
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const v = view.current;
    v.scale = Math.max(3, Math.min(60, v.scale * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
  };

  const count = session.sim.aircraft.length;
  const touch = isTouch();
  return (
    <>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`Radar scope with ${count} aircraft around ${stationPlace(AIRPORT)}. Use the flight strips to select aircraft with the keyboard.`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onCancel}
        onLostPointerCapture={onCancel}
        onWheel={onWheel}
      />
      {!realistic && !phone && session.settings.showKey && (
        <div class="scope-legend" role="group" aria-label="Colour key">
          <span>
            <i style="background:var(--blue)" />
            Selected / heard
          </span>
          <span>
            <i style="background:var(--green)" />
            Established {approachName(runwayById(AIRPORT, AIRPORT.config.landing))}
          </span>
          <span>
            <i style="background:var(--amber)" />
            Conflict
          </span>
          <span>
            <i style="height:0;width:14px;border-top:1px dashed var(--dim)" />
            Cleared route
          </span>
          <span>▼ Departure</span>
        </div>
      )}
      {(!realistic || phone) && (
        <div class="scope-tools">
          <button type="button" class="chipbtn" onClick={onCycleRange} title="Change range and re-centre">
            Range {range} NM
          </button>
          <button
            type="button"
            class="chipbtn"
            disabled={session.selectedId === null}
            aria-pressed={session.selectedId !== null && session.halos.has(session.selectedId)}
            onClick={() => session.selectedId !== null && session.toggleHalo(session.selectedId)}
            title={touchText(
              `${AIRPORT.separationNm ?? 3} NM separation ring around the selected aircraft (key H)`,
            )}
          >
            {touch ? (
              'Halo'
            ) : (
              <>
                Halo <kbd>H</kbd>
              </>
            )}
          </button>
          <button
            type="button"
            class="chipbtn"
            aria-pressed={session.settings.showHeadings}
            onClick={onToggleHeadings}
            title={touchText(
              'Compass rose around the selected aircraft, or the airport, and headings in the data blocks (key C)',
            )}
          >
            {touch ? (
              'Headings'
            ) : (
              <>
                Headings <kbd>C</kbd>
              </>
            )}
          </button>
          {!phone && (
            <button
              type="button"
              class="chipbtn"
              aria-pressed={session.settings.showKey}
              onClick={onToggleKey}
              title="What the colours and symbols mean"
            >
              Key
            </button>
          )}
        </div>
      )}
    </>
  );
}
