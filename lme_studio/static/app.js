'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const MAX_COMBINATIONS = 10000;
  const LS_RUNNER = 'lme-studio:runner-path';
  const LS_LAST_JOB = 'lme-studio:last-job';
  const CAT_COLORS = {
    alkyl: '#4e8f6d',
    aryl: '#7766c9',
    halogen: '#d49545',
    oxygen: '#d15e6b',
    nitrogen: '#4a86bd',
    fluoro: '#2da299',
    other: '#85918f',
    Custom: '#9871d6',
  };
  const CATEGORY_ORDER = ['alkyl', 'aryl', 'halogen', 'oxygen', 'nitrogen', 'fluoro', 'other', 'Custom'];
  const DEFAULT_EMPTY_VIEWER = [
    '<span class="viewer-empty-ico"><svg class="icon"><use href="#i-atom"></use></svg></span>',
    '<strong>等待一个分子</strong>',
    '<p>拖入 XYZ 文件，或从左侧上传，开始三维设计。</p>',
  ].join('');

  const state = {
    sampleLoading: true,
    libraryLoading: true,
    libraryError: null,
    molecule: null,
    moleculeFilename: '',
    moleculeSource: '',
    moleculeNotes: [],
    library: [],
    categories: {},
    customLibrary: [],
    libraryFilter: { category: 'all', query: '' },
    libraryScrollTop: 0,
    sites: [],
    siteSeq: 0,
    activeSiteId: null,
    composer: null,
    combos: [],
    activeComboKey: null,
    comboRenderLimit: 60,
    comboLimitExceeded: false,
    comboMolecules: new Map(),
    comboErrors: new Map(),
    designVersion: 0,
    loadingPreview: false,
    previewError: null,
    viewer: null,
    viewerShownMolecule: null,
    viewerShownComboKey: null,
    viewerShownVersion: -1,
    viewerFailed: false,
    labelsVisible: false,
    noticeTimer: null,
    projectNameTouched: false,
    exporting: false,
    startingRun: false,
    runner: null,
    health: null,
    version: '',
    jobs: new Map(),
    visibleJobId: null,
    pollTimer: null,
    drawerOpen: false,
    cancelPending: null,
    downloadingJob: null,
    modalOpen: false,
    modalKind: null,
    modalOnClose: null,
    lastFocus: null,
    moleculeLoadSeq: 0,
    workflowInfo: null,
    workflowReq: 0,
    outputPreview: null,
    outputViewer: null,
    outputResizeObserver: null,
    pollBusy: false,
    pickingTipShown: false,
  };

  /* ───────────────────────── Small helpers ───────────────────────── */

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function debounce(fn, wait = 120) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), wait);
    };
  }

  function storageGet(key) {
    try { return window.localStorage.getItem(key); } catch (err) { return null; }
  }
  function storageSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (err) { /* private mode */ }
  }
  function storageRemove(key) {
    try { window.localStorage.removeItem(key); } catch (err) { /* private mode */ }
  }

  function siteLabel(index) {
    return index >= 0 && index < 26 ? String.fromCharCode(65 + index) : `S${index + 1}`;
  }
  function siteIndexById(id) {
    return state.sites.findIndex((site) => site.id === id);
  }
  function getActiveSite() {
    if (!state.activeSiteId) return null;
    return state.sites.find((site) => site.id === state.activeSiteId) || null;
  }
  function siteLabelFor(site) {
    return siteLabel(siteIndexById(site.id));
  }
  function isAddingSite() {
    return !!state.composer && !state.composer.editingSiteId;
  }
  function isLibraryLocked() {
    return !!state.composer;
  }

  function subById(id) {
    return state.library.find((sub) => sub.id === id) || null;
  }
  function subName(id) {
    const sub = subById(id);
    return sub ? sub.name : id;
  }

  function elementAt(index) {
    const atoms = state.molecule ? state.molecule.atoms : [];
    return atoms[index] ? String(atoms[index].element || '?') : '?';
  }
  function atomLabel(index) {
    if (index == null || !Number.isFinite(Number(index))) return '—';
    return `${elementAt(index)}${index}`;
  }
  function bondExists(a, b) {
    const bonds = state.molecule ? state.molecule.bonds || [] : [];
    return bonds.some((bond) => (bond[0] === a && bond[1] === b) || (bond[0] === b && bond[1] === a));
  }
  function bondDisplay(site) {
    return `${atomLabel(site.center)} → ${atomLabel(site.replace)}`;
  }
  function bondDisplayShort(site) {
    return `${atomLabel(site.center)}→${atomLabel(site.replace)}`;
  }

  function combinationCount(sites = state.sites) {
    if (!state.molecule || !sites.length) return 0;
    let total = 1;
    for (const site of sites) {
      if (!site.subs.length) return 0;
      total *= site.subs.length;
    }
    return total;
  }

  function activeCombo() {
    return state.combos.find((combo) => combo.key === state.activeComboKey) || null;
  }
  function activeComboIndex() {
    const index = state.combos.findIndex((combo) => combo.key === state.activeComboKey);
    return index >= 0 ? index : 0;
  }
  function comboDisplayName(combo) {
    return combo ? combo.members.map((member) => subName(member.subId)).join(' / ') : '';
  }
  function comboMiniLabel(combo) {
    if (!combo) return '';
    return combo.members.map((member) => `${member.siteLabel} ${subName(member.subId)}`).join('  ·  ');
  }
  function siteSubSummary(site) {
    if (!site.subs.length) return '尚未选择取代基';
    const names = site.subs.map(subName);
    if (names.length <= 2) return names.join(' / ');
    return `${names.slice(0, 2).join(' / ')} +${names.length - 2}`;
  }

  function moleculeDisplayName() {
    if (!state.molecule) return '未载入分子';
    if (state.moleculeSource === '示例' && state.moleculeFilename === 'paracetamol.xyz') {
      return '对乙酰氨基酚';
    }
    return (state.molecule.title || state.moleculeFilename.replace(/\.[^.]+$/, '') || '未命名分子').trim();
  }

  function projectNameValue() {
    const value = $('project-name').value.trim();
    return value || 'LME project';
  }
  function autoProjectName() {
    const display = moleculeDisplayName();
    return `${display} · 取代基设计`.slice(0, 80);
  }

  /* ───────────────────────── API ───────────────────────── */

  class ApiError extends Error {
    constructor(message, status = 0) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
    }
  }

  async function apiFetch(path, options = {}) {
    const method = options.method || 'GET';
    const init = { method, headers: { Accept: 'application/json' } };
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    let response;
    try {
      response = await fetch(path, init);
    } catch (err) {
      throw new ApiError('无法连接本地服务，请确认 LME Studio 仍在运行后重试。', 0);
    }
    if (!response.ok) {
      let message = `请求失败（${response.status}）`;
      try {
        const payload = await response.json();
        if (payload && payload.error) message = payload.error;
      } catch (err) { /* response was not JSON */ }
      throw new ApiError(message, response.status);
    }
    return response;
  }

  async function apiJson(path, options = {}) {
    const response = await apiFetch(path, options);
    try {
      return await response.json();
    } catch (err) {
      throw new ApiError('服务返回了无法解析的数据，请重试。', 502);
    }
  }

  async function apiBlob(path, options = {}) {
    const response = await apiFetch(path, options);
    const disposition = response.headers.get('Content-Disposition') || '';
    let filename = 'download.zip';
    const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    const plain = /filename="?([^";]+)"?/i.exec(disposition);
    if (star) {
      try { filename = decodeURIComponent(star[1]); } catch (err) { /* keep default */ }
    } else if (plain) {
      filename = plain[1];
    }
    return { blob: await response.blob(), filename };
  }

  /* ───────────────────────── Toast ───────────────────────── */

  function showToast(message, tone = 'info', duration = 3600) {
    const root = $('toast-root');
    const toast = document.createElement('div');
    toast.className = `toast is-${tone}`;
    const iconId = tone === 'error' ? 'i-close' : tone === 'warning' ? 'i-info' : tone === 'success' ? 'i-check' : 'i-info';
    toast.innerHTML = `<svg class="icon"><use href="#${iconId}"></use></svg><span></span>`;
    toast.querySelector('span').textContent = message;
    root.appendChild(toast);
    while (root.children.length > 4) root.firstElementChild.remove();
    window.setTimeout(() => {
      toast.classList.add('is-out');
      window.setTimeout(() => toast.remove(), 250);
    }, Math.max(1200, duration));
  }

  /* ───────────────────────── Modal shell ───────────────────────── */

  function openModal({ title, kicker = 'LME Studio', body, wide = false, narrow = false, kind = 'general', onMount = null, onClose = null }) {
    if (!state.modalOpen) state.lastFocus = document.activeElement;
    state.modalOpen = true;
    state.modalKind = kind;
    state.modalOnClose = onClose || null;
    $('modal-title').textContent = title;
    $('modal-kicker').textContent = kicker;
    const card = $('modal-card');
    card.className = `modal${wide ? ' is-wide' : ''}${narrow ? ' is-narrow' : ''}`;
    $('modal-body').innerHTML = body || '';
    $('modal-root').hidden = false;
    document.body.classList.add('modal-open');
    if (onMount) {
      try { onMount(); } catch (err) { console.error(err); }
    } else {
      window.requestAnimationFrame(() => $('modal-close').focus());
    }
  }

  function closeModal() {
    if (!state.modalOpen) return;
    const onClose = state.modalOnClose;
    state.modalOnClose = null;
    state.modalOpen = false;
    state.modalKind = null;
    $('modal-root').hidden = true;
    $('modal-body').innerHTML = '';
    document.body.classList.remove('modal-open');
    if (onClose) {
      try { onClose(); } catch (err) { console.error(err); }
    }
    if (state.lastFocus && typeof state.lastFocus.focus === 'function' && document.contains(state.lastFocus)) {
      try { state.lastFocus.focus(); } catch (err) { /* ignore */ }
    }
    state.lastFocus = null;
  }

  /* ───────────────────────── Viewer core ───────────────────────── */

  function showViewerFatal(message) {
    const empty = $('viewer-empty');
    empty.innerHTML = '<span class="viewer-empty-ico"><svg class="icon"><use href="#i-atom"></use></svg></span><strong>三维预览不可用</strong><p></p>';
    empty.querySelector('p').textContent = message;
    empty.hidden = false;
    $('viewport').classList.add('is-empty');
    $('viewer-badge').hidden = true;
  }

  function ensureViewer() {
    if (state.viewer) return true;
    if (state.viewerFailed) return false;
    if (!window.$3Dmol || typeof window.$3Dmol.createViewer !== 'function') {
      state.viewerFailed = true;
      showViewerFatal('三维预览组件加载失败。请刷新页面，或确认 /static/vendor/3Dmol-min.js 可访问。');
      return false;
    }
    try {
      state.viewer = window.$3Dmol.createViewer($('viewer'), {
        backgroundColor: '#0b1c30',
        backgroundAlpha: 0,
        antialias: true,
      });
      if (typeof state.viewer.setBackgroundColor === 'function') {
        state.viewer.setBackgroundColor(0x0b1c30, 0);
      }
      window.addEventListener('resize', debounce(() => {
        if (state.viewer) {
          try { state.viewer.resize(); } catch (err) { /* ignore */ }
        }
      }, 120));
      if (window.ResizeObserver) {
        const observer = new ResizeObserver(() => {
          if (state.viewer) {
            try { state.viewer.resize(); } catch (err) { /* ignore */ }
          }
        });
        observer.observe($('viewport'));
      }
      return true;
    } catch (err) {
      console.error(err);
      state.viewerFailed = true;
      showViewerFatal('无法初始化三维预览，请刷新页面后重试。');
      return false;
    }
  }

  function fmtCoord(value) {
    const number = Number(value);
    return (Number.isFinite(number) ? number : 0).toFixed(4).padStart(10, ' ');
  }

  function toSdf(molecule) {
    const atoms = Array.isArray(molecule.atoms) ? molecule.atoms : [];
    const bonds = Array.isArray(molecule.bonds) ? molecule.bonds : [];
    const title = String(molecule.title || molecule.formula || 'Molecule').replace(/[\r\n]+/g, ' ').slice(0, 80);
    const lines = [title, '  LME Studio  3D preview', ''];
    lines.push(`${String(atoms.length).padStart(3, ' ')}${String(bonds.length).padStart(3, ' ')}  0  0  0  0  0  0  0  0999 V2000`);
    for (const atom of atoms) {
      lines.push(`${fmtCoord(atom.x)}${fmtCoord(atom.y)}${fmtCoord(atom.z)} ${String(atom.element || 'C').padEnd(3)} 0  0  0  0  0  0  0  0  0  0  0  0`);
    }
    for (const bond of bonds) {
      const a = Number(bond[0]) + 1;
      const b = Number(bond[1]) + 1;
      const rawOrder = Number(bond[2] == null ? 1 : bond[2]);
      const order = rawOrder >= 1.5 && rawOrder < 2.5 ? 2 : Math.max(1, Math.min(3, Math.round(rawOrder || 1)));
      lines.push(`${String(a).padStart(3, ' ')}${String(b).padStart(3, ' ')}${String(order).padStart(3, ' ')}  0  0  0  0`);
    }
    lines.push('M  END');
    return lines.join('\n');
  }

  function drawLabels(viewer, molecule) {
    viewer.removeAllLabels();
    if (!state.labelsVisible || !molecule) return;
    const atoms = molecule.atoms || [];
    atoms.forEach((atom, index) => {
      try {
        viewer.addLabel(String(index), {
          position: { x: Number(atom.x), y: Number(atom.y), z: Number(atom.z) },
          fontSize: 10,
          fontColor: '#f3f8ff',
          backgroundColor: '#0a192b',
          backgroundOpacity: 0.72,
          borderThickness: 0,
          inFront: true,
          showBackground: true,
        });
      } catch (err) { /* labels are optional */ }
    });
  }

  function drawDraftHighlights(viewer, molecule) {
    viewer.removeAllShapes();
    if (!state.composer || !molecule || molecule !== state.molecule) return;
    const atoms = molecule.atoms || [];
    const targets = [
      { index: state.composer.draft.center, color: '#c9f45f', radius: 0.5 },
      { index: state.composer.draft.replace, color: '#f0b36c', radius: 0.44 },
    ];
    for (const target of targets) {
      if (target.index == null || !atoms[target.index]) continue;
      const atom = atoms[target.index];
      try {
        viewer.addSphere({
          center: { x: Number(atom.x), y: Number(atom.y), z: Number(atom.z) },
          radius: target.radius,
          color: target.color,
          opacity: 0.32,
        });
      } catch (err) { /* highlighting is optional */ }
    }
  }

  function renderViewerMolecule(molecule, { comboKey = null } = {}) {
    if (!molecule) return false;
    if (!ensureViewer()) {
      state.viewerShownMolecule = molecule;
      state.viewerShownComboKey = comboKey;
      state.viewerShownVersion = state.designVersion;
      return false;
    }
    const viewer = state.viewer;
    try {
      viewer.clear();
      viewer.addModel(toSdf(molecule), 'sdf');
      viewer.setStyle({}, {
        stick: { radius: 0.15, colorscheme: 'Jmol' },
        sphere: { scale: 0.24, colorscheme: 'Jmol' },
      });
      try {
        viewer.addStyle({ elem: 'H' }, {
          stick: { radius: 0.11 },
          sphere: { scale: 0.16 },
        });
      } catch (err) { /* keep uniform style if addStyle is unavailable */ }
      viewer.setClickable({}, true, handleViewerAtomClick);
      drawLabels(viewer, molecule);
      drawDraftHighlights(viewer, molecule);
      viewer.zoomTo({}, 180);
      viewer.render();
      state.viewerShownMolecule = molecule;
      state.viewerShownComboKey = comboKey;
      state.viewerShownVersion = state.designVersion;
      $('viewer-empty').hidden = true;
      $('viewport').classList.remove('is-empty');
      $('viewer-badge').hidden = false;
      return true;
    } catch (err) {
      console.error(err);
      state.viewerFailed = true;
      showViewerFatal('三维结构渲染失败，请刷新页面后重试。');
      return false;
    }
  }

  function showEmptyViewer() {
    state.viewerShownMolecule = null;
    state.viewerShownComboKey = null;
    state.viewerShownVersion = -1;
    const empty = $('viewer-empty');
    empty.innerHTML = DEFAULT_EMPTY_VIEWER;
    empty.hidden = false;
    $('viewport').classList.add('is-empty');
    $('viewer-badge').hidden = true;
    $('viewer-badge').textContent = '– 原子';
    $('viewer-pill').hidden = true;
    $('viewer-return-btn').hidden = true;
    hideViewerNotice();
    hideViewerTip();
    if (state.viewer) {
      try { state.viewer.clear(); state.viewer.render(); } catch (err) { /* ignore */ }
    }
  }

  function setViewerNotice(text, tone = 'info', { spinner = false, autoHide = 0 } = {}) {
    window.clearTimeout(state.noticeTimer);
    state.noticeTimer = null;
    const notice = $('viewer-notice');
    const icon = spinner ? 'i-reset' : tone === 'warning' ? 'i-info' : tone === 'good' ? 'i-check' : 'i-info';
    notice.className = `viewer-notice${tone === 'warning' ? ' is-warning' : tone === 'good' ? ' is-good' : tone === 'info' ? ' is-info' : ''}`;
    notice.innerHTML = `<svg class="icon${spinner ? ' is-spinning' : ''}"><use href="#${icon}"></use></svg><span></span>`;
    notice.querySelector('span').textContent = text;
    notice.hidden = false;
    if (autoHide > 0) {
      state.noticeTimer = window.setTimeout(() => {
        if (!notice.hidden) notice.hidden = true;
        state.noticeTimer = null;
      }, autoHide);
    }
  }

  function hideViewerNotice() {
    window.clearTimeout(state.noticeTimer);
    state.noticeTimer = null;
    const notice = $('viewer-notice');
    notice.hidden = true;
    notice.innerHTML = '';
  }

  function setViewerTip(text) {
    const tip = $('viewer-tip');
    tip.textContent = text;
    tip.hidden = false;
    state.pickingTipShown = true;
  }
  function hideViewerTip() {
    $('viewer-tip').hidden = true;
    state.pickingTipShown = false;
  }

  function updateLabelButton() {
    const button = $('label-toggle-btn');
    button.setAttribute('aria-pressed', state.labelsVisible ? 'true' : 'false');
    button.disabled = !state.molecule;
  }

  /* ───────────────────────── Molecule panel ───────────────────────── */

  function renderMoleculePanel() {
    const title = $('mol-title');
    if (!state.molecule) {
      title.textContent = '正在载入示例…';
      $('mol-formula-line').textContent = 'C8H9NO2 · 0 个原子';
      $('mol-atoms').textContent = '–';
      $('mol-bonds').textContent = '–';
      $('mol-source').textContent = '示例';
      document.title = 'LME Studio · 分子取代基工作台';
      return;
    }
    const molecule = state.molecule;
    const count = Array.isArray(molecule.atoms) ? molecule.atoms.length : 0;
    const bonds = Array.isArray(molecule.bonds) ? molecule.bonds.length : 0;
    const display = moleculeDisplayName();
    title.textContent = display;
    title.title = molecule.title || display;
    $('mol-formula-line').textContent = `${molecule.formula || '—'} · ${count} 个原子`;
    $('mol-atoms').textContent = String(count);
    $('mol-bonds').textContent = String(bonds);
    $('mol-source').textContent = state.moleculeSource || '文件';
    document.title = `${display} · LME Studio`;
    updateLabelButton();
  }

  /* ───────────────────────── Sites / composer ───────────────────────── */

  function composerValidation() {
    const draft = state.composer ? state.composer.draft : { center: null, replace: null };
    const atoms = state.molecule ? state.molecule.atoms || [] : [];
    if (draft.center == null || draft.replace == null) {
      return {
        valid: false,
        tone: 'is-idle',
        message: draft.center == null
          ? '点击三维骨架中的原子设为中心原子，或使用下方下拉框。'
          : `已选中心 ${atomLabel(draft.center)}，继续点击相邻原子作为离去原子。`,
      };
    }
    if (!atoms[draft.center] || !atoms[draft.replace]) {
      return { valid: false, tone: 'is-bad', message: '原子索引无效，请重新选择两个原子。' };
    }
    if (draft.center === draft.replace) {
      return { valid: false, tone: 'is-bad', message: '中心原子与离去原子不能相同。' };
    }
    if (!bondExists(draft.center, draft.replace)) {
      return {
        valid: false,
        tone: 'is-bad',
        message: `${atomLabel(draft.center)} 与 ${atomLabel(draft.replace)} 之间没有共价键，请选择一对直接相连的原子。`,
      };
    }
    return {
      valid: true,
      tone: 'is-good',
      message: `已选择 ${atomLabel(draft.center)} → ${atomLabel(draft.replace)}，这是一对有效的成键原子。`,
    };
  }

  function atomOptionsHtml(selected) {
    const atoms = state.molecule ? state.molecule.atoms || [] : [];
    const pieces = [];
    if (selected == null) pieces.push('<option value="" selected>选择原子…</option>');
    atoms.forEach((atom, index) => {
      pieces.push(`<option value="${index}"${selected === index ? ' selected' : ''}>#${index} · ${escapeHtml(atom.element || '?')}</option>`);
    });
    return pieces.join('');
  }

  function buildComposerHtml() {
    if (!state.composer || !state.molecule) return '';
    const editing = !!state.composer.editingSiteId;
    const editingIndex = editing ? siteIndexById(state.composer.editingSiteId) : -1;
    const badge = editing && editingIndex >= 0 ? siteLabel(editingIndex) : 'NEW';
    const draft = state.composer.draft;
    const validation = composerValidation();
    return [
      '<div class="site-composer" id="site-composer">',
      '<div class="composer-head">',
      `<span class="micro-label">${editing ? 'Edit substitution site' : 'New substitution site'}</span>`,
      `<span class="composer-el-badge">${badge}</span>`,
      '</div>',
      '<div class="composer-fields">',
      '<div class="composer-field">',
      '<label for="composer-center">中心原子 · 保留</label>',
      `<select id="composer-center" data-composer-field="center" aria-label="中心原子">${atomOptionsHtml(draft.center)}</select>`,
      '</div>',
      '<div class="composer-arrow" aria-hidden="true"><svg class="icon"><use href="#i-arrow-right"></use></svg></div>',
      '<div class="composer-field">',
      '<label for="composer-replace">离去原子 · 被替换</label>',
      `<select id="composer-replace" data-composer-field="replace" aria-label="离去原子">${atomOptionsHtml(draft.replace)}</select>`,
      '</div>',
      '</div>',
      `<div class="composer-status ${validation.tone}" id="composer-status">${escapeHtml(validation.message)}</div>`,
      '<div class="composer-actions">',
      '<span class="composer-hint">保存后重新计算组合</span>',
      '<button type="button" class="mini-btn is-ghost" id="composer-cancel-btn">取消</button>',
      `<button type="button" class="mini-btn" id="composer-save-btn"${validation.valid ? '' : ' disabled'}>`,
      '<svg class="icon"><use href="#i-check"></use></svg>',
      `${editing ? '保存位点' : '添加位点'}</button>`,
      '</div>',
      '</div>',
    ].join('');
  }

  function renderSites() {
    const body = $('sites-body');
    const oldScroll = body.scrollTop;
    const countEl = $('site-count');
    if (!state.molecule) {
      body.innerHTML = '<div class="site-empty-strip"><svg class="icon"><use href="#i-atom"></use></svg>正在载入分子与位点…</div>';
      countEl.textContent = '0';
      return;
    }
    const atoms = state.molecule.atoms || [];
    const items = [];
    state.sites.forEach((site, index) => {
      const label = siteLabel(index);
      const isActive = site.id === state.activeSiteId && !isAddingSite();
      const count = site.subs.length;
      items.push([
        `<div class="site-item${isActive ? ' is-active' : ''}" role="button" tabindex="0" data-site-id="${escapeHtml(site.id)}" aria-label="位点 ${label}，${escapeHtml(bondDisplay(site))}，${count} 个取代基">`,
        `<span class="site-marker">${label}</span>`,
        '<div class="site-main">',
        `<span class="site-title${count ? '' : ' is-empty'}" title="${escapeHtml(count ? site.subs.map(subName).join(' / ') : '尚未选择取代基')}">${escapeHtml(count ? siteSubSummary(site) : '尚未选择取代基')}</span>`,
        `<span class="site-bondline"><span>${escapeHtml(atomLabel(site.center))}</span><span class="bond-arrow">→</span><span>${escapeHtml(atomLabel(site.replace))}</span></span>`,
        '</div>',
        `<span class="site-subcount${count ? '' : ' is-zero'}">${count} 个</span>`,
        `<button type="button" class="site-edit" aria-label="编辑位点 ${label}" title="编辑位点 ${label}"><svg class="icon"><use href="#i-edit"></use></svg></button>`,
        `<button type="button" class="site-remove" aria-label="移除位点 ${label}" title="移除位点 ${label}"><svg class="icon"><use href="#i-trash"></use></svg></button>`,
        '</div>',
      ].join(''));
    });
    if (!state.sites.length) {
      items.push([
        '<div class="site-empty-strip">',
        '<svg class="icon"><use href="#i-atom"></use></svg>',
        '还没有取代位点。<br>点击「添加位点」，在三维骨架上选一对相连的原子。',
        '</div>',
      ].join(''));
    }
    body.innerHTML = items.join('') + buildComposerHtml();
    countEl.textContent = String(state.sites.length);
    body.scrollTop = oldScroll;
    if (!atoms.length) body.scrollTop = 0;
  }

  function renderActiveSiteBanner() {
    const banner = $('active-site-banner');
    if (state.composer) {
      const editing = state.composer.editingSiteId ? state.sites.find((site) => site.id === state.composer.editingSiteId) : null;
      const index = editing ? siteIndexById(editing.id) : -1;
      banner.innerHTML = [
        '<div class="active-site-left">',
        `<span class="site-chip">${editing && index >= 0 ? siteLabel(index) : '+'}</span>`,
        '<div class="active-site-text">',
        `<strong>${editing ? `正在编辑位点 ${siteLabel(index)}` : '正在添加新位点'}</strong>`,
        '<small>保存位点后即可为它选择取代基</small>',
        '</div>',
        '</div>',
        `<span class="banner-hint">${editing ? 'EDITING' : 'NEW SITE'}</span>`,
      ].join('');
      return;
    }
    const site = getActiveSite();
    if (site) {
      const index = siteIndexById(site.id);
      const label = siteLabel(index);
      const count = site.subs.length;
      banner.innerHTML = [
        '<div class="active-site-left">',
        `<span class="site-chip">${label}</span>`,
        '<div class="active-site-text">',
        `<strong>位点 ${label} · ${escapeHtml(bondDisplay(site))}</strong>`,
        `<small title="${escapeHtml(site.subs.map(subName).join(' / '))}">${count ? `${count} 个取代基 · ${escapeHtml(siteSubSummary(site))}` : '尚未选择取代基'}</small>`,
        '</div>',
        '</div>',
        '<span class="banner-hint">ACTIVE</span>',
      ].join('');
      return;
    }
    banner.innerHTML = [
      '<div class="active-site-left">',
      '<span class="site-chip">?</span>',
      '<div class="active-site-text">',
      `<strong>${state.sites.length ? '请选择一个位点' : '还没有选择位点'}</strong>`,
      `<small>${state.sites.length ? '点击左侧位点管理取代基' : '在左侧添加第一个取代位点'}</small>`,
      '</div>',
      '</div>',
      '<span class="banner-hint">LIBRARY</span>',
    ].join('');
  }

  /* ───────────────────────── Library ───────────────────────── */

  function availableCategories() {
    const list = ['all'];
    for (const key of CATEGORY_ORDER) {
      if (key === 'Custom' && !state.customLibrary.length && state.libraryFilter.category !== 'Custom') continue;
      if (state.categories[key] || state.library.some((sub) => sub.category === key)) list.push(key);
    }
    return list;
  }

  function formulaHtml(formula) {
    const escaped = escapeHtml(formula || '—');
    return escaped.replace(/(\d+)/g, '<sub>$1</sub>');
  }

  function filteredLibrary() {
    const { category, query } = state.libraryFilter;
    const needle = query.trim().toLowerCase();
    return state.library.filter((sub) => {
      if (category !== 'all' && sub.category !== category) return false;
      if (!needle) return true;
      const haystack = [
        sub.name, sub.nameEn, sub.id, sub.formula, sub.description, sub.smiles,
        state.categories[sub.category] || '',
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(needle);
    });
  }

  function renderLibrary({ resetScroll = false } = {}) {
    const grid = $('library-grid');
    if (grid.querySelector('.sub-card')) state.libraryScrollTop = grid.scrollTop;
    const oldScroll = resetScroll ? 0 : (state.libraryScrollTop || 0);
    const categories = availableCategories();
    if (!categories.includes(state.libraryFilter.category)) state.libraryFilter.category = 'all';
    if (!state.libraryLoading) {
      $('category-tabs').innerHTML = categories.map((key) => {
        const label = key === 'all' ? '全部' : state.categories[key] || key;
        return `<button type="button" class="cat-tab${state.libraryFilter.category === key ? ' is-active' : ''}" role="tab" aria-selected="${state.libraryFilter.category === key}" data-category="${key}">${escapeHtml(label)}</button>`;
      }).join('');
    } else {
      $('category-tabs').innerHTML = '';
    }
    const active = isLibraryLocked() ? null : getActiveSite();
    let html = '';
    let filtered = [];
    if (state.libraryLoading) {
      html = '<div class="library-empty"><strong>正在载入取代基库…</strong>29 种预制取代基即将就绪。</div>';
    } else if (state.libraryError) {
      html = `<div class="library-empty"><strong>无法载入取代基库</strong>${escapeHtml(state.libraryError)}<br>请刷新页面重试。</div>`;
    } else {
      filtered = filteredLibrary();
      if (!filtered.length) {
        html = '<div class="library-empty"><strong>没有匹配的取代基</strong>换一个关键词，或清除筛选后再试。<br><button type="button" class="text-btn" data-action="library-reset">清除筛选</button></div>';
      } else {
        html = filtered.map((sub) => {
          const selected = !!(active && active.subs.includes(sub.id));
          const color = CAT_COLORS[sub.category] || CAT_COLORS.other;
          const nameEn = sub.nameEn || sub.id || '';
          const desc = sub.description || '导入的 LME 取代基';
          return [
            `<button type="button" class="sub-card${selected ? ' is-selected' : ''}" style="--cat:${color}" data-sub-id="${escapeHtml(sub.id)}" aria-pressed="${selected ? 'true' : 'false'}" title="${escapeHtml(sub.name)} · ${escapeHtml(desc)}">`,
            '<span class="sub-top">',
            `<span class="sub-formula">${formulaHtml(sub.formula)}</span>`,
            `<span class="sub-check" aria-hidden="true"><svg class="icon"><use href="#${selected ? 'i-check' : 'i-plus'}"></use></svg></span>`,
            '</span>',
            `<span class="sub-name">${escapeHtml(sub.name)}${sub.category === 'Custom' ? ' <span class="sub-custom-flag">自建</span>' : ''}</span>`,
            `<span class="sub-en">${escapeHtml(nameEn)}</span>`,
            `<span class="sub-desc">${escapeHtml(desc)}</span>`,
            '</button>',
          ].join('');
        }).join('');
      }
    }
    grid.innerHTML = html;
    grid.scrollTop = oldScroll;
    const total = state.library.length;
    const left = state.libraryLoading
      ? '正在载入…'
      : state.libraryError
        ? '取代基库不可用'
        : `显示 <strong>${filtered.length}</strong> / ${total} 种`;
    let right;
    if (active) right = `位点 ${siteLabelFor(active)} 已选 <strong>${active.subs.length}</strong>`;
    else if (state.composer) right = '保存或取消位点编辑后再选择';
    else right = '请先选择位点';
    $('library-meta').innerHTML = `<span>${left}</span><span class="meta-hint">${right}</span>`;
    renderActiveSiteBanner();
  }

  /* ───────────────────────── Combination directory ───────────────────────── */

  function recomputeCombos() {
    state.comboRenderLimit = 60;
    state.comboLimitExceeded = false;
    state.combos = [];
    const count = combinationCount();
    if (count > MAX_COMBINATIONS) {
      state.comboLimitExceeded = true;
      state.activeComboKey = null;
      return;
    }
    if (!count) {
      state.activeComboKey = null;
      return;
    }
    let acc = [{ members: [], key: '' }];
    state.sites.forEach((site, siteIndex) => {
      const next = [];
      for (const base of acc) {
        for (const subId of site.subs) {
          const member = {
            siteId: site.id,
            siteIndex,
            siteLabel: siteLabel(siteIndex),
            center: site.center,
            replace: site.replace,
            subId,
          };
          next.push({
            members: [...base.members, member],
            key: base.key ? `${base.key}|${site.id}:${subId}` : `${site.id}:${subId}`,
          });
        }
      }
      acc = next;
    });
    state.combos = acc;
    if (!state.combos.some((combo) => combo.key === state.activeComboKey)) {
      state.activeComboKey = state.combos.length ? state.combos[0].key : null;
    }
  }

  function comboCardHtml(combo, index) {
    const active = combo.key === state.activeComboKey;
    const parts = combo.members.map((member) => (
      `<span class="combo-part"><i>${escapeHtml(member.siteLabel)}</i>${escapeHtml(subName(member.subId))}</span>`
    )).join('');
    return [
      `<button type="button" class="combo-card${active ? ' is-active' : ''}" data-combo-key="${escapeHtml(combo.key)}" aria-pressed="${active ? 'true' : 'false'}" title="${escapeHtml(comboDisplayName(combo))}">`,
      `<span class="combo-no">${pad2(index + 1)}</span>`,
      '<span class="combo-info">',
      `<span class="combo-kicker">Combination ${pad2(index + 1)}</span>`,
      `<span class="combo-parts">${parts}</span>`,
      '</span>',
      '<span class="combo-arrow" aria-hidden="true"><svg class="icon"><use href="#i-arrow-right"></use></svg></span>',
      '</button>',
    ].join('');
  }

  function renderCombos({ resetScroll = false } = {}) {
    const count = combinationCount();
    $('combo-count').textContent = state.comboLimitExceeded ? '10,000+' : String(count);
    const formulaParts = [];
    state.sites.forEach((site, index) => {
      if (index) formulaParts.push('<span class="formula-arrow" aria-hidden="true">+</span>');
      formulaParts.push(
        `<span class="formula-chip" title="位点 ${siteLabel(index)}：${escapeHtml(bondDisplay(site))}，${site.subs.length} 种取代基"><i>${siteLabel(index)}</i> ${site.subs.length} 种</span>`,
      );
    });
    $('combos-formula').innerHTML = formulaParts.join('');
    const body = $('combo-body');
    const oldRail = $('combo-rail');
    const oldRailScroll = resetScroll || !oldRail ? 0 : oldRail.scrollLeft;
    if (!state.molecule) {
      body.innerHTML = [
        '<div class="combos-empty">',
        '<span class="combo-empty-ico"><svg class="icon"><use href="#i-atom"></use></svg></span>',
        '<strong>等待分子与取代基</strong>',
        '<p>载入分子并添加一个取代位点后，组合会自动出现在这里。</p>',
        '</div>',
      ].join('');
      return;
    }
    if (state.comboLimitExceeded) {
      body.innerHTML = [
        '<div class="combos-empty">',
        '<span class="combo-empty-ico"><svg class="icon"><use href="#i-info"></use></svg></span>',
        `<strong>组合数 ${count.toLocaleString('en-US')} 超过 10,000 个上限</strong>`,
        '<p>请减少位点数量，或减少每个位点选择的取代基后再试。<br>当前选择不会被导出或运行。</p>',
        '</div>',
      ].join('');
      return;
    }
    if (!state.combos.length) {
      const emptySites = state.sites.filter((site) => !site.subs.length);
      const names = emptySites.map((site) => `位点 ${siteLabelFor(site)}`).join('、');
      body.innerHTML = state.sites.length
        ? [
            '<div class="combos-empty">',
            '<span class="combo-empty-ico"><svg class="icon"><use href="#i-plus"></use></svg></span>',
            '<strong>等待取代基</strong>',
            `<p>${escapeHtml(names)} 还没有选择取代基。<br>在右侧点击取代基卡片，组合会立即计算并自动预览。</p>`,
            '</div>',
          ].join('')
        : [
            '<div class="combos-empty">',
            '<span class="combo-empty-ico"><svg class="icon"><use href="#i-plus"></use></svg></span>',
            '<strong>还没有组合</strong>',
            '<p>先在左侧添加一个取代位点，并为它选择至少一个取代基。</p>',
            '</div>',
          ].join('');
      return;
    }
    const visible = state.combos.slice(0, state.comboRenderLimit);
    const cards = visible.map((combo, index) => comboCardHtml(combo, index)).join('');
    const more = state.combos.length > state.comboRenderLimit
      ? `<button type="button" class="combo-load-more" data-action="combo-load-more">再显示 ${Math.min(60, state.combos.length - state.comboRenderLimit)} 个<br><small>还有 ${state.combos.length - state.comboRenderLimit} 个组合</small></button>`
      : '';
    const current = activeCombo();
    body.innerHTML = [
      '<div class="combo-rail-wrap">',
      `<div class="combo-rail" id="combo-rail" aria-label="组合列表">${cards}${more}</div>`,
      '<div class="combo-note">',
      '<svg class="icon"><use href="#i-info"></use></svg>',
      `<span>${current ? `当前预览：<strong>${pad2(activeComboIndex() + 1)} / ${pad2(state.combos.length)}</strong> · ${escapeHtml(comboMiniLabel(current))}。` : ''}点击任意组合即可预览；导出与运行会包含全部 ${state.combos.length.toLocaleString('en-US')} 个组合。</span>`,
      '</div>',
      '</div>',
    ].join('');
    const rail = $('combo-rail');
    if (rail) rail.scrollLeft = oldRailScroll;
  }

  /* ───────────────────────── Header runner pill / summary ───────────────────────── */

  function updateRunnerPill() {
    const pill = $('runner-pill');
    const label = $('runner-label');
    const dot = $('runner-dot');
    pill.classList.remove('is-ready', 'is-missing', 'is-checking');
    if (!state.runner) {
      pill.classList.add('is-checking');
      label.textContent = '检测 LME…';
      pill.title = '点击设置 LME 可执行文件路径';
      return;
    }
    if (state.runner.available) {
      pill.classList.add('is-ready');
      label.textContent = 'LME 就绪';
      pill.title = `${state.runner.message || '已找到 LME'}${state.runner.path ? '\n' + state.runner.path : ''}`;
    } else {
      pill.classList.add('is-missing');
      label.textContent = '配置 LME 路径';
      pill.title = `${state.runner.message || '未找到 LME'}\n点击指定 lmers 可执行文件路径`;
    }
  }

  function isDesignReady() {
    if (!state.molecule || !state.sites.length) return false;
    if (state.composer) return false;
    if (state.sites.some((site) => !site.subs.length)) return false;
    if (state.comboLimitExceeded) return false;
    const count = combinationCount();
    if (!count || state.combos.length !== count) return false;
    if (!state.activeComboKey || !state.combos.some((combo) => combo.key === state.activeComboKey)) return false;
    if (state.loadingPreview || state.previewError) return false;
    return state.comboMolecules.has(state.activeComboKey);
  }

  function updateSummary() {
    const countEl = $('summary-count');
    const detailEl = $('summary-detail');
    const bar = $('action-bar');
    const runBtn = $('run-btn');
    const exportBtn = $('export-btn');
    let title = '正在准备示例…';
    let detail = '读取分子与取代基库';
    let ready = false;

    if (state.startingRun) {
      title = '正在启动 LME 任务…';
      detail = '即将打开运行中心';
    } else if (state.exporting) {
      title = '正在打包工作流…';
      detail = 'ZIP 包含 YAML、分子与取代基';
    } else if (state.sampleLoading && !state.molecule) {
      title = '正在准备示例…';
      detail = '读取分子与取代基库';
    } else if (!state.molecule) {
      title = '先载入一个分子';
      detail = '支持 XYZ / LME 文件';
    } else if (state.composer) {
      const editingSite = state.composer.editingSiteId ? state.sites.find((site) => site.id === state.composer.editingSiteId) : null;
      title = editingSite ? `正在编辑位点 ${siteLabelFor(editingSite)}` : '正在定义新的取代位点';
      detail = '在三维骨架中点选原子，或使用下拉框；保存后更新组合';
    } else if (!state.sites.length) {
      title = '添加一个取代位点';
      detail = '在三维骨架上选择一对相连的原子';
    } else {
      const missing = state.sites.filter((site) => !site.subs.length).map(siteLabelFor);
      const count = combinationCount();
      if (missing.length) {
        title = `位点 ${missing.join('、')} 还未选择取代基`;
        detail = '在右侧取代基库中点击卡片即可添加';
      } else if (state.comboLimitExceeded) {
        title = `组合数 ${count.toLocaleString('en-US')} 超过 10,000 上限`;
        detail = '请减少位点或取代基数量';
      } else if (state.loadingPreview && !state.combos.length) {
        title = '正在构建组合目录…';
        detail = '请稍候';
      } else if (state.loadingPreview) {
        title = `正在预览组合 ${pad2(activeComboIndex() + 1)} / ${pad2(state.combos.length)}`;
        detail = '正在生成三维结构…';
      } else if (state.previewError) {
        title = '当前组合预览失败';
        detail = state.previewError;
      } else if (state.combos.length && state.combos.length === count) {
        ready = isDesignReady();
        const current = activeCombo();
        title = `${count.toLocaleString('en-US')} 个组合 · ${state.sites.length} 个位点`;
        detail = `当前 ${pad2(activeComboIndex() + 1)} / ${pad2(count)} · ${current ? comboDisplayName(current) : '—'}`;
      } else {
        title = '完善位点与取代基配置';
        detail = '添加至少一个取代基以生成组合';
      }
    }

    countEl.textContent = title;
    detailEl.textContent = detail;
    bar.classList.toggle('is-ready', ready && !state.startingRun && !state.exporting);
    const disabled = !ready || !!state.startingRun || !!state.exporting;
    runBtn.disabled = disabled;
    exportBtn.disabled = disabled;
    runBtn.setAttribute('aria-busy', state.startingRun ? 'true' : 'false');
    exportBtn.setAttribute('aria-busy', state.exporting ? 'true' : 'false');
    const runLabel = runBtn.querySelector('span');
    if (runLabel) runLabel.textContent = state.startingRun ? '正在启动…' : '运行并查看结果';
    const runIcon = runBtn.querySelector('svg');
    if (runIcon) runIcon.classList.toggle('is-spinning', !!state.startingRun);
    const exportIcon = exportBtn.querySelector('svg');
    if (exportIcon) exportIcon.classList.toggle('is-spinning', !!state.exporting);
  }

  /* ───────────────────────── Preview / design lifecycle ───────────────────────── */

  function composerTip() {
    if (!state.composer) return '';
    const draft = state.composer.draft;
    const validation = composerValidation();
    if (draft.center == null) return '点击三维骨架中的原子，设为中心原子。';
    if (draft.replace == null) return `已选中心 ${atomLabel(draft.center)}。继续点击相邻原子作为离去原子。`;
    if (!validation.valid) return '这两个原子没有直接成键。请点击相邻原子作为离去原子，或从下拉框重新选择。';
    return `点击另一个原子可更换离去原子；中心 ${atomLabel(draft.center)} · 离去 ${atomLabel(draft.replace)}。`;
  }

  function updateBaseViewerChrome() {
    if (!state.molecule) return;
    const pill = $('viewer-pill');
    const subtitle = $('viewer-subtitle');
    const badge = $('viewer-badge');
    pill.hidden = false;
    badge.hidden = false;
    badge.textContent = `${state.molecule.atoms.length} 原子`;
    $('viewer-return-btn').hidden = true;
    if (state.composer) {
      pill.textContent = 'Site picker';
      subtitle.textContent = '原始骨架 · 点击原子定义位点';
      hideViewerNotice();
      if (!state.viewerFailed) setViewerTip(composerTip());
      updateLabelButton();
      return;
    }
    pill.textContent = 'Starting molecule';
    subtitle.textContent = `${moleculeDisplayName()} · ${state.molecule.atoms.length} 个原子`;
    hideViewerTip();
    if (state.viewerFailed) return;
    const missing = state.sites.filter((site) => !site.subs.length);
    if (!state.sites.length) {
      setViewerNotice('点击左侧「添加位点」，在三维骨架中选择中心原子与离去原子。', 'info');
    } else if (missing.length) {
      setViewerNotice(`为位点 ${missing.map(siteLabelFor).join('、')} 选择至少一个取代基，即可开始组合预览。`, 'info');
    } else if (state.comboLimitExceeded) {
      setViewerNotice('组合数超过 10,000 个上限，请减少位点或取代基数量。', 'warning');
    } else {
      hideViewerNotice();
    }
  }

  function displayBaseMolecule() {
    state.loadingPreview = false;
    state.previewError = null;
    if (!state.molecule) {
      if (!state.viewerFailed) showEmptyViewer();
      updateSummary();
      return;
    }
    hideViewerTip();
    hideViewerNotice();
    renderViewerMolecule(state.molecule, { comboKey: null });
    updateBaseViewerChrome();
    updateSummary();
  }

  function setComboLoadingChrome(combo) {
    const index = state.combos.findIndex((item) => item.key === combo.key);
    const total = state.combos.length;
    state.loadingPreview = true;
    state.previewError = null;
    state.activeComboKey = combo.key;
    hideViewerTip();
    $('viewer-pill').hidden = false;
    $('viewer-pill').textContent = `Combination ${pad2(index + 1)} / ${pad2(total)}`;
    $('viewer-subtitle').textContent = `正在构建第 ${index + 1} / ${total} 个组合…`;
    $('viewer-return-btn').hidden = true;
    if (state.viewerShownVersion !== state.designVersion && state.molecule && !state.viewerFailed) {
      renderViewerMolecule(state.molecule, { comboKey: null });
    }
    if (!state.viewerFailed) {
      setViewerNotice(`正在构建第 ${pad2(index + 1)} / ${pad2(total)} 个组合 · ${comboDisplayName(combo)}…`, 'info', { spinner: true });
    }
    updateSummary();
  }

  function displayComboMolecule(combo, molecule) {
    const index = state.combos.findIndex((item) => item.key === combo.key);
    const total = state.combos.length;
    state.loadingPreview = false;
    state.previewError = null;
    renderViewerMolecule(molecule, { comboKey: combo.key });
    const pill = $('viewer-pill');
    pill.hidden = false;
    pill.textContent = `Combination ${pad2(index + 1)} / ${pad2(total)}`;
    $('viewer-subtitle').textContent = `第 ${index + 1} / ${total} 个组合 · ${comboDisplayName(combo)}`;
    $('viewer-return-btn').hidden = true;
    $('viewer-badge').hidden = false;
    $('viewer-badge').textContent = `${(molecule.atoms || []).length} 原子`;
    hideViewerTip();
    hideViewerNotice();
    updateSummary();
  }

  function showComboError(combo, message) {
    const index = state.combos.findIndex((item) => item.key === combo.key);
    const total = state.combos.length;
    state.loadingPreview = false;
    state.previewError = message;
    $('viewer-pill').hidden = false;
    $('viewer-pill').textContent = `Combination ${pad2(index + 1)} / ${pad2(total)}`;
    $('viewer-subtitle').textContent = `组合 ${index + 1} / ${total} · 预览失败`;
    $('viewer-return-btn').hidden = true;
    hideViewerTip();
    if (!state.viewerFailed) setViewerNotice(`预览失败：${message}。点击该组合可重试。`, 'warning');
    updateSummary();
  }

  async function previewCombo(key, { force = false } = {}) {
    if (!state.molecule || state.composer) return;
    const combo = state.combos.find((item) => item.key === key);
    if (!combo) return;
    if (state.activeComboKey !== key) {
      state.activeComboKey = key;
      renderCombos();
    }
    const cached = state.comboMolecules.get(key);
    if (cached && !force) {
      displayComboMolecule(combo, cached);
      return;
    }
    const cachedError = state.comboErrors.get(key);
    if (cachedError && !force) {
      if (state.viewerShownVersion !== state.designVersion) {
        renderViewerMolecule(state.molecule, { comboKey: null });
      }
      showComboError(combo, cachedError);
      return;
    }
    const version = state.designVersion;
    setComboLoadingChrome(combo);
    try {
      const payload = {
        molecule: state.molecule,
        steps: combo.members.map((member) => ({
          center: member.center,
          replace: member.replace,
          substituentId: member.subId,
        })),
        customLibrary: state.customLibrary,
      };
      const data = await apiJson('/api/preview', { method: 'POST', body: payload });
      if (version !== state.designVersion) return;
      if (!data.molecule) throw new Error('服务没有返回分子预览');
      state.comboMolecules.set(key, data.molecule);
      state.comboErrors.delete(key);
      if (state.activeComboKey === key && !state.composer) {
        displayComboMolecule(combo, data.molecule);
      }
    } catch (err) {
      if (version !== state.designVersion) return;
      const message = err && err.message ? err.message : '未知错误';
      state.comboErrors.set(key, message);
      if (state.activeComboKey === key && !state.composer) {
        showComboError(combo, message);
      }
    }
  }

  function designChanged() {
    if (!state.molecule) return;
    state.designVersion += 1;
    state.comboMolecules.clear();
    state.comboErrors.clear();
    state.comboRenderLimit = 60;
    state.loadingPreview = false;
    state.previewError = null;
    recomputeCombos();
    hideViewerTip();
    renderSites();
    renderLibrary();
    renderCombos();
    updateSummary();
    if (state.combos.length && state.activeComboKey) {
      previewCombo(state.activeComboKey);
    } else {
      displayBaseMolecule();
    }
  }

  function applyMolecule(molecule, filename, source, notes = []) {
    state.designVersion += 1;
    state.molecule = molecule;
    state.moleculeFilename = filename || 'molecule.xyz';
    state.moleculeSource = source || '文件';
    state.moleculeNotes = Array.isArray(notes) ? notes : [];
    state.sites = [];
    state.siteSeq = 0;
    state.activeSiteId = null;
    state.composer = null;
    state.combos = [];
    state.activeComboKey = null;
    state.comboLimitExceeded = false;
    state.comboRenderLimit = 60;
    state.comboMolecules = new Map();
    state.comboErrors = new Map();
    state.loadingPreview = false;
    state.previewError = null;
    state.labelsVisible = false;
    state.viewerShownVersion = -1;
    hideViewerTip();
    hideViewerNotice();
    if (!state.projectNameTouched) $('project-name').value = autoProjectName();
    renderMoleculePanel();
    updateLabelButton();
    renderSites();
    renderCombos();
    renderLibrary();
    displayBaseMolecule();
  }

  async function loadExample(notify = false) {
    const seq = ++state.moleculeLoadSeq;
    state.sampleLoading = true;
    $('sample-btn').disabled = true;
    updateSummary();
    try {
      const example = await apiJson('/api/example');
      const parsed = await apiJson('/api/molecule/parse', {
        method: 'POST',
        body: { content: example.content, filename: example.filename },
      });
      if (seq !== state.moleculeLoadSeq) return;
      state.sampleLoading = false;
      state.projectNameTouched = false;
      applyMolecule(parsed.molecule, example.filename, '示例', parsed.notes || []);
      if (state.molecule.atoms.length > 16) {
        const subs = ['fluoro', 'methoxy', 'hydroxyl'].filter((id) => subById(id));
        if (subs.length) {
          const site = { id: `s${++state.siteSeq}`, center: 6, replace: 16, subs };
          state.sites.push(site);
          state.activeSiteId = site.id;
          state.projectNameTouched = false;
          $('project-name').value = autoProjectName();
          designChanged();
        }
      }
      if (notify) showToast('已重新载入对乙酰氨基酚示例', 'success');
    } catch (err) {
      if (seq !== state.moleculeLoadSeq) return;
      state.sampleLoading = false;
      if (!state.molecule) {
        if (!state.viewerFailed) {
          const empty = $('viewer-empty');
          empty.innerHTML = '<span class="viewer-empty-ico"><svg class="icon"><use href="#i-atom"></use></svg></span><strong>示例暂时不可用</strong><p>请从左侧上传一个 XYZ 或 LME 文件开始设计。</p>';
          empty.hidden = false;
          $('viewport').classList.add('is-empty');
          $('mol-title').textContent = '示例载入失败';
        }
      }
      updateSummary();
      showToast(err && err.message ? err.message : '载入示例失败', 'error');
    } finally {
      $('sample-btn').disabled = false;
    }
  }

  async function readTextFile(file) {
    if (file && typeof file.text === 'function') return file.text();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('文件读取失败'));
      reader.readAsText(file);
    });
  }

  function sourceFromFilename(filename) {
    const ext = String(filename || '').toLowerCase().split('.').pop();
    if (ext === 'xyz') return 'XYZ';
    if (ext === 'lme') return 'LME';
    return '文件';
  }

  async function loadMoleculeText(content, filename) {
    const seq = ++state.moleculeLoadSeq;
    $('upload-molecule-btn').disabled = true;
    setViewerNotice(`正在解析 ${filename}…`, 'info', { spinner: true });
    try {
      const data = await apiJson('/api/molecule/parse', {
        method: 'POST',
        body: { content, filename },
      });
      if (seq !== state.moleculeLoadSeq) return;
      if (!data.molecule) throw new Error('文件没有返回有效的分子');
      state.sampleLoading = false;
      applyMolecule(data.molecule, filename, sourceFromFilename(filename), data.notes || []);
      const name = moleculeDisplayName();
      const note = (data.notes || []).length ? '；XYZ 无显式键信息，已按原子间距离推断成键' : '';
      showToast(`已载入 ${name}${note}`, 'success', 4200);
    } catch (err) {
      if (seq !== state.moleculeLoadSeq) return;
      hideViewerNotice();
      showToast(err && err.message ? err.message : '无法解析该分子文件', 'error', 4600);
      if (!state.molecule) updateSummary();
    } finally {
      if (seq === state.moleculeLoadSeq) $('upload-molecule-btn').disabled = false;
    }
  }

  async function handleMoleculeFileInput(event) {
    const input = event.target;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    try {
      const content = await readTextFile(file);
      await loadMoleculeText(content, file.name);
    } catch (err) {
      $('upload-molecule-btn').disabled = false;
      showToast(err && err.message ? err.message : '读取文件失败', 'error');
    }
  }

  async function importSubstituentFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    let added = 0;
    let failed = 0;
    let firstError = '';
    for (const file of files) {
      try {
        const content = await readTextFile(file);
        const data = await apiJson('/api/substituent/parse', {
          method: 'POST',
          body: { content, filename: file.name },
        });
        const sub = data.substituent;
        if (!sub || !Array.isArray(sub.atoms) || !Array.isArray(sub.bonds)) {
          throw new Error('文件不是有效的 LME 取代基');
        }
        const baseRaw = String(sub.id || sub.title || file.name.replace(/\.[^.]+$/, '') || 'sub');
        const base = baseRaw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'sub';
        let id = `custom-${base}`;
        let suffix = 2;
        while (state.library.some((item) => item.id === id)) {
          id = `custom-${base}-${suffix}`;
          suffix += 1;
        }
        const custom = {
          ...sub,
          id,
          name: String(sub.name || sub.title || file.name.replace(/\.[^.]+$/, '') || '自建取代基').trim(),
          nameEn: String(sub.nameEn || base.replace(/-/g, ' ')).toUpperCase(),
          formula: sub.formula || '—',
          category: 'Custom',
          description: String(sub.description || '导入的 LME 取代基').trim(),
          title: String(sub.title || sub.name || file.name.replace(/\.[^.]+$/, '') || '自建取代基').trim(),
        };
        state.customLibrary.push(custom);
        state.library.push(custom);
        added += 1;
      } catch (err) {
        failed += 1;
        if (!firstError) firstError = err && err.message ? err.message : String(err);
      }
    }
    if (added) {
      state.libraryFilter = { category: 'Custom', query: '' };
      $('library-search').value = '';
      state.libraryScrollTop = 0;
      renderLibrary({ resetScroll: true });
      const tail = failed ? `；${failed} 个失败${firstError ? `：${firstError}` : ''}` : '，可在「自定义」分类中选取';
      showToast(`已导入 ${added} 个自建取代基${tail}`, failed ? 'warning' : 'success', 4600);
    } else if (failed) {
      showToast(`导入失败：${firstError || '请检查 LME 取代基格式'}`, 'error', 4800);
    }
  }

  async function handleSubstituentFileInput(event) {
    const input = event.target;
    const files = input.files ? Array.from(input.files) : [];
    input.value = '';
    await importSubstituentFiles(files);
  }

  function buildProjectPayload() {
    return {
      name: projectNameValue(),
      molecule: state.molecule,
      sites: state.sites.map((site) => ({
        center: site.center,
        replace: site.replace,
        substituentIds: site.subs.slice(),
      })),
      customLibrary: state.customLibrary,
      exportStructures: true,
    };
  }

  /* ───────────────────────── Site selection / composer ───────────────────────── */

  function scrollSitesToBottom() {
    const body = $('sites-body');
    if (body) body.scrollTop = body.scrollHeight;
  }

  function startSiteComposer(siteId = null) {
    if (!state.molecule || !state.molecule.atoms.length) {
      showToast('请先载入一个分子。', 'warning');
      return;
    }
    const atoms = state.molecule.atoms;
    const editing = siteId ? state.sites.find((site) => site.id === siteId) : null;
    let center = 0;
    let replace = null;
    if (editing) {
      center = editing.center;
      replace = editing.replace;
    } else {
      const firstBond = (state.molecule.bonds || []).find((bond) => bond[0] === 0 || bond[1] === 0);
      if (firstBond) replace = firstBond[0] === 0 ? firstBond[1] : firstBond[0];
      else if (atoms.length > 1) replace = 1;
      if (replace === center) replace = null;
    }
    state.composer = {
      editingSiteId: editing ? editing.id : null,
      draft: { center, replace },
      pickTarget: 'replace',
    };
    state.loadingPreview = false;
    state.previewError = null;
    hideViewerTip();
    hideViewerNotice();
    renderSites();
    renderLibrary();
    if (!state.viewerFailed) {
      renderViewerMolecule(state.molecule, { comboKey: null });
      updateBaseViewerChrome();
    }
    updateSummary();
    scrollSitesToBottom();
    window.requestAnimationFrame(scrollSitesToBottom);
  }

  function refreshComposerUI() {
    if (!state.composer) return;
    renderSites();
    scrollSitesToBottom();
    updateBaseViewerChrome();
    if (state.viewer && state.viewerShownMolecule === state.molecule) {
      try {
        drawDraftHighlights(state.viewer, state.molecule);
        state.viewer.render();
      } catch (err) { /* ignore */ }
    }
    updateSummary();
  }

  function cancelComposer() {
    if (!state.composer) return;
    state.composer = null;
    hideViewerTip();
    state.loadingPreview = false;
    state.previewError = null;
    renderSites();
    renderLibrary();
    if (state.combos.length && state.activeComboKey) {
      previewCombo(state.activeComboKey);
    } else {
      displayBaseMolecule();
    }
  }

  function saveComposer() {
    if (!state.composer) return;
    const validation = composerValidation();
    if (!validation.valid) {
      showToast(validation.message, 'warning');
      return;
    }
    const { center, replace } = state.composer.draft;
    const editingId = state.composer.editingSiteId;
    let site;
    if (editingId) {
      site = state.sites.find((item) => item.id === editingId);
      if (!site) return;
      site.center = center;
      site.replace = replace;
    } else {
      site = { id: `s${++state.siteSeq}`, center, replace, subs: [] };
      state.sites.push(site);
    }
    const label = siteLabel(siteIndexById(site.id));
    const wasNew = !editingId;
    state.activeSiteId = site.id;
    state.composer = null;
    hideViewerTip();
    hideViewerNotice();
    designChanged();
    showToast(wasNew ? `位点 ${label} 已添加，请为它选择取代基` : `位点 ${label} 已更新，组合已重新计算`, 'success');
  }

  function removeSite(siteId) {
    const index = siteIndexById(siteId);
    if (index < 0) return;
    const label = siteLabel(index);
    if (state.composer) {
      state.composer = null;
      hideViewerTip();
    }
    state.sites.splice(index, 1);
    if (state.activeSiteId === siteId) {
      const next = state.sites[Math.min(index, state.sites.length - 1)];
      state.activeSiteId = next ? next.id : null;
    }
    designChanged();
    showToast(`已移除位点 ${label}，组合已重新计算`, 'info');
  }

  function selectSite(siteId) {
    const site = state.sites.find((item) => item.id === siteId);
    if (!site) return;
    const hadComposer = !!state.composer;
    if (hadComposer) {
      state.composer = null;
      hideViewerTip();
      state.loadingPreview = false;
      state.previewError = null;
      renderSites();
    }
    if (state.activeSiteId === siteId && !hadComposer) {
      renderLibrary();
      return;
    }
    state.activeSiteId = siteId;
    renderSites();
    renderLibrary();
    if (state.combos.length && state.activeComboKey) {
      previewCombo(state.activeComboKey);
    } else {
      displayBaseMolecule();
    }
  }

  function handleSitesClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('#composer-cancel-btn')) {
      cancelComposer();
      return;
    }
    if (target.closest('#composer-save-btn')) {
      saveComposer();
      return;
    }
    if (target.closest('#site-composer')) return;
    const removeBtn = target.closest('.site-remove');
    if (removeBtn) {
      const item = removeBtn.closest('.site-item');
      if (item) removeSite(item.dataset.siteId);
      return;
    }
    const editBtn = target.closest('.site-edit');
    if (editBtn) {
      const item = editBtn.closest('.site-item');
      if (item) startSiteComposer(item.dataset.siteId);
      return;
    }
    const item = target.closest('.site-item');
    if (item) selectSite(item.dataset.siteId);
  }

  function handleSitesKeydown(event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target;
    if (!(target instanceof Element) || !target.classList.contains('site-item')) return;
    event.preventDefault();
    selectSite(target.dataset.siteId);
  }

  function handleSitesChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement) || !state.composer) return;
    const field = target.dataset.composerField;
    if (!field) return;
    const value = target.value === '' ? null : Number(target.value);
    if (value !== null && !Number.isInteger(value)) return;
    const draft = state.composer.draft;
    if (field === 'center') {
      if (value === null) {
        draft.center = null;
      } else if (value === draft.replace) {
        draft.center = value;
        draft.replace = null;
        showToast('中心原子和离去原子不能相同，请再选择一个新的离去原子。', 'warning');
      } else {
        draft.center = value;
      }
      state.composer.pickTarget = 'replace';
    } else {
      if (value !== null && value === draft.center) {
        showToast('中心原子和离去原子不能是同一个原子。', 'warning');
        refreshComposerUI();
        return;
      }
      draft.replace = value;
      state.composer.pickTarget = 'replace';
    }
    refreshComposerUI();
  }

  function handleViewerAtomClick(atom) {
    if (!state.composer || !state.molecule || state.viewerShownMolecule !== state.molecule) return;
    if (!atom) return;
    let index = Number(atom.index);
    const count = state.molecule.atoms.length;
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      const serial = Number(atom.serial);
      if (Number.isInteger(serial) && serial >= 1 && serial <= count) index = serial - 1;
      else return;
    }
    const draft = state.composer.draft;
    if (state.composer.pickTarget === 'center') {
      draft.center = index;
      if (draft.replace === index) draft.replace = null;
      state.composer.pickTarget = 'replace';
    } else {
      if (index === draft.center) {
        showToast('中心原子和离去原子不能是同一个原子。', 'warning');
        return;
      }
      draft.replace = index;
    }
    refreshComposerUI();
  }

  function handleLibraryClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const card = target.closest('.sub-card');
    if (!card) return;
    if (state.libraryLoading || state.libraryError) return;
    if (state.composer) {
      showToast(state.composer.editingSiteId ? '请先保存或取消位点编辑，再调整取代基。' : '请先保存新位点，再为它选择取代基。', 'warning');
      return;
    }
    const site = getActiveSite();
    if (!site) {
      showToast('请先在左侧添加或选择一个取代基位点。', 'warning');
      return;
    }
    const sub = subById(card.dataset.subId);
    if (!sub) return;
    const existing = site.subs.indexOf(sub.id);
    if (existing >= 0) site.subs.splice(existing, 1);
    else site.subs.push(sub.id);
    hideViewerTip();
    designChanged();
    if (existing >= 0) {
      showToast(`已从位点 ${siteLabelFor(site)} 移除 ${sub.name}`, 'info', 2200);
    }
  }

  function handleCategoryClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const tab = target.closest('.cat-tab');
    if (!tab) return;
    const category = tab.dataset.category || 'all';
    if (category === state.libraryFilter.category) return;
    state.libraryFilter.category = category;
    state.libraryScrollTop = 0;
    renderLibrary({ resetScroll: true });
  }

  function handleSearchInput(event) {
    state.libraryFilter.query = event.target.value || '';
    state.libraryScrollTop = 0;
    renderLibrary({ resetScroll: true });
  }

  function resetLibraryFilter() {
    state.libraryFilter = { category: 'all', query: '' };
    $('library-search').value = '';
    state.libraryScrollTop = 0;
    renderLibrary({ resetScroll: true });
  }

  async function loadLibrary() {
    state.libraryLoading = true;
    state.libraryError = null;
    renderLibrary();
    try {
      const data = await apiJson('/api/library');
      if (!Array.isArray(data.substituents)) throw new Error('服务没有返回取代基列表');
      state.library = data.substituents.map((sub) => ({
        ...sub,
        nameEn: sub.nameEn || sub.id || '',
        description: sub.description || '',
      }));
      state.categories = data.categories || {};
      state.libraryLoading = false;
      renderLibrary();
      updateSummary();
    } catch (err) {
      state.libraryLoading = false;
      state.libraryError = err && err.message ? err.message : '无法连接取代基库';
      renderLibrary();
      updateSummary();
      showToast(`取代基库加载失败：${state.libraryError}`, 'error', 4200);
    }
  }

  /* ───────────────────────── Downloads / format helpers ───────────────────────── */

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename || 'download';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1600);
  }

  function formatBytes(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value < 0) return '—';
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatTime(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    try {
      return date.toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
    } catch (err) {
      return date.toLocaleString();
    }
  }

  function formatDuration(job) {
    const start = Date.parse(job.startedAt || job.createdAt || '');
    if (!Number.isFinite(start)) return '—';
    const endRaw = job.finishedAt ? Date.parse(job.finishedAt) : Date.now();
    const end = Number.isFinite(endRaw) ? endRaw : Date.now();
    const seconds = Math.max(0, (end - start) / 1000);
    if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
    const total = Math.round(seconds);
    if (total < 3600) return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`;
    return `${Math.floor(total / 3600)}h ${String(Math.floor((total % 3600) / 60)).padStart(2, '0')}m`;
  }

  function isActiveJob(job) {
    return !!job && (job.status === 'queued' || job.status === 'running');
  }

  function jobStatusLabel(status) {
    return ({
      queued: '排队中',
      running: '运行中',
      succeeded: '已完成',
      failed: '失败',
      cancelled: '已取消',
    })[status] || status || '未知';
  }

  function jobStatusClass(status) {
    return status === 'succeeded' ? 'completed' : (status || 'queued');
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (err) { /* fall through to the selection-based approach */ }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch (err) {
      return false;
    }
  }

  function setActiveNav(which) {
    const map = { workbench: 'nav-workbench', workflow: 'nav-workflow', run: 'nav-run' };
    Object.entries(map).forEach(([name, id]) => {
      const button = $(id);
      if (button) button.classList.toggle('is-active', name === which);
    });
  }

  /* ───────────────────────── Workflow modal ───────────────────────── */

  function workflowBodyHtml(info) {
    const manifest = info.manifest || {};
    const sites = Array.isArray(manifest.sites) ? manifest.sites : [];
    const source = manifest.source || {};
    const atomCount = Number.isFinite(Number(source.atomCount))
      ? Number(source.atomCount)
      : (state.molecule ? state.molecule.atoms.length : '—');
    const chips = sites.map((site, index) => {
      const subs = Array.isArray(site.substituents) ? site.substituents : [];
      const names = subs.map((sub) => sub.name || sub.id || '').filter(Boolean).join(' / ');
      const label = siteLabel(Number.isInteger(site.index) ? site.index - 1 : index);
      return `<span class="wf-chip" title="${escapeHtml(names)}"><b>位点 ${label}</b> ${escapeHtml(atomLabel(site.center))} → ${escapeHtml(atomLabel(site.replace))} <i>${subs.length} 个取代基</i></span>`;
    }).join('');
    return [
      '<div class="wf-metrics">',
      `<div class="wf-metric"><span>combinations</span><strong>${Number(info.combinationCount || 0).toLocaleString('en-US')}</strong></div>`,
      `<div class="wf-metric"><span>sites</span><strong>${sites.length}</strong></div>`,
      `<div class="wf-metric"><span>start atoms</span><strong>${escapeHtml(String(atomCount))}</strong></div>`,
      '</div>',
      `<div class="modal-kv"><span>文件 <b>workflow.inp.yaml</b></span><span>命令 <b>lmers -i workflow.inp.yaml</b></span><span>项目 <b>${escapeHtml(manifest.name || projectNameValue())}</b></span></div>`,
      chips ? `<div class="wf-chip-row" aria-label="工作流位点">${chips}</div>` : '',
      `<pre class="code-preview" id="workflow-code" tabindex="0">${escapeHtml(info.workflow || '')}</pre>`,
      '<div class="modal-actions">',
      '<span class="modal-note">下载完整工作流 ZIP 可获得 molecule.xyz、substituents/ 与 manifest.json。</span>',
      '<button type="button" class="btn btn-outline btn-sm" data-action="workflow-copy"><svg class="icon"><use href="#i-copy"></use></svg>复制 YAML</button>',
      '<button type="button" class="btn btn-primary btn-sm" data-action="workflow-download"><svg class="icon"><use href="#i-download"></use></svg>下载 YAML</button>',
      '</div>',
    ].join('');
  }

  async function loadWorkflowIntoModal() {
    const req = ++state.workflowReq;
    const holder = $('wf-body');
    if (holder) {
      holder.innerHTML = '<div class="callout"><svg class="icon"><use href="#i-clock"></use></svg><div>正在请求工作流 YAML…</div></div>';
    }
    try {
      const data = await apiJson('/api/workflow', { method: 'POST', body: buildProjectPayload() });
      if (req !== state.workflowReq || !state.modalOpen || state.modalKind !== 'workflow') return;
      state.workflowInfo = {
        workflow: data.workflow,
        manifest: data.manifest,
        slug: data.slug,
        combinationCount: data.combinationCount,
      };
      const target = $('wf-body');
      if (target) target.innerHTML = workflowBodyHtml(state.workflowInfo);
    } catch (err) {
      if (req !== state.workflowReq) return;
      const target = $('wf-body');
      if (target) {
        target.innerHTML = [
          `<div class="callout is-error"><svg class="icon"><use href="#i-info"></use></svg><div>无法生成工作流：${escapeHtml(err && err.message ? err.message : '未知错误')}</div></div>`,
          '<div class="modal-actions"><button type="button" class="btn btn-outline btn-sm" data-action="workflow-retry"><svg class="icon"><use href="#i-reset"></use></svg>重试</button></div>',
        ].join('');
      }
    }
  }

  function openWorkflowModal() {
    if (!isDesignReady()) {
      showToast('请先完成位点与取代基配置，并等待当前组合预览成功，再查看工作流。', 'warning');
      return;
    }
    if (state.modalOpen) closeModal();
    state.workflowInfo = null;
    setActiveNav('workflow');
    openModal({
      title: '工作流 YAML 预览',
      kicker: 'Workflow / LME',
      wide: true,
      kind: 'workflow',
      body: '<div id="wf-body"><div class="callout"><svg class="icon"><use href="#i-clock"></use></svg><div>正在请求工作流 YAML…</div></div></div>',
      onClose: () => {
        state.workflowReq += 1;
        state.workflowInfo = null;
        setActiveNav(state.drawerOpen ? 'run' : 'workbench');
      },
    });
    loadWorkflowIntoModal();
  }

  async function copyWorkflowYaml() {
    const info = state.workflowInfo;
    if (!info || !info.workflow) {
      showToast('工作流尚未生成完成，请稍候。', 'warning');
      return;
    }
    const copied = await copyText(info.workflow);
    showToast(copied ? 'YAML 已复制到剪贴板。' : '复制失败，请手动选中 YAML 文本复制。', copied ? 'success' : 'error');
  }

  function downloadWorkflowYaml() {
    const info = state.workflowInfo;
    if (!info || !info.workflow) {
      showToast('工作流尚未生成完成，请稍候。', 'warning');
      return;
    }
    const filename = `${info.slug || 'lme-project'}-workflow.inp.yaml`;
    triggerDownload(new Blob([info.workflow], { type: 'text/yaml;charset=utf-8' }), filename);
    showToast(`已下载 ${filename}`, 'success');
  }

  /* ───────────────────────── Help modal ───────────────────────── */

  function openHelpModal() {
    const body = [
      '<p class="modal-lead">四步把取代基想法变成可预览、可运行、可复现的 LME 工作流。</p>',
      '<div class="help-grid">',
      '<div class="help-card"><span class="help-num">01</span><div><h3>载入分子骨架</h3><p>点击左侧「上传分子」或把 XYZ / LME 文件拖到三维查看器。XYZ 不含显式键，本工具会按原子间距离推断成键。</p></div></div>',
      '<div class="help-card"><span class="help-num">02</span><div><h3>定义取代位点</h3><p>点击「添加位点」，在三维骨架中依次点击<strong>中心原子</strong>（保留）和相邻的<strong>离去原子</strong>（被取代基的连接原子替换）；也可以用下拉框精确选择。</p></div></div>',
      '<div class="help-card"><span class="help-num">03</span><div><h3>加入取代基变体</h3><p>先在位点列表选中一个位点，再点右侧卡片选择取代基，可多选。多个位点会自动组合成笛卡尔积，上限为 10,000 个组合。</p></div></div>',
      '<div class="help-card"><span class="help-num">04</span><div><h3>预览、导出与运行</h3><p>点击任意组合即可在三维查看器中预览。<strong>下载工作流 .zip</strong> 会包含 YAML、分子、取代基与 README；配置本机 <code>lmers</code> 后可直接运行并下载结果。</p></div></div>',
      '</div>',
      '<h3 class="help-section-title">小贴士</h3>',
      '<ul class="help-tip-list">',
      '<li>中心原子与离去原子必须直接相连；同一取代位点中两者不能相同。</li>',
      '<li>工作流中的原子索引是 0 起始的，与 LME 约定一致。</li>',
      '<li>点击顶部的「工作流 YAML」可查看将要导出的完整配置，并复制文本。</li>',
      '<li>「自定义」分类里的取代基只随当前页面和导出 ZIP 保存，不会写入内置库。</li>',
      '<li>快捷键：<kbd>/</kbd> 聚焦取代基搜索；<code>Esc</code> 关闭弹窗、抽屉或取消位点编辑。</li>',
      '</ul>',
      '<div class="callout" style="margin-top: 14px;"><svg class="icon"><use href="#i-info"></use></svg><div><strong>示例已经配置好一个位点：</strong>对乙酰氨基酚的 C6→H16，并添加了氟基、甲氧基、羟基三种取代基。打开页面即可点击组合查看三维结构、导出工作流或运行。</div></div>',
      '<div class="modal-actions"><button type="button" class="btn btn-primary btn-sm" data-action="modal-close">开始设计</button></div>',
    ].join('');
    if (state.modalOpen) closeModal();
    openModal({ title: '使用指南', kicker: 'LME Studio / Help', kind: 'help', body });
  }

  /* ───────────────────────── Runner configuration ───────────────────────── */

  function runnerResultHtml(info) {
    if (!info) {
      return '<div class="runner-result is-warn"><svg class="icon"><use href="#i-info"></use></svg><div>尚未检测 LME 可执行文件。</div></div>';
    }
    return [
      `<div class="runner-result${info.available ? '' : ' is-warn'}">`,
      `<svg class="icon"><use href="#${info.available ? 'i-check' : 'i-info'}"></use></svg>`,
      `<div><div>${escapeHtml(info.message || (info.available ? '已配置 LME 可执行文件' : '未配置 LME'))}</div>`,
      info.path ? `<code>${escapeHtml(info.path)}</code>` : '',
      '</div></div>',
    ].join('');
  }

  async function loadHealth(preferSaved = true) {
    try {
      const data = await apiJson('/api/health');
      state.health = data;
      state.version = data.version || '';
      const footer = $('footer-version');
      if (footer && state.version) footer.textContent = `v${state.version}`;
      const saved = storageGet(LS_RUNNER);
      if (preferSaved && saved) {
        state.runner = {
          available: true,
          path: saved,
          source: 'manual',
          message: '使用浏览器中保存的 LME 可执行文件路径',
        };
      } else {
        state.runner = data.runner || {
          available: false,
          path: null,
          source: 'none',
          message: '未找到 lmers，可手动指定可执行文件路径。',
        };
      }
      updateRunnerPill();
    } catch (err) {
      state.runner = {
        available: false,
        path: null,
        source: 'error',
        message: err && err.message ? err.message : '无法连接本地服务',
      };
      updateRunnerPill();
    }
    return state.runner;
  }

  function openRunnerModal() {
    if (state.modalOpen) closeModal();
    const current = state.runner || { available: false, path: '', message: '尚未检测 lmers。' };
    const pathValue = current.path || storageGet(LS_RUNNER) || '';
    const body = [
      '<p class="modal-lead">LME Studio 调用本机的 LME <code>lmers</code> 执行工作流。选择可执行文件后，运行与结果预览都会在本地完成。</p>',
      '<div class="form-field">',
      '<label for="runner-path-input">lmers 可执行文件路径</label>',
      '<div class="field-row">',
      `<input class="text-input" id="runner-path-input" type="text" spellcheck="false" autocomplete="off" value="${escapeHtml(pathValue)}" placeholder="例如 C:\\LME\\lmers.exe" aria-describedby="runner-path-hint">`,
      '<button type="button" class="btn btn-outline btn-sm" id="runner-auto-btn" data-action="runner-auto"><svg class="icon"><use href="#i-reset"></use></svg>自动检测</button>',
      '</div>',
      '<p class="field-hint" id="runner-path-hint">Windows 通常是 lmers.exe，macOS / Linux 通常是 lmers。也可以通过 PATH 或 LMERS_BIN 环境变量配置；手动路径只保存在当前浏览器。</p>',
      '</div>',
      `<div id="runner-result">${runnerResultHtml(current)}</div>`,
      '<div class="modal-actions">',
      '<span class="modal-note">保存前会先验证该路径是否指向可执行的 lmers。</span>',
      '<button type="button" class="btn btn-outline btn-sm" data-action="runner-check">检测路径</button>',
      '<button type="button" class="btn btn-primary btn-sm" data-action="runner-save">保存并使用</button>',
      '</div>',
    ].join('');
    openModal({
      title: '配置 LME 运行器',
      kicker: 'Local runner',
      kind: 'runner',
      narrow: true,
      body,
      onMount: () => {
        const input = $('runner-path-input');
        if (input) {
          input.focus();
          input.select();
        }
      },
    });
  }

  function setRunnerModalBusy(busy) {
    document.querySelectorAll('#modal-body [data-action="runner-check"], #modal-body [data-action="runner-save"], #modal-body [data-action="runner-auto"]')
      .forEach((button) => { button.disabled = busy; });
  }

  async function handleRunnerCheck(save) {
    const input = $('runner-path-input');
    const path = input ? input.value.trim() : '';
    if (!path) {
      showToast('请先填写 lmers 可执行文件路径。', 'warning');
      if (input) input.focus();
      return;
    }
    const resultEl = $('runner-result');
    if (resultEl) {
      resultEl.innerHTML = '<div class="runner-result"><svg class="icon"><use href="#i-clock"></use></svg><div>正在检查路径…</div></div>';
    }
    setRunnerModalBusy(true);
    try {
      const data = await apiJson('/api/runner/check', { method: 'POST', body: { path } });
      const info = data.runner;
      const target = $('runner-result');
      if (target) target.innerHTML = runnerResultHtml(info);
      if (save && info && info.available) {
        const savedPath = info.path || path;
        state.runner = { ...info, source: 'manual', message: '已保存手动配置的 LME 可执行文件' };
        storageSet(LS_RUNNER, savedPath);
        updateRunnerPill();
        closeModal();
        showToast(`已保存 LME 路径：${savedPath}`, 'success', 4200);
      } else if (save) {
        showToast((info && info.message) || '该路径不可用，未保存。', 'warning', 4600);
      } else if (info && info.available) {
        showToast('检测通过。点击「保存并使用」应用该路径。', 'success');
      } else {
        showToast((info && info.message) || '未找到可用的 lmers。', 'warning', 4600);
      }
    } catch (err) {
      const target = $('runner-result');
      const message = err && err.message ? err.message : '未知错误';
      if (target) {
        target.innerHTML = `<div class="runner-result is-warn"><svg class="icon"><use href="#i-info"></use></svg><div>检测失败：${escapeHtml(message)}</div></div>`;
      }
      showToast(`${save ? '保存' : '检测'}失败：${message}`, 'error', 4600);
    } finally {
      setRunnerModalBusy(false);
    }
  }

  async function handleRunnerAuto() {
    setRunnerModalBusy(true);
    try {
      const info = await loadHealth(false);
      const input = $('runner-path-input');
      if (input && info && info.path) input.value = info.path;
      const target = $('runner-result');
      if (target) target.innerHTML = runnerResultHtml(info);
      showToast(info && info.available ? '自动检测通过，可保存该路径。' : ((info && info.message) || '未自动找到 LME，请手动填写路径。'), info && info.available ? 'success' : 'warning', 4200);
    } finally {
      setRunnerModalBusy(false);
    }
  }

  /* ───────────────────────── Export / run jobs ───────────────────────── */

  async function exportWorkflow() {
    if (state.exporting) return;
    if (!isDesignReady()) {
      showToast('请先完成当前设计并等待组合预览成功，再导出工作流。', 'warning');
      return;
    }
    state.exporting = true;
    updateSummary();
    try {
      const { blob, filename } = await apiBlob('/api/export', { method: 'POST', body: buildProjectPayload() });
      triggerDownload(blob, filename);
      showToast(`工作流 ZIP 已生成：${filename}`, 'success', 4400);
    } catch (err) {
      showToast(`导出失败：${err && err.message ? err.message : '未知错误'}`, 'error', 4800);
    } finally {
      state.exporting = false;
      updateSummary();
    }
  }

  async function startRun() {
    if (state.startingRun) return;
    if (!isDesignReady()) {
      showToast('请先完成位点与取代基配置，并等待当前组合预览成功。', 'warning');
      return;
    }
    if (!state.runner || !state.runner.available) {
      showToast('还没有配置 LME。请选择 lmers 可执行文件后重试。', 'warning', 4200);
      openRunnerModal();
      return;
    }
    state.startingRun = true;
    updateSummary();
    try {
      const data = await apiJson('/api/jobs', {
        method: 'POST',
        body: { project: buildProjectPayload(), runnerPath: state.runner.path || null },
      });
      state.startingRun = false;
      state.jobs.set(data.job.id, data.job);
      state.visibleJobId = data.job.id;
      storageSet(LS_LAST_JOB, data.job.id);
      updateSummary();
      updateRunBadge();
      openRunDrawer();
      startPolling();
      showToast(`已启动 LME 任务 ${data.job.id}`, 'success');
    } catch (err) {
      state.startingRun = false;
      updateSummary();
      const message = err && err.message ? err.message : '未知错误';
      showToast(`启动失败：${message}`, 'error', 5200);
      if (err && err.status === 400 && /lmers|可执行|找不到/.test(message)) {
        storageRemove(LS_RUNNER);
        state.runner = null;
        await loadHealth(false);
        openRunnerModal();
      }
    }
  }

  function updateRunBadge() {
    const badge = $('run-nav-badge');
    if (!badge) return;
    const active = Array.from(state.jobs.values()).filter(isActiveJob).length;
    badge.hidden = active === 0;
    badge.textContent = active ? String(active) : '';
  }

  function runCardHtml(job) {
    const status = job.status || 'queued';
    const active = isActiveJob(job);
    const outputs = Array.isArray(job.outputs) ? job.outputs : [];
    const total = Number(job.combinationCount) || 0;
    const succeeded = status === 'succeeded';
    const percent = succeeded || status === 'failed' || status === 'cancelled' ? 100 : 0;
    let statusLine = '已进入队列，等待 LME 启动…';
    if (status === 'running') statusLine = 'LME 正在运行，正在生成结构…';
    else if (status === 'succeeded') statusLine = `LME 已正常退出${job.returncode != null ? `（退出码 ${job.returncode}）` : ''}`;
    else if (status === 'failed') statusLine = `LME 运行失败${job.returncode != null ? `（退出码 ${job.returncode}）` : ''}`;
    else if (status === 'cancelled') statusLine = '任务已取消';

    const actionButtons = [];
    if (active) {
      const confirming = state.cancelPending === job.id;
      actionButtons.push(`<button type="button" class="btn btn-outline btn-sm" data-action="job-cancel" data-job-id="${escapeHtml(job.id)}"><svg class="icon"><use href="#i-close"></use></svg>${confirming ? '再次点击确认取消' : '取消运行'}</button>`);
    } else {
      const downloading = state.downloadingJob === job.id;
      actionButtons.push(`<button type="button" class="btn btn-outline btn-sm" data-action="job-download" data-job-id="${escapeHtml(job.id)}"${downloading ? ' disabled' : ''}><svg class="icon${downloading ? ' is-spinning' : ''}"><use href="#i-download"></use></svg>${downloading ? '正在打包…' : '下载结果 ZIP'}</button>`);
    }

    const outputRows = outputs.map((output, index) => [
      `<button type="button" class="output-file" data-action="output-preview" data-job-id="${escapeHtml(job.id)}" data-output-index="${index}">`,
      '<svg class="icon"><use href="#i-file"></use></svg>',
      `<span>${escapeHtml(output.name || 'structure')}/structure.xyz</span>`,
      `<small>${formatBytes(output.size)}</small>`,
      '</button>',
    ].join('')).join('');
    const outputsHtml = outputs.length
      ? `<div class="run-section-label">结果结构 <small>${outputs.length} 个 structure.xyz</small></div><div class="run-outputs">${outputRows}</div>`
      : '';
    const logText = String(job.log || '').replace(/\s+$/, '') || (active ? '等待 LME 输出…' : '没有日志输出。');
    const errorHtml = job.error ? `<div class="run-error">${escapeHtml(job.error)}</div>` : '';
    const finishedMeta = job.finishedAt ? `<span>完成 ${escapeHtml(formatTime(job.finishedAt))}</span>` : '';
    const returnMeta = job.returncode != null ? `<span>退出码 ${escapeHtml(String(job.returncode))}</span>` : '';
    return [
      `<article class="run-card" data-job-id="${escapeHtml(job.id)}">`,
      '<div class="run-card-head">',
      `<h3><svg class="icon"><use href="#i-run"></use></svg>${escapeHtml(job.projectName || 'LME 任务')}</h3>`,
      `<span class="status-badge is-${escapeHtml(jobStatusClass(status))}">${escapeHtml(jobStatusLabel(status))}</span>`,
      '</div>',
      `<p class="run-status-line"><strong>${escapeHtml(statusLine)}</strong><span>任务 ${escapeHtml(job.id)}</span></p>`,
      `<div class="run-progress${active ? ' is-indeterminate' : ''}"><i style="width: ${percent}%"></i></div>`,
      '<div class="run-stats">',
      `<div class="run-stat"><span>组合数</span><b>${total.toLocaleString('en-US')}</b></div>`,
      `<div class="run-stat"><span>已生成</span><b>${outputs.length} / ${total || '—'}</b></div>`,
      `<div class="run-stat"><span>耗时</span><b>${formatDuration(job)}</b></div>`,
      '</div>',
      errorHtml,
      actionButtons.length ? `<div class="run-actions">${actionButtons.join('')}</div>` : '',
      `<div class="run-meta"><span>创建 ${escapeHtml(formatTime(job.createdAt))}</span>${finishedMeta}${returnMeta}</div>`,
      `<div class="run-section-label">运行日志 <small>${active ? '实时输出' : '最新日志'}</small></div>`,
      `<pre class="job-log">${escapeHtml(logText)}</pre>`,
      outputsHtml,
      '</article>',
    ].join('');
  }

  function renderRunDrawer() {
    const body = $('run-drawer-body');
    if (!body) return;
    const previousLogs = new Map();
    body.querySelectorAll('.run-card').forEach((card) => {
      const log = card.querySelector('.job-log');
      if (log) {
        previousLogs.set(card.dataset.jobId, {
          top: log.scrollTop,
          stick: log.scrollHeight - log.scrollTop - log.clientHeight < 28,
        });
      }
    });
    const bodyScroll = body.scrollTop;
    const jobs = Array.from(state.jobs.values()).sort((a, b) => {
      const byTime = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      return byTime || String(b.id).localeCompare(String(a.id));
    });
    if (!jobs.length) {
      body.innerHTML = [
        '<div class="drawer-empty">',
        '<span class="drawer-empty-ico"><svg class="icon"><use href="#i-run"></use></svg></span>',
        '<strong>还没有运行任务</strong>',
        '<span>完成左侧的分子设计后，点击底部「运行并查看结果」。配置好本机 LME 后，这里会实时显示进度、日志和结果结构。</span>',
        '</div>',
        '<p class="drawer-foot-note">任务与结果只保存在本次本地服务进程中；重启服务后历史会清空。</p>',
      ].join('');
      return;
    }
    body.innerHTML = [
      jobs.map(runCardHtml).join(''),
      '<p class="drawer-foot-note">任务与结果只保存在本次本地服务进程中；重启服务后历史会清空。</p>',
    ].join('');
    body.scrollTop = bodyScroll;
    body.querySelectorAll('.run-card').forEach((card) => {
      const previous = previousLogs.get(card.dataset.jobId);
      const log = card.querySelector('.job-log');
      if (previous && log) log.scrollTop = previous.stick ? log.scrollHeight : previous.top;
    });
  }

  function openRunDrawer() {
    state.drawerOpen = true;
    const drawer = $('run-drawer');
    drawer.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
    $('drawer-backdrop').hidden = false;
    renderRunDrawer();
    updateRunBadge();
    setActiveNav('run');
    try { $('drawer-close').focus({ preventScroll: true }); } catch (err) { /* focus is best effort */ }
  }

  function closeRunDrawer(restoreFocus = true) {
    if (!state.drawerOpen) return;
    state.drawerOpen = false;
    const drawer = $('run-drawer');
    drawer.classList.remove('is-open');
    drawer.setAttribute('aria-hidden', 'true');
    $('drawer-backdrop').hidden = true;
    if (!state.modalOpen) setActiveNav('workbench');
    if (restoreFocus) {
      try { $('nav-run').focus({ preventScroll: true }); } catch (err) { /* focus is best effort */ }
    }
  }

  async function requestCancelJob(jobId) {
    const job = state.jobs.get(jobId);
    if (!job) return;
    if (!isActiveJob(job)) {
      showToast('任务已经结束，无需取消。', 'info');
      return;
    }
    if (state.cancelPending !== jobId) {
      state.cancelPending = jobId;
      renderRunDrawer();
      window.setTimeout(() => {
        if (state.cancelPending === jobId) {
          state.cancelPending = null;
          renderRunDrawer();
        }
      }, 4500);
      return;
    }
    state.cancelPending = null;
    try {
      const data = await apiJson(`/api/jobs/${jobId}/cancel`, { method: 'POST', body: {} });
      state.jobs.set(jobId, data.job);
      renderRunDrawer();
      updateRunBadge();
      showToast(`正在取消任务 ${jobId}…`, 'info');
      startPolling();
    } catch (err) {
      showToast(`取消失败：${err && err.message ? err.message : '未知错误'}`, 'error', 4400);
      renderRunDrawer();
    }
  }

  async function downloadJob(jobId) {
    if (state.downloadingJob) return;
    state.downloadingJob = jobId;
    renderRunDrawer();
    try {
      const { blob, filename } = await apiBlob(`/api/jobs/${jobId}/download`);
      triggerDownload(blob, filename);
      showToast(`已下载结果 ZIP：${filename}`, 'success', 4200);
    } catch (err) {
      showToast(`下载失败：${err && err.message ? err.message : '未知错误'}`, 'error', 4600);
    } finally {
      state.downloadingJob = null;
      renderRunDrawer();
    }
  }

  function startPolling() {
    if (state.pollTimer) return;
    state.pollTimer = window.setInterval(pollJobs, 700);
    pollJobs();
  }

  function stopPolling() {
    if (state.pollTimer) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  async function pollJobs() {
    if (state.pollBusy) return;
    const ids = Array.from(state.jobs.values()).filter(isActiveJob).map((job) => job.id);
    if (!ids.length) {
      stopPolling();
      return;
    }
    state.pollBusy = true;
    const transitions = [];
    let sawMissing = false;
    try {
      for (const id of ids) {
        const previous = state.jobs.get(id);
        try {
          const data = await apiJson(`/api/jobs/${id}`);
          state.jobs.set(id, data.job);
          if (previous && isActiveJob(previous) && !isActiveJob(data.job)) transitions.push(data.job);
        } catch (err) {
          if (err && err.status === 404) {
            state.jobs.delete(id);
            sawMissing = true;
          }
        }
      }
    } finally {
      state.pollBusy = false;
    }
    updateRunBadge();
    renderRunDrawer();
    for (const job of transitions) {
      if (job.status === 'succeeded') showToast(`任务 ${job.id} 已完成，可下载结果 ZIP。`, 'success', 4600);
      else if (job.status === 'failed') showToast(`任务 ${job.id} 运行失败，请查看运行中心日志。`, 'error', 4600);
      else if (job.status === 'cancelled') showToast(`任务 ${job.id} 已取消。`, 'info', 3200);
    }
    if (sawMissing) showToast('本地服务不再保留部分旧任务（服务可能已重启）。', 'warning', 4200);
    if (!Array.from(state.jobs.values()).some(isActiveJob)) stopPolling();
  }

  async function restoreLastJob() {
    const id = storageGet(LS_LAST_JOB);
    if (!id || !/^[a-f0-9]{12}$/.test(id)) return;
    try {
      const data = await apiJson(`/api/jobs/${id}`);
      state.jobs.set(data.job.id, data.job);
      state.visibleJobId = data.job.id;
      updateRunBadge();
      renderRunDrawer();
      if (isActiveJob(data.job)) startPolling();
    } catch (err) {
      if (err && err.status === 404) storageRemove(LS_LAST_JOB);
    }
  }

  /* ───────────────────────── Output preview ───────────────────────── */

  function disposeOutputViewer() {
    if (state.outputResizeObserver) {
      try { state.outputResizeObserver.disconnect(); } catch (err) { /* ignore */ }
      state.outputResizeObserver = null;
    }
    if (state.outputViewer) {
      try { state.outputViewer.clear(); } catch (err) { /* ignore */ }
      state.outputViewer = null;
    }
  }

  function cleanupOutputPreview() {
    disposeOutputViewer();
    state.outputPreview = null;
  }

  function mountOutputViewer(molecule) {
    disposeOutputViewer();
    const canvas = $('output-preview-canvas');
    if (!canvas) return;
    if (typeof $3Dmol === 'undefined') {
      canvas.innerHTML = '<div class="output-preview-note" style="margin: 16px;">3Dmol 未加载，无法显示预览；请下载 XYZ 后查看。</div>';
      return;
    }
    try {
      const viewer = $3Dmol.createViewer(canvas, { backgroundColor: '#0b1c30', backgroundAlpha: 0, antialias: true });
      state.outputViewer = viewer;
      viewer.clear();
      viewer.addModel(toSdf(molecule), 'sdf');
      viewer.setStyle({}, {
        stick: { radius: 0.15, colorscheme: 'Jmol' },
        sphere: { scale: 0.24, colorscheme: 'Jmol' },
      });
      try {
        viewer.addStyle({ elem: 'H' }, { stick: { radius: 0.11 }, sphere: { scale: 0.16 } });
      } catch (err) { /* uniform style is acceptable */ }
      viewer.zoomTo({}, 180);
      viewer.render();
      window.requestAnimationFrame(() => {
        try { viewer.resize(); viewer.render(); } catch (err) { /* ignore */ }
      });
      if (typeof ResizeObserver !== 'undefined') {
        state.outputResizeObserver = new ResizeObserver(() => {
          try { viewer.resize(); viewer.render(); } catch (err) { /* ignore */ }
        });
        state.outputResizeObserver.observe(canvas);
      }
    } catch (err) {
      console.error(err);
      canvas.innerHTML = '<div class="output-preview-note" style="margin: 16px;">无法渲染该结果结构，请下载 XYZ 后查看。</div>';
    }
  }

  async function openOutputPreview(jobId, index) {
    const job = state.jobs.get(jobId);
    const output = job && Array.isArray(job.outputs) ? job.outputs[index] : null;
    if (!output) {
      showToast('找不到该结果文件。', 'warning');
      return;
    }
    try {
      const data = await apiJson(`/api/jobs/${jobId}/output?path=${encodeURIComponent(output.path)}`);
      if (!data.molecule) throw new Error('结果文件没有返回可预览的分子');
      if (state.modalOpen) closeModal();
      state.outputPreview = { jobId, index, output, content: data.content, molecule: data.molecule };
      const body = [
        `<div class="modal-kv"><span>任务 <b>${escapeHtml(jobId)}</b></span><span>来源 <b>${escapeHtml(job.projectName || 'LME 任务')}</b></span><span>原子 <b>${data.molecule.atoms.length}</b></span><span>文件 <b>${escapeHtml(output.path)}</b></span></div>`,
        '<div class="output-preview-grid">',
        '<div class="output-preview-stage"><div class="output-preview-canvas" id="output-preview-canvas"></div></div>',
        '<div class="output-preview-side">',
        '<div class="output-preview-note">这是 LME 实际写出的 <code>structure.xyz</code>。在左侧拖拽旋转、滚轮缩放；右侧为原始坐标文本。</div>',
        `<pre class="code-preview is-light" id="output-preview-code" tabindex="0">${escapeHtml(data.content)}</pre>`,
        '</div>',
        '</div>',
        '<div class="modal-actions">',
        `<span class="modal-note">${escapeHtml(output.path)}</span>`,
        '<button type="button" class="btn btn-outline btn-sm" data-action="output-download-xyz"><svg class="icon"><use href="#i-download"></use></svg>下载 XYZ</button>',
        '</div>',
      ].join('');
      openModal({
        title: '结果结构预览',
        kicker: 'Output / structure.xyz',
        kind: 'output',
        wide: true,
        body,
        onMount: () => mountOutputViewer(data.molecule),
        onClose: cleanupOutputPreview,
      });
    } catch (err) {
      showToast(`无法读取结果结构：${err && err.message ? err.message : '未知错误'}`, 'error', 4600);
    }
  }

  function downloadOutputXyz() {
    const preview = state.outputPreview;
    if (!preview) {
      showToast('没有可下载的结果结构。', 'warning');
      return;
    }
    const safeName = String((preview.output && preview.output.name) || 'structure').replace(/[\\/:*?"<>|]+/g, '_');
    const filename = `${safeName}-structure.xyz`;
    triggerDownload(new Blob([preview.content], { type: 'text/plain;charset=utf-8' }), filename);
    showToast(`已下载 ${filename}`, 'success');
  }

  /* ───────────────────────── Combo click / delegated actions ───────────────────────── */

  function handleComboClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const card = target.closest('[data-combo-key]');
    if (!card) return;
    const key = card.dataset.comboKey;
    if (!key) return;
    if (state.composer) {
      showToast('请先保存或取消位点编辑，再切换组合。', 'warning');
      return;
    }
    if (state.loadingPreview && key === state.activeComboKey) return;
    if (key === state.activeComboKey && state.comboErrors.has(key)) {
      previewCombo(key, { force: true });
      return;
    }
    previewCombo(key);
  }

  function handleActionClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const trigger = target.closest('[data-action]');
    if (!trigger) return;
    const action = trigger.dataset.action;
    switch (action) {
      case 'library-reset':
        resetLibraryFilter();
        break;
      case 'combo-load-more':
        state.comboRenderLimit = Math.min(state.combos.length, state.comboRenderLimit + 60);
        renderCombos();
        break;
      case 'workflow-retry':
        loadWorkflowIntoModal();
        break;
      case 'workflow-copy':
        copyWorkflowYaml();
        break;
      case 'workflow-download':
        downloadWorkflowYaml();
        break;
      case 'runner-check':
        handleRunnerCheck(false);
        break;
      case 'runner-save':
        handleRunnerCheck(true);
        break;
      case 'runner-auto':
        handleRunnerAuto();
        break;
      case 'job-cancel':
        requestCancelJob(trigger.dataset.jobId || '');
        break;
      case 'job-download':
        downloadJob(trigger.dataset.jobId || '');
        break;
      case 'output-preview':
        openOutputPreview(trigger.dataset.jobId || '', Number(trigger.dataset.outputIndex));
        break;
      case 'output-download-xyz':
        downloadOutputXyz();
        break;
      case 'modal-close':
        closeModal();
        break;
      default:
        break;
    }
  }

  /* ───────────────────────── Keyboard / drag & drop / events ───────────────────────── */

  function trapModalFocus(event) {
    const card = $('modal-card');
    if (!card) return;
    const focusable = Array.from(card.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!focusable.length) {
      event.preventDefault();
      card.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey) {
      if (document.activeElement === first || !card.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !card.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  }

  function handleKeydown(event) {
    if (event.key === 'Escape') {
      if (state.modalOpen) {
        event.preventDefault();
        closeModal();
        return;
      }
      if (state.drawerOpen) {
        event.preventDefault();
        closeRunDrawer();
        return;
      }
      if (state.composer) {
        event.preventDefault();
        cancelComposer();
        return;
      }
      return;
    }
    if (event.key === 'Tab' && state.modalOpen) {
      trapModalFocus(event);
      return;
    }
    const target = event.target;
    const typing = target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable);
    if (typing) return;
    if (event.key === '/' && !state.modalOpen && !state.drawerOpen) {
      const search = $('library-search');
      if (search) {
        event.preventDefault();
        search.focus();
        search.select();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 's' && !state.modalOpen && !state.drawerOpen) {
      if (isDesignReady() && !state.exporting) {
        event.preventDefault();
        exportWorkflow();
      }
    }
  }

  function bindEvents() {
    $('sample-btn').addEventListener('click', () => loadExample(true));
    $('upload-molecule-btn').addEventListener('click', () => $('molecule-file').click());
    $('molecule-file').addEventListener('change', handleMoleculeFileInput);
    $('add-site-btn').addEventListener('click', () => startSiteComposer(null));
    $('sites-body').addEventListener('click', handleSitesClick);
    $('sites-body').addEventListener('keydown', handleSitesKeydown);
    $('sites-body').addEventListener('change', handleSitesChange);
    $('library-grid').addEventListener('click', handleLibraryClick);
    $('category-tabs').addEventListener('click', handleCategoryClick);
    $('library-search').addEventListener('input', handleSearchInput);
    $('import-sub-btn').addEventListener('click', () => $('substituent-file').click());
    $('substituent-file').addEventListener('change', handleSubstituentFileInput);
    $('combo-body').addEventListener('click', handleComboClick);
    $('project-name').addEventListener('input', () => { state.projectNameTouched = true; });

    $('label-toggle-btn').addEventListener('click', () => {
      state.labelsVisible = !state.labelsVisible;
      updateLabelButton();
      if (state.viewer && state.viewerShownMolecule) {
        try {
          drawLabels(state.viewer, state.viewerShownMolecule);
          state.viewer.render();
        } catch (err) { /* ignore */ }
      }
    });
    $('reset-view-btn').addEventListener('click', () => {
      if (state.viewer && state.viewerShownMolecule) {
        try {
          state.viewer.zoomTo({}, 180);
          state.viewer.render();
        } catch (err) { /* ignore */ }
      }
    });

    $('nav-workbench').addEventListener('click', () => {
      if (state.drawerOpen) closeRunDrawer(false);
      setActiveNav('workbench');
      state.projectNameTouched = state.projectNameTouched;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    $('nav-workflow').addEventListener('click', () => {
      if (state.drawerOpen) closeRunDrawer(false);
      openWorkflowModal();
    });
    $('nav-run').addEventListener('click', () => {
      if (state.drawerOpen) renderRunDrawer();
      openRunDrawer();
    });
    $('runner-pill').addEventListener('click', openRunnerModal);
    $('help-btn').addEventListener('click', openHelpModal);
    $('footer-help-btn').addEventListener('click', openHelpModal);
    $('run-btn').addEventListener('click', startRun);
    $('export-btn').addEventListener('click', exportWorkflow);
    $('modal-close').addEventListener('click', closeModal);
    $('modal-backdrop').addEventListener('click', closeModal);
    $('drawer-close').addEventListener('click', () => closeRunDrawer());
    $('drawer-backdrop').addEventListener('click', () => closeRunDrawer());
    document.addEventListener('click', handleActionClick);
    document.addEventListener('keydown', handleKeydown);

    const panel = $('viewer-panel');
    const hasFiles = (event) => !!(event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files'));
    let dragDepth = 0;
    panel.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth += 1;
      panel.classList.add('is-dragging');
    });
    panel.addEventListener('dragover', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    panel.addEventListener('dragleave', (event) => {
      if (!hasFiles(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) panel.classList.remove('is-dragging');
    });
    panel.addEventListener('drop', async (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth = 0;
      panel.classList.remove('is-dragging');
      const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (!file) return;
      try {
        const content = await readTextFile(file);
        await loadMoleculeText(content, file.name);
      } catch (err) {
        showToast(err && err.message ? err.message : '读取文件失败', 'error');
      }
    });
    window.addEventListener('dragover', (event) => {
      if (hasFiles(event)) event.preventDefault();
    });
    window.addEventListener('drop', (event) => {
      if (hasFiles(event)) event.preventDefault();
    });
  }

  /* ───────────────────────── Init ───────────────────────── */

  async function init() {
    bindEvents();
    renderSites();
    renderCombos();
    updateRunnerPill();
    updateLabelButton();
    updateSummary();
    loadHealth();
    await loadLibrary();
    await loadExample();
    await restoreLastJob();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
