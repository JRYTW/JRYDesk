// Builds bin/jrydesk-native.exe, and with --test also bin/jrydesk-native-test.exe, which it then runs.
// Needs Visual Studio 2022 or later with the C++ tools and a Windows SDK, here and on GitHub's Windows machines.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = import.meta.dirname;
const { version } = JSON.parse(readFileSync(path.join(dir, '..', 'package.json'), 'utf8'));
const numbers = /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1);
if (!numbers) throw new Error(`unusable version ${version}`);

/** Environment of the x64 compiler, as vcvars64.bat sets it. */
function toolchain() {
  const vswhere = path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!existsSync(vswhere)) throw new Error('Visual Studio is not installed');
  const root = execFileSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath', '-utf8'], { encoding: 'utf8' }).trim();
  if (!root) throw new Error('Visual Studio has no C++ tools');
  const lines = execFileSync('cmd.exe', ['/d', '/s', '/c', `""${path.join(root, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')}" >nul 2>nul && set"`], { encoding: 'utf8', windowsVerbatimArguments: true });
  const env = Object.fromEntries(lines.split(/\r?\n/).map((l) => l.split(/=(.*)/s).slice(0, 2)).filter(([k]) => k));
  console.log(`MSVC ${env.VCToolsVersion}, SDK ${env.WindowsSDKVersion}`);
  return env;
}

const env = toolchain();
function run(tool, args, cwd) {
  const find = (env.Path ?? env.PATH).split(';').map((p) => path.join(p, tool)).find((p) => existsSync(p));
  if (!find) throw new Error(`${tool} not found`);
  const r = spawnSync(find, args, { cwd, env, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${tool} failed (${r.status ?? r.error})`);
}

function build(name, test) {
  const obj = path.join(dir, 'obj', name);
  const bin = path.join(dir, 'bin');
  rmSync(obj, { recursive: true, force: true });
  mkdirSync(obj, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const version_h = path.join(obj, 'version.h');
  writeFileSync(version_h, `#define JRYDESK_VERSION "${version}"\n#define JRYDESK_VERSION_LIST ${numbers.join(',')},0\n${test ? '#define JRYDESK_TEST\n' : ''}`);
  const sources = (test ? ['src', 'test'] : ['src']).flatMap((d) => readdirSync(path.join(dir, d)).filter((f) => f.endsWith('.cpp')).map((f) => path.join(dir, d, f)));
  run('rc.exe', ['/nologo', `/i${obj}`, `/i${path.join(dir, '..', 'assets')}`, `/fo${path.join(obj, 'app.res')}`, path.join(dir, 'src', 'app.rc')], obj);
  run('cl.exe', [
    '/nologo', '/c', '/MP', '/std:c++20', '/permissive-', '/utf-8', '/Zc:__cplusplus', '/EHsc', '/W4', '/WX', '/sdl', '/O2', '/Gw', '/MT', '/guard:cf', '/Brepro',
    '/DUNICODE', '/D_UNICODE', '/DNOMINMAX', '/DWIN32_LEAN_AND_MEAN', '/D_WIN32_WINNT=0x0A00', '/DWINVER=0x0A00', '/DNTDDI_VERSION=0x0A00000C',
    `/FI${version_h}`, `/Fo${obj}\\`, ...sources,
  ], dir);
  run('link.exe', [
    '/NOLOGO', '/WX', `/OUT:${path.join(bin, `${name}.exe`)}`, '/SUBSYSTEM:WINDOWS', '/MACHINE:X64', '/INCREMENTAL:NO', '/OPT:REF', '/OPT:ICF', '/Brepro',
    '/GUARD:CF', '/CETCOMPAT', '/DYNAMICBASE', '/HIGHENTROPYVA', '/NXCOMPAT', '/DEPENDENTLOADFLAG:0x800',
    '/MANIFEST:EMBED', `/MANIFESTINPUT:${path.join(dir, 'src', 'app.manifest')}`, '/MANIFESTUAC:NO',
    ...sources.map((s) => path.join(obj, `${path.parse(s).name}.obj`)), path.join(obj, 'app.res'),
    ...['advapi32', 'bcrypt', 'crypt32', 'd3d11', 'dxgi', 'gdi32', 'magnification', 'ole32', 'oleaut32', 'shell32', 'user32', 'userenv', 'winspool', 'wtsapi32'].map((l) => `${l}.lib`),
  ], obj);
}

build('jrydesk-native', false);
if (process.argv.includes('--test')) {
  build('jrydesk-native-test', true);
  const r = spawnSync(path.join(dir, 'bin', 'jrydesk-native-test.exe'), ['unit', path.join(dir, 'test', 'vectors.json')], { stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0) throw new Error(`unit tests failed (${r.status ?? r.signal})`);
}
