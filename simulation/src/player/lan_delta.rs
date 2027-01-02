//! A socket's baseline is the previous *sent* projection, never the last
//! simulation tick. The watch channel can skip ticks while waiting for ACKs.
use super::{json, Arc, V};
use std::{collections::VecDeque, sync::{OnceLock, Weak}};

type Events = VecDeque<(u64, Arc<V>)>;

#[derive(Default)]
pub struct Recent(Events);

pub struct View {
    revision: u64,
    pub(super) state: V,
    recent: Events,
    full: OnceLock<String>,
    adjacent: [OnceLock<BinaryDelta>; 2],
}

struct BinaryDelta {
    base: Weak<View>,
    header: String,
    pose: Vec<u8>,
    watch: OnceLock<axum::extract::ws::Message>,
}

impl Recent {
    // Called only after intel::project, with a separate buffer for each side.
    pub fn publish(&mut self, state: V, revision: u64) -> Arc<View> {
        while self
            .0
            .front()
            .is_some_and(|(r, _)| revision.saturating_sub(*r) > 40)
        {
            self.0.pop_front();
        }
        let recent = self.0.clone();
        if state["events"]
            .as_array()
            .is_some_and(|events| !events.is_empty())
        {
            self.0
                .push_back((revision, Arc::new(state["events"].clone())));
        }
        Arc::new(View {
            revision,
            state,
            recent,
            full: OnceLock::new(),
            adjacent: Default::default(),
        })
    }
}

pub(super) fn message(state: &V) -> String {
    #[derive(serde::Serialize)]
    struct Snapshot<'a> {
        r#type: &'static str,
        state: &'a V,
    }
    serde_json::to_string(&Snapshot {
        r#type: "snapshot",
        state,
    })
    .unwrap()
}

impl View {
    pub fn full(&self) -> String {
        self.full.get_or_init(|| message(&self.state)).clone()
    }

    // Each projected state belongs to exactly one side or to spectators.
    // A weak base avoids retaining a chain of views for an entire round.
    fn adjacent_from(&self, before: &Arc<View>, compact: bool) -> Option<&BinaryDelta> {
        if before.revision.checked_add(1) != Some(self.revision) {
            return None;
        }
        let shared = self.adjacent[usize::from(compact)].get_or_init(|| {
            let mut pose = Vec::new();
            let header = delta(before, self, Some(&mut pose), compact)
                .as_ref().map_or_else(|| self.full(), message);
            BinaryDelta { base: Arc::downgrade(before), header, pose, watch: OnceLock::new() }
        });
        (shared.base.as_ptr() == Arc::as_ptr(before)).then_some(shared)
    }
}

// Keep numbers, nested objects and arrays exact. A disappearing key cannot
// be expressed by an object spread, so use a replacement in that case.
fn changes(old: &V, new: &V, skip: &[&str]) -> Option<V> {
    let (old, new) = (old.as_object()?, new.as_object()?);
    let mut retained = 0;
    let mut diff = serde_json::Map::new();
    for (key, value) in new {
        let before = old.get(key);
        retained += usize::from(before.is_some());
        if !skip.contains(&key.as_str()) && before != Some(value) {
            diff.insert(key.clone(), value.clone());
        }
    }
    (retained == old.len()).then_some(V::Object(diff))
}

// Binary pose v1. Indices refer only to the previous projection on this
// socket. Object keys are ASCII sorted, arrays keep their original order.
// Shape changes use JSON literals. Numbers retain the full JS f64 value.
const POSE: [&str; 5] = ["robots", "outposts", "runes", "projectiles", "radar"];

fn uint(mut n: usize, out: &mut Vec<u8>) {
    while n >= 128 {
        out.push((n as u8 & 127) | 128);
        n >>= 7;
    }
    out.push(n as u8);
}

