Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$expectedStageIp = '109.73.199.107'
$expectedProductionIp = '104.171.139.181'
$port = 5432
$stageDatabase = 'two_stage'
$productionDatabase = 'default_db'
$locationPushed = $false
$processVariables = @(
  'TWO_DEPLOYMENT_ENV', 'STAGING_DB_HOST', 'STAGING_DB_PORT', 'STAGING_DB_NAME',
  'STAGING_DB_TARGETS', 'PRODUCTION_DB_TARGETS', 'STAGING_DB_SSL', 'STAGING_DB_CA_FILE',
  'STAGING_DB_RUNTIME_ROLE', 'STAGING_DB_MIGRATOR_ROLE', 'STAGING_DB_RUNTIME_PASSWORD',
  'ALLOW_STAGING_DATABASE_OPERATION', 'STAGING_DATABASE_CONFIRM'
)
$originalProcessEnvironment = @{}
foreach ($name in $processVariables) {
  $originalProcessEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, [EnvironmentVariableTarget]::Process)
}
$securePassword = $null
$passwordPointer = [IntPtr]::Zero
$passwordText = $null
$exitCode = 0

function Set-ProcessEnvironmentValue {
  param([Parameter(Mandatory = $true)][string]$Name, [AllowEmptyString()][string]$Value)
  [Environment]::SetEnvironmentVariable($Name, $Value, [EnvironmentVariableTarget]::Process)
}

function Get-VerifiedIpv4ForDnsName {
  param([Parameter(Mandatory = $true)][string]$DnsName, [Parameter(Mandatory = $true)][string]$ExpectedAddress)

  $addresses = @()
  try {
    $addresses = @(
      Resolve-DnsName -Name $DnsName -Type A -DnsOnly -ErrorAction Stop |
        Where-Object { $_.Type -eq 'A' -and $_.IPAddress } |
        ForEach-Object { $_.IPAddress } |
        Sort-Object -Unique
    )
  }
  catch {
    throw 'DNS lookup failed. Check the DNS name in the Timeweb panel and local DNS.'
  }

  if ($addresses.Count -ne 1 -or $addresses[0] -cne $ExpectedAddress) {
    throw 'DNS name did not resolve to the single expected cluster IPv4 address.'
  }

  # Reject AAAA records too: the DB client could otherwise select an unverified address family.
  try {
    $ipv6 = @(
      Resolve-DnsName -Name $DnsName -Type AAAA -DnsOnly -ErrorAction Stop |
        Where-Object { $_.Type -eq 'AAAA' -and $_.IPAddress } |
        ForEach-Object { $_.IPAddress }
    )
    if ($ipv6.Count -gt 0) { throw 'Unexpected IPv6 address.' }
  }
  catch {
    if ($_.Exception.Message -eq 'Unexpected IPv6 address.') { throw 'DNS name has an unverified IPv6 address; refusing to connect.' }
    # A name without an AAAA record commonly produces a resolver error; that is acceptable.
  }
}

function Assert-DnsHostname {
  param([Parameter(Mandatory = $true)][string]$Value)
  if ($Value -cne $Value.Trim() -or $Value -match '[:/\\\s]' -or
      $Value -notmatch '^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$' -or
      $Value -match '^\d{1,3}(?:\.\d{1,3}){3}$') {
    throw 'Enter the DNS hostname exactly as shown in the Timeweb panel; do not enter an IP, port, or URL.'
  }
}

