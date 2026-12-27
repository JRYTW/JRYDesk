// The real thing: installs the service, locks the computer, answers UAC, blacks out the screen, prints, uninstalls.
// Only for a disposable machine. Run by .github/workflows/windows-service.yml after `node build.mjs --test`.
// Each step ends as PASS, FAIL or NOT POSSIBLE with the reason; pictures and logs go to the folder in OUT.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { KEY, MOUSE, packInputs } from '../../src/main/input/pack.ts';
import { openPipe } from '../../src/main/service/pipe-owner.ts';
import { PrivacyScreen } from '../../src/main/service/privacy-screen.ts';
import { installService, PRINT_FILE, PRINTER_NAME, printerInstalled, readExit, serviceInstalled, uninstallPrinter } from '../../src/main/service/installer.ts';
import { PIPE_NAME } from '../../src/main/service/protocol.ts';
import { ServiceLink } from '../../src/main/service/service-link.ts';

if (process.env.CI !== 'true') throw new Error('This test changes the whole computer; it only runs in CI.');

const native = path.resolve(import.meta.dirname, '..');
const out = path.resolve(process.env.OUT ?? 'service-test');
const work = 'C:\\Users\\Public\\jrydesk-test';
const exe = path.join(native, 'bin', 'jrydesk-native.exe');
const testExe = path.join(work, 'jrydesk-native-test.exe');
const app = path.join(work, 'app');
const programs = path.join(process.env.ProgramFiles, 'JRYDesk Service');
const data = path.join(process.env.ProgramData, 'JRYDesk');
const POLICY = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
for (const d of [out, work, app, path.join(app, 'resources', '資料 夾')]) mkdirSync(d, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, seconds, fn) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(50)) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error(`not within ${seconds} s: ${what}`);
};
const ps = (command) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`], { encoding: 'utf8' }).trim();
const tryPs = (command) => {
  try {
    return ps(command);
  } catch (e) {
    return `(${String(e.stderr || e.message).trim().split('\n')[0]})`;
  }
};
/** The program with its messages; the exit code decides. */
const run = (file, args, quiet = false) => {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 180_000 });
  const text = `${r.stdout}${r.stderr}`.trim();
  if (text && !quiet) console.log(text.replace(/^/gm, '  | '));
  return { code: r.status, text: r.stdout ?? '' };
};
/** jrydesk-native.exe with no more rights than after UAC. */
const setup = (...args) => run(testExe, ['after-uac', exe, ...args]);
const assert = (ok, message) => {
  if (!ok) throw new Error(message);
};
const same = (got, want, what) => assert(JSON.stringify(got) === JSON.stringify(want), `${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ------------------------------------------------------------- reporting

const results = [];
class NotPossible extends Error {}
const notPossible = (reason) => {
  throw new NotPossible(reason);
};
async function step(name, fn) {
  console.log(`::group::${name}`);
  const start = Date.now();
  let result = 'PASS', detail = '';
  try {
    detail = (await fn()) ?? '';
  } catch (e) {
    result = e instanceof NotPossible ? 'NOT POSSIBLE' : 'FAIL';
    detail = e instanceof NotPossible ? e.message : (e.stack ?? String(e));
  }
  console.log('::endgroup::');
  console.log(`${result}  ${name}  (${((Date.now() - start) / 1000).toFixed(1)} s)${detail ? `\n      ${detail}` : ''}`);
  results.push({ name, result, detail: detail.split('\n')[0] });
  return result === 'PASS';
}

// -------------------------------------------------------------- pictures

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function png(width, height, rgb) {
  const chunk = (type, body) => {
    const b = Buffer.concat([Buffer.from(type), body]);
    let c = 0xffffffff;
    for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8);
    const size = Buffer.alloc(4), crc = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, b, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) rgb.copy(rows, y * (1 + width * 3) + 1, y * width * 3, (y + 1) * width * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
/** Saves an NV12 picture and tells how bright and how varied it is. */
function save(name, { width, height, data: d }) {
  const rgb = Buffer.alloc(width * height * 3);
  const seen = new Set();
  let sum = 0, black = 0;
  for (let y = 0, o = 0; y < height; y++) {
    for (let x = 0; x < width; x++, o += 3) {
      const uv = width * height + (y >> 1) * width + (x & ~1);
      const l = d[y * width + x], c = 1.1644 * (l - 16), u = d[uv] - 128, v = d[uv + 1] - 128;
      seen.add(l);
      sum += l;
      if (l <= 18) black++;
      rgb[o] = Math.max(0, Math.min(255, c + 1.7927 * v));
      rgb[o + 1] = Math.max(0, Math.min(255, c - 0.2132 * u - 0.5329 * v));
      rgb[o + 2] = Math.max(0, Math.min(255, c + 2.1124 * u));
    }
  }
  writeFileSync(path.join(out, `${name}.png`), png(width, height, rgb));
  const info = `${name}.png: ${width} x ${height}, mean luma ${(sum / (width * height)).toFixed(1)}, ${seen.size} levels, ${((black * 100) / (width * height)).toFixed(1)} % black`;
  console.log(info);
  return { levels: seen.size, black: black / (width * height), info };
}

// ----------------------------------------------------------------- input

const key = (scan, down, extended = false) => ({ k: 'key', scan, flags: KEY.SCANCODE | (extended ? KEY.EXTENDED : 0) | (down ? 0 : KEY.UP) });
const press = (...scans) => [...scans.map((s) => key(s, true)), ...scans.reverse().map((s) => key(s, false))];
const text = (s) => [...s].flatMap((c) => [{ k: 'key', scan: c.charCodeAt(0), flags: KEY.UNICODE }, { k: 'key', scan: c.charCodeAt(0), flags: KEY.UNICODE | KEY.UP }]);
const ENTER = 0x1c, ESC = 0x01, ALT = 0x38, Y = 0x15, SPACE = 0x39;

/** A connected host, as JRYDesk is one, with everything it was told. */
function connect() {
  const link = new ServiceLink({ role: 'app', version: '3.0.0' });
  const seen = { modes: [], handoffs: [], stores: [], places: [], pictures: 0, inputFailed: 0, cursor: null, last: new Map() };
  link.on('mode', (m) => (seen.modes.push(m), console.log(`  mode ${m}`)));
  link.on('state', (s) => (seen.places.push([Date.now(), s?.where ?? null]), console.log(`  state ${s ? `${s.where}, session ${s.session}, ${s.active ? 'active' : 'not active'}, agent ${s.agent}` : 'gone'}`)));
  link.on('handoff', (b) => seen.handoffs.push(b));
  link.on('store', (b) => seen.stores.push(b));
  link.on('inputFailed', () => (seen.inputFailed++, console.log('  input failed')));
  link.on('failed', (what) => console.log(`  ${what} failed`));
  link.on('cursor', (x, y) => (seen.cursor = { x, y }));
  link.on('picture', (p, done) => {
    seen.pictures++;
    seen.last.set(p.screen, { at: Date.now(), p });
    done();
  });
  link.start();
  return { link, seen };
}
const inject = (host, events) => assert(host.link.input(packInputs(events)), 'input was not accepted by the link');
const at = (host, where, seconds = 10) => until(`desktop ${where} (now ${host.link.state?.where})`, seconds, () => host.link.state?.where === where && host.link.state.agent);
/** The newest picture of the main screen that arrived after `since`. */
const pictureAfter = async (host, since, seconds = 10) => {
  const main = () => host.link.state?.screens.find((s) => s.primary)?.id;
  const { at: when, p } = await until('a picture', seconds, () => {
    const last = host.seen.last.get(main());
    return last && last.at >= since ? last : null;
  });
  return { ms: when - since, ...p };
};

// ----------------------------------------------------------- the computer

const session = Number(ps('(Get-Process -Id $PID).SessionId'));
const consoleSession = Number(ps("Add-Type -Namespace W -Name K -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint WTSGetActiveConsoleSessionId();'; [W.K]::WTSGetActiveConsoleSessionId()"));
const interactive = session === consoleSession && session !== 0;
const policy = (name) => tryPs(`(Get-ItemProperty '${POLICY}').${name}`);
const sasBefore = policy('SoftwareSASGeneration');
console.log(ps('(Get-CimInstance Win32_OperatingSystem | Format-List Caption, Version, BuildNumber | Out-String).Trim()'));
console.log(`user ${os.userInfo().username}, session ${session}, console session ${consoleSession}, interactive ${interactive}`);
console.log(spawnSync('cmd.exe', ['/c', 'query session'], { encoding: 'utf8' }).stdout);
console.log(`EnableLUA ${policy('EnableLUA')}, ConsentPromptBehaviorAdmin ${policy('ConsentPromptBehaviorAdmin')}, PromptOnSecureDesktop ${policy('PromptOnSecureDesktop')}, DisableCAD ${policy('DisableCAD')}, SoftwareSASGeneration "${sasBefore}"`);
console.log(ps('(Get-CimInstance Win32_VideoController | Format-Table Name, CurrentHorizontalResolution, CurrentVerticalResolution | Out-String).Trim()'));
const needDesktop = () => {
  if (!interactive) notPossible(`this process is in session ${session}, the screen belongs to session ${consoleSession}`);
};

copyFileSync(path.join(native, 'bin', 'jrydesk-native-test.exe'), testExe);
copyFileSync(testExe, path.join(app, 'JRYDesk.exe'));
writeFileSync(path.join(app, 'resources', '資料 夾', 'app.asar'), randomBytes(3_000_000));
const other = { name: 'jrydesk-other', password: `P1!${randomBytes(12).toString('hex')}` };
/** Runs a program as another ordinary user and returns its exit code. */
const asOther = (file, args) => {
  const text = ps(`$c = New-Object Management.Automation.PSCredential('.\\${other.name}', (ConvertTo-SecureString $env:PD_OTHER -AsPlainText -Force));
    $p = Start-Process -FilePath '${file}' -ArgumentList '${args}' -Credential $c -WorkingDirectory '${work}' -PassThru -WindowStyle Hidden; $null = $p.Handle; $p.WaitForExit(); "exit code $($p.ExitCode)"`);
  console.log(text.replace(/^/gm, '  as the other user | '));
  const code = /exit code (-?\d+)$/.exec(text)?.[1];
  assert(code, 'it did not run');
  return Number(code);
};
process.env.PD_OTHER = other.password;
const noOther = tryPs(`$null = New-LocalUser -Name '${other.name}' -Password (ConvertTo-SecureString $env:PD_OTHER -AsPlainText -Force); Add-LocalGroupMember -SID S-1-5-32-545 -Member '${other.name}' -ErrorAction SilentlyContinue`);

const processes = (name) => JSON.parse(tryPs(`ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter "Name='${name}'" | Select-Object ProcessId, SessionId, CommandLine)`) || '[]');
const agentProcess = () => processes('jrydesk-native.exe').find((p) => / "agent" /.test(p.CommandLine ?? ''));
const leftovers = () => [
  ...(tryPs("(Get-Service JRYDeskService).Name").startsWith('(') ? [] : ['service']),
  ...(existsSync(programs) ? [`files: ${readdirSync(programs, { recursive: true }).slice(0, 5).join(', ')}`] : []),
  ...(existsSync(data) ? [`data: ${readdirSync(data).join(', ')}`] : []),
  ...(tryPs("Test-Path 'HKLM:\\SOFTWARE\\JRYDesk'") === 'True' ? ['registry'] : []),
  ...(tryPs("Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\JRYDeskService'") === 'True' ? ['uninstall entry'] : []),
  ...(policy('SoftwareSASGeneration') !== sasBefore ? [`SoftwareSASGeneration ${policy('SoftwareSASGeneration')}`] : []),
  ...(ps("@(Get-NetFirewallRule | Where-Object DisplayName -like 'JRYDesk*').Count") !== '0' ? ['firewall rules'] : []),
  ...(ps("@(Get-Printer | Where-Object Name -like 'JRYDesk*').Count") !== '0' ? ['printer'] : []),
  ...(ps("@(Get-PrinterPort | Where-Object Name -like '*JRYDesk*').Count") !== '0' ? ['printer port'] : []),
  ...(openPipe(PIPE_NAME) ? ['pipe'] : []),
  ...(processes('jrydesk-native.exe').length ? ['processes'] : []),
];

// ---------------------------------------------------------- installation

await step('a source with a link is refused and leaves nothing', async () => {
  const link = path.join(app, 'resources', 'link');
  assert(run(testExe, ['junction', link, 'C:\\Windows\\System32\\config']).code === 0, 'no junction');
  const { code } = setup('install', '--service', '--from', app);
  rmSync(link, { recursive: true });
  const { result, step } = readExit(code);
  same([result, step], ['service', 5], 'exit code');
  same(leftovers(), [], 'left behind');
});

await step('folders that others prepared in ProgramData are not trusted', async () => {
  const bait = path.join(work, 'bait');
  mkdirSync(bait, { recursive: true });
  writeFileSync(path.join(bait, 'keep.txt'), 'keep');
  assert(run(testExe, ['junction', data, bait]).code === 0, 'no junction');
  same(setup('install', '--service', '--from', app).code, 0, 'install');
  same(readdirSync(bait), ['keep.txt'], 'the folder behind the link');
  assert(!ps(`(Get-Item '${data}').Attributes`).includes('ReparsePoint'), 'still a link');
});

await step('service, files, firewall and policy are as they should be', () => {
  const s = JSON.parse(ps("Get-CimInstance Win32_Service -Filter \"Name='JRYDeskService'\" | Select-Object State, StartMode, StartName, PathName | ConvertTo-Json -Compress"));
  console.log(s);
  same([s.State, s.StartMode, s.StartName, s.PathName], ['Running', 'Auto', 'LocalSystem', `"${programs}\\app\\jrydesk-native.exe" "service"`], 'service');
  console.log(spawnSync('sc.exe', ['qfailure', 'JRYDeskService'], { encoding: 'utf8' }).stdout);
  assert(serviceInstalled(), 'serviceInstalled() says no');
  same(statSync(path.join(programs, 'app', 'resources', '資料 夾', 'app.asar')).size, 3_000_000, 'copied file');
  assert(!existsSync(path.join(programs, 'app.new')) && !existsSync(path.join(programs, 'app.old')), 'temporary folders are left');

  const sddl = (p) => tryPs(`(Get-Acl -LiteralPath '${p}').Sddl`);
  const program = sddl(programs), exeSddl = sddl(path.join(programs, 'app', 'jrydesk-native.exe'));
  console.log(program, '\n', exeSddl, '\n', sddl(data), '\n', sddl(path.join(data, 'service')), '\n', sddl(path.join(data, 'prelogin')));
  for (const s of [program, exeSddl]) {
    assert(s.startsWith('O:BA'), `owner in ${s}`);
    for (const ace of s.match(/\(A;[^)]*\)/g)) assert(/;;;(SY|BA)\)$/.test(ace) || /;0x1200a9;/.test(ace), `someone else can write: ${ace}`);
  }
  assert(!/;;;(BU|AU|WD|IU)\)/.test(sddl(data)), 'users can open the data');

  same(policy('SoftwareSASGeneration'), String((Number(sasBefore) || 0) | 1), 'policy');
  const rules = JSON.parse(ps("ConvertTo-Json -Compress @(Get-NetFirewallRule | Where-Object DisplayName -like 'JRYDesk*' | ForEach-Object { @{ profile = [string]$_.Profile; action = [string]$_.Action; direction = [string]$_.Direction; program = ($_ | Get-NetFirewallApplicationFilter).Program } })"));
  console.log(rules);
  same(rules.length, 2, 'number of rules');
  for (const r of rules) same([r.profile, r.action, r.direction, r.program.toLowerCase()], ['Domain, Private', 'Allow', 'Inbound', `${programs}\\app\\jrydesk.exe`.toLowerCase()], 'rule');
});

