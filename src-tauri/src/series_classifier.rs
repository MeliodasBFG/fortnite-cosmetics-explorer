/// Clasificación fiable de series y motor de alias para búsqueda por nombres reales.
/// REGLA ESTRICTA: Nunca inventar series cuando no existan datos fiables.

pub const SERIES_MARVEL: &str = "Series de Marvel";
pub const SERIES_DC: &str = "Series de DC";
pub const SERIES_GAMING: &str = "Leyendas de videojuegos";
pub const SERIES_STAR_WARS: &str = "Star Wars";
pub const SERIES_ICON: &str = "Icon Series";
pub const SERIES_FILM_TV: &str = "Series de películas y televisión";
pub const SERIES_ORIGINALS: &str = "Originales de Fortnite";
pub const SERIES_OTHER_COLLAB: &str = "Otras colaboraciones";
pub const SERIES_UNKNOWN: &str = "Sin serie identificada";

pub const ALL_SERIES_CATEGORIES: [&str; 9] = [
    SERIES_MARVEL,
    SERIES_DC,
    SERIES_GAMING,
    SERIES_STAR_WARS,
    SERIES_ICON,
    SERIES_FILM_TV,
    SERIES_ORIGINALS,
    SERIES_OTHER_COLLAB,
    SERIES_UNKNOWN,
];

/// Conjuntos oficiales verificados de películas, televisión y anime en Fortnite.
/// Solo se aplican cuando el cosmético no tiene ya una `series.backendValue` oficial.
const VERIFIED_FILM_TV_SETS: &[&str] = &[
    "dragon ball",
    "naruto",
    "my hero academia",
    "attack on titan",
    "ataque a los titanes",
    "jujutsu kaisen",
    "kaiju no. 8",
    "cowboy bebop",
    "stranger things",
    "the walking dead",
    "pirates of the caribbean",
    "piratas del caribe",
    "futurama",
    "family guy",
    "padre de familia",
    "rick and morty",
    "rick y morty",
    "teenage mutant ninja turtles",
    "tortugas ninja",
    "tmnt",
    "transformers",
    "avatar",
    "avatar: the last airbender",
    "john wick",
    "alien",
    "predator",
    "depredador",
    "terminator",
    "future war",
    "guerra futura",
    "dune",
    "ghostbusters",
    "cazafantasmas",
    "invincible",
    "invencible",
    "indiana jones",
    "robocop",
    "evil dead",
    "posesion infernal",
    "tron",
    "matrix",
    "saw",
    "leatherface",
    "halloween",
    "michael myers",
    "scream",
    "hazbin hotel",
    "hotel hazbin",
    "south park",
    "the simpsons",
    "los simpson",
    "incredibles",
    "los increibles",
    "disney villains",
    "villanos de disney",
    "nightmare before christmas",
    "pesadilla antes de navidad",
    "jack skellington",
    "doctor who",
    "cobra kai",
    "creed",
    "jurassic",
    "fast & furious",
    "power rangers",
    "adventure time",
    "hora de aventuras",
    "beavis and butt-head",
    "king of the hill",
    "arcane",
    "fallout",
    "matrix",
    "godzilla",
    "kong",
    "monsterverse",
    "dune",
    "dune: part",
    "dune",
    "star trek",
    "el juego del calamar",
    "squid game",
    "el chavo",
    "chapulin colorado",
    "el chapulin colorado",
    "mi villano favorito",
    "toy story",
    "monsters, inc",
    "cars",
    "frozen",
];

/// Conjuntos oficiales verificados de otras colaboraciones (marcas, deportes, moda, automoción, etc.).
const VERIFIED_OTHER_COLLAB_SETS: &[&str] = &[
    "nike",
    "air jordan",
    "jordan",
    "jumpman",
    "balenciaga",
    "moncler",
    "ferrari",
    "lamborghini",
    "mclaren",
    "porsche",
    "bugatti",
    "tesla",
    "cybertruck",
    "bmw",
    "nissan",
    "ford",
    "dodge",
    "chevrolet",
    "nfl",
    "fourth down",
    "nba",
    "fifa",
    "world cup",
    "copa mundial",
    "coachella",
    "adidas",
    "vans",
    "puma",
    "converse",
    "crocs",
    "sanrio",
    "hello kitty",
    "lego",
    "ralph lauren",
    "polo stadium",
    "kaws",
    "wu wear",
    "wu-tang",
    "fender",
    "gibson",
    "metallica",
    "daft punk",
    "gorillaz",
    "hatsune miku",
];

