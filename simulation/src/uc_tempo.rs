//! Confirmation belongs to the observer and the command seat. Tracking, movement,
//! plate visibility, collision and the referee continue at their normal rates.
use super::*;

#[derive(Default)]
pub(super) struct Tempo {
    designation: Option<(String, u64)>,
    march: [Option<(&'static str, &'static [P])>; 8],
    relay_since: Option<u64>,
    contacts: [Option<Contact>; 8],
    heavy_watch: Option<(u64, P)>,
}

struct Contact {
    target: usize,
    acquired: u64,
    seen: u64,
}

impl Tempo {
    // Batch ordinary changes for a whole side. Keep following the previous
    // path at full pilot input until the next radio message arrives. Use
    // the latest instructions, never replay a queue of obsolete objectives.
    pub(super) fn relay(&mut self, e: &Engine, team: &str, bots: &[&Robot],
        orders: &mut BTreeMap<String, Order>, urgent: impl Fn(&Robot) -> bool) {
        let delay = e.ai_difficulty(team).map_or(0, |d| [48,30,16,8,0][d.index()]);
        if delay == 0 { return; }
        let old = std::mem::take(&mut self.march);
        let mut pending = false;
        for &r in bots {
            let Some(slot) = self.march.get_mut(r.slot as usize) else {continue;};
            let Some(o) = orders.get_mut(&r.id) else {continue;};
            let meeting = matches!(o.job, "regroup" | "rally");
            if !(meeting || matches!(o.job, "screen"|"push"|"capture"|"support"|"pin_low"|"pin_high"))
                || !r.alive || r.weak || r.red_card || r.tipped || r.ammo==0 || e.uc_blind(r)
                || o.refill_at.is_some() || o.defer_reload || urgent(r)
                || r.role=="heavy" && r.launcher!="installed" {continue;}
            let next=(o.job,o.points);
            // A recall always lands immediately. Going from a meeting point
            // back on the offensive waits for the same team acknowledgement.
            if let Some(prev)=old[r.slot as usize].filter(|p| !meeting && *p!=next) {
                if e.tick < *self.relay_since.get_or_insert(e.tick) + delay {
                    (o.job,o.points)=prev;
                    pending=true;
                }
            }
            *slot=Some((o.job,o.points));
        }
        if !pending { self.relay_since=None; }
    }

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
    fn march_switch_uses_the_newest_assignment_and_urgent_orders_cut_in() {
        for (level,delay) in [(Group,48),(Top16,30),(Top8,16),(Final,8),(Infinity,0)] {
            let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
            e.set_ai_difficulty(level);
            let i=e.source_index["red-3"];
            e.robots[i].ammo=100;
            let mut c=Commander::default();
            c.plan(&e, |_|true, |_|false);
            let mut tempo=Tempo::default();
            for (tick,job,points,expected) in [
                (100,"screen",HOME,"screen"),
                (102,"push",AWAY,if delay==0 {"push"} else {"screen"}),
                (102+delay,"support",SUPPORT,"support"),
                (104+delay,"recover_post",HOME,"recover_post"),
                (106+delay,"push",AWAY,"push"),
                (108+delay,"regroup",SCREEN,"regroup"),
                (110+delay,"capture",AWAY,if delay==0 {"capture"} else {"regroup"}),
                (110+2*delay,"capture",AWAY,"capture")
            ] {
                e.tick=tick;
                let o=c.orders.get_mut("red-3").unwrap();
                o.job=job;
                o.points=points;
                o.defer_reload=false;
                o.refill_at=None;
                tempo.relay(&e,"red",&[&e.robots[i]],&mut c.orders, |_|false);
                assert_eq!(c.orders["red-3"].job,expected);
            }
        }
    }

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
    fn infinity_looks_at_a_recent_contact_without_authorizing_unseen_fire() {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
        e.set_ai_difficulty(Infinity);
        e.tick=200;
        let i=e.source_index["red-3"];
        let enemy=e.source_index["blue-4"];
        e.robots[i].ammo=80;
        let r=&e.robots[i];
        let mut c=Commander::default();
        c.plan(&e,|_|true,|_|false);
        c.confirm_contact(&e,r,&mut json!({"plate_lock":{"id":"blue-4"},"fire":false}));
        let point=[r.x+3.,r.y];
        c.sides[0].tracks.insert("blue-4".into(),Track{p:point,v:[0.,1.],seen:e.time(),hp:1.});
        let o=c.orders.get_mut(&r.id).unwrap();
        o.job="hold";
        o.visible.clear();
        o.fire_target=None;
        o.watch=None;
        c.select_local_target(&e,r,&json!({}));
        let o=&c.orders[&r.id];
        assert_eq!(o.watch,Some([point[0],point[1]+0.1]));
        assert!(o.fire_target.is_none());
        e.tick+=8;
        c.orders.get_mut(&r.id).unwrap().watch=None;
        c.select_local_target(&e,r,&json!({}));
        assert!(c.orders[&r.id].watch.is_none());
        e.robots[enemy].x=point[0];
        e.robots[enemy].y=point[1];
        e.robots[enemy].invulnerable=false;
        c.orders.get_mut("red-3").unwrap().visible.push("blue-4".into());
        c.select_local_target(&e,&e.robots[i],&json!({"blue-4":{"id":"blue-4","face":0}}));
        assert_eq!(c.orders["red-3"].fire_target.as_deref(),Some("blue-4"));
        assert_eq!(c.orders["red-3"].crossfire_interval,Some(0.06));
    }

