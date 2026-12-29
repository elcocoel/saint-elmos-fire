# llama.cpp's cmake/arm64-windows-llvm.cmake (https://github.com/ggml-org/llama.cpp, MIT), its flags as they are; only the
# architecture can be named from outside, for the build without i8mm.
set( CMAKE_SYSTEM_NAME Windows )
set( CMAKE_SYSTEM_PROCESSOR arm64 )

set( target arm64-pc-windows-msvc )

set( CMAKE_C_COMPILER    clang )
set( CMAKE_CXX_COMPILER  clang++ )

set( CMAKE_C_COMPILER_TARGET   ${target} )
set( CMAKE_CXX_COMPILER_TARGET ${target} )
set( CMAKE_ASM_COMPILER_TARGET ${target} )

set( arch "armv8.7-a" )
if( DEFINED ENV{TRIAL_ARCH} )
    set( arch "$ENV{TRIAL_ARCH}" )
endif()
set( arch_c_flags "-march=${arch} -fvectorize -ffp-model=fast -fno-finite-math-only" )
set( warn_c_flags "-Wno-format -Wno-unused-variable -Wno-unused-function -Wno-gnu-zero-variadic-macro-arguments" )

set( CMAKE_C_FLAGS_INIT   "${arch_c_flags} ${warn_c_flags}" )
set( CMAKE_CXX_FLAGS_INIT "${arch_c_flags} ${warn_c_flags}" )
