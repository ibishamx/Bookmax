# BookMax: PostEx + Trax + Flaship booking portal (Netlify, free plan)

One portal for **PostEx**, **Trax (Sonic API v2.0)** and **Flaship** (one API key for TCS, Leopard, M&P, Trax and the other couriers on your Flaship account):

- **Single Booking:** choose PostEx, Trax or Flaship, book, and print the slip. For Trax there's also a rate check.
- **Bulk Booking:**
  - Import Excel/CSV or a Shopify orders export.
  - Edit every cell, including a **Courier** column on each row. "Set for selected" changes many rows at once.
  - Book hundreds of orders with a live progress bar.
- **WhatsApp Booking:** paste messages in any format. BookMax pulls out the name, phone, address, city, COD, items and email, and you check each order before sending it to the grid.
- **300–500+ slips in one PDF:** PostEx and Trax slips can be merged together or kept in separate files. A bad tracking number is skipped without blocking the rest.
- **Sheets:** PostEx load sheets, Trax receiving sheets and Flaship loadsheets (one per courier).
- **Orders:**
  - PostEx orders come live from your PostEx account.
  - Trax orders come from BookMax's own history, because Trax has no order-list API. A "Refresh statuses" button updates them.
  - Flaship orders come live from your Flaship account, with a status filter.
- **WhatsApp order message:** booked rows on the Orders tab have a **💬 WhatsApp** button. It opens WhatsApp with an "order on its way" message (name, items, total, tracking number or link, city) filled in from a template you edit in Settings. You press Send. Rows you already messaged show ✓ Sent.
- **Booked Here:** every booking from all couriers. Reprint a whole bulk batch in one click.
- **Print by Tracking:** paste `CX-…` (PostEx) numbers together with Trax or Flaship numbers. A switch says whether the non-PostEx numbers are Trax or Flaship.
- **Tracking:** a journey timeline, payment status, Trax charges, Trax re-attempt / return-confirm / intercept requests, and Flaship shipper advice (re-attempt, return, hold).
- **Trax Rate Calculator.**
- **Settings:**
  - All API keys, stored **encrypted**.
  - **All** pickup addresses for each courier, defaults, and default remarks.
  - An auto-switch rule: *if the default courier doesn't deliver to a city, use another connected one*. For Flaship it also moves the order to a Flaship courier that serves the city.
  - A Trax webhook URL for live status updates.

---

## 0. Windows desktop app (no Netlify needed)

BookMax also runs as a normal Windows program. Everything stays on your computer.

- **Install:** run `BookMax-Setup-2.0.0.exe`, or use `BookMax-2.0.0-portable.exe` without installing.
- **Data:** settings, bookings and history are saved in `%APPDATA%\BookMax\data`.
- **Secret key:** created automatically and protected by Windows for your user account (`%APPDATA%\BookMax\secret.bin`). There's no `APP_SECRET` to set.
- **Moving to another PC:** copy the `%APPDATA%\BookMax` folder across. You'll need to type the PostEx and Trax API keys again, because the secret key only opens on the original Windows account.
- **Trax webhook:** doesn't work on the desktop app, because Trax can't reach your PC. Use **Refresh statuses** instead.

To build it yourself on Windows:

```
npm install
npm run desktop     # run it without building an installer
npm run dist:win    # makes dist\BookMax-Setup-2.0.0.exe and dist\BookMax-2.0.0-portable.exe
```

To test with fake couriers, start `npm run mock` first and set the Custom API URLs as shown in "Test it on your computer first" below. `BOOKMAX_DATA_DIR=<folder>` keeps test data apart from your real data.

## 1. Put it on Netlify (free)

You need a free GitHub account and a free Netlify account.

1. **Upload the code to GitHub:**
   1. On github.com, click **New repository** and name it `bookmax`. Keep it **Private**.
   2. Click **uploading an existing file** and drag in *everything inside* this folder, except `node_modules` if it exists.
   3. Click **Commit**.
2. **Create the site:**
   1. On app.netlify.com, choose **Add new site → Import an existing project → GitHub** and pick `bookmax`.
   2. Netlify reads `netlify.toml` itself, so leave the build settings as they are and click **Deploy**.
3. **Add the secret key:** this is required, and the app shows a "Setup needed" page until it's set.
   1. Go to **Site configuration → Environment variables → Add a variable**.
   2. Key: `APP_SECRET`. Value: 32 or more random characters. You can generate one at <https://www.random.org/strings/> or with `openssl rand -hex 32`.
   3. Go to **Deploys → Trigger deploy → Deploy site**.
   4. Keep this value safe. If it changes, your saved API keys can't be read and you have to enter them again.
4. **Create your account:** open the site, choose **Create account** and pick a username and password.
5. **Add your couriers:**
   - **PostEx token:** from PostEx.
   - **Trax API key:** in the Sonic portal, click your company name at the top right, go to Profile, and the key is at the bottom.
   - Choose your default pickup addresses and set **Default email** for Trax (Trax requires an email on every order).
   - Press **Test connection** for each courier.

**Alternative without GitHub:**

```
npm install
npx netlify-cli login
npx netlify-cli deploy --prod
```

After deploying this way, add `APP_SECRET` in the Netlify dashboard as in step 3.

## Accounts (each person has their own)

