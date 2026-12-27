#pragma once
// Tokens, access lists and encryption at rest.
#include "base.h"

inline constexpr wchar_t kSystemSid[] = L"S-1-5-18";
inline constexpr wchar_t kLocalServiceSid[] = L"S-1-5-19";
inline constexpr wchar_t kAdministratorsSid[] = L"S-1-5-32-544";

/** SECURITY_ATTRIBUTES from SDDL; the handle is never inherited. */
class Security {
 public:
  explicit Security(const std::wstring& sddl);
  SECURITY_ATTRIBUTES* get() { return &attributes_; }
  PSECURITY_DESCRIPTOR descriptor() const { return descriptor_.get(); }

 private:
  LocalPtr descriptor_;
  SECURITY_ATTRIBUTES attributes_{};
};

std::wstring sidText(PSID sid);
/** The user of a token, or empty. */
std::wstring tokenUser(HANDLE token);
std::wstring currentUser();
/** Whoever enabled the service, from the registry, or empty. */
std::wstring enabledUser();
bool isElevated();
/**
 * What this process creates from now on belongs to the administrators. By default it can belong to the user, and an owner
 * may always change the permissions: any program of that user could then replace what the service runs.
 */
void createAsAdministrators();
/** A person's account (local, domain or Microsoft Entra), not a group or a service. */
bool isUserSid(const std::wstring& sid);
bool setPrivilege(const wchar_t* name, bool on);
inline bool enablePrivilege(const wchar_t* name) { return setPrivilege(name, true); }

/**
 * Lets this process work on folders whose access list has no entry for administrators, as long as the object lives. Never
 * while files are copied that a user could have prepared: the copy could be of something that only Windows may read.
 */
class BackupRights {
 public:
  BackupRights();
  ~BackupRights();
  BackupRights(const BackupRights&) = delete;
  BackupRights& operator=(const BackupRights&) = delete;
};
/** Who owns an open file, folder or pipe, or empty. */
std::wstring ownerOf(HANDLE object, bool file);

/** Only the same account on this computer can decrypt it. Nothing on failure. */
std::vector<uint8_t> protect(const std::string& plain);
std::string unprotect(const std::vector<uint8_t>& secret);

/** SY everything, the user, the sign-in host and the network as §3.2 says; nothing below medium integrity. */
std::wstring servicePipeSddl(const std::wstring& userSid);
/** Only SYSTEM. */
std::wstring systemOnlySddl();
