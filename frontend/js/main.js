/* ═══════════════════════════════════════════════════════════════
   Beyond Kilos — Main Frontend JavaScript
   Handles animations, navbar, and common interactions
   ═══════════════════════════════════════════════════════════════ */

// ── Navbar Scroll Effect ──────────────────────────────────────
const navbar = document.getElementById('navbar');
if (navbar) {
  window.addEventListener('scroll', () => {
    if (window.scrollY > 50) {
      navbar.classList.add('scrolled');
    } else {
      navbar.classList.remove('scrolled');
    }
  });
}

// ── Mobile Nav Toggle ──────────────────────────────────────────
const navToggle = document.getElementById('navToggle');
const navLinks = document.getElementById('navLinks');
if (navToggle && navLinks) {
  navToggle.addEventListener('click', () => {
    navLinks.classList.toggle('active');
  });
  // Close on link click
  navLinks.querySelectorAll('a').forEach(link => {
    link.addEventListener('click', () => {
      navLinks.classList.remove('active');
    });
  });
}

// ── Scroll Reveal Animations ──────────────────────────────────
const observerOptions = {
  root: null,
  rootMargin: '0px 0px -80px 0px',
  threshold: 0.1,
};

const observer = new IntersectionObserver((entries) => {
  entries.forEach(entry => {
    if (entry.isIntersecting) {
      entry.target.classList.add('visible');
      observer.unobserve(entry.target);
    }
  });
}, observerOptions);

document.querySelectorAll('.animate-fade-up').forEach(el => {
  observer.observe(el);
});

