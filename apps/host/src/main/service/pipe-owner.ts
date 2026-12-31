import koffi from 'koffi';

const READ_CONTROL = 0x20000;
const SHARE_ALL = 7;
const OPEN_EXISTING = 3;
/** SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION: whoever made the pipe can see who we are, but not act as us. */
const IDENTIFICATION = 0x110000;
const SE_KERNEL_OBJECT = 6;
const OWNER_SECURITY_INFORMATION = 1;
const WIN_LOCAL_SYSTEM_SID = 22;

/** An open pipe. While it is open, nobody else can make a pipe of this name. */
export interface OpenPipe { ownedBySystem: boolean; close(): void }

let api: ReturnType<typeof load> | null = null;

function load() {
  const kernel32 = koffi.load('kernel32.dll');
  const advapi32 = koffi.load('advapi32.dll');
  return {
    CreateFileW: kernel32.func('__stdcall', 'CreateFileW', 'intptr', ['str16', 'uint32', 'uint32', 'void *', 'uint32', 'uint32', 'intptr']),
    CloseHandle: kernel32.func('__stdcall', 'CloseHandle', 'int', ['intptr']),
    LocalFree: kernel32.func('__stdcall', 'LocalFree', 'intptr', ['intptr']),
    GetSecurityInfo: advapi32.func('__stdcall', 'GetSecurityInfo', 'uint32', ['intptr', 'int', 'uint32', '_Out_ intptr *', 'void *', 'void *', 'void *', '_Out_ intptr *']),
    IsWellKnownSid: advapi32.func('__stdcall', 'IsWellKnownSid', 'int', ['intptr', 'int']),
  };
}

/**
 * Opens the pipe only to ask Windows who owns it. An ordinary program can create a pipe of any free name, but it cannot
 * make SYSTEM its owner. Null when there is no such pipe or every instance is taken.
 */
export function openPipe(name: string): OpenPipe | null {
  api ??= load();
  const { CreateFileW, CloseHandle, LocalFree, GetSecurityInfo, IsWellKnownSid } = api;
  const handle = CreateFileW(name, READ_CONTROL, SHARE_ALL, null, OPEN_EXISTING, IDENTIFICATION, 0) as number | bigint;
  if (Number(handle) === -1) return null;
  const sid: (number | bigint)[] = [0], descriptor: (number | bigint)[] = [0];
  const known = GetSecurityInfo(handle, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION, sid, null, null, null, descriptor) === 0;
  const ownedBySystem = known && IsWellKnownSid(sid[0]!, WIN_LOCAL_SYSTEM_SID) !== 0;
  if (known) LocalFree(descriptor[0]!);
  return { ownedBySystem, close: () => void CloseHandle(handle) };
}
