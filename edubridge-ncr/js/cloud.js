/**
 * Edubridge NCR — Firebase Cloud Service Layer
 * Provides unified production integration for:
 *  1. Shared Database (Cloud Firestore): colleges + student leads + download tracking
 *  2. Shared File Storage (Firebase Storage): real campus images + PDF fee brochures
 *  3. Real Owner Authentication (Firebase Email/Password Auth + separate app instance)
 *  4. Real Student SMS OTP (Firebase Phone Auth + reCAPTCHA)
 *
 * Automatically stays in Local Demo Mode until real keys are configured
 * inside js/firebase-config.js with enabled: true.
 */

(function () {
  const cfg = window.EDUBRIDGE_FIREBASE_CONFIG || {};
  const fbCfg = cfg.firebaseConfig || {};
  const COLS = cfg.collections || { colleges: 'colleges', leads: 'leads', admins: 'admins' };

  function hasValidConfig() {
    if (!cfg.enabled) return false;
    if (!fbCfg.apiKey || String(fbCfg.apiKey).startsWith('YOUR_')) return false;
    if (!fbCfg.projectId || String(fbCfg.projectId).startsWith('YOUR_')) return false;
    if (!window.firebase) return false;
    return true;
  }

  let isLive = false;
  let studentApp = null;
  let adminApp = null;
  let db = null;
  let storage = null;
  let studentAuth = null;
  let adminAuth = null;
  let adminDb = null;
  let adminStorage = null;
  let recaptchaVerifier = null;
  let confirmationResult = null;
  let initError = null;

  function initFirebase() {
    if (!hasValidConfig()) {
      isLive = false;
      return { isLive: false, reason: cfg.enabled ? 'Missing Firebase SDK or valid project keys in js/firebase-config.js.' : 'Demo mode (enabled: false in js/firebase-config.js).' };
    }

    try {
      // Dedicated app instance for Student Phone OTP (keeps student & owner auth completely isolated)
      studentApp = firebase.apps.find((a) => a.name === '[DEFAULT]') || firebase.initializeApp(fbCfg);
      // Dedicated named app instance for Owner/Admin Email+Password Auth
      adminApp = firebase.apps.find((a) => a.name === 'edubridgeAdmin') || firebase.initializeApp(fbCfg, 'edubridgeAdmin');

      studentAuth = studentApp.auth();
      db = studentApp.firestore();
      storage = studentApp.storage();

      adminAuth = adminApp.auth();
      adminDb = adminApp.firestore();
      adminStorage = adminApp.storage();

      isLive = true;
      initError = null;
      return { isLive: true };
    } catch (err) {
      isLive = false;
      initError = err;
      console.error('[EdubridgeCloud] Firebase init failed:', err);
      return { isLive: false, reason: err.message || 'Firebase initialization failed.' };
    }
  }

  /* --------------------------------------------------------------------------
     Student Phone Auth (Real SMS OTP via Firebase Phone Auth + reCAPTCHA)
     -------------------------------------------------------------------------- */
  function clearRecaptcha() {
    if (recaptchaVerifier) {
      try {
        recaptchaVerifier.clear();
      } catch {
        // ignore cleanup error
      }
      recaptchaVerifier = null;
    }
    const container = document.getElementById('firebaseRecaptchaContainer');
    if (container) container.innerHTML = '';
  }

  function ensureRecaptcha(containerId = 'firebaseRecaptchaContainer') {
    if (!isLive || !studentAuth) throw new Error('Firebase Phone Auth is not initialized.');
    const container = document.getElementById(containerId);
    if (!container) throw new Error('reCAPTCHA container not found in DOM.');
    if (recaptchaVerifier) return recaptchaVerifier;

    const size = cfg.invisibleRecaptcha ? 'invisible' : 'normal';
    recaptchaVerifier = new firebase.auth.RecaptchaVerifier(containerId, {
      size,
      callback: () => {
        // reCAPTCHA solved
      },
      'expired-callback': () => {
        clearRecaptcha();
      }
    }, studentAuth);
    return recaptchaVerifier;
  }

  async function sendRealOtp(mobile10Digits) {
    if (!isLive) throw new Error('Live SMS OTP requires Firebase configuration.');
    const country = cfg.defaultCountryCode || '+91';
    const e164 = `${country}${String(mobile10Digits).replace(/\D/g, '')}`;

    // Always start clean on retry/resend
    clearRecaptcha();
    const verifier = ensureRecaptcha('firebaseRecaptchaContainer');
    confirmationResult = await studentAuth.signInWithPhoneNumber(e164, verifier);
    return true;
  }

  async function confirmRealOtp(code6Digits) {
    if (!isLive) throw new Error('Live SMS OTP requires Firebase configuration.');
    if (!confirmationResult) throw new Error('Please send an OTP first.');
    const cred = await confirmationResult.confirm(String(code6Digits).trim());
    return cred.user;
  }

  function getCurrentStudentUser() {
    return isLive && studentAuth ? studentAuth.currentUser : null;
  }

  async function signOutStudent() {
    clearRecaptcha();
    confirmationResult = null;
    if (isLive && studentAuth) {
      await studentAuth.signOut();
    }
  }

  /* --------------------------------------------------------------------------
     Owner / Admin Authentication (Real Email/Password Auth + Allowlist Check)
     -------------------------------------------------------------------------- */
  async function verifyAdminAccess(user) {
    if (!user) return false;
    try {
      const snap = await adminDb.collection(COLS.admins).doc(user.uid).get();
      if (snap.exists && snap.data()?.active !== false) {
        return true;
      }
      return false;
    } catch (err) {
      console.error('[EdubridgeCloud] Admin allowlist check failed:', err);
      return false;
    }
  }

  async function signInAdmin(email, password) {
    if (!isLive || !adminAuth) throw new Error('Firebase Admin Auth is not initialized.');
    const cred = await adminAuth.signInWithEmailAndPassword(email.trim(), password);
    const allowed = await verifyAdminAccess(cred.user);
    if (!allowed) {
      await adminAuth.signOut();
      const err = new Error(
        `Signed in successfully, but UID "${cred.user.uid}" is not listed in Firestore collection "${COLS.admins}". Add this UID document in Firebase Console to grant Owner access.`
      );
      err.code = 'auth/not-admin';
      err.uid = cred.user.uid;
      throw err;
    }
    return cred.user;
  }

  async function signOutAdmin() {
    if (isLive && adminAuth) {
      await adminAuth.signOut();
    }
  }

  async function sendAdminPasswordReset(email) {
    if (!isLive || !adminAuth) throw new Error('Firebase Admin Auth is not initialized.');
    await adminAuth.sendPasswordResetEmail(email.trim());
    return true;
  }

  async function updateAdminPassword(newPassword) {
    if (!isLive || !adminAuth || !adminAuth.currentUser) {
      throw new Error('Please sign in again before changing your password.');
    }
    await adminAuth.currentUser.updatePassword(newPassword);
    return true;
  }

  function getCurrentAdminUser() {
    return isLive && adminAuth ? adminAuth.currentUser : null;
  }

  /* --------------------------------------------------------------------------
     Firestore: Colleges (Public Read, Admin Write)
     -------------------------------------------------------------------------- */
  async function fetchColleges() {
    if (!isLive || !db) return null;
    const snap = await db.collection(COLS.colleges).get();
    const list = [];
    snap.forEach((doc) => {
      list.push({ id: doc.id, ...doc.data() });
    });
    // Sort newest updated/created first (fallback to rating)
    list.sort((a, b) => (Number(b.updatedAtMs) || 0) - (Number(a.updatedAtMs) || 0));
    return list;
  }

  async function saveCollege(collegeObj) {
    if (!isLive || !adminDb) throw new Error('Firebase Firestore is not initialized.');
    const payload = {
      ...collegeObj,
      updatedAtMs: Date.now(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    await adminDb.collection(COLS.colleges).doc(collegeObj.id).set(payload, { merge: true });
    return collegeObj;
  }

  async function deleteCollege(collegeId) {
    if (!isLive || !adminDb) throw new Error('Firebase Firestore is not initialized.');
    await adminDb.collection(COLS.colleges).doc(collegeId).delete();
    // Best-effort cleanup of uploaded files inside Storage
    if (adminStorage) {
      try {
        const folderRef = adminStorage.ref(`colleges/${collegeId}`);
        const listing = await folderRef.listAll();
        await Promise.all(listing.items.map((item) => item.delete().catch(() => {})));
      } catch {
        // Ignore if folder doesn't exist
      }
    }
    return true;
  }

  /* --------------------------------------------------------------------------
     Firebase Storage: Real Campus Images & PDF Fee Brochures
     -------------------------------------------------------------------------- */
  async function uploadCollegeFile(collegeId, file, kind /* 'image' | 'brochure' */) {
    if (!isLive || !adminStorage) throw new Error('Firebase Storage is not initialized.');
    const safeName = String(file.name || `${kind}.bin`).replace(/[^a-zA-Z0-9._-]+/g, '_');
    const storagePath = `colleges/${collegeId}/${kind}_${Date.now()}_${safeName}`;
    const ref = adminStorage.ref(storagePath);
    const snap = await ref.put(file, {
      contentType: file.type || (kind === 'brochure' ? 'application/pdf' : 'image/jpeg')
    });
    const downloadUrl = await snap.ref.getDownloadURL();
    return { downloadUrl, storagePath, fileName: file.name || safeName };
  }

  /* --------------------------------------------------------------------------
     Firestore: Student Leads & Brochure Download Tracking
     -------------------------------------------------------------------------- */
  async function saveStudentLead(leadObj) {
    if (!isLive || !db) throw new Error('Firebase Firestore is not initialized.');
    const currentUser = getCurrentStudentUser();
    const ownerUid = currentUser ? currentUser.uid : null;
    const docId = ownerUid || leadObj.id;

    const payload = {
      ...leadObj,
      id: docId,
      ownerUid,
      verified: Boolean(ownerUid && currentUser.phoneNumber),
      verifiedPhoneE164: currentUser?.phoneNumber || `+91${leadObj.mobile}`,
      updatedAt: new Date().toISOString(),
      updatedAtServer: firebase.firestore.FieldValue.serverTimestamp()
    };
    if (!payload.createdAt) {
      payload.createdAt = new Date().toISOString();
    }

    await db.collection(COLS.leads).doc(docId).set(payload, { merge: true });
    return payload;
  }

  async function recordLeadBrochureDownload(leadId, collegeName, fileName) {
    if (!isLive || !db || !leadId) return false;
    const entry = {
      collegeName,
      fileName,
      downloadedAt: new Date().toISOString()
    };
    await db.collection(COLS.leads).doc(leadId).set({
      downloads: firebase.firestore.FieldValue.arrayUnion(entry),
      updatedAt: new Date().toISOString()
    }, { merge: true });
    return true;
  }

  async function fetchAllLeads() {
    if (!isLive || !adminDb) throw new Error('Firebase Admin Firestore is not initialized.');
    const snap = await adminDb.collection(COLS.leads).get();
    const list = [];
    snap.forEach((doc) => {
      list.push({ id: doc.id, ...doc.data() });
    });
    list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    return list;
  }

  async function deleteLead(leadId) {
    if (!isLive || !adminDb) throw new Error('Firebase Admin Firestore is not initialized.');
    await adminDb.collection(COLS.leads).doc(leadId).delete();
    return true;
  }

  async function seedCollegesToCloud(colleges) {
    if (!isLive || !adminDb) throw new Error('Firebase Admin Firestore is not initialized.');
    const batch = adminDb.batch();
    const now = Date.now();
    colleges.forEach((c, idx) => {
      const ref = adminDb.collection(COLS.colleges).doc(c.id);
      batch.set(ref, {
        ...c,
        updatedAtMs: now - idx * 1000,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
    });
    await batch.commit();
    return colleges.length;
  }

  window.EdubridgeCloud = {
    initFirebase,
    isLive: () => isLive,
    getInitError: () => initError,
    getProjectId: () => fbCfg.projectId || '',
    // Student Phone OTP
    sendRealOtp,
    confirmRealOtp,
    clearRecaptcha,
    getCurrentStudentUser,
    signOutStudent,
    // Admin Auth
    signInAdmin,
    signOutAdmin,
    verifyAdminAccess,
    sendAdminPasswordReset,
    updateAdminPassword,
    getCurrentAdminUser,
    // Firestore Colleges
    fetchColleges,
    saveCollege,
    deleteCollege,
    seedCollegesToCloud,
    // Storage
    uploadCollegeFile,
    // Firestore Leads
    saveStudentLead,
    recordLeadBrochureDownload,
    fetchAllLeads,
    deleteLead
  };
})();
