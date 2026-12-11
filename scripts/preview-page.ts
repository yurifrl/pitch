/**
 * The preview page: one self-contained HTML file that plays a song excerpt and
 * moves the chart with it.
 *
 * Everything time-dependent arrives as data. `chart/layout.ts` already placed
 * every phrase — rows, word positions, note bars, the strip for words with no
 * note — so the browser only draws those numbers and follows the clock, and the
 * page's own code stays small.
 */

import type { PhraseLayout } from "../chart/layout";

export interface PreviewPhrase {
  /** The line's syllables grouped into words, as indices into `layout.syllables`. */
  words: number[][];
  layout: PhraseLayout;
  /** The measured pitch, as polylines in stage pixels. */
  lines: Array<Array<[number, number]>>;
}

export interface PreviewPage {
  /** The song's file name. */
  file: string;
  language: string;
  /** Song seconds the excerpt covers. */
  start: number;
  end: number;
  /** Song seconds, end to end. */
  duration: number;
  counts: { phrases: number; syllables: number; unsure: number };
  /** Height every phrase is centred in, so the stage never jumps between lines. */
  stageHeight: number;
  phrases: PreviewPhrase[];
  /** The excerpt as a data URL. */
  audio: string;
}

/**
 * The page. `data` is the only thing that varies between songs; the markup,
 * styles and script are the same for every preview.
 */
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
  --bg:#0B0D10; --panel:#13161B; --panel2:#1A1E24; --panel3:#22272F;
  --hair:rgba(237,230,216,.07); --hair2:rgba(237,230,216,.14);
  --ink:#EFE8DA; --ink2:#A59E92; --ink3:#69655E;
  --voice:#5CC8FF; --ok:#3DDC97; --near:#FFC247; --off:#FF5D5D;
  --ui:"Avenir Next","Avenir","Helvetica Neue",system-ui,sans-serif;
  --mono:"SF Mono",ui-monospace,Menlo,monospace;
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;min-height:100%;background:#07090B}
body{display:flex;justify-content:center;align-items:flex-start;padding:0;
  color:var(--ink);font-family:var(--ui);-webkit-font-smoothing:antialiased}
.phone{position:relative;width:390px;min-height:844px;display:flex;flex-direction:column;
  background:var(--bg);overflow:hidden}
@media (min-width:520px){
  body{padding:18px 0;align-items:center}
  .phone{border-radius:36px;box-shadow:0 30px 80px rgba(0,0,0,.6),0 0 0 1px rgba(237,230,216,.06)}
}
.status{height:34px;display:flex;align-items:center;justify-content:space-between;
  padding:0 22px;font:600 13px/1 var(--ui);color:var(--ink);opacity:.92;flex:none}
.status .icons{display:flex;align-items:center;gap:5px}
.status svg{display:block}

