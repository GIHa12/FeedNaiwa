import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { extractChangelogSection, buildReleaseNotes } from '../scripts/extract-release-notes.mjs';

const require = createRequire(import.meta.url);
const updateChecker = require('../src/main/update-checker.js');

const ROOT_DIR = path.resolve('.');

test('parseSemver & compareSemver: handles v-prefix, prereleases, and invalid inputs', () => {
  assert.deepEqual(updateChecker.parseSemver('v1.2.3'), {
    major: 1,
    minor: 2,
    patch: 3,
    prerelease: [],
    normalized: '1.2.3',
  });

  assert.deepEqual(updateChecker.parseSemver(' 2.0.1-beta.1+build.42 '), {
    major: 2,
    minor: 0,
    patch: 1,
    prerelease: ['beta', '1'],
    normalized: '2.0.1-beta.1',
  });

  assert.equal(updateChecker.parseSemver('invalid'), null);
  assert.equal(updateChecker.parseSemver('1.0'), null);
  assert.equal(updateChecker.parseSemver('01.0.0'), null);
  assert.equal(updateChecker.parseSemver('1.0.0-'), null);

  assert.equal(updateChecker.compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(updateChecker.compareSemver('v1.0.1', '1.0.0'), 1);
  assert.equal(updateChecker.compareSemver('1.0.0', 'v1.1.0'), -1);
  assert.equal(updateChecker.compareSemver('1.0.0-beta.1', '1.0.0-beta.2'), -1);
  assert.equal(updateChecker.compareSemver('1.0.0-beta.2', '1.0.0'), -1);
  assert.equal(updateChecker.compareSemver('1.0.0', '1.0.0-rc.1'), 1);
  assert.equal(updateChecker.compareSemver('1.0.0', 'bad'), null);
});

test('isSafeReleaseUrl & extractTagFromReleaseUrl: restricts links to HTTPS GitHub origins and extracts tag', () => {
  assert.equal(
    updateChecker.isSafeReleaseUrl('https://github.com/GIHa12/FeedNaiwa/releases'),
    true
  );
  assert.equal(
    updateChecker.isSafeReleaseUrl('https://objects.githubusercontent.com/github-production-release-asset/1.exe'),
    true
  );
  assert.equal(updateChecker.isSafeReleaseUrl('http://github.com/GIHa12/FeedNaiwa'), false);
  assert.equal(updateChecker.isSafeReleaseUrl('file:///C:/Windows/notepad.exe'), false);
  assert.equal(updateChecker.isSafeReleaseUrl('https://evil-github.com/malware.exe'), false);
  assert.equal(updateChecker.isSafeReleaseUrl(''), false);

  assert.equal(
    updateChecker.extractTagFromReleaseUrl('https://github.com/GIHa12/FeedNaiwa/releases/tag/v1.0.1'),
    'v1.0.1'
  );
  assert.equal(
    updateChecker.extractTagFromReleaseUrl('https://github.com/GIHa12/FeedNaiwa/releases/tag/v1.2.0-beta.1'),
    'v1.2.0-beta.1'
  );
  assert.equal(
    updateChecker.extractTagFromReleaseUrl('https://github.com/GIHa12/FeedNaiwa/releases'),
    null
  );
  assert.equal(
    updateChecker.extractTagFromReleaseUrl('https://evil.example.com/releases/tag/v9.9.9'),
    null
  );
});

test('selectInstallerAsset: prefers FeedNaiwa x64 NSIS exe and ignores unsafe or non-exe assets', () => {
  const assets = [
    {
      name: 'FeedNaiwa-Installer-1.1.0-win-x64.exe.blockmap',
      browser_download_url: 'https://github.com/GIHa12/FeedNaiwa/releases/download/v1.1.0/FeedNaiwa-Installer-1.1.0-win-x64.exe.blockmap',
      size: 132000,
    },
    {
      name: 'SHA256SUMS.txt',
      browser_download_url: 'https://github.com/GIHa12/FeedNaiwa/releases/download/v1.1.0/SHA256SUMS.txt',
      size: 256,
    },
    {
      name: 'FeedNaiwa-Installer-1.1.0-win-x64.exe',
      browser_download_url: 'https://github.com/GIHa12/FeedNaiwa/releases/download/v1.1.0/FeedNaiwa-Installer-1.1.0-win-x64.exe',
      size: 124882798,
    },
  ];

  assert.deepEqual(updateChecker.selectInstallerAsset(assets), {
    name: 'FeedNaiwa-Installer-1.1.0-win-x64.exe',
    downloadUrl: 'https://github.com/GIHa12/FeedNaiwa/releases/download/v1.1.0/FeedNaiwa-Installer-1.1.0-win-x64.exe',
    size: 124882798,
  });

  const unsafeAssets = [
    {
      name: 'FeedNaiwa-Installer-1.1.0-win-x64.exe',
      browser_download_url: 'http://evil.example.com/payload.exe',
      size: 100,
    },
  ];
  assert.equal(updateChecker.selectInstallerAsset(unsafeAssets), null);
});

test('evaluateRelease: distinguishes update-available, up-to-date, and invalid responses', () => {
  const newer = updateChecker.evaluateRelease('1.0.0', {
    tag_name: 'v1.1.0',
    name: 'FeedNaiwa v1.1.0',
    html_url: 'https://github.com/GIHa12/FeedNaiwa/releases/tag/v1.1.0',
    body: '新增自动更新提示',
    published_at: '2026-12-02T00:00:00Z',
    assets: [
      {
        name: 'FeedNaiwa-Installer-1.1.0-win-x64.exe',
        browser_download_url: 'https://github.com/GIHa12/FeedNaiwa/releases/download/v1.1.0/FeedNaiwa-Installer-1.1.0-win-x64.exe',
        size: 125000000,
      },
    ],
  });

  assert.equal(newer.ok, true);
  assert.equal(newer.status, 'update-available');
  assert.equal(newer.hasUpdate, true);
  assert.equal(newer.currentVersion, '1.0.0');
  assert.equal(newer.latestVersion, '1.1.0');
  assert.equal(newer.installerAsset.name, 'FeedNaiwa-Installer-1.1.0-win-x64.exe');

  const same = updateChecker.evaluateRelease('1.1.0', {
    tag_name: 'v1.1.0',
    html_url: 'https://github.com/GIHa12/FeedNaiwa/releases/tag/v1.1.0',
    assets: [],
  });
  assert.equal(same.ok, true);
  assert.equal(same.status, 'up-to-date');
  assert.equal(same.hasUpdate, false);

  const invalid = updateChecker.evaluateRelease('1.0.0', { tag_name: 'not-a-version' });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.status, 'invalid-response');
});

