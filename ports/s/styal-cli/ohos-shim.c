#include <pthread.h>

/* libffi closures on aarch64 call __clear_cache, which OHOS libc does not export. */
void __clear_cache(void *begin, void *end) {
  __builtin___clear_cache((char *)begin, (char *)end);
}

/* Some Rust crates reference robust mutex APIs that OHOS libc lacks. */
int pthread_mutexattr_setrobust(pthread_mutexattr_t *attr, int robust) {
  (void)attr;
  (void)robust;
  return 0;
}

int pthread_mutex_consistent(pthread_mutex_t *mutex) {
  (void)mutex;
  return 0;
}
