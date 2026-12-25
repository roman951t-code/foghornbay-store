import {execFileSync} from 'node:child_process';

// Windows PowerShell provides the NTFS APIs on a stock Windows installation.
// The child receives file contents only on stdin. Commands take no user-supplied text.
function run(root, command, input) {
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'\n" + command], {
    cwd: root, input, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
  });
}

export function createWindowsEnvFile(root, contents) {
  try {
    run(root, `
      $path = Join-Path (Get-Location).Path '.env.local'
      $owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
      $acl = [Security.AccessControl.FileSecurity]::new()
      $acl.SetAccessRuleProtection($true, $false)
      $acl.SetOwner($owner)
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($owner, 'FullControl', 'Allow'))
      try {
        $file = [IO.FileStream]::new($path, 'CreateNew', [Security.AccessControl.FileSystemRights]::Write,
          'None', 4096, [IO.FileOptions]::None, $acl)
      } catch [IO.IOException] {
        if ([IO.File]::Exists($path)) { exit 2 }
        throw
      }
      try { [Console]::OpenStandardInput().CopyTo($file) } finally { $file.Dispose() }
    `, contents);
  } catch (error) {
    if (error.status === 2) error.code = 'EEXIST';
    throw error;
  }
}

export function checkWindowsEnvFile(root) {
  // SYSTEM and local administrators also have privileged access on this computer.
  try {
    run(root, `
      $item = Get-Item -LiteralPath '.env.local' -Force
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
      $acl = [IO.File]::GetAccessControl($item.FullName)
      $trusted = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')
      if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { exit 1 }
      $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
      if (-not $rules.Count) { exit 1 }
      foreach ($rule in $rules) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted) { exit 1 }
      }
    `);
  } catch {
    throw new Error('Could not verify private NTFS access to .env.local. See the developer guide.');
  }
}
