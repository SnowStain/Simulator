//! One purchase decision per team. The referee still owns the free timer,
//! settlement and weak period. Sample its price and RFID rate directly.
use super::*;

// The local route and the final wallet check must reserve the same return.
// Otherwise a partially loaded infantry keeps leaving an unaffordable shop
// and turning back as soon as it crosses the RFID boundary.
pub(super) fn return_budget(e:&Engine,team:&str)->(f64,bool) {
    let mut reserve=0_f64;
    let mut down=false;
    if e.duration-e.time()>6. {
        for (i,r) in e.robots.iter().enumerate().filter(|(_,r)|r.team==team
            && r.role!="aerial" && !r.red_card && (r.role!="heavy" || r.launcher=="installed")) {
            reserve=reserve.max(e.instant_revive_price_2027(i));
            down |= !r.alive && r.respawn_required-r.respawn_progress>4.;
        }
    }
    (reserve,down)
}

pub(super) fn emergency_reload(ammo:u32,down:bool,money:f64,reserve:f64)->bool {
    ammo<10 && !down && money<reserve
}

impl Commander {
    pub(super) fn plan_refills(&mut self,e:&Engine,team:&str,bots:&[&Robot]) {
        let mut low=bots.iter().filter(|r|r.role=="infantry" && r.alive && (1..30).contains(&r.ammo)).peekable();
        if low.peek().is_none() {return;}
        let (keep,down)=return_budget(e,team);
        let funds=e.teams[team].resources;
        if funds-keep>=e.rules["economy"]["ammo"]["17mm"]["local_cost"].as_f64().unwrap() {return;}
        for r in low {
            if let Some(o)=self.orders.get_mut(&r.id) {
                o.defer_reload|=!emergency_reload(r.ammo,down,funds,keep);
            }
        }
    }

    /// Orders are held for two physics ticks. Reserve one tick for a paid
    /// return, then let the other AI seats buy from the actual balance.
    pub fn reconcile_spending(&self, e:&Engine, commands:&mut serde_json::Value,
                              automated:impl Fn(&Robot)->bool) {
        for team in ["red","blue"] {
            let mut reserved=false;
            for (i,r) in e.robots.iter().enumerate().filter(|(_,r)|r.team==team && automated(r)) {
                let Some(a)=commands[team].get_mut(r.slot.to_string()) else {continue};
                if a["revive"]!=true {continue;}
                if reserved || r.alive || r.red_card || !crate::paid_revive_ready(e.time(),r.death_time)
                    || !self.orders.get(&r.id).is_some_and(|o|o.job=="revive_paid")
                    || e.teams[team].resources<e.instant_revive_price_2027(i) {
                    a["revive"]=serde_json::Value::Bool(false);
                } else {
                    reserved=true;
                }
            }
            if reserved {
                for r in e.robots.iter().filter(|r|r.team==team && automated(r)) {
                    if let Some(a)=commands[team].get_mut(r.slot.to_string()).and_then(|v|v.as_object_mut()) {
                        a.remove("buy_ammo");
                        a.remove("remote_heal");
                    }
                }
            } else if e.ai_difficulty(team).is_some()
                && self.sides[usize::from(team == "blue")].battery.is_none() {
                self.stock_infantry(e, team, commands, &automated);
            }
        }
    }

