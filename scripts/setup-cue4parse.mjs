#!/usr/bin/env node
/**
 * Fetches pinned upstream CUE4Parse sources into src-tauri/cue4parse-bridge/vendor/CUE4Parse
 * and ensures the InternalsVisibleTo patch for Cue4ParseBridge is applied idempotently.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const vendorDir = path.join(repoRoot, 'src-tauri', 'cue4parse-bridge', 'vendor', 'CUE4Parse');
const csprojPath = path.join(vendorDir, 'CUE4Parse-Conversion', 'CUE4Parse-Conversion.csproj');

const CUE4PARSE_REPO = 'https://github.com/FabianFG/CUE4Parse.git';
const CUE4PARSE_COMMIT = '90b49aa7e6e350efc5cc031fff69d8d06fbf9592';

function runGit(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'inherit' });
}

if (!fs.existsSync(csprojPath)) {
  fs.mkdirSync(path.dirname(vendorDir), { recursive: true });
  console.log(`[setup-cue4parse] Cloning CUE4Parse (${CUE4PARSE_COMMIT.slice(0, 8)})...`);
  runGit(['clone', '--filter=blob:none', CUE4PARSE_REPO, vendorDir], repoRoot);
  runGit(['checkout', CUE4PARSE_COMMIT], vendorDir);
} else {
  console.log('[setup-cue4parse] Vendor CUE4Parse already present.');
}

const content = fs.readFileSync(csprojPath, 'utf8');
const patchLine = '<InternalsVisibleTo Include="Cue4ParseBridge" />';
if (!content.includes(patchLine)) {
  const anchor = '<InternalsVisibleTo Include="CUE4Parse.Tests" />';
  if (!content.includes(anchor)) {
    throw new Error(`Could not locate InternalsVisibleTo anchor inside ${csprojPath}`);
  }
  const updated = content.replace(anchor, `${anchor}\n    ${patchLine}`);
  fs.writeFileSync(csprojPath, updated, 'utf8');
  console.log('[setup-cue4parse] Applied InternalsVisibleTo patch for Cue4ParseBridge.');
} else {
  console.log('[setup-cue4parse] InternalsVisibleTo patch already present.');
}
