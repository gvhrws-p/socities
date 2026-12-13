/* ==================== CONFIGURATION ==================== */
const API_URL = "https://script.google.com/macros/s/AKfycbxvHNRyGvirWewsRGcnaR5MkV6UafEFI5t78Q-GVFG9kOWm-wgS62qyjS0JK3kvacCM/exec"; // <-- PASTE YOUR DEPLOYED APPS SCRIPT WEB APP URL HERE

let CHARTS_READY = false;
let CHARTS_LOADING = false;
const PENDING_APPROVALS = new Set();
let LOCAL_KYSM_DIR_HANDLE = null;
let DEFERRED_PWA_PROMPT = null;
let NOTIF_POLL_TIMER = null;

// Paste your Firebase Web App config (Firebase Console -> Project Settings -> Web App)
const FIREBASE_WEB_CONFIG = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: ""
};
const FIREBASE_VAPID_KEY = ""; // Firebase Console -> Cloud Messaging -> Web Push Certificates

function initGoogleCharts() {
  if (CHARTS_READY || CHARTS_LOADING || typeof google === "undefined" || !google.charts) return;
  CHARTS_LOADING = true;
  google.charts.load("current", { packages: ["corechart"] });
  google.charts.setOnLoadCallback(() => {
    CHARTS_READY = true;
    CHARTS_LOADING = false;
    if (STATE.dashData && STATE.activeTab === "overview") drawDashboardCharts();
  });
}
initGoogleCharts();

let STATE = {
  token: sessionStorage.getItem("soc_token") || "",
  user: JSON.parse(sessionStorage.getItem("soc_user") || "null"),
  publicData: null,
  dashData: null,
  activeTab: "overview",
  justLoggedIn: false,
  loginPendency: null,
  dashPromise: null,
  prevPendMonths: new Set(),
  editingPendency: null,
  kysmPage: 1,
  kysmDraft: null,
  allSheetsData: null,
  selectedSheetName: ""
};

/* ==================== HELPERS ==================== */
const $ = id => document.getElementById(id);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, m => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[m]));
}

function enforce10Digits(el) {
  el.value = String(el.value || "").replace(/\D/g, "").slice(0, 10);
  const len = el.value.length;
  const errEl = document.getElementById(el.id + "_err");
  if (len > 0 && len < 10) {
    el.style.borderColor = "#dc2626";
    if (errEl) errEl.textContent = `Enter all 10 digits (${len}/10 entered)`;
  } else {
    el.style.borderColor = len === 10 ? "#16a34a" : "";
    if (errEl) errEl.textContent = "";
  }
}

function formatYMShort(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym || "").trim());
  if (!m) return String(ym || "");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${names[Number(m[2]) - 1] || m[2]} ${m[1]}`;
}

function formatMonthRanges(monthsArr) {
  const valid = [...new Set(
    (monthsArr || []).map(m => String(m || "").trim()).filter(m => /^\d{4}-\d{2}$/.test(m))
  )].sort();
  if (!valid.length) return [];
  const toIdx = ym => {
    const [y, m] = ym.split("-").map(Number);
    return y * 12 + (m - 1);
  };
  const ranges = [];
  let start = valid[0], prev = valid[0];
  for (let i = 1; i < valid.length; i++) {
    const cur = valid[i];
    if (toIdx(cur) === toIdx(prev) + 1) {
      prev = cur;
    } else {
      ranges.push(start === prev ? formatYMShort(start) : `${formatYMShort(start)} to ${formatYMShort(prev)}`);
      start = cur;
      prev = cur;
    }
  }
  ranges.push(start === prev ? formatYMShort(start) : `${formatYMShort(start)} to ${formatYMShort(prev)}`);
  return ranges;
}

function sanitizeExcelCell(v) {
  const s = String(v ?? "");
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function showApiBanner(msg) {
  const el = $("apiErrorBanner");
  if (!el) return;
  if (!msg) { el.classList.add("hidden"); el.innerHTML = ""; return; }
  el.innerHTML = `<strong>⚠️ Connection Notice:</strong> ${msg}`;
  el.classList.remove("hidden");
}

async function apiCall(payload) {
  if (!API_URL || API_URL.includes("YOUR_APPS_SCRIPT_WEB_APP_URL")) {
    showApiBanner('Set your deployed Apps Script Web App URL in <code>app.js</code> (line 2) and refresh.');
    return { ok: false, error: "API_URL is not configured in app.js." };
  }
  try {
    const res = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ ...payload, token: payload.token || STATE.token })
    });
    const text = await res.text();
    try {
      const json = JSON.parse(text);
      showApiBanner("");
      return json;
    } catch (e) {
      showApiBanner("Backend returned HTML instead of JSON. Redeploy as New version with Access = Anyone.");
      return { ok: false, error: "Invalid JSON response from Apps Script." };
    }
  } catch (err) {
    showApiBanner("Could not reach Apps Script API: " + esc(err.message));
    return { ok: false, error: err.message };
  }
}

function readRawFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = reject;
    r.onload = () => resolve(r.result);
    r.readAsDataURL(file);
  });
}

function fileToBase64(file, maxW = 900, q0 = 0.72) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = reject;
    r.onload = ev => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const sc = Math.min(1, maxW / img.width);
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * sc);
        c.height = Math.round(img.height * sc);
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        let q = q0;
        let url = c.toDataURL("image/jpeg", q);
        while (url.length > 45000 && q > 0.25) {
          q -= 0.1;
          url = c.toDataURL("image/jpeg", q);
        }
        resolve(url);
      };
      img.src = ev.target.result;
    };
    r.readAsDataURL(file);
  });
}

/* ==================== INDIA STATES, CITIES & PIN CODE AUTO-FILL ==================== */
const INDIA_STATES_CITIES = {
  "Andhra Pradesh": ["Visakhapatnam", "Vijayawada", "Guntur", "Nellore", "Tirupati", "Kurnool", "Rajahmundry"],
  "Arunachal Pradesh": ["Itanagar", "Naharlagun", "Pasighat", "Tawang"],
  "Assam": ["Guwahati", "Silchar", "Dibrugarh", "Jorhat", "Tezpur"],
  "Bihar": ["Patna", "Gaya", "Bhagalpur", "Muzaffarpur", "Darbhanga", "Purnia"],
  "Chhattisgarh": ["Raipur", "Bhilai", "Bilaspur", "Korba", "Durg"],
  "Delhi": ["New Delhi", "Delhi", "Dwarka", "Rohini", "Saket"],
  "Goa": ["Panaji", "Margao", "Vasco da Gama", "Mapusa"],
  "Gujarat": ["Ahmedabad", "Surat", "Vadodara", "Rajkot", "Bhavnagar", "Gandhinagar", "Jamnagar"],
  "Haryana": ["Gurugram", "Faridabad", "Panipat", "Ambala", "Hisar", "Rohtak", "Karnal", "Panchkula"],
  "Himachal Pradesh": ["Shimla", "Dharamshala", "Manali", "Solan", "Mandi"],
  "Jammu and Kashmir": ["Srinagar", "Jammu", "Anantnag", "Udhampur"],
  "Jharkhand": ["Ranchi", "Jamshedpur", "Dhanbad", "Bokaro", "Hazaribagh"],
  "Karnataka": ["Bengaluru", "Mysuru", "Mangaluru", "Hubballi", "Belagavi", "Kalaburagi"],
  "Kerala": ["Thiruvananthapuram", "Kochi", "Kozhikode", "Thrissur", "Kollam", "Kannur"],
  "Ladakh": ["Leh", "Kargil"],
  "Madhya Pradesh": ["Indore", "Bhopal", "Jabalpur", "Gwalior", "Ujjain", "Sagar", "Rewa"],
  "Maharashtra": ["Mumbai", "Pune", "Nagpur", "Thane", "Nashik", "Aurangabad", "Solapur", "Kolhapur"],
  "Manipur": ["Imphal", "Thoubal", "Churachandpur"],
  "Meghalaya": ["Shillong", "Tura", "Jowai"],
  "Mizoram": ["Aizawl", "Lunglei", "Champhai"],
  "Nagaland": ["Kohima", "Dimapur", "Mokokchung"],
  "Odisha": ["Bhubaneswar", "Cuttack", "Rourkela", "Puri", "Sambalpur"],
  "Puducherry": ["Puducherry", "Karaikal"],
  "Punjab": ["Chandigarh", "Ludhiana", "Amritsar", "Jalandhar", "Patiala", "Bathinda", "Mohali"],
  "Rajasthan": ["Jaipur", "Jodhpur", "Udaipur", "Kota", "Ajmer", "Bikaner", "Alwar", "Bhilwara", "Sikar", "Bharatpur", "Sri Ganganagar", "Pali"],
  "Sikkim": ["Gangtok", "Namchi"],
  "Tamil Nadu": ["Chennai", "Coimbatore", "Madurai", "Tiruchirappalli", "Salem", "Vellore", "Erode"],
  "Telangana": ["Hyderabad", "Warangal", "Nizamabad", "Karimnagar", "Khammam"],
  "Tripura": ["Agartala", "Udaipur"],
  "Uttar Pradesh": ["Lucknow", "Noida", "Ghaziabad", "Kanpur", "Agra", "Varanasi", "Prayagraj", "Meerut", "Bareilly", "Aligarh", "Gorakhpur", "Mathura"],
  "Uttarakhand": ["Dehradun", "Haridwar", "Roorkee", "Haldwani", "Nainital", "Rishikesh"],
  "West Bengal": ["Kolkata", "Howrah", "Durgapur", "Siliguri", "Asansol", "Kharagpur"],
  "Chandigarh": ["Chandigarh"],
  "Andaman and Nicobar Islands": ["Port Blair"],
  "Dadra and Nagar Haveli and Daman and Diu": ["Daman", "Silvassa"],
  "Lakshadweep": ["Kavaratti"]
};

const ALL_INDIA_CITIES = [...new Set(Object.values(INDIA_STATES_CITIES).flat())].sort();

function populateKysmCityDropdown(selectedState, selectedCity = "") {
  const citySel = $("kyCity");
  if (!citySel) return;
  let cities = selectedState && INDIA_STATES_CITIES[selectedState]
    ? [...INDIA_STATES_CITIES[selectedState]]
    : [...ALL_INDIA_CITIES];

  if (selectedCity && !cities.some(c => c.toLowerCase() === selectedCity.toLowerCase())) {
    cities.unshift(selectedCity);
  }
  citySel.innerHTML = `<option value="">-- Select City --</option>` +
    cities.map(c => `<option value="${esc(c)}" ${c.toLowerCase() === String(selectedCity).toLowerCase() ? "selected" : ""}>${esc(c)}</option>`).join("");
}

function onKysmStateChange() {
  const st = $("kyState")?.value || "";
  populateKysmCityDropdown(st, "");
}

async function onKysmPinInput(el) {
  el.value = String(el.value || "").replace(/\D/g, "").slice(0, 6);
  const pin = el.value;
  const hint = $("kyPinHint");
  if (pin.length < 6) {
    if (hint) hint.textContent = "";
    return;
  }
  if (hint) hint.textContent = "⏳ Looking up PIN code...";
  try {
    const res = await fetch(`https://api.postalpincode.in/pincode/${pin}`);
    const data = await res.json();
    const po = data?.[0]?.PostOffice?.[0];
    if (!po) {
      if (hint) hint.textContent = "PIN code not found — select State & City manually.";
      return;
    }
    const rawState = String(po.State || "").trim();
    const city = String(po.District || po.Block || po.Name || "").trim();
    const matchedState = Object.keys(INDIA_STATES_CITIES).find(s => s.toLowerCase() === rawState.toLowerCase()) || rawState;

    const stateSel = $("kyState");
    if (stateSel) {
      if (![...stateSel.options].some(o => o.value === matchedState)) {
        stateSel.add(new Option(matchedState, matchedState));
      }
      stateSel.value = matchedState;
    }
    populateKysmCityDropdown(matchedState, city);
    if (hint) hint.textContent = `✓ Auto-filled: ${city}, ${matchedState}`;
  } catch (err) {
    if (hint) hint.textContent = "Could not lookup PIN — select State & City manually.";
  }
}

/* ==================== BOOTSTRAP ==================== */
async function init() {
  const cachedPub = localStorage.getItem("gvh_public_cache");
  if (cachedPub) {
    try {
      const p = JSON.parse(cachedPub);
      STATE.publicData = p;
      applySiteSettings(p.settings);
      renderCommittee(p.committee, p.flatCount);
    } catch (e) {}
  }

  const pubRes = await apiCall({ action: "getPublicData" });
  if (pubRes.ok) {
    STATE.publicData = pubRes;
    localStorage.setItem("gvh_public_cache", JSON.stringify(pubRes));
    applySiteSettings(pubRes.settings);
    renderCommittee(pubRes.committee, pubRes.flatCount);
  }

  if (STATE.token && STATE.user) await enterPortal();
}

function applySiteSettings(s = {}) {
  const r = document.documentElement.style;
  if (s.fontFamily) r.setProperty("--font-family", s.fontFamily);
  if (s.primaryColor) r.setProperty("--primary", s.primaryColor);
  if (s.textColor) r.setProperty("--text", s.textColor);
  if (s.headerBgColor) r.setProperty("--header-bg", s.headerBgColor);
  if (s.headerTextColor) r.setProperty("--header-text", s.headerTextColor);
  if (s.footerBgColor) r.setProperty("--footer-bg", s.footerBgColor);
  if (s.footerTextColor) r.setProperty("--footer-text", s.footerTextColor);

  $("siteTitle").textContent = s.siteTitle || "GOLDEN VALLEY HEIGHTS";
  $("headerSubtitle").textContent = s.headerSubtitle || "Residential Welfare Society";
  $("footerAddress").textContent = s.footerAddress || "Plot No 101-103, Rodu Ram Nagar, Patrakar Colony, Mansarovar, Jaipur, Rajasthan. 302020";
  $("footerEmail").textContent = s.footerEmail || "Email at: gvhrw.society.jpr@gmail.com";
  $("footerReg").textContent = s.footerReg || "Society Registration Number: COOP/2024/JAIPUR/500098";
  $("welcomeHeading").textContent = s.welcomeHeading || "Current Managing Committee";
  $("welcomeSubtext").textContent = s.welcomeSubtext || "";

  const useImg = String(s.useImageHeaderFooter ?? "true") === "true";
  const loadB = (imgId, wId, tId, src, fbs) => {
    const im = $(imgId), wr = $(wId), tx = $(tId);
    if (!useImg) { wr.classList.add("hidden"); tx.classList.remove("hidden"); return; }
    const cands = [src, ...fbs].filter(Boolean);
    let i = 0;
    const next = () => {
      if (i >= cands.length) { wr.classList.add("hidden"); tx.classList.remove("hidden"); return; }
      im.src = cands[i++];
    };
    im.onload = () => { wr.classList.remove("hidden"); tx.classList.add("hidden"); };
    im.onerror = next;
    next();
  };
  loadB("headerBanner", "headerImageMode", "headerTextMode", s.headerImageDataUrl, ["Header.jpg", "Photos/Header.jpg", "Header.png"]);
  loadB("footerBanner", "footerImageMode", "footerTextMode", s.footerImageDataUrl, ["Footer.jpg", "Photos/Footer.jpg", "Footer.png"]);

  const logoEl = $("siteLogo");
  if (s.logoDataUrl) { logoEl.src = s.logoDataUrl; logoEl.classList.remove("hidden"); }
  else logoEl.classList.add("hidden");
}

function renderCommittee(list = [], flatCount = 0) {
  $("flatCountBadge").textContent = `Total Registered Flats: ${flatCount}`;
  $("committeeGrid").innerHTML = list.map(m => {
    const isH = String(m.service || "").toLowerCase().includes("head") || String(m.position || "").toLowerCase() === "president";
    return `
      <div class="member-card-modern ${isH ? "is-head" : ""}">
        <div class="member-card-banner"></div>
        <div class="member-avatar-wrap">
          <img src="Photos/${encodeURIComponent(m.name)}.jpg" alt="${esc(m.name)}"
               onerror="this.onerror=null;this.src='Photos/${encodeURIComponent(m.name)}.png';this.onerror=()=>this.src='https://ui-avatars.com/api/?name=${encodeURIComponent(m.name)}&background=b45309&color=fff';" />
        </div>
        <div class="member-card-body">
          <h3>${esc(m.name)}</h3>
          <div><span class="member-role-pill">${isH ? "★ " : ""}${esc(m.position)}</span></div>
          <div class="member-flat-chip">🏠 Flat No. ${esc(m.flatNo)}</div>
        </div>
      </div>`;
  }).join("");
}

/* ==================== AUTH MODAL ==================== */
function onLoginRoleChange() {
  const role = $("loginRole")?.value || "Member";
  const lbl = $("loginIdLabel"), sel = $("loginIdSelect"), inp = $("loginIdInput"), pub = STATE.publicData || {};
  if (role === "Admin") {
    lbl.textContent = "Admin Username";
    sel.classList.add("hidden"); sel.required = false;
    inp.classList.remove("hidden"); inp.required = true; inp.value = "";
    return;
  }
  inp.classList.add("hidden"); inp.required = false;
  sel.classList.remove("hidden"); sel.required = true;

  if (role === "Member") {
    lbl.textContent = "Select Flat No. (Member)";
    sel.innerHTML = `<option value="">-- Select Flat No. --</option>` +
      (pub.publicFlats || []).map(f => `<option value="${esc(f.flatNo)}">${esc(f.flatNo)} — ${esc(f.ownerName)}</option>`).join("");
  } else if (role === "Society") {
    lbl.textContent = "Select Committee Position";
    sel.innerHTML = `<option value="">-- Select Position --</option>` +
      (pub.publicPositions || pub.committee || []).map(p => `<option value="${esc(p.position)}">${esc(p.position)} (${esc(p.name)})</option>`).join("");
  } else {
    lbl.textContent = "Select Registered Tenant";
    const list = pub.publicTenants || [];
    sel.innerHTML = list.length
      ? `<option value="">-- Select Tenant --</option>` + list.map(t => `<option value="${esc(t.tenantName)}">${esc(t.tenantName)} (Flat ${esc(t.flatNo)})</option>`).join("")
      : `<option value="">-- No Registered Tenants Yet --</option>`;
  }
}

function populateSignupFlats() {
  const sel = $("suFlatNo");
  if (!sel) return;
  sel.innerHTML = `<option value="">-- Select Flat --</option>` +
    (STATE.publicData?.publicFlats || []).map(f => `<option value="${esc(f.flatNo)}">${esc(f.flatNo)} (${esc(f.ownerName)})</option>`).join("");
}

function onSignupRoleChange() {
  const isT = ($("suRole")?.value || "Member") === "Tenant";
  const h = $("suApprovalHint"), b = $("suSubmitLabel");
  if (h) h.textContent = isT ? "Requires Flat Owner approval first, followed by Admin approval." : "Requires Admin approval to activate login.";
  if (b) b.textContent = isT ? "Request Owner & Admin Approval" : "Request Admin Approval";
}

function resetAuthForms() {
  $("loginForm")?.reset();
  $("signupForm")?.reset();
  ["loginIdInput", "loginPassword", "suName", "suMobile", "suPassword", "loginMsg", "signupMsg"].forEach(id => {
    const el = $(id);
    if (el) { if ("value" in el) el.value = ""; else el.textContent = ""; }
  });
}

function openAuthModal(tab = "login") {
  resetAuthForms();
  onLoginRoleChange();
  populateSignupFlats();
  onSignupRoleChange();
  $("authModal").classList.remove("hidden");
  switchAuthTab(tab);
}
function closeAuthModal() { $("authModal").classList.add("hidden"); }

function switchAuthTab(tab) {
  $("loginForm").classList.toggle("hidden", tab !== "login");
  $("signupForm").classList.toggle("hidden", tab !== "signup");
  $("tabLoginBtn").classList.toggle("active", tab === "login");
  $("tabSignupBtn").classList.toggle("active", tab === "signup");
  $("authModalTitle").textContent = tab === "login" ? "Welcome Back" : "New Sign Up";
}

function togglePw(id, btn) {
  const el = $(id);
  if (!el) return;
  const h = el.type === "password";
  el.type = h ? "text" : "password";
  btn.textContent = h ? "🙈" : "👁️";
}

async function submitLogin(e) {
  e.preventDefault();
  const msg = $("loginMsg"), roleType = $("loginRole").value;
  const loginId = roleType === "Admin" ? $("loginIdInput").value.trim() : $("loginIdSelect").value.trim();
  if (!loginId) { msg.textContent = "Please select/enter your login ID."; return; }
  msg.textContent = "Authenticating...";
  const res = await apiCall({ action: "login", roleType, loginId, password: $("loginPassword").value });
  if (!res.ok) {
    msg.textContent = res.error;
    if (res.notFound && (roleType === "Member" || roleType === "Tenant")) setTimeout(() => switchAuthTab("signup"), 1400);
    return;
  }
  STATE.token = res.token;
  STATE.user = res.user;
  STATE.justLoggedIn = true;
  STATE.loginPendency = res.myPendency || null;
  sessionStorage.setItem("soc_token", res.token);
  sessionStorage.setItem("soc_user", JSON.stringify(res.user));
  resetAuthForms();
  closeAuthModal();
  await enterPortal();
}

async function submitSignup(e) {
  e.preventDefault();
  const mob = $("suMobile").value.replace(/\D/g, "");
  if (mob.length !== 10) return alert("Please enter a valid 10-digit mobile number.");
  const payload = {
    action: "signup",
    requestedRole: $("suRole").value,
    loginId: $("suFlatNo").value,
    fullName: $("suName").value.trim(),
    mobile: mob,
    password: $("suPassword").value
  };
  closeAuthModal();
  resetAuthForms();
  const res = await apiCall(payload);
  alert(res.ok ? res.message : ("Sign-up Error: " + res.error));
}

async function logout() {
  const tok = STATE.token;
  sessionStorage.clear();
  STATE.token = "";
  STATE.user = null;
  STATE.dashData = null;
  STATE.activeTab = "overview";
  STATE.justLoggedIn = false;
  STATE.loginPendency = null;
  STATE.dashPromise = null;
  STATE.prevPendMonths = new Set();
  STATE.editingPendency = null;
  STATE.kysmPage = 1;
  STATE.kysmDraft = null;
  STATE.allSheetsData = null;
  STATE.selectedSheetName = "";
  if (NOTIF_POLL_TIMER) { clearInterval(NOTIF_POLL_TIMER); NOTIF_POLL_TIMER = null; }
  ["portalTabs", "portalContent", "portalWelcome", "portalRoleBadge"].forEach(id => $(id).innerHTML = "");
  $("pendencyModal")?.classList.add("hidden");
  $("kysmModal")?.classList.add("hidden");
  resetAuthForms();
  $("portalView").classList.add("hidden");
  $("publicView").classList.remove("hidden");
  $("authControls").innerHTML = `<button class="btn" type="button" onclick="openAuthModal('login')">Login / Sign Up</button>`;
  if (tok) apiCall({ action: "logout", token: tok }).catch(() => {});
}

/* ==================== INSTANT LOGIN PENDENCY POPUP & PORTAL ROUTING ==================== */
async function enterPortal() {
  STATE.dashData = null;
  STATE.activeTab = "overview";
  $("portalTabs").innerHTML = "";
  $("authControls").innerHTML = `<span style="font-size:0.9rem;">Logged in: <b>${esc(STATE.user.name)}</b></span>`;
  $("portalWelcome").textContent = `Welcome, ${STATE.user.name}`;
  $("portalRoleBadge").textContent =
    `${STATE.user.role}${STATE.user.subRole && STATE.user.subRole !== STATE.user.role ? " • " + STATE.user.subRole : ""} (Flat: ${STATE.user.flatNo})`;

  const isMemberOrTenant = STATE.user.role === "Member" || STATE.user.role === "Tenant";
  const cacheKey = "gvh_dash_" + STATE.user.role + "_" + STATE.user.loginId;

  // Preload full dashboard immediately in the background
  STATE.dashPromise = apiCall({ action: "getDashboardData", forceRefresh: false }).then(res => {
    if (res && res.ok) {
      if (res.publicSettings) {
        (STATE.publicData ||= { settings: {} }).settings = res.publicSettings;
        applySiteSettings(res.publicSettings);
      }
      STATE.dashData = res;
      sessionStorage.setItem(cacheKey, JSON.stringify(res));
    }
    return res;
  });

  if (STATE.justLoggedIn && isMemberOrTenant) {
    $("publicView").classList.add("hidden");
    $("portalView").classList.add("hidden");

    // FAST PATH: Login response already carries myPendency -> show popup in 0ms
    if (STATE.loginPendency !== null) {
      const mp = STATE.loginPendency;
      STATE.loginPendency = null;
      if (mp && mp.hasPendency && Number(mp.flatPendingTotal || 0) > 0) {
        showPendencyLoginPopup(mp);
        return;
      }
      STATE.justLoggedIn = false;
      $("portalView").classList.remove("hidden");
      $("portalContent").innerHTML = `<div class="card" style="text-align:center;padding:2.5rem;color:#64748b;"><strong>Loading ${esc(STATE.user.role)} Portal...</strong></div>`;
      const res = await STATE.dashPromise;
      if (!res || !res.ok) { alert(res?.error || "Unable to load dashboard."); return logout(); }
      buildTabs();
      renderActiveTab();
      return;
    }

    // Fallback if backend returned no loginPendency
    const res = await STATE.dashPromise;
    if (!res || !res.ok) { alert(res?.error || "Unable to load account data."); return logout(); }
    const mp = res.accounts?.myPendency;
    if (mp && mp.hasPendency && Number(mp.flatPendingTotal || 0) > 0) {
      showPendencyLoginPopup(mp);
      return;
    }
    STATE.justLoggedIn = false;
    $("portalView").classList.remove("hidden");
    buildTabs();
    renderActiveTab();
    return;
  }

  $("publicView").classList.add("hidden");
  $("portalView").classList.remove("hidden");
  const cached = sessionStorage.getItem(cacheKey);
  if (cached) {
    try { STATE.dashData = JSON.parse(cached); buildTabs(); renderActiveTab(); } catch (e) {}
  } else {
    $("portalContent").innerHTML = `<div class="card" style="text-align:center;padding:2.5rem;color:#64748b;"><strong>Loading ${esc(STATE.user.role)} Portal...</strong></div>`;
  }
  const res = await STATE.dashPromise;
  if (!res || !res.ok) { alert(res?.error || "Session expired."); return logout(); }
  updateNotifBellUI(false);
  startNotificationPolling();
  tryAutoSyncNativePush();
  buildTabs();
  renderActiveTab();
}

function showPendencyLoginPopup(mp) {
  const unpaidRanges = formatMonthRanges(mp.unpaidMonths || []);
  const roleLabel = STATE.user.role === "Tenant" ? "Tenant" : "Flat Owner";

  $("pendencyModalSubtitle").textContent = `Flat No. ${mp.flatNo} (${mp.flatType || ""}${mp.isClosed ? " • Closed/Half Rate" : ""})`;
  $("pendencyModalGreeting").innerHTML = `Dear <b>${esc(STATE.user.name)}</b> (${esc(roleLabel)} — Flat <b>${esc(mp.flatNo)}</b>), your flat has pending maintenance dues:`;

  $("pendencyModalAmountBox").innerHTML = `
    <div class="amt-label">Total Pending Maintenance</div>
    <div class="amt-val">₹${Number(mp.flatPendingTotal || 0).toLocaleString("en-IN")}</div>`;

  const lines = [];
  if (mp.unpaidMonthsCount > 0) {
    lines.push(`<div><b>Pending Period (${mp.unpaidMonthsCount} Month${mp.unpaidMonthsCount > 1 ? "s" : ""}):</b> ${unpaidRanges.map(m => `<span class="badge" style="background:#fee2e2;color:#991b1b;margin:2px;">${esc(m)}</span>`).join(" ")}</div>`);
    lines.push(`<div><b>Maintenance Due:</b> ${mp.unpaidMonthsCount} × ₹${Number(mp.monthlyRate || 0).toLocaleString("en-IN")} = <b>₹${Number(mp.monthsPendingAmount || 0).toLocaleString("en-IN")}</b></div>`);
  }
  if (Number(mp.oldPending || 0) > 0) {
    const oldRanges = formatMonthRanges(mp.oldPendingMonths || []);
    lines.push(`<div><b>Previous Committee Dues:</b> <b style="color:#dc2626;">₹${Number(mp.oldPending).toLocaleString("en-IN")}</b>${oldRanges.length ? `<div style="margin-top:4px;">${oldRanges.map(m => `<span class="badge" style="background:#fef3c7;color:#92400e;margin:2px;">${esc(m)}</span>`).join(" ")}</div>` : ""}</div>`);
  }
  lines.push(`<div style="margin-top:0.4rem;font-size:0.78rem;color:#64748b;">Please clear your pending maintenance at the earliest and download your receipt from the portal.</div>`);

  $("pendencyModalDetails").innerHTML = lines.join("");
  $("pendencyModal").classList.remove("hidden");
}

async function acknowledgePendencyModal() {
  $("pendencyModal").classList.add("hidden");
  STATE.justLoggedIn = false;
  $("portalView").classList.remove("hidden");

  if (STATE.dashData) {
    buildTabs();
    renderActiveTab();
    return;
  }

  $("portalContent").innerHTML = `<div class="card" style="text-align:center;padding:2.5rem;color:#64748b;"><strong>Opening Home Page...</strong></div>`;
  const res = await STATE.dashPromise;
  if (!res || !res.ok) { alert(res?.error || "Unable to load dashboard."); return logout(); }
  buildTabs();
  renderActiveTab();
}

async function refreshDashboard(forceRefresh = false, btnEl = null) {
  const btn = btnEl || $("refreshDataBtn");
  const key = "gvh_dash_" + (STATE.user?.role || "") + "_" + (STATE.user?.loginId || "");

  if (forceRefresh) {
    sessionStorage.removeItem(key);
    STATE.allSheetsData = null;
    if (btn) { btn.disabled = true; btn.textContent = "⏳ Refreshing..."; }
  } else {
    const cached = sessionStorage.getItem(key);
    if (cached && !STATE.dashData) {
      try { STATE.dashData = JSON.parse(cached); buildTabs(); renderActiveTab(); } catch (e) {}
    }
  }

  try {
    const res = await apiCall({ action: "getDashboardData", forceRefresh });
    if (!res.ok) {
      alert(res.error || "Failed to refresh data.");
      if (String(res.error || "").toLowerCase().includes("session")) return logout();
      return;
    }

    if (res.publicSettings) {
      (STATE.publicData ||= { settings: {} }).settings = res.publicSettings;
      applySiteSettings(res.publicSettings);
    }

    STATE.dashData = res;
    sessionStorage.setItem(key, JSON.stringify(res));
    updateNotifBellUI(true);
    startNotificationPolling();
    buildTabs();
    renderActiveTab();

    if (forceRefresh && btn) {
      btn.textContent = "✓ Refreshed!";
      setTimeout(() => { btn.disabled = false; btn.textContent = "🔄 Refresh Data"; }, 1200);
    }
  } catch (err) {
    alert("Refresh failed: " + err.message);
    if (btn) { btn.disabled = false; btn.textContent = "🔄 Refresh Data"; }
  }
}

function buildTabs() {
  const u = STATE.user;
  const tabs = [{ id: "overview", label: "🏠 Dashboard, Notices & Polls" }];
  if (u.role === "Member" || u.role === "Tenant") {
    tabs.push({ id: "receiptsReport", label: `📊 My Receipts (Flat ${u.flatNo})` });
  }
  if (u.role !== "Tenant") {
    tabs.push({ id: "accounts", label: "Accounts & Excel Export" });
    if (u.role !== "Member") {
      tabs.push({ id: "receiptsReport", label: "📊 Receipts Query & Report" });
    }
    tabs.push({ id: "expensesReport", label: "📑 Expenses Query & Report" });
  }
  if (u.role === "Admin" || u.subRole === "Head") tabs.push({ id: "headTools", label: "Publish Notice & Polls" });
  if (u.role === "Admin" || u.subRole === "Account") tabs.push({ id: "accountEntry", label: "Account Entries" });
  if (u.role === "Admin" || u.subRole === "Head" || u.subRole === "Account") {
    tabs.push({ id: "prevPendency", label: "📌 Previous Pendency" });
  }
  if (u.role === "Admin" || u.subRole === "Head") {
    const submittedCnt = (STATE.dashData?.kysmRoster || []).filter(r => r.status === "Submitted").length;
    const totalCnt = (STATE.dashData?.kysmRoster || []).length;
    tabs.push({ id: "kysmAdmin", label: `📋 KYSM Forms (${submittedCnt}/${totalCnt})` });
  }
  if (u.role === "Member" || u.role === "Admin" || u.subRole === "Head") {
    const oc = (STATE.dashData?.ownerPendingTenants || []).length;
    tabs.push({ id: "tenants", label: `Tenant & Police Verification${oc ? ` (${oc})` : ""}` });
  }
  if (u.role === "Admin") {
    tabs.push({ id: "adminCms", label: "Admin CMS & Styling" });
    tabs.push({ id: "adminApprovals", label: `Approvals (${(STATE.dashData?.pendingSignups || []).length})` });
  }
  if (u.isElevated) {
    tabs.push({ id: "allSheetsViewer", label: "🗂️ All Google Sheets" });
  }
  tabs.push({ id: "passwords", label: u.role === "Admin" ? "🔑 Manage Passwords" : "🔑 Change Password" });

  if (!tabs.some(t => t.id === STATE.activeTab)) STATE.activeTab = "overview";
  $("portalTabs").innerHTML = tabs.map(t =>
    `<button class="tab-btn ${STATE.activeTab === t.id ? "active" : ""}" type="button" onclick="STATE.activeTab='${t.id}';buildTabs();renderActiveTab();">${esc(t.label)}</button>`
  ).join("");
}

