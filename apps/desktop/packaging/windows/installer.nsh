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