await step('the pipe is closed to other users, to low integrity and to imitators', () => {
  const p = openPipe(PIPE_NAME);
  assert(p?.ownedBySystem, 'the pipe does not belong to SYSTEM');
  p.close();
  same(run(testExe, ['probe', PIPE_NAME]).code, 0, 'this user');
  same(run(testExe, ['probe-low', PIPE_NAME]).code, 5, 'low integrity');
  const squat = run(testExe, ['squat', PIPE_NAME]).code;
  assert(squat === 231 || squat === 5, `another instance: ${squat}`);
  if (noOther) notPossible(`no second user: ${noOther}`);
  same(asOther(testExe, `probe ${PIPE_NAME}`), 5, 'another user');
  same(asOther('cmd.exe', `/c type "${programs}\\app\\jrydesk-native.exe" >nul`), 0, 'another user reads the program');
  assert(asOther('cmd.exe', `/c echo x > "${programs}\\app\\x.txt"`) !== 0, 'another user can write to the program folder');
  assert(asOther('cmd.exe', `/c dir "${data}\\service"`) !== 0, 'another user can list the data');
});

// ------------------------------------------------------- pictures, input

let host = connect();
await host.link.ready();
host.link.store('settings of the test');
host.link.watch(true);

await step('the user desktop is captured', async () => {
  needDesktop();
  await until('the lead', 10, () => host.link.mode === 'active');
  await at(host, 'user');
  console.log(host.link.state.screens);
  const p = await pictureAfter(host, 0);
  const { levels, info } = save('1-user-desktop', p);
  const main = host.link.state.screens.find((s) => s.primary);
  same([p.width, p.height], [main.width & ~1, main.height & ~1], 'size');
  assert(levels > 3, 'the picture is empty');
  const before = host.seen.pictures;
  await sleep(2000);
  console.log(`${host.seen.pictures - before} pictures in 2 s without activity`);
  return info;
});

