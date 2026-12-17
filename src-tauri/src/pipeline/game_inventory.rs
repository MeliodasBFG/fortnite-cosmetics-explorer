use crate::database::Database;
use crate::models::{CosmeticItem, ExternalCosmeticEnrichment};
use crate::pipeline::build_detector::DetectedBuild;
use crate::pipeline::config_adapter::PublishedParserConfig;
use crate::pipeline::cue4parse_bridge::{
    Cue4ParseBackend, EnumerateCosmeticsRequest, GameCosmeticAssetRecord,
};
use crate::pipeline::logger::PipelineLogger;
use crate::series_classifier::{build_aliases, classify_series};
use std::path::PathBuf;
use std::sync::Arc;

pub const INVENTORY_SOURCE_GAME_PAKS: &str = "game_paks";
pub const METADATA_SOURCE_GAME_NATIVE: &str = "game_native";
pub const METADATA_SOURCE_EXTERNAL_ENRICHED: &str = "external_enriched";
pub const MODELABILITY_MODELABLE: &str = "modelable";
pub const MODELABILITY_NON_MODELABLE: &str = "non_modelable";

/// Classifies whether a cosmetic type can have a 3D mesh model.
/// Stickers, sprays, emojis, colors, banners, loading screens, and music tracks
/// are strictly `non_modelable` and never trigger external 3D model lookups.
/// Wraps (`wrap`) ARE modelable: their real `ItemWrapMaterial` is applied onto
/// genuine Fortnite 3D weapon and vehicle meshes from mounted game paks.
pub fn classify_modelability(type_value: &str) -> &'static str {
    match type_value.trim().to_ascii_lowercase().as_str() {
        "spray"
        | "emoji"
        | "emoticon"
        | "sticker"
        | "color"
        | "loadingscreen"
        | "music"
        | "banner"
        | "bannericon"
        | "bannercolor"
        | "aura"
        | "contrail" => MODELABILITY_NON_MODELABLE,
        _ => MODELABILITY_MODELABLE,
    }
}

fn type_display_fallback(type_value: &str) -> &'static str {
    match type_value {
        "outfit" => "Outfit",
        "emote" => "Emote",
        "backpack" => "Back Bling",
        "pickaxe" => "Pickaxe",
        "glider" => "Glider",
        "sprite" => "Espíritu",
        "contrail" => "Contrail",
        "wrap" => "Wrap",
        "spray" => "Spray",
        "emoji" => "Emoticon",
        "music" => "Music",
        "loadingscreen" => "Loading Screen",
        "toy" => "Toy",
        "banner" => "Banner",
        "shoe" => "Kicks",
        "sidekick" => "Compañero",
        _ => "Cosmetic",
    }
}

fn humanize_cosmetic_id(id: &str) -> String {
    let stripped = id
        .trim_start_matches("CID_")
        .trim_start_matches("EID_")
        .trim_start_matches("BID_")
        .trim_start_matches("SPID_")
        .trim_start_matches("Pickaxe_ID_")
        .trim_start_matches("Glider_ID_")
        .trim_start_matches("Character_")
        .trim_start_matches("Companion_");
    let words: Vec<&str> = stripped
        .split(['_', '-'])
        .filter(|s| !s.is_empty())
        .collect();
    if words.is_empty() {
        id.to_string()
    } else {
        words.join(" ")
    }
}

