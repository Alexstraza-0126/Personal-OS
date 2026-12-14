Add-Type -AssemblyName System.Drawing

$size = 512
$bitmap = New-Object System.Drawing.Bitmap($size, $size)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.Clear([System.Drawing.Color]::Transparent)

function New-RoundedPath([float]$x, [float]$y, [float]$width, [float]$height, [float]$radius) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $diameter = $radius * 2
  $path.AddArc($x, $y, $diameter, $diameter, 180, 90)
  $path.AddArc($x + $width - $diameter, $y, $diameter, $diameter, 270, 90)
  $path.AddArc($x + $width - $diameter, $y + $height - $diameter, $diameter, $diameter, 0, 90)
  $path.AddArc($x, $y + $height - $diameter, $diameter, $diameter, 90, 90)
  $path.CloseFigure()
  return $path
}

$background = New-RoundedPath 0 0 512 512 116
$gradient = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  (New-Object System.Drawing.Point 60, 42),
  (New-Object System.Drawing.Point 452, 470),
  ([System.Drawing.Color]::FromArgb(255, 255, 138, 112)),
  ([System.Drawing.Color]::FromArgb(255, 217, 78, 66))
)
$graphics.FillPath($gradient, $background)

$paper = New-RoundedPath 112 111 288 282 55
$graphics.FillPath([System.Drawing.Brushes]::White, $paper)
$header = New-RoundedPath 112 111 288 86 55
$ink = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 30, 42, 45))
$graphics.FillPath($ink, $header)
$graphics.FillRectangle($ink, 112, 166, 288, 31)

$ringPen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, 26)
$ringPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$ringPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$graphics.DrawLine($ringPen, 189, 92, 189, 143)
$graphics.DrawLine($ringPen, 323, 92, 323, 143)

$checkPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 237, 107, 85), 32)
$checkPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$checkPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$checkPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
$checkPoints = [System.Drawing.Point[]]@(
  (New-Object System.Drawing.Point 180, 267),
  (New-Object System.Drawing.Point 230, 315),
  (New-Object System.Drawing.Point 337, 220)
)
$graphics.DrawLines($checkPen, $checkPoints)

$output = Join-Path $PSScriptRoot 'icon.png'
$bitmap.Save($output, [System.Drawing.Imaging.ImageFormat]::Png)

$checkPen.Dispose()
$ringPen.Dispose()
$ink.Dispose()
$gradient.Dispose()
$paper.Dispose()
$header.Dispose()
$background.Dispose()
$graphics.Dispose()
$bitmap.Dispose()

Write-Output $output
