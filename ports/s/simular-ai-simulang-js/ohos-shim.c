#define _GNU_SOURCE
#include <stdint.h>
#include <spawn.h>

extern int posix_spawn_file_actions_addchdir_np(posix_spawn_file_actions_t *fa, const char *path);
extern uintptr_t _Unwind_GetIP(void *ctx);

const char *gnu_get_libc_version(void) { return "2.39"; }
int __res_init(void) { return 0; }
int posix_spawn_file_actions_addchdir(posix_spawn_file_actions_t *fa, const char *path) {
  return posix_spawn_file_actions_addchdir_np(fa, path);
}
int _Unwind_Backtrace(void *fn, void *arg) { (void)fn; (void)arg; return 0; }
uintptr_t _Unwind_GetIPInfo(void *ctx, int *ip_before_insn) {
  if (ip_before_insn) *ip_before_insn = 0;
  return _Unwind_GetIP(ctx);
}
uintptr_t _Unwind_GetDataRelBase(void *ctx) { (void)ctx; return 0; }
uintptr_t _Unwind_GetTextRelBase(void *ctx) { (void)ctx; return 0; }
