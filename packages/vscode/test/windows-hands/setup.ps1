# Installs what one runner needs of pins.json and requirements.txt, on a throwaway GitHub runner only. Never run it on a person's machine.
# HANDS_KMP names the Keyman keyboard the runner types with (empty: no Keyman); HANDS_OFFICE=1 adds LibreOffice.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $env:GITHUB_ACTIONS) { throw 'only for a GitHub-hosted runner' }
$dl = "$env:RUNNER_TEMP\dl"; New-Item -ItemType Directory -Force $dl | Out-Null
$out = (New-Item -ItemType Directory -Force $env:HANDS_OUT).FullName
$pins = Get-Content "$PSScriptRoot\pins.json" -Raw | ConvertFrom-Json

function Say($text) {
  $line = "$(Get-Date -Format HH:mm:ss) $text"
  Write-Host $line
  Add-Content "$out\setup.log" $line
}

# Runs a program for at most three minutes, twice at most.
function Invoke-Bounded($what, $file, [string[]]$arguments, [int[]]$good = @(0), [scriptblock]$check) {
  foreach ($attempt in 1, 2) {
    Say "start $what (attempt $attempt)"
    $p = Start-Process $file -ArgumentList $arguments -PassThru -NoNewWindow
    $null = $p.Handle   # Without it ExitCode stays empty.
    if ($p.WaitForExit(180000)) {
      if ($p.ExitCode -in $good -and (-not $check -or (& $check))) { Say "end $what"; return }
      Say "$what failed with exit code $($p.ExitCode)"
    } else {
      Say "$what took more than 3 minutes; stopping it"
      taskkill /t /f /pid $p.Id | Out-Null
    }
  }
  Write-Host "::error title=Setup failure::$what did not succeed in two attempts"
  throw "SETUP: $what did not succeed in two attempts"
}

function Get-Pinned($name) {
  $pin = $pins.downloads.$name
  # The check runs inside Invoke-Bounded, where its own parameters would hide variables of the same name.
  $target = "$dl\$name"
  Invoke-Bounded "download of $name" 'curl.exe' @('-sSfL', '--max-time', '170', '-o', $target, $pin.url) @(0) {
    (Get-FileHash $target -Algorithm SHA256).Hash.ToLower() -eq $pin.sha256
  }
  $target
}

function Install-Msi($name) {
  $msi = Get-Pinned "$name.msi"
  Invoke-Bounded "install of $name" 'msiexec' @('/i', $msi, '/qn', '/norestart', '/l*v', "$out\msi-$name.log") @(0, 3010)
  Remove-Item "$out\msi-$name.log"   # Kept only when the install fails.
}

Invoke-Bounded 'pip' 'python' @('-m', 'pip', 'install', '--quiet', '--require-hashes', '--only-binary', ':all:',
  '-r', "$PSScriptRoot\requirements.txt")
$zip = Get-Pinned 'vscode.zip'
Say 'start unpacking VS Code'
tar -xf $zip -C (New-Item -ItemType Directory -Force "$env:RUNNER_TEMP\vscode")
if ($LASTEXITCODE) { throw 'SETUP: VS Code did not unpack' }
Say 'end unpacking VS Code'

if ($env:HANDS_KMP) {
  Install-Msi 'keyman'
  Get-Pinned "$env:HANDS_KMP.kmp" | Out-Null
}
if ($env:HANDS_OFFICE -eq '1') { Install-Msi 'libreoffice' }

# Edge is opened by a link or for copying a page: no first-run or translate dialogs over what is tested.
$edge = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge'
New-Item $edge -Force | Out-Null
Set-ItemProperty $edge HideFirstRunExperience 1 -Type DWord
Set-ItemProperty $edge TranslateEnabled 0 -Type DWord

# The languages whose Windows layouts the run uses, so that each is in the user's profile.
Say 'start languages'
$list = Get-WinUserLanguageList
foreach ($lang in 'pl-PL', 'de-DE', 'he-IL', 'km-KH') { $list.Add($lang) }
$list[0].InputMethodTips.Add('0409:00020409')   # US-International
Set-WinUserLanguageList $list -Force
Say 'end languages'

try { Set-DisplayResolution -Width 1600 -Height 1200 -Force | Out-Null } catch { Write-Warning $_ }
