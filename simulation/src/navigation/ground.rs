//! Team missions drive navigation. Only the local camera can authorize a shot.
use super::{defense::{self, Defense, Search}, routes::*, weapon};
use serde_json::{json, Value as V};

fn covered(o: &V, r: &V, p: &V) -> bool {
    list(&o["robots"]).iter().any(|m| {
        yes(&m["alive"])
            && !yes(&m["weak"])
            && m["slot"] != r["slot"]
            && list(&p["zones"])
                .iter()
                .any(|z| list(&o["zones"][z.as_str().unwrap()]["occupants"]).contains(&m["id"]))
    })
}
fn held(p: &V, team: &str) -> bool {
    p["controller"] == team && p["control"] == "full"
}
// These points are alternatives for the same assignment, not patrol stops.
fn station(job: &str) -> bool {
    matches!(job, "rally" | "regroup" | "capture" | "push" | "hold" | "cover" | "bypass"
        | "breach" | "raid" | "siege" | "open" | "escort" | "disrupt" | "suppress" | "pin_low" | "pin_high")
}
// A distant sighting is not a permanent veto on a post order. Keep the
// initial spin, then use a quiet gap to cross under the other rifle's cover.
fn post_opening(job: &str, assigned: f64, undamaged: f64, quiet: f64, nearest: f64) -> bool {
    matches!(job, "capture" | "push" | "breach" | "pin_low" | "pin_high")
        && assigned >= 1.5 && undamaged >= 1.2 && nearest > 3.2
        && (quiet >= 1.2 || nearest > 5.5)
}

#[test]
fn balance_uses_a_gap_to_leave_the_duel_for_its_post() {
    for job in ["capture", "push", "breach", "pin_low", "pin_high"] {
        assert!(!post_opening(job, 0.5, 3., 2., 6.));
        assert!(!post_opening(job, 2., 0.2, 2., 6.));
        assert!(!post_opening(job, 2., 3., 2., 3.));
        assert!(!post_opening(job, 2., 3., 0.1, 4.));
        assert!(post_opening(job, 2., 3., 2., 4.));
        assert!(post_opening(job, 2., 3., 0.1, 6.));
    }
    assert!(!post_opening("screen", 5., 3., 2., 6.));
}