test('checkForUpdates: handles 200, 404, 403/429 web redirect fallback, and network errors cleanly', async () => {
  const okUpdate = await updateChecker.checkForUpdates({
    currentVersion: '1.0.0',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: 'v1.0.1',
        html_url: 'https://github.com/GIHa12/FeedNaiwa/releases/tag/v1.0.1',
        assets: [],
      }),
    }),
  });
  assert.equal(okUpdate.ok, true);
  assert.equal(okUpdate.status, 'update-available');
  assert.equal(okUpdate.latestVersion, '1.0.1');

  const notFound = await updateChecker.checkForUpdates({
    currentVersion: '1.0.0',
    fetchImpl: async () => ({ ok: false, status: 404 }),
  });
  assert.equal(notFound.ok, false);
  assert.equal(notFound.status, 'no-release');

  // 403 rate-limit -> falls back to web redirect and detects newer release
  const fallbackNewer = await updateChecker.checkForUpdates({
    currentVersion: '1.0.0',
    fetchImpl: async (url) => {
      if (String(url).includes('api.github.com')) {
        return { ok: false, status: 403 };
      }
      return {
        ok: true,
        status: 200,
        url: 'https://github.com/GIHa12/FeedNaiwa/releases/tag/v1.0.2',
      };
    },
  });
  assert.equal(fallbackNewer.ok, true);
  assert.equal(fallbackNewer.status, 'update-available');
  assert.equal(fallbackNewer.latestVersion, '1.0.2');
  assert.equal(fallbackNewer.source, 'web-redirect');
  assert.equal(
    fallbackNewer.installerAsset.downloadUrl,
    'https://github.com/GIHa12/FeedNaiwa/releases/download/v1.0.2/FeedNaiwa-Installer-1.0.2-win-x64.exe'
  );

  // 403 rate-limit -> Electron net.fetch leaves response.url === "" after redirect, extracts from web JSON
  const fallbackElectronWebJson = await updateChecker.checkForUpdates({
    currentVersion: '1.0.0',
    fetchImpl: async (url) => {
      if (String(url).includes('api.github.com')) {
        return { ok: false, status: 403 };
      }
      return {
        ok: true,
        status: 200,
        url: '',
        json: async () => ({
          id: 464485263,
          tag_name: 'v1.0.2',
          update_url: '/GIHa12/FeedNaiwa/releases/tag/v1.0.2',
        }),
      };
    },
  });
  assert.equal(fallbackElectronWebJson.ok, true);
  assert.equal(fallbackElectronWebJson.status, 'update-available');
  assert.equal(fallbackElectronWebJson.latestVersion, '1.0.2');
  assert.equal(fallbackElectronWebJson.source, 'web-redirect');
  assert.equal(
    fallbackElectronWebJson.installerAsset.downloadUrl,
    'https://github.com/GIHa12/FeedNaiwa/releases/download/v1.0.2/FeedNaiwa-Installer-1.0.2-win-x64.exe'
  );

  // 429 rate-limit -> falls back to web redirect and detects up-to-date
  const fallbackSame = await updateChecker.checkForUpdates({
    currentVersion: '1.0.0',
    fetchImpl: async (url) => {
      if (String(url).includes('api.github.com')) {
        return { ok: false, status: 429 };
      }
      return {
        ok: true,
        status: 200,
        url: 'https://github.com/GIHa12/FeedNaiwa/releases/tag/v1.0.0',
      };
    },
  });
  assert.equal(fallbackSame.ok, true);
  assert.equal(fallbackSame.status, 'up-to-date');
  assert.equal(fallbackSame.hasUpdate, false);
  assert.equal(fallbackSame.source, 'web-redirect');

  // 403 rate-limit + redirect to /releases (no release published yet) -> no-release
  const fallbackNoRelease = await updateChecker.checkForUpdates({
    currentVersion: '1.0.0',
    fetchImpl: async (url) => {
      if (String(url).includes('api.github.com')) {
        return { ok: false, status: 403 };
      }
      return {
        ok: true,
        status: 200,
        url: 'https://github.com/GIHa12/FeedNaiwa/releases',
      };
    },
  });
  assert.equal(fallbackNoRelease.ok, false);
  assert.equal(fallbackNoRelease.status, 'no-release');

  // 403 rate-limit + fallback throws -> cleanly returns rate-limited
  const rateLimited = await updateChecker.checkForUpdates({
    currentVersion: '1.0.0',
    fetchImpl: async (url) => {
      if (String(url).includes('api.github.com')) {
        return { ok: false, status: 403 };
      }
      throw new Error('fallback network down');
    },
  });
  assert.equal(rateLimited.ok, false);
  assert.equal(rateLimited.status, 'rate-limited');

  const networkFail = await updateChecker.checkForUpdates({
    currentVersion: '1.0.0',
    fetchImpl: async () => {
      throw new Error('ECONNRESET');
    },
  });
  assert.equal(networkFail.ok, false);
  assert.equal(networkFail.status, 'network-error');
  assert.match(networkFail.message, /ECONNRESET/);
});

