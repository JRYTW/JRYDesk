#pragma once
#include <string>

#include "roles.h"

inline constexpr wchar_t kPrinterName[] = L"JRYDesk 遠端列印";

/** The printer, its port (a fixed file) and the folder, which only `userSid` and administrators can use. Throws Failure; `at` learns every step. */
void installPrinter(const std::wstring& userSid, void (*at)(Step));
/** True when nothing of it is left. */
bool removePrinter();
bool printerExists();
