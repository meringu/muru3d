// Opens a web page in a browser that is on this computer, without a window.
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

function places() {
  const { env, platform } = process;
  if (platform === 'darwin') {
    return ['Google Chrome', 'Microsoft Edge', 'Chromium', 'Brave Browser'].flatMap(n =>
      ['/Applications', join(env.HOME ?? '/', 'Applications')].map(at => `${at}/${n}.app/Contents/MacOS/${n}`));
  }
  if (platform === 'win32') {
    return [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']].flatMap(n =>
      [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean).map(at => join(at, ...n)));
  }
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'].flatMap(n =>
    (env.PATH ?? '').split(delimiter).filter(Boolean).map(at => join(at, n)));
}

/** Gives a function that closes the browser again, or null if there is none. Calls `gone` if it closes by itself. MURU3D_BROWSER can name one. */
export async function openHidden(url, gone) {
  for (const program of process.env.MURU3D_BROWSER ? [process.env.MURU3D_BROWSER] : places()) {
    if (!await access(program, constants.X_OK).then(() => true, () => false)) continue;
    const home = await mkdtemp(join(tmpdir(), 'muru3d-browser-'));
    const browser = spawn(program, ['--headless=new', `--user-data-dir=${home}`, '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--enable-unsafe-swiftshader', url], { stdio: 'ignore' });
    const ended = new Promise(done => browser.once('exit', done).once('error', done));
    ended.then(gone);
    return async () => {
      browser.kill();
      await ended;
      await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    };
  }
  return null;
}
