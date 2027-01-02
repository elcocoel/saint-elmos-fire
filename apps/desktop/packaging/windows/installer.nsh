; electron-builder's "Fire is running" check (allowOnlyOneInstallerInstance.nsh, _CHECK_APP_RUNNING), without its question.
; That question opens behind Fire's own window, MB_TOPMOST or not, so the installer waited for an answer nobody could see
; and the old version stayed. Whoever starts the new installer wants the new Fire: it closes the old one as its X does,
; and only a Fire that hasn't closed after ten seconds is ended.
!include "getProcessInfo.nsh"
Var pid

; NSIS shows "Please wait while Setup is loading..." while it checks the file, then nothing at all until the installing
; window is up. The same box stands until then (Banner's, whose words are its own): preInit is the first thing the
; installer runs, and customCheckAppRunning comes right after the installing window has its words. A silent install (an
; update) shows neither.
!ifndef BUILD_UNINSTALLER
!macro preInit
  ${IfNot} ${Silent}
    Banner::show ""
  ${EndIf}
!macroend
!endif

!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    ${IfNot} ${Silent}
      Banner::destroy
    ${EndIf}
  !endif
  !insertmacro IS_POWERSHELL_AVAILABLE
  ${GetProcessInfo} 0 $pid $1 $2 $3 $4
  ${if} $3 != "${APP_EXECUTABLE_FILENAME}"
    !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
    ${if} $R0 == 0
      DetailPrint "$(appClosing)"
      nsExec::Exec `"$SYSDIR\taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}" /FI "PID ne $pid"`
      Pop $R0
      StrCpy $R1 0

      loop:
        Sleep 1000
        !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
        ${if} $R0 != 0
          Goto not_running
        ${endIf}
        IntOp $R1 $R1 + 1
        ${if} $R1 < 10
          Goto loop
        ${endIf}
        !insertmacro KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 1
        Sleep 1000
        !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
        ${if} $R0 == 0
          StrCpy $R1 9
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION|MB_TOPMOST|MB_SETFOREGROUND "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY loop
          Quit
        ${endIf}
      not_running:
      Sleep 300 ; its files are let go
    ${endIf}
  ${endIf}
!macroend

; Fire under "Open with" ("Choose another app") for the files its viewer shows (engine/fire_engine/file_kinds.py
; OPEN_WITH_EXTENSIONS), where only the person makes it the default. Windows' other ways change what a double click does: an
; extension's own value takes its files (electron-builder's fileAssociations), its OpenWithProgids moved .css from Notepad
; to Fire, and RegisteredApplications made Windows ask which app to use for .css.
!define FIRE_OPENS "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"
!macro fireOffer EXT
  WriteRegStr SHELL_CONTEXT "${FIRE_OPENS}\SupportedTypes" ".${EXT}" ""
!macroend
; Explorer reads its lists again.
!macro fireTypesChanged
  System::Call "shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)"
!macroend

