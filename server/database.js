const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

// ─── CREATE DATA FOLDER IF NOT EXISTS ───
// On Railway mount a Volume and set DATA_DIR to its mount path so data survives redeploys
const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
}

// ─── CONNECT TO DATABASE ───
const dbPath = path.join(dataDir, 'mt5dashboard.db');
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ─── MIGRATE OLD/INCOMPATIBLE TABLES (e.g. a previous version's `profiles` with a `slug` column) ───
const EXPECTED = {
    pending_orders: ['id', 'account_number', 'ticket', 'magic_number', 'symbol', 'order_type', 'volume', 'price_open', 'price_current', 'sl', 'tp', 'setup_time', 'expiration', 'comment', 'last_update'],
    known_accounts: ['account_number', 'account_name', 'broker', 'last_seen'],
    profiles: ['id', 'name', 'created_at'],
    profile_accounts: ['profile_id', 'account_number'],
    share_links: ['id', 'token', 'profile_id', 'from_date', 'label', 'revoked', 'created_at', 'last_accessed']
};

function isCompatible(table) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.length) return true;
    const names = cols.map((c) => c.name);
    const missing = EXPECTED[table].some((c) => !names.includes(c));
    const blocking = cols.some((c) => !EXPECTED[table].includes(c.name) && c.notnull && c.dflt_value === null && !c.pk);
    return !missing && !blocking;
}

// Renames incompatible tables to <table>_legacy so fresh ones can be created
function renameIncompatible() {
    const renamed = [];
    db.pragma('foreign_keys = OFF');
    db.pragma('legacy_alter_table = ON'); // keep other tables' REFERENCES pointing at the new table
    for (const table of Object.keys(EXPECTED)) {
        if (isCompatible(table)) continue;
        const legacy = `${table}_legacy_${Date.now()}`;
        db.exec(`ALTER TABLE ${table} RENAME TO ${legacy}`);
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(legacy)
            .forEach((i) => db.exec(`DROP INDEX IF EXISTS "${i.name}"`));
        console.log(`🔧 Migrating old "${table}" table (kept as ${legacy})`);
        renamed.push({ table, legacy });
    }
    db.pragma('legacy_alter_table = OFF');
    return renamed;
}

// Copies whatever compatible data exists from the legacy tables into the new ones
function copyLegacy(renamed) {
    for (const { table, legacy } of renamed) {
        const legacyCols = db.prepare(`PRAGMA table_info(${legacy})`).all().map((c) => c.name);
        const target = EXPECTED[table].filter((c) => legacyCols.includes(c));
        const source = [...target];
        if (table === 'profiles' && !legacyCols.includes('name') && legacyCols.includes('slug')) { target.push('name'); source.push('slug'); }
        if (!target.length) continue;
        try {
            db.exec(`INSERT OR IGNORE INTO ${table} (${target.join(', ')}) SELECT ${source.join(', ')} FROM ${legacy}`);
        } catch (err) {
            console.warn(`⚠️  Could not copy old ${table} rows: ${err.message}`);
        }
    }
    db.pragma('foreign_keys = ON');
}

