// Load local .env without an additional dependency.
const envFile = require('path').join(__dirname, '.env');
try { for (const line of require('fs').readFileSync(envFile, 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, ''); } } catch {}
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = Number(process.env.PORT || 3002);
const DATA_FILE = path.join(__dirname, 'data.json');
const HOLD_MINUTES = 5;
const RESTAURANT_CAPACITY = Number(process.env.RESTAURANT_CAPACITY || 40);
const RESTAURANT_LAT = process.env.RESTAURANT_LATITUDE === undefined ? null : Number(process.env.RESTAURANT_LATITUDE);
const RESTAURANT_LNG = process.env.RESTAURANT_LONGITUDE === undefined ? null : Number(process.env.RESTAURANT_LONGITUDE);
const MODEL_FILE = path.join(__dirname, 'ml', 'model.json');
const GEOFENCE_RADIUS_METERS = Number(process.env.GEOFENCE_RADIUS_METERS || 500);
const GPS_MIN_INTERVAL_MS = 5000;
const customerLocations = new Map();
const MENU = {
  dosa: { name: 'Plain Dosa', price: 40, prepMinutes: 6, nSteps: 5, nIngredients: 5 },
  masala_dosa: { name: 'Masala Dosa', price: 60, prepMinutes: 9, nSteps: 7, nIngredients: 9 },
  idli: { name: 'Idli (2 pcs)', price: 30, prepMinutes: 5, nSteps: 4, nIngredients: 5 },
  vada: { name: 'Medu Vada', price: 35, prepMinutes: 6, nSteps: 5, nIngredients: 7 },
  poori: { name: 'Poori (2 pcs)', price: 50, prepMinutes: 8, nSteps: 5, nIngredients: 4 },
  coffee: { name: 'Filter Coffee', price: 20, prepMinutes: 2, nSteps: 2, nIngredients: 3 },
  rava_dosa: { name: 'Rava Dosa', price: 70, prepMinutes: 10, nSteps: 6, nIngredients: 8 },
  onion_dosa: { name: 'Onion Dosa', price: 70, prepMinutes: 10, nSteps: 6, nIngredients: 7 },
  set_dosa: { name: 'Set Dosa (2 pcs)', price: 65, prepMinutes: 9, nSteps: 6, nIngredients: 6 },
  upma: { name: 'Upma', price: 40, prepMinutes: 5, nSteps: 5, nIngredients: 8 }
};

