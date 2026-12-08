Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$locationPushed = $false
$processVariables = @(
  'TWO_DEPLOYMENT_ENV', 'STAGING_S3_ENDPOINT', 'STAGING_S3_REGION', 'STAGING_S3_BUCKET',
  'STAGING_S3_ACCESS_KEY_ID', 'STAGING_S3_SECRET_ACCESS_KEY', 'ALLOW_STAGING_S3_PREFLIGHT',
  'STAGING_S3_PREFLIGHT_CONFIRM', 'STAGING_S3_BUCKET_SCOPE_CONFIRM', 'ALLOW_STAGING_S3_WRITE', 'STAGING_S3_WRITE_CONFIRM'
)
$originalProcessEnvironment = @{}
foreach ($name in $processVariables) {
  $originalProcessEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, [EnvironmentVariableTarget]::Process)
}
$exitCode = 0

function Set-ProcessEnvironmentValue {
  param([Parameter(Mandatory = $true)][string]$Name, [AllowEmptyString()][string]$Value)
  [Environment]::SetEnvironmentVariable($Name, $Value, [EnvironmentVariableTarget]::Process)
}

function Set-SecretEnvironmentFromPrompt {
  param([Parameter(Mandatory = $true)][string]$Name, [Parameter(Mandatory = $true)][string]$Prompt)
  $secure = Read-Host $Prompt -AsSecureString
  $pointer = [IntPtr]::Zero
  $plain = $null
  try {
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    Set-ProcessEnvironmentValue $Name $plain
  }
  finally {
    if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    if ($null -ne $secure) { $secure.Dispose() }
    $plain = $null
  }
}

try {
  Push-Location $repoRoot
  $locationPushed = $true
  if (-not (Test-Path -LiteralPath (Join-Path $repoRoot 'package.json') -PathType Leaf)) {
    throw 'The script must be run from the TWO web project copy.'
  }

  $genericS3Names = @('S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY')
  $ambientAwsCredentialNames = @(
    'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE', 'AWS_DEFAULT_PROFILE',
    'AWS_SHARED_CREDENTIALS_FILE', 'AWS_CONFIG_FILE', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_ROLE_ARN',
    'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', 'AWS_CONTAINER_CREDENTIALS_FULL_URI',
    'AWS_ENDPOINT_URL', 'AWS_ENDPOINT_URL_S3'
  )
  $ambientNames = @($genericS3Names + $ambientAwsCredentialNames | Where-Object {
    -not [string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($_, [EnvironmentVariableTarget]::Process))
  })
  if ($ambientNames.Count -gt 0) {
    throw 'Generic S3 or ambient AWS credential settings are present. Start a clean PowerShell process; values were not inspected or displayed.'
  }

  $endpoint = Read-Host 'Timeweb S3 endpoint (expected https://s3.twcstorage.ru)'
  if ($endpoint -cne 'https://s3.twcstorage.ru') { throw 'Endpoint does not match the fixed staging S3 service.' }
  $region = Read-Host 'Timeweb S3 region (expected ru-1)'
  if ($region -cne 'ru-1') { throw 'Region does not match the configured staging S3 region.' }

  $bucketScopeConfirmation = Read-Host 'After checking Timeweb permissions, confirm this user has no read/write access to any other bucket; type I_CONFIRMED_NO_READ_WRITE_ON_OTHER_BUCKETS'
  if ($bucketScopeConfirmation -cne 'I_CONFIRMED_NO_READ_WRITE_ON_OTHER_BUCKETS') {
    throw 'Timeweb per-bucket permission confirmation did not match.'
  }

  $identityConfirmation = Read-Host 'Confirm these are only the two-stage-storage keys, not production or administrative keys; type CONFIRM_TWO_STAGE_STORAGE_USER_ONLY_NOT_PRODUCTION_OR_ADMIN'
  if ($identityConfirmation -cne 'CONFIRM_TWO_STAGE_STORAGE_USER_ONLY_NOT_PRODUCTION_OR_ADMIN') {
    throw 'Dedicated staging S3 credential confirmation did not match.'
  }

  Set-ProcessEnvironmentValue 'TWO_DEPLOYMENT_ENV' 'staging'
  Set-ProcessEnvironmentValue 'STAGING_S3_ENDPOINT' $endpoint
  Set-ProcessEnvironmentValue 'STAGING_S3_REGION' $region
  Set-ProcessEnvironmentValue 'STAGING_S3_BUCKET' 'two-test-integration'
  Set-ProcessEnvironmentValue 'ALLOW_STAGING_S3_PREFLIGHT' '1'
  Set-ProcessEnvironmentValue 'STAGING_S3_PREFLIGHT_CONFIRM' 'I_UNDERSTAND_THIS_IS_STAGING_ONLY'
  Set-ProcessEnvironmentValue 'STAGING_S3_BUCKET_SCOPE_CONFIRM' 'I_CONFIRMED_NO_READ_WRITE_ON_OTHER_BUCKETS'
  Set-SecretEnvironmentFromPrompt 'STAGING_S3_ACCESS_KEY_ID' 'Access Key for two-stage-storage'
  Set-SecretEnvironmentFromPrompt 'STAGING_S3_SECRET_ACCESS_KEY' 'Secret Key for two-stage-storage'

  Write-Host 'Running read-only bucket isolation checks.'
  & npm.cmd run storage:staging:isolation
  if ($LASTEXITCODE -ne 0) { throw 'Read-only S3 isolation checks did not pass.' }

  $writeConfirmation = Read-Host 'Only if you approve one synthetic test object in two-test-integration, type WRITE_ONE_SYNTHETIC_OBJECT_TO_TWO_TEST_INTEGRATION'
  if ($writeConfirmation -cne 'WRITE_ONE_SYNTHETIC_OBJECT_TO_TWO_TEST_INTEGRATION') {
    Write-Host 'Write test was declined; all object-write stages remain SKIPPED.'
  }
  else {
    Set-ProcessEnvironmentValue 'ALLOW_STAGING_S3_WRITE' '1'
    Set-ProcessEnvironmentValue 'STAGING_S3_WRITE_CONFIRM' 'I_CONFIRM_ONE_SYNTHETIC_OBJECT_IN_TWO_TEST_INTEGRATION'
    Write-Host 'Running one-object staging read/write/delete roundtrip.'
    & npm.cmd run storage:staging:preflight
    if ($LASTEXITCODE -ne 0) { throw 'Staging S3 synthetic-object roundtrip failed.' }
  }
}
catch {
  [Console]::Error.WriteLine('STOPPED: staging S3 preflight failed or was declined. Provider details and credential values were suppressed.')
  $exitCode = 1
}
finally {
  foreach ($name in $processVariables) {
    [Environment]::SetEnvironmentVariable($name, $originalProcessEnvironment[$name], [EnvironmentVariableTarget]::Process)
  }
  if ($locationPushed) { Pop-Location -ErrorAction SilentlyContinue }
}

if ($exitCode -ne 0) { exit $exitCode }
