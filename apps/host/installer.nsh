; Until version 4.0 the program had another name. It is the same program for Windows (guid in package.json), so that the
; installer replaces it, but the new one gets a folder of its own.
!macro customInit
  StrCpy $0 $INSTDIR "" -9
  ${if} $0 == "\PalmDesk"
    StrCpy $0 $INSTDIR -9
    StrCpy $INSTDIR "$0\JRYDesk"
  ${endIf}
!macroend

; The system service and the printer go with the app, but stay during an update. The program asks for administrator rights
; by itself, and ends at once when nothing is installed.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ${if} ${FileExists} "$INSTDIR\resources\native\jrydesk-native.exe"
      DetailPrint "正在移除系統服務與印表機…"
      ExecWait '"$INSTDIR\resources\native\jrydesk-native.exe" uninstall'
    ${endIf}
  ${endIf}
!macroend
