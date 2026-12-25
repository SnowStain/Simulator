//! Per-airframe orders. A strategy streams steering updates at 10 Hz, but dispatch
//! is paid once per sortie or structure change, never once per steering sample.
use super::*;

// sdk.strike_plan's approach distance and the bundled ram controllers' hover tolerances.
const STANDOFF: f64 = 0.9;
const DASH_STANDOFF: f64 = 0.45;
const POSITION_TOLERANCE: f64 = 0.07;
const HOVER_SPEED: f64 = 0.35;

// Timed final approach to the assigned cradle. Join the pad from the same
// side as the strategy's gantry exit, clear of the upright beside the pad.
#[derive(Clone)]
pub(crate) struct Homeward {
    start: [f64; 3],
    via: [f64; 3],
    depart: f64,
    align: f64,
    descend: f64,
    charge_s: f64,
}

impl Drone {
    fn recall(&mut self, now: f64, arena: &Arena, team: &str, cfg: &Value) {
        let h = &arena.hangars[team];
        let (x, y) = (n(h, "x"), n(h, "y"));
        let (dx, dy) = (x - n(&arena.rune, "x"), y - n(&arena.rune, "y"));
        let side = if (self.y - y) * dx - (self.x - x) * dy < 0.0 { -1.0 } else { 1.0 };
        let offset = 0.6 * side / dx.hypot(dy).max(1e-9);
        let align = now + n(cfg, "return_s");
        let descend = align + n(cfg, "align_s");
        self.land_at = descend + n(cfg, "descent_s");
        self.mission = Mission::Idle;
        self.approach = Some(Homeward {
            start: [self.x, self.y, self.z],
            via: [self.dock[0] - dy * offset, self.dock[1] + dx * offset, n(cfg, "ceiling_m") - 0.1],
            depart: now,
            align,
            descend,
            charge_s: n(cfg, "charge_s"),
        });
    }

    // The flight clock runs from liftoff through touchdown, independent of
    // changing attack, patrol and intercept orders.
    pub(crate) fn guided_return(&mut self, now: f64) -> Option<[f64; 3]> {
        let home = self.approach.as_ref()?;
        let ease = |t: f64| {
            let t = t.clamp(0., 1.);
            t * t * (3. - 2. * t)
        };
        let lerp = |a: [f64; 3], b: [f64; 3], t: f64| std::array::from_fn(|j| a[j] + (b[j] - a[j]) * t);
        let above = [self.dock[0], self.dock[1], home.via[2]];
        if active_until(home.align, now) {
            let t = (now - home.depart) / (home.align - home.depart);
            let mut p = lerp(home.start, home.via, ease(t));
            // Gain clearance before crossing the tower or the field barriers.
            p[2] = home.start[2] + (home.via[2] - home.start[2]) * ease(now - home.depart);
            return Some(p);
        }
        if active_until(home.descend, now) {
            return Some(lerp(home.via, above, ease((now - home.align) / (home.descend - home.align))));
        }
        if active_until(self.land_at, now) {
            return Some(lerp(above, self.dock, ease((now - home.descend) / (self.land_at - home.descend))));
        }
        self.charge_until = self.land_at + home.charge_s;
        self.state = "docked".into();
        self.approach = None;
        self.land_at = 0.;
        self.launch_until = 0.;
        Some(self.dock)
    }

    pub(crate) fn can_intercept(&self, now: f64) -> bool {
        self.state == "flying"
            && self.approach.is_none()
            && !active_until(self.recover_until, now)
            && matches!(self.mission, Mission::Positioning { until, .. } if !active_until(until,now))
    }

