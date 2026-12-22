import { load } from './engine.js';
import { FRAMES, Renderer, camera, distanceFor, dot, kept, pixelAt, project as toScreen, rayAt } from './render.js';
import { append, check, edgeChoices, fromLink, layFlat, locked, moves, nameFor, pack, pack3mf, showing, stem, toLink, toggleLock, unpack } from './project.js';
import { outline, placed, shapeCode, shapes } from './shapes.js';
import { blank, examples, fetchExample } from './examples.js';
import { folder, readFolder, watchFolder, writeFolder } from './folder.js';
import { Photo } from './photo.js';
import * as store from './store.js';

const $ = id => document.getElementById(id);
const [canvas, code] = [$('canvas'), $('code')];
const darkMode = matchMedia('(prefers-color-scheme: dark)');
const still = matchMedia('(prefers-reduced-motion: reduce)');

const engine = await load().catch(e => {
  $('busy').textContent = `Muru3D could not start. ${e.message}`;
  throw e;
});

let renderer;
let project = { ...blank(), id: crypto.randomUUID() };
let model = { knobs: [], meshes: [] }; // what the compiler said about the open file
let values = [];
let stale = true;    // the code has a mistake, so `model` is older than the code
let shown = null;    // the model that the graphics card draws, with its values
let bounds = null;   // the lowest and highest corner of the model
let fitNext = true;
let hot = -1;        // the number that is lit up
let listed = [];     // the numbers in the panel
let grip = null;     // the surface that was last touched: point, normal, movers
let drag = null;
let tool = 'pull';
let hover = null;    // where the pointer would put a new shape
let ruler = [];      // the places that were measured
const view = { turn: -1.05, tilt: 0.55, distance: 200, centre: [0, 0, 0] };

const source = () => project.files[project.open];

// Settings that this browser remembers
const settings = { steps: 'auto', sizes: false, thinnest: 0.8 };
try {
  Object.assign(settings, JSON.parse(localStorage.getItem('muru3d')));
} catch { /* not kept */ }
function setting(name, value) {
  settings[name] = value;
  try {
    localStorage.setItem('muru3d', JSON.stringify(settings));
  } catch { /* not kept */ }
}

// Messages

let toastTimer = 0;
function toast(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').textContent = '', 3000 + text.length * 50);
}

// The worker does what would make the page wait.

let worker = null;
let sent = {};
const waiting = new Map();
let asked = 0;
function ask(task, details) {
  if (!worker) {
    sent = {};
    worker = new Worker(new URL('worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, result, error } }) => {
      const { yes, no } = waiting.get(id);
      waiting.delete(id);
      if (error) no(new Error(error)); else yes(result);
    };
    worker.onerror = e => {
      e.preventDefault();
      stopWorker('Something went wrong while working on the model.');
    };
  }
  const changed = Object.fromEntries(Object.entries(project.files).filter(([n, f]) => sent[n] !== f));
  sent = { ...project.files };
  const id = ++asked;
  worker.postMessage({ id, task, names: Object.keys(sent), changed, file: project.open, ...details });
  return new Promise((yes, no) => waiting.set(id, { yes, no }));
}
function stopWorker(why) {
  worker?.terminate();
  worker = null;
  for (const { no } of waiting.values()) no(new Error(why));
  waiting.clear();
}

let measuring = 0;
let measureTimer = 0;
function measure(wait = 300) {
  clearTimeout(measureTimer);
  const turn = ++measuring;
  measureTimer = setTimeout(async () => {
    try {
      const { low, high, volume, pieces } = await ask('measure', { across: 120 });
      if (turn !== measuring) return;
      bounds = { low, high };
      const size = low.map((l, i) => format(Number((high[i] - l).toFixed(1))));
      $('size').textContent = `${size.join(' × ')} mm, ${format(Number((volume / 1000).toPrecision(3)))} cm³${pieces > 1 ? `, ${pieces} separate pieces` : ''}`;
    } catch (e) {
      if (turn !== measuring) return;
      $('size').textContent = e.message;
    }
    if (fitNext) {
      fitNext = false;
      fit();
    }
    redraw();
  }, wait);
}

// Drawing

let queued = 0;
let settle = 0;
let frame = 0;
let busyScale = 1;
let last = 0;
function redraw(busy = false) {
  clearTimeout(settle);
  if (busy) settle = setTimeout(redraw, 160);
  redraw.busy = busy;
  frame = 0;
  queued ||= requestAnimationFrame(paint);
}
function paint(now) {
  queued = 0;
  if (!shown || fitNext) return;
  const { busy } = redraw;
  const took = now - last;
  last = now;
  // A slow graphics card gets fewer pixels while things move.
  if (busy && took < 400) busyScale = Math.min(Math.min(devicePixelRatio, 2), Math.max(0.4, busyScale * (took > 34 ? 0.85 : took < 20 ? 1.05 : 1)));
  const widest = widestSide();
  renderer.draw(camera(view), {
    values: shown.model === model ? values : shown.values,
    hot: shown.model === model ? hot : -1,
    dark: darkMode.matches,
    scale: busy ? busyScale : Math.min(devicePixelRatio, 2),
    floor: bounds ? bounds.low[2] : 0,
    spacing: 10 ** Math.floor(Math.log10(widest / 4)),
    thinnest: checking ? settings.thinnest : 0,
    cut: cutPlane(),
    frame: busy ? 0 : frame,
  });
  drawArrow();
  drawLines();
  if (!busy && ++frame < FRAMES) queued = requestAnimationFrame(paint);
}
const widestSide = () => bounds ? Math.max(...bounds.low.map((l, i) => bounds.high[i] - l)) : 50;

function fit() {
  if (!bounds) return;
  view.centre = bounds.low.map((l, i) => (l + bounds.high[i]) / 2);
  const radius = Math.hypot(...bounds.low.map((l, i) => bounds.high[i] - l)) / 2;
  view.distance = distanceFor(radius, canvas.clientWidth, canvas.clientHeight) * 1.08;
  redraw();
}

const looks = { top: [-Math.PI / 2, 1.5], front: [-Math.PI / 2, 0], side: [0, 0] };
$('look').addEventListener('click', e => {
  const look = e.target.dataset.look;
  if (!look) return;
  if (looks[look]) [view.turn, view.tilt] = looks[look];
  fit();
});

// Looking at the inside, and checking for printing

let checking = false;
/** The drawn side of the cut as a plane, or null. */
function cutPlane() {
  if ($('cut-row').hidden || !bounds) return null;
  const axis = Number($('cut-axis').value);
  // From the front, the near side is where y is low. From the side and from the top, it is where x and z are high.
  const sign = axis === 1 ? -1 : 1;
  const [low, high] = sign > 0 ? [bounds.low[axis], bounds.high[axis]] : [bounds.high[axis], bounds.low[axis]];
  const at = high + (low - high) * $('cut-at').valueAsNumber / 100;
  return [0, 1, 2].map(i => i === axis ? sign : 0).concat(at * sign);
}
const small = matchMedia('(max-width: 900px)');
$('cut').onclick = () => {
  if (small.matches && checking) $('check').click();
  $('cut-row').hidden = !$('cut-row').hidden;
  $('cut').setAttribute('aria-pressed', !$('cut-row').hidden);
  redraw();
};
$('cut-axis').onchange = () => redraw();
$('cut-at').oninput = () => redraw(true);
$('check').onclick = () => {
  if (small.matches && !$('cut-row').hidden) $('cut').click();
  checking = !checking;
  $('check').setAttribute('aria-pressed', checking);
  $('check-row').hidden = !checking;
  redraw();
};
$('thinnest').value = settings.thinnest;
$('thinnest').onchange = () => {
  if ($('thinnest').valueAsNumber > 0) setting('thinnest', $('thinnest').valueAsNumber);
  $('thinnest').value = settings.thinnest;
  redraw();
};
$('sizes').setAttribute('aria-pressed', settings.sizes);
$('sizes').onclick = () => {
  setting('sizes', !settings.sizes);
  $('sizes').setAttribute('aria-pressed', settings.sizes);
  redraw();
};

/** Lines over the picture: sizes, what was measured, and where a new shape goes. */
function drawLines() {
  const cam = camera(view);
  const [w, h] = [canvas.clientWidth, canvas.clientHeight];
  const seen = p => dot(p.map((c, i) => c - cam.eye[i]), cam.forward) > 0;
  const to = p => toScreen(cam, p, w, h).map(c => c.toFixed(1)).join(' ');
  const path = (points, kind) => points.every(seen) ? `<path class="${kind}" d="M${points.map(to).join('L')}"/>` : '';
  const words = (p, text) => {
    if (!seen(p)) return '';
    const [x, y] = toScreen(cam, p, w, h);
    return `<text x="${Math.min(w - 40, Math.max(40, x)).toFixed(1)}" y="${Math.min(h - 12, Math.max(20, y)).toFixed(1)}">${text}</text>`;
  };
  const between = (a, b) => a.map((c, i) => (c + b[i]) / 2);
  let out = '';
  if (settings.sizes && bounds && !drag && !stale) {
    const { low, high } = bounds;
    const gap = widestSide() * 0.06;
    // The two sides that face the eye
    const near = [0, 1].map(i => cam.eye[i] > (low[i] + high[i]) / 2);
    const [nx, ny] = near.map((n, i) => n ? high[i] + gap : low[i] - gap);
    const [ex, ey] = near.map((n, i) => n ? high[i] : low[i]);
    const far = near[1] ? low[1] : high[1];
    const lines = [
      [[low[0], ny, low[2]], [high[0], ny, low[2]], [low[0], ey, low[2]], [high[0], ey, low[2]]],
      [[nx, low[1], low[2]], [nx, high[1], low[2]], [ex, low[1], low[2]], [ex, high[1], low[2]]],
      [[nx, far, low[2]], [nx, far, high[2]], [ex, far, low[2]], [ex, far, high[2]]],
    ];
    lines.forEach(([a, b, from, until], i) => {
      out += path([a, b], 'size') + path([from, a], 'faint') + path([until, b], 'faint');
      out += words(between(a, b), format(Number((high[i] - low[i]).toFixed(1))));
    });
  }
  if (tool === 'measure') {
    if (ruler.length === 2) {
      const [a, b] = ruler;
      out += path([a, b], 'ruler') + words(between(a, b), `${format(Number(Math.hypot(...a.map((c, i) => c - b[i])).toFixed(2)))} mm`);
    }
    for (const p of ruler.filter(seen)) {
      const [x, y] = toScreen(cam, p, w, h);
      out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5"/>`;
    }
  }
  if (hover && shapes[tool]) out += outline(hover).map(line => path(line, 'new')).join('');
  $('lines').innerHTML = out;
}

function drawArrow() {
  const show = grip && hot >= 0 && (tool === 'pull' || drag?.moves) && !stale;
  $('arrow').toggleAttribute('hidden', !show || !!drag?.moves);
  $('label').hidden = !show;
  if (!show) return;
  const cam = camera(view);
  const [w, h] = [canvas.clientWidth, canvas.clientHeight];
  const from = drag?.now ?? grip.point;
  const length = 55 * pixelAt(cam, from, h);
  const [x, y] = toScreen(cam, from, w, h);
  const [tx, ty] = toScreen(cam, from.map((c, i) => c + grip.normal[i] * length), w, h);
  const long = Math.hypot(tx - x, ty - y) || 1;
  const [ux, uy] = [(tx - x) / long, (ty - y) / long];
  const line = $('arrow').querySelector('line');
  Object.entries({ x1: x, y1: y, x2: tx, y2: ty }).forEach(([k, v]) => line.setAttribute(k, v));
  $('arrow').querySelector('path').setAttribute('d',
    `M${tx + ux * 14} ${ty + uy * 14}L${tx - uy * 7} ${ty + ux * 7}L${tx + uy * 7} ${ty - ux * 7}Z`);
  const label = $('label');
  label.textContent = drag?.moves ? drag.moves.map(m => title(m.knob)).join(', ') : drag?.stuck ? `${title(hot)} (can't go there)` : title(hot);
  const [lx, ly] = [Math.min(x + 14, w - label.offsetWidth - 8), Math.min(y + 14, h - 40)];
  label.style.translate = `${Math.max(8, lx)}px ${Math.max(8, ly)}px`;
}

function startRenderer() {
  try {
    renderer = new Renderer(canvas);
  } catch (e) {
    $('busy').textContent = e.message;
    renderer = { meshes: new Map(), use: async () => true, draw() {}, setMesh() {}, dropMesh() {} };
  }
  grids.clear();
  shown = null;
}
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  shown = null;
});
canvas.addEventListener('webglcontextrestored', () => {
  startRenderer();
  compile();
});

