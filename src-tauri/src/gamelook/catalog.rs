//! The game's features as it lists them itself: the prefabs it loads from its Resources' `mapobjects/` folder (by
//! name, as a map's objects name them), each with its MapObject's settings (Jibbers.MapTools.MapObject's
//! CustomParameters: name, type, int, float, bool, string, options), read from the player's copy of the game. The
//! features placeholders.json doesn't know (the full game's sunbeds, nets, kicker_20m…) come from here: their
//! settings as placeholders.json has them, and their size from the game's look.

use std::collections::HashMap;

use anyhow::Result;
use serde_json::{json, Value};

use super::sky::Fields;
use super::unityfile::{At, Game, PPtr};

const MONO_BEHAVIOUR: i32 = 114;
const MONO_SCRIPT: i32 = 115;
const GAME_OBJECT: i32 = 1;
const RESOURCE_MANAGER: i32 = 147;
/// The file the ResourceManager is in.
pub(crate) const RESOURCE_FILE: &str = "globalgamemanagers";
/// Where the game's features are in its Resources.
const FOLDER: &str = "mapobjects/";

/// A feature as the game lists it: its prefab and its settings (placeholders.json's shape).
pub(crate) struct Feature {
    pub id: String,
    /// Its prefab (the GameObject).
    pub at: At,
    pub parameters: Vec<Value>,
}

/// CustomParameterType's names, as placeholders.json has them (Null 0, Int 1, Float 2, Bool 3, String 4, Selection 5,
/// Color 6).
const TYPES: [&str; 7] = ["", "int", "float", "bool", "string", "selection", "color"];

/// One setting (CustomParameter, its fields in order) as placeholders.json has it; None for one of no type.
fn parameter(r: &mut Fields) -> Result<Option<Value>> {
    let name = r.string()?;
    let kind = r.i32()?;
    let int = r.i32()?;
    let float = r.f()?;
    let boolean = r.bool()?;
    let string = r.string()?;
    let options = r.string()?;
    let Some(&t) = TYPES.get(kind as usize).filter(|t| !t.is_empty()) else { return Ok(None) };
    let default = match t {
        "int" => json!(int),
        "float" => json!((float * 1e5).round() / 1e5),
        "bool" => json!(boolean),
        _ => json!(string),
    };
    let mut p = json!({ "name": name, "type": t, "default": default });
    if t == "selection" {
        p["options"] = json!(options.split(',').map(str::trim).filter(|o| !o.is_empty()).collect::<Vec<_>>());
    }
    Ok(Some(p))
}

/// A MapObject's fields: its GameObject, and its id and settings.
fn map_object(raw: &[u8]) -> Result<((i32, i64), String, Vec<Value>)> {
    let mut r = Fields { b: raw, p: 0 };
    let go = r.pptr()?;
    r.bool()?;
    r.pptr()?;
    r.string()?;
    let n = r.i32()?;
    let mut params = vec![];
    for _ in 0..n {
        params.extend(parameter(&mut r)?);
    }
    let id = r.string()?;
    r.done()?;
    Ok((go, id, params))
}

/// Every MapObject in the game's file: by the GameObject it's on, its id (empty: none of its own) and settings.
fn map_objects(g: &Game) -> HashMap<At, (String, Vec<Value>)> {
    // (which scripts are MapObject: asked once each)
    let mut is_map_object: HashMap<At, bool> = HashMap::new();
    let mut out = HashMap::new();
    for o in g.files[0].objects.iter().filter(|o| o.class == MONO_BEHAVIOUR) {
        let Some(raw) = g.raw(At { file: 0, path: o.path_id }) else { continue };
        let Ok(script) = (Fields { b: raw, p: 0 }).header() else { continue };
        let Some(s_at) = g.resolve(0, PPtr { file: script.0, path: script.1 }) else { continue };
        let yes = *is_map_object.entry(s_at).or_insert_with(|| g.class_of(s_at) == Some(MONO_SCRIPT) && g.read(s_at).is_ok_and(|s| s.get("m_ClassName").s() == "MapObject"));
        if !yes {
            continue;
        }
        match map_object(raw) {
            Ok(((gf, gp), id, parameters)) => {
                if let Some(at) = g.resolve(0, PPtr { file: gf, path: gp }) {
                    out.insert(at, (id, parameters));
                }
            }
            Err(e) => eprintln!("game look: a MapObject not read: {e:#}"),
        }
    }
    out
}

/// What the game loads by path (its ResourceManager's list, in globalgamemanagers): (path, the asset).
fn resources(g: &Game) -> Vec<(String, At)> {
    let Some(file) = g.files.iter().position(|f| f.name == RESOURCE_FILE) else { return vec![] };
    let Some(o) = g.files[file].objects.iter().find(|o| o.class == RESOURCE_MANAGER) else { return vec![] };
    let Some(raw) = g.raw(At { file, path: o.path_id }) else { return vec![] };
    let mut r = Fields { b: raw, p: 0 };
    let mut out = vec![];
    let Ok(n) = r.i32() else { return out };
    for _ in 0..n {
        let (Ok(path), Ok((f, p))) = (r.string(), r.pptr()) else { break };
        if let Some(at) = g.resolve(file, PPtr { file: f, path: p }) {
            out.push((path, at));
        }
    }
    out
}

/// Every feature the game can put in a map: the prefabs under its Resources' `mapobjects/` (its placeholders'
/// ones aside), each by its name, as the game finds them, with its MapObject's settings.
pub(crate) fn read(g: &Game) -> Vec<Feature> {
    let objects = map_objects(g);
    let mut out: Vec<Feature> = vec![];
    for (path, at) in resources(g) {
        if !path.starts_with(FOLDER) || path.contains("placeholder") || g.class_of(at) != Some(GAME_OBJECT) {
            continue;
        }
        // (by its name: maps have `Kicker_10m` and `kicker_jibbing`, their MapObjects `kicker_10m` and
        // `Kicker_Jibbing_prefab`)
        let id = g.read(at).map(|go| go.get("m_Name").s().to_string()).unwrap_or_default();
        let parameters = objects.get(&at).map(|(_, ps)| ps.clone()).unwrap_or_default();
        if id.is_empty() || out.iter().any(|f| f.id == id) {
            continue;
        }
        out.push(Feature { id, at, parameters });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The installed game's features, as it lists them.
    #[test]
    #[ignore]
    fn lists_the_installed_games_features() {
        let data = super::super::data_dir().expect("the game isn't installed");
        let g = Game::open(&data, &super::super::GAME_FILES).unwrap();
        let fs = read(&g);
        for f in &fs {
            eprintln!("{} {}", f.id, serde_json::to_string(&f.parameters).unwrap());
        }
        eprintln!("{} features", fs.len());
        assert!(fs.iter().any(|f| f.id == "kicker_20m"));
    }
}
