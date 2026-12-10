'use strict';

// =========================================================================
// 1. CONSTANTS & STORAGE CONFIG
// =========================================================================
const DEFAULT_LETTERS = [];
const STORAGE_KEY = 'lianduan_custom_letters_v1';
const GITHUB_CONFIG_KEY = 'lianduan_github_sync_v1';
const SYNC_DISMISSED_KEY = 'lianduan_sync_dismissed_v1';
const ROLE_OPTIONS = ['标题', '称呼', '正文', '祝颂语', '落款', '日期', '落款与日期'];

// =========================================================================
// 2. APPLICATION STATE
// =========================================================================
let letters = [];
let storageMode = 'api'; // 'github' | 'github-ro' | 'api' | 'local'
let storageEngine = 'json'; // 'github' | 'sqlite' | 'json' | 'localStorage'
let githubConfig = null;
let githubFileSha = null;

let currentView = 'library';
let currentLetter = null;
let editingLetterId = null; // null = create mode, string = edit mode

let examMode = 'sort'; // 'sort' | 'sheet'
let examDifficulty = 'medium'; // 'easy' | 'medium' | 'hard'
let currentExamSegments = []; // Segments shown in current exam (colons stripped in hard mode)
let currentStandardSegments = []; // Same cut boundaries with original colons preserved
let shuffledItems = [];
let sortOrder = [];
let sortUserRanks = [null, null, null, null, null, null];

let timerInterval = null;
let elapsedSeconds = 0;
let editorDraftSegments = [];
let isSavingLetter = false;
const recentRandomIds = new Set();

// =========================================================================
// 3. API & LOCALSTORAGE DATA ADAPTER
// =========================================================================
async function apiRequest(url, options = {}) {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    },
    ...options
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const message = (data && data.error) ? data.error : `Lỗi máy chủ (${res.status})`;
    throw new Error(message);
  }
  return data;
}

function normalizeLetterRawText(raw) {
  return String(raw || '')
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

function getLetterRawText(item) {
  if (!item || typeof item !== 'object') return '';
  if (typeof item.rawText === 'string' && item.rawText.trim()) {
    return normalizeLetterRawText(item.rawText);
  }
  if (Array.isArray(item.segments) && item.segments.length > 0) {
    return normalizeLetterRawText(
      item.segments.map((s) => String(s?.text || '').trim()).filter(Boolean).join('\n')
    );
  }
  return '';
}

function getPreviewSegments(item) {
  const raw = getLetterRawText(item);
  if (raw && window.LetterSplitter && typeof window.LetterSplitter.splitLetterIntoSixSegments === 'function') {
    const split = window.LetterSplitter.splitLetterIntoSixSegments(raw);
    if (split && split.length > 0) return split;
  }
  return Array.isArray(item?.segments) ? item.segments : [];
}

function readLegacyLocalLetters() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return sanitizeImportedArray(parsed);
  } catch {
    return [];
  }
}

function saveLocalLettersFallback() {
  try {
    const defaultIds = new Set(DEFAULT_LETTERS.map((l) => l.id));
    const customOnly = letters.filter((l) => !defaultIds.has(l.id));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(customOnly));
  } catch {
    showToast('Không thể lưu vào trình duyệt. Hãy dùng nút Sao lưu JSON!', 'warning');
  }
}

// --- GITHUB DIRECT SYNC HELPERS ---
function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUtf8(base64) {
  const clean = String(base64 || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function detectGitHubFromHost() {
  const host = window.location.hostname || '';
  if (!host.endsWith('.github.io')) return null;
  const owner = host.replace(/\.github\.io$/, '');
  const parts = window.location.pathname.split('/').filter(Boolean);
  const repo = parts.length > 0 && parts[0] !== 'public' ? parts[0] : `${owner}.github.io`;
  return { owner, repo, branch: 'main', path: 'data/letters.json', token: '' };
}

function loadGitHubConfig() {
  try {
    const raw = localStorage.getItem(GITHUB_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.owner && parsed.repo) {
        return {
          owner: String(parsed.owner).trim(),
          repo: String(parsed.repo).trim(),
          branch: String(parsed.branch || 'main').trim() || 'main',
          path: String(parsed.path || 'data/letters.json').trim() || 'data/letters.json',
          token: String(parsed.token || '').trim()
        };
      }
    }
  } catch {
    // Ignore malformed config
  }
  return detectGitHubFromHost();
}

function saveGitHubConfigToStorage(cfg) {
  githubConfig = cfg;
  if (cfg) {
    localStorage.setItem(GITHUB_CONFIG_KEY, JSON.stringify(cfg));
  } else {
    localStorage.removeItem(GITHUB_CONFIG_KEY);
  }
}

function buildGitHubContentsUrl(cfg, includeRef = true) {
  const encodedPath = cfg.path.split('/').map(encodeURIComponent).join('/');
  const base = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${encodedPath}`;
  return includeRef ? `${base}?ref=${encodeURIComponent(cfg.branch)}` : base;
}

function sanitizeImportedArray(parsed) {
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((item, idx) => {
      if (!item || typeof item.title !== 'string' || !item.title.trim()) return null;
      const rawText = getLetterRawText(item);
      if (!rawText || rawText.replace(/\s+/g, '').length < 12) return null;
      return {
        id: item.id || `letter-${Date.now()}-${idx}`,
        title: item.title.trim(),
        category: item.category || 'Tự thêm (Giáo trình)',
        isCustom: true,
        createdAt: item.createdAt || new Date().toISOString(),
        updatedAt: item.updatedAt || new Date().toISOString(),
        rawText
      };
    })
    .filter(Boolean);
}

async function fetchGitHubLetters(cfg) {
  const headers = {
    Accept: 'application/vnd.github+json'
  };
  if (cfg.token) {
    headers.Authorization = `Bearer ${cfg.token}`;
  }

  const res = await fetch(buildGitHubContentsUrl(cfg, true), {
    headers,
    cache: 'no-store'
  });

  if (res.status === 404) {
    return { items: [], sha: null, missing: true };
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `GitHub API lỗi (${res.status})`);
  }

  githubFileSha = data.sha || null;
  const decoded = data.content ? base64ToUtf8(data.content) : '[]';
  const parsed = JSON.parse(decoded || '[]');
  return { items: sanitizeImportedArray(parsed), sha: data.sha || null, missing: false };
}

async function commitLettersToGitHub(mutatorFn, commitMessage) {
  if (!githubConfig || !githubConfig.owner || !githubConfig.repo || !githubConfig.token) {
    throw new Error('Chưa cấu hình GitHub Token để ghi dữ liệu.');
  }

  const attemptWrite = async () => {
    const latest = await fetchGitHubLetters(githubConfig);
    const nextList = mutatorFn([...latest.items]);
    const payload = {
      message: commitMessage,
      content: utf8ToBase64(JSON.stringify(nextList, null, 2) + '\n'),
      branch: githubConfig.branch
    };
    if (latest.sha) {
      payload.sha = latest.sha;
    }

    const res = await fetch(buildGitHubContentsUrl(githubConfig, false), {
      method: 'PUT',
      headers: {
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${githubConfig.token}`
      },
      body: JSON.stringify(payload)
    });

    const data = await res.json().catch(() => ({}));
    return { res, data, nextList };
  };

  let result = await attemptWrite();
  if (result.res.status === 409) {
    result = await attemptWrite();
  }

  if (!result.res.ok) {
    throw new Error(result.data.message || `Không thể ghi lên GitHub (${result.res.status})`);
  }

  githubFileSha = result.data.content?.sha || null;
  letters = result.nextList;
  saveLocalLettersFallback();
  return result.nextList;
}

async function pullFromGitHub() {
  if (!githubConfig || !githubConfig.owner || !githubConfig.repo) {
    openGitHubSyncModal();
    return;
  }
  try {
    const remote = await fetchGitHubLetters(githubConfig);
    if (remote.missing && !githubConfig.token) {
      const staticItems = await loadStaticLettersJson();
      if (staticItems.length > 0) {
        letters = staticItems;
        renderLibrary();
        showToast(`Đã tải ${letters.length} bài từ bản deploy GitHub Pages (nhập Token nếu muốn đọc/ghi repo riêng tư).`, 'info');
        return;
      }
      showToast('Không đọc được repo (nếu repo ở chế độ Private, hãy bấm "Lưu lên GitHub" để nhập Token).', 'warning');
      return;
    }
    letters = remote.items;
    if (letters.length > 0) {
      saveLocalLettersFallback();
    }
    renderLibrary();
    showToast(`Đã tải ${letters.length} bài mới nhất từ GitHub!`, 'success');
  } catch (err) {
    showToast(err.message || 'Không thể tải dữ liệu từ GitHub.', 'error');
  }
}

function updateStorageBadge() {
  const badge = document.getElementById('storage-status-badge');
  const pullBtn = document.getElementById('btn-github-pull');
  if (!badge) return;

  if (storageMode === 'github') {
    badge.textContent = '● GitHub Sync';
    badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/25 hover:bg-emerald-500/35 text-emerald-100 border border-emerald-300/40 transition cursor-pointer';
    badge.title = `Đang đồng bộ trực tiếp với GitHub (${githubConfig.owner}/${githubConfig.repo})`;
    if (pullBtn) pullBtn.classList.remove('hidden');
  } else if (storageMode === 'github-ro') {
    badge.textContent = '● GitHub (Chỉ đọc)';
    badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-sky-500/25 hover:bg-sky-500/35 text-sky-100 border border-sky-300/40 transition cursor-pointer';
    badge.title = 'Đã tải giáo trình từ GitHub. Nhấn để nhập Token nếu muốn thêm/sửa/xóa lên GitHub.';
    if (pullBtn) pullBtn.classList.remove('hidden');
  } else if (storageMode === 'api') {
    const engineLabel = storageEngine === 'sqlite' ? 'SQLite DB' : 'JSON DB';
    badge.textContent = `● ${engineLabel} (Local)`;
    badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-100 border border-emerald-300/40 transition cursor-pointer';
    badge.title = 'Đang lưu vào DB trên máy này. Nhấn để cấu hình lưu thẳng lên GitHub.';
    if (pullBtn) pullBtn.classList.add('hidden');
  } else {
    badge.textContent = '● Offline (LocalStorage)';
    badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 border border-amber-300/40 transition cursor-pointer';
    badge.title = 'Chưa kết nối GitHub hoặc DB server. Nhấn để cấu hình lưu lên GitHub.';
    if (pullBtn) pullBtn.classList.add('hidden');
  }
}

