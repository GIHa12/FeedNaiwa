'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { getExternalResourceRoot, resolveExternalResourcePath } = require('./paths');

const MENU_LABEL = '投喂给奶蛙';
const MENU_SUBKEYS = Object.freeze([
  'Software\\Classes\\*\\shell\\FeedNaiwa',
  'Software\\Classes\\Directory\\shell\\FeedNaiwa',
]);
const LEGACY_MENU_SUBKEYS = Object.freeze([
  'Software\\Classes\\*\\shell\\NaiwaEatFile',
  'Software\\Classes\\Directory\\shell\\NaiwaEatFile',
]);

function runExecFile(bin, args, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: timeoutMs,
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(Object.assign(err, { stdout, stderr }));
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

function runPowerShellScript(scriptText) {
  const encoded = Buffer.from(scriptText, 'utf16le').toString('base64');
  return runExecFile('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    encoded,
  ]);
}

function psSingleQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * Checks whether both file and directory HKCU context menu entries exist.
 */
async function isContextMenuRegistered() {
  try {
    for (const subkey of MENU_SUBKEYS) {
      await runExecFile('reg.exe', ['query', `HKCU\\${subkey}\\command`, '/ve'], 5000);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the external `feed_naiwa_trigger.exe` and `icon.ico` paths used for
 * HKCU right-click menu registration (supports both packaged `resourcesPath`
 * and dev `PROJECT_ROOT` layouts).
 */
function resolveContextMenuTargets(resourceRootOrOptions) {
  if (typeof resourceRootOrOptions === 'string' && resourceRootOrOptions.trim()) {
    const resolvedRoot = path.resolve(resourceRootOrOptions);
    return {
      triggerExe: path.join(resolvedRoot, 'native', 'feed_naiwa_trigger.exe'),
      iconPath: path.join(resolvedRoot, 'assets', 'icon.ico'),
    };
  }
  const options =
    resourceRootOrOptions && typeof resourceRootOrOptions === 'object'
      ? resourceRootOrOptions
      : undefined;
  return {
    triggerExe: resolveExternalResourcePath(['native', 'feed_naiwa_trigger.exe'], options),
    iconPath: resolveExternalResourcePath(['assets', 'icon.ico'], options),
  };
}

/**
 * Registers the HKCU right-click menu entries for files (`*`) and directories
 * (`Directory`) using .NET Registry APIs (UTF-16 safe, zero UAC required).
 */
async function registerContextMenu(resourceRoot = getExternalResourceRoot()) {
  const { triggerExe, iconPath } = resolveContextMenuTargets(resourceRoot);

  if (!fs.existsSync(triggerExe)) {
    return {
      ok: false,
      message: '未找到 native\\feed_naiwa_trigger.exe，请重新安装应用或运行 npm run build:native 编译原生助手。',
      error: `Missing ${triggerExe}`,
    };
  }

  const commandValue = `"${triggerExe}" "%1"`;
  const hasIcon = fs.existsSync(iconPath);

  const psScript = `
$ErrorActionPreference = 'Stop'
$label = ${psSingleQuote(MENU_LABEL)}
$icon = ${psSingleQuote(hasIcon ? iconPath : '')}
$cmd = ${psSingleQuote(commandValue)}
$subkeys = @(${MENU_SUBKEYS.map(psSingleQuote).join(', ')})
$legacySubkeys = @(${LEGACY_MENU_SUBKEYS.map(psSingleQuote).join(', ')})

foreach ($legacy in $legacySubkeys) {
  [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($legacy, $false)
}

foreach ($sub in $subkeys) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($sub)
  if ($null -eq $key) { throw "Failed to create HKCU\\$sub" }
  $key.SetValue('', $label, [Microsoft.Win32.RegistryValueKind]::String)
  if ($icon -ne '') {
    $key.SetValue('Icon', $icon, [Microsoft.Win32.RegistryValueKind]::String)
  }
  $cmdKey = $key.CreateSubKey('command')
  if ($null -eq $cmdKey) { throw "Failed to create HKCU\\$sub\\command" }
  $cmdKey.SetValue('', $cmd, [Microsoft.Win32.RegistryValueKind]::String)
  $cmdKey.Close()
  $key.Close()
}
Write-Output 'OK'
`;

  try {
    await runPowerShellScript(psScript);
    return {
      ok: true,
      message: '右键菜单注册成功！在 Windows 11 中右键文件 → 显示更多选项（或 Shift+右键）即可点击「投喂给奶蛙」。',
    };
  } catch (err) {
    return {
      ok: false,
      message: `右键菜单注册失败：${err.message}`,
      error: err.stderr || err.message,
    };
  }
}

/**
 * Unregisters both HKCU right-click menu entries cleanly.
 */
async function unregisterContextMenu() {
  const psScript = `
$ErrorActionPreference = 'Stop'
$subkeys = @(${[...MENU_SUBKEYS, ...LEGACY_MENU_SUBKEYS].map(psSingleQuote).join(', ')})
foreach ($sub in $subkeys) {
  [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($sub, $false)
}
Write-Output 'OK'
`;

  try {
    await runPowerShellScript(psScript);
    return {
      ok: true,
      message: '右键菜单已成功卸载。',
    };
  } catch (err) {
    return {
      ok: false,
      message: `右键菜单卸载失败：${err.message}`,
      error: err.stderr || err.message,
    };
  }
}

module.exports = {
  MENU_LABEL,
  MENU_SUBKEYS,
  resolveContextMenuTargets,
  isContextMenuRegistered,
  registerContextMenu,
  unregisterContextMenu,
};
