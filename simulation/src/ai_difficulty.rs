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

impl Engine {
    pub fn set_ai_difficulty(&mut self, level: AiDifficulty) {
        if self.tick == 0 && self.season == 2027 && !self.is_rmul() {
            self.ai_difficulty = [Some(level); 2];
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
        self.ai_difficulty = [Some(red), Some(blue)];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
