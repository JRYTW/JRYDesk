#include "security.h"

#include <aclapi.h>
#include <dpapi.h>
#include <sddl.h>

#include "roles.h"

namespace {
constexpr char kEntropy[] = "JRYDesk service store 1";

DATA_BLOB blob(const void* data, size_t size) {
  return {static_cast<DWORD>(size), const_cast<BYTE*>(static_cast<const BYTE*>(data))};
}

void wipe(DATA_BLOB& b) {
  if (b.pbData) SecureZeroMemory(b.pbData, b.cbData);
  LocalFree(b.pbData);
}
}  // namespace

Security::Security(const std::wstring& sddl) {
  PSECURITY_DESCRIPTOR sd = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1, &sd, nullptr)) fail(L"security descriptor");
  descriptor_.reset(sd);
  attributes_ = {sizeof attributes_, sd, FALSE};
}

std::wstring sidText(PSID sid) {
  LPWSTR s = nullptr;
  if (!sid || !ConvertSidToStringSidW(sid, &s)) return {};
  const LocalPtr keep(s);
  return s;
}

std::wstring tokenUser(HANDLE token) {
  alignas(TOKEN_USER) BYTE buffer[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
  DWORD size;
  if (!GetTokenInformation(token, TokenUser, buffer, sizeof buffer, &size)) return {};
  return sidText(reinterpret_cast<const TOKEN_USER*>(buffer)->User.Sid);
}

std::wstring currentUser() {
  HANDLE token = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return {};
  return tokenUser(own(token).get());
}

std::wstring enabledUser() {
  wchar_t value[256];
  DWORD size = sizeof value;
  const LSTATUS e = RegGetValueW(HKEY_LOCAL_MACHINE, kRegistryKey, L"UserSid", RRF_RT_REG_SZ, nullptr, value, &size);
  return e == ERROR_SUCCESS && isUserSid(value) ? value : L"";
}

bool isElevated() {
  HANDLE raw = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw)) return false;
  const Handle token = own(raw);
  TOKEN_ELEVATION e{};
  DWORD size;
  return GetTokenInformation(token.get(), TokenElevation, &e, sizeof e, &size) && e.TokenIsElevated;
}

void createAsAdministrators() {
  HANDLE raw = nullptr;
  BYTE sid[SECURITY_MAX_SID_SIZE];
  DWORD size = sizeof sid;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_ADJUST_DEFAULT, &raw)) fail(L"own token");
  const Handle token = own(raw);
  TOKEN_OWNER owner{sid};
  if (!CreateWellKnownSid(WinBuiltinAdministratorsSid, nullptr, sid, &size) || !SetTokenInformation(token.get(), TokenOwner, &owner, sizeof owner)) fail(L"default owner");
}

bool isUserSid(const std::wstring& sid) {
  if (!sid.starts_with(L"S-1-5-21-") && !sid.starts_with(L"S-1-12-1-")) return false;
  PSID p = nullptr;
  if (!ConvertStringSidToSidW(sid.c_str(), &p)) return false;
  const LocalPtr keep(p);
  return sidText(p) == sid;
}

bool setPrivilege(const wchar_t* name, bool on) {
  HANDLE raw = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &raw)) return false;
  const Handle token = own(raw);
  TOKEN_PRIVILEGES p{1, {{{}, on ? SE_PRIVILEGE_ENABLED : 0u}}};
  if (!LookupPrivilegeValueW(nullptr, name, &p.Privileges[0].Luid)) return false;
  return AdjustTokenPrivileges(token.get(), FALSE, &p, 0, nullptr, nullptr) && GetLastError() == ERROR_SUCCESS;
}

BackupRights::BackupRights() {
  for (const wchar_t* name : {SE_BACKUP_NAME, SE_RESTORE_NAME}) {
    if (!enablePrivilege(name)) logLine(L"no %s: error %lu", name, GetLastError());
  }
}

BackupRights::~BackupRights() {
  for (const wchar_t* name : {SE_BACKUP_NAME, SE_RESTORE_NAME}) setPrivilege(name, false);
}

std::wstring ownerOf(HANDLE object, bool file) {
  PSID sid = nullptr;
  PSECURITY_DESCRIPTOR sd = nullptr;
  if (GetSecurityInfo(object, file ? SE_FILE_OBJECT : SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION, &sid, nullptr, nullptr, nullptr, &sd)) return {};
  const LocalPtr keep(sd);
  return sidText(sid);
}

std::vector<uint8_t> protect(const std::string& plain) {
  DATA_BLOB in = blob(plain.data(), plain.size()), entropy = blob(kEntropy, sizeof kEntropy), out{};
  if (!CryptProtectData(&in, nullptr, &entropy, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &out)) return {};
  std::vector<uint8_t> secret(out.pbData, out.pbData + out.cbData);
  wipe(out);
  return secret;
}

std::string unprotect(const std::vector<uint8_t>& secret) {
  DATA_BLOB in = blob(secret.data(), secret.size()), entropy = blob(kEntropy, sizeof kEntropy), out{};
  if (!CryptUnprotectData(&in, nullptr, &entropy, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &out)) return {};
  std::string plain(reinterpret_cast<const char*>(out.pbData), out.cbData);
  wipe(out);
  return plain;
}

// GENERIC_WRITE includes the right to add an instance of the pipe, and clients cannot connect without it. The service
// therefore creates every instance the pipe may have at the start and never closes one.
std::wstring servicePipeSddl(const std::wstring& userSid) {
  return L"O:SYG:SYD:P(D;;GA;;;NU)(A;;GA;;;SY)(A;;GRGW;;;LS)(A;;GRGW;;;" + userSid + L")S:(ML;;NWNR;;;ME)";
}

std::wstring systemOnlySddl() { return L"O:SYG:SYD:P(D;;GA;;;NU)(A;;GA;;;SY)"; }
