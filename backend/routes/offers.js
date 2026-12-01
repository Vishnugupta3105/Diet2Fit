const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db/database');
const { authenticate, requireAdmin, generateToken } = require('../middleware/auth');

const router = express.Router();

// ── Razorpay Helper ───────────────────────────────────────────────
let razorpayInstance = null;
function getRazorpay() {
  if (razorpayInstance) return razorpayInstance;
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) return null;
  const Razorpay = require('razorpay');
  razorpayInstance = new Razorpay({ key_id: keyId, key_secret: keySecret });
  return razorpayInstance;
}

// Helper: Ensure an offer has a matching subscription_plans row and return its id
async function ensureOfferSubscriptionPlan(offer) {
  const existing = await db.query(
    'SELECT id FROM subscription_plans WHERE slug = $1 LIMIT 1',
    [offer.code]
  );
  if (existing.rows.length > 0) {
    return existing.rows[0].id;
  }

  const featureObj = {};
  const feats = typeof offer.features === 'string' ? JSON.parse(offer.features) : (offer.features || []);
  feats.forEach((f, idx) => {
    featureObj[`highlight_${idx + 1}`] = f.title ? `${f.title}${f.desc ? ' — ' + f.desc : ''}` : String(f);
  });

  const inserted = await db.query(`
    INSERT INTO subscription_plans (
      name, slug, price_monthly, display_price, price_monthly_usd, display_price_usd, tagline, features, is_popular, sort_order, is_active
    ) VALUES ($1, $2, $3, $4, NULL, NULL, $5, $6, false, 99, $7)
    RETURNING id
  `, [
    offer.title,
    offer.code,
    offer.price,
    offer.display_price,
    offer.tagline || offer.subtitle || offer.title,
    JSON.stringify(featureObj),
    Boolean(offer.is_active)
  ]);

  return inserted.rows[0].id;
}

// Helper: Count paid orders & revenue for a specific offer
async function getOfferOrderStats(offer, planId) {
  const isDiwali = offer.code === 'diwali-glow-reset';
  const whereClause = isDiwali
    ? "po.status = 'paid' AND (po.plan_id = $1 OR po.plan_name ILIKE '%diwali%')"
    : "po.status = 'paid' AND (po.plan_id = $1 OR po.plan_name = $2)";
  const params = isDiwali ? [planId] : [planId, offer.title];

  const clientsRes = await db.query(`
    SELECT 
      po.id as order_id,
      po.user_id,
      po.plan_name,
      po.amount,
      po.currency,
      po.status,
      po.razorpay_order_id,
      po.razorpay_payment_id,
      po.starts_at,
      po.expires_at,
      po.created_at as enrolled_at,
      COALESCE(u.name, po.buyer_name) as client_name,
      COALESCE(u.email, po.buyer_email) as client_email,
      COALESCE(u.phone, po.buyer_phone) as client_phone
    FROM plan_orders po
    LEFT JOIN users u ON po.user_id = u.id
    WHERE ${whereClause}
    ORDER BY po.created_at DESC
  `, params);

  const revenueRes = await db.query(`
    SELECT COALESCE(SUM(po.amount), 0) as total_revenue, COUNT(DISTINCT po.user_id) as total_clients
    FROM plan_orders po
    WHERE ${whereClause}
  `, params);

  const totalRevenue = parseInt(revenueRes.rows[0].total_revenue) || 0;
  const totalClients = parseInt(revenueRes.rows[0].total_clients) || 0;
  const totalSlots = offer.total_slots || 20;
  const slotsRemaining = Math.max(0, totalSlots - totalClients);

  return {
    clients: clientsRes.rows,
    totalRevenue,
    totalClients,
    totalSlots,
    slotsRemaining
  };
}