async function loadStaticLettersJson() {
  for (const candidateUrl of ['./data/letters.json', '../data/letters.json']) {
    try {
      const staticRes = await fetch(candidateUrl, { cache: 'no-store' });
      if (staticRes.ok) {
        const parsed = await staticRes.json();
        const items = sanitizeImportedArray(parsed);
        if (items.length > 0) return items;
      }
    } catch {
      // Try next candidate path
    }
  }
  return [];
}

async function initStorageAndLoadLetters() {
  githubConfig = loadGitHubConfig();
  const isGitHubPages = (window.location.hostname || '').endsWith('.github.io');

  if (githubConfig && githubConfig.owner && githubConfig.repo) {
    try {
      const remote = await fetchGitHubLetters(githubConfig);
      if (!remote.missing && (remote.items.length > 0 || githubConfig.token)) {
        letters = remote.items;
        storageMode = githubConfig.token ? 'github' : 'github-ro';
        storageEngine = 'github';
        if (letters.length > 0) {
          saveLocalLettersFallback();
        }
        updateStorageBadge();
        return;
      }
    } catch {
      // Fallback to static deployed data / local backend below
    }
  }

  if (!isGitHubPages) {
    try {
      const health = await apiRequest('/api/health');
      const data = await apiRequest('/api/letters');
      storageMode = 'api';
      storageEngine = health.engine || data.engine || 'json';
      letters = Array.isArray(data.items) ? data.items : [];
      checkLegacyLocalStorageSync();
      updateStorageBadge();
      return;
    } catch {
      // Fallback to static / localStorage below
    }
  }

  const staticItems = await loadStaticLettersJson();
  storageMode = (githubConfig && githubConfig.owner && githubConfig.repo && !githubConfig.token)
    ? 'github-ro'
    : 'local';
  storageEngine = 'localStorage';

  const localItems = readLegacyLocalLetters();
  const existingIds = new Set(DEFAULT_LETTERS.map((l) => l.id));
  const merged = [...DEFAULT_LETTERS];
  [...localItems, ...staticItems].forEach((item) => {
    if (item && item.id && !existingIds.has(item.id)) {
      existingIds.add(item.id);
      merged.push(item);
    }
  });
  letters = merged;

  updateStorageBadge();
}

function checkLegacyLocalStorageSync() {
  const banner = document.getElementById('local-sync-banner');
  if (!banner || storageMode !== 'api') return;

  if (sessionStorage.getItem(SYNC_DISMISSED_KEY) === '1') {
    banner.classList.add('hidden');
    return;
  }

  const localItems = readLegacyLocalLetters();
  const dbIds = new Set(letters.map((l) => l.id));
  const dbTitles = new Set(letters.map((l) => l.title.trim().toLowerCase()));
  const unsynced = localItems.filter(
    (item) => !dbIds.has(item.id) && !dbTitles.has(item.title.trim().toLowerCase())
  );

  if (unsynced.length > 0) {
    document.getElementById('local-sync-count').textContent = unsynced.length;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

async function syncLegacyLocalStorage() {
  const localItems = readLegacyLocalLetters();
  const dbIds = new Set(letters.map((l) => l.id));
  const dbTitles = new Set(letters.map((l) => l.title.trim().toLowerCase()));
  const unsynced = localItems.filter(
    (item) => !dbIds.has(item.id) && !dbTitles.has(item.title.trim().toLowerCase())
  );

  if (unsynced.length === 0) {
    dismissLocalSyncBanner();
    return;
  }

  try {
    const result = await apiRequest('/api/letters/import', {
      method: 'POST',
      body: JSON.stringify({ items: unsynced })
    });
    const refreshed = await apiRequest('/api/letters');
    letters = Array.isArray(refreshed.items) ? refreshed.items : letters;
    dismissLocalSyncBanner();
    renderLibrary();
    showToast(`Đã đồng bộ ${result.addedCount} bài vào Database!`, 'success');
  } catch (err) {
    showToast(err.message || 'Không thể đồng bộ dữ liệu.', 'error');
  }
}

function dismissLocalSyncBanner() {
  sessionStorage.setItem(SYNC_DISMISSED_KEY, '1');
  const banner = document.getElementById('local-sync-banner');
  if (banner) banner.classList.add('hidden');
}

// =========================================================================
// 4. UTILITY HELPERS
// =========================================================================
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const styles = {
    success: 'bg-emerald-700 text-white border-emerald-600',
    error: 'bg-crimson text-white border-red-600',
    warning: 'bg-amber-600 text-white border-amber-500',
    info: 'bg-ink text-white border-blue-900'
  };
  const toast = document.createElement('div');
  toast.className = `pointer-events-auto px-4 py-3 rounded-xl shadow-lg border text-xs sm:text-sm font-medium transition-all duration-300 transform translate-y-2 opacity-0 ${styles[type] || styles.info}`;
  toast.textContent = message;
  container.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.remove('translate-y-2', 'opacity-0');
  });

  setTimeout(() => {
    toast.classList.add('translate-y-2', 'opacity-0');
    setTimeout(() => toast.remove(), 300);
  }, 3200);
}

function openModal(title, bodyHtml, footerHtml = '') {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = bodyHtml;
  document.getElementById('modal-footer').innerHTML = footerHtml || `
    <button onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-semibold transition">Đóng</button>
  `;
  const overlay = document.getElementById('modal-overlay');
  overlay.classList.remove('hidden');
  overlay.classList.add('flex');
}

function closeModal() {
  const overlay = document.getElementById('modal-overlay');
  overlay.classList.add('hidden');
  overlay.classList.remove('flex');
}

