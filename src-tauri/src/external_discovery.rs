use crate::database::Database;
use crate::models::*;
use chrono::Utc;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const QUALITY_ORIGINAL: &str = "original_authorized";
pub const QUALITY_EXTERNAL_VERIFIED: &str = "external_verified_license";
pub const QUALITY_EXTERNAL_RECREATION: &str = "external_recreation_authorized";
pub const QUALITY_ALT_ANIMATION: &str = "alternative_animation";
pub const QUALITY_DEMO: &str = "demo";
pub const QUALITY_PENDING: &str = "pending";

/// Hosts explícitamente permitidos para descarga directa automatizada
/// (exclusivamente repositorios públicos abiertos con licencias MIT / CC0 / CC-BY 4.0).
/// NUNCA descarga contenido de páginas que prohíben la descarga automatizada (como Sketchfab o Fab).
const ALLOWED_DIRECT_DOWNLOAD_PREFIXES: &[&str] = &[
    "https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/",
    "https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/",
];

pub fn is_allowed_direct_download(url: &str) -> bool {
    ALLOWED_DIRECT_DOWNLOAD_PREFIXES
        .iter()
        .any(|prefix| url.starts_with(prefix))
}

#[derive(Debug, Clone)]
struct OpenCatalogEntry {
    file_name: &'static str,
    title: &'static str,
    asset_kind: &'static str, // "skin_model" | "emote_animation"
    provider: &'static str,
    author: &'static str,
    license_name: &'static str,
    license_url: &'static str,
    source_url: &'static str,
    download_url: &'static str,
    skeleton_profile: &'static str,
    compatibility_score: u8,
    quality_tier: &'static str,
    clip_name: Option<&'static str>,
    keywords: &'static [&'static str],
    style_summary: &'static str,
}

const OPEN_VERIFIED_DIRECT_ASSETS: &[OpenCatalogEntry] = &[
    OpenCatalogEntry {
        file_name: "Soldier_MIT_Mixamo.glb",
        title: "Soldier — Personaje Táctico PBR (Mixamo Rig)",
        asset_kind: "skin_model",
        provider: "Three.js Official Examples (Open License)",
        author: "Three.js / Mixamo Sample",
        license_name: "MIT License",
        license_url: "https://github.com/mrdoob/three.js/blob/dev/LICENSE",
        source_url: "https://github.com/mrdoob/three.js/blob/dev/examples/models/gltf/Soldier.glb",
        download_url: "https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/Soldier.glb",
        skeleton_profile: "Mixamo",
        compatibility_score: 100,
        quality_tier: QUALITY_EXTERNAL_VERIFIED,
        clip_name: Some("Idle"),
        keywords: &[
            "soldier", "soldado", "trooper", "commando", "tactical", "tactico", "military",
            "militar", "agent", "agente", "combat", "combate", "spartan", "chief", "jefe",
            "guard", "armored", "ranger", "recon", "sniper", "mercenary",
        ],
        style_summary: "Personaje humanoide táctico con casco, armadura, texturas PBR y esqueleto Mixamo 100% compatible.",
    },
    OpenCatalogEntry {
        file_name: "Michelle_MIT_Samba_Character.glb",
        title: "Michelle — Personaje Urbano PBR (Mixamo Rig)",
        asset_kind: "skin_model",
        provider: "Three.js Official Examples (Open License)",
        author: "Three.js / Mixamo Sample",
        license_name: "MIT License",
        license_url: "https://github.com/mrdoob/three.js/blob/dev/LICENSE",
        source_url: "https://github.com/mrdoob/three.js/blob/dev/examples/models/gltf/Michelle.glb",
        download_url: "https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/Michelle.glb",
        skeleton_profile: "Mixamo",
        compatibility_score: 100,
        quality_tier: QUALITY_EXTERNAL_VERIFIED,
        clip_name: Some("Samba Dancing"),
        keywords: &[
            "street", "urban", "urbano", "casual", "dancer", "bailarina", "icon", "idol",
            "music", "musica", "pop", "party", "fiesta", "female", "chica", "summer", "verano",
        ],
        style_summary: "Personaje estilizado con vestimenta urbana, cabello, texturas PBR y rig Mixamo completo.",
    },
    OpenCatalogEntry {
        file_name: "Michelle_MIT_Samba_Dance.glb",
        title: "Samba Dancing — Animación de Baile Completa (Mixamo)",
        asset_kind: "emote_animation",
        provider: "Three.js Official Examples (Open License)",
        author: "Three.js / Mixamo Sample",
        license_name: "MIT License",
        license_url: "https://github.com/mrdoob/three.js/blob/dev/LICENSE",
        source_url: "https://github.com/mrdoob/three.js/blob/dev/examples/models/gltf/Michelle.glb",
        download_url: "https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/Michelle.glb",
        skeleton_profile: "Mixamo",
        compatibility_score: 100,
        quality_tier: QUALITY_ALT_ANIMATION,
        clip_name: Some("Samba Dancing"),
        keywords: &[
            "samba", "dance", "baile", "groove", "ritmo", "party", "fiesta", "boogie",
            "shuffle", "salsa", "latin", "disco", "funk", "vibe", "music", "icon",
        ],
        style_summary: "Animación de baile cuerpo completo sobre esqueleto Mixamo (alternativa externa licenciada, no coreografía original de Fortnite).",
    },
    OpenCatalogEntry {
        file_name: "RobotExpressive_CC0.glb",
        title: "Robot Expressive — Mecha / Androide Estilizado (CC0)",
        asset_kind: "skin_model",
        provider: "Three.js / Tomás Laulhé (CC0)",
        author: "Tomás Laulhé",
        license_name: "CC0 1.0 (Dominio Público)",
        license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
        source_url: "https://github.com/mrdoob/three.js/tree/dev/examples/models/gltf/RobotExpressive",
        download_url: "https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/RobotExpressive/RobotExpressive.glb",
        skeleton_profile: "Humanoid Estándar",
        compatibility_score: 90,
        quality_tier: QUALITY_EXTERNAL_VERIFIED,
        clip_name: Some("Idle"),
        keywords: &[
            "robot", "mech", "mecha", "cyber", "android", "androide", "bot", "tech",
            "iron", "machine", "maquina", "future", "futuro", "sci-fi", "neon", "metal",
        ],
        style_summary: "Robot estilizado con materiales PBR metálicos y licencia CC0 de dominio público.",
    },
    OpenCatalogEntry {
        file_name: "RobotExpressive_CC0_Dance.glb",
        title: "Robot Dance / Wave / Jump — Pack de Animación (CC0)",
        asset_kind: "emote_animation",
        provider: "Three.js / Tomás Laulhé (CC0)",
        author: "Tomás Laulhé",
        license_name: "CC0 1.0 (Dominio Público)",
        license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
        source_url: "https://github.com/mrdoob/three.js/tree/dev/examples/models/gltf/RobotExpressive",
        download_url: "https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/RobotExpressive/RobotExpressive.glb",
        skeleton_profile: "Humanoid Estándar",
        compatibility_score: 85,
        quality_tier: QUALITY_ALT_ANIMATION,
        clip_name: Some("Dance"),
        keywords: &[
            "robot", "robo", "cyber", "wave", "saludo", "jump", "salto", "tech", "electro",
            "bionic", "mech", "dance", "baile",
        ],
        style_summary: "Animación de baile estilizado CC0 con clips Dance, Wave, Jump y ThumbsUp.",
    },
    OpenCatalogEntry {
        file_name: "Xbot_MIT_SciFi.glb",
        title: "Xbot — Traje Futurista / Sci-Fi (Mixamo Rig)",
        asset_kind: "skin_model",
        provider: "Three.js Official Examples (Open License)",
        author: "Three.js / Mixamo Sample",
        license_name: "MIT License",
        license_url: "https://github.com/mrdoob/three.js/blob/dev/LICENSE",
        source_url: "https://github.com/mrdoob/three.js/blob/dev/examples/models/gltf/Xbot.glb",
        download_url: "https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/Xbot.glb",
        skeleton_profile: "Mixamo",
        compatibility_score: 100,
        quality_tier: QUALITY_EXTERNAL_VERIFIED,
        clip_name: Some("idle"),
        keywords: &[
            "cyber", "sci-fi", "space", "espacio", "galaxy", "galaxia", "futuristic", "armor",
            "armadura", "hero", "heroe", "spider", "batman", "marvel", "star wars", "zero",
        ],
        style_summary: "Personaje futurista articulado con 65 huesos Mixamo y materiales PBR listos para retargeting.",
    },
    OpenCatalogEntry {
        file_name: "CesiumMan_CCBY4.glb",
        title: "CesiumMan — Técnico / Explorador Espacial (CC-BY 4.0)",
        asset_kind: "skin_model",
        provider: "Khronos Group glTF-Sample-Assets",
        author: "Cesium / Khronos Group",
        license_name: "CC Attribution 4.0 (CC-BY 4.0)",
        license_url: "https://creativecommons.org/licenses/by/4.0/",
        source_url: "https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CesiumMan",
        download_url: "https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/CesiumMan/glTF-Binary/CesiumMan.glb",
        skeleton_profile: "Humanoid Estándar",
        compatibility_score: 80,
        quality_tier: QUALITY_EXTERNAL_VERIFIED,
        clip_name: None,
        keywords: &[
            "astronaut", "astronauta", "space", "espacio", "explorer", "explorador",
            "scientist", "cientifico", "pilot", "piloto", "voyager", "tech",
        ],
        style_summary: "Modelo oficial de referencia Khronos glTF 2.0 con textura y esqueleto humanoide.",
    },
];

