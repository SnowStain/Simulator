use super::Engine;

// All depths are measured from our own end. No opposing robot state.
pub fn observations(e: &Engine, team: &str, other: &str) -> [f64; 13] {
    let (mut front, mut wing) = (0_f64, 0_f64);
    let (mut count, mut health, mut magazine, mut cannon) = (0., 0., 0., 0.);
    for r in e.robots.iter().filter(|r| {
        r.team == team
            && r.role != "aerial"
            && r.alive
            && !r.weak
            && !r.tipped
            && !r.red_card
            && r.ammo > 0
            && !e.uc_blind(r)
            && (r.role != "heavy" || r.launcher == "installed")
    }) {
        let depth = if team == "red" {
            r.x
        } else {
            e.court.width - r.x
        };
        wing = wing.max(front.min(depth));
        front = front.max(depth);
        count += 1.;
        health += r.hp / r.max_hp;
        if r.role == "heavy" {
            cannon = f64::from(r.ammo.min(60));
        } else {
            magazine += f64::from(r.ammo.min(80));
        }
    }
    let control = |owner: &str| {
        let post = &e.positions[&format!("{owner}_outpost")];
        let sign = if post.controller == team {
            1.
        } else if post.controller == other {
            -1.
        } else {
            0.
        };
        sign * if post.control == "full" { 2. } else { 1. }
    };
    let switch = |v: bool| f64::from(u8::from(v));
    [
        count,
        front,
        wing,
        health,
        magazine,
        cannon,
        control(team),
        control(other),
        switch(e.bases[other].armor_open),
        switch(e.bases[team].armor_open),
        switch(e.runes[team].mode == "large" && e.rune_enabled(team)),
        (e.bases[team].hp - e.bases[other].hp).clamp(-2500., 2500.),
        e.duration - e.time(),
    ]
}

include!("uc_forecast.rs");

#[derive(Default, Debug, Clone, Copy)]
pub(super) struct Outlook {
    pub advance: bool,
    pub relief: bool,
    pub post: bool,
    pub duel: bool,
    pub siege: bool,
    pub attrition: bool,
    pub foothold: bool,
    pub isolated: bool,
}
fn features(x: [f64; 13], previous: Option<[f64; 13]>) -> [f64; 20] {
    let mut result = [0.; 20];
    result[..13].copy_from_slice(&x);
    result[13] = x[1] - x[2];
    if let Some(prior) = previous {
        for (value, i) in result[14..].iter_mut().zip([0, 1, 2, 3, 5, 11]) {
            *value = x[i] - prior[i];
        }
    }
    result
}
fn forecast(x: [f64; 20]) -> Outlook {
    let mut sums = [0u32; 8];
    for &root in ROOTS {
        let mut node = root;
        loop {
            let (feature, threshold, right, values) = NODES[node];
            if feature == x.len() {
                for (v, p) in sums.iter_mut().zip(values) {
                    *v += u32::from(p);
                }
                break;
            }
            // scikit-learn converts observations to float32 before comparison.
            node = if f64::from(x[feature] as f32) <= threshold {
                node + 1
            } else {
                right
            };
        }
    }
    let [advance, relief, post, duel, siege, attrition, foothold, isolated] =
        std::array::from_fn(|i| sums[i] >= LEVELS[i] * ROOTS.len() as u32);
    Outlook {
        advance,
        relief,
        post,
        duel,
        siege,
        attrition,
        foothold,
        isolated,
    }
}

#[derive(Default)]
pub(super) struct Readout {
    next: f64,
    current: Outlook,
    previous: Option<[f64; 13]>,
    // Eight interleaved forecasts retain the trained four-second delta.
    recent: [Option<(u64, [f64; 13])>; 8],
    cursor: usize,
}

impl Readout {
    pub(super) fn sample(
        &mut self,
        e: &Engine,
        team: &str,
        other: &str,
        automatic: bool,
    ) -> Outlook {
        if !automatic || e.time() < 1. {
            *self = Self::default();
            return Outlook::default();
        }
        if e.time() >= self.next {
            let x = observations(e, team, other);
            // Counter-battery duty can interrupt normal sampling for many seconds.
            let rapid = e.ai_difficulty(team) == Some(crate::AiDifficulty::Infinity);
            let prior = if rapid {
                let prior = self.recent[self.cursor].filter(|(tick, _)| e.tick.abs_diff(*tick + 80) <= 2);
                self.recent[self.cursor] = Some((e.tick, x));
                self.cursor = (self.cursor + 1) % self.recent.len();
                prior.map(|(_, sample)| sample)
            } else {
                self.previous.filter(|_| e.time() - self.next < 0.2)
            };
            self.current = forecast(features(x, prior));
            self.previous = Some(x);
            self.next = e.time() + if rapid { 0.5 } else { 4. };
        }
        self.current
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formation_features_keep_the_same_order_as_training() {
        let x = [3., 18., 12., 2., 60., 30., 1., 0., 0., 0., 0., 400., 100.];
        assert_eq!(&features(x, None)[13..], &[6., 0., 0., 0., 0., 0., 0.]);
        let then = [4., 16., 10., 3., 70., 36., 1., 0., 0., 0., 0., 200., 104.];
        assert_eq!(
            &features(x, Some(then))[13..],
            &[6., -1., 2., 2., -1., -6., 200.]
        );
    }

    #[test]
    fn unseen_enemy_pose_does_not_change_forecast_inputs() {
        let mut e = Engine::new_with_terrain(101, 420., "rmuc2027", None, None, true).unwrap();
        let before = observations(&e, "red", "blue");
        for r in e.robots.iter_mut().filter(|r| r.team == "blue") {
            r.x = 4.;
            r.y = 7.;
            r.ammo = 0;
            r.hp = 1.;
        }
        assert_eq!(before, observations(&e, "red", "blue"));
        let mut readout = Readout::default();
        e.tick = 100;
        readout.sample(&e, "red", "blue", true);
        let next = readout.next;
        e.tick += 20;
        readout.sample(&e, "red", "blue", true);
        assert_eq!(readout.next, next);
        let o = readout.sample(&e, "red", "blue", false);
        assert_eq!(readout.next, 0.);
        assert!(
            !(o.relief
                || o.post
                || o.siege
                || o.advance
                || o.duel
                || o.attrition
                || o.foothold
                || o.isolated)
        );
    }
}