// ── Smooth Scroll for Anchor Links ──────────────────────────
document.querySelectorAll('a[href^="#"]').forEach(anchor => {
  anchor.addEventListener('click', function (e) {
    const target = document.querySelector(this.getAttribute('href'));
    if (target) {
      e.preventDefault();
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
});

// ── Toast Notification System ─────────────────────────────────
function showToast(message, type = 'info', duration = 3000) {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `
    <span class="material-symbols-outlined" style="font-size:18px;">
      ${type === 'success' ? 'check_circle' : type === 'error' ? 'error' : 'info'}
    </span>
    ${message}
  `;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(100%)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// ── Auth Helpers ──────────────────────────────────────────────
const API_BASE = window.location.protocol === 'file:' ? 'http://localhost:3000' : window.location.origin;

function getToken() {
  return localStorage.getItem('diet2fit_token');
}

function getUser() {
  const user = localStorage.getItem('diet2fit_user');
  return user ? JSON.parse(user) : null;
}

function setAuth(token, user) {
  localStorage.setItem('diet2fit_token', token);
  localStorage.setItem('diet2fit_user', JSON.stringify(user));
}

function clearAuth() {
  localStorage.removeItem('diet2fit_token');
  localStorage.removeItem('diet2fit_user');
}

function isLoggedIn() {
  return !!getToken();
}

async function apiRequest(url, options = {}) {
  const token = getToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...options.headers,
  };

  try {
    const response = await fetch(`${API_BASE}${url}`, {
      ...options,
      headers,
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Something went wrong');
    }

    return data;
  } catch (err) {
    if (err.message === 'Invalid or expired token.') {
      clearAuth();
      // Only redirect to login if we are in a protected area
      if (window.location.pathname.startsWith('/portal') || window.location.pathname.startsWith('/admin')) {
        window.location.href = '/login.html';
      } else {
        // Just reload to clear UI state if on homepage/pricing
        if (typeof BeyondKilos !== 'undefined' && typeof window !== 'undefined') {
          console.warn('Session expired. Cleared auth silently.');
        }
      }
    }
    throw err;
  }
}

// ── Format Date ──────────────────────────────────────────────
function formatDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatDateTime(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getTodayDate() {
  return new Date().toISOString().split('T')[0];
}

// ── Session Validation (Persistent Login) ────────────────────
async function validateSession() {
  const token = getToken();
  if (!token) return null;
  
  try {
    const data = await apiRequest('/api/auth/me');
    if (data.user) {
      // Update stored user data in case it changed
      localStorage.setItem('diet2fit_user', JSON.stringify(data.user));
      return data.user;
    }
    return null;
  } catch (err) {
    // Token is invalid or expired — clear it silently
    clearAuth();
    return null;
  }
}

// ── Geo-Location & Currency Management ───────────────────────
let _detectedCountry = null;

async function detectCountry() {
  if (_detectedCountry) return _detectedCountry;
  const cached = localStorage.getItem('bk_country');
  if (cached) {
    _detectedCountry = cached;
    return cached;
  }

  // 1. Try IP Geolocation API 1 (geojs.io)
  try {
    const res = await fetch('https://get.geojs.io/v1/ip/country.json');
    if (res.ok) {
      const data = await res.json();
      if (data && data.country) {
        _detectedCountry = data.country.toUpperCase();
        localStorage.setItem('bk_country', _detectedCountry);
        return _detectedCountry;
      }
    }
  } catch (e) {}

  // 2. Try IP Geolocation API 2 (country.is)
  try {
    const res2 = await fetch('https://api.country.is');
    if (res2.ok) {
      const data2 = await res2.json();
      if (data2 && data2.country) {
        _detectedCountry = data2.country.toUpperCase();
        localStorage.setItem('bk_country', _detectedCountry);
        return _detectedCountry;
      }
    }
  } catch (e) {}

  // 3. Fallback to timezone
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (tz.includes('Calcutta') || tz.includes('Kolkata')) {
      _detectedCountry = 'IN';
    } else {
      _detectedCountry = 'US';
    }
  } catch (e) {
    _detectedCountry = 'IN';
  }

  localStorage.setItem('bk_country', _detectedCountry);
  return _detectedCountry;
}

function getCachedCountry() {
  if (_detectedCountry) return _detectedCountry;
  const cached = localStorage.getItem('bk_country');
  if (cached) {
    _detectedCountry = cached;
    return cached;
  }
  // Synchronous preliminary check via browser timezone before fetch completes
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (tz && !tz.includes('Calcutta') && !tz.includes('Kolkata')) {
      return 'INTL';
    }
  } catch (e) {}
  return 'IN';
}

function isInternational() {
  const c = getCachedCountry();
  return c !== 'IN';
}

function getCurrency() {
  return isInternational() ? 'USD' : 'INR';
}

function sanitizeInternationalUI() {
  if (!isInternational()) return;
  // Hide any domestic-only offers and elements from foreign visitors
  document.querySelectorAll('.domestic-only, [data-domestic-only]').forEach(el => {
    el.style.display = 'none';
  });
  const diwaliTop = document.getElementById('diwaliTopBar');
  if (diwaliTop) diwaliTop.style.display = 'none';
  const diwaliHome = document.getElementById('diwaliHomeOfferCard');
  if (diwaliHome) diwaliHome.style.display = 'none';
  const diwaliPricing = document.getElementById('diwaliOfferSection');
  if (diwaliPricing) diwaliPricing.style.display = 'none';
  // Redact any domestic rupee price tags on special pages
  document.querySelectorAll('.domestic-price-badge').forEach(el => {
    el.textContent = 'Personalized 1-on-1 plans';
  });
  document.querySelectorAll('.domestic-price-faq').forEach(el => {
    el.textContent = 'All plans include 1-on-1 video consultations, dedicated WhatsApp support, personalized diet plans, and lab report review. Your initial consultation is free.';
  });
}

// Automatically detect country & sanitize UI on load
if (typeof window !== 'undefined') {
  detectCountry().then(() => {
    sanitizeInternationalUI();
  });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', sanitizeInternationalUI);
  } else {
    sanitizeInternationalUI();
  }
}

// ── Dynamic India-Only Offer Renderer ───────────────────────
async function loadAndRenderDynamicOffer(options = {}) {
  const { topBarId, cardContainerId, onClaim, forceHide = false } = options;
  const topBarEl = topBarId ? document.getElementById(topBarId) : null;
  const cardEl = cardContainerId ? document.getElementById(cardContainerId) : null;

  if (forceHide || isInternational()) {
    if (topBarEl) { topBarEl.style.display = 'none'; topBarEl.innerHTML = ''; }
    if (cardEl) { cardEl.style.display = 'none'; cardEl.innerHTML = ''; }
    return;
  }

  try {
    const data = await apiRequest('/api/offers/active');
    if (!data || !data.active || !data.offer) {
      if (topBarEl) { topBarEl.style.display = 'none'; topBarEl.innerHTML = ''; }
      if (cardEl) { cardEl.style.display = 'none'; cardEl.innerHTML = ''; }
      return;
    }

    // Re-check in case country resolved while request was in flight
    if (forceHide || isInternational()) {
      if (topBarEl) { topBarEl.style.display = 'none'; topBarEl.innerHTML = ''; }
      if (cardEl) { cardEl.style.display = 'none'; cardEl.innerHTML = ''; }
      return;
    }

    const offer = data.offer;
    window.__activeDynamicOffer = offer;

    if (topBarEl) {
      const bannerTxt = offer.banner_text || `${offer.title} is Live! ${offer.display_price} (Worth ${offer.display_original_price})`;
      topBarEl.style.display = 'block';
      topBarEl.innerHTML = `
        <div class="diwali-strip-banner" style="cursor:pointer;" onclick="document.getElementById('${cardContainerId}')?.scrollIntoView({ behavior: 'smooth', block: 'center' })">
          <div class="diwali-marquee-track">
            <div class="diwali-marquee-content">
              <div class="diwali-marquee-item">
                <span class="diwali-marquee-pill">${offer.badge || 'SPECIAL OFFER'}</span>
                <strong class="diwali-marquee-headline">${bannerTxt}</strong>
                <span class="diwali-marquee-btn">${offer.cta_text || 'Claim Offer →'}</span>
              </div>
              <span class="diwali-marquee-sep">✦</span>
            </div>
            <div class="diwali-marquee-content" aria-hidden="true">
              <div class="diwali-marquee-item">
                <span class="diwali-marquee-pill">${offer.badge || 'SPECIAL OFFER'}</span>
                <strong class="diwali-marquee-headline">${bannerTxt}</strong>
                <span class="diwali-marquee-btn">${offer.cta_text || 'Claim Offer →'}</span>
              </div>
              <span class="diwali-marquee-sep">✦</span>
            </div>
          </div>
        </div>
      `;
    }

    if (cardEl) {
      const feats = Array.isArray(offer.features) ? offer.features : [];
      const featuresHTML = feats.map(f => `
        <div style="background:rgba(255,255,255,0.75); padding:10px 14px; border-radius:12px; border:1px solid rgba(212,168,83,0.3);">
          <div style="font-weight:700; color:#064e3b; font-size:0.92rem; display:flex; align-items:center; gap:8px;">
            <span style="color:#b48535; font-size:15px;">✦</span> ${f.title || f}
          </div>
          ${f.desc ? `<div class="text-caption" style="margin-top:2px;">${f.desc}</div>` : ''}
        </div>
      `).join('');

      const posterHTML = offer.image_url ? `
        <div style="border-radius:14px; overflow:hidden; border:1px solid rgba(212,168,83,0.35); box-shadow:0 8px 24px rgba(0,0,0,0.08); max-width:260px; margin:0 auto;">
          <img src="${offer.image_url}" alt="${offer.title}" style="width:100%; height:auto; display:block; object-fit:cover;" />
        </div>
      ` : '';

      cardEl.style.display = 'block';
      cardEl.innerHTML = `
        <div class="diwali-featured-card">
          <div class="diwali-featured-grid" style="display:grid; grid-template-columns: 1fr auto; gap: 32px; align-items:center;">
            <div>
              <div style="display:flex; align-items:center; gap:10px; margin-bottom:12px; flex-wrap:wrap;">
                <span class="diwali-badge-pill">${offer.badge || 'SPECIAL OFFER'}</span>
                <span style="font-size:0.78rem; font-weight:700; color:#b48535; letter-spacing:1px; text-transform:uppercase;">${offer.duration_label || '30 Days'}</span>
              </div>
              <h3 style="font-family:'Playfair Display',serif; font-size:clamp(1.6rem, 3vw, 2.2rem); font-weight:800; color:#064e3b; line-height:1.2; margin-bottom:8px;">
                ${offer.title}
              </h3>
              <p style="color:var(--text-secondary); font-size:0.98rem; margin-bottom:18px;">
                ${offer.subtitle || offer.tagline || ''}
              </p>
              ${featuresHTML ? `<div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:12px; margin-bottom:18px;">${featuresHTML}</div>` : ''}
              <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;">
                <span class="badge" style="background:#fee2e2; color:#991b1b; font-weight:700; border:1px solid #fca5a5;">
                  🔥 Only ${offer.slots_remaining} slots left
                </span>
              </div>
            </div>

            <div style="display:flex; flex-direction:column; align-items:center; gap:14px; text-align:center;">
              ${posterHTML}
              <div class="diwali-price-seal" style="width:130px; height:130px;">
                <span style="font-size:0.55rem; font-weight:700; text-transform:uppercase; letter-spacing:1px; color:#d4a853;">OFFER PRICE</span>
                <span style="font-size:1.85rem; font-weight:800; line-height:1; color:#fff;">${offer.display_price}</span>
                <span style="font-size:0.72rem; color:#a7f3d0; text-decoration:line-through; margin-top:2px;">Worth ${offer.display_original_price}</span>
              </div>
              <button id="btnClaimDynamicOffer" class="btn btn-primary btn-md w-full" style="background:#064e3b; border:none; color:#fff; padding:12px 24px; border-radius:var(--radius-full); font-weight:700; cursor:pointer;">
                ${offer.cta_text || `Claim Offer — ${offer.display_price}`}
              </button>
            </div>
          </div>
        </div>
      `;

      const claimBtn = document.getElementById('btnClaimDynamicOffer');
      if (claimBtn && typeof onClaim === 'function') {
        claimBtn.addEventListener('click', () => onClaim(offer));
      }

      const urlParams = new URLSearchParams(window.location.search);
      if (urlParams.get('offer')) {
        setTimeout(() => cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' }), 350);
      }
    }
  } catch (e) {
    console.log('Dynamic offer check:', e);
  }
}

// Make helpers available globally
window.BeyondKilos = {
  showToast,
  getToken,
  getUser,
  setAuth,
  clearAuth,
  isLoggedIn,
  apiRequest,
  validateSession,
  formatDate,
  formatDateTime,
  getTodayDate,
  API_BASE,
  detectCountry,
  getCachedCountry,
  isInternational,
  getCurrency,
  sanitizeInternationalUI,
  loadAndRenderDynamicOffer,
};

// ── GA4 WhatsApp & Consultation CTA Click Tracking ──────────
(function initConversionClickTracking() {
  if (typeof document === 'undefined') return;

  let lastWaClickTime = 0;
  let lastCtaClickTime = 0;
  document.addEventListener('click', function(e) {
    const waLink = e.target.closest('a[href*="wa.me"], a[href*="api.whatsapp.com"]');
    if (waLink) {
      const now = Date.now();
      if (now - lastWaClickTime < 1000) return;
      lastWaClickTime = now;

      if (typeof window.gtag === 'function') {
        window.gtag('event', 'contact_whatsapp', {
          event_category: 'engagement',
          event_label: 'WhatsApp Contact Click',
          link_url: waLink.href,
          page_location: window.location.href,
          page_title: document.title
        });
      }
      return;
    }

    const bookLink = e.target.closest('a[href*="book.html"]');
    if (bookLink) {
      const now = Date.now();
      if (now - lastCtaClickTime < 1000) return;
      lastCtaClickTime = now;

      if (typeof window.gtag === 'function') {
        window.gtag('event', 'consultation_cta_click', {
          event_category: 'engagement',
          event_label: (bookLink.textContent || '').trim().slice(0, 80) || 'Book Consultation',
          page_location: window.location.href,
          page_title: document.title
        });
      }
    }
  }, { passive: true });
})();

