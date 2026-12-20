/**
 * Edubridge NCR — Main Application Controller
 * Handles Lead Generation (2-Step OTP + Stream Recommendation),
 * Student Read-Only Directory (Search, Filter, Details, PDF Brochure Download),
 * and Owner Admin Portal (College CRUD with Image & Brochure Uploads + Leads CRM).
 */

(function () {
  const Store = window.EdubridgeStorage;
  const Cloud = window.EdubridgeCloud;
  const STREAMS = window.EDUCATION_STREAMS || [];
  const CITIES = window.NCR_CITIES || [];
  const BUDGETS = window.BUDGET_OPTIONS || [];
  const PRESET_IMAGES = window.PRESET_CAMPUS_IMAGES || [];

  const isCloudLive = () => Boolean(Cloud && Cloud.isLive());

  const state = {
    colleges: [],
    leads: [],
    student: null,
    imageObjectUrls: {}, // collegeId -> blob URL for IndexedDB uploaded images
    filters: {
      search: '',
      stream: 'all',
      city: 'Anywhere in NCR',
      budget: 'any',
      sort: 'recommended'
    },
    leadFlow: {
      otpCode: null,
      otpSent: false,
      otpVerified: false,
      verifiedMobile: '',
      resendTimer: null,
      resendSeconds: 0,
      selectedStream: '',
      selectedCourses: [],
      pendingBrochureCollegeId: null
    },
    admin: {
      tab: 'colleges',
      uploadedImageFile: null,
      uploadedBrochureFile: null,
      selectedPresetUrl: 'assets/hero-campus.jpg',
      existingImageUrl: 'assets/hero-campus.jpg',
      existingBrochureUrl: '',
      keepExistingUploadedImage: false,
      keepExistingUploadedBrochure: false
    },
    ownerSecurity: {
      lockoutTimer: null,
      recoveryMode: 'username', // 'username' | 'password'
      recoveryOtp: null,
      recoveryVerified: false,
      pending2faOtp: null
    }
  };

  /* --------------------------------------------------------------------------
     Utility Helpers & Strict Contact Validators
     -------------------------------------------------------------------------- */
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function isValidIndianMobile(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.length !== 10 || !/^[6-9]\d{9}$/.test(digits)) return false;
    // Reject obvious fake repeated numbers like 9999999999, 6666666666
    if (/^(\d)\1{9}$/.test(digits)) return false;
    // Reject obvious sequential fake patterns
    const blocked = new Set(['9876543210', '9123456789', '8765432109', '7654321098', '6789012345', '9988776655']);
    if (blocked.has(digits)) return false;
    return true;
  }

  function isValidRealEmail(raw) {
    const email = String(raw || '').trim().toLowerCase();
    if (!/^[a-z0-9._%+-]{2,}@[a-z0-9.-]+\.[a-z]{2,12}$/.test(email)) return false;
    if (email.includes('..')) return false;
    const [local, domain] = email.split('@');
    if (local.startsWith('.') || local.endsWith('.') || domain.startsWith('.') || domain.startsWith('-')) return false;
    const blockedFakeDomains = new Set(['example.com', 'test.com', 'fake.com', 'abc.com', 'mail.test', 'invalid.com', 'none.com']);
    if (blockedFakeDomains.has(domain)) return false;
    if (['test', 'abc', 'fake', 'asdf', 'qwerty'].includes(local) && domain === 'gmail.com') return false;
    return true;
  }

  function maskPhone(digits) {
    const d = String(digits || '').replace(/\D/g, '').slice(-10);
    return d.length === 10 ? `+91 ${d.slice(0, 2)}XXXXXX${d.slice(-2)}` : '+91 XXXXXXXXXX';
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getStreamObj(id) {
    return STREAMS.find((s) => s.id === id) || STREAMS[0];
  }

  function showToast(message, type = 'info', duration = 3800) {
    const container = $('#toastContainer');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `<span>${escapeHtml(message)}</span>`;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(8px)';
      toast.style.transition = 'all 0.2s ease';
      setTimeout(() => toast.remove(), 220);
    }, duration);
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('hidden');
    document.body.classList.add('modal-open');
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add('hidden');
    const anyOpen = $$('.modal-backdrop').some((m) => !m.classList.contains('hidden'));
    if (!anyOpen) {
      document.body.classList.remove('modal-open');
    }
  }

  function formatDateShort(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function triggerBlobDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function sanitizeFileName(name) {
    return String(name || 'College').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/_+/g, '_').slice(0, 60);
  }

  function parseBudgetRange(val) {
    switch (val) {
      case 'under-2': return [0, 200000];
      case '2-4': return [200000, 400000];
      case '4-8': return [400000, 800000];
      case 'above-8': return [800000, Infinity];
      default: return [0, Infinity];
    }
  }

  async function hydrateUploadedImages() {
    for (const c of state.colleges) {
      if (c.hasUploadedImage && !state.imageObjectUrls[c.id]) {
        const rec = await Store.getFileRecord(`img_${c.id}`);
        if (rec && rec.blob) {
          state.imageObjectUrls[c.id] = URL.createObjectURL(rec.blob);
        }
      }
    }
  }

  function getCollegeImageSrc(college) {
    if (college.hasUploadedImage && state.imageObjectUrls[college.id]) {
      return state.imageObjectUrls[college.id];
    }
    return college.imageUrl || 'assets/hero-campus.jpg';
  }

  /* --------------------------------------------------------------------------
     Populate Dropdowns & Static UI Options
     -------------------------------------------------------------------------- */
  function populateSelects() {
    const streamOpts = `<option value="all">All Education Streams</option>` +
      STREAMS.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');
    $('#streamFilter').innerHTML = streamOpts;
    $('#adminLeadStreamFilter').innerHTML = streamOpts;

    const streamOnlyOpts = STREAMS.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');
    $('#cfStream').innerHTML = streamOnlyOpts;

    const cityOpts = CITIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    $('#cityFilter').innerHTML = cityOpts;
    $('#leadCity').innerHTML = cityOpts;
    $('#cfCity').innerHTML = CITIES.filter((c) => c !== 'Anywhere in NCR')
      .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');

    const budgetOpts = BUDGETS.map((b) => `<option value="${b.value}">${escapeHtml(b.label)}</option>`).join('');
    $('#budgetFilter').innerHTML = budgetOpts;
    $('#leadBudget').innerHTML = budgetOpts;

    // Preset image picker in Owner Form
    $('#presetImageRow').innerHTML = PRESET_IMAGES.map((p, i) => `
      <button type="button" class="preset-thumb ${i === 4 ? 'active' : ''}" data-preset-url="${p.url}" title="${escapeHtml(p.label)}">
        <img src="${p.url}" alt="${escapeHtml(p.label)}">
      </button>
    `).join('');
  }

  /* --------------------------------------------------------------------------
     Header Student Profile Slot
     -------------------------------------------------------------------------- */
  async function logoutStudent() {
    if (Cloud) {
      try {
        await Cloud.signOutStudent();
      } catch (err) {
        console.warn('[Edubridge] Student sign-out error:', err);
      }
    }
    clearInterval(state.leadFlow.resendTimer);
    state.student = null;
    Store.saveStudentSession(null);
    state.leadFlow = {
      otpCode: null,
      otpSent: false,
      otpVerified: false,
      verifiedMobile: '',
      resendTimer: null,
      resendSeconds: 0,
      selectedStream: '',
      selectedCourses: [],
      pendingBrochureCollegeId: null
    };

    // Reset Step 1 & Step 2 modal form fields
    $('#leadName').value = '';
    $('#leadMobile').value = '';
    $('#leadEmail').value = '';
    $('#otpVerifiedBadge').classList.add('hidden');
    $('#otpPanel').classList.add('hidden');
    $('#sendOtpBtn').textContent = 'Send OTP';
    $('#sendOtpBtn').disabled = false;
    $$('#otpBoxes .otp-digit').forEach((inp) => { inp.value = ''; });
    setFieldError('errLeadName', '');
    setFieldError('errLeadMobile', '');
    setFieldError('errLeadEmail', '');
    setFieldError('errOtp', '');
    setFieldError('errLeadStream', '');
    setFieldError('errLeadCourse', '');
    $('#selectedStreamHint').textContent = 'Required';
    $('#studentLogoutModalBtn').classList.add('hidden');

    closeModal('leadModal');
    renderHeaderStudent();
    renderRecommendationBanner();
    renderColleges();
    showToast('You have been logged out.', 'info');
  }

  function renderHeaderStudent() {
    const slot = $('#headerStudentSlot');
    if (state.student && state.student.verified) {
      const initial = (state.student.name || 'S').trim().charAt(0).toUpperCase();
      const firstName = (state.student.name || 'Student').trim().split(/\s+/)[0];
      slot.innerHTML = `
        <div style="display:inline-flex;align-items:center;gap:8px;">
          <button type="button" class="student-chip" id="editStudentPrefBtn" title="Update preferences & alerts">
            <span class="student-avatar">${escapeHtml(initial)}</span>
            <span>Hi, ${escapeHtml(firstName)}</span>
            <span class="badge badge-emerald" style="padding:2px 7px;font-size:0.65rem;">Verified</span>
          </button>
          <button type="button" class="btn btn-outline btn-sm" id="headerStudentLogoutBtn" title="Logout student session" style="color:var(--rose-600);border-color:#fecdd3;">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
            <span class="btn-text-hide-sm">Logout</span>
          </button>
        </div>
      `;
      $('#editStudentPrefBtn').addEventListener('click', () => openLeadModal(2));
      $('#headerStudentLogoutBtn').addEventListener('click', logoutStudent);
    } else {
      slot.innerHTML = `
        <button type="button" class="btn btn-primary btn-sm" id="headerGetStartedBtn">
          Get Free Counselling
        </button>
      `;
      $('#headerGetStartedBtn').addEventListener('click', () => openLeadModal(1));
    }
  }

  /* --------------------------------------------------------------------------
     Streams Grid
     -------------------------------------------------------------------------- */
  function renderStreams() {
    const grid = $('#streamsGrid');
    grid.innerHTML = STREAMS.map((s) => {
      const count = state.colleges.filter(
        (c) => c.stream === s.id || (Array.isArray(c.secondaryStreams) && c.secondaryStreams.includes(s.id))
      ).length;
      const isActive = state.filters.stream === s.id;
      return `
        <button type="button" class="stream-card ${isActive ? 'active' : ''}" data-stream-card="${s.id}">
          <div class="stream-icon" style="background:${s.bgSoft};color:${s.accent};">
            ${s.icon}
          </div>
          <div>
            <h3>${escapeHtml(s.name)}</h3>
            <p>${escapeHtml(s.tagline)}</p>
          </div>
          <div class="stream-card-footer">
            <span>${count} ${count === 1 ? 'College' : 'Colleges'}</span>
            <span>${isActive ? 'Selected ✓' : 'Explore →'}</span>
          </div>
        </button>
      `;
    }).join('');

    $$('[data-stream-card]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.streamCard;
        state.filters.stream = sid;
        $('#streamFilter').value = sid;
        renderStreams();
        renderColleges();
        document.getElementById('colleges').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }

  /* --------------------------------------------------------------------------
     Personalized Recommendation Banner
     -------------------------------------------------------------------------- */
  function renderRecommendationBanner() {
    const slot = $('#recommendedBannerSlot');
    if (!state.student || !state.student.stream) {
      slot.innerHTML = '';
      return;
    }
    const streamObj = getStreamObj(state.student.stream);
    const coursesTxt = (state.student.courses || []).slice(0, 2).join(', ');
    slot.innerHTML = `
      <div class="rec-banner">
        <div class="rec-banner-left">
          <div class="rec-banner-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
          </div>
          <div>
            <h3>Recommendations Active for ${escapeHtml(streamObj.name)}</h3>
            <p>
              ${coursesTxt ? `Courses: <strong>${escapeHtml(coursesTxt)}</strong> • ` : ''}
              Location: <strong>${escapeHtml(state.student.city || 'Anywhere in NCR')}</strong> •
              Fee brochure PDFs unlocked for ${escapeHtml(state.student.email)}
            </p>
          </div>
        </div>
        <div class="rec-banner-actions">
          <button type="button" class="btn btn-gold btn-sm" id="applyMyRecBtn">Show Only Matches</button>
          <button type="button" class="btn btn-white-glass btn-sm" id="changeMyPrefBtn">Edit Preferences</button>
        </div>
      </div>
    `;
    $('#applyMyRecBtn').addEventListener('click', () => {
      state.filters.stream = state.student.stream;
      state.filters.city = state.student.city || 'Anywhere in NCR';
      state.filters.budget = state.student.budget || 'any';
      $('#streamFilter').value = state.filters.stream;
      $('#cityFilter').value = state.filters.city;
      $('#budgetFilter').value = state.filters.budget;
      renderStreams();
      renderColleges();
    });
    $('#changeMyPrefBtn').addEventListener('click', () => openLeadModal(2));
  }

  /* --------------------------------------------------------------------------
     Colleges Filtering, Sorting & Rendering (Student Side - Read Only)
     -------------------------------------------------------------------------- */
  function isCollegeRecommended(college) {
    if (!state.student || !state.student.stream) return false;
    const streamMatch = college.stream === state.student.stream ||
      (Array.isArray(college.secondaryStreams) && college.secondaryStreams.includes(state.student.stream));
    return streamMatch;
  }

  function getFilteredColleges() {
    const q = state.filters.search.trim().toLowerCase();
    const [bMin, bMax] = parseBudgetRange(state.filters.budget);

    const list = state.colleges.filter((c) => {
      if (state.filters.stream !== 'all') {
        const matchesPrimary = c.stream === state.filters.stream;
        const matchesSecondary = Array.isArray(c.secondaryStreams) && c.secondaryStreams.includes(state.filters.stream);
        if (!matchesPrimary && !matchesSecondary) return false;
      }
      if (state.filters.city !== 'Anywhere in NCR' && c.city !== state.filters.city) {
        return false;
      }
      if (state.filters.budget !== 'any') {
        const cMin = Number(c.feeMin) || 0;
        const cMax = Number(c.feeMax) || cMin || 0;
        if (cMax < bMin || cMin > bMax) return false;
      }
      if (q) {
        const hay = [
          c.name,
          c.city,
          c.address,
          c.accreditation,
          c.description,
          getStreamObj(c.stream)?.name,
          ...(c.courses || [])
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (state.filters.sort === 'rating-desc') return (Number(b.rating) || 0) - (Number(a.rating) || 0);
      if (state.filters.sort === 'fee-asc') return (Number(a.feeMin) || 0) - (Number(b.feeMin) || 0);
      if (state.filters.sort === 'fee-desc') return (Number(b.feeMin) || 0) - (Number(a.feeMin) || 0);
      // Recommended first
      const recA = isCollegeRecommended(a) ? 1 : 0;
      const recB = isCollegeRecommended(b) ? 1 : 0;
      if (recA !== recB) return recB - recA;
      return (Number(b.rating) || 0) - (Number(a.rating) || 0);
    });

    return list;
  }

  function renderFilterChips() {
    const chips = [];
    if (state.filters.search.trim()) {
      chips.push({ label: `Search: "${state.filters.search.trim()}"`, clear: () => { state.filters.search = ''; $('#searchInput').value = ''; } });
    }
    if (state.filters.stream !== 'all') {
      chips.push({ label: getStreamObj(state.filters.stream).shortName, clear: () => { state.filters.stream = 'all'; $('#streamFilter').value = 'all'; } });
    }
    if (state.filters.city !== 'Anywhere in NCR') {
      chips.push({ label: state.filters.city, clear: () => { state.filters.city = 'Anywhere in NCR'; $('#cityFilter').value = 'Anywhere in NCR'; } });
    }
    if (state.filters.budget !== 'any') {
      const b = BUDGETS.find((x) => x.value === state.filters.budget);
      chips.push({ label: b ? b.label : state.filters.budget, clear: () => { state.filters.budget = 'any'; $('#budgetFilter').value = 'any'; } });
    }

    const wrap = $('#activeFilterChips');
    if (chips.length === 0) {
      wrap.innerHTML = '';
      return;
    }
    wrap.innerHTML = chips.map((ch, idx) => `
      <span class="filter-chip">${escapeHtml(ch.label)} <button type="button" data-clear-chip="${idx}" aria-label="Remove filter">&times;</button></span>
    `).join('') + `<button type="button" class="link-btn" id="clearAllFiltersBtn">Clear all</button>`;

    $$('[data-clear-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        chips[Number(btn.dataset.clearChip)].clear();
        renderStreams();
        renderColleges();
      });
    });
    $('#clearAllFiltersBtn').addEventListener('click', resetAllFilters);
  }

  function resetAllFilters() {
    state.filters = { search: '', stream: 'all', city: 'Anywhere in NCR', budget: 'any', sort: 'recommended' };
    $('#searchInput').value = '';
    $('#streamFilter').value = 'all';
    $('#cityFilter').value = 'Anywhere in NCR';
    $('#budgetFilter').value = 'any';
    $('#sortSelect').value = 'recommended';
    renderStreams();
    renderColleges();
  }

  function renderColleges() {
    $('#statCollegeCount').textContent = `${state.colleges.length}+`;
    const list = getFilteredColleges();
    $('#resultsCountText').innerHTML = `<strong>${list.length}</strong> ${list.length === 1 ? 'college' : 'colleges'} found across Delhi NCR`;
    renderFilterChips();

    const grid = $('#collegesGrid');
    if (list.length === 0) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1;">
          <h3>No colleges match your current filters</h3>
          <p>Try clearing a filter or searching a different stream or NCR city.</p>
          <button type="button" class="btn btn-primary btn-sm" id="emptyResetBtn">Show All NCR Colleges</button>
        </div>
      `;
      $('#emptyResetBtn').addEventListener('click', resetAllFilters);
      return;
    }

    grid.innerHTML = list.map((c) => {
      const streamObj = getStreamObj(c.stream);
      const recommended = isCollegeRecommended(c);
      const coursesPreview = (c.courses || []).slice(0, 3);
      const extraCount = Math.max(0, (c.courses || []).length - 3);
      const imgSrc = getCollegeImageSrc(c);

      return `
        <article class="college-card ${recommended ? 'recommended' : ''}">
          <div class="college-img-wrap">
            <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(c.name)}" loading="lazy" onerror="this.src='assets/hero-campus.jpg'">
            <div class="college-img-badges">
              <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-start;">
                <span class="badge badge-navy">${escapeHtml(streamObj.shortName)}</span>
                ${recommended ? `<span class="badge badge-gold">★ Recommended Match</span>` : ''}
              </div>
              <span class="college-rating-pill">★ ${Number(c.rating || 4.5).toFixed(1)}</span>
            </div>
          </div>

          <div class="college-body">
            <div class="college-meta-top">
              <span class="college-location">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
                ${escapeHtml(c.city)}, NCR
              </span>
              ${c.established ? `<span>Est. ${escapeHtml(c.established)}</span>` : ''}
            </div>

            <h3 class="college-title">${escapeHtml(c.name)}</h3>
            <div class="college-accreditation">${escapeHtml(c.accreditation || 'Approved Higher Education Institute')}</div>

            <div class="college-courses-tags">
              ${coursesPreview.map((crs) => `<span class="course-tag">${escapeHtml(crs.length > 26 ? crs.slice(0, 24) + '…' : crs)}</span>`).join('')}
              ${extraCount > 0 ? `<span class="course-tag" style="background:var(--blue-50);color:var(--blue-600);border-color:var(--blue-100);">+${extraCount} more</span>` : ''}
            </div>

            <div class="college-stats-row">
              <div>
                <div class="college-stat-label">Annual Fees</div>
                <div class="college-stat-val">${escapeHtml(c.feeLabel || 'Contact Desk')}</div>
              </div>
              <div>
                <div class="college-stat-label">Avg. Package</div>
                <div class="college-stat-val">${escapeHtml(c.avgPackage || 'On Request')}</div>
              </div>
            </div>

            <div class="college-actions">
              <button type="button" class="btn btn-outline btn-sm" data-view-college="${c.id}">
                View Details
              </button>
              <button type="button" class="btn btn-primary btn-sm" data-download-brochure="${c.id}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>
                Fee Brochure
              </button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    $$('[data-view-college]').forEach((btn) => {
      btn.addEventListener('click', () => openCollegeDetail(btn.dataset.viewCollege));
    });
    $$('[data-download-brochure]').forEach((btn) => {
      btn.addEventListener('click', () => handleBrochureDownloadRequest(btn.dataset.downloadBrochure));
    });
  }

  /* --------------------------------------------------------------------------
     College Detail Modal
     -------------------------------------------------------------------------- */
  function openCollegeDetail(collegeId) {
    const c = state.colleges.find((item) => item.id === collegeId);
    if (!c) return;
    const streamObj = getStreamObj(c.stream);
    const imgSrc = getCollegeImageSrc(c);
    const feeRows = (c.feeStructure && c.feeStructure.length > 0)
      ? c.feeStructure
      : [{ program: (c.courses || ['Offered Programs']).slice(0, 2).join(', '), duration: '2–4 Years', tuition: c.feeLabel || 'Contact Desk', hostel: 'Optional' }];

    $('#collegeDetailContent').innerHTML = `
      <div class="detail-hero">
        <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(c.name)}" onerror="this.src='assets/hero-campus.jpg'">
        <div class="detail-hero-overlay">
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <span class="badge badge-gold">${escapeHtml(streamObj.name)}</span>
            <span class="badge badge-emerald">${escapeHtml(c.accreditation || 'Approved Institute')}</span>
            <span class="college-rating-pill">★ ${Number(c.rating || 4.5).toFixed(1)}</span>
          </div>
          <h2 id="detailCollegeName">${escapeHtml(c.name)}</h2>
          <div class="detail-hero-meta">
            <span>📍 ${escapeHtml(c.address || c.city + ', Delhi NCR')}</span>
            ${c.established ? `<span>• Established ${escapeHtml(c.established)}</span>` : ''}
          </div>
        </div>
      </div>

      <div class="detail-body">
        <div class="detail-kpi-grid">
          <div class="detail-kpi">
            <div class="detail-kpi-label">Annual Fee Range</div>
            <div class="detail-kpi-val">${escapeHtml(c.feeLabel || 'On Request')}</div>
          </div>
          <div class="detail-kpi">
            <div class="detail-kpi-label">Average Package</div>
            <div class="detail-kpi-val">${escapeHtml(c.avgPackage || 'On Request')}</div>
          </div>
          <div class="detail-kpi">
            <div class="detail-kpi-label">Highest Package</div>
            <div class="detail-kpi-val">${escapeHtml(c.highestPackage || 'On Request')}</div>
          </div>
          <div class="detail-kpi">
            <div class="detail-kpi-label">NCR City</div>
            <div class="detail-kpi-val">${escapeHtml(c.city)}</div>
          </div>
        </div>

        <div class="detail-section">
          <h3>Campus Overview</h3>
          <p style="margin:0;color:var(--text-secondary);font-size:0.94rem;">${escapeHtml(c.description || 'Leading Delhi NCR institute offering career-focused programs, industry internships, and strong placements.')}</p>
        </div>

        <div class="detail-section">
          <h3>Courses Offered</h3>
          <div class="chip-list">
            ${(c.courses || []).map((crs) => `<span class="course-tag" style="font-size:0.8rem;padding:6px 12px;">${escapeHtml(crs)}</span>`).join('')}
          </div>
        </div>

        <div class="detail-section">
          <h3>Program-Wise Fee Structure (Indicative)</h3>
          <div class="fee-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Program</th>
                  <th>Duration</th>
                  <th>Tuition Fee</th>
                  <th>Hostel Fee</th>
                </tr>
              </thead>
              <tbody>
                ${feeRows.map((r) => `
                  <tr>
                    <td><strong style="color:var(--navy-900);">${escapeHtml(r.program)}</strong></td>
                    <td>${escapeHtml(r.duration || '—')}</td>
                    <td style="font-family:var(--font-mono);color:var(--navy-900);font-weight:600;">${escapeHtml(r.tuition || '—')}</td>
                    <td>${escapeHtml(r.hostel || '—')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>

        ${Array.isArray(c.highlights) && c.highlights.length > 0 ? `
          <div class="detail-section">
            <h3>Key Highlights &amp; Scholarships</h3>
            <ul class="highlights-list">
              ${c.highlights.map((h) => `
                <li>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3"><path d="M20 6 9 17l-5-5"/></svg>
                  <span>${escapeHtml(h)}</span>
                </li>
              `).join('')}
            </ul>
          </div>
        ` : ''}

        ${Array.isArray(c.recruiters) && c.recruiters.length > 0 ? `
          <div class="detail-section">
            <h3>Top Placement Recruiters</h3>
            <div class="chip-list">
              ${c.recruiters.map((rec) => `<span class="badge badge-blue">${escapeHtml(rec)}</span>`).join('')}
            </div>
          </div>
        ` : ''}

        <div class="brochure-cta-box">
          <div>
            <h4>Download Official Fee Brochure</h4>
            <p>${c.hasUploadedBrochure ? `Uploaded file: ${escapeHtml(c.brochureFileName || 'Fee_Brochure.pdf')}` : `Instant branded PDF with complete fee breakdown (${escapeHtml(c.brochureFileName || 'Fee_Brochure.pdf')})`}</p>
          </div>
          <button type="button" class="btn btn-gold" id="detailDownloadBtn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>
            Download Fee Brochure
          </button>
        </div>
      </div>
    `;

    $('#detailDownloadBtn').addEventListener('click', () => handleBrochureDownloadRequest(c.id));
    openModal('collegeDetailModal');
  }

  /* --------------------------------------------------------------------------
     Fee Brochure Download (Enforces Lead Capture First!)
     -------------------------------------------------------------------------- */
  async function handleBrochureDownloadRequest(collegeId) {
    if (!state.student || !state.student.verified || !state.student.stream) {
      state.leadFlow.pendingBrochureCollegeId = collegeId;
      showToast('Please verify your details in 2 quick steps to unlock the fee brochure PDF.', 'warning');
      openLeadModal(state.student && state.student.verified ? 2 : 1);
      return;
    }
    await executeBrochureDownload(collegeId);
  }

  async function trackDownload(collegeName, fileName) {
    if (isCloudLive() && state.student?.id) {
      try {
        await Cloud.recordLeadBrochureDownload(state.student.id, collegeName, fileName);
      } catch (err) {
        console.warn('[Edubridge] Could not log download to Firestore:', err);
      }
    }
    Store.recordBrochureDownload(state.student?.id, collegeName, fileName);
    if (!isCloudLive()) {
      state.leads = Store.getLeads();
    }
  }

  async function executeBrochureDownload(collegeId) {
    const c = state.colleges.find((item) => item.id === collegeId);
    if (!c) return;
    const defaultName = c.brochureFileName || `Edubridge_NCR_${sanitizeFileName(c.name)}_Fee_Brochure.pdf`;

    // 1. Firebase Storage HTTPS brochure URL (Live Cloud Mode)
    if (c.brochureDownloadUrl) {
      const a = document.createElement('a');
      a.href = c.brochureDownloadUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.download = defaultName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      await trackDownload(c.name, defaultName);
      showToast(`Opening fee brochure for ${c.name}!`, 'success');
      return;
    }

    // 2. Local IndexedDB uploaded brochure (Demo Mode)
    if (c.hasUploadedBrochure) {
      const rec = await Store.getFileRecord(`brochure_${c.id}`);
      if (rec && rec.blob) {
        triggerBlobDownload(rec.blob, rec.name || defaultName);
        await trackDownload(c.name, rec.name || defaultName);
        showToast(`Downloaded ${rec.name || defaultName}`, 'success');
        return;
      }
    }

    // 3. Auto-generated real PDF brochure fallback
    const streamObj = getStreamObj(c.stream);
    const pdfBlob = Store.generateFeeBrochurePDF(c, streamObj.name);
    triggerBlobDownload(pdfBlob, defaultName);
    await trackDownload(c.name, defaultName);
    showToast(`Fee brochure downloaded for ${c.name}!`, 'success');
  }

  /* --------------------------------------------------------------------------
     2-Step Lead Generation Modal (OTP Verification + Stream/Course/Alerts)
     -------------------------------------------------------------------------- */
  function openLeadModal(startStep = 1) {
    renderLeadStreamGrid();

    if (state.student) {
      $('#leadName').value = state.student.name || '';
      $('#leadMobile').value = state.student.mobile || '';
      $('#leadEmail').value = state.student.email || '';
      if (state.student.verified) {
        state.leadFlow.otpVerified = true;
        state.leadFlow.verifiedMobile = state.student.mobile;
        $('#otpVerifiedBadge').classList.remove('hidden');
        $('#otpPanel').classList.add('hidden');
        $('#sendOtpBtn').textContent = 'Verified';
        $('#studentLogoutModalBtn').classList.remove('hidden');
      } else {
        $('#studentLogoutModalBtn').classList.add('hidden');
      }
      if (state.student.stream) {
        state.leadFlow.selectedStream = state.student.stream;
        state.leadFlow.selectedCourses = [...(state.student.courses || [])];
        renderLeadStreamGrid();
        renderLeadCoursePills();
      }
      $('#leadCity').value = state.student.city || 'Anywhere in NCR';
      $('#leadBudget').value = state.student.budget || 'any';
    } else {
      $('#studentLogoutModalBtn').classList.add('hidden');
    }

    goToLeadStep(startStep === 2 && state.leadFlow.otpVerified ? 2 : 1);
    openModal('leadModal');
  }

  function goToLeadStep(step) {
    if (step === 1) {
      $('#leadStep1Panel').classList.remove('hidden');
      $('#leadStep2Panel').classList.add('hidden');
      $('#stepperStep1').className = 'stepper-item active';
      $('#stepperStep2').className = 'stepper-item';
    } else {
      $('#leadStep1Panel').classList.add('hidden');
      $('#leadStep2Panel').classList.remove('hidden');
      $('#stepperStep1').className = 'stepper-item done';
      $('#stepperStep2').className = 'stepper-item active';
    }
  }

  function setFieldError(id, msg) {
    const el = document.getElementById(id);
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.classList.remove('hidden');
    } else {
      el.textContent = '';
      el.classList.add('hidden');
    }
  }

  function startResendCountdown() {
    clearInterval(state.leadFlow.resendTimer);
    state.leadFlow.resendSeconds = 30;
    const btn = $('#resendOtpBtn');
    btn.disabled = true;
    btn.textContent = `Resend in ${state.leadFlow.resendSeconds}s`;
    state.leadFlow.resendTimer = setInterval(() => {
      state.leadFlow.resendSeconds -= 1;
      if (state.leadFlow.resendSeconds <= 0) {
        clearInterval(state.leadFlow.resendTimer);
        btn.disabled = false;
        btn.textContent = 'Resend OTP';
      } else {
        btn.textContent = `Resend in ${state.leadFlow.resendSeconds}s`;
      }
    }, 1000);
  }

  async function generateAndSendOtp() {
    const mobile = $('#leadMobile').value.replace(/\D/g, '').slice(0, 10);
    $('#leadMobile').value = mobile;
    if (!isValidIndianMobile(mobile)) {
      setFieldError('errLeadMobile', 'Enter a valid, real 10-digit Indian mobile number (fake/repeated numbers are not allowed).');
      return;
    }
    setFieldError('errLeadMobile', '');
    setFieldError('errOtp', '');

    state.leadFlow.otpVerified = false;
    state.leadFlow.verifiedMobile = '';
    $('#otpVerifiedBadge').classList.add('hidden');

    const sendBtn = $('#sendOtpBtn');
    const prevText = sendBtn.textContent;
    sendBtn.disabled = true;

    // REAL SMS OTP via Firebase Phone Auth when configured
    if (isCloudLive()) {
      sendBtn.textContent = 'Sending...';
      $('#otpDemoAlertBox').classList.add('hidden');
      $('#otpLiveHint').classList.remove('hidden');
      try {
        await Cloud.sendRealOtp(mobile);
        state.leadFlow.otpSent = true;
        $('#otpPanel').classList.remove('hidden');
        $$('#otpBoxes .otp-digit').forEach((inp) => { inp.value = ''; });
        $('#otpBoxes .otp-digit').focus();
        sendBtn.textContent = 'OTP Sent';
        sendBtn.disabled = false;
        startResendCountdown();
        showToast(`Real SMS OTP sent to +91 ${mobile}!`, 'success', 5000);
      } catch (err) {
        sendBtn.disabled = false;
        sendBtn.textContent = prevText === 'Verified' ? 'Send OTP' : 'Send OTP';
        let msg = err.message || 'Could not send SMS OTP. Please try again.';
        if (err.code === 'auth/billing-not-enabled') {
          msg = 'Enable Blaze billing in Firebase Console for live SMS, or add a test number under Authentication → Phone.';
        } else if (err.code === 'auth/too-many-requests') {
          msg = 'Too many OTP requests. Please wait a minute before trying again.';
        } else if (err.code === 'auth/unauthorized-domain') {
          msg = 'Add this domain to Firebase Console → Authentication → Settings → Authorized domains.';
        }
        setFieldError('errLeadMobile', msg);
      }
      return;
    }

    // Demo Mode Fallback (until js/firebase-config.js keys are pasted)
    const code = String(Math.floor(100000 + Math.random() * 900000));
    state.leadFlow.otpCode = code;
    state.leadFlow.otpSent = true;
    $('#otpDemoAlertBox').classList.remove('hidden');
    $('#otpLiveHint').classList.add('hidden');
    $('#otpPanel').classList.remove('hidden');
    $('#demoOtpDisplay').textContent = code;
    $$('#otpBoxes .otp-digit').forEach((inp) => { inp.value = ''; });
    $('#otpBoxes .otp-digit').focus();
    sendBtn.textContent = 'OTP Sent';
    sendBtn.disabled = false;
    startResendCountdown();
    showToast(`Demo SMS sent to +91 ${mobile}: OTP is ${code}`, 'info', 5500);
  }

  async function verifyEnteredOtp() {
    const entered = $$('#otpBoxes .otp-digit').map((inp) => inp.value.trim()).join('');
    if (entered.length !== 6) {
      setFieldError('errOtp', 'Please enter all 6 digits of the OTP.');
      return;
    }
    setFieldError('errOtp', '');

    const verifyBtn = $('#verifyOtpBtn');
    verifyBtn.disabled = true;
    verifyBtn.textContent = 'Verifying...';

    // REAL OTP confirmation via Firebase Phone Auth
    if (isCloudLive()) {
      try {
        await Cloud.confirmRealOtp(entered);
        state.leadFlow.otpVerified = true;
        state.leadFlow.verifiedMobile = $('#leadMobile').value.replace(/\D/g, '');
        Cloud.clearRecaptcha();
        $('#otpPanel').classList.add('hidden');
        $('#otpVerifiedBadge').classList.remove('hidden');
        $('#sendOtpBtn').textContent = 'Verified';
        clearInterval(state.leadFlow.resendTimer);
        showToast('Mobile number verified via real SMS OTP!', 'success');
      } catch (err) {
        let msg = 'Invalid or expired OTP code. Please check your SMS and try again.';
        if (err.code === 'auth/code-expired') msg = 'OTP expired. Click Resend OTP to receive a fresh code.';
        setFieldError('errOtp', msg);
      } finally {
        verifyBtn.disabled = false;
        verifyBtn.textContent = 'Verify OTP';
      }
      return;
    }

    // Demo Mode confirmation
    verifyBtn.disabled = false;
    verifyBtn.textContent = 'Verify OTP';
    if (entered !== state.leadFlow.otpCode) {
      setFieldError('errOtp', 'Incorrect OTP. Please check the demo SMS OTP shown above.');
      return;
    }
    state.leadFlow.otpVerified = true;
    state.leadFlow.verifiedMobile = $('#leadMobile').value.replace(/\D/g, '');
    $('#otpPanel').classList.add('hidden');
    $('#otpVerifiedBadge').classList.remove('hidden');
    $('#sendOtpBtn').textContent = 'Verified';
    clearInterval(state.leadFlow.resendTimer);
    showToast('Mobile number verified successfully!', 'success');
  }

  function renderLeadStreamGrid() {
    const grid = $('#leadStreamGrid');
    grid.innerHTML = STREAMS.map((s) => {
      const selected = state.leadFlow.selectedStream === s.id;
      return `
        <button type="button" class="stream-pick-btn ${selected ? 'selected' : ''}" data-pick-stream="${s.id}">
          <span class="stream-pick-icon" style="background:${s.bgSoft};color:${s.accent};">${s.icon}</span>
          <span>
            <div class="stream-pick-title">${escapeHtml(s.name)}</div>
            <div class="stream-pick-sub">${s.courses.length} course options</div>
          </span>
        </button>
      `;
    }).join('');

    $$('[data-pick-stream]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.pickStream;
        if (state.leadFlow.selectedStream !== sid) {
          state.leadFlow.selectedStream = sid;
          state.leadFlow.selectedCourses = [];
        }
        setFieldError('errLeadStream', '');
        renderLeadStreamGrid();
        renderLeadCoursePills();
        $('#selectedStreamHint').textContent = getStreamObj(sid).shortName;
      });
    });
  }

  function renderLeadCoursePills() {
    const wrap = $('#leadCoursePills');
    if (!state.leadFlow.selectedStream) {
      wrap.innerHTML = `<span style="font-size:0.8rem;color:var(--text-muted);">Pick an education stream above to view courses.</span>`;
      return;
    }
    const streamObj = getStreamObj(state.leadFlow.selectedStream);
    wrap.innerHTML = streamObj.courses.map((course) => {
      const active = state.leadFlow.selectedCourses.includes(course);
      return `<button type="button" class="course-pill-btn ${active ? 'selected' : ''}" data-pick-course="${escapeHtml(course)}">${escapeHtml(course)}</button>`;
    }).join('');

    $$('[data-pick-course]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const crs = btn.dataset.pickCourse;
        const idx = state.leadFlow.selectedCourses.indexOf(crs);
        if (idx >= 0) {
          state.leadFlow.selectedCourses.splice(idx, 1);
        } else {
          state.leadFlow.selectedCourses.push(crs);
        }
        setFieldError('errLeadCourse', '');
        renderLeadCoursePills();
      });
    });
  }

  function setupOtpInputs() {
    const digits = $$('#otpBoxes .otp-digit');
    digits.forEach((input, idx) => {
      input.addEventListener('input', (e) => {
        const val = e.target.value.replace(/\D/g, '');
        e.target.value = val.slice(-1);
        if (val && idx < digits.length - 1) {
          digits[idx + 1].focus();
        }
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !input.value && idx > 0) {
          digits[idx - 1].focus();
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          verifyEnteredOtp();
        }
      });
      input.addEventListener('paste', (e) => {
        const pasted = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '').slice(0, 6);
        if (pasted.length) {
          e.preventDefault();
          pasted.split('').forEach((ch, i) => {
            if (digits[i]) digits[i].value = ch;
          });
          digits[Math.min(pasted.length, 5)].focus();
        }
      });
    });
  }

  async function finalizeLeadSubmission() {
    let ok = true;
    if (!state.leadFlow.selectedStream) {
      setFieldError('errLeadStream', 'Please choose your preferred education stream.');
      ok = false;
    }
    if (state.leadFlow.selectedCourses.length === 0) {
      setFieldError('errLeadCourse', 'Please select at least one course option.');
      ok = false;
    }
    if (!ok) return;

    const leadData = {
      id: state.student?.id || `lead-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: $('#leadName').value.trim(),
      mobile: $('#leadMobile').value.replace(/\D/g, ''),
      verified: true,
      email: $('#leadEmail').value.trim(),
      stream: state.leadFlow.selectedStream,
      courses: [...state.leadFlow.selectedCourses],
      city: $('#leadCity').value,
      budget: $('#leadBudget').value,
      alerts: {
        fees: $('#alertFees').checked,
        scholarships: $('#alertScholarships').checked,
        deadlines: $('#alertDeadlines').checked
      },
      downloads: state.student?.downloads || []
    };

    const submitBtn = $('#submitLeadBtn');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Saving...';

    let saved = null;
    if (isCloudLive()) {
      try {
        saved = await Cloud.saveStudentLead(leadData);
      } catch (err) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Unlock Recommendations & Brochures';
        showToast(`Could not save your details to cloud: ${err.message}`, 'error', 5000);
        return;
      }
    } else {
      saved = Store.addOrUpdateLead(leadData);
      state.leads = Store.getLeads();
    }

    submitBtn.disabled = false;
    submitBtn.textContent = 'Unlock Recommendations & Brochures';

    state.student = saved;
    Store.saveStudentSession(saved);

    // Smartly prioritize matching colleges
    state.filters.stream = saved.stream;
    state.filters.sort = 'recommended';
    $('#streamFilter').value = saved.stream;
    $('#sortSelect').value = 'recommended';

    closeModal('leadModal');
    renderHeaderStudent();
    renderRecommendationBanner();
    renderStreams();
    renderColleges();

    const streamObj = getStreamObj(saved.stream);
    showToast(`Welcome ${saved.name.split(' ')[0]}! Showing top matches for ${streamObj.shortName}.`, 'success', 4500);

    // If student tried to download a brochure before verifying, download it immediately now!
    if (state.leadFlow.pendingBrochureCollegeId) {
      const pendingId = state.leadFlow.pendingBrochureCollegeId;
      state.leadFlow.pendingBrochureCollegeId = null;
      await executeBrochureDownload(pendingId);
    }
  }

  /* --------------------------------------------------------------------------
     Owner Portal (Login, KPIs, Manage Colleges CRUD, Leads CRM & CSV Export)
     -------------------------------------------------------------------------- */
  async function openOwnerPortal() {
    applyModeUI();
    if (isCloudLive()) {
      const user = Cloud.getCurrentAdminUser();
      if (user) {
        await renderAdminDashboard();
        openModal('ownerDashboardModal');
        return;
      }
      setFieldError('errAdminLogin', '');
      openModal('ownerLoginModal');
      return;
    }

    if (Store.isAdminLoggedIn()) {
      await renderAdminDashboard();
      openModal('ownerDashboardModal');
    } else {
      setFieldError('errAdminLogin', '');
      openModal('ownerLoginModal');
    }
  }

  async function renderAdminDashboard() {
    if (isCloudLive()) {
      try {
        const [cloudColleges, cloudLeads] = await Promise.all([
          Cloud.fetchColleges(),
          Cloud.fetchAllLeads()
        ]);
        if (Array.isArray(cloudColleges)) state.colleges = cloudColleges;
        if (Array.isArray(cloudLeads)) state.leads = cloudLeads;
        $('#syncStarterCollegesBtn').classList.toggle('hidden', state.colleges.length > 0);
        $('#changeAdminPassBtn').classList.remove('hidden');
      } catch (err) {
        showToast(`Cloud sync error: ${err.message}`, 'error', 5000);
      }
    } else {
      state.leads = Store.getLeads();
      $('#syncStarterCollegesBtn').classList.add('hidden');
      $('#changeAdminPassBtn').classList.add('hidden');
    }

    const totalDownloads = state.leads.reduce((sum, l) => sum + ((l.downloads || []).length), 0);
    const verifiedCount = state.leads.filter((l) => l.verified).length;

    $('#adminCollegeTabCount').textContent = state.colleges.length;
    $('#adminLeadTabCount').textContent = state.leads.length;

    $('#adminKpiRow').innerHTML = `
      <div class="admin-kpi-card">
        <div class="label">Total Colleges</div>
        <div class="value">${state.colleges.length}</div>
      </div>
      <div class="admin-kpi-card">
        <div class="label">Captured Leads</div>
        <div class="value">${state.leads.length}</div>
      </div>
      <div class="admin-kpi-card">
        <div class="label">OTP Verified Leads</div>
        <div class="value" style="color:var(--emerald-600);">${verifiedCount}</div>
      </div>
      <div class="admin-kpi-card">
        <div class="label">Brochure Downloads</div>
        <div class="value" style="color:var(--blue-600);">${totalDownloads}</div>
      </div>
    `;

    switchAdminTab(state.admin.tab);
    renderAdminCollegesTable();
    renderAdminLeadsTable();
  }

  function switchAdminTab(tab) {
    state.admin.tab = tab;
    $$('.admin-tab').forEach((t) => t.classList.toggle('active', t.dataset.adminTab === tab));
    $('#adminCollegesPanel').classList.toggle('hidden', tab !== 'colleges');
    $('#adminLeadsPanel').classList.toggle('hidden', tab !== 'leads');
  }

  function renderAdminCollegesTable() {
    const q = ($('#adminCollegeSearch').value || '').trim().toLowerCase();
    const filtered = state.colleges.filter((c) => {
      if (!q) return true;
      return `${c.name} ${c.city} ${getStreamObj(c.stream).name}`.toLowerCase().includes(q);
    });

    const tbody = $('#adminCollegesTableBody');
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:28px;">No colleges found. Click "+ Add New College" to publish one.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((c) => `
      <tr>
        <td>
          <div style="display:flex;align-items:center;gap:12px;">
            <img src="${escapeHtml(getCollegeImageSrc(c))}" alt="" class="admin-college-thumb" onerror="this.src='assets/hero-campus.jpg'">
            <div>
              <div style="font-weight:700;color:var(--navy-900);">${escapeHtml(c.name)}</div>
              <div style="font-size:0.74rem;color:var(--text-muted);">${(c.courses || []).length} courses • ★ ${Number(c.rating || 4.5).toFixed(1)}</div>
            </div>
          </div>
        </td>
        <td>${escapeHtml(c.city)}</td>
        <td><span class="badge badge-blue">${escapeHtml(getStreamObj(c.stream).shortName)}</span></td>
        <td style="font-family:var(--font-mono);font-size:0.82rem;">${escapeHtml(c.feeLabel)}</td>
        <td>
          ${c.hasUploadedBrochure
            ? `<span class="badge badge-emerald" title="${escapeHtml(c.brochureFileName)}">Uploaded PDF</span>`
            : `<span class="badge badge-gold">Auto PDF</span>`}
        </td>
        <td>
          <div class="table-actions">
            <button type="button" class="btn btn-outline btn-sm" data-admin-preview="${c.id}" title="Preview Brochure">PDF</button>
            <button type="button" class="btn btn-outline btn-sm" data-admin-edit="${c.id}">Edit</button>
            <button type="button" class="btn btn-danger btn-sm" data-admin-delete="${c.id}">Delete</button>
          </div>
        </td>
      </tr>
    `).join('');

    $$('[data-admin-preview]').forEach((btn) => {
      btn.addEventListener('click', () => executeBrochureDownload(btn.dataset.adminPreview));
    });
    $$('[data-admin-edit]').forEach((btn) => {
      btn.addEventListener('click', () => openCollegeFormForEdit(btn.dataset.adminEdit));
    });
    $$('[data-admin-delete]').forEach((btn) => {
      btn.addEventListener('click', () => deleteCollege(btn.dataset.adminDelete));
    });
  }

  function addFeeRowInput(row = { program: '', duration: '2 Years', tuition: '', hostel: '' }) {
    const container = $('#feeRowsContainer');
    const div = document.createElement('div');
    div.className = 'fee-row-builder';
    div.innerHTML = `
      <input type="text" class="form-control fee-row-program" placeholder="Program (e.g. PGDM)" value="${escapeHtml(row.program)}">
      <input type="text" class="form-control fee-row-duration" placeholder="Duration" value="${escapeHtml(row.duration)}">
      <input type="text" class="form-control fee-row-tuition" placeholder="Tuition (₹/yr)" value="${escapeHtml(row.tuition)}">
      <input type="text" class="form-control fee-row-hostel" placeholder="Hostel (₹/yr)" value="${escapeHtml(row.hostel)}">
      <button type="button" class="btn btn-danger btn-sm fee-row-remove" aria-label="Remove row">×</button>
    `;
    div.querySelector('.fee-row-remove').addEventListener('click', () => div.remove());
    container.appendChild(div);
  }

  function resetCollegeForm() {
    $('#collegeForm').reset();
    $('#editCollegeId').value = '';
    $('#collegeFormTitle').textContent = 'Add New College';
    $('#saveCollegeBtn').textContent = 'Save College & Publish';
    state.admin.uploadedImageFile = null;
    state.admin.uploadedBrochureFile = null;
    state.admin.selectedPresetUrl = 'assets/hero-campus.jpg';
    state.admin.existingImageUrl = 'assets/hero-campus.jpg';
    state.admin.keepExistingUploadedImage = false;
    state.admin.keepExistingUploadedBrochure = false;
    $('#cfImagePreview').src = 'assets/hero-campus.jpg';
    $('#cfBrochureStatus').textContent = 'Optional: If no PDF is uploaded, Edubridge NCR auto-generates a branded PDF fee brochure from the fee rows below!';
    $$('#presetImageRow .preset-thumb').forEach((t) => {
      t.classList.toggle('active', t.dataset.presetUrl === 'assets/hero-campus.jpg');
    });
    $('#feeRowsContainer').innerHTML = '';
    addFeeRowInput();
  }

  function openCollegeFormForEdit(id) {
    const c = state.colleges.find((item) => item.id === id);
    if (!c) return;
    resetCollegeForm();
    $('#collegeFormCard').classList.remove('hidden');
    $('#collegeFormTitle').textContent = `Edit College: ${c.name}`;
    $('#saveCollegeBtn').textContent = 'Update College';
    $('#editCollegeId').value = c.id;
    $('#cfName').value = c.name || '';
    $('#cfCity').value = c.city || 'Noida';
    $('#cfStream').value = c.stream || 'business';
    $('#cfFeeLabel').value = c.feeLabel || '';
    $('#cfFeeMin').value = c.feeMin || '';
    $('#cfFeeMax').value = c.feeMax || '';
    $('#cfAccreditation').value = c.accreditation || '';
    $('#cfAddress').value = c.address || '';
    $('#cfAvgPkg').value = c.avgPackage || '';
    $('#cfHighPkg').value = c.highestPackage || '';
    $('#cfRating').value = c.rating || 4.6;
    $('#cfEst').value = c.established || '';
    $('#cfCourses').value = (c.courses || []).join(', ');
    $('#cfDescription').value = c.description || '';
    $('#cfHighlights').value = (c.highlights || []).join('\n');

    state.admin.existingImageUrl = c.imageUrl || 'assets/hero-campus.jpg';
    state.admin.existingBrochureUrl = c.brochureDownloadUrl || '';
    state.admin.keepExistingUploadedImage = Boolean(c.hasUploadedImage);
    state.admin.keepExistingUploadedBrochure = Boolean(c.hasUploadedBrochure || c.brochureDownloadUrl);
    $('#cfImageUrl').value = (c.hasUploadedImage && !c.brochureDownloadUrl) ? '' : (c.imageUrl || '');
    $('#cfImagePreview').src = getCollegeImageSrc(c);

    if (c.brochureDownloadUrl || c.hasUploadedBrochure) {
      $('#cfBrochureStatus').innerHTML = `<strong style="color:var(--emerald-600);">Current uploaded brochure:</strong> ${escapeHtml(c.brochureFileName || 'Brochure.pdf')} (upload a new file to replace)`;
    }

    $('#feeRowsContainer').innerHTML = '';
    if (Array.isArray(c.feeStructure) && c.feeStructure.length > 0) {
      c.feeStructure.forEach((r) => addFeeRowInput(r));
    } else {
      addFeeRowInput();
    }

    $('#collegeFormCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function saveCollegeFromForm(e) {
    e.preventDefault();
    const saveBtn = $('#saveCollegeBtn');
    const prevBtnText = saveBtn.textContent;
    saveBtn.disabled = true;

    const editId = $('#editCollegeId').value.trim();
    const id = editId || `clg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const existing = editId ? state.colleges.find((c) => c.id === editId) : null;

    const feeRows = $$('#feeRowsContainer .fee-row-builder')
      .map((rowEl) => ({
        program: rowEl.querySelector('.fee-row-program').value.trim(),
        duration: rowEl.querySelector('.fee-row-duration').value.trim() || '—',
        tuition: rowEl.querySelector('.fee-row-tuition').value.trim() || '—',
        hostel: rowEl.querySelector('.fee-row-hostel').value.trim() || 'Optional'
      }))
      .filter((r) => r.program.length > 0);

    const courses = $('#cfCourses').value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const highlights = $('#cfHighlights').value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    let hasUploadedImage = state.admin.keepExistingUploadedImage;
    let imageUrl = $('#cfImageUrl').value.trim() || state.admin.selectedPresetUrl || state.admin.existingImageUrl || 'assets/hero-campus.jpg';
    let hasUploadedBrochure = state.admin.keepExistingUploadedBrochure;
    let brochureDownloadUrl = state.admin.existingBrochureUrl || existing?.brochureDownloadUrl || '';
    let brochureFileName = existing?.brochureFileName || `${sanitizeFileName($('#cfName').value.trim())}_Fee_Brochure.pdf`;

    try {
      // Upload Campus Image
      if (state.admin.uploadedImageFile) {
        if (isCloudLive()) {
          saveBtn.textContent = 'Uploading image to cloud...';
          const imgRes = await Cloud.uploadCollegeFile(id, state.admin.uploadedImageFile, 'image');
          imageUrl = imgRes.downloadUrl;
          hasUploadedImage = false;
        } else {
          await Store.saveFileBlob(`img_${id}`, state.admin.uploadedImageFile, {
            name: state.admin.uploadedImageFile.name,
            type: state.admin.uploadedImageFile.type
          });
          if (state.imageObjectUrls[id]) URL.revokeObjectURL(state.imageObjectUrls[id]);
          state.imageObjectUrls[id] = URL.createObjectURL(state.admin.uploadedImageFile);
          hasUploadedImage = true;
        }
      } else if ($('#cfImageUrl').value.trim()) {
        hasUploadedImage = false;
      }

      // Upload Fee Brochure PDF
      if (state.admin.uploadedBrochureFile) {
        if (isCloudLive()) {
          saveBtn.textContent = 'Uploading fee brochure PDF...';
          const brRes = await Cloud.uploadCollegeFile(id, state.admin.uploadedBrochureFile, 'brochure');
          brochureDownloadUrl = brRes.downloadUrl;
          brochureFileName = brRes.fileName;
          hasUploadedBrochure = true;
        } else {
          await Store.saveFileBlob(`brochure_${id}`, state.admin.uploadedBrochureFile, {
            name: state.admin.uploadedBrochureFile.name,
            type: state.admin.uploadedBrochureFile.type
          });
          hasUploadedBrochure = true;
          brochureFileName = state.admin.uploadedBrochureFile.name;
        }
      }

      const collegeObj = {
        id,
        name: $('#cfName').value.trim(),
        city: $('#cfCity').value,
        stream: $('#cfStream').value,
        secondaryStreams: existing?.secondaryStreams || [],
        feeLabel: $('#cfFeeLabel').value.trim(),
        feeMin: Number($('#cfFeeMin').value) || 0,
        feeMax: Number($('#cfFeeMax').value) || Number($('#cfFeeMin').value) || 0,
        accreditation: $('#cfAccreditation').value.trim() || 'Approved Institute',
        address: $('#cfAddress').value.trim() || `${$('#cfCity').value}, Delhi NCR`,
        avgPackage: $('#cfAvgPkg').value.trim() || 'On Request',
        highestPackage: $('#cfHighPkg').value.trim() || 'On Request',
        rating: Math.min(5, Math.max(1, Number($('#cfRating').value) || 4.5)),
        established: Number($('#cfEst').value) || '',
        courses,
        description: $('#cfDescription').value.trim(),
        highlights,
        recruiters: existing?.recruiters || [],
        feeStructure: feeRows,
        imageUrl,
        hasUploadedImage,
        hasUploadedBrochure,
        brochureDownloadUrl,
        brochureFileName
      };

      if (isCloudLive()) {
        saveBtn.textContent = 'Saving to Firestore...';
        await Cloud.saveCollege(collegeObj);
      }

      if (editId) {
        const idx = state.colleges.findIndex((c) => c.id === editId);
        if (idx >= 0) state.colleges[idx] = collegeObj;
      } else {
        state.colleges.unshift(collegeObj);
      }

      if (!isCloudLive()) {
        Store.saveColleges(state.colleges);
      }

      $('#collegeFormCard').classList.add('hidden');
      resetCollegeForm();
      renderStreams();
      renderColleges();
      await renderAdminDashboard();
      showToast(`${editId ? 'Updated' : 'Published'} "${collegeObj.name}"${isCloudLive() ? ' to live cloud' : ''}!`, 'success');
    } catch (err) {
      showToast(`Save failed: ${err.message || 'Check Firebase permissions.'}`, 'error', 5500);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = prevBtnText;
    }
  }

  async function deleteCollege(id) {
    const c = state.colleges.find((item) => item.id === id);
    if (!c) return;
    if (!window.confirm(`Delete "${c.name}" from Edubridge NCR?`)) return;

    try {
      if (isCloudLive()) {
        await Cloud.deleteCollege(id);
      } else {
        await Store.deleteFileRecord(`img_${id}`);
        await Store.deleteFileRecord(`brochure_${id}`);
      }

      state.colleges = state.colleges.filter((item) => item.id !== id);
      if (!isCloudLive()) Store.saveColleges(state.colleges);
      if (state.imageObjectUrls[id]) {
        URL.revokeObjectURL(state.imageObjectUrls[id]);
        delete state.imageObjectUrls[id];
      }
      renderStreams();
      renderColleges();
      await renderAdminDashboard();
      showToast(`Deleted "${c.name}".`, 'info');
    } catch (err) {
      showToast(`Delete failed: ${err.message}`, 'error');
    }
  }

  function renderAdminLeadsTable() {
    const q = ($('#adminLeadSearch').value || '').trim().toLowerCase();
    const streamF = $('#adminLeadStreamFilter').value || 'all';

    const filtered = state.leads.filter((l) => {
      if (streamF !== 'all' && l.stream !== streamF) return false;
      if (q) {
        const hay = `${l.name} ${l.mobile} ${l.email} ${l.city} ${(l.courses || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const tbody = $('#adminLeadsTableBody');
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:30px;">No student leads captured yet. When students verify their OTP &amp; pick their stream, they appear here automatically!</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((l) => {
      const streamObj = getStreamObj(l.stream);
      const budgetObj = BUDGETS.find((b) => b.value === l.budget);
      const dlCount = (l.downloads || []).length;
      const dlTitles = (l.downloads || []).map((d) => d.collegeName).join(', ');
      return `
        <tr>
          <td><strong style="color:var(--navy-900);">${escapeHtml(l.name)}</strong></td>
          <td>
            <div style="font-family:var(--font-mono);font-size:0.82rem;">+91 ${escapeHtml(l.mobile)}</div>
            ${l.verified ? `<span class="badge badge-emerald" style="padding:2px 7px;font-size:0.65rem;margin-top:3px;">OTP Verified</span>` : ''}
          </td>
          <td style="font-size:0.82rem;">${escapeHtml(l.email)}</td>
          <td>
            <span class="badge badge-blue">${escapeHtml(streamObj.shortName)}</span>
            <div style="font-size:0.74rem;color:var(--text-muted);margin-top:4px;max-width:200px;">${escapeHtml((l.courses || []).join(', '))}</div>
          </td>
          <td style="font-size:0.8rem;">
            <div><strong>${escapeHtml(l.city || 'NCR')}</strong></div>
            <div style="color:var(--text-muted);font-size:0.74rem;">${escapeHtml(budgetObj ? budgetObj.label : 'Any Budget')}</div>
          </td>
          <td>
            ${dlCount > 0
              ? `<span class="badge badge-gold" title="${escapeHtml(dlTitles)}">${dlCount} downloaded</span>`
              : `<span style="font-size:0.78rem;color:var(--text-muted);">None yet</span>`}
          </td>
          <td style="font-size:0.78rem;white-space:nowrap;">${formatDateShort(l.createdAt)}</td>
          <td>
            <button type="button" class="btn btn-danger btn-sm" data-delete-lead="${l.id}">Delete</button>
          </td>
        </tr>
      `;
    }).join('');

    $$('[data-delete-lead]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const lid = btn.dataset.deleteLead;
        try {
          if (isCloudLive()) {
            await Cloud.deleteLead(lid);
          }
          state.leads = state.leads.filter((item) => item.id !== lid);
          if (!isCloudLive()) Store.saveLeads(state.leads);
          await renderAdminDashboard();
          showToast('Lead removed.', 'info');
        } catch (err) {
          showToast(`Could not delete lead: ${err.message}`, 'error');
        }
      });
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  function dataUrlToFile(dataUrl, fileName, fallbackType) {
    const parts = String(dataUrl || '').split(',');
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : (fallbackType || 'application/octet-stream');
    const binary = atob(parts[1] || '');
    const arr = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      arr[i] = binary.charCodeAt(i);
    }
    return new File([arr], fileName || 'file', { type: mime });
  }

  async function exportCollegesBackup() {
    const btn = $('#exportCollegesBackupBtn');
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Exporting...';
    try {
      const items = [];
      for (const c of state.colleges) {
        const clone = { ...c };
        if (c.hasUploadedImage) {
          const imgRec = await Store.getFileRecord(`img_${c.id}`);
          if (imgRec && imgRec.blob) {
            clone._embeddedImage = {
              name: imgRec.name || `${sanitizeFileName(c.name)}.jpg`,
              type: imgRec.type || imgRec.blob.type || 'image/jpeg',
              dataUrl: await blobToDataUrl(imgRec.blob)
            };
          }
        }
        if (c.hasUploadedBrochure && !c.brochureDownloadUrl) {
          const brRec = await Store.getFileRecord(`brochure_${c.id}`);
          if (brRec && brRec.blob) {
            clone._embeddedBrochure = {
              name: brRec.name || c.brochureFileName || `${sanitizeFileName(c.name)}_Fee_Brochure.pdf`,
              type: brRec.type || brRec.blob.type || 'application/pdf',
              dataUrl: await blobToDataUrl(brRec.blob)
            };
          }
        }
        items.push(clone);
      }

      const payload = {
        app: 'Edubridge NCR',
        version: 1,
        exportedAt: new Date().toISOString(),
        collegeCount: items.length,
        colleges: items
      };
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      const fileName = `Edubridge_NCR_Colleges_Backup_${new Date().toISOString().slice(0, 10)}.json`;
      triggerBlobDownload(blob, fileName);
      showToast(`Backup saved (${items.length} colleges + uploaded images/PDFs)!`, 'success', 4500);
    } catch (err) {
      showToast(`Backup export failed: ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }

  async function importCollegesBackup(file) {
    if (!file) return;
    const btn = $('#importCollegesBackupBtn');
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Importing...';
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.colleges) ? parsed.colleges : null);
      if (!list || list.length === 0) {
        throw new Error('Invalid backup file — no colleges found.');
      }

      const restored = [];
      for (const raw of list) {
        const c = { ...raw };
        const embImg = c._embeddedImage;
        const embBr = c._embeddedBrochure;
        delete c._embeddedImage;
        delete c._embeddedBrochure;

        if (!c.id) c.id = `clg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

        if (embImg && embImg.dataUrl) {
          const imgFile = dataUrlToFile(embImg.dataUrl, embImg.name, embImg.type);
          if (isCloudLive()) {
            const uploaded = await Cloud.uploadCollegeFile(c.id, imgFile, 'image');
            c.imageUrl = uploaded.downloadUrl;
            c.hasUploadedImage = false;
          } else {
            await Store.saveFileBlob(`img_${c.id}`, imgFile, { name: imgFile.name, type: imgFile.type });
            if (state.imageObjectUrls[c.id]) URL.revokeObjectURL(state.imageObjectUrls[c.id]);
            state.imageObjectUrls[c.id] = URL.createObjectURL(imgFile);
            c.hasUploadedImage = true;
          }
        }

        if (embBr && embBr.dataUrl) {
          const brFile = dataUrlToFile(embBr.dataUrl, embBr.name, embBr.type);
          if (isCloudLive()) {
            const uploaded = await Cloud.uploadCollegeFile(c.id, brFile, 'brochure');
            c.brochureDownloadUrl = uploaded.downloadUrl;
            c.brochureFileName = uploaded.fileName;
            c.hasUploadedBrochure = true;
          } else {
            await Store.saveFileBlob(`brochure_${c.id}`, brFile, { name: brFile.name, type: brFile.type });
            c.hasUploadedBrochure = true;
            c.brochureFileName = brFile.name;
          }
        }

        if (isCloudLive()) {
          await Cloud.saveCollege(c);
        }
        restored.push(c);
      }

      state.colleges = restored;
      if (!isCloudLive()) {
        Store.saveColleges(restored);
      }
      renderStreams();
      renderColleges();
      await renderAdminDashboard();
      showToast(`Imported ${restored.length} colleges${isCloudLive() ? ' directly into Firebase Cloud!' : ' successfully!'}`, 'success', 5000);
    } catch (err) {
      showToast(`Import failed: ${err.message}`, 'error', 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
      $('#importCollegesFileInput').value = '';
    }
  }

  function exportLeadsCsv() {
    if (state.leads.length === 0) {
      showToast('No leads to export yet.', 'warning');
      return;
    }
    const headers = ['Name', 'Mobile', 'OTP Verified', 'Email', 'Education Stream', 'Selected Courses', 'Preferred City', 'Budget', 'Alert Fees', 'Alert Scholarships', 'Alert Deadlines', 'Brochures Downloaded', 'Captured At'];
    const csvCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const rows = state.leads.map((l) => [
      l.name,
      `+91 ${l.mobile}`,
      l.verified ? 'Yes' : 'No',
      l.email,
      getStreamObj(l.stream)?.name || l.stream,
      (l.courses || []).join(' | '),
      l.city || 'Anywhere in NCR',
      BUDGETS.find((b) => b.value === l.budget)?.label || l.budget,
      l.alerts?.fees ? 'Yes' : 'No',
      l.alerts?.scholarships ? 'Yes' : 'No',
      l.alerts?.deadlines ? 'Yes' : 'No',
      (l.downloads || []).map((d) => d.collegeName).join(' | '),
      l.createdAt
    ].map(csvCell).join(','));

    const csv = [headers.map(csvCell).join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    triggerBlobDownload(blob, `Edubridge_NCR_Leads_${new Date().toISOString().slice(0, 10)}.csv`);
    showToast(`Exported ${state.leads.length} lead(s) to CSV!`, 'success');
  }

  /* --------------------------------------------------------------------------
     Event Binding & Initialization
     -------------------------------------------------------------------------- */
  function bindEvents() {
    // Modal close buttons & backdrop click
    $$('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    $$('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const openModals = $$('.modal-backdrop').filter((m) => !m.classList.contains('hidden'));
        if (openModals.length) closeModal(openModals[openModals.length - 1].id);
      }
    });

    // Hero Search
    $('#heroSearchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      state.filters.search = $('#heroSearchInput').value;
      $('#searchInput').value = state.filters.search;
      renderColleges();
      document.getElementById('colleges').scrollIntoView({ behavior: 'smooth' });
    });

    // Quick Stream & City Links
    $$('[data-quick-stream]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        state.filters.stream = el.dataset.quickStream;
        $('#streamFilter').value = state.filters.stream;
        renderStreams();
        renderColleges();
        document.getElementById('colleges').scrollIntoView({ behavior: 'smooth' });
      });
    });
    $$('[data-quick-city]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        state.filters.city = el.dataset.quickCity;
        $('#cityFilter').value = state.filters.city;
        renderColleges();
        document.getElementById('colleges').scrollIntoView({ behavior: 'smooth' });
      });
    });

    $('#resetStreamBtn').addEventListener('click', () => {
      state.filters.stream = 'all';
      $('#streamFilter').value = 'all';
      renderStreams();
      renderColleges();
    });

    // Filter controls
    $('#searchInput').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      renderColleges();
    });
    $('#streamFilter').addEventListener('change', (e) => {
      state.filters.stream = e.target.value;
      renderStreams();
      renderColleges();
    });
    $('#cityFilter').addEventListener('change', (e) => {
      state.filters.city = e.target.value;
      renderColleges();
    });
    $('#budgetFilter').addEventListener('change', (e) => {
      state.filters.budget = e.target.value;
      renderColleges();
    });
    $('#sortSelect').addEventListener('change', (e) => {
      state.filters.sort = e.target.value;
      renderColleges();
    });

    // Lead Modal trigger & OTP controls
    $('#openPreferencesBtn').addEventListener('click', () => {
      openLeadModal(state.student && state.student.verified ? 2 : 1);
    });
    $('#sendOtpBtn').addEventListener('click', generateAndSendOtp);
    $('#resendOtpBtn').addEventListener('click', generateAndSendOtp);
    $('#verifyOtpBtn').addEventListener('click', verifyEnteredOtp);
    $('#autoFillOtpBtn').addEventListener('click', () => {
      if (!state.leadFlow.otpCode) return;
      const digits = $$('#otpBoxes .otp-digit');
      state.leadFlow.otpCode.split('').forEach((ch, i) => {
        if (digits[i]) digits[i].value = ch;
      });
      verifyEnteredOtp();
    });
    $('#leadMobile').addEventListener('input', () => {
      const val = $('#leadMobile').value.replace(/\D/g, '').slice(0, 10);
      $('#leadMobile').value = val;
      if (state.leadFlow.otpVerified && val !== state.leadFlow.verifiedMobile) {
        state.leadFlow.otpVerified = false;
        $('#otpVerifiedBadge').classList.add('hidden');
        $('#sendOtpBtn').textContent = 'Send OTP';
      }
    });
    setupOtpInputs();

    $('#toStep2Btn').addEventListener('click', () => {
      const name = $('#leadName').value.trim();
      const mobile = $('#leadMobile').value.replace(/\D/g, '');
      const email = $('#leadEmail').value.trim();
      let valid = true;

      if (name.length < 2) {
        setFieldError('errLeadName', 'Please enter your full name.');
        valid = false;
      } else {
        setFieldError('errLeadName', '');
      }

      if (!isValidIndianMobile(mobile)) {
        setFieldError('errLeadMobile', 'Please enter a valid, real 10-digit Indian mobile number.');
        valid = false;
      } else if (!state.leadFlow.otpVerified) {
        setFieldError('errLeadMobile', 'Please verify your mobile number via OTP to proceed.');
        valid = false;
      } else {
        setFieldError('errLeadMobile', '');
      }

      if (!isValidRealEmail(email)) {
        setFieldError('errLeadEmail', 'Please enter a valid, real email address (fake/test emails are not allowed).');
        valid = false;
      } else {
        setFieldError('errLeadEmail', '');
      }

      if (valid) goToLeadStep(2);
    });

    $('#backToStep1Btn').addEventListener('click', () => goToLeadStep(1));
    $('#studentLogoutModalBtn').addEventListener('click', logoutStudent);
    $('#submitLeadBtn').addEventListener('click', finalizeLeadSubmission);

    // Owner Login View Helpers
    function showOwnerView(view /* 'login' | '2fa' | 'recovery' */) {
      $('#ownerLoginForm').classList.toggle('hidden', view !== 'login');
      $('#owner2faPanel').classList.toggle('hidden', view !== '2fa');
      $('#ownerRecoveryPanel').classList.toggle('hidden', view !== 'recovery');
      setFieldError('errAdminLogin', '');
      setFieldError('errOwner2fa', '');
      setFieldError('errOwnerRecovery', '');
      setFieldError('errRecoveryOtp', '');
      setFieldError('errRecoveryReset', '');
      if (view === 'login') renderOwnerLockoutState();
    }

    function renderOwnerLockoutState() {
      const lock = Store.getAdminLockout();
      const banner = $('#ownerLockoutBanner');
      const submitBtn = $('#adminLoginSubmitBtn');
      clearInterval(state.ownerSecurity.lockoutTimer);

      if (lock.remainingMs > 0) {
        const updateMsg = () => {
          const cur = Store.getAdminLockout();
          if (cur.remainingMs <= 0) {
            clearInterval(state.ownerSecurity.lockoutTimer);
            banner.classList.add('hidden');
            submitBtn.disabled = false;
            submitBtn.textContent = 'Sign In Securely';
            return;
          }
          const sec = Math.ceil(cur.remainingMs / 1000);
          banner.innerHTML = `<div><strong>Security Lock:</strong> Too many failed attempts. Owner Portal locked for <strong>${sec}s</strong>.</div>`;
          banner.classList.remove('hidden');
          submitBtn.disabled = true;
          submitBtn.textContent = `Locked (${sec}s)`;
        };
        updateMsg();
        state.ownerSecurity.lockoutTimer = setInterval(updateMsg, 1000);
      } else {
        banner.classList.add('hidden');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Sign In Securely';
      }
    }

    function setRecoveryMode(mode /* 'username' | 'password' */) {
      state.ownerSecurity.recoveryMode = mode;
      state.ownerSecurity.recoveryOtp = null;
      state.ownerSecurity.recoveryVerified = false;
      const isUser = mode === 'username';
      $('#recModeUsernameBtn').className = `btn btn-sm ${isUser ? 'btn-navy' : 'btn-ghost'}`;
      $('#recModePasswordBtn').className = `btn btn-sm ${!isUser ? 'btn-navy' : 'btn-ghost'}`;
      $('#recoveryOtpBlock').classList.add('hidden');
      $('#recoveryUsernameResult').classList.add('hidden');
      $('#recoveryNewPasswordBlock').classList.add('hidden');
      $('#recoveryOtpInput').value = '';
      setFieldError('errOwnerRecovery', '');

      if (isCloudLive()) {
        if (isUser) {
          $('#recoveryModeHint').innerHTML = 'In Live Cloud Mode, your login username is your <strong>registered Firebase Owner Email</strong> (check your Firebase Console → Authentication → Users if forgotten).';
          $('#sendRecoveryCodeBtn').textContent = 'Show Registered Email Hint';
        } else {
          $('#recoveryModeHint').innerHTML = 'Enter your <strong>registered Owner Email</strong> to receive a secure Firebase password reset link.';
          $('#sendRecoveryCodeBtn').textContent = 'Send Password Reset Email';
        }
      } else {
        $('#recoveryModeHint').innerHTML = isUser
          ? 'Enter your exact registered <strong>Owner Email</strong> or <strong>10-digit Mobile</strong> to verify ownership and recover your username.'
          : 'Enter your exact registered <strong>Owner Email</strong> or <strong>10-digit Mobile</strong> to verify ownership and reset your password.';
        $('#sendRecoveryCodeBtn').textContent = 'Verify Owner & Send OTP';
      }
    }

    // Owner Portal Login & Recovery
    $('#openOwnerPortalBtn').addEventListener('click', async () => {
      showOwnerView('login');
      await openOwnerPortal();
    });

    $('#openOwnerRecoveryBtn').addEventListener('click', () => {
      setRecoveryMode('username');
      showOwnerView('recovery');
    });
    $('#backToOwnerLoginBtn').addEventListener('click', () => showOwnerView('login'));
    $('#recModeUsernameBtn').addEventListener('click', () => setRecoveryMode('username'));
    $('#recModePasswordBtn').addEventListener('click', () => setRecoveryMode('password'));

    $('#sendRecoveryCodeBtn').addEventListener('click', async () => {
      const raw = $('#recoveryContactInput').value.trim();
      setFieldError('errOwnerRecovery', '');
      $('#recoveryUsernameResult').classList.add('hidden');
      $('#recoveryOtpBlock').classList.add('hidden');
      $('#recoveryNewPasswordBlock').classList.add('hidden');

      if (!raw) {
        setFieldError('errOwnerRecovery', 'Please enter your registered Owner Email or 10-digit Mobile number.');
        return;
      }

      if (isCloudLive()) {
        if (state.ownerSecurity.recoveryMode === 'username') {
          $('#recoveryUsernameResult').innerHTML = 'In Firebase Live Mode, sign in using your authorized <strong>Owner Email</strong> listed in Firebase Console → Authentication → Users.';
          $('#recoveryUsernameResult').classList.remove('hidden');
          return;
        }
        if (!isValidRealEmail(raw)) {
          setFieldError('errOwnerRecovery', 'Please enter a valid registered Owner Email address.');
          return;
        }
        try {
          await Cloud.sendAdminPasswordReset(raw);
          showToast(`Password reset link sent to ${raw} (if registered as Owner).`, 'success', 5500);
          $('#recoveryUsernameResult').innerHTML = `Password reset email requested for <strong>${escapeHtml(raw)}</strong>. Please check your inbox and spam folder.`;
          $('#recoveryUsernameResult').classList.remove('hidden');
        } catch (err) {
          setFieldError('errOwnerRecovery', err.message || 'Could not send reset email.');
        }
        return;
      }

      // Local Mode: Strictly verify EXACT registered Owner Email or Owner Mobile ONLY
      const creds = Store.getAdminCreds();
      const lower = raw.toLowerCase();
      const digits = raw.replace(/\D/g, '');
      const matchesEmail = lower.includes('@') && isValidRealEmail(lower) && lower === creds.email.toLowerCase();
      const matchesMobile = !lower.includes('@') && isValidIndianMobile(digits) && digits === creds.mobile;

      if (!matchesEmail && !matchesMobile) {
        setFieldError('errOwnerRecovery', 'Access denied: this email/mobile does NOT match the registered Edubridge NCR owner.');
        return;
      }

      const code = String(Math.floor(100000 + Math.random() * 900000));
      state.ownerSecurity.recoveryOtp = code;
      state.ownerSecurity.recoveryVerified = false;
      $('#recoveryDemoOtp').textContent = code;
      $('#recoveryDemoAlert').classList.remove('hidden');
      $('#recoveryOtpBlock').classList.remove('hidden');
      $('#recoveryOtpInput').value = '';
      showToast(`Owner verified! Local recovery OTP sent to ${matchesMobile ? maskPhone(creds.mobile) : creds.email}: ${code}`, 'info', 6000);
    });

    $('#verifyRecoveryOtpBtn').addEventListener('click', () => {
      const entered = $('#recoveryOtpInput').value.trim();
      if (entered.length !== 6 || entered !== state.ownerSecurity.recoveryOtp) {
        setFieldError('errRecoveryOtp', 'Incorrect 6-digit OTP. Please try again.');
        return;
      }
      setFieldError('errRecoveryOtp', '');
      state.ownerSecurity.recoveryVerified = true;
      $('#recoveryOtpBlock').classList.add('hidden');
      const creds = Store.getAdminCreds();

      if (state.ownerSecurity.recoveryMode === 'username') {
        $('#recoveryUsernameResult').innerHTML = `
          <strong>Verified Owner Account Found:</strong><br>
          Username: <code style="font-weight:700;font-size:0.95rem;">${escapeHtml(creds.username)}</code><br>
          Email: <strong>${escapeHtml(creds.email)}</strong><br>
          Mobile: <strong>${escapeHtml(maskPhone(creds.mobile))}</strong>
        `;
        $('#recoveryUsernameResult').classList.remove('hidden');
      } else {
        $('#recoveryNewPasswordBlock').classList.remove('hidden');
      }
    });

    $('#confirmRecoveryResetBtn').addEventListener('click', () => {
      if (!state.ownerSecurity.recoveryVerified) return;
      const np = $('#recoveryNewPass').value;
      const cp = $('#recoveryConfirmPass').value;
      if (np.length < 6) {
        setFieldError('errRecoveryReset', 'New password must be at least 6 characters long.');
        return;
      }
      if (np !== cp) {
        setFieldError('errRecoveryReset', 'Passwords do not match.');
        return;
      }
      setFieldError('errRecoveryReset', '');
      const creds = Store.getAdminCreds();
      Store.saveAdminCreds({ ...creds, password: np });
      Store.clearAdminLockout();
      $('#recoveryNewPass').value = '';
      $('#recoveryConfirmPass').value = '';
      showOwnerView('login');
      showToast('Owner password reset successfully! Please sign in with your new password.', 'success', 5000);
    });

    $('#cancelOwner2faBtn').addEventListener('click', () => {
      state.ownerSecurity.pending2faOtp = null;
      showOwnerView('login');
    });

    $('#verifyOwner2faBtn').addEventListener('click', async () => {
      const entered = $('#owner2faInput').value.trim();
      if (!state.ownerSecurity.pending2faOtp || entered !== state.ownerSecurity.pending2faOtp) {
        setFieldError('errOwner2fa', 'Invalid 6-digit Owner OTP.');
        return;
      }
      state.ownerSecurity.pending2faOtp = null;
      Store.clearAdminLockout();
      Store.setAdminLoggedIn(true);
      closeModal('ownerLoginModal');
      await renderAdminDashboard();
      openModal('ownerDashboardModal');
      showToast('2-Step Owner verification complete. Welcome!', 'success');
    });

    $('#ownerLoginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const lock = Store.getAdminLockout();
      if (lock.remainingMs > 0) {
        renderOwnerLockoutState();
        return;
      }

      const identifier = $('#adminUsername').value.trim();
      const p = $('#adminPassword').value;
      const submitBtn = $('#adminLoginSubmitBtn');

      if (isCloudLive()) {
        if (!isValidRealEmail(identifier)) {
          setFieldError('errAdminLogin', 'Enter your valid, authorized Owner Email address.');
          return;
        }
        submitBtn.disabled = true;
        submitBtn.textContent = 'Verifying Owner...';
        setFieldError('errAdminLogin', '');
        try {
          await Cloud.signInAdmin(identifier, p);
          Store.clearAdminLockout();
          closeModal('ownerLoginModal');
          await renderAdminDashboard();
          openModal('ownerDashboardModal');
          showToast('Signed in securely as Authorized Owner!', 'success');
        } catch (err) {
          const fail = Store.recordAdminFailedAttempt();
          renderOwnerLockoutState();
          let msg = err.message || 'Access denied. Invalid owner email or password.';
          if (err.code === 'auth/invalid-credential' || err.code === 'auth/wrong-password' || err.code === 'auth/user-not-found') {
            msg = `Invalid owner email or password. (${fail.remainingAttempts} attempt(s) left before lock.)`;
          }
          setFieldError('errAdminLogin', msg);
        } finally {
          if (Store.getAdminLockout().remainingMs <= 0) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Sign In Securely';
          }
        }
        return;
      }

      // Local Mode: STRICTLY verify registered Owner Email, Owner Mobile (+91), or Username + Password
      const creds = Store.getAdminCreds();
      const lower = identifier.toLowerCase();
      const digits = identifier.replace(/\D/g, '');
      const isEmailAttempt = lower.includes('@');
      const isPhoneAttempt = /^\+?\d[\d\s-]{8,}$/.test(identifier);

      if (isEmailAttempt && !isValidRealEmail(lower)) {
        setFieldError('errAdminLogin', 'Invalid email format. Please enter the registered owner email.');
        return;
      }
      if (isPhoneAttempt && !isValidIndianMobile(digits.slice(-10))) {
        setFieldError('errAdminLogin', 'Invalid mobile number format. Please enter the registered 10-digit owner mobile.');
        return;
      }

      const validId =
        lower === creds.username.toLowerCase() ||
        (isEmailAttempt && lower === creds.email.toLowerCase()) ||
        (isPhoneAttempt && digits.slice(-10) === creds.mobile);

      if (validId && p === creds.password) {
        if (creds.requireOwnerOtp) {
          const code = String(Math.floor(100000 + Math.random() * 900000));
          state.ownerSecurity.pending2faOtp = code;
          $('#owner2faHint').textContent = `Enter the 6-digit OTP sent to ${maskPhone(creds.mobile)}.`;
          $('#owner2faDemoCode').textContent = code;
          $('#owner2faDemoBox').classList.remove('hidden');
          $('#owner2faInput').value = '';
          showOwnerView('2fa');
          showToast(`Owner 2FA OTP sent to ${maskPhone(creds.mobile)}: ${code}`, 'info', 6000);
          return;
        }
        Store.clearAdminLockout();
        Store.setAdminLoggedIn(true);
        closeModal('ownerLoginModal');
        await renderAdminDashboard();
        openModal('ownerDashboardModal');
        showToast('Signed in to Edubridge NCR Owner Console.', 'success');
      } else {
        const fail = Store.recordAdminFailedAttempt();
        renderOwnerLockoutState();
        setFieldError(
          'errAdminLogin',
          `Access denied. Only the authorized owner can sign in. (${fail.remainingAttempts} attempt(s) left before 60s lock.)`
        );
      }
    });

    $('#adminLogoutBtn').addEventListener('click', async () => {
      if (isCloudLive()) {
        await Cloud.signOutAdmin();
      } else {
        Store.setAdminLoggedIn(false);
      }
      $('#changePasswordCard').classList.add('hidden');
      $('#adminPassword').value = '';
      closeModal('ownerDashboardModal');
      showToast('Logged out of Owner Console.', 'info');
    });

    // Owner Security & Recovery Settings Panel
    function populateSecurityForm() {
      const creds = Store.getAdminCreds();
      const live = isCloudLive();
      $('#secUsernameField').classList.toggle('hidden', live);
      $('#secEmailField').classList.toggle('hidden', live);
      $('#secMobileField').classList.toggle('hidden', live);
      $('#sec2faField').classList.toggle('hidden', live);
      $('#newAdminPassword').value = '';
      if (!live) {
        $('#secOwnerUsername').value = creds.username;
        $('#secOwnerEmail').value = creds.email;
        $('#secOwnerMobile').value = creds.mobile;
        $('#secRequireOtpToggle').checked = Boolean(creds.requireOwnerOtp);
      } else {
        const adminUser = Cloud.getCurrentAdminUser();
        $('#securityPanelSubtitle').textContent = `Signed in as ${adminUser?.email || 'Authorized Owner'}. Password updates save directly in Firebase Auth.`;
        $('#securityLiveTip').textContent = 'To restrict Owner Portal access strictly to your account, only list your own UID inside Firestore collection "admins".';
      }
    }

    $('#changeAdminPassBtn').addEventListener('click', () => {
      const card = $('#changePasswordCard');
      if (card.classList.contains('hidden')) {
        populateSecurityForm();
        card.classList.remove('hidden');
      } else {
        card.classList.add('hidden');
      }
    });
    $('#cancelChangePassBtn').addEventListener('click', () => {
      $('#changePasswordCard').classList.add('hidden');
    });
    $('#changePasswordForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const newPw = $('#newAdminPassword').value.trim();

      if (isCloudLive()) {
        if (newPw.length < 6) {
          showToast('Enter a new password of at least 6 characters.', 'warning');
          return;
        }
        try {
          await Cloud.updateAdminPassword(newPw);
          $('#changePasswordForm').reset();
          $('#changePasswordCard').classList.add('hidden');
          showToast('Owner password updated securely in Firebase Auth!', 'success');
        } catch (err) {
          showToast(err.message || 'Please log out and sign in again before changing password.', 'error', 5500);
        }
        return;
      }

      const username = $('#secOwnerUsername').value.trim();
      const email = $('#secOwnerEmail').value.trim().toLowerCase();
      const mobile = $('#secOwnerMobile').value.replace(/\D/g, '').slice(0, 10);
      const requireOwnerOtp = $('#secRequireOtpToggle').checked;

      if (username.length < 3) {
        showToast('Owner username must be at least 3 characters.', 'warning');
        return;
      }
      if (!isValidRealEmail(email)) {
        showToast('Please enter a valid, real registered owner email address.', 'warning');
        return;
      }
      if (!isValidIndianMobile(mobile)) {
        showToast('Please enter a valid, real 10-digit Indian owner mobile number.', 'warning');
        return;
      }
      if (newPw && newPw.length < 6) {
        showToast('New password must be at least 6 characters long.', 'warning');
        return;
      }

      const cur = Store.getAdminCreds();
      Store.saveAdminCreds({
        username,
        email,
        mobile,
        password: newPw || cur.password,
        requireOwnerOtp
      });
      $('#newAdminPassword').value = '';
      $('#changePasswordCard').classList.add('hidden');
      showToast('Owner security & recovery settings saved!', 'success');
    });

    // Live Mode: Sync real saved colleges into empty Firestore
    $('#syncStarterCollegesBtn').addEventListener('click', async () => {
      const btn = $('#syncStarterCollegesBtn');
      btn.disabled = true;
      btn.textContent = 'Syncing...';
      try {
        const count = await Cloud.seedCollegesToCloud(window.SEED_COLLEGES || []);
        await renderAdminDashboard();
        renderStreams();
        renderColleges();
        showToast(`Synced ${count} NCR colleges to Firestore!`, 'success');
      } catch (err) {
        showToast(`Sync failed: ${err.message}`, 'error', 5000);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Sync Colleges to Cloud';
      }
    });

    $$('.admin-tab').forEach((tab) => {
      tab.addEventListener('click', () => switchAdminTab(tab.dataset.adminTab));
    });

    // Owner Add/Edit College Form Controls
    $('#toggleAddCollegeFormBtn').addEventListener('click', () => {
      const card = $('#collegeFormCard');
      if (card.classList.contains('hidden')) {
        resetCollegeForm();
        card.classList.remove('hidden');
      } else {
        card.classList.add('hidden');
      }
    });
    $('#cancelCollegeFormBtn').addEventListener('click', () => $('#collegeFormCard').classList.add('hidden'));
    $('#cancelCollegeFormBtn2').addEventListener('click', () => $('#collegeFormCard').classList.add('hidden'));
    $('#addFeeRowBtn').addEventListener('click', () => addFeeRowInput());
    $('#collegeForm').addEventListener('submit', saveCollegeFromForm);
    $('#adminCollegeSearch').addEventListener('input', renderAdminCollegesTable);

    // Owner Image File / URL / Preset
    $('#cfImageFile').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      state.admin.uploadedImageFile = file;
      const previewUrl = URL.createObjectURL(file);
      $('#cfImagePreview').src = previewUrl;
      $('#cfImageUrl').value = '';
    });
    $('#cfImageUrl').addEventListener('input', (e) => {
      const url = e.target.value.trim();
      if (url) {
        state.admin.uploadedImageFile = null;
        state.admin.keepExistingUploadedImage = false;
        $('#cfImagePreview').src = url;
      }
    });
    $$('#presetImageRow .preset-thumb').forEach((btn) => {
      btn.addEventListener('click', () => {
        const url = btn.dataset.presetUrl;
        state.admin.selectedPresetUrl = url;
        state.admin.uploadedImageFile = null;
        state.admin.keepExistingUploadedImage = false;
        $('#cfImageUrl').value = url;
        $('#cfImagePreview').src = url;
        $$('#presetImageRow .preset-thumb').forEach((t) => t.classList.toggle('active', t === btn));
      });
    });

    // Owner Brochure File Upload
    $('#cfBrochureFile').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      state.admin.uploadedBrochureFile = file;
      const kb = Math.max(1, Math.round(file.size / 1024));
      $('#cfBrochureStatus').innerHTML = `<strong style="color:var(--emerald-600);">Ready to publish:</strong> ${escapeHtml(file.name)} (${kb} KB)`;
    });

    // Owner Leads Filters & CSV Export
    $('#adminLeadSearch').addEventListener('input', renderAdminLeadsTable);
    $('#adminLeadStreamFilter').addEventListener('change', renderAdminLeadsTable);
    $('#exportLeadsCsvBtn').addEventListener('click', exportLeadsCsv);

    // Owner Colleges Full Backup Export / Import
    $('#exportCollegesBackupBtn').addEventListener('click', exportCollegesBackup);
    $('#importCollegesBackupBtn').addEventListener('click', () => {
      $('#importCollegesFileInput').click();
    });
    $('#importCollegesFileInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) importCollegesBackup(file);
    });
  }

  function applyModeUI() {
    const live = isCloudLive();
    const badge = $('#cloudStatusBadge');
    const loginBadge = $('#ownerLoginBadge');
    const userLabel = $('#adminUsernameLabel');
    const userInput = $('#adminUsername');
    const footerNote = $('#footerModeNote');

    if (live) {
      badge.className = 'badge badge-emerald';
      badge.textContent = '● Firebase Cloud Live';
      loginBadge.textContent = '🔒 Authorized Owner Only (Live)';
      userLabel.textContent = 'Registered Owner Email';
      userInput.type = 'email';
      userInput.placeholder = 'owner@edubridgencr.in';
      footerNote.textContent = 'Secured by Firebase Cloud (Auth • Firestore • Storage • Real SMS OTP).';
    } else {
      badge.className = 'badge badge-gold';
      badge.textContent = 'Local Demo Mode';
      loginBadge.textContent = '🔒 Authorized Owner Only';
      userLabel.textContent = 'Owner Email / Mobile / Username';
      userInput.type = 'text';
      userInput.placeholder = 'Registered email, +91 mobile or username';
      footerNote.innerHTML = 'Local Demo Mode — Configure <code>js/firebase-config.js</code> to enable Live Cloud Database, Storage, Admin Auth &amp; Real SMS OTP.';
    }
  }

  async function init() {
    if (Cloud) {
      Cloud.initFirebase();
    }
    applyModeUI();
    populateSelects();

    if (isCloudLive()) {
      try {
        const cloudColleges = await Cloud.fetchColleges();
        state.colleges = Array.isArray(cloudColleges) && cloudColleges.length > 0
          ? cloudColleges
          : [];
      } catch (err) {
        console.warn('[Edubridge] Firestore fetch fallback:', err);
        state.colleges = Store.getColleges();
      }
    } else {
      state.colleges = Store.getColleges();
      state.leads = Store.getLeads();
      await hydrateUploadedImages();
    }

    state.student = Store.getStudentSession();

    renderHeaderStudent();
    renderStreams();
    renderRecommendationBanner();
    renderColleges();
    bindEvents();

    // Auto-launch the 2-step Lead Generation funnel when a new student opens the website
    if (!state.student || !state.student.verified || !state.student.stream) {
      setTimeout(() => {
        openLeadModal(1);
      }, 450);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