await step('input reaches the user desktop', async () => {
  needDesktop();
  for (const [x, y] of [[20000, 20000], [40000, 30000]]) {
    inject(host, [{ k: 'mouse', dx: x, dy: y, flags: MOUSE.MOVE | MOUSE.ABSOLUTE | MOUSE.VIRTUALDESK }]);
    const main = host.link.state.screens.find((s) => s.primary);
    const want = { x: Math.floor((x * main.width) / 65536), y: Math.floor((y * main.height) / 65536) };
    if (host.link.state.screens.length === 1) await until(`pointer at ${JSON.stringify(want)}, is at ${JSON.stringify(host.seen.cursor)}`, 3, () => Math.abs(host.seen.cursor?.x - want.x) <= 1 && Math.abs(host.seen.cursor?.y - want.y) <= 1);
  }
  same(host.seen.inputFailed, 0, 'failures');
});

await step('Ctrl+Alt+Del opens its screen, Esc closes it', async () => {
  needDesktop();
  const start = Date.now();
  assert(host.link.sas(), 'refused');
  await at(host, 'secure');
  const p = await pictureAfter(host, Date.now());
  await sleep(1000);
  const { info } = save('2-ctrl-alt-del', (await pictureAfter(host, 0)));
  inject(host, press(ESC));
  await at(host, 'user');
  return `first picture ${p.ms} ms after the switch, ${Date.now() - start} ms in all; ${info}`;
});

