#include "base.h"

#include "printer.h"

#include <winspool.h>

#include "safefs.h"
#include "security.h"

namespace {
constexpr wchar_t kDriver[] = L"Microsoft Print To PDF";

struct PrinterCloser {
  void operator()(HANDLE h) const { ClosePrinter(h); }
};
using Printer = std::unique_ptr<void, PrinterCloser>;

Printer open(const wchar_t* name, ACCESS_MASK access) {
  std::wstring n = name;
  PRINTER_DEFAULTSW d{nullptr, nullptr, access};
  HANDLE h = nullptr;
  return Printer(OpenPrinterW(n.data(), &h, &d) ? h : nullptr);
}

/** AddPort or DeletePort of the monitor for local ports; a port may be the path of a file. */
DWORD portCommand(const wchar_t* command, const std::wstring& port) {
  const Printer monitor = open(L",XcvMonitor Local Port", SERVER_ACCESS_ADMINISTER);
  if (!monitor) return GetLastError();
  DWORD needed = 0, status = 0;
  std::wstring data = port;
  const DWORD size = static_cast<DWORD>((data.size() + 1) * sizeof(wchar_t));
  return XcvDataW(monitor.get(), command, reinterpret_cast<BYTE*>(data.data()), size, nullptr, 0, &needed, &status) ? status : GetLastError();
}

DWORD addPrinter(const std::wstring& userSid) {
  // The user may print; administrators and SYSTEM may do everything; whoever printed may cancel. AC: the same for store apps.
  Security security(L"O:BAG:SYD:P(A;;0xF000C;;;SY)(A;;0xF000C;;;BA)(A;;0x20008;;;" + userSid + L")(A;;0x20008;;;AC)(A;OIIO;GA;;;SY)(A;OIIO;GA;;;BA)(A;OIIO;GA;;;CO)");
  std::wstring name = kPrinterName, port = paths::printFile(), driver = kDriver, processor = L"winprint", type = L"RAW", comment = L"列印到正在遠端連線的裝置";
  PRINTER_INFO_2W p{};
  p.pPrinterName = name.data();
  p.pPortName = port.data();
  p.pDriverName = driver.data();
  p.pPrintProcessor = processor.data();
  p.pDatatype = type.data();
  p.pComment = comment.data();
  p.pSecurityDescriptor = security.descriptor();
  const Printer printer(AddPrinterW(nullptr, 2, reinterpret_cast<BYTE*>(&p)));
  return printer ? ERROR_SUCCESS : GetLastError();
}

/**
 * The spooler writes the file with the rights of whoever prints, so the user needs to create files here. An empty folder
 * could then be turned into a link, and what an administrator prints would overwrite some file of Windows. One file that
 * the user cannot delete keeps the folder what it is.
 */
void makeFolder(const std::wstring& userSid) {
  const std::wstring admins = L"O:BAG:SYD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)", guard = paths::print() + L"\\.keep";
  ensureFolder(paths::print(), admins);
  removeTree(guard);
  Security security(L"O:BAG:SYD:P(A;;FA;;;SY)(A;;FA;;;BA)");
  if (!own(CreateFileW(guard.c_str(), GENERIC_WRITE, 0, security.get(), CREATE_NEW, FILE_ATTRIBUTE_HIDDEN, nullptr))) fail(L"create " + guard);
  ensureFolder(paths::print(), admins + L"(A;OICI;0x1301BF;;;" + userSid + L")");
}
}  // namespace

bool printerExists() { return open(kPrinterName, PRINTER_ACCESS_USE) != nullptr || GetLastError() == ERROR_ACCESS_DENIED; }

void installPrinter(const std::wstring& userSid, void (*at)(Step)) {
  at(Step::printFolder);
  if (printerExists()) removePrinter();
  makeFolder(userSid);
  at(Step::port);
  if (const DWORD e = portCommand(L"AddPort", paths::printFile()); e != ERROR_SUCCESS && e != ERROR_ALREADY_EXISTS) fail(L"printer port", e);
  at(Step::printer);
  DWORD e = addPrinter(userSid);
  if (e == ERROR_UNKNOWN_PRINTER_DRIVER) {
    // Administrators have this right, but it is off in a program that was started through UAC.
    enablePrivilege(SE_LOAD_DRIVER_NAME);
    const HRESULT hr = InstallPrinterDriverFromPackageW(nullptr, nullptr, kDriver, L"Windows x64", 0);
    logLine(L"driver from the Windows driver store: 0x%08lx", hr);
    e = SUCCEEDED(hr) ? addPrinter(userSid) : static_cast<DWORD>(hr);
  }
  if (e != ERROR_SUCCESS) {
    removePrinter();
    fail(L"printer", e);
  }
  logLine(L"printer installed");
}

bool removePrinter() {
  if (const Printer p = open(kPrinterName, PRINTER_ALL_ACCESS)) {
    SetPrinterW(p.get(), 0, nullptr, PRINTER_CONTROL_PURGE);
    if (!DeletePrinter(p.get())) logLine(L"cannot delete the printer: error %lu", GetLastError());
  }
  // The spooler holds the port a little longer than the printer.
  DWORD e = ERROR_SUCCESS;
  for (int i = 0; i < 20; i++) {
    e = portCommand(L"DeletePort", paths::printFile());
    if (e == ERROR_SUCCESS || e == ERROR_UNKNOWN_PORT || e == ERROR_FILE_NOT_FOUND || e == ERROR_INVALID_NAME) break;
    Sleep(250);
  }
  if (e != ERROR_SUCCESS) logLine(L"port: error %lu", e);
  return removeTree(paths::print()) && !printerExists();
}
