// A folder on this computer, when the page was opened by the local program instead of the web site.

/** The name of the folder, or undefined. */
export const { folder } = document.documentElement.dataset;
const page = Math.random().toString(36).slice(2);
const place = name => `folder/${name}?page=${page}`;
const ok = response => {
  if (!response.ok) throw new Error('The folder can\'t be reached. Is the Muru3D program still running?');
  return response;
};

let known = {};
export async function readFolder() {
  const names = await ok(await fetch(place(''))).json();
  const next = {};
  for (const name of names) {
    const response = ok(await fetch(place(name)));
    const content = name.endsWith('.muru') ? await response.text() : new Uint8Array(await response.arrayBuffer());
    const old = known[name];
    const same = old === content || (typeof content !== 'string' && old?.length === content.length && old.every((b, i) => b === content[i]));
    next[name] = same ? old : content;
  }
  known = next;
  return { ...next };
}

let writing = Promise.resolve();
/** Writes the files that changed, and removes the ones that are gone. One at a time, so that the newest is always last. */
export function writeFolder(files) {
  const now = { ...files };
  const turn = writing.then(() => write(now));
  writing = turn.catch(() => {});
  return turn;
}
async function write(files) {
  const before = known;
  known = files;
  for (const name of Object.keys(files)) {
    if (before[name] !== files[name]) ok(await fetch(place(name), { method: 'PUT', body: files[name] }));
  }
  for (const name of Object.keys(before)) if (!(name in files)) ok(await fetch(place(name), { method: 'DELETE' }));
}

/** Calls back when another program changed files, or wants a file to be shown or a picture to be taken. */
export function watchFolder(changed, show, shoot) {
  const events = new EventSource(place('events'));
  events.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.changed) changed();
    if (message.show) show(message.show);
    if (message.picture) shoot(message.picture);
  };
}
