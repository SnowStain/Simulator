//! Decide where a moving-target hit can swing a ground fight. Only the
//! commander's recent contacts supply enemy positions and remaining health.
use super::*;

#[derive(Default)]
pub(super) struct Clash {
    forming: bool,
    engaged: bool,
    terminal: bool,
}

impl Clash {
    pub(super) fn suppression() -> Self {
        Self { forming: true, engaged: true, terminal: true }
    }
}

pub(crate) struct FireSupport {
    pub(crate) prepare: bool,
    pub(crate) strike: bool,
    pub(crate) forming: bool,
    pub(crate) engaged: bool,
    pub(crate) terminal: bool,
}

impl Side {
    pub(super) fn update_clash(&mut self, e: &Engine, team: &str) {
        let now = e.time();
        self.clash = Clash::default();
        let fresh = || self.tracks.values().filter(|m| now - m.seen < 1.5);
        let mut best = None;
        for center in fresh() {
            let p = center.predict(now);
            // Do not add up unrelated duels on opposite sides of the field.
            let group = fresh().filter(|m| distance(m.predict(now), p) < 5.);
            let enemies = group.clone().count();
            if enemies < 2 {
                continue;
            }
            let mut allies = 0;
            let mut engaged = false;
            for r in e.robots.iter().filter(|r| {
                r.team == team
                    && r.role != "aerial"
                    && r.alive
                    && !r.red_card
                    && !r.weak
                    && !r.tipped
                    && !r.main_offline()
                    && !e.uc_blind(r)
                    && (r.role != "heavy" || r.launcher == "installed")
                    && (r.ammo > 0 || now - r.last_damage_time < 1.5)
            }) {
                let d = distance(pos(r), p);
                if d > 9.5 {
                    continue;
                }
                allies += 1;
                engaged |=
                    d < 5.5 || d < 8. && now - r.last_damage_time.max(r.last_shot_time) < 1.5;
            }
            // A defending survivor can still benefit when outnumbered at home.
            let depth = if team == "red" {
                p[0]
            } else {
                e.court.width - p[0]
            };
            if allies < 2 && !(allies == 1 && depth < 12.) {
                continue;
            }
            let rank = (engaged, enemies, allies);
            if best.is_some_and(|old| old >= rank) {
                continue;
            }
            best = Some(rank);
            // Prefer the more reliable 20% hit when it already clears the
            // low-health opponents. Pay for a 50% attempt to turn a close
            // duel into a kill, or to break a healthy concentration.
            let weak = group.clone().filter(|m| m.hp <= 0.2).count();
            let extra = group.filter(|m| m.hp > 0.2 && m.hp <= 0.5).count();
            self.clash = Clash {
                forming: true,
                engaged,
                terminal: extra > weak || weak == 0 && (enemies >= 3 || enemies > allies),
            };
        }
    }
}

impl Commander {
    pub(crate) fn fire_support(&self, team: &str) -> FireSupport {
        let side = &self.sides[usize::from(team == "blue")];
        let (prepare, strike) = match &side.battery {
            // Escorts can still request fire through a real clash while
            // the heavy is installing, en route or waiting to respawn.
            Some(b) => (b.ready, b.ready),
            None => (side.formation.prepare, side.formation.strike),
        };
        FireSupport {
            prepare,
            strike,
            forming: side.clash.forming,
            engaged: side.clash.engaged,
            terminal: side.clash.terminal,
        }
    }
}

#[test]
fn ai_clash_opens_for_reports_then_waits_for_contact() {
    use serde_json::json;
    let mut e = Engine::new(42, 420., "rmuc2027").unwrap();
    let mut c = Commander::default();
    let order = |e: &Engine, c: &Commander| {
        let mut cmd = json!({});
        e.command_ai_hangars(&json!({"red":{"6":"ai"}}), &mut cmd, c);
        cmd["commander"]
            .as_array()
            .and_then(|rows| rows.iter().find(|row| row["slot"] == 8))
            .map(|v| v["action"].clone())
    };
    e.tick = (30. / crate::DT) as u64;
    let stage = |e: &mut Engine| {
        for r in e
            .robots
            .iter_mut()
            .filter(|r| r.team == "red" && r.role != "aerial")
        {
            r.x = 6.;
            r.y = 6.;
            r.ammo = 100;
        }
    };
    stage(&mut e);
    let update = |c: &mut Commander, e: &Engine, x: f64, hp: f64| {
        let side = &mut c.sides[0];
        for (id, y) in [("blue-3", 6.), ("blue-4", 7.)] {
            side.tracks.insert(
                id.to_owned(),
                Track {
                    p: [x, y],
                    v: [0.; 2],
                    seen: e.time(),
                    hp,
                },
            );
        }
        side.update_clash(e, "red");
    };
    update(&mut c, &e, 14.5, 0.15);
    assert_eq!(order(&e, &c), Some(json!({"dart_open":"random_moving"})));
    update(&mut c, &e, 14.5, 0.45);
    assert_eq!(order(&e, &c), Some(json!({"dart_open":"terminal_moving"})));
    let mut cmd = json!({});
    e.command_ai_hangars(&json!({"red":{"6":"ai"}}), &mut cmd, &c);
    e.advance(&cmd);
    stage(&mut e);
    e.tick = (37. / crate::DT) as u64;
    update(&mut c, &e, 14.5, 0.45);
    assert_eq!(order(&e, &c), None);
    update(&mut c, &e, 10., 0.45);
    assert_eq!(order(&e, &c), Some(json!({"dart_fire":true})));
    e.tick += (2. / crate::DT) as u64;
    c.sides[0].update_clash(&e, "red");
    assert_eq!(order(&e, &c), None);
    c.sides[0].tracks.get_mut("blue-3").unwrap().seen = e.time();
    c.sides[0].update_clash(&e, "red");
    assert_eq!(order(&e, &c), None);
}
