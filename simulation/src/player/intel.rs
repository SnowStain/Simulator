//! Only publish measurements available to the receiving team.
#[test]
fn public_alerts_reach_both_seats_and_watch_without_private_radar_data() {
    for side in [None, Some("blue"), Some("red")] {
        let mut state = json!({"frame":{"events":[
            {"type":"radar_double","team":"red","until":90},
            {"type":"dart_hit","team":"blue","target":"random_moving"},
            {"type":"armor_selected","team":"red"},
            {"type":"radar_wave","team":"red"}
        ]}});
        project(&mut state, side, &mut V::Null, &V::Null);
        let events = state["events"].as_array().unwrap();
        assert_eq!(events.len(), if side == Some("red") { 4 } else { 2 });
        assert_eq!(events[0]["type"], "radar_double");
        assert_eq!(events[1]["type"], "dart_hit");
        assert_eq!(state["events"], state["frame"]["events"]);
    }
}
use serde_json::{json, Value as V};
use std::sync::LazyLock;
static RULEBOOK: LazyLock<V> = LazyLock::new(|| rmuc_sim::config().rulebook_2027);
fn n(v: &V) -> f64 {
    v.as_f64().unwrap_or_default()
}
fn list(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn keep(v: &V, fields: &[&str]) -> V {
    let mut out = json!({});
    for key in fields {
        out[*key] = v[*key].clone()
    }
    out
}
fn regen(f: &V, r: &V, t: &str) -> f64 {
    if r["alive"] != true || r["weak"] == true {
        return 0.;
    }
    let contacts = list(&r["zone_contacts"]);
    let supply = contacts.contains(&json!(format!("{t}_supply")));
    if !supply
        && !contacts.iter().any(|key| {
            let p = &f["positions"][key.as_str().unwrap_or("")];
            p["kind"] == "outpost" && p["controller"] == t && p["control"] == "full"
        })
    {
        return 0.;
    }
    let h = &RULEBOOK["heal"];
    let base = &f["bases"][t];
    let now = n(&f["time"]);
    let late = now >= n(&h["late_start_s"])
        && now - n(&r["last_shot_time"]).max(n(&r["last_damage_time"]))
            >= n(&h["disengage_s"]) - 1e-8;
    let rate = n(&h[if late {
        "late_disengaged_supply_ratio_per_s"
    } else {
        "supply_ratio_per_s"
    }]);
    let scale = (1.
        - (n(&base["max_hp"]) - n(&base["hp"])).max(0.)
            / n(&RULEBOOK["logistics"]["base_loss_divisor_hp"]))
    .max(0.05);
    (100.
        * rate
        * scale
        * if supply {
            1.
        } else {
            n(&h["outpost_ratio_of_supply"])
        })
    .round()
}
fn report(f: &V, r: &V, s: &V, t: &str) -> V {
    if r["red_card"] == true {
        return json!({"hp":0});
    }
    let mut v = keep(s, &["attack", "defense", "vulnerability"]);
    let mut ammo = n(&s["ammo"]);
    if r["alive"] == true
        && r["weak"] != true
        && f["positions"][format!("{t}_outpost")]["controller"] != t
        && list(&f["zones"][format!("{t}_fortress")]["occupants"]).contains(&r["id"])
    {
        let cost = if r["role"] == "heavy" {
            n(&RULEBOOK["buffs"]["fortress"]["heavy_reserve_per_42mm"])
        } else {
            1.
        };
        ammo += (n(&f["teams"][t]["fortress_ammo"]) / cost).floor();
    }
    v["ammo"] = json!(ammo);
    v["hp"] = json!(n(&s["hp"]).max(0.));
    v["state"] = json!(if r["alive"] != true {
        "down"
    } else if s["invulnerable"] != true {
        "alive"
    } else if r["weak"] == true {
        "weak"
    } else {
        "immune"
    });
    v["cooling"] = json!((n(&r["cooling_rate"]) * (n(&s["cooling"]) - 1.))
        .max(n(&r["cooling_bonus"]))
        .round());
    v["regen"] = json!(regen(f, r, t));
    if r["alive"] == true {
        v["point"] = json!(["x", "y"].map(|k| (100. * n(&s[k])).round() / 100.))
    }
    if r["slot"] == 7 {
        v["posture"] = r["posture"].clone();
        v["enhanced"] = json!(r["posture_enhanced"] == true)
    }
    v
}
fn sample(f: &V, court: &V, t: &str, raw: &V) -> V {
    let mut v = keep(raw, &["coins", "total"]);
    v["tick"] = f["tick"].clone();
    v["robots"] = json!({});
    v["control"] = json!({});
    for r in list(&f["robots"]) {
        let id = r["id"].as_str().unwrap();
        let s = &raw["robots"][id];
        if r["team"] == t && r["role"] != "aerial" && s.is_object() {
            v["robots"][id] = report(f, r, s, t)
        }
    }
    let mut zones = vec![];
    for z in list(&court["zones"]) {
        if !list(&raw["zones"]).contains(&z["id"]) {
            continue;
        }
        let owner = z["owner"].as_str().unwrap_or("");
        let k = z["kind"].as_str().unwrap_or("");
        let allowed = match k {
            "supply" | "high_point" => owner == t,
            "base" | "fortress" | "outpost" | "central" => {
                let p = if matches!(k, "base" | "fortress") {
                    "base"
                } else {
                    "outpost"
                };
                f["positions"][format!("{owner}_{p}")]["controller"] == t
            }
            "highland" | "road" | "tunnel" => true,
            _ => false,
        };
        if allowed {
            let key = match z["id"].as_str().unwrap_or("") {
                "red_road_0" | "red_road_1" => "red_road",
                "blue_road_0" | "blue_road_1" => "blue_road",
                id => id,
            };
            if !zones.contains(&key) {
                zones.push(key)
            }
        }
    }
    v["zones"] = json!(zones);
    if let Some(positions) = f["positions"].as_object() {
        for (key, p) in positions {
            if p["controller"] == t && (p["kind"] == "base" || p["kind"] == "outpost") {
                v["control"][key] = p["control"].clone()
            }
        }
    }
    let armor = &f["adaptive_armor"];
    let a = &armor["teams"][t];
    if !a["center_mm"].is_null() && n(&a["fraction"]) > 0. {
        let size = &armor["size_mm"];
        v["armor"] = json!({"center_mm":a["center_mm"],"radius_mm":(n(&size[0])*n(&size[1])*n(&a["fraction"])/std::f64::consts::PI).sqrt().round()})
    }
    let hit = &raw["hit"];
    if hit["armor"]["owner"] == t {
        v["hit"] = json!({"tick":hit["tick"],"point_mm":hit["armor"]["point_mm"],"region":hit["armor"]["region"]})
    }
    v
}
pub fn project(state: &mut V, side: Option<&str>, cache: &mut V, court: &V) {
    state["radar_side"] = json!(side);
    let f = &mut state["frame"];
    project_frame(f, side, cache, court);
    state["events"] = f["events"].clone();
}
pub fn project_frame(f: &mut V, side: Option<&str>, cache: &mut V, court: &V) {
    if side.is_none_or(|team| !f["radar"][team].is_object()) {
        *cache = V::Null;
    }
    let mut radar = json!({});
    if let Some(t) = side {
        let station = &f["radar"][t];
        if station.is_object() {
            let online = station["online"] == true && station["sent_off"] != true;
            let mut view = keep(
                station,
                &[
                    "online",
                    "sent_off",
                    "level",
                    "blocked",
                    "double",
                    "used",
                    "until",
                    "seconds",
                    "automatic",
                ],
            );
            view["tracks"] = json!({});
            if online {
                for r in list(&f["robots"]) {
                    let id = r["id"].as_str().unwrap();
                    let track = &station["tracks"][id];
                    if r["alive"] == true
                        && r["red_card"] != true
                        && r["role"] != "aerial"
                        && track.is_object()
                    {
                        view["tracks"][id] = keep(track, &["point", "marked", "vulnerability"])
                    }
                }
            }
            let tick = f["tick"].as_u64().unwrap_or_default();
            if tick == 0 || !online || !station["wave"].is_object() || f["status"] != "running" {
                *cache = V::Null
            } else if tick % 2 == 0 {
                *cache = sample(
                    f,
                    court,
                    if t == "red" { "blue" } else { "red" },
                    &station["wave"],
                )
            }
            view["wave"] = cache.clone();
            radar[t] = view;
        }
    }
    f["radar"] = radar;
    if f["adaptive_armor"].is_object() {
        let a = &mut f["adaptive_armor"];
        a["pilot"] = json!(side);
        let mut teams = json!({});
        if let Some(t) = side {
            teams[t] = a["teams"][t].clone()
        }
        a["teams"] = teams;
    }
    if let Some(events) = f["events"].as_array_mut() {
        events.retain_mut(|ev| {
            if ev["kind"] == "tactic" && ev["team"].as_str() != side {
                return false;
            }
            if matches!(
                ev["type"].as_str(),
                Some("armor_selected" | "radar_wave")
            ) && (side.is_none() || ev["team"].as_str() != side)
            {
                return false;
            }
            if ev.get("armor").is_some() && ev["armor"]["owner"].as_str() != side {
                ev.as_object_mut().unwrap().remove("armor");
            }
            true
        })
    }
}