// ══════════════════════════════════════════════════════════════════
// GET /api/offers/active — Get currently active offer (PUBLIC)
// If none active, returns { active: false }
// ══════════════════════════════════════════════════════════════════
router.get('/active', async (req, res) => {
  try {
    const offerRes = await db.query(
      'SELECT * FROM offers WHERE is_active = true ORDER BY updated_at DESC, id DESC LIMIT 1'
    );

    if (offerRes.rows.length === 0) {
      return res.json({ active: false });
    }

    const offer = offerRes.rows[0];
    const planId = await ensureOfferSubscriptionPlan(offer);
    const stats = await getOfferOrderStats(offer, planId);

    res.json({
      active: true,
      offer: {
        id: offer.id,
        plan_id: planId,
        code: offer.code,
        title: offer.title,
        subtitle: offer.subtitle,
        tagline: offer.tagline,
        badge: offer.badge,
        price: offer.price,
        original_price: offer.original_price,
        display_price: offer.display_price,
        display_original_price: offer.display_original_price,
        currency: offer.currency || 'INR',
        duration_days: offer.duration_days || 30,
        duration_label: offer.duration_label || '30 Days (1 Month)',
        total_slots: stats.totalSlots,
        slots_taken: stats.totalClients,
        slots_remaining: stats.slotsRemaining,
        features: typeof offer.features === 'string' ? JSON.parse(offer.features) : offer.features,
        banner_text: offer.banner_text,
        cta_text: offer.cta_text,
        image_url: offer.image_url || null,
      }
    });
  } catch (err) {
    console.error('Error fetching active offer:', err);
    res.status(500).json({ error: 'Failed to fetch active offer' });
  }
});

// ══════════════════════════════════════════════════════════════════
// GET /api/offers/admin/current — All offers + selected offer details (ADMIN)
// Optional query: ?code=...
// ══════════════════════════════════════════════════════════════════
router.get('/admin/current', authenticate, requireAdmin, async (req, res) => {
  try {
    const requestedCode = req.query.code;

    const allOffersRes = await db.query(
      'SELECT id, code, title, subtitle, tagline, badge, price, original_price, display_price, display_original_price, duration_days, duration_label, total_slots, banner_text, cta_text, image_url, is_active, created_at, updated_at FROM offers ORDER BY is_active DESC, id DESC'
    );

    if (allOffersRes.rows.length === 0) {
      return res.status(404).json({ error: 'No offers found.' });
    }

    let selectedOfferRow = null;
    if (requestedCode) {
      const specificRes = await db.query('SELECT * FROM offers WHERE code = $1 LIMIT 1', [requestedCode]);
      if (specificRes.rows.length > 0) selectedOfferRow = specificRes.rows[0];
    }
    if (!selectedOfferRow) {
      const topId = allOffersRes.rows[0].id;
      const topRes = await db.query('SELECT * FROM offers WHERE id = $1 LIMIT 1', [topId]);
      selectedOfferRow = topRes.rows[0];
    }

    const planId = await ensureOfferSubscriptionPlan(selectedOfferRow);
    const orderStats = await getOfferOrderStats(selectedOfferRow, planId);

    const allClientsRes = await db.query(
      "SELECT id, name, email, phone FROM users WHERE role = 'client' ORDER BY name ASC"
    );

    res.json({
      offers: allOffersRes.rows,
      offer: {
        ...selectedOfferRow,
        plan_id: planId,
        features: typeof selectedOfferRow.features === 'string'
          ? JSON.parse(selectedOfferRow.features)
          : selectedOfferRow.features,
      },
      stats: {
        is_active: selectedOfferRow.is_active,
        total_clients: orderStats.totalClients,
        total_revenue: orderStats.totalRevenue,
        total_revenue_formatted: '₹' + (orderStats.totalRevenue / 100).toLocaleString('en-IN'),
        total_slots: orderStats.totalSlots,
        slots_taken: orderStats.totalClients,
        slots_remaining: orderStats.slotsRemaining,
      },
      clients: orderStats.clients,
      all_clients: allClientsRes.rows,
    });
  } catch (err) {
    console.error('Error fetching admin offer:', err);
    res.status(500).json({ error: 'Failed to fetch offer data' });
  }
});

