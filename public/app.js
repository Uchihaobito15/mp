const socket = io();
const $ = id => document.getElementById(id);
let state = { menu: {}, orders: [], capacity: 40, available: 40, occupied: 0 };
let quantities = {};
let currentOrder = null;
let holdInterval = null;
let trackingInterval = null;
let editingOrder = false;
let toastTimer;
const icons = { dosa:'🥞', masala_dosa:'🥘', idli:'⚪', vada:'🧆', poori:'🫓', coffee:'☕' };
const fmtTime = value => value ? new Date(value).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) : '—';
const fmtDate = value => value ? new Date(value).toLocaleString([], {day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}) : '—';
const money = n => `₹${Number(n || 0).toLocaleString('en-IN')}`;
function notify(message) { const el=$('toast'); el.textContent=message; el.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove('show'),3200); }
async function api(url, options={}) {
  const res=await fetch(url,{headers:{'Content-Type':'application/json',...(options.headers||{})},...options});
  const data=await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}
function switchView(view) {
  $('customerView').classList.toggle('hidden',view!=='customer'); $('restaurantView').classList.toggle('hidden',view!=='restaurant');
  document.querySelectorAll('.nav-btn').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
}
document.querySelectorAll('.nav-btn').forEach(b=>b.addEventListener('click',()=>switchView(b.dataset.view)));
function renderMenu() {
  $('menuGrid').innerHTML=Object.entries(state.menu).map(([key,item])=>`<article class="menu-item"><div class="food-emoji">${icons[key]||'🍽️'}</div><div class="food-info"><h3>${item.name}</h3><p>${item.prepMinutes} min prep estimate</p><strong>${money(item.price)}</strong></div><div class="qty"><button type="button" data-minus="${key}" aria-label="Decrease ${item.name}">−</button><span id="qty-${key}">${quantities[key]||0}</span><button type="button" data-plus="${key}" aria-label="Increase ${item.name}">+</button></div></article>`).join('');
  document.querySelectorAll('[data-plus]').forEach(b=>b.addEventListener('click',()=>changeQty(b.dataset.plus,1)));
  document.querySelectorAll('[data-minus]').forEach(b=>b.addEventListener('click',()=>changeQty(b.dataset.minus,-1)));
  updateBill();
}
function changeQty(key,delta){quantities[key]=Math.max(0,Math.min(50,(quantities[key]||0)+delta));$(`qty-${key}`).textContent=quantities[key];updateBill();}
function updateBill(){let total=0;for(const [key,qty] of Object.entries(quantities))total+=(state.menu[key]?.price||0)*qty;$('subtotal').textContent=money(total);$('total').textContent=money(total);}
function updateSeats(){ $('availableSeats').textContent=state.available; $('totalSeats').textContent=state.capacity; $('dashAvailable').textContent=state.available; $('dashCapacity').textContent=state.capacity; $('occupiedCount').textContent=state.occupied; $('capacityInput').value=state.capacity; $('capacityBar').style.width=`${Math.min(100,state.occupied/state.capacity*100)}%`; }
function renderDashboard(){
  const orders=state.orders; const active=orders.filter(o=>['PENDING','CONFIRMED','PREPARING'].includes(o.status));
  $('activeCount').textContent=active.length; $('pendingCount').textContent=orders.filter(o=>o.status==='PENDING').length; $('readyCount').textContent=orders.filter(o=>o.status==='READY').length;
  const filter=$('statusFilter').value; const visible=orders.filter(o=>filter==='ALL'||o.status===filter);
  if(!visible.length){$('ordersList').innerHTML='<div class="empty">No orders in this view yet.<br><small>New customer orders will appear here automatically.</small></div>';return;}
  $('ordersList').innerHTML=visible.map(o=>{
    const items=Object.entries(o.items).map(([k,q])=>`${state.menu[k]?.name||k} × ${q}`).join('<br>');
    let actions='';
    if(o.status==='CONFIRMED')actions=`<button class="secondary" data-action="preparing" data-id="${o.id}">Start preparing</button>`;
    if(o.status==='PREPARING'||o.status==='CONFIRMED')actions+=`<button class="primary" data-action="ready" data-id="${o.id}">Mark ready</button>`;
    if(o.status==='READY')actions=`<button class="secondary" data-action="complete" data-id="${o.id}">Complete order</button>`;
    return `<article class="order-card"><div class="order-main"><strong>${escapeHtml(o.phone)}</strong><small>${o.id} · Submitted ${fmtDate(o.submittedAt)}</small><small>${o.people} customer(s) · ${money(o.total)}</small></div><div class="order-items">${items}</div><div class="order-meta"><span class="status ${o.status==='PENDING'?'pending':(['CONFIRMED','PREPARING','READY'].includes(o.status)?'confirmed':'')}">${o.status.replace('_',' ')}</span><strong>${o.readyAt?`Ready ~ ${fmtTime(o.readyAt)}`:' '}</strong><small>${o.status==='PENDING'?`Hold until ${fmtTime(o.seatsHeldUntil)}`:o.confirmedAt?`Confirmed ${fmtTime(o.confirmedAt)}`:''}</small></div><div class="order-actions">${actions}</div></article>`;
  }).join('');
  document.querySelectorAll('[data-action]').forEach(b=>b.addEventListener('click',()=>staffAction(b.dataset.action,b.dataset.id,b)));
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function staffAction(action,id,button){button.disabled=true;try{await api(`/api/orders/${id}/${action}`,{method:'POST',body:'{}'});notify(action==='ready'?'Customer has been notified: food is ready.':'Order updated.');}catch(e){notify(e.message);}finally{button.disabled=false;}}
function renderState(next){state=next;updateSeats();renderMenu();renderDashboard();if(currentOrder){const fresh=state.orders.find(o=>o.id===currentOrder.id);if(fresh){currentOrder=fresh;if(fresh.status==='PENDING'){$('reviewAvailable').textContent=state.available; $('reviewPeople').textContent=fresh.people;}else if(['CONFIRMED','PREPARING','READY','COMPLETED'].includes(fresh.status)){updateCustomerTracking(fresh);}else{hideReview();$('trackingPanel').classList.add('hidden');}}else if(currentOrder.status==='PENDING'){currentOrder=null;hideReview();}}}
socket.on('state',renderState);
socket.on('customer-ready',o=>{if(currentOrder?.id===o.id){currentOrder=o;updateCustomerTracking(o);notify('Your food is ready!');}});
$('orderForm').addEventListener('submit',async e=>{
  e.preventDefault();const items=Object.fromEntries(Object.entries(quantities).filter(([,q])=>q>0));
  $('submitOrder').disabled=true;
  try{
    if(editingOrder && currentOrder && currentOrder.status==='PENDING'){
      const data=await api(`/api/orders/${currentOrder.id}`,{method:'PATCH',body:JSON.stringify({people:$('people').value,items})});
      currentOrder=data.order;$('reviewAvailable').textContent=data.available;$('reviewPeople').textContent=data.order.people;
      $('reviewSummary').textContent=`Updated order ${data.order.id}: ${Object.entries(data.order.items).map(([k,q])=>`${state.menu[k]?.name||k} × ${q}`).join(', ')}.`;
      editingOrder=false;$('submitOrder').innerHTML='Check seats & submit <span>→</span>';
      notify('Your order has been updated. Confirm when ready.');
    } else {
      const data=await api('/api/orders',{method:'POST',body:JSON.stringify({phone:$('phone').value,people:$('people').value,items})});
      currentOrder=data.order;showReview(data);notify('Order submitted. Review your seat availability.');
    }
  } catch(err){notify(err.message);} finally{$('submitOrder').disabled=false;}
});
$('editOrder').addEventListener('click',()=>{if(!currentOrder||currentOrder.status!=='PENDING')return;editingOrder=true;quantities={...currentOrder.items};$('people').value=currentOrder.people;$('phone').value=currentOrder.phone;renderMenu();$('submitOrder').innerHTML='Update held order <span>→</span>';$('orderForm').scrollIntoView({behavior:'smooth'});notify('Change quantities or party size, then submit the update.');});
function showReview(data){$('reviewPanel').classList.remove('hidden');$('trackingPanel').classList.add('hidden');$('reviewAvailable').textContent=data.available;$('reviewPeople').textContent=data.order.people;$('reviewSummary').textContent=`Order ${data.order.id}: ${Object.entries(data.order.items).map(([k,q])=>`${state.menu[k]?.name||k} × ${q}`).join(', ')}. Your seats are temporarily held for ${data.holdMinutes} minutes.`;$('orderForm').scrollIntoView({behavior:'smooth',block:'center'});startHoldCountdown(data.order.seatsHeldUntil);}
function startHoldCountdown(until){clearInterval(holdInterval);const tick=()=>{let left=Math.max(0,new Date(until)-Date.now());$('holdCountdown').textContent=`${String(Math.floor(left/60000)).padStart(2,'0')}:${String(Math.floor(left%60000/1000)).padStart(2,'0')}`;if(left<=0){clearInterval(holdInterval);notify('Your seat hold expired. Please submit a new order.');hideReview();}};tick();holdInterval=setInterval(tick,1000);}
function hideReview(){ $('reviewPanel').classList.add('hidden');clearInterval(holdInterval); }
$('cancelOrder').addEventListener('click',async()=>{if(!currentOrder)return;if(!confirm('Cancel this order and release its seats?'))return;try{await api(`/api/orders/${currentOrder.id}/cancel`,{method:'POST',body:'{}'});currentOrder=null;hideReview();$('trackingPanel').classList.add('hidden');notify('Order cancelled. Seats released.');}catch(e){notify(e.message);}});
$('confirmOrder').addEventListener('click',async()=>{if(!currentOrder)return;$('confirmOrder').disabled=true;try{const data=await api(`/api/orders/${currentOrder.id}/confirm`,{method:'POST',body:'{}'});currentOrder=data.order;hideReview();socket.emit('watch-customer',currentOrder.phone);updateCustomerTracking(currentOrder);$('trackingPanel').classList.remove('hidden');$('trackingPanel').scrollIntoView({behavior:'smooth'});notify('Reservation confirmed. Your preparation estimate is ready.');}catch(e){notify(e.message);}finally{$('confirmOrder').disabled=false;}});
function updateCustomerTracking(o){$('trackingPanel').classList.remove('hidden');$('trackingId').textContent=o.id;$('trackingStatus').textContent=o.status.replace('_',' ');$('trackingTitle').textContent=o.status==='READY'?'Your food is ready!':o.status==='COMPLETED'?'Order completed.':'Order confirmed.';$('readyTime').textContent=fmtTime(o.readyAt);$('readyNotice').classList.toggle('hidden',o.status!=='READY'&&o.status!=='COMPLETED');$('trackingMessage').textContent=o.status==='READY'?'Your food is ready. Please proceed to the restaurant.':o.status==='COMPLETED'?'Thank you for dining with us.':o.status==='PREPARING'?'The kitchen is preparing your order.':`Estimated preparation time: ${o.estimatedMinutes} minutes.`;if(o.status==='READY'||o.status==='COMPLETED'){$('timeRemaining').textContent='Ready';$('progressBar').style.width='100%';}else updateCountdown(o);}
function updateCountdown(o){if(!o.readyAt)return;clearInterval(trackingInterval);const total=Math.max(1,o.estimatedMinutes*60000);const tick=()=>{const left=new Date(o.readyAt)-Date.now();$('timeRemaining').textContent=left<=0?'Due now':`${Math.floor(left/60000)}m ${Math.floor(left%60000/1000)}s`;$('progressBar').style.width=`${Math.max(0,Math.min(99,(1-left/total)*100))}%`;};tick();trackingInterval=setInterval(tick,1000);}
$('locateMe').addEventListener('click',()=>{
  const output=$('locationResult');
  if(!navigator.geolocation){output.textContent='Location services are not supported by this browser.';return;}
  if(!state.restaurantLocation){output.textContent='Restaurant GPS coordinates are not configured yet. Set RESTAURANT_LATITUDE and RESTAURANT_LONGITUDE on the server.';return;}
  output.textContent='Requesting your location…';
  navigator.geolocation.getCurrentPosition(pos=>{
    const rad=x=>x*Math.PI/180;const lat1=pos.coords.latitude,lon1=pos.coords.longitude,lat2=state.restaurantLocation.latitude,lon2=state.restaurantLocation.longitude;
    const dLat=rad(lat2-lat1),dLon=rad(lon2-lon1);const a=Math.sin(dLat/2)**2+Math.cos(rad(lat1))*Math.cos(rad(lat2))*Math.sin(dLon/2)**2;const km=6371*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
    const minutes=Math.round(km/25*60);const arrival=new Date(Date.now()+minutes*60000);
    output.textContent=`You are approximately ${km.toFixed(1)} km away. Estimated travel time: ${minutes} min; arrival around ${fmtTime(arrival)} (rough estimate at 25 km/h, traffic not included).`;
  },err=>{output.textContent=err.code===1?'Location permission was denied. You can still place an order.':'Could not determine your location. Try again outdoors or check device location settings.';},{enableHighAccuracy:true,timeout:10000,maximumAge:30000});
});
$('statusFilter').addEventListener('change',renderDashboard);$('refreshBtn').addEventListener('click',async()=>{try{renderState(await api('/api/state'));notify('Dashboard refreshed.');}catch(e){notify(e.message);}});
$('saveCapacity').addEventListener('click',async()=>{try{renderState(await api('/api/restaurant/capacity',{method:'PATCH',body:JSON.stringify({capacity:$('capacityInput').value})}));notify('Restaurant capacity updated.');}catch(e){notify(e.message);}});
api('/api/state').then(renderState).catch(e=>notify(e.message));
