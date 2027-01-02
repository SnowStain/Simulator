//! UC tactical tree. Read the field once, reserve the rear before sizing
//! the wave, then give the chosen operation exclusive use of its seats.
use super::*;

// Only deployed ammunition counts. The fortress pool and remote orders
// still in transit cannot leave the post with the vehicle.
pub(super) fn base_load(r: &Robot) -> u32 {
    match r.role.as_str() {
        "heavy" => 20,
        "infantry" => 100,
        _ => 0,
    }
}

#[derive(Default)]
pub(super) struct Sortie {
    // UC seats 1, 3 and 4. An uninterrupted run survives shooting and
    // lane changes, but never a death, a new task or a change of control.
    released: u32,
    loading: u32,
    holding: u32,
}

impl Sortie {
    fn released(&self, r: &Robot) -> bool {
        self.released & (1 << r.slot) != 0
    }
    pub(super) fn loading(&self, r: &Robot) -> bool {
        self.loading & (1 << r.slot) != 0
    }
    pub(super) fn holding(&self, r: &Robot) -> bool {
        self.holding & (1 << r.slot) != 0
    }

    fn plan(&mut self, f: Battlefield, pair: Option<(u32,usize)>, orders: &mut BTreeMap<String,Order>) {
        let Battlefield {e, team, other, bots, ..} = f;
        let last = std::mem::take(self);
        if e.ai_difficulty(team).is_none() { return; }
        let mut attack = 0;
        let mut short = 0;
        let mut partners = 0;
        for &r in bots {
            let need = base_load(r);
            if need == 0 || !r.alive || r.red_card || r.weak || e.uc_blind(r) { continue; }
            let o = &orders[&r.id];
            let bit = 1 << r.slot;
            let member = pair.is_some_and(|(wing,_)| r.role=="heavy" || wing==r.slot)
                && matches!(o.job,"cover"|"siege"|"open");
            if member { partners |= bit; }
            let charging = matches!(o.job,"siege"|"raid"|"open")
                || o.job=="cover" && o.points.first().is_some_and(|p|SIEGE.contains(p));
            if charging { attack |= bit; }
            if !charging && !member { continue; }
            if last.released(r) || r.last_raw_zones.iter().any(|z|z.strip_suffix("_base")==Some(other)) {
                self.released |= bit;
            } else if r.ammo < need {
                short |= bit;
            }
        }
        // Keep the selected gun and escort together. A spare rifle needing
        // a refill must not veto a loaded pair, or recall an ongoing attack.
        let blocked = if partners==0 { attack & short != 0 } else { partners & short != 0 };
        let waiting = (if blocked { attack | partners } else { short }) & !self.released;
        self.released |= attack & !waiting;
        let (keep,down) = if waiting!=0 { revive::return_budget(e,team) } else { (0.,false) };
        for &r in bots {
            let bit = 1 << r.slot;
            let o = orders.get_mut(&r.id).unwrap();
            // Stock up already on a forward post mission if we touch a
            // legal shop. No diversion or distant purchase for that alone.
            if waiting & bit == 0 {
                if r.ammo < base_load(r) && !self.released(r)
                    && matches!(o.job,"push"|"capture"|"breach"|"demolish"|"cover")
                    && o.points.first().is_some_and(|p|p[0]>=14.) {
                    self.loading |= bit;
                }
                continue;
            }
            let lane = usize::from(o.points[0][1]>7.5);
            o.job = "cover";
            o.points = &AWAY[lane..=lane];
            o.watch = None;
            o.pursue = None;
            if short & bit == 0 {
                // Keep a loaded wing on the near side of the outpost, out
                // of the heavy's path to and from the only clear RFID edge.
                if r.role=="infantry" && short & (1<<1)!=0 {o.points=&SUPPORT[1..2];}
                if r.role=="heavy" {o.points=&AWAY[2..3];}
                continue;
            }
            self.loading |= bit;
            if !r.pending_ammo.is_empty() {
                self.holding |= bit;
                continue;
            }
            let bank = &e.teams[team];
            let (kind,bought) = if r.role=="heavy" { ("42mm",bank.purchased_42) } else { ("17mm",bank.purchased_17) };
            let price = &e.rules["economy"]["ammo"][kind];
            let left = (price["team_purchase_cap"].as_u64().unwrap() as u32).saturating_sub(bought);
            let batch = price["local_batch"].as_u64().unwrap() as u32;
            let spare = bank.resources - keep;
            let emergency = r.role=="infantry" && revive::emergency_reload(r.ammo,down,bank.resources,keep);
            if left < batch || (if emergency {bank.resources} else {spare}) < price["local_cost"].as_f64().unwrap() { continue; }
            let here = f.local(pos(r));
            for owner in [other,team] {
                let post = &e.positions[&format!("{owner}_outpost")];
                if post.controller!=team || post.control!="full" {continue;}
                let [x,y] = e.court.outposts[owner];
                let dir = if owner=="red" {1.} else {-1.};
                let card = f.local([x+if r.role=="heavy" {0.18*dir} else {0.},y-0.8*dir]);
                if here[0] <= card[0]+1. && (owner==other || distance(here,card)<=3.5) {
                    o.refill_at = Some(card);
                    break;
                }
            }
            // Leave the weapons free for nearby threats. Don't spend the
            // remote disengagement window firing at a distant structure.
            if o.refill_at.is_some() || left >= price["remote_batch"].as_u64().unwrap() as u32
                && spare>=price["remote_cost"].as_f64().unwrap() && e.duration-f.t>6. {
                self.holding |= bit;
                o.defer_reload = r.ammo>0;
            }
        }
        if self.holding!=0 { self.holding |= waiting & !short; }
    }
}

/// One release per escort. Detours after release never recall the point.
pub(super) struct Assault {
    pub(super) wing: u32,
    formed: f64,
    launched: Option<f64>,
    closing: Option<(f64,f64)>,
    save_gun: bool,
    save_wing: bool,
}

impl Assault {
    pub(super) fn conserve(&self,r:&Robot,o:&Order)->bool {
        matches!(o.job,"siege"|"cover") && (r.role=="heavy" && self.save_gun
            || r.slot==self.wing && self.save_wing)
    }

    fn plan(old:Option<Self>, f:Battlefield, pair:Option<(u32,usize)>, wipe:bool)->Option<Self> {
        let (wing,lane)=pair?;
        let Battlefield {e,team,other,t,..}=f;
        if f.mode!="auto" || e.ai_difficulty(team)!=Some(crate::AiDifficulty::Infinity)
            || !f.open || f.danger || e.duration-t<=8. || e.bases[other].hp<=400. {
            return None;
        }
        let h=*f.bots.iter().find(|r|r.role=="heavy")?;
        let w=*f.bots.iter().find(|r|r.slot==wing && r.role=="infantry")?;
        let mut a=old.filter(|a|a.wing==wing).unwrap_or(Self {
            wing,formed:t,launched:None,closing:None,save_gun:false,save_wing:false
        });
        let hx=f.local(pos(h))[0];
        let wx=f.local(pos(w))[0];
        let on=|r:&Robot|r.last_raw_zones.iter().any(|z|z.strip_suffix("_base")==Some(other));
        let (gun_in,wing_in)=(on(h),on(w));
        let eta=|r:&Robot,index:usize|distance(f.local(pos(r)),SIEGE[index])/r.speed_reference_mps.max(0.5);
        let ahead=eta(h,lane)-eta(w,1-lane);
        // The wing may need the longer side ramp. Send it early when the
        // speeds are close. Never turn it back after it passes the gate.
        if a.launched.is_none() && (wx>=19. || gun_in || wing_in
            || (t-a.formed>=12. || hx>=14.
                && (wipe || hx>=17. || ahead<=1.))) {
            a.launched=Some(t);
        }
        // A real detour can take longer than a burst. Renew the window
        // only for measured progress, never for circling or standing still.
        if gun_in != wing_in {
            let gap=if gun_in {distance(f.local(pos(w)),SIEGE[1-lane])}
                else {distance(f.local(pos(h)),SIEGE[lane])};
            if a.closing.is_none_or(|(best,_)|gap+0.45<best) {a.closing=Some((gap,t));}
        }
        let approaching=a.launched.is_none_or(|at|t-at<26.)
            && a.closing.is_none_or(|(_,at)|t-at<5.5) && !(gun_in && wing_in);
        a.save_gun=approaching && h.ammo<=5 && (!gun_in || h.ammo<=3 && wx>=16.);
        a.save_wing=approaching && (a.launched.is_none() || w.ammo<=12 && hx>=14.
            && (!wing_in || w.ammo<=6 || t-w.last_shot_time<1.8));
        Some(a)
    }
}

#[derive(Default)]
pub(super) struct Progress {
    anchor: P,
    since: f64,
    until: f64,
    points: &'static [P],
}

impl Progress {
    fn observe(&mut self, r:&Robot, time:f64, eligible:bool) -> bool {
        if !eligible || distance(self.anchor,pos(r))>0.6 || time-r.last_shot_time<1. {
            self.anchor=pos(r);
            self.since=time;
            if !eligible {self.until=0.;}
        }
        if time<self.until {return true;}
        if time-self.since<4. {return false;}
        self.anchor=pos(r);
        self.until=time+4.;
        self.since=self.until;
        true
    }
}

#[derive(Clone, Copy)]
pub(super) struct Battlefield<'a> {
    e: &'a Engine,
    team: &'a str,
    other: &'a str,
    bots: &'a [&'a Robot],
    reserved: &'a dyn Fn(&Robot) -> bool,
    mode: &'a str,
    t: f64,
    secure: bool,
    captured: bool,
    open: bool,
    danger: bool,
    bypass: bool,
    attackers: usize,
    approach: Option<usize>,
    incoming: bool,
    empowered: bool,
    push_post: Option<bool>,
    press: bool,
    outlook: policy::Outlook,
    dart_push: bool,
    work_threat: Option<(usize, &'a str)>,
}

#[derive(Default)]
struct Line<'a> {
    guard: Option<&'a Robot>,
    infantry: Vec<&'a Robot>,
    rear: Option<u32>,
    group: Vec<&'a Robot>,
}

// Lower cost is preferable. Express resource shortfalls as extra travel
// seconds, not as hard exclusions from the whole team's defensive line.
#[derive(Clone, Copy)]
enum Duty { Point, Escort, Bypass }