function renderActiveTab() {
  const el = $("portalContent");
  switch (STATE.activeTab) {
    case "overview": el.innerHTML = viewOverview(); setTimeout(drawDashboardCharts, 60); break;
    case "accounts": el.innerHTML = viewAccounts(); break;
    case "receiptsReport": el.innerHTML = viewReceiptsReport(); renderReceiptsTable(); break;
    case "expensesReport": el.innerHTML = viewExpensesReport(); renderExpensesTable(); break;
    case "headTools": el.innerHTML = viewHeadTools(); buildPollQuestionsUI(); break;
    case "accountEntry": el.innerHTML = viewAccountEntry(); onReceiptFlatChange(); onReceiptScenarioChange(); onCashBankTypeChange(); break;
    case "prevPendency": el.innerHTML = viewPrevPendency(); onPrevPendFlatChange(true); break;
    case "kysmAdmin": el.innerHTML = viewKysmAdmin(); renderKysmAdminTable(); break;
    case "tenants": el.innerHTML = viewTenants(); break;
    case "adminCms": el.innerHTML = viewAdminCms(); break;
    case "adminApprovals": el.innerHTML = viewAdminApprovals(); break;
    case "allSheetsViewer":
      el.innerHTML = viewAllSheetsViewer();
      if (!STATE.allSheetsData) loadAllSheetsRaw(false);
      else renderAllSheetsGrid();
      break;
    case "passwords": el.innerHTML = viewPasswords(); if (STATE.user.role === "Admin") onAdminPwRoleChange(); break;
  }
}

/* ==================== FILTERED GRAPHS (TOTAL FUNDS AVAILABLE VS. EXPENDITURES) ==================== */
const CHART_COLORS = ["#16a34a", "#dc2626", "#2563eb", "#b45309", "#7c3aed", "#0891b2"];

function toggleDashChartFilters() {
  const m = $("dashChartMode")?.value || "all";
  $("dcFromWrap")?.classList.toggle("hidden", m !== "date");
  $("dcToWrap")?.classList.toggle("hidden", m !== "date");
  $("dcMonthWrap")?.classList.toggle("hidden", m !== "month");
  $("dcYearWrap")?.classList.toggle("hidden", m !== "year");
}

function getFilteredChartSeries() {
  const a = STATE.dashData?.accounts || {};
  const mode = $("dashChartMode")?.value || "all";
  const from = $("dashChartFrom")?.value || "";
  const to = $("dashChartTo")?.value || "";
  const month = $("dashChartMonth")?.value || "";
  const year = String($("dashChartYear")?.value || "").trim();
  const incOpening = $("dashIncOpening") ? $("dashIncOpening").checked : true;

  const matchDate = dStr => {
    const d = String(dStr || "").slice(0, 10);
    if (mode === "all") return true;
    if (!d) return false;
    if (mode === "date") return (!from || d >= from) && (!to || d <= to);
    if (mode === "month") return !month || d.startsWith(month);
    if (mode === "year") return !year || d.startsWith(year);
    return true;
  };

  const recs = (a.chartReceipts || a.receives || []).filter(r => matchDate(r.date || r.Date));
  const exps = (a.chartExpenses || a.expenses || []).filter(e => matchDate(e.date || e.Date));

  const opening = incOpening ? Number(a.openingBalance || 0) : 0;
  const recSum = recs.reduce((s, r) => s + Number(r.amount ?? r.Amount ?? 0), 0);
  const expSum = exps.reduce((s, e) => s + Number(e.amount ?? e.Amount ?? 0), 0);
  const totalFunds = opening + recSum;

  const allDates = [
    ...recs.map(r => String(r.date || r.Date || "").slice(0, 10)),
    ...exps.map(e => String(e.date || e.Date || "").slice(0, 10))
  ].filter(Boolean);
  const uniqueMonths = new Set(allDates.map(d => d.slice(0, 7)));
  const useDaily = uniqueMonths.size <= 1;

  const bucketMap = {};
  recs.forEach(r => {
    const k = useDaily ? String(r.date || r.Date || "").slice(0, 10) : String(r.date || r.Date || "").slice(0, 7);
    if (!k) return;
    if (!bucketMap[k]) bucketMap[k] = { label: k, rec: 0, exp: 0 };
    bucketMap[k].rec += Number(r.amount ?? r.Amount ?? 0);
  });
  exps.forEach(e => {
    const k = useDaily ? String(e.date || e.Date || "").slice(0, 10) : String(e.date || e.Date || "").slice(0, 7);
    if (!k) return;
    if (!bucketMap[k]) bucketMap[k] = { label: k, rec: 0, exp: 0 };
    bucketMap[k].exp += Number(e.amount ?? e.Amount ?? 0);
  });

  const sortedKeys = Object.keys(bucketMap).sort();
  let runFunds = opening, runExp = 0;
  const trend = [];
  if (opening > 0 && sortedKeys.length) {
    trend.push({ label: "Opening", funds: opening, expenses: 0 });
  }
  sortedKeys.forEach(k => {
    runFunds += bucketMap[k].rec;
    runExp += bucketMap[k].exp;
    trend.push({ label: k, funds: runFunds, expenses: runExp });
  });

  return { totalFunds, expSum, trend };
}

function renderSvgPieFallback(el, items) {
  const total = items.reduce((s, c) => s + Number(c.amount || 0), 0);
  if (!total) { el.innerHTML = `<p class="muted-text" style="text-align:center;padding-top:5rem;">No transactions match this filter.</p>`; return; }
  let cum = 0;
  const cx = 120, cy = 125, rx = 96, ry = 76;
  const slices = items.map((c, idx) => {
    const val = Number(c.amount || 0), start = (cum / total) * Math.PI * 2;
    cum += val;
    const end = (cum / total) * Math.PI * 2, large = end - start > Math.PI ? 1 : 0;
    const x1 = cx + rx * Math.cos(start), y1 = cy + ry * Math.sin(start);
    const x2 = cx + rx * Math.cos(end), y2 = cy + ry * Math.sin(end);
    const col = CHART_COLORS[idx % CHART_COLORS.length];
    const path = items.length === 1
      ? `<ellipse cx="${cx}" cy="${cy + 14}" rx="${rx}" ry="${ry}" fill="${col}" opacity="0.55"/><ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${col}"/>`
      : `<path d="M${cx},${cy + 14} L${x1},${y1 + 14} A${rx},${ry} 0 ${large},1 ${x2},${y2 + 14} Z" fill="${col}" opacity="0.5"/><path d="M${cx},${cy} L${x1},${y1} A${rx},${ry} 0 ${large},1 ${x2},${y2} Z" fill="${col}" stroke="#fff" stroke-width="1.5"/>`;
    return { path, label: c.category, val, pct: Math.round((val / total) * 100), col };
  });
  const legend = slices.map(s =>
    `<div style="display:flex;align-items:center;gap:6px;font-size:12px;margin-bottom:6px;"><span style="width:11px;height:11px;border-radius:3px;background:${s.col};flex-shrink:0;"></span><span><b>${esc(s.label)}</b>: ₹${s.val.toLocaleString("en-IN")} (${s.pct}%)</span></div>`
  ).join("");
  el.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-around;flex-wrap:wrap;height:100%;"><svg width="245" height="250" viewBox="0 0 245 250">${slices.map(s => s.path).join("")}</svg><div style="max-width:220px;">${legend}</div></div>`;
}

function renderSvgLineFallback(el, trend) {
  if (!trend.length) { el.innerHTML = `<p class="muted-text" style="text-align:center;padding-top:5rem;">No transactions match this filter.</p>`; return; }
  const W = 460, H = 260, padL = 62, padR = 20, padT = 24, padB = 38;
  const maxVal = Math.max(100, ...trend.flatMap(t => [Number(t.funds || 0), Number(t.expenses || 0)]));
  const xAt = i => trend.length === 1 ? (padL + (W - padL - padR) / 2) : padL + (i / (trend.length - 1)) * (W - padL - padR);
  const yAt = v => H - padB - (Number(v || 0) / maxVal) * (H - padT - padB);
  const fPts = trend.map((t, i) => `${xAt(i)},${yAt(t.funds)}`).join(" ");
  const ePts = trend.map((t, i) => `${xAt(i)},${yAt(t.expenses)}`).join(" ");
  const grids = [0, 0.25, 0.5, 0.75, 1].map(f => {
    const y = yAt(maxVal * f), v = Math.round(maxVal * f);
    return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#e2e8f0"/><text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="#64748b">₹${v.toLocaleString("en-IN")}</text>`;
  }).join("");
  const xLabels = trend.map((t, i) => `<text x="${xAt(i)}" y="${H - 12}" text-anchor="middle" font-size="10" fill="#334155">${esc(t.label.length === 10 ? t.label.slice(5) : t.label)}</text>`).join("");
  const dots = trend.map((t, i) => `
    <circle cx="${xAt(i)}" cy="${yAt(t.funds)}" r="5" fill="#16a34a"><title>${esc(t.label)} Total Funds: ₹${Number(t.funds).toLocaleString("en-IN")}</title></circle>
    <circle cx="${xAt(i)}" cy="${yAt(t.expenses)}" r="5" fill="#dc2626"><title>${esc(t.label)} Expenditures: ₹${Number(t.expenses).toLocaleString("en-IN")}</title></circle>`).join("");
  el.innerHTML = `<div style="display:flex;gap:14px;justify-content:center;font-size:12px;margin-bottom:4px;"><span style="color:#16a34a;font-weight:700;">● Total Funds Available (₹)</span><span style="color:#dc2626;font-weight:700;">● Total Expenditures (₹)</span></div><svg width="100%" height="265" viewBox="0 0 ${W} ${H}">${grids}${trend.length > 1 ? `<polyline fill="none" stroke="#16a34a" stroke-width="3" points="${fPts}"/><polyline fill="none" stroke="#dc2626" stroke-width="3" points="${ePts}"/>` : ""}${dots}${xLabels}</svg>`;
}

function drawDashboardCharts() {
  if (!STATE.dashData?.accounts) return;
  const pieEl = $("dashPieChart"), lineEl = $("dashLineChart");
  if (!pieEl && !lineEl) return;

  const { totalFunds, expSum, trend } = getFilteredChartSeries();
  const pieItems = [
    { category: "Total Funds Available", amount: Math.max(0, totalFunds) },
    { category: "Total Expenditures Done", amount: Math.max(0, expSum) }
  ].filter(x => x.amount > 0);

  if (pieEl) renderSvgPieFallback(pieEl, pieItems);
  if (lineEl) renderSvgLineFallback(lineEl, trend);

  if (typeof google === "undefined" || !google.charts) return;
  if (!CHARTS_READY || !google.visualization) { initGoogleCharts(); return; }

  try {
    if (pieEl && pieItems.length) {
      const dt = google.visualization.arrayToDataTable([
        ["Metric", "Amount (₹)"],
        ["Total Funds Available (₹" + totalFunds.toLocaleString("en-IN") + ")", Math.max(0, totalFunds)],
        ["Total Expenditures Done (₹" + expSum.toLocaleString("en-IN") + ")", Math.max(0, expSum)]
      ]);
      new google.visualization.PieChart(pieEl).draw(dt, {
        is3D: true,
        backgroundColor: "transparent",
        width: pieEl.clientWidth || 450,
        height: 300,
        chartArea: { left: 10, top: 14, width: "94%", height: "84%" },
        legend: { position: "bottom", textStyle: { fontSize: 12, color: "#1e293b" } },
        colors: ["#16a34a", "#dc2626"]
      });
    }
    if (lineEl && trend.length) {
      const dt = google.visualization.arrayToDataTable([
        ["Period", "Total Funds Available (₹)", "Total Expenditures (₹)"],
        ...trend.map(t => [t.label.length === 10 ? t.label.slice(5) : t.label, Number(t.funds || 0), Number(t.expenses || 0)])
      ]);
      new google.visualization.LineChart(lineEl).draw(dt, {
        curveType: trend.length > 2 ? "function" : "none",
        backgroundColor: "transparent",
        width: lineEl.clientWidth || 450,
        height: 300,
        legend: { position: "top" },
        chartArea: { left: 66, top: 34, width: "82%", height: "72%" },
        colors: ["#16a34a", "#dc2626"],
        lineWidth: 3,
        pointSize: 6,
        vAxis: { format: "₹#,###", minValue: 0, gridlines: { color: "#e2e8f0" } }
      });
    }
  } catch (err) {}
}
window.addEventListener("resize", () => { if (STATE.activeTab === "overview" && STATE.dashData) drawDashboardCharts(); });

/* ==================== HOME DASHBOARD ==================== */
function viewOverview() {
  const d = STATE.dashData;
  const a = d.accounts || {
    currentYM: new Date().toISOString().slice(0, 7),
    openingBalance: 0, totalReceived: 0, totalExpenses: 0, currentMonthExpensesTotal: 0,
    totalFundsInflow: 0, bankBalance: 0, totalCashInHand: 0, totalFundAvailable: 0,
    totalCurrentTenurePending: 0, totalOldCommitteePending: 0,
    pendingMaintenanceAmount: 0, expensesPlusPending: 0, projectedFundWithPending: 0,
    profitLoss: 0, profitLossPercent: 0, cashHoldings: [], currentMonthExpenses: [], pendingList: []
  };

  const activeNotices = d.notices || [];
  const isProfit = Number(a.profitLoss || 0) >= 0;

  // 1. Blinking Personal Pendency Flash Banner (Top of Home Page for Members & Tenants)
  const mp = a.myPendency;
  const showPersonalPendency = (STATE.user.role === "Member" || STATE.user.role === "Tenant") && mp && mp.hasPendency && Number(mp.flatPendingTotal || 0) > 0;
  const allMyMonths = (mp?.allPendingMonths && mp.allPendingMonths.length) ? mp.allPendingMonths : (mp?.unpaidMonths || []);

  const myPendencyFlashBanner = showPersonalPendency ? `
    <div class="pendency-flash-banner">
      <div>
        <span class="pendency-blink-badge">🚨 MAINTENANCE PENDENCY ALERT — FLAT ${esc(mp.flatNo)}</span>
        <div style="font-size:0.9rem;margin-top:0.45rem;line-height:1.45;">
          ${mp.unpaidMonthsCount > 0
            ? `<b>${mp.unpaidMonthsCount} Month${mp.unpaidMonthsCount > 1 ? "s" : ""} Maintenance Pending</b> (₹${Number(mp.monthlyRate || 0).toLocaleString("en-IN")}/mo = ₹${Number(mp.monthsPendingAmount || 0).toLocaleString("en-IN")})`
            : ""}
          ${Number(mp.oldPending || 0) > 0
            ? `${mp.unpaidMonthsCount > 0 ? " &nbsp;+&nbsp; " : ""}<b>Previous Committee Dues: ₹${Number(mp.oldPending).toLocaleString("en-IN")}</b>`
            : ""}
        </div>
        ${(() => {
          const myRanges = formatMonthRanges(allMyMonths);
          const hasUnmappedOld = Number(mp.oldPending || 0) > 0 && !(mp.oldPendingMonths && mp.oldPendingMonths.length);
          if (!myRanges.length && !hasUnmappedOld) return "";
          return `<div class="pendency-month-chips">
            ${myRanges.map(r => `<span class="pendency-month-chip">📅 ${esc(r)}</span>`).join("")}
            ${hasUnmappedOld ? `<span class="pendency-month-chip">📌 + Old Dues ₹${Number(mp.oldPending).toLocaleString("en-IN")}</span>` : ""}
          </div>`;
        })()}
      </div>
      <div style="text-align:right;">
        <div style="font-size:0.74rem;text-transform:uppercase;letter-spacing:0.06em;opacity:0.9;">Total Pending Payable</div>
        <div class="pendency-flash-amount">₹${Number(mp.flatPendingTotal || 0).toLocaleString("en-IN")}</div>
      </div>
    </div>` : "";

  // 2. KYSM Form Prompt Banner (Shown on Member & Tenant Home Pages until Submitted)
  const mk = d.myKysm;
  const showKysmPrompt = (STATE.user.role === "Member" || STATE.user.role === "Tenant") && mk && mk.status !== "Submitted";
  const kysmPromptBanner = showKysmPrompt ? `
    <div class="kysm-prompt-banner">
      <div>
        <span class="kysm-prompt-badge">${mk.status === "Refill Requested" ? "🔁 KYSM RE-FILL REQUESTED" : mk.status === "Draft" ? `📝 KYSM DRAFT SAVED (PAGE ${mk.currentPage}/8)` : "📋 ACTION REQUIRED — KYSM FORM PENDING"}</span>
        <div style="font-size:0.9rem;margin-top:0.42rem;line-height:1.45;">
          ${mk.status === "Refill Requested"
            ? `<b>Committee Remark:</b> ${esc(mk.refillRemark || "Please review and re-submit your KYSM form.")}`
            : `Please complete your <b>Know Your Society Member (KYSM) Form</b> (8 pages) with family, support system, vehicle, pet &amp; ID details.`}
        </div>
      </div>
      <button class="btn" style="background:#fde047;color:#1e1b4b;font-weight:800;white-space:nowrap;" type="button" onclick="openKysmModal()">
        ${mk.status === "Draft" ? "▶ Continue KYSM Form" : mk.status === "Refill Requested" ? "🔁 Re-Fill KYSM Form" : "📝 Fill KYSM Form Now"}
      </button>
    </div>` : "";

  const bankFlashBanner = `
    <div class="bank-flash-banner">
      <div>
        <span class="bank-live-pill">🏦 LIVE SOCIETY BANK BALANCE</span>
        <div style="font-size:0.86rem;opacity:0.92;margin-top:0.4rem;">
          ${a.hasSharedBank
            ? `Published by <b>${esc(a.bankUpdatedBy)}</b> on <b>${esc(a.bankUpdatedAt)}</b>${a.bankNote ? ` • ${esc(a.bankNote)}` : ""}`
            : "Synced live from Society Accounts (Update anytime from Account Entries)"}
        </div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:0.75rem;text-transform:uppercase;letter-spacing:0.06em;opacity:0.85;">Current Balance in Bank Account</div>
        <div class="bank-flash-amount">₹${Number(a.bankBalance || 0).toLocaleString("en-IN")}</div>
      </div>
    </div>`;

  const spotlight = activeNotices.length ? `
    <div class="notice-spotlight">
      <div class="notice-spotlight-header">
        <span class="notice-pulse-badge">🔔 IMPORTANT NOTICE</span>
        <span class="badge">${esc(activeNotices[0]["Target Portal"])} • ${esc(activeNotices[0].Date)}</span>
      </div>
      <h3 style="color:#78350f;margin-bottom:0.35rem;">${esc(activeNotices[0].Title)}</h3>
      <p>${esc(activeNotices[0].Message)}</p>
      <small style="color:#92400e;font-weight:600;">Issued by: ${esc(activeNotices[0]["Posted By"])}</small>
    </div>` : "";

  const cashHoldersHtml = (a.cashHoldings || []).length
    ? `<div class="holder-pill-grid">${a.cashHoldings.map(h => `<div class="holder-pill"><span>👤 ${esc(h.name)}</span><span class="holder-amt">₹${Number(h.amount).toLocaleString("en-IN")}</span></div>`).join("")}</div>`
    : `<p class="muted-text">No cash currently held by any society member.</p>`;

  const curExpRows = (a.currentMonthExpenses || []).slice().reverse().map(r => `
    <tr>
      <td>${esc(String(r.Date || "").slice(0, 10))}</td>
      <td><span class="badge">${esc(r.Category)}</span></td>
      <td>${esc(r["Expense Description"] || r.Remarks || "—")}</td>
      <td>${esc(r["Payment Mode"])}</td>
      <td style="font-weight:700;color:#dc2626;">₹${Number(r.Amount || 0).toLocaleString("en-IN")}</td>
    </tr>`).join("");

  const upList = a.upcomingExpenses || [];
  const upRows = upList.map(u => `
    <tr>
      <td><span class="badge" style="background:${u.expenseType === "Regular" ? "#dbeafe;color:#1e40af" : "#f3e8ff;color:#6b21a8"};">${esc(u.expenseType)}</span></td>
      <td><b>${esc(u.title)}</b>${u.remarks ? `<br><small class="muted-text">${esc(u.remarks)}</small>` : ""}</td>
      <td><span class="badge" style="background:${u.isPastDue ? "#fee2e2;color:#991b1b" : "#fef3c7;color:#92400e"};">${u.isPastDue ? "⚠️ Overdue: " : ""}${esc(formatYMShort(u.month))}</span></td>
      <td>${esc(u.dueDate || "—")}</td>
      <td style="font-weight:700;color:#b45309;">₹${Number(u.amount || 0).toLocaleString("en-IN")}</td>
    </tr>`).join("");

  const upcomingExpensesCard = `
    <div class="card">
      <div class="flex-between">
        <h3>📅 Upcoming &amp; Regular Unpaid Expenses (Total: ₹${Number(a.totalUpcomingExpenses || 0).toLocaleString("en-IN")})</h3>
        <span class="badge" style="background:#fef3c7;color:#92400e;">${upList.length} Unpaid • Auto-clears when paid</span>
      </div>
      <div class="dash-scroll-table">
        <table>
          <thead><tr><th>Type</th><th>Expense Head / Details</th><th>Month</th><th>Expected Date</th><th>Est. Amount (₹)</th></tr></thead>
          <tbody>${upRows || "<tr><td colspan='5'>🎉 No unpaid upcoming expenses right now!</td></tr>"}</tbody>
        </table>
      </div>
    </div>`;

  const pendingRows = (a.pendingList || []).map(p => {
    const monthsList = (p.allPendingMonths && p.allPendingMonths.length) ? p.allPendingMonths : (p.unpaidMonths || []);
    const groupedRanges = formatMonthRanges(monthsList);
    const hasUnmappedOld = Number(p.oldPending || 0) > 0 && !(p.oldPendingMonths && p.oldPendingMonths.length);
    const rangeBadges = groupedRanges.map(r => `<span class="badge" style="background:#fee2e2;color:#991b1b;margin:2px;">${esc(r)}</span>`).join("");
    const oldBadge = hasUnmappedOld ? `<span class="badge" style="background:#fef3c7;color:#92400e;margin:2px;">+ Old Dues ₹${Number(p.oldPending).toLocaleString("en-IN")}</span>` : "";
    return `
      <tr>
        <td><b>${esc(p.flatNo)}</b><br><small class="muted-text">${esc(p.flatType)} • ${p.isClosed ? "Closed (Half)" : esc(p.flatStatus)}</small></td>
        <td>${esc(p.ownerName)}${p.tenantName ? `<br><small class="muted-text">Tenant: ${esc(p.tenantName)}</small>` : ""}</td>
        <td>₹${Number(p.monthlyRate || 0).toLocaleString("en-IN")}/mo</td>
        <td style="font-weight:700;color:#dc2626;">₹${Number(p.flatPendingTotal || 0).toLocaleString("en-IN")}</td>
        <td>${rangeBadges}${oldBadge || (!rangeBadges ? `<span class="badge" style="background:#fee2e2;color:#991b1b;">Old Dues Pending</span>` : "")}</td>
        ${(STATE.user.role === "Admin" || STATE.user.subRole === "Head" || STATE.user.subRole === "Account")
          ? `<td><button type="button" class="btn btn-outline" style="padding:0.22rem 0.5rem;font-size:0.74rem;" onclick="publishMaintenancePendencyNotification('${esc(p.flatNo)}', this)">🔔 Notify</button></td>` : ""}
      </tr>`;
  }).join("");

  const noticesHtml = activeNotices.length
    ? activeNotices.map(n => `<div class="notice-item-card"><div class="flex-between"><h4>📢 ${esc(n.Title)}</h4><span class="badge">${esc(n["Target Portal"])} • ${esc(n.Date)}</span></div><p style="margin-top:0.35rem;">${esc(n.Message)}</p><small class="muted-text">By: ${esc(n["Posted By"])}</small></div>`).join("")
    : "<p class='muted-text'>No active notices.</p>";

  const canVote = STATE.user.role === "Member" || STATE.user.role === "Tenant";
  const pollsHtml = (d.polls || []).length ? d.polls.map(pl => {
    const resHtml = (pl.results || []).map((r, ri) => {
      const bars = Object.entries(r.counts).map(([ch, cnt]) => {
        const pct = r.totalVotes ? Math.round((cnt / r.totalVotes) * 100) : 0;
        const vs = r.votersByChoice?.[ch] || [];
        return `
          <div class="poll-result-row">
            <div class="poll-result-meta"><span><strong>${esc(ch)}</strong></span><span><b>${cnt}</b> (${pct}%)</span></div>
            <div class="poll-bar-bg"><div class="poll-bar-fill" style="width:${pct}%"></div></div>
            ${vs.length ? `<div class="voter-chips">${vs.map(v => `<span class="voter-chip">👤 ${esc(v)}</span>`).join("")}</div>` : ""}
          </div>`;
      }).join("");
      return `<div style="margin-bottom:0.85rem;"><div style="font-weight:700;font-size:0.9rem;margin-bottom:0.35rem;">Q${ri + 1}. ${esc(r.question)}</div>${bars}</div>`;
    }).join("");

    const vForm = !canVote ? "" : !pl.userVoted ? `
      <form onsubmit="submitPollVote(event,'${esc(pl.pollId)}',${pl.questions.length})">
        ${pl.questions.map((q, qi) => `
          <div class="poll-question-block">
            <div class="poll-question-title">${qi + 1}. ${esc(q.text)}</div>
            ${(q.choices || []).map(c => `<label class="poll-option-label"><input type="radio" name="q_${qi}" value="${esc(c)}" required /><span>${esc(c)}</span></label>`).join("")}
          </div>`).join("")}
        <button class="btn btn-success full-width" type="submit">✓ Cast My Vote</button>
      </form>` : `<div class="poll-voted-banner">✓ Your vote has been recorded.</div>`;

    return `
      <div class="poll-card">
        <div class="poll-card-header">
          <div><h4>${esc(pl.title)}</h4><div class="poll-meta">By ${esc(pl.createdBy || "Committee")} • ${esc(pl.createdAt)}</div></div>
          <span class="poll-pill">${esc(pl.target)} • ${pl.totalVotes || 0} Votes</span>
        </div>
        <div class="poll-body">
          ${vForm}
          <div class="poll-results-box">
            <div class="poll-results-title"><span>Live Poll Results</span><span>Total: ${pl.totalVotes || 0}</span></div>
            ${resHtml}
          </div>
        </div>
      </div>`;
  }).join("") : "<p class='muted-text'>No active polls right now.</p>";

  const expPlusPend = Number(a.expensesPlusPending ?? (Number(a.totalExpenses || 0) + Number(a.pendingMaintenanceAmount || 0)));

  return `
    ${myPendencyFlashBanner}
    ${kysmPromptBanner}
    ${bankFlashBanner}
    ${spotlight}
    <div class="dash-kpi-grid">
      <div class="dash-kpi-card kpi-bank">
        <div class="dash-kpi-label">🏦 Society Bank Account</div>
        <div class="dash-kpi-value">₹${Number(a.bankBalance || 0).toLocaleString("en-IN")}</div>
        <div class="dash-kpi-sub">Opening ₹${Number(a.openingBalance || 0).toLocaleString("en-IN")} + Rec ₹${Number(a.totalReceived || 0).toLocaleString("en-IN")}</div>
      </div>
      <div class="dash-kpi-card kpi-cash">
        <div class="dash-kpi-label">💵 Society Cash in Hand</div>
        <div class="dash-kpi-value">₹${Number(a.totalCashInHand || 0).toLocaleString("en-IN")}</div>
        <div class="dash-kpi-sub">Held by ${(a.cashHoldings || []).length} society member(s)</div>
      </div>
      <div class="dash-kpi-card kpi-expense">
        <div class="dash-kpi-label">🧾 Total Expenses</div>
        <div class="dash-kpi-value">₹${Number(a.totalExpenses || 0).toLocaleString("en-IN")}</div>
        <div class="dash-kpi-sub">This Month (${esc(a.currentYM)}): ₹${Number(a.currentMonthExpensesTotal || 0).toLocaleString("en-IN")} (${(a.currentMonthExpenses || []).length} entries)</div>
      </div>
      <div class="dash-kpi-card kpi-pending">
        <div class="dash-kpi-label">⏳ Total Pending Dues</div>
        <div class="dash-kpi-value">₹${Number(a.pendingMaintenanceAmount || 0).toLocaleString("en-IN")}</div>
        <div class="dash-kpi-sub">Current: ₹${Number(a.totalCurrentTenurePending || 0).toLocaleString("en-IN")} + Old Committee: ₹${Number(a.totalOldCommitteePending || 0).toLocaleString("en-IN")}</div>
      </div>
      <div class="dash-kpi-card ${isProfit ? "kpi-profit" : "kpi-loss"}">
        <div class="dash-kpi-label">📈 Net ${isProfit ? "Surplus (Profit)" : "Deficit (Loss)"}</div>
        <div class="dash-kpi-value">${isProfit ? "+" : "-"}₹${Math.abs(Number(a.profitLoss || 0)).toLocaleString("en-IN")}</div>
        <div class="dash-kpi-sub">${a.profitLossPercent}% • Avail ₹${Number(a.totalFundAvailable || 0).toLocaleString("en-IN")} vs Exp+Pend ₹${expPlusPend.toLocaleString("en-IN")}</div>
      </div>
      <div class="dash-kpi-card kpi-net">
        <div class="dash-kpi-label">🏛️ Total Fund Available</div>
        <div class="dash-kpi-value">₹${Number(a.totalFundAvailable || 0).toLocaleString("en-IN")}</div>
        <div class="dash-kpi-sub">+ Pending ₹${Number(a.pendingMaintenanceAmount || 0).toLocaleString("en-IN")} = ₹${Number(a.projectedFundWithPending || 0).toLocaleString("en-IN")}</div>
      </div>
    </div>

    <div class="card">
      <div class="flex-between"><h3>🤝 Society Cash Holding by Members</h3><span class="badge">Live Cash Accountability</span></div>
      ${cashHoldersHtml}
    </div>

    <!-- INTERACTIVE GRAPH FILTER BAR -->
    <div class="card" style="padding:0.95rem 1.15rem;">
      <div class="flex-between" style="margin-bottom:0.55rem;">
        <h3 style="font-size:0.98rem;">📊 Funds Available vs. Expenditures — Graph Filters</h3>
        <label style="display:inline-flex;align-items:center;gap:0.4rem;margin:0;font-size:0.82rem;cursor:pointer;">
          <input type="checkbox" id="dashIncOpening" checked onchange="drawDashboardCharts()" style="width:auto;margin:0;" />
          Include Opening Balance (₹${Number(a.openingBalance || 0).toLocaleString("en-IN")})
        </label>
      </div>
      <div class="report-filter-bar" style="margin-bottom:0;">
        <div>
          <label>Filter Mode</label>
          <select id="dashChartMode" onchange="toggleDashChartFilters();drawDashboardCharts();" style="margin:0;">
            <option value="all">All Time</option>
            <option value="date">Date Range</option>
            <option value="month">Month Wise</option>
            <option value="year">Year Wise</option>
          </select>
        </div>
        <div id="dcFromWrap" class="hidden"><label>From Date</label><input type="date" id="dashChartFrom" onchange="drawDashboardCharts()" style="margin:0;" /></div>
        <div id="dcToWrap" class="hidden"><label>To Date</label><input type="date" id="dashChartTo" onchange="drawDashboardCharts()" style="margin:0;" /></div>
        <div id="dcMonthWrap" class="hidden"><label>Select Month</label><input type="month" id="dashChartMonth" value="${esc(a.currentYM)}" onchange="drawDashboardCharts()" style="margin:0;" /></div>
        <div id="dcYearWrap" class="hidden"><label>Select Year</label><input type="number" id="dashChartYear" value="${esc(String(a.currentYM || "2026").slice(0, 4))}" min="2020" max="2035" onchange="drawDashboardCharts()" style="margin:0;" /></div>
      </div>
    </div>

    <div class="grid grid-2" style="margin-bottom:1.25rem;">
      <div class="chart-card"><h3>🥧 Total Funds Available vs. Expenditures (3D Pie)</h3><div id="dashPieChart" class="chart-box"></div></div>
      <div class="chart-card"><h3>📈 Total Funds Available vs. Expenditures (Trend)</h3><div id="dashLineChart" class="chart-box"></div></div>
    </div>

    ${upcomingExpensesCard}

    <div class="grid grid-2" style="margin-bottom:1.25rem;">
      <div class="card">
        <div class="flex-between"><h3>🧾 Current Month Expenses (${esc(a.currentYM)})</h3><span class="badge">${(a.currentMonthExpenses || []).length} Entries</span></div>
        <div class="dash-scroll-table">
          <table><thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Mode</th><th>Amount</th></tr></thead><tbody>${curExpRows || "<tr><td colspan='5'>No expenses this month.</td></tr>"}</tbody></table>
        </div>
      </div>
      <div class="card">
        <div class="flex-between">
          <h3>⏳ Pending Payments (Total: ₹${Number(a.pendingMaintenanceAmount || 0).toLocaleString("en-IN")})</h3>
          <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
            <span class="badge" style="background:#fee2e2;color:#991b1b;">${(a.pendingList || []).length} Pending</span>
            ${(STATE.user.role === "Admin" || STATE.user.subRole === "Head" || STATE.user.subRole === "Account") && (a.pendingList || []).length
              ? `<button type="button" class="pendency-broadcast-btn" onclick="publishMaintenancePendencyNotification('ALL', this)">📢 Publish Pendency Alert</button>` : ""}
          </div>
        </div>
        <div class="dash-scroll-table">
          <table><thead><tr><th>Flat</th><th>Member / Tenant</th><th>Rate</th><th>Pending (₹)</th><th>Pending Month(s)</th>${(STATE.user.role === "Admin" || STATE.user.subRole === "Head" || STATE.user.subRole === "Account") ? "<th>Alert</th>" : ""}</tr></thead><tbody>${pendingRows || "<tr><td colspan='6'>🎉 All flats up to date!</td></tr>"}</tbody></table>
        </div>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="card"><h3>📢 All Notices</h3>${noticesHtml}</div>
      <div class="card"><h3>📊 Active Polls & Live Results</h3>${pollsHtml}</div>
    </div>`;
}

