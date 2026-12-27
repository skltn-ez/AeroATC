import type { ComponentChild } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { GroundAircraft } from '../core/ground/types';
import { isWaitingForPlayer, stripStateText } from './groundStrips';
import { useDialog } from './overlays';

/** Which lower panel the phone shows. `none` means no sheet (or the lesson tab in a lesson). */
export type PhonePanel = 'aircraft' | 'radio' | 'help' | 'runway' | 'none';

export type PhoneCallTx = 'me' | 'busy' | '';

export interface CallLogEntry {
  kind: 'you' | 'pilot' | 'system';
  callsign?: string | null;
  text?: string;
}

/**
 * The one line in the call strip: the newest pilot or player call. While somebody transmits, theirs, with the
 * colour of the dot; or just who it is, until their words are in the log.
 */
export function latestCall(
  log: readonly CallLogEntry[],
  radio: { playerKeyed: boolean; current: { from: string } | null },
): { text: string; tx: PhoneCallTx } {
  if (radio.playerKeyed) return { text: 'YOU transmitting', tx: 'me' };
  let i = log.length - 1;
  while (i >= 0 && log[i]!.kind === 'system') i--;
  const last = log[i];
  const from = radio.current?.from;
  if (from && !(last?.kind === 'pilot' && last.callsign === from))
    return { text: `${from} transmitting`, tx: 'busy' };
  const tx = from ? 'busy' : '';
  if (!last) return { text: 'No radio calls yet', tx };
  return { text: `${last.kind === 'pilot' ? (last.callsign ?? '') : 'YOU'}: ${last.text ?? ''}`, tx };
}

/** Tapping a tab upright closes the open sheet; sideways the sheet stays open. */
export function panelAfterTab(current: PhonePanel, target: PhonePanel, wide: boolean): PhonePanel {
  return wide || current !== target ? target : 'none';
}

/** Turning the phone sideways with no panel open shows the aircraft list. */
export function panelAfterTurn(current: PhonePanel, wide: boolean, lesson = false): PhonePanel {
  return wide && current === 'none' && !lesson ? 'aircraft' : current;
}

/** The panel a fresh phone game starts with. */
export function initialPanel(wide: boolean, lesson = false): PhonePanel {
  return wide && !lesson ? 'aircraft' : 'none';
}

export interface CallingAircraft {
  callsign: string;
  comms: string;
  landClear?: boolean;
  takeoffClear?: boolean;
}

/** How many aircraft are calling the player, as the strips mark them. */
export function callingBadge(
  aircraft: readonly CallingAircraft[],
  mine: string,
  wasContacted: (callsign: string) => boolean,
): number | null {
  const n = aircraft.filter(
    (ac) => ac.comms === mine && !ac.landClear && !ac.takeoffClear && !wasContacted(ac.callsign),
  ).length;
  return n > 0 ? n : null;
}

/** How many ground aircraft wait for the player, at the stand too (their strips say so). */
export function waitingBadge(aircraft: readonly Readonly<GroundAircraft>[]): number | null {
  const n = aircraft.filter(
    (ac) => isWaitingForPlayer(ac) || (ac.comms === 'ground' && stripStateText(ac) === 'waiting for you'),
  ).length;
  return n > 0 ? n : null;
}

/** The runway tab shows a bang when the runway is busy or needs attention. */
export function runwayBadge(tone: 'ok' | 'busy' | 'warn'): '!' | null {
  return tone === 'ok' ? null : '!';
}

/** Follows the `phone-wide` class that watchPhone() keeps on <html>. */
export function usePhoneWide(): boolean {
  const [wide, setWide] = useState(() => document.documentElement.classList.contains('phone-wide'));
  useEffect(() => {
    const update = () => setWide(document.documentElement.classList.contains('phone-wide'));
    update();
    addEventListener('resize', update);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', update);
    return () => {
      removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
    };
  }, []);
  return wide;
}

export function MicIcon({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      aria-hidden="true"
    >
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}

export function PhoneBar({
  paused,
  speed,
  speeds,
  setPaused,
  setSpeed,
  menuOpen,
  onMenu,
  children,
}: {
  paused: boolean;
  speed: number;
  speeds: readonly number[];
  setPaused: (paused: boolean) => void;
  setSpeed: (speed: number) => void;
  menuOpen: boolean;
  onMenu: () => void;
  children: ComponentChild;
}) {
  return (
    <header class="phone-bar">
      <button
        type="button"
        class="btn phone-icon-btn"
        aria-label={paused ? 'Resume' : 'Pause'}
        aria-pressed={paused}
        onClick={() => setPaused(!paused)}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.2"
          aria-hidden="true"
        >
          <path d={paused ? 'M7 4l13 8-13 8z' : 'M8 5v14M16 5v14'} />
        </svg>
      </button>
      <button
        type="button"
        class="btn mono phone-speed"
        aria-label={`Simulation speed ${speed} times. Tap to change.`}
        onClick={() => setSpeed(speeds[(speeds.indexOf(speed) + 1) % speeds.length]!)}
      >
        {speed}×
      </button>
      <div class="phone-facts mono">{children}</div>
      <button
        type="button"
        class="btn phone-menu-btn"
        aria-label="Menu"
        aria-expanded={menuOpen}
        onClick={onMenu}
      >
        Menu
      </button>
    </header>
  );
}

/** A sheet menu over the game: closes on Escape, a tap outside and the Close button. It never pauses. */
export function PhoneMenu({ onClose, children }: { onClose: () => void; children: ComponentChild }) {
  const ref = useDialog(onClose);
  return (
    <div class="overlay phone-menu-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} class="dialog phone-menu" role="dialog" aria-modal="true" aria-label="Menu">
        {children}
        <div class="dialog-actions">
          <button type="button" class="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export function PhoneCall({ call, onOpen }: { call: { text: string; tx: PhoneCallTx }; onOpen: () => void }) {
  return (
    <button
      type="button"
      class={`phone-call tx ${call.tx}`}
      aria-label={`Radio panel: ${call.text}`}
      onClick={onOpen}
    >
      <span class="dot" aria-hidden="true" />
      <span class="phone-call-text">{call.text}</span>
    </button>
  );
}

export interface PhoneTab {
  id: string;
  label: string;
  badge?: string | number | null;
}

export function PhoneTabs({
  tabs,
  active,
  onSelect,
}: {
  tabs: readonly PhoneTab[];
  active: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div class="phone-tabs" role="tablist">
      {tabs.map((tab) => (
        <button
          type="button"
          key={tab.id}
          role="tab"
          data-tab={tab.id}
          aria-selected={active === tab.id}
          onClick={() => onSelect(tab.id)}
        >
          {tab.label}
          {tab.badge != null && <span class="phone-badge">{tab.badge}</span>}
        </button>
      ))}
    </div>
  );
}