pub struct SeriesClassification {
    pub category: &'static str,
    pub source: &'static str, // "api_series" | "verified_set" | "unclassified"
}

pub fn normalize_search_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let lower = ch.to_lowercase().next().unwrap_or(ch);
        let mapped = match lower {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            'ç' => 'c',
            c if c.is_alphanumeric() || c == ' ' || c == '-' || c == '_' => c,
            _ => ' ',
        };
        out.push(mapped);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn classify_series(
    series_backend: Option<&str>,
    set_value_es: Option<&str>,
    set_value_en: Option<&str>,
) -> SeriesClassification {
    // 1. Fuente primaria oficial: campo `series.backendValue` de Fortnite-API
    if let Some(backend) = series_backend {
        let b = backend.trim();
        match b {
            "MarvelSeries" => {
                return SeriesClassification {
                    category: SERIES_MARVEL,
                    source: "api_series",
                };
            }
            "DCUSeries" => {
                return SeriesClassification {
                    category: SERIES_DC,
                    source: "api_series",
                };
            }
            "PlatformSeries" => {
                return SeriesClassification {
                    category: SERIES_GAMING,
                    source: "api_series",
                };
            }
            "ColumbusSeries" => {
                return SeriesClassification {
                    category: SERIES_STAR_WARS,
                    source: "api_series",
                };
            }
            "CreatorCollabSeries" => {
                return SeriesClassification {
                    category: SERIES_ICON,
                    source: "api_series",
                };
            }
            // Series oficiales propias de Fortnite
            "FrozenSeries"
            | "LavaSeries"
            | "ShadowSeries"
            | "SlurpSeries"
            | "CUBESeries"
            | "CrewSeries"
            | "GoldenSeries" => {
                return SeriesClassification {
                    category: SERIES_ORIGINALS,
                    source: "api_series",
                };
            }
            _ => {}
        }
    }

    // 2. Fuente secundaria verificada: conjuntos oficiales conocidos (solo si coincidencia exacta o clara)
    let mut set_candidates = Vec::new();
    if let Some(s) = set_value_es {
        let norm = normalize_search_text(s);
        if !norm.is_empty() {
            set_candidates.push(norm);
        }
    }
    if let Some(s) = set_value_en {
        let norm = normalize_search_text(s);
        if !norm.is_empty() {
            set_candidates.push(norm);
        }
    }

    for candidate in &set_candidates {
        for &known in VERIFIED_FILM_TV_SETS {
            if candidate == known || candidate.contains(known) {
                return SeriesClassification {
                    category: SERIES_FILM_TV,
                    source: "verified_set",
                };
            }
        }
        for &known in VERIFIED_OTHER_COLLAB_SETS {
            if candidate == known || candidate.contains(known) {
                return SeriesClassification {
                    category: SERIES_OTHER_COLLAB,
                    source: "verified_set",
                };
            }
        }
    }

    // 3. Sin datos fiables: no inventar serie
    SeriesClassification {
        category: SERIES_UNKNOWN,
        source: "unclassified",
    }
}

