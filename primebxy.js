require('dotenv').config();

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
dayjs.extend(utc);
dayjs.extend(timezone);

const {
    Client, GatewayIntentBits, Partials, REST, Routes,
    SlashCommandBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
    ActionRowBuilder, ContainerBuilder, TextDisplayBuilder, SectionBuilder,
    SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder,
    ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder,
    MessageFlags, ActivityType,
    DefaultWebSocketManagerOptions,
} = require('discord.js');

DefaultWebSocketManagerOptions.identifyProperties.browser = 'Discord iOS';
DefaultWebSocketManagerOptions.identifyProperties.os = 'iOS';
DefaultWebSocketManagerOptions.identifyProperties.device = 'iOS';

const API_BASE = 'https://discord.com/api/v9';
const HEARTBEAT_INTERVAL = 20;
const DEBUG = true;
const TEAM_NAME = 'Primebxy Store';
const SHOP_PREFIX = 'OK';
const MAX_CONCURRENT_API = 5;
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const API_DELAY_MS = 150;

const SUPPORTED_TASKS = [
    'WATCH_VIDEO', 'PLAY_ON_DESKTOP', 'STREAM_ON_DESKTOP',
    'PLAY_ACTIVITY', 'WATCH_VIDEO_ON_MOBILE',
];

const EMOJI = {
    QUEST: '<a:eternal_pinkheartt2:1063979887762882611>',
    BALANCE: '<a:eternal_pinkheartt2:1063979887762882611>',
    ALL: '<a:eternal_pinkheartt2:1063979887762882611>',
    ARROW: '<a:eternal_pinkheartt2:1063979887762882611>',
    STOP: '<a:eternal_pinkheartt2:1063979887762882611>',
    TRASH: '<a:eternal_pinkheartt2:1063979887762882611>',
    EIEIX: '<a:eternal_pinkheartt2:1063979887762882611>',
    EIEIZAX: '<a:eternal_pinkheartt2:1063979887762882611>',
    TRASHX: '<a:eternal_pinkheartt2:1063979887762882611>',
};

const TASK_EMOJI = {
    WATCH_VIDEO: EMOJI.QUEST,
    WATCH_VIDEO_ON_MOBILE: EMOJI.QUEST,
    PLAY_ON_DESKTOP: EMOJI.ARROW,
    STREAM_ON_DESKTOP: EMOJI.ARROW,
    PLAY_ACTIVITY: EMOJI.ALL,
};

let logCallback = null;
function registerLogCallback(cb) { logCallback = cb; }

function stripAnsi(s) { return s.replace(/\x1b\[[0-9;]*m/g, ''); }

function log(msg, level = 'info') {
    if (level === 'debug' && !DEBUG) return;
    const ts = new Date().toLocaleTimeString('en-GB');
    const prefixMap = {
        info: '[INFO]', ok: '[  OK]', warn: '[WARN]',
        error: '[ ERR]', progress: '[PROG]', debug: '[DBG ]',
    };
    const colorMap = {
        info: '\x1b[36m', 
        ok: '\x1b[32m',    
        warn: '\x1b[33m',   
        error: '\x1b[31m',  
        progress: '\x1b[35m', 
        debug: '\x1b[90m',  
    };
    const reset = '\x1b[0m';
    const prefix = prefixMap[level] || `[${level.toUpperCase()}]`;
    const color = colorMap[level] || '';
    console.log(`${ts} ${color}${prefix}${reset} \x1b[95m[${TEAM_NAME}]${reset} ${stripAnsi(msg)}`);
    if (logCallback) {
        try { Promise.resolve(logCallback(stripAnsi(msg), level)).catch(() => { }); } catch (_) { }
    }
}

class Semaphore {
    constructor(max) { this.max = max; this.current = 0; this.queue = []; }
    async acquire() {
        if (this.current < this.max) { this.current++; return; }
        await new Promise((resolve) => this.queue.push(resolve));
    }
    release() {
        if (this.queue.length > 0) {
            const next = this.queue.shift();
            next();
        } else {
            this.current = Math.max(0, this.current - 1);
        }
    }
}

const apiSemaphore = new Semaphore(MAX_CONCURRENT_API);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const userQuestLocks = new Set();
function isUserBusy(userId) { return userQuestLocks.has(String(userId)); }
async function withUserLock(userId, fn) {
    const key = String(userId);
    if (userQuestLocks.has(key)) throw new Error('USER_BUSY');
    userQuestLocks.add(key);
    try { return await fn(); }
    finally { userQuestLocks.delete(key); }
}

function loadJson(p, def = {}) {
    try { return JSON.parse(fs.readFileSync(p, 'utf-8')); }
    catch { return def; }
}
function saveJson(p, data) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 4), 'utf-8');
    fs.renameSync(tmp, p);
}

const nowBkk = () => dayjs().tz('Asia/Bangkok');

const DATABASE_DIR = path.join(__dirname, 'database');
const TOKEN_FILE = path.join(DATABASE_DIR, 'tokens.json');
const TOKEN_BACKUP_FILE = path.join(DATABASE_DIR, 'tokens.backup.json');
const KEY_FILE = path.join(DATABASE_DIR, '.key');

const tokenStore = new Map();

let _encryptionKey = null;
function getEncryptionKey() {
    if (_encryptionKey) return _encryptionKey;

    if (process.env.TOKEN_ENCRYPTION_KEY) {
        const keyStr = process.env.TOKEN_ENCRYPTION_KEY.trim();
        if (keyStr.length === 64) {
            _encryptionKey = Buffer.from(keyStr, 'hex');
            return _encryptionKey;
        }
        log('⚠️ TOKEN_ENCRYPTION_KEY ต้องเป็น hex 64 ตัวอักษร — จะสร้างใหม่', 'warn');
    }

    try {
        if (fs.existsSync(KEY_FILE)) {
            const keyStr = fs.readFileSync(KEY_FILE, 'utf-8').trim();
            if (keyStr.length === 64) {
                _encryptionKey = Buffer.from(keyStr, 'hex');
                return _encryptionKey;
            }
        }
    } catch (_) { }

    _encryptionKey = crypto.randomBytes(32);
    try {
        fs.mkdirSync(DATABASE_DIR, { recursive: true });
        fs.writeFileSync(KEY_FILE, _encryptionKey.toString('hex'), { mode: 0o600 });
        log('🔑 สร้าง encryption key ใหม่ที่ database/.key', 'ok');
        log('   ⚠️  อย่าลบไฟล์นี้! ถ้าลบ Token จะถอดรหัสไม่ได้', 'warn');
    } catch (e) {
        log(`❌ สร้าง key ไม่สำเร็จ: ${e.message}`, 'error');
    }
    return _encryptionKey;
}