/** Which bytes each STL on the graphics card came from. */
const grids = new Map();
let showing3d = 0;
async function show(next, file) {
  const turn = ++showing3d;
  const slow = setTimeout(() => $('busy').textContent = 'Preparing the model…', 250);
  try {
    for (const [, name] of next.meshes) {
      const bytes = project.files[name];
      if (grids.get(name) === bytes) continue;
      const grid = await ask('grid', { mesh: name });
      if (turn !== showing3d) return;
      renderer.setMesh(name, grid);
      grids.set(name, bytes);
    }
    if (!await renderer.use(next) || turn !== showing3d) return;
    shown = { model: next, values: next === model ? values : next.knobs.map(k => k.value) };
    redraw();
  } catch (e) {
    if (turn === showing3d && file === project.open) {
      showErrors([{ message: `This model can't be drawn: ${e.message}` }]);
    }
  } finally {
    clearTimeout(slow);
    if (turn === showing3d) $('busy').textContent = '';
  }
}

// Code

const escape = s => s.replace(/[&<]/g, c => ({ '&': '&amp;', '<': '&lt;' })[c]);
let mistakes = [];

function showCode(text = source(), knobs = stale ? [] : model.knobs) {
  if (code.value !== text) {
    const { scrollTop, scrollLeft } = code;
    code.value = text;
    Object.assign(code, { scrollTop, scrollLeft });
  }
  $('colours').innerHTML = `${engine.highlight(text)}\n`;
  let [out, at] = ['', 0];
  const marks = stale
    ? mistakes.filter(m => m.end > m.start).map(m => ({ ...m, kind: 'bad' }))
    : knobs.map((k, i) => ({ ...k, kind: i === hot ? 'hot' : '' }));
  marks.sort((a, b) => a.start - b.start).forEach(m => {
    if (m.start < at) return;
    out += `${escape(text.slice(at, m.start))}<mark class="${m.kind}">${escape(text.slice(m.start, m.end))}</mark>`;
    at = m.end;
  });
  $('marks').innerHTML = `${out}${escape(text.slice(at))}\n`;
  scroll();
}

function scroll() {
  for (const layer of [$('marks'), $('colours')]) {
    layer.scrollTop = code.scrollTop;
    layer.scrollLeft = code.scrollLeft;
  }
}
code.addEventListener('scroll', scroll);

function showErrors(list) {
  mistakes = list;
  $('errors').replaceChildren(...list.map(({ line, start, message, help }) => {
    const item = document.createElement('li');
    if (line) {
      const go = document.createElement('button');
      go.type = 'button';
      go.textContent = `Line ${line}`;
      go.onclick = () => {
        code.focus();
        code.setSelectionRange(start, start);
      };
      item.append(go, ': ');
    }
    item.append(message);
    if (help) {
      const more = document.createElement('span');
      more.textContent = help;
      item.append(more);
    }
    return item;
  }));
}

function compile() {
  engine.setFiles(project.files);
  const result = engine.compile(project.open);
  stale = !result.ok;
  if (result.ok) {
    model = result;
    values = result.knobs.map(k => k.value);
    if (hot >= values.length) hot = -1;
    listed = listed.filter(k => k < values.length);
    showErrors([]);
    show(model, project.open);
    measure(fitNext ? 0 : 300);
  } else {
    [hot, listed, grip] = [-1, [], null];
    clearTimeout(measureTimer);
    measuring++;
    fitNext &&= !shown;
    showErrors(result.errors.length ? result.errors : [{ message: 'This file is empty.' }]);
    $('size').textContent = '';
  }
  showCode();
  showKnobs();
  redraw();
}

