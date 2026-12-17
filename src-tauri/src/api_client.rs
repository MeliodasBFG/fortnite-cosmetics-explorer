use crate::models::{
    CosmeticItem, CosmeticVariant, CosmeticVariantOption, ExternalCosmeticEnrichment,
};
use crate::series_classifier::{build_aliases, classify_series};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::time::Duration;

const FORTNITE_API_BR_ES: &str = "https://fortnite-api.com/v2/cosmetics/br?language=es";
const FORTNITE_API_BR_EN: &str = "https://fortnite-api.com/v2/cosmetics/br?language=en";
const FORTNITE_API_NEW_ES: &str = "https://fortnite-api.com/v2/cosmetics/new?language=es";
const OSIRION_COSMETICS_ES: &str = "https://fnapi.osirion.gg/v1/cosmetics?lang=es";

#[derive(Debug, Deserialize)]
struct ApiResponse<T> {
    status: u16,
    data: T,
}

#[derive(Debug, Deserialize)]
struct ApiNewData {
    #[serde(default)]
    build: String,
    #[serde(default)]
    date: String,
    #[serde(default)]
    items: ApiNewItems,
}

#[derive(Debug, Default, Deserialize)]
struct ApiNewItems {
    #[serde(default)]
    br: Vec<ApiCosmeticRaw>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiCosmeticRaw {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(rename = "type", default)]
    cosmetic_type: Option<ApiValueBlock>,
    #[serde(default)]
    rarity: Option<ApiValueBlock>,
    #[serde(default)]
    series: Option<ApiSeriesBlock>,
    #[serde(default)]
    set: Option<ApiSetBlock>,
    #[serde(default)]
    introduction: Option<ApiIntroBlock>,
    #[serde(default)]
    images: Option<ApiImagesBlock>,
    #[serde(default)]
    variants: Option<Vec<ApiVariantBlock>>,
    #[serde(default)]
    showcase_video: Option<String>,
    #[serde(default)]
    meta_tags: Option<Vec<String>>,
    #[serde(default)]
    added: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiValueBlock {
    #[serde(default)]
    value: String,
    #[serde(default)]
    display_value: String,
    #[serde(default)]
    backend_value: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiSeriesBlock {
    #[serde(default)]
    value: String,
    #[serde(default)]
    colors: Vec<String>,
    #[serde(default)]
    backend_value: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiSetBlock {
    #[serde(default)]
    value: Option<String>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    backend_value: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiIntroBlock {
    #[serde(default)]
    chapter: Option<String>,
    #[serde(default)]
    season: Option<String>,
    #[serde(default)]
    text: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiImagesBlock {
    #[serde(default)]
    small_icon: Option<String>,
    #[serde(default)]
    icon: Option<String>,
    #[serde(default)]
    featured: Option<String>,
    #[serde(default)]
    lego: Option<ApiLegoImages>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiLegoImages {
    #[serde(default)]
    small: Option<String>,
    #[serde(default)]
    large: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiVariantBlock {
    #[serde(default)]
    channel: String,
    #[serde(rename = "type", default)]
    variant_type: Option<String>,
    #[serde(default)]
    options: Vec<ApiVariantOption>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiVariantOption {
    #[serde(default)]
    tag: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    image: Option<String>,
}

pub struct FetchedCatalog {
    pub items: Vec<CosmeticItem>,
    pub api_build: String,
    pub api_new_date: String,
    pub new_ids_count: usize,
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .connect_timeout(Duration::from_secs(12))
        .user_agent("FortniteCosmeticsExplorer/1.0 (Windows Desktop)")
        .build()
        .map_err(|e| format!("Error inicializando cliente HTTP: {e}"))
}

/// Consulta ligera del endpoint `/v2/cosmetics/new` para comprobar si hay una build nueva.
pub async fn fetch_latest_api_build() -> Result<(String, String, usize), String> {
    let client = build_http_client()?;
    let resp = client
        .get(FORTNITE_API_NEW_ES)
        .send()
        .await
        .map_err(|e| format!("No se pudo conectar con Fortnite-API: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Fortnite-API respondió con HTTP {}", resp.status()));
    }

    let parsed: ApiResponse<ApiNewData> = resp
        .json()
        .await
        .map_err(|e| format!("Error leyendo respuesta JSON de Fortnite-API (/new): {e}"))?;

    Ok((
        parsed.data.build,
        parsed.data.date,
        parsed.data.items.br.len(),
    ))
}

/// Descarga en paralelo el catálogo en español, el catálogo en inglés (para alias reales)
/// y los cosméticos recién añadidos desde Fortnite-API.
pub async fn fetch_full_cosmetics_catalog() -> Result<FetchedCatalog, String> {
    let client = build_http_client()?;

    let (es_res, en_res, new_res) = tokio::join!(
        client.get(FORTNITE_API_BR_ES).send(),
        client.get(FORTNITE_API_BR_EN).send(),
        client.get(FORTNITE_API_NEW_ES).send()
    );

    let es_resp = es_res.map_err(|e| format!("Error conectando con Fortnite-API (ES): {e}"))?;
    if !es_resp.status().is_success() {
        return Err(format!(
            "Fortnite-API (ES) devolvió HTTP {}",
            es_resp.status()
        ));
    }
    let es_parsed: ApiResponse<Vec<ApiCosmeticRaw>> = es_resp
        .json()
        .await
        .map_err(|e| format!("Error parseando catálogo ES de Fortnite-API: {e}"))?;

    if es_parsed.status != 200 {
        return Err(format!(
            "Fortnite-API devolvió estado interno {}",
            es_parsed.status
        ));
    }

    // Inglés es enriquecimiento opcional (si falla por red intermitente, degradamos con gracia)
    let mut en_map: HashMap<String, (String, Option<String>)> = HashMap::new();
    if let Ok(en_resp) = en_res {
        if en_resp.status().is_success() {
            if let Ok(en_parsed) = en_resp.json::<ApiResponse<Vec<ApiCosmeticRaw>>>().await {
                for raw in en_parsed.data {
                    let set_en = raw.set.and_then(|s| s.value);
                    en_map.insert(raw.id, (raw.name, set_en));
                }
            }
        }
    }

    // Novedades / build actual
    let mut api_build = String::new();
    let mut api_new_date = String::new();
    let mut new_ids: HashSet<String> = HashSet::new();
    if let Ok(new_resp) = new_res {
        if new_resp.status().is_success() {
            if let Ok(new_parsed) = new_resp.json::<ApiResponse<ApiNewData>>().await {
                api_build = new_parsed.data.build;
                api_new_date = new_parsed.data.date;
                for item in new_parsed.data.items.br {
                    new_ids.insert(item.id);
                }
            }
        }
    }

    let mut items = Vec::with_capacity(es_parsed.data.len());
    for raw in es_parsed.data {
        let (name_en, set_en) = en_map
            .get(&raw.id)
            .cloned()
            .unwrap_or_else(|| (raw.name.clone(), None));

        let name_es = if raw.name.trim().is_empty() {
            if !name_en.trim().is_empty() {
                name_en.clone()
            } else {
                raw.id.clone()
            }
        } else {
            raw.name.clone()
        };

        let type_block = raw.cosmetic_type.unwrap_or(ApiValueBlock {
            value: "unknown".to_string(),
            display_value: "Desconocido".to_string(),
            backend_value: String::new(),
        });
        let rarity_block = raw.rarity.unwrap_or(ApiValueBlock {
            value: "common".to_string(),
            display_value: "Común".to_string(),
            backend_value: String::new(),
        });

        let series_backend = raw.series.as_ref().map(|s| s.backend_value.clone());
        let series_display = raw.series.as_ref().map(|s| s.value.clone());
        let series_colors = raw
            .series
            .as_ref()
            .map(|s| s.colors.clone())
            .unwrap_or_default();

        let set_value = raw.set.as_ref().and_then(|s| s.value.clone());
        let set_backend = raw.set.as_ref().and_then(|s| s.backend_value.clone());
        let set_text = raw.set.as_ref().and_then(|s| s.text.clone());

        let classification = classify_series(
            series_backend.as_deref(),
            set_value.as_deref(),
            set_en.as_deref(),
        );

        let aliases_text = build_aliases(
            &raw.id,
            &name_es,
            &name_en,
            set_value.as_deref(),
            set_en.as_deref(),
            classification.category,
        );

        let variants: Vec<CosmeticVariant> = raw
            .variants
            .unwrap_or_default()
            .into_iter()
            .map(|v| CosmeticVariant {
                channel: v.channel,
                variant_type: v.variant_type,
                options: v
                    .options
                    .into_iter()
                    .map(|o| CosmeticVariantOption {
                        tag: o.tag,
                        name: o.name,
                        image: o.image,
                    })
                    .collect(),
            })
            .collect();

        let (icon_url, small_icon_url, featured_url, lego_url) = match raw.images {
            Some(img) => (
                img.icon,
                img.small_icon,
                img.featured,
                img.lego.and_then(|l| l.large.or(l.small)),
            ),
            None => (None, None, None, None),
        };

        let (intro_chapter, intro_season, intro_text) = match raw.introduction {
            Some(intro) => (intro.chapter, intro.season, intro.text),
            None => (None, None, None),
        };

        let is_new = new_ids.contains(&raw.id);

        items.push(CosmeticItem {
            id: raw.id,
            name: name_es,
            name_en,
            description: raw.description.unwrap_or_default(),
            type_value: type_block.value.to_lowercase(),
            type_display: type_block.display_value,
            type_backend: type_block.backend_value,
            rarity_value: rarity_block.value.to_lowercase(),
            rarity_display: rarity_block.display_value,
            series_backend,
            series_display,
            series_category: classification.category.to_string(),
            series_source: classification.source.to_string(),
            series_colors,
            set_value,
            set_backend,
            set_text,
            intro_chapter,
            intro_season,
            intro_text,
            icon_url,
            small_icon_url,
            featured_url,
            lego_url,
            variants,
            showcase_video: raw.showcase_video,
            meta_tags: raw.meta_tags.unwrap_or_default(),
            added_at: raw.added,
            is_new,
            is_favorite: false,
            aliases_text,
            local_asset_path: None,
            local_asset_format: None,
            local_asset_source: None,
            local_asset_validation: None,
            local_asset_quality: None,
            inventory_source: "legacy".to_string(),
            metadata_source: "external_enriched".to_string(),
            game_asset_path: None,
            mesh_asset_path: None,
            modelability: crate::pipeline::game_inventory::classify_modelability(
                &type_block.value.to_lowercase(),
            )
            .to_string(),
            external_price_vbucks: None,
            model_origin: None,
            model_stale: false,
            fallback_reason: None,
        });
    }

    Ok(FetchedCatalog {
        items,
        api_build,
        api_new_date,
        new_ids_count: new_ids.len(),
    })
}

/// Parses external metadata enrichment entries from a `fortnite-api.com/v2/cosmetics/br` JSON response.
/// Strictly used for enriching game-enumerated cosmetics (never as an inventory source).
pub fn parse_enrichment_from_api_json(
    es_json: &str,
    en_json: Option<&str>,
) -> Result<Vec<ExternalCosmeticEnrichment>, String> {
    let es_parsed: ApiResponse<Vec<ApiCosmeticRaw>> = serde_json::from_str(es_json)
        .map_err(|e| format!("failed parsing external enrichment ES JSON: {}", e))?;

    let mut en_map: HashMap<String, (String, Option<String>)> = HashMap::new();
    if let Some(en_raw) = en_json {
        if let Ok(en_parsed) = serde_json::from_str::<ApiResponse<Vec<ApiCosmeticRaw>>>(en_raw) {
            for raw in en_parsed.data {
                let set_en = raw.set.and_then(|s| s.value);
                en_map.insert(raw.id, (raw.name, set_en));
            }
        }
    }

    let mut enrichments = Vec::with_capacity(es_parsed.data.len());
    for raw in es_parsed.data {
        let (name_en, _set_en) = en_map
            .get(&raw.id)
            .cloned()
            .unwrap_or_else(|| (raw.name.clone(), None));

        let variants: Vec<CosmeticVariant> = raw
            .variants
            .unwrap_or_default()
            .into_iter()
            .map(|v| CosmeticVariant {
                channel: v.channel,
                variant_type: v.variant_type,
                options: v
                    .options
                    .into_iter()
                    .map(|o| CosmeticVariantOption {
                        tag: o.tag,
                        name: o.name,
                        image: o.image,
                    })
                    .collect(),
            })
            .collect();

        let (icon_url, small_icon_url, featured_url, lego_url) = match raw.images {
            Some(img) => (
                img.icon,
                img.small_icon,
                img.featured,
                img.lego.and_then(|l| l.large.or(l.small)),
            ),
            None => (None, None, None, None),
        };

        let (intro_chapter, intro_season, intro_text) = match raw.introduction {
            Some(intro) => (intro.chapter, intro.season, intro.text),
            None => (None, None, None),
        };

        let clean_name = |s: &str| -> Option<String> {
            let trimmed = s.trim();
            if trimmed.is_empty()
                || trimmed.eq_ignore_ascii_case("null")
                || trimmed.eq_ignore_ascii_case("tbd")
                || trimmed.eq_ignore_ascii_case("none")
            {
                None
            } else {
                Some(trimmed.to_string())
            }
        };

        enrichments.push(ExternalCosmeticEnrichment {
            id: raw.id,
            name: clean_name(&raw.name),
            name_en: clean_name(&name_en),
            description: raw.description,
            type_display: raw.cosmetic_type.map(|t| t.display_value),
            rarity_display: raw.rarity.map(|r| r.display_value),
            series_backend: raw.series.as_ref().map(|s| s.backend_value.clone()),
            series_display: raw.series.as_ref().map(|s| s.value.clone()),
            series_colors: raw
                .series
                .as_ref()
                .map(|s| s.colors.clone())
                .unwrap_or_default(),
            set_value: raw.set.as_ref().and_then(|s| s.value.clone()),
            set_backend: raw.set.as_ref().and_then(|s| s.backend_value.clone()),
            set_text: raw.set.as_ref().and_then(|s| s.text.clone()),
            intro_chapter,
            intro_season,
            intro_text,
            icon_url,
            small_icon_url,
            featured_url,
            lego_url,
            variants,
            showcase_video: raw.showcase_video,
            meta_tags: raw.meta_tags.unwrap_or_default(),
            added_at: raw.added,
            price_vbucks: None,
        });
    }

    Ok(enrichments)
}

/// Parses external metadata enrichment entries from `https://fnapi.osirion.gg/v1/cosmetics?lang=es`.
/// Used automatically as a Day-0 fallback/supplement when `fortnite-api.com` has not published the latest patch yet.
pub fn parse_enrichment_from_osirion_json(
    es_json: &str,
) -> Result<Vec<ExternalCosmeticEnrichment>, String> {
    #[derive(Debug, Deserialize)]
    struct OsirionResponse {
        #[serde(default)]
        cosmetics: Vec<OsirionCosmeticRaw>,
    }
    #[derive(Debug, Deserialize)]
    struct OsirionCosmeticRaw {
        id: String,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        description: Option<String>,
        #[serde(rename = "type", default)]
        cosmetic_type: Option<OsirionNamed>,
        #[serde(default)]
        rarity: Option<OsirionNamed>,
        #[serde(default)]
        set: Option<OsirionSet>,
        #[serde(default)]
        series: Option<OsirionSeries>,
        #[serde(default)]
        introduction: Option<OsirionIntro>,
        #[serde(rename = "iconUrl", default)]
        icon_url: Option<String>,
        #[serde(rename = "smallIconUrl", default)]
        small_icon_url: Option<String>,
        #[serde(rename = "gameplayTags", default)]
        gameplay_tags: Vec<String>,
    }
    #[derive(Debug, Deserialize)]
    struct OsirionNamed {
        #[serde(default)]
        id: Option<String>,
        #[serde(default)]
        name: Option<String>,
    }
    #[derive(Debug, Deserialize)]
    struct OsirionSet {
        #[serde(default)]
        id: Option<String>,
        #[serde(default)]
        name: Option<String>,
        #[serde(rename = "partOf", default)]
        part_of: Option<String>,
    }
    #[derive(Debug, Deserialize)]
    struct OsirionSeries {
        #[serde(default)]
        id: Option<String>,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        colors: Vec<String>,
    }
    #[derive(Debug, Deserialize)]
    struct OsirionIntro {
        #[serde(default)]
        id: Option<String>,
        #[serde(default)]
        text: Option<String>,
        #[serde(rename = "introducedIn", default)]
        introduced_in: Option<String>,
    }

    let parsed: OsirionResponse = serde_json::from_str(es_json)
        .map_err(|e| format!("failed parsing Osirion ES JSON: {}", e))?;

    let clean_name = |opt: Option<String>| -> Option<String> {
        let s = opt?;
        let t = s.trim();
        if t.is_empty()
            || t.eq_ignore_ascii_case("null")
            || t.eq_ignore_ascii_case("tbd")
            || t.eq_ignore_ascii_case("none")
        {
            None
        } else {
            Some(t.to_string())
        }
    };

    let mut out = Vec::with_capacity(parsed.cosmetics.len());
    for raw in parsed.cosmetics {
        let name = clean_name(raw.name);
        if name.is_none() && raw.description.is_none() && raw.icon_url.is_none() {
            continue;
        }
        let (intro_season, intro_text) = match raw.introduction {
            Some(intro) => (intro.id, intro.introduced_in.or(intro.text)),
            None => (None, None),
        };
        out.push(ExternalCosmeticEnrichment {
            id: raw.id,
            name: name.clone(),
            name_en: name,
            description: raw.description,
            type_display: raw.cosmetic_type.and_then(|t| t.name),
            rarity_display: raw.rarity.and_then(|r| r.name.or(r.id)),
            series_backend: raw.series.as_ref().and_then(|s| s.id.clone()),
            series_display: raw.series.as_ref().and_then(|s| s.name.clone()),
            series_colors: raw
                .series
                .as_ref()
                .map(|s| s.colors.clone())
                .unwrap_or_default(),
            set_value: raw.set.as_ref().and_then(|s| s.name.clone()),
            set_backend: raw.set.as_ref().and_then(|s| s.id.clone()),
            set_text: raw.set.as_ref().and_then(|s| s.part_of.clone()),
            intro_chapter: None,
            intro_season,
            intro_text,
            icon_url: raw.icon_url,
            small_icon_url: raw.small_icon_url,
            featured_url: None,
            lego_url: None,
            variants: Vec::new(),
            showcase_video: None,
            meta_tags: raw.gameplay_tags,
            added_at: None,
            price_vbucks: None,
        });
    }
    Ok(out)
}

/// Fetches optional external metadata enrichment from `fortnite-api.com` and supplements any
/// missing Day-0 patch items (Spanish name, description, rarity, set, season) from `fnapi.osirion.gg`.
/// NEVER used to create cosmetic inventory entries — only enriches existing game-extracted cosmetics.
pub async fn fetch_external_metadata_enrichment(
    api_key: Option<&str>,
    timeout: Duration,
) -> Result<Vec<ExternalCosmeticEnrichment>, String> {
    let client = reqwest::Client::builder()
        .timeout(timeout.max(Duration::from_secs(20)))
        .user_agent("FortniteCosmeticsExplorer/1.1 (MetadataEnrichment)")
        .build()
        .map_err(|e| format!("failed creating enrichment HTTP client: {}", e))?;

    let mut req_es = client.get(FORTNITE_API_BR_ES);
    let mut req_en = client.get(FORTNITE_API_BR_EN);
    if let Some(k) = api_key {
        req_es = req_es.header("Authorization", k);
        req_en = req_en.header("Authorization", k);
    }
    let req_osirion = client.get(OSIRION_COSMETICS_ES);

    let (es_res, en_res, osirion_res) =
        tokio::join!(req_es.send(), req_en.send(), req_osirion.send());

    let mut enrichments: Vec<ExternalCosmeticEnrichment> = Vec::new();
    let mut seen_ids: std::collections::HashSet<String> = std::collections::HashSet::new();

    if let Ok(es_resp) = es_res {
        if es_resp.status().is_success() {
            if let Ok(es_text) = es_resp.text().await {
                let en_text = match en_res {
                    Ok(resp) if resp.status().is_success() => resp.text().await.ok(),
                    _ => None,
                };
                if let Ok(primary) = parse_enrichment_from_api_json(&es_text, en_text.as_deref()) {
                    for item in primary {
                        seen_ids.insert(item.id.to_ascii_lowercase());
                        enrichments.push(item);
                    }
                }
            }
        }
    }

    // Supplement Day-0 / missing items with official Spanish metadata from Osirion
    if let Ok(os_resp) = osirion_res {
        if os_resp.status().is_success() {
            if let Ok(os_text) = os_resp.text().await {
                if let Ok(extra) = parse_enrichment_from_osirion_json(&os_text) {
                    for item in extra {
                        if seen_ids.insert(item.id.to_ascii_lowercase()) {
                            enrichments.push(item);
                        }
                    }
                }
            }
        }
    }

    if enrichments.is_empty() {
        return Err("all external metadata enrichment providers failed (fortnite-api.com + osirion.gg)".to_string());
    }

    Ok(enrichments)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;
    use crate::models::SearchCosmeticsParams;

    #[tokio::test]
    #[ignore = "optional live network integration test"]
    async fn test_live_fortnite_api_sync_and_real_name_queries() {
        let catalog = fetch_full_cosmetics_catalog()
            .await
            .expect("Debe descargar catálogo real desde fortnite-api.com");
        assert!(
            catalog.items.len() > 10_000,
            "Esperados >10,000 cosméticos reales, obtenidos {}",
            catalog.items.len()
        );

        let db = Database::open_in_memory().unwrap();
        let (upserted, added) = db.upsert_cosmetics_batch(&catalog.items).unwrap();
        assert_eq!(upserted, catalog.items.len());
        assert_eq!(added, catalog.items.len());

        // Probar los 6 nombres reales de ejemplo pedidos por el usuario
        for example in ["Spider-Man", "Iron Man", "Batman", "Goku", "Master Chief", "Kratos"] {
            let res = db
                .search_cosmetics(&SearchCosmeticsParams {
                    query: Some(example.to_string()),
                    cosmetic_type: Some("outfit".to_string()),
                    limit: Some(5),
                    ..Default::default()
                })
                .unwrap();
            assert!(
                res.total > 0,
                "La búsqueda real por '{}' debe devolver al menos 1 skin",
                example
            );
            println!(
                "Real-name search '{}' -> {} matches (top: {} [{} | {}])",
                example,
                res.total,
                res.items[0].name,
                res.items[0].id,
                res.items[0].series_category
            );
        }

        let stats = db.get_dashboard_stats(None).unwrap();
        println!("Dashboard stats: total={}, skins={}, emotes={}, backpacks={}, pickaxes={}, accessories={}",
            stats.total_cosmetics, stats.skins_count, stats.emotes_count, stats.backpacks_count, stats.pickaxes_count, stats.accessories_count);
        for s in &stats.series_breakdown {
            println!("  Series '{}' -> {}", s.category, s.count);
        }
        assert!(stats.skins_count > 1000);
        assert!(stats.emotes_count > 500);
    }
}

