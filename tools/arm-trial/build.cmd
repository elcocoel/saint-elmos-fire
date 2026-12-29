@echo off
rem build.cmd <source> <build folder> <armv8.x-a...>: in Visual Studio's own ARM64 prompt, as llama.cpp's docs/build.md asks
set "TRIAL_ARCH=%~3"
for /f "usebackq delims=" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set "VS=%%i"
call "%VS%\VC\Auxiliary\Build\vcvarsall.bat" arm64
set "PATH=%ProgramFiles%\LLVM\bin;%PATH%"
where clang cmake ninja
clang --version
cmake -G Ninja -S "%~1" -B "%~2" -DCMAKE_BUILD_TYPE=RelWithDebInfo "-DCMAKE_TOOLCHAIN_FILE=%~dp0arm64-windows-llvm.cmake" -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DPARAKEET_SHARED=ON -DPARAKEET_BUILD_CLI=OFF -DGGML_BACKEND_DL=OFF -DBUILD_SHARED_LIBS=OFF -DPARAKEET_BUILD_SERVER=OFF -DPARAKEET_WITH_CED=OFF -DPARAKEET_WITH_VOICEDETECT=OFF || exit /b 1
cmake --build "%~2" --target parakeet --parallel 4 || exit /b 1