struct View<'a> {
    o: &'a V,
    r: &'a V,
    a: &'a V,
    rules: &'a V,
    t: f64,
    team: &'a str,
    other: &'a str,
    enemies: Vec<&'a V>,
    near: Vec<&'a V>,
}
impl View<'_> {
    fn recovery_goal(&self, state: &Ground, field: &mut Field) -> P {
        if self.r["role"]=="sentry" {return [2.1,12.48];}
        let home=[1.65,13.45];
        if state.heal || yes(&self.r["weak"]) {return home;}
        let start=xy(self.r);
        let mut best=dist(start,local(self.a,self.team,home));
        let mut target=home;
        for owner in [self.team,self.other] {
            let key=format!("{owner}_outpost");
            if !held(&self.o["positions"][&key],self.team) {continue;}
            let p=post_shop(self.a,owner);
            let d=dist(start,p);
            if d>=best {continue;}
            // Check reachability on assignment, not each control tick.
            if state.job=="recover" && state.goal==Some(p)
                || !field.route(start,p,None,false,None).1.is_empty() {
                best=d;
                target=local(self.a,self.team,p);
            }
        }
        target
    }
    fn resupply(&self, state: &mut Ground, out: &mut V, job: &str) -> bool {
        let (r, o, team, t) = (self.r, self.o, self.team, self.t);
        let economy = &o["teams"][team];
        let on = |key: String| list(&r["last_raw_zones"]).iter().any(|z| z == &key);
        let shop = ["base", "supply", "high_point"]
            .iter()
            .any(|z| on(format!("{team}_{z}")))
            || ["red_outpost", "blue_outpost"]
                .iter()
                .any(|&z| held(&o["positions"][z], team) && on(z.into()));
        let weak = yes(&r["weak"]);
        state.heal = weak && r.get("weak_until").is_none()
            || n(&r["hp"]) / n(&r["max_hp"]) < if state.heal { 0.78 } else { 0.29 };
        let ammo = n(&r["ammo"]);
        if r["role"] == "sentry" && ammo == 0. {
            // Leave before the next grant, even on escort duty. Only the
            // referee can refill the magazine, and a grant on the buzzer
            // cannot be fired. A dry sentry can still cover a card then.
            let interval = n(&self.rules["sentry"]["supply_grant"]["interval_s"]).max(1.);
            let next = (n(&r["supply_grants_taken"]) + 1.) * interval;
            return state.heal || next < t + n(&o["remaining"]) - 1e-8;
        }
        if job=="suppress" && !weak {
            state.heal=false;
            state.refill_since=None;
            if n(&r["ammo"])>0. && !shop { return false; }
        }
        if matches!(job, "escort" | "disrupt") {
            state.refill_since = None;
            return state.heal || weak;
        }
        if weak || state.heal && !shop {
            return state.heal;
        }
        if job=="siege" && ammo>0. && on(format!("{}_base",self.other)) {
            state.refill_since=None;
            return state.heal;
        }
        // Keep the wing present through a burst. Resume ordinary replenishment
        // when released, or withdraw together with an actual low-ammo report.
        if station(job) && (!shop || r["role"]=="sentry") && ammo > 8. && state.refill_since.is_none() {
            return state.heal;
        }
        if r["role"] == "sentry" {
            let due = (t / n(&self.rules["sentry"]["supply_grant"]["interval_s"])).floor()
                > n(&r["supply_grants_taken"]);
            let home = &o["positions"][format!("{team}_outpost")];
            return state.heal || due && ammo < 45. && (held(home, team) || covered(o, r, home));
        }
        if ammo >= 30. || !list(&r["pending_ammo"]).is_empty() {
            state.refill_since = None;
            return state.heal;
        }
        let p = &self.rules["economy"]["ammo"]["17mm"];
        let cap = n(&p["team_purchase_cap"]);
        let left = cap - n(&economy["purchased_17"]);
        let batch = n(&p["local_batch"]);
        let remote = n(&p["remote_batch"]);
        let coins = n(&economy["resources"]);
        let remaining = n(&o["remaining"]);
        // Two opening loads, then release the balance gradually until the last minute.
        let urgent=matches!(job,"push"|"capture"|"breach"|"base"|"recover_post"|"intercept"|"suppress"|"siege"|"raid");
        let reserve = if urgent {0.} else {(cap - 2. * remote) * ((remaining - 60.) / (t + remaining - 60.).max(1.)).clamp(0., 1.)};
        // Never strand an empty seat behind the pacing reserve. Keep a local
        // refill for the other low infantry, even if it is still on the way.
        let partner = list(&o["robots"]).iter().find(|m|
            m["role"] == "infantry" && m["slot"] != r["slot"] && !yes(&m["red_card"])
            && n(&m["ammo"]) < 30. && list(&m["pending_ammo"]).is_empty());
        let share = if partner.is_some() { (left / (2. * batch)).floor() * batch } else { left };
        let available = (left - reserve).max(((30. - ammo) / batch).ceil() * batch).min(left)
            .min(if partner.is_some() { (left - 30.).max(share).max(batch) } else { left });
        if left < batch || coins < n(&p["local_cost"]) {
            state.refill_since = None;
            return state.heal;
        }
        if shop {
            state.refill_since = None;
            // The command may be declined for a buyback or a teammate.
            // A dry rifle on a refill card waits for actual ammunition.
            let wait=state.heal || ammo==0. && (on(format!("{team}_supply"))
                || on("red_outpost".into()) || on("blue_outpost".into()));
            if available < batch { return state.heal; }
            if let Some(m) = partner {
                if (available.min(coins) < 2. * remote)
                    && (n(&m["slot"]) < n(&r["slot"])) == (o["tick"].as_u64().unwrap_or(0) % 4 == 0) {
                    // Yield this purchase tick without leaving the card.
                    return wait;
                }
            }
            let load = if remaining < 30. { 40. } else { remote };
            let batches = (available.min(load - ammo) / batch)
                .floor()
                .min((coins / n(&p["local_cost"])).floor());
            if batches > 0. {
                out["buy_ammo"] = json!({"amount":(batches*batch) as u64,"remote":false});
            }
            return wait;
        } else if remaining > 10. && (remaining > 30. || ammo <= 8.) {
            let elapsed = t - *state.refill_since.get_or_insert(t);
            // Use a nearby captured card before ordering remote delivery.
            if (elapsed >= 18. || urgent) && ammo <= 8. && available >= remote
                && ![team,self.other].iter().any(|owner|held(&o["positions"][format!("{owner}_outpost")],team)
                    && dist(xy(r),post_shop(self.a,owner))<6.)
                && t - n(&r["last_damage_time"]).max(n(&r["last_shot_time"])) >= 6.
                && coins >= n(&p["remote_cost"]) + if urgent {0.}else{150.}
            {
                out["buy_ammo"] = json!({"amount":p["remote_batch"],"remote":true});
            } else {
                return true;
            }
        }
        state.heal
    }
}
#[derive(Default)]
pub(super) struct Ground {
    nav: Nav,
    defense: Defense,
    search: Search,
    heal: bool,
    refill_since: Option<f64>,
    goal: Option<P>,
    job: &'static str,
    sent: f64,
    arrived: Option<f64>,
    recent: Vec<P>,
}
impl Ground {
    pub fn preview(&self,here:P)->(&'static str,Vec<P>){
        (self.job,self.nav.preview(self.goal.unwrap_or(here)))
    }
    pub fn recovering(&self)->bool { self.job=="recover" || self.heal }
    pub fn can_yield(&self, t: f64) -> bool {
        self.job != "rune" && !self.recovering() && self.nav.crossing.is_none() && !self.nav.committed(t)
    }
    pub fn available_for_rune(&self, t: f64) -> bool {
        !self.heal && !matches!(self.job,"recover"|"base"|"open"|"fortress"|"bypass"|"breach"|"raid"|"cover"|"siege"|"disrupt"|"suppress")
            && self.can_hold_rune(t)
    }
    pub fn can_hold_rune(&self, t: f64) -> bool {
        self.job == "rune" || self.can_yield(t)
    }