function formatTime(totalSec) {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function startTimer() {
  stopTimer();
  elapsedSeconds = 0;
  const el = document.getElementById('exam-timer');
  if (el) el.textContent = '00:00';
  timerInterval = setInterval(() => {
    elapsedSeconds++;
    const timerEl = document.getElementById('exam-timer');
    if (timerEl) timerEl.textContent = formatTime(elapsedSeconds);
  }, 1000);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  const isAlreadySorted = copy.every((item, idx) => item.correctIndex === idx);
  if (isAlreadySorted && copy.length > 1) {
    [copy[0], copy[copy.length - 1]] = [copy[copy.length - 1], copy[0]];
  }
  return copy;
}

function formatShortDate(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('vi-VN');
}

// =========================================================================
// 5. NAVIGATION & UI HELPERS
// =========================================================================
function switchView(viewName) {
  if (viewName === 'exam' && !currentLetter) {
    startRandomExam();
    return;
  }

  if (viewName !== 'exam') {
    stopTimer();
  }

  currentView = viewName;
  ['library', 'editor', 'exam', 'result'].forEach((v) => {
    const sec = document.getElementById(`view-${v}`);
    if (sec) sec.classList.toggle('hidden', v !== viewName);
  });

  ['library', 'editor', 'exam'].forEach((nav) => {
    const btn = document.getElementById(`nav-${nav}`);
    if (!btn) return;
    const isActive = (nav === viewName) || (nav === 'exam' && viewName === 'result');
    if (isActive) {
      btn.className = 'nav-btn px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition whitespace-nowrap flex items-center gap-1.5 bg-white text-ink shadow-sm';
    } else {
      btn.className = 'nav-btn px-3.5 py-2 rounded-lg text-xs sm:text-sm font-medium transition whitespace-nowrap flex items-center gap-1.5 text-blue-100 hover:bg-white/10';
    }
  });

  if (viewName === 'library') {
    renderLibrary();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function openNewEditor() {
  resetEditMode();
  switchView('editor');
}

// =========================================================================
// 6. VIEW 1: LIBRARY (READ, SEARCH, FILTER, EDIT, DELETE, BACKUP)
// =========================================================================
function renderCategoryFilterOptions() {
  const select = document.getElementById('library-category-filter');
  if (!select) return;
  const previousValue = select.value;
  const categories = Array.from(
    new Set(letters.map((l) => l.category || 'Giáo trình'))
  ).sort((a, b) => a.localeCompare(b, 'vi'));

  select.innerHTML = `<option value="">Tất cả loại thư (${letters.length})</option>` +
    categories.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`).join('');

  if (categories.includes(previousValue)) {
    select.value = previousValue;
  }
}

function renderLibrary() {
  renderCategoryFilterOptions();

  const searchVal = (document.getElementById('library-search')?.value || '').trim().toLowerCase();
  const categoryFilter = document.getElementById('library-category-filter')?.value || '';

  const filtered = letters.filter((item) => {
    if (categoryFilter && (item.category || 'Giáo trình') !== categoryFilter) {
      return false;
    }
    if (!searchVal) return true;
    const textPool = `${item.title} ${item.category} ${getLetterRawText(item)}`.toLowerCase();
    return textPool.includes(searchVal);
  });

  document.getElementById('library-count').textContent = filtered.length;
  const grid = document.getElementById('library-grid');

  if (letters.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full exam-sheet rounded-2xl p-8 sm:p-12 text-center space-y-4">
        <div class="w-14 h-14 mx-auto rounded-2xl bg-blue-50 text-ink flex items-center justify-center text-2xl border border-blue-100">
          📂
        </div>
        <div class="space-y-1 max-w-md mx-auto">
          <h3 class="font-bold text-base text-slate-900">Kho giáo trình đang trống</h3>
          <p class="text-xs sm:text-sm text-slate-500">
            Hãy thêm bài thư tín mẫu từ giáo trình của bạn hoặc nhập bộ đề đã sao lưu để bắt đầu luyện tập.
          </p>
        </div>
        <div class="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          <button onclick="openNewEditor()" class="px-5 py-2.5 rounded-xl bg-ink hover:bg-inkDark text-white text-sm font-semibold shadow-sm transition">
            ＋ Thêm bài đầu tiên
          </button>
          <button onclick="openDataModal()" class="px-4 py-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-sm font-semibold transition">
            💾 Nhập dữ liệu sao lưu
          </button>
        </div>
      </div>`;
    return;
  }

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full exam-sheet rounded-2xl p-10 text-center space-y-2">
        <p class="text-slate-500 text-sm">Không tìm thấy bài thư nào phù hợp với từ khóa hoặc bộ lọc hiện tại.</p>
      </div>`;
    return;
  }

  grid.innerHTML = filtered.map((item) => {
    const rawText = getLetterRawText(item);
    const lines = rawText.split(/\r?\n+/).map((l) => l.trim()).filter(Boolean);
    const previewSnippet = lines[0] || '';
    const bodySnippet = lines.slice(2).join(' ') || lines[1] || '';
    const charCount = rawText.replace(/\s+/g, '').length;
    const updatedLabel = formatShortDate(item.updatedAt || item.createdAt);
    const safeId = escapeHtml(item.id);

    return `
      <article class="exam-sheet rounded-2xl p-5 flex flex-col justify-between gap-4 hover:shadow-md transition">
        <div class="space-y-2.5">
          <div class="flex items-start justify-between gap-2">
            <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-ink border border-blue-200">
              ${escapeHtml(item.category || 'Giáo trình')}
            </span>
            <div class="flex items-center gap-1 shrink-0">
              <button onclick="editLetter('${safeId}')" class="px-2 py-1 rounded-lg text-slate-500 hover:text-ink hover:bg-blue-50 transition flex items-center gap-1 text-xs font-medium" title="Sửa giáo trình" aria-label="Sửa bài này">
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
                <span>Sửa</span>
              </button>
              <button onclick="confirmDeleteLetter('${safeId}')" class="px-2 py-1 rounded-lg text-slate-400 hover:text-crimson hover:bg-red-50 transition flex items-center gap-1 text-xs font-medium" title="Xóa bài này" aria-label="Xóa bài này">
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                <span>Xóa</span>
              </button>
            </div>
          </div>

          <h3 class="font-bold text-base text-slate-900 leading-snug">${escapeHtml(item.title)}</h3>

          <div class="bg-paper rounded-xl p-3 border border-slate-200/80 space-y-1">
            <p class="font-serif-zh text-xs font-bold text-ink truncate">${escapeHtml(previewSnippet)}</p>
            <p class="font-zh text-xs text-slate-600 line-clamp-2 leading-relaxed">${escapeHtml(bodySnippet)}</p>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap gap-1.5 items-center">
              <span class="text-[10px] px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-medium">Nguyên văn · ${charCount} chữ</span>
              <span class="text-[10px] px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium">Tự tách random</span>
            </div>
            ${updatedLabel ? `<span class="text-[10px] text-slate-400">${escapeHtml(updatedLabel)}</span>` : ''}
          </div>
        </div>

        <div class="pt-3 border-t border-slate-100 flex items-center gap-2">
          <button onclick="startExam('${safeId}')" class="flex-1 py-2.5 px-3 rounded-xl bg-ink hover:bg-inkDark text-white text-xs sm:text-sm font-semibold transition">
            Luyện thi ngay
          </button>
          <button onclick="previewLetter('${safeId}')" class="py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs sm:text-sm font-medium transition">
            Xem mẫu
          </button>
        </div>
      </article>
    `;
  }).join('');
}

function renderStandardLetterHtml(segments) {
  return segments.map((seg) => {
    const role = seg.role || '正文';
    const text = escapeHtml(seg.text).replace(/\n/g, '<br/>');
    if (role === '标题') {
      return `<div class="text-center font-bold text-lg text-ink pb-2">${text}</div>`;
    }
    if (role === '称呼') {
      return `<div class="text-left font-semibold">${text}</div>`;
    }
    if (role === '落款' || role === '日期' || role === '落款与日期') {
      return `<div class="text-right font-medium">${text}</div>`;
    }
    const lines = String(seg.text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length <= 1) {
      return `<div class="text-left zh-indent">${text}</div>`;
    }
    return lines.map((line) => {
      const cls = /^敬礼[！!]?$/.test(line) ? 'text-left' : 'text-left zh-indent';
      return `<div class="${cls}">${escapeHtml(line)}</div>`;
    }).join('');
  }).join('');
}

function previewLetter(id) {
  const item = letters.find((l) => l.id === id);
  if (!item) return;
  const safeId = escapeHtml(item.id);
  const rawText = getLetterRawText(item);
  const previewSegments = getPreviewSegments(item);

  const bodyHtml = `
    <div class="space-y-4">
      <div class="bg-paper rounded-xl p-5 sm:p-6 border border-slate-200 font-serif-zh text-sm sm:text-base leading-loose text-slate-900 space-y-2.5">
        ${renderStandardLetterHtml(previewSegments)}
      </div>
      <div class="space-y-1.5">
        <h4 class="text-xs font-bold uppercase tracking-wider text-slate-500">Nguyên văn lưu trong DB</h4>
        <div class="bg-slate-50 p-3.5 rounded-xl border border-slate-200 font-zh text-xs sm:text-sm text-slate-700 leading-relaxed whitespace-pre-line">${escapeHtml(rawText)}</div>
      </div>
    </div>
  `;
  const footerHtml = `
    <button onclick="closeModal(); confirmDeleteLetter('${safeId}')" class="px-3.5 py-2 rounded-xl bg-red-50 hover:bg-red-100 text-crimson text-xs font-semibold transition mr-auto">Xóa bài</button>
    <button onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition">Đóng</button>
    <button onclick="closeModal(); editLetter('${safeId}')" class="px-4 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-ink text-xs font-semibold transition">✏️ Sửa bài</button>
    <button onclick="closeModal(); startExam('${safeId}')" class="px-4 py-2 rounded-xl bg-crimson hover:bg-red-800 text-white text-xs font-semibold transition">Vào phòng thi</button>
  `;
  openModal(item.title, bodyHtml, footerHtml);
}

function confirmDeleteLetter(id) {
  const item = letters.find((l) => l.id === id);
  if (!item) return;
  const safeId = escapeHtml(item.id);
  const bodyHtml = `
    <p class="text-sm text-slate-700">Bạn có chắc chắn muốn xóa bài <strong class="text-slate-900">${escapeHtml(item.title)}</strong> khỏi kho giáo trình không? Hành động này không thể hoàn tác.</p>
  `;
  const footerHtml = `
    <button onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition">Hủy</button>
    <button onclick="deleteLetter('${safeId}')" class="px-4 py-2 rounded-xl bg-crimson hover:bg-red-800 text-white text-xs font-semibold transition">Xác nhận xóa</button>
  `;
  openModal('Xác nhận xóa bài', bodyHtml, footerHtml);
}

async function deleteLetter(id) {
  try {
    const target = letters.find((l) => l.id === id);
    if (storageMode === 'github') {
      await commitLettersToGitHub(
        (list) => list.filter((l) => l.id !== id),
        `Delete curriculum: ${target ? target.title : id}`
      );
    } else if (storageMode === 'api') {
      await apiRequest(`/api/letters/${encodeURIComponent(id)}`, { method: 'DELETE' });
      letters = letters.filter((l) => l.id !== id);
    } else {
      letters = letters.filter((l) => l.id !== id);
      saveLocalLettersFallback();
    }

    if (currentLetter && currentLetter.id === id) {
      currentLetter = null;
    }
    if (editingLetterId === id) {
      resetEditMode();
    }
    closeModal();
    renderLibrary();
    showToast(
      storageMode === 'github'
        ? 'Đã xóa bài và đồng bộ lên GitHub!'
        : 'Đã xóa bài khỏi kho giáo trình.',
      'info'
    );
  } catch (err) {
    showToast(err.message || 'Không thể xóa bài.', 'error');
  }
}

// --- GITHUB SYNC MODAL ---
function openGitHubSyncModal() {
  const cfg = githubConfig || detectGitHubFromHost() || {
    owner: '',
    repo: '',
    branch: 'main',
    path: 'data/letters.json',
    token: ''
  };
  const isConnected = storageMode === 'github';

  const bodyHtml = `
    <div class="space-y-4">
      <div class="p-3.5 rounded-xl bg-blue-50/80 border border-blue-200 text-xs text-slate-700 space-y-1.5 leading-relaxed">
        <div class="font-bold text-ink">Lưu trực tiếp lên GitHub để đồng bộ giữa các máy</div>
        <p>Mỗi khi Thêm / Sửa / Xóa giáo trình, hệ thống sẽ lưu thẳng vào file <code class="px-1 py-0.5 bg-white rounded border border-blue-200">${escapeHtml(cfg.path)}</code> trên repo GitHub của bạn.</p>
        <p class="text-slate-600">
          <strong>Cách lấy Token nhanh:</strong> GitHub → <em>Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token</em> → Chọn đúng repo này → Mục <strong>Permissions → Repository permissions → Contents: Read and write</strong>.
        </p>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label for="gh-owner" class="block text-xs font-semibold text-slate-700 mb-1">GitHub Username (Owner)</label>
          <input id="gh-owner" type="text" value="${escapeHtml(cfg.owner)}" placeholder="vd: doduchau" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-ink/20 focus:border-ink" />
        </div>
        <div>
          <label for="gh-repo" class="block text-xs font-semibold text-slate-700 mb-1">Tên Repository</label>
          <input id="gh-repo" type="text" value="${escapeHtml(cfg.repo)}" placeholder="vd: onthi-tieng-trung" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-ink/20 focus:border-ink" />
        </div>
        <div>
          <label for="gh-branch" class="block text-xs font-semibold text-slate-700 mb-1">Nhánh (Branch)</label>
          <input id="gh-branch" type="text" value="${escapeHtml(cfg.branch || 'main')}" placeholder="main" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-ink/20 focus:border-ink" />
        </div>
        <div>
          <label for="gh-path" class="block text-xs font-semibold text-slate-700 mb-1">File dữ liệu trên repo</label>
          <input id="gh-path" type="text" value="${escapeHtml(cfg.path || 'data/letters.json')}" placeholder="data/letters.json" class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ink/20 focus:border-ink" />
        </div>
      </div>

      <div>
        <label for="gh-token" class="block text-xs font-semibold text-slate-700 mb-1">GitHub Personal Access Token (chỉ lưu trong trình duyệt máy này)</label>
        <input id="gh-token" type="password" value="${escapeHtml(cfg.token || '')}" placeholder="github_pat_... hoặc ghp_..." class="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ink/20 focus:border-ink" />
      </div>
    </div>
  `;

  const footerHtml = `
    ${isConnected ? `<button onclick="disconnectGitHubSync()" class="px-3.5 py-2 rounded-xl bg-red-50 hover:bg-red-100 text-crimson text-xs font-semibold transition mr-auto">Ngắt kết nối GitHub</button>` : ''}
    <button onclick="closeModal()" class="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition">Đóng</button>
    <button id="gh-connect-btn" onclick="connectGitHubSync()" class="px-4 py-2 rounded-xl bg-ink hover:bg-inkDark text-white text-xs font-semibold transition">
      ☁️ Kết nối &amp; Đồng bộ ngay
    </button>
  `;

  openModal('Cấu hình Lưu trực tiếp lên GitHub', bodyHtml, footerHtml);
}

async function connectGitHubSync() {
  const owner = (document.getElementById('gh-owner')?.value || '').trim();
  const repo = (document.getElementById('gh-repo')?.value || '').trim();
  const branch = (document.getElementById('gh-branch')?.value || 'main').trim() || 'main';
  const filePath = (document.getElementById('gh-path')?.value || 'data/letters.json').trim() || 'data/letters.json';
  const token = (document.getElementById('gh-token')?.value || '').trim();

  if (!owner || !repo || !token) {
    showToast('Vui lòng nhập đầy đủ Username, tên Repository và Token.', 'warning');
    return;
  }

  const btn = document.getElementById('gh-connect-btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Đang kết nối...';
  }

  const candidateCfg = { owner, repo, branch, path: filePath, token };

  try {
    const remote = await fetchGitHubLetters(candidateCfg);
    saveGitHubConfigToStorage(candidateCfg);
    storageMode = 'github';
    storageEngine = 'github';

    const remoteIds = new Set(remote.items.map((l) => l.id));
    const localExtra = letters.filter((l) => !remoteIds.has(l.id));

    if (localExtra.length > 0 || remote.missing) {
      await commitLettersToGitHub(
        (latestList) => {
          const ids = new Set(latestList.map((i) => i.id));
          const merged = [...latestList];
          localExtra.forEach((item) => {
            if (!ids.has(item.id)) {
              merged.unshift(item);
            }
          });
          return merged;
        },
        `Sync ${localExtra.length} local curriculum items to GitHub`
      );
    } else {
      letters = remote.items;
      saveLocalLettersFallback();
    }

    updateStorageBadge();
    closeModal();
    renderLibrary();
    showToast(`Đã kết nối GitHub (${owner}/${repo})! Kho đề hiện có ${letters.length} bài.`, 'success');
  } catch (err) {
    showToast(`Kết nối GitHub thất bại: ${err.message}`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '☁️ Kết nối & Đồng bộ ngay';
    }
  }
}

async function disconnectGitHubSync() {
  saveGitHubConfigToStorage(null);
  githubFileSha = null;
  await initStorageAndLoadLetters();
  closeModal();
  renderLibrary();
  showToast('Đã ngắt kết nối GitHub trên trình duyệt này.', 'info');
}

// --- BACKUP & RESTORE (JSON) ---
function openDataModal() {
  const exportData = JSON.stringify(letters, null, 2);
  const bodyHtml = `
    <div class="space-y-5">
      <div class="space-y-2">
        <h4 class="font-bold text-sm text-ink">1. Sao lưu bộ đề hiện có (JSON)</h4>
        <p class="text-xs text-slate-500 leading-relaxed">
          Sao chép hoặc tải tệp JSON để sao lưu kho giáo trình hoặc chuyển sang máy khác.
        </p>
        <textarea id="export-json-box" readonly rows="5" class="w-full p-3 rounded-xl border border-slate-200 bg-slate-50 font-mono text-xs text-slate-700 focus:outline-none">${escapeHtml(exportData)}</textarea>
        <div class="flex flex-wrap gap-2">
          <button onclick="copyExportJson()" class="px-3.5 py-2 rounded-xl bg-ink hover:bg-inkDark text-white text-xs font-semibold transition">
            📋 Sao chép mã JSON
          </button>
          <button onclick="downloadExportJson()" class="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold transition">
            ⬇️ Tải tệp .json
          </button>
        </div>
      </div>

      <div class="border-t border-slate-100 pt-4 space-y-2">
        <h4 class="font-bold text-sm text-ink">2. Khôi phục / Nhập bộ đề từ mã JSON</h4>
        <p class="text-xs text-slate-500">Dán mã JSON bạn đã sao lưu vào ô bên dưới rồi bấm Nhập dữ liệu.</p>
        <textarea id="import-json-box" rows="4" placeholder='[{"id": "...", "title": "...", "segments": [...]}]' class="w-full p-3 rounded-xl border border-slate-200 bg-white font-mono text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-ink/20"></textarea>
        <div class="flex justify-end">
          <button onclick="importJsonData()" class="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold transition">
            📥 Nhập &amp; Lưu vào kho đề
          </button>
        </div>
      </div>
    </div>
  `;
  openModal('Sao lưu & Khôi phục dữ liệu Giáo trình', bodyHtml);
}

function copyExportJson() {
  const box = document.getElementById('export-json-box');
  if (!box) return;
  box.focus();
  box.select();
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(box.value);
    } else {
      document.execCommand('copy');
    }
    showToast('Đã sao chép mã JSON bộ đề!', 'success');
  } catch {
    showToast('Không thể tự động sao chép, bạn hãy bôi đen và Ctrl+C thủ công.', 'warning');
  }
}

function downloadExportJson() {
  try {
    const blob = new Blob([JSON.stringify(letters, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kho_de_lianduan_chengpian.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Đang tải xuống tệp sao lưu .json!', 'success');
  } catch {
    showToast('Không thể tải tệp. Hãy dùng nút "Sao chép mã JSON".', 'warning');
  }
}

async function importJsonData() {
  const raw = (document.getElementById('import-json-box')?.value || '').trim();
  if (!raw) {
    showToast('Vui lòng dán mã JSON trước khi nhập.', 'warning');
    return;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error('Dữ liệu JSON phải là một mảng.');
    }

    if (storageMode === 'github') {
      const sanitized = sanitizeImportedArray(parsed);
      if (sanitized.length === 0) {
        showToast('Không có bài hợp lệ (mỗi bài cần có tên và đủ 6 đoạn).', 'warning');
        return;
      }
      let addedCount = 0;
      await commitLettersToGitHub((latestList) => {
        const existingIds = new Set(latestList.map((l) => l.id));
        const merged = [...latestList];
        sanitized.forEach((item, idx) => {
          const safeId = existingIds.has(item.id) ? `imported-${Date.now()}-${idx}` : item.id;
          existingIds.add(safeId);
          merged.push({ ...item, id: safeId });
          addedCount++;
        });
        return merged;
      }, `Import ${sanitized.length} curriculum items`);

      closeModal();
      renderLibrary();
      showToast(`Đã nhập và lưu ${addedCount} bài lên GitHub!`, 'success');
      return;
    }

    if (storageMode === 'api') {
      const result = await apiRequest('/api/letters/import', {
        method: 'POST',
        body: JSON.stringify({ items: parsed })
      });
      if (result.addedCount === 0) {
        showToast('Không có bài hợp lệ (mỗi bài cần có tên và đủ 6 đoạn).', 'warning');
        return;
      }
      const refreshed = await apiRequest('/api/letters');
      letters = Array.isArray(refreshed.items) ? refreshed.items : letters;
      closeModal();
      renderLibrary();
      showToast(`Đã nhập thành công ${result.addedCount} bài vào Database!`, 'success');
      return;
    }

    const sanitized = sanitizeImportedArray(parsed);
    const existingIds = new Set(letters.map((l) => l.id));
    let addedCount = 0;

    sanitized.forEach((item, idx) => {
      const safeId = (item.id && !existingIds.has(item.id)) ? item.id : `imported-${Date.now()}-${idx}`;
      existingIds.add(safeId);
      letters.push({
        ...item,
        id: safeId
      });
      addedCount++;
    });

    if (addedCount === 0) {
      showToast('Không có bài hợp lệ (mỗi bài cần có tên và nội dung giáo trình).', 'warning');
      return;
    }

    saveLocalLettersFallback();
    closeModal();
    renderLibrary();
    showToast(`Đã nhập thành công ${addedCount} bài vào kho đề!`, 'success');
  } catch (err) {
    showToast(err.message || 'Mã JSON không hợp lệ. Vui lòng kiểm tra lại.', 'error');
  }
}

// =========================================================================
// 7. VIEW 2: EDITOR (CREATE & EDIT CURRICULUM + 6-SEGMENT AUTO-SPLITTER)
// =========================================================================
function setCategorySelectValue(category) {
  const select = document.getElementById('editor-category');
  if (!select) return;
  const target = category || 'Tự thêm (Giáo trình)';
  const hasOption = Array.from(select.options).some((opt) => opt.value === target);
  if (!hasOption) {
    const opt = document.createElement('option');
    opt.value = target;
    opt.textContent = target;
    select.appendChild(opt);
  }
  select.value = target;
}

function updateEditorModeUi() {
  const banner = document.getElementById('editor-edit-banner');
  const editingName = document.getElementById('editor-editing-name');
  const heading = document.getElementById('editor-heading');
  const saveBtn = document.getElementById('editor-save-btn');
  const saveStartBtn = document.getElementById('editor-save-start-btn');
  const cancelBtn = document.getElementById('editor-cancel-btn');

  if (editingLetterId) {
    const target = letters.find((l) => l.id === editingLetterId);
    banner.classList.remove('hidden');
    editingName.textContent = target ? target.title : '';
    heading.textContent = 'Chỉnh sửa giáo trình (Lưu nguyên văn)';
    saveBtn.textContent = 'Lưu thay đổi';
    saveStartBtn.innerHTML = '<span>🚀</span> Lưu thay đổi &amp; Làm bài ngay';
    cancelBtn.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
    editingName.textContent = '';
    heading.textContent = 'Thêm bài giáo trình mới (Lưu nguyên văn)';
    saveBtn.textContent = 'Lưu vào Kho đề';
    saveStartBtn.innerHTML = '<span>🚀</span> Lưu &amp; Làm bài ngay';
    cancelBtn.classList.add('hidden');
  }
}

function editLetter(id) {
  const item = letters.find((l) => l.id === id);
  if (!item) {
    showToast('Không tìm thấy bài để sửa.', 'error');
    return;
  }

  editingLetterId = item.id;
  document.getElementById('editor-title').value = item.title;
  setCategorySelectValue(item.category);
  document.getElementById('editor-raw').value = getLetterRawText(item);

  editorDraftSegments = [];
  document.getElementById('editor-segments-panel').classList.add('hidden');
  document.getElementById('editor-segments-list').innerHTML = '';
  updateEditorModeUi();
  switchView('editor');
}

function resetEditMode() {
  editingLetterId = null;
  clearEditor();
  updateEditorModeUi();
}

function cancelEditMode() {
  resetEditMode();
  switchView('library');
}

function fillSampleToEditor() {
  document.getElementById('editor-title').value = 'Bài mẫu - Thư hỏi giá sản phẩm (询盘信)';
  setCategorySelectValue('询盘信 (Hỏi giá)');
  document.getElementById('editor-raw').value =
`关于咨询贵公司新款蓝牙耳机的函
尊敬的华兴电子有限公司销售部经理：
您好！我们在今年春季广交会上了解到贵公司生产的新款降噪蓝牙耳机，其外观设计和音质表现都非常出色，非常符合我司在越南市场的销售需求。
烦请贵方尽快提供该产品的详细报价单、最低起订量、付款方式以及最早交货期。如果价格具有竞争力，我司计划先试订2000套。期待您的早日回复！
越南明光商贸有限公司采购部
2025年5月18日`;
  showToast('Đã dán văn bản mẫu. Hãy bấm "Tự động tách thành 6 đoạn"!', 'info');
}

function clearEditor() {
  document.getElementById('editor-title').value = '';
  setCategorySelectValue('Tự thêm (Giáo trình)');
  document.getElementById('editor-raw').value = '';
  editorDraftSegments = [];
  document.getElementById('editor-segments-panel').classList.add('hidden');
  document.getElementById('editor-segments-list').innerHTML = '';
}

function detectSegmentRole(text, idx, total) {
  if (window.LetterSplitter && typeof window.LetterSplitter.detectSegmentRole === 'function') {
    return window.LetterSplitter.detectSegmentRole(text, idx, total);
  }
  return '正文';
}

function autoSplitText() {
  const raw = document.getElementById('editor-raw').value.trim();
  if (!raw) {
    showToast('Vui lòng dán nội dung bức thư tiếng Trung trước khi xem thử.', 'warning');
    return;
  }

  const segments = window.LetterSplitter.splitLetterIntoSixSegments(raw);
  if (!segments || segments.length < 6) {
    showToast('Nội dung quá ngắn hoặc chưa đủ câu để tách thành 6 đoạn. Vui lòng kiểm tra lại.', 'warning');
    return;
  }

  editorDraftSegments = segments;
  renderEditorSegments();
  document.getElementById('editor-segments-panel').classList.remove('hidden');
  showToast('Đã xem thử tách thành 6 đoạn! Bản lưu trong kho vẫn giữ nguyên văn gốc.', 'info');
}

function renderEditorSegments() {
  const container = document.getElementById('editor-segments-list');
  container.innerHTML = editorDraftSegments.map((seg, idx) => `
    <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-start gap-2.5">
      <span class="px-2 py-0.5 rounded-lg bg-ink text-white text-xs font-bold shrink-0">Đoạn ${idx + 1}</span>
      <span class="px-2 py-0.5 rounded-lg bg-blue-50 text-ink border border-blue-200 text-xs font-zh font-semibold shrink-0">${escapeHtml(seg.role)}</span>
      <div class="font-zh text-xs sm:text-sm text-slate-800 leading-relaxed whitespace-pre-line">${escapeHtml(seg.text)}</div>
    </div>
  `).join('');
}

async function saveCustomLetter(startImmediately) {
  if (isSavingLetter) return;

  const title = document.getElementById('editor-title').value.trim();
  const category = document.getElementById('editor-category').value;
  const rawText = normalizeLetterRawText(document.getElementById('editor-raw').value);

  if (!title) {
    showToast('Vui lòng nhập tên bài ôn tập trước khi lưu.', 'warning');
    document.getElementById('editor-title').focus();
    return;
  }

  if (!rawText || rawText.replace(/\s+/g, '').length < 12) {
    showToast('Vui lòng dán toàn bộ nội dung giáo trình (tối thiểu 12 ký tự).', 'warning');
    document.getElementById('editor-raw').focus();
    return;
  }

  const testSplit = window.LetterSplitter.splitLetterIntoSixSegments(rawText);
  if (!testSplit || testSplit.length < 6) {
    showToast('Nội dung hiện tại chưa đủ độ dài/câu để tách thành 6 đoạn khi luyện thi.', 'warning');
    document.getElementById('editor-raw').focus();
    return;
  }

  isSavingLetter = true;
  const saveBtn = document.getElementById('editor-save-btn');
  const saveStartBtn = document.getElementById('editor-save-start-btn');
  if (saveBtn) saveBtn.disabled = true;
  if (saveStartBtn) saveStartBtn.disabled = true;

  try {
    let savedItem = null;
    const isEditing = Boolean(editingLetterId);

    if (isEditing) {
      if (storageMode === 'github') {
        await commitLettersToGitHub((list) => {
          const idx = list.findIndex((l) => l.id === editingLetterId);
          const now = new Date().toISOString();
          if (idx === -1) {
            savedItem = {
              id: editingLetterId,
              title,
              category,
              isCustom: true,
              rawText,
              createdAt: now,
              updatedAt: now
            };
            return [savedItem, ...list];
          }
          savedItem = {
            ...list[idx],
            title,
            category,
            rawText,
            updatedAt: now
          };
          delete savedItem.segments;
          list[idx] = savedItem;
          return list;
        }, `Update curriculum: ${title}`);
      } else if (storageMode === 'api') {
        const res = await apiRequest(`/api/letters/${encodeURIComponent(editingLetterId)}`, {
          method: 'PUT',
          body: JSON.stringify({ title, category, rawText })
        });
        savedItem = res.item;
        letters = letters.map((l) => (l.id === savedItem.id ? savedItem : l));
      } else {
        const idx = letters.findIndex((l) => l.id === editingLetterId);
        if (idx === -1) throw new Error('Không tìm thấy bài cần sửa.');
        savedItem = {
          ...letters[idx],
          title,
          category,
          rawText,
          updatedAt: new Date().toISOString()
        };
        delete savedItem.segments;
        letters = letters.map((l) => (l.id === savedItem.id ? savedItem : l));
        saveLocalLettersFallback();
      }

      if (currentLetter && currentLetter.id === savedItem.id) {
        currentLetter = savedItem;
      }
      showToast(
        storageMode === 'github'
          ? 'Đã cập nhật nguyên văn và lưu thẳng lên GitHub!'
          : 'Đã cập nhật bài giáo trình thành công!',
        'success'
      );
    } else {
      if (storageMode === 'github') {
        const now = new Date().toISOString();
        savedItem = {
          id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title,
          category,
          isCustom: true,
          rawText,
          createdAt: now,
          updatedAt: now
        };
        await commitLettersToGitHub(
          (list) => [savedItem, ...list],
          `Add curriculum: ${title}`
        );
      } else if (storageMode === 'api') {
        const res = await apiRequest('/api/letters', {
          method: 'POST',
          body: JSON.stringify({ title, category, rawText })
        });
        savedItem = res.item;
        letters.unshift(savedItem);
      } else {
        const now = new Date().toISOString();
        savedItem = {
          id: `custom-${Date.now()}`,
          title,
          category,
          isCustom: true,
          rawText,
          createdAt: now,
          updatedAt: now
        };
        letters.unshift(savedItem);
        saveLocalLettersFallback();
      }

      showToast(
        storageMode === 'github'
          ? 'Đã lưu nguyên văn mới trực tiếp lên GitHub!'
          : 'Đã lưu nguyên văn vào Kho Giáo Trình!',
        'success'
      );
    }

    resetEditMode();

    if (startImmediately && savedItem) {
      startExam(savedItem.id);
    } else {
      switchView('library');
    }
  } catch (err) {
    showToast(err.message || 'Lỗi khi lưu bài giáo trình.', 'error');
  } finally {
    isSavingLetter = false;
    if (saveBtn) saveBtn.disabled = false;
    if (saveStartBtn) saveStartBtn.disabled = false;
  }
}

// =========================================================================
// 8. VIEW 3: EXAM WORKSPACE (MODE 1: QUICK SORT & MODE 2: 答题卡)
// =========================================================================
function updateDifficultyUi() {
  const levels = {
    easy: {
      btnId: 'diff-btn-easy',
      activeClass: 'px-3 py-1.5 rounded-lg text-xs font-semibold transition bg-emerald-600 text-white shadow-sm',
      hintClass: 'text-xs px-3 py-2 rounded-xl bg-emerald-50/70 border border-emerald-200 text-emerald-900 flex flex-wrap items-center justify-between gap-2',
      desc: '🌱 Mức Dễ: Tách theo bố cục chuẩn ổn định (标题 – 称呼 – 3×正文 – 落款与日期), giữ nguyên toàn bộ dấu câu.'
    },
    medium: {
      btnId: 'diff-btn-medium',
      activeClass: 'px-3 py-1.5 rounded-lg text-xs font-semibold transition bg-ink text-white shadow-sm',
      hintClass: 'text-xs px-3 py-2 rounded-xl bg-blue-50/70 border border-blue-200 text-ink flex flex-wrap items-center justify-between gap-2',
      desc: '⚡ Mức Trung bình: Tự động cắt ngẫu nhiên phần 正文 theo ranh giới câu & luân phiên tách/gộp 落款与日期, giữ dấu :.'
    },
    hard: {
      btnId: 'diff-btn-hard',
      activeClass: 'px-3 py-1.5 rounded-lg text-xs font-semibold transition bg-crimson text-white shadow-sm',
      hintClass: 'text-xs px-3 py-2 rounded-xl bg-red-50/80 border border-red-200 text-crimson flex flex-wrap items-center justify-between gap-2',
      desc: '🔥 Mức Khó: Tách ngẫu nhiên sâu theo cả mệnh đề/mục liệt kê VÀ bỏ toàn bộ dấu : / ： trên đề bài để tăng độ thử thách.'
    }
  };

  Object.keys(levels).forEach((lvl) => {
    const btn = document.getElementById(levels[lvl].btnId);
    if (!btn) return;
    btn.className = lvl === examDifficulty
      ? levels[lvl].activeClass
      : 'px-3 py-1.5 rounded-lg text-xs font-medium transition text-slate-600 hover:text-slate-900';
  });

  const hintBox = document.getElementById('exam-difficulty-hint');
  const descEl = document.getElementById('exam-difficulty-desc');
  if (hintBox && descEl) {
    hintBox.className = levels[examDifficulty].hintClass;
    descEl.textContent = levels[examDifficulty].desc;
  }
}

function setExamDifficulty(level) {
  if (!['easy', 'medium', 'hard'].includes(level)) return;
  examDifficulty = level;

  const hintsToggle = document.getElementById('toggle-role-hints');
  if (hintsToggle) {
    hintsToggle.checked = level !== 'hard';
  }

  updateDifficultyUi();

  if (currentLetter) {
    startExam(currentLetter.id);
    const labelMap = { easy: 'Dễ', medium: 'Trung bình', hard: 'Khó (Bỏ dấu :)' };
    showToast(`Đã chuyển sang mức ${labelMap[level]} và tách lại đề ngẫu nhiên!`, 'info');
  }
}

function startExam(letterId) {
  const found = letters.find((l) => l.id === letterId);
  if (!found) {
    showToast('Không tìm thấy bài thi này.', 'error');
    return;
  }
  currentLetter = found;

  const rawText = getLetterRawText(currentLetter);
  const splitResult = window.LetterSplitter.splitLetterByDifficulty(rawText, examDifficulty);
  currentExamSegments = splitResult.examSegments;
  currentStandardSegments = splitResult.standardSegments;

  const baseItems = currentExamSegments.map((seg, idx) => ({
    correctIndex: idx,
    role: seg.role,
    text: seg.text,
    checked: false
  }));
  const shuffled = shuffleArray(baseItems).map((item, idx) => ({
    ...item,
    displayNum: idx + 1
  }));

  shuffledItems = shuffled;
  sortOrder = [...shuffledItems];
  sortUserRanks = [null, null, null, null, null, null];

  const currentIndex = letters.findIndex((l) => l.id === currentLetter.id);
  const posBadge = document.getElementById('exam-position-badge');
  if (posBadge) {
    posBadge.textContent = currentIndex !== -1 ? `Bài ${currentIndex + 1} / ${letters.length}` : '';
  }
  updateSequentialExamButtons();

  document.getElementById('exam-category-badge').textContent = currentLetter.category || 'Giáo trình';
  document.getElementById('exam-title').textContent = currentLetter.title;

  const seqInput = document.getElementById('sheet-seq-input');
  if (seqInput) seqInput.value = '';

  switchView('exam');
  setExamMode(examMode);
  updateDifficultyUi();
  renderSortableList();
  renderSheetSourceList();
  renderSheetInputs(true);
  renderQuickSeqButtons();
  startTimer();
}

function updateSequentialExamButtons() {
  const canNavigate = letters.length > 1;
  ['btn-exam-prev', 'btn-exam-next', 'btn-res-prev', 'btn-res-next'].forEach((btnId) => {
    const btn = document.getElementById(btnId);
    if (btn) btn.disabled = !canNavigate;
  });
}

function navigateExamByOffset(delta) {
  if (letters.length === 0) {
    showToast('Kho đề đang trống. Hãy thêm ít nhất 1 bài trước khi vào Phòng Thi!', 'warning');
    openNewEditor();
    return;
  }

  if (letters.length === 1) {
    startExam(letters[0].id);
    showToast('Kho hiện chỉ có 1 bài — đã trộn lại thứ tự bài hiện tại!', 'info');
    return;
  }

  const currentIdx = currentLetter ? letters.findIndex((l) => l.id === currentLetter.id) : 0;
  const safeIdx = currentIdx === -1 ? 0 : currentIdx;
  const nextIdx = (safeIdx + delta + letters.length) % letters.length;
  const nextLetter = letters[nextIdx];

  startExam(nextLetter.id);
  const dirLabel = delta < 0 ? 'bài trước' : 'bài tiếp theo';
  showToast(`Chuyển sang ${dirLabel} (${nextIdx + 1}/${letters.length}): ${nextLetter.title}`, 'info');
}

function startRandomExam() {
  if (letters.length === 0) {
    showToast('Kho đề đang trống. Hãy thêm ít nhất 1 bài trước khi vào Phòng Thi!', 'warning');
    openNewEditor();
    return;
  }

  if (letters.length === 1) {
    startExam(letters[0].id);
    showToast('Kho hiện chỉ có 1 bài — đã trộn lại thứ tự bài hiện tại!', 'info');
    return;
  }

  const currentId = currentLetter ? currentLetter.id : null;
  let pool = letters.filter((l) => l.id !== currentId && !recentRandomIds.has(l.id));
  if (pool.length === 0) {
    recentRandomIds.clear();
    if (currentId) recentRandomIds.add(currentId);
    pool = letters.filter((l) => l.id !== currentId);
  }

  const picked = pool[Math.floor(Math.random() * pool.length)];
  recentRandomIds.add(picked.id);
  startExam(picked.id);
  showToast(`🎲 Đã đổi sang bài ngẫu nhiên: ${picked.title}`, 'info');
}

function reshuffleCurrentExam() {
  if (!currentLetter) return;
  startExam(currentLetter.id);
  showToast('Đã trộn lại thứ tự 6 đoạn văn!', 'info');
}

function retryCurrentExam() {
  if (!currentLetter) {
    switchView('library');
    return;
  }
  startExam(currentLetter.id);
}

function setExamMode(mode) {
  examMode = mode;
  const sortPanel = document.getElementById('exam-mode-sort');
  const sheetPanel = document.getElementById('exam-mode-sheet');
  const sheetControls = document.getElementById('mode-sheet-controls');
  const btnSort = document.getElementById('mode-btn-sort');
  const btnSheet = document.getElementById('mode-btn-sheet');

  if (mode === 'sort') {
    sortPanel.classList.remove('hidden');
    sheetPanel.classList.add('hidden');
    sheetControls.classList.add('hidden');
    btnSort.className = 'px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition bg-white text-ink shadow-sm';
    btnSheet.className = 'px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition text-slate-600 hover:text-slate-900';
  } else {
    sortPanel.classList.add('hidden');
    sheetPanel.classList.remove('hidden');
    sheetControls.classList.remove('hidden');
    btnSheet.className = 'px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition bg-crimson text-white shadow-sm';
    btnSort.className = 'px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition text-slate-600 hover:text-slate-900';
  }
}

function renderSortableList() {
  const container = document.getElementById('sortable-list');
  container.innerHTML = sortOrder.map((item, pos) => {
    return `
    <div
      data-pos="${pos}"
      class="sort-card flex flex-col sm:flex-row sm:items-center gap-3 p-3.5 sm:p-4 rounded-xl bg-white border border-slate-200 hover:border-ink/40 shadow-sm transition"
    >
      <div class="flex items-start gap-3 flex-1 min-w-0">
        <div class="flex flex-col items-center gap-1 shrink-0">
          <span class="text-[10px] font-semibold text-slate-400 uppercase">Đoạn</span>
          <span class="w-7 h-7 rounded-lg bg-slate-100 text-slate-700 font-bold text-xs flex items-center justify-center border border-slate-200">${pos + 1}</span>
        </div>

        <div class="flex-1 min-w-0 font-zh text-sm sm:text-base text-slate-800 leading-relaxed break-words">
          ${escapeHtml(item.text).replace(/\n/g, '<br/>')}
        </div>
      </div>

      <div id="sort-pos-picker-${pos}" tabindex="-1" class="flex flex-col items-start sm:items-end gap-1.5 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100 focus:outline-none">
        <span class="text-[10px] font-semibold text-slate-500 whitespace-nowrap">Chọn số thứ tự:</span>
        <div class="grid grid-cols-6 sm:grid-cols-3 gap-1.5" role="group" aria-label="Chọn số thứ tự từ 1 đến 6 cho đoạn ${pos + 1}">
          ${[1, 2, 3, 4, 5, 6].map((num) => `
            <button
              type="button"
              id="sort-pos-btn-${pos}-${num}"
              onclick="selectSortPosition(${pos}, ${num})"
              class="w-9 h-9 rounded-full border-2 font-mono font-bold text-sm transition flex items-center justify-center select-none"
              aria-pressed="false"
            >${num}</button>
          `).join('')}
        </div>
      </div>
    </div>
  `;
  }).join('');

  updateSortRanksStatus();
}

function updateSortRanksStatus() {
  const counts = {};
  sortUserRanks.forEach((rank) => {
    if (rank !== null) {
      counts[rank] = (counts[rank] || 0) + 1;
    }
  });

  const duplicateRanks = Object.keys(counts)
    .filter((k) => counts[k] > 1)
    .map(Number)
    .sort((a, b) => a - b);

  sortUserRanks.forEach((selectedRank, idx) => {
    for (let num = 1; num <= 6; num++) {
      const btn = document.getElementById(`sort-pos-btn-${idx}-${num}`);
      if (!btn) continue;

      const isSelected = selectedRank === num;
      const isDuplicate = isSelected && counts[num] > 1;
      const isUsedElsewhere = !isSelected && (counts[num] || 0) > 0;

      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      if (isDuplicate) {
        btn.className = 'w-9 h-9 rounded-full border-2 border-crimson bg-crimson text-white font-mono font-bold text-sm shadow-sm ring-2 ring-red-200 transition flex items-center justify-center select-none';
      } else if (isSelected) {
        btn.className = 'w-9 h-9 rounded-full border-2 border-ink bg-ink text-white font-mono font-bold text-sm shadow-sm transition flex items-center justify-center select-none';
      } else if (isUsedElsewhere) {
        btn.className = 'w-9 h-9 rounded-full border-2 border-slate-200 bg-slate-100 text-slate-400 hover:border-ink/50 hover:text-ink font-mono font-bold text-sm transition flex items-center justify-center select-none';
      } else {
        btn.className = 'w-9 h-9 rounded-full border-2 border-slate-300 bg-white text-slate-700 hover:border-ink hover:bg-blue-50 font-mono font-bold text-sm transition flex items-center justify-center select-none';
      }
    }
  });

  const filledCount = sortUserRanks.filter((r) => r !== null).length;
  const filledStatusEl = document.getElementById('sort-filled-status');
  if (filledStatusEl) {
    filledStatusEl.textContent = `Đã chọn: ${filledCount} / 6`;
  }

  const seqParts = [];
  for (let targetRank = 1; targetRank <= 6; targetRank++) {
    const matchingIndexes = [];
    sortUserRanks.forEach((r, idx) => {
      if (r === targetRank) matchingIndexes.push(idx);
    });
    if (matchingIndexes.length === 1) {
      seqParts.push(String(sortOrder[matchingIndexes[0]].displayNum));
    } else if (matchingIndexes.length > 1) {
      seqParts.push('?');
    } else {
      seqParts.push('_');
    }
  }

  const seqEl = document.getElementById('sort-current-seq');
  if (seqEl) {
    seqEl.textContent = seqParts.join(' - ');
  }

  const dupWarnEl = document.getElementById('sort-duplicate-warning');
  if (dupWarnEl) {
    if (duplicateRanks.length > 0) {
      dupWarnEl.textContent = `Đang trùng số thứ tự: ${duplicateRanks.join(', ')}`;
      dupWarnEl.classList.remove('hidden');
    } else {
      dupWarnEl.textContent = '';
      dupWarnEl.classList.add('hidden');
    }
  }
}

function selectSortPosition(cardIdx, num) {
  sortUserRanks[cardIdx] = sortUserRanks[cardIdx] === num ? null : num;
  updateSortRanksStatus();
}

function clearSortRanks() {
  sortUserRanks = [null, null, null, null, null, null];
  updateSortRanksStatus();
}

function renderSheetSourceList() {
  const container = document.getElementById('sheet-source-list');
  container.innerHTML = shuffledItems.map((item) => `
    <div
      onclick="toggleSourceChecked(${item.displayNum})"
      class="p-3 rounded-xl border transition cursor-pointer select-none flex items-start gap-2.5 ${item.checked ? 'bg-emerald-50/70 border-emerald-200 opacity-65' : 'bg-white border-slate-200 hover:border-ink/40'}"
    >
      <span class="w-7 h-7 rounded-full font-bold text-xs flex items-center justify-center shrink-0 ${item.checked ? 'bg-emerald-600 text-white' : 'bg-red-50 text-crimson border border-red-200'}">
        ${item.checked ? '✓' : item.displayNum}
      </span>
      <p class="font-zh text-sm leading-relaxed text-slate-800 ${item.checked ? 'line-through text-slate-500' : ''}">
        ${escapeHtml(item.text).replace(/\n/g, '<br/>')}
      </p>
    </div>
  `).join('');
}

function toggleSourceChecked(displayNum) {
  const found = shuffledItems.find((i) => i.displayNum === displayNum);
  if (found) {
    found.checked = !found.checked;
    renderSheetSourceList();
  }
}

function renderSheetInputs(resetValues = false) {
  const showHints = document.getElementById('toggle-role-hints')?.checked ?? true;
  const container = document.getElementById('sheet-inputs-list');

  const existingValues = [];
  if (!resetValues) {
    for (let i = 0; i < 6; i++) {
      const el = document.getElementById(`sheet-ans-${i}`);
      existingValues.push(el ? el.value : '');
    }
  }

  container.innerHTML = currentExamSegments.map((seg, idx) => `
    <div class="space-y-1.5">
      <div class="flex items-center justify-between">
        <label for="sheet-ans-${idx}" class="text-xs font-bold text-slate-700 flex items-center gap-2">
          <span class="px-2 py-0.5 rounded bg-ink text-white">Vị trí ${idx + 1}</span>
          ${showHints ? `<span class="px-2 py-0.5 rounded bg-blue-50 text-ink border border-blue-200 font-zh">${escapeHtml(seg.role)}</span>` : ''}
        </label>
        <span class="text-[11px] text-slate-400">5 điểm</span>
      </div>
      <textarea
        id="sheet-ans-${idx}"
        rows="${seg.role === '正文' ? 3 : 2}"
        placeholder="Nhập lại đầy đủ chữ Hán cho vị trí ${idx + 1}..."
        class="w-full p-3 rounded-xl border border-slate-200 bg-paper/40 focus:bg-white font-zh text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-crimson/20 focus:border-crimson transition"
      >${escapeHtml(existingValues[idx] || '')}</textarea>
    </div>
  `).join('');
}

function getSheetSeqDigits() {
  const input = document.getElementById('sheet-seq-input');
  return input ? (input.value.match(/[1-6]/g) || []) : [];
}

function setSheetSeqDigits(digits) {
  const input = document.getElementById('sheet-seq-input');
  if (input) {
    input.value = digits.slice(0, 6).join(' - ');
  }
  renderQuickSeqButtons();
}

function renderQuickSeqButtons() {
  const digits = getSheetSeqDigits();
  const slotsEl = document.getElementById('sheet-seq-slots');
  if (slotsEl) {
    slotsEl.innerHTML = [0, 1, 2, 3, 4, 5].map((slotIdx) => {
      const val = digits[slotIdx];
      if (val) {
        return `
          <button
            type="button"
            onclick="removeSeqSlot(${slotIdx})"
            title="Nhấn để bỏ số này"
            class="w-9 h-9 rounded-full bg-crimson text-white font-mono text-sm font-bold shadow-sm hover:bg-red-800 transition flex items-center justify-center"
          >${val}</button>
        `;
      }
      return `
        <span class="w-9 h-9 rounded-full border-2 border-dashed border-amber-300 bg-amber-50/50 text-amber-400 font-mono text-xs font-semibold flex items-center justify-center">
          ${slotIdx + 1}
        </span>
      `;
    }).join('');
  }

  const container = document.getElementById('quick-seq-buttons');
  if (container) {
    const usedSet = new Set(digits.map(Number));
    container.innerHTML = [1, 2, 3, 4, 5, 6].map((num) => {
      const isPicked = usedSet.has(num);
      return `
        <button
          type="button"
          onclick="toggleSeqNumber(${num})"
          aria-pressed="${isPicked ? 'true' : 'false'}"
          class="w-10 h-10 rounded-full border-2 font-mono text-sm font-bold transition flex items-center justify-center select-none ${
            isPicked
              ? 'border-ink bg-ink text-white shadow-sm'
              : 'border-amber-400 bg-white text-amber-900 hover:bg-amber-200'
          }"
        >${num}</button>
      `;
    }).join('');
  }
}

function toggleSeqNumber(num) {
  const strNum = String(num);
  const currentDigits = getSheetSeqDigits();
  const existingIdx = currentDigits.indexOf(strNum);
  if (existingIdx !== -1) {
    currentDigits.splice(existingIdx, 1);
    setSheetSeqDigits(currentDigits);
    return;
  }
  if (currentDigits.length >= 6) return;
  currentDigits.push(strNum);
  setSheetSeqDigits(currentDigits);
}

function removeSeqSlot(slotIdx) {
  const currentDigits = getSheetSeqDigits();
  if (slotIdx < 0 || slotIdx >= currentDigits.length) return;
  currentDigits.splice(slotIdx, 1);
  setSheetSeqDigits(currentDigits);
}

function popSeqNumber() {
  const currentDigits = getSheetSeqDigits();
  if (currentDigits.length === 0) return;
  currentDigits.pop();
  setSheetSeqDigits(currentDigits);
}

function appendSeqNumber(num) {
  toggleSeqNumber(num);
}

function clearSeqInput() {
  setSheetSeqDigits([]);
}

// =========================================================================
// 9. GRADING ENGINE (30 POINTS + LCS CHARACTER DIFF)
// =========================================================================
function getCorrectSequenceNumbers() {
  const result = [];
  for (let targetIdx = 0; targetIdx < 6; targetIdx++) {
    const item = shuffledItems.find((i) => i.correctIndex === targetIdx);
    result.push(item ? item.displayNum : targetIdx + 1);
  }
  return result;
}

function normalizeTextForDiff(str, ignoreColons = false) {
  let normalized = String(str || '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/,/g, '，')
    .replace(/\./g, '。')
    .replace(/:/g, '：')
    .replace(/;/g, '；')
    .replace(/!/g, '！')
    .replace(/\?/g, '？')
    .replace(/\(/g, '（')
    .replace(/\)/g, '）');
  if (ignoreColons) {
    normalized = normalized.replace(/：/g, '');
  }
  return normalized;
}

function computeCharDiff(expectedRaw, actualRaw) {
  const ignoreColons = examDifficulty === 'hard';
  const exp = normalizeTextForDiff(expectedRaw, ignoreColons);
  const act = normalizeTextForDiff(actualRaw, ignoreColons);
  const m = exp.length;
  const n = act.length;

  if (m === 0 && n === 0) {
    return { accuracy: 1, diffHtml: '', matched: 0, total: 0 };
  }
  if (n === 0) {
    return {
      accuracy: 0,
      diffHtml: `<span class="bg-amber-100 text-amber-900 px-0.5 rounded underline decoration-amber-400">${escapeHtml(exp)}</span>`,
      matched: 0,
      total: m
    };
  }

  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (exp[i - 1] === act[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = dp[i - 1][j] >= dp[i][j - 1] ? dp[i - 1][j] : dp[i][j - 1];
      }
    }
  }

  const tokens = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && exp[i - 1] === act[j - 1]) {
      tokens.push({ type: 'ok', ch: exp[i - 1] });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      tokens.push({ type: 'extra', ch: act[j - 1] });
      j--;
    } else {
      tokens.push({ type: 'missing', ch: exp[i - 1] });
      i--;
    }
  }
  tokens.reverse();

  const matched = dp[m][n];
  const denom = Math.max(m, n);
  const accuracy = denom > 0 ? matched / denom : 0;

  const diffHtml = tokens.map((t) => {
    const safeCh = escapeHtml(t.ch);
    if (t.type === 'ok') {
      return `<span class="bg-emerald-100/80 text-emerald-900 rounded-sm">${safeCh}</span>`;
    }
    if (t.type === 'extra') {
      return `<span class="bg-red-100 text-crimson line-through decoration-red-500 rounded-sm px-0.5">${safeCh}</span>`;
    }
    return `<span class="bg-amber-100 text-amber-900 underline decoration-amber-500 rounded-sm px-0.5" title="Thiếu chữ">${safeCh}</span>`;
  }).join('');

  return { accuracy, diffHtml, matched, total: m };
}

function gradeSortMode() {
  const firstEmptyIdx = sortUserRanks.findIndex((r) => r === null);
  if (firstEmptyIdx !== -1) {
    showToast('Vui lòng chọn đủ số thứ tự (1–6) cho cả 6 đoạn trước khi nộp bài!', 'warning');
    const picker = document.getElementById(`sort-pos-picker-${firstEmptyIdx}`);
    picker?.focus();
    picker?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  const seen = new Set();
  let firstDupIdx = -1;
  sortUserRanks.forEach((rank, idx) => {
    if (seen.has(rank) && firstDupIdx === -1) {
      firstDupIdx = idx;
    }
    seen.add(rank);
  });
  if (seen.size !== 6) {
    showToast('Các số thứ tự từ 1 đến 6 không được trùng nhau. Vui lòng kiểm tra lại!', 'warning');
    if (firstDupIdx !== -1) {
      const picker = document.getElementById(`sort-pos-picker-${firstDupIdx}`);
      picker?.focus();
      picker?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return;
  }

  stopTimer();
  const correctSeq = getCorrectSequenceNumbers();
  const arrangedItems = [];
  for (let pos = 0; pos < 6; pos++) {
    const cardIdx = sortUserRanks.indexOf(pos + 1);
    arrangedItems.push(sortOrder[cardIdx]);
  }

  const userSeq = arrangedItems.map((i) => i.displayNum);
  let totalScore = 0;
  const details = arrangedItems.map((item, pos) => {
    const isCorrectPos = item.correctIndex === pos;
    const points = isCorrectPos ? 5 : 0;
    totalScore += points;
    return {
      pos: pos + 1,
      expectedSeg: currentStandardSegments[pos] || currentExamSegments[pos],
      expectedNum: correctSeq[pos],
      userNum: item.displayNum,
      userText: item.text,
      points,
      isCorrect: isCorrectPos,
      reason: isCorrectPos ? 'Đúng vị trí chuẩn.' : `Sai vị trí (Bạn chọn đoạn #${item.displayNum}, đáp án là đoạn #${correctSeq[pos]}).`,
      diffHtml: null,
      accuracy: null
    };
  });

  showResults({
    mode: 'sort',
    totalScore,
    userSeqStr: userSeq.join(' - '),
    correctSeqStr: correctSeq.join(' - '),
    seqMatches: userSeq.join('-') === correctSeq.join('-'),
    details
  });
}