/// Genera alias enriquecidos (español, inglés, sin guiones/tildes y sinónimos populares verificados)
/// para que buscar "Spider-Man", "Iron Man", "Batman", "Goku", "Master Chief", "Kratos", etc.
/// funcione siempre con nombres reales aunque el ID interno sea distinto.
pub fn build_aliases(
    id: &str,
    name_es: &str,
    name_en: &str,
    set_es: Option<&str>,
    set_en: Option<&str>,
    series_category: &str,
) -> String {
    let mut tokens: Vec<String> = Vec::new();

    let norm_es = normalize_search_text(name_es);
    let norm_en = normalize_search_text(name_en);
    let compact_es = norm_es.replace('-', " ");
    let compact_en = norm_en.replace('-', " ");
    let no_sep_es = norm_es.replace(['-', ' '], "");
    let no_sep_en = norm_en.replace(['-', ' '], "");

    tokens.push(norm_es.clone());
    if !norm_en.is_empty() && norm_en != norm_es {
        tokens.push(norm_en.clone());
    }
    if compact_es != norm_es {
        tokens.push(compact_es);
    }
    if compact_en != norm_en && !compact_en.is_empty() {
        tokens.push(compact_en);
    }
    if no_sep_es.len() >= 4 {
        tokens.push(no_sep_es);
    }
    if no_sep_en.len() >= 4 && no_sep_en != norm_es {
        tokens.push(no_sep_en);
    }

    if let Some(s) = set_es {
        let n = normalize_search_text(s);
        if !n.is_empty() {
            tokens.push(n);
        }
    }
    if let Some(s) = set_en {
        let n = normalize_search_text(s);
        if !n.is_empty() {
            tokens.push(n);
        }
    }

    // Añadir alias populares inequívocos basados en el nombre real del personaje
    let combined = format!("{} {} {}", norm_es, norm_en, id.to_lowercase());
    let alias_rules: &[(&str, &str)] = &[
        ("spider-man", "spiderman spidey hombre arana peter parker"),
        ("spider man", "spiderman spidey hombre arana"),
        ("iron man", "ironman tony stark hombre de hierro"),
        ("tony stark", "iron man ironman"),
        ("batman", "bruce wayne caballero oscuro dark knight"),
        ("son goku", "goku kakaroto kakarot dragon ball"),
        ("master chief", "jefe maestro halo spartan 117"),
        ("jefe maestro", "master chief halo spartan 117"),
        ("kratos", "god of war dios de la guerra espartano"),
        ("darth vader", "vader anakin star wars"),
        ("luke skywalker", "skywalker jedi star wars"),
        ("mandalorian", "mando din djarin mandaloriano"),
        ("wolverine", "lobezno logan x-men"),
        ("lobezno", "wolverine logan x-men"),
        ("deadpool", "wade wilson masacre"),
        ("john wick", "baba yaga"),
        ("naruto", "uzumaki konoha"),
        ("vegeta", "principe saiyan dragon ball"),
        ("solid snake", "metal gear snake"),
        ("lara croft", "tomb raider"),
        ("doom slayer", "doomguy doom"),
        ("geralt", "the witcher brujo"),
        ("leon s", "resident evil leon kennedy"),
        ("chun-li", "chun li street fighter"),
        ("ryu", "street fighter"),
        ("optimus prime", "transformers autobot"),
        ("rick sanchez", "rick y morty"),
        ("peter griffin", "padre de familia family guy"),
        ("homer", "homero simpson"),
    ];

    for (needle, extra) in alias_rules {
        if combined.contains(needle) {
            tokens.push((*extra).to_string());
        }
    }

    if series_category != SERIES_UNKNOWN {
        tokens.push(normalize_search_text(series_category));
    }

    // Deduplicate while keeping order
    let mut seen = std::collections::HashSet::new();
    let mut unique = Vec::new();
    for t in tokens {
        let trimmed = t.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            unique.push(trimmed.to_string());
        }
    }
    unique.join(" | ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_reliable_series_classification() {
        let m = classify_series(Some("MarvelSeries"), None, None);
        assert_eq!(m.category, SERIES_MARVEL);
        assert_eq!(m.source, "api_series");

        let dc = classify_series(Some("DCUSeries"), None, None);
        assert_eq!(dc.category, SERIES_DC);

        let gaming = classify_series(Some("PlatformSeries"), None, None);
        assert_eq!(gaming.category, SERIES_GAMING);

        let sw = classify_series(Some("ColumbusSeries"), None, None);
        assert_eq!(sw.category, SERIES_STAR_WARS);

        let icon = classify_series(Some("CreatorCollabSeries"), None, None);
        assert_eq!(icon.category, SERIES_ICON);

        let orig = classify_series(Some("FrozenSeries"), None, None);
        assert_eq!(orig.category, SERIES_ORIGINALS);

        let tv = classify_series(None, Some("Dragon Ball"), Some("Dragon Ball"));
        assert_eq!(tv.category, SERIES_FILM_TV);
        assert_eq!(tv.source, "verified_set");

        let collab = classify_series(None, Some("Air Jordan"), Some("Air Jordan"));
        assert_eq!(collab.category, SERIES_OTHER_COLLAB);

        // Must never invent series when no reliable data exists
        let unk = classify_series(None, Some("Conjunto Inventado Aleatorio"), None);
        assert_eq!(unk.category, SERIES_UNKNOWN);
        assert_eq!(unk.source, "unclassified");
    }

    #[test]
    fn test_aliases_real_names() {
        let aliases = build_aliases(
            "CID_971_Athena_Commando_M_Jupiter",
            "Jefe Maestro",
            "Master Chief",
            Some("Jefe Maestro"),
            Some("Master Chief"),
            SERIES_GAMING,
        );
        assert!(aliases.contains("master chief"));
        assert!(aliases.contains("jefe maestro"));
        assert!(aliases.contains("halo"));
    }
}
