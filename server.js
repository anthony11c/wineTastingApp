const express = require('express');
const cookieSession = require('cookie-session');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const cors = require('cors');
const path = require('path');
const nodemailer = require('nodemailer');
const { createClient } = require('@supabase/supabase-js');
const { scanInbox } = require('./email-import');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

const SUPABASE_URL = 'https://ofwesqkqcyipgihbdkip.supabase.co';
// Get this from Supabase Dashboard → Project Settings → API → Service Role Secret
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

if (!SUPABASE_SERVICE_KEY) {
  console.error('ERROR: SUPABASE_SERVICE_KEY env var is required. Get it from Supabase Dashboard → Project Settings → API → Service Role Secret');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { persistSession: false },
});

// ─── Mailer ────────────────────────────────────────────────────────────────────
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: parseInt(process.env.SMTP_PORT || '587', 10),
  secure: process.env.SMTP_PORT === '465',
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
});

function formatDate(dateStr) {
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function weekdayDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// Free slots closest to the requested date that still fit the party size.
// Max 2 times per day, so the guest gets a choice of several days.
async function findAlternativeSlots(reservation, count = 4) {
  const todayLocal = new Date().toLocaleDateString('en-CA', { timeZone: WINERY_TZ });
  const from = [addDays(reservation.date, -21), todayLocal].sort()[1];
  const to = addDays(reservation.date, 183);   // up to ~6 months ahead (covers requests in the closed season)
  if (to < from) return [];
  const [{ data: slotRows }, { data: booked }] = await Promise.all([
    supabase.from('available_slots').select('date, slots').gte('date', from).lte('date', to),
    supabase.from('reservations').select('date, time, guests')
      .gte('date', from).lte('date', to).in('status', ['confirmed', 'pending']),
  ]);
  const used = {};
  for (const b of booked || []) used[`${b.date} ${b.time}`] = (used[`${b.date} ${b.time}`] || 0) + b.guests;
  const now = Date.now();
  const dayMs = 86400000;
  const reqDay = Date.parse(reservation.date + 'T00:00:00Z');
  const reqMin = /^\d\d:\d\d$/.test(reservation.time) ? +reservation.time.slice(0, 2) * 60 + +reservation.time.slice(3) : 15 * 60;
  const candidates = [];
  for (const row of slotRows || []) {
    for (const time of row.slots || []) {
      if (row.date === reservation.date && time === reservation.time) continue;
      if (localSlotToUtcMs(row.date, time) <= now + 2 * 3600000) continue;          // at least 2h ahead
      if ((used[`${row.date} ${time}`] || 0) + reservation.guests > SLOT_CAPACITY) continue;
      const dayDiff = Math.round((Date.parse(row.date + 'T00:00:00Z') - reqDay) / dayMs);
      const timeDiff = Math.abs(+time.slice(0, 2) * 60 + +time.slice(3) - reqMin);
      candidates.push({ date: row.date, time, dayDiff, timeDiff });
    }
  }
  // Closest day first (a later day wins a tie with an earlier one), then closest time.
  candidates.sort((a, b) => Math.abs(a.dayDiff) - Math.abs(b.dayDiff) || b.dayDiff - a.dayDiff || a.timeDiff - b.timeDiff || a.time.localeCompare(b.time));
  const perDay = {};
  const picked = [];
  for (const c of candidates) {
    if ((perDay[c.date] || 0) >= 2) continue;
    perDay[c.date] = (perDay[c.date] || 0) + 1;
    picked.push({ date: c.date, time: c.time });
    if (picked.length >= count) break;
  }
  return picked.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}

async function sendReplyEmail(reservation, message) {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) return;
  const { data: linkData } = await supabase.auth.admin.generateLink({
    type: 'magiclink',
    email: reservation.email,
    options: { redirectTo: process.env.APP_URL || 'http://localhost:3000' },
  });
  const loginLink = linkData?.properties?.action_link || (process.env.APP_URL || 'http://localhost:3000');
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: reservation.email,
    subject: `Message regarding your reservation — ${formatDate(reservation.date)} at ${reservation.time}`,
    html: `
      <div style="font-family:Georgia,serif;max-width:520px;margin:0 auto;color:#2c1a0e;">
        <p>Dear ${reservation.name},</p>
        <p>You have received a message regarding your reservation on <strong>${formatDate(reservation.date)}</strong> at <strong>${reservation.time}</strong>:</p>
        <blockquote style="border-left:3px solid #8b1a1a;margin:16px 0;padding:8px 16px;color:#444;">${message}</blockquote>
        <p>
          <a href="${loginLink}" style="display:inline-block;background:#8b1a1a;color:#fff;padding:10px 20px;text-decoration:none;border-radius:4px;">
            View your reservation
          </a>
        </p>
        <p style="font-size:12px;color:#888;">This link will log you in and take you to your bookings.</p>
      </div>
    `,
  });
}