/* ==================== ACCOUNTS & EXCEL STATEMENT VIEW ==================== */
function viewAccounts() {
  const a = STATE.dashData.accounts || {
    openingBalance: 0, totalReceived: 0, totalExpenses: 0, totalFundAvailable: 0,
    profitLoss: 0, profitLossPercent: 0, myTotalPaid: 0, myPendingOld: 0, receives: [], expenses: []
  };
  const isProfit = Number(a.profitLoss || 0) >= 0;

  const recRows = (a.receives || []).slice(-15).reverse().map((r, i) => `
    <tr>
      <td>${esc(String(r.Date || "").slice(0, 10))}</td>
      <td>${esc(r["Flat No."])}</td>
      <td>${esc(r["Owner Name"])}</td>
      <td>${esc(r.Category)}</td>
      <td>${esc(r["Covered Months"] || "—")}</td>
      <td>${esc(r["Payment Mode"])}</td>
      <td style="font-weight:700;color:#16a34a;">₹${Number(r.Amount || 0).toLocaleString("en-IN")}</td>
      <td><button class="btn btn-outline" type="button" style="padding:0.28rem 0.6rem;font-size:0.78rem;" onclick="downloadReceiptPdf('${esc(r["Receipt ID"] || "")}',${i},true)">📄 PDF</button></td>
    </tr>`).join("");

  const expRows = (a.expenses || []).slice(-15).reverse().map(r => `
    <tr>
      <td>${esc(String(r.Date || "").slice(0, 10))}</td>
      <td><span class="badge">${esc(r.Category)}</span></td>
      <td>${esc(r["Expense Description"] || r.Remarks || "—")}</td>
      <td>${esc(r["Vendor / Payee"])}</td>
      <td>${esc(r["Payment Mode"])}</td>
      <td>${esc(r["Bill Ref"] || "—")}</td>
      <td style="font-weight:700;color:#dc2626;">₹${Number(r.Amount || 0).toLocaleString("en-IN")}</td>
    </tr>`).join("");

  return `
    <div class="grid grid-4" style="margin-bottom:1.25rem;">
      <div class="stat-box"><h4>Total Fund Received</h4><p style="color:#16a34a;">₹${Number(a.totalReceived || 0).toLocaleString("en-IN")}</p></div>
      <div class="stat-box"><h4>Total Expenses</h4><p style="color:#dc2626;">₹${Number(a.totalExpenses || 0).toLocaleString("en-IN")}</p></div>
      <div class="stat-box"><h4>Total Fund Available (incl. Bank)</h4><p>₹${Number(a.totalFundAvailable || 0).toLocaleString("en-IN")}</p></div>
      <div class="stat-box">
        <h4>Net ${isProfit ? "Surplus (Profit)" : "Deficit (Loss)"}</h4>
        <p style="color:${isProfit ? "#16a34a" : "#dc2626"};">
          ${isProfit ? "+" : "-"}₹${Math.abs(Number(a.profitLoss || 0)).toLocaleString("en-IN")}
          <small style="font-size:0.85rem;">(${a.profitLossPercent || 0}%)</small>
        </p>
      </div>
    </div>
    ${STATE.user.role === "Member" ? `<div class="card" style="background:#fffbeb;border:1px solid #fde68a;"><strong>My Flat (${esc(STATE.user.flatNo)}):</strong> Paid: <b>₹${a.myTotalPaid.toLocaleString("en-IN")}</b> | Old Pendency: <b style="color:#dc2626;">₹${a.myPendingOld.toLocaleString("en-IN")}</b></div>` : ""}
    <div class="card">
      <h3>📥 Download Dynamic Excel Financial Statement (.xlsx)</h3>
      <p class="muted-text" style="font-size:0.82rem;margin-bottom:0.5rem;">Generates 5 formula-linked worksheets: Summary, Receipts, Payments, Bank Reconciliation &amp; Pending Maintenance.</p>
      <div class="grid grid-4" style="margin-top:0.5rem;">
        <div><label>Filter Mode</label><select id="expFilterMode" onchange="toggleExportInputs()"><option value="date">Date Range</option><option value="month">Month Wise</option><option value="year">Year Wise</option></select></div>
        <div id="expDateWrap"><label>From Date</label><input type="date" id="expFrom" /></div>
        <div id="expDateWrap2"><label>To Date</label><input type="date" id="expTo" /></div>
        <div id="expMonthWrap" class="hidden"><label>Select Month</label><input type="month" id="expMonth" /></div>
        <div id="expYearWrap" class="hidden"><label>Select Year</label><input type="number" id="expYear" value="2026" min="2020" max="2035" /></div>
      </div>
      <button class="btn btn-success" type="button" onclick="exportAccountsExcel()">📥 Download Dynamic Excel Statement</button>
    </div>
    <div class="card"><h3>Recent Receipts (Account-receive)</h3><div style="overflow-x:auto;"><table><thead><tr><th>Date</th><th>Flat</th><th>Owner</th><th>Category</th><th>Months</th><th>Mode</th><th>Amount</th><th>Receipt</th></tr></thead><tbody>${recRows || "<tr><td colspan='8'>No receipts yet.</td></tr>"}</tbody></table></div></div>
    <div class="card"><h3>Recent Expenses (Account-Expences)</h3><div style="overflow-x:auto;"><table><thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Vendor / Payee</th><th>Mode</th><th>Bill Ref</th><th>Amount</th></tr></thead><tbody>${expRows || "<tr><td colspan='7'>No expenses yet.</td></tr>"}</tbody></table></div></div>`;
}

/* ==================== ACCOUNT ENTRIES ==================== */
function viewAccountEntry() {
  const a = STATE.dashData.accounts || {};
  const flatOpts = (STATE.dashData.flats || []).map(f => `<option value="${esc(f.flatNo)}" data-owner="${esc(f.ownerName)}">${esc(f.flatNo)} — ${esc(f.ownerName)}</option>`).join("");
  const payCats = a.paymentCategories || ["Monthly Maintenance", "Dues", "Penalties", "Other"];
  const expCats = a.expenseCategories || [];
  const cashHolders = (a.cashHoldings || []).filter(h => h.amount > 0);
  const today = new Date().toISOString().slice(0, 10), curMonth = today.slice(0, 7);
  const ratesList = (a.maintenanceRates && a.maintenanceRates.length)
    ? a.maintenanceRates
    : [{ flatType: "2BHK", rate: 1300, closedPct: 50 }, { flatType: "3BHK", rate: 1500, closedPct: 50 }, { flatType: "House", rate: 1500, closedPct: 50 }];

  const defaultRegularHeads = [
    "Guard Salary", "Electricity Bill", "Garbage Box Cleaning",
    "Lift Maintenance", "Sweeper / Housekeeping", "Water / Motor / Other Regular"
  ];
  const upUnpaidList = a.upcomingExpenses || [];
  const upManageRows = upUnpaidList.map(u => `
    <tr>
      <td><span class="badge" style="background:${u.expenseType === "Regular" ? "#dbeafe;color:#1e40af" : "#f3e8ff;color:#6b21a8"};">${esc(u.expenseType)}</span></td>
      <td><b>${esc(u.title)}</b>${u.remarks ? `<br><small class="muted-text">${esc(u.remarks)}</small>` : ""}</td>
      <td><span class="badge" style="background:${u.isPastDue ? "#fee2e2;color:#991b1b" : "#fef3c7;color:#92400e"};">${u.isPastDue ? "⚠️ Overdue: " : ""}${esc(formatYMShort(u.month))}</span></td>
      <td>${esc(u.dueDate || "—")}</td>
      <td style="font-weight:700;color:#b45309;">₹${Number(u.amount || 0).toLocaleString("en-IN")}</td>
      <td style="white-space:nowrap;">
        <button type="button" class="btn btn-success" style="padding:0.26rem 0.55rem;font-size:0.76rem;" onclick="markUpcomingPaid('${esc(u.upcomingId)}','${esc(u.title)}')">✓ Mark Paid</button>
        <button type="button" class="btn btn-danger" style="padding:0.26rem 0.55rem;font-size:0.76rem;" onclick="removeUpcomingExpense('${esc(u.upcomingId)}','${esc(u.title)}')">🗑️</button>
      </td>
    </tr>`).join("");

  const cbRows = (a.cashBankLogs || []).slice(0, 10).map(l => `
    <tr>
      <td>${esc(String(l.Date || "").slice(0, 10))}</td>
      <td><span class="badge">${esc(l["Transaction Type"])}</span></td>
      <td>${esc(l["From Person"] || "Society Bank")}</td>
      <td>${esc(l["To Person / Holder"] || "Society Bank")}</td>
      <td><b>₹${Number(l.Amount || 0).toLocaleString("en-IN")}</b></td>
      <td>${esc(l["Reference / Slip No."] || "—")}</td>
      <td>${esc(l.Remarks || "—")}</td>
    </tr>`).join("");

  return `
    <div class="acct-form-card">
      <div class="acct-card-header acct-header-bank">
        <div class="acct-header-icon">🏦</div>
        <div>
          <h3>Current Balance in Society Bank Account</h3>
          <p>Flashes live on the Home Page of every portal &amp; syncs to the Dynamic Excel Statement</p>
        </div>
      </div>
      <div class="acct-card-body">
        <form onsubmit="submitBankBalance(event)">
          <div class="grid grid-4">
            <div><label for="curBankBal">Current Balance in Bank Account (₹)</label><input type="number" id="curBankBal" step="0.01" value="${Number(a.bankBalance || 0)}" required /></div>
            <div style="grid-column:span 2;"><label for="curBankNote">Bank Statement Date / Note (Optional)</label><input type="text" id="curBankNote" value="${esc(a.bankNote || "")}" placeholder="e.g., Verified as per Society Bank Passbook" /></div>
            <div style="align-self:end;"><button class="btn acct-submit-btn acct-btn-bank" style="margin:0;" type="submit">✓ Publish Bank Balance</button></div>
          </div>
          ${a.hasSharedBank ? `<small class="muted-text" style="display:block;margin-top:0.5rem;">Last published: <b>₹${Number(a.bankBalance).toLocaleString("en-IN")}</b> by ${esc(a.bankUpdatedBy)} on ${esc(a.bankUpdatedAt)}</small>` : ""}
        </form>
      </div>
    </div>

    <div class="acct-form-card">
      <div class="acct-card-header acct-header-old">
        <div class="acct-header-icon">📅</div>
        <div>
          <h3>Upcoming &amp; Regular Unpaid Expenses (Displayed on Everyone's Home Dashboard)</h3>
          <p>6 editable regular monthly expense heads + uncertain near-future expenses. Unpaid past months carry forward automatically until Paid.</p>
        </div>
      </div>
      <div class="acct-card-body">
        <form onsubmit="submitRegularUpcoming(event)">
          <div class="flex-between" style="margin-bottom:0.65rem;">
            <strong style="font-size:0.88rem;color:#0f172a;">1. Monthly Regular Expenses (Fill amounts &gt; 0 only for unpaid bills)</strong>
            <div style="display:flex;align-items:center;gap:0.5rem;">
              <label style="margin:0;">Billing Month:</label>
              <input type="month" id="upRegMonth" value="${curMonth}" style="width:auto;margin:0;" required />
            </div>
          </div>
          ${defaultRegularHeads.map((head, i) => `
            <div class="grid grid-4 up-reg-row" style="align-items:end;margin-bottom:0.45rem;">
              <div style="grid-column:span 2;"><label>Regular Expense #${i + 1}</label><input class="ur-title" value="${esc(head)}" /></div>
              <div><label>Amount (₹)</label><input type="number" class="ur-amt" min="0" step="0.01" placeholder="0" /></div>
              <div><label>Expected Due Date</label><input type="date" class="ur-due" /></div>
            </div>`).join("")}
          <button type="submit" class="btn acct-btn-old" style="margin-top:0.5rem;">✓ Publish Regular Unpaid Expenses</button>
        </form>

        <hr style="border:none;border-top:1px solid #e2e8f0;margin:1.25rem 0;" />

        <form onsubmit="submitUncertainUpcoming(event)">
          <strong style="font-size:0.88rem;color:#0f172a;display:block;margin-bottom:0.6rem;">2. Add Uncertain / Near-Future Upcoming Expense</strong>
          <div class="grid grid-4">
            <div><label>Expense Title</label><input id="upUncTitle" required placeholder="e.g., Tank Cleaning, Painting" /></div>
            <div><label>Month</label><input type="month" id="upUncMonth" value="${curMonth}" required /></div>
            <div><label>Estimated Amount (₹)</label><input type="number" id="upUncAmt" min="1" step="0.01" required placeholder="0.00" /></div>
            <div><label>Expected Date</label><input type="date" id="upUncDue" /></div>
            <div style="grid-column:span 3;"><label>Remarks</label><input id="upUncRem" placeholder="Optional details" /></div>
            <div style="align-self:end;"><button type="submit" class="btn btn-success full-width">✓ Add Uncertain Expense</button></div>
          </div>
        </form>

        <div style="margin-top:1.15rem;">
          <strong style="font-size:0.86rem;">Currently Unpaid on Dashboard (${upUnpaidList.length})</strong>
          <div class="dash-scroll-table">
            <table><thead><tr><th>Type</th><th>Title</th><th>Month</th><th>Due Date</th><th>Amount</th><th>Action</th></tr></thead><tbody>${upManageRows || "<tr><td colspan='6'>No unpaid upcoming expenses.</td></tr>"}</tbody></table>
          </div>
        </div>
      </div>
    </div>

    <div class="acct-form-card">
      <div class="acct-card-header acct-header-old">
        <div class="acct-header-icon">🏷️</div>
        <div>
          <h3>Maintenance Rates Database (Maintenance_Rates Sheet)</h3>
          <p>Auto-applies rates using Column G (2BHK/3BHK/House) &amp; Column H (Open/Closed → Half Rate) in FLAT Details</p>
        </div>
      </div>
      <div class="acct-card-body">
        <form onsubmit="submitMaintenanceRates(event)">
          <div style="max-width:260px;margin-bottom:0.75rem;">
            <label for="maintStartMonth">Pendency Tracking Start Month</label>
            <input type="month" id="maintStartMonth" value="${esc(a.maintenanceStartMonth || curMonth)}" />
          </div>
          <div id="maintRatesRows">
            ${ratesList.map(r => `
              <div class="grid grid-4 maint-rate-row" style="align-items:end;margin-bottom:0.5rem;">
                <div><label>Flat Type (Col G)</label><input class="mr-type" value="${esc(r.flatType)}" required /></div>
                <div><label>Monthly Rate (₹)</label><input type="number" class="mr-rate" value="${Number(r.rate || 0)}" min="0" required /></div>
                <div><label>Closed Flat % (Col H)</label><input type="number" class="mr-pct" value="${Number(r.closedPct ?? 50)}" min="0" max="100" required /></div>
                <div><button type="button" class="btn btn-danger" style="padding:0.55rem 0.8rem;" onclick="this.closest('.maint-rate-row').remove()">Remove</button></div>
              </div>`).join("")}
          </div>
          <div style="display:flex;gap:0.75rem;flex-wrap:wrap;margin-top:0.75rem;">
            <button type="button" class="btn btn-outline" onclick="addMaintRateRow()">+ Add Flat Type</button>
            <button type="submit" class="btn btn-success">✓ Save Rates to Database Sheet</button>
          </div>
        </form>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="acct-form-card">
        <div class="acct-card-header acct-header-receipt"><div class="acct-header-icon">💰</div><div><h3>Record Receipt (Account-receive)</h3><p>Current, Advance &amp; Old Dues with Duplicate Protection</p></div></div>
        <div class="acct-card-body"><form onsubmit="submitReceipt(event)">
          <div id="flatStatusBanner" class="flat-status-strip"></div>
          <div class="acct-field-grid">
            <div><label>Date</label><input type="date" id="rDate" value="${today}" max="${today}" required /></div>
            <div><label>Flat No. &amp; Owner</label><select id="rFlat" onchange="onReceiptFlatChange()" required>${flatOpts}</select></div>
            <div><label>Paid By</label><select id="rPaidBy"><option value="Owner">Flat Owner</option><option value="Tenant">Tenant</option></select></div>
            <div><label>Payment Category</label><select id="rCat" onchange="onReceiptScenarioChange()" required>${payCats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}</select></div>
            <div id="rMaintTypeWrap" class="acct-field-full"><label>Payment Scenario</label>
              <select id="rMaintType" onchange="onReceiptScenarioChange()">
                <option value="Current Maintenance Only">1. Current Maintenance Only</option>
                <option value="Advance Maintenance">2. Advance Maintenance (Multiple Months)</option>
                <option value="Old Dues + Current Maintenance">3. Old Dues + Current Maintenance</option>
                <option value="Old Dues + Current + Advance Maintenance">4. Old Dues + Current + Advance Maintenance</option>
                <option value="Old Dues Only">5. Old Dues Only</option>
              </select>
            </div>
            <div id="rCurMonthWrap" class="acct-field-full"><label>Maintenance Month</label><input type="month" id="rCurMonth" value="${curMonth}" max="${curMonth}" /></div>
            <div id="rFromMonthWrap" class="hidden"><label>From Month</label><input type="month" id="rFromMonth" value="${curMonth}" /></div>
            <div id="rToMonthWrap" class="hidden"><label>To Month</label><input type="month" id="rToMonth" value="${curMonth}" /></div>
            <div id="rOldDuesAmtWrap" class="hidden"><label>Old Dues Amount (₹)</label><input type="number" id="rOldDuesAmt" min="0" step="0.01" value="0" oninput="recalcReceiptTotal()" /></div>
            <div id="rMaintAmtWrap" class="hidden"><label>Maintenance Amount (₹)</label><input type="number" id="rMaintAmt" min="0" step="0.01" value="0" oninput="recalcReceiptTotal()" /></div>
            <div class="acct-field-full"><label>Payment Description</label><input id="rDesc" required placeholder="e.g., Dec 2026 maintenance" /></div>
            <div><label>Payment Mode</label><select id="rMode" onchange="updateRefPlaceholder('rMode','rTxRef')"><option value="UPI">UPI</option><option value="Bank Transfer">Bank Transfer</option><option value="Cheque">Cheque</option><option value="DD">DD</option><option value="Cash">Cash</option></select></div>
            <div><label>Transaction / UPI / Cheque Ref</label><input id="rTxRef" placeholder="Enter UPI Transaction ID" /></div>
            <div><label>Total Amount (₹)</label><input type="number" id="rAmt" min="1" step="0.01" required placeholder="0.00" /></div>
            <div><label>Remarks</label><input id="rRem" placeholder="Optional notes" /></div>
          </div>
          <button class="btn acct-submit-btn acct-btn-receipt" type="submit">✓ Save Receipt Entry</button>
        </form></div>
      </div>

      <div class="acct-form-card">
        <div class="acct-card-header acct-header-expense"><div class="acct-header-icon">🧾</div><div><h3>Record Expense (Account-Expences)</h3><p>Pay from Society Bank or Member Cash Holding (Auto-clears linked Upcoming Expense)</p></div></div>
        <div class="acct-card-body"><form onsubmit="submitExpense(event)">
          <div class="acct-field-grid">
            <div class="acct-field-full">
              <label>Link &amp; Auto-Clear Upcoming Unpaid Expense (Optional)</label>
              <select id="eUpcomingId" onchange="onSelectUpcomingForExpense()">
                <option value="">-- Not linked to an upcoming expense --</option>
                ${upUnpaidList.map(u => `<option value="${esc(u.upcomingId)}" data-title="${esc(u.title)}" data-amt="${u.amount}">${esc(u.title)} — ${esc(formatYMShort(u.month))} (₹${Number(u.amount).toLocaleString("en-IN")})</option>`).join("")}
              </select>
            </div>
            <div><label>Date</label><input type="date" id="eDate" value="${today}" max="${today}" required /></div>
            <div><label>Expense Category</label><select id="eCat" required>${expCats.length ? `<option value="">-- Select --</option>` + expCats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("") : `<option value="">-- Add category below --</option>`}</select></div>
            <div class="acct-field-full"><label>Expense Description</label><input id="eDesc" required placeholder="Describe the expense" /></div>
            <div class="acct-field-full"><label>Vendor / Payee</label><input id="eVendor" required placeholder="e.g., JVVNL, Guard" /></div>
            <div><label>Payment Mode (Incl. Cash Holders)</label>
              <select id="eMode" onchange="updateRefPlaceholder('eMode','eTxRef')">
                <option value="Bank Transfer">Bank Transfer</option><option value="UPI">UPI</option><option value="Cheque">Cheque</option><option value="DD">DD</option><option value="Cash">Cash (General)</option>
                ${cashHolders.map(h => `<option value="Cash - ${esc(h.name)}">💵 Cash Held by: ${esc(h.name)} (Bal: ₹${Number(h.amount).toLocaleString("en-IN")})</option>`).join("")}
              </select>
            </div>
            <div><label>Transaction / UPI / Cheque Ref</label><input id="eTxRef" placeholder="Enter Bank Ref / UTR" /></div>
            <div><label>Amount (₹)</label><input type="number" id="eAmt" min="1" step="0.01" required placeholder="0.00" /></div>
            <div><label>Bill / Invoice Ref</label><input id="eRef" placeholder="Invoice no." /></div>
          </div>
          <button class="btn acct-submit-btn acct-btn-expense" type="submit">✓ Save Expense Entry</button>
        </form></div>
      </div>
    </div>

    <div class="acct-form-card">
      <div class="acct-card-header acct-header-bank"><div class="acct-header-icon">🤝</div><div><h3>Bank Cash Withdrawal, Deposit &amp; Member Cash Handover</h3><p>Active cash holders appear in Transaction Type and auto-hide when balance reaches ₹0</p></div></div>
      <div class="acct-card-body">
        <form onsubmit="submitCashBank(event)">
          <div class="grid grid-4">
            <div><label>Date</label><input type="date" id="cbDate" value="${today}" max="${today}" required /></div>
            <div><label>Transaction Type</label>
              <select id="cbType" onchange="onCashBankTypeChange()">
                <option value="Bank Withdrawal (Handover Cash)">🏦 Bank Withdrawal (Handover Cash)</option>
                <option value="Cash Deposit to Bank">🏛️ Cash Deposit to Bank</option>
                ${cashHolders.map(h => `<option value="HANDOVER_FROM::${esc(h.name)}" data-bal="${h.amount}">🤝 Handover from: ${esc(h.name)} (Bal: ₹${Number(h.amount).toLocaleString("en-IN")})</option>`).join("")}
              </select>
            </div>
            <div id="cbFromWrap" class="hidden"><label>Cash Deposited By</label><select id="cbFrom"><option value="">-- Select Holder --</option>${cashHolders.map(h => `<option value="${esc(h.name)}">${esc(h.name)} (Bal: ₹${Number(h.amount).toLocaleString("en-IN")})</option>`).join("")}</select></div>
            <div id="cbToWrap"><label>Cash Handed Over To (Holder Name)</label><select id="cbTo" required></select></div>
            <div><label>Amount (₹) <span id="cbMaxHint" style="color:#b45309;"></span></label><input type="number" id="cbAmt" min="1" step="0.01" required placeholder="0.00" /></div>
            <div><label>Slip / Cheque Ref</label><input id="cbRef" placeholder="Optional" /></div>
            <div style="grid-column:span 2;"><label>Purpose / Remarks</label><input id="cbRem" placeholder="Purpose" /></div>
          </div>
          <button class="btn acct-submit-btn acct-btn-bank" style="max-width:340px;" type="submit">✓ Save Cash / Bank Movement</button>
        </form>
        <div style="margin-top:1.25rem;overflow-x:auto;"><table><thead><tr><th>Date</th><th>Type</th><th>From</th><th>To / Holder</th><th>Amount</th><th>Ref</th><th>Remarks</th></tr></thead><tbody>${cbRows || "<tr><td colspan='7'>No movements yet.</td></tr>"}</tbody></table></div>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="card"><h3>⚙️ Manage Payment Categories</h3><div style="display:flex;gap:0.5rem;margin-top:0.5rem;"><input id="newPayCatInput" placeholder="New Category..." style="margin:0;" /><button class="btn btn-success" type="button" onclick="handleCategoryChange('payment','add')">+ Add</button></div><div class="cat-chip-wrap">${payCats.map(c => `<span class="cat-chip">${esc(c)} <button type="button" onclick="handleCategoryChange('payment','delete','${esc(c)}')">&times;</button></span>`).join("")}</div></div>
      <div class="card"><h3>⚙️ Manage Expense Categories</h3><div style="display:flex;gap:0.5rem;margin-top:0.5rem;"><input id="newExpCatInput" placeholder="New Category..." style="margin:0;" /><button class="btn btn-danger" type="button" onclick="handleCategoryChange('expense','add')">+ Add</button></div><div class="cat-chip-wrap">${expCats.map(c => `<span class="cat-chip">${esc(c)} <button type="button" onclick="handleCategoryChange('expense','delete','${esc(c)}')">&times;</button></span>`).join("") || "<small class='muted-text'>No categories yet.</small>"}</div></div>
    </div>

    <div class="acct-form-card">
      <div class="acct-card-header acct-header-old"><div class="acct-header-icon">🏛️</div><div><h3>Old Account (Opening Balance &amp; Member Pendency)</h3></div></div>
      <div class="acct-card-body"><form onsubmit="submitOldAccount(event)"><div class="grid grid-4"><div><label>Record Type</label><select id="oType"><option value="MEMBER_PENDENCY">Member Pendency</option><option value="COMMITTEE_OPENING_BALANCE">Last Committee Opening Balance</option></select></div><div><label>Flat No (or ALL)</label><input id="oFlat" placeholder="101 or ALL" required /></div><div><label>Description</label><input id="oDesc" required /></div><div><label>Amount (₹)</label><input type="number" id="oAmt" min="0" step="0.01" required /></div></div><button class="btn acct-submit-btn acct-btn-old" style="max-width:260px;" type="submit">+ Add to Old Account</button></form></div>
    </div>`;
}

function addMaintRateRow() {
  const box = $("maintRatesRows");
  if (!box) return;
  const div = document.createElement("div");
  div.className = "grid grid-4 maint-rate-row";
  div.style.cssText = "align-items:end;margin-bottom:0.5rem;";
  div.innerHTML = `
    <div><label>Flat Type (Col G)</label><input class="mr-type" placeholder="e.g., 4BHK / Penthouse" required /></div>
    <div><label>Monthly Rate (₹)</label><input type="number" class="mr-rate" value="1500" min="0" required /></div>
    <div><label>Closed Flat % (Col H)</label><input type="number" class="mr-pct" value="50" min="0" max="100" required /></div>
    <div><button type="button" class="btn btn-danger" style="padding:0.55rem 0.8rem;" onclick="this.closest('.maint-rate-row').remove()">Remove</button></div>`;
  box.appendChild(div);
}

function getSocietyMemberNames() {
  const a = STATE.dashData?.accounts || {};
  return [...new Set([
    ...(STATE.publicData?.committee || []).map(c => c.name),
    ...(STATE.dashData?.flats || []).map(f => f.ownerName),
    ...(a.cashHoldings || []).map(h => h.name)
  ].map(n => String(n || "").trim()).filter(Boolean))].sort();
}

function populateCashToDropdown(ex = "") {
  const s = $("cbTo");
  if (!s) return;
  const exL = String(ex || "").trim().toLowerCase();
  s.innerHTML = `<option value="">-- Select Member --</option>` +
    getSocietyMemberNames().filter(n => n.toLowerCase() !== exL).map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
}

function onCashBankTypeChange() {
  const ts = $("cbType"), t = ts?.value || "", fw = $("cbFromWrap"), tw = $("cbToWrap");
  const fs = $("cbFrom"), toS = $("cbTo"), ai = $("cbAmt"), mh = $("cbMaxHint");
  if (!fw || !tw) return;
  if (mh) mh.textContent = "";
  if (ai) ai.removeAttribute("max");
  if (t.startsWith("HANDOVER_FROM::")) {
    const h = t.replace("HANDOVER_FROM::", ""), bal = Number(ts.options[ts.selectedIndex]?.dataset.bal || 0);
    fw.classList.add("hidden"); tw.classList.remove("hidden");
    if (fs) fs.required = false; if (toS) toS.required = true;
    populateCashToDropdown(h);
    if (ai && bal > 0) ai.max = bal;
    if (mh && bal > 0) mh.textContent = `(Max: ₹${bal.toLocaleString("en-IN")})`;
  } else if (t === "Cash Deposit to Bank") {
    fw.classList.remove("hidden"); tw.classList.add("hidden");
    if (fs) fs.required = true; if (toS) toS.required = false;
  } else {
    fw.classList.add("hidden"); tw.classList.remove("hidden");
    if (fs) fs.required = false; if (toS) toS.required = true;
    populateCashToDropdown("");
  }
}

function onReceiptFlatChange() {
  const f = $("rFlat")?.value, a = STATE.dashData?.accounts || {}, b = $("flatStatusBanner"), pb = $("rPaidBy");
  if (!f || !b) return;
  const pm = a.paidMonthsByFlat?.[f] || [], op = a.oldPendingByFlat?.[f] || 0, at = a.activeTenantByFlat?.[f] || "";
  const ri = a.flatRateMap?.[f] || { flatType: "3BHK", flatStatus: "Open", isClosed: false, applicableRate: 1500 };

  if (pb) pb.innerHTML = `<option value="Owner">Flat Owner (Member)</option><option value="${at ? "Tenant: " + esc(at) : "Tenant"}">Current Tenant${at ? " (" + esc(at) + ")" : ""}</option>`;
  b.innerHTML = `
    <strong>Flat ${esc(f)} (${esc(ri.flatType)} • ${ri.isClosed ? "Closed — Half Rate" : esc(ri.flatStatus)}):</strong>
    Monthly Rate: <b>₹${Number(ri.applicableRate).toLocaleString("en-IN")}</b> |
    Old Dues: <b style="color:${op > 0 ? "#dc2626" : "#16a34a"};">₹${op.toLocaleString("en-IN")}</b>${at ? ` | Tenant: <b>${esc(at)}</b>` : ""}
    <br><strong>Paid Months:</strong> ${pm.length ? pm.map(m => `<span class="badge" style="margin-right:4px;">${esc(m)}</span>`).join("") : "None"}`;

  const oi = $("rOldDuesAmt");
  if (oi) oi.value = op > 0 ? op : 0;
  const amtEl = $("rAmt");
  if (amtEl) amtEl.value = ri.applicableRate;
}

function onReceiptScenarioChange() {
  const cat = ($("rCat")?.value || "").toLowerCase(), isM = cat.includes("maintenance") || cat === "dues";
  $("rMaintTypeWrap")?.classList.toggle("hidden", !isM);
  const t = $("rMaintType")?.value || "";
  const sS = isM && (t === "Current Maintenance Only" || t === "Old Dues + Current Maintenance");
  const sR = isM && (t === "Advance Maintenance" || t === "Old Dues + Current + Advance Maintenance");
  const sO = isM && (t.includes("Old Dues") || cat === "dues");
  const sMt = isM && t.includes("Old Dues") && t !== "Old Dues Only";
  $("rCurMonthWrap")?.classList.toggle("hidden", !sS);
  $("rFromMonthWrap")?.classList.toggle("hidden", !sR);
  $("rToMonthWrap")?.classList.toggle("hidden", !sR);
  $("rOldDuesAmtWrap")?.classList.toggle("hidden", !sO);
  $("rMaintAmtWrap")?.classList.toggle("hidden", !sMt);
  if (sO || sMt) recalcReceiptTotal();
}

function recalcReceiptTotal() {
  const v = Number($("rOldDuesAmt")?.value || 0) + Number($("rMaintAmt")?.value || 0);
  const el = $("rAmt");
  if (el && v > 0) el.value = v;
}

function updateRefPlaceholder(mId, rId) {
  const m = $(mId)?.value || "", el = $(rId);
  if (!el) return;
  const map = { UPI: "Enter UPI Transaction ID", "Bank Transfer": "Enter Bank Ref / UTR", Cheque: "Enter Cheque No.", DD: "Enter DD No.", Cash: "Cash Receipt No." };
  el.placeholder = m.startsWith("Cash -") ? "Cash Voucher Ref" : (map[m] || "Ref No.");
}