impl Battlefield<'_> {
    fn disabled(&self, r: &Robot) -> bool {
        !self.fighting(r) || r.power_cutoff_until > self.t || r.launcher_fault
            || r.heat_permanent_lock || r.overheated || r.overspeed_permanent_lock
            || r.overspeed_lock_until > self.t
    }

    fn cost(&self, r: &Robot, goal: P, duty: Duty) -> f64 {
        let spec = &self.e.specs[&r.role];
        let cooling = (r.cooling_rate * r.cooling_multiplier).max(r.cooling_rate + r.cooling_bonus);
        let rounds = ((r.max_heat - r.heat + 2. * cooling).max(0.)
            / spec.heat_per_shot.max(0.01)).floor().min(r.ammo as f64);
        let hp = (r.hp / r.max_hp.max(1.)).clamp(0., 1.);
        let distance_left = distance(pos(r), goal);
        let travel = distance_left / r.speed_reference_mps.max(0.5);
        let cap = (r.supercap_energy_j / 100.).clamp(0., 1.);
        let burst = (rounds / 10.).min(1.);
        let penalty = match duty {
            Duty::Point => 3. * (1. - hp) + 2.5 * (1. - burst) + 0.5 * (1. - cap),
            Duty::Escort => 1.5 * (1. - hp) + 3. * (1. - burst),
            Duty::Bypass => 2. * (1. - hp) + (1. - burst) + (1. - cap)
                + self.fit(r).map_or(1.5, |fit| fit.seconds * (1. - r.transform_progress)),
        };
        travel + penalty + if self.disabled(r) { 100. } else { 0. }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Operation {
    Guard,
    RescueBase,
    Recover,
    Raid,
    Stage,
    Advance,
    Empowered,
}

pub(super) fn to_local(e: &Engine, team: &str, p: P) -> P {
    if team == "red" {
        p
    } else {
        [e.court.width - p[0], e.court.height - p[1]]
    }
}

impl<'a> Battlefield<'a> {
    pub(super) fn assess(
        side: &Side,
        e: &'a Engine,
        team: &'a str,
        other: &'a str,
        bots: &'a [&'a Robot],
        mode: &'a str,
        reserved: &'a dyn Fn(&Robot) -> bool,
    ) -> Self {
        let t = e.time();
        let local = |p| to_local(e, team, p);
        let home = &e.positions[&format!("{team}_outpost")];
        let away = &e.positions[&format!("{other}_outpost")];
        let base = &e.positions[&format!("{team}_base")];
        let secure = home.controller == team
            && home.control == "full"
            && !home.active.iter().any(|s| s == other);
        let captured = away.controller == team;
        let open = e.bases[other].armor_open;
        let danger = base.controller != team || base.active.iter().any(|s| s == other);
        let home_point = local(HOME[2]);
        // Project the next contested card, including a bypass into the fortress.
        // Require inward movement for early warnings outside the card itself.
        let closing = |m: &Track, goal: P, radius: f64| {
            let current = distance(m.p, goal);
            let fraction = e.ai_difficulty(team).map_or(1., |d| [0., 0.4, 0.8, 1., 1.][d.index()]);
            let future = current + fraction * (distance(m.predict(t), goal) - current);
            t - m.seen < 2. && (current < radius || future < radius + 1. && future + 0.65 < current)
        };
        let attackers = side
            .tracks
            .values()
            .filter(|m| closing(m, home_point, 3.))
            .count();
        let approach = side
            .tracks
            .iter()
            .filter(|(id, m)| side.recon.advancing(id, t) && local(m.predict(t))[0] < 15.5)
            .min_by(|(_, a), (_, b)| {
                distance(a.p, home_point).total_cmp(&distance(b.p, home_point))
            })
            .map(|(_, m)| usize::from(local(m.predict(t))[1] > 7.5));
        let incoming = attackers > 0 || approach.is_some();
        let bypass = side
            .tracks
            .values()
            .any(|m| closing(m, local(FORTRESS), 2.3));

        let empowered = e.runes[team].mode == "large" && e.rune_enabled(team);
        Self {
            press: false,
            outlook: policy::Outlook::default(),
            dart_push: false,
            work_threat: None,
            push_post: None,
            e,
            team,
            other,
            bots,
            reserved,
            mode,
            t,
            secure,
            captured,
            open,
            danger,
            bypass,
            attackers,
            approach,
            incoming,
            empowered,
        }
    }
    fn local(&self, p: P) -> P {
        to_local(self.e, self.team, p)
    }
    fn reserve(&self, r: &Robot) -> u32 {
        let Self { team, e, .. } = *self;
        let fort = &e.zones[&format!("{team}_fortress")].occupants;
        if e.fortress_active(team) && fort.contains(&r.id) && r.role != "heavy" {
            e.teams[team].fortress_ammo
        } else {
            0
        }
    }
    fn operable(&self, r: &Robot) -> bool {
        let Self { e, reserved, .. } = *self;
        r.alive
            && !r.red_card
            && !r.weak
            && !r.tipped
            && !r.main_offline()
            && !e.uc_blind(r)
            && !reserved(r)
            && r.hp >= 0.29 * r.max_hp
    }
    fn ready(&self, r: &Robot) -> bool {
        self.operable(r) && (r.ammo > 0 || self.reserve(r) > 0)
    }
    fn fighting(&self, r: &Robot) -> bool {
        self.ready(r)
            && r.ammo > 0
            && (r.role != "heavy"
                || matches!(r.launcher.as_str(), "installed" | "fitted")
                    && !r.gripper_unit()
                    && if r.dual_cargo.is_some() {
                        // Stored ore is outside the firing mechanism. A moving
                        // drawer, active pickup or unstowed arm still blocks it.
                        crate::dual_launcher::DualLauncher::available(r,&crate::Action::default())
                    } else { r.carried_units==0 })
    }
    fn fit(&self, r: &Robot) -> Option<TunnelFit> {
        let e = self.e;
        tunnel_fit(
            r.transform_allowed,
            &e.robot_models[&r.design_slot().to_string()],
            &e.rules,
        )
    }
    fn operation(&self, staging: bool, raid: bool) -> Operation {
        if self.danger {
            Operation::RescueBase
        } else if self.mode == "guard" {
            Operation::Guard
        } else if staging {
            Operation::Stage
        } else if raid {
            Operation::Raid
        } else if self.mode == "auto"
            && (self.bypass || self.attackers >= 2 && !self.captured && !self.empowered)
        {
            Operation::Recover
        } else if self.empowered {
            Operation::Empowered
        } else {
            Operation::Advance
        }
    }
}

impl Side {
    // A radar wave reports down seats, including the sentry, even when the
    // last fight was outside the gunner's view. Never infer a wipe from an
    // empty camera or look up unseen positions / future respawn times.
    fn exploit_wipe(&mut self, f: Battlefield) -> bool {
        let e=f.e;
        if f.mode!="auto" || f.danger || !e.radar[f.team].online() {
            self.breach_until=0.;
            return false;
        }
        if e.tick>0 && e.tick%2==0 {
            let mut ground=e.robots.iter().filter(|r| r.team==f.other && r.role!="aerial").peekable();
            if ground.peek().is_some() && ground.all(|r| !r.alive || r.red_card) {
                // The opportunity belongs to the team, including when the
                // heavy is at the workbench. Break post protection first.
                // A local reload plus the trip off the deck can take longer
                // than one capture. Give Infinity time for both objectives.
                let cycles=if e.ai_difficulty(f.team)==Some(crate::AiDifficulty::Infinity) {2.} else {1.};
                self.breach_until=f.t+cycles*e.rules["control"]["capture_s"].as_f64().unwrap();
            }
        }
        self.breach_until>f.t
    }

    // Keep two seats together through the post approach. The rear can
    // still recover the home card without cancelling both attackers.
    fn post_column(&self, f: Battlefield) -> Option<(u32,u32)> {
        let release = f.e.ai_difficulty(f.team).map_or(25., |d| [70., 40., 20., 16., 12.][d.index()]);
        if f.mode!="auto" || f.t < release || f.danger || f.bypass || f.attackers>=2
            || self.battery.is_some() || f.push_post==Some(true) || f.work_threat.is_some()
            || f.captured && !f.open || f.e.runes[f.team].status=="activating" {
            return None;
        }
        let ready=|r:&&Robot| f.fighting(r) && self.recapture!=Some(r.slot);
        let mut seats=f.bots.iter().copied().filter(ready);
        let count=seats.clone().count();
        if count<2 || (self.protect_lead || f.incoming) && count<3 && self.post_pair.is_none() {
            return None;
        }
        let depth=|r:&Robot|f.local(pos(r))[0];
        let gun=seats.clone().find(|r|r.role=="heavy" && r.launcher=="installed" && r.ammo>=3);
        // Once the infantry have the post, let the formation clear the
        // gate instead of issuing another capture order at their backs.
        if gun.is_none() && (f.captured || f.open && self.formation.attacking()
            || self.protect_lead && self.post_pair.is_none()) {return None;}
        let wing=seats.clone().filter(|r|r.role=="infantry").min_by_key(|r|(
            !self.post_pair.is_some_and(|(_,w)|w==r.slot), (f.cost(r,f.local(AWAY[1]),Duty::Point)*10.) as u32))?;
        let point=gun.or_else(||seats.find(|r|r.slot!=wing.slot && r.role=="infantry"))?;
        let same=self.post_pair==Some((point.slot,wing.slot));
        // Standing on our own temporary post cannot promote it to full
        // control. Leave a real guard on the card and release the pair.
        let guarded=!f.secure && !f.incoming && f.e.ai_difficulty(f.team)==Some(crate::AiDifficulty::Infinity)
            && f.e.positions.get(&format!("{}_outpost",f.team)).is_some_and(|post|
                post.controller==f.team && post.control=="temporary" && !post.active.iter().any(|s|s==f.other)
                && f.bots.iter().any(|m|m.slot!=point.slot && m.slot!=wing.slot && f.fighting(m)
                    && m.last_raw_zones.iter().any(|id|post.zones.contains(id))));
        if !same && (depth(wing).min(depth(point)) < 7. || distance(pos(wing),pos(point))>7.
            || !f.secure && !guarded && (self.recapture.is_none() || self.protect_lead)
            || f.incoming && gun.is_none()) {return None;}
        if same && (depth(wing).min(depth(point))<5. || distance(pos(wing),pos(point))>10.) {return None;}
        Some((point.slot,wing.slot))
    }

    // Score both pairs independently. Without a foothold, budget one capture
    // and a second crossing for the base, not a full match at maximum rate.
    fn score_plan(&mut self, field: Battlefield) {
        let Battlefield {e,team,other,t,mode,danger,bots,..}=field;
        let gap=e.teams[other].control.unwrap_or(0).saturating_sub(e.teams[team].control.unwrap_or(0));
        let lead=e.teams[team].control.unwrap_or(0).saturating_sub(e.teams[other].control.unwrap_or(0));
        // Bank a sustained advantage by shortening the supply line. Avoid
        // changing the whole team's orders on each scoring tick.
        let left=e.duration-t;
        let protect_window = e.ai_difficulty(team)
            .map_or(e.duration, |d| [e.duration, e.duration, 240., 120., 75.][d.index()]);
        // Do not vacate a second post or give a lobber a free firing lane
        // just because an early capture paid off. Shorten the line late.
        self.protect_lead=mode=="auto" && (left<=protect_window || danger)
            && lead>=if self.protect_lead {10} else {32};
        let rate=&e.rules["control"];
        let capture=rate["capture_s"].as_f64().unwrap();
        let (home,away,base)=if team=="red" {("red_outpost","blue_outpost","blue_base")}
            else {("blue_outpost","red_outpost","red_base")};
        let ours=e.controls(home,team);
        let pair=ours && e.controls(away,team);
        let bases=!danger && e.controls(base,team);
        let post_time=if pair {left} else {(left-capture-4.).max(0.)*0.6};
        let base_time=if bases {left} else if field.captured && field.open {
            (left-capture-6.).max(0.)*0.5
        } else {0.};
        let budget=post_time*rate["outpost_pair_rate_per_s"].as_f64().unwrap()
            +base_time*rate["base_pair_rate_per_s"].as_f64().unwrap();
        self.must_finish=mode=="auto" && gap>0 && gap as f64 >
            budget * if self.must_finish {0.75} else {1.};
        // One vehicle interrupts double-outpost scoring. Keep its partner
        // available for the other card and don't rotate through a capture.
        let rapid=e.ai_difficulty(team)==Some(crate::AiDifficulty::Infinity);
        let contested = !field.secure || field.incoming;
        let guard_card = (rapid && contested || e.ai_difficulty(team)==Some(crate::AiDifficulty::Final) && !field.secure) && !field.bypass && field.work_threat.is_none()
            && bots.iter().filter(|r|field.fighting(r)).take(3).count()==3;
        self.recapture=if mode=="auto" && !danger && (!ours || guard_card) && (!self.must_finish
            || left>45. && bots.iter().filter(|r|field.fighting(r)).count()>=3) {
            bots.iter().copied().filter(|r|(r.role=="infantry" || (rapid || guard_card) && r.role=="sentry") && field.fighting(r))
                .min_by_key(|r|(rapid && self.finisher.is_some_and(|(wing,_)|wing==r.slot),
                    self.recapture!=Some(r.slot),
                    rapid && !r.last_raw_zones.iter().any(|z|e.positions[home].zones.contains(z)),
                    guard_card && r.role!="sentry" && bots.iter().any(|g| g.role=="sentry"
                        && field.fighting(g) && distance(field.local(pos(g)),HOME[2])<5.),
                    (distance(field.local(pos(r)),HOME[2])*10.) as u32)).map(|r|r.slot)
        } else {None};
    }

