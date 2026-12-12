# Table & Tadka — V5.1 (integrated demo)

Two web interfaces share one Express + Socket.IO backend:
- Customer ordering: `/customer`
- Restaurant management: `/management`

## Included workflows
- Ten menu items with prices and restaurant-configured per-dish preparation baselines.
- Order review before confirmation, five-minute seat hold, order editing and cancellation while eligible.
- Exact estimated ready clock time calculated when the customer confirms.
- Customer order history by mobile number.
- Live seat availability and management order feed.
- Kitchen status transitions: confirmed → preparing → ready → completed.
- Customer in-app ready notification through Socket.IO; optional Twilio SMS when configured.
- Per-order continuous GPS sharing while the customer page is active, separate location cards for separate orders, OSRM road route when available, fallback distance estimate, and 500 m geofence.
- Food.com model metadata and evaluation metrics shown as a research baseline only.

## Important ML correction
`ml/model.json` is a Linear Regression model trained on Food.com home-recipe data. It is **not** used for customer-facing restaurant preparation estimates. Its MAE/RMSE/R² describe the home-recipe test split, not this restaurant's kitchen. Customer estimates use the editable `prepMinutes` values in `server.js` until restaurant-specific start/end records are collected and used to train and validate a new model.

## Run on macOS
```bash
cd ~/Downloads/restaurant-preorder-app-v5
npm install
cp .env.example .env
npm start
```
Open `http://localhost:3002/customer` and `http://localhost:3002/management`.
If port 3002 is busy: `PORT=3004 npm start`.

## Restaurant setup
1. Open Management.
2. Set the restaurant's latitude and longitude.
3. Set the seating capacity.
4. Edit the `prepMinutes` values in `server.js` to match actual kitchen observations, then restart the server.

## Two-phone GPS demo
- Run the server on a host reachable by both phones.
- For mobile browser geolocation, serve the site over HTTPS (or use localhost on the same phone).
- Each phone creates/retrieves its own order, confirms it, and explicitly starts live location sharing.
- Keep the page active. Mobile browsers may pause GPS when backgrounded or when the device sleeps.
- Each location is keyed by order ID and held in server memory only. It is not persisted to `data.json`.
- OSRM public demo routing is best-effort, not guaranteed live traffic. Fallback is approximate and not turn-by-turn navigation.

## Optional Twilio SMS
Set these in `.env` (never commit or share credentials):
```env
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_FROM_NUMBER=
CUSTOMER_PHONE_COUNTRY_CODE=91
```
A ready transition attempts SMS. A `sent` status means Twilio accepted the message request, not guaranteed handset delivery. India sender registration and compliance may apply.

## Prototype security limitations — do not expose publicly
This is an academic prototype, not production-ready. Customer order lookup uses a phone number and is not strong authentication. Management routes/dashboard and order APIs need proper staff/customer authentication and authorization before public deployment. Also add HTTPS, rate limiting, audit logs, database transactions, input/ownership checks, privacy notices, consent and retention/deletion controls. Do not expose the management dashboard or API to the public internet in this state.
