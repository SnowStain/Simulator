//! Small-court policy. These are tactical choices, independent of referee state changes.
//! Never use a team mate's camera to select the automatic sentry's target.
use super::*;
use std::f64::consts::{PI, TAU};

type Point = [f64; 2];

fn separation(a: Point, b: Point) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

fn wrap(a: f64) -> f64 {
    (a + PI).rem_euclid(TAU) - PI
}

impl Engine {
    fn league_plate(&self, r: &Robot, i: usize, origin: [f64; 3]) -> Option<(f64, [f64; 3], usize)> {
        let a = &self.robots[i];
        let rot = Self::camera_rotation(a);
        (0..4)
            .filter_map(|face| {
                let (center, normal, _, _) = physics::armor_axes(a, face);
                let c = rot * center + rapier3d::na::Vector3::new(a.x, a.y, a.z);
                let view = rapier3d::na::Vector3::from(origin) - c;
                let incidence = (rot * normal).dot(&view.normalize());
                if incidence<=0.12 {return None;}
                Some((incidence,self.assist_plate(&r.id,&a.id,face)?,face))
            })
            .max_by(|u, v| u.0.total_cmp(&v.0))
    }

    /// Per-seat driver shared by native matches, recorded actions and offline training.
    pub fn league_action(&self, team: &str, slot: u32) -> Value {
        let Some(r) = self
            .robots
            .iter()
            .find(|r| r.team == team && r.slot == slot)
            .filter(|r| self.court.name == RMUL_MAP && r.alive && !r.red_card && !r.rmul_offline())
        else {
            return json!({});
        };
        let court = &self.court;
        let local = |[x, y]: Point| {
            if team == "red" {
                [x, y]
            } else {
                [court.width - x, court.height - y]
            }
        };
        let here = local([r.x, r.y]);
        let [x, y] = here;
        let zone = |id: &str| {
            let z = court.zones.iter().find(|z| z.id == id).expect("RMUL card");
            [z.x, z.y]
        };
        // Plan in red-side coordinates, then rotate both velocity and aim into world space.
        let deck = court
            .terrain
            .iter()
            .find(|t| t.id == "red_deck")
            .expect("RMUL highland");
        let [cx, cy] = zone("central");
        let home = zone("red_supply");
        let bench = court.spawn_points["red"]["1"];
        let highland = zone("red_highland");
        let heavy = slot == 1;
        let sentry = slot == 7;
        let mounting = heavy && !matches!(r.launcher.as_str(), "fitted" | "installed");
        let supply = r.zone_contacts.contains_key(&format!("{team}_supply"));
        let funds = self.teams[team].resources;
        let mut action = json!({"brake":true, "fire":false});
        if supply && !sentry && funds >= 10. && r.ammo < if heavy { 2 } else { 20 } {
            // Leave half of a fresh 200-coin grant for a team mate who is still at home.
            let units = ((funds / 10.).floor() as u32).min(10);
            action["buy_ammo"] = json!({"amount": if heavy { units } else { units * 10 }});
        }
        if mounting && separation(here, bench) < 0.16 {
            action["install_launcher"] = json!(true);
            action["move"] = json!([0., 0.]);
            return action;
        }
        let closing = self.duration - self.time() < 10.;
        let on_point = r
            .last_raw_zones
            .iter()
            .any(|id| self.zones[id].capture.is_some());
        let heal = !(closing && on_point) && r.hp < r.max_hp * if supply { 0.85 } else { 0.24 };
        let refill =
            !(closing && on_point) && !sentry && r.ammo == 0 && (funds >= 10. || self.tick <= 21);
        let retreat = r.weak || heal || refill || mounting;
        let own = format!("{team}_highland");
        let away = if team == "red" {
            "blue_highland"
        } else {
            "red_highland"
        };
        let mid = &self.zones["central"];
        let base = &self.zones[&own];
        let active = |a: &Robot| a.alive && !a.red_card && !a.rmul_offline();
        let ready = |a: &Robot| active(a) && !a.weak && a.hp >= a.max_hp * 0.24;
        let holds = |a: &Robot, id: &str| a.last_raw_zones.iter().any(|z| z == id);
        let other = |a: &Robot| a.team == team && a.slot != slot && ready(a);
        let climb = r.step_climb_m + 1e-5 >= deck.elevation;
        // Keep the incumbent through the handoff. An absent, weak or disabled
        // sentry must not reserve the highland while its replacement is available.
        let covered = self
            .robots
            .iter()
            .any(|a| other(a) && holds(a, &own) && (!holds(r, &own) || a.slot > slot));
        let reserve = self
            .robots
            .iter()
            .any(|a| other(a) && a.slot > slot && a.step_climb_m + 1e-5 >= deck.elevation);
        let guard = climb && !covered && (!reserve || holds(r, &own));
        let anchor = self.robots.iter().any(|a| other(a) && holds(a, "central"));
        let rival = if team == "red" { "blue" } else { "red" };
        let trailing = self.teams[team].control < self.teams[rival].control;
        let secure = mid.owner.as_deref() == Some(team) && !mid.contested;
        let enemy_card = zone("blue_highland");
        let committed = x > court.width - deck.x - deck.w || holds(r, away);
        let flank = climb
            && !guard
            && !retreat
            && !base.contested
            && (committed
                || (anchor
                    && (secure || trailing && mid.contested)
                    && base.owner.as_deref() == Some(team)));
        let passage = zone("red_tunnel");
        let margin = r.chassis_size_m[0].hypot(r.chassis_size_m[1]) / 2. + 0.16;
        let near = deck.x - margin;
        let far = deck.x + deck.w + margin;
        let lane = deck.y + deck.h + margin;
        let on_deck = x > deck.x && x < deck.x + deck.w && y >= deck.y && y <= deck.y + deck.h;
        let forward = if team == "red" { 1. } else { -1. };
        let yaw0 = if team == "red" { 0. } else { PI };
        // Once inside, finish clearing the side walls even after the second
        // RFID card triggers. Stay folded until the rear clears the roof.
        let inside =
            y < deck.y && x > near && x < far && (x >= deck.x || r.transform_progress > 0.);
        let open = !self.robots.iter().any(|a| {
            other(a) && {
                let [ax, ay] = local([a.x, a.y]);
                ax > near - 0.25 && ax < far && ay < deck.y + 0.16
            }
        });
        let outbound = !retreat
            && !guard
            && x < deck.x
            && y < home[1] + 1.05
            && open
            && !r.crossing_buffs.contains_key("tunnel");
        if r.transform_allowed && !heavy && !on_deck && (inside || outbound) {
            let back = retreat || guard;
            let dy = passage[1] - y;
            let align =
                dy.abs() < 0.055 && r.vy.abs() < 0.26 && wrap(r.heading - yaw0).abs() < 0.14;
            let roof = court
                .obstacles
                .iter()
                .find(|w| w.id == "red_tunnel_roof")
                .expect("RMUL tunnel");
            let clear = if back {
                x < roof.x - margin
            } else {
                x > roof.x + roof.w + margin
            };
            let fold = !clear && (inside || dy.abs() < 0.20);
            let vx = if align && (clear || r.transform_progress > 0.97) {
                if back {
                    -0.65
                } else {
                    0.65
                }
            } else if inside {
                0.
            } else {
                ((near - x) * 1.4 - forward * r.vx * 0.24).clamp(-0.4, 0.4)
            };
            let vy = (dy * 1.8 - forward * r.vy * 0.25).clamp(-0.52, 0.52);
            action["move"] = json!([forward * vx, forward * vy]);
            action["heading"] = json!(yaw0);
            action["aim"] = json!(yaw0);
            action["pitch"] = json!(0.);
            action["transform"] = json!(fold);
            return action;
        }
        if r.transform_allowed {
            action["transform"] = json!(false);
        }
        let spec = &self.specs[&r.role];
        let (origin, _) = physics::muzzle(r);

        // Rank only plates seen by this camera and clear from this muzzle.
        let shot = self
            .robots
            .iter()
            .enumerate()
            .filter(|(_, a)| a.team != team && active(a) && !a.invulnerable && self.visible(r, a))
            .filter_map(|(i, a)| {
                let (incidence, p, face) = self.league_plate(r, i, origin)?;
                let range = separation(here, local([a.x, a.y]));
                let threat = if holds(a, &own) {
                    6.
                } else if holds(a, "central") && !secure {
                    4.
                } else if flank && holds(a, away) {
                    5.
                } else {
                    0.
                };
                let finish = if a.hp <= spec.damage {
                    4.
                } else {
                    1. - a.hp / a.max_hp
                };
                let score = threat + finish + incidence * 1.5
                    - range * 0.55
                    - wrap((a.y - r.y).atan2(a.x - r.x) - r.aim).abs();
                Some((score, a, (p,face)))
            })
            .max_by(|u, v| u.0.total_cmp(&v.0));
        // Space the two firing lanes inside the central card. Back off to
        // cool, and only press forward with cover or to interrupt a capture.
        let pressure = mid.contested
            || mid.owner.as_deref() == Some(rival)
            || mid
                .capture
                .as_ref()
                .is_some_and(|c| if team == "red" { c.blue > 0 } else { c.red > 0 });
        let mut center = if heavy {
            [cx - 0.88, cy + 0.66]
        } else {
            [cx - 0.32, cy - 0.73]
        };
        if sentry {
            center = [cx - 0.65, cy + 0.04];
        }
        if let Some((_, foe, _)) = shot {
            let [fx, fy] = local([foe.x, foe.y]);
            let hot = r.heat + spec.heat_per_shot * 2. > r.max_heat;
            let advance = pressure && (anchor || trailing) && !heavy;
            let spacing = if hot || heavy || r.hp < 0.45 * r.max_hp {
                3.4
            } else if advance {
                1.65
            } else {
                2.45
            };
            center[0] = (fx - spacing).clamp(cx - 0.96, cx + if advance { 0.58 } else { 0. });
            let dodge = (self.time() * 2.6 + slot as f64).sin();
            center[1] = (center[1] + 0.32 * dodge + 0.18 * (cy - fy)).clamp(cy - 1.06, cy + 1.06);
        } else if pressure && !heavy {
            center[0] = cx + 0.15;
        }
        let objective = if mounting {
            bench
        } else if retreat {
            [
                home[0]
                    + if heavy {
                        -0.32
                    } else if sentry {
                        -0.1
                    } else {
                        0.38
                    },
                home[1] + if sentry { -0.35 } else { 0.4 },
            ]
        } else if guard && holds(r, &own) && shot.is_some() {
            [highland[0], highland[1] + 0.34 * (self.time() * 3.7).sin()]
        } else if guard {
            highland
        } else if flank {
            enemy_card
        } else {
            center
        };
        let mut target = objective;
        let approaching = guard && !retreat && x < deck.x;
        // Turn in free space. A sideways bumper pressed into the riser
        // prevents both front supports from seating on the same edge.
        let aligning = heavy && approaching && r.rear_slide_m.unwrap_or(0.) == 0.
            && (wrap(r.heading - yaw0).abs() > 0.04 || r.angular_velocity[2].abs() > 0.2);
        let mut climb_yaw = None;
        // Mirror the central approach into the home deck frame. The card
        // centre is behind the rail. Stay in the opening until the rear clears.
        let rail = court.obstacles.iter().find(|w| w.id == "red_rail").expect("RMUL rail");
        let gap_y = (rail.y + rail.h + deck.y + deck.h) / 2.;
        let leaving_away = heavy && !flank && x > court.width - far + 0.12;
        let leaving_home = heavy && !guard && !retreat && on_deck;
        let from_edge = |[u, v]: Point| if flank || leaving_away {
            [court.width - u, court.height - v]
        } else {
            [u, v]
        };
        let [u, v] = from_edge(here);
        let bypass_home = x < far - 0.12 && (x < deck.x + deck.w || y > lane - 0.24);
        let rail_entry = heavy && !retreat && (guard || flank && !bypass_home)
            && !leaving_away && u > rail.x - margin;
        let entry_yaw = if flank { yaw0 } else { PI - yaw0 };
        if leaving_home || leaving_away {
            target = if u < deck.x + deck.w && (v - gap_y).abs() > 0.12 {
                from_edge([highland[0], gap_y])
            } else {
                from_edge([far, gap_y])
            };
        } else if rail_entry {
            let outside = u >= deck.x + deck.w;
            let ready = (v - gap_y).abs() < 0.07 && r.vy.abs() < 0.18
                && wrap(r.heading - entry_yaw).abs() < 0.04 && r.angular_velocity[2].abs() < 0.2;
            if outside && !ready && r.rear_slide_m.unwrap_or(0.) == 0. {
                target = from_edge([far, gap_y]);
            } else {
                target = from_edge([highland[0], gap_y]);
                if outside {
                    climb_yaw = Some(entry_yaw);
                }
            }
        } else if retreat && on_deck {
            target = [near, highland[1]];
        } else if retreat && x > near + 0.12 {
            target = if x > deck.x + deck.w && y < lane - 0.18 {
                [far, lane]
            } else {
                [near, lane]
            };
        } else if approaching {
            if aligning || (y - highland[1]).abs() > 0.16 {
                target = [near, highland[1]];
            } else {
                climb_yaw = Some(yaw0);
            }
        } else if guard && !retreat && x >= deck.x + deck.w {
            if (y - highland[1]).abs() > 0.16 {
                target = [far, highland[1]];
            } else {
                climb_yaw = Some(PI - yaw0);
            }
        } else if !guard && !retreat && bypass_home {
            target = if x < deck.x && y < lane - 0.15 {
                [near, lane]
            } else {
                [far, lane]
            };
        } else if flank && !committed {
            if (y - enemy_card[1]).abs() > 0.16 {
                target = [court.width - far, enemy_card[1]];
            } else {
                climb_yaw = Some(yaw0);
            }
        }

        let goal = local(target);
        let d = separation(here, target);
        let mut motion = [(goal[0] - r.x) - 0.21 * r.vx, (goal[1] - r.y) - 0.21 * r.vy];
        let norm = motion[0].hypot(motion[1]).max(0.01);
        let throttle = (d * 1.15).min(if heavy && target != objective {
            0.52
        } else if guard && !retreat {
            0.58
        } else {
            0.78
        });
        for v in &mut motion {
            *v *= throttle / norm;
        }
        let stop_distance = if rail_entry { 0.04 } else { 0.09 };
        if d < stop_distance {
            motion = [0., 0.];
        }
        for a in self
            .robots
            .iter()
            .filter(|a| a.team == team && a.slot != slot && active(a))
        {
            let gap = (r.x - a.x).hypot(r.y - a.y).max(0.01);
            if gap < 0.83 && d > 0.14 {
                let weight = (0.83 - gap) * 2.1 / gap;
                motion[0] += (r.x - a.x) * weight;
                motion[1] += (r.y - a.y) * weight;
            }
        }
        action["move"] = json!(motion);
        if rail_entry {
            action["heading"] = json!(entry_yaw);
        } else if approaching && (heavy || sentry) || guard && holds(r, &own) && sentry || climb_yaw.is_some() {
            // Strafe with both front tracks facing the lip.
            action["heading"] = json!(climb_yaw.unwrap_or(yaw0));
        } else if d > 0.14 {
            action["heading"] = json!((goal[1] - r.y).atan2(goal[0] - r.x));
        }
        if climb_yaw.is_some()
            || !heavy && guard && !retreat && on_deck && (x - highland[0]).abs() > 0.35
            || !heavy && flank && committed && x < enemy_card[0]
        {
            action["climb"] = json!(1.);
        }
        let aim_at = local(if guard {
            [cx, cy]
        } else if flank {
            enemy_card
        } else if base.contested {
            highland
        } else {
            [cx + 1.2, cy - 0.65]
        });
        action["aim"] = json!((aim_at[1] - r.y).atan2(aim_at[0] - r.x));
        if r.weak || r.ammo == 0 || mounting || r.transform_progress > 0. || climb_yaw.is_some()
            || rail_entry || leaving_home || leaving_away
            || heavy && approaching && !(supply && r.launcher == "fitted") {
            return action;
        }
        // Hold the spine up across aim corrections, occlusion and spin bursts.
        // Tracking alone never requests a round.
        if r.dual_launcher.is_some() {
            if retreat {
                return action;
            }
            action["track_launcher"] = json!(true);
        }
        if let Some((_, foe, (p,face))) = shot {
            action["plate_lock"]=json!({"id":foe.id,"face":face});
            let dist_to = |p: &[f64; 3]| dist(origin[0], origin[1], p[0], p[1]);
            let speed = self.robot_models[&r.design_slot().to_string()]["muzzle_speed_mps"]
                .as_f64()
                .unwrap_or(spec.projectile_speed);
            let flight = dist_to(&p) / speed;
            let dx = p[0] - origin[0] + flight * (foe.vx - r.vx);
            let dy = p[1] - origin[1] + flight * (foe.vy - r.vy);
            let dz = p[2] - origin[2] + flight * (foe.vz - r.vz + 4.905 * flight);
            let yaw = dy.atan2(dx);
            let pitch = dz.atan2(dx.hypot(dy));
            action["aim"] = json!(yaw);
            action["pitch"] = json!(pitch);
            let tolerance = (0.105 / dist_to(&p)).clamp(0.018, 0.09);
            let in_range = !heavy
                || dist_to(&p) < 5.2
                || foe.hp <= spec.damage
                || closing
                || r.launcher == "fitted";
            action["fire"] = json!(
                in_range
                    && wrap(yaw - r.aim).abs() < tolerance
                    && (pitch - r.pitch).abs() < tolerance.min(0.065)
                    && (r.launcher == "fitted"
                        || r.heat + spec.heat_per_shot * if heavy { 1. } else { 2. } <= r.max_heat)
            );
        } else if r.launcher == "fitted" && supply {
            // Fire the required confirmation round on the range before departing.
            action["aim"] = json!(if team == "red" { PI / 2. } else { -PI / 2. });
            action["pitch"] = json!(-0.16);
            action["fire"] = json!(true);
        }
        // Keep world-space aim while rotating the chassis. Chest launchers
        // need a stationary firing window to bring the whole body to bear.
        let hit = r.armor_hit_times.iter().any(|&t| t > r.death_time && self.time() - t < 1.6);
        if !retreat && !approaching && action["climb"].is_null() && target == objective
            && (on_point || hit || shot.is_some()) && r.launcher != "fitted"
            && (r.dual_launcher.is_none() || shot.is_none() || self.time() % 2.5 < 0.5)
        {
            let model = &self.robot_models[&r.design_slot().to_string()];
            let rate = (model["turret_yaw_rate_rad_s"].as_f64().unwrap() * 55.).round() / 100.;
            if rate > 0. {
                action.as_object_mut().unwrap().remove("heading");
                action["yaw_rate"] = json!(rate);
                if r.dual_launcher.is_some() {
                    action["fire"] = json!(false);
                }
            }
        }
        action
    }
}