await step('a UAC prompt is seen and answered', async () => {
  needDesktop();
  if (policy('EnableLUA') !== '1') notPossible('UAC is off on this machine (EnableLUA); turning it on needs a restart');
  // The account of the runner is the built-in administrator, which Windows never asks. Another administrator is asked.
  const marker = path.join(work, 'elevated.txt'), asker = 'jrydesk-admin';
  const before = [policy('ConsentPromptBehaviorAdmin'), policy('PromptOnSecureDesktop')];
  const set = (a, b) => ps(`Set-ItemProperty '${POLICY}' ConsentPromptBehaviorAdmin ${a}; Set-ItemProperty '${POLICY}' PromptOnSecureDesktop ${b}`);
  set(2, 1);
  try {
    writeFileSync(path.join(work, 'ask.ps1'), `(whoami /groups | Select-String 'Mandatory Label').Line | Out-File '${work}\\ask.txt'\ntry { Start-Process cmd.exe -Verb RunAs -ArgumentList '/c echo yes> ${marker}' } catch { $_ | Out-File -Append '${work}\\ask.txt' }`);
    ps(`$null = New-LocalUser -Name '${asker}' -Password (ConvertTo-SecureString $env:PD_OTHER -AsPlainText -Force); Add-LocalGroupMember -SID S-1-5-32-544 -Member '${asker}'`);
    // Not waited for, because it only ends when the question is answered.
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$s = ConvertTo-SecureString $env:PD_OTHER -AsPlainText -Force; Start-Process powershell.exe -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File ${work}\\ask.ps1' -Credential (New-Object Management.Automation.PSCredential('.\\${asker}', $s)) -WorkingDirectory '${work}' -WindowStyle Hidden`], { stdio: 'ignore' });
    await until('the prompt or an answer without one', 25, () => host.link.state?.where === 'secure' || existsSync(marker));
    const said = existsSync(path.join(work, 'ask.txt')) ? readFileSync(path.join(work, 'ask.txt'), 'utf16le').trim() : 'nothing';
    if (host.link.state?.where !== 'secure') notPossible(`Windows did not ask; the asking program says: ${said}`);
    const p = await pictureAfter(host, Date.now());
    await sleep(1500);
    const { info } = save('3-uac', await pictureAfter(host, 0));
    inject(host, press(ALT, Y));
    await until('the program with administrator rights', 10, () => existsSync(marker));
    await at(host, 'user');
    return `first picture ${p.ms} ms after the switch; ${info}`;
  } finally {
    if (host.link.state?.where === 'secure') host.link.input(packInputs(press(ESC)));
    tryPs(`Remove-LocalUser '${asker}'`);
    set(before[0].startsWith('(') || !before[0] ? 5 : before[0], before[1].startsWith('(') || !before[1] ? 1 : before[1]);
  }
});

await step('agent and service come back after they were killed', async () => {
  needDesktop();
  const agent = agentProcess();
  assert(agent, 'no agent process');
  same(agent.SessionId, consoleSession, 'session of the agent');
  let start = Date.now();
  ps(`Stop-Process -Id ${agent.ProcessId} -Force`);
  await until('another agent', 10, () => host.link.state?.agent && host.seen.places.at(-1)[0] > start);
  await pictureAfter(host, Date.now());
  const agentMs = Date.now() - start;
  assert(agentProcess()?.ProcessId !== agent.ProcessId, 'still the same agent');

  start = Date.now();
  ps("Stop-Process -Id (Get-CimInstance Win32_Service -Filter \"Name='JRYDeskService'\").ProcessId -Force");
  await until('the loss', 5, () => host.link.state === null);
  await until('the service', 20, () => host.link.mode === 'active' && host.link.state?.agent);
  await pictureAfter(host, Date.now());
  assert(processes('jrydesk-native.exe').length === 2, 'the old agent survived');
  return `picture again ${agentMs} ms after the agent and ${Date.now() - start} ms after the service was killed`;
});

// ------------------------------------------------- lock and sign-in host

const readStub = () => {
  // The folder is closed to administrators; /B reads it with the backup privilege.
  const to = path.join(out, 'prelogin');
  spawnSync('robocopy.exe', [path.join(data, 'prelogin'), to, '/B', '/COPY:D', '/R:0', '/NJH', '/NJS', '/NFL', '/NDL']);
  return existsSync(path.join(to, 'stub.log')) ? readFileSync(path.join(to, 'stub.log'), 'utf8') : '';
};
let locked = false;