// ─── CREATE ALL TABLES ───
function initDB() {
    const renamed = renameIncompatible();

    // TABLE 1: ACCOUNTS (live terminals)
    db.exec(`
        CREATE TABLE IF NOT EXISTS accounts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_number TEXT UNIQUE NOT NULL,
            account_name TEXT DEFAULT '',
            broker TEXT DEFAULT '',
            server_name TEXT DEFAULT '',
            currency TEXT DEFAULT 'USD',
            leverage TEXT DEFAULT '',
            balance REAL DEFAULT 0,
            equity REAL DEFAULT 0,
            margin REAL DEFAULT 0,
            free_margin REAL DEFAULT 0,
            margin_level REAL DEFAULT 0,
            is_active INTEGER DEFAULT 1,
            first_seen TEXT DEFAULT (datetime('now')),
            last_update TEXT DEFAULT (datetime('now'))
        )
    `);

    // TABLE 2: TRADES (closed trades)
    db.exec(`
        CREATE TABLE IF NOT EXISTS trades (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_number TEXT NOT NULL,
            ticket TEXT NOT NULL,
            magic_number INTEGER DEFAULT 0,
            symbol TEXT NOT NULL,
            trade_type TEXT NOT NULL,
            volume REAL DEFAULT 0,
            open_price REAL DEFAULT 0,
            close_price REAL DEFAULT 0,
            open_time TEXT NOT NULL,
            close_time TEXT NOT NULL,
            profit REAL DEFAULT 0,
            commission REAL DEFAULT 0,
            swap REAL DEFAULT 0,
            net_profit REAL DEFAULT 0,
            comment TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now')),
            UNIQUE(account_number, ticket)
        )
    `);

    // TABLE 3: DAILY SNAPSHOTS
    db.exec(`
        CREATE TABLE IF NOT EXISTS daily_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_number TEXT NOT NULL,
            snapshot_date TEXT NOT NULL,
            balance REAL DEFAULT 0,
            equity REAL DEFAULT 0,
            daily_profit REAL DEFAULT 0,
            total_trades INTEGER DEFAULT 0,
            winning_trades INTEGER DEFAULT 0,
            losing_trades INTEGER DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now')),
            UNIQUE(account_number, snapshot_date)
        )
    `);

    // TABLE 4: OPEN POSITIONS
    db.exec(`
        CREATE TABLE IF NOT EXISTS open_positions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_number TEXT NOT NULL,
            ticket TEXT NOT NULL,
            magic_number INTEGER DEFAULT 0,
            symbol TEXT NOT NULL,
            trade_type TEXT NOT NULL,
            volume REAL DEFAULT 0,
            open_price REAL DEFAULT 0,
            current_price REAL DEFAULT 0,
            open_time TEXT NOT NULL,
            profit REAL DEFAULT 0,
            swap REAL DEFAULT 0,
            comment TEXT DEFAULT '',
            last_update TEXT DEFAULT (datetime('now')),
            UNIQUE(account_number, ticket)
        )
    `);

    // TABLE 5: EA REGISTRY (magic number -> EA name). Same name on many magics = merged EA
    db.exec(`
        CREATE TABLE IF NOT EXISTS ea_registry (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            magic_number INTEGER UNIQUE NOT NULL,
            ea_name TEXT DEFAULT 'Unknown EA',
            description TEXT DEFAULT '',
            color TEXT DEFAULT '#3b82f6',
            name_source TEXT NOT NULL DEFAULT 'default',
            created_at TEXT DEFAULT (datetime('now'))
        )
    `);

    // TABLE 6: PENDING ORDERS (limit / stop orders)
    db.exec(`
        CREATE TABLE IF NOT EXISTS pending_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_number TEXT NOT NULL,
            ticket TEXT NOT NULL,
            magic_number INTEGER DEFAULT 0,
            symbol TEXT NOT NULL,
            order_type TEXT NOT NULL,
            volume REAL DEFAULT 0,
            price_open REAL DEFAULT 0,
            price_current REAL DEFAULT 0,
            sl REAL DEFAULT 0,
            tp REAL DEFAULT 0,
            setup_time TEXT DEFAULT '',
            expiration TEXT DEFAULT '',
            comment TEXT DEFAULT '',
            last_update TEXT DEFAULT (datetime('now')),
            UNIQUE(account_number, ticket)
        )
    `);

    // TABLE 7: KNOWN ACCOUNTS (never purged — used to assign accounts to profiles)
    db.exec(`
        CREATE TABLE IF NOT EXISTS known_accounts (
            account_number TEXT PRIMARY KEY,
            account_name TEXT DEFAULT '',
            broker TEXT DEFAULT '',
            last_seen TEXT DEFAULT (datetime('now'))
        )
    `);

    // TABLE 8 + 9: PROFILES (account groups)
    db.exec(`
        CREATE TABLE IF NOT EXISTS profiles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE NOT NULL,
            created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS profile_accounts (
            profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
            account_number TEXT NOT NULL,
            PRIMARY KEY (profile_id, account_number)
        );
    `);

    // TABLE 10: SHARE LINKS (read-only, locked to one profile + optional start date)
    db.exec(`
        CREATE TABLE IF NOT EXISTS share_links (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            token TEXT UNIQUE NOT NULL,
            profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
            from_date TEXT,
            label TEXT DEFAULT '',
            revoked INTEGER DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now')),
            last_accessed TEXT
        )
    `);

    // TABLE 11: FLOATING P&L SAMPLES (per account + magic, ~1/min, broker time) — powers equity-based drawdown
    db.exec(`
        CREATE TABLE IF NOT EXISTS floating_samples (
            account_number TEXT NOT NULL,
            magic_number INTEGER NOT NULL,
            sample_time TEXT NOT NULL,
            floating REAL DEFAULT 0,
            PRIMARY KEY (account_number, magic_number, sample_time)
        )
    `);

    // TABLE 12: SLIPPAGE REPORTED BY SLIPPAGE INSPECTOR (one row per closing deal ticket)
    db.exec(`
        CREATE TABLE IF NOT EXISTS trade_slippage (
            account_number TEXT NOT NULL,
            ticket TEXT NOT NULL,
            position_id TEXT DEFAULT '',
            magic_number INTEGER DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'na',
            slippage_points REAL,
            slippage_cost REAL,
            source TEXT DEFAULT '',
            updated_at TEXT DEFAULT (datetime('now')),
            PRIMARY KEY (account_number, ticket)
        )
    `);

    // Broker clock offset vs UTC (minutes) so samples line up with MT5 trade times
    if (!db.prepare('PRAGMA table_info(known_accounts)').all().some((c) => c.name === 'time_offset_min')) {
        db.exec('ALTER TABLE known_accounts ADD COLUMN time_offset_min INTEGER');
    }

    // Existing registries did not record whether a name was typed by the user or auto-generated.
    // Default "EA #..." names stay eligible for automatic naming by Slippage Inspector.
    if (!db.prepare('PRAGMA table_info(ea_registry)').all().some((c) => c.name === 'name_source')) {
        db.exec("ALTER TABLE ea_registry ADD COLUMN name_source TEXT NOT NULL DEFAULT 'default'");
        db.exec(`UPDATE ea_registry SET name_source = CASE
            WHEN ea_name = 'EA #' || magic_number OR ea_name = 'Unknown EA' THEN 'default'
            ELSE 'manual' END`);
    }

    // Dashboard auto-naming has been retired. Clear only names that were assigned
    // automatically; names typed by the user (name_source = 'manual') are preserved.
    db.prepare(`UPDATE ea_registry
        SET ea_name = 'EA #' || magic_number, name_source = 'default'
        WHERE name_source = 'auto'`).run();

    // ─── INDEXES ───
    db.exec(`
        CREATE INDEX IF NOT EXISTS idx_samples_time ON floating_samples(sample_time);
        CREATE INDEX IF NOT EXISTS idx_samples_account_time ON floating_samples(account_number, sample_time);
        CREATE INDEX IF NOT EXISTS idx_samples_magic_account_time ON floating_samples(magic_number, account_number, sample_time);
        CREATE INDEX IF NOT EXISTS idx_trades_account ON trades(account_number);
        CREATE INDEX IF NOT EXISTS idx_trades_magic ON trades(magic_number);
        CREATE INDEX IF NOT EXISTS idx_trades_close ON trades(close_time);
        CREATE INDEX IF NOT EXISTS idx_trades_combo ON trades(account_number, magic_number);
        CREATE INDEX IF NOT EXISTS idx_snapshots_date ON daily_snapshots(account_number, snapshot_date);
        CREATE INDEX IF NOT EXISTS idx_open_account ON open_positions(account_number);
        CREATE INDEX IF NOT EXISTS idx_open_magic ON open_positions(magic_number);
        CREATE INDEX IF NOT EXISTS idx_pending_account ON pending_orders(account_number);
        CREATE INDEX IF NOT EXISTS idx_pending_magic ON pending_orders(magic_number);
        CREATE INDEX IF NOT EXISTS idx_registry_name ON ea_registry(ea_name);
        CREATE INDEX IF NOT EXISTS idx_slippage_position ON trade_slippage(account_number, position_id);
    `);

    copyLegacy(renamed);
    console.log('✅ Database initialized');
}

initDB();
module.exports = db;