function encrypt(plaintext) {
    const key = getEncryptionKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([
        cipher.update(String(plaintext), 'utf-8'),
        cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return [
        'v1',
        iv.toString('base64url'),
        tag.toString('base64url'),
        encrypted.toString('base64url'),
    ].join('.');
}

function decrypt(payload) {
    try {
        const parts = String(payload).trim().split('.');
        if (parts.length !== 4 || parts[0] !== 'v1') return null;

        const key = getEncryptionKey();
        const iv = Buffer.from(parts[1], 'base64url');
        const tag = Buffer.from(parts[2], 'base64url');
        const data = Buffer.from(parts[3], 'base64url');

        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        const out = Buffer.concat([decipher.update(data), decipher.final()]);
        return out.toString('utf-8');
    } catch (_) {
        return null;
    }
}

function prettyJson(obj) { return JSON.stringify(obj, null, 4); }

function tryDecodeLegacyBase64(raw) {
    try {
        const decoded = Buffer.from(raw, 'base64').toString('utf-8');
        const obj = JSON.parse(decoded);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
    } catch (_) { }
    return null;
}

function tryParseLegacyJson(raw) {
    try {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
    } catch (_) { }
    return null;
}

function saveTokensToDisk() {
    try {
        fs.mkdirSync(DATABASE_DIR, { recursive: true });

        const obj = {};
        for (const [uid, entry] of tokenStore.entries()) {
            obj[uid] = { token: entry.token, savedAt: entry.savedAt };
        }

        const plain = prettyJson(obj);
        const encrypted = encrypt(plain);

        const tmp = `${TOKEN_FILE}.tmp`;
        fs.writeFileSync(tmp, encrypted, 'utf-8');
        fs.renameSync(tmp, TOKEN_FILE);

        try {
            if (fs.existsSync(TOKEN_FILE)) {
                fs.copyFileSync(TOKEN_FILE, TOKEN_BACKUP_FILE);
            }
        } catch (_) { }
    } catch (e) {
        console.error('❌ saveTokensToDisk error:', e);
    }
}

function loadTokensFromDisk() {
    try {
        if (!fs.existsSync(TOKEN_FILE)) return;

        const raw = fs.readFileSync(TOKEN_FILE, 'utf-8').trim();
        if (!raw) return;

        let obj = null;
        let migrated = false;

        if (raw.startsWith('v1.')) {
            const decrypted = decrypt(raw);
            if (decrypted) {
                obj = JSON.parse(decrypted);
            } else {
                log('❌ ถอดรหัส tokens.json ไม่ได้ — key อาจเปลี่ยนหรือไฟล์เสียหาย', 'error');
                return;
            }
        } else {
            obj = tryDecodeLegacyBase64(raw);
            if (obj) {
                migrated = true;
                log('🔄 พบ format เก่า (base64) — กำลัง migrate...', 'warn');
            } else {
                obj = tryParseLegacyJson(raw);
                if (obj) {
                    migrated = true;
                    log('🔄 พบ format เก่า (plain JSON) — กำลัง migrate...', 'warn');
                }
            }
        }

        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;

        const cutoff = Date.now() - TOKEN_TTL_MS;
        let loaded = 0, skipped = 0;

        for (const [uid, entry] of Object.entries(obj)) {
            if (entry && entry.token && entry.savedAt > cutoff) {
                tokenStore.set(String(uid), {
                    token: entry.token,
                    savedAt: entry.savedAt,
                });
                loaded++;
            } else {
                skipped++;
            }
        }

        if (loaded > 0 || skipped > 0) {
            log(`📂 โหลด Token: ${loaded} รายการ (ข้าม ${skipped})`, 'info');
        }

        if (migrated) {
            saveTokensToDisk();
            log('🔐 Migrate เป็น encrypted format เรียบร้อย', 'ok');
        }
    } catch (e) {
        console.error('❌ loadTokensFromDisk error:', e);
    }
}

function saveToken(userId, token) {
    tokenStore.set(String(userId), { token, savedAt: Date.now() });
    saveTokensToDisk();
}

function getToken(userId) {
    const e = tokenStore.get(String(userId));
    return e ? e.token : null;
}

function hasToken(userId) { return tokenStore.has(String(userId)); }

function deleteToken(userId) {
    const result = tokenStore.delete(String(userId));
    if (result) {
        saveTokensToDisk();
        log(`🗑️ ลบ Token ของ user ${userId}`, 'info');
    }
    return result;
}

function loadTokens() {
    const obj = {};
    for (const [uid, entry] of tokenStore.entries()) obj[uid] = entry.token;
    return obj;
}

function decodeTokenFile() {
    try {
        if (!fs.existsSync(TOKEN_FILE)) return {};
        const raw = fs.readFileSync(TOKEN_FILE, 'utf-8').trim();
        if (!raw) return {};

        let parsed = null;

        if (raw.startsWith('v1.')) {
            const decrypted = decrypt(raw);
            if (decrypted) parsed = JSON.parse(decrypted);
        } else {
            parsed = tryDecodeLegacyBase64(raw) || tryParseLegacyJson(raw);
        }

        if (!parsed) return {};

        const masked = {};
        for (const [uid, entry] of Object.entries(parsed)) {
            masked[uid] = {
                token: entry.token
                    ? `${entry.token.slice(0, 12)}...${entry.token.slice(-6)}`
                    : null,
                savedAt: entry.savedAt,
                savedAtHuman: entry.savedAt
                    ? new Date(entry.savedAt).toLocaleString('th-TH')
                    : null,
            };
        }
        return masked;
    } catch (_) {
        return {};
    }
}

function initFolders() {
    console.log('\n' + '═'.repeat(50));
    console.log('   🚀 เริ่มต้นระบบ Discord Quest Bot');
    console.log('═'.repeat(50));

    if (!fs.existsSync(DATABASE_DIR)) {
        fs.mkdirSync(DATABASE_DIR, { recursive: true });
        console.log(`   📁 สร้างโฟลเดอร์: database/`);
    }

    if (fs.existsSync(KEY_FILE)) {
        console.log(`   🔑 พบ encryption key`);
    } else if (process.env.TOKEN_ENCRYPTION_KEY) {
        console.log(`   🔑 ใช้ key จาก .env`);
    } else {
        console.log(`   🔑 ยังไม่มี key — จะสร้างใหม่`);
    }

    loadTokensFromDisk();

    console.log('═'.repeat(50) + '\n');
}

function addSeparatorImage(container, opts = {}) {
    const { dividerBefore = true } = opts;
    const sepImg = process.env.SEPARATOR_IMAGE_URL;

    if (dividerBefore) {
        container.addSeparatorComponents(
            new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
        );
    } else {
        container.addSeparatorComponents(
            new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
        );
    }

    if (sepImg) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(sepImg).setDescription('separator')
            )
        );
    } else {
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent('─ ⋆ ─── ✦ ─── ⋆ ─')
        );
    }
    return container;
}

let cachedBuildNumber = null;
let cachedBuildNumberAt = 0;
const BUILD_NUMBER_TTL = 30 * 60 * 1000;

async function fetchLatestBuildNumber() {
    const FALLBACK = 504649;
    try {
        const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
        const r = await fetch('https://discord.com/app', {
            headers: { 'User-Agent': ua },
            signal: AbortSignal.timeout(15000),
        });
        if (r.status !== 200) return FALLBACK;
        const text = await r.text();
        let scripts = [...text.matchAll(/\/assets\/([a-f0-9]+)\.js/g)].map((m) => m[1]);
        if (scripts.length === 0) {
            const alt = [...text.matchAll(/src="(\/assets\/[^"]+\.js)"/g)];
            scripts = alt.map((m) => m[1].split('/').pop().replace('.js', ''));
        }
        if (scripts.length === 0) return FALLBACK;
        for (const hash of scripts.slice(-5)) {
            try {
                const ar = await fetch(`https://discord.com/assets/${hash}.js`, {
                    headers: { 'User-Agent': ua },
                    signal: AbortSignal.timeout(15000),
                });
                const arText = await ar.text();
                const m = arText.match(/buildNumber["\s:]+["\s]*(\d{5,7})/);
                if (m) return parseInt(m[1], 10);
            } catch (_) { continue; }
        }
        return FALLBACK;
    } catch (_) { return FALLBACK; }
}

async function getBuildNumberCached() {
    const now = Date.now();
    if (cachedBuildNumber && (now - cachedBuildNumberAt) < BUILD_NUMBER_TTL) {
        return cachedBuildNumber;
    }
    const n = await fetchLatestBuildNumber();
    cachedBuildNumber = n;
    cachedBuildNumberAt = now;
    return n;
}

function makeSuperProperties(buildNumber) {
    return Buffer.from(JSON.stringify({
        os: 'Windows', browser: 'Discord Client', release_channel: 'stable',
        client_version: '1.0.9175', os_version: '10.0.26100',
        os_arch: 'x64', app_arch: 'x64', system_locale: 'en-US',
        browser_user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9175 Chrome/128.0.6613.186 Electron/32.2.7 Safari/537.36',
        browser_version: '32.2.7', client_build_number: buildNumber,
        native_build_number: 59498, client_event_source: null,
    })).toString('base64');
}

const ANDROID_CLIENT_VERSION = process.env.ANDROID_CLIENT_VERSION || '240.0';
const ANDROID_UA = `Discord-Android/${ANDROID_CLIENT_VERSION.replace(/\./g, '')}00`;
const ANDROID_BUILD_NUMBER = Number(process.env.ANDROID_BUILD_NUMBER) || null;
const DISCORD_TIMEZONE = process.env.DISCORD_TIMEZONE || 'Asia/Bangkok';
const DISCORD_LOCALE = process.env.DISCORD_LOCALE || 'en-US';

function makeMobileSuperProperties(buildNumber) {
    return Buffer.from(JSON.stringify({
        os: 'Android', browser: 'Discord Android', release_channel: 'stable',
        client_version: ANDROID_CLIENT_VERSION, os_version: '34', os_arch: 'arm64', app_arch: 'arm64',
        system_locale: 'en-US', browser_user_agent: ANDROID_UA,
        browser_version: ANDROID_CLIENT_VERSION, client_build_number: buildNumber,
        native_build_number: 0, client_event_source: null,
    })).toString('base64');
}

class DiscordAPI {
    constructor(token, buildNumber) {
        this.token = token;
        this.buildNumber = buildNumber;
        this.ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9175 Chrome/128.0.6613.186 Electron/32.2.7 Safari/537.36';
        this.sp = makeSuperProperties(buildNumber);
        this.spMobile = makeMobileSuperProperties(ANDROID_BUILD_NUMBER || buildNumber);
        this.forceMobile = false;
    }

    setMobile(enabled) { this.forceMobile = enabled; }

    _headers() {
        const base = {
            Authorization: this.token,
            'Content-Type': 'application/json',
            Accept: '*/*',
            'Accept-Language': `${DISCORD_LOCALE},en;q=0.9`,
            'X-Discord-Locale': DISCORD_LOCALE,
            'X-Discord-Timezone': DISCORD_TIMEZONE,
            Origin: 'https://discord.com',
            Referer: 'https://discord.com/channels/@me',
            'X-Context-Properties': Buffer.from(JSON.stringify({
                location: 'Quest Bar',
                location_id: null,
            })).toString('base64'),
        };

        if (this.forceMobile) {
            return {
                ...base,
                'User-Agent': ANDROID_UA,
                'X-Super-Properties': this.spMobile,
                'X-Discord-Device-Info': JSON.stringify({
                    os: 'android',
                    os_version: '34',
                    device_model: 'Pixel 7',
                    app_version: ANDROID_CLIENT_VERSION,
                }),
            };
        }

        return {
            ...base,
            'User-Agent': this.ua,
            'X-Super-Properties': this.sp,
        };
    }

    async _fetch(method, path, payload = null) {
        await apiSemaphore.acquire();
        try {
            await sleep(API_DELAY_MS);
            const opts = { method, headers: this._headers() };
            if (payload) opts.body = JSON.stringify(payload);

            const r = await fetch(`${API_BASE}${path}`, opts);
            log(`${method} ${path} -> ${r.status}`, 'debug');

            if (r.status >= 400 && r.status !== 429) {
                const errBody = await r.clone().text().catch(() => '');
                if (errBody) log(`   ↳ ${errBody.slice(0, 250)}`, 'debug');
            }

            if (r.status === 429) {
                const body = await r.clone().json().catch(() => ({}));
                const wait = ((body.retry_after || 5) + 1) * 1000;
                log(`429 on ${method} ${path}, wait ${wait}ms`, 'warn');
                await sleep(wait);
            }
            return r;
        } finally {
            apiSemaphore.release();
        }
    }