async function sendGuestReplyNotification(reservation, message) {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) return;
  const appUrl = process.env.APP_URL || 'http://localhost:3000';
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: process.env.SMTP_FROM || process.env.SMTP_USER,
    subject: `Guest reply — ${reservation.name} · ${formatDate(reservation.date)} at ${reservation.time}`,
    html: `
      <div style="font-family:Georgia,serif;max-width:520px;margin:0 auto;color:#2c1a0e;">
        <p><strong>${reservation.name}</strong> (${reservation.email}) replied to their reservation on <strong>${formatDate(reservation.date)}</strong> at <strong>${reservation.time}</strong>:</p>
        <blockquote style="border-left:3px solid #8b1a1a;margin:16px 0;padding:8px 16px;color:#444;">${message}</blockquote>
        <p><a href="${appUrl}" style="display:inline-block;background:#8b1a1a;color:#fff;padding:10px 20px;text-decoration:none;border-radius:4px;">Open admin panel</a></p>
      </div>
    `,
  });
}

async function sendNewReservationNotification(reservation) {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) return;
  const appUrl = process.env.APP_URL || 'http://localhost:3000';
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: process.env.SMTP_FROM || process.env.SMTP_USER,
    subject: `New reservation — ${reservation.name} · ${formatDate(reservation.date)} at ${reservation.time}`,
    html: `
      <div style="font-family:Georgia,serif;max-width:520px;margin:0 auto;color:#2c1a0e;">
        <p>A new reservation request has been submitted.</p>
        <table style="border-collapse:collapse;margin:16px 0;">
          <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Name</td><td style="font-size:13px;">${reservation.name}</td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Email</td><td style="font-size:13px;">${reservation.email}</td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Phone</td><td style="font-size:13px;">${reservation.phone || '—'}</td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Date</td><td style="font-size:13px;">${formatDate(reservation.date)}</td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Time</td><td style="font-size:13px;">${reservation.time}</td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Package</td><td style="font-size:13px;">${reservation.pkg}</td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Guests</td><td style="font-size:13px;">${reservation.guests}</td></tr>
          ${reservation.notes ? `<tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Notes</td><td style="font-size:13px;">${reservation.notes}</td></tr>` : ''}
        </table>
        <p><a href="${appUrl}" style="display:inline-block;background:#8b1a1a;color:#fff;padding:10px 20px;text-decoration:none;border-radius:4px;">Open admin panel</a></p>
      </div>
    `,
  });
}

