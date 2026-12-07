import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import pngToIco from 'png-to-ico';
import sharp from 'sharp';

const EXPECTED_SIZES = Object.freeze([16, 24, 32, 48, 64, 128, 256] as const);
const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const resourcesDirectory = resolve(scriptDirectory, '..', 'resources');
const sourceSvg = join(resourcesDirectory, 'icon.svg');
const outputIco = join(resourcesDirectory, 'icon.ico');
const generatedPngDirectory = join(resourcesDirectory, '.icon-build');

function assertOwnedGeneratedDirectory(): void {
  if (dirname(generatedPngDirectory) !== resourcesDirectory
    || basename(generatedPngDirectory) !== '.icon-build') {
    throw new Error('Refusing to clean an icon directory outside resources/.icon-build');
  }
}

async function verifyFrame(path: string, expectedSize: number): Promise<void> {
  const file = await stat(path);
  if (!file.isFile() || file.size === 0) throw new Error(`Generated icon frame is empty: ${path}`);
  const metadata = await sharp(path).metadata();
  if (metadata.format !== 'png'
    || metadata.width !== expectedSize
    || metadata.height !== expectedSize) {
    throw new Error(`Expected a ${expectedSize}x${expectedSize} PNG frame at ${path}`);
  }
}

async function buildIcon(): Promise<void> {
  assertOwnedGeneratedDirectory();
  await rm(generatedPngDirectory, { recursive: true, force: true });
  await mkdir(generatedPngDirectory, { recursive: false });
  const source = await readFile(sourceSvg);
  const pngPaths: string[] = [];
  let framesVerified = false;

  try {
    for (const size of EXPECTED_SIZES) {
      const path = join(generatedPngDirectory, `icon-${size}.png`);
      await sharp(source)
        .resize(size, size, { fit: 'fill' })
        .png({ compressionLevel: 9, adaptiveFiltering: true })
        .toFile(path);
      pngPaths.push(path);
    }
    await Promise.all(pngPaths.map((path, index) => verifyFrame(path, EXPECTED_SIZES[index])));
    framesVerified = true;

    const ico = await pngToIco(pngPaths);
    await writeFile(outputIco, ico);
    const output = await stat(outputIco);
    if (!output.isFile() || output.size === 0) throw new Error('Generated icon.ico is empty');
  } finally {
    if (framesVerified) await rm(generatedPngDirectory, { recursive: true, force: true });
  }
}

void buildIcon().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
