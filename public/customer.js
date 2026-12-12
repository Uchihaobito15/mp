const socket = io();
const $ = id => document.getElementById(id);
const CUSTOMER_PHONE_KEY = 'tableTadkaCustomerPhone';
let state = { menu: {}, orders: [], capacity: 40, available: 40 };
let quantities = {}, currentOrder = null, editing = false, holdTimer = null, trackTimer = null, toastTimer;
let travelEstimate = null, gpsWatchId = null, lastGpsSentAt = 0, sharingOrderId = null;
const icons = { dosa: '🥞', masala_dosa: '🥘', idli: '⚪', vada: '🧆', poori: '🫓', coffee: '☕', rava_dosa:'🥞', onion_dosa:'🧅', set_dosa:'🥞', upma:'🍲' };
const money = n => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const time = v => v ? new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
const dateTime = v => v ? new Date(v).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function toast(s) { $('toast').textContent = s; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 3200); }
async function api(url, opt = {}) { const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opt }); const d = await r.json(); if (!r.ok) throw Error(d.error || 'Request failed'); return d; }
function menu() {
  $('menuGrid').innerHTML = Object.entries(state.menu).map(([k, v]) => `<article class="menu-item"><div class="food-emoji">${icons[k] || '🍽️'}</div><div class="food-info"><h3>${esc(v.name)}</h3><p>${v.estimatedPrepMinutes || v.prepMinutes} min estimated preparation${v.predictionSource === 'foodcom-dataset-model' ? ' · ML model' : ' · baseline'}</p><strong>${money(v.price)}</strong></div><div class="qty"><button type="button" data-minus="${k}">−</button><span id="qty-${k}">${quantities[k] || 0}</span><button type="button" data-plus="${k}">+</button></div></article>`).join('');
  document.querySelectorAll('[data-plus]').forEach(b => b.onclick = () => qty(b.dataset.plus, 1));
  document.querySelectorAll('[data-minus]').forEach(b => b.onclick = () => qty(b.dataset.minus, -1)); bill();
}
function qty(k, d) { quantities[k] = Math.max(0, Math.min(50, (quantities[k] || 0) + d)); $(`qty-${k}`).textContent = quantities[k]; bill(); }
function bill() { let n = 0; for (const [k, q] of Object.entries(quantities)) n += (state.menu[k]?.price || 0) * q; $('subtotal').textContent = money(n); $('total').textContent = money(n); }
function render(s) {
  state = s; $('availableSeats').textContent = s.available; $('totalSeats').textContent = s.capacity; $('people').max = s.capacity; menu();
  renderCustomerOrders();
  if (currentOrder) {
    const updated = s.orders.find(x => x.id === currentOrder.id);
    if (updated) {
      currentOrder = updated;
      if (updated.status === 'PENDING') { $('reviewAvailable').textContent = s.available; $('reviewPeople').textContent = updated.people; $('reviewPanel').classList.remove('hidden'); $('trackingPanel').classList.add('hidden'); hold(updated.seatsHeldUntil); }
      else if (['CONFIRMED', 'PREPARING', 'READY', 'COMPLETED'].includes(updated.status)) { $('reviewPanel').classList.add('hidden'); track(updated); }
      else { $('reviewPanel').classList.add('hidden'); $('trackingPanel').classList.add('hidden'); }
    }
  }
}
socket.on('state', render);
socket.on('customer-ready', o => { if (currentOrder?.id === o.id) { currentOrder = o; track(o); toast('Your food is ready!'); } });

