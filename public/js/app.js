'use strict';

/* ═══════════════════════════════════════════════════════════
   Visual Product Matcher — Frontend
   ═══════════════════════════════════════════════════════════ */

class ProductMatcher {
  constructor() {
    // State
    this._imageSource = null; // { type: 'file'|'url', data: File|string }
    this._allResults  = [];
    this._statusTimer = null;

    // DOM refs
    this.$ = id => document.getElementById(id);
    this._cache();
    this._bind();
    this._pollStatus();
  }

  // ── DOM element cache ────────────────────────────────────
  _cache() {
    const g = this.$;
    this.el = {
      // tabs
      tabBtns:    document.querySelectorAll('.tab'),
      panelFile:  g('panel-file'),
      panelUrl:   g('panel-url'),
      // upload
      dropZone:   g('dropZone'),
      fileInput:  g('fileInput'),
      browseBtn:  g('browseBtn'),
      // url
      urlInput:   g('urlInput'),
      loadUrlBtn: g('loadUrlBtn'),
      // preview
      previewArea:g('previewArea'),
      previewImg: g('previewImg'),
      clearBtn:   g('clearBtn'),
      searchBtn:  g('searchBtn'),
      // results
      resultsSection: g('resultsSection'),
      productsGrid:   g('productsGrid'),
      resultsCount:   g('resultsCount'),
      emptyState:     g('emptyState'),
      resetFilters:   g('resetFiltersBtn'),
      modeBar:        g('modeBar'),
      // filters
      simFilter:  g('simFilter'),
      simValue:   g('simValue'),
      catFilter:  g('catFilter'),
      sortFilter: g('sortFilter'),
      // loading
      loadingOverlay: g('loadingOverlay'),
      loadingMsg:     g('loadingMsg'),
      // header
      pillDot:  g('pillDot'),
      pillMode: g('pillMode'),
      pillText: g('pillText'),
      // toast
      toastContainer: g('toastContainer'),
      // template
      cardTemplate: g('cardTemplate'),
    };
  }

