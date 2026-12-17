use crate::models::*;
use crate::series_classifier::{normalize_search_text, ALL_SERIES_CATEGORIES};
use chrono::Utc;
use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;

pub struct Database {
    conn: Mutex<Connection>,
}

const ACCESSORY_TYPES: &[&str] = &[
    "glider",
    "contrail",
    "wrap",
    "music",
    "loadingscreen",
    "spray",
    "emoji",
    "toy",
    "aura",
    "shoe",
    "sidekick",
    "banner",
];

const BACKPACK_TYPES: &[&str] = &["backpack", "pet", "petcarrier"];

impl Database {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("No se pudo crear directorio de base de datos: {e}"))?;
        }
        let conn = Connection::open(db_path)
            .map_err(|e| format!("No se pudo abrir SQLite en {}: {e}", db_path.display()))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA temp_store = MEMORY;
             PRAGMA foreign_keys = ON;",
        )
        .map_err(|e| format!("Error configurando SQLite: {e}"))?;

        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS cosmetics (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                name_en TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                type_value TEXT NOT NULL DEFAULT '',
                type_display TEXT NOT NULL DEFAULT '',
                type_backend TEXT NOT NULL DEFAULT '',
                rarity_value TEXT NOT NULL DEFAULT '',
                rarity_display TEXT NOT NULL DEFAULT '',
                series_backend TEXT,
                series_display TEXT,
                series_category TEXT NOT NULL DEFAULT 'Sin serie identificada',
                series_source TEXT NOT NULL DEFAULT 'unclassified',
                series_colors_json TEXT NOT NULL DEFAULT '[]',
                set_value TEXT,
                set_backend TEXT,
                set_text TEXT,
                intro_chapter TEXT,
                intro_season TEXT,
                intro_text TEXT,
                icon_url TEXT,
                small_icon_url TEXT,
                featured_url TEXT,
                lego_url TEXT,
                variants_json TEXT NOT NULL DEFAULT '[]',
                showcase_video TEXT,
                meta_tags_json TEXT NOT NULL DEFAULT '[]',
                added_at TEXT,
                is_new INTEGER NOT NULL DEFAULT 0,
                is_favorite INTEGER NOT NULL DEFAULT 0,
                aliases_text TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT ''
            );

            CREATE INDEX IF NOT EXISTS idx_cosmetics_type ON cosmetics(type_value);
            CREATE INDEX IF NOT EXISTS idx_cosmetics_series ON cosmetics(series_category);
            CREATE INDEX IF NOT EXISTS idx_cosmetics_rarity ON cosmetics(rarity_value);
            CREATE INDEX IF NOT EXISTS idx_cosmetics_added ON cosmetics(added_at DESC);
            CREATE INDEX IF NOT EXISTS idx_cosmetics_fav ON cosmetics(is_favorite);
            CREATE INDEX IF NOT EXISTS idx_cosmetics_new ON cosmetics(is_new);

            CREATE VIRTUAL TABLE IF NOT EXISTS cosmetics_fts USING fts5(
                cosmetic_id,
                name,
                name_en,
                aliases_text,
                set_value,
                series_category,
                type_value
            );

            CREATE TABLE IF NOT EXISTS indexed_files (
                source TEXT NOT NULL,
                relative_path TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                mtime_secs INTEGER NOT NULL,
                quick_hash TEXT NOT NULL DEFAULT '',
                file_kind TEXT NOT NULL DEFAULT 'other',
                last_scan_id TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (source, relative_path)
            );

            CREATE TABLE IF NOT EXISTS local_assets (
                id TEXT PRIMARY KEY,
                file_path TEXT NOT NULL UNIQUE,
                file_name TEXT NOT NULL,
                format TEXT NOT NULL,
                asset_kind TEXT NOT NULL,
                linked_cosmetic_id TEXT,
                display_name TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                file_hash TEXT NOT NULL DEFAULT '',
                skeleton_profile TEXT NOT NULL DEFAULT 'Pendiente de inspección',
                textures_json TEXT NOT NULL DEFAULT '[]',
                resource_source TEXT NOT NULL DEFAULT 'imported_user',
                validation_status TEXT NOT NULL DEFAULT 'pending',
                validation_message TEXT NOT NULL DEFAULT '',
                animation_clips_count INTEGER NOT NULL DEFAULT 0,
                mesh_count INTEGER NOT NULL DEFAULT 0,
                clip_name TEXT,
                added_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_local_assets_linked ON local_assets(linked_cosmetic_id);

            CREATE TABLE IF NOT EXISTS scan_history (
                scan_id TEXT PRIMARY KEY,
                status TEXT NOT NULL,
                trigger_type TEXT NOT NULL,
                started_at TEXT NOT NULL,
                finished_at TEXT NOT NULL,
                duration_ms INTEGER NOT NULL,
                fortnite_version_before TEXT,
                fortnite_version_after TEXT,
                api_build_before TEXT,
                api_build_after TEXT,
                version_changed INTEGER NOT NULL DEFAULT 0,
                files_total INTEGER NOT NULL DEFAULT 0,
                files_added INTEGER NOT NULL DEFAULT 0,
                files_modified INTEGER NOT NULL DEFAULT 0,
                files_removed INTEGER NOT NULL DEFAULT 0,
                files_unchanged INTEGER NOT NULL DEFAULT 0,
                protected_archives_count INTEGER NOT NULL DEFAULT 0,
                local_3d_discovered INTEGER NOT NULL DEFAULT 0,
                cosmetics_synced INTEGER NOT NULL DEFAULT 0,
                new_cosmetics_detected INTEGER NOT NULL DEFAULT 0,
                api_synced INTEGER NOT NULL DEFAULT 0,
                summary TEXT NOT NULL DEFAULT '',
                error_message TEXT
            );

            CREATE TABLE IF NOT EXISTS studio_presets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                skin_id TEXT,
                skin_name TEXT NOT NULL,
                emote_id TEXT,
                emote_name TEXT NOT NULL,
                skin_asset_path TEXT,
                emote_asset_path TEXT,
                variant_tag TEXT,
                speed REAL NOT NULL DEFAULT 1.0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS external_candidates (
                id TEXT PRIMARY KEY,
                cosmetic_id TEXT NOT NULL,
                cosmetic_name TEXT NOT NULL,
                cosmetic_type TEXT NOT NULL,
                asset_kind TEXT NOT NULL,
                title TEXT NOT NULL,
                provider TEXT NOT NULL,
                author TEXT NOT NULL,
                license_name TEXT NOT NULL,
                license_verified INTEGER NOT NULL DEFAULT 0,
                license_url TEXT,
                source_url TEXT NOT NULL,
                download_url TEXT,
                thumbnail_url TEXT,
                format TEXT NOT NULL DEFAULT 'glb',
                quality_tier TEXT NOT NULL DEFAULT 'pending',
                visual_match_score INTEGER NOT NULL DEFAULT 0,
                skeleton_compatibility TEXT NOT NULL DEFAULT '',
                compatibility_score INTEGER NOT NULL DEFAULT 0,
                match_reasons_json TEXT NOT NULL DEFAULT '[]',
                approval_status TEXT NOT NULL DEFAULT 'pending_approval',
                auto_link_eligible INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                UNIQUE(cosmetic_id, source_url, asset_kind)
            );
            CREATE INDEX IF NOT EXISTS idx_ext_cand_cosmetic ON external_candidates(cosmetic_id);
            CREATE INDEX IF NOT EXISTS idx_ext_cand_status ON external_candidates(approval_status);

            CREATE TABLE IF NOT EXISTS keys_cache (
                build TEXT PRIMARY KEY,
                main_key TEXT NOT NULL,
                dynamic_keys_json TEXT NOT NULL DEFAULT '[]',
                provider TEXT NOT NULL,
                fetched_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS provider_quarantine (
                provider TEXT PRIMARY KEY,
                status_code INTEGER NOT NULL,
                reason TEXT NOT NULL,
                quarantined_until TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS pipeline_state (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS model_cache (
                build TEXT NOT NULL,
                asset_path TEXT NOT NULL,
                cosmetic_id TEXT,
                gltf_path TEXT NOT NULL,
                tier INTEGER NOT NULL DEFAULT 1,
                tier2_valid INTEGER NOT NULL DEFAULT 1,
                exported_at TEXT NOT NULL,
                PRIMARY KEY (build, asset_path)
            );
            CREATE INDEX IF NOT EXISTS idx_model_cache_asset ON model_cache(asset_path);
            CREATE INDEX IF NOT EXISTS idx_model_cache_cosmetic ON model_cache(cosmetic_id);

            CREATE TABLE IF NOT EXISTS build_snapshots (
                build TEXT PRIMARY KEY,
                captured_at TEXT NOT NULL,
                cosmetic_count INTEGER NOT NULL DEFAULT 0,
                skins_count INTEGER NOT NULL DEFAULT 0,
                emotes_count INTEGER NOT NULL DEFAULT 0,
                items_json TEXT NOT NULL DEFAULT '[]'
            );",
        )
        .map_err(|e| format!("Error inicializando esquema SQLite: {e}"))?;

        // Idempotent migrations on `cosmetics` for game-first pipeline metadata
        let mut cosmetic_cols: HashSet<String> = HashSet::new();
        if let Ok(mut stmt) = conn.prepare("PRAGMA table_info(cosmetics)") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) {
                for col in rows.flatten() {
                    cosmetic_cols.insert(col);
                }
            }
        }
        let cosmetic_migrations: &[(&str, &str)] = &[
            ("inventory_source", "ALTER TABLE cosmetics ADD COLUMN inventory_source TEXT NOT NULL DEFAULT 'legacy'"),
            ("metadata_source", "ALTER TABLE cosmetics ADD COLUMN metadata_source TEXT NOT NULL DEFAULT 'game_native'"),
            ("game_asset_path", "ALTER TABLE cosmetics ADD COLUMN game_asset_path TEXT"),
            ("mesh_asset_path", "ALTER TABLE cosmetics ADD COLUMN mesh_asset_path TEXT"),
            ("modelability", "ALTER TABLE cosmetics ADD COLUMN modelability TEXT NOT NULL DEFAULT 'modelable'"),
            ("external_price_vbucks", "ALTER TABLE cosmetics ADD COLUMN external_price_vbucks INTEGER"),
            ("model_origin", "ALTER TABLE cosmetics ADD COLUMN model_origin TEXT"),
            ("model_stale", "ALTER TABLE cosmetics ADD COLUMN model_stale INTEGER NOT NULL DEFAULT 0"),
            ("fallback_reason", "ALTER TABLE cosmetics ADD COLUMN fallback_reason TEXT"),
        ];
        for (col_name, sql) in cosmetic_migrations {
            if !cosmetic_cols.contains(*col_name) {
                let _ = conn.execute(sql, []);
            }
        }
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_cosmetics_mesh_path ON cosmetics(mesh_asset_path)",
            [],
        );

        // Migraciones idempotentes sobre bases existentes (preserva datos sin pérdida)
        let mut existing_cols: HashSet<String> = HashSet::new();
        if let Ok(mut stmt) = conn.prepare("PRAGMA table_info(local_assets)") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) {
                for col in rows.flatten() {
                    existing_cols.insert(col);
                }
            }
        }
        let migrations: &[(&str, &str)] = &[
            ("file_hash", "ALTER TABLE local_assets ADD COLUMN file_hash TEXT NOT NULL DEFAULT ''"),
            ("skeleton_profile", "ALTER TABLE local_assets ADD COLUMN skeleton_profile TEXT NOT NULL DEFAULT 'Pendiente de inspección'"),
            ("textures_json", "ALTER TABLE local_assets ADD COLUMN textures_json TEXT NOT NULL DEFAULT '[]'"),
            ("resource_source", "ALTER TABLE local_assets ADD COLUMN resource_source TEXT NOT NULL DEFAULT 'imported_user'"),
            ("quality_tier", "ALTER TABLE local_assets ADD COLUMN quality_tier TEXT NOT NULL DEFAULT 'external_verified_license'"),
            ("provider_name", "ALTER TABLE local_assets ADD COLUMN provider_name TEXT NOT NULL DEFAULT 'Importación local'"),
            ("author_name", "ALTER TABLE local_assets ADD COLUMN author_name TEXT NOT NULL DEFAULT 'Usuario / Proveedor autorizado'"),
            ("license_name", "ALTER TABLE local_assets ADD COLUMN license_name TEXT NOT NULL DEFAULT 'Licencia local del usuario'"),
            ("license_url", "ALTER TABLE local_assets ADD COLUMN license_url TEXT"),
            ("source_page_url", "ALTER TABLE local_assets ADD COLUMN source_page_url TEXT"),
            ("compatibility_score", "ALTER TABLE local_assets ADD COLUMN compatibility_score INTEGER NOT NULL DEFAULT 0"),
            ("validation_status", "ALTER TABLE local_assets ADD COLUMN validation_status TEXT NOT NULL DEFAULT 'pending'"),
            ("validation_message", "ALTER TABLE local_assets ADD COLUMN validation_message TEXT NOT NULL DEFAULT ''"),
            ("animation_clips_count", "ALTER TABLE local_assets ADD COLUMN animation_clips_count INTEGER NOT NULL DEFAULT 0"),
            ("mesh_count", "ALTER TABLE local_assets ADD COLUMN mesh_count INTEGER NOT NULL DEFAULT 0"),
            ("clip_name", "ALTER TABLE local_assets ADD COLUMN clip_name TEXT"),
        ];
        for (col_name, sql) in migrations {
            if !existing_cols.contains(*col_name) {
                let _ = conn.execute(sql, []);
            }
        }
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_local_assets_hash ON local_assets(file_hash)",
            [],
        );
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_cosmetics_chapter ON cosmetics(intro_chapter)",
            [],
        );
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_cosmetics_season ON cosmetics(intro_season)",
            [],
        );
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_cosmetics_set ON cosmetics(set_value)",
            [],
        );

        // Idempotent migration on `studio_presets` for full 3D Locker Combo slots
        let mut preset_cols: HashSet<String> = HashSet::new();
        if let Ok(mut stmt) = conn.prepare("PRAGMA table_info(studio_presets)") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) {
                for col in rows.flatten() {
                    preset_cols.insert(col);
                }
            }
        }
        for (col_name, sql) in &[
            ("backpack_id", "ALTER TABLE studio_presets ADD COLUMN backpack_id TEXT"),
            ("backpack_name", "ALTER TABLE studio_presets ADD COLUMN backpack_name TEXT"),
            ("pickaxe_id", "ALTER TABLE studio_presets ADD COLUMN pickaxe_id TEXT"),
            ("pickaxe_name", "ALTER TABLE studio_presets ADD COLUMN pickaxe_name TEXT"),
            ("glider_id", "ALTER TABLE studio_presets ADD COLUMN glider_id TEXT"),
            ("glider_name", "ALTER TABLE studio_presets ADD COLUMN glider_name TEXT"),
            ("shoe_id", "ALTER TABLE studio_presets ADD COLUMN shoe_id TEXT"),
            ("shoe_name", "ALTER TABLE studio_presets ADD COLUMN shoe_name TEXT"),
        ] {
            if !preset_cols.contains(*col_name) {
                let _ = conn.execute(sql, []);
            }
        }

        // Upgrade existing Wrap rows so they immediately support 3D weapon/vehicle preview
        let _ = conn.execute(
            "UPDATE cosmetics
             SET modelability = 'modelable',
                 mesh_asset_path = COALESCE(mesh_asset_path, game_asset_path),
                 model_origin = CASE WHEN model_origin = 'non_modelable' THEN NULL ELSE model_origin END
             WHERE type_value = 'wrap' AND modelability = 'non_modelable'",
            [],
        );

        // Contrails are pure Niagara particle trails with zero 3D mesh geometry; classify as non_modelable cleanly
        let _ = conn.execute(
            "UPDATE cosmetics
             SET modelability = 'non_modelable',
                 model_origin = 'non_modelable',
                 fallback_reason = NULL
             WHERE type_value = 'contrail' AND modelability != 'non_modelable'",
            [],
        );

        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_setting(&self, key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM app_settings WHERE key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let mut s = AppSettings::default();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT key, value FROM app_settings")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;

        for row in rows.flatten() {
            match row.0.as_str() {
                "manual_fortnite_path" => {
                    if !row.1.is_empty() {
                        s.manual_fortnite_path = Some(row.1);
                    }
                }
                "detected_fortnite_path" => {
                    if !row.1.is_empty() {
                        s.detected_fortnite_path = Some(row.1);
                    }
                }
                "detected_fortnite_source" => {
                    if !row.1.is_empty() {
                        s.detected_fortnite_source = Some(row.1);
                    }
                }
                "authorized_3d_folder" => {
                    if !row.1.is_empty() {
                        s.authorized_3d_folder = Some(row.1);
                    }
                }
                "auto_check_enabled" => s.auto_check_enabled = row.1 == "true",
                "auto_check_interval_minutes" => {
                    if let Ok(v) = row.1.parse::<u64>() {
                        s.auto_check_interval_minutes = v.max(5);
                    }
                }
                "offline_mode" => s.offline_mode = row.1 == "true",
                "cache_images_locally" => s.cache_images_locally = row.1 == "true",
                "last_detected_version" => {
                    if !row.1.is_empty() {
                        s.last_detected_version = Some(row.1);
                    }
                }
                "last_api_build" => {
                    if !row.1.is_empty() {
                        s.last_api_build = Some(row.1);
                    }
                }
                "last_scan_at" => {
                    if !row.1.is_empty() {
                        s.last_scan_at = Some(row.1);
                    }
                }
                "last_api_sync_at" => {
                    if !row.1.is_empty() {
                        s.last_api_sync_at = Some(row.1);
                    }
                }
                _ => {}
            }
        }
        Ok(s)
    }

    pub fn save_settings(&self, s: &AppSettings) -> Result<(), String> {
        let pairs: Vec<(&str, String)> = vec![
            (
                "manual_fortnite_path",
                s.manual_fortnite_path.clone().unwrap_or_default(),
            ),
            (
                "authorized_3d_folder",
                s.authorized_3d_folder.clone().unwrap_or_default(),
            ),
            ("auto_check_enabled", s.auto_check_enabled.to_string()),
            (
                "auto_check_interval_minutes",
                s.auto_check_interval_minutes.max(5).to_string(),
            ),
            ("offline_mode", s.offline_mode.to_string()),
            ("cache_images_locally", s.cache_images_locally.to_string()),
        ];
        for (k, v) in pairs {
            self.set_setting(k, &v)?;
        }
        Ok(())
    }

    /// Guarda automáticamente la instalación de Fortnite detectada en SQLite
    /// (ruta, versión y sistema de detección) para recordarla entre reinicios.
    pub fn save_detected_installation(&self, inst: &FortniteInstallation) -> Result<(), String> {
        if !inst.detected || inst.install_location.trim().is_empty() {
            return Ok(());
        }
        self.set_setting("detected_fortnite_path", &inst.install_location)?;
        self.set_setting("last_detected_version", &inst.app_version)?;
        self.set_setting("detected_fortnite_source", &inst.source)?;
        Ok(())
    }

    pub fn get_remembered_installation(
        &self,
    ) -> Result<Option<crate::epic_detector::RememberedInstallation>, String> {
        let s = self.get_settings()?;
        match (s.detected_fortnite_path, s.last_detected_version) {
            (Some(path), Some(version)) if !path.trim().is_empty() => {
                Ok(Some(crate::epic_detector::RememberedInstallation {
                    path,
                    version,
                    source: s
                        .detected_fortnite_source
                        .unwrap_or_else(|| "eglv2_installations_jsonl".to_string()),
                }))
            }
            _ => Ok(None),
        }
    }

    /// Inserta o actualiza todo el catálogo en una transacción atómica, preservando favoritos
    /// y reconstruyendo el índice FTS5. Devuelve `(total_upserted, newly_added_count)`.
    pub fn upsert_cosmetics_batch(&self, items: &[CosmeticItem]) -> Result<(usize, usize), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        // Obtener IDs previos para saber cuántos son realmente nuevos en la BD local
        let mut existing_ids: HashSet<String> = HashSet::new();
        {
            let mut stmt = tx
                .prepare("SELECT id FROM cosmetics")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for r in rows.flatten() {
                existing_ids.insert(r);
            }
        }

        let now = Utc::now().to_rfc3339();
        let mut newly_added = 0usize;

        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO cosmetics (
                        id, name, name_en, description, type_value, type_display, type_backend,
                        rarity_value, rarity_display, series_backend, series_display,
                        series_category, series_source, series_colors_json,
                        set_value, set_backend, set_text, intro_chapter, intro_season, intro_text,
                        icon_url, small_icon_url, featured_url, lego_url, variants_json,
                        showcase_video, meta_tags_json, added_at, is_new, is_favorite, aliases_text, updated_at
                    ) VALUES (
                        ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                        ?8, ?9, ?10, ?11,
                        ?12, ?13, ?14,
                        ?15, ?16, ?17, ?18, ?19, ?20,
                        ?21, ?22, ?23, ?24, ?25,
                        ?26, ?27, ?28, ?29, ?30, ?31, ?32
                    )
                    ON CONFLICT(id) DO UPDATE SET
                        name = excluded.name,
                        name_en = excluded.name_en,
                        description = excluded.description,
                        type_value = excluded.type_value,
                        type_display = excluded.type_display,
                        type_backend = excluded.type_backend,
                        rarity_value = excluded.rarity_value,
                        rarity_display = excluded.rarity_display,
                        series_backend = excluded.series_backend,
                        series_display = excluded.series_display,
                        series_category = excluded.series_category,
                        series_source = excluded.series_source,
                        series_colors_json = excluded.series_colors_json,
                        set_value = excluded.set_value,
                        set_backend = excluded.set_backend,
                        set_text = excluded.set_text,
                        intro_chapter = excluded.intro_chapter,
                        intro_season = excluded.intro_season,
                        intro_text = excluded.intro_text,
                        icon_url = excluded.icon_url,
                        small_icon_url = excluded.small_icon_url,
                        featured_url = excluded.featured_url,
                        lego_url = excluded.lego_url,
                        variants_json = excluded.variants_json,
                        showcase_video = excluded.showcase_video,
                        meta_tags_json = excluded.meta_tags_json,
                        added_at = excluded.added_at,
                        is_new = excluded.is_new,
                        aliases_text = excluded.aliases_text,
                        updated_at = excluded.updated_at",
                )
                .map_err(|e| e.to_string())?;

            for item in items {
                if !existing_ids.contains(&item.id) {
                    newly_added += 1;
                }
                let colors_json =
                    serde_json::to_string(&item.series_colors).unwrap_or_else(|_| "[]".into());
                let variants_json =
                    serde_json::to_string(&item.variants).unwrap_or_else(|_| "[]".into());
                let meta_json =
                    serde_json::to_string(&item.meta_tags).unwrap_or_else(|_| "[]".into());

                stmt.execute(params![
                    item.id,
                    item.name,
                    item.name_en,
                    item.description,
                    item.type_value,
                    item.type_display,
                    item.type_backend,
                    item.rarity_value,
                    item.rarity_display,
                    item.series_backend,
                    item.series_display,
                    item.series_category,
                    item.series_source,
                    colors_json,
                    item.set_value,
                    item.set_backend,
                    item.set_text,
                    item.intro_chapter,
                    item.intro_season,
                    item.intro_text,
                    item.icon_url,
                    item.small_icon_url,
                    item.featured_url,
                    item.lego_url,
                    variants_json,
                    item.showcase_video,
                    meta_json,
                    item.added_at,
                    if item.is_new { 1 } else { 0 },
                    if item.is_favorite { 1 } else { 0 },
                    item.aliases_text,
                    now,
                ])
                .map_err(|e| format!("Error guardando cosmético {}: {e}", item.id))?;
            }
        }

        // Reconstruir FTS5 para búsquedas en <10ms
        tx.execute("DELETE FROM cosmetics_fts", [])
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO cosmetics_fts (cosmetic_id, name, name_en, aliases_text, set_value, series_category, type_value)
             SELECT id, name, name_en, aliases_text, COALESCE(set_value, ''), series_category, type_value
             FROM cosmetics",
            [],
        )
        .map_err(|e| format!("Error reconstruyendo índice FTS5: {e}"))?;

        tx.commit().map_err(|e| e.to_string())?;
        Ok((items.len(), newly_added))
    }

    fn map_cosmetic_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<CosmeticItem> {
        let colors_str: String = row.get(13)?;
        let variants_str: String = row.get(24)?;
        let meta_str: String = row.get(26)?;
        Ok(CosmeticItem {
            id: row.get(0)?,
            name: row.get(1)?,
            name_en: row.get(2)?,
            description: row.get(3)?,
            type_value: row.get(4)?,
            type_display: row.get(5)?,
            type_backend: row.get(6)?,
            rarity_value: row.get(7)?,
            rarity_display: row.get(8)?,
            series_backend: row.get(9)?,
            series_display: row.get(10)?,
            series_category: row.get(11)?,
            series_source: row.get(12)?,
            series_colors: serde_json::from_str(&colors_str).unwrap_or_default(),
            set_value: row.get(14)?,
            set_backend: row.get(15)?,
            set_text: row.get(16)?,
            intro_chapter: row.get(17)?,
            intro_season: row.get(18)?,
            intro_text: row.get(19)?,
            icon_url: row.get(20)?,
            small_icon_url: row.get(21)?,
            featured_url: row.get(22)?,
            lego_url: row.get(23)?,
            variants: serde_json::from_str(&variants_str).unwrap_or_default(),
            showcase_video: row.get(25)?,
            meta_tags: serde_json::from_str(&meta_str).unwrap_or_default(),
            added_at: row.get(27)?,
            is_new: row.get::<_, i32>(28)? != 0,
            is_favorite: row.get::<_, i32>(29)? != 0,
            aliases_text: row.get(30)?,
            local_asset_path: row.get(31)?,
            local_asset_format: row.get(32)?,
            local_asset_source: row.get(33)?,
            local_asset_validation: row.get(34)?,
            local_asset_quality: row.get(35)?,
            inventory_source: row.get(36)?,
            metadata_source: row.get(37)?,
            game_asset_path: row.get(38)?,
            mesh_asset_path: row.get(39)?,
            modelability: row.get(40)?,
            external_price_vbucks: row.get::<_, Option<i64>>(41)?.map(|v| v as u32),
            model_origin: row.get(42)?,
            model_stale: row.get::<_, i32>(43)? != 0,
            fallback_reason: row.get(44)?,
        })
    }

    pub fn search_cosmetics(
        &self,
        params_in: &SearchCosmeticsParams,
    ) -> Result<SearchCosmeticsResult, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let limit = params_in.limit.unwrap_or(60).clamp(1, 200);
        let offset = params_in.offset.unwrap_or(0);

        let mut where_clauses: Vec<String> = Vec::new();
        let mut values: Vec<Value> = Vec::new();

        // Filtro por consulta real (nombre ES, nombre EN, alias, ID, serie, conjunto)
        let raw_query = params_in
            .query
            .as_deref()
            .unwrap_or("")
            .trim()
            .to_string();
        let norm_query = normalize_search_text(&raw_query);

        if !raw_query.is_empty() {
            let fts_terms: Vec<String> = norm_query
                .split_whitespace()
                .filter(|w| !w.is_empty())
                .map(|w| {
                    let clean = w.replace('"', "");
                    format!("\"{}\"*", clean)
                })
                .collect();

            let like_pattern = format!("%{}%", raw_query.to_lowercase());
            let norm_like = format!("%{}%", norm_query);

            if !fts_terms.is_empty() {
                let fts_match = fts_terms.join(" AND ");
                where_clauses.push(
                    "(c.id IN (SELECT cosmetic_id FROM cosmetics_fts WHERE cosmetics_fts MATCH ?)
                      OR LOWER(c.id) LIKE ?
                      OR LOWER(c.name) LIKE ?
                      OR LOWER(c.name_en) LIKE ?
                      OR LOWER(c.aliases_text) LIKE ?)"
                        .to_string(),
                );
                values.push(Value::Text(fts_match));
                values.push(Value::Text(like_pattern.clone()));
                values.push(Value::Text(like_pattern.clone()));
                values.push(Value::Text(like_pattern));
                values.push(Value::Text(norm_like));
            } else {
                where_clauses.push(
                    "(LOWER(c.id) LIKE ? OR LOWER(c.name) LIKE ? OR LOWER(c.name_en) LIKE ?)"
                        .to_string(),
                );
                values.push(Value::Text(like_pattern.clone()));
                values.push(Value::Text(like_pattern.clone()));
                values.push(Value::Text(like_pattern));
            }
        }

        // Filtro por tipo
        if let Some(ref types_vec) = params_in.types_filter {
            if !types_vec.is_empty() {
                let placeholders = vec!["?"; types_vec.len()].join(", ");
                where_clauses.push(format!("c.type_value IN ({})", placeholders));
                for t in types_vec {
                    values.push(Value::Text(t.clone()));
                }
            }
        } else if let Some(ref ctype) = params_in.cosmetic_type {
            let ct = ctype.trim();
            if !ct.is_empty() && ct != "all" {
                if ct == "accessories" {
                    let placeholders = vec!["?"; ACCESSORY_TYPES.len()].join(", ");
                    where_clauses.push(format!("c.type_value IN ({})", placeholders));
                    for t in ACCESSORY_TYPES {
                        values.push(Value::Text((*t).to_string()));
                    }
                } else if ct == "pet" {
                    where_clauses.push(
                        "(c.type_value IN ('pet', 'petcarrier') OR (c.type_value = 'backpack' AND (LOWER(c.id) LIKE 'petcarrier_%' OR LOWER(c.type_backend) LIKE '%pet%')))".to_string(),
                    );
                } else if ct == "backpack" {
                    let placeholders = vec!["?"; BACKPACK_TYPES.len()].join(", ");
                    where_clauses.push(format!("c.type_value IN ({})", placeholders));
                    for t in BACKPACK_TYPES {
                        values.push(Value::Text((*t).to_string()));
                    }
                } else {
                    where_clauses.push("c.type_value = ?".to_string());
                    values.push(Value::Text(ct.to_string()));
                }
            }
        }

        // Filtro por serie
        if let Some(ref series) = params_in.series_category {
            let sc = series.trim();
            if !sc.is_empty() && sc != "all" {
                where_clauses.push("c.series_category = ?".to_string());
                values.push(Value::Text(sc.to_string()));
            }
        }

        // Filtro por rareza
        if let Some(ref rarity) = params_in.rarity {
            let r = rarity.trim();
            if !r.is_empty() && r != "all" {
                where_clauses.push("LOWER(c.rarity_value) = LOWER(?)".to_string());
                values.push(Value::Text(r.to_string()));
            }
        }

        // Filtros avanzados: capítulo, temporada, conjunto/set, etiquetas rápidas
        if let Some(ref chap) = params_in.intro_chapter {
            let ch = chap.trim();
            if !ch.is_empty() && ch != "all" {
                where_clauses.push("LOWER(COALESCE(c.intro_chapter, '')) = LOWER(?)".to_string());
                values.push(Value::Text(ch.to_string()));
            }
        }
        if let Some(ref season) = params_in.intro_season {
            let s = season.trim();
            if !s.is_empty() && s != "all" {
                where_clauses.push("LOWER(COALESCE(c.intro_season, '')) = LOWER(?)".to_string());
                values.push(Value::Text(s.to_string()));
            }
        }
        if let Some(ref set_q) = params_in.set_query {
            let sq = set_q.trim();
            if !sq.is_empty() && sq != "all" {
                let pat = format!("%{}%", sq.to_lowercase());
                where_clauses.push(
                    "(LOWER(COALESCE(c.set_value, '')) LIKE ? OR LOWER(COALESCE(c.set_text, '')) LIKE ?)"
                        .to_string(),
                );
                values.push(Value::Text(pat.clone()));
                values.push(Value::Text(pat));
            }
        }
        if params_in.has_variants.unwrap_or(false) {
            where_clauses.push(
                "(c.variants_json IS NOT NULL AND TRIM(c.variants_json) NOT IN ('', '[]'))"
                    .to_string(),
            );
        }
        if params_in.has_built_in_emote.unwrap_or(false) {
            where_clauses.push(
                "(LOWER(c.description) LIKE '%integrado%' OR LOWER(c.description) LIKE '%built-in%' OR LOWER(c.meta_tags_json) LIKE '%builtin%')"
                    .to_string(),
            );
        }
        if params_in.only_reactive.unwrap_or(false) {
            where_clauses.push(
                "(LOWER(c.description) LIKE '%reactiv%' OR LOWER(c.meta_tags_json) LIKE '%reactive%')"
                    .to_string(),
            );
        }
        if params_in.only_with_audio.unwrap_or(false) {
            where_clauses.push(
                "c.type_value IN ('emote', 'music', 'pickaxe', 'glider', 'toy')".to_string(),
            );
        }

        if params_in.only_favorites.unwrap_or(false) {
            where_clauses.push("c.is_favorite = 1".to_string());
        }

        if params_in.only_new.unwrap_or(false) {
            where_clauses.push("c.is_new = 1".to_string());
        }

        if params_in.only_with_3d.unwrap_or(false) {
            where_clauses.push(
                "(la.file_path IS NOT NULL OR c.model_origin IN ('game_asset', 'same_build_cache', 'previous_build_outdated'))"
                    .to_string(),
            );
        }

        let where_sql = if where_clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", where_clauses.join(" AND "))
        };

        // Contar total
        let count_sql = format!(
            "SELECT COUNT(*) FROM cosmetics c
             LEFT JOIN local_assets la ON la.linked_cosmetic_id = c.id
             {}",
            where_sql
        );
        let total: usize = conn
            .query_row(&count_sql, params_from_iter(values.iter()), |row| {
                row.get::<_, i64>(0)
            })
            .map_err(|e| format!("Error contando cosméticos: {e}"))? as usize;

        // Ordenación inteligente
        let sort_mode = params_in.sort_by.as_deref().unwrap_or("relevance");
        let mut query_values = values.clone();

        let order_sql = if !raw_query.is_empty() && sort_mode == "relevance" {
            let exact = raw_query.to_lowercase();
            let prefix = format!("{}%", exact);
            query_values.push(Value::Text(exact.clone()));
            query_values.push(Value::Text(exact.clone()));
            query_values.push(Value::Text(exact));
            query_values.push(Value::Text(prefix.clone()));
            query_values.push(Value::Text(prefix));
            "ORDER BY
                CASE
                    WHEN LOWER(c.name) = ? OR LOWER(c.name_en) = ? THEN 0
                    WHEN LOWER(c.id) = ? THEN 1
                    WHEN LOWER(c.name) LIKE ? OR LOWER(c.name_en) LIKE ? THEN 2
                    ELSE 3
                END ASC,
                c.added_at DESC,
                c.name ASC"
        } else {
            match sort_mode {
                "name_asc" => "ORDER BY c.name COLLATE NOCASE ASC",
                "name_desc" => "ORDER BY c.name COLLATE NOCASE DESC",
                "newest" => "ORDER BY c.is_new DESC, COALESCE(c.added_at, c.updated_at) DESC, c.name ASC",
                "rarity" => {
                    "ORDER BY CASE LOWER(c.rarity_value)
                        WHEN 'mythic' THEN 1
                        WHEN 'legendary' THEN 2
                        WHEN 'marvel' THEN 3
                        WHEN 'dc' THEN 3
                        WHEN 'starwars' THEN 3
                        WHEN 'gaminglegends' THEN 3
                        WHEN 'icon' THEN 3
                        WHEN 'epic' THEN 4
                        WHEN 'rare' THEN 5
                        WHEN 'uncommon' THEN 6
                        ELSE 7 END ASC, c.name ASC"
                }
                _ => "ORDER BY c.is_new DESC, COALESCE(c.added_at, c.updated_at) DESC, c.name ASC",
            }
        };

        query_values.push(Value::Integer(limit as i64));
        query_values.push(Value::Integer(offset as i64));

        let select_sql = format!(
            "SELECT
                c.id, c.name, c.name_en, c.description, c.type_value, c.type_display, c.type_backend,
                c.rarity_value, c.rarity_display, c.series_backend, c.series_display,
                c.series_category, c.series_source, c.series_colors_json,
                c.set_value, c.set_backend, c.set_text, c.intro_chapter, c.intro_season, c.intro_text,
                c.icon_url, c.small_icon_url, c.featured_url, c.lego_url, c.variants_json,
                c.showcase_video, c.meta_tags_json, c.added_at, c.is_new, c.is_favorite, c.aliases_text,
                la.file_path, la.format, la.resource_source, la.validation_status, la.quality_tier,
                c.inventory_source, c.metadata_source, c.game_asset_path, c.mesh_asset_path,
                c.modelability, c.external_price_vbucks, c.model_origin, c.model_stale, c.fallback_reason
             FROM cosmetics c
             LEFT JOIN local_assets la ON la.linked_cosmetic_id = c.id
             {}
             GROUP BY c.id
             {}
             LIMIT ? OFFSET ?",
            where_sql, order_sql
        );

        let mut stmt = conn
            .prepare(&select_sql)
            .map_err(|e| format!("Error preparando consulta: {e}"))?;
        let rows = stmt
            .query_map(params_from_iter(query_values.iter()), Self::map_cosmetic_row)
            .map_err(|e| format!("Error ejecutando consulta: {e}"))?;

        let mut items = Vec::new();
        for r in rows {
            if let Ok(item) = r {
                items.push(item);
            }
        }

        Ok(SearchCosmeticsResult {
            items,
            total,
            limit,
            offset,
        })
    }

    pub fn get_cosmetic_by_id(&self, id: &str) -> Result<Option<CosmeticItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT
                c.id, c.name, c.name_en, c.description, c.type_value, c.type_display, c.type_backend,
                c.rarity_value, c.rarity_display, c.series_backend, c.series_display,
                c.series_category, c.series_source, c.series_colors_json,
                c.set_value, c.set_backend, c.set_text, c.intro_chapter, c.intro_season, c.intro_text,
                c.icon_url, c.small_icon_url, c.featured_url, c.lego_url, c.variants_json,
                c.showcase_video, c.meta_tags_json, c.added_at, c.is_new, c.is_favorite, c.aliases_text,
                la.file_path, la.format, la.resource_source, la.validation_status, la.quality_tier,
                c.inventory_source, c.metadata_source, c.game_asset_path, c.mesh_asset_path,
                c.modelability, c.external_price_vbucks, c.model_origin, c.model_stale, c.fallback_reason
             FROM cosmetics c
             LEFT JOIN local_assets la ON la.linked_cosmetic_id = c.id
             WHERE c.id = ?1
             ORDER BY CASE la.quality_tier
                WHEN 'game_extracted' THEN 0
                WHEN 'original_authorized' THEN 1
                WHEN 'external_verified_license' THEN 2
                WHEN 'external_recreation_authorized' THEN 3
                WHEN 'alternative_animation' THEN 4
                WHEN 'demo' THEN 5
                ELSE 6 END ASC
             LIMIT 1",
            params![id],
            Self::map_cosmetic_row,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn toggle_favorite(&self, cosmetic_id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let current: i32 = conn
            .query_row(
                "SELECT is_favorite FROM cosmetics WHERE id = ?1",
                params![cosmetic_id],
                |row| row.get(0),
            )
            .map_err(|e| format!("Cosmético no encontrado: {e}"))?;
        let next = if current == 0 { 1 } else { 0 };
        conn.execute(
            "UPDATE cosmetics SET is_favorite = ?1 WHERE id = ?2",
            params![next, cosmetic_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(next == 1)
    }

    pub fn get_dashboard_stats(&self, detected_version: Option<String>) -> Result<DashboardStats, String> {
        let settings = self.get_settings()?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;

        let count_query = |sql: &str| -> usize {
            conn.query_row(sql, [], |r| r.get::<_, i64>(0))
                .unwrap_or(0) as usize
        };

        let total_cosmetics = count_query("SELECT COUNT(*) FROM cosmetics");
        let skins_count = count_query("SELECT COUNT(*) FROM cosmetics WHERE type_value = 'outfit'");
        let emotes_count = count_query("SELECT COUNT(*) FROM cosmetics WHERE type_value = 'emote'");
        let backpacks_count = count_query(
            "SELECT COUNT(*) FROM cosmetics WHERE type_value IN ('backpack','pet','petcarrier')",
        );
        let pickaxes_count =
            count_query("SELECT COUNT(*) FROM cosmetics WHERE type_value = 'pickaxe'");
        let sprites_count =
            count_query("SELECT COUNT(*) FROM cosmetics WHERE type_value = 'sprite'");
        let accessories_count = count_query(
            "SELECT COUNT(*) FROM cosmetics WHERE type_value IN ('glider','contrail','wrap','music','loadingscreen','spray','emoji','toy','aura','shoe','sidekick','banner')",
        );
        let favorites_count =
            count_query("SELECT COUNT(*) FROM cosmetics WHERE is_favorite = 1");
        let new_cosmetics_count = count_query("SELECT COUNT(*) FROM cosmetics WHERE is_new = 1");
        let local_3d_assets_count = count_query("SELECT COUNT(*) FROM local_assets");
        let indexed_files_count = count_query("SELECT COUNT(*) FROM indexed_files");
        let protected_archives_count = count_query(
            "SELECT COUNT(*) FROM indexed_files WHERE file_kind = 'protected_native_archive'",
        );

        let mut series_map: HashMap<String, usize> = HashMap::new();
        if let Ok(mut stmt) =
            conn.prepare("SELECT series_category, COUNT(*) FROM cosmetics GROUP BY series_category")
        {
            if let Ok(rows) =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as usize)))
            {
                for (cat, cnt) in rows.flatten() {
                    series_map.insert(cat, cnt);
                }
            }
        }

        let series_breakdown = ALL_SERIES_CATEGORIES
            .iter()
            .map(|&cat| SeriesStat {
                category: cat.to_string(),
                count: *series_map.get(cat).unwrap_or(&0),
            })
            .collect();

        let sync_status = if total_cosmetics == 0 {
            "never_synced".to_string()
        } else if settings.offline_mode {
            "offline_ready".to_string()
        } else {
            "synced".to_string()
        };

        Ok(DashboardStats {
            total_cosmetics,
            skins_count,
            emotes_count,
            backpacks_count,
            pickaxes_count,
            sprites_count,
            accessories_count,
            favorites_count,
            new_cosmetics_count,
            local_3d_assets_count,
            indexed_files_count,
            protected_archives_count,
            series_breakdown,
            sync_status,
            last_scan_at: settings.last_scan_at,
            last_api_sync_at: settings.last_api_sync_at,
            detected_fortnite_version: detected_version.or(settings.last_detected_version),
            api_build_version: settings.last_api_build,
            offline_mode: settings.offline_mode,
        })
    }

    // --- Indexed Files (Incremental Scanner) ---

    pub fn load_indexed_files(
        &self,
        source: &str,
    ) -> Result<HashMap<String, (u64, i64, String, String)>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT relative_path, size_bytes, mtime_secs, quick_hash, file_kind
                 FROM indexed_files WHERE source = ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![source], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)? as u64,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut map = HashMap::new();
        for (p, sz, mt, h, kind) in rows.flatten() {
            map.insert(p, (sz, mt, h, kind));
        }
        Ok(map)
    }

    pub fn apply_indexed_file_changes(
        &self,
        source: &str,
        scan_id: &str,
        upserts: &[(String, u64, i64, String, String)],
        removed_paths: &[String],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut upsert_stmt = tx
                .prepare(
                    "INSERT INTO indexed_files (source, relative_path, size_bytes, mtime_secs, quick_hash, file_kind, last_scan_id)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                     ON CONFLICT(source, relative_path) DO UPDATE SET
                        size_bytes = excluded.size_bytes,
                        mtime_secs = excluded.mtime_secs,
                        quick_hash = excluded.quick_hash,
                        file_kind = excluded.file_kind,
                        last_scan_id = excluded.last_scan_id",
                )
                .map_err(|e| e.to_string())?;

            for (path, size, mtime, hash, kind) in upserts {
                upsert_stmt
                    .execute(params![
                        source,
                        path,
                        *size as i64,
                        mtime,
                        hash,
                        kind,
                        scan_id
                    ])
                    .map_err(|e| e.to_string())?;
            }
        }
        {
            let mut del_stmt = tx
                .prepare("DELETE FROM indexed_files WHERE source = ?1 AND relative_path = ?2")
                .map_err(|e| e.to_string())?;
            for path in removed_paths {
                del_stmt
                    .execute(params![source, path])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    // --- Local 3D Assets (Biblioteca completa de recursos 3D + Calidad 6 niveles) ---

    const LOCAL_ASSET_COLS: &'static str =
        "la.id, la.file_path, la.file_name, la.format, la.asset_kind, la.linked_cosmetic_id,
         la.display_name, la.file_size, la.file_hash, la.skeleton_profile, la.textures_json,
         la.resource_source, la.quality_tier, la.provider_name, la.author_name,
         la.license_name, la.license_url, la.source_page_url, la.compatibility_score,
         la.validation_status, la.validation_message,
         la.animation_clips_count, la.mesh_count, la.clip_name, la.added_at, c.name";

    fn map_local_asset_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<LocalAsset3D> {
        let textures_str: String = r.get(10)?;
        Ok(LocalAsset3D {
            id: r.get(0)?,
            file_path: r.get(1)?,
            file_name: r.get(2)?,
            format: r.get(3)?,
            asset_kind: r.get(4)?,
            linked_cosmetic_id: r.get(5)?,
            display_name: r.get(6)?,
            file_size: r.get::<_, i64>(7)? as u64,
            file_hash: r.get(8)?,
            skeleton_profile: r.get(9)?,
            textures: serde_json::from_str(&textures_str).unwrap_or_default(),
            resource_source: r.get(11)?,
            quality_tier: r.get(12)?,
            provider_name: r.get(13)?,
            author_name: r.get(14)?,
            license_name: r.get(15)?,
            license_url: r.get(16)?,
            source_page_url: r.get(17)?,
            compatibility_score: r.get::<_, i64>(18)?.clamp(0, 100) as u8,
            validation_status: r.get(19)?,
            validation_message: r.get(20)?,
            animation_clips_count: r.get::<_, i64>(21)? as usize,
            mesh_count: r.get::<_, i64>(22)? as usize,
            clip_name: r.get(23)?,
            added_at: r.get(24)?,
            linked_cosmetic_name: r.get(25)?,
        })
    }

    pub fn upsert_local_asset(&self, asset: &LocalAsset3D) -> Result<LocalAsset3D, String> {
        let textures_json =
            serde_json::to_string(&asset.textures).unwrap_or_else(|_| "[]".to_string());
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT INTO local_assets (
                    id, file_path, file_name, format, asset_kind, linked_cosmetic_id,
                    display_name, file_size, file_hash, skeleton_profile, textures_json,
                    resource_source, quality_tier, provider_name, author_name,
                    license_name, license_url, source_page_url, compatibility_score,
                    validation_status, validation_message,
                    animation_clips_count, mesh_count, clip_name, added_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)
                 ON CONFLICT(file_path) DO UPDATE SET
                    file_name = excluded.file_name,
                    format = excluded.format,
                    asset_kind = excluded.asset_kind,
                    linked_cosmetic_id = COALESCE(excluded.linked_cosmetic_id, local_assets.linked_cosmetic_id),
                    display_name = excluded.display_name,
                    file_size = excluded.file_size,
                    file_hash = CASE WHEN excluded.file_hash != '' THEN excluded.file_hash ELSE local_assets.file_hash END,
                    resource_source = excluded.resource_source,
                    quality_tier = excluded.quality_tier,
                    provider_name = excluded.provider_name,
                    author_name = excluded.author_name,
                    license_name = excluded.license_name,
                    license_url = COALESCE(excluded.license_url, local_assets.license_url),
                    source_page_url = COALESCE(excluded.source_page_url, local_assets.source_page_url),
                    compatibility_score = CASE WHEN excluded.compatibility_score > 0 THEN excluded.compatibility_score ELSE local_assets.compatibility_score END,
                    clip_name = COALESCE(excluded.clip_name, local_assets.clip_name)",
                params![
                    asset.id,
                    asset.file_path,
                    asset.file_name,
                    asset.format,
                    asset.asset_kind,
                    asset.linked_cosmetic_id,
                    asset.display_name,
                    asset.file_size as i64,
                    asset.file_hash,
                    asset.skeleton_profile,
                    textures_json,
                    asset.resource_source,
                    asset.quality_tier,
                    asset.provider_name,
                    asset.author_name,
                    asset.license_name,
                    asset.license_url,
                    asset.source_page_url,
                    asset.compatibility_score as i64,
                    asset.validation_status,
                    asset.validation_message,
                    asset.animation_clips_count as i64,
                    asset.mesh_count as i64,
                    asset.clip_name,
                    asset.added_at,
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        let _ = self.validate_all_local_assets();
        self.get_local_asset_by_path(&asset.file_path)?
            .ok_or_else(|| "No se pudo recuperar el recurso 3D guardado.".to_string())
    }

    pub fn get_local_asset_by_path(&self, file_path: &str) -> Result<Option<LocalAsset3D>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let sql = format!(
            "SELECT {} FROM local_assets la
             LEFT JOIN cosmetics c ON c.id = la.linked_cosmetic_id
             WHERE la.file_path = ?1
             LIMIT 1",
            Self::LOCAL_ASSET_COLS
        );
        conn.query_row(&sql, params![file_path], Self::map_local_asset_row)
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn get_local_asset_for_cosmetic(
        &self,
        cosmetic_id: &str,
        asset_kind: Option<&str>,
    ) -> Result<Option<LocalAsset3D>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // Hard priority: game_extracted > original_authorized > external tiers > demo
        let priority_order = "ORDER BY CASE la.quality_tier
            WHEN 'game_extracted' THEN 0
            WHEN 'original_authorized' THEN 1
            WHEN 'external_verified_license' THEN 2
            WHEN 'external_recreation_authorized' THEN 3
            WHEN 'alternative_animation' THEN 4
            WHEN 'demo' THEN 5
            ELSE 6 END ASC, la.added_at DESC LIMIT 1";

        if let Some(kind) = asset_kind {
            let sql = format!(
                "SELECT {} FROM local_assets la
                 LEFT JOIN cosmetics c ON c.id = la.linked_cosmetic_id
                 WHERE la.linked_cosmetic_id = ?1 AND la.asset_kind = ?2
                 {}",
                Self::LOCAL_ASSET_COLS,
                priority_order
            );
            conn.query_row(&sql, params![cosmetic_id, kind], Self::map_local_asset_row)
                .optional()
                .map_err(|e| e.to_string())
        } else {
            let sql = format!(
                "SELECT {} FROM local_assets la
                 LEFT JOIN cosmetics c ON c.id = la.linked_cosmetic_id
                 WHERE la.linked_cosmetic_id = ?1
                 {}",
                Self::LOCAL_ASSET_COLS,
                priority_order
            );
            conn.query_row(&sql, params![cosmetic_id], Self::map_local_asset_row)
                .optional()
                .map_err(|e| e.to_string())
        }
    }

    pub fn update_local_asset_inspection(
        &self,
        file_path: &str,
        skeleton_profile: &str,
        textures: &[String],
        animation_clips_count: usize,
        mesh_count: usize,
        clip_name: Option<&str>,
    ) -> Result<Option<LocalAsset3D>, String> {
        let textures_json = serde_json::to_string(textures).unwrap_or_else(|_| "[]".to_string());
        let compat_score: i64 = match skeleton_profile {
            "Mixamo" | "Unreal / UE Mannequin" | "Humanoid Estándar" => 100,
            "Blender Rigify" => 90,
            "No humanoide / Personalizado" => 35,
            "Sin esqueleto (Malla estática)" => 0,
            _ => 0,
        };
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE local_assets
                 SET skeleton_profile = ?1,
                     textures_json = ?2,
                     animation_clips_count = ?3,
                     mesh_count = ?4,
                     clip_name = COALESCE(?5, clip_name),
                     compatibility_score = ?6
                 WHERE file_path = ?7",
                params![
                    skeleton_profile,
                    textures_json,
                    animation_clips_count as i64,
                    mesh_count as i64,
                    clip_name,
                    compat_score,
                    file_path,
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        let _ = self.validate_all_local_assets();
        self.get_local_asset_by_path(file_path)
    }

    pub fn link_local_asset_to_cosmetic(
        &self,
        asset_id: &str,
        cosmetic_id: Option<&str>,
        resource_source: Option<&str>,
    ) -> Result<LocalAsset3D, String> {
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            if let Some(src) = resource_source {
                conn.execute(
                    "UPDATE local_assets SET linked_cosmetic_id = ?1, resource_source = ?2 WHERE id = ?3",
                    params![cosmetic_id, src, asset_id],
                )
                .map_err(|e| e.to_string())?;
            } else {
                conn.execute(
                    "UPDATE local_assets SET linked_cosmetic_id = ?1 WHERE id = ?2",
                    params![cosmetic_id, asset_id],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        let _ = self.validate_all_local_assets();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let sql = format!(
            "SELECT {} FROM local_assets la
             LEFT JOIN cosmetics c ON c.id = la.linked_cosmetic_id
             WHERE la.id = ?1",
            Self::LOCAL_ASSET_COLS
        );
        conn.query_row(&sql, params![asset_id], Self::map_local_asset_row)
            .map_err(|e| format!("Recurso 3D no encontrado: {e}"))
    }

    /// Audita toda la biblioteca de recursos 3D:
    /// - Archivos inexistentes en disco.
    /// - Duplicados exactos por SHA-256 (`file_hash`).
    /// - Animaciones compartidas/duplicadas entre diferentes bailes.
    /// - Asociaciones incorrectas de tipo (ej. skin vinculada a baile o baile sin pistas de animación).
    pub fn validate_all_local_assets(&self) -> Result<ResourceLibraryAudit, String> {
        let assets = self.list_local_assets(None)?;
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;

        // Mapa de tipos de cosmético en catálogo para verificar coherencia
        let mut cosmetic_types: HashMap<String, String> = HashMap::new();
        {
            let mut stmt = conn
                .prepare("SELECT id, type_value FROM cosmetics")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            for (id, tv) in rows.flatten() {
                cosmetic_types.insert(id, tv);
            }
        }

        // Contar ocurrencias de cada hash no vacío
        let mut hash_counts: HashMap<String, usize> = HashMap::new();
        let mut emote_hash_cosmetics: HashMap<String, HashSet<String>> = HashMap::new();
        for a in &assets {
            if !a.file_hash.is_empty() {
                *hash_counts.entry(a.file_hash.clone()).or_insert(0) += 1;
                if a.asset_kind == "emote_animation" {
                    if let Some(ref cid) = a.linked_cosmetic_id {
                        emote_hash_cosmetics
                            .entry(a.file_hash.clone())
                            .or_default()
                            .insert(cid.clone());
                    }
                }
            }
        }

        let mut valid_count = 0usize;
        let mut duplicate_count = 0usize;
        let mut mislinked_count = 0usize;
        let mut missing_file_count = 0usize;
        let mut issues: Vec<ResourceAuditIssue> = Vec::new();

        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut upd = tx
                .prepare(
                    "UPDATE local_assets SET validation_status = ?1, validation_message = ?2 WHERE id = ?3",
                )
                .map_err(|e| e.to_string())?;

            for a in &assets {
                let mut status = "valid".to_string();
                let mut message = "Recurso válido y listo para cargar.".to_string();

                if !Path::new(&a.file_path).is_file() {
                    status = "missing_file".to_string();
                    message = "El archivo 3D no existe o fue movido de su ruta original.".to_string();
                    missing_file_count += 1;
                    issues.push(ResourceAuditIssue {
                        asset_id: a.id.clone(),
                        display_name: a.display_name.clone(),
                        severity: "error".to_string(),
                        issue_kind: "missing_file".to_string(),
                        message: message.clone(),
                    });
                } else if let Some(ref cid) = a.linked_cosmetic_id {
                    if let Some(ctype) = cosmetic_types.get(cid) {
                        let wrong_emote = a.asset_kind == "emote_animation" && ctype != "emote";
                        let wrong_skin = a.asset_kind == "skin_model" && ctype == "emote";
                        if wrong_emote || wrong_skin {
                            status = "mislinked".to_string();
                            message = format!(
                                "Asociación incorrecta: recurso '{}' vinculado a cosmético de tipo '{}'.",
                                a.asset_kind, ctype
                            );
                            mislinked_count += 1;
                            issues.push(ResourceAuditIssue {
                                asset_id: a.id.clone(),
                                display_name: a.display_name.clone(),
                                severity: "error".to_string(),
                                issue_kind: "mislinked_type".to_string(),
                                message: message.clone(),
                            });
                        }
                    }
                }

                if status == "valid"
                    && a.asset_kind == "emote_animation"
                    && a.skeleton_profile != "Pendiente de inspección"
                    && a.animation_clips_count == 0
                {
                    status = "no_animation_tracks".to_string();
                    message = "El archivo vinculado a un baile no contiene pistas de animación."
                        .to_string();
                    mislinked_count += 1;
                    issues.push(ResourceAuditIssue {
                        asset_id: a.id.clone(),
                        display_name: a.display_name.clone(),
                        severity: "error".to_string(),
                        issue_kind: "no_animation_tracks".to_string(),
                        message: message.clone(),
                    });
                }

                if status == "valid"
                    && a.asset_kind == "skin_model"
                    && a.skeleton_profile == "Sin esqueleto (Malla estática)"
                {
                    status = "no_skeleton".to_string();
                    message = "Modelo estático sin esqueleto: no podrá reproducir bailes en el Estudio."
                        .to_string();
                    issues.push(ResourceAuditIssue {
                        asset_id: a.id.clone(),
                        display_name: a.display_name.clone(),
                        severity: "warning".to_string(),
                        issue_kind: "no_skeleton".to_string(),
                        message: message.clone(),
                    });
                }

                if status == "valid" && !a.file_hash.is_empty() {
                    let shared_emotes = emote_hash_cosmetics
                        .get(&a.file_hash)
                        .map(|s| s.len())
                        .unwrap_or(0);
                    let total_dups = *hash_counts.get(&a.file_hash).unwrap_or(&0);
                    if shared_emotes > 1 {
                        status = "duplicate".to_string();
                        message = format!(
                            "Animación duplicada: el mismo archivo está asignado a {} bailes distintos.",
                            shared_emotes
                        );
                        duplicate_count += 1;
                        issues.push(ResourceAuditIssue {
                            asset_id: a.id.clone(),
                            display_name: a.display_name.clone(),
                            severity: "warning".to_string(),
                            issue_kind: "shared_emote_animation".to_string(),
                            message: message.clone(),
                        });
                    } else if total_dups > 1 {
                        status = "duplicate".to_string();
                        message = format!(
                            "Archivo duplicado detectado ({} copias con idéntico SHA-256).",
                            total_dups
                        );
                        duplicate_count += 1;
                        issues.push(ResourceAuditIssue {
                            asset_id: a.id.clone(),
                            display_name: a.display_name.clone(),
                            severity: "warning".to_string(),
                            issue_kind: "duplicate_file".to_string(),
                            message: message.clone(),
                        });
                    }
                }

                if status == "valid" {
                    if a.skeleton_profile == "Pendiente de inspección" {
                        status = "pending".to_string();
                        message = "Registrado; se inspeccionará esqueleto y texturas al cargarlo."
                            .to_string();
                    }
                    valid_count += 1;
                }

                upd.execute(params![status, message, a.id])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;

        Ok(ResourceLibraryAudit {
            total_assets: assets.len(),
            valid_count,
            duplicate_count,
            mislinked_count,
            missing_file_count,
            issues,
        })
    }

    pub fn list_local_assets(&self, asset_kind: Option<&str>) -> Result<Vec<LocalAsset3D>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut results = Vec::new();
        if let Some(kind) = asset_kind {
            let sql = format!(
                "SELECT {} FROM local_assets la
                 LEFT JOIN cosmetics c ON c.id = la.linked_cosmetic_id
                 WHERE la.asset_kind = ?1
                 ORDER BY la.added_at DESC",
                Self::LOCAL_ASSET_COLS
            );
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![kind], Self::map_local_asset_row)
                .map_err(|e| e.to_string())?;
            for item in rows.flatten() {
                results.push(item);
            }
        } else {
            let sql = format!(
                "SELECT {} FROM local_assets la
                 LEFT JOIN cosmetics c ON c.id = la.linked_cosmetic_id
                 ORDER BY la.added_at DESC",
                Self::LOCAL_ASSET_COLS
            );
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], Self::map_local_asset_row)
                .map_err(|e| e.to_string())?;
            for item in rows.flatten() {
                results.push(item);
            }
        }
        Ok(results)
    }

    // --- External Candidates & Approval Queue (Opción A) ---

    fn map_external_candidate_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ExternalCandidate> {
        let reasons_str: String = r.get(19)?;
        Ok(ExternalCandidate {
            id: r.get(0)?,
            cosmetic_id: r.get(1)?,
            cosmetic_name: r.get(2)?,
            cosmetic_type: r.get(3)?,
            asset_kind: r.get(4)?,
            title: r.get(5)?,
            provider: r.get(6)?,
            author: r.get(7)?,
            license_name: r.get(8)?,
            license_verified: r.get::<_, i32>(9)? != 0,
            license_url: r.get(10)?,
            source_url: r.get(11)?,
            download_url: r.get(12)?,
            thumbnail_url: r.get(13)?,
            format: r.get(14)?,
            quality_tier: r.get(15)?,
            visual_match_score: r.get::<_, i64>(16)?.clamp(0, 100) as u8,
            skeleton_compatibility: r.get(17)?,
            compatibility_score: r.get::<_, i64>(18)?.clamp(0, 100) as u8,
            match_reasons: serde_json::from_str(&reasons_str).unwrap_or_default(),
            approval_status: r.get(20)?,
            auto_link_eligible: r.get::<_, i32>(21)? != 0,
            created_at: r.get(22)?,
        })
    }

    pub fn upsert_external_candidates(&self, candidates: &[ExternalCandidate]) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO external_candidates (
                        id, cosmetic_id, cosmetic_name, cosmetic_type, asset_kind,
                        title, provider, author, license_name, license_verified,
                        license_url, source_url, download_url, thumbnail_url, format,
                        quality_tier, visual_match_score, skeleton_compatibility,
                        compatibility_score, match_reasons_json, approval_status,
                        auto_link_eligible, created_at
                     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23)
                     ON CONFLICT(cosmetic_id, source_url, asset_kind) DO UPDATE SET
                        title = excluded.title,
                        license_name = excluded.license_name,
                        license_verified = excluded.license_verified,
                        download_url = excluded.download_url,
                        thumbnail_url = excluded.thumbnail_url,
                        quality_tier = excluded.quality_tier,
                        visual_match_score = excluded.visual_match_score,
                        skeleton_compatibility = excluded.skeleton_compatibility,
                        compatibility_score = excluded.compatibility_score,
                        match_reasons_json = excluded.match_reasons_json",
                )
                .map_err(|e| e.to_string())?;

            for c in candidates {
                let reasons_json =
                    serde_json::to_string(&c.match_reasons).unwrap_or_else(|_| "[]".to_string());
                stmt.execute(params![
                    c.id,
                    c.cosmetic_id,
                    c.cosmetic_name,
                    c.cosmetic_type,
                    c.asset_kind,
                    c.title,
                    c.provider,
                    c.author,
                    c.license_name,
                    if c.license_verified { 1 } else { 0 },
                    c.license_url,
                    c.source_url,
                    c.download_url,
                    c.thumbnail_url,
                    c.format,
                    c.quality_tier,
                    c.visual_match_score as i64,
                    c.skeleton_compatibility,
                    c.compatibility_score as i64,
                    reasons_json,
                    c.approval_status,
                    if c.auto_link_eligible { 1 } else { 0 },
                    c.created_at,
                ])
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(candidates.len())
    }

    pub fn list_external_candidates(
        &self,
        cosmetic_id: Option<&str>,
        status_filter: Option<&str>,
        limit: usize,
    ) -> Result<Vec<ExternalCandidate>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut clauses: Vec<String> = Vec::new();
        let mut vals: Vec<Value> = Vec::new();

        if let Some(cid) = cosmetic_id {
            if !cid.trim().is_empty() {
                clauses.push("cosmetic_id = ?".to_string());
                vals.push(Value::Text(cid.to_string()));
            }
        }
        if let Some(st) = status_filter {
            if !st.trim().is_empty() && st != "all" {
                clauses.push("approval_status = ?".to_string());
                vals.push(Value::Text(st.to_string()));
            }
        }

        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        vals.push(Value::Integer(limit.clamp(1, 200) as i64));

        let sql = format!(
            "SELECT id, cosmetic_id, cosmetic_name, cosmetic_type, asset_kind,
                    title, provider, author, license_name, license_verified,
                    license_url, source_url, download_url, thumbnail_url, format,
                    quality_tier, visual_match_score, skeleton_compatibility,
                    compatibility_score, match_reasons_json, approval_status,
                    auto_link_eligible, created_at
             FROM external_candidates
             {}
             ORDER BY license_verified DESC, visual_match_score DESC, compatibility_score DESC, created_at DESC
             LIMIT ?",
            where_sql
        );

        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params_from_iter(vals.iter()), Self::map_external_candidate_row)
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for item in rows.flatten() {
            list.push(item);
        }
        Ok(list)
    }

    pub fn get_external_candidate_by_id(&self, id: &str) -> Result<Option<ExternalCandidate>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, cosmetic_id, cosmetic_name, cosmetic_type, asset_kind,
                    title, provider, author, license_name, license_verified,
                    license_url, source_url, download_url, thumbnail_url, format,
                    quality_tier, visual_match_score, skeleton_compatibility,
                    compatibility_score, match_reasons_json, approval_status,
                    auto_link_eligible, created_at
             FROM external_candidates WHERE id = ?1 LIMIT 1",
            params![id],
            Self::map_external_candidate_row,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_external_candidate_status(&self, id: &str, status: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE external_candidates SET approval_status = ?1 WHERE id = ?2",
            params![status, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn has_other_emote_with_hash(
        &self,
        file_hash: &str,
        exclude_cosmetic_id: Option<&str>,
    ) -> Result<bool, String> {
        if file_hash.is_empty() {
            return Ok(false);
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_assets
                 WHERE asset_kind = 'emote_animation'
                   AND file_hash = ?1
                   AND linked_cosmetic_id IS NOT NULL
                   AND linked_cosmetic_id != COALESCE(?2, '')",
                params![file_hash, exclude_cosmetic_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        Ok(count > 0)
    }

    pub fn find_starter_cosmetics(&self) -> Result<(Option<(String, String)>, Option<(String, String)>), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // Buscar una skin táctica/soldado para Soldier.glb (MIT)
        let skin = conn
            .query_row(
                "SELECT id, name FROM cosmetics
                 WHERE type_value = 'outfit'
                   AND (LOWER(name_en) LIKE '%soldier%' OR LOWER(name_en) LIKE '%trooper%' OR LOWER(name_en) LIKE '%commando%' OR LOWER(name) LIKE '%soldado%')
                 ORDER BY added_at DESC LIMIT 1",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .or_else(|| {
                conn.query_row(
                    "SELECT id, name FROM cosmetics WHERE type_value = 'outfit' ORDER BY added_at DESC LIMIT 1",
                    [],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .ok()
            });

        // Buscar un baile rítmico/samba/danza para la animación Samba de Michelle.glb (MIT)
        let emote = conn
            .query_row(
                "SELECT id, name FROM cosmetics
                 WHERE type_value = 'emote'
                   AND (LOWER(name_en) LIKE '%samba%' OR LOWER(name_en) LIKE '%dance%' OR LOWER(name_en) LIKE '%groove%' OR LOWER(name) LIKE '%baile%')
                 ORDER BY added_at DESC LIMIT 1",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .or_else(|| {
                conn.query_row(
                    "SELECT id, name FROM cosmetics WHERE type_value = 'emote' ORDER BY added_at DESC LIMIT 1",
                    [],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .ok()
            });

        Ok((skin, emote))
    }

    pub fn remove_local_asset(&self, id: &str) -> Result<(), String> {
        {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            conn.execute("DELETE FROM local_assets WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        let _ = self.validate_all_local_assets();
        Ok(())
    }

    pub fn try_match_cosmetic_id_by_filename(&self, stem: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let clean = normalize_search_text(stem);
        // 1. Exact ID match
        if let Some(id) = conn
            .query_row(
                "SELECT id FROM cosmetics WHERE LOWER(id) = LOWER(?1) LIMIT 1",
                params![stem],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        {
            return Ok(Some(id));
        }
        // 2. Exact normalized name match
        if !clean.is_empty() {
            if let Some(id) = conn
                .query_row(
                    "SELECT id FROM cosmetics WHERE LOWER(name) = LOWER(?1) OR LOWER(name_en) = LOWER(?1) LIMIT 1",
                    params![clean],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
            {
                return Ok(Some(id));
            }
        }
        Ok(None)
    }

    // --- Scan History ---

    pub fn insert_scan_history(&self, res: &ScanResult) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO scan_history (
                scan_id, status, trigger_type, started_at, finished_at, duration_ms,
                fortnite_version_before, fortnite_version_after, api_build_before, api_build_after,
                version_changed, files_total, files_added, files_modified, files_removed,
                files_unchanged, protected_archives_count, local_3d_discovered,
                cosmetics_synced, new_cosmetics_detected, api_synced, summary, error_message
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)",
            params![
                res.scan_id,
                res.status,
                res.trigger_type,
                res.started_at,
                res.finished_at,
                res.duration_ms as i64,
                res.fortnite_version_before,
                res.fortnite_version_after,
                res.api_build_before,
                res.api_build_after,
                if res.version_changed { 1 } else { 0 },
                res.files_total as i64,
                res.files_added as i64,
                res.files_modified as i64,
                res.files_removed as i64,
                res.files_unchanged as i64,
                res.protected_archives_count as i64,
                res.local_3d_discovered as i64,
                res.cosmetics_synced as i64,
                res.new_cosmetics_detected as i64,
                if res.api_synced { 1 } else { 0 },
                res.summary,
                res.error_message,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_scan_history(&self, limit: usize) -> Result<Vec<ScanResult>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT scan_id, status, trigger_type, started_at, finished_at, duration_ms,
                        fortnite_version_before, fortnite_version_after, api_build_before, api_build_after,
                        version_changed, files_total, files_added, files_modified, files_removed,
                        files_unchanged, protected_archives_count, local_3d_discovered,
                        cosmetics_synced, new_cosmetics_detected, api_synced, summary, error_message
                 FROM scan_history ORDER BY started_at DESC LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![limit as i64], |r| {
                Ok(ScanResult {
                    scan_id: r.get(0)?,
                    status: r.get(1)?,
                    trigger_type: r.get(2)?,
                    started_at: r.get(3)?,
                    finished_at: r.get(4)?,
                    duration_ms: r.get::<_, i64>(5)? as u64,
                    fortnite_version_before: r.get(6)?,
                    fortnite_version_after: r.get(7)?,
                    api_build_before: r.get(8)?,
                    api_build_after: r.get(9)?,
                    version_changed: r.get::<_, i32>(10)? != 0,
                    files_total: r.get::<_, i64>(11)? as usize,
                    files_added: r.get::<_, i64>(12)? as usize,
                    files_modified: r.get::<_, i64>(13)? as usize,
                    files_removed: r.get::<_, i64>(14)? as usize,
                    files_unchanged: r.get::<_, i64>(15)? as usize,
                    protected_archives_count: r.get::<_, i64>(16)? as usize,
                    local_3d_discovered: r.get::<_, i64>(17)? as usize,
                    cosmetics_synced: r.get::<_, i64>(18)? as usize,
                    new_cosmetics_detected: r.get::<_, i64>(19)? as usize,
                    api_synced: r.get::<_, i32>(20)? != 0,
                    summary: r.get(21)?,
                    error_message: r.get(22)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for item in rows.flatten() {
            list.push(item);
        }
        Ok(list)
    }

    // --- Studio Presets ---

    pub fn save_studio_preset(&self, preset: &StudioPreset) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO studio_presets
             (id, name, skin_id, skin_name, emote_id, emote_name, skin_asset_path, emote_asset_path, variant_tag, speed, created_at,
              backpack_id, backpack_name, pickaxe_id, pickaxe_name, glider_id, glider_name, shoe_id, shoe_name)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
            params![
                preset.id,
                preset.name,
                preset.skin_id,
                preset.skin_name,
                preset.emote_id,
                preset.emote_name,
                preset.skin_asset_path,
                preset.emote_asset_path,
                preset.variant_tag,
                preset.speed,
                preset.created_at,
                preset.backpack_id,
                preset.backpack_name,
                preset.pickaxe_id,
                preset.pickaxe_name,
                preset.glider_id,
                preset.glider_name,
                preset.shoe_id,
                preset.shoe_name,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_studio_presets(&self) -> Result<Vec<StudioPreset>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, skin_id, skin_name, emote_id, emote_name, skin_asset_path, emote_asset_path, variant_tag, speed, created_at,
                        backpack_id, backpack_name, pickaxe_id, pickaxe_name, glider_id, glider_name, shoe_id, shoe_name
                 FROM studio_presets ORDER BY created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(StudioPreset {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    skin_id: r.get(2)?,
                    skin_name: r.get(3)?,
                    emote_id: r.get(4)?,
                    emote_name: r.get(5)?,
                    skin_asset_path: r.get(6)?,
                    emote_asset_path: r.get(7)?,
                    variant_tag: r.get(8)?,
                    speed: r.get(9)?,
                    created_at: r.get(10)?,
                    backpack_id: r.get(11)?,
                    backpack_name: r.get(12)?,
                    pickaxe_id: r.get(13)?,
                    pickaxe_name: r.get(14)?,
                    glider_id: r.get(15)?,
                    glider_name: r.get(16)?,
                    shoe_id: r.get(17)?,
                    shoe_name: r.get(18)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for p in rows.flatten() {
            list.push(p);
        }
        Ok(list)
    }

    pub fn delete_studio_preset(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM studio_presets WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_indexed_files(&self, limit: usize) -> Result<Vec<IndexedFileInfo>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT relative_path, source, size_bytes, mtime_secs, file_kind
                 FROM indexed_files ORDER BY mtime_secs DESC LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit as i64], |r| {
                Ok(IndexedFileInfo {
                    relative_path: r.get(0)?,
                    source: r.get(1)?,
                    size_bytes: r.get::<_, i64>(2)? as u64,
                    mtime_secs: r.get(3)?,
                    file_kind: r.get(4)?,
                    status: "indexed".to_string(),
                })
            })
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for item in rows.flatten() {
            list.push(item);
        }
        Ok(list)
    }

    /// Lists up to `limit` newest cosmetics that currently have no `icon_url` yet have a local `game_asset_path`.
    pub fn list_cosmetics_missing_icons(&self, limit: usize) -> Result<Vec<(String, String)>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, game_asset_path
                 FROM cosmetics
                 WHERE (icon_url IS NULL OR trim(icon_url) = '')
                   AND game_asset_path IS NOT NULL
                   AND trim(game_asset_path) != ''
                 ORDER BY is_new DESC,
                          CASE WHEN lower(COALESCE(type_value, '')) = 'emoji' THEN 1 ELSE 0 END ASC,
                          rowid DESC
                 LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit as i64], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows.flatten() {
            out.push(r);
        }
        Ok(out)
    }

    /// Persists locally extracted 2D PNG icon data URLs onto cosmetics missing `icon_url`.
    pub fn update_cosmetic_local_icons(
        &self,
        icons: &std::collections::HashMap<String, String>,
    ) -> Result<usize, String> {
        if icons.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        {
            let mut stmt = tx
                .prepare(
                    "UPDATE cosmetics
                     SET icon_url = COALESCE(NULLIF(icon_url, ''), ?2),
                         small_icon_url = COALESCE(NULLIF(small_icon_url, ''), ?2)
                     WHERE id = ?1",
                )
                .map_err(|e| e.to_string())?;
            for (id, data_url) in icons {
                if let Ok(n) = stmt.execute(params![id, data_url]) {
                    updated += n;
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    // --- Unattended Game-First Pipeline Storage (Game Inventory, Enrichment, Keys, Quarantine, Model Cache) ---

    /// Upserts ALL cosmetics enumerated strictly from game data tables (`items/Athena`).
    /// Preserves user favorites and already-enriched metadata while making game paks the sole inventory source.
    pub fn upsert_game_inventory_batch(
        &self,
        items: &[CosmeticItem],
        build: &str,
    ) -> Result<(usize, usize), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let mut existing_ids: HashSet<String> = HashSet::new();
        {
            let mut stmt = tx
                .prepare("SELECT id FROM cosmetics")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for r in rows.flatten() {
                existing_ids.insert(r);
            }
        }

        let now = Utc::now().to_rfc3339();
        let mut newly_added = 0usize;

        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO cosmetics (
                        id, name, name_en, description, type_value, type_display, type_backend,
                        rarity_value, rarity_display, series_backend, series_display,
                        series_category, series_source, series_colors_json,
                        set_value, set_backend, set_text, intro_chapter, intro_season, intro_text,
                        icon_url, small_icon_url, featured_url, lego_url, variants_json,
                        showcase_video, meta_tags_json, added_at, is_new, is_favorite, aliases_text, updated_at,
                        inventory_source, metadata_source, game_asset_path, mesh_asset_path,
                        modelability, external_price_vbucks, model_origin, model_stale, fallback_reason
                    ) VALUES (
                        ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                        ?8, ?9, ?10, ?11,
                        ?12, ?13, ?14,
                        ?15, ?16, ?17, ?18, ?19, ?20,
                        ?21, ?22, ?23, ?24, ?25,
                        ?26, ?27, ?28, ?29, ?30, ?31, ?32,
                        ?33, ?34, ?35, ?36,
                        ?37, ?38, ?39, ?40, ?41
                    )
                    ON CONFLICT(id) DO UPDATE SET
                        type_value = excluded.type_value,
                        type_backend = excluded.type_backend,
                        rarity_value = CASE WHEN excluded.rarity_value != 'common' OR cosmetics.rarity_value IS NULL OR cosmetics.rarity_value = '' THEN excluded.rarity_value ELSE cosmetics.rarity_value END,
                        inventory_source = 'game_paks',
                        game_asset_path = excluded.game_asset_path,
                        mesh_asset_path = excluded.mesh_asset_path,
                        modelability = excluded.modelability,
                        name = CASE WHEN (cosmetics.metadata_source = 'external_enriched' OR cosmetics.icon_url IS NOT NULL) AND LOWER(TRIM(COALESCE(cosmetics.name, ''))) NOT IN ('', 'null', 'tbd', 'none') THEN cosmetics.name ELSE excluded.name END,
                        name_en = CASE WHEN (cosmetics.metadata_source = 'external_enriched' OR cosmetics.icon_url IS NOT NULL) AND LOWER(TRIM(COALESCE(cosmetics.name_en, ''))) NOT IN ('', 'null', 'tbd', 'none') THEN cosmetics.name_en ELSE excluded.name_en END,
                        description = CASE WHEN (cosmetics.metadata_source = 'external_enriched' OR cosmetics.icon_url IS NOT NULL) AND cosmetics.description != '' THEN cosmetics.description ELSE excluded.description END,
                        series_backend = COALESCE(excluded.series_backend, cosmetics.series_backend),
                        set_backend = COALESCE(excluded.set_backend, cosmetics.set_backend),
                        aliases_text = CASE WHEN cosmetics.metadata_source = 'external_enriched' OR cosmetics.icon_url IS NOT NULL THEN cosmetics.aliases_text ELSE excluded.aliases_text END,
                        model_origin = CASE
                            WHEN excluded.modelability = 'non_modelable' THEN 'non_modelable'
                            WHEN cosmetics.model_origin IN ('unavailable', 'external_fallback') AND excluded.mesh_asset_path IS NOT NULL THEN NULL
                            ELSE cosmetics.model_origin
                        END,
                        fallback_reason = CASE
                            WHEN cosmetics.model_origin IN ('unavailable', 'external_fallback') AND excluded.mesh_asset_path IS NOT NULL THEN NULL
                            ELSE cosmetics.fallback_reason
                        END,
                        updated_at = excluded.updated_at",
                )
                .map_err(|e| e.to_string())?;

            for item in items {
                let is_brand_new = !existing_ids.contains(&item.id);
                if is_brand_new {
                    newly_added += 1;
                }
                let colors_json =
                    serde_json::to_string(&item.series_colors).unwrap_or_else(|_| "[]".into());
                let variants_json =
                    serde_json::to_string(&item.variants).unwrap_or_else(|_| "[]".into());
                let meta_json =
                    serde_json::to_string(&item.meta_tags).unwrap_or_else(|_| "[]".into());

                stmt.execute(params![
                    item.id,
                    item.name,
                    item.name_en,
                    item.description,
                    item.type_value,
                    item.type_display,
                    item.type_backend,
                    item.rarity_value,
                    item.rarity_display,
                    item.series_backend,
                    item.series_display,
                    item.series_category,
                    item.series_source,
                    colors_json,
                    item.set_value,
                    item.set_backend,
                    item.set_text,
                    item.intro_chapter,
                    item.intro_season,
                    item.intro_text,
                    item.icon_url,
                    item.small_icon_url,
                    item.featured_url,
                    item.lego_url,
                    variants_json,
                    item.showcase_video,
                    meta_json,
                    item.added_at,
                    if is_brand_new || item.is_new { 1 } else { 0 },
                    if item.is_favorite { 1 } else { 0 },
                    item.aliases_text,
                    now,
                    "game_paks",
                    if item.metadata_source.is_empty() {
                        "game_native"
                    } else {
                        item.metadata_source.as_str()
                    },
                    item.game_asset_path,
                    item.mesh_asset_path,
                    if item.modelability.is_empty() {
                        "modelable"
                    } else {
                        item.modelability.as_str()
                    },
                    item.external_price_vbucks.map(|v| v as i64),
                    item.model_origin,
                    if item.model_stale { 1 } else { 0 },
                    item.fallback_reason,
                ])
                .map_err(|e| format!("failed upserting game cosmetic {}: {}", item.id, e))?;
            }
        }

        // Remove stale non-game rows when enumerating a non-empty game build inventory
        if !items.is_empty() {
            let mut active_ids: HashSet<&str> = HashSet::with_capacity(items.len());
            for item in items {
                active_ids.insert(item.id.as_str());
            }
            let mut stale_ids: Vec<String> = Vec::new();
            {
                let mut stmt = tx
                    .prepare("SELECT id FROM cosmetics")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                for id in rows.flatten() {
                    if !active_ids.contains(id.as_str()) {
                        stale_ids.push(id);
                    }
                }
            }
            if !stale_ids.is_empty() {
                let mut del = tx
                    .prepare("DELETE FROM cosmetics WHERE id = ?1")
                    .map_err(|e| e.to_string())?;
                for id in stale_ids {
                    let _ = del.execute(params![id]);
                }
            }
        }

        tx.execute("DELETE FROM cosmetics_fts", [])
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO cosmetics_fts (cosmetic_id, name, name_en, aliases_text, set_value, series_category, type_value)
             SELECT id, name, name_en, aliases_text, COALESCE(set_value, ''), series_category, type_value
             FROM cosmetics",
            [],
        )
        .map_err(|e| format!("failed rebuilding FTS5 index: {}", e))?;

        tx.execute(
            "INSERT INTO pipeline_state (key, value, updated_at) VALUES ('last_enumerated_build', ?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![build, now],
        )
        .map_err(|e| e.to_string())?;

        tx.commit().map_err(|e| e.to_string())?;
        drop(conn);
        if !build.trim().is_empty() && !items.is_empty() {
            let _ = self.capture_build_snapshot(build);
        }
        Ok((items.len(), newly_added))
    }

    /// Merges optional external metadata (display names, season, price, icons, series)
    /// STRICTLY via `UPDATE` onto already-enumerated game cosmetics.
    /// NEVER inserts new inventory items; marks enriched rows with `metadata_source = 'external_enriched'`.
    pub fn apply_external_metadata_enrichment(
        &self,
        enrichments: &[ExternalCosmeticEnrichment],
    ) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let mut updated_count = 0usize;

        {
            let mut stmt = tx
                .prepare(
                    "UPDATE cosmetics SET
                        name = COALESCE(?2, name),
                        name_en = COALESCE(?3, name_en),
                        description = COALESCE(?4, description),
                        type_display = COALESCE(?5, type_display),
                        rarity_display = COALESCE(?6, rarity_display),
                        series_backend = COALESCE(?7, series_backend),
                        series_display = COALESCE(?8, series_display),
                        series_category = ?9,
                        series_source = ?10,
                        series_colors_json = CASE WHEN ?11 != '[]' THEN ?11 ELSE series_colors_json END,
                        set_value = COALESCE(?12, set_value),
                        set_backend = COALESCE(?13, set_backend),
                        set_text = COALESCE(?14, set_text),
                        intro_chapter = COALESCE(?15, intro_chapter),
                        intro_season = COALESCE(?16, intro_season),
                        intro_text = COALESCE(?17, intro_text),
                        icon_url = COALESCE(?18, icon_url),
                        small_icon_url = COALESCE(?19, small_icon_url),
                        featured_url = COALESCE(?20, featured_url),
                        lego_url = COALESCE(?21, lego_url),
                        variants_json = CASE WHEN ?22 != '[]' THEN ?22 ELSE variants_json END,
                        showcase_video = COALESCE(?23, showcase_video),
                        meta_tags_json = CASE WHEN ?24 != '[]' THEN ?24 ELSE meta_tags_json END,
                        added_at = COALESCE(?25, added_at),
                        external_price_vbucks = COALESCE(?26, external_price_vbucks),
                        aliases_text = ?27,
                        metadata_source = 'external_enriched',
                        updated_at = ?28
                     WHERE id = ?1",
                )
                .map_err(|e| e.to_string())?;

            for e in enrichments {
                let cls = crate::series_classifier::classify_series(
                    e.series_backend.as_deref(),
                    e.set_value.as_deref(),
                    e.set_value.as_deref(),
                );
                let name_es = e.name.as_deref().unwrap_or(&e.id);
                let name_en = e.name_en.as_deref().unwrap_or(name_es);
                let aliases = crate::series_classifier::build_aliases(
                    &e.id,
                    name_es,
                    name_en,
                    e.set_value.as_deref(),
                    e.set_value.as_deref(),
                    cls.category,
                );
                let colors_json =
                    serde_json::to_string(&e.series_colors).unwrap_or_else(|_| "[]".into());
                let variants_json =
                    serde_json::to_string(&e.variants).unwrap_or_else(|_| "[]".into());
                let meta_json =
                    serde_json::to_string(&e.meta_tags).unwrap_or_else(|_| "[]".into());

                let changed = stmt
                    .execute(params![
                        e.id,
                        e.name,
                        e.name_en,
                        e.description,
                        e.type_display,
                        e.rarity_display,
                        e.series_backend,
                        e.series_display,
                        cls.category,
                        cls.source,
                        colors_json,
                        e.set_value,
                        e.set_backend,
                        e.set_text,
                        e.intro_chapter,
                        e.intro_season,
                        e.intro_text,
                        e.icon_url,
                        e.small_icon_url,
                        e.featured_url,
                        e.lego_url,
                        variants_json,
                        e.showcase_video,
                        meta_json,
                        e.added_at,
                        e.price_vbucks.map(|p| p as i64),
                        aliases,
                        now,
                    ])
                    .map_err(|err| format!("failed enriching cosmetic {}: {}", e.id, err))?;

                if changed > 0 {
                    updated_count += 1;
                }
            }
        }

        if updated_count > 0 {
            tx.execute("DELETE FROM cosmetics_fts", [])
                .map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT INTO cosmetics_fts (cosmetic_id, name, name_en, aliases_text, set_value, series_category, type_value)
                 SELECT id, name, name_en, aliases_text, COALESCE(set_value, ''), series_category, type_value
                 FROM cosmetics",
                [],
            )
            .map_err(|e| e.to_string())?;
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated_count)
    }

    pub fn update_cosmetic_model_resolution(
        &self,
        cosmetic_id: &str,
        model_origin: &str,
        model_stale: bool,
        fallback_reason: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE cosmetics SET model_origin = ?2, model_stale = ?3, fallback_reason = ?4 WHERE id = ?1",
            params![cosmetic_id, model_origin, if model_stale { 1 } else { 0 }, fallback_reason],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn has_game_asset_path_in_inventory(&self, asset_path: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM cosmetics WHERE LOWER(mesh_asset_path) = LOWER(?1) OR LOWER(game_asset_path) = LOWER(?1)",
                params![asset_path],
                |r| r.get(0),
            )
            .unwrap_or(0);
        Ok(count > 0)
    }

    pub fn count_game_inventory_cosmetics(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM cosmetics WHERE inventory_source = 'game_paks'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        Ok(count as usize)
    }

    // --- Keys Cache ---

    pub fn get_keys_cache(
        &self,
        build: &str,
    ) -> Result<Option<crate::pipeline::key_resolver::AesKeyBundle>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT build, main_key, dynamic_keys_json, provider, fetched_at FROM keys_cache WHERE build = ?1",
            params![build],
            |r| {
                let dyn_json: String = r.get(2)?;
                Ok(crate::pipeline::key_resolver::AesKeyBundle {
                    build: r.get(0)?,
                    main_key: r.get(1)?,
                    dynamic_keys: serde_json::from_str(&dyn_json).unwrap_or_default(),
                    provider: r.get(3)?,
                    fetched_at: r.get(4)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn put_keys_cache(
        &self,
        bundle: &crate::pipeline::key_resolver::AesKeyBundle,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let dyn_json = serde_json::to_string(&bundle.dynamic_keys).unwrap_or_else(|_| "[]".into());
        conn.execute(
            "INSERT INTO keys_cache (build, main_key, dynamic_keys_json, provider, fetched_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(build) DO UPDATE SET
                main_key = excluded.main_key,
                dynamic_keys_json = excluded.dynamic_keys_json,
                provider = excluded.provider,
                fetched_at = excluded.fetched_at",
            params![
                bundle.build,
                bundle.main_key,
                dyn_json,
                bundle.provider,
                bundle.fetched_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // --- Provider Quarantine Persistence ---

    pub fn load_quarantine_entries(
        &self,
    ) -> Result<Vec<crate::pipeline::quarantine::QuarantineEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT provider, status_code, reason, quarantined_until FROM provider_quarantine")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let ts: String = r.get(3)?;
                let parsed_ts = chrono::DateTime::parse_from_rfc3339(&ts)
                    .map(|dt| dt.with_timezone(&Utc))
                    .unwrap_or_else(|_| Utc::now());
                Ok(crate::pipeline::quarantine::QuarantineEntry {
                    provider: r.get(0)?,
                    status_code: r.get::<_, i64>(1)? as u16,
                    reason: r.get(2)?,
                    quarantined_until: parsed_ts,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn save_quarantine_entry(
        &self,
        entry: &crate::pipeline::quarantine::QuarantineEntry,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO provider_quarantine (provider, status_code, reason, quarantined_until)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(provider) DO UPDATE SET
                status_code = excluded.status_code,
                reason = excluded.reason,
                quarantined_until = excluded.quarantined_until",
            params![
                entry.provider,
                entry.status_code as i64,
                entry.reason,
                entry.quarantined_until.to_rfc3339()
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_quarantine_entry(&self, provider: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM provider_quarantine WHERE provider = ?1",
            params![provider],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // --- Pipeline State Persistence (prevents repeated cycles across restarts) ---

    pub fn get_pipeline_state(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT value FROM pipeline_state WHERE key = ?1",
            params![key],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_pipeline_state(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO pipeline_state (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // --- Disk Model Cache Index keyed by {build, asset_path} ---

    pub fn upsert_model_cache_entry(
        &self,
        build: &str,
        asset_path: &str,
        cosmetic_id: Option<&str>,
        gltf_path: &str,
        tier: u8,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO model_cache (build, asset_path, cosmetic_id, gltf_path, tier, tier2_valid, exported_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6)
             ON CONFLICT(build, asset_path) DO UPDATE SET
                cosmetic_id = COALESCE(excluded.cosmetic_id, model_cache.cosmetic_id),
                gltf_path = excluded.gltf_path,
                tier = excluded.tier,
                tier2_valid = 1,
                exported_at = excluded.exported_at",
            params![build, asset_path, cosmetic_id, gltf_path, tier as i64, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_model_cache_entry(
        &self,
        build: &str,
        asset_path: &str,
    ) -> Result<Option<(String, u8, bool)>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT gltf_path, tier, tier2_valid FROM model_cache WHERE build = ?1 AND asset_path = ?2",
            params![build, asset_path],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u8, r.get::<_, i32>(2)? != 0)),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// Finds the newest exported game model for `asset_path` from any PREVIOUS build
    /// (for Tier 3 outdated fallback when the assetPath still exists in current build).
    pub fn find_previous_build_model_cache(
        &self,
        current_build: &str,
        asset_path: &str,
    ) -> Result<Option<(String, String)>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT build, gltf_path FROM model_cache
             WHERE build != ?1 AND asset_path = ?2
             ORDER BY exported_at DESC
             LIMIT 1",
            params![current_build, asset_path],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// On detecting a new build: invalidates Tier 2 cache state for older builds
    /// WITHOUT deleting Tier 1 entries already exported for `new_build` (and keeping
    /// previous build files on disk for Tier 3 outdated fallback).
    pub fn invalidate_tier2_cache_for_new_build(&self, new_build: &str) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let invalidated = conn
            .execute(
                "UPDATE model_cache SET tier2_valid = 0 WHERE build != ?1",
                params![new_build],
            )
            .map_err(|e| e.to_string())?;
        Ok(invalidated)
    }

    pub fn count_valid_model_cache_entries(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM model_cache WHERE tier2_valid = 1",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        Ok(count as usize)
    }

    /// Removes legacy pre-pipeline mismatched generic stock 3D demo models (Three.js Soldier,
    /// Michelle, RobotExpressive, Samba Dancing, Xbot, Khronos samples), orphaned "null" asset
    /// rows, and stale pre-fxv2 prop-less emote cache bindings so real Fortnite cosmetics never
    /// render an unrelated placeholder character or outdated prop-less dance.
    pub fn purge_legacy_stock_demo_assets(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;

        // Clean any non-cosmetic UE helper FilterSet entries (e.g. PixieParts_FilterSet, BlockStack_FilterSet)
        let _ = conn.execute(
            "DELETE FROM cosmetics
             WHERE LOWER(id) LIKE '%_filterset'
                OR LOWER(COALESCE(game_asset_path, '')) LIKE '%/filterconfigs/%'",
            [],
        );

        // One-time inventory-epoch trigger so existing installs automatically re-enumerate
        // once to discover newly supported CosmeticCompanions (Sidekicks / Mascotas acompañantes).
        const TARGET_INVENTORY_EPOCH: &str = "v2_sidekicks";
        let current_inv_epoch: Option<String> = conn
            .query_row(
                "SELECT value FROM pipeline_state WHERE key = 'inventory_epoch'",
                [],
                |r| r.get(0),
            )
            .ok();
        if current_inv_epoch.as_deref() != Some(TARGET_INVENTORY_EPOCH) {
            let _ = conn.execute(
                "DELETE FROM pipeline_state WHERE key IN ('last_enumerated_build', 'resolved_build', 'resolved_fingerprint')",
                [],
            );
            let _ = conn.execute(
                "INSERT INTO pipeline_state (key, value, updated_at)
                 VALUES ('inventory_epoch', ?1, datetime('now'))
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                [TARGET_INVENTORY_EPOCH],
            );
        }

        // One-time export-epoch cache refresh (v7: UPoseAsset facial animations on skins in LobbyIdle &
        // Emotes, per-skin skinFacePoses + emote faceCurves, MetaHuman parent-aligned facial deltas,
        // and complete Sidekick facial animations, hat choreography, extra clips, VFX & dilating eyes)
        const TARGET_EXPORT_EPOCH: &str = "v7";
        let current_epoch: Option<String> = conn
            .query_row(
                "SELECT value FROM pipeline_state WHERE key = 'model_export_epoch'",
                [],
                |r| r.get(0),
            )
            .ok();
        if current_epoch.as_deref() != Some(TARGET_EXPORT_EPOCH) {
            let mut stale_paths: Vec<String> = Vec::new();
            if let Ok(mut stmt) = conn.prepare("SELECT gltf_path FROM model_cache") {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for p in rows.flatten() {
                        stale_paths.push(p);
                    }
                }
            }
            if let Ok(mut stmt) = conn.prepare(
                "SELECT file_path FROM local_assets WHERE resource_source = 'game_extracted'",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for p in rows.flatten() {
                        stale_paths.push(p);
                    }
                }
            }
            for p in stale_paths {
                let path = std::path::Path::new(&p);
                if path.exists() {
                    let _ = std::fs::remove_file(path);
                }
            }
            if let Some(db_file) = conn.path().filter(|p| !p.is_empty()) {
                if let Some(app_dir) = std::path::Path::new(db_file).parent() {
                    let cache_models = app_dir.join("cache").join("models");
                    if cache_models.is_dir() {
                        let _ = std::fs::remove_dir_all(&cache_models);
                    }
                }
            }
            let _ = conn.execute("DELETE FROM model_cache", []);
            let _ = conn.execute(
                "DELETE FROM local_assets WHERE resource_source = 'game_extracted'",
                [],
            );
            let _ = conn.execute(
                "INSERT INTO pipeline_state (key, value, updated_at)
                 VALUES ('model_export_epoch', ?1, datetime('now'))
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                [TARGET_EXPORT_EPOCH],
            );
        }

        // One-time Sidekick/Companion & PetCarrier cache refresh (v8: full 109-pet eye/face shader baking —
        // EyeAnimation.PupilMap, PupilMap, Flipbook.* paired faces, visor glow for Kyo/RoboKitty, emissive eyes,
        // Slurp Puppy eyes, and stacked vertex-color expression pose culling)
        const TARGET_SIDEKICK_EXPORT_EPOCH: &str = "v8";
        let current_sidekick_epoch: Option<String> = conn
            .query_row(
                "SELECT value FROM pipeline_state WHERE key = 'sidekick_export_epoch'",
                [],
                |r| r.get(0),
            )
            .ok();
        if current_sidekick_epoch.as_deref() != Some(TARGET_SIDEKICK_EXPORT_EPOCH) {
            let mut stale_sidekick_paths: Vec<String> = Vec::new();
            if let Ok(mut stmt) = conn.prepare(
                "SELECT gltf_path FROM model_cache WHERE LOWER(asset_path) LIKE '%companion_%' OR LOWER(gltf_path) LIKE '%companion_%' OR LOWER(asset_path) LIKE '%petcarrier_%' OR LOWER(gltf_path) LIKE '%petcarrier_%'",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for p in rows.flatten() {
                        stale_sidekick_paths.push(p);
                    }
                }
            }
            if let Ok(mut stmt) = conn.prepare(
                "SELECT file_path FROM local_assets WHERE resource_source = 'game_extracted' AND (LOWER(cosmetic_id) LIKE 'companion_%' OR LOWER(file_path) LIKE '%companion_%' OR LOWER(cosmetic_id) LIKE 'petcarrier_%' OR LOWER(file_path) LIKE '%petcarrier_%')",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for p in rows.flatten() {
                        stale_sidekick_paths.push(p);
                    }
                }
            }
            for p in stale_sidekick_paths {
                let path = std::path::Path::new(&p);
                if path.exists() {
                    let _ = std::fs::remove_file(path);
                }
            }
            let _ = conn.execute(
                "DELETE FROM model_cache WHERE LOWER(asset_path) LIKE '%companion_%' OR LOWER(gltf_path) LIKE '%companion_%' OR LOWER(asset_path) LIKE '%petcarrier_%' OR LOWER(gltf_path) LIKE '%petcarrier_%'",
                [],
            );
            let _ = conn.execute(
                "DELETE FROM local_assets WHERE resource_source = 'game_extracted' AND (LOWER(cosmetic_id) LIKE 'companion_%' OR LOWER(file_path) LIKE '%companion_%' OR LOWER(cosmetic_id) LIKE 'petcarrier_%' OR LOWER(file_path) LIKE '%petcarrier_%')",
                [],
            );
            let _ = conn.execute(
                "INSERT INTO pipeline_state (key, value, updated_at)
                 VALUES ('sidekick_export_epoch', ?1, datetime('now'))
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                [TARGET_SIDEKICK_EXPORT_EPOCH],
            );
        }

        // One-time Glider cache refresh (v1: embed genuine GliderDeploy/LobbyIdle/GliderClose skeletal
        // animations + TrailEffectDefinitions VFX metadata into exported glider .glb files)
        const TARGET_GLIDER_EXPORT_EPOCH: &str = "v1";
        let current_glider_epoch: Option<String> = conn
            .query_row(
                "SELECT value FROM pipeline_state WHERE key = 'glider_export_epoch'",
                [],
                |r| r.get(0),
            )
            .ok();
        if current_glider_epoch.as_deref() != Some(TARGET_GLIDER_EXPORT_EPOCH) {
            let mut stale_glider_paths: Vec<String> = Vec::new();
            if let Ok(mut stmt) = conn.prepare(
                "SELECT gltf_path FROM model_cache WHERE LOWER(asset_path) LIKE '%glider_%' OR LOWER(asset_path) LIKE '%umbrella_%' OR LOWER(gltf_path) LIKE '%glider_%' OR LOWER(gltf_path) LIKE '%umbrella_%'",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for p in rows.flatten() {
                        stale_glider_paths.push(p);
                    }
                }
            }
            if let Ok(mut stmt) = conn.prepare(
                "SELECT file_path FROM local_assets WHERE resource_source = 'game_extracted' AND (LOWER(cosmetic_id) LIKE 'glider_%' OR LOWER(cosmetic_id) LIKE 'umbrella_%' OR LOWER(cosmetic_id) LIKE 'defaultglider%')",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for p in rows.flatten() {
                        stale_glider_paths.push(p);
                    }
                }
            }
            for p in stale_glider_paths {
                let path = std::path::Path::new(&p);
                if path.exists() {
                    let _ = std::fs::remove_file(path);
                }
            }
            let _ = conn.execute(
                "DELETE FROM model_cache WHERE LOWER(asset_path) LIKE '%glider_%' OR LOWER(asset_path) LIKE '%umbrella_%' OR LOWER(gltf_path) LIKE '%glider_%' OR LOWER(gltf_path) LIKE '%umbrella_%'",
                [],
            );
            let _ = conn.execute(
                "DELETE FROM local_assets WHERE resource_source = 'game_extracted' AND (LOWER(cosmetic_id) LIKE 'glider_%' OR LOWER(cosmetic_id) LIKE 'umbrella_%' OR LOWER(cosmetic_id) LIKE 'defaultglider%')",
                [],
            );
            let _ = conn.execute(
                "INSERT INTO pipeline_state (key, value, updated_at)
                 VALUES ('glider_export_epoch', ?1, datetime('now'))
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                [TARGET_GLIDER_EXPORT_EPOCH],
            );
        }

        let removed = conn
            .execute(
                "DELETE FROM local_assets
                 WHERE LOWER(provider_name) LIKE '%three.js%'
                    OR LOWER(provider_name) LIKE '%khronos%'
                    OR LOWER(provider_name) LIKE '%laulh%'
                    OR LOWER(provider_name) LIKE '%mixamo%'
                    OR LOWER(display_name) LIKE '%soldier%'
                    OR LOWER(display_name) LIKE '%robot expressive%'
                    OR LOWER(display_name) LIKE '%samba dancing%'
                    OR LOWER(display_name) LIKE 'null (%'
                    OR LOWER(TRIM(display_name)) = 'null'
                    OR resource_source = 'demo_sandbox'
                    OR LOWER(file_name) LIKE '%soldier%'
                    OR LOWER(file_name) LIKE '%michelle%'
                    OR LOWER(file_name) LIKE '%robotexpressive%'
                    OR LOWER(file_name) LIKE '%samba%'
                    OR LOWER(file_name) LIKE '%xbot%'
                    OR LOWER(file_name) LIKE '%_r_mit_mixamo%'
                    OR (linked_cosmetic_id IS NOT NULL
                        AND linked_cosmetic_id != ''
                        AND linked_cosmetic_id NOT IN (SELECT id FROM cosmetics))
                    OR (asset_kind = 'emote_animation'
                        AND resource_source = 'game_extracted'
                        AND file_path NOT IN (
                            SELECT gltf_path FROM model_cache WHERE asset_path LIKE '%#fxv5%'
                        ))",
                [],
            )
            .map_err(|e| e.to_string())?;
        if removed > 0 {
            let _ = conn.execute(
                "UPDATE cosmetics
                 SET model_origin = NULL, fallback_reason = NULL
                 WHERE model_origin = 'external_fallback'
                   AND id NOT IN (SELECT linked_cosmetic_id FROM local_assets WHERE linked_cosmetic_id IS NOT NULL)",
                [],
            );
        }
        Ok(removed)
    }

    // --- Advanced Filter Facets & Patch Version Diff / Snapshots ---

    fn category_label_es(type_value: &str) -> &'static str {
        match type_value {
            "outfit" => "Skins",
            "emote" => "Bailes",
            "backpack" | "pet" | "petcarrier" => "Mochilas",
            "pickaxe" => "Picos",
            "glider" => "Alas delta",
            "wrap" => "Envoltorios",
            "shoe" => "Zapatillas",
            "sidekick" => "Compañeros (Sidekicks)",
            "music" => "Música de sala",
            "contrail" => "Estelas",
            "sprite" => "Espíritus",
            "toy" => "Juguetes",
            "loadingscreen" => "Pantallas de carga",
            "spray" => "Grafitis",
            "emoji" => "Emoticonos",
            _ => "Otros",
        }
    }

    pub fn get_filter_facets(&self) -> Result<FilterFacets, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;

        let mut chapters = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT DISTINCT TRIM(intro_chapter) FROM cosmetics
             WHERE intro_chapter IS NOT NULL AND TRIM(intro_chapter) != ''
             ORDER BY CAST(TRIM(intro_chapter) AS INTEGER) ASC, TRIM(intro_chapter) ASC",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for ch in rows.flatten() {
                    if !ch.is_empty() {
                        chapters.push(ch);
                    }
                }
            }
        }

        let mut seasons = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT DISTINCT TRIM(intro_season) FROM cosmetics
             WHERE intro_season IS NOT NULL AND TRIM(intro_season) != ''
             ORDER BY CASE WHEN TRIM(intro_season) GLOB '[0-9]*' THEN 0 ELSE 1 END,
                      CAST(TRIM(intro_season) AS INTEGER) ASC,
                      TRIM(intro_season) ASC",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for s in rows.flatten() {
                    if !s.is_empty() {
                        seasons.push(s);
                    }
                }
            }
        }

        let mut rarities = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT LOWER(TRIM(rarity_value)) AS rv,
                    MAX(COALESCE(NULLIF(TRIM(rarity_display), ''), rarity_value)) AS rd,
                    COUNT(*) AS cnt
             FROM cosmetics
             WHERE rarity_value IS NOT NULL AND TRIM(rarity_value) != ''
             GROUP BY rv
             ORDER BY cnt DESC",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| {
                Ok(RarityFacet {
                    value: r.get(0)?,
                    display: r.get(1)?,
                    count: r.get::<_, i64>(2)? as usize,
                })
            }) {
                for rf in rows.flatten() {
                    rarities.push(rf);
                }
            }
        }

        let mut top_sets = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT TRIM(set_value) AS sv, COUNT(*) AS cnt
             FROM cosmetics
             WHERE set_value IS NOT NULL AND TRIM(set_value) != ''
             GROUP BY sv
             ORDER BY cnt DESC, sv ASC
             LIMIT 100",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| {
                Ok(SetFacet {
                    value: r.get(0)?,
                    count: r.get::<_, i64>(1)? as usize,
                })
            }) {
                for sf in rows.flatten() {
                    top_sets.push(sf);
                }
            }
        }

        let total_with_variants = conn
            .query_row(
                "SELECT COUNT(*) FROM cosmetics WHERE variants_json IS NOT NULL AND TRIM(variants_json) NOT IN ('', '[]')",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as usize;
        let total_new = conn
            .query_row("SELECT COUNT(*) FROM cosmetics WHERE is_new = 1", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap_or(0) as usize;
        let total_music_packs = conn
            .query_row(
                "SELECT COUNT(*) FROM cosmetics WHERE type_value = 'music'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as usize;

        Ok(FilterFacets {
            chapters,
            seasons,
            rarities,
            top_sets,
            total_with_variants,
            total_new,
            total_music_packs,
        })
    }

    pub fn capture_build_snapshot(&self, build: &str) -> Result<BuildSnapshotSummary, String> {
        let trimmed = build.trim();
        if trimmed.is_empty() {
            return Err("Build version vacía para snapshot".to_string());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, type_value, rarity_value, variants_json, COALESCE(icon_url, small_icon_url)
                 FROM cosmetics ORDER BY id ASC",
            )
            .map_err(|e| e.to_string())?;

        let mut items: Vec<BuildSnapshotItem> = Vec::new();
        let mut skins_count = 0usize;
        let mut emotes_count = 0usize;

        let rows = stmt
            .query_map([], |r| {
                let id: String = r.get(0)?;
                let name: String = r.get(1)?;
                let type_value: String = r.get(2)?;
                let rarity_value: String = r.get(3)?;
                let variants_json: String = r.get(4)?;
                let icon_url: Option<String> = r.get(5)?;
                Ok((id, name, type_value, rarity_value, variants_json, icon_url))
            })
            .map_err(|e| e.to_string())?;

        for row in rows.flatten() {
            let (id, name, type_value, rarity_value, variants_json, icon_url) = row;
            if type_value == "outfit" {
                skins_count += 1;
            } else if type_value == "emote" {
                emotes_count += 1;
            }
            let variants_count = serde_json::from_str::<Vec<CosmeticVariant>>(&variants_json)
                .map(|vs| vs.iter().map(|v| v.options.len()).sum())
                .unwrap_or(0);
            items.push(BuildSnapshotItem {
                id,
                name,
                type_value,
                rarity_value,
                variants_count,
                icon_url,
            });
        }

        let now = Utc::now().to_rfc3339();
        let count = items.len();
        let json = serde_json::to_string(&items).map_err(|e| e.to_string())?;

        conn.execute(
            "INSERT INTO build_snapshots (build, captured_at, cosmetic_count, skins_count, emotes_count, items_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(build) DO UPDATE SET
                captured_at = excluded.captured_at,
                cosmetic_count = excluded.cosmetic_count,
                skins_count = excluded.skins_count,
                emotes_count = excluded.emotes_count,
                items_json = excluded.items_json",
            params![trimmed, now, count as i64, skins_count as i64, emotes_count as i64, json],
        )
        .map_err(|e| e.to_string())?;

        Ok(BuildSnapshotSummary {
            build: trimmed.to_string(),
            captured_at: now,
            cosmetic_count: count,
            skins_count,
            emotes_count,
        })
    }

    pub fn list_build_snapshots(&self) -> Result<Vec<BuildSnapshotSummary>, String> {
        let mut summaries = self.list_build_snapshots_raw()?;
        // Lazily capture the currently loaded build if no snapshot exists yet
        if summaries.is_empty() {
            let build_opt = self
                .get_pipeline_state("last_enumerated_build")
                .ok()
                .flatten()
                .or_else(|| {
                    self.get_setting("last_detected_version")
                        .ok()
                        .flatten()
                        .and_then(|v| {
                            v.split("Release-")
                                .nth(1)
                                .and_then(|rest| rest.split('-').next())
                                .map(|s| s.to_string())
                        })
                });
            let total: i64 = {
                let conn = self.conn.lock().map_err(|e| e.to_string())?;
                conn.query_row("SELECT COUNT(*) FROM cosmetics", [], |r| r.get(0))
                    .unwrap_or(0)
            };
            if let Some(build) = build_opt {
                if total > 0 && !build.trim().is_empty() {
                    if let Ok(snap) = self.capture_build_snapshot(&build) {
                        summaries.push(snap);
                    }
                }
            }
        }
        Ok(summaries)
    }

    fn list_build_snapshots_raw(&self) -> Result<Vec<BuildSnapshotSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT build, captured_at, cosmetic_count, skins_count, emotes_count
                 FROM build_snapshots
                 ORDER BY captured_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(BuildSnapshotSummary {
                    build: r.get(0)?,
                    captured_at: r.get(1)?,
                    cosmetic_count: r.get::<_, i64>(2)? as usize,
                    skins_count: r.get::<_, i64>(3)? as usize,
                    emotes_count: r.get::<_, i64>(4)? as usize,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for s in rows.flatten() {
            list.push(s);
        }
        Ok(list)
    }

    pub fn compare_build_snapshots(
        &self,
        from_build: &str,
        to_build: &str,
        limit: usize,
    ) -> Result<BuildDiffResult, String> {
        let (from_json, to_json): (String, String) = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let fj: String = conn
                .query_row(
                    "SELECT items_json FROM build_snapshots WHERE build = ?1",
                    params![from_build],
                    |r| r.get(0),
                )
                .map_err(|_| format!("No hay snapshot guardado para la build '{}'", from_build))?;
            let tj: String = conn
                .query_row(
                    "SELECT items_json FROM build_snapshots WHERE build = ?1",
                    params![to_build],
                    |r| r.get(0),
                )
                .map_err(|_| format!("No hay snapshot guardado para la build '{}'", to_build))?;
            (fj, tj)
        };

        let from_items: Vec<BuildSnapshotItem> =
            serde_json::from_str(&from_json).map_err(|e| e.to_string())?;
        let to_items: Vec<BuildSnapshotItem> =
            serde_json::from_str(&to_json).map_err(|e| e.to_string())?;

        let from_map: HashMap<String, BuildSnapshotItem> =
            from_items.into_iter().map(|i| (i.id.clone(), i)).collect();
        let to_map: HashMap<String, BuildSnapshotItem> =
            to_items.into_iter().map(|i| (i.id.clone(), i)).collect();

        let mut added_ids: Vec<&BuildSnapshotItem> = Vec::new();
        let mut modified_raw: Vec<(&BuildSnapshotItem, &BuildSnapshotItem)> = Vec::new();
        let mut removed: Vec<BuildSnapshotItem> = Vec::new();
        let mut cat_counts: HashMap<String, usize> = HashMap::new();

        for (id, to_it) in &to_map {
            match from_map.get(id) {
                None => {
                    added_ids.push(to_it);
                    *cat_counts.entry(to_it.type_value.clone()).or_insert(0) += 1;
                }
                Some(from_it) => {
                    if to_it.variants_count != from_it.variants_count
                        || to_it.name != from_it.name
                        || to_it.rarity_value != from_it.rarity_value
                    {
                        modified_raw.push((from_it, to_it));
                    }
                }
            }
        }
        for (id, from_it) in &from_map {
            if !to_map.contains_key(id) {
                removed.push(from_it.clone());
            }
        }

        added_ids.sort_by(|a, b| a.type_value.cmp(&b.type_value).then(a.name.cmp(&b.name)));
        modified_raw.sort_by(|a, b| {
            let da = b.1.variants_count.saturating_sub(b.0.variants_count);
            let db = a.1.variants_count.saturating_sub(a.0.variants_count);
            da.cmp(&db).then(a.1.name.cmp(&b.1.name))
        });
        removed.sort_by(|a, b| a.type_value.cmp(&b.type_value).then(a.name.cmp(&b.name)));

        let cap = limit.clamp(1, 300);
        let added_count = added_ids.len();
        let modified_count = modified_raw.len();
        let removed_count = removed.len();

        let mut added = Vec::with_capacity(added_count.min(cap));
        for snap in added_ids.into_iter().take(cap) {
            if let Ok(Some(full)) = self.get_cosmetic_by_id(&snap.id) {
                added.push(full);
            } else {
                added.push(CosmeticItem {
                    id: snap.id.clone(),
                    name: snap.name.clone(),
                    name_en: snap.name.clone(),
                    type_value: snap.type_value.clone(),
                    type_display: Self::category_label_es(&snap.type_value).to_string(),
                    rarity_value: snap.rarity_value.clone(),
                    rarity_display: snap.rarity_value.clone(),
                    icon_url: snap.icon_url.clone(),
                    is_new: true,
                    ..Default::default()
                });
            }
        }

        let mut modified = Vec::with_capacity(modified_count.min(cap));
        for (prev, cur) in modified_raw.into_iter().take(cap) {
            let mut reasons = Vec::new();
            if cur.variants_count > prev.variants_count {
                reasons.push(format!(
                    "+{} estilo(s) nuevo(s) ({} → {})",
                    cur.variants_count - prev.variants_count,
                    prev.variants_count,
                    cur.variants_count
                ));
            } else if cur.variants_count < prev.variants_count {
                reasons.push(format!(
                    "Estilos: {} → {}",
                    prev.variants_count, cur.variants_count
                ));
            }
            if cur.name != prev.name {
                reasons.push(format!("Nombre: '{}' → '{}'", prev.name, cur.name));
            }
            if cur.rarity_value != prev.rarity_value {
                reasons.push(format!(
                    "Rareza: {} → {}",
                    prev.rarity_value, cur.rarity_value
                ));
            }
            let full = self
                .get_cosmetic_by_id(&cur.id)
                .ok()
                .flatten()
                .unwrap_or_else(|| CosmeticItem {
                    id: cur.id.clone(),
                    name: cur.name.clone(),
                    name_en: cur.name.clone(),
                    type_value: cur.type_value.clone(),
                    rarity_value: cur.rarity_value.clone(),
                    icon_url: cur.icon_url.clone(),
                    ..Default::default()
                });
            modified.push(BuildDiffModifiedItem {
                item: full,
                previous_variants_count: prev.variants_count,
                current_variants_count: cur.variants_count,
                change_summary: reasons.join(" · "),
            });
        }

        removed.truncate(cap);

        let mut added_by_category: Vec<CategoryCount> = cat_counts
            .into_iter()
            .map(|(cat, count)| CategoryCount {
                label: Self::category_label_es(&cat).to_string(),
                category: cat,
                count,
            })
            .collect();
        added_by_category.sort_by(|a, b| b.count.cmp(&a.count));

        Ok(BuildDiffResult {
            from_build: from_build.to_string(),
            to_build: to_build.to_string(),
            added_count,
            removed_count,
            modified_count,
            added,
            modified,
            removed,
            added_by_category,
        })
    }

    pub fn get_current_patch_highlights(
        &self,
        category_filter: Option<&str>,
        limit: usize,
    ) -> Result<PatchHighlightsResult, String> {
        let build = self
            .get_pipeline_state("last_enumerated_build")
            .ok()
            .flatten()
            .or_else(|| {
                self.get_setting("last_detected_version")
                    .ok()
                    .flatten()
                    .and_then(|v| {
                        v.split("Release-")
                            .nth(1)
                            .and_then(|rest| rest.split('-').next())
                            .map(|s| s.to_string())
                    })
            })
            .unwrap_or_else(|| "Actual".to_string());

        let (total_new, by_category) = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            let total: usize = conn
                .query_row("SELECT COUNT(*) FROM cosmetics WHERE is_new = 1", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap_or(0) as usize;
            let mut cats = Vec::new();
            if let Ok(mut stmt) = conn.prepare(
                "SELECT type_value, COUNT(*) AS cnt FROM cosmetics WHERE is_new = 1 GROUP BY type_value ORDER BY cnt DESC",
            ) {
                if let Ok(rows) = stmt.query_map([], |r| {
                    let cat: String = r.get(0)?;
                    let cnt = r.get::<_, i64>(1)? as usize;
                    Ok(CategoryCount {
                        label: Self::category_label_es(&cat).to_string(),
                        category: cat,
                        count: cnt,
                    })
                }) {
                    for c in rows.flatten() {
                        cats.push(c);
                    }
                }
            }
            (total, cats)
        };

        let search_res = self.search_cosmetics(&SearchCosmeticsParams {
            cosmetic_type: category_filter
                .filter(|c| !c.trim().is_empty() && *c != "all")
                .map(|s| s.to_string()),
            only_new: Some(true),
            sort_by: Some("newest".to_string()),
            limit: Some(limit.clamp(1, 200)),
            offset: Some(0),
            ..Default::default()
        })?;

        Ok(PatchHighlightsResult {
            build,
            captured_at: Utc::now().to_rfc3339(),
            total_new,
            by_category,
            items: search_res.items,
        })
    }
}

/// SQLite-backed implementation of `LocalKeyCache`.
pub struct SqliteKeyCache {
    db: std::sync::Arc<Database>,
}

impl SqliteKeyCache {
    pub fn new(db: std::sync::Arc<Database>) -> Self {
        Self { db }
    }
}

impl crate::pipeline::key_resolver::LocalKeyCache for SqliteKeyCache {
    fn get_for_build(
        &self,
        build: &str,
    ) -> Result<Option<crate::pipeline::key_resolver::AesKeyBundle>, String> {
        self.db.get_keys_cache(build)
    }

    fn put_for_build(
        &self,
        bundle: &crate::pipeline::key_resolver::AesKeyBundle,
    ) -> Result<(), String> {
        self.db.put_keys_cache(bundle)
    }
}

/// SQLite-backed implementation of `QuarantineStore`.
pub struct SqliteQuarantineStore {
    db: std::sync::Arc<Database>,
}

impl SqliteQuarantineStore {
    pub fn new(db: std::sync::Arc<Database>) -> Self {
        Self { db }
    }
}

impl crate::pipeline::quarantine::QuarantineStore for SqliteQuarantineStore {
    fn load_all(&self) -> Result<Vec<crate::pipeline::quarantine::QuarantineEntry>, String> {
        self.db.load_quarantine_entries()
    }

    fn save_entry(
        &self,
        entry: &crate::pipeline::quarantine::QuarantineEntry,
    ) -> Result<(), String> {
        self.db.save_quarantine_entry(entry)
    }

    fn delete_entry(&self, provider: &str) -> Result<(), String> {
        self.db.delete_quarantine_entry(provider)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::series_classifier::{build_aliases, SERIES_GAMING, SERIES_MARVEL};

    #[test]
    fn test_fts_real_name_and_alias_search_and_favorites() {
        let db = Database::open_in_memory().unwrap();
        let items = vec![
            CosmeticItem {
                id: "CID_971_Athena_Commando_M_Jupiter".to_string(),
                name: "Jefe Maestro".to_string(),
                name_en: "Master Chief".to_string(),
                description: "Spartan-117".to_string(),
                type_value: "outfit".to_string(),
                type_display: "Traje".to_string(),
                type_backend: "AthenaCharacter".to_string(),
                rarity_value: "gaminglegends".to_string(),
                rarity_display: "Leyendas de videojuegos".to_string(),
                series_backend: Some("PlatformSeries".to_string()),
                series_display: Some("Leyendas de videojuegos".to_string()),
                series_category: SERIES_GAMING.to_string(),
                series_source: "api_series".to_string(),
                series_colors: vec!["8078ffff".to_string()],
                set_value: Some("Jefe Maestro".to_string()),
                set_backend: Some("Jupiter".to_string()),
                set_text: None,
                intro_chapter: Some("2".to_string()),
                intro_season: Some("5".to_string()),
                intro_text: Some("Capítulo 2 - Temporada 5".to_string()),
                icon_url: None,
                small_icon_url: None,
                featured_url: None,
                lego_url: None,
                variants: vec![],
                showcase_video: None,
                meta_tags: vec![],
                added_at: Some("2020-12-11T00:00:00Z".to_string()),
                is_new: false,
                is_favorite: false,
                aliases_text: build_aliases(
                    "CID_971_Athena_Commando_M_Jupiter",
                    "Jefe Maestro",
                    "Master Chief",
                    Some("Jefe Maestro"),
                    Some("Master Chief"),
                    SERIES_GAMING,
                ),
                ..Default::default()
            },
            CosmeticItem {
                id: "Character_FearlessFlightHero".to_string(),
                name: "Spider-Man (Miles Morales)".to_string(),
                name_en: "Spider-Man (Miles Morales)".to_string(),
                description: "Multiverso".to_string(),
                type_value: "outfit".to_string(),
                type_display: "Traje".to_string(),
                type_backend: "AthenaCharacter".to_string(),
                rarity_value: "marvel".to_string(),
                rarity_display: "SERIE DE MARVEL".to_string(),
                series_backend: Some("MarvelSeries".to_string()),
                series_display: Some("SERIE DE MARVEL".to_string()),
                series_category: SERIES_MARVEL.to_string(),
                series_source: "api_series".to_string(),
                series_colors: vec!["ed1c24ff".to_string()],
                set_value: Some("Cruzando el Multiverso".to_string()),
                set_backend: None,
                set_text: None,
                intro_chapter: Some("4".to_string()),
                intro_season: Some("2".to_string()),
                intro_text: None,
                icon_url: None,
                small_icon_url: None,
                featured_url: None,
                lego_url: None,
                variants: vec![],
                showcase_video: None,
                meta_tags: vec![],
                added_at: Some("2023-05-21T00:00:00Z".to_string()),
                is_new: true,
                is_favorite: false,
                aliases_text: build_aliases(
                    "Character_FearlessFlightHero",
                    "Spider-Man (Miles Morales)",
                    "Spider-Man (Miles Morales)",
                    Some("Cruzando el Multiverso"),
                    Some("Across the Spider-Verse"),
                    SERIES_MARVEL,
                ),
                ..Default::default()
            },
        ];

        let (total, added) = db.upsert_cosmetics_batch(&items).unwrap();
        assert_eq!(total, 2);
        assert_eq!(added, 2);

        // Search by English alias "Master Chief" finds "Jefe Maestro"
        let res = db
            .search_cosmetics(&SearchCosmeticsParams {
                query: Some("Master Chief".to_string()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(res.total, 1);
        assert_eq!(res.items[0].id, "CID_971_Athena_Commando_M_Jupiter");

        // Search by alias "spidey" finds Spider-Man
        let res2 = db
            .search_cosmetics(&SearchCosmeticsParams {
                query: Some("spidey".to_string()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(res2.total, 1);
        assert_eq!(res2.items[0].id, "Character_FearlessFlightHero");

        // Toggle favorite and ensure re-sync preserves favorite!
        let fav = db.toggle_favorite("CID_971_Athena_Commando_M_Jupiter").unwrap();
        assert!(fav);
        db.upsert_cosmetics_batch(&items).unwrap();
        let fetched = db
            .get_cosmetic_by_id("CID_971_Athena_Commando_M_Jupiter")
            .unwrap()
            .unwrap();
        assert!(fetched.is_favorite);
    }

    #[test]
    fn test_persist_and_reload_detected_fortnite_installation() {
        let db = Database::open_in_memory().unwrap();
        let inst = FortniteInstallation {
            detected: true,
            source: "eglv2_installations_jsonl".to_string(),
            detection_method_label: "Epic Games Launcher v2 (installations.jsonl)".to_string(),
            display_name: "Fortnite".to_string(),
            app_name: "Fortnite".to_string(),
            app_version: "++Fortnite+Release-44.00-CL-61384392-Windows".to_string(),
            install_location: r"C:\Users\danin\Epic Games\Fortnite".to_string(),
            installation_id: Some("A6E51B83D74B0A2537FA968E518DD156".to_string()),
            manifest_path: Some(
                r"C:\Users\danin\AppData\Local\com.epicgames.eglv2\installations.jsonl".to_string(),
            ),
            catalog_namespace: Some("fn".to_string()),
            catalog_item_id: Some("4fe75bbc5a674f4f9b356b5c90567da5".to_string()),
            install_size_bytes: None,
            paks_dir_exists: true,
            paks_dir_path: Some(
                r"C:\Users\danin\Epic Games\Fortnite\FortniteGame\Content\Paks".to_string(),
            ),
            manifest_modified_at: None,
            detected_at: Utc::now().to_rfc3339(),
            read_only_verified: true,
            is_complete_install: true,
            launcher_detected: true,
            launcher_path: Some(
                r"C:\Users\danin\AppData\Local\Epic Games\Launcher\EpicGamesLauncher.exe"
                    .to_string(),
            ),
            installations_jsonl_detected: true,
            installations_jsonl_path: Some(
                r"C:\Users\danin\AppData\Local\com.epicgames.eglv2\installations.jsonl".to_string(),
            ),
            registry_app_data_path: None,
            note: None,
        };

        db.save_detected_installation(&inst).unwrap();
        let settings = db.get_settings().unwrap();
        assert_eq!(
            settings.detected_fortnite_path.as_deref(),
            Some(r"C:\Users\danin\Epic Games\Fortnite")
        );
        assert_eq!(
            settings.last_detected_version.as_deref(),
            Some("++Fortnite+Release-44.00-CL-61384392-Windows")
        );
        assert_eq!(
            settings.detected_fortnite_source.as_deref(),
            Some("eglv2_installations_jsonl")
        );

        let remembered = db.get_remembered_installation().unwrap().unwrap();
        assert_eq!(remembered.path, r"C:\Users\danin\Epic Games\Fortnite");
        assert_eq!(
            remembered.version,
            "++Fortnite+Release-44.00-CL-61384392-Windows"
        );
        assert_eq!(remembered.source, "eglv2_installations_jsonl");
    }

    #[test]
    fn test_3d_resource_library_1to1_binding_duplicates_and_mislinks() {
        let db = Database::open_in_memory().unwrap();
        let temp_dir =
            std::env::temp_dir().join(format!("fce_lib3d_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let f1 = temp_dir.join("baile_a.glb");
        let f2 = temp_dir.join("baile_b_copia.glb");
        let f3 = temp_dir.join("skin_wrong.glb");
        std::fs::write(&f1, b"IDENTICAL_ANIM_BYTES").unwrap();
        std::fs::write(&f2, b"IDENTICAL_ANIM_BYTES").unwrap();
        std::fs::write(&f3, b"OTHER_BYTES").unwrap();

        // Insert 2 emotes + 1 skin in cosmetics catalog
        let make_item = |id: &str, name: &str, t: &str| CosmeticItem {
            id: id.to_string(),
            name: name.to_string(),
            name_en: name.to_string(),
            description: String::new(),
            type_value: t.to_string(),
            type_display: t.to_string(),
            type_backend: t.to_string(),
            rarity_value: "rare".to_string(),
            rarity_display: "Raro".to_string(),
            series_backend: None,
            series_display: None,
            series_category: "Sin serie identificada".to_string(),
            series_source: "unclassified".to_string(),
            series_colors: vec![],
            set_value: None,
            set_backend: None,
            set_text: None,
            intro_chapter: None,
            intro_season: None,
            intro_text: None,
            icon_url: None,
            small_icon_url: None,
            featured_url: None,
            lego_url: None,
            variants: vec![],
            showcase_video: None,
            meta_tags: vec![],
            added_at: None,
            is_new: false,
            is_favorite: false,
            aliases_text: name.to_lowercase(),
            ..Default::default()
        };
        db.upsert_cosmetics_batch(&[
            make_item("EID_DanceA", "Baile Alfa", "emote"),
            make_item("EID_DanceB", "Baile Beta", "emote"),
            make_item("EID_Unlinked", "Baile Sin Recurso", "emote"),
            make_item("CID_SkinHero", "Heroe Test", "outfit"),
        ])
        .unwrap();

        // Duplicate animation hash assigned to 2 different emotes -> debe detectarse como duplicado
        let a1 = LocalAsset3D {
            id: "asset-1".to_string(),
            file_path: f1.to_string_lossy().to_string(),
            file_name: "baile_a.glb".to_string(),
            format: "glb".to_string(),
            asset_kind: "emote_animation".to_string(),
            linked_cosmetic_id: Some("EID_DanceA".to_string()),
            linked_cosmetic_name: None,
            display_name: "Baile Alfa Clip".to_string(),
            file_size: 20,
            file_hash: "samehash123".to_string(),
            skeleton_profile: "Mixamo".to_string(),
            textures: vec![],
            resource_source: "imported_user".to_string(),
            quality_tier: "external_verified_license".to_string(),
            provider_name: "Test".to_string(),
            author_name: "Test".to_string(),
            license_name: "CC0".to_string(),
            license_url: None,
            source_page_url: None,
            compatibility_score: 100,
            validation_status: "pending".to_string(),
            validation_message: String::new(),
            animation_clips_count: 1,
            mesh_count: 1,
            clip_name: Some("ClipA".to_string()),
            added_at: Utc::now().to_rfc3339(),
        };
        let mut a2 = a1.clone();
        a2.id = "asset-2".to_string();
        a2.file_path = f2.to_string_lossy().to_string();
        a2.file_name = "baile_b_copia.glb".to_string();
        a2.linked_cosmetic_id = Some("EID_DanceB".to_string());

        // Mislinked: emote_animation vinculado a una skin ("outfit")
        let a3 = LocalAsset3D {
            id: "asset-3".to_string(),
            file_path: f3.to_string_lossy().to_string(),
            file_name: "skin_wrong.glb".to_string(),
            format: "glb".to_string(),
            asset_kind: "emote_animation".to_string(),
            linked_cosmetic_id: Some("CID_SkinHero".to_string()),
            linked_cosmetic_name: None,
            display_name: "Animacion mal asociada".to_string(),
            file_size: 11,
            file_hash: "otherhash999".to_string(),
            skeleton_profile: "Mixamo".to_string(),
            textures: vec![],
            resource_source: "imported_user".to_string(),
            quality_tier: "external_verified_license".to_string(),
            provider_name: "Test".to_string(),
            author_name: "Test".to_string(),
            license_name: "CC0".to_string(),
            license_url: None,
            source_page_url: None,
            compatibility_score: 100,
            validation_status: "pending".to_string(),
            validation_message: String::new(),
            animation_clips_count: 1,
            mesh_count: 1,
            clip_name: None,
            added_at: Utc::now().to_rfc3339(),
        };

        db.upsert_local_asset(&a1).unwrap();
        db.upsert_local_asset(&a2).unwrap();
        db.upsert_local_asset(&a3).unwrap();

        let audit = db.validate_all_local_assets().unwrap();
        assert_eq!(audit.total_assets, 3);
        assert_eq!(audit.duplicate_count, 2);
        assert_eq!(audit.mislinked_count, 1);

        // Verificar 1-a-1: EID_Unlinked NO tiene animación vinculada
        let unlinked = db
            .get_local_asset_for_cosmetic("EID_Unlinked", Some("emote_animation"))
            .unwrap();
        assert!(unlinked.is_none());

        let linked_a = db
            .get_local_asset_for_cosmetic("EID_DanceA", Some("emote_animation"))
            .unwrap()
            .unwrap();
        assert_eq!(linked_a.file_name, "baile_a.glb");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_migrate_legacy_v1_local_assets_schema_without_error() {
        let temp_db = std::env::temp_dir().join(format!("fce_mig_test_{}.db", uuid::Uuid::new_v4()));
        {
            // Crear esquema antiguo v1.0.0/v1.0.1 sin las nuevas columnas (file_hash, textures_json, etc.)
            let conn = Connection::open(&temp_db).unwrap();
            conn.execute_batch(
                "CREATE TABLE local_assets (
                    id TEXT PRIMARY KEY,
                    file_path TEXT NOT NULL UNIQUE,
                    file_name TEXT NOT NULL,
                    format TEXT NOT NULL,
                    asset_kind TEXT NOT NULL,
                    linked_cosmetic_id TEXT,
                    display_name TEXT NOT NULL,
                    file_size INTEGER NOT NULL DEFAULT 0,
                    added_at TEXT NOT NULL
                );",
            )
            .unwrap();
        }
        // Abrir con Database::open debe migrar sin error y permitir listar y auditar
        let db = Database::open(&temp_db).unwrap();
        let audit = db.validate_all_local_assets().unwrap();
        assert_eq!(audit.total_assets, 0);
        drop(db);
        let _ = std::fs::remove_file(&temp_db);
    }

    #[test]
    fn test_build_snapshot_diff_and_advanced_filters() {
        let db = Database::open_in_memory().unwrap();
        let base_items = vec![
            CosmeticItem {
                id: "CID_A".to_string(),
                name: "Caballero A".to_string(),
                name_en: "Knight A".to_string(),
                description: "Traje reactivo".to_string(),
                type_value: "outfit".to_string(),
                rarity_value: "epic".to_string(),
                rarity_display: "Épico".to_string(),
                set_value: Some("Caballeros".to_string()),
                intro_chapter: Some("1".to_string()),
                intro_season: Some("2".to_string()),
                variants: vec![CosmeticVariant {
                    channel: "Progressive".to_string(),
                    variant_type: Some("Fase".to_string()),
                    options: vec![CosmeticVariantOption {
                        tag: "Stage1".to_string(),
                        name: Some("Fase 1".to_string()),
                        image: None,
                    }],
                }],
                ..Default::default()
            },
            CosmeticItem {
                id: "Wrap_Old".to_string(),
                name: "Viejo".to_string(),
                name_en: "Old".to_string(),
                type_value: "wrap".to_string(),
                rarity_value: "rare".to_string(),
                rarity_display: "Raro".to_string(),
                intro_chapter: Some("2".to_string()),
                intro_season: Some("1".to_string()),
                ..Default::default()
            },
        ];
        db.upsert_game_inventory_batch(&base_items, "43.00").unwrap();

        let next_items = vec![
            CosmeticItem {
                id: "CID_A".to_string(),
                name: "Caballero A".to_string(),
                name_en: "Knight A".to_string(),
                description: "Traje reactivo".to_string(),
                type_value: "outfit".to_string(),
                rarity_value: "epic".to_string(),
                rarity_display: "Épico".to_string(),
                set_value: Some("Caballeros".to_string()),
                intro_chapter: Some("1".to_string()),
                intro_season: Some("2".to_string()),
                variants: vec![CosmeticVariant {
                    channel: "Progressive".to_string(),
                    variant_type: Some("Fase".to_string()),
                    options: vec![
                        CosmeticVariantOption {
                            tag: "Stage1".to_string(),
                            name: Some("Fase 1".to_string()),
                            image: None,
                        },
                        CosmeticVariantOption {
                            tag: "Stage2".to_string(),
                            name: Some("Fase 2".to_string()),
                            image: None,
                        },
                    ],
                }],
                ..Default::default()
            },
            CosmeticItem {
                id: "EID_NewDance".to_string(),
                name: "Baile Nuevo".to_string(),
                name_en: "New Dance".to_string(),
                description: "Gesto integrado especial".to_string(),
                type_value: "emote".to_string(),
                rarity_value: "icon".to_string(),
                rarity_display: "Serie de ídolos".to_string(),
                intro_chapter: Some("8".to_string()),
                intro_season: Some("1".to_string()),
                is_new: true,
                ..Default::default()
            },
        ];
        db.upsert_game_inventory_batch(&next_items, "44.00").unwrap();
        // Manually set variants_json on CID_A for the 44.00 snapshot since upsert_game_inventory_batch preserves existing metadata
        db.upsert_cosmetics_batch(&next_items).unwrap();
        db.capture_build_snapshot("44.00").unwrap();

        let snaps = db.list_build_snapshots().unwrap();
        assert_eq!(snaps.len(), 2);

        let diff = db.compare_build_snapshots("43.00", "44.00", 50).unwrap();
        assert_eq!(diff.added_count, 1);
        assert_eq!(diff.added[0].id, "EID_NewDance");
        assert_eq!(diff.removed_count, 1);
        assert_eq!(diff.removed[0].id, "Wrap_Old");
        assert_eq!(diff.modified_count, 1);
        assert_eq!(diff.modified[0].item.id, "CID_A");
        assert_eq!(diff.modified[0].current_variants_count, 2);

        let facets = db.get_filter_facets().unwrap();
        assert!(facets.chapters.contains(&"1".to_string()));
        assert!(facets.chapters.contains(&"8".to_string()));
        assert_eq!(facets.total_with_variants, 1);

        let filtered = db
            .search_cosmetics(&SearchCosmeticsParams {
                intro_chapter: Some("1".to_string()),
                has_variants: Some(true),
                only_reactive: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(filtered.total, 1);
        assert_eq!(filtered.items[0].id, "CID_A");

        // Locker preset full roundtrip
        let preset = StudioPreset {
            id: "combo-1".to_string(),
            name: "Taquilla Test".to_string(),
            skin_id: Some("CID_A".to_string()),
            skin_name: "Caballero A".to_string(),
            emote_id: Some("EID_NewDance".to_string()),
            emote_name: "Baile Nuevo".to_string(),
            skin_asset_path: None,
            emote_asset_path: None,
            variant_tag: Some("Progressive:Stage2".to_string()),
            speed: 1.0,
            created_at: Utc::now().to_rfc3339(),
            backpack_id: Some("BID_Test".to_string()),
            backpack_name: Some("Mochila Test".to_string()),
            pickaxe_id: Some("Pickaxe_Test".to_string()),
            pickaxe_name: Some("Pico Test".to_string()),
            glider_id: Some("Glider_Test".to_string()),
            glider_name: Some("Ala Test".to_string()),
            shoe_id: Some("Shoes_Test".to_string()),
            shoe_name: Some("Zapas Test".to_string()),
        };
        db.save_studio_preset(&preset).unwrap();
        let listed = db.list_studio_presets().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].backpack_id.as_deref(), Some("BID_Test"));
        assert_eq!(listed[0].shoe_id.as_deref(), Some("Shoes_Test"));
    }
}