await step('the lock screen is captured within a second', async () => {
  needDesktop();
  const start = Date.now();
  execFileSync('rundll32.exe', ['user32.dll,LockWorkStation']);
  await at(host, 'lock', 15);
  locked = true;
  const seen = host.seen.places.findLast(([, w]) => w === 'lock')[0];
  const p = await pictureAfter(host, seen);
  await sleep(2000);
  const { levels, info } = save('4-lock', await pictureAfter(host, 0));
  assert(levels > 3, 'the picture is empty');
  assert(p.ms < 1000, `${p.ms} ms after the switch`);
  return `noticed after ${seen - start} ms, picture ${p.ms} ms later; ${info}`;
});

await step('the sign-in host runs as LocalService and hands over', async () => {
  if (interactive && !locked) notPossible('the computer could not be locked');
  host.link.stop();
  const log = await until('its picture', 40, async () => {
    await sleep(1000);
    const l = readStub();
    return /picture/.test(l) && l;
  });
  console.log(log);
  assert(!/PROBLEM/.test(log), log.match(/PROBLEM.*/)?.[0]);
  assert(/started as S-1-5-19/.test(log) && /owner of the pipe S-1-5-18/.test(log), 'wrong accounts');
  assert(/"blob":"settings of the test"/.test(log), 'it did not get the settings');
  for (const f of readdirSync(path.join(out, 'prelogin')).filter((n) => n.endsWith('.frame'))) {
    const b = readFileSync(path.join(out, 'prelogin', f));
    save(`5-sign-in-host-${f.replace('.frame', '')}`, { width: b.readUInt32LE(8), height: b.readUInt32LE(12), data: b.subarray(16) });
    rmSync(path.join(out, 'prelogin', f));
  }
  if (!interactive) notPossible(`handing over needs a JRYDesk in the session at the screen (${consoleSession}); the sign-in host itself passed`);
  const start = Date.now();
  host = connect();
  host.link.watch(true);
  await until('the lead', 15, () => host.link.mode === 'active');
  same([host.seen.handoffs, host.seen.stores], [['sessions of the stub'], ['store changed at sign-in']], 'handoff and settings');
  same(processes('JRYDesk.exe').length, 0, 'sign-in hosts left');
  return `handed over in ${Date.now() - start} ms`;
});

await step('the computer is unlocked through the service', async () => {
  if (!locked) notPossible('the computer is not locked');
  const password = `P1!${randomBytes(12).toString('hex')}`;
  process.env.PD_PASSWORD = password;
  const refused = tryPs('Set-LocalUser -Name $env:USERNAME -Password (ConvertTo-SecureString $env:PD_PASSWORD -AsPlainText -Force)');
  if (refused) notPossible(`the password of this account cannot be set: ${refused}`);
  // Windows Server wants Ctrl+Alt+Del first; elsewhere any key lifts the picture off the password field.
  for (const [i, open] of [() => host.link.sas(), () => inject(host, press(SPACE)), () => host.link.sas()].entries()) {
    open();
    await sleep(2500);
    save(`6-password-${i}-empty`, await pictureAfter(host, 0));
    inject(host, text(password));
    await sleep(500);
    save(`6-password-${i}-typed`, await pictureAfter(host, 0));
    inject(host, press(ENTER));
    const open_ = await at(host, 'user', 12).catch(() => false);
    if (open_) {
      locked = false;
      return `typed at attempt ${i + 1}`;
    }
    save(`6-password-${i}-after`, await pictureAfter(host, 0));
    inject(host, press(ESC));
    await sleep(1000);
  }
  throw new Error('still locked');
});

// --------------------------------------------------------------- privacy

