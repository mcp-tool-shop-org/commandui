#Requires -Version 7
# Tauri reads RUSTFLAGS when preparing Cargo. Preserve encoded flags for paths with spaces.
$ErrorActionPreference = 'Stop'
if (-not $env:USERPROFILE) { throw 'USERPROFILE is not set' }
$roots = @($env:USERPROFILE, $env:CARGO_HOME, $env:RUSTUP_HOME, (Split-Path $PSScriptRoot -Parent))
$flags = foreach ($prefix in ($roots | Where-Object { $_ } | Sort-Object -Unique)) {
    foreach ($path in @($prefix, ('\\?\' + $prefix), $prefix.Replace('\', '/'))) {
        "--remap-path-prefix=$path=/src"
    }
}
$existing = if ($env:CARGO_ENCODED_RUSTFLAGS) {
    $env:CARGO_ENCODED_RUSTFLAGS -split [char]31
} elseif ($env:RUSTFLAGS) {
    $env:RUSTFLAGS -split ' ' | Where-Object { $_ }
}
$allFlags = @(@($existing) + $flags | Where-Object { $_ })
if ($allFlags -match ' ') {
    $env:CARGO_ENCODED_RUSTFLAGS = $allFlags -join [char]31
} else {
    $env:RUSTFLAGS = $allFlags -join ' '
    Remove-Item Env:CARGO_ENCODED_RUSTFLAGS -ErrorAction SilentlyContinue
}