struct CuratedExternalPack {
    title: &'static str,
    provider: &'static str,
    author: &'static str,
    asset_kind: &'static str,
    license_name: &'static str,
    license_verified: bool,
    license_url: &'static str,
    source_url: &'static str,
    skeleton_compatibility: &'static str,
    compatibility_score: u8,
    keywords: &'static [&'static str],
    description: &'static str,
}

const CURATED_CC0_PACKS: &[CuratedExternalPack] = &[
    CuratedExternalPack {
        title: "Quaternius — Universal Animation Library (120+ animaciones CC0)",
        provider: "Quaternius",
        author: "Quaternius",
        asset_kind: "emote_animation",
        license_name: "CC0 1.0 (Dominio Público)",
        license_verified: true,
        license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
        source_url: "https://quaternius.com/packs/universalanimationlibrary.html",
        skeleton_compatibility: "Humanoid Estándar / Mixamo (Compatible)",
        compatibility_score: 95,
        keywords: &["dance", "baile", "emote", "gesto", "wave", "jump", "victory", "combat", "salute"],
        description: "Biblioteca oficial CC0 en GLB/FBX con más de 120 animaciones humanas listas para importar.",
    },
    CuratedExternalPack {
        title: "Quaternius — Ultimate Modular Characters (Personajes CC0)",
        provider: "Quaternius",
        author: "Quaternius",
        asset_kind: "skin_model",
        license_name: "CC0 1.0 (Dominio Público)",
        license_verified: true,
        license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
        source_url: "https://quaternius.com/packs/ultimatemodularcharacters.html",
        skeleton_compatibility: "Humanoid Estándar / Mixamo (Compatible)",
        compatibility_score: 95,
        keywords: &["hero", "knight", "caballero", "soldier", "casual", "street", "urban", "fantasy", "pirate", "warrior"],
        description: "Pack oficial CC0 de personajes modulares estilizados en GLB/FBX con vestimenta, cabello y accesorios.",
    },
    CuratedExternalPack {
        title: "Quaternius — Cyberpunk & Sci-Fi Characters Pack (CC0)",
        provider: "Quaternius",
        author: "Quaternius",
        asset_kind: "skin_model",
        license_name: "CC0 1.0 (Dominio Público)",
        license_verified: true,
        license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
        source_url: "https://quaternius.com/packs/modularscificharacters.html",
        skeleton_compatibility: "Humanoid Estándar / Mixamo (Compatible)",
        compatibility_score: 95,
        keywords: &["cyber", "sci-fi", "robot", "mech", "space", "astronaut", "neon", "future", "star wars", "marvel"],
        description: "Personajes futuristas y cyberpunk con armadura, rig humanoide y materiales PBR en GLB/FBX.",
    },
    CuratedExternalPack {
        title: "Kenney — Blocky & Animated Characters Pack (CC0)",
        provider: "Kenney",
        author: "Kenney.nl",
        asset_kind: "skin_model",
        license_name: "CC0 1.0 (Dominio Público)",
        license_verified: true,
        license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
        source_url: "https://kenney.nl/assets/animated-characters-1",
        skeleton_compatibility: "Humanoid Estándar (Compatible)",
        compatibility_score: 90,
        keywords: &["stylized", "cartoon", "casual", "survivor", "soldier", "robot", "adventurer", "character"],
        description: "Personajes estilizados riggeados con texturas limpias y animaciones en FBX/GLB bajo dominio público CC0.",
    },
    CuratedExternalPack {
        title: "Kenney — Animated Characters (Animations Pack CC0)",
        provider: "Kenney",
        author: "Kenney.nl",
        asset_kind: "emote_animation",
        license_name: "CC0 1.0 (Dominio Público)",
        license_verified: true,
        license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
        source_url: "https://kenney.nl/assets/animated-characters-2",
        skeleton_compatibility: "Humanoid Estándar (Compatible)",
        compatibility_score: 90,
        keywords: &["emote", "dance", "baile", "wave", "cheer", "celebrate", "idle", "jump"],
        description: "Animaciones humanas estilizadas en FBX/GLB con licencia CC0.",
    },
];