    fn objective(&mut self, v: &View, f: &mut Field, job: &'static str, points: &[P]) -> P {
        let (t, r, a, team) = (v.t, v.r, v.a, v.team);
        if let Some(g) = self.goal {
            // Finish an actual crossing. Approaching its entrance does not
            // commit a robot to advance through it after the captain recalled it.
            let empty_return = job=="recover" && r["role"]=="sentry" && n(&r["ammo"])==0.;
            if self.nav.crossing.is_some() || !empty_return && self.nav.committed(t) && !station(job) && !matches!(job,"base"|"intercept"|"recover_post") {
                return g;
            }
            if station(job) && points.iter().any(|&p| local(a,team,p)==g) {
                self.job = job;
                return g;
            }
            if dist(xy(r), g) <= 0.45 {
                self.arrived.get_or_insert(t);
            }
            if self.job == job && points.iter().any(|&p|local(a,team,p)==g)
                && (matches!(job,"base"|"recover_post"|"relieve") && self.arrived.is_some_and(|at| t - at < 5.)
                    || points.len() == 1
                    || t - self.arrived.unwrap_or(t)
                        < (if v.enemies.is_empty() { 4.8 } else { 2.6 })
                        && t - self.sent < 19.)
            {
                return g;
            }
            if points.len()>1 && !station(job) && !station(self.job)
                && !matches!(job, "recover" | "base" | "recover_post" | "relieve" | "fortress")
                && !matches!(self.job, "recover" | "fortress")
                && t - self.sent < 2.
            {
                return g;
            }
        }
        let graph = points.len() > 1 && (f.tunnel.is_some() || matches!(job,"pin_low"|"pin_high"));
        let mut goals: Vec<_> = points.iter().map(|&p| local(a, team, p)).collect();
        if graph && matches!(job, "flank" | "support") {
            let id = format!("{}_trapezoid", v.other);
            if let Some(d) = list(&a["terrain"]).iter().find(|d| d["id"] == id) {
                goals.push(plus(xy(d), 0.5, [n(&d["w"]), n(&d["h"])]));
            }
        }
        let (_, g) = goals
            .into_iter()
            .enumerate()
            .map(|(i, p)| {
                let crowd: f64 = list(&v.o["robots"])
                    .iter()
                    .filter(|m| yes(&m["alive"]) && m["role"] != "aerial" && m["id"] != r["id"])
                    .map(|m| (2. - dist(p, xy(m))).max(0.))
                    .sum();
                let exposure = (v
                    .enemies
                    .iter()
                    .map(|e| dist(p, xy(e)))
                    .reduce(f64::min)
                    .unwrap_or(4.)
                    - 4.)
                    .abs();
                let repeat: f64 = self
                    .recent
                    .iter()
                    .enumerate()
                    .filter(|(_, q)| dist(p, **q) < 0.7)
                    .map(|(k, _)| (k + 1) as f64 * 3.)
                    .sum();
                let score = if graph {
                    let distance = f
                        .route(
                            xy(r),
                            p,
                            self.nav.avoid(t),
                            false,
                            Some((r, &v.near, false)),
                        )
                        .0;
                    (repeat / 3.).min(3.) + 3. * crowd + 0.4 * exposure + 0.32 * distance
                } else {
                    repeat + 3. * crowd + 0.4 * exposure + 0.18 * dist(xy(r), p) + 0.28 * i as f64
                };
                (score, p)
            })
            .min_by(|x, y| x.0.total_cmp(&y.0))
            .unwrap();
        self.job = job;
        self.goal = Some(g);
        self.sent = t;
        self.arrived = None;
        self.recent.push(g);
        if self.recent.len() > 3 {
            self.recent.remove(0);
        }
        g
    }
    pub fn decide(&mut self, f: &mut Field, o: &V, r: &V, a: &V, rules: &V, speed: f64, rune_goal: Option<P>, order: &rmuc_sim::uc_command::Order) -> V {
        let t = n(&o["time"]);
        let team = o["team"].as_str().unwrap();
        let other = if team == "red" { "blue" } else { "red" };
        let mut out = json!({"move":[0.,0.],"aim":null,"pitch":0.04,"fire":false});
        if !yes(&r["alive"]) || yes(&r["red_card"]) {
            *self = Self::default();
            out["revive"]=json!(order.job=="revive_paid");
            if order.job=="revive_confirm" {out["confirm_revive"]=json!(true);}
            return out;
        }
        if o["tick"] == 0 && r["role"] == "infantry" {
            out["profile"] = json!({"chassis":r["chassis_profile"],"weapon":r["weapon_profile"]});
        }
        let mut near: Vec<_> = list(&o["robots"]).iter().collect();
        let visible = list(&o["vision"][r["slot"].to_string()]["enemies"]);
        let mut enemies = vec![];
        for e in list(&o["enemies"]) {
            if yes(&r["transform_allowed"]) {
                if !visible.contains(&e["id"]) {
                    continue;
                }
                near.push(e);
            } else if r["model_slot"]==305 && visible.contains(&e["id"]) {
                near.push(e);
            }
            if e["role"] != "aerial"
                && yes(&e["alive"])
                && yes(&e["targetable"])
                && !yes(&e["invulnerable"])
            {
                enemies.push(e);
            }
        }
        let v = View {
            o,
            r,
            a,
            rules,
            t,
            team,
            other,
            enemies,
            near,
        };
        let supply = if (order.job=="fortress" || r["role"]=="sentry") && order.reserve>0 && !yes(&r["weak"])
            && n(&r["hp"])>=0.29*n(&r["max_hp"]) && !self.heal {
            false
        } else {
            // A base defender shares the artillery budget with the escort.
            // Don't leave for a purchase the commander will veto.
            v.resupply(self, &mut out, if order.save_for_heavy || order.defer_reload || order.refill_at.is_some() {"escort"} else {order.job})
        };
        // After reaching the card, a rifle can be just outside the slit
        // between the shields. Move once towards the normal, keeping the
        // cannon's side clear. Hold the corrected lane through the burst.
        let recovery;
        let sight;
        let (job,points)=if supply {
            recovery=[v.recovery_goal(self,f)];
            ("recover",&recovery[..])
        } else if let Some(card)=order.refill_at {
            recovery=[card];
            (order.job,&recovery[..])
        } else if order.job=="siege" && r["role"]=="infantry" && n(&r["ammo"])>0.
            && order.points.len()==1 && yes(&o["bases"][other]["armor_open"])
            && list(&r["last_raw_zones"]).iter().filter_map(V::as_str)
                .any(|id|id.strip_suffix("_base")==Some(other)) {
            let lane=order.points[0];
            sight=[[23.98,if lane[1]<7.5 {7.28} else {7.72}]];
            let shifted=self.goal==Some(local(a,team,sight[0]));
            let stalled=dist(xy(r),local(a,team,lane))<0.35 && len(vel(r))<0.25
                && t-n(&r["last_shot_time"])>1.2 && n(&r["heat"])+20.<=n(&r["max_heat"])
                && order.fire_target.as_deref().and_then(|id|id.strip_suffix("_base"))==Some(other);
            (order.job,if shifted || stalled {&sight[..]}else{order.points})
        } else { (order.job,order.points) };
        let goal = if let Some(p) = rune_goal.filter(|_| !yes(&r["weak"]) && self.nav.crossing.is_none() &&
            (o["runes"][team]["status"]=="activating" || !matches!(job,"recover"|"base"|"open"|"disrupt"|"suppress"))) {
            self.job = "rune";
            self.goal = Some(p);
            // A deliberate stop must not accumulate time in Nav's stuck detector.
            if dist(xy(r), p) <= 0.30 {
                self.nav = Nav::default();
                self.search = Search::default();
            }
            p
        } else {
            self.objective(&v, f, job, points)
        };
        let job = self.job;
        if v.enemies.is_empty() && (r["role"] == "infantry" && t < 1.2
            || r["slot"] == 4
                && t < 3.
                && list(&o["robots"]).iter().any(|m| {
                    m["role"] == "heavy"
                        && dist(xy(m), xy(r)) < 1.6
                        && local(a, team, xy(m))[1] < 9.55
                }))
        {
            if !matches!(r["model_slot"].as_u64(),Some(305|2735)) {
                self.defense.spin(o, r, false, &mut out);
            }
            return out;
        }
        // A firing lane may open at the tunnel entrance. Take it before
        // folding and losing the trigger, but never interrupt a crossing.
        let on_gun = job=="suppress" && order.job=="suppress" && !supply
            && self.nav.crossing.is_none() && n(&r["transform_progress"])<=1e-8
            && yes(&r["grounded"]) && n(&r["ammo"])>0. && order.focus.as_deref().is_some_and(|id|
                o["plates"][id].is_object() && v.enemies.iter().any(|e|e["id"]==id && dist(xy(r),xy(e))<=5.));
        self.nav.paired_attack=job=="siege" && v.near.iter().any(|m|m["role"]=="heavy" && m["team"]==r["team"]
            && yes(&m["alive"]) && dist(xy(r),xy(m))<5.);
        let motion = if on_gun {
            self.nav=Nav::default();
            json!({"move":[0.,0.],"brake":true})
        } else { self.nav.drive(f, r, goal, t, &v.near) };
        out.as_object_mut()
            .unwrap()
            .extend(motion.as_object().unwrap().clone());
        if transit_controls(r, t, &mut out) {
            self.search = Search::default();
            return out;
        }
        let firing = weapon::track(o, r, &v.enemies, order.fire_target.as_deref(), goal, &mut out, speed, other,
            n(&rules["economy"]["ammo"]["17mm"]["team_purchase_cap"]),order.reserve,order.crossfire_interval,order.job=="suppress");
        let free = self.nav.crossing.is_none() && !self.nav.committed(t) && !yes(&out["transform"])
            && n(&r["transform_progress"]) <= 1e-8 && !yes(&r["self_righting"])
            && !yes(&r["tipped"]) && !yes(&r["weak"]);
        if let Some(p)=order.watch.filter(|_|free && !firing && !supply) {
            let [dx,dy]=sub(p,xy(r));
            out["aim"]=json!(dy.atan2(dx));
            if job=="suppress" {
                // Look down from the raised approach toward chassis height.
                // A report points the camera only. The trigger still needs
                // an exposed plate measured by this robot.
                out["pitch"]=json!((-n(&r["z"])).atan2(dx.hypot(dy)).clamp(-0.25,0.));
            }
            self.search=Search::default();
        } else if free && !firing && r["role"] == "sentry" {
            self.search.sweep(r, t, &mut out);
        } else {
            self.search = Search::default();
        }
        if free {
            let urgent=supply || matches!(job,"recover_post"|"regroup"|"base"|"intercept"|"escort"|"disrupt"|"suppress");
            let sprint=matches!(job,"capture"|"push"|"breach"|"raid"|"siege"|"cover"|"bypass"|"open");
            let budget=if urgent {60.}else if sprint {180.}else{750.};
            if dist(xy(r),goal)>1. && len(point(&out["move"]))>0.35 && n(&r["supercap_energy_j"])>budget {
                out["power"]=json!(200);
            } else {out.as_object_mut().unwrap().remove("power");}
            let fighting = !supply && v.enemies.iter().any(|e| dist(xy(r), xy(e)) <= 9.5);
            // Keep a contested card while there is room to fight from it.
            // Point-blank collisions still override the assignment.
            let anchor=matches!(job,"recover_post"|"hold"|"relieve"|"fortress"|"breach"|"open")
                && dist(xy(r),goal)<0.65 && v.enemies.iter().all(|e|dist(xy(r),xy(e))>2.1);
            if matches!(r["model_slot"].as_u64(),Some(305|2735)) {
                // The balance drive projects translation onto its wheel axis.
                // Release yaw-rate control before asking it to follow a heading.
                // A respawn approaches the lost card from behind. Facing
                // an enemy must not hold it spinning outside the capture.
                let reclaim = job=="recover_post" && t-self.sent>=1.5
                    && !held(&o["positions"][format!("{team}_outpost")],team);
                let returning = reclaim || matches!(job,"intercept"|"recover_post")
                    && local(a,team,xy(r))[0] > local(a,team,goal)[0]+1.;
                let gap = fighting && post_opening(job, t-self.sent, t-n(&r["last_damage_time"]),
                    t-n(&r["last_shot_time"]), v.enemies.iter().map(|e|dist(xy(r),xy(e))).fold(f64::INFINITY,f64::min));
                let rendezvous = returning || gap || matches!(job,"base"|"siege"|"raid"|"open"|"regroup"|"rally"|"escort"|"disrupt"|"suppress"|"cover"|"hold"|"rune");
                // A fast entry can overshoot the assigned lane and put the
                // lower plate below the gun. Back out of the blind spot
                // before spinning in place against nearby defenders.
                let reach=if reclaim {0.4} else if job=="siege" && !firing && order.fire_target.as_deref()
                    .and_then(|id|id.strip_suffix("_base"))==Some(other) {0.3} else {1.};
                if supply || n(&r["hp"])<0.29*n(&r["max_hp"]) || rendezvous && dist(xy(r),goal)>reach {
                    let [x,y]=point(&out["move"]);
                    if x.hypot(y)>0.01 {out["heading"]=json!(y.atan2(x));}
                } else if fighting && (n(&r["ammo"])>0. || order.reserve>0) {
                    self.nav=Nav::default();
                    out["move"]=json!([0.,0.]);
                    let prey=v.enemies.iter().find(|e|order.pursue.as_deref()==e["id"].as_str());
                    if let Some(e)=prey.filter(|e|!anchor && !rendezvous
                        && (!station(job) || local(a,team,xy(e))[0]<=local(a,team,goal)[0])
                        && v.enemies.iter().all(|m|dist(xy(r),xy(m))>2.4)) {
                        let [x,y]=sub(xy(e),xy(r));
                        let dir=[x/x.hypot(y),y/x.hypot(y)];
                        if f.patrol_clear(xy(r),plus(xy(r),1.,dir)) {
                            out["heading"]=json!(y.atan2(x));
                            out["move"]=json!(dir.map(|v|0.8*v));
                            out["brake"]=json!(false);
                            if n(&r["supercap_energy_j"])>250. {out["power"]=json!(200);}
                            return out;
                        }
                    }
                    let model=&o["robot_models"][r["model_slot"].to_string()];
                    defense::spin_command(model,r,&mut out,1.,true);
                }
                return out;
            }
            if on_gun || station(job)
                && v.enemies.iter().all(|e|dist(xy(r),xy(e))>2.1) {
                self.defense.end_duel();
            } else if fighting && !anchor && self.defense.separate(f, r, &v.enemies, t, &mut out) {
                self.nav = Nav::default();
            } else if fighting && !anchor && r["model_slot"] == 2774 {
                defense::weave(f, r, t, &mut out);
            } else if !fighting {
                self.defense.end_duel();
            }
            self.defense.spin(o, r, fighting, &mut out);
        }
        if r["role"] == "sentry" && t >= n(&r["posture_ready_at"]) {
            let hp = n(&r["hp"]);
            let max = n(&r["max_hp"]);
            let posture = if self.nav.crossing.is_some() || dist(xy(r), goal) > 4. {
                "move"
            } else if t - n(&r["last_damage_time"]) < 2. && hp < 0.5 * max {
                "defense"
            } else if firing {
                "attack"
            } else {
                "move"
            };
            let enhanced = posture == "defense" && hp < 0.3 * max;
            if r["posture"] != posture || yes(&r["posture_enhanced"]) != enhanced {
                out["posture"] = json!(posture);
                out["posture_enhanced"] = json!(enhanced);
            }
        }
        out
    }
}

