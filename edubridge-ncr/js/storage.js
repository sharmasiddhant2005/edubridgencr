/**
 * Edubridge NCR - Persistence Layer (localStorage + IndexedDB for binary PDF/image uploads)
 * Also includes a zero-dependency pure JS PDF generator for college fee brochures.
 */

(function () {
  const KEYS = {
    colleges: 'edubridge_ncr_colleges_v3',
    leads: 'edubridge_ncr_leads_v1',
    studentSession: 'edubridge_ncr_student_session_v1',
    adminSession: 'edubridge_ncr_admin_session_v1',
    adminCreds: 'edubridge_ncr_admin_creds_v1'
  };

  const DB_NAME = 'EdubridgeNCR_FilesDB';
  const DB_VERSION = 1;
  const STORE_FILES = 'files';

  function openFilesDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_FILES)) {
          db.createObjectStore(STORE_FILES, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function saveFileBlob(key, blob, meta = {}) {
    const db = await openFilesDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_FILES, 'readwrite');
      tx.objectStore(STORE_FILES).put({
        key,
        blob,
        name: meta.name || 'file',
        type: meta.type || blob.type || 'application/octet-stream',
        size: blob.size || 0,
        updatedAt: Date.now()
      });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getFileRecord(key) {
    try {
      const db = await openFilesDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_FILES, 'readonly');
        const req = tx.objectStore(STORE_FILES).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  async function deleteFileRecord(key) {
    try {
      const db = await openFilesDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_FILES, 'readwrite');
        tx.objectStore(STORE_FILES).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      return false;
    }
  }

  function safeParse(raw, fallback) {
    try {
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function getColleges() {
    const stored = safeParse(localStorage.getItem(KEYS.colleges), null);
    if (!Array.isArray(stored) || stored.length === 0) {
      const seeded = JSON.parse(JSON.stringify(window.SEED_COLLEGES || []));
      localStorage.setItem(KEYS.colleges, JSON.stringify(seeded));
      return seeded;
    }
    return stored;
  }

  function saveColleges(colleges) {
    localStorage.setItem(KEYS.colleges, JSON.stringify(colleges));
  }

  function getLeads() {
    const stored = safeParse(localStorage.getItem(KEYS.leads), null);
    return Array.isArray(stored) ? stored : [];
  }

  function saveLeads(leads) {
    localStorage.setItem(KEYS.leads, JSON.stringify(leads));
  }

  function addOrUpdateLead(lead) {
    const leads = getLeads();
    const idx = leads.findIndex((item) => item.id === lead.id);
    if (idx >= 0) {
      leads[idx] = { ...leads[idx], ...lead, updatedAt: new Date().toISOString() };
    } else {
      leads.unshift({ ...lead, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    }
    saveLeads(leads);
    return idx >= 0 ? leads[idx] : leads[0];
  }

  function recordBrochureDownload(leadId, collegeName, fileName) {
    if (!leadId) return;
    const leads = getLeads();
    const idx = leads.findIndex((l) => l.id === leadId);
    if (idx === -1) return;
    const existing = Array.isArray(leads[idx].downloads) ? leads[idx].downloads : [];
    existing.push({
      collegeName,
      fileName,
      downloadedAt: new Date().toISOString()
    });
    leads[idx].downloads = existing;
    leads[idx].updatedAt = new Date().toISOString();
    saveLeads(leads);

    // Keep student session copy updated
    const session = getStudentSession();
    if (session && session.id === leadId) {
      session.downloads = existing;
      saveStudentSession(session);
    }
  }

  function getStudentSession() {
    return safeParse(localStorage.getItem(KEYS.studentSession), null);
  }

  function saveStudentSession(session) {
    if (!session) {
      localStorage.removeItem(KEYS.studentSession);
    } else {
      localStorage.setItem(KEYS.studentSession, JSON.stringify(session));
    }
  }

  function isAdminLoggedIn() {
    return sessionStorage.getItem(KEYS.adminSession) === 'true';
  }

  function setAdminLoggedIn(flag) {
    if (flag) {
      sessionStorage.setItem(KEYS.adminSession, 'true');
    } else {
      sessionStorage.removeItem(KEYS.adminSession);
    }
  }

  const LOCKOUT_KEY = 'edubridge_ncr_admin_lockout_v1';
  const MAX_ADMIN_ATTEMPTS = 5;
  const LOCKOUT_MS = 60 * 1000; // 60 seconds

  function getAdminCreds() {
    const def = window.EDUBRIDGE_CONFIG.defaultAdmin || {};
    const saved = safeParse(localStorage.getItem(KEYS.adminCreds), {});
    return {
      username: saved.username || def.username || 'admin',
      password: saved.password || def.password || 'edubridge123',
      email: (saved.email || def.email || 'edubridgencr@gmail.com').toLowerCase(),
      mobile: String(saved.mobile || def.mobile || '8826154600').replace(/\D/g, '').slice(-10),
      requireOwnerOtp: Boolean(saved.requireOwnerOtp)
    };
  }

  function saveAdminCreds(creds) {
    localStorage.setItem(KEYS.adminCreds, JSON.stringify(creds));
  }

  function getAdminLockout() {
    const data = safeParse(localStorage.getItem(LOCKOUT_KEY), { attempts: 0, lockedUntil: 0 });
    if (data.lockedUntil && Date.now() >= data.lockedUntil) {
      localStorage.removeItem(LOCKOUT_KEY);
      return { attempts: 0, lockedUntil: 0, remainingMs: 0 };
    }
    return {
      attempts: Number(data.attempts) || 0,
      lockedUntil: Number(data.lockedUntil) || 0,
      remainingMs: data.lockedUntil ? Math.max(0, data.lockedUntil - Date.now()) : 0
    };
  }

  function recordAdminFailedAttempt() {
    const current = getAdminLockout();
    const attempts = current.attempts + 1;
    const lockedUntil = attempts >= MAX_ADMIN_ATTEMPTS ? Date.now() + LOCKOUT_MS : 0;
    localStorage.setItem(LOCKOUT_KEY, JSON.stringify({ attempts, lockedUntil }));
    return {
      attempts,
      remainingAttempts: Math.max(0, MAX_ADMIN_ATTEMPTS - attempts),
      lockedUntil,
      remainingMs: lockedUntil ? Math.max(0, lockedUntil - Date.now()) : 0
    };
  }

  function clearAdminLockout() {
    localStorage.removeItem(LOCKOUT_KEY);
  }

  /**
   * Pure JS PDF 1.4 Generator for clean, real downloadable Fee Brochures
   * Zero external libraries required — works completely offline!
   */
  function pdfEscape(str) {
    return String(str || '')
      .replace(/[^\x20-\x7E]/g, (ch) => {
        if (ch === '₹') return 'INR ';
        if (ch === '•') return '-';
        if (ch === '–' || ch === '—') return '-';
        return ' ';
      })
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
  }

  function wrapLines(text, maxChars) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    const words = clean.split(' ');
    const lines = [];
    let current = '';
    for (const w of words) {
      if ((current + ' ' + w).trim().length <= maxChars) {
        current = (current + ' ' + w).trim();
      } else {
        if (current) lines.push(current);
        current = w;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function generateFeeBrochurePDF(college, streamName) {
    const lines = [];
    const addText = (x, y, text, size = 10, font = 'F1', color = '0.1 0.14 0.22') => {
      lines.push(`BT /${font} ${size} Tf ${color} rg 1 0 0 1 ${x} ${y} Tm (${pdfEscape(text)}) Tj ET`);
    };
    const addRect = (x, y, w, h, fillRgb) => {
      lines.push(`${fillRgb} rg ${x} ${y} ${w} ${h} re f`);
    };
    const addLine = (x1, y1, x2, y2, strokeRgb = '0.85 0.87 0.91', lw = 0.7) => {
      lines.push(`${lw} w ${strokeRgb} RG ${x1} ${y1} m ${x2} ${y2} l S`);
    };

    // Page size: A4 = 595 x 842 pt
    // Top Navy Header Banner
    addRect(0, 728, 595, 114, '0.06 0.11 0.20');
    // Subtle Gold Accent Bar
    addRect(0, 722, 595, 6, '0.85 0.47 0.02');

    addText(42, 808, 'EDUBRIDGE NCR  |  OFFICIAL FEE BROCHURE 2026 - 2027', 9.5, 'F2', '0.96 0.76 0.35');
    const titleLines = wrapLines(college.name, 42).slice(0, 2);
    titleLines.forEach((ln, i) => {
      addText(42, 780 - i * 22, ln, 19, 'F2', '1 1 1');
    });
    addText(42, titleLines.length > 1 ? 736 : 746, `${college.city}, Delhi NCR  |  ${college.accreditation || 'Approved Institute'}`, 10, 'F1', '0.82 0.86 0.92');

    // Quick Facts Strip
    addRect(42, 650, 511, 56, '0.96 0.97 0.99');
    addLine(42, 650, 553, 650, '0.82 0.85 0.90', 0.8);
    addLine(42, 706, 553, 706, '0.82 0.85 0.90', 0.8);

    const facts = [
      { label: 'PRIMARY STREAM', value: streamName || college.stream },
      { label: 'ANNUAL FEE RANGE', value: college.feeLabel || 'Contact Desk' },
      { label: 'AVG. PLACEMENT', value: college.avgPackage || 'Available on request' },
      { label: 'ESTABLISHED', value: String(college.established || 'N/A') }
    ];
    facts.forEach((f, i) => {
      const fx = 54 + i * 126;
      addText(fx, 686, f.label, 7.2, 'F2', '0.39 0.45 0.55');
      addText(fx, 667, String(f.value).slice(0, 22), 9.5, 'F2', '0.06 0.11 0.20');
    });

    let y = 624;

    // Address & Overview
    addText(42, y, 'CAMPUS OVERVIEW', 10.5, 'F2', '0.11 0.31 0.85');
    y -= 16;
    const descLines = wrapLines(college.description || 'Leading Delhi NCR higher education institute offering career-focused programs with strong industry ties.', 90).slice(0, 4);
    descLines.forEach((ln) => {
      addText(42, y, ln, 9.8, 'F1', '0.20 0.25 0.33');
      y -= 14;
    });
    addText(42, y - 2, `Address: ${college.address || college.city + ', Delhi NCR'}`, 9, 'F1', '0.35 0.40 0.48');
    y -= 28;

    // Fee Structure Table
    addText(42, y, 'FEE STRUCTURE & PROGRAMS (INDICATIVE)', 10.5, 'F2', '0.11 0.31 0.85');
    y -= 18;
    // Table Header
    addRect(42, y - 6, 511, 22, '0.06 0.11 0.20');
    addText(52, y + 1, 'PROGRAM / COURSE', 8.5, 'F2', '1 1 1');
    addText(265, y + 1, 'DURATION', 8.5, 'F2', '1 1 1');
    addText(340, y + 1, 'TUITION FEE', 8.5, 'F2', '1 1 1');
    addText(450, y + 1, 'HOSTEL FEE', 8.5, 'F2', '1 1 1');
    y -= 26;

    const feeRows = (college.feeStructure && college.feeStructure.length > 0)
      ? college.feeStructure
      : (college.courses || ['Undergraduate / PG Programs']).slice(0, 5).map((c) => ({
          program: c,
          duration: '2 - 4 Years',
          tuition: college.feeLabel || 'As per norms',
          hostel: 'Optional'
        }));

    feeRows.slice(0, 8).forEach((row, idx) => {
      if (idx % 2 === 0) {
        addRect(42, y - 7, 511, 22, '0.97 0.97 0.98');
      }
      addText(52, y, String(row.program || '').slice(0, 38), 9, 'F2', '0.10 0.14 0.22');
      addText(265, y, String(row.duration || '-').slice(0, 14), 8.8, 'F1', '0.25 0.30 0.38');
      addText(340, y, String(row.tuition || '-').slice(0, 20), 8.8, 'F1', '0.10 0.14 0.22');
      addText(450, y, String(row.hostel || '-').slice(0, 18), 8.8, 'F1', '0.25 0.30 0.38');
      addLine(42, y - 7, 553, y - 7, '0.88 0.90 0.93', 0.5);
      y -= 22;
    });

    y -= 16;

    // Key Highlights
    if (y > 210 && Array.isArray(college.highlights) && college.highlights.length > 0) {
      addText(42, y, 'KEY CAMPUS HIGHLIGHTS & SCHOLARSHIPS', 10.5, 'F2', '0.11 0.31 0.85');
      y -= 17;
      college.highlights.slice(0, 5).forEach((h) => {
        const hlLines = wrapLines(`- ${h}`, 88).slice(0, 2);
        hlLines.forEach((ln) => {
          addText(48, y, ln, 9.5, 'F1', '0.20 0.25 0.33');
          y -= 14;
        });
      });
      y -= 10;
    }

    // Top Recruiters
    if (y > 140 && Array.isArray(college.recruiters) && college.recruiters.length > 0) {
      addText(42, y, 'TOP PLACEMENT RECRUITERS', 10.5, 'F2', '0.11 0.31 0.85');
      y -= 16;
      addText(42, y, `${college.recruiters.join('   |   ')}   |   Highest Package: ${college.highestPackage || 'N/A'}`, 9.2, 'F1', '0.20 0.25 0.33');
      y -= 22;
    }

    // Bottom Counselling CTA Box
    addRect(42, 66, 511, 74, '0.93 0.96 1.0');
    addLine(42, 66, 42, 140, '0.11 0.31 0.85', 3);
    addText(58, 122, 'FREE ADMISSION & SCHOLARSHIP COUNSELLING', 10, 'F2', '0.11 0.31 0.85');
    addText(58, 105, 'Need help comparing fees, cutoffs, or applying for up to 30% merit scholarships?', 9.1, 'F1', '0.15 0.20 0.28');
    addText(58, 89, `Call / WhatsApp: ${window.EDUBRIDGE_CONFIG.supportPhone}   |   Email: ${window.EDUBRIDGE_CONFIG.supportEmail}`, 8.1, 'F2', '0.06 0.11 0.20');
    addText(58, 74, `Address: ${window.EDUBRIDGE_CONFIG.officeAddress}   |   Instagram: @${window.EDUBRIDGE_CONFIG.instagramHandle || 'edubridgencr'}`, 7.9, 'F1', '0.25 0.30 0.38');

    // Footer
    addLine(42, 50, 553, 50, '0.85 0.87 0.91', 0.6);
    addText(42, 34, 'Generated by Edubridge NCR Education Consultancy. Fees are indicative and subject to college revisions.', 7.8, 'F1', '0.45 0.50 0.58');

    const stream = lines.join('\n');
    const objs = [];
    const offsets = [];

    let pdf = '%PDF-1.4\n';
    const addObj = (body) => {
      offsets.push(pdf.length);
      const id = offsets.length;
      pdf += `${id} 0 obj\n${body}\nendobj\n`;
      return id;
    };

    addObj('<< /Type /Catalog /Pages 2 0 R >>');
    addObj('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    addObj('<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /MediaBox [0 0 595 842] /Contents 6 0 R >>');
    addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
    addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);

    const xrefPos = pdf.length;
    pdf += `xref\n0 ${offsets.length + 1}\n`;
    pdf += '0000000000 65535 f \n';
    offsets.forEach((off) => {
      pdf += String(off).padStart(10, '0') + ' 00000 n \n';
    });
    pdf += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;

    return new Blob([pdf], { type: 'application/pdf' });
  }

  window.EdubridgeStorage = {
    saveFileBlob,
    getFileRecord,
    deleteFileRecord,
    getColleges,
    saveColleges,
    getLeads,
    saveLeads,
    addOrUpdateLead,
    recordBrochureDownload,
    getStudentSession,
    saveStudentSession,
    isAdminLoggedIn,
    setAdminLoggedIn,
    getAdminCreds,
    saveAdminCreds,
    getAdminLockout,
    recordAdminFailedAttempt,
    clearAdminLockout,
    generateFeeBrochurePDF
  };
})();