/* ==================== PREVIOUS COMMITTEE PENDENCY (HEAD / ACCOUNT / ADMIN) ==================== */
function expandMonthsClient(fromYM, toYM) {
  if (!fromYM) return [];
  if (!toYM || toYM < fromYM) return [fromYM];
  const [fy, fm] = fromYM.split("-").map(Number);
  const [ty, tm] = toYM.split("-").map(Number);
  const out = [];
  let y = fy, m = fm;
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) { m = 1; y++; }
    if (out.length > 60) break;
  }
  return out;
}

function viewPrevPendency() {
  const flats = STATE.dashData.flats || [];
  const recs = STATE.dashData.oldPendencyRecords || [];
  const ed = STATE.editingPendency;
  const flatOpts = flats.map(f =>
    `<option value="${esc(f.flatNo)}" data-owner="${esc(f.ownerName)}" ${ed && ed.flatNo === f.flatNo ? "selected" : ""}>${esc(f.flatNo)} — ${esc(f.ownerName)} (${esc(f.flatType || "Flat")})</option>`
  ).join("");

  const curYear = Number(new Date().toISOString().slice(0, 4));
  const yearOpts = [curYear - 3, curYear - 2, curYear - 1, curYear].map(y =>
    `<option value="${y}" ${y === curYear ? "selected" : ""}>${y}</option>`
  ).join("");

  const rowsHtml = recs.map(r => {
    const isCleared = String(r.status || "").trim() === "Cleared";
    const monthsDisplay = (r.pendingMonths || []).length
      ? r.pendingMonths.map(m => `<span class="badge" style="margin:2px;">${esc(formatYMShort(m))}</span>`).join("")
      : "<small class='muted-text'>Lump-sum</small>";
    return `
      <tr>
        <td><b>${esc(r.flatNo)}</b></td>
        <td>${esc(r.ownerName)}</td>
        <td>${monthsDisplay}</td>
        <td>${esc(r.description || "—")}</td>
        <td style="font-weight:700;color:${isCleared ? "#16a34a" : "#dc2626"};">₹${Number(r.amount || 0).toLocaleString("en-IN")}</td>
        <td><span class="badge" style="background:${isCleared ? "#dcfce7" : "#fee2e2"};color:${isCleared ? "#166534" : "#991b1b"};">${esc(r.status)}</span></td>
        <td><small class="muted-text">${esc(r.updatedBy || "—")}<br>${esc(r.updatedAt || "")}</small></td>
        <td style="white-space:nowrap;">
          <button class="btn btn-outline" type="button" style="padding:0.28rem 0.55rem;font-size:0.76rem;" onclick="editPrevPendency(${Number(r._row)},'${esc(r.pendencyId)}')">✏️ Edit</button>
          ${!isCleared ? `<button class="btn btn-success" type="button" style="padding:0.28rem 0.55rem;font-size:0.76rem;" onclick="quickClearPrevPendency(${Number(r._row)},'${esc(r.pendencyId)}')">✓ Clear</button>` : ""}
          <button class="btn btn-danger" type="button" style="padding:0.28rem 0.55rem;font-size:0.76rem;" onclick="removePrevPendency(${Number(r._row)},'${esc(r.pendencyId)}','${esc(r.flatNo)}')">🗑️</button>
        </td>
      </tr>`;
  }).join("");

  return `
    <div class="acct-form-card">
      <div class="acct-card-header acct-header-old">
        <div class="acct-header-icon">📌</div>
        <div>
          <h3>${ed ? `Edit Previous Committee Pendency — Flat ${esc(ed.flatNo)}` : "Add / Update Previous Committee Pendency"}</h3>
          <p>Mark continuous unpaid periods OR select individual part-way unpaid months (accessible to Head, Account &amp; Admin)</p>
        </div>
      </div>
      <div class="acct-card-body">
        <form onsubmit="submitPrevPendency(event)">
          <div id="ppFlatInfo" class="flat-status-strip"></div>

          <div class="acct-field-grid">
            <div>
              <label for="ppFlat">Select Flat No.</label>
              <select id="ppFlat" onchange="onPrevPendFlatChange(false)" required>${flatOpts}</select>
            </div>
            <div>
              <label for="ppStatus">Pendency Status</label>
              <select id="ppStatus">
                <option value="Pending" ${!ed || ed.status === "Pending" ? "selected" : ""}>Pending</option>
                <option value="Partially Paid" ${ed && ed.status === "Partially Paid" ? "selected" : ""}>Partially Paid</option>
                <option value="Cleared" ${ed && ed.status === "Cleared" ? "selected" : ""}>Cleared</option>
              </select>
            </div>

            <div>
              <label for="ppFrom">Continuous Range: From Month</label>
              <input type="month" id="ppFrom" value="${curYear}-01" />
            </div>
            <div>
              <label for="ppTo">Continuous Range: To Month</label>
              <div style="display:flex;gap:0.5rem;">
                <input type="month" id="ppTo" value="${new Date().toISOString().slice(0, 7)}" style="flex:1;" />
                <button type="button" class="btn btn-outline" style="white-space:nowrap;" onclick="applyContinuousMonths()">+ Select Range</button>
              </div>
            </div>

            <div>
              <label for="ppYearLoad">Part-Way Picker: Load Full Year</label>
              <div style="display:flex;gap:0.5rem;">
                <select id="ppYearLoad" style="flex:1;">${yearOpts}</select>
                <button type="button" class="btn btn-outline" style="white-space:nowrap;" onclick="loadYearMonthChips()">Load 12 Months</button>
              </div>
            </div>
            <div>
              <label for="ppSingleMonth">Add Single Specific Month</label>
              <div style="display:flex;gap:0.5rem;">
                <input type="month" id="ppSingleMonth" value="${new Date().toISOString().slice(0, 7)}" style="flex:1;" />
                <button type="button" class="btn btn-outline" style="white-space:nowrap;" onclick="addSinglePrevMonth()">+ Add Month</button>
              </div>
            </div>

            <div class="acct-field-full">
              <div class="flex-between">
                <label style="margin:0;">Unpaid Months Selected (<span id="ppMonthCount">0</span>) — Click any month to toggle Paid / Pending</label>
                <button type="button" class="btn btn-outline" style="padding:0.2rem 0.55rem;font-size:0.75rem;" onclick="clearSelectedPrevMonths()">Clear All Months</button>
              </div>
              <div id="ppMonthsGrid" class="month-toggle-grid"></div>
            </div>

            <div>
              <label for="ppRate">Monthly Rate for These Months (₹)</label>
              <input type="number" id="ppRate" min="0" step="1" value="${ed ? Number(ed.ratePerMonth || 0) : 1500}" oninput="recalcPrevPendAmount()" />
            </div>
            <div>
              <label for="ppAmt">Total Pending Amount (₹)</label>
              <input type="number" id="ppAmt" min="0" step="0.01" value="${ed ? Number(ed.amount || 0) : 0}" required />
            </div>

            <div class="acct-field-full">
              <label for="ppDesc">Remarks / Description</label>
              <input id="ppDesc" value="${ed ? esc(ed.description) : ""}" placeholder="e.g., Unpaid maintenance from previous committee (continuous or part-way months)" />
            </div>
          </div>

          <div style="display:flex;gap:0.75rem;flex-wrap:wrap;margin-top:1rem;">
            <button class="btn acct-btn-old" type="submit" style="min-width:240px;">${ed ? "✓ Update Pendency Record" : "✓ Save Previous Committee Pendency"}</button>
            ${ed ? `<button type="button" class="btn btn-outline" onclick="STATE.editingPendency=null;STATE.prevPendMonths=new Set();renderActiveTab();">Cancel Edit</button>` : ""}
          </div>
        </form>
      </div>
    </div>

    <div class="card">
      <div class="flex-between">
        <h3>📋 Previous Committee Pendency Records (${recs.length})</h3>
        <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
          <button type="button" class="pendency-broadcast-btn" onclick="publishMaintenancePendencyNotification('ALL', this)">📢 Publish Maintenance Pendency Notification</button>
          <span class="badge">Synced to Old Account Sheet &amp; Mobile Push</span>
        </div>
      </div>
      <div style="overflow-x:auto;">
        <table>
          <thead><tr><th>Flat</th><th>Owner</th><th>Pending Month(s)</th><th>Remarks</th><th>Amount</th><th>Status</th><th>Updated By</th><th>Actions</th></tr></thead>
          <tbody>${rowsHtml || "<tr><td colspan='8'>No previous committee pendency records added yet.</td></tr>"}</tbody>
        </table>
      </div>
    </div>`;
}

function onPrevPendFlatChange(isInitial) {
  const fNo = $("ppFlat")?.value;
  const a = STATE.dashData?.accounts || {};
  const infoEl = $("ppFlatInfo");
  if (!fNo || !infoEl) return;

  const ri = a.flatRateMap?.[fNo] || { flatType: "3BHK", flatStatus: "Open", isClosed: false, applicableRate: 1500 };
  const oldTot = a.oldPendingByFlat?.[fNo] || 0;
  infoEl.innerHTML = `<strong>Flat ${esc(fNo)} (${esc(ri.flatType)} • ${ri.isClosed ? "Closed — Half Rate" : esc(ri.flatStatus)}):</strong> Current Rate: <b>₹${Number(ri.applicableRate).toLocaleString("en-IN")}/mo</b> | Existing Previous Pendency: <b style="color:${oldTot > 0 ? "#dc2626" : "#16a34a"};">₹${oldTot.toLocaleString("en-IN")}</b>`;

  if (!isInitial || !STATE.editingPendency) {
    if ($("ppRate")) $("ppRate").value = ri.applicableRate;
  }
  if (isInitial && STATE.editingPendency) {
    STATE.prevPendMonths = new Set(STATE.editingPendency.pendingMonths || []);
    if (!Number($("ppRate")?.value)) $("ppRate").value = ri.applicableRate;
  }
  renderPrevPendChips();
}

function renderPrevPendChips(extraPool = []) {
  const grid = $("ppMonthsGrid");
  if (!grid) return;
  const pool = [...new Set([...STATE.prevPendMonths, ...extraPool])].sort();
  $("ppMonthCount").textContent = STATE.prevPendMonths.size;

  if (!pool.length) {
    grid.innerHTML = `<small class="muted-text">Use <b>+ Select Range</b> (continuous), <b>Load 12 Months</b> (part-way), or <b>+ Add Month</b> above to mark unpaid months — or enter a lump-sum amount directly below.</small>`;
    return;
  }

  grid.dataset.pool = JSON.stringify(pool);
  grid.innerHTML = pool.map(ym => {
    const sel = STATE.prevPendMonths.has(ym);
    return `<span class="month-toggle-chip ${sel ? "selected" : ""}" onclick="togglePrevPendMonth('${esc(ym)}')">${sel ? "✓ " : ""}${esc(formatYMShort(ym))}</span>`;
  }).join("");
}

function togglePrevPendMonth(ym) {
  if (STATE.prevPendMonths.has(ym)) STATE.prevPendMonths.delete(ym);
  else STATE.prevPendMonths.add(ym);
  let pool = [];
  try { pool = JSON.parse($("ppMonthsGrid")?.dataset.pool || "[]"); } catch (e) {}
  renderPrevPendChips(pool);
  recalcPrevPendAmount();
}

function applyContinuousMonths() {
  const from = $("ppFrom")?.value, to = $("ppTo")?.value;
  if (!from || !to) return alert("Please pick both From Month and To Month.");
  if (to < from) return alert("To Month cannot be earlier than From Month.");
  const list = expandMonthsClient(from, to);
  list.forEach(ym => STATE.prevPendMonths.add(ym));
  renderPrevPendChips(list);
  recalcPrevPendAmount();
}

function loadYearMonthChips() {
  const yr = $("ppYearLoad")?.value || new Date().toISOString().slice(0, 4);
  const yearMonths = Array.from({ length: 12 }, (_, i) => `${yr}-${String(i + 1).padStart(2, "0")}`);
  let pool = [];
  try { pool = JSON.parse($("ppMonthsGrid")?.dataset.pool || "[]"); } catch (e) {}
  renderPrevPendChips([...pool, ...yearMonths]);
}

function addSinglePrevMonth() {
  const ym = $("ppSingleMonth")?.value;
  if (!ym) return;
  STATE.prevPendMonths.add(ym);
  let pool = [];
  try { pool = JSON.parse($("ppMonthsGrid")?.dataset.pool || "[]"); } catch (e) {}
  renderPrevPendChips([...pool, ym]);
  recalcPrevPendAmount();
}

function clearSelectedPrevMonths() {
  STATE.prevPendMonths = new Set();
  const grid = $("ppMonthsGrid");
  if (grid) grid.dataset.pool = "[]";
  renderPrevPendChips([]);
  recalcPrevPendAmount();
}

function recalcPrevPendAmount() {
  const count = STATE.prevPendMonths.size;
  const rate = Number($("ppRate")?.value || 0);
  if (count > 0 && $("ppAmt")) {
    $("ppAmt").value = Math.round(count * rate * 100) / 100;
  }
}