test('extractChangelogSection & buildReleaseNotes: extracts CHANGELOG.md [1.0.0] and appends install/SHA256', () => {
  const changelog = fs.readFileSync(path.join(ROOT_DIR, 'CHANGELOG.md'), 'utf8');
  const section = extractChangelogSection(changelog, 'v1.0.0');
  assert.match(section, /开箱即用 Windows 11/);
  assert.match(section, /100% 回收站安全删除/);

  const notes = buildReleaseNotes({
    version: '1.0.0',
    changelogMarkdown: changelog,
    sha256Text: 'abcd1234  FeedNaiwa-Installer-1.0.0-win-x64.exe',
    installerName: 'FeedNaiwa-Installer-1.0.0-win-x64.exe',
  });
  assert.match(notes, /### 安装与升级说明/);
  assert.match(notes, /FeedNaiwa-Installer-1\.0\.0-win-x64\.exe/);
  assert.match(notes, /### 文件校验（SHA-256）/);
  assert.match(notes, /abcd1234  FeedNaiwa-Installer-1\.0\.0-win-x64\.exe/);

  const fallbackNotes = buildReleaseNotes({
    version: '9.9.9',
    changelogMarkdown: changelog,
  });
  assert.match(fallbackNotes, /发布 FeedNaiwa v9\.9\.9 Windows x64 安装包/);
});

test('build/installer.nsh: preserves UTF-8 BOM (EF BB BF) for NSIS Chinese strings', () => {
  const nshBytes = fs.readFileSync(path.join(ROOT_DIR, 'build', 'installer.nsh'));
  assert.ok(nshBytes.length >= 3);
  assert.equal(nshBytes[0], 0xef);
  assert.equal(nshBytes[1], 0xbb);
  assert.equal(nshBytes[2], 0xbf);
});
