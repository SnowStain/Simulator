//! Confirmation belongs to the observer and the command seat. Tracking, movement,
//! plate visibility, collision and the referee continue at their normal rates.
use super::*;

#[derive(Default)]
pub(super) struct Tempo {
    designation: Option<(String, u64)>,
    contacts: [Option<Contact>; 8],
}

struct Contact {
    target: usize,
    acquired: u64,
    seen: u64,
}

impl Tempo {
    // Exchange one shared fire mission at a time. Retain a valid earlier
    // designation during confirmation, never resurrect a stale sighting.
    pub(super) fn designate(&mut self, e: &Engine, team: &str, id: Option<&str>, urgent: bool) -> bool {
        let (Some(level), Some(id)) = (e.ai_difficulty(team), id) else {
            self.designation = None;
            return true;
        };
        if self.designation.as_ref().is_none_or(|(old, _)| old != id) {
            self.designation = Some((id.into(), e.tick));
        }
        let since = self.designation.as_ref().unwrap().1;
        let delay = [48, 30, 16, 8, 2][level.index()];
        urgent || e.tick >= since + delay
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AiDifficulty::*;
    use serde_json::json;

    #[test]
    fn a_blocked_order_releases_the_local_gun_without_moving_the_pair() {
        let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        e.set_ai_difficulty(Top16);
        let a = e.source_index["red-3"];
        let b = e.source_index["blue-4"];
        e.robots[a].ammo = 50;
        e.robots[b].invulnerable = false;
        e.robots[b].x = e.robots[a].x + 3.;
        e.robots[b].y = e.robots[a].y;
        let r = &e.robots[a];
        let mut c = Commander::default();
        c.plan(&e, |_| true, |_| false);
        let order = c.orders.get_mut(&r.id).unwrap();
        order.job = "cover";
        order.points = SIEGE;
        order.focus = Some("blue-3".into());
        order.fire_target = Some("blue_base".into());
        order.visible = vec!["blue-4".into()];
        c.select_local_target(&e, r, &json!({}));
        assert_eq!(c.orders[&r.id].fire_target.as_deref(), Some("blue_base"));
        c.select_local_target(&e, r, &json!({"blue-4":{"id":"blue-4","face":0}}));
        let o = &c.orders[&r.id];
        assert_eq!(o.fire_target.as_deref(), Some("blue-4"));
        assert_eq!(
            (o.job, o.points, o.focus.as_deref()),
            ("cover", SIEGE, Some("blue-3"))
        );
    }

    #[test]
    fn crossfire_requires_a_joint_sighting_and_an_armed_partner() {
        let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        let ids = ["red-3", "red-4"];
        let enemy = e.source_index["blue-4"];
        let point = e.source_index[ids[0]];
        e.robots[enemy].x = e.robots[point].x + 3.;
        e.robots[enemy].y = e.robots[point].y;
        for id in ids {
            e.robots[e.source_index[id]].ammo = 70;
        }
        let mut c = Commander::default();
        c.plan(&e, |_| true, |_| false);
        for id in ids {
            let o = c.orders.get_mut(id).unwrap();
            o.visible = vec!["blue-4".into()];
            o.focus = Some("blue-4".into());
            o.fire_target = o.focus.clone();
        }
        let bots = ids.map(|id| &e.robots[e.source_index[id]]);
        c.orders.get_mut(ids[1]).unwrap().visible.clear();
        c.coordinate_bursts(&e, Final, &bots);
        assert!(c.orders[ids[0]].crossfire_interval.is_none());
        c.orders.get_mut(ids[1]).unwrap().visible.push("blue-4".into());
        c.coordinate_bursts(&e, Final, &bots);
        assert_eq!(c.orders[ids[0]].crossfire_interval, Some(0.15));
        c.coordinate_bursts(&e, Infinity, &bots);
        assert_eq!(c.orders[ids[0]].crossfire_interval, Some(0.08));
        c.orders.get_mut(ids[0]).unwrap().crossfire_interval = None;
        e.robots[e.source_index[ids[1]]].ammo = 0;
        let bots = ids.map(|id| &e.robots[e.source_index[id]]);
        c.coordinate_bursts(&e, Final, &bots);
        assert!(c.orders[ids[0]].crossfire_interval.is_none());
    }

    #[test]
    fn staged_reaction_does_not_delay_urgent_orders_or_a_visible_structure() {
        for (level, delay, shot) in [(Group, 48, 11), (Top16, 30, 6), (Top8, 16, 3), (Final, 8, 0), (Infinity, 2, 0)] {
            let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
            e.set_ai_difficulty(level);
            let mut c = Commander::default();
            let tempo = &mut c.sides[0].tempo;
            e.tick = 200;
            assert!(!tempo.designate(&e, "red", Some("blue-3"), false));
            e.tick += delay - 1;
            assert!(!tempo.designate(&e, "red", Some("blue-3"), false));
            e.tick += 1;
            assert!(tempo.designate(&e, "red", Some("blue-3"), false));
            assert!(tempo.designate(&e, "red", Some("blue-4"), true));
            for i in 0..=shot {
                let mut a = json!({"plate_lock":{"id":"blue-4","face":i%4},"fire":true});
                c.confirm_contact(&e, &e.robots[e.source_index["red-3"]], &mut a);
                assert_eq!(a["fire"], i == shot);
                e.tick += 1;
            }
            let mut a = json!({"plate_lock":{"id":"blue_base","face":3},"fire":true});
            c.confirm_contact(&e, &e.robots[e.source_index["red-1"]], &mut a);
            assert_eq!(a["fire"], true);
        }
    }
}

impl Commander {
    // Spend more of the carried load when a second armed teammate has
    // independently sighted the designated enemy. No speculative fire.
    pub(super) fn coordinate_bursts(&mut self, e: &Engine, level: crate::AiDifficulty, bots: &[&Robot]) {
        for r in bots.iter().filter(|r| r.role == "infantry" && r.ammo > 20) {
            let Some(o) = self.orders.get(&r.id) else { continue };
            let Some(id) = o.fire_target.as_ref().filter(|id| o.visible.contains(id)) else {
                continue;
            };
            if o.focus.as_ref() != Some(id)
                || !bots.iter().any(|m| {
                    m.slot != r.slot
                        && m.ammo > 0
                        && self
                            .orders
                            .get(&m.id)
                            .is_some_and(|a| a.fire_target.as_ref() == Some(id) && a.visible.contains(id))
                })
            {
                continue;
            }
            let Some(&i) = e.source_index.get(id) else {
                continue;
            };
            if distance(pos(r), pos(&e.robots[i])) <= 9.5 {
                self.orders.get_mut(&r.id).unwrap().crossfire_interval =
                    Some([0.60, 0.4, 0.25, 0.15, 0.08][level.index()]);
            }
        }
    }