pub struct VisualProfile {
    pub query_terms: String,
    pub trait_tokens: Vec<String>,
    pub archetype_label: String,
}

/// Extrae características visuales (estilo, vestimenta, temática, proporciones y colores)
/// de los metadatos del cosmético para buscar alternativas externas de alta afinidad visual.
pub fn extract_visual_profile(cosmetic: &CosmeticItem) -> VisualProfile {
    let raw = format!(
        "{} {} {} {} {} {}",
        cosmetic.name,
        cosmetic.name_en,
        cosmetic.description,
        cosmetic.set_value.as_deref().unwrap_or(""),
        cosmetic.series_category,
        cosmetic.meta_tags.join(" ")
    )
    .to_lowercase();

    let mut tokens: Vec<String> = Vec::new();
    let archetype_rules: &[(&[&str], &str, &str)] = &[
        (&["soldier", "soldado", "commando", "trooper", "tactical", "military", "halo", "chief", "spartan", "agent", "stealth"], "tactical military soldier", "Estilo táctico / militar"),
        (&["cyber", "robot", "mech", "iron", "android", "neon", "tech", "futur", "synth"], "cyberpunk armored sci-fi", "Estilo futurista / cyberpunk / mecha"),
        (&["knight", "caballero", "medieval", "warrior", "guerrero", "kratos", "sparta", "samurai", "ninja", "shinobi"], "stylized fantasy warrior knight", "Estilo guerrero / medieval / artes marciales"),
        (&["space", "espacio", "galaxy", "astronaut", "star wars", "jedi", "sith", "cosmic", "voyager"], "sci-fi space explorer armor", "Estilo espacial / ciencia ficción"),
        (&["spider", "batman", "hero", "heroe", "marvel", "dc", "super", "mask", "cape"], "stylized superhero character", "Estilo superhéroe / cómic"),
        (&["dragon ball", "goku", "naruto", "anime", "manga", "cel"], "anime stylized martial character", "Estilo anime estilizado"),
        (&["pirate", "pirata", "kraken", "corsair"], "stylized pirate adventurer", "Estilo aventurero / pirata"),
        (&["samba", "dance", "baile", "groove", "boogie", "disco", "shuffle", "party", "fiesta", "music", "icon"], "dance animation stylized", "Estilo baile rítmico / musical"),
    ];

    let mut chosen_query = if cosmetic.type_value == "emote" {
        "stylized humanoid dance animation".to_string()
    } else {
        "stylized game character rigged".to_string()
    };
    let mut archetype_label = if cosmetic.type_value == "emote" {
        "Animación estilizada general".to_string()
    } else {
        "Personaje estilizado general".to_string()
    };

    for (needles, query, label) in archetype_rules {
        for &n in *needles {
            if raw.contains(n) {
                tokens.push(n.to_string());
                chosen_query = (*query).to_string();
                archetype_label = (*label).to_string();
                break;
            }
        }
    }

    // Añadir palabras significativas del nombre en inglés
    for word in cosmetic
        .name_en
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 4)
    {
        let lw = word.to_lowercase();
        if !tokens.contains(&lw) {
            tokens.push(lw);
        }
    }

    VisualProfile {
        query_terms: chosen_query,
        trait_tokens: tokens,
        archetype_label,
    }
}

fn score_keywords(profile: &VisualProfile, keywords: &[&str]) -> u8 {
    let mut hits = 0usize;
    for k in keywords {
        if profile
            .trait_tokens
            .iter()
            .any(|t| t.contains(k) || k.contains(t.as_str()))
            || profile.query_terms.contains(k)
        {
            hits += 1;
        }
    }
    (52 + (hits.min(4) * 11)) as u8
}

