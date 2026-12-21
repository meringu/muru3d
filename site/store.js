// Models, kept in this browser. Without storage, such as in some private windows, everything else still works.

const asked = request => new Promise((yes, no) => {
  request.onsuccess = () => yes(request.result);
  request.onerror = () => no(request.error);
});

let opened;
const table = async mode => {
  opened ??= new Promise((yes, no) => {
    const request = indexedDB.open('muru3d', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('models', { keyPath: 'id' });
    request.onsuccess = () => yes(request.result);
    request.onerror = () => no(request.error);
  });
  return (await opened).transaction('models', mode).objectStore('models');
};

export const keep = async model => asked((await table('readwrite')).put(model));
export const forget = async id => asked((await table('readwrite')).delete(id));
/** Every model, the last changed first. */
export async function all() {
  try {
    return (await asked((await table('readonly')).getAll())).sort((a, b) => b.changed - a.changed);
  } catch {
    return [];
  }
}
