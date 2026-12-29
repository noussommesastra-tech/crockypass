; CrockyPass updater (CrockyPass-Update-x.y.z.exe)
; Same per-user installer as the Setup, with two differences:
;   1. it only runs when CrockyPass is already installed for this user;
;   2. before updating, it keeps an untouched copy of the encrypted vaults.
; The update itself only replaces program files. Vaults live in %APPDATA%\crockypass\vaults
; and are never modified or removed by the installer.

!define /ifndef CROCKY_DATA "$APPDATA\crockypass"
!define /ifndef CROCKY_BACKUP "backup-before-1.1.0"

!macro crockyBackupVaults
  ${If} ${FileExists} "${CROCKY_DATA}\vaults\*.crocky"
  ${AndIfNot} ${FileExists} "${CROCKY_DATA}\vaults\${CROCKY_BACKUP}\*.crocky"
    CreateDirectory "${CROCKY_DATA}\vaults\${CROCKY_BACKUP}"
    CopyFiles /SILENT "${CROCKY_DATA}\vaults\*.crocky" "${CROCKY_DATA}\vaults\${CROCKY_BACKUP}"
  ${EndIf}
!macroend

!macro customInit
  ReadRegStr $R8 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R8 == ""
    MessageBox MB_OK|MB_ICONINFORMATION "CrockyPass is not installed for this user yet.$\r$\n$\r$\nThis file only updates an existing CrockyPass. To install it for the first time, use CrockyPass-Setup." /SD IDOK
    Quit
  ${EndIf}
  !insertmacro crockyBackupVaults
!macroend