const format = v => String(Number(v.toFixed(6)));
const title = k => `${model.knobs[k].label.replaceAll('_', ' ')} ${format(values[k])}`.trim();

/** The source with another value for a number. */
function rewrite(text, knob, value) {
  let number = format(value);
  if (value < 0 && !/[\s(]/.test(text[knob.start - 1] ?? ' ')) number = `(${number})`;
  return { text: text.slice(0, knob.start) + number + text.slice(knob.end), length: number.length };
}

// The project

let saveTimer = 0;
let unsaved = false;
function touch() {
  unsaved = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
  if (location.hash) history.replaceState(null, '', location.pathname);
}
async function save() {
  clearTimeout(saveTimer);
  if (!unsaved) return;
  unsaved = false;
  const { id, name, files, open } = project;
  if (folder) return attempt(writeFolder)(files);
  try {
    await store.keep({ id, name, files, open, changed: Date.now() });
  } catch {
    if (!save.warned) toast('This browser isn\'t keeping your models. Use Save file before you leave.');
    save.warned = true;
  }
}
document.addEventListener('visibilitychange', () => document.hidden && save());
addEventListener('pagehide', save);

function start(next, link = false) {
  save();
  if (!link && location.hash) history.replaceState(null, '', location.pathname);
  project = check({ id: crypto.randomUUID(), ...next });
  [past, future] = [[], []];
  $('name').value = project.name;
  for (const name of grids.keys()) renderer.dropMesh(name);
  grids.clear();
  shown = null;
  showHistory();
  openFile(project.open);
}

function openFile(name, refit = true) {
  project.open = name;
  [hot, listed, grip, drag, typed] = [-1, [], null, null, 0];
  if (refit) {
    [fitNext, bounds] = [true, null];
    $('size').textContent = '';
  }
  setTool('pull');
  code.value = source();
  code.setSelectionRange(0, 0);
  code.scrollTop = 0;
  showFiles();
  compile();
}

function showFiles() {
  const names = Object.keys(project.files);
  const button = (name, text) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.dataset.file = name;
    return b;
  };
  $('files').replaceChildren(...names.filter(n => n.endsWith('.muru')).map(n => {
    const b = button(n, n);
    const open = n === project.open;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', open);
    b.setAttribute('aria-controls', 'editor');
    b.tabIndex = open ? 0 : -1;
    if (open) b.id = 'tab-open';
    return b;
  }));
  $('meshes').replaceChildren(...names.filter(n => n.endsWith('.stl')).map(n => {
    const b = button(n, n);
    b.title = 'Rename or delete';
    return b;
  }));
  $('tab-open')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
$('files').addEventListener('click', e => {
  const { file } = e.target.dataset;
  if (file && file !== project.open) openFile(file);
});
$('files').addEventListener('keydown', e => {
  const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!by) return;
  const names = Object.keys(project.files).filter(n => n.endsWith('.muru'));
  openFile(names.at((names.indexOf(project.open) + by) % names.length));
  $('tab-open').focus();
});
$('meshes').addEventListener('click', e => e.target.dataset.file && rename(e.target.dataset.file));

$('name').addEventListener('input', () => {
  project.name = $('name').value.trim() || 'Model';
  touch();
});
$('name').addEventListener('change', () => $('name').value = project.name);
$('name').addEventListener('keydown', e => e.key === 'Enter' && $('name').blur());

// Undo

let past = [];
let future = [];
let typed = 0;
const snapshot = () => ({ files: { ...project.files }, open: project.open });
function remember(state = snapshot()) {
  past.push(state);
  if (past.length > 300) past.shift();
  future = [];
  showHistory();
}
function step(from, to) {
  if (drag || !from.length) return;
  to.push(snapshot());
  const { files, open } = from.pop();
  const same = open === project.open;
  project.files = files;
  touch();
  if (same) {
    [grip, hot, listed, typed] = [null, -1, [], 0];
    showFiles();
    compile();
  } else openFile(open);
  showHistory();
}
function showHistory() {
  $('undo').disabled = !past.length;
  $('redo').disabled = !future.length;
}
$('undo').onclick = () => step(past, future);
$('redo').onclick = () => step(future, past);

const setSource = text => {
  project.files = { ...project.files, [project.open]: text };
  touch();
};

addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return;
  const key = e.key.toLowerCase();
  const field = e.target.matches('input, textarea');
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    if (key === 's') {
      e.preventDefault();
      $('save').click();
    }
    if ((key !== 'z' && key !== 'y') || e.target === $('name')) return;
    e.preventDefault();
    if (key === 'y' || e.shiftKey) step(future, past); else step(past, future);
  } else if (key === 'escape') {
    if (drag) cancelPull(); else if (tool !== 'pull') setTool('pull');
  } else if (key === 'f' && !field && !e.altKey) fit();
});

code.addEventListener('input', () => {
  if (Date.now() - typed > 700) remember();
  typed = Date.now();
  setSource(code.value);
  [grip, hot, listed] = [null, -1, []];
  compile();
});

let leave = false;
code.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    leave = true;
    return;
  }
  const insert = text => {
    e.preventDefault();
    code.setRangeText(text, code.selectionStart, code.selectionEnd, 'end');
    code.dispatchEvent(new Event('input'));
  };
  if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Tab' && !e.shiftKey && !leave) insert('  ');
  else if (e.key === 'Enter') {
    const line = code.value.slice(code.value.lastIndexOf('\n', code.selectionStart - 1) + 1, code.selectionStart);
    insert(`\n${line.match(/^ */)[0]}${/=\s*$/.test(line) ? '  ' : ''}`);
  }
  if (e.key !== 'Shift') leave = false;
});
code.addEventListener('blur', () => leave = false);

// A number that the cursor is in lights up the surface that it moves.
document.addEventListener('selectionchange', () => {
  if (document.activeElement !== code || drag || stale) return;
  const at = code.selectionStart;
  const k = model.knobs.findIndex(k => k.start <= at && at <= k.end);
  if (k === hot || (k < 0 && Date.now() - typed < 100)) return;
  if (!grip?.movers.some(m => m.knob === k)) {
    grip = null;
    listed = k < 0 ? [] : [k];
  }
  choose(k);
});

// Choosing a number

function choose(k) {
  hot = k;
  showCode();
  showKnobs();
  redraw();
}

function showKnobs() {
  $('knobs-title').textContent = stale ? 'Correct the code to go on'
    : !listed.length ? 'Pull a surface, or put the cursor in a number'
      : grip ? 'Numbers that move this surface' : listed.length > 1 ? 'Numbers of the new shape' : 'The chosen number';
  $('knobs').classList.toggle('idle', hot < 0);
  $('value-label').hidden = $('lock').hidden = hot < 0;
  const focused = $('choices').contains(document.activeElement) ? [...$('choices').children].indexOf(document.activeElement) : -1;
  $('choices').replaceChildren(...listed.map(k => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = title(k) + (isLocked(k) ? ' (locked)' : '');
    b.title = `Line ${source().slice(0, model.knobs[k].start).split('\n').length}`;
    b.setAttribute('aria-pressed', k === hot);
    b.onclick = () => {
      choose(k);
      reveal(model.knobs[k]);
    };
    return b;
  }));
  $('choices').children[focused]?.focus();
  if (hot < 0) return;
  $('lock').textContent = isLocked(hot) ? 'Unlock line' : 'Lock line';
  $('value-name').textContent = model.knobs[hot].label.replaceAll('_', ' ') || 'value';
  if (document.activeElement !== $('value')) $('value').value = format(values[hot]);
}

function lineOf(k) {
  const [text, { start }] = [source(), model.knobs[k]];
  return text.slice(text.lastIndexOf('\n', start) + 1, (text.indexOf('\n', start) + 1 || text.length + 1) - 1);
}
const isLocked = k => !stale && locked(lineOf(k));
$('lock').onclick = () => {
  if (hot < 0) return;
  const at = model.knobs[hot].start;
  remember();
  setSource(toggleLock(source(), at));
  compile();
};
$('steps').value = settings.steps;
$('steps').onchange = () => setting('steps', $('steps').value);

