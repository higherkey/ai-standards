import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

// An artifact pack is an npm package installed from a project-local tarball, plus its MCP server in .mcp.json.
// The package says what to register: the bin entry whose name ends in "-mcp" (the server is named without that suffix).
// "standards" is the default rules-and-skills sync, needs no artifact and never reaches this file.
export const PACK_NAME = /^[a-z][a-z0-9-]*$/;
const MCP_SUFFIX = '-mcp';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function inspectTarball(artifact, flag) {
  const read = (member) => {
    const result = spawnSync('tar', ['-xOzf', artifact, member], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (result.error?.code === 'ENOENT') throw new Error(`${flag} requires tar on PATH.`);
    if (result.error || result.status !== 0) throw new Error(`Cannot inspect ${member} in the tarball.`);
    return result.stdout;
  };
  const manifest = JSON.parse(read('package/package.json'));
  const bin = isObject(manifest?.bin) ? Object.entries(manifest.bin).find(([name]) => name.endsWith(MCP_SUFFIX)) : null;
  if (typeof manifest?.name !== 'string' || !bin || bin[0] === MCP_SUFFIX) {
    throw new Error(`${flag} needs a tarball whose package.json has a name and a bin entry ending in "${MCP_SUFFIX}".`);
  }
  const entry = path.posix.normalize(bin[1]);
  if (entry.startsWith('../') || path.posix.isAbsolute(entry)) throw new Error('The MCP bin entry must stay inside the package.');
  if (!read(`package/${entry}`).trim()) throw new Error('The tarball has an empty MCP entry point.');
  const minNode = Number(/\d+/.exec(manifest.engines?.node ?? '')?.[0]);
  if (minNode && Number(process.versions.node.split('.')[0]) < minNode) {
    throw new Error(`${flag} requires Node.js ${minNode} or later.`);
  }
  return { packageName: manifest.name, entry, server: bin[0].slice(0, -MCP_SUFFIX.length) };
}

export function installPack(target, name, tarball) {
  const flag = `--pack ${name}`;
  const file = path.join(target, '.mcp.json');
  const packageFile = path.join(target, 'package.json');
  const readConfig = () => {
    const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    if (!isObject(config) || (Object.hasOwn(config, 'mcpServers') && !isObject(config.mcpServers))) {
      throw new Error('.mcp.json must contain an object with an optional mcpServers object.');
    }
    return config;
  };

  if (!fs.existsSync(packageFile)) {
    throw new Error(`${flag} requires an npm project with a package.json.`);
  }
  const artifact = path.resolve(target, tarball);
  const relative = path.relative(target, artifact).split(path.sep).join('/');
  if (!relative.endsWith('.tgz') || path.isAbsolute(relative) || relative.startsWith('../')
    || !fs.existsSync(artifact) || !fs.statSync(artifact).isFile()) {
    throw new Error(`${flag} requires a .tgz file inside the project directory.`);
  }
  const { packageName, entry: packageEntry, server } = inspectTarball(artifact, flag);
  readConfig();
  const args = ['install', '--save-dev', '--save-exact', '--ignore-scripts', '--no-audit', '--no-fund', `file:${relative}`];
  const npmCli = process.env.npm_execpath && path.basename(process.env.npm_execpath) === 'npm-cli.js'
    ? process.env.npm_execpath
    : process.platform === 'win32'
      ? path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
      : null;
  const result = spawnSync(npmCli ? process.execPath : 'npm', npmCli ? [npmCli, ...args] : args, {
    cwd: target,
    stdio: 'inherit'
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('npm could not install the tarball.');
  const project = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
  let entry;
  try {
    const manifest = createRequire(packageFile).resolve(`${packageName}/package.json`);
    entry = path.join(path.dirname(manifest), packageEntry);
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
  }
  if (project.devDependencies?.[packageName] !== `file:${relative}` || !entry || !fs.existsSync(entry)) {
    throw new Error(`The tarball did not install the expected ${packageName} dependency and MCP entry point.`);
  }

  const config = readConfig();
  config.mcpServers ??= {};
  if (Object.hasOwn(config.mcpServers, server)) {
    console.log(`Kept the existing ${server} entry in .mcp.json.`);
    return;
  }
  config.mcpServers[server] = { command: 'node', args: [path.relative(target, entry).split(path.sep).join('/')] };
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
}