    async get(path) { return this._fetch('GET', path); }
    async post(path, payload = null) { return this._fetch('POST', path, payload); }
}

function _get(d, ...keys) {
    if (d == null) return null;
    for (const k of keys) if (k in d) return d[k];
    return null;
}
function getTaskConfig(q) { return _get(q.config || {}, 'taskConfig', 'task_config', 'taskConfigV2', 'task_config_v2'); }

function getQuestName(q) {
    const cfg = q.config || {};
    const msgs = cfg.messages || {};
    const name = _get(msgs, 'questName', 'quest_name');
    if (name) return String(name).trim();
    const game = _get(msgs, 'gameTitle', 'game_title');
    if (game) return String(game).trim();
    if ((cfg.application || {}).name) return cfg.application.name;
    return `Quest#${q.id || '?'}`;
}

function getExpiresAt(q) { return _get(q.config || {}, 'expiresAt', 'expires_at'); }
function getUserStatus(q) {
    const us = _get(q, 'userStatus', 'user_status');
    return us && typeof us === 'object' ? us : {};
}

function isCompletable(q) {
    const exp = getExpiresAt(q);
    if (exp) {
        try {
            const dt = new Date(exp);
            if (!isNaN(dt.getTime()) && dt <= new Date()) return false;
        } catch (_) { }
    }
    const tc = getTaskConfig(q);
    if (!tc || !tc.tasks) return false;
    if (!SUPPORTED_TASKS.some((t) => tc.tasks[t] != null)) return false;
    if (isCompleted(q)) return false;
    return true;
}
function isEnrolled(q) { return Boolean(_get(getUserStatus(q), 'enrolledAt', 'enrolled_at')); }
function isCompleted(q) { return Boolean(_get(getUserStatus(q), 'completedAt', 'completed_at')); }
function getTaskType(q) {
    const tc = getTaskConfig(q);
    if (!tc || !tc.tasks) return null;
    for (const t of SUPPORTED_TASKS) if (tc.tasks[t] != null) return t;
    return null;
}
function getSecondsNeeded(q) {
    const tc = getTaskConfig(q);
    const t = getTaskType(q);
    if (!tc || !t) return 0;
    return tc.tasks[t].target || 0;
}
function getSecondsDone(q) {
    const t = getTaskType(q);
    if (!t) return 0;
    const us = getUserStatus(q);
    return ((us.progress || {})[t] || {}).value || 0;
}
function getEnrolledAt(q) { return _get(getUserStatus(q), 'enrolledAt', 'enrolled_at'); }

function getQuestImageUrl(q) {
    if (!q) return null;
    const cfg = q.config || {};
    const assets = cfg.assets || {};
    const msgs = cfg.messages || {};
    const appId = cfg.application?.id;

    const candidates = [
        assets.hero, assets.heroVideo, assets.cover, assets.coverImage,
        assets.gameTile, assets.gameTileLight, assets.gameTileDark,
        msgs.gameTitleImage, msgs.questBarHero, msgs.hero,
    ].filter(Boolean);

    for (const c of candidates) {
        let val = typeof c === 'object' ? (c.url || c.asset_id || c.id) : c;
        if (typeof val !== 'string') continue;
        if (val.startsWith('http')) return val;
        if (/^[a-f0-9]{32}$/i.test(val) && appId) {
            return `https://cdn.discordapp.com/app-assets/${appId}/${val}.png`;
        }
    }
    return getQuestAppIcon(q);
}

function getQuestAppIcon(q) {
    const cfg = q?.config || {};
    const appId = cfg.application?.id;
    const appIcon = cfg.application?.icon;
    if (appId && appIcon) return `https://cdn.discordapp.com/app-icons/${appId}/${appIcon}.png?size=512`;
    return null;
}

class QuestCompleter {
    constructor(api, userId, username, avatarUrl) {
        this.api = api;
        this.userId = userId;
        this.username = username;
        this.avatarUrl = avatarUrl;
        this.platformPref = new Map();
        this.running = true;
        this.discordUserId = null;
        this.discordAvatarUrl = null;
    }

    log(msg, level = 'info') { log(`[@${this.username}] ${msg}`, level); }

    platformFor(qid) { return this.platformPref.get(String(qid)) === true; }
    rememberPlatform(qid, mobile) {
        this.platformPref.set(String(qid), mobile === true);
        this.log(`💾 จำแพลตฟอร์มเควส ${qid} = ${mobile ? 'mobile' : 'desktop'}`, 'debug');
    }

    stop() { this.running = false; this.log('🛑 กำลังหยุด...', 'warn'); }
    reset() { this.running = true; }

    async fetchQuests() {
        try {
            const r = await this.api.get('/quests/@me');
            if (r.status === 200) {
                const data = await r.json();
                if (data && typeof data === 'object' && !Array.isArray(data)) return data.quests || [];
                if (Array.isArray(data)) return data;
                return [];
            }
            return [];
        } catch (_) { return []; }
    }

    async enrollQuest(quest) {
        const qid = quest.id;
        for (let i = 1; i <= 3; i++) {
            try {
                const r = await this.api.post(`/quests/${qid}/enroll`, {
                    location: 11, is_targeted: false,
                    metadata_raw: null, metadata_sealed: null,
                    traffic_metadata_raw: quest.traffic_metadata_raw || null,
                    traffic_metadata_sealed: quest.traffic_metadata_sealed || null,
                });
                if ([200, 201, 204].includes(r.status)) return true;
                if (r.status === 429) continue;
                if (r.status === 404) {
                    this.log(`❌ Quest ${qid} not found on enroll`, 'error');
                    return false;
                }
                return false;
            } catch (_) { return false; }
        }
        return false;
    }

    async completeVideo(quest) {
        const name = getQuestName(quest);
        const qid = quest.id;
        const taskType = getTaskType(quest);
        const need = getSecondsNeeded(quest);
        let done = getSecondsDone(quest);
        const enrolledStr = getEnrolledAt(quest);
        const enrolledTs = enrolledStr ? new Date(enrolledStr).getTime() / 1000 : Date.now() / 1000;

        let useMobile = this.platformFor(qid);
        this.api.setMobile(useMobile);
        if (taskType === 'WATCH_VIDEO_ON_MOBILE') {
            this.log(`📱 Mobile Video: ${name} (ยิงด้วย header ${useMobile ? 'mobile' : 'desktop'})`, 'info');
        } else {
            this.log(`🎬 Video: ${name} (${Math.floor(done)}/${need}s)`, 'info');
        }

        if (!enrolledStr) {
            const reEnrolled = await this.enrollQuest(quest);
            this.log(`🔧 enroll: ${reEnrolled}`, 'debug');
            await sleep(1200);
            const fresh = (await this.fetchQuests()).find((q) => q.id === qid);
            if (fresh) {
                quest = fresh;
                done = getSecondsDone(quest);
                this.log(`🔄 refreshed: done=${Math.floor(done)}/${need}s`, 'debug');
            }
        }

        const maxFuture = 10, speed = 7;
        let stuckCounter = 0;
        let fatalError = false;
        let notFound = false;

        try {
            while (done < need && this.running && !fatalError) {
                const diff = (Date.now() / 1000 - enrolledTs) + maxFuture - done;
                const ts = Math.min(need, done + speed);
                if (diff >= speed) {
                    try {
                        const r = await this.api.post(`/quests/${qid}/video-progress`, {
                            timestamp: Math.min(need, ts + Math.random()),
                        });

                        if (r.status === 200) {
                            const body = await r.json().catch(() => ({}));
                            if (body.completed_at) {
                                this.log(`✅ ${name}`, 'ok');
                                return { ok: true };
                            }
                            done = Math.min(need, ts);
                            stuckCounter = 0;
                        } else if (r.status === 429) {
                            stuckCounter++;
                            if (stuckCounter > 10) {
                                this.log(`⚠️ ${name}: rate limited too many times`, 'warn');
                                return { ok: false, reason: 'rate_limited' };
                            }
                            continue;
                        } else if (r.status === 404) {
                            const fixed = await this.recoverVideo404(quest, useMobile, need);
                            if (fixed) {
                                const v = await this.verifyCompleted(qid);
                                this.log(`✅ ${name} (recovered${v ? ', ยืนยันแล้ว' : ''})`, 'ok');
                                return { ok: true, unverified: v === false };
                            }
                            this.log(`❌ ${name}: quest not found (404) — ข้าม`, 'error');
                            fatalError = true;
                            notFound = true;
                            break;
                        } else if (r.status >= 400 && r.status < 500) {
                            this.log(`❌ ${name}: API error ${r.status}`, 'error');
                            fatalError = true;
                            break;
                        } else if (r.status >= 500) {
                            stuckCounter++;
                            if (stuckCounter > 5) {
                                this.log(`❌ ${name}: server error too many times`, 'error');
                                return { ok: false, reason: 'server_error' };
                            }
                        }
                    } catch (_) { }
                }
                if (done >= need) break;
                await sleep(1000);
            }

            if (fatalError) return { ok: false, reason: notFound ? 'quest_404' : 'fatal_error' };

            try {
                const r = await this.api.post(`/quests/${qid}/video-progress`, { timestamp: need });
                if (r.status === 200) {
                    const body = await r.json().catch(() => ({}));
                    if (body.completed_at) {
                        this.log(`✅ ${name}`, 'ok');
                        return { ok: true };
                    }
                } else if (r.status === 404) {
                    const fixed = await this.recoverVideo404(quest, useMobile, need);
                    if (fixed) {
                        const v = await this.verifyCompleted(qid);
                        this.log(`✅ ${name} (recovered${v ? ', ยืนยันแล้ว' : ''})`, 'ok');
                        return { ok: true, unverified: v === false };
                    }
                    this.log(`❌ ${name}: quest not found on final submit`, 'error');
                    return { ok: false, reason: 'not_found' };
                }
            } catch (_) { }

            const verified = await this.verifyCompleted(qid);
            if (verified === false) {
                this.log(`⚠️ ${name}: ส่งครบแล้วแต่เซิร์ฟเวอร์ยังไม่ marking completed`, 'warn');
                return { ok: true, unverified: true };
            }
            this.log(`✅ ${name}${verified ? ' (ยืนยันจากเซิร์ฟเวอร์)' : ''}`, 'ok');
            return { ok: true };
        } finally {
            this.api.setMobile(false);
        }
    }