const shot = (name) => {
  ps(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; $g = [Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size); $i.Save('${path.join(out, name)}.png')`);
  return ps(`Add-Type -AssemblyName System.Drawing; $i = New-Object Drawing.Bitmap '${path.join(out, name)}.png'; $s = 0; for ($x = 5; $x -lt $i.Width; $x += [int]($i.Width / 40)) { for ($y = 5; $y -lt $i.Height; $y += [int]($i.Height / 30)) { $p = $i.GetPixel($x, $y); $s += $p.R + $p.G + $p.B } }; $s`);
};
const covers = () => {
  const { text: t } = run(testExe, ['covers']);
  const lines = t.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { covers: lines.filter((l) => !('monitor' in l)), monitors: lines.filter((l) => 'monitor' in l) };
};
const onUserDesktop = () => {
  needDesktop();
  if (locked) notPossible('the computer is still locked');
};

await step('the privacy screen covers everything and no capture sees it', async () => {
  onUserDesktop();
  const before = Number(shot('7-before-privacy'));
  const screen = new PrivacyScreen(exe);
  await screen.show(['小明的 iPhone', '辦公室電腦']);
  try {
    await sleep(500);
    const { covers: c, monitors } = covers();
    same(c.length, monitors.length, 'number of windows');
    for (const w of c) assert(w.visible && w.topmost && w.clickThrough && w.excluded, `not right: ${JSON.stringify(w)}`);
    const box = ({ x, y, width, height }) => [x, y, width, height].join();
    same(c.map(box).sort(), monitors.map(box).sort(), 'places');
    const during = Number(shot('8-during-privacy'));
    console.log(`brightness of the capture: ${before} before, ${during} during`);
    assert(during > before * 0.5, 'the capture is black as well');
    // What the service sends, which is another way of capturing.
    await sleep(500);
    const { levels } = save('9-during-privacy-service', await pictureAfter(host, 0));
    assert(levels > 3, 'the picture of the service is black');
  } finally {
    screen.hide();
  }
  await until('the screens', 2, () => covers().covers.length === 0);
  return 'whether light really reaches nobody cannot be photographed; the windows are visible, topmost and as large as the monitors';
});

await step('local input is blocked, remote input is not, Esc ends it', async () => {
  onUserDesktop();
  // The test build counts marked events as local, because every event a program makes is an injected one.
  const screen = new PrivacyScreen(testExe);
  let exits = 0;
  screen.on('exit', () => exits++);
  const type = (...args) => run(testExe, ['type', ...args.map(String)]).code;
  same([type('local', 0x41, 50), type('local', 'move')], [1, 1], 'without the privacy screen');
  await screen.show(['測試']);
  try {
    same([type('local', 0x41, 50), type('local', 'move')], [0, 0], 'local input');
    same([type('remote', 0x41, 50), type('remote', 'move')], [1, 1], 'remote input');
    type('local', 27, 1500);
    type('remote', 27, 3500);
    same(exits, 0, 'exits after a short or a remote Esc');
    type('local', 27, 3500);
    await until('exit', 1, () => exits === 1);
  } finally {
    screen.hide();
  }
  return 'a real keyboard and touch screens cannot be tested here';
});

await step('the privacy screen ends with its parent', async () => {
  onUserDesktop();
  const code = `import { PrivacyScreen } from ${JSON.stringify(new URL('../../src/main/service/privacy-screen.ts', import.meta.url).href)};
    const s = new PrivacyScreen(${JSON.stringify(exe)}); await s.show(['x']); console.log('on'); setInterval(() => {}, 1000);`;
  const parent = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => parent.stdout.once('data', r));
  assert(covers().covers.length > 0, 'it did not start');
  const start = Date.now();
  parent.kill('SIGKILL');
  await until('the end', 3, () => covers().covers.length === 0);
  return `gone at the latest ${Date.now() - start} ms after the parent was killed`;
});

// ---------------------------------------------- privacy with the service

/** What shows on the screen, the uppermost first. */
const stack = () => run(testExe, ['stack']).text.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const isCover = (w) => w.class === 'JRYDeskPrivacy';
const describe = (w) => `${w.class} "${w.title}" of ${w.exe}, band ${w.band}, level ${w.level.toString(16)}`;
const isShell = (w) => /^(StartMenuExperienceHost|SearchHost|SearchApp|ShellExperienceHost|ShellHost)\.exe$/i.test(w?.exe ?? '');
/** The window that a click at this place reaches, through the covers. */
const under = (x, y) => JSON.parse(run(testExe, ['under', x, y].map(String), true).text || 'null');
const WIN = [0x5b, true], tapKey = ([scan, extended]) => [key(scan, true, extended), key(scan, false, extended)];
const quickSettings = [key(0x5b, true, true), ...press(0x1e), key(0x5b, false, true)];
/** Opens Start or quick settings through the service and returns its window. */
const openShell = async (keys, [x, y]) => {
  inject(host, keys);
  const w = await until('the flyout', 8, () => [under(x, y)].find(isShell)).catch(() => null);
  await sleep(700);
  return w;
};
const middle = () => {
  const s = host.link.state.screens.find((m) => m.primary);
  return [s.x + s.width / 2, s.y + s.height / 2];
};
const corner = () => {
  const s = host.link.state.screens.find((m) => m.primary);
  return [s.x + s.width - 100, s.y + s.height - 150];
};
/** Fails unless the covers are higher than every other window, of which one passes `want`. */
const checkCovered = (want, what) => {
  const all = stack();
  const last = all.findLastIndex(isCover), index = all.findIndex(want);
  assert(last >= 0, 'no covers');
  assert(index >= 0, `${what} does not show`);
  const above = all.slice(0, last).filter((w) => !isCover(w));
  same(above.map(describe), [], 'windows above the covers');
  return `${describe(all[last])} above ${describe(all[index])}`;
};
/** A topmost window of a program with administrator rights, as this one has them. */
async function target() {
  const p = spawn(testExe, ['target'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const got = [];
  p.stdout.setEncoding('utf8').on('data', (s) => got.push(...s.trim().split(/\r?\n/)));
  await until('the window', 5, () => got.includes('ready'));
  return { got, pid: p.pid, count: (what) => got.filter((g) => g.startsWith(what)).length, end: () => p.kill() };
}
/** Clicks through the service. */
const click = (x, y) => {
  const { screens } = host.link.state;
  const left = Math.min(...screens.map((s) => s.x)), top = Math.min(...screens.map((s) => s.y));
  const width = Math.max(...screens.map((s) => s.x + s.width)) - left, height = Math.max(...screens.map((s) => s.y + s.height)) - top;
  const move = { dx: Math.ceil(((x - left) * 65536) / width), dy: Math.ceil(((y - top) * 65536) / height), flags: MOUSE.MOVE | MOUSE.ABSOLUTE | MOUSE.VIRTUALDESK };
  inject(host, [{ k: 'mouse', ...move }, { k: 'mouse', flags: MOUSE.LEFTDOWN }, { k: 'mouse', flags: MOUSE.LEFTUP }]);
};
const lead = async () => {
  onUserDesktop();
  await until('the lead', 20, () => host.link.mode === 'active' && host.link.state?.where === 'user' && host.link.state.agent);
};
const servicePrivacy = async (names = ['小明的 iPhone'], program = exe) => {
  await lead();
  const screen = new PrivacyScreen(program, host.link);
  const events = [];
  for (const e of ['exit', 'gone']) screen.on(e, () => events.push(e));
  await screen.show(names);
  if (!screen.strength.above || !screen.strength.touch) {
    const { strength } = screen;
    screen.hide();
    throw new Error(`the weaker one was used: ${JSON.stringify(strength)}`);
  }
  return { screen, events };
};
const noCovers = (seconds = 3) => until('the screens', seconds, () => covers().covers.length === 0);

await step('with the service the covers lie above Start', async () => {
  const { screen } = await servicePrivacy();
  try {
    const { covers: c, monitors } = covers();
    same(c.length, monitors.length, 'number of windows');
    for (const w of c) assert(w.visible && w.topmost && w.clickThrough && w.excluded, `not right: ${JSON.stringify(w)}`);
    const start = await openShell(tapKey(WIN), middle());
    save('10-start-behind-covers', await pictureAfter(host, 0));
    if (!start) notPossible('Start does not open here');
    const cover = stack().find(isCover);
    same(cover.band, 2, 'layer of the covers; 2 is that of UIAccess, the uppermost');
    assert(start.band !== 2, 'Start is in the same layer');
    return `${describe(cover)}; ${describe(start)}. The photograph below proves the order`;
  } finally {
    inject(host, press(ESC));
    screen.hide();
    await noCovers();
  }
});

await step('and above a topmost window with administrator rights, which remote input still reaches', async () => {
  onUserDesktop();
  const t = await target();
  const { screen } = await servicePrivacy();
  try {
    const order = checkCovered((w) => w.pid === t.pid, 'the window');
    click(400, 350);
    await until('the click', 3, () => t.count('click') > 0);
    inject(host, press(0x30));
    await until('the key', 3, () => t.count('key 66') > 0);
    save('11-elevated-behind-covers', await pictureAfter(host, 0));
    return order;
  } finally {
    screen.hide();
    t.end();
    await noCovers();
  }
});

await step('touch is blocked', async () => {
  onUserDesktop();
  const t = await target();
  let screen = null;
  try {
    const r = run(testExe, ['tap', '400', '350']);
    // What the window says is only read between the steps of this program.
    await sleep(500);
    if (r.code !== 0 || t.count('touch') + t.count('click') === 0) notPossible(`touch cannot be imitated on this machine: ${r.text.trim() || 'the tap did not arrive'}`);
    ({ screen } = await servicePrivacy());
    t.got.length = 0;
    same(run(testExe, ['tap', '400', '350']).code, 0, 'tap');
    await sleep(500);
    same(t.got, [], 'what arrived');
    screen.hide();
    await noCovers();
    same(run(testExe, ['tap', '400', '350']).code, 0, 'tap');
    await until('a tap afterwards', 3, () => t.got.length > 0);
    return 'with imitated touch; a pen is redirected by the same call and was not tried';
  } finally {
    screen?.hide();
    t.end();
  }
});

await step('the black screen goes when the host, the agent or the service goes', async () => {
  const times = [];
  const ways = {
    host: () => host.link.stop(),
    agent: () => ps(`Stop-Process -Id ${agentProcess().ProcessId} -Force`),
    service: () => ps("Stop-Process -Id (Get-CimInstance Win32_Service -Filter \"Name='JRYDeskService'\").ProcessId -Force"),
  };
  for (const [name, end] of Object.entries(ways)) {
    const { events } = await servicePrivacy();
    assert(covers().covers.length > 0, 'it did not start');
    end();
    const start = Date.now();
    await noCovers();
    times.push(`${name} ${Date.now() - start} ms`);
    if (name === 'host') {
      host = connect();
      host.link.watch(true);
    } else {
      await until(`news of the end by ${name}`, 3, () => events.includes('gone'));
    }
  }
  await until('the lead', 20, () => host.link.mode === 'active' && host.link.state?.agent);
  return `gone at the latest after: ${times.join(', ')}`;
});

await step('the service with the test build', async () => {
  // It counts marked events as local and can leave the covers in pictures. Everything else is the same.
  same(run(testExe, ['install', '--service', '--from', app]).code, 0, 'install');
  await until('the loss', 10, () => host.link.state === null).catch(() => undefined);
});

await step('a photograph shows only the covers above Start, quick settings and a window with administrator rights', async () => {
  await lead();
  const t = await target();
  let screen = null;
  const notes = [];
  try {
    for (const [name, keys, place] of [['start', tapKey(WIN), middle()], ['quick-settings', quickSettings, corner()], ['elevated', null, [400, 350]]]) {
      // Once uncovered, so that the picture with the covers has something to be compared with.
      for (const covered of [false, true]) {
        if (covered) ({ screen } = await servicePrivacy(['photograph'], testExe));
        let window = under(...place);
        if (keys) window = await openShell(keys, place);
        else click(...place);
        await sleep(500);
        const { black, info } = save(`12-${name}-${covered ? 'covered' : 'open'}`, await pictureAfter(host, Date.now(), 2).catch(() => pictureAfter(host, 0)));
        if (keys && window) inject(host, press(ESC));
        if (!window) notes.push(`${name} did not open (${covered ? 'covered' : 'uncovered'})`);
        else notes.push(`${name} (${describe(window)}) ${covered ? 'covered' : 'uncovered'}: ${info}`);
        if (covered) assert(black > 0.95, `${name} shows: ${info}`);
        else assert(black < 0.9, `nothing to cover: ${info}`);
        screen?.hide();
        screen = null;
        await noCovers();
        await sleep(500);
      }
    }
    if (notes.some((n) => n.includes('did not open'))) notPossible(`only partly: ${notes.join('; ')}`);
    return notes.join('\n      ');
  } finally {
    screen?.hide();
    t.end();
  }
});

await step('local input is blocked while a program with administrator rights has the focus', async () => {
  onUserDesktop();
  const t = await target();
  const { screen, events } = await servicePrivacy(['x'], testExe);
  try {
    click(400, 350);
    await until('the click', 3, () => t.count('click') > 0);
    const all = stack(), front = all.find((w) => w.foreground), cover = all.find(isCover);
    same(front?.pid, t.pid, 'program with the focus');
    const levels = `cover level ${cover.level.toString(16)}, focused program level ${front.level.toString(16)}`;
    console.log(levels);
    const type = (...args) => run(testExe, ['type', ...args.map(String)]).code;
    t.got.length = 0;
    same([type('local', 0x41, 50), type('local', 'move')], [0, 0], 'local input');
    await sleep(500);
    same(t.count('key'), 0, 'local keys that arrived');
    same([type('remote', 0x41, 50), type('remote', 'move')], [1, 1], 'remote input');
    await until('the remote key', 3, () => t.count('key 65') > 0);
    // This host does nothing about it, and still the screens come back.
    type('local', 27, 3500);
    await until('exit', 1, () => events.includes('exit'));
    await until('the end', 3, () => events.includes('gone'));
    await noCovers();
    assert(front.level > cover.level, `this does not show that hooks reach higher levels: ${levels}`);
    return levels;
  } finally {
    screen.hide();
    t.end();
  }
});

// --------------------------------------------------------------- printer

await step('a printed page becomes a PDF', async () => {
  same(setup('install', '--printer').code, 0, 'install');
  assert(printerInstalled(), 'printerInstalled() says no');
  console.log(ps(`(Get-Printer -Name '${PRINTER_NAME}' | Format-List Name, DriverName, PortName, PrinterStatus | Out-String).Trim()`), '\n', ps(`(Get-Acl '${path.dirname(PRINT_FILE)}').Sddl`));
  for (const n of [1, 2]) {
    const start = Date.now();
    ps(`'JRYDesk ${n}', '遠端列印' | Out-Printer -Name '${PRINTER_NAME}'`);
    const to = path.join(out, `printed-${n}.pdf`), part = path.join(path.dirname(PRINT_FILE), `${n}.pdf`);
    await until('the file', 60, () => {
      try {
        renameSync(PRINT_FILE, part);
        return true;
      } catch {
        return false;
      }
    });
    copyFileSync(part, to);
    const b = readFileSync(to);
    console.log(`page ${n}: ${b.length} bytes after ${Date.now() - start} ms, starts ${b.subarray(0, 8).toString('latin1')}, ends ${JSON.stringify(b.subarray(-8).toString('latin1'))}`);
    assert(b.subarray(0, 5).toString() === '%PDF-' && b.subarray(-32).toString('latin1').includes('%%EOF'), 'not a whole PDF');
    rmSync(part);
  }
  if (!noOther) assert(asOther('cmd.exe', `/c dir "${path.dirname(PRINT_FILE)}"`) !== 0, 'another user can see printed files');
});

await step('nobody turns the folder of printed files into a link', async () => {
  if (noOther) notPossible(`no second user: ${noOther}`);
  same(run(exe, ['install', '--printer', '--sid', ps(`(Get-LocalUser '${other.name}').SID.Value`)]).code, 0, 'install');
  same(asOther(testExe, `trap "${path.dirname(PRINT_FILE)}" "${work}"`), 0, 'traps');
  same(run(exe, ['install', '--printer']).code, 0, 'install again');
});

// ------------------------------------------------- update and uninstall

await step('installing again updates the running service', async () => {
  const start = Date.now();
  same(setup('install', '--service', '--from', app).code, 0, 'install');
  same((await installService(exe, app)).result, 'ok', 'install again');
  await until('the service', 20, () => host.link.state?.agent);
  same(policy('SoftwareSASGeneration'), String((Number(sasBefore) || 0) | 1), 'policy');
  return `${Date.now() - start} ms`;
});

await step('the settings are encrypted on the disk', async () => {
  const file = path.join(data, 'service', 'state.bin');
  host.link.store('a very secret setting');
  await until('the file', 5, () => existsSync(file));
  await sleep(500);
  const b = readFileSync(file);
  assert(b.length > 50 && !b.includes('secret') && !b.includes(Buffer.from('secret', 'utf16le')), 'readable');
  const log = readFileSync(path.join(data, 'service', 'service.log'), 'utf8');
  assert(!/secret|settings of the test|sessions of the stub/.test(log), 'the log contains a secret');
});

const collect = () => {
  for (const f of ['service.log', 'service.log.old']) if (existsSync(path.join(data, 'service', f))) appendFileSync(path.join(out, 'service.log'), readFileSync(path.join(data, 'service', f)));
};

await step('the printer alone can be removed', async () => {
  same((await uninstallPrinter(exe)).result, 'ok', 'uninstall');
  assert(serviceInstalled() && host.link.state !== null, 'the service is gone too');
  same(ps("@(Get-Printer | Where-Object Name -like 'JRYDesk*').Count"), '0', 'printers');
});

await step('uninstalling leaves nothing behind', async () => {
  collect();
  same(setup('uninstall', '--service').code, 0, 'uninstall');
  same(leftovers(), [], 'left behind');
  const start = Date.now();
  same(run(exe, ['uninstall']).code, 0, 'second uninstall');
  return `a second one takes ${Date.now() - start} ms`;
});

await step('the entry in Installed apps removes it as well', async () => {
  same(setup('install', '--service', '--printer', '--from', app).code, 0, 'install');
  const command = ps("(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\JRYDeskService').UninstallString");
  console.log(command);
  collect();
  same(run(testExe, ['after-uac', path.join(programs, 'app', 'jrydesk-native.exe'), 'uninstall']).code, 0, 'uninstall');
  same(leftovers(), [], 'left behind');
});

host.link.stop();
if (!noOther) tryPs(`Remove-LocalUser '${other.name}'`);

const failed = results.filter((r) => r.result === 'FAIL');
if (failed.length) collect();
if (existsSync(path.join(out, 'service.log'))) console.log(`::group::service.log\n${readFileSync(path.join(out, 'service.log'), 'utf8')}\n::endgroup::`);
const table = results.map((r) => `| ${r.result} | ${r.name} | ${r.detail.replaceAll('|', '\\|')} |`).join('\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| Result | Step | Detail |\n|---|---|---|\n${table}\n`);
console.log(`\n${results.map((r) => `${r.result.padEnd(12)} ${r.name}`).join('\n')}\nRESULT ${failed.length ? `${failed.length} failed` : 'ok'}`);
process.exit(failed.length ? 1 : 0);
