$ErrorActionPreference = "Stop"
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await-WinRt($WinRtTask, $ResultType) {
  $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  try {
    return $netTask.GetAwaiter().GetResult()
  } catch {
    $inner = if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { $_.Exception.Message }
    throw $inner
  }
}

$stdin = [Console]::OpenStandardInput()
$stdout = [Console]::OpenStandardOutput()
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-Frame($obj) {
  $json = ($obj | ConvertTo-Json -Compress -Depth 5)
  $bytes = $utf8.GetBytes($json)
  $len = [System.BitConverter]::GetBytes([int]$bytes.Length)
  $stdout.Write($len, 0, 4)
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

function Read-Exact($stream, $count) {
  $buf = New-Object byte[] $count
  $offset = 0
  while ($offset -lt $count) {
    $read = $stream.Read($buf, $offset, $count - $offset)
    if ($read -le 0) { return $null }
    $offset += $read
  }
  return $buf
}

$engines = @{}
$availLangs = @()
foreach ($lang in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
  $availLangs += $lang.LanguageTag
}

function Get-Engine($langTag) {
  if ($langTag -and $engines.ContainsKey($langTag)) { return $engines[$langTag] }
  $eng = $null
  if ($langTag) {
    $l = New-Object Windows.Globalization.Language($langTag)
    if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($l)) {
      $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($l)
    }
  } else {
    $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  }
  if ($eng -and $langTag) { $engines[$langTag] = $eng }
  return $eng
}

Write-Frame @{ type = "ready"; languages = @($availLangs) }

while ($true) {
  $lenBuf = Read-Exact $stdin 4
  if ($null -eq $lenBuf) { break }
  $len = [System.BitConverter]::ToInt32($lenBuf, 0)
  if ($len -le 0 -or $len -gt 16777216) { break }
  $payloadBuf = Read-Exact $stdin $len
  if ($null -eq $payloadBuf) { break }

  try {
    $req = ($utf8.GetString($payloadBuf) | ConvertFrom-Json)
  } catch {
    Write-Frame @{ id = 0; ok = $false; error = "INVALID_JSON" }
    continue
  }

  if ($req.cmd -eq "quit") { break }

  if ($req.cmd -eq "ping") {
    Write-Frame @{ id = $req.id; ok = $true; languages = @($availLangs) }
    continue
  }

  try {
    $eng = Get-Engine $req.lang
    if ($null -eq $eng) {
      Write-Frame @{ id = $req.id; ok = $false; error = "UNSUPPORTED_LANG" }
      continue
    }

    if (-not $req.filePath -or -not (Test-Path -LiteralPath $req.filePath -PathType Leaf)) {
      Write-Frame @{ id = $req.id; ok = $false; error = "FILE_NOT_FOUND" }
      continue
    }

    $fileStream = $null
    $winRtStream = $null
    try {
      $fileStream = [System.IO.File]::OpenRead($req.filePath)
      $winRtStream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($fileStream)
      $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($winRtStream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bitmap = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      try {
        $ocrResult = Await-WinRt ($eng.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        $lines = @()
        foreach ($line in $ocrResult.Lines) {
          $lines += $line.Text
        }
        Write-Frame @{
          id = $req.id
          ok = $true
          lang = $eng.RecognizerLanguage.LanguageTag
          text = ($lines -join "`n")
        }
      } finally {
        $bitmap.Dispose()
      }
    } finally {
      if ($winRtStream) { $winRtStream.Dispose() }
      if ($fileStream) { $fileStream.Dispose() }
    }
  } catch {
    $errMsg = if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { $_.Exception.Message }
    Write-Frame @{ id = $req.id; ok = $false; error = $errMsg }
  }
}
