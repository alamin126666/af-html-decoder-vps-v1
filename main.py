#!/usr/bin/env python3
import asyncio, base64, hashlib, http.client, ipaddress, json, os, re, pickle, logging, socket, ssl, tempfile, shutil, time, unicodedata, urllib.parse, zlib
from html import escape as _esc, unescape as _html_unescape
from datetime import datetime
from threading import Thread
from dotenv import load_dotenv
load_dotenv()
from flask import Flask
from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup, KeyboardButton, ReplyKeyboardMarkup, MessageEntity
from telegram.ext import Application, CommandHandler, MessageHandler, CallbackQueryHandler, filters, ContextTypes
from telegram.constants import ParseMode, ChatAction
from telegram.error import RetryAfter, BadRequest
from playwright.async_api import async_playwright

BOT_TOKEN      = os.environ.get("BOT_TOKEN", "")
OWNER_ID       = int(os.environ.get("OWNER_ID", "0"))
OWNER_USERNAME = os.environ.get("OWNER_USERNAME", "BDALAMINHACKER")
DB_FILE        = "database.pkl"
if not BOT_TOKEN: raise ValueError("BOT_TOKEN not set.")
if not OWNER_ID:  raise ValueError("OWNER_ID not set.")

logging.basicConfig(format="%(asctime)s | %(levelname)s | %(message)s", level=logging.INFO)
logger = logging.getLogger(__name__)
# httpx logs full Telegram API URLs (which contain the bot token) at INFO.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)

# Premium emoji UI (2026-12-28): owner has Telegram Premium, so the bot
# uses Premium custom emoji (Bot API 9.4) instead of Unicode symbols.
# Core UI: v1 Android-app-like premium icon set (43). Colorful
# animated per-engine emoji v3 ONLY in welcome engine list +
# developer bot-info engine list, matching each engine name
# (telegram-bot-ui public catalogs: Ai_by_rrzbot, Pulsar,
# DMJUnigramAnimationEmoji, Topics). Old emoji_icons.json IDs
# are NOT used. Every send falls back to plain emoji/symbol text
# if Telegram rejects custom emoji (e.g. Premium expires), so the bot
# never breaks. Set PREMIUM_EMOJI=off in .env to disable.
# Font system: titles/labels in mathematical bold sans, greetings in script,
# technical/body lines in monospace, section headers bold sans, styled digits.
# Colored Telegram button styles: primary=blue, success=green, danger=red.
_BUTTON_STYLES = {"primary", "success", "danger"}
RULE = "━" * 22

# ── Premium custom emoji map: semantic name -> (custom_emoji_id, fallback)
_PREMIUM_EMOJI_ON = os.environ.get("PREMIUM_EMOJI", "on").strip().lower() not in ("off", "0", "false", "no")
_PE = {
    "brand":     ("5472164874886846699", "✨"),
    "welcome":   ("6041731551845159060", "🎉"),
    "decode":    ("5940433880585605708", "⚡"),
    "engine":    ("5870982283724328568", "⚙️"),
    "success":   ("5427009714745517609", "✅"),
    "failed":    ("5465665476971471368", "❌"),
    "warning":   ("5258474669769497337", "⚠️"),
    "info":      ("5258503720928288433", "ℹ️"),
    "pending":   ("5258419835922030550", "⏳"),
    "loading":   ("5260687119092817530", "🔄"),
    "premium":   ("5467406098367521267", "👑"),
    "diamond":   ("5807465992363710697", "💎"),
    "star":      ("5874948844935974490", "⭐"),
    "broadcast": ("6039422865189638057", "📣"),
    "channel":   ("6039450962865688331", "📣"),
    "admin":     ("5870772616305839506", "👥"),
    "developer": ("5870994129244131212", "👤"),
    "stats":     ("5877485980901971030", "📊"),
    "back":      ("5877536313623711363", "⬅️"),
    "add":       ("5839380464116175529", "✏️"),
    "remove":    ("5258130763148172425", "🗑"),
    "ban":       ("5893192487324880883", "🚫"),
    "unban":     ("5891207662678317861", "✅"),
    "database":  ("5884479287171485878", "📦"),
    "lock":      ("6037249452824072506", "🔒"),
    "unlock":    ("6037496202990194718", "🔓"),
    "file":      ("5870528606328852614", "📁"),
    "link":      ("5769289093221454192", "🔗"),
    "search":    ("5260341314095947411", "🔍"),
    "photo":     ("6035128606563241721", "🖼"),
    "download":  ("5258336354642697821", "⬇️"),
    "send":      ("5260652420052032852", "⬆️"),
    "bot":       ("5258093637450866522", "🤖"),
    "target":    ("5350460637182993292", "🎯"),
    "fire":      ("6008118472066732010", "🔥"),
    "rocket":    ("5875506366050734240", "🚀"),
    "home":      ("5807868868886009920", "🏠"),
    "joined":    ("5774022692642492953", "✅"),
    "eye":       ("6037397706505195857", "👁"),
    "attach":    ("5260730055880876557", "📎"),
    "check":     ("5920052658743283381", "✅"),
    "cross":     ("5258226313285607065", "❌"),
    "lightning": ("5843553939672274145", "⚡"),

    # Per-engine colorful animated premium emoji v3: ONLY welcome
    # engine list + developer bot-info engine list (2026-12-28).
    "engine_phpkobo": ("5026050229623850004", "🧪"),  # magic potion
    "engine_tms_cyber": ("5026540955407221712", "🛡"),  # shield check
    "engine_custom": ("5346034969737208590", "⚙️"),  # gear purple-blue glow
    "engine_samrat_mc": ("5026300673461847708", "👑"),  # gold crown jewels
    "engine_base_777": ("5026240616934147222", "💎"),  # rainbow diamond
    "engine_gz_json": ("5026355163711931511", "🎁"),  # gift package
    "engine_bj_devs": ("5026252861885908010", "⚛️"),  # atom badge
    "engine_tdx": ("5026156293841224886", "⚡"),  # gold lightning
    "engine_habib_v2": ("5026287822919697485", "✨"),  # pink-yellow sparkles
    "engine_shadow_vm": ("5023846146896823610", "👻"),  # ghost
    "engine_byte_xor": ("5348414987209582762", "🔑"),  # key
    "engine_xor_b64": ("5787313834012184077", "🔐"),  # lock shield
    "engine_bd_akash": ("5026247755169793022", "✈️"),  # orange airplane sky
    "engine_html_codegen": ("5026048915363857316", "🌐"),  # web3 blue
    "engine_s_eto": ("5026483059248071736", "🌈"),  # rainbow cloud
    "engine_eval_atob": ("5026246501039343305", "🪩"),  # disco ball
    "engine_eng_sayed": ("5026226164369196078", "✅"),  # verified badge
    "engine_cyberbothub": ("5348419419615834928", "🤖"),  # robot bot
    "engine_dhiraj_decoder": ("5026262757490558345", "👑"),  # pink-gem premium crown
    "engine_sterlight": ("5026422830921679790", "⭐"),  # cute kawaii star
    "engine_gx_shield": ("5393377058506189500", "👑"),  # gold VIP crown (GX boss)
    "engine_hhp_decoder": ("5784993237412351403", "🛡"),  # animated shield check (HHP)
    "engine_obfusecure": ("5156877291397055163", "👑"),  # gold hexagon crown sparkles (veil armor)
    "engine_codegen_plus": ("4999015678238262018", "✨"),  # sparkles stars shine
    "engine_seo_checker": ("5373232210189002535", "✅"),  # green checkmark
    "engine_zhh": ("5064709487953183440", "🌟"),  # gold star
    "engine_rdx": ("5312241539987020022", "🔥"),  # fire flame
    "engine_server": ("5026126589847406837", "🌐"),  # crystal globe
}
_ENGINE_PE = {
    "phpkobo": "engine_phpkobo",
    "tms_cyber": "engine_tms_cyber",
    "custom": "engine_custom",
    "samrat_mc": "engine_samrat_mc",
    "base_777": "engine_base_777",
    "gz_json": "engine_gz_json",
    "bj_devs": "engine_bj_devs",
    "tdx": "engine_tdx",
    "habib_v2": "engine_habib_v2",
    "shadow_vm": "engine_shadow_vm",
    "byte_xor": "engine_byte_xor",
    "xor_b64": "engine_xor_b64",
    "bd_akash": "engine_bd_akash",
    "html_codegen": "engine_html_codegen",
    "s_eto": "engine_s_eto",
    "eval_atob": "engine_eval_atob",
    "eng_sayed": "engine_eng_sayed",
    "cyberbothub": "engine_cyberbothub",
    "dhiraj_decoder": "engine_dhiraj_decoder",
    "sterlight": "engine_sterlight",
    "gx_shield": "engine_gx_shield",
    "hhp_decoder": "engine_hhp_decoder",
    "obfusecure": "engine_obfusecure",
    "codegen_plus": "engine_codegen_plus",
    "seo_checker": "engine_seo_checker",
    "zhh": "engine_zhh",
    "rdx": "engine_rdx",
    "server": "engine_server",
}
# Legacy Unicode symbol -> premium semantic (texts keep their symbols in
# source; _premiumize swaps them at send time, fallback keeps the glyph).
_SYMBOL_PE = {
    "⟡": "brand", "✧": "brand", "◆": "diamond", "◈": "diamond",
    "⬢": "engine", "⬣": "engine", "⬡": "engine", "⬥": "engine",
    "⟁": "decode", "⌘": "developer", "♛": "premium", "✦": "star",
    "✕": "cross", "✓": "check", "➤": "send", "⛨": "lock",
    "⧉": "file", "○": "pending", "●": "loading", "⚠": "warning",
    "✚": "add", "◀": "back", "⍟": "stats", "⬣": "engine",
    "⫸": "lightning", "⸻": "link", "⟲": "loading",
}

def _pe(name):
    """Premium emoji HTML tag for a semantic name (fallback glyph inside)."""
    eid, fb = _PE.get(name, (None, "✨"))
    if not _PREMIUM_EMOJI_ON or not eid:
        return fb
    return f'<tg-emoji emoji-id="{eid}">{fb}</tg-emoji>'

def _pe_icon(name):
    """icon_custom_emoji_id for buttons, or None when premium is off."""
    if not _PREMIUM_EMOJI_ON:
        return None
    return _PE.get(name, (None,))[0]

def _premiumize(text):
    """Swap legacy symbol glyphs in bot HTML text for premium emoji tags."""
    if not _PREMIUM_EMOJI_ON or not text:
        return text
    for sym, name in _SYMBOL_PE.items():
        if sym in text:
            text = text.replace(sym, _pe(name))
    return text

def _depremiumize(text):
    """Strip tg-emoji tags back to their fallback glyph (retry path)."""
    if not text:
        return text
    return re.sub(r'<tg-emoji emoji-id="\d+">(.*?)</tg-emoji>', r"\1", text)

def _strip_markup_icons(markup):
    """Copy of a keyboard markup without icon_custom_emoji_id (retry path)."""
    if markup is None:
        return None
    try:
        rows = []
        for row in markup.inline_keyboard:
            rows.append([InlineKeyboardButton(
                b.text, url=b.url, callback_data=b.callback_data,
                switch_inline_query=b.switch_inline_query,
                style=getattr(b, "style", None)) for b in row])
        return InlineKeyboardMarkup(rows)
    except Exception:
        pass
    try:
        rows = [[KeyboardButton(text=b.text, style=getattr(b, "style", None))
                 for b in row] for row in markup.keyboard]
        return ReplyKeyboardMarkup(rows, resize_keyboard=True)
    except Exception:
        return markup

def _has_premium(text, markup):
    if text and "<tg-emoji" in str(text):
        return True
    try:
        return any(getattr(b, "icon_custom_emoji_id", None)
                   for row in markup.inline_keyboard for b in row)
    except Exception:
        pass
    try:
        return any(getattr(b, "icon_custom_emoji_id", None)
                   for row in markup.keyboard for b in row)
    except Exception:
        return False

async def _premium_call(factory, text=None, markup=None):
    """Run factory(premium_bool); on BadRequest with premium content,
    retry once with plain fallback text / icon-less buttons."""
    try:
        return await factory(True)
    except BadRequest:
        if _has_premium(text, markup):
            logger.warning("Premium emoji rejected - retrying plain fallback")
            return await factory(False)
        raise


def _styled(text, upper, lower, digits=None):
    out = []
    for ch in str(text):
        if "A" <= ch <= "Z": out.append(chr(upper + ord(ch) - 65))
        elif "a" <= ch <= "z": out.append(chr(lower + ord(ch) - 97))
        elif digits and ch.isdigit(): out.append(chr(digits + int(ch)))
        else: out.append(ch)
    return "".join(out)

def _bold_sans(text):
    return _styled(text, 0x1D5D4, 0x1D5EE, 0x1D7EC)

def _mono(text):
    return _styled(text, 0x1D670, 0x1D68A, 0x1D7F6)

def _digits(text):
    return _styled(text, 65, 97, 0x1D7CE)

def _button_style(setting, fallback="primary"):
    value = os.environ.get(setting, fallback).strip().lower()
    return value if value in _BUTTON_STYLES else fallback

def _title(text, symbol="⟡"):
    icon = _pe(symbol if symbol in _PE else _SYMBOL_PE.get(symbol, "brand"))
    return (f"╔{'═' * 22}╗\n"
            f"   {icon}  <b>{text}</b>  {icon}\n"
            f"╚{'═' * 22}╝")

def _section(text, symbol="⬢"):
    return f"{_pe(symbol if symbol in _PE else _SYMBOL_PE.get(symbol, 'engine'))}  <b>{text}</b>"

def _bar(pct):
    pct = max(0, min(100, int(pct)))
    filled = round(pct / 10)
    return "▰" * filled + "▱" * (10 - filled)

def _progress_text(engine, steps, cur, pct, symbol="⟁", footer=None, emoji_name=None):
    icon_name = emoji_name or (symbol if symbol in _PE else _SYMBOL_PE.get(symbol, "decode"))
    lines = [_title(engine, icon_name), "",
             f"{_pe(icon_name)}  {_bar(pct)}  <b>{_digits(int(pct))}%</b>", ""]
    for i, label in enumerate(steps):
        mark = _pe("success") if i < cur else (_pe("loading") if i == cur else _pe("pending"))
        suffix = "…" if i == cur else ""
        lines.append(f"{mark}  {_mono(label)}{suffix}")
    lines += ["", RULE]
    if footer:
        lines.append(footer)
    return "\n".join(lines)

async def _reply_html(message, text, **kwargs):
    markup = kwargs.get("reply_markup")
    ptext = _premiumize(text)
    async def go(premium):
        kw = dict(kwargs)
        if not premium:
            kw["reply_markup"] = _strip_markup_icons(markup)
        return await message.reply_text(
            ptext if premium else _depremiumize(ptext),
            parse_mode=ParseMode.HTML, **kw)
    return await _premium_call(go, ptext, markup)

async def _reply_text(message, text, **kwargs):
    markup = kwargs.get("reply_markup")
    ptext = _premiumize(_esc(str(text)))
    async def go(premium):
        kw = dict(kwargs)
        if not premium:
            kw["reply_markup"] = _strip_markup_icons(markup)
        return await message.reply_text(
            ptext if premium else _depremiumize(ptext),
            parse_mode=ParseMode.HTML, **kw)
    return await _premium_call(go, ptext, markup)

async def _send_html(bot, chat_id, text, **kwargs):
    markup = kwargs.get("reply_markup")
    ptext = _premiumize(text)
    async def go(premium):
        kw = dict(kwargs)
        kw.pop("parse_mode", None)
        if not premium:
            kw["reply_markup"] = _strip_markup_icons(markup)
        return await bot.send_message(
            chat_id, ptext if premium else _depremiumize(ptext),
            parse_mode=ParseMode.HTML, **kw)
    return await _premium_call(go, ptext, markup)

def _menu_button(text, style, icon=None):
    return KeyboardButton(text=text, style=style,
                          icon_custom_emoji_id=_pe_icon(icon) if icon else None)

def _ib(text, icon=None, style="primary", **kwargs):
    return InlineKeyboardButton(
        text, style=style,
        icon_custom_emoji_id=_pe_icon(icon) if icon else None, **kwargs)

# ── Animated GIF banners (welcome, force-join, failed, success, already,
#    premium Dhiraj_Decoder Engine decode) ─
# GIFs ship as base64 text (assets/*.gif.b64) so they survive git/GitHub
# text-only pushes; they are decoded to assets/*.gif on first use and the
# Telegram file_id is cached in the db so later sends are instant.
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ASSETS_DIR = os.path.join(BASE_DIR, "assets")
_BANNERS = {
    "welcome": "banner-welcome.gif",
    "join": "banner-join.gif",
    "failed": "banner-failed.gif",
    "success": "banner-success.gif",
    "already": "banner-already-decoded.gif",
    "dhiraj": "banner-dhiraj-decoder.gif",
}

def _ensure_banner_assets():
    try:
        os.makedirs(ASSETS_DIR, exist_ok=True)
        for fname in _BANNERS.values():
            b64_path = os.path.join(ASSETS_DIR, fname + ".b64")
            gif_path = os.path.join(ASSETS_DIR, fname)
            if not os.path.exists(b64_path):
                continue
            with open(b64_path, "rb") as f:
                data = base64.b64decode(f.read())
            if os.path.exists(gif_path):
                with open(gif_path, "rb") as f:
                    if hashlib.sha256(f.read()).digest() == hashlib.sha256(data).digest():
                        continue
            with open(gif_path, "wb") as f:
                f.write(data)
    except Exception as e:
        logger.warning(f"Banner asset setup failed: {e}")

def _banner_sha256(gif_path):
    try:
        with open(gif_path, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()
    except Exception:
        return None

async def _send_banner(bot, chat_id, key, caption, reply_markup=None):
    """Send the animated GIF banner with caption; fall back to text only.

    Cache is hash-aware: banner_file_ids[key] = {"file_id": ..., "sha256": ...}.
    A legacy plain-string entry, or a sha256 that no longer matches the GIF
    on disk (banner was replaced by an update), is treated as stale and the
    new file is re-uploaded once, then re-cached. The stale file_id is kept
    only as a last-resort fallback if the re-upload itself fails.
    """
    _ensure_banner_assets()
    caption = _premiumize(caption)
    cache = db.setdefault("banner_file_ids", {})
    entry = cache.get(key)
    gif_path = os.path.join(ASSETS_DIR, _BANNERS[key])
    gif_exists = os.path.exists(gif_path)
    current_sha = _banner_sha256(gif_path) if gif_exists else None
    cached_id = None
    cache_valid = False
    if isinstance(entry, dict):
        cached_id = entry.get("file_id")
        cache_valid = bool(cached_id) and entry.get("sha256") == current_sha
    elif isinstance(entry, str) and entry:
        cached_id = entry  # legacy format: unknown version, force re-upload
    # attempts: ("cache", file_id) or ("file", path), in order
    attempts = []
    if cache_valid:
        attempts.append(("cache", cached_id))
        if gif_exists:
            attempts.append(("file", gif_path))
    else:
        if gif_exists:
            attempts.append(("file", gif_path))
        if cached_id:
            attempts.append(("cache", cached_id))
    for kind, attempt in attempts:
        try:
            async def _anim(premium, kind=kind, attempt=attempt):
                cap = caption if premium else _depremiumize(caption)
                mk = reply_markup if premium else _strip_markup_icons(reply_markup)
                if kind == "file":
                    with open(gif_path, "rb") as f:
                        return await bot.send_animation(
                            chat_id, animation=f, caption=cap,
                            parse_mode=ParseMode.HTML, reply_markup=mk)
                return await bot.send_animation(
                    chat_id, animation=attempt, caption=cap,
                    parse_mode=ParseMode.HTML, reply_markup=mk)
            msg = await _premium_call(_anim, caption, reply_markup)
            anim = getattr(msg, "animation", None)
            file_id = getattr(anim, "file_id", None)
            if file_id and kind == "file":
                new_entry = {"file_id": file_id, "sha256": current_sha}
                if cache.get(key) != new_entry:
                    cache[key] = new_entry
                    save_db(db)
            elif file_id and not cache_valid and kind == "cache":
                pass  # stale fallback worked; keep entry so next send retries upload
            return msg
        except Exception as e:
            logger.warning(f"Banner send failed ({key}): {e}")
            if kind == "cache" and cache_valid:
                cache.pop(key, None)
                save_db(db)
    return await _send_html(bot, chat_id, caption, reply_markup=reply_markup)

# ══════════════════════════════════════════════════════
#   RATE-LIMIT-SAFE  editMessageText  WRAPPER
# ══════════════════════════════════════════════════════
async def safe_edit(msg, text, wait_on_429=True, **kwargs):
    """Edit a message, honouring Telegram's 429 retry_after header.

    Telegram enforces ~1 editMessageText/second per chat.  When the bot
    sends animation frames faster than that it receives HTTP 429 with a
    Retry-After header.  python-telegram-bot raises RetryAfter; without
    this wrapper those errors are silently swallowed and the API keeps
    getting hammered, producing the flood of 429s visible in the logs.

    This wrapper sleeps for the server-mandated delay (plus a 0.5 s
    safety margin) and tries up to 3 times before giving up quietly.
    """
    if msg is None:
        return
    if kwargs.get("parse_mode") == ParseMode.HTML:
        text = _premiumize(text)
    for attempt in range(3):
        try:
            await msg.edit_text(text, **kwargs)
            return
        except RetryAfter as e:
            if not wait_on_429:
                return  # animation frame: skip it rather than stall
            wait = e.retry_after + 0.5
            logger.warning(f"Rate-limited (429) — sleeping {wait:.1f}s (attempt {attempt+1})")
            await asyncio.sleep(wait)
        except BadRequest:
            if "<tg-emoji" in str(text) or _has_premium(None, kwargs.get("reply_markup")):
                try:
                    kw = dict(kwargs)
                    kw["reply_markup"] = _strip_markup_icons(kw.get("reply_markup"))
                    await msg.edit_text(_depremiumize(text), **kw)
                except Exception:
                    pass
            # "Message is not modified" or similar — not worth more retries
            return
        except Exception:
            return

flask_app = Flask(__name__)
@flask_app.route("/")
def home(): return "Bot is alive!"
def run_flask(): flask_app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 8080)))

# ══════════════════════════════════════════════════════
#   DATABASE
# ══════════════════════════════════════════════════════
def _default_db():
    return {"users": {}, "admins": [], "channels": [],
            "settings": {"bot_active": True}, "banner_file_ids": {},
            "stats": {"total_decodes": 0, "phpkobo": 0, "custom": 0, "samrat_mc": 0, "base_777": 0, "tms_cyber": 0, "rdx": 0, "server": 0, "gz_json": 0, "bj_devs": 0, "tdx": 0, "habib_v2": 0, "shadow_vm": 0, "byte_xor": 0, "xor_b64": 0, "bd_akash": 0, "html_codegen": 0, "s_eto": 0, "eval_atob": 0, "eng_sayed": 0, "cyberbothub": 0, "dhiraj_decoder": 0, "sterlight": 0, "gx_shield": 0, "hhp_decoder": 0, "obfusecure": 0, "codegen_plus": 0, "seo_checker": 0, "zhh": 0}}

def _restore_db_once():
    # One-time restore from database.pkl.b64 (pushed via GitHub, binary-safe).
    # Marker prevents overwriting the live database on later restarts/pulls.
    marker = ".db-restored"
    if os.path.exists("database.pkl.b64") and not os.path.exists(marker):
        try:
            with open("database.pkl.b64", "rb") as f:
                raw = base64.b64decode(f.read())
            with open(DB_FILE, "wb") as f: f.write(raw)
            with open(marker, "w") as f: f.write("restored\n")
            logger.info(f"Database restored from database.pkl.b64 ({len(raw)} bytes)")
        except Exception as e: logger.error(f"DB restore error: {e}")

def load_db():
    _restore_db_once()
    if os.path.exists(DB_FILE):
        try:
            with open(DB_FILE, "rb") as f: data = pickle.load(f)
            for k, v in _default_db().items(): data.setdefault(k, v)
            for key, value in _default_db()["stats"].items():
                data["stats"].setdefault(key, value)
            data.setdefault("banner_file_ids", {})
            return data
        except Exception as e: logger.error(f"DB load error: {e}")
    return _default_db()

def save_db(db):
    try:
        with open(DB_FILE, "wb") as f: pickle.dump(db, f)
    except Exception as e: logger.error(f"DB save error: {e}")

db = load_db()

def is_owner(uid): return uid == OWNER_ID
def is_admin(uid): return uid == OWNER_ID or uid in db["admins"]
def is_banned(uid): return db["users"].get(uid, {}).get("banned", False)
def bot_active(): return db["settings"].get("bot_active", True)

def register_user(user):
    if user is None:
        return
    if user.id not in db["users"]:
        db["users"][user.id] = {"username": user.username or "", "name": user.full_name or "",
                                "joined": datetime.now().isoformat(), "banned": False, "private_acked": []}
        save_db(db)
    elif "private_acked" not in db["users"][user.id]:
        db["users"][user.id]["private_acked"] = []; save_db(db)

async def check_channels(bot, uid):
    if not db["channels"]: return True, []
    acked = db["users"].get(uid, {}).get("private_acked", [])
    missing = []
    for ch in db["channels"]:
        try:
            m = await bot.get_chat_member(ch["id"], uid)
            if m.status in ("left", "kicked"): missing.append(ch)
        except Exception:
            if not (ch.get("type") == "private" and ch["id"] in acked): missing.append(ch)
    return len(missing) == 0, missing

# ══════════════════════════════════════════════════════
#   NODE.JS CHECK  (for RDX engine)
# ══════════════════════════════════════════════════════
def get_node_path():
    node = shutil.which("node") or shutil.which("nodejs")
    return node

def check_node_js():
    node = get_node_path()
    if node:
        logger.info(f"Node.js found -> {node}")
    else:
        logger.warning("Node.js NOT found - RDX engine will fall back to browser render.")
    return node

# ══════════════════════════════════════════════════════
#   KEYBOARDS
# ══════════════════════════════════════════════════════
def channels_inline_kb(missing):
    rows = []
    for ch in missing:
        rows.append([_ib(str(ch.get('name', 'Channel')), "channel",
                         url=ch.get("link", ""))])
    return InlineKeyboardMarkup(rows)

def joined_reply_kb():
    return ReplyKeyboardMarkup(
        [[_menu_button("𝗜'𝘃𝗲 𝗝𝗼𝗶𝗻𝗲𝗱 𝗔𝗹𝗹 𝗖𝗵𝗮𝗻𝗻𝗲𝗹𝘀", "success", "joined")]],
        resize_keyboard=True, one_time_keyboard=True
    )

def main_kb():
    return ReplyKeyboardMarkup(
        [[_menu_button("𝗛𝗧𝗠𝗟 𝗗𝗲𝗰𝗼𝗱𝗲𝗿", "primary", "decode"),
          _menu_button("𝗗𝗲𝘃𝗲𝗹𝗼𝗽𝗲𝗿", "success", "developer")]],
        resize_keyboard=True,
    )

def welcome_text(first_name):
    return (
        f"{_title('𝗛𝗧𝗠𝗟  𝗗𝗘𝗖𝗢𝗗𝗘𝗥')}\n\n"
        f"◆  𝒲𝑒𝓁𝒸𝑜𝓂𝑒, <b>{_esc(str(first_name or ''))}</b>\n\n"
        "𝚂𝚎𝚗𝚍 𝚊𝚗𝚢 𝚎𝚗𝚌𝚛𝚢𝚙𝚝𝚎𝚍 <b>.html</b> 𝚏𝚒𝚕𝚎,\n"
        "𝙸 𝚠𝚒𝚕𝚕 𝚍𝚎𝚌𝚘𝚍𝚎 𝚒𝚝 𝚒𝚗𝚜𝚝𝚊𝚗𝚝𝚕𝚢.\n\n"
        f"{_section('𝗘𝗡𝗚𝗜𝗡𝗘𝗦')}\n"
        f"{_pe('engine_phpkobo')} <b>phpkobo</b>  {_pe('engine_custom')} <b>HB ENC V1</b>  {_pe('engine_samrat_mc')} <b>SAMRAT MC</b>\n"
        f"{_pe('engine_base_777')} <b>BASE 777</b>  {_pe('engine_tms_cyber')} <b>TMS CYBER</b>  {_pe('engine_rdx')} <b>RDX v7.1</b>\n"
        f"{_pe('engine_server')} <b>Server</b>  {_pe('engine_habib_v2')} <b>HABIB V2</b>  {_pe('engine_shadow_vm')} <b>BM engine</b>\n"
        f"{_pe('engine_tdx')} <b>TDX</b>  {_pe('engine_bj_devs')} <b>BJ_Devs</b>  {_pe('engine_byte_xor')} <b>Byte XOR</b>\n"
        f"{_pe('engine_xor_b64')} <b>XOR+Base64</b>  {_pe('engine_gz_json')} <b>gz JSON</b>  {_pe('engine_bd_akash')} <b>BD AKASH</b>\n"
        f"{_pe('engine_html_codegen')} <b>CodeGen</b>  {_pe('engine_s_eto')} <b>s-eto</b>  {_pe('engine_eval_atob')} <b>Eval/atob</b>\n"
        f"{_pe('engine_eng_sayed')} <b>ENG SAYED</b>  {_pe('engine_cyberbothub')} <b>CyberBotHub</b>\n"
        f"{_pe('engine_dhiraj_decoder')} <b>Dhiraj_Decoder Engine</b> ╌ 𝗣𝗥𝗘𝗠𝗜𝗨𝗠\n"
        f"{_pe('engine_sterlight')} <b>STERLIGHT Engine</b> ╌ auto-detect\n"
        f"{_pe('engine_gx_shield')} <b>GX SHIELD Engine</b> ╌ auto-detect\n"
        f"{_pe('engine_hhp_decoder')} <b>HHP DECODER</b> ╌ auto-detect\n"
        f"{_pe('engine_obfusecure')} <b>OBFUSECURE Engine</b> ╌ auto-detect\n"
        f"{_pe('engine_codegen_plus')} <b>CodeGen+ Engine</b> ╌ auto-detect\n"
        f"{_pe('engine_seo_checker')} <b>SEO CHECKER Engine</b> ╌ auto-detect\n"
        f"{_pe('engine_zhh')} <b>ZHH Engine</b> ╌ auto-detect\n\n"
        f"{RULE}\n"
        "➤  𝚄𝚜𝚎 𝚝𝚑𝚎 𝚖𝚎𝚗𝚞 𝚋𝚎𝚕𝚘𝚠 𝚝𝚘 𝚜𝚝𝚊𝚛𝚝"
    )

