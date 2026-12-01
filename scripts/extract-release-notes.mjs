import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeVersion(rawVersion) {
  return String(rawVersion || '').trim().replace(/^[vV]/, '');
}

/**
 * Extracts the markdown body under `## [<version>]` from CHANGELOG.md.
 */
export function extractChangelogSection(markdown, version) {
  const normalized = normalizeVersion(version);
  if (!normalized || typeof markdown !== 'string' || !markdown.trim()) {
    return '';
  }

  const lines = markdown.split(/\r?\n/);
  const headingPattern = new RegExp(`^##\\s+\\[${escapeRegExp(normalized)}\\](?:\\s.*)?$`);
  let capturing = false;
  const captured = [];

  for (const line of lines) {
    if (!capturing) {
      if (headingPattern.test(line.trim())) {
        capturing = true;
      }
      continue;
    }

    if (/^##\s+\[/.test(line.trim())) {
      break;
    }
    captured.push(line);
  }

  return captured.join('\n').trim();
}

/**
 * Builds Chinese GitHub Release markdown notes combining changelog, install guide, and SHA-256.
 */
export function buildReleaseNotes({
  version,
  changelogMarkdown = '',
  sha256Text = '',
  installerName = '',
} = {}) {
  const normalized = normalizeVersion(version) || '1.0.0';
  const resolvedInstaller = installerName || `FeedNaiwa-Installer-${normalized}-win-x64.exe`;
  const section = extractChangelogSection(changelogMarkdown, normalized);

  const bodySection = section || [
    '### 本版变更',
    `- 发布 FeedNaiwa v${normalized} Windows x64 安装包。`,
  ].join('\n');

  const installGuide = [
    '### 安装与升级说明',
    `- 请在下方 **Assets** 中下载 \`${resolvedInstaller}\` 并直接双击安装（无需管理员权限，也无需预先安装 Node.js 或 Python）。`,
    '- 首次运行如遇到 Windows SmartScreen「Windows 已保护你的电脑」提示，点击 **「更多信息」 → 「仍要运行」** 即可继续安装。',
    '- 已安装旧版本的用户可直接运行新版安装包覆盖升级，托盘设置与静音状态会自动保留。',
    '- 被奶蛙吃掉的文件均会安全移入 **Windows 回收站**，可随时还原。',
  ].join('\n');

  const parts = [bodySection, installGuide];

  const trimmedSha = String(sha256Text || '').trim();
  if (trimmedSha) {
    parts.push([
      '### 文件校验（SHA-256）',
      '```text',
      trimmedSha,
      '```',
    ].join('\n'));
  }

  return `${parts.join('\n\n')}\n`;
}

function parseCliArgs(argv) {
  const result = {
    version: '',
    changelog: 'CHANGELOG.md',
    sha256File: '',
    installerName: '',
    out: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--version' && i + 1 < argv.length) {
      result.version = argv[++i];
    } else if (arg === '--changelog' && i + 1 < argv.length) {
      result.changelog = argv[++i];
    } else if (arg === '--sha256-file' && i + 1 < argv.length) {
      result.sha256File = argv[++i];
    } else if (arg === '--installer-name' && i + 1 < argv.length) {
      result.installerName = argv[++i];
    } else if (arg === '--out' && i + 1 < argv.length) {
      result.out = argv[++i];
    }
  }
  return result;
}

function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  let version = opts.version;
  if (!version) {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
    version = pkg.version;
  }

  const changelogMarkdown = opts.changelog && fs.existsSync(opts.changelog)
    ? fs.readFileSync(opts.changelog, 'utf8')
    : '';
  const sha256Text = opts.sha256File && fs.existsSync(opts.sha256File)
    ? fs.readFileSync(opts.sha256File, 'utf8')
    : '';

  const notes = buildReleaseNotes({
    version,
    changelogMarkdown,
    sha256Text,
    installerName: opts.installerName,
  });

  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, notes, 'utf8');
  } else {
    process.stdout.write(notes);
  }
}

const isDirectEntry =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  runCli();
}
