**English** | [中文](README.zh-CN.md)

# 锐评 (Ruìpíng) · Tier Lists from 夯 to 拉

A tier list of the restaurants we've eaten at, though it works for bubble tea, movies or anything else too. Lists live in groups ("组"): a group can be just you, or up to 7 people ranking together. You can see someone's lists, vote and comment only once you're friends.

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
| `config.js` | Your Supabase URL and public key go here, plus whether registration is open |
| `admin.html` | The admin page: invite codes, feedback, reports, usage and users. A separate page that only the site owner can use (Chinese only) |
| `invite.html` | The old invite code page; it now goes straight to `admin.html` |
| `supabase/schema.sql` | Database tables, access rules and the photo bucket; run it once in Supabase |
| `supabase/upgrade-from-v1.sql` | Only for upgrading from the first version (从夯到拉) |
| `supabase/upgrade-photos-7.sql` | Raises the photo limit per item from 3 to 7; run it once on a database that's already in use |
| `supabase/upgrade-friends.sql` | Adds nicknames, avatars and comments; run it once on a database that's already in use |
| `supabase/upgrade-lists.sql` | Adds multiple lists, votes and comment replies; run it once on a database that's already in use |
| `supabase/upgrade-groups.sql` | 2.0: switches to friends and groups; run it once on a database that's already in use |
| `supabase/upgrade-limits.sql` | 2.2: registration opened with invite codes, and upload limits; run it once on a database that's already in use |
| `supabase/upgrade-messages.sql` | 3.0: messages, "NEW" tags, feedback and the admin page; run it once on a database that's already in use |
| `manifest.webmanifest`, `icons/` | Name and icons used when adding the site to a phone's home screen |

## How it works

- **Friends**: tap "好友" (Friends) next to the search box (or "设置" (Settings) → "好友"), and enter someone's username to send a request. You're friends once they accept, and until then neither of you sees anything of the other's. Either person can remove the other; both then disappear from each other's lists and can't see each other's groups. Before you remove someone, you're shown the groups you're both in: you automatically leave the ones they lead (what you added stays there), and the others are not affected. A new friend request shows a red dot on the "好友" button, and a group invitation shows one on the "组" (Groups) button; Settings shows a dot for both.
- **Friend requests on or off**: "设置" (Settings) → "好友申请" (Friend requests), on by default. When it's off, nobody can find your username and people in your groups can't add you; friends you already have stay, and you can still add others. When it's on, people in the same group who aren't your friends yet can add you by tapping your avatar.
- **Names for friends**: on the "好友" (Friends) page, the three dots next to a friend let you add your own name for them ("添加备注", up to 20 characters) or remove them. The site then shows that name instead of theirs, and only you can see it; save it empty to go back to their real name.
- **Groups**: all lists live in groups, and a new user starts with none.
  - Tap "+" on a personal page ("创建组", New group, in the middle of the bottom bar on a phone; at the bottom right on a computer), or create one under "设置" (Settings) → "我的组" (My groups); whoever creates it is its leader. Each person can lead up to 3 groups, with no two of the same name. Joining someone else's group doesn't count towards the 3.
  - A new group has one empty list, "默认" (Default). The leader can rename the group, and add, rename and delete lists. Lists in the same group can't share a name.
  - **Open** ("开放") groups: members and every member's friends can see them (so if a friend joins someone else's open group, you can see that group too). Friends can look, vote and comment but not change anything. **Closed** ("封闭") groups: members only.
  - Every member can add, edit and rank items in the group.
