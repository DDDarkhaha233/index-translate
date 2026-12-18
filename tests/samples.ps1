# Windows SAPI test sentences, local generation only.
$ErrorActionPreference = 'Stop'
New-Item -Path .work -ItemType Directory -Force | Out-Null
function New-TestSpeech([string]$language,[string]$name,[string]$words) {
  $voice = New-Object -ComObject SAPI.SpVoice
  $voice.Voice = $voice.GetVoices("Language=$language").Item(0)
  $file = New-Object -ComObject SAPI.SpFileStream
  $file.Format.Type = 18
  $file.Open("$PWD\.work\$name.wav",3)
  try {
    $voice.AudioOutputStream = $file
    $null = $voice.Speak($words)
  } finally {
    $file.Close()
  }
}
New-TestSpeech '409' 'sample' 'Hello everyone. Welcome to our science class. Today we will learn about the moon.'
New-TestSpeech '804' 'chinese' '大家好，欢迎来到今天的科学课堂。我们一起来学习月亮的知识。'
