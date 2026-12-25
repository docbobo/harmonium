/* VOLUME OSD (design-volume-osd) — the volume key's transient drawer.
   Modelled on probe-mute.mjs. RENDERED AT 350×582 — the devices' real
   CSS viewport (the np-styles matrix's pinned size; never widen).

   Covers: open on the bound volume key with the ARC-less default;
   renew without re-navigation; mute glyph + optimistic flip; timer
   dismiss restoring the opener; detail pages (brightness = no OSD,
   media_player = OSD on the VIEWED player); the activity's "none";
   Back's dismiss+replay vs touch-Back's dismiss-only; focus restore;
   and the unknown-level ruling (no readable level, no OSD). */
import { chromium } from 'playwright-core';
const STATES = {
  'media_player.ma_sonos_basement': { s: 'playing', a: {
    friendly_name: 'Basement Sonos', volume_level: 0.34,
    is_volume_muted: false, supported_features: 84351 } },
  'media_player.porch_speaker': { s: 'playing', a: {
    friendly_name: 'Porch Speaker', volume_level: 0.5,
    is_volume_muted: false, supported_features: 84351 } },
  'media_player.no_level': { s: 'playing', a: {
    friendly_name: 'Dumb Amp', is_volume_muted: false,
    supported_features: 4 } },          /* VOLUME_UP/DOWN only, no SET */
  'light.porch_lamp': { s: 'on', a: {
    friendly_name: 'Porch Lamp', brightness: 128 } },
  'select.harmonium_porch_activity': { s: 'music', a: { options: [] } },
};
/* the stock shape, injected into the fixture config (self-contained
   per tests/README — the Studio's plant is probe-stock-sync's job) */
const OSD_CONTROLLER = {
  name: "Volume OSD", gen: 1, class: "group", view_kind: "library",
  type: "library", drawer: true, osd: { seconds: 0.6 },
  focus_ring: "off",
  control_target: { label: "$activity.name", pass_through: [] },
  grid: { columns: 2, tile_style: "card" },
  sections: [{ tiles: [{
    id: "vol_osd", type: "volume_osd", span: 2,
    entity: "$context.volume", level_entity: "$context.volume_level",
    icon: "material:speaker", h: "60vh" }] }],
};
const EXEC = process.env.HARMONIUM_CHROMIUM_PATH || '/opt/pw-browsers/chromium';
const b = await chromium.launch({ executablePath: EXEC });
const ctx = await b.newContext({ viewport: { width: 350, height: 582 } });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', e => errs.push(String(e.message).slice(0, 150)));
await p.addInitScript((STATES) => {
  localStorage.setItem('hakr_token', 't');
  localStorage.setItem('hakr_host', 'localhost:8482');
  window._calls = [];
  window.WebSocket = class {
    constructor() { setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: 'auth_required' }) }), 20); }
    send(m) { const msg = JSON.parse(m);
      const reply = (o) => setTimeout(() => this.onmessage?.({ data: JSON.stringify(o) }), 15);
      if (msg.type === 'auth') reply({ type: 'auth_ok' });
      else if (msg.type === 'subscribe_entities') {
        reply({ type: 'result', id: msg.id, success: true, result: null });
        const a = {}; (msg.entity_ids || []).forEach(e => { if (STATES[e]) a[e] = STATES[e]; });
        reply({ type: 'event', id: msg.id, event: { a } });
      } else { if (msg.type === 'call_service') window._calls.push(msg);
        reply({ type: 'result', id: msg.id, success: true, result: null }); }
    }
    close() {}
  };
}, STATES);
await p.goto('http://localhost:8482/index.html');
await p.waitForTimeout(900);
await p.evaluate((OSD) => {
  CONFIG.controllers.volume_osd = OSD;
  navigate('controller:music');
}, OSD_CONTROLLER);
await p.waitForTimeout(500);

