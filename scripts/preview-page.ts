/**
 * The preview page: one self-contained HTML file that plays a song excerpt and
 * moves the chart with it.
 *
 * The markup, the styles and the drawing are the owner's singing-screen mock,
 * ported whole — the same phone frame, status bar, video pip, note readout,
 * stage, lyric line and controls, with the same numbers. What the mock filled
 * with a hand-written phrase this page fills from `chart/layout.ts`, and what
 * the mock froze at one instant this page moves with the audio.
 *
 * Everything time-dependent arrives as data, so the page's own code only draws
 * numbers and follows the clock.
 */

import { MARKER_FONT, MARKER_GAP, type Stage } from "../chart/layout";

/** One syllable of a screen, as the page draws it. */
export interface PageSyllable {
  /** The syllable's text, spelled as the chart spells it. */
  text: string;
  start: number;
  end: number;
  /** The row of the syllable's first note, or null when it has no note. */
  midi: number | null;
  /** Long enough to draw the stretch line: the word is split into two letters. */
  held: boolean;
  /** Width reserved after the text for the stretch line or the steps. */
  connector: number;
  /** Width reserved for the mark an unsure syllable carries. */
  marker: number;
  /** The syllable's text alone, after the squeeze. */
  textWidth: number;
  /** The chart guessed this note. */
  unsure: boolean;
  /** Drawn in the band under the rows, because no pitch was heard. */
  onStrip: boolean;
  /** The syllable's notes, as midi, row centre, start and end. */
  notes: Array<[number, number, number, number]>;
  /** Left edge of the syllable's slot, and how wide it is. */
  x: number;
  width: number;
  /** Where an SVG `<text>` puts the baseline. */
  baseline: number;
}

/** One screen of a phrase: one still of the stage, and the words on it. */
export interface PageScreen {
  start: number;
  end: number;
  /** The row the phrase aims at: the note it sings most, marked in the gutter. */
  target: number | null;
  /** The phrase's note range, drawn beside the gutter. */
  band: [number, number] | null;
  syllables: PageSyllable[];
  /** The screen's words, as text, first syllable and last syllable. */
  words: Array<[string, number, number]>;
  /** The measured pitch, as polylines in stage pixels. */
  trail: Array<Array<[number, number]>>;
}

export interface PagePhrase {
  /** The lyric line, under the stage. */
  text: string;
  /** The rows this phrase's pitch range asks for, shared by its screens. */
  stage: Stage;
  screens: PageScreen[];
}

/**
 * The page. `data` is the only thing that varies between songs; the markup,
 * styles and script are the same for every preview.
 */
export interface PreviewPage {
  /** The chart the page was built from, for the window's title. */
  file: string;
  language: string;
  /** Length of the excerpt in seconds. */
  span: number;
  /** The song, for the header the mock puts its lyric line in. */
  title: string;
  counts: { phrases: number; syllables: number; unsure: number };
  phrases: PagePhrase[];
  /** The excerpt, as a data URL. */
  audio: string;
}