    /// One team wallet. Settle the critical reloads first, then top up
    /// supporting rifles without spending the next realistic buyback.
    fn stock_infantry(&self, e:&Engine, team:&str, commands:&mut serde_json::Value,
                      automated:&impl Fn(&Robot)->bool) {
        let bank=&e.teams[team];
        let rapid=e.ai_difficulty(team)==Some(crate::AiDifficulty::Infinity);
        let prices=&e.rules["economy"]["ammo"];
        let price=&prices["17mm"];
        let batch=price["local_batch"].as_u64().unwrap() as u32;
        let cost=price["local_cost"].as_f64().unwrap();
        let remote=price["remote_batch"].as_u64().unwrap() as u32;
        let remote_cost=price["remote_cost"].as_f64().unwrap();
        let mut left=(price["team_purchase_cap"].as_u64().unwrap() as u32).saturating_sub(bank.purchased_17);
        let mut money=bank.resources;
        let (reserve,down)=return_budget(e,team);
        let mut rifles=[const {None};2];
        let mut count=0;
        let mut armed=0;
        let mut paired=false;
        let sortie=&self.sides[usize::from(team=="blue")].sortie;
        for (i,r) in e.robots.iter().enumerate().filter(|(_,r)|r.team==team && r.role!="aerial" && !r.red_card) {
            let own=automated(r);
            let key=r.slot.to_string();
            if !r.alive || r.weak {continue;}
            if own && r.role=="heavy" && sortie.loading(r) && !e.uc_blind(r)
                && commands[team][&key].is_object() {
                let a=commands[team][&key].as_object_mut().unwrap();
                let local=e.can_local_buy_2027(i,false);
                if local || sortie.holding(r) {
                    a.remove("buy_ammo");
                    let p=&prices["42mm"];
                    let (batch,cost)=if local {("local_batch","local_cost")} else {("remote_batch","remote_cost")};
                    let size=p[batch].as_u64().unwrap() as u32;
                    let left=(p["team_purchase_cap"].as_u64().unwrap() as u32).saturating_sub(bank.purchased_42);
                    let batches=decision::base_load(r).saturating_sub(r.ammo).div_ceil(size)
                        .min(left/size).min(((money-reserve)/p[cost].as_f64().unwrap()).floor() as u32);
                    if batches>0 && r.pending_ammo.is_empty() && (local ||
                        self.orders[&r.id].refill_at.is_none() && e.disengaged_2027(i) && e.duration-e.time()>6.) {
                        a.insert("buy_ammo".into(),serde_json::json!({"amount":batches*size,"remote":!local}));
                    }
                }
            }
            let a=&commands[team][&key];
            if r.role=="infantry" {
                armed+=1;
                if own && count<rifles.len() {
                    let Some(o)=self.orders.get(&r.id) else {continue;};
                    if !a.is_object() || e.uc_blind(r) {continue;}
                    let pair=rapid && matches!(o.job,"hold"|"screen"|"intercept"|"recover_post"|"base") ||
                        matches!(o.job,"pin_low"|"pin_high"|"cover"|"support"|"rally"|"regroup"|
                        "push"|"capture"|"siege"|"breach"|"suppress"|"open"|"disrupt"|"escort");
                    paired |= pair;
                    rifles[count]=Some((r.ammo,i,key,pair));
                    count+=1;
                    continue;
                }
            }
            // Count a heavy or human purchase without ever rewriting it.
            if a["buy_ammo"].is_object() {
                let q=&a["buy_ammo"];
                let p=if r.role=="heavy" {&prices["42mm"]} else {price};
                let (b,c)=if q["remote"]==true {("remote_batch","remote_cost")} else {("local_batch","local_cost")};
                let size=p[b].as_u64().unwrap();
                let n=q["amount"].as_u64().unwrap_or(size);
                money-=(n/size) as f64*p[c].as_f64().unwrap();
                if r.role!="heavy" {left=left.saturating_sub(n as u32);}
            }
        }
        if count==0 {return;}
        let wing=self.sides[usize::from(team=="blue")].assault.as_ref().map(|a|a.wing);
        rifles[..count].sort_unstable_by_key(|entry|entry.as_ref().map(|(ammo,i,_,_)|
            (*ammo>0, !sortie.loading(&e.robots[*i]), wing!=Some(e.robots[*i].slot), *ammo)));
        let share=rifles[1].as_ref().is_some_and(|(ammo,i,_,pair)|
            (*pair || *ammo<30) && *ammo<60 && e.robots[*i].pending_ammo.is_empty()
                && e.can_local_buy_2027(*i,false));
        let mut spare=(money-reserve).max(0.);
        for (rank,(ammo,i,key,pair)) in rifles.into_iter().flatten().enumerate() {
            let r=&e.robots[i];
            let a=commands[team][&key].as_object_mut().unwrap();
            let asked=a.remove("buy_ammo");
            if !r.pending_ammo.is_empty() || left<batch || money<cost {continue;}
            let cross=paired && (armed>=2 || rapid && ammo<30) && (pair || ammo<30);
            let local=e.can_local_buy_2027(i,false);
            let staging=sortie.loading(r) && (local || sortie.holding(r));
            if staging && ammo>=decision::base_load(r) {continue;}
            if !staging && asked.is_none() && (!cross || ammo>=(if rapid && local {90} else {60}) || e.duration-e.time()<=6.) {continue;}
            let emergency=emergency_reload(ammo,down,money,reserve);
            // If a buyback is already unaffordable and nobody is down,
            // don't leave a dry rifle idle away from any usable card.
            let stranded=rapid && emergency && ammo==0 && money>=remote_cost;
            let needed=if cross && e.duration-e.time()>25. {remote} else {40};
            let requested=asked.as_ref().and_then(|q|q["amount"].as_u64()).unwrap_or(0) as u32;
            let funds=if emergency && staging && local {money} else if emergency {money.max(0.).min(spare.max(cost*3.))} else {spare};
            let (qty,pay)=if local {
                let target=if cross {needed} else {remote};
                let goal=target.saturating_sub(ammo).min(if cross {target} else {requested});
                // Share scarce local batches across both rifles. A second
                // held tick cannot buy a second full magazine.
                let give=if rank==0 && share && cross && !sortie.holding(r) {2} else {1};
                let batches=(left/batch).min((funds/cost).floor() as u32);
                let qty=if staging {decision::base_load(r).saturating_sub(ammo).div_ceil(batch).min(batches.div_ceil(give))}
                    else {(goal/batch).min(batches.div_ceil(give))};
                (qty*batch,qty as f64*cost)
            } else if self.orders[&r.id].refill_at.is_none()
                && (staging || asked.as_ref().is_some_and(|q|q["remote"]==true) || cross && ammo<=if rapid {45}else{32})
                // Don't replace a short drive to a local refill with six
                // seconds of delivery time. Loaded crossfire stays in place.
                && !(ammo<=8 && e.court.outposts.iter().any(|(owner,&p)| {
                    let post=&e.positions[&format!("{owner}_outpost")];
                    post.controller==team && post.control=="full"
                        && distance(pos(r),[p[0],p[1]+if owner=="red" {-0.8}else{0.8}])<6.
                }))
                && e.duration-e.time()>(if staging {6.} else {10.}) && left>=remote
                && (spare>=remote_cost || stranded) && e.disengaged_2027(i) {
                (remote,remote_cost)
            } else {continue;};
            if qty>0 {
                a.insert("buy_ammo".into(),serde_json::json!({"amount":qty,"remote":!local}));
                left-=qty;
                money-=pay;
                spare=(money-reserve).max(0.);
            }
        }
    }
}

