param(
  [Parameter(Mandatory=$true)][string]$Directory,
  [int]$Maximum = 0
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Await-Result($Operation, [Type]$ResultType) {
  $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  $task.Wait()
  return $task.Result
}
$language = New-Object Windows.Globalization.Language('es-MX')
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
if ($null -eq $engine) { throw 'OCR de español no disponible; no se instalará automáticamente' }
$resolved = (Resolve-Path -LiteralPath $Directory).Path
$manifest = Get-Content -LiteralPath (Join-Path $resolved 'documents.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$processed = 0
foreach ($document in $manifest.documents) {
  foreach ($page in $document.pages) {
    $image = Join-Path $resolved $page.image
    $output = [IO.Path]::ChangeExtension($image, '.ocr.json')
    $imageHash = (Get-FileHash -LiteralPath $image -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($imageHash -ne $page.imageSha256) { throw 'La imagen OCR cambió respecto al manifiesto' }
    if (Test-Path -LiteralPath $output) {
      $cached = Get-Content -LiteralPath $output -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($cached.imageSha256 -eq $imageHash -and $cached.brand -eq $document.brand -and $cached.page -eq $page.page) { continue }
      throw 'La caché OCR no acredita la imagen actual. Usar un directorio nuevo; no se sobrescribe'
    }
    $file = Await-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($image)) ([Windows.Storage.StorageFile])
    $stream = Await-Result ($file.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    try {
      $decoder = Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bitmap = Await-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      try {
        if ($bitmap.PixelWidth -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension -or $bitmap.PixelHeight -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension) { throw 'Imagen superior al límite OCR' }
        $result = Await-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        $lines = @($result.Lines | ForEach-Object {
          [ordered]@{ text=$_.Text; words=@($_.Words | ForEach-Object {
            $r=$_.BoundingRect
            [ordered]@{ text=$_.Text; x=$r.X; y=$r.Y; width=$r.Width; height=$r.Height }
          }) }
        })
        [ordered]@{ brand=$document.brand; page=$page.page; imageSha256=$imageHash; width=$bitmap.PixelWidth; height=$bitmap.PixelHeight; engine='Windows.Media.Ocr es-MX'; lines=$lines; verified=$false } |
          ConvertTo-Json -Depth 7 | Set-Content -LiteralPath $output -Encoding UTF8
      } finally { $bitmap.Dispose() }
    } finally { $stream.Dispose() }
    $processed++
    [ordered]@{brand=$document.brand;page=$page.page;ocrCompleted=$true;visuallyVerified=$false} | ConvertTo-Json -Compress
    if ($Maximum -gt 0 -and $processed -ge $Maximum) { return }
  }
}
