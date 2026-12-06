!macro customHeader
  !ifndef BUILD_UNINSTALLER
    ; Run after the final directory is selected and before electron-builder extracts the app.
    Section "-CohortCheckInstallPath"
      ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${OrIf} ${FileExists} "$INSTDIR\resources\app\package.json"
        ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
        ${If} $0 != "$INSTDIR"
          ${IfNot} ${Silent}
            MessageBox MB_OK|MB_ICONSTOP "This folder already contains a different application. Choose another folder or uninstall the previous application first."
          ${EndIf}
          SetErrorLevel 1
          Abort
        ${EndIf}
      ${EndIf}
    SectionEnd
  !endif
!macroend