async function sendStatusEmail(reservation, status, { wasConfirmed = false, alternatives = [] } = {}) {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) return;
  const { data: linkData } = await supabase.auth.admin.generateLink({
    type: 'magiclink',
    email: reservation.email,
    options: { redirectTo: process.env.APP_URL || 'http://localhost:3000' },
  });
  const loginLink = linkData?.properties?.action_link || (process.env.APP_URL || 'http://localhost:3000');
  const isConfirmed = status === 'confirmed';
  const subject = isConfirmed
    ? `Reservation confirmed — ${formatDate(reservation.date)} at ${reservation.time}`
    : wasConfirmed
      ? `Reservation cancelled — ${formatDate(reservation.date)} at ${reservation.time}`
      : `Reservation update — ${formatDate(reservation.date)} at ${reservation.time}`;
  const appUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  const altHtml = alternatives.length ? `
    <p>These times close to your date are still available:</p>
    <table style="border-collapse:collapse;margin:8px 0 16px;">
      ${alternatives.map(a => {
        const link = `${appUrl}/?book=${a.date}&time=${a.time}&pkg=${encodeURIComponent(reservation.pkg_id)}&guests=${reservation.guests}`;
        return `<tr>
          <td style="padding:6px 14px 6px 0;font-size:13px;">${weekdayDate(a.date)}</td>
          <td style="padding:6px 14px 6px 0;font-size:13px;font-weight:bold;">${a.time}</td>
          <td style="padding:6px 0;"><a href="${link}" style="color:#8b1a1a;font-size:13px;">Book this time →</a></td>
        </tr>`;
      }).join('')}
    </table>
    <p style="font-size:12px;color:#888;">Availability can change, so please book soon if one of these suits you.</p>` : '';
  const bodyHtml = isConfirmed ? `
    <p>Dear ${escHtml(reservation.name)},</p>
    <p>We are pleased to confirm your wine tasting reservation:</p>
    <table style="border-collapse:collapse;margin:16px 0;">
      <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Date</td><td style="font-size:13px;">${formatDate(reservation.date)}</td></tr>
      <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Time</td><td style="font-size:13px;">${reservation.time}</td></tr>
      <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Package</td><td style="font-size:13px;">${escHtml(reservation.pkg)}</td></tr>
      <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Guests</td><td style="font-size:13px;">${reservation.guests}</td></tr>
    </table>
    <p>We look forward to welcoming you to Cossetto Winery. See you soon!</p>
  ` : `
    <p>Dear ${escHtml(reservation.name)},</p>
    ${wasConfirmed
      ? `<p>Unfortunately we have to cancel your confirmed reservation on <strong>${formatDate(reservation.date)}</strong> at <strong>${reservation.time}</strong>.</p>`
      : `<p>Unfortunately we are unable to accommodate your reservation on <strong>${formatDate(reservation.date)}</strong> at <strong>${reservation.time}</strong>.</p>`}
    ${altHtml}
    <p>We apologise for the inconvenience${alternatives.length ? '' : ' — please feel free to book another date'}. We would love to welcome you.</p>
  `;
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: reservation.email,
    subject,
    html: `
      <div style="font-family:Georgia,serif;max-width:520px;margin:0 auto;color:#2c1a0e;">
        ${bodyHtml}
        <p>
          <a href="${loginLink}" style="display:inline-block;background:#8b1a1a;color:#fff;padding:10px 20px;text-decoration:none;border-radius:4px;">
            View your reservation
          </a>
        </p>
        <p style="font-size:12px;color:#888;">This link will log you in and take you to your bookings.</p>
      </div>
    `,
  });
}

async function sendReminderEmail(reservation) {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) return;
  const { data: linkData } = await supabase.auth.admin.generateLink({
    type: 'magiclink',
    email: reservation.email,
    options: { redirectTo: process.env.APP_URL || 'http://localhost:3000' },
  });
  const loginLink = linkData?.properties?.action_link || (process.env.APP_URL || 'http://localhost:3000');
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: reservation.email,
    subject: `Reminder: your wine tasting tomorrow — ${formatDate(reservation.date)} at ${reservation.time}`,
    html: `
      <div style="font-family:Georgia,serif;max-width:520px;margin:0 auto;color:#2c1a0e;">
        <p>Dear ${reservation.name},</p>
        <p>This is a friendly reminder of your upcoming wine tasting at Cossetto Winery:</p>
        <table style="border-collapse:collapse;margin:16px 0;">
          <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Date</td><td style="font-size:13px;">${formatDate(reservation.date)}</td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Time</td><td style="font-size:13px;">${reservation.time}</td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Package</td><td style="font-size:13px;">${reservation.pkg}</td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#888;font-size:12px;">Guests</td><td style="font-size:13px;">${reservation.guests}</td></tr>
        </table>
        <p>If your plans have changed, please let us know by replying through your booking.</p>
        <p>
          <a href="${loginLink}" style="display:inline-block;background:#8b1a1a;color:#fff;padding:10px 20px;text-decoration:none;border-radius:4px;">
            View your reservation
          </a>
        </p>
        <p>We look forward to welcoming you!</p>
      </div>
    `,
  });
}

// Reservation dates/times are winery local time; convert to a UTC timestamp.
const WINERY_TZ = 'Europe/Zagreb';
function localSlotToUtcMs(date, time) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const asUtc = Date.UTC(y, m - 1, d, hh, mm);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: WINERY_TZ, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(asUtc)).map(p => [p.type, p.value]));
  const tzAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return asUtc - (tzAsUtc - asUtc);
}

// ─── Admin credentials ──────────────────────────────────────────────────────
const ADMIN_HASH = '$2a$10$zXuEINe5i5AlUm0hjrvaQObjqOqpINHUtvPpUKe1e1ggzuz6cVNN2';

