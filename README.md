**English** | [中文](README.zh-CN.md)

# 锐评 (Ruìpíng) · Tier Lists from 夯 to 拉

A tier list of the restaurants we've eaten at, though it works for bubble tea, movies or anything else too. Everyone can keep as many lists as they like (Ottawa and Toronto to start with), and two people can bind their accounts to share them. Friends can look at each other's lists, vote and comment, and there's also "世间万物" (Everything Under the Sun), a list only invited members can open.

The interface comes in Chinese and English; you choose on your first visit. This page uses the Chinese labels, with English in brackets. "从夯到拉" (from "夯" to "拉") is Chinese internet slang for a tier list, from "夯" (hāng, absolutely top) down to "拉完了" (lā wán le, total flop).

- **Front end**: plain HTML / CSS / JavaScript. Nothing to install or build. Designed for phone browsers first.
- **Back end**: [Supabase](https://supabase.com) (database + sign-in + photo storage; the free tier is plenty)
- **Hosting**: [Vercel](https://vercel.com) (free)

## Files

| File | Purpose |
|---|---|
| `index.html` | Page structure |
| `style.css` | Styles (colors are variables at the top of the file; the ten rating colors are `.lv-1` to `.lv-10`) |
| `app.js` | All the logic |
| `lang-en.js` | English text for the interface |
| `config.js` | Your Supabase URL and public key go here, plus whose list visitors see |
| `supabase/schema.sql` | Database tables, access rules and the photo bucket; run it once in Supabase |
| `supabase/upgrade-from-v1.sql` | Only for upgrading from the first version (从夯到拉) |
| `supabase/upgrade-photos-7.sql` | Raises the photo limit per item from 3 to 7; run it once on a database that's already in use |
| `supabase/upgrade-friends.sql` | Adds nicknames, avatars and comments; run it once on a database that's already in use |
| `supabase/upgrade-lists.sql` | Adds multiple lists, votes, comment replies and the members-only list "世间万物"; run it once on a database that's already in use |
| `manifest.webmanifest`, `icons/` | Name and icons used when adding the site to a phone's home screen |

## How it works

- **Lists**: the title "锐评 ▾" opens a menu to switch lists; each list is ranked on its own. Your board starts with two lists, Ottawa and Toronto. "＋ 添加榜单" (Add list) at the bottom of the menu creates another (another city, bubble tea, movies…; up to 20 characters), which starts out empty. Anyone bound to you sees it too and can rank in it. Rename or delete lists under "设置" (Settings) → "编辑榜单" (Edit lists). When you open someone else's board, you land on their list with the same name as the one you're on, so going from your Toronto to a friend's board shows their Toronto.
- **The list**: 10 rows (levels), plus a "待评" (to be rated) row at the bottom. New items go into 待评 in the order they were added.
- **Reading**: tap an item to see its tier, full name, photos, details, and who added and ranked it, with voting at the bottom right. Photos are always shown whole, never cropped. Swipe left / right and they loop, so the first photo follows the last. Tap a photo to see it full screen, tap again to close. Photos show their small thumbnail first and switch to the full image once it has downloaded; swiping follows your finger, and a quick flick turns the page.
- **Voting**: on someone else's list, the bottom right of an item's detail sheet has "赞同" (agree) on the left, the total in the middle, and "反对" (disagree) on the right. Everyone gets one vote per item: agree is +1, disagree is −1, the total starts at 0 and can go negative. Tap your vote again to take it back, or switch to the other one. Only the total is shown; nobody can see who voted which way. You can't vote on your own list, only see the total.
- **Search**: type in the search box. Only items whose name or details match stay visible, highlighted and in their usual order; the rest are hidden. Tap × to clear.
- **Ranking**: tap "编辑" (Edit). The page switches to a fresh, empty list plus the 待评 row. Long-press an item, drag it onto a row (the row lights up and shows where it will snap; in the 夯拉 style a label sits beside several rows, and it's the height of your finger that picks one), let go, and tap "完成" (Done) to save. Items ranked in the same batch sit left to right by when they were added, in front of the ones ranked earlier.
- **Adding**: "添加" (Add) in the bottom bar (on a computer, the round "+" at the bottom right). Enter a name, up to 7 photos (the first is the cover), and any number of details (120 characters each). Photos start processing and uploading as soon as you pick them, without waiting for "完成" (Done). Each photo shows a progress ring, with an overall progress bar underneath. A photo that didn't make it shows ⟳; tap it to retry. If you tap "完成" before the uploads finish, it waits for them and then saves. Close without saving and the photos you just uploaded are deleted. **Long-press a photo** and it lifts up, bigger; drag it where you want it and let go. The first photo is the cover. On a computer, just drag with the mouse.
- **Mistakes**: in an item's detail sheet, "编辑" changes its name / photos / details, "放回待评" moves it back to the 待评 row so you can rank it again, and "删除" deletes it.
- **Friends' lists**: the "好友" (Friends) dropdown next to the search box shows everyone's board (two bound users count as one). Pick one to look at it; you can't change it. On someone else's board, the top of the page says "xxx 的榜单" (xxx's list; your own board doesn't show this). Tap the avatar next to it to see that person's stats: how many items they've added and ranked. "回到我的" (Back to mine) or "主页" (Home) in the bottom bar takes you back, and the browser's Back button also returns to the previous board. Visitors who aren't signed in get the dropdown too, still view-only; for them "主页" (Home) goes back to the site's default board (`homeUser`'s).
- **Comments ("锐评锐评")**: the bottom of the page is a comment section that anyone can read. On someone else's board, tap "锐评锐评" to write a comment (plain text, up to 120 characters), as many as you like. Every comment has "回复" (Reply), and replies can be replied to as well. You can't leave a comment on your own board, but you can reply to what others leave there. You can "编辑" (edit) or "删除" (delete) your own; edited ones get an italic "（已编辑）" (edited). Deleting a comment also deletes the replies to it, and you're told how many before it happens; other comments are untouched. If the comment you're replying to is deleted by its author, you're told "评论已消失" (the comment is gone). You can't delete what others leave on your board. Tap a commenter's avatar or name to go to their board.
- **世间万物**: a list that only invited members can see and edit; members find it in the "好友" (Friends) dropdown.
- **Settings**: "设置" on the right of the bottom bar on a phone, or the gear at the top right on a computer. Anyone can open it to change the language; once you're signed in it also has edit lists (rename, delete, add), manage comments, shrink old photos, change password, export backup, unbind and sign out:
  - **Edit lists**: deleting a list also deletes the items in it, their photos and other people's votes, and can't be undone; anyone bound to you loses that list too. You have to keep at least one.
  - **Manage comments**: shows every comment and reply you've written, which board it's on, and whether anyone replied. Edit or delete them one at a time, or tick several (or "全选", select all) and delete them together. "去看看" (Go see) jumps to that comment on its board.
  - **Shrink old photos** ("压缩以前的大图"): photos uploaded before this change are originals of several MB each, so they're slow to open and swipe. Tap "开始压缩" (Start) and the big ones on your own board are shrunk one at a time to 2048 px on the long side (a few hundred KB each), replacing the originals; thumbnails stay as they are. The originals are downloaded first, so Wi-Fi is a good idea. Friends shrink the photos on their own boards by signing in themselves. Shrinking deletes the originals; to keep them, first use "导出备份" (Export backup) to package them with your data.
  - **Export backup** ("导出备份"): export just the data (a small JSON file; photos are saved as links), or package everything with the photos into one ZIP (every photo's file, in folders by "图片 / list / item", plus backup.json). With many photos the ZIP gets large, so export it on a computer, ideally on Wi-Fi.
- **On a computer** (window 960px wide or more): the same site switches to a desktop layout. The list is wider and its rows wrap onto new lines instead of scrolling sideways. There's no bottom bar: the add button is the round "+" at the bottom right, and Settings and your account are at the top right. Clicking an item opens its details in the middle of the page, with ‹ › buttons (or the arrow keys) for photos; click a photo to see it full screen; Esc closes it. Adding, deleting and ranking (drag with the mouse) work exactly as on the phone.

### Languages

- On the first visit you choose 中文 or English, and each browser remembers its own choice. Change it later at the top of "设置" (Settings), signed in or not.
- To have a friend's first visit open in English without being asked, add `lang=en` to the address, e.g. `https://your-site/?u=username&lang=en` (`lang=zh` for Chinese). Anyone who has already chosen a language keeps their own choice.
- Only the interface is translated. Item names, notes, comments and list names stay as they were written.
- In English the site is called "Hot Takes", and the six tiers are GOAT, Elite, Solid, NPC, Trash and Rock Bottom. To change any wording, edit the right-hand side in `lang-en.js`.
- Interface text in `app.js` is written as ``T`中文` ``, and `lang-en.js` looks up the English by that exact Chinese text. If you change the Chinese, change it in `lang-en.js` too. Anything without a translation shows in Chinese, with a reminder in the browser console.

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
- **Adding friends (registration stays closed)**: Supabase → **Authentication** → **Users** → **Add user** → **Create new user**, with email `username@fromhang2la.app` (letters and digits only, 3–20 characters), a starting password, and "Auto Confirm User" ticked. That username can sign in right away and automatically gets its own board (two empty lists, Ottawa and Toronto). Send them the username and starting password privately; once signed in, they can switch to a password of their own under "设置" (Settings) → "改密码" (Change password). If Supabase reports a Database error, the username probably has a character that isn't allowed, or it's already taken. If two friends are a couple who want to share one board, create both accounts, then bind them once in the SQL Editor (see step 2 below).
- Every user has their own board, and that's what they see once signed in. Visitors can see a board but can't change anything. When visitors open the plain site address, they see the board of `homeUser` in `config.js`.
- **Account**: tap yourself at the top right (your avatar and name) to see your stats (how many items you've added to each list and ranked) and "我的链接" (My link).
- **Nickname and avatar**: in the account sheet, tap your avatar to pick a new picture (it's cropped to a square from the middle and shrunk to 256×256, a few dozen KB). Tap "改名" (Rename) next to your name to set a nickname (up to 20 characters; leave it empty to show your username). The nickname is what the site shows everywhere; signing in and personal links still use the username.
- **Personal link**: the account sheet shows "我的链接" (My link), which is the site address plus `?u=username`. Tap "复制" (Copy) and send it to anyone: it opens your board. Only you and anyone bound to you can change it; everyone else can only look. Signing in from someone else's link lands on your own board.
- **Changing your password**: "设置" (Settings) → "改密码" (Change password). Enter your current password and the new one twice (at least 6 characters).
- **Binding**: two bound users share one board (all its lists). What either of them adds appears in both people's 待评 row, and either can rank it. If both rank at the same time, whoever taps "完成" later wins.
- **Unbinding**: "设置" (Settings) → "取消和 xxx 的绑定" (Unbind from xxx). Both people keep a full copy of the board as it was (every list is copied, along with other people's votes), and from then on each has their own.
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
   - **Database already in use, still with just the two regions Ottawa / Toronto?** Run `supabase/upgrade-lists.sql` once. Each board's two regions become two lists, Ottawa and Toronto; existing restaurants, photos, comments and accounts are left as they are. It runs as a single transaction, so if anything goes wrong nothing changes, and running it twice does no harm. Push the new code **right after**: until you do, the old page shows empty lists and can't add anything.
3. Sidebar **Authentication** → **Sign In / Providers** → **Email**:
   - ⚠️ **You must turn off "Confirm email".** The site signs people in with a username, backed by an internal email address that never receives mail. With email confirmation on, nobody can sign in.
4. Sidebar **Project Settings** → **API Keys**, and copy two values into `config.js`:
   - **Project URL** (`https://xxxx.supabase.co`, also shown under Project Settings → Data API)
   - **Publishable key** (`sb_publishable_...`) or the legacy **anon public** key
   - ⚠️ Never use a secret / service_role key (the site refuses to start if you do)
5. In `config.js`, set `homeUser` to the username whose board visitors should see.

## 2. Register and bind

1. Create both accounts: either add them in Supabase (Authentication → Users → Add user, see "Accounts" above), or temporarily open registration (`allowSignup: true` plus the Supabase switch), register on the site, then close it again.
2. In the Supabase **SQL Editor**, bind the two accounts (with your own usernames):

   ```sql
   select public.bind_users('first_username', 'second_username');
   ```

   The second person moves into the first person's board, bringing along anything they'd already added. Lists with the same name (ignoring case, e.g. both have Ottawa) are merged into one; the others move over whole. Comments the two of them left on each other's boards are deleted (you can't comment on your own board), along with the replies to them, and comments others left for the second person move over. Votes the two of them cast on each other's items are deleted too (you can't vote on your own). If more of your friends are couples, run it once per couple.
3. Refresh the page. "设置" (Settings) should now show "取消和 … 的绑定" (Unbind from …).

Members of 世间万物 are added in the SQL Editor too; see the comments at the end of `supabase/schema.sql`.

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

> **After changing `style.css`, `app.js` or `lang-en.js`**: bump the version after `?v=` in `index.html` (all 4 places), otherwise phone browsers may keep using the old cached copy. Regular updates only bump the decimal part (`1.0` → `1.1` → … → `1.9` → `1.10`); `2.0` is reserved for a major update.

> **When a change also needs new SQL**: run the SQL in Supabase first, then push the code. The new page doesn't work against the old database (it tells you which SQL file to run).

## 5. Use it on your phone

- **Android**: open the URL in Chrome → menu → **Add to Home screen**
- **iPhone**: open the URL in Safari → Share → **Add to Home Screen**

## Things to keep in mind

- The site is publicly viewable: anyone with the URL can see the boards, photos, details and comments without signing in (every user's board opens with `?u=username`), so don't put anything too personal in them. Only 世间万物 is limited to its members.
- **Photos are shrunk before upload**: anything longer than 2048 px on the long side is scaled down to 2048 (sharp enough for full-screen viewing on phones and computers) and saved as JPG, usually a few hundred KB, so uploads are quick and full-screen swiping stays smooth. JPG / PNG files that are already small (at most 2048 px on the long side and 1.5 MB) are uploaded as they are. GIFs up to 8 MB are uploaded as they are too, and still animate. To change the size, edit `PHOTO_PX` at the top of `app.js`.
- **Photo location is removed before upload.** Phone photos often record where they were taken (GPS), and photos on the site can be downloaded by anyone. Shrunk photos are redrawn from scratch, so none of the original's metadata (location, time, etc.) comes along. JPGs uploaded as they are have the GPS data in EXIF wiped and XMP / IPTC (which can also name a place) blanked, with the pixels unchanged; PNGs lose their metadata and text chunks. HEIC is converted to JPG, which also makes it viewable outside Safari.
- The free Supabase plan includes 1 GB of storage; at a few hundred KB per photo that's roughly two to three thousand photos. Each photo also gets a small thumbnail for the list. Older photos uploaded at original size can be shrunk under "设置" (Settings) → "压缩以前的大图" (Shrink old photos), which makes them much quicker to open and frees up space.
- If a photo can't be opened by the browser (for example HEIC in Chrome), the page says so; pick a JPG or PNG instead.
- Free Supabase projects **pause after 7 days without any visits**. Click Restore in the dashboard to bring it back; no data is lost.
- Use "设置" (Settings) → "导出备份" (Export backup) now and then to save a copy: the data-only export saves photos as links; to keep the photos themselves, choose "连图片一起打包" (package with photos).
- The bottom of every page carries a small note: "纯主观榜单，请理性看待" (purely subjective rankings, please take them with a grain of salt).

## FAQ

**Registration says Supabase doesn't accept the internal email format**
Behind the scenes, a username becomes an internal email like `username@fromhang2la.app`. If Supabase rejects that domain, add a line `accountEmailDomain: 'another-domain.com'` to `config.js`. Note: **after changing it, accounts registered earlier can no longer sign in**, so settle this before anyone registers.

**Someone forgot their password**
There's no email, so they can't reset it themselves. (If they still know their current password, they can just use "设置" → "改密码".) Reset it for them in the Supabase **SQL Editor** (with their username and the new password); after signing in, they can change it again to one of their own with "改密码":

```sql
update auth.users set encrypted_password = extensions.crypt('new_password', extensions.gen_salt('bf'))
where id = (select id from public.profiles where username = 'their_username');
```

**The page says the database hasn't been upgraded ("数据库还没升级")**
The code is newer than the database: run the `upgrade-*.sql` file it names in the SQL Editor, then refresh.
