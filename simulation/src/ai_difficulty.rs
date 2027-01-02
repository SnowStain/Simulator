//! A match property, never a command, robot stat or referee multiplier.
use super::Engine;
use serde::{Deserialize, Serialize};

pub const AI_DIFFICULTY_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiDifficulty {
    Group,
    #[default]
    Top16,
    Top8,
    Final,
    Infinity,
}

impl AiDifficulty {
    pub const fn index(self) -> usize {
        match self {
            Self::Group => 0,
            Self::Top16 => 1,
            Self::Top8 => 2,
            Self::Final => 3,
            Self::Infinity => 4,
        }
    }

    // Extra pressure comes from the commander and ground crews. Aircraft
    // and darts retain the final's measured observation and guidance errors.
    pub(crate) fn air_index(self) -> usize {
        self.index().min(Self::Final.index())
    }
}

/// A single value remains the wire format for equal teams and old games.
/// Reject incomplete pairs instead of silently weakening one side.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TeamDifficulty {
    pub red: AiDifficulty,
    pub blue: AiDifficulty,
}

impl TeamDifficulty {
    pub fn parse(raw: &serde_json::Value) -> Result<Self, String> {
        let level = |v: &serde_json::Value| {
            if !v.is_string() { return Err("无效的 AI 难度".to_owned()); }
            serde_json::from_value::<AiDifficulty>(v.clone()).map_err(|_| "无效的 AI 难度".to_owned())
        };
        if let Some(pair) = raw.as_object() {
            if pair.len() != 2 { return Err("需分别指定红蓝两方的 AI 难度".into()); }
            Ok(Self { red: level(&raw["red"])?, blue: level(&raw["blue"])? })
        } else {
            let both = level(raw)?;
            Ok(Self { red: both, blue: both })
        }
    }

    pub fn value(self) -> serde_json::Value {
        if self.red == self.blue { serde_json::json!(self.red) }
        else { serde_json::json!({"red":self.red,"blue":self.blue}) }
    }
}

impl Engine {
    pub fn set_ai_difficulty(&mut self, level: AiDifficulty) {
        self.set_team_difficulty(TeamDifficulty { red: level, blue: level });
    }

    pub fn set_team_difficulty(&mut self, levels: TeamDifficulty) {
        if self.tick == 0 && self.season == 2027 && !self.is_rmul() {
            self.ai_difficulty = [Some(levels.red), Some(levels.blue)];
        }
    }

    // Unconfigured engines keep their original behavior, including old recordings.
    pub fn ai_difficulty(&self, team: &str) -> Option<AiDifficulty> {
        match team {
            "red" => self.ai_difficulty[0],
            "blue" => self.ai_difficulty[1],
            _ => None,
        }
    }

    #[cfg(feature = "uc-review")]
    pub fn review_ai_pair(&mut self, red: AiDifficulty, blue: AiDifficulty) {
        assert!(self.tick == 0 && self.season == 2027 && !self.is_rmul());
        self.set_team_difficulty(TeamDifficulty { red, blue });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asymmetric_teams_validate_and_lock_as_one_setting() {
        use serde_json::json;
        let mut e = Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
        let mixed=json!({"red":"infinity","blue":"group"});
        let levels=TeamDifficulty::parse(&mixed).unwrap();
        assert_eq!(levels.value(),mixed);
        assert_eq!(TeamDifficulty::parse(&json!({"blue":"top8","red":"top8"})).unwrap().value(),json!("top8"));
        for value in [json!({"red":"group"}),json!({"red":"final","blue":"bad"}),
            json!({"red":"final","blue":"top8","extra":true}),json!(["top8","top8"])] {
            assert!(TeamDifficulty::parse(&value).is_err());
        }
        e.set_team_difficulty(levels);
        e.tick=1;
        e.set_ai_difficulty(AiDifficulty::Top8);
        assert_eq!(e.ai_difficulty("red"),Some(AiDifficulty::Infinity));
        assert_eq!(e.ai_difficulty("blue"),Some(AiDifficulty::Group));
    }

    #[test]
    fn strict_levels_and_match_lock() {
        let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        assert_eq!(e.ai_difficulty("red"), None);
        for (i, key) in ["group", "top16", "top8", "final", "infinity"].iter().enumerate() {
            let level: AiDifficulty = serde_json::from_value(serde_json::json!(key)).unwrap();
            assert_eq!(level.index(), i);
            assert_eq!(level.air_index(), i.min(3));
            assert_eq!(serde_json::json!(level), *key);
            e.set_ai_difficulty(level);
            for team in ["red", "blue"] {
                assert_eq!(e.ai_difficulty(team), Some(level));
            }
        }
        assert!(serde_json::from_str::<AiDifficulty>(r#""top4""#).is_err());
        e.tick = 1;
        e.set_ai_difficulty(AiDifficulty::Group);
        assert_eq!(e.ai_difficulty("red"), Some(AiDifficulty::Infinity));
    }
}
