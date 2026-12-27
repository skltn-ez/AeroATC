import { render } from 'preact';
import '@fontsource-variable/inter';
import '@fontsource-variable/atkinson-hyperlegible-next';
import '@fontsource-variable/atkinson-hyperlegible-mono';
import './ui/styles.css';
import './ui/phone.css';
import { AIRPORT } from './game/airport';
import { DEFAULT_SETTINGS, load } from './game/settings';
import { applyTheme } from './ui/themes';
import { App } from './ui/App';
import { watchPhone } from './ui/phone';

applyTheme(load('settings', DEFAULT_SETTINGS).theme);
watchPhone();
document.title = `AeroATC — ${AIRPORT.frequencies.approach.name}`;
render(<App />, document.getElementById('app')!);

// Development only: the Point button, for saying exactly what on the page is meant.
if (import.meta.env.DEV) void import('./dev/pointAt').then((m) => m.startPointAt());

// Cross-origin isolation for multi-threaded speech recognition (public/coi.js). The first visit reloads once
// when the service worker takes over; a browser that still isn't isolated after that (no credentialless
// support, e.g. Safari) just stays on one thread.
if (import.meta.env.PROD && !crossOriginIsolated && 'serviceWorker' in navigator) {
  const first = !navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./coi.js').then(
    () => first && navigator.serviceWorker.addEventListener('controllerchange', () => location.reload()),
    () => {},
  );
}