try {
  Push-Location $repoRoot
  $locationPushed = $true
  if (-not (Test-Path -LiteralPath (Join-Path $repoRoot 'package.json') -PathType Leaf)) {
    throw 'The script must be run from the TWO web project copy.'
  }

  Write-Host 'Enter the exact PostgreSQL DNS hostnames shown in the Timeweb panels. No database connection is made until both DNS checks and confirmations pass.'
  $stageDns = Read-Host 'two-test staging cluster DNS hostname'
  Assert-DnsHostname $stageDns
  $productionDns = Read-Host 'Wise Dunnock production cluster DNS hostname (denylist only; no connection will be made)'
  Assert-DnsHostname $productionDns

  if ($stageDns -ieq $productionDns) { throw 'Staging and production DNS hostnames must be different.' }
  Get-VerifiedIpv4ForDnsName -DnsName $stageDns -ExpectedAddress $expectedStageIp
  Get-VerifiedIpv4ForDnsName -DnsName $productionDns -ExpectedAddress $expectedProductionIp

  $stageConfirmation = Read-Host 'After checking the panel, type CONFIRM_TWO_TEST_TWO_STAGE'
  if ($stageConfirmation -cne 'CONFIRM_TWO_TEST_TWO_STAGE') { throw 'Staging target confirmation did not match.' }
  $productionConfirmation = Read-Host 'Confirm this production DNS/IP/database matches the live app configuration; type CONFIRM_WISE_DUNNOCK_PRODUCTION_DEFAULT_DB'
  if ($productionConfirmation -cne 'CONFIRM_WISE_DUNNOCK_PRODUCTION_DEFAULT_DB') {
    throw 'Production denylist confirmation did not match; refusing to continue.'
  }

  $caPath = Join-Path $repoRoot 'certs\timeweb-staging-root.crt'
  if (-not (Test-Path -LiteralPath $caPath -PathType Leaf)) { throw 'The configured staging CA certificate is missing.' }

  Set-ProcessEnvironmentValue 'TWO_DEPLOYMENT_ENV' 'staging'
  Set-ProcessEnvironmentValue 'STAGING_DB_HOST' $stageDns
  Set-ProcessEnvironmentValue 'STAGING_DB_PORT' ([string]$port)
  Set-ProcessEnvironmentValue 'STAGING_DB_NAME' $stageDatabase
  Set-ProcessEnvironmentValue 'STAGING_DB_TARGETS' (ConvertTo-Json -InputObject @(@{ host = $stageDns; port = $port; database = $stageDatabase }) -Compress)
  $productionTargets = @(
    @{ host = $productionDns; port = $port; database = $productionDatabase },
    @{ host = $expectedProductionIp; port = $port; database = $productionDatabase }
  )
  Set-ProcessEnvironmentValue 'PRODUCTION_DB_TARGETS' (ConvertTo-Json -InputObject $productionTargets -Compress)
  Set-ProcessEnvironmentValue 'STAGING_DB_SSL' 'verify-full'
  Set-ProcessEnvironmentValue 'STAGING_DB_CA_FILE' 'certs/timeweb-staging-root.crt'
  Set-ProcessEnvironmentValue 'STAGING_DB_RUNTIME_ROLE' 'two_stage_runtime'
  Set-ProcessEnvironmentValue 'STAGING_DB_MIGRATOR_ROLE' 'two_stage_migrator'

  $securePassword = Read-Host 'Password for two_stage_runtime' -AsSecureString
  $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
  $passwordText = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
  Set-ProcessEnvironmentValue 'STAGING_DB_RUNTIME_PASSWORD' $passwordText
  Set-ProcessEnvironmentValue 'ALLOW_STAGING_DATABASE_OPERATION' '1'
  Set-ProcessEnvironmentValue 'STAGING_DATABASE_CONFIRM' 'I_UNDERSTAND_THIS_IS_STAGING_ONLY'

  $commands = @('diagnose', 'permissions', 'state')
  foreach ($mode in $commands) {
    Write-Host ("Running read-only staging check: db:staging:{0}" -f $mode)
    & npm.cmd run ("db:staging:{0}" -f $mode)
    if ($LASTEXITCODE -ne 0) { throw ("Read-only staging check failed: db:staging:{0}" -f $mode) }
  }

  Write-Host 'All three read-only staging checks completed. No schema or data changes were requested.'
}
catch {
  [Console]::Error.WriteLine(('Stopped: ' + $_.Exception.Message))
  $exitCode = 1
}
finally {
  if ($passwordPointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
  }
  if ($null -ne $securePassword) { $securePassword.Dispose() }
  $passwordText = $null
  foreach ($name in $processVariables) {
    $previousValue = $originalProcessEnvironment[$name]
    [Environment]::SetEnvironmentVariable($name, $previousValue, [EnvironmentVariableTarget]::Process)
  }
  if ($locationPushed) { Pop-Location -ErrorAction SilentlyContinue }
}

if ($exitCode -ne 0) { exit $exitCode }