// --- Sketchfab Public Search API v3 ---

#[derive(Debug, Deserialize)]
struct SketchfabSearchResp {
    #[serde(default)]
    results: Vec<SketchfabModel>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SketchfabModel {
    #[serde(default)]
    uid: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    viewer_url: String,
    #[serde(default)]
    animation_count: usize,
    #[serde(default)]
    face_count: usize,
    #[serde(default)]
    user: Option<SketchfabUser>,
    #[serde(default)]
    license: Option<SketchfabLicense>,
    #[serde(default)]
    thumbnails: Option<SketchfabThumbnails>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SketchfabUser {
    #[serde(default)]
    display_name: String,
}

#[derive(Debug, Deserialize)]
struct SketchfabLicense {
    #[serde(default)]
    slug: Option<String>,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SketchfabThumbnails {
    #[serde(default)]
    images: Vec<SketchfabThumbImage>,
}

#[derive(Debug, Deserialize)]
struct SketchfabThumbImage {
    #[serde(default)]
    url: String,
    #[serde(default)]
    width: u32,
}

pub fn classify_sketchfab_license(slug: Option<&str>, label: Option<&str>) -> (bool, String) {
    let s = slug.unwrap_or("").to_lowercase();
    let l = label.unwrap_or("").to_lowercase();
    if s == "cc0" || l.contains("cc0") || l.contains("public domain") {
        return (true, "CC0 (Dominio Público)".to_string());
    }
    if s == "by" || (l.contains("attribution") && !l.contains("noncommercial") && !l.contains("noderivatives")) {
        return (true, "CC Attribution (CC-BY)".to_string());
    }
    if s == "by-sa" || (l.contains("sharealike") && !l.contains("noncommercial")) {
        return (true, "CC Attribution-ShareAlike (CC-BY-SA)".to_string());
    }
    let display = label
        .filter(|x| !x.trim().is_empty())
        .unwrap_or("Revisar licencia manualmente")
        .to_string();
    (false, display)
}

async fn query_sketchfab_public_api(
    cosmetic: &CosmeticItem,
    profile: &VisualProfile,
    asset_kind: &str,
) -> Vec<ExternalCandidate> {
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .connect_timeout(Duration::from_secs(5))
        .user_agent("FortniteCosmeticsExplorer/1.1 (Licensed 3D Discovery)")
        .build()
    {
        Ok(c) => c,
        Err(_) => return vec![],
    };

    let encoded_q: String = profile
        .query_terms
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '+' })
        .collect();
    let animated_flag = if asset_kind == "emote_animation" {
        "&animated=true"
    } else {
        "&rigged=true"
    };
    let url = format!(
        "https://api.sketchfab.com/v3/search?type=models&q={}&downloadable=true{}&count=5",
        encoded_q, animated_flag
    );

    let resp = match client.get(&url).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return vec![],
    };
    let parsed: SketchfabSearchResp = match resp.json().await {
        Ok(p) => p,
        Err(_) => return vec![],
    };

    let now = Utc::now().to_rfc3339();
    let mut out = Vec::new();

    for m in parsed.results {
        if m.viewer_url.is_empty() || m.name.is_empty() {
            continue;
        }
        let (lic_verified, lic_label) = match &m.license {
            Some(l) => classify_sketchfab_license(l.slug.as_deref(), l.label.as_deref()),
            None => (false, "Licencia no especificada (revisar)".to_string()),
        };

        let thumb = m
            .thumbnails
            .as_ref()
            .and_then(|t| {
                t.images
                    .iter()
                    .min_by_key(|img| (img.width as i32 - 360).abs())
                    .map(|img| img.url.clone())
            });

        let quality_tier = if asset_kind == "emote_animation" {
            QUALITY_ALT_ANIMATION
        } else if lic_verified {
            QUALITY_EXTERNAL_VERIFIED
        } else {
            QUALITY_EXTERNAL_RECREATION
        };

        let mut reasons = vec![
            format!("Afinidad temática: {}", profile.archetype_label),
            format!("Polígonos: {} caras", m.face_count),
        ];
        if m.animation_count > 0 {
            reasons.push(format!("Contiene {} clip(s) de animación", m.animation_count));
        }
        if lic_verified {
            reasons.push(format!("Licencia permisiva verificada ({})", lic_label));
        } else {
            reasons.push("Requiere aprobación manual de licencia en Sketchfab".to_string());
        }

        let visual_score = if m.face_count >= 5000 && m.face_count <= 80000 {
            82
        } else {
            70
        };
        let compat_score = if m.animation_count > 0 { 85 } else { 75 };

        out.push(ExternalCandidate {
            id: format!("sf-{}-{}", cosmetic.id, m.uid),
            cosmetic_id: cosmetic.id.clone(),
            cosmetic_name: cosmetic.name.clone(),
            cosmetic_type: cosmetic.type_value.clone(),
            asset_kind: asset_kind.to_string(),
            title: m.name,
            provider: "Sketchfab".to_string(),
            author: m
                .user
                .map(|u| u.display_name)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Creador en Sketchfab".to_string()),
            license_name: lic_label,
            license_verified: lic_verified,
            license_url: m.license.and_then(|l| l.url),
            source_url: m.viewer_url,
            // Sketchfab requiere descarga autorizada por el usuario en su página oficial (nunca scraping)
            download_url: None,
            thumbnail_url: thumb,
            format: "gltf".to_string(),
            quality_tier: quality_tier.to_string(),
            visual_match_score: visual_score,
            skeleton_compatibility: if m.animation_count > 0 {
                "Animado / Riggeado (verificar al importar)".to_string()
            } else {
                "Riggeado (verificar esqueleto al importar)".to_string()
            },
            compatibility_score: compat_score,
            match_reasons: reasons,
            approval_status: "pending_approval".to_string(),
            auto_link_eligible: false,
            created_at: now.clone(),
        });
    }