    async verifyCompleted(qid) {
        try {
            await sleep(1500);
            const quests = await this.fetchQuests();
            const q = quests.find((x) => String(x.id) === String(qid));
            if (!q) return null;
            return isCompleted(q);
        } catch (_) { return null; }
    }

    async recoverVideo404(quest, useMobile, need) {
        const qid = quest.id;
        const name = getQuestName(quest);
        const alt = !useMobile;
        const altLabel = alt ? 'mobile' : 'desktop';

        const tryProgress = async (mobile) => {
            this.api.setMobile(mobile);
            const r = await this.api.post(`/quests/${qid}/video-progress`, {
                timestamp: Math.floor(need),
            });
            if (r.status !== 200) return false;
            const body = await r.json().catch(() => ({}));
            return Boolean(body.completed_at) || Boolean(body.user_id);
        };

        try {
            this.log(`🔧 ${name}: 404 (${useMobile ? 'mobile' : 'desktop'}) → ลอง ${altLabel}`, 'warn');
            if (await tryProgress(alt)) { this.rememberPlatform(qid, alt); return true; }

            this.log(`🔧 ${name}: re-enroll ด้วย ${altLabel}`, 'warn');
            this.api.setMobile(alt);
            if (await this.enrollQuest(quest)) {
                await sleep(1500);
                if (await tryProgress(alt)) { this.rememberPlatform(qid, alt); return true; }
            }

            this.api.setMobile(useMobile);
            const pid = Math.floor(Math.random() * 29000) + 1000;
            const rh = await this.api.post(`/quests/${qid}/heartbeat`, {
                stream_key: `call:0:${pid}`, terminal: false,
            });
            if (rh.status === 200) {
                this.log(`🔧 ${name}: heartbeat 200 → ลอง video-progress อีกครั้ง`, 'warn');
                if (await tryProgress(useMobile)) return true;
                if (await tryProgress(alt)) { this.rememberPlatform(qid, alt); return true; }
            }
        } catch (_) { }

        return false;
    }

    async completeHeartbeat(quest) {
        const name = getQuestName(quest);
        const qid = quest.id;
        const tt = getTaskType(quest);
        const need = getSecondsNeeded(quest);
        let done = getSecondsDone(quest);
        this.log(`🎮 ${tt}: ${name}`, 'info');

        const pid = Math.floor(Math.random() * 29000) + 1000;
        let stuckCounter = 0;
        let networkErrorCounter = 0;

        while (done < need && this.running) {
            try {
                const r = await this.api.post(`/quests/${qid}/heartbeat`, {
                    stream_key: `call:0:${pid}`, terminal: false,
                });

                if (r.status === 200) {
                    const body = await r.json().catch(() => ({}));
                    const prog = body.progress || {};
                    if (prog && tt in prog) done = prog[tt].value ?? done;
                    if (body.completed_at || done >= need) {
                        this.log(`✅ ${name}`, 'ok');
                        return { ok: true };
                    }
                    stuckCounter = 0;
                    networkErrorCounter = 0;
                } else if (r.status === 429) {
                    stuckCounter++;
                    if (stuckCounter > 10) {
                        this.log(`⚠️ ${name}: rate limited`, 'warn');
                        return { ok: false, reason: 'rate_limited' };
                    }
                    continue;
                } else if (r.status === 404) {
                    this.log(`❌ ${name}: quest not found (404)`, 'error');
                    return { ok: false, reason: 'not_found' };
                } else if (r.status >= 400 && r.status < 500) {
                    this.log(`❌ ${name}: API error ${r.status}`, 'error');
                    return { ok: false, reason: `http_${r.status}` };
                } else if (r.status >= 500) {
                    stuckCounter++;
                    if (stuckCounter > 5) return { ok: false, reason: 'server_error' };
                }
            } catch (e) {
                networkErrorCounter++;
                if (networkErrorCounter > 10) {
                    this.log(`❌ ${name}: network error too many times (${e.message})`, 'error');
                    return { ok: false, reason: 'network_error' };
                }
            }
            await sleep(HEARTBEAT_INTERVAL * 1000);
        }

        try {
            await this.api.post(`/quests/${qid}/heartbeat`, { stream_key: `call:0:${pid}`, terminal: true });
        } catch (_) { }
        this.log(`✅ ${name}`, 'ok');
        return { ok: true };
    }

    async completeActivity(quest) {
        const name = getQuestName(quest);
        const qid = quest.id;
        const need = getSecondsNeeded(quest);
        let done = getSecondsDone(quest);
        this.log(`🕹️ Activity: ${name}`, 'info');

        const streamKey = 'call:0:1';
        let stuckCounter = 0;
        let networkErrorCounter = 0;

        while (done < need && this.running) {
            try {
                const r = await this.api.post(`/quests/${qid}/heartbeat`, {
                    stream_key: streamKey, terminal: false,
                });

                if (r.status === 200) {
                    const body = await r.json().catch(() => ({}));
                    const prog = body.progress || {};
                    if (prog && 'PLAY_ACTIVITY' in prog) done = prog.PLAY_ACTIVITY.value ?? done;
                    if (body.completed_at || done >= need) break;
                    stuckCounter = 0;
                    networkErrorCounter = 0;
                } else if (r.status === 429) {
                    stuckCounter++;
                    if (stuckCounter > 10) return { ok: false, reason: 'rate_limited' };
                    continue;
                } else if (r.status === 404) {
                    this.log(`❌ ${name}: quest not found (404)`, 'error');
                    return { ok: false, reason: 'not_found' };
                } else if (r.status >= 400 && r.status < 500) {
                    this.log(`❌ ${name}: API error ${r.status}`, 'error');
                    return { ok: false, reason: `http_${r.status}` };
                } else if (r.status >= 500) {
                    stuckCounter++;
                    if (stuckCounter > 5) return { ok: false, reason: 'server_error' };
                }
            } catch (e) {
                networkErrorCounter++;
                if (networkErrorCounter > 10) {
                    this.log(`❌ ${name}: network error too many times (${e.message})`, 'error');
                    return { ok: false, reason: 'network_error' };
                }
            }
            await sleep(HEARTBEAT_INTERVAL * 1000);
        }

        try {
            await this.api.post(`/quests/${qid}/heartbeat`, { stream_key: streamKey, terminal: true });
        } catch (_) { }
        this.log(`✅ ${name}`, 'ok');
        return { ok: true };
    }

    async doOneQuest(quest) {
        const name = getQuestName(quest);
        const tt = getTaskType(quest);
        const qid = quest.id;

        this.log(`🔍 Quest: ${name} | ID: ${qid} | Type: ${tt}`, 'debug');
        this.log(`🔍 Enrolled: ${isEnrolled(quest)} | Completed: ${isCompleted(quest)}`, 'debug');
        this.log(`🔍 Expires: ${getExpiresAt(quest)}`, 'debug');

        if (!tt) { this.log(`"${name}" ไม่รองรับ`, 'warn'); return { ok: false, reason: 'unsupported' }; }
        if (isCompleted(quest)) return { ok: true, already: true };

        this.api.setMobile(this.platformFor(qid));

        try {
            if (!isEnrolled(quest)) {
                this.log(`📝 Enrolling quest ${qid}...`, 'info');
                const enrolled = await this.enrollQuest(quest);
                this.log(`📝 Enroll result: ${enrolled}`, enrolled ? 'ok' : 'error');
                if (!enrolled) return { ok: false, reason: 'enroll_failed' };

                await sleep(2000);
                const quests = await this.fetchQuests();
                const refreshed = quests.find((q) => q.id === quest.id);
                if (!refreshed) {
                    this.log(`❌ Quest ${qid} หายไปหลัง enroll`, 'error');
                    return { ok: false, reason: 'quest_vanished' };
                }
                quest = refreshed;
                this.log(`✅ Re-fetched quest, enrolled: ${isEnrolled(quest)}`, 'debug');
            }

            let result;
            if (tt === 'WATCH_VIDEO' || tt === 'WATCH_VIDEO_ON_MOBILE') {
                result = await this.completeVideo(quest);
            } else if (tt === 'PLAY_ON_DESKTOP' || tt === 'STREAM_ON_DESKTOP') {
                result = await this.completeHeartbeat(quest);
            } else if (tt === 'PLAY_ACTIVITY') {
                result = await this.completeActivity(quest);
            } else {
                return { ok: false, reason: 'unsupported' };
            }
            return result || { ok: true };
        } catch (e) {
            this.log(`❌ ${name}: ${e.message}`, 'error');
            return { ok: false, reason: 'error', error: e.message };
        } finally {
            this.api.setMobile(false);
        }
    }
}

const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages],
    partials: [Partials.Channel],
});

const activeCompleters = new Map();
const processingInteractions = new Set();

function isProcessing(id) { return processingInteractions.has(id); }
function markProcessing(id) {
    processingInteractions.add(id);
    setTimeout(() => processingInteractions.delete(id), 30_000);
}

async function discordLogCallback(msg, level) { return; }