impl Side {
    pub(super) fn buy_back(
        &self,
        e: &Engine,
        team: &str,
        bots: &[&Robot],
        emergency: bool,
        pressure: bool,
        pushing: bool,
    ) -> Option<u32> {
        let t = e.time();
        let remaining = e.duration - t;
        let allies = || {
            e.robots
                .iter()
                .filter(|r| r.team == team && r.role != "aerial" && !r.red_card)
        };
        if !bots.iter().any(|r| !r.alive && !r.red_card)
            || allies().any(|r| {
                r.instant_revives > 0
                    && t - r.respawned_at < if emergency || pushing { 0.5 } else { 3. }
            })
        {
            return None;
        }
        let combat = |r: &Robot| {
            r.alive
                && !r.weak
                && !r.tipped
                && !e.uc_blind(r)
                && r.ammo > 0
                && (r.role != "heavy" || matches!(r.launcher.as_str(), "installed" | "fitted"))
        };
        let alive = allies().filter(|r| combat(r)).count();
        let home = allies()
            .filter(|r| {
                combat(r)
                    && if team == "red" {
                        r.x < 12.
                    } else {
                        r.x > e.court.width - 12.
                    }
            })
            .count();
        let crisis = emergency || pressure && home == 0;
        let wave = pushing || self.formation.prepare || self.formation.strike;
        let gun_down = bots
            .iter()
            .any(|r| r.role == "heavy" && !r.alive && !r.red_card && r.launcher == "installed");
        let grade = e.ai_difficulty(team).map_or(3, |d| d.index());
        let need = crisis || alive < 2 || wave || gun_down
            || grade==4 && pressure && alive<3;
        if !need {
            return None;
        }
        let economy = &e.teams[team];
        let ammo = &e.rules["economy"]["ammo"]["17mm"];
        let reserve = ammo["remote_cost"].as_f64().unwrap()
            * if crisis {
                0.
            } else if wave {
                1.
            } else {
                2.
            };
        let lock = e.rules["respawn"]["instant_invulnerability_s"]
            .as_f64()
            .unwrap();
        e.robots
            .iter()
            .enumerate()
            .filter_map(|(i, r)| {
                if r.team != team
                    || r.alive
                    || r.red_card
                    || !bots.iter().any(|b| b.slot == r.slot)
                    || r.sentry_manual_confirmation && self.air_ai.is_none()
                    || !crate::paid_revive_ready(t, r.death_time)
                {
                    return None;
                }
                let wait = (r.respawn_required - r.respawn_progress) / e.free_revive_rate_2027(i);
                let cost = e.instant_revive_price_2027(i);
                let armed = r.ammo > 0 || !r.pending_ammo.is_empty();
                let working =
                    r.role == "heavy" && !matches!(r.launcher.as_str(), "installed" | "fitted");
                let gun = r.role == "heavy" && !working;
                let price = if gun {
                    &e.rules["economy"]["ammo"]["42mm"]
                } else {
                    ammo
                };
                let can_reload = if gun {
                    u64::from(economy.purchased_42) < price["team_purchase_cap"].as_u64().unwrap()
                } else {
                    r.role == "infantry"
                        && u64::from(economy.purchased_17) + ammo["local_batch"].as_u64().unwrap()
                            <= ammo["team_purchase_cap"].as_u64().unwrap()
                };
                let reload = if !armed && can_reload {
                    price["local_cost"].as_f64().unwrap()
                } else {
                    0.
                };
                let reserve = if gun || wave { 0. } else { reserve };
                // Teams differ in how early they commit their buyback.
                // Emergency base defence always bypasses deliberation.
                let confirm = [10., 6., 2.5, 0.8, 0.][grade];
                if !crisis && t-r.death_time < confirm
                    || cost + reserve + reload > economy.resources
                    || wait
                        <= lock
                            + if crisis || gun {
                                2.
                            } else if wave {
                                3.
                            } else {
                                12.
                            }
                    || remaining <= lock + if crisis || wave || gun { 2. } else { 8. }
                    || working && (crisis || remaining < 55.)
                    || !working && !armed && !can_reload
                    || !crisis && !wave && !gun && r.instant_revives > 0 && remaining > 60.
                {
                    return None;
                }
                let role = match r.role.as_str() {
                    "sentry" if crisis => 12.,
                    "infantry" if wave => 10.,
                    "infantry" => 6.,
                    "heavy" if !working => {
                        if wave {
                            16.
                        } else {
                            11.
                        }
                    }
                    "heavy" => -8.,
                    _ => 3.,
                };
                let score = role + wait.min(remaining) * 0.35
                    - cost / 100.
                    - 4. * r.instant_revives as f64
                    - if armed { 0. } else { 5. };
                Some((r.slot, score))
            })
            .max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0)))
            .map(|p| p.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refill_route_uses_the_same_balance_as_the_actual_purchase() {
        let mut e=Engine::new_with_terrain(42,420.,"rmuc2027",None,None,true).unwrap();
        e.set_ai_difficulty(crate::AiDifficulty::Infinity);
        e.tick=2300;
        let now=e.time();
        let i=e.robots.iter().position(|r|r.id=="red-4").unwrap();
        e.robots[i].zone_contacts.insert("blue_outpost".into(),now);
        let post=e.positions.get_mut("blue_outpost").unwrap();
        post.control="full".into();
        post.controller="red".into();
        let (keep,_)=return_budget(&e,"red");
        let mut c=Commander::default();
        for (ammo,funds,defer) in [(20,keep,true),(20,keep+10.,false),(8,keep-10.,false)] {
            e.robots[i].ammo=ammo;
            e.teams.get_mut("red").unwrap().resources=funds;
            c.plan(&e,|r|r.id=="red-4",|_|false);
            assert_eq!(c.orders["red-4"].defer_reload,defer);
            let mut a=serde_json::json!({"red":{"4":{"buy_ammo":{"amount":10,"remote":false}}},"blue":{}});
            c.reconcile_spending(&e,&mut a,|r|r.id=="red-4");
            assert_eq!(a["red"]["4"]["buy_ammo"].is_null(),defer);
        }
    }

    #[test]
    fn crossfire_stocks_both_rifles_after_reserving_one_return() {
        let mut e=Engine::new_with_terrain(102,420.,"rmuc2027",None,None,true).unwrap();
        e.set_ai_difficulty(crate::AiDifficulty::Top8);
        e.tick=1600;
        let now=e.time();
        for r in e.robots.iter_mut().filter(|r|r.team=="red" && r.role=="infantry") {
            r.ammo=40;
            r.zone_contacts.insert("red_supply".into(),now);
        }
        let keep=e.robots.iter().enumerate().filter(|(_,r)|r.team=="red" && r.role!="aerial")
            .map(|(i,_)|e.instant_revive_price_2027(i)).fold(0.,f64::max);
        let mut c=Commander::default();
        c.plan(&e,|_|true,|_|false);
        c.orders.get_mut("red-3").unwrap().job="pin_high";
        c.orders.get_mut("red-4").unwrap().job="cover";
        let ai=|r:&Robot|r.role=="infantry";
        for (coins,cap,expected) in [(120.,0,120),(40.,0,40),(150.,970,30),(0.,0,0)] {
            let bank=e.teams.get_mut("red").unwrap();
            bank.resources=keep+coins;
            bank.purchased_17=cap;
            let mut actions=serde_json::json!({"red":{"3":{},"4":{}},"blue":{}});
            c.reconcile_spending(&e,&mut actions,ai);
            let buys=["3","4"].map(|s|actions["red"][s]["buy_ammo"]["amount"].as_u64().unwrap_or(0));
            assert_eq!(buys.iter().sum::<u64>(),expected);
            if expected==120 { assert_eq!(buys,[60,60]); }
            if expected>=20 {assert!(buys[0].abs_diff(buys[1])<=10);}
        }
    }
    #[test]
    fn paid_return_reserves_one_tick_and_rechecks_held_commands() {
        let mut e=Engine::new_with_terrain(102,420.,"rmuc2027",None,None,true).unwrap();
        e.tick=7562;
        // Force a real defensive buyback. Without a threat the team
        // correctly reserves two ammunition batches and waits for free.
        e.positions.get_mut("blue_base").unwrap().controller="red".into();
        let i=e.robots.iter().position(|r|r.id=="blue-7").unwrap();
        let r=&mut e.robots[i];
        r.alive=false;
        r.death_time=370.;
        r.respawn_required=35.;
        r.ammo=50;
        let price=e.instant_revive_price_2027(i);
        e.teams.get_mut("blue").unwrap().resources=price+20.;
        let mut c=Commander::with_modes(&e,&serde_json::Value::Null);
        c.plan(&e,|r|r.id=="blue-7",|_|false);
        assert_eq!(c.orders["blue-7"].job,"revive_paid");
        let held=serde_json::json!({"blue":{"7":{"revive":true},"4":{"buy_ammo":{"amount":80,"remote":false}},
            "3":{"remote_heal":true}},"red":{}});
        let ai=|r:&Robot|r.team=="blue" && r.slot!=3;
        let mut cmd=held.clone();
        c.reconcile_spending(&e,&mut cmd,ai);
        assert_eq!(cmd["blue"]["7"]["revive"],true);
        assert!(cmd["blue"]["4"].get("buy_ammo").is_none());
        assert_eq!(cmd["blue"]["3"]["remote_heal"],true);
        e.teams.get_mut("blue").unwrap().resources=price-60.;
        let mut next=held.clone();
        c.reconcile_spending(&e,&mut next,ai);
        assert_eq!(next["blue"]["7"]["revive"],false);
        assert_eq!(next["blue"]["4"],held["blue"]["4"]);
    }

    #[test]
    fn buy_an_empty_heavy_back_with_money_for_a_reload() {
        let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        e.tick = 4000;
        for r in &mut e.robots {
            r.ammo = 100;
        }
        let i = e.robots.iter().position(|r| r.id == "red-1").unwrap();
        let gun = &mut e.robots[i];
        gun.launcher = "installed".into();
        gun.alive = false;
        gun.death_time = 196.;
        gun.respawn_required = 36.;
        gun.respawn_progress = 4.;
        gun.ammo = 0;
        let cost = e.instant_revive_price_2027(i);
        let plan =
            |e: &Engine| Side::default().buy_back(e, "red", &[&e.robots[i]], false, false, true);
        e.teams.get_mut("red").unwrap().resources = cost;
        assert_eq!(plan(&e), None);
        e.teams.get_mut("red").unwrap().resources = cost + 10.;
        assert_eq!(plan(&e), Some(1));
        e.robots[i].respawn_progress = 35.;
        assert_eq!(plan(&e), None);
    }
    #[test]
    fn protect_ammo_money_and_take_free_returns_before_buying() {
        let mut e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        e.tick = 2400;
        let index = e.robots.iter().position(|r| r.id == "red-3").unwrap();
        let r = &mut e.robots[index];
        r.alive = false;
        r.ammo = 50;
        r.death_time = 118.;
        r.respawn_required = 22.;
        r.respawn_progress = 2.;
        let decide = |e: &Engine, crisis: bool| {
            let bots = vec![&e.robots[index]];
            Side::default().buy_back(e, "red", &bots, crisis, false, false)
        };
        for r in &mut e.robots {
            if r.team == "red" && r.slot != 3 {
                r.ammo = 0;
            }
        }
        e.teams.get_mut("red").unwrap().resources = 479.;
        assert_eq!(decide(&e, false), None);
        assert_eq!(decide(&e, true), Some(3));
        e.teams.get_mut("red").unwrap().resources = 800.;
        assert_eq!(decide(&e, false), Some(3));
        e.robots[index].respawn_progress = 20.;
        assert_eq!(decide(&e, true), None);
        e.robots[index].respawn_progress = 2.;
        e.bases.get_mut("red").unwrap().hp = 3500.;
        assert_eq!(decide(&e, true), None);
    }
}
