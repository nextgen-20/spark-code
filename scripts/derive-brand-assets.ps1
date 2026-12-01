Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = 'Stop'
$brandDir = Join-Path $PSScriptRoot '..\assets\brand'
$brandDir = [IO.Path]::GetFullPath($brandDir)
$sourcePath = Join-Path $brandDir 'spark-code-source.png'
$source = [Drawing.Bitmap]::new($sourcePath)

function New-CleanCrop([Drawing.Bitmap]$Image, [int]$X, [int]$Y, [int]$Width, [int]$Height) {
    $crop = [Drawing.Bitmap]::new($Width, $Height, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [Drawing.Graphics]::FromImage($crop)
    $graphics.CompositingMode = [Drawing.Drawing2D.CompositingMode]::SourceCopy
    $graphics.DrawImage($Image, [Drawing.Rectangle]::new(0,0,$Width,$Height), [Drawing.Rectangle]::new($X,$Y,$Width,$Height), [Drawing.GraphicsUnit]::Pixel)
    $graphics.Dispose()
    for ($py=0; $py -lt $Height; $py++) {
        for ($px=0; $px -lt $Width; $px++) {
            $pixel = $crop.GetPixel($px,$py)
            $peak = [Math]::Max($pixel.R, [Math]::Max($pixel.G, $pixel.B))
            # Key the flat black background to alpha while retaining a restrained edge glow.
            $alpha = [int][Math]::Max(0.0,[Math]::Min(255.0,(($peak - 30) / 68.0) * 255.0))
            if ($alpha -lt 10) { $alpha = 0 }
            $crop.SetPixel($px,$py,[Drawing.Color]::FromArgb($alpha,$pixel.R,$pixel.G,$pixel.B))
        }
    }
    return $crop
}

function Save-Contained([Drawing.Bitmap]$Image, [int]$Size, [string]$OutPath, [int]$Padding=22) {
    $canvas = [Drawing.Bitmap]::new($Size,$Size,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [Drawing.Graphics]::FromImage($canvas)
    $graphics.Clear([Drawing.Color]::Transparent)
    $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::HighQuality
    $max = $Size - ($Padding * 2)
    $scale = [Math]::Min($max / $Image.Width, $max / $Image.Height)
    $w = [int][Math]::Round($Image.Width * $scale)
    $h = [int][Math]::Round($Image.Height * $scale)
    $x = [int][Math]::Floor(($Size - $w) / 2)
    $y = [int][Math]::Floor(($Size - $h) / 2)
    $graphics.DrawImage($Image,[Drawing.Rectangle]::new($x,$y,$w,$h))
    $graphics.Dispose()
    $canvas.Save($OutPath,[Drawing.Imaging.ImageFormat]::Png)
    $canvas.Dispose()
}

$mark = New-CleanCrop $source 196 291 303 390
$wordmark = New-CleanCrop $source 205 295 1208 376
$wordmark.Save((Join-Path $brandDir 'spark-code-wordmark.png'),[Drawing.Imaging.ImageFormat]::Png)
Save-Contained $mark 512 (Join-Path $brandDir 'spark-mark-512.png') 28
foreach ($size in @(16,24,32,48,64,128,256)) {
    Save-Contained $mark $size (Join-Path $brandDir "spark-mark-$size.png") ([Math]::Max(1,[int]($size * 0.055)))
}

# Windows ICO container with transparent PNG image entries at standard shell sizes.
$sizes = @(16,24,32,48,64,128,256)
$images = @()
foreach ($size in $sizes) {
    $bitmap = [Drawing.Bitmap]::new((Join-Path $brandDir "spark-mark-$size.png"))
    $stream = [IO.MemoryStream]::new()
    $bitmap.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
    $images += ,$stream.ToArray()
    $stream.Dispose(); $bitmap.Dispose()
}
$icoPath = Join-Path $brandDir 'spark-code.ico'
$writer = [IO.BinaryWriter]::new([IO.File]::Create($icoPath))
$writer.Write([UInt16]0); $writer.Write([UInt16]1); $writer.Write([UInt16]$sizes.Count)
$offset = 6 + (16 * $sizes.Count)
for ($i=0; $i -lt $sizes.Count; $i++) {
    $size = $sizes[$i]; $payload = $images[$i]
    $writer.Write([byte]$(if($size -eq 256){0}else{$size})); $writer.Write([byte]$(if($size -eq 256){0}else{$size}))
    $writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([UInt16]1); $writer.Write([UInt16]32)
    $writer.Write([UInt32]$payload.Length); $writer.Write([UInt32]$offset)
    $offset += $payload.Length
}
foreach ($payload in $images) { $writer.Write($payload) }
$writer.Dispose(); $mark.Dispose(); $wordmark.Dispose(); $source.Dispose()
 $siteBrandDir = Join-Path $brandDir '..\..\website\assets\brand'
New-Item -ItemType Directory -Force $siteBrandDir | Out-Null
Copy-Item (Join-Path $brandDir 'spark-code-wordmark.png') $siteBrandDir -Force
foreach ($size in @(16,32,48,128,256)) { Copy-Item (Join-Path $brandDir "spark-mark-$size.png") (Join-Path $siteBrandDir "favicon-$size.png") -Force }
$publicBrandDir = Join-Path $brandDir '..\..\public\brand'
New-Item -ItemType Directory -Force $publicBrandDir | Out-Null
Copy-Item (Join-Path $brandDir 'spark-mark-32.png') (Join-Path $publicBrandDir 'spark-mark-32.png') -Force
Write-Output "Generated Spark Code transparent logo assets in $brandDir"
