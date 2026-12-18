param([string]$RunDir, [string]$Core, [int]$OwnerPid, [string]$OwnerTicks)

$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
$process = $null
$owner = $null
$stop = Join-Path $RunDir 'stop'
$request = Join-Path $RunDir 'request.json'
$stopReason = 'stopped'

function Run-Active {
    return $owner -and !$owner.HasExited -and !(Test-Path -LiteralPath $stop)
}

function Write-Marker([string]$Name, [string]$Value) {
    $destination = Join-Path $RunDir $Name
    $tmp = $destination + '.tmp'
    [IO.File]::WriteAllText($tmp, $Value, $utf8)
    if (Test-Path -LiteralPath $destination) {
        [IO.File]::Delete($destination)
    }
    [IO.File]::Move($tmp, $destination)
}

function Get-CimTicks([int]$TargetPid) {
    try {
        $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$TargetPid" -ErrorAction SilentlyContinue
        if ($cim -and $cim.CreationDate) { return $cim.CreationDate.ToUniversalTime().Ticks.ToString() }
    } catch {}
    return ''
}

try {
    $owner = [Diagnostics.Process]::GetProcessById($OwnerPid)
    if ($owner.StartTime.ToUniversalTime().Ticks.ToString() -ne $OwnerTicks) {
        $stopReason = 'owner-mismatch'
        return
    }
    if (!(Run-Active)) {
        if (!(Test-Path -LiteralPath $stop)) { $stopReason = 'owner-exit' }
        return
    }
    $self = [Diagnostics.Process]::GetCurrentProcess()
    Write-Marker 'worker.json' (@{ pid = $PID; name = $self.ProcessName; ticks = $self.StartTime.ToUniversalTime().Ticks.ToString(); cimTicks = (Get-CimTicks $PID); ownerPid = $OwnerPid; ownerTicks = $OwnerTicks } | ConvertTo-Json -Compress)
    $self.Dispose()
    $config = [IO.File]::ReadAllText($request, $utf8) | ConvertFrom-Json
    Add-Type -AssemblyName System.Security
    $secret = [Security.Cryptography.ProtectedData]::Unprotect(
        [Convert]::FromBase64String($config.protectedSecret), $null,
        [Security.Cryptography.DataProtectionScope]::CurrentUser)

    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = $listener.LocalEndpoint.Port
    $listener.Stop()

    $info = [Diagnostics.ProcessStartInfo]::new($Core)
    $info.WorkingDirectory = $RunDir
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    foreach ($key in @($info.EnvironmentVariables.Keys)) {
        if ($key -like 'ET_*') { $info.EnvironmentVariables.Remove($key) }
    }
    $envs = $info.EnvironmentVariables
    $envs['ET_NETWORK_NAME'] = [string]$config.name
    if ($config.hostname) { $envs['ET_HOSTNAME'] = [string]$config.hostname }
    $envs['ET_NETWORK_SECRET'] = $utf8.GetString($secret)
    $envs['ET_PEERS'] = [string]$config.peer
    $envs['ET_RPC_PORTAL'] = "127.0.0.1:$port"
    $envs['ET_LISTENERS'] = 'tcp://0.0.0.0:0,udp://0.0.0.0:0'
    $envs['ET_DEV_NAME'] = 'Qingxia-P2P'
    if ($config.ipv4) { $envs['ET_IPV4'] = [string]$config.ipv4 }
    else { $envs['ET_DHCP'] = 'true' }
    if ($config.kcp) { $envs['ET_ENABLE_KCP_PROXY'] = 'true' }
    if (!$config.ipv6) { $envs['ET_DISABLE_IPV6'] = 'true' }
    [Array]::Clear($secret, 0, $secret.Length)

    if (!(Run-Active)) {
        if (!(Test-Path -LiteralPath $stop)) { $stopReason = 'owner-exit' }
        return
    }
    $process = [Diagnostics.Process]::Start($info)
    $envs.Remove('ET_NETWORK_SECRET')
    if (!$process.HasExited) {
        Write-Marker 'core.json' (@{ pid = $process.Id; name = $process.ProcessName; ticks = $process.StartTime.ToUniversalTime().Ticks.ToString(); cimTicks = (Get-CimTicks $process.Id) } | ConvertTo-Json -Compress)
    }
    $process.BeginOutputReadLine()
    $process.BeginErrorReadLine()
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while ((Run-Active) -and !$process.HasExited) {
        $socket = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
            Where-Object OwningProcess -eq $process.Id
        if ($socket) {
            Write-Marker 'ready.json' (@{ pid = $process.Id; port = $port } | ConvertTo-Json -Compress)
            [GC]::Collect()
            break
        }
        if ([DateTime]::UtcNow -gt $deadline) { throw 'rpc' }
        Start-Sleep -Milliseconds 200
    }

    while ((Run-Active) -and !$process.HasExited) { Start-Sleep -Milliseconds 250 }
    if ($process.HasExited -and (Run-Active)) {
        $stopReason = 'core-exit'
        Write-Marker 'error' ('core-exit:' + $process.ExitCode)
    } elseif (!(Test-Path -LiteralPath $stop) -and (!$owner -or $owner.HasExited)) {
        $stopReason = 'owner-exit'
    }
} catch {
    $errMsg = if ($_.Exception.Message -eq 'rpc') { 'rpc-timeout' } else { 'startup-failed' }
    $stopReason = $errMsg
    if (!(Test-Path -LiteralPath (Join-Path $RunDir 'error'))) { Write-Marker 'error' $errMsg }
} finally {
    if ($process) {
        try {
            if (!$process.HasExited) { $process.Kill() }
            if (!$process.WaitForExit(8000)) { throw 'core still running' }
        } catch {
            if (!(Test-Path -LiteralPath (Join-Path $RunDir 'error'))) { Write-Marker 'error' 'stop-failed' }
            exit 1
        } finally { $process.Dispose() }
    }
    if ($owner) { $owner.Dispose() }
    if (Test-Path -LiteralPath $request) { [IO.File]::Delete($request) }
    Write-Marker 'done' $stopReason
}
