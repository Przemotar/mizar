; B900: what Mizar put into Claude Code's settings and on PATH (both off unless the user turned them on)
; goes before the program does. Not on an update, where the new program takes the old one's place.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --before-uninstall'
  ${EndIf}
!macroend