#[test]
fn dry_sentries_return_before_the_grant_and_resume_after_referee_delivery() {
    use super::scheduler::Scheduler;
    use rmuc_sim::{Deployment, Engine};
    for model in [2771, 2773, 2774, 2775, 2776] {
        let teams = ["red", "blue"];
        let lineup = teams.map(|team| (team.into(), vec![Deployment { slot: 7, model }]));
        let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", Some(lineup.into()), None, true).unwrap();
        e.apply_training_scenario(&json!({"robots":{
            "red-7":{"x":10.8,"y":6.25,"ammo":0},
            "blue-7":{"x":17.2,"y":8.75,"ammo":0}
        }})).unwrap();
        e.tick = 45 * 20;
        let mut s = Scheduler::default();
        let seats = teams.map(|team| json!({"team":team,"slot":7,"kind":"ground"}));
        s.setup(&e,&json!({"interval":2,"seats":seats,"orders":{}})).unwrap();
        let q = json!({"commands":{"red":{},"blue":{},"player_drive":true,"player_field":true},"manual":{},"patrols":[]});
        let mut grants = 0;
        while e.time() < 61. {
            let (_, cmd) = s.step(&mut e, 1, &q).unwrap();
            for team in teams {
                assert!(cmd[team]["7"].get("buy_ammo").is_none());
                assert_eq!(e.teams[team].purchased_17, 0);
            }
            for event in &e.events {
                if event["type"]=="ammo_delivered" && event["reason"]=="sentry_supply" {
                    assert_eq!(event["amount"], 100);
                    grants += 1;
                }
            }
            if e.tick == 45*20+1 || e.tick == 59*20 {
                let routes = s.watch_routes(&e,&Default::default());
                for r in &e.robots {
                    assert_eq!(routes[&r.id]["job"], "recover", "{model} {}", r.id);
                    if e.tick == 59*20 {
                        assert!(r.last_raw_zones.contains(&format!("{}_supply", r.team)),
                            "{model} {} stopped at {},{}", r.id, r.x, r.y);
                    }
                }
            }
        }
        assert_eq!(grants, 2, "{model}");
        let routes = s.watch_routes(&e,&Default::default());
        for r in &e.robots {
            assert_eq!(r.supply_grants_taken,1);
            assert_ne!(routes[&r.id]["job"], "recover");
        }
    }
}