  // ── Event bindings ───────────────────────────────────────
  _bind() {
    const { el } = this;

    // Tabs
    el.tabBtns.forEach(btn => btn.addEventListener('click', () => this._switchTab(btn.dataset.tab)));

    // File upload
    el.browseBtn.addEventListener('click', () => el.fileInput.click());
    el.dropZone.addEventListener('click', e => { if (e.target !== el.browseBtn) el.fileInput.click(); });
    el.dropZone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.fileInput.click(); } });
    el.fileInput.addEventListener('change', () => { if (el.fileInput.files[0]) this._handleFile(el.fileInput.files[0]); });

    // Drag & drop
    el.dropZone.addEventListener('dragover', e => { e.preventDefault(); el.dropZone.classList.add('drag-over'); });
    el.dropZone.addEventListener('dragleave', () => el.dropZone.classList.remove('drag-over'));
    el.dropZone.addEventListener('drop', e => {
      e.preventDefault();
      el.dropZone.classList.remove('drag-over');
      const file = e.dataTransfer.files[0];
      if (file) this._handleFile(file);
    });

    // URL
    el.loadUrlBtn.addEventListener('click', () => this._handleUrl());
    el.urlInput.addEventListener('keydown', e => { if (e.key === 'Enter') this._handleUrl(); });

    // Preview / search
    el.clearBtn.addEventListener('click', () => this._clearImage());
    el.searchBtn.addEventListener('click', () => this._runSearch());

    // Filters
    el.simFilter.addEventListener('input', () => {
      el.simValue.textContent = `${el.simFilter.value}%`;
      this._applyFilters();
    });
    el.catFilter.addEventListener('change', () => this._applyFilters());
    el.sortFilter.addEventListener('change', () => this._applyFilters());
    el.resetFilters.addEventListener('click', () => this._resetFilters());
  }

  // ── Tab switching ────────────────────────────────────────
  _switchTab(tab) {
    const { el } = this;
    el.tabBtns.forEach(b => {
      const active = b.dataset.tab === tab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active);
    });
    el.panelFile.classList.toggle('hidden', tab !== 'file');
    el.panelUrl.classList.toggle('hidden', tab !== 'url');
  }

  // ── Handle file selection ────────────────────────────────
  _handleFile(file) {
    if (!file.type.startsWith('image/')) {
      this._toast('Please select an image file (JPG, PNG, WebP).', 'error'); return;
    }
    if (file.size > 10 * 1024 * 1024) {
      this._toast('Image must be smaller than 10 MB.', 'error'); return;
    }
    this._imageSource = { type: 'file', data: file };
    const url = URL.createObjectURL(file);
    this._showPreview(url);
  }

  // ── Handle URL input ─────────────────────────────────────
  _handleUrl() {
    const raw = this.el.urlInput.value.trim();
    if (!raw) { this._toast('Please enter an image URL.', 'error'); return; }

    let url;
    try { url = new URL(raw); } catch {
      this._toast('Invalid URL — please include http:// or https://', 'error'); return;
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
      this._toast('Only http:// and https:// URLs are supported.', 'error'); return;
    }

    // Use our proxy to avoid mixed-content & CORS in preview
    this._imageSource = { type: 'url', data: raw };
    const proxied = `/api/proxy?url=${encodeURIComponent(raw)}`;
    this._showPreview(proxied);
  }

  // ── Show image preview ───────────────────────────────────
  _showPreview(previewSrc) {
    const { el } = this;
    el.previewImg.src = previewSrc;
    el.previewImg.onerror = () => {
      this._toast('Could not load image. Check the URL or try a different file.', 'error');
      this._clearImage();
    };
    el.previewImg.onload = () => {
      el.panelFile.classList.add('hidden');
      el.panelUrl.classList.add('hidden');
      el.previewArea.classList.remove('hidden');
    };
  }

  // ── Clear selection ──────────────────────────────────────
  _clearImage() {
    const { el } = this;
    this._imageSource = null;
    el.previewImg.src = '';
    el.previewImg.onerror = null;
    el.previewImg.onload = null;
    el.fileInput.value = '';
    el.previewArea.classList.add('hidden');
    // Restore last active tab panel
    const activeTab = document.querySelector('.tab.active')?.dataset.tab || 'file';
    el.panelFile.classList.toggle('hidden', activeTab !== 'file');
    el.panelUrl.classList.toggle('hidden', activeTab !== 'url');
    // Hide results
    el.resultsSection.classList.add('hidden');
    this._allResults = [];
  }

  // ── Run search ───────────────────────────────────────────
  async _runSearch() {
    if (!this._imageSource) { this._toast('Please select an image first.', 'error'); return; }

    this._showLoading('Analyzing image…');

    try {
      let body, headers = {};

      if (this._imageSource.type === 'file') {
        const formData = new FormData();
        formData.append('image', this._imageSource.data);
        body = formData;
        // Don't set Content-Type — browser sets multipart boundary automatically
      } else {
        body = JSON.stringify({ url: this._imageSource.data });
        headers['Content-Type'] = 'application/json';
      }

      this._setLoadingMsg('Comparing with product catalogue…');

      const res = await fetch('/api/search', { method: 'POST', headers, body });
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || `Server error (${res.status})`);
      }

      this._allResults   = data.results || [];
      this._currentMode  = data.mode || 'color';
      this._resetFilters(false);
      this._renderResults();

      const count   = this._allResults.length;
      const indexed = data.indexedCount ?? count;
      const total   = data.totalCount   ?? count;
      if (indexed < total) {
        this._toast(`Searched ${indexed}/${total} products (indexing still in progress).`, 'info');
      }
    } catch (err) {
      this._toast(err.message || 'Search failed. Please try again.', 'error');
    } finally {
      this._hideLoading();
    }
  }

  // ── Render results ───────────────────────────────────────
  _renderResults() {
    const { el } = this;
    const minSim = parseInt(el.simFilter.value, 10);
    const cat    = el.catFilter.value;
    const sort   = el.sortFilter.value;
    const mode   = this._currentMode || 'color';

    let filtered = this._allResults
      .filter(p => p.similarity >= minSim)
      .filter(p => !cat || p.category === cat);

    // Sort
    filtered.sort((a, b) => {
      if (sort === 'price-asc')  return a.price - b.price;
      if (sort === 'price-desc') return b.price - a.price;
      if (sort === 'rating')     return b.rating - a.rating;
      return b.similarity - a.similarity; // default
    });

    el.resultsSection.classList.remove('hidden');
    el.productsGrid.innerHTML = '';

    // Mode info bar
    const isClip = mode === 'clip';
    el.modeBar.className = `mode-bar ${mode}`;
    el.modeBar.classList.remove('hidden');
    el.modeBar.innerHTML = isClip
      ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 2a10 10 0 110 20A10 10 0 0112 2z"/><path d="M8 12l2.5 2.5L16 9"/></svg>
         <span><strong>Semantic CLIP matching</strong> — ranked by visual + conceptual similarity (openai/clip-vit-base-patch32)</span>`
      : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>
         <span><strong>Colour histogram matching</strong> — add <code>HF_API_TOKEN</code> to .env and run <code>node scripts/precompute.js</code> to enable CLIP.</span>`;

    if (filtered.length === 0) {
      el.emptyState.classList.remove('hidden');
      el.resultsCount.textContent = '';
    } else {
      el.emptyState.classList.add('hidden');
      el.resultsCount.textContent = `${filtered.length} result${filtered.length !== 1 ? 's' : ''}`;
      filtered.forEach(p => el.productsGrid.appendChild(this._createCard(p)));
    }

    // Scroll to results
    el.resultsSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ── Create a product card ────────────────────────────────
  _createCard(product) {
    const tpl  = this.el.cardTemplate.content.cloneNode(true);
    const card = tpl.querySelector('.product-card');

    const sim  = product.similarity;
    const simPct = `${sim}%`;
    const { badgeClass, simColor } = this._simStyle(sim);

    card.querySelector('.card-img').src = product.image;
    card.querySelector('.card-img').alt = product.name;
    card.querySelector('.card-img').onerror = function() {
      this.src = `https://placehold.co/400x400/1c1f35/64748b?text=${encodeURIComponent(product.name)}`;
    };

    const badge = card.querySelector('.card-badge');
    badge.textContent = simPct;
    badge.className = `card-badge ${badgeClass}`;

    card.querySelector('.card-category').textContent = this._formatCat(product.category);
    card.querySelector('.card-name').textContent      = product.name;
    card.querySelector('.card-brand').textContent     = product.brand;
    card.querySelector('.card-price').textContent     = `$${product.price.toLocaleString()}`;
    card.querySelector('.card-rating-val').textContent = product.rating.toFixed(1);

    const fill  = card.querySelector('.sim-fill');
    fill.style.width      = simPct;
    fill.style.background = simColor;

    const label = card.querySelector('.sim-label');
    label.textContent  = simPct;
    label.style.color  = simColor;

    return card;
  }

  // ── Similarity → style ───────────────────────────────────
  _simStyle(sim) {
    if (sim >= 75) return { badgeClass: 'badge-high',   simColor: '#4ade80' };
    if (sim >= 45) return { badgeClass: 'badge-medium', simColor: '#fbbf24' };
    return           { badgeClass: 'badge-low',    simColor: '#64748b' };
  }

  // ── Format category label ─────────────────────────────────
  _formatCat(cat) {
    const map = { electronics: 'Electronics', clothing: 'Clothing', shoes: 'Shoes', bags: 'Bags', home: 'Home & Living' };
    return map[cat] || cat;
  }

  // ── Apply/reset filters ──────────────────────────────────
  _applyFilters() { if (this._allResults.length) this._renderResults(); }

  _resetFilters(reRender = true) {
    const { el } = this;
    el.simFilter.value    = 0;
    el.simValue.textContent = '0%';
    el.catFilter.value    = '';
    el.sortFilter.value   = 'similarity';
    if (reRender && this._allResults.length) this._renderResults();
  }

  // ── Loading helpers ──────────────────────────────────────
  _showLoading(msg) {
    this.el.loadingMsg.textContent = msg;
    this.el.loadingOverlay.classList.remove('hidden');
  }
  _setLoadingMsg(msg) { this.el.loadingMsg.textContent = msg; }
  _hideLoading()       { this.el.loadingOverlay.classList.add('hidden'); }

  // ── Toast notifications ──────────────────────────────────
  _toast(message, type = 'info') {
    const icons = {
      error:   `<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
      success: `<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
      info:    `<svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
    };

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `
      <span class="toast-icon ${type}" aria-hidden="true">${icons[type] || icons.info}</span>
      <span>${message}</span>
    `;
    this.el.toastContainer.appendChild(toast);
    setTimeout(() => toast.remove(), 5000);
  }

  // ── Poll server indexing status ──────────────────────────
  _pollStatus() {
    const { el } = this;
    const check = async () => {
      try {
        const res  = await fetch('/api/status');
        const data = await res.json();
        const pct  = data.totalCount ? Math.round(data.processedCount / data.totalCount * 100) : 0;
        const isClip = data.mode === 'clip';

        // Mode badge in pill
        el.pillMode.className = `pill-mode ${data.mode}`;
        el.pillMode.textContent = isClip ? 'CLIP' : 'Colour';

        if (data.featuresReady) {
          el.pillDot.classList.add('ready');
          el.pillText.textContent = `${data.processedCount} products indexed`;
          clearInterval(this._statusTimer);
        } else {
          el.pillText.textContent = `Indexing ${data.processedCount}/${data.totalCount} (${pct}%)…`;
        }
      } catch { /* silently ignore */ }
    };

    check();
    this._statusTimer = setInterval(check, 2500);
  }

  // ── Skeleton loader (shown while fetching) ────────────────
  _showSkeletons(n = 8) {
    const { el } = this;
    el.productsGrid.innerHTML = '';
    for (let i = 0; i < n; i++) {
      el.productsGrid.insertAdjacentHTML('beforeend', `
        <div class="skeleton-card" aria-hidden="true">
          <div class="skeleton-img"></div>
          <div class="skeleton-body">
            <div class="skeleton-line short"></div>
            <div class="skeleton-line medium"></div>
            <div class="skeleton-line short"></div>
          </div>
        </div>
      `);
    }
    el.resultsSection.classList.remove('hidden');
  }
}

// ── Boot ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  window.app = new ProductMatcher();
});