function loadData() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { return { orders: [], capacity: RESTAURANT_CAPACITY }; }
}
let db = loadData();
let mlModel = null;
try { mlModel = JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8')); } catch { mlModel = null; }
if (!db.restaurantLocation && Number.isFinite(RESTAURANT_LAT) && Number.isFinite(RESTAURANT_LNG)) db.restaurantLocation = { latitude: RESTAURANT_LAT, longitude: RESTAURANT_LNG };
if (!Number.isFinite(db.capacity) || db.capacity < 1) db.capacity = RESTAURANT_CAPACITY;
if (!Array.isArray(db.orders)) db.orders = [];
function save() { fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2)); }
function now() { return new Date().toISOString(); }
function activeOrders() { return db.orders.filter(o => ['PENDING', 'CONFIRMED', 'PREPARING', 'READY'].includes(o.status)); }
function seatsOccupied(excludeId) {
  return activeOrders().filter(o => o.id !== excludeId).reduce((n, o) => n + o.people, 0);
}
function seatsAvailable(excludeId) { return Math.max(0, db.capacity - seatsOccupied(excludeId)); }
function publicOrder(o) {
  const { id, phone, people, items, submittedAt, status, seatsHeldUntil, confirmedAt, estimatedMinutes, dishPredictions, predictionSource, readyAt, ready, total, updatedAt, smsStatus } = o;
  return { id, phone, people, items, submittedAt, status, seatsHeldUntil, confirmedAt, estimatedMinutes, dishPredictions: dishPredictions || {}, predictionSource: predictionSource || 'restaurant-configured-baseline', readyAt, ready, total, updatedAt, smsStatus: smsStatus || 'not-sent', smsError: o.smsError || null };
}
// Food.com is a home-recipe dataset, not restaurant ticket-time data.
// Keep it available for research/benchmark display, but do NOT use it to
// calculate customer-facing kitchen estimates. Those use the restaurant's
// explicitly configured per-dish baseline until real kitchen records exist.
function predictDishMinutes(key, qty) {
  const dish = MENU[key];
  return Math.max(1, Math.ceil(dish.prepMinutes * qty));
}
function predictions(items) {
  const dishPredictions = {};
  let estimatedMinutes = 0;
  for (const [key, qty] of Object.entries(items)) {
    const minutes = predictDishMinutes(key, qty);
    dishPredictions[key] = {
      quantity: qty,
      estimatedMinutes: minutes,
      perUnitMinutes: Math.max(1, Math.ceil(minutes / qty)),
      source: 'restaurant-configured-baseline'
    };
    estimatedMinutes += minutes;
  }
  return {
    dishPredictions,
    estimatedMinutes,
    predictionSource: 'restaurant-configured-baseline'
  };
}
function haversineMeters(a, b) {
  const rad = x => x * Math.PI / 180; const dLat = rad(b.latitude-a.latitude), dLng = rad(b.longitude-a.longitude);
  const h = Math.sin(dLat/2)**2 + Math.cos(rad(a.latitude))*Math.cos(rad(b.latitude))*Math.sin(dLng/2)**2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1-h));
}
async function routeEstimate(lat, lng) {
  if (!db.restaurantLocation) return null;
  const directMeters = haversineMeters({latitude:lat,longitude:lng}, db.restaurantLocation);
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${lng},${lat};${db.restaurantLocation.longitude},${db.restaurantLocation.latitude}?overview=false`;
    const response = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!response.ok) throw new Error('Routing service unavailable');
    const data = await response.json(); const route = data.routes?.[0]; if (!route) throw new Error('No route');
    return { directKm: +(directMeters/1000).toFixed(2), roadKm: +(route.distance/1000).toFixed(2), travelMinutes: Math.max(1,Math.ceil(route.duration/60)), routeSource:'OSRM road route', estimatedAt:now() };
  } catch {
    const roadKm = directMeters/1000*1.3; return { directKm:+(directMeters/1000).toFixed(2), roadKm:+roadKm.toFixed(2), travelMinutes:Math.max(1,Math.ceil(roadKm/25*60)), routeSource:'fallback estimate (25 km/h; no live traffic)', estimatedAt:now() };
  }
}
function managementLocations() {
  const cutoff = Date.now() - 60000;
  for (const [id, loc] of customerLocations) if (new Date(loc.updatedAt).getTime() < cutoff) customerLocations.delete(id);
  return [...customerLocations.values()].map(x => ({...x}));
}
setInterval(() => io.to('management').emit('live-locations', managementLocations()), 10000).unref();
function snapshot() {
  const menuWithEstimates = Object.fromEntries(Object.entries(MENU).map(([key, dish]) => [key, { ...dish, estimatedPrepMinutes: predictDishMinutes(key, 1), predictionSource: 'restaurant-configured-baseline' }]));
  return { capacity: db.capacity, occupied: seatsOccupied(), available: seatsAvailable(), menu: menuWithEstimates, restaurantLocation: db.restaurantLocation || null, mlStatus: mlModel ? { trained:true, researchBaseline:true, usedForCustomerEstimates:false, source:mlModel.source, trainedAt:mlModel.trainedAt, metrics:mlModel.metrics, message:'Food.com home-recipe model loaded for research only. Customer estimates use restaurant-configured dish baselines because this dataset is not restaurant kitchen data.' } : { trained:false, researchBaseline:false, usedForCustomerEstimates:false, source:'restaurant-configured baseline', message:'No research model loaded. Customer estimates use restaurant-configured dish baselines.' }, orders: db.orders.map(publicOrder).sort((a,b) => b.submittedAt.localeCompare(a.submittedAt)) };
}
function broadcast() { io.emit('state', snapshot()); io.to('management').emit('live-locations', managementLocations()); }
function expireHolds() {
  let changed = false;
  for (const o of db.orders) {
    if (o.status === 'PENDING' && new Date(o.seatsHeldUntil).getTime() <= Date.now()) {
      o.status = 'EXPIRED'; o.updatedAt = now(); changed = true;
    }
  }
  if (changed) { save(); broadcast(); }
}
setInterval(expireHolds, 5000).unref();

app.use(express.json({ limit: '100kb' }));
app.get('/', (req, res) => res.redirect('/customer'));
app.get('/customer', (req, res) => res.sendFile(path.join(__dirname, 'public', 'customer.html')));
app.get('/management', (req, res) => res.sendFile(path.join(__dirname, 'public', 'management.html')));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/api/state', (req, res) => { expireHolds(); res.json(snapshot()); });
app.get('/api/management/locations', (req,res) => res.json(managementLocations()));
app.get('/api/customer/:phone', (req, res) => {
  const phone = String(req.params.phone || '');
  res.json(db.orders.filter(o => o.phone === phone).map(publicOrder).sort((a,b) => b.submittedAt.localeCompare(a.submittedAt)));
});

function validateOrder(body) {
  const phone = String(body.phone || '').replace(/\D/g, '');
  const people = Number(body.people);
  const items = body.items && typeof body.items === 'object' ? body.items : {};
  if (!/^\d{10}$/.test(phone)) return 'Enter a valid 10-digit mobile number.';
  if (!Number.isInteger(people) || people < 1 || people > db.capacity) return `Number of customers must be between 1 and ${db.capacity}.`;
  const cleanItems = {};
  for (const [key, value] of Object.entries(items)) {
    const qty = Number(value);
    if (!MENU[key]) return 'An unknown menu item was selected.';
    if (!Number.isInteger(qty) || qty < 0 || qty > 50) return 'Food quantities must be whole numbers between 0 and 50.';
    if (qty > 0) cleanItems[key] = qty;
  }
  if (!Object.keys(cleanItems).length) return 'Select at least one food item.';
  return { phone, people, items: cleanItems };
}
function totals(items) {
  let total = 0, minutes = 0;
  for (const [key, qty] of Object.entries(items)) {
    total += MENU[key].price * qty;
    minutes += MENU[key].prepMinutes * qty;
  }
  return { total, estimatedMinutes: minutes };
}

app.post('/api/orders', (req, res) => {
  expireHolds();
  const valid = validateOrder(req.body);
  if (typeof valid === 'string') return res.status(400).json({ error: valid });
  if (valid.people > seatsAvailable()) return res.status(409).json({ error: `Only ${seatsAvailable()} seat(s) are currently available. Please reduce the number of customers or try again later.`, available: seatsAvailable() });
  const total = Object.entries(valid.items).reduce((n,[k,q]) => n + MENU[k].price*q, 0);
  const { estimatedMinutes, dishPredictions, predictionSource } = predictions(valid.items);
  const submittedAt = now();
  const order = {
    id: `R${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2,6).toUpperCase()}`,
    ...valid, total, estimatedMinutes, dishPredictions, predictionSource, submittedAt,
    seatsHeldUntil: new Date(Date.now() + HOLD_MINUTES * 60000).toISOString(),
    status: 'PENDING', confirmedAt: null, readyAt: null, ready: false, updatedAt: submittedAt
  };
  db.orders.push(order); save(); broadcast();
  res.status(201).json({ order: publicOrder(order), available: seatsAvailable(), holdMinutes: HOLD_MINUTES });
});

app.patch('/api/orders/:id', (req, res) => {
  expireHolds();
  const order = db.orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (order.status !== 'PENDING') return res.status(409).json({ error: 'Only an unconfirmed order can be updated.' });
  const valid = validateOrder({ phone: order.phone, ...req.body });
  if (typeof valid === 'string') return res.status(400).json({ error: valid });
  if (valid.people > seatsAvailable(order.id)) return res.status(409).json({ error: `Only ${seatsAvailable(order.id)} seat(s) are available for this update.` });
  const total = Object.entries(valid.items).reduce((n,[k,q]) => n + MENU[k].price*q, 0);
  const { estimatedMinutes, dishPredictions, predictionSource } = predictions(valid.items);
  order.people = valid.people; order.items = valid.items; order.total = total; order.estimatedMinutes = estimatedMinutes; order.dishPredictions = dishPredictions; order.predictionSource = predictionSource; order.updatedAt = now();
  save(); broadcast(); res.json({ order: publicOrder(order), available: seatsAvailable() });
});

app.post('/api/orders/:id/confirm', (req, res) => {
  expireHolds();
  const order = db.orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (order.status !== 'PENDING') return res.status(409).json({ error: 'This order is no longer awaiting confirmation.' });
  order.status = 'CONFIRMED'; order.confirmedAt = now(); order.updatedAt = now();
  // ETA is calculated from server time at confirmation; item preparation estimates are summed.
  order.readyAt = new Date(Date.now() + order.estimatedMinutes * 60000).toISOString();
  save(); broadcast(); res.json({ order: publicOrder(order) });
});

app.post('/api/orders/:id/cancel', (req, res) => {
  const order = db.orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (!['PENDING', 'CONFIRMED'].includes(order.status)) return res.status(409).json({ error: 'This order can no longer be cancelled online.' });
  order.status = 'CANCELLED'; order.updatedAt = now(); save(); broadcast(); res.json({ order: publicOrder(order), available: seatsAvailable() });
});

app.post('/api/orders/:id/preparing', (req, res) => {
  const order = db.orders.find(o => o.id === req.params.id);
  if (!order || order.status !== 'CONFIRMED') return res.status(409).json({ error: 'Only confirmed orders can be marked as preparing.' });
  order.status = 'PREPARING'; order.updatedAt = now(); save(); broadcast(); res.json({ order: publicOrder(order) });
});
async function sendReadySms(order) {
  const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER } = process.env;
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_FROM_NUMBER) { order.smsStatus = 'not-configured'; console.warn(`SMS not sent for ${order.id}: configure Twilio environment variables.`); return; }
  const to = process.env.CUSTOMER_PHONE_COUNTRY_CODE === '91' ? `+91${order.phone}` : (order.phone.startsWith('+') ? order.phone : `+${order.phone}`);
  const body = new URLSearchParams({ To:to, From:TWILIO_FROM_NUMBER, Body:`Table & Tadka: Your order ${order.id} is ready. Please collect it at the restaurant.` });
  try {
    const auth = Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString('base64');
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`, { method:'POST', headers:{ Authorization:`Basic ${auth}`, 'Content-Type':'application/x-www-form-urlencoded' }, body, signal:AbortSignal.timeout(10000) });
    const data = await response.json(); order.smsStatus = response.ok ? 'sent' : 'failed'; order.smsSid = data.sid || null; order.smsError = response.ok ? null : (data.message || 'Twilio request failed');
  } catch (e) { order.smsStatus = 'failed'; order.smsError = e.message; }
  save(); broadcast();
}
app.post('/api/orders/:id/ready', async (req, res) => {
  const order = db.orders.find(o => o.id === req.params.id);
  if (!order || !['CONFIRMED', 'PREPARING'].includes(order.status)) return res.status(409).json({ error: 'This order cannot be marked ready.' });
  order.status = 'READY'; order.ready = true; order.readyAt = now(); order.updatedAt = now(); order.smsStatus = 'queued'; save(); broadcast();
  io.to(`customer:${order.phone}`).emit('customer-ready', publicOrder(order));
  await sendReadySms(order);
  res.json({ order: publicOrder(order) });
});
app.post('/api/orders/:id/complete', (req, res) => {
  const order = db.orders.find(o => o.id === req.params.id);
  if (!order || order.status !== 'READY') return res.status(409).json({ error: 'Only ready orders can be completed.' });
  order.status = 'COMPLETED'; order.updatedAt = now(); save(); broadcast(); res.json({ order: publicOrder(order) });
});
app.patch('/api/restaurant/location', (req, res) => {
  if (String(req.body.latitude ?? '').trim() === '' || String(req.body.longitude ?? '').trim() === '') return res.status(400).json({ error: 'Both latitude and longitude are required.' });
  const latitude = Number(req.body.latitude);
  const longitude = Number(req.body.longitude);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return res.status(400).json({ error: 'Enter valid GPS coordinates (latitude -90 to 90, longitude -180 to 180).' });
  }
  db.restaurantLocation = { latitude, longitude, updatedAt: now() };
  save(); broadcast(); res.json({ restaurantLocation: db.restaurantLocation });
});


