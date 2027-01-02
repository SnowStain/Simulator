//! Counter a lob using a witnessed launch or the descending shot at our base.
use super::*;

pub(super) struct Threat {
    id: String,
    report: Option<P>,
    high: bool,
    until: f64,
}

// Infantry close from the front and outside. The sentry cuts the retreat
// while the heavy covers from the card. All points are team relative.
const PRESS: [[P; 4]; 2] = [
    [[17.2, 5.65], [19.85, 5.45], [16.1, 4.65], [17.2, 7.15]],
    [[17.2, 8.75], [20.05, 9.4], [15.35, 10.1], [17.2, 7.15]],
];

pub(super) fn incoming<'a>(e:&'a Engine,team:&str,other:&str)->Option<&'a crate::Projectile>{
    let base=&e.bases[team];
    e.projectiles.iter().find(|p|{
        if p.team!=other || p.role!="heavy" {return false;}
        let speed=p.vx.hypot(p.vy);
        let (x,y)=(base.x-p.x,base.y-p.y);
        speed>=1. && p.vz<=-0.30*speed && x.hypot(y)<=4.
            && x*p.vx+y*p.vy>0. && (x*p.vy-y*p.vx).abs()<=speed*(base.radius+0.25)
    })
}

impl Side {
    pub(super) fn check_incoming(&mut self, e: &Engine, team: &str, other: &str) {
        let now = e.time();
        if self.counter.as_ref().is_some_and(|c| now >= c.until) {
            self.counter = None;
        }
        if let Some(p)=incoming(e,team,other) {
            // The shell gives the approach lane, never the hidden shooter's pose.
            if let Some(c) = self.counter.as_mut().filter(|c| c.id == p.source) {
                c.until = now + 12.;
            } else {
                self.counter = Some(Threat {
                    id: p.source.clone(),
                    report: None,
                    high: if team == "red" { p.vy < 0. } else { p.vy > 0. },
                    until: now + 12.,
                });
            }
        }
    }

    pub(super) fn observe_gun(&mut self, e: &Engine, team: &str, r: &Robot) {
        let base = &e.bases[team];
        let d = distance(pos(r), [base.x, base.y]);
        if !r.alive || r.invulnerable || r.launcher != "installed" || d < 11. {
            if self.counter.as_ref().is_some_and(|c| c.id == r.id) {
                self.counter = None;
            }
            return;
        }
        let now = e.time();
        let (_, axis) = crate::physics::muzzle(r);
        let forward = axis[0] * (base.x - r.x) + axis[1] * (base.y - r.y);
        if now - r.last_shot_time < 0.8
            && axis[2] > 0.24
            && forward > 0.99 * d * axis[0].hypot(axis[1])
        {
            self.counter = Some(Threat {
                id: r.id.clone(),
                report: Some(pos(r)),
                high: if team == "red" {
                    r.y > base.y
                } else {
                    r.y < base.y
                },
                until: now + 12.,
            });
        } else if let Some(c) = self.counter.as_mut().filter(|c| c.id == r.id) {
            c.report = Some(pos(r));
        }
    }

    pub(super) fn counterattack(
        &mut self,
        e: &Engine,
        team: &str,
        bots: &[&Robot],
        orders: &mut BTreeMap<String, Order>,
    ) {
        let threat = self.counter.as_ref().unwrap();
        self.battery = None;
        self.formation = formation::Formation::default();
        self.formation.prepare = true;
        self.formation.strike = true;
        self.clash = clash::Clash::suppression();
        self.regroup = None;
        self.flank = None;
        self.raid = None;
        self.anchor = None;
        self.fort_guard = None;
        self.focus = Some(threat.id.clone());
        let paid = self.buy_back(e, team, bots, true, true, true);
        let line = &PRESS[usize::from(threat.high)];
        let watch = threat
            .report
            .or_else(|| self.tracks.get(&threat.id).map(|m| m.p))
            .unwrap_or_else(|| {
                let [x, y] = line[1];
                if team == "red" {
                    [x, y]
                } else {
                    [e.court.width - x, e.court.height - y]
                }
            });
        for r in bots {
            let index = match r.role.as_str() {
                "heavy" => 3,
                "sentry" => 2,
                _ if r.slot == 4 => 1,
                _ => 0,
            };
            let job = self.unavailable(e, r, paid).unwrap_or("suppress");
            orders.insert(
                r.id.clone(),
                Order {
                    fire_target:None,
                    job,
                    points: if job == "suppress" {
                        &line[index..=index]
                    } else {
                        HOME
                    },
                    focus: self.focus.clone(),
                    watch: Some(watch),
                    visible: self.visible.remove(&r.slot).unwrap_or_default(),
                    pursue: None,
                    reserve: 0,
                    save_for_heavy: false,
                    defer_reload: false,
                    refill_at: None,
                    captain: self.captain,
                    crossfire_interval: None,
                    scout_focus: self.recon.live(&threat.id, e.time()),
                },
            );
        }
    }
}

#[test]
fn only_descending_base_fire_commits_the_group_and_the_order_expires() {
    let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
    e.tick = 4000;
    let b = &e.bases["red"];
    e.projectiles.push(crate::Projectile {
        id: 10000,
        source: "blue-1".into(),
        team: "blue".into(),
        role: "heavy".into(),
        x: b.x + 3.,
        y: b.y - 0.55,
        z: 2.4,
        vx: -13.,
        vy: 2.4,
        vz: -1.,
        remaining: 1.,
        damage: 100.,
        radius: 0.02125,
        deployed: false,
    });
    let mut c = Commander::with_modes(&e, &serde_json::Value::Null);
    let plan = |c: &mut Commander, e: &Engine| c.plan(e, |r| r.team == "red", |_| false);
    plan(&mut c, &e);
    assert!(c.sides[0].counter.is_none());
    e.projectiles[0].vz = -6.;
    plan(&mut c, &e);
    let support = c.fire_support("red");
    assert!(support.strike && support.engaged && support.terminal);
    assert!(c.orders["red-3"].visible.is_empty());
    assert_ne!(c.orders["red-3"].points, c.orders["red-4"].points);
    e.projectiles.clear();
    e.tick += 200;
    plan(&mut c, &e);
    assert_eq!(c.orders["red-3"].job, "suppress");
    e.tick += 41;
    plan(&mut c, &e);
    assert!(c.orders.values().all(|o| o.job != "suppress"));
}