/// Converts a raw game pak cosmetic record into a `CosmeticItem`.
/// Cosmetics without external metadata still appear with their native game data.
pub fn game_record_to_cosmetic(rec: &GameCosmeticAssetRecord) -> CosmeticItem {
    let type_value = rec.type_value.trim().to_ascii_lowercase();
    let modelability = if classify_modelability(&type_value) == MODELABILITY_NON_MODELABLE {
        MODELABILITY_NON_MODELABLE.to_string()
    } else {
        MODELABILITY_MODELABLE.to_string()
    };

    let mesh_asset_path = if modelability == MODELABILITY_NON_MODELABLE {
        None
    } else {
        rec.mesh_asset_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };

    let display_name = rec
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| humanize_cosmetic_id(&rec.id));

    let cls = classify_series(
        rec.series_backend.as_deref(),
        rec.set_backend.as_deref(),
        rec.set_backend.as_deref(),
    );
    let aliases = build_aliases(
        &rec.id,
        &display_name,
        &display_name,
        rec.set_backend.as_deref(),
        rec.set_backend.as_deref(),
        cls.category,
    );

    let rarity_value = if rec.rarity_value.trim().is_empty() {
        "common".to_string()
    } else {
        rec.rarity_value.trim().to_ascii_lowercase()
    };

    CosmeticItem {
        id: rec.id.clone(),
        name: display_name.clone(),
        name_en: display_name,
        description: rec.description.clone().unwrap_or_default(),
        type_value: type_value.clone(),
        type_display: type_display_fallback(&type_value).to_string(),
        type_backend: rec.class_name.clone(),
        rarity_value: rarity_value.clone(),
        rarity_display: rarity_value,
        series_backend: rec.series_backend.clone(),
        series_display: rec.series_backend.clone(),
        series_category: cls.category.to_string(),
        series_source: cls.source.to_string(),
        series_colors: vec![],
        set_value: rec.set_backend.clone(),
        set_backend: rec.set_backend.clone(),
        set_text: None,
        intro_chapter: None,
        intro_season: None,
        intro_text: None,
        icon_url: rec.icon_path.clone(),
        small_icon_url: rec.icon_path.clone(),
        featured_url: rec.icon_path.clone(),
        lego_url: None,
        variants: vec![],
        showcase_video: None,
        meta_tags: vec![],
        added_at: Some(chrono::Utc::now().to_rfc3339()),
        is_new: false,
        is_favorite: false,
        aliases_text: aliases,
        local_asset_path: None,
        local_asset_format: None,
        local_asset_source: None,
        local_asset_validation: None,
        local_asset_quality: None,
        inventory_source: INVENTORY_SOURCE_GAME_PAKS.to_string(),
        metadata_source: METADATA_SOURCE_GAME_NATIVE.to_string(),
        game_asset_path: Some(rec.asset_path.clone()),
        mesh_asset_path,
        modelability: modelability.clone(),
        external_price_vbucks: None,
        model_origin: if modelability == MODELABILITY_NON_MODELABLE {
            Some("non_modelable".to_string())
        } else {
            None
        },
        model_stale: false,
        fallback_reason: None,
    }
}

#[derive(Debug, Clone)]
pub struct InventoryEnumerationSummary {
    pub build: String,
    pub total_enumerated: usize,
    pub newly_added: usize,
    pub modelable_with_game_mesh: usize,
    pub non_modelable_count: usize,
    pub enriched_count: usize,
}

/// Enumerates ALL cosmetics exclusively from game data tables (`items/Athena` and
/// associated mesh/part assets) using the validated `{key, mappings}` config.
/// Web APIs are NEVER used as an inventory source — only as optional metadata enrichment.
pub struct GameInventoryService {
    backend: Arc<dyn Cue4ParseBackend>,
    db: Arc<Database>,
    logger: PipelineLogger,
}

impl GameInventoryService {
    pub fn new(
        backend: Arc<dyn Cue4ParseBackend>,
        db: Arc<Database>,
        logger: PipelineLogger,
    ) -> Self {
        Self {
            backend,
            db,
            logger,
        }
    }