app.post('/api/orders/:id/location', async (req,res) => {
  const order = db.orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({error:'Order not found.'});
  if (!['CONFIRMED','PREPARING'].includes(order.status)) return res.status(409).json({error:'Location sharing is available for confirmed or preparing orders only.'});
  const phone = String(req.body.phone || '').replace(/\D/g,'');
  if (phone !== order.phone) return res.status(403).json({error:'Mobile number does not match this order.'});
  const latitude = Number(req.body.latitude), longitude = Number(req.body.longitude), accuracy = Number(req.body.accuracy || 0);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return res.status(400).json({error:'Invalid GPS coordinates.'});
  const previous = customerLocations.get(order.id);
  if (previous && Date.now() - new Date(previous.updatedAt).getTime() < GPS_MIN_INTERVAL_MS) return res.status(429).json({error:'GPS updates are limited to one every 5 seconds.'});
  const route = await routeEstimate(latitude,longitude);
  const geofenceMeters = db.restaurantLocation ? haversineMeters({latitude,longitude},db.restaurantLocation) : null;
  const location = { orderId:order.id, phone:order.phone, latitude, longitude, accuracy:Math.round(accuracy), updatedAt:now(), ...(route || {}), geofenceMeters:geofenceMeters===null?null:Math.round(geofenceMeters), geofenceEntered:geofenceMeters!==null && geofenceMeters <= GEOFENCE_RADIUS_METERS, geofenceRadiusMeters:GEOFENCE_RADIUS_METERS };
  customerLocations.set(order.id,location); io.to('management').emit('live-locations',managementLocations());
  res.json({location:{...location}});
});
app.delete('/api/orders/:id/location', (req,res) => { customerLocations.delete(req.params.id); io.to('management').emit('live-locations',managementLocations()); res.json({ok:true}); });
app.get('/api/ml/status', (req,res) => res.json(snapshot().mlStatus));

app.patch('/api/restaurant/capacity', (req, res) => {
  const capacity = Number(req.body.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) return res.status(400).json({ error: 'Capacity must be a whole number from 1 to 500.' });
  if (capacity < seatsOccupied()) return res.status(409).json({ error: 'Capacity cannot be lower than currently reserved seats.' });
  db.capacity = capacity; save(); broadcast(); res.json(snapshot());
});

io.on('connection', socket => {
  socket.emit('state', snapshot());
  socket.on('join-management', () => { socket.join('management'); socket.emit('live-locations', managementLocations()); });
  socket.on('watch-customer', phone => {
    const clean = String(phone || '').replace(/\D/g, '');
    if (/^\d{10}$/.test(clean)) socket.join(`customer:${clean}`);
  });
});

server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop the other server or start with PORT=3004 npm start.`);
    process.exit(1);
  }
  throw error;
});
server.listen(PORT, () => {
  console.log(`Customer app:  http://localhost:${PORT}/customer`);
  console.log(`Management:    http://localhost:${PORT}/management`);
  console.log(`ML model:       ${mlModel ? 'trained dataset model loaded' : 'not trained; using transparent rule-based fallback'}`);
});