async def send_welcome(bot, chat_id, first_name):
    await _send_banner(bot, chat_id, "welcome", welcome_text(first_name),
                       reply_markup=main_kb())

def join_text(missing, note=None):
    n = len(missing)
    head = note or "𝙹𝚘𝚒𝚗 𝚝𝚑𝚎 𝚌𝚑𝚊𝚗𝚗𝚎𝚕(𝚜) 𝚋𝚎𝚕𝚘𝚠 𝚝𝚘 𝚞𝚜𝚎 𝚝𝚑𝚒𝚜 𝚋𝚘𝚝."
    return (
        f"{_title('𝗝𝗢𝗜𝗡  𝗢𝗨𝗥  𝗖𝗛𝗔𝗡𝗡𝗘𝗟𝗦', '⛨')}\n\n"
        f"◆  {head}\n\n"
        f"⬢  𝗖𝗵𝗮𝗻𝗻𝗲𝗹𝘀 𝘁𝗼 𝗷𝗼𝗶𝗻  ╌  <b>{_digits(n)}</b>\n\n"
        "➤  𝚃𝚊𝚙 𝚊 𝚌𝚑𝚊𝚗𝚗𝚎𝚕 𝚝𝚘 𝚓𝚘𝚒𝚗, 𝚝𝚑𝚎𝚗 𝚙𝚛𝚎𝚜𝚜\n"
        "✓  𝚝𝚑𝚎 𝚋𝚞𝚝𝚝𝚘𝚗 𝚋𝚎𝚕𝚘𝚠 𝚝𝚘 𝚌𝚘𝚗𝚝𝚒𝚗𝚞𝚎."
    )

async def send_force_join(bot, chat_id, missing, note=None):
    await _send_banner(bot, chat_id, "join", join_text(missing, note),
                       reply_markup=channels_inline_kb(missing))
    await _send_html(bot, chat_id, "➤  𝙰𝚏𝚝𝚎𝚛 𝚓𝚘𝚒𝚗𝚒𝚗𝚐, 𝚙𝚛𝚎𝚜𝚜 𝚋𝚎𝚕𝚘𝚠 𝚝𝚘 𝚌𝚘𝚗𝚝𝚒𝚗𝚞𝚎.",
                     reply_markup=joined_reply_kb())

def ban_text(uid):
    return (
        f"{_title('𝗔𝗖𝗖𝗘𝗦𝗦  𝗗𝗘𝗡𝗜𝗘𝗗', '⛨')}\n\n"
        "✕  𝚈𝚘𝚞 𝚑𝚊𝚟𝚎 𝚋𝚎𝚎𝚗 <b>banned</b> 𝚏𝚛𝚘𝚖 𝚝𝚑𝚒𝚜 𝚋𝚘𝚝.\n\n"
        f"◈  𝗬𝗼𝘂𝗿 𝗜𝗗  ╌  <code>{uid}</code>\n"
        f"♛  𝗢𝘄𝗻𝗲𝗿    ╌  @{_esc(OWNER_USERNAME)}\n\n"
        f"{RULE}\n"
        "➤  𝙲𝚘𝚗𝚝𝚊𝚌𝚝 𝚝𝚑𝚎 𝙾𝚠𝚗𝚎𝚛 𝚠𝚒𝚝𝚑 𝚢𝚘𝚞𝚛 𝙸𝙳."
    )

# Screenshot/render timeouts: generous ceiling (slow pages/fonts on the
# paid VPS) but a preview failure must NEVER fail a successful decode.
SCREENSHOT_TIMEOUT_MS = 90000
PAGE_TIMEOUT_MS = 90000
FONT_WAIT_MS = 4000

async def _wait_fonts_capped(page):
    """Wait for webfonts, but never stall on them (font loading was the
    30s screenshot timeout in the wild)."""
    try:
        await page.evaluate(
            """(ms) => Promise.race([
                 document.fonts ? document.fonts.ready : Promise.resolve(),
                 new Promise(r => setTimeout(r, ms))])""",
            FONT_WAIT_MS)
    except Exception:
        pass

async def _page_screenshot(page):
    """Capture a Telegram-safe JPEG preview.

    Playwright's page.screenshot() internally waits for webfonts before
    capturing — that internal wait is NOT capped by our fonts race and
    was the real "waiting for fonts to load..." timeout. CDP
    Page.captureScreenshot captures the current surface directly with no
    font wait. Clip is capped (1280 x max 1800) so tall decoded pages
    cannot produce oversized photos Telegram rejects; no full_page.
    """
    await _wait_fonts_capped(page)
    try:
        height = await page.evaluate(
            "() => Math.max(document.documentElement.scrollHeight,"
            " document.body ? document.body.scrollHeight : 0,"
            " window.innerHeight)")
        height = max(800, min(int(height or 800), 1800))
        session = await page.context.new_cdp_session(page)
        try:
            result = await asyncio.wait_for(
                session.send("Page.captureScreenshot", {
                    "format": "jpeg",
                    "quality": 80,
                    "clip": {"x": 0, "y": 0, "width": 1280,
                             "height": height, "scale": 1},
                    "captureBeyondViewport": True,
                    "fromSurface": True,
                }),
                timeout=30)
        finally:
            try:
                await session.detach()
            except Exception:
                pass
        data = base64.b64decode(result["data"])
        if not data:
            raise ValueError("empty screenshot data")
        logger.info(f"SCREENSHOT_OK bytes={len(data)}")
        return data
    except Exception as cdp_e:
        logger.warning(
            f"SCREENSHOT_FAILED stage=capture type=cdp reason={cdp_e}")
        data = await page.screenshot(
            full_page=False, type="jpeg", quality=80,
            timeout=30000, animations="disabled")
        logger.info(f"SCREENSHOT_OK bytes={len(data)}")
        return data

async def render_html(path):
    """Server engine: render is the decode mechanism, so a render failure
    is a real decode failure — but the screenshot is only a preview, so
    its failure returns screenshot=None instead of raising."""
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-setuid-sandbox"])
        try:
            context = await browser.new_context(viewport={"width": 1280, "height": 800})
            page    = await context.new_page()
            # domcontentloaded, not networkidle: ads/fonts/trackers can keep
            # the network busy forever and stall the decode.
            await page.goto(f"file://{os.path.abspath(path)}",
                            wait_until="domcontentloaded", timeout=PAGE_TIMEOUT_MS)
            try:
                await page.wait_for_load_state("load", timeout=5000)
            except Exception:
                pass
            await asyncio.sleep(2)
            html = await page.evaluate("() => document.documentElement.outerHTML")
            try:
                screenshot = await _page_screenshot(page)
            except Exception as e:
                logger.warning(
                    f"SCREENSHOT_FAILED stage=capture type=render "
                    f"reason={e}")
                screenshot = None
        finally:
            await browser.close()
    return html, screenshot

async def take_screenshot(html_path):
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-setuid-sandbox"])
        try:
            context = await browser.new_context(viewport={"width": 1280, "height": 800})

            # A decoded file may still contain third-party scripts or an embedded
            # redirect.  Screenshots must render the decoded artifact only; they
            # must never turn a successful decode into another server render.
            async def block_external(route):
                # Allow stylesheet/font/image so the preview looks like the
                # real page; abort only script/document/websocket so a
                # decoded file can never execute or redirect the preview.
                url = route.request.url.lower()
                if (url.startswith(("http://", "https://", "ws://", "wss://"))
                        and route.request.resource_type
                        in ("script", "document", "websocket")):
                    await route.abort()
                else:
                    await route.continue_()

            await context.route("**/*", block_external)
            page = await context.new_page()
            await page.goto(
                f"file://{os.path.abspath(html_path)}",
                wait_until="domcontentloaded",
                timeout=PAGE_TIMEOUT_MS,
            )
            await asyncio.sleep(1)
            screenshot = await _page_screenshot(page)
        finally:
            await browser.close()
    return screenshot

async def _safe_screenshot(html_path):
    """Preview screenshot that can never fail a successful decode."""
    try:
        return await take_screenshot(html_path)
    except Exception as e:
        logger.warning(
            f"SCREENSHOT_FAILED stage=capture type=preview reason={e}")
        return None

# ══════════════════════════════════════════════════════
#   PHPKOBO ENGINE  (unchanged logic)
# ══════════════════════════════════════════════════════
def _js_unescape(s):
    s = s.replace('\n', '\\n')
    s = re.sub(r'\\x([0-9a-fA-F]{2})', lambda m: chr(int(m.group(1), 16)), s)
    s = re.sub(r'\\u([0-9a-fA-F]{4})', lambda m: chr(int(m.group(1), 16)), s)
    s = s.replace('\\n', '\n').replace('\\t', '\t').replace('\\r', '\r')
    s = s.replace('\\"', '"').replace("\\'", "'").replace('\\\\', '\\')
    return s

def detect_phpkobo(html):
    if detect_gz_json(html) or detect_bj_devs(html) or detect_tdx(html) \
            or detect_habib_v2(html) or detect_shadow_vm(html):
        return False
    # Do not inspect only the first script: phpkobo wrappers are often
    # preceded by a small bootstrap/config block.  Require both the dynamic
    # Function constructor and its characteristic _Srkpv/B payload marker.
    for sm in re.finditer(r'<script[^>]*>([\s\S]*?)<\/script>', html, re.IGNORECASE):
        sc = sm.group(1)
        has_function = re.search(r'\bFunction\s*\(\s*["\']', sc) is not None
        has_payload = re.search(r'_Srkpv\s*=|\bB[0-9A-Za-z\\]{8,}', sc) is not None
        if has_function and has_payload:
            return True
    return False

def decode_phpkobo(html):
    sm = re.search(r'<script[^>]*>([\s\S]*?)<\/script>', html, re.IGNORECASE)
    if not sm: raise ValueError("No <script> tag found")
    sc = sm.group(1).lstrip(';').strip()
    if 'Function("' in sc:
        inner = sc[sc.index('Function("')+10 : sc.rindex('")()')  ]
    elif "Function('" in sc:
        inner = sc[sc.index("Function('")+10 : sc.rindex("')()")  ]
    else: raise ValueError("phpkobo wrapper not found")
    code = _js_unescape(inner)
    p    = code.find('_Srkpv=')
    if p < 0: raise ValueError("_Srkpv not found")
    qs    = code.index('"', p+7)+1
    qe    = code.index('";', qs)
    srkpv = code[qs:qe].rstrip('\\').rstrip('"')
    bi    = srkpv.find('B')
    if bi < 0: raise ValueError("B marker not found")
    sp    = srkpv[bi+1:].rstrip('\\').rstrip('"')
    if len(sp) < 8: raise ValueError("Payload too short")
    hdr   = sp[-8:]; step = int(hdr[4:6],16); start = int(hdr[6:8],16); sp = sp[:-8]
    sp    = re.sub(r'[Xx]','e', re.sub(r'[Yy]','a', re.sub(r'[Zz]','c', sp)))
    sp    = re.sub(r'[^0-9a-fA-F]','0', sp)
    pairs = re.findall(r'.{2}', sp)
    if not pairs: raise ValueError("No hex pairs")
    W = [0]*256; j = start
    for i in range(256): W[j] = i; j = (j+step)%256
    bv = [(int(px,16)-W[i%256]+256)%256 for i,px in enumerate(pairs)]
    r  = bytes(bv).decode('utf-8', errors='replace')
    if len(r) < 30: raise ValueError("Result too short")
    return r

# ══════════════════════════════════════════════════════
#   HB ENC V1 ENGINE  (symbol map + Base64 + rolling XOR)
# ══════════════════════════════════════════════════════
def detect_custom_cipher(html: str) -> bool:
    """Detect the HB ENC V1 CIPHER_PAYLOAD wrapper without executing its JS."""
    signature = (
        "CIPHER_PAYLOAD" in html
        or (re.search(r'const\s+_0x(?:emj|data|seed)\b', html) is not None
            and re.search(r'(?:window\.)?atob\s*\(', html) is not None
            and re.search(r'new\s+(?:Uint8Array|TextDecoder)', html) is not None)
    )
    return bool(signature and re.search(r'document\s*\.\s*write\s*\(', html, re.I))


def _decode_custom_xor_wrapper(script_body: str):
    """Decode one nested var _k/var _b rolling-XOR wrapper, if present."""
    m = re.search(
        r'var\s+_k\s*=\s*(\d+)\s*,\s*_b\s*=\s*\[([0-9,\s]+)\]',
        script_body,
    )
    if not m:
        return None
    inc_m = re.search(r'_k\s*=\s*\(_k\s*\+\s*(\d+)\)\s*&\s*255', script_body[m.end():])
    if not inc_m:
        raise ValueError("HB ENC V1 XOR increment not found")
    key, increment = int(m.group(1)), int(inc_m.group(1))
    values = [int(x) for x in m.group(2).split(',') if x.strip()]
    out = bytearray(len(values))
    current = key
    for i, value in enumerate(values):
        out[i] = value ^ current
        current = (current + increment) & 0xff
    return bytes(out).decode('utf-8', errors='replace')


def _clean_custom_nested_scripts(html: str) -> str:
    """Replace nested encrypted CSS/JS script wrappers with clean assets."""
    script_rx = re.compile(r'<script([^>]*)>([\s\S]*?)</script>', re.IGNORECASE)

    def replace_script(match):
        attrs, body = match.group(1), match.group(2)
        decoded = body
        changed = False
        for _ in range(8):
            next_layer = _decode_custom_xor_wrapper(decoded)
            if next_layer is None:
                break
            decoded = next_layer
            changed = True
        if not changed:
            return match.group(0)
        # The sample uses one encrypted CSS block and one application JS
        # block.  Preserve each as the correct executable asset type.
        looks_css = bool(re.search(
            r'(?:^|\s)(?:\*\s*,|\*\s*::(?:before|after)|[:.#][\w-]+|@(?:media|keyframes)|:root)\s*\{',
            decoded,
        ))
        if looks_css and not re.search(r'^\s*(?:\(?\s*function\b|const\b|let\b|var\b)', decoded):
            return f"<style>\n{decoded}\n</style>"
        return f"<script{attrs}>\n{decoded}\n</script>"

    return script_rx.sub(replace_script, html)


def decode_custom_cipher(html: str) -> str:
    """Decode HB ENC V1 CIPHER_PAYLOAD statically and fully clean nested layers."""
    emj_match = re.search(r'const\s+_0xemj\s*=\s*(\[[\s\S]*?\]);', html)
    data_match = re.search(r'const\s+_0xdata\s*=\s*("(?:\\.|[^"\\])*")\s*;', html)
    seed_match = re.search(r'const\s+_0xseed\s*=\s*(\d+)\s*;', html)
    if not (emj_match and data_match and seed_match):
        raise ValueError("HB ENC V1 constants not found")

    symbols = json.loads(emj_match.group(1))
    data = json.loads(data_match.group(1))
    seed = int(seed_match.group(1))
    std = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    if len(symbols) != len(std):
        raise ValueError("Invalid HB ENC V1 symbol table")
    char_map = dict(zip(symbols, std))
    char_map["•"] = "="
    encoded = "".join(char_map.get(ch, ch) for ch in data)
    encoded += "=" * ((4 - len(encoded) % 4) % 4)
    try:
        binary = base64.b64decode(encoded, validate=True)
    except Exception as exc:
        raise ValueError(f"HB ENC V1 Base64 reconstruction failed: {exc}") from exc

    decoded_bytes = bytearray(len(binary))
    current = seed
    for i, value in enumerate(binary):
        decoded_bytes[i] = value ^ current
        current = (current + 31) & 0xff
    decoded = bytes(decoded_bytes).decode('utf-8', errors='replace')
    if len(decoded) < 100 or not re.search(r'<(?:!doctype\s+html|html\b|body\b)', decoded, re.I):
        raise ValueError("HB ENC V1 result is not valid HTML")

    decoded = _clean_custom_nested_scripts(decoded)
    # Remove only the custom protection branding/comments; keep application
    # comments and all HTML/CSS/JS content intact.
    decoded = re.sub(r'<!--\s*CIPHER_PAYLOAD:[\s\S]*?-->', '', decoded, flags=re.I)
    decoded = re.sub(r'\n{3,}', '\n\n', decoded).strip() + '\n'
    return decoded

# ══════════════════════════════════════════════════════
#   SAMRAT MC ENGINE  (static multi-stage XOR/KDF decoder)
# ══════════════════════════════════════════════════════
def detect_samrat_mc(html: str) -> bool:
    """Identify the SAMRAT MC wrapper from its distinctive static constants."""
    return all(re.search(pattern, html, re.I) for pattern in (
        r'const\s+MASTER\s*=\s*new\s+Uint8Array\s*\(',
        r'const\s+RAW_BLOBS\s*=',
        r'const\s+KDF_ITER\s*=',
        r'const\s+MAGIC\s*=\s*["\']POLY_45L_',
    ))


def _samrat_js_string(html: str, name: str) -> str:
    match = re.search(r'const\s+' + re.escape(name) + r'\s*=\s*("(?:\\.|[^"\\])*")\s*;', html)
    if not match:
        raise ValueError(f"SAMRAT MC constant {name} not found")
    return json.loads(match.group(1))


def _samrat_hash_string(value: str, length: int) -> bytes:
    """Mirror the wrapper's JS charCodeAt/Math.imul hash using UTF-16 units."""
    encoded = value.encode("utf-16-le", errors="surrogatepass")
    h1, h2 = 0x811C9DC5, 0x01000193
    for pos in range(0, len(encoded), 2):
        char = encoded[pos] | (encoded[pos + 1] << 8)
        h1 = ((h1 ^ char) * 0x01000193) & 0xFFFFFFFF
        h2 = ((h2 ^ char) * 0x85EBCA6B) & 0xFFFFFFFF
    return bytes(((h1 >> ((j % 4) * 8)) ^ (h2 >> ((j % 4) * 8)) ^ (j * 37)) & 0xFF
                 for j in range(length))


def _samrat_kdf(master: bytes, seed: bytes, iterations: int) -> bytes:
    state = bytearray(64)
    state[:32] = master[:32]
    state[32:64] = seed[:32]
    hashes = [0x811C9DC5, 0x01000193, 0xDEADBEEF, 0xCAFEBABE]
    multipliers = [0x01000193, 0x85EBCA6B, 0xC2B2AE35, 0x27D4EB2F]
    for round_no in range(iterations):
        for j in range(64):
            x = state[(j + round_no) % 64] ^ (round_no & 0xFF)
            hashes[0] = ((hashes[0] ^ x) * multipliers[0]) & 0xFFFFFFFF
            hashes[1] = ((hashes[1] ^ (x + 1)) * multipliers[1]) & 0xFFFFFFFF
            hashes[2] = ((hashes[2] ^ (x + 2)) * multipliers[2]) & 0xFFFFFFFF
            hashes[3] = ((hashes[3] ^ (x + 3)) * multipliers[3]) & 0xFFFFFFFF
    return bytes(((hashes[i % 4] >> ((i % 4) * 8)) ^ (i * 37) ^ (hashes[0] & 0xFF)) & 0xFF
                 for i in range(32))


def _samrat_derive_key(key: bytes, layer: int) -> bytes:
    return bytes(key[(j + layer) % len(key)] ^ ((layer * 17 + j * 29 + 11) & 0xFF)
                 for j in range(len(key)))


def _samrat_decrypt_blob(blob: str, key: bytes, layers: int) -> str:
    data = base64.b64decode(blob + "=" * ((4 - len(blob) % 4) % 4), validate=True)
    for layer in range(layers, 0, -1):
        layer_key = _samrat_derive_key(key, layer)
        data = bytes(value ^ layer_key[i % len(layer_key)] ^ ((i * 31 + 7) & 0xFF)
                     for i, value in enumerate(data))
    return data.decode("utf-8", errors="strict")


def _remove_samrat_owner_banner(html: str) -> str:
    """Strip only the wrapper's injected owner banner, retaining page content."""
    start = re.search(r'<div\b(?=[^>]*\bid\s*=\s*["\']__OWNER_HEADER__["\'])[^>]*>', html, re.I)
    if not start:
        return html
    depth = 1
    tags = re.compile(r'<div\b[^>]*>|</div\s*>', re.I)
    for tag in tags.finditer(html, start.end()):
        if tag.group(0).startswith("</"):
            depth -= 1
        elif not tag.group(0).rstrip().endswith("/>"):
            depth += 1
        if depth == 0:
            return html[:start.start()] + html[tag.end():]
    return html


def decode_samrat_mc(html: str) -> str:
    """Decode SAMRAT MC layers as data; never evaluate the input's JavaScript."""
    if not detect_samrat_mc(html):
        raise ValueError("SAMRAT MC wrapper not found")
    master_match = re.search(r'const\s+MASTER\s*=\s*new\s+Uint8Array\s*\(\s*(\[[\d,\s]+\])\s*\)', html, re.I)
    blobs_match = re.search(r'const\s+RAW_BLOBS\s*=\s*', html, re.I)
    if not master_match or not blobs_match:
        raise ValueError("SAMRAT MC key or payload not found")
    master = bytes(json.loads(master_match.group(1)))
    blobs, _ = json.JSONDecoder().raw_decode(html[blobs_match.end():])
    inner = int(re.search(r'const\s+INNER\s*=\s*(\d+)', html, re.I).group(1))
    stages = int(re.search(r'const\s+STAGES\s*=\s*(\d+)', html, re.I).group(1))
    iterations = int(re.search(r'const\s+KDF_ITER\s*=\s*(\d+)', html, re.I).group(1))
    magic = _samrat_js_string(html, "MAGIC")
    owner = _samrat_js_string(html, "OWNER")
    hash_parts = "".join(_samrat_js_string(html, name) for name in ("H1", "H2", "H3"))
    key = _samrat_kdf(master, _samrat_hash_string(owner + hash_parts, 32), iterations)

    if len(blobs) < stages:
        raise ValueError("SAMRAT MC payload has fewer stages than declared")
    code = None
    for index in range(stages):
        plaintext = _samrat_decrypt_blob(blobs[index][::-1], key, inner)
        if not plaintext.startswith(magic):
            raise ValueError(f"SAMRAT MC integrity marker failed at stage {index + 1}")
        packet = json.loads(plaintext[len(magic):])
        if packet.get("final"):
            code = packet.get("code")
            break
        seed = bytes(packet["seed"])
        key = _samrat_kdf(master, seed, iterations)
    if not isinstance(code, str) or not re.search(r'<(?:!doctype\s+html|html\b|body\b)', code, re.I):
        raise ValueError("SAMRAT MC final stage did not contain HTML")
    return re.sub(r'\n{3,}', '\n\n', _remove_samrat_owner_banner(code)).strip() + '\n'


# ══════════════════════════════════════════════════════
#   BASE 777 ENGINE  (static Base64 HTML wrapper)
# ══════════════════════════════════════════════════════
def detect_base_777(html: str) -> bool:
    """Detect BASE 777's encoded HTML wrapper without running its JavaScript."""
    return bool(
        re.search(r'var\s+encoded\s*=\s*"(?:\\.|[^"\\])*"\s*;', html)
        and re.search(r'atob\s*\(\s*encoded\s*\)', html, re.I)
        and re.search(r'document\s*\.\s*write\s*\(\s*html\s*\)', html, re.I)
        and re.search(r'new\s+TextDecoder\s*\(', html, re.I)
    )


def decode_base_777(html: str) -> str:
    """Recover BASE 777 HTML from Base64 data; never execute the wrapper JS."""
    if not detect_base_777(html):
        raise ValueError("BASE 777 wrapper not found")
    match = re.search(r'var\s+encoded\s*=\s*("(?:\\.|[^"\\])*")\s*;', html)
    if not match:
        raise ValueError("BASE 777 encoded payload not found")
    encoded = json.loads(match.group(1))
    try:
        decoded = base64.b64decode(encoded, validate=True).decode("utf-8", errors="strict")
    except Exception as exc:
        raise ValueError(f"BASE 777 Base64 payload is invalid: {exc}") from exc
    if len(decoded) < 100 or not re.search(r'<(?:!doctype\s+html|html\b|body\b)', decoded, re.I):
        raise ValueError("BASE 777 payload did not contain HTML")
    return decoded.strip() + "\n"


# ══════════════════════════════════════════════════════
#   TMS CYBER ENGINE  (old 7-layer + TMS9X/TALHA 9X +
#   TALHA 9X PREMIUM SECURITY EDITION; one engine for
#   all versions; static, no JS execution)
# ══════════════════════════════════════════════════════
def _detect_tms_cyber_old(html: str) -> bool:
    """Identify the old TMS CYBER seven-layer symbol-mapped wrapper."""
    return all(re.search(pattern, html, re.I) for pattern in (
        r'const\s+_0xstd\s*=',
        r'const\s+_0xemj\s*=\s*\[',
        r'const\s+_0xdata\s*=',
        r'const\s+_0xseed\s*=\s*\d+',
        r'const\s+_0xstep\s*=\s*\d+',
        r'const\s+_0xshift\s*=\s*\d+',
        r'document\s*\.\s*write\s*\(\s*_0xdecoded\s*\)',
    ))


def _tms9x_suffix(html: str):
    """Return the randomized variable suffix of a TMS9X wrapper, or None.

    New variant (TALHA SAIF 9X / @TMS9XEncryptBot) randomizes every
    _0x name with one shared suffix, stores the payload as a chunk
    array joined with .join(''), and uses seedA/seedB + a multi-byte
    key instead of the old seed/step/shift constants.
    """
    if not any(marker in html for marker in (
            "@TMS9XEncryptBot", "TMS9X_CREDIT_GUARD", "__mahde_loader")):
        return None
    match = re.search(r'const\s+_0xstd([A-Za-z0-9]+)\s*=', html)
    if not match:
        return None
    suffix = re.escape(match.group(1))
    if all(re.search(pattern, html) for pattern in (
            r'const\s+_0xemj' + suffix + r'\s*=\s*\[',
            r'const\s+_0xdata' + suffix + r'\s*=\s*\[',
            r'\]\s*\.join\s*\(',
            r'const\s+_0xseedA' + suffix + r'\s*=\s*\d+',
            r'const\s+_0xseedB' + suffix + r'\s*=\s*\d+',
            r'const\s+_0xkey' + suffix + r'\s*=\s*\[',
    )):
        return match.group(1)
    return None


def detect_tms_cyber(html: str) -> bool:
    """One TMS CYBER engine: old, TMS9X and TALHA 9X Premium versions."""
    return (_detect_tms_cyber_old(html)
            or _tms9x_suffix(html) is not None
            or _tms_premium_parts(html) is not None)


def _decode_tms_cyber_old(html: str) -> str:
    """Decode old TMS CYBER as bytes/strings only; never execute its JS."""
    if not _detect_tms_cyber_old(html):
        raise ValueError("TMS CYBER wrapper not found")
    symbols_match = re.search(r'const\s+_0xemj\s*=\s*(\[[\s\S]*?\])\s*;', html)
    data_match = re.search(r'const\s+_0xdata\s*=\s*("(?:\\.|[^"\\])*")\s*;', html)
    if not (symbols_match and data_match):
        raise ValueError("TMS CYBER symbol table or payload not found")

    symbols = json.loads(symbols_match.group(1))
    data = json.loads(data_match.group(1))
    std_match = re.search(r'const\s+_0xstd\s*=\s*("(?:\\.|[^"\\])*")\s*;', html)
    if not std_match:
        raise ValueError("TMS CYBER Base64 alphabet not found")
    standard = json.loads(std_match.group(1))
    if len(symbols) != len(standard):
        raise ValueError("Invalid TMS CYBER symbol table")

    symbol_map = dict(zip(symbols, standard))
    symbol_map["•"] = "="
    reversed_base64 = "".join(symbol_map.get(char, char) for char in data)
    encoded = reversed_base64[::-1]
    try:
        binary = base64.b64decode(encoded, validate=True)
    except Exception as exc:
        raise ValueError(f"TMS CYBER Base64 reconstruction failed: {exc}") from exc

    def constant(name):
        match = re.search(r'const\s+' + re.escape(name) + r'\s*=\s*(\d+)\s*;', html)
        if not match:
            raise ValueError(f"TMS CYBER constant {name} not found")
        return int(match.group(1))

    current = constant("_0xseed") & 0xFF
    step = constant("_0xstep") & 0xFF
    shift = constant("_0xshift")
    output = bytearray(len(binary))
    for i, value in enumerate(binary):
        output[i] = ((value ^ current) - shift + 256) & 0xFF
        current = (current + step) & 0xFF
    try:
        decoded = output.decode("utf-8", errors="strict")
    except UnicodeDecodeError as exc:
        raise ValueError(f"TMS CYBER output is not UTF-8: {exc}") from exc
    if len(decoded) < 100 or not re.search(r'<(?:!doctype\s+html|html\b|body\b)', decoded, re.I):
        raise ValueError("TMS CYBER result did not contain valid HTML")
    return decoded.strip() + "\n"


_TMS9X_WRAP_RX = re.compile(
    r'var _k=(\d+),_b=\[([\d,\s]+)\][\s\S]*?\(_k\+(\d+)\)&255')


def _tms9x_unwrap_byte_array(body: str):
    """Statically undo one inner var _k/_b rolling-XOR eval wrapper."""
    match = _TMS9X_WRAP_RX.search(body)
    if not match:
        return None
    numbers = [int(x) for x in match.group(2).split(",") if x.strip()]
    if not numbers or len(numbers) > 4_000_000:
        return None
    current = int(match.group(1)) & 0xFF
    increment = int(match.group(3)) & 0xFF
    output = bytearray(len(numbers))
    for i, value in enumerate(numbers):
        output[i] = (value & 0xFF) ^ current
        current = (current + increment) & 0xFF
    try:
        return output.decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        return None


