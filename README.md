# AF HTML Decoder Bot — BDIX VPS

এই package-টা নতুন VPS-এর জন্য full ready করা। Railway/Render-এর ফাইল বাদ দেওয়া হয়েছে।
ভেতরে আছে: bot-এর আসল code (`main.py`), RDX decoder (`RDX_DECODER_v7_1.js`),
ENG SAYED decoder (`ENG_SAYED_DECODER.js`), CyberBotHub HVM6 decoder (`CYBERBOTHUB_DECODER.js`),
premium Dhiraj_Decoder Engine decoder (`DHIRAJ_DECODER.js`),
STERLIGHT Engine decoder (`STERLIGHT_DECODER.js`),
GX SHIELD Engine decoder (`GX_SHIELD_DECODER.js`),
HHP DECODER decoder (`HHP_DECODER.js`),
OBFUSECURE Engine decoder (`OBFUSECURE_DECODER.js`),
CodeGen+ Engine decoder (`HTML_CODE_GENERATOR_DECODER.js`),
SEO CHECKER Engine decoder (`SEOWEBCHECKER_DECODER.js`),
ZHH Engine decoder (`ZHH_DECODER.js`),
আর সহজ install/control script।

## 28টা decoder engine

মোট 28টা engine auto-detect করে decode করে। ENG SAYED engine এখন পুরনো
version আর নতুন ENG EXPART SOURCE SHIELD V3 — দুটোই decode করে।
সবশেষে একবারে যোগ হয়েছে
**OBFUSECURE Engine** (25, 3 mode), **CodeGen+ Engine** (26, 3 mode),
**SEO CHECKER Engine** (27, 6 mode) আর **ZHH Engine** (28; password mode-এ
password ছাড়া decode হবে না, bot সেটা জানিয়ে দেবে)।
তার আগে যোগ হয়েছিল **HHP DECODER** (engine 24) — @HHP_VIP / Master Web Toolkit protection-এর
symbol-block + S-box vault layer খুলে full clean HTML বের করে।
তার আগে যোগ হয়েছিল **GX SHIELD Engine** (engine 23)।
তার আগে যোগ হয়েছিল **STERLIGHT Engine** (engine 22)।
তার আগে যোগ হয়েছিল premium **Dhiraj_Decoder Engine** (engine 21) —
layer by layer decode করে HTML/CSS/body-র সাথে ভেতরের JavaScript
layer-ও full clean করে, decode-এর সময় premium GIF animation আর
layer-by-layer step দেখায়।
তার আগে যোগ হয়েছিল ENG SAYED আর CyberBotHub HVM6 engine।
TMS CYBER engine এখন পুরনো
TMS version, TMS9X (TALHA 9X) version, আর upgraded TALHA 9X
PREMIUM SECURITY EDITION — তিনটাই decode করে (engine সংখ্যা বাড়েনি)।

## Link থেকে সরাসরি decode

আলাদা কোনো button নেই — আগের **HTML Decoder** button-এ চাপ দিয়ে
.html file-এর বদলে সরাসরি **link** পাঠালেই bot নিজে সেই link থেকে
HTML fetch করে decode করে দেবে। Fetch-এর সময় AES Cookies Challenge
এলে bot নিজে auto solve করে, আর Meta Refresh redirect থাকলে সেটাও
follow করে আসল page পর্যন্ত যায়। Fetch animation-এর পর আগের মতোই
decode animation, তারপর screenshot আগে, decoded file পরে।

## Already decoded check

File হোক বা link থেকে আনা HTML হোক, bot আগে check করে ভিতরে
encryption আছে কিনা। Encryption থাকলে আগের মতোই decode হবে।
না থাকলে GIF animation সহ message আসবে — এটা আগের থেকেই
decoded, ভিতরে কোনো encryption নেই। File দিলে কোনো file ফেরত
আসবে না; link দিলে fetch করা HTML-টা `index.html` নামে আসবে।
Encryption আছে কিন্তু কোনো engine/server decode করতে না পারলে
আগের মতোই decode failed দেখাবে।

## Broadcast Center (Admin Panel)

Admin panel-এর **Broadcast Center** থেকে এখন **Text, Photo, Video
আর Voice** (caption সহ) broadcast করা যায়। পাঠানোর আগে চাইলে
একাধিক coloured link button যোগ করা যায় — এক লাইনে একটা করে:
`Button Name - https://link.com` অথবা
`Bot Open | https://t.me/AFHtmlDecryptBot | green`
(colour: blue / green / red)। তারপর preview দেখে confirm দিলেই
সব user-এর কাছে যাবে, শেষে sent/failed/total report আসবে।

## নতুন clean design

- Premium custom emoji design v3 (2026-12-28): সব জায়গায় আগের Android-app-এর মতো premium icon, শুধু welcome engine list আর Developer bot-info engine list-এ প্রতিটা engine-এর নামের সাথে মিলিয়ে আলাদা colorful animated Premium emoji। Bot owner-এর Telegram Premium থাকায় message/caption আর button-এ Premium emoji (Bot API 9.4), stylish font সহ। Premium শেষ হলে বা Telegram reject করলে নিজে থেকেই plain emoji fallback-এ চলে যায়, bot ভাঙে না। বন্ধ করতে `.env`-এ `PREMIUM_EMOJI=off`
- রঙিন button: নীল (primary), সবুজ (success), লাল (danger)
- Welcome, Force Join, Decode Failed, Decode Successful (screenshot preview না এলে), No Encryption / Already Decoded আর premium Dhiraj_Decoder Engine decode screen-এ সবসময় animation চলা আলাদা আলাদা GIF banner
- Decode animation আগের মতোই আছে, তবে timing অনেক fast (প্রতি frame প্রায় 0.35 second)
- GIF banner গুলো repo-তে `assets/*.gif.b64` text file হিসেবে থাকে, bot চালু হলে নিজে `assets/*.gif` বানিয়ে নেয়। প্রথমবার পাঠানোর পর Telegram file ID database-এ save থাকে, তাই পরে banner সাথে সাথে আসে।
- পুরনো `.env`-এ emoji/button setting থাকলেও সমস্যা নেই। ZIP package-এ আগের database (`database.pkl`) আছে,
কিন্তু public GitHub repo-তে user data-র সুরক্ষায় database রাখা হয়নি।