/** Scrolls the code so that a number can be seen. */
function reveal({ start }) {
  const line = source().slice(0, start).split('\n').length - 1;
  const height = parseFloat(getComputedStyle(code).lineHeight);
  const top = line * height;
  if (top < code.scrollTop || top > code.scrollTop + code.clientHeight - 3 * height) {
    code.scrollTo({ top: top - code.clientHeight / 2, behavior: still.matches ? 'auto' : 'smooth' });
  }
}

$('value').addEventListener('change', () => {
  const value = $('value').valueAsNumber;
  if (hot < 0 || !Number.isFinite(value) || value === values[hot]) return;
  remember();
  setSource(rewrite(source(), model.knobs[hot], value).text);
  grip = null;
  compile();
});

// Tools

const hints = {
  pull: '',
  move: matchMedia('(pointer: coarse)').matches ? 'Drag a shape over the ground. Turn the model to its side to move it up or down.'
    : 'Drag a shape over the ground. Hold Shift to move it up or down.',
  round: 'Press an edge of the model to round it.',
  bevel: 'Press an edge of the model to bevel it.',
  measure: 'Press the model to see how thick it is there. Press a second place for the distance.',
  flat: 'Press the side that should lie on the print bed.',
};
for (const [kind, { name, cut }] of Object.entries(shapes)) {
  hints[kind] = `Press the model where the ${name[1] === '3' ? name : name.toLowerCase()} ${kind === 'letters' ? 'go' : 'goes'}.${cut && !['screw', 'insert'].includes(kind) ? ' It goes right through.' : ''}`;
  if (!$('tools').querySelector(`[data-tool=${kind}]`)) $('more-shapes').append(new Option(name, kind));
}
function setTool(name) {
  tool = name;
  [hover, ruler] = [null, []];
  for (const b of $('tools').querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === name);
  const other = [...$('more').options].some(o => o.value === name);
  $('more').value = other ? name : '';
  $('more').classList.toggle('chosen', other);
  $('hint-text').textContent = hints[name];
  $('middle').hidden = !shapes[name];
  canvas.classList.toggle('adding', name !== 'pull');
  canvas.classList.remove('surface');
  redraw();
}
$('tools').addEventListener('click', e => {
  const name = e.target.dataset.tool;
  if (name) setTool(name === tool ? 'pull' : name);
});
$('more').onchange = () => setTool($('more').value || 'pull');
$('middle').onclick = () => {
  const middle = bounds ? bounds.low.map((l, i) => (l + bounds.high[i]) / 2) : [0, 0, 0];
  if (bounds && (!shapes[tool].cut || shapes[tool].faces)) middle[2] = bounds.high[2];
  add({ point: middle, normal: [0, 0, 1] });
};

function ending() {
  if (!stale && model.ending) return model.ending;
  toast(stale ? 'Correct the code first, then add to it.' : 'Muru3D can only add to a shape that is written as one equation.');
  return null;
}

function add(hit) {
  const end = ending();
  if (!end) return;
  const place = placed(tool, hit, widestSide());
  const letters = source().match(/^import "text\.muru"(?: as (\w+))?/m);
  const added = append(source(), end, place.shape.cut ? 'cut' : 'join',
    shapeCode(place, end.solid ?? 'solid', end.point, letters?.[1] ?? 'text'),
    place.shape.imports && !letters ? 'import "text.muru"\n' : '');
  remember();
  setSource(added.source);
  [grip, hot, listed] = [null, -1, []];
  setTool('pull');
  compile();
  if (stale) return;
  const inside = model.knobs.map((k, i) => ({ ...k, i })).filter(k => k.start >= added.start && k.end <= added.end);
  listed = inside.sort((a, b) => a.start - b.start).map(k => k.i);
  const first = inside.find(k => !['right', 'back', 'up'].includes(k.label));
  choose(first?.i ?? listed[0] ?? -1);
  if (hot >= 0) reveal(model.knobs[hot]);
  $('announce').textContent = `Added: ${place.shape.name}.`;
}

/** Moves a place that is nearly in the middle of the model, or level with the origin, to there. */
function aligned(hit) {
  const reach = 8 * pixelAt(camera(view), hit.point, canvas.clientHeight);
  const point = hit.point.map((c, i) => {
    if (Math.abs(hit.normal[i]) > 0.7) return c;
    const close = [0, bounds && (bounds.low[i] + bounds.high[i]) / 2].filter(m => m !== null && Math.abs(c - m) < reach);
    return close[0] ?? c;
  });
  return { ...hit, point };
}

/** Rounds or bevels the edge at a place: tries every call that could have made it, and keeps the one that changes it most. */
function changeEdge(hit) {
  const kind = tool;
  const size = Number((widestSide() / 30).toPrecision(1));
  const here = [0, 1, 2].flatMap(i => [-1, 1].map(s => hit.point.map((c, j) => c + (i === j ? s * size / 8 : 0))));
  here.push(hit.point);
  const old = here.map(p => engine.distance(p));
  const text = source();
  let best = { change: size * 0.002 };
  for (const choice of edgeChoices(text, kind, size, model.ending?.solid ?? 'solid')) {
    engine.setFiles({ ...project.files, [project.open]: choice.source });
    if (!engine.compile(project.open).ok) continue;
    const change = here.reduce((sum, p, i) => sum + Math.abs(engine.distance(p) - old[i]), 0) / here.length;
    if (change > best.change) best = { change, ...choice };
  }
  engine.setFiles(project.files);
  engine.compile(project.open);
  if (!best.source) return toast(`There is no edge here that Muru3D can ${kind}. Zoom in and press right on it.`);
  remember();
  setTool('pull');
  setSource(best.source);
  [grip, hot, listed] = [null, -1, []];
  compile();
  const k = model.knobs.findIndex(k => k.start === best.number);
  if (k < 0) return;
  listed = [k];
  choose(k);
  reveal(model.knobs[k]);
}

function measureAt(hit) {
  ruler = ruler.length === 1 ? [ruler[0], hit.point] : [hit.point];
  const mm = v => format(Number(Math.abs(v).toFixed(2)));
  if (ruler.length === 2) {
    const [a, b] = ruler;
    const by = b.map((c, i) => c - a[i]);
    $('hint-text').textContent = `${mm(Math.hypot(...by))} mm apart: ${mm(by[0])} along x, ${mm(by[1])} along y, ${mm(by[2])} up.`;
  } else {
    const thick = engine.thickness(hit.point, hit.normal, 4000);
    $('hint-text').textContent = `${Number.isFinite(thick) ? `${mm(thick)} mm thick here. ` : ''}Press a second place for the distance.`;
  }
  redraw();
}

function flatten({ normal }, [x, y]) {
  // A curved place, such as a rounded edge, stands for the straight side next to it.
  const around = [[6, 0], [-6, 0], [0, 6], [0, -6]].map(([a, b]) => pickAt([x + a, y + b])).filter(Boolean);
  const axis = normal.map(Math.abs).reduce((best, n, i, all) => n > all[best] ? i : best, 0);
  if (Math.abs(normal[axis]) > 0.85 && around.some(h => dot(h.normal, normal) < 0.9998)) {
    normal = normal.map((n, i) => i === axis ? Math.sign(n) : 0);
  }
  const next = layFlat(source(), normal, model.ending?.solid);
  if (next === null) return toast('Muru3D can only turn a model that begins with shape(x, y, z) =.');
  setTool('pull');
  if (next === source()) return toast('That side is down already.');
  remember();
  setSource(next);
  [grip, hot, listed, fitNext, bounds] = [null, -1, [], true, null];
  compile();
}

// Pointer

