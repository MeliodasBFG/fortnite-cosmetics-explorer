use fortnite_cosmetics_explorer_lib::database::Database;
use fortnite_cosmetics_explorer_lib::models::{
    CosmeticItem, CosmeticVariant, CosmeticVariantOption, LocalAsset3D, SearchCosmeticsParams,
};
use fortnite_cosmetics_explorer_lib::series_classifier::{build_aliases, classify_series};
use serde_json::{json, Value};
use std::path::PathBuf;

/// Normalized representation of a cosmetic record excluding volatile timestamps and
/// model-origin metadata (which is allowed to change from external to game-extracted).
fn normalize_cosmetic_for_golden(item: &CosmeticItem) -> Value {
    json!({
        "id": item.id,
        "name": item.name,
        "nameEn": item.name_en,
        "description": item.description,
        "typeValue": item.type_value,
        "typeDisplay": item.type_display,
        "typeBackend": item.type_backend,
        "rarityValue": item.rarity_value,
        "rarityDisplay": item.rarity_display,
        "seriesBackend": item.series_backend,
        "seriesDisplay": item.series_display,
        "seriesCategory": item.series_category,
        "seriesSource": item.series_source,
        "seriesColors": item.series_colors,
        "setValue": item.set_value,
        "setBackend": item.set_backend,
        "setText": item.set_text,
        "introChapter": item.intro_chapter,
        "introSeason": item.intro_season,
        "introText": item.intro_text,
        "iconUrl": item.icon_url,
        "smallIconUrl": item.small_icon_url,
        "featuredUrl": item.featured_url,
        "legoUrl": item.lego_url,
        "variants": item.variants,
        "showcaseVideo": item.showcase_video,
        "metaTags": item.meta_tags,
        "addedAt": item.added_at,
        "isNew": item.is_new,
        "isFavorite": item.is_favorite,
        "aliasesText": item.aliases_text,
    })
}

fn build_canonical_head_cosmetics() -> Vec<CosmeticItem> {
    let specs: Vec<(&str, &str, &str, &str, &str, &str, &str, Option<&str>, Option<&str>, Option<&str>)> = vec![
        (
            "CID_A_298_Athena_Commando_M_ParallelComic",
            "Spider-Man",
            "Spider-Man",
            "outfit",
            "Traje",
            "AthenaCharacter",
            "marvel",
            Some("MarvelSeries"),
            Some("Spider-Man"),
            Some("Spider-Man"),
        ),
        (
            "CID_A_406_Athena_Commando_M_Stamina",
            "Son Goku",
            "Son Goku",
            "outfit",
            "Traje",
            "AthenaCharacter",
            "legendary",
            None,
            Some("Dragon Ball"),
            Some("Dragon Ball"),
        ),
        (
            "EID_BoogieDown",
            "Boogie Down",
            "Boogie Down",
            "emote",
            "Gesto",
            "AthenaDance",
            "epic",
            None,
            None,
            None,
        ),
        (
            "Pickaxe_ID_015_Brite",
            "Pico arcoíris",
            "Rainbow Smash",
            "pickaxe",
            "Pico",
            "AthenaPickaxe",
            "epic",
            None,
            Some("Sunshine & Rainbows"),
            Some("Sunshine & Rainbows"),
        ),
        (
            "BID_001_BlueSquire",
            "Escudo escudero",
            "Squire Shield",
            "backpack",
            "Accesorio mochilero",
            "AthenaBackpack",
            "rare",
            None,
            Some("Fort Knights"),
            Some("Fort Knights"),
        ),
        (
            "SPID_001_GG",
            "GG",
            "GG",
            "spray",
            "Grafiti",
            "AthenaSpray",
            "uncommon",
            None,
            None,
            None,
        ),
    ];

    specs
        .into_iter()
        .map(
            |(id, name_es, name_en, tv, td, tb, rv, sb, set_es, set_en)| {
                let cls = classify_series(sb, set_es, set_en);
                let aliases = build_aliases(id, name_es, name_en, set_es, set_en, cls.category);
                let variants = if id.starts_with("CID_A_298") {
                    vec![CosmeticVariant {
                        channel: "Material".to_string(),
                        variant_type: Some("STYLE".to_string()),
                        options: vec![
                            CosmeticVariantOption {
                                tag: "Mat1".to_string(),
                                name: Some("Symbiote Suit".to_string()),
                                image: None,
                            },
                            CosmeticVariantOption {
                                tag: "Mat2".to_string(),
                                name: Some("Future Foundation".to_string()),
                                image: None,
                            },
                        ],
                    }]
                } else {
                    vec![]
                };

                CosmeticItem {
                    id: id.to_string(),
                    name: name_es.to_string(),
                    name_en: name_en.to_string(),
                    description: format!("Canonical fixture description for {}", name_en),
                    type_value: tv.to_string(),
                    type_display: td.to_string(),
                    type_backend: tb.to_string(),
                    rarity_value: rv.to_string(),
                    rarity_display: rv.to_string(),
                    series_backend: sb.map(str::to_string),
                    series_display: sb.map(str::to_string),
                    series_category: cls.category.to_string(),
                    series_source: cls.source.to_string(),
                    series_colors: vec![],
                    set_value: set_es.map(str::to_string),
                    set_backend: set_en.map(|s| s.replace(' ', "")),
                    set_text: set_es.map(|s| format!("Part of the {} set.", s)),
                    intro_chapter: Some("3".to_string()),
                    intro_season: Some("1".to_string()),
                    intro_text: Some("Chapter 3, Season 1".to_string()),
                    icon_url: None,
                    small_icon_url: None,
                    featured_url: None,
                    lego_url: None,
                    variants,
                    showcase_video: None,
                    meta_tags: vec!["Cosmetics.Source.BattlePass".to_string()],
                    added_at: Some("2025-01-01T00:00:00Z".to_string()),
                    is_new: id == "CID_A_406_Athena_Commando_M_Stamina",
                    is_favorite: false,
                    aliases_text: aliases,
                    ..Default::default()
                }
            },
        )
        .collect()
}