const r = {};
const osdState = () => p.evaluate(() => ({
  screen: S.screen,
  stackLen: S.stack.length,
  osd: !!(S.osd && S.osd.active),
  target: S.osd && S.osd.target,
  pct: document.querySelector('.vosd-pct')?.textContent.trim(),
  label: document.querySelector('.tile.wgt-volume_osd .lbl')?.textContent,
  muted: !!document.querySelector('.tile.wgt-volume_osd.muted'),
  focusId: S.focusId,
}));
const volCalls = () => p.evaluate(() =>
  window._calls.filter(c => c.domain === 'media_player' || c.domain === 'light'));
const tgt = c => (c.target && (Array.isArray(c.target.entity_id) ?
  c.target.entity_id.join(',') : c.target.entity_id)) || '';

/* 1 · first press opens the drawer, optimistic level on the dial
     (read EARLY — the 0.6s dismiss timer would race a longer wait) */
await p.evaluate(() => act('vol_up', true));
await p.waitForTimeout(120);
r.opened = await osdState();
r.calls1 = (await volCalls()).map(c => c.domain + '.' + c.service + '→' + tgt(c));

/* 2 · a repeat renews without navigating again */
await p.evaluate(() => act('vol_up', true));
await p.waitForTimeout(120);
r.renewed = await osdState();

/* 3 · mute joins the same drawer, flipped optimistically */
await p.evaluate(() => act('mute', true));
await p.waitForTimeout(120);
r.muted = await osdState();
r.muteCall = (await volCalls()).map(c => c.service + ':' +
  JSON.stringify(c.service_data)).filter(s => s.includes('volume_mute'));

/* 4 · the timer dismisses back to the opener (seconds: 0.6 above) */
await p.waitForTimeout(900);
r.dismissed = await osdState();

/* 5 · a light detail page: brightness nudge, NO drawer */
await p.evaluate(() => navigate('detail:light.porch_lamp'));
await p.waitForTimeout(300);
await p.evaluate(() => act('vol_up', true));
await p.waitForTimeout(200);
r.lightPage = await osdState();
r.lightCall = (await volCalls()).filter(c => c.domain === 'light')
  .map(c => c.service + ':' + JSON.stringify(c.service_data));

/* 6 · a media_player detail page: the drawer shows the VIEWED player */
await p.evaluate(() => navigate('detail:media_player.porch_speaker'));
await p.waitForTimeout(300);
await p.evaluate(() => act('vol_up', true));
await p.waitForTimeout(300);
r.mpDetail = await osdState();
r.setCall = (await volCalls()).filter(c => c.service === 'volume_set')
  .map(c => JSON.stringify(c.service_data));

/* 7 · Back dismisses AND replays under the opener's routing (the
     opener here is a plain panel page → it goes one level up) */
await p.evaluate(() => act('back', true));
await p.waitForTimeout(300);
r.afterPhysBack = await osdState();

/* 8 · the activity's "none" suppresses the drawer, never the key */
await p.evaluate(() => {
  CONFIG.activities.music.volume_osd = 'none';
  navigate('controller:music');
});
await p.waitForTimeout(300);
const beforeNone = await volCalls();
await p.evaluate(() => act('vol_up', true));
await p.waitForTimeout(300);
r.suppressed = await osdState();
r.noneStillSent = (await volCalls()).length - beforeNone.length;
await p.evaluate(() => { delete CONFIG.activities.music.volume_osd; });

/* 9 · unknown level, no OSD — the command still runs */
await p.evaluate(() => navigate('detail:media_player.no_level'));
await p.waitForTimeout(300);
await p.evaluate(() => act('vol_up', true));
await p.waitForTimeout(200);
r.noLevel = await osdState();

/* 10 · touch Back dismisses only (no replay), focus restored */
await p.evaluate(() => {
  navigate('controller:music');
  setFocus('m_np');
});
await p.waitForTimeout(200);
await p.evaluate(() => act('vol_up', true));
await p.waitForTimeout(200);
await p.evaluate(() => act('back'));            /* touch: phys falsy */
await p.waitForTimeout(300);
r.touchBack = await osdState();

console.log(JSON.stringify({ r, errs }));
await b.close();