const place = e => {
  const box = canvas.getBoundingClientRect();
  return [e.clientX - box.left, e.clientY - box.top];
};
const rayTo = (cam, [x, y]) => rayAt(cam, x, y, canvas.clientWidth, canvas.clientHeight);
const pickAt = at => {
  if (stale || shown?.model !== model) return null;
  const cam = camera(view);
  const ray = rayTo(cam, at);
  const plane = cutPlane();
  const part = plane ? kept(cam.eye, ray, cam.far, plane) : cam;
  return part && engine.pick(part.eye, ray, part.far);
};

/** How far along the arrow the pointer is: the point on that line closest to the pointer's ray. */
function reach(cam, at) {
  const ray = rayTo(cam, at);
  const { point, normal } = drag.grip;
  const w = point.map((c, i) => c - cam.eye[i]);
  const b = dot(normal, ray);
  return (b * dot(w, ray) - dot(w, normal)) / (1 - b * b);
}

const touches = new Map();
let pinch = 0;
let press = null; // where a tap started, while it can still be a tap

canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  if (document.activeElement === code || document.activeElement === $('value')) document.activeElement.blur();
  const at = place(e);
  touches.set(e.pointerId, at);
  if (touches.size > 1) {
    // A second finger means turning, not pulling.
    if (drag) cancelPull();
    press = null;
    pinch = spread();
    return;
  }
  press = e.button === 0 ? at : null;
  if (e.button === 0 && tool === 'move') return startMove(at);
  if (e.button !== 0 || e.shiftKey || tool !== 'pull') return;
  const hit = pickAt(at);
  if (!hit) return;
  // Touching a surface again keeps the number that was chosen for it, if that number still moves it.
  const keep = grip?.movers.length && hit.movers.some(m => m.knob === hot) && !isLocked(hot);
  grip = hit;
  listed = hit.movers.map(m => m.knob);
  choose(keep ? hot : listed.find(k => !isLocked(k)) ?? -1);
  if (hot < 0) {
    toast(listed.length ? 'Every number that moves this surface is locked.' : 'No number in this file moves this surface.');
    return;
  }
  reveal(model.knobs[hot]);
  const cam = camera(view);
  drag = { grip: hit, before: snapshot(), text: source(), from: at, start: values[hot] };
  // Pulling towards the eye can't be measured along the arrow, so there up means out.
  drag.flat = Math.abs(dot(hit.normal, rayTo(cam, at))) > 0.97;
  drag.zero = drag.flat ? 0 : reach(cam, at);
  drag.pixel = pixelAt(cam, hit.point, canvas.clientHeight);
  drag.speed = hit.movers.find(m => m.knob === hot).speed;
  canvas.classList.add('pulling');
});

function startMove(at) {
  const hit = pickAt(at);
  if (!hit) return;
  // The last `move` in the code that this surface follows, as with other numbers
  const near = hit.movers.map(m => m.knob);
  const group = moves(source(), model.knobs).findLast(g => g.some(m => near.includes(m.knob)));
  const free = group?.filter(m => !isLocked(m.knob));
  if (!free?.length) {
    toast(group ? 'The numbers that move this are locked.' : 'This shape has no solid.move in this file, so it can\'t be moved here.');
    return;
  }
  press = null;
  grip = hit;
  listed = group.map(m => m.knob);
  choose((free.find(m => near.includes(m.knob)) ?? free[0]).knob);
  reveal(model.knobs[hot]);
  const cam = camera(view);
  drag = { grip: hit, before: snapshot(), text: source(), from: at, pixel: pixelAt(cam, hit.point, canvas.clientHeight),
    moves: free.map(m => ({ ...m, start: values[m.knob], way: engine.way(m.knob, hit.point, [0, 1, 2].map(i => i === m.axis ? 1 : 0), widestSide()) })) };
  canvas.classList.add('pulling');
}

/** Moves a shape with the pointer, over a plane or up and down. */
function move(at, upright) {
  if (!drag.moved && Math.hypot(at[0] - drag.from[0], at[1] - drag.from[1]) < 3) return;
  drag.moved = true;
  const cam = camera(view);
  const { point } = drag.grip;
  const ahead = cam.forward.map(Math.abs);
  // The ground, unless it is seen almost from the side
  const axis = !upright && ahead[2] > 0.3 ? 2 : ahead[0] > ahead[1] ? 0 : 1;
  const meets = place => {
    const ray = rayTo(cam, place);
    const t = (point[axis] - cam.eye[axis]) / ray[axis];
    return t > 0 && t < cam.far ? cam.eye.map((c, i) => c + ray[i] * t) : null;
  };
  const [from, to] = [meets(drag.from), meets(at)];
  if (!from || !to) return;
  const by = to.map((c, i) => upright && i !== 2 ? 0 : c - from[i]);
  const text = [];
  for (const { knob, start, way } of drag.moves) {
    const value = stepped(start + dot(by, way), drag.pixel, dot(by, way));
    values[knob] = value;
    engine.setKnob(knob, value);
    text.push({ knob, value });
  }
  drag.now = point.map((c, i) => c + drag.moves.reduce((sum, m) => sum + (values[m.knob] - m.start) * m.way[i], 0));
  writeNumbers(text);
}

/** Puts several numbers in the code that a drag started with. */
function writeNumbers(changes) {
  let text = drag.text;
  const old = model.knobs;
  const next = old.map(k => ({ ...k }));
  for (const { knob, value } of changes.toSorted((a, b) => old[b.knob].start - old[a.knob].start)) {
    const done = rewrite(text, old[knob], value);
    text = done.text;
    const shift = done.length - (old[knob].end - old[knob].start);
    next.forEach((k, i) => {
      if (i === knob) k.end = k.start + done.length;
      else if (old[i].start > old[knob].start) [k.start, k.end] = [k.start + shift, k.end + shift];
    });
  }
  setSource(text);
  showCode(text, next);
  showKnobs();
  redraw(true);
}

/** A value in the steps that were chosen. Otherwise in what the pointer can aim at from here: closer in means finer. */
function stepped(value, aim, changed = 1) {
  if (!changed) return value;
  const ten = 10 ** Math.max(-6, Math.min(0, Math.floor(Math.log10(aim))));
  const step = settings.steps === 'auto' ? [ten, 5 * ten, 10 * ten].find(s => s >= aim * 0.7) ?? ten : Number(settings.steps);
  return Number((Math.round(value / step) * step).toFixed(6));
}

canvas.addEventListener('pointermove', e => {
  const [at, before] = [place(e), touches.get(e.pointerId)];
  if (!before) {
    if (e.pointerType === 'mouse' && (tool === 'pull' || tool === 'move')) canvas.classList.toggle('surface', !!pickAt(at)?.movers.length);
    if (e.pointerType === 'mouse' && shapes[tool]) {
      const hit = pickAt(at);
      hover = hit && placed(tool, aligned(hit), widestSide());
      drawLines();
    }
    return;
  }
  if (press && Math.hypot(at[0] - press[0], at[1] - press[1]) > 4) press = null;
  if (press && !drag) return;
  touches.set(e.pointerId, at);
  const [dx, dy] = [at[0] - before[0], at[1] - before[1]];
  if (touches.size > 1) {
    const now = spread();
    zoom(pinch / now);
    pinch = now;
    turn(dx / 2, dy / 2);
  } else if (drag) drag.moves ? move(at, e.shiftKey) : pull(at);
  else if (e.shiftKey || e.buttons & 4) {
    const cam = camera(view);
    const pixel = pixelAt(cam, view.centre, canvas.clientHeight);
    view.centre = view.centre.map((c, i) => c + (dy * cam.up[i] - dx * cam.right[i]) * pixel);
    redraw(true);
  } else turn(dx, dy);
});

function turn(dx, dy) {
  view.turn -= dx * 0.008;
  view.tilt = Math.max(-1.5, Math.min(1.5, view.tilt + dy * 0.008));
  redraw(true);
}
function zoom(by) {
  view.distance = Math.min(9000, Math.max(2, view.distance * by));
  redraw(true);
}

const spread = () => {
  const [a, b] = [...touches.values()];
  return Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1]));
};