    // Reconcile the commander's intent with the plates this camera actually
    // measured. A body sighting alone can still be behind an obstacle.
    // Only change the trigger assignment, never the march or pursuit order.
    pub fn select_local_target(&mut self, e: &Engine, r: &Robot, plates: &serde_json::Value) {
        let rapid=e.ai_difficulty(&r.team)==Some(crate::AiDifficulty::Infinity);
        if !(r.role=="infantry" || rapid && r.role=="sentry") || !r.alive || r.red_card || r.weak || e.uc_blind(r) {
            return;
        }
        let Some(o) = self.orders.get_mut(&r.id) else {
            return;
        };
        if o.visible.is_empty() || r.ammo + o.reserve == 0 {
            return;
        }
        let here = pos(r);
        // Spend short bursts only on locally measured plates. Keep the last
        // magazine for close defence, and retain the faster paired cadence.
        let burst = |target:&Robot| -> Option<f64> {
            if !rapid || r.role!="infantry" {return None;}
            let d=distance(here,pos(target));
            if d<=3.5 || d<=6. && target.hp<0.4*target.max_hp {Some(0.08)}
            else if d<=6. && r.ammo>20 {Some(0.20)}
            else {None}
        };
        if let Some(id) = o.fire_target.as_ref().filter(|id| plates[*id].is_object()) {
            if let Some(&i) = e.source_index.get(id) {
                if distance(here, pos(&e.robots[i])) <= 9.5 {
                    if let Some(pace)=burst(&e.robots[i]) {
                        o.crossfire_interval=Some(pace.min(o.crossfire_interval.unwrap_or(pace)));
                    }
                    return;
                }
            } else if id
                .strip_suffix("_base")
                .and_then(|team| e.bases.get(team))
                .is_some_and(|b| distance(here, [b.x, b.y]) <= 9.)
                || r.ammo >= 30
                    && id
                        .strip_suffix("_outpost")
                        .and_then(|team| e.outposts.get(team))
                        .is_some_and(|p| distance(here, [p.x, p.y]) <= 7.)
            {
                return;
            }
        }
        let best = o
            .visible
            .iter()
            .filter_map(|id| {
                if !plates[id].is_object() {
                    return None;
                }
                let t = &e.robots[*e.source_index.get(id)?];
                let d = distance(here, pos(t));
                if d > 9.5 || !t.alive || t.invulnerable || t.red_card || r.team == t.team {
                    return None;
                }
                let rank = (d > 3., o.focus.as_ref() != Some(id));
                Some((rank, d + 2. * t.hp / t.max_hp.max(1.), id))
            })
            .min_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
        if let Some((_, _, id)) = best {
            o.fire_target = Some(id.clone());
            o.crossfire_interval = burst(&e.robots[e.source_index[id]]);
        }
    }

    /// Only a built-in ground controller can call this, before a shot. The
    /// vehicle may keep tracking and driving while it confirms a new contact.
    pub fn confirm_contact(&mut self, e: &Engine, r: &Robot, a: &mut serde_json::Value) {
        let Some(level) = e.ai_difficulty(&r.team) else {
            return;
        };
        let Some(slot) = self.sides[usize::from(r.team == "blue")]
            .tempo
            .contacts
            .get_mut(r.slot as usize)
        else {
            return;
        };
        if !r.alive || r.weak || e.uc_blind(r) {
            *slot = None;
            return;
        }
        let Some(&target) = a["plate_lock"]["id"]
            .as_str()
            .and_then(|id| e.source_index.get(id))
        else {
            return;
        };
        let i = level.index();
        let lock = slot.get_or_insert(Contact {
            target,
            acquired: e.tick,
            seen: e.tick,
        });
        // A different face on the same spinning chassis is the same encounter.
        if lock.target != target || e.tick > lock.seen + [5, 7, 10, 13, 13][i] {
            lock.acquired = e.tick;
            lock.target = target;
        }
        lock.seen = e.tick;
        if a["fire"] != true {
            return;
        }
        let close = distance(pos(r), pos(&e.robots[target])) <= 2.0;
        let reaction = if close { [5, 3, 1, 0, 0] } else { [11, 6, 3, 0, 0] };
        let check_burst = [0.48, 0.30, 0.15, 0., 0.][i];
        if e.tick < lock.acquired + reaction[i] || !close && e.time() - r.last_shot_time + 1e-8 < check_burst
        {
            a["fire"] = false.into();
        }
    }
}