// ══════════════════════════════════════════════════════════════════
// POST /api/offers/admin/create — Create a new campaign offer (ADMIN)
// ══════════════════════════════════════════════════════════════════
router.post('/admin/create', authenticate, requireAdmin, async (req, res) => {
  try {
    const {
      title,
      subtitle,
      tagline,
      badge,
      price_inr,
      original_price_inr,
      duration_days = 30,
      total_slots = 20,
      banner_text,
      cta_text,
      image_url,
      features,
      is_active = false,
    } = req.body;

    if (!title || !price_inr) {
      return res.status(400).json({ error: 'Offer title and offer price (₹) are required.' });
    }

    const priceNum = Math.round(Number(price_inr));
    if (!Number.isFinite(priceNum) || priceNum < 1) {
      return res.status(400).json({ error: 'Please enter a valid offer price in INR.' });
    }

    const origNum = original_price_inr ? Math.round(Number(original_price_inr)) : Math.max(priceNum * 2, priceNum + 500);
    const durationNum = Math.max(1, Math.round(Number(duration_days) || 30));
    const slotsNum = Math.max(1, Math.round(Number(total_slots) || 20));

    // Generate clean unique slug code
    const baseSlug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'special-offer';
    const existingSlug = await db.query('SELECT id FROM offers WHERE code = $1', [baseSlug]);
    const code = existingSlug.rows.length > 0 ? `${baseSlug}-${Date.now().toString().slice(-4)}` : baseSlug;

    const displayPrice = `₹${priceNum.toLocaleString('en-IN')}`;
    const displayOrig = `₹${origNum.toLocaleString('en-IN')}`;
    const durationLabel = `${durationNum} Days${durationNum === 30 ? ' (1 Month)' : ''}`;
    const finalBanner = (banner_text || '').trim() ||
      `✨ ${title.trim()} is Live! ${durationNum}-Day Plan for ${displayPrice} (Worth ${displayOrig}) • Limited ${slotsNum} slots!`;
    const finalCta = (cta_text || '').trim() || `Claim Offer — ${displayPrice}`;
    const finalBadge = (badge || '').trim() || 'SPECIAL OFFER';

    const featureList = Array.isArray(features) && features.length > 0
      ? features
      : [
          { title: `${durationNum}-Day Personalized Plan`, desc: 'Made around your body & lifestyle' },
          { title: '1-on-1 Video Consultation', desc: 'Start strong with Dt. Disha' },
          { title: 'Lab Report Interpretation', desc: 'Included at no extra cost' },
          { title: 'WhatsApp Guidance', desc: 'Daily check-ins & meal support' },
        ];

    const activateNow = Boolean(is_active);
    if (activateNow) {
      await db.query('UPDATE offers SET is_active = false WHERE is_active = true');
      await db.query("UPDATE subscription_plans SET is_active = false WHERE slug IN (SELECT code FROM offers)");
    }

    const insertRes = await db.query(`
      INSERT INTO offers (
        code, title, subtitle, tagline, badge, price, original_price, display_price, display_original_price,
        currency, duration_days, duration_label, total_slots, banner_text, cta_text, image_url, features, is_active
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'INR', $10, $11, $12, $13, $14, $15, $16, $17)
      RETURNING *
    `, [
      code,
      title.trim(),
      (subtitle || '').trim() || `Start today • Transform in ${durationNum} days`,
      (tagline || '').trim() || `Personalized ${durationNum}-day clinical nutrition plan`,
      finalBadge,
      priceNum * 100,
      origNum * 100,
      displayPrice,
      displayOrig,
      durationNum,
      durationLabel,
      slotsNum,
      finalBanner,
      finalCta,
      image_url || null,
      JSON.stringify(featureList),
      activateNow
    ]);

    const newOffer = insertRes.rows[0];
    await ensureOfferSubscriptionPlan(newOffer);

    res.status(201).json({
      success: true,
      offer: newOffer,
      message: activateNow
        ? `🎉 "${newOffer.title}" created and is now LIVE for Indian visitors!`
        : `✅ "${newOffer.title}" created! Toggle it ON whenever you're ready to go live.`
    });
  } catch (err) {
    console.error('Error creating offer:', err);
    res.status(500).json({ error: 'Failed to create new offer.' });
  }
});