function generateOrderId() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let s = '';
    for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return `${SHOP_PREFIX}-#${s}`;
}

function generateOrderFooter() {
    return `${TEAM_NAME} @ All Right | Order: ${generateOrderId()}`;
}

async function sendCombinedReport({
    username, avatarUrl, discordUserId, discordAvatarUrl,
    questName, questId, taskType, success, questImageUrl,
    progressDone, progressNeed, discordMentionId,
    results = null,
}) {
    const cid = process.env.LOG_CHANNEL_ID;
    if (!cid || cid === 'YOUR_LOG_CHANNEL_ID_HERE') return;

    try {
        const ch = await client.channels.fetch(cid).catch(() => null);
        if (!ch) return;

        const displayAvatar = discordAvatarUrl || avatarUrl || 'https://cdn.discordapp.com/embed/avatars/0.png';
        const userMention = discordMentionId ? `<@${discordMentionId}>` : `@${username}`;

        const allResults = results && results.length > 0
            ? results
            : [{ ok: success, name: questName, reason: success ? null : 'failed' }];

        const okCount = allResults.filter(r => r.ok).length;
        const overallSuccess = okCount > 0;
        const accent = overallSuccess ? 0x57f287 : 0xed4245;
        const titleEmoji = overallSuccess ? '- \`✅\`' : '- \`❌\`';
        const titleText = overallSuccess ? '**ทำรายการเสร็จสิ้น**' : '**ทำรายการล้มเหลว**';

        const listLines = allResults.map((r) => {
            const icon = r.ok ? '- \`✅\`' : '- \`❌\`';
            const suffix = r.ok ? 'สำเร็จ' : 'ล้มเหลว';
            return `> ${icon} **${r.name}** : ${suffix}`;
        });

        const container = new ContainerBuilder()
            .setAccentColor(accent)
            .addSectionComponents(
                new SectionBuilder()
                    .addTextDisplayComponents(
                        new TextDisplayBuilder().setContent(
                            [
                                `## ${titleEmoji} ${titleText}`,
                                `-# ผลลัพธ์ทั้งหมด ${allResults.length} รายการ`,
                                `-# ${userMention} • ${username || 'Unknown'}`,
                            ].join('\n')
                        )
                    )
                    .setThumbnailAccessory((thumb) => thumb.setURL(displayAvatar))
            )
            .addSeparatorComponents(
                new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
            )
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(listLines.join('\n'))
            );

        addSeparatorImage(container, { dividerBefore: true });
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`-# ${generateOrderFooter()}`)
        );

        await ch.send({
            components: [container],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: { parse: [] },
        });
    } catch (e) { console.error('sendCombinedReport error:', e); }
}

registerLogCallback(discordLogCallback);

function buildProgressPanel({ questName, total = 1, isBatch = false, avatarUrl, userMention }) {
    const container = new ContainerBuilder()
        .setAccentColor(0x5865f2)
        .addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(
                        [
                            isBatch ? `## เริ่มทำทั้งหมด` : `## เริ่มทำเควส`,
                            `**${questName}**`
                        ].join('\n')
                    )
                )
                .setThumbnailAccessory((t) => t.setURL(avatarUrl || 'https://cdn.discordapp.com/embed/avatars/0.png'))
        )
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                [
                    `- **ผู้ใช้**: **${userMention || 'ไม่ระบุ'}**`,
                    `- **สถานะ**: **กำลังดำเนินการ...**`,
                    `- **จำนวน**: **${total}** **เควส**`,
                ].join('\n')
            )
        );

    addSeparatorImage(container, { dividerBefore: true });
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
            [`- \`🔔\` **จะแจ้งผลใน log channel เมื่อเสร็จ**`, `-# ${TEAM_NAME} • Processing...`].join('\n')
        )
    );
    return container;
}

function buildCompletionPanel({ questName, results, avatarUrl, userMention }) {
    const okCount = results.filter((r) => r.ok).length;
    const isSuccess = okCount > 0;
    const accent = isSuccess ? 0x57f287 : 0xed4245;

    const container = new ContainerBuilder()
        .setAccentColor(accent)
        .addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(
                        [
                            isSuccess ? `## \`✅\` **ทำเควสเสร็จสิ้น**` : `## \`❌\` **ทำเควสล้มเหลว**`,
                            `- \`${questName}\``
                        ].join('\n')
                    )
                )
                .setThumbnailAccessory((t) => t.setURL(avatarUrl || 'https://cdn.discordapp.com/embed/avatars/0.png'))
        )
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                [
                    `- **ผู้ใช้**: **${userMention || 'ไม่ระบุ'}**`,
                    `- **สถานะ**: **เสร็จสิ้น**`,
                    `- **ผลลัพธ์**: สำเร็จ \`${okCount}\` • ล้มเหลว \`${results.length - okCount}\` • รวม \`${results.length}\``,
                ].join('\n')
            )
        );

    addSeparatorImage(container, { dividerBefore: true });
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
            [`- \`📢\` **ดูรายละเอียดเต็มได้ที่ Log Channel**`, `-# ${generateOrderFooter()}`].join('\n')
        )
    );
    return container;
}

function buildSetupPanel() {
    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('setup_find_quest')
            .setLabel('ทำเควส')
            .setEmoji(EMOJI.QUEST)
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId('setup_status')
            .setLabel('สถานะ')
            .setEmoji('<a:eternal_pinkheartt2:1063979887762882611>')
            .setStyle(ButtonStyle.Secondary),
    );

    const container = new ContainerBuilder()
        .setAccentColor(0x000000)
        .addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(
                        [
                            '# Discord Quest',
                            '- **ระบบทำเควสอัตโนมัติ • ปลอดภัย**',
                        ].join('\n')
                    )
                )
                .setThumbnailAccessory((t) =>
                    t.setURL('https://cdn.discordapp.com/embed/avatars/0.png')
                )
        )
        .addSeparatorComponents(
            new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
        )
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                [
                    '- \`✨\` **วิธีใช้งาน**\n',
                    '-  `1.` **กดปุ่ม** **ทำเควส** **แล้วกรอก Token**\n\n',
                    '-  `2.` **เลือกเควสที่ต้องการจาก dropdown**\n\n',
                    '-  `3.` **กดปุ่ม** **สถานะ** **เพื่อเช็คเควสที่ทำ**\n\n',
                ].join('\n')
            )
        )
        .addSeparatorComponents(
            new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
        )
        .addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder()
                    .setURL('https://media.discordapp.net/attachments/1581961939691642960/1581964222429138964/primebxy.jpg?ex=6b21067e&is=6b1fb4fe&hm=f0329f91483f8756c2f77f426f881365714ca7ea26a3024d2a131224a1e528cc&format=webp')
                    .setDescription('Auto Quest')
            )
        );

    addSeparatorImage(container, { dividerBefore: true });
    container.addActionRowComponents(buttons);
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# ${TEAM_NAME} • Auto Quest System`)
    );
    return container;
}

function buildLoginModal() {
    return new ModalBuilder()
        .setCustomId('login_modal')
        .setTitle('กรอก Discord Token ของคุณ')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('token_input')
                    .setLabel('Discord User Token')
                    .setPlaceholder('วาง token ของคุณที่นี่...')
                    .setStyle(TextInputStyle.Paragraph)
                    .setRequired(true)
                    .setMinLength(30)
            )
        );
}

function buildQuestSelectPanel(quests, username, avatarUrl, successMessage = null, discordUserId = null, discordAvatarUrl = null, selectedQuestId = null) {
    const doable = quests.filter((q) => isCompletable(q) && !isCompleted(q)).slice(0, 25);
    const displayAvatar = discordAvatarUrl || avatarUrl || 'https://cdn.discordapp.com/embed/avatars/0.png';
    const userDisplay = discordUserId ? `<@${discordUserId}>` : `@${username}`;

    const container = new ContainerBuilder()
        .setAccentColor(0x000000)
        .addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(
                        [`- **เลือก Quest**`, `- **${userDisplay}** `].join('\n')
                    )
                )
                .setThumbnailAccessory((t) => t.setURL(displayAvatar))
        )
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));

    if (successMessage) {
        container
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(successMessage))
            .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
    }

    if (doable.length === 0) {
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent('- \`ℹ️\` **ไม่มี quest ที่ทำได้ในขณะนี้**')
        );
        const logoutRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('quest_logout').setLabel('ลบ Token').setEmoji(EMOJI.TRASHX).setStyle(ButtonStyle.Secondary),
        );
        container
            .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
            .addActionRowComponents(logoutRow);
    } else {
        const options = doable.map((q) => {
            const name = getQuestName(q);
            const tt = getTaskType(q) || '?';
            return new StringSelectMenuOptionBuilder()
                .setValue(q.id)
                .setLabel(name.slice(0, 100))
                .setEmoji(TASK_EMOJI[tt] || '❓')
                .setDefault(q.id === selectedQuestId);
        });

        const select = new StringSelectMenuBuilder()
            .setCustomId('quest_select')
            .setPlaceholder('เลือก quest ที่ต้องการทำ...')
            .addOptions(options);
        const selectRow = new ActionRowBuilder().addComponents(select);

        const hasSelection = Boolean(selectedQuestId);
        const row1 = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('quest_confirm').setLabel('ทำเควส').setEmoji(EMOJI.EIEIX).setStyle(ButtonStyle.Secondary).setDisabled(!hasSelection),
            new ButtonBuilder().setCustomId('quest_select_all').setLabel('ทำทั้งหมด').setEmoji(EMOJI.EIEIZAX).setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('quest_stop').setLabel('หยุด').setEmoji(EMOJI.STOP).setStyle(ButtonStyle.Secondary),
        );
        const row2 = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('quest_refresh').setLabel('รีเฟรช').setEmoji(EMOJI.TRASH).setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId('quest_logout').setLabel('ลบ Token').setEmoji(EMOJI.TRASHX).setStyle(ButtonStyle.Secondary),
        );

        container
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`- **${doable.length}** **quest พร้อมทำ**`)
            )
            .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
            .addActionRowComponents(selectRow)
            .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small))
            .addActionRowComponents(row1)
            .addActionRowComponents(row2);
    }

    addSeparatorImage(container, { dividerBefore: true });
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# ${TEAM_NAME} • Quest Auto`)
    );
    return container;
}