def _tms9x_resolve_wrapper(body: str, depth: int = 0):
    """Classify an inner wrapper: ('style', css) / ('js', code) / ('remove', '')."""
    decoded = _tms9x_unwrap_byte_array(body)
    if decoded is None:
        return None
    if "createElement('style')" in decoded or 'createElement("style")' in decoded:
        css = _tms9x_unwrap_byte_array(decoded)
        return ("style", css) if css is not None else None
    if _TMS9X_WRAP_RX.search(decoded) and depth < 5:
        return _tms9x_resolve_wrapper(decoded, depth + 1)
    if ("contextmenu" in decoded and "preventDefault" in decoded
            and ("copy" in decoded or "console.clear" in decoded)):
        return ("remove", "")  # anti-copy / console-clear protection script
    return ("js", decoded)


def _tms9x_clean_inner(decoded: str) -> str:
    """Unwrap inner byte-array scripts; drop watermark + anti-copy."""
    def replace(match):
        attrs, body = match.group(1), match.group(2)
        if "src=" in attrs:
            return match.group(0)
        resolved = _tms9x_resolve_wrapper(body)
        if resolved is None:
            # Premium edition appends a plain (unwrapped) anti-copy /
            # console-clear script after </html>; drop only that shape.
            if (len(body) < 3000 and "contextmenu" in body
                    and "preventDefault" in body
                    and "console.clear" in body and "copy" in body):
                return ""
            return match.group(0)
        kind, content = resolved
        if kind == "remove":
            return ""
        if kind == "style":
            return "<style>\n" + content.strip() + "\n</style>"
        return "<script" + attrs + ">\n" + content.strip() + "\n</script>"

    cleaned = re.sub(r'<script\b([^>]*)>([\s\S]*?)</script>', replace,
                     decoded, flags=re.I)
    cleaned = re.sub(r'<div[^>]*data-mahde[^>]*>[\s\S]*?</div>', "",
                     cleaned, flags=re.I)
    return cleaned


def _decode_tms9x(html: str) -> str:
    """Decode the new TMS9X/TALHA 9X variant statically (no JS execution)."""
    suffix = _tms9x_suffix(html)
    if suffix is None:
        raise ValueError("TMS9X wrapper not found")
    esc = re.escape(suffix)

    std_match = re.search(
        r'const\s+_0xstd' + esc + r'\s*=\s*("(?:\\.|[^"\\])*")\s*;', html)
    symbols_match = re.search(
        r'const\s+_0xemj' + esc + r'\s*=\s*(\[[\s\S]*?\])\s*;', html)
    data_match = re.search(
        r'const\s+_0xdata' + esc + r'\s*=\s*(\[[\s\S]*?\])\s*\.join\s*\(', html)
    key_match = re.search(
        r'const\s+_0xkey' + esc + r'\s*=\s*(\[[^\]]*\])\s*;', html)
    if not (std_match and symbols_match and data_match and key_match):
        raise ValueError("TMS9X symbol table, payload or key not found")

    standard = json.loads(std_match.group(1))
    symbols = json.loads(symbols_match.group(1))
    chunks = json.loads(data_match.group(1))
    key = json.loads(key_match.group(1))
    if (len(symbols) != len(standard) or not key
            or not all(isinstance(c, str) for c in chunks)
            or not all(isinstance(k, int) for k in key)):
        raise ValueError("Invalid TMS9X symbol table, payload or key")
    data = "".join(chunks)
    if len(data) > 24_000_000:
        raise ValueError("TMS9X payload too large")

    def constant(name):
        match = re.search(r'const\s+' + name + esc + r'\s*=\s*(\d+)\s*;', html)
        if not match:
            raise ValueError(f"TMS9X constant {name} not found")
        return int(match.group(1)) & 0xFF

    def increment(name, default):
        match = re.search(
            r'_0xcurr' + name + esc + r'\s*\+\s*(\d+)\)\s*&\s*0xFF', html)
        return (int(match.group(1)) & 0xFF) if match else default

    symbol_map = dict(zip(symbols, standard))
    symbol_map["•"] = "="
    encoded = "".join(symbol_map.get(char, char) for char in data)
    try:
        binary = base64.b64decode(encoded, validate=True)
    except Exception as exc:
        raise ValueError(f"TMS9X Base64 reconstruction failed: {exc}") from exc
    if len(binary) > 18_000_000:
        raise ValueError("TMS9X payload too large")

    # Layer 2 undo: rolling XOR with seedB; then undo byte reversal.
    stage = bytearray(len(binary))
    current, step_b = constant("_0xseedB"), increment("B", 53)
    for i, value in enumerate(binary):
        stage[i] = value ^ current
        current = (current + step_b) & 0xFF
    unreversed = stage[::-1]
    # Layer 1 undo: rolling XOR with seedA.
    output = bytearray(len(unreversed))
    current, step_a = constant("_0xseedA"), increment("A", 31)
    for i, value in enumerate(unreversed):
        output[i] = value ^ current
        current = (current + step_a) & 0xFF
    # Layer 0 undo: repeating multi-byte key + position mix.
    for i in range(len(output)):
        output[i] ^= (key[i % len(key)] & 0xFF) ^ (i & 255)
    try:
        decoded = output.decode("utf-8", errors="strict")
    except UnicodeDecodeError as exc:
        raise ValueError(f"TMS9X output is not UTF-8: {exc}") from exc

    decoded = _tms9x_clean_inner(decoded)
    if len(decoded) < 100 or not re.search(
            r'<(?:!doctype\s+html|html\b|body\b)', decoded, re.I):
        raise ValueError("TMS9X result did not contain valid HTML")
    return decoded.strip() + "\n"


def _tms_premium_arrays(html: str):
    """Yield JSON-parsed `var name = [...]` arrays from the loader."""
    for match in re.finditer(
            r'\b(?:var|let|const)\s+[A-Za-z_$][\w$]*\s*=\s*\[', html):
        start = match.end() - 1
        depth, in_str, esc = 0, False, False
        for pos in range(start, min(len(html), start + 24_000_000)):
            char = html[pos]
            if in_str:
                if esc:
                    esc = False
                elif char == "\\":
                    esc = True
                elif char == '"':
                    in_str = False
            elif char == '"':
                in_str = True
            elif char == "[":
                depth += 1
            elif char == "]":
                depth -= 1
                if depth == 0:
                    try:
                        value = json.loads(html[start:pos + 1])
                    except Exception:
                        value = None
                    if isinstance(value, list) and value:
                        yield value
                    break


def _tms_premium_parts(html: str):
    """Candidate parts of a TALHA 9X PREMIUM SECURITY EDITION file.

    Upgraded variant: no symbol table; the page is raw-DEFLATE
    compressed, sealed with ChaCha20-Poly1305 (credit banner as AAD),
    split into shuffled Base64 chunks, with the 32-byte key and
    12-byte nonce split into XOR/rotate/reverse shares. Variable
    names are randomized, so parts are classified by shape and the
    Poly1305 tag picks the right combination. Returns None unless
    the credit-guard markers, the ChaCha constants and at least one
    candidate of every part are present (quoted markers alone do
    not route here).
    """
    if not ("TMS9X_CREDIT_GUARD" in html and "__mahde_loader" in html
            and "0x61707865" in html and "0x3320646e" in html):
        return None
    keys, nonces, chunks, orders = [], [], [], []
    for value in _tms_premium_arrays(html):
        if (len(value) >= 2 and all(
                isinstance(s, list) and len(s) == 4
                and isinstance(s[0], str)
                and all(isinstance(x, int) for x in s[1:])
                and 0 <= s[1] <= 255 and 0 <= s[2] < 32
                and s[3] in (0, 1) for s in value)):
            try:
                if all(len(base64.b64decode(s[0], validate=True)) == 32
                       for s in value):
                    keys.append(value)
                    continue
            except Exception:
                pass
        if all(isinstance(s, list) and len(s) == 2
               and isinstance(s[0], str) and isinstance(s[1], int)
               and 0 <= s[1] <= 255 for s in value):
            try:
                if sum(len(base64.b64decode(s[0], validate=True))
                       for s in value) == 12:
                    nonces.append(value)
                    continue
            except Exception:
                pass
        if all(isinstance(x, int) and not isinstance(x, bool)
               for x in value):
            if sorted(value) == list(range(len(value))):
                orders.append(value)
            continue
        if (all(isinstance(x, str) for x in value)
                and sum(len(x) for x in value) >= 64
                and all(re.fullmatch(r'[A-Za-z0-9+/=]+', x)
                        for x in value)):
            chunks.append(value)
    if not (keys and nonces and chunks and orders):
        return None
    return (keys[:8], nonces[:8], chunks[:8], orders[:8])


def _chacha20_block(key: bytes, counter: int, nonce: bytes) -> bytes:
    def rotl(v, c):
        return ((v << c) | (v >> (32 - c))) & 0xFFFFFFFF

    def qr(x, a, b, c, d):
        x[a] = (x[a] + x[b]) & 0xFFFFFFFF
        x[d] = rotl(x[d] ^ x[a], 16)
        x[c] = (x[c] + x[d]) & 0xFFFFFFFF
        x[b] = rotl(x[b] ^ x[c], 12)
        x[a] = (x[a] + x[b]) & 0xFFFFFFFF
        x[d] = rotl(x[d] ^ x[a], 8)
        x[c] = (x[c] + x[d]) & 0xFFFFFFFF
        x[b] = rotl(x[b] ^ x[c], 7)

    state = ([0x61707865, 0x3320646E, 0x79622D32, 0x6B206574]
             + [int.from_bytes(key[i:i + 4], "little")
                for i in range(0, 32, 4)]
             + [counter]
             + [int.from_bytes(nonce[i:i + 4], "little")
                for i in range(0, 12, 4)])
    work = state[:]
    for _ in range(10):
        qr(work, 0, 4, 8, 12); qr(work, 1, 5, 9, 13)
        qr(work, 2, 6, 10, 14); qr(work, 3, 7, 11, 15)
        qr(work, 0, 5, 10, 15); qr(work, 1, 6, 11, 12)
        qr(work, 2, 7, 8, 13); qr(work, 3, 4, 9, 14)
    return b"".join(((work[i] + state[i]) & 0xFFFFFFFF).to_bytes(4, "little")
                    for i in range(16))


def _poly1305(msg: bytes, key: bytes) -> bytes:
    r = (int.from_bytes(key[:16], "little")
         & 0x0FFFFFFC0FFFFFFC0FFFFFFC0FFFFFFF)
    s = int.from_bytes(key[16:], "little")
    prime, acc = (1 << 130) - 5, 0
    for off in range(0, len(msg), 16):
        chunk = msg[off:off + 16]
        acc = ((acc + int.from_bytes(chunk, "little")
                + (1 << (8 * len(chunk)))) * r) % prime
    return ((acc + s) & ((1 << 128) - 1)).to_bytes(16, "little")