// ══════════════════════════════════════════════════════════════════
// PUT /api/offers/admin/toggle — Toggle or update offer (ADMIN)
// ══════════════════════════════════════════════════════════════════
router.put('/admin/toggle', authenticate, requireAdmin, async (req, res) => {
  try {
    const { code = 'diwali-glow-reset', is_active, total_slots, banner_text } = req.body;

    const currentOffer = await db.query('SELECT * FROM offers WHERE code = $1', [code]);
    if (currentOffer.rows.length === 0) {
      return res.status(404).json({ error: 'Offer not found' });
    }

    const offer = currentOffer.rows[0];
    const newActive = is_active !== undefined ? Boolean(is_active) : !offer.is_active;

    if (newActive) {
      await db.query('UPDATE offers SET is_active = false WHERE code != $1', [code]);
      await db.query("UPDATE subscription_plans SET is_active = false WHERE slug IN (SELECT code FROM offers WHERE code != $1)", [code]);
    }

    await db.query(`
      UPDATE offers 
      SET is_active = $1,
          total_slots = COALESCE($2, total_slots),
          banner_text = COALESCE($3, banner_text),
          updated_at = NOW()
      WHERE code = $4
    `, [newActive, total_slots || null, banner_text || null, code]);

    await db.query('UPDATE subscription_plans SET is_active = $1 WHERE slug = $2', [newActive, code]);

    res.json({
      success: true,
      is_active: newActive,
      code,
      message: newActive
        ? `🟢 "${offer.title}" is now LIVE for Indian visitors!`
        : `⏸️ "${offer.title}" is now CLOSED.`
    });
  } catch (err) {
    console.error('Error toggling offer:', err);
    res.status(500).json({ error: 'Failed to update offer' });
  }
});

// ══════════════════════════════════════════════════════════════════
// DELETE /api/offers/admin/:code — Delete a custom offer (ADMIN)
// ══════════════════════════════════════════════════════════════════
router.delete('/admin/:code', authenticate, requireAdmin, async (req, res) => {
  try {
    const { code } = req.params;
    if (code === 'diwali-glow-reset') {
      return res.status(400).json({ error: 'The default campaign cannot be deleted; you can toggle it off instead.' });
    }
    const del = await db.query('DELETE FROM offers WHERE code = $1 RETURNING title', [code]);
    if (del.rows.length === 0) {
      return res.status(404).json({ error: 'Offer not found.' });
    }
    await db.query('UPDATE subscription_plans SET is_active = false WHERE slug = $1', [code]);
    res.json({ success: true, message: `Deleted "${del.rows[0].title}".` });
  } catch (err) {
    console.error('Error deleting offer:', err);
    res.status(500).json({ error: 'Failed to delete offer.' });
  }
});

