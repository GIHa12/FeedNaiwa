'use strict';

const GITHUB_OWNER = 'GIHa12';
const GITHUB_REPO = 'FeedNaiwa';
const RELEASES_PAGE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
const LATEST_RELEASE_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const LATEST_RELEASE_WEB_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;

/**
 * Parses a SemVer string (e.g. "1.0.0", "v1.2.3", "v1.2.3-beta.1+meta").
 * Returns null if the input is not a valid SemVer 2.0.0 core (+ optional prerelease).
 */
function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;
  if (text[0] === 'v' || text[0] === 'V') {
    text = text.slice(1);
  }

  const plusIdx = text.indexOf('+');
  if (plusIdx !== -1) {
    text = text.slice(0, plusIdx);
  }

  let prereleaseRaw = '';
  const dashIdx = text.indexOf('-');
  if (dashIdx !== -1) {
    prereleaseRaw = text.slice(dashIdx + 1);
    text = text.slice(0, dashIdx);
    if (!prereleaseRaw) return null;
  }

  const coreParts = text.split('.');
  if (coreParts.length !== 3) return null;

  const nums = [];
  for (const part of coreParts) {
    if (!/^(0|[1-9]\d*)$/.test(part)) return null;
    const val = Number(part);
    if (!Number.isSafeInteger(val) || val < 0) return null;
    nums.push(val);
  }

  let prerelease = [];
  if (prereleaseRaw) {
    const segments = prereleaseRaw.split('.');
    for (const seg of segments) {
      if (!/^[0-9A-Za-z-]+$/.test(seg)) return null;
      if (/^\d+$/.test(seg) && seg.length > 1 && seg.startsWith('0')) return null;
    }
    prerelease = segments;
  }

  const normalized = prerelease.length > 0
    ? `${nums[0]}.${nums[1]}.${nums[2]}-${prerelease.join('.')}`
    : `${nums[0]}.${nums[1]}.${nums[2]}`;

  return {
    major: nums[0],
    minor: nums[1],
    patch: nums[2],
    prerelease,
    normalized,
  };
}