/** The page. */
export function renderPreview(page: PreviewPage): string {
  // The excerpt is written into the markup once; carrying it in the data as well
  // would double the file. Numbers are trimmed to three decimals — a thousandth
  // of a pixel or a millisecond is finer than the page can use — because the
  // whole point of this file is that it stays small enough to open anywhere.
  const { audio, ...data } = page;
  const json = JSON.stringify(data, (_, value) =>
    typeof value === "number" ? Math.round(value * 1000) / 1000 : value,
  ).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="${escapeHtml(page.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=390, initial-scale=1">
<title>${escapeHtml(page.file)} · chart preview</title>
<style>
:root{
  --bg:#0B0D10; --panel:#13161B; --panel2:#1A1E24; --panel3:#22272F; --hair:rgba(237,230,216,.07); --hair2:rgba(237,230,216,.14);
  --ink:#EFE8DA; --ink2:#A59E92; --ink3:#69655E;
  --voice:#5CC8FF; --ok:#3DDC97; --near:#FFC247; --off:#FF5D5D; --cur:#F7F1E4;
  --up:rgba(239,232,218,.58); --done:rgba(239,232,218,.9);
  --ui:"Avenir Next","Avenir","Segoe UI",system-ui,sans-serif;
  --mono:"SF Mono",ui-monospace,Menlo,monospace;
}
*{box-sizing:border-box}
html,body{margin:0;background:#050607}
.phone{position:relative;width:390px;height:844px;overflow:hidden;background:var(--bg);color:var(--ink);font-family:var(--ui);-webkit-font-smoothing:antialiased}
.phone::before{content:"";position:absolute;inset:0;background:radial-gradient(90% 40% at 30% 42%,rgba(92,200,255,.06),transparent 70%)}
.status{position:absolute;inset:0 0 auto 0;height:50px;z-index:20;display:flex;align-items:center;justify-content:space-between;padding:0 30px 0 38px;font:600 16px/1 var(--ui);color:#fff}
.island{position:absolute;left:50%;top:11px;width:122px;height:36px;margin-left:-61px;border-radius:20px;background:#000;z-index:21}
.status .icons{display:flex;gap:6px;align-items:center}
.home{position:absolute;left:50%;bottom:8px;width:134px;height:5px;margin-left:-67px;border-radius:3px;background:rgba(239,232,218,.85);z-index:30}
.iconbtn{width:36px;height:36px;border-radius:18px;background:var(--panel2);border:1px solid var(--hair2);display:grid;place-items:center;color:var(--ink);flex:none}
.pill{height:38px;padding:0 11px;border-radius:19px;background:var(--panel2);border:1px solid var(--hair2);display:flex;align-items:center;justify-content:center;gap:6px;font:600 13.5px var(--ui);color:var(--ink);white-space:nowrap}
.pill small{font:600 9.5px var(--ui);letter-spacing:.12em;color:var(--ink3);text-transform:uppercase}
.pill.ic{width:40px;height:40px;padding:0;border-radius:20px}
.pill.on{border-color:rgba(92,200,255,.5);background:rgba(92,200,255,.12)}
.play{width:58px;height:58px;border-radius:29px;background:var(--cur);display:grid;place-items:center;box-shadow:0 6px 24px rgba(0,0,0,.5);flex:none}
.chip{font:600 12px/1 var(--mono);padding:5px 7px;border-radius:7px;white-space:nowrap}
.chip.ok{color:var(--ok);background:rgba(61,220,151,.13)} .chip.near{color:var(--near);background:rgba(255,194,71,.14)} .chip.off{color:var(--off);background:rgba(255,93,93,.13)}
.head{position:absolute;left:16px;top:62px;display:flex;align-items:center;gap:12px}
.ttl{max-width:172px}
.ttl b{display:block;font:600 15px/1.2 var(--ui);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ttl span{font:500 11.5px/1.2 var(--ui);color:var(--ink2);letter-spacing:.04em}
.pip{position:absolute;right:16px;top:58px;width:136px;height:77px;border-radius:12px;overflow:hidden;border:1px solid rgba(255,255,255,.14);box-shadow:0 10px 30px rgba(0,0,0,.55)}
.pip .bar{position:absolute;left:8px;right:8px;bottom:7px;height:2.5px;border-radius:2px;background:rgba(255,255,255,.25)}
.pip .bar i{position:absolute;left:0;top:0;bottom:0;width:0;background:var(--cur);border-radius:2px}
.pip .t1{position:absolute;left:8px;right:8px;top:8px;font:600 12px/1.2 var(--ui);color:rgba(255,255,255,.92);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 1px 6px rgba(0,0,0,.6)}
.pip .t{position:absolute;left:8px;bottom:13px;font:600 9.5px var(--mono);color:rgba(255,255,255,.85)}
.readout{position:absolute;left:18px;right:18px;top:146px;height:50px;display:flex;align-items:center;gap:10px}
.readout .note{font:700 38px/1 var(--ui);letter-spacing:-.01em;min-width:52px}
.readout .note sub{font-size:19px;vertical-align:baseline;color:var(--ink2);margin-left:1px}
.readout .hint{font:500 12.5px/1.25 var(--ui);color:var(--ink2)}
.readout .hint b{color:var(--ink);font-weight:600}
.readout .chip{font-size:13px}
.score{margin-left:auto;text-align:right;line-height:1}
.score b{font:700 24px var(--ui);display:block}
.score b sub{font:600 13px var(--ui);color:var(--ink3);vertical-align:baseline;margin-left:1px}
.score>span{font:600 9.5px var(--ui);letter-spacing:.14em;color:var(--ink3);text-transform:uppercase}
#stage{position:absolute;left:0;top:204px;border-top:1px solid var(--hair);border-bottom:1px solid var(--hair)}
.lyr{position:absolute;left:0;right:0;top:646px;padding:0 22px;text-align:center}
.lyr .l1{font:600 19px/1.2 var(--ui);white-space:nowrap}
.lyr .l1>span{margin:0 1px}
.lyr .l2{font:500 14px/1.2 var(--ui);color:var(--ink3);margin-top:6px}
/* The mock colours sung words by how they were sung; the page has no singer, so
   a sung word is plain ink, a guessed one amber, and what is to come the mock's
   quieter ink. */
.lyr .up{color:var(--ink2)} .lyr .done{color:var(--ink)} .lyr .near{color:var(--near)}
.curw{color:var(--bg);background:var(--cur);border-radius:6px;padding:0 5px;box-shadow:0 0 14px rgba(92,200,255,.45)}
.mel{position:relative;display:inline-block}
.mel svg{position:absolute;left:0;right:0;bottom:-6px;width:100%;height:7px;overflow:visible}
.mix{position:absolute;left:20px;right:20px;top:706px;height:26px;display:flex;align-items:center;gap:10px;font:600 10px var(--ui);letter-spacing:.1em;color:var(--ink3);text-transform:uppercase}
.mix .tr{flex:1;height:4px;border-radius:2px;background:linear-gradient(90deg,rgba(92,200,255,.7) 0 0%,rgba(255,255,255,.12) 0%);position:relative}
.mix .tr i{position:absolute;left:0;top:50%;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:var(--cur);box-shadow:0 2px 8px rgba(0,0,0,.5)}
.mix svg{stroke:var(--ink3)}
.mix svg rect{fill:var(--ink3);stroke:none}
.mix svg.on{stroke:var(--ink)}
.mix svg.on rect{fill:var(--voice)}
.ctrls{position:absolute;left:0;right:0;top:744px;height:64px;display:flex;align-items:center;justify-content:space-between;padding:0 18px}
.pill,.play,.iconbtn,.mix svg,.mix .tr{cursor:pointer;-webkit-user-select:none;user-select:none}
/* The stage's words. The mock paints them by judgement; here the judgement is
   what the chart knows: grey before, bright while sung, amber where it guessed. */
#stage .txt{font-family:"Avenir Next","Avenir",system-ui,sans-serif;font-weight:600;font-size:var(--fs);fill:var(--up)}
#stage .sy[data-st="done"] .txt{fill:var(--done)}
#stage .sy[data-st="guess"] .txt{fill:var(--near)}
#stage .sy[data-st="now"] .txt{fill:var(--cur);font-weight:700}
#stage .sy .curve{fill:none;stroke:var(--up);stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round;stroke-opacity:.75}
#stage .sy[data-st="done"] .curve{stroke:var(--done)}
#stage .sy[data-st="guess"] .curve{stroke:var(--near)}
#stage .sy[data-st="now"] .curve{stroke:var(--cur);stroke-opacity:.9}
/* The word under the clock: the mock's thick stretch line, filled in voice blue
   as far as the clock has gone, whatever colour the word itself wears. */
#stage .sy[data-on="1"] .curve{stroke-width:3.5}
#stage .sy .sung{stroke:var(--voice);stroke-width:3.5;stroke-linecap:round;display:none}
#stage .sy[data-on="1"] .sung{display:inline}
#stage .sy .dot{fill:var(--up)}
#stage .sy[data-st="done"] .dot{fill:var(--done)}
#stage .sy[data-st="guess"] .dot{fill:var(--near)}
#stage .sy[data-st="now"] .dot{fill:var(--cur)}
#stage .q{font-family:"SF Mono",ui-monospace,Menlo,monospace;font-weight:700;fill:var(--near)}
</style>
</head>
<body>
<div class="phone">

  <div class="status"><span>9:41</span>
    <span class="icons">
      <svg width="18" height="12" viewBox="0 0 18 12"><g fill="#fff"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></g></svg>
      <svg width="16" height="12" viewBox="0 0 16 12"><path d="M8 11.5 5.6 9a3.4 3.4 0 0 1 4.8 0Zm-2.9-2.9L3.6 7.1a6.6 6.6 0 0 1 8.8 0l-1.5 1.5a4.6 4.6 0 0 0-5.8 0Z" fill="#fff"/><path d="M8 3.5a11.3 11.3 0 0 0-7 2.4l.9 1a10 10 0 0 1 12.2 0l.9-1A11.3 11.3 0 0 0 8 3.5Z" fill="#fff"/><circle cx="8" cy="10" r="1.6" fill="#fff"/></svg>
      <svg width="27" height="13" viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.5" fill="none" stroke="rgba(255,255,255,.4)"/><rect x="2" y="2" width="18" height="9" rx="2" fill="#fff"/><path d="M25 4.5v4c.8-.3 1.5-1.1 1.5-2s-.7-1.7-1.5-2Z" fill="rgba(255,255,255,.4)"/></svg>
    </span>
  </div>
  <div class="island"></div>

  <div class="head"><div class="iconbtn"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#EFE8DA" stroke-width="3.09" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5 8 12l7 7"/></svg></div><div class="ttl"><b id="line"></b><span id="clock"></span></div></div>
  <div class="pip"><svg width="136" height="77" viewBox="0 0 390 220" preserveAspectRatio="xMidYMid slice" style="position:absolute;inset:0"><defs><radialGradient id="pg1" cx="70%" cy="34%" r="60%"><stop offset="0" stop-color="#F59253"/><stop offset=".35" stop-color="#A8462C" stop-opacity=".6"/><stop offset="1" stop-color="#120F0E" stop-opacity="0"/></radialGradient><radialGradient id="pg2" cx="12%" cy="80%" r="60%"><stop offset="0" stop-color="#1E7F8E" stop-opacity=".9"/><stop offset="1" stop-color="#0B1A20" stop-opacity="0"/></radialGradient></defs><rect width="390" height="220" fill="#141012"/><rect width="390" height="220" fill="url(#pg2)"/><rect width="390" height="220" fill="url(#pg1)"/><path d="M0 176 C 80 162 150 184 230 170 S 340 162 390 172 L390 220 L0 220 Z" fill="#090809" opacity=".8"/></svg><div class="t1" id="cardtitle"></div><div class="t" id="cardtime">0:00 / 0:00</div><div class="bar"><i id="pipbar"></i></div></div>

  <div class="readout"><span class="note" id="note">—</span><span class="chip near" id="incerto" hidden>incerto</span>
    <span class="hint" id="alvo"></span>
    <div class="score"><b id="unsure">—</b><span>incertas</span></div></div>

  <svg id="stage"></svg>

  <div class="lyr">
    <div class="l1" id="l1"></div>
    <div class="l2" id="l2"></div>
  </div>

  <div class="mix"><span id="elapsed">0:00</span><div class="tr" id="seek"><i id="knob"></i></div><span id="total">0:00</span></div>

  <div class="ctrls">
    <div class="pill ic" id="prev" role="button" aria-label="frase anterior"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#EFE8DA" stroke-width="2.70" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 9.5a8 8 0 1 1 .2 5.5"/><path d="M3.5 4.5v5h5"/></svg></div>
    <div class="pill" id="speed" role="button" aria-label="velocidade">1×<small>vel</small></div>
    <div class="play" id="play" role="button" aria-label="tocar"><svg id="playon" width="18" height="20" viewBox="0 0 18 20"><path d="M2 1.5 16.5 10 2 18.5Z" fill="#0B0D10"/></svg><svg id="playoff" width="20" height="22" viewBox="0 0 20 22" style="display:none"><rect x="2" y="1" width="5.5" height="20" rx="2" fill="#0B0D10"/><rect x="12.5" y="1" width="5.5" height="20" rx="2" fill="#0B0D10"/></svg></div>
    <div class="pill ic" id="trail" role="button" aria-label="esconder a linha da voz"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#EFE8DA" stroke-width="2.54" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.2A9.8 9.8 0 0 1 12 5c5 0 9 5 9 7 0 .8-.7 2.2-2 3.6M6.4 6.6C4.3 8 3 10.3 3 12c0 2 4 7 9 7 1.6 0 3.1-.5 4.4-1.2"/><path d="M9.9 10a3 3 0 0 0 4.1 4.1"/></svg></div>
    <div class="pill ic" id="tone" role="button" aria-label="tom"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M2 6v4h3l4 3V3L5 6H2Z" fill="#EFE8DA"/><path d="M11.5 5.5a3.5 3.5 0 0 1 0 5" stroke="#EFE8DA" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg></div>
    <div class="pill" id="next" role="button" aria-label="próxima frase"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#EFE8DA" stroke-width="3.09" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5l7 7-7 7M13 5l7 7-7 7"/></svg><small>frase</small></div>
  </div>

  <div class="home"></div>
  <audio id="audio" preload="auto" src="${audio}"></audio>
</div>
<script>
const D = ${json};
const NS = 'http://www.w3.org/2000/svg';
const $ = (id) => document.getElementById(id);
const audio = $('audio');
const stage = $('stage');
const NAMES = ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
const nn = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
/* The mock's big note: the letter, and the octave set small beside it, "E₄". */
const sub = (s) => s.replace(/(-?\\d+)$/, '<sub>$1</sub>');
const cv = document.createElement('canvas').getContext('2d');
const tw = (s, f) => { cv.font = f; return cv.measureText(s).width; };
const fmt = (s) => Math.floor(Math.max(0, s) / 60) + ':' + String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0');
const MEL = '<svg viewBox="0 0 30 7" preserveAspectRatio="none"><path d="M1 1.5H13C16 1.5 15 5.5 18 5.5H29" stroke="#A59E92" stroke-width="1.4" fill="none" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>';

/* Every syllable in the order it is sung, so the tone can walk the excerpt once
   instead of hunting for a phrase on every frame. */
const FLAT = [];
D.phrases.forEach((p, pi) => p.screens.forEach((s, si) => s.syllables.forEach((sy) => FLAT.push({ pi, si, sy }))));
const SPAN = D.span;

/** The lyric line's size, and the smallest it may shrink to fit its box. */
const LYRIC_FONT = 19;
const LYRIC_MIN = 13;
/** Room the followed word's highlight padding takes, held back from the fit. */
const LYRIC_ROOM = 12;

/* The stage of the screen on show, and the parts of it the clock rewrites. */
let S = null;
let shown = { p: -1, s: 0 };
let nodes = [];
let words = [];
let live = {};
let beforeRect = null;
let specks = [];
let boxes = [];
let L = null;

function smooth(p) {
  let d = 'M' + p[0][0] + ',' + p[0][1];
  for (let i = 0; i < p.length - 1; i += 1) {
    const p0 = p[i - 1] || p[i], p1 = p[i], p2 = p[i + 1], p3 = p[i + 2] || p2;
    d += ' C' + (p1[0] + (p2[0] - p0[0]) / 6) + ',' + (p1[1] + (p2[1] - p0[1]) / 6)
      + ' ' + (p2[0] - (p3[0] - p1[0]) / 6) + ',' + (p2[1] - (p3[1] - p1[1]) / 6)
      + ' ' + p2[0] + ',' + p2[1];
  }
  return d;
}

function mk(tag, attrs, parent) {
  const node = document.createElementNS(NS, tag);
  for (const key in attrs) node.setAttribute(key, attrs[key]);
  (parent || stage).appendChild(node);
  return node;
}

/* The mock's row centre: pad, then one row per semitone down from the top row. */
function rowY(midi) {
  const y = S.pad + (S.rows[0].midi - midi) * S.rowHeight + S.rowHeight / 2;
  return Math.min(Math.max(y, S.pad + 1), S.rowsBottom - 1);
}


/* Where on the axis a time falls: through the words, line by line. */
function timeToX(screen, time) {
  const first = screen.syllables[0];
  const last = screen.syllables[screen.syllables.length - 1];
  if (!first || !last) return S.gutter;
  if (time <= first.start) return first.x;
  for (const sy of screen.syllables) {
    if (time <= sy.end) {
      if (time < sy.start) return sy.x;
      return sy.x + ((time - sy.start) / (sy.end - sy.start)) * sy.width;
    }
  }
  return last.x + last.width;
}

/* The steps of a melisma inside the room past its text, as the mock draws "gar":
   level on each note's row, then a short curve down or up to the next, a dot at
   either end of the curve. Each step sits where its note starts, kept inside the
   room so the line never runs back over the word. */
function steps(screen, sy, lx0, lx1) {
  const k = sy.notes.length - 1;
  const r = Math.min(14, (lx1 - lx0) / (2 * k + 1));
  const out = [];
  for (let i = 1; i <= k; i += 1) {
    const lo = lx0 + r + (i - 1) * 2 * r;
    const hi = Math.max(lo, lx1 - r - (k - i) * 2 * r);
    const at = Math.min(Math.max(timeToX(screen, sy.notes[i][2]), lo), hi);
    out.push([at - r, rowY(sy.notes[i - 1][0]), at + r * 10 / 14, rowY(sy.notes[i][0]), at]);
  }
  return out;
}
function melisma(screen, sy, lx0, lx1) {
  const r = Math.min(14, (lx1 - lx0) / (2 * (sy.notes.length - 1) + 1));
  let d = 'M' + lx0 + ',' + rowY(sy.notes[0][0]);
  for (const p of steps(screen, sy, lx0, lx1)) {
    d += ' L' + p[0] + ',' + p[1] + ' C' + p[4] + ',' + p[1] + ' ' + (p[4] - r * 4 / 14) + ',' + p[3] + ' ' + p[2] + ',' + p[3];
  }
  return d + ' L' + lx1 + ',' + rowY(sy.notes[sy.notes.length - 1][0]);
}

/* One word, forced to the width the layout reserved for it: the layout measured
   with an estimate, the page measures with the font it actually draws, so the
   drawn run is stretched or squeezed onto the reserved box instead of spilling
   into its neighbour. */
function text(g, str, x, baseline, width, anchor, size) {
  const node = mk('text', {
    x: x,
    y: baseline,
    class: 'txt',
    'paint-order': 'stroke',
    stroke: 'rgba(11,13,16,.8)',
    'stroke-width': 3,
    'stroke-linejoin': 'round',
  }, g);
  if (size) node.style.fontSize = size + 'px';
  if (width !== null) node.setAttribute('textLength', width);
  if (width !== null) node.setAttribute('lengthAdjust', 'spacingAndGlyphs');
  node.textContent = str;
  return node;
}

/* The stage: the mock's rows, gutter and defs, then this screen's words. */
function build(pi, si) {
  const phrase = D.phrases[pi];
  const screen = phrase.screens[si];
  S = phrase.stage;
  shown = { p: pi, s: si };
  nodes = [];
  words = [];
  boxes = [];
  const W = S.width, H = S.height;
  stage.setAttribute('width', W);
  stage.setAttribute('height', H);
  stage.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  stage.style.setProperty('--fs', S.fontSize + 'px');
  stage.textContent = '';

  const defs = mk('defs', {});
  defs.innerHTML =
    '<filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>'
    + '<filter id="soft" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="7"/></filter>'
    + '<linearGradient id="trailg" x1="0" x2="1"><stop offset="0" stop-color="#5CC8FF" stop-opacity="0"/><stop offset=".4" stop-color="#5CC8FF" stop-opacity=".6"/><stop offset="1" stop-color="#9BE0FF"/></linearGradient>'
    + '<clipPath id="frame"><rect x="0" y="0" width="' + W + '" height="' + H + '"/></clipPath>'
    + '<clipPath id="before"><rect id="beforeRect" x="0" y="0" width="0" height="0"/></clipPath>';
  L = {};
  // Back to front. The pitch is clipped twice over — to the stage, and to the
  // left of the clock — so what the voice has sung stays bright and the rest dim.
  // The clock's marks sit under the words, so its line and dot never cross a
  // letter.
  for (const name of ['rows', 'back', 'trail', 'past', 'mark', 'text', 'live', 'top', 'gut']) {
    L[name] = mk('g', {});
  }
  L.trail.setAttribute('clip-path', 'url(#frame)');
  L.past.setAttribute('clip-path', 'url(#frame)');
  L.text.setAttribute('clip-path', 'url(#frame)');
  beforeRect = $('beforeRect');
  beforeRect.setAttribute('height', H);

  for (const row of S.rows) {
    if (row.sharp) {
      mk('rect', { x: S.gutter, y: row.y - S.rowHeight / 2, width: W - S.gutter, height: S.rowHeight, fill: 'rgba(0,0,0,.18)' }, L.rows);
    }
    mk('line', { x1: S.gutter, x2: W, y1: row.y, y2: row.y, stroke: row.sharp ? 'rgba(237,230,216,.03)' : 'rgba(237,230,216,.06)' }, L.rows);
  }
  if (screen.target !== null) {
    mk('rect', { x: S.gutter, y: rowY(screen.target) - S.rowHeight / 2, width: W - S.gutter, height: S.rowHeight, fill: 'rgba(92,200,255,.07)' }, L.rows);
  }

  mk('rect', { x: 0, y: 0, width: S.gutter, height: H, fill: '#0F1216' }, L.gut);
  mk('line', { x1: S.gutter + .5, x2: S.gutter + .5, y1: 0, y2: H, stroke: 'rgba(237,230,216,.10)' }, L.gut);
  if (screen.band) {
    const lo = screen.band[0], hi = screen.band[1];
    mk('rect', { x: S.gutter - 4, y: rowY(hi) - S.rowHeight / 2 + 3, width: 3, height: (hi - lo + 1) * S.rowHeight - 6, rx: 1.5, fill: '#5CC8FF', 'fill-opacity': .55 }, L.gut);
  }
  const fs = Math.min(11.5, Math.max(7, S.rowHeight * .58));
  for (const row of S.rows) {
    if (row.midi === screen.target) {
      mk('rect', { x: 4, y: row.y - Math.min(11, S.rowHeight / 2 - 3), width: S.gutter - 8, height: Math.min(22, S.rowHeight - 6), rx: 6, fill: '#5CC8FF' }, L.gut);
      mk('text', { x: S.gutter / 2, y: row.y + 4, 'text-anchor': 'middle', fill: '#0B0D10', 'font-family': 'SF Mono, Menlo, monospace', 'font-weight': 700, 'font-size': Math.min(fs, 11) }, L.gut).textContent = row.name;
    } else {
      mk('text', { x: S.gutter / 2, y: row.y + 4, 'text-anchor': 'middle', fill: row.sharp ? '#4D4A45' : '#9C958A', 'font-family': 'SF Mono, Menlo, monospace', 'font-weight': row.sharp ? 500 : 600, 'font-size': row.sharp ? fs * .83 : fs }, L.gut).textContent = row.name;
    }
  }
  screen.syllables.forEach((sy) => {
    const strip = sy.midi === null;
    const g = mk('g', { class: 'sy', 'data-st': 'up', 'data-strip': strip ? '1' : '0' }, L.text);
    const base = sy.baseline;
    const centre = strip ? base : rowY(sy.midi);
    // A syllable's text is drawn once, left-aligned on its row. The room the
    // layout reserved past the text carries the "?" of a guess first, then the
    // note's own line: the stretch of a held note, or a step through the later
    // notes of a melisma — never a piece of the text again, because half a word
    // reads as a typo. The line starts past the text and the mark, so it never
    // crosses its own word.
    const word = text(g, sy.text, sy.x, base, sy.textWidth, null, strip ? S.stripFont : null);
    const parts = [word];
    if (sy.unsure && sy.marker > 0) {
      const q = mk('text', { x: sy.x + sy.textWidth + ${MARKER_GAP}, y: base, 'text-anchor': 'start', class: 'q' }, g);
      q.style.fontSize = (strip ? S.stripFont : S.fontSize) * ${MARKER_FONT} + 'px';
      q.textContent = '?';
      parts.push(q);
    }
    const reach = sy.x + sy.width;
    const fromText = sy.x + sy.textWidth + (sy.unsure ? sy.marker : 0) + 4;
    let lx0 = null, lx1 = null, sung = null;
    if (sy.notes.length > 1 && reach - fromText > 12) {
      lx0 = fromText;
      lx1 = reach - 2;
      mk('path', { d: melisma(screen, sy, lx0, lx1), class: 'curve' }, g);
      for (const p of steps(screen, sy, lx0, lx1)) {
        mk('circle', { cx: p[0], cy: p[1], r: 2.6, class: 'dot' }, g);
        mk('circle', { cx: p[2], cy: p[3], r: 2.6, class: 'dot' }, g);
      }
    } else if (sy.connector > 0 && reach - fromText > 8) {
      lx0 = fromText;
      lx1 = reach;
      mk('line', { x1: lx0, x2: lx1, y1: centre, y2: centre, class: 'curve' }, g);
      sung = mk('line', { x1: lx0, x2: lx0, y1: centre, y2: centre, class: 'sung' }, g);
    }
    nodes.push({ g: g, st: 'up', on: false, lx0: lx0, lx1: lx1, row: centre, sung: sung });
    // Where the words sit, so the clock's dot can be kept off every one of them.
    for (const part of parts) {
      const b = part.getBBox();
      boxes.push([b.x, b.y, b.x + b.width, b.y + b.height]);
    }
  });

  // The voice: one thin cyan stroke per unbroken run of readings. The dim copy
  // carries the whole run and the bright one is clipped to what the clock has
  // reached, so the line reads as one stroke instead of a stack of bars.
  for (const line of screen.trail) {
    if (line.length < 2) continue;
    const d = smooth(line);
    // Ahead of the clock: a faint guide. Behind it: the mock's voice line, a wide
    // soft halo under a 2.6px glowing stroke.
    mk('path', { d: d, fill: 'none', stroke: '#5CC8FF', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-opacity': .22 }, L.trail);
    const past = mk('g', { 'clip-path': 'url(#before)' }, L.past);
    mk('path', { d: d, fill: 'none', stroke: 'url(#trailg)', 'stroke-width': 7, 'stroke-opacity': .3, filter: 'url(#soft)' }, past);
    mk('path', { d: d, fill: 'none', stroke: 'url(#trailg)', 'stroke-width': 2.6, 'stroke-linecap': 'round', filter: 'url(#glow)' }, past);
  }

  // The measured pitch flattened and sorted by x, so the readout can ask what the
  // voice is doing at the now-line without walking every polyline.
  specks = [];
  for (const line of screen.trail) for (const point of line) specks.push(point);
  specks.sort((a, b) => a[0] - b[0]);
  live.nowLine = mk('line', { x1: 0, x2: 0, y1: 0, y2: H, stroke: 'rgba(247,241,228,.5)', 'stroke-width': 1.2, 'stroke-dasharray': '2 4' }, L.mark);
  live.halo = mk('circle', { cx: 0, cy: 0, r: 12, fill: '#5CC8FF', 'fill-opacity': .3, filter: 'url(#soft)' }, L.mark);
  live.dot = mk('circle', { cx: 0, cy: 0, r: 6, fill: '#fff', stroke: '#5CC8FF', 'stroke-width': 2.5 }, L.mark);
  // The mock's soft blue pill behind the word being sung.
  live.glow = mk('rect', { x: 0, y: 0, width: 0, height: 0, rx: 22, fill: '#5CC8FF', 'fill-opacity': .12, filter: 'url(#soft)', display: 'none' }, L.back);
  live.nowTip = mk('path', { d: 'M-5,0 L5,0 L0,6 Z', fill: '#F7F1E4' }, L.top);
  live.pointer = mk('path', { d: 'M' + (S.gutter + 1) + ',0 l6,5 l-6,5 Z', fill: '#5CC8FF' }, L.gut);

  paintLyrics(pi, si);
}

/* The lyric line: the screen's words, the next line dimmed under them. */
function paintLyrics(pi, si) {
  const phrase = D.phrases[pi];
  const screen = phrase.screens[si];
  const l1 = $('l1');
  l1.textContent = '';
  words = [];
  for (const [at, word] of screen.words.entries()) {
    if (at > 0) l1.appendChild(document.createTextNode(' '));
    const span = document.createElement('span');
    span.className = 'up';
    const melisma = screen.syllables.slice(word[1], word[2] + 1).some((sy) => sy.notes.length > 1);
    if (melisma) {
      const mel = document.createElement('span');
      mel.className = 'mel';
      mel.textContent = word[0];
      mel.insertAdjacentHTML('beforeend', MEL);
      span.appendChild(mel);
    } else {
      span.textContent = word[0];
    }
    l1.appendChild(span);
    words.push({ span: span, from: word[1], to: word[2] });
  }
  // A long screen still reads on one line: the mock's lyric is a single line, so
  // the words are set smaller until they fit their box instead of running out
  // under the frame. The followed word wears the highlight's padding, so that
  // room is held back rather than discovered once the clock reaches a word.
  // The words' own width, read off a range: the box is a block as wide as the
  // phone, so its scrollWidth never drops below the room and would shrink every
  // line to the minimum.
  const room = l1.clientWidth - LYRIC_ROOM;
  const range = document.createRange();
  range.selectNodeContents(l1);
  let size = LYRIC_FONT;
  l1.style.fontSize = size + 'px';
  while (size > LYRIC_MIN && range.getBoundingClientRect().width > room) {
    size -= 0.5;
    l1.style.fontSize = size + 'px';
  }
  $('l2').textContent = nextText(pi, si);
}

/** The words after this screen: the same phrase's second screen, or the next line. */
function nextText(pi, si) {
  const phrase = D.phrases[pi];
  if (si + 1 < phrase.screens.length) return phrase.screens[si + 1].words.map((w) => w[0]).join(' ');
  const next = D.phrases[pi + 1];
  return next ? next.text : '';
}

/* Which screen a time belongs to, and whether the time is inside it or in a gap. */
function locate(t) {
  let at = { p: 0, s: 0, live: false };
  for (let i = 0; i < D.phrases.length; i += 1) {
    const screens = D.phrases[i].screens;
    for (let k = 0; k < screens.length; k += 1) {
      if (t >= screens[k].start) {
        at = { p: i, s: k, live: t <= screens[k].end };
      } else {
        return at;
      }
    }
  }
  return at;
}

/* The pitch the voice is producing at this x, or null when it is silent. */
function voiceAt(x) {
  if (!specks.length) return null;
  let lo = 0, hi = specks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (specks[mid][0] < x) lo = mid + 1;
    else hi = mid;
  }
  const near = specks[lo];
  const before = lo > 0 ? specks[lo - 1] : near;
  const at = Math.abs(near[0] - x) <= Math.abs(before[0] - x) ? near : before;
  return Math.abs(at[0] - x) <= 8 ? at[1] : null;
}

/* One frame: the screen, the words' state, the clock's own marks, the readout. */
function draw(t) {
  const at = locate(t);
  if (at.p !== shown.p || at.s !== shown.s) build(at.p, at.s);
  const screen = D.phrases[at.p].screens[at.s];
  const liveNow = at.live ? t : null;
  let active = -1;

  screen.syllables.forEach((sy, i) => {
    // The chart's own guess is a fact about the chart, so it shows amber from the
    // first frame instead of waiting for the clock to reach the word.
    let st = sy.unsure ? 'guess' : 'up';
    if (t >= sy.end) st = sy.unsure ? 'guess' : 'done';
    else if (liveNow !== null && t >= sy.start) st = sy.unsure ? 'guess' : 'now';
    if (nodes[i].st !== st) {
      nodes[i].g.setAttribute('data-st', st);
      nodes[i].st = st;
    }
    // Which syllable the clock is on is a question about time, not about colour:
    // a guessed word under the playhead is still the word being sung.
    if (liveNow !== null && t >= sy.start && t < sy.end) active = i;
  });
  nodes.forEach((node, i) => {
    const on = i === active;
    if (node.on !== on) {
      node.g.setAttribute('data-on', on ? '1' : '0');
      node.on = on;
    }
  });

  for (const word of words) {
    let st = 'up';
    const syllables = screen.syllables.slice(word.from, word.to + 1);
    if (syllables.some((sy) => t >= sy.start && t < sy.end)) st = 'curw';
    else if (syllables.every((sy) => t >= sy.end)) st = syllables.some((sy) => sy.unsure) ? 'near' : 'done';
    if (word.span.className !== st) word.span.className = st;
  }

  const x = liveNow === null && at.s > 0 ? timeToX(screen, screen.end) : timeToX(screen, t);
  const y = voiceAt(x);
  // The dot rides the thread, except where the thread runs under the word being
  // sung: there it steps just past the text, on the note's own line.
  const sung = active >= 0 ? screen.syllables[active] : null;
  let dotX = x;
  let dotY = y;
  if (sung !== null && x < sung.x + sung.textWidth) {
    dotX = sung.x + sung.textWidth + (sung.unsure ? sung.marker : 0) + 8;
    dotY = nodes[active].row;
  }
  // Whatever the thread does, the dot never lands on a word: it is drawn under
  // the text, and moved beside any word it would touch, so every letter reads.
  if (dotY !== null) {
    const R = 10;
    const free = (cx) => !boxes.some((b) => cx + R > b[0] && cx - R < b[2] && dotY + R > b[1] && dotY - R < b[3]);
    if (!free(dotX)) {
      // The nearest clear spot on the dot's own height, just past a word's edge.
      let best = null;
      for (const b of boxes) {
        if (dotY + R <= b[1] || dotY - R >= b[3]) continue;
        for (const cx of [b[2] + R + 1, b[0] - R - 1]) {
          if (cx < S.gutter + R || cx > S.width - R || !free(cx)) continue;
          if (best === null || Math.abs(cx - dotX) < Math.abs(best - dotX)) best = cx;
        }
      }
      if (best !== null) dotX = best;
    }
  }
  live.nowLine.setAttribute('x1', x);
  live.nowLine.setAttribute('x2', x);
  live.nowTip.setAttribute('transform', 'translate(' + x + ',0)');
  live.pointer.setAttribute('transform', 'translate(0,' + (dotY === null ? -99 : dotY - 5) + ')');
  // The bright copy of the pitch stops at the clock, so the line fills in as the
  // playhead moves instead of lying over the stage in one piece.
  beforeRect.setAttribute('width', Math.max(0, Math.round(x)));
  live.dot.setAttribute('display', dotY === null ? 'none' : '');
  live.halo.setAttribute('display', dotY === null ? 'none' : '');
  if (dotY !== null) {
    live.dot.setAttribute('cx', dotX);
    live.dot.setAttribute('cy', dotY);
    live.halo.setAttribute('cx', dotX);
    live.halo.setAttribute('cy', dotY);
  }
  // The word being sung: the mock's soft blue pill behind it, and its stretch
  // line filled as far as the clock.
  if (sung !== null && !sung.onStrip) {
    const node = nodes[active];
    const right = node.lx1 === null ? sung.x + sung.textWidth : node.lx1;
    const h = Math.min(44, S.fontSize * 2);
    live.glow.setAttribute('display', '');
    live.glow.setAttribute('x', sung.x - 10);
    live.glow.setAttribute('y', node.row - h / 2);
    live.glow.setAttribute('width', right - sung.x + 20);
    live.glow.setAttribute('height', h);
    live.glow.setAttribute('rx', h / 2);
    if (node.sung) node.sung.setAttribute('x2', Math.min(Math.max(x, node.lx0), node.lx1));
  } else {
    live.glow.setAttribute('display', 'none');
  }

  // The readout says what the chart knows and nothing more: the note of the
  // syllable under the playhead, or the next one coming when the clock sits in a
  // gap, so the big note never disagrees with what is on the stage. "alvo" names
  // the row the phrase aims at, the one lit in the gutter.
  let sounding = active;
  if (sounding < 0) {
    sounding = screen.syllables.findIndex((sy) => sy.start > t);
  }
  // Inside a melisma the note is the one sounding now, not the syllable's first.
  let current = sounding >= 0 ? screen.syllables[sounding].midi : null;
  if (sounding === active && sounding >= 0) {
    const note = screen.syllables[sounding].notes.find((n) => t >= n[2] && t < n[3]);
    if (note) current = note[0];
  }
  const big = current === null ? '—' : sub(nn(current));
  if ($('note').innerHTML !== big) $('note').innerHTML = big;
  const aim = screen.target === null ? 'alvo' : 'alvo <b>' + nn(screen.target) + '</b>';
  if ($('alvo').innerHTML !== aim) $('alvo').innerHTML = aim;
  const guessing = active >= 0 && screen.syllables[active].unsure;
  $('incerto').hidden = !guessing;

  // The clock, in the three places the mock shows it: the header line, the card
  // that would be the video, and the seek bar.
  const share = Math.min(100, Math.max(0, (t / SPAN) * 100));
  $('clock').textContent = fmt(t) + ' / ' + fmt(SPAN);
  $('cardtime').textContent = fmt(t) + ' / ' + fmt(SPAN);
  $('elapsed').textContent = fmt(t);
  $('total').textContent = fmt(SPAN);
  $('knob').style.left = share.toFixed(1) + '%';
  $('seek').style.background = 'linear-gradient(90deg,rgba(92,200,255,.7) 0 ' + share.toFixed(1) + '%,rgba(255,255,255,.12) ' + share.toFixed(1) + '%)';
}

/* ---------- the controls ---------- */

let trailOn = true;
$('trail').addEventListener('click', () => {
  trailOn = !trailOn;
  $('trail').classList.toggle('on', !trailOn);
  if (L) L.trail.setAttribute('display', trailOn ? '' : 'none');
});

const SPEEDS = [1, 0.75, 0.5];
let speedAt = 0;
$('speed').addEventListener('click', () => {
  speedAt = (speedAt + 1) % SPEEDS.length;
  const rate = SPEEDS[speedAt];
  audio.playbackRate = rate;
  audio.preservesPitch = true;
  $('speed').innerHTML = rate + '×<small>vel</small>';
  stopTone();
});

const playBtn = $('play');
playBtn.addEventListener('click', () => {
  if (audio.paused) audio.play();
  else audio.pause();
});
audio.addEventListener('play', () => {
  $('playon').style.display = 'none';
  $('playoff').style.display = '';
});
audio.addEventListener('pause', () => {
  $('playon').style.display = '';
  $('playoff').style.display = 'none';
});

/* The phrase before or after, and the gap between them, is skipped: the eye is
   on the words, and a line of silence on the stage answers nothing. */
function jump(direction) {
  const t = audio.currentTime;
  let target = null;
  for (const phrase of D.phrases) {
    for (const screen of phrase.screens) {
      const at = screen.start;
      if (direction < 0) {
        if (at < t - 0.05) target = at;
        continue;
      }
      if (at > t + 0.02) {
        target = at;
        break;
      }
    }
    if (direction > 0 && target !== null) break;
  }
  if (target === null) target = direction < 0 ? 0 : SPAN;
  audio.currentTime = target;
  stopTone();
  draw(target);
}
$('prev').addEventListener('click', () => jump(-1));
$('next').addEventListener('click', () => jump(1));

const seek = $('seek');
function seekTo(fraction) {
  audio.currentTime = Math.min(Math.max(fraction, 0), 0.999) * SPAN;
  stopTone();
  draw(audio.currentTime);
}
seek.addEventListener('pointerdown', (event) => {
  const place = (at) => {
    const box = seek.getBoundingClientRect();
    seekTo((at.clientX - box.left) / box.width);
  };
  place(event);
  const move = (at) => place(at);
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
});

/* The tone: a WebAudio oscillator on each note, scheduled a hair ahead of the
   audio. Off by default; it is a check on the notes, not a feature. */
let toneOn = false;
let audioCtx = null;
let voices = [];
let scheduledTo = -1;
let toneAt = 0;
function setTone(on) {
  toneOn = on;
  $('tone').classList.toggle('on', toneOn);
  if (toneOn) {
    if (!audio.paused) startTone();
  } else {
    stopTone();
  }
}
$('tone').addEventListener('click', () => setTone(!toneOn));
function stopTone() {
  for (const voice of voices) {
    try { voice.stop(); } catch (error) { /* already stopped */ }
  }
  voices = [];
  scheduledTo = -1;
}
function startTone() {
  audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  scheduledTo = audio.currentTime;
  toneAt = 0;
  while (toneAt < FLAT.length && FLAT[toneAt].sy.end <= audio.currentTime) toneAt += 1;
}
function toneTick(t) {
  if (!toneOn || !audioCtx || audio.paused) return;
  const horizon = t + 0.12;
  while (toneAt < FLAT.length && FLAT[toneAt].sy.end <= t) toneAt += 1;
  for (let i = toneAt; i < FLAT.length; i += 1) {
    const notes = FLAT[i].sy.notes;
    if (FLAT[i].sy.start > horizon) break;
    for (const note of notes) {
      const midi = note[0], start = note[2], end = note[3];
      if (end <= scheduledTo || start <= scheduledTo || start > horizon) continue;
      const when = audioCtx.currentTime + Math.max(0, (start - t) / audio.playbackRate);
      const length = Math.max(0.05, (end - start) / audio.playbackRate);
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(0.18, when + 0.02);
      gain.gain.setValueAtTime(0.18, when + Math.max(0.03, length - 0.05));
      gain.gain.linearRampToValueAtTime(0, when + length);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(when);
      osc.stop(when + length + 0.01);
      voices.push(osc);
    }
  }
  scheduledTo = horizon;
}

window.addEventListener('keydown', (event) => {
  if (event.target.tagName === 'INPUT') return;
  if (event.code === 'Space') {
    event.preventDefault();
    playBtn.click();
  }
  if (event.code === 'ArrowRight') jump(1);
  if (event.code === 'ArrowLeft') jump(-1);
});

function frame() {
  const t = audio.currentTime || 0;
  draw(t);
  toneTick(t);
  requestAnimationFrame(frame);
}

/* A data URL has no metadata until it loads, and a seek before that is dropped
   silently, leaving the page showing the excerpt's first frame anyway. */
function seekToStart() {
  if (!D.phrases.length) return;
  audio.currentTime = D.phrases[0].screens[0].start;
  draw(audio.currentTime);
}
$('line').textContent = D.title;
// The card is where the video would be: the song's name, so it reads as a card
// rather than a missing image.
$('cardtitle').textContent = D.title.split('\\n')[0];
$('line').setAttribute('title', D.title + ' · ' + D.counts.phrases + ' frases, ' + D.counts.unsure + ' de ' + D.counts.syllables + ' sílabas adivinhadas');
$('unsure').innerHTML = D.counts.unsure + '<sub>/' + D.counts.syllables + '</sub>';
if (audio.readyState >= 1) seekToStart();
else audio.addEventListener('loadedmetadata', seekToStart, { once: true });
requestAnimationFrame(frame);
</script>
</body>
</html>
`;
}

/** Text for an HTML text node or attribute. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
