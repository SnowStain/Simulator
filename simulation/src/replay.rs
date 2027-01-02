//! Read the action log once, then visit the much larger frame array one frame
//! at a time. Both passes use the same file handle and accept any key order.
use rmuc_sim::Engine;
use serde::de::{DeserializeSeed, Deserializer, Error, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fmt,
    fs::File,
    io::{BufReader, Seek},
    path::Path,
};

#[derive(Deserialize)]
struct Log {
    format: String,
    metadata: Value,
    actions: Vec<Value>,
    result: Value,
    #[serde(default, rename = "static")]
    fixed: Value,
}

fn equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            if x == y {
                return true;
            }
            // Accept 0 and 0.0, without rounding distinct integer identifiers.
            if !x.is_f64() && !y.is_f64() {
                return false;
            }
            match (x.as_f64(), y.as_f64()) {
                (Some(l), Some(r)) if l == r => [x, y].iter().all(|v| {
                    v.is_f64()
                        || v.as_i64().is_some_and(|i| i as i128 == l as i128)
                        || v.as_u64().is_some_and(|i| i as i128 == l as i128)
                }),
                _ => false,
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(u, v)| equal(u, v))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, u)| y.get(k).is_some_and(|v| equal(u, v)))
        }
        _ => a == b,
    }
}

struct Check {
    log: Log,
    engine: Engine,
}

impl Check {
    fn frame(&mut self, tick: usize, mut recorded: Value) -> Result<(), &'static str> {
        if tick > 0 {
            self.engine.advance(
                self.log
                    .actions
                    .get(tick - 1)
                    .ok_or("Frame/action count mismatch")?,
            );
        }
        if tick == self.log.actions.len() && self.log.result["reason"] == "stopped" {
            self.engine.finish(None, "stopped");
        }
        let mut actual = if self.log.format == "rmuc-replay-v4" {
            self.engine.dynamic_snapshot()
        } else {
            self.engine.snapshot()
        };
        for f in [&mut recorded, &mut actual] {
            f.get_mut("events")
                .and_then(Value::as_array_mut)
                .ok_or("Missing frame events")?
                .retain(|e| e["type"] != "policy_error");
        }
        equal(&actual, &recorded)
            .then_some(())
            .ok_or("Frame mismatch")
    }
}

impl<'de> DeserializeSeed<'de> for &mut Check {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_seq(self)
    }
}

impl<'de> Visitor<'de> for &mut Check {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("replay with frames")
    }
    fn visit_map<M: MapAccess<'de>>(self, mut m: M) -> Result<(), M::Error> {
        let mut found = false;
        while let Some(key) = m.next_key::<String>()? {
            if key == "frames" {
                if found {
                    return Err(M::Error::duplicate_field("frames"));
                }
                found = true;
                m.next_value_seed(&mut *self)?;
            } else {
                m.next_value::<IgnoredAny>()?;
            }
        }
        if !found {
            return Err(M::Error::missing_field("frames"));
        }
        Ok(())
    }
    fn visit_seq<S: SeqAccess<'de>>(self, mut seq: S) -> Result<(), S::Error> {
        let mut tick = 0;
        while let Some(frame) = seq.next_element::<Value>()? {
            if let Err(reason) = self.frame(tick, frame) {
                return Err(S::Error::custom(match reason {
                    "Frame mismatch" if tick == 0 => "Initial frame mismatch".to_string(),
                    "Frame mismatch" => format!("Replay diverges at tick {tick}"),
                    _ => reason.to_string(),
                }));
            }
            tick += 1;
        }
        if tick != self.log.actions.len() + 1 {
            return Err(S::Error::custom("Frame/action count mismatch"));
        }
        Ok(())
    }
}

pub fn verify(path: &Path) -> Result<Value, String> {
    let mut input = BufReader::new(File::open(path).map_err(|e| e.to_string())?);
    let mut log: Log = serde_json::from_reader(&mut input).map_err(|e| e.to_string())?;
    match log.format.as_str() {
        "rmuc-replay-v1" | "rmuc-replay-v2" => return Ok(Value::Null),
        "rmuc-replay-v3" | "rmuc-replay-v4" => (),
        _ => return Err("Unsupported replay format".into()),
    }
    if log.metadata["season"] != "2027" {
        if let Some(meta) = log.metadata.as_object_mut() {
            for k in [
                "sentry_modes",
                "sentry_manual_confirmation",
                "player_terrain",
            ] {
                meta.remove(k);
            }
        }
    }
    let mut engine = super::initialize(&log.metadata)?;
    if let Some(level) = log.metadata.get("ai_difficulty").filter(|v| !v.is_null()) {
        if log.metadata["ai_difficulty_version"] != rmuc_sim::AI_DIFFICULTY_VERSION {
            return Err("Unsupported AI difficulty version".into());
        }
        engine.set_ai_difficulty(serde_json::from_value(level.clone()).map_err(|e| e.to_string())?);
    }
    if log.metadata["engine_hash"] != engine.engine_hash() {
        return Err("Replay was recorded with a different Rust engine build".into());
    }
    if log.format == "rmuc-replay-v4" {
        let fixed = Value::Object(
            engine
                .static_snapshot()
                .into_iter()
                .map(|(k, v)| (k.to_owned(), v))
                .collect(),
        );
        if !equal(&log.fixed, &fixed) {
            return Err("Initial frame mismatch".into());
        }
    }
    input.rewind().map_err(|e| e.to_string())?;
    let mut check = Check { log, engine };
    let mut d = serde_json::Deserializer::from_reader(input);
    d.deserialize_map(&mut check).map_err(|e| e.to_string())?;
    d.end().map_err(|e| e.to_string())?;
    let digest = check.engine.digest();
    if check.log.result["digest"] != digest {
        return Err("Final digest mismatch".into());
    }
    Ok(
        json!({"verified_ticks":check.log.actions.len(),"digest":digest,"winner":check.engine.snapshot()["winner"]}),
    )
}
