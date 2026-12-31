import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import console from 'node:console';
import { createReadStream, globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import asar from '@electron/asar';

const output = path.join('out', `axcor-studio-${process.platform}-${process.arch}`);
const resources = process.platform === 'darwin' ? '*.app/Contents/Resources' : 'resources';
const archives = globSync(`${resources}/app.asar`, { cwd: output });
assert.equal(archives.length, 1, `Expected one app.asar in ${output}`);

const archive = path.join(output, archives[0]);
const license = path.join(path.dirname(archive), 'LICENSE');
assert.equal(readFileSync(license, 'utf8'), readFileSync('LICENSE', 'utf8'));

for (const entry of ['.vite/build/main.js', '.vite/build/preload.js']) {
  assert.ok(asar.extractFile(archive, path.normalize(entry)).length, `Empty entry: ${entry}`);
}

const renderer = '.vite/renderer/main_window';
const html = asar.extractFile(archive, path.join(renderer, 'index.html')).toString('utf8');
const assets = [...html.matchAll(/(?:src|href)="(\.\/assets\/[^"]+)"/g)].map(match => match[1]);
assert.ok(
  assets.some(asset => asset.endsWith('.js')),
  'Renderer JavaScript is missing from index.html',
);
for (const asset of assets) {
  assert.ok(asar.extractFile(archive, path.join(renderer, asset)).length, `Empty asset: ${asset}`);
}
console.log(`Verified main, preload and renderer in ${archive}`);

if (process.platform === 'darwin' && process.arch === 'arm64') {
  const dir = path.dirname(archive);
  const services = path.join(dir, 'services.tar.gz');
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(services)) digest.update(chunk);
  assert.equal(digest.digest('hex'), readFileSync(path.join(dir, 'services.sha256'), 'utf8').trim());
  const home = mkdtempSync(path.join(tmpdir(), 'studio services-'));
  try {
    execFileSync('/usr/bin/tar', ['-xzf', services, '-C', home]);
    const env = { HOME: home, PATH: path.join(home, 'bin') + ':/usr/bin:/bin' };
    const run = (command, ...args) => execFileSync(command, args, { env, cwd: home, encoding: 'utf8' }).trim();
    const deps = JSON.parse(readFileSync('package.json', 'utf8')).runtimeDependencies;
    const breather = deps.axcor['workflow-controller-plugin-breather'];
    const traceback = deps.axcor['workflow-controller-plugin-agent-traceback'];
    assert.equal(
      run('workflow-controller', '--version'),
      'workflow-controller, version ' + deps.axcor['workflow-controller-kernel'],
    );
    run('workflow-controller', 'serve', '--help');
    assert.equal(
      run(
        'python3',
        '-I',
        '-c',
        [
          'import importlib.metadata as m, requests',
          'plugins = m.entry_points(group="workflow_controller.plugins")',
          'for name in ("graph", "breather", "agent_traceback"): plugins[name].load()',
          `assert m.version("workflow-controller-plugin-agent-traceback") == "${traceback}"`,
          `assert m.version("workflow-controller-plugin-breather") == "${breather}"`,
          'print(m.version("workflow-controller-plugin-graph"))',
        ].join('\n'),
      ),
      deps.axcor['workflow-controller-plugin-graph'],
    );
    assert.equal(run('context-insight', '--version'), 'Context-Insight v' + deps['context-insight']);
    assert.ok(readFileSync(path.join(home, 'context-insight/.next/BUILD_ID')).length);
    console.log('Verified bundled Controller, Graph, Breather, Agent Traceback and Context Insight');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