    out
}

/// Ejecuta la búsqueda multi-fuente autorizada para un cosmético:
/// 1) Catálogo abierto verificado con descarga directa permitida (MIT / CC0 / CC-BY 4.0)
/// 2) Sketchfab Public API v3 (si no está en modo offline)
/// 3) Quaternius CC0 y Kenney CC0
/// 4) Referencia oficial de búsqueda en Fab (Unreal Engine) para aprobación manual
pub async fn search_external_resources_for_cosmetic(
    db: &Database,
    cosmetic: &CosmeticItem,
    offline_mode: bool,
) -> Result<ExternalSearchResult, String> {
    let now = Utc::now().to_rfc3339();

    // Golden Rule: non-modelable cosmetics (sprays, stickers, wraps, colors, banners, music)
    // must NEVER trigger external 3D model lookups.
    let modelability = if cosmetic.modelability.is_empty() {
        crate::pipeline::game_inventory::classify_modelability(&cosmetic.type_value)
    } else {
        cosmetic.modelability.as_str()
    };
    if modelability == "non_modelable" {
        return Ok(ExternalSearchResult {
            cosmetic_id: cosmetic.id.clone(),
            cosmetic_name: cosmetic.name.clone(),
            candidates: vec![],
            providers_queried: vec![],
            checked_at: now,
        });
    }

    // Golden Rule: if the cosmetic has a game mesh asset present in the paks,
    // external models must never replace or supersede it.
    if cosmetic.mesh_asset_path.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false) {
        return Ok(ExternalSearchResult {
            cosmetic_id: cosmetic.id.clone(),
            cosmetic_name: cosmetic.name.clone(),
            candidates: vec![],
            providers_queried: vec![],
            checked_at: now,
        });
    }

    let asset_kind = if cosmetic.type_value == "emote" {
        "emote_animation"
    } else if cosmetic.type_value == "outfit" {
        "skin_model"
    } else {
        "prop_model"
    };

    let profile = extract_visual_profile(cosmetic);
    let mut candidates: Vec<ExternalCandidate> = Vec::new();
    let mut providers_queried = vec![
        "Open License GLB (MIT/CC0/CC-BY)".to_string(),
        "Quaternius (CC0)".to_string(),
        "Kenney (CC0)".to_string(),
        "Fab (Unreal Engine)".to_string(),
    ];

    // 1. Recursos abiertos verificados con descarga directa permitida
    for entry in OPEN_VERIFIED_DIRECT_ASSETS {
        if entry.asset_kind != asset_kind {
            continue;
        }
        let vscore = score_keywords(&profile, entry.keywords);
        candidates.push(ExternalCandidate {
            id: format!("open-{}-{}", cosmetic.id, entry.file_name),
            cosmetic_id: cosmetic.id.clone(),
            cosmetic_name: cosmetic.name.clone(),
            cosmetic_type: cosmetic.type_value.clone(),
            asset_kind: asset_kind.to_string(),
            title: entry.title.to_string(),
            provider: entry.provider.to_string(),
            author: entry.author.to_string(),
            license_name: entry.license_name.to_string(),
            license_verified: true,
            license_url: Some(entry.license_url.to_string()),
            source_url: entry.source_url.to_string(),
            download_url: Some(entry.download_url.to_string()),
            thumbnail_url: None,
            format: "glb".to_string(),
            quality_tier: entry.quality_tier.to_string(),
            visual_match_score: vscore,
            skeleton_compatibility: format!(
                "{} ({}% compatible)",
                entry.skeleton_profile, entry.compatibility_score
            ),
            compatibility_score: entry.compatibility_score,
            match_reasons: vec![
                entry.style_summary.to_string(),
                format!("Perfil visual: {}", profile.archetype_label),
                format!("Licencia abierta verificada: {}", entry.license_name),
            ],
            approval_status: "pending_approval".to_string(),
            auto_link_eligible: true,
            created_at: now.clone(),
        });
    }

    // 2. Sketchfab Public Search API v3 (en línea)
    if !offline_mode {
        providers_queried.push("Sketchfab API v3".to_string());
        let sf_results = query_sketchfab_public_api(cosmetic, &profile, asset_kind).await;
        candidates.extend(sf_results);
    }

    // 3. Quaternius CC0 y Kenney CC0
    for (pack_idx, pack) in CURATED_CC0_PACKS.iter().enumerate() {
        if pack.asset_kind != asset_kind {
            continue;
        }
        let vscore = score_keywords(&profile, pack.keywords);
        candidates.push(ExternalCandidate {
            id: format!(
                "cc0-{}-{}-{}",
                cosmetic.id,
                pack.provider.to_lowercase(),
                pack_idx
            ),
            cosmetic_id: cosmetic.id.clone(),
            cosmetic_name: cosmetic.name.clone(),
            cosmetic_type: cosmetic.type_value.clone(),
            asset_kind: asset_kind.to_string(),
            title: pack.title.to_string(),
            provider: pack.provider.to_string(),
            author: pack.author.to_string(),
            license_name: pack.license_name.to_string(),
            license_verified: pack.license_verified,
            license_url: Some(pack.license_url.to_string()),
            source_url: pack.source_url.to_string(),
            download_url: None, // Abrir página oficial para descargar pack CC0
            thumbnail_url: None,
            format: "glb".to_string(),
            quality_tier: if asset_kind == "emote_animation" {
                QUALITY_ALT_ANIMATION.to_string()
            } else {
                QUALITY_EXTERNAL_VERIFIED.to_string()
            },
            visual_match_score: vscore,
            skeleton_compatibility: pack.skeleton_compatibility.to_string(),
            compatibility_score: pack.compatibility_score,
            match_reasons: vec![
                pack.description.to_string(),
                "Licencia CC0 verificada (uso libre)".to_string(),
            ],
            approval_status: "pending_approval".to_string(),
            auto_link_eligible: false,
            created_at: now.clone(),
        });
    }

    // 4. Fab (Unreal Engine Marketplace) — búsqueda oficial para revisión y aprobación manual
    let fab_query: String = profile
        .query_terms
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '+' })
        .collect();
    candidates.push(ExternalCandidate {
        id: format!("fab-{}", cosmetic.id),
        cosmetic_id: cosmetic.id.clone(),
        cosmetic_name: cosmetic.name.clone(),
        cosmetic_type: cosmetic.type_value.clone(),
        asset_kind: asset_kind.to_string(),
        title: format!("Buscar en Fab (Unreal Engine): {}", profile.query_terms),
        provider: "Fab".to_string(),
        author: "Epic Games Fab / Creadores licenciados".to_string(),
        license_name: "Licencia Fab (verificar antes de importar)".to_string(),
        license_verified: false,
        license_url: Some("https://www.fab.com/eula".to_string()),
        source_url: format!("https://www.fab.com/search?q={}", fab_query),
        download_url: None, // Fab no permite descarga automatizada sin autorización en su portal
        thumbnail_url: None,
        format: "fbx".to_string(),
        quality_tier: QUALITY_PENDING.to_string(),
        visual_match_score: 74,
        skeleton_compatibility: "UE4 / UE5 Mannequin (100% compatible)".to_string(),
        compatibility_score: 95,
        match_reasons: vec![
            format!("Estilo objetivo: {}", profile.archetype_label),
            "Modelos compatibles con Unreal Mannequin (GLB/FBX)".to_string(),
            "Requiere aprobación y descarga manual en fab.com".to_string(),
        ],
        approval_status: "pending_approval".to_string(),
        auto_link_eligible: false,
        created_at: now.clone(),
    });

    // Ordenar por licencia verificada + afinidad visual + compatibilidad de esqueleto
    candidates.sort_by(|a, b| {
        b.download_url
            .is_some()
            .cmp(&a.download_url.is_some())
            .then_with(|| b.license_verified.cmp(&a.license_verified))
            .then_with(|| b.visual_match_score.cmp(&a.visual_match_score))
            .then_with(|| b.compatibility_score.cmp(&a.compatibility_score))
    });

    db.upsert_external_candidates(&candidates)?;

    Ok(ExternalSearchResult {
        cosmetic_id: cosmetic.id.clone(),
        cosmetic_name: cosmetic.name.clone(),
        candidates,
        providers_queried,
        checked_at: now,
    })
}