function pull(at) {
  if (!drag.moved && Math.hypot(at[0] - drag.from[0], at[1] - drag.from[1]) < 3) return;
  drag.moved = true;
  const cam = camera(view);
  const by = drag.flat ? (drag.from[1] - at[1]) * drag.pixel : reach(cam, at) - drag.zero;
  const target = drag.grip.point.map((c, i) => c + drag.grip.normal[i] * by);
  const exact = engine.solve(hot, target, view.distance);
  drag.stuck = !Number.isFinite(exact);
  if (!drag.stuck) {
    const value = stepped(exact, drag.pixel / Math.abs(drag.speed));
    drag.now = target;
    values[hot] = value;
    engine.setKnob(hot, value);
    writeNumbers([{ knob: hot, value }]);
  }
  redraw(true);
}

function finish() {
  const { before, now, moved, text } = drag;
  drag = null;
  canvas.classList.remove('pulling');
  if (!moved || source() === text) return redraw();
  remember(before);
  if (now) grip = { ...grip, point: now };
  compile();
  $('announce').textContent = title(hot);
}

function cancelPull() {
  const { text } = drag;
  drag = null;
  canvas.classList.remove('pulling');
  if (source() === text) return redraw();
  setSource(text);
  compile();
}

for (const type of ['pointerup', 'pointercancel']) {
  canvas.addEventListener(type, e => {
    const at = touches.get(e.pointerId);
    touches.delete(e.pointerId);
    if (touches.size) return;
    if (drag) type === 'pointerup' ? finish() : cancelPull();
    else if (press && at && type === 'pointerup' && !e.shiftKey) {
      if (tool === 'pull') {
        if (hot >= 0 || grip) {
          [grip, listed] = [null, []];
          choose(-1);
        }
      } else {
        const hit = pickAt(at);
        if (!hit) {
          if (!stale) toast('There is no surface here.');
        } else if (tool === 'measure') measureAt(hit);
        else if (tool === 'flat') flatten(hit, at);
        else if (tool === 'round' || tool === 'bevel') changeEdge(hit);
        else if (tool === 'move') toast('Drag the shape to move it.');
        else add(aligned(hit));
      }
    }
    press = null;
  });
}

canvas.addEventListener('wheel', e => {
  e.preventDefault();
  zoom(Math.exp(e.deltaY * (e.deltaMode ? 0.03 : e.ctrlKey ? 0.01 : 0.0012)));
}, { passive: false });

