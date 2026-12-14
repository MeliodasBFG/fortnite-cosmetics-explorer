#!/usr/bin/env node
/**
 * Packs published self-contained Cue4ParseBridge files (Cue4ParseBridge.exe,
 * CUE4Parse-Natives.dll, radadec.exe) into src-tauri/embedded/bridge_bundle.bin.gz
 * using the FCEB0001 binary envelope expected by src-tauri/src/pipeline/cue4parse_bridge.rs.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const pubDir = path.join(repoRoot, 'src-tauri', 'cue4parse-bridge', 'publish-win-x64');
const outDir = path.join(repoRoot, 'src-tauri', 'embedded');
const outGz = path.join(outDir, 'bridge_bundle.bin.gz');

if (!fs.existsSync(pubDir)) {
  throw new Error(`Publish directory not found: ${pubDir}. Run dotnet publish first.`);
}

function walkFiles(dir, baseDir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, baseDir, acc);
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, full).replace(/\\/g, '/');
      acc.push({ rel, full });
    }
  }
  return acc;
}

const files = walkFiles(pubDir, pubDir);
const required = ['Cue4ParseBridge.exe', 'radadec.exe', 'CUE4Parse-Natives.dll'];
for (const req of required) {
  if (!files.some((f) => f.rel.toLowerCase() === req.toLowerCase())) {
    throw new Error(`Missing required file '${req}' inside ${pubDir}`);
  }
}

const chunks = [];
chunks.push(Buffer.from('FCEB0001', 'ascii'));

const countBuf = Buffer.alloc(4);
countBuf.writeUInt32LE(files.length, 0);
chunks.push(countBuf);

let rawTotal = 0;
for (const { rel, full } of files) {
  const nameBuf = Buffer.from(rel, 'utf8');
  const dataBuf = fs.readFileSync(full);
  rawTotal += dataBuf.length;

  const nameLen = Buffer.alloc(4);
  nameLen.writeUInt32LE(nameBuf.length, 0);
  const dataLen = Buffer.alloc(8);
  dataLen.writeBigUInt64LE(BigInt(dataBuf.length), 0);

  chunks.push(nameLen, nameBuf, dataLen, dataBuf);
}

const rawBundle = Buffer.concat(chunks);
const gzBundle = zlib.gzipSync(rawBundle, { level: 6 });

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outGz, gzBundle);

console.log(
  `[pack-bridge] Packed ${files.length} file(s): raw=${rawTotal.toLocaleString('en-US')} bytes -> compressed=${gzBundle.length.toLocaleString('en-US')} bytes (${(gzBundle.length / 1048576).toFixed(2)} MB) -> ${outGz}`
);