async function loadCustomerOrders(phone, autoResume = true) {
  phone = String(phone || '').replace(/\D/g, '');
  if (!/^\d{10}$/.test(phone)) { toast('Enter the same valid 10-digit mobile number used for the order.'); return; }
  $('lookupPhone').value = phone; $('phone').value = phone; localStorage.setItem(CUSTOMER_PHONE_KEY, phone);
  try {
    const orders = await api(`/api/customer/${encodeURIComponent(phone)}`);
    drawCustomerOrders(orders);
    if (!orders.length) { toast('No orders found for this mobile number.'); return; }
    if (autoResume) {
      const latest = orders.find(o => ['PENDING', 'CONFIRMED', 'PREPARING', 'READY'].includes(o.status)) || orders[0];
      selectOrder(latest);
    }
    toast(`${orders.length} order(s) found.`);
  } catch (e) { toast(e.message); }
}
function renderCustomerOrders() {
  const phone = $('lookupPhone')?.value.replace(/\D/g, '') || localStorage.getItem(CUSTOMER_PHONE_KEY) || '';
  if (/^\d{10}$/.test(phone)) {
    const matches = state.orders.filter(o => o.phone === phone);
    if (matches.length) drawCustomerOrders(matches);
  }
}
function drawCustomerOrders(orders) {
  const host = $('customerOrders');
  if (!orders.length) { host.innerHTML = '<p class="fineprint">No orders found for this mobile number.</p>'; return; }
  host.innerHTML = orders.map(o => `<article class="customer-order-row"><div><strong>${esc(o.id)} · ${esc(o.status)}</strong><small>${dateTime(o.submittedAt)} · ${o.people} customer(s) · ${money(o.total)}</small><small>${Object.entries(o.items || {}).map(([k,q]) => `${esc(state.menu[k]?.name || k)} × ${q}`).join(' · ')}</small></div><div class="customer-order-actions"><button class="secondary" type="button" data-resume="${esc(o.id)}">View order</button>${['PENDING','CONFIRMED'].includes(o.status) ? `<button class="danger-outline" type="button" data-cancel="${esc(o.id)}">Cancel</button>` : ''}</div></article>`).join('');
  host.querySelectorAll('[data-resume]').forEach(b => b.onclick = () => { const o = orders.find(x => x.id === b.dataset.resume); if (o) selectOrder(o); });
  host.querySelectorAll('[data-cancel]').forEach(b => b.onclick = () => cancelOrder(b.dataset.cancel));
}
function selectOrder(o) {
  currentOrder = o; localStorage.setItem(CUSTOMER_PHONE_KEY, o.phone); $('lookupPhone').value = o.phone; $('phone').value = o.phone;
  if (o.status === 'PENDING') {
    quantities = { ...o.items }; $('people').value = o.people; menu(); $('reviewAvailable').textContent = state.available; $('reviewPeople').textContent = o.people;
    $('reviewSummary').textContent = `Order ${o.id} is awaiting confirmation. Your temporary seat hold expires at ${time(o.seatsHeldUntil)}.`;
    $('reviewPanel').classList.remove('hidden'); $('trackingPanel').classList.add('hidden'); hold(o.seatsHeldUntil);
  } else if (['CONFIRMED','PREPARING','READY','COMPLETED'].includes(o.status)) { $('reviewPanel').classList.add('hidden'); track(o); socket.emit('watch-customer', o.phone); }
  else { $('reviewPanel').classList.add('hidden'); $('trackingPanel').classList.add('hidden'); toast(`This order is ${o.status.toLowerCase()}.`); }
  $('reviewPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
$('findOrders').onclick = () => loadCustomerOrders($('lookupPhone').value, true);
$('lookupPhone').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); loadCustomerOrders($('lookupPhone').value, true); } });

