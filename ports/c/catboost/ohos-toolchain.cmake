if (NOT DEFINED ENV{CATBOOST_BREW_PREFIX})
  message(FATAL_ERROR "CATBOOST_BREW_PREFIX must point to the Harmonybrew prefix")
endif()

set(_catboost_brew_prefix "$ENV{CATBOOST_BREW_PREFIX}")
set(CMAKE_SYSTEM_PROCESSOR aarch64)
set(CATBOOST_OHOS TRUE)

set(CMAKE_C_COMPILER "${_catboost_brew_prefix}/opt/llvm@22/bin/clang")
set(CMAKE_CXX_COMPILER "${_catboost_brew_prefix}/opt/llvm@22/bin/clang++")
set(CMAKE_AR "${_catboost_brew_prefix}/opt/llvm@22/bin/llvm-ar")
set(CMAKE_RANLIB "${_catboost_brew_prefix}/opt/llvm@22/bin/llvm-ranlib")

# OpenHarmony uses a musl-compatible C library. CatBoost's bundled libc++
# expects this define for its locale and ctype configuration.
set(CMAKE_C_FLAGS_INIT "-D_musl_")
set(CMAKE_CXX_FLAGS_INIT "-nostdinc++ -D_musl_")
set(CMAKE_EXE_LINKER_FLAGS_INIT "-fuse-ld=lld")
set(CMAKE_SHARED_LINKER_FLAGS_INIT "-fuse-ld=lld")
