**English** | [中文](README.zh-CN.md)

# 锐评 (Ruìpíng) · Restaurant Tier List for Ottawa & Toronto

A tier list of the restaurants we've eaten at, kept separately for Ottawa and Toronto. Two people can bind their accounts and share one list.

The site's interface is in Chinese. "从夯到拉" (from "夯" to "拉") is Chinese internet slang for a tier list, from "夯" (hāng, absolutely top) down to "拉完了" (lā wán le, total flop).

- **Front end**: plain HTML / CSS / JavaScript. Nothing to install or build. Designed for phone browsers first.
- **Back end**: [Supabase](https://supabase.com) (database + sign-in + photo storage; the free tier is plenty)
- **Hosting**: [Vercel](https://vercel.com) (free)

## Files

| File | Purpose |
|---|---|
| `index.html` | Page structure |
| `style.css` | Styles (colors are variables at the top of the file; the ten rating colors are `.lv-1` to `.lv-10`) |
| `app.js` | All the logic |
| `config.js` | Your Supabase URL and public key go here, plus whose list visitors see |
| `supabase/schema.sql` | Database tables, access rules and the photo bucket; run it once in Supabase |
| `supabase/upgrade-from-v1.sql` | Only for upgrading from the first version (从夯到拉) |
| `supabase/upgrade-photos-7.sql` | Raises the photo limit per restaurant from 3 to 7; run it once on a database that's already in use |
| `supabase/upgrade-friends.sql` | Adds nicknames, avatars and comments; run it once on a database that's already in use |
| `manifest.webmanifest`, `icons/` | Name and icons used when adding the site to a phone's home screen |

## How it works

- **Regions**: the title "锐评 ▾" opens a menu to switch between Ottawa and Toronto. Each region has its own list; a restaurant added in Ottawa never shows up in Toronto.
- **The list**: 10 rows (levels), plus a "待评" (to be rated) row at the bottom. New restaurants go into 待评 in the order they were added.
- **Reading**: tap a restaurant to see its tier, full name, photos (always shown whole, never cropped; swipe left / right and they loop, so the first photo follows the last; tap a photo to see it full screen, tap again to close), details, and who added and ranked it.
- **Search**: type in the search box. Only restaurants whose name or details match stay visible, highlighted and in their usual order; the rest are hidden. Tap × to clear.
- **Ranking**: tap "编辑" (Edit). The page switches to a fresh, empty list plus the 待评 row. Long-press a restaurant, drag it onto a row (the row lights up and shows where it will snap; in the 夯拉 style a label sits beside several rows, and it's the height of your finger that picks one), let go, and tap "完成" (Done) to save. Restaurants ranked in the same batch sit left to right by when they were added, in front of the ones ranked earlier.
- **Adding**: the square "+" next to the search box, or "添加" in the bottom bar. Enter a name, up to 7 photos (uploaded at original size; the first is the cover), and any number of details (120 characters each).
- **Mistakes**: in a restaurant's detail sheet, "编辑" changes its name / photos / details, "放回待评" moves it back to the 待评 row so you can rank it again, and "删除" deletes it.
- **Friends' lists**: the "好友" (Friends) dropdown above the list shows everyone's list (two bound users count as one). Pick one to look at it; you can't change it. On someone else's list, the top of the page says "xxx 的榜单" (xxx's list; your own list doesn't show this); tap the avatar next to it to see that person's stats (how many restaurants they've added and ranked). "回到我的" (Back to mine) or "主页" (Home) in the bottom bar takes you back, and the browser's Back button also returns to the previous list. Visitors who aren't signed in get the dropdown too, still view-only; for them "主页" (Home) goes back to the site's default list (`homeUser`'s).
- **Comments ("锐评锐评")**: the bottom of the page is a comment section that anyone can read. On someone else's list, tap "锐评锐评" to write one comment (plain text, up to 120 characters). Each person gets one comment per list and can "编辑" (edit) or "删除" (delete) it. You can't comment on your own list (or the one you share with your partner), and you can't delete what others leave on yours. Tap a commenter's avatar or name to go to their list.
- **On a computer** (window 960px wide or more): the same site switches to a desktop layout. The list is wider and its rows wrap onto new lines instead of scrolling sideways. There's no bottom bar: the add button is the round "+" at the bottom right, and your account is the button at the top right. Clicking a restaurant opens its details in the middle of the page, with ‹ › buttons (or the arrow keys) for photos; click a photo to see it full screen; Esc closes it. Adding, deleting and ranking (drag with the mouse) work exactly as on the phone.

### Rating styles

Switch with the buttons above the list; each browser remembers its own choice. The list always has 10 rows. The letter and number styles label every row. The 夯拉 style has six labels on the left (夯, 顶级, 人上人, NPC, 拉, 拉完了), each lined up with one row; the other four rows sit between two labels, with the dividing line between those labels running through the middle of the row (for example, the second row is "between 夯 and 顶级"):

| 夯拉 | Letter | Number |
|---|---|---|
| 夯 | A | 10 |
| between 夯 and 顶级 | A- | 9 |
| 顶级 | B | 8 |
| between 顶级 and 人上人 | B- | 7 |
| 人上人 | C | 6 |
| between 人上人 and NPC | C- | 5 |
| NPC | D | 4 |
| between NPC and 拉 | D- | 3 |
| 拉 | E | 2 |
| 拉完了 | F | 1 |

## Accounts

- There are two kinds of people: **users** (signed in) and **visitors** (not signed in).
- An account is a **username** (letters and digits only, 3–20 characters, not case-sensitive) and a **password** (at least 6 characters). You sign in with the username. No email needed.
- **Registration is closed by default**: the site only shows a sign-in form, and you add every account yourself in Supabase (see "Adding friends" below). To open it, set `allowSignup: true` in `config.js` **and** turn on "Allow new users to sign up" in Supabase (Authentication → Sign In / Providers). Hiding the form alone doesn't stop sign-ups; the Supabase switch is what actually blocks them, so keep it off while registration is closed.
- **Adding friends (registration stays closed)**: Supabase → **Authentication** → **Users** → **Add user** → **Create new user**, with email `username@fromhang2la.app` (letters and digits only, 3–20 characters), a starting password, and "Auto Confirm User" ticked. That username can sign in right away and automatically gets its own empty list. Send them the username and starting password privately; once signed in, they can switch to a password of their own under "账户" (Account) → "改密码" (Change password). If Supabase reports a Database error, the username probably has a character that isn't allowed, or it's already taken. If two friends are a couple who want to share one list, create both accounts, then bind them once in the SQL Editor (see step 2 below).
- Every user has their own list, and that's what they see once signed in. Visitors can see a list but can't change anything. When visitors open the plain site address, they see the list of `homeUser` in `config.js`.
- **Nickname and avatar**: in the account sheet, tap your avatar to pick a new picture (it's cropped to a square from the middle and shrunk to 256×256, a few dozen KB). Tap "改名" (Rename) next to your name to set a nickname (up to 20 characters; leave it empty to show your username). The nickname is what the site shows everywhere; signing in and personal links still use the username.
- **Personal link**: the account sheet shows "我的链接" (My link), which is the site address plus `?u=username`. Tap "复制" (Copy) and send it to anyone: it opens your list. Only you and anyone bound to you can change it; everyone else can only look. Signing in from someone else's link lands on your own list.
- **Changing your password**: "账户" (Account) → "改密码" (Change password). Enter your current password and the new one twice (at least 6 characters).
- **Binding**: two bound users share one list. What either of them adds appears in both people's 待评 row, and either can rank it. If both rank at the same time, whoever taps "完成" later wins.
- **Unbinding**: in the account sheet (bottom bar → "账户"), tap the underlined "已绑定 xxx，取消绑定". Both people keep a full copy of the list as it was, and from then on each has their own.
- Binding is done once in the Supabase SQL Editor (see step 2 below); there's no button for it.

---

## 1. Create a Supabase project (about 10 minutes)

1. Sign up at <https://supabase.com> and click **New project**
   - For Region, pick **Canada (Central)**
   - Set any strong database password and save it (the website doesn't use it)
2. Sidebar **SQL Editor** → **New query** → paste the whole of `supabase/schema.sql` → **Run**
   - **Upgrading from the first version (从夯到拉)?** First run `supabase/upgrade-from-v1.sql` (this deletes the old restaurants and reviews; existing logins are kept), then `schema.sql`.
   - Don't run `schema.sql` a second time on a database that's already set up.
   - **Database already in use, still limited to 3 photos?** Run `supabase/upgrade-photos-7.sql` once (existing restaurants and photos are left as they are), then push the new code.
   - **Database already in use, without nicknames / avatars / comments yet?** Run `supabase/upgrade-friends.sql` once (existing restaurants, photos and accounts are left as they are; running it twice does no harm), then push the new code.
3. Sidebar **Authentication** → **Sign In / Providers** → **Email**:
   - ⚠️ **You must turn off "Confirm email".** The site signs people in with a username, backed by an internal email address that never receives mail. With email confirmation on, nobody can sign in.
4. Sidebar **Project Settings** → **API Keys**, and copy two values into `config.js`:
   - **Project URL** (`https://xxxx.supabase.co`, also shown under Project Settings → Data API)
   - **Publishable key** (`sb_publishable_...`) or the legacy **anon public** key
   - ⚠️ Never use a secret / service_role key (the site refuses to start if you do)
5. In `config.js`, set `homeUser` to the username whose list visitors should see.

## 2. Register and bind

1. Create both accounts: either add them in Supabase (Authentication → Users → Add user, see "Accounts" above), or temporarily open registration (`allowSignup: true` plus the Supabase switch), register on the site, then close it again.
2. In the Supabase **SQL Editor**, bind the two accounts (with your own usernames):

   ```sql
   select public.bind_users('first_username', 'second_username');
   ```

   The second person moves into the first person's list, bringing along anything they'd already added. Comments the two of them left on each other's lists are deleted (you can't comment on your own list), and comments others left for the second person move over. If more of your friends are couples, run it once per couple.
3. Refresh the page. In "账户" (Account) at the bottom, you should see "已绑定 …" (Bound to …).

## 3. Try it locally

```bash
python3 -m http.server 5173
```

Open <http://localhost:5173>. It uses the same Supabase database as the live site.

## 4. Publish online (Vercel)

1. Create a repository on GitHub and push this folder to it
2. Sign in to <https://vercel.com> with GitHub → **Add New… → Project** → choose the repository
3. Set Framework Preset to **Other**, leave everything else as is → **Deploy**
4. You'll get a URL like `https://xxx.vercel.app`

From then on, every `git push` updates the site automatically.

> **After changing `style.css` or `app.js`**: bump the number after `?v=` in `index.html` (e.g. `style.css?v=11` → `?v=12`), otherwise phone browsers may keep using the old cached copy.

> **When a change also needs new SQL**: run the SQL in Supabase first, then push the code. The new page doesn't work against the old database.

## 5. Use it on your phone

- **Android**: open the URL in Chrome → menu → **Add to Home screen**
- **iPhone**: open the URL in Safari → Share → **Add to Home Screen**

## Things to keep in mind

- The site is publicly viewable: anyone with the URL can see the list, photos, details and comments without signing in (every user's list opens with `?u=username`), so don't put anything too personal in them.
- **Photo location is removed before upload.** Phone photos often record where they were taken (GPS), and photos on the site can be downloaded by anyone. JPG: the GPS data in EXIF is wiped and XMP / IPTC (which can also name a place) is blanked, without recompressing, so the pixels, orientation, colors and file size stay exactly the same. PNG: metadata and text chunks are removed. Other formats (HEIC, WebP…) are converted to JPG (at most 4096 px on the long side), which also makes HEIC viewable outside Safari.
- Photos are stored at original size. The free Supabase plan includes 1 GB of storage, which is roughly a few hundred phone photos (about 40–50 restaurants if every one has all 7). Each photo also gets a small thumbnail for the list.
- If a photo can't be opened by the browser (for example HEIC in Chrome), the page says so; pick a JPG or PNG instead.
- Free Supabase projects **pause after 7 days without any visits**. Click Restore in the dashboard to bring it back; no data is lost.
- Use "导出备份" (Export backup) in the account sheet now and then to save a JSON copy (photos are saved as links).

## FAQ

**Registration says Supabase doesn't accept the internal email format**
Behind the scenes, a username becomes an internal email like `username@fromhang2la.app`. If Supabase rejects that domain, add a line `accountEmailDomain: 'another-domain.com'` to `config.js`. Note: **after changing it, accounts registered earlier can no longer sign in**, so settle this before anyone registers.

**Someone forgot their password**
There's no email, so they can't reset it themselves. (If they still know their current password, they can just use "账户" → "改密码".) Reset it for them in the Supabase **SQL Editor** (with their username and the new password); after signing in, they can change it again to one of their own with "改密码":

```sql
update auth.users set encrypted_password = extensions.crypt('new_password', extensions.gen_salt('bf'))
where id = (select id from public.profiles where username = 'their_username');
```
