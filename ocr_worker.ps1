$ErrorActionPreference = 'Stop'

# Ensure clean UTF-8 without BOM over stdin/stdout pipes
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8NoBom
[Console]::OutputEncoding = $utf8NoBom
$OutputEncoding = $utf8NoBom

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and
    $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await-WinRT {
    param($WinRtTask, [Type]$ResultType)
    $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
}

function Get-AvailableLanguages {
    $langs = @()
    foreach ($lang in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
        $langs += @{
            tag = $lang.LanguageTag
            name = $lang.DisplayName
        }
    }
    return $langs
}

$engineCache = @{}

function Get-OcrEngine {
    param([string]$LanguageTag)
    $key = if ([string]::IsNullOrWhiteSpace($LanguageTag) -or $LanguageTag -eq 'auto') { '__auto__' } else { $LanguageTag }
    if ($engineCache.ContainsKey($key)) {
        return $engineCache[$key]
    }
    $engine = $null
    if ($key -eq '__auto__') {
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    } else {
        $lang = New-Object Windows.Globalization.Language($LanguageTag)
        if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) {
            $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
        }
    }
    if ($null -eq $engine) {
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    }
    if ($null -eq $engine) {
        $avail = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
        if ($avail.Count -gt 0) {
            $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($avail[0])
        }
    }
    if ($null -ne $engine) {
        $engineCache[$key] = $engine
    }
    return $engine
}

function Invoke-OcrFile {
    param([string]$Path, [string]$LanguageTag)

    $engine = Get-OcrEngine -LanguageTag $LanguageTag
    if ($null -eq $engine) {
        return @{ ok = $false; error = 'No Windows OCR language pack available on this system.' }
    }

    $stream = $null
    $bitmap = $null
    try {
        $file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
        $stream = Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $ocr = Await-WinRT ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

        $lines = @()
        foreach ($line in $ocr.Lines) {
            $words = @()
            $minX = [double]::MaxValue
            $minY = [double]::MaxValue
            $maxX = 0.0
            $maxY = 0.0
            foreach ($word in $line.Words) {
                $r = $word.BoundingRect
                if ($r.X -lt $minX) { $minX = $r.X }
                if ($r.Y -lt $minY) { $minY = $r.Y }
                if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
                if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
                $words += @{
                    text = $word.Text
                    x = [math]::Round($r.X, 2)
                    y = [math]::Round($r.Y, 2)
                    w = [math]::Round($r.Width, 2)
                    h = [math]::Round($r.Height, 2)
                }
            }
            if ($words.Count -eq 0) {
                $minX = 0; $minY = 0
            }
            $lines += @{
                text = $line.Text
                bbox = @{
                    x = [math]::Round($minX, 2)
                    y = [math]::Round($minY, 2)
                    w = [math]::Round([math]::Max(0, $maxX - $minX), 2)
                    h = [math]::Round([math]::Max(0, $maxY - $minY), 2)
                }
                words = $words
            }
        }

        return @{
            ok = $true
            text = ($lines | ForEach-Object { $_.text }) -join "`n"
            raw_text = $ocr.Text
            text_angle = if ($null -ne $ocr.TextAngle) { [math]::Round([double]$ocr.TextAngle, 2) } else { 0.0 }
            language = $engine.RecognizerLanguage.LanguageTag
            lines = $lines
        }
    } finally {
        if ($null -ne $bitmap) { $bitmap.Dispose() }
        if ($null -ne $stream) { $stream.Dispose() }
    }
}

# Signal readiness with metadata
$ready = @{
    ready = $true
    max_dimension = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
    languages = @(Get-AvailableLanguages)
} | ConvertTo-Json -Compress -Depth 4
[Console]::Out.WriteLine($ready)
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $trimmed = $line.Trim()
    if ([string]::IsNullOrEmpty($trimmed)) { continue }

    try {
        $req = $trimmed | ConvertFrom-Json
        if ($req.cmd -eq 'ping') {
            $resp = @{ ok = $true; pong = $true }
        } elseif ($req.cmd -eq 'ocr') {
            $resp = Invoke-OcrFile -Path $req.path -LanguageTag $req.language
        } else {
            $resp = @{ ok = $false; error = "Unknown command: $($req.cmd)" }
        }
    } catch {
        $resp = @{ ok = $false; error = $_.Exception.Message }
    }

    $json = $resp | ConvertTo-Json -Compress -Depth 6
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}