pub fn resolve_external_assets_dir() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("FortniteCosmeticsExplorer").join("external_assets")
}

async fn download_open_glb_to_disk(
    url: &str,
    target_filename: &str,
) -> Result<(PathBuf, u64, String), String> {
    if !is_allowed_direct_download(url) {
        return Err(
            "Descarga automatizada bloqueada: este proveedor requiere descarga manual desde su página oficial."
                .to_string(),
        );
    }

    let dir = resolve_external_assets_dir();
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("No se pudo crear carpeta de recursos externos: {e}"))?;
    let dest = dir.join(target_filename);

    // Si ya está en disco, reutilizar sin redescargar innecesariamente
    if dest.is_file() {
        let bytes = std::fs::read(&dest).map_err(|e| e.to_string())?;
        if bytes.len() > 1024 {
            let hash = sha256_hex(&bytes);
            return Ok((dest, bytes.len() as u64, hash));
        }
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(10))
        .user_agent("FortniteCosmeticsExplorer/1.1 (Open License GLB Fetch)")
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Error descargando recurso abierto: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("El repositorio abierto devolvió HTTP {}", resp.status()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Error leyendo bytes del archivo GLB: {e}"))?;
    if bytes.len() < 256 || &bytes[0..4] != b"glTF" {
        return Err("El archivo descargado no tiene una cabecera binaria glTF (.glb) válida.".to_string());
    }

    std::fs::write(&dest, &bytes).map_err(|e| format!("Error guardando archivo GLB: {e}"))?;
    let hash = sha256_hex(&bytes);
    Ok((dest, bytes.len() as u64, hash))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect()
}