fn produce_normalized_snapshot() -> Value {
    let temp_dir = std::env::temp_dir().join(format!("fce_golden_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let db_path = temp_dir.join("golden.db");
    let dummy_glb = temp_dir.join("spiderman_fixture.glb");
    std::fs::write(&dummy_glb, b"glTF-golden-fixture").unwrap();

    let db = Database::open(&db_path).expect("open golden sqlite db");
    let items = build_canonical_head_cosmetics();
    let (upserted, newly_added) = db.upsert_cosmetics_batch(&items).expect("upsert batch");

    let _ = db.upsert_local_asset(&LocalAsset3D {
        id: "golden-asset-1".to_string(),
        file_path: dummy_glb.to_string_lossy().to_string(),
        file_name: "spiderman_fixture.glb".to_string(),
        format: "glb".to_string(),
        asset_kind: "skin_model".to_string(),
        linked_cosmetic_id: Some("CID_A_298_Athena_Commando_M_ParallelComic".to_string()),
        linked_cosmetic_name: None,
        display_name: "Spider-Man".to_string(),
        file_size: 19,
        file_hash: "deadbeef".to_string(),
        skeleton_profile: "UE Mannequin".to_string(),
        textures: vec!["BaseColor".to_string()],
        resource_source: "imported_user".to_string(),
        quality_tier: "external_verified_license".to_string(),
        provider_name: "Fixture".to_string(),
        author_name: "Fixture".to_string(),
        license_name: "MIT".to_string(),
        license_url: None,
        source_page_url: None,
        compatibility_score: 100,
        validation_status: "valid".to_string(),
        validation_message: "ok".to_string(),
        animation_clips_count: 0,
        mesh_count: 1,
        clip_name: None,
        added_at: "2025-01-01T00:00:00Z".to_string(),
    });

    let all = db
        .search_cosmetics(&SearchCosmeticsParams {
            sort_by: Some("name_asc".to_string()),
            limit: Some(100),
            ..Default::default()
        })
        .expect("search all");

    let spider_query = db
        .search_cosmetics(&SearchCosmeticsParams {
            query: Some("spiderman".to_string()),
            ..Default::default()
        })
        .expect("search spiderman");

    let goku_query = db
        .search_cosmetics(&SearchCosmeticsParams {
            query: Some("goku".to_string()),
            ..Default::default()
        })
        .expect("search goku");

    let stats = db
        .get_dashboard_stats(Some("++Fortnite+Release-44.00-CL-61384392-Windows".to_string()))
        .expect("dashboard stats");

    let _ = std::fs::remove_dir_all(&temp_dir);

    json!({
        "schemaVersion": 1,
        "upserted": upserted,
        "newlyAdded": newly_added,
        "allTotal": all.total,
        "allItems": all.items.iter().map(normalize_cosmetic_for_golden).collect::<Vec<_>>(),
        "spiderSearchIds": spider_query.items.iter().map(|i| i.id.clone()).collect::<Vec<_>>(),
        "gokuSearchIds": goku_query.items.iter().map(|i| i.id.clone()).collect::<Vec<_>>(),
        "stats": {
            "totalCosmetics": stats.total_cosmetics,
            "skinsCount": stats.skins_count,
            "emotesCount": stats.emotes_count,
            "backpacksCount": stats.backpacks_count,
            "pickaxesCount": stats.pickaxes_count,
            "accessoriesCount": stats.accessories_count,
            "newCosmeticsCount": stats.new_cosmetics_count,
            "seriesBreakdown": stats.series_breakdown,
        }
    })
}

fn golden_fixture_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("golden_master_head.json")
}

#[test]
fn golden_master_parser_output_matches_head_normalized() {
    let fixture_path = golden_fixture_path();
    let current = produce_normalized_snapshot();

    if std::env::var("CAPTURE_GOLDEN_MASTER").ok().as_deref() == Some("1") {
        if let Some(parent) = fixture_path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        let pretty = serde_json::to_string_pretty(&current).unwrap();
        std::fs::write(&fixture_path, pretty).unwrap();
        return;
    }

    let expected_raw = std::fs::read_to_string(&fixture_path).expect(
        "golden_master_head.json must exist (captured from HEAD before pipeline integration)",
    );
    let expected: Value = serde_json::from_str(&expected_raw).expect("valid golden JSON");
    assert_eq!(
        current, expected,
        "Normalized parser/database output drifted from HEAD Golden Master"
    );
}

#[test]
fn golden_master_game_vs_external_differs_only_in_model_origin() {
    let fixture_path = golden_fixture_path();
    let expected_raw = std::fs::read_to_string(&fixture_path).expect("golden_master_head.json");
    let expected: Value = serde_json::from_str(&expected_raw).expect("valid golden JSON");

    // Run canonical items with game_extracted model instead of external_verified_license
    let temp_dir = std::env::temp_dir().join(format!("fce_golden_game_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let db_path = temp_dir.join("golden_game.db");
    let game_gltf = temp_dir.join("spiderman_game.gltf");
    std::fs::write(&game_gltf, b"{}").unwrap();

    let db = Database::open(&db_path).unwrap();
    let items = build_canonical_head_cosmetics();
    db.upsert_cosmetics_batch(&items).unwrap();
    db.upsert_local_asset(&LocalAsset3D {
        id: "game-asset-1".to_string(),
        file_path: game_gltf.to_string_lossy().to_string(),
        file_name: "spiderman_game.gltf".to_string(),
        format: "gltf".to_string(),
        asset_kind: "skin_model".to_string(),
        linked_cosmetic_id: Some("CID_A_298_Athena_Commando_M_ParallelComic".to_string()),
        linked_cosmetic_name: None,
        display_name: "Spider-Man (Game Build 44.00)".to_string(),
        file_size: 2,
        file_hash: "game:44.00:/Game/Meshes/SpiderMan".to_string(),
        skeleton_profile: "UE Mannequin".to_string(),
        textures: vec!["BaseColor".to_string()],
        resource_source: "game_extracted".to_string(),
        quality_tier: "game_extracted".to_string(),
        provider_name: "Fortnite Game Paks (44.00)".to_string(),
        author_name: "Epic Games".to_string(),
        license_name: "Local Game Extraction".to_string(),
        license_url: None,
        source_page_url: None,
        compatibility_score: 100,
        validation_status: "valid".to_string(),
        validation_message: "ok".to_string(),
        animation_clips_count: 0,
        mesh_count: 1,
        clip_name: None,
        added_at: "2025-01-01T00:00:00Z".to_string(),
    })
    .unwrap();
    db.update_cosmetic_model_resolution(
        "CID_A_298_Athena_Commando_M_ParallelComic",
        "game_asset",
        false,
        None,
    )
    .unwrap();

    let all = db
        .search_cosmetics(&SearchCosmeticsParams {
            sort_by: Some("name_asc".to_string()),
            limit: Some(100),
            ..Default::default()
        })
        .unwrap();

    let spider = all
        .items
        .iter()
        .find(|i| i.id == "CID_A_298_Athena_Commando_M_ParallelComic")
        .unwrap();
    assert_eq!(spider.model_origin.as_deref(), Some("game_asset"));
    assert_eq!(spider.local_asset_source.as_deref(), Some("game_extracted"));

    let normalized_items: Vec<Value> = all.items.iter().map(normalize_cosmetic_for_golden).collect();
    assert_eq!(
        Value::Array(normalized_items),
        expected["allItems"],
        "All non-model-origin fields must match HEAD Golden Master identically"
    );

    let _ = std::fs::remove_dir_all(&temp_dir);
}
