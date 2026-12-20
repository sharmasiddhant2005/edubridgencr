# Edubridge NCR — Live Cloud Setup Guide (Firebase)

Your website now has full production code wired for:
- **Shared Database (Cloud Firestore):** Colleges + Student Leads + Brochure Download Tracking
- **Shared File Storage (Firebase Storage):** Campus Images + Real PDF Fee Brochures
- **Real Admin Authentication (Firebase Email/Password Auth):** Zero hardcoded passwords in JS + Password Reset
- **Real SMS OTP (Firebase Phone Auth + reCAPTCHA):** Real 6-digit SMS OTP sent to Indian (`+91`) numbers

Follow these steps once (~10 minutes) to turn on Live Cloud Mode.

---

## Step 1: Create a Free Firebase Project
1. Go to [console.firebase.google.com](https://console.firebase.google.com) and sign in with your Google account.
2. Click **Add project** → name it `edubridge-ncr` → click **Continue** → **Create project**.

---

## Step 2: Register Your Web App & Paste Keys
1. On the Project Overview page, click the **Web (`</>`)** icon.
2. Enter nickname `Edubridge NCR Website` and click **Register app**.
3. Copy the `firebaseConfig` values shown on screen.
4. Open [`js/firebase-config.js`](js/firebase-config.js) and:
   - Paste your `apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, and `appId`.
   - Change `enabled: false` to **`enabled: true`**.

---

## Step 3: Enable Authentication (Owner Login + Real SMS OTP)
1. In the left menu, go to **Build → Authentication → Get started**.
2. Open the **Sign-in method** tab:
   - Enable **Email/Password** → click **Save** *(used for secure Owner Portal login)*.
   - Enable **Phone** → click **Save** *(used for real SMS OTP verification)*.
3. *(Tip for testing SMS OTP without spending SMS quota)*: Under **Phone → Phone numbers for testing**, you can add a test number like `+91 9876543210` with fixed OTP `123456`.
4. Go to **Settings → Authorized domains** and make sure your live domain (e.g., `edubridge-ncr.netlify.app` or `edubridgencr.in`) is added. *(Note: `localhost` is already allowed.)*
5. **Create your Owner Login Account**:
   - Open the **Users** tab → click **Add user**.
   - Enter your real owner email (e.g., `owner@edubridgencr.in`) and a strong password.
   - **Copy the `User UID`** created for that account (you need it in Step 5!).

> **Note on Real SMS Volume:** Firebase Phone Auth provides a small free daily SMS quota for testing/low volume. For full production SMS delivery across India, upgrade your Firebase project to the **Blaze (pay-as-you-go)** plan.

---

## Step 4: Enable Cloud Firestore & Security Rules
1. Go to **Build → Firestore Database → Create database**.
2. Choose location **`asia-south1 (Mumbai)`** for fastest speed in Delhi NCR.
3. Start in **production mode** → click **Enable**.
4. Open the **Rules** tab, paste the entire contents of [`firestore.rules`](firestore.rules), and click **Publish**.
5. **Grant Owner Admin Access**:
   - Open the **Data** tab → click **Start collection**.
   - Collection ID: **`admins`**
   - Document ID: **paste your Owner `User UID` from Step 3**
   - Add field: `active` (type: `boolean`, value: `true`)
   - Click **Save**.

---

## Step 5: Enable Firebase Storage & Security Rules
1. Go to **Build → Storage → Get started** → choose **`asia-south1 (Mumbai)`** → click **Done**.
2. Open the **Rules** tab, paste the entire contents of [`storage.rules`](storage.rules), and click **Publish**.

---

## Step 6: First Login & Sync Sample Colleges
1. Open your live website (or `http://localhost:8080`).
2. Click **Owner Portal** and sign in with your Firebase email & password.
3. Inside the Owner Console, you will see **`● Firebase Cloud Live`**.
4. Click **Sync 8 Starter Colleges to Cloud** (appears when Firestore has 0 colleges) to populate the directory instantly, then add your own colleges, campus photos, and real PDF fee brochures!

---

## Troubleshooting
- **Owner login says "UID is not listed in admins":** Make sure you created `admins/<YOUR_EXACT_UID>` with `active: true` in Firestore Data tab.
- **SMS OTP says "captcha-check-failed" or "auth/unauthorized-domain":** Open your site via `http://localhost:8080` or your deployed HTTPS domain (never `file://`), and add your domain under **Authentication → Settings → Authorized domains**.
- **Want to reset or change your Owner password?** Click **Forgot Password?** right on the Owner Login modal, or use **Change Password** inside the Owner Console.
