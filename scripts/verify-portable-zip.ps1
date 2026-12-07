[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$SourceDirectory,

  [Parameter(Mandatory = $true)]
  [string]$ZipPath,

  [switch]$Create
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$requiredEntries = @(
  'GitHub Memory Explorer.exe',
  'resources/app.asar',
  'resources/baseline-v2.json',
  'README-RU.md',
  'THIRD_PARTY_NOTICES.txt'
  'LICENSE.electron.txt'
  'LICENSES.chromium.html'
)

function Get-StreamSha256 {
  param([Parameter(Mandatory = $true)][System.IO.Stream]$Stream)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = $sha.ComputeHash($Stream)
    return ([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
  }
  finally {
    $sha.Dispose()
  }
}

function Get-FileSha256 {
  param([Parameter(Mandatory = $true)][string]$LiteralPath)
  $stream = [System.IO.File]::OpenRead($LiteralPath)
  try {
    return Get-StreamSha256 -Stream $stream
  }
  finally {
    $stream.Dispose()
  }
}

function Assert-PortableZip {
  param(
    [Parameter(Mandatory = $true)][string]$Source,
    [Parameter(Mandatory = $true)][string]$ArchivePath
  )

  $sourceFiles = @(Get-ChildItem -LiteralPath $Source -Recurse -File -Force)
  $sourceEntries = [System.Collections.Generic.Dictionary[string, string]]::new([System.StringComparer]::Ordinal)
  foreach ($file in $sourceFiles) {
    $relative = [System.IO.Path]::GetRelativePath($Source, $file.FullName).Replace('\', '/')
    if (-not $sourceEntries.TryAdd($relative, $file.FullName)) {
      throw "Duplicate source entry: $relative"
    }
  }

  $archive = [System.IO.Compression.ZipFile]::OpenRead($ArchivePath)
  try {
    [System.IO.Compression.ZipArchive]$typedArchive = $archive
    $zipEntries = [System.Collections.Generic.Dictionary[string, System.IO.Compression.ZipArchiveEntry]]::new([System.StringComparer]::Ordinal)
    foreach ($entry in $typedArchive.Entries) {
      if ([string]::IsNullOrEmpty($entry.Name)) { continue }
      $relative = $entry.FullName.Replace('\', '/')
      if (-not $zipEntries.TryAdd($relative, $entry)) {
        throw "Duplicate ZIP entry: $relative"
      }
    }

    $sourceInventory = @($sourceEntries.Keys | Sort-Object)
    $zipInventory = @($zipEntries.Keys | Sort-Object)
    if (($sourceInventory.Count -ne $zipInventory.Count) -or
      (($sourceInventory -join "`n") -cne ($zipInventory -join "`n"))) {
      throw 'Portable ZIP inventory does not exactly match win-unpacked.'
    }

    foreach ($relative in $requiredEntries) {
      if (-not $sourceEntries.ContainsKey($relative)) {
        throw "Required source entry is missing: $relative"
      }
      if (-not $zipEntries.ContainsKey($relative)) {
        throw "Required ZIP entry is missing: $relative"
      }
      $sourceHash = Get-FileSha256 -LiteralPath $sourceEntries[$relative]
      $zipStream = $zipEntries[$relative].Open()
      try {
        $zipHash = Get-StreamSha256 -Stream $zipStream
      }
      finally {
        $zipStream.Dispose()
      }
      if ($sourceHash -cne $zipHash) {
        throw "Portable ZIP content mismatch: $relative"
      }
    }
  }
  finally {
    $archive.Dispose()
  }
}

$sourceFull = [System.IO.Path]::GetFullPath($SourceDirectory)
$zipFull = [System.IO.Path]::GetFullPath($ZipPath)
if (-not (Test-Path -LiteralPath $sourceFull -PathType Container)) {
  throw "Portable source directory does not exist: $sourceFull"
}

$temporaryZip = $null
try {
  if ($Create) {
    $destinationDirectory = [System.IO.Path]::GetDirectoryName($zipFull)
    [void](New-Item -ItemType Directory -Path $destinationDirectory -Force)
    $temporaryZip = Join-Path $destinationDirectory ('.portable-' + [guid]::NewGuid().ToString('N') + '.zip')
    Compress-Archive -Path (Join-Path $sourceFull '*') -DestinationPath $temporaryZip -CompressionLevel Optimal
    Assert-PortableZip -Source $sourceFull -ArchivePath $temporaryZip
    if (Test-Path -LiteralPath $zipFull -PathType Leaf) {
      Remove-Item -LiteralPath $zipFull -Force
    }
    Move-Item -LiteralPath $temporaryZip -Destination $zipFull
    $temporaryZip = $null
  }
  else {
    if (-not (Test-Path -LiteralPath $zipFull -PathType Leaf)) {
      throw "Portable ZIP does not exist: $zipFull"
    }
    Assert-PortableZip -Source $sourceFull -ArchivePath $zipFull
  }
  Write-Output 'PORTABLE ZIP VERIFY PASS'
}
finally {
  if ($null -ne $temporaryZip -and (Test-Path -LiteralPath $temporaryZip -PathType Leaf)) {
    Remove-Item -LiteralPath $temporaryZip -Force
  }
}