// ══════════════════════════════════════════════════════════════════
// POST /api/offers/create-order — Direct checkout for active offer (PUBLIC/AUTH)
// ══════════════════════════════════════════════════════════════════
router.post('/create-order', async (req, res) => {
  try {
    const { offer_code } = req.body || {};
    const offerRes = offer_code
      ? await db.query('SELECT * FROM offers WHERE code = $1 AND is_active = true LIMIT 1', [offer_code])
      : await db.query('SELECT * FROM offers WHERE is_active = true ORDER BY updated_at DESC, id DESC LIMIT 1');

    if (offerRes.rows.length === 0) {
      return res.status(400).json({
        error: 'This offer is currently closed or has ended.'
      });
    }
    const offer = offerRes.rows[0];

    let user = null;
    let token = null;

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const jwtToken = authHeader.split(' ')[1];
      const jwt = require('jsonwebtoken');
      const JWT_SECRET = process.env.JWT_SECRET || 'diet2fit_secret_key_change_in_production';
      try {
        const decoded = jwt.verify(jwtToken, JWT_SECRET);
        const userRes = await db.query('SELECT * FROM users WHERE id = $1', [decoded.id]);
        if (userRes.rows.length > 0) {
          user = userRes.rows[0];
          token = jwtToken;
        }
      } catch (e) {}
    }

    if (!user) {
      const { name, email, phone } = req.body;
      if (!name || !email || !phone) {
        return res.status(400).json({
          error: 'Please provide your Name, Email, and WhatsApp Phone number to proceed.'
        });
      }

      const cleanEmail = email.trim().toLowerCase();
      const cleanPhone = phone.trim();
      const cleanName = name.trim();

      const existingUser = await db.query('SELECT * FROM users WHERE email = $1', [cleanEmail]);
      if (existingUser.rows.length > 0) {
        user = existingUser.rows[0];
        if (!user.phone && cleanPhone) {
          await db.query('UPDATE users SET phone = $1 WHERE id = $2', [cleanPhone, user.id]);
          user.phone = cleanPhone;
        }
      } else {
        const tempPassword = 'BK_' + Math.random().toString(36).substring(2, 10);
        const passwordHash = bcrypt.hashSync(tempPassword, 10);

        const newUserRes = await db.query(`
          INSERT INTO users (name, email, phone, password_hash, role)
          VALUES ($1, $2, $3, $4, 'client')
          RETURNING *
        `, [cleanName, cleanEmail, cleanPhone, passwordHash]);
        user = newUserRes.rows[0];
      }

      token = generateToken(user);
    }

    const planId = await ensureOfferSubscriptionPlan(offer);
    const planName = offer.title;

    const razorpay = getRazorpay();
    if (!razorpay) {
      return res.status(503).json({ error: 'Payment gateway not configured. Please contact support.' });
    }

    const orderAmount = offer.price;
    const order = await razorpay.orders.create({
      amount: orderAmount,
      currency: 'INR',
      receipt: `offer_${user.id}_${Date.now()}`,
      notes: {
        offer_code: offer.code,
        plan_name: planName,
        user_id: user.id.toString(),
        user_email: user.email,
        user_phone: user.phone || ''
      }
    });

    await db.query(`
      INSERT INTO plan_orders (
        user_id, plan_id, plan_name, razorpay_order_id, amount, currency, status, buyer_name, buyer_email, buyer_phone
      )
      VALUES ($1, $2, $3, $4, $5, $6, 'created', $7, $8, $9)
    `, [user.id, planId, planName, order.id, orderAmount, 'INR', user.name, user.email, user.phone]);

    res.json({
      order_id: order.id,
      amount: order.amount,
      currency: order.currency,
      plan_name: planName,
      key: process.env.RAZORPAY_KEY_ID,
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone
      }
    });
  } catch (err) {
    console.error('Error creating offer order:', err);
    res.status(500).json({ error: 'Failed to create payment order.' });
  }
});