canvas.addEventListener('keydown', e => {
  const keys = {
    ArrowLeft: () => turn(-12, 0), ArrowRight: () => turn(12, 0), ArrowUp: () => turn(0, -12), ArrowDown: () => turn(0, 12),
    '+': () => zoom(0.9), '=': () => zoom(0.9), '-': () => zoom(1.1),
  };
  if (!keys[e.key] || e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  keys[e.key]();
});

canvas.addEventListener('pointerleave', () => {
  if (!hover) return;
  hover = null;
  drawLines();
});

new ResizeObserver(() => redraw()).observe(canvas);
darkMode.addEventListener('change', () => redraw());

// Files

const byteSize = 60e6;
const read = async file => {
  if (file.size > byteSize) throw new Error(`${file.name} is larger than 60 MB.`);
  return new Uint8Array(await file.arrayBuffer());
};
const decode = bytes => new TextDecoder().decode(bytes);

/** Reads STL files under names that aren't used yet. Returns [name, bytes]. */
async function readMeshes(files, used) {
  const out = [];
  for (const file of files) {
    const bytes = await read(file);
    const name = nameFor(file.name, n => used(n) || out.some(([o]) => o === n));
    const trial = `${name}.stl`;
    const found = engine.setFiles({ ...project.files, [trial]: bytes })[trial];
    engine.setFiles(project.files);
    if (!found.ok) throw new Error(`Can't read ${file.name}: ${found.error}.`);
    if (found.open) toast(`${file.name} isn't closed: ${found.open} edges have a gap beside them. Parts of it may look wrong.`);
    out.push([name, bytes]);
  }
  return out;
}

async function addMeshes(files) {
  const end = ending();
  if (!end) return;
  const word = n => new RegExp(`\\b${n}\\b`).test(source()) || `${n}.stl` in project.files || `${n}.muru` in project.files;
  const meshes = await readMeshes(files, word);
  const before = snapshot();
  for (const [name, bytes] of meshes) {
    engine.setFiles(project.files);
    const at = engine.compile(project.open).ending;
    const text = append(source(), at, 'join', `${name}.shape(${at.solid ?? 'solid'}.move(${at.point}, (0, 0, 0)))`).source;
    project.files = { ...project.files, [`${name}.stl`]: bytes, [project.open]: `import "${name}.stl"\n${text}` };
  }
  remember(before);
  touch();
  showFiles();
  [grip, hot, listed, fitNext] = [null, -1, [], true];
  $('size').textContent = '';
  compile();
}

async function openFiles(list) {
  if (folder) throw new Error('This page shows a folder. Put .muru files in it, or open them at muru3d.henare.dev.');
  const files = [...list];
  const kind = end => files.filter(f => f.name.toLowerCase().endsWith(end));
  const [packed, texts, meshes] = [kind('.muru3d'), kind('.muru'), kind('.stl')];
  if (packed.length) return start(await unpack(await read(packed[0]), packed[0].name.replace(/\.muru3d$/i, '')));
  if (!texts.length && !meshes.length) throw new Error('Muru3D opens .muru3d, .muru and .stl files.');
  // A .muru file finds its parts by name, so names stay as they are when they can.
  const contents = {};
  for (const file of texts) contents[`${nameFor(file.name, n => `${n}.muru` in contents)}.muru`] = decode(await read(file));
  const found = await readMeshes(meshes, n => `${n}.muru` in contents);
  for (const [name, bytes] of found) contents[`${name}.stl`] = bytes;
  if (!texts.length) contents['model.muru'] = showing(found.map(f => f[0]));
  const open = Object.keys(contents).find(n => n.endsWith('.muru'));
  start({ name: files[0].name.replace(/\.[^.]*$/, '').slice(0, 60), files: contents, open });
}
const opened = () => {
  // What was opened from a file is kept straight away.
  touch();
  $('models').close();
};
const attempt = job => async (...args) => {
  try {
    await job(...args);
  } catch (e) {
    toast(e.message);
  }
};

$('open').onclick = () => $('picker').click();
$('picker').onchange = attempt(async () => {
  const files = [...$('picker').files];
  $('picker').value = '';
  if (!files.length) return;
  $('models').close();
  await openFiles(files);
  opened();
});
$('import').onclick = () => $('stl-picker').click();
$('stl-picker').onchange = attempt(async () => {
  const files = [...$('stl-picker').files];
  $('stl-picker').value = '';
  if (files.length) await addMeshes(files);
});

const carries = e => e.dataTransfer?.types.includes('Files');
addEventListener('dragover', e => {
  if (!carries(e)) return;
  e.preventDefault();
  document.body.classList.add('dropping');
});
addEventListener('dragleave', e => e.relatedTarget || document.body.classList.remove('dropping'));
addEventListener('drop', attempt(async e => {
  if (!carries(e)) return;
  e.preventDefault();
  document.body.classList.remove('dropping');
  const files = [...e.dataTransfer.files];
  const dialog = $('models').open;
  if (!dialog && files.every(f => /\.stl$/i.test(f.name))) return addMeshes(files);
  await openFiles(files);
  opened();
}));

const fileName = () => project.name.replace(/[^\p{L}\p{N}._ -]+/gu, '').trim() || 'model';
function download(content, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(content instanceof Blob ? content : new Blob([content]));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
$('save').onclick = attempt(async () => download(await pack(project), `${fileName()}.muru3d`));

$('share').onclick = attempt(async () => {
  if (Object.keys(project.files).some(n => n.endsWith('.stl'))) {
    throw new Error('A link can\'t hold an STL file. Use Save file and send that.');
  }
  const link = `${location.origin}${location.pathname}#m=${await toLink(project)}`;
  try {
    await navigator.clipboard.writeText(link);
    toast('Copied. Whoever opens the link gets their own copy of this model.');
  } catch {
    history.replaceState(null, '', link);
    toast('The link is in the address bar.');
  }
});

// Parts

let naming = null;
function askName(heading, name, canDelete, done) {
  naming = { name, done };
  $('naming-title').textContent = heading;
  $('naming-input').value = name;
  $('naming-input').setCustomValidity('');
  $('naming-delete').hidden = !canDelete;
  $('naming').returnValue = '';
  $('naming').showModal();
  $('naming-input').select();
}
$('naming-input').addEventListener('input', () => {
  const name = $('naming-input').value;
  const taken = name !== naming.name && (['solid', 'math'].includes(name) || `${name}.muru` in project.files || `${name}.stl` in project.files);
  $('naming-input').setCustomValidity(taken ? 'This name is used already.' : '');
});
$('naming').addEventListener('close', () => {
  const { returnValue } = $('naming');
  if (returnValue) naming.done($('naming-input').value, returnValue === 'delete');
});

$('add-part').onclick = () => {
  const used = n => `${n}.muru` in project.files || `${n}.stl` in project.files;
  askName('New part', nameFor('part', used), false, name => {
    remember();
    project.files = { ...project.files, [`${name}.muru`]: `import "solid.muru"

type Vec = (f64, f64, f64)

# Another file can use this part:
#   import "${name}.muru"
#   ${name}.${name}(p, 20)
export ${name} : (Vec, f64) -> f64
${name}(p, size) = solid.rounded_box(p, (size, size, size), 2)

export shape : (f64, f64, f64) -> f64
shape(x, y, z) = ${name}((x, y, z), 20)
` };
    touch();
    openFile(`${name}.muru`);
  });
};
$('file-button').onclick = () => rename(project.open);

function rename(file) {
  const end = file.slice(file.lastIndexOf('.'));
  const from = stem(file);
  const only = end === '.muru' && Object.keys(project.files).filter(n => n.endsWith('.muru')).length === 1;
  askName(file, from, !only, (name, gone) => {
    if (!gone && name === from) return;
    // The code goes on using the old name for it.
    const moved = code => code.replaceAll(`import "${file}" as `, `import "${name}${end}" as `)
      .replaceAll(`import "${file}"`, `import "${name}${end}" as ${from}`);
    remember();
    project.files = Object.fromEntries(Object.entries(project.files).filter(([n]) => !gone || n !== file)
      .map(([n, f]) => [n === file ? `${name}${end}` : n, typeof f === 'string' && !gone ? moved(f) : f]));
    touch();
    const open = project.open === file ? (gone ? Object.keys(project.files).find(n => n.endsWith('.muru')) : `${name}${end}`) : project.open;
    openFile(open);
  });
}

// Models

$('examples').replaceChildren(...examples.map(example => {
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  const picture = Object.assign(new Image(400, 300), { src: example.picture, alt: '', loading: 'lazy' });
  const [name, about] = [document.createElement('b'), document.createElement('span')];
  [name.textContent, about.textContent] = [example.name, example.about];
  button.append(picture, name, about);
  button.onclick = attempt(async () => {
    const next = await fetchExample(example);
    $('models').close();
    start(next);
  });
  item.append(button);
  return item;
}));

async function listModels() {
  const all = await store.all();
  $('yours-title').hidden = !all.length;
  $('yours').replaceChildren(...all.map(saved => {
    const item = document.createElement('li');
    const [open, remove] = [document.createElement('button'), document.createElement('button')];
    open.type = remove.type = 'button';
    open.textContent = saved.name;
    open.title = `Changed ${new Date(saved.changed).toLocaleString()}`;
    if (saved.id === project.id) open.setAttribute('aria-current', 'true');
    open.onclick = () => {
      $('models').close();
      if (saved.id !== project.id) start(saved);
    };
    remove.textContent = 'Delete';
    remove.setAttribute('aria-label', `Delete ${saved.name}`);
    remove.onclick = attempt(async () => {
      if (!remove.dataset.sure) {
        remove.dataset.sure = 'yes';
        remove.textContent = 'Really delete';
        remove.setAttribute('aria-label', `Really delete ${saved.name}`);
        return;
      }
      await store.forget(saved.id);
      if (saved.id === project.id) {
        clearTimeout(saveTimer);
        unsaved = false;
        start(await fetchExample(examples[0]));
      }
      await listModels();
      $('new').focus();
    });
    item.append(open, remove);
    return item;
  }));
}
$('models-button').onclick = async () => {
  await save();
  await listModels();
  $('models').showModal();
};
$('new').onclick = () => {
  $('models').close();
  start(blank());
  touch();
};

// Export

let exporting = false;
const cubes = () => Number(new FormData($('export-form')).get('detail'));
function describeExport() {
  const step = widestSide() / cubes();
  $('detail').textContent = `Details down to about ${Number(step.toPrecision(2))} mm.${cubes() > 200 ? ' This can take a while.' : ''}`;
}
$('export-button').onclick = () => {
  if (stale) return toast('Correct the code first, then export.');
  $('export-status').textContent = '';
  const parts = Object.keys(project.files).filter(n => /^export shape\b/m.test(n.endsWith('.muru') ? project.files[n] : ''));
  $('parts-row').hidden = parts.length < 2;
  if (parts.length < 2) $('export-form').elements.parts.value = 'open';
  $('parts-open').textContent = project.open;
  $('parts-all').textContent = parts.join(', ');
  $('parts-all').dataset.parts = parts.join(' ');
  describeExport();
  $('exporting').showModal();
};
$('export-form').addEventListener('change', describeExport);
$('export-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (exporting) return;
  exporting = true;
  $('make').disabled = true;
  $('cancel-export').textContent = 'Cancel';
  $('export-status').textContent = 'Working…';
  const format = new FormData($('export-form')).get('format');
  try {
    const parts = new FormData($('export-form')).get('parts') === 'all' ? $('parts-all').dataset.parts.split(' ') : [project.open];
    const { bytes, triangles, pieces } = await ask('export', { across: cubes(), format, parts });
    const file = format === 'stl' ? new Blob([bytes]) : await pack3mf(bytes);
    download(file, `${fileName()}.${format}`);
    const size = file.size > 1e6 ? `${(file.size / 1e6).toFixed(1)} MB` : `${Math.ceil(file.size / 1e3)} kB`;
    $('export-status').textContent = `Done: ${triangles.toLocaleString()} triangles, ${size}.${pieces > parts.length ? ` It has ${pieces} pieces that don't touch.` : ''}`;
  } catch (error) {
    $('export-status').textContent = error.message;
  }
  exporting = false;
  $('make').disabled = false;
  $('cancel-export').textContent = 'Close';
});
$('cancel-export').onclick = () => $('exporting').close();
$('exporting').addEventListener('close', () => exporting && stopWorker('Stopped.'));

// Pictures

const PASSES = 400;
const simple = { setting: 'studio', backdrop: '#e9e6df', material: 'satin', colour: '#d9601c', layer: '0', light: '-50', lens: '60', blur: '10', size: '1600x1200' };
let photo = null;      // the renderer, from the first picture on
let photoOf = null;    // the model that it has
let scene = null;      // where its camera is
let hasPhoto = false;
let photoTimer = 0;
const photoForm = () => Object.fromEntries(new FormData($('photo-form')));

/** Starts the picture again. While something moves it is small, and soon after that full size. */
function takePhoto(quick = false) {
  clearTimeout(photoTimer);
  if (!scene || !photoOf) return;
  const f = photoForm();
  let [width, height] = f.size.split('x').map(Number);
  $('photo-canvas').style.setProperty('--shape', width / height);
  const scale = quick ? Math.min(1, 360 / Math.max(width, height)) : 1;
  [width, height] = [width, height].map(n => Math.round(n * scale));
  if (quick) photoTimer = setTimeout(takePhoto, 350);
  const passes = quick ? 6 : PASSES;
  photo.take({ view: scene, values, low: bounds.low, high: bounds.high, width, height, setting: f.setting === 'photo' && !hasPhoto ? 'studio' : f.setting,
    material: f.material, colour: f.colour, backdrop: f.backdrop, layer: Number(f.layer), light: f.light * Math.PI / 180,
    lens: 0.55 * (0.12 / 0.55) ** (f.lens / 100), blur: (f.blur / 100) ** 2 }, passes, done => {
    if (!quick) $('photo-status').textContent = done < PASSES ? `${Math.round(done / PASSES * 100)}% done. Download it whenever it looks good.` : 'Done.';
  }).catch(e => $('photo-status').textContent = e.message);
}
function photoRows() {
  const { setting } = photoForm();
  $('backdrop-row').hidden = setting !== 'studio';
  $('photo-choose').hidden = setting !== 'photo';
  $('photo-help').hidden = setting !== 'photo' || !hasPhoto;
}

$('photo-button').onclick = attempt(async () => {
  // A model that was just opened or changed is still being measured.
  for (let i = 0; i < 100 && !stale && !bounds; i++) await new Promise(done => setTimeout(done, 100));
  if ($('photo').open) return;
  if (stale || !bounds) throw new Error(stale ? 'Correct the code first, then make a picture.' : 'The model has no size, so there is nothing to show.');
  const form = $('photo-form').elements;
  for (const [name, value] of Object.entries({ ...simple, ...settings.photo })) form[name].value = value;
  // A photo isn't kept, so it has to be chosen again.
  if (form.setting.value === 'photo' && !hasPhoto) form.setting.value = 'studio';
  photoRows();
  $('photo').showModal();
  $('photo-status').textContent = 'Preparing…';
  photo ??= new Photo($('photo-canvas'));
  photoOf = null;
  for (const [, name] of model.meshes) photo.setMesh(name, await ask('grid', { mesh: name }));
  const next = model;
  if (!await photo.use(next) || !$('photo').open) return;
  photoOf = next;
  const [w, h] = photoForm().size.split('x').map(Number);
  const radius = Math.hypot(...bounds.low.map((l, i) => bounds.high[i] - l)) / 2;
  scene = { ...view, centre: bounds.low.map((l, i) => (l + bounds.high[i]) / 2), distance: distanceFor(radius, w, h), tilt: Math.max(0.12, view.tilt * 0.75) };
  takePhoto();
});
$('photo-form').addEventListener('input', () => {
  setting('photo', photoForm());
  photoRows();
  takePhoto(true);
});
$('photo-form').addEventListener('submit', e => e.preventDefault());
$('photo-form').elements.setting.addEventListener('change', () => photoForm().setting === 'photo' && !hasPhoto && $('photo-picker').click());
$('photo-choose').onclick = () => $('photo-picker').click();
$('photo-picker').onchange = attempt(async () => {
  const [file] = $('photo-picker').files;
  $('photo-picker').value = '';
  if (!file) return;
  try {
    const whole = await createImageBitmap(file);
    const scale = Math.min(1, 4096 / Math.max(whole.width, whole.height));
    const sheet = new OffscreenCanvas(Math.round(whole.width * scale), Math.round(whole.height * scale));
    sheet.getContext('2d').drawImage(whole, 0, 0, sheet.width, sheet.height);
    photo.setPhoto(sheet);
  } catch {
    $('photo-status').textContent = `${file.name} isn't a picture that this browser can open.`;
    return;
  }
  hasPhoto = true;
  photoRows();
  takePhoto();
});
$('photo-save').onclick = attempt(async () => {
  if (!photo?.layers) return;
  // Not the small one that is shown while things move
  if (photo.width !== Number(photoForm().size.split('x')[0])) return $('photo-status').textContent = 'One moment, then press Download again.';
  download(await photo.file(), `${fileName()}.png`);
});
$('photo-close').onclick = () => $('photo').close();
$('photo').addEventListener('close', () => {
  clearTimeout(photoTimer);
  photo?.stop();
  photoOf = null;
});

const fingers = new Map();
$('photo-canvas').addEventListener('pointerdown', e => {
  $('photo-canvas').setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, [e.clientX, e.clientY]);
});
for (const type of ['pointerup', 'pointercancel']) $('photo-canvas').addEventListener(type, e => fingers.delete(e.pointerId));
/** Moves the camera of the picture: turning, going sideways and up, and going closer. */
function moveCamera(dx, dy, sideways, closer = 1) {
  if (!scene) return;
  if (sideways) {
    const cam = camera(scene);
    const pixel = pixelAt(cam, scene.centre, $('photo-canvas').clientHeight);
    scene.centre = scene.centre.map((c, i) => c + (dy * cam.up[i] - dx * cam.right[i]) * pixel);
  } else {
    scene.turn -= dx * 0.008;
    scene.tilt = Math.max(0.01, Math.min(1.5, scene.tilt + dy * 0.008));
  }
  scene.distance = Math.min(9000, Math.max(2, scene.distance * closer));
  takePhoto(true);
}
$('photo-canvas').addEventListener('pointermove', e => {
  const old = fingers.get(e.pointerId);
  if (!old) return;
  const gap = () => {
    const [a, b] = [...fingers.values()];
    return b ? Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])) : 1;
  };
  const before = gap();
  fingers.set(e.pointerId, [e.clientX, e.clientY]);
  const two = fingers.size > 1;
  moveCamera((e.clientX - old[0]) / fingers.size, (e.clientY - old[1]) / fingers.size, two || e.shiftKey || e.buttons & 4, before / gap());
});
$('photo-canvas').addEventListener('wheel', e => {
  e.preventDefault();
  moveCamera(0, 0, false, Math.exp(e.deltaY * (e.deltaMode ? 0.03 : 0.0012)));
}, { passive: false });
$('photo-canvas').addEventListener('keydown', e => {
  const by = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12], '+': [0, 0, false, 0.9], '=': [0, 0, false, 0.9], '-': [0, 0, false, 1.1] }[e.key];
  if (!by || e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  moveCamera(...by);
});