- Anyone who opens BookMax chooses **Create account**. Every account has its **own** PostEx/Trax keys, settings, order history, Trax webhook URL and saved drafts. A new account always starts empty.
- **To control who can sign up:** in Netlify, add the environment variable `SIGNUP_CODE` (any word, e.g. `shop2026`) and redeploy. The sign-up form then asks for that invite code. Without `SIGNUP_CODE`, anyone with the link can create an account; they use their own courier keys, but their usage counts toward your Netlify plan.
- **Remove saved keys:** Settings → **Remove saved PostEx token / Trax key**.
- **Changing your password** signs your account out on every other PC.
- **Upgrading from the single-login version:** your old login becomes the first account and keeps its keys and history. Usernames are not case-sensitive.

## 2. Connect your domain

In Netlify, go to **Domain management → Add a domain** and type your domain, e.g. `book.yourshop.pk`. Then either:

- **Subdomain (easiest):** at your domain registrar, add a **CNAME** record `book` → `your-site-name.netlify.app`, or
- **Netlify DNS:** follow the steps Netlify shows to change your nameservers.

HTTPS (SSL) is issued automatically within a few minutes.

## 3. Trax live status (optional)

In Settings, the Trax card shows a **Webhook URL**. Copy it, then in the Sonic portal turn on Shipment Status Webhooks (and Payment Status if you want) and paste the URL. Statuses then update in BookMax by themselves.

---

## 4. Flaship (optional)

1. In the Flaship portal, create an Integration API key.
2. In BookMax → Settings → Flaship, paste the key, press **Test connection**, then **Reload cities & pickups**.
3. Choose the default pickup location, courier and service (overnight / overland / detain).

Each Flaship order goes through one courier. The **Type** column (bulk and WhatsApp) or **Courier & service** (single booking) picks it per order, for example `Leopard overnight` or `TCS overland`. Blank means the default from Settings. BookMax checks that the chosen courier serves the city before booking. Pickup locations are managed in the Flaship portal.

---

## Free plan: how usage is counted

BookMax runs the heavy work (loops, PDF merging) **in your browser**, so each server call stays short and well inside Netlify's free time limit. Roughly:

| Action | Netlify function calls |
|---|---|
| Book 1 order | 1 |
| Print 10 PostEx slips | 1 |
| Print 1 Trax slip | 1 (Trax only gives one slip per request) |
| Refresh 1 Trax status | 1 |

For example, 300 orders a day with all slips printed comes to about 300 + 30 (PostEx) or 300 + 300 (Trax) calls. Check **Netlify → Usage** now and then. If you outgrow the free plan, the same code runs on a paid Netlify plan unchanged.

**Keep the tab open while booking or printing.** The loop runs in the browser.

---

## Test it on your computer first (no real orders)

```
npm install
npm run mock     # fake PostEx on :4000, Trax on :4001, Flaship on :4002
npm run local    # BookMax on http://localhost:8888 (data saved in .local-data/)
```

In Settings, set **Custom API URL** to `http://localhost:4000` (PostEx), `http://localhost:4001` (Trax) and `http://localhost:4002/api/integration` (Flaship), and type any key. A customer name containing "fail" makes the fake courier reject that order, so you can see how errors look.

`npm run dev` (Netlify CLI) also works and uses real Netlify Blobs locally.

---

## Files

```
netlify.toml                 Netlify config (publish /public, function in /netlify/functions)
netlify/functions/api.mjs    the whole server API (/api/*)
lib/postex.mjs  lib/trax.mjs  lib/flaship.mjs   courier clients
lib/orders.mjs               booking, duplicates, history, city matching
lib/settings.mjs  lib/auth.mjs  lib/util.mjs  lib/store.mjs
public/                      the web app (index.html, app.js, whatsapp.js, styles.css, vendor/)
scripts/mock-couriers.mjs    fake PostEx + Trax + Flaship for testing
scripts/dev-server.mjs       local server without Netlify
```

Data lives in **Netlify Blobs** (Netlify's built-in storage): settings, bookings, duplicate refs and statuses. Export anything you need as CSV from Booked Here.

## Bulk file format

Click **⬇ Template**. Recognised headers:
`Courier, Order Ref, Customer Name, Phone, Address, City, COD Amount, Items, Description, Weight (kg), Pickup Code, Type, Notes, Email`

- **Courier:** PostEx, Trax or Flaship. If blank, the default courier is used.
- **Type:** the PostEx order type (Normal, Reversed…), the Trax product type (Apparel, Cosmetics, Watches…), or for Flaship the courier and service (`Leopard overnight`, `TCS overland`, or just `TCS`).
- **Shopify export:** upload it as-is. Multi-item orders become one row, and paid orders get COD 0.

## Known gaps in the courier APIs (handled)

- **PostEx:**
  - The address list may return only one address unless filtered, so BookMax asks for every type and merges them.
  - The list-orders parameter names are unclear in the guide, so BookMax sends the common variants.
- **Trax:**
  - The booking reply uses the key `"tracking number"` (with a space); both spellings are read.
  - The document doesn't say whether requests should be form or JSON, so BookMax uses form by default with a JSON switch in Settings.
  - Trax has no order-list API, so BookMax keeps its own history.
  - The Trax *test* server address uses `http`, not `https`. Use it only for testing.
- **Flaship:**
  - Tracking numbers are the courier's own, so they can't be told apart from Trax numbers by shape. BookMax remembers the courier for everything booked here; on Print by Tracking you pick which one plain numbers belong to.
  - The Flaship guide lists only a live server (bookings there are real), so use the mock (`npm run mock`) to try it without booking real parcels.
