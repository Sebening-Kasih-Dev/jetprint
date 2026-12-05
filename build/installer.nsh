; Disisipkan electron-builder ke installer NSIS (lihat electron-builder.yml → nsis.include).

!macro customInit
  ; Saat update otomatis port memang dipakai JetPrint versi lama: lewati pengecekan.
  ${ifNot} ${isUpdated}
    ; exit 1 hanya jika port 8686 dipakai aplikasi selain JetPrint.
    nsExec::ExecToStack 'powershell -NoProfile -NonInteractive -Command "$$c = Get-NetTCPConnection -LocalPort 8686 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($$c) { $$p = (Get-Process -Id $$c.OwningProcess -ErrorAction SilentlyContinue).ProcessName; if ($$p -ne $\'JetPrint$\') { exit 1 } }; exit 0"'
    Pop $0 ; kode keluar
    Pop $1 ; output
    ${If} $0 == 1
      MessageBox MB_OK|MB_ICONEXCLAMATION "Port 8686 sedang dipakai aplikasi lain.$\n$\nJetPrint memakai port 8686 untuk menerima perintah cetak dari WebApp. Tutup aplikasi tersebut sebelum menjalankan JetPrint." /SD IDOK
    ${EndIf}
  ${endIf}
!macroend

!macro customUnInstall
  ; Uninstall lama juga dijalankan saat update; autostart hanya dihapus saat uninstall sungguhan.
  ; AppData dihapus electron-builder (deleteAppDataOnUninstall), juga hanya saat uninstall sungguhan.
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "JetPrint"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "jetprint"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.sebeningkasihdev.jetprint"
  ${endIf}
!macroend