// ─── Middleware ────────────────────────────────────────────────────────────────
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
// Admin login lives in a signed cookie, so it works on every Vercel instance
// (an in-memory session is lost whenever a request hits a different instance).
// The signing key is SESSION_SECRET, or else derived from the Supabase service key — never a public default.
app.set('trust proxy', 1);
app.use(cookieSession({
  name: 'cossetto_admin',
  keys: [process.env.SESSION_SECRET || crypto.createHmac('sha256', SUPABASE_SERVICE_KEY).update('admin-session-v1').digest('hex')],
  maxAge: 8 * 60 * 60 * 1000,
  httpOnly: true,
  sameSite: 'lax',
  secure: !!process.env.VERCEL,
}));
app.use(express.static(path.join(__dirname)));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'wine-degustation-app.html'));
});

function requireAdmin(req, res, next) {
  if (!req.session?.adminLoggedIn) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

// ─── Auth ──────────────────────────────────────────────────────────────────────
app.post('/api/admin/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  if (username !== 'cossettoAdmin') return res.status(401).json({ error: 'Invalid credentials' });
  const valid = await bcrypt.compare(password, ADMIN_HASH);
  if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
  req.session.adminLoggedIn = true;
  req.session.adminUsername = username;
  res.json({ ok: true, username });
});

app.post('/api/admin/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

app.get('/api/admin/me', (req, res) => {
  if (req.session?.adminLoggedIn) return res.json({ loggedIn: true, username: req.session.adminUsername });
  res.json({ loggedIn: false });
});

// ─── Packages ─────────────────────────────────────────────────────────────────
app.get('/api/packages', async (req, res) => {
  const { data, error } = await supabase.from('packages').select('*').order('sort_order');
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

const SLOT_CAPACITY = 25;

async function syncSlotCapacity(date, time) {
  const [{ data: bookings }, { data: slotRow }] = await Promise.all([
    supabase.from('reservations').select('guests').eq('date', date).eq('time', time).in('status', ['confirmed', 'pending']),
    supabase.from('available_slots').select('slots').eq('date', date).maybeSingle(),
  ]);
  if (!slotRow) return;
  const totalGuests = (bookings || []).reduce((sum, r) => sum + r.guests, 0);
  const currentSlots = slotRow.slots || [];
  const isAvailable = currentSlots.includes(time);
  if (totalGuests >= SLOT_CAPACITY && isAvailable) {
    await supabase.from('available_slots').update({ slots: currentSlots.filter(t => t !== time) }).eq('date', date);
  } else if (totalGuests < SLOT_CAPACITY && !isAvailable) {
    await supabase.from('available_slots').update({ slots: [...currentSlots, time].sort() }).eq('date', date);
  }
}

// ─── Slots ────────────────────────────────────────────────────────────────────
app.get('/api/slots', async (req, res) => {
  const { date } = req.query;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'date query param required (YYYY-MM-DD)' });
  }

  const [{ data: slotRow }, { data: booked }] = await Promise.all([
    supabase.from('available_slots').select('slots').eq('date', date).maybeSingle(),
    supabase.from('reservations').select('time').eq('date', date).in('status', ['confirmed', 'pending']),
  ]);

  const allSlots = slotRow?.slots || [];
  const bookedTimes = (booked || []).map(r => r.time);
  res.json({ date, slots: allSlots.filter(t => !bookedTimes.includes(t)), allSlots });
});

app.get('/api/slots/calendar', async (req, res) => {
  const { year, month } = req.query;
  if (!year || !month) return res.status(400).json({ error: 'year and month required' });
  const y = parseInt(year, 10);
  const m = String(parseInt(month, 10)).padStart(2, '0');
  const daysInMonth = new Date(y, parseInt(month, 10), 0).getDate();
  const from = `${y}-${m}-01`;
  const to = `${y}-${m}-${String(daysInMonth).padStart(2, '0')}`;

  const [{ data: slotsData }, { data: bookingsData }] = await Promise.all([
    supabase.from('available_slots').select('date, slots').gte('date', from).lte('date', to),
    supabase.from('reservations').select('date').gte('date', from).lte('date', to).in('status', ['confirmed', 'pending']),
  ]);

  const result = {};
  for (const row of (slotsData || [])) {
    const count = (bookingsData || []).filter(r => r.date === row.date).length;
    result[row.date] = { total: row.slots.length, booked: count, available: row.slots.length - count };
  }
  res.json(result);
});

app.put('/api/admin/slots/:date', requireAdmin, async (req, res) => {
  const { date } = req.params;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date format' });
  const { slots } = req.body;
  if (!Array.isArray(slots)) return res.status(400).json({ error: 'slots must be an array' });
  const { error } = await supabase.from('available_slots').upsert({ date, slots });
  if (error) return res.status(500).json({ error: error.message });
  res.json({ date, slots });
});

