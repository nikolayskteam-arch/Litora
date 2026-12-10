param([Parameter(Mandatory)][string]$Executable)
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ("Litora-smoke-" + [guid]::NewGuid())
$profile = Join-Path $root 'profile'
$data = Join-Path $root 'LitoraData'
$id = [guid]::NewGuid().ToString()
$testExe = Join-Path $root 'Litora-smoke.exe'
$utf8 = New-Object Text.UTF8Encoding($false)
$launcher = $null
try {
    New-Item -ItemType Directory -Path (Join-Path $data 'books') -Force | Out-Null
    Copy-Item -LiteralPath $Executable -Destination $testExe
    [IO.File]::WriteAllText((Join-Path $data "books/$id.txt"), 'Litora portable smoke test', $utf8)
    $statePath = Join-Path $data 'library.json'
    $library = @{ version = 1; books = @(@{ id=$id; file="$id.txt"; name='probe.txt'; format='txt'; title='Probe' }); settings=@{} }
    [IO.File]::WriteAllText($statePath, ($library | ConvertTo-Json -Depth 4), $utf8)
    $launcher = Start-Process -FilePath $testExe -ArgumentList ('--user-data-dir="' + $profile + '"') -PassThru
    $deadline = (Get-Date).AddSeconds(90)
    $opened = $false
    do {
        Start-Sleep -Milliseconds 250
        $saved = Get-Content -Raw -Encoding utf8 -LiteralPath $statePath | ConvertFrom-Json
        $opened = $saved.books[0].lastRead -gt 0 -and $saved.books[0].status -eq 'reading'
    } until ($opened -or $launcher.HasExited -or (Get-Date) -ge $deadline)
    if (-not $opened) { throw 'The packaged reader did not open and persist the test book.' }
    $process = Get-CimInstance Win32_Process -Filter "Name='Litora.exe'" |
        Where-Object { $_.CommandLine -like "*$profile*" -and $_.CommandLine -notlike '*--type=*' } |
        Select-Object -First 1
    if (-not $process) { throw 'The test reader window was not found.' }
    $window = Get-Process -Id $process.ProcessId
    if (-not $window.CloseMainWindow() -or -not $launcher.WaitForExit(30000)) {
        throw 'The portable reader did not close normally.'
    }
    $backupPath = $statePath + '.bak'
    if (-not (Test-Path -LiteralPath $backupPath)) { throw 'Previous-state backup was not created.' }
    Write-Output 'Portable launch, TXT reading, state persistence and window close passed.'
} finally {
    if ($launcher -and -not $launcher.HasExited) { taskkill.exe /PID $launcher.Id /T /F | Out-Null }
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