.head{padding:8px 18px 10px;flex:none}
.head .l1{display:flex;align-items:baseline;justify-content:space-between;gap:10px}
.head .file{font:600 13px/1.2 var(--mono);color:var(--ink);letter-spacing:.2px;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
.head .pos{font:600 11px/1 var(--mono);color:var(--ink3);white-space:nowrap}
.counts{margin-top:7px;display:flex;gap:14px;font:500 11px/1 var(--ui);color:var(--ink2)}
.counts b{font-weight:700;color:var(--ink)}
.counts .u b{color:var(--near)}

.stagewrap{position:relative;flex:none;margin-top:2px}
#stage{display:block;width:390px}
.gap{position:absolute;left:44px;right:0;bottom:6px;display:flex;align-items:center;gap:8px;
  padding:0 10px;pointer-events:none;font:600 10.5px/1 var(--ui);color:var(--ink2)}
.gap i{display:block;height:3px;border-radius:2px;background:var(--voice);opacity:.8;
  transition:width .08s linear}
.gap[hidden]{display:none}

.lyric{padding:12px 18px 0;flex:none;min-height:64px}
.lyric .cur{font:600 16px/1.45 var(--ui);color:var(--ink);letter-spacing:.1px}
.lyric .cur span{color:var(--ink3);transition:color .12s}
.lyric .cur .wd{white-space:nowrap}
.lyric .cur span.p{color:var(--ink2)}
.lyric .cur span.w{color:var(--voice)}
.lyric .next{margin-top:6px;font:500 13px/1.35 var(--ui);color:var(--ink3);white-space:nowrap;
  overflow:hidden;text-overflow:ellipsis}

.legend{margin:10px 18px 0;padding:8px 10px;border-radius:10px;background:var(--panel);
  border:1px solid var(--hair);font:500 11px/1.5 var(--ui);color:var(--ink2);flex:none}
.legend b{color:var(--ink)}

.ctrls{margin-top:auto;padding:12px 18px 22px;flex:none}
.seekrow{display:flex;align-items:center;gap:9px}
.seekrow .t{font:600 10.5px/1 var(--mono);color:var(--ink3);width:34px;text-align:center}
input[type=range]{-webkit-appearance:none;appearance:none;flex:1;height:20px;background:none}
input[type=range]::-webkit-slider-runnable-track{height:3px;border-radius:2px;
  background:linear-gradient(90deg,var(--voice) 0%,var(--voice) var(--p,0%),rgba(237,230,216,.18) var(--p,0%))}
input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:13px;height:13px;margin-top:-5px;
  border-radius:50%;background:#fff;border:2px solid var(--voice);box-shadow:0 1px 4px rgba(0,0,0,.5)}
.buttons{margin-top:6px;display:flex;align-items:center;justify-content:space-between}
button{font-family:var(--ui);color:var(--ink);background:none;border:0;padding:0;cursor:pointer}
.ic{width:42px;height:42px;border-radius:50%;display:grid;place-items:center;
  font:700 13px/1 var(--mono);color:var(--ink2)}
.ic:active{background:var(--panel2)}
.big{width:58px;height:58px;border-radius:50%;display:grid;place-items:center;
  background:var(--ink);color:#0B0D10;font:700 19px/1 var(--ui)}
.big.on{background:var(--ink2)}
.speeds{display:flex;gap:2px;padding:3px;border-radius:9px;background:var(--panel2)}
.speeds button{font:600 10.5px/1 var(--mono);color:var(--ink3);padding:5px 6px;border-radius:7px}
.speeds button.on{background:var(--panel3);color:var(--ink)}
.tog{width:34px;height:34px;border-radius:9px;display:grid;place-items:center;
  background:var(--panel);border:1px solid var(--hair);color:var(--ink3);font:700 12px/1 var(--mono)}
.tog.on{color:var(--voice);border-color:rgba(92,200,255,.35);background:rgba(92,200,255,.10)}

.sy{opacity:.42;transition:opacity .16s ease-out}
.sy.p{opacity:.86}
.sy.now{opacity:1}
g.dim .sy,g.dim .pitch{opacity:.30}
.pitch{transition:opacity .16s}
</style>
</head>
<body>
<div class="phone" id="phone">
  <div class="status"><span>9:41</span><span class="icons">
    <svg width="18" height="12" viewBox="0 0 18 12"><g fill="#EFE8DA"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></g></svg>
    <svg width="16" height="12" viewBox="0 0 16 12"><g fill="none" stroke="#EFE8DA" stroke-width="1.7" stroke-linecap="round"><path d="M1.4 4.6a9.6 9.6 0 0 1 13.2 0"/><path d="M3.9 7.3a6 6 0 0 1 8.2 0"/><circle cx="8" cy="10" r="1.1" fill="#EFE8DA" stroke="none"/></g></svg>
    <svg width="25" height="12" viewBox="0 0 25 12"><rect x=".5" y=".5" width="21" height="11" rx="3" fill="none" stroke="rgba(239,232,218,.55)"/><rect x="2" y="2" width="15" height="8" rx="1.8" fill="#EFE8DA"/><path d="M23 4.2v3.6a2 2 0 0 0 0-3.6Z" fill="rgba(239,232,218,.55)"/></svg>
  </span></div>

  <header class="head">
    <div class="l1"><span class="file" id="file"></span><span class="pos" id="pos"></span></div>
    <div class="counts" id="counts"></div>
  </header>

  <div class="stagewrap">
    <svg id="stage" viewBox="0 0 390 ${page.stageHeight}" width="390" height="${page.stageHeight}"
      preserveAspectRatio="xMidYMid meet" role="img" aria-label="the chart, moving with the audio"></svg>
    <div class="gap" id="gap" hidden><i id="gapbar" style="width:0"></i><span id="gaptext"></span></div>
  </div>

  <div class="lyric"><div class="cur" id="cur"></div><div class="next" id="next"></div></div>

  <div class="legend">
    <b>How to read it.</b> Words should sit on the dotted line; a word above or below it is a
    wrong note; a word that lights up before or after you hear it is wrong timing.
  </div>

  <div class="ctrls">
    <div class="seekrow">
      <span class="t" id="t0">0:00</span>
      <input id="seek" type="range" min="0" max="90" step="0.01" value="0" aria-label="excerpt position">
      <span class="t" id="t1">0:00</span>
    </div>
    <div class="buttons">
      <button class="ic" id="prev" title="previous line" aria-label="previous line">❚◀</button>
      <button class="big" id="play" title="play" aria-label="play">▶</button>
      <button class="ic" id="fwd" title="next line" aria-label="next line">▶❚</button>
      <div class="speeds" id="speeds" role="group" aria-label="speed">
        <button data-rate="0.5">0.5×</button><button data-rate="0.75">0.75×</button><button data-rate="1" class="on">1×</button>
      </div>
      <button class="tog on" id="dotted" title="dotted line" aria-label="dotted line">∿</button>
      <button class="tog" id="tone" title="tone" aria-label="tone">♪</button>
    </div>
  </div>
  <audio id="audio" preload="auto" src="${page.audio}"></audio>
</div>
<script>
const D = ${json};
const NS = 'http://www.w3.org/2000/svg';
const stage = document.getElementById('stage');
const H = ${page.stageHeight};
const audio = document.getElementById('audio');
const cur = document.getElementById('cur');
const next = document.getElementById('next');
const seek = document.getElementById('seek');
const playBtn = document.getElementById('play');
const gapEl = document.getElementById('gap');
const gapBar = document.getElementById('gapbar');
const gapText = document.getElementById('gaptext');
const SPAN = D.end - D.start;

function mk(tag, attrs, parent) {
  const node = document.createElementNS(NS, tag);
  if (attrs) for (const key in attrs) node.setAttribute(key, attrs[key]);
  (parent || stage).appendChild(node);
  return node;
}
function fmt(seconds) {
  const t = Math.max(0, seconds);
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return m + ':' + (s < 10 ? '0' : '') + s;
}

/* Text is measured here as well as at build time: the build used an estimate, the
   page has the real font, and a word that came out wider is compressed instead of
   overlapping the next one. */
const ctx = document.createElement('canvas').getContext('2d');
const fontOf = (size) => '600 ' + size + 'px "Avenir Next","Avenir","Helvetica Neue",system-ui,sans-serif';
function textWidth(text, size) {
  ctx.font = fontOf(size);
  return ctx.measureText(text).width;
}

document.getElementById('file').textContent = D.file;
document.getElementById('pos').textContent =
  fmt(D.start) + ' → ' + fmt(D.end) + ' of ' + fmt(D.duration);
document.getElementById('counts').innerHTML =
  '<span><b>' + D.counts.phrases + '</b> phrases</span>' +
  '<span><b>' + D.counts.syllables + '</b> syllables</span>' +
  '<span class="u"><b>' + D.counts.unsure + '</b> unsure</span>';
seek.max = SPAN.toFixed(2);
document.getElementById('t1').textContent = fmt(SPAN);

const built = new Array(D.phrases.length).fill(null);

/* One phrase, drawn from its precomputed layout. */
function build(index) {
  const phrase = D.phrases[index];
  const L = phrase.layout;
  const dy = Math.max(0, Math.round((H - L.height) / 2));
  const g = mk('g', { transform: 'translate(0,' + dy + ')' }, null);

  for (const row of L.rows) {
    if (row.sharp) {
      mk('rect', { x: L.left, y: row.y - L.rowHeight / 2, width: L.right - L.left,
        height: L.rowHeight, fill: 'rgba(0,0,0,.20)' }, g);
    }
    mk('line', { x1: L.left, x2: L.right, y1: row.y, y2: row.y,
      stroke: 'rgba(237,230,216,' + (row.sharp ? '.035' : '.065') + ')' }, g);
  }

  mk('rect', { x: 0, y: 0, width: L.left, height: L.height, fill: '#0F1216' }, g);
  mk('line', { x1: L.left + .5, x2: L.left + .5, y1: 0, y2: L.height,
    stroke: 'rgba(237,230,216,.10)' }, g);
  const gf = Math.min(11, L.rowHeight * .36);
  for (const row of L.rows) {
    mk('text', { x: L.left / 2, y: row.y + gf * .36, 'text-anchor': 'middle',
      fill: row.sharp ? '#4D4A45' : '#9C958A',
      style: 'font:600 ' + (row.sharp ? gf - 1.5 : gf) + 'px var(--mono)' }, g)
      .textContent = row.name;
  }

  if (L.strip) {
    mk('rect', { x: L.left + 2, y: L.strip.top, width: L.right - L.left - 2,
      height: L.strip.bottom - L.strip.top, rx: 7, fill: 'rgba(237,230,216,.045)',
      stroke: 'rgba(237,230,216,.09)' }, g);
    mk('text', { x: 6, y: (L.strip.top + L.strip.bottom) / 2 + gf * .36, fill: '#69655E',
      style: 'font:600 ' + gf + 'px var(--mono)' }, g).textContent = '—';
  }

  const pitch = mk('g', { class: 'pitch' }, g);
  if (!dottedOn) pitch.style.display = 'none';
  for (const line of phrase.lines) {
    let d = '';
    for (let k = 0; k < line.length; k += 1) {
      d += (k ? 'L' : 'M') + line[k][0] + ',' + line[k][1];
    }
    mk('path', { d: d, fill: 'none', stroke: 'var(--voice)', 'stroke-width': 1.5,
      'stroke-dasharray': '2 3.6', 'stroke-linecap': 'round', 'stroke-opacity': .85 }, pitch);
  }

  const syls = [];
  for (const s of L.syllables) {
    const sg = mk('g', { class: 'sy' }, g);
    const colour = s.unsure ? 'var(--near)' : 'var(--ink)';
    for (let k = 0; k < s.notes.length; k += 1) {
      const n = s.notes[k];
      mk('line', { x1: n.x0, x2: Math.max(n.x1, n.x0 + 2), y1: n.y, y2: n.y, stroke: colour,
        'stroke-width': 2.6, 'stroke-linecap': 'round', 'stroke-opacity': .5 }, sg);
      if (k > 0) {
        const before = s.notes[k - 1];
        mk('path', { d: 'M' + before.x1 + ',' + before.y + 'L' + n.x0 + ',' + n.y,
          stroke: colour, 'stroke-width': 2, 'stroke-opacity': .45, fill: 'none' }, sg);
      }
    }
    const room = s.box.width - s.marker - 1;
    const measured = textWidth(s.text, L.fontSize);
    const attrs = { x: s.box.x, y: s.box.baseline, fill: colour, 'paint-order': 'stroke',
      stroke: 'rgba(11,13,16,.85)', 'stroke-width': 3, 'stroke-linejoin': 'round',
      style: 'font:' + fontOf(L.fontSize) };
    if (measured > room) {
      attrs.textLength = Math.max(room, 4).toFixed(1);
      attrs.lengthAdjust = 'spacingAndGlyphs';
    }
    mk('text', attrs, sg).textContent = s.text;
    if (s.unsure) {
      mk('text', { x: s.box.x + Math.min(measured, room) + 1.5, y: s.box.top + L.fontSize * .62,
        fill: 'var(--near)', 'paint-order': 'stroke', stroke: 'rgba(11,13,16,.85)',
        'stroke-width': 2.4, style: 'font:700 ' + (L.fontSize * .74) + 'px var(--ui)' }, sg)
        .textContent = '?';
    }
    syls.push({ start: s.start, end: s.end, g: sg });
  }

  /* The marker rides on the dotted line: the highest-frequency polyline sample at
     the marker's x, so the dot never floats away from the note it points at. */
  const points = [];
  for (const line of phrase.lines) for (const p of line) points.push(p);
  points.sort((a, b) => a[0] - b[0]);
  const marker = mk('g', null, g);
  const nowLine = mk('line', { y1: L.top, y2: L.rowsBottom, stroke: 'rgba(247,241,228,.45)',
    'stroke-width': 1, 'stroke-dasharray': '2 4' }, marker);
  const nowDot = mk('circle', { r: 4.5, fill: '#fff', stroke: 'var(--voice)',
    'stroke-width': 2.5 }, marker);

  return { g: g, syls: syls, marker: marker, nowLine: nowLine, nowDot: nowDot, points: points, L: L };
}

/* Which phrase a time belongs to, and whether it is inside it or in a gap. */
function locate(t) {
  let index = -1;
  for (let i = 0; i < D.phrases.length; i += 1) {
    if (D.phrases[i].layout.start <= t) index = i;
  }
  if (index === -1) {
    return { index: 0, inPhrase: false, gapStart: 0, gapEnd: D.phrases[0].layout.start };
  }
  const here = D.phrases[index].layout;
  if (t <= here.end) return { index: index, inPhrase: true, gapStart: here.end, gapEnd: here.end };
  // In the silence before the next line the coming phrase is already on the
  // stage, dimmed: an empty stage hides the words the singer is about to see.
  const following = D.phrases[index + 1];
  return {
    index: following ? index + 1 : index,
    inPhrase: false,
    gapStart: here.end,
    gapEnd: following ? following.layout.start : D.end,
  };
}

let shown = -1;
let spans = [];
/* The dotted pitch line starts visible; the button hides it for a clean read of
   where the words sit against their note rows. */
let dottedOn = true;

/* The line as one string: the dimmed next-line preview, and nothing else. */
function lineText(phrase) {
  const syls = phrase.layout.syllables;
  return phrase.words.map((word) => word.map((k) => syls[k].text).join('')).join(' ');
}

function show(index) {
  if (shown >= 0) built[shown].g.style.display = 'none';
  if (!built[index]) built[index] = build(index);
  built[index].g.style.display = '';
  shown = index;

  cur.textContent = '';
  next.textContent = index + 1 < D.phrases.length ? lineText(D.phrases[index + 1]) : '';
  spans = [];
  const line = D.phrases[index];
  const syls = line.layout.syllables;
  line.words.forEach((word, w) => {
    if (w > 0) cur.append(' ');
    // One box per word, one span per syllable inside it: the words read as
    // words, and the syllable being sung can still be coloured on its own.
    const group = document.createElement('span');
    group.className = 'wd';
    for (const k of word) {
      const span = document.createElement('span');
      span.textContent = syls[k].text;
      group.append(span);
      spans.push(span);
    }
    cur.append(group);
  });
}

function tick(t) {
  const at = locate(t);
  if (at.index !== shown) show(at.index);
  const view = built[shown];
  const L = view.L;

  // A gap shorter than a blink is not worth dimming for: two lines that nearly
  // touch would make the stage flash between them.
  const gap = at.gapEnd - at.gapStart;
  const live = at.inPhrase || gap < 0.05;
  view.g.classList.toggle('dim', !live);
  view.marker.style.display = live ? '' : 'none';

  if (live) {
    const x = L.left + (Math.min(1, Math.max(0, (t - L.start) / Math.max(L.end - L.start, 1e-6)))) *
      (L.right - L.left);
    view.nowLine.setAttribute('x1', x);
    view.nowLine.setAttribute('x2', x);
    view.nowDot.setAttribute('cx', x);
    const points = view.points;
    let y = null;
    for (let i = 0; i < points.length; i += 1) {
      if (points[i][0] >= x) {
        const before = points[i - 1];
        y = before ? before[1] + ((points[i][1] - before[1]) * (x - before[0])) /
          Math.max(points[i][0] - before[0], 0.01) : points[i][1];
        break;
      }
    }
    if (y === null && points.length) y = points[points.length - 1][1];
    view.nowDot.setAttribute('cy', y === null ? L.top + L.rowHeight : y);
    view.nowDot.style.display = y === null ? 'none' : '';
  }

  let active = -1;
  for (let i = 0; i < view.syls.length; i += 1) {
    const s = view.syls[i];
    const now = t >= s.start && t < s.end;
    s.g.classList.toggle('p', t >= s.end);
    s.g.classList.toggle('now', live && now);
    if (live && now) active = i;
  }
  // Between two syllables the last one sung stays lit. Half the room inside a
  // line is those gaps, and a stage with nothing lit leaves the eye no anchor.
  if (live && active < 0) {
    for (let i = 0; i < view.syls.length; i += 1) {
      if (t >= view.syls[i].end) active = i;
    }
    if (active >= 0) view.syls[active].g.classList.add('now');
  }
  // The lyric line follows the same index as the stage: the syllable being sung
  // takes the voice colour inside its word, the ones already sung dim, and the
  // rest wait. Classes are set only when they change, so a playing page is not
  // restyling the whole line on every frame.
  for (let i = 0; i < spans.length; i += 1) {
    const want = i === active ? 'w' : i < active ? 'p' : '';
    if (spans[i].className !== want) spans[i].className = want;
  }

  gapEl.hidden = at.inPhrase || gap < 0.05;
  if (!gapEl.hidden) {
    const share = Math.min(1, Math.max(0, (t - at.gapStart) / Math.max(at.gapEnd - at.gapStart, 1e-6)));
    gapBar.style.width = (share * 100).toFixed(1) + '%';
    gapText.textContent = 'next line in ' + Math.max(0, at.gapEnd - t).toFixed(1) + 's';
  }

  if (!seeking) {
    seek.value = t.toFixed(2);
    seek.style.setProperty('--p', ((t / Math.max(SPAN, 1e-6)) * 100).toFixed(1) + '%');
    document.getElementById('t0').textContent = fmt(t);
  }
}

let seeking = false;
seek.addEventListener('input', () => {
  seeking = true;
  const t = Number(seek.value);
  seek.style.setProperty('--p', ((t / Math.max(SPAN, 1e-6)) * 100).toFixed(1) + '%');
  document.getElementById('t0').textContent = fmt(t);
  tick(t);
});
seek.addEventListener('change', () => {
  audio.currentTime = Number(seek.value);
  seeking = false;
  stopTone();
});

playBtn.addEventListener('click', () => {
  if (audio.paused) audio.play(); else audio.pause();
});
audio.addEventListener('play', () => {
  playBtn.textContent = '❚❚';
  playBtn.classList.add('on');
  if (toneOn) startTone();
});
audio.addEventListener('pause', () => {
  playBtn.textContent = '▶';
  playBtn.classList.remove('on');
  stopTone();
});
audio.addEventListener('ended', () => stopTone());

/* Jump by time, not by index: in the gap before a line the stage already shows
   that line, so "next" must not skip it. */
function jump(direction) {
  const t = audio.currentTime;
  let target = null;
  for (const phrase of D.phrases) {
    const at = phrase.layout.start;
    if (direction < 0) {
      if (at < t - 0.05) target = at;
      continue;
    }
    if (at > t + 0.02) { target = at; break; }
  }
  if (target === null) target = direction < 0 ? 0 : SPAN;
  audio.currentTime = target;
  stopTone();
  tick(target);
}
document.getElementById('prev').addEventListener('click', () => jump(-1));
document.getElementById('fwd').addEventListener('click', () => jump(1));

const speeds = document.getElementById('speeds');
speeds.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  audio.playbackRate = Number(button.dataset.rate);
  audio.preservesPitch = true;
  for (const other of speeds.querySelectorAll('button')) other.classList.toggle('on', other === button);
  stopTone();
});

