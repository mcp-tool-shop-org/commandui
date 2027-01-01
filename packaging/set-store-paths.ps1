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
# Bundled native sources can also embed __FILE__. Rust's remaps only cover
# rustc. Use the MSVC-compatible Clang driver for native dependency builds.
if ($IsWindows -and (Get-Command clang-cl.exe -ErrorAction SilentlyContinue) -and
    -not $env:CC -and -not $env:CXX -and -not ($flags -match ' ')) {
    $native = ($flags -replace '^--remap-path-prefix=', '/clang:-ffile-prefix-map=') -join ' '
    $env:CC = 'clang-cl.exe'
    $env:CXX = 'clang-cl.exe'
    $env:CFLAGS = "$env:CFLAGS $native".Trim()
    $env:CXXFLAGS = "$env:CXXFLAGS $native".Trim()
    Write-Output 'Native dependency path remapping enabled.'
}
if ($allFlags -match ' ') {
    $env:CARGO_ENCODED_RUSTFLAGS = $allFlags -join [char]31
} else {
    $env:RUSTFLAGS = $allFlags -join ' '
    Remove-Item Env:CARGO_ENCODED_RUSTFLAGS -ErrorAction SilentlyContinue
}
