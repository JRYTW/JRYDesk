#pragma once
#include <string>

/** printf to stdout as UTF-8. */
void print(const char* format, ...);
bool makeJunction(const std::wstring& link, const std::wstring& target);
int runUnitTests(const std::wstring& vectors);
