# Summer Housing Swipe – setup (about 20–30 minutes)

The site is just a few files. GitHub Pages hosts them for free, and a free Firebase
database stores everyone's swipes so they show up for the whole group live.

> Before step 2 is done, the site runs in **demo mode** (yellow dot in the top bar):
> it works, but votes are only saved in your own browser.

---

## 1. Put the site on GitHub Pages (5 min)

1. On github.com, click **New repository**. Name it e.g. `summer-housing`. Make it **Public**
   (free GitHub Pages needs a public repo). Don't add a README.
2. On the new repo page, click **uploading an existing file**, then drag in **everything inside
   this folder** (`index.html`, `app.js`, `style.css`, `config.js`, `listings.json`,
   the `vendor` folder, etc.). Click **Commit changes**.
   - Or with git: `git init && git add . && git commit -m "housing swipe" && git branch -M main && git remote add origin https://github.com/YOU/summer-housing.git && git push -u origin main`
3. Go to the repo's **Settings → Pages**. Under "Build and deployment" choose
   **Deploy from a branch**, branch **main**, folder **/ (root)**, then **Save**.
4. After a minute your site is live at `https://YOUR-USERNAME.github.io/summer-housing/`.
   Open it to check that it loads (yellow dot = demo mode, which is expected for now).

## 2. Create the free Firebase database (10 min)

1. Go to <https://console.firebase.google.com> and sign in with a Google account.
2. **Create a project** → name it `summer-housing` → you can turn **off** Google Analytics → Create.
3. In the left menu: **Build → Firestore Database → Create database**.
   - Location: `nam5 (United States)` is fine.
   - Choose **Start in production mode** → Create.
4. Go to the **Rules** tab of Firestore, delete what's there, paste the contents of
   `firestore.rules` from this folder, and click **Publish**.
5. Click the gear ⚙️ next to "Project Overview" → **Project settings**. Scroll to
   **Your apps** → click the **</>** (Web) icon → nickname `housing-site` → **Register app**
   (no need for Firebase Hosting).
6. Firebase shows a `firebaseConfig = { apiKey: "...", authDomain: "...", ... }` block.
   Copy those values into the `firebase: { ... }` section of **`config.js`**
   (replace `PASTE_YOUR_API_KEY_HERE` and fill in the empty strings).

   The Firebase web config isn't a secret – it's meant to be in website code.

## 3. Upload the updated config.js

On GitHub, open `config.js` in your repo → ✏️ edit → paste your version → **Commit**.
Wait ~1 minute, reload the site: the dot in the top bar should turn **green** ("Live").

If it turns **red**, the database rules are blocking it – re-check step 2.4.

## 4. Share it

Send your friends the GitHub Pages link. Each person taps their name and starts swiping.
On iPhone/Android they can use **Share → Add to Home Screen** to make it feel like an app.

- **Nate** gets an extra **Admin** tab (PIN `9876` – change it in Admin → Settings).
- Anyone can suggest new places from **My Picks → Suggest a place**; they show up in Admin.
- Admin can **Add a listing** to everyone's deck (e.g. sublets posted in the spring).

## Good to know

- No logins: anyone with the link could vote as someone else. That's the trade-off for zero
  setup for your friends; the admin PIN keeps casual visitors out of the dashboard but isn't
  real security. Don't put anything private in comments.
- Prices, commutes and availability were collected Dec 12, 2026 and **will change** –
  always confirm on the listing before booking.
- Firebase's free tier is far more than four people will ever use.
- To change names, edit the `people` list in `config.js`.