    // Carry the current attack through one affordable local reload. The
    // driver still has to reach the outpost and buy from the referee.
    fn front_reload(&mut self, f: Battlefield, full: bool) -> bool {
        let Battlefield {e,team,other,bots,..}=f;
        let pair=self.finisher.is_some_and(|(wing,_)| {
            self.recapture!=Some(wing) && bots.iter().any(|r|r.slot==wing
                && f.fighting(r) && f.local(pos(r))[0]>=14.)
        });
        let eligible=pair && f.mode=="auto" && e.ai_difficulty(team)==Some(crate::AiDifficulty::Infinity)
            && f.open && !f.danger && !f.bypass && f.attackers<2 && self.battery.is_none()
            && f.captured && full && bots.iter().any(|r| {
                if r.role!="heavy" || r.launcher!="installed" || r.ammo!=0 || !f.operable(r)
                    || r.hp<0.3*r.max_hp || f.local(pos(r))[0]<14.
                    || distance(pos(r),e.court.outposts[other])>=6. {return false;}
                let p=&e.rules["economy"]["ammo"]["42mm"];
                let bank=&e.teams[team];
                !r.pending_ammo.is_empty() || bank.resources>=p["local_cost"].as_f64().unwrap()
                    && u64::from(bank.purchased_42)<p["team_purchase_cap"].as_u64().unwrap()
            });
        if !eligible {
            self.reload_deadline=None;
            return false;
        }
        f.t<*self.reload_deadline.get_or_insert_with(||
            f.t+e.rules["control"]["capture_s"].as_f64().unwrap())
    }