def _decode_tms_premium(html: str) -> str:
    """Decode TALHA 9X PREMIUM SECURITY EDITION statically."""
    parts = _tms_premium_parts(html)
    if parts is None:
        raise ValueError("TMS Premium wrapper not found")
    key_cands, nonce_cands, chunk_cands, order_cands = parts

    banner = ""
    for comment in re.finditer(r'<!--([\s\S]*?)-->', html):
        if "TMS9X_CREDIT_GUARD_V1" in comment.group(1):
            banner = comment.group(1)
            break
    aad_cands = []
    if banner:
        aad_cands.append(
            re.sub(r'\s+', ' ', banner).strip().encode("utf-8"))
    aad_cands.append(b"TMS9X-CREDIT-GUARD-V1")

    def pad16(data):
        return b"" if len(data) % 16 == 0 else b"\0" * (16 - len(data) % 16)

    for shares in key_cands:
        key = bytearray(32)
        for text, xorv, rot, rev in shares:
            raw = bytearray(b ^ xorv
                            for b in base64.b64decode(text, validate=True))
            if rev:
                raw.reverse()
            for i in range(32):
                key[(i + rot) & 31] ^= raw[i]
        for nonce_shares in nonce_cands:
            nonce = b"".join(
                bytes(b ^ xorv
                      for b in base64.b64decode(text, validate=True))
                for text, xorv in nonce_shares)
            for chunk_list in chunk_cands:
                for order in order_cands:
                    if len(order) != len(chunk_list):
                        continue
                    try:
                        sealed = base64.b64decode(
                            "".join(chunk_list[i] for i in order),
                            validate=True)
                    except Exception:
                        continue
                    if not 17 <= len(sealed) <= 18_000_000:
                        continue
                    ct, tag = sealed[:-16], sealed[-16:]
                    poly_key = _chacha20_block(bytes(key), 0, nonce)[:32]
                    for aad in aad_cands:
                        mac = (aad + pad16(aad) + ct + pad16(ct)
                               + len(aad).to_bytes(8, "little")
                               + len(ct).to_bytes(8, "little"))
                        if _poly1305(mac, poly_key) != tag:
                            continue
                        plain = bytearray(len(ct))
                        for off in range(0, len(ct), 64):
                            stream = _chacha20_block(
                                bytes(key), 1 + off // 64, nonce)
                            for i, value in enumerate(ct[off:off + 64]):
                                plain[off + i] = value ^ stream[i]
                        if not plain:
                            raise ValueError("TMS Premium payload empty")
                        if plain[0] == 1:
                            body = zlib.decompressobj(-15).decompress(
                                bytes(plain[1:]), 32_000_000)
                        else:
                            body = bytes(plain[1:])
                        try:
                            decoded = body.decode("utf-8", errors="strict")
                        except UnicodeDecodeError as exc:
                            raise ValueError(
                                f"TMS Premium output is not UTF-8: {exc}"
                            ) from exc
                        decoded = _tms9x_clean_inner(decoded)
                        if len(decoded) < 100 or not re.search(
                                r'<(?:!doctype\s+html|html\b|body\b)',
                                decoded, re.I):
                            raise ValueError(
                                "TMS Premium result did not contain "
                                "valid HTML")
                        return decoded.strip() + "\n"
    raise ValueError("TMS Premium authentication failed")


def decode_tms_cyber(html: str) -> str:
    """TMS CYBER engine: old, TMS9X and TALHA 9X Premium all decode."""
    if _tms_premium_parts(html) is not None:
        return _decode_tms_premium(html)
    if _tms9x_suffix(html) is not None:
        return _decode_tms9x(html)
    return _decode_tms_cyber_old(html)


_TMS_STEPS = ["Read TMS symbol map", "Reverse Base64 layers",
              "XOR shift decrypt", "Save decoded file"]

def _tms_cyber_msg(step):
    pct = [30, 55, 80, 100][min(step, 3)]
    return _progress_text("𝗧𝗠𝗦  𝗖𝗬𝗕𝗘𝗥  𝗘𝗡𝗚𝗜𝗡𝗘", _TMS_STEPS, step, pct,
                          symbol="⛨", footer="◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  TMS Cipher (Old + 9X + Premium)")

# ══════════════════════════════════════════════════════
#   EXTRA ENGINES  (ported from SHAFIN PREMIUM DECODER;
#   only formats the bot did not already cover)
# ══════════════════════════════════════════════════════
import gzip as _gzip
import html as _html_mod
import urllib.parse as _urlparse

_STD_B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
_SCRIPT_RX = re.compile(r'<script\b([^>]*)>([\s\S]*?)</script>', re.IGNORECASE)

def _b64_bytes(data: str) -> bytes:
    s = re.sub(r'[^A-Za-z0-9+/]', '', data.replace('-', '+').replace('_', '/'))
    s += "=" * ((4 - len(s) % 4) % 4)
    return base64.b64decode(s)

def _js_unescape_str(s: str) -> str:
    def repl(m):
        if m.group(1): return chr(int(m.group(1), 16))
        if m.group(2): return chr(int(m.group(2), 16))
        if m.group(3): return chr(int(m.group(3), 16))
        ch = m.group(4)
        return {'n': '\n', 'r': '\r', 't': '\t', 'b': '\b',
                'f': '\f', 'v': '\v', '0': '\0'}.get(ch, ch)
    return re.sub(r'\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))',
                  repl, s)

def _parse_symbol_list(html: str):
    m = re.search(r'(?:_emjList|_0xemj)\s*=\s*\[([\s\S]*?)\]\s*[;,]', html)
    if not m:
        return None
    items = [_js_unescape_str(a if a else b)
             for a, b in re.findall(r'"((?:[^"\\]|\\[\s\S])*)"|\'((?:[^\'\\]|\\[\s\S])*)\'', m.group(1))]
    return items if len(items) == 64 else None

def _require_html(text: str, name: str) -> str:
    if len(text) < 50 or not re.search(r'<(?:!doctype\s+html|html\b|body\b|div\b|script\b|style\b)', text, re.I):
        raise ValueError(f"{name} result did not contain HTML")
    return text.strip() + "\n"

# ── gz JSON payload ────────────────────────────────────
def detect_gz_json(html: str) -> bool:
    head = html.lstrip()[:600]
    return head.startswith('{') and re.search(r'"enc"\s*:\s*"gz"', head) is not None \
        and re.search(r'"payload"\s*:\s*"', head) is not None

def decode_gz_json(html: str) -> str:
    m = re.search(r'"payload"\s*:\s*"([A-Za-z0-9+/=\\\s]+)"', html)
    if not m:
        raise ValueError("gz JSON payload field not found")
    raw = _gzip.decompress(_b64_bytes(m.group(1).replace('\\/', '/')))
    return _require_html(raw.decode('utf-8', errors='strict'), "gz JSON")

# ── BJ_Devs ────────────────────────────────────────────
def detect_bj_devs(html: str) -> bool:
    return re.search(r'var\s+finalData_0\s*=\s*"', html) is not None \
        and re.search(r'function\s+decryptData\s*\(', html) is not None

def decode_bj_devs(html: str) -> str:
    code = re.sub(r'/\*[\s\S]*?\*/', '', html)
    parts = {int(i): v for i, v in re.findall(r'var\s+finalData_(\d+)\s*=\s*"([^"]*)"', code)}
    if not parts:
        raise ValueError("BJ_Devs finalData pieces not found")
    comb = ""
    for i in range(max(parts) + 1):
        if i not in parts:
            raise ValueError(f"BJ_Devs piece finalData_{i} missing")
        comb += parts[i]
    hex_bytes = _b64_bytes(comb)
    rev = "".join(chr(int(chr(hex_bytes[i]) + chr(hex_bytes[i + 1]), 16) & 255)
                  for i in range(0, len(hex_bytes) - 1, 2))
    text = _b64_bytes(rev[::-1]).decode('utf-8', errors='strict')
    return _require_html(text, "BJ_Devs")

# ── TDX / HTMLOFFUSCATORPRO (RC4) ──────────────────────
def detect_tdx(html: str) -> bool:
    return re.search(r'@HTMLOFFUSCATORPRO_BOT', html, re.I) is not None or (
        re.search(r"var\s+_p1\s*=\s*'[A-Za-z0-9+/=]{100,}'", html) is not None
        and re.search(r"var\s+_p2\s*=\s*'", html) is not None
        and re.search(r'new\s+Function\(\s*_payload\s*\)', html) is not None)

def decode_tdx(html: str) -> str:
    p1 = re.search(r"var\s+_p1\s*=\s*'([A-Za-z0-9+/=]*)'", html)
    p2 = re.search(r"var\s+_p2\s*=\s*'([A-Za-z0-9+/=]*)'", html)
    if not (p1 and p2):
        raise ValueError("TDX _p1/_p2 not found")
    code = _b64_bytes(p1.group(1) + p2.group(1)).decode('utf-8', errors='replace')
    tm = re.search(r'\[TOKEN:\s*([A-Za-z0-9]{16})\]', code) or \
        re.search(r'\[TOKEN:\s*([A-Za-z0-9]{16})\]', html)
    if not tm:
        raise ValueError("TDX TOKEN not found")
    key = tm.group(1)
    am = re.search(r'var\s+_A\s*=\s*\[([\d,\s]+)\]', code)
    if not am:
        raise ValueError("TDX _A table not found")
    nums = [int(x) for x in am.group(1).split(',') if x.strip()]
    data = bytearray(int(chr(nums[i]) + chr(nums[i + 1]), 16) & 255
                     for i in range(0, len(nums) - 1, 2))
    S = list(range(256)); j = 0
    for i in range(256):
        j = (j + S[i] + ord(key[i % len(key)])) & 255
        S[i], S[j] = S[j], S[i]
    a = b = 0
    for y in range(len(data)):
        a = (a + 1) & 255; b = (b + S[a]) & 255
        S[a], S[b] = S[b], S[a]
        data[y] ^= S[(S[a] + S[b]) & 255]
    pct = _b64_bytes(data.decode('latin-1')).decode('latin-1')
    return _require_html(_urlparse.unquote(pct), "TDX")

# ── HABIB V2 ───────────────────────────────────────────
_HABIB_BUILTIN = ["\u274c","\u00a7","7","g","i","t","\U0001f3af","c","\u00a3","+","p","%","\u221e","8","6","x","\u03b8","\u00f7","\u00a5","4","b","m","_","d","\U0001f975","-","j","=","\u2260","&","y","h","5","\u03bb","\u26a1","9","s","\u20ac","f","\u03bc","\U0001f525","l","r","u","n","\U0001f47f","o","k","\U0001f480","\u20b9","^","2","z","a","\U0001f512","q","~","\u03c0","w","3","1","0","v","\u03a9"]

def detect_habib_v2(html: str) -> bool:
    return '_pData' in html and '_symMap' in html

def decode_habib_v2(html: str) -> str:
    m = re.search(r'_pData\s*=\s*"((?:[^"\\]|\\[\s\S])*)"', html) or \
        re.search(r"_pData\s*=\s*'((?:[^'\\]|\\[\s\S])*)'", html)
    if not m:
        raise ValueError("HABIB V2 _pData not found")
    p_data = _js_unescape_str(m.group(1))
    def seed(name, default):
        mm = re.search(name + r'\s*=\s*(\d+)', html)
        return int(mm.group(1)) if mm else default
    s_a, s_b, s_c = seed('_sA', 162), seed('_sB', 45), seed('_sC', 38)
    emj = _parse_symbol_list(html) or _HABIB_BUILTIN
    sym = {emj[i]: _STD_B64[i] for i in range(min(len(emj), 64))}
    sym["\u2022"] = "="
    raw_b64 = "".join(sym.get(ch, ch if ch in _STD_B64 else '') for ch in p_data)
    bin_bytes = _b64_bytes(raw_b64)
    out = bytearray(len(bin_bytes))
    cur_a, cur_b = s_a, s_b
    for k, val in enumerate(bin_bytes):
        val = (val ^ (k & 255)) & 255
        val = (val - cur_b + 256) & 255
        val = (val ^ cur_a) & 255
        out[k] = val
        cur_a = (cur_a * 3 + s_c) & 255
        cur_b = (cur_b + 19) & 255
    text = bytes(out).decode('utf-8', errors='strict')
    # HABIB-wrapped pages often carry inner encoded layers (Byte-XOR
    # script/style stubs, eval/atob, ...). Unwrap them so the result is
    # fully decoded, not just the outer HABIB layer.
    text = _unwrap_inner_layers(text)
    return _require_html(text, "HABIB V2")

# ── Shadow VM ──────────────────────────────────────────
def detect_shadow_vm(html: str) -> bool:
    return re.search(r"var\s+_a\s*=\s*'[A-Za-z0-9+/=]{100,}'", html) is not None \
        and re.search(r'new\s+Function\(\s*_code\s*\)', html) is not None

def decode_shadow_vm(html: str) -> str:
    got = {k: v for k, v in re.findall(r"var\s+_([abc])\s*=\s*'([A-Za-z0-9+/=]+)'", html)}
    joined = got.get('a', '') + got.get('b', '') + got.get('c', '')
    if not joined:
        raise ValueError("BM engine payload strings not found")
    code = _b64_bytes(joined).decode('utf-8', errors='replace')
    bc_m = re.search(r'var\s+_bytecode\s*=\s*\[([\d,\s]+)\]', code)
    if not bc_m:
        return _require_html(code, "BM engine")
    def const(name):
        mm = re.search(r'var\s+' + name + r'\s*=\s*(\d+)', code)
        if not mm:
            raise ValueError(f"BM engine {name} not found")
        return int(mm.group(1))
    k1, k2 = const('_K1'), const('_K2')
    rot, roll, salt = const('_ROT'), const('_ROLL_STEP'), const('_XOR_SALT')
    bc = [int(x) for x in bc_m.group(1).split(',') if x.strip()]
    def ror8(v, r):
        r %= 8
        return ((v >> r) | (v << (8 - r))) & 255 if r else v & 255
    stack, out, ip, rolling = [], [], 0, salt & 255
    guard = 0
    while ip < len(bc) and guard < len(bc) + 32:
        guard += 1
        op = bc[ip]; ip += 1
        if op == 0x1A:
            if ip >= len(bc): break
            stack.append(bc[ip] & 255); ip += 1
        elif op == 0x2B:
            if stack: stack.append((stack.pop() ^ k2) & 255)
        elif op == 0x3C:
            if stack:
                stack.append((ror8(stack.pop(), rot) ^ ((k1 + rolling) & 255)) & 255)
                rolling = (rolling + roll) & 255
        elif op == 0x4D:
            if stack: out.append(stack.pop() & 255)
        else:
            break
    b64 = bytes(out).decode('latin-1')
    text = _b64_bytes(b64).decode('utf-8', errors='strict')
    return _require_html(text, "BM engine")

# ── Byte XOR Rolling ───────────────────────────────────
def detect_byte_xor(html: str) -> bool:
    return re.search(r'\b_k\s*=\s*\d+', html) is not None \
        and re.search(r'\b_s\s*=\s*\d+', html) is not None \
        and re.search(r'\b_b\s*=\s*\[[\d,\s]{50,}\]', html) is not None

def _decode_xor_block(code: str):
    k_m = re.search(r'\b_k\s*=\s*(\d+)', code)
    s_m = re.search(r'\b_s\s*=\s*(\d+)', code)
    b_m = re.search(r'\b_b\s*=\s*\[([\d,\s]+)\]', code)
    if not (k_m and s_m and b_m):
        raise ValueError("Byte XOR _k/_s/_b not found")
    mask_m = re.search(r'\(\s*_v\s*&\s*(\d+)\s*\)', code)
    mask = int(mask_m.group(1)) if mask_m else 7
    k = int(k_m.group(1)) & 255
    s = int(s_m.group(1)) & 255
    values = [int(x) for x in b_m.group(1).split(',') if x.strip()]
    out = bytearray(len(values))
    for i, value in enumerate(values):
        v = (value ^ k) & 255
        out[i] = v
        k = (k + s + (v & mask)) & 255
    text = bytes(out).decode('utf-8', errors='replace')
    if len(text) < 10 or text.count('\ufffd') > len(text) * 0.02:
        raise ValueError("Byte XOR garbage output")
    sink = 'style' if re.search(r"createElement\(\s*['\"]style['\"]\s*\)", code) else 'script'
    return text, sink

def _is_byte_xor_stub(body: str) -> bool:
    # Precise stub signature: _k/_s/_b byte array plus the rolling-XOR
    # decode loop / sink. Plain app JS that merely has _k/_s/_b variables
    # must never be rewritten.
    return bool(
        re.search(r'\b_k\s*=\s*\d+', body)
        and re.search(r'\b_s\s*=\s*\d+', body)
        and re.search(r'\b_b\s*=\s*\[[\d,\s]{50,}\]', body)
        and re.search(r'Uint8Array\s*\(\s*_b\.length\s*\)', body)
        and re.search(r'_b\s*\[\s*\w+\s*\]\s*\^\s*_k', body)
        and re.search(r'TextDecoder|createElement\(\s*[\'"]style[\'"]\s*\)|\(\s*0\s*,\s*eval\s*\)', body))

def decode_byte_xor(html: str) -> str:
    # Multi-pass: a decoded layer can itself be another Byte-XOR stub
    # (e.g. HABIB output -> script stub -> style stub -> CSS).
    total = 0
    out = html
    for _pass in range(10):
        count = 0
        def repl(m):
            nonlocal count
            attrs, body = m.group(1), m.group(2)
            if re.search(r'\bsrc\s*=', attrs, re.I) or not _is_byte_xor_stub(body):
                return m.group(0)
            try:
                text, sink = _decode_xor_block(body)
            except Exception:
                return m.group(0)
            count += 1
            if sink == 'style':
                return "<style>\n" + re.sub(r'</(style)', r'<\\/\1', text, flags=re.I) + "\n</style>"
            return f"<script{attrs}>\n" + re.sub(r'</(script)', r'<\\/\1', text, flags=re.I) + "\n</script>"
        out = _SCRIPT_RX.sub(repl, out)
        total += count
        if not count:
            break
    if total:
        return _require_html(out, "Byte XOR Rolling")
    if _is_byte_xor_stub(html) and not re.search(r'<(?:!doctype\s+html|html\b)', html, re.I):
        text, _sink = _decode_xor_block(html)
        return _require_html(text, "Byte XOR Rolling")
    raise ValueError("Byte XOR stub not found")

def _unwrap_inner_layers(text: str) -> str:
    """Recursively unwrap precise inner encoded layers left inside a
    decoded page (Byte-XOR stubs, eval/atob, BD AKASH, unescape-write).
    Each unwrapper only fires on its exact stub signature, so plain
    HTML/JS passes through untouched."""
    for _pass in range(10):
        changed = False
        for detect, decode in ((detect_byte_xor, decode_byte_xor),
                               (detect_eval_atob, decode_eval_atob),
                               (detect_rev_b64, decode_rev_b64),
                               (detect_unescape_write, decode_unescape_write)):
            try:
                if detect(text):
                    new = decode(text)
                    if new != text:
                        text = new
                        changed = True
            except Exception:
                continue
        if not changed:
            break
    return text

# ── XOR + Base64 loader (K/D) ──────────────────────────
def detect_xor_b64(html: str) -> bool:
    return re.search(r'charCodeAt\(\s*\w+\s*\)\s*\^\s*\w+\s*\[\s*\w+\s*%\s*\w+\.length\s*\]', html) is not None \
        and re.search(r'var\s+\w+\s*=\s*\[[\d,\s]{20,}\]', html) is not None \
        and re.search(r'document\.write\s*\(', html) is not None

def decode_xor_b64(html: str) -> str:
    km = re.search(r'var\s+\w+\s*=\s*\[([\d,\s]{20,})\]', html)
    am = re.search(r'atob\(\s*(\w+)\s*\)', html)
    if not (km and am):
        raise ValueError("XOR+Base64 key array or data variable not found")
    dm = re.search(r'var\s+' + re.escape(am.group(1)) + r'\s*=\s*"([A-Za-z0-9+/=]+)"', html) or \
        re.search(r"var\s+" + re.escape(am.group(1)) + r"\s*=\s*'([A-Za-z0-9+/=]+)'", html)
    if not dm:
        raise ValueError("XOR+Base64 data string not found")
    key = [int(x) for x in km.group(1).split(',') if x.strip()]
    data = bytearray(_b64_bytes(dm.group(1)))
    for i in range(len(data)):
        data[i] ^= key[i % len(key)] & 255
    return _require_html(bytes(data).decode('utf-8', errors='strict'), "XOR + Base64")

# ── BD AKASH reversed Base64 pieces ────────────────────
def detect_rev_b64(html: str) -> bool:
    return re.search(r"\.split\(\s*'\|'\s*\)", html) is not None \
        and '.reverse()' in html and 'eval' in html \
        and re.search(r"var\s+\w+\s*=\s*'[A-Za-z0-9+/=|]{100,}'\s*\.split\(\s*'\|'\s*\)", html) is not None

def decode_rev_b64(html: str) -> str:
    count = 0
    def repl(m):
        nonlocal count
        attrs, body = m.group(1), m.group(2)
        if re.search(r'\bsrc\s*=', attrs, re.I):
            return m.group(0)
        mm = re.search(r"var\s+\w+\s*=\s*'([A-Za-z0-9+/=|]{100,})'\s*\.split\(\s*'\|'\s*\)", body)
        if not mm or '.reverse()' not in body or 'eval' not in body:
            return m.group(0)
        try:
            joined = "".join(p[::-1] for p in mm.group(1).split('|'))
            text = _b64_bytes(joined).decode('utf-8', errors='strict')
        except Exception:
            return m.group(0)
        count += 1
        return f"<script{attrs}>\n" + re.sub(r'</(script)', r'<\\/\1', text, flags=re.I).strip() + "\n</script>"
    out = _SCRIPT_RX.sub(repl, html)
    if not count:
        raise ValueError("BD AKASH reversed-base64 loader not found")
    return _require_html(out, "BD AKASH")

# ── html-code-generator (document.write(unescape)) ─────
def detect_unescape_write(html: str) -> bool:
    return re.search(r"document\.write(?:ln)?\s*\(\s*(?:unescape|decodeURIComponent)\s*\(\s*['\"]%3C", html, re.I) is not None

def decode_unescape_write(html: str) -> str:
    blocks = 0
    def repl(m):
        nonlocal blocks
        body = m.group(2)
        pieces, matched = [], False
        for om in re.finditer(r"document\.write(?:ln)?\s*\(\s*(unescape|decodeURIComponent)\s*\(\s*(['\"])", body):
            q = om.group(2); i = j = om.end()
            while j < len(body) and body[j] != q:
                if body[j] == '\\': j += 1
                j += 1
            if j >= len(body):
                break
            raw = body[i:j]
            if '\\' in raw:
                raw = _js_unescape_str(raw)
            try:
                txt = _urlparse.unquote(raw) if om.group(1) == 'decodeURIComponent' \
                    else _urlparse.unquote_to_bytes(raw).decode('utf-8', errors='replace')
            except Exception:
                txt = _urlparse.unquote(raw)
            pieces.append(txt); matched = True
        if not matched:
            return m.group(0)
        blocks += 1
        return "".join(pieces)
    out = _SCRIPT_RX.sub(repl, html)
    if not blocks:
        raise ValueError("html-code-generator loader not found")
    return _require_html(out, "html-code-generator")

# ── s-eto tags ─────────────────────────────────────────
def detect_s_eto(html: str) -> bool:
    return '<s-eto' in html.lower()

def _decode_hex_escapes(val: str) -> str:
    # CSS content values in s-eto rules are \XXXXXX hex escapes.
    def repl(m):
        try:
            return chr(int(m.group(1), 16))
        except Exception:
            return m.group(0)
    return re.sub(r'\\([0-9a-fA-F]{1,6})\s?', repl, val)

def decode_s_eto(html: str) -> str:
    rules = {}
    for style in re.finditer(r'<style[^>]*>([\s\S]*?)</style>', html, re.I):
        for rm in re.finditer(r'#([a-zA-Z0-9_-]+)\s*::?\s*before\s*\{\s*content\s*:\s*([^;}]+)\s*;?\s*\}',
                              style.group(1), re.I):
            val = rm.group(2).strip().strip('\'"')
            rules[rm.group(1)] = _decode_hex_escapes(val)
    if not rules:
        raise ValueError("s-eto rules not found")
    replaced = 0
    def repl(m):
        nonlocal replaced
        id_m = re.search(r'\bid\s*=\s*["\']([^"\']+)["\']', m.group(0), re.I)
        if id_m and id_m.group(1) in rules:
            replaced += 1
            return _html_mod.escape(rules[id_m.group(1)])
        return ''
    out = re.sub(r'<s-eto\b[^>]*>[\s\S]*?</s-eto\s*>|<s-eto\b[^>]*/>', repl, html, flags=re.I)
    out = re.sub(r'<style[^>]*>[\s\S]*?s-eto[\s\S]*?</style>', '', out, flags=re.I)
    if not replaced:
        raise ValueError("s-eto tags not replaced")
    return _require_html(out, "s-eto")

# ── Eval/atob unwrap ───────────────────────────────────
_EVAL_ATOB_RX = re.compile(
    r"^\s*(?:\(\s*0\s*,\s*)?eval\)?\s*\(\s*(?:(?:decodeURIComponent|escape|unescape)\s*\(\s*)*"
    r"(?:window\.)?atob\s*\(\s*(['\"])([A-Za-z0-9+/=\s]+)\1\s*\)[\s)]*;?\s*$")

def detect_eval_atob(html: str) -> bool:
    return any(_EVAL_ATOB_RX.match(m.group(2))
               for m in _SCRIPT_RX.finditer(html)
               if not re.search(r'\bsrc\s*=', m.group(1), re.I))

def decode_eval_atob(html: str) -> str:
    total = 0
    for _pass in range(5):
        count = 0
        def repl(m):
            nonlocal count
            attrs, body = m.group(1), m.group(2)
            if re.search(r'\bsrc\s*=', attrs, re.I):
                return m.group(0)
            mm = _EVAL_ATOB_RX.match(body)
            if not mm:
                return m.group(0)
            try:
                text = _b64_bytes(re.sub(r'\s+', '', mm.group(2))).decode('utf-8', errors='strict')
            except Exception:
                return m.group(0)
            count += 1
            return f"<script{attrs}>\n" + re.sub(r'</(script)', r'<\\/\1', text, flags=re.I).strip() + "\n</script>"
        html = _SCRIPT_RX.sub(repl, html)
        total += count
        if not count:
            break
    if not total:
        raise ValueError("eval/atob layer not found")
    return _require_html(html, "Eval/atob")

# Registry: (detect, decode, method name, stats key, progress title)
# Order matters: highly specific signatures first; generic script-layer
# unwrappers last, before RDX/Server. Failures fall through (see _do_decode).
_EXTRA_ENGINES = [
    (detect_gz_json,       decode_gz_json,       "gz JSON Engine",            "gz_json",       "𝗚𝗭  𝗝𝗦𝗢𝗡  𝗘𝗡𝗚𝗜𝗡𝗘"),
    (detect_bj_devs,       decode_bj_devs,       "BJ_Devs Engine",            "bj_devs",       "𝗕𝗝_𝗗𝗘𝗩𝗦  𝗘𝗡𝗚𝗜𝗡𝗘"),
    (detect_tdx,           decode_tdx,           "TDX Engine",                "tdx",           "𝗧𝗗𝗫  𝗘𝗡𝗚𝗜𝗡𝗘"),
    (detect_habib_v2,      decode_habib_v2,      "HABIB V2 Engine",           "habib_v2",      "𝗛𝗔𝗕𝗜𝗕  𝗩𝟮  𝗘𝗡𝗚𝗜𝗡𝗘"),
    (detect_shadow_vm,     decode_shadow_vm,     "BM engine",          "shadow_vm",     "𝗕𝗠  𝗘𝗡𝗚𝗜𝗡𝗘"),
    (detect_byte_xor,      decode_byte_xor,      "Byte XOR Rolling Engine",   "byte_xor",      "𝗕𝗬𝗧𝗘  𝗫𝗢𝗥  𝗘𝗡𝗚𝗜𝗡𝗘"),
    (detect_xor_b64,       decode_xor_b64,       "XOR + Base64 Engine",       "xor_b64",       "𝗫𝗢𝗥  𝗕𝗔𝗦𝗘𝟲𝟰  𝗘𝗡𝗚𝗜𝗡𝗘"),
    (detect_rev_b64,       decode_rev_b64,       "BD AKASH Engine",           "bd_akash",      "𝗕𝗗  𝗔𝗞𝗔𝗦𝗛  𝗘𝗡𝗚𝗜𝗡𝗘"),
    (detect_unescape_write, decode_unescape_write, "html-code-generator Engine", "html_codegen", "𝗛𝗧𝗠𝗟  𝗖𝗢𝗗𝗘𝗚𝗘𝗡  𝗘𝗡𝗚𝗜𝗡𝗘"),
    (detect_s_eto,         decode_s_eto,         "s-eto Engine",              "s_eto",         "𝗦-𝗘𝗧𝗢  𝗘𝗡𝗚𝗜𝗡𝗘"),
    (detect_eval_atob,     decode_eval_atob,     "Eval/atob Engine",          "eval_atob",     "𝗘𝗩𝗔𝗟  𝗔𝗧𝗢𝗕  𝗘𝗡𝗚𝗜𝗡𝗘"),
]


# ══════════════════════════════════════════════════════
#   ENG SAYED + CyberBotHub HVM6 ENGINES  (Node.js sandbox runners)
#   Added 2026-12-26 together (engines 19 + 20). Both run ONLY the
#   protector loader in a Node vm fake-DOM child process (no network
#   globals, minimal env without bot secrets, memory/time caps) and
#   capture document.write. Specific markers only; on any failure the
#   caller falls through to the existing engines.
# ══════════════════════════════════════════════════════
_ENG_SAYED_TAG_RE = re.compile(
    r'<script\b[^>]*\bid\s*=\s*(["\'])eng-protected-core\1[^>]*>', re.I)

def detect_eng_sayed(html: str) -> bool:
    """ENG SAYED DEV / Eng Deep Obfuscation: text/plain core + eval loader."""
    m = _ENG_SAYED_TAG_RE.search(html)
    return bool(m) and "text/plain" in m.group(0).lower() and "(0,eval)" in html

def detect_cyberbothub(html: str) -> bool:
    """CyberBotHub HVM6: __a/__b octet-stream OBF3 payloads + HVS8 loader."""
    if "Unable to open this file." not in html or "crypto.subtle" not in html:
        return False
    if 'id="_status"' not in html and "id='_status'" not in html:
        return False
    for pid in ("__a", "__b"):
        m = re.search(
            r'<script\b[^>]*\bid\s*=\s*(["\'])' + pid + r'\1[^>]*>\s*([A-Za-z0-9+/=]{16})',
            html, re.I)
        if not m or "application/octet-stream" not in m.group(0).lower():
            return False
        if not m.group(2).startswith("T0JGMw"):  # base64 of "OBF3"
            return False
    return True

async def _run_node_decoder(script_name, in_path, out_path, timeout,
                            extra_args=()):
    """Run a bundled Node sandbox decoder; returns decoded HTML string."""
    node = get_node_path()
    if not node:
        raise FileNotFoundError("Node.js not installed — sandbox engine unavailable.")
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), script_name)
    if not os.path.exists(script):
        raise FileNotFoundError(f"{script_name} not found next to main.py.")
    proc = await asyncio.create_subprocess_exec(
        node, "--max-old-space-size=256", script, in_path, out_path, *extra_args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        cwd=os.path.dirname(os.path.abspath(out_path)),
        env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")},
    )
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        proc.kill()
        raise TimeoutError(f"{script_name} timed out ({timeout} s).")
    if proc.returncode != 0:
        err = stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"{script_name} error: {err[:300]}")
    with open(out_path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()

def _is_eng_disclaimer(html: str) -> bool:
    """ENG SAYED tamper page must never be delivered as a decode.

    V3 (ENG EXPART SOURCE SHIELD) real decoded pages carry an
    @Eng_Sayed_Dev developer comment, so that handle alone is NOT a
    disclaimer signal; require tamper text / Decode Alert title.
    """
    if "SOURCE CODE TAMPERED" in html:
        return True
    if "ACCESS DENIED" in html and "Eng_Sayed_Dev" in html:
        return True
    m = re.search(r"<title[^>]*>([\s\S]*?)</title>", html, re.I)
    title = unicodedata.normalize("NFKC", m.group(1)) if m else ""
    return "Decode Alert" in title

async def decode_eng_sayed(in_path: str, out_path: str) -> str:
    report = out_path + ".eng-report.json"
    decoded = await _run_node_decoder(
        "ENG_SAYED_DECODER.js", in_path, out_path, 45, (report,))
    if _is_eng_disclaimer(decoded):
        # Browsers normalize CRLF/BOM in DOM text; retry once normalized
        # before declaring the file tampered.
        with open(in_path, "rb") as f:
            raw_bytes = f.read()
        if b"\r\n" in raw_bytes or raw_bytes.startswith(b"\xef\xbb\xbf"):
            norm_path = in_path + ".norm.html"
            with open(norm_path, "wb") as f:
                f.write(raw_bytes.lstrip(b"\xef\xbb\xbf").replace(b"\r\n", b"\n"))
            decoded = await _run_node_decoder(
                "ENG_SAYED_DECODER.js", norm_path, out_path, 45, (report,))
    if not decoded or _is_eng_disclaimer(decoded):
        raise ValueError("ENG SAYED decode failed (tamper/disclaimer page)")
    # Full-clean pass: strip protector header comment, peel inner
    # javascript-obfuscator layers (string array, wrapper objects,
    # control-flow flattening), beautify HTML/CSS/JS. Fallback: raw decode.
    try:
        cleaned = await _run_node_decoder(
            "ENG_CLEAN.js", out_path, out_path, 90)
        if cleaned and len(cleaned) > 1000 and not _is_eng_disclaimer(cleaned):
            decoded = cleaned
    except Exception:
        pass
    return _require_html(decoded, "ENG SAYED")

async def decode_cyberbothub(in_path: str, out_path: str) -> str:
    decoded = await _run_node_decoder(
        "CYBERBOTHUB_DECODER.js", in_path, out_path, 30)
    if 'Symbol.for("' in decoded and "document.currentScript" in decoded:
        raise ValueError("CyberBotHub IJS1 hooks remain")
    return _require_html(decoded, "CyberBotHub HVM6")

_DHIRAJ_SIG_RE = re.compile(r"[A-Za-z_$][\w$]*_HTMLOBF_PROTECTED")

def detect_dhiraj_decoder(html: str) -> bool:
    """Dhiraj_Decoder Engine (premium, engine 21): @HTMLObfuscateBot
    header + *_HTMLOBF_PROTECTED signature + protected skeleton.

    Header/signature alone are not enough (they can be quoted in a
    decoded/readable page): the file must also be the single-script,
    no-title loader skeleton, with either long hex payload strings
    plus indirect eval, or the env-check function shape.
    """
    head = html[:4000]
    if "@HTMLObfuscateBot" not in head or not _DHIRAJ_SIG_RE.search(head):
        return False
    if re.search(r"<title[^>]*>\s*\S", html, re.I):
        return False
    scripts = re.findall(r"<script\b[^>]*>([\s\S]*?)</script>", html, re.I)
    if len(scripts) != 1 or len(scripts[0]) < 10000:
        return False
    body = scripts[0]
    compact = re.sub(r"\s+", "", body)
    long_hex = re.search(r"[\"'][0-9a-fA-F]{500,}[\"']", body) is not None
    if long_hex and "(0,eval)(" in compact:
        return True
    # Env-fingerprint check shape used by this protector family.
    env_shape = (
        "typeof window" in body and "typeof global" in body
        and "navigator" in body and "document" in body
        and "(0,eval)(" in compact
    )
    return bool(env_shape)

async def decode_dhiraj_decoder(in_path: str, out_path: str) -> str:
    report = out_path + ".dhiraj-report.json"
    decoded = await _run_node_decoder(
        "DHIRAJ_DECODER.js", in_path, out_path, 120, (report,))
    # Never deliver a still-obfuscated fallback as a premium decode:
    # failure here falls through to the existing engine chain.
    if len(re.findall(r"\b_0x[0-9a-fA-F]{3,}\b", decoded)) >= 20:
        raise ValueError("Dhiraj_Decoder Engine output still obfuscated")
    # Full-clean humanized pass, same as ENG SAYED: wrapper objects,
    # flattened switch, valueN names -> meaningful normal JS.
    # Fallback: decoder output as-is.
    try:
        cleaned = await _run_node_decoder(
            "ENG_CLEAN.js", out_path, out_path, 90)
        if cleaned and len(cleaned) > 1000:
            decoded = cleaned
    except Exception:
        pass
    return _require_html(decoded, "Dhiraj_Decoder Engine")

def detect_sterlight(html: str) -> bool:
    """STERLIGHT Engine (engine 22): STERLIGHT credit header +
    obf-signature meta (*_HTMLOBF_PROTECTED) + loader shape.

    Dhiraj-family variant, but distinct from Dhiraj_Decoder Engine:
    no @HTMLObfuscateBot header, anti-copy script + huge loader with
    long hex payload chunks, PT/PB/S1/S2 constants and LCG keystream,
    ending in document.open/write. Header/signature alone are not
    enough (they can be quoted in a readable page).
    """
    head = html[:6000]
    if "STERLIGHT OFFICIAL" not in head:
        return False
    if not re.search(r"<meta[^>]*name=['\"]obf-signature['\"][^>]*"
                     r"content=['\"][^'\"]*_HTMLOBF_PROTECTED['\"]",
                     head, re.I):
        return False
    if re.search(r"<title[^>]*>\s*\S", html, re.I):
        return False
    scripts = re.findall(r"<script\b[^>]*>([\s\S]*?)</script>", html, re.I)
    loaders = [b for b in scripts if len(b) >= 10000]
    if not loaders:
        return False
    body = max(loaders, key=len)
    if "document.open" not in body or "document.write" not in body:
        return False
    if not re.search(r"[\"'][0-9a-fA-F]{10000,}[\"']", body):
        return False
    for name in ("PT", "PB", "S1", "S2"):
        if not re.search(r"\b" + name + r"\s*=\s*\d+\s*(?:\^\s*\d+)?\s*;", body):
            return False
    return "48271" in body and "16807" in body

async def decode_sterlight(in_path: str, out_path: str) -> str:
    report = out_path + ".sterlight-report.json"
    decoded = await _run_node_decoder(
        "STERLIGHT_DECODER.js", in_path, out_path, 60, (report,))
    if len(re.findall(r"\b_0x[0-9a-fA-F]{3,}\b", decoded)) >= 20:
        raise ValueError("STERLIGHT Engine output still obfuscated")
    return _require_html(decoded, "STERLIGHT Engine")

def detect_gx_shield(html: str) -> bool:
    """GX SHIELD Engine (engine 23): GX SHIELD OFFICIAL header +
    gxStage skeleton + _k/_p consts with long CJK payload and the
    charCodeAt-0x4E00 inversion shape. Header alone is not enough
    (it can be quoted in a readable page). Static decode only."""
    head = html[:6000]
    if "GX SHIELD OFFICIAL" not in head:
        return False
    if 'id="gxStage"' not in html and "id='gxStage'" not in html:
        return False
    if not re.search(r'const\s+_k\s*=\s*"[^"]+"\s*;', html):
        return False
    m = re.search(r'const\s+_p\s*=\s*"([^"]{1000,})"\s*;', html)
    if not m:
        return False
    payload = m.group(1)
    cjk = sum(1 for ch in payload[:2000] if 0x4E00 <= ord(ch) <= 0x9FFF)
    if cjk < 1500:
        return False
    return bool(re.search(r"charCodeAt\(i\)\s*-\s*0x4E00", html, re.I))

async def decode_gx_shield(in_path: str, out_path: str) -> str:
    report = out_path + ".gx-report.json"
    decoded = await _run_node_decoder(
        "GX_SHIELD_DECODER.js", in_path, out_path, 60, (report,))
    if len(re.findall(r"\b_0x[0-9a-fA-F]{3,}\b", decoded)) >= 20:
        raise ValueError("GX SHIELD Engine output still obfuscated")
    return _require_html(decoded, "GX SHIELD Engine")

def detect_hhp_decoder(html: str) -> bool:
    """HHP DECODER (engine 24): @HHP_VIP / Master Web Toolkit credit
    header + __M6_P_HASH__ marker + long symbol-block payload shape.
    Header alone is not enough (it can be quoted in a readable page).
    Static decode only, sample code never executed."""
    head = html[:6000]
    if "@HHP_VIP" not in head or "Master Web Toolkit" not in head:
        return False
    if "__M6_P_HASH__" not in html:
        return False
    if not re.search(r"PROTECTED - DO NOT MODIFY THIS HEADER", head):
        return False
    # 24-block symbol payload: many long quoted strings in one script
    return len(re.findall(r'"[^"\n]{5000,}"', html)) >= 10

async def decode_hhp_decoder(in_path: str, out_path: str) -> str:
    report = out_path + ".hhp-report.json"
    decoded = await _run_node_decoder(
        "HHP_DECODER.js", in_path, out_path, 60, (report,))
    if len(re.findall(r"\b_0x[0-9a-fA-F]{3,}\b", decoded)) >= 20:
        raise ValueError("HHP DECODER output still obfuscated")
    return _require_html(decoded, "HHP DECODER")

class _PasswordRequired(Exception):
    """Protector file needs a password (ZHH password mode)."""

def detect_zhh(html: str) -> bool:
    """ZHH Engine (engine 28): ZHH generator meta / encrypted-by-ZHH
    comment + var P long hex payload + USE_PWD/FIXED_KEY loader.
    Marker alone (quoted) must not route. Static decode only."""
    head = html[:6000]
    if "ZHH HTML Encrypter" not in head and "encrypted by ZHH" not in head:
        return False
    if not re.search(r'var\s+P\s*=\s*"[0-9a-fA-F]{1000,}"', html):
        return False
    return "USE_PWD" in html and "FIXED_KEY" in html

async def decode_zhh(in_path: str, out_path: str) -> str:
    report = out_path + ".zhh-report.json"
    try:
        decoded = await _run_node_decoder(
            "ZHH_DECODER.js", in_path, out_path, 60, (report,))
    except RuntimeError as e:
        if "password" in str(e).lower():
            raise _PasswordRequired("ZHH password mode")
        raise
    if len(re.findall(r"\b_0x[0-9a-fA-F]{3,}\b", decoded)) >= 20:
        raise ValueError("ZHH Engine output still obfuscated")
    return _require_html(decoded, "ZHH Engine")

def detect_codegen_plus(html: str) -> bool:
    """CodeGen+ Engine (engine 26): html-code-generator.com marker
    comment + document.write(unescape|decodeURIComponent('...'))
    wrapper with long payload (Normal/Full/UTF-8 modes). Marker
    alone (quoted) must not route. Static decode only."""
    if "code by https://www.html-code-generator.com" not in html[:2000]:
        return False
    return bool(re.search(
        r"document\.write\(\s*(?:unescape|decodeURIComponent)\s*\(\s*['\"][^'\"]{500,}",
        html))

async def decode_codegen_plus(in_path: str, out_path: str) -> str:
    report = out_path + ".codegen-plus-report.json"
    decoded = await _run_node_decoder(
        "HTML_CODE_GENERATOR_DECODER.js", in_path, out_path, 60, (report,))
    if len(re.findall(r"\b_0x[0-9a-fA-F]{3,}\b", decoded)) >= 20:
        raise ValueError("CodeGen+ Engine output still obfuscated")
    return _require_html(decoded, "CodeGen+ Engine")

def detect_seo_checker(html: str) -> bool:
    """SEO CHECKER Engine (engine 27): seowebchecker.com HTML
    Obfuscator, 6 modes. Strict shapes only, checked before the
    generic Obfusecure shapes it resembles:
    - Base64 wrapper starting the file: <script>document.write(
      decodeURIComponent(escape(atob("..."))))
    - Multi-Layer IIFE: (function(){var _=atob("...")
    - Hex/Decimal entity whole page (encoded tags &#x3c; / &#60;)
    - Unicode escape: document.write("\u003c...")
    - Rename/Minify: class="_N" renamed classes that mismatch the
      CSS class selectors still present in the page.
    Static decode only."""
    head = html[:2000].lstrip("\ufeff \t\r\n")
    if re.match(r'<script>document\.write\(decodeURIComponent\(escape\(atob\("[A-Za-z0-9+/=]{200,}', head):
        return True
    if re.match(r'<script>\(function\(\)\{var _=atob\("[A-Za-z0-9+/=]{200,}', head):
        return True
    if re.match(r'<script>document\.write\("(?:\\u[0-9a-fA-F]{4}){50,}', head):
        return True
    if head.startswith("&#x3c;") and len(re.findall(r"&#x[0-9a-fA-F]+;", html)) >= 100:
        return True
    if head.startswith("&#60;") and html.count("&#60;") >= 10:
        return True
    renamed = set(re.findall(r'class="(_\d+)"', html))
    if len(renamed) >= 2:
        css_classes = set(re.findall(r"\.([A-Za-z][\w-]*)\s*\{", html))
        if css_classes and not (renamed & css_classes):
            return True
    return False

async def decode_seo_checker(in_path: str, out_path: str) -> str:
    report = out_path + ".seo-checker-report.json"
    decoded = await _run_node_decoder(
        "SEOWEBCHECKER_DECODER.js", in_path, out_path, 60, (report,))
    if len(re.findall(r"\b_0x[0-9a-fA-F]{3,}\b", decoded)) >= 20:
        raise ValueError("SEO CHECKER Engine output still obfuscated")
    return _require_html(decoded, "SEO CHECKER Engine")

def detect_obfusecure(html: str) -> bool:
    """OBFUSECURE Engine (engine 25): Codeveil/Obfusecure HTML
    Obfuscator, 3 modes. Generic wrapper shapes, so this runs LAST
    among the new engines (after SEO CHECKER):
    - Entity HexEncoding: real <html> page, text/attribute chars as
      hex entities (tags themselves NOT encoded, no &#x3c;)
    - JS Wrapper Normal: doctype+meta prefix then
      document.write(decodeURIComponent(escape(atob("..."))))
    - JS Wrapper Heavy: Function("...") numeric code-point array
      restored with String.fromCodePoint(x-KEY) + document.write.
    Static decode only."""
    head = html[:2000].lstrip("\ufeff \t\r\n")
    if re.match(r'<!DOCTYPE html><meta charset="UTF-8">\s*<script>document\.write\(decodeURIComponent\(escape\(atob\("[A-Za-z0-9+/=]{500,}', head, re.I):
        return True
    if "fromCodePoint" in html and "document.write" in html \
            and re.search(r'Function\("', html) \
            and re.search(r"\[\d{2,3}(?:,\d{2,6}){500,}\]", html):
        return True
    if "<html" in html[:2000].lower() and "&#x3c;" not in html.lower():
        body = re.sub(r"<(script|style)\b[^>]*>[\s\S]*?</\1>", "", html, flags=re.I)
        entities = len(re.findall(r"&#x[0-9a-fA-F]+;", body))
        if entities >= 50 and entities * 6 > len(html) * 0.01:
            return True
    return False

async def decode_obfusecure(in_path: str, out_path: str) -> str:
    report = out_path + ".obfusecure-report.json"
    decoded = await _run_node_decoder(
        "OBFUSECURE_DECODER.js", in_path, out_path, 60, (report,))
    if len(re.findall(r"\b_0x[0-9a-fA-F]{3,}\b", decoded)) >= 20:
        raise ValueError("OBFUSECURE Engine output still obfuscated")
    return _require_html(decoded, "OBFUSECURE Engine")

# ══════════════════════════════════════════════════════
#   RDX DECODER v7.1 ENGINE  (Node.js subprocess)
# ══════════════════════════════════════════════════════
def detect_rdx(html: str) -> bool:
    """Detect RDX obfuscation — tolerate minification and wrapper variants."""
    for sm in re.finditer(r'<script[^>]*>([\s\S]*?)<\/script>', html, re.IGNORECASE):
        sc = sm.group(1)
        if len(sc) < 180:
            continue
        # P1/P3: indirect eval of a variable, with or without a semicolon.
        if re.search(r'\(0\s*,\s*eval\)\(\s*[A-Za-z_$][\w$]*\s*\)', sc):
            return True
        if re.search(r'try\s*\{[\s\S]{0,120}\(0\s*,\s*eval\)\(', sc):
            return True
        # P2 and hybrid wrappers: decoder loop plus document output.
        if re.search(r'while\s*\(', sc) and re.search(r'document\s*\.\s*(?:write|writeln|open)\s*\(', sc):
            return True
        if re.search(r'(?:document\s*\.\s*open|document\s*\.\s*write)', sc) and re.search(
            r'(?:fromCharCode|decodeURIComponent|atob|String\.fromCharCode|_\$)', sc
        ):
            return True
    return False

async def decode_rdx(in_path: str, out_path: str) -> str:
    """
    Decode HTML using RDX Decoder v7.1 via Node.js subprocess.
    Writes decoded output to out_path and returns the HTML string.
    """
    node = get_node_path()
    if not node:
        raise FileNotFoundError("Node.js not installed — RDX engine unavailable.")

    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "RDX_DECODER_v7_1.js")
    if not os.path.exists(script):
        raise FileNotFoundError("RDX_DECODER_v7_1.js not found next to main.py.")

    proc = await asyncio.create_subprocess_exec(
        node, script, in_path, out_path,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=90)
    except asyncio.TimeoutError:
        proc.kill()
        raise TimeoutError("RDX decoder timed out (90 s).")

    if proc.returncode != 0:
        err = stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"RDX node error: {err[:300]}")

    with open(out_path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()

# ══════════════════════════════════════════════════════
#   ANIMATION  (full sequences, fast timing: ~0.35s/frame)
# ══════════════════════════════════════════════════════
FRAME = 0.35

async def _anim_edit(msg, text):
    await safe_edit(msg, text, wait_on_429=False, parse_mode=ParseMode.HTML)

_INIT_FRAMES = [
    _progress_text("𝗛𝗧𝗠𝗟  𝗗𝗘𝗖𝗢𝗗𝗘𝗥",
                   ["Init engines", "Verify file support", "Ready"], 0, 25),
    _progress_text("𝗛𝗧𝗠𝗟  𝗗𝗘𝗖𝗢𝗗𝗘𝗥",
                   ["Init engines", "Verify file support", "Ready"], 1, 65),
    _progress_text("𝗛𝗧𝗠𝗟  𝗗𝗘𝗖𝗢𝗗𝗘𝗥",
                   ["Init engines", "Verify file support", "Ready"], 3, 100),
]

async def _decode_start(update, context):
    msg = await _reply_html(update.message, _progress_text(
        "𝗛𝗧𝗠𝗟  𝗗𝗘𝗖𝗢𝗗𝗘𝗥",
        ["Init engines", "Verify file support", "Ready"], 0, 10))
    for frame in _INIT_FRAMES:
        await asyncio.sleep(FRAME)
        await _anim_edit(msg, frame)
    await asyncio.sleep(0.2)
    try: await msg.delete()
    except Exception: pass

    context.user_data["waiting_for_html"] = True
    await _reply_html(update.message,
        f"{_title('𝗦𝗘𝗡𝗗  𝗙𝗜𝗟𝗘  𝗢𝗥  𝗟𝗜𝗡𝗞', '⧉')}\n\n"
        "➤  𝚂𝚎𝚗𝚍 𝚢𝚘𝚞𝚛 𝚎𝚗𝚌𝚛𝚢𝚙𝚝𝚎𝚍 <b>.html</b> 𝚏𝚒𝚕𝚎,\n"
        "➤  𝚘𝚛 𝚙𝚊𝚜𝚝𝚎 𝚊 <b>𝚕𝚒𝚗𝚔</b> — 𝙸 𝚠𝚒𝚕𝚕 𝚏𝚎𝚝𝚌𝚑 𝚝𝚑𝚎 𝙷𝚃𝙼𝙻.\n\n"
        "◈  𝗦𝘂𝗽𝗽𝗼𝗿𝘁𝗲𝗱  ╌  <b>.html</b>  ·  <b>.htm</b>  ·  <b>link</b>\n\n"
        f"{RULE}\n"
        f"{_section('𝗔𝗨𝗧𝗢-𝗗𝗘𝗧𝗘𝗖𝗧𝗦')}\n"
        "◈  phpkobo  ·  HB ENC V1  ·  SAMRAT MC\n"
        "◈  BASE 777  ·  TMS CYBER  ·  RDX v7.1  ·  Server\n"
        "◈  HABIB V2  ·  BM engine  ·  TDX  ·  BJ_Devs\n"
        "◈  Byte XOR  ·  gz JSON  ·  BD AKASH  ·  s-eto  ·  +𝟑\n"
        "◈  ENG SAYED  ·  CyberBotHub HVM6\n"
        "♛  Dhiraj_Decoder Engine  ·  𝗣𝗥𝗘𝗠𝗜𝗨𝗠\n"
        "✦  STERLIGHT Engine\n"
        "♛  GX SHIELD Engine\n"
        "⬢  HHP DECODER\n"
        "⬢  OBFUSECURE Engine  ·  CodeGen+ Engine\n"
        "⬢  SEO CHECKER Engine  ·  ZHH Engine"
    )

# ── Per-engine progress messages ─────────────────────────────────────
# Every engine has its OWN message: distinct symbol, title, step labels
# and footer (the old per-engine system), in the current Unicode-symbol
# + font style. key -> (title, symbol, steps, footer)
_ENGINE_UI = {
    "phpkobo":   ("𝗣𝗛𝗣𝗞𝗢𝗕𝗢  𝗘𝗡𝗚𝗜𝗡𝗘", "⟡",
                  ["Detect phpkobo payload", "Unwrap Function layer",
                   "Decrypt bytes", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  phpkobo"),
    "tms_cyber": ("𝗧𝗠𝗦  𝗖𝗬𝗕𝗘𝗥  𝗘𝗡𝗚𝗜𝗡𝗘", "⛨",
                  ["Read TMS symbol map", "Reverse Base64 layers",
                   "XOR shift decrypt", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  TMS Cipher (Old + 9X + Premium)"),
    "custom":    ("𝗛𝗕  𝗘𝗡𝗖  𝗩𝟭  𝗘𝗡𝗚𝗜𝗡𝗘", "⬢",
                  ["Read HB cipher wrapper", "XOR decrypt payload",
                   "Clean nested scripts", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  HB ENC V1"),
    "samrat_mc": ("𝗦𝗔𝗠𝗥𝗔𝗧  𝗠𝗖  𝗘𝗡𝗚𝗜𝗡𝗘", "♛",
                  ["Read SAMRAT payload", "Derive key (KDF)",
                   "Decrypt blob layers", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  SAMRAT MC"),
    "base_777":  ("𝗕𝗔𝗦𝗘  𝟳𝟳𝟳  𝗘𝗡𝗚𝗜𝗡𝗘", "⧉",
                  ["Detect BASE 777 layers", "Decode 777 payload",
                   "Rebuild HTML", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  BASE 777"),
    "gz_json":   ("𝗚𝗭  𝗝𝗦𝗢𝗡  𝗘𝗡𝗚𝗜𝗡𝗘", "◈",
                  ["Read gz JSON payload", "Inflate gzip stream",
                   "Parse JSON wrapper", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  gz JSON"),
    "bj_devs":   ("𝗕𝗝_𝗗𝗘𝗩𝗦  𝗘𝗡𝗚𝗜𝗡𝗘", "⌘",
                  ["Locate BJ_Devs payload", "Reverse transform",
                   "Rebuild HTML", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  BJ_Devs"),
    "tdx":       ("𝗧𝗗𝗫  𝗘𝗡𝗚𝗜𝗡𝗘", "⍟",
                  ["Read _p1/_p2 payload", "RC4 decrypt layers",
                   "Strip token wrapper", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  HTMLOFFUSCATORPRO"),
    "habib_v2":  ("𝗛𝗔𝗕𝗜𝗕  𝗩𝟮  𝗘𝗡𝗚𝗜𝗡𝗘", "✦",
                  ["Read _pData / _symMap", "Derive sA sB sC seeds",
                   "Map symbols to bytes", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  HABIB V2 Cipher"),
    "shadow_vm": ("𝗕𝗠  𝗘𝗡𝗚𝗜𝗡𝗘", "⬣",
                  ["Load VM bytecode", "Run stack VM",
                   "Collect output HTML", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  BM engine"),
    "byte_xor":  ("𝗕𝗬𝗧𝗘  𝗫𝗢𝗥  𝗘𝗡𝗚𝗜𝗡𝗘", "⫸",
                  ["Read _k _s _b arrays", "Rolling XOR decrypt",
                   "Rebuild HTML", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  Byte XOR Rolling"),
    "xor_b64":   ("𝗫𝗢𝗥  𝗕𝗔𝗦𝗘𝟲𝟰  𝗘𝗡𝗚𝗜𝗡𝗘", "⬡",
                  ["Read K / D pair", "Base64 decode data",
                   "XOR with key", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  XOR + Base64"),
    "bd_akash":  ("𝗕𝗗  𝗔𝗞𝗔𝗦𝗛  𝗘𝗡𝗚𝗜𝗡𝗘", "➤",
                  ["Reverse AKASH payload", "Base64 decode",
                   "Rebuild HTML", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  BD AKASH"),
    "html_codegen": ("𝗛𝗧𝗠𝗟  𝗖𝗢𝗗𝗘𝗚𝗘𝗡  𝗘𝗡𝗚𝗜𝗡𝗘", "⸻",
                  ["Find unescape payload", "Unescape document.write",
                   "Rebuild HTML", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  html-code-generator"),
    "s_eto":     ("𝗦-𝗘𝗧𝗢  𝗘𝗡𝗚𝗜𝗡𝗘", "✚",
                  ["Scan s-eto tags", "Decode tag payloads",
                   "Remove wrapper tags", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  s-eto Tags"),
    "eval_atob": ("𝗘𝗩𝗔𝗟  𝗔𝗧𝗢𝗕  𝗘𝗡𝗚𝗜𝗡𝗘", "⟲",
                  ["Find eval/atob layer", "Decode Base64 script",
                   "Unwrap nested layers", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  Eval/atob unwrap"),
    "eng_sayed": ("𝗘𝗡𝗚  𝗦𝗔𝗬𝗘𝗗  𝗘𝗡𝗚𝗜𝗡𝗘", "✧",
                  ["Detect eng-protected-core", "Verify loader hash",
                   "Run sandbox decoder", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  ENG SAYED DEV"),
    "cyberbothub": ("𝗖𝗬𝗕𝗘𝗥𝗕𝗢𝗧𝗛𝗨𝗕  𝗘𝗡𝗚𝗜𝗡𝗘", "⬥",
                  ["Detect HVM6 payloads", "Run VM sandbox",
                   "Decrypt IJS1 scripts", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  CyberBotHub HVM6"),
    "dhiraj_decoder": ("♛  𝗗𝗛𝗜𝗥𝗔𝗝_𝗗𝗘𝗖𝗢𝗗𝗘𝗥  𝗘𝗡𝗚𝗜𝗡𝗘", "♛",
                  ["♛ Premium layer 1 opening", "◆ Premium layer 2 opening",
                   "⬢ JS layer full-clean", "✓ Full clean ready"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  Dhiraj_Decoder Engine · 𝗣𝗥𝗘𝗠𝗜𝗨𝗠"),
    "sterlight": ("✦  𝗦𝗧𝗘𝗥𝗟𝗜𝗚𝗛𝗧  𝗘𝗡𝗚𝗜𝗡𝗘", "✦",
                  ["Detect STERLIGHT signature", "Open hex payload layers",
                   "Reverse keystream + scatter", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  STERLIGHT Engine"),
    "gx_shield": ("♛  𝗚𝗫  𝗦𝗛𝗜𝗘𝗟𝗗  𝗘𝗡𝗚𝗜𝗡𝗘", "♛",
                  ["Detect GX SHIELD signature", "Open CJK payload layer",
                   "Reverse keystream + Base64", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  GX SHIELD Engine"),
    "hhp_decoder": ("⬢  𝗛𝗛𝗣  𝗗𝗘𝗖𝗢𝗗𝗘𝗥", "⬢",
                  ["Detect HHP signature", "Open symbol-block payload",
                   "Reverse S-box vault layers", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  HHP DECODER"),
    "obfusecure": ("⬢  𝗢𝗕𝗙𝗨𝗦𝗘𝗖𝗨𝗥𝗘  𝗘𝗡𝗚𝗜𝗡𝗘", "⬢",
                  ["Detect Obfusecure mode", "Open wrapper layer",
                   "Reverse entity/Base64/shift", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  OBFUSECURE Engine"),
    "codegen_plus": ("⬢  𝗖𝗢𝗗𝗘𝗚𝗘𝗡+  𝗘𝗡𝗚𝗜𝗡𝗘", "⬢",
                  ["Detect CodeGen+ wrapper", "Open unescape payload",
                   "Reverse Normal/Full/UTF-8", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  CodeGen+ Engine"),
    "seo_checker": ("⬢  𝗦𝗘𝗢  𝗖𝗛𝗘𝗖𝗞𝗘𝗥  𝗘𝗡𝗚𝗜𝗡𝗘", "⬢",
                  ["Detect SEO Checker mode", "Peel wrapper layers",
                   "Restore renamed classes", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  SEO CHECKER Engine"),
    "zhh":       ("⬢  𝗭𝗛𝗛  𝗘𝗡𝗚𝗜𝗡𝗘", "⬢",
                  ["Detect ZHH signature", "Open hex payload",
                   "Reverse Base64 + shift", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  ZHH Engine"),
    "rdx":       ("𝗥𝗗𝗫  𝗩𝟳.𝟭  𝗘𝗡𝗚𝗜𝗡𝗘", "⟁",
                  ["Detect RDX layers", "Run RDX decoder",
                   "Unwrap eval layers", "Save decoded file"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  RDX v7.1"),
    "server":    ("𝗦𝗘𝗥𝗩𝗘𝗥  𝗘𝗡𝗚𝗜𝗡𝗘", "◆",
                  ["Launch browser", "Render page",
                   "Read decoded HTML", "Capture preview"],
                  "◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  Server render"),
}
_ENGINE_PCTS = [25, 50, 80, 100]

def _engine_msg(key, cur, pct=None):
    title, symbol, steps, footer = _ENGINE_UI[key]
    if pct is None:
        pct = _ENGINE_PCTS[min(cur, len(steps) - 1)]
    return _progress_text(title, steps, cur, pct, symbol=symbol, footer=footer)

async def _play_engine(msg, key, indices):
    """Play this engine's own animation frames (fast timing, full sequence)."""
    for i in indices:
        await _anim_edit(msg, _engine_msg(key, i))
        await asyncio.sleep(FRAME)

# Back-compat builders (distinct per engine, as before)
_PK_STEPS = _ENGINE_UI["phpkobo"][2]
_RDX_STEPS = _ENGINE_UI["rdx"][2]
_SERVER_STEPS = _ENGINE_UI["server"][2]
_GENERIC_STEPS = ["Analyze encryption", "Decode layers",
                  "Save output", "Capture screenshot"]

def _pk_msg(cur):
    return _engine_msg("phpkobo", cur)

def _rdx_msg(cur):
    return _engine_msg("rdx", cur)

def _br_msg(idx):
    return _engine_msg("server", min(3, idx), pct=min(95, 15 + idx * 20))

async def _wait_with_progress(msg, task, engine_key, steps=None):
    """Animate this engine's own frames while real work runs; never delays it."""
    started = time.monotonic()
    while not task.done():
        elapsed = time.monotonic() - started
        pct = min(95, 15 + int(elapsed * 18))
        step = min(3, int(pct / 30))
        await _anim_edit(msg, _engine_msg(engine_key, step, pct=pct))
        try:
            await asyncio.wait_for(asyncio.shield(task), timeout=FRAME)
        except asyncio.TimeoutError:
            pass
    return await task

# ══════════════════════════════════════════════════════
#   LINK-TO-HTML FETCH  (added 2026-12-27 at user order)
#   Same HTML Decoder button, no new button: in the decode
#   waiting state the user may paste a link instead of an
#   .html file. The bot fetches the HTML itself — solving
#   the common AES cookie challenge (InfinityFree/0web
#   slowAES) and following meta-refresh redirects — then
#   the fetched HTML goes through the SAME decode pipeline.
#   Pure stdlib (no new dependency). SSRF-guarded: only
#   http/https, every hop's host must resolve to public IPs
#   only, connection is made to a validated IP (TLS SNI =
#   hostname), hops/time/size capped.
# ══════════════════════════════════════════════════════
_LINK_MAX_BYTES = 20 * 1024 * 1024   # same ceiling as Telegram file download
_LINK_MAX_HOPS = 10                  # redirects + meta refresh + challenge
_LINK_MAX_CHALLENGES = 3
_LINK_TIMEOUT_S = 60                 # whole fetch, all hops
_LINK_UA = ("Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36")
_URL_RE = re.compile(r"https?://[^\s<>\"']+", re.I)

class _LinkFetchError(Exception):
    """Clean, user-safe fetch failure (reason code only)."""
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason

# ── AES (decrypt only, pure Python) for the cookie challenge ──
def _gf_mul(a, b):
    p = 0
    for _ in range(8):
        if b & 1: p ^= a
        hi = a & 0x80
        a = (a << 1) & 0xFF
        if hi: a ^= 0x1B
        b >>= 1
    return p

def _build_aes_tables():
    exp = [0] * 512; log = [0] * 256; x = 1
    for i in range(255):
        exp[i] = x; log[x] = i
        x = _gf_mul(x, 3)
    for i in range(255, 512): exp[i] = exp[i - 255]
    sbox = [0] * 256; inv_sbox = [0] * 256
    for i in range(256):
        inv = 0 if i == 0 else exp[255 - log[i]]
        s = inv
        for r in (1, 2, 3, 4):
            s ^= ((inv << r) | (inv >> (8 - r))) & 0xFF
        s = (s ^ 0x63) & 0xFF
        sbox[i] = s; inv_sbox[s] = i
    return sbox, inv_sbox

_AES_SBOX, _AES_INV_SBOX = _build_aes_tables()

def _aes_expand_key(key):
    nk = len(key) // 4
    if nk not in (4, 6, 8):
        raise ValueError("bad AES key size")
    nr = nk + 6
    words = [list(key[i * 4:(i + 1) * 4]) for i in range(nk)]
    rcon = 1
    for i in range(nk, 4 * (nr + 1)):
        temp = list(words[i - 1])
        if i % nk == 0:
            temp = [_AES_SBOX[temp[1]] ^ rcon, _AES_SBOX[temp[2]],
                    _AES_SBOX[temp[3]], _AES_SBOX[temp[0]]]
            rcon = _gf_mul(rcon, 2)
        elif nk > 6 and i % nk == 4:
            temp = [_AES_SBOX[b] for b in temp]
        words.append([words[i - nk][j] ^ temp[j] for j in range(4)])
    return words, nr

def _aes_decrypt_block(block, words, nr):
    s = list(block)  # column-major state, index = col*4 + row
    def add_rk(rnd):
        for c in range(4):
            w = words[rnd * 4 + c]
            for r in range(4):
                s[c * 4 + r] ^= w[r]
    def inv_shift_sub():
        t = list(s)
        for r in range(4):
            for c in range(4):
                s[c * 4 + r] = _AES_INV_SBOX[t[((c - r) % 4) * 4 + r]]
    def inv_mix():
        for c in range(4):
            a = s[c * 4:c * 4 + 4]
            s[c * 4 + 0] = _gf_mul(a[0], 14) ^ _gf_mul(a[1], 11) ^ _gf_mul(a[2], 13) ^ _gf_mul(a[3], 9)
            s[c * 4 + 1] = _gf_mul(a[0], 9) ^ _gf_mul(a[1], 14) ^ _gf_mul(a[2], 11) ^ _gf_mul(a[3], 13)
            s[c * 4 + 2] = _gf_mul(a[0], 13) ^ _gf_mul(a[1], 9) ^ _gf_mul(a[2], 14) ^ _gf_mul(a[3], 11)
            s[c * 4 + 3] = _gf_mul(a[0], 11) ^ _gf_mul(a[1], 13) ^ _gf_mul(a[2], 9) ^ _gf_mul(a[3], 14)
    add_rk(nr)
    for rnd in range(nr - 1, 0, -1):
        inv_shift_sub(); add_rk(rnd); inv_mix()
    inv_shift_sub(); add_rk(0)
    return bytes(s)

def _aes_cbc_decrypt(cipher, key, iv):
    if len(iv) != 16 or not cipher or len(cipher) % 16:
        raise ValueError("bad AES-CBC input")
    words, nr = _aes_expand_key(key)
    out = bytearray(); prev = iv
    for i in range(0, len(cipher), 16):
        blk = cipher[i:i + 16]
        dec = _aes_decrypt_block(blk, words, nr)
        out += bytes(d ^ p for d, p in zip(dec, prev))
        prev = blk
    return bytes(out)

# ── AES cookie challenge (slowAES hosting protection) ──
# Page shape: var a=toNumbers("hex"),b=toNumbers("hex"),c=toNumbers("hex");
# document.cookie="__test="+toHex(slowAES.decrypt(c,2,a,b))+"; ...";
# location.href="http://host/?i=1";
# We parse it statically — page JS is never executed.
_CHAL_VAR_RE = re.compile(
    r"([A-Za-z_$][\w$]*)\s*=\s*toNumbers\(\s*[\"']([0-9a-fA-F]+)[\"']\s*\)")
_CHAL_COOKIE_RE = re.compile(
    r"document\.cookie\s*=\s*[\"']([^\"'=;]+)=[\"']\s*\+\s*"
    r"(?:toHex\s*\(\s*)?(?:slowAES\.)?decrypt\s*\(\s*"
    r"([A-Za-z_$][\w$]*)\s*,\s*2\s*,\s*([A-Za-z_$][\w$]*)\s*,\s*"
    r"([A-Za-z_$][\w$]*)\s*\)")
_CHAL_LOC_RE = re.compile(
    r"location(?:\.href)?\s*=\s*[\"']([^\"']+)[\"']"
    r"|location\.replace\(\s*[\"']([^\"']+)[\"']\s*\)")

def _solve_aes_challenge(html):
    """Return (cookie_name, cookie_value, next_url_or_None) or None."""
    if "toNumbers" not in html or "decrypt" not in html \
            or "document.cookie" not in html:
        return None
    vals = {m.group(1): m.group(2) for m in _CHAL_VAR_RE.finditer(html)}
    m = _CHAL_COOKIE_RE.search(html)
    if not m or len(vals) < 3:
        return None
    name, c_var, k_var, iv_var = m.groups()
    try:
        cipher = bytes.fromhex(vals[c_var])
        key = bytes.fromhex(vals[k_var])
        iv = bytes.fromhex(vals[iv_var])
        plain = _aes_cbc_decrypt(cipher, key, iv)
    except Exception:
        return None
    if not plain:
        return None
    nxt = None
    lm = _CHAL_LOC_RE.search(html)
    if lm:
        nxt = lm.group(1) or lm.group(2)
    return name.strip(), plain.hex(), nxt

_META_REFRESH_RE = re.compile(
    r"<meta\b[^>]*http-equiv\s*=\s*[\"']?\s*refresh\s*[\"']?[^>]*>",
    re.I)
_META_CONTENT_RE = re.compile(
    r"content\s*=\s*(?:\"([^\"]*)\"|'([^']*)'|([^\s>]+))", re.I)

def _meta_refresh_target(html, base_url):
    """Meta Refresh Flow: return absolute target URL or None."""
    m = _META_REFRESH_RE.search(html[:200000])
    if not m:
        return None
    cm = _META_CONTENT_RE.search(m.group(0))
    if not cm:
        return None
    content = next(g for g in cm.groups() if g is not None)
    content = _html_unescape(content).strip()
    delay_s, _, rest = content.partition(";")
    try:
        delay = float(delay_s.strip() or 0)
    except ValueError:
        delay, rest = 0, content
    rest = rest.strip()
    um = re.match(r"url\s*=\s*(.+)$", rest, re.I)
    target = (um.group(1) if um else rest).strip().strip("\"'")
    if not target:
        return None
    absolute = urllib.parse.urljoin(base_url, target)
    # A slow self-refresh is a real page, not a redirect flow.
    if absolute == base_url and delay > 0:
        return None
    return absolute

def _validate_link_url(url):
    """Parse + scheme/host checks. Returns ParseResult."""
    try:
        p = urllib.parse.urlparse(url.strip())
    except Exception:
        raise _LinkFetchError("invalid")
    if p.scheme not in ("http", "https") or not p.hostname:
        raise _LinkFetchError("invalid")
    if p.username or p.password:
        raise _LinkFetchError("invalid")  # never carry/echo credentials
    return p

def _resolve_public_ips(host, port, resolver=None):
    """All resolved IPs must be public — else SSRF-block the hop."""
    if resolver is not None:
        infos = resolver(host, port)
    else:
        try:
            infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
        except Exception:
            raise _LinkFetchError("dns")
    ips = []
    for info in infos:
        ip = info[4][0]
        try:
            addr = ipaddress.ip_address(ip)
        except ValueError:
            raise _LinkFetchError("blocked")
        if (addr.is_private or addr.is_loopback or addr.is_link_local
                or addr.is_multicast or addr.is_reserved
                or addr.is_unspecified):
            raise _LinkFetchError("blocked")
        if ip not in ips:
            ips.append(ip)
    if not ips:
        raise _LinkFetchError("dns")
    return ips

def _http_get_once(url, cookies, timeout, opener=None, resolver=None):
    """One GET hop. Returns (status, headers_lower_dict, body_bytes).

    Connects to a validated public IP directly (no DNS-rebinding gap);
    TLS SNI + Host header carry the real hostname.
    """
    if opener is not None:
        return opener(url, cookies, timeout)
    p = _validate_link_url(url)
    host = p.hostname
    port = p.port or (443 if p.scheme == "https" else 80)
    ips = _resolve_public_ips(host, port, resolver=resolver)
    path = p.path or "/"
    if p.query:
        path += "?" + p.query
    headers = {
        "Host": host if (p.scheme, port) in (("https", 443), ("http", 80))
                else f"{host}:{port}",
        "User-Agent": _LINK_UA,
        "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,bn;q=0.8",
        "Accept-Encoding": "identity",
        "Connection": "close",
    }
    if cookies:
        headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in cookies.items())
    last_err = None
    for ip in ips:
        conn = None
        try:
            family = socket.AF_INET6 if ":" in ip else socket.AF_INET
            sock = socket.socket(family, socket.SOCK_STREAM)
            sock.settimeout(timeout)
            sock.connect((ip, port))
            if p.scheme == "https":
                ctx = ssl.create_default_context()
                sock = ctx.wrap_socket(sock, server_hostname=host)
            conn = http.client.HTTPConnection(ip, port, timeout=timeout)
            conn.sock = sock
            conn.request("GET", path, headers=headers)
            resp = conn.getresponse()
            body = bytearray()
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                body += chunk
                if len(body) > _LINK_MAX_BYTES:
                    raise _LinkFetchError("too_large")
            hdrs = {}
            for k, v in resp.getheaders():
                hdrs.setdefault(k.lower(), []).append(v)
            return resp.status, hdrs, bytes(body)
        except _LinkFetchError:
            raise
        except Exception as e:
            last_err = e
        finally:
            if conn is not None:
                try: conn.close()
                except Exception: pass
    logger.warning(f"Link fetch connect failed host={host} err={last_err}")
    raise _LinkFetchError("connect")

def _store_cookies(jar, host, headers):
    for raw in headers.get("set-cookie", []):
        first = raw.split(";", 1)[0].strip()
        if "=" in first:
            k, v = first.split("=", 1)
            jar.setdefault(host, {})[k.strip()] = v.strip()

def _looks_like_html(text, content_type=""):
    head = text[:4096].lstrip("\ufeff \t\r\n").lower()
    if head.startswith(("<!doctype html", "<html", "<head", "<body",
                        "<script", "<meta", "<!--", "<title", "<div",
                        "<span", "<table", "<form", "<a ", "<p>", "<p ")):
        return True
    if "<html" in head or "<script" in head or "<body" in head:
        return True
    return "text/html" in (content_type or "") and "<" in head

def _fetch_link_html_sync(url, events=None, opener=None, resolver=None):
    """Fetch HTML from a link: redirects + AES cookie challenge
    auto-solve + meta refresh flow. Returns (html_text, final_url).
    Raises _LinkFetchError with a clean reason code."""
    if events is None:
        events = []
    deadline = time.monotonic() + _LINK_TIMEOUT_S
    jar = {}                     # host -> {name: value}
    current = url.strip()
    challenges = 0
    for hop in range(_LINK_MAX_HOPS + 1):
        p = _validate_link_url(current)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise _LinkFetchError("timeout")
        if opener is None or resolver is not None:
            # SSRF: revalidate every hop (redirect/refresh/challenge).
            _resolve_public_ips(
                p.hostname,
                p.port or (443 if p.scheme == "https" else 80),
                resolver=resolver)
        cookies = dict(jar.get(p.hostname, {}))
        status, headers, body = _http_get_once(
            current, cookies, timeout=min(30, remaining),
            opener=opener, resolver=resolver)
        if len(body) > _LINK_MAX_BYTES:
            raise _LinkFetchError("too_large")
        _store_cookies(jar, p.hostname, headers)
        if status in (301, 302, 303, 307, 308):
            loc = (headers.get("location") or [None])[0]
            if not loc:
                raise _LinkFetchError("http")
            events.append("redirect")
            current = urllib.parse.urljoin(current, loc)
            continue
        if status != 200:
            raise _LinkFetchError("http")
        if (headers.get("content-encoding") or [""])[0].lower() == "gzip":
            try:
                body = zlib.decompress(body, 16 + zlib.MAX_WBITS)
            except Exception:
                raise _LinkFetchError("bad_content")
            if len(body) > _LINK_MAX_BYTES:
                raise _LinkFetchError("too_large")
        charset = "utf-8"
        ctype = (headers.get("content-type") or [""])[0]
        cm = re.search(r"charset=([\w\-]+)", ctype, re.I)
        if cm:
            charset = cm.group(1)
        try:
            text = body.decode(charset, errors="replace")
        except (LookupError, ValueError):
            text = body.decode("utf-8", errors="replace")

        # AES Cookies Challenge Auto Solve
        solved = _solve_aes_challenge(text)
        if solved is not None:
            challenges += 1
            if challenges > _LINK_MAX_CHALLENGES:
                raise _LinkFetchError("challenge")
            name, value, nxt = solved
            jar.setdefault(p.hostname, {})[name] = value
            events.append("challenge")
            current = urllib.parse.urljoin(current, nxt) if nxt else current
            continue

        # Meta Refresh Flow
        target = _meta_refresh_target(text, current)
        if target and target != current:
            events.append("refresh")
            current = target
            continue

        if not _looks_like_html(text, ctype):
            raise _LinkFetchError("not_html")
        events.append("received")
        return text, current
    raise _LinkFetchError("too_many_hops")

def _link_filename(url):
    p = urllib.parse.urlparse(url)
    base = urllib.parse.unquote(p.path.rstrip("/").rsplit("/", 1)[-1])
    if not (base.lower().endswith(".html") or base.lower().endswith(".htm")):
        base = (p.hostname or "link") + ".html"
    base = re.sub(r"[^A-Za-z0-9._\-]+", "_", base).strip("._") or "link.html"
    if not (base.lower().endswith(".html") or base.lower().endswith(".htm")):
        base += ".html"
    return base[:80]

def _fetch_anim_text(events, pct, done=False):
    steps = ["Fetch HTML from link"]
    if "challenge" in events:
        steps.append("Solve AES cookie challenge")
    if "refresh" in events or "redirect" in events:
        steps.append("Follow meta refresh flow")
    steps.append("HTML received")
    if done:
        cur = len(steps)
    elif "challenge" in events or "refresh" in events or "redirect" in events:
        cur = len(steps) - 2
    else:
        cur = 0
    return _progress_text("𝗟𝗜𝗡𝗞  𝗙𝗘𝗧𝗖𝗛", steps, cur, pct,
                          symbol="➤",
                          footer="◈  𝗠𝗼𝗱𝗲  ╌  Link → HTML")

async def _do_link_decode(update, context, url):
    """Fetch animation first (covers challenge/refresh steps), then
    the normal decode pipeline with its own animation, then
    screenshot FIRST and decoded file after — exactly as before."""
    events = []
    msg = await _reply_html(update.message, _fetch_anim_text(events, 10))
    try:
        await context.bot.send_chat_action(
            update.effective_chat.id, ChatAction.TYPING)
    except Exception:
        pass
    task = asyncio.create_task(
        asyncio.to_thread(_fetch_link_html_sync, url, events))
    started = time.monotonic()
    while not task.done():
        await asyncio.sleep(FRAME)
        if task.done():
            break
        pct = min(90, 15 + int((time.monotonic() - started) * 18))
        await _anim_edit(msg, _fetch_anim_text(events, pct))
    try:
        html, final_url = await task
    except _LinkFetchError as e:
        logger.warning(f"Link fetch failed reason={e.reason}")
        details = {
            "invalid": "𝚃𝚑𝚒𝚜 𝚕𝚒𝚗𝚔 𝚒𝚜 𝚗𝚘𝚝 𝚟𝚊𝚕𝚒𝚍.",
            "blocked": "𝚃𝚑𝚒𝚜 𝚕𝚒𝚗𝚔 𝚌𝚊𝚗𝚗𝚘𝚝 𝚋𝚎 𝚏𝚎𝚝𝚌𝚑𝚎𝚍.",
            "dns": "𝚃𝚑𝚎 𝚜𝚒𝚝𝚎 𝚌𝚘𝚞𝚕𝚍 𝚗𝚘𝚝 𝚋𝚎 𝚛𝚎𝚊𝚌𝚑𝚎𝚍.",
            "connect": "𝚃𝚑𝚎 𝚜𝚒𝚝𝚎 𝚌𝚘𝚞𝚕𝚍 𝚗𝚘𝚝 𝚋𝚎 𝚛𝚎𝚊𝚌𝚑𝚎𝚍.",
            "timeout": "𝙵𝚎𝚝𝚌𝚑 𝚝𝚒𝚖𝚎𝚍 𝚘𝚞𝚝. 𝚃𝚑𝚎 𝚜𝚒𝚝𝚎 𝚝𝚘𝚘𝚔 𝚝𝚘𝚘 𝚕𝚘𝚗𝚐.",
            "too_large": "𝚃𝚑𝚎 𝚙𝚊𝚐𝚎 𝚒𝚜 𝚝𝚘𝚘 𝚕𝚊𝚛𝚐𝚎 𝚝𝚘 𝚏𝚎𝚝𝚌𝚑.",
            "not_html": "𝚃𝚑𝚒𝚜 𝚕𝚒𝚗𝚔 𝚍𝚘𝚎𝚜 𝚗𝚘𝚝 𝚐𝚒𝚟𝚎 𝚊𝚗 𝙷𝚃𝙼𝙻 𝚙𝚊𝚐𝚎.",
            "challenge": "𝚃𝚑𝚎 𝚜𝚒𝚝𝚎 𝚋𝚕𝚘𝚌𝚔𝚎𝚍 𝚝𝚑𝚎 𝚏𝚎𝚝𝚌𝚑.",
            "too_many_hops": "𝚃𝚑𝚎 𝚕𝚒𝚗𝚔 𝚛𝚎𝚍𝚒𝚛𝚎𝚌𝚝𝚜 𝚝𝚘𝚘 𝚖𝚊𝚗𝚢 𝚝𝚒𝚖𝚎𝚜.",
        }
        detail = details.get(e.reason, "𝚃𝚑𝚎 𝙷𝚃𝙼𝙻 𝚌𝚘𝚞𝚕𝚍 𝚗𝚘𝚝 𝚋𝚎 𝚏𝚎𝚝𝚌𝚑𝚎𝚍 𝚏𝚛𝚘𝚖 𝚝𝚑𝚒𝚜 𝚕𝚒𝚗𝚔.")
        host = urllib.parse.urlparse(url).hostname or "link"
        failure_caption = (
            f"{_title('𝗗𝗘𝗖𝗢𝗗𝗘  𝗙𝗔𝗜𝗟𝗘𝗗', '✕')}\n\n"
            f"◈  𝗟𝗶𝗻𝗸    ╌  <code>{_esc(host)}</code>\n"
            f"✕  {detail}\n\n"
            f"{RULE}\n"
            "➤  𝙿𝚕𝚎𝚊𝚜𝚎 𝚝𝚛𝚢 𝚊𝚐𝚊𝚒𝚗 𝚠𝚒𝚝𝚑 𝚊 𝚟𝚊𝚕𝚒𝚍 𝚕𝚒𝚗𝚔 𝚘𝚛 .𝚑𝚝𝚖𝚕 𝚏𝚒𝚕𝚎.")
        try: await msg.delete()
        except Exception: pass
        try:
            await _send_banner(context.bot, update.effective_chat.id,
                               "failed", failure_caption)
        except Exception as banner_e:
            logger.warning(f"Failed-banner send failed: {banner_e}")
            await _reply_html(update.message, failure_caption)
        return
    except Exception as e:
        logger.error(f"Link fetch error: {type(e).__name__}")
        try: await msg.delete()
        except Exception: pass
        await _reply_html(update.message,
            "✕  𝚃𝚑𝚎 𝙷𝚃𝙼𝙻 𝚌𝚘𝚞𝚕𝚍 𝚗𝚘𝚝 𝚋𝚎 𝚏𝚎𝚝𝚌𝚑𝚎𝚍 𝚏𝚛𝚘𝚖 𝚝𝚑𝚒𝚜 𝚕𝚒𝚗𝚔.\n"
            "➤  𝙿𝚕𝚎𝚊𝚜𝚎 𝚝𝚛𝚢 𝚊𝚐𝚊𝚒𝚗 𝚠𝚒𝚝𝚑 𝚊 𝚟𝚊𝚕𝚒𝚍 𝚕𝚒𝚗𝚔 𝚘𝚛 .𝚑𝚝𝚖𝚕 𝚏𝚒𝚕𝚎.")
        return
    # Fetch animation completes, then decode animation starts.
    await _anim_edit(msg, _fetch_anim_text(events, 100, done=True))
    await asyncio.sleep(0.25)
    try: await msg.delete()
    except Exception: pass
    await _do_decode(update, context, None, _link_filename(final_url),
                     raw_text=html, from_link=True)

# ══════════════════════════════════════════════════════
#   ALREADY-DECODED CHECK  (added 2026-12-27 at user order)
#   Before decoding, check whether any encryption exists.
#   - Any engine detects            -> encrypted, decode as before.
#   - No engine + plain readable HTML -> already decoded:
#     file = GIF + message only (no file sent);
#     link = GIF + message, then fetched HTML as index.html.
#   - No engine + suspicious markers -> unknown encryption:
#     Server fallback, then decode-failed as before. Never
#     falsely claim "no encryption" for those.
# ══════════════════════════════════════════════════════
def _any_engine_detects(raw):
    detectors = [detect_zhh, detect_codegen_plus, detect_hhp_decoder, detect_gx_shield, detect_sterlight, detect_dhiraj_decoder, detect_eng_sayed,
                 detect_seo_checker, detect_obfusecure,
                 detect_cyberbothub,
                 detect_phpkobo,
                 detect_tms_cyber, detect_custom_cipher, detect_samrat_mc,
                 detect_base_777, detect_rdx]
    detectors += [detect for detect, *_ in _EXTRA_ENGINES]
    for detect in detectors:
        try:
            if detect(raw):
                return True
        except Exception:
            continue
    return False

_PROTECTOR_MARKERS = re.compile(
    r"credit[_ ]?guard|eng-protected|protected\s+by|html\s*obfuscat|gx shield official|gxStage|@hhp_vip|master web toolkit|__m6_p_hash__|zhh html encrypter|encrypted by zhh|html-code-generator\.com|obfusecure|seowebchecker|"
    r"encrypt(?:ed|ion)?\s+(?:by|with)|__mahde|octet-stream|"
    r"@\w*(?:encrypt|obfuscat|protector)\w*|slowAES|toNumbers\s*\(",
    re.I)

def _is_plain_html(raw):
    """True only for clearly readable, unencrypted HTML.

    Conservative: any strong obfuscation/encryption marker makes it
    not-plain, so unknown-encrypted files go to Server/decode-failed
    instead of a false 'no encryption' message. Normal pages with
    small atob use or minified-but-readable JS stay plain.
    """
    if not raw or len(raw.strip()) < 40:
        return False
    low = raw.lower()
    # Must look like an HTML document, not a payload blob.
    if "<html" not in low and "<!doctype html" not in low:
        return False
    if "</html>" not in low and "<body" not in low:
        return False
    if _PROTECTOR_MARKERS.search(raw):
        return False
    # Strip data URIs (embedded images/fonts) before blob checks.
    text = re.sub(r"data:[^\"')\s]{200,}", "data:", raw)
    # obfuscator.io-style identifiers everywhere.
    if len(re.findall(r"\b_0x[0-9a-fA-F]{3,}\b", text)) >= 20:
        return False
    # Long encoded blobs inside scripts (base64 / hex / %-encoded).
    for m in re.finditer(r"<script\b[^>]*>([\s\S]*?)</script>", text, re.I):
        body = m.group(1)
        if re.search(r"[\"'][A-Za-z0-9+/=_-]{2000,}[\"']", body):
            return False
        if re.search(r"[\"'][0-9a-fA-F]{2000,}[\"']", body):
            return False
        if re.search(r"(?:atob|unescape|decodeURIComponent)\s*\(\s*[\"'][^\"']{500,}[\"']", body):
            return False
        if re.search(r"document\.write(?:ln)?\s*\(\s*(?!['\"]<)", body) and \
                re.search(r"eval|atob|fromCharCode|unescape|decodeURIComponent", body):
            return False
        if len(re.findall(r"fromCharCode", body)) >= 3 and \
                re.search(r"\bfor\s*\(|\bwhile\s*\(", body):
            return False
        # Big numeric byte arrays = packed payload.
        for arr in re.finditer(r"\[([\d,\s]{2000,})\]", body):
            if arr.group(1).count(",") >= 500:
                return False
        # eval of anything non-trivial in a script with encoded data.
        if re.search(r"\beval\s*\(", body) and \
                re.search(r"[\"'][A-Za-z0-9+/=%]{300,}[\"']", body):
            return False
    # Payload-only script types with big bodies.
    if re.search(r"<script\b[^>]*type\s*=\s*[\"'](?:text/plain|application/octet-stream)[\"'][^>]*>\s*\S{500,}",
                 raw, re.I):
        return False
    # Visible/readable content: title, body text, or readable markup.
    visible = re.sub(r"<script\b[\s\S]*?</script>|<style\b[\s\S]*?</style>",
                     " ", raw, flags=re.I)
    visible = _html_unescape(re.sub(r"<[^>]+>", " ", visible))
    visible = re.sub(r"\s+", " ", visible).strip()
    tags = len(re.findall(r"<(?:div|p|span|a|h[1-6]|button|input|section|"
                          r"header|footer|main|ul|li|table|form|img)\b", low))
    if len(visible) >= 20 or tags >= 3:
        return True
    # App-shell page: little text but readable markup + normal scripts.
    return bool(re.search(r"<title[^>]*>\s*\S", low)) and tags >= 1

async def _send_already_decoded(update, context, fname, raw, from_link):
    """GIF + already-decoded message. File case: nothing else.
    Link case: fetched HTML after, named exactly index.html.
    No screenshot either way; no stats increment (no decode ran)."""
    caption = (
        f"{_title('𝗡𝗢  𝗘𝗡𝗖𝗥𝗬𝗣𝗧𝗜𝗢𝗡', '✓')}\n\n"
        "✓  𝗔𝗟𝗥𝗘𝗔𝗗𝗬  𝗗𝗘𝗖𝗢𝗗𝗘𝗗\n\n"
        "◆  𝚃𝚑𝚎𝚛𝚎 𝚒𝚜 𝚗𝚘 𝚎𝚗𝚌𝚛𝚢𝚙𝚝𝚒𝚘𝚗 𝚒𝚗𝚜𝚒𝚍𝚎 𝚝𝚑𝚒𝚜 𝙷𝚃𝙼𝙻.\n"
        "◆  𝙸𝚝 𝚒𝚜 𝚊𝚕𝚛𝚎𝚊𝚍𝚢 𝚍𝚎𝚌𝚘𝚍𝚎𝚍 𝚏𝚛𝚘𝚖 𝚋𝚎𝚏𝚘𝚛𝚎.\n\n"
        f"{RULE}\n"
    )
    if from_link:
        caption += "➤  𝙵𝚎𝚝𝚌𝚑𝚎𝚍 𝙷𝚃𝙼𝙻 𝚒𝚜 𝚋𝚎𝚕𝚘𝚠 𝚊𝚜 <code>index.html</code>"
    else:
        caption += (f"◈  𝗙𝗶𝗹𝗲    ╌  <code>{_esc(fname)}</code>\n"
                    "➤  𝚂𝚎𝚗𝚍 𝚊𝚗 𝚎𝚗𝚌𝚛𝚢𝚙𝚝𝚎𝚍 .𝚑𝚝𝚖𝚕 𝚏𝚒𝚕𝚎 𝚘𝚛 𝚕𝚒𝚗𝚔 𝚝𝚘 𝚍𝚎𝚌𝚘𝚍𝚎.")
    await _send_banner(context.bot, update.effective_chat.id,
                       "already", caption)
    if from_link:
        import io
        doc = io.BytesIO(raw.encode("utf-8"))
        doc.name = "index.html"
        await update.message.reply_document(
            document=doc, filename="index.html",
            caption=_premiumize(
                f"{_title('𝗔𝗟𝗥𝗘𝗔𝗗𝗬  𝗗𝗘𝗖𝗢𝗗𝗘𝗗', '✓')}\n\n"
                "◈  𝗙𝗶𝗹𝗲    ╌  <code>index.html</code>\n"
                f"{RULE}\n"
                "✓  𝙽𝚘 𝚎𝚗𝚌𝚛𝚢𝚙𝚝𝚒𝚘𝚗 𝚏𝚘𝚞𝚗𝚍 𝚒𝚗𝚜𝚒𝚍𝚎"
            ),
            parse_mode=ParseMode.HTML,
        )

# ══════════════════════════════════════════════════════
#   DECODE PROCESS  (automatic engine detection)
# ══════════════════════════════════════════════════════
async def _do_decode(update, context, doc, fname, raw_text=None, from_link=False):
    started = time.monotonic()
    # No decode animation yet: first check whether encryption exists
    # at all (already-decoded HTML gets GIF + message, no decode run).
    msg = None
    try:
        await context.bot.send_chat_action(update.effective_chat.id, ChatAction.TYPING)
    except Exception:
        pass

    try:
        with tempfile.TemporaryDirectory() as tmp:
            in_path  = os.path.join(tmp, fname)
            if raw_text is not None:
                with open(in_path, "w", encoding="utf-8") as f:
                    f.write(raw_text)
            else:
                file_obj = await context.bot.get_file(doc.file_id)
                await file_obj.download_to_drive(in_path)
            base     = fname.rsplit(".", 1)
            out_name = f"{base[0]}_decoded.{base[1]}" if len(base) == 2 else f"{fname}_decoded"
            out_path = os.path.join(tmp, out_name)

            with open(in_path, "r", encoding="utf-8", errors="replace") as f: raw = f.read()

            # ── Already-decoded check (user order 2026-12-27) ──────
            # No engine detects + plain readable HTML = no encryption.
            # File: GIF + message only. Link: GIF + message, then the
            # fetched HTML as index.html. Suspicious HTML falls
            # through to Server / decode-failed below.
            if not _any_engine_detects(raw) and _is_plain_html(raw):
                await _send_already_decoded(update, context, fname, raw,
                                            from_link)
                return

            msg = await _reply_html(update.message, _progress_text(
                "𝗛𝗧𝗠𝗟  𝗗𝗘𝗖𝗢𝗗𝗘𝗥",
                ["Receive file", "Analyze encryption", "Decode", "Send result"], 0, 10))

            decoded    = None
            screenshot = None
            preview_done = False   # screenshot already attempted (Server path)
            method     = ""
            engine_key = "server"
            tms_cyber = detect_tms_cyber(raw)

            if not (detect_base_777(raw) or detect_samrat_mc(raw) or tms_cyber):
                await _anim_edit(msg, _progress_text(
                    "𝗛𝗧𝗠𝗟  𝗗𝗘𝗖𝗢𝗗𝗘𝗥",
                    ["Receive file", "Analyze encryption", "Decode", "Send result"], 1, 30))
                await asyncio.sleep(FRAME)

            async def _static_engine(key, decode_fn, method_name, stats_key):
                """Play this engine's own animation around a static decode."""
                await _play_engine(msg, key, [0, 1])
                result = decode_fn(raw)
                await _play_engine(msg, key, [2])
                with open(out_path, "w", encoding="utf-8") as f: f.write(result)
                await _play_engine(msg, key, [3])
                db["stats"][stats_key] = db["stats"].get(stats_key, 0) + 1
                return result, method_name, key

            # ── ENGINES 19+20: ENG SAYED / CyberBotHub (Node sandbox) ──
            # Specific markers first; failure falls through to the
            # existing chain below (decoded stays None).
            _sandbox_engine = None
            if detect_zhh(raw):
                _sandbox_engine = ("zhh", decode_zhh,
                                   "ZHH Engine")
            elif detect_codegen_plus(raw):
                _sandbox_engine = ("codegen_plus", decode_codegen_plus,
                                   "CodeGen+ Engine")
            elif detect_hhp_decoder(raw):
                _sandbox_engine = ("hhp_decoder", decode_hhp_decoder,
                                   "HHP DECODER")
            elif detect_gx_shield(raw):
                _sandbox_engine = ("gx_shield", decode_gx_shield,
                                   "GX SHIELD Engine")
            elif detect_sterlight(raw):
                _sandbox_engine = ("sterlight", decode_sterlight,
                                   "STERLIGHT Engine")
            elif detect_dhiraj_decoder(raw):
                _sandbox_engine = ("dhiraj_decoder", decode_dhiraj_decoder,
                                   "Dhiraj_Decoder Engine")
            elif detect_eng_sayed(raw):
                _sandbox_engine = ("eng_sayed", decode_eng_sayed,
                                   "ENG SAYED Engine")
            elif detect_cyberbothub(raw):
                _sandbox_engine = ("cyberbothub", decode_cyberbothub,
                                   "CyberBotHub HVM6 Engine")
            elif detect_seo_checker(raw):
                _sandbox_engine = ("seo_checker", decode_seo_checker,
                                   "SEO CHECKER Engine")
            elif detect_obfusecure(raw):
                _sandbox_engine = ("obfusecure", decode_obfusecure,
                                   "OBFUSECURE Engine")
            if _sandbox_engine:
                _sb_key, _sb_decode, _sb_method = _sandbox_engine
                _sb_task = asyncio.create_task(_sb_decode(in_path, out_path))
                _premium_msg = None
                if _sb_key == "dhiraj_decoder":
                    # Premium animation runs alongside the real decode
                    # (task already started), so it adds no decode delay.
                    try:
                        _premium_msg = await _send_banner(
                            context.bot, update.effective_chat.id, "dhiraj",
                            f"{_title('♛  𝗣𝗥𝗘𝗠𝗜𝗨𝗠  𝗗𝗘𝗖𝗢𝗗𝗘𝗥', '♛')}\n\n"
                            "♛  <b>Dhiraj_Decoder Engine</b>\n\n"
                            "◆  Layer 1 opening\n"
                            "◆  Layer 2 opening\n"
                            "⬢  JS layer full-clean\n"
                            "✓  Full clean ready\n\n"
                            f"{RULE}\n"
                            "✦  𝗣𝗥𝗘𝗠𝗜𝗨𝗠  ╌  layer by layer decode")
                    except Exception as premium_e:
                        logger.warning(f"Premium banner failed: {premium_e}")
                await _play_engine(msg, _sb_key, [0, 1, 2])
                if not _sb_task.done():
                    try:
                        await _wait_with_progress(msg, _sb_task, _sb_key)
                    except Exception:
                        pass  # handled by the fallback boundary below
                try:
                    decoded = await _sb_task
                    method = _sb_method
                    engine_key = _sb_key
                    with open(out_path, "w", encoding="utf-8") as f:
                        f.write(decoded)
                    db["stats"][_sb_key] = db["stats"].get(_sb_key, 0) + 1
                    await _play_engine(msg, _sb_key, [3])
                except _PasswordRequired:
                    try: await msg.delete()
                    except Exception: pass
                    await _reply_html(update.message,
                        f"{_title('𝗣𝗔𝗦𝗦𝗪𝗢𝗥𝗗  𝗥𝗘𝗤𝗨𝗜𝗥𝗘𝗗', '⛨')}\n\n"
                        "⛨  𝚃𝚑𝚒𝚜 𝚏𝚒𝚕𝚎 𝚒𝚜 𝚙𝚊𝚜𝚜𝚠𝚘𝚛𝚍 𝚙𝚛𝚘𝚝𝚎𝚌𝚝𝚎𝚍\n"
                        "➤  (ZHH password mode). 𝙸𝚝 𝚌𝚊𝚗 𝚘𝚗𝚕𝚢 𝚋𝚎\n"
                        "➤  𝚍𝚎𝚌𝚘𝚍𝚎𝚍 𝚠𝚒𝚝𝚑 𝚝𝚑𝚎 𝚌𝚘𝚛𝚛𝚎𝚌𝚝 𝚙𝚊𝚜𝚜𝚠𝚘𝚛𝚍.")
                    return
                except Exception as sb_e:
                    logger.warning(
                        f"{_sb_method} failed ({sb_e}), trying next engine")
                    decoded = None
                finally:
                    if _premium_msg is not None:
                        try: await _premium_msg.delete()
                        except Exception: pass

            # ── ENGINE 1: phpkobo ──────────────────────────────────
            if decoded is not None:
                pass
            elif detect_phpkobo(raw):
                decoded, method, engine_key = await _static_engine(
                    "phpkobo", decode_phpkobo, "phpkobo Engine", "phpkobo")

            # ── ENGINE 2: TMS CYBER ───────────────────────────────
            # Keep this ahead of HB ENC: both wrappers use _0xemj/_0xdata.
            elif tms_cyber:
                decoded, method, engine_key = await _static_engine(
                    "tms_cyber", decode_tms_cyber, "TMS CYBER Engine", "tms_cyber")

            # ── ENGINE 3: HB ENC V1 ────────────────────────────────
            elif detect_custom_cipher(raw):
                decoded, method, engine_key = await _static_engine(
                    "custom", decode_custom_cipher, "HB ENC V1 Engine", "custom")

            # ── ENGINE 4: SAMRAT MC ───────────────────────────────
            elif detect_samrat_mc(raw):
                decoded, method, engine_key = await _static_engine(
                    "samrat_mc", decode_samrat_mc, "SAMRAT MC Engine", "samrat_mc")

            # ── ENGINE 5: BASE 777 ────────────────────────────────
            elif detect_base_777(raw):
                decoded, method, engine_key = await _static_engine(
                    "base_777", decode_base_777, "BASE 777 Engine", "base_777")

            # ── EXTRA ENGINES (SHAFIN additions, static) ──────────
            elif any(detect(raw) for detect, *_ in _EXTRA_ENGINES):
                for detect, decode, name, key, title in _EXTRA_ENGINES:
                    if not detect(raw):
                        continue
                    await _play_engine(msg, key, [0, 1])
                    try:
                        decoded = decode(raw)
                    except Exception as extra_e:
                        logger.warning(f"{name} failed ({extra_e}), trying next engine")
                        decoded = None
                        continue
                    method = name
                    engine_key = key
                    await _play_engine(msg, key, [2])
                    with open(out_path, "w", encoding="utf-8") as f: f.write(decoded)
                    await _play_engine(msg, key, [3])
                    db["stats"][key] = db["stats"].get(key, 0) + 1
                    break
                if decoded is None:
                    # Every matching extra decoder failed: Server safety net.
                    task = asyncio.create_task(render_html(in_path))
                    decoded, screenshot = await _wait_with_progress(msg, task, "server")
                    preview_done = True
                    method = "Server Engine (fallback)"
                    engine_key = "server"
                    db["stats"]["server"] = db["stats"].get("server", 0) + 1
                    with open(out_path, "w", encoding="utf-8") as f: f.write(decoded)

            # ── ENGINE 6: RDX v7.1 ────────────────────────────────
            elif detect_rdx(raw):
                rdx_task = asyncio.create_task(decode_rdx(in_path, out_path))
                await _play_engine(msg, "rdx", [0, 1, 2])
                if not rdx_task.done():
                    try:
                        await _wait_with_progress(msg, rdx_task, "rdx")
                    except Exception:
                        pass  # handled by the fallback boundary below
                try:
                    # Fallback boundary is around decoding only. A preview
                    # screenshot failure must never re-run Server render.
                    decoded = await rdx_task
                    method = "RDX v7.1 Engine"
                    engine_key = "rdx"
                    with open(out_path, "w", encoding="utf-8") as f:
                        f.write(decoded)
                    db["stats"]["rdx"] = db["stats"].get("rdx", 0) + 1
                    await _play_engine(msg, "rdx", [3])
                except Exception as rdx_e:
                    logger.warning(f"RDX engine failed ({rdx_e}), falling back to Server engine")
                    await _anim_edit(msg, _engine_msg("server", 0, pct=15))
                    task = asyncio.create_task(render_html(in_path))
                    decoded, screenshot = await _wait_with_progress(msg, task, "server")
                    preview_done = True
                    method = "Server Engine (fallback)"
                    engine_key = "server"
                    with open(out_path, "w", encoding="utf-8") as f: f.write(decoded)
                    db["stats"]["server"] = db["stats"].get("server", 0) + 1

            # ── ENGINE 7: Server / Browser ─────────────────────────
            # (Plain fetched HTML never reaches here: the
            # already-decoded check above handles it. Anything here
            # is encrypted or suspicious, so Server tries, and a
            # Server failure is a true decode failure.)
            else:
                task = asyncio.create_task(render_html(in_path))
                decoded, screenshot = await _wait_with_progress(msg, task, "server")
                preview_done = True
                method = "Server Engine"
                engine_key = "server"
                with open(out_path, "w", encoding="utf-8") as f: f.write(decoded)
                db["stats"]["server"] = db["stats"].get("server", 0) + 1

            # ── Update global stats ────────────────────────────────
            db["stats"]["total_decodes"] = db["stats"].get("total_decodes", 0) + 1
            save_db(db)

            # ── Delivery order (user order 2026-12-25) ─────────────
            # 1) Screenshot FIRST, then the decoded file.
            # 2) Screenshot unavailable -> success GIF FIRST, then file.
            # Nothing among result items precedes screenshot/GIF.
            await _anim_edit(msg, _engine_msg(engine_key, 4, pct=100))
            await asyncio.sleep(0.25)
            elapsed = time.monotonic() - started

            # Always retry on the decoded local file when no screenshot
            # yet — even if the Server render already tried once and
            # failed (preview_done must not block the second attempt).
            if screenshot is None:
                screenshot = await _safe_screenshot(out_path)
            elapsed = time.monotonic() - started
            try: await msg.delete()
            except Exception: pass

            photo_sent = False
            if screenshot:
                import io
                try:
                    photo_file = io.BytesIO(screenshot)
                    photo_file.name = "screenshot.jpg"
                    _cap = _premiumize(
                        f"{_title('𝗣𝗔𝗚𝗘  𝗦𝗖𝗥𝗘𝗘𝗡𝗦𝗛𝗢𝗧', '✦')}\n\n"
                        f"◈  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  <b>{_esc(method)}</b>\n"
                        "➤  𝙳𝚎𝚌𝚘𝚍𝚎𝚍 𝚏𝚒𝚕𝚎 𝚋𝚎𝚕𝚘𝚠")
                    async def _photo(premium):
                        pf = io.BytesIO(screenshot); pf.name = "screenshot.jpg"
                        return await update.message.reply_photo(
                            photo=pf,
                            caption=_cap if premium else _depremiumize(_cap),
                            parse_mode=ParseMode.HTML)
                    await _premium_call(_photo, _cap, None)
                    photo_sent = True
                except Exception as e:
                    logger.warning(
                        f"SCREENSHOT_FAILED stage=send type=photo "
                        f"reason={e}")
            if not photo_sent:
                await _send_banner(
                    context.bot, update.effective_chat.id, "success",
                    f"{_title('𝗗𝗘𝗖𝗢𝗗𝗘  𝗦𝗨𝗖𝗖𝗘𝗦𝗦𝗙𝗨𝗟', '✦')}\n\n"
                    f"◈  𝗙𝗶𝗹𝗲    ╌  <code>{_esc(out_name)}</code>\n"
                    f"⬢  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  <b>{_esc(method)}</b>\n"
                    f"⟡  𝗧𝗶𝗺𝗲    ╌  <b>{elapsed:.1f}s</b>\n"
                    f"{RULE}\n"
                    "◆  𝙿𝚛𝚎𝚟𝚒𝚎𝚠 𝚜𝚌𝚛𝚎𝚎𝚗𝚜𝚑𝚘𝚝 𝚒𝚜 𝚗𝚘𝚝 𝚊𝚟𝚊𝚒𝚕𝚊𝚋𝚕𝚎.\n"
                    "✓  𝙳𝚎𝚌𝚘𝚍𝚎𝚍 𝚏𝚒𝚕𝚎 𝚒𝚜 𝚛𝚎𝚊𝚍𝚢 𝚋𝚎𝚕𝚘𝚠")

            # ── Decoded file AFTER screenshot / success GIF ────────
            try:
                await context.bot.send_chat_action(
                    update.effective_chat.id, ChatAction.UPLOAD_DOCUMENT)
            except Exception:
                pass
            _cap = _premiumize(
                f"{_title('𝗗𝗘𝗖𝗢𝗗𝗘  𝗦𝗨𝗖𝗖𝗘𝗦𝗦𝗙𝗨𝗟', '✦')}\n\n"
                f"◈  𝗙𝗶𝗹𝗲    ╌  <code>{_esc(out_name)}</code>\n"
                f"⬢  𝗠𝗲𝘁𝗵𝗼𝗱  ╌  <b>{_esc(method)}</b>\n"
                f"⟡  𝗧𝗶𝗺𝗲    ╌  <b>{elapsed:.1f}s</b>\n"
                f"{RULE}\n"
                "✓  𝙳𝚎𝚌𝚘𝚍𝚎𝚍 𝚏𝚒𝚕𝚎 𝚒𝚜 𝚛𝚎𝚊𝚍𝚢")
            async def _doc(premium):
                with open(out_path, "rb") as f:
                    return await update.message.reply_document(
                        document=f, filename=out_name,
                        caption=_cap if premium else _depremiumize(_cap),
                        parse_mode=ParseMode.HTML)
            await _premium_call(_doc, _cap, None)

    except Exception as e:
        logger.error(f"Decode error: {e}")
        if isinstance(e, (TimeoutError, asyncio.TimeoutError)) or "timeout" in str(e).lower():
            detail = "𝙳𝚎𝚌𝚘𝚍𝚎 𝚝𝚒𝚖𝚎𝚍 𝚘𝚞𝚝. 𝚃𝚑𝚎 𝚙𝚊𝚐𝚎 𝚝𝚘𝚘𝚔 𝚝𝚘𝚘 𝚕𝚘𝚗𝚐 𝚝𝚘 𝚛𝚎𝚗𝚍𝚎𝚛."
        else:
            detail = "𝚃𝚑𝚒𝚜 𝚏𝚒𝚕𝚎 𝚌𝚘𝚞𝚕𝚍 𝚗𝚘𝚝 𝚋𝚎 𝚍𝚎𝚌𝚘𝚍𝚎𝚍."
        failure_caption = (
            f"{_title('𝗗𝗘𝗖𝗢𝗗𝗘  𝗙𝗔𝗜𝗟𝗘𝗗', '✕')}\n\n"
            f"◈  𝗙𝗶𝗹𝗲    ╌  <code>{_esc(fname)}</code>\n"
            f"✕  {detail}\n\n"
            f"{RULE}\n"
            "➤  𝙿𝚕𝚎𝚊𝚜𝚎 𝚝𝚛𝚢 𝚊𝚐𝚊𝚒𝚗 𝚠𝚒𝚝𝚑 𝚊 𝚟𝚊𝚕𝚒𝚍 𝚏𝚒𝚕𝚎.")
        try:
            await msg.delete()
        except Exception:
            pass
        try:
            # Separate animated GIF banner for a true decode failure;
            # _send_banner itself falls back to text-only if GIF fails.
            await _send_banner(
                context.bot, update.effective_chat.id, "failed",
                failure_caption)
        except Exception as banner_e:
            logger.warning(f"Failed-banner send failed: {banner_e}")
            await _reply_html(update.message, failure_caption)

# ══════════════════════════════════════════════════════
#   DEVELOPER INFO  — New Design
# ══════════════════════════════════════════════════════
async def _dev_info(update, context):
    txt = (
        f"{_title('𝗗𝗘𝗩𝗘𝗟𝗢𝗣𝗘𝗥  𝗣𝗥𝗢𝗙𝗜𝗟𝗘', '⌘')}\n\n"
        "♛  𝗡𝗮𝗺𝗲    ╌  <b>BD ALAMIN</b>\n\n"
        "✦  𝗗𝗿𝗲𝗮𝗺   ╌  𝙷𝚊𝚌𝚔𝚒𝚗𝚐  ·  𝚃𝚛𝚊𝚍𝚒𝚗𝚐  ·  𝙼𝚘𝚗𝚎𝚢\n\n"
        "⬢  𝗪𝗼𝗿𝗸    ╌  𝙽𝚘𝚝 𝙰𝚗𝚢𝚝𝚑𝚒𝚗𝚐\n\n"
        f"{RULE}\n"
        f"{_section('𝗕𝗢𝗧  𝗜𝗡𝗙𝗢')}\n"
        f"{_pe('engine_phpkobo')}  phpkobo      ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_custom')}  HB ENC V1    ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_samrat_mc')}  SAMRAT MC    ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_base_777')}  BASE 777     ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_tms_cyber')}  TMS CYBER    ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_rdx')}  RDX v7.1     ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_server')}  Server       ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_habib_v2')}  HABIB V2     ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_shadow_vm')}  BM engine    ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_tdx')}  TDX          ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_bj_devs')}  BJ_Devs      ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_byte_xor')}  Byte XOR     ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_xor_b64')}  XOR + Base64 ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_gz_json')}  gz JSON      ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_bd_akash')}  BD AKASH     ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_html_codegen')}  CodeGen      ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_s_eto')}  s-eto        ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_eval_atob')}  Eval/atob    ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_eng_sayed')}  ENG SAYED    ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_cyberbothub')}  CyberBotHub  ╌  𝚎𝚗𝚐𝚒𝚗𝚎\n"
        f"{_pe('engine_dhiraj_decoder')}  Dhiraj_Decoder Engine  ╌  𝗣𝗥𝗘𝗠𝗜𝗨𝗠\n"
        f"{_pe('engine_sterlight')}  STERLIGHT Engine  ╌  engine\n"
        f"{_pe('engine_gx_shield')}  GX SHIELD Engine  ╌  engine\n"
        f"{_pe('engine_hhp_decoder')}  HHP DECODER  ╌  engine\n"
        f"{_pe('engine_obfusecure')}  OBFUSECURE Engine  ╌  engine\n"
        f"{_pe('engine_codegen_plus')}  CodeGen+ Engine  ╌  engine\n"
        f"{_pe('engine_seo_checker')}  SEO CHECKER Engine  ╌  engine\n"
        f"{_pe('engine_zhh')}  ZHH Engine  ╌  engine\n\n"
        f"{RULE}\n"
        "✦  𝒯𝒽𝒶𝓃𝓀𝓈 𝒻𝑜𝓇 𝓋𝒾𝓈𝒾𝓉𝒾𝓃𝑔."
    )
    kb = InlineKeyboardMarkup([[
        _ib("𝗖𝗼𝗻𝘁𝗮𝗰𝘁 𝗗𝗲𝘃𝗲𝗹𝗼𝗽𝗲𝗿", "developer",
                             url=f"https://t.me/{OWNER_USERNAME}",
                             style="primary")
    ]])
    await _reply_html(update.message, txt, reply_markup=kb)

async def _bot_status(update, context):
    pub  = sum(1 for c in db["channels"] if c.get("type","public") == "public")
    priv = sum(1 for c in db["channels"] if c.get("type") == "private")
    txt  = (
        f"{_title('𝗕𝗢𝗧  𝗦𝗧𝗔𝗧𝗜𝗦𝗧𝗜𝗖𝗦', '⍟')}\n\n"
        f"◆  𝗧𝗼𝘁𝗮𝗹 𝗨𝘀𝗲𝗿𝘀    ╌  <b>{_digits(len(db['users']))}</b>\n"
        f"✦  𝗗𝗲𝗰𝗼𝗱𝗲𝘀 𝗗𝗼𝗻𝗲   ╌  <b>{_digits(db['stats'].get('total_decodes',0))}</b>\n\n"
        f"{RULE}\n"
        f"{_section('𝗘𝗡𝗚𝗜𝗡𝗘  𝗕𝗥𝗘𝗔𝗞𝗗𝗢𝗪𝗡')}\n"
        f"◈  𝟎𝟏  phpkobo    ╌  <b>{_digits(db['stats'].get('phpkobo',0))}</b>\n"
        f"◈  𝟎𝟐  HB ENC V1  ╌  <b>{_digits(db['stats'].get('custom',0))}</b>\n"
        f"◈  𝟎𝟑  SAMRAT MC  ╌  <b>{_digits(db['stats'].get('samrat_mc',0))}</b>\n"
        f"◈  𝟎𝟒  BASE 777   ╌  <b>{_digits(db['stats'].get('base_777',0))}</b>\n"
        f"◈  𝟎𝟓  TMS CYBER  ╌  <b>{_digits(db['stats'].get('tms_cyber',0))}</b>\n"
        f"◈  𝟎𝟔  RDX v7.1   ╌  <b>{_digits(db['stats'].get('rdx',0))}</b>\n"
        f"◈  𝟎𝟕  Server     ╌  <b>{_digits(db['stats'].get('server',0))}</b>\n"
        f"◈  𝟎𝟖  HABIB V2   ╌  <b>{_digits(db['stats'].get('habib_v2',0))}</b>\n"
        f"◈  𝟎𝟗  BM engine  ╌  <b>{_digits(db['stats'].get('shadow_vm',0))}</b>\n"
        f"◈  𝟏𝟎  TDX        ╌  <b>{_digits(db['stats'].get('tdx',0))}</b>\n"
        f"◈  𝟏𝟏  BJ_Devs    ╌  <b>{_digits(db['stats'].get('bj_devs',0))}</b>\n"
        f"◈  𝟏𝟐  Byte XOR   ╌  <b>{_digits(db['stats'].get('byte_xor',0))}</b>\n"
        f"◈  𝟏𝟑  XOR+Base64 ╌  <b>{_digits(db['stats'].get('xor_b64',0))}</b>\n"
        f"◈  𝟏𝟒  gz JSON    ╌  <b>{_digits(db['stats'].get('gz_json',0))}</b>\n"
        f"◈  𝟏𝟓  BD AKASH   ╌  <b>{_digits(db['stats'].get('bd_akash',0))}</b>\n"
        f"◈  𝟏𝟔  CodeGen    ╌  <b>{_digits(db['stats'].get('html_codegen',0))}</b>\n"
        f"◈  𝟏𝟕  s-eto      ╌  <b>{_digits(db['stats'].get('s_eto',0))}</b>\n"
        f"◈  𝟏𝟖  Eval/atob  ╌  <b>{_digits(db['stats'].get('eval_atob',0))}</b>\n"
        f"◈  𝟏𝟗  ENG SAYED  ╌  <b>{_digits(db['stats'].get('eng_sayed',0))}</b>\n"
        f"◈  𝟐𝟎  CyberBotHub ╌  <b>{_digits(db['stats'].get('cyberbothub',0))}</b>\n"
        f"◈  𝟐𝟏  Dhiraj_Decoder Engine ╌  <b>{_digits(db['stats'].get('dhiraj_decoder',0))}</b>\n"
        f"◈  𝟐𝟐  STERLIGHT Engine ╌  <b>{_digits(db['stats'].get('sterlight',0))}</b>\n"
        f"◈  𝟐𝟑  GX SHIELD Engine ╌  <b>{_digits(db['stats'].get('gx_shield',0))}</b>\n"
        f"◈  𝟐𝟒  HHP DECODER ╌  <b>{_digits(db['stats'].get('hhp_decoder',0))}</b>\n"
        f"◈  𝟐𝟓  OBFUSECURE Engine ╌  <b>{_digits(db['stats'].get('obfusecure',0))}</b>\n"
        f"◈  𝟐𝟔  CodeGen+ Engine ╌  <b>{_digits(db['stats'].get('codegen_plus',0))}</b>\n"
        f"◈  𝟐𝟕  SEO CHECKER Engine ╌  <b>{_digits(db['stats'].get('seo_checker',0))}</b>\n"
        f"◈  𝟐𝟖  ZHH Engine ╌  <b>{_digits(db['stats'].get('zhh',0))}</b>\n\n"
        f"{RULE}\n"
        f"⬢  𝗣𝘂𝗯𝗹𝗶𝗰 𝗖𝗵𝗮𝗻𝗻𝗲𝗹𝘀   ╌  <b>{_digits(pub)}</b>\n"
        f"⛨  𝗣𝗿𝗶𝘃𝗮𝘁𝗲 𝗖𝗵𝗮𝗻𝗻𝗲𝗹𝘀  ╌  <b>{_digits(priv)}</b>\n\n"
        f"{RULE}\n"
        "✦  𝙵𝚛𝚎𝚎 𝚏𝚘𝚛 𝚎𝚟𝚎𝚛𝚢𝚘𝚗𝚎."
    )
    await _reply_html(update.message, txt)

def _panel_text():
    pub  = sum(1 for c in db["channels"] if c.get("type","public") == "public")
    priv = sum(1 for c in db["channels"] if c.get("type") == "private")
    st   = "●  𝗢𝗻𝗹𝗶𝗻𝗲" if bot_active() else "○  𝗢𝗳𝗳𝗹𝗶𝗻𝗲"
    return (
        f"{_title('𝗔𝗗𝗠𝗜𝗡  𝗣𝗔𝗡𝗘𝗟', '♛')}\n\n"
        f"⟡  𝗦𝘁𝗮𝘁𝘂𝘀    ╌  <b>{st}</b>\n"
        f"◆  𝗨𝘀𝗲𝗿𝘀     ╌  <b>{_digits(len(db['users']))}</b>\n"
        f"⬢  𝗣𝘂𝗯𝗹𝗶𝗰    ╌  <b>{_digits(pub)}</b>\n"
        f"⛨  𝗣𝗿𝗶𝘃𝗮𝘁𝗲   ╌  <b>{_digits(priv)}</b>\n"
        f"♛  𝗔𝗱𝗺𝗶𝗻𝘀    ╌  <b>{_digits(len(db['admins']))}</b>\n"
        f"✦  𝗗𝗲𝗰𝗼𝗱𝗲𝘀   ╌  <b>{_digits(db['stats'].get('total_decodes',0))}</b>\n"
        f"{RULE}\n"
        "➤  𝚂𝚎𝚕𝚎𝚌𝚝 𝚊𝚗 𝚘𝚙𝚝𝚒𝚘𝚗 𝚋𝚎𝚕𝚘𝚠"
    )

def _panel_kb():
    # Upgraded arrangement (2026-12-27): Broadcast full-width on top,
    # paired actions below, symbol + colour on every button.
    # Callbacks/functions are exactly as before.
    return InlineKeyboardMarkup([
        [_ib("𝗕𝗿𝗼𝗮𝗱𝗰𝗮𝘀𝘁  𝗖𝗲𝗻𝘁𝗲𝗿", "broadcast", callback_data="admin_broadcast", style="primary")],
        [_ib("𝗖𝗵𝗮𝗻𝗻𝗲𝗹𝘀", "decode",  callback_data="admin_channels", style="primary"),
         _ib("𝗔𝗱𝗺𝗶𝗻𝘀", "premium",    callback_data="admin_admins", style="primary")],
        [_ib("𝗕𝗮𝗻  𝗨𝘀𝗲𝗿", "cross",   callback_data="admin_ban", style="danger"),
         _ib("𝗨𝗻𝗯𝗮𝗻  𝗨𝘀𝗲𝗿", "unban", callback_data="admin_unban", style="success")],
        [_ib("𝗗𝗕  𝗘𝘅𝗽𝗼𝗿𝘁", "database", callback_data="admin_export", style="success"),
         _ib("𝗧𝘂𝗿𝗻  𝗕𝗼𝘁  𝗢𝗙𝗙" if bot_active() else "𝗧𝘂𝗿𝗻  𝗕𝗼𝘁  𝗢𝗡",
             "pending" if bot_active() else "loading",
             callback_data="admin_toggle_bot",
             style="danger" if bot_active() else "success")],
    ])

async def _show_admin_panel(update, context):
    await _reply_html(update.message, _panel_text(), reply_markup=_panel_kb())

# ══════════════════════════════════════════════════════
#   COMMAND HANDLERS
# ══════════════════════════════════════════════════════
def _message_user(update):
    """(message, user) for a real message update, else None.

    Edited messages, channel posts and other update kinds can match
    the message filters while update.message is None (live crash
    2026-12-30 in handle_text); those are ignored, never crashed on.
    """
    message = getattr(update, "message", None)
    user = getattr(update, "effective_user", None)
    if message is None or user is None:
        return None
    return message, user

async def cmd_start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    found = _message_user(update)
    if not found: return
    _, user = found
    register_user(user)
    if not bot_active() and not is_admin(user.id):
        await _reply_text(update.message, "○  𝙱𝚘𝚝 𝚒𝚜 𝚘𝚏𝚏𝚕𝚒𝚗𝚎. 𝙿𝚕𝚎𝚊𝚜𝚎 𝚝𝚛𝚢 𝚊𝚐𝚊𝚒𝚗 𝚕𝚊𝚝𝚎𝚛."); return
    if is_banned(user.id):
        await _reply_html(update.message, ban_text(user.id)); return
    joined, missing = await check_channels(context.bot, user.id)
    if not joined:
        await send_force_join(context.bot, user.id, missing)
        return
    await send_welcome(context.bot, user.id, user.first_name)

async def handle_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    q = getattr(update, "callback_query", None)
    if q is None or not getattr(q, "data", None) \
            or getattr(q, "from_user", None) is None:
        return
    await q.answer()
    if q.data.startswith("admin_"):
        if not is_admin(q.from_user.id):
            await q.answer("✕  𝙰𝚌𝚌𝚎𝚜𝚜 𝙳𝚎𝚗𝚒𝚎𝚍.", show_alert=True); return
        await _admin_cb(update, context, q.data)

async def handle_document(update: Update, context: ContextTypes.DEFAULT_TYPE):
    found = _message_user(update)
    if not found: return
    _, user = found
    if context.user_data.get("admin_action") == "broadcast_compose" and is_admin(user.id):
        await _reply_html(update.message,
            "⚠  𝙱𝚛𝚘𝚊𝚍𝚌𝚊𝚜𝚝-𝚎 𝚜𝚑𝚞𝚍𝚑𝚞 <b>Text / Photo / Video / Voice</b> 𝚌𝚑𝚘𝚕𝚋𝚎. "
            "𝙵𝚒𝚕𝚎 𝚙𝚊𝚝𝚑𝚊𝚕𝚎 𝚑𝚘𝚋𝚎 𝚗𝚊, 𝚊𝚋𝚊𝚛 𝚙𝚊𝚝𝚑𝚊𝚘.")
        return
    if not bot_active() and not is_admin(user.id): return
    if is_banned(user.id): return
    if not context.user_data.get("waiting_for_html"):
        await _reply_html(update.message,
            "➤  𝙿𝚛𝚎𝚜𝚜 <b>⟁ HTML Decoder</b> 𝚏𝚒𝚛𝚜𝚝.", reply_markup=main_kb()); return
    doc   = update.message.document
    fname = doc.file_name or "file.html"
    if not (fname.lower().endswith(".html") or fname.lower().endswith(".htm")):
        await _reply_html(update.message, "⚠  𝙾𝚗𝚕𝚢 <b>.html</b> / <b>.htm</b> 𝚏𝚒𝚕𝚎𝚜 𝚊𝚛𝚎 𝚜𝚞𝚙𝚙𝚘𝚛𝚝𝚎𝚍."); return
    context.user_data["waiting_for_html"] = False
    await _do_decode(update, context, doc, fname)

async def handle_text(update: Update, context: ContextTypes.DEFAULT_TYPE):
    found = _message_user(update)
    if not found: return
    _, user = found
    text = update.message.text or ""

    if text == "#000000":
        if is_admin(user.id): await _show_admin_panel(update, context)
        else: await _reply_text(update.message, "✕  𝙰𝚌𝚌𝚎𝚜𝚜 𝙳𝚎𝚗𝚒𝚎𝚍.")
        return

    action = context.user_data.get("admin_action")
    if action and is_admin(user.id):
        await _process_admin_input(update, context, action, text); return

    if not bot_active() and not is_admin(user.id):
        await _reply_text(update.message, "○  𝙱𝚘𝚝 𝚒𝚜 𝚘𝚏𝚏𝚕𝚒𝚗𝚎."); return
    if is_banned(user.id): return
    if context.user_data.get("waiting_for_html"):
        m = _URL_RE.search(text)
        if m:
            context.user_data["waiting_for_html"] = False
            await _do_link_decode(update, context,
                                  m.group(0).rstrip(".,)]}>"))
            return
        await _reply_html(update.message,
            "➤  𝙿𝚕𝚎𝚊𝚜𝚎 𝚜𝚎𝚗𝚍 𝚊 <b>.html</b> 𝚏𝚒𝚕𝚎 𝚘𝚛 𝚙𝚊𝚜𝚝𝚎 𝚊 <b>𝚕𝚒𝚗𝚔</b>.")
        return

    if text.strip() in ("✓  𝗜'𝘃𝗲 𝗝𝗼𝗶𝗻𝗲𝗱 𝗔𝗹𝗹 𝗖𝗵𝗮𝗻𝗻𝗲𝗹𝘀",
                        "𝗜'𝘃𝗲 𝗝𝗼𝗶𝗻𝗲𝗱 𝗔𝗹𝗹 𝗖𝗵𝗮𝗻𝗻𝗲𝗹𝘀") or "𝗜'𝘃𝗲 𝗝𝗼𝗶𝗻𝗲𝗱" in text:
        rec = db["users"].setdefault(user.id, {"username":"","name":"","joined":"","banned":False,"private_acked":[]})
        if "private_acked" not in rec: rec["private_acked"] = []
        for ch in db["channels"]:
            if ch.get("type")=="private" and ch["id"] not in rec["private_acked"]:
                rec["private_acked"].append(ch["id"])
        save_db(db)
        joined, missing = await check_channels(context.bot, user.id)
        if not joined:
            await send_force_join(
                context.bot, user.id, missing,
                note=f"⚠  𝙽𝚘𝚝 𝚢𝚎𝚝. 𝚂𝚝𝚒𝚕𝚕 <b>{_digits(len(missing))}</b> 𝚌𝚑𝚊𝚗𝚗𝚎𝚕(𝚜) 𝚙𝚎𝚗𝚍𝚒𝚗𝚐.")
            return
        if is_banned(user.id): await _reply_html(update.message, ban_text(user.id)); return
        await send_welcome(context.bot, user.id, user.first_name); return

    if text.strip() in ("⟁  𝗛𝗧𝗠𝗟 𝗗𝗲𝗰𝗼𝗱𝗲𝗿", "𝗛𝗧𝗠𝗟 𝗗𝗲𝗰𝗼𝗱𝗲𝗿") \
            or "𝗛𝗧𝗠𝗟 𝗗𝗲𝗰𝗼𝗱𝗲𝗿" in text:
        joined, missing = await check_channels(context.bot, user.id)
        if not joined:
            await send_force_join(context.bot, user.id, missing); return
        await _decode_start(update, context)

    elif text.strip() in ("⌘  𝗗𝗲𝘃𝗲𝗹𝗼𝗽𝗲𝗿", "𝗗𝗲𝘃𝗲𝗹𝗼𝗽𝗲𝗿") \
            or "𝗗𝗲𝘃𝗲𝗹𝗼𝗽𝗲𝗿" in text:
        joined, missing = await check_channels(context.bot, user.id)
        if not joined:
            await send_force_join(context.bot, user.id, missing); return
        await _dev_info(update, context)

    # Statistics hidden from users — accessible via admin panel only

# ══════════════════════════════════════════════════════
#   BROADCAST CENTER  (upgraded 2026-12-27)
#   Text / Photo / Video / Voice + caption, optional
#   coloured link buttons, preview + confirm, report.
# ══════════════════════════════════════════════════════
_BC_COLOURS = {"blue": "primary", "primary": "primary",
               "green": "success", "success": "success",
               "red": "danger", "danger": "danger"}
_BC_MAX_BUTTONS = 10

def _bc_entities(entities):
    out = []
    for e in (entities or []):
        try: out.append(e.to_dict())
        except Exception: pass
    return out

def _bc_entity_objs(dicts):
    objs = []
    for d in (dicts or []):
        try:
            objs.append(MessageEntity(
                type=d["type"], offset=d["offset"], length=d["length"],
                url=d.get("url"), user=None, language=d.get("language"),
                custom_emoji_id=d.get("custom_emoji_id")))
        except Exception: pass
    return objs or None

def _bc_parse_buttons(text):
    """Parse button lines. Returns (buttons, error_line_or_None).
    Format per line:  Button Name - https://link
                      Button Name | https://link | green
    Optional colour word (blue/green/red) as last field."""
    buttons = []
    for raw in (text or "").strip().split("\n"):
        line = raw.strip()
        if not line:
            continue
        if len(buttons) >= _BC_MAX_BUTTONS:
            return None, line
        parts = [p.strip() for p in re.split(r"\||\s+-\s+", line) if p.strip()]
        style = "primary"
        if parts and parts[-1].lower() in _BC_COLOURS and len(parts) >= 3:
            style = _BC_COLOURS[parts.pop().lower()]
        if len(parts) < 2:
            return None, line
        label, url = parts[0], parts[-1]
        if not (url.startswith("https://") or url.startswith("http://")
                or url.startswith("tg://")):
            return None, line
        if not label or len(label) > 64:
            return None, line
        buttons.append({"label": label, "url": url, "style": style})
    if not buttons:
        return None, (text or "").strip().split("\n")[0] if text else ""
    return buttons, None

def _bc_markup(buttons):
    if not buttons:
        return None
    return InlineKeyboardMarkup([
        [_ib(b['label'], "send", url=b["url"],
             style=b.get("style", "primary"))]
        for b in buttons])

async def _bc_send(bot, chat_id, draft):
    """Send one broadcast draft (text/photo/video/voice) to a chat.
    User content/entities unchanged; premium button icons fall back
    to plain buttons if Telegram rejects them."""
    markup = _bc_markup(draft.get("buttons"))
    kind = draft.get("type", "text")
    async def go(premium):
        mk = markup if premium else _strip_markup_icons(markup)
        if kind == "photo":
            return await bot.send_photo(
                chat_id, draft["file_id"], caption=draft.get("caption") or None,
                caption_entities=_bc_entity_objs(draft.get("entities")),
                reply_markup=mk)
        if kind == "video":
            return await bot.send_video(
                chat_id, draft["file_id"], caption=draft.get("caption") or None,
                caption_entities=_bc_entity_objs(draft.get("entities")),
                reply_markup=mk)
        if kind == "voice":
            return await bot.send_voice(
                chat_id, draft["file_id"], caption=draft.get("caption") or None,
                caption_entities=_bc_entity_objs(draft.get("entities")),
                reply_markup=mk)
        return await bot.send_message(
            chat_id, draft.get("text", ""),
            entities=_bc_entity_objs(draft.get("entities")),
            reply_markup=mk)
    return await _premium_call(go, None, markup)

def _bc_ask_buttons_kb():
    return InlineKeyboardMarkup([
        [_ib("𝗔𝗱𝗱  𝗕𝘂𝘁𝘁𝗼𝗻𝘀", "add", callback_data="admin_bc_addbtn", style="primary"),
         _ib("𝗡𝗼  𝗕𝘂𝘁𝘁𝗼𝗻", "send",   callback_data="admin_bc_nobtn", style="success")],
        [_ib("𝗖𝗮𝗻𝗰𝗲𝗹", "cross", callback_data="admin_bc_cancel", style="danger")],
    ])

async def _bc_preview(update, context):
    draft = context.user_data.get("broadcast_draft")
    if not draft:
        await _send_html(context.bot,
            update.effective_user.id, "○  𝙽𝚘 𝚋𝚛𝚘𝚊𝚍𝚌𝚊𝚜𝚝 𝚍𝚛𝚊𝚏𝚝. 𝚂𝚝𝚊𝚛𝚝 𝚊𝚐𝚊𝚒𝚗 𝚏𝚛𝚘𝚖 𝙰𝚍𝚖𝚒𝚗 𝙿𝚊𝚗𝚎𝚕.")
        return
    uid = update.effective_user.id
    try:
        await _bc_send(context.bot, uid, draft)   # exact user preview
    except Exception as e:
        await context.bot.send_message(
            uid,
            f"{_title('𝗣𝗥𝗘𝗩𝗜𝗘𝗪  𝗙𝗔𝗜𝗟𝗘𝗗', '⚠')}\n\n"
            f"✕  {_esc(str(e)[:160])}\n➤  𝙿𝚕𝚎𝚊𝚜𝚎 𝚜𝚝𝚊𝚛𝚝 𝚋𝚛𝚘𝚊𝚍𝚌𝚊𝚜𝚝 𝚊𝚐𝚊𝚒𝚗.",
            parse_mode=ParseMode.HTML)
        context.user_data.pop("broadcast_draft", None)
        return
    nbtn = len(draft.get("buttons") or [])
    await _send_html(context.bot,
        uid,
        f"{_title('𝗕𝗥𝗢𝗔𝗗𝗖𝗔𝗦𝗧  𝗣𝗥𝗘𝗩𝗜𝗘𝗪', '◈')}\n\n"
        f"⬢  𝗧𝘆𝗽𝗲     ╌  <b>{_mono(draft.get('type','text').title())}</b>\n"
        f"➤  𝗕𝘂𝘁𝘁𝗼𝗻𝘀  ╌  <b>{_digits(nbtn)}</b>\n"
        f"◆  𝗨𝘀𝗲𝗿𝘀    ╌  <b>{_digits(len(db['users']))}</b>\n{RULE}\n"
        "➤  𝚄𝚙𝚎𝚛 𝚙𝚛𝚎𝚟𝚒𝚎𝚠-𝚝𝚊𝚒 𝚞𝚜𝚎𝚛-𝚛𝚊 𝚙𝚊𝚋𝚎. 𝙲𝚘𝚗𝚏𝚒𝚛𝚖 𝚔𝚘𝚛𝚕𝚎 𝚜𝚑𝚘𝚋𝚊𝚒𝚔𝚎 𝚓𝚊𝚋𝚎.",
        parse_mode=ParseMode.HTML,
        reply_markup=InlineKeyboardMarkup([
            [_ib("𝗖𝗼𝗻𝗳𝗶𝗿𝗺  𝗦𝗲𝗻𝗱", "success", callback_data="admin_bc_confirm", style="success")],
            [_ib("𝗖𝗵𝗮𝗻𝗴𝗲  𝗕𝘂𝘁𝘁𝗼𝗻𝘀", "add", callback_data="admin_bc_addbtn", style="primary"),
             _ib("𝗖𝗮𝗻𝗰𝗲𝗹", "cross", callback_data="admin_bc_cancel", style="danger")],
        ]))

async def _bc_run(update, context):
    draft = context.user_data.pop("broadcast_draft", None)
    context.user_data.pop("admin_action", None)
    if not draft:
        await _send_html(context.bot,
            update.effective_user.id, "○  𝙽𝚘 𝚋𝚛𝚘𝚊𝚍𝚌𝚊𝚜𝚝 𝚍𝚛𝚊𝚏𝚝 𝚝𝚘 𝚜𝚎𝚗𝚍.")
        return
    total = len(db["users"]); ok = fail = 0; last_edit = 0.0
    prog = await _send_html(context.bot,
        update.effective_user.id,
        f"{_title('𝗕𝗥𝗢𝗔𝗗𝗖𝗔𝗦𝗧', '➤')}\n\n●  𝚂𝚎𝚗𝚍𝚒𝚗𝚐  ╌  𝟎/{_digits(total)}",
        parse_mode=ParseMode.HTML)
    for uid in list(db["users"].keys()):
        try:
            await _bc_send(context.bot, uid, draft); ok += 1
        except RetryAfter as e:
            await asyncio.sleep(min(float(getattr(e, "retry_after", 1)) + 0.5, 30))
            try:
                await _bc_send(context.bot, uid, draft); ok += 1
            except Exception:
                fail += 1
        except Exception:
            fail += 1   # blocked / deleted / deactivated — counted, never crash
        await asyncio.sleep(0.05)  # ~20 sends/s, under global rate limit
        if total and ((ok + fail) % 20 == 0 or (ok + fail) == total) \
                and time.monotonic() - last_edit >= 1.0:
            last_edit = time.monotonic()
            pct = int((ok + fail) * 100 / total)
            await safe_edit(prog, _progress_text(
                "𝗕𝗥𝗢𝗔𝗗𝗖𝗔𝗦𝗧",
                ["Prepare audience", "Send messages", "Complete"],
                1 if (ok + fail) < total else 3, pct) +
                f"\n\n✓  𝗦𝗲𝗻𝘁    ╌  <b>{_digits(ok)}</b>"
                f"\n✕  𝗙𝗮𝗶𝗹𝗲𝗱  ╌  <b>{_digits(fail)}</b>"
                f"\n◆  𝗧𝗼𝘁𝗮𝗹   ╌  <b>{_digits(total)}</b>",
                wait_on_429=False, parse_mode=ParseMode.HTML)
    await safe_edit(
        prog,
        f"{_title('𝗕𝗥𝗢𝗔𝗗𝗖𝗔𝗦𝗧  𝗖𝗢𝗠𝗣𝗟𝗘𝗧𝗘', '✦')}\n\n"
        f"✓  𝗦𝗲𝗻𝘁    ╌  <b>{_digits(ok)}</b>\n"
        f"✕  𝗙𝗮𝗶𝗹𝗲𝗱  ╌  <b>{_digits(fail)}</b>\n"
        f"◆  𝗧𝗼𝘁𝗮𝗹   ╌  <b>{_digits(total)}</b>\n{RULE}\n"
        "➤  𝙱𝚛𝚘𝚊𝚍𝚌𝚊𝚜𝚝 𝚏𝚒𝚗𝚒𝚜𝚑𝚎𝚍",
        parse_mode=ParseMode.HTML)

async def handle_media(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Photo / Video / Voice — only used by Broadcast compose."""
    found = _message_user(update)
    if not found: return
    _, user = found
    if context.user_data.get("admin_action") != "broadcast_compose" \
            or not is_admin(user.id):
        return
    msg = update.message
    if msg.photo:
        draft = {"type": "photo", "file_id": msg.photo[-1].file_id}
    elif msg.video:
        draft = {"type": "video", "file_id": msg.video.file_id}
    elif msg.voice:
        draft = {"type": "voice", "file_id": msg.voice.file_id}
    else:
        return
    draft["caption"] = msg.caption or ""
    draft["entities"] = _bc_entities(msg.caption_entities)
    draft["buttons"] = []
    context.user_data["broadcast_draft"] = draft
    context.user_data.pop("admin_action", None)
    await _reply_html(
        msg,
        f"{_title('𝗕𝗥𝗢𝗔𝗗𝗖𝗔𝗦𝗧  𝗥𝗘𝗔𝗗𝗬', '✓')}\n\n"
        f"⬢  𝗧𝘆𝗽𝗲  ╌  <b>{_mono(draft['type'].title())}</b>\n{RULE}\n"
        "➤  𝙱𝚞𝚝𝚝𝚘𝚗 𝚊𝚍𝚍 𝚔𝚘𝚛𝚋𝚊, 𝚗𝚊𝚔𝚒 𝚋𝚞𝚝𝚝𝚘𝚗 𝚌𝚑𝚑𝚊𝚛𝚊𝚒 𝚙𝚊𝚝𝚑𝚊𝚋𝚊?",
        reply_markup=_bc_ask_buttons_kb())

# ══════════════════════════════════════════════════════
#   ADMIN CALLBACK ROUTER
# ══════════════════════════════════════════════════════
async def _admin_cb(update, context, data):
    q = update.callback_query
    async def edit(txt, kb=None):
        await safe_edit(q.message, txt, wait_on_429=False,
                        parse_mode=ParseMode.HTML, reply_markup=kb)

    if data == "admin_back": await edit(_panel_text(), _panel_kb())

    elif data == "admin_toggle_bot":
        db["settings"]["bot_active"] = not bot_active(); save_db(db)
        await q.answer(f"{'●' if bot_active() else '○'}  Bot is now {'Online' if bot_active() else 'Offline'}.", show_alert=True)
        await edit(_panel_text(), _panel_kb())

    elif data == "admin_export":
        try:
            with open(DB_FILE,"rb") as f:
                await context.bot.send_document(q.from_user.id, f, filename="database.pkl",
                                                caption=_premiumize("✦  𝙳𝚊𝚝𝚊𝚋𝚊𝚜𝚎 𝚎𝚡𝚙𝚘𝚛𝚝𝚎𝚍."), parse_mode=ParseMode.HTML)
            await q.answer("✓  Sent.", show_alert=True)
        except Exception as e: await q.answer(str(e)[:180], show_alert=True)

    elif data == "admin_channels":
        txt = f"{_title('𝗖𝗛𝗔𝗡𝗡𝗘𝗟  𝗟𝗜𝗦𝗧', '⟁')}\n\n"
        for i,ch in enumerate(db["channels"],1):
            lbl  = "Public" if ch.get("type","public")=="public" else "Private"
            txt += f"◈  {_digits(f'{i:02d}')}  <b>{_esc(str(ch.get('name','?')))}</b>  ╌  {_mono(lbl)}\n"
        if not db["channels"]: txt += "○  𝙽𝚘 𝚌𝚑𝚊𝚗𝚗𝚎𝚕𝚜 𝚊𝚍𝚍𝚎𝚍 𝚢𝚎𝚝."
        await edit(txt, InlineKeyboardMarkup([
            [_ib("𝗔𝗱𝗱 𝗣𝘂𝗯𝗹𝗶𝗰", "add",  callback_data="admin_add_public_channel", style="primary"),
             _ib("𝗔𝗱𝗱 𝗣𝗿𝗶𝘃𝗮𝘁𝗲", "add", callback_data="admin_add_private_channel", style="primary")],
            [_ib("𝗥𝗲𝗺𝗼𝘃𝗲", "cross",      callback_data="admin_remove_channel", style="danger")],
            [_ib("𝗕𝗮𝗰𝗸", "back",         callback_data="admin_back", style="primary")],
        ]))

    elif data == "admin_add_public_channel":
        context.user_data["admin_action"] = "add_public_channel"
        await edit(
            f"{_title('𝗔𝗗𝗗  𝗣𝗨𝗕𝗟𝗜𝗖  𝗖𝗛𝗔𝗡𝗡𝗘𝗟', '✚')}\n\n"
            "➤  𝚂𝚎𝚗𝚍 𝚒𝚗 𝚝𝚑𝚒𝚜 𝚏𝚘𝚛𝚖𝚊𝚝:\n\n"
            "◈  <code>CHANNEL_ID | CHANNEL_LINK</code>\n\n"
            "⬢  𝙾𝚛 𝚓𝚞𝚜𝚝: <code>@username</code>\n\n"
            "⛨  𝙱𝚘𝚝 𝚖𝚞𝚜𝚝 𝚋𝚎 𝚊𝚗 <b>Admin</b> 𝚘𝚏 𝚝𝚑𝚎 𝚌𝚑𝚊𝚗𝚗𝚎𝚕."
        )

    elif data == "admin_add_private_channel":
        context.user_data["admin_action"] = "add_private_channel"
        await edit(
            f"{_title('𝗔𝗗𝗗  𝗣𝗥𝗜𝗩𝗔𝗧𝗘  𝗖𝗛𝗔𝗡𝗡𝗘𝗟', '⛨')}\n\n"
            "➤  𝚂𝚎𝚗𝚍 𝚒𝚗 𝚝𝚑𝚒𝚜 𝚏𝚘𝚛𝚖𝚊𝚝:\n\n"
            "◈  <code>CHANNEL_ID | INVITATION_LINK</code>\n\n"
            "⬢  𝙴𝚡𝚊𝚖𝚙𝚕𝚎: <code>-1001234567890 | https://t.me/+aBcD</code>\n\n"
            "⚠  𝙻𝚒𝚗𝚔 𝚖𝚞𝚜𝚝 𝚜𝚝𝚊𝚛𝚝 𝚠𝚒𝚝𝚑 <b>https://t.me/+</b>"
        )

    elif data == "admin_remove_channel":
        if not db["channels"]: await q.answer("○  No channels.", show_alert=True); return
        rows = [[_ib(
            f"{ch.get('name','?')}  ╌  {'Public' if ch.get('type','public')=='public' else 'Private'}",
            "remove", callback_data=f"admin_del_ch_{i}", style="danger")] for i,ch in enumerate(db["channels"])]
        rows.append([_ib("𝗕𝗮𝗰𝗸", "back", callback_data="admin_channels", style="primary")])
        await edit(f"{_title('𝗥𝗘𝗠𝗢𝗩𝗘  𝗖𝗛𝗔𝗡𝗡𝗘𝗟', '✕')}\n\n➤  𝚂𝚎𝚕𝚎𝚌𝚝 𝚊 𝚌𝚑𝚊𝚗𝚗𝚎𝚕 𝚝𝚘 𝚛𝚎𝚖𝚘𝚟𝚎:",
                   InlineKeyboardMarkup(rows))

    elif data.startswith("admin_del_ch_"):
        idx = int(data.split("_")[-1])
        if 0 <= idx < len(db["channels"]):
            name = db["channels"].pop(idx).get("name","?"); save_db(db)
            await q.answer(f"✕  {name} removed.", show_alert=True)
            await _admin_cb(update, context, "admin_channels")

    elif data == "admin_admins":
        txt = f"{_title('𝗔𝗗𝗠𝗜𝗡  𝗟𝗜𝗦𝗧', '♛')}\n\n"
        for i, aid in enumerate(db["admins"], 1):
            ud = db["users"].get(aid,{})
            txt += f"♛  {_digits(f'{i:02d}')}  {_esc(str(ud.get('name','Unknown')))}  ╌  <code>{aid}</code>\n"
        if not db["admins"]: txt += "○  𝙽𝚘 𝚊𝚍𝚖𝚒𝚗𝚜 𝚊𝚍𝚍𝚎𝚍."
        await edit(txt, InlineKeyboardMarkup([
            [_ib("𝗔𝗱𝗱 𝗔𝗱𝗺𝗶𝗻", "add",    callback_data="admin_add_admin", style="primary"),
             _ib("𝗥𝗲𝗺𝗼𝘃𝗲 𝗔𝗱𝗺𝗶𝗻", "remove", callback_data="admin_remove_admin", style="danger")],
            [_ib("𝗕𝗮𝗰𝗸", "back",          callback_data="admin_back", style="primary")],
        ]))

    elif data == "admin_add_admin":
        context.user_data["admin_action"] = "add_admin"
        await edit(f"{_title('𝗔𝗗𝗗  𝗔𝗗𝗠𝗜𝗡', '✚')}\n\n➤  𝚂𝚎𝚗𝚍 𝚝𝚑𝚎 𝚄𝚜𝚎𝚛 𝙸𝙳 𝚘𝚏 𝚝𝚑𝚎 𝚗𝚎𝚠 𝚊𝚍𝚖𝚒𝚗:")

    elif data == "admin_remove_admin":
        if not db["admins"]: await q.answer("○  No admins.", show_alert=True); return
        rows = [[_ib(
            f"{db['users'].get(aid,{}).get('name','Unknown')}  ({aid})",
            "remove", callback_data=f"admin_del_adm_{aid}", style="danger")] for aid in db["admins"]]
        rows.append([_ib("𝗕𝗮𝗰𝗸", "back", callback_data="admin_admins", style="primary")])
        await edit(f"{_title('𝗥𝗘𝗠𝗢𝗩𝗘  𝗔𝗗𝗠𝗜𝗡', '✕')}\n\n➤  𝚂𝚎𝚕𝚎𝚌𝚝 𝚊𝚗 𝚊𝚍𝚖𝚒𝚗 𝚝𝚘 𝚛𝚎𝚖𝚘𝚟𝚎:",
                   InlineKeyboardMarkup(rows))

    elif data.startswith("admin_del_adm_"):
        aid = int(data.split("_")[-1])
        if aid in db["admins"]:
            db["admins"].remove(aid); save_db(db)
            await q.answer("✕  Admin removed.", show_alert=True)
            await _admin_cb(update, context, "admin_admins")

    elif data == "admin_ban":
        context.user_data["admin_action"] = "ban_user"
        await edit(f"{_title('𝗕𝗔𝗡  𝗨𝗦𝗘𝗥', '✕')}\n\n➤  𝚂𝚎𝚗𝚍 𝚝𝚑𝚎 𝚄𝚜𝚎𝚛 𝙸𝙳 𝚝𝚘 𝚋𝚊𝚗:")

    elif data == "admin_unban":
        context.user_data["admin_action"] = "unban_user"
        await edit(f"{_title('𝗨𝗡𝗕𝗔𝗡  𝗨𝗦𝗘𝗥', '✓')}\n\n➤  𝚂𝚎𝚗𝚍 𝚝𝚑𝚎 𝚄𝚜𝚎𝚛 𝙸𝙳 𝚝𝚘 𝚞𝚗𝚋𝚊𝚗:")

    elif data == "admin_broadcast":
        context.user_data["admin_action"] = "broadcast_compose"
        context.user_data.pop("broadcast_draft", None)
        await edit(
            f"{_title('𝗕𝗥𝗢𝗔𝗗𝗖𝗔𝗦𝗧  𝗖𝗘𝗡𝗧𝗘𝗥', '➤')}\n\n"
            "➤  𝙿𝚊𝚝𝚑𝚊𝚘 𝚓𝚎𝚔𝚘𝚗𝚘 𝚎𝚔𝚝𝚊:\n\n"
            "◈  𝗧𝗲𝘅𝘁  𝚖𝚎𝚜𝚜𝚊𝚐𝚎\n"
            "◈  𝗣𝗵𝗼𝘁𝗼  /  𝗩𝗶𝗱𝗲𝗼  /  𝗩𝗼𝗶𝗰𝗲  (𝚌𝚊𝚙𝚝𝚒𝚘𝚗 𝚜𝚑𝚘𝚑𝚘)\n\n"
            f"{RULE}\n"
            "✦  𝚃𝚊𝚛𝚙𝚘𝚛 𝚋𝚞𝚝𝚝𝚘𝚗 𝚊𝚍𝚍 𝚔𝚘𝚛𝚊, 𝚙𝚛𝚎𝚟𝚒𝚎𝚠 𝚍𝚎𝚔𝚑𝚎 𝚌𝚘𝚗𝚏𝚒𝚛𝚖 𝚍𝚒𝚕𝚎𝚒 𝚜𝚑𝚘𝚋𝚊𝚒𝚔𝚎 𝚓𝚊𝚋𝚎.",
            InlineKeyboardMarkup([
                [_ib("𝗖𝗮𝗻𝗰𝗲𝗹", "cross", callback_data="admin_bc_cancel", style="danger"),
                 _ib("𝗕𝗮𝗰𝗸", "back", callback_data="admin_back", style="primary")],
            ]))

    elif data == "admin_bc_addbtn":
        if not context.user_data.get("broadcast_draft"):
            await q.answer("○  No broadcast draft.", show_alert=True); return
        context.user_data["admin_action"] = "broadcast_buttons"
        await _send_html(context.bot,
            q.from_user.id,
            f"{_title('𝗔𝗗𝗗  𝗕𝗨𝗧𝗧𝗢𝗡𝗦', '✚')}\n\n"
            "➤  𝙴𝚔 𝚕𝚒𝚗𝚎-𝚎 𝚎𝚔𝚝𝚊 𝚔𝚘𝚛𝚎 𝚕𝚎𝚔𝚑𝚘:\n\n"
            "◈  <code>Button Name - https://link.com</code>\n"
            "◈  <code>Bot Open | https://t.me/AFHtmlDecryptBot | green</code>\n\n"
            "⬢  𝗖𝗼𝗹𝗼𝘂𝗿: <code>blue</code> / <code>green</code> / <code>red</code> "
            "(𝚗𝚊 𝚍𝚒𝚕𝚎 𝚋𝚕𝚞𝚎)\n"
            f"⬢  𝗠𝗮𝘅 𝗯𝘂𝘁𝘁𝗼𝗻𝘀: <b>{_digits(_BC_MAX_BUTTONS)}</b>",
            parse_mode=ParseMode.HTML,
            reply_markup=InlineKeyboardMarkup([
                [_ib("𝗖𝗮𝗻𝗰𝗲𝗹", "cross", callback_data="admin_bc_cancel", style="danger")],
            ]))

    elif data == "admin_bc_nobtn":
        if not context.user_data.get("broadcast_draft"):
            await q.answer("○  No broadcast draft.", show_alert=True); return
        context.user_data["broadcast_draft"]["buttons"] = []
        await _bc_preview(update, context)

    elif data == "admin_bc_confirm":
        await _bc_run(update, context)

    elif data == "admin_bc_cancel":
        context.user_data.pop("broadcast_draft", None)
        context.user_data.pop("admin_action", None)
        await _send_html(context.bot,
            q.from_user.id,
            f"{_title('𝗕𝗥𝗢𝗔𝗗𝗖𝗔𝗦𝗧  𝗖𝗔𝗡𝗖𝗘𝗟𝗟𝗘𝗗', '✕')}\n\n○  𝙺𝚒𝚌𝚑𝚑𝚞 𝚙𝚊𝚝𝚑𝚊𝚗𝚘 𝚑𝚘𝚢𝚗𝚒.",
            parse_mode=ParseMode.HTML, reply_markup=_panel_kb())

# ══════════════════════════════════════════════════════
#   ADMIN INPUT PROCESSOR
# ══════════════════════════════════════════════════════
async def _process_admin_input(update, context, action, text):
    context.user_data.pop("admin_action", None)

    if action == "add_public_channel":
        raw = text.strip()
        if raw.startswith("@"):
            try:
                chat = await context.bot.get_chat(raw)
                link = f"https://t.me/{chat.username}" if chat.username else f"https://t.me/c/{str(chat.id).lstrip('-100')}"
                ch   = {"id":chat.id,"name":chat.title or str(chat.id),"type":"public","link":link,"username":f"@{chat.username}" if chat.username else ""}
                if chat.id in [c["id"] for c in db["channels"]]:
                    await _reply_text(update.message, "⚠  𝙲𝚑𝚊𝚗𝚗𝚎𝚕 𝚊𝚕𝚛𝚎𝚊𝚍𝚢 𝚒𝚗 𝚕𝚒𝚜𝚝!")
                else:
                    db["channels"].append(ch); save_db(db)
                    await _reply_html(update.message, f"✓  <b>{_esc(str(chat.title))}</b> 𝚊𝚍𝚍𝚎𝚍!\n◈  𝗜𝗗    ╌  <code>{chat.id}</code>\n⬢  𝗟𝗶𝗻𝗸  ╌  {link}")
            except: await _reply_html(update.message, "✕  𝙲𝚑𝚊𝚗𝚗𝚎𝚕 𝚗𝚘𝚝 𝚏𝚘𝚞𝚗𝚍. 𝙼𝚊𝚔𝚎 𝚜𝚞𝚛𝚎 𝚋𝚘𝚝 𝚒𝚜 𝚊𝚗 𝙰𝚍𝚖𝚒𝚗.")
        elif "|" in raw:
            p = [x.strip() for x in raw.split("|",1)]
            try:
                ch_id=int(p[0]); lnk=p[1]
                if not lnk.startswith("https://t.me/"): await _reply_text(update.message, "✕  𝙸𝚗𝚟𝚊𝚕𝚒𝚍 𝚕𝚒𝚗𝚔 𝚏𝚘𝚛𝚖𝚊𝚝."); return
                name=str(ch_id)
                try:
                    chat=await context.bot.get_chat(ch_id); name=chat.title or name
                except: pass
                if ch_id in [c["id"] for c in db["channels"]]: await _reply_text(update.message, "⚠  𝙰𝚕𝚛𝚎𝚊𝚍𝚢 𝚒𝚗 𝚕𝚒𝚜𝚝!")
                else:
                    db["channels"].append({"id":ch_id,"name":name,"type":"public","link":lnk,"username":""}); save_db(db)
                    await _reply_html(update.message, f"✓  <b>{_esc(str(name))}</b> 𝚊𝚍𝚍𝚎𝚍!\n◈  𝗜𝗗    ╌  <code>{ch_id}</code>\n⬢  𝗟𝗶𝗻𝗸  ╌  {lnk}")
            except ValueError: await _reply_text(update.message, "✕  𝙸𝚗𝚟𝚊𝚕𝚒𝚍 𝙲𝚑𝚊𝚗𝚗𝚎𝚕 𝙸𝙳.")
        else: await _reply_html(update.message, "✕  𝚄𝚜𝚎: <code>@username</code>  𝚘𝚛  <code>ID | LINK</code>")

    elif action == "add_private_channel":
        raw = text.strip()
        if "|" not in raw: await _reply_html(update.message, "✕  𝚄𝚜𝚎: <code>CHANNEL_ID | INVITATION_LINK</code>"); return
        p = [x.strip() for x in raw.split("|",1)]
        try:
            ch_id=int(p[0]); inv=p[1]
            if not (inv.startswith("https://t.me/+") or inv.startswith("https://t.me/joinchat/")):
                await _reply_text(update.message, "✕  𝙻𝚒𝚗𝚔 𝚖𝚞𝚜𝚝 𝚜𝚝𝚊𝚛𝚝 𝚠𝚒𝚝𝚑 https://t.me/+"); return
            name=str(ch_id)
            try:
                chat=await context.bot.get_chat(ch_id); name=chat.title or name
            except: pass
            if ch_id in [c["id"] for c in db["channels"]]: await _reply_text(update.message, "⚠  𝙰𝚕𝚛𝚎𝚊𝚍𝚢 𝚒𝚗 𝚕𝚒𝚜𝚝!")
            else:
                db["channels"].append({"id":ch_id,"name":name,"type":"private","link":inv,"username":""}); save_db(db)
                await _reply_html(update.message, f"✓  <b>{_esc(str(name))}</b> 𝚊𝚍𝚍𝚎𝚍!\n◈  𝗜𝗗    ╌  <code>{ch_id}</code>\n⬢  𝗟𝗶𝗻𝗸  ╌  {inv}")
        except ValueError: await _reply_text(update.message, "✕  𝙸𝚗𝚟𝚊𝚕𝚒𝚍 𝙲𝚑𝚊𝚗𝚗𝚎𝚕 𝙸𝙳.")

    elif action == "add_admin":
        try:
            aid=int(text.strip())
            if aid==OWNER_ID: await _reply_text(update.message, "♛  𝙾𝚠𝚗𝚎𝚛 𝚊𝚕𝚛𝚎𝚊𝚍𝚢 𝚑𝚊𝚜 𝚑𝚒𝚐𝚑𝚎𝚜𝚝 𝚊𝚞𝚝𝚑𝚘𝚛𝚒𝚝𝚢!")
            elif aid in db["admins"]: await _reply_text(update.message, "⚠  𝙰𝚕𝚛𝚎𝚊𝚍𝚢 𝚊𝚗 𝚊𝚍𝚖𝚒𝚗!")
            else:
                db["admins"].append(aid); save_db(db)
                await _reply_html(update.message, f"✓  𝙸𝙳 <code>{aid}</code> 𝚒𝚜 𝚗𝚘𝚠 𝚊𝚗 𝚊𝚍𝚖𝚒𝚗!")
        except ValueError: await _reply_text(update.message, "✕  𝚂𝚎𝚗𝚍 𝚊 𝚟𝚊𝚕𝚒𝚍 𝚄𝚜𝚎𝚛 𝙸𝙳.")

    elif action == "ban_user":
        try:
            bid=int(text.strip())
            if bid==OWNER_ID: await _reply_text(update.message, "✕  𝙾𝚠𝚗𝚎𝚛 𝚌𝚊𝚗𝚗𝚘𝚝 𝚋𝚎 𝚋𝚊𝚗𝚗𝚎𝚍!")
            else:
                if bid not in db["users"]: db["users"][bid]={"username":"","name":"Unknown","joined":"","banned":True,"private_acked":[]}
                else: db["users"][bid]["banned"]=True
                save_db(db); await _reply_html(update.message, f"✓  𝙸𝙳 <code>{bid}</code> 𝚋𝚊𝚗𝚗𝚎𝚍!")
        except ValueError: await _reply_text(update.message, "✕  𝚂𝚎𝚗𝚍 𝚊 𝚟𝚊𝚕𝚒𝚍 𝚄𝚜𝚎𝚛 𝙸𝙳.")

    elif action == "unban_user":
        try:
            uid=int(text.strip())
            if uid in db["users"]:
                db["users"][uid]["banned"]=False; save_db(db)
                await _reply_html(update.message, f"✓  𝙸𝙳 <code>{uid}</code> 𝚞𝚗𝚋𝚊𝚗𝚗𝚎𝚍!")
            else: await _reply_text(update.message, "○  𝙸𝙳 𝚗𝚘𝚝 𝚒𝚗 𝚍𝚊𝚝𝚊𝚋𝚊𝚜𝚎.")
        except ValueError: await _reply_text(update.message, "✕  𝚂𝚎𝚗𝚍 𝚊 𝚟𝚊𝚕𝚒𝚍 𝚄𝚜𝚎𝚛 𝙸𝙳.")

    elif action == "broadcast_compose":
        if not text.strip():
            context.user_data["admin_action"] = "broadcast_compose"
            await _reply_text(update.message, "⚠  𝙴𝚖𝚙𝚝𝚢 𝚖𝚎𝚜𝚜𝚊𝚐𝚎. 𝚃𝚎𝚡𝚝 / 𝙿𝚑𝚘𝚝𝚘 / 𝚅𝚒𝚍𝚎𝚘 / 𝚅𝚘𝚒𝚌𝚎 𝚙𝚊𝚝𝚑𝚊𝚘.")
            return
        context.user_data["broadcast_draft"] = {
            "type": "text", "text": text,
            "entities": _bc_entities(update.message.entities), "buttons": []}
        await _reply_html(
            update.message,
            f"{_title('𝗕𝗥𝗢𝗔𝗗𝗖𝗔𝗦𝗧  𝗥𝗘𝗔𝗗𝗬', '✓')}\n\n"
            f"⬢  𝗧𝘆𝗽𝗲  ╌  <b>{_mono('Text')}</b>\n{RULE}\n"
            "➤  𝙱𝚞𝚝𝚝𝚘𝚗 𝚊𝚍𝚍 𝚔𝚘𝚛𝚋𝚊, 𝚗𝚊𝚔𝚒 𝚋𝚞𝚝𝚝𝚘𝚗 𝚌𝚑𝚑𝚊𝚛𝚊𝚒 𝚙𝚊𝚝𝚑𝚊𝚋𝚊?",
            reply_markup=_bc_ask_buttons_kb())

    elif action == "broadcast_buttons":
        buttons, bad = _bc_parse_buttons(text)
        if buttons is None:
            context.user_data["admin_action"] = "broadcast_buttons"  # stay in state
            await _reply_html(
                update.message,
                f"{_title('𝗕𝗨𝗧𝗧𝗢𝗡  𝗙𝗢𝗥𝗠𝗔𝗧  𝗩𝗨𝗟', '⚠')}\n\n"
                f"✕  𝙴𝚒 𝚕𝚒𝚗𝚎-𝚝𝚊 𝚋𝚞𝚓𝚑𝚒𝚗𝚒: <code>{_esc(str(bad)[:80])}</code>\n\n"
                "➤  𝙴𝚟𝚊𝚋𝚎 𝚕𝚎𝚔𝚑𝚘, 𝚎𝚔 𝚕𝚒𝚗𝚎-𝚎 𝚎𝚔𝚝𝚊:\n\n"
                "◈  <code>Button Name - https://link.com</code>\n"
                "◈  <code>Bot Open | https://t.me/AFHtmlDecryptBot | green</code>")
            return
        if not context.user_data.get("broadcast_draft"):
            await _reply_text(update.message, "○  𝙽𝚘 𝚋𝚛𝚘𝚊𝚍𝚌𝚊𝚜𝚝 𝚍𝚛𝚊𝚏𝚝. 𝚂𝚝𝚊𝚛𝚝 𝚊𝚐𝚊𝚒𝚗.")
            return
        context.user_data["broadcast_draft"]["buttons"] = buttons
        await _bc_preview(update, context)

# ══════════════════════════════════════════════════════
#   MAIN
# ══════════════════════════════════════════════════════
def main():
    _ensure_banner_assets()
    check_node_js()
    Thread(target=run_flask, daemon=True).start()
    logger.info("Flask keep-alive started.")
    app = Application.builder().token(BOT_TOKEN).build()
    app.add_handler(CommandHandler("start", cmd_start))
    app.add_handler(CallbackQueryHandler(handle_callback))
    app.add_handler(MessageHandler(filters.Document.ALL, handle_document))
    app.add_handler(MessageHandler(filters.PHOTO | filters.VIDEO | filters.VOICE, handle_media))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, handle_text))
    logger.info("Bot polling started.")
    app.run_polling(drop_pending_updates=True)

if __name__ == "__main__":
    main()