!macro customInstall
  WriteRegStr SHELL_CONTEXT "${FIRE_OPENS}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  !insertmacro fireOffer "aac"
  !insertmacro fireOffer "abap"
  !insertmacro fireOffer "apex"
  !insertmacro fireOffer "astro"
  !insertmacro fireOffer "avif"
  !insertmacro fireOffer "bash"
  !insertmacro fireOffer "bat"
  !insertmacro fireOffer "bmp"
  !insertmacro fireOffer "c"
  !insertmacro fireOffer "cc"
  !insertmacro fireOffer "cfg"
  !insertmacro fireOffer "cjs"
  !insertmacro fireOffer "clj"
  !insertmacro fireOffer "cls"
  !insertmacro fireOffer "cmd"
  !insertmacro fireOffer "conf"
  !insertmacro fireOffer "cpp"
  !insertmacro fireOffer "cs"
  !insertmacro fireOffer "css"
  !insertmacro fireOffer "cts"
  !insertmacro fireOffer "cu"
  !insertmacro fireOffer "cuh"
  !insertmacro fireOffer "cxx"
  !insertmacro fireOffer "dart"
  !insertmacro fireOffer "dockerfile"
  !insertmacro fireOffer "env"
  !insertmacro fireOffer "erl"
  !insertmacro fireOffer "ex"
  !insertmacro fireOffer "exs"
  !insertmacro fireOffer "fish"
  !insertmacro fireOffer "flac"
  !insertmacro fireOffer "gif"
  !insertmacro fireOffer "gjs"
  !insertmacro fireOffer "go"
  !insertmacro fireOffer "gql"
  !insertmacro fireOffer "gradle"
  !insertmacro fireOffer "graphql"
  !insertmacro fireOffer "groovy"
  !insertmacro fireOffer "gsh"
  !insertmacro fireOffer "gts"
  !insertmacro fireOffer "gvy"
  !insertmacro fireOffer "gy"
  !insertmacro fireOffer "h"
  !insertmacro fireOffer "hcl"
  !insertmacro fireOffer "hpp"
  !insertmacro fireOffer "hrl"
  !insertmacro fireOffer "hs"
  !insertmacro fireOffer "ico"
  !insertmacro fireOffer "ini"
  !insertmacro fireOffer "java"
  !insertmacro fireOffer "jenkinsfile"
  !insertmacro fireOffer "jpeg"
  !insertmacro fireOffer "jpg"
  !insertmacro fireOffer "js"
  !insertmacro fireOffer "json"
  !insertmacro fireOffer "jsonc"
  !insertmacro fireOffer "jsonl"
  !insertmacro fireOffer "jsp"
  !insertmacro fireOffer "jspf"
  !insertmacro fireOffer "jsx"
  !insertmacro fireOffer "just"
  !insertmacro fireOffer "kt"
  !insertmacro fireOffer "kts"
  !insertmacro fireOffer "lean"
  !insertmacro fireOffer "less"
  !insertmacro fireOffer "liquid"
  !insertmacro fireOffer "log"
  !insertmacro fireOffer "lua"
  !insertmacro fireOffer "m4a"
  !insertmacro fireOffer "m4v"
  !insertmacro fireOffer "make"
  !insertmacro fireOffer "markdown"
  !insertmacro fireOffer "md"
  !insertmacro fireOffer "mdx"
  !insertmacro fireOffer "mermaid"
  !insertmacro fireOffer "mjs"
  !insertmacro fireOffer "mmd"
  !insertmacro fireOffer "mov"
  !insertmacro fireOffer "mp3"
  !insertmacro fireOffer "mp4"
  !insertmacro fireOffer "mts"
  !insertmacro fireOffer "nim"
  !insertmacro fireOffer "nimble"
  !insertmacro fireOffer "nims"
  !insertmacro fireOffer "oga"
  !insertmacro fireOffer "ogg"
  !insertmacro fireOffer "opus"
  !insertmacro fireOffer "pdf"
  !insertmacro fireOffer "php"
  !insertmacro fireOffer "png"
  !insertmacro fireOffer "prisma"
  !insertmacro fireOffer "proto"
  !insertmacro fireOffer "ps1"
  !insertmacro fireOffer "py"
  !insertmacro fireOffer "qmd"
  !insertmacro fireOffer "r"
  !insertmacro fireOffer "rb"
  !insertmacro fireOffer "rmarkdown"
  !insertmacro fireOffer "rmd"
  !insertmacro fireOffer "rs"
  !insertmacro fireOffer "scala"
  !insertmacro fireOffer "scss"
  !insertmacro fireOffer "sh"
  !insertmacro fireOffer "sol"
  !insertmacro fireOffer "sql"
  !insertmacro fireOffer "sv"
  !insertmacro fireOffer "svelte"
  !insertmacro fireOffer "svg"
  !insertmacro fireOffer "svh"
  !insertmacro fireOffer "swift"
  !insertmacro fireOffer "tf"
  !insertmacro fireOffer "toml"
  !insertmacro fireOffer "trigger"
  !insertmacro fireOffer "ts"
  !insertmacro fireOffer "tsx"
  !insertmacro fireOffer "twig"
  !insertmacro fireOffer "txt"
  !insertmacro fireOffer "typ"
  !insertmacro fireOffer "v"
  !insertmacro fireOffer "vh"
  !insertmacro fireOffer "vue"
  !insertmacro fireOffer "wav"
  !insertmacro fireOffer "webm"
  !insertmacro fireOffer "webp"
  !insertmacro fireOffer "xml"
  !insertmacro fireOffer "yaml"
  !insertmacro fireOffer "yml"
  !insertmacro fireOffer "zig"
  !insertmacro fireOffer "zsh"
  !insertmacro fireTypesChanged
!macroend
!macro customUnInstall
  DeleteRegKey SHELL_CONTEXT "${FIRE_OPENS}"
  !insertmacro fireTypesChanged
!macroend