// Version 2 tags 5..7 replace that many low bytes of the previous f64.
// Keep all bits, including the sign of zero. A new value still uses tag 3.
fn patch_value(old: &V, new: &V, skip: usize, out: &mut Vec<u8>, compact: bool) {
    let tag = skip * 8;
    if let Some(number) = new.as_f64() {
        if compact {
            if let Some(prior) = old.as_f64() {
                let changed = prior.to_bits() ^ number.to_bits();
                let width = 8 - (changed.leading_zeros() as usize / 8).min(3);
                if width < 8 {
                    uint(tag + width, out);
                    out.extend_from_slice(&number.to_le_bytes()[..width]);
                    return;
                }
            }
        }
        uint(tag + 3, out);
        out.extend(number.to_le_bytes());
        return;
    }
    let mut pos = 0;
    match (old, new) {
        (V::Array(a), V::Array(b)) if a.len() == b.len() => {
            if !b.is_empty() && b.iter().all(|v| v.as_f64().is_some()) && a.iter().zip(b).all(|(x,y)| x != y) {
                uint(tag + 4, out);
                for v in b { out.extend(v.as_f64().unwrap().to_le_bytes()); }
                return;
            }
            uint(tag + 2, out);
            for (i, (x, y)) in a.iter().zip(b).enumerate() {
                if x != y {
                    patch_value(x, y, i - pos, out, compact);
                    pos = i + 1;
                }
            }
        }
        (V::Object(a), V::Object(b)) if a.keys().eq(b.keys()) &&
            a.keys().all(|key| key.is_ascii() && key != "__proto__") && a.keys().is_sorted() => {
            uint(tag + 2, out);
            for (i, (x, y)) in a.values().zip(b.values()).enumerate() {
                if x != y {
                    patch_value(x, y, i - pos, out, compact);
                    pos = i + 1;
                }
            }
        }
        _ => {
            let text = new.to_string();
            uint(tag + 1, out);
            uint(text.len(), out);
            out.extend_from_slice(text.as_bytes());
            return;
        }
    }
    out.push(0);
}

pub fn packet(text: String, patch: Vec<u8>) -> axum::extract::ws::Message {
    use axum::extract::ws::Message;
    if patch.is_empty() {
        return Message::Text(text.into());
    }
    let mut data = Vec::with_capacity(4 + text.len() + patch.len());
    data.extend((text.len() as u32).to_le_bytes());
    data.extend_from_slice(text.as_bytes());
    data.extend(patch);
    let mut bytes = (data.len() as u32).to_le_bytes().to_vec();
    bytes.extend(miniz_oxide::deflate::compress_to_vec(&data, 1));
    Message::Binary(bytes.into())
}

fn delta(before: &View, next: &View, patch: Option<&mut Vec<u8>>, compact: bool) -> Option<V> {
    let (old, new) = (&before.state, &next.state);
    if before.revision >= next.revision
        || old["match_id"] != new["match_id"]
        || old["radar_side"] != new["radar_side"]
        || old["metadata"] != new["metadata"]
        || new["busy"] != true
    {
        return None;
    }
    let (a, b) = (&old["frame"], &new["frame"]);
    let (prev, bots) = (a["robots"].as_array()?, b["robots"].as_array()?);
    if prev.len() != bots.len() {
        return None;
    }
    let mut frame = changes(a, b, if patch.is_some() { &POSE } else { &["robots"] })?;
    if let Some(out) = patch {
        let mut pos = 0;
        for (i, key) in POSE.iter().enumerate() {
            if a.get(*key) != b.get(*key) {
                patch_value(&a[*key], &b[*key], i - pos, out, compact);
                pos = i + 1;
            }
        }
        out.push(0);
    } else {
        frame["robots"] = V::Array(
        prev.iter()
            .zip(bots)
            .map(|(left, right)| {
                if left["id"] == right["id"] {
                    if let Some(patch) = changes(left, right, &[]) {
                        let mut entry = V::Object(Default::default());
                        entry["patch"] = patch;
                        return entry;
                    }
                }
                json!({"replace":right})
            })
            .collect(),
        );
    }
    let mut state = V::Object(
        new.as_object()?
            .iter()
            .filter(|(k, _)| !matches!(k.as_str(), "frame" | "metadata"))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
    );
    state["frame"] = frame;
    state["base_revision"] = json!(before.revision);
    Some(state)
}

#[cfg(test)]
fn encode(next: &Arc<View>, previous: &mut Option<Arc<View>>) -> String {
    encode_wire(next, previous, None, false)
}

pub fn encode_wire(next: &Arc<View>, previous: &mut Option<Arc<View>>, patch: Option<&mut Vec<u8>>, compact: bool) -> String {
    if let (Some(before), Some(out)) = (previous.as_ref(), patch) {
        if let Some(shared) = next.adjacent_from(before, compact) {
            out.extend_from_slice(&shared.pose);
            *previous = Some(next.clone());
            return shared.header.clone();
        }
        return encode_view(next, previous, true, Some(out));
    }
    encode_view(next, previous, true, None)
}