function comparePrereleaseSegment(a, b) {
  const aIsNum = /^\d+$/.test(a);
  const bIsNum = /^\d+$/.test(b);
  if (aIsNum && bIsNum) {
    const an = Number(a);
    const bn = Number(b);
    if (an < bn) return -1;
    if (an > bn) return 1;
    return 0;
  }
  if (aIsNum && !bIsNum) return -1;
  if (!aIsNum && bIsNum) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Compares two SemVer strings or parsed SemVer objects according to SemVer 2.0.0.
 * Returns -1, 0, 1, or null if either argument is invalid.
 */
function compareSemver(a, b) {
  const pa = typeof a === 'object' && a !== null && Number.isInteger(a.major) ? a : parseSemver(a);
  const pb = typeof b === 'object' && b !== null && Number.isInteger(b.major) ? b : parseSemver(b);
  if (!pa || !pb) return null;

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const cmp = comparePrereleaseSegment(aPre[i], bPre[i]);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

/**
 * Ensures external links opened from release metadata only target HTTPS GitHub domains.
 */
function isSafeReleaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'github.com' || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

/**
 * Picks the Windows x64 NSIS installer asset from GitHub Release assets.
 */
function selectInstallerAsset(assets) {
  if (!Array.isArray(assets) || assets.length === 0) return null;

  const preferred = assets.find(
    (asset) =>
      asset &&
      typeof asset.name === 'string' &&
      /^FeedNaiwa-Installer-.*-win-x64\.exe$/i.test(asset.name) &&
      isSafeReleaseUrl(asset.browser_download_url)
  );

  const chosen = preferred || assets.find(
    (asset) =>
      asset &&
      typeof asset.name === 'string' &&
      /\.exe$/i.test(asset.name) &&
      isSafeReleaseUrl(asset.browser_download_url)
  );

  if (!chosen) return null;
  return {
    name: chosen.name,
    downloadUrl: chosen.browser_download_url,
    size: typeof chosen.size === 'number' && Number.isFinite(chosen.size) ? chosen.size : null,
  };
}

/**
 * Evaluates a GitHub Release payload against the current installed version.
 */
function evaluateRelease(currentVersion, releasePayload) {
  const parsedCurrent = parseSemver(String(currentVersion || ''));
  const tagName = releasePayload && typeof releasePayload.tag_name === 'string'
    ? releasePayload.tag_name.trim()
    : '';
  const parsedLatest = parseSemver(tagName);
  const releaseUrl = releasePayload && isSafeReleaseUrl(releasePayload.html_url)
    ? releasePayload.html_url
    : RELEASES_PAGE_URL;

  if (!parsedCurrent || !parsedLatest) {
    return {
      ok: false,
      status: 'invalid-response',
      message: '无法解析版本信息',
      releaseUrl,
    };
  }

  const cmp = compareSemver(parsedLatest, parsedCurrent);
  const hasUpdate = cmp > 0;

  return {
    ok: true,
    status: hasUpdate ? 'update-available' : 'up-to-date',
    hasUpdate,
    currentVersion: parsedCurrent.normalized,
    latestVersion: parsedLatest.normalized,
    tagName,
    releaseName: String((releasePayload && releasePayload.name) || tagName),
    releaseUrl,
    publishedAt: (releasePayload && releasePayload.published_at) || null,
    notes: releasePayload && typeof releasePayload.body === 'string' ? releasePayload.body : '',
    installerAsset: selectInstallerAsset(releasePayload && releasePayload.assets),
  };
}

function resolveFetchImpl(fetchImpl) {
  if (typeof fetchImpl === 'function') return fetchImpl;
  try {
    if (process.versions && process.versions.electron) {
      const electron = require('electron');
      if (electron && electron.net && typeof electron.net.fetch === 'function') {
        return electron.net.fetch.bind(electron.net);
      }
    }
  } catch {
    // Fallback to global fetch
  }
  return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
}

/**
 * Extracts a release tag from a GitHub Release URL such as
 * https://github.com/GIHa12/FeedNaiwa/releases/tag/v1.0.0
 */
function extractTagFromReleaseUrl(rawUrl) {
  if (!isSafeReleaseUrl(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const match = parsed.pathname.match(/\/releases\/tag\/([^/?#]+)/i);
    if (!match || !match[1]) return null;
    const decoded = decodeURIComponent(match[1]).trim();
    return decoded || null;
  } catch {
    return null;
  }
}

/**
 * Extracts a release tag from GitHub web `/releases/latest` JSON response
 * (when requested with `Accept: application/json`).
 */
function extractTagFromWebJson(body) {
  if (!body || typeof body !== 'object') return null;

  if (typeof body.tag_name === 'string' && body.tag_name.trim()) {
    return body.tag_name.trim();
  }

  for (const field of [body.update_url, body.delete_url]) {
    if (typeof field === 'string') {
      const match = field.match(/\/releases\/tag\/([^/?#]+)/i);
      if (match && match[1]) {
        try {
          const decoded = decodeURIComponent(match[1]).trim();
          if (decoded) return decoded;
        } catch {
          // Ignore malformed URI component
        }
      }
    }
  }

  return null;
}

function buildFallbackReleasePayload(tagName) {
  const parsed = parseSemver(tagName);
  if (!parsed) return null;

  const encodedTag = encodeURIComponent(tagName);
  const installerName = `FeedNaiwa-Installer-${parsed.normalized}-win-x64.exe`;
  return {
    tag_name: tagName,
    name: `FeedNaiwa ${tagName}`,
    html_url: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tag/${encodedTag}`,
    body: '',
    published_at: null,
    assets: [
      {
        name: installerName,
        browser_download_url: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/${encodedTag}/${installerName}`,
        size: null,
      },
    ],
  };
}

/**
 * Probes `/releases/latest` via Electron `net.request` to read the `redirect` event URL
 * directly (needed because `electron.net.fetch` leaves `response.url` empty on redirects).
 */
function probeElectronRedirect({ webUrl, currentVersion, timeoutMs = 8000 }) {
  return new Promise((resolve) => {
    try {
      if (!(process.versions && process.versions.electron)) {
        resolve(null);
        return;
      }
      const electron = require('electron');
      if (!electron || !electron.net || typeof electron.net.request !== 'function') {
        resolve(null);
        return;
      }

      const req = electron.net.request({
        method: 'HEAD',
        url: webUrl,
        redirect: 'manual',
      });
      req.setHeader('User-Agent', `FeedNaiwa/${currentVersion || '1.0.0'}`);

      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(value);
      };

      const timer = Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
            try { req.abort(); } catch { /* ignore */ }
            finish(null);
          }, timeoutMs)
        : null;

      req.on('redirect', (statusCode, _method, redirectUrl) => {
        try { req.abort(); } catch { /* ignore */ }
        finish({
          status: statusCode,
          url: typeof redirectUrl === 'string' ? redirectUrl.trim() : '',
        });
      });

      req.on('response', (res) => {
        const loc = res.headers && res.headers.location;
        const rawLoc = Array.isArray(loc) ? loc[0] : loc;
        finish({
          status: res.statusCode,
          url: typeof rawLoc === 'string' ? rawLoc.trim() : '',
        });
      });

      req.on('error', () => finish(null));
      req.end();
    } catch {
      resolve(null);
    }
  });
}

function resolveCandidateUrl(rawUrl, locationHeader, baseUrl) {
  let candidateUrl = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!extractTagFromReleaseUrl(candidateUrl) && locationHeader) {
    try {
      candidateUrl = new URL(locationHeader, baseUrl).toString();
    } catch {
      candidateUrl = locationHeader;
    }
  }
  return candidateUrl;
}

/**
 * Fallback update check using the GitHub web `/releases/latest` endpoint (JSON + redirect),
 * which is not subject to the 60 req/hr unauthenticated REST API rate limit.
 */
async function checkViaWebRedirect({
  currentVersion,
  webUrl = LATEST_RELEASE_WEB_URL,
  fetchFn,
  signal,
  timeoutMs = 8000,
  allowElectronRequest = false,
} = {}) {
  try {
    const response = await fetchFn(webUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        Accept: 'application/json',
        'User-Agent': `FeedNaiwa/${currentVersion || '1.0.0'}`,
      },
      signal,
    });

    if (response.status === 404) {
      return {
        ok: false,
        status: 'no-release',
        message: 'GitHub 仓库暂未发布正式版本',
        releaseUrl: RELEASES_PAGE_URL,
      };
    }

    let tagName = null;
    if (response.ok && typeof response.json === 'function') {
      try {
        const jsonBody = await response.json();
        tagName = extractTagFromWebJson(jsonBody);
      } catch {
        // Response was not JSON; fall through to URL/redirect inspection
      }
    }

    const locationHeader =
      response.headers && typeof response.headers.get === 'function'
        ? (response.headers.get('location') || '').trim()
        : '';
    const candidateUrl = resolveCandidateUrl(response.url, locationHeader, webUrl);

    if (!tagName) {
      tagName = extractTagFromReleaseUrl(candidateUrl);
    }

    if (!tagName) {
      if (response.ok && /\/releases\/?$/i.test(candidateUrl)) {
        return {
          ok: false,
          status: 'no-release',
          message: 'GitHub 仓库暂未发布正式版本',
          releaseUrl: RELEASES_PAGE_URL,
        };
      }

      if (allowElectronRequest) {
        const probe = await probeElectronRedirect({ webUrl, currentVersion, timeoutMs });
        if (probe) {
          if (probe.status === 404 || /\/releases\/?$/i.test(probe.url || '')) {
            return {
              ok: false,
              status: 'no-release',
              message: 'GitHub 仓库暂未发布正式版本',
              releaseUrl: RELEASES_PAGE_URL,
            };
          }
          tagName = extractTagFromReleaseUrl(probe.url);
        }
      }
    }

    if (!tagName) {
      return null;
    }

    const payload = buildFallbackReleasePayload(tagName);
    if (!payload) return null;

    const evaluated = evaluateRelease(currentVersion, payload);
    if (!evaluated.ok) return null;
    return {
      ...evaluated,
      source: 'web-redirect',
    };
  } catch {
    return null;
  }
}

/**
 * Queries GitHub Releases latest endpoint without throwing on network/HTTP errors.
 * Automatically falls back to the web `/releases/latest` endpoint on 403/429 rate limits.
 */
async function checkForUpdates({
  currentVersion,
  apiUrl = LATEST_RELEASE_API_URL,
  webUrl = LATEST_RELEASE_WEB_URL,
  timeoutMs = 8000,
  fetchImpl,
} = {}) {
  const fetchFn = resolveFetchImpl(fetchImpl);
  if (!fetchFn) {
    return {
      ok: false,
      status: 'network-error',
      message: '当前运行环境不支持网络请求',
      releaseUrl: RELEASES_PAGE_URL,
    };
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  if (controller && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => controller.abort(), timeoutMs);
  }

  try {
    const signal = controller ? controller.signal : undefined;
    const response = await fetchFn(apiUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `FeedNaiwa/${currentVersion || '1.0.0'}`,
      },
      signal,
    });

    if (response.status === 404) {
      return {
        ok: false,
        status: 'no-release',
        message: 'GitHub 仓库暂未发布正式版本',
        releaseUrl: RELEASES_PAGE_URL,
      };
    }

    if (response.status === 403 || response.status === 429) {
      const fallbackResult = await checkViaWebRedirect({
        currentVersion,
        webUrl,
        fetchFn,
        signal,
        timeoutMs,
        allowElectronRequest: typeof fetchImpl !== 'function',
      });
      if (fallbackResult && (fallbackResult.ok || fallbackResult.status === 'no-release')) {
        return fallbackResult;
      }

      return {
        ok: false,
        status: 'rate-limited',
        message: 'GitHub API 请求频率受限，请稍后再试或直接打开页面查看',
        releaseUrl: RELEASES_PAGE_URL,
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        status: 'http-error',
        message: `GitHub 服务返回异常状态（HTTP ${response.status}）`,
        releaseUrl: RELEASES_PAGE_URL,
      };
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      return {
        ok: false,
        status: 'invalid-response',
        message: 'GitHub 返回了无效的版本响应数据',
        releaseUrl: RELEASES_PAGE_URL,
      };
    }

    return evaluateRelease(currentVersion, payload);
  } catch (err) {
    const isAbort = err && (err.name === 'AbortError' || String(err.message).toLowerCase().includes('abort'));
    return {
      ok: false,
      status: isAbort ? 'timeout' : 'network-error',
      message: isAbort
        ? '检查更新请求超时，请检查网络连接后重试'
        : `无法连接 GitHub 检查更新（${(err && err.message) || '网络异常'}）`,
      releaseUrl: RELEASES_PAGE_URL,
    };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

module.exports = {
  GITHUB_OWNER,
  GITHUB_REPO,
  RELEASES_PAGE_URL,
  LATEST_RELEASE_API_URL,
  LATEST_RELEASE_WEB_URL,
  parseSemver,
  compareSemver,
  isSafeReleaseUrl,
  extractTagFromReleaseUrl,
  extractTagFromWebJson,
  selectInstallerAsset,
  evaluateRelease,
  resolveFetchImpl,
  checkForUpdates,
};