function buildQuestStatusPanel(quests, username, avatarUrl, discordUserId = null, discordAvatarUrl = null) {
    const displayAvatar = discordAvatarUrl || avatarUrl || 'https://cdn.discordapp.com/embed/avatars/0.png';
    const userDisplay = discordUserId ? `<@${discordUserId}>` : `@${username}`;
    const doable = quests.filter((q) => isCompletable(q) && !isCompleted(q)).slice(0, 25);

    const container = new ContainerBuilder()
        .setAccentColor(0x57f287)
        .addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(
                        [
                            '- \`📊\` **สถานะเควส**',
                            `-  **ผู้ใช้:** **${userDisplay}** **• พร้อมทำ** \`${doable.length}\` **เควส**`,
                        ].join('\n')
                    )
                )
                .setThumbnailAccessory((t) => t.setURL(displayAvatar))
        )
        .addSeparatorComponents(
            new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
        );

    if (doable.length === 0) {
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                [
                    '- **ไม่มีเควสที่ทำได้**',
                    '- **ยังไม่มีเควสใหม่ในขณะนี้**',
                    '-  **ลองกด** **รีเฟรช** **เพื่ออัปเดตอีกครั้ง**',
                ].join('\n')
            )
        );
    } else {
        const lines = doable.map((q) => {
            const name = getQuestName(q);
            const tt = getTaskType(q) || '?';
            const done = Math.floor(getSecondsDone(q));
            const need = getSecondsNeeded(q);
            const status = isEnrolled(q) ? '- \`⏳\`' : '- \`🆕\`';
            const pct = need > 0 ? Math.floor((done / need) * 100) : 0;
            const filled = Math.round((pct / 100) * 10);
            const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
            //const emoji = TASK_EMOJI[tt] || '❓';
            return [
                `> ${status} **${name.slice(0, 55)}**`,
                `> ┗ \`${bar}\` \`${pct}%\` • \`${done}/${need}s\``,
            ].join('\n');
        });

        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                [`- \`🎮\` **พร้อมทำ** **${doable.length}** **เควส**`, ...lines].join('\n\n')
            )
        );
    }

    const backRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('status_back')
            .setLabel('กลับ')
            .setEmoji('<a:eternal_pinkheartt2:1063979887762882611>')
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId('status_refresh')
            .setLabel('รีเฟรช')
            .setEmoji('<a:eternal_pinkheartt2:1063979887762882611>')
            .setStyle(ButtonStyle.Secondary),
    );

    addSeparatorImage(container, { dividerBefore: true });
    container
        .addActionRowComponents(backRow)
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`-# ${TEAM_NAME} • Quest Status`)
        );

    return container;
}

const preparingUsers = new Set();

async function prepareCompleter(userId, discordAvatarUrl = null) {
    if (!hasToken(userId)) return { ok: false, reason: 'no_token' };
    const key = String(userId);

    let waitCount = 0;
    while (preparingUsers.has(key)) {
        await sleep(100);
        waitCount++;
        if (waitCount > 100) return { ok: false, reason: 'prepare_timeout' };
    }

    let completer = activeCompleters.get(userId);
    if (completer && completer.api?.token === getToken(userId)) {
        if (discordAvatarUrl) {
            completer.discordUserId = userId;
            completer.discordAvatarUrl = discordAvatarUrl;
        }
        return {
            ok: true, completer,
            username: completer.username, uid: completer.userId, avatarUrl: completer.avatarUrl,
            discordUserId: completer.discordUserId || userId,
            discordAvatarUrl: completer.discordAvatarUrl || discordAvatarUrl,
        };
    }

    preparingUsers.add(key);
    try {
        const token = getToken(userId);
        const buildNumber = await getBuildNumberCached();
        const api = new DiscordAPI(token, buildNumber);
        const r = await api.get('/users/@me');
        if (r.status !== 200) return { ok: false, reason: 'invalid_token' };

        const ud = await r.json();
        const username = ud.username || 'Unknown';
        const uid = ud.id;
        const av = ud.avatar
            ? `https://cdn.discordapp.com/avatars/${uid}/${ud.avatar}.png`
            : 'https://cdn.discordapp.com/embed/avatars/0.png';

        if (!completer) {
            completer = new QuestCompleter(api, uid, username, av);
            activeCompleters.set(userId, completer);
        } else {
            completer.api = api;
            completer.username = username;
            completer.userId = uid;
            completer.avatarUrl = av;
        }
        completer.discordUserId = userId;
        completer.discordAvatarUrl = discordAvatarUrl;

        return { ok: true, completer, username, uid, avatarUrl: av, discordUserId: userId, discordAvatarUrl };
    } finally {
        preparingUsers.delete(key);
    }
}

async function fetchUserAndQuests(userId, discordAvatarUrl = null) {
    const prep = await prepareCompleter(userId, discordAvatarUrl);
    if (!prep.ok) return { ok: false, reason: prep.reason };
    const quests = await prep.completer.fetchQuests();
    return {
        ok: true, username: prep.username, uid: prep.uid, avatarUrl: prep.avatarUrl,
        discordUserId: prep.discordUserId, discordAvatarUrl: prep.discordAvatarUrl, quests,
    };
}

const selectedQuestMap = new Map();

const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - TOKEN_TTL_MS;
    let cleaned = 0;
    for (const [userId, entry] of tokenStore.entries()) {
        if (entry.savedAt < cutoff) {
            tokenStore.delete(userId);
            activeCompleters.delete(userId);
            selectedQuestMap.delete(userId);
            userQuestLocks.delete(String(userId));
            cleaned++;
        }
    }
    if (cleaned > 0) {
        saveTokensToDisk();
        log(`🧹 Cleaned up ${cleaned} inactive users`, 'info');
    }
}, CLEANUP_INTERVAL_MS);
cleanupTimer.unref();

const commands = [
    new SlashCommandBuilder().setName('setup').setDescription('เปิดแผงควบคุม Discord Quest'),
].map((c) => c.toJSON());

client.once('ready', async () => {
    console.log('='.repeat(50));
    console.log(`บอทเข้าสู่ระบบ: ${client.user.tag} (${client.user.id})`);
    console.log(`ทีม: ${TEAM_NAME}`);
    console.log(`Max Concurrent API: ${MAX_CONCURRENT_API}`);
    console.log(`Loaded tokens: ${tokenStore.size}`);
    console.log('='.repeat(50));

    try {
        const rest = new REST({ version: '10' }).setToken(process.env.BOT_TOKEN);
        await rest.put(Routes.applicationCommands(client.user.id), { body: [] });
        const data = await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
        console.log(`✅ Sync global สำเร็จ ${data.length} คำสั่ง`);
        for (const guild of client.guilds.cache.values()) {
            try {
                await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: commands });
                console.log(`  ✅ Sync → ${guild.name}`);
            } catch (e) { console.error(`  ❌ ${guild.name}:`, e.message); }
        }
    } catch (e) { console.error('❌ Sync commands ล้มเหลว:', e); }

    client.user.setActivity('Primebxy Store', { type: ActivityType.Playing });
});