    pub(super) fn update_flight_phase(&mut self, now: f64) {
        let (phase, end) = if self.state == "disabled" || self.state == "down" {
            ("", 0.)
        } else if let Some(h) = &self.approach {
            if active_until(h.align, now) {
                ("return", h.align)
            } else if active_until(h.descend, now) {
                ("align", h.descend)
            } else {
                ("descend", self.land_at)
            }
        } else if active_until(self.charge_until, now) {
            ("charge", self.charge_until)
        } else if active_until(self.launch_until, now) {
            ("launch", self.launch_until)
        } else if active_until(self.recover_until, now) {
            ("recover", self.recover_until)
        } else {
            match &self.mission {
                Mission::Dispatch { until, .. } => ("dispatch", *until),
                Mission::Positioning { until, .. } if active_until(*until, now) => ("position", *until),
                Mission::OnStation { recognize_at, .. } if active_until(*recognize_at, now) => {
                    ("wait", *recognize_at)
                }
                Mission::OnStation { ready_at, .. } if active_until(*ready_at, now) => ("recognize", *ready_at),
                _ => ("", 0.),
            }
        };
        if self.flight_phase != phase {
            self.flight_phase = phase.into();
        }
        self.phase_until = end;
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Site {
    outpost: bool,
    side: &'static str,
}

#[derive(Clone)]
pub(super) struct Station {
    site: Site,
    point: [f64; 3],
}

#[derive(Clone, Default)]
pub(super) enum Mission {
    #[default]
    Idle,
    Dispatch {
        until: f64,
        order: Value,
    },
    Returning {
        order: Value,
    },
    Positioning {
        until: f64,
        station: Option<Station>,
    },
    OnStation {
        station: Station,
        recognize_at: f64,
        ready_at: f64,
    },
}

#[cfg(test)]
impl Drone {
    pub(crate) fn ready_at_outpost(&mut self, side: &'static str, point: [f64; 3]) {
        [self.x, self.y, self.z] = point;
        self.state = "flying".into();
        self.mission = Mission::OnStation {
            station: Station { site: Site { outpost: true, side }, point },
            recognize_at: 0.0,
            ready_at: 0.0,
        };
    }
}

impl Mission {
    pub(super) fn ready_target(&self, now: f64) -> Option<(bool, &'static str)> {
        match self {
            Self::OnStation { station, ready_at, .. } if !active_until(*ready_at, now) => {
                Some((station.site.outpost, station.site.side))
            }
            _ => None,
        }
    }

    pub(super) fn repeat(&mut self, recovered: f64, wait: f64, recognition: f64) {
        if let Self::OnStation { recognize_at, ready_at, .. } = self {
            *recognize_at = recovered + wait;
            *ready_at = *recognize_at + recognition;
        }
    }
}

fn waypoint(cmd: &Value) -> Option<[f64; 3]> {
    let [x, y, z] = cmd["goto"].as_array()?.as_slice() else { return None };
    Some([x.as_f64()?, y.as_f64()?, z.as_f64()?])
}

fn returning(cmd: &Value) -> bool {
    cmd["dock"] == true || cmd["land"] == true
}

impl Site {
    // Measure from the armor ring, not the instantaneous face of a rotating plate.
    // Two plates of one outpost therefore share the same recovery cycle.
    fn station(self, engine: &Engine, b: &Base, d: &Drone, goal: Option<[f64; 3]>) -> Option<Station> {
        let (dx, dy) = (d.x - b.x, d.y - b.y);
        let distance = dx.hypot(dy);
        let plates = engine.field_plates_2027(b, self.outpost);
        let gap = |p: &structures::Plate, point: [f64; 3]| {
            let radius = (p.center[0] - b.x).hypot(p.center[1] - b.y);
            let r = (point[0] - b.x).hypot(point[1] - b.y);
            (r - radius).hypot(point[2] - p.center[2])
        };
        let pos = [d.x, d.y, d.z];
        let plate = plates.iter().min_by(|a, b| gap(a, pos).total_cmp(&gap(b, pos)))?;
        if gap(plate, pos) > STANDOFF + POSITION_TOLERANCE {
            return None;
        }
        let point = if let Some(g) = goal {
            if !plates.iter().any(|p| gap(p, g) <= STANDOFF + POSITION_TOLERANCE) {
                return None;
            }
            g
        } else {
            // A velocity-only order has no waypoint. Brake in front of the armor
            // so holding full forward cannot pin the drone to it before the dash.
            let radius = (plate.center[0] - b.x).hypot(plate.center[1] - b.y);
            let scale = (radius + DASH_STANDOFF) / distance.max(1e-9);
            [b.x + dx * scale, b.y + dy * scale, plate.center[2]]
        };
        Some(Station { site: self, point })
    }
}

impl Engine {
    fn drone_station(&self, team: &str, d: &Drone, goal: Option<[f64; 3]>) -> Option<Station> {
        for side in ["red", "blue"] {
            let b = &self.outposts[side];
            if b.hp > 0.0 && b.owner.as_deref() != Some(team) {
                let site = Site { outpost: true, side };
                if let Some(station) = site.station(self, b, d, goal) {
                    return Some(station);
                }
            }
        }
        let side = opponent(team);
        let b = &self.bases[side];
        if b.hp > 0.0 {
            return Site { outpost: false, side }.station(self, b, d, goal);
        }
        None
    }

    pub(super) fn drone_orders(&mut self, i: usize, rpc: &mut Value) {
        if !rpc.is_object() {
            *rpc = json!({});
        }
        if rpc.get("drones").is_some_and(|v| !v.is_object()) {
            rpc["drones"] = json!({});
        }
        let now = self.time();
        let cfg = &self.sim["drone_impact"];
        let (delay, travel) = (n(cfg, "command_delay_s"), n(cfg, "positioning_s"));
        let (wait, recognition) = (n(cfg, "wait_s"), n(cfg, "recognition_s"));
        let flight = &self.sim["drone_flight"];
        let home_s = n(flight, "return_s") + n(flight, "align_s") + n(flight, "descent_s");
        let team = self.robots[i].team.clone();
        for k in 0..self.robots[i].drones.len() {
            let r = &self.robots[i];
            let d = &r.drones[k];
            if !r.alive || d.state == "disabled" || d.battery_wh <= 0.0 {
                continue;
            }
            let key = d.index.to_string();
            if d.approach.is_some() || active_until(d.charge_until, now) {
                rpc["drones"][key] = Value::Null;
                continue;
            }
            if d.state == "flying" && d.land_at > 0.0 && !active_until(d.land_at - home_s, now) {
                self.robots[i].drones[k].recall(now, &self.arena, &team, flight);
                rpc["drones"][key] = Value::Null;
                continue;
            }
            let cmd = &rpc["drones"][&key];
            let goal = waypoint(cmd);
            let steering =
                cmd["launch"] == true || goal.is_some() || cmd["move"].as_array().is_some_and(|v| v.len() == 3);
            let recall = returning(cmd);
            let near = if matches!(d.mission, Mission::Positioning { .. } | Mission::OnStation { .. })
                && d.state == "flying"
                && r.drone_mode == "attack"
                && !recall
            {
                self.drone_station(&r.team, d, goal)
            } else {
                None
            };
            let d = &mut self.robots[i].drones[k];
            if active_until(d.recover_until, now) {
                if let Mission::OnStation { station, .. } = &d.mission {
                    rpc["drones"][key] = json!({"goto":station.point});
                } else {
                    rpc["drones"][key] = Value::Null;
                }
                continue;
            }
            if d.state != "flying" {
                if recall || !matches!(d.mission, Mission::Dispatch { .. }) {
                    d.mission = Mission::Idle;
                }
                if recall {
                    rpc["drones"][key] = Value::Null;
                    continue;
                }
            }
            // A recall cancels attack clearance. Returning to attack is a new order.
            let changed = match &d.mission {
                Mission::Dispatch { order, .. } | Mission::Returning { order } => {
                    (steering || recall)
                        && (returning(order) != recall
                            || (recall && (order["land"] == true) != (cmd["land"] == true)))
                }
                Mission::OnStation { station, .. } => near.as_ref().map(|s| s.site) != Some(station.site),
                Mission::Positioning { .. } => recall,
                Mission::Idle => false,
            };
            if changed {
                d.mission = Mission::Idle;
            }
            match &mut d.mission {
                Mission::Idle if steering || recall => {
                    d.mission = Mission::Dispatch { until: now + delay, order: cmd.clone() };
                    rpc["drones"][key] = Value::Null;
                }
                Mission::Idle => {
                    if !cmd.is_null() {
                        rpc["drones"][key] = Value::Null;
                    }
                }
                Mission::Returning { order } => rpc["drones"][key] = order.clone(),
                Mission::Dispatch { until, order } => {
                    if steering || recall {
                        *order = cmd.clone();
                    }
                    if active_until(*until, now) {
                        rpc["drones"][key] = Value::Null;
                    } else {
                        let outgoing = order.take();
                        if outgoing["dock"] == true {
                            d.recall(now, &self.arena, &team, flight);
                            rpc["drones"][key] = Value::Null;
                            continue;
                        }
                        let next = if outgoing["land"] == true {
                            Mission::Returning { order: outgoing.clone() }
                        } else {
                            if d.state != "flying" {
                                d.launch_until = now + n(flight, "launch_s");
                                d.land_at = now + n(flight, "sortie_s");
                            }
                            Mission::Positioning { until: now.max(d.launch_until) + travel, station: None }
                        };
                        rpc["drones"][key] = outgoing;
                        d.mission = next;
                    }
                }
                Mission::Positioning { until, station } => {
                    let Some(near) = near else {
                        *station = None;
                        continue;
                    };
                    // A moving plate may produce a different waypoint every policy
                    // tick. Settle at one approach point before tracking the plate.
                    if station.as_ref().map(|s| s.site) != Some(near.site) {
                        *station = Some(near);
                    }
                    let hold = station.as_ref().unwrap();
                    let [x, y, z] = hold.point;
                    rpc["drones"][key] = json!({"goto":hold.point});
                    if !active_until(*until, now)
                        && (d.x - x).hypot(d.y - y).hypot(d.z - z) <= POSITION_TOLERANCE
                        && d.vx.hypot(d.vy) <= HOVER_SPEED
                    {
                        d.mission = Mission::OnStation {
                            station: hold.clone(),
                            recognize_at: now + wait,
                            ready_at: now + wait + recognition,
                        };
                    }
                }
                Mission::OnStation { station, recognize_at, ready_at } => {
                    if active_until(*recognize_at, now) || (active_until(*ready_at, now) && goal.is_none()) {
                        rpc["drones"][key] = json!({"goto":station.point});
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn order(m: &mut Engine, i: usize, tick: u64, cmd: Value) -> Value {
        m.tick = tick;
        let mut rpc = json!({"drones":{"1":cmd}});
        m.drone_orders(i, &mut rpc);
        rpc["drones"]["1"].take()
    }

    #[test]
    fn drone_late_arrival_starts_wait_only_after_settling_and_recall_cancels_it() {
        let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
        let i = m.robots.iter().position(|r| r.id == "red-6").unwrap();
        let plate = Engine::structure_plates_2027(&m.outposts["blue"], true)[0];
        let hold = [
            plate.center[0] + DASH_STANDOFF * plate.normal[0],
            plate.center[1] + DASH_STANDOFF * plate.normal[1],
            plate.center[2],
        ];
        let go = json!({"goto":hold});
        assert!(order(&mut m, i, 0, go.clone()).is_null());
        assert_eq!(order(&mut m, i, 60, Value::Null), go);
        m.robots[i].drones[0].state = "flying".into();
        assert_eq!(order(&mut m, i, 200, go.clone()), go);
        assert!(matches!(m.robots[i].drones[0].mission, Mission::Positioning { .. }));
        let d = &mut m.robots[i].drones[0];
        [d.x, d.y, d.z] = hold;
        d.vx = 2.0;
        assert_eq!(order(&mut m, i, 220, go.clone()), go);
        m.robots[i].drones[0].vx = 0.0;
        let tracking = json!({"goto":[hold[0], hold[1] + 0.1, hold[2]]});
        assert_eq!(order(&mut m, i, 240, tracking.clone()), go);
        assert_eq!(order(&mut m, i, 279, tracking.clone()), go);
        assert_eq!(order(&mut m, i, 280, tracking.clone()), tracking);
        assert!(m.robots[i].drones[0].mission.ready_target(15.99).is_none());
        assert_eq!(m.robots[i].drones[0].mission.ready_target(16.0), Some((true, "blue")));
        let dock = json!({"dock":true});
        assert!(order(&mut m, i, 300, dock.clone()).is_null());
        assert!(m.robots[i].drones[0].mission.ready_target(16.0).is_none());
        assert!(order(&mut m, i, 359, dock.clone()).is_null());
        assert!(order(&mut m, i, 360, Value::Null).is_null());
        assert!(m.robots[i].drones[0].approach.is_some());
        assert!(order(&mut m, i, 361, go).is_null());
    }

    #[test]
    fn drone_dispatch_position_wait_recognize_and_repeat() {
        let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
        let i = m.robots.iter().position(|r| r.id == "red-6").unwrap();
        let launch = json!({"launch":true});
        assert!(order(&mut m, i, 0, launch.clone()).is_null());
        assert!(order(&mut m, i, 59, launch.clone()).is_null());
        assert_eq!(order(&mut m, i, 60, Value::Null), launch);
        let plate = Engine::structure_plates_2027(&m.outposts["blue"], true)[0];
        let [x, y, z] = plate.center;
        let [nx, ny, _] = plate.normal;
        let hold = [x + nx * DASH_STANDOFF, y + ny * DASH_STANDOFF, z];
        let d = &mut m.robots[i].drones[0];
        d.state = "flying".into();
        [d.x, d.y, d.z] = hold;
        let go = json!({"goto":hold});
        let dash = json!({"move":[-nx,-ny,0.0]});
        assert_eq!(order(&mut m, i, 219, go.clone()), go);
        assert!(matches!(m.robots[i].drones[0].mission, Mission::Positioning { .. }));
        assert_eq!(order(&mut m, i, 220, dash.clone()), go);
        assert!(matches!(
            m.robots[i].drones[0].mission,
            Mission::OnStation { recognize_at: 13.0, ready_at: 15.0, .. }
        ));
        for tick in [259, 260, 299] {
            assert_eq!(order(&mut m, i, tick, dash.clone()), go);
        }
        assert_eq!(order(&mut m, i, 300, dash.clone()), dash);
        let d = &mut m.robots[i].drones[0];
        [d.x, d.y, d.z] = [x + nx * 0.03, y + ny * 0.03, z];
        [d.vx, d.vy] = [-nx * 3.0, -ny * 3.0];
        m.drone_strikes();
        assert_eq!(m.robots[i].drones[0].strikes, 1);
        assert_eq!(m.robots[i].drones[0].recover_until, 18.0);
        for tick in [301, 359, 360, 399, 400, 439] {
            assert_eq!(order(&mut m, i, tick, dash.clone()), go);
            let d = &mut m.robots[i].drones[0];
            [d.vx, d.vy] = [-nx * 3.0, -ny * 3.0];
            m.drone_strikes();
            assert_eq!(m.robots[i].drones[0].strikes, 1);
        }
        assert_eq!(order(&mut m, i, 440, dash.clone()), dash);
        m.drone_strikes();
        assert_eq!(m.robots[i].drones[0].strikes, 2);
        let base = Engine::structure_plates_2027(&m.bases["blue"], false)[0];
        let change = json!({"goto":base.center});
        assert!(order(&mut m, i, 500, change.clone()).is_null());
        assert!(order(&mut m, i, 559, change.clone()).is_null());
        // The new order would become executable at 28 s, exactly the return
        // deadline. The flight clock takes precedence over that dispatch.
        assert!(order(&mut m, i, 560, change).is_null());
        let d = &m.robots[i].drones[0];
        assert!(d.approach.is_some());
        assert_eq!(d.land_at, 43.0);
    }

    #[test]
    fn drone_switch_between_structures_repeats_dispatch_and_positioning() {
        let mut m = Engine::new(42, 420.0, "rmuc2027").unwrap();
        let i = m.robots.iter().position(|r| r.id == "red-6").unwrap();
        let p = Engine::structure_plates_2027(&m.outposts["blue"], true)[0];
        m.robots[i].drones[0].ready_at_outpost("blue", p.center);
        let base = Engine::structure_plates_2027(&m.bases["blue"], false)[0];
        let change = json!({"goto":base.center});
        assert!(order(&mut m, i, 300, change.clone()).is_null());
        assert!(order(&mut m, i, 359, change.clone()).is_null());
        assert_eq!(order(&mut m, i, 360, change.clone()), change);
        assert!(matches!(m.robots[i].drones[0].mission, Mission::Positioning { until: 23.0, .. }));
    }
}
