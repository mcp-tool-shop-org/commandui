#Requires -Version 7
# Use a unit separator so a path containing spaces remains one rustc argument.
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
$env:CARGO_ENCODED_RUSTFLAGS = (@($existing) + $flags | Where-Object { $_ }) -join [char]31
