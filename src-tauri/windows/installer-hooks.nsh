; B900: what Mizar put into Claude Code's settings and on PATH (both off unless the user turned them on)
; goes before the program does. Not on an update, where the new program takes the old one's place.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --before-uninstall'
  ${EndIf}
!macroend

; B908: Tauri writes only UninstallString, so `winget uninstall --silent` opened the uninstaller's window.
; The uninstaller deletes the whole key, this value with it.
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${UNINSTKEY}" "QuietUninstallString" "$\"$INSTDIR\uninstall.exe$\" /S"
!macroend
