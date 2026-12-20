/**
 * Edubridge NCR — Firebase Live Configuration
 * ------------------------------------------------------------------
 * Paste your Firebase project keys below to switch the website from
 * Local Demo Mode -> Full Live Cloud Production Mode:
 *   - Shared Firestore Database (colleges + student leads)
 *   - Firebase Storage (real campus images + PDF fee brochures)
 *   - Firebase Email/Password Auth (secure Owner Admin login)
 *   - Firebase Phone Auth + reCAPTCHA (real +91 SMS OTP)
 *
 * Step-by-step instructions: see FIREBASE_SETUP.md in this folder.
 */

window.EDUBRIDGE_FIREBASE_CONFIG = {
  // Set to true AFTER pasting your real Firebase project keys below
  enabled: false,

  // Copy this object from: Firebase Console -> Project Settings -> Your Apps -> Web App
  firebaseConfig: {
    apiKey: 'YOUR_FIREBASE_API_KEY',
    authDomain: 'YOUR_PROJECT_ID.firebaseapp.com',
    projectId: 'YOUR_PROJECT_ID',
    storageBucket: 'YOUR_PROJECT_ID.firebasestorage.app',
    messagingSenderId: 'YOUR_MESSAGING_SENDER_ID',
    appId: 'YOUR_APP_ID'
  },

  // Optional: Restrict student OTP to +91 Indian numbers (recommended)
  defaultCountryCode: '+91',

  // Optional: Use invisible reCAPTCHA for smoother OTP UX (falls back to visible checkbox if needed)
  invisibleRecaptcha: false,

  // Collection names inside Firestore
  collections: {
    colleges: 'colleges',
    leads: 'leads',
    admins: 'admins'
  }
};
