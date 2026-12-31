#include "safefs.h"

#include <aclapi.h>

#include "security.h"

namespace {
constexpr uint32_t kMaxItems = 50'000;
constexpr uint64_t kMaxBytes = 4ull << 30;
constexpr int kMaxDepth = 64;

struct Item {
  std::wstring name;
  DWORD attributes;
};

bool list(HANDLE folder, std::vector<Item>& out) {
  alignas(FILE_ID_BOTH_DIR_INFO) static thread_local BYTE buffer[64 * 1024];
  auto type = FileIdBothDirectoryRestartInfo;
  while (GetFileInformationByHandleEx(folder, type, buffer, sizeof buffer)) {
    type = FileIdBothDirectoryInfo;
    for (const BYTE* p = buffer;;) {
      const auto* e = reinterpret_cast<const FILE_ID_BOTH_DIR_INFO*>(p);
      std::wstring name(e->FileName, e->FileNameLength / sizeof(wchar_t));
      if (name != L"." && name != L"..") out.push_back({std::move(name), e->FileAttributes});
      if (e->NextEntryOffset == 0) break;
      p += e->NextEntryOffset;
    }
  }
  return GetLastError() == ERROR_NO_MORE_FILES;
}

DWORD attributesOf(HANDLE h) {
  FILE_ATTRIBUTE_TAG_INFO info;
  return GetFileInformationByHandleEx(h, FileAttributeTagInfo, &info, sizeof info) ? info.FileAttributes : INVALID_FILE_ATTRIBUTES;
}

bool samePath(const std::wstring& a, const std::wstring& b) { return a.size() == b.size() && isUnder(a, b); }

struct Totals {
  uint32_t items = 0;
  uint64_t bytes = 0;
};

/** Opens a source item and makes sure that no link led somewhere else. */
Handle openSource(const std::wstring& path, bool folder) {
  // Without FILE_SHARE_DELETE nobody can rename the item, or a folder above it, while it is being copied.
  Handle h = openItem(path, folder ? FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES : GENERIC_READ, folder ? FILE_SHARE_READ | FILE_SHARE_WRITE : FILE_SHARE_READ);
  if (!h) fail(L"open " + path);
  const DWORD a = attributesOf(h.get());
  if (a == INVALID_FILE_ATTRIBUTES || (a & FILE_ATTRIBUTE_REPARSE_POINT) || folder != ((a & FILE_ATTRIBUTE_DIRECTORY) != 0) || !samePath(finalPath(h.get()), path)) {
    fail(L"link in the source: " + path, ERROR_REPARSE);
  }
  return h;
}

void copyContent(HANDLE from, const std::wstring& to, Totals& totals) {
  const Handle out = own(CreateFileW(to.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
  if (!out) fail(L"create " + to);
  static thread_local BYTE buffer[256 * 1024];
  for (;;) {
    DWORD n = 0, written = 0;
    if (!ReadFile(from, buffer, sizeof buffer, &n, nullptr)) fail(L"read for " + to);
    if (n == 0) return;
    if ((totals.bytes += n) > kMaxBytes) fail(L"source too large", ERROR_FILE_TOO_LARGE);
    if (!WriteFile(out.get(), buffer, n, &written, nullptr) || written != n) fail(L"write " + to);
  }
}

void copyFolder(const std::wstring& from, const std::wstring& to, int depth, Totals& totals) {
  if (depth > kMaxDepth) fail(L"source too deep", ERROR_DIRECTORY_NOT_SUPPORTED);
  const Handle folder = openSource(from, true);
  if (!CreateDirectoryW(to.c_str(), nullptr)) fail(L"create " + to);
  std::vector<Item> items;
  if (!list(folder.get(), items)) fail(L"list " + from);
  for (const Item& i : items) {
    if (++totals.items > kMaxItems) fail(L"source has too many files", ERROR_FILE_TOO_LARGE);
    const std::wstring source = from + L'\\' + i.name, target = to + L'\\' + i.name;
    if (i.attributes & FILE_ATTRIBUTE_DIRECTORY) copyFolder(source, target, depth + 1, totals);
    else copyContent(openSource(source, false).get(), target, totals);
  }
}

bool removeItem(const std::wstring& path, int depth) {
  Handle h = openItem(path, DELETE | FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES | SYNCHRONIZE, FILE_SHARE_READ | FILE_SHARE_WRITE);
  // Someone else has it open for deleting; that also works, only without the lock against renaming.
  if (!h) h = openItem(path, DELETE | FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES | SYNCHRONIZE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE);
  if (!h) return GetLastError() == ERROR_FILE_NOT_FOUND || GetLastError() == ERROR_PATH_NOT_FOUND;
  const DWORD a = attributesOf(h.get());
  if (a == INVALID_FILE_ATTRIBUTES || depth > kMaxDepth) return false;
  if ((a & FILE_ATTRIBUTE_DIRECTORY) && !(a & FILE_ATTRIBUTE_REPARSE_POINT)) {
    const std::wstring real = finalPath(h.get());
    std::vector<Item> items;
    if (real.empty() || !list(h.get(), items)) return false;
    bool empty = true;
    for (const Item& i : items) empty = removeItem(real + L'\\' + i.name, depth + 1) && empty;
    if (!empty) return false;
  }
  FILE_DISPOSITION_INFO_EX now{FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS | FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE};
  if (SetFileInformationByHandle(h.get(), FileDispositionInfoEx, &now, sizeof now)) return true;
  FILE_BASIC_INFO basic{.FileAttributes = FILE_ATTRIBUTE_NORMAL};
  SetFileInformationByHandle(h.get(), FileBasicInfo, &basic, sizeof basic);
  FILE_DISPOSITION_INFO later{TRUE};
  return SetFileInformationByHandle(h.get(), FileDispositionInfo, &later, sizeof later);
}

/** An existing folder that only an administrator can have made. */
bool trusted(HANDLE h) {
  const DWORD a = attributesOf(h);
  const std::wstring owner = ownerOf(h, true);
  return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY) && !(a & FILE_ATTRIBUTE_REPARSE_POINT) &&
         (owner == kSystemSid || owner == kAdministratorsSid);
}
}  // namespace

Handle openItem(const std::wstring& path, DWORD access, DWORD share) {
  return own(CreateFileW(path.c_str(), access, share, nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr));
}

std::wstring finalPath(HANDLE h) {
  std::wstring out(32768, L'\0');
  const DWORD n = GetFinalPathNameByHandleW(h, out.data(), static_cast<DWORD>(out.size()), FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  out.resize(n < out.size() ? n : 0);
  return out;
}

void copyTree(const std::wstring& from, const std::wstring& to) {
  // The place may be reached through a link; from its real path on, everything must be what it seems.
  const Handle root = own(CreateFileW(from.c_str(), FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
                                      OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr));
  const std::wstring real = root ? finalPath(root.get()) : L"";
  if (real.empty()) fail(L"open " + from);
  Totals totals;
  copyFolder(real, L"\\\\?\\" + to, 0, totals);
  logLine(L"copied %u items, %llu bytes", totals.items, totals.bytes);
}

void copyFile(const std::wstring& from, const std::wstring& to) {
  const Handle h = openItem(from, GENERIC_READ, FILE_SHARE_READ);
  if (!h || (attributesOf(h.get()) & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY))) fail(L"open " + from);
  Totals totals;
  copyContent(h.get(), to, totals);
}

bool removeTree(const std::wstring& path) { return removeItem(path, 0); }

void ensureFolder(const std::wstring& path, const std::wstring& sddl) {
  Security security(sddl);
  DWORD why = ERROR_INVALID_OWNER;
  for (int attempt = 0; attempt < 2; attempt++) {
    // A new one has the right owner and access list from its first moment, and only administrators could swap it. Opening
    // it again would even fail: CreateFileW always asks for SYNCHRONIZE, which an owner has only through the list.
    if (CreateDirectoryW(path.c_str(), security.get())) return;
    if (GetLastError() != ERROR_ALREADY_EXISTS) fail(L"create " + path);
    {
      const Handle h = openItem(path, READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE);
      why = h ? ERROR_INVALID_OWNER : GetLastError();
      if (h && trusted(h.get())) {
        BOOL present, defaulted;
        PACL dacl = nullptr;
        GetSecurityDescriptorDacl(security.descriptor(), &present, &dacl, &defaulted);
        const DWORD e = SetSecurityInfo(h.get(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, nullptr, nullptr, dacl, nullptr);
        if (e != ERROR_SUCCESS) fail(L"access list of " + path, e);
        return;
      }
    }
    // Anyone may create folders in ProgramData, also before the first installation.
    removeTree(path);
  }
  fail(L"not a folder of this program: " + path, why);
}

bool exists(const std::wstring& path) { return GetFileAttributesW(path.c_str()) != INVALID_FILE_ATTRIBUTES || GetLastError() == ERROR_ACCESS_DENIED; }

std::vector<uint8_t> readFile(const std::wstring& path, size_t limit) {
  const Handle h = openItem(path, GENERIC_READ, FILE_SHARE_READ);
  LARGE_INTEGER size;
  if (!h || !GetFileSizeEx(h.get(), &size) || size.QuadPart > static_cast<LONGLONG>(limit)) return {};
  std::vector<uint8_t> out(static_cast<size_t>(size.QuadPart));
  DWORD n = 0;
  if (!ReadFile(h.get(), out.data(), static_cast<DWORD>(out.size()), &n, nullptr) || n != out.size()) return {};
  return out;
}

bool replaceFile(const std::wstring& path, const std::vector<uint8_t>& data) {
  const std::wstring part = path + L".new";
  {
    const Handle h = own(CreateFileW(part.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr));
    DWORD n = 0;
    if (!h || !WriteFile(h.get(), data.data(), static_cast<DWORD>(data.size()), &n, nullptr) || n != data.size() || !FlushFileBuffers(h.get())) return false;
  }
  return MoveFileExW(part.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) != 0;
}