$('orderForm').addEventListener('submit', async e => {
  e.preventDefault();
  const phone = $('phone').value.replace(/\D/g, ''), people = Number($('people').value);
  const items = Object.fromEntries(Object.entries(quantities).filter(([, q]) => q > 0));
  if (!/^\d{10}$/.test(phone)) { toast('Enter a valid 10-digit mobile number.'); $('phone').focus(); return; }
  if (!Number.isInteger(people) || people < 1) { toast('Enter a valid number of customers.'); return; }
  if (!Object.keys(items).length) { toast('Choose at least one food item.'); return; }
  $('submitOrder').disabled = true;
  try {
    let d;
    if (editing && currentOrder) {
      d = await api(`/api/orders/${currentOrder.id}`, { method: 'PATCH', body: JSON.stringify({ people, items }) }); currentOrder = d.order;
      $('reviewAvailable').textContent = d.available; $('reviewPeople').textContent = people; $('reviewSummary').textContent = 'Your updated order is ready for confirmation.'; editing = false;
      $('submitOrder').textContent = 'Check seats & submit →'; toast('Order updated. Confirm it below.');
    } else {
      d = await api('/api/orders', { method: 'POST', body: JSON.stringify({ phone, people, items }) }); currentOrder = d.order;
      localStorage.setItem(CUSTOMER_PHONE_KEY, phone); $('lookupPhone').value = phone;
      $('reviewAvailable').textContent = d.available; $('reviewPeople').textContent = people; $('reviewSummary').textContent = `Order ${d.order.id} submitted. Your seats are held for ${d.holdMinutes} minutes.`;
      $('reviewPanel').classList.remove('hidden'); $('trackingPanel').classList.add('hidden'); hold(d.order.seatsHeldUntil); toast('Order submitted. Review and confirm.');
    }
    await loadCustomerOrders(phone, false);
  } catch (err) { toast(err.message); } finally { $('submitOrder').disabled = false; }
});
function hold(until) {
  clearInterval(holdTimer); const tick = () => { const n = Math.max(0, new Date(until) - Date.now()); $('holdCountdown').textContent = `${String(Math.floor(n / 60000)).padStart(2, '0')}:${String(Math.floor(n % 60000 / 1000)).padStart(2, '0')}`; if (!n) { clearInterval(holdTimer); $('reviewPanel').classList.add('hidden'); toast('Seat hold expired. Please submit again.'); } };
  tick(); holdTimer = setInterval(tick, 1000);
}
$('editOrder').onclick = () => { if (!currentOrder || currentOrder.status !== 'PENDING') return; editing = true; quantities = { ...currentOrder.items }; $('people').value = currentOrder.people; $('phone').value = currentOrder.phone; menu(); $('submitOrder').textContent = 'Update held order →'; $('orderForm').scrollIntoView({ behavior: 'smooth' }); };
async function cancelOrder(id) {
  if (!confirm('Cancel this order? The reserved seats will be released.')) return;
  try {
    await api(`/api/orders/${id}/cancel`, { method: 'POST', body: '{}' });
    if (currentOrder?.id === id) { await stopLocationSharing('Order cancelled; location sharing stopped.'); currentOrder = null; $('reviewPanel').classList.add('hidden'); $('trackingPanel').classList.add('hidden'); }
    const phone = $('lookupPhone').value || localStorage.getItem(CUSTOMER_PHONE_KEY); if (phone) await loadCustomerOrders(phone, false);
    toast('Order cancelled. Reserved seats released.');
  } catch (e) { toast(e.message); }
}
$('cancelOrder').onclick = () => currentOrder && cancelOrder(currentOrder.id);
$('cancelTrackedOrder').onclick = () => currentOrder && cancelOrder(currentOrder.id);
$('confirmOrder').onclick = async () => {
  if (!currentOrder) return;
  try { const d = await api(`/api/orders/${currentOrder.id}/confirm`, { method: 'POST', body: '{}' }); currentOrder = d.order; socket.emit('watch-customer', currentOrder.phone); $('reviewPanel').classList.add('hidden'); track(currentOrder); await loadCustomerOrders(currentOrder.phone, false); toast('Reservation confirmed.'); }
  catch (e) { toast(e.message); }
};
function track(o) {
  $('trackingPanel').classList.remove('hidden'); $('trackingId').textContent = o.id; $('trackingStatus').textContent = o.status; $('trackingTitle').textContent = o.status === 'READY' ? 'Your food is ready!' : o.status === 'COMPLETED' ? 'Order completed.' : 'Order confirmed.';
  $('readyTime').textContent = time(o.readyAt); $('readyNotice').classList.toggle('hidden', !['READY','COMPLETED'].includes(o.status));
  $('trackingActions').classList.toggle('hidden', !['PENDING','CONFIRMED'].includes(o.status));
  $('trackingMessage').textContent = o.status === 'READY' ? 'Please proceed to the restaurant counter.' : o.status === 'PREPARING' ? 'The kitchen is preparing your order.' : o.status === 'COMPLETED' ? 'Thank you for ordering with us.' : `Estimated preparation time: ${o.estimatedMinutes} minutes. ${o.predictionSource === 'restaurant-configured-baseline' ? 'Restaurant-configured preparation estimate.' : 'Experimental estimate.'}`;
  clearInterval(trackTimer);
  const tick = () => { const left = o.readyAt ? new Date(o.readyAt) - Date.now() : 0; $('timeRemaining').textContent = ['READY','COMPLETED'].includes(o.status) ? 'Ready' : left <= 0 ? 'Due now' : `${Math.floor(left / 60000)}m ${Math.floor(left % 60000 / 1000)}s`; };
  tick(); if (o.readyAt && !['READY','COMPLETED'].includes(o.status)) trackTimer = setInterval(tick, 1000);
  if (travelEstimate && o.readyAt) showTravelEstimate(travelEstimate);
  $('startSharing').classList.toggle('hidden', !['CONFIRMED','PREPARING'].includes(o.status) || gpsWatchId !== null);
  $('stopSharing').classList.toggle('hidden', gpsWatchId === null);
  if (['READY','COMPLETED'].includes(o.status)) stopLocationSharing('Order tracking ended because the order is '+o.status.toLowerCase()+'.');
  const dishLines = Object.entries(o.dishPredictions || {}).map(([k,v]) => `${state.menu[k]?.name || k}: ${v.estimatedMinutes} min (${v.perUnitMinutes} min each)`).join(' · ');
  if (dishLines) $('trackingMessage').textContent += ` Dish estimates: ${dishLines}.`;
}
function haversineKm(lat1, lon1, lat2, lon2) {
  const rad = x => x * Math.PI / 180, dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function showTravelEstimate(t) {
  let msg = `Straight-line distance: ${t.directKm.toFixed(2)} km. Estimated road distance: ${t.roadKm.toFixed(2)} km. Travel estimate: about ${t.minutes} min at an assumed 25 km/h average (traffic not included). Estimated arrival if you leave now: ${time(t.arrivalAt)}.`;
  if (currentOrder?.readyAt) { const leave = new Date(new Date(currentOrder.readyAt).getTime() - t.minutes * 60000); msg += ` Suggested departure to arrive near the estimated food-ready time: ${time(leave)}.`; }
  $('locationResult').textContent = msg;
}
$('locateMe').onclick = () => {
  const out = $('locationResult');
  if (!navigator.geolocation) { out.textContent = 'This browser does not support GPS location.'; return; }
  if (!state.restaurantLocation) { out.textContent = 'Restaurant GPS is not configured yet. Ask the administrator to save its coordinates.'; return; }
  out.textContent = 'Requesting your location permission…';
  navigator.geolocation.getCurrentPosition(async pos => {
    const directKm = haversineKm(pos.coords.latitude, pos.coords.longitude, state.restaurantLocation.latitude, state.restaurantLocation.longitude);
    const roadKm = directKm * 1.3; const minutes = Math.max(1, Math.ceil(roadKm / 25 * 60));
    travelEstimate = { directKm, roadKm, minutes, arrivalAt: new Date(Date.now() + minutes * 60000).toISOString() }; showTravelEstimate(travelEstimate);
  }, err => { out.textContent = err.code === 1 ? 'Location permission was denied. Allow location access and try again.' : 'Could not determine your location. Check device GPS settings.'; }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
};
async function sendGpsPosition(position, orderId) {
  const nowMs = Date.now(); if (nowMs - lastGpsSentAt < 10000) return; lastGpsSentAt = nowMs;
  try {
    const data = await api(`/api/orders/${encodeURIComponent(orderId)}/location`, { method:'POST', body:JSON.stringify({ phone:currentOrder.phone, latitude:position.coords.latitude, longitude:position.coords.longitude, accuracy:position.coords.accuracy }) });
    const l = data.location; const eta = `${l.roadKm} km road distance · ${l.travelMinutes} min · ${l.routeSource}`;
    $('shareStatus').textContent = l.geofenceEntered ? `You are within ${l.geofenceRadiusMeters} m of the restaurant. ${eta}` : `Location shared at ${time(l.updatedAt)}. ${eta}`;
    travelEstimate = { directKm:l.directKm, roadKm:l.roadKm, minutes:l.travelMinutes, arrivalAt:new Date(Date.now()+l.travelMinutes*60000).toISOString() }; showTravelEstimate(travelEstimate);
  } catch(e) { if (!String(e.message).includes('limited')) $('shareStatus').textContent = `Location update: ${e.message}`; }
}
function startLocationSharing() {
  if (!currentOrder || !['CONFIRMED','PREPARING'].includes(currentOrder.status)) { toast('Confirm an order before sharing live location.'); return; }
  if (!navigator.geolocation) { toast('This browser does not support GPS.'); return; }
  if (!state.restaurantLocation) { toast('Restaurant GPS has not been configured.'); return; }
  $('shareStatus').textContent = 'Requesting GPS permission. Keep this page open while travelling.';
  gpsWatchId = navigator.geolocation.watchPosition(pos => sendGpsPosition(pos,currentOrder.id), err => { $('shareStatus').textContent = err.code===1 ? 'Location permission denied. Enable location access in browser settings.' : 'GPS signal unavailable. Check device location and try again.'; }, { enableHighAccuracy:true, maximumAge:5000, timeout:20000 });
  sharingOrderId = currentOrder.id; $('startSharing').classList.add('hidden'); $('stopSharing').classList.remove('hidden'); toast('Live location sharing started.');
}
async function stopLocationSharing(message='Live location sharing stopped.') {
  if (gpsWatchId !== null) navigator.geolocation.clearWatch(gpsWatchId);
  gpsWatchId = null; lastGpsSentAt = 0; const id = sharingOrderId; sharingOrderId = null;
  if (id) { try { await api(`/api/orders/${encodeURIComponent(id)}/location`, { method:'DELETE' }); } catch {} }
  $('startSharing')?.classList.toggle('hidden', !currentOrder || !['CONFIRMED','PREPARING'].includes(currentOrder.status)); $('stopSharing')?.classList.add('hidden');
  if ($('shareStatus')) $('shareStatus').textContent = message;
}
$('startSharing').onclick = startLocationSharing;
$('stopSharing').onclick = () => stopLocationSharing();
window.addEventListener('beforeunload', () => { if (gpsWatchId !== null) navigator.geolocation.clearWatch(gpsWatchId); });

api('/api/state').then(async s => {
  render(s);
  const savedPhone = localStorage.getItem(CUSTOMER_PHONE_KEY);
  if (savedPhone && /^\d{10}$/.test(savedPhone)) await loadCustomerOrders(savedPhone, true);
}).catch(e => toast(e.message));