#[test]
fn squad_station_survives_dwell_and_low_ammo_until_released() {
    let e=rmuc_sim::Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
    let a=json!(e.court);
    let rules=rmuc_sim::config().rulebook_2027;
    let o=json!({"remaining":150.,"teams":{"red":{"resources":500,"purchased_17":200}}});
    let mut r=json!(e.robots.iter().find(|r|r.team=="red"&&r.role=="infantry").unwrap());
    r["x"]=json!(4.9);
    r["y"]=json!(5.75);
    r["ammo"]=json!(22);
    r["last_raw_zones"]=json!([]);
    let mut field=Field::new(&a,&r,None);
    let mut ai=Ground::default();
    let mut view=View {o:&o,r:&r,a:&a,rules:&rules,t:230.,team:"red",other:"blue",
        enemies:vec![],near:vec![]};
    let stops=[[4.9,5.75],[17.2,5.65]];
    for job in ["rally","regroup","push","cover","capture","hold","disrupt","escort"] {
        for step in [0.,6.,21.] {
            view.t+=step;
            let mut out=json!({});
            assert!(!view.resupply(&mut ai,&mut out,job));
            assert!(out.get("buy_ammo").is_none());
            assert_eq!(ai.objective(&view,&mut field,job,&stops),stops[0]);
            assert_eq!(ai.preview(xy(&r)),(job,vec![stops[0]]));
        }
    }
    assert_eq!(ai.objective(&view,&mut field,"push",&stops[1..]),stops[1]);
}