## যা যা লাগবে (installer নিজে বসিয়ে নেবে)

- Python 3.10 বা তার উপরে
- Node.js (RDX, ENG SAYED, CyberBotHub, Dhiraj_Decoder Engine, STERLIGHT Engine, GX SHIELD Engine, HHP DECODER, OBFUSECURE Engine, CodeGen+ Engine, SEO CHECKER Engine আর ZHH Engine decoder-এর জন্য)
- Chromium (screenshot-এর জন্য, Playwright দিয়ে নিজে download হবে)
- Bot Token (BotFather থেকে) আর তোমার Telegram numeric Owner ID

## Install করার নিয়ম

প্রথমে ZIP ফাইলটা VPS-এ upload করো। তারপর VPS terminal-এ একটা একটা করে
নিচের command গুলো চালাও। একবারে একটা command, তারপর Enter।

ZIP খোলো:

```
unzip af-html-decoder-bot-bdix-vps.zip
```

Bot-এর folder-এ ঢোকো:

```
cd af-html-decoder-bot
```

Install চালাও:

```
bash install.sh
```

Installer একটা একটা করে চাইবে:

1. **BOT_TOKEN** — BotFather থেকে পাওয়া token paste করো
2. **OWNER_ID** — তোমার Telegram numeric ID (শুধু number)
3. **OWNER_USERNAME** — না বদলাতে চাইলে শুধু Enter
4. **PORT** — না বদলাতে চাইলে শুধু Enter (8080 থাকবে)

তারপর installer নিজে Python/Node বসাবে, package download করবে,
token ঠিক আছে কিনা check করবে, আর bot চালু করে দেবে।
প্রথমবার কয়েক মিনিট লাগতে পারে, মাঝখানে terminal বন্ধ কোরো না।

শেষে "HOYE GECHE! Bot chalu ache." লেখা এলে Telegram-এ গিয়ে bot-কে `/start` দাও।

## GitHub থেকে install (clone করে)

ZIP না তুলে GitHub থেকেও সরাসরি VPS-এ নামানো যায়। VPS terminal-এ
একটা একটা করে চালাও:

```
git clone https://github.com/alamin126666/af-html-decoder-vps-v1.git
```

```
cd af-html-decoder-vps-v1
```

```
bash install.sh
```

বাকি সব একই: installer token আর Owner ID চাইবে, নিজে সব বসিয়ে bot চালু করবে।
এই repo public, তাই user data-র সুরক্ষায় `database.pkl` repo-তে রাখা হয়নি।
Clone করে চালালে bot নিজে নতুন খালি database বানিয়ে নেবে, আগের user/stats থাকবে না।
আগের data চাইলে ZIP package-এর ভেতরের `database.pkl` ফাইলটা আলাদা করে
সরাসরি VPS-এর bot folder-এ upload করে দাও, GitHub দিয়ে নয়।

## Update করার নিয়ম (আগে থেকে install করা থাকলে)

VPS terminal-এ bot folder-এ গিয়ে একটা একটা করে চালাও।
তোমার `.env` আর `database.pkl` এতে বদলাবে না।

```
cd ~/af-html-decoder-vps-v1
```

```
git pull
```

```
bash restart.sh
```

## Bot চালানো / বন্ধ করা

সব command bot-এর folder-এর ভেতর থেকে চালাতে হবে।

Bot চালু আছে কিনা দেখো:

```
bash status.sh
```

Bot চালু করো:

```
bash start.sh
```

Bot বন্ধ করো:

```
bash stop.sh
```

Bot restart করো:

```
bash restart.sh
```

শেষের log দেখো:

```
bash logs.sh
```

## জরুরি কথা

- **একই token দিয়ে bot 2 জায়গায় একসাথে চালানো যাবে না।**
  পুরনো VPS-এ এই bot চালু থাকলে, নতুন VPS-এ চালুর আগে পুরনোটা বন্ধ করো।
  না হলে Telegram error দেবে আর bot ঠিকমতো reply দেবে না।
- PHP webhook version আগেই বন্ধ করা আছে, তাই এই Python polling bot চালাতে সমস্যা নেই।
- Token `.env` ফাইলে থাকে। এই ফাইল কাউকে দিও না, screenshot-এ দেখিও না।
- আবার `bash install.sh` চালালে Enter দিলেই আগের save করা token/ID থেকে যাবে,
  আর পুরনো database-এর একটা backup কপি তৈরি হবে।
- VPS-এ systemd থাকলে bot crash করলে বা VPS restart হলেও নিজে নিজে চালু হবে।
  systemd না থাকলে (container VPS) restart-এর পর নিজে `bash start.sh` চালাতে হবে।
- Log ফাইলের নাম `bot.log`। কারো সাহায্য লাগলে log দেখাতে পারো,
  কিন্তু `.env` ফাইল কখনো দেখিও না।