function editPrevPendency(rowIdx, pendencyId) {
  const rec = (STATE.dashData.oldPendencyRecords || []).find(r => (pendencyId && r.pendencyId === pendencyId) || r._row === rowIdx);
  if (!rec) return;
  STATE.editingPendency = rec;
  STATE.prevPendMonths = new Set(rec.pendingMonths || []);
  renderActiveTab();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function submitPrevPendency(e) {
  e.preventDefault();
  const btn = e.target.querySelector("button[type='submit']");
  if (btn?.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = "Saving..."; }
  try {
    const sel = $("ppFlat");
    const ownerName = sel.options[sel.selectedIndex]?.dataset.owner || "";
    const ed = STATE.editingPendency;
    const res = await apiCall({
      action: "savePreviousPendency",
      rowIndex: ed ? ed._row : 0,
      pendencyId: ed ? ed.pendencyId : "",
      flatNo: sel.value,
      ownerName,
      pendingMonths: [...STATE.prevPendMonths].sort(),
      ratePerMonth: Number($("ppRate")?.value || 0),
      amount: Number($("ppAmt")?.value || 0),
      status: $("ppStatus").value,
      description: $("ppDesc").value.trim()
    });
    alert(res.ok ? res.message : res.error);
    if (res.ok) {
      STATE.editingPendency = null;
      STATE.prevPendMonths = new Set();
      await refreshDashboard(true);
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "✓ Save Previous Committee Pendency"; }
  }
}

async function quickClearPrevPendency(rowIdx, pendencyId) {
  const rec = (STATE.dashData.oldPendencyRecords || []).find(r => (pendencyId && r.pendencyId === pendencyId) || r._row === rowIdx);
  if (!rec || !confirm(`Mark previous committee pendency for Flat ${rec.flatNo} (₹${Number(rec.amount).toLocaleString("en-IN")}) as Cleared?`)) return;
  const res = await apiCall({
    action: "savePreviousPendency",
    rowIndex: rec._row,
    pendencyId: rec.pendencyId,
    flatNo: rec.flatNo,
    ownerName: rec.ownerName,
    pendingMonths: rec.pendingMonths || [],
    ratePerMonth: rec.ratePerMonth || 0,
    amount: 0,
    status: "Cleared",
    description: rec.description
  });
  alert(res.ok ? res.message : res.error);
  if (res.ok) await refreshDashboard(true);
}

async function removePrevPendency(rowIdx, pendencyId, flatNo) {
  if (!confirm(`Delete this previous committee pendency record for Flat ${flatNo}?`)) return;
  const res = await apiCall({ action: "deletePreviousPendency", rowIndex: rowIdx, pendencyId });
  alert(res.ok ? res.message : res.error);
  if (res.ok) await refreshDashboard(true);
}

/* ==================== HEAD TOOLS, TENANTS, PASSWORDS, CMS & APPROVALS ==================== */
function viewHeadTools() {
  const nRows = (STATE.dashData.allNotices || []).map(n => {
    const h = String(n.Status || "Active").trim() === "Hidden";
    return `<tr><td>${esc(n.Date)}</td><td><b>${esc(n.Title)}</b><br><small class="muted-text">${esc(n.Message)}</small></td><td><span class="badge">${esc(n["Target Portal"])}</span></td><td><span class="badge">${esc(n.Status || "Active")}</span></td><td style="white-space:nowrap;"><button class="btn ${h ? "btn-success" : "btn-outline"}" type="button" style="padding:0.3rem 0.6rem;font-size:0.78rem;" onclick="toggleNotice('${esc(n["Notice ID"])}')">${h ? "Show" : "Hide"}</button> <button class="btn btn-danger" type="button" style="padding:0.3rem 0.6rem;font-size:0.78rem;" onclick="removeNotice('${esc(n["Notice ID"])}')">Delete</button></td></tr>`;
  }).join("");

  const pRows = (STATE.dashData.allPolls || []).map(pl => {
    const h = pl.status === "Hidden";
    return `<tr><td>${esc(pl.createdAt)}</td><td><b>${esc(pl.title)}</b><br><small class="muted-text">${pl.questions.length} Q • ${pl.totalVotes} Votes</small></td><td><span class="badge">${esc(pl.target)}</span></td><td><span class="badge">${esc(pl.status)}</span></td><td style="white-space:nowrap;"><button class="btn ${h ? "btn-success" : "btn-outline"}" type="button" style="padding:0.3rem 0.6rem;font-size:0.78rem;" onclick="togglePoll('${esc(pl.pollId)}')">${h ? "Show" : "Hide"}</button> <button class="btn btn-danger" type="button" style="padding:0.3rem 0.6rem;font-size:0.78rem;" onclick="removePoll('${esc(pl.pollId)}')">Delete</button></td></tr>`;
  }).join("");

  return `
    <div class="grid grid-2">
      <div class="card"><h3>📢 Publish Notice</h3><form onsubmit="submitNotice(event)"><label>Target Portal</label><select id="nTarget"><option value="All">All Portals</option><option value="Member">Members Only</option><option value="Tenant">Tenants Only</option></select><label>Title</label><input id="nTitle" required /><label>Message</label><textarea id="nMsg" rows="4" required></textarea><button class="btn" type="submit">Publish Notice</button></form></div>
      <div class="card"><h3>📊 Create Poll</h3><form onsubmit="submitCreatePoll(event)"><label>Poll Title</label><input id="pTitle" required /><label>Target Portal</label><select id="pTarget"><option value="All">All Portals</option><option value="Member">Members Only</option><option value="Tenant">Tenants Only</option></select><div class="grid grid-2"><div><label>Questions</label><select id="pNumQ" onchange="buildPollQuestionsUI()">${[1,2,3,4,5].map(n => `<option value="${n}">${n}</option>`).join("")}</select></div><div><label>Choices</label><select id="pNumC" onchange="buildPollQuestionsUI()">${[2,3,4,5,6].map(n => `<option value="${n}">${n}</option>`).join("")}</select></div></div><div id="pollQuestionsContainer"></div><button class="btn btn-success" type="submit">Launch Poll</button></form></div>
    </div>
    <div class="card"><h3>🗂️ Manage Notices</h3><div style="overflow-x:auto;"><table><thead><tr><th>Date</th><th>Notice</th><th>Target</th><th>Status</th><th>Actions</th></tr></thead><tbody>${nRows || "<tr><td colspan='5'>No notices yet.</td></tr>"}</tbody></table></div></div>
    <div class="card"><h3>📊 Manage Polls</h3><div style="overflow-x:auto;"><table><thead><tr><th>Date</th><th>Poll</th><th>Target</th><th>Status</th><th>Actions</th></tr></thead><tbody>${pRows || "<tr><td colspan='5'>No polls yet.</td></tr>"}</tbody></table></div></div>`;
}

function buildPollQuestionsUI() {
  const nQ = Number($("pNumQ")?.value || 1), nC = Number($("pNumC")?.value || 2), box = $("pollQuestionsContainer");
  if (!box) return;
  let h = "";
  for (let i = 0; i < nQ; i++) {
    h += `<div style="background:#f8fafc;padding:0.75rem;border-radius:8px;margin-bottom:0.75rem;"><label>Question ${i + 1}</label><input class="pq-text" required placeholder="Question ${i + 1}" />`;
    for (let j = 0; j < nC; j++) h += `<input class="pq-choice-${i}" required placeholder="Choice ${j + 1}" />`;
    h += `</div>`;
  }
  box.innerHTML = h;
}

function viewTenants() {
  const canAdd = STATE.user.role === "Member" || STATE.user.role === "Admin";
  const op = STATE.dashData.ownerPendingTenants || [];
  const ownerCard = STATE.user.role === "Member" && op.length ? `
    <div class="card" style="background:#fffbeb;border:2px solid #f59e0b;">
      <h3>🔔 Tenant Sign-Up Requests Awaiting Your Approval (Flat ${esc(STATE.user.flatNo)})</h3>
      <table><thead><tr><th>Tenant Name</th><th>Mobile</th><th>Date</th><th>Action</th></tr></thead><tbody>
        ${op.map(r => `<tr><td><b>${esc(r["Full Name"])}</b></td><td>${esc(r.Mobile)}</td><td>${esc(String(r["Requested At"] || "").slice(0, 10))}</td><td><button class="btn btn-success" type="button" style="padding:0.35rem 0.7rem;font-size:0.8rem;" onclick="decideOwnerTenantSignup('${esc(r["Request ID"])}','Approved',this)">✓ Approve &amp; Send to Admin</button> <button class="btn btn-danger" type="button" style="padding:0.35rem 0.7rem;font-size:0.8rem;" onclick="decideOwnerTenantSignup('${esc(r["Request ID"])}','Rejected',this)">✕ Reject</button></td></tr>`).join("")}
      </tbody></table>
    </div>` : "";

  const rows = (STATE.dashData.tenants || []).map(t => {
    const tId = String(t["Tenant ID"] || "").trim(), tF = String(t["Flat No."] || "").trim(), tN = String(t["Tenant Name"] || "").trim(), pv = t["PV Doc"] || "";
    const canDel = STATE.user.role === "Admin" || (STATE.user.role === "Member" && tF.toLowerCase() === String(STATE.user.flatNo || "").trim().toLowerCase());
    const startD = String(t["Rent Deed Start Date"] || "").slice(0, 10) || "—";
    const endD = String(t["Rent Deed End Date"] || "").slice(0, 10) || "Ongoing";
    return `<tr><td><b>${esc(tF)}</b></td><td>${esc(tN)}</td><td>${esc(t["Flat Owner"])}</td><td>${esc(startD)} → ${esc(endD)}</td><td><span class="badge">${esc(t["Police Verification Status"])}</span></td><td>${pv ? `<a class="btn btn-outline" style="padding:0.25rem 0.6rem;font-size:0.78rem;text-decoration:none;" href="${esc(pv)}" target="_blank" rel="noopener">📄 View PV Doc</a>` : "—"}</td><td>${canDel ? `<button class="btn btn-danger" type="button" style="padding:0.3rem 0.65rem;font-size:0.78rem;" onclick="removeTenant(${Number(t._row || 0)},'${esc(tId)}','${esc(tF)}','${esc(tN)}')">Remove</button>` : "—"}</td></tr>`;
  }).join("");

  return `
    ${ownerCard}
    ${canAdd ? `
      <div class="card">
        <h3>🏠 Register Tenant &amp; Police Verification</h3>
        <form onsubmit="submitTenant(event)" class="grid grid-2" style="margin-top:0.75rem;">
          ${STATE.user.role === "Admin" ? `<div><label>Flat No.</label><input id="tFlat" required /></div><div><label>Flat Owner</label><input id="tOwner" required /></div>` : ""}
          <div><label>Tenant Full Name</label><input id="tName" required /></div>
          <div><label>Tenant Login Password</label><input id="tPass" type="password" required /></div>
          <div><label>Rent Deed Start Date</label><input id="tStart" type="date" required /></div>
          <div><label>Rent Deed End Date (Optional)</label><input id="tEnd" type="date" /></div>
          <div><label>Police Verification Status</label><select id="tPvStatus"><option>Verified</option><option>Submitted / In Progress</option><option>Pending</option></select></div>
          <div><label>Upload PV Doc (PDF / Image)</label><input id="tPvFile" type="file" accept=".pdf,image/*" /></div>
          <div style="grid-column:1 / -1;"><button class="btn btn-success" type="submit">✓ Save Tenant Record</button></div>
        </form>
      </div>` : ""}
    <div class="card"><h3>📋 Active Tenant Directory &amp; Police Verification</h3><div style="overflow-x:auto;"><table><thead><tr><th>Flat</th><th>Tenant Name</th><th>Owner</th><th>Lease Period</th><th>Police Verification</th><th>PV Doc</th><th>Action</th></tr></thead><tbody>${rows || "<tr><td colspan='7'>No active tenant records found.</td></tr>"}</tbody></table></div></div>`;
}

function viewPasswords() {
  const isA = STATE.user.role === "Admin";
  return `
    <div class="grid grid-2">
      <div class="acct-form-card">
        <div class="acct-card-header acct-header-old"><div class="acct-header-icon">🔑</div><div><h3>Change My Own Password</h3><p>Updates directly in Google Sheet</p></div></div>
        <div class="acct-card-body">
          <form onsubmit="submitOwnPasswordChange(event)">
            <label>Current Password</label><input type="password" id="ownCurPw" required />
            <label>New Password</label><input type="password" id="ownNewPw" minlength="4" required />
            <label>Confirm Password</label><input type="password" id="ownConfPw" minlength="4" required />
            <button class="btn acct-submit-btn acct-btn-old" type="submit">✓ Update My Password</button>
          </form>
        </div>
      </div>
      ${isA ? `
      <div class="acct-form-card">
        <div class="acct-card-header acct-header-bank"><div class="acct-header-icon">🛡️</div><div><h3>Admin — Reset Any Portal Password</h3><p>Updates FLAT Details / Society Positions / Tenant</p></div></div>
        <div class="acct-card-body">
          <form onsubmit="submitAdminPasswordReset(event)">
            <label>Select Portal</label>
            <select id="admPwRole" onchange="onAdminPwRoleChange()"><option value="Member">Member</option><option value="Society">Society Position</option><option value="Tenant">Tenant</option><option value="Admin">Admin</option></select>
            <div id="admPwAccountWrap"><label id="admPwAccountLabel">Account</label><select id="admPwTarget" required></select></div>
            <label>New Password</label><input type="text" id="admPwNew" minlength="4" required />
            <button class="btn acct-submit-btn acct-btn-bank" type="submit">✓ Save Password</button>
          </form>
        </div>
      </div>` : ""}
    </div>`;
}

function onAdminPwRoleChange() {
  const role = $("admPwRole")?.value || "Member", w = $("admPwAccountWrap"), s = $("admPwTarget"), l = $("admPwAccountLabel");
  if (!s || !w) return;
  if (role === "Admin") { w.classList.add("hidden"); s.required = false; return; }
  w.classList.remove("hidden"); s.required = true;
  if (role === "Member") {
    l.textContent = "Flat Member";
    s.innerHTML = (STATE.dashData?.flats || []).map(f => `<option value="${esc(f.flatNo)}">${esc(f.flatNo)} — ${esc(f.ownerName)}</option>`).join("");
  } else if (role === "Society") {
    l.textContent = "Society Position";
    s.innerHTML = (STATE.dashData?.allPositions || []).map(p => `<option value="${esc(p.position)}">${esc(p.position)} (${esc(p.name)})</option>`).join("");
  } else {
    l.textContent = "Tenant";
    const lt = STATE.dashData?.allTenantsBrief || [];
    s.innerHTML = lt.length
      ? lt.map(t => `<option value="${esc(t.tenantName)}::${esc(t.flatNo)}">${esc(t.tenantName)} (Flat ${esc(t.flatNo)})</option>`).join("")
      : `<option value="">-- No Active Tenants --</option>`;
  }
}

function viewAdminCms() {
  const s = STATE.publicData?.settings || {}, uI = String(s.useImageHeaderFooter ?? "true") === "true";
  return `
    <div class="card">
      <h3>🎨 Admin CMS — Edit Content, Fonts, Colors &amp; Banners</h3>
      <form onsubmit="submitCms(event)" class="grid grid-2">
        <div><label>Header/Footer Mode</label><select id="cmsUseImg"><option value="true" ${uI ? "selected" : ""}>Image Banner</option><option value="false" ${!uI ? "selected" : ""}>Text &amp; Logo</option></select></div>
        <div><label>Site Title</label><input id="cmsTitle" value="${esc(s.siteTitle)}" /></div>
        <div><label>Subtitle</label><input id="cmsSub" value="${esc(s.headerSubtitle)}" /></div>
        <div><label>Welcome Heading</label><input id="cmsWHead" value="${esc(s.welcomeHeading)}" /></div>
        <div><label>Welcome Subtext</label><input id="cmsWSub" value="${esc(s.welcomeSubtext)}" /></div>
        <div><label>Footer Address</label><input id="cmsAddr" value="${esc(s.footerAddress)}" /></div>
        <div><label>Footer Email</label><input id="cmsEmail" value="${esc(s.footerEmail)}" /></div>
        <div><label>Footer Reg</label><input id="cmsReg" value="${esc(s.footerReg)}" /></div>
        <div><label>Font</label><select id="cmsFont">${["'Plus Jakarta Sans', sans-serif", "'Segoe UI', sans-serif", "Georgia, serif", "Arial, sans-serif"].map(f => `<option value="${f}" ${s.fontFamily === f ? "selected" : ""}>${f}</option>`).join("")}</select></div>
        <div><label>Primary Accent</label><input type="color" id="cmsPrimary" value="${s.primaryColor || "#b45309"}" /></div>
        <div><label>Body Color</label><input type="color" id="cmsText" value="${s.textColor || "#1f2937"}" /></div>
        <div><label>Header BG</label><input type="color" id="cmsHBg" value="${s.headerBgColor || "#ffffff"}" /></div>
        <div><label>Header Text</label><input type="color" id="cmsHText" value="${s.headerTextColor || "#000000"}" /></div>
        <div><label>Footer BG</label><input type="color" id="cmsFBg" value="${s.footerBgColor || "#ffffff"}" /></div>
        <div><label>Footer Text</label><input type="color" id="cmsFText" value="${s.footerTextColor || "#111827"}" /></div>
        <div><label>Logo</label><input type="file" id="cmsLogoFile" accept="image/*" /></div>
        <div><label>Header Banner</label><input type="file" id="cmsHeadImgFile" accept="image/*" /></div>
        <div><label>Footer Banner</label><input type="file" id="cmsFootImgFile" accept="image/*" /></div>
        <div style="align-self:end;"><button class="btn btn-success" type="submit">Save CMS</button></div>
      </form>
    </div>`;
}

function viewAdminApprovals() {
  const list = STATE.dashData.pendingSignups || [], aw = STATE.dashData.awaitingOwnerSignups || [];
  return `
    <div class="card"><h3>✅ Ready for Final Admin Approval</h3>
      <table><thead><tr><th>Role</th><th>Flat No.</th><th>Name</th><th>Mobile</th><th>Actions</th></tr></thead><tbody>
        ${list.length ? list.map(r => `<tr><td><span class="badge">${esc(r["Requested Role"])}</span></td><td><b>${esc(r["Login ID / Flat No"])}</b></td><td>${esc(r["Full Name"])}</td><td>${esc(r.Mobile)}</td><td><button class="btn btn-success" type="button" onclick="decideSignup('${esc(r["Request ID"])}','Approved',this)">Approve</button> <button class="btn btn-danger" type="button" onclick="decideSignup('${esc(r["Request ID"])}','Rejected',this)">Reject</button></td></tr>`).join("") : "<tr><td colspan='5'>No pending signups.</td></tr>"}
      </tbody></table>
    </div>
    ${aw.length ? `<div class="card" style="background:#f8fafc;"><h3>⏳ Tenant Sign-Ups Awaiting Flat Owner Approval First</h3><table><thead><tr><th>Flat</th><th>Tenant Name</th><th>Mobile</th><th>Status</th></tr></thead><tbody>${aw.map(r => `<tr><td><b>${esc(r["Login ID / Flat No"])}</b></td><td>${esc(r["Full Name"])}</td><td>${esc(r.Mobile)}</td><td><span class="badge">Pending Owner</span></td></tr>`).join("")}</tbody></table></div>` : ""}`;
}

/* ==================== REPORTS, DYNAMIC EXCEL STATEMENT & PDF RECEIPT ==================== */
function viewReceiptsReport() {
  const cats = STATE.dashData.accounts?.paymentCategories || [];
  const isPersonal = STATE.user.role === "Member" || STATE.user.role === "Tenant";
  return `
    <div class="card">
      <div class="flex-between" style="margin-bottom:0.85rem;">
        <h3>📊 ${isPersonal ? `My Paid Maintenance Receipts — Flat ${esc(STATE.user.flatNo)}` : "Receipts Query &amp; Report"}</h3>
        <button class="btn btn-success" type="button" onclick="exportFilteredReport('receipts')">📥 Export Clean Excel</button>
      </div>
      <div class="report-filter-bar">
        <div><label>Search</label><input id="rqSearch" placeholder="${isPersonal ? "Month, Ref, Description..." : "Flat, Name, Ref..."}" oninput="renderReceiptsTable()" style="margin:0;" /></div>
        <div><label>Category</label><select id="rqCat" onchange="renderReceiptsTable()" style="margin:0;"><option value="">All</option>${cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}</select></div>
        <div><label>Mode</label><select id="rqMode" onchange="renderReceiptsTable()" style="margin:0;"><option value="">All</option><option>UPI</option><option>Bank Transfer</option><option>Cheque</option><option>DD</option><option>Cash</option></select></div>
        <div><label>From</label><input type="date" id="rqFrom" onchange="renderReceiptsTable()" style="margin:0;" /></div>
        <div><label>To</label><input type="date" id="rqTo" onchange="renderReceiptsTable()" style="margin:0;" /></div>
      </div>
      <div id="rqKpis" class="report-kpi-row"></div>
      <div class="dash-scroll-table" style="max-height:460px;"><table><thead><tr><th>Date</th><th>Flat</th><th>Owner / Paid By</th><th>Category</th><th>Months</th><th>Description</th><th>Mode &amp; Ref</th><th>Amount</th><th>Receipt</th></tr></thead><tbody id="rqTbody"></tbody></table></div>
    </div>`;
}

function getFilteredReceipts() {
  const isPersonal = STATE.user.role === "Member" || STATE.user.role === "Tenant";
  const myFlatKey = String(STATE.user.flatNo || "").trim().toLowerCase();
  const rows = (STATE.dashData.accounts?.receives || []).filter(r =>
    !isPersonal || String(r["Flat No."] || "").trim().toLowerCase() === myFlatKey
  );
  const q = ($("rqSearch")?.value || "").toLowerCase().trim();
  const cat = $("rqCat")?.value || "", mode = $("rqMode")?.value || "", from = $("rqFrom")?.value || "", to = $("rqTo")?.value || "";
  return rows.filter(r => {
    const d = String(r.Date || "").slice(0, 10);
    return (!from || d >= from) && (!to || d <= to) && (!cat || String(r.Category || "") === cat) && (!mode || String(r["Payment Mode"] || "") === mode) && (!q || Object.values(r).join(" ").toLowerCase().includes(q));
  }).reverse();
}

function renderReceiptsTable() {
  const list = getFilteredReceipts(), tot = list.reduce((s, r) => s + Number(r.Amount || 0), 0), old = list.reduce((s, r) => s + Number(r["Old Dues Paid"] || 0), 0);
  $("rqKpis").innerHTML = `<div class="stat-box"><h4>Receipts</h4><p>${list.length}</p></div><div class="stat-box"><h4>Total Received</h4><p style="color:#16a34a;">₹${tot.toLocaleString("en-IN")}</p></div><div class="stat-box"><h4>Old Dues Cleared</h4><p>₹${old.toLocaleString("en-IN")}</p></div>`;
  $("rqTbody").innerHTML = list.length ? list.map((r, i) => `
    <tr>
      <td>${esc(String(r.Date || "").slice(0, 10))}</td><td><b>${esc(r["Flat No."])}</b></td>
      <td>${esc(r["Owner Name"])}<br><small class="muted-text">${esc(r["Paid By"] || "Owner")}</small></td>
      <td><span class="badge">${esc(r.Category)}</span><br><small>${esc(r["Maintenance Type"] || "")}</small></td>
      <td>${esc(r["Covered Months"] || "—")}</td><td>${esc(r["Payment Description"] || r.Remarks || "—")}</td>
      <td>${esc(r["Payment Mode"])}<br><small class="muted-text">${esc(r["Transaction ID / Ref"] || "")}</small></td>
      <td style="font-weight:700;color:#16a34a;">₹${Number(r.Amount || 0).toLocaleString("en-IN")}</td>
      <td><button class="btn btn-outline" type="button" style="padding:0.28rem 0.6rem;font-size:0.78rem;" onclick="downloadReceiptPdf('${esc(r["Receipt ID"] || "")}',${i},false)">📄 PDF</button></td>
    </tr>`).join("") : "<tr><td colspan='9'>No matching receipts.</td></tr>";
}

function viewExpensesReport() {
  const cats = STATE.dashData.accounts?.expenseCategories || [];
  return `
    <div class="card">
      <div class="flex-between" style="margin-bottom:0.85rem;"><h3>📑 Expenses Query &amp; Report</h3><button class="btn btn-danger" type="button" onclick="exportFilteredReport('expenses')">📥 Export Clean Excel</button></div>
      <div class="report-filter-bar">
        <div><label>Search</label><input id="eqSearch" placeholder="Vendor, Description..." oninput="renderExpensesTable()" style="margin:0;" /></div>
        <div><label>Category</label><select id="eqCat" onchange="renderExpensesTable()" style="margin:0;"><option value="">All</option>${cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}</select></div>
        <div><label>Mode</label><select id="eqMode" onchange="renderExpensesTable()" style="margin:0;"><option value="">All</option><option>Bank Transfer</option><option>UPI</option><option>Cheque</option><option>DD</option><option>Cash</option></select></div>
        <div><label>From</label><input type="date" id="eqFrom" onchange="renderExpensesTable()" style="margin:0;" /></div>
        <div><label>To</label><input type="date" id="eqTo" onchange="renderExpensesTable()" style="margin:0;" /></div>
      </div>
      <div id="eqKpis" class="report-kpi-row"></div>
      <div style="overflow-x:auto;"><table><thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Vendor / Payee</th><th>Mode &amp; Ref</th><th>Bill Ref</th><th>Amount</th></tr></thead><tbody id="eqTbody"></tbody></table></div>
    </div>`;
}

function getFilteredExpenses() {
  const rows = STATE.dashData.accounts?.expenses || [], q = ($("eqSearch")?.value || "").toLowerCase().trim();
  const cat = $("eqCat")?.value || "", mode = $("eqMode")?.value || "", from = $("eqFrom")?.value || "", to = $("eqTo")?.value || "";
  return rows.filter(r => {
    const d = String(r.Date || "").slice(0, 10);
    return (!from || d >= from) && (!to || d <= to) && (!cat || String(r.Category || "") === cat) && (!mode || String(r["Payment Mode"] || "").startsWith(mode)) && (!q || Object.values(r).join(" ").toLowerCase().includes(q));
  }).reverse();
}

function renderExpensesTable() {
  const list = getFilteredExpenses(), tot = list.reduce((s, r) => s + Number(r.Amount || 0), 0);
  $("eqKpis").innerHTML = `<div class="stat-box"><h4>Expenses</h4><p>${list.length}</p></div><div class="stat-box"><h4>Total Expenses</h4><p style="color:#dc2626;">₹${tot.toLocaleString("en-IN")}</p></div>`;
  $("eqTbody").innerHTML = list.length ? list.map(r => `
    <tr>
      <td>${esc(String(r.Date || "").slice(0, 10))}</td>
      <td><span class="badge">${esc(r.Category)}</span></td>
      <td>${esc(r["Expense Description"] || r.Remarks || "—")}</td>
      <td>${esc(r["Vendor / Payee"])}</td>
      <td>${esc(r["Payment Mode"])}<br><small class="muted-text">${esc(r["Transaction ID / Ref"] || "")}</small></td>
      <td>${esc(r["Bill Ref"] || "—")}</td>
      <td style="font-weight:700;color:#dc2626;">₹${Number(r.Amount || 0).toLocaleString("en-IN")}</td>
    </tr>`).join("") : "<tr><td colspan='7'>No matching expenses.</td></tr>";
}

function mapCleanReceiptRow(r) {
  return {
    "Receipt ID": sanitizeExcelCell(r["Receipt ID"] || ""),
    "Date": sanitizeExcelCell(String(r.Date || "").slice(0, 10)),
    "Flat No.": sanitizeExcelCell(r["Flat No."] || ""),
    "Owner Name": sanitizeExcelCell(r["Owner Name"] || ""),
    "Paid By": sanitizeExcelCell(r["Paid By"] || "Owner"),
    "Category": sanitizeExcelCell(r.Category || ""),
    "Maintenance Type": sanitizeExcelCell(r["Maintenance Type"] || ""),
    "Covered Months": sanitizeExcelCell(r["Covered Months"] || ""),
    "Old Dues Paid": Number(r["Old Dues Paid"] || 0),
    "Maintenance Paid": Number(r["Maintenance Paid"] || 0),
    "Payment Description": sanitizeExcelCell(r["Payment Description"] || ""),
    "Payment Mode": sanitizeExcelCell(r["Payment Mode"] || ""),
    "Transaction ID / Ref": sanitizeExcelCell(r["Transaction ID / Ref"] || ""),
    "Amount": Number(r.Amount || 0),
    "Remarks": sanitizeExcelCell(r.Remarks || ""),
    "Entered By": sanitizeExcelCell(r["Entered By"] || "")
  };
}

function mapCleanExpenseRow(r) {
  return {
    "Expense ID": sanitizeExcelCell(r["Expense ID"] || ""),
    "Date": sanitizeExcelCell(String(r.Date || "").slice(0, 10)),
    "Category": sanitizeExcelCell(r.Category || ""),
    "Expense Description": sanitizeExcelCell(r["Expense Description"] || ""),
    "Vendor / Payee": sanitizeExcelCell(r["Vendor / Payee"] || ""),
    "Payment Mode": sanitizeExcelCell(r["Payment Mode"] || ""),
    "Transaction ID / Ref": sanitizeExcelCell(r["Transaction ID / Ref"] || ""),
    "Amount": Number(r.Amount || 0),
    "Bill Ref": sanitizeExcelCell(r["Bill Ref"] || ""),
    "Remarks": sanitizeExcelCell(r.Remarks || ""),
    "Entered By": sanitizeExcelCell(r["Entered By"] || "")
  };
}

function downloadCsvFallback(rows, fn) {
  if (!rows.length) return alert("No matching records.");
  const h = Object.keys(rows[0]);
  const csv = [h.join(","), ...rows.map(r => h.map(k => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  a.download = fn.replace(/\.xlsx$/i, ".csv");
  a.click();
}

function exportFilteredReport(type) {
  const rows = type === "receipts" ? getFilteredReceipts().map(mapCleanReceiptRow) : getFilteredExpenses().map(mapCleanExpenseRow);
  const fn = `GVH_${type}_Report_${new Date().toISOString().slice(0, 10)}.xlsx`;
  if (typeof XLSX === "undefined") return downloadCsvFallback(rows, fn);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(rows.length ? rows : [type === "receipts" ? mapCleanReceiptRow({}) : mapCleanExpenseRow({})]),
    type === "receipts" ? "Receipts Report" : "Expenses Report"
  );
  XLSX.writeFile(wb, fn);
}

function exportAccountsExcel() {
  const mode = $("expFilterMode")?.value || "date";
  const fv = $("expFrom")?.value || "", tv = $("expTo")?.value || "";
  const mv = $("expMonth")?.value || "", yv = String($("expYear")?.value || "").trim();

  const match = dStr => {
    const d = String(dStr || "").slice(0, 10);
    if (mode === "date") return (!fv && !tv) || (d && (!fv || d >= fv) && (!tv || d <= tv));
    return mode === "month" ? (!mv || d.startsWith(mv)) : (!yv || d.startsWith(yv));
  };

  const a = STATE.dashData?.accounts || {};
  const recFiltered = (a.receives || []).filter(r => match(r.Date));
  const expFiltered = (a.expenses || []).filter(r => match(r.Date));
  const fn = `GVH_Dynamic_Financial_Statement_${mode}_${new Date().toISOString().slice(0, 10)}.xlsx`;

  if (typeof XLSX === "undefined") return downloadCsvFallback(recFiltered.map(mapCleanReceiptRow), fn);

  const fxNum = (val, formula) => ({ t: "n", v: Math.round(Number(val || 0) * 100) / 100, f: formula });

  // 1. Receipts Sheet
  const recAoA = [["Date", "Receipt No.", "Flat/Unit", "Received From", "Category", "Description", "Mode", "Amount (₹)", "Reference/Remarks"]];
  recFiltered.forEach(r => {
    recAoA.push([
      sanitizeExcelCell(String(r.Date || "").slice(0, 10)),
      sanitizeExcelCell(r["Receipt ID"] || ""),
      sanitizeExcelCell(r["Flat No."] || ""),
      sanitizeExcelCell(r["Owner Name"] || ""),
      sanitizeExcelCell(r.Category || ""),
      sanitizeExcelCell(r["Payment Description"] || r["Covered Months"] || ""),
      sanitizeExcelCell(r["Payment Mode"] || ""),
      Number(r.Amount || 0),
      sanitizeExcelCell([r["Transaction ID / Ref"], r.Remarks].filter(Boolean).join(" | "))
    ]);
  });
  if (recAoA.length === 1) recAoA.push(["", "", "", "", "", "No matching receipts", "", 0, ""]);
  const recLastDataRow = recAoA.length;
  const recTotalVal = recFiltered.reduce((s, r) => s + Number(r.Amount || 0), 0);
  const maintCollVal = recFiltered
    .filter(r => String(r.Category || "").toLowerCase().includes("maintenance"))
    .reduce((s, r) => s + Number(r.Amount || 0), 0);
  const otherRecVal = recTotalVal - maintCollVal;
  recAoA.push(["TOTAL", "", "", "", "", "", "", fxNum(recTotalVal, `SUM(H2:H${recLastDataRow})`), ""]);

  // 2. Payments Sheet
  const payAoA = [["Date", "Voucher No.", "Paid To", "Expense Head", "Description", "Mode", "Amount (₹)", "Invoice/Remarks"]];
  expFiltered.forEach(e => {
    payAoA.push([
      sanitizeExcelCell(String(e.Date || "").slice(0, 10)),
      sanitizeExcelCell(e["Expense ID"] || ""),
      sanitizeExcelCell(e["Vendor / Payee"] || ""),
      sanitizeExcelCell(e.Category || "Other"),
      sanitizeExcelCell(e["Expense Description"] || ""),
      sanitizeExcelCell(e["Payment Mode"] || ""),
      Number(e.Amount || 0),
      sanitizeExcelCell([e["Bill Ref"], e["Transaction ID / Ref"], e.Remarks].filter(Boolean).join(" | "))
    ]);
  });
  if (payAoA.length === 1) payAoA.push(["", "", "", "Other", "No matching expenses", "", 0, ""]);
  const payLastDataRow = payAoA.length;
  const expTotalVal = expFiltered.reduce((s, e) => s + Number(e.Amount || 0), 0);
  payAoA.push(["TOTAL", "", "", "", "", "", fxNum(expTotalVal, `SUM(G2:G${payLastDataRow})`), ""]);

  // 3. Pending Maintenance Sheet
  const pendAoA = [["Flat No.", "Owner Name", "Flat Type (Col G)", "Status (Col H)", "Monthly Rate (₹)", "Pending Month(s)", "Old Dues (₹)", "Months Due (₹)", "Total Pending (₹)"]];
  let pendOldSum = 0, pendMonthsSum = 0;
  (a.pendingList || []).forEach((p, idx) => {
    const rNum = idx + 2;
    const od = Number(p.oldPending || 0), md = Number(p.monthsPendingAmount ?? p.currentMonthDue ?? 0);
    const monthsList = (p.allPendingMonths && p.allPendingMonths.length) ? p.allPendingMonths : (p.unpaidMonths || []);
    pendOldSum += od; pendMonthsSum += md;
    pendAoA.push([
      sanitizeExcelCell(p.flatNo),
      sanitizeExcelCell(p.ownerName),
      sanitizeExcelCell(p.flatType),
      sanitizeExcelCell(p.isClosed ? "Closed (Half)" : p.flatStatus),
      Number(p.monthlyRate || 0),
      sanitizeExcelCell(formatMonthRanges(monthsList).join(", ") || "—"),
      od,
      md,
      fxNum(od + md, `G${rNum}+H${rNum}`)
    ]);
  });
  if (pendAoA.length === 1) pendAoA.push(["", "All Flats Cleared", "", "", 0, "—", 0, 0, 0]);
  const pendLastDataRow = pendAoA.length;
  const pendTotalVal = pendOldSum + pendMonthsSum;
  pendAoA.push([
    "TOTAL PENDING", "", "", "", "", "",
    fxNum(pendOldSum, `SUM(G2:G${pendLastDataRow})`),
    fxNum(pendMonthsSum, `SUM(H2:H${pendLastDataRow})`),
    fxNum(pendTotalVal, `SUM(I2:I${pendLastDataRow})`)
  ]);

  // 4. Summary Sheet (Cached Values + Live Dynamic Excel Formulas)
  const expHeads = [...new Set(expFiltered.map(e => String(e.Category || "Other").trim()).filter(Boolean))];
  if (!expHeads.length) expHeads.push("Other");

  const openVal = Number(a.openingBalance || 0);
  const totalInflowVal = openVal + recTotalVal;
  const bookBalVal = totalInflowVal - expTotalVal;
  const bankVal = Number(a.bankBalance || 0);
  const cashVal = Number(a.totalCashInHand || 0);
  const availVal = bankVal + cashVal;
  const projVal = availVal + pendTotalVal;
  const netDeficitVal = availVal - (expTotalVal + pendTotalVal);
  const plPctVal = availVal > 0 ? Math.round((netDeficitVal / availVal) * 10000) / 100 : 0;

  const sumAoA = [
    ["GOLDEN VALLEY HEIGHTS RESIDENTIAL WELFARE SOCIETY", "", ""],
    [`Dynamic Financial Statement | Generated: ${new Date().toISOString().slice(0, 10)} | Filter: ${mode.toUpperCase()}`, "", ""],
    ["Particulars", "Amount (₹)", "Notes / Dynamic Formula"],
    ["Opening balance (from Old Committee)", openVal, "Carry-forward balance from previous committee"],
    ["Maintenance collections", fxNum(maintCollVal, `SUMIF(Receipts!E2:E${recLastDataRow},"*Maintenance*",Receipts!H2:H${recLastDataRow})`), "Auto-summed from Receipts sheet"],
    ["Other receipts & old dues cleared", fxNum(otherRecVal, `SUM(Receipts!H2:H${recLastDataRow})-B5`), "Penalties, old dues & other income"],
    ["Total Fund Received (Current Tenure)", fxNum(recTotalVal, `SUM(Receipts!H2:H${recLastDataRow})`), "Total Receipts collected"],
    ["Total Funds Inflow (Old Committee + Received)", fxNum(totalInflowVal, "B4+B7"), "Opening balance plus all receipts"]
  ];

  const expStartRow = sumAoA.length + 1;
  expHeads.forEach((head, idx) => {
    const rNum = expStartRow + idx;
    const headSum = expFiltered.filter(e => String(e.Category || "Other").trim() === head).reduce((s, e) => s + Number(e.Amount || 0), 0);
    sumAoA.push([head, fxNum(headSum, `SUMIF(Payments!D2:D${payLastDataRow},A${rNum},Payments!G2:G${payLastDataRow})`), "Auto-summed from Payments sheet"]);
  });
  const expEndRow = sumAoA.length;
  const totExpRow = expEndRow + 1;
  sumAoA.push(["Total Expenses", fxNum(expTotalVal, `SUM(B${expStartRow}:B${expEndRow})`), "Total society expenditures"]);

  const bookBalRow = totExpRow + 1;
  sumAoA.push(["Cash Book Closing Balance (Inflow − Expenses)", fxNum(bookBalVal, `B8-B${totExpRow}`), "Total Funds Inflow − Total Expenses"]);

  const bankRow = bookBalRow + 1;
  sumAoA.push(["Current Balance in Society Bank Account", bankVal, a.hasSharedBank ? `Shared by ${a.bankUpdatedBy} (${a.bankUpdatedAt})` : "Society bank account balance"]);

  const cashRow = bankRow + 1;
  sumAoA.push(["Society Cash Held by Members", cashVal, "Live cash held by members"]);

  const totAvailRow = cashRow + 1;
  sumAoA.push(["Total Fund Available (Bank + Cash)", fxNum(availVal, `B${bankRow}+B${cashRow}`), "Actual bank balance + cash in hand"]);

  const pendRow = totAvailRow + 1;
  sumAoA.push(["Pending Maintenance Receivable", fxNum(pendTotalVal, `SUM('Pending Maintenance'!I2:I${pendLastDataRow})`), "Using 2BHK/3BHK & Closed half-rate rules + Old Committee dues"]);

  const netRow = pendRow + 1;
  sumAoA.push(["Net Surplus / Deficit (Available − (Expenses + Pending))", fxNum(netDeficitVal, `B${totAvailRow}-(B${totExpRow}+B${pendRow})`), "Available Funds minus (Expenses + Pending Maintenance)"]);

  sumAoA.push(["Projected Total Fund (Available + Pending)", fxNum(projVal, `B${totAvailRow}+B${pendRow}`), "Total fund after collecting pending dues"]);
  sumAoA.push(["Net Surplus / Deficit Percentage (%)", fxNum(plPctVal, `IF(B${totAvailRow}=0,0,ROUND((B${netRow}/B${totAvailRow})*100,2))`), "% vs Total Fund Available"]);

  // 5. Bank Reconciliation Sheet
  const reconAoA = [
    ["Particulars", "Amount (₹)"],
    ["Closing balance as per bank statement", fxNum(bankVal, `Summary!B${bankRow}`)],
    ["Add: Cash held by society members", fxNum(cashVal, `Summary!B${cashRow}`)],
    ["Add: Deposits not yet credited", 0],
    ["Less: Cheques/transfers not presented", 0],
    ["Adjusted total society fund", fxNum(availVal, "B2+B3+B4-B5")],
    ["Closing balance as per cash book", fxNum(bookBalVal, `Summary!B${bookBalRow}`)],
    ["Difference (should be zero)", fxNum(availVal - bookBalVal, "B6-B7")]
  ];

  const wb = XLSX.utils.book_new();
  const wsSum = XLSX.utils.aoa_to_sheet(sumAoA); wsSum["!cols"] = [{ wch: 48 }, { wch: 20 }, { wch: 48 }];
  const wsRec = XLSX.utils.aoa_to_sheet(recAoA); wsRec["!cols"] = [{ wch: 12 }, { wch: 18 }, { wch: 10 }, { wch: 22 }, { wch: 20 }, { wch: 28 }, { wch: 14 }, { wch: 14 }, { wch: 24 }];
  const wsPay = XLSX.utils.aoa_to_sheet(payAoA); wsPay["!cols"] = [{ wch: 12 }, { wch: 18 }, { wch: 22 }, { wch: 22 }, { wch: 28 }, { wch: 18 }, { wch: 14 }, { wch: 24 }];
  const wsRecn = XLSX.utils.aoa_to_sheet(reconAoA); wsRecn["!cols"] = [{ wch: 40 }, { wch: 20 }];
  const wsPend = XLSX.utils.aoa_to_sheet(pendAoA); wsPend["!cols"] = [{ wch: 10 }, { wch: 22 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 24 }, { wch: 14 }, { wch: 15 }, { wch: 16 }];

  XLSX.utils.book_append_sheet(wb, wsSum, "Summary");
  XLSX.utils.book_append_sheet(wb, wsRec, "Receipts");
  XLSX.utils.book_append_sheet(wb, wsPay, "Payments");
  XLSX.utils.book_append_sheet(wb, wsRecn, "Bank Reconciliation");
  XLSX.utils.book_append_sheet(wb, wsPend, "Pending Maintenance");
  XLSX.writeFile(wb, fn);
}

function downloadReceiptPdf(receiptId, idx, fromRecent = false) {
  const list = fromRecent ? (STATE.dashData?.accounts?.receives || []).slice(-15).reverse() : getFilteredReceipts();
  const r = list.find(x => receiptId && String(x["Receipt ID"]) === String(receiptId)) || list[idx];
  if (!r) return alert("Receipt not found.");

  const s = STATE.publicData?.settings || {};
  const sig = STATE.dashData?.accounts?.accountSignatory || { name: r["Entered By"] || "Authorized Signatory", position: "Treasurer / Accounts" };
  const base = window.location.href.replace(/[^/]*$/, "");
  const resU = (u, fb) => u ? (u.startsWith("data:") || u.startsWith("http") ? u : base + u) : base + fb;
  const hImg = resU(s.headerImageDataUrl, "Header.jpg"), fImg = resU(s.footerImageDataUrl, "Footer.jpg");
  const recNo = esc(r["Receipt ID"] || "REC"), recDate = esc(String(r.Date || "").slice(0, 10));
  const amt = Number(r.Amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 });

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><title>Receipt ${recNo}</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Dancing+Script:wght@700&family=Plus+Jakarta+Sans:wght@400;600;700;800&display=swap');
    *{box-sizing:border-box;margin:0;padding:0}body{font-family:'Plus Jakarta Sans',Arial,sans-serif;color:#0f172a;background:#f1f5f9;padding:20px}
    .sheet{max-width:780px;margin:0 auto;background:#fff;border:2px solid #0f172a;border-radius:10px;overflow:hidden}
    .hdr{padding:14px 24px;border-bottom:3px solid #b45309;text-align:center}.hdr img.b{max-height:95px;max-width:100%}
    .bar{background:#0f172a;color:#fff;padding:8px 24px;display:flex;justify-content:space-between;font-size:13px;font-weight:700}
    .bdy{padding:22px 26px;position:relative}
    .stamp{position:absolute;top:24px;right:26px;border:4px double #16a34a;color:#16a34a;padding:6px 14px;border-radius:8px;font-size:16px;font-weight:800;letter-spacing:2px;transform:rotate(-12deg);opacity:.85;text-align:center}
    .stamp small{display:block;font-size:9px}
    table{width:100%;border-collapse:collapse;margin-top:10px;font-size:13.5px}th,td{border:1px solid #cbd5e1;padding:9px 12px;text-align:left}th{background:#f8fafc;width:32%;color:#475569}
    .amt{margin-top:16px;background:#f0fdf4;border:1.5px solid #16a34a;border-radius:8px;padding:12px 16px;display:flex;justify-content:space-between;align-items:center}
    .amt strong{font-size:22px;color:#15803d}
    .sig{margin-top:28px;display:flex;justify-content:space-between;align-items:flex-end}
    .dsig{font-family:'Dancing Script',cursive;font-size:26px;color:#1e3a8a}
    .vtag{display:inline-block;font-size:10px;font-weight:700;color:#15803d;background:#dcfce7;border:1px solid #86efac;padding:2px 8px;border-radius:999px;margin:4px 0}
    .sline{border-top:1.5px solid #0f172a;padding-top:4px;font-size:12px;font-weight:700}
    .ftr{padding:12px 24px;border-top:2px solid #0f172a;text-align:center;background:#f8fafc;font-size:11px}.ftr img{max-height:75px;max-width:100%}
    .np{text-align:center;margin-bottom:12px}.np button{background:#b45309;color:#fff;border:none;padding:10px 22px;border-radius:8px;font-weight:700;cursor:pointer}
    @media print{body{background:#fff;padding:0}.np{display:none}}
  </style></head><body>
  <div class="np"><button onclick="window.print()">📥 Save / Download as PDF</button></div>
  <div class="sheet">
    <div class="hdr"><img class="b" src="${hImg}" onerror="this.style.display='none';document.getElementById('hfb').style.display='flex'"/><div id="hfb" style="display:none;align-items:center;justify-content:center;gap:14px">${s.logoDataUrl ? `<img style="height:60px" src="${s.logoDataUrl}"/>` : ""}<div><h1 style="color:#b45309">${esc(s.siteTitle || "GOLDEN VALLEY HEIGHTS")}</h1><p>${esc(s.headerSubtitle || "Residential Welfare Society")}</p></div></div></div>
    <div class="bar"><span>OFFICIAL PAYMENT RECEIPT</span><span>No: ${recNo} | Date: ${recDate}</span></div>
    <div class="bdy">
      <div class="stamp">AMOUNT PAID<small>VERIFIED BY SOCIETY</small></div>
      <table>
        <tr><th>Flat No.</th><td><b>${esc(r["Flat No."])}</b></td></tr>
        <tr><th>Member / Owner</th><td>${esc(r["Owner Name"])}</td></tr>
        <tr><th>Paid By</th><td>${esc(r["Paid By"] || "Owner")}</td></tr>
        <tr><th>Category</th><td>${esc(r.Category)} ${r["Maintenance Type"] ? `(${esc(r["Maintenance Type"])})` : ""}</td></tr>
        <tr><th>Covered Months</th><td>${esc(r["Covered Months"] || "—")}</td></tr>
        <tr><th>Description</th><td>${esc(r["Payment Description"] || r.Remarks || "—")}</td></tr>
        <tr><th>Payment Mode &amp; Ref</th><td>${esc(r["Payment Mode"])} ${r["Transaction ID / Ref"] ? `— ${esc(r["Transaction ID / Ref"])}` : ""}</td></tr>
        <tr><th>Remarks</th><td>${esc(r.Remarks || "—")}</td></tr>
      </table>
      <div class="amt"><span>Total Amount Received</span><strong>₹ ${amt}</strong></div>
      <div class="sig">
        <div style="font-size:11px;color:#64748b;max-width:360px">Official receipt from Golden Valley Heights Society Portal.<br/>Recorded by: <b>${esc(r["Entered By"] || sig.name)}</b></div>
        <div style="text-align:center;min-width:210px"><div class="dsig">${esc(sig.name)}</div><div class="vtag">✓ Digitally Signed</div><div class="sline">${esc(sig.name)}</div><div style="font-size:11px;color:#475569">${esc(sig.position)}</div></div>
      </div>
    </div>
    <div class="ftr"><img src="${fImg}" onerror="this.style.display='none';document.getElementById('ffb').style.display='block'"/><div id="ffb" style="display:none">${esc(s.footerAddress || "")}<br/>${esc(s.footerEmail || "")} | ${esc(s.footerReg || "")}</div></div>
  </div><script>window.onload=()=>setTimeout(()=>window.print(),450);<\/script></body></html>`;

  const w = window.open("", "_blank", "width=860,height=920");
  if (!w) return alert("Please allow pop-ups in your browser to download the PDF receipt.");
  w.document.open(); w.document.write(html); w.document.close();
}

/* ==================== FORM SUBMISSIONS (WITH DOUBLE-CLICK LOCKS) ==================== */
async function submitBankBalance(e) {
  e.preventDefault();
  const btn = e.target.querySelector("button[type='submit']");
  if (btn?.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = "Publishing..."; }
  try {
    const res = await apiCall({
      action: "saveBankBalance",
      bankBalance: $("curBankBal").value,
      bankNote: $("curBankNote")?.value.trim() || ""
    });
    alert(res.ok ? res.message : res.error);
    if (res.ok) await refreshDashboard(true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "✓ Publish Bank Balance"; }
  }
}

async function submitMaintenanceRates(e) {
  e.preventDefault();
  const btn = e.target.querySelector("button[type='submit']");
  if (btn?.disabled) return;
  const rates = [...document.querySelectorAll(".maint-rate-row")].map(row => ({
    flatType: row.querySelector(".mr-type").value.trim(),
    rate: Number(row.querySelector(".mr-rate").value || 0),
    closedPct: Number(row.querySelector(".mr-pct").value || 50)
  })).filter(r => r.flatType);
  if (btn) { btn.disabled = true; btn.textContent = "Saving Rates..."; }
  try {
    const res = await apiCall({
      action: "saveMaintenanceRates",
      rates,
      startMonth: $("maintStartMonth")?.value || ""
    });
    alert(res.ok ? res.message : res.error);
    if (res.ok) await refreshDashboard(true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "✓ Save Rates to Database Sheet"; }
  }
}

async function decideOwnerTenantSignup(requestId, decision, btn) {
  if (PENDING_APPROVALS.has(requestId)) return;
  PENDING_APPROVALS.add(requestId);
  btn?.closest("tr")?.querySelectorAll("button").forEach(b => { b.disabled = true; });
  if (btn) btn.textContent = "Processing...";
  try {
    const res = await apiCall({ action: "processOwnerTenantSignup", requestId, decision });
    alert(res.ok ? res.message : res.error);
    if (res.ok) await refreshDashboard(true);
  } finally { PENDING_APPROVALS.delete(requestId); }
}

async function decideSignup(requestId, decision, btn) {
  if (PENDING_APPROVALS.has(requestId)) return;
  PENDING_APPROVALS.add(requestId);
  btn?.closest("tr")?.querySelectorAll("button").forEach(b => { b.disabled = true; });
  if (btn) btn.textContent = "Processing...";
  try {
    const res = await apiCall({ action: "processSignup", requestId, decision });
    alert(res.ok ? res.message : res.error);
    if (res.ok) await refreshDashboard(true);
  } finally { PENDING_APPROVALS.delete(requestId); }
}

async function submitOwnPasswordChange(e) {
  e.preventDefault();
  if ($("ownNewPw").value !== $("ownConfPw").value) return alert("Passwords do not match.");
  const r = await apiCall({ action: "changeOwnPassword", currentPassword: $("ownCurPw").value, newPassword: $("ownNewPw").value });
  alert(r.ok ? r.message : r.error);
  if (r.ok) e.target.reset();
}

async function submitAdminPasswordReset(e) {
  e.preventDefault();
  const role = $("admPwRole").value, id = role === "Admin" ? "admin" : $("admPwTarget").value;
  const r = await apiCall({ action: "adminResetPassword", targetRole: role, targetId: id, newPassword: $("admPwNew").value.trim() });
  alert(r.ok ? r.message : r.error);
  if (r.ok) $("admPwNew").value = "";
}

async function submitNotice(e) {
  e.preventDefault();
  const r = await apiCall({ action: "publishNotice", title: $("nTitle").value, message: $("nMsg").value, targetPortal: $("nTarget").value });
  alert(r.ok ? r.message : r.error);
  if (r.ok) refreshDashboard(true);
}
async function toggleNotice(id) { const r = await apiCall({ action: "toggleNoticeStatus", noticeId: id }); alert(r.ok ? r.message : r.error); if (r.ok) refreshDashboard(true); }
async function removeNotice(id) { if (!confirm("Delete notice?")) return; const r = await apiCall({ action: "deleteNotice", noticeId: id }); alert(r.ok ? r.message : r.error); if (r.ok) refreshDashboard(true); }

async function submitCreatePoll(e) {
  e.preventDefault();
  const qs = [...document.querySelectorAll(".pq-text")].map((el, i) => ({
    text: el.value.trim(),
    choices: [...document.querySelectorAll(`.pq-choice-${i}`)].map(c => c.value.trim())
  }));
  const r = await apiCall({ action: "createPoll", title: $("pTitle").value, targetPortal: $("pTarget").value, questions: qs });
  alert(r.ok ? r.message : r.error);
  if (r.ok) refreshDashboard(true);
}
async function togglePoll(id) { const r = await apiCall({ action: "togglePollStatus", pollId: id }); alert(r.ok ? r.message : r.error); if (r.ok) refreshDashboard(true); }
async function removePoll(id) { if (!confirm("Delete poll?")) return; const r = await apiCall({ action: "deletePoll", pollId: id }); alert(r.ok ? r.message : r.error); if (r.ok) refreshDashboard(true); }

async function submitPollVote(e, pollId, qC) {
  e.preventDefault();
  const btn = e.target.querySelector("button[type='submit']");
  if (btn?.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = "Saving vote..."; }
  const fd = new FormData(e.target), ans = Array.from({ length: qC }, (_, i) => fd.get(`q_${i}`));
  const r = await apiCall({ action: "submitVote", pollId, answers: ans });
  alert(r.ok ? "Vote recorded!" : r.error);
  if (r.ok) await refreshDashboard(true);
  else if (btn) { btn.disabled = false; btn.textContent = "✓ Cast My Vote"; }
}

async function submitReceipt(e) {
  e.preventDefault();
  const btn = e.target.querySelector("button[type='submit']");
  if (btn?.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = "Saving..."; }
  try {
    const sel = $("rFlat"), own = sel.options[sel.selectedIndex]?.dataset.owner || "", cat = $("rCat").value;
    const isM = cat.toLowerCase().includes("maintenance") || cat.toLowerCase() === "dues";
    const mt = isM ? $("rMaintType").value : cat;
    const od = isM && (mt.includes("Old Dues") || cat.toLowerCase() === "dues") ? Number($("rOldDuesAmt")?.value || 0) : 0;
    const tot = Number($("rAmt").value || 0);
    const res = await apiCall({
      action: "addReceipt",
      date: $("rDate").value,
      flatNo: sel.value,
      ownerName: own,
      paidBy: $("rPaidBy").value,
      category: cat,
      maintenanceType: mt,
      currentMonth: $("rCurMonth")?.value || "",
      fromMonth: $("rFromMonth")?.value || "",
      toMonth: $("rToMonth")?.value || "",
      oldDuesAmount: od,
      maintAmount: mt === "Old Dues Only" ? 0 : Math.max(0, tot - od),
      description: $("rDesc").value.trim(),
      mode: $("rMode").value,
      transactionRef: $("rTxRef").value.trim(),
      amount: tot,
      remarks: $("rRem").value
    });
    alert(res.ok ? res.message : res.error);
    if (res.ok) await refreshDashboard(true);
  } finally { if (btn) { btn.disabled = false; btn.textContent = "✓ Save Receipt Entry"; } }
}

async function submitExpense(e) {
  e.preventDefault();
  const btn = e.target.querySelector("button[type='submit']");
  if (btn?.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = "Saving..."; }
  try {
    const res = await apiCall({
      action: "addExpense",
      date: $("eDate").value,
      category: $("eCat").value,
      description: $("eDesc").value.trim(),
      vendor: $("eVendor").value,
      mode: $("eMode").value,
      transactionRef: $("eTxRef").value.trim(),
      amount: $("eAmt").value,
      billRef: $("eRef").value,
      upcomingId: $("eUpcomingId")?.value || ""
    });
    alert(res.ok ? res.message : res.error);
    if (res.ok) await refreshDashboard(true);
  } finally { if (btn) { btn.disabled = false; btn.textContent = "✓ Save Expense Entry"; } }
}

function onSelectUpcomingForExpense() {
  const sel = $("eUpcomingId");
  const opt = sel?.options[sel.selectedIndex];
  if (!opt || !opt.value) return;
  if ($("eDesc") && !$("eDesc").value) $("eDesc").value = opt.dataset.title || "";
  if ($("eAmt") && opt.dataset.amt) $("eAmt").value = opt.dataset.amt;
}

async function submitRegularUpcoming(e) {
  e.preventDefault();
  const btn = e.target.querySelector("button[type='submit']");
  if (btn?.disabled) return;
  const month = $("upRegMonth").value;
  const items = [...document.querySelectorAll(".up-reg-row")].map(row => ({
    expenseType: "Regular",
    title: row.querySelector(".ur-title").value.trim(),
    amount: Number(row.querySelector(".ur-amt").value || 0),
    dueDate: row.querySelector(".ur-due").value || "",
    month
  })).filter(x => x.title && x.amount > 0);
  if (!items.length) return alert("Enter an amount > 0 for at least one regular expense.");
  if (btn) { btn.disabled = true; btn.textContent = "Publishing..."; }
  try {
    const res = await apiCall({ action: "saveUpcomingExpenses", items });
    alert(res.ok ? res.message : res.error);
    if (res.ok) await refreshDashboard(true);
  } finally { if (btn) { btn.disabled = false; btn.textContent = "✓ Publish Regular Unpaid Expenses"; } }
}

async function submitUncertainUpcoming(e) {
  e.preventDefault();
  const btn = e.target.querySelector("button[type='submit']");
  if (btn?.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = "Adding..."; }
  try {
    const res = await apiCall({
      action: "saveUpcomingExpenses",
      items: [{
        expenseType: "Uncertain",
        title: $("upUncTitle").value.trim(),
        month: $("upUncMonth").value,
        amount: Number($("upUncAmt").value || 0),
        dueDate: $("upUncDue").value || "",
        remarks: $("upUncRem").value.trim()
      }]
    });
    alert(res.ok ? res.message : res.error);
    if (res.ok) await refreshDashboard(true);
  } finally { if (btn) { btn.disabled = false; btn.textContent = "✓ Add Uncertain Expense"; } }
}

async function markUpcomingPaid(upcomingId, title) {
  if (!confirm(`Mark "${title}" as Paid and remove it from the dashboard?`)) return;
  const res = await apiCall({ action: "markUpcomingExpensePaid", upcomingId });
  alert(res.ok ? res.message : res.error);
  if (res.ok) await refreshDashboard(true);
}

async function removeUpcomingExpense(upcomingId, title) {
  if (!confirm(`Delete upcoming expense "${title}" permanently?`)) return;
  const res = await apiCall({ action: "deleteUpcomingExpense", upcomingId });
  alert(res.ok ? res.message : res.error);
  if (res.ok) await refreshDashboard(true);
}

async function submitCashBank(e) {
  e.preventDefault();
  const btn = e.target.querySelector("button[type='submit']");
  if (btn?.disabled) return;
  const rt = $("cbType").value;
  let tx = rt, fp = $("cbFrom")?.value.trim() || "", tp = $("cbTo")?.value.trim() || "";
  if (rt.startsWith("HANDOVER_FROM::")) { tx = "Cash Handover (Member to Member)"; fp = rt.replace("HANDOVER_FROM::", ""); }
  else if (rt === "Bank Withdrawal (Handover Cash)") fp = "";
  else if (rt === "Cash Deposit to Bank") tp = "";
  if (btn) { btn.disabled = true; btn.textContent = "Saving..."; }
  try {
    const res = await apiCall({
      action: "addCashBankEntry",
      date: $("cbDate").value,
      txType: tx,
      fromPerson: fp,
      toPerson: tp,
      amount: $("cbAmt").value,
      refNo: $("cbRef").value.trim(),
      remarks: $("cbRem").value.trim()
    });
    alert(res.ok ? res.message : res.error);
    if (res.ok) await refreshDashboard(true);
  } finally { if (btn) { btn.disabled = false; btn.textContent = "✓ Save Cash / Bank Movement"; } }
}

async function handleCategoryChange(target, op, val) {
  let v = val;
  if (op === "add") {
    v = $(target === "payment" ? "newPayCatInput" : "newExpCatInput")?.value.trim();
    if (!v) return alert("Enter category.");
  } else if (!confirm(`Delete "${v}"?`)) return;
  const r = await apiCall({ action: "manageCategory", target, operation: op, value: v });
  alert(r.ok ? r.message : r.error);
  if (r.ok) refreshDashboard(true);
}

async function submitOldAccount(e) {
  e.preventDefault();
  const r = await apiCall({
    action: "addOldAccount",
    recordType: $("oType").value,
    flatNo: $("oFlat").value,
    description: $("oDesc").value,
    amount: $("oAmt").value
  });
  alert(r.ok ? r.message : r.error);
  if (r.ok) refreshDashboard(true);
}

async function submitTenant(e) {
  e.preventDefault();
  const btn = e.target.querySelector("button[type='submit']");
  if (btn?.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = "Saving..."; }
  try {
    let pvFile = null;
    const f = $("tPvFile")?.files?.[0];
    if (f) {
      if (f.size > 8 * 1024 * 1024) return alert("PV Doc must be under 8 MB.");
      pvFile = { fileName: f.name, mimeType: f.type || "application/pdf", base64: await readRawFileAsBase64(f) };
    }
    const res = await apiCall({
      action: "saveTenantDetails",
      flatNo: $("tFlat")?.value || STATE.user.flatNo,
      flatOwner: $("tOwner")?.value || STATE.user.name,
      tenantName: $("tName").value.trim(),
      tenantPassword: $("tPass").value,
      startDate: $("tStart").value,
      endDate: $("tEnd")?.value || "",
      policeStatus: $("tPvStatus").value,
      pvFile
    });
    alert(res.ok ? res.message : res.error);
    if (res.ok) await refreshDashboard(true);
  } finally { if (btn) { btn.disabled = false; btn.textContent = "✓ Save Tenant Record"; } }
}

async function removeTenant(row, id, f, n) {
  if (!confirm(`Remove tenant "${n}" (Flat ${f}) from the portal?\n(Their record will remain archived in the Tenant Google Sheet.)`)) return;
  const r = await apiCall({ action: "deleteTenant", rowIndex: row, tenantId: id, flatNo: f, tenantName: n });
  alert(r.ok ? r.message : r.error);
  if (r.ok) await refreshDashboard(true);
}

async function submitCms(e) {
  e.preventDefault();
  const g = id => $(id)?.value ?? "";
  const settings = {
    useImageHeaderFooter: g("cmsUseImg"),
    siteTitle: g("cmsTitle"),
    headerSubtitle: g("cmsSub"),
    welcomeHeading: g("cmsWHead"),
    welcomeSubtext: g("cmsWSub"),
    footerAddress: g("cmsAddr"),
    footerEmail: g("cmsEmail"),
    footerReg: g("cmsReg"),
    fontFamily: g("cmsFont"),
    primaryColor: g("cmsPrimary"),
    textColor: g("cmsText"),
    headerBgColor: g("cmsHBg"),
    headerTextColor: g("cmsHText"),
    footerBgColor: g("cmsFBg"),
    footerTextColor: g("cmsFText")
  };
  const lf = $("cmsLogoFile")?.files[0], hf = $("cmsHeadImgFile")?.files[0], ff = $("cmsFootImgFile")?.files[0];
  if (lf) settings.logoDataUrl = await fileToBase64(lf, 300, 0.75);
  if (hf) settings.headerImageDataUrl = await fileToBase64(hf, 900, 0.72);
  if (ff) settings.footerImageDataUrl = await fileToBase64(ff, 900, 0.72);
  const r = await apiCall({ action: "saveSiteSettings", settings });
  alert(r.ok ? r.message : r.error);
  if (r.ok) {
    Object.assign((STATE.publicData ||= { settings: {} }).settings, settings);
    localStorage.setItem("gvh_public_cache", JSON.stringify(STATE.publicData));
    applySiteSettings(STATE.publicData.settings);
  }
}

function toggleExportInputs() {
  const m = $("expFilterMode").value;
  $("expDateWrap").classList.toggle("hidden", m !== "date");
  $("expDateWrap2").classList.toggle("hidden", m !== "date");
  $("expMonthWrap").classList.toggle("hidden", m !== "month");
  $("expYearWrap").classList.toggle("hidden", m !== "year");
}

/* ==================== KYSM 8-PAGE WIZARD, LOCAL KYSM FOLDER & PDF GENERATOR ==================== */
const KYSM_SUPPORT_SERVICES = ["MAID", "COOK", "MILK DELIVERY", "CAR WASH", "LAUNDRY AND IRONING", "OTHER"];
const KYSM_STEP_LABELS = [
  "1. Head & Residency", "2. Family (1-5)", "3. Family (6-10)", "4. Support System",
  "5. Vehicles (1-7)", "6. Vehicles (8-9) & Pets", "7. Declaration", "8. Owner Approval"
];

function createEmptyKysmDraft() {
  const u = STATE.user || {};
  return {
    recordNo: `GVHRWS/KYSM/24-25/09/R1/${u.flatNo || ""}`,
    flatNo: u.flatNo || "",
    headName: u.name || "",
    dob: "", contactNo: "", gender: "", occupation: "", aadharNo: "",
    address: "", city: "", state: "", pinCode: "",
    emg1Name: "", emg1Phone: "", emg2Name: "", emg2Phone: "",
    existenceType: u.role === "Tenant" ? "Tenant" : "Owner",
    rentStart: "", rentEnd: "",
    regOwnerName: "", regOwnerContact: "",
    totalFamily: 0,
    family: Array.from({ length: 10 }, () => ({ name: "", gender: "", dob: "", relation: "" })),
    support: KYSM_SUPPORT_SERVICES.map(s => ({ service: s, name: "", contactNo: "" })),
    totalVehicles: 0,
    vehicles: Array.from({ length: 9 }, () => ({ model: "", type: "", fuel: "", rtoType: "", regNo: "" })),
    totalPets: 0,
    pets: Array.from({ length: 4 }, () => ({ type: "", otherBreed: "", vaccinated: "" })),
    declAccepted: false,
    declDate: new Date().toISOString().slice(0, 10),
    declPlace: "Golden Valley Heights, Plot No. 101,102,103, Street No.3, R.R. Nagar, Patrakar Colony, Mansarovar, Jaipur, Rajasthan. Pin Code: 302020.",
    declName: u.name || "",
    ownerDeclName: "", ownerDeclDate: "", ownerDeclPlace: "Jaipur",
    files: {},
    folderPath: ""
  };
}

function openKysmModal() {
  const mk = STATE.dashData?.myKysm;
  const base = createEmptyKysmDraft();
  if (mk && mk.formData) {
    STATE.kysmDraft = Object.assign({}, base, mk.formData, {
      family: base.family.map((f, i) => Object.assign({}, f, (mk.formData.family || [])[i] || {})),
      support: base.support.map((s, i) => Object.assign({}, s, (mk.formData.support || [])[i] || {})),
      vehicles: base.vehicles.map((v, i) => Object.assign({}, v, (mk.formData.vehicles || [])[i] || {})),
      pets: base.pets.map((p, i) => Object.assign({}, p, (mk.formData.pets || [])[i] || {})),
      files: Object.assign({}, mk.formData.files || {})
    });
    if (STATE.kysmDraft.totalFamily === "" || STATE.kysmDraft.totalFamily === undefined || Number(STATE.kysmDraft.totalFamily) === 0) {
      const filledFam = STATE.kysmDraft.family.filter(f => String(f.name || "").trim()).length;
      if (filledFam > 0) STATE.kysmDraft.totalFamily = filledFam;
    }
    if (STATE.kysmDraft.totalVehicles === "" || STATE.kysmDraft.totalVehicles === undefined || Number(STATE.kysmDraft.totalVehicles) === 0) {
      const filledVeh = STATE.kysmDraft.vehicles.filter(v => String(v.model || v.regNo || "").trim()).length;
      if (filledVeh > 0) STATE.kysmDraft.totalVehicles = filledVeh;
    }
    if (STATE.kysmDraft.totalPets === "" || STATE.kysmDraft.totalPets === undefined || Number(STATE.kysmDraft.totalPets) === 0) {
      const filledPets = STATE.kysmDraft.pets.filter(pt => String(pt.type || "").trim()).length;
      if (filledPets > 0) STATE.kysmDraft.totalPets = filledPets;
    }
    STATE.kysmPage = Math.min(8, Math.max(1, Number(mk.currentPage || 1)));
  } else {
    STATE.kysmDraft = base;
    STATE.kysmPage = 1;
  }

  $("kysmModalSub").textContent = `Flat No. ${STATE.kysmDraft.flatNo} • Record No: ${STATE.kysmDraft.recordNo}`;
  const refillEl = $("kysmRefillAlert");
  if (mk && mk.status === "Refill Requested") {
    refillEl.innerHTML = `🔁 <b>Committee Re-Fill Request:</b> ${esc(mk.refillRemark || "Please update and re-submit your form.")}`;
    refillEl.classList.remove("hidden");
  } else {
    refillEl.classList.add("hidden");
  }

  $("kysmModal").classList.remove("hidden");
  renderKysmPage();
}

function closeKysmModal() {
  $("kysmModal").classList.add("hidden");
}

function renderUploadWidget(fileKey, label, accept = "image/*,.pdf") {
  const f = STATE.kysmDraft?.files?.[fileKey];
  const linkHtml = f && String(f.url || "").startsWith("http")
    ? ` <a href="${esc(f.url)}" target="_blank" rel="noopener" style="color:#166534;text-decoration:underline;">View</a>`
    : "";
  return `
    <div class="kysm-upload-box">
      <label style="margin:0;font-size:0.78rem;">📎 ${esc(label)}</label>
      <input type="file" accept="${accept}" onchange="uploadKysmFile('${esc(fileKey)}','${esc(label)}',this)" />
      <div id="kf_${esc(fileKey)}">
        ${f ? `<span class="kysm-file-pill">${f.isImage && (f.thumbUrl || f.imgUrl) ? `<img src="${esc(f.thumbUrl || f.imgUrl)}" onerror="this.style.display='none'"/>` : ""}✓ ${esc(f.savedName || f.name)}${linkHtml}</span>` : `<small class="muted-text">No file uploaded yet — uploads directly to Society Google Drive (KYSM folder)</small>`}
      </div>
    </div>`;
}

async function uploadKysmFile(fileKey, docLabel, inputEl) {
  const file = inputEl.files?.[0];
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) {
    alert("File size must be under 8 MB.");
    inputEl.value = "";
    return;
  }

  collectKysmCurrentPage();
  const d = STATE.kysmDraft;
  const statusEl = $("kf_" + fileKey);
  if (statusEl) {
    statusEl.innerHTML = `<small style="color:#b45309;font-weight:700;">⏳ Uploading securely to Society Google Drive (KYSM folder)...</small>`;
  }

  try {
    const isImg = /^image\//i.test(file.type || "");
    const base64Payload = isImg
      ? await fileToBase64(file, 1100, 0.78)
      : await readRawFileAsBase64(file);

    const res = await apiCall({
      action: "uploadKysmAttachment",
      flatNo: d.flatNo || STATE.user.flatNo,
      applicantName: d.headName || STATE.user.name,
      existenceType: d.existenceType || (STATE.user.role === "Tenant" ? "Tenant" : "Owner"),
      fileKey,
      docLabel,
      fileName: file.name,
      mimeType: isImg ? "image/jpeg" : (file.type || "application/pdf"),
      base64: base64Payload
    });

    if (!res.ok) {
      if (statusEl) statusEl.innerHTML = `<small class="error-text">⚠️ Upload failed: ${esc(res.error || "Try again")}</small>`;
      alert("Upload failed: " + (res.error || "Please try again."));
      return;
    }

    d.folderPath = res.folderPath || d.folderPath;
    d.folderUrl = res.folderUrl || d.folderUrl;
    d.files[fileKey] = {
      fileId: res.fileId,
      name: res.name || file.name,
      savedName: res.savedName,
      relPath: res.relPath,
      isImage: res.isImage,
      url: res.url,
      imgUrl: res.imgUrl,
      thumbUrl: res.thumbUrl
    };

    if (statusEl) {
      statusEl.innerHTML = `<span class="kysm-file-pill">${res.isImage && res.thumbUrl ? `<img src="${esc(res.thumbUrl)}" onerror="this.style.display='none'"/>` : ""}✓ ${esc(res.savedName)} <a href="${esc(res.url)}" target="_blank" rel="noopener" style="color:#166534;text-decoration:underline;">View</a></span>`;
    }
  } catch (err) {
    if (statusEl) statusEl.innerHTML = `<small class="error-text">⚠️ Upload error: ${esc(err.message)}</small>`;
    alert("Upload error: " + err.message);
  }
}

function collectKysmCurrentPage() {
  const d = STATE.kysmDraft;
  if (!d) return;
  const p = STATE.kysmPage;
  const val = id => ($(id)?.value ?? "").trim();

  if (p === 1) {
    d.headName = val("kyHeadName") || d.headName;
    d.dob = val("kyDob");
    d.contactNo = val("kyContact").replace(/\D/g, "").slice(0, 10);
    d.gender = document.querySelector("input[name='kyGender']:checked")?.value || "";
    d.occupation = val("kyOccupation");
    d.aadharNo = val("kyAadhar");
    d.address = val("kyAddress");
    d.city = val("kyCity");
    d.state = val("kyState");
    d.pinCode = val("kyPin").replace(/\D/g, "").slice(0, 6);
    d.emg1Name = val("kyEmg1Name");
    d.emg1Phone = val("kyEmg1Phone").replace(/\D/g, "").slice(0, 10);
    d.emg2Name = val("kyEmg2Name");
    d.emg2Phone = val("kyEmg2Phone").replace(/\D/g, "").slice(0, 10);
    d.existenceType = document.querySelector("input[name='kyExistence']:checked")?.value || d.existenceType;
    d.rentStart = val("kyRentStart");
    d.rentEnd = val("kyRentEnd");
    d.regOwnerName = val("kyRegOwnerName");
    d.regOwnerContact = val("kyRegOwnerContact").replace(/\D/g, "").slice(0, 10);
  } else if (p === 2 || p === 3) {
    if ($("kyTotFam")) d.totalFamily = Math.max(0, Math.min(10, Number($("kyTotFam").value || 0)));
    const start = p === 2 ? 0 : 5;
    for (let i = start; i < start + 5; i++) {
      if ($(`kyFamName_${i}`)) {
        d.family[i] = {
          name: val(`kyFamName_${i}`),
          gender: val(`kyFamGen_${i}`),
          dob: val(`kyFamDob_${i}`),
          relation: val(`kyFamRel_${i}`)
        };
      }
    }
  } else if (p === 4) {
    for (let i = 0; i < 6; i++) {
      if ($(`kySupName_${i}`)) {
        d.support[i] = {
          service: KYSM_SUPPORT_SERVICES[i],
          name: val(`kySupName_${i}`),
          contactNo: val(`kySupPhone_${i}`).replace(/\D/g, "").slice(0, 10)
        };
      }
    }
    if ($("kyTotVeh")) d.totalVehicles = Math.max(0, Math.min(9, Number($("kyTotVeh").value || 0)));
  } else if (p === 5 || p === 6) {
    if ($("kyTotVehP5")) d.totalVehicles = Math.max(0, Math.min(9, Number($("kyTotVehP5").value || 0)));
    const [s, e] = p === 5 ? [0, 7] : [7, 9];
    for (let i = s; i < e; i++) {
      if ($(`kyVehMod_${i}`)) {
        d.vehicles[i] = {
          model: val(`kyVehMod_${i}`), type: val(`kyVehType_${i}`),
          fuel: val(`kyVehFuel_${i}`), rtoType: val(`kyVehRto_${i}`), regNo: val(`kyVehReg_${i}`)
        };
      }
    }
    if (p === 6) {
      if ($("kyTotPets")) d.totalPets = Math.max(0, Math.min(4, Number($("kyTotPets").value || 0)));
      for (let i = 0; i < 4; i++) {
        if ($(`kyPetType_${i}`)) {
          d.pets[i] = { type: val(`kyPetType_${i}`), otherBreed: val(`kyPetBreed_${i}`), vaccinated: val(`kyPetVac_${i}`) };
        }
      }
    }
  } else if (p === 7) {
    d.declAccepted = Boolean($("kyDeclCheck")?.checked);
    d.declDate = val("kyDeclDate");
    d.declName = val("kyDeclName");
  } else if (p === 8) {
    d.ownerDeclName = val("kyOwnerDeclName");
    d.ownerDeclDate = val("kyOwnerDeclDate");
    d.ownerDeclPlace = val("kyOwnerDeclPlace");
  }
}

function validateKysmPhones(checkAllPages = false) {
  const d = STATE.kysmDraft;
  const p = STATE.kysmPage;
  const checks = [];
  if (checkAllPages || p === 1) {
    checks.push(["Head of Family Contact No.", d.contactNo, 1, checkAllPages]);
    checks.push(["Emergency Contact 1", d.emg1Phone, 1, false]);
    checks.push(["Emergency Contact 2", d.emg2Phone, 1, false]);
    checks.push(["Registered Owner Contact No.", d.regOwnerContact, 1, false]);
  }
  if (checkAllPages || p === 4) {
    (d.support || []).forEach((sp, i) => {
      checks.push([`Support #${i + 1} (${sp.service || KYSM_SUPPORT_SERVICES[i]}) Contact No.`, sp.contactNo, 4, Boolean(String(sp.name || "").trim())]);
    });
  }
  for (const [label, val, pg, req] of checks) {
    const digits = String(val || "").replace(/\D/g, "");
    if (req && digits.length !== 10) {
      return { ok: false, page: pg, msg: `${label} must be exactly 10 digits (currently ${digits.length}).` };
    }
    if (!req && digits.length > 0 && digits.length !== 10) {
      return { ok: false, page: pg, msg: `${label} must be 10 digits or left blank (currently ${digits.length}).` };
    }
  }
  return { ok: true };
}

function onKysmCountChange(field, maxVal, el) {
  collectKysmCurrentPage();
  const n = Math.max(0, Math.min(maxVal, Number(el.value || 0)));
  el.value = el.value === "" ? "" : n;
  STATE.kysmDraft[field] = n;
  renderKysmPage();
}

function kysmJump(pageNo) {
  collectKysmCurrentPage();
  if (pageNo > STATE.kysmPage) {
    const v = validateKysmPhones(false);
    if (!v.ok) return alert(v.msg);
  }
  STATE.kysmPage = pageNo;
  renderKysmPage();
}

function kysmNav(delta) {
  collectKysmCurrentPage();
  if (delta > 0) {
    const v = validateKysmPhones(false);
    if (!v.ok) return alert(v.msg);
  }
  const next = STATE.kysmPage + delta;
  if (next < 1 || next > 8) return;
  STATE.kysmPage = next;
  renderKysmPage();
}

function renderKysmPage() {
  const d = STATE.kysmDraft, p = STATE.kysmPage;
  $("kysmStepBar").innerHTML = KYSM_STEP_LABELS.map((lbl, idx) => {
    const pg = idx + 1;
    return `<button type="button" class="kysm-step-pill ${pg === p ? "active" : pg < p ? "done" : ""}" onclick="kysmJump(${pg})">${esc(lbl)}</button>`;
  }).join("");

  $("kysmPrevBtn").disabled = p === 1;
  $("kysmNextBtn").classList.toggle("hidden", p === 8);
  $("kysmSubmitBtn").classList.toggle("hidden", p !== 8 && !(p === 7 && d.existenceType === "Owner"));

  let html = "";
  if (p === 1) {
    html = `
      <div class="kysm-sec-title">Page 1 of 8 — Head of Family, Address, Emergency Contacts &amp; Residency</div>
      <div class="kysm-subcard" style="background:#f0fdf4;border-color:#86efac;">
        <strong style="font-size:0.84rem;color:#166534;">☁️ Automatic Secure Document Storage (Society Google Drive → KYSM Folder)</strong>
        <div style="font-size:0.78rem;color:#334155;margin-top:3px;">
          Every photo or PDF you attach below is uploaded automatically into your flat's private subfolder inside Google Drive (<b>KYSM/${esc(d.flatNo || "Flat")}_Name_Type</b>) — works on Web, GitHub Pages, Android &amp; iOS with zero folder setup.
        </div>
      </div>

      <div class="grid grid-2">
        <div><label>Flat No.</label><input value="${esc(d.flatNo)}" disabled /></div>
        <div><label>Head of Family Name *</label><input id="kyHeadName" value="${esc(d.headName)}" required /></div>
        <div><label>Date of Birth (DOB)</label><input id="kyDob" type="date" value="${esc(d.dob)}" /></div>
        <div><label>Contact No. (10 Digits) *</label><input id="kyContact" type="tel" maxlength="10" inputmode="numeric" pattern="[0-9]{10}" oninput="enforce10Digits(this)" value="${esc(d.contactNo)}" placeholder="10-digit mobile" /><small id="kyContact_err" class="error-text" style="font-size:0.72rem;display:block;"></small></div>
        <div>
          <label>Gender</label>
          <div style="display:flex;gap:0.85rem;padding:0.45rem 0;">
            ${["Male", "Female", "Preferred not to say"].map(g => `<label style="display:inline-flex;align-items:center;gap:0.35rem;font-weight:500;"><input type="radio" name="kyGender" value="${g}" ${d.gender === g ? "checked" : ""} style="width:auto;margin:0;"/>${g}</label>`).join("")}
          </div>
        </div>
        <div><label>Occupation</label><input id="kyOccupation" value="${esc(d.occupation)}" /></div>
        <div><label>Aadhar No.</label><input id="kyAadhar" value="${esc(d.aadharNo)}" placeholder="Enter 12-digit ID" /></div>
        <div>${renderUploadWidget("headPhoto", "Head of Family Passport Photo", "image/*")}</div>
        <div style="grid-column:1 / -1;">${renderUploadWidget("headAadhar", "Copy of Head of Family Aadhar Card (Mandatory)")}</div>
      </div>

      <div class="kysm-subcard">
        <label>Correspondence / Alternate Address (Permanent Address mandatory for Tenant/Lessee)</label>
        <textarea id="kyAddress" rows="2">${esc(d.address)}</textarea>
        <div class="grid grid-4">
          <div>
            <label>PIN Code (Auto-fills City &amp; State)</label>
            <input id="kyPin" maxlength="6" inputmode="numeric" value="${esc(d.pinCode)}" oninput="onKysmPinInput(this)" placeholder="6-digit PIN" />
            <small id="kyPinHint" class="muted-text" style="font-size:0.72rem;"></small>
          </div>
          <div>
            <label>State</label>
            <select id="kyState" onchange="onKysmStateChange()">
              <option value="">-- Select State --</option>
              ${Object.keys(INDIA_STATES_CITIES).sort().map(st => `<option value="${esc(st)}" ${d.state === st ? "selected" : ""}>${esc(st)}</option>`).join("")}
            </select>
          </div>
          <div style="grid-column:span 2;">
            <label>City</label>
            <select id="kyCity"></select>
          </div>
        </div>
      </div>

      <div class="kysm-subcard">
        <strong style="font-size:0.86rem;display:block;margin-bottom:0.5rem;">Emergency Contact Details</strong>
        <div class="grid grid-2">
          <div><label>(a) First Contact Person Name</label><input id="kyEmg1Name" value="${esc(d.emg1Name)}" /></div>
          <div><label>(a) First Contact Number (10 Digits)</label><input id="kyEmg1Phone" type="tel" maxlength="10" inputmode="numeric" pattern="[0-9]{10}" oninput="enforce10Digits(this)" value="${esc(d.emg1Phone)}" placeholder="10-digit mobile" /><small id="kyEmg1Phone_err" class="error-text" style="font-size:0.72rem;display:block;"></small></div>
          <div><label>(b) Second Contact Person Name</label><input id="kyEmg2Name" value="${esc(d.emg2Name)}" /></div>
          <div><label>(b) Second Contact Number (10 Digits)</label><input id="kyEmg2Phone" type="tel" maxlength="10" inputmode="numeric" pattern="[0-9]{10}" oninput="enforce10Digits(this)" value="${esc(d.emg2Phone)}" placeholder="10-digit mobile" /><small id="kyEmg2Phone_err" class="error-text" style="font-size:0.72rem;display:block;"></small></div>
        </div>
      </div>

      <div class="kysm-subcard">
        <label>Nature of Existence in Golden Valley Heights</label>
        <div style="display:flex;gap:1.25rem;padding:0.4rem 0 0.7rem;">
          ${["Owner", "Tenant", "Lessee"].map(t => `<label style="display:inline-flex;align-items:center;gap:0.35rem;"><input type="radio" name="kyExistence" value="${t}" ${d.existenceType === t ? "checked" : ""} onchange="STATE.kysmDraft.existenceType=this.value;document.getElementById('kyTenantDocsWrap').classList.toggle('hidden',this.value==='Owner');" style="width:auto;margin:0;"/>${t}</label>`).join("")}
        </div>
        <div id="kyTenantDocsWrap" class="${d.existenceType === "Owner" ? "hidden" : ""}">
          <div class="grid grid-2">
            <div><label>Rent / Lease Start Date</label><input id="kyRentStart" type="date" value="${esc(d.rentStart)}" /></div>
            <div><label>Rent / Lease End Date</label><input id="kyRentEnd" type="date" value="${esc(d.rentEnd)}" /></div>
            <div>${renderUploadWidget("rentAgreement", "Copy of Rent / Lease Agreement")}</div>
            <div>${renderUploadWidget("tenantAadhar", "Copy of Leaseholder Aadhar Card")}</div>
            <div style="grid-column:1 / -1;">${renderUploadWidget("tenantPV", "Copy of Police Verification")}</div>
          </div>
        </div>
        <div class="grid grid-2" style="margin-top:0.5rem;">
          <div><label>If part of Owner's family — Registered Owner Name</label><input id="kyRegOwnerName" value="${esc(d.regOwnerName)}" /></div>
          <div><label>Registered Owner Contact No. (10 Digits)</label><input id="kyRegOwnerContact" type="tel" maxlength="10" inputmode="numeric" pattern="[0-9]{10}" oninput="enforce10Digits(this)" value="${esc(d.regOwnerContact)}" placeholder="10-digit mobile" /><small id="kyRegOwnerContact_err" class="error-text" style="font-size:0.72rem;display:block;"></small></div>
        </div>
      </div>`;
  } else if (p === 2) {
    const famCount = Math.max(0, Math.min(10, Number(d.totalFamily || 0)));
    const showEnd = Math.min(famCount, 5);
    html = `
      <div class="kysm-sec-title">Page 2 of 8 — Family Details (Residing With You — Members 1 to 5)</div>
      <div class="kysm-subcard" style="background:#eff6ff;border-color:#93c5fd;">
        <label for="kyTotFam">How many family members reside with you? (0 to 10)</label>
        <input id="kyTotFam" type="number" min="0" max="10" value="${famCount}" oninput="onKysmCountChange('totalFamily',10,this)" style="max-width:220px;margin-bottom:0;" />
      </div>`;
    for (let i = 0; i < showEnd; i++) {
      const fm = d.family[i] || {};
      html += `
        <div class="kysm-subcard">
          <strong style="font-size:0.84rem;color:#92400e;">Family Member #${i + 1}</strong>
          <div class="grid grid-4" style="margin-top:0.4rem;">
            <div><label>Name</label><input id="kyFamName_${i}" value="${esc(fm.name)}" /></div>
            <div><label>Gender</label><select id="kyFamGen_${i}"><option value="">-- Select --</option>${["Male", "Female", "Preferred not to say"].map(g => `<option ${fm.gender === g ? "selected" : ""}>${g}</option>`).join("")}</select></div>
            <div><label>DOB</label><input id="kyFamDob_${i}" type="date" value="${esc(fm.dob)}" /></div>
            <div><label>Relationship</label><input id="kyFamRel_${i}" value="${esc(fm.relation)}" placeholder="Spouse / Son / Daughter..." /></div>
          </div>
          ${renderUploadWidget(`famPhoto_${i}`, `Member #${i + 1} Passport Photo`, "image/*")}
        </div>`;
    }
    if (showEnd === 0) html += `<div class="kysm-subcard"><p class="muted-text">No family members entered. Enter 1–10 above or click <b>Next →</b>.</p></div>`;
  } else if (p === 3) {
    const famCount = Math.max(0, Math.min(10, Number(d.totalFamily || 0)));
    html = `<div class="kysm-sec-title">Page 3 of 8 — Family Details (Continued — Members 6 to 10)</div>`;
    if (famCount <= 5) {
      html += `<div class="kysm-subcard"><p class="muted-text">You entered <b>${famCount}</b> family member(s) on Page 2. No additional entries needed here — click <b>Next →</b> to continue.</p></div>`;
    } else {
      for (let i = 5; i < famCount; i++) {
        const fm = d.family[i] || {};
        html += `
          <div class="kysm-subcard">
            <strong style="font-size:0.84rem;color:#92400e;">Family Member #${i + 1}</strong>
            <div class="grid grid-4" style="margin-top:0.4rem;">
              <div><label>Name</label><input id="kyFamName_${i}" value="${esc(fm.name)}" /></div>
              <div><label>Gender</label><select id="kyFamGen_${i}"><option value="">-- Select --</option>${["Male", "Female", "Preferred not to say"].map(g => `<option ${fm.gender === g ? "selected" : ""}>${g}</option>`).join("")}</select></div>
              <div><label>DOB</label><input id="kyFamDob_${i}" type="date" value="${esc(fm.dob)}" /></div>
              <div><label>Relationship</label><input id="kyFamRel_${i}" value="${esc(fm.relation)}" placeholder="Spouse / Son / Daughter..." /></div>
            </div>
            ${renderUploadWidget(`famPhoto_${i}`, `Member #${i + 1} Passport Photo`, "image/*")}
          </div>`;
      }
    }
  } else if (p === 4) {
    html = `<div class="kysm-sec-title">Page 4 of 8 — Details of Support System (Daily Outside Services) &amp; Vehicle Count</div>`;
    for (let i = 0; i < 6; i++) {
      const sp = d.support[i] || {};
      html += `
        <div class="kysm-subcard">
          <strong style="font-size:0.84rem;color:#92400e;">${i + 1}. ${KYSM_SUPPORT_SERVICES[i]}</strong>
          <div class="grid grid-2" style="margin-top:0.35rem;">
            <div><label>Name</label><input id="kySupName_${i}" value="${esc(sp.name)}" /></div>
            <div><label>Contact No. (10 Digits)</label><input id="kySupPhone_${i}" type="tel" maxlength="10" inputmode="numeric" pattern="[0-9]{10}" oninput="enforce10Digits(this)" value="${esc(sp.contactNo)}" placeholder="10-digit mobile" /><small id="kySupPhone_${i}_err" class="error-text" style="font-size:0.72rem;display:block;"></small></div>
            <div>${renderUploadWidget(`supAadhar_${i}`, `${KYSM_SUPPORT_SERVICES[i]} — Aadhar / Self-Declaration`)}</div>
            <div>${renderUploadWidget(`supPV_${i}`, `${KYSM_SUPPORT_SERVICES[i]} — Police Verification`)}</div>
          </div>
        </div>`;
    }
    html += `
      <p class="muted-text" style="font-size:0.78rem;margin-bottom:0.85rem;">*** (i) If your support system(s) do not have Aadhar, attach a self-declaration form. (ii) You take full responsibility for support system service providers entering Golden Valley Heights.</p>
      <div class="kysm-subcard" style="background:#eff6ff;border-color:#93c5fd;"><label for="kyTotVeh">Total Number of Vehicles (2-Wheeler &amp; 4-Wheeler) (0 to 9)</label><input id="kyTotVeh" type="number" min="0" max="9" value="${Math.max(0, Math.min(9, Number(d.totalVehicles || 0)))}" style="max-width:220px;margin-bottom:0;" /></div>`;
  } else if (p === 5) {
    const vehCount = Math.max(0, Math.min(9, Number(d.totalVehicles || 0)));
    const showEnd = Math.min(vehCount, 7);
    html = `
      <div class="kysm-sec-title">Page 5 of 8 — Vehicle Details (Vehicles 1 to 7)</div>
      <div class="kysm-subcard" style="background:#eff6ff;border-color:#93c5fd;">
        <label for="kyTotVehP5">Total Number of Vehicles (0 to 9)</label>
        <input id="kyTotVehP5" type="number" min="0" max="9" value="${vehCount}" oninput="onKysmCountChange('totalVehicles',9,this)" style="max-width:220px;margin-bottom:0;" />
      </div>`;
    for (let i = 0; i < showEnd; i++) {
      const vh = d.vehicles[i] || {};
      html += `
        <div class="kysm-subcard">
          <strong style="font-size:0.84rem;color:#92400e;">Vehicle #${i + 1}</strong>
          <div class="grid grid-4" style="margin-top:0.35rem;">
            <div><label>Vehicle Model</label><input id="kyVehMod_${i}" value="${esc(vh.model)}" placeholder="e.g., Activa / Swift" /></div>
            <div><label>Type</label><select id="kyVehType_${i}"><option value="">-- Select --</option>${["Scooter", "Bike", "Car"].map(x => `<option ${vh.type === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
            <div><label>Fuel Mode</label><select id="kyVehFuel_${i}"><option value="">-- Select --</option>${["EV", "Petrol", "Diesel", "CNG"].map(x => `<option ${vh.fuel === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
            <div><label>RTO Status</label><select id="kyVehRto_${i}"><option value="">-- Select --</option>${["RTO PASS", "NON-RTO"].map(x => `<option ${vh.rtoType === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
          </div>
          <label>Registration No.</label><input id="kyVehReg_${i}" value="${esc(vh.regNo)}" placeholder="e.g., RJ14 XX 1234" style="max-width:300px;" />
        </div>`;
    }
    if (showEnd === 0) html += `<div class="kysm-subcard"><p class="muted-text">No vehicles entered. Enter 1–9 above or click <b>Next →</b>.</p></div>`;
  } else if (p === 6) {
    const vehCount = Math.max(0, Math.min(9, Number(d.totalVehicles || 0)));
    const petCount = Math.max(0, Math.min(4, Number(d.totalPets || 0)));
    html = `<div class="kysm-sec-title">Page 6 of 8 — Vehicle Details (8 to 9) &amp; Pet Details</div>`;
    if (vehCount > 7) {
      for (let i = 7; i < vehCount; i++) {
        const vh = d.vehicles[i] || {};
        html += `
          <div class="kysm-subcard">
            <strong style="font-size:0.84rem;color:#92400e;">Vehicle #${i + 1}</strong>
            <div class="grid grid-4" style="margin-top:0.35rem;">
              <div><label>Vehicle Model</label><input id="kyVehMod_${i}" value="${esc(vh.model)}" placeholder="e.g., Activa / Swift" /></div>
              <div><label>Type</label><select id="kyVehType_${i}"><option value="">-- Select --</option>${["Scooter", "Bike", "Car"].map(x => `<option ${vh.type === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
              <div><label>Fuel Mode</label><select id="kyVehFuel_${i}"><option value="">-- Select --</option>${["EV", "Petrol", "Diesel", "CNG"].map(x => `<option ${vh.fuel === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
              <div><label>RTO Status</label><select id="kyVehRto_${i}"><option value="">-- Select --</option>${["RTO PASS", "NON-RTO"].map(x => `<option ${vh.rtoType === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
            </div>
            <label>Registration No.</label><input id="kyVehReg_${i}" value="${esc(vh.regNo)}" placeholder="e.g., RJ14 XX 1234" style="max-width:300px;" />
          </div>`;
      }
    } else {
      html += `<div class="kysm-subcard"><p class="muted-text">Total vehicles entered: <b>${vehCount}</b> (all captured on Page 5).</p></div>`;
    }
    html += `
      <div class="kysm-sec-title" style="margin-top:1rem;">Pet Details</div>
      <div class="kysm-subcard" style="background:#eff6ff;border-color:#93c5fd;">
        <label for="kyTotPets">Total No. of Pet(s) (0 to 4)</label>
        <input id="kyTotPets" type="number" min="0" max="4" value="${petCount}" oninput="onKysmCountChange('totalPets',4,this)" style="max-width:220px;margin-bottom:0;" />
      </div>`;
    for (let i = 0; i < petCount; i++) {
      const pt = d.pets[i] || {};
      html += `
        <div class="kysm-subcard">
          <strong style="font-size:0.84rem;">Pet #${i + 1}</strong>
          <div class="grid grid-4" style="margin-top:0.35rem;">
            <div><label>Pet Type</label><select id="kyPetType_${i}"><option value="">-- None --</option>${["CAT", "DOG", "OTHER"].map(x => `<option ${pt.type === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
            <div><label>Breed / Specify</label><input id="kyPetBreed_${i}" value="${esc(pt.otherBreed)}" placeholder="Breed name" /></div>
            <div style="grid-column:span 2;"><label>Up-to-date on Vaccinations?</label><select id="kyPetVac_${i}"><option value="">-- Select --</option><option value="YES" ${pt.vaccinated === "YES" ? "selected" : ""}>YES</option><option value="NO" ${pt.vaccinated === "NO" ? "selected" : ""}>NO</option></select></div>
          </div>
        </div>`;
    }
    if (petCount === 0) html += `<div class="kysm-subcard"><p class="muted-text">No pets entered. Enter 1–4 above if applicable, or click <b>Next →</b>.</p></div>`;
  } else if (p === 7) {
    html = `
      <div class="kysm-sec-title">Page 7 of 8 — Resident Acceptance &amp; Civilized Conduct Pledge</div>
      <div class="kysm-subcard">
        <p style="font-weight:700;margin-bottom:0.5rem;">I, <u>${esc(d.headName || "__________")}</u>, hereby accept and acknowledge the following points:</p>
        <ul class="kysm-decl-list">
          <li>All the above-mentioned information is correct to the best of my knowledge.</li>
          <li>If I have or will have pet(s), I guarantee proper care and up-to-date vaccinations (per Ministry of Pet Animal Health &amp; Veterinary Hospital Regulations), and assume sole legal and monetary liability for any damage or harm caused.</li>
          <li>I am attaching all the documents mentioned above with this form.</li>
          <li>The Rules and Regulations booklet (Ref No. GVHS/2024-25/INFO-L/003) of Golden Valley Heights Residential Welfare Society was shared with me and my family, and we agree to adhere to it.</li>
          <li>Under government legal norms, the Society reserves the right to change, improve, and amend society rules in the interest of the Society and its members.</li>
          <li>This is a residential society, and flat occupancy shall be used strictly for residential purposes only.</li>
          <li>If I acquire or change any vehicle(s) requiring society parking, I will promptly update the Society with vehicle details.</li>
          <li>If any changes occur in the above information, I will immediately share the updated details with the society.</li>
        </ul>
        <p style="font-size:0.84rem;background:#fffbeb;padding:0.7rem;border-radius:8px;border:1px solid #fde68a;margin-bottom:0.85rem;">
          <b>Pledge:</b> I, <b>${esc(d.headName || "__________")}</b>, hereby pledge that as a civilized citizen, I, my family members, and acquaintances will behave humbly and politely and will not engage in any disorderly, chaotic, or lawless activity or communication. The Society may take legal action in case of non-compliance.
        </p>
        <label style="display:flex;align-items:center;gap:0.55rem;cursor:pointer;margin-bottom:0.85rem;">
          <input type="checkbox" id="kyDeclCheck" ${d.declAccepted ? "checked" : ""} style="width:18px;height:18px;margin:0;" />
          <span><b>I accept all terms, rules (Ref No. GVHS/2024-25/INFO-L/003), and pledge above *</b></span>
        </label>
        <div class="grid grid-2">
          <div><label>Applicant Name</label><input id="kyDeclName" value="${esc(d.declName || d.headName)}" /></div>
          <div><label>Date</label><input id="kyDeclDate" type="date" value="${esc(d.declDate)}" /></div>
        </div>
        ${renderUploadWidget("applicantSign", "Upload Applicant Signature (Image)", "image/*")}
      </div>`;
  } else if (p === 8) {
    html = `
      <div class="kysm-sec-title">Page 8 of 8 — For Tenant or Lessee Only (Flat Owner Approval)</div>
      <div class="kysm-subcard">
        ${d.existenceType === "Owner" ? `<div class="badge" style="margin-bottom:0.75rem;background:#dcfce7;color:#166534;">You selected "Owner" on Page 1 — Page 8 is optional. You may click Submit Final KYSM Form now.</div>` : ""}
        <ol class="kysm-decl-list">
          <li>Yes, I, as the legal owner of Flat No. <b>${esc(d.flatNo)}</b>, acknowledge and confirm that the above information is true and accurate, that I have rented/leased the flat to the tenant/lessee after completing necessary legal verifications, and assume full responsibility for their conduct.</li>
          <li>Yes, I ensure that the tenant/lessee will not engage in any activity causing physical, emotional, or financial harm, will adhere to Rules &amp; Regulations (Ref No. GVHS/2024-25/INFO-L/003), and I shall withdraw possession rights if found guilty after repeated society complaints.</li>
          <li>Yes, I affirm that in the event of any intentional or unintentional damage to society or member property, the tenant/lessee (and failing them, I as the flat owner) shall bear all repair or replacement expenses.</li>
          <li>Yes, I assure that before granting or withdrawing possession rights of my flat to a tenant/lessee, I shall obtain an official Non-Objection Certificate (NOC) from the society.</li>
        </ol>
        <div class="grid grid-4">
          <div style="grid-column:span 2;"><label>Flat Owner Name</label><input id="kyOwnerDeclName" value="${esc(d.ownerDeclName || d.regOwnerName)}" /></div>
          <div><label>Date</label><input id="kyOwnerDeclDate" type="date" value="${esc(d.ownerDeclDate)}" /></div>
          <div><label>Place</label><input id="kyOwnerDeclPlace" value="${esc(d.ownerDeclPlace || "Jaipur")}" /></div>
        </div>
        ${renderUploadWidget("ownerSign", "Upload Flat Owner Approval Signature (Image)", "image/*")}
      </div>`;
  }

  $("kysmPageContent").innerHTML = html;
  $("kysmPageContent").scrollTop = 0;
  if (p === 1) populateKysmCityDropdown(d.state, d.city);
}

async function saveKysmProgress(isFinal) {
  collectKysmCurrentPage();
  const d = STATE.kysmDraft;
  if (isFinal) {
    if (!d.headName) {
      alert("Please fill Head of Family Name on Page 1 before final submission.");
      STATE.kysmPage = 1; renderKysmPage(); return;
    }
    const pv = validateKysmPhones(true);
    if (!pv.ok) {
      alert(pv.msg);
      STATE.kysmPage = pv.page; renderKysmPage(); return;
    }
    if (!d.declAccepted) {
      alert("Please tick the Declaration acceptance checkbox on Page 7 before final submission.");
      STATE.kysmPage = 7; renderKysmPage(); return;
    }
  }
  const btn = isFinal ? $("kysmSubmitBtn") : $("kysmSaveDraftBtn");
  if (btn?.disabled) return;
  const orig = btn.textContent;
  btn.disabled = true; btn.textContent = isFinal ? "Submitting..." : "Saving Draft...";
  try {
    const res = await apiCall({
      action: "saveKysmForm",
      flatNo: d.flatNo,
      currentPage: STATE.kysmPage,
      isFinal,
      folderPath: d.folderPath || "",
      folderUrl: d.folderUrl || "",
      formData: d
    });
    alert(res.ok ? res.message : res.error);
    if (res.ok) {
      if (isFinal) closeKysmModal();
      await refreshDashboard(true);
    }
  } finally {
    btn.disabled = false; btn.textContent = orig;
  }
}

/* ==================== HEAD & ADMIN KYSM TRACKER TAB ==================== */
function viewKysmAdmin() {
  const roster = STATE.dashData.kysmRoster || [];
  const submitted = roster.filter(r => r.status === "Submitted").length;
  const draft = roster.filter(r => r.status === "Draft").length;
  const refill = roster.filter(r => r.status === "Refill Requested").length;
  const pending = roster.filter(r => r.status === "Pending").length;

  return `
    <div class="grid grid-4" style="margin-bottom:1.25rem;">
      <div class="stat-box"><h4>Total Members &amp; Tenants</h4><p>${roster.length}</p></div>
      <div class="stat-box"><h4>KYSM Filled (Submitted)</h4><p style="color:#16a34a;">${submitted}</p></div>
      <div class="stat-box"><h4>Pending / Not Started</h4><p style="color:#dc2626;">${pending}</p></div>
      <div class="stat-box"><h4>Draft / Re-Fill Requested</h4><p style="color:#d97706;">${draft} Draft • ${refill} Re-Fill</p></div>
    </div>
    <div class="card">
      <div class="flex-between" style="margin-bottom:0.85rem;">
        <h3>📋 Know Your Society Member (KYSM) — All Members &amp; Tenants</h3>
        <span class="badge">Head &amp; Admin Verification Portal</span>
      </div>
      <div class="report-filter-bar">
        <div><label>Search Flat / Name</label><input id="kysmSearch" placeholder="Flat No., Name, Record No..." oninput="renderKysmAdminTable()" style="margin:0;" /></div>
        <div><label>Role</label><select id="kysmRoleFilter" onchange="renderKysmAdminTable()" style="margin:0;"><option value="">All</option><option value="Member">Member</option><option value="Tenant">Tenant</option></select></div>
        <div><label>Status</label><select id="kysmStatusFilter" onchange="renderKysmAdminTable()" style="margin:0;"><option value="">All</option><option value="Submitted">Filled (Submitted)</option><option value="Pending">Pending</option><option value="Draft">Draft (Partial)</option><option value="Refill Requested">Refill Requested</option></select></div>
      </div>
      <div style="overflow-x:auto;">
        <table>
          <thead><tr><th>Flat</th><th>Role</th><th>Name</th><th>Status</th><th>Updated / Record No</th><th>KYSM Drive Folder</th><th>Actions</th></tr></thead>
          <tbody id="kysmAdminTbody"></tbody>
        </table>
      </div>
    </div>`;
}

function renderKysmAdminTable() {
  const roster = STATE.dashData.kysmRoster || [];
  const q = ($("kysmSearch")?.value || "").toLowerCase().trim();
  const rf = $("kysmRoleFilter")?.value || "", sf = $("kysmStatusFilter")?.value || "";
  const list = roster.filter(r =>
    (!rf || r.role === rf) &&
    (!sf || r.status === sf) &&
    (!q || `${r.flatNo} ${r.applicantName} ${r.recordNo} ${r.status}`.toLowerCase().includes(q))
  );

  $("kysmAdminTbody").innerHTML = list.length ? list.map(r => {
    const idx = roster.indexOf(r);
    const stColor = r.status === "Submitted" ? "#dcfce7;color:#166534"
      : r.status === "Refill Requested" ? "#fef3c7;color:#92400e"
      : r.status === "Draft" ? "#dbeafe;color:#1e40af"
      : "#fee2e2;color:#991b1b";
    return `
      <tr>
        <td><b>${esc(r.flatNo)}</b></td>
        <td><span class="badge">${esc(r.role)}</span></td>
        <td>${esc(r.applicantName)}</td>
        <td><span class="badge" style="background:${stColor};">${esc(r.status === "Draft" ? `Draft (Pg ${r.currentPage}/8)` : r.status)}</span>${r.refillRemark ? `<br><small class="muted-text">${esc(r.refillRemark)}</small>` : ""}</td>
        <td><small>${esc(r.recordNo || "—")}<br>${esc(r.submittedAt || r.updatedAt || "")}</small></td>
        <td>${String(r.folderUrl || "").startsWith("http") ? `<a class="btn btn-outline" style="padding:0.24rem 0.55rem;font-size:0.74rem;text-decoration:none;" href="${esc(r.folderUrl)}" target="_blank" rel="noopener">📁 Open Drive Folder</a>` : `<small style="font-family:monospace;color:#334155;">${esc(r.folderUrl || "—")}</small>`}</td>
        <td style="white-space:nowrap;">
          ${r.formData ? `<button class="btn btn-success" type="button" style="padding:0.28rem 0.58rem;font-size:0.76rem;" onclick="generateKysmPdf(${idx})">📄 Generate PDF</button>` : `<small class="muted-text">Not filled</small>`}
          ${r.kysmId ? ` <button class="btn btn-danger" type="button" style="padding:0.28rem 0.58rem;font-size:0.76rem;" onclick="triggerKysmRefill(${idx})">🔁 Ask Re-Fill</button>` : ""}
        </td>
      </tr>`;
  }).join("") : "<tr><td colspan='7'>No matching records.</td></tr>";
}

async function triggerKysmRefill(rosterIdx) {
  const r = (STATE.dashData.kysmRoster || [])[rosterIdx];
  if (!r) return;
  const remark = prompt(`Enter reason for asking ${r.applicantName} (Flat ${r.flatNo}) to re-fill their KYSM Form:`, "Please re-verify details and upload clear copies of required documents.");
  if (remark === null) return;
  const res = await apiCall({
    action: "requestKysmRefill",
    kysmId: r.kysmId, flatNo: r.flatNo, role: r.role, applicantName: r.applicantName, remark
  });
  alert(res.ok ? res.message : res.error);
  if (res.ok) await refreshDashboard(true);
}

/* ==================== EXACT 8-PAGE KYSM PDF GENERATOR (MATCHING KYSM_Form.pdf) ==================== */
function generateKysmPdf(rosterIdx) {
  const rec = (STATE.dashData.kysmRoster || [])[rosterIdx];
  if (!rec || !rec.formData) return alert("KYSM form data not found.");
  const d = rec.formData, files = d.files || {};
  const s = STATE.publicData?.settings || {};
  const base = window.location.href.replace(/[^/]*$/, "");
  const resU = (u, fb) => u ? (u.startsWith("data:") || u.startsWith("http") ? u : base + u) : base + fb;
  const hImg = resU(s.headerImageDataUrl, "Header.jpg"), fImg = resU(s.footerImageDataUrl, "Footer.jpg");
  const recNo = esc(d.recordNo || rec.recordNo || `GVHRWS/KYSM/24-25/09/R1/${rec.flatNo}`);
  const chk = cond => cond ? "&#9745;" : "&#9744;";
  const imgTag = (fk, cls, fallbackText) => {
    const f = files[fk];
    if (!f) return `<div class="${cls}-ph">${fallbackText}</div>`;
    const src = f.thumbUrl || f.imgUrl || f.relPath || f.url;
    const resolved = src.startsWith("data:") || src.startsWith("http") ? src : base + src;
    return `<img class="${cls}" src="${esc(resolved)}" onerror="this.style.display='none'" alt="${esc(fallbackText)}" />`;
  };

  const pageHeader = () => `
    <div class="p-hdr">
      <img class="h-ban" src="${hImg}" onerror="this.style.display='none';this.nextElementSibling.style.display='block'"/>
      <div style="display:none;text-align:center;"><h1 style="color:#b45309;font-size:20px;">${esc(s.siteTitle || "GOLDEN VALLEY HEIGHTS")}</h1><p style="font-size:12px;font-weight:700;">${esc(s.headerSubtitle || "Residential Welfare Society")}</p></div>
      <div class="rec-line">Record No.: <b>${recNo}</b></div>
    </div>`;

  const pageFooter = (pg, total) => `
    <div class="p-ftr">
      ${pg < total ? `<div class="pto">P.T.O.</div>` : ""}
      <img class="f-ban" src="${fImg}" onerror="this.style.display='none';this.nextElementSibling.style.display='block'"/>
      <div style="display:none;font-size:10px;border-top:2px solid #111;padding-top:4px;">${esc(s.footerAddress || "")}<br/>${esc(s.footerEmail || "")} | ${esc(s.footerReg || "")}</div>
      <div class="pg-no">Page: ${pg} of ${total}</div>
    </div>`;

  const famRows = (start, end) => {
    let r = "";
    for (let i = start; i < end; i++) {
      const fm = (d.family || [])[i] || {};
      r += `<tr>
        <td style="text-align:center;width:45px;"><b>${i + 1}</b></td>
        <td>${esc(fm.name || "")}</td>
        <td style="width:155px;">${chk(fm.gender === "Male")} Male<br/>${chk(fm.gender === "Female")} Female<br/>${chk(fm.gender === "Preferred not to say")} Preferred not to say<br/>DOB: <b>${esc(fm.dob || "___/___/_____")}</b></td>
        <td>${esc(fm.relation || "")}</td>
        <td style="width:105px;text-align:center;">${imgTag(`famPhoto_${i}`, "fam-photo", "PHOTO")}</td>
      </tr>`;
    }
    return r;
  };

  const vehRows = (start, end) => {
    let r = "";
    for (let i = start; i < end; i++) {
      const vh = (d.vehicles || [])[i] || {};
      r += `<tr>
        <td style="text-align:center;width:45px;"><b>${i + 1}</b></td>
        <td>${esc(vh.model || "")}</td>
        <td style="width:100px;">${chk(vh.type === "Scooter")} Scooter<br/>${chk(vh.type === "Bike")} Bike<br/>${chk(vh.type === "Car")} Car</td>
        <td style="width:95px;">${chk(vh.fuel === "EV")} EV<br/>${chk(vh.fuel === "Petrol")} Petrol<br/>${chk(vh.fuel === "Diesel")} Diesel<br/>${chk(vh.fuel === "CNG")} CNG</td>
        <td style="width:160px;">${chk(vh.rtoType === "RTO PASS")} RTO PASS<br/>${chk(vh.rtoType === "NON-RTO")} NON-RTO<br/>No: <b>${esc(vh.regNo || "__________")}</b></td>
      </tr>`;
    }
    return r;
  };

  const supRows = KYSM_SUPPORT_SERVICES.map((svc, i) => {
    const sp = (d.support || [])[i] || {};
    return `<tr>
      <td style="text-align:center;width:42px;"><b>${i + 1}</b></td>
      <td>${esc(sp.name || "")}</td>
      <td style="font-weight:700;">${svc}</td>
      <td>${esc(sp.contactNo || "")}</td>
      <td>${chk(Boolean(files[`supAadhar_${i}`]))} Copy of AADHAR CARD<br/>${chk(Boolean(files[`supPV_${i}`]))} Copy of Police Verification</td>
    </tr>`;
  }).join("");

  const petRows = Array.from({ length: 4 }, (_, i) => {
    const pt = (d.pets || [])[i] || {};
    return `<tr>
      <td style="text-align:center;width:45px;"><b>${i + 1}</b></td>
      <td>${chk(pt.type === "CAT")} CAT &nbsp; ${chk(pt.type === "DOG")} DOG &nbsp; ${chk(pt.type === "OTHER")} ${esc(pt.otherBreed || "__________")}</td>
      <td style="width:140px;">${chk(pt.vaccinated === "YES")} YES &nbsp;&nbsp; ${chk(pt.vaccinated === "NO")} NO</td>
    </tr>`;
  }).join("");

  const docKeys = [
    ["headAadhar", "Head of Family — Aadhar Card"],
    ["rentAgreement", "Rent / Lease Agreement"],
    ["tenantAadhar", "Tenant / Leaseholder — Aadhar Card"],
    ["tenantPV", "Tenant — Police Verification"],
    ...KYSM_SUPPORT_SERVICES.flatMap((svc, i) => [
      [`supAadhar_${i}`, `Support (${svc}) — Aadhar / Self-Declaration`],
      [`supPV_${i}`, `Support (${svc}) — Police Verification`]
    ])
  ].filter(([k]) => Boolean(files[k]));

  const totalPages = docKeys.length ? 9 : 8;
  const annexHtml = docKeys.length ? `
    <div class="page">
      ${pageHeader()}
      <div class="sec-h">ATTACHED DOCUMENTS ANNEXURE (LOCAL FOLDER: ${esc(d.folderPath || rec.folderUrl || "KYSM")})</div>
      <div class="annex-grid">
        ${docKeys.map(([k, lbl]) => {
          const f = files[k];
          const src = (f.thumbUrl || f.imgUrl || f.relPath || f.url || "");
          const resolved = src.startsWith("data:") || src.startsWith("http") ? src : base + src;
          return `<div class="annex-card">
            <div class="annex-lbl">${esc(lbl)}</div>
            ${f.isImage ? `<img src="${esc(resolved)}" onerror="this.style.display='none'" />` : `<div class="pdf-badge">📄 PDF Document Attached: ${esc(f.savedName || f.name)}</div>`}
            <div style="font-size:10px;margin-top:4px;word-break:break-all;">${String(f.url || "").startsWith("http") ? `<a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.relPath || f.url)}</a>` : esc(f.relPath || f.url)}</div>
          </div>`;
        }).join("")}
      </div>
      ${pageFooter(9, totalPages)}
    </div>` : "";

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><title>KYSM Form — Flat ${esc(d.flatNo)}</title>
  <style>
    @page{size:A4 portrait;margin:8mm}
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:'Segoe UI',Arial,sans-serif;color:#111;background:#e2e8f0;font-size:12px}
    .np{text-align:center;padding:12px;background:#0f172a;position:sticky;top:0;z-index:10}
    .np button{background:#b45309;color:#fff;border:none;padding:9px 22px;border-radius:8px;font-weight:700;cursor:pointer;font-size:13px}
    .page{width:210mm;min-height:280mm;margin:10px auto;background:#fff;padding:10mm 12mm;display:flex;flex-direction:column;justify-content:space-between;page-break-after:always;box-shadow:0 4px 18px rgba(0,0,0,.15)}
    .p-hdr{border-bottom:2.5px solid #111;padding-bottom:6px;margin-bottom:8px;text-align:center}
    .h-ban{max-height:74px;max-width:100%;object-fit:contain}
    .rec-line{text-align:right;font-size:11px;margin-top:4px}
    .title-box{text-align:center;font-size:15px;font-weight:800;text-decoration:underline;margin:6px 0 10px}
    .sec-h{font-size:12.5px;font-weight:800;background:#f1f5f9;border-left:4px solid #b45309;padding:5px 8px;margin:8px 0 6px}
    .p1-top{display:flex;justify-content:space-between;gap:12px}
    .p1-fields{flex:1;line-height:1.85}
    .head-photo,.head-photo-ph{width:110px;height:132px;border:1.5px solid #111;object-fit:cover;display:flex;align-items:center;justify-content:center;font-weight:700;color:#64748b;flex-shrink:0}
    .fam-photo,.fam-photo-ph{width:82px;height:92px;border:1px solid #334155;object-fit:cover;margin:0 auto;display:flex;align-items:center;justify-content:center;font-size:10px;color:#64748b}
    .sig-img,.sig-img-ph{max-width:170px;max-height:56px;object-fit:contain;border-bottom:1.5px solid #111;display:inline-flex;align-items:center;justify-content:center;min-width:140px;min-height:38px;font-size:10px;color:#64748b}
    table{width:100%;border-collapse:collapse;margin:5px 0;font-size:11.5px}
    th,td{border:1px solid #334155;padding:5px 7px;vertical-align:middle;text-align:left}
    th{background:#f8fafc;font-weight:700;text-align:center}
    .line-val{border-bottom:1px solid #475569;padding:0 6px;font-weight:700;display:inline-block;min-width:85px}
    .terms{padding-left:18px;line-height:1.52;font-size:11.2px}
    .terms li{margin-bottom:5px}
    .p-ftr{border-top:2px solid #111;padding-top:5px;margin-top:8px;text-align:center}
    .f-ban{max-height:58px;max-width:100%;object-fit:contain}
    .pto{text-align:right;font-weight:700;font-size:10.5px;margin-bottom:2px}
    .pg-no{text-align:right;font-size:10.5px;font-weight:700;margin-top:2px}
    .annex-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px}
    .annex-card{border:1px solid #94a3b8;border-radius:6px;padding:7px;text-align:center}
    .annex-lbl{font-weight:700;font-size:11px;margin-bottom:5px;background:#f8fafc;padding:3px}
    .annex-card img{max-width:100%;max-height:210px;object-fit:contain}
    .pdf-badge{background:#fef3c7;border:1px solid #f59e0b;padding:12px 6px;border-radius:6px;font-weight:700;font-size:11px}
    @media print{body{background:#fff}.np{display:none}.page{margin:0;box-shadow:none;width:100%;min-height:276mm}}
  </style></head><body>
  <div class="np"><button onclick="window.print()">📥 Save / Download Complete KYSM PDF</button></div>

  <!-- PAGE 1 -->
  <div class="page"><div>
    ${pageHeader()}
    <div class="title-box">KNOW YOUR SOCIETY MEMBER (KYSM) FORM</div>
    <div class="p1-top">
      <div class="p1-fields">
        <div>FLAT NO.: <span class="line-val">${esc(d.flatNo)}</span></div>
        <div>Head of Family Name: <span class="line-val" style="min-width:220px;">${esc(d.headName)}</span></div>
        <div>DOB: <span class="line-val">${esc(d.dob)}</span> &nbsp; Contact No.: <span class="line-val">${esc(d.contactNo)}</span></div>
        <div>GENDER: ${chk(d.gender === "Male")} Male &nbsp; ${chk(d.gender === "Female")} Female &nbsp; ${chk(d.gender === "Preferred not to say")} Preferred not to say</div>
        <div>Occupation: <span class="line-val" style="min-width:200px;">${esc(d.occupation)}</span></div>
        <div>Aadhar No.: <span class="line-val" style="min-width:180px;">${esc(d.aadharNo)}</span> &nbsp; (${chk(Boolean(files.headAadhar))} Copy Attached)</div>
      </div>
      ${imgTag("headPhoto", "head-photo", "PHOTO")}
    </div>
    <div class="sec-h">Correspondence / Alternate Address (Permanent Address Mandatory for Tenant / Lessee)</div>
    <div style="border:1px solid #94a3b8;padding:7px;min-height:42px;margin-bottom:6px;">${esc(d.address || "—")}</div>
    <div style="margin-bottom:8px;">CITY: <span class="line-val">${esc(d.city)}</span> &nbsp; STATE: <span class="line-val">${esc(d.state)}</span> &nbsp; PIN CODE: <span class="line-val">${esc(d.pinCode)}</span></div>
    <div class="sec-h">Emergency Contact Detail</div>
    <div style="line-height:1.85;margin-bottom:8px;">
      <div><b>(a) First Person:</b> Name: <span class="line-val" style="min-width:180px;">${esc(d.emg1Name)}</span> &nbsp; Contact No.: <span class="line-val">${esc(d.emg1Phone)}</span></div>
      <div><b>(b) Second Person:</b> Name: <span class="line-val" style="min-width:180px;">${esc(d.emg2Name)}</span> &nbsp; Contact No.: <span class="line-val">${esc(d.emg2Phone)}</span></div>
    </div>
    <div class="sec-h">Detail the nature of your existence in Golden Valley Heights</div>
    <div style="line-height:1.8;">
      <div>${chk(d.existenceType === "Owner")} Owner &nbsp;&nbsp;&nbsp; ${chk(d.existenceType === "Tenant")} Tenant &nbsp;&nbsp;&nbsp; ${chk(d.existenceType === "Lessee")} Lessee</div>
      <div style="font-size:11px;margin-top:4px;">If Tenant or Lessee, documents attached:</div>
      <div>${chk(Boolean(files.rentAgreement))} Copy of Rent/Lease Agreement &nbsp;&nbsp; ${chk(Boolean(files.tenantAadhar))} Copy of Leaseholder AADHAR CARD &nbsp;&nbsp; ${chk(Boolean(files.tenantPV))} Copy of Police Verification</div>
      <div>Rent/Lease START DATE: <span class="line-val">${esc(d.rentStart)}</span> &nbsp;&nbsp; Rent/Lease END DATE: <span class="line-val">${esc(d.rentEnd)}</span></div>
      <div style="margin-top:6px;">If part of flat owner's family, Registered Flat Owner Name: <span class="line-val" style="min-width:150px;">${esc(d.regOwnerName)}</span> &amp; Contact No.: <span class="line-val">${esc(d.regOwnerContact)}</span></div>
    </div>
  </div>${pageFooter(1, totalPages)}</div>

  <!-- PAGE 2 -->
  <div class="page"><div>
    ${pageHeader()}
    <div class="sec-h">FAMILY DETAILS (Family members who reside with you in your flat — 1 to 5)</div>
    <table><thead><tr><th>Sr. No.</th><th>Name</th><th>Gender &amp; DOB</th><th>Relationship</th><th>Photo</th></tr></thead><tbody>${famRows(0, 5)}</tbody></table>
  </div>${pageFooter(2, totalPages)}</div>

  <!-- PAGE 3 -->
  <div class="page"><div>
    ${pageHeader()}
    <div class="sec-h">FAMILY DETAILS (Continued — 6 to 10)</div>
    <table><thead><tr><th>Sr. No.</th><th>Name</th><th>Gender &amp; DOB</th><th>Relationship</th><th>Photo</th></tr></thead><tbody>${famRows(5, 10)}</tbody></table>
  </div>${pageFooter(3, totalPages)}</div>

  <!-- PAGE 4 -->
  <div class="page"><div>
    ${pageHeader()}
    <div class="sec-h">DETAILS OF THE SUPPORT SYSTEM (Outside services taken daily)</div>
    <table><thead><tr><th>Sr. No.</th><th>Name</th><th>Services</th><th>Contact No.</th><th>Attached Documents</th></tr></thead><tbody>${supRows}</tbody></table>
    <p style="font-size:10.5px;margin:6px 0 12px;">*** (i) If your support system(s) do not have Aadhar, attach a self-declaration form. (ii) You take full responsibility for the above-mentioned support system service providers entering Golden Valley Heights.</p>
    <div class="sec-h">VEHICLE DETAILS (2-Wheeler &amp; 4-Wheeler parked in the building)</div>
    <div style="margin-top:8px;">Total number of Vehicle: <span class="line-val">${esc(d.totalVehicles || "0")}</span></div>
  </div>${pageFooter(4, totalPages)}</div>

  <!-- PAGE 5 -->
  <div class="page"><div>
    ${pageHeader()}
    <div class="sec-h">VEHICLE DETAILS (Sr. No. 1 to 7)</div>
    <table><thead><tr><th>Sr. No.</th><th>Vehicle Model</th><th>Type</th><th>Fuel Mode</th><th>Registration No.</th></tr></thead><tbody>${vehRows(0, 7)}</tbody></table>
  </div>${pageFooter(5, totalPages)}</div>

  <!-- PAGE 6 -->
  <div class="page"><div>
    ${pageHeader()}
    <div class="sec-h">VEHICLE DETAILS (Continued — Sr. No. 8 to 9)</div>
    <table><thead><tr><th>Sr. No.</th><th>Vehicle Model</th><th>Type</th><th>Fuel Mode</th><th>Registration No.</th></tr></thead><tbody>${vehRows(7, 9)}</tbody></table>
    <div class="sec-h" style="margin-top:12px;">PET DETAILS</div>
    <div style="margin:6px 0;">I have total no.(s) of Pet(s): <span class="line-val">${esc(d.totalPets || "0")}</span></div>
    <table><thead><tr><th>Sr. No.</th><th>BREED of the PET</th><th>Up-to-date on Vaccinations?</th></tr></thead><tbody>${petRows}</tbody></table>
  </div>${pageFooter(6, totalPages)}</div>

  <!-- PAGE 7 -->
  <div class="page"><div>
    ${pageHeader()}
    <div class="sec-h">DECLARATION &amp; PLEDGE</div>
    <p style="margin-bottom:6px;">I, <span class="line-val" style="min-width:190px;">${esc(d.declName || d.headName)}</span>, hereby accept and acknowledge the following points:</p>
    <ul class="terms">
      <li>All the above-mentioned information is correct to the best of my knowledge.</li>
      <li>If I have or will have a pet(s) in the future, I guarantee proper care and up-to-date vaccinations (as per the Ministry of Pet Animal Health and Veterinary Hospital Regulations) and accept sole legal and monetary liability for any damage or harm caused.</li>
      <li>I am attaching all the documents mentioned above with this form.</li>
      <li>The Rules and Regulations booklet (Ref No. GVHS/2024-25/INFO-L/003) of Golden Valley Heights Residential Welfare Society was shared with me and my family members, and we agree to adhere to it.</li>
      <li>Under government legal norms, Golden Valley Heights Residential Welfare Society reserves the right to change, improve, and amend society rules in the interest of the Society and its members.</li>
      <li>This is a residential society, and the occupancy of flats shall be used strictly for residential purposes only.</li>
      <li>If I acquire any new vehicle(s) or change current vehicle(s) requiring society parking, I will update the Society with vehicle details.</li>
      <li>If any changes occur in the aforementioned information, I will immediately share the updated information with the society.</li>
    </ul>
    <p style="margin:10px 0;line-height:1.55;">I, <span class="line-val" style="min-width:180px;">${esc(d.declName || d.headName)}</span>, hereby pledge that, as a civilized citizen, I, my family members, and acquaintances will behave humbly and politely. We will not engage in any disorderly, chaotic, or lawless activity or communication. The Society may take legal action in the event of non-compliance.</p>
    <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:22px;">
      <div style="line-height:1.9;">Date: <span class="line-val">${esc(d.declDate)}</span><br/>Flat No.: <span class="line-val">${esc(d.flatNo)}</span><br/><small>Place: ${esc(d.declPlace)}</small></div>
      <div style="text-align:center;">${imgTag("applicantSign", "sig-img", "Signature")}<br/><b>Signature</b><br/>Name: <span class="line-val">${esc(d.declName || d.headName)}</span></div>
    </div>
  </div>${pageFooter(7, totalPages)}</div>

  <!-- PAGE 8 -->
  <div class="page"><div>
    ${pageHeader()}
    <div class="sec-h">FOR TENANT OR LESSEE ONLY — FLAT OWNER APPROVAL</div>
    <ol class="terms" style="margin-top:8px;">
      <li>Yes, I, <span class="line-val">${esc(d.ownerDeclName)}</span>, as the legal owner of Flat No. <span class="line-val">${esc(d.flatNo)}</span>, acknowledge and confirm that the above information is true and accurate. I affirm that I have rented/leased the flat after necessary legal verifications and assume full responsibility for the conduct of the tenant/lessee.</li>
      <li>Yes, I, <span class="line-val">${esc(d.ownerDeclName)}</span>, ensure the tenant/lessee will not cause physical, emotional, or financial harm, will follow Rules &amp; Regulations (Ref No. GVHS/2024-25/INFO-L/003), and I shall withdraw possession rights if found guilty after repeated complaints.</li>
      <li>Yes, I, <span class="line-val">${esc(d.ownerDeclName)}</span>, affirm that for any intentional or unintentional damage to society or member property, the tenant/lessee (and failing them, I as flat owner) shall bear all repair or replacement expenses.</li>
      <li>Yes, I, <span class="line-val">${esc(d.ownerDeclName)}</span>, assure that before granting or withdrawing possession rights of my flat, I shall obtain an official Non-Objection Certificate (NOC) from the society.</li>
    </ol>
    <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:34px;">
      <div style="line-height:1.9;">Date: <span class="line-val">${esc(d.ownerDeclDate)}</span><br/>Place: <span class="line-val">${esc(d.ownerDeclPlace || "Jaipur")}</span></div>
      <div style="text-align:center;">${imgTag("ownerSign", "sig-img", "Owner Signature")}<br/><b>Owner Signature</b><br/>Owner Name: <span class="line-val">${esc(d.ownerDeclName)}</span></div>
    </div>
    <div style="text-align:center;margin-top:26px;font-weight:700;">***** XXXX *****</div>
  </div>${pageFooter(8, totalPages)}</div>

  ${annexHtml}
  <script>window.onload=()=>setTimeout(()=>window.print(),600);<\/script></body></html>`;

  const w = window.open("", "_blank", "width=920,height=960");
  if (!w) return alert("Please allow pop-ups in your browser to generate the KYSM PDF.");
  w.document.open(); w.document.write(html); w.document.close();
}


/* ==================== ELEVATED ADMIN — ALL GOOGLE SHEETS EXPLORER ==================== */
function colIndexToLetter(idx) {
  let n = idx + 1, s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function viewAllSheetsViewer() {
  return `
    <div class="card">
      <div class="flex-between">
        <div>
          <h3>🗂️ Attached Google Spreadsheet — Complete Live Data Viewer</h3>
          <p id="rawSheetsMeta" class="muted-text">Loading all worksheets, columns, and rows from Google Sheets...</p>
        </div>
        <div class="action-group">
          <button class="btn btn-outline" type="button" id="reloadSheetsBtn" onclick="loadAllSheetsRaw(true)">🔄 Reload Live Sheets</button>
          <button class="btn btn-success" type="button" onclick="exportRawSheetsExcel(false)">📥 Export Selected (.xlsx)</button>
          <button class="btn" type="button" onclick="exportRawSheetsExcel(true)">📚 Export All Sheets (.xlsx)</button>
        </div>
      </div>

      <div id="rawSheetPills" class="raw-sheet-pills">
        <span class="muted-text">Fetching worksheet tabs...</span>
      </div>

      <div class="report-filter-bar" style="margin-bottom:0.85rem;">
        <div style="grid-column:span 2;">
          <label for="rawSheetSearch">Search Across All Columns &amp; Rows</label>
          <input id="rawSheetSearch" placeholder="Type any value, flat no., name, ID, date, or keyword..." oninput="renderAllSheetsGrid()" style="margin:0;" />
        </div>
        <div>
          <label for="rawSheetShowEmpty">Empty Trailing Columns</label>
          <select id="rawSheetShowEmpty" onchange="renderAllSheetsGrid()" style="margin:0;">
            <option value="all">Show All Used Columns (1 to Last Col)</option>
            <option value="nonempty">Hide Completely Blank Columns</option>
          </select>
        </div>
      </div>

      <div id="rawSheetGridContainer">
        <div style="text-align:center;padding:2.5rem;color:#64748b;"><strong>⏳ Reading all tabs from the attached Google Sheet...</strong></div>
      </div>
    </div>`;
}

async function loadAllSheetsRaw(force = false) {
  const btn = $("reloadSheetsBtn");
  if (btn) { btn.disabled = true; btn.textContent = "⏳ Loading..."; }
  const box = $("rawSheetGridContainer");
  if (force && box) {
    box.innerHTML = `<div style="text-align:center;padding:2.5rem;color:#64748b;"><strong>⏳ Reloading all spreadsheets from Google Sheets...</strong></div>`;
  }
  try {
    const res = await apiCall({ action: "getAllSheetsRaw" });
    if (!res.ok) {
      if (box) box.innerHTML = `<p class="error-text" style="padding:1rem;">⚠️ ${esc(res.error || "Unable to load Google Sheets.")}</p>`;
      return;
    }
    STATE.allSheetsData = res;
    if (!STATE.selectedSheetName || (STATE.selectedSheetName !== "__ALL__" && !(res.sheets || []).some(s => s.name === STATE.selectedSheetName))) {
      STATE.selectedSheetName = res.sheets?.[0]?.name || "__ALL__";
    }
    renderAllSheetsGrid();
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "🔄 Reload Live Sheets"; }
  }
}

function selectRawSheetTab(idx) {
  const sheets = STATE.allSheetsData?.sheets || [];
  STATE.selectedSheetName = idx === -1 ? "__ALL__" : (sheets[idx]?.name || "__ALL__");
  renderAllSheetsGrid();
}

function buildSingleRawSheetHtml(sh, shIdx, query, hideBlankCols) {
  const rows = sh.rows || [];
  const totalCols = sh.colCount || (rows[0]?.length || 0);
  if (!rows.length || !totalCols) {
    return `
      <div class="card" style="margin-bottom:1rem;border:1px solid #e2e8f0;">
        <div class="flex-between">
          <h4>📄 ${esc(sh.name)} ${sh.isHidden ? `<span class="badge">Hidden Sheet</span>` : ""}</h4>
          <span class="badge">0 Rows × 0 Columns</span>
        </div>
        <p class="muted-text" style="margin-top:0.5rem;">This worksheet is currently empty.</p>
      </div>`;
  }

  let colIndices = Array.from({ length: totalCols }, (_, i) => i);
  if (hideBlankCols) {
    colIndices = colIndices.filter(ci => rows.some(r => String(r[ci] ?? "").trim() !== ""));
  }

  const headerRow = rows[0] || [];
  const bodyRows = [];
  for (let rIdx = 1; rIdx < rows.length; rIdx++) {
    const r = rows[rIdx];
    if (query) {
      const joined = colIndices.map(ci => String(r[ci] ?? "")).join(" ").toLowerCase();
      if (!joined.includes(query)) continue;
    }
    bodyRows.push({ sheetRowNum: rIdx + 1, cells: r });
  }

  const thead = `<tr>
    <th class="row-num-col">#</th>
    ${colIndices.map(ci => `<th><span class="raw-col-letter">Col ${colIndexToLetter(ci)}</span>${esc(headerRow[ci] || "(Blank Header)")}</th>`).join("")}
  </tr>`;

  const tbody = bodyRows.length ? bodyRows.map(({ sheetRowNum, cells }) => {
    const tds = colIndices.map(ci => {
      const rawVal = String(cells[ci] ?? "");
      if (rawVal.length > 140) {
        const preview = esc(rawVal.slice(0, 125)) + "…";
        return `<td>${preview}<br><button type="button" class="raw-cell-expand-btn" onclick="openCellViewer(${shIdx}, ${sheetRowNum}, ${ci})">View Full (${rawVal.length.toLocaleString()} chars)</button></td>`;
      }
      return `<td>${esc(rawVal)}</td>`;
    }).join("");
    return `<tr><td class="row-num-col">${sheetRowNum}</td>${tds}</tr>`;
  }).join("") : `<tr><td colspan="${colIndices.length + 1}" style="text-align:center;color:#64748b;padding:1rem;">${query ? "No rows match your search filter." : "Only header row exists in this sheet."}</td></tr>`;

  return `
    <div style="margin-bottom:1.25rem;">
      <div class="flex-between" style="margin-bottom:0.45rem;">
        <h4 style="color:#0f172a;">📄 ${esc(sh.name)} ${sh.isHidden ? `<span class="badge" style="background:#fee2e2;color:#991b1b;">Hidden Sheet</span>` : ""}</h4>
        <span class="badge" style="background:#dbeafe;color:#1e40af;">Showing ${bodyRows.length} of ${Math.max(0, rows.length - 1)} Data Rows • ${colIndices.length} Columns (Total Grid: ${sh.rowCount}×${sh.colCount})</span>
      </div>
      <div class="raw-sheet-scroll">
        <table class="raw-sheet-table">
          <thead>${thead}</thead>
          <tbody>${tbody}</tbody>
        </table>
      </div>
    </div>`;
}

function renderAllSheetsGrid() {
  const data = STATE.allSheetsData;
  if (!data || !data.sheets) return;

  const sheets = data.sheets;
  const totalRows = sheets.reduce((s, sh) => s + Number(sh.rowCount || 0), 0);
  const metaEl = $("rawSheetsMeta");
  if (metaEl) {
    const ts = data.fetchedAt ? new Date(data.fetchedAt).toLocaleString("en-IN") : "";
    metaEl.innerHTML = `Workbook: <b>${esc(data.spreadsheetName || "Society Database")}</b> • <b>${sheets.length}</b> Tabs • <b>${totalRows.toLocaleString("en-IN")}</b> Total Rows • Last Synced: ${esc(ts)}`;
  }

  const pillsEl = $("rawSheetPills");
  if (pillsEl) {
    pillsEl.innerHTML =
      `<button type="button" class="raw-sheet-pill ${STATE.selectedSheetName === "__ALL__" ? "active" : ""}" onclick="selectRawSheetTab(-1)">📚 All ${sheets.length} Sheets Together</button>` +
      sheets.map((sh, idx) =>
        `<button type="button" class="raw-sheet-pill ${STATE.selectedSheetName === sh.name ? "active" : ""}" onclick="selectRawSheetTab(${idx})">${esc(sh.name)} (${sh.rowCount}×${sh.colCount})${sh.isHidden ? " 🔒" : ""}</button>`
      ).join("");
  }

  const q = ($("rawSheetSearch")?.value || "").trim().toLowerCase();
  const hideBlankCols = ($("rawSheetShowEmpty")?.value || "all") === "nonempty";
  const indexedTargets = sheets
    .map((sh, idx) => ({ sh, idx }))
    .filter(({ sh }) => STATE.selectedSheetName === "__ALL__" || sh.name === STATE.selectedSheetName);

  const box = $("rawSheetGridContainer");
  if (box) {
    box.innerHTML = indexedTargets.map(({ sh, idx }) => buildSingleRawSheetHtml(sh, idx, q, hideBlankCols)).join("") || `<p class="muted-text">No sheets available.</p>`;
  }
}

function openCellViewer(shIdx, sheetRowNum, colIdx) {
  const sh = (STATE.allSheetsData?.sheets || [])[shIdx];
  if (!sh) return;
  const val = sh.rows?.[sheetRowNum - 1]?.[colIdx] ?? "";
  const colHeader = sh.rows?.[0]?.[colIdx] || `Column ${colIndexToLetter(colIdx)}`;
  $("cellViewerTitle").textContent = `${sh.name} — Cell ${colIndexToLetter(colIdx)}${sheetRowNum}`;
  $("cellViewerSub").textContent = `Header: ${colHeader} • Length: ${String(val).length.toLocaleString()} characters`;
  $("cellViewerText").textContent = String(val);
  $("cellViewerModal").classList.remove("hidden");
}

function closeCellViewer() {
  $("cellViewerModal")?.classList.add("hidden");
}

async function copyCellViewerText() {
  const txt = $("cellViewerText")?.textContent || "";
  try {
    await navigator.clipboard.writeText(txt);
    alert("Full cell content copied to clipboard!");
  } catch (e) {
    alert("Could not copy automatically — please select and copy from the box.");
  }
}

function exportRawSheetsExcel(exportAll) {
  const data = STATE.allSheetsData;
  if (!data || !data.sheets?.length) return alert("Sheets are still loading.");
  if (typeof XLSX === "undefined") return alert("Excel library not loaded yet.");

  const list = (exportAll || STATE.selectedSheetName === "__ALL__")
    ? data.sheets
    : data.sheets.filter(s => s.name === STATE.selectedSheetName);
  if (!list.length) return alert("No sheet selected.");

  const wb = XLSX.utils.book_new();
  const usedNames = new Set();
  list.forEach((sh, idx) => {
    const safeRows = (sh.rows && sh.rows.length)
      ? sh.rows.map(r => r.map(v => sanitizeExcelCell(String(v ?? "").slice(0, 32000))))
      : [["(Empty Sheet)"]];
    let tabName = String(sh.name || `Sheet_${idx + 1}`).replace(/[\/*?:[\]]/g, "_").slice(0, 31) || `Sheet_${idx + 1}`;
    while (usedNames.has(tabName)) tabName = tabName.slice(0, 28) + "_" + idx;
    usedNames.add(tabName);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(safeRows), tabName);
  });

  const baseName = exportAll || STATE.selectedSheetName === "__ALL__"
    ? "GVH_Complete_Google_Sheets_Backup"
    : `GVH_Sheet_${STATE.selectedSheetName.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  XLSX.writeFile(wb, `${baseName}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}


/* ==================== MOBILE APP (PWA + CAPACITOR) & PUSH NOTIFICATIONS ==================== */

window.addEventListener("beforeinstallprompt", e => {
  e.preventDefault();
  DEFERRED_PWA_PROMPT = e;
  $("installAppBtn")?.classList.remove("hidden");
});

async function triggerPwaInstall() {
  if (!DEFERRED_PWA_PROMPT) {
    return alert("To install on iPhone/iPad: tap Share (⬆️) → Add to Home Screen.\nOn Android: tap browser menu (⋮) → Install App.");
  }
  DEFERRED_PWA_PROMPT.prompt();
  await DEFERRED_PWA_PROMPT.userChoice;
  DEFERRED_PWA_PROMPT = null;
  $("installAppBtn")?.classList.add("hidden");
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

async function tryAutoSyncNativePush() {
  if (window.Capacitor?.Plugins?.PushNotifications) {
    await enableMobilePushNotifications(true);
    return;
  }
  if (typeof Notification !== "undefined" && Notification.permission === "granted" && FIREBASE_WEB_CONFIG.apiKey) {
    await enableMobilePushNotifications(true);
  }
}

async function enableMobilePushNotifications(silent = false) {
  const btn = $("enablePushBtn");

  // 1. Native Android / iOS App via Capacitor Push Notifications Plugin
  if (window.Capacitor?.Plugins?.PushNotifications) {
    try {
      const Push = window.Capacitor.Plugins.PushNotifications;
      const perm = await Push.requestPermissions();
      if (perm.receive !== "granted") {
        if (!silent) alert("Notification permission was denied in device settings.");
        return;
      }
      await Push.register();
      Push.addListener("registration", async tokenObj => {
        const platform = window.Capacitor.getPlatform ? window.Capacitor.getPlatform() : "MobileApp";
        const res = await apiCall({ action: "registerPushDevice", fcmToken: tokenObj.value, platform });
        if (res.ok && btn) { btn.textContent = "✓ Mobile Alerts ON"; btn.disabled = true; }
        if (!silent) alert(res.ok ? res.message : res.error);
      });
      Push.addListener("pushNotificationReceived", notif => {
        showLiveFlashToast(notif.title || "Society Alert", notif.body || "");
      });
      return;
    } catch (e) {
      if (!silent) alert("Native Push Error: " + e.message);
      return;
    }
  }

  // 2. Web / Android PWA / iOS Safari (16.4+ Home Screen PWA) via Firebase Cloud Messaging
  if (typeof Notification === "undefined") {
    if (!silent) alert("On iPhone/iPad, tap Share (⬆️) → Add to Home Screen first, then open the installed app to enable lock-screen notifications.");
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm !== "granted") {
    if (!silent) alert("Please allow notifications in your browser settings to receive Society Alerts.");
    return;
  }

  if (!FIREBASE_WEB_CONFIG.apiKey || !FIREBASE_VAPID_KEY || typeof firebase === "undefined") {
    if (btn) btn.textContent = "✓ Browser Alerts ON";
    if (!silent) alert("Browser alert permission granted! To enable background lock-screen push on closed phones, add your Firebase Web Config & VAPID Key in app.js (see MOBILE_SECURITY_SETUP_GUIDE.md).");
    return;
  }

  try {
    if (!firebase.apps.length) firebase.initializeApp(FIREBASE_WEB_CONFIG);
    const messaging = firebase.messaging();
    const swReg = await navigator.serviceWorker.register("sw.js");
    const fcmToken = await messaging.getToken({ vapidKey: FIREBASE_VAPID_KEY, serviceWorkerRegistration: swReg });
    if (!fcmToken) {
      if (!silent) alert("Could not obtain push token from Firebase.");
      return;
    }
    const platform = /iphone|ipad|ipod/i.test(navigator.userAgent) ? "iOS-PWA" : /android/i.test(navigator.userAgent) ? "Android-PWA" : "Web";
    const res = await apiCall({ action: "registerPushDevice", fcmToken, platform });
    if (res.ok && btn) { btn.textContent = "✓ Mobile Alerts ON"; }
    if (!silent) alert(res.ok ? res.message : res.error);

    messaging.onMessage(payload => {
      const n = payload.notification || {};
      showLiveFlashToast(n.title || "Golden Valley Heights", n.body || "");
      refreshDashboard(false);
    });
  } catch (err) {
    if (!silent) alert("Push registration error: " + err.message);
  }
}

async function publishMaintenancePendencyNotification(flatNo = "ALL", btnEl = null) {
  const isAll = String(flatNo || "ALL").toUpperCase() === "ALL";
  const pendingCount = (STATE.dashData?.accounts?.pendingList || []).length;
  const promptTitle = isAll
    ? `Publish Maintenance Pendency mobile notification to ALL ${pendingCount} pending flat(s)?\n\nAdd optional short note (or leave default):`
    : `Send Maintenance Pendency mobile notification to Flat ${flatNo}?\n\nAdd optional short note (or leave default):`;
  const customMessage = prompt(promptTitle, "Please clear your pending society maintenance and download your receipt.");
  if (customMessage === null) return;

  const orig = btnEl ? btnEl.textContent : "";
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = "⏳ Publishing..."; }
  try {
    const res = await apiCall({
      action: "publishPendencyAlert",
      flatNo: isAll ? "ALL" : flatNo,
      customMessage: customMessage.trim()
    });
    alert(res.ok ? res.message : res.error);
    if (res.ok) await refreshDashboard(true);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = orig; }
  }
}

function getLastSeenNotifKey() {
  return "gvh_last_seen_notif_" + (STATE.user?.role || "") + "_" + (STATE.user?.loginId || "");
}

function updateNotifBellUI(flashIfNew = false) {
  const list = STATE.dashData?.myNotifications || [];
  const lastSeen = localStorage.getItem(getLastSeenNotifKey()) || "";
  const unread = lastSeen ? list.filter(n => n.createdAt > lastSeen) : list.slice(0, 5);

  const badge = $("notifBadgeCount");
  if (badge) {
    if (unread.length > 0) {
      badge.textContent = unread.length > 9 ? "9+" : String(unread.length);
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  }

  if (flashIfNew && unread.length > 0) {
    const newest = unread[0];
    const lastFlashed = sessionStorage.getItem("gvh_last_flashed_ntf") || "";
    if (newest.notifId && newest.notifId !== lastFlashed) {
      sessionStorage.setItem("gvh_last_flashed_ntf", newest.notifId);
      showLiveFlashToast(newest.title, newest.body);
      if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.hidden) {
        try { new Notification(newest.title, { body: newest.body }); } catch (e) {}
      }
    }
  }
}

function showLiveFlashToast(title, body) {
  const el = $("liveFlashToast");
  if (!el) return;
  el.innerHTML = `<div class="toast-title">${esc(title)}</div><div class="toast-body">${esc(body)}</div>`;
  el.classList.remove("hidden");
  clearTimeout(el._hideTimer);
  el._hideTimer = setTimeout(() => el.classList.add("hidden"), 7000);
}

function openNotifDrawer() {
  const list = STATE.dashData?.myNotifications || [];
  const pm = STATE.dashData?.pushMeta || {};
  $("notifModalSub").textContent = `${list.length} Recent Alert(s) • Push Service: ${pm.fcmConfigured ? "FCM Live (" + (pm.activeDevices || 0) + " devices)" : "In-App Active"}`;

  $("notifListContainer").innerHTML = list.length ? list.map(n => {
    const cls = n.type === "PENDENCY" ? "type-pendency" : n.type === "POLL" ? "type-poll" : "";
    const dt = n.createdAt ? new Date(n.createdAt).toLocaleString("en-IN") : "";
    return `
      <div class="notif-item-row ${cls}">
        <div class="flex-between">
          <strong style="font-size:0.9rem;color:#0f172a;">${esc(n.title)}</strong>
          <span class="badge">${esc(n.type)}</span>
        </div>
        <p style="font-size:0.84rem;margin:0.35rem 0;color:#334155;">${esc(n.body)}</p>
        <small class="muted-text">By ${esc(n.sentBy || "Society")} • ${esc(dt)}${n.flatNo && n.flatNo !== "ALL" ? ` • Flat ${esc(n.flatNo)}` : ""}</small>
      </div>`;
  }).join("") : `<p class="muted-text" style="text-align:center;padding:1.5rem;">No notifications received yet.</p>`;

  if (list[0]?.createdAt) localStorage.setItem(getLastSeenNotifKey(), list[0].createdAt);
  $("notifBadgeCount")?.classList.add("hidden");
  $("notifModal")?.classList.remove("hidden");
}

function closeNotifDrawer() {
  $("notifModal")?.classList.add("hidden");
}

function startNotificationPolling() {
  if (NOTIF_POLL_TIMER) return;
  NOTIF_POLL_TIMER = setInterval(async () => {
    if (!STATE.token || !STATE.user) return;
    const res = await apiCall({ action: "getDashboardData", forceRefresh: false });
    if (res && res.ok) {
      STATE.dashData = res;
      updateNotifBellUI(true);
    }
  }, 60000);
}

document.addEventListener("DOMContentLoaded", () => {
  registerServiceWorker();
  init();
});