    #[test]
    fn heavy_preaim_tracks_only_a_recent_report_and_leaves_service_and_crossings_alone() {
        for model in [2711,2712] {
            let teams=Some([
                ("red".into(),vec![crate::Deployment{slot:1,model}]),
                ("blue".into(),vec![crate::Deployment{slot:3,model:2736}]),
            ].into());
            let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",teams,None,true).unwrap();
            e.set_ai_difficulty(Infinity);
            e.tick=250;
            let i=e.source_index["red-1"];
            e.robots[i].launcher="installed".into();
            e.robots[i].ammo=30;
            let r=&e.robots[i];
            let mut c=Commander::default();
            c.plan(&e,|_|true,|_|false);
            let o=c.orders.get_mut("red-1").unwrap();
            o.job="hold";
            o.visible=vec!["blue-3".into()];
            o.fire_target=None;
            c.sides[0].tracks.insert("blue-3".into(),Track{
                p:[r.x,r.y+3.],v:[0.,0.],seen:e.time(),hp:1.,
            });
            c.select_local_target(&e,r,&json!({}));
            let mut a=json!({"fire":false});
            c.confirm_contact(&e,r,&mut a);
            assert_eq!(a["aim"],std::f64::consts::FRAC_PI_2);
            assert_eq!(a["fire"],false);
            assert_eq!(a["track_launcher"]==true,model==2712);
            assert_eq!(a["heading"].is_number(),model==2712);
            for input in [json!({"climb":true}),json!({"heading":0.4}),
                json!({"track_launcher":false}),json!({"assembly":3}),json!({"pick_unit":true}),
                json!({"install_launcher":true}),json!({"rescue":"red-4"}),
                json!({"plate_lock":{"id":"blue-3","face":0},"aim":0.8})] {
                let mut a=input.clone();
                c.confirm_contact(&e,r,&mut a);
                assert_eq!(a,input);
            }
            c.orders.get_mut("red-1").unwrap().job="artillery";
            let mut a=json!({});
            c.confirm_contact(&e,r,&mut a);
            assert_eq!(a,json!({}));
            c.orders.get_mut("red-1").unwrap().job="hold";
            e.tick+=2;
            c.confirm_contact(&e,&e.robots[i],&mut a);
            assert_eq!(a,json!({}));
        }
    }