    /// Enumerates all cosmetics from the installed game paks using the validated config
    /// and stores them in SQLite as the single source of truth.
    pub fn enumerate_from_game(
        &self,
        detected_build: &DetectedBuild,
        config: &PublishedParserConfig,
    ) -> Result<InventoryEnumerationSummary, String> {
        let req = EnumerateCosmeticsRequest {
            paks_dir: detected_build.paks_dir.clone(),
            game_version: detected_build.expected_ue_version.cue4parse_egame(),
            main_key: config.main_key.clone(),
            dynamic_keys: config.dynamic_keys.clone(),
            usmap_path: PathBuf::from(&config.usmap_path),
        };

        let resp = self.backend.enumerate_cosmetics(&req).map_err(|err| {
            self.logger.error(
                "game_inventory_enumeration_failed",
                Some(&detected_build.build),
                Some("cue4parse"),
                Some(&detected_build.paks_dir.to_string_lossy()),
                Some(&err),
            );
            err
        })?;

        if !resp.ok {
            let reason = resp
                .error
                .unwrap_or_else(|| "CUE4Parse cosmetic enumeration returned ok=false".to_string());
            self.logger.error(
                "game_inventory_enumeration_failed",
                Some(&detected_build.build),
                Some("cue4parse"),
                Some(&detected_build.paks_dir.to_string_lossy()),
                Some(&reason),
            );
            return Err(reason);
        }

        let cosmetics: Vec<CosmeticItem> = resp.items.iter().map(game_record_to_cosmetic).collect();
        let modelable_with_game_mesh = cosmetics
            .iter()
            .filter(|c| c.modelability == MODELABILITY_MODELABLE && c.mesh_asset_path.is_some())
            .count();
        let non_modelable_count = cosmetics
            .iter()
            .filter(|c| c.modelability == MODELABILITY_NON_MODELABLE)
            .count();

        let (total_enumerated, newly_added) = self
            .db
            .upsert_game_inventory_batch(&cosmetics, &detected_build.build)?;

        // Automatically extract real official 2D preview icons from local `.pak` files for any
        // newly discovered cosmetics that do not yet have an `icon_url` (e.g. day-0 patch items
        // before fortnite-api.com publishes them).
        if let Ok(missing_icons) = self.db.list_cosmetics_missing_icons(400) {
            if !missing_icons.is_empty() {
                let icons_dir = PathBuf::from(&config.usmap_path)
                    .parent()
                    .and_then(|p| p.parent())
                    .map(|p| p.join("icons"))
                    .unwrap_or_else(|| std::env::temp_dir().join("fce_icons"));
                let icon_req = crate::pipeline::cue4parse_bridge::ExportIconsRequest {
                    paks_dir: detected_build.paks_dir.clone(),
                    game_version: detected_build.expected_ue_version.cue4parse_egame(),
                    main_key: config.main_key.clone(),
                    dynamic_keys: config.dynamic_keys.clone(),
                    usmap_path: PathBuf::from(&config.usmap_path),
                    output_dir: icons_dir,
                    items: missing_icons
                        .into_iter()
                        .map(|(id, asset_path)| crate::pipeline::cue4parse_bridge::IconExportItem {
                            id,
                            asset_path,
                        })
                        .collect(),
                };
                if let Ok(icon_resp) = self.backend.export_icons(&icon_req) {
                    if icon_resp.ok && !icon_resp.icons.is_empty() {
                        let _ = self.db.update_cosmetic_local_icons(&icon_resp.icons);
                    }
                }
            }
        }

        self.logger.info(
            "game_inventory_enumerated",
            Some(&detected_build.build),
            Some("game_paks"),
            Some(&detected_build.paks_dir.to_string_lossy()),
            Some(&format!(
                "Enumerated {} cosmetics from game data tables ({} new, {} with game mesh asset, {} non-modelable)",
                total_enumerated, newly_added, modelable_with_game_mesh, non_modelable_count
            )),
        );

        Ok(InventoryEnumerationSummary {
            build: detected_build.build.clone(),
            total_enumerated,
            newly_added,
            modelable_with_game_mesh,
            non_modelable_count,
            enriched_count: 0,
        })
    }

    /// Merges external metadata (display name, season, price, icons) ONLY onto cosmetics
    /// already present from the game inventory, tagging them `metadata_source = "external_enriched"`.
    /// Cosmetics absent from external sources remain visible with `metadata_source = "game_native"`.
    pub fn apply_external_enrichment(
        &self,
        build: &str,
        enrichments: &[ExternalCosmeticEnrichment],
    ) -> Result<usize, String> {
        let updated = self.db.apply_external_metadata_enrichment(enrichments)?;
        self.logger.info(
            "metadata_enrichment_applied",
            Some(build),
            Some("fortnite_api"),
            None,
            Some(&format!(
                "Enriched {} existing game-enumerated cosmetics with external metadata (0 inventory rows created)",
                updated
            )),
        );
        Ok(updated)
    }
}