/// Aprueba y (si el proveedor es un repositorio abierto permitido) descarga y vincula
/// automáticamente un candidato externo verificado al cosmético correspondiente.
pub async fn approve_and_install_candidate(
    db: &Database,
    candidate_id: &str,
) -> Result<(ExternalCandidate, Option<LocalAsset3D>), String> {
    let cand = db
        .get_external_candidate_by_id(candidate_id)?
        .ok_or_else(|| "Candidato externo no encontrado.".to_string())?;

    if let Some(ref dl_url) = cand.download_url {
        if is_allowed_direct_download(dl_url) {
            let safe_name = format!(
                "{}_{}.glb",
                cand.cosmetic_id
                    .chars()
                    .filter(|c| c.is_alphanumeric() || *c == '_')
                    .collect::<String>(),
                cand.id
                    .chars()
                    .rev()
                    .take(16)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .filter(|c| c.is_alphanumeric() || *c == '_')
                    .collect::<String>()
            );
            let (file_path, file_size, file_hash) =
                download_open_glb_to_disk(dl_url, &safe_name).await?;

            // Regla Opción A (Prioridad 3): Nunca reutilizar automáticamente la misma animación para múltiples bailes
            if cand.asset_kind == "emote_animation"
                && db.has_other_emote_with_hash(&file_hash, Some(&cand.cosmetic_id))?
            {
                return Err(
                    "Esta animación externa ya está asignada a otro baile. Por política de fidelidad, no se reutiliza automáticamente la misma animación para múltiples bailes."
                        .to_string(),
                );
            }

            let matched_open = OPEN_VERIFIED_DIRECT_ASSETS
                .iter()
                .find(|e| e.download_url == dl_url && e.asset_kind == cand.asset_kind);

            let asset = LocalAsset3D {
                id: uuid::Uuid::new_v4().to_string(),
                file_path: file_path.to_string_lossy().to_string(),
                file_name: Path::new(&file_path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(&safe_name)
                    .to_string(),
                format: "glb".to_string(),
                asset_kind: cand.asset_kind.clone(),
                linked_cosmetic_id: Some(cand.cosmetic_id.clone()),
                linked_cosmetic_name: Some(cand.cosmetic_name.clone()),
                display_name: cand.title.clone(),
                file_size,
                file_hash,
                skeleton_profile: matched_open
                    .map(|m| m.skeleton_profile.to_string())
                    .unwrap_or_else(|| "Mixamo".to_string()),
                textures: vec!["PBR incrustadas en GLB".to_string()],
                resource_source: "imported_user".to_string(),
                quality_tier: cand.quality_tier.clone(),
                provider_name: cand.provider.clone(),
                author_name: cand.author.clone(),
                license_name: cand.license_name.clone(),
                license_url: cand.license_url.clone(),
                source_page_url: Some(cand.source_url.clone()),
                compatibility_score: cand.compatibility_score,
                validation_status: "valid".to_string(),
                validation_message: format!(
                    "Recurso externo verificado ({}) descargado de {}.",
                    cand.license_name, cand.provider
                ),
                animation_clips_count: if cand.asset_kind == "emote_animation" {
                    1
                } else {
                    0
                },
                mesh_count: 1,
                clip_name: matched_open.and_then(|m| m.clip_name.map(|s| s.to_string())),
                added_at: Utc::now().to_rfc3339(),
            };

            let saved = db.upsert_local_asset(&asset)?;
            db.set_external_candidate_status(candidate_id, "approved")?;
            let mut updated_cand = cand;
            updated_cand.approval_status = "approved".to_string();
            return Ok((updated_cand, Some(saved)));
        }
    }

    // Para Sketchfab / Quaternius / Kenney / Fab: marcar aprobado para descarga manual desde fuente oficial
    db.set_external_candidate_status(candidate_id, "approved")?;
    let mut updated_cand = cand;
    updated_cand.approval_status = "approved".to_string();
    Ok((updated_cand, None))
}

/// Instala la primera experiencia real completa de la Opción A:
/// - Personaje 3D PBR real (`Soldier.glb`, licencia MIT, esqueleto Mixamo completo)
/// - Baile 3D real (`Michelle.glb` -> clip `Samba Dancing`, licencia MIT, esqueleto Mixamo)
/// - Personaje alternativo adicional (`RobotExpressive.glb`, licencia CC0)
/// Todos etiquetados honestamente como recursos externos verificados / animación alternativa.
pub async fn install_starter_verified_experience(
    db: &Database,
) -> Result<StarterExperienceResult, String> {
    let soldier_spec = &OPEN_VERIFIED_DIRECT_ASSETS[0];
    let samba_spec = &OPEN_VERIFIED_DIRECT_ASSETS[2];
    let robot_spec = &OPEN_VERIFIED_DIRECT_ASSETS[3];

    let (soldier_path, soldier_size, soldier_hash) =
        download_open_glb_to_disk(soldier_spec.download_url, soldier_spec.file_name).await?;
    let (samba_path, samba_size, samba_hash) =
        download_open_glb_to_disk(samba_spec.download_url, samba_spec.file_name).await?;
    let robot_dl = download_open_glb_to_disk(robot_spec.download_url, robot_spec.file_name).await.ok();

    let (starter_skin_cosmetic, starter_emote_cosmetic) = db.find_starter_cosmetics()?;

    let now = Utc::now().to_rfc3339();
    let skin_asset = db.upsert_local_asset(&LocalAsset3D {
        id: uuid::Uuid::new_v4().to_string(),
        file_path: soldier_path.to_string_lossy().to_string(),
        file_name: soldier_spec.file_name.to_string(),
        format: "glb".to_string(),
        asset_kind: "skin_model".to_string(),
        linked_cosmetic_id: None,
        linked_cosmetic_name: None,
        display_name: soldier_spec.title.to_string(),
        file_size: soldier_size,
        file_hash: soldier_hash,
        skeleton_profile: soldier_spec.skeleton_profile.to_string(),
        textures: vec!["Albedo + Normal PBR (GLB)".to_string()],
        resource_source: "imported_user".to_string(),
        quality_tier: QUALITY_EXTERNAL_VERIFIED.to_string(),
        provider_name: soldier_spec.provider.to_string(),
        author_name: soldier_spec.author.to_string(),
        license_name: soldier_spec.license_name.to_string(),
        license_url: Some(soldier_spec.license_url.to_string()),
        source_page_url: Some(soldier_spec.source_url.to_string()),
        compatibility_score: soldier_spec.compatibility_score,
        validation_status: "valid".to_string(),
        validation_message: "Modelo 3D PBR real con licencia MIT verificada (externo, no original de Fortnite).".to_string(),
        animation_clips_count: 4,
        mesh_count: 1,
        clip_name: Some("Idle".to_string()),
        added_at: now.clone(),
    })?;

    let emote_asset = db.upsert_local_asset(&LocalAsset3D {
        id: uuid::Uuid::new_v4().to_string(),
        file_path: samba_path.to_string_lossy().to_string(),
        file_name: samba_spec.file_name.to_string(),
        format: "glb".to_string(),
        asset_kind: "emote_animation".to_string(),
        linked_cosmetic_id: None,
        linked_cosmetic_name: None,
        display_name: samba_spec.title.to_string(),
        file_size: samba_size,
        file_hash: samba_hash,
        skeleton_profile: samba_spec.skeleton_profile.to_string(),
        textures: vec![],
        resource_source: "imported_user".to_string(),
        quality_tier: QUALITY_ALT_ANIMATION.to_string(),
        provider_name: samba_spec.provider.to_string(),
        author_name: samba_spec.author.to_string(),
        license_name: samba_spec.license_name.to_string(),
        license_url: Some(samba_spec.license_url.to_string()),
        source_page_url: Some(samba_spec.source_url.to_string()),
        compatibility_score: samba_spec.compatibility_score,
        validation_status: "valid".to_string(),
        validation_message: "Animación externa alternativa con licencia MIT (Mixamo Samba Dancing, no coreografía original de Fortnite).".to_string(),
        animation_clips_count: 1,
        mesh_count: 1,
        clip_name: Some("Samba Dancing".to_string()),
        added_at: now.clone(),
    })?;

    let bonus_robot_asset = if let Some((rp, rsz, rhash)) = robot_dl {
        db.upsert_local_asset(&LocalAsset3D {
            id: uuid::Uuid::new_v4().to_string(),
            file_path: rp.to_string_lossy().to_string(),
            file_name: robot_spec.file_name.to_string(),
            format: "glb".to_string(),
            asset_kind: "skin_model".to_string(),
            linked_cosmetic_id: None,
            linked_cosmetic_name: None,
            display_name: robot_spec.title.to_string(),
            file_size: rsz,
            file_hash: rhash,
            skeleton_profile: robot_spec.skeleton_profile.to_string(),
            textures: vec!["Materiales PBR metálicos (GLB)".to_string()],
            resource_source: "imported_user".to_string(),
            quality_tier: QUALITY_EXTERNAL_VERIFIED.to_string(),
            provider_name: robot_spec.provider.to_string(),
            author_name: robot_spec.author.to_string(),
            license_name: robot_spec.license_name.to_string(),
            license_url: Some(robot_spec.license_url.to_string()),
            source_page_url: Some(robot_spec.source_url.to_string()),
            compatibility_score: robot_spec.compatibility_score,
            validation_status: "valid".to_string(),
            validation_message: "Personaje estilizado CC0 de dominio público listo para vincular.".to_string(),
            animation_clips_count: 14,
            mesh_count: 1,
            clip_name: Some("Idle".to_string()),
            added_at: now,
        })
        .ok()
    } else {
        None
    };

    let summary = format!(
        "Experiencia real instalada: personaje 3D PBR '{}' (MIT) y baile real '{}' (MIT, Mixamo) descargados y listos en el visor y el Estudio.",
        soldier_spec.title, samba_spec.title
    );

    Ok(StarterExperienceResult {
        skin_asset,
        emote_asset,
        bonus_robot_asset,
        linked_skin_cosmetic_id: starter_skin_cosmetic.as_ref().map(|(id, _)| id.clone()),
        linked_skin_cosmetic_name: starter_skin_cosmetic.as_ref().map(|(_, n)| n.clone()),
        linked_emote_cosmetic_id: starter_emote_cosmetic.as_ref().map(|(id, _)| id.clone()),
        linked_emote_cosmetic_name: starter_emote_cosmetic.as_ref().map(|(_, n)| n.clone()),
        summary,
    })
}

/// Disabled in game-first pipeline: never auto-links unrelated external stock models to Fortnite cosmetics.
pub async fn run_auto_discovery_for_new_cosmetics(
    _db: &Database,
    _max_items: usize,
) -> Result<usize, String> {
    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_license_classification_and_download_allowlist() {
        let (ok_cc0, _) = classify_sketchfab_license(Some("cc0"), Some("CC0 Public Domain"));
        assert!(ok_cc0);
        let (ok_by, _) = classify_sketchfab_license(Some("by"), Some("CC Attribution"));
        assert!(ok_by);
        let (ok_nc, _) =
            classify_sketchfab_license(Some("by-nc"), Some("CC Attribution-NonCommercial"));
        assert!(!ok_nc);

        // Solo se permite descarga directa de repos abiertos explícitamente verificados
        assert!(is_allowed_direct_download(
            "https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/Soldier.glb"
        ));
        assert!(!is_allowed_direct_download("https://sketchfab.com/3d-models/abc"));
        assert!(!is_allowed_direct_download("https://www.fab.com/listings/123"));
    }

    #[tokio::test]
    #[ignore = "optional live network integration test"]
    async fn test_live_external_discovery_for_tactical_skin_and_dance() {
        let db = Database::open_in_memory().unwrap();
        let skin = CosmeticItem {
            id: "CID_Test_Tactical".to_string(),
            name: "Soldado Táctico".to_string(),
            name_en: "Tactical Soldier".to_string(),
            description: "Unidad militar de élite".to_string(),
            type_value: "outfit".to_string(),
            type_display: "Traje".to_string(),
            type_backend: "AthenaCharacter".to_string(),
            rarity_value: "epic".to_string(),
            rarity_display: "Épico".to_string(),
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
            is_new: true,
            is_favorite: false,
            aliases_text: "soldado tactical soldier".to_string(),
            ..Default::default()
        };

        let res = search_external_resources_for_cosmetic(&db, &skin, false)
            .await
            .expect("Debe devolver candidatos externos");
        assert!(res.candidates.len() >= 5);
        assert!(res.candidates.iter().any(|c| c.provider.contains("Three.js")));
        assert!(res.candidates.iter().any(|c| c.provider == "Quaternius"));
        assert!(res.candidates.iter().any(|c| c.provider == "Kenney"));
        assert!(res.candidates.iter().any(|c| c.provider == "Fab"));

        // Verificar que la cola de aprobación en SQLite guardó los candidatos
        let queued = db
            .list_external_candidates(Some("CID_Test_Tactical"), Some("pending_approval"), 50)
            .unwrap();
        assert!(!queued.is_empty());
    }
}