    #[test]
    fn burst_checks_keep_tracking_and_never_force_a_shot() {
        for (level,pause) in [(Group,50),(Top16,30),(Top8,16),(Final,7),(Infinity,0)] {
            let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
            e.set_ai_difficulty(level);
            let i=e.source_index["red-3"];
            let mut c=Commander::default();
            let action=||json!({"plate_lock":{"id":"blue-4","face":1},"aim":1.2,"fire":true});
            for tick in 190..=210 {
                e.tick=tick;
                c.confirm_contact(&e,&e.robots[i],&mut action());
            }
            e.robots[i].last_shot_time=e.time();
            for tick in 0..=pause {
                e.tick=210+tick;
                let mut a=action();
                c.confirm_contact(&e,&e.robots[i],&mut a);
                assert_eq!(a["fire"],tick==pause);
                assert_eq!(a["aim"],1.2);
                assert_eq!(a["plate_lock"]["id"],"blue-4");
            }
            let mut a=action();
            a["fire"]=json!(false);
            c.confirm_contact(&e,&e.robots[i],&mut a);
            assert_eq!(a["fire"],false);
        }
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
        for (level, delay, shot) in [(Group, 48, 18), (Top16, 30, 11), (Top8, 16, 5), (Final, 8, 2), (Infinity, 2, 0)] {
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
        let level=e.ai_difficulty(&r.team);
        let rapid=level==Some(crate::AiDifficulty::Infinity);
        let team=usize::from(r.team=="blue");
        if r.role=="heavy" { self.sides[team].tempo.heavy_watch=None; }
        if !(r.role=="infantry" || rapid && matches!(r.role.as_str(),"sentry"|"heavy")) || !r.alive || r.red_card || r.weak || e.uc_blind(r) {
            return;
        }
        let Some(o) = self.orders.get_mut(&r.id) else {
            return;
        };
        if r.ammo + o.reserve == 0 || matches!(o.job,"artillery"|"suppress"|"demolish") {
            return;
        }
        let here = pos(r);
        let side=&mut self.sides[team];
        let last=side.tempo.contacts.get(r.slot as usize).and_then(Option::as_ref)
            .filter(|c|e.tick.saturating_sub(c.seen)<=7);
        // During a short loss of the plate, follow the local body sighting
        // or the last measured track. Never derive a trigger from that report.
        // A siege or a counter-battery watch still owns its firing lane.
        if rapid && !matches!(o.job,"siege"|"open"|"raid")
            && !o.fire_target.as_ref().is_some_and(|id|plates[id].is_object())
        {
            let priority=o.fire_target.as_ref().and_then(|id|side.tracks.get(id))
                .filter(|m|e.time()-m.seen<=0.25);
            let recent=last.and_then(|c|side.tracks.get(&e.robots[c.target].id))
                .filter(|m|e.time()-m.seen<=0.35);
            let near=o.visible.iter().filter_map(|id|side.tracks.get(id))
                .filter(|m|e.time()-m.seen<=0.1)
                .min_by(|a,b|distance(here,a.p).total_cmp(&distance(here,b.p)));
            if let Some(m)=priority.or(recent).or(near).filter(|m|distance(here,m.p)<=9.5) {
                let lead=(e.time()-m.seen+0.10).clamp(0.,0.4);
                let bearing=[m.p[0]+m.v[0]*lead,m.p[1]+m.v[1]*lead];
                if r.role=="heavy" {
                    // Keep this distinct from the team watch. Apply it after
                    // the controller exposes its crossing and service flags.
                    side.tempo.heavy_watch=Some((e.tick,bearing));
                } else { o.watch=Some(bearing); }
            }
        }
        if o.visible.is_empty() || r.role=="heavy" && (r.launcher!="installed"
            || o.fire_target.as_ref().is_some_and(|id|!e.source_index.contains_key(id))) {
            return;
        }
        // Spend short bursts only on locally measured plates. Keep the last
        // magazine for close defence, and retain the faster paired cadence.
        let burst = |target:&Robot| -> Option<f64> {
            if r.role!="infantry" {return None;}
            let d=distance(here,pos(target));
            let finish=target.hp<0.4*target.max_hp;
            if rapid {
                if d<=3.5 || d<=6. && finish {Some(0.06)}
                else if d<=6. && r.ammo>30 {Some(0.15)}
                else if d<=8. && r.ammo>45 && (finish || o.focus.as_ref()==Some(&target.id)) {Some(0.18)}
                else {None}
            } else if level==Some(crate::AiDifficulty::Top8) && r.ammo>20 && (d<=4. || d<=6. && finish) {
                Some(0.28)
            } else {None}
        };
        if let Some(id) = o.fire_target.as_ref().filter(|id| plates[*id].is_object()) {
            if let Some(&i) = e.source_index.get(id) {
                if distance(here, pos(&e.robots[i])) <= if r.role=="heavy" {12.} else {9.5} {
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
                let keep=rapid && last.is_some_and(|c|c.target==e.source_index[id]);
                let score=d + 2. * t.hp / t.max_hp.max(1.) - if keep {1.8} else {0.};
                Some((rank,score,id))
            })
            .min_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
        if let Some((_, _, id)) = best {
            o.fire_target = Some(id.clone());
            o.crossfire_interval = burst(&e.robots[e.source_index[id]]);
        }
    }

    fn preaim_heavy(&self, e:&Engine, r:&Robot, a:&mut serde_json::Value) {
        let Some((tick,[x,y]))=self.sides[usize::from(r.team=="blue")].tempo.heavy_watch else {return;};
        if e.tick.saturating_sub(tick)>1 || !a.is_object() || !r.alive || r.weak || r.red_card
            || !r.powered || r.tipped || r.self_righting || e.uc_blind(r) || r.launcher_fault
            || r.launcher!="installed" || r.ammo==0 || r.arm_mode!="stow" || r.unit_pickup.is_some()
            || r.gripper_unit() || r.carried_units!=0 || r.rescue_target.is_some()
            || a["fire"]==true || a["track_launcher"]==false || a["_busy"]==true
            || a["pick_unit"]==true || a["install_launcher"]==true || a["assembly_confirm"]==true
            || ["plate_lock","rune_target","assembly","rescue","climb","jump","heading"]
                .iter().any(|&k|!a[k].is_null())
            || self.orders.get(&r.id).is_none_or(|o| matches!(o.job,"artillery"|"siege"|"suppress"|"demolish"|"open"|"raid"))
        {return;}
        let yaw=(y-r.y).atan2(x-r.x);
        if r.dual_launcher.is_some() {
            if !crate::dual_launcher::DualLauncher::available(r,&crate::Action::default()) {return;}
            a["track_launcher"]=true.into();
            a["heading"]=yaw.into();
        }
        a["aim"]=yaw.into();
        a["fire"]=false.into();
    }

    /// Only a built-in ground controller can call this, before a shot. The
    /// vehicle may keep tracking and driving while it confirms a new contact.
    pub fn confirm_contact(&mut self, e: &Engine, r: &Robot, a: &mut serde_json::Value) {
        let Some(level) = e.ai_difficulty(&r.team) else {
            return;
        };
        if level==crate::AiDifficulty::Infinity && r.role=="heavy" {
            self.preaim_heavy(e,r,a);
        }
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
        let reaction = if close { [8, 5, 2, 1, 0] } else { [18, 11, 5, 2, 0] };
        // Pause only the trigger to check the previous burst. Continue
        // slewing and tracking through that pause even at the lowest level.
        let check_burst = if close { [1.65, 1., 0.50, 0.20, 0.] }
            else { [2.50, 1.50, 0.80, 0.35, 0.] };
        if e.tick < lock.acquired + reaction[i] || e.time() - r.last_shot_time + 1e-8 < check_burst[i]
        {
            a["fire"] = false.into();
        }
    }
}
