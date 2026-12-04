param(
  [string]$OutDir = (Join-Path $env:TEMP "kotoba-dd-audit")
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

if (Test-Path $OutDir) {
  Remove-Item -Recurse -Force $OutDir
}
New-Item -ItemType Directory -Path $OutDir | Out-Null
New-Item -ItemType Directory -Path (Join-Path $OutDir "corpus") | Out-Null
New-Item -ItemType Directory -Path (Join-Path $OutDir "perturb") | Out-Null
New-Item -ItemType Directory -Path (Join-Path $OutDir "blank") | Out-Null

$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
  Where-Object { $_.MimeType -eq "image/jpeg" } | Select-Object -First 1

function Save-Jpeg {
  param(
    [System.Drawing.Bitmap]$Bitmap,
    [string]$Path,
    [long]$Quality
  )
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, $Quality)
  $Bitmap.Save($Path, $jpegCodec, $ep)
  $ep.Dispose()
}

function Render-TextBox {
  param(
    [string]$Text,
    [int]$Width,
    [int]$Height,
    [string]$FontName,
    [float]$FontSize,
    [System.Drawing.Color]$FgColor,
    [System.Drawing.Color]$BgColor,
    [float]$OffsetX = 20,
    [float]$OffsetY = 0,
    [System.Drawing.FontStyle]$FontStyle = [System.Drawing.FontStyle]::Regular,
    [System.Drawing.Text.TextRenderingHint]$Hint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  )
  $bmp = New-Object System.Drawing.Bitmap($Width, $Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.TextRenderingHint = $Hint
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear($BgColor)

  $font = New-Object System.Drawing.Font($FontName, $FontSize, $FontStyle, [System.Drawing.GraphicsUnit]::Pixel)
  $brush = New-Object System.Drawing.SolidBrush($FgColor)
  $size = $g.MeasureString($Text, $font)
  $y = if ($OffsetY -gt 0) { $OffsetY } else { [Math]::Max(4.0, ($Height - $size.Height) / 2.0) }
  $g.DrawString($Text, $font, $brush, [float]$OffsetX, [float]$y)

  $brush.Dispose()
  $font.Dispose()
  $g.Dispose()
  return $bmp
}

function Resize-Bitmap {
  param(
    [System.Drawing.Bitmap]$Src,
    [int]$NewW,
    [int]$NewH
  )
  $dst = New-Object System.Drawing.Bitmap($NewW, $NewH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($dst)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($Src, 0, 0, $NewW, $NewH)
  $g.Dispose()
  return $dst
}

function Crop-Or-Pad {
  param(
    [System.Drawing.Bitmap]$Src,
    [int]$Delta,
    [System.Drawing.Color]$BgColor
  )
  $newW = $Src.Width + (2 * $Delta)
  $newH = $Src.Height + (2 * $Delta)
  $dst = New-Object System.Drawing.Bitmap($newW, $newH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($dst)
  $g.Clear($BgColor)
  $g.DrawImage($Src, $Delta, $Delta, $Src.Width, $Src.Height)
  $g.Dispose()
  return $dst
}

# 44 distinct Japanese sentences (6-30 chars), including near-identical kana & 1-char pairs
$sentences = @(
  @{ id = "s01"; text = "きょうは行く"; note = "pair: small yo" },
  @{ id = "s02"; text = "きようは行く"; note = "pair: full yo" },
  @{ id = "s03"; text = "ひょうを見る"; note = "pair: small yo" },
  @{ id = "s04"; text = "ひようを見る"; note = "pair: full yo" },
  @{ id = "s05"; text = "まってください"; note = "pair: small tsu" },
  @{ id = "s06"; text = "まつてください"; note = "pair: full tsu" },
  @{ id = "s07"; text = "しゃしんを撮る"; note = "pair: small ya" },
  @{ id = "s08"; text = "しやしんを撮る"; note = "pair: full ya" },
  @{ id = "s09"; text = "今日は学校に行きます。"; note = "1-kanji diff A" },
  @{ id = "s10"; text = "今日は会社に行きます。"; note = "1-kanji diff B" },
  @{ id = "s11"; text = "明日は雨が降る予定です。"; note = "1-kanji diff A" },
  @{ id = "s12"; text = "明日は雪が降る予定です。"; note = "1-kanji diff B" },
  @{ id = "s13"; text = "その本を読んでください。"; note = "1-kana diff A" },
  @{ id = "s14"; text = "この本を読んでください。"; note = "1-kana diff B" },
  @{ id = "s15"; text = "駅の前で待っています。"; note = "1-kanji diff A" },
  @{ id = "s16"; text = "家の前で待っています。"; note = "1-kanji diff B" },
  @{ id = "s17"; text = "コーヒーを飲みました。"; note = "ending diff A" },
  @{ id = "s18"; text = "コーヒーを飲みません。"; note = "ending diff B" },
  @{ id = "s19"; text = "新しい靴を買いました。"; note = "1-kanji diff A" },
  @{ id = "s20"; text = "新しい服を買いました。"; note = "1-kanji diff B" },
  @{ id = "s21"; text = "おはようございます。"; note = "greeting" },
  @{ id = "s22"; text = "ありがとうございます。"; note = "thanks" },
  @{ id = "s23"; text = "すみません、もう一度お願いします。"; note = "polite request" },
  @{ id = "s24"; text = "次の角を右に曲がってください。"; note = "directions" },
  @{ id = "s25"; text = "このボタンを押すと保存されます。"; note = "UI instruction" },
  @{ id = "s26"; text = "データの読み込みに失敗しました。"; note = "error message" },
  @{ id = "s27"; text = "接続を確認してから再試行してください。"; note = "retry message" },
  @{ id = "s28"; text = "会議は午後三時から始まります。"; note = "schedule" },
  @{ id = "s29"; text = "昨日の夜はとても静かでした。"; note = "narrative" },
  @{ id = "s30"; text = "図書館で日本語の辞書を借りました。"; note = "daily life" },
  @{ id = "s31"; text = "窓を開けると涼しい風が入ってきた。"; note = "novel line" },
  @{ id = "s32"; text = "彼女は少し驚いた表情を見せた。"; note = "VN dialogue" },
  @{ id = "s33"; text = "ここから先へは進めません。"; note = "RPG message" },
  @{ id = "s34"; text = "古い鍵を手に入れました。"; note = "RPG item" },
  @{ id = "s35"; text = "体力が完全に回復した！"; note = "RPG status" },
  @{ id = "s36"; text = "メニュー画面に戻りますか？"; note = "UI confirm" },
  @{ id = "s37"; text = "設定を変更して再起動します。"; note = "settings" },
  @{ id = "s38"; text = "日本語の勉強は毎日続けています。"; note = "study" },
  @{ id = "s39"; text = "電車が遅れているようです。"; note = "commute" },
  @{ id = "s40"; text = "週末に友達と映画を観に行く。"; note = "weekend" },
  @{ id = "s41"; text = "空の色が少しずつ変わってきた。"; note = "scenery" },
  @{ id = "s42"; text = "約束の時間に間に合ってよかった。"; note = "relief" },
  @{ id = "s43"; text = "少し休憩してから再開しましょう。"; note = "work" },
  @{ id = "s44"; text = "お気をつけてお帰りください。"; note = "farewell" }
)

$themes = @(
  @{ id = "light"; fg = [System.Drawing.Color]::FromArgb(255, 26, 26, 26); bg = [System.Drawing.Color]::FromArgb(255, 255, 255, 255) },
  @{ id = "dark";  fg = [System.Drawing.Color]::FromArgb(255, 255, 255, 255); bg = [System.Drawing.Color]::FromArgb(255, 24, 26, 32) }
)
$fonts = @("Yu Gothic", "MS Gothic", "Meiryo")
$sizes = @(24, 32)
$boxW = 800
$boxH = 120

$corpusEntries = New-Object System.Collections.ArrayList
$perturbEntries = New-Object System.Collections.ArrayList
$blankEntries = New-Object System.Collections.ArrayList

# 1. Corpus: 12 groups x 44 sentences = 528 images
foreach ($theme in $themes) {
  foreach ($fontName in $fonts) {
    foreach ($fontSize in $sizes) {
      $fontKey = ($fontName -replace '\s+', '')
      $groupId = "${boxW}x${boxH}_${fontKey}_${fontSize}_$($theme.id)"
      foreach ($s in $sentences) {
        $rel = "corpus\${groupId}_$($s.id).png"
        $full = Join-Path $OutDir $rel
        $bmp = Render-TextBox -Text $s.text -Width $boxW -Height $boxH -FontName $fontName -FontSize $fontSize -FgColor $theme.fg -BgColor $theme.bg -OffsetX 24
        $bmp.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
        $bmp.Dispose()
        [void]$corpusEntries.Add(@{
          id = "${groupId}_$($s.id)"
          groupId = $groupId
          sentenceId = $s.id
          text = $s.text
          font = $fontName
          size = $fontSize
          theme = $theme.id
          width = $boxW
          height = $boxH
          path = $rel
        })
      }
    }
  }
}

# 2. Same-sentence perturbations: 8 diverse sentences x 2 themes (Yu Gothic 24 & Meiryo 32) = 16 bases x 9 perturbations = 144 pairs
$perturbSentenceIds = @("s01", "s05", "s09", "s13", "s23", "s26", "s31", "s38")
$perturbSpecs = @(
  @{ theme = $themes[0]; font = "Yu Gothic"; size = 24 },
  @{ theme = $themes[1]; font = "Meiryo";    size = 32 }
)
foreach ($spec in $perturbSpecs) {
  $fontKey = ($spec.font -replace '\s+', '')
  $groupId = "${boxW}x${boxH}_${fontKey}_$($spec.size)_$($spec.theme.id)"
  foreach ($sid in $perturbSentenceIds) {
    $s = $sentences | Where-Object { $_.id -eq $sid } | Select-Object -First 1
    $baseRel = "corpus\${groupId}_${sid}.png"
    $baseBmp = Render-TextBox -Text $s.text -Width $boxW -Height $boxH -FontName $spec.font -FontSize $spec.size -FgColor $spec.theme.fg -BgColor $spec.theme.bg -OffsetX 24

    # Shifts 1px, 2px, 3px, and (2px, 2px)
    $shiftCases = @(
      @{ kind = "shift_1px"; dx = 1; dy = 0 },
      @{ kind = "shift_2px"; dx = 2; dy = 0 },
      @{ kind = "shift_3px"; dx = 3; dy = 0 },
      @{ kind = "shift_2x2"; dx = 2; dy = 2 }
    )
    foreach ($sc in $shiftCases) {
      $rel = "perturb\${groupId}_${sid}_$($sc.kind).png"
      $full = Join-Path $OutDir $rel
      $shifted = New-Object System.Drawing.Bitmap($boxW, $boxH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      $g = [System.Drawing.Graphics]::FromImage($shifted)
      $g.Clear($spec.theme.bg)
      $g.DrawImage($baseBmp, $sc.dx, $sc.dy, $boxW, $boxH)
      $g.Dispose()
      $shifted.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
      $shifted.Dispose()
      [void]$perturbEntries.Add(@{
        baseId = "${groupId}_${sid}"
        basePath = $baseRel
        kind = $sc.kind
        text = $s.text
        path = $rel
        width = $boxW
        height = $boxH
      })
    }

    # Crop margin -2px (inward) and +2px (outward)
    foreach ($delta in @(-2, 2)) {
      $kind = if ($delta -lt 0) { "crop_in_2px" } else { "crop_out_2px" }
      $rel = "perturb\${groupId}_${sid}_${kind}.png"
      $full = Join-Path $OutDir $rel
      $mod = Crop-Or-Pad -Src $baseBmp -Delta $delta -BgColor $spec.theme.bg
      $w = $mod.Width; $h = $mod.Height
      $mod.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
      $mod.Dispose()
      [void]$perturbEntries.Add(@{
        baseId = "${groupId}_${sid}"
        basePath = $baseRel
        kind = $kind
        text = $s.text
        path = $rel
        width = $w
        height = $h
      })
    }

    # Rescale -2% and +2%
    foreach ($scale in @(0.98, 1.02)) {
      $kind = if ($scale -lt 1.0) { "rescale_98pct" } else { "rescale_102pct" }
      $newW = [int][Math]::Round($boxW * $scale)
      $newH = [int][Math]::Round($boxH * $scale)
      $rel = "perturb\${groupId}_${sid}_${kind}.png"
      $full = Join-Path $OutDir $rel
      $mod = Resize-Bitmap -Src $baseBmp -NewW $newW -NewH $newH
      $mod.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
      $mod.Dispose()
      [void]$perturbEntries.Add(@{
        baseId = "${groupId}_${sid}"
        basePath = $baseRel
        kind = $kind
        text = $s.text
        path = $rel
        width = $newW
        height = $newH
      })
    }

    # JPEG q80 re-encode
    $jpegRel = "perturb\${groupId}_${sid}_jpeg_q80.jpg"
    $jpegFull = Join-Path $OutDir $jpegRel
    Save-Jpeg -Bitmap $baseBmp -Path $jpegFull -Quality 80
    [void]$perturbEntries.Add(@{
      baseId = "${groupId}_${sid}"
      basePath = $baseRel
      kind = "jpeg_q80"
      text = $s.text
      path = $jpegRel
      width = $boxW
      height = $boxH
    })

    $baseBmp.Dispose()
  }
}

# 3. Blank Guard Corpus: 12 must-ACCEPT + 8 must-REJECT
function Add-BlankCase {
  param([string]$Id, [string]$Expected, [string]$Desc, [string]$Rel, [int]$W, [int]$H)
  [void]$blankEntries.Add(@{
    id = $Id
    expected = $Expected
    description = $Desc
    path = $Rel
    width = $W
    height = $H
  })
}

# must-ACCEPT cases
$acceptDefs = @(
  @{ id = "accept_thin_12px"; desc = "12px thin Yu Gothic Light dark-on-white"; text = "きょうは学校に行きます。"; w = 600; h = 90; font = "Yu Gothic Light"; size = 12; fg = @(26,26,26); bg = @(255,255,255); x = 20 },
  @{ id = "accept_thin_14px"; desc = "14px thin Yu Gothic Light dark-on-white"; text = "明日は雨が降る予定です。"; w = 600; h = 90; font = "Yu Gothic Light"; size = 14; fg = @(26,26,26); bg = @(255,255,255); x = 20 },
  @{ id = "accept_lightgray_b0"; desc = "Light-gray (#B0B0B0) text on white, 18px"; text = "設定を確認してください"; w = 600; h = 90; font = "Yu Gothic"; size = 18; fg = @(176,176,176); bg = @(255,255,255); x = 20 },
  @{ id = "accept_lightgray_c8"; desc = "Very light-gray (#C8C8C8) text on white, 16px"; text = "補足テキストです"; w = 600; h = 90; font = "Yu Gothic"; size = 16; fg = @(200,200,200); bg = @(255,255,255); x = 20 },
  @{ id = "accept_single_char_wide"; desc = "Single character 'あ' (24px) in wide 800x120 box"; text = "あ"; w = 800; h = 120; font = "Meiryo"; size = 24; fg = @(20,20,20); bg = @(255,255,255); x = 380 },
  @{ id = "accept_single_kanji"; desc = "Single kanji '駅' (24px) in 400x120 box"; text = "駅"; w = 400; h = 120; font = "Meiryo"; size = 24; fg = @(20,20,20); bg = @(255,255,255); x = 180 },
  @{ id = "accept_subtitle_strip"; desc = "One-line subtitle strip 900x48 dark banner"; text = "ここは静かな森の入り口です。"; w = 900; h = 48; font = "Meiryo"; size = 20; fg = @(245,245,245); bg = @(20,20,24); x = 180 },
  @{ id = "accept_dark_thin_14px"; desc = "Dark mode thin 14px Yu Gothic Light"; text = "接続を確認してから再試行してください。"; w = 600; h = 90; font = "Yu Gothic Light"; size = 14; fg = @(208,208,208); bg = @(24,26,32); x = 20 },
  @{ id = "accept_aa_small_12px"; desc = "Anti-aliased small 12px Meiryo text"; text = "日本語の文字認識テスト"; w = 600; h = 90; font = "Meiryo"; size = 12; fg = @(40,40,40); bg = @(250,250,250); x = 20 },
  @{ id = "accept_short_corner"; desc = "Short 2-char word 'はい' (16px) at corner of 600x120"; text = "はい"; w = 600; h = 120; font = "Yu Gothic"; size = 16; fg = @(30,30,30); bg = @(255,255,255); x = 16 },
  @{ id = "accept_dark_low_contrast"; desc = "Low-contrast dark mode (#606474 on #20222A, 16px)"; text = "システムメッセージ"; w = 600; h = 90; font = "Yu Gothic"; size = 16; fg = @(96,100,116); bg = @(32,34,42); x = 20 },
  @{ id = "accept_tiny_kana_punct"; desc = "Thin 12px kana with punctuation"; text = "きょう、行く。"; w = 600; h = 90; font = "Meiryo"; size = 12; fg = @(32,32,32); bg = @(255,255,255); x = 20 }
)

foreach ($ad in $acceptDefs) {
  $rel = "blank\$($ad.id).png"
  $full = Join-Path $OutDir $rel
  $fg = [System.Drawing.Color]::FromArgb(255, $ad.fg[0], $ad.fg[1], $ad.fg[2])
  $bg = [System.Drawing.Color]::FromArgb(255, $ad.bg[0], $ad.bg[1], $ad.bg[2])
  $bmp = Render-TextBox -Text $ad.text -Width $ad.w -Height $ad.h -FontName $ad.font -FontSize $ad.size -FgColor $fg -BgColor $bg -OffsetX $ad.x -Hint ([System.Drawing.Text.TextRenderingHint]::AntiAlias)
  $bmp.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Add-BlankCase -Id $ad.id -Expected "ACCEPT" -Desc $ad.desc -Rel $rel -W $ad.w -H $ad.h
}

# must-REJECT cases
$solids = @(
  @{ id = "reject_pure_white"; desc = "Pure white (#FFFFFF)"; c = @(255,255,255) },
  @{ id = "reject_pure_black"; desc = "Pure black (#000000)"; c = @(0,0,0) },
  @{ id = "reject_solid_gray"; desc = "Solid mid-gray (#808080)"; c = @(128,128,128) },
  @{ id = "reject_solid_blue"; desc = "Solid dark blue panel (#2B3A55)"; c = @(43,58,85) }
)
foreach ($sd in $solids) {
  $rel = "blank\$($sd.id).png"
  $full = Join-Path $OutDir $rel
  $bmp = New-Object System.Drawing.Bitmap(600, 120, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::FromArgb(255, $sd.c[0], $sd.c[1], $sd.c[2]))
  $g.Dispose()
  $bmp.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Add-BlankCase -Id $sd.id -Expected "REJECT" -Desc $sd.desc -Rel $rel -W 600 -H 120
}

# Soft gradients (light & dark)
$grads = @(
  @{ id = "reject_soft_grad_light"; desc = "Soft light gradient (#F2F4F8 -> #DCE2EE)"; c1 = @(242,244,248); c2 = @(220,226,238) },
  @{ id = "reject_soft_grad_dark";  desc = "Soft dark gradient (#181A20 -> #2C3242)";  c1 = @(24,26,32);    c2 = @(44,50,66) }
)
foreach ($gd in $grads) {
  $rel = "blank\$($gd.id).png"
  $full = Join-Path $OutDir $rel
  $bmp = New-Object System.Drawing.Bitmap(600, 120, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $rect = New-Object System.Drawing.Rectangle(0, 0, 600, 120)
  $br = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.Color]::FromArgb(255, $gd.c1[0], $gd.c1[1], $gd.c1[2]),
    [System.Drawing.Color]::FromArgb(255, $gd.c2[0], $gd.c2[1], $gd.c2[2]),
    0.0
  )
  $g.FillRectangle($br, $rect)
  $br.Dispose()
  $g.Dispose()
  $bmp.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Add-BlankCase -Id $gd.id -Expected "REJECT" -Desc $gd.desc -Rel $rel -W 600 -H 120
}

# Flat JPEG q70 (near-flat solid with minor +/-1 compression/dither noise)
$relJpg = "blank\reject_flat_jpeg_q70.jpg"
$fullJpg = Join-Path $OutDir $relJpg
$bmpJpg = New-Object System.Drawing.Bitmap(600, 120, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$gJpg = [System.Drawing.Graphics]::FromImage($bmpJpg)
$gJpg.Clear([System.Drawing.Color]::FromArgb(255, 216, 220, 228))
$gJpg.Dispose()
for ($py = 0; $py -lt 120; $py += 8) {
  for ($px = 0; $px -lt 600; $px += 8) {
    $d = if ((($px + $py) % 16) -eq 0) { 1 } else { -1 }
    $bmpJpg.SetPixel($px, $py, [System.Drawing.Color]::FromArgb(255, 216 + $d, 220 + $d, 228 + $d))
  }
}
Save-Jpeg -Bitmap $bmpJpg -Path $fullJpg -Quality 70
$bmpJpg.Dispose()
Add-BlankCase -Id "reject_flat_jpeg_q70" -Expected "REJECT" -Desc "Flat near-solid image saved at JPEG q70" -Rel $relJpg -W 600 -H 120

# 1 px border only
$relBorder = "blank\reject_border_1px.png"
$fullBorder = Join-Path $OutDir $relBorder
$bmpBorder = New-Object System.Drawing.Bitmap(600, 120, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$gBorder = [System.Drawing.Graphics]::FromImage($bmpBorder)
$gBorder.Clear([System.Drawing.Color]::White)
$pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 180, 180, 180), 1)
$gBorder.DrawRectangle($pen, 0, 0, 599, 119)
$pen.Dispose()
$gBorder.Dispose()
$bmpBorder.Save($fullBorder, [System.Drawing.Imaging.ImageFormat]::Png)
$bmpBorder.Dispose()
Add-BlankCase -Id "reject_border_1px" -Expected "REJECT" -Desc "Pure white box with 1px gray outer border only" -Rel $relBorder -W 600 -H 120

$manifest = @{
  generatedAt = (Get-Date).ToString("o")
  outDir = $OutDir
  sentenceCount = $sentences.Count
  corpus = $corpusEntries
  perturbations = $perturbEntries
  blankGuard = $blankEntries
}

$manifestPath = Join-Path $OutDir "manifest.json"
$manifestJson = $manifest | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($manifestPath, $manifestJson, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "Generated $($corpusEntries.Count) corpus, $($perturbEntries.Count) perturbations, $($blankEntries.Count) blank cases -> $OutDir"