function gradeSheetMode() {
  const seqRaw = (document.getElementById('sheet-seq-input')?.value || '').trim();
  const parsedDigits = seqRaw.match(/[1-6]/g) || [];

  if (parsedDigits.length < 6) {
    showToast('Yêu cầu bắt buộc: Hãy chọn đủ 6 số thứ tự đã sắp xếp ở ô cuối bài trước khi nộp!', 'warning');
    const picker = document.getElementById('sheet-seq-picker');
    picker?.focus();
    picker?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  stopTimer();
  const strictness = parseFloat(document.getElementById('strictness-select')?.value || '0.85');
  const correctSeq = getCorrectSequenceNumbers();
  const userSeq = parsedDigits.slice(0, 6).map(Number);

  let totalScore = 0;
  const details = [];

  for (let pos = 0; pos < 6; pos++) {
    const expectedSeg = currentStandardSegments[pos] || currentExamSegments[pos];
    const examPromptSeg = currentExamSegments[pos] || expectedSeg;
    const expectedNum = correctSeq[pos];
    const userText = (document.getElementById(`sheet-ans-${pos}`)?.value || '').trim();
    const diff = computeCharDiff(examPromptSeg.text, userText);
    const pct = Math.round(diff.accuracy * 100);

    let points = 0;
    let isCorrect = false;
    let reason = '';

    if (!userText) {
      reason = 'Chưa viết nội dung cho vị trí này (0/5 điểm).';
    } else if (diff.accuracy >= strictness) {
      points = 5;
      isCorrect = true;
      reason = `Đạt chuẩn chính xác chữ Hán (${pct}% ≥ ${Math.round(strictness * 100)}%).`;
    } else {
      reason = `Chưa đạt yêu cầu (${pct}% < ${Math.round(strictness * 100)}%): sai vị trí, viết thiếu câu hoặc sai quá nhiều chữ Hán (0/5 điểm).`;
    }

    totalScore += points;
    details.push({
      pos: pos + 1,
      expectedSeg,
      expectedNum,
      userNum: userSeq[pos],
      userText,
      points,
      isCorrect,
      reason,
      diffHtml: diff.diffHtml,
      accuracy: pct
    });
  }

  showResults({
    mode: 'sheet',
    totalScore,
    userSeqStr: userSeq.join(' - '),
    correctSeqStr: correctSeq.join(' - '),
    seqMatches: userSeq.join('-') === correctSeq.join('-'),
    details
  });
}

function showResults(report) {
  document.getElementById('res-score').textContent = report.totalScore;
  document.getElementById('res-time').textContent = `Thời gian làm bài: ${formatTime(elapsedSeconds)}`;
  document.getElementById('res-title').textContent = currentLetter.title;

  const badge = document.getElementById('res-grade-badge');
  let summary = '';
  if (report.totalScore === 30) {
    badge.textContent = 'Xuất sắc (满分)';
    badge.className = 'px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800';
    summary = 'Tuyệt vời! Bạn đã sắp xếp và trình bày hoàn hảo toàn bộ 6 đoạn thư tín.';
  } else if (report.totalScore >= 20) {
    badge.textContent = 'Khá tốt (良好)';
    badge.className = 'px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-ink';
    summary = 'Bạn đã nắm khá vững bố cục thư tín, hãy xem lại các vị trí bị trừ điểm bên dưới.';
  } else {
    badge.textContent = 'Cần ôn tập thêm (需加强)';
    badge.className = 'px-2.5 py-0.5 rounded-full text-xs font-bold bg-red-100 text-crimson';
    summary = 'Hãy xem kỹ cấu trúc 标题 – 称呼 – 正文 (3 đoạn) – 落款与日期 và luyện chép lại cho thật chính xác.';
  }
  document.getElementById('res-summary-text').textContent = summary;

  const seqBox = document.getElementById('res-seq-box');
  seqBox.innerHTML = `
    <div class="flex flex-wrap items-center gap-2">
      <span class="font-semibold text-slate-600">Thứ tự bạn nộp:</span>
      <span class="px-2.5 py-1 rounded-lg font-mono font-bold ${report.seqMatches ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-crimson border border-red-200'}">
        ${escapeHtml(report.userSeqStr)}
      </span>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <span class="font-semibold text-slate-600">Đáp án chuẩn (序号):</span>
      <span class="px-2.5 py-1 rounded-lg font-mono font-bold bg-blue-50 text-ink border border-blue-200">
        ${escapeHtml(report.correctSeqStr)}
      </span>
    </div>
  `;

  const legend = document.getElementById('res-diff-legend');
  legend.classList.toggle('hidden', report.mode !== 'sheet');

  const list = document.getElementById('res-details-list');
  list.innerHTML = report.details.map((d) => `
    <div class="exam-sheet rounded-2xl p-4 sm:p-5 border-l-4 ${d.isCorrect ? 'border-l-emerald-500' : 'border-l-crimson'} space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <span class="px-2.5 py-0.5 rounded-lg bg-slate-800 text-white text-xs font-bold">Vị trí ${d.pos}</span>
          <span class="px-2 py-0.5 rounded-lg bg-blue-50 text-ink border border-blue-200 text-xs font-zh font-semibold">${escapeHtml(d.expectedSeg.role)}</span>
          <span class="text-xs text-slate-500">Mã đoạn đúng: <strong class="text-ink">#${d.expectedNum}</strong></span>
          ${d.accuracy !== null ? `<span class="text-xs font-semibold ${d.isCorrect ? 'text-emerald-700' : 'text-crimson'}">Độ khớp: ${d.accuracy}%</span>` : ''}
        </div>
        <span class="px-3 py-1 rounded-full text-xs font-bold ${d.isCorrect ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-crimson'}">
          ${d.points} / 5 điểm
        </span>
      </div>

      <p class="text-xs ${d.isCorrect ? 'text-emerald-700' : 'text-crimson'} font-medium">${escapeHtml(d.reason)}</p>

      ${report.mode === 'sheet' ? `
        <div class="bg-slate-50 rounded-xl p-3 border border-slate-200 space-y-1">
          <div class="text-[11px] font-semibold text-slate-500">So sánh chữ Hán bạn viết với đáp án:</div>
          <div class="font-zh text-sm leading-relaxed break-words">${d.diffHtml}</div>
        </div>
      ` : `
        ${!d.isCorrect ? `
          <div class="bg-red-50/50 rounded-xl p-3 border border-red-100 space-y-1">
            <div class="text-[11px] font-semibold text-crimson">Đoạn bạn đã xếp (#${d.userNum}):</div>
            <div class="font-zh text-sm text-slate-700 leading-relaxed">${escapeHtml(d.userText).replace(/\n/g, '<br/>')}</div>
          </div>
        ` : ''}
      `}

      <div class="bg-paper rounded-xl p-3 border border-slate-200/80 space-y-1">
        <div class="text-[11px] font-semibold text-ink">Đáp án chuẩn vị trí ${d.pos} (#${d.expectedNum}):</div>
        <div class="font-zh text-sm text-slate-900 leading-relaxed">${escapeHtml(d.expectedSeg.text).replace(/\n/g, '<br/>')}</div>
      </div>
    </div>
  `).join('');

  document.getElementById('res-standard-letter').innerHTML = renderStandardLetterHtml(
    currentStandardSegments.length ? currentStandardSegments : getPreviewSegments(currentLetter)
  );

  switchView('result');
}

// =========================================================================
// 10. INITIALIZATION
// =========================================================================
window.addEventListener('DOMContentLoaded', async () => {
  await initStorageAndLoadLetters();
  renderLibrary();
  switchView('library');
});