// Help

$('help-button').onclick = () => {
  if (!$('library').rows.length) {
    for (const [call, about] of engine.library()) {
      const row = $('library').insertRow();
      const head = document.createElement('th');
      head.scope = 'row';
      head.innerHTML = '<code></code>';
      head.firstChild.textContent = call;
      row.append(head);
      row.insertCell().textContent = about;
    }
  }
  $('help').showModal();
  $('help').scrollTop = 0;
};

// Start: a link, then the last model, then the first example.

async function fromHash() {
  if (!location.hash.startsWith('#m=')) return false;
  try {
    start(await fromLink(location.hash.slice(3)), true);
    return true;
  } catch (e) {
    toast(e.message);
    return false;
  }
}
if (!folder) addEventListener('hashchange', fromHash);

/** Shows a folder on this computer. Another program can change its files at any time. */
async function openFolder() {
  $('models-button').hidden = true;
  $('name').readOnly = true;
  const read = async () => {
    const files = await readFolder();
    return Object.keys(files).some(n => n.endsWith('.muru')) ? files : null;
  };
  const files = await read();
  const main = files && Object.keys(files).find(n => n.endsWith('.muru') && /^export shape\b/m.test(files[n]));
  start({ ...(files ? { files, open: main } : blank()), name: folder });
  let turn = Promise.resolve();
  const idle = async () => {
    while (drag) await new Promise(done => setTimeout(done, 100));
    await save();
  };
  const changed = async () => {
    await idle();
    const files = await read();
    if (!files || drag) return;
    const [now, open] = [project.files, project.open];
    if (Object.keys({ ...now, ...files }).every(n => now[n] === files[n])) return;
    remember();
    project.files = files;
    if (!(open in files)) return openFile(Object.keys(files).find(n => n.endsWith('.muru')));
    [grip, hot, listed, typed] = [null, -1, [], 0];
    showFiles();
    compile();
  };
  const show = async file => {
    await idle();
    if (file in project.files && file !== project.open) openFile(file);
  };
  watchFolder(() => turn = turn.then(attempt(changed)), file => turn = turn.then(() => show(file)));
}

startRenderer();
if (folder) await attempt(openFolder)();
else if (!await fromHash()) {
  const [saved] = await store.all();
  await attempt(async () => start(saved ?? await fetchExample(examples[0])))();
}
document.documentElement.dataset.ready = 'yes';