    pub(super) fn direct(&mut self, mut field: Battlefield, orders: &mut BTreeMap<String, Order>) {
        let Battlefield {
            e,
            team,
            other,
            bots,
            mode,
            reserved,
            ..
        } = field;
        // An entry interrupts immediately. Leaving the RFID border for a
        // frame cannot repeatedly release and recall the same defenders.
        if mode!="auto" {self.defend_base_until=0.;}
        else if field.danger {self.defend_base_until=field.t+0.8;}
        else if field.t<self.defend_base_until {field.danger=true;}
        field.outlook = self.outlook.sample(e,team,other,mode=="auto" && self.captain.is_some());
        // A launch or a missed dart is not a breach. Release a real pair,
        // never a lone runner, only during confirmed referee blindness.
        field.dart_push = mode=="auto" && field.secure && !field.incoming && !field.danger
            && !field.bypass && e.runes[team].status!="activating" && e.uc_dart_window(other)
            && bots.iter().filter(|r|field.fighting(r) && field.local(pos(r))[0]>=9.).count()>=2;
        // Keep the work arm on task. A single rear guard cuts off a
        // sighted intruder instead of pulling the assault pair back.
        if mode=="auto" && !field.danger && !field.bypass && !field.dart_push
            && !self.formation.attacking() && field.attackers<2 {
            if let Some(h)=e.robots.iter().find(|h|h.team==team && h.role=="heavy"
                && h.alive && (h.unit_pickup.is_some() || matches!(h.arm_mode.as_str(),"pick"|"assembly"))) {
                field.work_threat=e.robots.iter()
                    .filter_map(|r|self.tracks.get(&r.id).map(|m|(r.id.as_str(),m)))
                    .filter(|(_,m)|field.t-m.seen<1.
                    && distance(m.p,pos(h))<5. && field.local(m.p)[0]<14.)
                    .min_by(|(_,a),(_,b)|distance(a.p,pos(h)).total_cmp(&distance(b.p,pos(h))))
                    .map(|(id,m)|(usize::from(field.local(m.p)[1]>7.5),id));
                if field.work_threat.is_some() {field.incoming=true;}
            }
        }
        self.score_plan(field);
        let away = &e.positions[&format!("{other}_outpost")];
        let vulnerable = away.controller != other || away.control != "full";
        let breach = self.exploit_wipe(field);
        if breach {
            self.protect_lead=false;
            self.recapture=None;
            self.battery=None;
        } else {
            self.coordinate_support(e, team, other, bots, mode, |p| field.local(p), &reserved);
        }
        let (target, press) = self.pressure.assess(
            e,
            team,
            other,
            !field.danger && !field.incoming && !field.bypass,
            field.outlook,
        );
        if !breach && matches!(mode, "auto" | "push") && !field.danger && !self.protect_lead {
            // Send the reserve with a viable pair while our card is safe.
            // Leave the rally and emergency orders in control of movement.
            let reinforce = e.ai_difficulty(team)==Some(crate::AiDifficulty::Infinity)
                && field.secure && !field.incoming && !field.bypass && field.attackers==0
                && bots.iter().filter(|r| field.fighting(r) && r.ammo>=10).take(2).count()==2;
            field.press = press || field.dart_push || reinforce;
            if let Some(home) = target.filter(|&home| home || !field.bypass && field.attackers < 2)
            {
                let gun = bots
                    .iter()
                    .any(|r| r.role == "heavy" && r.launcher == "installed" && field.fighting(r));
                if gun && (self.battery.is_none() || e.structure_defense(other, false) >= 1.) {
                    self.battery = None;
                    field.push_post = Some(home);
                }
            }
        }
        // Losing full outpost control exposes the upper plates. A forward
        // pair can shoot those while the infantry opens the lower armour.
        // A surviving forward escort can call the gun out of the home
        // rendezvous. Keep the infantry already across the gate on the base.
        let reinforcement = field.open && vulnerable && !field.danger && !field.bypass
            && field.attackers < 2 && self.battery.is_none()
            && bots.iter().any(|r|r.role!="heavy" && field.fighting(r)
                && field.local(pos(r))[0]>=16.);
        self.post_pair=if breach {None} else {self.post_column(field)};
        let paired_gun=self.post_pair.is_some_and(|(p,_)|p==1);
        let still_exposed = self.finisher.is_some() && vulnerable;
        // A forward pair can exploit a temporary loss of enemy post control.
        // Keep the recapture seat independent of the escort, and don't wait
        // for both the base and the outpost to have been fully occupied.
        let column=mode=="auto" && e.ai_difficulty(team)==Some(crate::AiDifficulty::Infinity)
            && field.open && vulnerable && !field.danger && !field.bypass && field.attackers<2
            && self.battery.is_none() && (field.secure || self.recapture.is_some() || self.must_finish)
            && bots.iter().any(|r|r.role=="infantry" && self.recapture!=Some(r.slot)
                && field.fighting(r) && field.local(pos(r))[0]>=9.);
        let reloading=self.front_reload(field,!breach && away.control=="full");
        self.finisher = bots
            .iter()
            .copied()
            .find(|r| {
                (!breach || vulnerable) && (field.open || breach)
                    && (breach || !self.protect_lead || paired_gun || still_exposed || column && field.captured)
                    && (self.recapture.is_none() || paired_gun || still_exposed || column)
                    && (breach || mode=="push" || self.must_finish || !field.bypass && field.attackers<2)
                    && (breach || field.captured || still_exposed || reinforcement || paired_gun && vulnerable || column)
                    && !field.danger
                    && matches!(mode, "auto" | "push")
                    && r.role == "heavy"
                    && r.launcher == "installed"
                    && (field.fighting(r) || (breach || reloading) && r.ammo==0 && r.alive && !r.red_card
                        && !r.tipped && !r.weak && !e.uc_blind(r) && !(field.reserved)(r))
                    && field.local(pos(r))[0] >= if column { 5. }
                        else if reinforcement || still_exposed || paired_gun { 8. }
                        else if field.outlook.foothold && field.secure && !field.incoming { 12. }
                        else { 13. }
                    && (breach || reloading || r.ammo >= if self.finisher.is_some() { 1 } else { 3 })
            })
            .and_then(|gun| {
                bots.iter()
                    .copied()
                    .filter(|r| r.role != "heavy" && field.fighting(r))
                    .filter(|r| self.recapture!=Some(r.slot))
                    .filter(|r| !reloading || self.finisher.is_some_and(|(wing,_)|wing==r.slot))
                    .filter(|r| if breach { r.role=="infantry" && field.local(pos(r))[0]>=14. }
                        else { self.finisher.is_some() || field.local(pos(r))[0]>=9. })
                    .min_by_key(|r| {
                        (
                            field.disabled(r),
                            r.role!="infantry",
                            e.ai_difficulty(team).is_some() && !self.sortie.released(r) && r.ammo<base_load(r),
                            column && field.local(pos(r))[0]<9.,
                            column && self.finisher.is_some_and(|(slot,_)|slot!=r.slot),
                            !self.post_pair.is_some_and(|(_,w)|w==r.slot),
                            reinforcement && field.local(pos(r))[0]<16.
                                && self.finisher.is_none_or(|(slot,_)| slot!=r.slot || field.local(pos(r))[0]<14.),
                            self.finisher.is_none_or(|(slot, _)| slot != r.slot),
                            (field.cost(r, pos(gun), Duty::Escort) * 100.) as u32,
                        )
                    })
                    .map(|wing| {
                        (
                            wing.slot,
                            self.finisher.map_or_else(
                                || usize::from(field.local(pos(gun))[1] > 7.5),
                                |v| v.1,
                            ),
                        )
                    })
            });
        self.assault=Assault::plan(self.assault.take(),field,self.finisher,breach);
        if self.finisher.is_some() || breach {
            self.battery = None;
            field.push_post = (breach && !vulnerable).then_some(false);
            self.regroup = None;
            self.flank = None;
            self.raid = None;
        }
        self.update_clash(e, team);
        let watch = self.pick_focus(field);
        let mut line = Line::default();
        if self.battery.is_some() || breach {
            // Artillery and a confirmed wipe each assign their own lanes.
            // Do not leave an old rally or pending raid active in parallel.
            self.raid = None;
            self.flank = None;
            self.anchor = None;
            self.fort_guard = None;
            self.regroup = None;
            self.formation = formation::Formation::default();
        } else {
            line = self.deploy(field);
            let staging = self.post_pair.is_none() && !self.protect_lead && self.stage_wave(field, &line);
            let lanes = self.choose_route(field, &line, staging);
            let operation = field.operation(staging, self.raid.is_some());
            self.coordinate_line(field, &line, operation, lanes);
        }
        self.issue(field, &line, watch, orders);
        self.sortie.plan(field, self.finisher, orders);
    }
    fn pick_focus(&mut self, field: Battlefield) -> Option<P> {
        let Battlefield {
            bots,
            t,
            mode,
            danger,
            bypass,
            e,
            ..
        } = field;
        let local = |p| field.local(p);
        let ready = |r: &Robot| field.ready(r);
        let home_point = local(HOME[2]);
        let away_point = local(AWAY[2]);
        let field_captain = bots
            .iter()
            .copied()
            .find(|r| Some(r.slot) == self.captain && ready(r));
        let score = |id: &str, m: &Track| {
            let p = m.predict(t);
            let proximity = bots
                .iter()
                .filter(|r| ready(r))
                .map(|r| distance(pos(r), p))
                .fold(12., f64::min);
            let key = if let Some(b) = &self.battery {
                b.heavy
            } else if danger || bypass {
                local(if danger { BASE[0] } else { FORTRESS })
            } else if mode == "push" || field.dart_push || field.outlook.siege && field.captured {
                away_point
            } else {
                home_point
            };
            // Cost of fighting the target's nearby cover, on either half.
            let cover: f64 = self
                .tracks
                .iter()
                .filter(|(k, ally)| k.as_str() != id && t - ally.seen < 2.)
                .map(|(_, ally)| (1. - distance(ally.predict(t), p) / 4.).max(0.) * (1. + ally.hp))
                .sum();
            let support = bots
                .iter()
                .filter(|r| ready(r) && distance(pos(r), p) < 6.)
                .count();
            proximity * 0.6 + distance(p, key) * 0.45 + m.hp * 4. + (t - m.seen) * 2. + 1.7 * cover
                - self.recon.priority(id, t, local(p)[0] < 14.)
                - 0.7 * support as f64
                - if e.ai_difficulty(field.team)==Some(crate::AiDifficulty::Infinity) && t-m.seen<0.5
                    && !danger && !bypass && support>=2 {
                    2. + if m.hp<0.45 { 2. } else { 0. }
                } else { 0. }
                - if field.outlook.duel && support>=2 && !danger && !bypass
                    && self.recon.working(id,t) { 3. } else { 0. }
                - if mode == "auto"
                    && !danger
                    && !bypass
                    && field_captain.is_some_and(|r| {
                        self.visible
                            .get(&r.slot)
                            .is_some_and(|ids| ids.iter().any(|k| k == id))
                    })
                {
                    1.8
                } else {
                    0.
                }
                - if (danger || bypass) && local(p)[0] < 8. {
                    6.
                } else {
                    0.
                }
                - if self.focus.as_deref() == Some(id) {
                    1.4
                } else {
                    0.
                }
        };
        let target = self
            .tracks
            .iter()
            .min_by(|(a, x), (b, y)| score(a, x).total_cmp(&score(b, y)));
        let urgent = mode != "auto" || danger || bypass || field.dart_push || field.empowered;
        if self.tempo.designate(e,field.team,target.map(|(id,_)|id.as_str()),urgent) {
            self.focus = target.map(|(id, _)| id.clone());
        } else if self.focus.as_ref().is_some_and(|id|self.tracks.get(id).is_none_or(|m| t-m.seen>1.5)) {
            self.focus = None;
        }
        self.focus.as_ref().and_then(|id|self.tracks.get_key_value(id)).map(|(id, m)| {
            let [x, y] = if self.recon.live(id, t) {
                m.p
            } else {
                m.predict(t)
            };
            [x.clamp(0., e.court.width), y.clamp(0., e.court.height)]
        })
    }
    fn deploy<'a>(&mut self, field: Battlefield<'a>) -> Line<'a> {
        let Battlefield {
            e,
            team,
            other,
            t,
            mode,
            open,
            bots,
            reserved,
            danger,
            bypass,
            attackers,
            incoming,
            secure,
            captured,
            ..
        } = field;
        let local = |p| field.local(p);
        let ready = |r: &Robot| field.ready(r);
        let fighting = |r: &Robot| field.fighting(r);
        let home_point = local(HOME[2]);
        let away_point = local(AWAY[2]);
        let home = &e.positions[&format!("{team}_outpost")];
        let away = &e.positions[&format!("{other}_outpost")];
        let fort = &e.zones[&format!("{team}_fortress")].occupants;
        let on = |r: &Robot, zones: &[String]| {
            zones.iter().any(|z| e.zones[z].occupants.contains(&r.id))
        };
        let fortress = &e.rules["buffs"]["fortress"];
        let opening = |r: &Robot| {
            r.role == "infantry"
                && r.fortress_hold > 0.
                && !open
                && t - r.fortress_last_contact
                    <= fortress["enemy_timer_retention_s"].as_f64().unwrap()
        };
        let mut ground: Vec<_> = bots
            .iter()
            .copied()
            .filter(|r| r.alive && !r.red_card && r.role != "heavy" && !opening(r) && !reserved(r))
            .collect();
        // Prefer an armed sentry. A depleted or absent guard hands over to
        // the closest fit seat, with a bias for a robot already on the card.
        let guard_score = |r: &Robot| {
            distance(pos(r), home_point) + if ready(r) { 0. } else { 20. }
                - if r.role == "sentry" { 9. } else { 0. }
                - if on(r, &home.zones) { 3. } else { 0. }
        };
        let guard = ground
            .iter()
            .copied()
            .min_by(|a, b| guard_score(a).total_cmp(&guard_score(b)))
            .filter(|r| r.role == "sentry" || danger || !secure || incoming || mode == "guard");
        ground.retain(|r| Some(r.slot) != guard.map(|g| g.slot));
        let mut infantry: Vec<_> = ground
            .iter()
            .copied()
            .filter(|r| r.role == "infantry")
            .collect();
        let mixed = infantry
            .iter()
            .any(|r| matches!(r.design_slot(), 2736 | 2737 | 2738));
        let rank = |r: &Robot| {
            let d = distance(pos(r), away_point);
            let cost = if t < 22. { 0. } else { d };
            cost + if ready(r) { 0. } else { 20. }
                - if on(r, &away.zones) { 6. } else { 0. }
                - if self.lead == Some(r.slot) { 2.5 } else { 0. }
        };
        infantry.sort_by(|a, b| {
            rank(a)
                .total_cmp(&rank(b))
                .then_with(|| compare_fit(field.fit(a), field.fit(b), mixed))
                .then(a.slot.cmp(&b.slot))
        });
        let occupant = e
            .robots
            .iter()
            .find(|r| r.team == team && fort.contains(&r.id));
        // A brief camera dropout should not send the same defender back
        // and forth between the fortress and a contested outpost.
        let threatened =
            danger || bypass || home.controller == other || incoming && (mode == "guard" || field.outlook.relief);
        if threatened {
            self.fort_until = t + 2.;
        }
        let retain = self.fort_guard.is_some() && t < self.fort_until && mode == "auto"
            && (!secure || !field.empowered && !field.dart_push && !captured);
        // A fortress buys time but cannot stop the base-pair clock. Keep
        // at least one operational ground vehicle free to reclaim the card.
        let needs_last_car = mode=="auto" && danger && !e.controls(&format!("{team}_base"),team)
            && bots.iter().filter(|r|fighting(r)).take(2).count()<2;
        let defender = if !needs_last_car && e.fortress_active(team) && (threatened || retain) {
            // RFID grants only one friendly slot. Never displace a human on it.
            bots.iter()
                .copied()
                .filter(|r| {
                    ready(r)
                        && !opening(r)
                        && r.role != "heavy"
                        && (threatened || self.fort_guard == Some(r.slot))
                        && occupant.is_none_or(|o| o.id == r.id)
                })
                .min_by(|a, b| {
                    let cost = |r: &Robot| {
                        distance(pos(r), local(FORTRESS))
                            - if Some(r.slot) == self.fort_guard {
                                12.
                            } else {
                                0.
                            }
                            - if Some(r.slot) == guard.map(|g| g.slot) {
                                6.
                            } else {
                                0.
                            }
                    };
                    cost(a).total_cmp(&cost(b))
                })
                .map(|r| r.slot)
        } else {
            None
        };

        self.fort_guard = defender;
        // Reserve one rear seat, not a separate guard, relief and fortress
        // defender for the same contact. Only a combat-ready heavy can escort.
        let count = bots.iter().filter(|r| fighting(r)).count();
        let keep_guard = mode == "guard"
            || danger
            || bypass
            || home.controller == other
            || count >= 3
                && !field.press
                && !(secure && (captured || e.rune_enabled(team)) && !incoming)
            || incoming && mode != "push";
        // A balance infantry already duelling on our half can hold the line.
        // Keep the handoff through gaps between camera sweeps so the sentry
        // has time to advance instead of repeatedly turning around.
        let can_rotate = mode != "guard"
            && count >= 3
            && !danger
            && !bypass
            && attackers < 2
            && defender.is_none()
            && guard.is_some_and(|g| g.role == "sentry" && fighting(g));
        self.anchor = self.anchor.filter(|&(slot, until)| {
            can_rotate
                && until > t
                && bots
                    .iter()
                    .any(|r| r.slot == slot && fighting(r) && local(pos(r))[0] < 14.)
        });
        if can_rotate && self.anchor.is_none() {
            if let Some(r) = bots.iter().find(|r| {
                matches!(r.design_slot(), 305 | 2735)
                    && fighting(r)
                    && (6.0..13.5).contains(&local(pos(r))[0])
                    && r.angular_velocity[2].abs() > 2.
                    && self.visible.get(&r.slot).is_some_and(|ids| {
                        ids.iter().any(|id| {
                            self.tracks
                                .get(id)
                                .is_some_and(|m| distance(m.p, pos(r)) <= 9.5)
                        })
                    })
            }) {
                self.anchor = Some((r.slot, t + 10.));
            }
        }
        // Keep the same eligible rear through brief gaps between sightings.
        // A real breach, a deliberate wave or a new fortress order wins immediately.
        let steady = mode == "auto" && !danger && !bypass && !field.empowered
            && !field.dart_push && !captured && field.push_post.is_none();
        let retained = self.rear_watch.filter(|&(slot, until)| steady && until > t
            && bots.iter().any(|r| r.slot == slot && fighting(r)));
        let rear = self.recapture.or(defender)
            .or_else(|| self.anchor.map(|a| a.0))
            .or_else(|| retained.map(|a| a.0))
            .or_else(|| guard.filter(|g| keep_guard && fighting(g)).map(|g| g.slot));
        self.rear_watch = if steady && incoming {
            rear.map(|slot| (slot, t + 4.))
        } else { retained.filter(|&(slot, _)| rear == Some(slot)) };
        let group: Vec<_> = bots
            .iter()
            .copied()
            .filter(|r| fighting(r) && Some(r.slot) != rear)
            .collect();

        // The rear is reserved first. Use the opening tunnel order as the
        // initial choice, then compare both assignments for the actual pair.
        let eligible = |r: &&Robot| Some(r.slot) != rear && fighting(r);
        let mut pair = infantry.iter().copied().filter(eligible);
        let first = pair.next();
        let previous = self.lead;
        let mut lead = first.map(|r|r.slot);
        let mut pending = None;
        if let (Some(a), Some(b)) = (first, pair.next()) {
            let (p,w) = if previous == Some(b.slot) { (b,a) } else { (a,b) };
            lead = Some(p.slot);
            let emergency = field.disabled(p) || p.hp < 0.4*p.max_hp || p.ammo < 5;
            let swap = |x:&Robot,y:&Robot| field.cost(x,away_point,Duty::Point)
                + 0.5*field.cost(y,pos(x),Duty::Escort)
                - if on(x,&away.zones) { 1.5 } else { 0. };
            let can_take = !field.disabled(w) && w.hp >= 0.4*w.max_hp && w.ammo >= 5;
            if can_take && emergency {
                lead = Some(w.slot);
            } else if can_take && mode=="auto" && t>=self.lead_until && !danger
                && !self.formation.attacking() && self.raid.is_none() && self.finisher.is_none()
                && self.flank.is_none() && self.regroup.is_none()
                && swap(w,p)+0.8 < swap(p,w) {
                let since = self.relief.filter(|v|v.0==w.slot).map_or(t,|v|v.1);
                if t-since >= 0.8 { lead=Some(w.slot); }
                else { pending=Some((w.slot,since)); }
            }
        }
        self.relief=pending;
        if lead != previous { self.lead_until=t+4.; }
        self.lead=lead;
        infantry.sort_by_key(|r|Some(r.slot)!=lead);

        Line {
            guard,
            infantry,
            rear,
            group,
        }
    }
    fn stage_wave(&mut self, field: Battlefield, line: &Line) -> bool {
        let Battlefield {
            e,
            t,
            team,
            mode,
            danger,
            bypass,
            attackers,
            secure,
            empowered,
            ..
        } = field;
        let group = &line.group;
        let rune = &e.runes[team];
        let wave = matches!(mode, "auto" | "push")
            && !danger
            && !bypass
            && (mode == "push" || secure && attackers < 2)
            && group.len() >= 2;
        // A temporary change of card control or a teammate leaving to
        // operate the rune cannot release one half of a waiting wave.
        let waiting = self.regroup.is_some()
            && matches!(mode, "auto" | "push")
            && !danger
            && !bypass
            && attackers < 2;
        let at_gate = field.open && field.captured && !danger && !bypass && attackers<2
            && group.iter().filter(|r| field.local(pos(r))[0]>=16.).take(2).count()==2;
        if (field.dart_push || at_gate) && rune.status!="activating" {
            self.regroup=None;
            self.commit_until=t+6.;
            return false;
        }
        let wait = self.finisher.is_none()
            && field.push_post.is_none()
            && (wave || waiting)
            && !self.formation.attacking()
            && t >= e.rules["rune"]["small_until_s"].as_f64().unwrap()
            && e.duration - t > 12.
            && t >= self.commit_until
            && !empowered
            && (rune.status == "idle" && rune.large_chances > 0 || rune.status == "activating");
        if wait {
            let start = *self.regroup.get_or_insert(t);
            // Give the operator a head start. Once activation begins, let
            // it finish. An unavailable operator must not freeze the front.
            let timeout = e.rules["rune"]["activation_timeout_s"].as_f64().unwrap();
            let grace = if e.ai_difficulty(team)==Some(crate::AiDifficulty::Infinity) { 2. } else { 6. };
            if t - start >= timeout || rune.status == "idle" && t - start >= grace {
                self.commit_until = t + 30.;
                self.regroup = None;
                false
            } else {
                true
            }
        } else {
            self.regroup = None;
            false
        }
    }
    fn choose_route(&mut self, field: Battlefield, line: &Line, staging: bool) -> [f64; 2] {
        let Battlefield {
            t,
            mode,
            danger,
            empowered,
            ..
        } = field;
        let local = |p| field.local(p);
        let fighting = |r: &Robot| field.fighting(r);
        let Line {
            infantry, group, ..
        } = line;
        let rear = line.rear;
        // Follow one open wing past a concentration. Do not infer the location
        // of unobserved opponents from the engine roster.
        let fresh: Vec<_> = self
            .tracks
            .values()
            .filter(|m| t - m.seen < 2.)
            .map(|m| (local(m.predict(t)), m.hp))
            .collect();
        let massed = fresh.len() >= 3
            && (fresh.iter().all(|(p, _)| p[0] < 12.) || fresh.iter().all(|(p, _)| p[0] > 16.));
        let pressure = |lane: usize| {
            fresh
                .iter()
                .filter(|(p, _)| p[0] > 9. && p[0] < 22. && (p[1] - SCREEN[lane][1]).abs() < 2.2)
                .map(|(_, hp)| 1. + hp)
                .sum::<f64>()
        };
        let lanes = [pressure(0), pressure(1)];
        let grade = field.e.ai_difficulty(field.team).map_or(3, |d|d.index());
        let can_raid = mode == "auto" && !field.dart_push && !staging && !empowered && !danger
            && group.len() >= 2 && (grade >= 2 || massed && (grade == 1 || group.len() >= 3));
        // A fresh mass sighting still permits a bypass. A speculative raid
        // on one distracted target needs a nearby second vehicle.
        let supported = |r:&Robot| !field.outlook.isolated || massed ||
            group.iter().any(|a| a.slot!=r.slot && distance(pos(a),pos(r))<=6.);
        let runners = || {
            infantry
                .iter()
                .copied()
                .filter(|r| fighting(r) && !field.disabled(r) && r.ammo >= 30 && Some(r.slot) != rear)
        };
        let had_raid = self.raid.is_some();
        self.raid = self.raid.take().filter(|a| {
            can_raid && t < a.until && lanes[a.lane] < 2. && runners().any(|r| r.slot == a.slot)
        });
        if had_raid && self.raid.is_none() {
            self.raid_retry = t + 6.;
        }
        let exposed = self
            .tracks
            .iter()
            .any(|(id, m)| self.recon.occupied(id, t) && local(m.p)[0] > 14.)
            && lanes[0].max(lanes[1]) >= 1.
            && lanes[0].min(lanes[1]) == 0.;
        // An opening scout seeing the opponent's spawn is not a raid.
        // Don't send an advancing infantry back to the bypass entrance.
        if can_raid
            && (massed && (t > 12. || fresh.iter().all(|(p, _)| p[0] < 12.)) || exposed)
            && self.raid.is_none()
            && t >= self.raid_retry
            && !self.formation.attacking()
        {
            let best = runners()
                .filter(|r|supported(r))
                .flat_map(|r| [0, 1].map(|lane| (r, lane)))
                .filter(|(_, lane)| lanes[*lane] < 1.)
                .min_by(|&(a, i), &(b, j)| {
                    let cost = |r: &Robot, k: usize| {
                        field.cost(r, local(SCREEN[k]), Duty::Bypass)
                            + if Some(r.slot) == self.captain { 0.75 } else { 0. }
                    };
                    cost(a, i).total_cmp(&cost(b, j))
                });
            if let Some((r, lane)) = best {
                self.raid = Some(Raid {
                    slot: r.slot,
                    lane,
                    through: local(pos(r))[0] >= SCREEN[lane][0] - 0.4,
                    until: t + 18.,
                });
            }
        }

        lanes
    }
    fn coordinate_line(
        &mut self,
        field: Battlefield,
        line: &Line,
        operation: Operation,
        lanes: [f64; 2],
    ) {
        let Battlefield {
            t,
            mode,
            e,
            other,
            empowered,
            ..
        } = field;
        let away = &e.positions[&format!("{other}_outpost")];
        let defend = matches!(
            operation,
            Operation::Guard | Operation::RescueBase | Operation::Recover
        );
        let staging = operation == Operation::Stage;
        let local = |p| field.local(p);
        let group = &line.group;
        let vulnerable = away.controller != other || away.control != "full";
        self.formation.rapid = mode == "auto" && e.ai_difficulty(field.team)==Some(crate::AiDifficulty::Infinity);
        // Less experienced crews wait for a second acknowledgement at
        // rendezvous. Emergency returns and manual pushes remain immediate.
        self.formation.regroup_delay = if mode=="auto" {
            e.ai_difficulty(field.team).map_or(0., |d| [6., 3., 1., 0., 0.][d.index()])
        } else {0.};
        self.formation.plan(
            t,
            group,
            local,
            self.lead,
            self.raid.as_ref(),
            lanes,
            defend,
            mode == "auto",
            staging,
            vulnerable,
            field.open,
            empowered,
        );

        if operation == Operation::Advance && !self.formation.attacking() && !field.bypass && matches!(mode, "auto" | "pincer")
            && (mode=="pincer" || !field.outlook.isolated || self.flank.is_some())
            && (mode=="pincer" || field.e.ai_difficulty(field.team).is_none_or(|d|
                d.index() >= 2 || d.index()==1 && (field.empowered || field.dart_push || line.group.len()>=3))) {
            self.coordinate_flank(field, line);
        } else {
            self.flank = None;
        }
    }
    fn coordinate_flank(&mut self, field: Battlefield, line: &Line) {
        let Battlefield {
            t,
            mode,
            danger,
            bypass,
            captured,
            bots,
            ..
        } = field;
        let local = |p| field.local(p);
        let ready = |r: &Robot| field.ready(r);
        let fighting = |r: &Robot| field.fighting(r);
        let infantry = &line.infantry;
        let guard = line.guard;
        let rear = line.rear;
        let target = self
            .focus
            .as_ref()
            .and_then(|id| self.tracks.get_key_value(id));
        // Require one specific, ready wing and one different front robot.
        // A second infantry may be at the rune or reloading. Counting ready
        // teammates alone used to send both infantry down the same lane.
        let pinch = target.and_then(|(_, m)| {
            if t - m.seen >= 2. || matches!(mode, "guard" | "push") || danger || bypass {
                return None;
            }
            let p = local(m.predict(t));
            let in_range = |r: &Robot| {
                ready(r) && distance(pos(r), m.p) < if mode == "pincer" { 12. } else if field.outlook.duel && !field.outlook.attrition { 10. } else { 8.5 }
            };
            let point = infantry.first().copied();
            let wing = infantry.iter().copied().find(|r| {
                in_range(r)
                    && (Some(r.slot) != self.lead
                        || mode == "pincer"
                            && !captured
                            && infantry.len() == 1
                            && guard.is_some_and(in_range))
            })?;
            let front = if p[0] < 14. {
                [guard, point]
            } else {
                [point, guard]
            };
            let anchor = front
                .into_iter()
                .flatten()
                .find(|a| a.slot != wing.slot && in_range(a))
                .or_else(|| {
                    bots.iter().copied().find(|a| {
                        a.role == "heavy"
                            && matches!(a.launcher.as_str(), "installed" | "fitted")
                            && in_range(a)
                    })
                })?;
            Some((wing.slot, anchor, p))
        });
        // Reserve one side and one waypoint for this contact. Letting each
        // navigator choose between the screen and the siege point sent the
        // wing ahead of the attack order, then back on the next camera sweep.
        let allowed = |slot| mode == "pincer" || !captured && self.formation.may_flank(slot);
        self.flank = self.flank.filter(|f| {
            allowed(f.slot)
                && t < f.until
                && Some(f.slot) != rear
                && [f.slot, f.anchor]
                    .iter()
                    .all(|&slot| bots.iter().any(|r| r.slot == slot && fighting(r)))
        });
        if self.flank.is_none() {
            if let Some((slot, anchor, p)) =
                pinch.filter(|(slot, _, _)| allowed(*slot) && Some(*slot) != rear)
            {
                let low = local(pos(anchor))[1] >= p[1];
                let points = match (low, p[0] < 14.) {
                    (true, true) => &SUPPORT[2..3],
                    (true, false) => &SUPPORT[1..2],
                    (false, true) => &SCREEN[1..2],
                    (false, false) => &SUPPORT[0..1],
                };
                self.flank = Some(Flank {
                    slot,
                    anchor: anchor.slot,
                    job: if low { "pin_low" } else { "pin_high" },
                    points,
                    until: t + 4.,
                });
            }
        }
    }
    fn assignment(
        &mut self,
        field: Battlefield,
        line: &Line,
        r: &Robot,
        paid: Option<u32>,
    ) -> (&'static str, &'static [P]) {
        let Battlefield {
            e,
            t,
            mode,
            secure,
            approach,
            incoming,
            danger,
            captured,
            open,
            ..
        } = field;
        let local = |p| field.local(p);
        let can_open = t
            >= e.rules["buffs"]["fortress"]["enemy_activation_after_s"]
                .as_f64()
                .unwrap();
        let defender = self.fort_guard;
        let rear = line.rear;
        let group = &line.group;
        if let Some(job) = self.unavailable(e, r, paid) {
            (job, HOME)
        } else if Some(r.slot)==self.recapture {
            ("recover_post",&HOME[2..3])
        } else if let Some(b) = &self.battery {
            b.assignment(r, danger)
        } else if let Some((wing, lane)) = self
            .finisher
            .filter(|(wing, _)| r.role == "heavy" || r.slot == *wing)
        {
            if r.slot == wing {
                let flank = 1 - lane;
                if !open && can_open {
                    return ("open", OPEN);
                }
                // Meet a distant cannon at the post; don't make the escort
                // run alone across the card while it is still coming up.
                if self.assault.as_ref().map_or_else(||mode=="auto" && local(pos(r))[0]<19.
                    && field.bots.iter().any(|h|h.role=="heavy" && local(pos(h))[0]<14.),
                    |a|a.launched.is_none()) {
                    ("cover",&AWAY[flank..=flank])
                } else if e.ai_difficulty(field.team)==Some(crate::AiDifficulty::Infinity) {
                    ("siege",&SIEGE[flank..=flank])
                } else { ("cover", &SIEGE[flank..=flank]) }
            } else {
                ("siege", &SIEGE[lane..=lane])
            }
        } else if self.breach_until>t && field.push_post.is_none() && field.fighting(r) {
            // A working gun and its escort already have both lanes. Otherwise
            // let the rifles finish independently of mining and installation.
            if let Some((_,lane))=self.finisher {
                ("cover",&GATE[lane..=lane])
            } else if !open && can_open && r.role!="heavy" && Some(r.slot)==field.bots.iter()
                .filter(|m|m.role!="heavy" && field.fighting(m))
                .min_by_key(|m|(m.role!="infantry",m.slot)).map(|m|m.slot) {
                ("open",OPEN)
            } else if r.role=="sentry" && field.bots.iter().any(|m|m.role=="infantry" && field.fighting(m)) {
                ("cover",&GATE[..1])
            } else {
                let lane=usize::from(r.slot==4);
                ("siege",&SIEGE[lane..=lane])
            }
        } else if self.finisher.is_some() && field.fighting(r) && line.rear != Some(r.slot) {
            // Use the gun's empty lane until the gun reaches the gate.
            // Keep the post occupied if we haven't secured it yet.
            let lane=self.finisher.unwrap().1;
            if r.role=="infantry" && captured && local(pos(r))[0]>=17. && self.must_finish
                && field.bots.iter().any(|gun|gun.role=="heavy" && local(pos(gun))[0]<17.) {
                ("siege", &SIEGE[lane..=lane])
            } else if local(pos(r))[0]>=19. && field.open
                || field.outlook.foothold && !field.incoming && field.secure {
                ("cover", &GATE[lane..=lane])
            } else {
                ("hold", &AWAY[2..=2])
            }
        } else if let Some((point,_))=self.post_pair.filter(|(p,w)|r.slot==*p || r.slot==*w) {
            if r.slot!=point {
                ("push",&AWAY[1..2])
            } else if r.role=="heavy" && field.push_post==Some(false) {
                ("demolish",&[[14.,5.]])
            } else {
                ("push",&AWAY[..1])
            }
        } else if let Some(home) = field.push_post.filter(|_| field.fighting(r)) {
            if r.role == "heavy" {
                (
                    "demolish",
                    if home {
                        &[[8.0, 10.1]][..]
                    } else {
                        &[[14.0, 5.0]][..]
                    },
                )
            } else {
                let lane = match r.slot {
                    3 => 0,
                    4 => 2,
                    _ => 1,
                };
                let line = if home { HOME } else { AWAY };
                ("push", &line[lane..=lane])
            }
        } else if defender == Some(r.slot) {
            ("fortress", std::slice::from_ref(&FORTRESS))
        } else if danger {
            ("base", BASE)
        } else if self.protect_lead && field.fighting(r) {
            let lane=match r.slot {3=>0,4=>1,_=>2};
            if !secure || r.role=="sentry" {
                ("recover_post",&HOME[lane..=lane])
            } else {
                ("screen",&SCREEN[lane..=lane])
            }
        } else if rear == Some(r.slot) {
            if let Some((lane,_))=field.work_threat {
                ("intercept",&HOME[lane..=lane])
            } else if !secure {
                ("recover_post", HOME)
            } else if let Some(lane) = approach {
                ("intercept", &HOME[lane..=lane])
            } else if incoming {
                ("intercept", HOME)
            } else {
                ("screen", HOME)
            }
        } else if mode == "guard" {
            if r.role == "heavy" {
                ("recover_post", HOME)
            } else {
                ("relieve", HOME)
            }
        } else if !field.fighting(r) {
            // Local recovery, manual marks, assembly and rune work keep
            // their own controls. Never give a free siege order on return.
            ("screen", HOME)
        } else if let Some(f) = self.flank.filter(|f| f.slot == r.slot) {
            (f.job, f.points)
        } else if group.len() < 2 && incoming && rear.is_none() {
            ("intercept", HOME)
        } else {
            if let Some(a) = self.raid.as_mut().filter(|a| a.slot == r.slot) {
                a.through |=
                    local(pos(r))[0] >= 14. || distance(pos(r), local(SCREEN[a.lane])) < 0.9;
            }
            self.formation.assignment(
                r,
                local(pos(r)),
                self.raid.as_ref(),
                captured,
                open,
                can_open,
                // Pressure changes the whole formation's advance order. A
                // single robot crossing 13 m cannot release or cancel regroup.
                mode == "push" || field.press,
            )
        }
    }
    fn issue(
        &mut self,
        field: Battlefield,
        line: &Line,
        watch: Option<P>,
        orders: &mut BTreeMap<String, Order>,
    ) {
        let Battlefield {
            t,
            e,
            team,
            other,
            mode,
            danger,
            bypass,
            incoming,
            empowered,
            bots,
            ..
        } = field;
        let home = &e.positions[&format!("{team}_outpost")];
        let local = |p| field.local(p);
        let ready = |r: &Robot| field.ready(r);
        let reserve = |r: &Robot| field.reserve(r);
        let paid = if let Some(b) = &self.battery {
            b.revive(e, team)
        } else {
            self.buy_back(
                e,
                team,
                bots,
                danger || bypass,
                incoming || home.controller == other,
                mode == "push"
                    || empowered
                    || self.raid.is_some()
                    || field.press
                    || field.push_post.is_some(),
            )
        };
        for &r in bots {
            let (mut job, mut points) = self.assignment(field, line, r, paid);
            if job=="siege" && r.role=="heavy" && field.open
                && r.last_raw_zones.iter().any(|z|z.strip_suffix("_base")==Some(other)) {
                let lane=usize::from(points[0][1]>7.5);
                points=&GUN_CARD[lane..=lane];
            }
            if matches!(r.slot,3|4) && r.role=="infantry" {
                let [x,y]=local(pos(r));
                let idle=mode=="auto" && !danger && !bypass && self.battery.is_none()
                    && matches!(job,"screen"|"regroup"|"hold"|"push"|"capture"|"support"|"intercept"|"recover_post")
                    && (job!="regroup" || distance([x,y],points[0])<1. || line.group.len()==1 || line.group.iter().any(|m|
                        m.slot!=r.slot && distance(pos(m),pos(r))<=6. && local(pos(m))[0]>=10.))
                    && (10.0..18.).contains(&x) && field.fighting(r)
                    && !r.last_raw_zones.iter().any(|z|z.ends_with("_outpost") || z.ends_with("_central"));
                let state=&mut self.progress[(r.slot-3) as usize];
                let fresh=t>=state.until;
                if state.observe(r,t,idle) {
                    if fresh {
                        let lane=usize::from(y<7.5);
                        state.points=if self.protect_lead || self.recapture==Some(r.slot) || incoming && x<14. || line.rear==Some(r.slot)
                            || job=="regroup" && points[0][0]<14. {
                            &HOME[lane..=lane]
                        } else if line.group.iter().any(|m|m.slot!=r.slot && local(pos(m))[0]>=10.) {
                            &AWAY[lane..=lane]
                        } else { &HOME[2..3] };
                    }
                    points=state.points;
                    // A balance infantry must release its stationary spin to
                    // move to the new contact, even with an enemy in view.
                    job=if points[0][0]>14. || job=="regroup" {"regroup"}else{"recover_post"};
                }
            }
            // Finish the last seconds of a real capture instead of chasing
            // a retreating contact off the card. Enemies on the same post
            // freeze progress, so a contested fight keeps its original orders.
            if mode=="auto" && !danger && !bypass && self.battery.is_none()
                && matches!(job,"push"|"capture"|"breach"|"screen"|"intercept"|"regroup"|"recover_post"|"support")
                && r.role!="heavy" && field.fighting(r) {
                if let Some(level)=e.ai_difficulty(team) {
                    let threshold=[0.85,0.6,0.35,0.15,0.][level.index()];
                    let away=&e.positions[&format!("{other}_outpost")];
                    for (post,lanes) in [(home,HOME),(away,AWAY)] {
                        if post.controller==team || post.progress<=0.
                            || post.progress<threshold*e.rules["control"]["capture_s"].as_f64().unwrap()
                            || post.active.iter().any(|s|s==other)
                            || !r.last_raw_zones.iter().any(|id|post.zones.contains(id)) {continue;}
                        let lane=(0..lanes.len()).min_by_key(|&i|(distance(local(pos(r)),lanes[i])*100.) as u32).unwrap();
                        job="hold";
                        points=&lanes[lane..=lane];
                        break;
                    }
                }
            }
            let visible = self.visible.remove(&r.slot).unwrap_or_default();
            let pursue = if field.push_post.is_none()
                && self.battery.is_none()
                && matches!(r.design_slot(), 305 | 2735)
                && ready(r)
                && r.hp > 0.35 * r.max_hp
                && !matches!(
                    job,
                    "rally" | "siege" | "raid" | "cover" | "pin_low" | "pin_high" | "open"
                )
                && !(job == "regroup" && (line.group.len() > 1 || local(pos(r))[0] > 13.))
            {
                // A retreating opponent is exposed only if nobody is covering
                // the retreat. Merely seeing one healthy opponent is not enough.
                self.tracks
                    .iter()
                    .filter(|(id, m)| {
                        let d = distance(pos(r), m.p);
                        let away = (m.p[0] - r.x) * m.v[0] + (m.p[1] - r.y) * m.v[1];
                        visible.contains(id)
                            && (local(m.p)[0] < 18. || self.formation.strike)
                            && d > 2.4
                            && d <= 9.5
                            && (m.hp <= 0.32
                                || away > d * 0.8
                                    && !self.tracks.iter().any(|(k, a)| {
                                        k != *id && t - a.seen < 2. && distance(a.p, m.p) < 4.
                                    }))
                    })
                    .min_by(|(_, a), (_, b)| a.hp.total_cmp(&b.hp))
                    .map(|(id, _)| id.clone())
            } else {
                None
            };
            orders.insert(
                r.id.clone(),
                Order {
                    crossfire_interval: None,
                    fire_target: None,
                    job,
                    points,
                    focus: if job=="intercept" && field.work_threat.is_some() {
                        field.work_threat.map(|(_,id)|id.to_owned())
                    } else if job == "demolish" {
                        Some(format!(
                            "{}_outpost",
                            if field.push_post == Some(true) {
                                team
                            } else {
                                other
                            }
                        ))
                    } else {
                        pursue.clone().or_else(|| self.focus.clone())
                    },
                    watch: if matches!(job, "siege" | "raid") || job=="open" && self.breach_until>t {
                        Some([e.bases[other].x, e.bases[other].y])
                    } else {
                        watch
                    },
                    visible,
                    scout_focus: self.focus.as_ref().is_some_and(|id| self.recon.live(id, t))
                        && pursue.is_none(),
                    pursue,
                    reserve: reserve(r),
                    save_for_heavy: self.battery.is_some() && r.role == "infantry",
                    defer_reload: job=="siege" && r.role=="infantry" && self.assault.as_ref()
                        .is_some_and(|a|a.wing==r.slot && a.save_wing && r.ammo>0),
                    refill_at: None,
                    captain: self.captain,
                },
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forward_pair_uses_upper_plates_through_the_artillery_deadline() {
        for (team,other) in [("blue","red"),("red","blue")] {
            let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
            e.advance(&serde_json::json!({"player_field":true,"player_drive":true,"step_base_armor":true,"red":{},"blue":{}}));
            e.teams.get_mut(other).unwrap().control=Some(185);
            e.teams.get_mut(team).unwrap().control=Some(40);
            e.bases.get_mut(other).unwrap().hp=5575.;
            e.bases.get_mut(team).unwrap().hp=6494.;
            let post=format!("{other}_outpost");
            let base=format!("{other}_base");
            let gun=format!("{team}-1");
            let wing=format!("{team}-3");
            for r in &mut e.robots {
                if r.team==other && r.role!="aerial" { r.alive=false; r.hp=0.; }
                if r.team==team {
                    r.ammo=if r.slot==1 {9} else {25};
                    if r.slot==1 {r.launcher="installed".into();}
                    if r.slot==4 {r.alive=false;}
                    r.x=if team=="red" {17.} else {11.};
                }
            }
            let mut c=Commander::with_modes(&e,&serde_json::Value::Null);
            let plan=|c:&mut Commander,e:&Engine| c.plan(e,|r|r.team==team,|_|false);
            e.tick=6634;
            plan(&mut c,&e);
            assert_ne!(c.orders[&gun].fire_target.as_ref(),Some(&base));
            e.positions.get_mut(&post).unwrap().control="temporary".into();
            e.radar.get_mut(team).unwrap().offline=true;
            plan(&mut c,&e);
            assert_ne!(c.orders[&gun].job,"siege");
            e.radar.get_mut(team).unwrap().offline=false;
            for tick in [6636,6710,7100,7160] {
                if tick==6710 {
                    let p=e.positions.get_mut(&post).unwrap();
                    p.controller=team.into();
                    p.control="full".into();
                }
                e.tick=tick;
                plan(&mut c,&e);
                assert!(!e.bases[other].armor_open);
                assert_eq!(c.orders[&gun].job,"siege");
                assert_eq!(c.orders[&gun].fire_target.as_ref(),Some(&base));
                assert_eq!(c.orders[&wing].job,"open");
                assert!(c.sides[usize::from(team=="blue")].battery.is_none());
            }
            e.robots.iter_mut().find(|r|r.id==gun).unwrap().ammo=0;
            e.tick+=2;
            plan(&mut c,&e);
            assert_eq!(c.orders[&wing].job,"open");
            assert!(!c.orders[&wing].save_for_heavy);
            e.robots.iter_mut().find(|r|r.id==gun).unwrap().ammo=20;
            e.bases.get_mut(other).unwrap().armor_open=true;
            plan(&mut c,&e);
            assert_eq!(c.orders[&wing].job,"cover");
            assert!(SIEGE.contains(&c.orders[&wing].points[0]));
            e.positions.get_mut(&format!("{team}_base")).unwrap().active.push(other.into());
            plan(&mut c,&e);
            assert_ne!(c.orders[&gun].job,"siege");
        }
    }

    #[test]
    fn base_run_requires_delivered_loads_at_every_level() {
        use crate::AiDifficulty::*;
        for level in [Group,Top16,Top8,Final,Infinity] {
            for (team,other) in [("red","blue"),("blue","red")] {
                let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
                e.set_ai_difficulty(level);
                e.tick=4000;
                e.teams.get_mut(team).unwrap().resources=1200.;
                e.bases.get_mut(other).unwrap().armor_open=true;
                let away=format!("{other}_outpost");
                let post=e.positions.get_mut(&away).unwrap();
                post.controller=team.into();
                post.control="full".into();
                let gun=format!("{team}-1");
                let wing=format!("{team}-4");
                let (hi,wi)=(e.source_index[&gun],e.source_index[&wing]);
                let (x,y)=(17.,7.);
                for (i,p) in [(hi,[x,y]),(wi,[x,5.4])] {
                    let [x,y]=to_local(&e,team,p);
                    e.robots[i].x=x;
                    e.robots[i].y=y;
                }
                e.robots[hi].launcher="installed".into();
                let seats=|r:&Robot|r.team==team && matches!(r.slot,1|4);
                let mut c=Commander::default();
                for (h,w) in [(19,100),(20,99),(19,99)] {
                    e.robots[hi].ammo=h;
                    e.robots[wi].ammo=w;
                    c.plan(&e,seats,|_|false);
                    for id in [&gun,&wing] {
                        assert_eq!(c.orders[id].job,"cover","{team} {level:?} {h} {w}");
                        if *id==wing && w>=100 && h<20 {
                            assert_eq!(c.orders[id].points,&SUPPORT[1..2]);
                        } else {
                            assert!(AWAY.contains(&c.orders[id].points[0]));
                        }
                    }
                    e.tick+=300; // A time-out must never substitute for loaded rounds.
                }
                let now=e.time();
                for i in [hi,wi] {e.robots[i].zone_contacts.insert(away.clone(),now);}
                let empty=||serde_json::json!({(team):{"1":{},"4":{}}});
                let mut orders=empty();
                c.reconcile_spending(&e,&mut orders,seats);
                for (slot,n) in [("1",1),("4",10)] {
                    assert_eq!(orders[team][slot]["buy_ammo"],serde_json::json!({"amount":n,"remote":false}));
                }
                e.robots[hi].ammo=20;
                e.robots[wi].pending_ammo.push((now+6.,100));
                c.plan(&e,seats,|_|false);
                assert_eq!(c.orders[&gun].job,"cover");
                let mut held=empty();
                c.reconcile_spending(&e,&mut held,seats);
                assert_eq!(held,empty());
                e.robots[wi].pending_ammo.clear();
                e.robots[wi].ammo=100;
                c.plan(&e,seats,|_|false);
                for (h,w) in [(20,100),(19,99),(8,56)] {
                    e.robots[hi].ammo=h;
                    e.robots[wi].ammo=w;
                    c.plan(&e,seats,|_|false);
                    assert_eq!(c.orders[&gun].job,"siege");
                    assert!(SIEGE.contains(&c.orders[&wing].points[0]));
                    assert!(c.orders[&wing].refill_at.is_none());
                }
                e.robots[hi].alive=false;
                c.plan(&e,seats,|_|false);
                e.robots[hi].alive=true;
                c.plan(&e,seats,|_|false);
                assert_ne!(c.orders[&gun].job,"siege");
            }
        }
    }

    #[test]
    fn assault_refills_before_release_and_keeps_an_advanced_wing() {
        for (team,other) in [("red","blue"),("blue","red")] {
            let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
            e.set_ai_difficulty(crate::AiDifficulty::Infinity);
            e.tick=4000;
            e.teams.get_mut(team).unwrap().resources=1200.;
            e.bases.get_mut(other).unwrap().armor_open=true;
            let away=format!("{other}_outpost");
            let post=e.positions.get_mut(&away).unwrap();
            post.controller=team.into();
            post.control="full".into();
            let gun=format!("{team}-1");
            let wing=format!("{team}-4");
            let card=format!("{other}_base");
            let (hi,wi)=(e.source_index[&gun],e.source_index[&wing]);
            let set=|e:&mut Engine,i:usize,p:P,ammo:u32| {
                let [x,y]=to_local(e,team,p);
                let r=&mut e.robots[i];
                r.x=x;r.y=y;r.ammo=ammo;
            };
            set(&mut e,hi,[15.,7.],8);
            set(&mut e,wi,[16.,5.4],16);
            e.robots[hi].launcher="installed".into();
            let mut c=Commander::default();
            let seats=|r:&Robot|r.team==team && matches!(r.slot,1|4);
            c.plan(&e,seats,|_|false);
            let stop=c.orders[&wing].refill_at.expect("short refill on approach");
            assert_eq!(c.orders[&wing].job,"cover");
            let mut commands=serde_json::json!({(team):{"1":{},"4":{}}});
            c.reconcile_spending(&e,&mut commands,seats);
            assert!(commands[team]["4"]["buy_ammo"].is_null());
            set(&mut e,wi,stop,16);
            let now=e.time();
            e.robots[wi].zone_contacts.insert(away.clone(),now);
            c.reconcile_spending(&e,&mut commands,seats);
            assert_eq!(commands[team]["4"]["buy_ammo"]["remote"],false);
            assert!(commands[team]["4"]["buy_ammo"]["amount"].as_u64().unwrap()>=20);
            set(&mut e,wi,stop,56);
            set(&mut e,hi,[17.,7.],8);
            c.plan(&e,seats,|_|false);
            assert_eq!(c.orders[&wing].job,"cover");
            assert_eq!(c.orders[&gun].job,"cover");
            set(&mut e,wi,stop,106);
            set(&mut e,hi,[17.,7.],20);
            c.plan(&e,seats,|_|false);
            assert_eq!(c.orders[&wing].job,"siege");
            assert_eq!(c.orders[&wing].refill_at,None);
            // Do not recall the wing when the gun backs up around debris.
            set(&mut e,hi,[13.8,6.],5);
            c.plan(&e,seats,|_|false);
            assert_eq!(c.orders[&wing].job,"siege");
            assert_ne!(c.orders[&gun].fire_target.as_ref(),Some(&card));
            set(&mut e,wi,[23.6,7.],6);
            set(&mut e,hi,[18.,6.],5);
            e.robots[wi].last_raw_zones.push(card.clone());
            c.plan(&e,seats,|_|false);
            assert_ne!(c.orders[&wing].fire_target.as_ref(),Some(&card));
            e.tick+=120;
            c.plan(&e,seats,|_|false);
            assert_eq!(c.orders[&wing].fire_target.as_ref(),Some(&card));
            set(&mut e,hi,[23.,7.],5);
            e.robots[hi].last_raw_zones.push(card.clone());
            c.plan(&e,seats,|_|false);
            for id in [&gun,&wing] {
                assert_eq!(c.orders[id].fire_target.as_ref(),Some(&card));
            }
        }
    }

    #[test]
    fn forward_reload_preserves_the_pair_only_during_a_real_purchase_window() {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
        e.set_ai_difficulty(crate::AiDifficulty::Infinity);
        e.tick=3600;
        let bank=e.teams.get_mut("red").unwrap();
        bank.resources=410.;
        bank.control=Some(80);
        e.bases.get_mut("blue").unwrap().armor_open=true;
        let post=e.positions.get_mut("blue_outpost").unwrap();
        post.controller="red".into();
        post.control="full".into();
        for r in e.robots.iter_mut().filter(|r|r.team=="red") {
            r.ammo=if r.role=="infantry" {100} else {30};
            r.x=if r.slot==7 {10.6} else {17.};
            r.y=7.3;
            if r.slot==1 {r.launcher="installed".into();}
        }
        let gun=e.robots.iter().position(|r|r.id=="red-1").unwrap();
        let mut side=Side::default();
        let plan=|side:&mut Side,e:&Engine| {
            let bots:Vec<_>=e.robots.iter().filter(|r|r.team=="red" && matches!(r.slot,1|4|7)).collect();
            let mut orders=BTreeMap::new();
            side.dispatch(e,"red","blue",&bots,&mut orders,&|_|false);
            side.finisher.is_some_and(|(wing,_)|wing==4)
                && orders["red-1"].job=="siege" && orders["red-4"].job=="siege"
        };
        assert!(plan(&mut side,&e));
        let home=e.positions.get_mut("red_outpost").unwrap();
        home.control="temporary".into();
        home.controller="blue".into();
        e.robots[gun].ammo=0;
        e.tick+=2;
        assert!(plan(&mut side,&e));
        assert_eq!(side.recapture,Some(7));
        e.tick+=40;
        assert!(plan(&mut side,&e));
        e.robots[gun].ammo=20;
        assert!(plan(&mut side,&e));
        assert!(side.reload_deadline.is_none());
        e.robots[gun].ammo=0;
        assert!(plan(&mut side,&e));
        e.tick+=120;
        assert!(!plan(&mut side,&e));
        e.robots[gun].ammo=20;
        assert!(plan(&mut side,&e));
        e.robots[gun].ammo=0;
        e.teams.get_mut("red").unwrap().resources=0.;
        assert!(!plan(&mut side,&e));
    }

    #[test]
    fn a_guard_on_our_temporary_post_frees_the_loaded_pair() {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
        e.set_ai_difficulty(crate::AiDifficulty::Infinity);
        e.tick=7000;
        e.teams.get_mut("blue").unwrap().control=Some(47);
        let post=e.positions.get_mut("blue_outpost").unwrap();
        post.control="temporary".into();
        for r in e.robots.iter_mut().filter(|r|r.team=="blue") {
            r.ammo=if r.role=="heavy" {9} else {70};
            r.x=17.2;
            r.y=7.7;
            if r.role=="heavy" {r.launcher="installed".into();}
        }
        let plan=|e:&Engine|{
            let mut c=Commander::default();
            c.plan(e,|r|r.team=="blue",|_|false);
            c.orders.values().filter(|o|o.points[0][0]>14.).count()
        };
        assert_eq!(plan(&e),0);
        e.robots.iter_mut().find(|r|r.id=="blue-7").unwrap().last_raw_zones.push("blue_central".into());
        assert_eq!(plan(&e),2);
        e.positions.get_mut("blue_outpost").unwrap().active.push("red".into());
        assert_eq!(plan(&e),0);
    }

    #[test]
    fn loaded_pair_leaves_screen_and_keeps_one_guard_when_ahead() {
        for (team,other) in [("red","blue"),("blue","red")] {
            let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
            e.tick=4000;
            e.teams.get_mut(team).unwrap().control=Some(40);
            for r in e.robots.iter_mut().filter(|r|r.team==team) {
                r.ammo=60;
                r.x=if team=="red" {10.8} else {17.2};
                r.y=7.5;
                if r.role=="heavy" {r.launcher="installed".into();}
            }
            let mut side=Side::default();
            let mut orders=BTreeMap::new();
            let plan=|side:&mut Side,e:&Engine,orders:&mut BTreeMap<String,Order>| {
                let cars:Vec<_>=e.robots.iter().filter(|r|r.team==team && r.role!="aerial").collect();
                side.dispatch(e,team,other,&cars,orders,&|_|false);
            };
            plan(&mut side,&e,&mut orders);
            let (gun,wing)=side.post_pair.unwrap();
            assert_eq!(gun,1);
            assert!(matches!(wing,3|4));
            assert_eq!(orders.values().filter(|o|o.points[0][0]>14.).count(),2);
            e.bases.get_mut(other).unwrap().armor_open=true;
            e.positions.get_mut(&format!("{other}_outpost")).unwrap().control="temporary".into();
            plan(&mut side,&e,&mut orders);
            assert_eq!(orders[&format!("{team}-1")].job,"siege");
            assert_eq!(orders[&format!("{team}-{wing}")].job,"cover");
            e.positions.get_mut(&format!("{team}_base")).unwrap().active.push(other.into());
            plan(&mut side,&e,&mut orders);
            assert!(side.finisher.is_none() && side.post_pair.is_none());
        }
    }

    #[test]
    fn early_lead_keeps_a_forward_pair_and_covers_the_contested_card() {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
        e.set_ai_difficulty(crate::AiDifficulty::Infinity);
        e.teams.get_mut("red").unwrap().control=Some(40);
        e.positions.get_mut("red_outpost").unwrap().control="temporary".into();
        for r in &mut e.robots {
            r.ammo=100;
            if r.team=="red" { r.x=10.8; r.y=7.65; }
        }
        let mut side=Side::default();
        for (tick,hold) in [(1800,false),(7900,true)] {
            e.tick=tick;
            let cars:Vec<_>=e.robots.iter().filter(|r|r.team=="red" && r.role!="aerial").collect();
            let f=Battlefield::assess(&side,&e,"red","blue",&cars,"auto",&|_|false);
            side.score_plan(f);
            assert_eq!(side.protect_lead,hold);
            assert_eq!(side.recapture,Some(7));
        }
    }

    #[test]
    fn sustained_lead_holds_until_the_score_is_close_again() {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
        for r in &mut e.robots {r.ammo=100;}
        let mut side=Side::default();
        let mut orders=BTreeMap::new();
        for (lead,hold) in [(0,false),(32,true),(20,true),(9,false)] {
            e.teams.get_mut("red").unwrap().control=Some(lead);
            let cars:Vec<_>=e.robots.iter().filter(|r|r.team=="red" && r.role!="aerial").collect();
            side.dispatch(&e,"red","blue",&cars,&mut orders,&|_|false);
            assert_eq!(side.protect_lead,hold);
            if hold {
                assert!(orders.values().all(|o|o.points[0][0]<14.));
            }
        }
    }

    #[test]
    fn control_gap_releases_ground_defense_only_when_time_runs_out() {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
        for r in &mut e.robots {r.ammo=100;}
        e.teams.get_mut("blue").unwrap().control=Some(30);
        e.positions.get_mut("red_outpost").unwrap().controller="blue".into();
        let mut side=Side::default();
        let mut orders=BTreeMap::new();
        for (tick,urgent) in [(3000,false),(8100,true)] {
            e.tick=tick;
            let cars:Vec<_>=e.robots.iter().filter(|r|r.team=="red" && r.role!="aerial").collect();
            side.dispatch(&e,"red","blue",&cars,&mut orders,&|_|false);
            assert_eq!(side.must_finish,urgent);
            if !urgent {
                let slot=side.recapture.unwrap();
                assert_eq!(orders[&format!("red-{slot}")].job,"recover_post");
            }
        }
    }

    #[test]
    fn highland_reassignment_interrupts_only_idle_vehicles() {
        let mut e=Engine::new(42,420.,"rmuc2027").unwrap();
        let mut tracker=Progress::default();
        let r=e.robots.iter_mut().find(|r|r.id=="red-4").unwrap();
        [r.x,r.y]=[11.97,7.30];
        assert!(!tracker.observe(r,96.,true));
        assert!(tracker.observe(r,100.,true));
        assert!(!tracker.observe(r,101.,false));
        r.last_shot_time=105.;
        assert!(!tracker.observe(r,105.,true));
        r.x+=1.;
        assert!(!tracker.observe(r,110.,true));
    }

    #[test]
    fn gun_escort_follows_available_burst_on_both_sides() {
        for team in ["red","blue"] {
            for hot in [3,4] {
                let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
                let other=if team=="red" {"blue"} else {"red"};
                e.bases.get_mut(other).unwrap().armor_open=true;
                e.positions.get_mut(&format!("{other}_outpost")).unwrap().controller=team.into();
                for r in e.robots.iter_mut().filter(|r|r.team==team) {
                    r.ammo=100;
                    r.x=14.;
                    r.y=7.5;
                    if r.role=="heavy" { r.launcher="installed".into(); }
                    if r.role=="infantry" {
                        r.max_heat=200.;
                        r.cooling_rate=10.;
                        r.heat=if r.slot==hot {200.} else {0.};
                    }
                }
                let bots:Vec<_>=e.robots.iter().filter(|r|r.team==team && matches!(r.slot,1|3|4)).collect();
                let mut side=Side::default();
                let mut orders=BTreeMap::new();
                side.dispatch(&e,team,other,&bots,&mut orders,&|_|false);
                assert_eq!(side.finisher.unwrap().0,7-hot);
                assert_eq!(orders[&format!("{team}-{}",7-hot)].job,"cover");
            }
        }
    }

    #[test]
    fn mixed_roster_compares_actual_travel_times_after_opening() {
        use crate::Deployment;
        for models in [[2738,305],[305,2738],[2735,2736],[2736,2735]] {
            let teams=["red","blue"].map(|team|(team.to_owned(),
                vec![Deployment{slot:3,model:models[0]},Deployment{slot:4,model:models[1]}]));
            let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",Some(teams.into()),None,true).unwrap();
            for r in &mut e.robots {
                r.ammo=100;
                r.x=if r.team=="red" {3.} else {25.};
                r.y=7.5;
            }
            let mut c=Commander::default();
            for tick in (0..=120).step_by(2) {
                e.tick=tick;
                c.plan(&e,|_|true,|_|false);
                if tick==0 {
                    for (i,team) in ["red","blue"].into_iter().enumerate() {
                        let slot=c.sides[i].lead.unwrap();
                        assert_eq!(c.orders[&format!("{team}-{slot}")].job,"capture");
                    }
                }
            }
            for (i,team) in ["red","blue"].into_iter().enumerate() {
                let mut pair:Vec<_>=e.robots.iter().filter(|r|r.team==team && r.role=="infantry").collect();
                pair.sort_by(|a,b|b.speed_reference_mps.total_cmp(&a.speed_reference_mps));
                let fast=pair[0];
                let slow=pair[1];
                println!("{models:?} {team} speeds {:?} lead {:?}",pair.iter().map(|r|(r.design_slot(),r.speed_reference_mps)).collect::<Vec<_>>(),c.sides[i].lead);
                if 14.2/slow.speed_reference_mps - 14.2/fast.speed_reference_mps > 0.8 {
                    assert_eq!(c.sides[i].lead,Some(fast.slot));
                    // Static fixture: by six seconds the pressure order has
                    // released both cars. Only the point receives a side lane.
                    assert_eq!(c.orders[&fast.id].job,"push");
                    assert!(AWAY[..2].contains(&c.orders[&fast.id].points[0]));
                    assert_eq!(c.orders[&slow.id].points[0],AWAY[2]);
                }
            }
        }
    }

    #[test]
    fn handoff_requires_sustained_advantage_but_not_for_a_disabled_gun() {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
        let mut side=Side::default();
        let mut run=|tick, health:f64, fault:bool| {
            e.tick=tick;
            for r in e.robots.iter_mut().filter(|r|r.team=="red" && r.role=="infantry") {
                [r.x,r.y]=[10.,if r.slot==3 {6.} else {8.}];
                // Isolate the health crossover from model-specific travel time.
                r.speed_reference_mps=4.;
                r.ammo=100;
                r.hp=r.max_hp * if r.slot==3 {health} else {1.};
                r.launcher_fault=r.slot==4 && fault;
            }
            let bots:Vec<_>=e.robots.iter().filter(|r|r.team=="red" && r.role=="infantry").collect();
            let field=Battlefield::assess(&side,&e,"red","blue",&bots,"auto",&|_|false);
            let line=side.deploy(field);
            side.coordinate_line(field,&line,Operation::Advance,[0.,0.]);
            let point=line.infantry[0];
            assert_eq!(side.formation.assignment(point,pos(point),None,false,false,false,false).0,"capture");
            point.slot
        };
        assert_eq!(run(0,1.,false),3);
        assert_eq!(run(100,0.45,false),3);
        assert_eq!(run(108,1.,false),3);
        for tick in (110..126).step_by(2) {assert_eq!(run(tick,0.45,false),3);}
        assert_eq!(run(128,0.45,false),4);
        assert_eq!(run(130,1.,false),4);
        assert_eq!(run(132,1.,true),3);
    }

    #[test]
    fn work_guard_intercepts_only_a_reported_threat() {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
        for r in &mut e.robots {
            r.ammo=100;
            if r.id=="red-1" {
                r.arm_mode="assembly".into();
                [r.x,r.y]=[8.,6.5];
            }
        }
        let bots:Vec<_>=e.robots.iter().filter(|r|r.team=="red" && r.role!="aerial").collect();
        let mut side=Side::default();
        side.captain=Some(6);
        side.tracks.insert("blue-4".into(),Track{p:[11.,6.5],v:[0.,0.],seen:e.time(),hp:1.});
        let mut orders=BTreeMap::new();
        let field=Battlefield::assess(&side,&e,"red","blue",&bots,"auto",&|_|false);
        side.direct(field,&mut orders);
        let guards:Vec<_>=orders.values().filter(|o|o.job=="intercept").collect();
        assert_eq!(guards.len(),1);
        assert_eq!(guards[0].focus.as_deref(),Some("blue-4"));
        assert_ne!(orders["red-1"].job,"intercept");
        side.tracks.clear();
        let field=Battlefield::assess(&side,&e,"red","blue",&bots,"auto",&|_|false);
        side.direct(field,&mut orders);
        assert!(orders.values().all(|o|o.focus.is_none()));
    }

    #[test]
    fn operation_priority_changes_with_new_information() {
        let e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        let mut f =
            Battlefield::assess(&Side::default(), &e, "red", "blue", &[], "auto", &|_| false);
        assert_eq!(f.operation(false, false), Operation::Advance);
        f.attackers = 2;
        assert_eq!(f.operation(false, false), Operation::Recover);
        assert_eq!(f.operation(false, true), Operation::Raid);
        f.empowered = true;
        assert_eq!(f.operation(false, false), Operation::Empowered);
        f.bypass = true;
        assert_eq!(f.operation(false, false), Operation::Recover);
        f.mode = "guard";
        assert_eq!(f.operation(true, true), Operation::Guard);
        f.danger = true;
        assert_eq!(f.operation(true, true), Operation::RescueBase);
    }

    #[test]
    fn explicit_push_and_base_emergency_revoke_old_flanks_and_rallies() {
        let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        for r in &mut e.robots {
            r.ammo = 100;
        }
        let mut commander = Commander::default();
        let plan = |c: &mut Commander, e: &Engine| c.plan(e, |r| r.team == "red", |_| false);
        plan(&mut commander, &e);
        let side = &mut commander.sides[0];
        side.flank = Some(Flank {
            slot: 4,
            anchor: 3,
            job: "pin_low",
            points: &SUPPORT[..1],
            until: 4.,
        });
        e.uc_tactics.insert("red".into(), "push".into());
        plan(&mut commander, &e);
        assert!(commander.sides[0].flank.is_none());
        assert_eq!(commander.orders["red-4"].job, "push");

        e.tick = 4000;
        e.runes.get_mut("red").unwrap().large_chances = 1;
        plan(&mut commander, &e);
        assert_eq!(commander.orders["red-3"].job, "rally");
        e.positions
            .get_mut("red_base")
            .unwrap()
            .active
            .push("blue".into());
        plan(&mut commander, &e);
        assert!(commander.sides[0].regroup.is_none());
        for id in ["red-3", "red-4"] {
            assert_eq!(commander.orders[id].job, "base");
        }
    }
}