client.on('interactionCreate', async (interaction) => {
    try {
        if (isProcessing(interaction.id)) return;
        markProcessing(interaction.id);

        if (interaction.isChatInputCommand()) {
            if (interaction.commandName === 'setup') {
                const channel = interaction.channel;
                if (!channel || typeof channel.send !== 'function') {
                    try {
                        await interaction.reply({ content: '❌ ไม่สามารถส่งแผงในห้องนี้ได้', flags: MessageFlags.Ephemeral });
                    } catch (e) { if (e.code !== 10062) console.error(e); }
                    return;
                }
                try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); }
                catch (e) { if (e.code === 10062) return; console.error(e); return; }
                try {
                    await channel.send({ components: [buildSetupPanel()], flags: MessageFlags.IsComponentsV2 });
                } catch (e) {
                    console.error('send setup panel error:', e);
                    await interaction.editReply({ content: `❌ ส่งแผงไม่สำเร็จ: \`${e.message}\`` }).catch(() => { });
                    return;
                }
                await interaction.deleteReply().catch(() => { });
            }
            return;
        }

        if (interaction.isModalSubmit() && interaction.customId === 'login_modal') {
            const token = interaction.fields.getTextInputValue('token_input').trim();
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            try {
                const buildNumber = await getBuildNumberCached();
                const api = new DiscordAPI(token, buildNumber);
                const r = await api.get('/users/@me');
                if (r.status !== 200) {
                    await interaction.editReply('- \`❌\` **Token ไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง!**');
                    return;
                }
                const ud = await r.json();
                const username = ud.username || 'Unknown';
                const uid = ud.id;
                const av = ud.avatar
                    ? `https://cdn.discordapp.com/avatars/${uid}/${ud.avatar}.png`
                    : 'https://cdn.discordapp.com/embed/avatars/0.png';

                saveToken(interaction.user.id, token);
                const completer = new QuestCompleter(api, uid, username, av);
                completer.discordUserId = interaction.user.id;
                completer.discordAvatarUrl = interaction.user.displayAvatarURL({ extension: 'png', size: 256 });
                activeCompleters.set(interaction.user.id, completer);

                const quests = await completer.fetchQuests();
                const selId = selectedQuestMap.get(interaction.user.id) || null;
                const panel = buildQuestSelectPanel(
                    quests, username, av,
                    `- \`✅\` **เชื่อมบัญชี** **<@${interaction.user.id}>** **สำเร็จ!**`,
                    interaction.user.id,
                    interaction.user.displayAvatarURL({ extension: 'png', size: 256 }),
                    selId
                );
                await interaction.editReply({ components: [panel], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
            } catch (e) {
                if (e.code === 10062) return;
                await interaction.editReply(`❌ เกิดข้อผิดพลาด: \`${e.message}\``).catch(() => { });
            }
            return;
        }

        if (interaction.isStringSelectMenu() && interaction.customId === 'quest_select') {
            const userId = interaction.user.id;
            const questId = interaction.values[0];
            selectedQuestMap.set(userId, questId);
            try { await interaction.deferUpdate(); } catch (e) { if (e.code === 10062) return; throw e; }
            try {
                const discordAvatarUrl = interaction.user.displayAvatarURL({ extension: 'png', size: 256 });
                const prep = await prepareCompleter(userId, discordAvatarUrl);
                if (!prep.ok) { await interaction.editReply({ content: '❌ กรุณา login ใหม่', components: [] }); return; }
                const quests = await prep.completer.fetchQuests();
                const selected = quests.find((q) => q.id === questId);
                const name = selected ? getQuestName(selected) : questId;
                const panel = buildQuestSelectPanel(
                    quests, prep.username, prep.avatarUrl,
                    `- **เลือกแล้ว:** **${name}**`,
                    userId, discordAvatarUrl, questId
                );
                await interaction.editReply({ components: [panel], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
            } catch (e) { if (e.code === 10062) return; console.error('quest_select error:', e); }
            return;
        }

        if (!interaction.isButton()) return;
        const userId = interaction.user.id;

        if (interaction.customId === 'setup_find_quest') {
            try { await interaction.showModal(buildLoginModal()); }
            catch (e) { if (e.code === 10062) return; console.error(e); }
            return;
        }

        if (interaction.customId === 'setup_status') {
            if (!hasToken(userId)) {
                await interaction.reply({
                    content: '- `❌` **กรุณา login ก่อน** — กดปุ่ม `ทำเควส` เพื่อกรอก Token',
                    flags: MessageFlags.Ephemeral,
                });
                return;
            }
            try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); }
            catch (e) { if (e.code === 10062) return; throw e; }
            try {
                const discordAvatarUrl = interaction.user.displayAvatarURL({ extension: 'png', size: 256 });
                const result = await fetchUserAndQuests(userId, discordAvatarUrl);
                if (!result.ok) {
                    await interaction.editReply({ content: '- `❌` **ไม่สามารถดึงสถานะได้ กรุณา login ใหม่**' });
                    return;
                }
                const panel = buildQuestStatusPanel(
                    result.quests, result.username, result.avatarUrl,
                    userId, result.discordAvatarUrl
                );
                await interaction.editReply({
                    components: [panel],
                    flags: MessageFlags.IsComponentsV2,
                    allowedMentions: { parse: [] },
                });
            } catch (e) {
                if (e.code === 10062) return;
                console.error('setup_status error:', e);
                await interaction.editReply(`❌ ${e.message}`).catch(() => { });
            }
            return;
        }

        if (interaction.customId === 'status_back') {
            try { await interaction.deferUpdate(); } catch (e) { if (e.code === 10062) return; throw e; }
            await interaction.editReply({
                components: [buildSetupPanel()],
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: { parse: [] },
            }).catch(() => { });
            return;
        }

        if (interaction.customId === 'status_refresh') {
            if (!hasToken(userId)) {
                await interaction.reply({ content: '- `❌` **กรุณา login ก่อน**', flags: MessageFlags.Ephemeral });
                return;
            }
            try { await interaction.deferUpdate(); } catch (e) { if (e.code === 10062) return; throw e; }
            try {
                const discordAvatarUrl = interaction.user.displayAvatarURL({ extension: 'png', size: 256 });
                const result = await fetchUserAndQuests(userId, discordAvatarUrl);
                if (!result.ok) {
                    await interaction.editReply({ content: '- `❌` **ไม่สามารถรีเฟรชได้**', components: [] });
                    return;
                }
                const panel = buildQuestStatusPanel(
                    result.quests, result.username, result.avatarUrl,
                    userId, result.discordAvatarUrl
                );
                await interaction.editReply({
                    components: [panel],
                    flags: MessageFlags.IsComponentsV2,
                    allowedMentions: { parse: [] },
                });
            } catch (e) {
                if (e.code === 10062) return;
                console.error('status_refresh error:', e);
            }
            return;
        }

        if (interaction.customId === 'quest_stop') {
            const completer = activeCompleters.get(userId);
            if (!completer) { await interaction.reply({ content: '- \`ℹ️\` **ไม่มีเควสที่กำลังทำ**', flags: MessageFlags.Ephemeral }); return; }
            completer.stop();
            await interaction.reply({ content: '- \`🛑\` **หยุดการทำเควสแล้ว**', flags: MessageFlags.Ephemeral });
            return;
        }

        if (interaction.customId === 'quest_logout') {
            if (!hasToken(userId)) { await interaction.reply({ content: '- \`❌\` **ไม่มี Token ที่บันทึกไว้**', flags: MessageFlags.Ephemeral }); return; }
            const completer = activeCompleters.get(userId);
            if (completer) completer.running = false;
            deleteToken(userId);
            activeCompleters.delete(userId);
            selectedQuestMap.delete(userId);
            userQuestLocks.delete(String(userId));
            try { await interaction.deferUpdate(); } catch (e) { if (e.code === 10062) return; throw e; }
            await interaction.editReply({ components: [buildSetupPanel()], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => { });
            try { await interaction.followUp({ content: '- \`🗑️\` **ลบ Token เรียบร้อยแล้ว** **กรุณา login ใหม่เพื่อใช้งาน**', flags: MessageFlags.Ephemeral }); } catch (_) { }
            log(`[@${userId}] 🗑️ Logout & token deleted`, 'info');
            return;
        }

        if (interaction.customId === 'quest_refresh') {
            if (!hasToken(userId)) { await interaction.reply({ content: '- **❌ กรุณา login ก่อน**', flags: MessageFlags.Ephemeral }); return; }
            try { await interaction.deferUpdate(); } catch (e) { if (e.code === 10062) return; throw e; }
            try {
                const discordAvatarUrl = interaction.user.displayAvatarURL({ extension: 'png', size: 256 });
                const result = await fetchUserAndQuests(userId, discordAvatarUrl);
                if (!result.ok) { await interaction.editReply({ content: '- \`❌\` **ไม่สามารถรีเฟรชได้**', components: [] }); return; }
                const selId = selectedQuestMap.get(userId) || null;
                await interaction.editReply({
                    components: [buildQuestSelectPanel(result.quests, result.username, result.avatarUrl, null, userId, result.discordAvatarUrl, selId)],
                    flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
                });
            } catch (e) { if (e.code === 10062) return; console.error(e); }
            return;
        }

        if (interaction.customId === 'quest_confirm') {
            const questId = selectedQuestMap.get(userId);
            if (!questId) { await interaction.reply({ content: '- \`❌\` **กรุณาเลือก quest จาก dropdown ก่อน**', flags: MessageFlags.Ephemeral }); return; }
            if (!hasToken(userId)) { await interaction.reply({ content: '- \`❌\` **กรุณา login ก่อน**', flags: MessageFlags.Ephemeral }); return; }
            if (isUserBusy(userId)) { await interaction.reply({ content: '- \`⏳\` **คุณกำลังทำเควสอยู่**', flags: MessageFlags.Ephemeral }); return; }

            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            try {
                const discordAvatarUrl = interaction.user.displayAvatarURL({ extension: 'png', size: 256 });
                const prep = await prepareCompleter(userId, discordAvatarUrl);
                if (!prep.ok) { await interaction.editReply(`❌ ${prep.reason}`); return; }
                prep.completer.reset();

                const quests = await prep.completer.fetchQuests();
                const target = quests.find((q) => q.id === questId);
                if (!target) { await interaction.editReply('❌ ไม่พบ quest นี้'); return; }
                if (isCompleted(target)) { await interaction.editReply('- \`✅\` **Quest นี้เสร็จแล้ว**'); return; }

                const name = getQuestName(target);
                const imgUrl = getQuestImageUrl(target);

                await interaction.editReply({
                    components: [buildProgressPanel({ questName: name, total: 1, isBatch: false, avatarUrl: discordAvatarUrl, userMention: `<@${interaction.user.id}>` })],
                    flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
                });

                withUserLock(userId, async () => {
                    let r;
                    try { r = await prep.completer.doOneQuest(target); }
                    catch (e) { r = { ok: false, reason: 'error', error: e.message }; }

                    const results = [{ ok: !!(r && r.ok), name, reason: r?.reason }];

                    await sendCombinedReport({
                        username: prep.username, avatarUrl: prep.avatarUrl,
                        discordUserId: userId, discordAvatarUrl,
                        questName: name, questId: target.id,
                        taskType: getTaskType(target), success: !!(r && r.ok),
                        questImageUrl: imgUrl,
                        progressDone: getSecondsDone(target), progressNeed: getSecondsNeeded(target),
                        discordMentionId: interaction.user.id, results,
                    });

                    await interaction.editReply({
                        components: [buildCompletionPanel({ questName: name, results, avatarUrl: discordAvatarUrl, userMention: `<@${interaction.user.id}>` })],
                        flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
                    }).catch(() => { });
                }).catch((e) => { if (e.message !== 'USER_BUSY') console.error(e); });
            } catch (e) { if (e.code === 10062) return; await interaction.editReply(`❌ ${e.message}`).catch(() => { }); }
            return;
        }

        if (interaction.customId === 'quest_select_all') {
            if (!hasToken(userId)) { await interaction.reply({ content: '- \`❌\` **กรุณา login ก่อน**', flags: MessageFlags.Ephemeral }); return; }
            if (isUserBusy(userId)) { await interaction.reply({ content: '- \`⏳\` **คุณกำลังทำเควสอยู่**', flags: MessageFlags.Ephemeral }); return; }
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });

            try {
                const discordAvatarUrl = interaction.user.displayAvatarURL({ extension: 'png', size: 256 });
                const prep = await prepareCompleter(userId, discordAvatarUrl);
                if (!prep.ok) { await interaction.editReply(`❌ ${prep.reason}`); return; }
                prep.completer.reset();

                const quests = await prep.completer.fetchQuests();
                const doable = quests.filter((q) => isCompletable(q) && !isCompleted(q));
                if (doable.length === 0) { await interaction.editReply('- \`ℹ️\` **ไม่มี quest ที่ทำได้**'); return; }

                const names = doable.slice(0, 5).map((q) => getQuestName(q));
                const questNameDisplay = names.join(', ') + (doable.length > 5 ? ` และอีก ${doable.length - 5} เควส` : '');

                await interaction.editReply({
                    components: [buildProgressPanel({ questName: questNameDisplay, total: doable.length, isBatch: true, avatarUrl: discordAvatarUrl, userMention: `<@${interaction.user.id}>` })],
                    flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
                });

                withUserLock(userId, async () => {
                    const results = [];
                    for (const q of doable) {
                        if (!prep.completer.running) {
                            results.push({ ok: false, name: getQuestName(q), reason: 'stopped' });
                            continue;
                        }
                        const name = getQuestName(q);
                        let r;
                        try { r = await prep.completer.doOneQuest(q); }
                        catch (e) { r = { ok: false, reason: 'error', error: e.message }; }
                        results.push({ ok: !!(r && r.ok), name, reason: r?.reason });
                    }

                    const lastQuest = doable[doable.length - 1];
                    const overallSuccess = results.some(r => r.ok);

                    await sendCombinedReport({
                        username: prep.username, avatarUrl: prep.avatarUrl,
                        discordUserId: userId, discordAvatarUrl,
                        questName: getQuestName(lastQuest), questId: lastQuest.id,
                        taskType: getTaskType(lastQuest), success: overallSuccess,
                        questImageUrl: getQuestImageUrl(lastQuest),
                        progressDone: getSecondsDone(lastQuest), progressNeed: getSecondsNeeded(lastQuest),
                        discordMentionId: interaction.user.id, results,
                    });

                    await interaction.editReply({
                        components: [buildCompletionPanel({ questName: questNameDisplay, results, avatarUrl: discordAvatarUrl, userMention: `<@${interaction.user.id}>` })],
                        flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
                    }).catch(() => { });
                }).catch((e) => { if (e.message !== 'USER_BUSY') console.error(e); });
            } catch (e) { if (e.code === 10062) return; await interaction.editReply(`❌ ${e.message}`).catch(() => { }); }
            return;
        }

    } catch (err) {
        if (err?.code === 10062) return;
        console.error('interactionCreate error:', err);
    }
});