app.delete('/api/admin/slots/:date', requireAdmin, async (req, res) => {
  const { date } = req.params;
  const { error } = await supabase.from('available_slots').delete().eq('date', date);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ ok: true });
});

// ─── Reservations (Guest) ──────────────────────────────────────────────────────
app.post('/api/reservations', async (req, res) => {
  const { name, email, phone, date, time, pkg, guests, notes } = req.body;

  if (!name || !email || !date || !time || !pkg || !guests) {
    return res.status(400).json({ error: 'Missing required fields: name, email, date, time, pkg, guests' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid date format' });

  const now = new Date();
  const slotDateTime = new Date(`${date}T${time}:00`);
  if (slotDateTime <= now) return res.status(409).json({ error: 'This time slot has already passed' });

  const { data: pkgData } = await supabase.from('packages').select('*').eq('id', pkg).maybeSingle();
  if (!pkgData) return res.status(400).json({ error: `Unknown package: ${pkg}` });

  const guestCount = parseInt(guests, 10);
  if (isNaN(guestCount) || guestCount < 1 || guestCount > 10) {
    return res.status(400).json({ error: 'guests must be between 1 and 10' });
  }

  const { data: slotRow } = await supabase.from('available_slots').select('slots').eq('date', date).maybeSingle();
  if (!slotRow?.slots?.includes(time)) return res.status(409).json({ error: 'This time slot is not available' });

  const { data: existingBookings } = await supabase.from('reservations').select('guests')
    .eq('date', date).eq('time', time).in('status', ['confirmed', 'pending']);
  const currentGuests = (existingBookings || []).reduce((sum, r) => sum + r.guests, 0);
  if (currentGuests + guestCount > SLOT_CAPACITY) {
    return res.status(409).json({ error: `This time slot only has ${SLOT_CAPACITY - currentGuests} spots remaining` });
  }

  const { data: newRes, error } = await supabase.from('reservations').insert({
    name, email, phone: phone || '', date, time,
    pkg: pkgData.name, pkg_id: pkgData.id,
    guests: guestCount, status: 'pending',
    notes: notes || '',
  }).select().single();

  if (error) return res.status(500).json({ error: error.message });
  await syncSlotCapacity(date, time);
  await sendNewReservationNotification(newRes).catch(err => console.error('New reservation email failed:', err.message));
  res.status(201).json(newRes);
});

// ─── Reservations (Admin) ──────────────────────────────────────────────────────
app.get('/api/admin/reservations', requireAdmin, async (req, res) => {
  const { status, date } = req.query;
  let query = supabase.from('reservations').select('*').order('id', { ascending: true });
  if (status) query = query.eq('status', status);
  if (date) query = query.eq('date', date);
  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.get('/api/admin/reservations/:id', requireAdmin, async (req, res) => {
  const { data, error } = await supabase.from('reservations').select('*').eq('id', req.params.id).maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Reservation not found' });
  res.json(data);
});

app.patch('/api/admin/reservations/:id', requireAdmin, async (req, res) => {
  const { status } = req.body;
  const allowed = ['pending', 'confirmed', 'declined'];
  if (!allowed.includes(status)) return res.status(400).json({ error: `status must be one of: ${allowed.join(', ')}` });
  const { data: before } = await supabase.from('reservations').select('status').eq('id', req.params.id).maybeSingle();
  if (!before) return res.status(404).json({ error: 'Reservation not found' });
  const { data, error } = await supabase.from('reservations')
    .update({ status }).eq('id', req.params.id).select().maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Reservation not found' });
  if (/^\d\d:\d\d$/.test(data.time)) await syncSlotCapacity(data.date, data.time);
  let alternatives = [];
  if (status !== before.status && (status === 'confirmed' || status === 'declined')) {
    if (status === 'declined') {
      alternatives = await findAlternativeSlots(data).catch(err => { console.error('Alternative slots failed:', err.message); return []; });
    }
    await sendStatusEmail(data, status, { wasConfirmed: before.status === 'confirmed', alternatives })
      .catch(err => console.error('Status email failed:', err.message));
  }
  res.json({ ...data, alternatives });
});

app.post('/api/admin/reservations/:id/reply', requireAdmin, async (req, res) => {
  const { message } = req.body;
  if (!message?.trim()) return res.status(400).json({ error: 'message is required' });

  const { data: existing, error: fetchErr } = await supabase.from('reservations')
    .select('*').eq('id', req.params.id).maybeSingle();
  if (fetchErr || !existing) return res.status(404).json({ error: 'Reservation not found' });

  const replies = [
    ...(existing.replies || []),
    { message: message.trim(), sentAt: new Date().toISOString(), from: 'winery', sentBy: req.session.adminUsername },
  ];
  const { data, error } = await supabase.from('reservations')
    .update({ replies }).eq('id', req.params.id).select().single();
  if (error) return res.status(500).json({ error: error.message });
  await sendReplyEmail(existing, message.trim()).catch(err => console.error('Reply email failed:', err.message));
  res.json({ ok: true, reservation: data });
});

app.post('/api/reservations/:id/reply', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' });
  const { data: { user }, error: authError } = await supabase.auth.getUser(authHeader.slice(7));
  if (authError || !user) return res.status(401).json({ error: 'Unauthorized' });

  const { message } = req.body;
  if (!message?.trim()) return res.status(400).json({ error: 'message is required' });

  const { data: existing, error: fetchErr } = await supabase.from('reservations').select('*').eq('id', req.params.id).maybeSingle();
  if (fetchErr || !existing) return res.status(404).json({ error: 'Reservation not found' });
  if (existing.email !== user.email) return res.status(403).json({ error: 'Forbidden' });

  const replies = [
    ...(existing.replies || []),
    { message: message.trim(), sentAt: new Date().toISOString(), from: 'guest', sentBy: user.email },
  ];
  const { data, error } = await supabase.from('reservations').update({ replies }).eq('id', req.params.id).select().single();
  if (error) return res.status(500).json({ error: error.message });
  await sendGuestReplyNotification(existing, message.trim()).catch(err => console.error('Guest reply notification failed:', err.message));
  res.json({ ok: true, reservation: data });
});

app.get('/api/admin/stats', requireAdmin, async (req, res) => {
  const { data } = await supabase.from('reservations').select('status, guests');
  const all = data || [];
  res.json({
    total: all.length,
    pending: all.filter(r => r.status === 'pending').length,
    confirmed: all.filter(r => r.status === 'confirmed').length,
    declined: all.filter(r => r.status === 'declined').length,
    totalGuests: all.filter(r => r.status === 'confirmed').reduce((s, r) => s + r.guests, 0),
  });
});

// ─── Reminders (called hourly by a scheduler) ───────────────────────────────────
const DAY_MS = 24 * 60 * 60 * 1000;
app.all('/api/cron/reminders', async (req, res) => {
  if (!process.env.CRON_SECRET || req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const now = Date.now();
  const today = new Date(now).toLocaleDateString('en-CA', { timeZone: WINERY_TZ });
  const in2Days = new Date(now + 2 * DAY_MS).toLocaleDateString('en-CA', { timeZone: WINERY_TZ });

  const { data, error } = await supabase.from('reservations')
    .select('*').eq('status', 'confirmed').is('reminder_sent_at', null)
    .gte('date', today).lte('date', in2Days);
  if (error) return res.status(500).json({ error: error.message });

  const due = (data || []).filter(r => {
    const slotMs = localSlotToUtcMs(r.date, r.time);
    // Within the next 24h, and not booked less than 24h ahead (they just got their confirmation)
    return slotMs > now && slotMs - now <= DAY_MS && new Date(r.created_at).getTime() < slotMs - DAY_MS;
  });

  const sent = [];
  for (const r of due) {
    try {
      await sendReminderEmail(r);
      await supabase.from('reservations').update({ reminder_sent_at: new Date().toISOString() }).eq('id', r.id);
      sent.push(r.id);
    } catch (err) {
      console.error(`Reminder email failed for reservation ${r.id}:`, err.message);
    }
  }
  res.json({ checked: (data || []).length, sent });
});

// ─── Email import (called every 10 min by a scheduler) ─────────────────────────
app.all('/api/cron/scan-inbox', async (req, res) => {
  if (!process.env.CRON_SECRET || req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const result = await scanInbox({ supabase, SLOT_CAPACITY, syncSlotCapacity, WINERY_TZ, dryRun: req.query.dry === '1' });
    res.json(result);
  } catch (err) {
    console.error('Inbox scan failed:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── Start ─────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`Cossetto winery backend running on http://localhost:${PORT}`);
  console.log('Admin credentials: username=cossettoAdmin');
});
