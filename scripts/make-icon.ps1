# Generates electron/icons/icon.png (256x256) and electron/icons/icon.ico
# (16..256, 32-bit) for the Kotoba desktop app. Uses only built-in .NET (System.Drawing).
# Usage: powershell -ExecutionPolicy Bypass -File scripts/make-icon.ps1
Add-Type -AssemblyName System.Drawing

$outDir = Join-Path $PSScriptRoot "..\electron\icons"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

function New-KotobaBitmap([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.Clear([System.Drawing.Color]::Transparent)

  # Rounded square with navy gradient
  $r = [single]($size * 0.22)
  $rect = New-Object System.Drawing.RectangleF(0, 0, ($size - 1), ($size - 1))
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc($rect.X, $rect.Y, $r, $r, 180, 90)
  $path.AddArc($rect.Right - $r, $rect.Y, $r, $r, 270, 90)
  $path.AddArc($rect.Right - $r, $rect.Bottom - $r, $r, $r, 0, 90)
  $path.AddArc($rect.X, $rect.Bottom - $r, $r, $r, 90, 90)
  $path.CloseFigure()
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect,
    [System.Drawing.Color]::FromArgb(255, 30, 58, 138),
    [System.Drawing.Color]::FromArgb(255, 59, 130, 246), 45.0)
  $g.FillPath($brush, $path)

  # Kanji 言 (from 言葉 "kotoba")
  $fontName = "Yu Gothic UI"
  if (-not ([System.Drawing.FontFamily]::Families | Where-Object { $_.Name -eq $fontName })) { $fontName = "Meiryo" }
  $font = New-Object System.Drawing.Font($fontName, [single]($size * 0.58), [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $sf = New-Object System.Drawing.StringFormat
  $sf.Alignment = [System.Drawing.StringAlignment]::Center
  $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
  $textRect = New-Object System.Drawing.RectangleF(0, ($size * 0.02), $size, $size)
  $g.DrawString([string][char]0x8A00, $font, [System.Drawing.Brushes]::White, $textRect, $sf)

  # Small vermilion accent dot
  if ($size -ge 32) {
    $d = [single]($size * 0.13)
    $accent = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 239, 68, 68))
    $g.FillEllipse($accent, ($size * 0.76), ($size * 0.10), $d, $d)
  }
  $g.Dispose()
  return $bmp
}

function Get-PngBytes($bmp) {
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  return ,$ms.ToArray()
}

# Classic 32-bit DIB icon entry (BITMAPINFOHEADER + bottom-up BGRA + AND mask)
function Get-DibBytes($bmp) {
  $w = $bmp.Width; $h = $bmp.Height
  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  $bw.Write([int]40); $bw.Write([int]$w); $bw.Write([int]($h * 2))
  $bw.Write([int16]1); $bw.Write([int16]32); $bw.Write([int]0)
  $maskRow = [int]([math]::Ceiling($w / 32.0) * 4)
  $bw.Write([int]($w * $h * 4 + $maskRow * $h))
  $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0)
  for ($y = $h - 1; $y -ge 0; $y--) {
    for ($x = 0; $x -lt $w; $x++) {
      $c = $bmp.GetPixel($x, $y)
      $bw.Write([byte]$c.B); $bw.Write([byte]$c.G); $bw.Write([byte]$c.R); $bw.Write([byte]$c.A)
    }
  }
  $zeros = New-Object byte[] ($maskRow * $h)
  $bw.Write($zeros)
  $bw.Flush()
  return ,$ms.ToArray()
}

$sizes = 16, 24, 32, 48, 64, 128, 256
$images = @()
foreach ($s in $sizes) {
  $bmp = New-KotobaBitmap $s
  if ($s -eq 256) {
    $bmp.Save((Join-Path $outDir "icon.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    $images += ,@($s, (Get-PngBytes $bmp))
  } else {
    $images += ,@($s, (Get-DibBytes $bmp))
  }
  $bmp.Dispose()
}

# Write ICO container
$ico = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter($ico)
$w.Write([int16]0); $w.Write([int16]1); $w.Write([int16]$images.Count)
$offset = 6 + 16 * $images.Count
foreach ($img in $images) {
  $s = $img[0]; $data = $img[1]
  $dim = if ($s -ge 256) { 0 } else { $s }
  $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([int16]1); $w.Write([int16]32)
  $w.Write([int]$data.Length); $w.Write([int]$offset)
  $offset += $data.Length
}
foreach ($img in $images) { $w.Write([byte[]]$img[1]) }
$w.Flush()
[System.IO.File]::WriteAllBytes((Join-Path $outDir "icon.ico"), $ico.ToArray())
Write-Output "Wrote $(Join-Path $outDir 'icon.png') and icon.ico ($($images.Count) sizes)"