process.on('unhandledRejection', (err) => { if (err?.code === 10062) return; console.error('Unhandled rejection:', err); });
process.on('uncaughtException', (err) => { if (err?.code === 10062) return; console.error('Uncaught exception:', err); });

async function runQuestDiagnostic() {
    const token = process.env.TOKEN || '';
    const questId = process.env.QUEST_ID || '';
    if (!token) { console.error('❌ ต้องตั้งค่า TOKEN=... ก่อน'); return; }

    const buildNumber = await getBuildNumberCached();
    const api = new DiscordAPI(token, buildNumber);
    console.log(`buildNumber=${buildNumber} | Android client=${ANDROID_CLIENT_VERSION} | UA=${ANDROID_UA}`);

    const me = await api.get('/users/@me');
    console.log(`\nGET /users/@me -> ${me.status}`);
    if (me.status !== 200) { console.error('❌ token ไม่ valid'); return; }
    const meData = await me.json().catch(() => ({}));
    console.log(`บัญชี: ${meData.username} (${meData.id})`);

    const show = async (method, p, body, mobile, label) => {
        api.setMobile(mobile);
        const r = await api._fetch(method, p, body);
        const text = await r.clone().text().catch(() => '');
        console.log(`\n[${label}] ${method} ${p}  (${mobile ? 'MOBILE' : 'DESKTOP'})`);
        console.log(`  status: ${r.status}`);
        console.log(`  body  : ${text.slice(0, 400) || '(ว่าง)'}`);
        return { status: r.status, text };
    };
    const parseQuests = (t) => { try { return JSON.parse(t).quests || []; } catch (_) { return []; } };

    const list = await show('GET', '/quests/@me', null, false, 'list');
    const quests = parseQuests(list.text);
    console.log(`\nพบเควส ${quests.length} รายการ:`);
    for (const q of quests) {
        console.log(`  • ${q.id} | ${getQuestName(q)} | type=${getTaskType(q) || '-'} | ${getSecondsDone(q)}/${getSecondsNeeded(q)}s`
            + ` | enrolled=${isEnrolled(q)} | completed=${isCompleted(q)} | expires=${getExpiresAt(q)}`);
    }

    const target = questId ? quests.find((q) => String(q.id) === String(questId)) : quests[0];
    if (questId && !target) console.log(`\n⚠️  ไม่พบเควส ${questId} ใน /quests/@me`);
    const qid = target ? target.id : questId;
    if (!qid) { console.log('\nไม่มีเควสให้ทดสอบ'); return; }

    const need = target ? getSecondsNeeded(target) : 0;
    const ts = Math.max(1, Math.min(5, need || 5));
    console.log(`\n===== ทดสอบเควส ${qid} =====`);

    await show('POST', `/quests/${qid}/enroll`, {
        location: 11, is_targeted: false, metadata_raw: null, metadata_sealed: null,
        traffic_metadata_raw: target ? target.traffic_metadata_raw || null : null,
        traffic_metadata_sealed: target ? target.traffic_metadata_sealed || null : null,
    }, true, 'enroll/mobile');
    await sleep(1500);

    await show('POST', `/quests/${qid}/video-progress`, { timestamp: ts }, true, 'progress/mobile');
    await sleep(1200);

    await show('POST', `/quests/${qid}/video-progress`, { timestamp: ts }, false, 'progress/desktop');
    await sleep(1200);

    await show('POST', `/quests/${qid}/heartbeat`, {
        stream_key: `call:0:${Math.floor(Math.random() * 29000) + 1000}`, terminal: false,
    }, true, 'heartbeat/mobile');
    await sleep(1200);

    await show('POST', `/quests/${qid}/enroll`, { location: 11, is_targeted: false }, false, 'enroll/desktop');
    await sleep(1500);

    const after = await show('GET', '/quests/@me', null, false, 'list-after');
    const t2 = parseQuests(after.text).find((q) => String(q.id) === String(qid));
    if (t2) {
        console.log(`\nสถานะล่าสุด: enrolled=${isEnrolled(t2)} completed=${isCompleted(t2)} ${getSecondsDone(t2)}/${getSecondsNeeded(t2)}s`);
    } else {
        console.log('\nเควสหายไปจาก /quests/@me หลัง enroll');
    }
}

function startBot() {
    const botToken = process.env.BOT_TOKEN;
    if (!botToken || botToken.startsWith('YOUR_') || botToken === '') {
        console.error('❌ BOT_TOKEN ยังไม่ได้ตั้งค่าใน `.env`!');
        return;
    }
    client.login(botToken).catch((e) => console.error('❌ Login error:', e));
}

initFolders();

if (process.env.DIAG === '1' || process.argv.includes('--diag')) {
    runQuestDiagnostic()
        .catch((e) => console.error('❌ diag error:', e))
        .finally(() => process.exit(0));
} else if (process.argv.includes('--show-tokens')) {
    const tokens = decodeTokenFile();
    const count = Object.keys(tokens).length;

    console.log('\n' + '═'.repeat(60));
    console.log(`   🔐 Token Store (${count} รายการ)`);
    console.log('═'.repeat(60));

    if (count === 0) {
        console.log('   ℹ️  ไม่มี Token ที่บันทึกไว้');
    } else {
        for (const [uid, entry] of Object.entries(tokens)) {
            console.log(`\n   👤 User ID : ${uid}`);
            console.log(`   🔑 Token   : ${entry.token}`);
            console.log(`   📅 Saved   : ${entry.savedAtHuman || '-'}`);
        }
    }
    console.log('\n' + '═'.repeat(60) + '\n');
    process.exit(0);
} else {
    startBot();
}

module.exports = {
    client, DiscordAPI, QuestCompleter,
    fetchLatestBuildNumber, getBuildNumberCached,
    registerLogCallback,
    loadTokens, saveToken, getToken, hasToken, deleteToken,
    saveTokensToDisk, loadTokensFromDisk, TOKEN_FILE,
    decodeTokenFile,
    sendCombinedReport, TEAM_NAME, addSeparatorImage,
    apiSemaphore, userQuestLocks, isUserBusy,
    buildProgressPanel, buildCompletionPanel,
    buildSetupPanel, buildQuestSelectPanel, buildQuestStatusPanel,
    EMOJI, TASK_EMOJI,
    runQuestDiagnostic,
};