// ══════════════════════════════════════════════════════════════════
// POST /api/offers/verify-payment — Verify payment & activate plan (PUBLIC/AUTH)
// ══════════════════════════════════════════════════════════════════
router.post('/verify-payment', async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: 'Missing payment verification data.' });
    }

    const secret = process.env.RAZORPAY_KEY_SECRET;
    if (!secret) {
      return res.status(503).json({ error: 'Payment verification not configured.' });
    }

    const body = razorpay_order_id + '|' + razorpay_payment_id;
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(body)
      .digest('hex');

    if (expectedSignature !== razorpay_signature) {
      await db.query(
        "UPDATE plan_orders SET status = 'failed' WHERE razorpay_order_id = $1",
        [razorpay_order_id]
      );
      return res.status(400).json({ error: 'Payment verification failed. Invalid signature.' });
    }

    const existingOrder = await db.query(
      'SELECT po.*, sp.slug FROM plan_orders po LEFT JOIN subscription_plans sp ON po.plan_id = sp.id WHERE po.razorpay_order_id = $1 LIMIT 1',
      [razorpay_order_id]
    );
    let durationDays = 30;
    if (existingOrder.rows.length > 0 && existingOrder.rows[0].slug) {
      const offerMatch = await db.query('SELECT duration_days FROM offers WHERE code = $1 LIMIT 1', [existingOrder.rows[0].slug]);
      if (offerMatch.rows.length > 0 && offerMatch.rows[0].duration_days) {
        durationDays = offerMatch.rows[0].duration_days;
      }
    }

    const now = new Date();
    const expiresAt = new Date(now);
    expiresAt.setDate(expiresAt.getDate() + durationDays);

    const updateRes = await db.query(`
      UPDATE plan_orders 
      SET status = 'paid', 
          razorpay_payment_id = $1, 
          razorpay_signature = $2, 
          starts_at = $3, 
          expires_at = $4
      WHERE razorpay_order_id = $5
      RETURNING *
    `, [razorpay_payment_id, razorpay_signature, now, expiresAt, razorpay_order_id]);

    if (updateRes.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found.' });
    }

    const order = updateRes.rows[0];
    const userRes = await db.query('SELECT * FROM users WHERE id = $1', [order.user_id]);
    const user = userRes.rows[0];
    const token = user ? generateToken(user) : null;

    res.json({
      success: true,
      message: `🎉 Payment successful! Welcome to ${order.plan_name}.`,
      order: {
        id: order.id,
        plan_name: order.plan_name,
        amount: order.amount,
        status: order.status,
        starts_at: order.starts_at,
        expires_at: order.expires_at
      },
      token,
      user: user ? {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role
      } : null
    });
  } catch (err) {
    console.error('Error verifying offer payment:', err);
    res.status(500).json({ error: 'Payment verification failed.' });
  }
});

// ══════════════════════════════════════════════════════════════════
// POST /api/offers/admin/assign — Admin manually assigns offer (ADMIN)
// ══════════════════════════════════════════════════════════════════
router.post('/admin/assign', authenticate, requireAdmin, async (req, res) => {
  try {
    const { user_id, payment_method = 'cash', start_date, offer_code } = req.body;

    if (!user_id) {
      return res.status(400).json({ error: 'user_id is required' });
    }

    const userRes = await db.query(
      "SELECT id, name, email, phone FROM users WHERE id = $1 AND role = 'client'",
      [user_id]
    );
    if (userRes.rows.length === 0) {
      return res.status(404).json({ error: 'Client not found.' });
    }
    const user = userRes.rows[0];

    const offerRes = offer_code
      ? await db.query('SELECT * FROM offers WHERE code = $1 LIMIT 1', [offer_code])
      : await db.query('SELECT * FROM offers ORDER BY is_active DESC, id DESC LIMIT 1');

    const offer = offerRes.rows[0];
    if (!offer) {
      return res.status(404).json({ error: 'Offer not found.' });
    }

    const planId = await ensureOfferSubscriptionPlan(offer);
    const planName = offer.title;
    const amount = offer.price;
    const durationDays = offer.duration_days || 30;

    const startsAt = start_date ? new Date(start_date) : new Date();
    const expiresAt = new Date(startsAt);
    expiresAt.setDate(expiresAt.getDate() + durationDays);

    const orderRes = await db.query(`
      INSERT INTO plan_orders (
        user_id, plan_id, plan_name, razorpay_order_id, razorpay_payment_id, amount, currency, status, starts_at, expires_at, buyer_name, buyer_email, buyer_phone
      )
      VALUES ($1, $2, $3, $4, $5, $6, 'INR', 'paid', $7, $8, $9, $10, $11)
      RETURNING *
    `, [
      user.id,
      planId,
      planName,
      `manual_offer_${Date.now()}`,
      `offline_${payment_method}_${Date.now()}`,
      amount,
      startsAt,
      expiresAt,
      user.name,
      user.email,
      user.phone
    ]);

    res.status(201).json({
      success: true,
      message: `${planName} successfully assigned to ${user.name} for ${durationDays} days!`,
      order: orderRes.rows[0]
    });
  } catch (err) {
    console.error('Error assigning offer:', err);
    res.status(500).json({ error: 'Failed to assign offer.' });
  }
});

module.exports = router;