const dotted = document.getElementById('dotted');
dotted.addEventListener('click', () => {
  dottedOn = dotted.classList.toggle('on') !== false;
  for (const view of built) {
    if (view) view.g.querySelector('.pitch').style.display = dottedOn ? '' : 'none';
  }
});

/* The tone: a WebAudio oscillator on each note, scheduled a hair ahead of the
   audio. Off by default; it is a check on the notes, not a feature. */
let toneOn = false;
let audioCtx = null;
let voices = [];
let scheduledTo = -1;
const tone = document.getElementById('tone');
tone.addEventListener('click', () => {
  toneOn = tone.classList.toggle('on') !== false;
  if (toneOn) { if (!audio.paused) startTone(); } else stopTone();
});
function stopTone() {
  for (const voice of voices) {
    try { voice.stop(); } catch {}
  }
  voices = [];
  scheduledTo = -1;
}
function startTone() {
  audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  scheduledTo = audio.currentTime;
}
function toneTick(t) {
  if (!toneOn || !audioCtx || audio.paused) return;
  const horizon = t + 0.12;
  for (let i = shown; i < D.phrases.length; i += 1) {
    if (D.phrases[i].layout.start > horizon) break;
    for (const s of D.phrases[i].layout.syllables) {
      for (const n of s.notes) {
        if (n.end <= scheduledTo || n.start <= scheduledTo || n.start > horizon) continue;
        const when = audioCtx.currentTime + Math.max(0, (n.start - t) / audio.playbackRate);
        const length = Math.max(0.05, (n.end - n.start) / audio.playbackRate);
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = 440 * Math.pow(2, (n.midi - 69) / 12);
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
  }
  scheduledTo = horizon;
}

window.addEventListener('keydown', (event) => {
  if (event.target.tagName === 'INPUT') return;
  if (event.code === 'Space') { event.preventDefault(); playBtn.click(); }
  if (event.code === 'ArrowRight') jump(1);
  if (event.code === 'ArrowLeft') jump(-1);
});

function frame() {
  const t = audio.currentTime || 0;
  tick(t);
  toneTick(t);
  requestAnimationFrame(frame);
}

/* A data URL has no metadata until it loads, and a seek before that is dropped
   silently, leaving the page showing the excerpt's first frame anyway. */
function seekToStart() {
  if (!D.phrases.length) return;
  audio.currentTime = D.phrases[0].layout.start;
  tick(audio.currentTime);
}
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
