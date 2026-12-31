#pragma once
// File work with administrator rights in places where others may have prepared traps: links are never followed.
#include "base.h"

/** Opens the item itself, never what a link points to. */
Handle openItem(const std::wstring& path, DWORD access, DWORD share);
/** The real path of an open item with the \\?\ prefix, or empty. */
std::wstring finalPath(HANDLE h);

/**
 * Copies a folder that others can write into a new folder that they cannot. Stops with a Failure at any link, so that
 * nobody gets a copy of a file that they may not read.
 */
void copyTree(const std::wstring& from, const std::wstring& to);
void copyFile(const std::wstring& from, const std::wstring& to);

/** Deletes a file or a folder with everything in it; links are removed, not followed. True when nothing is left. */
bool removeTree(const std::wstring& path);

/**
 * Creates the folder with this security, or takes over one that an administrator made; anything else there is deleted.
 * Taking over needs BackupRights when the access list has no entry for administrators.
 */
void ensureFolder(const std::wstring& path, const std::wstring& sddl);

bool exists(const std::wstring& path);
/** Whole file, at most `limit` bytes; empty on any problem. */
std::vector<uint8_t> readFile(const std::wstring& path, size_t limit);
/** Through a temporary file, so that a power cut leaves the old or the new content. */
bool replaceFile(const std::wstring& path, const std::vector<uint8_t>& data);
