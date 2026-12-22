// The fonts installed on this PC, for the Text tool: a list to pick from, and
// the bytes of one that was picked. The app draws the letters itself.

use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::Mutex;

use fontdb::{Database, FaceInfo, Source, Stretch, Style};
use tauri::ipc::Response;
use tauri::State;

/// Files in the last list. Only these can be read, so the page can't use
/// `read_font` to open anything else on the PC.
#[derive(Default)]
pub struct KnownFonts(Mutex<HashSet<PathBuf>>);

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct InstalledFont {
    family: String,
    /// Such as "Bold Italic"; no two in a family are the same.
    style: String,
    weight: u16,
    italic: bool,
    path: String,
    /// Which font in the file: collections hold several.
    index: u32,
}

/// Every installed font, by family, then light to heavy.
#[tauri::command(async)]
pub fn list_fonts(known: State<'_, KnownFonts>) -> Vec<InstalledFont> {
    let mut db = Database::new();
    db.load_system_fonts();
    let fonts = describe(db.faces());
    *known.0.lock().unwrap() = fonts.iter().map(|f| PathBuf::from(&f.path)).collect();
    fonts
}

/// The bytes of a font file from the list.
#[tauri::command(async)]
pub fn read_font(path: String, known: State<'_, KnownFonts>) -> Result<Response, String> {
    let path = PathBuf::from(path);
    if !known.0.lock().unwrap().contains(&path) {
        return Err("That font is not installed".into());
    }
    std::fs::read(&path)
        .map(Response::new)
        .map_err(|e| format!("Could not read {}: {e}", path.display()))
}

fn describe<'a>(faces: impl Iterator<Item = &'a FaceInfo>) -> Vec<InstalledFont> {
    // Keyed so the list comes out in order whatever order the files were found in.
    let mut fonts = BTreeMap::new();
    for face in faces {
        let (Source::File(path) | Source::SharedFile(path, _)) = &face.source else {
            continue;
        };
        // A path that isn't text can't be sent to the page and back.
        let (Some((family, _)), Some(path)) = (face.families.first(), path.to_str()) else {
            continue;
        };
        let italic = face.style != Style::Normal;
        let key = (
            family.to_lowercase(),
            face.stretch.to_number().abs_diff(Stretch::Normal.to_number()),
            face.stretch.to_number(),
            face.weight.0,
            italic,
            face.post_script_name.clone(),
        );
        // The same font installed twice, for the PC and for this user, is listed once.
        fonts.entry(key).or_insert_with(|| {
            let font = InstalledFont {
                family: family.clone(),
                style: style_name(face),
                weight: face.weight.0,
                italic,
                path: path.to_owned(),
                index: face.index,
            };
            (font, face.post_script_name.clone())
        });
    }
    let mut seen = HashSet::new();
    fonts
        .into_values()
        .map(|(mut font, own_name)| {
            if !seen.insert((font.family.to_lowercase(), font.style.clone())) {
                font.style = format!("{} ({own_name})", font.style);
            }
            font
        })
        .collect()
}

fn style_name(face: &FaceInfo) -> String {
    let width = match face.stretch {
        Stretch::UltraCondensed => "Ultra Condensed",
        Stretch::ExtraCondensed => "Extra Condensed",
        Stretch::Condensed => "Condensed",
        Stretch::SemiCondensed => "Semi Condensed",
        Stretch::Normal => "",
        Stretch::SemiExpanded => "Semi Expanded",
        Stretch::Expanded => "Expanded",
        Stretch::ExtraExpanded => "Extra Expanded",
        Stretch::UltraExpanded => "Ultra Expanded",
    };
    let weight = match face.weight.0 {
        0..=149 => "Thin",
        150..=249 => "Extra Light",
        250..=324 => "Light",
        325..=374 => "Semi Light",
        375..=449 => "",
        450..=549 => "Medium",
        550..=649 => "Semi Bold",
        650..=749 => "Bold",
        750..=849 => "Extra Bold",
        _ => "Black",
    };
    let slant = match face.style {
        Style::Normal => "",
        Style::Italic => "Italic",
        Style::Oblique => "Oblique",
    };
    let words: Vec<_> = [width, weight, slant].into_iter().filter(|w| !w.is_empty()).collect();
    if words.is_empty() {
        "Regular".into()
    } else {
        words.join(" ")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use fontdb::{Language, Weight, ID};

    fn face(family: &str, name: &str, weight: u16, style: Style) -> FaceInfo {
        FaceInfo {
            id: ID::dummy(),
            source: Source::File(format!("/fonts/{name}.ttf").into()),
            index: 0,
            families: vec![(family.into(), Language::English_UnitedStates)],
            post_script_name: name.into(),
            style,
            weight: Weight(weight),
            stretch: Stretch::Normal,
            monospaced: false,
        }
    }

    #[test]
    fn lists_families_in_order_with_a_name_for_each_style() {
        let faces = [
            face("Zilla", "Zilla", 400, Style::Normal),
            face("arial", "Arial-BoldItalic", 700, Style::Italic),
            face("arial", "Arial", 400, Style::Normal),
            face("arial", "Arial", 400, Style::Normal),
            face("arial", "Arial-Caption", 400, Style::Normal),
        ];
        let got: Vec<_> = describe(faces.iter()).into_iter().map(|f| (f.family, f.style)).collect();
        let want = [
            ("arial", "Regular"),
            ("arial", "Regular (Arial-Caption)"),
            ("arial", "Bold Italic"),
            ("Zilla", "Regular"),
        ];
        assert_eq!(got, want.map(|(f, s)| (f.to_string(), s.to_string())));
    }
}
