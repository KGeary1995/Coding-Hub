/*
 * trace-procs: lists every running process as "<pid> <parent pid> <started>" lines, <started> in milliseconds (the
 * process's creation time, FILETIME / 10000; 0 when it cannot be read: another user's or a protected process).
 *
 * Trace stops a program and what it started by this list (electron/services/cli/windows-tree.ts): a child counts only
 * when it started no earlier than its parent, which `taskkill /T` does not check. Asking Windows PowerShell for the same
 * list took over 8 s on a busy computer; this takes a few milliseconds.
 *
 * Build: cl /nologo /O2 /W4 trace-procs.c /Fe:trace-procs.exe (scripts/build-jobs-helper.cjs).
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <tlhelp32.h>
#include <stdio.h>

int main(void) {
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) return 1;
  PROCESSENTRY32W entry; entry.dwSize = sizeof entry;
  if (!Process32FirstW(snapshot, &entry)) { CloseHandle(snapshot); return 1; }
  do {
    unsigned long long started = 0;
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, entry.th32ProcessID);
    if (process) {
      FILETIME created, exited, kernel, user;
      if (GetProcessTimes(process, &created, &exited, &kernel, &user)) started = (((unsigned long long)created.dwHighDateTime << 32) | (unsigned long long)created.dwLowDateTime) / 10000ULL;
      CloseHandle(process);
    }
    printf("%lu %lu %llu\n", (unsigned long)entry.th32ProcessID, (unsigned long)entry.th32ParentProcessID, started);
  } while (Process32NextW(snapshot, &entry));
  CloseHandle(snapshot);
  return 0;
}
