// Optional speech-to-text on an NVIDIA card. NVIDIA's library is large, so it is
// downloaded into the data folder the first time the setting is on, not shipped
// in the image.
import { execFile } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const LIBRARY = 'nvidia-cublas-cu12==12.9.3.13'; // must match the CUDA version ctranslate2 is built for

/** Uses NVIDIA's own setting: "all" or a GPU ID turns it on; blank, "void" or "none" leaves it off. */
export function wantsNvidia(value = process.env.NVIDIA_VISIBLE_DEVICES) {
  return !['', 'void', 'none', 'false', 'no', 'off', '0'].includes((value ?? '').trim().toLowerCase());
}

/** Returns the folder holding the library, downloading it if needed. */
export async function nvidiaLibrary({ dir, python, library = LIBRARY }) {
  const home = resolve(dir, 'nvidia');
  const marker = join(home, library.replace(/[^\w.-]/g, '_')); // a new version gets downloaded again
  const libs = join(home, 'nvidia', 'cublas', 'lib');
  if (!existsSync(marker)) {
    console.log('Downloading the NVIDIA library, about 600 MB. This only happens once.');
    rmSync(home, { recursive: true, force: true });
    try {
      await run(python, ['-m', 'pip', 'install', '--quiet', '--no-deps', '--no-cache-dir', '--disable-pip-version-check',
        '--only-binary=:all:', '--target', home, library], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: resolve(dir) }, // the download may not fit in /tmp
        maxBuffer: 10e6,
      });
    } catch (e) {
      rmSync(home, { recursive: true, force: true });
      throw new Error(`could not download the NVIDIA library: ${String(e.stderr || e.message).trim().split('\n').at(-1)}`);
    }
    writeFileSync(marker, '');
  }
  return libs;
}
