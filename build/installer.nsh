!macro customInstall
  DeleteRegKey HKCU "Software\Classes\*\shell\NaiwaEatFile"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\NaiwaEatFile"

  WriteRegStr HKCU "Software\Classes\*\shell\FeedNaiwa" "" "投喂给奶蛙"
  WriteRegStr HKCU "Software\Classes\*\shell\FeedNaiwa" "Icon" "$INSTDIR\resources\assets\icon.ico"
  WriteRegStr HKCU "Software\Classes\*\shell\FeedNaiwa\command" "" '"$INSTDIR\resources\native\feed_naiwa_trigger.exe" "%1"'

  WriteRegStr HKCU "Software\Classes\Directory\shell\FeedNaiwa" "" "投喂给奶蛙"
  WriteRegStr HKCU "Software\Classes\Directory\shell\FeedNaiwa" "Icon" "$INSTDIR\resources\assets\icon.ico"
  WriteRegStr HKCU "Software\Classes\Directory\shell\FeedNaiwa\command" "" '"$INSTDIR\resources\native\feed_naiwa_trigger.exe" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\*\shell\FeedNaiwa"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\FeedNaiwa"
  DeleteRegKey HKCU "Software\Classes\*\shell\NaiwaEatFile"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\NaiwaEatFile"
!macroend