- **Inviting**: on the group's page, the leader taps "邀请好友" (Invite friends) and picks from their own friends (with a search box once they have more than 8), who join once they accept. Their own groups stay as they are.
- **Removing and leaving**: when the leader removes someone, they choose whether to keep what that person added. Keep: items are labelled "username（离组）" (left). Don't keep: what they added is deleted, and what they ranked goes back to 待评. Members can leave on their own, and what they added stays. The leader can't leave, but can delete the group: every member is removed, and its lists, items, photos, votes and comments are all deleted for good. If some photos can't be deleted the group stays, and deleting it again picks up where it stopped.
- **Lists**: the title "锐评 ▾" opens a menu to switch between the group's lists; each list is ranked on its own. When you open a friend's group, you land on their list with the same name as the one you're on, so going from your Toronto shows their Toronto.
- **The list**: 10 rows (levels), plus a "待评" (to be rated) row at the bottom. New items go into 待评 in the order they were added.
- **Reading**: tap an item to see its tier, full name, photos, details, and who added and ranked it and when, with voting at the bottom right. Photos are always shown whole, never cropped. Swipe left / right and they loop, so the first photo follows the last. Tap a photo to see it full screen, tap again to close. Photos show their small thumbnail first and switch to the full image once it has downloaded; swiping follows your finger, and a quick flick turns the page.
- **Voting**: on someone else's list, the bottom right of an item's detail sheet has "赞同" (agree) on the left, the total in the middle, and "反对" (disagree) on the right. Everyone gets one vote per item: agree is +1, disagree is −1, the total starts at 0 and can go negative. Tap your vote again to take it back, or switch to the other one. Only the total is shown; nobody can see who voted which way. You can't vote on your own list, only see the total.
- **Search**: type in the search box. Only items whose name or details match stay visible, highlighted and in their usual order; the rest are hidden. Tap × to clear.
- **Ranking**: tap "编辑" (Edit). The page switches to a fresh, empty list plus the 待评 row. Long-press an item, drag it onto a row (the row lights up and shows where it will snap; in the 夯拉 style a label sits beside several rows, and it's the height of your finger that picks one), let go, and tap "完成" (Done) to save. Items ranked in the same batch sit left to right by when they were added, in front of the ones ranked earlier. If several people rank the same item at once, **the first to tap "完成" wins**, and the others are told how many of theirs weren't saved.
- **Adding**: in one of your groups, tap "添加" (Add) in the bottom bar (on a computer, the round "+" at the bottom right; on a personal page this button creates a group instead). Enter a name, up to 7 photos (the first is the cover), and any number of details (120 characters each). Photos start processing and uploading as soon as you pick them, without waiting for "完成" (Done). Each photo shows a progress ring, with an overall progress bar underneath. A photo that didn't make it shows ⟳; tap it to retry. If you tap "完成" before the uploads finish, it waits for them and then saves. Close without saving and the photos you just uploaded are deleted. **Long-press a photo** and it lifts up, bigger; drag it where you want it and let go. The first photo is the cover. On a computer, just drag with the mouse.
- **Mistakes**: in an item's detail sheet, "编辑" changes its name / photos / details, "放回待评" moves it back to the 待评 row so you can rank it again, and "删除" deletes it.
- **Personal pages** ("主页"): everyone has a page listing their groups: the ones they created, then the ones they've joined. Your own page has all your groups; a friend's page has all their open groups, plus any closed group you're both in. Closed groups have a lock after the name. People who aren't friends can't see each other's page or groups there, even if they're in the same closed group. Your own page is the first thing you see after signing in or opening the site; from anywhere else, "我的主页" (My page), or "主页" (Home) at the bottom on a phone, brings you back. Tap a friend's name or the avatar on a comment to see theirs. If a page has no group that person created, it opens with a random line in big letters (in English, always "Looks like there's nothing here"), with the groups they've joined below. On a friend's page, a star marks groups you lead, and groups you're also in say "已加入" (Joined).
- **Friends' groups**: on the "好友" (Friends) page, tap a friend's name to go to their page, or "N 个组" (N groups) on the right to unfold the same groups as on their page (the ones you're in too come first and say "已加入", Joined, then the rest; within each part, the ones they lead come before the ones they've joined, sorted by first letter; a star marks groups you lead, and a lock marks closed ones) and tap one to open it; "空" (Empty) means there are none. The "组" (Groups) dropdown next to the search box only has the groups you're in: the ones you lead first, then the ones you've joined. Above the lists are the group's name and its members' avatars and names: the leader first, with a small crown, then you if you're in the group, then everyone else by first letter. Tap an avatar to see that person's stats in this group (how many items they've added and ranked), whether they're the leader or a member, and whether they're your friend; tap the avatar on that card to see it full size. "我的主页" (My page), or "主页" (Home) in the bottom bar on a phone, takes you back to your own page, and the browser's Back button also returns to the previous one.
- **Comments ("锐评锐评")**: the bottom of the page is a comment section, visible to anyone who can see the group. In a friend's group, tap "锐评锐评" to write a comment (plain text, up to 120 characters), as many as you like. Every comment has "回复" (Reply), and replies can be replied to as well. You can't leave a comment in your own group, but you can reply to what others leave there. You can "编辑" (edit) or "删除" (delete) your own; edited ones get an italic "（已编辑）" (edited). Deleting a comment also deletes the replies to it, and you're told how many before it happens; other comments are untouched. If the comment you're replying to is deleted by its author, you're told "评论已消失" (the comment is gone). You can't delete what others leave in your group. Tap a commenter's avatar or name to see their stats in this group (or, if they aren't a member, how many comments they've left); if you're friends, "浏览主页" (See their page) below goes to their page.
- **Messages** ("消息"): the bell at the top right; the red number is how many new ones there are (one friend's updates count as one). While the site is open it checks for new ones every minute. Only messages you haven't seen are listed: once you open one it's gone, and "全部已读" (Mark all read) at the top right clears the rest (the comments and items themselves stay). There are three sections, each starting with the latest 5; "展开 N 条" (Show N more) shows the rest and "收起" (Show less) folds them again:
  - **Comments and replies** ("留言和回复"): someone left a comment in one of your groups, or replied directly to you in any group: who, when and what they wrote. Replies between other people don't notify you, even in your own group. Tap to jump to that comment. Goes back 90 days, up to 50; if a comment is deleted, its message goes too.
  - **New rankings** ("标签更新"): what your friends (and people in your groups) have newly ranked. Each person has one entry, "X has N recent updates", with a line for each list and how many were updated there. Tap a line to open that list, or the name to open the one updated last. Opening a list clears its updates, however you got there. Goes back 30 days, and nothing from before you became friends.
  - **Other messages** ("其他消息"): messages from the developer (tap to read in full; they disappear once closed), including word that someone you reported has been dealt with; group invites, friend requests, and "已更新到 …" (Updated to …), which everyone gets once each time the site is updated (except people who just signed up). Tapping it shows what changed, and it's gone once you close that. Invites and requests are gone once you tap them. Answering an invite stays under "组" (Groups) → "管理组" (Manage groups), and answering a request stays under "好友" (Friends). The site owner also gets other people's feedback and reports here; tapping it opens the admin page.
  - With no messages at all, it shows a random line; to change them, edit `pickMsgEmpty` in `app.js`.
- **NEW**: when you open a list, items that others have ranked since you last looked at it have a "NEW" tag at the top left (not your own, and not the ones still in 待评). If the group's other lists have news too, they're marked in the list menu at the top left. Each list is tracked separately, and across your devices. It only counts as a new visit after 30 minutes, so refreshing doesn't make the tags disappear. Nobody else can see when you looked at which list.
- **Settings**: "设置" on the right of the bottom bar on a phone, or the gear at the top right on a computer. Anyone can open it to change the language; once you're signed in it also has friends, my groups, manage comments, shrink old photos, feedback, change password, export backup and sign out:
  - **Feedback** ("反馈"): say what isn't working well or what you'd like to see, up to 500 characters; your username and the current version are included. Only the site owner can see it: they get a message, and read and delete everything received on the [admin page](#admin-page). It isn't listed on the main site.
  - **Deleting a list** (on the group's page, leader only) also deletes the items in it, their photos and other people's votes, for every member, and can't be undone. You have to keep at least one.
  - **Manage comments**: shows every comment and reply you've written, which group it's in, and whether anyone replied. Edit or delete them one at a time, or tick several (or "全选", select all) and delete them together. "去看看" (Go see) jumps to that comment in its group.
  - **Shrink old photos** ("压缩以前的大图"): photos uploaded before this change are originals of several MB each, so they're slow to open and swipe. Tap "开始压缩" (Start) and the big ones in all your groups are shrunk one at a time to 2048 px on the long side (a few hundred KB each), replacing the originals; thumbnails stay as they are. The originals are downloaded first, so Wi-Fi is a good idea. Friends shrink the photos in their own groups themselves. Shrinking deletes the originals; to keep them, first use "导出备份" (Export backup) to package them with your data.
  - **Export backup** ("导出备份"): export just the data (a small JSON file; photos are saved as links), or package everything with the photos into one ZIP (every photo's file, in folders by "图片 / group / list / item", plus backup.json). With many photos the ZIP gets large, so export it on a computer, ideally on Wi-Fi.
- **Reporting** ("举报"): say what happened, up to 500 characters. Only the site owner can see it and who sent it; nobody else is told. The site owner can be reported too, and will see who did it. There are three places:
  - A comment: press and hold someone else's comment (hold the mouse button on a computer) and "举报" pops up. The comment's words at that time are kept, even if it's edited or deleted later.
  - An item: open an item someone else added; there's a small "举报" at the very bottom, which reports the person who added it. The name and details at that time are kept, but not the pictures.
  - A person: tap an avatar next to the group's name or a comment; "举报" is at the bottom of their card.

  Reports and feedback together are limited to 20 per person in 24 hours.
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

- You have to sign in to see anything. Someone who isn't signed in sees no lists at all.
- An account is a **username** (letters and digits only, 3–20 characters, not case-sensitive) and a **password** (at least 6 characters). You sign in with the username. No email needed. Usernames are unique: the sign-up form checks right away, and the database refuses duplicates too.
- **Registration needs an invite code**, which the database checks, so going around the website doesn't help. Registration is open when both of these are on: `allowSignup: true` in `config.js`, **and** "Allow new users to sign up" in Supabase (Authentication → Sign In / Providers). To pause registration, just turn off the Supabase one.
- **Invite codes**: open "邀请码" (Invite codes) on the [admin page](#admin-page). Choose how many people can use the code and how long it lasts, tap "生成邀请码" (Make a code), then "连网址一起复制" (Copy with the address) and send it to your friend. Below are the codes that still work (copy them, copy them with the address, or cancel them) and the ones used up or expired, with who used them. Upper or lower case and the dash don't matter when typing a code in.
  - Only the site owner can use this page; anyone else who signs in can't make or see codes. To make someone else a site owner too (they can then use the whole admin page, including deleting users), run this in the SQL Editor: `insert into public.site_owners select id from public.profiles where username = 'username';`
  - It works without the page too: run `select public.new_invite(5, 7);` in the SQL Editor (for 5 people, valid for 7 days).
- **Adding accounts in Supabase (no invite code needed)**: first run `select public.allow_username('username');` in the SQL Editor (valid for one day; without it the next step fails with a Database error), then go to Supabase → **Authentication** → **Users** → **Add user** → **Create new user**, with email `username@fromhang2la.app` (letters and digits only, 3–20 characters), a starting password, and "Auto Confirm User" ticked. That username can sign in right away and starts with no groups and no friends. Send them the username and starting password privately; once signed in, they can switch to a password of their own under "设置" (Settings) → "改密码" (Change password). If Supabase reports a Database error, `allow_username` probably wasn't run first, or the username has a character that isn't allowed or is already taken.
- **Account**: tap yourself at the top right (your avatar and name) to see your stats (how many items you've added to each group, and ranked in total) and "我的好友链接" (My friend link). "我的主页" (My page) below it goes to your own page.
- **Nickname and avatar**: in the account sheet, tap your avatar to pick a new picture (it's cropped to a square from the middle and shrunk to 640×640, about 100 KB). Tap "改名" (Rename) next to your name to set a nickname (up to 20 characters; leave it empty to show your username). The nickname is what the site shows everywhere; signing in and personal links still use the username.
- **My friend link** ("我的好友链接"): the account sheet shows the site address plus `?u=username`. Tap "复制" (Copy) and send it to a friend. If you're not friends yet, opening it while signed in goes to the Friends page with your username already filled in, so they just tap "发送申请" (Send request). If you are, it opens your page.
- **Changing your password**: "设置" (Settings) → "改密码" (Change password). Enter your current password and the new one twice (at least 6 characters).

---

### Admin page

It lives at `your-site/admin.html` (the old `invite.html` goes there automatically). The main site has no link to it, so bookmark it. Sign in with the site owner's account (the website calls them "开发者", the developer); this sign-in is separate from the main site's, so you do it once here. Anyone else who signs in can't see or do anything, which the database checks. It's in Chinese only and has five tabs:

- **Invite codes** ("邀请码"): make, copy and cancel codes, and see who used them.
- **Feedback** ("反馈"): what people have sent. Each one has a tick and a cross on the right: the tick files it under "TODO" below, the cross under "不考虑" (Not considering). To move it, tap the other one; tap the lit one again to put it back on top. Any of them can be deleted. The tab shows a number when there's something you haven't seen.
- **Reports** ("举报"): who reported whom and what they wrote, with the original words for comments and items. Tap the reported person to find them under Users. The tab shows a number for new ones here too. Each report can be dealt with right there:
  - **Restrict** ("限制"): they can only look. **Ban** ("封禁"): they can't sign in (it asks first). Both apply to the person, so other reports about them are filed too.
  - **Accepted** ("已受理"): files only this report, without punishing anyone.
  - After you restrict, ban or delete someone, everyone with an open report about them automatically gets a message: "We’ve taken action on @…, who you reported for breaking the rules". It doesn't say which punishment, and the person punished isn't told who reported them. "已受理" (Accepted) doesn't notify anyone.
  - Reports about you show up here as well, just without "限制" and "封禁"; tap "已受理" (Accepted) once you've read them.
  - Reports you've dealt with are under "已处理" (Handled) below: open it to see what you decided and when it was lifted, or to delete a record. Restricting, banning or deleting someone under Users files the reports about them as well, and new reports about someone who's already banned are filed right away.
- **Usage** ("用量"): how much space photos take up on the whole site, and each person's space, groups, items, rankings and comments, sorted by space or username (the site owner always comes last), with a search box. These are only numbers: it doesn't show what's inside closed groups you're not in.
- **Users** ("用户"): the total number of registered people is at the top. You can search, and switch between "所有用户" (All users, by username), "举报次数" (Everyone, most reported first, counting handled reports too), "受限" (Restricted: people who are only restricted first, then those who are banned too) and "封禁" (Banned). Anyone who has been reported shows "被举报 N 次" (Reported N times); open it to see who reported them and what they wrote. Everyone except the site owner has:
  - **Message** ("发消息"): write to this one person, up to 500 characters; it shows in their message center. What you've sent is listed below, with whether they've read it, and you can take back anything unread. Restricted people get messages too; banned people see them once the ban is lifted. They can reply under Settings → Feedback.
  - **Restricted** ("受限"): they can only look. No adding, changing, deleting or ranking items, no voting, no photos, no comments or replies (nor editing or deleting old ones), no adding or removing friends or writing remarks, no making, joining, leaving or managing groups, no reporting. Their nickname and avatar go back to the defaults and can't be changed; the old ones return when you lift it. All they can do is look around, change their password, export a backup and send feedback (so they can appeal). Buttons they can't use are faded and explain why when tapped, and the database refuses too.
  - **Banned** ("封禁"): they can't sign in, with no end date, until you lift it. Signing in shows "This account has been banned for breaking the rules"; a page that's still open signs out within a minute, and stops seeing groups or changing anything right away.
  - Both can be on at once and lifted separately. This tab shows how long each has lasted. Their groups, items and comments stay, and the other members carry on as usual.
  - A red "受限" (Restricted) or "封禁" (Banned; only this one if both are on) shows next to the name on their personal page and card, for everyone who can see them. Tapping it explains.
  - Nobody can add them as a friend any more: sending a request, or accepting one they sent earlier, says "There’s a problem with their account, so you can’t add them". People who are already friends aren't affected.
  - **Delete** ("删除"): the button only lights up when they're **both restricted and banned** (the database checks too), so it can't be tapped by mistake. You type the username to confirm, and it **can't be undone**. It deletes the groups they lead (including what others added there), the items they added, their comments (and replies to them), every photo they uploaded (including on other people's items), their friends, votes, feedback and account. Other people's items that they ranked go back to "待评" (Unrated). If it gets interrupted, tap "永久删除" (Delete forever) again to carry on.
  - Someone you deleted needs a working invite code to sign up again. To stop someone but keep their things for now, restrict or ban them. Reports about them stay under "已处理" (Handled).

## 1. Create a Supabase project (about 10 minutes)

1. Sign up at <https://supabase.com> and click **New project**
   - For Region, pick **Canada (Central)**
   - Set any strong database password and save it (the website doesn't use it)
2. Sidebar **SQL Editor** → **New query** → paste the whole of `supabase/schema.sql` → **Run**
   - **Upgrading from the first version (从夯到拉)?** First run `supabase/upgrade-from-v1.sql` (this deletes the old restaurants and reviews; existing logins are kept), then `schema.sql`.
   - Don't run `schema.sql` a second time on a database that's already set up.
   - **Database already in use, still limited to 3 photos?** Run `supabase/upgrade-photos-7.sql` once (existing restaurants and photos are left as they are), then push the new code.
   - **Database already in use, without nicknames / avatars / comments yet?** Run `supabase/upgrade-friends.sql` once (existing restaurants, photos and accounts are left as they are; running it twice does no harm), then push the new code.
   - **Database already in use, still with just the two regions Ottawa / Toronto?** Run `supabase/upgrade-lists.sql` once, then do the next step.
   - **Database already in use, without friends and groups yet (upgrading to 2.0)?**
     1. First save a backup with "设置" (Settings) → "导出备份" (Export backup) on the site.
     2. Open `supabase/upgrade-groups.sql`, check that the site owner's username near the top is right, and run the whole file once. It runs as a single transaction, so if anything goes wrong nothing changes; running it again just tells you it's already done.
     3. Push the new code **right after**: the old page doesn't work with the new database.

     Afterwards, each person's board (or each bound couple's) is an open group, with both people of a couple in it; 世间万物 is a closed group led by the owner, with the same members; and all existing users are friends with each other. Items, photos, votes and comments are left as they are.
   - **Database already in use, without invite codes and upload limits (upgrading to 2.2)?** Export a backup first, check that the site owner's username at the top of `supabase/upgrade-limits.sql` is right, run the whole file once, then push the new code. Turn on sign-ups in Supabase **last** (turned on earlier, people could register without a code). Existing accounts, groups, items and photos aren't touched, and if anything goes wrong nothing changes.
   - **Database already in use, without messages, NEW tags, feedback and the admin page (upgrading to 3.0)?** Export a backup first, run the whole of `supabase/upgrade-messages.sql` once, then push the new code. It only adds things and changes no existing data, and the old site keeps working after it. Counting starts when you run it, so older comments and rankings don't all turn up as unread.
3. Sidebar **Authentication** → **Sign In / Providers** → **Email**:
   - ⚠️ **You must turn off "Confirm email".** The site signs people in with a username, backed by an internal email address that never receives mail. With email confirmation on, nobody can sign in.
4. Sidebar **Project Settings** → **API Keys**, and copy two values into `config.js`:
   - **Project URL** (`https://xxxx.supabase.co`, also shown under Project Settings → Data API)
   - **Publishable key** (`sb_publishable_...`) or the legacy **anon public** key
   - ⚠️ Never use a secret / service_role key (the site refuses to start if you do)

## 2. Create accounts and get started

1. Add your own account in Supabase first (see "Adding accounts in Supabase" under "Accounts" above), then make yourself the site owner in the SQL Editor so you can use `admin.html`: `insert into public.site_owners select id from public.profiles where username = 'your-username';`. After that, send out invite codes so people can sign up themselves, or add their accounts in Supabase.
2. Once signed in, people add each other under "设置" (Settings) → "好友" (Friends), and create groups and invite friends under "我的组" (My groups). No more SQL needed.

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

> **After changing `style.css`, `app.js` or `lang-en.js`**: bump the version after `?v=` in `index.html` (all 4 places), otherwise phone browsers may keep using the old cached copy. Regular updates only bump the decimal part (`1.0` → `1.1` → … → `1.9` → `1.10`); `2.0` is reserved for a major update. The version after `app.js` is also the one shown in "已更新到 …" (Updated to …), so everyone gets that message when you change it. What it shows when tapped is written in `WHATS_NEW` in `app.js`, so change that too (the version there starts with a v, such as `v3.1`); otherwise it only says "一些小的改进和修复" (Small improvements and fixes).

> **When a change also needs new SQL**: run the SQL in Supabase first, then push the code. The new page doesn't work against the old database (it tells you which SQL file to run).

## 5. Use it on your phone

- **Android**: open the URL in Chrome → menu → **Add to Home screen**
- **iPhone**: open the URL in Safari → Share → **Add to Home Screen**

## Things to keep in mind

- Lists can only be seen by a group's members and, for open groups, the members' friends; the database enforces this too. **Photo links are public**, though: anyone with a photo's full address can open it without signing in (the address contains random characters, so it can't be guessed). Don't upload anything too personal.
- **Photos are shrunk before upload**: anything longer than 2048 px on the long side is scaled down to 2048 (sharp enough for full-screen viewing on phones and computers) and saved as JPG, usually a few hundred KB, so uploads are quick and full-screen swiping stays smooth. JPG / PNG files that are already small (at most 2048 px on the long side and 1.5 MB) are uploaded as they are. GIFs up to 8 MB are uploaded as they are too, and still animate. To change the size, edit `PHOTO_PX` at the top of `app.js`.
- **Photo location is removed before upload.** Phone photos often record where they were taken (GPS), and photos on the site can be downloaded by anyone. Shrunk photos are redrawn from scratch, so none of the original's metadata (location, time, etc.) comes along. JPGs uploaded as they are have the GPS data in EXIF wiped and XMP / IPTC (which can also name a place) blanked, with the pixels unchanged; PNGs lose their metadata and text chunks. HEIC is converted to JPG, which also makes it viewable outside Safari.
- The free Supabase plan includes 1 GB of storage; at a few hundred KB per photo that's roughly two to three thousand photos. Each photo also gets a small thumbnail for the list. Older photos uploaded at original size can be shrunk under "设置" (Settings) → "压缩以前的大图" (Shrink old photos), which makes them much quicker to open and frees up space.
- **Upload limits** (enforced by the database, so one person can't fill the space everyone shares): 200 MB of photos per person, 900 MB for the whole site, 8 MB per photo. When your own space is full, the site first clears photos you uploaded but never used, and if that isn't enough it asks you to delete a few. When the whole site is full, uploads stop but everything can still be viewed. Photos you left behind in a group you're no longer in don't count as yours. Someone deliberately uploading many photos at the same moment can go somewhat over.
  - See how much the whole site and each person use: run `select * from public.photo_usage();` in the SQL Editor
  - Give someone more: `update public.profiles set photo_mb = 400 where username = 'username';` (also do this first if their space is full and they want to use "压缩以前的大图" to save room; lower it again afterwards)
  - After upgrading your Supabase plan, replace 5000 with the new limit for the whole site (in MB) and run this once: `create or replace function public.site_mb() returns integer language sql immutable set search_path = '' as 'select 5000';`
- **Count limits**: up to 1,000 items and 50 lists per group, and 200 comments and 20 pieces of feedback per person in 24 hours.
- If a photo can't be opened by the browser (for example HEIC in Chrome), the page says so; pick a JPG or PNG instead.
- Free Supabase projects **pause after 7 days without any visits**. Click Restore in the dashboard to bring it back; no data is lost.
- Use "设置" (Settings) → "导出备份" (Export backup) now and then to save a copy: the data-only export saves photos as links; to keep the photos themselves, choose "连图片一起打包" (package with photos).
- The bottom of every page carries a small note: "纯主观榜单，请理性看待" (purely subjective rankings, please take them with a grain of salt), with the current version below it (such as `v3.0`), which follows the version after `app.js` in `index.html`.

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