// Spectators have no private acknowledgements. Compress the common frame once.
pub fn spectator(next: &Arc<View>, previous: &mut Option<Arc<View>>, compact: bool) -> axum::extract::ws::Message {
    if let Some(shared) = previous.as_ref().and_then(|before| next.adjacent_from(before, compact)) {
        *previous = Some(next.clone());
        return shared.watch.get_or_init(|| packet(shared.header.clone(), shared.pose.clone())).clone();
    }
    let mut pose = Vec::new();
    packet(encode_view(next, previous, true, Some(&mut pose)), pose)
}

pub fn encode_full(next: &Arc<View>, previous: &mut Option<Arc<View>>) -> String {
    encode_view(next, previous, false, None)
}

fn encode_view(next: &Arc<View>, previous: &mut Option<Arc<View>>, use_delta: bool, patch: Option<&mut Vec<u8>>) -> String {
    let Some(before) = previous.replace(next.clone()) else {
        return next.full();
    };
    let mut state = if use_delta { delta(&before, next, patch, false) } else { None };
    // Keep recent combat events across backpressure, even if the frame itself
    // needs a full reset. Leave frame.events scoped to the current tick.
    if next.revision > before.revision.saturating_add(1)
        && before.state["match_id"] == next.state["match_id"]
        && before.state["radar_side"] == next.state["radar_side"]
    {
        let mut skipped: Vec<V> = next
            .recent
            .iter()
            .filter(|(r, _)| *r > before.revision)
            .flat_map(|(_, events)| events.as_array().unwrap().iter().cloned())
            .collect();
        if !skipped.is_empty() {
            let s = state.get_or_insert_with(|| next.state.clone());
            if let Some(events) = s["events"].as_array_mut() {
                skipped.append(events);
                *events = skipped;
            }
        }
    }
    state.as_ref().map_or_else(|| next.full(), message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_cache_requires_the_same_baseline_and_keeps_late_events() {
        let mut history = Recent::default();
        let sample = |revision, hp, side| json!({"revision":revision,"match_id":"game",
            "busy":true,"radar_side":side,"events":[{"tick":revision}],
            "frame":{"robots":[{"id":"red-3","hp":hp}]}});
        let first = history.publish(sample(1,300,"watch"),1);
        let second = history.publish(sample(2,250,"watch"),2);
        let third = history.publish(sample(3,240,"watch"),3);
        let a = spectator(&third, &mut Some(second.clone()), true);
        let b = spectator(&third, &mut Some(second.clone()), true);
        assert_eq!(a,b);
        assert!(matches!(a, axum::extract::ws::Message::Binary(_)));
        let other = Recent::default().publish(sample(2,310,"red"),2);
        assert!(matches!(spectator(&third,&mut Some(other), true), axum::extract::ws::Message::Text(_)));
        let mut pose = Vec::new();
        let header = encode_wire(&third, &mut Some(first), Some(&mut pose), true);
        let raw: V = serde_json::from_str(&header).unwrap();
        assert_eq!(raw["state"]["base_revision"],1);
        assert_eq!(raw["state"]["events"],json!([{"tick":2},{"tick":3}]));
        assert_eq!(encode_full(&third,&mut None),third.full());
        drop(second);
        assert!(third.adjacent[1].get().unwrap().base.upgrade().is_none());
    }

    fn receive(wire: &str, previous: &V) -> V {
        let mut raw: V = serde_json::from_str(wire).unwrap();
        assert_eq!(raw["type"], "snapshot");
        let mut state = raw["state"].take();
        if let Some(base) = state.as_object_mut().unwrap().remove("base_revision") {
            assert_eq!(base, previous["revision"]);
            state["metadata"] = previous["metadata"].clone();
            let mut frame = previous["frame"].clone();
            for (key, value) in state["frame"].as_object().unwrap() {
                if key != "robots" {
                    frame[key] = value.clone();
                    continue;
                }
                for (robot, change) in frame["robots"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .zip(value.as_array().unwrap())
                {
                    if let Some(patch) = change["patch"].as_object() {
                        robot.as_object_mut().unwrap().extend(patch.clone());
                    } else {
                        *robot = change["replace"].clone();
                    }
                }
            }
            state["frame"] = frame;
        }
        state
    }

    #[test]
    fn full_driver_recovers_skipped_kill_once_without_changing_the_current_frame() {
        let mut history = Recent::default();
        let mut last = None;
        let sample = |tick, events: V| json!({"match_id":"a","revision":tick,"radar_side":"red",
            "frame":{"tick":tick,"events":events},"events":events});
        let kill = json!({"tick":2,"id":"2:0","type":"destroy","killer":"red-3","robot":"blue-4"});
        let hit = json!({"tick":3,"id":"3:0","type":"hit","source":"red-3","robot":"blue-7"});
        let first = history.publish(sample(1,json!([])),1);
        encode_full(&first,&mut last);
        history.publish(sample(2,json!([kill])),2);
        let third = history.publish(sample(3,json!([hit])),3);
        let packet: V = serde_json::from_str(&encode_full(&third,&mut last)).unwrap();
        assert_eq!(packet["state"]["events"],json!([kill,hit]));
        assert_eq!(packet["state"]["frame"],third.state["frame"]);
        assert!(packet["state"].get("base_revision").is_none());
        assert_eq!(encode_full(&third,&mut None),third.full());
        let fourth = history.publish(sample(4,json!([])),4);
        assert_eq!(encode_full(&fourth,&mut last),fourth.full());
    }

    #[test]
    fn coalesced_frames_keep_events_and_deleted_keys_reset_cleanly() {
        let mut history = Recent::default();
        let mut last = None;
        let sample = |tick| {
            json!({"match_id":"a","busy":true,"revision":tick,"metadata":{"season":"2027"},
            "frame":{"tick":tick,"radar":{"red":{"online":true}},"robots":[{"id":"red-3","hp":120,"temporary":true}]},
            "events":[{"tick":tick}]})
        };
        let first = history.publish(sample(1), 1);
        assert_eq!(first.full(), encode(&first, &mut last));
        history.publish(sample(2), 2);
        let mut third = sample(3);
        third["frame"]["robots"][0]
            .as_object_mut()
            .unwrap()
            .remove("temporary");
        third["frame"]["radar"] = json!({});
        let current = history.publish(third.clone(), 3);
        let wire = encode(&current, &mut last);
        assert!(wire.contains("replace"));
        third["events"] = json!([{"tick":2},{"tick":3}]);
        assert_eq!(receive(&wire, &first.state), third);
        // A fresh connection never inherits another receiver's backlog.
        assert_eq!(encode(&current, &mut None), current.full());
        let mut reset = sample(4);
        reset["frame"].as_object_mut().unwrap().remove("radar");
        let current = history.publish(reset, 4);
        assert_eq!(encode(&current, &mut last), current.full());
        for (field, value) in [
            ("metadata", V::Null),
            ("radar_side", json!("blue")),
            ("busy", json!(false)),
        ] {
            let prev = history.publish(sample(5), 5);
            let mut next = sample(6);
            next[field] = value;
            let current = history.publish(next, 6);
            assert_eq!(encode(&current, &mut Some(prev)), current.full());
        }
    }

    #[test]
    fn projected_live_frames_round_trip_without_rounding_or_changing_radar() {
        let mut engine =
            rmuc_sim::Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        let court = engine.snapshot()["court"].clone();
        let mut history = Recent::default();
        let (mut cache, mut last, mut previous) = (V::Null, None, V::Null);
        let (mut full_bytes, mut mobile_bytes) = (0, 0);
        for tick in 1..=24 {
            engine.advance(&json!({"player_drive":true,"player_field":true,"red":{"3":{"move":[1,0],"fire":true}},"blue":{"4":{"move":[0,1]}}}));
            let mut state = json!({"revision":tick,"busy":true,"match_id":"game","metadata":{"season":"2027"},"frame":engine.dynamic_snapshot()});
            crate::intel::project(&mut state, Some("red"), &mut cache, &court);
            let next = history.publish(state, tick);
            let wire = encode(&next, &mut last);
            previous = receive(&wire, &previous);
            assert_eq!(previous, next.state);
            full_bytes += next.full().len();
            mobile_bytes += wire.len();
        }
        eprintln!("24 projected snapshots, bytes: full={full_bytes}, mobile={mobile_bytes}");
        assert!(mobile_bytes * 2 < full_bytes);
    }
}
